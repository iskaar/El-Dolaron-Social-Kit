// Issue #1045: el asistente registra cada contacto en la app. Lo que importa: la forma exacta del cuerpo, cuándo se llama y cuándo no,
// que un fallo de la app nunca retrasa ni rompe la respuesta, que la baja de registro la atiende una persona, y que ningún log lleva teléfono.
// Teléfonos y textos inventados. La lista cerrada de la app (`contactoDe`) se comprueba contra este cuerpo en app/src/contactos.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './worker.mjs';
import { cuerpoDeContacto } from './contacto.mjs';
import { BAJA, esBaja } from './respuestas.mjs';

const secreto = 'test-app-secret';
const TEL = '5215550000001', TEL2 = '5215550000002', TEL3 = '5215550000003';
const BSUID = 'MX.13491208655302741918';
const HORA = 1796000000;
const firmado = (cuerpo) => new Request('https://whatsapp.eldolaron.com/webhook', {
  method: 'POST', body: cuerpo,
  headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secreto).update(cuerpo).digest('hex')}` },
});
const evento = (mensajes, extra = {}) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: mensajes, ...extra } }] }] });
const texto = (id, de, cuerpo, extra = {}) => ({ id, from: de, timestamp: String(HORA), type: 'text', text: { body: cuerpo }, ...extra });
const toque = (id, de, clave) => ({ id, from: de, timestamp: String(HORA), type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: `tienda:${clave}`, title: 'x' } } });
const LARGO = 'quiero saber si tienen una chamarra de piel color vino en talla grande para mi hermano';

function kv(datos = {}) {
  const guardados = new Map(Object.entries(datos));
  return {
    guardados,
    get: async (k, tipo) => { const v = guardados.get(k); return v === undefined ? null : (tipo === 'json' ? JSON.parse(v) : v); },
    put: async (k, v) => { guardados.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    delete: async (k) => { guardados.delete(k); },
    list: async () => ({ list_complete: true, keys: [] }),
  };
}

/** Claude (respuestas en cola) y Meta simulados; guarda lo que se le mandó al cliente. */
function red(modelo = []) {
  const original = globalThis.fetch;
  const meta = [];
  globalThis.fetch = async (url, opciones) => {
    if (String(url).includes('anthropic')) {
      const siguiente = modelo.shift();
      return siguiente ? new Response(JSON.stringify(siguiente), { status: 200 }) : new Response('boom', { status: 500 });
    }
    meta.push(JSON.parse(opciones.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.SALIENTE${meta.length}` }] }), { status: 200 });
  };
  return { meta, restaurar: () => { globalThis.fetch = original; } };
}
const final = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });

/** TIENDA simulada: guarda cada llamada por ruta. `contacto` decide qué contesta la app al registro. */
function tienda(contacto = () => new Response(null, { status: 204 })) {
  const llamadas = [];
  return { llamadas, contactos: () => llamadas.filter((l) => l.ruta === '/api/asistente/contacto'), avisos: () => llamadas.filter((l) => l.ruta === '/api/asistente/aviso'),
    fetch: async (peticion) => {
      const ruta = new URL(peticion.url).pathname;
      const cuerpo = JSON.parse(await peticion.text());
      llamadas.push({ ruta, metodo: peticion.method, token: peticion.headers.get('x-asistente-token'), cuerpo });
      if (ruta === '/api/asistente/contacto') return contacto();
      if (ruta === '/api/asistente/resumen') return new Response(null, { status: 204 });
      return new Response('{"ok":true}', { status: 200 });
    } };
}
const pendientes = [];
const ctx = { waitUntil: (p) => pendientes.push(p) };
const entorno = (datos = {}, extra = {}) => ({
  WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p',
  ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', EVENTS: kv(datos), ...extra,
});
const correr = async (env, mensajes, extra) => {
  await worker.fetch(firmado(evento(mensajes, extra)), env, ctx);
  while (pendientes.length) await Promise.all(pendientes.splice(0));
};
const sinTelefono = async (fn) => {
  const salida = [];
  const originales = [console.error, console.log];
  console.error = console.log = (m) => salida.push(String(m));
  try { await fn(); } finally { [console.error, console.log] = originales; }
  for (const linea of salida) for (const prohibido of [TEL, TEL2, TEL3, BSUID, '5550000']) assert.ok(!linea.includes(prohibido), `un log lleva «${prohibido}»: ${linea}`);
  return salida;
};

