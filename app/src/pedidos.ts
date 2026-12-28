/**
 * Pedidos por WhatsApp, fase 1 (Issue #269). Apartar = recibir el anticipo y
 * bajar la existencia en D1 (el maestro de stock). Si el apartado vence o se
 * cancela, las piezas vuelven a la venta y el anticipo queda como saldo a favor
 * un mes. La venta que cierra el pedido pasa por registrarVenta (worker.ts), que
 * gasta el saldo con `sentenciasDePedido`; el corte (corte.ts) cuenta el
 * anticipo en la caja donde entro y las ventas restan lo que pagaron con el.
 */

import { cajaDe } from './corte.ts';
import { TIENDA_CENTRAL, TIENDAS, esTienda, esRevendedora, leerRoles, tiendaDeCaja, cajasDe, type Tienda, type Usuario } from './cuentas.ts';
import { sentenciasMover, esExistenciaInsuficiente, enTiendaSql } from './existencias.ts';
import { avisarTiendas, nombreTienda } from './avisos-pedidos.ts';
import { sumarMeses } from './dolarones.ts';
import { conciliarSeguro, iguales } from './mercadolibre.ts';
import { VENDIBLE } from './catalogo.ts';
import { OFICIAL_PRIMERO } from './foto-oficial.ts';
import { sentenciasVale } from './vales.ts';
import { envioDe, anticipoMinimoDe, ANTICIPO, viernesDeEnvio, claveRastreoDe } from '../public/venta.js';
import { leerTransferencia, sentenciaTransferencia, respuestaClaveUsada, esChoqueDeClave, excedenteDe } from './transferencias.ts';
import { hayReportePendiente, reportesDe, reportesPendientes, rechazarPago } from './pagos-reportados.ts';
import { avisarChat, textoPagoConfirmado, plantillaPagoConfirmado, avisosSinEnviar } from './whatsapp-cliente.ts';
import { gananciasDe, mesesDe, inicioMesTienda, codigoDeRespuesta } from '../public/vender.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORMAS_PAGO = new Set(['efectivo', 'tarjeta', 'transferencia']);
export const DIAS_APARTADO = 7;
/** Días de apartado para recoger por tienda (cuando /cm no ha guardado un valor propio). */
export const DIAS_APARTADO_TIENDA: Partial<Record<Tienda, number>> = { salk: 15 };
export const claveDiasApartado = (tienda: Tienda) => `apartado_dias_${tienda}`;
export const diasApartadoBase = (tienda: Tienda) => DIAS_APARTADO_TIENDA[tienda] ?? DIAS_APARTADO;
/** Días vigentes para un apartado para recoger en `tienda`; envío y otros modos siguen con `DIAS_APARTADO`. */
export async function diasApartadoDe(env: Env, tienda: string | null | undefined, entrega: string): Promise<number> {
  if (entrega !== 'tienda' || !tienda || !esTienda(tienda)) return DIAS_APARTADO;
  const fila = await env.DB.prepare('select valor from config where clave = ?')
    .bind(claveDiasApartado(tienda)).first<{ valor: string }>();
  const n = Number(fila?.valor);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? n : diasApartadoBase(tienda);
}
/**
 * #1010: el plazo en días termina en el ÚLTIMO milisegundo del día de tienda (UTC-6 fijo) `dias` días después del día de `momento`.
 * No es la medianoche siguiente: `vence_en <= ahora` del cron sigue falso todo ese día (hasta su último ms), y la fecha que ven la caja y el cliente (zona
 * de la tienda) sigue siendo la del día 7 en vez de saltar al 8.
 */
const finDelDia = (momento: Date, dias: number) => {
  const local = new Date(momento.getTime() - 6 * 3_600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + dias + 1) + 6 * 3_600_000 - 1);
};
// Revendedora externa (#575): aparta sin anticipo. El plazo corto lo cierra el cron de siempre (vence_en).
export const HORAS_REVENDEDORA = 48;
// Socio del portal (#668): aparta en linea sin anticipo y paga por transferencia; sin pago, 24 h y la pieza vuelve. Al registrar su abono se extiende a 7 dias.
export const HORAS_PORTAL = 24;
// Apartados sin pago a la vez por socio: frena que una cuenta deje media tienda trabada 24 h.
export const APARTADOS_PORTAL = 3;
// ponytail: el tope se lee justo antes del batch; dos apartados a la vez pueden pasarse por una pieza.
// Mejora: contar dentro del insert del pedido si algun dia importa.
const PIEZAS_REVENDEDORA = 10;
// Pago con tarjeta en línea (#1118): el invitado paga en Mercado Pago; sin pago en 30 minutos las piezas vuelven (las libera el cron).
export const VENDEDORA_EN_LINEA = 'en-linea';
export const MINUTOS_EN_LINEA = 30;
/**
 * Una compra en línea la toca el personal (cobrarla en caja, abonar, cambiar piezas, cancelarla) solo con su pago ya aplicado: antes, el
 * cliente pagaría dos veces o su pago quedaría sin reembolso. Avisos (separar) y los caminos del sistema no pasan por aquí. Condición SQL
 * sobre el renglón de `pedidos` (sin alias), para la guarda dentro del batch de cada acción.
 */
const PAGO_EN_LINEA_APLICADO = `(pedidos.vendedora <> '${VENDEDORA_EN_LINEA}'
  or exists (select 1 from pagos_en_linea g where g.pedido_id = pedidos.id and g.estado = 'aplicado'))`;
/** El 409 de esa regla para quien llama, leído antes del batch; null si el pedido no es en línea o su pago ya se aplicó. */
async function sinPagoAplicado(env: Env, pedido: { id: string; vendedora: string }): Promise<string | null> {
  if (pedido.vendedora !== VENDEDORA_EN_LINEA) return null;
  const g = await env.DB.prepare('select estado from pagos_en_linea where pedido_id = ?').bind(pedido.id).first<{ estado: string }>();
  return g?.estado === 'aplicado' ? null : g?.estado === 'por_confirmar'
    ? 'Este pedido se pagó en línea y aún no se confirma. Separa sus piezas en Avisos.' : 'Este pedido en línea aún no está pagado.';
}
type Modo = 'caja' | 'revendedora' | 'portal' | 'en-linea';
const LIMITE_LISTA = 200;
const ENVIO_ID = '00000000-0000-4000-8000-000000000099';
/** La tienda que despacha los envíos (R7 de #793). Hoy solo Soledad envía; una constante para abrirlo después por tienda. */
export const TIENDA_ENVIO = 'soledad';   // literal: cuentas.ts y este módulo se importan en cadena y TIENDA_CENTRAL aún no existe al cargar

/**
 * #1252: un ticket que usó anticipo se cancela o devuelve (el anticipo regresa como cupón), menos el que cierra un envío que todavía no sale:
 * el pedido seguiría en la lista de «por enviar».
 */
export const ENVIO_SIN_SALIR = 'Este envío todavía no sale (no tiene guía): avisa a gerencia antes de cancelarlo o devolverlo.';
export const envioSinSalir = async (env: Env, ventaId: string) =>
  !!await env.DB.prepare(`select 1 from pedidos p join ventas v on v.id = p.venta_id
    where p.venta_id = ? and p.entrega = 'envio' and p.guia = '' and v.anticipo > 0`).bind(ventaId).first();

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/* ---------- lectura ---------- */

const COLUMNAS = `id, folio, cliente, telefono, entrega, envio, vendedora, estado, vence_en, anticipo, forma_pago,
  saldo, saldo_vence_en, guia, venta_id, creado_en, actualizado_en, revision, liquidado_en, caja, recoge_en,
  (select u.nombre from usuarios u where u.correo = pedidos.vendedora) as vendedora_nombre`;

interface FilaPedido {
  id: string; folio: number; estado: string; entrega: string; envio: number; saldo: number;
  vendedora: string; cliente: string; telefono: string; creado_en: string;
  anticipo: number; vence_en: string; saldo_vence_en: string; revision: number; liquidado_en: string | null; caja: string; forma_pago: string; guia: string;
  recoge_en: string; actualizado_en: string;
  [campo: string]: unknown;
}
interface LineaPedido {
  pedido_id: string; producto_id: string; codigo: string; nombre: string; precio: number; cantidad: number;
  tienda: string; separada_en: string | null; enviada_en: string | null; enviada_desde: string | null; llego_en: string | null; recorte: number | null;
}

/**
 * El paquete conserva el precio pactado; recoger mantiene el precio de catálogo de #269, salvo lo pagado en línea (#1118, R19: se entrega al precio pagado).
 * `conFoto` (#1001, «Mis ventas»): cada línea trae además la ruta de su foto, la misma que arma /api/vender (imagen oficial, recorte aprobado o foto original).
 */
async function leerPedidos(env: Env, donde: string, args: unknown[], orden = 'folio desc', limite = LIMITE_LISTA, conFoto = false) {
  const { results } = await env.DB.prepare(
    `select ${COLUMNAS} from pedidos where ${donde} order by ${orden} limit ${limite}`,
  ).bind(...args).all<FilaPedido>();
  if (!results.length) return [];
  const { results: piezas } = await env.DB.prepare(
    `select l.pedido_id, p.id as producto_id, p.codigo, p.nombre,
       case when pe.entrega = 'envio' or pe.vendedora = '${VENDEDORA_EN_LINEA}' then l.precio else p.precio end as precio, l.cantidad,
       l.tienda, l.separada_en, l.enviada_en, l.enviada_desde, l.llego_en,
       (p.recorte_estado = 'listo' and p.recorte_revision = 'ok' and not ${OFICIAL_PRIMERO}) as recorte
     from pedido_lineas l join productos p on p.id = l.producto_id join pedidos pe on pe.id = l.pedido_id
     where l.pedido_id in (select id from pedidos where ${donde}) order by p.nombre`,
  ).bind(...args).all<LineaPedido>();
  return results.map((fila) => {
    // #800: dónde está cada pieza. `lista` = ya está en la tienda donde se recoge (o sale el envío) y no va en camino.
    const lineas = piezas.filter((l) => l.pedido_id === fila.id).map(({ pedido_id, separada_en, enviada_en, enviada_desde, llego_en, recorte, ...resto }) => ({
      ...resto, ...(conFoto ? { foto: recorte ? `/api/recortes/${resto.producto_id}/imagen` : `/api/foto/${resto.producto_id}` } : {}),
      tienda_nombre: nombreTienda(resto.tienda), separada: !!separada_en,
      en_camino: !!enviada_en && !llego_en, desde_nombre: enviada_desde ? nombreTienda(enviada_desde) : null,
      lista: resto.tienda === fila.recoge_en && (!enviada_en || !!llego_en),
    }));
    const subtotal = lineas.reduce((suma, l) => suma + l.precio * l.cantidad, 0);
    return { ...fila, subtotal, lineas, recoge_en_nombre: nombreTienda(fila.recoge_en), lista_para_entregar: lineas.every((l) => l.lista),
      faltante: fila.estado === 'apartado' ? Math.max(0, subtotal + Number(fila.envio) - Number(fila.saldo)) : 0,
      viernes_envio: fila.liquidado_en ? viernesDeEnvio(String(fila.liquidado_en)) : null };
  });
}

/** #1291: varios pedidos con su total y su faltante, para «Pagos» de /avisos. Un solo parámetro: D1 topa los enlazados en 100. */
export const pedidosPorId = (env: Env, ids: string[]) =>
  leerPedidos(env, 'id in (select value from json_each(?))', [JSON.stringify(ids)], 'folio', ids.length);

export const pedidoPor = async (env: Env, donde: string, valor: unknown) => (await leerPedidos(env, donde, [valor], 'folio', 1))[0] ?? null;

/* ---------- stock ---------- */

/**
 * Devuelve a la venta las piezas del pedido, SOLO si sigue apartado. Va siempre
 * antes de la sentencia que cambia su estado, en el mismo batch: la condicion se
 * evalua en SQL, asi que dos cancelaciones (o el cron y una venta) juntas
 * regresan la existencia una sola vez.
 * #800: cada renglon regresa a SU tienda (`pedido_lineas.tienda`): Soledad = productos.stock; una sucursal = existencia_tienda, creando la
 * fila si esa tienda nunca tuvo la pieza. Son dos sentencias (las dos leen el mismo estado: ninguna cambia el del pedido), asi que quien
 * llama las reparte en su batch y su sentencia de estado va despues.
 */
export const devolverApartado = (env: Env, pedidoId: string, ahora: string, condicion = '', ...extra: unknown[]): D1PreparedStatement[] => {
  const apartado = `exists (select 1 from pedidos where id = ?1 and estado = 'apartado' ${condicion})`;
  return [
    env.DB.prepare(
      `update productos set stock = stock + (select cantidad from pedido_lineas where pedido_id = ?1 and producto_id = productos.id and tienda = '${TIENDA_CENTRAL}'),
                            actualizado_en = ?2
       where id in (select producto_id from pedido_lineas where pedido_id = ?1 and tienda = '${TIENDA_CENTRAL}')
         and ${apartado}`,
    ).bind(pedidoId, ahora, ...extra),
    env.DB.prepare(
      `insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en)
       select l.producto_id, l.tienda, l.cantidad, ?2 from pedido_lineas l where l.pedido_id = ?1 and l.tienda <> '${TIENDA_CENTRAL}' and ${apartado}
       on conflict (producto_id, tienda) do update set unidades = unidades + excluded.unidades, actualizado_en = excluded.actualizado_en`,
    ).bind(pedidoId, ahora, ...extra),
  ];
};

async function productosDe(env: Env, pedidoId: string): Promise<string[]> {
  const { results } = await env.DB.prepare('select producto_id from pedido_lineas where pedido_id = ?')
    .bind(pedidoId).all<{ producto_id: string }>();
  return results.map((f) => f.producto_id);
}

/** Una pieza que ya esta en algun pedido no se puede borrar de productos (FK): worker.ts responde 409 en vez de 500. */
export async function enPedido(env: Env, productoId: string): Promise<boolean> {
  return (await env.DB.prepare('select 1 as x from pedido_lineas where producto_id = ? limit 1').bind(productoId).first()) !== null;
}

/* ---------- venta con saldo ---------- */

/**
 * El saldo de un pedido pagando parte de una venta, para el batch de registrarVenta
 * (debe ir despues del insert de la venta, por la FK, y antes de descontar su
 * stock). Si el pedido sigue apartado sus piezas regresan a la venta y pasa a
 * `vendido`; lo que la venta no se lleve queda disponible. El CHECK saldo >= 0
 * aborta el batch si otra venta gasto el saldo (o ya vencio) entre la lectura y aqui.
 */
