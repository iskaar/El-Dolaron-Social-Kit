/**
 * Traspasos entre tiendas (Issue #1141, parte 1 de 2 de los traspasos; continúa #793 y #800). El personal de una tienda pide una pieza que está en
 * otra, sin apartado y sin dinero; la pieza pasa a ser existencia de quien la pidió y la vende quien la cobre.
 *
 * Lo único nuevo es la SOLICITUD (`traspasos`, migración 101). La pieza que viaja es un bulto de una pieza (bultos.ts): «Ya la mandé» lo crea y
 * lo cierra en un solo batch (la unidad sale del origen), «Ya llegó» lo recibe, y gerencia puede cerrarlo «no llegó» (regresa al origen). «En
 * camino» sale de `bultos`, así que no hay segunda contabilidad de piezas viajando.
 *
 * Estados guardados: pedida → mandada | rechazada | cancelada. Una mandada se lee del bulto: cerrado = en camino, recibido = recibida (también si
 * la caja la escaneó con «recibir pieza», #982), cancelado = no llegó. Nada se reserva al pedir: si el origen la vende primero, «Ya la mandé»
 * responde «ya no hay» y la solicitud se cierra sola. Cada transición se condiciona en SQL dentro del batch (D1 no aborta con cero filas): el
 * bulto de «Ya la mandé» lleva un id nuevo por intento y todo lo demás exige que ESE intento fue quien cambió la solicitud; un reintento no
 * mueve existencia dos veces. La UUID de la solicitud la genera el navegador.
 */
import { TIENDA_CENTRAL, esTienda } from './cuentas.ts';
import { unidadesEn } from './existencias.ts';
import { entrarAlBulto, nuevoFolio, piezaQueViaja, conciliar } from './bultos.ts';
import { avisarTiendas, nombreTienda } from './avisos-pedidos.ts';
import { avisarDueno } from './avisos.ts';
import { esGenerico } from '../public/venta.js';
import { DIAS_TRASPASO_SIN_RESPUESTA, DIAS_TRASPASO_EN_CAMINO, diasDesde } from '../public/bultos-lista.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const DIAS_VISIBLE = 3;   // una solicitud rechazada o que no llegó se sigue viendo 3 días: quien la pidió tiene que enterarse
const MARCA = 'traspaso:';   // `bultos.transicion` de un bulto de traspaso mientras está en camino (el trigger de la migración 101 lo exige)

interface Traspaso {
  id: string; producto_id: string; origen: string; destino: string; cantidad: number; nota: string; estado: string; motivo: string;
  pedido_por: string; pedido_en: string; respondida_por: string | null; respondida_en: string | null; bulto_id: string | null;
  codigo: string; nombre: string; bulto_estado: string | null; folio: string | null; pedido_por_nombre: string; situacion: string;
}

/** Lo que se lee de una solicitud: la pieza, el bulto y su situación (lo que dice la pantalla). */
const LEER = `select t.id, t.producto_id, t.origen, t.destino, t.cantidad, t.nota, t.estado, t.motivo, t.pedido_por, t.pedido_en, t.respondida_por, t.respondida_en,
    t.bulto_id, p.codigo, p.nombre, b.estado as bulto_estado, b.folio, coalesce(nullif(u.nombre, ''), t.pedido_por) as pedido_por_nombre,
    case when t.estado = 'mandada' then (case b.estado when 'recibido' then 'recibida' when 'cancelado' then 'no_llego' else 'en_camino' end) else t.estado end as situacion
  from traspasos t join productos p on p.id = t.producto_id left join bultos b on b.id = t.bulto_id left join usuarios u on u.correo = t.pedido_por`;
const porId = (env: Env, id: string) => env.DB.prepare(`${LEER} where t.id = ?`).bind(id).first<Traspaso>();

