/**
 * Desglose de un ticket y cancelacion por pieza (Issue #138).
 *
 * Cancelar una pieza no toca la venta ni su linea original: suma a
 * `venta_lineas.cancelada_cantidad`, a `ventas.devuelto` y deja un renglon en
 * `devoluciones` con quien, por que, cuanto y en que caja. El corte de esa caja
 * resta el dinero devuelto (corte.ts), igual que una cancelacion completa.
 *
 * Reglas de Isaac (30/09):
 * - Dinero primero: la pieza se devuelve en dinero hasta lo que el cliente pago
 *   en dinero; solo el excedente regresa como Dolarones al saldo.
 * - Los Dolarones que ganó la compra y ya se gastaron se descuentan del dinero, con aprobación (#1214); una pieza defectuosa se devuelve completa, solo con
 *   gerencia, y no regresa a la existencia (Isaac, 23/12/2026).
 * - Con motivo. Devolver en cupon lo hace el cajero solo dentro de 7 dias (despues, #948, tambien lo aprueba el supervisor); devolver DINERO lo aprueba el dueno o un supervisor (#837, 16/11/2026): ver cancelarPieza.
 */

import { cajaDe, nombreCaja } from './corte.ts';
import { sentenciasMover } from './existencias.ts';
import { leerCupon, nuevoCupon, porcentajeCupon, usadosEnVenta, valeDeVenta, papelDeVenta, pagoConPapel, papelPorReemitir } from './vales.ts';
import { saldo, canjeDeCuentaPendiente, bonoDeReinauguracion, abonoPorDevolucion, leerAbono } from './dolarones.ts';
import { sentenciasDeReverso } from './reversos.ts';
import { ENVIO_SIN_SALIR, envioSinSalir } from './pedidos.ts';
import { datosCorreccion } from './correcciones-pago.ts';
import { insertarSolicitud, aprobadorConPin, aprobadoresDeDinero, devolucionPendiente, cancelacionPendiente, HAY_DEVOLUCION,
  vencerCupones, aprobarEnLote, yaResuelta, rechazarSolicitud, CUPON_VENCIDO, revisarDescuento, saldoCambio, SALDO_CAMBIO, OTRO_SALDO, pesos,
  type Desglose, type Resultado } from './cancelaciones.ts';
import { delDia, hoyTienda } from './reportes.ts';
import { leerUsuario, apruebaDinero, TIENDA_CENTRAL, TIENDAS, esTienda, tiendaDeCaja, type Rol } from './cuentas.ts';
import { avisarDueno } from './avisos.ts';
import { esVentaDeCajas, cajasDeVenta, MENSAJE_CAJA_SIN_PIEZAS } from './mayoreo.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/**
 * Cuanto de `importe` sale en dinero y cuanto en Dolarones. Pura, para probarla
 * sin D1. `pagado` es lo que el ticket cobro en dinero (total - dolarones).
 */
export function repartirDevolucion(p: {
  importe: number; pagado: number; devuelto: number; dolarones: number; dolaronesDevueltos: number;
}): { dinero: number; dolarones: number } {
  const dinero = Math.min(p.importe, Math.max(0, p.pagado - p.devuelto));
  const dolarones = Math.min(p.importe - dinero, Math.max(0, p.dolarones - p.dolaronesDevueltos));
  return { dinero, dolarones };
}

/**
 * Lo que vale `cantidad` de una linea. Con descuento (Issue #119) `total` ya viene descontado:
 * cada pieza vale su parte de lo cobrado, y la ultima se lleva el resto (sin perder centavos).
 */
export function importePiezas(p: {
  precio: number; cantidad: number; restan: number; total: number; descuento: number; devuelto: number; dolaronesDevueltos: number;
}): number {
  if (p.descuento <= 0) return p.precio * p.cantidad;
  return p.cantidad === p.restan
    ? Math.max(0, p.total - p.devuelto - p.dolaronesDevueltos)
    : Math.round((p.precio * p.cantidad * p.total) / (p.total + p.descuento));
}

interface VentaFila {
  id: string; total: number; descuento: number; forma_pago: string; efectivo: number; cambio: number; dolarones: number;
  cancelada: number; cancelada_en: string; cancelada_por: string; cancelada_caja: string; motivo_cancelacion: string;
  creado_en: string; caja: string; cajero: string; cliente_id: string | null; anticipo: number; anticipo_devuelto: number; pedido_id: string | null;
  devuelto: number; devuelto_cupon: number; devuelto_descontado: number; cancelada_descontado: number; dolarones_devueltos: number; revision: number;
  imprimir_en: string | null; impreso_en: string | null;
}

const leerVenta = (env: Env, id: string) =>
  env.DB.prepare(
    `select id, total, descuento, forma_pago, efectivo, cambio, dolarones, cancelada, cancelada_en, cancelada_por, cancelada_caja,
            motivo_cancelacion, creado_en, caja, cajero, cliente_id, anticipo, anticipo_devuelto, pedido_id, devuelto, devuelto_cupon, devuelto_descontado, cancelada_descontado, dolarones_devueltos, revision, imprimir_en, impreso_en
     from ventas where id = ?`,
  ).bind(id).first<VentaFila>();

/**
 * ¿El ticket pagó algo con vale o cupón? Lo dice la bitácora de vales; `dolarones > 0` sin socio cubre también un ticket de vale
 * que no tenga renglón (datos anteriores a que el canje se registrara así). Antes bastaba mirar `cliente_id`: con socio y papel juntos (#927) ya no.
 */
const ticketConPapel = async (env: Env, venta: Pick<VentaFila, 'id' | 'dolarones' | 'cliente_id'>) =>
  venta.dolarones > 0 && (!venta.cliente_id || await pagoConPapel(env, venta.id));

/** El ticket con sus piezas y lo que ya se devolvio: para la ventana de la caja y de reportes. `sesion`: tienda, rol y caja de quien mira, para saber si aqui se puede corregir su forma de pago (#831). */
export async function detalleVenta(id: string, env: Env, paraImprimir = false, sesion?: { tienda: string; dueno: boolean; caja: string }): Promise<Response> {
  if (!UUID.test(id)) return json({ error: 'Identificador de venta invalido.' }, 400);
  const venta = await leerVenta(env, id);
  if (!venta) return json({ error: 'La venta no existe.' }, 404);

  const { results: lineas } = await env.DB.prepare(
    `select id, producto_id, codigo, nombre, precio, cantidad, cancelada_cantidad
     from venta_lineas where venta_id = ? order by id`,
  ).bind(id).all();
  const { results: devoluciones } = await env.DB.prepare(
    `select d.id, d.creado_en, d.autor, d.motivo, d.cantidad, d.importe, d.dolarones, d.cupon, d.vale_id, d.caja, d.forma_pago, d.descontado, d.defectuosa, d.lote_id,
       (select importe from dolarones_lotes where id = d.lote_id) as abono, l.nombre
     from devoluciones d join venta_lineas l on l.id = d.linea_id
     where d.venta_id = ? order by d.creado_en`,
  ).bind(id).all();
  const socio = venta.cliente_id
    ? await env.DB.prepare('select numero, nombre from clientes where id = ?').bind(venta.cliente_id).first<{ numero:number; nombre:string }>()
    : null;
  // Para reimprimir el renglon «Anticipo P-17»: el folio del pedido que pago parte del ticket.
  const folio = venta.pedido_id
    ? (await env.DB.prepare('select folio from pedidos where id = ?').bind(venta.pedido_id).first<{ folio:number }>())?.folio ?? null
    : null;
  // Lo que de `dolarones` salió de vales o cupones (el resto, de la cuenta del socio): #927.
  const dolaronesPapel = venta.dolarones > 0 ? (venta.cliente_id ? await papelDeVenta(env, id) : venta.dolarones) : 0;
  // #1134: las cajas de mayoreo del ticket, solo si las hay: la ventana del ticket no ofrece devolver piezas y el ticket impreso dice sus reglas.
  const mayoreo = await cajasDeVenta(env, id);
  const conCajas = mayoreo.length ? { mayoreo } : {};
  // #1252: el cupón del anticipo de una cancelación completa (su id es el de la venta), para reimprimirlo desde el ticket.
  if (venta.cancelada && venta.anticipo > 0) Object.assign(conCajas, { cupon_cancelacion: await leerCupon(env, id) });
  if (!paraImprimir) return json({ ...venta, cliente_id:undefined, pedido_id:undefined, pedido_folio:folio, socio, lineas, devoluciones, ...conCajas,
    dolarones_papel:dolaronesPapel, devolucion_pendiente: await devolucionPendiente(env, id), cancelacion_pendiente: await cancelacionPendiente(env, id), ...(await datosCorreccion(env, id, sesion)) });
  const ganados = socio ? await env.DB.prepare(`select coalesce(sum(importe), 0) as importe
    from dolarones_movimientos where venta_id = ? and tipo = 'compra'`).bind(id).first<{ importe:number }>() : null;
  const bono = socio ? await env.DB.prepare(`select coalesce(sum(importe), 0) as importe
    from dolarones_movimientos where venta_id = ? and tipo = 'promo'`).bind(id).first<{ importe:number }>() : null;
  const saldoActual = venta.cliente_id ? await saldo(env, venta.cliente_id, new Date().toISOString()) : null;
  const respuesta = json({ ...venta, cliente_id: undefined, pedido_id: undefined, pedido_folio: folio,
    socio:socio && { ...socio, ganados:ganados?.importe ?? 0, bono_promo:bono?.importe ?? 0, bono_reinauguracion:await bonoDeReinauguracion(env, id), saldo:saldoActual?.disponible ?? 0 }, lineas, devoluciones,
    dolarones_papel:dolaronesPapel, vale_emitido:await valeDeVenta(env, id), ...(await usadosEnVenta(env, id)), ...conCajas });
  respuesta.headers.set('cache-control', 'no-store');
  return respuesta;
}

