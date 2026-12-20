import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './worker.mjs';
import { RESPALDO, respuestaFijaConClave } from './respuestas.mjs';
import { HERRAMIENTAS, PAUSA_SEGUNDOS, RETENCION_SEGUNDOS, UBICACION, esFinDeConversacion, generarRespuesta, interpretar, promptDe } from './asistente.mjs';
import { MAX_TARJETAS } from './limites.mjs';
import { horaDeTienda } from './sucursales.mjs';

// #1125: el guion cambia por fecha de tienda. Las pruebas del guion de siempre usan una fecha sin bono (21/12/2026 12:00 hora de tienda).
const SIN_BONO = Date.parse('2026-12-21T18:00:00Z');
const PROMPT = promptDe(SIN_BONO);
const endpoint = 'https://whatsapp.eldolaron.com/webhook';
const secreto = 'test-app-secret';
const firmado = (cuerpo) => new Request(endpoint, {
  method: 'POST', body: cuerpo,
  headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secreto).update(cuerpo).digest('hex')}` },
});
const evento = (mensajes) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: mensajes } }] }] });
const texto = (id, de, cuerpo) => ({ id, from: de, type: 'text', text: { body: cuerpo } });

function kv(datos = {}) {
  const guardados = new Map(Object.entries(datos));
  return {
    guardados,
    get: async (k, tipo) => {
      const v = guardados.get(k);
      if (v === undefined) return null;
      return tipo === 'json' ? JSON.parse(v) : v;
    },
    put: async (k, v) => { guardados.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    delete: async (k) => { guardados.delete(k); },
    list: async () => ({ list_complete: true, keys: [] }),
  };
}

/** Simula Claude y Meta. `respuestaModelo` es el texto que devuelve el modelo, o null para fallar. */
function red(respuestaModelo) {
  const llamadas = { modelo: [], meta: [], urls: [] };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opciones) => {
    const cuerpo = JSON.parse(opciones.body);
    if (String(url).includes('anthropic')) {
      llamadas.modelo.push({ url, cuerpo, cabeceras: opciones.headers });
      if (respuestaModelo === null) return new Response('boom', { status: 500 });
      return new Response(JSON.stringify({ content: [{ type: 'text', text: respuestaModelo }] }), { status: 200 });
    }
    llamadas.meta.push(cuerpo);
    llamadas.urls.push(String(url));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${llamadas.meta.length}` }] }), { status: 200 });
  };
  return { llamadas, restaurar: () => { globalThis.fetch = original; } };
}
const pendientes = [];
const ctx = { waitUntil: (p) => pendientes.push(p) };
// El resumen anónimo (#1030) y el registro de contactos (#1045) se prueban en resumen.test.mjs y contacto.test.mjs: aquí la tienda simulada los acepta sin contarlos.
const SOLO_REGISTRO = ['/api/asistente/resumen', '/api/asistente/contacto'];
const sinResumen = (t) => t && { ...t, fetch: (p) => (SOLO_REGISTRO.includes(new URL(p.url).pathname) ? Promise.resolve(new Response(null, { status: 204 })) : t.fetch(p)) };
const entorno = (datos = {}, extra = {}) => ({
  WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, ESPERA_RAFAGA_MS: 0, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p',
  EVENTS: kv(datos), ...extra, ...(extra.TIENDA ? { TIENDA: sinResumen(extra.TIENDA) } : {}),
});
const correr = async (env, mensajes) => {
  await worker.fetch(firmado(evento(mensajes)), env, ctx);
  // El aviso (#1029) se encola con waitUntil desde dentro de la respuesta: se espera hasta que no quede nada.
  while (pendientes.length) await Promise.all(pendientes.splice(0));
};

test('interpreta SCORE y ESCALAR sin mostrarlos al cliente', () => {
  const r = interpretar('Abrimos de 11:00 a 20:00.\nSCORE: 2');
  assert.equal(r.texto, 'Abrimos de 11:00 a 20:00.');
  assert.equal(r.puntaje, 2);
  assert.equal(r.escalar, false);
  assert.equal(interpretar('Lo confirmo con el equipo. ESCALAR\nSCORE: 3').escalar, true);
  // #1161 (WA-01): un puntaje alto sin ESCALAR ya no escala (antes pausaba al asistente a media venta); el puntaje se queda para medir.
  assert.equal(interpretar('Te esperamos.\nSCORE: 8').escalar, false);
  assert.equal(interpretar('Te esperamos.\nSCORE: 8').puntaje, 8);
  // Issue #499: negritas de WhatsApp con un asterisco.
  assert.equal(interpretar('Tenemos una **Sudadera** ($200) y una **Playera**.\nSCORE: 4').texto, 'Tenemos una *Sudadera* ($200) y una *Playera*.');
});

test('mensajes de cierre no se contestan con historial', () => {
  assert.equal(esFinDeConversacion('gracias', true), true);
  assert.equal(esFinDeConversacion('gracias', false), false);
  assert.equal(esFinDeConversacion('¿?', true), false);
  // Issue #1025: «Sí», «1» o «Salk» son respuestas a la pregunta del asistente; antes (menos de 4 letras) se tragaban en silencio.
  for (const respuesta of ['Sí', 'si', 'no', '1', 'Salk']) assert.equal(esFinDeConversacion(respuesta, true), false, respuesta);
  for (const cierre of ['👍', ':)', 'ok', 'Gracias']) assert.equal(esFinDeConversacion(cierre, true), true, cierre);
});

test('#1161 (WA-02): «va», «sale», «ok» o 👍 después de una pregunta del asistente son un sí, no un cierre', () => {
  const pregunto = [{ role: 'user', content: 'Quiero la ED-000007' }, { role: 'assistant', content: 'Es una blusa de algodón, $280. ¿Te la aparto?' }];
  for (const si of ['Va', 'sale', 'Ok', '👍']) assert.equal(esFinDeConversacion(si, pregunto), false, si);
  // Un agradecimiento o un «no gracias» sigue cerrando aunque la última línea preguntara algo.
  for (const fin of ['gracias', 'no gracias', 'adiós']) assert.equal(esFinDeConversacion(fin, pregunto), true, fin);
  const cerro = [{ role: 'user', content: '¿abren hoy?' }, { role: 'assistant', content: 'Sí, hoy abrimos hasta las 8 p. m. 🙌' }];
  for (const fin of ['Va', 'ok', '👍', 'gracias']) assert.equal(esFinDeConversacion(fin, cerro), true, fin);
  assert.equal(esFinDeConversacion('Va', []), false);
});

test('#1161 (WA-02): «Va» como respuesta a «¿Te la aparto?» llega al modelo', async () => {
  const r = red('Perfecto, ¿a nombre de quién la aparto?\nSCORE: 7');
  try {
    const de = '5214421234567';
    const env = entorno({ [`historial:${de}`]: JSON.stringify([{ role: 'user', content: 'Quiero la ED-000007' }, { role: 'assistant', content: 'Blusa de algodón, $280. ¿Te la aparto?' }]) }, { ANTHROPIC_API_KEY: 'clave' });
    await correr(env, [texto('va1', de, 'Va')]);
    assert.equal(r.llamadas.modelo.length, 1);
    assert.deepEqual(r.llamadas.meta.map((m) => m.text?.body), ['Perfecto, ¿a nombre de quién la aparto?']);
    // WA-01: el puntaje alto sin ESCALAR no pausa ni calla al asistente.
    assert.equal(env.EVENTS.guardados.has(`pausado:${de}`), false);
  } finally { r.restaurar(); }
});