const vista = ({ producto_id, id, codigo, nombre, cantidad, nota, origen, destino, situacion, motivo, pedido_por_nombre, pedido_en, respondida_en, folio }: Traspaso) => ({
  id, producto_id, codigo, nombre, cantidad, nota, origen, origen_nombre: nombreTienda(origen), destino, destino_nombre: nombreTienda(destino),
  situacion, motivo, pedido_por_nombre, pedido_en, folio, ...esperando(situacion, pedido_en, respondida_en),
});
/**
 * T3-09 (#1161): cuántos días lleva esperando una solicitud abierta (pedida: desde que se pidió; en camino: desde que se mandó) y si ya pasó
 * su plazo (public/bultos-lista.js). Solo se muestra y se resalta: nada vence solo ni se avisa a nadie.
 */
function esperando(situacion: string, pedidoEn: string, respondidaEn: string | null) {
  if (situacion === 'pedida') { const dias = diasDesde(pedidoEn); return { dias, atrasado: dias >= DIAS_TRASPASO_SIN_RESPUESTA }; }
  if (situacion === 'en_camino') { const dias = diasDesde(respondidaEn); return { dias, atrasado: dias >= DIAS_TRASPASO_EN_CAMINO }; }
  return {};
}

/** Lo que puede hacer `quien` con la solicitud: gerencia, todo; una tienda, lo suyo (el origen responde, el destino cancela y recibe). */
export const ACCIONES = ['mandar', 'no-encuentro', 'no-mando', 'cancelar', 'llego', 'no-llego'] as const;
type Accion = (typeof ACCIONES)[number];
function accionesDe(t: Pick<Traspaso, 'origen' | 'destino' | 'situacion'>, tiendas: readonly string[], gerencia: boolean): Accion[] {
  const origen = gerencia || tiendas.includes(t.origen), destino = gerencia || tiendas.includes(t.destino);
  if (t.situacion === 'pedida') return [...(origen ? ['mandar', 'no-encuentro', 'no-mando'] as const : []), ...(destino ? ['cancelar'] as const : [])];
  if (t.situacion === 'en_camino') return [...(destino ? ['llego'] as const : []), ...(gerencia ? ['no-llego'] as const : [])];
  return [];
}

/**
 * Las solicitudes que ven las tiendas dadas (claves de TIENDAS: seguras para el SQL; gerencia pasa todas) para /api/avisos: las abiertas (pedidas o
 * en camino) y, por unos días, las rechazadas y las que no llegaron. Cada una trae las acciones que esa tienda puede tomar. Sin la migración 101
 * responde [] (nunca rompe /api/avisos).
 */
export async function avisosDeTraspasos(env: Env, tiendas: readonly string[], gerencia: boolean) {
  const en = `(${tiendas.filter(esTienda).map((t) => `'${t}'`).join(', ') || "''"})`;
  const desde = new Date(Date.now() - DIAS_VISIBLE * 86_400_000).toISOString();
  try {
    const { results } = await env.DB.prepare(`${LEER}
      where (t.origen in ${en} or t.destino in ${en})
        and (t.estado = 'pedida' or (t.estado = 'mandada' and (b.estado = 'cerrado' or (b.estado = 'cancelado' and b.cancelado_en >= ?1)))
          or (t.estado = 'rechazada' and t.respondida_en >= ?1))
      order by t.pedido_en, t.id limit 100`).bind(desde).all<Traspaso>();
    return results.map((t) => ({ ...vista(t), acciones: accionesDe(t, tiendas, gerencia) }));
  } catch (error) {
    if (!/no such table/i.test(String(error))) throw error;
    return [];
  }
}

const textoValido = (valor: unknown, max: number): valor is string => typeof valor === 'string' && valor.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(valor);

