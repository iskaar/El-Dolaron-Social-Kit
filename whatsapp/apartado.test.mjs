// node --test whatsapp/apartado.test.mjs
// Apartar y pagar en el chat (#1154): la herramienta apartar_pieza, el mensaje fijo de pago y la foto del comprobante.
// Datos sintéticos: ningún teléfono, nombre, banco ni CLABE real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './worker.mjs';
import { interpretar, promptDe } from './asistente.mjs';
const PROMPT = promptDe();
import { herramientaUsada } from './resumen.mjs';
import { claveDeTienda, clavePorPagar, COMPROBANTE, mensajeDePago, telefonoDeChat, uuidDe } from './apartado.mjs';
import { fichaDe } from './sucursales.mjs';

const secreto = 'app-secret';
const CHAT = '5214421234567';
const DATOS = 'Banco de prueba\nCLABE 000000000000000000\nTitular de prueba';
const firmado = (cuerpo) => new Request('https://whatsapp.eldolaron.com/webhook', { method: 'POST', body: cuerpo,
  headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secreto).update(cuerpo).digest('hex')}` } });
const evento = (mensajes) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: mensajes } }] }] });
const texto = (id, cuerpo, de = CHAT) => ({ id, from: de, type: 'text', text: { body: cuerpo } });
const imagen = (id, de = CHAT) => ({ id, from: de, type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg' } });

function kv(datos = {}) {
  const guardados = new Map(Object.entries(datos));
  return { guardados,
    get: async (k, tipo) => { const v = guardados.get(k); return v === undefined ? null : tipo === 'json' ? JSON.parse(v) : v; },
    put: async (k, v) => { guardados.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    delete: async (k) => { guardados.delete(k); },
    list: async () => ({ list_complete: true, keys: [] }) };
}
/** Tienda por el service binding: registra cada llamada y responde `{ status, cuerpo }` según la ruta. */
function tienda(respuestas = {}) {
  const llamadas = [];
  return { llamadas, fetch: async (peticion) => {
    const url = new URL(peticion.url);
    if (url.pathname === '/api/asistente/resumen') return new Response(null, { status: 204 });
    if (url.pathname === '/api/asistente/contacto') return new Response(null, { status: 204 });   // #1045: se prueba en contacto.test.mjs
    const tipo = peticion.headers.get('content-type') ?? '';
    const cuerpo = peticion.method !== 'POST' ? null : tipo.includes('json') ? await peticion.json() : new Uint8Array(await peticion.arrayBuffer());
    llamadas.push({ ruta: url.pathname, params: Object.fromEntries(url.searchParams), token: peticion.headers.get('x-asistente-token'), tipo, cuerpo });
    const r = respuestas[url.pathname] ?? { status: 404, cuerpo: { error: 'no' } };
    return new Response(JSON.stringify(r.cuerpo), { status: r.status });
  } };
}
const APARTADO = { status: 201, cuerpo: { a_pagar: 10000, concepto: 'P-12', datos_pago: DATOS, pagado: 0,
  pedido: { folio: 12, vence_en: '2026-12-18T23:10:00.000Z', subtotal: 28000, recoge_en_nombre: 'Soledad', lineas: [{ codigo: 'ED-000007', nombre: 'Blusa de algodón', precio: 28000 }] } } };
const usar = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name, input }] });
const final = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });

/** Claude (respuestas en secuencia; null = falla), los archivos de Meta y los envíos a Meta. */
function red(modelo = [], media = { mime_type: 'image/jpeg', file_size: 4, url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1' }) {
  const visto = { modelo: [], enviados: [], media: [] };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opciones = {}) => {
    const u = String(url);
    if (u.includes('anthropic')) {
      visto.modelo.push(JSON.parse(opciones.body));
      const siguiente = modelo.shift();
      return siguiente ? new Response(JSON.stringify(siguiente), { status: 200 }) : new Response('boom', { status: 500 });
    }
    if (opciones.method === 'POST') {
      visto.enviados.push(JSON.parse(opciones.body));
      return new Response(JSON.stringify({ messages: [{ id: `wamid.${visto.enviados.length}` }] }), { status: 200 });
    }
    visto.media.push({ url: u, autorizacion: opciones.headers?.authorization ?? null });
    if (u.startsWith('https://graph.facebook.com/')) return media ? new Response(JSON.stringify(media), { status: 200 }) : new Response('{}', { status: 404 });
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { status: 200 });
  };
  return { visto, restaurar: () => { globalThis.fetch = original; } };
}
const pendientes = [];
const ctx = { waitUntil: (p) => pendientes.push(p) };
const entorno = (t, datos = {}) => ({ WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, ESPERA_RAFAGA_MS: 0, WHATSAPP_ACCESS_TOKEN: 'token-meta',
  WHATSAPP_PHONE_NUMBER_ID: '1111', EVENTS: kv(datos), ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: t });
const correr = async (env, mensajes) => {
  await worker.fetch(firmado(evento(mensajes)), env, ctx);
  while (pendientes.length) await Promise.all(pendientes.splice(0));   // lo que se deja para después (waitUntil) puede dejar más
};
const cuerpos = (visto) => visto.enviados.map((m) => m.text?.body ?? m.interactive?.body?.text);
// #1161 (WA-09): tras los datos de pago sale la ficha de la tienda donde se recoge (foto, 📍, 🕒 y «Cómo llegar»).
const FICHA_SOLEDAD = fichaDe('soledad')[0].cuerpo;

test('telefonoDeChat y uuidDe: solo chats de México con teléfono; la misma entrada da la misma solicitud', async () => {
  assert.equal(telefonoDeChat('5214421234567'), '4421234567');
  assert.equal(telefonoDeChat('524421234567'), '4421234567');
  for (const otro of ['14155550100', 'US.13491208655302741918', '', null, '52144212345']) assert.equal(telefonoDeChat(otro), null);
  const a = await uuidDe('apartar:wamid.X:ED-000007');
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(await uuidDe('apartar:wamid.X:ED-000007'), a);
  assert.notEqual(await uuidDe('apartar:wamid.Y:ED-000007'), a);
});

test('mensajeDePago: folio, pieza, cuánto y hasta cuándo, los datos tal cual, concepto, qué mandar y dónde se recoge', () => {
  assert.equal(mensajeDePago(APARTADO.cuerpo), `*Apartado P-12* 📌
