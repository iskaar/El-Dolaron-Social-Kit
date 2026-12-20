// Issue #1030: resumen anónimo del asistente. Lo que importa: nunca sale teléfono, texto ni ids, y no rompe la respuesta.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './worker.mjs';
import { respuestaFijaConClave } from './respuestas.mjs';
import { horaDeTienda, SUCURSALES } from './sucursales.mjs';
import { herramientaUsada } from './resumen.mjs';
import { CLAVES_FIJAS, RESOLUCIONES, TIPOS, blobsDeResumen } from '../app/public/resumen-whatsapp.js';

const secreto = 'test-app-secret';
const TEL = '5214421234567', TEL2 = '5214420000002', TEL3 = '5214420000003', TEL4 = '5214420000004', TEL5 = '5214420000005';
const firmado = (cuerpo) => new Request('https://whatsapp.eldolaron.com/webhook', {
  method: 'POST', body: cuerpo,
  headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secreto).update(cuerpo).digest('hex')}` },
});
const evento = (mensajes) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: mensajes } }] }] });
const texto = (id, de, cuerpo, extra = {}) => ({ id, from: de, type: 'text', text: { body: cuerpo }, ...extra });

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

/** Claude (respuestas en cola; null = falla) y Meta simulados. */
function red(modelo) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opciones) => {
    if (String(url).includes('anthropic')) {
      const siguiente = modelo.shift();
      if (siguiente === null || siguiente === undefined) return new Response('boom', { status: 500 });
      return new Response(JSON.stringify(siguiente), { status: 200 });
    }
    return new Response(JSON.stringify({ messages: [{ id: `wamid.SALIENTE${Math.random()}` }] }), { status: 200 });
  };
  return { restaurar: () => { globalThis.fetch = original; } };
}
const final = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });
const usa = (name, input = {}) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name, input }] });

/** TIENDA simulada: guarda cada resumen recibido y contesta productos y avisos. */
function tienda(resumen = () => new Response(null, { status: 204 })) {
  const resumenes = [], crudas = [];
  return { resumenes, crudas, fetch: async (peticion) => {
    const url = new URL(peticion.url);
    const cuerpo = await peticion.text();
    crudas.push({ ruta: url.pathname, token: peticion.headers.get('x-asistente-token'), cuerpo });
    if (url.pathname === '/api/asistente/resumen') { resumenes.push(JSON.parse(cuerpo)); return resumen(); }
    if (url.pathname === '/api/asistente/contacto') return new Response(null, { status: 204 });   // #1045: se prueba en contacto.test.mjs
    if (url.pathname === '/api/asistente/productos') return new Response(JSON.stringify({ productos: [] }), { status: 200 });
    return new Response('{"ok":true}', { status: 200 });
  } };
}
const pendientes = [];
const ctx = { waitUntil: (p) => pendientes.push(p) };
const entorno = (datos, extra) => ({
  WHATSAPP_VERIFY_TOKEN: 'v', META_APP_SECRET: secreto, ESPERA_RAFAGA_MS: 0, WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: 'p',
  ANTHROPIC_API_KEY: 'clave', ASISTENTE_TOKEN: 'token-enlace', EVENTS: kv(datos), ...extra,
});
const correr = async (env, mensajes) => {
  await worker.fetch(firmado(evento(mensajes)), env, ctx);
  while (pendientes.length) await Promise.all(pendientes.splice(0));
};

test('toda respuesta fija trae una clave de la lista cerrada y ninguna clave queda sin cubrir', () => {
  const casos = { promo: 'promociones', apartado: 'quiero apartar', envio: 'hacen envios', grupos: 'el grupo', ubicacion: 'donde estan',
    horario: 'horario', telefono: 'telefono', pagos: 'formas de pago', que_es: 'que es un saldo', saludo: 'hola buenas', 'sucursal:soledad': 'soledad', 'sucursal:romero': 'romero', 'sucursal:salk': 'salk' };
  for (const [clave, mensaje] of Object.entries(casos)) {
    const fija = respuestaFijaConClave(mensaje);
    assert.equal(fija?.clave, clave, mensaje);
    assert.ok(CLAVES_FIJAS.includes(fija.clave), fija.clave);
    assert.ok(fija.texto);
  }
  // Dos tiendas nombradas dan la lista de tiendas: cuenta como ubicación.
  assert.equal(respuestaFijaConClave('salk o romero').clave, 'ubicacion');
  assert.deepEqual(Object.keys(casos).sort(), [...CLAVES_FIJAS].sort());
  for (const k of Object.keys(SUCURSALES)) assert.ok(CLAVES_FIJAS.includes(`sucursal:${k}`), k);
  assert.equal(respuestaFijaConClave('quiero una chamarra de piel color vino'), null);
});

test('la lista cerrada rechaza campos de más, valores libres y banderas que no son booleanas', () => {
  const bueno = { tipo: 'text', resolucion: 'modelo', primero: true, anuncio: false, escalo: false, herramienta: '' };
  assert.deepEqual(blobsDeResumen(bueno), ['whatsapp_resumen', 'text', 'modelo', '1', '0', '0', '']);
  for (const malo of [{ ...bueno, telefono: TEL }, { ...bueno, tipo: TEL }, { ...bueno, resolucion: 'fija:hola, quiero un precio' },
    { ...bueno, herramienta: 'borrar_inventario' }, { ...bueno, escalo: 'si' }, { ...bueno, primero: undefined }, null, [], 'texto']) {
    assert.equal(blobsDeResumen(malo), null, JSON.stringify(malo));
  }
  const { escalo, ...sinCampo } = bueno;
  assert.equal(blobsDeResumen(sinCampo), null);
  assert.equal(herramientaUsada(['borrar_inventario']), '');
  assert.equal(herramientaUsada(['buscar_productos', 'horario_y_ubicacion', 'buscar_productos']), 'ambas');
});

test('cada mensaje atendido deja un resumen con su categoría y sin teléfono, texto ni ids', async () => {
  const largo = 'ZETA-UNICO quiero una chamarra de piel color vino para mi hermano Eustaquio en talla grande';
  const r = red([
    final('Te la busco.\nSCORE: 3'),                                             // modelo
    usa('buscar_productos', { q: 'chamarra' }), usa('horario_y_ubicacion'), final('Hay y abrimos de 11 a 8.\nSCORE: 3'), // modelo con dos herramientas
    final('Eso lo confirma el equipo. ESCALAR'),                                // escalada
    null,                                                                       // modelo falla → respaldo
  ]);
  const t = tienda();
  try {
    const env = entorno({}, { TIENDA: t });
    const anuncio = { referral: { source_id: 'ANUNCIO-SECRETO', headline: 'titular del anuncio' } };
    await correr(env, [texto('wamid.ID1', TEL, 'hola', anuncio)]);                               // fija:saludo, primero, anuncio
    await correr(env, [texto('wamid.ID2', TEL, 'horario')]);                                     // fija:horario, no primero
    await correr(env, [texto('wamid.ID3', TEL, largo)]);                                         // modelo
    await correr(env, [texto('wamid.ID4', TEL, `${largo} y buscas la ficha de la chamarra por favor`)]); // modelo + ambas
    await correr(env, [{ id: 'wamid.ID5', from: TEL, type: 'image', image: { id: 'MEDIA-SECRETA' } }]);
    // Un mismo número solo puede mandar 5 por minuto (#503): lo demás va con otros números.
    await correr(env, [{ id: 'wamid.ID6', from: TEL3, type: 'audio', audio: { id: 'MEDIA-AUDIO' } }]);     // solo_texto, primero
    await correr(env, [texto('wamid.ID7', TEL2, 'horario')]);
    await correr(env, [texto('wamid.ID8', TEL2, 'gracias')]);                                             // fin_conversacion (👍 tras una pregunta es un «sí», #1161)
    await correr(env, [texto('wamid.ID9', TEL4, `${largo} ahora con otra frase larga distinta`)]);          // modelo que escala
    await correr(env, [texto('wamid.ID10', TEL5, `${largo} y ahora el modelo falla, qué hacemos`)]);        // respaldo

    const vistos = t.resumenes.map((x) => `${x.tipo}|${x.resolucion}|${+x.primero}${+x.anuncio}${+x.escalo}|${x.herramienta}`);
    assert.deepEqual(vistos, [
      'text|fija:saludo|110|',
      'text|fija:horario|000|',
      'text|modelo|000|',
      'text|modelo|000|ambas',
      'image|imagen|000|',
      'audio|solo_texto|100|',
      'text|fija:horario|100|',
      'text|fin_conversacion|000|',
      'text|modelo|101|',
      'text|respaldo|101|', // el modelo falla dos veces: respaldo y se escala (#1034)
    ]);
    for (const x of t.resumenes) assert.ok(blobsDeResumen(x), JSON.stringify(x));
    // Lo que viajó: ni teléfono, ni texto del cliente, ni ids de mensaje o de medios, ni datos del anuncio.
    const todo = JSON.stringify(t.crudas.filter((c) => c.ruta === '/api/asistente/resumen'));
    for (const prohibido of [TEL, TEL2, TEL3, TEL4, TEL5, '52144', 'ZETA-UNICO', 'chamarra', 'Eustaquio', 'wamid', 'ID1', 'MEDIA', 'ANUNCIO-SECRETO', 'titular']) {
      assert.ok(!todo.includes(prohibido), `el resumen contiene «${prohibido}»`);
    }
    for (const c of t.crudas.filter((c) => c.ruta === '/api/asistente/resumen')) {
      assert.equal(c.token, 'token-enlace');
      assert.deepEqual(Object.keys(JSON.parse(c.cuerpo)).sort(), ['anuncio', 'escalo', 'herramienta', 'primero', 'resolucion', 'tipo']);
    }
  } finally { r.restaurar(); }
});

test('con la cuota del número agotada el resumen dice sin_cuota', async () => {
  const r = red([]);
  const t = tienda();
  try {
    const hoy = horaDeTienda().fecha;   // #1161: día de tienda
    const env = entorno({ [`cuota:${hoy}:${TEL}`]: '25' }, { TIENDA: t });
    await correr(env, [texto('wamid.Q1', TEL, 'quiero saber si tienen una chamarra de piel color vino en talla grande')]);
    assert.deepEqual(t.resumenes.map((x) => x.resolucion), ['sin_cuota']);
  } finally { r.restaurar(); }
});

test('si el resumen falla, tarda o no hay enlace con la tienda, el cliente recibe su respuesta igual', async () => {
  const r = red([]);
  const errores = [];
  const original = console.error;
  console.error = (m) => errores.push(String(m));
  try {
    const caida = tienda(() => new Response('no', { status: 500 }));
    const env = entorno({}, { TIENDA: caida });
    await correr(env, [texto('wamid.F1', TEL, 'horario')]);
    assert.ok(env.EVENTS.guardados.has(`historial:${TEL}`), 'la conversación siguió');
    assert.ok([...env.EVENTS.guardados.keys()].some((k) => k.startsWith('saliente:')), 'se contestó al cliente');
    assert.ok(errores.some((e) => e.includes('whatsapp_resumen_fallo') && !e.includes(TEL)));

    const lanza = { fetch: async () => { throw new Error('binding caído'); } };
    const env2 = entorno({}, { TIENDA: lanza });
    await correr(env2, [texto('wamid.F2', TEL, 'horario')]);
    assert.ok([...env2.EVENTS.guardados.keys()].some((k) => k.startsWith('saliente:')));

    const sueltan = [];   // el resumen y el registro del contacto (#1045) quedan en camino
    const lenta = { fetch: () => new Promise((resolver) => { sueltan.push(() => resolver(new Response(null, { status: 204 }))); }) };
    const env3 = entorno({}, { TIENDA: lenta });
    await worker.fetch(firmado(evento([texto('wamid.F3', TEL, 'horario')])), env3, ctx);
    await pendientes[0];
    assert.ok([...env3.EVENTS.guardados.keys()].some((k) => k.startsWith('saliente:')), 'contestó aunque el resumen sigue en camino');
    sueltan.forEach((soltar) => soltar());
    while (pendientes.length) await Promise.all(pendientes.splice(0));

    const env4 = entorno({}, { TIENDA: undefined, ASISTENTE_TOKEN: undefined });
    await correr(env4, [texto('wamid.F4', TEL, 'horario')]);
    assert.ok([...env4.EVENTS.guardados.keys()].some((k) => k.startsWith('saliente:')));
  } finally { console.error = original; r.restaurar(); }
});

test('toda resolución posible está en la lista que valida la app', () => {
  for (const r of ['modelo', 'respaldo', 'sin_cuota', 'fin_conversacion', 'imagen', 'solo_texto']) assert.ok(RESOLUCIONES.includes(r), r);
  assert.ok(TIPOS.includes('interactive')); // el toque de un botón (#1034)
});