/** Pedir una pieza que está en otra tienda. El destino es la tienda de la terminal (R1 de #793); solo gerencia puede escoger otro. */
async function pedir(env: Env, ctx: ExecutionContext, c: Record<string, unknown>, correo: string, tienda: string, gerencia: boolean): Promise<Response> {
  const id = String(c.id ?? ''), productoId = String(c.producto_id ?? '');
  const cantidad = c.cantidad === undefined ? 1 : Number(c.cantidad);
  if (!UUID.test(id) || !UUID.test(productoId) || !esTienda(c.origen) || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > 99 || !textoValido(c.nota ?? '', 200))
    return json({ error: 'Solicitud inválida: escoge la pieza y la tienda a la que se la pides (nota de hasta 200 caracteres).' }, 400);
  const origen = c.origen;
  if (c.destino !== undefined && !gerencia && c.destino !== tienda) return json({ error: 'Una terminal solo pide para su propia tienda.' }, 403);
  const destino = gerencia && c.destino !== undefined ? c.destino : tienda;
  if (!esTienda(destino)) return json({ error: 'Esta cuenta no tiene tienda asignada.' }, 403);
  if (origen === destino) return json({ error: 'Esa pieza es de tu propia tienda: no se le pide a ella misma.' }, 400);
  const nota = String(c.nota ?? '').trim();

  const previa = await porId(env, id);
  const repetida = (t: Traspaso) => t.producto_id === productoId && t.origen === origen && t.destino === destino && t.pedido_por === correo
    ? json({ ...vista(t), repetido: true }) : json({ error: 'Ese identificador ya es de otra solicitud.' }, 409);
  if (previa) return repetida(previa);

  const producto = await env.DB.prepare('select codigo, nombre from productos where id = ?').bind(productoId).first<{ codigo: string | null; nombre: string }>();
  if (!producto?.codigo) return json({ error: 'Pieza no encontrada.' }, 404);
  const pieza = await piezaQueViaja(env, producto.codigo);
  if (pieza instanceof Response) return pieza;
  if (cantidad > 1 && !esGenerico(producto.codigo)) return json({ error: 'Una pieza única se pide de una en una.' }, 400);
  const nombre = pieza.nombre || pieza.codigo;
  if (await unidadesEn(env, origen, productoId) < cantidad) return json({ error: `${nombre} ya no está en ${nombreTienda(origen)}: no hay ${cantidad > 1 ? `${cantidad} unidades` : 'existencia'} ahí.` }, 409);

  // Una sola sentencia: la existencia se vuelve a comprobar aquí y el índice único (pieza, destino, pedida) deja una sola abierta aunque lleguen dos a la vez.
  const hay = origen === TIENDA_CENTRAL ? '(select stock from productos where id = ?2)' : `coalesce((select unidades from existencia_tienda where producto_id = ?2 and tienda = ?3), 0)`;
  const r = await env.DB.prepare(`insert into traspasos (id, producto_id, origen, destino, cantidad, nota, pedido_por, pedido_en)
      select ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 where ${hay} >= ?5 on conflict do nothing`)
    .bind(id, productoId, origen, destino, cantidad, nota, correo, new Date().toISOString()).run();
  const guardada = await porId(env, id);
  if (guardada) {
    if (r.meta.changes) {
      ctx.waitUntil(avisarTiendas(env, [{ tienda: origen, titulo: 'Te piden una pieza', ruta: '/avisos?ver=traslados', cuerpo: `Manda ${nombre} (${pieza.codigo}) a ${nombreTienda(destino)}.` }]));
      return json(vista(guardada), 201);
    }
    return repetida(guardada);
  }
  const abierta = await env.DB.prepare(`${LEER} where t.producto_id = ? and t.destino = ? and t.estado = 'pedida'`).bind(productoId, destino).first<Traspaso>();
  if (abierta) return json({ error: `Ya hay una solicitud abierta de ${nombre} para ${nombreTienda(destino)}: espera la respuesta de ${nombreTienda(abierta.origen)}.`, abierta: vista(abierta) }, 409);
  return json({ error: `${nombre} ya no está en ${nombreTienda(origen)}.` }, 409);
}