test('el prompt solo afirma los datos aprobados', () => {
  assert.match(PROMPT, /444 543 7754/);
  assert.match(PROMPT, /Todos los días · 11:00 a\. m\. a 8:00 p\. m\./);
  assert.match(PROMPT, /no inventes nada/);
  // Issue #499: conversa en general, pero el dato de la tienda sigue cerrado a la lista.
  assert.match(PROMPT, /Puedes conversar y orientar en general/);
  assert.match(PROMPT, /ningún otro/);
  assert.match(PROMPT, /este mismo chat/);
  assert.match(PROMPT, /un solo asterisco/);
  // Issue #583: la inauguración terminó; sin promoción vigente, se invita a los grupos y al mapa.
  assert.doesNotMatch(PROMPT, /inauguraci|primeras 100/i);
  assert.match(PROMPT, /NO hay ninguna promoción vigente/);
  assert.doesNotMatch(PROMPT, /eldolaron\.com\/ropa/); // #1028: Soledad tiene un solo grupo
  assert.match(PROMPT, /eldolaron\.com\/general/);
  assert.match(PROMPT, /otras promociones o descuentos/);
  // Issue #497: la ubicación y el apartado son datos aprobados; los envíos se escalan.
  assert.match(PROMPT, /Jardín Hidalgo 129/);
  assert.match(PROMPT, /\$100 \(o el total si la pieza cuesta menos\).*7 días/);
  // #1161 (WA-08, WA-07, WA-13): una sola regla de apartado, la tienda de cada pieza y qué hacer con una ya vendida.
  assert.doesNotMatch(PROMPT, /cualquiera de las 3 tiendas|No sabes en cuál de las 3 tiendas/);
  assert.match(PROMPT, /Cada pieza trae tiendas: di dónde está/);
  assert.match(PROMPT, /si la herramienta trae vendida, en ese mismo mensaje busca con buscar_productos su misma categoría y talla/);
  assert.deepEqual(HERRAMIENTAS[0].input_schema.properties.tienda.enum, ['soledad', 'romero', 'salk']);
  assert.match(PROMPT, /Envío nacional: los envíos salen los viernes.*jueves a las 8 p\. m\..*\$99.*gratis desde \$1,000/);
  assert.doesNotMatch(PROMPT, /no afirmes ni niegues|Las ventas son en sucursal/);
  // Issue #673 (2.ª parte): el apartado desde el portal (#668) se dice solo para piezas de buscar_productos.
  // #1154: el asistente aparta en el chat; los datos para transferir nunca los escribe el modelo.
  assert.match(PROMPT, /Tú la apartas aquí mismo con apartar_pieza cuando se cumplen TRES cosas/);
  assert.match(PROMPT, /nunca escribas banco, CLABE, cuenta ni titular/);
  assert.match(PROMPT, /Nunca canceles un apartado, nunca cobres ni des por recibido un pago, y nunca apartes sin que la persona lo pida/);
  assert.doesNotMatch(PROMPT, /\b\d{18}\b/);   // ninguna CLABE en el guion
  // Issue #673: la ficha de una pieza concreta sí se puede pegar; cualquier otro enlace sigue prohibido.
  assert.doesNotMatch(PROMPT, /no pegues enlaces de piezas/);
  assert.match(PROMPT, /Si la persona pregunta por una pieza concreta o por una sola de las que encontraste, puedes pegar su enlace \(campo url de la herramienta\)/);
  assert.match(PROMPT, /ahí la ve de cerca y la aparta con «Lo quiero»/);
  assert.match(PROMPT, /Nunca inventes enlaces ni pegues más de uno por mensaje/);
  assert.match(PROMPT, /Los únicos otros enlaces que puedes pegar son los de los grupos, los mapas de las tiendas y https:\/\/eldolaron\.com\/enlaces/);
});

test('llama al modelo con el prompt y el historial, y propaga los errores', async () => {
  const r = red('Hola, con gusto.\nSCORE: 1');
  try {
    const texto = await generarRespuesta([{ role: 'user', content: 'hola' }, { role: 'assistant', content: 'hola' }], '¿abren?', 'clave', null, [], SIN_BONO);
    assert.equal(texto, 'Hola, con gusto.\nSCORE: 1');
    const llamada = r.llamadas.modelo[0];
    assert.equal(llamada.cuerpo.model, 'claude-haiku-5-5');
    // #1034: el guion va con la fecha y hora de tienda y las tiendas abiertas.
    // #1161 (WA-21): el guion va en su propio bloque con caché y la hora en otro, sin marca, para no romper la caché cada minuto.
    assert.deepEqual(llamada.cuerpo.system[0], { type: 'text', text: PROMPT, cache_control: { type: 'ephemeral' } });
    assert.ok(llamada.cuerpo.system[1].text.startsWith('Ahora en San Luis Potosí: '));
    assert.equal(llamada.cuerpo.system[1].cache_control, undefined);
    // #1161 (WA-03): Claude Haiku 5.5 piensa por omisión y eso cuenta en max_tokens: esfuerzo bajo y margen.
    assert.deepEqual(llamada.cuerpo.output_config, { effort: 'low' });
    assert.ok(llamada.cuerpo.max_tokens >= 1024);
    assert.equal(llamada.cuerpo.messages.at(-1).content, '¿abren?');
    assert.equal(llamada.cabeceras['x-api-key'], 'clave');
  } finally { r.restaurar(); }
  const fallo = red(null);
  try {
    await assert.rejects(generarRespuesta([], 'hola', 'clave'));
  } finally { fallo.restaurar(); }
});

test('el asistente responde, guarda el turno y registra la respuesta para el personal', async () => {
  const r = red('Abrimos de 11:00 a 20:00.\nSCORE: 2');
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    await correr(env, [texto('m1', '5214421234567', '¿Qué me recomiendan para un regalo de cumpleaños de mi mamá?')]);
    assert.equal(r.llamadas.meta.length, 1);
    assert.equal(r.llamadas.meta[0].text.body, 'Abrimos de 11:00 a 20:00.');
    const historial = JSON.parse(env.EVENTS.guardados.get('historial:5214421234567'));
    assert.deepEqual(historial.map((t) => t.role), ['user', 'assistant']);
    const salida = [...env.EVENTS.guardados.entries()].find(([k]) => k.startsWith('saliente:'));
    assert.equal(JSON.parse(salida[1]).enviado_por, 'asistente automático');
  } finally { r.restaurar(); }
});

test('si el asistente escala, la conversación queda pausada y no vuelve a contestar', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    await correr(env, [texto('m2', '5214421234567', '¿Hacen factura?')]);
    assert.equal(env.EVENTS.guardados.has('pausado:5214421234567'), true);
    await correr(env, [texto('m3', '5214421234567', '¿Y los precios?')]);
    assert.equal(r.llamadas.modelo.length, 1);
    assert.equal(r.llamadas.meta.length, 1);
  } finally { r.restaurar(); }
});

test('#1034: si el modelo falla se reintenta una vez; si vuelve a fallar sale el respaldo sin horario y se escala con su aviso', async () => {
  const r = red(null);
  const tienda = tiendaAvisos();
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [texto('m4', '5214421234567', '¿tienen chamarras de piel para hombre?')]);
    assert.equal(r.llamadas.modelo.length, 2);
    assert.equal(r.llamadas.meta.length, 1);
    assert.equal(r.llamadas.meta[0].text.body, RESPALDO);
    assert.doesNotMatch(r.llamadas.meta[0].text.body, /\d/); // ningún horario
    assert.equal(env.EVENTS.guardados.has('pausado:5214421234567'), true);
    assert.deepEqual(tienda.avisos.map((x) => JSON.parse(x.cuerpo)), [{ motivo: 'escalada' }]);
    assert.equal(JSON.parse(env.EVENTS.guardados.get('historial:5214421234567')).length, 2); // el turno queda guardado
  } finally { r.restaurar(); }
  // Sin clave del modelo: mismo respaldo.
  const sinClave = red('no debe usarse');
  try {
    const env = entorno();
    await correr(env, [texto('m5', '5214429999999', '¿tienen chamarras de piel para hombre?')]);
    assert.equal(sinClave.llamadas.meta[0].text.body, RESPALDO);
    assert.equal(sinClave.llamadas.modelo.length, 0);
  } finally { sinClave.restaurar(); }
});

