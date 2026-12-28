// node --test src/sw-avisos.test.ts
// Issue #1291: tocar la notificación abre lo que anuncia, también con /avisos ya abierta.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const fuente = readFileSync(new URL('../public/sw-avisos.js', import.meta.url), 'utf8');

/** Instala el service worker y toca una notificación con `ruta` teniendo abiertas las páginas `abiertas`; devuelve lo que hizo. */
async function tocar(ruta: unknown, abiertas: string[] = []) {
  const oyentes: Record<string, (e: any) => void> = {};
  const hecho: unknown[][] = [];
  const self = {
    addEventListener: (n: string, f: (e: any) => void) => { oyentes[n] = f; },
    skipWaiting: async () => { hecho.push(['skipWaiting']); },
    clients: {
      matchAll: async () => abiertas.map((p) => ({ url: `https://caja.prueba${p}`, focus: async () => { hecho.push(['enfocar', p]); },
        postMessage: (m: { ruta: string }) => { hecho.push(['mensaje', m.ruta]); } })),
      openWindow: async (r: string) => { hecho.push(['abrir', r]); },
    },
  };
  vm.runInNewContext(fuente, { self, URL });
  oyentes.install({ waitUntil() {} });
  let espera: Promise<unknown> = Promise.resolve();
  oyentes.notificationclick({ notification: { close() {}, data: { ruta } }, waitUntil: (p: Promise<unknown>) => { espera = p; } });
  await espera;
  return hecho;
}

test('al instalarse no espera; abre la ruta local con `ver` y cualquier otra cosa abre /avisos', async () => {
  for (const ruta of ['/avisos?ver=P-12', '/avisos?ver=hacer', '/avisos', '/bultos', '/mensajes'])
    assert.deepEqual(await tocar(ruta), [['skipWaiting'], ['abrir', ruta]], ruta);
  for (const ruta of [undefined, 5, '//otro.mx', 'https://otro.mx/avisos', '/avisos?otro=1', '/avisos?ver=', '/avisos?ver=a&x=1', '/avisos#x', `/avisos?ver=${'a'.repeat(61)}`])
    assert.deepEqual((await tocar(ruta))[1], ['abrir', '/avisos'], String(ruta));
});

test('con /avisos abierta la enfoca y le manda la ruta; otra pantalla no cuenta', async () => {
  assert.deepEqual((await tocar('/avisos?ver=P-12', ['/caja', '/avisos?ver=pagos'])).slice(1), [['mensaje', '/avisos?ver=P-12'], ['enfocar', '/avisos?ver=pagos']]);
  assert.deepEqual((await tocar('/avisos?ver=P-12', ['/caja'])).slice(1), [['abrir', '/avisos?ver=P-12']]);
  assert.deepEqual((await tocar('/bultos', ['/avisos'])).slice(1), [['abrir', '/bultos']]);
});
