// Issue #1034: mensajes simples con botones de WhatsApp. Toque de botón, ficha de tienda, respaldo a texto y bitácora legible.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './worker.mjs';
import { SUCURSALES } from './sucursales.mjs';
import { cargaDe, legibleDe, respaldoDe } from './interactivos.mjs';

const secreto = 'test-app-secret';
const firmado = (cuerpo) => new Request('https://whatsapp.eldolaron.com/webhook', {
  method: 'POST', body: cuerpo,
  headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secreto).update(cuerpo).digest('hex')}` },
});
const evento = (mensajes) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: mensajes } }] }] });
const texto = (id, de, cuerpo) => ({ id, from: de, type: 'text', text: { body: cuerpo } });
const toque = (id, de, clave, title) => ({ id, from: de, type: 'interactive',
  interactive: { type: 'button_reply', button_reply: { id: `tienda:${clave}`, title } } });

function kv() {
  const guardados = new Map();
  return { guardados, get: async (k, tipo) => { const v = guardados.get(k); return v === undefined ? null : (tipo === 'json' ? JSON.parse(v) : v); },
    put: async (k, v) => { guardados.set(k, typeof v === 'string' ? v : JSON.stringify(v)); }, delete: async (k) => { guardados.delete(k); } };
}
/** Meta simulada: `rechaza(cuerpo)` decide qué mensajes rechaza (400). Claude falla siempre salvo que haya `modelo`. */
function red({ rechaza = () => false, modelo = null } = {}) {
  const original = globalThis.fetch;
  const meta = [], enModelo = [];
  globalThis.fetch = async (url, opciones) => {
    const cuerpo = JSON.parse(opciones.body);
    if (String(url).includes('anthropic')) {
      enModelo.push(cuerpo);
      return modelo ? new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: modelo }] }), { status: 200 }) : new Response('boom', { status: 500 });
    }
    if (rechaza(cuerpo)) return new Response('{"error":{}}', { status: 400 });
    meta.push(cuerpo);
    return new Response(JSON.stringify({ messages: [{ id: `wamid.S${meta.length}` }] }), { status: 200 });
  };
  return { meta, enModelo, restaurar: () => { globalThis.fetch = original; } };
}
const pendientes = [];
const ctx = { waitUntil: (p) => pendientes.push(p) };
const entorno = (extra = {}) => ({ WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, ESPERA_RAFAGA_MS: 0, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p', EVENTS: kv(), ...extra });
const correr = async (env, mensajes) => {
  await worker.fetch(firmado(evento(mensajes)), env, ctx);
  while (pendientes.length) await Promise.all(pendientes.splice(0));
};
const salientes = (env) => [...env.EVENTS.guardados.entries()].filter(([k]) => k.startsWith('saliente:')).map(([, v]) => JSON.parse(v).texto);

test('el toque de cada botón de tienda devuelve la ficha de ESA tienda: foto, «Cómo llegar» y «Unirme al grupo»', async () => {
  const r = red();
  try {
    for (const [i, [clave, tienda]] of Object.entries(SUCURSALES).entries()) {
      const env = entorno();
      await correr(env, [toque(`t${i}`, '5214421234567', clave, tienda.nombre)]);
      assert.equal(r.meta.length, 2 * (i + 1));
      const [ficha, grupo] = r.meta.slice(-2);
      assert.equal(ficha.type, 'interactive');
      assert.equal(ficha.interactive.type, 'cta_url');
      assert.equal(ficha.interactive.header.image.link, `https://eldolaron.com/assets/fachada-${clave}.jpg`);
      assert.match(ficha.interactive.body.text, new RegExp(`^📍 ${tienda.direccion.replace('.', '\\.')}\\. .*\\n🕒 `, 's'));
      assert.deepEqual(ficha.interactive.action, { name: 'cta_url', parameters: { display_text: 'Cómo llegar', url: tienda.mapa } });
      assert.deepEqual(grupo.interactive.action, { name: 'cta_url', parameters: { display_text: 'Unirme al grupo', url: `https://eldolaron.com/g/${clave}/bot` } });
      assert.equal(grupo.interactive.header, undefined);
      // El historial y /mensajes guardan una versión de texto legible, con los títulos de los botones y los enlaces.
      assert.deepEqual(salientes(env).sort(), [`${ficha.interactive.body.text}\n[Botón: Cómo llegar] ${tienda.mapa}`,
        `${grupo.interactive.body.text}\n[Botón: Unirme al grupo] ${tienda.grupo}`].sort());
      assert.equal(JSON.parse(env.EVENTS.guardados.get('historial:5214421234567'))[0].content, tienda.nombre);
      assert.equal(r.enModelo.length, 0);
    }
  } finally { r.restaurar(); }
});

test('«Hola» recibe la bienvenida con botones y queda guardada con los títulos; «Hola, ¿tienen tenis?» y «¿Tienen chamarras en Salk?» van al modelo', async () => {
  const r = red({ modelo: 'Sí, déjame ver.\nSCORE: 3' });
  try {
    const env = entorno({ ANTHROPIC_API_KEY: 'clave' });
    await correr(env, [texto('h1', '5214421234567', 'Hola')]);
    assert.equal(r.meta[0].interactive.type, 'button');
    assert.deepEqual(r.meta[0].interactive.action.buttons.map((b) => b.reply), [
      { id: 'tienda:soledad', title: 'Soledad' }, { id: 'tienda:romero', title: 'Coronel Romero' }, { id: 'tienda:salk', title: 'Av. Salk' }]);
    assert.match(salientes(env)[0], /\n\[Botones: Soledad \| Coronel Romero \| Av\. Salk\]$/);
    assert.equal(r.enModelo.length, 0);
    await correr(env, [texto('h2', '5214421234568', 'Hola, ¿tienen tenis talla 8?'), texto('h3', '5214421234569', '¿Tienen chamarras en Salk?')]);
    assert.equal(r.enModelo.length, 2);
    assert.deepEqual(r.meta.slice(1).map((m) => m.text.body), ['Sí, déjame ver.', 'Sí, déjame ver.']);
  } finally { r.restaurar(); }
});

