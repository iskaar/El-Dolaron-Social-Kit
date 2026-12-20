import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.ts';
import { tienda } from './prueba-d1.ts';
import { descargarImagen } from './imagenes-upc.ts';

// SEG-05 (#1161): una imagen bajada de internet solo se acepta en formatos de foto (nunca SVG)
// y /api/foto la sirve con nosniff y sandbox.
const URL_FOTO = 'https://target.scene7.com/is/image/Target/GUEST_ejemplo';
const bytes = new Uint8Array([255, 216, 255, 224]);

test('descargarImagen rechaza SVG y tipos raros, acepta formatos de foto', async (t) => {
  let tipo = '';
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes, { headers: { 'content-type': tipo } }));
  for (tipo of ['image/svg+xml', 'image/svg+xml; charset=utf-8', 'image/x-icon', 'image/vnd.microsoft.icon', 'text/html']) {
    await assert.rejects(descargarImagen(URL_FOTO), /Respuesta de imagen inválida/, tipo);
  }
  for (tipo of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'IMAGE/JPEG; charset=binary']) {
    assert.equal((await descargarImagen(URL_FOTO)).tipo, tipo.split(';')[0].toLowerCase(), tipo);
  }
});

test('/api/foto sirve la foto con nosniff y sandbox', async () => {
  const { env } = tienda();
  const id = crypto.randomUUID();
  await env.FOTOS.put(`fotos/${id}.jpg`, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
  const foto = await worker.fetch!(new Request(`https://caja.prueba/api/foto/${id}`) as never, env, {} as never);
  assert.equal(foto.status, 200);
  assert.equal(foto.headers.get('content-type'), 'image/jpeg');
  assert.equal(foto.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(foto.headers.get('content-security-policy'), 'sandbox');
});
