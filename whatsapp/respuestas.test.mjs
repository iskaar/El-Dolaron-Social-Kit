import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './worker.mjs';
import { esSimple, respuestaFija, respuestaPara } from './respuestas.mjs';

const GRUPOS = [/eldolaron\.com\/general/, /chat\.whatsapp\.com\/JL3BmCeiTG605owdTL2IHQ/, /chat\.whatsapp\.com\/JhnVd8oEChs99rUptOUdLJ/];
const DATOS_CADUCOS = /inauguraci|Mercancía General|11 a\. m\. a 8 p\. m\. para todas|abrimos todos los días/i;

test('preguntas del FAQ reciben la respuesta aprobada, con o sin acentos', () => {
  assert.match(respuestaPara('cual es su telefono'), /444 543 7754/);
  assert.match(respuestaPara('Hacen envíos a domicilio?'), /viernes.*\$99.*gratis desde \$1,000/s);
  const saludo = respuestaPara('hola buenas tardes');
  assert.match(saludo, /Gracias por escribir/);
  assert.match(saludo, /Calidad americana, precio mexicano\./);
  assert.doesNotMatch(saludo, /inauguraci/i);
});

test('#1025: el horario nunca es uno solo para las tres tiendas', () => {
  for (const pregunta of ['¿A qué hora abren?', 'horario', 'hasta que hora cierran']) {
    const r = respuestaPara(pregunta);
    assert.match(r, /Soledad: Todos los días · 11:00 a\. m\. a 8:00 p\. m\./);
    assert.match(r, /Coronel Romero: Lunes a sábado · 9:00 a\. m\. a 7:00 p\. m\.; Domingos cerrado/);
    assert.match(r, /Av\. Salk: Lunes a sábado · 10:00 a\. m\. a 8:00 p\. m\.; Domingos · 10:00 a\. m\. a 3:00 p\. m\./);
    assert.doesNotMatch(r, DATOS_CADUCOS);
  }
  assert.doesNotMatch(respuestaPara('hola'), /11 a\. m\. a 8 p\. m\./);
  assert.doesNotMatch(respuestaPara('cuanto cuesta el sofa'), /11 a\. m\./); // el respaldo ya no fija un horario
});

test('#1025: con una sucursal nombrada llega su ficha (dirección, cómo llegar, horario y grupo) y no la de otra', () => {
  const casos = [
    ['Salk', /Av\. Salk 1010.*Lunes a sábado · 10:00.*Domingos · 10:00 a\. m\. a 3:00 p\. m\..*maps\/dir.*Av\.\+Salk.*chat\.whatsapp\.com\/JhnVd8oEChs99rUptOUdLJ/s, /Romero|Hidalgo/],
    ['¿qué horario tiene la de Coronel Romero?', /Prol\. Coronel Romero 515-A.*9:00 a\. m\. a 7:00 p\. m\..*cerrado.*JL3BmCeiTG605owdTL2IHQ/s, /Salk 1010|Hidalgo/],
    ['la del himno nacional', /Prol\. Coronel Romero 515-A/, /Salk 1010|Hidalgo/],
    ['donde esta la de soledad', /Jardín Hidalgo 129.*maps\.app\.goo\.gl\/RgWXq1AUvyXsV9ts6.*eldolaron\.com\/general/s, /Romero|Salk|eldolaron\.com\/ropa/],
    ['me queda cerca la de progreso', /Av\. Salk 1010/, /Romero|Hidalgo/],
  ];
  for (const [pregunta, esperado, ajeno] of casos) {
    const r = respuestaPara(pregunta);
    assert.match(r, esperado, pregunta);
    assert.doesNotMatch(r, ajeno, pregunta);
  }
  // Dos sucursales a la vez: las 3 en una línea cada una, sin elegir por la persona.
  assert.match(respuestaPara('cual esta mas cerca, soledad o salk'), /Coronel Romero.*Av\. Salk.*cuál te queda más cerca/s);
});

test('#1025: llegada desde anuncio: bienvenida con las 3 tiendas y la pregunta, sin afirmar nada que caduque', () => {
  const bienvenida = respuestaPara('¡Hola! ¿Me pueden dar más información?');
  // El prellenado del anuncio empieza con «Hola»: la bienvenida sale por el saludo. Lo demás va al modelo.
  assert.equal(respuestaFija('Hola, quiero más información'), bienvenida);
  assert.equal(respuestaFija('¿tienen juguetes?'), null);
  assert.equal(respuestaFija('quiero informes'), null);
  assert.match(bienvenida, /Mercancía y ropa americana\. Calidad americana, precio mexicano\./);
  assert.match(bienvenida, /3 tiendas.*Jardín Hidalgo 129.*Prol\. Coronel Romero 515-A.*Av\. Salk 1010.*cuál te queda más cerca.*cómo llegar.*grupo de WhatsApp de esa tienda/s);
  assert.doesNotMatch(bienvenida, /promoci|descuento|navidad|reyes|inauguraci/i);
  // Una pregunta concreta del anuncio gana a la bienvenida.
  assert.match(respuestaFija('cuales son sus horarios'), /Cada tienda tiene su horario/);
  assert.match(respuestaFija('Salk'), /Av\. Salk 1010/);
});

