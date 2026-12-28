/**
 * Pago reportado por la revendedora (#609): su cliente ya pago un apartado por transferencia y ella manda la foto del
 * comprobante y/o la clave de rastreo desde «Mis ventas». El reporte NO da el pedido por pagado: la tienda lo acepta
 * registrando el abono de siempre (pedidos.ts cierra el reporte en el mismo batch) o lo rechaza con motivo. Mientras
 * esta pendiente el cron no vence el apartado. La foto es privada (solo el dueno, como en #603); el aviso al dueno
 * no lleva clave ni datos del cliente. Tablas: migracion 063.
 */
import { guardarYLeer } from './comprobante.ts';
import { dondeSeUso } from './transferencias.ts';
import { avisarDueno } from './avisos.ts';
import { VENDEDORA_EN_LINEA, VENDEDORA_WHATSAPP, pedidosPorId, telefonoDe } from './pedidos.ts';
import { avisarChat, textoPagoRechazado, plantillaPagoRechazado } from './whatsapp-cliente.ts';
import { bancoDe, claveRastreoDe, CLAVE_RASTREO } from '../public/venta.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LLAVE_FOTO = /^comprobantes\/[0-9a-f-]{36}\.jpg$/;
/** Cada foto cuesta una lectura de Claude: tope por venta (las que fallan al subir no cuentan). */
const FOTOS_POR_PEDIDO = 6;
/** Si la tienda rechaza un reporte cuando el apartado ya habia pasado su plazo, la revendedora tiene este margen para mandar el bueno. */
const GRACIA_RECHAZO_MS = 2 * 3_600_000;

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

/** SQL: el pedido (expresion de su id) tiene un pago reportado sin revisar. */
export const hayReportePendiente = (pedidoId: string) =>
  `exists (select 1 from pagos_reportados where pedido_id = ${pedidoId} and estado = 'pendiente')`;

interface PedidoSuyo { id: string; folio: number; estado: string; saldo: number; liquidado_en: string | null; vendedora: string; telefono: string }
const SIN_PAGO = 'Ya no se puede mandar el pago de esta venta. Pregunta a la tienda.';

/**
 * Quien manda el pago. `quien` es lo que queda en reportado_por / subido_por: el correo de la revendedora (dueña = `vendedora`)
 * o 'portal:<id del socio>' (#670, dueño = el `telefono` del socio, de cualquier `vendedora`: tambien paga en linea lo que la tienda levanto
 * por WhatsApp a ese numero), o 'whatsapp' (#1154: el asistente, a nombre del teléfono del chat). `nombre` es solo para el aviso.
 */
export interface Dueno { quien: string; telefono?: string; nombre?: string }
const revendedora = (correo: string): Dueno => ({ quien: correo });
/** #1154: lo que el asistente de WhatsApp reporta a nombre de quien escribe. */
export const QUIEN_WHATSAPP = 'whatsapp';

/**
 * Solo su pedido, abierto y sin dinero registrado; null = no existe (o es de otro: no se distingue). Una compra en línea (#1118) nunca es
 * suya: su teléfono se tecleó sin verificar y se paga con tarjeta, no con transferencia.
 */
async function pedidoSuyo(env: Env, folio: number, dueno: Dueno): Promise<PedidoSuyo | null> {
  const p = await env.DB.prepare('select id, folio, estado, saldo, liquidado_en, vendedora, telefono from pedidos where folio = ?')
    .bind(folio).first<PedidoSuyo>();
  return p && p.vendedora !== VENDEDORA_EN_LINEA && (dueno.telefono === undefined ? p.vendedora === dueno.quien : p.telefono === dueno.telefono) ? p : null;
}
const abierto = (p: PedidoSuyo) => p.estado === 'apartado' && Number(p.saldo) === 0 && !p.liquidado_en;

