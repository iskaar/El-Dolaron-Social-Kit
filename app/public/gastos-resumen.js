/**
 * Total y categorías de los gastos que se ven en la lista de /gastos (#1161, ADM-11): con el filtro de tienda puesto,
 * el número grande y las tarjetas suman solo esa tienda (antes sumaban todo el negocio). Centavos enteros.
 * `filtro`: '*' = todas, '' = sin asignar, o la clave de una tienda o 'negocio'.
 */
export function resumirGastos(gastos, filtro = '*') {
  const vistos = gastos.filter((g) => filtro === '*' || (g.tienda ?? '') === filtro);
  const porCategoria = new Map();
  for (const g of vistos) porCategoria.set(g.categoria, (porCategoria.get(g.categoria) ?? 0) + g.importe);
  return {
    gastos: vistos,
    total: vistos.reduce((suma, g) => suma + g.importe, 0),
    por_categoria: [...porCategoria].map(([categoria, importe]) => ({ categoria, importe })),
  };
}
