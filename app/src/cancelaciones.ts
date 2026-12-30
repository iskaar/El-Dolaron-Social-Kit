/**
 * Cancelar una venta completa (Issue #200). El dueno (o un supervisor, #837) cancela directo; el cajero,
 * solo dentro de los primeros minutos de la venta. Pasado ese tiempo necesita la
 * aprobacion del dueno o de un supervisor: con su PIN en la misma caja, o a distancia desde /cuentas
 * (tabla `solicitudes`, tipo `cancelacion`). Cancelar una pieza suelta no cambia
 * (devoluciones.ts).
 */
import { cajaDe, nombreCaja } from './corte.ts';
import { estadoVigente } from './descuentos.ts';
import { sentenciasMover } from './existencias.ts';
import { leerUsuario, leerRoles, apruebaDinero, TIENDA_CENTRAL, TIENDAS, esTienda, tiendaDeCaja, type Rol } from './cuentas.ts';
import { verificarPinAprobacion, valeEnTienda } from './cajeros.ts';
import { sentenciasDeReverso } from './reversos.ts';
import { ENVIO_SIN_SALIR, envioSinSalir } from './pedidos.ts';
import { nuevoCupon } from './vales.ts';
import { avisarDueno } from './avisos.ts';
import { delDia, hoyTienda } from './reportes.ts';
import { rechazoDevolverCaja } from './mayoreo.ts';

/** Lo que tiene el cajero para cancelar solo, contado desde la hora de la venta. */
export const VENTANA_CANCELACION_MS = 5 * 60_000;

/** Mientras una devolución de dinero espera al dueño, el ticket no cambia por otro camino (#837): la solicitud quedó atada a cómo estaba. */
export const HAY_DEVOLUCION = 'Hay una devolución esperando a gerencia en este ticket.';
export const devolucionPendiente = async (env: Env, ventaId: string): Promise<{ id: string; correo: string; resumen: string | null } | null> =>
  env.DB.prepare(`select id, correo, json_extract(datos, '$.resumen') as resumen from solicitudes
    where tipo = 'devolucion' and estado = 'pendiente' and json_extract(datos, '$.venta_id') = ? limit 1`)
    .bind(ventaId).first<{ id: string; correo: string; resumen: string | null }>();

/** La cancelación completa pedida a gerencia que sigue esperando (#1161, DIN-04): la ventana del ticket la muestra y deja retirarla. No frena el ticket. */
export const cancelacionPendiente = async (env: Env, ventaId: string): Promise<{ id: string; correo: string } | null> =>
  env.DB.prepare(`select id, correo from solicitudes
    where tipo = 'cancelacion' and estado = 'pendiente' and json_extract(datos, '$.venta_id') = ? limit 1`)
    .bind(ventaId).first<{ id: string; correo: string }>();

const hora = (iso: string) => new Date(iso).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'short' });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export type Resultado = { status: number; cuerpo: Record<string, unknown> };
const responder = (r: Resultado) => json(r.cuerpo, r.status);

export const pesos = (centavos: number) => `$${(centavos / 100).toFixed(2)}`;

/**
 * Lo que la caja enseña antes de confirmar (#1214), en centavos: el valor en dinero de lo que se devuelve, los Dolarones que ganó esa compra y ya se
 * gastaron (1 D = $1) y lo que de verdad sale. `dolarones`: lo que además regresa al saldo. `cupon`: cuánto de eso va en cupón o a la cuenta.
 * `perdonados`: en una pieza defectuosa, lo gastado que no se descuenta.
 */
export interface Desglose { valor: number; gastados: number; devuelve: number; dolarones: number; cupon?: number; perdonados?: number }

/**
 * Descontar lo ya gastado (#1214) nunca es una sorpresa: quien confirma manda el `descuento` que vio. Si no es el de ahora (no lo ha visto, el saldo
 * cambió o es una caja con la página anterior), no se escribe nada y se responde el desglose; null = puede seguir. Lo gastado que vale igual o más que lo
 * que se devolvería no se cobra ni se perdona desde la caja: sigue siendo aclaración presencial, hasta que Isaac decida otra regla.
 */
