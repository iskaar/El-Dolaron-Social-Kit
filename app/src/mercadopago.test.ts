// node --test src/mercadopago.test.ts
// Cliente de Mercado Pago (Issue #1118) contra un fetch de mentira: ninguna prueba toca la red.
// Se reemplaza globalThis.fetch y se restaura al terminar cada una.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mpActivo, crearPreferencia, leerPago, reembolsar, causaFirma, pagosAprobados } from './mercadopago.ts';

const fetchReal = globalThis.fetch;
const errorReal = console.error;

const env = {
  MP_ACCESS_TOKEN: 'token-de-prueba',
  MP_FIRMA_SECRETA: 'secreto-de-prueba',
  MP_RUTA_NOTIFICACIONES: 'ruta-de-prueba',
} as unknown as Env;

interface Llamada { url: string; metodo: string; cabeceras: Record<string, string>; cuerpo: any; senal: AbortSignal | null | undefined }

/** Reemplaza fetch por `responder`, anota cada llamada y silencia/anota console.error. */
function simular(responder: (l: Llamada) => Response | Promise<Response>) {
  const llamadas: Llamada[] = [];
  const errores: string[] = [];
  globalThis.fetch = (async (url: any, init: any = {}) => {
    const l: Llamada = {
      url: String(url),
      metodo: init.method ?? 'GET',
      cabeceras: Object.fromEntries(new Headers(init.headers).entries()),
      cuerpo: init.body ? JSON.parse(init.body) : null,
      senal: init.signal,
    };
    llamadas.push(l);
    return responder(l);
  }) as typeof fetch;
  console.error = (...a: unknown[]) => { errores.push(a.map(String).join(' ')); };
  return { llamadas, errores };
}
const restaurar = () => { globalThis.fetch = fetchReal; console.error = errorReal; };
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json' } });

const PREF = { pedidoId: 'p1', folio: 12, total: 45050, correo: 'cliente@ejemplo.mx', vence: '2026-12-13T20:00:00.000Z', urlTicket: 'https://x/pedido/k', urlAviso: 'https://x/api/mp/notificaciones/s' };

test('mpActivo: false si falta cualquiera de los tres secretos', () => {
  assert.equal(mpActivo(env), true);
  assert.equal(mpActivo({ ...env, MP_ACCESS_TOKEN: undefined } as Env), false);
  assert.equal(mpActivo({ ...env, MP_FIRMA_SECRETA: undefined } as Env), false);
  assert.equal(mpActivo({ ...env, MP_RUTA_NOTIFICACIONES: '' } as Env), false);
});

test('crearPreferencia: pesos con decimales, referencia = pedido, solo medios inmediatos', async () => {
  const { llamadas } = simular(() => json({ id: 'pref-1', init_point: 'https://mp/pagar' }, 201));
  try {
    const r = await crearPreferencia(env, PREF);
    assert.deepEqual(r, { id: 'pref-1', url: 'https://mp/pagar' });
    const [l] = llamadas;
    assert.equal(l.url, 'https://api.mercadopago.com/checkout/preferences');
    assert.equal(l.metodo, 'POST');
    assert.equal(l.cabeceras.authorization, 'Bearer token-de-prueba');
    assert.equal(l.cabeceras['x-idempotency-key'], 'p1');
    assert.ok(l.senal, 'lleva AbortSignal.timeout');
    const c = l.cuerpo;
    assert.deepEqual(c.items, [{ title: 'Pedido P-12 · El Dolarón', quantity: 1, unit_price: 450.5, currency_id: 'MXN' }]);
    assert.equal(c.external_reference, 'p1');
    assert.deepEqual(c.payer, { email: 'cliente@ejemplo.mx' });
    assert.deepEqual(c.back_urls, { success: PREF.urlTicket, failure: PREF.urlTicket, pending: PREF.urlTicket });
    assert.equal(c.auto_return, 'approved');
    assert.equal(c.notification_url, PREF.urlAviso);
    assert.equal(c.binary_mode, true);
    assert.equal(c.expires, true);
    assert.equal(c.expiration_date_to, PREF.vence);
    assert.deepEqual(c.payment_methods.excluded_payment_types.map((t: any) => t.id), ['ticket', 'atm', 'bank_transfer']);
    assert.equal(c.payment_methods.installments, 1);
  } finally { restaurar(); }
});