/** POST /api/vender/apartados/:folio/comprobante: sube la foto de SU apartado y devuelve lo que se leyo (mismo servicio que la caja). */
export const subirFotoDeRevendedora = (folio: number, request: Request, env: Env, correo: string) => subirFoto(folio, request, env, revendedora(correo));

export async function subirFoto(folio: number, request: Request, env: Env, dueno: Dueno): Promise<Response> {
  const p = await pedidoSuyo(env, folio, dueno);
  if (!p) return json({ error: 'El pedido no existe.' }, 404);
  if (!abierto(p)) return json({ error: SIN_PAGO }, 409);
  // ponytail: el tope se lee antes de subir; dos fotos a la vez pueden pasarse por una. Mejora: contar dentro del insert.
  const subidas = (await env.DB.prepare('select count(*) as n from comprobantes_subidos where pedido_id = ?').bind(p.id).first<{ n: number }>())?.n ?? 0;
  if (subidas >= FOTOS_POR_PEDIDO) return json({ error: 'Ya mandaste varias fotos de esta venta. Escribe la clave de rastreo o pide ayuda a la tienda.' }, 429);
  const r = await guardarYLeer(request, env);
  if (r instanceof Response) return r;
  await env.DB.prepare('insert into comprobantes_subidos (comprobante_key, pedido_id, subido_por, subido_en) values (?, ?, ?, ?)')
    .bind(r.key, p.id, dueno.quien, new Date().toISOString()).run();
  return json(r);
}

interface Reporte { id: number; pedido_id: string; estado: string; motivo: string; reportado_por: string; reportado_en: string }
const reporteDe = (r: Reporte) => ({ id: r.id, estado: r.estado, motivo: r.motivo, reportado_en: r.reportado_en });

const error = (mensaje: string, campo: string, status = 400) => json({ error: mensaje, campo }, status);

/** POST /api/vender/apartados/:folio/pago: `id` (UUID del navegador) hace idempotente el reintento. */
export const reportarPagoDeRevendedora = (folio: number, request: Request, env: Env, ctx: ExecutionContext, correo: string) =>
  reportarPago(folio, request, env, ctx, revendedora(correo));

export const reportarPago = async (folio: number, request: Request, env: Env, ctx: ExecutionContext, dueno: Dueno): Promise<Response> =>
  reportarPagoCon(folio, await request.json().catch(() => null) as Record<string, unknown> | null, request, env, ctx, dueno);