const responder = (r: Resultado) => json(r.cuerpo, r.status);

const ANTICIPO_EN_CUPON = 'Esta pieza se pagó con anticipo, que no regresa en dinero: usa «Devolver en cupón» o cancela el ticket completo.';

/** `descuento`: el que vio quien confirma (revisarDescuento). `defectuosa`: valor completo y sin regresar a la existencia (#1214). */
interface PedidoPieza { id: string; cantidad: number; motivo: string; devolverEn: unknown; caja: unknown; descuento: unknown; defectuosa: boolean }

/**
 * Pieza defectuosa (Isaac, 23/12/2026, #1214): se devuelve el valor completo aunque los Dolarones de la compra ya se gastaron, y la pieza no vuelve a la
 * venta. Perdona dinero y da de baja una pieza, así que solo la aprueba gerencia (rol dueño): el supervisor no.
 */
const apruebaDefectuosa = (roles: readonly Rol[]) => roles.includes('dueno');
const DEFECTUOSA_GERENCIA = 'Una pieza defectuosa se devuelve por su valor completo y no regresa a la venta: la aprueba gerencia, con su PIN o a distancia.';

/**
 * Lo que la pieza devuelta le hace a la existencia de `tienda`. Los bins no regresan existencia: nadie cuenta cuantas piezas hay en un bote.
 * La defectuosa no suma (así no se vende en piso, en el sitio ni en Mercado Libre): queda como `merma` en conteo_ajustes, el registro que ya existe para lo
 * dañado. Su renglón dice existencia + piezas → existencia, porque la vista movimientos_existencia ya suma la devolución: entre las dos dan cero.
 */
function moverDevuelta(env: Env, p: { devolucion: string; ventaId: string; producto: string | null; cantidad: number; defectuosa: boolean;
  tienda: string; caja: string; autor: string; ahora: string }): D1PreparedStatement[] {
  if (!p.producto) return [];
  if (!p.defectuosa) return sentenciasMover(env, p.tienda, p.producto, p.cantidad, p.ahora, true);
  return [env.DB.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en, tienda, venta_id, caja, razon)
    select ?1, id, codigo, nombre, 'merma', ?2, hay + ?2, hay, ?3, ?4, ?5, ?6, ?7, 'defectuosa' from (select id, codigo, nombre, case when ?5 = '${TIENDA_CENTRAL}' then stock
      else coalesce((select unidades from existencia_tienda where producto_id = productos.id and tienda = ?5), 0) end as hay
      from productos where id = ?8 and sin_inventario = 0)`)
    .bind(`${p.devolucion}:defectuosa`, p.cantidad, p.autor, p.ahora, p.tienda, p.ventaId, p.caja, p.producto)];
}

/**
 * Lo que haria devolver esas piezas, sin escribir nada: las mismas validaciones y el mismo reparto que usa la
 * escritura. Asi la solicitud al dueno (#837) nace solo si la devolucion procede, y al aprobarse se vuelve a calcular
 * con el ticket como esta ahora.
 */
async function prepararPieza(env: Env, ventaId: string, lineaId: number, p: PedidoPieza, autor: string) {
  const falla = (status: number, error: string) => ({ res: { status, cuerpo: { error } } as Resultado });
  const venta = await leerVenta(env, ventaId);
  if (!venta) return falla(404, 'La venta no existe.');
  if (venta.cancelada) return falla(409, 'El ticket ya estaba cancelado completo.');
  // #1252: mientras quede anticipo en el ticket, lo que se devuelve sale primero de él y va en cupón (devolverEnCupon). Ya agotado,
  // `devuelto` incluye esa parte y las cuentas de abajo son las de cualquier ticket: solo sale lo pagado ese día.
  if (await envioSinSalir(env, ventaId)) return falla(409, ENVIO_SIN_SALIR);
  if (venta.anticipo > venta.anticipo_devuelto) return falla(409, ANTICIPO_EN_CUPON);
  // #1134 (regla de Isaac, 20/12/2026): una caja de mayoreo se vende como dice su lista; no se devuelven piezas sueltas. La caja completa se
  // devuelve con la cancelación del ticket (cancelaciones.ts), dentro de 7 días. Cubre también la aprobación a distancia (resolverDevolucion).
  if (await esVentaDeCajas(env, ventaId)) return falla(409, MENSAJE_CAJA_SIN_PIEZAS);
  // Un ticket que pagó algo con vale o cupón (PR #134) se cancela completo. Con socio (#927) la pieza se devuelve en cupón (devolverEnCupon), y solo
  // por esta ruta se acepta una pieza sin dinero y pagada toda con lo que la CUENTA aún tiene canjeado en el ticket (más abajo): el dinero de una pieza
  // no se reparte entre papel y cuenta.
  const conPapel = await ticketConPapel(env, venta);
  if (conPapel && !venta.cliente_id) return falla(409, 'Este ticket se pagó con un vale: cancélalo completo.');

  const linea = await env.DB.prepare(
    `select l.id, l.producto_id, l.nombre, l.precio, l.cantidad, l.cancelada_cantidad
     from venta_lineas l where l.id = ? and l.venta_id = ?`,
  ).bind(lineaId, ventaId).first<{
    id: number; producto_id: string | null; nombre: string; precio: number; cantidad: number; cancelada_cantidad: number;
  }>();
  if (!linea) return falla(404, 'La pieza no es de este ticket.');
  const quedan = linea.cantidad - linea.cancelada_cantidad;
  if (quedan <= 0) return falla(409, 'Esa pieza ya estaba cancelada.');
  if (p.cantidad > quedan) return falla(400, `Solo quedan ${quedan} de esa pieza en el ticket.`);

  // Un ticket con tarjeta o transferencia puede devolverse en efectivo del cajon (Isaac, 17/10); el corte lo cuenta asi.
  // Un ticket mixto (#956) siempre devuelve en efectivo: su parte en tarjeta queda fija. resolverDevolucion pasa por aqui y coincide.
  const devolverEn = p.devolverEn === 'efectivo' || venta.forma_pago === 'mixto' ? 'efectivo' : venta.forma_pago;
  const pagado = venta.total - venta.dolarones;
  const importe = importePiezas({
    precio: linea.precio, cantidad: p.cantidad, restan: venta.descuento > 0 ? await piezasQueQuedan(env, ventaId) : 0,
    total: venta.total, descuento: venta.descuento, devuelto: venta.devuelto, dolaronesDevueltos: venta.dolarones_devueltos,
  });
  const reparto = repartirDevolucion({
    importe, pagado, devuelto: venta.devuelto,
    dolarones: venta.dolarones, dolaronesDevueltos: venta.dolarones_devueltos,
  });
  // Ticket con papel: solo pasa una pieza que no mueve dinero y cuyos Dolarones regresan todos a la cuenta (sin tocar un cupón). Es la pieza que
  // devolverEnCupon no puede dar en cupón («Cancélalas normal») y que de otro modo no tendría salida: cancelar completo ya no se puede tras un cupón.
  if (conPapel && !(importe > 0 && reparto.dinero === 0 && reparto.dolarones === importe && importe <= await canjeDeCuentaPendiente(env, ventaId)))
    return falla(409, 'Este ticket se pagó con un vale o cupón: devuelve la pieza en cupón o cancélalo completo.');
  const ahora = new Date().toISOString();
  const reverso = await sentenciasDeReverso(env, {
    ventaId, clienteId: venta.cliente_id, autor, ahora, completa: false, perdona: p.defectuosa,
    dolarones: reparto.dolarones, pagadoRestante: pagado - venta.devuelto - reparto.dinero,
  });
  const gastados = p.defectuosa ? 0 : reverso.falta;
  const desglose: Desglose = { valor: reparto.dinero, gastados, devuelve: reparto.dinero - gastados, dolarones: reparto.dolarones,
    ...(p.defectuosa ? { perdonados: reverso.falta } : {}) };
  return { venta, linea, devolverEn, reparto, reverso, desglose, ahora };
}

/**
 * La devolucion en si: una sola escritura, con las sentencias que calculó prepararPieza (cada saldo leído es condición de la suya, #1214). `extra` agrega sentencias al mismo batch (el rastro de la aprobacion con PIN),
 * asi que se devuelve y se registra quien aprobo, o ninguna de las dos. El id de la devolucion es unico: un reintento
 * (o la aprobacion remota repetida) no devuelve dos veces.
 */
async function escribirPieza(
  env: Env, ventaId: string, p: PedidoPieza, prep: Exclude<Awaited<ReturnType<typeof prepararPieza>>, { res: Resultado }>,
  correo: string, tienda: string, aprobadoPor = '', extra: (ahora: string) => D1PreparedStatement[] = () => [],
): Promise<Resultado> {
  const { venta, linea, devolverEn, reparto, reverso, desglose, ahora } = prep;
  const sinVer = revisarDescuento(desglose, p.descuento);
  if (sinVer) return sinVer;
  const caja = await cajaDe(env, correo, p.caja, tienda);
  try {
    await env.DB.batch([
      // Primero el candado: si otra cancelacion de este ticket se adelanto, aborta todo.
      env.DB.prepare(
        `update ventas set revision = ?, devuelto = devuelto + ?, devuelto_descontado = devuelto_descontado + ?, dolarones_devueltos = dolarones_devueltos + ?
         where id = ?`,
      ).bind(venta.revision + 1, reparto.dinero, desglose.gastados, reparto.dolarones, ventaId),
      env.DB.prepare('update venta_lineas set cancelada_cantidad = cancelada_cantidad + ? where id = ?')
        .bind(p.cantidad, linea.id),
      env.DB.prepare(
        `insert into devoluciones (id, venta_id, linea_id, cantidad, importe, dolarones, forma_pago, caja, autor, motivo, creado_en, tienda, descontado, perdonado, defectuosa, aprobado_por)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(p.id, ventaId, linea.id, p.cantidad, desglose.devuelve, reparto.dolarones, devolverEn, caja, correo, p.motivo, ahora, tienda,
        desglose.gastados, desglose.perdonados ?? 0, p.defectuosa ? 1 : 0, aprobadoPor),
      // La pieza entra a la tienda donde se devuelve (R3 de #793).
      ...moverDevuelta(env, { devolucion: p.id, ventaId, producto: linea.producto_id, cantidad: p.cantidad, defectuosa: p.defectuosa, tienda, caja, autor: correo, ahora }),
      ...reverso.sentencias,
      ...extra(ahora),
    ]);
  } catch (error) {
    const texto = String(error);
    if (texto.includes('UNIQUE') && texto.includes('devoluciones')) {
      const ya = await env.DB.prepare('select id, importe, dolarones, descontado from devoluciones where id = ?').bind(p.id).first();
      if (ya) return { status: 200, cuerpo: { ...ya, venta_id: ventaId, duplicada: true } };
    }
    if (texto.includes('ticket cambio') || texto.includes('pieza ya cancelada')) {
      return { status: 409, cuerpo: { error: 'Alguien mas cambio este ticket. Vuelve a abrirlo.' } };
    }
    // El cliente gastó (o recuperó) Dolarones entre la lectura y aquí: no se escribió nada; se enseña el desglose de ahora (#1214).
    if (saldoCambio(error)) {
      const otra = await prepararPieza(env, ventaId, linea.id, p, correo);
      return 'res' in otra ? otra.res : revisarDescuento(otra.desglose, p.descuento) ?? SALDO_CAMBIO;
    }
    throw error;
  }
  return { status: 201, cuerpo: { id: p.id, venta_id: ventaId, cantidad: p.cantidad, devuelto: desglose.devuelve, descontado: desglose.gastados,
    ...(p.defectuosa ? { defectuosa: true } : {}), dolarones: reparto.dolarones, forma_pago: devolverEn } };   // forma_pago: #1161
}

