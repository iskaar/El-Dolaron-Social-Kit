// Chat de la caja (Issue #1114). Dos cosas en la misma ventana de /caja:
//  1. Sucursales: mensajes internos entre las tres tiendas y gerencia, en D1 (`chat_mensajes`, migración 098, 30 días).
//  2. WhatsApp de clientes: las conversaciones de las últimas 24 h de quien eligió ESTA tienda con el asistente o tiene un apartado
//     vigente que se recoge aquí. Lee el mismo KV de 7 días que /mensajes y contesta por la misma API de Meta; no guarda nada nuevo.
// La tienda es siempre la de la cuenta de Access (R1 de #793) y el autor el cajero del PIN: nada de eso viene del navegador.
import { TIENDAS, esTienda, leerUsuario } from './cuentas.ts';
import { conversaciones, enviarRespuesta, respuestaInvalida, type Conversacion } from './mensajes.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' },
});

export interface Quien { correo: string; tienda: string; gerencia: boolean }

const TEXTO_MAX = 500;
const PAGINA = 100;
const DIAS_CONSERVACION = 30;
// ?1 = 1 si pregunta gerencia (ve todo); ?2 = tienda de la cuenta. Una tienda ve lo que va a todas, lo que le mandan y lo que mandó.
const VISIBLE = `(?1 = 1 or para = '' or para = ?2 or tienda = ?2)`;
const SIN_TABLA = 'El chat todavía no está activado en esta instancia.';

/* ---------- Sucursales ---------- */

async function leerChat(env: Env, quien: Quien, url: URL): Promise<Response> {
  const n = Number(url.searchParams.get('desde') ?? 0);
  const desde = Number.isSafeInteger(n) && n > 0 ? n : 0;
  const { results } = await env.DB.prepare(`select id, tienda, para, gerencia, nombre, texto, creado_en from chat_mensajes
    where ${VISIBLE} and id > ?3 order by id desc limit ${PAGINA}`).bind(quien.gerencia ? 1 : 0, quien.tienda, desde)
    .all<{ id: number; tienda: string; para: string; gerencia: number; nombre: string; texto: string; creado_en: string }>();
  return json({
    tienda: quien.tienda, gerencia: quien.gerencia,
    tiendas: Object.fromEntries(Object.entries(TIENDAS).map(([clave, t]) => [clave, t.nombre])),
    mensajes: results.reverse(),
  });
}

async function escribirChat(request: Request, env: Env, quien: Quien): Promise<Response> {
  const cuerpo = await request.json().catch(() => null) as { texto?: unknown; para?: unknown } | null;
  const texto = typeof cuerpo?.texto === 'string' ? cuerpo.texto.trim() : '';
  const para = cuerpo?.para ?? '';
  if (!texto || texto.length > TEXTO_MAX) return json({ error: `El mensaje debe tener entre 1 y ${TEXTO_MAX} caracteres.` }, 400);
  if (para !== '' && !esTienda(para)) return json({ error: 'Tienda no válida.' }, 400);
  if (para === quien.tienda && !quien.gerencia) return json({ error: 'Esa es tu tienda: elige otra o «Todas las tiendas».' }, 400);
  const autor = await leerUsuario(env, quien.correo);
  const nombre = (autor?.nombre || quien.correo.split('@')[0]).slice(0, 60);
  const creado = new Date().toISOString();
  const fila = await env.DB.prepare(`insert into chat_mensajes (tienda, para, gerencia, autor, nombre, texto, creado_en)
    values (?, ?, ?, ?, ?, ?, ?) returning id`).bind(quien.tienda, para, quien.gerencia ? 1 : 0, quien.correo, nombre, texto, creado).first<{ id: number }>();
  return json({ id: fila?.id ?? 0, creado_en: creado, nombre }, 201);
}

/**
 * Id del último mensaje que esta tienda puede ver y que no escribió ella (0 si no hay): va en /api/avisos para que el botón «Chat»
 * marque lo nuevo sin un sondeo propio. Sin la migración o con error, 0: nunca rompe /api/avisos.
 */
export async function ultimoDeChat(env: Env, tienda: string, gerencia: boolean): Promise<number> {
  if (!esTienda(tienda)) return 0;
  try {
    const fila = await env.DB.prepare(`select id from chat_mensajes
      where (?1 = 1 or para = '' or para = ?2) and not (tienda = ?2 and gerencia = ?1) order by id desc limit 1`)
      .bind(gerencia ? 1 : 0, tienda).first<{ id: number }>();
    return fila?.id ?? 0;
  } catch { return 0; }
}

/** Conservación: borra los mensajes internos de más de 30 días (cron diario). */
export async function limpiarChat(db: D1Database, ahora = Date.now()): Promise<void> {
  await db.prepare('delete from chat_mensajes where creado_en < ?').bind(new Date(ahora - DIAS_CONSERVACION * 86400_000).toISOString()).run();
}

/* ---------- WhatsApp de clientes ---------- */

// D1 admite 100 parámetros por consulta; además acota las lecturas de KV de `tienda:<número>` (una por conversación).
const MAX_ABIERTAS = 90;
const MENSAJES_POR_CONVERSACION = 40;
// ponytail: copia en memoria del isolate. Leer las conversaciones recorre el KV (2 `list` y cientos de `get`): la caja no lo sondea,
// solo lo pide al abrir la pestaña o tocar «Actualizar», y dentro de 30 s reutiliza la última lectura. Mejora si importa: que el
// Worker de WhatsApp mantenga un índice por tienda.
const CACHE_MS = 30_000;
interface DeTienda { conversacion: Conversacion; apartados: string[] }
const copias = new WeakMap<KVNamespace, { hasta: number; lista: Conversacion[]; porTienda: Map<string, DeTienda[]> }>();