export async function sentenciasDePedido(env: Env, p: {
  pedidoId: string; ventaId: string; anticipo: number; ahora: string; tienda: string;
  total: number; porPagar: number; lineas: { producto_id: string; cantidad: number; precio: number }[];
}): Promise<{ ok: true; sentencias: D1PreparedStatement[]; acreditada: string } | { ok: false; error: string; status: number }> {
  const pedido = await env.DB.prepare('select saldo, saldo_vence_en, estado, entrega, revision, liquidado_en, recoge_en, id, vendedora from pedidos where id = ?')
    .bind(p.pedidoId).first<{ id: string; vendedora: string; saldo: number; saldo_vence_en: string; estado: string; entrega: string; revision: number; liquidado_en: string | null; recoge_en: string }>();
  if (!pedido) return { ok: false, status: 409, error: 'El pedido no existe.' };
  const enLinea = await sinPagoAplicado(env, pedido);   // #1118; también va en el update de abajo
  if (enLinea) return { ok: false, status: 409, error: enLinea };
  // #800: un apartado se cobra en una caja de la tienda donde se recoge y solo cuando todas sus piezas ya están ahí. (El saldo a favor de un
  // pedido cancelado o vencido no tiene piezas que entregar: se gasta en cualquier tienda.) Una pieza que se mande justo ahora cambia
  // `revision` y el update de abajo aborta el ticket.
  if (pedido.estado === 'apartado') {
    if (pedido.recoge_en !== p.tienda)
      return { ok: false, status: 409, error: `Este pedido se recoge en ${nombreTienda(pedido.recoge_en)}. Cóbralo en una caja de esa tienda.` };
    const { results: faltan } = await env.DB.prepare(
      `select pr.codigo, pr.nombre, l.tienda, l.enviada_desde, l.enviada_en, l.llego_en from pedido_lineas l join productos pr on pr.id = l.producto_id
       where l.pedido_id = ? and (l.tienda <> ? or (l.enviada_en is not null and l.llego_en is null)) order by pr.nombre`,
    ).bind(p.pedidoId, pedido.recoge_en).all<{ codigo: string; nombre: string; tienda: string; enviada_desde: string | null; enviada_en: string | null; llego_en: string | null }>();
    if (faltan.length) {
      const f = faltan[0];
      const donde = f.enviada_en ? `viene de ${nombreTienda(f.enviada_desde ?? '')} y falta marcar «Ya llegó» en Avisos` : `está en ${nombreTienda(f.tienda)}`;
      return { ok: false, status: 409, error: `Todavía falta ${f.nombre} (${f.codigo}): ${donde}.${faltan.length > 1 ? ` Y ${faltan.length - 1} más.` : ''}` };
    }
  }
  const envioApartado = pedido.estado === 'apartado' && pedido.entrega === 'envio';
  if (envioApartado) {
    // Los paquetes nuevos se liquidan con abonos. Los ya pagados de #269 todavía cierran en caja.
    const completo = await pedidoPor(env, 'id = ?', p.pedidoId);
    const esperadas = [...completo!.lineas, ...(Number(completo!.envio) > 0
      ? [{ producto_id: ENVIO_ID, cantidad: 1, precio: Number(completo!.envio) }] : [])];
    if (!pedido.liquidado_en || p.anticipo !== pedido.saldo || p.total !== pedido.saldo
      || p.lineas.length !== esperadas.length
      || esperadas.some((l) => !p.lineas.some((v) => v.producto_id === l.producto_id && v.cantidad === l.cantidad && v.precio === l.precio)))
      return { ok: false, status: 409, error: 'Liquida el paquete completo desde Pedidos; no se puede gastar su saldo en otro ticket.' };
  }
  if (pedido.saldo < p.anticipo || (!envioApartado && pedido.saldo_vence_en <= p.ahora))
    return { ok: false, status: 409, error: 'El saldo del pedido cambió o venció. Vuelve a cargarlo.' };
  // #838: un apartado para recoger puede recibir un abono entre que la caja cargó P-n y cobra. Aplicar menos que el saldo vigente
  // (o que lo que se cobra) deja dinero del cliente sin gastar y le cobra de más: se vuelve a cargar. También se comprueba en el UPDATE.
  const recoger = pedido.estado === 'apartado' && pedido.entrega === 'tienda';
  if (recoger && p.anticipo < Math.min(pedido.saldo, p.porPagar))
    return { ok: false, status: 409, error: 'El saldo del pedido cambió. Vuelve a cargarlo.' };
  return {
    ok: true,
    // #1142: el ticket que liquida un apartado se acredita a la tienda que atendió al cliente; el que solo gasta un saldo a favor (pedido cancelado o
    // vencido, que ya no se entrega) es una venta de mostrador de la caja que cobra.
    acreditada: pedido.estado === 'apartado' ? await tiendaAtendio(env, p.pedidoId) ?? p.tienda : p.tienda,
    sentencias: [
      ...devolverApartado(env, p.pedidoId, p.ahora),
      env.DB.prepare(
        `update pedidos set saldo = case when revision = ?5 and (saldo_vence_en > ?1
                              or (estado = 'apartado' and entrega = 'envio' and liquidado_en is not null))
                              and not (estado = 'apartado' and entrega = 'tienda' and ?2 < min(saldo, ?6))
                              and ${PAGO_EN_LINEA_APLICADO}
                              then saldo - ?2 else -1 end,
                            estado = case when estado = 'apartado' then 'vendido' else estado end,
                            venta_id = case when estado = 'apartado' then ?3 else venta_id end,
                            actualizado_en = ?1, revision = revision + 1
         where id = ?4`,
      ).bind(p.ahora, p.anticipo, p.ventaId, p.pedidoId, pedido.revision, p.porPagar),
    ],
  };
}

/**
 * #1142: la tienda que ATENDIÓ al cliente de un pedido, y a la que se acredita su venta (ventas.tienda_acreditada). Mismo criterio de #920 (`deTienda`)
 * pero hacia una sola tienda y sin mirar `recoge_en` salvo al final: (1) la tienda de la caja que lo levantó; (2) sin caja, la tienda de la cuenta de
 * personal que lo levantó desde /vender (sin tienda = Soledad, como `tiendaDe`); (3) revendedora externa sin tienda, portal y pago en línea: nadie de una
 * tienda atendió, se acredita a la que entrega (`recoge_en`). Todo sale del pedido en el servidor; el navegador no lo propone.
 */
export function tiendaQueAtendio(p: { caja: string; recoge_en: string }, cuenta: { tienda: string; roles: string } | null): string {
  if (p.caja) return tiendaDeCaja(p.caja);
  if (esTienda(cuenta?.tienda)) return cuenta!.tienda;
  if (cuenta && !esRevendedora({ activo: true, roles: leerRoles(cuenta.roles) } as Usuario)) return TIENDA_CENTRAL;
  return esTienda(p.recoge_en) ? p.recoge_en : TIENDA_CENTRAL;
}

/** `tiendaQueAtendio` de un pedido guardado; null si el pedido no existe todavía (el que se crea en el mismo batch que su venta). */
export async function tiendaAtendio(env: Env, pedidoId: string): Promise<string | null> {
  const f = await env.DB.prepare(`select p.caja, p.recoge_en, u.tienda, u.roles from pedidos p left join usuarios u on u.correo = p.vendedora where p.id = ?`)
    .bind(pedidoId).first<{ caja: string; recoge_en: string; tienda: string | null; roles: string | null }>();
  return f ? tiendaQueAtendio(f, f.roles === null ? null : { tienda: f.tienda ?? '', roles: f.roles }) : null;
}

export const saldoDe = async (env: Env, pedidoId: string) =>
  (await env.DB.prepare('select saldo from pedidos where id = ?').bind(pedidoId).first<{ saldo: number }>())?.saldo ?? 0;

/**
 * Al liquidar se emite el ticket en el mismo batch. El stock ya se apartó y el dinero
 * ya entró como anticipo/abonos: ventas.anticipo cubre el total, sin cobrarlos otra vez.
 * También lo usa el pago en línea al aplicarse (en-linea.ts `aplicarSiCompleto`).
 */
export async function ventaDePaquete(env: Env, pedidoId: string, ventaId: string, total: number, ahora: string,
  correo: string, caja: string, formaPago: string): Promise<D1PreparedStatement[]> {
  // #1142: la tienda que atendió al cliente; sin pedido guardado aún, es la caja que lo levanta. En la venta va vacía si es la misma que cobra.
  const acreditada = (await tiendaAtendio(env, pedidoId)) ?? tiendaDeCaja(caja);
  const vale = await sentenciasVale(env, { ventaId, clienteId: null, codigo: '', dolarones: 0,
    total, autor: correo, ahora: new Date(ahora) });
  if (!vale.ok) throw new Error(vale.error);
  return [
    env.DB.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en,
      caja, cajero, anticipo, pedido_id, tienda, tienda_acreditada) values (?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(ventaId, total, formaPago, ahora, ahora, caja, correo, total, pedidoId, tiendaDeCaja(caja), acreditada === tiendaDeCaja(caja) ? '' : acreditada),
    env.DB.prepare(`insert into venta_lineas (venta_id, producto_id, codigo, nombre, precio, cantidad, propietario)
      select ?1, p.id, p.codigo, p.nombre, l.precio, l.cantidad, 'dolaron'
      from pedido_lineas l join productos p on p.id = l.producto_id where l.pedido_id = ?2
      union all select ?1, ?3, 'ENVIO', 'Envío', envio, 1, 'dolaron' from pedidos where id = ?2 and envio > 0`)
      .bind(ventaId, pedidoId, ENVIO_ID),
    env.DB.prepare(`update pedidos set saldo = case when saldo >= ?1 then saldo - ?1 else -1 end,
      estado = 'vendido', venta_id = ?2, liquidado_en = ?3, actualizado_en = ?3 where id = ?4`)
      .bind(total, ventaId, ahora, pedidoId),
    ...vale.sentencias,
  ];
}

/* ---------- API ---------- */