/**
 * Cancela `cantidad` piezas de una linea. Idempotente por `id`, que la caja
 * genera al abrir el formulario: un reintento tras red caida no devuelve dos veces.
 *
 * Devolver DINERO (efectivo, tarjeta o transferencia) lo autoriza el dueno o un supervisor (#837, regla de Isaac del 16/11/2026):
 * ellos devuelven directo; el cajero lo hace con el PIN de uno de ellos en la misma caja, o a distancia (`solicitudes`, tipo `devolucion`,
 * con el id de esta devolucion como id de la solicitud). Lo que no es dinero (pieza pagada toda con Dolarones) no pide a nadie.
 * Con `defectuosa` (#1214) el dueno es el unico que aprueba, mueva dinero o no. Descontar Dolarones gastados lo aprueba quien aprueba el dinero.
 * Devolver en cupon es otra ruta (devolverEnCupon) y la hace el cajero solo.
 */
export async function cancelarPieza(
  ventaId: string, lineaId: number, request: Request, env: Env, correo: string, tienda: string, ctx?: ExecutionContext,
): Promise<Response> {
  if (!UUID.test(ventaId)) return json({ error: 'Identificador de venta invalido.' }, 400);
  const cuerpo = (await request.json().catch(() => ({}))) as {
    id?: unknown; cantidad?: unknown; motivo?: unknown; caja?: unknown; devolver_en?: unknown; aprobador?: unknown; pin?: unknown; solicitar?: unknown;
    descuento?: unknown; defectuosa?: unknown;
  };
  const id = String(cuerpo.id ?? '');
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  const motivo = String(cuerpo.motivo ?? '').trim().slice(0, 200);
  if (!motivo) return json({ error: 'Escribe el motivo de la cancelacion.' }, 400);
  const cantidad = Number(cuerpo.cantidad ?? 1);
  if (!Number.isInteger(cantidad) || cantidad < 1) return json({ error: 'Cantidad invalida.' }, 400);

  const previa = await env.DB.prepare('select id, importe, dolarones, descontado from devoluciones where id = ?')
    .bind(id).first<{ id: string; importe: number; dolarones: number; descontado: number }>();
  if (previa) return json({ ...previa, venta_id: ventaId, duplicada: true });
  // Un reintento de la solicitud a distancia: la misma sigue pendiente (o ya fue resuelta, y la caja se entera preguntando por ella).
  const pedida = await env.DB.prepare(`select estado from solicitudes where id = ? and tipo = 'devolucion'`).bind(id).first<{ estado: string }>();
  if (pedida) return pedida.estado === 'pendiente' ? json({ pendiente: true, solicitud_id: id }, 202)
    : json({ error: `Esa solicitud ya estaba ${pedida.estado}: abre el ticket otra vez.` }, 409);

  // Mientras otra devolución de dinero espera al dueño el ticket no se toca por otro camino: la solicitud quedó atada a cómo estaba.
  if (await devolucionPendiente(env, ventaId)) return json({ error: HAY_DEVOLUCION }, 409);

  const defectuosa = cuerpo.defectuosa === true;
  const pedido: PedidoPieza = { id, cantidad, motivo, devolverEn: cuerpo.devolver_en, caja: cuerpo.caja, descuento: cuerpo.descuento, defectuosa };
  const prep = await prepararPieza(env, ventaId, lineaId, pedido, correo);
  if ('res' in prep) return responder(prep.res);

  const usuario = await leerUsuario(env, correo);
  const admite = defectuosa ? apruebaDefectuosa : apruebaDinero;
  const autoriza = !!usuario && admite(usuario.roles);
  if (autoriza || (prep.reparto.dinero === 0 && !defectuosa)) {
    return responder(await escribirPieza(env, ventaId, pedido, prep, correo, tienda, autoriza ? correo : ''));
  }
  const { devuelve, gastados } = prep.desglose;
  // Sin aprobación todavía, el desglose va en el 403 de abajo; con ella, quien aprueba tiene que haber visto el descuento, y eso se revisa antes del PIN:
  // no le gasta un intento (#1214).
  const sinVer = revisarDescuento(prep.desglose, cuerpo.aprobador || cuerpo.solicitar === true ? cuerpo.descuento : gastados);
  if (sinVer) return responder(sinVer);

  const nombre = usuario?.nombre ?? '';
  // La caja y la tienda se validan aquí (una caja de otra tienda es 400) y es lo que se guarda: al aprobarse la pieza entra a esa tienda.
  // `revision`, `devolver_en`, `dinero` y `descontado` atan la solicitud a como está el ticket ahora: si cambia, la aprobación se rechaza (resolverDevolucion).
  const caja = await cajaDe(env, correo, cuerpo.caja, tienda);
  const datos = { venta_id: ventaId, linea_id: lineaId, cantidad, devolver_en: prep.devolverEn, caja, tienda, dinero: devuelve,
    ...(gastados ? { descontado: gastados } : {}), ...(defectuosa ? { defectuosa: 1 } : {}), revision: prep.venta.revision };

  // Aprobada en la caja con el PIN del dueno: se devuelve y se deja el rastro en el mismo batch.
  if (cuerpo.aprobador) {
    const aprobo = await aprobadorConPin(env, correo, cuerpo.aprobador, cuerpo.pin, caja, tienda, admite);
    if ('error' in aprobo) return json({ error: aprobo.error }, aprobo.status);
    return responder(await escribirPieza(env, ventaId, pedido, prep, correo, tienda, aprobo.por, (ahora) => [
      insertarSolicitud(env, id, correo, nombre, motivo, { ...datos, via: 'pin' }, ahora, aprobo.por, 'devolucion'),
    ]));
  }

  // Aprobacion a distancia: queda pendiente para /avisos. No se mueve dinero, existencia ni Dolarones hasta que el dueno la apruebe.
  if (cuerpo.solicitar === true) {
    // Una terminal de sucursal debe decir su caja: de ella sale la tienda donde entra la pieza al aprobarse.
    if (tienda !== TIENDA_CENTRAL && !nombreCaja(cuerpo.caja)) return json({ error: 'Elige arriba qué caja es esta computadora.' }, 400);
    const resumen = `${cantidad} × ${prep.linea.nombre} por ${pesos(devuelve)} (${prep.devolverEn})${notaDescuento(prep.desglose, defectuosa)}`;
    try {
      await insertarSolicitud(env, id, correo, nombre, motivo, { ...datos, resumen, via: 'remoto' }, new Date().toISOString(), null, 'devolucion').run();
    } catch (error) {
      if (!String(error).includes('UNIQUE')) throw error;
      return json({ pendiente: true, solicitud_id: id }, 202);   // doble clic: ya quedo pedida
    }
    avisarDueno(env, ctx, request, `Devolución de dinero por aprobar: ${pesos(devuelve)}`,
      `${nombre || correo} pide devolver ${resumen} de una venta de ${pesos(prep.venta.total)}.\nMotivo: ${motivo}`
      + `\nTienda: ${TIENDAS[esTienda(tienda) ? tienda : tiendaDeCaja(caja)].nombre} · ${caja || 'sin caja'}`);   // #1161: de qué tienda y caja (DIN-09)
    return json({ pendiente: true, solicitud_id: id }, 202);
  }

  return json({
    requiere_aprobacion: true,
    desglose: prep.desglose,
    error: defectuosa ? DEFECTUOSA_GERENCIA
      : 'Devolver dinero necesita la aprobación del supervisor o de gerencia. '
      + (gastados ? 'Los Dolarones ganados con esta compra ya se usaron y se descuentan, también en cupón: dile al cliente cuánto se le devuelve. Si está de acuerdo: '
        : 'Ofrece primero «Devolver en cupón» (lo haces tú). Si el cliente insiste en dinero: ')
      + 'aprueba con el PIN del supervisor o de gerencia, o envía la solicitud a gerencia (si esta pantalla no lo ofrece, recarga la caja).',
    duenos: await aprobadoresDeDinero(env, tienda, admite),   // dueño y supervisores de esta tienda con PIN; de una defectuosa, solo dueños
  }, 403);
}

