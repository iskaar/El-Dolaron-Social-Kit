/**
 * Cobro con la terminal Mercado Pago Point desde la caja (Issue #1179): las rutas /api/point/* y la comprobación de la orden que trae una venta.
 * Los permisos son los de /api/ventas (CAJA, en cuentas.ts) y todo se acota a la tienda de la sesión: la caja y su terminal las decide el servidor.
 *
 * Reglas:
 * - Dinero en centavos MXN enteros; el monto que se cobra en la terminal se comprueba al registrar la venta contra lo que ESE ticket cobra con tarjeta.
 * - Idempotente por folio (`venta_id`): un reintento (aun tras cerrar el navegador) no crea otra orden mientras la anterior viva o esté aprobada.
 * - Una fila `creado` sin `orden_id` es un intento cuya respuesta no se supo: el reintento usa la misma llave de idempotencia y Mercado Pago devuelve la misma orden.
 * - Un cobro aprobado cuya venta no se registró (rechazada por el servidor) bloquea otro cobro en esa caja, salvo por el mismo monto (la caja reusa su folio).
 */
import { cajaDe } from './corte.ts';
import { cancelarOrden, crearOrden, leerOrden, terminalDe, type EstadoPoint } from './point.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTO_MAX = 100_000_000;
const VENTANA_PENDIENTE_MS = 60 * 60_000;   // un cobro aprobado sin venta bloquea a su caja una hora
const SIN_ORDEN_MS = 4 * 60_000;            // una orden dura 3 min: pasado esto, un intento sin orden conocida ya no puede estar vivo

interface Fila {
  venta_id: string; intento: number; orden_id: string; pago_id: string; monto: number; caja: string; tienda: string; terminal_id: string;
  estado: EstadoPoint | 'error'; creado_en: string;
}
const VIVOS = new Set(['creado', 'en_terminal']);
const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const vista = (f: Fila) => ({ venta_id: f.venta_id, intento: f.intento, orden: f.orden_id, estado: f.estado, monto: f.monto });

/** Sin secretos o sin terminal para la caja, el cobro con terminal no existe. */
export const pointActivoPara = (env: Env, caja: string) => !!caja && terminalDe(env, caja) !== null;

const ultimo = (env: Env, ventaId: string) =>
  env.DB.prepare('select * from cobros_point where venta_id = ? order by intento desc limit 1').bind(ventaId).first<Fila>();

/** Pone al día una fila viva con lo que dice Mercado Pago. Lo terminal no se toca (un aprobado sigue aprobado). Nunca lanza por la red. */
async function refrescar(env: Env, f: Fila): Promise<Fila> {
  if (!VIVOS.has(f.estado)) return f;
  let estado: Fila['estado'] = f.estado, pago = f.pago_id;
  if (!f.orden_id) {
    if (Date.now() - Date.parse(f.creado_en) < SIN_ORDEN_MS) return f;
    estado = 'error';
  } else {
    const o = await leerOrden(env, f.orden_id);
    if (!o || o.estado === f.estado) return f;
    // Aprobado por otro importe que el que se pidió: no se da por bueno (no debería pasar; que lo vea quien lea el log).
    if (o.estado === 'aprobado' && o.monto !== null && o.monto !== f.monto) { console.error('Point: la orden aprobada trae otro monto'); return f; }
    estado = o.estado; pago = o.pagoId || pago;
  }
  await env.DB.prepare(`update cobros_point set estado = ?, pago_id = ?, actualizado_en = ? where venta_id = ? and intento = ? and estado in ('creado', 'en_terminal')`)
    .bind(estado, pago, new Date().toISOString(), f.venta_id, f.intento).run();
  return (await env.DB.prepare('select * from cobros_point where venta_id = ? and intento = ?').bind(f.venta_id, f.intento).first<Fila>()) ?? f;
}