test('un mensaje normal deja una sola llamada con la forma exacta y el token', async () => {
  const r = red();
  const t = tienda();
  try {
    const env = entorno({}, { TIENDA: t });
    await correr(env, [texto('wamid.A1', TEL, 'horario')]);
    assert.equal(t.contactos().length, 1);
    assert.deepEqual(t.contactos()[0], { ruta: '/api/asistente/contacto', metodo: 'POST', token: 'token-enlace', cuerpo: { tel: TEL, hora: HORA } });
    assert.equal(r.meta.length, 1, 'el cliente recibió su respuesta');
    // Meta reintenta el mismo evento: ni se contesta ni se registra dos veces.
    await correr(env, [texto('wamid.A1', TEL, 'horario')]);
    assert.equal(t.contactos().length, 1);
    assert.equal(r.meta.length, 1);
  } finally { r.restaurar(); }
});

test('con anuncio solo viajan source_id y source_type; nada del texto, del perfil ni ctwa_clid', async () => {
  const r = red();
  const t = tienda();
  try {
    const referral = { source_id: '120000000000001', source_type: 'ad', source_url: 'https://fb.me/secreto', headline: 'TITULAR-SECRETO', body: 'CUERPO-SECRETO', ctwa_clid: 'CLID-SECRETO' };
    const perfil = { contacts: [{ wa_id: TEL, profile: { name: 'NOMBRE-SECRETO' } }] };
    await correr(entorno({}, { TIENDA: t }), [texto('wamid.B1', TEL, 'hola', { referral })], perfil);
    assert.deepEqual(t.contactos()[0].cuerpo, { tel: TEL, hora: HORA, anuncio: { id: '120000000000001', tipo: 'ad' } });
    const crudo = JSON.stringify(t.contactos());
    for (const prohibido of ['SECRETO', 'hola', 'fb.me']) assert.ok(!crudo.includes(prohibido), prohibido);
    // Un referral sin id de solo dígitos o con tipo fuera de la lista no manda anuncio (y el contacto sí se registra).
    for (const [i, malo] of [{ source_id: 'AD-77', source_type: 'ad' }, { source_id: '123', source_type: 'otro' }, { source_id: '123' }, { source_id: 123, source_type: 'ad' }].entries()) {
      await correr(entorno({}, { TIENDA: t }), [texto(`wamid.B2${i}`, TEL2, 'horario', { referral: malo })]);
      assert.deepEqual(t.contactos().at(-1).cuerpo, { tel: TEL2, hora: HORA }, JSON.stringify(malo));
    }
    await correr(entorno({}, { TIENDA: t }), [texto('wamid.B3', TEL3, 'horario', { referral: { source_id: '555', source_type: 'post' } })]);
    assert.deepEqual(t.contactos().at(-1).cuerpo.anuncio, { id: '555', tipo: 'post' });
  } finally { r.restaurar(); }
});

test('la tienda viaja si se elige con un botón, si ya estaba recordada o si la ficha es de una sola sucursal; otra cosa, no', async () => {
  const r = red();
  const t = tienda();
  try {
    const env = entorno({}, { TIENDA: t });
    await correr(env, [toque('wamid.C1', TEL, 'salk')]);
    assert.deepEqual(t.contactos().at(-1).cuerpo, { tel: TEL, hora: HORA, tienda: 'salk' });
    await correr(env, [texto('wamid.C2', TEL, 'horario')]);                                  // ya recordada
    assert.equal(t.contactos().at(-1).cuerpo.tienda, 'salk');
    await correr(env, [texto('wamid.C3', TEL, 'romero')]);                                   // la última gana
    assert.equal(t.contactos().at(-1).cuerpo.tienda, 'romero');
    await correr(entorno({}, { TIENDA: t }), [texto('wamid.C4', TEL2, 'horario')]);          // nunca eligió
    assert.ok(!('tienda' in t.contactos().at(-1).cuerpo));
    await correr(entorno({ [`tienda:${TEL3}`]: 'otra' }, { TIENDA: t }), [texto('wamid.C5', TEL3, 'horario')]);   // valor que no es una tienda
    assert.ok(!('tienda' in t.contactos().at(-1).cuerpo));
  } finally { r.restaurar(); }
});