const diez = (de: string) => /^\d{10,15}$/.test(de) ? de.slice(-10) : '';

/** Conversaciones que esta tienda puede contestar ahora. null = sin almacén (sandbox). */
export async function conversacionesDeTienda(env: Env, tienda: string, ahora = Date.now()): Promise<DeTienda[] | null> {
  const kv = env.WHATSAPP_EVENTOS;
  if (!kv) return null;
  let copia = copias.get(kv);
  if (!copia || copia.hasta <= ahora) {
    const lista = await conversaciones(env, ahora);
    if (!lista) return null;
    copia = { hasta: ahora + CACHE_MS, lista, porTienda: new Map() };
    copias.set(kv, copia);
  }
  const lista = copia.porTienda.get(tienda);
  if (lista) return lista;
  const abiertas = copia.lista.filter((c) => c.puede_responder).slice(0, MAX_ABIERTAS);
  // La tienda que la persona eligió con el asistente (whatsapp/asistente.mjs la guarda como `tienda:<número>`).
  const elegidas = await Promise.all(abiertas.map((c) => kv.get(`tienda:${c.de}`).catch(() => null)));
  // Apartados vigentes que se recogen aquí, por los 10 dígitos del teléfono.
  const telefonos = [...new Set(abiertas.map((c) => diez(c.de)).filter(Boolean))];
  const folios = new Map<string, string[]>();
  if (telefonos.length) {
    const { results } = await env.DB.prepare(`select folio, telefono from pedidos
      where estado = 'apartado' and recoge_en = ? and telefono in (${telefonos.map(() => '?').join(',')}) order by folio`)
      .bind(tienda, ...telefonos).all<{ folio: number; telefono: string }>();
    for (const p of results) folios.set(p.telefono, [...(folios.get(p.telefono) ?? []), `P-${p.folio}`]);
  }
  const deTienda = abiertas.flatMap((conversacion, i) => {
    const apartados = folios.get(diez(conversacion.de)) ?? [];
    return elegidas[i] === tienda || apartados.length ? [{ conversacion, apartados }] : [];
  });
  copia.porTienda.set(tienda, deTienda);
  return deTienda;
}

async function leerWhatsApp(env: Env, quien: Quien): Promise<Response> {
  const lista = await conversacionesDeTienda(env, quien.tienda);
  if (!lista) return json({ error: 'Los mensajes de WhatsApp no están conectados en esta instancia.' }, 503);
  return json({ conversaciones: lista.map(({ conversacion: c, apartados }) => ({
    de: c.de, nombre: c.nombre, fin: diez(c.de).slice(-4), ultimo: c.ultimo, apartados,
    espera: c.mensajes.at(-1)?.sentido === 'entrante',
    mensajes: c.mensajes.slice(-MENSAJES_POR_CONVERSACION).map((m) => ({
      sentido: m.sentido, texto: m.texto, hora: m.hora, por: m.enviado_por.split('@')[0] })),
  })) });
}

async function responderWhatsApp(request: Request, env: Env, quien: Quien): Promise<Response> {
  const cuerpo = await request.json().catch(() => ({})) as { de?: unknown; texto?: unknown };
  const de = String(cuerpo.de ?? '');
  const texto = String(cuerpo.texto ?? '').trim();
  const invalida = respuestaInvalida(de, texto);
  if (invalida) return invalida;
  const lista = await conversacionesDeTienda(env, quien.tienda);
  if (!lista) return json({ error: 'Los mensajes de WhatsApp no están conectados en esta instancia.' }, 503);
  const propia = lista.find((x) => x.conversacion.de === de);
  if (!propia) return json({ error: 'Esa conversación no es de esta tienda o ya pasaron 24 h desde su último mensaje.' }, 404);
  const respuesta = await enviarRespuesta(env, propia.conversacion, de, texto, quien.correo);
  if (respuesta.ok && env.WHATSAPP_EVENTOS) copias.delete(env.WHATSAPP_EVENTOS);   // la siguiente lectura ya trae lo enviado
  return respuesta;
}

export async function rutaChat(request: Request, env: Env, url: URL, quien: Quien): Promise<Response> {
  if (!esTienda(quien.tienda)) return json({ error: 'Esta cuenta no tiene tienda: gerencia la asigna en Cuentas.' }, 409);
  const { pathname } = url, metodo = request.method;
  if (pathname === '/api/chat/whatsapp' && metodo === 'GET') return leerWhatsApp(env, quien);
  if (pathname === '/api/chat/whatsapp/responder' && metodo === 'POST') return responderWhatsApp(request, env, quien);
  if (pathname === '/api/chat' && (metodo === 'GET' || metodo === 'POST')) {
    try { return await (metodo === 'GET' ? leerChat(env, quien, url) : escribirChat(request, env, quien)); } catch (error) {
      if (/no such table/i.test(String(error))) return json({ error: SIN_TABLA }, 503);
      throw error;
    }
  }
  return json({ error: 'Ruta no encontrada.' }, 404);
}
