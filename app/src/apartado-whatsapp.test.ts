// node --test src/apartado-whatsapp.test.ts
// Apartar desde el chat de WhatsApp (#1154): el asistente aparta una pieza, entrega la foto del comprobante y la persona recibe en su
// chat el «pago confirmado» o el rechazo. SQLite real con todas las migraciones, detrás del fetch del Worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.ts';
import { tienda, datosTransferencia } from './prueba-d1.ts';
import { vencerPedidos } from './pedidos.ts';

const TOKEN = 'token-de-prueba-largo-0123456789';
const CHAT = '5214421234567';
const TELEFONO = '4421234567';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const cabecera = { 'x-asistente-token': TOKEN };

let consecutivo = 9000;
function pieza(db: DatabaseSync, extra: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  const fila = { id, codigo: `ED-${String(++consecutivo).padStart(6, '0')}`, nombre: 'Blusa de algodón', categoria: 'ropa', talla: 'M',
    marca: 'Target', precio: 28000, precio_lista: 30000, estado_analisis: 'listo', estado_fisico: 'nuevo', stock: 1, sin_inventario: 0,
    destino: 'etiqueta', foto_key: `fotos/${id}.jpg`, propietario: 'dolaron', semana_ingreso: 'S43',
    creado_en: new Date().toISOString(), actualizado_en: new Date().toISOString(), ...extra };
  db.prepare(`insert into productos (${Object.keys(fila).join(',')}) values (${Object.keys(fila).map(() => '?').join(',')})`).run(...Object.values(fila) as never[]);
  return fila;
}
const fila = (db: DatabaseSync, sql: string, ...args: unknown[]) => db.prepare(sql).get(...args as never[]) as Record<string, any>;
const stockDe = (db: DatabaseSync, id: string) => fila(db, 'select stock from productos where id = ?', id).stock as number;

/** KV del Worker de WhatsApp, lo justo: `get` (texto o json) y `put`. */
function almacen(datos: Record<string, string> = {}) {
  const guardados = new Map<string, string>(Object.entries(datos));
  const kv = {
    get: async (nombre: string, tipo?: string) => { const v = guardados.get(nombre) ?? null; return v !== null && tipo === 'json' ? JSON.parse(v) : v; },
    put: async (nombre: string, valor: string) => { guardados.set(nombre, valor); },
    list: async ({ prefix }: { prefix: string }) => ({ keys: [...guardados.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
  } as unknown as KVNamespace;
  return { kv, guardados };
}

type Tienda = ReturnType<typeof tienda>;
function mundo() {
  const t = tienda();
  const e = t.env as unknown as Record<string, unknown>;
  e.ASISTENTE_TOKEN = TOKEN;
  e.PORTAL_DATOS_PAGO = 'Banco de prueba\nCLABE 000000000000000000\nTitular de prueba';
  return t;
}
const apartar = (t: Tienda, codigo: string, extra: Record<string, unknown> = {}) =>
  t.pedir('/api/asistente/apartar', { id: crypto.randomUUID(), codigo, nombre: 'Carla Cliente', telefono: TELEFONO, chat: CHAT, ...extra }, 'POST', cabecera);
const comprobante = async (t: Tienda, telefono = TELEFONO, id = crypto.randomUUID(), cuerpo: BodyInit = JPEG, tipo = 'image/jpeg') => {
  const r = await worker.fetch!(new Request(`https://tienda.interno/api/asistente/comprobante?telefono=${telefono}&id=${id}`,
    { method: 'POST', headers: { 'content-type': tipo, ...cabecera }, body: cuerpo }) as never, t.env, t.ctx as never);
  return { status: r.status, cuerpo: (await r.json().catch(() => ({}))) as Record<string, any> };
};
/** Simula la lectura del comprobante (Claude) y el envío a Meta; devuelve lo que salió a Meta. */
function red(t: Tienda, lectura: Record<string, unknown> | null = { clave_rastreo: datosTransferencia(0).clave_rastreo, banco_emisor: '40012', monto_mxn: 100, fecha: '2026-12-17' }) {
  (t.env as any).ANTHROPIC_API_KEY = 'prueba';
  const meta: { url: string; cuerpo: any }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, opciones: RequestInit = {}) => {
    if (String(url).includes('graph.facebook.com')) {
      meta.push({ url: String(url), cuerpo: JSON.parse(String(opciones.body)) });
      return new Response(JSON.stringify({ messages: [{ id: `wamid.${meta.length}` }] }), { headers: { 'content-type': 'application/json' } });
    }
    if (lectura === null) return new Response('boom', { status: 500 });
    return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(lectura) }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  test.after(() => { globalThis.fetch = original; });
  return { meta, restaurar: () => { globalThis.fetch = original; } };
}
/** La persona acaba de escribir: dentro de la ventana de 24 h los avisos salen como texto (#1253). */
const escribio = (chat = CHAT, hace = 0) => JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: {
  messages: [{ id: 'wamid.entrante', from: chat, type: 'text', text: { body: 'hola' }, timestamp: String(Math.floor((Date.now() - hace) / 1000)) }] } }] }] });
