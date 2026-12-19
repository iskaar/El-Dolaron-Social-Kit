// «Piezas frías» de /reportes → Inventario (CRE-02 de la auditoría #1161): del JSON de /api/reportes/frias al HTML.
// Funciones puras (sin DOM): se prueban en src/reportes-frias.test.ts. Dinero en centavos; las cantidades son piezas y unidades.
import { escapar, pesos, tabla } from './graficas.js';

const num = (n) => Number(n).toLocaleString('es-MX');
const dias = (n) => (n == null ? '—' : `${num(Math.round(n))} ${Math.round(n) === 1 ? 'día' : 'días'}`);
const nombreDe = (r, clave) => r.tiendas.find((t) => t.tienda === clave)?.nombre ?? clave;

/** Las opciones del selector de días (el umbral elegido queda marcado). */
export function opcionesUmbral(r) {
  return (r?.umbrales ?? [15, 30, 60, 90]).map((u) => `<option value="${u}"${u === (r?.umbral ?? 30) ? ' selected' : ''}>${u} días</option>`).join('');
}

/** El bloque completo: resumen por tienda, por categoría y las más caras. */
export function vistaFrias(r) {
  const nota = r.llegada_aproximada
    ? '<p class="nota">En las sucursales la llegada es aproximada: cuenta desde el último movimiento de la pieza ahí hasta que se corra la migración 121.</p>'
    : '';
  const conFrias = r.tiendas.filter((t) => t.frias > 0);
  if (!conFrias.length) return `${nota}<p class="vacio">No hay piezas con más de ${escapar(r.umbral)} días sin venderse${r.tiendas.length ? '' : ' (no hay piezas en piso)'}.</p>`;
  const resumen = tabla(['Tienda', 'En piso', 'Frías', 'Unidades frías', 'Valor frío', 'Antigüedad promedio', 'La más vieja'],
    r.tiendas.map((t) => [t.nombre, num(t.piezas), num(t.frias), num(t.unidades_frias), pesos(t.valor_frias), dias(t.dias_promedio), t.frias ? dias(t.dias_max) : '—']),
    [1, 2, 3, 4, 5, 6]);
  const categorias = tabla(['Tienda', 'Categoría', 'Frías', 'De las en piso', 'Unidades', 'Valor', 'Antigüedad promedio'],
    r.categorias.map((c) => [nombreDe(r, c.tienda), c.categoria, num(c.frias), num(c.piezas), num(c.unidades_frias), pesos(c.valor_frias), dias(c.dias_promedio)]),
    [2, 3, 4, 5, 6]);
  const lista = tabla(['Tienda', 'Código', 'Pieza', 'Categoría', 'Unidades', 'Valor', 'Sin venderse', 'Desde la llegada'],
    r.lista.map((p) => [nombreDe(r, p.tienda), p.codigo, p.nombre, p.categoria, num(p.unidades), pesos(p.valor), dias(p.dias_sin_venta), dias(p.dias_llegada)]),
    [4, 5, 6, 7]);
  return `${nota}<div style="overflow-x:auto">${resumen}</div>
    <h4>Por categoría</h4><div style="overflow-x:auto">${categorias}</div>
    <h4>Las ${num(r.lista.length)} más caras sin venderse</h4><div style="overflow-x:auto">${lista}</div>`;
}
