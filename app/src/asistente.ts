// Enlace privado del asistente de WhatsApp con la tienda (Issue #296; herramientas de #499). Solo lectura, salvo apartar una pieza y
// entregar el comprobante de quien escribe (#1154).
// El Worker de WhatsApp llega aqui por service binding con un token secreto; sin token, nada.
// Devuelve nombre, precio y disponibilidad cualitativa de piezas nuevas listas y con existencia, y el
// cupo de la promo vigente. Codigo, foto y enlace solo de piezas que ya muestra el catalogo publico
// (VENDIBLE, #204). Nunca datos de clientes, costos, existencias exactas ni codigos internos.
import { CLAVES_CATEGORIA } from '../public/categorias.js';
import { PROMO_DESCUENTO, PROMO_MINIMO } from '../public/venta.js';
import { blobsDeResumen } from '../public/resumen-whatsapp.js';
import { VENDIBLE, A_LA_VENTA, COLUMNAS_UBICACION, tiendasDe, TEXTOS_APROBADOS } from './catalogo.ts';
import { promoDe, promoRestantes } from './descuentos.ts';
import { correoADuenos } from './avisos.ts';
import { pushADuenos, pushATienda } from './push.ts';
import { esTienda, TIENDA_CENTRAL } from './cuentas.ts';
import { contactoDe, registrarContacto } from './contactos.ts';
import { registrarBusqueda, coincidenPalabras, puntajePalabras } from './busqueda.ts';
import { apartarWhatsApp } from './pedidos.ts';
import { comprobanteDeWhatsApp } from './pagos-reportados.ts';

const encoder = new TextEncoder();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' },
});

