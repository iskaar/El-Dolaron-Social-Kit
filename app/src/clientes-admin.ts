/**
 * Directorio de socios, validacion de identidad de gerencia y bitacora completa por cliente (/clientes).
 *
 * Dos niveles de acceso sobre una ruta ya cerrada a `dueno` (cuentas.ts):
 *  1. Vista base (sin validar PIN): numero de socio, canal, fechas, saldos, lotes, compras, apartados y
 *     diagnostico de Dolarones sin exponer nombre, telefono, correo, quien registro, ni nombres de referidos.
 *  2. Vista completa (con token temporal `x-identidad-socios` emitido tras verificar el PIN de 6 digitos
 *     de gerencia): desbloquea datos personales y busqueda por nombre, telefono o correo por 15 minutos.
 *
 * Nunca se exponen `vales_dolarones.codigo` (DP-...), `codigos_cliente.token_hash` ni `clientes.auth_uid`.
 */
import { dolaronesGanados, MINIMO_REGALO } from '../public/venta.js';
import { TIENDAS, esTienda } from './cuentas.ts';
import { verificarPin } from './cajeros.ts';
import { hex } from './dolarones.ts';
import { codigoReferido, numeroDeCodigo } from './referidos.ts';

export const ENCABEZADO_IDENTIDAD = 'x-identidad-socios';
export const DURACION_IDENTIDAD_MS = 15 * 60_000;
export const POR_PAGINA = 30;

const MX_OFFSET_MS = -6 * 3_600_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FECHA_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

const TIPOS_ALTA = ['compra', 'promo', 'reinauguracion', 'regalo', 'reto', 'referido', 'referido_nuevo', 'alta_referido', 'devolucion'] as const;
const TIPOS_RETIRO = ['reverso_compra', 'reverso_promo', 'reverso_reinauguracion', 'reverso_referido', 'reemplazo', 'descuento_devolucion', 'perdon_defectuosa'] as const;
const SET_ALTA = new Set<string>(TIPOS_ALTA);
const SET_RETIRO = new Set<string>(TIPOS_RETIRO);
const LISTA_ALTA_SQL = TIPOS_ALTA.map((t) => `'${t}'`).join(', ');

const TIPOS_DIR = ['clientes', 'equipo', 'todos'] as const;
const CANALES_DIR = ['', 'portal', 'tienda'] as const;
const FILTROS_DIR = ['', 'con_saldo', 'por_liberar', 'con_vencidos', 'sin_portal', 'sin_compras', 'revisar'] as const;
const ORDENES_DIR = ['actividad', 'saldo', 'recientes', 'compras', 'numero'] as const;

export function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

const sha256 = async (texto: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto)));

export const fechaTienda = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms + MX_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') : '';
};

export const diaTiendaIso = (iso: string | null | undefined): string => fechaTienda(iso).slice(0, 10);

