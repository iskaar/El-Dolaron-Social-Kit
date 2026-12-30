/**
 * Pago con tarjeta en línea (Issue #1118, diseño en docs/PAGO-EN-LINEA-MERCADO-PAGO.md). Vive en el host público, detrás de su tope
 * por IP. La compra es un pedido más de pedidos.ts con dueño 'en-linea' y 30 minutos para pagar; el estado del pago vive en
 * `pagos_en_linea` (migración 099). Sin los tres secretos de Mercado Pago todo responde 404 (R18).
 * El log nunca lleva teléfono, correo ni dirección del cliente.
 */
import { mpActivo, crearPreferencia, crearPago, cerrarPago, leerPago, reembolsar, firmaValida, pagosAprobados, pagosDe, type PagoNuevo } from './mercadopago.ts';
import { CORREO_VALIDO, correoACliente } from './correo-cliente.ts';
import { crearPedidoEnLinea, cancelarEnLinea, telefonoDe, ventaDePaquete, pedidoPor, devolverApartado, VENDEDORA_EN_LINEA } from './pedidos.ts';
import { avisarSeparar, nombreTienda } from './avisos-pedidos.ts';
import { pushADuenos } from './push.ts';
import { correoADuenos } from './avisos.ts';
import { iguales, conciliarSeguro } from './mercadolibre.ts';
import { TIENDA_CENTRAL } from './cuentas.ts';
import { ORIGEN_SITIO } from './catalogo.ts';
import { pesosExactos, viernesDeEnvio } from '../public/venta.js';
import { fechaCorta } from '../public/catalogo-ficha.js';
import { horaLegible } from '../public/vender.js';

/**
 * La caja virtual del dinero de Mercado Pago (R6): sus abonos van a `pedido_movimientos` como los de cualquier caja, pero no es de
 * ninguna tienda (`cajaDe` nunca la devuelve), así que ningún corte la toma; Reportes la muestra como forma «en línea».
 */
export const CAJA_EN_LINEA = 'en-linea';
/** R12: un pedido pagado y confirmado no vence ni pierde su saldo; espera a que lo recojan. */
const SIN_VENCER = '9999-12-31T00:00:00.000Z';

// R15: pedidos sin pagar a la vez por teléfono o por correo, y de todos los invitados. Las piezas por pedido las topa PIEZAS_PORTAL.
const SIN_PAGAR_POR_CLIENTE = 2;
const SIN_PAGAR_EN_TIENDA = 20;

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const invalido = (error: string, campo: string) => json({ error, campo }, 400);
const sinPago = () => json({ error: 'No pudimos abrir el pago. Intenta de nuevo.' }, 502);
const texto = (valor: unknown) => String(valor ?? '').replace(/\s+/g, ' ').trim();

/** La clave del ticket (R16): 32 bytes al azar en base64url, 43 caracteres. */
const claveTicket = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// ponytail: el módulo sesga apenas (2^32 no es múltiplo de 10^6); da igual para el respaldo que se teclea junto al folio.
const claveCorta = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');

/** #1316: ¿la compra vive en eldolaron.com? Solo producción lo prende: el sitio siempre habla con la API de producción. */
export const compraEnSitio = (env: Env) => mpActivo(env) && env.COMPRA_EN_SITIO === 'si';
/** #1318: la Public Key con la que eldolaron.com enseña el formulario de tarjeta; '' = apagado (se sigue yendo a la página de Mercado Pago). */
export const tarjetaEnSitio = (env: Env) =>
  compraEnSitio(env) && /^(APP_USR|TEST)-[A-Za-z0-9-]{10,80}$/.test(env.MP_LLAVE_PUBLICA ?? '') ? env.MP_LLAVE_PUBLICA! : '';
/** El ticket que va en los correos. La misma ruta abre en los dos hosts; los enlaces ya enviados del portal siguen valiendo. */
const enlaceTicket = (env: Env, clave: string) => `${compraEnSitio(env) ? ORIGEN_SITIO : `https://${env.HOST_PORTAL}`}/pedido/${clave}`;