const texto = (valor: unknown, max: number) => String(valor ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Solo digitos; un 52 al inicio sobra. null si no quedan 10. */
export function telefonoDe(valor: unknown): string | null {
  let digitos = String(valor ?? '').replace(/\D/g, '');
  if (digitos.length === 12 && digitos.startsWith('52')) digitos = digitos.slice(2);
  return digitos.length === 10 ? digitos : null;
}

/**
 * `revendedora` (#575) y `portal` (#668): el mismo pedido sin dinero de por medio. Sin anticipo, saldo ni caja, plazo corto
 * (48 h / 24 h), envio sin cobrar el paquete. Lo decide quien llama segun la cuenta, nunca el cuerpo de la peticion: en `portal`
 * `correo` es la constante 'portal' y el dueno es el telefono del socio.
 */
const crearPedido = async (request: Request, env: Env, ctx: ExecutionContext, correo: string, modo: Modo = 'caja', terminal: string | null = null): Promise<Response> =>
  crearPedidoDe((await request.json().catch(() => ({}))) as Record<string, unknown>, env, ctx, correo, modo, terminal);

/**
 * La existencia de cada pieza por tienda (Soledad = productos.stock; sucursales = existencia_tienda): de donde puede salir una unidad
 * apartada. Es una lectura previa; lo que protege es el batch (stock_no_negativo / existencia_tienda_no_negativa aborta si otra venta ganó).
 */
async function existenciasPorTienda(env: Env, ids: string[]): Promise<Map<string, Record<string, number>>> {
  const huecos = ids.map(() => '?').join(',');
  const [soledad, sucursales] = await Promise.all([
    env.DB.prepare(`select id, stock from productos where id in (${huecos})`).bind(...ids).all<{ id: string; stock: number }>(),
    env.DB.prepare(`select producto_id, tienda, unidades from existencia_tienda where producto_id in (${huecos}) and unidades > 0`).bind(...ids)
      .all<{ producto_id: string; tienda: string; unidades: number }>(),
  ]);
  const mapa = new Map<string, Record<string, number>>(soledad.results.map((f) => [f.id, { [TIENDA_CENTRAL]: f.stock }]));
  for (const f of sucursales.results) if (esTienda(f.tienda)) mapa.get(f.producto_id)![f.tienda] = f.unidades;
  return mapa;
}

/**
 * De qué tienda sale una pieza (un renglón sale de UNA sola tienda): la que tenga las unidades completas, prefiriendo la tienda donde
 * se recoge, luego Soledad, luego la que más tenga. null = ninguna tienda sola alcanza.
 */
export function elegirOrigen(unidades: Record<string, number>, necesita: number, recogeEn: string): string | null {
  const alcanzan = (Object.keys(TIENDAS) as string[]).filter((t) => (unidades[t] ?? 0) >= necesita);
  return [recogeEn, TIENDA_CENTRAL].find((t) => alcanzan.includes(t))
    ?? [...alcanzan].sort((a, b) => unidades[b] - unidades[a])[0] ?? null;
}

/**
 * #1161 (PED-08): dónde se recoge si el navegador no lo dijo. La misma regla que `tiendaSugerida` (vender.js) en pantalla: una tienda
 * que tenga completas todas las piezas, prefiriendo la propia (la de la terminal), luego Soledad, luego el orden de TIENDAS. Si ninguna
 * las tiene todas, Soledad, como antes.
 */
export function recogeSugerida(piezas: [Record<string, number>, number][], propia: string | null = null): string {
  const todas = (Object.keys(TIENDAS) as string[]).filter((t) => piezas.length > 0 && piezas.every(([unidades, n]) => (unidades[t] ?? 0) >= n));
  return [propia, TIENDA_CENTRAL, ...todas].find((t) => t && todas.includes(t)) ?? TIENDA_CENTRAL;
}

const CONTABLE = `propietario = 'dolaron' and sin_inventario = 0 and codigo is not null and codigo != ''`;

/**
 * Las sentencias que sacan `n` unidades de `origen` para apartarlas. Soledad: como siempre (el candado de precio y de pieza ajena va en el
 * mismo update; -1 aborta por stock_no_negativo). Sucursal: el mismo candado sobre `productos` sin cambiar su existencia, y la resta en
 * existencia_tienda, que aborta el batch si otra venta ya se llevó la unidad.
 */
function sentenciasApartar(env: Env, origen: string, productoId: string, n: number, precio: number, ahora: string): D1PreparedStatement[] {
  if (origen === TIENDA_CENTRAL) {
    return [env.DB.prepare(`update productos set stock = case when precio = ?4 and ${CONTABLE} then stock - ?1 else -1 end, actualizado_en = ?2 where id = ?3`)
      .bind(n, ahora, productoId, precio)];
  }
  return [
    env.DB.prepare(`update productos set stock = case when precio = ?2 and ${CONTABLE} then stock else -1 end where id = ?1`).bind(productoId, precio),
    ...sentenciasMover(env, origen, productoId, -n, ahora),
  ];
}

async function crearPedidoDe(cuerpo: Record<string, unknown>, env: Env, ctx: ExecutionContext, correo: string, modo: Modo, terminal: string | null): Promise<Response> {
  const sinDinero = modo !== 'caja';
  const id = String(cuerpo.id ?? '');
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  // Reintento tras red caida: el mismo pedido, sin bajar otra vez la existencia.
  const previo = await pedidoPor(env, 'id = ?', id);
  if (previo) {
    const ajeno = modo === 'revendedora' ? previo.vendedora !== correo
      : (modo === 'portal' || modo === 'en-linea') && (previo.vendedora !== correo || previo.telefono !== telefonoDe(cuerpo.telefono));
    return ajeno
      ? json({ error: 'El identificador ya corresponde a otro pedido.' }, 409)
      : json({ pedido: previo, excedente_transferencia: await excedenteDe(env, 'anticipo', id) });
  }

  if (!Array.isArray(cuerpo.lineas) || cuerpo.lineas.length < 1 || cuerpo.lineas.length > 20)
    return json({ error: 'Un pedido lleva de 1 a 20 piezas.' }, 400);
  const cantidades = new Map<string, number>();
  for (const l of cuerpo.lineas as Record<string, unknown>[]) {
    const productoId = String(l?.producto_id ?? '');
    const cantidad = Number(l?.cantidad);
    if (!UUID.test(productoId) || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > 999)
      return json({ error: 'Pieza o cantidad invalida.' }, 400);
    cantidades.set(productoId, (cantidades.get(productoId) ?? 0) + cantidad);
  }
  const cliente = texto(cuerpo.cliente, 81);
  if (!cliente || cliente.length > 80) return json({ error: 'Escribe el nombre del cliente (hasta 80 letras).' }, 400);
  const telefono = telefonoDe(cuerpo.telefono);
  if (!telefono) return json({ error: 'El WhatsApp debe tener 10 digitos.' }, 400);
  const entrega = String(cuerpo.entrega ?? '');
  if (entrega !== 'tienda' && entrega !== 'envio') return json({ error: 'Entrega invalida.' }, 400);
  // forma_pago es NOT NULL con CHECK: sin dinero recibido da igual, 'transferencia' es lo que se cobrara despues.
  const formaPago = sinDinero ? 'transferencia' : String(cuerpo.forma_pago ?? '');
  if (!FORMAS_PAGO.has(formaPago)) return json({ error: 'Forma de pago invalida.' }, 400);
  // #800: la caja es de la tienda de la terminal. Dónde recoge el cliente lo propone el navegador (ausente = Soledad, como las páginas viejas);
  // en un envío es la tienda que envía. El servidor valida la clave: nunca es texto libre.
  const caja = sinDinero ? '' : await cajaDe(env, correo, cuerpo.caja, terminal ?? TIENDA_CENTRAL);
  if (!sinDinero && !caja) return json({ error: 'Falta la caja.' }, 400);
  // #1161 (PED-08): sin `recoge_en` (páginas viejas en caché) ya no es Soledad a ciegas: se decide abajo con la existencia (`recogeSugerida`).
  const pedidaRecoge = cuerpo.recoge_en === undefined || cuerpo.recoge_en === null || cuerpo.recoge_en === '' ? null : cuerpo.recoge_en;
  if (pedidaRecoge !== null && !esTienda(pedidaRecoge)) return json({ error: 'Esa tienda no existe.' }, 400);

  const ids = [...cantidades.keys()];
  const { results: filas } = await env.DB.prepare(
    `select id, codigo, precio, sin_inventario, propietario, estado_fisico from productos where id in (${ids.map(() => '?').join(',')})`,
  ).bind(...ids).all<{ id: string; codigo: string | null; precio: number; sin_inventario: number; propietario: string; estado_fisico: string }>();
  // FEP no acepta anticipos en tienda (decision de Isaac, #269): el anticipo no tiene a donde ir en su caja.
  if (filas.some((p) => p.propietario === 'fep'))
    return json({ error: 'Las piezas de FEP no se pueden apartar: no aceptamos anticipos de FEP en tienda.' }, 400);
  if (filas.length !== ids.length || filas.some((p) => !p.codigo || !(p.precio > 0) || p.sin_inventario !== 0 || p.estado_fisico === 'caducado'))
    return json({ error: 'Solo piezas con etiqueta.' }, 400);

  const subtotal = filas.reduce((suma, p) => suma + p.precio * cantidades.get(p.id)!, 0);
  const envio = entrega === 'envio' ? envioDe(subtotal) : 0;
  const total = subtotal + envio;
  const anticipo = sinDinero ? 0 : Number(cuerpo.anticipo);
  const minimo = sinDinero ? 0 : anticipoMinimoDe(subtotal);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(anticipo) || anticipo < minimo || anticipo > total)
    return json({ error: `El anticipo mínimo es $${minimo / 100} y no pasa del total.` }, 400);
  // Envío: el paquete abre con $100 (o el total de las piezas si cuestan menos); el resto entra como abonos.
  if (!sinDinero && entrega === 'envio' && anticipo !== minimo && anticipo !== ANTICIPO)
    return json({ error: 'El paquete de envío se abre con $100 (o el total de las piezas si cuestan menos); el resto se recibe como abonos.' }, 400);
  // Transferencia (#593): todo anticipo de apartado o envio por transferencia lleva la clave de rastreo del comprobante.
  const transf = !sinDinero && formaPago === 'transferencia' && anticipo > 0 ? leerTransferencia(cuerpo, anticipo) : null;
  if (transf && !transf.ok) return json({ error: transf.error, campo: transf.campo }, 400);
  const usada = transf && await respuestaClaveUsada(env, transf.clave);
  if (usada) return usada;
  if (modo === 'portal') {
    // ponytail: el tope se lee justo antes del batch; dos apartados a la vez pueden pasarse por uno (como el de revendedora).
    // Mejora: contar dentro del insert del pedido si algun dia importa. Solo cuentan los que siguen sin pago.
    const abiertos = (await env.DB.prepare("select count(*) as n from pedidos where vendedora = ? and telefono = ? and estado = 'apartado' and saldo = 0")
      .bind(correo, telefono).first<{ n: number }>())?.n ?? 0;
    if (abiertos >= APARTADOS_PORTAL)
      return json({ error: `Ya tienes ${APARTADOS_PORTAL} apartados sin pago. Paga o cancela alguno para apartar otra pieza.` }, 409);
  }
  if (modo === 'revendedora') {
    // Solo cuentan las que siguen sin pago: una ya pagada y por recoger no bloquea seguir vendiendo.
    const abiertas = (await env.DB.prepare(`select coalesce(sum(l.cantidad), 0) as n from pedidos d
      join pedido_lineas l on l.pedido_id = d.id where d.estado = 'apartado' and d.saldo = 0 and d.vendedora = ?`)
      .bind(correo).first<{ n: number }>())?.n ?? 0;
    if (abiertas + [...cantidades.values()].reduce((suma, n) => suma + n, 0) > PIEZAS_REVENDEDORA)
      return json({ error: `Máximo ${PIEZAS_REVENDEDORA} piezas apartadas sin pago a la vez (ahora tienes ${abiertas}). Espera a que la tienda registre el pago o cancela alguna.` }, 409);
  }

  // #800: cada renglón sale de una sola tienda; si ninguna tiene las unidades completas ya no está disponible.
  const existencias = await existenciasPorTienda(env, ids);
  const recogeEn: string = entrega === 'envio' ? TIENDA_ENVIO
    : pedidaRecoge ?? recogeSugerida(ids.map((productoId) => [existencias.get(productoId) ?? {}, cantidades.get(productoId)!]), terminal);
  const origenes = new Map<string, string>();
  for (const productoId of ids) {
    const origen = elegirOrigen(existencias.get(productoId) ?? {}, cantidades.get(productoId)!, recogeEn);
    if (!origen) return json({ error: 'Alguna pieza ya no está disponible.' }, 409);
    origenes.set(productoId, origen);
  }

  const momento = new Date();
  const ahora = momento.toISOString();
  const dias = await diasApartadoDe(env, recogeEn, entrega);
  const base = new Date(momento.getTime() + (modo === 'portal' ? HORAS_PORTAL * 3_600_000 : modo === 'revendedora' ? HORAS_REVENDEDORA * 3_600_000
    : modo === 'en-linea' ? MINUTOS_EN_LINEA * 60_000 : dias * 86_400_000));
  const vence = modo === 'caja' ? finDelDia(momento, dias) : base;   // saldo_vence_en sigue contando desde `base`
  try {
    await env.DB.batch([
      env.DB.prepare(
        `insert into pedidos (id, folio, cliente, telefono, entrega, envio, vendedora, estado, vence_en, anticipo,
                              forma_pago, caja, saldo, saldo_vence_en, creado_en, actualizado_en, recoge_en)
         values (?, (select coalesce(max(folio), 0) + 1 from pedidos), ?, ?, ?, ?, ?, 'apartado', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, cliente, telefono, entrega, envio, correo, vence.toISOString(), anticipo, formaPago, caja,
        anticipo, sumarMeses(base, 1), ahora, ahora, recogeEn),
      ...(transf ? [sentenciaTransferencia(env, transf, correo, ahora, 'anticipo', { pedido: id })] : []),
      // Nace separada la pieza que sale de la tienda de quien levanta el pedido (la tiene a la mano); las demás esperan su aviso.
      ...ids.map((productoId) => env.DB.prepare(
        'insert into pedido_lineas (pedido_id, producto_id, cantidad, precio, tienda, separada_en, separada_por) values (?, ?, ?, ?, ?, ?, ?)',
      ).bind(id, productoId, cantidades.get(productoId), filas.find((p) => p.id === productoId)!.precio, origenes.get(productoId),
        origenes.get(productoId) === terminal ? ahora : null, origenes.get(productoId) === terminal ? correo : null)),
      // Sin max(0, ...): los triggers stock_no_negativo (006) y existencia_tienda_no_negativa (077) abortan todo el batch si ya no hay.
      ...ids.flatMap((productoId) => sentenciasApartar(env, origenes.get(productoId)!, productoId, cantidades.get(productoId)!,
        filas.find((p) => p.id === productoId)!.precio, ahora)),
      ...(entrega === 'envio' && anticipo === total ? await ventaDePaquete(env, id, id, total, ahora, correo, caja, formaPago) : []),
    ]);
  } catch (error) {
    // Dos envios del mismo pedido a la vez: el segundo choca con la llave y el primero ya quedo.
    const ya = await pedidoPor(env, 'id = ?', id);
    if (ya) return json({ pedido: ya, excedente_transferencia: await excedenteDe(env, 'anticipo', id) });
    if (transf && esChoqueDeClave(error)) return (await respuestaClaveUsada(env, transf.clave)) ?? json({ error: 'Esa clave de rastreo ya se usó.', campo: 'clave' }, 409);
    if (esExistenciaInsuficiente(error)) return json({ error: 'Alguna pieza ya no está disponible.' }, 409);
    throw error;
  }
  // Las piezas apartadas dejan de estar a la venta tambien en Mercado Libre (D1 manda).
  ctx.waitUntil(conciliarSeguro(env, { productoIds: ids }));
  const creado = await pedidoPor(env, 'id = ?', id);
  // R7 de #793: la tienda donde está la pieza recibe el aviso cuando la aparta alguien que no es su propio mostrador.
  // En línea (#1118) no: sin pago puede desaparecer en 30 minutos; avisa el pago aprobado.
  if (modo !== 'en-linea') ctx.waitUntil(avisarTiendas(env, [...origenes.entries()].filter(([, origen]) => origen !== terminal).map(([productoId, origen]) => ({
    tienda: origen, titulo: 'Pieza por separar', ruta: `/avisos?ver=P-${creado!.folio}`,
    cuerpo: `Separa ${cantidades.get(productoId)! > 1 ? `${cantidades.get(productoId)} piezas` : 'una pieza'} del pedido P-${creado!.folio}. Se recoge en ${nombreTienda(recogeEn)}.`,
  }))));
  return json({ pedido: creado, excedente_transferencia: transf?.ok ? transf.excedente : 0 }, 201);
}

/**
 * #920: un pedido ES DE una tienda si se recoge ahí (`recoge_en`), si la levantó una de sus cajas, o, sin caja (revendedora), si la
 * cuenta que lo levantó es de esa tienda (sin tienda = Soledad, como `tiendaDe`). El canal 'portal' no es una cuenta: solo cuenta `recoge_en`.
 * Es la única definición: la usan la lista, la lectura por folio y las acciones. SQL de `pedidos`; las claves son constantes, no texto del navegador.
 */
const deTienda = (tienda: string) => !esTienda(tienda) ? '0'
  : `(pedidos.recoge_en = '${tienda}' or pedidos.caja in (${cajasDe(tienda).map((c) => `'${c}'`).join(', ')})
      or (pedidos.caja = '' and exists (select 1 from usuarios u where u.correo = pedidos.vendedora
        and coalesce(nullif(u.tienda, ''), '${TIENDA_CENTRAL}') = '${tienda}')))`;

/**
 * #1118: lo que Pedidos necesita del pago en línea de cada pedido, como `en_linea` (null si no es de pago en línea): estado, dirección, cómo se
 * validó la entrega, correo y `neto` (lo que «Cancelar y reembolsar» devolvería: pagado − reembolsado); nunca la clave del ticket ni la corta.
 * Una consulta aparte con el mismo filtro que `leerPedidos` (que no lo trae).
 */
async function conEnLinea<T extends { id: unknown }>(env: Env, pedidos: T[], donde: string, args: unknown[]) {
  if (!pedidos.length) return [];
  const { results } = await env.DB.prepare(
    `select pedido_id, estado, direccion, validado_con, correo, pagado - reembolsado as neto from pagos_en_linea where pedido_id in (select id from pedidos where ${donde})`,
  ).bind(...args).all<{ pedido_id: string; estado: string; direccion: string; validado_con: string | null; correo: string; neto: number }>();
  const pagos = new Map(results.map(({ pedido_id, ...pago }) => [pedido_id, pago]));
  return pedidos.map((p) => ({ ...p, en_linea: pagos.get(String(p.id)) ?? null }));
}

/** R16: cuánto tiempo sigue viendo gerencia, en la lista, un pedido en línea que se entregó sin validar. */
const DIAS_SIN_VALIDAR = 30;

/** Apartados, envios por mandar y saldos a favor vigentes, solo los de la tienda de la sesion (gerencia: todos). */
async function listarPedidos(env: Env, gerencia: boolean, tienda: string): Promise<Response> {
  const ahora = new Date().toISOString();
  // R16: solo gerencia ve, además, el pedido en línea para recoger que ya se entregó y nadie validó.
  // ponytail: la ventana de 30 días evita una lista que crece sin fin; pasado ese plazo ya no sale en esta pantalla.
  const sinValidar = gerencia ? `or (vendedora = '${VENDEDORA_EN_LINEA}' and estado = 'vendido' and entrega = 'tienda' and actualizado_en > ?
    and exists (select 1 from pagos_en_linea g where g.pedido_id = pedidos.id and g.estado = 'aplicado' and g.validado_con is null))` : '';
  const donde = `(estado = 'apartado' or (estado = 'vendido' and entrega = 'envio' and guia = '')
    or (estado != 'apartado' and saldo > 0 and saldo_vence_en > ?) ${sinValidar}) and ${gerencia ? '1' : deTienda(tienda)}`;
  const args = gerencia ? [ahora, new Date(Date.now() - DIAS_SIN_VALIDAR * 86_400_000).toISOString()] : [ahora];
  const pedidos = await conEnLinea(env, await leerPedidos(env, donde, args,
    `estado != 'apartado', case when estado = 'apartado' then vence_en else '' end, actualizado_en desc`), donde, args);
  // #609: el pago que reporto la revendedora y la tienda aun no revisa, junto a su apartado.
  const reportes = await reportesPendientes(env);
  // #1253: lo que no se le pudo mandar al cliente. Sin la migración 131 la lista sigue saliendo.
  const avisos = await avisosSinEnviar(env).catch(() => new Map<string, never[]>());
  return json({ pedidos: pedidos.map((p) => ({ ...p, reporte: reportes.get(p.id) ?? null, avisos: avisos.get(String(p.id)) ?? [] })),
    // #1118: solo gerencia ve (y resuelve) los reembolsos que Mercado Pago no aceptó.
    ...(gerencia ? { reembolsos: await (await import('./en-linea.ts')).reembolsosFallidos(env) } : {}) });
}

/** Apartar como revendedora (#575): `POST /api/vender/apartar`. */
export async function apartarRevendedora(request: Request, env: Env, ctx: ExecutionContext, correo: string): Promise<Response> {
  const r = await crearPedido(request, env, ctx, correo, 'revendedora');
  if (r.status !== 200 && r.status !== 201) return r;
  // #1261: la misma fuente que el portal, para el mensaje que ella le manda a su cliente.
  return json({ ...await r.json() as object, datos_pago: env.PORTAL_DATOS_PAGO?.trim() || null }, r.status);
}

/** `vendedora` de todo apartado que levanta el portal: no es un correo, es el canal. /pedidos lo muestra como «Portal». */
export const VENDEDORA_PORTAL = 'portal';
const CODIGO_PIEZA = /^ED-\d{1,10}$/;

/** Piezas por pedido del portal (#681): el carrito del navegador topa en lo mismo. */
export const PIEZAS_PORTAL = 10;

/** De las piezas pedidas, las que ya no se pueden apartar (no vendibles o sin existencia). Se consulta tambien tras un 409 del batch. */
async function noDisponibles(env: Env, codigos: string[]): Promise<string[]> {
  const { results } = await env.DB.prepare(`select p.codigo from productos p where p.codigo in (${codigos.map(() => '?').join(',')}) and (${VENDIBLE})`)
    .bind(...codigos).all<{ codigo: string }>();
  const hay = new Set(results.map((f) => f.codigo));
  return codigos.filter((c) => !hay.has(c));
}
const textoNoDisponibles = (n: number, de: number) => n === 1 ? (de === 1 ? 'Esa pieza ya no está disponible.' : 'Una pieza ya no está disponible.') : `${n} piezas ya no están disponibles.`;

/**
 * Apartar desde el portal (#668, carrito en #681): `POST /api/portal/apartar { id, codigos: ['ED-…', …], entrega }` (`codigo` suelto
 * sigue valiendo: es una lista de una). Nada del cuerpo es de confianza salvo las piezas y la entrega: nombre y telefono salen del socio
 * autenticado y el precio, el anticipo y el envio de `productos` / `venta.js`. Lo demas es `crearPedido` en modo portal
 * (stock - 1 de cada pieza en el mismo batch que el pedido, UUID idempotente, 24 h de plazo, tope de 3 pedidos sin pago).
 * Si alguna ya no esta, el batch entero se deshace: 409 con `no_disponibles` para que la pantalla las quite y reintente.
 */
export async function apartarPortal(request: Request, env: Env, ctx: ExecutionContext, socio: { nombre: string; telefono: string }): Promise<Response> {
  const sinCache = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  const cuerpo = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return json({ error: 'Pedido inválido.' }, 400);
  const id = String(cuerpo.id ?? '');
  const telefono = telefonoDe(socio.telefono);
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (!telefono) return json({ error: 'Tu teléfono necesita revisión en la tienda antes de apartar.' }, 409);
  const r = await apartarCodigos(env, ctx, { id, codigos: Array.isArray(cuerpo.codigos) ? cuerpo.codigos : [cuerpo.codigo], cliente: socio.nombre.slice(0, 80),
    telefono, entrega: cuerpo.entrega, recoge_en: cuerpo.recoge_en }, VENDEDORA_PORTAL, 'portal');
  if (r.status !== 200 && r.status !== 201) return r;
  const { pedido } = await r.json() as { pedido: NonNullable<Awaited<ReturnType<typeof pedidoPor>>> };
  return new Response(JSON.stringify({
    pedido: { folio: pedido.folio, vence_en: pedido.vence_en, entrega: pedido.entrega, envio: pedido.envio, subtotal: pedido.subtotal,
      recoge_en_nombre: pedido.recoge_en_nombre, lista_para_entregar: pedido.lista_para_entregar,
      lineas: pedido.lineas.map(({ codigo, nombre, precio, cantidad, tienda_nombre, lista }) => ({ codigo, nombre, precio, cantidad, tienda_nombre, lista })) },
    // Envio: el paquete abre con esto y el resto entra como abonos (misma regla de crearPedido); recoger: es el apartado.
    a_pagar: anticipoMinimoDe(pedido.subtotal), concepto: `P-${pedido.folio}`,
    // Banco, CLABE y titular los pone Isaac en el panel de Cloudflare; nunca viven en el repo.
    datos_pago: env.PORTAL_DATOS_PAGO?.trim() || null,
  }), { status: r.status, headers: sinCache });
}

// Asistente de WhatsApp (#1154): aparta en el chat con las reglas del canal `portal` (sin anticipo, 24 h para pagar, tope de 3 sin pago
// por teléfono). No es una cuenta: el dueño es el teléfono del chat, que Meta ya verificó.
export const VENDEDORA_WHATSAPP = 'whatsapp';
const CHAT_WHATSAPP = /^(\d{8,15}|[A-Z]{2}\.(ENT\.)?[A-Za-z0-9]{1,128})$/;

/**
 * Apartar desde el chat (#1154): `POST /api/asistente/apartar { id, codigo, nombre, telefono, chat, numero_id? }`, solo con el token del
 * asistente. Una pieza por pedido, para recoger en la tienda donde está (sin traspaso). Del cuerpo solo son de confianza el código, el
 * nombre y el chat (los pone el Worker de WhatsApp, no la persona); precio, anticipo y plazo salen de `productos` / `venta.js`. Lo demás es
 * `crearPedidoDe` en modo portal: existencia - 1 en el mismo batch que el pedido, `id` idempotente, 24 h, tope de 3 sin pago.
 * La respuesta es la del portal (folio, vence, a_pagar, concepto, datos_pago) más `pagado` (lo ya abonado), para que el Worker arme el mensaje fijo de pago.
 */
export async function apartarWhatsApp(env: Env, ctx: ExecutionContext,
  datos: { id: unknown; codigo: unknown; nombre: unknown; telefono: unknown; chat: unknown; numero_id?: unknown; tienda?: unknown }): Promise<Response> {
  const fallo = (error: string, motivo: string, status = 400) => new Response(JSON.stringify({ error, motivo }),
    { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  const id = String(datos.id ?? '');
  if (!UUID.test(id)) return fallo('Identificador invalido.', 'solicitud');
  const telefono = telefonoDe(datos.telefono);
  if (!telefono) return fallo('El chat no trae un teléfono de 10 dígitos.', 'telefono');
  const cliente = texto(datos.nombre, 81);
  if (cliente.length < 2 || cliente.length > 80) return fallo('Falta el nombre de quien recoge (hasta 80 letras).', 'nombre');
  const chat = String(datos.chat ?? '');
  const numeroId = String(datos.numero_id ?? '');
  if (!CHAT_WHATSAPP.test(chat) || !/^\d{0,20}$/.test(numeroId)) return fallo('Chat inválido.', 'chat');
  const codigo = String(datos.codigo ?? '').trim().toUpperCase();
  if (!CODIGO_PIEZA.test(codigo)) return fallo('Código de pieza inválido.', 'codigo');
  // Se recoge donde está la pieza: la misma tienda que elegiría `crearPedidoDe` como origen, para que no haga falta moverla.
  // #1161 (WA-05): si la pieza está en la tienda que eligió la persona (`tienda`, la manda el Worker), esa; un valor que no es tienda se ignora.
  const preferida = esTienda(datos.tienda) ? datos.tienda : TIENDA_CENTRAL;
  let recogeEn: string = TIENDA_CENTRAL;
  const pieza = await env.DB.prepare('select id from productos where codigo = ?').bind(codigo).first<{ id: string }>();
  if (pieza) recogeEn = elegirOrigen((await existenciasPorTienda(env, [pieza.id])).get(pieza.id) ?? {}, 1, preferida) ?? TIENDA_CENTRAL;
  // La misma persona pide otra vez la pieza que ya tiene apartada (otro mensaje, o el modelo repitió la herramienta): es ese apartado, no
  // un «ya no está disponible». Así también se reenvían los datos de pago.
  const suyo = await env.DB.prepare(`select d.id from pedidos d join pedido_lineas l on l.pedido_id = d.id join productos p on p.id = l.producto_id
    where d.vendedora = ? and d.telefono = ? and d.estado = 'apartado' and d.liquidado_en is null and p.codigo = ? order by d.creado_en desc limit 1`)
    .bind(VENDEDORA_WHATSAPP, telefono, codigo).first<{ id: string }>();
  const r = await apartarCodigos(env, ctx, { id: suyo?.id ?? id, codigos: [codigo], cliente, telefono, entrega: 'tienda', recoge_en: recogeEn }, VENDEDORA_WHATSAPP, 'portal');
  if (r.status !== 200 && r.status !== 201) {
    const falla = await r.json().catch(() => ({})) as { error?: string; no_disponibles?: unknown };
    return fallo(String(falla.error ?? 'No se pudo apartar.'), falla.no_disponibles ? 'no_disponible' : /apartados sin pago/.test(String(falla.error)) ? 'tope' : 'otro', r.status);
  }
  const { pedido } = await r.json() as { pedido: NonNullable<Awaited<ReturnType<typeof pedidoPor>>> };
  // A qué chat avisar cuando el pago se confirme o se rechace. Fuera del batch del pedido: si faltara, solo se pierde el aviso.
  await env.DB.prepare('insert into pedidos_whatsapp (pedido_id, chat, numero_id, creado_en) values (?, ?, ?, ?) on conflict (pedido_id) do nothing')
    .bind(pedido.id, chat, numeroId, new Date().toISOString()).run();
  return new Response(JSON.stringify({
    pedido: { folio: pedido.folio, vence_en: pedido.vence_en, subtotal: pedido.subtotal, recoge_en_nombre: pedido.recoge_en_nombre,
      lineas: pedido.lineas.map(({ codigo: c, nombre, precio }) => ({ codigo: c, nombre, precio })) },
    a_pagar: anticipoMinimoDe(pedido.subtotal), concepto: `P-${pedido.folio}`, pagado: Number(pedido.saldo),
    datos_pago: env.PORTAL_DATOS_PAGO?.trim() || null,
  }), { status: r.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

/**
 * Compra con tarjeta en línea (#1118): el pedido del invitado, con dueño `'en-linea'` y 30 minutos para pagar. Mismas piezas, mismos
 * 404/409 con `no_disponibles` y mismo reintento por `id` que `apartarPortal`; sin aviso a la tienda (avisa el pago aprobado). Nombre y
 * teléfono los valida quien llama (en-linea.ts). La respuesta es la de crearPedidoDe: `{ pedido }` con 201 (nuevo) o 200 (reintento).
 */
export const crearPedidoEnLinea = (env: Env, ctx: ExecutionContext,
  p: { id: string; codigos: unknown; cliente: string; telefono: string; entrega: unknown; recoge_en: unknown }): Promise<Response> =>
  apartarCodigos(env, ctx, { ...p, codigos: Array.isArray(p.codigos) ? p.codigos : [p.codigos] }, VENDEDORA_EN_LINEA, 'en-linea');

/**
 * Lo común del portal y la compra en línea: de códigos ED-… a renglones (una unidad por código) y `crearPedidoDe` sin terminal.
 * Si alguna pieza ya no está, el batch entero se deshace: 409 con `no_disponibles` para que la pantalla las quite y reintente.
 */
async function apartarCodigos(env: Env, ctx: ExecutionContext, datos: { id: string; codigos: unknown[]; cliente: string; telefono: string; entrega: unknown; recoge_en: unknown },
  vendedora: string, modo: Modo): Promise<Response> {
  const sinCache = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  const { id } = datos;
  // El reintento de un apartado que ya bajo la existencia no vuelve a buscar las piezas (ya no son VENDIBLE): lo responde crearPedidoDe.
  let lineas: { producto_id: string; cantidad: number }[] = [];
  let codigos: string[] = [];
  if (!await pedidoPor(env, 'id = ?', id)) {
    const pedidos = datos.codigos;
    codigos = [...new Set(pedidos.map((c) => String(c ?? '').trim().toUpperCase()))];   // son piezas unicas: una unidad por codigo
    if (pedidos.length > PIEZAS_PORTAL || codigos.length > PIEZAS_PORTAL) return json({ error: `Un pedido lleva hasta ${PIEZAS_PORTAL} piezas.` }, 400);
    if (!codigos.length || codigos.some((c) => !CODIGO_PIEZA.test(c))) return json({ error: 'Código de pieza inválido.' }, 400);
    const { results } = await env.DB.prepare(`select p.id, p.codigo, (${VENDIBLE}) as vendible from productos p where p.codigo in (${codigos.map(() => '?').join(',')})`)
      .bind(...codigos).all<{ id: string; codigo: string; vendible: number }>();
    const faltan = codigos.filter((c) => !results.some((f) => f.codigo === c));
    if (faltan.length) return json({ error: codigos.length === 1 ? 'La pieza no existe.' : `${faltan.length === 1 ? 'Una pieza no existe' : `${faltan.length} piezas no existen`}.`, no_disponibles: faltan }, 404);
    const fuera = results.filter((f) => !f.vendible).map((f) => f.codigo);
    if (fuera.length) return json({ error: textoNoDisponibles(fuera.length, codigos.length), no_disponibles: fuera }, 409);
    lineas = results.map((f) => ({ producto_id: f.id, cantidad: 1 }));
  }
  const r = await crearPedidoDe({ id, lineas, cliente: datos.cliente, telefono: datos.telefono, entrega: datos.entrega, recoge_en: datos.recoge_en }, env, ctx, vendedora, modo, null);
  if (r.status !== 200 && r.status !== 201) {
    // Ganada por otro entre la lectura y el batch: el batch se deshizo completo; se dice cuales ya no estan.
    const falla = await r.json() as Record<string, unknown>;
    const fuera = r.status === 409 && codigos.length && /ya no está disponible/.test(String(falla.error)) ? await noDisponibles(env, codigos) : [];
    return new Response(JSON.stringify(fuera.length ? { ...falla, error: textoNoDisponibles(fuera.length, codigos.length), no_disponibles: fuera } : falla),
      { status: r.status, headers: sinCache });
  }
  return r;
}

/**
 * Mercado Pago no abrió el pago (#1118): las piezas vuelven en ese momento, no en 30 minutos. Solo si el pedido sigue apartado, sin
 * dinero, su pago en línea sigue `creado` y nadie guardó aún su URL de pago (otro intento con el mismo id pudo abrirlo); las condiciones
 * van en SQL dentro del batch, como en `cancelarSuyo`. true = se canceló.
 * `conPagoAbierto` (#1130): la cancelación del cliente desde su ticket; mismas condiciones, pero el pago ya abierto (`url_pago` guardada) no la
 * impide. Quien la llama antes preguntó a Mercado Pago si ya hay un pago aprobado; uno que llegue después cae en el reembolso tardío (R10).
 */
export async function cancelarEnLinea(env: Env, ctx: ExecutionContext, pedidoId: string, conPagoAbierto = false): Promise<boolean> {
  const momento = new Date();
  const ahora = momento.toISOString();
  const sinPago = `and vendedora = '${VENDEDORA_EN_LINEA}' and saldo = 0 and liquidado_en is null
    and exists (select 1 from pagos_en_linea g where g.pedido_id = ?1 and g.estado = 'creado'${conPagoAbierto ? '' : " and g.url_pago = ''"})`;
  const resultados = await env.DB.batch([
    ...devolverApartado(env, pedidoId, ahora, sinPago),
    env.DB.prepare(`update pedidos set estado = 'cancelado', saldo_vence_en = ?2, actualizado_en = ?3, revision = revision + 1
      where id = ?1 and estado = 'apartado' ${sinPago}`).bind(pedidoId, sumarMeses(momento, 1), ahora),
  ]);
  if (!resultados.at(-1)!.meta.changes) return false;
  ctx.waitUntil(conciliarSeguro(env, { productoIds: await productosDe(env, pedidoId) }));
  return true;
}

/**
 * Los apartados de un dueno (el socio del portal por `telefono`; «Mis ventas» de la revendedora tiene su propia lectura por mes desde
 * #1001, `pedidosDeRevendedora`): los abiertos (indice por estado) y lo de los ultimos 60 dias, con el ultimo reporte de pago de cada uno.
 * ponytail: pedidos no tiene indice por vendedora ni telefono; el historial se acota a los ultimos 400 folios.
 * Mejora: indice (vendedora, creado_en) / (telefono, creado_en) en una migracion cuando el volumen lo pida.
 */
async function pedidosDe(env: Env, dueno: 'vendedora' | 'telefono', valor: string) {
  const columna = dueno === 'telefono' ? 'telefono' : 'vendedora';
  const desde = new Date(Date.now() - 60 * 86_400_000).toISOString();
  // #1118: la compra en línea lleva un teléfono tecleado sin verificar; se sigue por su ticket, nunca en la cuenta de quien tenga ese número.
  const propio = `${columna} = ? and vendedora <> '${VENDEDORA_EN_LINEA}'`;
  const [abiertos, recientes, reportes] = await Promise.all([
    leerPedidos(env, `estado = 'apartado' and ${propio}`, [valor], 'folio desc', 50),
    leerPedidos(env, `folio > (select coalesce(max(folio), 0) - 400 from pedidos) and ${propio} and creado_en >= ?`, [valor, desde], 'folio desc', 100),
    reportesDe(env, dueno, valor, desde),
  ]);
  const porFolio = new Map([...recientes, ...abiertos].map((p) => [p.folio, p]));
  return { pedidos: [...porFolio.values()].sort((a, b) => b.folio - a.folio), reportes };
}

/**
 * La base de la comisión de una revendedora, una sola definición para «Mis ventas» y el tablero de gerencia (`comisionDelMes`,
 * tablero-comun.ts) (#1001): lo que el ticket sigue valiendo en piezas. Se une con LINEAS_COMISION (sin la línea ENVIO) y resta lo
 * devuelto pieza por pieza (`cancelada_cantidad`). Un ticket cancelado completo se excluye aparte (`v.cancelada = 0`).
 * ponytail: «Mis ventas» cuenta el ticket que cerró el pedido (`pedidos.venta_id`, por llave); gerencia cuenta todo ticket ligado al pedido
 * (`ventas.pedido_id`, por fecha). Solo difieren si un ticket gasta saldo a favor de un pedido de revendedora sin cerrarlo (apartado con
 * abono que venció, o saldo que sobró): gerencia lo suma y ella no lo ve. Decidir cuál vale (Issue #1001) y dejar una sola unión.
 */
export const LINEAS_COMISION = `left join venta_lineas l on l.venta_id = v.id and l.codigo != 'ENVIO'`;
export const BASE_COMISION = 'coalesce(sum(l.precio * (l.cantidad - l.cancelada_cantidad)), 0)';

interface TicketDePedido {
  folio: number; cobrado_en: string; cancelada: number; cancelada_en: string; subtotal: number;
  devuelto: number; piezas_devueltas: number; piezas: number; devuelto_en: string | null;
}

/**
 * El ticket que cerró cada pedido de una revendedora, cobrado desde `desde` (#997, #1001): su fecha es la del cobro (`liquidado_en` solo
 * existe en los envíos; lo que se recoge se cobra en caja), `subtotal` es BASE_COMISION y lo demás dice qué se devolvió y cuándo.
 * Trae también los tickets cancelados (`cancelada`), que no cuentan para la ganancia. Nunca caja, corte ni quién cobró o devolvió.
 * ponytail: sin índice por vendedora recorre `pedidos` (el ticket y sus líneas van por llave). Mejora: índice (vendedora, creado_en)
 * en la próxima migración de pedidos.
 */
const ticketsDeRevendedora = async (env: Env, correo: string, desde: string) => (await env.DB.prepare(
  `select p.folio, v.creado_en as cobrado_en, v.cancelada, v.cancelada_en, ${BASE_COMISION} as subtotal,
     coalesce(sum(l.precio * l.cancelada_cantidad), 0) as devuelto, coalesce(sum(l.cancelada_cantidad), 0) as piezas_devueltas,
     coalesce(sum(l.cantidad), 0) as piezas, (select max(d.creado_en) from devoluciones d where d.venta_id = v.id) as devuelto_en
   from pedidos p join ventas v on v.id = p.venta_id ${LINEAS_COMISION}
   where p.vendedora = ? and v.creado_en >= ? group by p.id`,
).bind(correo, desde).all<TicketDePedido>()).results;

/**
 * Los abonos que la tienda registró en los pedidos de una revendedora desde `desde`, por id de pedido: importe, forma de pago y fecha.
 * Sin caja, corte ni autor. El índice parcial por fecha (pedido_movimientos_creado) acota la lectura; no hay índice por pedido.
 * Dos abonos del mismo milisegundo salen en el orden en que se registraron (rowid; el id es un UUID al azar).
 */
async function abonosDeRevendedora(env: Env, correo: string, desde: string) {
  const { results } = await env.DB.prepare(
    `select m.pedido_id, m.importe, m.forma_pago, m.creado_en from pedido_movimientos m
     where m.tipo = 'abono' and m.creado_en >= ? and m.pedido_id in (select id from pedidos where vendedora = ?) order by m.creado_en, m.rowid`,
  ).bind(desde, correo).all<{ pedido_id: string; importe: number; forma_pago: string; creado_en: string }>();
  const porPedido = new Map<string, { importe: number; forma_pago: string; creado_en: string }[]>();
  for (const { pedido_id, ...abono } of results) porPedido.set(pedido_id, [...(porPedido.get(pedido_id) ?? []), abono]);
  return porPedido;
}

const MES_VALIDO = /^20\d{2}-(?:0[1-9]|1[0-2])$/;
/** [inicio, fin) de un mes 'AAAA-MM' de la tienda (UTC-6), en ISO como se guardan las fechas. */
const rangoMes = (mes: string): [string, string] => {
  const [anio, num] = mes.split('-').map(Number);
  return [new Date(Date.UTC(anio, num - 1, 1, 6)).toISOString(), new Date(Date.UTC(anio, num, 1, 6)).toISOString()];
};
// Buscar sin acentos ni mayúsculas: lower() de SQLite solo conoce ASCII, así que «María» y «maria» se igualan a mano en los dos lados.
const SIN_ACENTO: [string, string][] = [['á', 'a'], ['Á', 'a'], ['é', 'e'], ['É', 'e'], ['í', 'i'], ['Í', 'i'], ['ó', 'o'], ['Ó', 'o'],
  ['ú', 'u'], ['Ú', 'u'], ['ü', 'u'], ['Ü', 'u'], ['ñ', 'n'], ['Ñ', 'n']];
const planoSql = (columna: string) => SIN_ACENTO.reduce((sql, [de, a]) => `replace(${sql}, '${de}', '${a}')`, `lower(${columna})`);
const plano = (valor: string) => SIN_ACENTO.reduce((t, [de, a]) => t.replaceAll(de, a), valor.toLowerCase());
const MAX_BUSQUEDA = 80;
// Lo que cabe en una respuesta: un mes (o lo de hoy) y una búsqueda. Si hay más, `vista.hay_mas` lo dice y la pantalla pide afinar.
const LIMITE_MES = 300;
const LIMITE_BUSQUEDA = 100;
const MESES_ATRAS = 12;

/**
 * «Mis ventas» de una revendedora (#575, #997, #1001): `GET /api/vender/mios[?mes=AAAA-MM][&q=texto]`. Solo lectura y solo lo suyo:
 * `correo` lo pone el servidor (la cuenta de la sesión), nunca la petición.
 * - Sin parámetros: lo de hoy (todo lo que sigue apartado y los envíos pagados sin guía) más el mes en curso completo.
 * - `mes`: ese mes de la tienda. Una venta es del mes en que se cobró (fecha del ticket); si se venció o se canceló, del mes en que se
 *   cerró; y si sigue apartada, del mes en que se apartó.
 * - `q`: cliente, nombre de pieza, código o folio, sin distinguir acentos ni mayúsculas; sin `mes` busca en todo el historial.
 * La ganancia sale de BASE_COMISION (el ticket, sin envío y sin lo devuelto), con los escalones de vender.js.
 */
export async function pedidosDeRevendedora(env: Env, correo: string, params: URLSearchParams = new URLSearchParams()): Promise<Response> {
  const ahora = Date.now();
  const mesPedido = params.get('mes');
  if (mesPedido !== null && !MES_VALIDO.test(mesPedido)) return json({ error: 'Ese mes no existe. Elige otro mes.' }, 400);
  const escrito = (params.get('q') ?? '').replace(/\s+/g, ' ').trim();
  if (escrito.length > MAX_BUSQUEDA) return json({ error: `Busca con menos letras (máximo ${MAX_BUSQUEDA}).` }, 400);
  if (escrito.length === 1 && !/\d/.test(escrito)) return json({ error: 'Escribe al menos 2 letras para buscar.' }, 400);   // un folio sí puede ser de un dígito
  const q = plano(escrito);
  const mesActual = inicioMesTienda(ahora).slice(0, 7);
  // Qué mes se está viendo: el pedido, o el mes en curso si no se busca; una búsqueda sin mes recorre todo el historial.
  const mes = mesPedido ?? (q ? null : mesActual);

  // Todo va en parámetros enlazados (?1, ?2…): el texto de la búsqueda nunca se pega en el SQL.
  const args: unknown[] = [correo];
  const condiciones = ['vendedora = ?1'];
  if (mes) {
    args.push(...rangoMes(mes));
    // Cada venta cae en UN mes: el del cobro si ya se cobró (así la lista de un mes cuadra con lo cobrado y lo ganado de ese mes),
    // el del cierre si se venció o se canceló, y el del apartado mientras siga abierta.
    const delMes = `(estado = 'apartado' and creado_en >= ?2 and creado_en < ?3)
      or (estado in ('vencido', 'cancelado') and actualizado_en >= ?2 and actualizado_en < ?3)
      or (estado = 'vendido' and (exists (select 1 from ventas vm where vm.id = pedidos.venta_id and vm.creado_en >= ?2 and vm.creado_en < ?3)
        or (venta_id is null and creado_en >= ?2 and creado_en < ?3)))`;
    // «Lo de hoy» solo acompaña a la vista por omisión: lo que sigue apartado y los envíos pagados que aún no llevan guía.
    condiciones.push(mesPedido === null ? `(estado = 'apartado' or (estado = 'vendido' and entrega = 'envio' and guia = '') or ${delMes})` : `(${delMes})`);
  }
  if (q) {
    const n = args.length + 1;
    const folio = /^(?:p-?\s*)?(\d{1,9})$/.exec(q)?.[1];
    args.push(q, codigoDeRespuesta(q) ?? '', folio ? Number(folio) : -1);
    condiciones.push(`(instr(${planoSql('cliente')}, ?${n}) > 0 or folio = ?${n + 2}
      or exists (select 1 from pedido_lineas bl join productos bp on bp.id = bl.producto_id where bl.pedido_id = pedidos.id
        and (instr(${planoSql('bp.nombre')}, ?${n}) > 0 or instr(lower(coalesce(bp.codigo, '')), ?${n}) > 0 or bp.codigo = ?${n + 1})))`);
  }
  const limite = q ? LIMITE_BUSQUEDA : LIMITE_MES;
  const hallados = await leerPedidos(env, condiciones.join(' and '), args, 'folio desc', limite + 1, true);
  const todos = hallados.slice(0, limite);

  // Cada venta necesita el acumulado de su mes completo: los tickets se leen desde el día 1 del mes más viejo que sale en la lista,
  // y siempre desde hace un año para «Mi mes» y los meses anteriores.
  const masViejo = todos.reduce((min, p) => { const t = Date.parse(p.creado_en); return Number.isFinite(t) && t < min ? t : min; }, ahora);
  const [anioHoy, mesHoy] = mesActual.split('-').map(Number);
  const haceUnAnio = new Date(Date.UTC(anioHoy, mesHoy - 1 - MESES_ATRAS, 1, 6)).toISOString();
  const desdeLista = inicioMesTienda(masViejo);
  const [tickets, reportes, abonos] = await Promise.all([
    ticketsDeRevendedora(env, correo, desdeLista < haceUnAnio ? desdeLista : haceUnAnio),
    reportesDe(env, 'vendedora', correo, new Date(masViejo).toISOString()),
    todos.length ? abonosDeRevendedora(env, correo, new Date(masViejo).toISOString()) : new Map<string, never[]>(),
  ]);
  const ticketDe = new Map(tickets.map((t) => [t.folio, t]));
  const cobros = tickets.filter((t) => !t.cancelada);
  const { mes: cobradoMes, semana, porFolio } = gananciasDe(cobros, ahora);
  const { actual, anteriores } = mesesDe(cobros, ahora);

  const pedidos = todos.map((p) => {
    const ticket = p.estado === 'vendido' ? ticketDe.get(p.folio) : undefined;
    // Lo devuelto de esa venta: el ticket cancelado completo, o las piezas que se devolvieron sueltas (importe en piezas, sin envío).
    const devuelto = !ticket ? null
      : ticket.cancelada ? { importe: ticket.subtotal + ticket.devuelto, piezas: ticket.piezas, fecha: ticket.cancelada_en || null, completa: true }
      : ticket.piezas_devueltas > 0 ? { importe: ticket.devuelto, piezas: ticket.piezas_devueltas, fecha: ticket.devuelto_en, completa: ticket.piezas_devueltas >= ticket.piezas }
      : null;
    return {
      folio: p.folio, estado: p.estado, vence_en: p.vence_en, cliente: p.cliente, telefono: p.telefono, entrega: p.entrega,
      envio: p.envio, saldo: p.saldo, creado_en: p.creado_en, subtotal: p.subtotal, liquidado_en: p.liquidado_en,
      recoge_en_nombre: p.recoge_en_nombre, lista_para_entregar: p.lista_para_entregar,
      lineas: p.lineas.map(({ codigo, nombre, precio, cantidad, tienda_nombre, lista, foto }) => ({ codigo, nombre, precio, cantidad, tienda_nombre, lista, foto })),
      // Con dinero registrado, o con un pago por revisar (#609), ya solo lo cancela la tienda.
      cancelable: p.estado === 'apartado' && Number(p.saldo) === 0 && reportes.get(p.folio)?.estado !== 'pendiente',
      // Lo ultimo que paso con el pago que ella reporto: { estado: pendiente | aceptado | rechazado, motivo, reportado_en } o null.
      pago_reportado: reportes.get(p.folio) ?? null,
      // Lo que ella gana por esta venta (centavos); null mientras la tienda no la cobra o si su ticket se canceló.
      ganancia: porFolio.get(p.folio) ?? null,
      // #1001, para dar seguimiento: la guía y su viernes, lo que falta, cada abono, cuándo se cobró, cuándo se cerró y lo devuelto.
      guia: p.guia, viernes_envio: p.entrega === 'envio' ? p.viernes_envio : null, faltante: p.faltante,
      abonos: abonos.get(p.id) ?? [],
      // Cuándo se venció o se canceló (en un apartado o una venta cobrada es solo su último cambio).
      actualizado_en: p.actualizado_en,
      // La fecha del ticket y lo que la tienda cobró en piezas (sin envío y sin lo devuelto): la base de `ganancia`. null sin ticket vigente.
      cobrado_en: ticket?.cobrado_en ?? null, cobrado: ticket && !ticket.cancelada ? ticket.subtotal : null,
      devuelto,
    };
  });
  const delMesVisto = mes === null ? null : mes === actual.mes ? actual : anteriores.find((m) => m.mes === mes) ?? { mes, cobrado: 0, ganado: 0, ventas: 0 };
  return json({
    pedidos,
    datos_pago: env.PORTAL_DATOS_PAGO?.trim() || null,   // #1261
    // `mes`: lo cobrado en el mes en curso (sin envio). `semana`: lo que se le paga el lunes.
    ganancia: { mes: cobradoMes, semana },
    // El mes en curso con sus semanas (lo cobrado y lo ganado en cada una) y los meses anteriores con algo cobrado, el más reciente primero.
    mi_mes: actual, meses: anteriores.slice(0, MESES_ATRAS),
    // Lo que responde esta lista: el mes (null = todo el historial), la búsqueda, los totales de ese mes y si quedaron ventas fuera.
    vista: { mes, q: escrito, cobrado: delMesVisto?.cobrado ?? null, ganado: delMesVisto?.ganado ?? null, hay_mas: hallados.length > limite },
  });
}

/**
 * Los apartados de un socio del portal (#669): por telefono (el vinculo socio-pedido), asi tambien salen los que la tienda levanto
 * por WhatsApp a ese numero. Nunca `caja`, `corte_id`, `vendedora` ni nada de otros clientes.
 */
export async function apartadosDeSocio(env: Env, telefono: string): Promise<Response> {
  const { pedidos, reportes } = await pedidosDe(env, 'telefono', telefono);
  return new Response(JSON.stringify({ datos_pago: env.PORTAL_DATOS_PAGO?.trim() || null, apartados: pedidos.map((p) => ({
    folio: p.folio, estado: p.estado, vence_en: p.vence_en, entrega: p.entrega, envio: p.envio, subtotal: p.subtotal,
    saldo: p.saldo, faltante: p.faltante, liquidado_en: p.liquidado_en, guia: p.guia,
    viernes_envio: p.entrega === 'envio' ? p.viernes_envio : null, creado_en: p.creado_en,
    recoge_en_nombre: p.recoge_en_nombre, lista_para_entregar: p.lista_para_entregar,
    lineas: p.lineas.map(({ codigo, nombre, precio, cantidad, tienda_nombre, lista }) => ({ codigo, nombre, precio, cantidad, tienda_nombre, lista })),
    // Solo lo que levanto el portal y sigue sin dinero ni pago por revisar; lo demas lo cancela la tienda.
    cancelable: p.estado === 'apartado' && Number(p.saldo) === 0 && p.vendedora === VENDEDORA_PORTAL && reportes.get(p.folio)?.estado !== 'pendiente',
    pago_reportado: reportes.get(p.folio) ?? null,
  })) }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

/** Cancelar uno suyo y sin pago (revendedora: su correo; socio del portal: 'portal' + su telefono). */
export const cancelarDeRevendedora = (folio: number, env: Env, ctx: ExecutionContext, correo: string) => cancelarSuyo(folio, env, ctx, correo);
export const cancelarDeSocio = (folio: number, env: Env, ctx: ExecutionContext, telefono: string) => cancelarSuyo(folio, env, ctx, VENDEDORA_PORTAL, telefono);

/** Las condiciones van en SQL: dos cancelaciones (o el cron) devuelven la existencia una vez. */
async function cancelarSuyo(folio: number, env: Env, ctx: ExecutionContext, vendedora: string, telefono?: string): Promise<Response> {
  const pedido = await pedidoPor(env, 'folio = ?', folio);
  if (!pedido || pedido.vendedora !== vendedora || (telefono !== undefined && pedido.telefono !== telefono))
    return json({ error: 'El pedido no existe.' }, 404);
  if (pedido.estado !== 'apartado' || Number(pedido.saldo) !== 0)
    return json({ error: 'Ya no se puede cancelar aquí: pídelo a la tienda.' }, 409);
  const momento = new Date();
  const ahora = momento.toISOString();
  // #609: con un pago reportado sin revisar la pieza no se cancela (el cliente ya pago); lo decide la tienda.
  const sinReporte = `and not ${hayReportePendiente('?1')}`;
  const resultados = await env.DB.batch([
    ...devolverApartado(env, pedido.id, ahora, `and vendedora = ?3 ${telefono === undefined ? '' : 'and telefono = ?4'} and saldo = 0 and liquidado_en is null ${sinReporte}`,
      vendedora, ...(telefono === undefined ? [] : [telefono])),
    env.DB.prepare(`update pedidos set estado = 'cancelado', saldo_vence_en = ?2, actualizado_en = ?3, revision = revision + 1
      where id = ?1 and estado = 'apartado' and saldo = 0 and liquidado_en is null and vendedora = ?4 ${telefono === undefined ? '' : 'and telefono = ?5'} ${sinReporte}`)
      .bind(pedido.id, sumarMeses(momento, 1), ahora, vendedora, ...(telefono === undefined ? [] : [telefono])),
  ]);
  if (!resultados.at(-1)!.meta.changes) return json({ error: 'Ya no se puede cancelar aquí: pídelo a la tienda.' }, 409);
  ctx.waitUntil(conciliarSeguro(env, { productoIds: await productosDe(env, pedido.id) }));
  return json({ ok: true, folio });
}

/** Un movimiento tiene ID del navegador y contenido fijo: una respuesta perdida no cobra ni aparta dos veces. */
async function moverPaquete(folio: number, tipo: 'pieza' | 'abono', request: Request,
  env: Env, ctx: ExecutionContext, correo: string, terminal: string, cajaFija?: string, deOtra = false): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  if (!UUID.test(id)) return json({ error: 'Identificador inválido.' }, 400);
  const productoId = String(cuerpo.producto_id ?? '');
  const cantidad = Number(cuerpo.cantidad);
  const importe = Number(cuerpo.importe);
  const formaPago = String(cuerpo.forma_pago ?? '');
  const caja = tipo === 'abono' ? cajaFija ?? await cajaDe(env, correo, cuerpo.caja, terminal) : '';
  if (tipo === 'pieza' && (!UUID.test(productoId) || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > 999))
    return json({ error: 'Pieza o cantidad inválida.' }, 400);
  if (tipo === 'abono' && (!Number.isSafeInteger(importe) || importe <= 0 || !FORMAS_PAGO.has(formaPago) || !caja))
    return json({ error: 'Escribe un abono en centavos enteros, su forma de pago y su caja.' }, 400);
  // #593: una transferencia lleva clave y monto del comprobante. Entran a la solicitud solo si vienen, para que el
  // reintento de un abono anterior a este cambio (sin clave) siga devolviendo su resultado original.
  const conClave = tipo === 'abono' && formaPago === 'transferencia';
  const solicitud = JSON.stringify(tipo === 'pieza' ? { folio, tipo, productoId, cantidad }
    : { folio, tipo, importe, formaPago, caja, ...(conClave && cuerpo.clave_rastreo ? { clave: claveRastreoDe(cuerpo.clave_rastreo), transferido: Number(cuerpo.monto_transferido) } : {}) });
  const reintento = async () => {
    const previo = await env.DB.prepare('select solicitud, respuesta from pedido_movimientos where id = ?')
      .bind(id).first<{ solicitud: string; respuesta: string }>();
    if (!previo) return null;
    return previo.solicitud === solicitud ? json(JSON.parse(previo.respuesta))
      : json({ error: 'Este identificador ya pertenece a otro movimiento. Revisa el original.' }, 409);
  };
  const previo = await reintento();
  if (previo) return previo;
  const transf = conClave ? leerTransferencia(cuerpo, importe) : null;
  if (transf && !transf.ok) return json({ error: transf.error, campo: transf.campo }, 400);
  const usada = transf && await respuestaClaveUsada(env, transf.clave);
  if (usada) return usada;
  const pedido = await pedidoPor(env, 'folio = ?', folio);
  if (!pedido) return json({ error: 'El pedido no existe.' }, 404);
  const enLinea = await sinPagoAplicado(env, pedido);   // #1118; también va en la guarda del batch
  if (enLinea) return json({ error: enLinea }, 409);
  const momento = new Date();
  const ahora = momento.toISOString();
  // #575 / #838: un apartado para recoger (con o sin anticipo) recibe abonos como un paquete, pero no se liquida: lo que falte
  // se cobra en caja al recoger. Un abono NO reinicia los días para recoger (#838); solo el primer pago de uno sin pagar
  // (revendedora/portal, saldo 0) le da sus 7 días (#668).
  const abonoEnTienda = tipo === 'abono' && pedido.entrega === 'tienda';
  const mismoPlazo = abonoEnTienda && Number(pedido.saldo) > 0;
  // #609: un apartado con pago reportado sin revisar no vence (el cron lo salta); su abono se registra aunque el plazo ya pasara.
  const vencido = String(pedido.vence_en) <= ahora;
  const reportado = tipo === 'abono' && vencido && !!await env.DB.prepare("select 1 as x from pagos_reportados where pedido_id = ? and estado = 'pendiente'").bind(pedido.id).first();
  if ((pedido.entrega !== 'envio' && !abonoEnTienda) || pedido.estado !== 'apartado' || pedido.liquidado_en || (vencido && !reportado))
    return json({ error: 'El paquete ya no está abierto o venció. Actualiza la lista.' }, 409);
  const dias = await diasApartadoDe(env, pedido.recoge_en, pedido.entrega);
  const base = new Date(momento.getTime() + dias * 86_400_000);   // saldo_vence_en sigue contando desde aquí
  const vence = finDelDia(momento, dias);
  let precio = 0;
  let precioCatalogo = 0;
  let origen: string = TIENDA_CENTRAL;
  if (tipo === 'pieza') {
    const producto = await env.DB.prepare('select precio, propietario, codigo, sin_inventario, estado_fisico from productos where id = ?')
      .bind(productoId).first<{ precio: number; propietario: string; codigo: string | null; sin_inventario: number; estado_fisico: string }>();
    if (!producto || producto.propietario !== 'dolaron' || !producto.codigo || producto.sin_inventario || !Number.isSafeInteger(producto.precio) || producto.precio <= 0 || producto.estado_fisico === 'caducado')
      return json({ error: 'Solo piezas con etiqueta de El Dolarón.' }, 400);
    // Si se suma otra unidad del mismo producto, conserva el precio de esa línea.
    precioCatalogo = producto.precio;
    precio = pedido.lineas.find((l) => l.producto_id === productoId)?.precio ?? precioCatalogo;
    // #800: otra unidad de una pieza que ya está en el pedido sale de la tienda de ese renglón; una pieza nueva, de donde la haya.
    const existencias = (await existenciasPorTienda(env, [productoId])).get(productoId) ?? {};
    const linea = pedido.lineas.find((l) => l.producto_id === productoId);
    const elegido = linea ? ((existencias[linea.tienda] ?? 0) >= cantidad ? linea.tienda : null) : elegirOrigen(existencias, cantidad, pedido.recoge_en);
    if (!elegido) return json({ error: 'Alguna pieza ya no está disponible.' }, 409);
    origen = elegido;
  }
  const subtotal = pedido.subtotal + (tipo === 'pieza' ? precio * cantidad : 0);
  const envio = tipo === 'pieza' ? envioDe(subtotal) : Number(pedido.envio);
  const total = subtotal + envio;
  const nuevoSaldo = Number(pedido.saldo) + (tipo === 'abono' ? importe : 0);
  if (!Number.isSafeInteger(total) || (tipo === 'abono' && nuevoSaldo > total))
    return json({ error: 'El abono no puede pasar de lo que falta por pagar.' }, 400);
  const liquidado = pedido.entrega === 'envio' && nuevoSaldo >= total;
  try {
    await env.DB.batch([
      // La revisión y el estado se comprueban DENTRO del batch. Un WHERE que no modifica filas no lo aborta.
      env.DB.prepare(`update pedidos set saldo = case when revision = ?1 and estado = 'apartado'
        and (entrega = 'envio'${abonoEnTienda ? " or entrega = 'tienda'" : ''})
        and liquidado_en is null and ${PAGO_EN_LINEA_APLICADO} and (vence_en > ?2 or ${tipo === 'abono' ? hayReportePendiente('pedidos.id') : '0'}) ${tipo === 'pieza' ? `and exists (select 1 from productos
          where id = ?4 and propietario = 'dolaron' and sin_inventario = 0 and codigo is not null and codigo != ''
          and ${origen === TIENDA_CENTRAL ? 'stock' : enTiendaSql('productos.id', origen as Tienda)} >= ?5 and precio = ?6)` : ''} then saldo else -1 end where id = ?3`)
        .bind(pedido.revision, ahora, pedido.id, ...(tipo === 'pieza' ? [productoId, cantidad, precioCatalogo] : [])),
      env.DB.prepare(`insert into pedido_movimientos
        (id, pedido_id, tipo, solicitud, importe, forma_pago, caja, autor, creado_en, respuesta)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, '')`)
        .bind(id, pedido.id, tipo, solicitud, tipo === 'abono' ? importe : 0, tipo === 'abono' ? formaPago : '', caja, correo, ahora),
      ...(transf ? [sentenciaTransferencia(env, transf, correo, ahora, 'abono', { pedido: pedido.id, movimiento: id })] : []),
      // #609: el abono es el pago que la revendedora reporto: el reporte se acepta en el mismo batch (si el abono falla, sigue pendiente).
      // #1161: solo una transferencia con la clave del reporte, o la que se guarda desde «Registrar pago» (`acepta_reporte`). Un abono en
      // efectivo, con tarjeta o con otra clave no da por llegada la transferencia reportada: el reporte sigue por revisar.
      ...(transf?.ok ? [env.DB.prepare(`update pagos_reportados set estado = 'aceptado', revisado_por = ?, revisado_en = ?, movimiento_id = ?
        where pedido_id = ? and estado = 'pendiente' and (? = 1 or clave_rastreo = ?)`).bind(correo, ahora, id, pedido.id, cuerpo.acepta_reporte === true && !deOtra ? 1 : 0, transf.clave)] : []),
      ...(tipo === 'pieza' ? [
        env.DB.prepare(`insert into pedido_lineas (pedido_id, producto_id, cantidad, precio, tienda, separada_en, separada_por) values (?, ?, ?, ?, ?, ?, ?)
          on conflict (pedido_id, producto_id) do update set cantidad = cantidad + excluded.cantidad`)
          .bind(pedido.id, productoId, cantidad, precio, origen, origen === terminal ? ahora : null, origen === terminal ? correo : null),
        // Los triggers rechazan existencia negativa; también revierten línea, movimiento y plazo si cambió el producto.
        ...sentenciasApartar(env, origen, productoId, cantidad, precioCatalogo, ahora),
      ] : []),
      env.DB.prepare(`update pedidos set saldo = saldo + ?1, envio = ?2, vence_en = ?3,
        saldo_vence_en = ?4, actualizado_en = ?5, revision = revision + 1 where id = ?6`)
        .bind(tipo === 'abono' ? importe : 0, envio, mismoPlazo ? pedido.vence_en : vence.toISOString(),
          mismoPlazo ? pedido.saldo_vence_en : sumarMeses(base, 1), ahora, pedido.id),
      ...(liquidado ? await ventaDePaquete(env, pedido.id, id, total, ahora, correo,
        tipo === 'abono' ? caja : pedido.caja, tipo === 'abono' ? formaPago : String(pedido.forma_pago)) : []),
      // La respuesta se guarda en el mismo batch: conserva el resultado original incluso después de otros movimientos.
      env.DB.prepare(`update pedido_movimientos set respuesta = json_object('movimiento_id', id, 'pedido_id', pedido_id,
        'folio', ?1, 'saldo', ?2, 'faltante', ?3, 'liquidado_en', ?4, 'viernes_envio', ?5, 'excedente_transferencia', ?7) where id = ?6`)
        .bind(folio, liquidado ? nuevoSaldo - total : nuevoSaldo, Math.max(0, total - nuevoSaldo), liquidado ? ahora : null,
          liquidado ? viernesDeEnvio(ahora) : null, id, transf?.ok ? transf.excedente : 0),
    ]);
  } catch (error) {
    const repetido = await reintento();
    if (repetido) return repetido;
    if (transf && esChoqueDeClave(error)) return (await respuestaClaveUsada(env, transf.clave)) ?? json({ error: 'Esa clave de rastreo ya se usó.', campo: 'clave' }, 409);
    if (esExistenciaInsuficiente(error)) return json({ error: 'Alguna pieza ya no está disponible.' }, 409);
    if (String(error).includes('saldo de pedido invalido')) return json({ error: 'El paquete cambió o venció. Actualiza la lista.' }, 409);
    throw error;
  }
  if (tipo === 'pieza') {
    ctx.waitUntil(conciliarSeguro(env, { productoIds: [productoId] }));
    if (origen !== terminal) ctx.waitUntil(avisarTiendas(env, [{ tienda: origen, titulo: 'Pieza por separar', ruta: `/avisos?ver=P-${folio}`,
      cuerpo: `Separa ${cantidad > 1 ? `${cantidad} piezas` : 'una pieza'} del pedido P-${folio}. Se recoge en ${nombreTienda(pedido.recoge_en)}.` }]));
  }
  // #1154: si este abono aceptó el pago reportado de un apartado hecho por WhatsApp, se le confirma a la persona en su chat.
  if (tipo === 'abono') ctx.waitUntil(confirmarEnChat(env, pedido.id, id, importe));
  return (await reintento())!;
}

/** #1154: lo que entra por transferencia a un apartado de WhatsApp y confirma Banxico no está en ningún cajón (como CAJA_EN_LINEA). */
export const CAJA_WHATSAPP = 'whatsapp';
/** Quién registra ese abono: no es una cuenta. */
export const AUTOR_BANXICO = 'banxico';

/**
 * Abono que registra el sistema cuando Banxico confirmó la transferencia de un pago reportado por WhatsApp (#1154, cep.ts).
 * Es el MISMO movimiento que registra la tienda (`moverPaquete`): mismas guardas, misma clave única, acepta el reporte en su batch y
 * confirma en el chat. Solo cambian quién (AUTOR_BANXICO) y dónde (CAJA_WHATSAPP). `cuerpo`: { id, importe, clave_rastreo,
 * monto_transferido, banco_emisor, comprobante_key, fecha_comprobante }.
 */
export const abonoVerificado = (folio: number, cuerpo: Record<string, unknown>, env: Env, ctx: ExecutionContext): Promise<Response> =>
  moverPaquete(folio, 'abono', new Request('https://tienda.interno/abono', { method: 'POST', body: JSON.stringify({ ...cuerpo, forma_pago: 'transferencia' }) }),
    env, ctx, AUTOR_BANXICO, '', CAJA_WHATSAPP);

/**
 * «Pago confirmado» en el chat (#1154): solo si el movimiento aceptó un pago reportado y el pedido lo hizo el asistente de WhatsApp
 * (tiene renglón en `pedidos_whatsapp`). Lo llaman el abono de la tienda y la verificación automática. Nunca lanza.
 */
export async function confirmarEnChat(env: Env, pedidoId: string, movimientoId: string, importe: number): Promise<void> {
  try {
    const f = await env.DB.prepare(`select d.folio, d.vence_en, d.saldo, d.envio, d.recoge_en,
        (select coalesce(sum(precio * cantidad), 0) from pedido_lineas where pedido_id = d.id) as subtotal
      from pedidos d where d.id = ?1
        and exists (select 1 from pagos_reportados r where r.pedido_id = d.id and r.movimiento_id = ?2 and r.estado = 'aceptado')
        and exists (select 1 from pedidos_whatsapp w where w.pedido_id = d.id)`).bind(pedidoId, movimientoId)
      .first<{ folio: number; vence_en: string; saldo: number; envio: number; recoge_en: string; subtotal: number }>();
    if (!f) return;
    const d = { folio: f.folio, pagado: importe, falta: Math.max(0, f.subtotal + f.envio - f.saldo), vence_en: f.vence_en, recoge: nombreTienda(f.recoge_en) };
    await avisarChat(env, pedidoId, 'pago_confirmado', movimientoId, textoPagoConfirmado(d), plantillaPagoConfirmado(d));
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'confirmar pago en el chat', tipo: (error as Error)?.name ?? '' }));
  }
}

async function cancelarPedido(folio: number, env: Env, ctx: ExecutionContext): Promise<Response> {
  const pedido = await pedidoPor(env, 'folio = ?', folio);
  if (!pedido) return json({ error: 'El pedido no existe.' }, 404);
  if (pedido.estado !== 'apartado' || pedido.liquidado_en) return json({ error: 'Solo se cancela un apartado sin liquidar.' }, 409);
  const enLinea = await sinPagoAplicado(env, pedido);   // #1118
  if (enLinea) return json({ error: enLinea }, 409);
  // #1118: lo pagado con tarjeta no queda como saldo a favor: vuelve a la tarjeta con «Cancelar y reembolsar» (cancelarYReembolsar, en-linea.ts).
  if (pedido.vendedora === VENDEDORA_EN_LINEA) return json({ error: 'Este pedido se pagó en línea. Gerencia lo cancela con «Cancelar y reembolsar».' }, 409);
  // #1161: con un pago reportado sin revisar no se cancela (el cliente ya transfirió): primero se registra o se rechaza. También va en el batch.
  const conReporte = 'Este apartado tiene un pago reportado por revisar: regístralo o recházalo antes de cancelar.';
  if (await env.DB.prepare(`select 1 as x where ${hayReportePendiente('?')}`).bind(pedido.id).first()) return json({ error: conReporte }, 409);
  const momento = new Date();
  const ahora = momento.toISOString();
  const noEnLinea = `and vendedora <> '${VENDEDORA_EN_LINEA}'`;   // la misma regla en el SQL del batch
  const resultados = await env.DB.batch([
    ...devolverApartado(env, pedido.id, ahora, `and liquidado_en is null ${noEnLinea} and not ${hayReportePendiente('?1')}`),
    env.DB.prepare(
      `update pedidos set estado = 'cancelado', saldo_vence_en = ?, actualizado_en = ?, revision = revision + 1
       where id = ? and estado = 'apartado' and liquidado_en is null ${noEnLinea} and not ${hayReportePendiente('pedidos.id')}`,
    ).bind(sumarMeses(momento, 1), ahora, pedido.id),
  ]);
  if (!resultados.at(-1)!.meta.changes) return json({ error: 'Alguien más cambió este pedido. Vuelve a abrirlo.' }, 409);
  ctx.waitUntil(conciliarSeguro(env, { productoIds: await productosDe(env, pedido.id) }));
  return json({ pedido: await pedidoPor(env, 'id = ?', pedido.id) });
}

async function guardarGuia(folio: number, request: Request, env: Env): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as { guia?: unknown };
  const guia = texto(cuerpo.guia, 61);
  if (!guia || guia.length > 60) return json({ error: 'Escribe la guia (hasta 60 caracteres).' }, 400);
  const pedido = await pedidoPor(env, 'folio = ?', folio);
  if (!pedido) return json({ error: 'El pedido no existe.' }, 404);
  if (pedido.entrega !== 'envio' || pedido.estado !== 'vendido' || !pedido.liquidado_en)
    return json({ error: 'Solo se guarda guía de un envío liquidado con ticket.' }, 409);
  // #800: el paquete sale de la tienda que envía; una pieza que sigue en una sucursal o en camino todavía no está ahí.
  if (!pedido.lista_para_entregar) return json({ error: `Todavía faltan piezas por llegar a ${nombreTienda(pedido.recoge_en)}: revisa Avisos antes de mandar el paquete.` }, 409);
  const guardada = await env.DB.prepare(`update pedidos set guia = ?, actualizado_en = ?
    where id = ? and estado = 'vendido' and liquidado_en is not null`)
    .bind(guia, new Date().toISOString(), pedido.id).run();
  if (!guardada.meta.changes) return json({ error: 'El pedido cambió. Actualiza la lista.' }, 409);
  return json({ pedido: await pedidoPor(env, 'id = ?', pedido.id) });
}

/** Quien recibió el pago: su nombre en usuarios, o lo que hay antes de la @ del correo. */
const quienDe = (nombre: unknown, correo: unknown) => String(nombre || String(correo ?? '').split('@')[0]);

/**
 * #878 «Ver pagos»: el anticipo y los abonos de un pedido, en orden. Solo lo pide `GET /api/pedidos/:folio` al abrir «Ver pagos».
 * ponytail: NO va en listarPedidos ni en leerPedidos: la lista se consulta cada 60 s y pedido_movimientos no tiene índice por pedido_id.
 */
async function pagosDe(env: Env, p: FilaPedido) {
  const { results } = await env.DB.prepare(
    `select m.importe, m.forma_pago, m.caja, m.creado_en, m.autor, (select u.nombre from usuarios u where u.correo = m.autor) as nombre
     from pedido_movimientos m where m.pedido_id = ? and m.tipo = 'abono' order by m.creado_en, m.id`,
  ).bind(p.id).all<{ importe: number; forma_pago: string; caja: string; creado_en: string; autor: string; nombre: string | null }>();
  const pagos: { tipo: 'anticipo' | 'abono'; importe: number; forma_pago: string; caja: string; quien: string; creado_en: string }[] = results.map((m) => ({ tipo: 'abono', importe: m.importe, forma_pago: m.forma_pago, caja: m.caja, quien: quienDe(m.nombre, m.autor), creado_en: m.creado_en }));
  if (p.anticipo > 0) pagos.push({ tipo: 'anticipo', importe: p.anticipo, forma_pago: p.forma_pago, caja: p.caja,
    quien: p.vendedora === 'portal' ? 'Portal' : p.vendedora === VENDEDORA_WHATSAPP ? 'WhatsApp' : quienDe(p.vendedora_nombre, p.vendedora), creado_en: p.creado_en });
  return pagos.sort((a, b) => a.creado_en.localeCompare(b.creado_en));
}

/**
 * `POST /api/pedidos/:folio/validar-entrega { clave?, via?, telefono4? }` (R16): antes de entregar un pedido pagado en línea, la clave del ticket
 * (los 6 dígitos, o el texto del QR `EDL-<folio>-<clave>`, cuyo folio debe ser el de la URL) o, sin ticket, los últimos 4 dígitos del teléfono del
 * pedido. Se registra quién, cuándo y cómo; no bloquea el cierre en caja y validar otra vez deja lo último (es un registro, no un candado).
 * Lo que no coincide responde siempre igual (403 «No coincide.»): no dice cuál campo falló ni cuál era el bueno. Lo que ni parece clave o
 * dígitos es 400. 409 si el pedido no es de pago en línea con el pago aplicado. La comparación es en tiempo constante.
 */
async function validarEntrega(folio: number, request: Request, env: Env, correo: string): Promise<Response> {
  const c = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const dado = (valor: unknown, forma: RegExp) => typeof valor === 'string' && forma.test(valor.trim()) ? valor.trim() : null;
  const escaneo = /^EDL-(\d{1,9})-(\d{6})$/.exec(typeof c.clave === 'string' ? c.clave.trim() : '');
  const telefono4 = dado(c.telefono4, /^\d{4}$/);
  const clave = escaneo ? escaneo[2] : dado(c.clave, /^\d{6}$/);
  if (c.telefono4 === undefined ? !clave : !telefono4) return json({ error: 'Escribe los 6 dígitos de la clave del ticket o los últimos 4 del teléfono.' }, 400);
  const p = await env.DB.prepare(
    `select p.id, p.vendedora, p.telefono, g.clave_corta from pedidos p left join pagos_en_linea g on g.pedido_id = p.id where p.folio = ?`,
  ).bind(folio).first<{ id: string; vendedora: string; telefono: string; clave_corta: string | null }>();
  if (!p) return json({ error: 'El pedido no existe.' }, 404);
  if (p.vendedora !== VENDEDORA_EN_LINEA) return json({ error: 'Este pedido no se pagó en línea: no hay nada que validar.' }, 409);
  const sinPago = await sinPagoAplicado(env, p);
  if (sinPago) return json({ error: sinPago }, 409);
  // Lo que el servidor vio, no lo que diga `via` (se acepta por compatibilidad y no se usa): QR solo si llegó como `EDL-<folio>-<clave>`.
  const con = telefono4 ? 'telefono' : escaneo ? 'qr' : 'clave';
  const bueno = telefono4 ? String(p.telefono).replace(/\D/g, '').slice(-4) : String(p.clave_corta);
  // El folio de otro pedido en el QR, o un valor equivocado, dan la misma respuesta.
  if (!(await iguales(telefono4 ?? clave!, bueno)) || (escaneo && Number(escaneo[1]) !== folio)) return json({ error: 'No coincide.' }, 403);
  const hecho = await env.DB.prepare(
    `update pagos_en_linea set validado_en = ?, validado_por = ?, validado_con = ? where pedido_id = ? and estado = 'aplicado'`,
  ).bind(new Date().toISOString(), correo, con, p.id).run();
  if (!hecho.meta.changes) return json({ error: 'El pedido cambió. Actualiza la lista.' }, 409);
  return json({ ok: true, con });
}

/**
 * #920: el pedido de ESTE folio cuando es de otra tienda (null = es de la sesion, o no existe y el handler responde 404). Trae lo minimo
 * para el saldo a favor vigente de un pedido cancelado o vencido, que se gasta en cualquier caja (#800).
 */
const deOtraTienda = (env: Env, folio: number, tienda: string) => env.DB.prepare(
  `select id, folio, estado, entrega, envio, anticipo, saldo, saldo_vence_en, vence_en, liquidado_en, cliente, recoge_en from pedidos
   where folio = ? and not ${deTienda(tienda)}`).bind(folio).first<FilaPedido>();

/**
 * #1258: cualquier tienda recibe un abono. Lo mínimo del apartado para cobrarlo e imprimir su comprobante: sin teléfono, sin pagos
 * anteriores, sin caja ni quién lo levantó. Con las mismas condiciones que el abono (`moverPaquete`).
 */
async function paraAbonar(env: Env, folio: number): Promise<Response> {
  const p = await pedidoPor(env, 'folio = ?', folio);
  if (!p) return json({ error: 'El pedido no existe.' }, 404);
  const enLinea = await sinPagoAplicado(env, p);
  if (enLinea) return json({ error: enLinea }, 409);
  if (p.estado !== 'apartado' || p.liquidado_en || (String(p.vence_en) <= new Date().toISOString()
    && !await env.DB.prepare(`select 1 as x where ${hayReportePendiente('?')}`).bind(p.id).first()))
    return json({ error: 'El paquete ya no está abierto o venció. Actualiza la lista.' }, 409);
  const { folio: f, estado, entrega, envio, cliente, saldo, faltante, subtotal, vence_en, liquidado_en, recoge_en_nombre, viernes_envio } = p;
  return json({ pedido: { folio: f, estado, entrega, envio, cliente, telefono: '', saldo, faltante, subtotal, vence_en, liquidado_en, recoge_en_nombre,
    viernes_envio, lineas: p.lineas.map(({ codigo, nombre, precio, cantidad }) => ({ codigo, nombre, precio, cantidad })) } });
}

/**
 * #1259: «No la encuentro» en un apartado que no es en línea (ese reembolsa: `marcarFaltante`). Lo hace la tienda que tiene la pieza
 * (`tienda` '' = gerencia), con la respuesta del cliente: `sustituto` (código de otra pieza, en el mismo apartado) o `sin_otra`. Sin otra, si
 * era la única pieza el apartado se cancela y lo pagado queda como saldo a favor; si hay más, sale solo esa y el dinero se queda. Nunca sale
 * efectivo ni se reescribe existencia: la faltante ya estaba descontada y queda en `conteo_ajustes` como «no encontrada».
 * `GET` da a quién llamar para ofrecer la otra pieza. null = compra en línea: sigue el flujo de siempre.
 */
export async function noLaEncuentro(request: Request, env: Env, ctx: ExecutionContext, folio: number, productoId: string,
  quien: string, tienda: string): Promise<Response | null> {
  const pedido = await pedidoPor(env, 'folio = ?', folio);
  if (pedido?.vendedora === VENDEDORA_EN_LINEA) return null;
  const cuerpo = request.method === 'POST' ? (await request.json().catch(() => ({}))) as Record<string, unknown> : {};
  const id = String(cuerpo.id ?? '');
  if (request.method === 'POST' && !UUID.test(id)) return json({ error: 'Identificador inválido.' }, 400);
  const hecho = async () => {
    const previo = id && await env.DB.prepare('select producto_id from conteo_ajustes where id = ?').bind(id).first<{ producto_id: string }>();
    if (!previo) return null;
    if (previo.producto_id !== productoId) return json({ error: 'Este identificador ya pertenece a otro movimiento. Revisa el original.' }, 409);
    const p = (await pedidoPor(env, 'folio = ?', folio))!;
    return json({ ok: true, cancelado: p.estado === 'cancelado', saldo: p.saldo, faltante: p.faltante });
  };
  const repetido = await hecho();
  if (repetido) return repetido;
  const linea = pedido?.lineas.find((l) => l.producto_id === productoId);
  if (!pedido || !linea) return json({ error: 'Esa pieza no está en ese pedido.' }, 404);
  if (tienda && linea.tienda !== tienda) return json({ error: `Esa pieza es de ${linea.tienda_nombre}: la marca esa tienda.` }, 403);
  if (pedido.estado !== 'apartado' || pedido.liquidado_en)
    return json({ error: pedido.liquidado_en ? 'Este paquete ya está liquidado con ticket: avisa a gerencia.' : 'Este apartado ya no está abierto. Actualiza la lista.' }, 409);
  if (linea.en_camino) return json({ error: 'Esa pieza va en camino: márcalo cuando llegue.' }, 409);
  if (request.method === 'GET')
    return json({ cliente: pedido.cliente, telefono: pedido.telefono, nombre: linea.nombre, codigo: linea.codigo, otras: pedido.lineas.length - 1 });

  const codigo = String(cuerpo.sustituto ?? '').trim().toUpperCase();
  if (!codigo && cuerpo.sin_otra !== true) return json({ error: 'Ofrece primero otra pieza: escribe su código, o elige «No quiere otra».' }, 400);
  let nueva: { id: string; precio: number; origen: string } | null = null;
  if (codigo) {
    const p = await env.DB.prepare('select id, precio, propietario, sin_inventario, estado_fisico from productos where codigo = ?')
      .bind(codigo).first<{ id: string; precio: number; propietario: string; sin_inventario: number; estado_fisico: string }>();
    if (!p || p.propietario !== 'dolaron' || p.sin_inventario || !Number.isSafeInteger(p.precio) || p.precio <= 0 || p.estado_fisico === 'caducado')
      return json({ error: 'Solo piezas con etiqueta de El Dolarón.' }, 400);
    if (pedido.lineas.some((l) => l.producto_id === p.id)) return json({ error: 'Esa pieza ya está en el apartado: ofrece otra.' }, 400);
    const origen = elegirOrigen((await existenciasPorTienda(env, [p.id])).get(p.id) ?? {}, linea.cantidad, pedido.recoge_en);
    if (!origen) return json({ error: 'Esa pieza ya no está disponible.' }, 409);
    nueva = { id: p.id, precio: p.precio, origen };
  }
  const cancela = !nueva && pedido.lineas.length === 1;
  // #1161: igual que «Cancelar apartado»: con un pago reportado por revisar primero se registra o se rechaza.
  const conReporte = 'Este apartado tiene un pago reportado por revisar: regístralo o recházalo en Pedidos.';
  if (cancela && await env.DB.prepare(`select 1 as x where ${hayReportePendiente('?')}`).bind(pedido.id).first()) return json({ error: conReporte }, 409);
  const subtotal = pedido.subtotal - linea.precio * linea.cantidad + (nueva ? nueva.precio * linea.cantidad : 0);
  // El envío nunca sube por una falta de la tienda.
  const envio = cancela ? Number(pedido.envio) : Math.min(Number(pedido.envio), envioDe(subtotal));
  // Un paquete que con el cambio queda pagado se liquida aquí: ya no recibe abonos. Lo que sobre queda como saldo a favor.
  const liquida = !cancela && pedido.entrega === 'envio' && Number(pedido.saldo) >= subtotal + envio;
  const momento = new Date();
  const ahora = momento.toISOString();
  const { aGerencia, EXISTENCIA_RENGLON } = await import('./en-linea.ts');
  try {
    await env.DB.batch([
      env.DB.prepare(`update pedidos set saldo = case when revision = ?2 and estado = 'apartado' and liquidado_en is null
        ${cancela ? `and not ${hayReportePendiente('pedidos.id')}` : ''} then saldo else -1 end where id = ?1`).bind(pedido.id, pedido.revision),
      env.DB.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en, tienda)
        select ?3, pr.id, coalesce(pr.codigo, ''), pr.nombre, 'no encontrada', l.cantidad, ${EXISTENCIA_RENGLON} + l.cantidad, ${EXISTENCIA_RENGLON}, ?4, ?5, l.tienda
        from pedido_lineas l join productos pr on pr.id = l.producto_id where l.pedido_id = ?1 and l.producto_id = ?2`)
        .bind(pedido.id, productoId, id, quien, ahora),
      env.DB.prepare('delete from pedido_lineas where pedido_id = ? and producto_id = ?').bind(pedido.id, productoId),
      ...(nueva ? [
        env.DB.prepare('insert into pedido_lineas (pedido_id, producto_id, cantidad, precio, tienda, separada_en, separada_por) values (?, ?, ?, ?, ?, ?, ?)')
          .bind(pedido.id, nueva.id, linea.cantidad, nueva.precio, nueva.origen, nueva.origen === tienda ? ahora : null, nueva.origen === tienda ? quien : null),
        ...sentenciasApartar(env, nueva.origen, nueva.id, linea.cantidad, nueva.precio, ahora),
      ] : []),
      env.DB.prepare(`update pedidos set envio = ?2, estado = ?3, saldo_vence_en = coalesce(?4, saldo_vence_en), actualizado_en = ?5,
        revision = revision + 1 where id = ?1`).bind(pedido.id, envio, cancela ? 'cancelado' : 'apartado',
        cancela || liquida ? sumarMeses(momento, 1) : null, ahora),
      ...(liquida ? await ventaDePaquete(env, pedido.id, id, subtotal + envio, ahora, quien,
        pedido.caja || cajasDe(pedido.recoge_en)[0], String(pedido.forma_pago)) : []),
    ]);
  } catch (error) {
    const yaHecho = await hecho();
    if (yaHecho) return yaHecho;
    if (esExistenciaInsuficiente(error)) return json({ error: 'Esa pieza ya no está disponible.' }, 409);
    if (String(error).includes('saldo de pedido invalido')) return json({ error: 'Alguien más cambió este pedido. Vuelve a abrirlo.' }, 409);
    throw error;
  }
  ctx.waitUntil(Promise.all([
    aGerencia(env, 'Pieza no encontrada', `P-${folio}: ${linea.nombre} (${linea.codigo}) no se encontró. La reportó ${quien}.`, `/avisos?ver=P-${folio}`),
    conciliarSeguro(env, { productoIds: nueva ? [productoId, nueva.id] : [productoId] }),
    ...(nueva && nueva.origen !== tienda ? [avisarTiendas(env, [{ tienda: nueva.origen, titulo: 'Pieza por separar', ruta: `/avisos?ver=P-${folio}`,
      cuerpo: `Separa una pieza del pedido P-${folio}. Se recoge en ${nombreTienda(pedido.recoge_en)}.` }])] : []),
  ]));
  return (await hecho())!;
}

