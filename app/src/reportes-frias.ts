/**
 * «Piezas frías» de /reportes → Inventario (CRE-02 de la auditoría #1161; lo pide #802): por tienda y categoría, cuántas piezas llevan
 * más de N días sin venderse EN ESA TIENDA, cuántas unidades y cuánto valen, y su antigüedad. Solo lectura; es para que gerencia decida
 * rebajas y traspasos (qué hacer con lo frío es de Isaac: este reporte no cambia precios ni mueve nada).
 * GET /api/reportes/frias?umbral=30[&tienda=]  (solo gerencia: /api/* es del dueño por omisión, cuentas.ts).
 *
 * Definiciones (días de la tienda, UTC-6):
 *  - Pieza en piso de una tienda: etiquetada (destino 'etiqueta', con código), del inventario de la tienda (propietario 'dolaron',
 *    sin_inventario = 0), que no sea de grado D (caducado), con unidades en ESA tienda: Soledad = `productos.stock`; una sucursal =
 *    `existencia_tienda.unidades`. Lo que va en camino en un bulto no es de ninguna tienda y no entra.
 *  - Llegada: en Soledad, la captura (`creado_en`); en una sucursal, `existencia_tienda.llegada_en` (migración 121). Sin la migración,
 *    `actualizado_en` (también sube con una venta o un ajuste): la respuesta lo dice con `llegada_aproximada`.
 *  - Última venta en la tienda: el ticket no cancelado más reciente de esa tienda con unidades de la pieza (y en Soledad, Mercado Libre).
 *  - Días sin venderse = días desde lo más reciente entre la llegada y la última venta ahí. Fría = días sin venderse ≥ umbral.
 *  - Valor = precio de tienda × unidades en esa tienda (no hay costo de compra en el sistema).
 */
import { esTienda, TIENDAS, TIENDA_CENTRAL, type Tienda } from './cuentas.ts';
import { hoyTienda } from './reportes.ts';
import { hayLlegadaSucursal } from './existencias.ts';

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});

export const UMBRAL_FRIAS = 30;
export const UMBRALES_FRIAS = [15, 30, 60, 90] as const;
/** Tramos de antigüedad (días desde la llegada) de las piezas frías. */
export const TRAMOS_FRIAS = [[0, 59, 'Menos de 60 días'], [60, 89, '60 a 89 días'], [90, Infinity, '90 días o más']] as const;
export const TOPE_LISTA_FRIAS = 50;

export interface FilaFria {
  tienda: string; id: string; codigo: string; nombre: string; categoria: string; precio: number; unidades: number;
  dias_llegada: number | null; dias_venta: number | null;
}

/** Días sin venderse en su tienda: desde lo más reciente entre la llegada y la última venta ahí. Sin fecha de llegada: null (no se adivina). */
export const diasSinVenta = (f: Pick<FilaFria, 'dias_llegada' | 'dias_venta'>): number | null =>
  f.dias_llegada === null ? f.dias_venta : f.dias_venta === null ? f.dias_llegada : Math.min(f.dias_llegada, f.dias_venta);

/** Cálculo puro: de las piezas en piso por tienda a los grupos por tienda y categoría, los tramos y la lista de las frías más caras. */
export function armarFrias(filas: FilaFria[], umbral: number) {
  type Grupo = { piezas: number; unidades: number; valor: number; frias: number; unidades_frias: number; valor_frias: number; suma_dias: number; dias_max: number };
  const vacio = (): Grupo => ({ piezas: 0, unidades: 0, valor: 0, frias: 0, unidades_frias: 0, valor_frias: 0, suma_dias: 0, dias_max: 0 });
  const porTienda = new Map<string, Grupo & { tramos: number[]; sin_fecha: number }>();
  const porCategoria = new Map<string, Grupo & { tienda: string; categoria: string }>();
  const frias: (FilaFria & { dias_sin_venta: number; valor: number })[] = [];
  for (const f of filas) {
    const t = porTienda.get(f.tienda) ?? { ...vacio(), tramos: TRAMOS_FRIAS.map(() => 0), sin_fecha: 0 };
    const clave = `${f.tienda}\u0000${f.categoria}`;
    const c = porCategoria.get(clave) ?? { ...vacio(), tienda: f.tienda, categoria: f.categoria };
    const valor = f.precio * f.unidades;
    const sin = diasSinVenta(f);
    for (const g of [t, c]) { g.piezas += 1; g.unidades += f.unidades; g.valor += valor; }
    if (sin === null) t.sin_fecha += 1;
    else if (sin >= umbral) {
      const edad = f.dias_llegada ?? sin;
      for (const g of [t, c]) { g.frias += 1; g.unidades_frias += f.unidades; g.valor_frias += valor; g.suma_dias += edad; g.dias_max = Math.max(g.dias_max, edad); }
      t.tramos[TRAMOS_FRIAS.findIndex(([a, b]) => edad >= a && edad <= b)] += 1;
      frias.push({ ...f, dias_sin_venta: sin, valor });
    }
    porTienda.set(f.tienda, t);
    porCategoria.set(clave, c);
  }
  const fin = <G extends Grupo>({ suma_dias, ...g }: G) => ({ ...g, dias_promedio: g.frias ? suma_dias / g.frias : null });
  const orden = Object.keys(TIENDAS);
  return {
    tiendas: [...porTienda.entries()].sort(([a], [b]) => orden.indexOf(a) - orden.indexOf(b))
      .map(([tienda, { tramos, ...g }]) => ({ tienda, nombre: TIENDAS[tienda as Tienda]?.nombre ?? tienda, ...fin(g),
        tramos: TRAMOS_FRIAS.map(([, , nombre], i) => ({ nombre, piezas: tramos[i] })) })),
    categorias: [...porCategoria.values()].map(fin).filter((c) => c.frias > 0)
      .sort((a, b) => orden.indexOf(a.tienda) - orden.indexOf(b.tienda) || b.valor_frias - a.valor_frias || a.categoria.localeCompare(b.categoria)),
    lista: frias.sort((a, b) => b.valor - a.valor || b.dias_sin_venta - a.dias_sin_venta || a.codigo.localeCompare(b.codigo)).slice(0, TOPE_LISTA_FRIAS)
      .map(({ tienda, id, codigo, nombre, categoria, precio, unidades, valor, dias_llegada, dias_sin_venta }) =>
        ({ tienda, id, codigo, nombre, categoria, precio, unidades, valor, dias_llegada, dias_sin_venta })),
  };
}