export function revisarDescuento(d: Desglose, visto: unknown): Resultado | null {
  if (d.gastados > 0 && d.gastados >= d.valor) return { status: 409, cuerpo: { error:
    `Los Dolarones de esta compra que ya se gastaron (${pesos(d.gastados)}) valen igual o más que lo que se devolvería (${pesos(d.valor)}). Requiere aclaración presencial: desde la caja no se cobra ni se perdona la diferencia.` } };
  if ((visto ?? 0) === d.gastados) return null;
  return { status: 409, cuerpo: { confirmar_descuento: true, desglose: d, error: d.gastados > 0
    ? `Los Dolarones ganados con esta compra ya se usaron: se descuentan ${pesos(d.gastados)} y se devuelven ${pesos(d.devuelve)}. Revisa el desglose y confirma (si esta pantalla no lo muestra, recarga la caja).`
    : 'El saldo de Dolarones del cliente cambió y ya no hay nada que descontar. Revisa el desglose y confirma.' } };
}
/** El batch abortó porque el saldo de un lote o vale ya no era el que se leyó (#1214): quien llama vuelve a calcular. */
export const saldoCambio = (error: unknown) => /saldo insuficiente|saldo de vale invalido/.test(String(error));

/** Lo que haría cancelar completo, sin escribir nada: las validaciones, los reversos y cuánto sale. Lo usan la aprobación (para enseñar el desglose) y la escritura. */
async function prepararCancelacion(env: Env, id: string, autor: string, tienda: string, ahora: string) {
  const venta = await env.DB.prepare(
    'select id, total, dolarones, anticipo, anticipo_devuelto, cancelada, devuelto, devuelto_cupon, dolarones_devueltos, revision, forma_pago, efectivo, cambio from ventas where id = ?',
  )
    .bind(id)
    .first<{
      id: string; total: number; dolarones: number; anticipo: number; anticipo_devuelto: number; cancelada: number;
      devuelto: number; devuelto_cupon: number; dolarones_devueltos: number; revision: number;
      forma_pago: string; efectivo: number; cambio: number;
    }>();
  const falla = (status: number, cuerpo: Record<string, unknown>) => ({ res: { status, cuerpo } as Resultado });
  if (!venta) return falla(404, { error: 'La venta no existe.' });
  if (venta.cancelada) return falla(200, { id, cancelada: true, ya_estaba: true });
  // Unica puerta de las cancelaciones completas (cajero, PIN del dueno y aprobacion remota); ver pedidos.ts.
  if (await envioSinSalir(env, id)) return falla(409, { error: ENVIO_SIN_SALIR });
  // Un mixto (#956) con piezas ya devueltas: lo devuelto salio en efectivo y la parte en tarjeta no se movio, asi que cancelar completo
  // ya no sabria cuanto sale del cajon ni cuanto se cancela en la terminal.
  if (venta.forma_pago === 'mixto' && (venta.devuelto > 0 || venta.devuelto_cupon > 0)) {
    return falla(409, { error: 'Este ticket mixto ya tiene piezas devueltas: devuelve lo que queda pieza por pieza.' });
  }
  // El dinero de un cupón se quedó en el cajón (Issue #330): cancelado completo, el corte del mismo turno
  // ya no contaría la venta y faltaría ese dinero. Lo que queda se devuelve pieza por pieza.
  // Con papel usado (#927) una pieza devuelta en cupón puede no mover dinero (`devuelto_cupon` en 0) y aun así ya re-emitió lo que pagó un cupón viejo:
  // cualquier devolución en cupón (o a la cuenta, #1214) impide cancelar completo.
  if (venta.devuelto_cupon > 0 || await env.DB.prepare('select 1 from devoluciones where venta_id = ? and (vale_id is not null or lote_id is not null) limit 1').bind(id).first()) {
    return falla(409, { error: 'Este ticket ya tiene piezas devueltas en cupón: devuelve lo que queda pieza por pieza.' });
  }
  if (await devolucionPendiente(env, id)) return falla(409, { error: HAY_DEVOLUCION });
  // #1134 (regla de Isaac, 20/12/2026): la caja de mayoreo se cambia o se reembolsa completa dentro de 7 días de tienda, en Soledad. Aquí, la única
  // puerta (cajero, PIN y aprobación a distancia): sus piezas regresan a piso como cualquier cancelación, y la caja no revive.
  const rechazoCaja = await rechazoDevolverCaja(env, id, tienda);
  if (rechazoCaja) return falla(409, { error: rechazoCaja });

  const reverso = await sentenciasDeReverso(env, { ventaId: id, clienteId: null, autor, ahora, completa: true });
  if (reverso.impide) return falla(409, { error: reverso.impide });
  // #1214: lo gastado baja primero lo que saldría en dinero (lo pagado ese día) y después el cupón del anticipo.
  const dia = venta.total - venta.dolarones - venta.anticipo - venta.devuelto + venta.anticipo_devuelto;
  const anticipo = venta.anticipo - venta.anticipo_devuelto;
  const delDinero = Math.min(reverso.falta, dia);
  const desglose: Desglose = { valor: dia + anticipo, gastados: reverso.falta, devuelve: dia + anticipo - reverso.falta, dolarones: venta.dolarones - venta.dolarones_devueltos,
    ...(anticipo > 0 ? { cupon: anticipo - (reverso.falta - delDinero) } : {}) };
  return { venta, reverso, desglose, dinero: dia - delDinero, delDinero };
}