Blusa de algodón · $280.00 · ED-000007
Para confirmarlo transfiere *$100.00* antes del viernes, 18 de diciembre, 5:10 p.m.:

${DATOS}
Concepto: P-12

Cuando transfieras, mándame aquí la *foto o captura del comprobante*.
Se recoge en la tienda Soledad; al recoger pagas $180.00.`.replace('5:10 p.m.', new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(APARTADO.cuerpo.pedido.vence_en))));
  // Una pieza que cuesta menos que el apartado se paga completa: no queda nada por pagar al recoger.
  const barata = mensajeDePago({ ...APARTADO.cuerpo, a_pagar: 8000, pedido: { ...APARTADO.cuerpo.pedido, subtotal: 8000 } });
  assert.match(barata, /transfiere \*\$80\.00\*/);
  assert.match(barata, /Se recoge en la tienda Soledad\.$/);
  // Sin datos de pago configurados no se inventa nada.
  const sinDatos = mensajeDePago({ ...APARTADO.cuerpo, datos_pago: null });
  assert.match(sinDatos, /El equipo te manda los datos para transferir por este chat\./);
  assert.doesNotMatch(sinDatos, /CLABE|Concepto:/);
});

test('apartar_pieza: la tienda aparta, el modelo confirma y los datos de pago salen en un mensaje fijo que el modelo nunca ve', async () => {
  const t = tienda({ '/api/asistente/apartar': APARTADO });
  const r = red([usar('apartar_pieza', { codigo: 'ed-000007', nombre: '  Carla   Cliente ' }), final('¡Listo, Carla! Ya quedó apartada 🙌 Te mando los datos para transferir.\nSCORE: 9')]);
  try {
    const env = entorno(t, { [`historial:${CHAT}`]: JSON.stringify([{ role: 'user', content: 'Quiero la ED-000007' }, { role: 'assistant', content: 'Es una Blusa de algodón, $280. ¿Te la aparto?' }]) });
    await correr(env, [{ ...texto('wamid.A', 'sí, apártamela. Carla Cliente'), from: CHAT }]);
    assert.equal(t.llamadas.length, 1);
    const llamada = t.llamadas[0];
    assert.deepEqual([llamada.ruta, llamada.token], ['/api/asistente/apartar', 'token-enlace']);
    assert.deepEqual(llamada.cuerpo, { id: await uuidDe('apartar:wamid.A:ED-000007'), codigo: 'ED-000007', nombre: 'Carla Cliente', telefono: '4421234567', chat: CHAT, numero_id: '1111' });
    // Dos mensajes: el del modelo y el fijo de pago.
    assert.deepEqual(cuerpos(r.visto), ['¡Listo, Carla! Ya quedó apartada 🙌 Te mando los datos para transferir.', mensajeDePago(APARTADO.cuerpo), FICHA_SOLEDAD]);
    // El modelo recibió el resultado sin banco ni CLABE, y con la instrucción de no escalar.
    const resultado = r.visto.modelo[1].messages.at(-1).content[0].content;
    assert.doesNotMatch(resultado, /0{18}|Banco de prueba|Titular de prueba/);
    assert.deepEqual(Object.keys(JSON.parse(resultado)).sort(), ['apartada', 'folio', 'para_confirmar', 'pieza', 'que_decir', 'recoge_en', 'vence']);
    // Queda marcado como «por pagar», no se pausa aunque el puntaje sea alto, y el historial anota que los datos ya salieron (sin copiarlos).
    assert.equal(env.EVENTS.guardados.get(clavePorPagar(CHAT)), 'P-12');
    assert.equal(env.EVENTS.guardados.has(`pausado:${CHAT}`), false);
    const historial = JSON.parse(env.EVENTS.guardados.get(`historial:${CHAT}`));
    assert.equal(historial.at(-1).content, '¡Listo, Carla! Ya quedó apartada 🙌 Te mando los datos para transferir.\n[Datos de pago enviados: P-12]');
    assert.doesNotMatch(JSON.stringify(historial), /CLABE/);
  } finally { r.restaurar(); }
});

test('apartar_pieza: si la tienda no aparta, el modelo recibe qué decir y no sale ningún dato de pago', async () => {
  for (const [motivo, frase] of [['no_disponible', /ya no está disponible/], ['tope', /3 apartados sin pagar/], ['otro', /agrega ESCALAR/]]) {
    const t = tienda({ '/api/asistente/apartar': { status: 409, cuerpo: { error: 'x', motivo } } });
    const r = red([usar('apartar_pieza', { codigo: 'ED-000007', nombre: 'Carla Cliente' }), final('Esa ya no está.\nSCORE: 4')]);
    try {
      const env = entorno(t);
      await correr(env, [texto(`wamid.${motivo}`, 'apártame la ED-000007, soy Carla Cliente por favor, gracias')]);
      const resultado = JSON.parse(r.visto.modelo[1].messages.at(-1).content[0].content);
      assert.equal(resultado.apartada, false);
      assert.match(resultado.que_decir, frase);
      assert.deepEqual(cuerpos(r.visto), ['Esa ya no está.']);
      assert.equal(env.EVENTS.guardados.has(clavePorPagar(CHAT)), false);
    } finally { r.restaurar(); }
  }
});

test('apartar_pieza: sin teléfono de México, sin código o sin nombre no se llama a la tienda', async () => {
  for (const [de, entrada, frase] of [['14155550100', { codigo: 'ED-000007', nombre: 'Carla Cliente' }, /número de México/],
    [CHAT, { codigo: 'blusa azul', nombre: 'Carla Cliente' }, /código de la pieza/], [CHAT, { codigo: 'ED-000007', nombre: ' ' }, /nombre completo/]]) {
    const t = tienda({ '/api/asistente/apartar': APARTADO });
    const r = red([usar('apartar_pieza', entrada), final('Va.\nSCORE: 3')]);
    try {
      await correr(entorno(t), [texto(`wamid.${de}.${entrada.codigo}.${entrada.nombre}`, 'quiero apartar la blusa esa que vi en el grupo de la tienda', de)]);
      assert.equal(t.llamadas.length, 0);
      assert.match(JSON.parse(r.visto.modelo[1].messages.at(-1).content[0].content).que_decir, frase);
      assert.equal(r.visto.enviados.length, 1);
    } finally { r.restaurar(); }
  }
});

test('apartar_pieza: sin datos de pago configurados se avisa al equipo (pausa); si el modelo falla después de apartar, igual salen los datos', async () => {
  const sin = tienda({ '/api/asistente/apartar': { status: 201, cuerpo: { ...APARTADO.cuerpo, datos_pago: null } }, '/api/asistente/aviso': { status: 200, cuerpo: {} } });
  const r1 = red([usar('apartar_pieza', { codigo: 'ED-000007', nombre: 'Carla Cliente' }), final('Listo, quedó apartada.\nSCORE: 8')]);
  try {
    const env = entorno(sin);
    await correr(env, [texto('wamid.S', 'apártame la ED-000007, soy Carla Cliente, paso mañana por ella')]);
    assert.match(cuerpos(r1.visto)[1], /El equipo te manda los datos para transferir/);
    assert.equal(env.EVENTS.guardados.has(`pausado:${CHAT}`), true);
  } finally { r1.restaurar(); }
  const t = tienda({ '/api/asistente/apartar': APARTADO });
  const r2 = red([usar('apartar_pieza', { codigo: 'ED-000007', nombre: 'Carla Cliente' })]);   // la segunda llamada al modelo falla (y su reintento)
  try {
    const env = entorno(t);
    await correr(env, [texto('wamid.F', 'apártame la ED-000007, soy Carla Cliente, paso mañana por ella')]);
    assert.deepEqual(cuerpos(r2.visto), ['Listo, ya quedó apartada 🙌 Te mando los datos para transferir.', mensajeDePago(APARTADO.cuerpo), FICHA_SOLEDAD]);
    assert.equal(env.EVENTS.guardados.has(`pausado:${CHAT}`), false);
    // El reintento del modelo repite la herramienta con el mismo id de solicitud: la tienda no crea otro apartado.
    assert.equal(new Set(t.llamadas.map((l) => l.cuerpo.id)).size, 1);
  } finally { r2.restaurar(); }
});

test('una pieza ya pagada no vuelve a mandar datos de pago', async () => {
  const t = tienda({ '/api/asistente/apartar': { status: 200, cuerpo: { ...APARTADO.cuerpo, pagado: 10000 } } });
  const r = red([usar('apartar_pieza', { codigo: 'ED-000007', nombre: 'Carla Cliente' }), final('Ya la tienes apartada y pagada 🙌\nSCORE: 3')]);
  try {
    const env = entorno(t);
    await correr(env, [texto('wamid.P', '¿me mandas otra vez los datos de la ED-000007? soy Carla Cliente')]);
    assert.deepEqual(cuerpos(r.visto), ['Ya la tienes apartada y pagada 🙌']);
    assert.equal(env.EVENTS.guardados.has(clavePorPagar(CHAT)), false);
  } finally { r.restaurar(); }
});

test('comprobante: la foto de quien tiene un apartado por pagar va a la tienda, aunque el chat esté pausado, y recibe un acuse que no confirma el pago', async () => {
  const t = tienda({ '/api/asistente/comprobante': { status: 201, cuerpo: { folio: 12, monto: 10000, legible: true } } });
  const r = red();
  try {
    const env = entorno(t, { [clavePorPagar(CHAT)]: 'P-12', [`pausado:${CHAT}`]: '1' });
    await correr(env, [imagen('wamid.I')]);
    // Meta: primero los datos del archivo, luego el archivo; el token solo viaja a Meta.
    assert.deepEqual(r.visto.media.map((m) => m.url), ['https://graph.facebook.com/v26.0/media-1', 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1']);
    assert.ok(r.visto.media.every((m) => m.autorizacion === 'Bearer token-meta'));
    const llamada = t.llamadas[0];
    assert.deepEqual([llamada.ruta, llamada.token, llamada.tipo], ['/api/asistente/comprobante', 'token-enlace', 'image/jpeg']);
    assert.deepEqual(llamada.params, { telefono: '4421234567', id: await uuidDe('comprobante:wamid.I'), folio: '12' });   // #1161 (WA-04)
    assert.deepEqual([...llamada.cuerpo], [0xff, 0xd8, 0xff, 0xd9]);
    assert.deepEqual(cuerpos(r.visto), ['Recibí tu comprobante de *P-12* por $100.00 ✅\nEn cuanto se confirme el pago te aviso por este chat.']);
    assert.doesNotMatch(cuerpos(r.visto)[0], /pago confirmado|ya quedó pagad/i);
    assert.equal(r.visto.modelo.length, 0);
    assert.equal(t.llamadas.some((l) => l.ruta === '/api/asistente/aviso'), false);
    assert.deepEqual(JSON.parse(env.EVENTS.guardados.get(`historial:${CHAT}`)).map((m) => m.content),
      ['[Mandó la foto de su comprobante de pago]', cuerpos(r.visto)[0]]);
  } finally { r.restaurar(); }
});

test('comprobante: cada respuesta de la tienda tiene su texto; sin apartado por pagar la imagen sigue el camino de siempre', async () => {
  const casos = [
    [{ status: 201, cuerpo: { folio: 12, monto: null, legible: false } }, COMPROBANTE.ilegible('P-12'), false],
    [{ status: 201, cuerpo: { folio: 12, monto: 10000, legible: true, verificando: true } }, COMPROBANTE.verificando('P-12', 10000), false],
    [{ status: 409, cuerpo: { motivo: 'en_revision', folio: 12 } }, COMPROBANTE.en_revision('P-12'), false],
    [{ status: 409, cuerpo: { motivo: 'clave_usada', folio: 13 } }, COMPROBANTE.clave_usada('P-13'), false],
    [{ status: 415, cuerpo: { motivo: 'imagen' } }, COMPROBANTE.formato, false],
    [{ status: 429, cuerpo: { motivo: 'muchas_fotos', folio: 12 } }, COMPROBANTE.muchas_fotos('P-12'), true],
    [{ status: 500, cuerpo: {} }, COMPROBANTE.fallo, true],
  ];
  for (const [respuesta, esperado, avisa] of casos) {
    const t = tienda({ '/api/asistente/comprobante': respuesta, '/api/asistente/aviso': { status: 200, cuerpo: {} } });
    const r = red();
    try {
      await correr(entorno(t, { [clavePorPagar(CHAT)]: 'P-12' }), [imagen(`wamid.${esperado.slice(0, 12)}`)]);
      assert.deepEqual(cuerpos(r.visto), [esperado]);
      assert.equal(t.llamadas.some((l) => l.ruta === '/api/asistente/aviso'), avisa, esperado);
    } finally { r.restaurar(); }
  }
  // La tienda dice que ya no hay nada por pagar: se quita la marca y la imagen se trata como cualquier otra.
  const t = tienda({ '/api/asistente/comprobante': { status: 404, cuerpo: { motivo: 'sin_apartado' } }, '/api/asistente/aviso': { status: 200, cuerpo: {} } });
  const r = red();
  try {
    const env = entorno(t, { [clavePorPagar(CHAT)]: 'P-12' });
    await correr(env, [imagen('wamid.N')]);
    assert.match(cuerpos(r.visto)[0], /Recibimos tu imagen/);
    assert.equal(env.EVENTS.guardados.has(clavePorPagar(CHAT)), false);
    // Sin marca, la siguiente imagen ni siquiera se baja de Meta.
    const antes = r.visto.media.length;
    await correr(env, [imagen('wamid.N2')]);
    assert.equal(r.visto.media.length, antes);
  } finally { r.restaurar(); }
});

test('comprobante: un PDF o una imagen que no es JPEG pide captura; un archivo fuera de Meta no se baja ni recibe el token', async () => {
  const t = tienda({ '/api/asistente/aviso': { status: 200, cuerpo: {} } });
  const marca = { [clavePorPagar(CHAT)]: 'P-12' };
  let r = red();
  try {
    await correr(entorno(t, marca), [{ id: 'wamid.D', from: CHAT, type: 'document', document: { id: 'media-2', mime_type: 'application/pdf' } }]);
    assert.deepEqual(cuerpos(r.visto), [COMPROBANTE.formato]);
    assert.equal(r.visto.media.length, 0);
  } finally { r.restaurar(); }
  r = red();   // con el chat pausado (alguien del equipo lo atiende), un PDF no recibe nada del asistente
  try {
    await correr(entorno(t, { ...marca, [`pausado:${CHAT}`]: '1' }), [{ id: 'wamid.D2', from: CHAT, type: 'document', document: { id: 'media-2', mime_type: 'application/pdf' } }]);
    assert.equal(r.visto.enviados.length, 0);
  } finally { r.restaurar(); }
  r = red([], { mime_type: 'image/png', file_size: 4, url: 'https://lookaside.fbsbx.com/x' });
  try {
    await correr(entorno(t, marca), [imagen('wamid.PNG')]);
    assert.deepEqual(cuerpos(r.visto), [COMPROBANTE.formato]);
    assert.equal(r.visto.media.length, 1);   // solo la ficha; el archivo no se bajó
  } finally { r.restaurar(); }
  r = red([], { mime_type: 'image/jpeg', file_size: 4, url: 'https://fbsbx.com.ejemplo.test/x' });
  try {
    await correr(entorno(t, marca), [imagen('wamid.URL')]);
    assert.deepEqual(cuerpos(r.visto), [COMPROBANTE.fallo]);
    assert.deepEqual(r.visto.media.map((m) => m.url), ['https://graph.facebook.com/v26.0/media-1']);
    assert.equal(t.llamadas.some((l) => l.ruta === '/api/asistente/comprobante'), false);
    assert.equal(t.llamadas.some((l) => l.ruta === '/api/asistente/aviso'), true);
  } finally { r.restaurar(); }
});

test('«¿me la apartan?» o «¿a dónde transfiero?» van al modelo cuando hay una pieza en la conversación o un apartado por pagar; si no, el FAQ fijo', async () => {
  const t = tienda();
  let r = red([final('Claro, ¿a nombre de quién?\nSCORE: 8')]);
  try {
    const env = entorno(t, { [`historial:${CHAT}`]: JSON.stringify([{ role: 'user', content: 'Quiero la ED-000007' }, { role: 'assistant', content: 'Blusa de algodón, $280.\n[Fotos: ED-000007]' }]) });
    await correr(env, [texto('wamid.Q1', 'me la apartan?')]);
    assert.equal(r.visto.modelo.length, 1);
    assert.deepEqual(cuerpos(r.visto), ['Claro, ¿a nombre de quién?']);
  } finally { r.restaurar(); }
  r = red([final('Te los reenvío.\nSCORE: 5')]);
  try {
    await correr(entorno(t, { [clavePorPagar(CHAT)]: 'P-12' }), [texto('wamid.Q2', 'transferencia?')]);
    assert.equal(r.visto.modelo.length, 1);
  } finally { r.restaurar(); }
  r = red([final('no debe usarse')]);
  try {
    await correr(entorno(t), [texto('wamid.Q3', 'me la apartan?')]);
    assert.equal(r.visto.modelo.length, 0);
    assert.match(r.visto.enviados[0].text.body, /Sí apartamos.*\$100.*7 días/s);
  } finally { r.restaurar(); }
});

test('la nota de «datos de pago enviados» del historial nunca sale al cliente; el resumen anónimo registra el apartado; el guion no trae datos de pago', () => {
  assert.equal(interpretar('Ya te los mandé arriba.\n[Datos de pago enviados: P-12]\nSCORE: 4').texto, 'Ya te los mandé arriba.');
  assert.equal(herramientaUsada(['buscar_productos', 'apartar_pieza']), 'apartar_pieza');
  assert.equal(herramientaUsada(['buscar_productos']), 'buscar_productos');
  assert.doesNotMatch(PROMPT, /CLABE \d|\b\d{16,18}\b/);
});

test('#1161 (WA-05, WA-06, WA-09): se manda la tienda elegida, se recuerda la de recoger y sale su ficha', async () => {
  assert.deepEqual(['Soledad', 'Avenida Salk', 'Coronel Romero', 'Av. Salk', '', null].map(claveDeTienda), ['soledad', 'salk', 'romero', 'salk', null, null]);
  const enSalk = { ...APARTADO, cuerpo: { ...APARTADO.cuerpo, pedido: { ...APARTADO.cuerpo.pedido, recoge_en_nombre: 'Avenida Salk' } } };
  const t = tienda({ '/api/asistente/apartar': enSalk });
  const r = red([usar('apartar_pieza', { codigo: 'ED-000007', nombre: 'Carla Cliente' }), final('Listo, quedó apartada 🙌\nSCORE: 9')]);
  try {
    const env = entorno(t, { [`tienda:${CHAT}`]: 'romero' });
    await correr(env, [texto('wamid.T', 'apártame la ED-000007, soy Carla Cliente, paso mañana por ella')]);
    assert.equal(t.llamadas[0].cuerpo.tienda, 'romero');   // la app desempata con esta (si la pieza está en varias)
    assert.deepEqual(cuerpos(r.visto).slice(1), [mensajeDePago(enSalk.cuerpo), fichaDe('salk')[0].cuerpo]);
    assert.ok(r.visto.enviados[2].interactive);   // la ficha va con su botón «Cómo llegar»
    assert.equal(env.EVENTS.guardados.get(`tienda:${CHAT}`), 'salk');   // los avisos van a la tienda que entrega
  } finally { r.restaurar(); }
});

test('#1161 (WA-06): «¿tienen chamarras en Salk?» recuerda Salk aunque conteste el modelo', async () => {
  const r = red([final('En línea no la veo, pero en tienda hay más 🙌\nSCORE: 4')]);
  try {
    const env = entorno(tienda());
    await correr(env, [texto('wamid.SALK', '¿tienen chamarras de mezclilla en talla grande en Salk?')]);
    assert.equal(env.EVENTS.guardados.get(`tienda:${CHAT}`), 'salk');
  } finally { r.restaurar(); }
});
