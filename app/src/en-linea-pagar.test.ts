// node --test src/en-linea-pagar.test.ts
// Pagar con tarjeta dentro de eldolaron.com (#1318): POST /api/en-linea/ticket/<clave>/pagar contra SQLite real con todas las migraciones.
// Mercado Pago es un fetch de mentira que además anota cada petición: ninguna prueba toca la red.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO } from './prueba-d1.ts';
import worker from './worker.ts';

const ID = 'f1818181-1818-4181-8181-181818181818';
const ANA = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };
const SITIO = 'https://eldolaron.com';
const LLAVE = 'TEST-llave-publica-1318';
const TARJETA = { token: 'tok_primero_1234', medio: 'visa', emisor: '25', dispositivo: 'armor.abc-123:x' };

const fetchReal = globalThis.fetch;
const errorReal = console.error;
const avisoReal = console.warn;
afterEach(() => { globalThis.fetch = fetchReal; console.error = errorReal; console.warn = avisoReal; });

type Pago = Record<string, any>;
interface Peticion { metodo: string; ruta: string; cabeceras: Record<string, string>; cuerpo: any }
/** Los pagos que «tiene» Mercado Pago, cada petición que recibió y lo que se escribió en el log. */
let pagos: Record<string, Pago> = {};
let peticiones: Peticion[] = [];
let log: string[] = [];
/** Cómo sale el siguiente cobro: el pago que se crea (sobre uno aprobado), o la respuesta completa (error, sin red). */
let alCobrar: Pago | (() => Response) = {};
let porLlave: Record<string, string> = {};
let buscarCaido = false;
/** Lo que hace Mercado Pago al pedirle cerrar un pago: lo cancela, o responde 400 (con el pago como `quedaEn`, si se dice). */
let noCierra: { quedaEn?: string } | null = null;

let t: ReturnType<typeof tienda>;

function montar(env: Record<string, unknown> = {}) {
  t = tienda();
  t.db.prepare("update productos set estado_analisis = 'listo', foto_key = 'fotos/x.jpg' where id = ?").run(PRODUCTO);
  Object.assign(t.env, { HOST_PORTAL: 'dolarones.prueba', MP_ACCESS_TOKEN: 'token-de-prueba', MP_FIRMA_SECRETA: 'secreto-de-prueba',
    MP_RUTA_NOTIFICACIONES: 'ruta-de-prueba', COMPRA_EN_SITIO: 'si', MP_LLAVE_PUBLICA: LLAVE, CORREO: { send: async () => {} }, ...env });
  pagos = {}; peticiones = []; log = []; alCobrar = {}; porLlave = {}; buscarCaido = false; noCierra = null;
  console.error = console.warn = (...a: unknown[]) => { log.push(a.map(String).join(' ')); };
  globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
    const u = new URL(String(url));
    if (u.host !== 'api.mercadopago.com') return new Response('', { status: 201 });
    const p: Peticion = { metodo: init.method ?? 'GET', ruta: u.pathname, cabeceras: Object.fromEntries(new Headers(init.headers).entries()),
      cuerpo: init.body ? JSON.parse(String(init.body)) : null };
    peticiones.push(p);
    if (p.ruta === '/checkout/preferences') return Response.json({ id: 'pref-1', init_point: 'https://mp/pagar' }, { status: 201 });
    if (p.ruta === '/v1/payments/search') return buscarCaido ? new Response('{}', { status: 500 })
      : Response.json({ results: Object.values(pagos).filter((x) => x.external_reference === u.searchParams.get('external_reference')) });
    if (p.ruta === '/v1/payments') {
      if (typeof alCobrar === 'function') return alCobrar();
      // Idempotencia: la misma llave devuelve el mismo pago.
      const llave = p.cabeceras['x-idempotency-key'];
      if (!porLlave[llave]) {
        const id = String(1001 + Object.keys(porLlave).length);
        porLlave[llave] = id;
        poner(id, { transaction_amount: p.cuerpo.transaction_amount, external_reference: p.cuerpo.external_reference, metadata: p.cuerpo.metadata, ...alCobrar });
      }
      return Response.json(pagos[porLlave[llave]], { status: 201 });
    }
    const id = /^\/v1\/payments\/(\d+)(\/refunds)?$/.exec(p.ruta)!;
    if (id[2]) return Response.json({ id: 1 }, { status: 201 });
    const pago = pagos[id[1]];
    if (!pago) return new Response('{}', { status: 404 });
    if (p.metodo === 'PUT') {
      if (noCierra) { if (noCierra.quedaEn) pago.status = noCierra.quedaEn; return new Response('{}', { status: 400 }); }
      pago.status = 'cancelled';
    }
    return Response.json(pago);
  }) as typeof fetch;
}
const poner = (id: string, cambios: Pago = {}) => {
  pagos[id] = { id: Number(id), status: 'approved', external_reference: ID, transaction_amount: 250, currency_id: 'MXN', ...cambios };
};
const RETO = { status: 'pending', status_detail: 'pending_challenge', three_ds_info: { external_resource_url: 'https://banco/reto', creq: 'creq-abc' } };

