/**
 * Avisos a la tienda por un apartado (Issue #800, R7 de #793). En línea se vende la mercancía de cualquier tienda y el cliente recoge donde
 * elija: cuando alguien que no es el mostrador de la tienda donde está la pieza la aparta, esa tienda lo ve en /avisos y en el contador de
 * su caja. Las cuatro listas salen del estado de los renglones (`pedido_lineas`), sin tabla de avisos aparte:
 *   por separar  → la pieza está en esta tienda, apartada por otro, y nadie la ha apartado físicamente;
 *   por mandar   → separada, con dinero registrado, y esta tienda no es donde se recoge;
 *   por llegar   → otra tienda ya la mandó hacia esta;
 *   por regresar → el pedido se canceló o venció con la pieza ya separada: falta devolverla al piso.
 * Cada lista se cierra con un toque a nombre de quien lo hace; la transición se condiciona en SQL, así que dos toques a la vez cuentan uno.
 */
import { TIENDAS, esTienda } from './cuentas.ts';
import { pushATienda } from './push.ts';

export const nombreTienda = (clave: string) => esTienda(clave) ? TIENDAS[clave].nombre : clave;

/** Pedido que todavía tiene piezas por entregar: un apartado, o un envío ya liquidado al que aún no se le pone guía. */
export const ACTIVO = `(p.estado = 'apartado' or (p.estado = 'vendido' and p.entrega = 'envio' and p.guia = ''))`;
/** El pedido tiene dinero registrado (anticipo o abono): solo entonces se manda una pieza a otra tienda. */
export const CON_DINERO = `(p.anticipo > 0 or p.saldo > 0 or p.liquidado_en is not null)`;
/** Una compra en línea (#1118) se separa solo con el pago aprobado: sin pagar puede desaparecer en 30 minutos. */
const PAGO_VISTO = `(p.vendedora <> 'en-linea' or exists (select 1 from pagos_en_linea g where g.pedido_id = p.id and g.estado in ('por_confirmar', 'aplicado')))`;

const DIAS_REGRESAR = 60;
const LISTAS = {
  por_separar: `${ACTIVO} and l.separada_en is null and ${PAGO_VISTO}`,
  por_mandar: `${ACTIVO} and l.separada_en is not null and l.enviada_en is null and l.tienda <> p.recoge_en and ${CON_DINERO}`,
  por_llegar: `l.enviada_en is not null and l.llego_en is null`,
  // ponytail: solo los de los últimos 60 días; un apartado cancelado hace más ya no se atiende desde aquí. Mejora: índice por tienda y estado.
  por_regresar: `p.estado in ('cancelado', 'vencido') and p.actualizado_en >= ? and l.separada_en is not null and l.regresada_en is null
    and (l.enviada_en is null or l.llego_en is not null)`,
} as const;

interface FilaAviso {
  folio: number; cliente: string; telefono: string; recoge_en: string; vendedora: string; canal: string | null; producto_id: string; cantidad: number;
  tienda: string; enviada_desde: string | null; codigo: string; nombre: string; en_linea: number;
}

/**
 * Las cuatro listas de las tiendas dadas (claves de TIENDAS: seguras para el SQL). #1118: cada fila de por separar dice si es una compra en
 * línea pagada y por confirmar (`en_linea`: «Pagado en línea» y «No la encuentro») y, solo entonces, el WhatsApp del cliente.
 */