const pesos = (centavos: number) =>
  `$${(centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const dTexto = (centavos: number) =>
  `${(centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} D`;

const tiendaNombre = (clave: string | null | undefined) => (clave && esTienda(clave) ? TIENDAS[clave].nombre : clave || '');

export function promocionInicioDe(env: Env): string | null {
  const inicio = env.PROMOCION_INICIO;
  return !!inicio && FECHA_ISO.test(inicio) && Number.isFinite(Date.parse(inicio)) ? new Date(inicio).toISOString() : null;
}

const esTablaFaltante = (error: unknown) => /no such table/i.test(String(error));

/* ---------- identidad confidencial (step-up con PIN de gerencia) ---------- */

export interface EstadoIdentidad {
  verificado: boolean;
  expira_en: string | null;
  migracion_pendiente: boolean;
}

export async function leerIdentidad(request: Request, env: Env, correo: string, ahoraIso = new Date().toISOString()): Promise<EstadoIdentidad> {
  const token = request.headers.get(ENCABEZADO_IDENTIDAD)?.trim() ?? '';
  if (!token) return { verificado: false, expira_en: null, migracion_pendiente: false };
  try {
    const fila = await env.DB.prepare(
      `select expira_en from sesiones_confidenciales where token_hash = ? and correo = ? and expira_en > ?`,
    ).bind(await sha256(token), correo, ahoraIso).first<{ expira_en: string }>();
    return fila
      ? { verificado: true, expira_en: fila.expira_en, migracion_pendiente: false }
      : { verificado: false, expira_en: null, migracion_pendiente: false };
  } catch (error) {
    if (esTablaFaltante(error)) return { verificado: false, expira_en: null, migracion_pendiente: true };
    throw error;
  }
}

async function estadoIdentidad(request: Request, env: Env, correo: string): Promise<Response> {
  const [identidad, usuario] = await Promise.all([
    leerIdentidad(request, env, correo),
    env.DB.prepare(`select pin_hash != '' as tiene_pin from usuarios where correo = ?`).bind(correo).first<{ tiene_pin: number }>(),
  ]);
  return json({
    verificado: identidad.verificado,
    expira_en: identidad.expira_en,
    tiene_pin: usuario?.tiene_pin === 1,
    migracion_pendiente: identidad.migracion_pendiente,
  });
}

async function desbloquearIdentidad(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as { pin?: unknown };
  const verificado = await verificarPin(env, correo, String(cuerpo.pin ?? ''), (roles) => roles.includes('dueno'));
  if ('error' in verificado) return json({ error: verificado.error }, verificado.status);

  const ahora = new Date();
  const ahoraIso = ahora.toISOString();
  const expiraEn = new Date(ahora.getTime() + DURACION_IDENTIDAD_MS).toISOString();
  const token = crypto.randomUUID() + crypto.randomUUID();

  try {
    await env.DB.batch([
      env.DB.prepare('delete from sesiones_confidenciales where expira_en <= ?').bind(ahoraIso),
      env.DB.prepare('insert into sesiones_confidenciales (token_hash, correo, creado_en, expira_en) values (?, ?, ?, ?)')
        .bind(await sha256(token), correo, ahoraIso, expiraEn),
    ]);
  } catch (error) {
    if (esTablaFaltante(error)) {
      return json({ error: 'Falta correr la migración 109 (sesiones confidenciales) en la base de datos.' }, 503);
    }
    throw error;
  }

  return json({ verificado: true, token, expira_en: expiraEn }, 201);
}

async function bloquearIdentidad(request: Request, env: Env, correo: string): Promise<Response> {
  const token = request.headers.get(ENCABEZADO_IDENTIDAD)?.trim() ?? '';
  if (token) {
    try {
      await env.DB.prepare('delete from sesiones_confidenciales where token_hash = ? and correo = ?')
        .bind(await sha256(token), correo).run();
    } catch (error) {
      if (!esTablaFaltante(error)) throw error;
    }
  }
  return json({ verificado: false, expira_en: null });
}

/* ---------- calculos puros (auditables sin D1) ---------- */

export type BusquedaClasificada =
  | { tipo: 'vacia' }
  | { tipo: 'numero'; numero: number }
  | { tipo: 'venta'; ventaId: string }
  | { tipo: 'texto'; texto: string; digitos: string }
  | { tipo: 'restringida' };

/**
 * Clasifica la busqueda de /clientes. Sin identidad validada, solo acepta numero de socio (#42 o 42),
 * codigo de referido (DOL42K) o UUID de ticket; cualquier texto/telefono devuelve `restringida` para
 * impedir inferir PII mediante filtros.
 */
export function clasificarBusqueda(crudo: string, verificado: boolean): BusquedaClasificada {
  const q = crudo.trim();
  if (!q) return { tipo: 'vacia' };
  if (UUID.test(q)) return { tipo: 'venta', ventaId: q.toLowerCase() };
  const numMatch = /^#?(\d{1,7})$/.exec(q);
  if (numMatch) {
    const n = Number(numMatch[1]);
    if (n > 0 && (verificado || q.startsWith('#') || q.length <= 6)) return { tipo: 'numero', numero: n };
  }
  const ref = numeroDeCodigo(q);
  if (ref !== null) return { tipo: 'numero', numero: ref };
  if (!verificado) return { tipo: 'restringida' };
  return { tipo: 'texto', texto: q.toLowerCase(), digitos: q.replace(/\D/g, '') };
}

export interface LoteCrudo {
  id: string;
  origen: string;
  venta_id: string | null;
  importe: number;
  restante: number;
  disponible_desde: string;
  vence_en: string;
  creado_en: string;
}

export interface MovimientoCrudo {
  id: number;
  lote_id: string;
  venta_id: string | null;
  tipo: string;
  importe: number;
  autor: string;
  creado_en: string;
  venta_creado_en?: string | null;
  venta_tienda?: string | null;
  venta_caja?: string | null;
  venta_total?: number | null;
  lote_origen?: string | null;
  lote_vence_en?: string | null;
}

export interface CuadreSocio {
  emitido: number;
  canjeado_bruto: number;
  reversos_canje: number;
  canjeado_neto: number;
  retirado: number;
  otros: number;
  vencido: number;
  vivo_calculado: number;
  guardado_vivo: number;
  guardado_vencido: number;
  disponible: number;
  por_liberar: number;
  regalo_disponible: number;
  diferencia_vivo: number;
  diferencia_vencido: number;
  diferencia: number;
  asientos_esperados: number;
  asientos_registrados: number;
  diferencia_asientos: number;
  cuadra: boolean;
  por_lote: Map<string, { calculado: number; diferencia: number; cuadra: boolean }>;
}

/** Reconstruye la identidad contable completa de un socio a partir de sus lotes y movimientos. */
export function cuadreDeSocio(lotes: LoteCrudo[], movimientos: MovimientoCrudo[], ahoraIso: string): CuadreSocio {
  let emitido = 0;
  let canjeadoBruto = 0;
  let reversosCanje = 0;
  let retirado = 0;
  let otros = 0;
  let asientosRegistrados = 0;
  let vencido = 0;
  let vivoCalculado = 0;
  let guardadoVivo = 0;
  let guardadoVencido = 0;
  let disponible = 0;
  let porLiberar = 0;
  let regaloDisponible = 0;

  const netoNoAltaPorLote = new Map<string, number>();
  for (const m of movimientos) {
    if (SET_ALTA.has(m.tipo)) {
      asientosRegistrados += m.importe;
    } else {
      netoNoAltaPorLote.set(m.lote_id, (netoNoAltaPorLote.get(m.lote_id) ?? 0) + m.importe);
      if (m.tipo === 'canje') canjeadoBruto -= m.importe;
      else if (m.tipo === 'reverso_canje') reversosCanje += m.importe;
      else if (SET_RETIRO.has(m.tipo)) retirado -= m.importe;
      else otros += m.importe;
    }
  }

  const porLote = new Map<string, { calculado: number; diferencia: number; cuadra: boolean }>();
  for (const l of lotes) {
    emitido += l.importe;
    const calculado = l.importe + (netoNoAltaPorLote.get(l.id) ?? 0);
    const diferenciaLote = calculado - l.restante;
    porLote.set(l.id, { calculado, diferencia: diferenciaLote, cuadra: diferenciaLote === 0 });
    if (l.vence_en > ahoraIso) {
      vivoCalculado += calculado;
      guardadoVivo += l.restante;
      if (l.disponible_desde <= ahoraIso) {
        disponible += l.restante;
        if (l.origen === 'regalo') regaloDisponible += l.restante;
      } else {
        porLiberar += l.restante;
      }
    } else {
      vencido += calculado;
      guardadoVencido += l.restante;
    }
  }

  const diferenciaVivo = vivoCalculado - guardadoVivo;
  const diferenciaVencido = vencido - guardadoVencido;
  const diferencia = diferenciaVivo + diferenciaVencido;
  const diferenciaAsientos = asientosRegistrados - emitido;
  return {
    emitido,
    canjeado_bruto: canjeadoBruto,
    reversos_canje: reversosCanje,
    canjeado_neto: canjeadoBruto - reversosCanje,
    retirado,
    otros,
    vencido,
    vivo_calculado: vivoCalculado,
    guardado_vivo: guardadoVivo,
    guardado_vencido: guardadoVencido,
    disponible,
    por_liberar: porLiberar,
    regalo_disponible: regaloDisponible,
    diferencia_vivo: diferenciaVivo,
    diferencia_vencido: diferenciaVencido,
    diferencia,
    asientos_esperados: emitido,
    asientos_registrados: asientosRegistrados,
    diferencia_asientos: diferenciaAsientos,
    cuadra: diferencia === 0 && diferenciaAsientos === 0,
    por_lote: porLote,
  };
}

export interface VentaCruda {
  id: string;
  total: number;
  descuento: number;
  promo: number;
  forma_pago: string;
  efectivo: number;
  cambio: number;
  dolarones: number;
  anticipo: number;
  pedido_id: string | null;
  pedido_folio: number | null;
  caja: string;
  cajero: string;
  tienda: string;
  tienda_acreditada: string;
  cancelada: number;
  cancelada_en: string;
  motivo_cancelacion: string;
  devuelto: number;
  devuelto_cupon: number;
  dolarones_devueltos: number;
  creado_en: string;
  registrado_en: string;
  piezas_resumen: string | null;
  piezas_cantidad: number;
}

export type EstadoDolaronesTicket = 'acreditado' | 'por_liberar' | 'sin_derecho' | 'cancelado' | 'pendiente_revisar' | 'antes_promocion';

export interface TicketAuditado {
  id: string;
  creado_en: string;
  registrado_en: string;
  fecha_tienda: string;
  registrado_tienda: string;
  desfase_sync: boolean;
  tienda: string;
  tienda_nombre: string;
  caja: string;
  forma_pago: string;
  total: number;
  descuento: number;
  dolarones_usados: number;
  anticipo: number;
  pedido_folio: number | null;
  devuelto: number;
  dolarones_devueltos: number;
  dinero_pagado: number;
  dinero_neto: number;
  d_esperados: number;
  d_acreditados_compra: number;
  d_acreditados_bonos: number;
  d_retirados: number;
  d_canjeados_mov: number;
  cancelada: boolean;
  piezas_resumen: string;
  piezas_cantidad: number;
  estado_dolarones: EstadoDolaronesTicket;
  explicacion_dolarones: string;
}

export function evaluarTickets(
  tickets: VentaCruda[],
  movsPorVenta: Map<string, MovimientoCrudo[]>,
  lotesPorVenta: Map<string, LoteCrudo>,
  valesReclamadosPorVenta: Set<string>,
  promocionInicioIso: string | null,
  ahoraIso: string,
): TicketAuditado[] {
  return tickets.map((t) => {
    const movs = movsPorVenta.get(t.id) ?? [];
    const lote = lotesPorVenta.get(t.id);
    const dineroPagado = Math.max(0, t.total - t.dolarones);
    const dineroNeto = Math.max(0, dineroPagado - t.devuelto);
    const desfaseSync = Number.isFinite(Date.parse(t.registrado_en)) && Number.isFinite(Date.parse(t.creado_en))
      && Date.parse(t.registrado_en) - Date.parse(t.creado_en) > 10 * 60_000;

    let dCompra = 0;
    let dBonos = 0;
    let dRetirados = 0;
    let dSaldados = 0;   // de lo retirado, lo que ya se había gastado (#1214)
    let dCanjeadosMov = 0;
    for (const m of movs) {
      if (m.tipo === 'compra') dCompra += m.importe;
      else if (m.tipo === 'promo' || m.tipo === 'reinauguracion' || m.tipo === 'referido' || m.tipo === 'referido_nuevo') dBonos += m.importe;
      else if (m.tipo === 'descuento_devolucion' || m.tipo === 'perdon_defectuosa') dSaldados += m.importe;
      else if (SET_RETIRO.has(m.tipo)) dRetirados -= m.importe;
      else if (m.tipo === 'canje' || m.tipo === 'reverso_canje') dCanjeadosMov -= m.importe;
    }

    const yaGastados = dSaldados > 0 ? ` (${dTexto(dSaldados)} ya se habían gastado)` : '';
    const antesPromo = !promocionInicioIso || t.registrado_en < promocionInicioIso;
    const dEsperados = t.cancelada || antesPromo ? 0 : dolaronesGanados(dineroNeto);

    let estado: EstadoDolaronesTicket;
    let explicacion: string;
    if (t.cancelada) {
      estado = 'cancelado';
      explicacion = dRetirados > 0
        ? `Ticket cancelado${t.motivo_cancelacion ? ` (${t.motivo_cancelacion})` : ''}; ${dTexto(dRetirados)} retirados${yaGastados}.`
        : `Ticket cancelado${t.motivo_cancelacion ? ` (${t.motivo_cancelacion})` : ''}; no genera Dolarones.`;
    } else if (antesPromo) {
      estado = 'antes_promocion';
      explicacion = 'Compra registrada antes del inicio de la promoción Dolarones.';
    } else if (dEsperados === 0 && dCompra === 0) {
      estado = 'sin_derecho';
      if (t.devuelto > 0 && dolaronesGanados(dineroPagado) > 0) {
        explicacion = `Devolución parcial dejó el monto en dinero en ${pesos(dineroNeto)} (menor a $100.00).`;
      } else if (t.dolarones > 0 && dineroPagado === 0) {
        explicacion = 'Pagada por completo con Dolarones (la parte pagada en Dolarones no genera crédito).';
      } else if (t.dolarones > 0) {
        explicacion = `Solo ${pesos(dineroNeto)} fueron en dinero (los Dolarones usados no generan y el resto es menor a $100.00).`;
      } else {
        explicacion = `Compra de ${pesos(dineroNeto)} en dinero: se otorgan 10 D por cada $100.00 completos.`;
      }
    } else if (dEsperados > 0 && dCompra === 0) {
      estado = 'pendiente_revisar';
      explicacion = `Compra elegible de ${pesos(dineroNeto)} sin movimiento de abono (${dTexto(dEsperados)} esperados).`;
    } else if (lote && lote.restante > 0 && lote.disponible_desde > ahoraIso) {
      estado = 'por_liberar';
      explicacion = `Se acreditaron ${dTexto(dCompra)}; estarán disponibles desde ${fechaTienda(lote.disponible_desde)}.`
        + (desfaseSync ? ` (Venta cobrada sin red y sincronizada el ${fechaTienda(t.registrado_en)}.)` : '');
    } else {
      estado = 'acreditado';
      if (valesReclamadosPorVenta.has(t.id)) {
        explicacion = `Vale de papel reclamado a la cuenta con tarifa de socio (${dTexto(dCompra)}).`;
      } else if (lote && lote.vence_en <= ahoraIso && lote.restante > 0) {
        explicacion = `Se acreditaron ${dTexto(dCompra)}; el saldo restante (${dTexto(lote.restante)}) venció el ${fechaTienda(lote.vence_en)}.`;
      } else if (dRetirados > 0) {
        explicacion = `Se acreditaron ${dTexto(dCompra)} y se retiraron ${dTexto(dRetirados)} por devolución parcial${yaGastados}.`;
      } else {
        explicacion = `Acreditado correctamente: ${dTexto(dCompra)}${dBonos > 0 ? ` + ${dTexto(dBonos)} de bono/referido` : ''}.`;
      }
    }

    return {
      id: t.id,
      creado_en: t.creado_en,
      registrado_en: t.registrado_en,
      fecha_tienda: fechaTienda(t.creado_en),
      registrado_tienda: fechaTienda(t.registrado_en),
      desfase_sync: desfaseSync,
      tienda: t.tienda,
      tienda_nombre: tiendaNombre(t.tienda),
      caja: t.caja,
      forma_pago: t.forma_pago,
      total: t.total,
      descuento: t.descuento,
      dolarones_usados: t.dolarones,
      anticipo: t.anticipo,
      pedido_folio: t.pedido_folio,
      devuelto: t.devuelto,
      dolarones_devueltos: t.dolarones_devueltos,
      dinero_pagado: dineroPagado,
      dinero_neto: dineroNeto,
      d_esperados: dEsperados,
      d_acreditados_compra: dCompra,
      d_acreditados_bonos: dBonos,
      d_retirados: dRetirados,
      d_canjeados_mov: dCanjeadosMov,
      cancelada: t.cancelada === 1,
      piezas_resumen: t.piezas_resumen || 'Sin detalle',
      piezas_cantidad: t.piezas_cantidad ?? 0,
      estado_dolarones: estado,
      explicacion_dolarones: explicacion,
    };
  });
}

export interface PedidoCrudo {
  id: string;
  folio: number;
  cliente: string;
  entrega: string;
  envio: number;
  vendedora: string;
  estado: string;
  vence_en: string;
  anticipo: number;
  saldo: number;
  venta_id: string | null;
  venta_cliente_id: string | null;
  venta_cancelada: number | null;
  venta_total: number | null;
  venta_dolarones: number | null;
  venta_registrado_en: string | null;
  creado_en: string;
  liquidado_en: string | null;
}

export interface ValeReclamadoCrudo {
  id: string;
  venta_id: string;
  importe: number;
  reclamado_en: string;
  creado_en: string;
  venta_total: number | null;
  lote_importe: number | null;
}

export interface DiagnosticoItem {
  nivel: 'alerta' | 'aviso' | 'info';
  codigo: string;
  titulo: string;
  detalle: string;
}

export function armarDiagnostico(params: {
  cuadre: CuadreSocio;
  tickets: TicketAuditado[];
  pedidosSinSocio: PedidoCrudo[];
  tienePortal: boolean;
  miReferido: { estado: string; creado_en: string; liberado_en: string | null } | null;
}): DiagnosticoItem[] {
  const { cuadre, tickets, pedidosSinSocio, tienePortal, miReferido } = params;
  const salida: DiagnosticoItem[] = [];

  if (!cuadre.cuadra) {
    salida.push({
      nivel: 'alerta',
      codigo: 'diferencia_libro',
      titulo: 'Descuadre en el libro de Dolarones',
      detalle: `Diferencia en saldo: ${dTexto(cuadre.diferencia)} · diferencia en asientos de alta: ${dTexto(cuadre.diferencia_asientos)}.`,
    });
  }
  const sinAbono = tickets.filter((t) => t.estado_dolarones === 'pendiente_revisar');
  if (sinAbono.length > 0) {
    const faltante = sinAbono.reduce((s, t) => s + t.d_esperados, 0);
    salida.push({
      nivel: 'alerta',
      codigo: 'ticket_sin_abono',
      titulo: `${sinAbono.length} ${sinAbono.length === 1 ? 'compra elegible sin abono' : 'compras elegibles sin abono'}`,
      detalle: `Suman ${dTexto(faltante)} esperados sin movimiento de compra en Dolarones. Revisa la pestaña «Tickets y compras».`,
    });
  }
  if (pedidosSinSocio.length > 0) {
    const folios = pedidosSinSocio.map((p) => `P-${p.folio}`).join(', ');
    salida.push({
      nivel: 'alerta',
      codigo: 'pedido_sin_socio',
      titulo: `${pedidosSinSocio.length} ${pedidosSinSocio.length === 1 ? 'apartado liquidado' : 'apartados liquidados'} sin ligar al socio`,
      detalle: `Apartado${pedidosSinSocio.length > 1 ? 's' : ''} con el mismo teléfono (${folios}) cuya venta final en caja no llevó socio asignado.`,
    });
  }
  if (cuadre.por_liberar > 0) {
    salida.push({
      nivel: 'aviso',
      codigo: 'por_liberar',
      titulo: `${dTexto(cuadre.por_liberar)} por liberar`,
      detalle: 'Lo ganado por compra se habilita a la medianoche siguiente (hora de la tienda, UTC-6).',
    });
  }
  if (cuadre.guardado_vencido > 0) {
    salida.push({
      nivel: 'aviso',
      codigo: 'vencidos',
      titulo: `${dTexto(cuadre.guardado_vencido)} vencidos sin usar`,
      detalle: 'Los lotes vencidos dejan de contar en el saldo disponible y no generan movimiento nuevo de vencimiento.',
    });
  }
  if (cuadre.regalo_disponible > 0) {
    salida.push({
      nivel: 'info',
      codigo: 'regalo_minimo',
      titulo: `${dTexto(cuadre.regalo_disponible)} en regalo de apertura`,
      detalle: `El regalo de apertura solo se canjea en tickets de al menos ${pesos(MINIMO_REGALO)} antes de descontar Dolarones.`,
    });
  }
  if (miReferido && miReferido.estado === 'pendiente') {
    salida.push({
      nivel: 'info',
      codigo: 'referido_pendiente',
      titulo: 'Bono de referido pendiente de liberar (25 D)',
      detalle: 'Se libera automáticamente al cobrar su primera compra con al menos $150.00 MXN pagados en dinero.',
    });
  }
  if (!tienePortal) {
    salida.push({
      nivel: 'info',
      codigo: 'sin_portal',
      titulo: 'Aún no entra al portal con su teléfono',
      detalle: 'El cliente acumula Dolarones normalmente en caja, pero para consultar o generar código DC- de canje debe iniciar sesión por SMS.',
    });
  }
  const bajos = tickets.filter((t) => t.estado_dolarones === 'sin_derecho');
  if (bajos.length > 0 && sinAbono.length === 0) {
    salida.push({
      nivel: 'info',
      codigo: 'ticket_bajo_minimo',
      titulo: `${bajos.length} ${bajos.length === 1 ? 'compra no generó Dolarones' : 'compras no generaron Dolarones'}`,
      detalle: 'El pago en dinero fue menor a $100.00 MXN (o se cubrió con Dolarones / tuvo devolución).',
    });
  }
  return salida;
}

const ETIQUETA_TIPO_MOV: Record<string, string> = {
  compra: 'Abono por compra',
  promo: 'Bono de promoción',
  reinauguracion: 'Bono de reinauguración',
  regalo: 'Regalo de apertura',
  reto: 'Premio de equipo',
  referido: 'Bono por referido',
  referido_nuevo: 'Bono de bienvenida referido',
  alta_referido: 'Alta con código de referido',
  canje: 'Canje en caja',
  reverso_canje: 'Devolución de Dolarones canjeados',
  reverso_compra: 'Retiro por cancelación o devolución',
  reverso_promo: 'Retiro de bono por cancelación',
  reverso_reinauguracion: 'Retiro de bono de reinauguración',
  reverso_referido: 'Retiro de bono de referido',
  reemplazo: 'Reemplazo por premio presencial',
  devolucion: 'Abono por una devolución',
  descuento_devolucion: 'Ya gastados: se descontaron de la devolución',
  perdon_defectuosa: 'Ya gastados: no se cobran (pieza defectuosa)',
};

const CATEGORIA_TIPO_MOV = (tipo: string): string => {
  if (tipo === 'canje') return 'canje';
  if (tipo === 'reverso_canje' || SET_RETIRO.has(tipo)) return 'reverso';
  return 'abono';
};

export interface EventoBitacora {
  id: string;
  fecha: string;
  fecha_tienda: string;
  categoria: 'alta' | 'abono' | 'canje' | 'reverso' | 'vencimiento' | 'vale' | 'sin_abono' | 'sin_derecho' | 'pedido_sin_socio';
  tipo: string;
  titulo: string;
  detalle: string;
  importe: number | null;
  saldo_despues: number | null;
  venta_id: string | null;
  lote_id: string | null;
  tienda: string;
  autor: string | null;
}

export function armarBitacora(params: {
  cliente: { creado_en: string; bases_version: string; registrado_por: string };
  verificado: boolean;
  lotes: LoteCrudo[];
  movimientos: MovimientoCrudo[];
  tickets: TicketAuditado[];
  valesReclamados: ValeReclamadoCrudo[];
  pedidosSinSocio: PedidoCrudo[];
  ahoraIso: string;
}): EventoBitacora[] {
  const { cliente, verificado, lotes, movimientos, tickets, valesReclamados, pedidosSinSocio, ahoraIso } = params;
  const eventos: EventoBitacora[] = [];

  // 1. Movimientos en orden cronologico para calcular el saldo historico corrido de la cuenta.
  const cron = [...movimientos].sort((a, b) => a.creado_en.localeCompare(b.creado_en) || a.id - b.id);
  let saldoCorrido = 0;
  for (const m of cron) {
    saldoCorrido += m.importe;
    const cat = CATEGORIA_TIPO_MOV(m.tipo) as 'abono' | 'canje' | 'reverso';
    const partes: string[] = [];
    if (m.lote_origen) partes.push(`Origen: ${m.lote_origen}`);
    if (m.venta_tienda) partes.push(tiendaNombre(m.venta_tienda));
    if (m.venta_caja) partes.push(m.venta_caja);
    if (m.venta_total != null) partes.push(`Ticket ${pesos(m.venta_total)}`);
    if (m.lote_vence_en) partes.push(`Vence ${diaTiendaIso(m.lote_vence_en)}`);
    eventos.push({
      id: `mov-${m.id}`,
      fecha: m.creado_en,
      fecha_tienda: fechaTienda(m.creado_en),
      categoria: cat,
      tipo: m.tipo,
      titulo: ETIQUETA_TIPO_MOV[m.tipo] ?? m.tipo,
      detalle: partes.join(' · ') || 'Movimiento de lote',
      importe: m.importe,
      saldo_despues: saldoCorrido,
      venta_id: m.venta_id,
      lote_id: m.lote_id,
      tienda: m.venta_tienda ?? '',
      autor: verificado ? m.autor : null,
    });
  }

  // 2. Vencimientos de lotes que cerraron vigencia con saldo restante (no dejan movimiento en D1).
  for (const l of lotes) {
    if (l.vence_en <= ahoraIso && l.restante > 0) {
      eventos.push({
        id: `vence-${l.id}`,
        fecha: l.vence_en,
        fecha_tienda: fechaTienda(l.vence_en),
        categoria: 'vencimiento',
        tipo: 'vencimiento',
        titulo: 'Lote vencido sin usar',
        detalle: `Origen ${l.origen} · emitido el ${diaTiendaIso(l.creado_en)} por ${dTexto(l.importe)}`,
        importe: -l.restante,
        saldo_despues: null,
        venta_id: l.venta_id,
        lote_id: l.id,
        tienda: '',
        autor: null,
      });
    }
  }

  // 3. Vales de papel pasados a la cuenta.
  for (const v of valesReclamados) {
    eventos.push({
      id: `vale-${v.id}`,
      fecha: v.reclamado_en,
      fecha_tienda: fechaTienda(v.reclamado_en),
      categoria: 'vale',
      tipo: 'vale_reclamado',
      titulo: 'Vale de papel pasado a cuenta',
      detalle: `Vale original de ${dTexto(v.importe)} convertido a ${dTexto(v.lote_importe ?? v.importe)}${v.venta_total != null ? ` · compra ${pesos(v.venta_total)}` : ''}`,
      importe: null,
      saldo_despues: null,
      venta_id: v.venta_id,
      lote_id: null,
      tienda: '',
      autor: null,
    });
  }

  // 4. Tickets sin movimiento de abono (por debajo de $100, antes de promo o faltante de revisar).
  for (const t of tickets) {
    if (t.estado_dolarones === 'pendiente_revisar') {
      eventos.push({
        id: `t-sin-${t.id}`,
        fecha: t.creado_en,
        fecha_tienda: t.fecha_tienda,
        categoria: 'sin_abono',
        tipo: 'ticket_sin_abono',
        titulo: 'Compra elegible sin abono registrado',
        detalle: `${t.tienda_nombre || 'Tienda'} · ${t.caja || 'sin caja'} · ${t.explicacion_dolarones}`,
        importe: 0,
        saldo_despues: null,
        venta_id: t.id,
        lote_id: null,
        tienda: t.tienda,
        autor: null,
      });
    } else if (t.estado_dolarones === 'sin_derecho' || t.estado_dolarones === 'antes_promocion') {
      eventos.push({
        id: `t-sd-${t.id}`,
        fecha: t.creado_en,
        fecha_tienda: t.fecha_tienda,
        categoria: 'sin_derecho',
        tipo: t.estado_dolarones,
        titulo: 'Compra sin generación de Dolarones',
        detalle: `${t.tienda_nombre || 'Tienda'} · ${pesos(t.total)} · ${t.explicacion_dolarones}`,
        importe: 0,
        saldo_despues: null,
        venta_id: t.id,
        lote_id: null,
        tienda: t.tienda,
        autor: null,
      });
    }
  }

  // 5. Apartados liquidados al mismo telefono donde la venta final quedo sin socio.
  for (const p of pedidosSinSocio) {
    const fecha = p.liquidado_en || p.creado_en;
    eventos.push({
      id: `ped-${p.id}`,
      fecha,
      fecha_tienda: fechaTienda(fecha),
      categoria: 'pedido_sin_socio',
      tipo: 'pedido_sin_socio',
      titulo: `Apartado P-${p.folio} liquidado sin socio en la venta`,
      detalle: `Total venta ${p.venta_total != null ? pesos(p.venta_total) : '—'} · el pedido tiene el teléfono del socio pero la venta final no quedó ligada.`,
      importe: 0,
      saldo_despues: null,
      venta_id: p.venta_id,
      lote_id: null,
      tienda: '',
      autor: null,
    });
  }

  // 6. Alta de la cuenta.
  eventos.push({
    id: 'alta-socio',
    fecha: cliente.creado_en,
    fecha_tienda: fechaTienda(cliente.creado_en),
    categoria: 'alta',
    tipo: 'alta',
    titulo: cliente.registrado_por === 'portal' ? 'Alta en portal Dolarones' : cliente.registrado_por === 'retos' ? 'Alta de cuenta de equipo' : 'Alta presencial en tienda',
    detalle: `Bases ${cliente.bases_version}${verificado && cliente.registrado_por ? ` · por ${cliente.registrado_por}` : ''}`,
    importe: null,
    saldo_despues: 0,
    venta_id: null,
    lote_id: null,
    tienda: '',
    autor: verificado ? cliente.registrado_por : null,
  });

  eventos.sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id.localeCompare(a.id));
  return eventos;
}

/* ---------- directorio y detalle D1 ---------- */

const CANAL_SQL = `case when c.registrado_por = 'portal' then 'portal' when c.registrado_por = 'retos' then 'equipo' else 'tienda' end`;
const ES_EQUIPO_SQL = `c.registrado_por = 'retos'`;

function exprAlertas(promoInicio: string | null): string {
  const filtroPromo = promoInicio ? ` and v.registrado_en >= '${promoInicio}'` : ' and 0 = 1';
  const ticketsSinAbono = `(select count(*) from ventas v where v.cliente_id = c.id and v.cancelada = 0${filtroPromo}
    and (v.total - v.dolarones - v.devuelto) >= 10000
    and not exists (select 1 from dolarones_movimientos m where m.venta_id = v.id and m.cliente_id = c.id and m.tipo = 'compra'))`;
  const pedidosSinSocio = `(select count(*) from pedidos p join ventas v on v.id = p.venta_id
    where p.telefono = c.telefono and p.estado = 'vendido' and v.cancelada = 0 and (v.cliente_id is null or v.cliente_id <> c.id))`;
  const descuadre = `(case when coalesce((select sum(l.importe) from dolarones_lotes l where l.cliente_id = c.id), 0)
    + coalesce((select sum(m.importe) from dolarones_movimientos m where m.cliente_id = c.id and m.tipo not in (${LISTA_ALTA_SQL})), 0)
    <> coalesce((select sum(l.restante) from dolarones_lotes l where l.cliente_id = c.id), 0) then 1 else 0 end)`;
  return `(${ticketsSinAbono} + ${pedidosSinSocio} + ${descuadre})`;
}

interface FilaDirectorio {
  id: string;
  numero: number;
  nombre: string;
  telefono: string;
  correo: string;
  bases_version: string;
  canal: string;
  tiene_portal: number;
  creado_en: string;
  disponible: number;
  por_liberar: number;
  vencido: number;
  compras_count: number;
  compras_netas: number;
  ultima_compra: string | null;
  ultimo_movimiento: string | null;
  alertas: number;
}

async function listarClientes(request: Request, env: Env, url: URL, correo: string): Promise<Response> {
  const ahoraIso = new Date().toISOString();
  const identidad = await leerIdentidad(request, env, correo, ahoraIso);
  const verificado = identidad.verificado;

  const p = (k: string) => url.searchParams.get(k) ?? '';
  const tipo = (p('tipo') || 'clientes') as (typeof TIPOS_DIR)[number];
  const canal = p('canal') as (typeof CANALES_DIR)[number];
  const filtro = p('filtro') as (typeof FILTROS_DIR)[number];
  const orden = (p('orden') || 'actividad') as (typeof ORDENES_DIR)[number];
  const pagina = Math.max(1, Math.floor(Number(p('pagina'))) || 1);
  const crudoQ = p('q');

  if (!TIPOS_DIR.includes(tipo) || !CANALES_DIR.includes(canal) || !FILTROS_DIR.includes(filtro) || !ORDENES_DIR.includes(orden)) {
    return json({ error: 'Filtro no válido.' }, 400);
  }

  const promoInicio = promocionInicioDe(env);
  const alertasSql = exprAlertas(promoInicio);
  const disponibleSql = `coalesce((select sum(l.restante) from dolarones_lotes l where l.cliente_id = c.id and l.restante > 0 and l.vence_en > ?1 and l.disponible_desde <= ?1), 0)`;
  const porLiberarSql = `coalesce((select sum(l.restante) from dolarones_lotes l where l.cliente_id = c.id and l.restante > 0 and l.vence_en > ?1 and l.disponible_desde > ?1), 0)`;
  const vencidoSql = `coalesce((select sum(l.restante) from dolarones_lotes l where l.cliente_id = c.id and l.restante > 0 and l.vence_en <= ?1), 0)`;
  const comprasCountSql = `(select count(*) from ventas v where v.cliente_id = c.id and v.cancelada = 0)`;
  const comprasNetasSql = `coalesce((select sum(v.total - v.devuelto - v.dolarones_devueltos) from ventas v where v.cliente_id = c.id and v.cancelada = 0), 0)`;
  const ultimaCompraSql = `(select max(v.creado_en) from ventas v where v.cliente_id = c.id and v.cancelada = 0)`;
  const ultimoMovSql = `(select max(m.creado_en) from dolarones_movimientos m where m.cliente_id = c.id)`;

  const cond: string[] = [];
  const params: unknown[] = [ahoraIso];
  const bind = (v: unknown) => { params.push(v); return `?${params.length}`; };

  if (tipo === 'clientes') cond.push(`not (${ES_EQUIPO_SQL})`);
  else if (tipo === 'equipo') cond.push(ES_EQUIPO_SQL);

  if (canal === 'portal') cond.push(`c.registrado_por = 'portal'`);
  else if (canal === 'tienda') cond.push(`c.registrado_por not in ('portal', 'retos')`);

  if (filtro === 'con_saldo') cond.push(`${disponibleSql} > 0`);
  else if (filtro === 'por_liberar') cond.push(`${porLiberarSql} > 0`);
  else if (filtro === 'con_vencidos') cond.push(`${vencidoSql} > 0`);
  else if (filtro === 'sin_portal') cond.push(`c.auth_uid is null`);
  else if (filtro === 'sin_compras') cond.push(`${comprasCountSql} = 0`);
  else if (filtro === 'revisar') cond.push(`${alertasSql} > 0`);

  const busqueda = clasificarBusqueda(crudoQ, verificado);
  let busquedaRestringida = false;
  if (busqueda.tipo === 'restringida') {
    busquedaRestringida = true;
    cond.push('1 = 0');
  } else if (busqueda.tipo === 'numero') {
    cond.push(`c.numero = ${bind(busqueda.numero)}`);
  } else if (busqueda.tipo === 'venta') {
    cond.push(`(exists (select 1 from ventas v where v.id = ${bind(busqueda.ventaId)} and v.cliente_id = c.id)
      or exists (select 1 from pedidos p where p.venta_id = ${bind(busqueda.ventaId)} and p.telefono = c.telefono))`);
  } else if (busqueda.tipo === 'texto') {
    const like = `%${busqueda.texto.replace(/[%_\\]/g, '\\$&')}%`;
    const pLike = bind(like);
    if (busqueda.digitos.length >= 3) {
      const pDig = bind(`%${busqueda.digitos}%`);
      cond.push(`(lower(c.nombre) like ${pLike} escape '\\' or lower(c.correo) like ${pLike} escape '\\' or c.telefono like ${pDig})`);
    } else {
      cond.push(`(lower(c.nombre) like ${pLike} escape '\\' or lower(c.correo) like ${pLike} escape '\\')`);
    }
  }

  const donde = cond.length ? cond.join(' and ') : '1 = 1';
  const orderSql = orden === 'saldo'
    ? `disponible desc, por_liberar desc, c.numero desc`
    : orden === 'recientes'
      ? `c.creado_en desc, c.numero desc`
      : orden === 'compras'
        ? `compras_netas desc, compras_count desc, c.numero desc`
        : orden === 'numero'
          ? `c.numero asc`
          : `coalesce(ultimo_movimiento, ultima_compra, c.creado_en) desc, c.numero desc`;

  const offset = (pagina - 1) * POR_PAGINA;
  const pLimit = bind(POR_PAGINA);
  const pOffset = bind(offset);

  const [filas, conteo, totales] = await Promise.all([
    env.DB.prepare(
      `select c.id, c.numero,
         ${verificado ? 'c.nombre, c.telefono, c.correo,' : "'' as nombre, '' as telefono, '' as correo,"}
         c.bases_version, ${CANAL_SQL} as canal, (c.auth_uid is not null) as tiene_portal, c.creado_en,
         ${disponibleSql} as disponible, ${porLiberarSql} as por_liberar, ${vencidoSql} as vencido,
         ${comprasCountSql} as compras_count, ${comprasNetasSql} as compras_netas,
         ${ultimaCompraSql} as ultima_compra, ${ultimoMovSql} as ultimo_movimiento,
         ${alertasSql} as alertas
       from clientes c
       where ${donde}
       order by ${orderSql}
       limit ${pLimit} offset ${pOffset}`,
    ).bind(...params).all<FilaDirectorio>(),
    env.DB.prepare(`select count(*) as n from clientes c where ?1 is not null and (${donde})`).bind(...params.slice(0, params.length - 2)).first<{ n: number }>(),
    env.DB.prepare(
      `select
         count(*) as total_registros,
         coalesce(sum(case when not (${ES_EQUIPO_SQL}) then 1 else 0 end), 0) as socios,
         coalesce(sum(case when ${ES_EQUIPO_SQL} then 1 else 0 end), 0) as equipo,
         coalesce(sum(case when not (${ES_EQUIPO_SQL}) and c.auth_uid is not null then 1 else 0 end), 0) as con_portal,
         coalesce(sum(case when not (${ES_EQUIPO_SQL}) and ${disponibleSql} > 0 then 1 else 0 end), 0) as con_saldo,
         coalesce(sum(case when not (${ES_EQUIPO_SQL}) and ${alertasSql} > 0 then 1 else 0 end), 0) as por_revisar,
         coalesce((select sum(l.restante) from dolarones_lotes l join clientes c2 on c2.id = l.cliente_id where l.restante > 0 and l.vence_en > ?1 and l.disponible_desde <= ?1 and c2.registrado_por <> 'retos'), 0) as disponible,
         coalesce((select sum(l.restante) from dolarones_lotes l join clientes c2 on c2.id = l.cliente_id where l.restante > 0 and l.vence_en > ?1 and l.disponible_desde > ?1 and c2.registrado_por <> 'retos'), 0) as por_liberar
       from clientes c`,
    ).bind(ahoraIso).first<Record<string, number>>(),
  ]);

  const disponibles = totales?.disponible ?? 0;
  const porLiberarTotal = totales?.por_liberar ?? 0;

  return json({
    verificado,
    expira_en: identidad.expira_en,
    migracion_pendiente: identidad.migracion_pendiente,
    busqueda_restringida: busquedaRestringida,
    pagina,
    por_pagina: POR_PAGINA,
    total: conteo?.n ?? 0,
    totales: {
      socios: totales?.socios ?? 0,
      equipo: totales?.equipo ?? 0,
      con_portal: totales?.con_portal ?? 0,
      con_saldo: totales?.con_saldo ?? 0,
      por_revisar: totales?.por_revisar ?? 0,
      disponible: disponibles,
      por_liberar: porLiberarTotal,
      saldo_vivo: disponibles + porLiberarTotal,
    },
    clientes: filas.results.map((f) => ({
      id: f.id,
      numero: f.numero,
      nombre: verificado ? f.nombre : null,
      telefono: verificado ? f.telefono : null,
      correo: verificado ? f.correo : null,
      canal: f.canal,
      es_equipo: f.canal === 'equipo',
      tiene_portal: f.tiene_portal === 1,
      bases_version: f.bases_version,
      creado_en: f.creado_en,
      creado_tienda: fechaTienda(f.creado_en),
      disponible: f.disponible,
      por_liberar: f.por_liberar,
      saldo_vivo: f.disponible + f.por_liberar,
      vencido: f.vencido,
      compras_count: f.compras_count,
      compras_netas: f.compras_netas,
      ultima_compra: f.ultima_compra,
      ultima_compra_tienda: fechaTienda(f.ultima_compra),
      ultimo_movimiento: f.ultimo_movimiento,
      ultimo_movimiento_tienda: fechaTienda(f.ultimo_movimiento),
      alertas: f.alertas,
    })),
  });
}

interface ClienteBase {
  id: string;
  numero: number;
  nombre: string;
  telefono: string;
  correo: string;
  bases_version: string;
  bases_aceptadas_en: string | null;
  registrado_por: string;
  creado_en: string;
  tiene_portal: number;
}

async function resolverSocio(env: Env, idONumero: string): Promise<ClienteBase | null> {
  if (UUID.test(idONumero)) {
    return env.DB.prepare(
      `select id, numero, nombre, telefono, correo, bases_version, bases_aceptadas_en, registrado_por, creado_en,
         (auth_uid is not null) as tiene_portal from clientes where id = ?`,
    ).bind(idONumero).first<ClienteBase>();
  }
  if (/^\d{1,7}$/.test(idONumero)) {
    return env.DB.prepare(
      `select id, numero, nombre, telefono, correo, bases_version, bases_aceptadas_en, registrado_por, creado_en,
         (auth_uid is not null) as tiene_portal from clientes where numero = ?`,
    ).bind(Number(idONumero)).first<ClienteBase>();
  }
  return null;
}

async function detalleCliente(idONumero: string, request: Request, env: Env, correo: string): Promise<Response> {
  const socio = await resolverSocio(env, idONumero);
  if (!socio) return json({ error: 'No encontramos ese socio.' }, 404);

  const ahoraIso = new Date().toISOString();
  const identidad = await leerIdentidad(request, env, correo, ahoraIso);
  const verificado = identidad.verificado;

  const [lotesRes, movsRes, ventasRes, valesRes, miReferidoRes, misInvitadosRes, premioRes, llegadaRes, pilotoRes, codigoRes, pedidosRes] = await Promise.all([
    env.DB.prepare(
      `select id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en
       from dolarones_lotes where cliente_id = ? order by vence_en asc, creado_en asc`,
    ).bind(socio.id).all<LoteCrudo>(),
    env.DB.prepare(
      `select m.id, m.lote_id, m.venta_id, m.tipo, m.importe, m.autor, m.creado_en,
         v.creado_en as venta_creado_en, v.tienda as venta_tienda, v.caja as venta_caja, v.total as venta_total,
         l.origen as lote_origen, l.vence_en as lote_vence_en
       from dolarones_movimientos m
       left join ventas v on v.id = m.venta_id
       left join dolarones_lotes l on l.id = m.lote_id
       where m.cliente_id = ? order by m.creado_en desc, m.id desc`,
    ).bind(socio.id).all<MovimientoCrudo>(),
    env.DB.prepare(
      `select v.id, v.total, v.descuento, v.promo, v.forma_pago, v.efectivo, v.cambio, v.dolarones, v.anticipo,
         v.pedido_id, p.folio as pedido_folio, v.caja, v.cajero, v.tienda, v.tienda_acreditada,
         v.cancelada, v.cancelada_en, v.motivo_cancelacion, v.devuelto, v.devuelto_cupon, v.dolarones_devueltos,
         v.creado_en, v.registrado_en,
         (select group_concat(vl.nombre || case when vl.cantidad > 1 then ' ×' || vl.cantidad else '' end, ' · ')
          from venta_lineas vl where vl.venta_id = v.id) as piezas_resumen,
         coalesce((select sum(vl.cantidad) from venta_lineas vl where vl.venta_id = v.id), 0) as piezas_cantidad
       from ventas v left join pedidos p on p.id = v.pedido_id
       where v.cliente_id = ? order by v.creado_en desc, v.id desc`,
    ).bind(socio.id).all<VentaCruda>(),
    // Nunca seleccionamos `codigo` (DP-...) de vales_dolarones.
    env.DB.prepare(
      `select k.id, k.venta_id, k.importe, k.reclamado_en, k.creado_en, v.total as venta_total, l.importe as lote_importe
       from vales_dolarones k
       left join ventas v on v.id = k.venta_id
       left join dolarones_lotes l on l.venta_id = k.venta_id and l.cliente_id = k.reclamado_por
       where k.reclamado_por = ? order by k.reclamado_en desc`,
    ).bind(socio.id).all<ValeReclamadoCrudo>(),
    env.DB.prepare(
      `select r.estado, r.venta_id, r.creado_en, r.liberado_en, c.numero as ref_numero, c.nombre as ref_nombre
       from referidos r join clientes c on c.id = r.referente_id where r.nuevo_id = ?`,
    ).bind(socio.id).first<{ estado: string; venta_id: string | null; creado_en: string; liberado_en: string | null; ref_numero: number; ref_nombre: string }>(),
    env.DB.prepare(
      `select r.estado, r.venta_id, r.creado_en, r.liberado_en, c.numero as inv_numero, c.nombre as inv_nombre
       from referidos r join clientes c on c.id = r.nuevo_id where r.referente_id = ? order by r.creado_en desc`,
    ).bind(socio.id).all<{ estado: string; venta_id: string | null; creado_en: string; liberado_en: string | null; inv_numero: number; inv_nombre: string }>(),
    env.DB.prepare(`select canal, orden, importe, lote_id from premios_apertura where cliente_id = ?`)
      .bind(socio.id).first<{ canal: string; orden: number; importe: number; lote_id: string | null }>(),
    env.DB.prepare(`select acreditado_en, acreditado_por from primera_llegada where cliente_id = ?`)
      .bind(socio.id).first<{ acreditado_en: string; acreditado_por: string }>(),
    env.DB.prepare(`select creado_en from piloto_socios where cliente_id = ?`).bind(socio.id).first<{ creado_en: string }>(),
    // Nunca seleccionamos `token_hash` ni `auth_uid`.
    env.DB.prepare(`select maximo, creado_en, expira_en, venta_id from codigos_cliente where cliente_id = ?`)
      .bind(socio.id).first<{ maximo: number; creado_en: string; expira_en: string; venta_id: string }>(),
    env.DB.prepare(
      `select p.id, p.folio, p.cliente, p.entrega, p.envio, p.vendedora, p.estado, p.vence_en, p.anticipo, p.saldo,
         p.venta_id, v.cliente_id as venta_cliente_id, v.cancelada as venta_cancelada, v.total as venta_total,
         v.dolarones as venta_dolarones, v.registrado_en as venta_registrado_en, p.creado_en, p.liquidado_en
       from pedidos p left join ventas v on v.id = p.venta_id
       where p.telefono = ? order by p.creado_en desc limit 50`,
    ).bind(socio.telefono).all<PedidoCrudo>(),
  ]);

  const lotes = lotesRes.results;
  const movimientos = movsRes.results;
  const cuadre = cuadreDeSocio(lotes, movimientos, ahoraIso);

  const movsPorVenta = new Map<string, MovimientoCrudo[]>();
  for (const m of movimientos) {
    if (!m.venta_id) continue;
    const arr = movsPorVenta.get(m.venta_id) ?? [];
    arr.push(m);
    movsPorVenta.set(m.venta_id, arr);
  }
  const lotesPorVenta = new Map<string, LoteCrudo>();
  for (const l of lotes) if (l.venta_id) lotesPorVenta.set(l.venta_id, l);
  const valesSet = new Set(valesRes.results.map((v) => v.venta_id));

  const tickets = evaluarTickets(ventasRes.results, movsPorVenta, lotesPorVenta, valesSet, promocionInicioDe(env), ahoraIso);
  const pedidosSinSocio = pedidosRes.results.filter((p) => p.estado === 'vendido' && !!p.venta_id && p.venta_cancelada === 0 && p.venta_cliente_id !== socio.id);
  const diagnostico = armarDiagnostico({
    cuadre,
    tickets,
    pedidosSinSocio,
    tienePortal: socio.tiene_portal === 1,
    miReferido: miReferidoRes,
  });
  const bitacora = armarBitacora({
    cliente: socio,
    verificado,
    lotes,
    movimientos,
    tickets,
    valesReclamados: valesRes.results,
    pedidosSinSocio,
    ahoraIso,
  });

  const canal = socio.registrado_por === 'portal' ? 'portal' : socio.registrado_por === 'retos' ? 'equipo' : 'tienda';
  const codigoActivo = codigoRes && codigoRes.venta_id === '' && codigoRes.expira_en > ahoraIso
    ? { maximo: codigoRes.maximo, creado_en: codigoRes.creado_en, expira_en: codigoRes.expira_en, expira_tienda: fechaTienda(codigoRes.expira_en) }
    : null;

  return json({
    verificado,
    expira_en: identidad.expira_en,
    migracion_pendiente: identidad.migracion_pendiente,
    socio: {
      id: socio.id,
      numero: socio.numero,
      codigo_referido: canal === 'equipo' ? null : codigoReferido(socio.numero),
      nombre: verificado ? socio.nombre : null,
      telefono: verificado ? socio.telefono : null,
      correo: verificado ? socio.correo : null,
      registrado_por: verificado ? socio.registrado_por : null,
      canal,
      es_equipo: canal === 'equipo',
      tiene_portal: socio.tiene_portal === 1,
      bases_version: socio.bases_version,
      bases_aceptadas_en: socio.bases_aceptadas_en,
      bases_aceptadas_tienda: fechaTienda(socio.bases_aceptadas_en),
      creado_en: socio.creado_en,
      creado_tienda: fechaTienda(socio.creado_en),
      piloto: pilotoRes ? { creado_en: pilotoRes.creado_en, creado_tienda: fechaTienda(pilotoRes.creado_en) } : null,
      premio_apertura: premioRes ? { ...premioRes, primera_llegada: !!llegadaRes, acreditado_en: llegadaRes?.acreditado_en ?? null } : null,
      codigo_activo: codigoActivo,
    },
    cuadre: {
      emitido: cuadre.emitido,
      canjeado_bruto: cuadre.canjeado_bruto,
      reversos_canje: cuadre.reversos_canje,
      canjeado_neto: cuadre.canjeado_neto,
      retirado: cuadre.retirado,
      otros: cuadre.otros,
      vencido: cuadre.vencido,
      vivo_calculado: cuadre.vivo_calculado,
      guardado_vivo: cuadre.guardado_vivo,
      guardado_vencido: cuadre.guardado_vencido,
      disponible: cuadre.disponible,
      por_liberar: cuadre.por_liberar,
      regalo_disponible: cuadre.regalo_disponible,
      diferencia_vivo: cuadre.diferencia_vivo,
      diferencia_vencido: cuadre.diferencia_vencido,
      diferencia: cuadre.diferencia,
      asientos_esperados: cuadre.asientos_esperados,
      asientos_registrados: cuadre.asientos_registrados,
      diferencia_asientos: cuadre.diferencia_asientos,
      cuadra: cuadre.cuadra,
    },
    diagnostico,
    bitacora,
    tickets,
    lotes: lotes.map((l) => {
      const c = cuadre.por_lote.get(l.id)!;
      const estado = l.vence_en <= ahoraIso
        ? (l.restante > 0 ? 'vencido' : 'agotado')
        : l.restante === 0
          ? 'agotado'
          : l.disponible_desde > ahoraIso
            ? 'por_liberar'
            : 'disponible';
      return {
        ...l,
        creado_tienda: fechaTienda(l.creado_en),
        disponible_tienda: fechaTienda(l.disponible_desde),
        vence_tienda: fechaTienda(l.vence_en),
        estado,
        calculado: c.calculado,
        diferencia: c.diferencia,
        cuadra: c.cuadra,
      };
    }),
    vales_reclamados: valesRes.results.map((v) => ({
      ...v,
      reclamado_tienda: fechaTienda(v.reclamado_en),
      creado_tienda: fechaTienda(v.creado_en),
    })),
    referidos: {
      invitado_por: miReferidoRes ? {
        numero: miReferidoRes.ref_numero,
        nombre: verificado ? miReferidoRes.ref_nombre : null,
        estado: miReferidoRes.estado,
        venta_id: miReferidoRes.venta_id,
        creado_en: miReferidoRes.creado_en,
        creado_tienda: fechaTienda(miReferidoRes.creado_en),
        liberado_en: miReferidoRes.liberado_en,
        liberado_tienda: fechaTienda(miReferidoRes.liberado_en),
      } : null,
      invitados: misInvitadosRes.results.map((i) => ({
        numero: i.inv_numero,
        nombre: verificado ? i.inv_nombre : null,
        estado: i.estado,
        venta_id: i.venta_id,
        creado_en: i.creado_en,
        creado_tienda: fechaTienda(i.creado_en),
        liberado_en: i.liberado_en,
        liberado_tienda: fechaTienda(i.liberado_en),
      })),
    },
    pedidos: pedidosRes.results.map((p) => ({
      id: p.id,
      folio: p.folio,
      cliente: verificado ? p.cliente : null,
      entrega: p.entrega,
      envio: p.envio,
      vendedora: verificado ? p.vendedora : null,
      estado: p.estado,
      vence_en: p.vence_en,
      vence_tienda: fechaTienda(p.vence_en),
      anticipo: p.anticipo,
      saldo: p.saldo,
      venta_id: p.venta_id,
      sin_socio_en_venta: p.estado === 'vendido' && !!p.venta_id && p.venta_cancelada === 0 && p.venta_cliente_id !== socio.id,
      creado_en: p.creado_en,
      creado_tienda: fechaTienda(p.creado_en),
      liquidado_en: p.liquidado_en,
      liquidado_tienda: fechaTienda(p.liquidado_en),
    })),
  });
}

async function ticketDeCliente(idONumero: string, ventaId: string, request: Request, env: Env, correo: string): Promise<Response> {
  if (!UUID.test(ventaId)) return json({ error: 'Identificador de venta inválido.' }, 400);
  const socio = await resolverSocio(env, idONumero);
  if (!socio) return json({ error: 'No encontramos ese socio.' }, 404);

  const identidad = await leerIdentidad(request, env, correo);
  const verificado = identidad.verificado;

  const venta = await env.DB.prepare(
    `select id, total, descuento, promo, forma_pago, efectivo, cambio, dolarones, anticipo, pedido_id,
       cliente_id, caja, cajero, tienda, cancelada, cancelada_en, cancelada_por, cancelada_caja, motivo_cancelacion,
       devuelto, devuelto_cupon, dolarones_devueltos, creado_en, registrado_en
     from ventas where id = ?`,
  ).bind(ventaId).first<Record<string, any>>();
  if (!venta) return json({ error: 'La venta no existe.' }, 404);

  let pertenece = venta.cliente_id === socio.id;
  if (!pertenece) {
    const ped = await env.DB.prepare(`select 1 as x from pedidos where venta_id = ? and telefono = ? limit 1`)
      .bind(ventaId, socio.telefono).first();
    pertenece = !!ped;
  }
  if (!pertenece) return json({ error: 'Ese ticket no pertenece a este socio.' }, 404);

  const [lineasRes, devRes, corrRes, folioRow, movsRes, valeRow] = await Promise.all([
    env.DB.prepare(`select id, codigo, nombre, precio, cantidad, cancelada_cantidad from venta_lineas where venta_id = ? order by id`).bind(ventaId).all(),
    env.DB.prepare(
      `select d.id, d.creado_en, d.autor, d.motivo, d.cantidad, d.importe, d.dolarones, d.cupon, d.caja, d.forma_pago, d.descontado, d.defectuosa, d.lote_id is not null as a_cuenta, l.nombre
       from devoluciones d join venta_lineas l on l.id = d.linea_id where d.venta_id = ? order by d.creado_en`,
    ).bind(ventaId).all(),
    env.DB.prepare(`select forma_anterior, forma_nueva, motivo, autor, caja, creado_en from correcciones_pago where venta_id = ? order by creado_en`)
      .bind(ventaId).all(),
    venta.pedido_id ? env.DB.prepare('select folio from pedidos where id = ?').bind(venta.pedido_id).first<{ folio: number }>() : Promise.resolve(null),
    env.DB.prepare(
      `select m.id, m.lote_id, m.tipo, m.importe, m.autor, m.creado_en, l.origen as lote_origen, l.disponible_desde, l.vence_en
       from dolarones_movimientos m left join dolarones_lotes l on l.id = m.lote_id
       where m.venta_id = ? and m.cliente_id = ? order by m.creado_en asc, m.id asc`,
    ).bind(ventaId, socio.id).all<Record<string, any>>(),
    // Nunca seleccionamos `codigo` (DP-...).
    env.DB.prepare(`select id, origen, importe, restante, reclamado_por, reclamado_en, vence_en from vales_dolarones where venta_id = ?`)
      .bind(ventaId).first<Record<string, any>>(),
  ]);

  return json({
    verificado,
    venta: {
      ...venta,
      cliente_id: undefined,
      cajero: verificado ? venta.cajero : null,
      cancelada_por: verificado ? venta.cancelada_por : null,
      tienda_nombre: tiendaNombre(venta.tienda),
      fecha_tienda: fechaTienda(venta.creado_en),
      registrado_tienda: fechaTienda(venta.registrado_en),
      pedido_folio: folioRow?.folio ?? null,
    },
    socio: {
      numero: socio.numero,
      nombre: verificado ? socio.nombre : null,
      ligado_al_ticket: venta.cliente_id === socio.id,
    },
    lineas: lineasRes.results,
    devoluciones: devRes.results.map((d: any) => ({ ...d, autor: verificado ? d.autor : null, fecha_tienda: fechaTienda(d.creado_en) })),
    correcciones: corrRes.results.map((c: any) => ({ ...c, autor: verificado ? c.autor : null, fecha_tienda: fechaTienda(c.creado_en) })),
    movimientos_dolarones: movsRes.results.map((m) => ({
      ...m,
      autor: verificado ? m.autor : null,
      titulo: ETIQUETA_TIPO_MOV[m.tipo] ?? m.tipo,
      fecha_tienda: fechaTienda(m.creado_en),
      disponible_tienda: fechaTienda(m.disponible_desde),
      vence_tienda: fechaTienda(m.vence_en),
    })),
    vale_emitido: valeRow ? {
      id: valeRow.id,
      origen: valeRow.origen,
      importe: valeRow.importe,
      restante: valeRow.restante,
      reclamado_a_esta_cuenta: valeRow.reclamado_por === socio.id,
      reclamado_tienda: fechaTienda(valeRow.reclamado_en),
      vence_tienda: fechaTienda(valeRow.vence_en),
    } : null,
  });
}

export async function rutaClientes(request: Request, env: Env, url: URL, correo: string): Promise<Response> {
  const ruta = url.pathname.replace(/\/$/, '');
  if (ruta === '/api/clientes/identidad') {
    if (request.method === 'GET') return await estadoIdentidad(request, env, correo);
    if (request.method === 'POST') return await desbloquearIdentidad(request, env, correo);
    if (request.method === 'DELETE') return await bloquearIdentidad(request, env, correo);
    return json({ error: 'Método no permitido.' }, 405);
  }
  if (ruta === '/api/clientes') {
    if (request.method !== 'GET') return json({ error: 'Método no permitido.' }, 405);
    return await listarClientes(request, env, url, correo);
  }
  const ticketMatch = /^\/api\/clientes\/([^/]+)\/ticket\/([^/]+)$/.exec(ruta);
  if (ticketMatch) {
    if (request.method !== 'GET') return json({ error: 'Método no permitido.' }, 405);
    return await ticketDeCliente(ticketMatch[1], ticketMatch[2], request, env, correo);
  }
  const detalleMatch = /^\/api\/clientes\/([^/]+)$/.exec(ruta);
  if (detalleMatch) {
    if (request.method !== 'GET') return json({ error: 'Método no permitido.' }, 405);
    return await detalleCliente(detalleMatch[1], request, env, correo);
  }
  return json({ error: 'Ruta no encontrada.' }, 404);
}