/** Compara digests de longitud fija: el tiempo no revela cuántos caracteres coinciden. */
async function tokenValido(recibido: string | null, esperado: string | undefined) {
  if (!recibido || !esperado) return false;
  const [a, b] = await Promise.all([recibido, esperado].map((t) => crypto.subtle.digest('SHA-256', encoder.encode(t))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diferencia = 0;
  for (let i = 0; i < x.length; i++) diferencia |= x[i] ^ y[i];
  return diferencia === 0;
}

const pesos = (centavos: number) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(centavos / 100);

export type Filtros = { q?: string; codigo?: string; categoria?: string; talla?: string; min?: number; max?: number; tienda?: string };
const escapar = (texto: string) => texto.replace(/[\\%_]/g, (c) => '\\' + c);
// Sin cifras: el cliente sabe si apurarse, no cuánto inventario hay (igual que «¡Última pieza!» del sitio, #339).
const disponibilidad = (stock: number, sinInventario: number) =>
  sinInventario === 1 || stock > 3 ? 'disponible' : stock === 1 ? 'última pieza' : 'quedan pocas';

/**
 * Piezas que el cliente puede comprar hoy: nuevas, revisadas y con existencia (o bins sin inventario).
 * Sin bandas de precio (#934): «Ropa $300» es un código de cobro, no algo que ofrecer, y tapaba las piezas.
 * `min`/`max` en centavos. `foto` usa la ruta pública del catálogo, que solo sirve piezas VENDIBLE.
 */
export async function buscarProductos(db: D1Database, filtros: Filtros, hostFoto?: string) {
  const condiciones: string[] = [], args: unknown[] = [];
  // #1095: cada palabra en el nombre o la marca, sin acentos ni apóstrofos y en cualquier orden. Sin LIKE: «%» busca el signo, no todo el catálogo.
  // #1289: o en la descripción y los datos aprobados.
  const busca = coincidenPalabras(['p.nombre', 'p.marca'], filtros.q ?? '', TEXTOS_APROBADOS);
  if (busca.sql) { condiciones.push(busca.sql); args.push(...busca.args); }
  const orden = puntajePalabras(['p.nombre', 'p.marca'], filtros.q ?? '');   // primero donde más palabras coinciden enteras; la fecha solo desempata
  const porNombre = coincidenPalabras(['p.nombre', 'p.marca'], filtros.q ?? '');   // #1289: caben 5: antes lo que coincide por nombre que solo por descripción
  // #1152: quien llega del enlace «Lo quiero» de un grupo manda el código; coincidencia exacta, sin distinguir mayúsculas.
  if (filtros.codigo) { condiciones.push('upper(p.codigo) = upper(?)'); args.push(filtros.codigo); }
  if (filtros.categoria) { condiciones.push('p.categoria = ?'); args.push(filtros.categoria); }
  // «M» es la talla de adulto; «Niño 6 años» también encuentra «Niño 6 años / M».
  if (filtros.talla) { condiciones.push(`(upper(p.talla) = upper(?) or upper(p.talla) like upper(?) escape '\\')`); args.push(filtros.talla, `${escapar(filtros.talla)} / %`); }
  if (filtros.min !== undefined) { condiciones.push('p.precio >= ?'); args.push(filtros.min); }
  if (filtros.max !== undefined) { condiciones.push('p.precio <= ?'); args.push(filtros.max); }
  // #1161 (WA-07): solo lo que hay en esa tienda (Soledad: `p.stock`; sucursales: `existencia_tienda`). El bin sin inventario no está en ninguna.
  if (filtros.tienda && esTienda(filtros.tienda)) {
    if (filtros.tienda === TIENDA_CENTRAL) condiciones.push('p.stock > 0');
    else { condiciones.push('exists (select 1 from existencia_tienda e where e.producto_id = p.id and e.tienda = ? and e.unidades > 0)'); args.push(filtros.tienda); }
  }
  const { results } = await db.prepare(`select p.nombre, p.precio, p.codigo, p.talla, ${A_LA_VENTA} as stock, p.sin_inventario, (${VENDIBLE}) as vendible, ${COLUMNAS_UBICACION},
      ${TEXTOS_APROBADOS[0]} as descripcion, ${TEXTOS_APROBADOS[1]} as caracteristicas
    from productos p
    where p.estado_fisico = 'nuevo' and p.estado_analisis = 'listo' and p.nombre <> ''
      and substr(p.destino, 1, 6) <> 'banda_'
      and (${A_LA_VENTA} > 0 or p.sin_inventario = 1)${condiciones.map((c) => ` and ${c}`).join('')}
    order by ${porNombre.args.length ? `(${porNombre.sql}) desc, ` : ''}${orden.sql ? `${orden.sql} desc, ` : ''}p.actualizado_en desc limit 5`).bind(...args, ...porNombre.args, ...orden.args)
    .all<{ nombre: string; precio: number; codigo: string; talla: string | null; stock: number; sin_inventario: number; vendible: number; en_soledad: number; sucursales: string | null;
      descripcion: string; caracteristicas: string }>();
  return results.map((p) => {
    const publica = p.vendible === 1 && !!hostFoto;
    return {
      nombre: p.nombre, precio: pesos(p.precio), talla: p.talla ?? null, disponibilidad: disponibilidad(p.stock, p.sin_inventario),
      tiendas: tiendasDe(p),   // #1161 (WA-07): en qué tienda está (nombres, nunca cuántas), como el sitio (#800)
      codigo: publica ? p.codigo : null,
      foto: publica ? `https://${hostFoto}/api/catalogo/foto/${p.codigo}` : null,
      // Issue #590: el sitio abre el visor del catálogo sobre esta pieza (catalogo.js lee ?pieza=).
      url: publica ? `https://eldolaron.com/?pieza=${encodeURIComponent(p.codigo)}#catalogo` : null,
      // #1289: con esto contesta el modelo las preguntas de la pieza. Solo lo aprobado, y solo si hay (son hasta 5 piezas).
      ...(p.descripcion ? { descripcion: p.descripcion } : {}),
      ...(p.caracteristicas ? { datos: JSON.parse(p.caracteristicas) as string[] } : {}),
    };
  });
}

const fecha = (iso: string) => new Date(iso).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'full', timeStyle: 'short' });