test('escalo: true solo cuando en ese mensaje se avisó al equipo (modelo que escala, respaldo, imagen)', async () => {
  const r = red([final('Eso lo confirma el equipo. ESCALAR'), final('Con gusto.\nSCORE: 2')]);
  const t = tienda();
  try {
    await correr(entorno({}, { TIENDA: t }), [texto('wamid.D1', TEL, LARGO)]);
    assert.deepEqual(t.contactos().at(-1).cuerpo, { tel: TEL, hora: HORA, escalo: true });
    assert.equal(t.avisos().length, 1);
    await correr(entorno({}, { TIENDA: t }), [texto('wamid.D2', TEL2, LARGO)]);              // el modelo contesta sin escalar
    assert.deepEqual(t.contactos().at(-1).cuerpo, { tel: TEL2, hora: HORA });
    await correr(entorno({}, { TIENDA: t }), [{ id: 'wamid.D3', from: TEL3, timestamp: String(HORA), type: 'image', image: { id: 'MEDIA' } }]);
    assert.deepEqual(t.contactos().at(-1).cuerpo, { tel: TEL3, hora: HORA, escalo: true });
    assert.ok(t.contactos().every((c) => !('clic_grupo' in c.cuerpo)), 'el bot nunca manda clic_grupo');
  } finally { r.restaurar(); }
});

test('clave BSUID: sin teléfono viaja solo el bsuid; con los dos viajan los dos; un alias guardado devuelve el teléfono', async () => {
  const r = red();
  const t = tienda();
  try {
    await correr(entorno({}, { TIENDA: t }), [{ id: 'wamid.E1', from_user_id: BSUID, timestamp: String(HORA), type: 'text', text: { body: 'horario' } }]);
    assert.deepEqual(t.contactos().at(-1).cuerpo, { bsuid: BSUID, hora: HORA });
    assert.deepEqual(r.meta.at(-1).recipient, BSUID, 'se le contestó por BSUID');
    await correr(entorno({}, { TIENDA: t }), [texto('wamid.E2', TEL, 'horario', { from_user_id: BSUID })]);
    assert.deepEqual(t.contactos().at(-1).cuerpo, { tel: TEL, bsuid: BSUID, hora: HORA });
    await correr(entorno({ [`alias:${BSUID}`]: TEL2 }, { TIENDA: t }), [{ id: 'wamid.E3', from_user_id: BSUID, timestamp: String(HORA), type: 'text', text: { body: 'horario' } }]);
    assert.deepEqual(t.contactos().at(-1).cuerpo, { tel: TEL2, bsuid: BSUID, hora: HORA });
    // Un identificador que la app no aceptaría no se manda.
    assert.equal(cuerpoDeContacto({ de: 'MX.' + 'A'.repeat(100), mensaje: {} }), null);
    assert.equal(cuerpoDeContacto({ de: '12345', mensaje: {} }), null);
  } finally { r.restaurar(); }
});

test('no se registra lo que el bot no procesa: ecos, estados, reacciones, conversaciones pausadas ni ráfagas', async () => {
  const r = red();
  const t = tienda();
  try {
    const env = entorno({ [`pausado:${TEL2}`]: '1' }, { TIENDA: t });
    await correr(env, [{ id: 'wamid.F1', from: TEL, timestamp: String(HORA), type: 'reaction', reaction: { emoji: '👍' } }]);
    await correr(env, [texto('wamid.F2', TEL2, 'horario')]);                                  // pausada (habla una persona)
    await worker.fetch(firmado(JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [
      { field: 'smb_message_echoes', value: { message_echoes: [{ to: TEL3, id: 'eco' }] } },
      { field: 'messages', value: { statuses: [{ id: 's', status: 'delivered', recipient_id: TEL3 }] } }] }] })), env, ctx);
    while (pendientes.length) await Promise.all(pendientes.splice(0));
    assert.equal(t.contactos().length, 0);
    for (let i = 0; i < 8; i++) await correr(env, [texto(`wamid.F3${i}`, TEL, 'horario')]);   // más de 5 por minuto (#503)
    assert.equal(t.contactos().length, 5, 'la ráfaga no escribe en la app');
  } finally { r.restaurar(); }
});