test('#1034: si el primer intento del modelo falla y el segundo sale bien, el cliente recibe esa respuesta y no se escala', async () => {
  const original = globalThis.fetch;
  const meta = [];
  let intentos = 0;
  globalThis.fetch = async (url, opciones) => {
    if (String(url).includes('anthropic')) {
      return ++intentos === 1 ? new Response('boom', { status: 529 }) : new Response(JSON.stringify(textoFinal('Sí, tenemos tenis.\nSCORE: 3')), { status: 200 });
    }
    meta.push(JSON.parse(opciones.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${meta.length}` }] }), { status: 200 });
  };
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    await correr(env, [texto('r1', '5214421234567', 'Hola, ¿tienen tenis talla 8?')]);
    assert.equal(intentos, 2);
    assert.deepEqual(meta.map((m) => m.text.body), ['Sí, tenemos tenis.']);
    assert.equal(env.EVENTS.guardados.has('pausado:5214421234567'), false);
  } finally { globalThis.fetch = original; }
});

test('sin clave, un mensaje del FAQ se contesta fijo (sin modelo)', async () => {
  const sinClave = red('no debe usarse');
  try {
    await correr(entorno(), [texto('m6', '5214429999999', 'telefono')]);
    assert.match(sinClave.llamadas.meta[0].text.body, /444 543 7754/);
    assert.equal(sinClave.llamadas.modelo.length, 0);
  } finally { sinClave.restaurar(); }
});

test('un mensaje corto del FAQ se contesta fijo sin llamar al modelo; uno largo sí va al modelo (#499)', async () => {
  const r = red('Claro, te cuento.\nSCORE: 3');
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    await correr(env, [texto('f1', '5214421234567', 'hola buenas')]);
    assert.equal(r.llamadas.meta[0].type, 'interactive');
    assert.match(r.llamadas.meta[0].interactive.body.text, /Somos El Dolarón.*cuál tienda te queda más cerca/is);
    assert.doesNotMatch(r.llamadas.meta[0].interactive.body.text, /inauguraci/i);
    assert.equal(r.llamadas.modelo.length, 0);
    await correr(env, [texto('f2', '5214421234567', 'hola, ¿dónde consigo una blusa talla M para un regalo de cumpleaños?')]);
    assert.equal(r.llamadas.modelo.length, 1);
    assert.match(r.llamadas.meta[1].text.body, /Claro, te cuento/);
  } finally { r.restaurar(); }
});

test('una imagen recibe la respuesta corta, sin el modelo', async () => {
  const r = red('no debe usarse');
  try {
    await correr(entorno({}, { ANTHROPIC_API_KEY: 'clave' }), [{ id: 'm6', from: '5214421234567', type: 'image', image: {} }]);
    assert.match(r.llamadas.meta[0].text.body, /Recibimos tu imagen/);
    assert.equal(r.llamadas.modelo.length, 0);
  } finally { r.restaurar(); }
});

/** Modelo que responde en secuencia (herramienta, luego texto) y Meta que registra envíos. */
function redSecuencia(respuestas) {
  const modelo = [];
  const meta = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opciones) => {
    if (String(url).includes('anthropic')) {
      modelo.push(JSON.parse(opciones.body));
      const siguiente = respuestas.shift();
      return new Response(JSON.stringify(siguiente), { status: 200 });
    }
    meta.push(JSON.parse(opciones.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${meta.length}` }] }), { status: 200 });
  };
  return { modelo, meta, restaurar: () => { globalThis.fetch = original; } };
}
const herramienta = (q) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'buscar_productos', input: { q } }] });
const textoFinal = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });

test('el modelo consulta productos y la respuesta usa lo que devolvió la tienda', async () => {
  const consultas = [];
  const r = redSecuencia([herramienta('camisa'), textoFinal('Tenemos Camisa polo a $250.00.\nSCORE: 4')]);
  try {
    const texto = await generarRespuesta([], '¿tienen camisas?', 'clave', async (nombre, entrada) => {
      consultas.push([nombre, entrada]);
      return { productos: [{ nombre: 'Camisa polo', precio: '$250.00' }] };
    });
    assert.equal(texto, 'Tenemos Camisa polo a $250.00.\nSCORE: 4');
    assert.deepEqual(consultas, [['buscar_productos', { q: 'camisa' }]]);
    assert.equal(r.modelo[0].tools[0].name, 'buscar_productos');
    const resultado = r.modelo[1].messages.at(-1).content[0];
    assert.equal(resultado.type, 'tool_result');
    assert.match(resultado.content, /Camisa polo/);
  } finally { r.restaurar(); }
});

test('sin consulta disponible el modelo no recibe herramientas', async () => {
  const r = redSecuencia([textoFinal('Lo confirmo con el equipo. ESCALAR')]);
  try {
    await generarRespuesta([], '¿tienen camisas?', 'clave', null);
    assert.equal(r.modelo[0].tools, undefined);
  } finally { r.restaurar(); }
});

test('#1063: el ciclo de herramientas tiene un tope y en el último paso el modelo tiene que contestar', async () => {
  const r = redSecuencia([herramienta('a'), herramienta('b'), herramienta('c'), textoFinal('En línea no la veo, pero en tienda hay más.\nSCORE: 3')]);
  try {
    const texto = await generarRespuesta([], 'hola', 'clave', async () => ({ productos: [] }));
    assert.match(texto, /En línea no la veo/);
    assert.equal(r.modelo.length, 4);
    // Antes el cuarto pedido no existía: tras 3 búsquedas se lanzaba error y la persona recibía el respaldo genérico.
    assert.deepEqual(r.modelo.map((c) => c.tool_choice?.type ?? null), [null, null, null, 'none']);
    assert.ok(r.modelo.every((c) => c.tools));
  } finally { r.restaurar(); }
});

test('el Worker atiende la consulta por el enlace privado con el token y responde al cliente', async () => {
  const r = redSecuencia([herramienta('camisa'), textoFinal('Tenemos Camisa polo a $250.00.\nSCORE: 3')]);
  const llamadasTienda = [];
  const env = entorno({}, {
    ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace',
    TIENDA: { fetch: async (peticion) => {
      llamadasTienda.push({ url: peticion.url, token: peticion.headers.get('x-asistente-token') });
      return new Response(JSON.stringify({ productos: [{ nombre: 'Camisa polo', precio: '$250.00' }] }), { status: 200 });
    } },
  });
  try {
    await correr(env, [texto('m7', '5214421234567', '¿tienen camisas?')]);
    assert.equal(llamadasTienda.length, 1);
    assert.match(llamadasTienda[0].url, /\/api\/asistente\/productos\?q=camisa$/);
    assert.equal(llamadasTienda[0].token, 'token-enlace');
    assert.equal(r.meta[0].text.body, 'Tenemos Camisa polo a $250.00.');
  } finally { r.restaurar(); }
});

// Issue #499, fase B: herramientas nuevas y tarjetas de producto.
const usar = (name, input = {}, id = 't1') => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] });
const pieza = (n, conFoto = true) => ({
  nombre: `Blusa ${n}`, precio: '$150.00', talla: 'M', disponibilidad: 'disponible',
  codigo: conFoto ? `ED-00000${n}` : null, foto: conFoto ? `https://dolarones.eldolaron.com/api/catalogo/foto/ED-00000${n}` : null,
  url: conFoto ? `https://eldolaron.com/?pieza=ED-00000${n}#catalogo` : null,
});
/** Tienda simulada por el service binding: registra rutas y responde según la ruta. */
function tiendaSimulada(respuestas) {
  const llamadas = [];
  return { llamadas, fetch: async (peticion) => {
    const url = new URL(peticion.url);
    llamadas.push({ ruta: url.pathname, params: Object.fromEntries(url.searchParams), token: peticion.headers.get('x-asistente-token') });
    return new Response(JSON.stringify(respuestas[url.pathname] ?? { error: 'no' }), { status: respuestas[url.pathname] ? 200 : 404 });
  } };
}

test('#499 y #583: el prompt obliga a consultar disponibilidad y mapa en vez de inventarlos; ya no hay herramienta de cupos', () => {
  assert.deepEqual(HERRAMIENTAS.map((h) => h.name), ['buscar_productos', 'apartar_pieza', 'horario_y_ubicacion']);
  assert.doesNotMatch(PROMPT, /cupos_promocion/);
  assert.match(PROMPT, /nunca cantidades/);
  assert.match(PROMPT, /horario_y_ubicacion/);
  // La categoría solo acepta las claves de la tienda.
  assert.ok(HERRAMIENTAS[0].input_schema.properties.categoria.enum.includes('ropa'));
});