/* ---------- el endpoint ---------- */

export async function reporteFrias(url: URL, env: Env, ahora = Date.now()): Promise<Response> {
  const pedida = url.searchParams.get('tienda') ?? '';
  if (pedida && !esTienda(pedida)) return json({ error: 'Tienda invalida.' }, 400);
  const crudo = url.searchParams.get('umbral');
  const umbral = crudo === null || crudo === '' ? UMBRAL_FRIAS : Number(crudo);
  if (!Number.isInteger(umbral) || umbral < 1 || umbral > 365) return json({ error: 'El umbral es de 1 a 365 días.' }, 400);
  const conLlegada = await hayLlegadaSucursal(env);
  const llegadaSuc = conLlegada ? 'coalesce(e.llegada_en, e.actualizado_en)' : 'e.actualizado_en';
  const diasDesde = (col: string) => `case when julianday(${col}) is null then null
    else max(0, cast(julianday(?1) - julianday(substr(datetime(${col}, '-6 hours'), 1, 10)) as integer)) end`;
  const pieza = `p.propietario = 'dolaron' and p.sin_inventario = 0 and p.destino = 'etiqueta' and p.codigo is not null and p.codigo <> ''
    and p.estado_fisico <> 'caducado'`;
  const soloUna = pedida ? (pedida === TIENDA_CENTRAL ? 'soledad' : 'sucursal') : '';
  // Ventas: UNA pasada agrupada por tienda y pieza (venta_lineas no tiene índice por pieza). Las piezas: Soledad + cada sucursal.
  const { results } = await env.DB.prepare(
    `with uv as materialized (
       select v.tienda as t, l.producto_id as pid, max(v.creado_en) as u from ventas v join venta_lineas l on l.venta_id = v.id
       where v.cancelada = 0 and l.producto_id is not null and l.cantidad > l.cancelada_cantidad ${pedida ? 'and v.tienda = ?2' : ''} group by 1, 2
       union all
       select '${TIENDA_CENTRAL}', producto_id, max(recibido_en) from ml_ventas where estado = 'descontada' and descontado > 0 group by 2),
     ult as (select t, pid, max(u) as u from uv group by t, pid),
     ex as (
       ${soloUna === 'sucursal' ? '' : `select '${TIENDA_CENTRAL}' as t, p.id as pid, p.stock as u, p.creado_en as llegada from productos p where p.stock > 0 and ${pieza}`}
       ${soloUna ? '' : 'union all'}
       ${soloUna === 'soledad' ? '' : `select e.tienda as t, e.producto_id as pid, e.unidades as u, ${llegadaSuc} as llegada from existencia_tienda e join productos p on p.id = e.producto_id
         where e.unidades > 0 and ${pieza} ${pedida ? 'and e.tienda = ?2' : ''}`})
     select ex.t as tienda, p.id, p.codigo, p.nombre, coalesce(nullif(p.categoria, ''), 'sin categoria') as categoria, p.precio, ex.u as unidades,
       ${diasDesde('ex.llegada')} as dias_llegada, ${diasDesde('ult.u')} as dias_venta
     from ex join productos p on p.id = ex.pid left join ult on ult.t = ex.t and ult.pid = ex.pid`,
  ).bind(hoyTienda(ahora), ...(pedida ? [pedida] : [])).all<FilaFria>();
  return json({ umbral, umbrales: UMBRALES_FRIAS, tienda: pedida, hoy: hoyTienda(ahora), llegada_aproximada: !conLlegada, ...armarFrias(results, umbral) });
}