/**
 * #1161 (VEN-04): el pedido que levanta el personal en /pedidos (p. ej. «Apartar» desde Interesados) cierra las anotaciones abiertas de
 * esas piezas con ese mismo teléfono, como ya pasa cuando aparta la revendedora. Las de revendedoras no se tocan: son suyas.
 * Si falla, el pedido ya quedó: la anotación se descarta a mano como siempre.
 */
async function cerrarAnotacionesDelPersonal(env: Env, respuesta: Response): Promise<Response> {
  if (!respuesta.ok) return respuesta;
  try {
    const { pedido } = await respuesta.clone().json() as { pedido?: { telefono?: string; lineas?: { producto_id?: string }[] } };
    const piezas = (pedido?.lineas ?? []).map((l) => l.producto_id).filter((id): id is string => typeof id === 'string');
    if (!pedido?.telefono || !piezas.length) return respuesta;
    const { results } = await env.DB.prepare(`select i.id, i.vendedora, u.roles, u.activo from interesados i left join usuarios u on u.correo = i.vendedora
      where i.telefono = ? and i.estado = 'abierto' and i.producto_id in (${piezas.map(() => '?').join(',')})`)
      .bind(pedido.telefono, ...piezas).all<{ id: string; vendedora: string; roles: string | null; activo: number | null }>();
    const ids = results.filter((f) => !esRevendedora({ activo: !!f.activo, roles: leerRoles(f.roles ?? '') } as Usuario)).map((f) => f.id);
    if (ids.length)
      await env.DB.prepare(`update interesados set estado = 'descartado', actualizado_en = ? where estado = 'abierto' and id in (${ids.map(() => '?').join(',')})`)
        .bind(new Date().toISOString(), ...ids).run();
  } catch (e) { console.error('cerrar anotaciones', (e as Error).name); }
  return respuesta;
}