/** Lo mismo con el cuerpo ya leído: lo usa también el asistente de WhatsApp (#1154), que arma el reporte con lo que se leyó de la foto. */
async function reportarPagoCon(folio: number, c: Record<string, unknown> | null, request: Request, env: Env, ctx: ExecutionContext, dueno: Dueno,
  verificar = false): Promise<Response> {
  if (!c || typeof c !== 'object' || Array.isArray(c) || typeof c.id !== 'string' || !UUID.test(c.id)) return json({ error: 'Identificador inválido.' }, 400);
  const p = await pedidoSuyo(env, folio, dueno);
  if (!p) return json({ error: 'El pedido no existe.' }, 404);
  const leerPrevio = () => env.DB.prepare('select id, pedido_id, estado, motivo, reportado_por, reportado_en from pagos_reportados where solicitud_id = ?')
    .bind(c.id).first<Reporte>();
  const responder = (previo: Reporte) => previo.pedido_id === p.id && previo.reportado_por === dueno.quien
    ? json({ reporte: reporteDe(previo) }) : json({ error: 'El identificador ya corresponde a otro reporte.' }, 409);
  const previo = await leerPrevio();
  if (previo) return responder(previo);
  if (!abierto(p)) return json({ error: SIN_PAGO }, 409);

  const clave = claveRastreoDe(c.clave_rastreo);
  if (clave && !CLAVE_RASTREO.test(clave)) return error('La clave de rastreo lleva de 6 a 30 letras y números, sin acentos, guiones ni símbolos.', 'clave');
  const banco = bancoDe(c.banco_emisor);
  if (banco === undefined) return error('Ese banco no está en la lista.', 'banco');
  const monto = c.monto == null || c.monto === '' ? null : Number(c.monto);
  if (monto !== null && (!Number.isSafeInteger(monto) || monto <= 0)) return error('El monto del comprobante no es válido.', 'monto');
  const foto = c.comprobante_key == null || c.comprobante_key === '' ? null : String(c.comprobante_key);
  if (foto !== null && !(LLAVE_FOTO.test(foto) && await env.DB.prepare(
    'select 1 as x from comprobantes_subidos where comprobante_key = ? and pedido_id = ? and subido_por = ?').bind(foto, p.id, dueno.quien).first()))
    return error('Esa foto no es de esta venta. Súbela otra vez.', 'foto');
  if (!clave && !foto) return error('Manda la foto del comprobante o escribe la clave de rastreo.', 'clave');
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(c.fecha_comprobante)) && !Number.isNaN(Date.parse(String(c.fecha_comprobante))) ? String(c.fecha_comprobante) : null;

  // Una clave sirve para un solo pago: ni ya registrada, ni esperando en el reporte de otra venta. No se dice de cual (es ajena).
  if (clave && (await dondeSeUso(env, clave) !== null || await env.DB.prepare(
    "select 1 as x from pagos_reportados where clave_rastreo = ? and estado = 'pendiente' and pedido_id != ?").bind(clave, p.id).first()))
    return error('Esa clave ya se usó en otro pago. Pídele a tu cliente el comprobante de esta transferencia.', 'clave', 409);

  const ahora = new Date().toISOString();
  let marca;
  try {
    // `verificar` (#1154): entra a la cola del CEP de Banxico solo si quedó con clave, banco y monto; si no, se revisa a mano como siempre.
    marca = await env.DB.prepare(`insert into pagos_reportados (pedido_id, solicitud_id, clave_rastreo, banco_emisor, monto, comprobante_key, fecha_comprobante, reportado_por, reportado_en, cep_estado)
      select ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, case when ${verificar ? '?3 is not null and ?4 is not null and ?5 is not null' : '0'} then 'pendiente' else 'no_aplica' end
      where exists (select 1 from pedidos where id = ?1 and estado = 'apartado' and saldo = 0 and liquidado_en is null
        and ${dueno.telefono === undefined ? 'vendedora = ?8' : 'telefono = ?10'})`)
      .bind(p.id, c.id, clave || null, banco, monto, foto, fecha, dueno.quien, ahora, ...(dueno.telefono === undefined ? [] : [dueno.telefono])).run();
  } catch (e) {
    // Dos envios a la vez: el segundo choca con la solicitud o con el unico pendiente del pedido.
    const ya = await leerPrevio();
    if (ya) return responder(ya);
    if (String(e).includes('UNIQUE')) return json({ error: 'Ya mandaste un pago de esta venta: la tienda lo está revisando.' }, 409);
    throw e;
  }
  if (!marca.meta.changes) return json({ error: SIN_PAGO }, 409);
  const creado = (await leerPrevio())!;
  // Sin clave ni telefono en el aviso. El socio del portal va con su nombre y «desde el portal».
  const nombre = dueno.telefono !== undefined ? dueno.nombre || 'Un socio'
    : (await env.DB.prepare('select nombre from usuarios where correo = ?').bind(dueno.quien).first<{ nombre: string }>())?.nombre || dueno.quien.split('@')[0];
  // #1154: el que va a verificarse solo con Banxico no pide revisión todavía; si Banxico no lo confirma, avisa cep.ts.
  const enCola = verificar && !!await env.DB.prepare("select 1 as x from pagos_reportados where solicitud_id = ? and cep_estado = 'pendiente'").bind(c.id).first();
  if (!enCola) avisarDueno(env, ctx, request, 'Pago reportado', `${nombre} mandó el pago de P-${folio}${dueno.quien === QUIEN_WHATSAPP ? ' por WhatsApp' : dueno.telefono !== undefined ? ' desde el portal' : ''}.`,
    { frase: 'Revísalo y regístralo o recházalo en', ruta: `/avisos?ver=P-${folio}` });
  return json({ reporte: reporteDe(creado) }, 201);
}

