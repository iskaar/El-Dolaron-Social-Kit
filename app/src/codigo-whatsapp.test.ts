// node --test src/codigo-whatsapp.test.ts
// #1137: código para gastar Dolarones mandado por WhatsApp, contra SQLite real y todas las migraciones. Meta se simula.
import test from 'node:test';
import assert from 'node:assert/strict';
import { permiso } from './cuentas.ts';
import { seisDigitos } from './codigo-whatsapp.ts';
import { tienda, codigoPrueba, DUENO, PRODUCTO } from './prueba-d1.ts';

let telefonos = 4441000000;
const venta = (extra: Record<string, unknown> = {}) => ({
  id:crypto.randomUUID(), lineas:[{ producto_id:PRODUCTO, cantidad:4 }], forma_pago:'efectivo', efectivo:1000_00, ...extra,
});

type Envio = { url: string; cuerpo: any };
/** Tienda con WhatsApp configurado y Meta simulada: `envios` guarda lo que se le mandó; `respuesta` decide qué contesta. */
function abrir({ configurado = true } = {}) {
  const t = tienda();
  if (configurado) Object.assign(t.env, { WHATSAPP_ACCESS_TOKEN:'token-prueba', WHATSAPP_PHONE_NUMBER_ID:'111,222', WHATSAPP_PLANTILLA_CODIGO:'codigo_dolarones' });
  const envios: Envio[] = [];
  const meta = { respuesta: () => new Response(JSON.stringify({ messages:[{ id:'wamid.prueba' }] }), { status:200 }) };
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const destino = String(url instanceof Request ? url.url : url);
    if (!destino.startsWith('https://graph.facebook.com/')) return original(url, init);
    envios.push({ url:destino, cuerpo:JSON.parse(String(init?.body ?? '{}')) });
    return meta.respuesta();
  }) as typeof fetch;
  const alta = async () => {
    const r = await t.pedir('/api/socios', { id:crypto.randomUUID(), nombre:'Cliente', telefono:String(telefonos++), acepta_bases:true, declara_mayor_edad:true });
    assert.equal(r.status, 201);
    await t.pedir('/api/portal/llegada', { codigo: await codigoPrueba(t.db, r.cuerpo.id) });   // premio de apertura: 500 D
    return r.cuerpo as { id: string; telefono: string; numero: number };
  };
  const mandar = (socio: { id: string }) => t.pedir('/api/socios/whatsapp', { cliente_id:socio.id });
  /** Lo que Meta recibió en el último envío. */
  const ultimoCodigo = () => envios.at(-1)!.cuerpo.template.components[0].parameters[0].text as string;
  const verificar = (socio: { id: string }, codigo: string) => t.pedir('/api/socios/whatsapp/verificar', { cliente_id:socio.id, codigo });
  /** El tope de reenvío es de 30 s: corre los envíos hacia atrás para poder mandar otro. */
  const pasarTiempo = (ms: number) => t.db.prepare('update codigos_whatsapp_envios set creado_en = ?').run(new Date(Date.now() - ms).toISOString());
  const cerrar = () => { globalThis.fetch = original; t.db.close(); };
  return { ...t, envios, meta, alta, mandar, ultimoCodigo, verificar, pasarTiempo, cerrar };
}

test('seis dígitos, siempre 6 y solo números', () => {
  for (let i = 0; i < 200; i++) assert.match(seisDigitos(), /^\d{6}$/);
});

test('sin token, número o plantilla: la caja no ofrece el botón y el envío responde 503', async () => {
  const t = abrir({ configurado:false });
  try {
    const socio = await t.alta();
    assert.equal((await t.pedir('/api/vales/config')).cuerpo.whatsapp_codigo, false);
    assert.equal((await t.mandar(socio)).status, 503);
    Object.assign(t.env, { WHATSAPP_ACCESS_TOKEN:'x', WHATSAPP_PHONE_NUMBER_ID:'1' });
    assert.equal((await t.pedir('/api/vales/config')).cuerpo.whatsapp_codigo, false);
    Object.assign(t.env, { WHATSAPP_PLANTILLA_CODIGO:'codigo_dolarones' });
    assert.equal((await t.pedir('/api/vales/config')).cuerpo.whatsapp_codigo, true);
    assert.equal(t.envios.length, 0);
  } finally { t.cerrar(); }
});

