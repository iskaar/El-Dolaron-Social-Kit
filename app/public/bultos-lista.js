/**
 * La lista de un bulto al recibirlo (#1081): un renglón por pieza idéntica, no por unidad.
 * Entra lo que trae `vista()` del servidor (`lineas`: producto_id, codigo, nombre, cantidad, recibida y, si se vendió en caja, `vendida`).
 * `estado`: 'ninguna' (sin color: así empieza), 'algunas' (amarillo) o 'todas' (verde). Una vendida cuenta como recibida: ya no falta.
 */
const ORDEN = { ninguna: 0, algunas: 1, todas: 2 };

export function agruparLineas(lineas = []) {
  const porPieza = new Map();
  for (const l of lineas) {
    const r = porPieza.get(l.producto_id) ?? { producto_id: l.producto_id, codigo: l.codigo, nombre: l.nombre, precio: l.precio, total: 0, recibidas: 0, vendidas: 0 };
    r.total += l.cantidad;
    r.ultima = { id: l.id, cantidad: l.cantidad };   // el renglón más reciente del grupo: el que «Quitar» saca al armar
    if (l.recibida) r.recibidas += l.cantidad;
    if (l.recibida && l.vendida) r.vendidas += l.cantidad;
    porPieza.set(l.producto_id, r);
  }
  const renglones = [...porPieza.values()].map((r) => ({ ...r, estado: r.recibidas === 0 ? 'ninguna' : r.recibidas < r.total ? 'algunas' : 'todas' }));
  // Pendientes arriba, completas abajo; dentro de cada grupo, el orden en que llegaron las líneas (el sort es estable).
  return renglones.sort((a, b) => ORDEN[a.estado] - ORDEN[b.estado]);
}

/** Los dos contadores de arriba: piezas escaneadas de total y artículos completos de total. */
export function contadores(renglones) {
  return {
    piezas: renglones.reduce((n, r) => n + r.total, 0),
    recibidas: renglones.reduce((n, r) => n + r.recibidas, 0),
    articulos: renglones.length,
    completos: renglones.filter((r) => r.estado === 'todas').length,
  };
}

/*
 * T3-05 y T3-09 (#1161): cuánto lleva algo esperando, a la vista y resaltado pasado un plazo. Solo se dice; nada vence ni se cierra solo
 * y no se manda ningún mensaje. Los plazos son un primer valor razonable (la auditoría proponía 2 y 3 días); Isaac puede cambiarlos aquí.
 */
/** Un bulto cerrado (en camino) hacia una sucursal: el viaje es del mismo día o del siguiente; a los 3 días ya algo pasó. */
export const DIAS_BULTO_ATRASADO = 3;
/** Un traspaso pedido que la tienda de origen no ha contestado (ni «Ya la mandé» ni «No la encuentro»). */
export const DIAS_TRASPASO_SIN_RESPUESTA = 2;
/** Un traspaso mandado que la tienda que lo pidió no ha marcado «Ya llegó». */
export const DIAS_TRASPASO_EN_CAMINO = 3;

/** Días completos (de 24 h) desde `desde` (ISO) hasta `ahora` (ms); 0 si no hay fecha o es del futuro. */
export function diasDesde(desde, ahora = Date.now()) {
  const t = Date.parse(desde ?? '');
  return Number.isFinite(t) && ahora > t ? Math.floor((ahora - t) / 86_400_000) : 0;
}

/** «menos de un día», «1 día», «4 días»: para «en camino desde hace …». */
export const textoDias = (dias) => (dias < 1 ? 'menos de un día' : `${dias} día${dias === 1 ? '' : 's'}`);

/**
 * T3-10 (#1161): quién ve «Recibir completo» en /bultos. Gerencia con su cuenta, o gerencia con su PIN en la computadora de una sucursal
 * (`/api/yo` trae `cajero.es_dueno`; la cuenta de Access es la de la computadora). El servidor lo decide igual, por el correo del PIN.
 */
export const recibeCompleto = ({ usuario, cajero } = {}) => (!!usuario?.activo && (usuario.roles ?? []).includes('dueno')) || cajero?.es_dueno === true;
