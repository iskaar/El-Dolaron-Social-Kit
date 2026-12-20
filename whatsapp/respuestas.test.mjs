import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './worker.mjs';
import { esSimple, respuestaFija, respuestaFijaConClave, respuestaPara, temporada, bonoVigente, RESPALDO } from './respuestas.mjs';
import { SUCURSALES } from './sucursales.mjs';
import { comoMensaje } from './interactivos.mjs';

// #1125: el bono de reinauguración vence el 20/12/2026 (fecha de tienda). Las pruebas del FAQ de siempre usan una fecha sin bono.
const SIN_BONO = Date.parse('2026-12-21T18:00:00Z');
const DATOS_CADUCOS = /inauguraci|Mercancía General|11 a\. m\. a 8 p\. m\. para todas|abrimos todos los días/i;
const TIENDAS = ['Soledad', 'Coronel Romero', 'Av. Salk'];
const botones = (fija) => fija.mensajes.flatMap((m) => m.botones ?? []);

test('preguntas del FAQ reciben la respuesta aprobada, con o sin acentos', () => {
  assert.match(respuestaPara('cual es su telefono'), /444 543 7754/);
  assert.match(respuestaPara('Hacen envíos a domicilio?'), /viernes.*\$99.*gratis desde \$1,000/s);
  const saludo = respuestaPara('hola buenas tardes');
  assert.match(saludo, /Somos El Dolarón: mercancía y ropa americana/);
  assert.doesNotMatch(saludo, /inauguraci|promoci/i);
});

test('#1034: pagos y «qué es» son respuestas fijas con datos que ya publica el sitio', () => {
  for (const pregunta of ['¿Qué formas de pago tienen?', 'aceptan tarjeta', 'puedo pagar con transferencia', 'solo efectivo?']) {
    const r = respuestaFijaConClave(pregunta);
    assert.equal(r?.clave, 'pagos', pregunta);
    assert.match(r.texto, /efectivo, transferencia y tarjeta/);
  }
  for (const pregunta of ['¿Qué es un saldo?', 'es ropa usada?', 'qué es la paca', 'es ropa americana?']) {
    const r = respuestaFijaConClave(pregunta);
    assert.equal(r?.clave, 'que_es', pregunta);
    assert.match(r.texto, /Un saldo es mercancía que se vende por debajo de su precio original/);
    assert.deepEqual(botones(r).map((b) => b.title), TIENDAS);
  }
  assert.equal(respuestaFija('¿tienen ropa americana de niño?'), null); // «americana» sola no es la pregunta
});

test('#1034: la palabra «número» solo da el teléfono junto a teléfono, WhatsApp o celular', () => {
  assert.equal(respuestaFija('¿qué número de zapato manejan?'), null);
  assert.equal(respuestaFija('que numero calzan los tenis'), null);
  assert.equal(respuestaFija('¿cuál es su número?'), null);
  for (const pregunta of ['numero de telefono', 'su número de whatsapp', 'me das un número de celular']) {
    assert.equal(respuestaFijaConClave(pregunta)?.clave, 'telefono', pregunta);
  }
});

test('#1034: el horario y la ubicación preguntan la tienda con botones; el toque trae el horario de ESA tienda, nunca uno solo', () => {
  for (const pregunta of ['¿A qué hora abren?', 'horario', 'hasta que hora cierran']) {
    const r = respuestaFijaConClave(pregunta);
    assert.equal(r.clave, 'horario');
    assert.deepEqual(botones(r).map((b) => b.title), TIENDAS);
    assert.doesNotMatch(r.texto, /\d:\d\d/); // sin horario único
  }
  const horarios = { soledad: /Todos los días · 11:00 a\. m\. a 8:00 p\. m\./, romero: /Lunes a sábado · 9:00 a\. m\. a 7:00 p\. m\.; Domingos cerrado/,
    salk: /Lunes a sábado · 10:00 a\. m\. a 8:00 p\. m\.; Domingos · 10:00 a\. m\. a 3:00 p\. m\./ };
  for (const [clave, esperado] of Object.entries(horarios)) {
    const texto = respuestaFija(SUCURSALES[clave].nombre);
    assert.match(texto, esperado, clave);
    assert.doesNotMatch(texto, DATOS_CADUCOS);
  }
  assert.doesNotMatch(respuestaPara('hola'), /11 a\. m\. a 8 p\. m\./);
  assert.doesNotMatch(respuestaPara('cuanto cuesta el sofa'), /11 a\. m\./); // el respaldo no fija un horario
  assert.doesNotMatch(RESPALDO, /\d/);
});