/** null = la ruta no es del pago en línea. */
export async function rutaEnLinea(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response | null> {
  if (!url.pathname.startsWith('/api/en-linea/')) return null;
  if (!mpActivo(env)) return json({ error: 'Ruta no encontrada.' }, 404);
  if (url.pathname === '/api/en-linea/comprar')
    return request.method === 'POST' ? comprar(request, env, url, ctx) : json({ error: 'Método no permitido.' }, 405);
  // Todo lo que cuelgue de aquí es un ticket: una clave mal formada da el mismo 404. Solo se le agregan `/cancelar` (#1130) y `/pagar` (#1318).
  const ticket = /^\/api\/en-linea\/ticket\/(.*?)(\/cancelar|\/pagar)?$/.exec(url.pathname);
  if (ticket) {
    if (ticket[2] === '/pagar' && !tarjetaEnSitio(env)) return json({ error: 'Ruta no encontrada.' }, 404);
    if (request.method !== (ticket[2] ? 'POST' : 'GET')) return json({ error: 'Método no permitido.' }, 405);
    if (ticket[2] === '/pagar') return pagarTicket(request, env, url, ctx, ticket[1]);
    return ticket[2] ? cancelarTicket(env, ctx, ticket[1]) : verTicket(env, ctx, ticket[1], url.searchParams.get('pago'));
  }
  return json({ error: 'Ruta no encontrada.' }, 404);
}

/* ---------- el ticket del cliente (R16) ---------- */

type EstadoTicket = 'por_pagar' | 'confirmando' | 'confirmado' | 'listo' | 'enviado' | 'entregado' | 'cancelado';
/** La clave del ticket: 43 caracteres base64url. Lo que no la parece ni llega a la base. */
const CLAVE_TICKET = /^[A-Za-z0-9_-]{43}$/;

interface FilaTicket { pedido_id: string; clave: string; clave_corta: string; correo: string; url_pago: string; pago: string; pagado: number; reembolsado: number }
const leerFilaTicket = (env: Env, columna: 'g.clave' | 'g.pedido_id', valor: string) => env.DB.prepare(
  `select g.pedido_id, g.clave, g.clave_corta, g.correo, g.url_pago, g.estado as pago, g.pagado, g.reembolsado
   from pagos_en_linea g join pedidos p on p.id = g.pedido_id where p.vendedora = ? and ${columna} = ?`).bind(VENDEDORA_EN_LINEA, valor).first<FilaTicket>();

/**
 * Lo que ve el cliente de su pedido: sin su teléfono, correo ni dirección y sin la clave del ticket. `clave_corta` y `qr` (`EDL-<folio>-<clave
 * corta>`, lo que lee el lector en caja) solo en `'listo'`; `url_pago` y `codigos` solo en `'por_pagar'`. Estados: sin pagar y vigente → `por_pagar`; sin
 * pagar y vencido, o pago reembolsado → `cancelado`; pago por confirmar → `confirmando`; aplicado: recoger → `confirmado` (alguna pieza aún
 * viaja a la tienda), `listo` (todas ya están donde se recoge) o `entregado`; envío → `confirmado` (sin guía) o `enviado`.
 */
async function armarTicket(env: Env, g: FilaTicket) {
  const p = await pedidoPor(env, 'id = ?', g.pedido_id);
  if (!p) return null;
  const { results: faltantes } = await env.DB.prepare(`select nombre, importe from reembolsos_en_linea where pedido_id = ? and motivo = 'faltante' order by creado_en, id`)
    .bind(g.pedido_id).all<{ nombre: string; importe: number }>();
  // De `reembolsado` (que cuenta desde que se guarda la intención), lo que Mercado Pago aún no devuelve: pendiente o fallido. Un duplicado no
  // cuenta en `reembolsado` (es otro pago), así que tampoco aquí.
  // `aparte`: lo que gerencia marcó como resuelto, que devuelve por su cuenta y no por Mercado Pago.
  const pendiente = await env.DB.prepare(`select coalesce(sum(case when estado <> 'hecho' then importe end), 0) as n,
      coalesce(sum(case when id in (select id from reembolsos_resueltos) then importe end), 0) as aparte
    from reembolsos_en_linea where pedido_id = ? and motivo <> 'duplicado'`).bind(g.pedido_id).first<{ n: number; aparte: number }>();
  const muerto = p.estado === 'cancelado' || p.estado === 'vencido';
  const estado: EstadoTicket = g.pago === 'reembolsado' ? 'cancelado'
    : g.pago === 'creado' ? (p.estado === 'apartado' && p.vence_en > new Date().toISOString() ? 'por_pagar' : 'cancelado')
    : muerto ? 'cancelado'
    : g.pago === 'por_confirmar' ? 'confirmando'
    : p.entrega === 'envio' ? (p.guia ? 'enviado' : 'confirmado')
    : p.estado === 'vendido' ? 'entregado'
    : p.lista_para_entregar ? 'listo' : 'confirmado';
  return {
    folio: p.folio, estado,
    lineas: p.lineas.map((l) => ({ nombre: l.nombre, precio: l.precio * l.cantidad })),
    faltantes, total: p.lineas.length ? p.subtotal + p.envio : 0, reembolsado: g.reembolsado,
    // `cobrado`: Mercado Pago llegó a cobrar (el pago pasó de `creado`); `sin_reembolsar`: lo cobrado que aún no se devuelve (un pedido cancelado por la tienda
    // con el pago aplicado lo conserva); `por_reembolsar`: de `reembolsado`, lo que aún no sale de Mercado Pago. Con esto el ticket no afirma ni
    // «no te cobramos» ni «te devolvimos» sin saberlo.
    cobrado: g.pago !== 'creado', sin_reembolsar: g.pagado - g.reembolsado, por_reembolsar: pendiente?.n ?? 0,
    ...(pendiente?.aparte ? { devuelto_aparte: pendiente.aparte } : {}),
    entrega: p.entrega, recoge_en_nombre: p.recoge_en_nombre, viernes_envio: p.entrega === 'envio' ? p.viernes_envio : null, guia: p.guia,
    // `codigos` (#1130): las piezas que retiene, para que el navegador sepa si una compra nueva choca con este pedido (no son dato personal).
    ...(estado === 'por_pagar' ? { url_pago: g.url_pago, codigos: p.lineas.map((l) => l.codigo) } : {}),
    ...(estado === 'listo' ? { clave_corta: g.clave_corta, qr: `EDL-${p.folio}-${g.clave_corta}` } : {}),
  };
}

/**
 * `GET /api/en-linea/ticket/<clave>[?pago=<id>]`: la clave es la única credencial (búsqueda exacta; clave equivocada o mal formada, el mismo 404).
 * Con `?pago=` y el pago aún `creado` (el cliente regresó antes que la notificación) se procesa ese pago primero; solo dígitos, hasta 20, y se
 * responde siempre el ticket de la clave, sea de quien sea ese pago. `json` ya manda `no-store`.
 */
async function verTicket(env: Env, ctx: ExecutionContext, clave: string, pago: string | null): Promise<Response> {
  const noExiste = () => json({ error: 'Ticket no encontrado.' }, 404);
  if (!CLAVE_TICKET.test(clave)) return noExiste();
  let g = await leerFilaTicket(env, 'g.clave', clave);
  if (!g) return noExiste();
  if (g.pago === 'creado' && pago && /^\d{1,20}$/.test(pago)) {
    await procesarPago(env, ctx, pago);   // nunca lanza; 'reintentar' = nada cambió todavía
    g = (await leerFilaTicket(env, 'g.clave', clave)) ?? g;
  }
  const ticket = await armarTicket(env, g);
  return ticket ? json(ticket) : noExiste();
}

/**
 * `POST /api/en-linea/ticket/<clave>/cancelar` (#1130): el cliente cancela su pedido sin pagar; la clave del ticket es su única credencial
 * (la misma validación y el mismo 404 que `verTicket`). Las piezas vuelven a la venta en ese momento. Antes se pregunta a Mercado Pago si ya
 * hay un pago aprobado: si lo hay se procesa (queda `por_confirmar`, o se avisa a gerencia si no cuadra) y NO se cancela; si no se pudo
 * preguntar, tampoco (503). Las condiciones van en SQL dentro del batch (`cancelarEnLinea`): un pago que se registre entre la lectura y el
 * batch gana y nada se cancela. Un pago que llegue después cae en el reembolso tardío (R10). 200 = el ticket ya cancelado; 409 = el ticket
 * como quedó, más `error`, porque esta llamada no canceló nada.
 */
async function cancelarTicket(env: Env, ctx: ExecutionContext, clave: string): Promise<Response> {
  const noExiste = () => json({ error: 'Ticket no encontrado.' }, 404);
  if (!CLAVE_TICKET.test(clave)) return noExiste();
  const g = await leerFilaTicket(env, 'g.clave', clave);
  if (!g) return noExiste();
  const yaPagado = 'Tu pago ya se registró, así que el pedido no se cancela. Tu ticket está en tu correo.';
  // El ticket como quedó, con el porqué de que esta llamada no cancelara.
  const noSePudo = async (error: string) => {
    const ahora = await leerFilaTicket(env, 'g.clave', clave);
    const ticket = ahora && await armarTicket(env, ahora);
    return ticket ? json({ ...ticket, error }, 409) : noExiste();
  };
  const viva = await env.DB.prepare("select 1 as x from pedidos where id = ? and estado = 'apartado'").bind(g.pedido_id).first();
  if (g.pago !== 'creado' || !viva)
    return noSePudo(g.pago !== 'creado' && g.pago !== 'reembolsado' ? yaPagado : 'Este pedido ya no está esperando pago.');
  const sinConfirmar = () => json({ error: 'No pudimos confirmar si ya pagaste. Intenta de nuevo en un momento.' }, 503);
  const pagos = await pagosDe(env, g.pedido_id);
  if (pagos === null) return sinConfirmar();
  const aprobados = pagos.filter((p) => p.estado === 'approved').map((p) => p.id);
  // #1318: un reto del banco a medias en otra pestaña se cierra antes de soltar las piezas.
  for (const p of pagos.filter((x) => ABIERTOS.includes(x.estado))) {
    const quedo = await cerrarPago(env, p.id);
    if (quedo === 'approved') aprobados.push(p.id);
    else if (!cerrado(quedo)) return sinConfirmar();
  }
  if (aprobados.length) {
    for (const id of aprobados) await procesarPago(env, ctx, id);   // nunca lanza
    const despues = await leerFilaTicket(env, 'g.clave', clave);
    return noSePudo(despues && despues.pago !== 'creado' ? yaPagado
      : 'Encontramos un pago de este pedido y lo estamos revisando, así que no se cancela. Escríbenos por WhatsApp con tu folio.');
  }
  if (!await cancelarEnLinea(env, ctx, g.pedido_id, true)) return noSePudo('Tu pedido cambió mientras lo cancelabas. Revisa cómo quedó.');
  const ticket = await armarTicket(env, (await leerFilaTicket(env, 'g.clave', clave)) ?? g);
  return ticket ? json(ticket) : noExiste();
}

/* ---------- pagar con tarjeta dentro del sitio (#1318) ---------- */

/** Pagos que todavía pueden acabar cobrando. */
const ABIERTOS = ['pending', 'in_process', 'authorized'];
const cerrado = (estado: string | null) => estado !== null && !ABIERTOS.includes(estado);
/** Freno a quien prueba tarjetas robadas: pagos que se le aceptan a un pedido. */
const INTENTOS_POR_PEDIDO = 6;

const RECHAZOS: Record<string, string> = {
  cc_rejected_bad_filled_card_number: 'Revisa el número de la tarjeta.',
  cc_rejected_bad_filled_date: 'Revisa la fecha de vencimiento.',
  cc_rejected_bad_filled_security_code: 'Revisa el código de seguridad.',
  cc_rejected_insufficient_amount: 'La tarjeta no tiene saldo suficiente: prueba con otra.',
  cc_rejected_call_for_authorize: 'Tu banco pide que autorices esta compra: hazlo en su app o por teléfono y vuelve a intentar.',
  cc_rejected_card_disabled: 'La tarjeta no está activada para compras en línea: actívala con tu banco o prueba con otra.',
  cc_rejected_max_attempts: 'Esa tarjeta llegó a su límite de intentos: prueba con otra.',
  cc_rejected_3ds_challenge: 'Tu banco no confirmó la compra: intenta otra vez o prueba con otra tarjeta.',
  pending_challenge: 'Tu banco no confirmó la compra: intenta otra vez o prueba con otra tarjeta.',   // el reto se abandonó y se cerró
  cc_rejected_3ds_mandatory: 'Tu banco no confirmó la compra: intenta otra vez o prueba con otra tarjeta.',
};
const rechazado = (detalle = '') => json({ resultado: 'rechazado', mensaje: RECHAZOS[detalle] ?? 'Revisa los datos o prueba con otra tarjeta.' });

/** Un pago aprobado se registra como el de la notificación. Si no se pudo (o no cuadra), `revision`: no hay que pagar otra vez. */
async function registrado(env: Env, ctx: ExecutionContext, pagoId: string): Promise<Response> {
  const r = await procesarPago(env, ctx, pagoId);   // nunca lanza
  return json(r === 'por_confirmar' ? { resultado: 'aprobado' } : r === 'reembolsado' ? { resultado: 'reembolsado' } : { resultado: 'revision', pago: pagoId });
}

/**
 * Lo que se le contesta al navegador por un pago. Lo que queda en revisión se cierra (la preferencia va con `binary_mode: true`; 3DS exige lo
 * contrario): si no, podría cobrarse cuando las piezas ya volvieron a la venta, o además del siguiente intento.
 */
async function resultadoDe(env: Env, ctx: ExecutionContext, p: PagoNuevo): Promise<Response> {
  if (p.estado === 'approved') return registrado(env, ctx, p.id);
  if (p.estado === 'pending' && p.reto) return json({ resultado: 'reto', pago: p.id, reto: p.reto });
  if (p.estado === 'rejected' || p.estado === 'cancelled') return rechazado(p.detalle);
  if (p.estado === 'refunded') return json({ resultado: 'reembolsado' });
  if (ABIERTOS.includes(p.estado)) {
    const quedo = await cerrarPago(env, p.id);
    if (quedo === 'approved') return registrado(env, ctx, p.id);
    if (cerrado(quedo)) return rechazado(p.detalle);
  }
  return json({ resultado: 'revision', pago: p.id });
}

/**
 * `POST /api/en-linea/ticket/<clave>/pagar`: la clave es la única credencial. `{ token, medio, emisor?, dispositivo? }` cobra; `{ pago }`
 * pregunta cómo quedó (después del reto del banco) y `{ pago, cerrar: true }` cierra un reto abandonado. Monto, correo y referencia salen
 * de D1: del navegador no se cree nada de eso.
 * Para el navegador, un 4xx o `motivo: 'sin_cobro'` es «seguro no se cobró»; cualquier otra falla es «no se sabe» y repite el mismo cuerpo.
 */
async function pagarTicket(request: Request, env: Env, url: URL, ctx: ExecutionContext, clave: string): Promise<Response> {
  const noExiste = () => json({ error: 'Ticket no encontrado.' }, 404);
  if (!CLAVE_TICKET.test(clave)) return noExiste();
  const leerFila = () => env.DB.prepare(`select g.pedido_id, g.correo, g.esperado, g.estado as pago, p.folio, p.estado as pedido_estado, p.vence_en
    from pagos_en_linea g join pedidos p on p.id = g.pedido_id where p.vendedora = ? and g.clave = ?`).bind(VENDEDORA_EN_LINEA, clave)
    .first<{ pedido_id: string; correo: string; esperado: number; pago: string; folio: number; pedido_estado: string; vence_en: string }>();
  const g = await leerFila();
  if (!g) return noExiste();
  const c = await request.json().catch(() => null) as Record<string, unknown> | null;
  const malo = () => json({ error: 'Datos de pago inválidos.' }, 400);
  if (!c || typeof c !== 'object' || Array.isArray(c)) return malo();
  const noSeSabe = () => json({ error: 'No supimos si el pago pasó. No pagues otra vez todavía.', motivo: 'sin_respuesta' }, 504);
  const sinCobro = () => json({ error: 'No pudimos cobrar. No se hizo ningún cargo: intenta de nuevo en un momento.', motivo: 'sin_cobro' }, 502);

  if (c.pago !== undefined) {
    const id = String(c.pago);
    if (!/^\d{1,20}$/.test(id)) return malo();
    const p = await leerPago(env, id);
    if (p === null) return noSeSabe();
    if (p === 'no_existe' || p.referencia !== g.pedido_id) return noExiste();
    // Con el reto abierto no se cierra (Mercado Pago tarda un poco en enterarse de lo que contestó el banco), salvo que el navegador lo dé por abandonado.
    return p.estado === 'pending' && c.cerrar !== true ? json({ resultado: 'pendiente', pago: id }) : resultadoDe(env, ctx, { id, estado: p.estado, detalle: p.detalle, reto: null });
  }

  const token = String(c.token ?? ''), medio = String(c.medio ?? ''), emisor = String(c.emisor ?? '');
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(token) || !/^[a-z_]{2,30}$/.test(medio) || !/^(\d{1,20})?$/.test(emisor)) return malo();
  const dispositivo = /^[\w:.-]{1,200}$/.test(String(c.dispositivo ?? '')) ? String(c.dispositivo) : '';
  if (g.pago !== 'creado') return json({ resultado: g.pago === 'reembolsado' ? 'reembolsado' : 'aprobado' });
  if (g.pedido_estado !== 'apartado' || g.vence_en <= new Date().toISOString())
    return json({ error: 'Este pedido ya no está esperando pago. No se hizo ningún cargo.', motivo: 'vencido' }, 409);

  const pagos = await pagosDe(env, g.pedido_id);
  if (pagos === null) return sinCobro();
  const aprobados = pagos.filter((p) => p.estado === 'approved');
  if (aprobados.length) {
    for (const p of aprobados) await procesarPago(env, ctx, p.id);   // nunca lanza
    const ahora = (await leerFila())?.pago;
    return json(ahora === 'creado' ? { resultado: 'revision', pago: aprobados[0].id } : { resultado: ahora === 'reembolsado' ? 'reembolsado' : 'aprobado' });
  }
  const intento = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${g.pedido_id}:${token}`)))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  // La repetición del mismo cuerpo (tras un 504) va directo al POST: la llave devuelve el mismo pago, y no hay que cerrárselo ni contarlo.
  if (!pagos.some((p) => p.intento === intento)) {
    // ponytail: el tope y los abiertos salen de la búsqueda, que tarda en enterarse; varias pestañas a la vez pueden pasarse (frena el tope por IP).
    if (pagos.length >= INTENTOS_POR_PEDIDO)
      return json({ error: 'Se hicieron demasiados intentos con este pedido. No se hizo ningún cargo.', motivo: 'tope' }, 409);
    for (const p of pagos.filter((x) => ABIERTOS.includes(x.estado))) {
      const quedo = await cerrarPago(env, p.id);
      if (quedo === 'approved') return registrado(env, ctx, p.id);
      if (!cerrado(quedo)) return json({ resultado: 'revision', pago: p.id });
    }
  }
  const nuevo = await crearPago(env, { pedidoId: g.pedido_id, folio: g.folio, total: g.esperado, correo: g.correo, token, medio, emisor, dispositivo,
    intento, urlAviso: `${url.origin}/api/mp/notificaciones/${env.MP_RUTA_NOTIFICACIONES}` });
  return nuevo === 'sin_cobro' ? sinCobro() : nuevo === null ? noSeSabe() : resultadoDe(env, ctx, nuevo);
}

/**
 * El correo de «listo» (#1118): un pedido para recoger que ya está en su tienda, o un envío ya confirmado, avisa una sola vez; la guarda es el
 * update de `listo_avisado_en` (cuenta quien lo cambió). Lo llaman `aplicarSiCompleto` (que también cubre el cron) y la ruta `llego`. Nunca lanza.
 * Con `alAplicar` (solo `aplicarSiCompleto`), un pedido para recoger que aún espera una pieza de otra tienda recibe «Pedido confirmado» sin
 * marca: aplicar pasa una sola vez, y la marca es del «listo» que llega después.
 * ponytail: la marca va antes del envío; si el correo falla no se reintenta (el ticket muestra el mismo estado). Mejora: borrar la marca al fallar.
 */
export async function avisarListo(env: Env, ctx: ExecutionContext, pedidoId: string, alAplicar = false): Promise<void> {
  try {
    const g = await leerFilaTicket(env, 'g.pedido_id', pedidoId);
    const t = g && await armarTicket(env, g);
    if (!g || !t) return;
    if (alAplicar && t.entrega !== 'envio' && t.estado === 'confirmado') {
      const correo = textoCorreo('confirmado', { folio: t.folio, total: t.total, enlace: enlaceTicket(env, g.clave), recoge: t.recoge_en_nombre });
      ctx.waitUntil(correoACliente(env, g.correo, correo.asunto, correo.texto));
      return;
    }
    if (!(t.estado === 'listo' || (t.entrega === 'envio' && t.estado === 'confirmado'))) return;
    const marca = await env.DB.prepare('update pagos_en_linea set listo_avisado_en = ? where pedido_id = ? and listo_avisado_en is null')
      .bind(new Date().toISOString(), pedidoId).run();
    if (!marca.meta.changes) return;
    const d = { folio: t.folio, total: t.total, enlace: enlaceTicket(env, g.clave) };
    const correo = t.estado === 'listo' ? textoCorreo('listo', { ...d, recoge: t.recoge_en_nombre })
      : textoCorreo('confirmado', { ...d, viernes: t.viernes_envio ? `viernes ${fechaCorta(t.viernes_envio)}` : undefined });
    ctx.waitUntil(correoACliente(env, g.correo, correo.asunto, correo.texto));
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso de pedido listo fallido', tipo: (error as Error)?.name ?? '' }));
  }
}

interface Pago { clave: string; url_pago: string; correo: string; esperado: number; estado: string; folio: number; pedido_estado: string }

/**
 * `POST /api/en-linea/comprar { id, codigos, entrega, recoge_en, nombre, telefono, correo, direccion }` → `{ folio, url_pago, total, ticket }`.
 * Orden (R13): topes → pedido (existencia −1 en su batch) → renglón del pago → preferencia de Mercado Pago → su URL. El monto sale de los
 * renglones del pedido en D1 (R1). El reintento con el mismo `id` y teléfono devuelve lo mismo (y, mientras no se paga, guarda el nombre, el
 * correo y la dirección que traiga), o sigue donde se quedó un intento roto; si el pedido ya se pagó, responde `{ folio, ticket }` sin `url_pago` ni `total`.
 */
async function comprar(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const c = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return json({ error: 'Pedido inválido.' }, 400);
  const id = String(c.id ?? '');
  const nombre = texto(c.nombre);
  if (!nombre || nombre.length > 80) return invalido('Escribe tu nombre (hasta 80 letras).', 'nombre');
  const telefono = telefonoDe(c.telefono);
  if (!telefono) return invalido('Tu WhatsApp debe tener 10 dígitos.', 'telefono');
  const correo = String(c.correo ?? '').trim().toLowerCase();
  if (correo.length > 254 || !CORREO_VALIDO.test(correo)) return invalido('Revisa tu correo: ahí te mandamos tu ticket.', 'correo');
  const envio = c.entrega === 'envio';
  const direccion = texto(c.direccion);
  if (envio && (direccion.length < 15 || direccion.length > 300))
    return invalido('Escribe la dirección completa del envío: calle, número, colonia, ciudad y código postal.', 'direccion');
  if (!envio && direccion) return invalido('La dirección solo se pide para envío.', 'direccion');

  const leerCompra = () => env.DB.prepare(`select g.clave, g.url_pago, g.correo, g.esperado, g.estado, p.folio, p.estado as pedido_estado
    from pagos_en_linea g join pedidos p on p.id = g.pedido_id
    where g.pedido_id = ? and p.vendedora = ? and p.telefono = ?`).bind(id, VENDEDORA_EN_LINEA, telefono).first<Pago>();
  // Ya pagado (el pago pasó de `creado`): solo el ticket, sin el enlace de pago, para que volver con «atrás» no lleve a pagar dos veces.
  const respuesta = (g: Pago, status: number) => json({ folio: g.folio, ...(g.estado === 'creado' ? { url_pago: g.url_pago, total: g.esperado } : {}), ticket: `/pedido/${g.clave}` }, status);
  // La respuesta guardada se devuelve mientras sirva: pedido vivo, o pago que ya pasó de `creado` (su ticket sigue valiendo). La de un pedido
  // que venció o se canceló sin pagar no: el reintento sigue y responde 409 como cualquier id gastado.
  const sirve = (g: Pago | null) => !!g?.url_pago && (g.pedido_estado === 'apartado' || g.estado !== 'creado');
  const previo = await leerCompra();
  if (previo?.estado === 'creado') {
    // El reintento del mismo id y teléfono mientras no se paga trae lo que la persona corrigió al volver de Mercado Pago: se guarda. Ya pagado,
    // no (la tienda ya trabaja con esos datos). La dirección solo si la entrega es la del pedido (el id sale de las piezas y la entrega).
    const sinPagar = `exists (select 1 from pagos_en_linea where pedido_id = ?1 and estado = 'creado')`;
    await env.DB.batch([
      env.DB.prepare(`update pedidos set cliente = ?2, actualizado_en = ?3 where id = ?1 and ${sinPagar}`).bind(id, nombre, new Date().toISOString()),
      env.DB.prepare(`update pagos_en_linea set correo = ?2, direccion = case when ?4 = (select entrega from pedidos where id = ?1) then ?3 else direccion end,
        actualizado_en = ?5 where pedido_id = ?1 and estado = 'creado'`).bind(id, correo, envio ? direccion : '', envio ? 'envio' : 'tienda', new Date().toISOString()),
    ]);
  }
  if (sirve(previo)) return respuesta(previo!, 200);

  // Sin pagar = apartado y su pago sigue `creado` (o aún no tiene renglón). El propio `id` no cuenta: es su reintento.
  // ponytail: los topes se leen antes del batch; dos compras a la vez pueden pasarse por una (como el tope del portal).
  // #1130: un pedido cuyo plazo ya venció no cuenta (solo falta que pase el cron, que en sandbox ni existe); `libera` es cuándo se libera el primero suyo.
  const topes = await env.DB.prepare(`select coalesce(sum(p.telefono = ?2 or g.correo = ?3), 0) as suyos, count(*) as todos,
      min(case when p.telefono = ?2 or g.correo = ?3 then p.vence_en end) as libera
    from pedidos p left join pagos_en_linea g on g.pedido_id = p.id
    where p.vendedora = '${VENDEDORA_EN_LINEA}' and p.estado = 'apartado' and coalesce(g.estado, 'creado') = 'creado' and p.id <> ?1 and p.vence_en > ?4`)
    .bind(id, telefono, correo, new Date().toISOString()).first<{ suyos: number; todos: number; libera: string | null }>();
  if ((topes?.suyos ?? 0) >= SIN_PAGAR_POR_CLIENTE)
    return json({ error: `Ya tienes ${SIN_PAGAR_POR_CLIENTE} pedidos esperando pago. Págalos, cancela alguno o intenta otra vez a las ${horaLegible(topes!.libera!)}, cuando se libere el primero.`,
      tope: 'cliente' }, 409);
  if ((topes?.todos ?? 0) >= SIN_PAGAR_EN_TIENDA)
    return json({ error: 'Hay muchos pedidos esperando pago. Intenta en unos minutos o regístrate.' }, 409);

  const r = await crearPedidoEnLinea(env, ctx, { id, codigos: c.codigos, cliente: nombre, telefono, entrega: c.entrega, recoge_en: c.recoge_en });
  if (r.status !== 200 && r.status !== 201) return r;   // 400/404/409 de siempre (con no_disponibles), o un id de otro pedido
  const { pedido } = await r.json() as { pedido: { estado: string; vence_en: string } };
  // El reintento de un pedido que ya se canceló (Mercado Pago no respondió) o venció no abre otro pago: el navegador empieza con otro id.
  if (pedido.estado !== 'apartado' || pedido.vence_en <= new Date().toISOString())
    return json({ error: 'Este pedido ya no está vigente. Vuelve a intentarlo.' }, 409);

  const ahora = new Date().toISOString();
  await env.DB.prepare(`insert or ignore into pagos_en_linea (pedido_id, clave, clave_corta, correo, direccion, esperado, estado, creado_en, actualizado_en)
    select p.id, ?2, ?3, ?4, ?5, p.envio + (select sum(l.precio * l.cantidad) from pedido_lineas l where l.pedido_id = p.id), 'creado', ?6, ?6
    from pedidos p where p.id = ?1`).bind(id, claveTicket(), claveCorta(), correo, envio ? direccion : '', ahora).run();
  const g = (await leerCompra())!;
  if (sirve(g)) return respuesta(g, 200);   // otro intento con el mismo id terminó primero

  const pref = await crearPreferencia(env, {
    pedidoId: id, folio: g.folio, total: g.esperado, correo: g.correo, vence: pedido.vence_en,
    // #1316: quien compró en eldolaron.com regresa ahí. Solo dos destinos posibles: el sitio (por su `Origin` exacto) o este host.
    urlTicket: `${request.headers.get('origin') === ORIGEN_SITIO ? ORIGEN_SITIO : url.origin}/pedido/${g.clave}`, urlAviso: `${url.origin}/api/mp/notificaciones/${env.MP_RUTA_NOTIFICACIONES}`,
  });
  if (!pref) {
    // Review Focus 3: las piezas vuelven al catálogo ahora, no en 30 minutos. Si otro intento con el mismo id ya guardó su URL, no se
    // cancela (lo impide el SQL) y esta respuesta es la de ese intento.
    if (await cancelarEnLinea(env, ctx, id)) return sinPago();
    const ganador = await leerCompra();
    return sirve(ganador) ? respuesta(ganador!, 200) : sinPago();
  }
  // Solo sobre un pedido vivo: si otro intento con el mismo id ya lo canceló mientras esperábamos, esta URL no se guarda ni se da.
  const guardada = await env.DB.prepare(`update pagos_en_linea set preferencia_id = ?1, url_pago = ?2, actualizado_en = ?3 where pedido_id = ?4 and url_pago = ''
    and exists (select 1 from pedidos where id = ?4 and estado = 'apartado')`).bind(pref.id, pref.url, new Date().toISOString(), id).run();
  if (guardada.meta.changes) return respuesta((await leerCompra())!, r.status);
  const ganador = await leerCompra();
  return ganador?.url_pago && ganador.pedido_estado === 'apartado' ? respuesta(ganador, 200) : sinPago();
}

/* ---------- notificación de Mercado Pago ---------- */

/**
 * `POST /api/mp/notificaciones/<ruta>`: lo llama Mercado Pago, sin sesión (R17). La puerta es el segmento secreto (tiempo constante) y la
 * firma `x-signature`; del aviso solo se toman el id y el tipo, y el pago se vuelve a pedir con el token (R2). El id llega en la query
 * (`?data.id=…&type=payment`) o en el cuerpo (`{ type, data: { id } }`); si viene en la query, esa es la que firma Mercado Pago.
 * Un `payment` se procesa antes de responder: 200 solo con un resultado definitivo; ante una falla pasajera, 500 para que Mercado Pago
 * reintente (si no, el pago se perdería y el cliente quedaría cobrado sin pedido). Cabe en su espera de 22 s: leer el pago topa en 10 s, y
 * avisos y correos van en `ctx.waitUntil`.
 */
export async function recibirAvisoMP(ruta: string, request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!mpActivo(env) || !(await iguales(ruta, env.MP_RUTA_NOTIFICACIONES!))) return json({ error: 'Ruta no encontrada.' }, 404);
  const { searchParams } = new URL(request.url);
  // Cada aviso llega también en el formato viejo (IPN: `?topic=payment|merchant_order&id=…`), con una firma que no se valida con la clave de
  // Webhooks. El que cuenta es el de Webhooks: este se acusa sin leerlo ni hacer nada, para que Mercado Pago no lo reenvíe durante días.
  if (searchParams.has('topic') && !searchParams.has('data.id')) return json({ ok: true });
  const cuerpo = await request.json().catch(() => null) as { type?: unknown; data?: { id?: unknown } } | null;
  const id = searchParams.get('data.id') ?? String(cuerpo?.data?.id ?? '');
  if (!await firmaValida(env, request, id)) return json({ error: 'Firma inválida.' }, 401);
  if (!id || (searchParams.get('type') ?? cuerpo?.type) !== 'payment') return json({ ok: true });
  if (await procesarPago(env, ctx, id) === 'reintentar') return json({ error: 'No se pudo procesar. Reintenta.' }, 500);
  return json({ ok: true });
}

interface FilaPago { pedido_id: string; clave: string; correo: string; esperado: number; pago_id: string | null; estado: string; folio: number; telefono: string; recoge_en: string }

/**
 * Aviso a gerencia: push a los dueños (al tocarlo abren `ruta`, si hay) y el mismo título y texto por correo a cada dueño, para que un aviso
 * de dinero no dependa de un dispositivo suscrito. Los textos nunca llevan teléfono, correo ni dirección del cliente. Un canal que falla no
 * frena al otro. Nunca lanza; el log no lleva datos del cliente.
 * No es `avisarDueno` (avisos.ts): ese manda el correo solo si el push no llegó a nadie y pide el Request de la petición, que el cron no tiene;
 * `correoADuenos` es su mitad de correo, la misma que usa la venta en Mercado Libre.
 */
export const aGerencia = (env: Env, titulo: string, cuerpo: string, ruta?: string) => {
  const fallo = (canal: string) => () => { console.error(JSON.stringify({ mensaje: 'aviso a gerencia fallido', canal, titulo })); return 0; };
  return Promise.all([pushADuenos(env, titulo, cuerpo, ruta).catch(fallo('push')), correoADuenos(env, titulo, cuerpo).catch(fallo('correo'))]);
};

/**
 * Lo que significa un pago de Mercado Pago para su pedido (R2, R3, R4, R10, R14). Idempotente: la notificación repetida, dos a la vez o el
 * reintento dan lo mismo, y avisa y manda correo solo el llamado cuyo SQL cambió algo; avisos y correos van en `ctx.waitUntil`. Nunca lanza:
 * `'reintentar'` = no se pudo leer el pago o algo falló (la ruta responde 500 y Mercado Pago reenvía); `'ignorado'` es definitivo.
 * - Aprobado, con el monto y la moneda esperados, sobre un pedido apartado → `por_confirmar` (no suma al saldo: R4), aviso a cada tienda
 *   con piezas y correo «Recibimos tu pago».
 * - Aprobado para un pedido que venció o se canceló sin pago → reembolso `tardio` del total (R10).
 * - Aprobado para un pedido que ya tiene otro pago → reembolso `duplicado` contra este pago; el renglón no se toca.
 * - Monto o moneda distintos → aviso a gerencia (una vez por pago) y nada más. `refunded`/`charged_back` que la app no pidió → aviso a gerencia (R14).
 */
export async function procesarPago(env: Env, ctx: ExecutionContext, pagoId: string): Promise<'por_confirmar' | 'reembolsado' | 'ignorado' | 'reintentar'> {
  try {
    const pago = await leerPago(env, pagoId);
    if (pago === null) return 'reintentar';
    if (pago === 'no_existe' || !pago.id) return 'ignorado';
    const leerFila = () => env.DB.prepare(`select g.pedido_id, g.clave, g.correo, g.esperado, g.pago_id, g.estado, p.folio, p.telefono, p.recoge_en
      from pagos_en_linea g join pedidos p on p.id = g.pedido_id where g.pedido_id = ?`).bind(pago.referencia).first<FilaPago>();
    const g = await leerFila();
    if (!g) return 'ignorado';
    const folio = `P-${g.folio}`;
    const enlace = enlaceTicket(env, g.clave);
    const pesos = pesosExactos(pago.monto);

    if (pago.estado === 'refunded' || pago.estado === 'charged_back') {
      // R14: solo se avisa; existencias y saldo no se mueven. Un reembolso que la app pidió (tiene su renglón) no avisa.
      // ponytail: sin marca de «ya avisado», cada notificación repetida de este estado vuelve a avisar. Mejora: columna en la tabla.
      const pedido = await env.DB.prepare('select 1 as x from reembolsos_en_linea where pago_id = ? limit 1').bind(pago.id).first();
      if (pago.estado === 'charged_back' && (pedido || g.pago_id === pago.id))
        ctx.waitUntil(aGerencia(env, 'Contracargo en Mercado Pago', `El pago ${pago.id} del pedido ${folio} tiene un contracargo. La app no movió existencias ni saldo: revísalo en Mercado Pago.`, `/avisos?ver=P-${g.folio}`));
      else if (pago.estado === 'refunded' && !pedido && g.pago_id === pago.id)
        ctx.waitUntil(aGerencia(env, 'Reembolso hecho en Mercado Pago', `Mercado Pago reembolsó el pago ${pago.id} del pedido ${folio} y la app no lo pidió. No se movieron existencias ni saldo: revisa el pedido.`, `/avisos?ver=P-${g.folio}`));
      return 'ignorado';
    }
    if (pago.estado !== 'approved') return 'ignorado';
    if (pago.moneda !== 'MXN' || pago.monto !== g.esperado) {
      // Una vez por pago (migración 100): la notificación, el barrido y el ticket lo vuelven a presentar mientras el renglón siga `creado`.
      // La guarda es el update: avisa solo quien agregó este id a la lista.
      const marca = await env.DB.prepare(`update pagos_en_linea set avisos_monto = coalesce(avisos_monto, ',') || ?2 || ','
        where pedido_id = ?1 and instr(coalesce(avisos_monto, ','), ',' || ?2 || ',') = 0`).bind(g.pedido_id, pago.id).run();
      if (marca.meta.changes)
        ctx.waitUntil(aGerencia(env, 'Pago en línea que no cuadra', `El pago ${pago.id} del pedido ${folio} es de ${pesos} ${pago.moneda} y el pedido es de ${pesosExactos(g.esperado)} MXN. No se aplicó: revísalo en Mercado Pago.`, `/avisos?ver=P-${g.folio}`));
      return 'ignorado';
    }

    const ahora = new Date().toISOString();
    const aprobado = await env.DB.prepare(`update pagos_en_linea set estado = 'por_confirmar', pago_id = ?1, pagado = ?2, aprobado_en = ?3, actualizado_en = ?3
      where pedido_id = ?4 and estado = 'creado' and exists (select 1 from pedidos where id = ?4 and estado = 'apartado')`)
      .bind(pago.id, pago.monto, ahora, g.pedido_id).run();
    if (aprobado.meta.changes) {
      // Un aviso por tienda con piezas, como el de un apartado nuevo (crearPedidoDe), con el WhatsApp del cliente por si el correo no llega.
      const { results } = await env.DB.prepare('select tienda, producto_id, cantidad from pedido_lineas where pedido_id = ?')
        .bind(g.pedido_id).all<{ tienda: string; producto_id: string; cantidad: number }>();
      const correo = textoCorreo('pago', { folio: g.folio, total: pago.monto, enlace });
      ctx.waitUntil(Promise.all([
        avisarSeparar(env, g.folio, g.recoge_en, results, { titulo: 'Pieza por separar · Pagado en línea', extra: ` WhatsApp del cliente: ${g.telefono}.` }),
        correoACliente(env, g.correo, correo.asunto, correo.texto),
      ]));
      return 'por_confirmar';
    }

    const fila = await leerFila();
    if (!fila) return 'ignorado';
    // Ya registrado (R3): el estado de ahora. `aplicado` también cuenta como pago en pie.
    if (fila.pago_id === pago.id) return fila.estado === 'reembolsado' ? 'reembolsado' : 'por_confirmar';
    // Sigue `creado` sin cambiar: el pedido venció o se canceló sin pago (R10). Con otro pago ya registrado: es un pago duplicado.
    const tarde = fila.estado === 'creado';
    const motivo = tarde ? 'tardio' : 'duplicado';
    const resultados = await env.DB.batch([
      // `pagado` antes que el reembolso: el CHECK pide reembolsado <= pagado. La condición en SQL hace que dos avisos a la vez cuenten uno.
      ...(tarde ? [env.DB.prepare(`update pagos_en_linea set estado = 'reembolsado', pago_id = ?1, pagado = ?2, aprobado_en = ?3, actualizado_en = ?3
        where pedido_id = ?4 and estado = 'creado'`).bind(pago.id, pago.monto, ahora, g.pedido_id)] : []),
      ...crearReembolso(env, { id: `${motivo}:${pago.id}`, pedidoId: g.pedido_id, pagoId: pago.id, productoId: null, nombre: `Pedido ${folio}`,
        importe: pago.monto, motivo, quien: 'sistema' }),
    ]);
    if (!resultados.at(-1)!.meta.changes) return 'reembolsado';   // otro aviso de este mismo pago ya lo dejó pedido
    ctx.waitUntil(ejecutarReembolsos(env));
    if (tarde) {
      const correo = textoCorreo('tardio', { folio: g.folio, total: pago.monto, importe: pago.monto, enlace });
      ctx.waitUntil(Promise.all([
        aGerencia(env, 'Pago tardío: se reembolsa', `Llegó un pago de ${pesos} (pago ${pago.id}) para el pedido ${folio}, que ya había vencido o se canceló. Se reembolsa completo.`, `/avisos?ver=P-${g.folio}`),
        correoACliente(env, g.correo, correo.asunto, correo.texto),
      ]));
    } else {
      ctx.waitUntil(aGerencia(env, 'Pago duplicado: se reembolsa', `El pedido ${folio} recibió un segundo pago de ${pesos} (pago ${pago.id}). Se reembolsa completo; el primero sigue en pie.`, `/avisos?ver=P-${g.folio}`));
    }
    return 'reembolsado';
  } catch (error) {
    // El error de D1 no lleva datos del cliente (el pago leído no está a la vista aquí): sirve para diagnosticar un batch que falló.
    console.error(JSON.stringify({ mensaje: 'procesar pago en línea fallido', tipo: (error as Error)?.name ?? '', error: String(error).slice(0, 200) }));
    return 'reintentar';
  }
}

const REEMBOLSOS_POR_CORRIDA = 20;
const INTENTOS_REEMBOLSO = 3;
const HORAS_REINTENTO_FALLIDO = 6;

/**
 * Manda a Mercado Pago los reembolsos `pendiente` (R13) y los `fallido` que llevan más de 6 horas sin tocarse: hasta 20, los pendientes
 * primero y luego los más viejos, uno por uno; la llave de idempotencia es el id de la fila, la misma en cada reintento. Éxito → `hecho`.
 * Fallo de un pendiente → `intentos + 1`, y al tercero `fallido` con un aviso a gerencia (solo en ese paso); fallo de un fallido →
 * `intentos + 1` y se vuelve a intentar en 6 horas, sin otro aviso. `reembolsado` del pago no se toca aquí: se sumó al crear la intención, y
 * un `fallido` sigue siendo dinero que se le debe al cliente. Dos corridas pueden cruzarse (cron y `waitUntil`): mandar dos veces es inocuo
 * por la llave, y cada cambio es un update con el estado que se leyó en el SQL, así que cuenta y avisa solo la corrida cuyo update cambió la
 * fila. Nunca lanza; devuelve cuántas quedaron `hecho`.
 * Un fallido que nunca pasará se reintenta cada 6 horas hasta que gerencia lo marca como resuelto (`resolverReembolso`). Si el reintento que ya
 * iba en camino sí pasa, se avisa a gerencia para que no lo devuelva otra vez.
 */
export async function ejecutarReembolsos(env: Env): Promise<number> {
  if (!mpActivo(env)) return 0;   // sin secretos `reembolsar` falla siempre: no se gastan intentos
  let hechos = 0;
  try {
    const { results } = await env.DB.prepare(`select r.id, r.pago_id, r.importe, r.estado, p.folio from reembolsos_en_linea r join pedidos p on p.id = r.pedido_id
      where r.estado = 'pendiente' or (r.estado = 'fallido' and r.actualizado_en <= ?2) order by r.estado = 'fallido', r.creado_en, r.id limit ?1`)
      .bind(REEMBOLSOS_POR_CORRIDA, new Date(Date.now() - HORAS_REINTENTO_FALLIDO * 3_600_000).toISOString())
      .all<{ id: string; pago_id: string; importe: number; estado: string; folio: number }>();
    for (const r of results) {
      try {
        const ahora = new Date().toISOString();
        if (await reembolsar(env, r.pago_id, r.importe, r.id)) {
          const hecho = await env.DB.prepare("update reembolsos_en_linea set estado = 'hecho', actualizado_en = ?2 where id = ?1 and estado = ?3")
            .bind(r.id, ahora, r.estado).run();
          if (hecho.meta.changes) hechos++;
          else if (await env.DB.prepare('select 1 as x from reembolsos_resueltos where id = ?').bind(r.id).first())
            await aGerencia(env, 'El reembolso sí pasó', `Mercado Pago sí reembolsó ${pesosExactos(r.importe)} del pedido P-${r.folio} mientras lo marcabas como resuelto. `
              + 'No se lo devuelvas al cliente otra vez.', `/avisos?ver=P-${r.folio}`);
          continue;
        }
        const fila = await env.DB.prepare(`update reembolsos_en_linea set intentos = intentos + 1, actualizado_en = ?2,
          estado = case when intentos + 1 >= ?3 then 'fallido' else 'pendiente' end where id = ?1 and estado = ?4 returning estado`)
          .bind(r.id, ahora, INTENTOS_REEMBOLSO, r.estado).first<{ estado: string }>();
        if (r.estado === 'pendiente' && fila?.estado === 'fallido')
          // No invita a reembolsar a mano: la app sigue con su llave, y uno a mano más un reintento que pase devolvería dos veces.
          await aGerencia(env, 'Reembolso fallido', `No se pudo reembolsar ${pesosExactos(r.importe)} del pedido P-${r.folio}. `
            + `La app lo vuelve a intentar sola cada ${HORAS_REINTENTO_FALLIDO} horas. No lo reembolses a mano en Mercado Pago: se podría reembolsar dos veces. `
            + 'Revisa que la cuenta de Mercado Pago tenga saldo disponible. Si no va a pasar, márcalo como resuelto en Pedidos y después devuélvelo tú.', `/avisos?ver=P-${r.folio}`);
      } catch (error) {
        console.error(JSON.stringify({ mensaje: 'reembolso en línea fallido', tipo: (error as Error)?.name ?? '', error: String(error).slice(0, 200) }));
      }
    }
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'leer reembolsos pendientes fallido', tipo: (error as Error)?.name ?? '', error: String(error).slice(0, 200) }));
  }
  return hechos;
}

/**
 * Las sentencias que dejan pedido un reembolso (R13), para el batch de quien llama; lo ejecuta en Mercado Pago `ejecutarReembolsos` (queda `pendiente`).
 * `id` es la llave de idempotencia: la misma llave no se guarda ni se cuenta dos veces. Salvo un duplicado (ese pago no es el del pedido),
 * el importe se suma a `reembolsado` del renglón cuyo `pago_id` es este pago, solo si la llave aún no existía; la condición se evalúa en SQL
 * en el mismo batch, antes del insert. La última sentencia es el insert: `meta.changes` = 1 si este llamado lo creó.
 */
export function crearReembolso(env: Env, r: { id: string; pedidoId: string; pagoId: string; productoId: string | null; nombre: string; importe: number;
  motivo: 'faltante' | 'tardio' | 'duplicado' | 'cancelado'; quien: string }): D1PreparedStatement[] {
  const ahora = new Date().toISOString();
  return [
    ...(r.motivo === 'duplicado' ? [] : [env.DB.prepare(`update pagos_en_linea set reembolsado = reembolsado + ?1, actualizado_en = ?2
      where pedido_id = ?3 and pago_id = ?4 and not exists (select 1 from reembolsos_en_linea where id = ?5)`)
      .bind(r.importe, ahora, r.pedidoId, r.pagoId, r.id)]),
    env.DB.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, producto_id, nombre, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
      values (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pendiente', ?8, ?9, ?9) on conflict (id) do nothing`)
      .bind(r.id, r.pedidoId, r.pagoId, r.productoId, r.nombre, r.importe, r.motivo, r.quien, ahora),
  ];
}

