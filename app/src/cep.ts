/**
 * Verificacion de las transferencias contra el CEP de Banxico (#603, fase 2 de #593).
 * Banxico exige captcha desde Cloudflare, asi que la consulta la hace tools/cep_verificar.py en la PC de la caja
 * y solo reporta aqui. No hay horario de consultas a Banxico: el Worker no puede llamarlo ni alcanzar la PC, asi que la PC
 * pregunta aqui cada minuto (una lectura barata que casi siempre vuelve vacia) y consulta a Banxico solo si hay una transferencia
 * nueva, que se registra al cobrar. Sin transferencias pendientes, cero llamadas a Banxico. Este modulo: lo que ve ese script (/api/cep/*, solo con el service token de Access),
 * el aviso al dueno cuando algo no cuadra y el «validada a mano» del dueno. Nada de esto frena un cobro:
 * la transferencia ya esta registrada «por cajero» (migracion 060) y esto solo la confirma o la marca.
 */
import { quienEsServicio, tiendaDeCaja } from './cuentas.ts';
import { pushADuenos } from './push.ts';
import { correoADuenos } from './avisos.ts';
import { abonoVerificado } from './pedidos.ts';
import { avisarChat } from './whatsapp-cliente.ts';
import { anticipoMinimoDe } from '../public/venta.js';

const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

/** Una consulta al minuto de registrarse y, si no aparece, UNA mas: nunca mas consultas a Banxico por transferencia. */
const MAX_INTENTOS = 2;
/** Segundos que debe tener una transferencia para la primera consulta (que el SPEI y el CEP ya existan), y minutos hasta la segunda: nunca en rafaga. */
const ESPERA_PRIMERA_S = 60;
const ESPERA_REINTENTO_MIN = 30;
const POR_VALIDAR = ['no_encontrada', 'no_coincide'];