test('#499: horario_y_ubicacion responde con datos confirmados sin tocar la tienda', async () => {
  const r = redSecuencia([usar('horario_y_ubicacion'), textoFinal('Abrimos de 11:00 a 20:00.\nSCORE: 2')]);
  try {
    let consultas = 0;
    await generarRespuesta([], '¿cómo llego?', 'clave', async () => { consultas++; return {}; });
    assert.equal(consultas, 0);
    const resultado = JSON.parse(r.modelo[1].messages.at(-1).content[0].content);
    assert.deepEqual(resultado, UBICACION);
    assert.deepEqual(UBICACION.tiendas.map((t) => t.nombre), ['Soledad', 'Coronel Romero', 'Av. Salk']);
    assert.match(UBICACION.tiendas[0].direccion, /Jardín Hidalgo 129/);
    assert.match(UBICACION.tiendas[1].horario, /9:00 a\. m\. a 7:00 p\. m\.; Domingos cerrado/);
    assert.equal(UBICACION.tiendas[2].grupo_whatsapp, 'https://chat.whatsapp.com/JhnVd8oEChs99rUptOUdLJ');
    assert.doesNotMatch(JSON.stringify(UBICACION), /eldolaron\.com\/ropa/);
    assert.equal(UBICACION.horario, undefined); // un solo horario para todas ya no es cierto
  } finally { r.restaurar(); }
});

test('#499: una herramienta que no existe no llega a la tienda', async () => {
  const r = redSecuencia([usar('borrar_inventario', { todo: true }), textoFinal('Lo confirmo con el equipo. ESCALAR')]);
  const tienda = tiendaSimulada({});
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [texto('p2', '5214421234567', 'necesito que me ayudes con algo de la tienda por favor')]);
    assert.equal(tienda.llamadas.filter((l) => l.ruta !== '/api/asistente/aviso').length, 0);
    assert.match(r.modelo[1].messages.at(-1).content[0].content, /error/);
  } finally { r.restaurar(); }
});

test('#1152: «Quiero la ED-…» (enlace «Lo quiero» de los grupos) va al modelo, consulta la tienda por código, manda la foto y escala', async () => {
  // No cae en respuesta fija ni en la bienvenida, ni con saludo delante.
  for (const t of ['Quiero la ED-000001', 'Hola, quiero la ED-000001']) assert.equal(respuestaFijaConClave(t), null, t);
  assert.match(PROMPT, /SOLO codigo/);
  assert.ok(HERRAMIENTAS[0].input_schema.properties.codigo);
  const r = redSecuencia([usar('buscar_productos', { codigo: 'ED-000001' }),
    textoFinal('Sí la tenemos: Blusa 1, talla M, $150.00. El equipo te confirma el apartado por este chat.\nFOTOS: ED-000001\nSCORE: 9\nESCALAR')]);
  const tienda = tiendaSimulada({ '/api/asistente/productos': { productos: [pieza(1)] }, '/api/asistente/aviso': { ok: true } });
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [texto('q1', '5214421234567', 'Quiero la ED-000001')]);
    assert.deepEqual(tienda.llamadas[0], { ruta: '/api/asistente/productos', params: { codigo: 'ED-000001' }, token: 'token-enlace' });
    assert.deepEqual(r.meta.map((m) => m.type), ['text', 'image']);
    assert.equal(r.meta[1].image.link, 'https://dolarones.eldolaron.com/api/catalogo/foto/ED-000001');
    assert.equal(env.EVENTS.guardados.has('pausado:5214421234567'), true);
  } finally { r.restaurar(); }
});

test('#499 B.4 y #1063: tras buscar_productos manda el texto y luego a lo más 3 tarjetas, solo de las piezas que pidió el modelo', async () => {
  const productos = [pieza(1), pieza(2, false), pieza(3), pieza(4), pieza(5)];
  const r = redSecuencia([usar('buscar_productos', { q: 'blusa', categoria: 'ropa', talla: 'M', precio_max: 200 }),
    // ED-000002 no tiene foto pública y ED-000009 no salió en la búsqueda: no se mandan. ED-000005 sobra del tope de 3.
    textoFinal('Tengo varias blusas talla M desde $150.00.\nFOTOS: ED-000001, ED-000002, ED-000003, ED-000009, ED-000004, ED-000005\nSCORE: 5')]);
  const tienda = tiendaSimulada({ '/api/asistente/productos': { productos } });
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [texto('p3', '5214421234567', '¿tienen blusas talla M de menos de 200 pesos?')]);
    assert.deepEqual(tienda.llamadas[0].params, { q: 'blusa', categoria: 'ropa', talla: 'M', max: '200' });
    assert.equal(MAX_TARJETAS, 3);
    assert.equal(r.meta.length, 1 + MAX_TARJETAS);
    assert.equal(r.meta[0].type, 'text');
    assert.equal(r.meta[0].text.body, 'Tengo varias blusas talla M desde $150.00.');
    const tarjetas = r.meta.slice(1);
    assert.ok(tarjetas.every((m) => m.type === 'image' && m.to === '5214421234567'));
    // La pieza sin foto pública se salta; el orden es el de la tienda.
    assert.deepEqual(tarjetas.map((m) => m.image.link), [1, 3, 4].map((n) => `https://dolarones.eldolaron.com/api/catalogo/foto/ED-00000${n}`));
    assert.equal(tarjetas[0].image.caption, 'Blusa 1 · $150.00 · ED-000001\nhttps://eldolaron.com/?pieza=ED-000001#catalogo');
    // Las tarjetas quedan en la vista de mensajes del personal; el historial del modelo guarda el texto y qué fotos ya salieron.
    assert.equal([...env.EVENTS.guardados.keys()].filter((k) => k.startsWith('saliente:')).length, 4);
    const historial = JSON.parse(env.EVENTS.guardados.get('historial:5214421234567'));
    assert.equal(historial.length, 2);
    assert.equal(historial[1].content, 'Tengo varias blusas talla M desde $150.00.\n[Fotos: ED-000001, ED-000003, ED-000004]');
  } finally { r.restaurar(); }
});

test('#499 B.4: si el modelo falla después de buscar, no manda tarjetas sueltas', async () => {
  const r = redSecuencia([usar('buscar_productos', { q: 'blusa' }), { stop_reason: 'end_turn', content: [] }]);
  const tienda = tiendaSimulada({ '/api/asistente/productos': { productos: [pieza(1)] } });
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [texto('p4', '5214421234567', '¿tienen blusas bonitas para regalar a mi hermana?')]);
    assert.equal(r.meta.length, 1);
    assert.equal(r.meta[0].type, 'text');
  } finally { r.restaurar(); }
});

test('#673: si el texto ya trae el enlace de ED-000001, el Worker no repite su tarjeta y manda las demás', async () => {
  const productos = [pieza(1), pieza(2), pieza(3), pieza(4)];
  const r = redSecuencia([usar('buscar_productos', { q: 'blusa' }),
    textoFinal('Esta te puede interesar, ahí la ve de cerca y la aparta con «Lo quiero»: https://eldolaron.com/?pieza=ED-000001\nFOTOS: ED-000001, ED-000002, ED-000003, ED-000004\nSCORE: 6')]);
  const tienda = tiendaSimulada({ '/api/asistente/productos': { productos } });
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [texto('p5', '5214421234567', '¿tienen blusas talla M?')]);
    assert.equal(r.meta[0].type, 'text');
    assert.match(r.meta[0].text.body, /\?pieza=ED-000001/);
    const tarjetas = r.meta.slice(1);
    assert.equal(tarjetas.length, MAX_TARJETAS);
    assert.deepEqual(tarjetas.map((m) => m.image.caption.match(/ED-\d+/)[0]), ['ED-000002', 'ED-000003', 'ED-000004']);
  } finally { r.restaurar(); }
});

test('escalar no deja al cliente sin respuesta todo el día y no encontrar una pieza no escala', () => {
  assert.ok(PAUSA_SEGUNDOS <= 3600);
  assert.match(PROMPT, /no aparece lo que buscan[^\n]*no agregues ESCALAR/);
});

test('#507: un mensaje del equipo desde la app (eco de coexistencia) calla al bot en ese chat y en ningún otro', async () => {
  const r = red('Claro, te ayudo.\nSCORE: 2');
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    const eco = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'smb_message_echoes', value: {
      messaging_product: 'whatsapp', metadata: { phone_number_id: 'p' },
      message_echoes: [{ from: '524445437754', to: '5214421234567', id: 'eco1', type: 'text', text: { body: 'Hola, sí la tenemos' } }],
    } }] }] });
    await worker.fetch(firmado(eco), env, ctx);
    await Promise.all(pendientes.splice(0));
    assert.equal(env.EVENTS.guardados.has('pausado:5214421234567'), true);
    assert.equal(r.llamadas.meta.length + r.llamadas.modelo.length, 0);
    await correr(env, [texto('m-eco1', '5214421234567', '¿Me la apartan para mañana en la tarde, por favor?')]);
    assert.equal(r.llamadas.meta.length, 0);
    await correr(env, [texto('m-eco2', '5214429999999', '¿Qué me recomiendan para un regalo de cumpleaños?')]);
    assert.equal(r.llamadas.meta.length, 1);
  } finally { r.restaurar(); }
});