test('crearPreferencia: no 2xx, red caída, respuesta sin id o sin secretos → null sin lanzar ni filtrar secretos', async () => {
  for (const responder of [
    () => json({ message: 'cliente@ejemplo.mx token-de-prueba' }, 400),
    () => { throw new Error('red caída token-de-prueba'); },
    () => json({ id: 'pref-1' }),
  ]) {
    const { errores } = simular(responder);
    try {
      assert.equal(await crearPreferencia(env, PREF), null);
      assert.equal(errores.length, 1);
      assert.doesNotMatch(errores[0], /token-de-prueba|cliente@ejemplo|secreto-de-prueba/);
    } finally { restaurar(); }
  }
  const { llamadas } = simular(() => json({}));
  try {
    assert.equal(await crearPreferencia({} as Env, PREF), null);
    assert.equal(llamadas.length, 0, 'apagado: no llama a nadie');
  } finally { restaurar(); }
});

test("leerPago: 450.5 → 45050 centavos; 404 → 'no_existe'; 500 → null", async () => {
  const { llamadas } = simular((l) => l.url.endsWith('/v1/payments/777')
    ? json({ id: 777, status: 'approved', external_reference: 'p1', transaction_amount: 450.5, currency_id: 'MXN' })
    : l.url.endsWith('/v1/payments/999') ? json({ message: 'error' }, 500) : json({ message: 'not found' }, 404));
  try {
    assert.deepEqual(await leerPago(env, '777'), { id: '777', estado: 'approved', referencia: 'p1', monto: 45050, moneda: 'MXN' });
    assert.equal(llamadas[0].url, 'https://api.mercadopago.com/v1/payments/777');
    assert.equal(llamadas[0].metodo, 'GET');
    assert.equal(llamadas[0].cabeceras.authorization, 'Bearer token-de-prueba');
    assert.ok(llamadas[0].senal);
    // No existe (lo que manda el simulador del panel): definitivo. Cualquier otra falla: no se pudo leer, se reintenta.
    assert.equal(await leerPago(env, '888'), 'no_existe');
    assert.equal(await leerPago(env, '999'), null);
  } finally { restaurar(); }
});

test('leerPago: redondea flotantes (19.99 → 1999), campos ausentes → cadena vacía, red caída → null', async () => {
  simular(() => json({ id: 5, status: 'rejected', transaction_amount: 19.99 }));
  try {
    const p = await leerPago(env, '5');
    assert.deepEqual(p, { id: '5', estado: 'rejected', referencia: '', monto: 1999, moneda: '' });
  } finally { restaurar(); }
  // Sin monto, con monto no numérico o con cuerpo ilegible: null y una sola línea de log (nunca un NaN).
  for (const cuerpo of [{ id: 5, status: 'approved' }, { id: 5, transaction_amount: null }, { id: 5, transaction_amount: 'abc' }, '{no es json']) {
    const { errores } = simular(() => typeof cuerpo === 'string' ? new Response(cuerpo, { status: 200 }) : json(cuerpo));
    try {
      assert.equal(await leerPago(env, '5'), null);
      assert.equal(errores.length, 1);
      assert.doesNotMatch(errores[0], /token-de-prueba|abc|no es json/);
    } finally { restaurar(); }
  }
  simular(() => { throw new Error('timeout'); });
  try {
    assert.equal(await leerPago(env, '5'), null);
    assert.equal(await leerPago({} as Env, '5'), null);
  } finally { restaurar(); }
});

test('leerPago: el id del pago se codifica en la URL', async () => {
  const { llamadas } = simular(() => json({}, 404));
  try {
    await leerPago(env, '1/../x?y');
    assert.equal(llamadas[0].url, 'https://api.mercadopago.com/v1/payments/1%2F..%2Fx%3Fy');
  } finally { restaurar(); }
});