/** Lo que gerencia lee en la solicitud además del importe (#1214): cuánto se descontó o que la pieza es defectuosa. */
const notaDescuento = (d: Desglose, defectuosa: boolean) => defectuosa
  ? `. DEFECTUOSA: valor completo y no regresa a la venta${d.perdonados ? `; ${pesos(d.perdonados)} de Dolarones ya gastados no se descuentan` : ''}`
  : d.gastados ? `: vale ${pesos(d.valor)} menos ${pesos(d.gastados)} de Dolarones ya gastados` : '';

/**
 * El dueno aprueba o rechaza una devolucion de dinero pendiente (la llama resolverSolicitud). Mismo patron que
 * resolverCancelacion: se reclama la solicitud (solo gana uno si dos duenos la resuelven juntos), luego se escribe.
 * Una sola vez: el id de la devolucion es el id de la solicitud y `devoluciones.id` es unico, asi que un reintento
 * (o un dueno que la aprueba dos veces) no devuelve dos veces. Piezas, cantidad y forma salen de la solicitud, no de quien aprueba.
 * La solicitud solo vale para el ticket como estaba al pedirla (misma `revision`, mismo monto y forma), el mismo dia de la tienda y
 * mientras no cierre un corte de su caja; si no, la aprobacion responde 409 y la deja rechazada.
 */