/**
 * Con todas las piezas separadas, el pago `por_confirmar` entra al libro (R4, R5): el neto (pagado − reembolsado) como abono con tarjeta de la
 * caja CAJA_EN_LINEA, el pedido ya no vence ni pierde su saldo (R12) y un envío queda liquidado con su ticket, al precio pagado. Lo llama la
 * ruta de «Separar» tras marcar una pieza. Un solo batch: las precondiciones se vuelven a evaluar en SQL en su primera sentencia (revisión,
 * apartado, pago por confirmar con ese neto, todas separadas), así que dos llamados a la vez o repetidos dan un solo abono. El neto debe ser
 * `subtotal + envio`; si no, no se aplica y se avisa a gerencia. Una falla inesperada también avisa; el cron (`aplicarPendientes`) reintenta.
 * Nunca lanza: `true` si aplicó.
 */
export async function aplicarSiCompleto(env: Env, ctx: ExecutionContext, pedidoId: string): Promise<boolean> {
  let folio: number | null = null;
  try {
    const p = await env.DB.prepare(`select p.folio, p.revision, p.estado, p.entrega, p.envio, g.estado as pago, g.pagado - g.reembolsado as neto,
        (select sum(l.precio * l.cantidad) from pedido_lineas l where l.pedido_id = p.id) as subtotal,
        (select count(*) from pedido_lineas l where l.pedido_id = p.id and l.separada_en is null) as sin_separar
      from pedidos p join pagos_en_linea g on g.pedido_id = p.id where p.id = ? and p.vendedora = ?`).bind(pedidoId, VENDEDORA_EN_LINEA)
      .first<{ folio: number; revision: number; estado: string; entrega: string; envio: number; pago: string; neto: number; subtotal: number | null; sin_separar: number }>();
    if (!p || p.estado !== 'apartado' || p.pago !== 'por_confirmar' || p.subtotal === null || p.sin_separar > 0) return false;
    folio = p.folio;
    const total = p.subtotal + p.envio;
    if (p.neto !== total) {
      ctx.waitUntil(aGerencia(env, 'Pago en línea que no cuadra',
        `El pedido P-${p.folio} tiene ${pesosExactos(p.neto)} pagados en línea y suma ${pesosExactos(total)}. No se aplicó: revísalo.`, `/avisos?ver=P-${p.folio}`));
      return false;
    }
    // El abono, como los de moverPaquete (mismas columnas y mismo JSON); en un envío el ticket lleva su mismo id.
    const id = crypto.randomUUID();
    const ahora = new Date().toISOString();
    const envio = p.entrega === 'envio';
    const solicitud = JSON.stringify({ folio: p.folio, tipo: 'abono', importe: p.neto, formaPago: 'tarjeta', caja: CAJA_EN_LINEA });
    const respuesta = JSON.stringify({ movimiento_id: id, pedido_id: pedidoId, folio: p.folio, saldo: envio ? 0 : p.neto, faltante: 0,
      liquidado_en: envio ? ahora : null, viernes_envio: envio ? viernesDeEnvio(ahora) : null, excedente_transferencia: 0 });
    await env.DB.batch([
      // La guarda: -1 tumba el batch por el CHECK de saldo si algo cambió desde la lectura (o si otro llamado ya aplicó). El neto se compara
      // con las líneas de ahora: una línea cambiada entre la lectura y el batch no deja un ticket con el total viejo.
      env.DB.prepare(`update pedidos set saldo = case when revision = ?2 and estado = 'apartado'
          and exists (select 1 from pagos_en_linea g where g.pedido_id = ?1 and g.estado = 'por_confirmar' and g.pagado - g.reembolsado = ?3)
          and ?3 = (select coalesce(sum(precio * cantidad), 0) from pedido_lineas where pedido_id = ?1) + envio
          and exists (select 1 from pedido_lineas where pedido_id = ?1)
          and not exists (select 1 from pedido_lineas where pedido_id = ?1 and separada_en is null)
        then saldo else -1 end where id = ?1`).bind(pedidoId, p.revision, p.neto),
      env.DB.prepare(`insert into pedido_movimientos (id, pedido_id, tipo, solicitud, importe, forma_pago, caja, autor, creado_en, respuesta)
        values (?, ?, 'abono', ?, ?, 'tarjeta', ?, ?, ?, ?)`).bind(id, pedidoId, solicitud, p.neto, CAJA_EN_LINEA, CAJA_EN_LINEA, ahora, respuesta),
      env.DB.prepare(`update pedidos set saldo = saldo + ?1, vence_en = ?2, saldo_vence_en = ?2, actualizado_en = ?3, revision = revision + 1
        where id = ?4`).bind(p.neto, SIN_VENCER, ahora, pedidoId),
      env.DB.prepare(`update pagos_en_linea set estado = 'aplicado', aplicado_en = ?1, actualizado_en = ?1 where pedido_id = ?2`).bind(ahora, pedidoId),
      ...(envio ? await ventaDePaquete(env, pedidoId, id, total, ahora, CAJA_EN_LINEA, CAJA_EN_LINEA, 'tarjeta') : []),
    ]);
    // Un envío ya confirmado o un pedido con sus piezas ya donde se recoge: «listo»; uno que aún espera una pieza de otra tienda: «confirmado».
    ctx.waitUntil(avisarListo(env, ctx, pedidoId, true));   // nunca lanza
    return true;
  } catch (error) {
    // La guarda: otro llamado ganó o el pedido cambió. (El mismo texto cubre el aborto propio de ventaDePaquete, saldo < total.)
    if (String(error).includes('saldo de pedido invalido')) return false;
    console.error(JSON.stringify({ mensaje: 'aplicar pago en línea fallido', tipo: (error as Error)?.name ?? '' }));
    // ponytail: una falla que se repite avisa en cada corrida del cron (cada 15 min). Mejora: marca de «ya avisado» en pagos_en_linea.
    ctx.waitUntil(aGerencia(env, 'Pago en línea sin registrar', `No se pudo registrar el pago del pedido ${folio === null ? 'en línea' : `P-${folio}`} con sus piezas separadas. `
      + 'Se reintenta solo cada 15 minutos; si sigue, revísalo.', folio === null ? '/avisos?ver=hacer' : `/avisos?ver=P-${folio}`));
    return false;
  }
}