test('reembolsar: amount en pesos y llave de idempotencia; 400 → false', async () => {
  const { llamadas, errores } = simular((l) => l.cuerpo.amount > 200 ? json({ message: 'sin saldo' }, 400) : json({ id: 1, status: 'approved' }));
  try {
    assert.equal(await reembolsar(env, '777', 12050, 'llave-1'), true);
    assert.equal(llamadas[0].url, 'https://api.mercadopago.com/v1/payments/777/refunds');
    assert.equal(llamadas[0].metodo, 'POST');
    assert.deepEqual(llamadas[0].cuerpo, { amount: 120.5 });
    assert.equal(llamadas[0].cabeceras['x-idempotency-key'], 'llave-1');
    assert.equal(llamadas[0].cabeceras.authorization, 'Bearer token-de-prueba');
    assert.ok(llamadas[0].senal);
    assert.equal(await reembolsar(env, '777', 45050, 'llave-2'), false);
    assert.equal(errores.length, 1);
    assert.match(errores[0], /400/);
    assert.doesNotMatch(errores[0], /sin saldo|token-de-prueba/);
  } finally { restaurar(); }
  simular(() => { throw new Error('timeout'); });
  try {
    assert.equal(await reembolsar(env, '777', 100, 'llave-3'), false);
    assert.equal(await reembolsar({} as Env, '777', 100, 'llave-3'), false);
  } finally { restaurar(); }
});

test('pagosAprobados: busca por external_reference y devuelve solo los ids aprobados (solo dígitos); sin leer → null', async () => {
  const { llamadas, errores } = simular((l) => l.url.includes('external_reference=p1')
    ? json({ results: [{ id: 777, status: 'approved' }, { id: 778, status: 'rejected' }, { id: '12a', status: 'approved' }, { status: 'approved' }, { id: 779, status: 'approved' }] })
    : l.url.includes('external_reference=caido') ? json({ message: 'error cliente@ejemplo.mx' }, 500)
    : l.url.includes('external_reference=raro') ? json({ resultados: [] })
    : json({ results: [] }));
  try {
    assert.deepEqual(await pagosAprobados(env, 'p1'), ['777', '779']);
    assert.equal(llamadas[0].url, 'https://api.mercadopago.com/v1/payments/search?external_reference=p1');
    assert.equal(llamadas[0].metodo, 'GET');
    assert.equal(llamadas[0].cabeceras.authorization, 'Bearer token-de-prueba');
    assert.ok(llamadas[0].senal, 'lleva AbortSignal.timeout');
    assert.deepEqual(await pagosAprobados(env, 'nada'), []);
    // 500, cuerpo sin `results` o red caída: no se pudo leer. El log, sin cuerpo ni token.
    assert.equal(await pagosAprobados(env, 'caido'), null);
    assert.equal(await pagosAprobados(env, 'raro'), null);
    assert.ok(errores.length >= 2);
    for (const e of errores) assert.doesNotMatch(e, /token-de-prueba|cliente@ejemplo/);
    // La referencia va codificada en la query.
    await pagosAprobados(env, 'a&b=c');
    assert.equal(llamadas.at(-1)!.url, 'https://api.mercadopago.com/v1/payments/search?external_reference=a%26b%3Dc');
  } finally { restaurar(); }
  simular(() => { throw new Error('timeout'); });
  try {
    assert.equal(await pagosAprobados(env, 'p1'), null);
    assert.equal(await pagosAprobados({} as Env, 'p1'), null);
  } finally { restaurar(); }
});