const pedir = (ruta: string, method: string, cuerpo?: unknown, origen = SITIO) => worker.fetch!(new Request(`https://dolarones.prueba${ruta}`, {
  method, headers: { origin: origen, 'content-type': 'application/json' },
  body: cuerpo === undefined ? undefined : typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo) }) as never, t.env, t.ctx as never) as Promise<Response>;
const leer = async (r: Response) => ({ status: r.status, cuerpo: (await r.json()) as Record<string, any> });
const comprar = async () => {
  const r = await leer(await pedir('/api/en-linea/comprar', 'POST', ANA));
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  return r.cuerpo;
};
/** Monta, compra el pedido de Ana y devuelve la ruta de su ticket en la API. */
async function conPedido(env: Record<string, unknown> = {}) {
  montar(env);
  const { ticket } = await comprar();
  peticiones.length = 0;
  return `/api/en-linea/ticket/${String(ticket).slice('/pedido/'.length)}`;
}
const pagar = async (api: string, cuerpo: unknown = TARJETA) => { const r = await leer(await pedir(`${api}/pagar`, 'POST', cuerpo)); await t.esperar(); return r; };
const cobros = () => peticiones.filter((p) => p.metodo === 'POST' && p.ruta === '/v1/payments');
const cierres = () => peticiones.filter((p) => p.metodo === 'PUT').map((p) => p.ruta.split('/').at(-1));
const fila = () => t.db.prepare('select estado, pago_id, pagado from pagos_en_linea where pedido_id = ?').get(ID) as Record<string, any>;
const pedido = () => (t.db.prepare('select estado from pedidos where id = ?').get(ID) as { estado: string }).estado;

test('aprobado: cobra lo de D1 aunque el cuerpo traiga otro monto o correo, y queda por confirmar', async () => {
  montar();
  const compra = await comprar();
  assert.equal(compra.total, 25000);
  const api = `/api/en-linea/ticket/${compra.ticket.slice('/pedido/'.length)}`;
  peticiones.length = 0;
  const r = await pagar(api, { ...TARJETA, total: 1, transaction_amount: 1, correo: 'otro@ejemplo.mx', external_reference: 'x', installments: 12 });
  assert.deepEqual([r.status, r.cuerpo], [200, { resultado: 'aprobado' }]);
  const [c] = cobros();
  assert.match(c.cabeceras['x-idempotency-key'], /^[0-9a-f]{64}$/);
  assert.equal(c.cabeceras['x-meli-session-id'], TARJETA.dispositivo);
  assert.equal(c.cabeceras.authorization, 'Bearer token-de-prueba');
  assert.deepEqual(c.cuerpo, {
    transaction_amount: 250, token: TARJETA.token, installments: 1, payment_method_id: 'visa', issuer_id: '25',
    description: `Pedido P-${compra.folio} · El Dolarón`, external_reference: ID, payer: { email: 'ana@ejemplo.mx' },
    notification_url: 'https://dolarones.prueba/api/mp/notificaciones/ruta-de-prueba', capture: true, binary_mode: false,
    three_d_secure_mode: 'optional', metadata: { intento: c.cabeceras['x-idempotency-key'] },
  });
  assert.deepEqual({ ...fila() }, { estado: 'por_confirmar', pago_id: '1001', pagado: 25000 });
  // Ya pagado: otro toque contesta «aprobado» sin preguntar ni cobrar.
  peticiones.length = 0;
  assert.deepEqual((await pagar(api, { ...TARJETA, token: 'tok_otro_123456' })).cuerpo, { resultado: 'aprobado' });
  assert.deepEqual(peticiones, []);
});

