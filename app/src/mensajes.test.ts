// node --test src/mensajes.test.ts: conversaciones, ventana de 24 h y respuestas (Issues #287 y #290).
import test from 'node:test';
import assert from 'node:assert/strict';
import { conversaciones, responderApi } from './mensajes.ts';
import { permiso } from './cuentas.ts';

const AHORA = Date.parse('2026-10-12T20:00:00Z');
const evento = (mensajes: unknown[], contactos: unknown[] = []) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { contacts: contactos, messages: mensajes } }] }] });
const entrante = (id: string, de: string, cuando: string, texto = 'hola') => evento([{ id, from: de, type: 'text', text: { body: texto }, timestamp: String(Date.parse(cuando) / 1000) }], [{ wa_id: de, profile: { name: 'Ana' } }]);

function almacen(datos: Record<string, string> = {}) {
  const guardados = new Map<string, string>(Object.entries(datos));
  const kv = {
    list: async ({ prefix }: { prefix: string }) => ({ list_complete: true, keys: [...guardados.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, expiration: 1900000000 })) }),
    get: async (name: string) => guardados.get(name) ?? null,
    put: async (name: string, valor: string) => { guardados.set(name, valor); },
  } as unknown as KVNamespace;
  return { kv, guardados };
}
const enviosReales = (respuesta = 200, id = 'wamid.salida') => {
  const llamadas: { url: string; cuerpo: any; cabeceras: any }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, opciones: any) => {
    llamadas.push({ url, cuerpo: JSON.parse(opciones.body), cabeceras: opciones.headers });
    return new Response(JSON.stringify({ messages: [{ id }] }), { status: respuesta });
  }) as typeof fetch;
  return { llamadas, restaurar: () => { globalThis.fetch = original; } };
};
const pedir = (cuerpo: unknown) => new Request('https://personal.test/api/mensajes/responder', { method: 'POST', body: JSON.stringify(cuerpo) });

test('agrupa por cliente, con nombre, y marca si todavía se puede responder', async () => {
  const { kv } = almacen({
    'event:1': entrante('a', '5214421234567', '2026-10-12T19:00:00Z', 'Horario?'),
    'event:2': entrante('b', '5214429999999', '2026-10-10T10:00:00Z'),
  });
  const lista = (await conversaciones({ WHATSAPP_EVENTOS: kv } as Env, AHORA))!;
  assert.deepEqual(lista.map((c) => c.de), ['5214421234567', '5214429999999']);
  assert.equal(lista[0].nombre, 'Ana');
  assert.equal(lista[0].puede_responder, true);
  assert.equal(lista[1].puede_responder, false);
});

test('las respuestas del personal aparecen en la conversación con quien la envió', async () => {
  const { kv } = almacen({
    'event:1': entrante('a', '5214421234567', '2026-10-12T19:00:00Z'),
    'saliente:s1': JSON.stringify({ id: 's1', para: '5214421234567', texto: 'Claro', enviado_por: 'dueno@x.com', creado: '2026-10-12T19:05:00Z' }),
  });
  const [c] = (await conversaciones({ WHATSAPP_EVENTOS: kv } as Env, AHORA))!;
  assert.equal(c.mensajes.length, 2);
  assert.equal(c.mensajes[1].sentido, 'saliente');
  assert.equal(c.mensajes[1].enviado_por, 'dueno@x.com');
});

test('sin almacén (sandbox) no hay conversaciones', async () => {
  assert.equal(await conversaciones({} as Env), null);
});

test('responde dentro de 24 h, guarda la respuesta y no registra el texto en logs', async () => {
  const { kv, guardados } = almacen({ 'event:1': entrante('a', '5214421234567', new Date(Date.now() - 60_000).toISOString()) });
  const envios = enviosReales(200, 'wamid.nuevo');
  const errores: unknown[] = [];
  const original = console.error; console.error = (...a: unknown[]) => { errores.push(a); };
  try {
    const env = { WHATSAPP_EVENTOS: kv, WHATSAPP_ACCESS_TOKEN: 'token-prueba', WHATSAPP_PHONE_NUMBER_ID: '1433484303171531' } as unknown as Env;
    const r = await responderApi(pedir({ de: '5214421234567', texto: 'Sí, abrimos a las 11' }), env, 'dueno@x.com');
    assert.equal(r.status, 201);
    assert.equal(envios.llamadas[0].url, 'https://graph.facebook.com/v26.0/1433484303171531/messages');
    assert.equal(envios.llamadas[0].cabeceras.authorization, 'Bearer token-prueba');
    assert.equal(envios.llamadas[0].cuerpo.to, '5214421234567');
    const guardado = JSON.parse(guardados.get('saliente:wamid.nuevo')!);
    assert.equal(guardado.enviado_por, 'dueno@x.com');
    assert.equal(guardado.texto, 'Sí, abrimos a las 11');
    assert.equal(errores.length, 0);
  } finally { envios.restaurar(); console.error = original; }
});