const pesos = (centavos: number) => `$${(centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** /api/cep/*: solo el service token de la PC de la caja (CEP_CLIENT_ID). Cerrado por omision; una persona, ni el dueno, entra aqui. */
export async function rutaCep(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const servicio = await quienEsServicio(request, env, url.hostname);
  if (!servicio || !env.CEP_CLIENT_ID || servicio !== env.CEP_CLIENT_ID) return json({ error: 'Sin sesion.' }, 401);
  if (url.pathname === '/api/cep/pendientes' && request.method === 'GET') {
    // #1154: `?tipo=reporte` = solo los pagos reportados por WhatsApp; `?tipo=todo` = ambos. Sin `tipo`, solo las transferencias de
    // caja, como antes: un script viejo (que no devuelve `tipo` en el resultado) nunca recibe un reporte.
    const tipo = url.searchParams.get('tipo');
    const reportes = tipo === 'reporte' || tipo === 'todo' ? await reportesPorVerificar(env) : [];
    const transferencias = tipo === 'reporte' ? [] : await pendientes(env);
    return json({ transferencias: [...reportes, ...transferencias] });   // primero los reportes: hay una persona esperando en el chat
  }
  if (url.pathname === '/api/cep/resultado' && request.method === 'POST') {
    const c = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return c.tipo === 'reporte' ? resultadoDeReporte(c, env, ctx, url.origin) : resultado(c, env, url.origin);
  }
  return json({ error: 'Ruta no encontrada.' }, 404);
}

/**
 * Lo que la PC debe consultar ahora. `fecha` es la fecha de ABONO: la que pide Banxico, no la «fecha de operacion SPEI».
 * Es el dia de tienda (UTC-6) del registro, o la del comprobante si es ANTERIOR (se registro un dia despues de llegar); una fecha
 * posterior se ignora: en las transferencias de la tarde el comprobante muestra el siguiente dia habil, no el del abono.
 * La segunda consulta usa un dia antes. Sin banco emisor no se puede consultar.
 * La CLABE y el banco que reciben no se guardan aqui: viven en la configuracion local de la PC.
 */
async function pendientes(env: Env) {
  const hace = (ms: number) => new Date(Date.now() - ms).toISOString();
  const { results } = await env.DB.prepare(
    `select id, clave_rastreo, monto, banco_emisor, cep_intentos,
       date(min(substr(datetime(registrado_en, '-6 hours'), 1, 10), coalesce(fecha_comprobante, '9999-12-31')), '-' || cep_intentos || ' days') as fecha
     from transferencias_spei
     where cep_estado = 'pendiente' and banco_emisor is not null
       and ((cep_intentos = 0 and registrado_en <= ?) or (cep_intentos = 1 and cep_ultimo_intento <= ?))
     order by registrado_en limit 10`,
  ).bind(hace(ESPERA_PRIMERA_S * 1000), hace(ESPERA_REINTENTO_MIN * 60_000)).all<{ id: number; clave_rastreo: string; monto: number; banco_emisor: string; cep_intentos: number; fecha: string }>();
  return results.map((f) => ({
    id: f.id, clave: f.clave_rastreo, monto: f.monto, banco_emisor: f.banco_emisor, fecha: f.fecha, intento: f.cep_intentos + 1,
  }));
}

/**
 * La PC reporta una consulta: `encontrada` (con el monto del CEP en centavos y si la cuenta beneficiaria es la de la tienda)
 * o `no_existe`. El Worker decide el estado: monto y cuenta se comparan aqui, con lo guardado. Repetir el mismo reporte
 * (o reportar uno viejo) no cambia nada y devuelve el estado actual: gana el primero.
 */
async function resultado(c: Record<string, unknown>, env: Env, origen: string): Promise<Response> {
  const { id, intento } = c;
  if (!Number.isInteger(id) || !Number.isInteger(intento) || !['encontrada', 'no_existe'].includes(String(c.estado)))
    return json({ error: 'Reporte inválido.' }, 400);
  if (c.estado === 'encontrada' && (!Number.isSafeInteger(c.monto_cep) || typeof c.cuenta_ok !== 'boolean'))
    return json({ error: 'Falta el monto del CEP o si la cuenta coincide.' }, 400);
  const f = await env.DB.prepare('select monto, cep_estado, cep_intentos from transferencias_spei where id = ?')
    .bind(id).first<{ monto: number; cep_estado: string; cep_intentos: number }>();
  if (!f) return json({ error: 'La transferencia no existe.' }, 404);
  if (f.cep_estado !== 'pendiente' || intento !== f.cep_intentos + 1) return json({ ok: true, estado: f.cep_estado, repetido: true });

  const estado = c.estado === 'encontrada'
    ? (c.monto_cep === f.monto && c.cuenta_ok ? 'banxico_ok' : 'no_coincide')
    : (f.cep_intentos + 1 >= MAX_INTENTOS ? 'no_encontrada' : 'pendiente');
  const r = await env.DB.prepare(
    `update transferencias_spei set cep_estado = ?, cep_intentos = cep_intentos + 1, cep_ultimo_intento = ?,
       verificacion = case when ? = 'banxico_ok' then 'banxico' else verificacion end
     where id = ? and cep_estado = 'pendiente' and cep_intentos = ?`,
  ).bind(estado, new Date().toISOString(), estado, id, f.cep_intentos).run();
  if (!r.meta.changes) return json({ ok: true, estado: f.cep_estado, repetido: true });
  if (POR_VALIDAR.includes(estado)) await avisarDueno(env, origen, f.monto, estado);
  return json({ ok: true, estado });
}

/* ---------- Pagos reportados por WhatsApp (#1154, parte 2) ---------- */

/** Tres consultas como máximo por reporte: al minuto, 5 minutos después y 30 minutos después (esa, con un día menos). */
const MAX_INTENTOS_REPORTE = 3;
const ESPERA_SEGUNDA_MIN = 5;
/** Un reporte en cola que nadie verificó en este tiempo (el script no corre, o Banxico pide captcha) pasa a revisión de la tienda. */
const VENCE_COLA_MIN = 60;
const NO_CONFIRMADO = {
  no_encontrada: 'Banxico no encontró la transferencia',
  no_coincide: 'el comprobante no coincide con lo que registró Banxico',
  banxico_ok: 'Banxico confirmó la transferencia, pero no se pudo registrar sola',
  sin_verificar: 'no se pudo consultar a Banxico',
} as const;

/** UUID estable del abono de un reporte: reportar dos veces el mismo resultado no registra dos abonos. */
async function uuidDe(texto: string) {
  const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Los pagos reportados por WhatsApp que toca consultar ahora, con la misma forma que una transferencia más `tipo: 'reporte'` (el script lo
 * devuelve en el resultado). La fecha sigue la regla de `pendientes`: día de tienda del reporte, o el del comprobante si es anterior; la
 * tercera consulta usa un día menos. Solo reportes sin revisar: si la tienda ya lo registró o lo rechazó, sale de la cola.
 */
async function reportesPorVerificar(env: Env) {
  const hace = (ms: number) => new Date(Date.now() - ms).toISOString();
  const { results } = await env.DB.prepare(
    `select id, clave_rastreo, monto, banco_emisor, cep_intentos,
       date(min(substr(datetime(reportado_en, '-6 hours'), 1, 10), coalesce(fecha_comprobante, '9999-12-31')), '-' || (cep_intentos >= 2) || ' days') as fecha
     from pagos_reportados
     where estado = 'pendiente' and cep_estado = 'pendiente' and clave_rastreo is not null and banco_emisor is not null and monto is not null
       and ((cep_intentos = 0 and reportado_en <= ?) or (cep_intentos = 1 and cep_ultimo_intento <= ?) or (cep_intentos = 2 and cep_ultimo_intento <= ?))
     order by reportado_en limit 10`,
  ).bind(hace(ESPERA_PRIMERA_S * 1000), hace(ESPERA_SEGUNDA_MIN * 60_000), hace(ESPERA_REINTENTO_MIN * 60_000))
    .all<{ id: number; clave_rastreo: string; monto: number; banco_emisor: string; cep_intentos: number; fecha: string }>();
  return results.map((f) => ({ tipo: 'reporte' as const,
    id: f.id, clave: f.clave_rastreo, monto: f.monto, banco_emisor: f.banco_emisor, fecha: f.fecha, intento: f.cep_intentos + 1 }));
}

interface Reporte { id: number; pedido_id: string; folio: number; clave_rastreo: string; banco_emisor: string; monto: number;
  comprobante_key: string | null; fecha_comprobante: string | null; estado: string; cep_estado: string; cep_intentos: number }

/**
 * El script reporta la consulta de un pago reportado. Si Banxico confirma que ese monto llegó a la cuenta de la tienda, la app registra
 * el abono sola (`aplicarReporte`) y la persona recibe su «pago confirmado» en el chat. Si no lo encuentra tras los tres intentos, no
 * coincide o no se pudo registrar, el reporte sigue pendiente en /pedidos y se avisa a gerencia y a la persona. Gana el primer reporte.
 */
async function resultadoDeReporte(c: Record<string, unknown>, env: Env, ctx: ExecutionContext, origen: string): Promise<Response> {
  const { id, intento } = c;
  if (!Number.isInteger(id) || !Number.isInteger(intento) || !['encontrada', 'no_existe'].includes(String(c.estado)))
    return json({ error: 'Reporte inválido.' }, 400);
  if (c.estado === 'encontrada' && (!Number.isSafeInteger(c.monto_cep) || typeof c.cuenta_ok !== 'boolean'))
    return json({ error: 'Falta el monto del CEP o si la cuenta coincide.' }, 400);
  const f = await env.DB.prepare(`select r.id, r.pedido_id, d.folio, r.clave_rastreo, r.banco_emisor, r.monto, r.comprobante_key, r.fecha_comprobante,
      r.estado, r.cep_estado, r.cep_intentos from pagos_reportados r join pedidos d on d.id = r.pedido_id where r.id = ?`).bind(id).first<Reporte>();
  if (!f) return json({ error: 'El reporte no existe.' }, 404);
  if (f.estado !== 'pendiente' || f.cep_estado !== 'pendiente' || intento !== f.cep_intentos + 1) return json({ ok: true, estado: f.cep_estado, repetido: true });

  const estado = c.estado === 'encontrada'
    ? (c.monto_cep === f.monto && c.cuenta_ok ? 'banxico_ok' : 'no_coincide')
    : (f.cep_intentos + 1 >= MAX_INTENTOS_REPORTE ? 'no_encontrada' : 'pendiente');
  const r = await env.DB.prepare(`update pagos_reportados set cep_estado = ?, cep_intentos = cep_intentos + 1, cep_ultimo_intento = ?
     where id = ? and estado = 'pendiente' and cep_estado = 'pendiente' and cep_intentos = ?`)
    .bind(estado, new Date().toISOString(), id, f.cep_intentos).run();
  if (!r.meta.changes) return json({ ok: true, estado: f.cep_estado, repetido: true });
  if (estado === 'pendiente') return json({ ok: true, estado });
  const aplicado = estado === 'banxico_ok' && await aplicarReporte(env, ctx, f, c.monto_cep as number);
  if (!aplicado) await pedirRevision(env, f, estado, origen);
  return json({ ok: true, estado, aplicado });
}

/**
 * Registra el abono de un reporte que Banxico confirmó. Solo si lo transferido cubre el apartado (o lo que falta, si es menos) y no pasa
 * de lo que falta: menos que el apartado o un excedente lo decide una persona. Devuelve false si no se registró. Nunca lanza.
 */
async function aplicarReporte(env: Env, ctx: ExecutionContext, f: Reporte, montoCep: number): Promise<boolean> {
  try {
    const p = await env.DB.prepare(`select d.saldo, d.envio, (select coalesce(sum(precio * cantidad), 0) from pedido_lineas where pedido_id = d.id) as subtotal
      from pedidos d where d.id = ?`).bind(f.pedido_id).first<{ saldo: number; envio: number; subtotal: number }>();
    if (!p) return false;
    const falta = p.subtotal + p.envio - p.saldo;
    if (falta <= 0 || montoCep > falta || montoCep < Math.min(anticipoMinimoDe(p.subtotal), falta)) return false;
    const movimiento = await uuidDe(`cep-reporte:${f.id}`);
    const r = await abonoVerificado(f.folio, { id: movimiento, importe: montoCep, clave_rastreo: f.clave_rastreo, monto_transferido: montoCep,
      banco_emisor: f.banco_emisor, comprobante_key: f.comprobante_key, fecha_comprobante: f.fecha_comprobante }, env, ctx);
    if (r.status !== 200) { console.error(JSON.stringify({ mensaje: 'abono verificado no registrado', status: r.status })); return false; }
    // La transferencia nació con el abono como «por cajero, pendiente»: ya la confirmó Banxico, no vuelve a la cola.
    await env.DB.prepare(`update transferencias_spei set verificacion = 'banxico', cep_estado = 'banxico_ok', cep_intentos = 1, cep_ultimo_intento = ?
      where movimiento_id = ? and cep_estado = 'pendiente'`).bind(new Date().toISOString(), movimiento).run();
    return true;
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'abono verificado fallido', tipo: (error as Error)?.name ?? '' }));
    return false;
  }
}

/** Banxico no lo resolvió: el reporte sigue pendiente en /pedidos. Aviso a gerencia (sin clave ni datos del cliente) y a la persona en su chat. Nunca lanza. */
async function pedirRevision(env: Env, f: { pedido_id: string; folio: number }, estado: keyof typeof NO_CONFIRMADO, origen?: string) {
  const titulo = 'Pago por revisar';
  const cuerpo = `P-${f.folio} (WhatsApp): ${NO_CONFIRMADO[estado]}. Revísalo en Avisos: regístralo o recházalo.`;
  const ruta = `/avisos?ver=P-${f.folio}`;
  try {
    if (!await pushADuenos(env, titulo, cuerpo, ruta)) await correoADuenos(env, titulo, origen ? `${cuerpo}\n\n${origen}${ruta}` : cuerpo);
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso de pago por revisar fallido', error: String(error) }));
  }
  await avisarChat(env, f.pedido_id, 'pago_revision', new Date().toISOString(), `Todavía no pude confirmar con el banco tu pago de P-${f.folio}. El equipo lo revisa y te avisa por este chat.`);
}

/**
 * Cron: reportes que llevan más de una hora en cola sin resolverse (el script no corre o Banxico se lo impide). Dejan la cola y pasan a
 * revisión de la tienda, con su aviso: nunca se quedan callados. Devuelve cuántos. Nunca lanza.
 */
export async function vencerVerificaciones(env: Env, ahora = Date.now()): Promise<number> {
  try {
    const { results } = await env.DB.prepare(`select r.id, r.pedido_id, d.folio from pagos_reportados r join pedidos d on d.id = r.pedido_id
      where r.estado = 'pendiente' and r.cep_estado = 'pendiente' and r.reportado_en <= ? order by r.reportado_en limit 20`)
      .bind(new Date(ahora - VENCE_COLA_MIN * 60_000).toISOString()).all<{ id: number; pedido_id: string; folio: number }>();
    let n = 0;
    for (const f of results) {
      const r = await env.DB.prepare("update pagos_reportados set cep_estado = 'no_encontrada' where id = ? and estado = 'pendiente' and cep_estado = 'pendiente'").bind(f.id).run();
      if (!r.meta.changes) continue;
      n++;
      await pedirRevision(env, f, 'sin_verificar');
    }
    return n;
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'vencer verificaciones fallido', tipo: (error as Error)?.name ?? '' }));
    return 0;
  }
}

/** Push al dueno (como el boton «Ayuda»); sin dispositivo que lo reciba, correo. Sin clave ni datos del cliente. Un fallo se registra y no tumba el reporte: la lista de Avisos ya la trae. */
async function avisarDueno(env: Env, origen: string, monto: number, estado: string) {
  const titulo = 'Transferencia por validar';
  const cuerpo = `${pesos(monto)}: ${estado === 'no_coincide' ? 'el CEP de Banxico no coincide con lo capturado' : 'Banxico no la encontró'}. Valídala a mano en Avisos.`;
  const ruta = '/avisos?ver=hacer';
  try {
    if (!await pushADuenos(env, titulo, cuerpo, ruta)) await correoADuenos(env, titulo, `${cuerpo}\n\n${origen}${ruta}`);
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso de transferencia fallido', error: String(error) }));
  }
}

/**
 * #1161: las de «Otro banco» (sin banco emisor) nunca van a Banxico (`pendientes` las salta): se validan a mano en Avisos como las que
 * Banxico no confirmo, una hora despues de cobrarse. Solo las registradas desde este cambio: las anteriores ya pasaron por sus cortes.
 */
const sinBanco = (t = 't.') => `(${t}cep_estado = 'pendiente' and ${t}banco_emisor is null and ${t}registrado_en >= '2026-12-17T06:00:00.000Z')`;
const ESPERA_SIN_BANCO_MIN = 60;
/** La transferencia `s` se valida a mano en /avisos: /dinero (#908) manda ahí en vez de pedirla otra vez. */
export const EN_AVISOS = `(s.cep_estado in ('no_encontrada', 'no_coincide') or ${sinBanco('s.')})`;

/**
 * Las que Banxico no confirmo y nadie ha validado: /api/avisos (la caja las ve como aviso; el dueno las valida). Sin quien las capturo.
 * #921: `tiendas` = null es gerencia (todas); si no, solo las cobradas en esas tiendas: de una venta, ventas.tienda; de un anticipo
 * o abono, la tienda de la caja que recibio el dinero y, sin caja, donde se recoge el pedido.
 */
export async function transferenciasPorValidar(env: Env, tiendas: readonly string[] | null = null) {
  const { results } = await env.DB.prepare(
    `select t.id, t.clave_rastreo, t.monto, t.cep_estado, t.registrado_en, t.venta_id, t.comprobante_key is not null as con_comprobante,
       p.folio, coalesce(v.tienda, case when coalesce(m.caja, p.caja, '') != '' then null else p.recoge_en end) as tienda,
       coalesce(m.caja, p.caja, '') as caja
     from transferencias_spei t
     left join ventas v on v.id = t.venta_id
     left join pedidos p on p.id = t.pedido_id
     left join pedido_movimientos m on m.id = t.movimiento_id
     where t.cep_estado in ('no_encontrada', 'no_coincide') or (${sinBanco()} and t.registrado_en <= ?) order by t.registrado_en`,
  ).bind(new Date(Date.now() - ESPERA_SIN_BANCO_MIN * 60_000).toISOString()).all<{ id: number; clave_rastreo: string; monto: number; cep_estado: string; registrado_en: string; venta_id: string | null; con_comprobante: number; folio: number | null; tienda: string | null; caja: string }>();
  return results.filter((f) => !tiendas || tiendas.includes(f.tienda ?? tiendaDeCaja(f.caja))).map((f) => ({
    id: f.id, clave: f.clave_rastreo, monto: f.monto, estado: f.cep_estado === 'pendiente' ? 'sin_banco' : f.cep_estado, registrado_en: f.registrado_en, comprobante: f.con_comprobante === 1,
    donde: f.folio != null ? `Pedido P-${f.folio}` : `Ticket ${String(f.venta_id).slice(0, 8).toUpperCase()}`,
  }));
}

/** El dueno da por buena una transferencia marcada (la ruta es solo suya, en cuentas.ts). Dos veces seguidas = lo mismo. */
export async function validarTransferencia(env: Env, id: number, dueno: string): Promise<Response> {
  const r = await env.DB.prepare(
    `update transferencias_spei set cep_estado = 'validada_manual', validada_por = ?, validada_en = ?
     where id = ? and (cep_estado in ('no_encontrada', 'no_coincide') or ${sinBanco('')})`,
  ).bind(dueno, new Date().toISOString(), id).run();
  if (r.meta.changes) return json({ ok: true });
  const f = await env.DB.prepare('select cep_estado from transferencias_spei where id = ?').bind(id).first<{ cep_estado: string }>();
  if (!f) return json({ error: 'La transferencia no existe.' }, 404);
  return f.cep_estado === 'validada_manual' ? json({ ok: true, repetido: true })
    : json({ error: 'Esta transferencia no está marcada para validar a mano.' }, 409);
}
