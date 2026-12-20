/**
 * Aprobar lo que se captura en entrenamiento (Issue #1075, migración 097). Solo gerencia: `permiso()` lo cierra por ruta y cada handler lo repite.
 *
 *  - GET  /api/aprobaciones: piezas nuevas por aprobar (`productos.por_aprobar = 1`) y «+N» por aprobar (`etiquetas_deuda.por_aprobar = 1`).
 *  - POST /api/aprobaciones/piezas/:id/aprobar: la pieza sale de la retención y de «por revisar»; su etiqueta sale por el camino normal.
 *  - POST /api/aprobaciones/sumas/:folio/aprobar: la deuda de etiquetas del «+N» sale por el camino normal de deudas.
 *  - POST /api/aprobaciones/sumas/:folio/deshacer: resta las N piezas con ajuste auditado y borra la deuda, en un solo lote.
 *
 * Corregir antes de aprobar y descartar usan lo que ya existe en Revisar (ficha, PATCH y DELETE de /api/borradores/:id).
 * Cada escritura lleva sus precondiciones EN la sentencia: un lote no protege lecturas anteriores y cero filas no lo aborta (por eso `changes()`).
 */
import { leerUsuario } from './cuentas.ts';
import { conciliarSeguro } from './mercadolibre.ts';
import { soltarSumaRetenida } from './upc-inventario.ts';

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const LIMITE = 2000;   // #1093: el mismo tope que la cola de Revisar; con 200 (las más viejas) lo recién capturado quedaba fuera y no se encontraba

async function listar(env: Env): Promise<Response> {
  const { results: piezas } = await env.DB.prepare(
    `select id, codigo, nombre, marca, talla, categoria, precio, precio_lista, precio_sugerido, estado_fisico, estado_analisis, destino, stock, upc, capturado_por, creado_en,
       foto_key <> '' as tiene_foto
     from productos where por_aprobar = 1 and estado_analisis <> 'descartado' and propietario = 'dolaron'
     order by creado_en, rowid limit ${LIMITE}`).all();
  // Las sumas sobre una pieza que aún espera su aprobación salen con la pieza (aprobarPieza): aquí solo las de piezas ya aprobadas.
  const { results: sumas } = await env.DB.prepare(
    `select d.id, d.producto_id, d.copias, d.creado_en, d.reclamada_en <> '' as reclamada, a.ajustado_por as capturado_por,
       p.codigo, p.nombre, p.marca, p.upc, p.talla, p.categoria, p.estado_fisico, p.stock
     from etiquetas_deuda d join productos p on p.id = d.producto_id join conteo_ajustes a on a.id = d.id
     where d.por_aprobar = 1 and d.reimpresion = 0 and p.por_aprobar = 0 and p.propietario = 'dolaron'
     order by d.creado_en limit ${LIMITE}`).all();
  return json({ piezas, sumas, conteo: piezas.length + sumas.length });
}

async function aprobarPieza(env: Env, id: string, correo: string): Promise<Response> {
  const ahora = new Date().toISOString();
  const [aprobada] = await env.DB.batch([
    env.DB.prepare(`update productos set por_aprobar = 0, por_revisar = 0, actualizado_en = ?, modificado_por = ?
      where id = ? and por_aprobar = 1 and estado_analisis = 'listo' and propietario = 'dolaron'`).bind(ahora, correo, id),
    // Sus «+N» sin aprobar salen con ella: la etiqueta normal ya trae la existencia con esas unidades. changes(): solo si la pieza se aprobó en este lote.
    env.DB.prepare(`update etiquetas_deuda set por_aprobar = 0 where producto_id = ? and por_aprobar = 1 and changes() = 1`).bind(id),
    soltarSumaRetenida(env, id),
  ]);
  if (aprobada.meta.changes) return json({ id, aprobada: true });
  const fila = await env.DB.prepare(`select por_aprobar, estado_analisis from productos where id = ? and propietario = 'dolaron'`)
    .bind(id).first<{ por_aprobar: number; estado_analisis: string }>();
  if (!fila || fila.estado_analisis === 'descartado') return json({ error: 'La pieza no existe o ya se descartó.' }, 404);
  if (!fila.por_aprobar) return json({ id, aprobada: true, ya: true });   // reintento
  return json({ error: 'La pieza aún no está lista (falta nombre o precio): corrígela en Revisar y vuelve a aprobarla.' }, 409);
}

async function aprobarSuma(env: Env, folio: string): Promise<Response> {
  const producto = await env.DB.prepare('select producto_id from etiquetas_deuda where id = ?').bind(folio).first<{ producto_id: string }>();   // solo para soltar la espera de su etiqueta; la aprobación lleva sus propias precondiciones
  const [{ meta }] = await env.DB.batch([
    env.DB.prepare(`update etiquetas_deuda set por_aprobar = 0
      where id = ? and por_aprobar = 1 and reimpresion = 0
        and exists (select 1 from productos p where p.id = etiquetas_deuda.producto_id and p.por_aprobar = 0)`).bind(folio),
    soltarSumaRetenida(env, producto?.producto_id ?? ''),
  ]);
  if (meta.changes) return json({ id: folio, aprobada: true });
  const deuda = await env.DB.prepare(`select d.por_aprobar, p.por_aprobar as pieza_por_aprobar from etiquetas_deuda d join productos p on p.id = d.producto_id where d.id = ?`)
    .bind(folio).first<{ por_aprobar: number; pieza_por_aprobar: number }>();
  if (!deuda) {
    const deshecha = await env.DB.prepare('select 1 as x from conteo_ajustes where id = ?').bind(`${folio}:deshacer`).first();
    return json({ error: deshecha ? 'Esa suma ya se deshizo.' : 'La suma no existe.' }, deshecha ? 409 : 404);
  }
  if (!deuda.por_aprobar) return json({ id: folio, aprobada: true, ya: true });   // reintento
  return json({ error: 'La pieza de esta suma aún está por aprobar: apruébala primero.' }, 409);
}