test('sin promocion vigente: las preguntas de promo invitan a los grupos y a las tiendas; apartado y envio siguen (#583, #1025)', () => {
  for (const pregunta of ['¿A qué hora es la inauguración?', 'tienen promocion', 'cómo funciona el cupón de 100 pesos', 'hay descuento?']) {
    const r = respuestaPara(pregunta);
    assert.match(r, /no tenemos ninguna promoción vigente/);
    for (const enlace of GRUPOS) assert.match(r, enlace);
    assert.doesNotMatch(r, /inauguraci|primeras 100/i);
  }
  for (const pregunta of ['quiero unirme al grupo', 'tienen grupos de whatsapp', 'pasame los links']) {
    const r = respuestaPara(pregunta);
    for (const enlace of GRUPOS) assert.match(r, enlace);
    assert.match(r, /eldolaron\.com\/enlaces/);
  }
  const ubicacion = respuestaPara('¿Dónde están?');
  assert.match(ubicacion, /Jardín Hidalgo 129.*Prol\. Coronel Romero 515-A.*Av\. Salk 1010/s);
  assert.match(respuestaPara('me lo pueden apartar'), /\$100.*7 días.*cualquiera de las 3 tiendas/);
  assert.match(respuestaPara('apartar en salk'), /\$100.*7 días/); // la pregunta de apartado gana a la ficha
});

test('respuestaFija devuelve null cuando hace falta el modelo y esSimple separa lo corto de lo largo (#499)', () => {
  assert.equal(respuestaFija('cuanto cuesta el sofa'), null);
  assert.equal(respuestaFija('¿me recomiendas algo para regalar a mi mamá?'), null);
  assert.match(respuestaFija('horario'), /11:00 a\. m\./);
  assert.equal(esSimple('¿a qué hora abren?'), true);
  assert.equal(esSimple('hola, ¿dónde consigo una blusa talla M para un regalo de cumpleaños?'), false);
  assert.equal(esSimple(''), true);
});

test('lo no confirmado (precios, existencias) recibe respaldo o escala al equipo', () => {
  assert.match(respuestaPara('cuanto cuesta el sofa'), /lo confirma el equipo.*este mismo chat/);
  assert.match(respuestaPara(undefined), /este mismo chat/);
  assert.doesNotMatch(respuestaPara('hacen envios'), /no hacemos/);
});