/**
 * La cancelacion en si: marca, existencias, Dolarones y vales en un solo batch.
 * `extra` agrega sentencias al mismo batch (el rastro de la aprobacion), asi que
 * se cancela y se registra quien aprobo, o ninguna de las dos. `descuento`: el que vio quien confirma (#1214, revisarDescuento).
 */
export async function cancelarCore(
  env: Env, id: string, motivo: string, canceladaPor: string, cajaPedida: unknown, tienda: string, descuento: unknown = 0,
  extra: (ahora: string) => D1PreparedStatement[] = () => [],
): Promise<Resultado> {
  const ahora = new Date().toISOString();
  const prep = await prepararCancelacion(env, id, canceladaPor, tienda, ahora);
  if ('res' in prep) return prep.res;
  const { venta, reverso, desglose } = prep;
  const sinVer = revisarDescuento(desglose, descuento);
  if (sinVer) return sinVer;

  // Solo lo que sigue en el ticket: las piezas ya canceladas sueltas (Issue #138) ya regresaron.
  const { results: lineas } = await env.DB.prepare(
    `select producto_id, cantidad - cancelada_cantidad as cantidad from venta_lineas
     where venta_id = ? and producto_id is not null and cantidad > cancelada_cantidad`,
  )
    .bind(id)
    .all<{ producto_id: string; cantidad: number }>();

  // #1252 (regla de Isaac, 27/12): el anticipo no sale del cajón, regresa como cupón de tienda (1:1). Su id es el de la venta: uno por cancelación.
  // Aquí `anticipo_devuelto` es 0: devolver piezas de un anticipo sube `devuelto_cupon`, y eso impide cancelar completo (arriba).
  const porCupon = desglose.cupon ?? 0;
  const vale = porCupon > 0 ? nuevoCupon(env, {
    id, origen: 'devolucion', importe: porCupon, ahora: new Date(ahora), ventaOrigen: id, motivo, autor: canceladaPor,
  }) : null;

  // Si dos cancelaciones llegan juntas, el trigger venta_cancelada_una_vez
  // (migracion 011) aborta la segunda completa: nada se devuelve dos veces.
  try {
    await env.DB.batch([
      // Candado de migracion 020: si una pieza se cancelo entre la lectura y aqui, aborta todo.
      env.DB.prepare('update ventas set revision = ? where id = ?').bind(venta.revision + 1, id),
      env.DB.prepare(
        `update ventas set cancelada = 1, cancelada_en = ?, cancelada_por = ?, motivo_cancelacion = ?, cancelada_caja = ?, cancelada_tienda = ?, cancelada_descontado = ?
         where id = ?`,
      ).bind(ahora, canceladaPor, motivo, await cajaDe(env, canceladaPor, cajaPedida, tienda), tienda, desglose.gastados, id),   // el corte de esa caja cuenta la devolucion
      // R3 de #793: la pieza entra a la existencia de la tienda donde se cancela (el dinero ya sale de esa caja), aunque se vendiera en otra.
      ...lineas.flatMap((l) => sentenciasMover(env, tienda, l.producto_id, l.cantidad, ahora, true)),
      ...reverso.sentencias,
      ...(vale ? [vale.sentencia] : []),
      ...extra(ahora),
    ]);
  } catch (error) {
    // El cliente gastó (o recuperó) Dolarones entre la lectura y aquí: no se escribió nada; se enseña el desglose de ahora (#1214).
    if (saldoCambio(error)) {
      const otra = await prepararCancelacion(env, id, canceladaPor, tienda, ahora);
      return 'res' in otra ? otra.res : revisarDescuento(otra.desglose, descuento) ?? SALDO_CAMBIO;
    }
    if (String(error).includes('venta ya cancelada')) return { status: 200, cuerpo: { id, cancelada: true, ya_estaba: true } };
    if (String(error).includes('ticket cambio'))
      return { status: 409, cuerpo: { error: 'Alguien mas cambio este ticket. Vuelve a abrirlo.' } };
    throw error;
  }

  // Lo que se regresa en dinero (solo lo pagado ese día: el anticipo va en el cupón); lo pagado con Dolarones regresa al saldo.
  // Sin lo ya devuelto por piezas canceladas sueltas.
  // Mixto (#956): la parte en efectivo sale del cajon y la de tarjeta se cancela en la terminal. Lo gastado baja primero el efectivo (#1214; igual en corte.ts).
  const enEfectivo = Math.max(0, venta.efectivo - venta.cambio - prep.delDinero);
  const mixto = venta.forma_pago === 'mixto' ? { en_efectivo: enEfectivo, en_tarjeta: prep.dinero - enEfectivo } : {};
  return {
    status: 200,
    cuerpo: {
      id, cancelada: true,
      forma_pago: venta.forma_pago,   // #1161: la caja dice por dónde regresa (terminal, transferencia o cajón)
      devuelto: prep.dinero,
      descontado: desglose.gastados,
      ...(vale ? { cupon: vale.cupon } : {}),
      dolarones: venta.dolarones - venta.dolarones_devueltos,
      ...mixto,
    },
  };
}

