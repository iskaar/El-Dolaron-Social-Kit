// node --test src/cep-reportes.test.ts
// Verificación automática con Banxico de los pagos reportados por WhatsApp (#1154, parte 2): el reporte entra a la cola del CEP, el
// script consulta y reporta, y la app registra el abono sola si Banxico confirma; si no, lo deja a la tienda y avisa.
// SQLite real con todas las migraciones. Claves, bancos, teléfonos y cuentas sintéticos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.ts';
import { tienda, DUENO, datosTransferencia } from './prueba-d1.ts';
import { vencerVerificaciones } from './cep.ts';

const SERVICIO = 'servicio-vm-prueba.access';
const TOKEN = 'token-de-prueba-largo-0123456789';
const CHAT = '5214421234567';
const TELEFONO = '4421234567';
const BBVA = '40012';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const cabecera = { 'x-asistente-token': TOKEN };
const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

type Tienda = ReturnType<typeof mundo>;
function mundo(verificar = true) {
  const t = tienda();
  const e = t.env as unknown as Record<string, unknown>;
  Object.assign(e, { ASISTENTE_TOKEN: TOKEN, CEP_CLIENT_ID: SERVICIO, DEV_SERVICIO: SERVICIO, ANTHROPIC_API_KEY: 'prueba',
    WHATSAPP_ACCESS_TOKEN: 'token-meta', WHATSAPP_PHONE_NUMBER_ID: '1111', ...(verificar ? { CEP_REPORTES: 'si' } : {}) });
  const correos: any[] = [];
  e.CORREO = { async send(m: any) { correos.push(m); return { messageId: 'x' }; } };
  // La persona acaba de escribir (#1253: fuera de la ventana de 24 h no sale texto libre).
  const guardados = new Map<string, string>([['event:entrante', JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: {
    messages: [{ id: 'wamid.entrante', from: CHAT, type: 'text', text: { body: 'hola' }, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] })]]);
  e.WHATSAPP_EVENTOS = { get: async (k: string, tipo?: string) => { const v = guardados.get(k) ?? null; return v !== null && tipo === 'json' ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { guardados.set(k, v); },
    list: async ({ prefix }: { prefix: string }) => ({ keys: [...guardados.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) };
  // Claude lee el comprobante (lo que diga `lectura`); Meta recibe los avisos al chat.
  const estado = { lectura: null as Record<string, unknown> | null };
  const chat: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, opciones: RequestInit = {}) => {
    if (String(url).includes('graph.facebook.com')) {
      chat.push(JSON.parse(String(opciones.body)).text.body);
      return new Response(JSON.stringify({ messages: [{ id: `wamid.${chat.length}` }] }), { headers: { 'content-type': 'application/json' } });
    }
    if (!estado.lectura) return new Response('boom', { status: 500 });
    return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(estado.lectura) }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  test.after(() => { globalThis.fetch = original; });
  return { ...t, correos, chat, estado };
}
let consecutivo = 9500;
function pieza(db: DatabaseSync, precio = 28000) {
  const id = crypto.randomUUID();
  const f = { id, codigo: `ED-${String(++consecutivo).padStart(6, '0')}`, nombre: 'Blusa de algodón', categoria: 'ropa', talla: 'M', marca: 'Target',
    precio, precio_lista: 30000, estado_analisis: 'listo', estado_fisico: 'nuevo', stock: 1, sin_inventario: 0, destino: 'etiqueta', foto_key: `fotos/${id}.jpg`,
    propietario: 'dolaron', semana_ingreso: 'S43', creado_en: new Date().toISOString(), actualizado_en: new Date().toISOString() };
  db.prepare(`insert into productos (${Object.keys(f).join(',')}) values (${Object.keys(f).map(() => '?').join(',')})`).run(...Object.values(f) as never[]);
  return f;
}
const fila = (db: DatabaseSync, sql: string, ...args: unknown[]) => db.prepare(sql).get(...args as never[]) as Record<string, any>;
const reporteDe = (db: DatabaseSync, folio: number) => fila(db, 'select r.* from pagos_reportados r join pedidos d on d.id = r.pedido_id where d.folio = ? order by r.id desc', folio);

/** Aparta por el chat y manda la foto del comprobante (monto en pesos, como lo lee el modelo). Devuelve folio, id del reporte y la respuesta. */
async function conComprobante(t: Tienda, monto: number | null = 100, precio = 28000) {
  const p = pieza(t.db, precio);
  const a = await t.pedir('/api/asistente/apartar', { id: crypto.randomUUID(), codigo: p.codigo, nombre: 'Carla Cliente', telefono: TELEFONO, chat: CHAT }, 'POST', cabecera);
  assert.equal(a.status, 201, JSON.stringify(a.cuerpo));
  const folio = a.cuerpo.pedido.folio as number;
  t.estado.lectura = monto === null ? null : { clave_rastreo: datosTransferencia(0).clave_rastreo, banco_emisor: BBVA, monto_mxn: monto, fecha: null };
  const r = await worker.fetch!(new Request(`https://tienda.interno/api/asistente/comprobante?telefono=${TELEFONO}&id=${crypto.randomUUID()}`,
    { method: 'POST', headers: { 'content-type': 'image/jpeg', ...cabecera }, body: JPEG }) as never, t.env, t.ctx as never);
  const cuerpo = await r.json() as Record<string, any>;
  assert.equal(r.status, 201, JSON.stringify(cuerpo));
  await t.esperar();
  const rep = reporteDe(t.db, folio);
  // La primera consulta espera un minuto: por omisión el reporte ya tiene más que eso.
  t.db.prepare('update pagos_reportados set reportado_en = ? where id = ?').run(hace(2), rep.id);
  return { folio, id: rep.id as number, cuerpo, pedidoId: rep.pedido_id as string };
}
const pendientes = async (t: Tienda, tipo = '?tipo=reporte') => (await t.pedir(`/api/cep/pendientes${tipo}`)).cuerpo.transferencias as Record<string, any>[];
const reportar = (t: Tienda, cuerpo: Record<string, unknown>) => t.pedir('/api/cep/resultado', { tipo: 'reporte', ...cuerpo });

test('la migración 108 deja las columnas; un reporte de siempre nace sin verificación (no_aplica)', () => {
  const t = mundo();
  const columnas = (t.db.prepare("select name from pragma_table_info('pagos_reportados')").all() as { name: string }[]).map((c) => c.name);
  for (const c of ['cep_estado', 'cep_intentos', 'cep_ultimo_intento']) assert.ok(columnas.includes(c), c);
  t.db.close();
});

test('con el interruptor apagado todo sigue a mano: el reporte no entra a la cola y gerencia recibe «Pago reportado»', async () => {
  const t = mundo(false);
  const c = await conComprobante(t);
  assert.equal(c.cuerpo.verificando, false);
  assert.equal(reporteDe(t.db, c.folio).cep_estado, 'no_aplica');
  assert.deepEqual(await pendientes(t), []);
  assert.equal(t.correos.length, 1);
  assert.match(t.correos[0].subject, /Pago reportado/);
  assert.match(t.correos[0].text, /Carla Cliente mandó el pago de P-\d+ por WhatsApp/);
  t.db.close();
});

test('encendido: un comprobante leído completo entra a la cola y no pide revisión; uno ilegible se queda a mano', async () => {
  const t = mundo();
  const c = await conComprobante(t);
  assert.equal(c.cuerpo.verificando, true);
  assert.deepEqual([reporteDe(t.db, c.folio).cep_estado, reporteDe(t.db, c.folio).cep_intentos], ['pendiente', 0]);
  assert.equal(t.correos.length, 0);   // todavía nadie tiene que hacer nada
  // La cola: solo con ?tipo=reporte (o todo), con lo que el script necesita y la fecha de tienda de hoy.
  const cola = await pendientes(t);
  const hoy = new Date(Date.now() - 2 * 60_000 - 6 * 3_600_000).toISOString().slice(0, 10);
  assert.deepEqual(cola, [{ tipo: 'reporte', id: c.id, clave: reporteDe(t.db, c.folio).clave_rastreo, monto: 10000, banco_emisor: BBVA, fecha: hoy, intento: 1 }]);
  assert.deepEqual(await pendientes(t, ''), []);   // un script viejo (sin tipo) nunca recibe un reporte
  assert.equal((await pendientes(t, '?tipo=todo')).length, 1);
  // Antes del minuto no se ofrece.
  t.db.prepare('update pagos_reportados set reportado_en = ? where id = ?').run(new Date().toISOString(), c.id);
  assert.deepEqual(await pendientes(t), []);
  // /pedidos dice que se está verificando.
  const lista = (await t.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos.find((x: any) => x.folio === c.folio);
  assert.equal(lista.reporte.cep_estado, 'pendiente');
  const ilegible = await conComprobante(t, null);
  assert.equal(ilegible.cuerpo.verificando, false);
  assert.equal(reporteDe(t.db, ilegible.folio).cep_estado, 'no_aplica');
  assert.equal(t.correos.length, 1);   // ese sí pide revisión
  t.db.close();
});

test('Banxico confirma: la app registra el abono sola, acepta el reporte y la persona recibe su «pago confirmado»', async () => {
  const t = mundo();
  const c = await conComprobante(t);
  const r = await reportar(t, { id: c.id, intento: 1, estado: 'encontrada', monto_cep: 10000, cuenta_ok: true });
  assert.deepEqual([r.status, r.cuerpo], [200, { ok: true, estado: 'banxico_ok', aplicado: true }]);
  await t.esperar();
  const rep = reporteDe(t.db, c.folio);
  assert.deepEqual([rep.estado, rep.cep_estado, rep.cep_intentos, rep.revisado_por], ['aceptado', 'banxico_ok', 1, 'banxico']);
  const pedido = fila(t.db, 'select saldo, estado, vence_en from pedidos where folio = ?', c.folio);
  assert.deepEqual([pedido.saldo, pedido.estado], [10000, 'apartado']);
  assert.ok(Date.parse(pedido.vence_en) - Date.now() > 6 * 86_400_000);   // ya tiene sus 7 días
  const mov = fila(t.db, 'select tipo, importe, forma_pago, caja, autor from pedido_movimientos where id = ?', rep.movimiento_id);
  assert.deepEqual({ ...mov }, { tipo: 'abono', importe: 10000, forma_pago: 'transferencia', caja: 'whatsapp', autor: 'banxico' });
  const spei = fila(t.db, 'select monto, aplicado, verificacion, cep_estado, registrado_por, banco_emisor from transferencias_spei where movimiento_id = ?', rep.movimiento_id);
  assert.deepEqual({ ...spei }, { monto: 10000, aplicado: 10000, verificacion: 'banxico', cep_estado: 'banxico_ok', registrado_por: 'banxico', banco_emisor: BBVA });
  assert.deepEqual(await pendientes(t, '?tipo=todo'), []);   // ni el reporte ni su transferencia vuelven a la cola
  assert.equal(t.chat.length, 1);
  assert.match(t.chat[0], new RegExp(`^✅ Pago confirmado: recibimos \\$100\\.00 de tu apartado P-${c.folio}\\.`));
  assert.equal(t.correos.length, 0);   // nadie tuvo que hacer nada
  // El mismo resultado otra vez (o uno contrario) no registra otro abono.
  assert.equal((await reportar(t, { id: c.id, intento: 1, estado: 'encontrada', monto_cep: 10000, cuenta_ok: true })).cuerpo.repetido, true);
  assert.equal((await reportar(t, { id: c.id, intento: 2, estado: 'no_existe' })).cuerpo.repetido, true);
  assert.equal(fila(t.db, 'select count(*) as n from pedido_movimientos').n, 1);
  t.db.close();
});

test('Banxico no la encuentra: tres consultas (al minuto, a los 5 y a los 30 con un día menos); después lo revisa la tienda y se avisa a gerencia y a la persona', async () => {
  const t = mundo();
  const c = await conComprobante(t);
  assert.equal((await reportar(t, { id: c.id, intento: 1, estado: 'no_existe' })).cuerpo.estado, 'pendiente');
  assert.deepEqual(await pendientes(t), []);   // la segunda espera 5 minutos
  t.db.prepare('update pagos_reportados set cep_ultimo_intento = ? where id = ?').run(hace(6), c.id);
  const segunda = await pendientes(t);
  assert.deepEqual([segunda[0].intento, segunda[0].fecha], [2, new Date(Date.now() - 2 * 60_000 - 6 * 3_600_000).toISOString().slice(0, 10)]);
  assert.equal((await reportar(t, { id: c.id, intento: 2, estado: 'no_existe' })).cuerpo.estado, 'pendiente');
  t.db.prepare('update pagos_reportados set cep_ultimo_intento = ? where id = ?').run(hace(6), c.id);
  assert.deepEqual(await pendientes(t), []);   // la tercera espera 30
  t.db.prepare('update pagos_reportados set cep_ultimo_intento = ? where id = ?').run(hace(31), c.id);
  const tercera = await pendientes(t);
  assert.deepEqual([tercera[0].intento, tercera[0].fecha], [3, new Date(Date.now() - 2 * 60_000 - 30 * 3_600_000).toISOString().slice(0, 10)]);
  assert.equal(t.correos.length + t.chat.length, 0);   // hasta aquí nadie se entera
  const r = await reportar(t, { id: c.id, intento: 3, estado: 'no_existe' });
  assert.deepEqual(r.cuerpo, { ok: true, estado: 'no_encontrada', aplicado: false });
  const rep = reporteDe(t.db, c.folio);
  assert.deepEqual([rep.estado, rep.cep_estado, rep.cep_intentos], ['pendiente', 'no_encontrada', 3]);   // sigue por revisar en /pedidos
  assert.equal(fila(t.db, 'select saldo from pedidos where folio = ?', c.folio).saldo, 0);
  assert.equal(t.correos.length, 1);
  assert.deepEqual([t.correos[0].to, t.correos[0].subject.includes('Pago por revisar')], [DUENO, true]);
  assert.match(t.correos[0].text, new RegExp(`P-${c.folio} \\(WhatsApp\\): Banxico no encontró la transferencia\\. Revísalo en Avisos`));
  assert.match(t.correos[0].text, new RegExp(`https://caja\\.prueba/avisos\\?ver=P-${c.folio}`));
  assert.doesNotMatch(t.correos[0].text, /PRUEBA\d|Carla|442/);   // sin clave, nombre ni teléfono
  assert.deepEqual(t.chat, [`Todavía no pude confirmar con el banco tu pago de P-${c.folio}. El equipo lo revisa y te avisa por este chat.`]);
  assert.deepEqual(await pendientes(t), []);
  // La tienda lo registra a mano como siempre, y la persona recibe su confirmación.
  const abono = await t.pedir(`/api/pedidos/${c.folio}/abonos`, { id: crypto.randomUUID(), importe: 10000, forma_pago: 'transferencia', caja: 'Caja 1',
    clave_rastreo: rep.clave_rastreo, monto_transferido: 10000, banco_emisor: BBVA });
  assert.equal(abono.status, 200, JSON.stringify(abono.cuerpo));
  await t.esperar();
  assert.match(t.chat[1], /^✅ Pago confirmado/);
  t.db.close();
});

test('no coincide (otro monto o cuenta ajena): a revisión al primer reporte, sin registrar nada', async () => {
  for (const extra of [{ monto_cep: 9000, cuenta_ok: true }, { monto_cep: 10000, cuenta_ok: false }]) {
    const t = mundo();
    const c = await conComprobante(t);
    const r = await reportar(t, { id: c.id, intento: 1, estado: 'encontrada', ...extra });
    assert.deepEqual(r.cuerpo, { ok: true, estado: 'no_coincide', aplicado: false });
    assert.equal(fila(t.db, 'select count(*) as n from pedido_movimientos').n, 0);
    assert.match(t.correos[0].text, /el comprobante no coincide con lo que registró Banxico/);
    assert.equal(t.chat.length, 1);
    t.db.close();
  }
});

test('Banxico confirma pero no es el apartado (menos del mínimo o más de lo que falta): no se registra solo; la tienda decide', async () => {
  for (const [pesos, precio] of [[50, 28000], [300, 28000]] as const) {
    const t = mundo();
    const c = await conComprobante(t, pesos, precio);
    const r = await reportar(t, { id: c.id, intento: 1, estado: 'encontrada', monto_cep: pesos * 100, cuenta_ok: true });
    assert.deepEqual(r.cuerpo, { ok: true, estado: 'banxico_ok', aplicado: false }, String(pesos));
    assert.deepEqual([reporteDe(t.db, c.folio).estado, fila(t.db, 'select saldo from pedidos where folio = ?', c.folio).saldo], ['pendiente', 0]);
    assert.match(t.correos[0].text, /Banxico confirmó la transferencia, pero no se pudo registrar sola/);
    t.db.close();
  }
  // Una pieza que cuesta menos que el apartado se paga completa; pagar todo de una vez también se registra solo.
  for (const [pesos, precio] of [[80, 8000], [280, 28000]] as const) {
    const t = mundo();
    const c = await conComprobante(t, pesos, precio);
    const r = await reportar(t, { id: c.id, intento: 1, estado: 'encontrada', monto_cep: pesos * 100, cuenta_ok: true });
    assert.equal(r.cuerpo.aplicado, true, String(pesos));
    await t.esperar();
    assert.match(t.chat[0], /Ya quedó pagado: solo pasa a recogerlo\.\n📍 /);
    t.db.close();
  }
});

test('si la tienda lo registra o lo rechaza antes, sale de la cola y el resultado de Banxico ya no cambia nada', async () => {
  const t = mundo();
  const c = await conComprobante(t);
  assert.equal((await t.pedir(`/api/pedidos/${c.folio}/rechazar-pago`, { motivo: 'No es de esta cuenta.' })).status, 200);
  await t.esperar();
  assert.deepEqual(await pendientes(t), []);
  const r = await reportar(t, { id: c.id, intento: 1, estado: 'encontrada', monto_cep: 10000, cuenta_ok: true });
  assert.equal(r.cuerpo.repetido, true);
  assert.equal(fila(t.db, 'select saldo from pedidos where folio = ?', c.folio).saldo, 0);
  t.db.close();
});

test('reportes mal formados, de un reporte que no existe, o sin el service token', async () => {
  const t = mundo();
  const c = await conComprobante(t);
  assert.equal((await reportar(t, { id: 'x', intento: 1, estado: 'encontrada' })).status, 400);
  assert.equal((await reportar(t, { id: c.id, intento: 1, estado: 'encontrada' })).status, 400);   // sin monto ni cuenta
  assert.equal((await reportar(t, { id: c.id, intento: 1, estado: 'otra' })).status, 400);
  assert.equal((await reportar(t, { id: 99999, intento: 1, estado: 'no_existe' })).status, 404);
  (t.env as any).DEV_SERVICIO = undefined;
  assert.equal((await reportar(t, { id: c.id, intento: 1, estado: 'no_existe' })).status, 401);
  assert.equal((await t.pedir('/api/cep/pendientes?tipo=reporte')).status, 401);
  assert.equal(reporteDe(t.db, c.folio).cep_intentos, 0);
  t.db.close();
});

test('cron: un reporte que lleva más de una hora en la cola (el script no corre) pasa a revisión con su aviso; uno reciente no se toca', async () => {
  const t = mundo();
  const viejo = await conComprobante(t);
  t.db.prepare('update pagos_reportados set reportado_en = ? where id = ?').run(hace(61), viejo.id);
  t.db.prepare('update pedidos set telefono = ? where folio = ?').run('4420000001', viejo.folio);   // el segundo apartado es de la misma persona: que no choque
  const nuevo = await conComprobante(t);
  assert.equal(await vencerVerificaciones(t.env), 1);
  assert.equal(reporteDe(t.db, viejo.folio).cep_estado, 'no_encontrada');
  assert.equal(reporteDe(t.db, nuevo.folio).cep_estado, 'pendiente');
  assert.equal(t.correos.length, 1);
  assert.match(t.correos[0].text, new RegExp(`P-${viejo.folio} \\(WhatsApp\\): no se pudo consultar a Banxico`));
  assert.deepEqual(t.chat, [`Todavía no pude confirmar con el banco tu pago de P-${viejo.folio}. El equipo lo revisa y te avisa por este chat.`]);
  assert.equal(await vencerVerificaciones(t.env), 0);   // una sola vez
  t.db.close();
});