/** null = la ruta no es de pedidos. El permiso (CAJA) ya lo cobro cuentas.ts. `gerencia` y `tienda` salen de la cuenta de Access, nunca del navegador. */
export async function rutaPedidos(request: Request, env: Env, ctx: ExecutionContext, pathname: string, correo: string, tienda: string, gerencia = false): Promise<Response | null> {
  if (pathname === '/api/pedidos/reembolsos')   // #1118, R13c
    return request.method === 'GET' ? (await import('./en-linea.ts')).listarReembolsos(env, gerencia) : json({ error: 'Metodo no permitido.' }, 405);
  const m = /^\/api\/pedidos(?:\/(\d{1,9})(?:\/(cancelar|cancelar-en-linea|resolver-reembolso|guia|piezas|abonos|rechazar-pago|validar-entrega))?)?$/.exec(pathname);
  if (!m) return null;
  const metodo = request.method;
  const folio = m[1] === undefined ? null : Number(m[1]);
  if (folio === null) {
    if (metodo === 'POST') return cerrarAnotacionesDelPersonal(env, await crearPedido(request, env, ctx, correo, 'caja', tienda));
    if (metodo === 'GET') return listarPedidos(env, gerencia, tienda);
    return json({ error: 'Metodo no permitido.' }, 405);
  }
  // #1258: consultar para abonar y abonar no dependen de la tienda del pedido; el dinero entra a la caja de la sesión (`cajaDe`).
  if (m[2] === 'abonos' && metodo === 'GET') return paraAbonar(env, folio);
  // #920: lo demás comprueba la tienda antes de leer o escribir nada.
  const ajeno = gerencia ? null : await deOtraTienda(env, folio, tienda);
  if (ajeno && !(m[2] === 'abonos' && metodo === 'POST')) {
    const vigente = ajeno.estado !== 'apartado' && ajeno.saldo > 0 && ajeno.saldo_vence_en > new Date().toISOString();
    if (m[2] === undefined && metodo === 'GET' && vigente) {
      // Saldo a favor de un pedido cancelado o vencido: solo lo que la caja necesita para cobrarlo y el nombre para confirmar quien lo gasta.
      const { id, folio: f, estado, entrega, envio, anticipo, saldo, saldo_vence_en, vence_en, liquidado_en, cliente } = ajeno;
      return json({ pedido: { id, folio: f, estado, entrega, envio, anticipo, saldo, saldo_vence_en, vence_en, liquidado_en, cliente, telefono: '', lineas: [] } });
    }
    return json({ error: `El pedido P-${folio} es de otra tienda: se recoge en ${nombreTienda(ajeno.recoge_en)}.` }, 403);
  }
  if (m[2] === undefined) {
    if (metodo === 'GET') {
      const pedido = await pedidoPor(env, 'folio = ?', folio);
      if (!pedido) return json({ error: 'El pedido no existe.' }, 404);
      const [conPago] = await conEnLinea(env, [pedido], 'folio = ?', [folio]);   // #1118
      return json({ pedido: { ...conPago, pagos: await pagosDe(env, pedido) } });
    }
  } else if (m[2] === 'cancelar') {
    if (metodo === 'POST') return cancelarPedido(folio, env, ctx);
  } else if (m[2] === 'cancelar-en-linea') {
    // #1118: vive en en-linea.ts, que importa este módulo; la importación al llamar evita el ciclo al cargar (en-linea.ts usa constantes de aquí).
    if (metodo === 'POST') return (await import('./en-linea.ts')).cancelarYReembolsar(folio, env, ctx, correo, gerencia);
  } else if (m[2] === 'resolver-reembolso') {
    if (metodo === 'POST') return (await import('./en-linea.ts')).resolverReembolso(folio, request, env, correo, gerencia);   // #1118
  } else if (m[2] === 'rechazar-pago') {
    if (metodo === 'POST') return rechazarPago(folio, request, env, correo, ctx);
  } else if (m[2] === 'validar-entrega') {
    if (metodo === 'POST') return validarEntrega(folio, request, env, correo);   // #1118
  } else if (m[2] === 'piezas' || m[2] === 'abonos') {
    if (metodo === 'POST') return moverPaquete(folio, m[2] === 'piezas' ? 'pieza' : 'abono', request, env, ctx, correo, tienda, undefined, !!ajeno);
  } else if (metodo === 'PUT') {
    return guardarGuia(folio, request, env);
  }
  return json({ error: 'Metodo no permitido.' }, 405);
}