test('sin emisor ni dispositivo válido no se mandan (no es error)', async () => {
  const api = await conPedido();
  assert.equal((await pagar(api, { token: TARJETA.token, medio: 'debvisa', emisor: '', dispositivo: 'mal dispositivo\n' })).cuerpo.resultado, 'aprobado');
  const [c] = cobros();
  assert.equal('issuer_id' in c.cuerpo, false);
  assert.equal('x-meli-session-id' in c.cabeceras, false);
});

test('rechazado y luego otro token aprobado en el mismo pedido', async () => {
  const api = await conPedido();
  alCobrar = { status: 'rejected', status_detail: 'cc_rejected_insufficient_amount' };
  assert.deepEqual((await pagar(api)).cuerpo, { resultado: 'rechazado', mensaje: 'La tarjeta no tiene saldo suficiente: prueba con otra.' });
  assert.equal(fila().estado, 'creado');
  alCobrar = { status: 'rejected', status_detail: 'algo_nuevo' };
  assert.equal((await pagar(api, { ...TARJETA, token: 'tok_segundo_123' })).cuerpo.mensaje, 'Revisa los datos o prueba con otra tarjeta.');
  alCobrar = {};
  assert.equal((await pagar(api, { ...TARJETA, token: 'tok_tercero_123' })).cuerpo.resultado, 'aprobado');
  assert.equal(new Set(cobros().map((c) => c.cabeceras['x-idempotency-key'])).size, 3);
  assert.equal(fila().pago_id, '1003');
});

test('el mismo token dos veces (repetición tras un 504): la misma llave, un solo pago, y no se le cierra su propio pago', async () => {
  const api = await conPedido();
  alCobrar = RETO;
  const primero = await pagar(api);
  const segundo = await pagar(api);
  assert.deepEqual(segundo.cuerpo, primero.cuerpo);
  assert.equal(segundo.cuerpo.resultado, 'reto');
  assert.equal(cobros()[0].cabeceras['x-idempotency-key'], cobros()[1].cabeceras['x-idempotency-key']);
  assert.deepEqual([Object.keys(pagos), cierres()], [['1001'], []]);
  // Y si el primero sí se había cobrado, la repetición ni llega al POST: se registra el que ya existe.
  pagos['1001'].status = 'approved';
  assert.equal((await pagar(api)).cuerpo.resultado, 'aprobado');
  assert.equal(cobros().length, 2);
  assert.equal(fila().pago_id, '1001');
});

test('in_process se cierra y sale rechazado; si no se puede cerrar, revision; si resultó aprobado, aprobado', async () => {
  for (const [caso, resultado, estado] of [
    [null, 'rechazado', 'creado'], [{}, 'revision', 'creado'], [{ quedaEn: 'approved' }, 'aprobado', 'por_confirmar']] as const) {
    const api = await conPedido();
    alCobrar = { status: 'in_process', status_detail: 'pending_review_manual' };
    noCierra = caso;
    const r = await pagar(api);
    assert.deepEqual([r.status, r.cuerpo.resultado, fila().estado], [200, resultado, estado], JSON.stringify(r.cuerpo));
    assert.deepEqual(cierres(), ['1001']);
    assert.deepEqual(peticiones.find((p) => p.metodo === 'PUT')!.cuerpo, { status: 'cancelled' });
    if (resultado === 'revision') assert.equal(r.cuerpo.pago, '1001');
  }
  // `pending` sin reto (o con el reto incompleto) es lo mismo: no se deja abierto.
  const api = await conPedido();
  alCobrar = { ...RETO, three_ds_info: { external_resource_url: 'javascript:alert(1)', creq: 'x' } };
  assert.equal((await pagar(api)).cuerpo.resultado, 'rechazado');
  assert.deepEqual(cierres(), ['1001']);
});