const conWhatsApp = (t: Tienda, datos: Record<string, string> = {}) => {
  const a = almacen({ 'event:entrante': escribio(), ...datos });
  Object.assign(t.env as any, { WHATSAPP_EVENTOS: a.kv, WHATSAPP_ACCESS_TOKEN: 'token-meta', WHATSAPP_PHONE_NUMBER_ID: '1111' });
  return a;
};

test('apartar: pedido del canal whatsapp, sin dinero, 24 h, una pieza, y la respuesta trae lo que el mensaje de pago necesita', async () => {
  const t = mundo();
  const p = pieza(t.db);
  const antes = Date.now();
  const r = await apartar(t, p.codigo.toLowerCase(), { numero_id: '2222' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual(Object.keys(r.cuerpo).sort(), ['a_pagar', 'concepto', 'datos_pago', 'pagado', 'pedido']);
  assert.equal(r.cuerpo.pagado, 0);
  assert.equal(r.cuerpo.a_pagar, 10000);
  assert.equal(r.cuerpo.concepto, `P-${r.cuerpo.pedido.folio}`);
  assert.match(r.cuerpo.datos_pago, /CLABE 000000000000000000/);
  assert.deepEqual(r.cuerpo.pedido.lineas, [{ codigo: p.codigo, nombre: 'Blusa de algodón', precio: 28000 }]);
  assert.equal(r.cuerpo.pedido.recoge_en_nombre, 'Soledad');
  const d = fila(t.db, 'select * from pedidos where folio = ?', r.cuerpo.pedido.folio);
  assert.deepEqual([d.vendedora, d.cliente, d.telefono, d.entrega, d.estado, d.anticipo, d.saldo, d.caja, d.recoge_en],
    ['whatsapp', 'Carla Cliente', TELEFONO, 'tienda', 'apartado', 0, 0, '', 'soledad']);
  const plazo = Date.parse(d.vence_en) - antes;
  assert.ok(plazo > 23.9 * 3_600_000 && plazo < 24.1 * 3_600_000);
  assert.equal(stockDe(t.db, p.id), 0);   // ya no está a la venta
  assert.deepEqual({ ...fila(t.db, 'select chat, numero_id from pedidos_whatsapp where pedido_id = ?', d.id) }, { chat: CHAT, numero_id: '2222' });
  t.db.close();
});

test('apartar: el mismo id no aparta dos veces; otra persona con ese id, 409', async () => {
  const t = mundo();
  const p = pieza(t.db);
  const id = crypto.randomUUID();
  const a = await apartar(t, p.codigo, { id });
  const b = await apartar(t, p.codigo, { id });
  assert.deepEqual([a.status, b.status], [201, 200]);
  assert.equal(b.cuerpo.pedido.folio, a.cuerpo.pedido.folio);
  assert.equal(fila(t.db, 'select count(*) as n from pedidos').n, 1);
  assert.equal((await apartar(t, p.codigo, { id, telefono: '4449999999', chat: '5214449999999' })).status, 409);
  // Otro mensaje de la misma persona pidiendo la misma pieza (id nuevo): es su apartado, no «ya no está disponible».
  const c = await apartar(t, p.codigo, { nombre: 'Carla C.' });   // aunque escriba su nombre distinto
  assert.deepEqual([c.status, c.cuerpo.pedido.folio], [200, a.cuerpo.pedido.folio]);
  assert.equal(fila(t.db, 'select count(*) as n from pedidos').n, 1);
  t.db.close();
});

test('apartar: sin token no hay ruta; datos inválidos, pieza inexistente, ya apartada y tope de 3 dicen su motivo y no dejan nada', async () => {
  const t = mundo();
  const p = pieza(t.db);
  assert.equal((await t.pedir('/api/asistente/apartar', { id: crypto.randomUUID(), codigo: p.codigo, nombre: 'X Y', telefono: TELEFONO, chat: CHAT })).status, 401);
  for (const [extra, motivo] of [[{ telefono: '123' }, 'telefono'], [{ nombre: ' ' }, 'nombre'], [{ nombre: 'x'.repeat(81) }, 'nombre'],
    [{ chat: 'no es un chat' }, 'chat'], [{ numero_id: 'abc' }, 'chat'], [{ id: 'no-uuid' }, 'solicitud']] as const) {
    const r = await apartar(t, p.codigo, extra);
    assert.deepEqual([r.status, r.cuerpo.motivo], [400, motivo], JSON.stringify(extra));
  }
  assert.deepEqual(await apartar(t, 'ED-1; drop').then((r) => [r.status, r.cuerpo.motivo]), [400, 'codigo']);
  assert.deepEqual(await apartar(t, 'ED-999999').then((r) => [r.status, r.cuerpo.motivo]), [404, 'no_disponible']);
  assert.equal(fila(t.db, 'select count(*) as n from pedidos').n, 0);
  assert.equal(stockDe(t.db, p.id), 1);
  assert.equal((await apartar(t, p.codigo)).status, 201);
  const otra = await apartar(t, p.codigo, { telefono: '4449999999', chat: '5214449999999' });   // la misma pieza, otra persona
  assert.deepEqual([otra.status, otra.cuerpo.motivo], [409, 'no_disponible']);
  for (let i = 0; i < 2; i++) assert.equal((await apartar(t, pieza(t.db).codigo)).status, 201);
  const cuarta = pieza(t.db);
  const tope = await apartar(t, cuarta.codigo);
  assert.deepEqual([tope.status, tope.cuerpo.motivo], [409, 'tope']);
  assert.equal(stockDe(t.db, cuarta.id), 1);
  t.db.close();
});

test('apartar: se recoge en la tienda donde está la pieza', async () => {
  const t = mundo();
  const p = pieza(t.db, { stock: 0 });
  t.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'romero', 1, '')").run(p.id);
  const r = await apartar(t, p.codigo);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.pedido.recoge_en_nombre, 'Coronel Romero');
  const d = fila(t.db, 'select d.recoge_en, l.tienda from pedidos d join pedido_lineas l on l.pedido_id = d.id where d.folio = ?', r.cuerpo.pedido.folio);
  assert.deepEqual([d.recoge_en, d.tienda], ['romero', 'romero']);
  t.db.close();
});

