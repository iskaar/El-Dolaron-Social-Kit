/**
 * Aviso a gerencia por cada venta con un renglón «Sin etiqueta» (#947, regla de Isaac del 26/12/2026: siempre avisa, sin monto mínimo ni aprobación).
 * Esa pieza la describe y le pone precio quien cobra (#880). Solo lee lo que ya quedó en la venta: no guarda nada nuevo ni toca dinero o existencia.
 * Una venta cobrada sin red avisa al sincronizar, que es cuando el servidor la registra; un reintento no vuelve a avisar.
 */
import { enviarAviso } from './avisos.ts';
import { TIENDAS, esTienda } from './cuentas.ts';
import { LIBRE_ID } from '../public/venta.js';

const DIAS_LISTA = 7;
const pesos = (centavos: number) => `$${(centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
/** Lo que escribió la caja, sin el «Sin etiqueta: » que le antepone el servidor. */
const queEs = (nombre: string) => nombre.replace(/^Sin etiqueta: /, '');
const nombreDe = (tienda: string) => (esTienda(tienda) ? TIENDAS[tienda].nombre : tienda);

/** Después de responder: un aviso por venta (celular o correo) con lo que se cobró, su precio, la caja y la tienda. */
export async function avisarSinEtiqueta(env: Env, request: Request, ventaId: string): Promise<void> {
  const { results } = await env.DB.prepare(`select l.nombre, l.precio, l.cantidad, v.caja, v.tienda from venta_lineas l join ventas v on v.id = l.venta_id
    where l.venta_id = ? and l.producto_id = ? order by l.id`).bind(ventaId, LIBRE_ID)
    .all<{ nombre: string; precio: number; cantidad: number; caja: string; tienda: string }>();
  if (!results.length) return;
  const piezas = results.map((r) => `${r.cantidad > 1 ? `${r.cantidad} × ` : ''}${queEs(r.nombre)} ${pesos(r.precio)}`).join('; ');
  const donde = [results[0].caja, nombreDe(results[0].tienda)].filter(Boolean).join(', ');
  await enviarAviso(env, request, 'Venta sin etiqueta', `Se cobró sin etiqueta${donde ? ` (${donde})` : ''}: ${piezas}. El precio lo escribió quien cobró.`,
    { frase: 'Revísala en', ruta: '/avisos?ver=sinetiqueta' });
}

/** GET /api/ventas-sin-etiqueta — lo cobrado así en los últimos días, para /avisos (solo gerencia por la regla de `permiso()`). Solo lectura. */
export async function listarSinEtiqueta(env: Env): Promise<Response> {
  const desde = new Date(Date.now() - DIAS_LISTA * 86_400_000).toISOString();
  const { results } = await env.DB.prepare(
    `select l.id, l.venta_id, l.nombre, l.precio, l.cantidad, l.cancelada_cantidad as devueltas, v.caja, v.tienda, v.cajero, v.creado_en, coalesce(v.cancelada, 0) as cancelada
     from ventas v join venta_lineas l on l.venta_id = v.id
     where v.creado_en >= ? and l.producto_id = ?
       and not exists (select 1 from avisos_vistos s where s.clave = 'sin-etiqueta:' || l.id) order by v.creado_en desc, l.id limit 200`,
  ).bind(desde, LIBRE_ID).all<{ nombre: string; tienda: string; cancelada: number; [k: string]: unknown }>();
  return json(results.map((f) => ({ ...f, clave: `sin-etiqueta:${f.id}`, nombre: queEs(f.nombre), cancelada: f.cancelada === 1, tienda_nombre: nombreDe(f.tienda) })));
}