test('reto 3DS: url y creq; luego { pago } dice pendiente, aprobado o rechazado; un pago de otro pedido es 404', async () => {
  const api = await conPedido();
  alCobrar = RETO;
  assert.deepEqual((await pagar(api)).cuerpo, { resultado: 'reto', pago: '1001', reto: { url: 'https://banco/reto', creq: 'creq-abc' } });
  assert.deepEqual((await pagar(api, { pago: '1001' })).cuerpo, { resultado: 'pendiente', pago: '1001' });
  assert.deepEqual(cierres(), [], 'preguntar no cierra el reto');
  pagos['1001'].status = 'approved';
  assert.deepEqual((await pagar(api, { pago: '1001' })).cuerpo, { resultado: 'aprobado' });
  assert.equal(fila().estado, 'por_confirmar');

  const api2 = await conPedido();
  alCobrar = RETO;
  await pagar(api2);
  Object.assign(pagos['1001'], { status: 'rejected', status_detail: 'cc_rejected_3ds_challenge' });
  assert.deepEqual((await pagar(api2, { pago: '1001' })).cuerpo,
    { resultado: 'rechazado', mensaje: 'Tu banco no confirmó la compra: intenta otra vez o prueba con otra tarjeta.' });
  poner('2002', { external_reference: 'otro-pedido' });
  assert.equal((await pagar(api2, { pago: '2002' })).status, 404);
  assert.equal((await pagar(api2, { pago: '9999' })).status, 404);
  globalThis.fetch = (async () => new Response('{}', { status: 500 })) as typeof fetch;
  const caido = await pagar(api2, { pago: '1001' });
  assert.deepEqual([caido.status, caido.cuerpo.motivo], [504, 'sin_respuesta']);
});

test('{ pago, cerrar } cierra el reto abandonado; si ya había pasado se registra, y si no se deja cerrar no se dice que no se cobró', async () => {
  for (const [caso, resultado, estado] of [
    [null, 'rechazado', 'creado'], [{}, 'revision', 'creado'], [{ quedaEn: 'approved' }, 'aprobado', 'por_confirmar']] as const) {
    const api = await conPedido();
    alCobrar = RETO;
    await pagar(api);
    noCierra = caso;
    const r = await pagar(api, { pago: '1001', cerrar: true });
    assert.deepEqual([r.status, r.cuerpo.resultado, fila().estado], [200, resultado, estado], JSON.stringify(r.cuerpo));
    assert.deepEqual(cierres(), ['1001']);
    if (resultado === 'rechazado') assert.match(r.cuerpo.mensaje, /Tu banco no confirmó/);
  }
  const api = await conPedido();
  poner('2002', { external_reference: 'otro-pedido', status: 'pending' });
  assert.equal((await pagar(api, { pago: '2002', cerrar: true })).status, 404);
  assert.deepEqual(cierres(), [], 'el pago de otro pedido no se toca');
});

test('un reto abierto de antes se cierra antes de cobrar con otro token; si no se puede, revision y no se cobra', async () => {
  const api = await conPedido();
  alCobrar = RETO;
  await pagar(api);
  noCierra = {};
  peticiones.length = 0;
  const otro = { ...TARJETA, token: 'tok_segundo_123' };
  assert.deepEqual((await pagar(api, otro)).cuerpo, { resultado: 'revision', pago: '1001' });
  assert.equal(cobros().length, 0);
  noCierra = null;
  alCobrar = {};
  peticiones.length = 0;
  assert.equal((await pagar(api, otro)).cuerpo.resultado, 'aprobado');
  assert.deepEqual(peticiones.filter((p) => p.metodo !== 'GET').map((p) => `${p.metodo} ${p.ruta}`), ['PUT /v1/payments/1001', 'POST /v1/payments']);
  // Y si al cerrarlo resulta que ya estaba aprobado, se registra ese y no se cobra otra vez.
  const api2 = await conPedido();
  alCobrar = RETO;
  await pagar(api2);
  noCierra = { quedaEn: 'approved' };
  peticiones.length = 0;
  assert.equal((await pagar(api2, otro)).cuerpo.resultado, 'aprobado');
  assert.equal(cobros().length, 0);
});