/** Promo de inauguración para el asistente: mismo cupo y ventana que cobra la caja (#487, #250). */
export async function cuposPromocion(env: Env, ahora = Date.now()) {
  const promo = promoDe(env);
  if (!promo) return { estado: 'sin_promo', restantes: 0, mensaje: 'No hay promoción vigente.' };
  const base = { desde: fecha(promo.desde), hasta: fecha(promo.hasta), descuento: pesos(PROMO_DESCUENTO), compra_minima: pesos(PROMO_MINIMO) };
  if (ahora >= Date.parse(promo.hasta)) return { estado: 'terminada', restantes: 0, ...base, mensaje: 'La promoción ya terminó.' };
  const restantes = await promoRestantes(env);
  if (restantes === 0) return { estado: 'agotada', restantes: 0, ...base, mensaje: 'Ya se acabaron los descuentos de la promoción.' };
  const proxima = ahora < Date.parse(promo.desde);
  return { estado: proxima ? 'proxima' : 'vigente', restantes, ...base,
    mensaje: `${proxima ? 'Aún no empieza' : 'Vigente'}; ${restantes === null ? 'sin tope de descuentos' : `quedan ${restantes} descuentos`}.` };
}

/** Número en pesos de la consulta a centavos enteros; null si no es válido, undefined si no vino. */
function centavos(texto: string | null) {
  if (texto === null || texto.trim() === '') return undefined;
  const c = Math.round(Number(texto) * 100);
  return Number.isSafeInteger(c) && c >= 0 ? c : null;
}

/**
 * Aviso de que el asistente de WhatsApp dejó a una persona esperando (#1029, #1041). Solo trae el motivo y, si la persona eligió
 * una tienda que está abierta, su clave: ni teléfono ni texto del cliente.
 *  - Con tienda: el renglón de «Avisos» en /caja de esa tienda (una clave por tienda en el KV de WhatsApp con las horas de vencimiento de los avisos, que vencen con la
 *    pausa del bot; la caja la lee con un `get`, nunca con `list`: su cuota diaria es baja y el sondeo es cada minuto por terminal) y push a los dispositivos de esa tienda, sin gerencia. Si no llegó a ninguno de los dos, se trata como sin tienda.
 *  - Sin tienda: push solo a gerencia (abre /mensajes); sin dispositivo, correo.
 */
export const AVISOS_WHATSAPP = {
  escalada: 'El asistente pasó una conversación al equipo y dejó de contestar 30 minutos. Contéstala desde WhatsApp Business o en Mensajes.',
  imagen: 'Llegó una imagen que el asistente no puede leer. Contéstala desde WhatsApp Business o en Mensajes.',
  // #1045: quien escribe «BAJA DE REGISTRO» pide que se borre o no se guarde su teléfono. Siempre va a gerencia (nunca a una tienda).
  baja: 'Alguien pidió la baja de su registro de contactos de WhatsApp. Atiéndela: contéstale desde WhatsApp Business o en Mensajes y borra su registro.',
} as const;
const AVISOS_TIENDA: Record<Exclude<keyof typeof AVISOS_WHATSAPP, 'baja'>, string> = {
  escalada: 'Eligió esta tienda. Contéstale desde el WhatsApp de la tienda.',
  imagen: 'Eligió esta tienda y mandó una imagen que el asistente no puede leer. Contéstale desde el WhatsApp de la tienda.',
} as const;
const TITULO_AVISO = 'WhatsApp: una persona espera respuesta';
const CLAVE_AVISO = 'aviso-caja:';   // + tienda; valor: arreglo JSON de horas (ms) en que vence cada aviso pendiente
const PAUSA_BOT_SEGUNDOS = 30 * 60;   // la misma pausa del bot (whatsapp/asistente.mjs): vencida, el bot vuelve a contestar

/** Horas de vencimiento aún vigentes de lo guardado en la clave de una tienda (cualquier otra cosa guardada cuenta como nada). */
const vigentes = (crudo: string | null, ahora: number): number[] => {
  try { const v = JSON.parse(crudo ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'number' && x > ahora) : []; } catch { return []; }
};

async function avisarGerencia(env: Env, motivo: keyof typeof AVISOS_WHATSAPP) {
  const cuerpo = AVISOS_WHATSAPP[motivo];
  const push = await pushADuenos(env, TITULO_AVISO, cuerpo, '/mensajes');
  // ponytail: sin dispositivo que lo reciba, el correo de siempre; el enlace absoluto no se conoce desde el binding interno.
  const correos = push ? 0 : await correoADuenos(env, TITULO_AVISO, `${cuerpo}

Abre /mensajes en la caja.`);
  return { ok: push + correos > 0, push, correos, caja: false };
}