/**
 * Comprobante que llega por el chat de WhatsApp (#1154): `POST /api/asistente/comprobante?telefono=&id=` con la imagen JPEG, solo con el
 * token del asistente. El dueño es el teléfono del chat (Meta ya lo verificó). La foto paga el apartado MÁS ANTIGUO de ese teléfono que
 * sigue sin dinero y sin reporte por revisar, solo de los que se apartaron en el chat (los del portal se pagan en el portal). Se guarda y se lee como cualquier otra
 * (`subirFoto`) y queda como pago reportado (`reportarPagoCon`): NO da el pedido por pagado. `id` (UUID que el Worker deriva del mensaje)
 * hace idempotente el reintento. `motivo` le dice al Worker qué contestar; nunca devuelve la clave ni el banco.
 */
export async function comprobanteDeWhatsApp(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const fallo = (error: string, motivo: string, status: number, extra: Record<string, unknown> = {}) => json({ error, motivo, ...extra }, status);
  const telefono = telefonoDe(url.searchParams.get('telefono'));
  const id = url.searchParams.get('id') ?? '';
  if (!telefono || !UUID.test(id)) return fallo('Solicitud inválida.', 'solicitud', 400);
  const dueno: Dueno = { quien: QUIEN_WHATSAPP, telefono };
  const previo = await env.DB.prepare(`select d.folio, r.monto, r.clave_rastreo is not null and r.banco_emisor is not null as legible, r.cep_estado
    from pagos_reportados r join pedidos d on d.id = r.pedido_id where r.solicitud_id = ? and r.reportado_por = ? and d.telefono = ?`)
    .bind(id, QUIEN_WHATSAPP, telefono).first<{ folio: number; monto: number | null; legible: number; cep_estado: string }>();
  if (previo) return json({ folio: previo.folio, monto: previo.monto, legible: previo.legible === 1, verificando: previo.cep_estado === 'pendiente' });
  const propios = `d.telefono = ?1 and d.estado = 'apartado' and d.saldo = 0 and d.liquidado_en is null and d.vendedora = '${VENDEDORA_WHATSAPP}'`;
  // #1161 (WA-04): el Worker manda `folio` (el apartado por pagar más reciente del chat); si es de este teléfono y sigue abierto, va primero.
  const folio = Number(url.searchParams.get('folio'));
  const p = await env.DB.prepare(`select d.folio, d.cliente from pedidos d where ${propios} and not ${hayReportePendiente('d.id')} order by d.folio = ?2 desc, d.creado_en, d.folio limit 1`)
    .bind(telefono, Number.isSafeInteger(folio) && folio > 0 ? folio : 0).first<{ folio: number; cliente: string }>();
  if (!p) {
    const enRevision = await env.DB.prepare(`select d.folio from pedidos d where ${propios} and ${hayReportePendiente('d.id')} order by d.creado_en limit 1`)
      .bind(telefono).first<{ folio: number }>();
    return enRevision ? fallo('Ese apartado ya tiene un pago en revisión.', 'en_revision', 409, { folio: enRevision.folio })
      : fallo('No hay un apartado por pagar.', 'sin_apartado', 404);
  }
  const foto = await subirFoto(p.folio, request, env, dueno);
  if (foto.status !== 200) return fallo('No se pudo guardar la foto.', foto.status === 429 ? 'muchas_fotos' : foto.status === 415 || foto.status === 413 ? 'imagen' : 'otro', foto.status, { folio: p.folio });
  const { key, lectura } = await foto.json() as { key: string; lectura: { clave: string; banco_emisor: string; monto: number; fecha: string } | null };
  const r = await reportarPagoCon(p.folio, { id, comprobante_key: key, clave_rastreo: lectura?.clave || null, banco_emisor: lectura?.banco_emisor || null,
    monto: lectura?.monto || null, fecha_comprobante: lectura?.fecha || null }, request, env, ctx, { ...dueno, nombre: p.cliente }, verificaSolo(env));
  if (r.status !== 200 && r.status !== 201) {
    const falla = await r.json().catch(() => ({})) as { error?: string; campo?: string };
    return fallo(String(falla.error ?? 'No se pudo registrar el pago.'), r.status === 409 && falla.campo === 'clave' ? 'clave_usada' : r.status === 409 ? 'en_revision' : 'otro', r.status, { folio: p.folio });
  }
  const verificando = !!await env.DB.prepare("select 1 as x from pagos_reportados where solicitud_id = ? and cep_estado = 'pendiente'").bind(id).first();
  return json({ folio: p.folio, monto: lectura?.monto || null, legible: Boolean(lectura?.clave && lectura?.banco_emisor), verificando }, 201);
}