test('#507: contesta desde el número que recibió el mensaje, y nunca desde uno fuera de la lista', async () => {
  const r = red('Claro, te ayudo.\nSCORE: 2');
  try {
    const env = entorno({}, { WHATSAPP_PHONE_NUMBER_ID: 'p442, p444' });
    const a = (numero, id, de) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: numero }, messages: [texto(id, de, 'Hola')],
    } }] }] });
    for (const [numero, id] of [['p444', 'n1'], ['p442', 'n2'], ['ajeno', 'n3']]) {
      await worker.fetch(firmado(a(numero, id, `52144212345${id.at(-1)}`)), env, ctx);
      await Promise.all(pendientes.splice(0));
    }
    assert.deepEqual(r.llamadas.urls, ['https://graph.facebook.com/v26.0/p444/messages', 'https://graph.facebook.com/v26.0/p442/messages']);
  } finally { r.restaurar(); }
});

// Issue #1029: aviso al equipo y a gerencia cuando el asistente escala o llega una imagen que no puede leer.
/** TIENDA simulada que solo cuenta los avisos (POST /api/asistente/aviso). `respuesta` decide qué contesta. */
function tiendaAvisos(respuesta = () => new Response('{"ok":true}', { status: 200 })) {
  const avisos = [];
  return { avisos, fetch: async (peticion) => {
    avisos.push({ url: peticion.url, metodo: peticion.method, token: peticion.headers.get('x-asistente-token'), cuerpo: await peticion.text() });
    return respuesta();
  } };
}

test('#1029: al escalar sale un solo aviso con el token y solo el motivo; no se repite durante la pausa ni al reanudar', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  const tienda = tiendaAvisos();
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    const de = '5214421234567', pregunta = '¿Hacen factura para una compra grande?';
    await correr(env, [texto('a1', de, pregunta)]);
    assert.equal(tienda.avisos.length, 1);
    assert.deepEqual(
      { ...tienda.avisos[0], cuerpo: JSON.parse(tienda.avisos[0].cuerpo) },
      { url: 'https://tienda.interno/api/asistente/aviso', metodo: 'POST', token: 'token-enlace', cuerpo: { motivo: 'escalada' } });
    // Ni el teléfono ni el texto del cliente salen en ninguna parte de la petición.
    assert.doesNotMatch(JSON.stringify(tienda.avisos), /5214421234567|factura|compra grande/);
    // Pausado: el bot calla y no avisa de nuevo.
    await correr(env, [texto('a2', de, '¿Hay?')]);
    assert.equal(tienda.avisos.length, 1);
    // Pasada la pausa (el vencimiento de KV), si vuelve a escalar dentro de la misma ventana de aviso, tampoco se repite.
    env.EVENTS.guardados.delete(`pausado:${de}`);
    await correr(env, [texto('a3', de, '¿Entonces me ayudan con mi pedido de hoy?')]);
    assert.equal(r.llamadas.meta.length, 2);
    assert.equal(tienda.avisos.length, 1);
    // Vencida también la marca, una nueva escalación vuelve a avisar.
    env.EVENTS.guardados.delete(`pausado:${de}`);
    env.EVENTS.guardados.delete(`avisado:${de}`);
    await correr(env, [texto('a4', de, '¿Y mi pedido de hoy lo mandan ya mismo?')]);
    assert.equal(tienda.avisos.length, 2);
  } finally { r.restaurar(); }
});

test('#1029: una respuesta que no escala no avisa; el FAQ fijo tampoco', async () => {
  const r = red('Abrimos de 11 a 8.\nSCORE: 2');
  const tienda = tiendaAvisos();
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [texto('b1', '5214421234567', '¿Qué me recomiendan para un regalo de cumpleaños de mi mamá?'), texto('b2', '5214421234567', 'horario')]);
    assert.equal(r.llamadas.meta.length, 2);
    assert.equal(tienda.avisos.length, 0);
  } finally { r.restaurar(); }
});

test('#1029: una imagen que no se puede leer avisa una sola vez y el cliente recibe su respuesta', async () => {
  const r = red('no debe usarse');
  const tienda = tiendaAvisos();
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [{ id: 'i1', from: '5214421234567', type: 'image', image: {} }, { id: 'i2', from: '5214421234567', type: 'image', image: {} }]);
    assert.equal(r.llamadas.meta.length, 2);
    assert.deepEqual(tienda.avisos.map((a) => JSON.parse(a.cuerpo)), [{ motivo: 'imagen' }]);
    assert.doesNotMatch(JSON.stringify(tienda.avisos), /5214421234567/);
  } finally { r.restaurar(); }
});

test('#1029: si el aviso falla o la app no responde, el cliente recibe su respuesta y se reintenta con el siguiente mensaje', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  const errores = [];
  const original = console.error;
  console.error = (m) => errores.push(String(m));
  try {
    // Falla: 500 de la app. La respuesta sale, la pausa queda y la marca se quita para reintentar.
    const caida = tiendaAvisos(() => new Response('no', { status: 500 }));
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: caida });
    await correr(env, [texto('c1', '5214421234567', '¿Hacen factura para una compra grande?')]);
    assert.equal(r.llamadas.meta.length, 1);
    assert.equal(env.EVENTS.guardados.has('pausado:5214421234567'), true);
    assert.equal(env.EVENTS.guardados.has('avisado:5214421234567'), false);
    assert.ok(errores.some((e) => e.includes('whatsapp_aviso_fallo') && !e.includes('5214421234567')));
    // El binding lanza: tampoco rompe nada.
    const lanza = { fetch: async () => { throw new Error('binding caído'); } };
    const env2 = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: lanza });
    await correr(env2, [texto('c2', '5214420000000', '¿Hacen factura para una compra grande?')]);
    assert.equal(r.llamadas.meta.length, 2);
    // Tarda: la respuesta ya salió y la pausa quedó guardada mientras el aviso sigue sin contestar.
    let soltar;
    const lenta = { fetch: () => new Promise((resolver) => { soltar = () => resolver(new Response('{}', { status: 200 })); }) };
    const env3 = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: lenta });
    await worker.fetch(firmado(evento([texto('c3', '5214429999999', '¿Hacen factura para una compra grande?')])), env3, ctx);
    await pendientes[0];
    assert.equal(r.llamadas.meta.length, 3);
    assert.equal(env3.EVENTS.guardados.has('pausado:5214429999999'), true);
    soltar();
    while (pendientes.length) await Promise.all(pendientes.splice(0));
  } finally { console.error = original; r.restaurar(); }
});

test('#1029: sin enlace a la tienda configurado no hay aviso ni error', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    await correr(env, [texto('d1', '5214421234567', '¿Hacen factura para una compra grande?')]);
    assert.equal(r.llamadas.meta.length, 1);
    assert.equal(env.EVENTS.guardados.has('avisado:5214421234567'), false);
  } finally { r.restaurar(); }
});

// Issue #1041: el aviso lleva la tienda que la persona eligió (solo su clave) y solo si está abierta; si no, va sin tienda (a gerencia).
const toqueTienda = (id, de, clave) => ({ id, from: de, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: `tienda:${clave}`, title: 'x' } } });
const LUNES_3PM = Date.parse('2026-12-07T21:00:00Z');       // lunes 15:00 en México: las tres abiertas
const LUNES_730PM = Date.parse('2026-12-08T01:30:00Z');     // lunes 19:30: Coronel Romero ya cerró; Soledad y Salk siguen abiertas
const NAVIDAD = Date.parse('2026-12-25T18:00:00Z');         // sin horario confirmado
const PREGUNTA = '¿Hacen factura para una compra grande?';
const avisosDe = (tienda) => tienda.avisos.map((a) => JSON.parse(a.cuerpo));

