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

/**
 * La caja que «Del cajón» propone en /gastos y /nomina (#1161) para la respuesta de /api/yo: en una cuenta con tienda propia
 * (auxiliar o cajera de sucursal), su caja asignada si es de esa tienda o la primera de su tienda. Gerencia y una cuenta sin
 * tienda: '' (se queda la primera de la lista, como antes). Solo propone: el servidor valida la caja.
 */
export function cajaPorOmision(yo) {
  const usuario = yo?.usuario;
  if (!usuario?.tienda || usuario.roles?.includes('dueno')) return '';
  const cajas = Array.isArray(yo.cajas) ? yo.cajas : [];
  return cajas.includes(usuario.caja) ? usuario.caja : cajas[0] ?? '';
}
