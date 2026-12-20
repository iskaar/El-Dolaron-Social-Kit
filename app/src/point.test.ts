// node --test src/point.test.ts
// Cliente de la terminal Mercado Pago Point (Issue #1179) contra un fetch de mentira: ninguna prueba toca la red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { terminalDe, crearOrden, leerOrden, cancelarOrden } from './point.ts';

const fetchReal = globalThis.fetch;
const errorReal = console.error;
const env = { POINT_ACCESS_TOKEN: 'token-de-prueba', POINT_TERMINALES: JSON.stringify({ 'Caja 1': 'TERMINAL-DE-PRUEBA' }) } as unknown as Env;

interface Llamada { url: string; metodo: string; cabeceras: Record<string, string>; cuerpo: any; senal: AbortSignal | null | undefined }
function simular(responder: (l: Llamada) => Response | Promise<Response>) {
  const llamadas: Llamada[] = [];
  const errores: string[] = [];
  globalThis.fetch = (async (url: any, init: any = {}) => {
    const l: Llamada = { url: String(url), metodo: init.method ?? 'GET', cabeceras: Object.fromEntries(new Headers(init.headers).entries()),
      cuerpo: init.body ? JSON.parse(init.body) : null, senal: init.signal };
    llamadas.push(l);
    return responder(l);
  }) as typeof fetch;
  console.error = (...a: unknown[]) => { errores.push(a.map(String).join(' ')); };
  return { llamadas, errores };
}
const restaurar = () => { globalThis.fetch = fetchReal; console.error = errorReal; };
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json' } });

test('terminalDe: la terminal de la caja, o null sin token, sin la caja o con el JSON roto', () => {
  assert.equal(terminalDe(env, 'Caja 1'), 'TERMINAL-DE-PRUEBA');
  assert.equal(terminalDe(env, 'Caja 2'), null);
  assert.equal(terminalDe({ ...env, POINT_ACCESS_TOKEN: undefined } as Env, 'Caja 1'), null);
  assert.equal(terminalDe({ ...env, POINT_TERMINALES: undefined } as Env, 'Caja 1'), null);
  assert.equal(terminalDe({ ...env, POINT_TERMINALES: '{no es json' } as Env, 'Caja 1'), null);
  assert.equal(terminalDe({ ...env, POINT_TERMINALES: '["Caja 1"]' } as Env, 'Caja 1'), null);
});

test('crearOrden: pesos con 2 decimales en texto, llave de idempotencia, referencia, terminal y vencimiento', async () => {
  const { llamadas } = simular(() => json({ id: 'ORD1', status: 'created', total_amount: '300.50', transactions: { payments: [{ id: 'PAY1', amount: '300.50' }] } }, 201));
  try {
    const r = await crearOrden(env, { llave: 'folio-1', monto: 30050, terminalId: 'TERMINAL-DE-PRUEBA' });
    assert.deepEqual(r, { orden: { id: 'ORD1', estado: 'creado', pagoId: 'PAY1', monto: 30050 } });
    const [l] = llamadas;
    assert.equal(l.url, 'https://api.mercadopago.com/v1/orders');
    assert.equal(l.metodo, 'POST');
    assert.equal(l.cabeceras.authorization, 'Bearer token-de-prueba');
    assert.equal(l.cabeceras['x-idempotency-key'], 'folio-1');
    assert.ok(l.senal, 'lleva AbortSignal.timeout');
    assert.deepEqual(l.cuerpo, {
      type: 'point', external_reference: 'folio-1', transactions: { payments: [{ amount: '300.50' }] },
      config: { point: { terminal_id: 'TERMINAL-DE-PRUEBA', print_on_terminal: 'seller_ticket' } }, expiration_time: 'PT3M',
    });
    // Pesos enteros también llevan 2 decimales; nunca flotantes sueltos.
  } finally { restaurar(); }
  const enteros = simular(() => json({ id: 'ORD2', status: 'created' }, 201));
  try {
    await crearOrden(env, { llave: 'folio-2', monto: 100, terminalId: 'T' });
    assert.equal(enteros.llamadas[0].cuerpo.transactions.payments[0].amount, '1.00');
  } finally { restaurar(); }
});