test('#1041: el toque de un botón de tienda se recuerda con la retención del historial y el aviso al escalar lleva solo su clave; la última gana', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  const tienda = tiendaAvisos();
  const reloj = mock.method(Date, 'now', () => LUNES_3PM);
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    const puestas = [];
    const poner = env.EVENTS.put;
    env.EVENTS.put = async (k, v, o) => { puestas.push([k, o]); return poner(k, v, o); };
    const de = '5214421234567';
    await correr(env, [toqueTienda('t1', de, 'romero')]);
    assert.equal(env.EVENTS.guardados.get(`tienda:${de}`), 'romero');
    assert.deepEqual(puestas.find(([k]) => k === `tienda:${de}`)[1], { expirationTtl: RETENCION_SEGUNDOS });
    assert.equal(tienda.avisos.length, 0, 'elegir tienda no avisa');
    await correr(env, [toqueTienda('t2', de, 'salk')]);
    assert.equal(env.EVENTS.guardados.get(`tienda:${de}`), 'salk');
    await correr(env, [texto('t3', de, PREGUNTA)]);
    assert.deepEqual(avisosDe(tienda), [{ motivo: 'escalada', tienda: 'salk' }]);
    assert.doesNotMatch(JSON.stringify(tienda.avisos), /5214421234567|factura/);
  } finally { reloj.mock.restore(); r.restaurar(); }
});

test('#1041: nombrar UNA sucursal también la recuerda; dos o ninguna no cambian la elegida', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  const tienda = tiendaAvisos();
  const reloj = mock.method(Date, 'now', () => LUNES_3PM);
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    const de = '5214421234567';
    await correr(env, [texto('n1', de, 'dirección de Soledad')]);
    assert.equal(env.EVENTS.guardados.get(`tienda:${de}`), 'soledad');
    await correr(env, [texto('n2', de, 'soledad o salk?'), texto('n3', de, 'horario')]);
    assert.equal(env.EVENTS.guardados.get(`tienda:${de}`), 'soledad');
    await correr(env, [texto('n4', de, PREGUNTA)]);
    assert.deepEqual(avisosDe(tienda), [{ motivo: 'escalada', tienda: 'soledad' }]);
  } finally { reloj.mock.restore(); r.restaurar(); }
});

test('#1041: sin tienda elegida el aviso sale sin tienda; la imagen lleva la tienda elegida', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  const tienda = tiendaAvisos();
  const reloj = mock.method(Date, 'now', () => LUNES_3PM);
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [texto('s1', '5214420000001', PREGUNTA)]);
    assert.deepEqual(avisosDe(tienda), [{ motivo: 'escalada' }]);
    await correr(env, [toqueTienda('s2', '5214420000002', 'romero'), { id: 's3', from: '5214420000002', type: 'image', image: {} }]);
    assert.deepEqual(avisosDe(tienda).at(-1), { motivo: 'imagen', tienda: 'romero' });
  } finally { reloj.mock.restore(); r.restaurar(); }
});

test('#1041: la tienda elegida está cerrada ahora o es un día sin horario confirmado: el aviso sale sin tienda (a gerencia)', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  const tienda = tiendaAvisos();
  let ahora = LUNES_730PM;
  const reloj = mock.method(Date, 'now', () => ahora);
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    // Romero cerró a las 7 p. m.; Salk sigue abierta.
    await correr(env, [toqueTienda('c1', '5214420000001', 'romero'), texto('c2', '5214420000001', PREGUNTA)]);
    await correr(env, [toqueTienda('c3', '5214420000002', 'salk'), texto('c4', '5214420000002', PREGUNTA)]);
    ahora = NAVIDAD;
    await correr(env, [toqueTienda('c5', '5214420000003', 'soledad'), texto('c6', '5214420000003', PREGUNTA)]);
    assert.deepEqual(avisosDe(tienda), [{ motivo: 'escalada' }, { motivo: 'escalada', tienda: 'salk' }, { motivo: 'escalada' }]);
  } finally { reloj.mock.restore(); r.restaurar(); }
});

test('#1041: con tienda elegida sigue avisando una sola vez por pausa', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  const tienda = tiendaAvisos();
  const reloj = mock.method(Date, 'now', () => LUNES_3PM);
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    const de = '5214421234567';
    await correr(env, [toqueTienda('u1', de, 'salk'), texto('u2', de, PREGUNTA)]);
    await correr(env, [texto('u3', de, '¿Hay?')]);                          // pausado: calla
    env.EVENTS.guardados.delete(`pausado:${de}`);
    await correr(env, [texto('u4', de, '¿Entonces me ayudan con mi pedido de hoy?')]);   // reanuda y escala de nuevo dentro de la ventana
    assert.equal(tienda.avisos.length, 1);
  } finally { reloj.mock.restore(); r.restaurar(); }
});

// Issue #1047: quien usa nombre de usuario de WhatsApp puede llegar sin `from` (teléfono), solo con `from_user_id` (BSUID). Cargas inventadas.
const ANA = 'MX.1000000000000000001', LUIS = 'MX.1000000000000000002';
const sinTel = (m, bsuid) => { const { from, ...resto } = m; return { ...resto, from_user_id: bsuid }; };

test('#1047: con teléfono todo sigue igual (clave y envío por `to`) y se guarda el alias del BSUID', async () => {
  const r = red('Abrimos de 11:00 a 20:00.\nSCORE: 2');
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    await correr(env, [{ ...texto('b1', '5214421234567', '¿Qué me recomiendan para un regalo de cumpleaños de mi mamá?'), from_user_id: ANA }]);
    assert.equal(r.llamadas.meta[0].to, '5214421234567');
    assert.equal(r.llamadas.meta[0].recipient, undefined);
    assert.equal(env.EVENTS.guardados.has('historial:5214421234567'), true);
    assert.equal(env.EVENTS.guardados.get(`alias:${ANA}`), '5214421234567');
  } finally { r.restaurar(); }
});

test('#1047: sin teléfono, texto de quien trae solo BSUID: contesta con `recipient`, guarda, escala, pausa y avisa sin ningún identificador', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  const tienda = tiendaAvisos();
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [sinTel(texto('b2', '', PREGUNTA), ANA)]);
    assert.equal(r.llamadas.meta.length, 1);
    assert.equal(r.llamadas.meta[0].recipient, ANA);
    assert.equal(r.llamadas.meta[0].to, undefined);
    assert.equal(env.EVENTS.guardados.has(`historial:${ANA}`), true);
    assert.equal(env.EVENTS.guardados.has(`pausado:${ANA}`), true);
    assert.equal(env.EVENTS.guardados.has(`avisado:${ANA}`), true);
    assert.equal(env.EVENTS.guardados.has(`cuota:${horaDeTienda().fecha}:${ANA}`), true);
    const salida = [...env.EVENTS.guardados.entries()].find(([k]) => k.startsWith('saliente:'));
    assert.equal(JSON.parse(salida[1]).para, ANA);
    assert.deepEqual(avisosDe(tienda), [{ motivo: 'escalada' }]);
    assert.doesNotMatch(JSON.stringify(tienda.avisos), /MX\.|factura/);
    // Pausado: no vuelve a contestar.
    await correr(env, [sinTel(texto('b3', '', '¿Hay?'), ANA)]);
    assert.equal(r.llamadas.meta.length, 1);
  } finally { r.restaurar(); }
});

test('#1047: toque de botón de tienda e imagen de quien trae solo BSUID se contestan con `recipient`; la imagen avisa', async () => {
  const r = red('no debe usarse');
  const tienda = tiendaAvisos();
  const reloj = mock.method(Date, 'now', () => LUNES_3PM);
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [sinTel(toqueTienda('b4', '', 'salk'), ANA)]);
    assert.ok(r.llamadas.meta.length >= 1 && r.llamadas.meta.every((m) => m.recipient === ANA && m.to === undefined));
    assert.equal(env.EVENTS.guardados.get(`tienda:${ANA}`), 'salk');
    const antes = r.llamadas.meta.length;
    await correr(env, [sinTel({ id: 'b5', type: 'image', image: {} }, ANA)]);
    assert.match(r.llamadas.meta[antes].text.body, /Recibimos tu imagen/);
    assert.equal(r.llamadas.meta[antes].recipient, ANA);
    assert.deepEqual(avisosDe(tienda), [{ motivo: 'imagen', tienda: 'salk' }]);
  } finally { reloj.mock.restore(); r.restaurar(); }
});