/**
 * La condición única de «No la encuentro» (R11) sobre `l` (renglón), `p` (pedido) y `g` (pago): compra en línea apartada, pago por confirmar,
 * pieza sin separar y en la tienda de la terminal (?3; '' = gerencia, como en `marcarRenglon`). Pide lo mismo que «Separar» (`separada_en is
 * null` sobre un renglón que existe) y cada una se lo quita a la otra: la que escriba primero deja a la otra sin renglón que tocar.
 */
const FALTANTE = `l.separada_en is null and (?3 = '' or l.tienda = ?3) and p.estado = 'apartado' and p.vendedora = '${VENDEDORA_EN_LINEA}'
  and g.estado = 'por_confirmar'`;
/** La misma condición para las sentencias del batch: ?1 pedido, ?2 pieza, ?3 tienda. */
const SIGUE_FALTANTE = `exists (select 1 from pedido_lineas l join pedidos p on p.id = l.pedido_id join pagos_en_linea g on g.pedido_id = p.id
  where l.pedido_id = ?1 and l.producto_id = ?2 and ${FALTANTE})`;
/** Lo que vale la pieza en el pedido: su precio por cantidad, o, si es la última, todo lo que queda del pago (con el envío que se pagó). */
const IMPORTE_FALTANTE = `case when (select count(*) from pedido_lineas where pedido_id = ?1) = 1
  then (select pagado - reembolsado from pagos_en_linea where pedido_id = ?1)
  else (select precio * cantidad from pedido_lineas where pedido_id = ?1 and producto_id = ?2) end`;