test('si la app responde 503 u otra cosa, falla, o tarda, el cliente recibe su respuesta igual y el log no lleva el teléfono', async () => {
  const r = red();
  try {
    let errores;
    errores = await sinTelefono(async () => {
      const t = tienda(() => new Response('no', { status: 503 }));
      const env = entorno({}, { TIENDA: t });
      await correr(env, [texto('wamid.G1', TEL, 'horario')]);
      assert.equal(r.meta.length, 1);
      assert.equal(t.contactos().length, 1, 'sin reintentos');
      const ok200 = tienda(() => new Response('{"ok":true}', { status: 200 }));   // la app solo contesta 204
      await correr(entorno({}, { TIENDA: ok200 }), [texto('wamid.G2', TEL2, 'horario')]);
      assert.equal(r.meta.length, 2);
      const lanza = { fetch: async (p) => { if (p.url.endsWith('/contacto')) throw new Error(`binding caído para ${TEL}`); return new Response(null, { status: 204 }); } };
      await correr(entorno({}, { TIENDA: lanza }), [texto('wamid.G3', TEL3, 'horario')]);
      assert.equal(r.meta.length, 3);
    });
    assert.equal(errores.filter((e) => e.includes('whatsapp_contacto_fallo')).length, 3);

    // Tarda: la respuesta ya salió y el registro sigue en camino; sin ctx de espera nadie lo aguarda.
    let soltar;
    const lenta = { fetch: (p) => (p.url.endsWith('/contacto') ? new Promise((resolver) => { soltar = () => resolver(new Response(null, { status: 204 })); }) : Promise.resolve(new Response(null, { status: 204 }))) };
    await worker.fetch(firmado(evento([texto('wamid.G4', TEL, 'horario')])), entorno({}, { TIENDA: lenta }), ctx);
    await pendientes[0];
    assert.equal(r.meta.length, 4, 'contestó aunque el registro sigue en camino');
    soltar();
    while (pendientes.length) await Promise.all(pendientes.splice(0));

    // Sin enlace con la tienda: nada que registrar, y todo sigue igual.
    await correr(entorno({}, { TIENDA: undefined, ASISTENTE_TOKEN: undefined }), [texto('wamid.G5', TEL, 'horario')]);
    assert.equal(r.meta.length, 5);
  } finally { r.restaurar(); }
});

test('«BAJA DE REGISTRO» (con mayúsculas, acentos o más palabras) se contesta fijo, avisa a gerencia y no se registra', async () => {
  for (const frase of ['BAJA DE REGISTRO', 'baja de registro', 'Quiero la báJa  de   registro por favor.', '¡Baja de registro!']) assert.equal(esBaja(frase), true, frase);
  for (const frase of ['baja', 'de baja la prenda', 'registro', 'dar de baja mi pedido', '']) assert.equal(esBaja(frase), false, frase);
  const r = red();
  const t = tienda();
  try {
    await sinTelefono(async () => {
      // Con tienda elegida y un aviso de escalada reciente: la baja igual va a gerencia (sin tienda) y no la traga la marca de la escalada.
      const env = entorno({ [`tienda:${TEL}`]: 'salk', [`avisado:${TEL}`]: '1' }, { TIENDA: t });
      await correr(env, [texto('wamid.H1', TEL, 'BAJA DE REGISTRO')]);
      assert.equal(r.meta.length, 1);
      assert.equal(r.meta[0].text.body, BAJA);
      assert.deepEqual(t.avisos().map((a) => a.cuerpo), [{ motivo: 'baja' }]);
      assert.equal(t.contactos().length, 0, 'no se registra');
      assert.equal(t.llamadas.filter((l) => l.ruta === '/api/asistente/resumen').length, 0);
      assert.equal(env.EVENTS.guardados.has(`pausado:${TEL}`), true, 'queda pausada para que la atienda una persona');
      assert.ok(![...env.EVENTS.guardados.keys()].some((k) => k.startsWith('historial:')), 'no pasa por el modelo ni el historial');
      // Por BSUID también (sin teléfono visible).
      await correr(entorno({}, { TIENDA: t }), [{ id: 'wamid.H2', from_user_id: BSUID, timestamp: String(HORA), type: 'text', text: { body: 'baja de registro' } }]);
      assert.equal(r.meta.at(-1).recipient, BSUID);
      assert.equal(t.avisos().length, 2);
      assert.equal(t.contactos().length, 0);
    });
  } finally { r.restaurar(); }
});

test('la forma del cuerpo es una lista cerrada: nunca más claves que las acordadas', () => {
  const completo = cuerpoDeContacto({ de: TEL, tienda: 'soledad', escalo: true, mensaje: { from_user_id: BSUID, timestamp: String(HORA), text: { body: 'SECRETO' },
    referral: { source_id: '1', source_type: 'ad', ctwa_clid: 'SECRETO' }, profile: { name: 'SECRETO' } } });
  assert.deepEqual(completo, { tel: TEL, bsuid: BSUID, hora: HORA, tienda: 'soledad', anuncio: { id: '1', tipo: 'ad' }, escalo: true });
  assert.deepEqual(Object.keys(completo), ['tel', 'bsuid', 'hora', 'tienda', 'anuncio', 'escalo']);
  assert.deepEqual(cuerpoDeContacto({ de: TEL, mensaje: { timestamp: 'mañana' } }), { tel: TEL });   // hora ilegible: la app pone la suya
});
