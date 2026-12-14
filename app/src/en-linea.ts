/**
 * Pago con tarjeta en línea (Issue #1118, diseño en docs/PAGO-EN-LINEA-MERCADO-PAGO.md). Vive en el host público, detrás de su tope
 * por IP. La compra es un pedido más de pedidos.ts con dueño 'en-linea' y 30 minutos para pagar; el estado del pago vive en
 * `pagos_en_linea` (migración 099). Sin los tres secretos de Mercado Pago todo responde 404 (R18).
 * El log nunca lleva teléfono, correo ni dirección del cliente.
 */
import { mpActivo, crearPreferencia } from './mercadopago.ts';
import { CORREO_VALIDO } from './correo-cliente.ts';
import { crearPedidoEnLinea, cancelarEnLinea, telefonoDe, VENDEDORA_EN_LINEA } from './pedidos.ts';

// R15: pedidos sin pagar a la vez por teléfono o por correo, y de todos los invitados. Las piezas por pedido las topa PIEZAS_PORTAL.
const SIN_PAGAR_POR_CLIENTE = 2;
const SIN_PAGAR_EN_TIENDA = 20;

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const invalido = (error: string, campo: string) => json({ error, campo }, 400);
const sinPago = () => json({ error: 'No pudimos abrir el pago. Intenta de nuevo.' }, 502);
const texto = (valor: unknown) => String(valor ?? '').replace(/\s+/g, ' ').trim();

/** La clave del ticket (R16): 32 bytes al azar en base64url, 43 caracteres. */
const claveTicket = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// ponytail: el módulo sesga apenas (2^32 no es múltiplo de 10^6); da igual para el respaldo que se teclea junto al folio.
const claveCorta = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');