/** «Ya la mandé»: la unidad sale del origen en un bulto de una pieza, cerrado (en camino). Si ya no hay, la solicitud se cierra sola. */
async function mandar(env: Env, ctx: ExecutionContext, t: Traspaso, correo: string): Promise<Response> {
  const pedidaOtraVez = async () => json({ ...vista((await porId(env, t.id))!), ya_estaba: true });
  if (t.estado === 'mandada') return pedidaOtraVez();
  if (t.estado !== 'pedida') return json({ error: t.estado === 'cancelada' ? 'La tienda que la pidió ya canceló la solicitud.' : 'Esa solicitud ya se cerró.' }, 409);
  const pieza = await piezaQueViaja(env, t.codigo);
  if (pieza instanceof Response) return pieza;

  const cierraSinExistencia = () => env.DB.prepare(`update traspasos set estado = 'rechazada', motivo = 'ya_no_hay', respondida_por = ?, respondida_en = ? where id = ? and estado = 'pedida'`);
  const hay = `case traspasos.origen when '${TIENDA_CENTRAL}' then (select stock from productos where id = traspasos.producto_id)
    else coalesce((select unidades from existencia_tienda where producto_id = traspasos.producto_id and tienda = traspasos.origen), 0) end`;
  let hecho: string | null = null;   // el id de bulto del intento que cambió la solicitud (si fue este toque)
  for (let intento = 0; intento < 6; intento += 1) {
    const bultoId = crypto.randomUUID(), folio = nuevoFolio(), ahora = new Date().toISOString();
    // ESTE intento: la solicitud quedó mandada con el id de bulto de este intento. Un reintento o una segunda caja no la cumplen.
    const mio = 'exists (select 1 from traspasos where id = ? and bulto_id = ? and estado = \'mandada\')';
    try {
      await env.DB.batch([
        env.DB.prepare(`update traspasos set estado = 'mandada', bulto_id = ?, respondida_por = ?, respondida_en = ?
          where id = ? and estado = 'pedida' and ${hay} >= cantidad`).bind(bultoId, correo, ahora, t.id),
        env.DB.prepare(`insert into bultos (id, folio, origen, destino, creado_por, creado_en)
          select ?, ?, origen, destino, ?, ? from traspasos where id = ? and bulto_id = ? and estado = 'mandada'`).bind(bultoId, folio, correo, ahora, t.id, bultoId),
        env.DB.prepare(`insert into bulto_lineas (id, bulto_id, producto_id, cantidad, creado_por, creado_en)
          select ?, ?, producto_id, cantidad, ?, ? from traspasos where id = ? and bulto_id = ? and estado = 'mandada'`).bind(crypto.randomUUID(), bultoId, correo, ahora, t.id, bultoId),
        t.origen === TIENDA_CENTRAL
          ? env.DB.prepare(`update productos set stock = stock - ?, actualizado_en = ? where id = ? and ${mio}`).bind(t.cantidad, ahora, t.producto_id, t.id, bultoId)
          : env.DB.prepare(`update existencia_tienda set unidades = unidades - ?, actualizado_en = ? where producto_id = ? and tienda = ? and ${mio}`)
            .bind(t.cantidad, ahora, t.producto_id, t.origen, t.id, bultoId),
        env.DB.prepare(`update bultos set estado = 'cerrado', cerrado_por = ?, cerrado_en = ?, transicion = ? where id = ? and estado = 'abierto'`).bind(correo, ahora, MARCA + t.id, bultoId),
        cierraSinExistencia().bind(correo, ahora, t.id),
      ]);
      hecho = bultoId;
    } catch (error) {
      const texto = String(error);
      if (/stock insuficiente|existencia insuficiente/.test(texto)) { await cierraSinExistencia().bind(correo, ahora, t.id).run(); break; }
      if (texto.includes('pieza sin existencia contable')) return json({ error: 'Esa pieza se acaba de descartar o ya no cuenta existencia.' }, 409);
      if (!/UNIQUE|PRIMARY/i.test(texto)) throw error;
      if ((await porId(env, t.id))?.estado !== 'pedida') break;   // alguien más la respondió; si no, chocó el folio y se sortea otro
      continue;
    }
    break;
  }
  const despues = (await porId(env, t.id))!;
  if (despues.estado === 'mandada') {
    if (despues.bulto_id !== hecho) return json({ ...vista(despues), ya_estaba: true });   // otra caja o un toque repetido la ganó
    conciliar(env, ctx, [t.producto_id], [t.origen]);
    ctx.waitUntil(avisarTiendas(env, [{ tienda: t.destino, titulo: 'Te mandan una pieza', ruta: '/avisos?ver=traslados', cuerpo: `${t.nombre || t.codigo} viene de ${nombreTienda(t.origen)}: márcala cuando llegue.` }]));
    return json(vista(despues));
  }
  if (despues.estado === 'rechazada' && despues.motivo === 'ya_no_hay')
    return json({ error: `Ya no hay ${t.nombre || t.codigo} en ${nombreTienda(t.origen)}: se vendió. La solicitud se cerró.`, ...vista(despues) }, 409);
  return json({ error: despues.estado === 'cancelada' ? 'La tienda que la pidió ya canceló la solicitud.' : 'Esa solicitud ya se cerró.' }, 409);
}