test('manda la plantilla al teléfono del socio desde el primer número y guarda solo la huella', async () => {
  const t = abrir();
  try {
    const socio = await t.alta();
    const r = await t.mandar(socio);
    assert.equal(r.status, 201);
    assert.equal(r.cuerpo.termina, socio.telefono.slice(-4));
    assert.equal(r.cuerpo.maximo, 50000);
    assert.ok(Date.parse(r.cuerpo.expira_en) > Date.now() + 4 * 60_000);
    assert.equal(r.cuerpo.codigo, undefined, 'la caja nunca recibe el código');
    assert.equal(t.envios.length, 1);
    const { url, cuerpo } = t.envios[0];
    assert.equal(url, 'https://graph.facebook.com/v26.0/111/messages');
    assert.equal(cuerpo.to, '52' + socio.telefono);
    assert.equal(cuerpo.template.name, 'codigo_dolarones');
    assert.equal(cuerpo.template.language.code, 'es_MX');
    const codigo = t.ultimoCodigo();
    assert.match(codigo, /^\d{6}$/);
    assert.deepEqual(cuerpo.template.components[1], { type:'button', sub_type:'url', index:'0', parameters:[{ type:'text', text:codigo }] });
    const fila = t.db.prepare('select * from codigos_cliente where cliente_id = ?').get(socio.id)!;
    assert.equal(fila.auth_uid, 'whatsapp');
    assert.equal(fila.maximo, 50000);
    assert.match(String(fila.token_hash), /^[0-9a-f]{64}$/);
    const envio = t.db.prepare('select * from codigos_whatsapp_envios').get()!;
    assert.equal(envio.resultado, 'enviado');
    assert.equal(envio.autor, DUENO);
    assert.equal(envio.mensaje_id, 'wamid.prueba');
    assert.ok(!JSON.stringify(envio).includes(codigo) && !JSON.stringify(envio).includes(socio.telefono));
  } finally { t.cerrar(); }
});

test('el código validado paga con Dolarones una sola vez', async () => {
  const t = abrir();
  try {
    const socio = await t.alta();
    assert.equal((await t.mandar(socio)).status, 201);
    const v = await t.verificar(socio, t.ultimoCodigo());
    assert.equal(v.status, 200);
    assert.equal(v.cuerpo.id, socio.id);
    assert.equal(v.cuerpo.maximo, 50000);
    assert.equal(v.cuerpo.disponible, 50000);
    assert.equal(v.cuerpo.codigo, 'DW-' + t.ultimoCodigo());
    // Validar no consume: la venta sí.
    const pago = venta({ cliente_id:socio.id, codigo_socio:v.cuerpo.codigo, dolarones:30000, efectivo:70000 });
    assert.equal((await t.pedir('/api/ventas', pago)).status, 201);
    assert.equal((await t.pedir('/api/socios?q=' + socio.numero)).cuerpo.disponible, 20000);
    assert.equal((await t.pedir('/api/ventas', { ...pago, id:crypto.randomUUID() })).status, 403);
    assert.equal((await t.verificar(socio, t.ultimoCodigo())).status, 403);
    // Reenviar la misma venta no consume dos veces.
    assert.equal((await t.pedir('/api/ventas', pago)).cuerpo.duplicada, true);
  } finally { t.cerrar(); }
});

test('el código de un socio no sirve para otro ni para más de lo que tenía al mandarlo', async () => {
  const t = abrir();
  try {
    const a = await t.alta(), b = await t.alta();
    assert.equal((await t.mandar(a)).status, 201);
    const codigo = 'DW-' + t.ultimoCodigo();
    assert.equal((await t.verificar(b, t.ultimoCodigo())).status, 403);
    assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:b.id, codigo_socio:codigo, dolarones:10000 }))).status, 403);
    assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:a.id, codigo_socio:codigo, dolarones:50001, efectivo:100000 }))).status, 403);
    assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:a.id, codigo_socio:codigo, dolarones:50000, efectivo:50000 }))).status, 201);
  } finally { t.cerrar(); }
});

test('5 tecleos equivocados (en «Validar» o en la venta) anulan el código', async () => {
  const t = abrir();
  try {
    const socio = await t.alta();
    assert.equal((await t.mandar(socio)).status, 201);
    const bueno = t.ultimoCodigo();
    const malo = bueno === '000000' ? '111111' : '000000';
    const r1 = await t.verificar(socio, malo);
    assert.equal(r1.status, 403);
    assert.match(r1.cuerpo.error, /Quedan 4 intentos/);
    // Un intento por la venta cuenta igual.
    assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:socio.id, codigo_socio:'DW-' + malo, dolarones:10000 }))).status, 403);
    assert.match((await t.verificar(socio, malo)).cuerpo.error, /Quedan 2 intentos/);
    assert.match((await t.verificar(socio, malo)).cuerpo.error, /Queda 1 intento/);
    assert.match((await t.verificar(socio, malo)).cuerpo.error, /se anuló/);
    // Ya ni el bueno.
    assert.equal((await t.verificar(socio, bueno)).status, 403);
    assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:socio.id, codigo_socio:'DW-' + bueno, dolarones:10000 }))).status, 403);
    // Un código nuevo empieza de cero.
    t.pasarTiempo(60_000);
    assert.equal((await t.mandar(socio)).status, 201);
    assert.equal((await t.verificar(socio, t.ultimoCodigo())).status, 200);
  } finally { t.cerrar(); }
});