export async function avisosDePedidos(env: Env, tiendas: readonly string[]) {
  const donde = `l.tienda in (${tiendas.filter(esTienda).map((t) => `'${t}'`).join(', ') || "''"})`;
  const desde = new Date(Date.now() - DIAS_REGRESAR * 86_400_000).toISOString();
  const leer = async (condicion: string) => (await env.DB.prepare(
    `select p.folio, p.cliente, p.telefono, p.recoge_en, p.vendedora, u.nombre as canal, l.producto_id, l.cantidad, l.tienda, l.enviada_desde, pr.codigo, pr.nombre,
       p.vendedora = 'en-linea' and exists (select 1 from pagos_en_linea g where g.pedido_id = p.id and g.estado = 'por_confirmar') as en_linea
     from pedido_lineas l join pedidos p on p.id = l.pedido_id join productos pr on pr.id = l.producto_id
       left join usuarios u on u.correo = p.vendedora
     where ${donde} and ${condicion} order by p.folio, pr.nombre limit 100`,
  ).bind(...(condicion.includes('?') ? [desde] : [])).all<FilaAviso>()).results.map((f) => ({
    folio: f.folio, producto_id: f.producto_id, codigo: f.codigo, nombre: f.nombre, cantidad: f.cantidad, cliente: f.cliente,
    canal: f.vendedora === 'portal' ? 'Portal' : f.vendedora === 'whatsapp' ? 'WhatsApp' : f.canal || 'Tienda',
    tienda: f.tienda, tienda_nombre: nombreTienda(f.tienda), recoge_en: f.recoge_en, recoge_en_nombre: nombreTienda(f.recoge_en),
    desde: f.enviada_desde, desde_nombre: f.enviada_desde ? nombreTienda(f.enviada_desde) : null,
    ...(condicion === LISTAS.por_separar ? { en_linea: !!f.en_linea, ...(f.en_linea ? { telefono: f.telefono } : {}) } : {}),
  }));
  const [por_separar, por_mandar, por_llegar, por_regresar] = await Promise.all(Object.values(LISTAS).map(leer));
  return { por_separar, por_mandar, por_llegar, por_regresar };
}

export type Accion = 'separar' | 'mandar' | 'llego' | 'regreso';
export const ACCIONES: readonly string[] = ['separar', 'mandar', 'llego', 'regreso'];

/**
 * Cierra un aviso con un toque. `tienda` = la de la terminal ('' = el dueño, que puede marcar en cualquier tienda). El renglón se
 * identifica por folio y pieza. Devuelve: 'ok', 'no_existe' o 'ya' (otra persona lo marcó antes, o ya no aplica).
 */
export async function marcarRenglon(env: Env, folio: number, productoId: string, accion: Accion, quien: string, tienda: string, ahora = new Date().toISOString()):
  Promise<'ok' | 'no_existe' | 'ya'> {
  const renglon = await env.DB.prepare('select l.pedido_id from pedido_lineas l join pedidos p on p.id = l.pedido_id where p.folio = ? and l.producto_id = ?')
    .bind(folio, productoId).first<{ pedido_id: string }>();
  if (!renglon) return 'no_existe';
  // ?1 pedido, ?2 pieza, ?3 hora, ?4 tienda de la terminal ('' = cualquiera), ?5 quien. La condición es la misma para la sentencia
  // que marca y para la que sube `revision`, y se evalúa en SQL dentro del batch: no depende de lo leído antes.
  const enTienda = `(?4 = '' or l.tienda = ?4)`;
  const condicion = {
    separar: `${ACTIVO} and l.separada_en is null and ${PAGO_VISTO} and ${enTienda}`,
    mandar: `${ACTIVO} and l.separada_en is not null and l.enviada_en is null and l.tienda <> p.recoge_en and ${CON_DINERO} and ${enTienda}`,
    llego: `l.enviada_en is not null and l.llego_en is null and ${enTienda}`,
    regreso: `p.estado in ('cancelado', 'vencido') and l.separada_en is not null and l.regresada_en is null
      and (l.enviada_en is null or l.llego_en is not null) and ${enTienda}`,
  }[accion];
  const aplica = `exists (select 1 from pedido_lineas l join pedidos p on p.id = l.pedido_id where l.pedido_id = ?1 and l.producto_id = ?2 and ${condicion})`;
  const poner = {
    separar: 'separada_en = ?3, separada_por = ?5',
    // La pieza pasa a pertenecer a la tienda destino: si el pedido se cancela en el camino, la unidad regresa a su existencia.
    mandar: 'enviada_en = ?3, enviada_por = ?5, enviada_desde = tienda, tienda = (select recoge_en from pedidos where id = pedido_lineas.pedido_id)',
    llego: 'llego_en = ?3, llego_por = ?5',
    regreso: 'regresada_en = ?3, regresada_por = ?5',
  }[accion];
  const marca = env.DB.prepare(`update pedido_lineas set ${poner} where pedido_id = ?1 and producto_id = ?2 and ${aplica}`)
    .bind(renglon.pedido_id, productoId, ahora, tienda, quien);
  // Mandar cambia `revision`: un cobro que ya leyó el pedido (y creyó la pieza en la tienda) aborta en lugar de entregar lo que viaja.
  const sentencias = accion === 'mandar'
    ? [env.DB.prepare(`update pedidos set revision = revision + 1 where id = ?1 and ${aplica}`).bind(renglon.pedido_id, productoId, ahora, tienda), marca]
    : [marca];
  const resultados = await env.DB.batch(sentencias);
  return resultados.at(-1)!.meta.changes ? 'ok' : 'ya';
}