/**
 * #1154, parte 2: ¿los pagos reportados por WhatsApp se verifican solos con Banxico? Solo con el service token del script configurado
 * (CEP_CLIENT_ID) y el interruptor CEP_REPORTES = 'si', que se prende cuando el script ya corre (docs/CEP-BANXICO.md). Apagado, todo se
 * revisa a mano en /pedidos como siempre.
 */
export const verificaSolo = (env: Env) => Boolean(env.CEP_CLIENT_ID) && env.CEP_REPORTES === 'si';

/**
 * Lo ultimo que paso con el reporte de cada pedido de su dueno (60 dias): la revendedora por `vendedora` (chip de «Mis ventas»)
 * o el socio del portal por `telefono` (#669, «Mis apartados»; tambien salen los que levanto la tienda a ese numero).
 */
export async function reportesDe(env: Env, dueno: 'vendedora' | 'telefono', valor: string, desde: string) {
  const { results } = await env.DB.prepare(`select d.folio, r.estado, r.motivo, r.reportado_en
    from pagos_reportados r join pedidos d on d.id = r.pedido_id
    where d.${dueno === 'telefono' ? 'telefono' : 'vendedora'} = ? and r.reportado_en >= ? and r.id = (select max(id) from pagos_reportados where pedido_id = r.pedido_id)`)
    .bind(valor, desde).all<{ folio: number; estado: string; motivo: string; reportado_en: string }>();
  return new Map(results.map(({ folio, ...resto }) => [folio, resto]));
}
export const reportesDeRevendedora = (env: Env, correo: string, desde: string) => reportesDe(env, 'vendedora', correo, desde);

/** Los reportes por revisar, por id de pedido: /pedidos los pone junto a su apartado. La llave de la foto no es publica (solo el dueno la sirve). */
export async function reportesPendientes(env: Env) {
  const { results } = await env.DB.prepare(`select r.id, r.pedido_id, r.clave_rastreo as clave, r.banco_emisor, r.monto, r.comprobante_key,
      r.fecha_comprobante, r.reportado_en,
      case when r.reportado_por like 'portal:%' or r.reportado_por = '${QUIEN_WHATSAPP}' then d.cliente else coalesce(nullif(u.nombre, ''), r.reportado_por) end as revendedora,
      (r.reportado_por like 'portal:%') as desde_portal, (r.reportado_por = '${QUIEN_WHATSAPP}') as por_whatsapp, r.cep_estado
    from pagos_reportados r join pedidos d on d.id = r.pedido_id left join usuarios u on u.correo = r.reportado_por where r.estado = 'pendiente'`)
    .all<{ id: number; pedido_id: string; [campo: string]: unknown }>();
  return new Map(results.map(({ pedido_id, ...resto }) => [pedido_id, resto]));
}