async function avisarTienda(env: Env, motivo: Exclude<keyof typeof AVISOS_WHATSAPP, 'baja'>, tienda: string, ahora = Date.now()) {
  let caja = false;
  try {
    const kv = env.WHATSAPP_EVENTOS;
    if (kv) {
      // ponytail: leer-modificar-escribir sin candado; dos avisos simultáneos de la misma tienda pueden contar una persona en vez de dos.
      // Mejora si importa: un contador por aviso (clave propia) o un Durable Object.
      const marcas = [...vigentes(await kv.get(`${CLAVE_AVISO}${tienda}`), ahora), ahora + PAUSA_BOT_SEGUNDOS * 1000];
      await kv.put(`${CLAVE_AVISO}${tienda}`, JSON.stringify(marcas), { expirationTtl: PAUSA_BOT_SEGUNDOS });
      caja = true;
    }
  } catch (error) { console.error(JSON.stringify({ mensaje: 'aviso de WhatsApp a la caja fallido', error: String(error) })); }
  const push = await pushATienda(env, tienda, TITULO_AVISO, AVISOS_TIENDA[motivo], { ruta: '/caja', gerencia: false });
  return caja || push ? { ok: true, push, correos: 0, caja } : avisarGerencia(env, motivo);
}

/** Cuántas personas esperan respuesta de WhatsApp en estas tiendas (renglón de «Avisos» de /caja). Sin KV o con error, 0: nunca rompe /api/avisos. */
export async function esperandoWhatsApp(env: Env, tiendas: readonly string[], ahora = Date.now()): Promise<number> {
  const kv = env.WHATSAPP_EVENTOS;
  if (!kv) return 0;
  try {
    const conteos = await Promise.all(tiendas.filter(esTienda).map(async (t) => vigentes(await kv.get(`${CLAVE_AVISO}${t}`), ahora).length));
    return conteos.reduce((a, b) => a + b, 0);
  } catch { return 0; }
}

