import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.ts';
import { tienda } from './prueba-d1.ts';

// SEG-02 (#1161): en el host del personal, un cambio que llega desde otro sitio u otro host se rechaza;
// lo que no viene de un navegador (sin Origin) y las lecturas siguen pasando. Las pantallas no se dejan enmarcar fuera.
const RECHAZO = 'Petición de otro sitio rechazada.';
const retiro = { id: crypto.randomUUID(), monto: 100, motivo: 'prueba' };

test('un POST con Origin de otro sitio o de otro host propio responde 403', async () => {
  const t = tienda();
  for (const origen of ['https://malo.example', 'https://sandbox.viste.com.mx', 'http://caja.prueba', 'null']) {
    const r = await t.pedir('/api/retiros', retiro, 'POST', { origin: origen });
    assert.equal(r.status, 403, origen);
    assert.equal(r.cuerpo.error, RECHAZO, origen);
  }
  for (const metodo of ['PUT', 'DELETE', 'PATCH']) {
    assert.equal((await t.pedir('/api/nomina/config', {}, metodo, { origin: 'https://malo.example' })).cuerpo.error, RECHAZO, metodo);
  }
  // Sin Origin, un navegador que avisa que viene de otro sitio tampoco entra.
  assert.equal((await t.pedir('/api/retiros', retiro, 'POST', { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await t.pedir('/api/retiros', retiro, 'POST', { 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal(t.db.prepare('select count(*) n from retiros').get()!.n, 0);
});

test('el mismo origen, las peticiones sin Origin y las lecturas siguen pasando', async () => {
  const t = tienda();
  const mismo = await t.pedir('/api/nomina/config', { checador_activo: false, bono_centavos: 0, tolerancia_minutos: 0, retardos_permitidos: 0, faltas_permitidas: 0 },
    'PUT', { origin: 'https://caja.prueba', 'sec-fetch-site': 'same-origin' });
  assert.equal(mismo.status, 200, JSON.stringify(mismo.cuerpo));
  // Guiones con service token, el agente de impresión y el Worker de WhatsApp no mandan Origin.
  const sinOrigen = await t.pedir('/api/nomina/config', { checador_activo: false, bono_centavos: 0, tolerancia_minutos: 0, retardos_permitidos: 0, faltas_permitidas: 0 }, 'PUT');
  assert.equal(sinOrigen.status, 200);
  const lectura = await t.pedir('/api/yo', undefined, 'GET', { origin: 'https://malo.example', 'sec-fetch-site': 'cross-site' });
  assert.equal(lectura.status, 200);
  // El Worker de WhatsApp (por binding o HTTP) sigue llegando a su ruta: la respuesta es la de rutaAsistente, no el rechazo.
  assert.notEqual((await t.pedir('/api/asistente/consulta', {})).cuerpo.error, RECHAZO);
});

test('los avisos de Mercado Libre y Mercado Pago, el portal y las revendedoras no pasan por esta revisión', async () => {
  const t = tienda();
  Object.assign(t.env, { HOST_PORTAL: 'portal.prueba', HOST_REVENDEDORA: 'vender.prueba' });
  const pedir = async (url: string) => {
    const r = await worker.fetch!(new Request(url, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://eldolaron.com' }, body: '{}',
    }) as never, t.env, t.ctx as never);
    return (await r.json().catch(() => ({}))) as Record<string, unknown>;
  };
  assert.notEqual((await pedir('https://caja.prueba/api/ml/notificaciones/x')).error, RECHAZO);
  assert.notEqual((await pedir('https://caja.prueba/api/mp/notificaciones/x')).error, RECHAZO);
  assert.notEqual((await pedir('https://portal.prueba/api/catalogo/evento')).error, RECHAZO);
  assert.notEqual((await pedir('https://vender.prueba/api/vender/sms')).error, RECHAZO);
});

test('las pantallas del personal solo se dejan enmarcar por el mismo origen (la caja abre /socios en un marco)', async () => {
  const t = tienda();
  Object.assign(t.env, { ASSETS: { fetch: async () => new Response('<!doctype html><body></body>', { headers: { 'content-type': 'text/html' } }) } });
  const r = await t.enviar('/caja');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(r.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'/);
});