test('#1047: la misma persona no se parte: con teléfono en un mensaje y sin él en otro comparte historial y pausa', async () => {
  const r = red('Eso lo confirmo con el equipo. ESCALAR');
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    await correr(env, [{ ...texto('b6', '5214421234567', PREGUNTA), from_user_id: ANA }]);
    assert.equal(env.EVENTS.guardados.has('pausado:5214421234567'), true);
    await correr(env, [sinTel(texto('b7', '', '¿Hay?'), ANA)]);
    assert.equal(r.llamadas.meta.length, 1, 'pausada por el mensaje anterior');
    assert.equal(env.EVENTS.guardados.has(`pausado:${ANA}`), false);
    env.EVENTS.guardados.delete('pausado:5214421234567');
    await correr(env, [sinTel(texto('b8', '', '¿Y hacen envíos a toda la república?'), ANA)]);
    assert.equal(r.llamadas.meta[1].to, '5214421234567');
    assert.equal(r.llamadas.meta[1].recipient, undefined);
  } finally { r.restaurar(); }
});

test('#1047: dos personas distintas sin teléfono no se mezclan; el eco de coexistencia pausa solo a la suya', async () => {
  const r = red('Claro, te ayudo.\nSCORE: 2');
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    const eco = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'smb_message_echoes', value: {
      messaging_product: 'whatsapp', metadata: { phone_number_id: 'p' },
      message_echoes: [{ from: '524445437754', to_user_id: ANA, id: 'eco-b', type: 'text', text: { body: 'Hola' } }],
    } }] }] });
    await worker.fetch(firmado(eco), env, ctx);
    await Promise.all(pendientes.splice(0));
    assert.equal(env.EVENTS.guardados.has(`pausado:${ANA}`), true);
    await correr(env, [sinTel(texto('b9', '', '¿Qué me recomiendan para un regalo de cumpleaños de mi mamá?'), ANA)]);
    assert.equal(r.llamadas.meta.length, 0);
    await correr(env, [sinTel(texto('b10', '', '¿Qué me recomiendan para un regalo de cumpleaños de mi papá?'), LUIS)]);
    assert.equal(r.llamadas.meta.length, 1);
    assert.equal(r.llamadas.meta[0].recipient, LUIS);
    assert.equal(env.EVENTS.guardados.has(`historial:${LUIS}`), true);
    assert.equal(env.EVENTS.guardados.has(`historial:${ANA}`), false);
    // Sin teléfono ni BSUID válido no hay a quién contestar.
    await correr(env, [{ id: 'b11', type: 'text', text: { body: 'hola' } }, sinTel(texto('b12', '', 'hola'), 'no es un id')]);
    assert.equal(r.llamadas.meta.length, 1);
  } finally { r.restaurar(); }
});

test('#1047: el alias se escribe una sola vez mientras no cambie, y un KV que falla al leerlo o escribirlo no impide contestar', async () => {
  const r = red('Abrimos de 11:00 a 20:00.\nSCORE: 2');
  const errores = mock.method(console, 'error', () => {});
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    const alias = [];
    const poner = env.EVENTS.put;
    env.EVENTS.put = async (k, v, o) => { if (k.startsWith('alias:')) alias.push(k); return poner(k, v, o); };
    const hola = (id) => ({ ...texto(id, '5214421234567', '¿Qué me recomiendan para un regalo de cumpleaños de mi mamá?'), from_user_id: ANA });
    await correr(env, [hola('c1')]);
    await correr(env, [hola('c2')]);
    assert.equal(r.llamadas.meta.length, 2);
    assert.deepEqual(alias, [`alias:${ANA}`]);

    // Escribir falla: con teléfono se contesta igual.
    const roto = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    const poner2 = roto.EVENTS.put;
    roto.EVENTS.put = async (k, v, o) => { if (k.startsWith('alias:')) throw new Error('KV caído'); return poner2(k, v, o); };
    await correr(roto, [hola('c3')]);
    assert.equal(r.llamadas.meta.length, 3);
    assert.equal(r.llamadas.meta[2].to, '5214421234567');

    // Leer falla: con teléfono se contesta con él; sin teléfono, con el BSUID.
    const ciego = entorno({}, { ANTHROPIC_API_KEY: 'clave' });
    const leer = ciego.EVENTS.get;
    ciego.EVENTS.get = async (k, t) => { if (k.startsWith('alias:')) throw new Error('KV caído'); return leer(k, t); };
    await correr(ciego, [hola('c4')]);
    await correr(ciego, [sinTel(texto('c5', '', '¿Y hacen envíos a toda la república?'), LUIS)]);
    assert.equal(r.llamadas.meta[3].to, '5214421234567');
    assert.equal(r.llamadas.meta[4].recipient, LUIS);
    assert.doesNotMatch(JSON.stringify(errores.mock.calls), /MX\.|5214421234567/);
  } finally { errores.mock.restore(); r.restaurar(); }
});

// Issue #1063: auditoría de las conversaciones reales de diciembre.
test('#1063: una ráfaga de mensajes recibe UNA respuesta del modelo con todos los textos', async () => {
  const r = red('¿Qué talla buscas?\nSCORE: 4');
  try {
    const env = entorno({}, { ANTHROPIC_API_KEY: 'clave', ESPERA_RAFAGA_MS: 30 });
    // Como en producción: Meta manda cada mensaje en su propio webhook, casi al mismo tiempo.
    await Promise.all([
      worker.fetch(firmado(evento([texto('b1', '5214421234567', '¿tienen chamarras de mezclilla?')])), env, ctx),
      new Promise((listo) => setTimeout(listo, 5)).then(() => worker.fetch(firmado(evento([texto('b2', '5214421234567', 'en talla XL por favor')])), env, ctx)),
    ]);
    while (pendientes.length) await Promise.all(pendientes.splice(0));
    assert.equal(r.llamadas.modelo.length, 1);
    assert.equal(r.llamadas.modelo[0].cuerpo.messages.at(-1).content, '¿tienen chamarras de mezclilla? en talla XL por favor');
    assert.equal(r.llamadas.meta.length, 1);
    assert.equal(JSON.parse(env.EVENTS.guardados.get('historial:5214421234567'))[0].content, '¿tienen chamarras de mezclilla?\nen talla XL por favor');
    assert.equal(env.EVENTS.guardados.has('pendiente:5214421234567'), false);
  } finally { r.restaurar(); }
});