/** Cobros de esta caja, de otros folios, que siguen vivos o aprobados y cuya venta no se registró. */
async function sinRegistrar(env: Env, caja: string, ventaId: string): Promise<Fila[]> {
  const { results } = await env.DB.prepare(`select * from cobros_point c where caja = ? and venta_id != ? and estado in ('creado', 'en_terminal', 'aprobado') and creado_en > ?
    and not exists (select 1 from ventas v where v.id = c.venta_id)`)
    .bind(caja, ventaId, new Date(Date.now() - VENTANA_PENDIENTE_MS).toISOString()).all<Fila>();
  return Promise.all(results.map((f) => refrescar(env, f)));
}

async function cobrar(request: Request, env: Env, correo: string, tienda: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as { venta_id?: unknown; caja?: unknown; monto?: unknown };
  const ventaId = String(cuerpo.venta_id ?? '');
  const monto = cuerpo.monto;
  if (!UUID.test(ventaId)) return json({ error: 'Identificador de venta inválido.' }, 400);
  if (typeof monto !== 'number' || !Number.isSafeInteger(monto) || monto <= 0 || monto > MONTO_MAX) return json({ error: 'Monto inválido.' }, 400);
  const caja = await cajaDe(env, correo, cuerpo.caja, tienda);
  const terminalId = caja ? terminalDe(env, caja) : null;
  if (!terminalId) return json({ error: 'Esta caja no tiene terminal configurada.', sin_terminal: true }, 503);
  if (await env.DB.prepare('select 1 as x from ventas where id = ?').bind(ventaId).first()) return json({ error: 'Esta venta ya está registrada.' }, 409);

  let intento = 1;
  const previo = await ultimo(env, ventaId);
  if (previo) {
    if (previo.tienda !== tienda) return json({ error: 'Cobro no encontrado.' }, 404);
    const f = await refrescar(env, previo);
    if (f.estado === 'aprobado' || VIVOS.has(f.estado)) {
      if (f.monto !== monto) return json({ error: `Este folio ya tiene un cobro ${f.estado === 'aprobado' ? 'aprobado' : 'en la terminal'} por otro monto. No cobres otra vez: llama a gerencia.` }, 409);
      if (f.orden_id || f.estado === 'aprobado') return json(vista(f));
      intento = f.intento;   // sin orden conocida: se repite el mismo intento con la misma llave
    } else intento = f.intento + 1;
  }

  // Otros folios de esta caja: un cobro aprobado sin registrar no se cobra dos veces; uno vivo ocupa la terminal.
  for (const f of await sinRegistrar(env, caja, ventaId)) {
    if (f.estado === 'aprobado') return json({ error: 'Hay un cobro aprobado en la terminal que no se registró.', cobro_pendiente: { venta_id: f.venta_id, monto: f.monto } }, 409);
    if (VIVOS.has(f.estado)) return json({ error: 'La terminal tiene otro cobro en curso. Espera a que termine o se cancele.', terminal_ocupada: true }, 409);
  }

  const ahora = new Date().toISOString();
  if (!previo || intento !== previo.intento) {
    try {
      await env.DB.prepare(`insert into cobros_point (venta_id, intento, monto, caja, tienda, terminal_id, estado, creado_en, actualizado_en) values (?, ?, ?, ?, ?, ?, 'creado', ?, ?)`)
        .bind(ventaId, intento, monto, caja, tienda, terminalId, ahora, ahora).run();
    } catch {
      // Otra solicitud del mismo folio ganó el intento: se contesta con el suyo.
      const ganador = await ultimo(env, ventaId);
      if (ganador && ganador.tienda === tienda) return json(vista(ganador));
      throw new Error('cobros_point: no se pudo reservar el intento');
    }
  }
  const r = await crearOrden(env, { llave: `${ventaId}-${intento}`, monto, terminalId });
  if ('orden' in r) {
    await env.DB.prepare(`update cobros_point set orden_id = ?, pago_id = ?, estado = ?, actualizado_en = ? where venta_id = ? and intento = ?`)
      .bind(r.orden.id, r.orden.pagoId, r.orden.estado, ahora, ventaId, intento).run();
    return json({ venta_id: ventaId, intento, orden: r.orden.id, estado: r.orden.estado, monto });
  }
  // Rechazada de plano: el intento se cierra (el próximo folio-intento será otro). Sin respuesta: queda `creado` y el reintento repite la llave.
  if (r.definitivo) await env.DB.prepare(`update cobros_point set estado = 'error', actualizado_en = ? where venta_id = ? and intento = ?`).bind(ahora, ventaId, intento).run();
  return json({ error: 'No se pudo hablar con la terminal.', sin_terminal: true }, 503);
}