test('fuera de la ventana de 24 h no envía nada', async () => {
  const { kv } = almacen({ 'event:1': entrante('a', '5214421234567', '2026-10-09T19:00:00Z') });
  const envios = enviosReales();
  try {
    const env = { WHATSAPP_EVENTOS: kv, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p' } as unknown as Env;
    const r = await responderApi(pedir({ de: '5214421234567', texto: 'hola' }), env, 'd@x.com');
    assert.equal(r.status, 409);
    assert.equal(envios.llamadas.length, 0);
  } finally { envios.restaurar(); }
});

test('entradas inválidas y falta de configuración se rechazan sin enviar', async () => {
  const { kv } = almacen({ 'event:1': entrante('a', '5214421234567', '2026-10-12T19:00:00Z') });
  const envios = enviosReales();
  try {
    const env = { WHATSAPP_EVENTOS: kv, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p' } as unknown as Env;
    assert.equal((await responderApi(pedir({ de: 'abc', texto: 'hola' }), env, 'd')).status, 400);
    assert.equal((await responderApi(pedir({ de: '5214421234567', texto: '   ' }), env, 'd')).status, 400);
    assert.equal((await responderApi(pedir({ de: '5214421234567', texto: 'x'.repeat(1001) }), env, 'd')).status, 400);
    assert.equal((await responderApi(pedir({ de: '5214421234567', texto: 'hola' }), { ...env, WHATSAPP_ACCESS_TOKEN: undefined } as Env, 'd')).status, 503);
    assert.equal(envios.llamadas.length, 0);
  } finally { envios.restaurar(); }
});

test('si Meta rechaza el envío, no se guarda como enviado', async () => {
  const { kv, guardados } = almacen({ 'event:1': entrante('a', '5214421234567', new Date(Date.now() - 60_000).toISOString()) });
  const envios = enviosReales(500);
  const original = console.error; console.error = () => {};
  try {
    const env = { WHATSAPP_EVENTOS: kv, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p' } as unknown as Env;
    assert.equal((await responderApi(pedir({ de: '5214421234567', texto: 'hola' }), env, 'd')).status, 502);
    assert.equal([...guardados.keys()].some((k) => k.startsWith('saliente:')), false);
  } finally { envios.restaurar(); console.error = original; }
});

test('la lectura y la respuesta son solo de gerencia', () => {
  assert.deepEqual(permiso('/mensajes', 'GET'), []);
  assert.deepEqual(permiso('/api/mensajes', 'GET'), []);
  assert.deepEqual(permiso('/api/mensajes/responder', 'POST'), []);
});

test('#1034: el toque de un botón de respuesta se ve como el título del botón', async () => {
  const toque = evento([{ id: 'b', from: '5214421234567', type: 'interactive', timestamp: String(Date.parse('2026-10-12T19:00:00Z') / 1000),
    interactive: { type: 'button_reply', button_reply: { id: 'tienda:salk', title: 'Av. Salk' } } },
  { id: 'c', from: '5214421234567', type: 'interactive', timestamp: String(Date.parse('2026-10-12T19:01:00Z') / 1000), interactive: { type: 'list_reply' } }]);
  const { kv } = almacen({ 'event:1': toque });
  const [c] = (await conversaciones({ WHATSAPP_EVENTOS: kv } as Env, AHORA))!;
  assert.deepEqual(c.mensajes.map((m) => m.texto), ['Av. Salk', '[interactive]']);
});

// Issue #1047: usuarios de WhatsApp con nombre de usuario llegan sin teléfono, solo con BSUID (cargas inventadas).
const ANA = 'MX.1000000000000000001', LUIS = 'MX.1000000000000000002';
const sinTelefono = (id: string, bsuid: string, cuando: string, texto = 'hola', nombre = 'Ana') => evento(
  [{ id, from_user_id: bsuid, type: 'text', text: { body: texto }, timestamp: String(Date.parse(cuando) / 1000) }],
  [{ user_id: bsuid, profile: { name: nombre, username: 'ana.prueba' } }]);

test('#1047: sin teléfono la conversación se agrupa por BSUID, se marca sin_telefono y no se mezcla con otra persona', async () => {
  const { kv } = almacen({
    'event:1': sinTelefono('a', ANA, '2026-10-12T19:00:00Z', 'Horario?'),
    'event:2': sinTelefono('b', ANA, '2026-10-12T19:05:00Z', 'Gracias'),
    'event:3': sinTelefono('c', LUIS, '2026-10-12T18:00:00Z', 'Hola', 'Luis'),
    'event:4': entrante('d', '5214421234567', '2026-10-12T17:00:00Z'),
  });
  const lista = (await conversaciones({ WHATSAPP_EVENTOS: kv } as Env, AHORA))!;
  assert.deepEqual(lista.map((c) => [c.de, c.sin_telefono, c.mensajes.length]), [[ANA, true, 2], [LUIS, true, 1], ['5214421234567', false, 1]]);
  assert.equal(lista[0].nombre, 'Ana');
  assert.equal(lista[0].puede_responder, true);
});

test('#1047: la misma persona con teléfono en un mensaje y sin él en otro es una sola conversación, también con lo que le respondió el personal', async () => {
  const { kv } = almacen({
    'event:1': evento([{ id: 'a', from: '5214421234567', from_user_id: ANA, type: 'text', text: { body: 'Hola' }, timestamp: String(Date.parse('2026-10-12T18:00:00Z') / 1000) }]),
    'event:2': sinTelefono('b', ANA, '2026-10-12T19:00:00Z', 'Sigo aquí'),
    'saliente:s1': JSON.stringify({ id: 's1', para: ANA, texto: 'Claro', enviado_por: 'asistente automático', creado: '2026-10-12T19:01:00Z' }),
  });
  const lista = (await conversaciones({ WHATSAPP_EVENTOS: kv } as Env, AHORA))!;
  assert.equal(lista.length, 1);
  assert.equal(lista[0].de, '5214421234567');
  assert.equal(lista[0].sin_telefono, false);
  assert.deepEqual(lista[0].mensajes.map((m) => m.texto), ['Hola', 'Sigo aquí', 'Claro']);
});

test('#1047: a quien no tiene teléfono visible se le responde con `recipient`, no con `to`', async () => {
  const { kv, guardados } = almacen({ 'event:1': sinTelefono('a', ANA, new Date(Date.now() - 60_000).toISOString()) });
  const envios = enviosReales(200, 'wamid.bsuid');
  try {
    const env = { WHATSAPP_EVENTOS: kv, WHATSAPP_ACCESS_TOKEN: 'token-prueba', WHATSAPP_PHONE_NUMBER_ID: '1433484303171531' } as unknown as Env;
    const r = await responderApi(pedir({ de: ANA, texto: 'Sí, abrimos a las 11' }), env, 'dueno@x.com');
    assert.equal(r.status, 201);
    assert.equal(envios.llamadas[0].cuerpo.recipient, ANA);
    assert.equal(envios.llamadas[0].cuerpo.to, undefined);
    assert.equal(JSON.parse(guardados.get('saliente:wamid.bsuid')!).para, ANA);
    assert.equal((await responderApi(pedir({ de: 'no es un id', texto: 'x' }), env, 'dueno@x.com')).status, 400);
  } finally { envios.restaurar(); }
});

// Issue #1063: con miles de claves, /mensajes mostraba una muestra al azar (las 200 primeras en orden alfabético de UUID/wamid).
test('#1063: muestra lo más reciente según el vencimiento de cada clave, entrantes y salientes del mismo periodo', async () => {
  const claves = new Map<string, { valor: string; expiration: number }>();
  const base = Date.parse('2026-12-08T00:00:00Z') / 1000;
  // 400 clientes, uno por minuto; las claves son al azar, así que el orden alfabético no dice nada de la hora.
  for (let i = 0; i < 400; i++) {
    const de = `52144200${String(i).padStart(5, '0')}`, cuando = new Date((base + i * 60) * 1000).toISOString();
    const azar = ((i * 7919) % 400).toString(36);
    claves.set(`event:${azar}-${i}`, { valor: entrante(`in${i}`, de, cuando), expiration: base + i * 60 + 7 * 86400 });
    claves.set(`saliente:${azar}-${i}`, { valor: JSON.stringify({ id: `out${i}`, para: de, texto: 'Hola', enviado_por: 'asistente automático', creado: cuando }),
      expiration: base + i * 60 + 7 * 86400 });
  }
  const kv = {
    list: async ({ prefix }: { prefix: string }) => ({ list_complete: true, keys: [...claves].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
      .map(([name, v]) => ({ name, expiration: v.expiration })) }),
    get: async (name: string) => claves.get(name)?.valor ?? null,
  } as unknown as KVNamespace;
  const lista = (await conversaciones({ WHATSAPP_EVENTOS: kv } as Env, Date.parse('2026-12-08T08:00:00Z')))!;
  assert.equal(lista.length, 350);
  assert.equal(lista[0].de, '5214420000399');
  assert.equal(lista.at(-1)!.de, '5214420000050');
  // Cada conversación trae su entrante y su respuesta: ninguna queda con un solo lado.
  assert.ok(lista.every((c) => c.mensajes.length === 2));
});

test('#1063: lo que el equipo contesta desde WhatsApp Business aparece en la conversación; las reacciones no', async () => {
  const eco = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'smb_message_echoes', value: {
    message_echoes: [{ from: '524445437754', to: '5214421234567', id: 'eco1', type: 'text', text: { body: 'Sí la tenemos' }, timestamp: String(Date.parse('2026-10-12T19:05:00Z') / 1000) }],
  } }] }] });
  const reaccion = evento([{ id: 'r1', from: '5214421234567', type: 'reaction', reaction: { emoji: '👍' }, timestamp: String(Date.parse('2026-10-12T19:06:00Z') / 1000) }]);
  const { kv } = almacen({ 'event:1': entrante('a', '5214421234567', '2026-10-12T19:00:00Z', '¿Tienen la chamarra?'), 'event:2': eco, 'event:3': reaccion });
  const [c] = (await conversaciones({ WHATSAPP_EVENTOS: kv } as Env, AHORA))!;
  assert.deepEqual(c.mensajes.map((m) => [m.sentido, m.texto, m.enviado_por]), [['entrante', '¿Tienen la chamarra?', ''], ['saliente', 'Sí la tenemos', 'equipo (WhatsApp Business)']]);
});