/**
 * El cron (cada 15 min): cada apartado cuyo plazo llego pasa a `vencido`, sus piezas
 * vuelven a la venta y el anticipo queda de saldo un mes desde hoy. Con un pago reportado por revisar (#609) no vence, ni con un pago en
 * línea aprobado, confirmado o no (#1118, R9 y R12). Cada pedido en su batch: uno que falle no frena a los demas. Devuelve cuantos vencieron.
 */
export async function vencerPedidos(env: Env, momento = new Date()): Promise<number> {
  const ahora = momento.toISOString();
  let vencidos = 0;
  const tocados: string[] = [];
  // `pedidos.id`: en las tres sentencias es el renglón de pedidos que se evalúa (también dentro del exists de devolverApartado).
  const sinPagoEnLinea = `and not exists (select 1 from pagos_en_linea g where g.pedido_id = pedidos.id and g.estado in ('por_confirmar', 'aplicado'))`;
  try {
    const { results } = await env.DB.prepare(
      `select id from pedidos where estado = 'apartado' and liquidado_en is null and vence_en <= ? and not ${hayReportePendiente('pedidos.id')} ${sinPagoEnLinea}
       order by vence_en limit 100`,
    ).bind(ahora).all<{ id: string }>();
    for (const { id } of results) {
      try {
        const resultados = await env.DB.batch([
          ...devolverApartado(env, id, ahora, `and liquidado_en is null and vence_en <= ?2 and not ${hayReportePendiente('?1')} ${sinPagoEnLinea}`),
          env.DB.prepare(
            `update pedidos set estado = 'vencido', saldo_vence_en = ?1, actualizado_en = ?2, revision = revision + 1
             where id = ?3 and estado = 'apartado' and liquidado_en is null and vence_en <= ?2 and not ${hayReportePendiente('?3')} ${sinPagoEnLinea}`,
          ).bind(sumarMeses(momento, 1), ahora, id),
        ]);
        if (resultados.at(-1)!.meta.changes) { vencidos++; tocados.push(...await productosDe(env, id)); }
      } catch (error) {
        console.error(JSON.stringify({ mensaje: 'vencer pedido', id, error: String(error) }));
      }
    }
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'vencer pedidos', error: String(error) }));
  }
  if (tocados.length) await conciliarSeguro(env, { productoIds: [...new Set(tocados)] });
  return vencidos;
}
