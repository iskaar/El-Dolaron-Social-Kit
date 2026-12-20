import assert from 'node:assert/strict';
import test from 'node:test';
import { bajarFoto, interruptorEncendido, normalizarPieza, piezasNuevas, piezaVigente } from './catalogo.mjs';

const ORIGEN = 'https://dolarones.eldolaron.com';
const cruda = (extra = {}) => ({ codigo: 'ED-007407', nombre: 'Uñas postizas', marca: 'Olive & June', categoria: 'belleza', talla: null, precio: 9000,
  precio_lista: 18981, foto: `${ORIGEN}/api/catalogo/foto/ED-007407`, recorte: null, llegado_en: '2026-12-11', tiendas: ['Soledad'], ultima: false, ...extra });
const json = (cuerpo, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json' } });

test('normalizarPieza traduce los nombres de tienda del catálogo a sus claves', () => {
  assert.deepEqual(normalizarPieza(cruda({ tiendas: ['Soledad', 'Avenida Salk', 'Coronel Romero'] }), ORIGEN).tiendas, ['soledad', 'salk', 'romero']);
  assert.deepEqual(normalizarPieza(cruda(), ORIGEN), { codigo: 'ED-007407', nombre: 'Uñas postizas', talla: null, precio: 9000, precio_lista: 18981,
    foto: `${ORIGEN}/api/catalogo/foto/ED-007407`, llegado_en: '2026-12-11', tiendas: ['soledad'] });
});

test('normalizarPieza descarta lo que no se puede publicar con seguridad', () => {
  for (const mala of [null, cruda({ codigo: 'X-1' }), cruda({ nombre: ' ' }), cruda({ precio: 0 }), cruda({ precio: 90.5 }), cruda({ tiendas: [] }),
    cruda({ tiendas: ['Otra'] }), cruda({ foto: 'https://otro.example/f.jpg' }), cruda({ foto: 'nada' })]) assert.equal(normalizarPieza(mala, ORIGEN), null);
});

test('piezasNuevas pide los días configurados y sigue el cursor hasta que no hay más', async () => {
  const pedidas = [];
  const fetch = async (url) => {
    pedidas.push(`${url.pathname}${url.search}`);
    return url.searchParams.get('despues')
      ? json({ piezas: [cruda({ codigo: 'ED-000002' })], hay_mas: false, siguiente: null, bot_grupos_activo: true })
      : json({ piezas: [cruda({ codigo: 'ED-000001' }), cruda({ codigo: 'mala' })], bot_grupos_activo: true, hay_mas: true, siguiente: '2026-12-11T01:01:43.461Z~ED-000001' });
  };
  const { piezas, activo } = await piezasNuevas({ catalogo: `${ORIGEN}/api/catalogo`, dias: 3, fetch });
  assert.equal(activo, true);
  assert.deepEqual(piezas.map((p) => p.codigo), ['ED-000001', 'ED-000002']);
  assert.deepEqual(pedidas, ['/api/catalogo?dias=3', '/api/catalogo?dias=3&despues=2026-12-11T01%3A01%3A43.461Z%7EED-000001']);
});

test('piezasNuevas falla (no devuelve una lista a medias) si el catálogo falla o responde otra cosa', async () => {
  await assert.rejects(piezasNuevas({ catalogo: `${ORIGEN}/api/catalogo`, dias: 3, fetch: async () => json({ error: 'x' }, 503) }), /503/);
  await assert.rejects(piezasNuevas({ catalogo: `${ORIGEN}/api/catalogo`, dias: 3, fetch: async () => json({ piezas: 'no' }) }), /inesperado/);
});

test('piezaVigente devuelve null cuando la pieza ya no está a la venta', async () => {
  const fetch = async (url) => json({ piezas: url.searchParams.get('codigo') === 'ED-007407' ? [cruda()] : [], bot_grupos_activo: true });
  const vigente = await piezaVigente({ catalogo: `${ORIGEN}/api/catalogo`, codigo: 'ED-007407', fetch });
  assert.equal(vigente.pieza.codigo, 'ED-007407');
  assert.equal(vigente.activo, true);
  assert.equal((await piezaVigente({ catalogo: `${ORIGEN}/api/catalogo`, codigo: 'ED-000009', fetch })).pieza, null);
});

test('interruptor de /cm (#1159): solo un true explícito enciende; todo lo demás es apagado', () => {
  assert.equal(interruptorEncendido({ piezas: [], bot_grupos_activo: true }), true);
  for (const raro of [{ piezas: [] }, { bot_grupos_activo: false }, { bot_grupos_activo: 'true' }, { bot_grupos_activo: 1 }, { bot_grupos_activo: 'si' },
    { bot_grupos_activo: null }, null, undefined, 'x']) assert.equal(interruptorEncendido(raro), false);
});

test('piezasNuevas y piezaVigente reportan apagado con el campo en false, ausente (app sin desplegar) o en una sola página', async () => {
  const catalogo = `${ORIGEN}/api/catalogo`;
  for (const campo of [{ bot_grupos_activo: false }, {}, { bot_grupos_activo: 'true' }]) {
    const fetch = async () => json({ piezas: [cruda()], hay_mas: false, siguiente: null, ...campo });
    assert.equal((await piezasNuevas({ catalogo, dias: 3, fetch })).activo, false);
    assert.equal((await piezaVigente({ catalogo, codigo: 'ED-007407', fetch })).activo, false);
  }
  // Dos páginas: si cualquiera no trae el true explícito, no se publica.
  const fetch = async (url) => json(url.searchParams.get('despues')
    ? { piezas: [cruda()], hay_mas: false, siguiente: null, bot_grupos_activo: false }
    : { piezas: [cruda()], hay_mas: true, siguiente: '2026-12-11T01:01:43.461Z~ED-007407', bot_grupos_activo: true });
  assert.equal((await piezasNuevas({ catalogo, dias: 3, fetch })).activo, false);
});

test('con el catálogo caído no hay lectura: el bot no tiene con qué publicar (falla cerrado)', async () => {
  const catalogo = `${ORIGEN}/api/catalogo`;
  await assert.rejects(piezasNuevas({ catalogo, dias: 3, fetch: async () => { throw new Error('sin red'); } }), /sin red/);
  await assert.rejects(piezaVigente({ catalogo, codigo: 'ED-007407', fetch: async () => json({}, 500) }), /500/);
});

test('bajarFoto solo acepta imágenes con contenido', async () => {
  const foto = (cuerpo, tipo, status = 200) => async () => new Response(cuerpo, { status, headers: { 'content-type': tipo } });
  assert.equal((await bajarFoto('https://x/f', foto(new Uint8Array([255, 216, 255]), 'image/jpeg'))).length, 3);
  await assert.rejects(bajarFoto('https://x/f', foto('<html>', 'text/html')), /no es una imagen/);
  await assert.rejects(bajarFoto('https://x/f', foto(new Uint8Array(0), 'image/jpeg')), /vacía/);
  await assert.rejects(bajarFoto('https://x/f', foto('no', 'image/jpeg', 404)), /404/);
});