test('si Meta rechaza el interactivo se manda el texto corto equivalente con los enlaces en claro, y eso es lo que queda en /mensajes', async () => {
  const r = red({ rechaza: (c) => c.type === 'interactive' });
  try {
    const env = entorno();
    await correr(env, [texto('f1', '5214421234567', 'hola')]);
    assert.equal(r.meta.length, 1);
    assert.equal(r.meta[0].type, 'text');
    assert.match(r.meta[0].text.body, /cuál tienda te queda más cerca\?\nEscribe: Soledad, Coronel Romero o Av\. Salk\.$/i);
    assert.deepEqual(salientes(env), [r.meta[0].text.body]);
    await correr(env, [toque('f2', '5214421234567', 'salk', 'Av. Salk')]);
    const [ficha, grupo] = r.meta.slice(1).map((m) => m.text.body);
    assert.equal(r.meta.length, 3);
    assert.ok(ficha.endsWith(`\nCómo llegar: ${SUCURSALES.salk.mapa}`), ficha);
    assert.ok(grupo.endsWith(`\nUnirme al grupo: ${SUCURSALES.salk.grupo}`), grupo);
    assert.doesNotMatch(grupo, /eldolaron\.com\/g\//, 'el respaldo no depende de la ruta medible (#1044)');
    assert.match(ficha, /^📍 Av\. Salk 1010\./);
    // El turno se guardó aunque el interactivo fallara.
    assert.equal(JSON.parse(env.EVENTS.guardados.get('historial:5214421234567')).length, 4);
  } finally { r.restaurar(); }
});

test('un interactivo que no es un botón de respuesta recibe la invitación a escribir; nada de silencio', async () => {
  const r = red();
  try {
    await correr(entorno(), [{ id: 'l1', from: '5214421234567', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'x', title: 'x' } } }]);
    assert.match(r.meta[0].text.body, /solo puedo leer mensajes de texto/);
  } finally { r.restaurar(); }
});

test('el resumen anónimo cuenta el toque como tipo interactive y su ficha, sin teléfono ni texto', async () => {
  const r = red();
  const resumenes = [];
  const TIENDA = { fetch: async (p) => { if (new URL(p.url).pathname === '/api/asistente/resumen') resumenes.push(await p.text()); return new Response('{}', { status: 200 }); } };
  try {
    await correr(entorno({ TIENDA, ASISTENTE_TOKEN: 'tok' }), [toque('s1', '5214421234567', 'romero', 'Coronel Romero')]);
    assert.deepEqual(resumenes.map((x) => JSON.parse(x)), [{ tipo: 'interactive', resolucion: 'fija:sucursal:romero', primero: true, anuncio: false, escalo: false, herramienta: '' }]);
  } finally { r.restaurar(); }
});

test('la carga a Meta y sus textos de respaldo y de bitácora', () => {
  const m = { cuerpo: 'x', botones: [{ id: 'a', title: 'Uno' }] };
  assert.deepEqual(cargaDe(m), { type: 'interactive', interactive: { type: 'button', body: { text: 'x' }, action: { buttons: [{ type: 'reply', reply: { id: 'a', title: 'Uno' } }] } } });
  assert.deepEqual(cargaDe({ cuerpo: 'y' }), { type: 'text', text: { body: 'y' } });
  assert.equal(respaldoDe('solo texto'), 'solo texto');
  assert.equal(legibleDe('solo texto'), 'solo texto');
  assert.equal(respaldoDe({ cuerpo: 'z', botones: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] }), 'z\nEscribe: A o B.');
});

test('si Meta rechaza la foto de la ficha, el mismo botón sale sin foto antes de caer a texto', async () => {
  const r = red({ rechaza: (c) => c.interactive?.header });
  try {
    const env = entorno();
    await correr(env, [toque('i1', '5214421234567', 'soledad', 'Soledad')]);
    assert.deepEqual(r.meta.map((m) => [m.type, m.interactive?.type, m.interactive?.header]), [['interactive', 'cta_url', undefined], ['interactive', 'cta_url', undefined]]);
    assert.deepEqual(r.meta[0].interactive.action, { name: 'cta_url', parameters: { display_text: 'Cómo llegar', url: SUCURSALES.soledad.mapa } });
    assert.match(salientes(env)[0], /\[Botón: Cómo llegar\]/); // quedó el botón, no el texto
  } finally { r.restaurar(); }
});

test('un aviso de estado failed de Meta deja en el log solo el código del error, sin teléfono ni texto', async () => {
  const r = red();
  const logs = [];
  const original = console.error;
  console.error = (m) => logs.push(String(m));
  try {
    const estado = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: 'p' }, statuses: [{ id: 'wamid.X', status: 'failed', recipient_id: '5214421234567', errors: [{ code: 131053, title: 'Media upload error' }] },
        { id: 'wamid.Y', status: 'delivered', recipient_id: '5214421234567' }] } }] }] });
    await worker.fetch(firmado(estado), entorno(), ctx);
    while (pendientes.length) await Promise.all(pendientes.splice(0));
    assert.deepEqual(logs, ['{"event":"whatsapp_entrega_fallida","codigo":131053}']);
  } finally { console.error = original; r.restaurar(); }
});
