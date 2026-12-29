/**
 * Anuncio de una promoción (#777): gerencia lo escribe una vez en /cm y de esa única definición salen el aviso de eldolaron.com
 * y el del portal, del primer al último día de la tienda. Es SOLO el anuncio: precios, descuentos, cupones, apartados, Dolarones
 * y lo que contesta el asistente (asistente.ts, `promoDe`) no leen esta tabla.
 */
import { hoyTienda } from './reportes.ts';
import { campos, errorDeAnuncio, chocaCon, avisoDeChoque, enlaceDe, estadoDe } from '../public/anuncio.js';

interface Anuncio {
  id: string; titulo: string; oferta: string; condiciones: string; desde: string; hasta: string; enlace: string; version: number;
  creado_por: string; creado_en: string; actualizado_por: string; actualizado_en: string; retirado_por: string | null; retirado_en: string | null;
}
type Campos = Pick<Anuncio, 'titulo' | 'oferta' | 'condiciones' | 'desde' | 'hasta' | 'enlace'>;

const EN_LISTA = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

/** Lo que ve cualquiera (GET /api/catalogo/promocion): la de hoy, o null. Sin id, autor ni fechas de captura. */
export async function promocionPublica(env: Env, ahora = Date.now()) {
  const hoy = hoyTienda(ahora);
  const a = await env.DB.prepare(`select titulo, oferta, condiciones, desde, hasta, enlace from anuncios_promocion
    where retirado_en is null and desde <= ?1 and hasta >= ?1 order by desde desc limit 1`).bind(hoy).first<Campos>();
  return a && { titulo: a.titulo, oferta: a.oferta, condiciones: a.condiciones, desde: a.desde, hasta: a.hasta, enlace: enlaceDe(a.enlace) };
}

const leer = (env: Env, id: string) => env.DB.prepare('select * from anuncios_promocion where id = ?').bind(id).first<Anuncio>();
const CAMPOS = ['titulo', 'oferta', 'condiciones', 'desde', 'hasta', 'enlace'] as const;
const igual = (a: Campos, b: Campos) => CAMPOS.every((c) => a[c] === b[c]);
const resumen = (a: Campos) => `${a.titulo} · ${a.oferta} · ${a.condiciones} · del ${a.desde} al ${a.hasta}${a.enlace ? ` · enlace: ${a.enlace}` : ''}`;

/** Va justo después de la escritura en el mismo lote: solo queda en el historial de /cm lo que de verdad cambió. */
const alHistorial = (env: Env, antes: string | null, despues: string, correo: string, ahora: string) => env.DB.prepare(
  `insert into config_historial (id, clave, origen, antes, despues, cambiado_por, cambiado_en)
   select ?, 'anuncio_promocion', 'config', ?, ?, ?, ? where changes() = 1`).bind(crypto.randomUUID(), antes, despues, correo, ahora);

/** Otro anuncio sin quitar que ocupa alguno de esos días. Va DENTRO de la escritura: dos personas a la vez no publican dos. */
const LIBRE = (desde: string, hasta: string, id: string) =>
  `not exists (select 1 from anuncios_promocion o where o.id <> ${id} and o.retirado_en is null and o.desde <= ${hasta} and o.hasta >= ${desde})`;

async function lista(env: Env, hoy: string) {
  // Primero lo que se ve o se va a ver; luego lo más reciente.
  const { results } = await env.DB.prepare(`select a.*, coalesce(u.nombre, a.actualizado_por) as actualizado_nombre, coalesce(r.nombre, a.retirado_por) as retirado_nombre
    from anuncios_promocion a left join usuarios u on u.correo = a.actualizado_por left join usuarios r on r.correo = a.retirado_por
    order by a.retirado_en is null and a.hasta >= ? desc, a.actualizado_en desc limit ?`).bind(hoy, EN_LISTA).all<Anuncio & { actualizado_nombre: string; retirado_nombre: string | null }>();
  return results.map((a) => ({
    id: a.id, titulo: a.titulo, oferta: a.oferta, condiciones: a.condiciones, desde: a.desde, hasta: a.hasta, enlace: a.enlace, version: a.version,
    estado: estadoDe(a, hoy), actualizado_por: a.actualizado_nombre, actualizado_en: a.actualizado_en, retirado_por: a.retirado_nombre, retirado_en: a.retirado_en,
  }));
}
const responder = async (env: Env, hoy: string, extra: Record<string, unknown> = {}, status = 200) => json({ hoy, anuncios: await lista(env, hoy), ...extra }, status);

async function choque(env: Env, a: Campos, id: string, hoy: string): Promise<Response | null> {
  const { results } = await env.DB.prepare('select * from anuncios_promocion where retirado_en is null and hasta >= ?').bind(a.desde).all<Anuncio>();
  const otro = chocaCon(a, results, id);
  return otro ? json({ error: avisoDeChoque(otro, hoy) }, 409) : null;
}