/** El saldo cambió y volvió a quedar igual entre dos lecturas (#1214): no se escribió nada, basta repetir. */
export const SALDO_CAMBIO: Resultado = { status: 409, cuerpo: { error: 'El saldo de Dolarones o el vale del cliente cambió en este momento: no se devolvió nada. Vuelve a intentarlo.' } };

/**
 * Los que pueden aprobar con PIN en la caja que salga dinero (dueño y supervisores con PIN): lo que ofrece el 403 de cancelar y de devolver dinero. Los descuentos y
 * cupones siguen usando solo duenos; una pieza defectuosa también (`admite`, #1214).
 */
export async function aprobadoresDeDinero(env: Env, tienda: string, admite: (roles: readonly Rol[]) => boolean = apruebaDinero): Promise<{ correo: string; nombre: string }[]> {
  const { results } = await env.DB.prepare(
    `select correo, nombre, roles, tienda from usuarios where activo = 1 and pin_hash != '' order by nombre`,
  ).all<{ correo: string; nombre: string; roles: string; tienda: string }>();
  // #850: el supervisor de otra tienda no se ofrece (no aprobaria); el dueño, en todas.
  return results.filter((u) => admite(leerRoles(u.roles)) && valeEnTienda({ roles: leerRoles(u.roles), tienda: u.tienda }, tienda))
    .map(({ correo, nombre }) => ({ correo, nombre }));
}

/**
 * Aprobacion con PIN en la caja (#837): el PIN de otra cuenta con rol de dueño o supervisor, con 5 intentos y 15 minutos por aprobador
 * y por caja (verificarPinAprobacion). Quien cobra no se aprueba a si mismo: si ya es dueño o supervisor, ni llega aqui (cancela directo).
 */
export async function aprobadorConPin(env: Env, solicitante: string, aprobador: unknown, pin: unknown, caja: string, tienda: string,
  admite: (roles: readonly Rol[]) => boolean = apruebaDinero): Promise<{ por: string } | { error: string; status: number }> {
  const por = String(aprobador).trim().toLowerCase();
  // Los fallos se cuentan aparte de los del acceso a la caja (verificarPinAprobacion, migración 082): equivocarse aquí no bloquea al supervisor.
  const verificado = await verificarPinAprobacion(env, por, String(pin ?? ''), caja, admite, tienda);
  if ('error' in verificado) return verificado;
  if (por === solicitante) return { error: 'No puedes aprobar tu propia devolución: pide a otra persona.', status: 403 };
  return { por };
}