test('pedido vencido o cancelado: 409 sin cobrar; reembolsado: lo dice', async () => {
  for (const sql of ["update pedidos set vence_en = '2020-01-01T00:00:00.000Z'", "update pedidos set estado = 'cancelado'"]) {
    const api = await conPedido();
    t.db.prepare(`${sql} where id = ?`).run(ID);
    const r = await pagar(api);
    assert.deepEqual([r.status, r.cuerpo.motivo], [409, 'vencido']);
    assert.deepEqual(peticiones, []);
  }
  const api = await conPedido();
  t.db.prepare("update pagos_en_linea set estado = 'reembolsado' where pedido_id = ?").run(ID);
  assert.deepEqual((await pagar(api)).cuerpo, { resultado: 'reembolsado' });
  assert.deepEqual(peticiones, []);
});

test('un pago aprobado que no cuadra con el pedido: revision, y no se cobra otra vez', async () => {
  const api = await conPedido();
  poner('2002', { transaction_amount: 1 });
  assert.deepEqual((await pagar(api)).cuerpo, { resultado: 'revision', pago: '2002' });
  assert.equal(cobros().length, 0);
});

test('tope de 6 pagos por pedido', async () => {
  const api = await conPedido();
  alCobrar = { status: 'rejected' };
  for (let i = 0; i < 6; i++) assert.equal((await pagar(api, { ...TARJETA, token: `tok_numero_${i}00` })).cuerpo.resultado, 'rechazado');
  const r = await pagar(api, { ...TARJETA, token: 'tok_numero_7000' });
  assert.deepEqual([r.status, r.cuerpo.motivo, cobros().length], [409, 'tope', 6]);
});

test('fallas: búsqueda caída o 401 → seguro no se cobró; 500 o sin red → no se sabe; 400 → rechazado', async () => {
  let api = await conPedido();
  buscarCaido = true;
  let r = await pagar(api);
  assert.deepEqual([r.status, r.cuerpo.motivo, cobros().length], [502, 'sin_cobro', 0]);
  for (const [falla, status, motivo] of [
    [401, 502, 'sin_cobro'], [403, 502, 'sin_cobro'], [429, 502, 'sin_cobro'], [500, 504, 'sin_respuesta'], [409, 504, 'sin_respuesta'],
    [0, 504, 'sin_respuesta'], [400, 200, undefined]] as const) {
    api = await conPedido();
    alCobrar = () => {
      if (!falla) throw new Error(`sin red ${TARJETA.token}`);
      return Response.json({ message: `ana@ejemplo.mx ${TARJETA.token}`, cause: [{ code: 2006, description: 'ana@ejemplo.mx' }] }, { status: falla });
    };
    r = await pagar(api);
    assert.deepEqual([r.status, r.cuerpo.motivo], [status, motivo], `MP ${falla}`);
    if (falla === 400) assert.equal(r.cuerpo.resultado, 'rechazado');
    if (falla) assert.ok(log.some((l) => l === `Mercado Pago: crear pago respondió ${falla} 2006`), log.join('\n'));
    for (const l of log) for (const dato of [TARJETA.token, 'ana@ejemplo.mx', api.split('/').at(-1)!]) assert.equal(l.includes(dato), false, l);
  }
});

test('el log de un rechazo, de un cierre fallido y de una falla de D1 no lleva token, correo ni clave', async () => {
  const api = await conPedido();
  alCobrar = { status: 'rejected', status_detail: 'cc_rejected_other_reason', payer: { email: 'ana@ejemplo.mx' } };
  await pagar(api);
  alCobrar = { status: 'in_process' };
  noCierra = {};
  await pagar(api, { ...TARJETA, token: 'tok_segundo_123' });
  (t.env as any).DB = { prepare: () => { throw new Error('D1 caído'); } };
  assert.equal((await pagar(api)).status, 503);
  assert.ok(log.length >= 3, log.join('\n'));
  for (const l of log) for (const dato of ['tok_', 'ana@ejemplo.mx', api.split('/').at(-1)!]) assert.equal(l.includes(dato), false, l);
});