test('un pago rechazado deja en el log su motivo, y nada del cliente; uno aprobado no deja nada', async (t) => {
  const avisos: string[] = [];
  t.mock.method(console, 'warn', (x: unknown) => { avisos.push(String(x)); });
  const rechazado = { id: 778, status: 'rejected', status_detail: 'cc_rejected_other_reason', payment_method_id: 'master', live_mode: false,
    transaction_amount: 150, payer: { email: 'cliente@ejemplo.mx' }, card: { last_four_digits: '0366' } };
  simular((l) => l.url.includes('search') ? json({ results: [rechazado, null, { id: 779, status: 'approved', status_detail: 'accredited' }] })
    : json({ ...rechazado, status_detail: 'Rechazado para cliente@ejemplo.mx' }));
  try {
    assert.deepEqual(await pagosAprobados(env, 'p1'), ['779']);
    assert.equal(avisos.length, 1);
    assert.deepEqual(JSON.parse(avisos[0]), { mensaje: 'Mercado Pago: pago no aprobado', estado: 'rejected', motivo: 'cc_rejected_other_reason', medio: 'master', real: false });
    await leerPago(env, '778');
    assert.equal(JSON.parse(avisos[1]).motivo, '', 'un texto libre no llega al log');
    for (const a of avisos) assert.doesNotMatch(a, /cliente@|0366|778|150|token-de-prueba/);
  } finally { restaurar(); }
});

/** La firma que calcularía Mercado Pago, con el mismo manifiesto de su documentación. */
async function firmar(secreto: string, dataId: string, requestId: string, ts: string): Promise<string> {
  const llave = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', llave, new TextEncoder().encode(`id:${dataId};request-id:${requestId};ts:${ts};`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const pedido = (cabeceras: Record<string, string>) => new Request('https://x/api/mp/notificaciones/s?data.id=777', { method: 'POST', headers: cabeceras });

test('causaFirma: null con la firma calculada con el secreto; si no, dice qué parte falló', async () => {
  const ts = '1704908010';
  const v1 = await firmar('secreto-de-prueba', '777', 'req-1', ts);
  const bien = { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': 'req-1' };
  assert.equal(await causaFirma(env, pedido(bien), '777'), null);
  // Otro data.id, otro request-id, otro ts, otro secreto, hash alterado o truncado.
  assert.equal(await causaFirma(env, pedido(bien), '778'), 'no_coincide');
  assert.equal(await causaFirma(env, pedido({ ...bien, 'x-request-id': 'req-2' }), '777'), 'no_coincide');
  assert.equal(await causaFirma(env, pedido({ ...bien, 'x-signature': `ts=1704908011,v1=${v1}` }), '777'), 'no_coincide');
  assert.equal(await causaFirma({ ...env, MP_FIRMA_SECRETA: 'otro' } as Env, pedido(bien), '777'), 'no_coincide');
  assert.equal(await causaFirma(env, pedido({ ...bien, 'x-signature': `ts=${ts},v1=${'0'.repeat(64)}` }), '777'), 'no_coincide');
  assert.equal(await causaFirma(env, pedido({ ...bien, 'x-signature': `ts=${ts},v1=${v1.slice(0, 62)}` }), '777'), 'no_coincide');
  // Sin secreto o mal formada: tampoco pasa.
  assert.equal(await causaFirma({ ...env, MP_FIRMA_SECRETA: undefined } as Env, pedido(bien), '777'), 'no_coincide');
  assert.equal(await causaFirma(env, pedido({ 'x-signature': 'basura', 'x-request-id': 'req-1' }), '777'), 'no_coincide');
  assert.equal(await causaFirma(env, pedido({ 'x-signature': `v1=${v1}`, 'x-request-id': 'req-1' }), '777'), 'no_coincide');
  // Lo que falta, por su nombre. Sin ninguna de las dos cabeceras manda la firma.
  assert.equal(await causaFirma(env, pedido({ 'x-request-id': 'req-1' }), '777'), 'falta_x_signature');
  assert.equal(await causaFirma(env, pedido({}), '777'), 'falta_x_signature');
  assert.equal(await causaFirma(env, pedido({ 'x-signature': bien['x-signature'] }), '777'), 'falta_x_request_id');
  assert.equal(await causaFirma(env, pedido(bien), ''), 'falta_id');
  // Un aviso sin id pero bien firmado pasa la firma, igual que antes (#1118): la ruta lo acusa sin hacer nada.
  assert.equal(await causaFirma(env, pedido({ ...bien, 'x-signature': `ts=${ts},v1=${await firmar('secreto-de-prueba', '', 'req-1', ts)}` }), ''), null);
});