interface FilaPago {
  id: number | string; tipo: 'transferencia' | 'tarjeta'; estado: string; pedido_id: string; por: string; canal: string; monto: number | null;
  clave: string | null; banco_emisor: string | null; foto: number; cep_estado: string | null; motivo: string; reportado_en: string;
  revisado_en: string | null; revisado_por: string | null; por_revisar: number;
}
const DIAS_PAGOS = 90;
const TOPE_PAGOS = 200;

/**
 * #1291: los pagos que llegan desde el sitio, el portal y WhatsApp: lo pendiente siempre; lo demás, de los últimos 90 días. `por_revisar` es
 * lo que espera a una persona. Tarjeta (solo con dinero pagado): `por_confirmar` = pendiente (se revisa si ya no falta separar y no se
 * aplicó), `aplicado` = aceptado, `reembolsado` = reembolsado, salvo que el reembolso haya fallado, que vuelve a pendiente. Nunca salen
 * la llave de la foto ni la clave del ticket en línea.
 */
export async function pagosDelSitio(env: Env): Promise<(Record<string, unknown> & { por_revisar: boolean })[]> {
  const desde = new Date(Date.now() - DIAS_PAGOS * 86_400_000).toISOString();
  const transferencias = env.DB.prepare(`select r.id, 'transferencia' as tipo, r.estado, r.pedido_id, r.reportado_por as por,
      coalesce(nullif(u.nombre, ''), r.reportado_por) as canal, r.monto, r.clave_rastreo as clave, r.banco_emisor, r.comprobante_key is not null as foto,
      r.cep_estado, r.motivo, r.reportado_en, r.revisado_en, coalesce(nullif(v.nombre, ''), r.revisado_por) as revisado_por,
      r.estado = 'pendiente' and r.cep_estado <> 'pendiente' as por_revisar
    from pagos_reportados r left join usuarios u on u.correo = r.reportado_por left join usuarios v on v.correo = r.revisado_por
    where r.estado = 'pendiente' or r.reportado_en >= ? order by r.estado <> 'pendiente', r.reportado_en desc limit ${TOPE_PAGOS}`).bind(desde);
  const fallido = `(g.estado = 'reembolsado' and exists (select 1 from reembolsos_en_linea x where x.pedido_id = g.pedido_id and x.estado = 'fallido'))`;
  const tarjetas = env.DB.prepare(`select g.pago_id as id, 'tarjeta' as tipo,
      case when g.estado = 'por_confirmar' or ${fallido} then 'pendiente' when g.estado = 'aplicado' then 'aceptado' else 'reembolsado' end as estado,
      g.pedido_id, '' as por, 'En línea' as canal, g.pagado as monto, null as clave, null as banco_emisor, 0 as foto, null as cep_estado,
      case when ${fallido} then 'El reembolso falló' else '' end as motivo, coalesce(g.aprobado_en, g.creado_en) as reportado_en,
      g.aplicado_en as revisado_en, null as revisado_por,
      ${fallido} or (g.estado = 'por_confirmar' and not exists (select 1 from pedido_lineas l where l.pedido_id = g.pedido_id and l.separada_en is null)) as por_revisar
    from pagos_en_linea g
    where g.pagado > 0 and (g.estado = 'por_confirmar' or ${fallido} or coalesce(g.aprobado_en, g.creado_en) >= ?)
    order by (g.estado = 'por_confirmar' or ${fallido}) desc, reportado_en desc limit ${TOPE_PAGOS}`).bind(desde);
  const filas = (await Promise.all([transferencias.all<FilaPago>(), tarjetas.all<FilaPago>()])).flatMap((r) => r.results)
    .sort((a, b) => Number(a.estado !== 'pendiente') - Number(b.estado !== 'pendiente') || b.reportado_en.localeCompare(a.reportado_en))
    .slice(0, TOPE_PAGOS).sort((a, b) => b.reportado_en.localeCompare(a.reportado_en));
  const pedidos = new Map((await pedidosPorId(env, filas.map((f) => f.pedido_id))).map((p) => [p.id, p]));
  return filas.map(({ pedido_id, por, canal, foto, por_revisar, id, tipo, estado, ...resto }) => {
    const p = pedidos.get(pedido_id)!;
    return { id, tipo, estado, folio: p.folio, cliente: p.cliente, telefono: p.telefono,
      canal: por.startsWith('portal:') ? 'Portal' : por === QUIEN_WHATSAPP ? 'WhatsApp' : canal,
      pedido_estado: p.estado, recoge_en_nombre: p.recoge_en_nombre, total: p.subtotal + Number(p.envio), faltante: p.faltante,
      piezas: p.lineas.map(({ producto_id, codigo, nombre, cantidad }) => ({ producto_id, codigo, nombre, cantidad })),
      ...resto, foto: !!foto, por_revisar: !!por_revisar };
  });
}