/** «No la encuentro» o «No la mando»: la solicitud se cierra, la existencia no cambia y gerencia recibe aviso. */
async function rechazar(env: Env, ctx: ExecutionContext, request: Request, t: Traspaso, motivo: 'no_encuentro' | 'no_mando', correo: string): Promise<Response> {
  const r = await env.DB.prepare(`update traspasos set estado = 'rechazada', motivo = ?, respondida_por = ?, respondida_en = ? where id = ? and estado = 'pedida'`)
    .bind(motivo, correo, new Date().toISOString(), t.id).run();
  const despues = (await porId(env, t.id))!;
  if (!r.meta.changes) return despues.estado === 'rechazada' ? json({ ...vista(despues), ya_estaba: true }) : json({ error: 'Esa solicitud ya no está pedida: recarga la lista.' }, 409);
  const quien = motivo === 'no_encuentro' ? 'no la encuentra' : 'no la manda';
  avisarDueno(env, ctx, request, `Traspaso sin pieza: ${nombreTienda(t.origen)}`,
    `${t.codigo} · ${t.nombre}: ${nombreTienda(t.origen)} ${quien}; la pedía ${nombreTienda(t.destino)}. No se movió existencia.`,
    { frase: 'Revísalo en', ruta: `/avisos?ver=${motivo === 'no_encuentro' ? 'faltantes' : 'hacer'}` });
  ctx.waitUntil(avisarTiendas(env, [{ tienda: t.destino, titulo: 'No te mandan la pieza', ruta: '/avisos?ver=traslados', cuerpo: `${t.nombre || t.codigo}: ${nombreTienda(t.origen)} ${quien}.` }]));
  return json(vista(despues));
}

/** Quien la pidió la cancela mientras no haya salido. */
async function cancelar(env: Env, t: Traspaso, correo: string): Promise<Response> {
  const r = await env.DB.prepare(`update traspasos set estado = 'cancelada', cancelada_por = ?, cancelada_en = ? where id = ? and estado = 'pedida'`)
    .bind(correo, new Date().toISOString(), t.id).run();
  const despues = (await porId(env, t.id))!;
  if (r.meta.changes || despues.estado === 'cancelada') return json({ ...vista(despues), ya_estaba: !r.meta.changes });
  return json({ error: despues.estado === 'mandada' ? 'Ya la mandaron: no se puede cancelar. Márcala cuando llegue.' : 'Esa solicitud ya se cerró.' }, 409);
}

/**
 * «Ya llegó» (la tienda que pidió, con PIN de cajero) y «No llegó» (gerencia): el bulto de la solicitud pasa de cerrado a recibido (entra al
 * destino) o a cancelado (regresa al origen). El token compara qué intento cambió el estado: repetir el toque no suma dos veces.
 */