/** El último intento de un folio, de esta tienda, al día con Mercado Pago. */
async function actual(env: Env, ventaId: string, tienda: string): Promise<Fila | null> {
  if (!UUID.test(ventaId)) return null;
  const f = await ultimo(env, ventaId);
  return f && f.tienda === tienda ? refrescar(env, f) : null;
}

export async function rutaPoint(request: Request, env: Env, url: URL, correo: string, tienda: string): Promise<Response> {
  const { pathname } = url;
  if (pathname === '/api/point/disponible' && request.method === 'GET') {
    return json({ activo: pointActivoPara(env, await cajaDe(env, correo, url.searchParams.get('caja'), tienda)) });
  }
  if (pathname === '/api/point/cobrar' && request.method === 'POST') return cobrar(request, env, correo, tienda);
  const ruta = /^\/api\/point\/([^/]+)(\/cancelar)?$/.exec(pathname);
  if (ruta && ((!ruta[2] && request.method === 'GET') || (ruta[2] && request.method === 'POST'))) {
    const f = await actual(env, ruta[1], tienda);
    if (!f) return json({ error: 'Cobro no encontrado.' }, 404);
    if (!ruta[2] || !VIVOS.has(f.estado)) return json(vista(f));
    // Con orden en la terminal Mercado Pago confirma después: la caja sigue preguntando hasta ver `cancelado` (o `aprobado` si el cliente alcanzó a pagar).
    const pedido = f.orden_id ? await cancelarOrden(env, f.orden_id, f.estado === 'en_terminal') : false;
    if (!pedido) return json({ error: 'No se pudo cancelar el cobro. Revisa la terminal.', ...vista(f) }, 502);
    return json(vista(await refrescar(env, f)));
  }
  return json({ error: 'Ruta no encontrada.' }, 404);
}

/**
 * Antes de registrar una venta con `point_orden`: la orden debe ser de ESTE folio y de esta caja, estar aprobada (si la fila aún dice otra cosa se lee en
 * Mercado Pago) y por exactamente lo que el ticket cobra con tarjeta. Devuelve el motivo del rechazo, o null si todo coincide.
 */
export async function validarOrden(env: Env, p: { ventaId: string; orden: string; tarjeta: number; caja: string; tienda: string }): Promise<string | null> {
  let f = await env.DB.prepare('select * from cobros_point where orden_id = ?').bind(p.orden).first<Fila>();
  if (!f || f.venta_id !== p.ventaId || f.tienda !== p.tienda || f.caja !== p.caja) return 'La orden de la terminal no es de este ticket.';
  f = await refrescar(env, f);
  if (f.estado !== 'aprobado') return 'La terminal no aprobó ese cobro.';
  if (f.monto !== p.tarjeta) return 'El cobro de la terminal no es por lo que este ticket cobra con tarjeta.';
  return null;
}

/** ¿La terminal ya aprobó un cobro para este folio? Una venta «a mano» no se registra encima de un cobro aprobado (se cobraría dos veces). */
export async function cobroAprobadoDe(env: Env, ventaId: string): Promise<boolean> {
  const f = await ultimo(env, ventaId);
  return !!f && (await refrescar(env, f)).estado === 'aprobado';
}