test('apartar (#1161 WA-05): con la pieza en dos tiendas se recoge en la que eligió la persona; una tienda inválida se ignora', async () => {
  const t = mundo();
  const p = pieza(t.db);   // 1 en Soledad
  t.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 1, '')").run(p.id);
  const r = await apartar(t, p.codigo, { tienda: 'salk' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const d = fila(t.db, 'select d.recoge_en, l.tienda from pedidos d join pedido_lineas l on l.pedido_id = d.id where d.folio = ?', r.cuerpo.pedido.folio);
  assert.deepEqual([d.recoge_en, d.tienda], ['salk', 'salk']);
  assert.equal(stockDe(t.db, p.id), 1);   // la de Soledad sigue a la venta
  const q = pieza(t.db);
  const r2 = await apartar(t, q.codigo, { tienda: 'no-es-tienda' });
  assert.equal(r2.status, 201, JSON.stringify(r2.cuerpo));
  assert.equal(fila(t.db, 'select recoge_en from pedidos where folio = ?', r2.cuerpo.pedido.folio).recoge_en, 'soledad');
  t.db.close();
});

test('comprobante: la foto queda como pago reportado del apartado más antiguo por pagar; el apartado no vence y no se da por pagado', async () => {
  const t = mundo();
  red(t);
  const a = (await apartar(t, pieza(t.db).codigo)).cuerpo.pedido.folio as number;
  const b = (await apartar(t, pieza(t.db).codigo)).cuerpo.pedido.folio as number;
  const id = crypto.randomUUID();
  const r = await comprobante(t, TELEFONO, id);
  assert.deepEqual([r.status, r.cuerpo], [201, { folio: a, monto: 10000, legible: true, verificando: false }]);   // sin CEP_REPORTES, a mano
  // Nunca devuelve la clave ni el banco al Worker de WhatsApp.
  assert.doesNotMatch(JSON.stringify(r.cuerpo), /40012|clave/i);
  const rep = fila(t.db, 'select r.*, d.folio from pagos_reportados r join pedidos d on d.id = r.pedido_id');
  assert.deepEqual([rep.folio, rep.estado, rep.reportado_por, rep.banco_emisor, rep.monto, rep.fecha_comprobante], [a, 'pendiente', 'whatsapp', '40012', 10000, '2026-12-17']);
  assert.match(rep.comprobante_key, /^comprobantes\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(fila(t.db, 'select saldo, estado from pedidos where folio = ?', a).saldo, 0);
  // El mismo mensaje reintentado: el mismo reporte, sin otra foto.
  assert.deepEqual(await comprobante(t, TELEFONO, id).then((x) => [x.status, x.cuerpo.folio]), [200, a]);
  assert.equal(fila(t.db, 'select count(*) as n from comprobantes_subidos').n, 1);
  // Otra foto con la MISMA clave: no sirve para el segundo apartado.
  const repetida = await comprobante(t);
  assert.deepEqual([repetida.status, repetida.cuerpo.motivo, repetida.cuerpo.folio], [409, 'clave_usada', b]);
  // Con un reporte por revisar, el cron no lo vence aunque pase el plazo; el que no tiene reporte sí vence y su pieza vuelve.
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 25 * 3_600_000)), 1);
  assert.deepEqual(t.db.prepare('select folio, estado from pedidos order by folio').all().map((x: any) => [x.folio, x.estado]), [[a, 'apartado'], [b, 'vencido']]);
  // /pedidos lo muestra como pago por WhatsApp, a nombre de la persona.
  const lista = (await t.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos.find((x: any) => x.folio === a);
  assert.deepEqual([lista.reporte.revendedora, lista.reporte.por_whatsapp, lista.reporte.desde_portal], ['Carla Cliente', 1, 0]);
  t.db.close();
});