export async function rutaAsistente(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  if (!env.ASISTENTE_TOKEN) return json({ error: 'Asistente no configurado.' }, 503);
  if (!await tokenValido(request.headers.get('x-asistente-token'), env.ASISTENTE_TOKEN))
    return json({ error: 'No autorizado.' }, 401);
  if (request.method === 'POST' && url.pathname === '/api/asistente/aviso') {
    // Lista cerrada: solo `motivo` y, opcional, `tienda`. Cualquier otro campo, motivo o tienda desconocida se rechaza entera.
    const cuerpo = await request.json().catch(() => null) as Record<string, unknown> | null;
    const { motivo, tienda } = cuerpo ?? {};
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo) || Object.keys(cuerpo).some((k) => k !== 'motivo' && k !== 'tienda')
      || typeof motivo !== 'string' || !Object.hasOwn(AVISOS_WHATSAPP, motivo) || (tienda !== undefined && !esTienda(tienda)))
      return json({ error: 'Aviso no válido.' }, 400);
    const razon = motivo as keyof typeof AVISOS_WHATSAPP;
    const r = tienda === undefined || razon === 'baja' ? await avisarGerencia(env, razon) : await avisarTienda(env, razon, tienda as string);
    return json(r, r.ok ? 200 : 503);
  }
  // #1030: resumen anónimo de un mensaje atendido. Solo la lista cerrada de resumen-whatsapp.js; cualquier otra cosa se rechaza entera.
  if (request.method === 'POST' && url.pathname === '/api/asistente/resumen') {
    const texto = await request.text();
    let resumen: unknown = null;
    try { if (texto.length <= 400) resumen = JSON.parse(texto); } catch { /* resumen = null */ }
    const blobs = blobsDeResumen(resumen);
    if (!blobs) return json({ error: 'Resumen no válido.' }, 400);
    try { env.EVENTOS?.writeDataPoint({ blobs, doubles: [1], indexes: ['whatsapp_resumen'] }); } catch { /* medir nunca rompe la respuesta */ }
    return new Response(null, { status: 204 });
  }
  // #1045: registro de contactos (teléfono, fechas, tienda, anuncio, banderas; nunca texto ni nombre). Lista cerrada de contactos.ts; solo escribe, no hay lectura.
  if (request.method === 'POST' && url.pathname === '/api/asistente/contacto') {
    const texto = await request.text();
    let cuerpo: unknown = null;
    try { if (texto.length <= 600) cuerpo = JSON.parse(texto); } catch { /* cuerpo = null */ }
    const contacto = contactoDe(cuerpo);
    if (!contacto) return json({ error: 'Contacto no válido.' }, 400);
    try { await registrarContacto(env.DB, contacto); } catch (error) {
      console.error(JSON.stringify({ mensaje: 'registro de contacto fallido', error: String(error).slice(0, 200) }));
      return json({ error: 'No se pudo registrar.' }, 503);
    }
    return new Response(null, { status: 204 });
  }
  // #1154: el asistente aparta una pieza a nombre de quien escribe y entrega la foto de su comprobante. Lo que decide (precio, anticipo,
  // plazo, existencia, a qué apartado va el pago) lo decide la tienda; el Worker de WhatsApp solo pasa código, nombre, teléfono y chat.
  if (request.method === 'POST' && url.pathname === '/api/asistente/apartar') {
    const cuerpo = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return json({ error: 'Solicitud inválida.', motivo: 'solicitud' }, 400);
    return apartarWhatsApp(env, ctx, { id: cuerpo.id, codigo: cuerpo.codigo, nombre: cuerpo.nombre, telefono: cuerpo.telefono, chat: cuerpo.chat, numero_id: cuerpo.numero_id, tienda: cuerpo.tienda });
  }
  if (request.method === 'POST' && url.pathname === '/api/asistente/comprobante') return comprobanteDeWhatsApp(request, env, ctx, url);
  if (request.method !== 'GET') return json({ error: 'Ruta no encontrada.' }, 404);
  if (url.pathname === '/api/asistente/productos') {
    const texto = (nombre: string, max: number) => (url.searchParams.get(nombre) ?? '').trim().slice(0, max);
    const categoria = texto('categoria', 20), talla = texto('talla', 30);
    const min = centavos(url.searchParams.get('min')), max = centavos(url.searchParams.get('max'));
    if (categoria && !CLAVES_CATEGORIA.includes(categoria)) return json({ error: 'Categoría no válida.', categorias: CLAVES_CATEGORIA }, 400);
    if (min === null || max === null) return json({ error: 'Precio no válido.' }, 400);
    const q = texto('q', 60), codigo = texto('codigo', 30), tienda = texto('tienda', 20);
    if (tienda && !esTienda(tienda)) return json({ error: 'Tienda no válida.' }, 400);
    const productos = await buscarProductos(env.DB, { q, codigo, categoria, talla, min, max, tienda }, env.HOST_PORTAL);
    registrarBusqueda(env, 'asistente', q, productos.length, true);   // #1094: el término que recibe la herramienta y cuántas devolvió, no el mensaje de la persona
    // #1161 (WA-13): «Quiero la ED-…» de una pieza que ya se vendió: qué era (categoría, talla y precio; nunca cliente ni existencia), para que
    // el modelo ofrezca algo parecido en el mismo mensaje.
    if (codigo && !productos.length) {
      const v = await env.DB.prepare(`select p.categoria, p.talla, p.precio from productos p where upper(p.codigo) = upper(?) and p.estado_fisico = 'nuevo' and p.precio > 0`)
        .bind(codigo).first<{ categoria: string | null; talla: string | null; precio: number }>();
      if (v) return json({ productos, vendida: { categoria: v.categoria ?? null, talla: v.talla ?? null, precio: pesos(v.precio) } });
    }
    return json({ productos });
  }
  if (url.pathname === '/api/asistente/promocion') return json(await cuposPromocion(env));
  return json({ error: 'Ruta no encontrada.' }, 404);
}
