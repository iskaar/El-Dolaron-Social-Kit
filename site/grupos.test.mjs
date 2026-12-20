// Issue #1044: /g/<tienda>/<origen> mide el clic al grupo de WhatsApp y redirige. Lista cerrada, sin redirección abierta, sin contar robots.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './src/worker.mjs';
import { GRUPOS } from './src/grupos.mjs';

const PERSONA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36';
const EVENTO = 'https://dolarones.eldolaron.com/api/catalogo/evento';
const SIN_REGISTRO = 'https://eldolaron.com/grupos';
const ENV = { ASSETS: { fetch: async () => new Response('assets') } };

/** Corre el Worker con un `fetch` simulado; devuelve la respuesta y los eventos que salieron. */
async function clic(ruta, { method = 'GET', agente = PERSONA, headers = {}, falla = null } = {}) {
  const original = globalThis.fetch;
  const eventos = [];
  const pendientes = [];
  globalThis.fetch = (url, opciones) => {
    if (falla === 'sincrono') throw new Error('sin red');
    eventos.push({ url: String(url), metodo: opciones.method, cuerpo: JSON.parse(opciones.body), cabeceras: opciones.headers });
    return falla === 'asincrono' ? Promise.reject(new Error('sin red')) : Promise.resolve(new Response(null, { status: 204 }));
  };
  try {
    const peticion = new Request(`https://eldolaron.com${ruta}`, { method, headers: { ...(agente ? { 'user-agent': agente } : {}), ...headers } });
    const r = await worker.fetch(peticion, ENV, { waitUntil: (p) => pendientes.push(p) });
    await Promise.all(pendientes);
    return { r, eventos };
  } finally { globalThis.fetch = original; }
}

test('cada tienda y origen válidos: 302 al grupo correcto y un evento grupo_clic con tienda, origen y utm saneados', async () => {
  for (const [tienda, grupo] of Object.entries(GRUPOS)) for (const origen of ['bot', 'pagina', 'alta']) {
    const { r, eventos } = await clic(`/g/${tienda}/${origen}?utm_source=FaceBook&utm_campaign=dic-26&utm_content=Video%201%3Cx%3E&otro=1`);
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), grupo);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(eventos.length, 1);
    assert.equal(eventos[0].url, EVENTO);
    assert.equal(eventos[0].metodo, 'POST');
    assert.deepEqual(eventos[0].cuerpo, { evento: 'grupo_clic', tienda, origen, utm_source: 'facebook', utm_campaign: 'dic-26', utm_content: 'video1x' });
    assert.equal(eventos[0].cabeceras, undefined); // nada de cookies, identificadores ni cabeceras de la persona
  }
  const sin = await clic('/g/salk/bot');
  assert.deepEqual(sin.eventos[0].cuerpo, { evento: 'grupo_clic', tienda: 'salk', origen: 'bot', utm_source: '', utm_campaign: '', utm_content: '' });
});

test('tienda u origen desconocidos, o una URL como parámetro: nunca un 302 fuera del sitio y no se registra nada', async () => {
  const rutas = ['/g/otra/bot', '/g/soledad/otro', '/g/soledad', '/g/', '/g/soledad/bot/extra', '/g/soledad/bot/', '/g/SOLEDAD/bot', '/g/constructor/bot',
    '/g/__proto__/pagina', '/g/toString/bot', '/g/https%3A%2F%2Fevil.com/bot', '/g/soledad/https%3A%2F%2Fevil.com', '/g//evil.com/bot', '/g/..%2F..%2Fx/bot'];
  for (const ruta of rutas) {
    const { r, eventos } = await clic(ruta);
    assert.equal(r.status, 302, ruta);
    assert.equal(r.headers.get('location'), SIN_REGISTRO, ruta);
    assert.equal(eventos.length, 0, ruta);
  }
  // Una URL en cualquier parámetro no cambia el destino: sale solo de la lista.
  for (const q of ['url=https://evil.com', 'to=//evil.com', 'next=https%3A%2F%2Fevil.com', 'utm_content=https://evil.com']) {
    const { r } = await clic(`/g/romero/pagina?${q}`);
    assert.equal(r.headers.get('location'), GRUPOS.romero, q);
  }
});

test('vistas previas, rastreadores, prefetch, HEAD y peticiones sin User-Agent redirigen igual pero no cuentan', async () => {
  const robots = ['WhatsApp/2.24.20.1 A', 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', 'Googlebot/2.1 (+http://www.google.com/bot.html)',
    'TelegramBot (like TwitterBot)', 'Twitterbot/1.0', 'Slackbot-LinkExpanding 1.0', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'curl/8.4.0', 'LinkedInBot/1.0', 'Discordbot/2.0'];
  for (const agente of robots) {
    const { r, eventos } = await clic('/g/soledad/bot', { agente });
    assert.equal(r.status, 302, agente);
    assert.equal(r.headers.get('location'), GRUPOS.soledad, agente);
    assert.equal(eventos.length, 0, agente);
  }
  for (const headers of [{ 'sec-purpose': 'prefetch' }, { purpose: 'prefetch' }, { 'sec-purpose': 'prefetch;prerender' }]) {
    const { r, eventos } = await clic('/g/salk/pagina', { headers });
    assert.equal(r.headers.get('location'), GRUPOS.salk);
    assert.equal(eventos.length, 0, JSON.stringify(headers));
  }
  const head = await clic('/g/romero/bot', { method: 'HEAD' });
  assert.equal(head.r.status, 302);
  assert.equal(head.r.headers.get('location'), GRUPOS.romero);
  assert.equal(head.eventos.length, 0);
  const sinAgente = await clic('/g/romero/bot', { agente: null });
  assert.equal(sinAgente.r.headers.get('location'), GRUPOS.romero);
  assert.equal(sinAgente.eventos.length, 0);
});

test('si falla el registro (sin red o error de la API) la persona llega al grupo igual', async () => {
  for (const falla of ['sincrono', 'asincrono']) {
    const { r } = await clic('/g/salk/bot', { falla });
    assert.equal(r.status, 302, falla);
    assert.equal(r.headers.get('location'), GRUPOS.salk, falla);
  }
  // Sin ctx (p. ej. otro entorno) tampoco rompe.
  const r = await worker.fetch(new Request('https://eldolaron.com/g/salk/bot', { headers: { 'user-agent': PERSONA } }), ENV);
  assert.equal(r.headers.get('location'), GRUPOS.salk);
});

test('solo GET y HEAD; el resto de las rutas sigue llegando a los assets', async () => {
  const post = await clic('/g/salk/bot', { method: 'POST' });
  assert.equal(post.r.status, 405);
  assert.equal(post.eventos.length, 0);
  assert.equal(await (await worker.fetch(new Request('https://eldolaron.com/grupos'), ENV)).text(), 'assets');
  assert.equal(await (await worker.fetch(new Request('https://eldolaron.com/gx/salk/bot'), ENV)).text(), 'assets');
});