test('#1034: con una sucursal nombrada llega su ficha corta: foto, dirección, horario, «Cómo llegar» y «Unirme al grupo», y no la de otra', () => {
  const casos = [
    ['Salk', 'salk', /Av\. Salk 1010/, /Romero|Hidalgo/],
    ['¿qué horario tiene la de Coronel Romero?', 'romero', /Prol\. Coronel Romero 515-A.*9:00 a\. m\. a 7:00 p\. m\./s, /Salk 1010|Hidalgo/],
    ['la del himno nacional', 'romero', /Prol\. Coronel Romero 515-A/, /Salk 1010|Hidalgo/],
    ['donde esta la de soledad', 'soledad', /Jardín Hidalgo 129.*eldolaron\.com\/general/s, /Romero|Salk|eldolaron\.com\/ropa/],
    ['me queda cerca la de progreso', 'salk', /Av\. Salk 1010/, /Romero|Hidalgo/],
    ['Hola, quiero información de la tienda de Salk', 'salk', /Av\. Salk 1010/, /Romero|Hidalgo/],
  ];
  for (const [pregunta, clave, esperado, ajeno] of casos) {
    const r = respuestaFijaConClave(pregunta);
    assert.equal(r.clave, `sucursal:${clave}`, pregunta);
    assert.match(r.texto, esperado, pregunta);
    assert.doesNotMatch(r.texto, ajeno, pregunta);
    const [ficha, grupo] = r.mensajes;
    assert.equal(r.mensajes.length, 2);
    assert.equal(ficha.enlace.titulo, 'Cómo llegar');
    assert.equal(ficha.enlace.url, SUCURSALES[clave].mapa);
    assert.equal(ficha.imagen, `https://eldolaron.com/assets/fachada-${clave}.jpg`);
    assert.match(ficha.cuerpo, new RegExp(`^📍 ${SUCURSALES[clave].direccion.replace('.', '\\.')}\\. .*\\n🕒 `, 's'));
    assert.equal(grupo.enlace.titulo, 'Unirme al grupo');
    assert.equal(grupo.enlace.url, `https://eldolaron.com/g/${clave}/bot`); // botón: enlace medible (#1044)
    assert.equal(grupo.enlace.directo, SUCURSALES[clave].grupo); // respaldo e historial: el grupo, sin la ruta medible
    assert.equal(grupo.imagen, undefined);
  }
  // Dos sucursales a la vez: botones de tienda, sin elegir por la persona.
  const dos = respuestaFijaConClave('cual esta mas cerca, soledad o salk');
  assert.equal(dos.clave, 'ubicacion');
  assert.deepEqual(botones(dos).map((b) => b.title), TIENDAS);
});