test('comprobante (#1161 WA-04): con `folio` del mismo chat paga ese apartado; un folio ajeno o inválido cae en el más antiguo', async () => {
  const t = mundo();
  const r1 = red(t, null);   // ilegibles: sin clave, para que dos reportes no choquen por clave repetida
  const a = (await apartar(t, pieza(t.db).codigo)).cuerpo.pedido.folio as number;
  const b = (await apartar(t, pieza(t.db).codigo)).cuerpo.pedido.folio as number;
  const ajeno = (await apartar(t, pieza(t.db).codigo, { telefono: '4449999999', chat: '5214449999999' })).cuerpo.pedido.folio as number;
  const con = (folio: unknown) => worker.fetch!(new Request(`https://tienda.interno/api/asistente/comprobante?telefono=${TELEFONO}&id=${crypto.randomUUID()}&folio=${folio}`,
    { method: 'POST', headers: { 'content-type': 'image/jpeg', ...cabecera }, body: JPEG }) as never, t.env, t.ctx as never)
    .then(async (r) => [r.status, ((await r.json()) as any).folio]);
  assert.deepEqual(await con(b), [201, b]);
  assert.deepEqual(await con(ajeno), [201, a]);   // el folio de otro teléfono no cuenta: el más antiguo por pagar
  assert.deepEqual(await con('x'), [409, a]);     // ya no queda otro por pagar: el que está en revisión
  assert.equal(fila(t.db, 'select count(*) as n from pagos_reportados r join pedidos d on d.id = r.pedido_id where d.folio = ?', ajeno).n, 0);
  r1.restaurar();
  t.db.close();
});