test('un importe de más no cuenta como tecleo equivocado', async () => {
  const t = abrir();
  try {
    const socio = await t.alta();
    assert.equal((await t.mandar(socio)).status, 201);
    const codigo = 'DW-' + t.ultimoCodigo();
    for (let i = 0; i < 6; i++)
      assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:socio.id, codigo_socio:codigo, dolarones:60000, efectivo:40000 }))).status, 403);
    assert.equal(t.db.prepare('select intentos from codigos_whatsapp_envios').get()!.intentos, 0);
    assert.equal((await t.verificar(socio, t.ultimoCodigo())).status, 200);
  } finally { t.cerrar(); }
});

test('tope de envíos: uno cada 30 s y 3 cada 15 minutos por socio', async () => {
  const t = abrir();
  try {
    const socio = await t.alta(), otro = await t.alta();
    assert.equal((await t.mandar(socio)).status, 201);
    const espera = await t.mandar(socio);
    assert.equal(espera.status, 429);
    assert.match(espera.cuerpo.error, /30 segundos/);
    assert.equal((await t.mandar(otro)).status, 201, 'el tope es por socio');
    t.pasarTiempo(60_000);
    assert.equal((await t.mandar(socio)).status, 201);
    t.pasarTiempo(60_000);
    assert.equal((await t.mandar(socio)).status, 201);
    t.pasarTiempo(60_000);
    const tope = await t.mandar(socio);
    assert.equal(tope.status, 429);
    assert.match(tope.cuerpo.error, /3 códigos/);
    t.pasarTiempo(16 * 60_000);
    assert.equal((await t.mandar(socio)).status, 201);
    assert.equal(t.envios.length, 5);
  } finally { t.cerrar(); }
});

test('si Meta rechaza, no queda código y el del portal sigue valiendo', async () => {
  const t = abrir();
  try {
    const socio = await t.alta();
    const portal = await codigoPrueba(t.db, socio.id);
    t.meta.respuesta = () => new Response(JSON.stringify({ error:{ code:131026 } }), { status:400 });
    const r = await t.mandar(socio);
    assert.equal(r.status, 502);
    assert.match(r.cuerpo.error, /No se pudo mandar el WhatsApp/);
    assert.equal(t.db.prepare('select resultado from codigos_whatsapp_envios').get()!.resultado, 'fallo');
    assert.notEqual(t.db.prepare('select auth_uid from codigos_cliente where cliente_id = ?').get(socio.id)!.auth_uid, 'whatsapp');
    assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:socio.id, codigo_socio:portal, dolarones:10000 }))).status, 201);
  } finally { t.cerrar(); }
});

test('mandar por WhatsApp anula el código del portal, y generar uno en el portal anula el de WhatsApp', async () => {
  const t = abrir();
  try {
    const socio = await t.alta();
    const portal = await codigoPrueba(t.db, socio.id);
    assert.equal((await t.mandar(socio)).status, 201);
    assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:socio.id, codigo_socio:portal, dolarones:10000 }))).status, 403);
    assert.equal((await t.pedir('/api/socios/codigo', { codigo:portal })).status, 403);
    const whatsapp = 'DW-' + t.ultimoCodigo();
    await codigoPrueba(t.db, socio.id);
    assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:socio.id, codigo_socio:whatsapp, dolarones:10000 }))).status, 403);
  } finally { t.cerrar(); }
});

test('sin saldo disponible, o con datos inválidos, no se manda nada', async () => {
  const t = abrir();
  try {
    const socio = await t.alta();
    t.db.prepare('update dolarones_lotes set restante = 0 where cliente_id = ?').run(socio.id);
    assert.equal((await t.mandar(socio)).status, 409);
    assert.equal((await t.pedir('/api/socios/whatsapp', { cliente_id:'no-es-uuid' })).status, 400);
    assert.equal((await t.pedir('/api/socios/whatsapp', { cliente_id:crypto.randomUUID() })).status, 404);
    assert.equal((await t.verificar(socio, '12345')).status, 400);
    assert.equal((await t.verificar(socio, '123456')).status, 403);
    assert.equal(t.envios.length, 0);
  } finally { t.cerrar(); }
});

test('mismas cuentas que buscar socio por código', () => {
  assert.deepEqual(permiso('/api/socios/whatsapp', 'POST'), permiso('/api/socios/codigo', 'POST'));
  assert.deepEqual(permiso('/api/socios/whatsapp/verificar', 'POST'), permiso('/api/socios/codigo', 'POST'));
});