test('#1161 (WA-15): /api/mensajes dice quién espera respuesta, de qué tienda es y si el asistente está pausado', async () => {
  const { mensajesApi } = await import('./mensajes.ts');
  const ahora = Date.now();
  const hace = (min: number) => new Date(ahora - min * 60_000).toISOString();
  const { kv } = almacen({
    'event:1': entrante('a', '5214421234567', hace(10), '¿La tienen en M?'),
    'event:2': entrante('b', '5214429999999', hace(30)),
    'saliente:s1': JSON.stringify({ id: 's1', para: '5214429999999', texto: 'Sí, pásate', creado: hace(20), enviado_por: 'ana@x' }),
    'tienda:5214421234567': 'salk', 'pausado:5214421234567': '1', 'tienda:5214429999999': 'inventada',
  });
  const r = await mensajesApi({ WHATSAPP_EVENTOS: kv } as Env);
  const { conversaciones: lista } = await r.json() as { conversaciones: { de: string; espera: boolean; tienda: string; pausado: boolean }[] };
  const de = (n: string) => lista.find((c) => c.de === n)!;
  assert.deepEqual([de('5214421234567').espera, de('5214421234567').tienda, de('5214421234567').pausado], [true, 'Avenida Salk', true]);
  assert.deepEqual([de('5214429999999').espera, de('5214429999999').tienda, de('5214429999999').pausado], [false, '', false]);
});