test('comprobante: sin apartado por pagar, con uno ya en revisión, foto ilegible, formato y teléfono inválidos', async () => {
  const t = mundo();
  const r1 = red(t, null);   // la lectura falla: el reporte queda solo con la foto, para revisión a mano
  assert.deepEqual(await comprobante(t).then((x) => [x.status, x.cuerpo.motivo]), [404, 'sin_apartado']);
  assert.equal((await comprobante(t, '123')).status, 400);
  assert.equal((await comprobante(t, TELEFONO, 'no-uuid')).status, 400);
  const a = (await apartar(t, pieza(t.db).codigo)).cuerpo.pedido.folio as number;
  assert.deepEqual(await comprobante(t, '4449999999').then((x) => [x.status, x.cuerpo.motivo]), [404, 'sin_apartado']);   // otro teléfono no paga el ajeno
  // Un apartado del portal de ese mismo teléfono no se paga por el chat: se paga en el portal.
  t.db.prepare("update pedidos set vendedora = 'portal' where folio = ?").run(a);
  assert.deepEqual(await comprobante(t).then((x) => [x.status, x.cuerpo.motivo]), [404, 'sin_apartado']);
  t.db.prepare("update pedidos set vendedora = 'whatsapp' where folio = ?").run(a);
  assert.deepEqual(await comprobante(t, TELEFONO, crypto.randomUUID(), 'no soy imagen', 'image/png').then((x) => [x.status, x.cuerpo.motivo]), [415, 'imagen']);
  const r = await comprobante(t);
  assert.deepEqual([r.status, r.cuerpo], [201, { folio: a, monto: null, legible: false, verificando: false }]);
  const rep = fila(t.db, 'select clave_rastreo, banco_emisor, monto, estado from pagos_reportados');
  assert.deepEqual({ ...rep }, { clave_rastreo: null, banco_emisor: null, monto: null, estado: 'pendiente' });
  assert.deepEqual(await comprobante(t).then((x) => [x.status, x.cuerpo.motivo, x.cuerpo.folio]), [409, 'en_revision', a]);
  r1.restaurar();
  t.db.close();
});