async function cerrarEnCamino(env: Env, ctx: ExecutionContext, t: Traspaso, llego: boolean, correo: string): Promise<Response> {
  if (t.estado !== 'mandada' || !t.bulto_id) return json({ error: 'Esa solicitud no tiene una pieza en camino.' }, 409);
  const token = crypto.randomUUID(), ahora = new Date().toISOString();
  await env.DB.batch([
    llego
      ? env.DB.prepare(`update bultos set estado = 'recibido', recibido_por = ?, recibido_en = ?, transicion = ? where id = ? and estado = 'cerrado'`).bind(correo, ahora, token, t.bulto_id)
      : env.DB.prepare(`update bultos set estado = 'cancelado', cancelado_por = ?, cancelado_en = ?, transicion = ? where id = ? and estado = 'cerrado'`).bind(correo, ahora, token, t.bulto_id),
    ...entrarAlBulto(env, { id: t.bulto_id }, llego ? t.destino : t.origen, token, llego ? 'recibido' : 'cancelado', ahora),
  ]);
  const despues = (await porId(env, t.id))!;
  const propio = (await env.DB.prepare('select transicion from bultos where id = ?').bind(t.bulto_id).first<{ transicion: string }>())?.transicion === token;
  if (propio) conciliar(env, ctx, [t.producto_id], [llego ? t.destino : t.origen]);
  // Ya estaba: el mismo resultado de siempre; el contrario (recibida cuando se pedía «no llegó», o al revés) se dice claro.
  if (!propio && despues.situacion !== (llego ? 'recibida' : 'no_llego'))
    return json({ error: despues.situacion === 'recibida' ? 'Esa pieza ya se recibió en la tienda.' : 'Gerencia ya marcó que esa pieza no llegó.' }, 409);
  return json({ ...vista(despues), ...(propio ? {} : { ya_estaba: true }) });
}

/** `/api/traspasos` y `/api/traspasos/:id/:acción`: permiso de caja (el PIN del cajero lo exige worker.ts); revendedoras y portal no llegan aquí. */
export async function rutaTraspasos(
  request: Request, env: Env, ctx: ExecutionContext, url: URL, correo: string, tienda: string, gerencia: boolean,
): Promise<Response> {
  const ruta = url.pathname.replace(/\/$/, '');
  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  const c = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (ruta === '/api/traspasos') return pedir(env, ctx, c, correo, tienda, gerencia);

  const accion = /^\/api\/traspasos\/([0-9a-f-]{36})\/([a-z-]+)$/i.exec(ruta);
  if (!accion || !(ACCIONES as readonly string[]).includes(accion[2])) return json({ error: 'No encontrado.' }, 404);
  const t = await porId(env, accion[1].toLowerCase());
  if (!t) return json({ error: 'No existe esa solicitud.' }, 404);
  const hacer = accion[2] as Accion;
  if (hacer === 'no-llego' && !gerencia) return json({ error: 'Solo gerencia marca que una pieza no llegó.' }, 403);
  const lado = hacer === 'mandar' || hacer === 'no-encuentro' || hacer === 'no-mando' ? t.origen : t.destino;
  if (!gerencia && lado !== tienda)
    return json({ error: `Esta solicitud la atiende ${nombreTienda(lado)}: no se puede desde esta tienda.` }, 403);
  switch (hacer) {
    case 'mandar': return mandar(env, ctx, t, correo);
    case 'no-encuentro': return rechazar(env, ctx, request, t, 'no_encuentro', correo);
    case 'no-mando': return rechazar(env, ctx, request, t, 'no_mando', correo);
    case 'cancelar': return cancelar(env, t, correo);
    case 'llego': return cerrarEnCamino(env, ctx, t, true, correo);
    default: return cerrarEnCamino(env, ctx, t, false, correo);
  }
}