/** POST /api/pedidos/:folio/rechazar-pago { motivo }: quien puede recibir abonos. */
export async function rechazarPago(folio: number, request: Request, env: Env, correo: string, ctx?: ExecutionContext): Promise<Response> {
  const c = await request.json().catch(() => ({})) as { motivo?: unknown };
  const motivo = String(c.motivo ?? '').replace(/\s+/g, ' ').trim();
  if (!motivo || motivo.length > 140) return json({ error: 'Escribe en pocas palabras por qué (hasta 140 letras). Quien lo mandó lo verá.' }, 400);
  const pedido = await env.DB.prepare('select id from pedidos where folio = ?').bind(folio).first<{ id: string }>();
  if (!pedido) return json({ error: 'El pedido no existe.' }, 404);
  const momento = new Date();
  const ahora = momento.toISOString();
  const gracia = new Date(momento.getTime() + GRACIA_RECHAZO_MS).toISOString();
  const [marca] = await env.DB.batch([
    env.DB.prepare("update pagos_reportados set estado = 'rechazado', motivo = ?, revisado_por = ?, revisado_en = ? where pedido_id = ? and estado = 'pendiente'")
      .bind(motivo, correo, ahora, pedido.id),
    // Vuelve a regir el plazo de siempre; si ya habia pasado (el cron lo saltaba por el reporte), un margen corto para que ella mande el bueno.
    env.DB.prepare(`update pedidos set vence_en = ?1, actualizado_en = ?2 where id = ?3 and estado = 'apartado' and vence_en <= ?2
      and exists (select 1 from pagos_reportados where pedido_id = ?3 and estado = 'rechazado' and revisado_en = ?2)`)
      .bind(gracia, ahora, pedido.id),
  ]);
  if (!marca.meta.changes) return json({ error: 'Ya no hay un pago por revisar en este pedido. Actualiza la lista.' }, 409);
  // #1154: a quien apartó por WhatsApp se le dice en su chat (solo si el pedido salió de ahí; nunca lanza).
  const aviso = avisarChat(env, pedido.id, 'pago_rechazado', ahora, textoPagoRechazado(folio, motivo), plantillaPagoRechazado(folio, motivo));
  if (ctx) ctx.waitUntil(aviso); else await aviso;
  return json({ ok: true, folio });
}

/** GET /api/pagos-reportados/:id/comprobante: la foto, solo para el dueno (la ruta es suya en cuentas.ts por omision); nunca en cache. */
export async function verFotoReportada(env: Env, id: number): Promise<Response> {
  const f = await env.DB.prepare('select comprobante_key from pagos_reportados where id = ?').bind(id).first<{ comprobante_key: string | null }>();
  const objeto = f?.comprobante_key ? await env.FOTOS.get(f.comprobante_key) : null;
  if (!objeto) return json({ error: 'Este reporte no tiene foto.' }, 404);
  return new Response(objeto.body, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}