/** null = la ruta no es del pago en línea. */
export async function rutaEnLinea(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response | null> {
  if (!url.pathname.startsWith('/api/en-linea/')) return null;
  if (!mpActivo(env)) return json({ error: 'Ruta no encontrada.' }, 404);
  if (url.pathname === '/api/en-linea/comprar')
    return request.method === 'POST' ? comprar(request, env, url, ctx) : json({ error: 'Método no permitido.' }, 405);
  return json({ error: 'Ruta no encontrada.' }, 404);
}

interface Pago { clave: string; url_pago: string; correo: string; esperado: number; estado: string; folio: number; pedido_estado: string }

/**
 * `POST /api/en-linea/comprar { id, codigos, entrega, recoge_en, nombre, telefono, correo, direccion }` → `{ folio, url_pago, ticket }`.
 * Orden (R13): topes → pedido (existencia −1 en su batch) → renglón del pago → preferencia de Mercado Pago → su URL. El monto sale de los
 * renglones del pedido en D1 (R1). El reintento con el mismo `id` y teléfono devuelve lo mismo, o sigue donde se quedó un intento roto.
 */
async function comprar(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const c = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return json({ error: 'Pedido inválido.' }, 400);
  const id = String(c.id ?? '');
  const nombre = texto(c.nombre);
  if (!nombre || nombre.length > 80) return invalido('Escribe tu nombre (hasta 80 letras).', 'nombre');
  const telefono = telefonoDe(c.telefono);
  if (!telefono) return invalido('Tu WhatsApp debe tener 10 dígitos.', 'telefono');
  const correo = String(c.correo ?? '').trim().toLowerCase();
  if (correo.length > 254 || !CORREO_VALIDO.test(correo)) return invalido('Revisa tu correo: ahí te mandamos tu ticket.', 'correo');
  const envio = c.entrega === 'envio';
  const direccion = texto(c.direccion);
  if (envio && (direccion.length < 15 || direccion.length > 300))
    return invalido('Escribe la dirección completa del envío: calle, número, colonia, ciudad y código postal.', 'direccion');
  if (!envio && direccion) return invalido('La dirección solo se pide para envío.', 'direccion');

  const leerPago = () => env.DB.prepare(`select g.clave, g.url_pago, g.correo, g.esperado, g.estado, p.folio, p.estado as pedido_estado
    from pagos_en_linea g join pedidos p on p.id = g.pedido_id
    where g.pedido_id = ? and p.vendedora = ? and p.telefono = ?`).bind(id, VENDEDORA_EN_LINEA, telefono).first<Pago>();
  const respuesta = (g: Pago, status: number) => json({ folio: g.folio, url_pago: g.url_pago, ticket: `/pedido/${g.clave}` }, status);
  // La URL guardada se devuelve mientras sirva: pedido vivo, o pago que ya pasó de `creado` (su ticket sigue valiendo). La de un pedido
  // que venció o se canceló sin pagar no: el reintento sigue y responde 409 como cualquier id gastado.
  const sirve = (g: Pago | null) => !!g?.url_pago && (g.pedido_estado === 'apartado' || g.estado !== 'creado');
  const previo = await leerPago();
  if (sirve(previo)) return respuesta(previo!, 200);

  // Sin pagar = apartado y su pago sigue `creado` (o aún no tiene renglón). El propio `id` no cuenta: es su reintento.
  // ponytail: los topes se leen antes del batch; dos compras a la vez pueden pasarse por una (como el tope del portal).
  const topes = await env.DB.prepare(`select coalesce(sum(p.telefono = ?2 or g.correo = ?3), 0) as suyos, count(*) as todos
    from pedidos p left join pagos_en_linea g on g.pedido_id = p.id
    where p.vendedora = '${VENDEDORA_EN_LINEA}' and p.estado = 'apartado' and coalesce(g.estado, 'creado') = 'creado' and p.id <> ?1`)
    .bind(id, telefono, correo).first<{ suyos: number; todos: number }>();
  if ((topes?.suyos ?? 0) >= SIN_PAGAR_POR_CLIENTE)
    return json({ error: `Ya tienes ${SIN_PAGAR_POR_CLIENTE} pedidos esperando pago. Págalos o espera 30 minutos a que se liberen.` }, 409);
  if ((topes?.todos ?? 0) >= SIN_PAGAR_EN_TIENDA)
    return json({ error: 'Hay muchos pedidos esperando pago. Intenta en unos minutos o regístrate.' }, 409);

  const r = await crearPedidoEnLinea(env, ctx, { id, codigos: c.codigos, cliente: nombre, telefono, entrega: c.entrega, recoge_en: c.recoge_en });
  if (r.status !== 200 && r.status !== 201) return r;   // 400/404/409 de siempre (con no_disponibles), o un id de otro pedido
  const { pedido } = await r.json() as { pedido: { estado: string; vence_en: string } };
  // El reintento de un pedido que ya se canceló (Mercado Pago no respondió) o venció no abre otro pago: el navegador empieza con otro id.
  if (pedido.estado !== 'apartado' || pedido.vence_en <= new Date().toISOString())
    return json({ error: 'Este pedido ya no está vigente. Vuelve a intentarlo.' }, 409);

  const ahora = new Date().toISOString();
  await env.DB.prepare(`insert or ignore into pagos_en_linea (pedido_id, clave, clave_corta, correo, direccion, esperado, estado, creado_en, actualizado_en)
    select p.id, ?2, ?3, ?4, ?5, p.envio + (select sum(l.precio * l.cantidad) from pedido_lineas l where l.pedido_id = p.id), 'creado', ?6, ?6
    from pedidos p where p.id = ?1`).bind(id, claveTicket(), claveCorta(), correo, envio ? direccion : '', ahora).run();
  const g = (await leerPago())!;
  if (sirve(g)) return respuesta(g, 200);   // otro intento con el mismo id terminó primero

  const pref = await crearPreferencia(env, {
    pedidoId: id, folio: g.folio, total: g.esperado, correo: g.correo, vence: pedido.vence_en,
    urlTicket: `${url.origin}/pedido/${g.clave}`, urlAviso: `${url.origin}/api/mp/notificaciones/${env.MP_RUTA_NOTIFICACIONES}`,
  });
  if (!pref) {
    // Review Focus 3: las piezas vuelven al catálogo ahora, no en 30 minutos. Si otro intento con el mismo id ya guardó su URL, no se
    // cancela (lo impide el SQL) y esta respuesta es la de ese intento.
    if (await cancelarEnLinea(env, ctx, id)) return sinPago();
    const ganador = await leerPago();
    return sirve(ganador) ? respuesta(ganador!, 200) : sinPago();
  }
  // Solo sobre un pedido vivo: si otro intento con el mismo id ya lo canceló mientras esperábamos, esta URL no se guarda ni se da.
  const guardada = await env.DB.prepare(`update pagos_en_linea set preferencia_id = ?1, url_pago = ?2, actualizado_en = ?3 where pedido_id = ?4 and url_pago = ''
    and exists (select 1 from pedidos where id = ?4 and estado = 'apartado')`).bind(pref.id, pref.url, new Date().toISOString(), id).run();
  if (guardada.meta.changes) return respuesta((await leerPago())!, r.status);
  const ganador = await leerPago();
  return ganador?.url_pago && ganador.pedido_estado === 'apartado' ? respuesta(ganador, 200) : sinPago();
}