export async function resolverDevolucion(env: Env, id: string, aprobar: boolean, dueno: string): Promise<Response> {
  const solicitud = await env.DB.prepare('select correo, justificacion, datos, creado_en from solicitudes where id = ?')
    .bind(id).first<{ correo: string; justificacion: string; datos: string; creado_en: string }>();
  if (!solicitud) return json({ error: 'La solicitud no existe.' }, 404);
  if (JSON.parse(solicitud.datos).en_cupon) return resolverDevolucionEnCupon(env, id, aprobar, dueno, solicitud);
  const marcar = (estado: string) => env.DB.prepare(
    `update solicitudes set estado = ?, resuelto_en = ?, resuelto_por = ? where id = ? and estado = 'pendiente'`,
  ).bind(estado, new Date().toISOString(), dueno, id);
  const otraLaResolvio = () => json({ error: 'Otra persona ya la resolvió.' }, 409);
  if (!aprobar) {
    if (!(await marcar('rechazada').run()).meta.changes) return otraLaResolvio();
    return json({ id, estado: 'rechazada' });
  }
  // ponytail: entre reclamar y escribir no hay transaccion (igual que resolverCancelacion); si el Worker muere en ese
  // hueco queda aprobada sin devolver y se ve en /cuentas como aprobada (la caja no la da por hecha sin su devolucion: listarSolicitudes).
  if (!(await marcar('aprobada').run()).meta.changes) return otraLaResolvio();
  // Un 4xx al aprobar es definitivo (el ticket ya no es el que se pidio): queda RECHAZADA con la razon, no pendiente, para que deje de
  // frenar el ticket y la venta «en la mano»; la caja la ve rechazada y la vuelve a pedir. Una excepcion (D1 caido) si la regresa a pendiente.
  const rechazar = async (r: Resultado): Promise<Response> => {
    await env.DB.prepare(
      `update solicitudes set estado = 'rechazada', datos = json_set(datos, '$.rechazo', ?) where id = ? and estado = 'aprobada' and resuelto_por = ?`,
    ).bind(String(r.cuerpo.error ?? 'No se pudo devolver.'), id, dueno).run();
    return responder(r);
  };
  try {
    const datos = JSON.parse(solicitud.datos) as { venta_id: string; linea_id: number; cantidad: number; devolver_en: string; caja?: string; tienda?: string; dinero?: number; descontado?: number;
      defectuosa?: number; revision?: number };
    // Solo vale el mismo dia de la tienda y mientras no se haya cerrado un corte de esa caja: el dinero de un corte ya cerrado no se mueve despues.
    if (solicitud.creado_en < delDia(hoyTienda())[0]) return await rechazar({ status: 409, cuerpo: { error: 'Pasó el día de la tienda: vuelve a pedirla.' } });
    if (datos.caja && await env.DB.prepare('select 1 as x from cortes where caja = ? and hasta > ? limit 1').bind(datos.caja, solicitud.creado_en).first())
      return await rechazar({ status: 409, cuerpo: { error: 'Pasó el corte: vuelve a pedirla.' } });
    const pedido: PedidoPieza = { id, cantidad: datos.cantidad, motivo: solicitud.justificacion, devolverEn: datos.devolver_en, caja: datos.caja,
      descuento: datos.descontado, defectuosa: datos.defectuosa === 1 };
    const prep = await prepararPieza(env, datos.venta_id, datos.linea_id, pedido, solicitud.correo);
    if ('res' in prep) return await rechazar(prep.res);
    // El ticket tiene que seguir como estaba al pedirla: otra devolucion, un cupon, una correccion de pago o una cancelacion suben `revision`.
    if (prep.venta.revision !== datos.revision || prep.desglose.valor !== (datos.dinero ?? 0) + (datos.descontado ?? 0) || prep.devolverEn !== datos.devolver_en)
      return await rechazar({ status: 409, cuerpo: { error: 'El ticket cambió desde que se pidió la devolución: vuelve a pedirla.' } });
    // La pieza entra a la tienda de la terminal que pidio la devolucion (la guardada; las anteriores a #837 la sacan de su caja).
    const r = await escribirPieza(env, datos.venta_id, pedido, prep, solicitud.correo, datos.tienda ?? tiendaDeCaja(datos.caja), dueno);
    if (r.status >= 400) return await rechazar(r.cuerpo.confirmar_descuento ? OTRO_SALDO : r);
    return json({ ...r.cuerpo, id, solicitud_id: id, estado: 'aprobada', linea_id: datos.linea_id });
  } catch (error) {
    await env.DB.prepare(
      `update solicitudes set estado = 'pendiente', resuelto_en = null, resuelto_por = null where id = ? and estado = 'aprobada' and resuelto_por = ?`,
    ).bind(id, dueno).run();
    throw error;
  }
}

/**
 * El cajero retira su solicitud pendiente desde la ventana del ticket (#837): queda rechazada, sin mover nada. La retira quien la pidio, o
 * quien puede aprobar. Compite con la aprobacion por el mismo `update ... where estado = 'pendiente'`: gana una.
 */
export async function retirarSolicitud(ventaId: string, request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as { id?: unknown };
  if (!UUID.test(ventaId)) return json({ error: 'Identificador invalido.' }, 400);
  return retirar(ventaId, String(cuerpo.id ?? ''), env, correo);
}

/** `ventaId` null: un cupón de monto libre (#1241), que no es de ningún ticket. */
export async function retirar(ventaId: string | null, id: string, env: Env, correo: string): Promise<Response> {
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  // #1161: también la cancelación completa pedida a distancia (DIN-04).
  const fila = await env.DB.prepare(`select correo, estado, json_extract(datos, '$.venta_id') as venta_id from solicitudes where id = ? and tipo in ('devolucion', 'cancelacion', 'cupon')`)
    .bind(id).first<{ correo: string; estado: string; venta_id: string | null }>();
  if (!fila || fila.venta_id !== ventaId) return json({ error: 'La solicitud no existe.' }, 404);
  const usuario = await leerUsuario(env, correo);
  if (fila.correo !== correo && !(usuario && apruebaDinero(usuario.roles))) return json({ error: 'Solo quien la pidió la puede retirar.' }, 403);
  const gano = await env.DB.prepare(
    `update solicitudes set estado = 'rechazada', resuelto_en = ?, resuelto_por = ?, datos = json_set(datos, '$.rechazo', 'La retiró quien la pidió.')
     where id = ? and estado = 'pendiente'`,
  ).bind(new Date().toISOString(), correo, id).run();
  if (!gano.meta.changes) return json({ error: `Ya estaba ${fila.estado}.`, estado: fila.estado }, 409);
  return json({ id, estado: 'rechazada' });
}

/**
 * Las solicitudes de devolucion de dinero de esta caja (pedidas por quien tiene la sesion o desde esta caja): las pendientes y las resueltas
 * en las ultimas 24 horas. La caja la pregunta al cargar y mientras espera, asi no depende de una ventana abierta ni de la memoria de la pagina.
 * `hecha`: existe la devolucion con el mismo id; una `aprobada` sin ella NO esta hecha.
 * `conCupones` (?cupones=1, la caja de #1241): además los cupones pedidos a gerencia, solo los de ESTA caja, que es donde se imprimen; `hecha` = ya existe el cupón.
 */
export async function listarSolicitudes(env: Env, correo: string, caja: string, conCancelaciones = false, conCupones = false): Promise<Response> {
  if (conCupones) await vencerCupones(env);
  const desde = new Date(Date.now() - 86_400_000).toISOString();
  // #1161 (DIN-04): con `conCancelaciones` (la caja nueva lo pide con ?cancelaciones=1) vienen tambien las cancelaciones completas, con `tipo`;
  // una cancelacion `hecha` es la que dejo la venta cancelada. Sin el parametro la respuesta es la de siempre (cajas con la pagina vieja).
  const { results } = await env.DB.prepare(
    `select s.id, s.tipo, s.estado, s.creado_en, s.resuelto_en, json_extract(s.datos, '$.venta_id') as venta_id, json_extract(s.datos, '$.resumen') as resumen,
       json_extract(s.datos, '$.rechazo') as rechazo, (d.id is not null or c.id is not null or ab.id is not null or (s.tipo = 'cancelacion' and v.cancelada = 1)) as hecha, d.importe,
       json_extract(s.datos, '$.en_cupon') as en_cupon, json_extract(s.datos, '$.a_cuenta') as a_cuenta, json_extract(s.datos, '$.defectuosa') as defectuosa, d.descontado, case when s.tipo = 'cupon' then json_extract(s.datos, '$.importe') else json_extract(s.datos, '$.importe_cupon') end as importe_cupon
     from solicitudes s left join devoluciones d on d.id = s.id left join vales_dolarones c on c.id = s.id left join dolarones_lotes ab on ab.id = s.id left join ventas v on s.tipo = 'cancelacion' and v.id = json_extract(s.datos, '$.venta_id')
     where (((s.tipo = 'devolucion' and json_extract(s.datos, '$.en_cupon') is null) or (?4 = 1 and s.tipo = 'cancelacion' and json_extract(s.datos, '$.via') = 'remoto'))
         and (s.correo = ?1 or (?2 != '' and json_extract(s.datos, '$.caja') = ?2))
       or ?5 = 1 and ?2 != '' and json_extract(s.datos, '$.caja') = ?2 and (s.tipo = 'cupon' or (s.tipo = 'devolucion' and json_extract(s.datos, '$.en_cupon') = 1)))
       and (s.estado = 'pendiente' or s.creado_en >= ?3) order by s.creado_en`,
  ).bind(correo, caja, desde, conCancelaciones ? 1 : 0, conCupones ? 1 : 0).all();
  return json(results.map((f) => ({ ...f, hecha: !!f.hecha })));
}

/**
 * Plazo de devoluciones (#948): hasta 7 dias despues de la compra la devolucion en cupon la autoriza el cajero; pasado ese plazo, el encargado
 * (regla de gerencia que ya cita la guia de la caja, ayuda-contenido.js: «pasaron más de 7 días … llama al encargado»). Dias corridos de 24 h.
 */
export const PLAZO_DEVOLUCION_MS = 7 * 86_400_000;

/**
 * ¿Ya paso el plazo? `creado_en` lo manda la caja (G1 del 16/11: sin limite inferior), asi que se toma la mas antigua entre ella y `registrado_en`
 * (la hora a la que la venta llego al servidor, que la caja no controla): una hora recien puesta a mano no rejuvenece una venta vieja, y una venta
 * cobrada sin red se mide desde que se cobro. Una fecha ilegible se ignora; sin ninguna legible se trata como fuera de plazo.
 */