const endpoint = 'https://whatsapp.eldolaron.com/webhook';
const secreto = 'test-app-secret';
const firmado = (cuerpo) => new Request(endpoint, {
  method: 'POST', body: cuerpo,
  headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secreto).update(cuerpo).digest('hex')}` },
});
const evento = (mensajes) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '0', changes: [{
  field: 'messages', value: { messages: mensajes } }] }] });
const kv = () => {
  const datos = new Map();
  return { datos, get: async (k) => datos.get(k) ?? null, put: async (k, v) => { datos.set(k, v); } };
};
function conEnvio(envs) {
  const llamadas = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opciones) => { llamadas.push({ url, cuerpo: JSON.parse(opciones.body), opciones }); return new Response('{}', { status: envs ?? 200 }); };
  return { llamadas, restaurar: () => { globalThis.fetch = original; } };
}
const pendientes = [];
const ctx = { waitUntil: (p) => pendientes.push(p) };

test('un mensaje de texto recibe una respuesta del FAQ una sola vez', async () => {
  const envio = conEnvio();
  try {
    const env = { WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, WHATSAPP_ACCESS_TOKEN: 'token', WHATSAPP_PHONE_NUMBER_ID: '1433484303171531', EVENTS: kv() };
    const mensaje = [{ id: 'wamid.1', from: '5214421234567', type: 'text', text: { body: 'Horario?' } }];
    assert.equal((await worker.fetch(firmado(evento(mensaje)), env, ctx)).status, 200);
    await Promise.all(pendientes.splice(0));
    // Meta reintenta el mismo evento: no se contesta de nuevo.
    await worker.fetch(firmado(evento(mensaje)), env, ctx);
    await Promise.all(pendientes.splice(0));
    assert.equal(envio.llamadas.length, 1);
    assert.match(envio.llamadas[0].url, /\/1433484303171531\/messages$/);
    assert.equal(envio.llamadas[0].opciones.headers.authorization, 'Bearer token');
    assert.equal(envio.llamadas[0].cuerpo.to, '5214421234567');
    assert.match(envio.llamadas[0].cuerpo.text.body, /Cada tienda tiene su horario.*11:00 a\. m\. a 8:00 p\. m\./s);
  } finally { envio.restaurar(); }
});

test('sin token de envio no se contesta; sin texto, un audio recibe una sola invitacion a escribir y una reaccion nada (#1025)', async () => {
  const envio = conEnvio();
  try {
    const env = { WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, EVENTS: kv() };
    assert.equal((await worker.fetch(firmado(evento([{ id: 'wamid.2', from: '1', type: 'text', text: { body: 'hola' } }])), env, ctx)).status, 200);
    await Promise.all(pendientes.splice(0));
    assert.equal(envio.llamadas.length, 0);
    const conToken = { ...env, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p' };
    await worker.fetch(firmado(evento([{ id: 'wamid.3', from: '1', type: 'audio', audio: {} }])), conToken, ctx);
    await Promise.all(pendientes.splice(0));
    assert.equal(envio.llamadas.length, 1);
    assert.match(envio.llamadas[0].cuerpo.text.body, /solo puedo leer mensajes de texto.*Soledad, Coronel Romero o Av\. Salk/);
    await worker.fetch(firmado(evento([{ id: 'wamid.5', from: '1', type: 'reaction', reaction: {} }, { id: 'wamid.6', from: '1', type: 'sticker', sticker: {} }])), conToken, ctx);
    await Promise.all(pendientes.splice(0));
    assert.equal(envio.llamadas.length, 1);
  } finally { envio.restaurar(); }
});

test('un fallo de envio no cambia el acuse a Meta', async () => {
  const envio = conEnvio(500);
  try {
    const env = { WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p', EVENTS: kv() };
    const respuesta = await worker.fetch(firmado(evento([{ id: 'wamid.4', from: '1', type: 'text', text: { body: 'hola' } }])), env, ctx);
    assert.equal(respuesta.status, 200);
    assert.equal(await respuesta.text(), 'EVENT_RECEIVED');
    await Promise.all(pendientes.splice(0));
    assert.equal(envio.llamadas.length, 1);
  } finally { envio.restaurar(); }
});

test('#1025: quien llega de un anuncio con «Hola» recibe la bienvenida y, al decir su tienda, la ficha; una pregunta concreta no recibe la bienvenida', async () => {
  const envio = conEnvio();
  try {
    const env = { WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p', EVENTS: kv() };
    // Clic a WhatsApp: Meta trae `referral` en el primer mensaje; el texto prellenado empieza con «Hola».
    const anuncio = { id: 'wamid.a1', from: '5214420000001', type: 'text', text: { body: 'Hola, quiero más información' }, referral: { source_type: 'ad', source_id: '1' } };
    await worker.fetch(firmado(evento([anuncio])), env, ctx);
    await Promise.all(pendientes.splice(0));
    assert.match(envio.llamadas[0].cuerpo.text.body, /3 tiendas.*cuál te queda más cerca/s);
    // Responde «Sí» o el nombre de la tienda: antes «Sí» se tragaba en silencio; ahora cada respuesta se atiende.
    await worker.fetch(firmado(evento([{ id: 'wamid.a2', from: '5214420000001', type: 'text', text: { body: 'La de Salk' } }])), env, ctx);
    await Promise.all(pendientes.splice(0));
    assert.equal(envio.llamadas.length, 2);
    assert.match(envio.llamadas[1].cuerpo.text.body, /Av\. Salk 1010.*Domingos · 10:00 a\. m\. a 3:00 p\. m\..*JhnVd8oEChs99rUptOUdLJ/s);
    // Con `referral` pero una pregunta concreta que no es del FAQ: nada de bienvenida; va al modelo (aquí sin clave, al respaldo).
    const juguetes = { id: 'wamid.b1', from: '5214420000002', type: 'text', text: { body: '¿tienen juguetes?' }, referral: { source_type: 'ad', source_id: '1' } };
    await worker.fetch(firmado(evento([juguetes])), env, ctx);
    await Promise.all(pendientes.splice(0));
    assert.match(envio.llamadas[2].cuerpo.text.body, /lo confirma el equipo/);
  } finally { envio.restaurar(); }
});

test('#1028: ninguna respuesta fija ofrece el grupo de ropa; Soledad tiene un solo grupo', () => {
  const preguntas = ['hola', 'grupos', 'quiero unirme al grupo', 'hay descuento?', 'donde esta la de soledad', 'Salk', 'romero', 'ubicacion', 'horario',
    'apartar', 'envios', 'telefono', 'cuanto cuesta el sofa', 'grupo de ropa'];
  for (const pregunta of preguntas) {
    const r = respuestaPara(pregunta);
    assert.doesNotMatch(r, /eldolaron\.com\/ropa/, pregunta);
    assert.doesNotMatch(r, /grupo de ropa|Ropa americana \(Soledad\)/i, pregunta);
  }
  assert.equal(respuestaPara('grupos').match(/eldolaron\.com\/general/g).length, 1);
});