/**
 * Los cupones pedidos a gerencia (#1241) valen solo el día de la tienda en que se pidieron: los de días anteriores que nadie resolvió se cierran aquí,
 * y su ticket deja de estar frenado. Lo llaman las listas (caja y gerencia) y quien vuelve a pedir uno; usa el índice (estado, creado_en).
 */
export const CUPON_VENCIDO = 'Pasó el día y gerencia no respondió: vuelve a pedirlo.';
export const vencerCupones = (env: Env) => env.DB.prepare(
  `update solicitudes set estado = 'rechazada', resuelto_en = ?, resuelto_por = 'vencida', datos = json_set(datos, '$.rechazo', ?)
   where estado = 'pendiente' and creado_en < ? and (tipo = 'cupon' or (tipo = 'devolucion' and json_extract(datos, '$.en_cupon') = 1))`,
).bind(new Date().toISOString(), CUPON_VENCIDO, delDia(hoyTienda())[0]).run();

/**
 * Aprueba la solicitud DENTRO del lote que emite el cupón (#1241): si ya no está pendiente, `estado` queda en null, viola el NOT NULL y el lote entero
 * revierte. Así nunca hay un cupón sin su aprobación ni una aprobada sin su cupón. `yaResuelta` reconoce ese error.
 */
export const aprobarEnLote = (env: Env, id: string, por: string, ahora: string) => env.DB.prepare(
  `update solicitudes set estado = case when estado = 'pendiente' then 'aprobada' else null end, resuelto_en = ?, resuelto_por = ? where id = ?`,
).bind(ahora, por, id);
export const yaResuelta = (error: unknown) => String(error).includes('solicitudes.estado');
export const rechazarSolicitud = async (env: Env, id: string, por: string, rechazo: string | null): Promise<boolean> => (await env.DB.prepare(
  `update solicitudes set estado = 'rechazada', resuelto_en = ?, resuelto_por = ?, datos = json_set(datos, '$.rechazo', ?) where id = ? and estado = 'pendiente'`,
).bind(new Date().toISOString(), por, rechazo, id).run()).meta.changes > 0;