export function fueraDePlazo(creadoEn: string, registradoEn: string, ahoraMs: number): boolean {
  const fechas = [creadoEn, registradoEn].map((f) => Date.parse(f)).filter(Number.isFinite);
  return fechas.length === 0 || ahoraMs - Math.min(...fechas) > PLAZO_DEVOLUCION_MS;
}

/**
 * Cupon (o abono a la cuenta) de una venta fuera de plazo: lo aprueba el supervisor o gerencia, igual que devolver dinero (#837): ellos mismos con su sesion, o el
 * cajero con el PIN de uno de ellos en esta caja (aprobadorConPin: mismo contador de intentos), o a distancia con `solicitar` (#1241, solicitarDevolucionEnCupon).
 * `por`: quien aprobo (queda en el cupon, `aprobado_por`), o null dentro del plazo. Se llama ya validado el pedido: nada se escribe aqui.
 * #1214: descontar Dolarones ya gastados pide la misma aprobacion siempre; una pieza defectuosa, la de gerencia.
 */
async function aprobacionDeCupon(
  env: Env, { venta, caja, desglose, defectuosa }: CuponPreparado, cuerpo: { aprobador?: unknown; pin?: unknown; solicitar?: unknown; descuento?: unknown }, correo: string, tienda: string,
  solicitar: () => Promise<Response>,
): Promise<{ por: string | null } | { res: Response }> {
  const registrada = await env.DB.prepare('select registrado_en from ventas where id = ?').bind(venta.id).first<{ registrado_en: string }>();
  // #1252: con anticipo la aprobación se pide siempre, dentro o fuera del plazo.
  const vieja = fueraDePlazo(venta.creado_en, registrada?.registrado_en ?? '', Date.now());
  const usuario = await leerUsuario(env, correo);
  const admite = defectuosa ? apruebaDefectuosa : apruebaDinero;
  const autoriza = !!usuario && admite(usuario.roles);
  const necesita = vieja || venta.anticipo > 0 || desglose.gastados > 0 || defectuosa;
  // Quien confirma (o aprueba) tiene que haber visto el descuento, antes del PIN; sin aprobación todavía, el desglose va en el 403 de abajo.
  const confirma = !necesita || autoriza || cuerpo.aprobador || cuerpo.solicitar === true;
  const sinVer = revisarDescuento(desglose, confirma ? cuerpo.descuento : desglose.gastados);
  if (sinVer) return { res: responder(sinVer) };
  if (!necesita) return { por: null };
  if (autoriza) return { por: correo };
  if (cuerpo.solicitar === true) return { res: await solicitar() };
  if (cuerpo.aprobador) {
    const aprobo = await aprobadorConPin(env, correo, cuerpo.aprobador, cuerpo.pin, caja, tienda, admite);
    return 'error' in aprobo ? { res: json({ error: aprobo.error }, aprobo.status) } : { por: aprobo.por };
  }
  return { res: json({
    requiere_aprobacion: true, fuera_de_plazo: vieja, desglose,
    error: defectuosa ? DEFECTUOSA_GERENCIA : (desglose.gastados > 0 ? 'Los Dolarones ganados con esta compra ya se usaron: descontarlos necesita la aprobación del supervisor o de gerencia. '
      : vieja ? 'Esta compra tiene más de 7 días: devolverla en cupón necesita la aprobación del supervisor o de gerencia. '
      : 'Esta venta usó anticipo: devolverla en cupón necesita la aprobación del supervisor o de gerencia. ')
      + 'Envía la solicitud a gerencia o aprueba aquí con PIN (si esta pantalla no lo ofrece, recarga la caja).',
    duenos: await aprobadoresDeDinero(env, tienda, admite),
  }, 403) };
}

const piezasQueQuedan = async (env: Env, ventaId: string) => (await env.DB.prepare(
  'select sum(cantidad - cancelada_cantidad) as restan from venta_lineas where venta_id = ?',
).bind(ventaId).first<{ restan: number }>())!.restan;

/**
 * Devolver piezas con un cupón de Dolarones en lugar de dinero (Issue #330). Como
 * cancelarPieza, pieza por pieza y en un solo batch, pero el dinero no sale del cajon:
 * queda en `devoluciones.cupon` y `ventas.devuelto_cupon` (el corte lo vuelve a sumar) y
 * sale un cupón por `porcentajeCupon` de ese dinero. Lo pagado con Dolarones regresa al socio
 * como siempre. `id` (de la caja) es el id del cupón: un reenvio no emite dos.
 * Fuera del plazo de devoluciones (PLAZO_DEVOLUCION_MS) pide la aprobacion del supervisor o de gerencia (#948).
 * `lineas`: [{ linea, cantidad }] o 'todo' (lo que queda del ticket).
 * `a_cuenta` (#1214): el mismo importe, abonado a la cuenta del socio del ticket en lugar de imprimirse (abonoPorDevolucion). `defectuosa`: ver moverDevuelta.
 */
export async function devolverEnCupon(ventaId: string, request: Request, env: Env, correo: string, tienda: string, ctx?: ExecutionContext): Promise<Response> {
  if (!UUID.test(ventaId)) return json({ error: 'Identificador de venta invalido.' }, 400);
  const cuerpo = (await request.json().catch(() => ({}))) as { id?: unknown; lineas?: unknown; motivo?: unknown; caja?: unknown; aprobador?: unknown; pin?: unknown; solicitar?: unknown;
    descuento?: unknown; defectuosa?: unknown; a_cuenta?: unknown };
  const id = String(cuerpo.id ?? '');
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  const motivo = String(cuerpo.motivo ?? '').trim().slice(0, 200);
  if (!motivo) return json({ error: 'Escribe el motivo de la devolucion.' }, 400);
  await vencerCupones(env);
  // Un reintento de la solicitud a distancia (#1241): la misma sigue pendiente, o ya la resolvieron.
  const pedida = await env.DB.prepare('select estado from solicitudes where id = ?').bind(id).first<{ estado: string }>();
  if (pedida?.estado === 'pendiente') return json({ pendiente: true, solicitud_id: id }, 202);
  if (pedida && pedida.estado !== 'aprobada') return json({ error: `Esa solicitud ya estaba ${pedida.estado}: abre el ticket otra vez.` }, 409);

  return cuponDeVenta(ventaId, { id, motivo, lineas: cuerpo.lineas, caja: cuerpo.caja, aCuenta: cuerpo.a_cuenta === true, defectuosa: cuerpo.defectuosa === true }, env, correo, tienda, (p) =>
    aprobacionDeCupon(env, p, cuerpo, correo, tienda, () => solicitarDevolucionEnCupon(request, env, ctx, { id, motivo, correo, tienda, ...p })));
}

interface PedidoCupon { id: string; motivo: string; lineas: unknown; caja: unknown; aCuenta: boolean; defectuosa: boolean }
interface CuponPreparado { venta: VentaFila; caja: string; pedidas: { linea: number; cantidad: number }[]; importeCupon: number; piezas: string; desglose: Desglose; aCuenta: boolean; defectuosa: boolean }