/** La existencia de la tienda del renglón `l` sobre la pieza `pr`: Soledad es `stock`; una sucursal, su `existencia_tienda`. */
export const EXISTENCIA_RENGLON = `case when l.tienda = '${TIENDA_CENTRAL}' then pr.stock
  else coalesce((select e.unidades from existencia_tienda e where e.producto_id = pr.id and e.tienda = l.tienda), 0) end`;

/**
 * «No la encuentro» (R11, Review Focus 4): la pieza de una compra en línea pagada y por confirmar no aparece. Sale del pedido, al cliente se
 * le reembolsa su precio (si era la última, todo lo que queda del pago, con el envío, y el pedido se cancela) y el rastro queda en
 * `conteo_ajustes` como un ajuste del conteo (motivo 'no encontrada'). La existencia no se devuelve: ya estaba descontada y la pieza no vuelve a
 * la venta hasta que gerencia la resuelva con Inventario. El envío del pedido no se recalcula (R7).
 * Un batch: la primera sentencia es la guarda (-1 tumba el batch por el trigger de saldo) con la condición y el importe evaluados en SQL, así
 * que el reembolso nunca queda sin su renglón quitado ni al revés, y contra «Separar» o un doble toque gana uno. Si la guarda cae porque otro
 * faltante del mismo pedido cambió el importe (la pieza pasó a ser la última), se vuelve a leer y a intentar.
 * Solo el llamado que quitó el renglón avisa a gerencia, escribe al cliente, ejecuta el reembolso y aplica el pago si las que quedan ya están
 * separadas (R5). Devuelve 'ok', 'no_existe' o 'ya' (otra persona lo marcó antes, ya se reportó, o no aplica), como `marcarRenglon`.
 */