/** Un push a cada tienda (a sus cuentas con notificaciones y a los dueños); al tocarlo abre `ruta`. Un fallo se registra y nada más. */
export async function avisarTiendas(env: Env, avisos: { tienda: string; titulo: string; cuerpo: string; ruta: string }[]): Promise<void> {
  try {
    // Un push por tienda y pedido, aunque sean varias piezas.
    const unicos = new Map(avisos.map((a) => [`${a.tienda}|${a.cuerpo}`, a]));
    await Promise.all([...unicos.values()].map((a) => pushATienda(env, a.tienda, a.titulo, a.cuerpo, { ruta: a.ruta })));
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso a la tienda fallido', error: String(error) }));
  }
}

/** «Pieza por separar» a cada tienda que tiene piezas del pedido, con cuáles son (#1291): un push por tienda, con las tres primeras. Nunca lanza. */
export async function avisarSeparar(env: Env, folio: number, recogeEn: string, piezas: { tienda: string; producto_id: string; cantidad: number }[],
  { titulo = 'Pieza por separar', extra = '' } = {}): Promise<void> {
  if (!piezas.length) return;
  try {
    const { results } = await env.DB.prepare('select id, codigo, nombre from productos where id in (select value from json_each(?))')
      .bind(JSON.stringify(piezas.map((p) => p.producto_id))).all<{ id: string; codigo: string; nombre: string }>();
    const datos = new Map(results.map((p) => [p.id, `${p.codigo} · ${p.nombre}`]));
    await avisarTiendas(env, [...new Set(piezas.map((p) => p.tienda))].map((tienda) => {
      const suyas = piezas.filter((p) => p.tienda === tienda).map((p) => `${datos.get(p.producto_id)}${p.cantidad > 1 ? ` (${p.cantidad} piezas)` : ''}`);
      const cuales = suyas.slice(0, 3).join(', ') + (suyas.length > 3 ? ` y ${suyas.length - 3} más` : '');
      return { tienda, titulo, ruta: `/avisos?ver=P-${folio}`, cuerpo: `Separa ${cuales} para el pedido P-${folio}. Se recoge en ${nombreTienda(recogeEn)}.${extra}` };
    }));
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso de pieza por separar fallido', error: String(error) }));
  }
}

/**
 * #1161: al marcar «Ya llegó» la última pieza que faltaba de un apartado para recoger (no en línea: ese avisa al cliente por su cuenta),
 * push a la tienda donde se recoge para que le avise al cliente desde Pedidos («WhatsApp: ya llegó a la tienda»). Sin datos del cliente.
 * Nunca lanza.
 */
export async function avisarCompleto(env: Env, folio: number): Promise<void> {
  try {
    const p = await env.DB.prepare(`select p.recoge_en from pedidos p where p.folio = ? and p.estado = 'apartado' and p.entrega = 'tienda'
        and p.vendedora <> 'en-linea'
        and not exists (select 1 from pedido_lineas l where l.pedido_id = p.id and (l.tienda <> p.recoge_en or (l.enviada_en is not null and l.llego_en is null)))`)
      .bind(folio).first<{ recoge_en: string }>();
    if (!p) return;
    await pushATienda(env, p.recoge_en, 'Apartado completo', `P-${folio} ya tiene todas sus piezas en ${nombreTienda(p.recoge_en)}: avísale al cliente.`,
      { ruta: `/avisos?ver=P-${folio}`, gerencia: false });
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso de apartado completo fallido', error: String(error) }));
  }
}