/** La devolución en cupón en sí. `autorizar` corre con todo validado y calculado, antes de escribir; `extra` va en el mismo lote (la aprobación a distancia). */
async function cuponDeVenta(
  ventaId: string, cuerpo: PedidoCupon, env: Env, correo: string, tienda: string,
  autorizar: (p: CuponPreparado) => Promise<{ por: string | null } | { res: Response }>, extra: (ahora: string) => D1PreparedStatement[] = () => [],
): Promise<Response> {
  const { id, motivo, aCuenta, defectuosa } = cuerpo;

  const yaHecha = async () => {
    const [cupon, abono] = [await leerCupon(env, id), await leerAbono(env, id)];
    return cupon || abono ? json({ id, venta_id: ventaId, ...(cupon ? { cupon } : { abono }), duplicada: true }) : null;
  };
  const previo = await yaHecha();
  if (previo) return previo;

  const venta = await leerVenta(env, ventaId);
  if (!venta) return json({ error: 'La venta no existe.' }, 404);
  if (venta.cancelada) return json({ error: 'El ticket ya estaba cancelado completo.' }, 409);
  if (await envioSinSalir(env, ventaId)) return json({ error: ENVIO_SIN_SALIR }, 409);
  // #1134: ni por pieza ni completa en cupón: la caja de mayoreo no da Dolarones; se reembolsa completa con la cancelación del ticket.
  if (await esVentaDeCajas(env, ventaId)) return json({ error: MENSAJE_CAJA_SIN_PIEZAS }, 409);
  // Sin socio, un ticket pagado con vale solo se cancela completo. Con socio y cupón (#927) la pieza sí se devuelve en cupón.
  if (venta.dolarones > 0 && !venta.cliente_id) {
    return json({ error: 'Este ticket se pagó con un vale: cancélalo completo, en dinero.' }, 409);
  }
  if (aCuenta && !venta.cliente_id) return json({ error: 'Este ticket no tiene socio: usa «Devolver en cupón».' }, 409);
  // La que se está aprobando (mismo id, #1241) no se frena a sí misma.
  const enEspera = await devolucionPendiente(env, ventaId);
  if (enEspera && enEspera.id !== id) return json({ error: HAY_DEVOLUCION }, 409);

  const { results: todas } = await env.DB.prepare(
    'select id, producto_id, nombre, precio, cantidad, cancelada_cantidad from venta_lineas where venta_id = ? order by id',
  ).bind(ventaId).all<{ id: number; producto_id: string | null; nombre: string; precio: number; cantidad: number; cancelada_cantidad: number }>();
  const pedidas = cuerpo.lineas === 'todo'
    ? todas.filter((l) => l.cantidad > l.cancelada_cantidad).map((l) => ({ linea: l.id, cantidad: l.cantidad - l.cancelada_cantidad }))
    : Array.isArray(cuerpo.lineas)
      ? (cuerpo.lineas as { linea?: unknown; cantidad?: unknown }[]).map((l) => ({ linea: Number(l?.linea), cantidad: Number(l?.cantidad ?? 1) }))
      : [];
  if (pedidas.length === 0 || pedidas.length > 100) return json({ error: 'Elige las piezas que se devuelven.' }, 400);
  if (new Set(pedidas.map((p) => p.linea)).size !== pedidas.length) return json({ error: 'Pieza repetida.' }, 400);

  // Pieza por pieza, como si se cancelaran una tras otra (mismo reparto que cancelarPieza).
  const pagado = venta.total - venta.dolarones;
  let devuelto = venta.devuelto;
  let dolaronesDevueltos = venta.dolarones_devueltos;
  let restan = todas.reduce((n, l) => n + l.cantidad - l.cancelada_cantidad, 0);
  let base = 0;
  const ahora = new Date();
  const iso = ahora.toISOString();
  const caja = await cajaDe(env, correo, cuerpo.caja, tienda);
  const piezasDevueltas: { devolucion: string; linea: (typeof todas)[number]; cantidad: number; dinero: number; dolarones: number }[] = [];
  for (const p of pedidas) {
    const linea = todas.find((l) => l.id === p.linea);
    if (!linea) return json({ error: 'La pieza no es de este ticket.' }, 404);
    const quedan = linea.cantidad - linea.cancelada_cantidad;
    if (!Number.isInteger(p.cantidad) || p.cantidad < 1) return json({ error: 'Cantidad invalida.' }, 400);
    if (quedan <= 0) return json({ error: 'Esa pieza ya estaba cancelada.' }, 409);
    if (p.cantidad > quedan) return json({ error: `Solo quedan ${quedan} de esa pieza en el ticket.` }, 400);
    const importe = importePiezas({ precio: linea.precio, cantidad: p.cantidad, restan, total: venta.total,
      descuento: venta.descuento, devuelto, dolaronesDevueltos });
    const reparto = repartirDevolucion({ importe, pagado, devuelto, dolarones: venta.dolarones, dolaronesDevueltos });
    devuelto += reparto.dinero;
    dolaronesDevueltos += reparto.dolarones;
    restan -= p.cantidad;
    base += reparto.dinero;
    piezasDevueltas.push({ devolucion: crypto.randomUUID(), linea, cantidad: p.cantidad, dinero: reparto.dinero, dolarones: reparto.dolarones });
  }
  const porcentaje = await porcentajeCupon(env);
  // Lo que se pagó con Dolarones (la parte de la pieza que pasa del dinero) regresa primero a la CUENTA, hasta lo que ella aún tiene canjeado en
  // este ticket; lo demás lo pagó un cupón viejo, que no se restaura: se suma 1:1 (sin el porcentaje) al cupón nuevo (#927). Todo sale de las bitácoras.
  const dolaronesDelta = dolaronesDevueltos - venta.dolarones_devueltos;
  const papelPendiente = dolaronesDelta > 0 && venta.cliente_id ? await papelPorReemitir(env, ventaId) : 0;
  const cuentaPendiente = papelPendiente > 0 ? await canjeDeCuentaPendiente(env, ventaId) : dolaronesDelta;
  const papel = Math.min(Math.max(0, dolaronesDelta - cuentaPendiente), papelPendiente);
  // #1252: de lo que regresa, primero el anticipo (1:1, sin el porcentaje); el resto es lo pagado ese día, como siempre.
  const delAnticipo = Math.min(base, venta.anticipo - venta.anticipo_devuelto);
  // #1214: lo que ganó la compra y ya se gastó baja primero lo pagado ese día (antes del porcentaje) y luego el anticipo.
  const reverso = await sentenciasDeReverso(env, {
    ventaId, clienteId: venta.cliente_id, autor: correo, ahora: iso, completa: false, perdona: defectuosa,
    dolarones: dolaronesDelta - papel, papel, pagadoRestante: pagado - devuelto,
  });
  const gastados = defectuosa ? 0 : reverso.falta;
  const delDia = Math.min(gastados, base - delAnticipo);
  const importeCupon = Math.max(0, delAnticipo - (gastados - delDia)) + Math.round(((base - delAnticipo - delDia) * porcentaje) / 100) + papel;
  const desglose: Desglose = { valor: base, gastados, devuelve: base - gastados, dolarones: dolaronesDelta - papel, cupon: importeCupon,
    ...(defectuosa ? { perdonados: reverso.falta } : {}) };
  // El papel que se re-emite es de quien lo trae, no de la cuenta: esa pieza se devuelve en cupón (#927).
  if (aCuenta && papel > 0) return json({ error: 'Una parte de esas piezas se pagó con un cupón: usa «Devolver en cupón».' }, 409);
  if (importeCupon <= 0 && (base === 0 || gastados < base)) {   // con lo gastado igual o mayor, el mensaje es el de revisarDescuento
    return json({ error: 'Esas piezas se pagaron con Dolarones: no hay dinero que pasar a cupón. Cancélalas normal.' }, 409);
  }
  const piezas = pedidas.map((p) => `${p.cantidad} × ${todas.find((l) => l.id === p.linea)!.nombre}`).join(', ');
  const plazo = await autorizar({ venta, caja, pedidas, importeCupon, piezas, desglose, aCuenta, defectuosa });   // #948
  if ('res' in plazo) return plazo.res;
  const vale = aCuenta ? null : nuevoCupon(env, {
    id, origen: 'devolucion', importe: importeCupon, ahora, ventaOrigen: ventaId, motivo, autor: correo, aprobadoPor: plazo.por ?? undefined,
  });
  const cuenta = aCuenta ? abonoPorDevolucion(env, { id, clienteId: venta.cliente_id!, ventaId, importe: importeCupon, autor: correo, ahora }) : null;
  // Lo descontado se reparte en orden entre las piezas: en cada renglón, cupón + descontado es el dinero de esa pieza.
  let porDescontar = gastados;
  const sentencias = piezasDevueltas.flatMap((d, i) => {
    const descontado = Math.min(porDescontar, d.dinero);
    porDescontar -= descontado;
    return [
      env.DB.prepare('update venta_lineas set cancelada_cantidad = cancelada_cantidad + ? where id = ?').bind(d.cantidad, d.linea.id),
      env.DB.prepare(
        `insert into devoluciones (id, venta_id, linea_id, cantidad, importe, dolarones, cupon, vale_id, lote_id, forma_pago, caja, autor, motivo, creado_en, tienda,
           descontado, perdonado, defectuosa, aprobado_por)
         values (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(d.devolucion, ventaId, d.linea.id, d.cantidad, d.dolarones, d.dinero - descontado, aCuenta ? null : id, aCuenta ? id : null, venta.forma_pago,
        caja, correo, motivo, iso, tienda, descontado, i === 0 ? desglose.perdonados ?? 0 : 0, defectuosa ? 1 : 0, plazo.por ?? ''),
      ...moverDevuelta(env, { devolucion: d.devolucion, ventaId, producto: d.linea.producto_id, cantidad: d.cantidad, defectuosa, tienda, caja, autor: correo, ahora: iso }),
    ];
  });

  try {
    await env.DB.batch([
      // Primero el candado: si otra cancelacion de este ticket se adelanto, aborta todo.
      env.DB.prepare(
        `update ventas set revision = ?, devuelto = devuelto + ?, devuelto_cupon = devuelto_cupon + ?, devuelto_descontado = devuelto_descontado + ?,
           dolarones_devueltos = dolarones_devueltos + ?, anticipo_devuelto = anticipo_devuelto + ? where id = ?`,
      ).bind(venta.revision + 1, base, base - gastados, gastados, dolaronesDelta, delAnticipo, ventaId),
      ...sentencias,
      ...reverso.sentencias,
      ...(vale ? [vale.sentencia] : []),
      ...(cuenta ? cuenta.sentencias : []),
      ...extra(iso),
    ]);
  } catch (error) {
    if (yaResuelta(error)) return json({ error: 'Otra persona ya la resolvió.' }, 409);
    const texto = String(error);
    if (texto.includes('UNIQUE') && /vales_dolarones|dolarones_lotes/.test(texto)) {
      const ya = await yaHecha();
      if (ya) return ya;
    }
    if (texto.includes('ticket cambio') || texto.includes('pieza ya cancelada')) {
      return json({ error: 'Alguien mas cambio este ticket. Vuelve a abrirlo.' }, 409);
    }
    // El cliente gastó (o recuperó) Dolarones entre la lectura y aquí: no se escribió nada; se calcula otra vez solo para enseñar el desglose de ahora (#1214).
    if (saldoCambio(error)) {
      return cuponDeVenta(ventaId, cuerpo, env, correo, tienda, async (p) => ({ res: responder(revisarDescuento(p.desglose, gastados) ?? SALDO_CAMBIO) }));
    }
    throw error;
  }
  return json({ id, venta_id: ventaId, ...(vale ? { cupon: vale.cupon } : { abono: cuenta!.abono }), base, descontado: gastados, ...(defectuosa ? { defectuosa: true } : {}), porcentaje,
    dolarones: dolaronesDelta, dolarones_cuenta: dolaronesDelta - papel, cupon_papel: papel }, 201);
}

/** La devolución en cupón (o a la cuenta) que necesita aprobación queda pendiente para gerencia (#1241), atada a cómo está el ticket. Nada se mueve hasta que la aprueben. */
async function solicitarDevolucionEnCupon(
  request: Request, env: Env, ctx: ExecutionContext | undefined, p: CuponPreparado & { id: string; motivo: string; correo: string; tienda: string },
): Promise<Response> {
  // El cupón aprobado sale en la caja que lo pidió: sin caja no saldría en ninguna.
  if (!p.caja) return json({ error: 'Elige arriba qué caja es esta computadora.' }, 400);
  const nombre = (await leerUsuario(env, p.correo))?.nombre ?? '';
  const resumen = `${p.piezas} por ${p.aCuenta ? `${p.importeCupon / 100} D a la cuenta del socio` : `un cupón de ${p.importeCupon / 100} D`}${notaDescuento(p.desglose, p.defectuosa)}`;
  const razon = p.defectuosa ? 'trae una pieza defectuosa' : p.desglose.gastados > 0 ? 'ganó Dolarones que ya se gastaron' : p.venta.anticipo > 0 ? 'usó anticipo' : 'tiene más de 7 días';
  try {
    await insertarSolicitud(env, p.id, p.correo, nombre, p.motivo, { venta_id: p.venta.id, en_cupon: 1, lineas: p.pedidas, importe_cupon: p.importeCupon,
      razon, ...(p.desglose.gastados ? { descontado: p.desglose.gastados } : {}), ...(p.defectuosa ? { defectuosa: 1 } : {}), ...(p.aCuenta ? { a_cuenta: 1 } : {}),
      revision: p.venta.revision, caja: p.caja, tienda: p.tienda, resumen, via: 'remoto' }, new Date().toISOString(), null, 'devolucion').run();
  } catch (error) {
    if (!String(error).includes('UNIQUE')) throw error;
    return json({ pendiente: true, solicitud_id: p.id }, 202);   // doble clic: ya quedó pedida
  }
  avisarDueno(env, ctx, request, `Devolución en cupón por aprobar: ${p.importeCupon / 100} D`,
    `${nombre || p.correo} pide devolver ${resumen}. La compra ${razon} y fue de ${pesos(p.venta.total)}.\nMotivo: ${p.motivo}`
    + `\nTienda: ${TIENDAS[esTienda(p.tienda) ? p.tienda : tiendaDeCaja(p.caja)].nombre} · ${p.caja}`);
  return json({ pendiente: true, solicitud_id: p.id }, 202);
}

/**
 * Gerencia resuelve una devolución en cupón (la llama resolverDevolucion). Vale el mismo día de la tienda y para el ticket como estaba (misma `revision` e importe);
 * si no, queda rechazada con la razón. No mira el corte, a diferencia de devolver dinero: aquí no sale nada del cajón.
 */
async function resolverDevolucionEnCupon(
  env: Env, id: string, aprobar: boolean, dueno: string, solicitud: { correo: string; justificacion: string; datos: string; creado_en: string },
): Promise<Response> {
  if (!aprobar) return await rechazarSolicitud(env, id, dueno, null) ? json({ id, estado: 'rechazada' }) : json({ error: 'Otra persona ya la resolvió.' }, 409);
  if (solicitud.creado_en < delDia(hoyTienda())[0]) {
    await rechazarSolicitud(env, id, 'vencida', CUPON_VENCIDO);
    return json({ error: CUPON_VENCIDO }, 409);
  }
  const datos = JSON.parse(solicitud.datos) as { venta_id: string; lineas: unknown; importe_cupon: number; revision: number; caja: string; tienda: string;
    descontado?: number; defectuosa?: number; a_cuenta?: number };
  const r = await cuponDeVenta(datos.venta_id, { id, motivo: solicitud.justificacion, lineas: datos.lineas, caja: datos.caja, aCuenta: datos.a_cuenta === 1, defectuosa: datos.defectuosa === 1 },
    env, solicitud.correo, datos.tienda,
    async (p) => p.desglose.gastados !== (datos.descontado ?? 0) ? { res: responder(OTRO_SALDO) }
      : p.venta.revision === datos.revision && p.importeCupon === datos.importe_cupon ? { por: dueno }
      : { res: json({ error: 'El ticket cambió desde que se pidió la devolución: vuelve a pedirla.' }, 409) },
    (ahora) => [aprobarEnLote(env, id, dueno, ahora)]);
  const cuerpo = (await r.clone().json()) as { error?: string; confirmar_descuento?: boolean };
  if (r.ok) return json({ id, venta_id: datos.venta_id, en_cupon: true, ...(datos.defectuosa ? { defectuosa: true } : {}), estado: 'aprobada' });
  // Un 4xx es definitivo: rechazada con su razón (si otra persona ya la resolvió, no está pendiente y esto no cambia nada).
  const final = cuerpo.confirmar_descuento ? responder(OTRO_SALDO) : r;
  await rechazarSolicitud(env, id, dueno, String((cuerpo.confirmar_descuento ? OTRO_SALDO.cuerpo.error : cuerpo.error) ?? 'No se pudo devolver.'));
  return final;
}

/** Reimprimir el cupón de una devolucion de este ticket: mismo codigo, saldo y vencimiento. */
export async function reimprimirCupon(ventaId: string, valeId: string, env: Env): Promise<Response> {
  if (!UUID.test(ventaId) || !UUID.test(valeId)) return json({ error: 'Identificador invalido.' }, 400);
  const cupon = await env.DB.prepare(`select id, codigo, importe, restante, disponible_desde, vence_en, creado_en, origen
    from vales_dolarones where id = ? and venta_origen = ? and restante > 0 and vence_en > ?`)
    .bind(valeId, ventaId, new Date().toISOString()).first();
  if (!cupon) return json({ error: 'Ese cupón ya se usó o venció.' }, 404);
  const respuesta = json(cupon);
  respuesta.headers.set('cache-control', 'no-store');
  return respuesta;
}