async function deshacerSuma(env: Env, ctx: ExecutionContext, folio: string, correo: string): Promise<Response> {
  const folioAjuste = `${folio}:deshacer`;   // determinista: reintentar el mismo deshacer no resta dos veces
  const hecho = () => env.DB.prepare('select producto_id, despues from conteo_ajustes where id = ?').bind(folioAjuste).first<{ producto_id: string; despues: number }>();
  const previo = await hecho();
  if (previo) return json({ id: folio, deshecha: true, ya: true, stock: previo.despues });
  const producto = await env.DB.prepare('select producto_id from etiquetas_deuda where id = ?').bind(folio).first<{ producto_id: string }>();
  const ahora = new Date().toISOString();
  // La suma aún se puede deshacer: sin aprobar, sin reclamar por ninguna pantalla y sin ser reimpresión.
  const deuda = (columna: string) => `(select d.${columna} from etiquetas_deuda d where d.id = ?1 and d.por_aprobar = 1 and d.reclamada_en = '' and d.reimpresion = 0)`;
  await env.DB.batch([
    // Cero filas no aborta el lote: lo que falte (deuda, existencia suficiente, folio nuevo) deja esta sentencia sin efecto y las siguientes se ven sin él.
    env.DB.prepare(`update productos set stock = stock - ${deuda('copias')}, actualizado_en = ?2
      where id = ${deuda('producto_id')} and propietario = 'dolaron' and sin_inventario = 0 and estado_analisis <> 'descartado'
        and stock >= ${deuda('copias')} and not exists (select 1 from conteo_ajustes where id = ?3)`).bind(folio, ahora, folioAjuste),
    env.DB.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en)
      select ?1, p.id, coalesce(p.codigo, ''), p.nombre, 'correccion', d.copias, p.stock + d.copias, p.stock, ?2, ?3
      from productos p join etiquetas_deuda d on d.producto_id = p.id where d.id = ?4 and p.actualizado_en = ?3 and changes() = 1`)
      .bind(folioAjuste, correo, ahora, folio),
    env.DB.prepare(`delete from etiquetas_deuda where id = ? and por_aprobar = 1 and reclamada_en = '' and exists (select 1 from conteo_ajustes where id = ?)`)
      .bind(folio, folioAjuste),
    soltarSumaRetenida(env, producto?.producto_id ?? ''),
  ]);
  const ajuste = await hecho();
  if (ajuste) {
    ctx.waitUntil(conciliarSeguro(env, { productoIds: [ajuste.producto_id] }));
    return json({ id: folio, deshecha: true, stock: ajuste.despues });
  }
  const deudaAhora = await env.DB.prepare('select copias, por_aprobar, reclamada_en, reimpresion, producto_id from etiquetas_deuda where id = ?')
    .bind(folio).first<{ copias: number; por_aprobar: number; reclamada_en: string; reimpresion: number; producto_id: string }>();
  if (!deudaAhora) return json({ error: 'La suma no existe.' }, 404);
  if (!deudaAhora.por_aprobar || deudaAhora.reimpresion) return json({ error: 'Esa suma ya se aprobó: no se deshace desde aquí. Ajusta la existencia a mano.' }, 409);
  if (deudaAhora.reclamada_en) return json({ error: 'Una pantalla ya reclamó esa etiqueta: no se deshace. Ajusta la existencia a mano.' }, 409);
  const pieza = await env.DB.prepare('select stock from productos where id = ?').bind(deudaAhora.producto_id).first<{ stock: number }>();
  return json({ error: `Ya no hay existencia suficiente para deshacer la suma (hay ${pieza?.stock ?? 0}, se sumaron ${deudaAhora.copias}). Ajusta la existencia a mano.`, stock: pieza?.stock ?? 0 }, 409);
}

export async function rutaAprobaciones(request: Request, env: Env, ctx: ExecutionContext, pathname: string, correo: string): Promise<Response> {
  const usuario = await leerUsuario(env, correo);
  if (!usuario?.activo || !usuario.roles.includes('dueno')) return json({ error: 'Solo gerencia aprueba lo capturado en entrenamiento.' }, 403);
  if (pathname === '/api/aprobaciones') return request.method === 'GET' ? listar(env) : json({ error: 'Método no permitido.' }, 405);
  const m = /^\/api\/aprobaciones\/(piezas|sumas)\/([0-9a-f-]{36})\/(aprobar|deshacer)$/i.exec(pathname);
  if (!m) return json({ error: 'Ruta no encontrada.' }, 404);
  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  const id = m[2];
  if (m[1] === 'piezas' && m[3] === 'aprobar') return aprobarPieza(env, id, correo);
  if (m[1] === 'sumas' && m[3] === 'aprobar') return aprobarSuma(env, id);
  if (m[1] === 'sumas' && m[3] === 'deshacer') return deshacerSuma(env, ctx, id, correo);
  return json({ error: 'Ruta no encontrada.' }, 404);
}