test('#1063: sin línea FOTOS no sale ninguna foto, y una foto que ya salió no se repite', async () => {
  const productos = [pieza(1), pieza(2), pieza(3)];
  const r = redSecuencia([usar('buscar_productos', { q: 'capucha' }), textoFinal('En línea veo una sudadera con capucha.\nSCORE: 4'),
    usar('buscar_productos', { q: 'blusa' }), textoFinal('Mira estas dos.\nFOTOS: ED-000001, ED-000002\nSCORE: 5')]);
  const tienda = tiendaSimulada({ '/api/asistente/productos': { productos } });
  try {
    const historial = [{ role: 'user', content: 'blusas' }, { role: 'assistant', content: 'Esta es linda.\n[Fotos: ED-000001]' }];
    const env = entorno({ 'historial:5214421234567': JSON.stringify(historial) }, { ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', TIENDA: tienda });
    await correr(env, [texto('f1', '5214421234567', '¿tienen sudaderas con capucha talla S?')]);
    assert.equal(r.meta.length, 1);
    assert.equal(r.meta[0].type, 'text');
    await correr(env, [texto('f2', '5214421234567', '¿y blusas en talla M para regalo?')]);
    const tarjetas = r.meta.slice(2);
    assert.deepEqual(tarjetas.map((m) => m.image.caption.match(/ED-\d+/)[0]), ['ED-000002']);
  } finally { r.restaurar(); }
});

test('#1063: interpretar quita FOTOS y [Fotos: …] del texto al cliente y devuelve los códigos', () => {
  const r = interpretar('Te mando dos.\n[Fotos: ED-1]\nFOTOS: ed-000010, ED-000011, ED-000010\nSCORE: 5');
  assert.equal(r.texto, 'Te mando dos.');
  assert.deepEqual(r.fotos, ['ED-000010', 'ED-000011']);
  assert.deepEqual(interpretar('Hola.\nSCORE: 1').fotos, []);
});

test('#1063: el guion no dice «no hay» cuando la búsqueda en línea no encuentra algo', () => {
  assert.match(PROMPT, /buscar_productos solo ve lo que está publicado en línea/);
  assert.match(PROMPT, /NUNCA digas que no hay ni que no tenemos/);
  assert.match(PROMPT, /como máximo 3 piezas por mensaje/);
});

test('#1125: el guion del modelo cambia por fecha de tienda: el bono hasta el 20/12 inclusive y, después, solo «sin promoción»', () => {
  const en = (iso) => promptDe(Date.parse(iso));
  const dia14 = en('2026-12-14T18:00:00Z');
  const ultimo = en('2026-12-21T05:59:00Z');   // 20/12 23:59 en San Luis Potosí
  const despues = en('2026-12-21T06:00:00Z');  // 21/12 00:00
  for (const vigente of [dia14, ultimo]) {
    assert.match(vigente, /bono de reinauguración.*domingo 20 de diciembre/s);
    assert.match(vigente, /\$300 o más pagada en dinero.*150 Dolarones en Av\. Salk o en Coronel Romero, y 75 en Soledad/s);
    assert.match(vigente, /150 Dolarones equivalen a \$150.*31 de enero de 2027/s);
    assert.match(vigente, /primeros 200 por tienda: NO sabes cuántos quedan, así que nunca prometas que todavía hay lugar/);
    assert.match(vigente, /NO es solo para quien ya es socio.*se registra gratis en caja.*ANTES de pagar.*sin cuenta de socio no da el bono/s);
    assert.match(vigente, /Coronel Romero cierra los domingos.*sábado 19/);
    assert.match(vigente, /Mercado Libre, en línea o por apartado: no afirmes.*ESCALAR/);
    assert.match(vigente, /Saldos, canjes y aclaraciones de la cuenta.*ESCALAR/);
    assert.doesNotMatch(vigente, /NO hay ninguna promoción vigente/);
    assert.match(vigente, /otras promociones o descuentos, saldos y canjes de Dolarones, aclaraciones de cuentas de socio/);
  }
  assert.match(despues, /NO hay ninguna promoción vigente/);
  assert.match(despues, /otras promociones o descuentos, Dolarones, cuentas de socio/);
  assert.doesNotMatch(despues, /reinauguración|150 Dolarones/);
  assert.equal(despues, PROMPT);
  // Se evalúa en cada llamada al modelo, no al cargar el módulo.
  assert.ok(en('2026-12-11T06:00:00Z').includes('bono de reinauguración'));
  assert.ok(!en('2026-12-11T05:59:00Z').includes('bono de reinauguración')); // 10/12 23:59: aún no empieza
});

test('#1125: generarRespuesta manda al modelo el guion de la fecha de tienda', async () => {
  const r = red('Con gusto.\nSCORE: 1');
  try {
    await generarRespuesta([], '¿qué es el bono?', 'clave', null, [], Date.parse('2026-12-15T18:00:00Z'));
    await generarRespuesta([], '¿qué es el bono?', 'clave', null, [], SIN_BONO);
    const [con, sin] = r.llamadas.modelo.map((l) => l.cuerpo.system.map((b) => b.text).join('\n\n'));
    assert.match(con, /bono de reinauguración/);
    assert.doesNotMatch(sin, /reinauguración/);
  } finally { r.restaurar(); }
});

test('#1161 (WA-03): una respuesta cortada por max_tokens (o rechazada) no sale al cliente: se reintenta y, si no, el respaldo', async () => {
  const original = globalThis.fetch;
  const corte = { stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Tenemos una blusa de algo' }] };
  globalThis.fetch = async () => new Response(JSON.stringify(corte), { status: 200 });
  const error = mock.method(console, 'error', () => {});
  try {
    await assert.rejects(generarRespuesta([], 'hola', 'clave'), /incompleta/);
    globalThis.fetch = async () => new Response(JSON.stringify({ ...corte, stop_reason: 'refusal' }), { status: 200 });
    await assert.rejects(generarRespuesta([], 'hola', 'clave'), /incompleta/);
    assert.ok(error.mock.calls.some((c) => /whatsapp_modelo_corte/.test(c.arguments[0])));
  } finally { globalThis.fetch = original; error.mock.restore(); }
  // En el Worker: la persona recibe el respaldo, nunca el texto cortado.
  const llamadas = [];
  globalThis.fetch = async (url, opciones) => {
    if (String(url).includes('anthropic')) return new Response(JSON.stringify(corte), { status: 200 });
    llamadas.push(JSON.parse(opciones.body));
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.c' }] }), { status: 200 });
  };
  const silencio = mock.method(console, 'error', () => {});
  try {
    await correr(entorno({}, { ANTHROPIC_API_KEY: 'clave' }), [texto('corte1', '5214421234567', '¿Qué blusas tienen en talla mediana para regalo?')]);
    assert.deepEqual(llamadas.map((m) => m.text?.body), [RESPALDO]);
  } finally { globalThis.fetch = original; silencio.mock.restore(); }
});

test('#1161 (WA-07): «la ED-… en qué sucursal» va al modelo (sabe dónde está la pieza) y el filtro tienda llega a la búsqueda', async () => {
  const r = red('Está en Soledad 🙌 ¿Te la aparto?\nSCORE: 6');
  try {
    await correr(entorno({}, { ANTHROPIC_API_KEY: 'clave' }), [texto('ubic1', '5214421234567', 'la ED-008332 en qué sucursal')]);
    assert.equal(r.llamadas.modelo.length, 1);
    await correr(entorno({}, { ANTHROPIC_API_KEY: 'clave' }), [texto('ubic2', '5214421234568', 'horario para recoger la ED-008332')]);
    assert.equal(r.llamadas.modelo.length, 2);
    // Sin código sigue la respuesta fija de siempre.
    await correr(entorno({}, { ANTHROPIC_API_KEY: 'clave' }), [texto('ubic3', '5214421234569', '¿en qué sucursal están?')]);
    assert.equal(r.llamadas.modelo.length, 2);
  } finally { r.restaurar(); }
  const original = globalThis.fetch;
  let paso = 0;
  globalThis.fetch = async () => new Response(JSON.stringify(paso++ === 0
    ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'buscar_productos', input: { q: 'chamarra', tienda: 'salk' } }] }
    : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'En Av. Salk no la veo en línea.\nSCORE: 3' }] }), { status: 200 });
  const urls = [];
  try {
    const consultar = async (nombre, entrada) => { urls.push(entrada); return { productos: [] }; };
    await generarRespuesta([], '¿tienen chamarras en Salk?', 'clave', consultar);
    assert.deepEqual(urls, [{ q: 'chamarra', tienda: 'salk' }]);
  } finally { globalThis.fetch = original; }
});

test('#1161 (WA-19): si el envío a Meta falla por red en un mensaje, los demás del mismo evento sí se contestan', async () => {
  const original = globalThis.fetch;
  const enviados = [];
  globalThis.fetch = async (url, opciones) => {
    if (JSON.parse(opciones.body).to === '5214421111111') throw new TypeError('fetch failed');   // la red falla con ese chat
    enviados.push(JSON.parse(opciones.body).to);
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.ok' }] }), { status: 200 });
  };
  const error = mock.method(console, 'error', () => {});
  try {
    const env = entorno();
    await correr(env, [texto('red1', '5214421111111', 'horario'), texto('red2', '5214422222222', 'horario')]);
    assert.deepEqual(enviados, ['5214422222222']);
    // Un KV que falla con el primero tampoco tumba al segundo.
    const get = env.EVENTS.get;
    let veces = 0;
    env.EVENTS.get = async (...a) => { if (veces++ === 0) throw new Error('kv'); return get(...a); };
    await correr(env, [texto('red3', '5214423333333', 'horario'), texto('red4', '5214424444444', 'horario')]);
    assert.ok(enviados.includes('5214424444444'));
    assert.ok(error.mock.calls.some((c) => /whatsapp_mensaje_fallo/.test(c.arguments[0])));
  } finally { globalThis.fetch = original; error.mock.restore(); }
});

test('#1161 (WA-20): el aviso de «solo texto» nombra las tiendas de SUCURSALES', async () => {
  const { SUCURSALES } = await import('./sucursales.mjs');
  const r = red('no se usa');
  try {
    await correr(entorno(), [{ id: 'audio-wa20', from: '5214421234560', type: 'audio', audio: { id: 'm' } }]);
    const cuerpo = r.llamadas.meta[0].text.body;
    for (const s of Object.values(SUCURSALES)) assert.match(cuerpo, new RegExp(s.nombre.replace('.', '\\.')));
    assert.match(cuerpo, /Soledad, Coronel Romero o Av\. Salk/);
  } finally { r.restaurar(); }
});