test('crearOrden: 4xx es definitivo; red, tiempo agotado y 5xx no (la orden pudo crearse); sin token no llama a nadie', async () => {
  const d4 = simular(() => json({ message: 'terminal no disponible' }, 400));
  try { assert.deepEqual(await crearOrden(env, { llave: 'k', monto: 100, terminalId: 'T' }), { definitivo: true }); } finally { restaurar(); }
  const d5 = simular(() => json({}, 503));
  try { assert.deepEqual(await crearOrden(env, { llave: 'k', monto: 100, terminalId: 'T' }), { definitivo: false }); } finally { restaurar(); }
  simular(() => { throw new TypeError('Failed to fetch'); });
  try { assert.deepEqual(await crearOrden(env, { llave: 'k', monto: 100, terminalId: 'T' }), { definitivo: false }); } finally { restaurar(); }
  const sin = simular(() => json({}, 201));
  try {
    assert.deepEqual(await crearOrden({ ...env, POINT_ACCESS_TOKEN: undefined } as Env, { llave: 'k', monto: 100, terminalId: 'T' }), { definitivo: false });
    assert.equal(sin.llamadas.length, 0);
  } finally { restaurar(); }
  void d4; void d5;
});

test('leerOrden: cada estado de Mercado Pago a su estado; uno desconocido o un error es null', async () => {
  const esperado: Record<string, string> = { created: 'creado', at_terminal: 'en_terminal', action_required: 'en_terminal', processed: 'aprobado', failed: 'rechazado', expired: 'vencido', canceled: 'cancelado' };
  for (const [mp, nuestro] of Object.entries(esperado)) {
    const { llamadas } = simular(() => json({ id: 'ORD1', status: mp, total_amount: '300.00', transactions: { payments: [{ id: 'PAY1' }] } }));
    try {
      assert.deepEqual(await leerOrden(env, 'ORD1'), { id: 'ORD1', estado: nuestro, pagoId: 'PAY1', monto: 30000 }, mp);
      assert.equal(llamadas[0].url, 'https://api.mercadopago.com/v1/orders/ORD1');
    } finally { restaurar(); }
  }
  simular(() => json({ id: 'ORD1', status: 'algo_nuevo' }));
  try { assert.equal(await leerOrden(env, 'ORD1'), null); } finally { restaurar(); }
  simular(() => json({ message: 'no existe' }, 404));
  try { assert.equal(await leerOrden(env, 'ORD1'), null); } finally { restaurar(); }
});

test('cancelarOrden: en la terminal pide permiso de cancelar; sin terminal no; el log no lleva token ni cuerpo', async () => {
  const { llamadas, errores } = simular((l) => (l.url.endsWith('/cancel') && l.cabeceras['x-allow-cancelable-status'] ? json({ id: 'ORD1' }, 202) : json({ message: 'secreto del cuerpo' }, 409)));
  try {
    assert.equal(await cancelarOrden(env, 'ORD1', true), true);
    assert.equal(llamadas[0].url, 'https://api.mercadopago.com/v1/orders/ORD1/cancel');
    assert.equal(llamadas[0].metodo, 'POST');
    assert.equal(llamadas[0].cabeceras['x-allow-cancelable-status'], 'at_terminal');
    assert.ok(llamadas[0].cabeceras['x-idempotency-key']);
    assert.equal(await cancelarOrden(env, 'ORD1', false), false);
    assert.equal(llamadas[1].cabeceras['x-allow-cancelable-status'], undefined);
    const log = errores.join('\n');
    assert.match(log, /cancelar orden respondió 409/);
    assert.doesNotMatch(log, /token-de-prueba|secreto del cuerpo|TERMINAL/);
  } finally { restaurar(); }
});
