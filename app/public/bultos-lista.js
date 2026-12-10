/**
 * La lista de un bulto al recibirlo (#1081): un renglón por pieza idéntica, no por unidad.
 * Entra lo que trae `vista()` del servidor (`lineas`: producto_id, codigo, nombre, cantidad, recibida y, si se vendió en caja, `vendida`).
 * `estado`: 'ninguna' (rojo), 'algunas' (amarillo) o 'todas' (verde). Una vendida cuenta como recibida: ya no falta.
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