test('#1034: saludo o tienda con pregunta va al modelo; solo el saludo o la tienda sola recibe bienvenida o ficha', () => {
  for (const pregunta of ['Hola, ¿tienen tenis talla 8?', '¿Tienen chamarras en Salk?', 'buenas, quiero una playera', 'hola, ¿cuánto cuesta la de Romero?',
    '¿tienen juguetes?', 'quiero informes', 'la de salk tiene tenis?']) {
    assert.equal(respuestaFija(pregunta), null, pregunta);
  }
  const bienvenida = respuestaFija('¡Hola! ¿Me pueden dar más información?');
  for (const saludo of ['Hola, quiero más información', 'hola', 'Buenas tardes', 'hola buenos dias', 'hola qué tal']) assert.equal(respuestaFija(saludo), bienvenida, saludo);
  assert.equal(respuestaFijaConClave('hola').clave, 'saludo');
  assert.match(bienvenida, /Somos El Dolarón: mercancía y ropa americana.*cuál tienda te queda más cerca/is);
  assert.doesNotMatch(bienvenida, /promoci|descuento|inauguraci|\d:\d\d|Jardín|Salk 1010/i); // sin horarios ni direcciones
  // Una pregunta concreta gana a la bienvenida.
  assert.equal(respuestaFijaConClave('cuales son sus horarios').clave, 'horario');
  assert.equal(respuestaFijaConClave('hola, ¿a qué hora abren?').clave, 'horario');
});

test('#1034: la bienvenida son botones de tienda y una frase de temporada que vence sola (hora de tienda, America/Mexico_City)', () => {
  const b = respuestaFijaConClave('hola');
  assert.deepEqual(b.mensajes[0].botones, [
    { id: 'tienda:soledad', title: 'Soledad' }, { id: 'tienda:romero', title: 'Coronel Romero' }, { id: 'tienda:salk', title: 'Av. Salk' }]);
  const t = (iso) => temporada(Date.parse(iso));
  // 24/12 (hora de tienda, UTC-6) sigue siendo Navidad hasta las 23:59; el 25 no hay texto; el 26 empieza Reyes; el 6/1 termina Reyes.
  assert.equal(t('2026-12-07T18:00:00Z'), '¡Feliz Navidad!');
  assert.equal(t('2026-12-24T12:00:00Z'), '¡Feliz Navidad!');
  assert.equal(t('2026-12-25T05:59:00Z'), '¡Feliz Navidad!');   // 24/12 23:59 en San Luis Potosí
  assert.equal(t('2026-12-25T06:00:00Z'), '');                   // 25/12 00:00
  assert.equal(t('2026-12-25T18:00:00Z'), '');
  assert.equal(t('2026-12-26T05:59:00Z'), '');                   // 25/12 23:59
  assert.equal(t('2026-12-26T06:00:00Z'), '¡Feliz Día de Reyes!'); // 26/12 00:00
  assert.equal(t('2027-01-06T18:00:00Z'), '¡Feliz Día de Reyes!');
  assert.equal(t('2027-01-07T05:59:00Z'), '¡Feliz Día de Reyes!'); // 6/1 23:59
  assert.equal(t('2027-01-07T06:00:00Z'), '');                   // 7/1 00:00
  assert.equal(t('2027-02-01T18:00:00Z'), '');
  // La frase va dentro de la bienvenida y fuera de vigencia desaparece; nunca afirma promociones, precios ni existencias.
  // (el bono de reinauguración, #1125, agrega su línea hasta el 20/12; aquí se quita para ver solo la temporada)
  const en = (iso) => respuestaFijaConClave('hola', Date.parse(iso)).mensajes[0].cuerpo.replace(/\n🎁[^\n]*/, '');
  assert.match(en('2026-12-20T18:00:00Z'), /^¡Hola! 👋 Somos El Dolarón: mercancía y ropa americana 🇺🇸 ¡Feliz Navidad!\n¿Cuál tienda te queda más cerca\?$/);
  assert.match(en('2026-12-30T18:00:00Z'), /¡Feliz Día de Reyes!/);
  assert.equal(en('2027-01-10T18:00:00Z'), '¡Hola! 👋 Somos El Dolarón: mercancía y ropa americana 🇺🇸\n¿Cuál tienda te queda más cerca?');
  assert.doesNotMatch(`${en('2026-12-20T18:00:00Z')}${en('2026-12-30T18:00:00Z')}`, /promoci|descuento|\$|existencia/i);
});

