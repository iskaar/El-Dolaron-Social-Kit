/**
 * Existencia por tienda (Issue #795, reglas R3 de #793).
 *
 * `productos.stock` es lo que hay físicamente en Soledad; lo que está en una sucursal vive en `existencia_tienda`
 * (migración 077); lo que va en un bulto abierto o cerrado no es de ninguna tienda hasta recibirse. D1 es el único maestro:
 * no hay copia derivada. Todo se escribe dentro del batch de quien llama.
 */
import { TIENDA_CENTRAL, TIENDAS, type Tienda } from './cuentas.ts';

/**
 * Unidades que `delta` mueve de una pieza en una tienda, como sentencias para el batch de quien llama. Un delta negativo que
 * deje la existencia por debajo de cero ABORTA el batch completo: Soledad por el trigger `stock_no_negativo` (migración 006) y una
 * sucursal por `existencia_tienda_no_negativa` (077). Cero filas modificadas no aborta nada en D1, así que la fila de la sucursal se
 * asegura primero: una pieza que nunca llegó queda en 0 y la resta de una venta la aborta en lugar de pasar sin descontar.
 * `soloContable`: la caja ya excluye bandas y botes; las devoluciones los traen y no regresan existencia.
 */
export function sentenciasMover(
  env: Env, tienda: string, productoId: string, delta: number, ahora: string, soloContable = false,
): D1PreparedStatement[] {
  if (tienda === TIENDA_CENTRAL) {
    return [env.DB.prepare(`update productos set stock = stock + ?, actualizado_en = ? where id = ?${soloContable ? ' and sin_inventario = 0' : ''}`)
      .bind(delta, ahora, productoId)];
  }
  return [
    env.DB.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en)
      select id, ?, 0, ? from productos where id = ?${soloContable ? ' and sin_inventario = 0' : ''}
      on conflict (producto_id, tienda) do nothing`).bind(tienda, ahora, productoId),
    env.DB.prepare('update existencia_tienda set unidades = unidades + ?, actualizado_en = ? where producto_id = ? and tienda = ?')
      .bind(delta, ahora, productoId, tienda),
  ];
}

/** El texto de un aborto por existencia insuficiente, de cualquiera de las dos tiendas. */
export const esExistenciaInsuficiente = (error: unknown) => /stock insuficiente|existencia insuficiente/.test(String(error));

/**
 * Condición SQL: la pieza tiene unidades en una sucursal o en un bulto abierto o cerrado (en camino). `col` es la expresión del id
 * de la pieza. Fusión y descarte la usan para bloquearse (R3): borrar o vaciar una pieza con unidades afuera las perdería.
 */
export const fueraDeSoledad = (col: string) => `(exists (select 1 from existencia_tienda e where e.producto_id = ${col} and e.unidades > 0)
  or exists (select 1 from bulto_lineas bl join bultos bu on bu.id = bl.bulto_id
    where bl.producto_id = ${col} and bl.quitada_en is null and bu.estado in ('abierto', 'cerrado')))`;

export const MENSAJE_FUERA_DE_SOLEDAD = 'Tiene unidades en una sucursal o en camino en un bulto: no se puede fusionar ni descartar.';

/** ¿Tiene la pieza unidades fuera de Soledad? Para dar el mensaje claro antes del batch (la condición del batch es la que protege). */
export async function tieneUnidadesFuera(env: Env, productoId: string): Promise<boolean> {
  const fila = await env.DB.prepare(`select ${fueraDeSoledad('?1')} as fuera`).bind(productoId).first<{ fuera: number }>();
  return fila?.fuera === 1;
}

/** Las unidades de una pieza en una sucursal (0 si nunca llegó). */
export async function unidadesEn(env: Env, tienda: string, productoId: string): Promise<number> {
  if (tienda === TIENDA_CENTRAL) {
    return (await env.DB.prepare('select stock from productos where id = ?').bind(productoId).first<{ stock: number }>())?.stock ?? 0;
  }
  return (await env.DB.prepare('select unidades from existencia_tienda where producto_id = ? and tienda = ?').bind(productoId, tienda)
    .first<{ unidades: number }>())?.unidades ?? 0;
}

/**
 * Solo lectura, DESPUÉS de que el batch de una venta abortó por existencia (#819): las piezas del ticket que ya no alcanzan en esa tienda
 * (se suma lo pedido por pieza). No decide nada ni cambia la atomicidad; si la existencia ya se movió otra vez, puede salir vacía.
 */
export async function piezasSinExistencia(
  env: Env, tienda: string, lineas: { producto_id: string; codigo: string; nombre: string; cantidad: number; sinInventario: boolean }[],
): Promise<{ producto_id: string; codigo: string; nombre: string }[]> {
  const pedidas = new Map<string, (typeof lineas)[number] & { total: number }>();
  for (const l of lineas.filter((x) => !x.sinInventario))
    pedidas.set(l.producto_id, { ...l, total: (pedidas.get(l.producto_id)?.total ?? 0) + l.cantidad });
  const faltan = [];
  for (const l of pedidas.values())
    if (await unidadesEn(env, tienda, l.producto_id) < l.total) faltan.push({ producto_id: l.producto_id, codigo: l.codigo, nombre: l.nombre });
  return faltan;
}

/** Las sucursales (todas las tiendas menos la central), en el orden de TIENDAS. Constantes del código: seguras para armar SQL. */
// Función y no constante: cuentas.ts importa (en cadena) este módulo y TIENDAS aún no existe al cargarlo.
export const sucursales = () => (Object.keys(TIENDAS) as Tienda[]).filter((t) => t !== TIENDA_CENTRAL);

/** SQL: unidades de la pieza `col` en todas las sucursales juntas. */
export const enSucursalesSql = (col: string) =>
  `coalesce((select sum(e.unidades) from existencia_tienda e where e.producto_id = ${col}), 0)`;

/** SQL: unidades de la pieza `col` en una sucursal. `tienda` es una clave de TIENDAS (nunca texto del navegador). */
export const enTiendaSql = (col: string, tienda: Tienda) =>
  `coalesce((select e.unidades from existencia_tienda e where e.producto_id = ${col} and e.tienda = '${tienda}'), 0)`;

/** Las líneas de bulto que cuentan como «en camino» (una sola definición para enCaminoSql y folioEnCaminoSql). */
const lineasEnCamino = (col: string) => `from bulto_lineas bl join bultos bu on bu.id = bl.bulto_id
    where bl.producto_id = ${col} and bl.quitada_en is null and bu.estado in ('abierto', 'cerrado')`;

/** SQL: unidades de la pieza `col` en un bulto abierto o cerrado (en camino): no son de ninguna tienda hasta recibirse. */
export const enCaminoSql = (col: string) => `coalesce((select sum(bl.cantidad) ${lineasEnCamino(col)}), 0)`;

/** SQL: el folio del bulto abierto o cerrado en que va la pieza `col` (null si no va en ninguno): para decirle a la caja cuál recibir (#832). */
export const folioEnCaminoSql = (col: string) => `(select bu.folio ${lineasEnCamino(col)} order by bu.creado_en limit 1)`;

/**
 * SQL: la existencia total de la pieza = Soledad + sucursales + en camino (#793). `stock` es la expresión de Soledad (`productos.stock`
 * o `p.stock`); `col` el id de la pieza. Sin sucursales ni bultos vale exactamente `stock`.
 */
export const existenciaTotalSql = (stock: string, col: string) => `(${stock} + ${enSucursalesSql(col)} + ${enCaminoSql(col)})`;

export interface Desglose { soledad: number; sucursales: Record<string, number>; en_camino: number; total: number }

/** El desglose de una pieza: Soledad, cada sucursal (0 si nunca llegó), en camino y total. Solo lectura. */
export async function desglosePieza(env: Env, productoId: string): Promise<Desglose | null> {
  const fila = await env.DB.prepare(`select stock as soledad, ${enCaminoSql('productos.id')} as en_camino,
      ${sucursales().map((t) => `${enTiendaSql('productos.id', t)} as t_${t}`).join(', ')}
    from productos where id = ?`).bind(productoId).first<Record<string, number>>();
  if (!fila) return null;
  const porTienda = Object.fromEntries(sucursales().map((t) => [t, fila[`t_${t}`]]));
  return {
    soledad: fila.soledad, sucursales: porTienda, en_camino: fila.en_camino,
    total: fila.soledad + fila.en_camino + Object.values(porTienda).reduce((s, n) => s + n, 0),
  };
}

/**
 * T3-08 (#1161): ¿ya corrió la migración 121 (`existencia_tienda.llegada_en`)? Mientras no, quien lee la llegada a una sucursal usa
 * `actualizado_en` como antes. Se recuerda por base solo cuando ya existe (antes de correrla se pregunta cada vez: una consulta mínima).
 */
const conLlegada = new WeakSet<object>();
export async function hayLlegadaSucursal(env: Env): Promise<boolean> {
  if (conLlegada.has(env.DB)) return true;
  const fila = await env.DB.prepare(`select count(*) as n from pragma_table_info('existencia_tienda') where name = 'llegada_en'`)
    .first<{ n: number }>().catch(() => null);
  if (fila?.n) conLlegada.add(env.DB);
  return !!fila?.n;
}