export async function marcarFaltante(env: Env, ctx: ExecutionContext, folio: number, productoId: string, quien: string, tienda: string): Promise<'ok' | 'no_existe' | 'ya'> {
  // ponytail: tres intentos; cada guarda que cae es otro faltante del mismo pedido que sí entró. Con más de tres a la vez en un pedido, el que
  // se queda sin intentos responde 'ya' y basta tocarlo otra vez.
  for (let intento = 0; intento < 3; intento++) {
    const f = await env.DB.prepare(`select p.id as pedido_id, p.folio, l.cantidad, pr.codigo, pr.nombre, g.pago_id, g.correo, g.clave,
        g.pagado - g.reembolsado as neto,
        case when (select count(*) from pedido_lineas o where o.pedido_id = p.id) = 1 then g.pagado - g.reembolsado else l.precio * l.cantidad end as importe,
        coalesce(l.producto_id is not null and ${FALTANTE}, 0) as aplica,
        exists (select 1 from reembolsos_en_linea r where r.pedido_id = p.id and r.producto_id = ?2 and r.motivo = 'faltante') as reportada
      from pedidos p left join pedido_lineas l on l.pedido_id = p.id and l.producto_id = ?2 left join productos pr on pr.id = l.producto_id
        left join pagos_en_linea g on g.pedido_id = p.id
      where p.folio = ?1`).bind(folio, productoId, tienda).first<{ pedido_id: string; folio: number; cantidad: number | null; codigo: string; nombre: string;
        pago_id: string; correo: string; clave: string; neto: number; importe: number; aplica: number; reportada: number }>();
    if (!f || (f.cantidad === null && !f.reportada)) return 'no_existe';
    if (!f.aplica) return 'ya';
    const id = crypto.randomUUID();
    const ahora = new Date().toISOString();
    const tres = [f.pedido_id, productoId, tienda];
    try {
      await env.DB.batch([
        env.DB.prepare(`update pedidos set saldo = case when ${SIGUE_FALTANTE} and ?4 = ${IMPORTE_FALTANTE} then saldo else -1 end where id = ?1`).bind(...tres, f.importe),
        ...crearReembolso(env, { id, pedidoId: f.pedido_id, pagoId: f.pago_id, productoId, nombre: f.nombre, importe: f.importe, motivo: 'faltante', quien }),
        env.DB.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en, tienda)
          select ?4, pr.id, coalesce(pr.codigo, ''), pr.nombre, 'no encontrada', l.cantidad, ${EXISTENCIA_RENGLON} + l.cantidad, ${EXISTENCIA_RENGLON}, ?5, ?6, l.tienda
          from pedido_lineas l join productos pr on pr.id = l.producto_id where l.pedido_id = ?1 and l.producto_id = ?2 and ${SIGUE_FALTANTE}`)
          .bind(...tres, id, quien, ahora),
        env.DB.prepare(`update pedidos set revision = revision + 1, actualizado_en = ?4 where id = ?1 and ${SIGUE_FALTANTE}`).bind(...tres, ahora),
        env.DB.prepare(`delete from pedido_lineas where pedido_id = ?1 and producto_id = ?2 and ${SIGUE_FALTANTE}`).bind(...tres),
        // Ya sin el renglón la condición no se puede volver a leer: sin piezas y con este reembolso guardado, es la última que faltó.
        env.DB.prepare(`update pagos_en_linea set estado = 'reembolsado', actualizado_en = ?2 where pedido_id = ?1 and estado = 'por_confirmar'
          and not exists (select 1 from pedido_lineas where pedido_id = ?1) and exists (select 1 from reembolsos_en_linea where id = ?3)`).bind(f.pedido_id, ahora, id),
        env.DB.prepare(`update pedidos set estado = 'cancelado', actualizado_en = ?2 where id = ?1 and estado = 'apartado'
          and not exists (select 1 from pedido_lineas where pedido_id = ?1) and exists (select 1 from reembolsos_en_linea where id = ?3)`).bind(f.pedido_id, ahora, id),
      ]);
    } catch (error) {
      if (String(error).includes('saldo de pedido invalido')) continue;   // la guarda: otro llamado ganó o el importe cambió; se vuelve a leer
      throw error;
    }
    const correo = textoCorreo('faltante', { folio: f.folio, total: f.neto - f.importe, enlace: enlaceTicket(env, f.clave),
      pieza: f.nombre, importe: f.importe });
    ctx.waitUntil(Promise.all([
      ejecutarReembolsos(env),
      aGerencia(env, 'Pieza no encontrada', `P-${f.folio}: ${f.nombre} (${f.codigo}) no se encontró. La reportó ${quien}.`, `/avisos?ver=P-${f.folio}`),
      correoACliente(env, f.correo, correo.asunto, correo.texto),
    ]));
    await aplicarSiCompleto(env, ctx, f.pedido_id);   // nunca lanza
    ctx.waitUntil(conciliarSeguro(env, { productoIds: [productoId] }));
    return 'ok';
  }
  return 'ya';
}

/**
 * `POST /api/pedidos/:folio/cancelar-en-linea` (I2 de la revisión final, aprobado por Isaac el 14/12): gerencia cancela un pedido pagado en
 * línea, por confirmar o aplicado, que sigue apartado. Las piezas que el pedido aún tiene vuelven a la venta como en «Cancelar apartado»
 * (`devolverApartado`; las reportadas «No la encuentro» ya no son renglones y se quedan fuera), el pedido queda cancelado con saldo 0 (sin
 * saldo a favor) y se pide el reembolso de lo que queda del pago (`pagado - reembolsado`) con motivo 'cancelado'; si no queda nada, no hay
 * renglón de reembolso. El abono de un pago aplicado se queda en el libro: Reportes lo compensa con ese reembolso (`consultaFormaPago`).
 * Un batch: la primera sentencia es la guarda (-1 tumba el batch por el trigger de saldo) con todo lo leído evaluado en SQL, así que un
 * segundo llamado, uno a la vez, «Separar» o «No la encuentro» entre la lectura y el batch dejan el pedido como estaba (409). Después del
 * batch: el reembolso en Mercado Pago, el correo al cliente y Mercado Libre, como al cancelar un apartado. `gerencia` sale de la cuenta.
 */
export async function cancelarYReembolsar(folio: number, env: Env, ctx: ExecutionContext, correo: string, gerencia: boolean): Promise<Response> {
  if (!gerencia) return json({ error: 'Tu cuenta no tiene permiso para esto.' }, 403);
  const p = await env.DB.prepare(`select p.id, p.folio, p.estado, p.vendedora, p.revision, p.liquidado_en, g.estado as pago, g.pago_id, g.pagado, g.reembolsado,
      g.correo, g.clave from pedidos p left join pagos_en_linea g on g.pedido_id = p.id where p.folio = ?`).bind(folio)
    .first<{ id: string; folio: number; estado: string; vendedora: string; revision: number; liquidado_en: string | null; pago: string | null; pago_id: string;
      pagado: number; reembolsado: number; correo: string; clave: string }>();
  if (!p) return json({ error: 'El pedido no existe.' }, 404);
  if (p.vendedora !== VENDEDORA_EN_LINEA || !p.pago) return json({ error: 'Este pedido no se pagó en línea: se cancela con «Cancelar apartado».' }, 409);
  if (p.estado === 'vendido' || p.liquidado_en) return json({ error: 'Este pedido ya se entregó o se envió: el reembolso se hace en Mercado Pago.' }, 409);
  if (p.estado !== 'apartado' || p.pago === 'reembolsado') return json({ error: 'Este pedido ya se canceló o se reembolsó.' }, 409);
  if (p.pago === 'creado') return json({ error: 'Este pedido en línea aún no está pagado: si no se paga, se cancela solo.' }, 409);
  const neto = p.pagado - p.reembolsado;
  const ahora = new Date().toISOString();
  try {
    await env.DB.batch([
      env.DB.prepare(`update pedidos set saldo = case when revision = ?2 and estado = 'apartado' and liquidado_en is null and vendedora = '${VENDEDORA_EN_LINEA}'
          and exists (select 1 from pagos_en_linea g where g.pedido_id = ?1 and g.estado = ?3 and g.pagado - g.reembolsado = ?4)
        then saldo else -1 end where id = ?1`).bind(p.id, p.revision, p.pago, neto),
      ...devolverApartado(env, p.id, ahora),
      // saldo 0: lo pagado vuelve a la tarjeta, no queda como saldo a favor (esa lista pide saldo > 0).
      env.DB.prepare(`update pedidos set estado = 'cancelado', saldo = 0, saldo_vence_en = ?2, actualizado_en = ?2, revision = revision + 1 where id = ?1`)
        .bind(p.id, ahora),
      ...(neto > 0 ? crearReembolso(env, { id: `cancelado:${p.id}`, pedidoId: p.id, pagoId: p.pago_id, productoId: null, nombre: `Pedido P-${p.folio}`,
        importe: neto, motivo: 'cancelado', quien: correo }) : []),
      env.DB.prepare(`update pagos_en_linea set estado = 'reembolsado', actualizado_en = ?2 where pedido_id = ?1`).bind(p.id, ahora),
    ]);
  } catch (error) {
    if (String(error).includes('saldo de pedido invalido')) return json({ error: 'Alguien más cambió este pedido. Vuelve a abrirlo.' }, 409);
    throw error;
  }
  const correoCliente = textoCorreo('cancelado', { folio: p.folio, total: neto, importe: neto, enlace: enlaceTicket(env, p.clave) });
  const { results: piezas } = await env.DB.prepare('select producto_id from pedido_lineas where pedido_id = ?').bind(p.id).all<{ producto_id: string }>();
  ctx.waitUntil(Promise.all([
    ejecutarReembolsos(env),
    correoACliente(env, p.correo, correoCliente.asunto, correoCliente.texto),
    conciliarSeguro(env, { productoIds: piezas.map((x) => x.producto_id) }),
  ]));
  return json({ pedido: await pedidoPor(env, 'id = ?', p.id) });
}

/**
 * Los reembolsos que Mercado Pago no aceptó (`fallido`), para que gerencia los vea en Pedidos: los más viejos primero. El pedido suele estar
 * cancelado o vencido, así que no sale en las demás listas.
 */
export async function reembolsosFallidos(env: Env) {
  const { results } = await env.DB.prepare(`select r.id, r.importe, r.motivo, r.nombre, r.intentos, r.creado_en, p.folio, p.cliente, p.telefono
    from reembolsos_en_linea r join pedidos p on p.id = r.pedido_id where r.estado = 'fallido' order by r.creado_en, r.id limit 100`).all();
  return results;
}

const TOPE_REEMBOLSOS = 200;
/**
 * `GET /api/pedidos/reembolsos` (R13c): todos los reembolsos que la app ha pedido, los más recientes primero, para que gerencia los compruebe en
 * Mercado Pago con su número de pago. Solo lectura. Va aparte de la lista de Pedidos, que cada pantalla abierta pide cada minuto.
 * `estado`: el del reembolso, o `resuelto` si gerencia lo marcó («hecho» solo quiere decir que Mercado Pago lo aceptó).
 * ponytail: los 200 más recientes; si algún día se busca uno más viejo, paginar por `creado_en`.
 */
export async function listarReembolsos(env: Env, gerencia: boolean): Promise<Response> {
  if (!gerencia) return json({ error: 'Tu cuenta no tiene permiso para esto.' }, 403);
  const { results } = await env.DB.prepare(`select r.pago_id, r.nombre, r.importe, r.motivo, r.creado_en, p.folio, p.cliente, p.telefono,
      case when s.id is null then r.estado else 'resuelto' end as estado
    from reembolsos_en_linea r join pedidos p on p.id = r.pedido_id left join reembolsos_resueltos s on s.id = r.id
    order by r.creado_en desc, r.id limit ${TOPE_REEMBOLSOS}`).all();
  return json({ reembolsos: results, tope: TOPE_REEMBOLSOS });
}

/**
 * `POST /api/pedidos/:folio/resolver-reembolso { id }` (#1118): gerencia se hace cargo de un reembolso que Mercado Pago no aceptó. La app deja de
 * intentarlo (queda `hecho`, con quién y cuándo) y DESPUÉS gerencia lo devuelve por su cuenta: en ese orden, un reintento no lo devuelve dos
 * veces. Solo un `fallido` de ese folio, con la condición en SQL: si el reintento pasó antes, o alguien más ya lo marcó, 409 y nada cambia. No
 * mueve el saldo, el libro ni `reembolsado` (cuenta desde que se pidió).
 */
export async function resolverReembolso(folio: number, request: Request, env: Env, correo: string, gerencia: boolean): Promise<Response> {
  if (!gerencia) return json({ error: 'Tu cuenta no tiene permiso para esto.' }, 403);
  const cuerpo = await request.json().catch(() => null) as { id?: unknown } | null;
  const id = typeof cuerpo?.id === 'string' ? cuerpo.id : '';
  const r = await env.DB.prepare('select r.estado from reembolsos_en_linea r join pedidos p on p.id = r.pedido_id where r.id = ? and p.folio = ?')
    .bind(id, folio).first<{ estado: string }>();
  if (!r) return json({ error: 'Ese reembolso no existe.' }, 404);
  const ahora = new Date().toISOString();
  const [marcado] = await env.DB.batch([
    env.DB.prepare(`insert into reembolsos_resueltos (id, resuelto_en, resuelto_por) select id, ?2, ?3 from reembolsos_en_linea
      where id = ?1 and estado = 'fallido' on conflict (id) do nothing`).bind(id, ahora, correo),
    env.DB.prepare(`update reembolsos_en_linea set estado = 'hecho', actualizado_en = ?2 where id = ?1 and estado = 'fallido'`).bind(id, ahora),
  ]);
  if (!marcado.meta.changes)
    return json({ error: r.estado === 'pendiente' ? 'La app todavía está intentando este reembolso. Espera a que termine.'
      : 'Este reembolso ya se hizo o alguien más ya lo marcó. No lo devuelvas otra vez sin revisarlo.' }, 409);
  return json({ ok: true });
}

const APLICAR_POR_CORRIDA = 20;

/**
 * El cron: los pedidos con el pago por confirmar y todas sus piezas separadas que no se aplicaron al separar (una falla de D1), los más
 * viejos primero, hasta 20. Uno que no cuadra no se toma: ya avisó al separar su última pieza. `aplicarSiCompleto` no lanza, así que uno que
 * falla no frena a los demás. Nunca lanza; devuelve cuántos aplicó.
 */
export async function aplicarPendientes(env: Env, ctx: ExecutionContext): Promise<number> {
  let aplicados = 0;
  try {
    const { results } = await env.DB.prepare(`select p.id from pedidos p join pagos_en_linea g on g.pedido_id = p.id
      where g.estado = 'por_confirmar' and p.estado = 'apartado' and p.vendedora = ?
        and exists (select 1 from pedido_lineas l where l.pedido_id = p.id)
        and not exists (select 1 from pedido_lineas l where l.pedido_id = p.id and l.separada_en is null)
        and g.pagado - g.reembolsado = p.envio + (select sum(l.precio * l.cantidad) from pedido_lineas l where l.pedido_id = p.id)
      order by g.aprobado_en, p.id limit ?`).bind(VENDEDORA_EN_LINEA, APLICAR_POR_CORRIDA).all<{ id: string }>();
    for (const { id } of results) if (await aplicarSiCompleto(env, ctx, id)) aplicados++;
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'leer pagos en línea por aplicar fallido', tipo: (error as Error)?.name ?? '' }));
  }
  return aplicados;
}

const BUSCAR_POR_CORRIDA = 20;
const VENTANA_BUSQUEDA_MS = 24 * 3_600_000;

/**
 * El cron (R3, el tercer camino además de la notificación y el regreso del cliente): los pedidos en línea con el pago aún `creado` y un
 * enlace de pago abierto (`url_pago`), creados en las últimas 24 horas, vivos o ya vencidos, los más nuevos primero y hasta 20, se buscan en
 * Mercado Pago. Los topes del invitado (R15) dejan los vivos sin pagar en 20 o menos, así que cada vivo se busca en cada corrida y los
 * vencidos, cuando el tráfico deja lugar. Cada pago aprobado pasa por `procesarPago`, que es idempotente: uno de un pedido vivo queda
 * `por_confirmar` y uno de un pedido vencido cae en el reembolso tardío (R10), así que da igual si corre antes o después de `vencerPedidos`.
 * Uno que falla no frena a los demás. Nunca lanza; devuelve cuántos pagos aprobados encontró.
 * ponytail: tope de 20, los más nuevos primero; con tráfico sostenido, el pago perdido de un pedido vencido puede no volver a buscarse una
 * vez que sale de los 20 más nuevos. Mejora: marcar cuándo se buscó cada uno y repartir los vencidos entre corridas.
 */
export async function buscarPagosPerdidos(env: Env, ctx: ExecutionContext): Promise<number> {
  let hallados = 0;
  try {
    const { results } = await env.DB.prepare(`select g.pedido_id from pagos_en_linea g join pedidos p on p.id = g.pedido_id
      where p.vendedora = ? and g.estado = 'creado' and g.url_pago <> '' and g.creado_en >= ?
      order by g.creado_en desc, g.pedido_id desc limit ?`).bind(VENDEDORA_EN_LINEA, new Date(Date.now() - VENTANA_BUSQUEDA_MS).toISOString(), BUSCAR_POR_CORRIDA)
      .all<{ pedido_id: string }>();
    for (const { pedido_id } of results) {
      for (const pagoId of await pagosAprobados(env, pedido_id) ?? []) {   // null: no se pudo leer; el siguiente barrido lo vuelve a intentar
        hallados++;
        await procesarPago(env, ctx, pagoId);   // nunca lanza
      }
    }
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'buscar pagos en línea perdidos fallido', tipo: (error as Error)?.name ?? '', error: String(error).slice(0, 200) }));
  }
  return hallados;
}

const DIAS_SIN_RECOGER = 7;
const AVISAR_POR_CORRIDA = 50;

/**
 * El cron (R12): un pedido pagado en línea y confirmado, para recoger, que a los 7 días sigue sin recogerse avisa a gerencia una sola vez; no se
 * libera ni se toca: sus piezas siguen apartadas y la existencia, descontada. La guarda es un update por pedido (`aviso_7d_en is null`): cuenta
 * y avisa solo quien lo cambió, así que dos corridas a la vez mandan un solo push. Nunca lanza; devuelve a cuántos avisó.
 * ponytail: la marca va antes del push; si el push falla no se reintenta (gerencia ve el pedido en Pedidos). Mejora: borrar la marca al fallar.
 */
export async function avisarNoRecogidos(env: Env): Promise<number> {
  let avisados = 0;
  try {
    const limite = new Date(Date.now() - DIAS_SIN_RECOGER * 86_400_000).toISOString();
    const { results } = await env.DB.prepare(`select p.id, p.folio, p.recoge_en from pedidos p join pagos_en_linea g on g.pedido_id = p.id
      where p.vendedora = ? and p.entrega = 'tienda' and p.estado = 'apartado' and g.estado = 'aplicado' and g.aplicado_en <= ? and g.aviso_7d_en is null
      order by g.aplicado_en, p.id limit ?`).bind(VENDEDORA_EN_LINEA, limite, AVISAR_POR_CORRIDA).all<{ id: string; folio: number; recoge_en: string }>();
    for (const p of results) {
      try {
        const marca = await env.DB.prepare(`update pagos_en_linea set aviso_7d_en = ?1 where pedido_id = ?2 and aviso_7d_en is null and estado = 'aplicado'
          and exists (select 1 from pedidos where id = ?2 and estado = 'apartado')`).bind(new Date().toISOString(), p.id).run();
        if (!marca.meta.changes) continue;
        avisados++;
        await aGerencia(env, 'Pedido pagado sin recoger', `El pedido P-${p.folio} se pagó en línea hace ${DIAS_SIN_RECOGER} días o más y sigue sin recogerse en ${nombreTienda(p.recoge_en)}. `
          + 'Sus piezas siguen apartadas: no se liberan solas. Decide con el cliente.', `/avisos?ver=P-${p.folio}`);
      } catch (error) {
        console.error(JSON.stringify({ mensaje: 'aviso de pedido sin recoger fallido', tipo: (error as Error)?.name ?? '', error: String(error).slice(0, 200) }));
      }
    }
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'leer pedidos sin recoger fallido', tipo: (error as Error)?.name ?? '', error: String(error).slice(0, 200) }));
  }
  return avisados;
}

/**
 * Los correos al cliente (#1118), en texto plano y con la voz de docs/marca/VOZ.md (tuteo, directo, sin adornos). Importes en centavos;
 * `total` es lo que pagó (o el nuevo total, si faltó una pieza), `importe` lo que se le reembolsa, `viernes` el día del envío en texto
 * («viernes 19 de diciembre»). `enlace` es su ticket (`enlaceTicket`).
 */
export function textoCorreo(tipo: 'pago' | 'confirmado' | 'listo' | 'faltante' | 'tardio' | 'cancelado',
  d: { folio: number; total: number; enlace: string; recoge?: string; viernes?: string; pieza?: string; importe?: number }): { asunto: string; texto: string } {
  const pedido = `P-${d.folio}`, total = pesosExactos(d.total), importe = pesosExactos(d.importe ?? d.total);
  // Estos correos salen al guardar la intención, antes de que Mercado Pago reembolse (y puede fallar y reintentarse): en futuro.
  const reembolso = `Vamos a reembolsarte ${importe} a la misma tarjeta. Tu banco puede tardar unos días en reflejarlo.`;
  const [asunto, ...parrafos] = {
    pago: [`Recibimos tu pago · Pedido ${pedido}`, `Recibimos tu pago de ${total} por el pedido ${pedido}.`,
      'Estamos confirmando tus piezas en la tienda. Te avisamos por correo.'],
    confirmado: [`Pedido confirmado · ${pedido}`, `Confirmamos todas las piezas de tu pedido ${pedido}. Total pagado: ${total}.`,
      d.viernes ? `Sale en el envío del ${d.viernes}.` : `Te avisamos cuando esté listo${d.recoge ? ` para recoger en ${d.recoge}` : ''}.`],
    listo: [`Tu pedido está listo · ${pedido}`, `Tu pedido ${pedido} está listo. Total pagado: ${total}.`,
      d.viernes ? `Sale en el envío del ${d.viernes}.` : `${d.recoge ? `Recógelo en ${d.recoge}. ` : ''}Enseña el QR de tu ticket en caja.`],
    // Sin nada que quede (la última pieza faltó): el pedido se canceló, no «queda en $0.00».
    faltante: d.total > 0
      ? [`Una pieza de tu pedido ${pedido} no está`, `No encontramos ${d.pieza ?? 'una pieza'} de tu pedido ${pedido}. Lo sentimos.`,
        reembolso, `Tu pedido queda en ${total}.`]
      : [`Cancelamos tu pedido ${pedido}`, `No encontramos ${d.pieza ?? 'una pieza'} de tu pedido ${pedido}. Lo sentimos.`,
        `Ya no queda ninguna pieza, así que cancelamos tu pedido y te devolvemos todo lo que pagaste. ${reembolso}`],
    tardio: [`Vamos a reembolsarte tu pago · Pedido ${pedido}`,
      `Tu pago de ${total} por el pedido ${pedido} llegó cuando el pedido ya no estaba vigente, y sus piezas ya no estaban apartadas.`,
      reembolso],
    // Gerencia lo canceló («Cancelar y reembolsar»): sin motivo (no se inventa uno). `importe` 0 = ya no quedaba nada por devolver.
    cancelado: [`Cancelamos tu pedido ${pedido}`, `Cancelamos tu pedido ${pedido}.`, ...(d.importe ? [reembolso] : [])],
  }[tipo];
  return { asunto, texto: ['Hola:', ...parrafos, `Tu ticket: ${d.enlace}`, 'El Dolarón'].join('\n\n') };
}