test('#1034: ningún texto fijo pasa de dos líneas ni ~200 caracteres (salvo la ficha); uno o dos emojis; botones dentro de los límites de Meta', () => {
  const preguntas = ['hola', 'grupos', 'quiero unirme al grupo', 'hay descuento?', 'ubicacion', 'horario', 'apartar', 'envios', 'telefono', 'formas de pago',
    'que es un saldo', 'salk', 'romero', 'soledad', 'salk o romero'];
  const emojis = (t) => [...new Intl.Segmenter('es', { granularity: 'grapheme' }).segment(t)].filter((g) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(g.segment)).length;
  for (const pregunta of preguntas) {
    const r = respuestaFijaConClave(pregunta, SIN_BONO);
    assert.ok(r, pregunta);
    const esFicha = r.clave.startsWith('sucursal:');
    for (const m of r.mensajes.map(comoMensaje)) {
      assert.ok(m.cuerpo.split('\n').length <= 2, `${pregunta}: más de dos líneas`);
      assert.ok(m.cuerpo.length <= (esFicha ? 300 : 200), `${pregunta}: ${m.cuerpo.length} caracteres`);
      assert.ok(m.cuerpo.length <= 1024);
      assert.ok(emojis(m.cuerpo) >= 1 && emojis(m.cuerpo) <= 2, `${pregunta}: ${emojis(m.cuerpo)} emojis`);
      assert.ok((m.cuerpo.match(/\?/g) ?? []).length <= 1, `${pregunta}: más de una pregunta`);
      assert.ok((m.botones ?? []).length <= 3);
      for (const b of m.botones ?? []) assert.ok(b.title.length <= 20 && b.id.length <= 256 && /^tienda:\w+$/.test(b.id), b.title);
      if (m.enlace) assert.ok(m.enlace.titulo.length <= 20 && /^https:\/\//.test(m.enlace.url), m.enlace.titulo);
      assert.equal(Boolean(m.botones) && Boolean(m.enlace), false); // Meta: un tipo de botón por mensaje
    }
  }
  // Solo la ficha lleva enlaces, y solo como botón (sin URLs pegadas en el texto).
  for (const pregunta of preguntas) for (const m of respuestaFijaConClave(pregunta, SIN_BONO).mensajes.map(comoMensaje)) assert.doesNotMatch(m.cuerpo, /https?:\/\//, pregunta);
  assert.ok(RESPALDO.length <= 200);
});

test('sin promocion vigente: las preguntas de promo invitan a los grupos; apartado y envio siguen (#583, #1025, #1034)', () => {
  for (const pregunta of ['¿A qué hora es la inauguración?', 'tienen promocion', 'cómo funciona el cupón de 100 pesos', 'hay descuento?']) {
    const r = respuestaFijaConClave(pregunta, SIN_BONO);
    assert.equal(r.clave, 'promo', pregunta);
    assert.match(r.texto, /no tenemos ninguna promoción vigente.*grupos de WhatsApp/s);
    assert.doesNotMatch(r.texto, /inauguraci|primeras 100/i);
    assert.deepEqual(botones(r).map((b) => b.title), TIENDAS);
  }
  // El grupo de cada tienda sale con el botón «Unirme al grupo» de su ficha.
  const grupos = respuestaFijaConClave('quiero unirme al grupo');
  assert.equal(grupos.clave, 'grupos');
  assert.deepEqual(botones(grupos).map((b) => b.title), TIENDAS);
  const urls = ['soledad', 'romero', 'salk'].map((k) => respuestaFijaConClave(k).mensajes[1].enlace.directo);
  [/eldolaron\.com\/general/, /chat\.whatsapp\.com\/JL3BmCeiTG605owdTL2IHQ/, /chat\.whatsapp\.com\/JhnVd8oEChs99rUptOUdLJ/].forEach((re, i) => assert.match(urls[i], re));
  assert.equal(respuestaFijaConClave('¿Dónde están?').clave, 'ubicacion');
  assert.match(respuestaPara('me lo pueden apartar'), /\$100.*24 h.*7 días en la tienda donde está/);
  // #1161 (WA-08): la respuesta fija ya no promete recoger en cualquier tienda; (WA-12) quien avisa que ya pagó su apartado va al modelo.
  assert.doesNotMatch(respuestaPara('me lo pueden apartar'), /cualquiera de las 3/);
  for (const aviso of ['ya transferí el apartado', 'ya pagué mi apartado', 'te mando el comprobante del apartado']) assert.equal(respuestaFija(aviso), null, aviso);
  assert.equal(respuestaFijaConClave('¿apartan?').clave, 'apartado');
  assert.match(respuestaPara('apartar en salk'), /\$100.*7 días/); // la pregunta de apartado gana a la ficha
});

test('respuestaFija devuelve null cuando hace falta el modelo y esSimple separa lo corto de lo largo (#499)', () => {
  assert.equal(respuestaFija('cuanto cuesta el sofa'), null);
  assert.equal(respuestaFija('¿me recomiendas algo para regalar a mi mamá?'), null);
  assert.match(respuestaFija('horario'), /Cada tienda tiene su propio horario/);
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
  return { datos, get: async (k) => datos.get(k) ?? null, put: async (k, v) => { datos.set(k, v); }, delete: async (k) => { datos.delete(k); } };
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
    const env = { WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, ESPERA_RAFAGA_MS: 0, WHATSAPP_ACCESS_TOKEN: 'token', WHATSAPP_PHONE_NUMBER_ID: '1433484303171531', EVENTS: kv() };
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
    assert.equal(envio.llamadas[0].cuerpo.type, 'interactive');
    assert.match(envio.llamadas[0].cuerpo.interactive.body.text, /Cada tienda tiene su propio horario/);
  } finally { envio.restaurar(); }
});

test('sin token de envio no se contesta; sin texto, un audio recibe una sola invitacion a escribir y una reaccion nada (#1025)', async () => {
  const envio = conEnvio();
  try {
    const env = { WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, ESPERA_RAFAGA_MS: 0, EVENTS: kv() };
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

test('un fallo de envio no cambia el acuse a Meta (el interactivo rechazado se reenvía como texto, #1034)', async () => {
  const envio = conEnvio(500);
  try {
    const env = { WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, ESPERA_RAFAGA_MS: 0, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p', EVENTS: kv() };
    const respuesta = await worker.fetch(firmado(evento([{ id: 'wamid.4', from: '1', type: 'text', text: { body: 'hola' } }])), env, ctx);
    assert.equal(respuesta.status, 200);
    assert.equal(await respuesta.text(), 'EVENT_RECEIVED');
    await Promise.all(pendientes.splice(0));
    assert.deepEqual(envio.llamadas.map((l) => l.cuerpo.type), ['interactive', 'text']);
  } finally { envio.restaurar(); }
});

test('#1034: quien llega de un anuncio con «Hola» recibe la bienvenida con botones; al tocar su tienda, la ficha; una pregunta concreta no recibe la bienvenida', async () => {
  const envio = conEnvio();
  try {
    const env = { WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, ESPERA_RAFAGA_MS: 0, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p', EVENTS: kv() };
    // Clic a WhatsApp: Meta trae `referral` en el primer mensaje; el texto prellenado empieza con «Hola».
    const anuncio = { id: 'wamid.a1', from: '5214420000001', type: 'text', text: { body: 'Hola, quiero más información' }, referral: { source_type: 'ad', source_id: '1' } };
    await worker.fetch(firmado(evento([anuncio])), env, ctx);
    await Promise.all(pendientes.splice(0));
    const bienvenida = envio.llamadas[0].cuerpo;
    assert.equal(bienvenida.type, 'interactive');
    assert.equal(bienvenida.interactive.type, 'button');
    assert.match(bienvenida.interactive.body.text, /Somos El Dolarón.*cuál tienda te queda más cerca/is);
    assert.deepEqual(bienvenida.interactive.action.buttons.map((b) => b.reply.title), TIENDAS);
    // Escribir el nombre también funciona.
    await worker.fetch(firmado(evento([{ id: 'wamid.a2', from: '5214420000001', type: 'text', text: { body: 'La de Salk' } }])), env, ctx);
    await Promise.all(pendientes.splice(0));
    assert.equal(envio.llamadas.length, 3); // ficha (foto + «Cómo llegar») y «Unirme al grupo»
    assert.equal(envio.llamadas[1].cuerpo.interactive.type, 'cta_url');
    assert.match(envio.llamadas[1].cuerpo.interactive.body.text, /Av\. Salk 1010.*Domingos · 10:00 a\. m\. a 3:00 p\. m\./s);
    assert.equal(envio.llamadas[2].cuerpo.interactive.action.parameters.url, "https://eldolaron.com/g/salk/bot");
    // Con `referral` pero una pregunta concreta que no es del FAQ: nada de bienvenida; va al modelo (aquí sin clave, al respaldo).
    const juguetes = { id: 'wamid.b1', from: '5214420000002', type: 'text', text: { body: '¿tienen juguetes?' }, referral: { source_type: 'ad', source_id: '1' } };
    await worker.fetch(firmado(evento([juguetes])), env, ctx);
    await Promise.all(pendientes.splice(0));
    assert.match(envio.llamadas[3].cuerpo.text.body, /lo confirma el equipo/);
  } finally { envio.restaurar(); }
});

test('#1028: ninguna respuesta fija ofrece el grupo de ropa; Soledad tiene un solo grupo', () => {
  const preguntas = ['hola', 'grupos', 'quiero unirme al grupo', 'hay descuento?', 'donde esta la de soledad', 'Salk', 'romero', 'ubicacion', 'horario',
    'apartar', 'envios', 'telefono', 'cuanto cuesta el sofa', 'grupo de ropa', 'formas de pago', 'que es un saldo'];
  for (const pregunta of preguntas) {
    const r = respuestaPara(pregunta);
    assert.doesNotMatch(r, /eldolaron\.com\/ropa/, pregunta);
    assert.doesNotMatch(r, /grupo de ropa|Ropa americana \(Soledad\)/i, pregunta);
  }
  assert.equal(respuestaPara('soledad').match(/eldolaron\.com\/general/g).length, 1);
});

test('pagos: la PREGUNTA por formas de pago es fija; quien avisa de un pago o pregunta por uno hecho va al modelo', () => {
  for (const pregunta of ['¿aceptan tarjeta?', 'formas de pago', '¿puedo pagar con transferencia?', '¿solo efectivo?']) assert.equal(respuestaFijaConClave(pregunta)?.clave, 'pagos', pregunta);
  for (const aviso of ['ya hice la transferencia', 'ya pagué', 'te mando el comprobante de la transferencia', 'ya deposité', '¿ya les cayó mi pago?', 'pagué con tarjeta ayer']) {
    assert.equal(respuestaFija(aviso), null, aviso);
  }
});

test('anuncios: los textos por defecto de Meta reciben la bienvenida; con una pregunta o un producto van al modelo', () => {
  const bienvenida = respuestaFija('hola');
  for (const prellenado of ['Hola, ¿puedo obtener más información sobre esto?', '¡Hola! Quiero más información.', 'Hola, vi su anuncio en Facebook',
    'Hola, me interesa', 'Hola, quisiera más información por favor', '¡Hola! Me gustaría conseguir más información sobre esto.']) assert.equal(respuestaFija(prellenado), bienvenida, prellenado);
  for (const pregunta of ['Hola, me interesa una chamarra', 'Hola, ¿tienen tenis talla 8?', 'vi su anuncio, ¿tienen tenis?']) assert.equal(respuestaFija(pregunta), null, pregunta);
});

test('#1063: si ya nombró UNA tienda al pedir dirección, horario o grupo, sale su ficha y no se vuelve a preguntar cuál', () => {
  for (const [pregunta, clave] of [['Me pasa la dirección exacta en soledad', 'soledad'], ['¿a qué hora abren en la de salk?', 'salk'],
    ['pásame el grupo de la de romero porfa', 'romero']]) assert.equal(respuestaFijaConClave(pregunta)?.clave, `sucursal:${clave}`, pregunta);
  // Sin tienda, o con dos, sigue la pregunta de cuál.
  assert.equal(respuestaFijaConClave('Me pasa la dirección exacta')?.clave, 'ubicacion');
  assert.equal(respuestaFijaConClave('horario de soledad y salk por favor')?.clave, 'ubicacion');
});

// #1125: bono de reinauguración (punto 7 ter de app/src/legal.ts, v9). Hora de tienda = UTC-6.
const DIA_14 = Date.parse('2026-12-14T18:00:00Z');
const ULTIMO_INSTANTE = Date.parse('2026-12-21T05:59:59Z'); // 20/12 23:59:59
const PASADO = Date.parse('2026-12-21T06:00:00Z');          // 21/12 00:00
const LINEA_BONO = '🎁 Compra $300 o más y llévate 150 Dolarones en Av. Salk o Coronel Romero (75 en Soledad). ¿Primera vez? Te registras gratis en caja.';
const TEXTO_BONO = 'Sí 🎉 Hasta el domingo 20 de diciembre, en tu compra de $300 o más te llevas 150 Dolarones ($150 para tu siguiente compra) en Av. Salk o Coronel Romero; en Soledad, 75.\n¿Es tu primera compra? Te registras gratis en caja antes de pagar y también te tocan. ¿Cuál tienda te queda más cerca?';
const TEXTO_SIN_PROMO = 'Por ahora no tenemos ninguna promoción vigente 🙌 En los grupos de WhatsApp te enteras primero de lo que llega.\n¿Cuál tienda te queda más cerca?';

test('#1125: el bono vale hasta el 20/12/2026 23:59:59 hora de tienda y después vuelve solo el texto de «sin promoción»', () => {
  assert.equal(bonoVigente(Date.parse('2026-12-11T05:59:00Z')), false); // 10/12 23:59
  assert.equal(bonoVigente(Date.parse('2026-12-11T06:00:00Z')), true);  // 11/12 00:00
  assert.equal(bonoVigente(DIA_14), true);
  assert.equal(bonoVigente(ULTIMO_INSTANTE), true);
  assert.equal(bonoVigente(PASADO), false);
  for (const [ahora, vigente] of [[DIA_14, true], [ULTIMO_INSTANTE, true], [PASADO, false]]) {
    const promo = respuestaFijaConClave('¿tienen alguna promoción?', ahora);
    assert.equal(promo.clave, 'promo');
    assert.equal(promo.mensajes[0].cuerpo, vigente ? TEXTO_BONO : TEXTO_SIN_PROMO, new Date(ahora).toISOString());
    assert.deepEqual(botones(promo).map((b) => b.title), TIENDAS);
    const hola = respuestaFijaConClave('hola', ahora);
    assert.equal(hola.clave, 'saludo');
    assert.equal(hola.mensajes[0].cuerpo.includes(LINEA_BONO), vigente);
    assert.match(hola.mensajes[0].cuerpo, /\n¿Cuál tienda te queda más cerca\?$/);   // la pregunta sigue al final
    assert.deepEqual(botones(hola).map((b) => b.title), TIENDAS);
  }
  // Después del 20/12 la bienvenida es exactamente la de antes del bono.
  assert.equal(respuestaFijaConClave('hola', PASADO).mensajes[0].cuerpo, '¡Hola! 👋 Somos El Dolarón: mercancía y ropa americana 🇺🇸 ¡Feliz Navidad!\n¿Cuál tienda te queda más cerca?');
});

test('#1125: textos literales del bono y límites de WhatsApp para mensajes con botones', () => {
  const bienvenida = respuestaFijaConClave('hola', DIA_14);
  assert.equal(bienvenida.mensajes[0].cuerpo, `¡Hola! 👋 Somos El Dolarón: mercancía y ropa americana 🇺🇸 ¡Feliz Navidad!\n${LINEA_BONO}\n¿Cuál tienda te queda más cerca?`);
  assert.equal(respuestaFijaConClave('promo', DIA_14).mensajes[0].cuerpo, TEXTO_BONO);
  assert.doesNotMatch(`${TEXTO_BONO}${LINEA_BONO}`, /https?:\/\/|quedan|todavía hay|aún hay/i); // nunca promete que hay lugar
  for (const fija of [bienvenida, respuestaFijaConClave('promo', DIA_14)]) {
    for (const m of fija.mensajes.map(comoMensaje)) {
      assert.ok(m.cuerpo.length <= 1024, `${m.cuerpo.length} caracteres`);
      assert.ok(m.botones.length <= 3);
      for (const b of m.botones) assert.ok(b.title.length <= 20 && b.id.length <= 256, b.title);
    }
  }
});

test('#1125: con el bono vigente, las preguntas cortas sobre el bono y el registro caen en la respuesta fija; las de una cuenta concreta, no', () => {
  for (const pregunta of ['reinauguración', '¿Qué es el bono?', '150 dolarones', '¿Qué son los dolarones?', 'cómo me registro', '¿Tengo que ser socio?', 'bono de reinauguración',
    'hay promocion?', '¿a qué hora es la reinauguración?', 'cómo me hago socio', 'puedo registrarme en caja']) {
    for (const ahora of [DIA_14, ULTIMO_INSTANTE]) {
      const r = respuestaFijaConClave(pregunta, ahora);
      assert.equal(r?.clave, 'promo', pregunta);
      assert.equal(r.mensajes[0].cuerpo, TEXTO_BONO, pregunta);
    }
  }
  // Una cuenta concreta o una compra fuera de caja sigue al modelo, que la pasa al equipo.
  for (const pregunta of ['¿cuántos dolarones tengo?', 'no me cayeron mis dolarones', 'quiero usar mis dolarones', 'ya me registré', 'ya soy socio, ¿cuántos dolarones tengo?',
    'mis dolarones no aparecen', '¿cuenta el bono en Mercado Libre?', 'no me llegó el bono']) {
    assert.equal(respuestaFijaConClave(pregunta, DIA_14), null, pregunta);
  }
  // Después del 20/12 las preguntas del bono ya no caen en una respuesta fija: «sin promoción» es solo para promociones.
  for (const pregunta of ['150 dolarones', '¿Qué son los dolarones?', 'cómo me registro', '¿Tengo que ser socio?', 'reinauguración', '¿qué es el bono?']) {
    assert.equal(respuestaFijaConClave(pregunta, PASADO), null, pregunta);
  }
  assert.equal(respuestaFijaConClave('tienen promoción', PASADO).mensajes[0].cuerpo, TEXTO_SIN_PROMO);
});

test('#1125: el prellenado de los anuncios sigue cayendo en la bienvenida con el bono, y un mensaje sobre el bono recibe la respuesta fija', () => {
  const bienvenida = respuestaFijaConClave('hola', DIA_14).texto;
  assert.match(bienvenida, /150 Dolarones/);
  for (const prellenado of ['Hola', '¡Hola! Me gustaría conseguir más información sobre esto.', 'Hola, me interesa', 'Hola, ¿puedo obtener más información sobre esto?', 'Hola, vi su anuncio en Facebook']) {
    const r = respuestaFijaConClave(prellenado, DIA_14);
    assert.equal(r?.clave, 'saludo', prellenado);
    assert.equal(r.texto, bienvenida, prellenado);
  }
  assert.equal(respuestaFijaConClave('Hola, quiero el bono de reinauguración', DIA_14).clave, 'promo');
});