test('apagado: sin llave pública (o mal formada) o sin COMPRA_EN_SITIO, /pagar no existe y la config no la da', async () => {
  const config = async () => (await leer(await pedir('/api/portal/config', 'GET'))).cuerpo.tarjeta_en_sitio;
  for (const env of [{ MP_LLAVE_PUBLICA: '' }, { MP_LLAVE_PUBLICA: undefined }, { MP_LLAVE_PUBLICA: 'token secreto' }, { COMPRA_EN_SITIO: undefined },
    { COMPRA_EN_SITIO: 'no' }]) {
    const api = await conPedido(env);
    assert.equal(await config(), '', JSON.stringify(env));
    const r = await pagar(api);
    assert.deepEqual([r.status, r.cuerpo], [404, { error: 'Ruta no encontrada.' }]);
    assert.deepEqual(peticiones, []);
  }
  await conPedido();
  assert.equal(await config(), LLAVE);
});

test('clave mala → 404; otro método → 405; cuerpo inválido → 400; nada llega a Mercado Pago', async () => {
  const api = await conPedido();
  assert.equal((await pagar(`/api/en-linea/ticket/${'A'.repeat(43)}`)).status, 404);
  assert.equal((await pagar('/api/en-linea/ticket/corta')).status, 404);
  assert.equal((await pedir(`${api}/pagar`, 'GET')).status, 405);
  assert.equal((await pedir(`${api}/pagar`, 'PUT', TARJETA)).status, 405);
  for (const cuerpo of ['{no es json', '[]', 'null', {}, { ...TARJETA, token: 'corto' }, { ...TARJETA, token: 'con espacio 123' },
    { ...TARJETA, medio: 'VISA!' }, { ...TARJETA, emisor: '25a' }, { pago: '12a' }, { pago: '' }, { pago: '1'.repeat(21) }]) {
    const r = await pagar(api, cuerpo);
    assert.equal(r.status, 400, JSON.stringify(cuerpo));
    assert.equal(typeof r.cuerpo.error, 'string');
  }
  assert.deepEqual(peticiones, []);
});

test('CORS: /pagar se lee desde eldolaron.com y no desde otro origen', async () => {
  const api = await conPedido();
  const cors = (r: Response) => r.headers.get('access-control-allow-origin');
  const previa = await pedir(`${api}/pagar`, 'OPTIONS');
  assert.deepEqual([previa.status, cors(previa), previa.headers.get('access-control-allow-methods')], [204, SITIO, 'POST']);
  const r = await pedir(`${api}/pagar`, 'POST', TARJETA);
  assert.deepEqual([r.status, cors(r)], [200, SITIO]);
  for (const metodo of ['OPTIONS', 'POST'])
    assert.equal(cors(await pedir(`${api}/pagar`, metodo, metodo === 'POST' ? TARJETA : undefined, 'https://malo.ejemplo')), null);
});

test('cancelar cierra el reto abierto antes de soltar las piezas; si no se puede, 503 sin cancelar; si ya pasó, no cancela', async () => {
  const cancelar = async (api: string) => { const r = await leer(await pedir(`${api}/cancelar`, 'POST')); await t.esperar(); return r; };
  let api = await conPedido();
  alCobrar = RETO;
  await pagar(api);
  noCierra = {};
  const no = await cancelar(api);
  assert.deepEqual([no.status, pedido()], [503, 'apartado']);
  noCierra = null;
  peticiones.length = 0;
  const si = await cancelar(api);
  assert.deepEqual([si.status, si.cuerpo.estado, pedido(), pagos['1001'].status, cierres()], [200, 'cancelado', 'cancelado', 'cancelled', ['1001']]);

  api = await conPedido();
  alCobrar = RETO;
  await pagar(api);
  noCierra = { quedaEn: 'approved' };
  const pagado = await cancelar(api);
  assert.deepEqual([pagado.status, pagado.cuerpo.estado, pedido(), fila().estado], [409, 'confirmando', 'apartado', 'por_confirmar']);
});