/** Una fila de aprobacion del dueno; tipo 'devolucion' es la de devolver dinero de una pieza (devoluciones.ts, #837) o, con `en_cupon`, piezas en cupón fuera de plazo (#1241). */
export const insertarSolicitud = (
  env: Env, id: string, correo: string, nombre: string, motivo: string, datos: object, ahora: string,
  resuelta: string | null, tipo: 'cancelacion' | 'devolucion' | 'cupon' = 'cancelacion',
) =>
  env.DB.prepare(
    `insert into solicitudes (id, tipo, correo, nombre, justificacion, datos, estado, creado_en, resuelto_en, resuelto_por)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, tipo, correo, nombre, motivo, JSON.stringify(datos), resuelta ? 'aprobada' : 'pendiente', ahora,
    resuelta ? ahora : null, resuelta);

/**
 * Cancela una venta ya cobrada: devolucion o error de la cajera.
 * La venta no se borra, se marca: el corte del dia tiene que seguir explicando
 * todo lo que paso, incluido lo que se deshizo. Las piezas vuelven al inventario.
 */
export async function cancelarVenta(id: string, request: Request, env: Env, correo: string, tienda: string, ctx?: ExecutionContext): Promise<Response> {
  if (!UUID.test(id)) {
    return json({ error: 'Identificador de venta invalido.' }, 400);
  }
  // Con dinero real de por medio, una cancelacion sin motivo no se distingue
  // de una para quedarse el efectivo de una venta que si se cobro. El motivo
  // y quien la hizo (Cloudflare Access, igual que capturado_por en las fotos)
  // son lo minimo para poder auditar despues.
  const cuerpo = (await request.json().catch(() => ({}))) as {
    motivo?: unknown; caja?: unknown; aprobador?: unknown; pin?: unknown; solicitar?: unknown; descuento?: unknown;
  };
  const motivo = String(cuerpo.motivo ?? '').trim().slice(0, 200);
  if (!motivo) {
    return json({ error: 'Escribe el motivo de la cancelacion.' }, 400);
  }

  const venta = await env.DB.prepare('select creado_en, anticipo, total from ventas where id = ?')
    .bind(id)
    .first<{ creado_en: string; anticipo: number; total: number }>();
  if (!venta) return json({ error: 'La venta no existe.' }, 404);
  // Antes de pedir aprobacion: no tiene caso mandar al dueno una solicitud que cancelarCore rechazaria. Aquí se sabe también si hay Dolarones ya gastados (#1214).
  const prep = await prepararCancelacion(env, id, correo, tienda, new Date().toISOString());
  if ('res' in prep) return responder(prep.res);

  // Una terminal de sucursal debe decir su caja: de ella sale la tienda donde entra la pieza si el dueño aprueba a distancia.
  if (tienda !== TIENDA_CENTRAL && !nombreCaja(cuerpo.caja)) return json({ error: 'Elige arriba qué caja es esta computadora.' }, 400);
  const usuario = await leerUsuario(env, correo);
  // Una hora ilegible o del futuro no abre la ventana: cae en pedir aprobacion.
  const edad = Date.now() - Date.parse(venta.creado_en);
  // #1252: con anticipo no hay ventana del cajero: sale un cupón (al portador) por dinero que entró otro día; «solo el supervisor puede hacer una excepción».
  const enVentana = venta.anticipo <= 0 && edad > -VENTANA_CANCELACION_MS && edad <= VENTANA_CANCELACION_MS;
  // #1214: descontar Dolarones ya gastados lo aprueba el supervisor o gerencia, también dentro de la ventana del cajero.
  if ((usuario && apruebaDinero(usuario.roles)) || (enVentana && prep.desglose.gastados === 0)) {
    return responder(await cancelarCore(env, id, motivo, correo, cuerpo.caja, tienda, cuerpo.descuento));
  }
  const pideAprobacion = cuerpo.aprobador || cuerpo.solicitar === true;
  const sinVer = revisarDescuento(prep.desglose, pideAprobacion ? cuerpo.descuento : prep.desglose.gastados);
  if (sinVer) return responder(sinVer);   // antes del PIN: no gasta un intento del aprobador

  const nombre = usuario?.nombre ?? '';
  // La caja y la tienda se validan AQUÍ (una caja de otra tienda es 400) y es lo que se guarda: al aprobarse a distancia la pieza entra a esa tienda,
  // no a la que diga un texto sin revisar. Las solicitudes anteriores a #837 solo traen la caja: su tienda sale de ella.
  const caja = await cajaDe(env, correo, cuerpo.caja, tienda);
  const descontado = prep.desglose.gastados;
  const datos = { venta_id: id, caja, tienda, ...(descontado ? { descontado, resumen: `Se devuelven ${pesos(prep.desglose.devuelve)}: el ticket vale ${pesos(prep.desglose.valor)} menos ${pesos(descontado)} de Dolarones ya gastados` } : {}) };

  // Aprobada en la caja con el PIN del dueno: se cancela y se deja el rastro en el mismo batch.
  if (cuerpo.aprobador) {
    const aprobo = await aprobadorConPin(env, correo, cuerpo.aprobador, cuerpo.pin, caja, tienda);
    if ('error' in aprobo) return json({ error: aprobo.error }, aprobo.status);
    return responder(await cancelarCore(env, id, motivo, correo, cuerpo.caja, tienda, cuerpo.descuento, (ahora) => [
      insertarSolicitud(env, crypto.randomUUID(), correo, nombre, motivo, { ...datos, via: 'pin' }, ahora, aprobo.por),
    ]));
  }

  // Aprobacion a distancia: queda pendiente para /cuentas.
  if (cuerpo.solicitar === true) {
    const pendiente = await env.DB.prepare(
      `select id from solicitudes where tipo = 'cancelacion' and estado = 'pendiente'
       and json_extract(datos, '$.venta_id') = ?`,
    ).bind(id).first<{ id: string }>();
    if (pendiente) return json({ pendiente: true, solicitud_id: pendiente.id }, 202);
    const solicitudId = crypto.randomUUID();
    await insertarSolicitud(env, solicitudId, correo, nombre, motivo, { ...datos, via: 'remoto' },
      new Date().toISOString(), null).run();
    avisarDueno(env, ctx, request, `Cancelación por aprobar: $${(venta.total / 100).toFixed(2)}`,
      `${nombre || correo} pide cancelar una venta de $${(venta.total / 100).toFixed(2)} del ${hora(venta.creado_en)}.\nMotivo: ${motivo}${descontado ? `\n${datos.resumen}` : ''}`
      + `\nTienda: ${TIENDAS[esTienda(tienda) ? tienda : tiendaDeCaja(caja)].nombre} · ${caja || 'sin caja'}`);   // #1161: de qué tienda y caja (DIN-09)
    return json({ pendiente: true, solicitud_id: solicitudId }, 202);
  }

  return json({
    requiere_aprobacion: true,
    ...(descontado ? { desglose: prep.desglose } : {}),
    error: descontado ? 'Los Dolarones ganados con esta compra ya se usaron: descontarlos necesita aprobación del supervisor o de gerencia.'
      : venta.anticipo > 0 ? 'Esta venta usó anticipo: cancelarla necesita aprobación del supervisor o de gerencia.'
      : `Pasaron más de ${VENTANA_CANCELACION_MS / 60_000} minutos: necesita aprobación del supervisor o de gerencia.`,
    duenos: await aprobadoresDeDinero(env, tienda),   // dueño y supervisores de esta tienda con PIN; la solicitud a distancia sigue yendo a gerencia
  }, 403);
}

/** Lo que se pidió a distancia ya no es lo que corresponde devolver (#1214): se rechaza y la caja lo vuelve a pedir con el desglose de ahora. */
export const OTRO_SALDO: Resultado = { status: 409, cuerpo: { error: 'El saldo de Dolarones del cliente cambió desde que se pidió: vuelve a pedirla.' } };

/** El dueno aprueba o rechaza una cancelacion pendiente (la llama resolverSolicitud). */
export async function resolverCancelacion(env: Env, id: string, aprobar: boolean, dueno: string): Promise<Response> {
  const solicitud = await env.DB.prepare('select correo, justificacion, datos, creado_en from solicitudes where id = ?')
    .bind(id)
    .first<{ correo: string; justificacion: string; datos: string; creado_en: string }>();
  if (!solicitud) return json({ error: 'La solicitud no existe.' }, 404);
  const marcar = (estado: string, ahora = new Date().toISOString()) => env.DB.prepare(
    `update solicitudes set estado = ?, resuelto_en = ?, resuelto_por = ? where id = ? and estado = 'pendiente'`,
  ).bind(estado, ahora, dueno, id);

  const yaResuelta = () => json({ error: 'Otra persona ya la resolvió.' }, 409);
  if (!aprobar) {
    if (!(await marcar('rechazada').run()).meta.changes) return yaResuelta();
    return json({ id, estado: 'rechazada' });
  }
  // Se reclama antes de cancelar: si otro dueño la rechaza al mismo tiempo, solo
  // gana uno. Si la cancelacion falla con 4xx queda rechazada con la razon; una excepcion la regresa a pendiente.
  // ponytail: entre reclamar y cancelar no hay transaccion; si el Worker muere en
  // ese hueco queda aprobada sin cancelar y se ve en /cuentas como aprobada.
  if (!(await marcar('aprobada').run()).meta.changes) return yaResuelta();
  // Misma regla que resolverDevolucion (#837, #1161): un 4xx es definitivo, queda RECHAZADA con la razon (no vuelve a pendiente para siempre)
  // y la caja la ve rechazada.
  const rechazar = async (r: Resultado): Promise<Response> => {
    await env.DB.prepare(
      `update solicitudes set estado = 'rechazada', datos = json_set(datos, '$.rechazo', ?) where id = ? and estado = 'aprobada' and resuelto_por = ?`,
    ).bind(String(r.cuerpo.error ?? 'No se pudo cancelar.'), id, dueno).run();
    return responder(r);
  };
  try {
    const datos = JSON.parse(solicitud.datos) as { venta_id: string; caja?: string; tienda?: string; descontado?: number };
    // Solo vale el mismo dia de la tienda y mientras no se haya cerrado un corte de esa caja (#1161, como resolverDevolucion): aprobada despues,
    // el siguiente corte esperaria de menos aunque nadie entrego el dinero.
    if (solicitud.creado_en < delDia(hoyTienda())[0]) return await rechazar({ status: 409, cuerpo: { error: 'Pasó el día de la tienda: vuelve a pedirla.' } });
    if (datos.caja && await env.DB.prepare('select 1 as x from cortes where caja = ? and hasta > ? limit 1').bind(datos.caja, solicitud.creado_en).first())
      return await rechazar({ status: 409, cuerpo: { error: 'Pasó el corte: vuelve a pedirla.' } });
    // La pieza entra a la tienda de la terminal que pidió la cancelación: su caja lo dice (los nombres de caja son únicos entre tiendas); las solicitudes anteriores a #795 son de Soledad.
    const r = await cancelarCore(env, datos.venta_id, solicitud.justificacion, solicitud.correo, datos.caja, datos.tienda ?? tiendaDeCaja(datos.caja), datos.descontado);
    if (r.cuerpo.confirmar_descuento) return await rechazar(OTRO_SALDO);
    if (r.status !== 200) return await rechazar(r);
    // El cupón del anticipo es al portador: no viaja a la pantalla de gerencia; se imprime en la caja desde el ticket.
    return json({ ...r.cuerpo, cupon: undefined, id: datos.venta_id, solicitud_id: id, estado: 'aprobada' });
  } catch (error) {
    await env.DB.prepare(
      `update solicitudes set estado = 'pendiente', resuelto_en = null, resuelto_por = null
       where id = ? and estado = 'aprobada' and resuelto_por = ?`,
    ).bind(id, dueno).run();
    throw error;
  }
}

/** Para /avisos y /cuentas: las cancelaciones y devoluciones de dinero esperando al dueno, con lo que hace falta para decidir. */
export async function listarCancelaciones(env: Env): Promise<Response> {
  await vencerCupones(env);
  // #1161 (DIN-09): de qué tienda y caja saldría el dinero y cuánto: la devolución, lo que dice la solicitud; la cancelación, lo que queda por devolver.
  const { results } = await env.DB.prepare(
    `select s.id, s.tipo, s.correo, s.nombre, s.justificacion as motivo, s.creado_en,
       json_extract(s.datos, '$.resumen') as resumen, json_extract(s.datos, '$.venta_id') as venta_id, v.total, v.creado_en as venta_creado_en,
       json_extract(s.datos, '$.caja') as caja, json_extract(s.datos, '$.tienda') as tienda, json_extract(s.datos, '$.en_cupon') as en_cupon,
       json_extract(s.datos, '$.a_cuenta') as a_cuenta, json_extract(s.datos, '$.razon') as razon,
       case when s.tipo = 'devolucion' then json_extract(s.datos, '$.dinero') else max(0, v.total - v.dolarones - v.anticipo - v.devuelto + v.anticipo_devuelto - coalesce(json_extract(s.datos, '$.descontado'), 0)) end as por_devolver
     from solicitudes s left join ventas v on v.id = json_extract(s.datos, '$.venta_id')
     where s.tipo in ('cancelacion', 'devolucion') and s.estado = 'pendiente' order by s.creado_en`,
  ).all<{ caja: string | null; tienda: string | null }>();
  // Las anteriores a #837 solo traen la caja: su tienda sale de ella (como al resolverlas).
  return json(results.map((f) => {
    const tienda = esTienda(f.tienda) ? f.tienda : tiendaDeCaja(f.caja);
    return { ...f, tienda, tienda_nombre: TIENDAS[tienda].nombre };
  }));
}

/** Para que la caja sepa como va su solicitud: solo la pide quien la hizo, o el dueno. */
export async function estadoSolicitud(env: Env, id: string, correo: string): Promise<Response> {
  const fila = await env.DB.prepare('select tipo, estado, correo, datos, creado_en, resuelto_en from solicitudes where id = ?')
    .bind(id)
    .first<{ tipo: string; estado: string; correo: string; datos: string; creado_en: string; resuelto_en: string | null }>();
  const usuario = fila && fila.correo !== correo ? await leerUsuario(env, correo) : null;
  if (!fila || (fila.correo !== correo && !usuario?.roles.includes('dueno'))) {
    return json({ error: 'La solicitud no existe.' }, 404);
  }
  // Un descuento pendiente o aprobado de mas de 30 minutos ya es `vencida`; trae cuando vence (#845).
  if (fila.tipo === 'descuento') return json({ ...estadoVigente(fila), venta_id: null });
  const datos = JSON.parse(fila.datos) as { venta_id?: string; rechazo?: string };
  return json({ estado: fila.estado, venta_id: datos.venta_id ?? null, rechazo: datos.rechazo ?? null });
}