test('la tienda acepta el pago con el abono de siempre: la persona recibe «pago confirmado» en su chat y queda en el historial', async () => {
  const t = mundo();
  const r = red(t);
  const kv = conWhatsApp(t, { [`historial:${CHAT}`]: JSON.stringify([{ role: 'user', content: '[Foto del comprobante]' }, { role: 'assistant', content: 'Recibí tu comprobante.' }]) });
  const p = pieza(t.db);
  const folio = (await apartar(t, p.codigo, { numero_id: '2222' })).cuerpo.pedido.folio as number;
  assert.equal((await comprobante(t)).status, 201);
  const k = fila(t.db, 'select clave_rastreo from pagos_reportados').clave_rastreo as string;
  const abono = await t.pedir(`/api/pedidos/${folio}/abonos`, { id: crypto.randomUUID(), importe: 10000, forma_pago: 'transferencia', caja: 'Caja 1',
    clave_rastreo: k, monto_transferido: 10000, banco_emisor: '40012' });
  assert.equal(abono.status, 200, JSON.stringify(abono.cuerpo));
  await t.esperar();
  assert.equal(fila(t.db, 'select estado from pagos_reportados').estado, 'aceptado');
  assert.equal(r.meta.length, 1);
  assert.equal(r.meta[0].url, 'https://graph.facebook.com/v26.0/2222/messages');   // sale del número que recibió el chat
  assert.equal(r.meta[0].cuerpo.to, CHAT);
  const texto = r.meta[0].cuerpo.text.body as string;
  assert.match(texto, new RegExp(`^✅ Pago confirmado: recibimos \\$100\\.00 de tu apartado P-${folio}\\.\\nTe lo guardamos hasta el \\d{1,2} de [a-z]+ en la tienda Soledad\\. Al recoger pagas \\$180\\.00\\.\\n📍 Jardín Hidalgo 129\\n🕒 Todos los días · 11:00 a\\. m\\. a 8:00 p\\. m\\.$`));   // #1161 (WA-09): con dirección y horario
  const historial = JSON.parse(kv.guardados.get(`historial:${CHAT}`)!);
  assert.equal(historial.length, 2);
  assert.equal(historial[1].content, `Recibí tu comprobante.\n${texto}`);
  const saliente = JSON.parse([...kv.guardados.entries()].find(([c]) => c.startsWith('saliente:'))![1]);
  assert.deepEqual([saliente.para, saliente.enviado_por, saliente.texto], [CHAT, 'sistema', texto]);
  assert.equal(kv.guardados.has(`pausado:${CHAT}`), false);   // un aviso del sistema no pausa al asistente
  // Un abono posterior sin reporte no vuelve a avisar.
  assert.equal((await t.pedir(`/api/pedidos/${folio}/abonos`, { id: crypto.randomUUID(), importe: 5000, forma_pago: 'efectivo', caja: 'Caja 1' })).status, 200);
  await t.esperar();
  assert.equal(r.meta.length, 1);
  t.db.close();
});

test('la tienda rechaza el pago: la persona recibe el motivo en su chat; un pedido que no es de WhatsApp no avisa a nadie', async () => {
  const t = mundo();
  const r = red(t);
  conWhatsApp(t);
  const folio = (await apartar(t, pieza(t.db).codigo)).cuerpo.pedido.folio as number;
  assert.equal((await comprobante(t)).status, 201);
  assert.equal((await t.pedir(`/api/pedidos/${folio}/rechazar-pago`, { motivo: 'El monto no coincide.' })).status, 200);
  await t.esperar();
  assert.equal(r.meta.length, 1);
  assert.equal(r.meta[0].url, 'https://graph.facebook.com/v26.0/1111/messages');   // sin numero_id guardado, el de siempre
  assert.equal(r.meta[0].cuerpo.text.body, `No pudimos confirmar el pago de tu apartado P-${folio}: El monto no coincide.\nSi ya transferiste, mándame por aquí la foto del comprobante correcto.`);
  // Tras el rechazo puede mandar otro comprobante del mismo apartado (la clave nunca se registró como dinero).
  assert.deepEqual(await comprobante(t).then((x) => [x.status, x.cuerpo.folio]), [201, folio]);
  // Un pedido sin renglón en pedidos_whatsapp (portal, tienda, revendedora) no manda nada a ningún chat.
  t.db.prepare('delete from pedidos_whatsapp').run();
  assert.equal((await t.pedir(`/api/pedidos/${folio}/rechazar-pago`, { motivo: 'Tampoco.' })).status, 200);
  await t.esperar();
  assert.equal(r.meta.length, 1);
  t.db.close();
});

test('sin WhatsApp configurado (sandbox) el abono y el rechazo funcionan igual y no intentan enviar nada', async () => {
  const t = mundo();
  const r = red(t);
  const folio = (await apartar(t, pieza(t.db).codigo)).cuerpo.pedido.folio as number;
  assert.equal((await comprobante(t)).status, 201);
  assert.equal((await t.pedir(`/api/pedidos/${folio}/rechazar-pago`, { motivo: 'No llegó.' })).status, 200);
  await t.esperar();
  assert.equal(r.meta.length, 0);
  t.db.close();
});