async function crear(env: Env, cuerpo: Record<string, unknown>, correo: string, hoy: string): Promise<Response> {
  const id = cuerpo.id;
  if (typeof id !== 'string' || !UUID.test(id)) return json({ error: 'Anuncio no válido. Recarga la página.' }, 400);
  const a: Campos = campos(cuerpo);
  // El reintento de uno que sí se guardó (se perdió la respuesta) contesta lo mismo, aunque ya sea otro día.
  const previo = await leer(env, id);
  if (previo) return igual(previo, a) ? responder(env, hoy, { repetido: true }) : json({ error: 'Ese anuncio ya está guardado con otro texto. Recarga la página.' }, 409);
  const error = errorDeAnuncio(a, hoy);
  if (error) return json({ error }, 400);
  const ahora = new Date().toISOString();
  const [r] = await env.DB.batch([
    env.DB.prepare(`insert into anuncios_promocion (id, titulo, oferta, condiciones, desde, hasta, enlace, creado_por, creado_en, actualizado_por, actualizado_en)
      select ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?8, ?9
      where not exists (select 1 from anuncios_promocion where id = ?1) and ${LIBRE('?5', '?6', '?1')}`)
      .bind(id, a.titulo, a.oferta, a.condiciones, a.desde, a.hasta, a.enlace, correo, ahora),
    alHistorial(env, null, resumen(a), correo, ahora),
  ]);
  if (r.meta.changes) return responder(env, hoy, {}, 201);
  const ganador = await leer(env, id);   // dos toques al mismo tiempo: el otro lo guardó
  if (ganador && igual(ganador, a)) return responder(env, hoy, { repetido: true });
  return await choque(env, a, id, hoy) ?? json({ error: 'No se pudo publicar. Recarga la página e intenta otra vez.' }, 409);
}

async function cambiar(env: Env, id: string, cuerpo: Record<string, unknown>, correo: string, hoy: string): Promise<Response> {
  const a: Campos = campos(cuerpo);
  const previo = await leer(env, id);
  if (!previo) return json({ error: 'Ese anuncio no existe.' }, 404);
  const estado = estadoDe(previo, hoy);
  if (estado === 'quitado' || estado === 'terminado') return json({ error: `Ese anuncio ya ${estado === 'quitado' ? 'se quitó' : 'terminó'}. Escribe uno nuevo.` }, 409);
  if (igual(previo, a)) return responder(env, hoy, { repetido: true });   // el reintento, o guardar sin haber cambiado nada
  const otraPantalla = () => json({ error: 'Ese anuncio cambió en otra pantalla. Recarga la página para ver cómo quedó.' }, 409);
  if (cuerpo.version !== previo.version) return otraPantalla();
  const error = errorDeAnuncio(a, hoy, previo.desde);
  if (error) return json({ error }, 400);
  const ahora = new Date().toISOString();
  const [r] = await env.DB.batch([
    env.DB.prepare(`update anuncios_promocion set titulo = ?2, oferta = ?3, condiciones = ?4, desde = ?5, hasta = ?6, enlace = ?7,
        actualizado_por = ?8, actualizado_en = ?9, version = version + 1
      where id = ?1 and version = ?10 and retirado_en is null and ${LIBRE('?5', '?6', '?1')}`)
      .bind(id, a.titulo, a.oferta, a.condiciones, a.desde, a.hasta, a.enlace, correo, ahora, previo.version),
    alHistorial(env, resumen(previo), resumen(a), correo, ahora),
  ]);
  return r.meta.changes ? responder(env, hoy) : await choque(env, a, id, hoy) ?? otraPantalla();
}

/** Sin `version`: quitar siempre gana, también sobre un cambio que alguien acaba de guardar. */
async function quitar(env: Env, id: string, correo: string, hoy: string): Promise<Response> {
  const previo = await leer(env, id);
  if (!previo) return json({ error: 'Ese anuncio no existe.' }, 404);
  if (previo.retirado_en) return responder(env, hoy, { repetido: true });
  if (previo.hasta < hoy) return json({ error: 'Ese anuncio ya terminó: ya no se ve.' }, 409);
  const ahora = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('update anuncios_promocion set retirado_por = ?2, retirado_en = ?3, version = version + 1 where id = ?1 and retirado_en is null').bind(id, correo, ahora),
    alHistorial(env, resumen(previo), 'quitado', correo, ahora),
  ]);
  return responder(env, hoy);
}

/**
 * /api/cm/anuncio, solo gerencia (rutaCm ya lo revisó). GET: los últimos. POST {id, …campos}: publicar.
 * PUT /<id> {version, …campos}: cambiar uno que se ve o está programado. POST /<id>/quitar: quitarlo ya.
 */
export async function rutaAnuncios(request: Request, env: Env, url: URL, correo: string): Promise<Response> {
  const [, id, accion] = /^\/api\/cm\/anuncio(?:\/([^/]+)(\/quitar)?)?$/.exec(url.pathname) ?? [];
  const hoy = hoyTienda();
  if (!id && request.method === 'GET') return responder(env, hoy);
  if (id && accion && request.method === 'POST') return quitar(env, id, correo, hoy);
  if (id ? !accion && request.method === 'PUT' : request.method === 'POST') {
    const cuerpo = await request.json().catch(() => null);
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return json({ error: 'Datos no válidos.' }, 400);
    return id ? cambiar(env, id, cuerpo as Record<string, unknown>, correo, hoy) : crear(env, cuerpo as Record<string, unknown>, correo, hoy);
  }
  return json({ error: 'Método no permitido.' }, 405);
}
