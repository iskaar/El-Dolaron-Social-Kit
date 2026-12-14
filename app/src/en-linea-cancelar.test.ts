// node --test src/en-linea-cancelar.test.ts
// Quien no termina de pagar (#1130, parte de #1118): el tope por cliente ya no cuenta pedidos vencidos y el cliente cancela el suyo con la
// clave de su ticket (POST /api/en-linea/ticket/<clave>/cancelar). SQLite real con todas las migraciones; Mercado Pago es un fetch de mentira.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import worker from './worker.ts';
import { procesarPago, ejecutarReembolsos } from './en-linea.ts';
import { cancelarEnLinea } from './pedidos.ts';

const ID = 'e5555555-5555-4555-8555-555555555555';
const ID2 = 'e6666666-6666-4666-8666-666666666666';
const SECRETOS = { MP_ACCESS_TOKEN: 'token-de-prueba', MP_FIRMA_SECRETA: 'secreto-de-prueba', MP_RUTA_NOTIFICACIONES: 'ruta-de-prueba' };
const ANA = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };

const fetchReal = globalThis.fetch;
const errorReal = console.error;
afterEach(() => { globalThis.fetch = fetchReal; console.error = errorReal; });

let pagosMP: Record<string, Record<string, unknown>> = {};
let llamadas: string[] = [];
let reembolsosMP: { pago: string; importe: number }[] = [];
let correos: { to: string; subject: string; text: string }[] = [];
let correosGerencia: { to: string; subject: string; text: string }[] = [];
/** true: Mercado Pago responde 500 a la búsqueda de pagos del pedido. */
let buscarCaido = false;
/** Se corre dentro de la búsqueda de pagos, antes de contestarla: lo que pasa «entre la lectura y el batch». */
let alBuscar: (() => void) | null = null;
let db: ReturnType<typeof tienda>['db'];

type T = ReturnType<typeof montar>;
/** Tienda con host público y los tres secretos; ED-000001 ($250, 50 piezas) y ED-000002 ($100, 5) a la venta en línea. */
function montar() {
  const t = tienda();
  db = t.db;
  db.prepare("update productos set estado_analisis = 'listo', foto_key = 'fotos/x.jpg' where id = ?").run(PRODUCTO);
  db.prepare(`insert into productos (id, codigo, nombre, precio, stock, estado_analisis, foto_key, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000002', 'Lámpara', 10000, 5, 'listo', 'fotos/x.jpg', 'S40', '', '')`).run('b2222222-2222-4222-8222-222222222222');
  Object.assign(t.env, { HOST_PORTAL: 'dolarones.prueba', ...SECRETOS,
    CORREO: { send: async (m: { to: string; subject: string; text: string }) => { (m.to === DUENO ? correosGerencia : correos).push(m); } } });
  pagosMP = {}; llamadas = []; reembolsosMP = []; correos = []; correosGerencia = []; buscarCaido = false; alBuscar = null;
  globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
    const u = String(url);
    llamadas.push(u);
    const reembolso = /\/v1\/payments\/([^/]+)\/refunds$/.exec(u);
    if (reembolso) { reembolsosMP.push({ pago: reembolso[1], importe: JSON.parse(String(init.body)).amount }); return Response.json({ id: 1 }, { status: 201 }); }
    const busqueda = /\/v1\/payments\/search\?external_reference=([^&]+)$/.exec(u);
    if (busqueda) {
      alBuscar?.();
      return buscarCaido ? new Response('{}', { status: 500 }) : Response.json({ results: Object.values(pagosMP)
        .filter((p) => p.external_reference === decodeURIComponent(busqueda[1])).map((p) => ({ id: p.id, status: p.status })) });
    }
    const pago = /\/v1\/payments\/([^/]+)$/.exec(u);
    if (pago) return pagosMP[pago[1]] ? Response.json(pagosMP[pago[1]]) : new Response('{}', { status: 404 });
    if (u.endsWith('/checkout/preferences')) return Response.json({ id: 'pref-1', init_point: 'https://mp/pagar' }, { status: 201 });
    return new Response('{}', { status: 201 });
  }) as typeof fetch;
  return t;
}

const publico = (t: T, ruta: string, init?: RequestInit) => worker.fetch!(new Request(`https://dolarones.prueba${ruta}`, init) as never, t.env, t.ctx as never);
const comprar = async (t: T, cuerpo: Record<string, unknown> = ANA) => {
  const r = await publico(t, '/api/en-linea/comprar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) });
  return { status: r.status, cuerpo: (await r.json()) as Record<string, any> };
};
const cancelar = async (t: T, clave: string, metodo = 'POST') => {
  const r = await publico(t, `/api/en-linea/ticket/${clave}/cancelar`, { method: metodo });
  const texto = await r.text();
  return { status: r.status, headers: r.headers, texto, cuerpo: JSON.parse(texto) as Record<string, any> };
};
const pagoDe = (id = ID) => db.prepare('select * from pagos_en_linea where pedido_id = ?').get(id) as Record<string, any>;
const pedidoDe = (id = ID) => db.prepare('select estado, saldo, vence_en from pedidos where id = ?').get(id) as Record<string, any>;
const stock = () => (db.prepare('select stock from productos where id = ?').get(PRODUCTO) as { stock: number }).stock;
const reembolsos = () => db.prepare('select id, pago_id, importe, motivo, estado from reembolsos_en_linea order by id').all().map((f) => ({ ...f }));
const busquedas = () => llamadas.filter((u) => u.includes('/v1/payments/search?'));
/** Un pago aprobado en Mercado Pago por lo que esperaba el pedido (o por `monto` pesos). */
const aprobar = (pagoId: string, id = ID, monto?: number) => {
  pagosMP[pagoId] = { id: Number(pagoId), status: 'approved', external_reference: id, transaction_amount: monto ?? pagoDe(id).esperado / 100, currency_id: 'MXN' };
};

/* ---------- el tope por cliente ---------- */

test('tope: un pedido sin pagar cuyo plazo ya venció no cuenta, aunque el cron no haya corrido', async () => {
  const t = montar();
  const compra = (n: number) => comprar(t, { ...ANA, id: crypto.randomUUID(), correo: `a${n}@ejemplo.mx` });
  assert.equal((await compra(1)).status, 201);
  assert.equal((await compra(2)).status, 201);
  assert.equal((await compra(3)).status, 409);
  // Se vence el primero (sin cron, como en sandbox): ya hay lugar para uno más. El segundo sigue contando.
  db.prepare(`update pedidos set vence_en = '2020-01-01T00:00:00.000Z' where id = (select pedido_id from pagos_en_linea where correo = 'a1@ejemplo.mx')`).run();
  assert.equal((await compra(4)).status, 201);
  assert.equal((await compra(5)).status, 409);
});

test('tope en la tienda: los 20 pedidos sin pagar de todos no cuentan si ya vencieron', async () => {
  const t = montar();
  for (let i = 0; i < 20; i++) db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en)
    values (?, ?, 'X', ?, 'tienda', 'en-linea', 'apartado', '2020-01-01T00:00:00.000Z', 0, 0, 'transferencia', 'z', '', '')`).run(crypto.randomUUID(), 100 + i, `44400000${String(i).padStart(2, '0')}`);
  const r = await comprar(t);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
});

test('el 409 por cliente dice a qué hora (de la tienda) se libera el primer pedido y marca el tope; la hora sale del plazo más cercano', async () => {
  const t = montar();
  assert.equal((await comprar(t, { ...ANA, id: ID, correo: 'a1@ejemplo.mx' })).status, 201);
  assert.equal((await comprar(t, { ...ANA, id: ID2, correo: 'a2@ejemplo.mx' })).status, 201);
  // 20:15 UTC = 2:15 p. m. de la tienda (UTC-6); el otro, 3:00 p. m. Cuenta el más cercano, no el primero que se hizo.
  db.prepare(`update pedidos set vence_en = '2099-01-01T21:00:00.000Z' where id = ?`).run(ID);
  db.prepare(`update pedidos set vence_en = '2099-01-01T20:15:00.000Z' where id = ?`).run(ID2);
  const tercera = await comprar(t, { ...ANA, id: crypto.randomUUID(), correo: 'a3@ejemplo.mx' });
  assert.equal(tercera.status, 409);
  assert.equal(tercera.cuerpo.error, 'Ya tienes 2 pedidos esperando pago. Págalos, cancela alguno o intenta otra vez a las 2:15 p. m., cuando se libere el primero.');
  assert.equal(tercera.cuerpo.tope, 'cliente');
  // El tope de la tienda no lleva esa marca (no es del cliente).
  assert.equal(stock(), 48);
});

/* ---------- cancelar ---------- */

test('cancelar: el pedido queda cancelado, las piezas vuelven al instante, no hay reembolso y se preguntó a Mercado Pago', async () => {
  const t = montar();
  const { cuerpo: compra } = await comprar(t);
  const clave = pagoDe().clave as string;
  assert.equal(compra.ticket, `/pedido/${clave}`);
  assert.equal(stock(), 49);
  const r = await cancelar(t, clave);
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual([r.cuerpo.estado, r.cuerpo.cobrado, r.cuerpo.reembolsado], ['cancelado', false, 0]);
  for (const llave of ['url_pago', 'clave', 'clave_corta', 'qr', 'telefono', 'correo', 'direccion']) assert.equal(llave in r.cuerpo, false, llave);
  assert.deepEqual([pedidoDe().estado, pedidoDe().saldo, stock()], ['cancelado', 0, 50]);
  assert.deepEqual(busquedas(), [`https://api.mercadopago.com/v1/payments/search?external_reference=${ID}`]);
  assert.deepEqual([reembolsos(), reembolsosMP, correos, pagoDe().estado], [[], [], [], 'creado']);
  // Con las piezas libres, otra compra ya puede llevárselas.
  assert.equal((await comprar(t, { ...ANA, id: ID2, correo: 'otra@ejemplo.mx', telefono: '4445556666' })).status, 201);
  assert.equal(stock(), 49);
});

test('cancelar con envío o con dos piezas devuelve todas las piezas', async () => {
  const t = montar();
  assert.equal((await comprar(t, { ...ANA, codigos: ['ED-000001', 'ED-000002'], entrega: 'envio', direccion: 'Calle Hidalgo 129, Centro, Soledad, SLP, 78430' })).status, 201);
  assert.equal(stock(), 49);
  assert.equal((await cancelar(t, pagoDe().clave)).status, 200);
  const dos = db.prepare("select stock from productos where codigo = 'ED-000002'").get() as { stock: number };
  assert.deepEqual([stock(), dos.stock, pedidoDe().estado], [50, 5, 'cancelado']);
});

test('cancelar un pedido ya pagado (por_confirmar): 409 con su ticket y nada cambia', async () => {
  const t = montar();
  await comprar(t);
  aprobar('1001');
  assert.equal(await procesarPago(t.env, t.ctx as never, '1001'), 'por_confirmar');
  llamadas.length = 0;
  const r = await cancelar(t, pagoDe().clave);
  assert.equal(r.status, 409);
  assert.equal(r.cuerpo.estado, 'confirmando');
  assert.match(r.cuerpo.error, /ya se registró/);
  assert.deepEqual([pedidoDe().estado, pagoDe().estado, stock(), reembolsos()], ['apartado', 'por_confirmar', 49, []]);
  assert.deepEqual(busquedas(), [], 'ya está pagado: ni se pregunta a Mercado Pago');
});

test('cancelar con el pago aprobado en Mercado Pago que aún no se notificaba: se procesa, no se cancela y se responde el ticket ya pagado', async () => {
  const t = montar();
  await comprar(t);
  aprobar('1001');   // ni la notificación ni el regreso del cliente lo registraron
  assert.equal(pagoDe().estado, 'creado');
  const r = await cancelar(t, pagoDe().clave);
  await t.esperar();
  assert.equal(r.status, 409);
  assert.equal(r.cuerpo.estado, 'confirmando');
  assert.match(r.cuerpo.error, /ya se registró/);
  assert.deepEqual([pedidoDe().estado, pagoDe().estado, pagoDe().pago_id, stock()], ['apartado', 'por_confirmar', '1001', 49]);
  assert.deepEqual(reembolsos(), []);
});

test('cancelar con un pago aprobado que no cuadra con el pedido: no se cancela y gerencia sigue avisada', async () => {
  const t = montar();
  await comprar(t);
  aprobar('1001', ID, 99);   // monto distinto al esperado: procesarPago no lo aplica y avisa a gerencia
  const r = await cancelar(t, pagoDe().clave);
  await t.esperar();
  assert.equal(r.status, 409);
  assert.equal(r.cuerpo.estado, 'por_pagar');
  assert.match(r.cuerpo.error, /pago/);
  assert.deepEqual([pedidoDe().estado, pagoDe().estado, stock()], ['apartado', 'creado', 49]);
  assert.equal(correosGerencia.length, 1);
});

test('cancelar con Mercado Pago sin respuesta: 503 con texto claro y no se cancela', async () => {
  const t = montar();
  await comprar(t);
  buscarCaido = true;
  const r = await cancelar(t, pagoDe().clave);
  assert.equal(r.status, 503);
  assert.match(r.cuerpo.error, /No pudimos confirmar si ya pagaste/);
  assert.deepEqual([pedidoDe().estado, stock()], ['apartado', 49]);
  // Cuando Mercado Pago vuelve, el mismo toque cancela.
  buscarCaido = false;
  assert.equal((await cancelar(t, pagoDe().clave)).status, 200);
  assert.deepEqual([pedidoDe().estado, stock()], ['cancelado', 50]);
});

test('doble cancelación: la segunda responde 409 con el ticket cancelado y la existencia se devuelve una sola vez', async () => {
  const t = montar();
  await comprar(t);
  const clave = pagoDe().clave as string;
  assert.equal((await cancelar(t, clave)).status, 200);
  const segunda = await cancelar(t, clave);
  assert.equal(segunda.status, 409);
  assert.equal(segunda.cuerpo.estado, 'cancelado');
  assert.equal(stock(), 50);
  // Dos a la vez: una cancela, la otra responde 409; la existencia sube una vez.
  const t2 = montar();
  await comprar(t2);
  const dos = await Promise.all([cancelar(t2, pagoDe().clave), cancelar(t2, pagoDe().clave)]);
  assert.deepEqual(dos.map((r) => r.status).sort(), [200, 409]);
  assert.equal(stock(), 50);
});

test('la carrera: el pago entra entre la lectura de Mercado Pago y el batch → no se cancela y se responde el ticket pagado', async () => {
  const t = montar();
  await comprar(t);
  // Mercado Pago aún no dice nada de pago; justo después, la notificación deja el pago por_confirmar.
  alBuscar = () => { db.prepare("update pagos_en_linea set estado = 'por_confirmar', pago_id = '1001', pagado = esperado where pedido_id = ?").run(ID); };
  const r = await cancelar(t, pagoDe().clave);
  assert.equal(r.status, 409);
  assert.equal(r.cuerpo.estado, 'confirmando');
  assert.deepEqual([pedidoDe().estado, stock()], ['apartado', 49]);
  assert.equal(db.prepare('select count(*) as n from reembolsos_en_linea').get()!.n, 0);
});

test('un pago que llega después de cancelar cae en el reembolso tardío (R10): se devuelve completo y las piezas no se vuelven a apartar', async () => {
  const t = montar();
  await comprar(t);
  assert.equal((await cancelar(t, pagoDe().clave)).status, 200);
  aprobar('1001');   // pagó en Mercado Pago antes de que cancelara la pantalla, o desde la pestaña vieja
  assert.equal(await procesarPago(t.env, t.ctx as never, '1001'), 'reembolsado');
  await t.esperar();
  await ejecutarReembolsos(t.env);
  assert.deepEqual(reembolsos(), [{ id: 'tardio:1001', pago_id: '1001', importe: 25000, motivo: 'tardio', estado: 'hecho' }]);
  assert.deepEqual([pagoDe().estado, pagoDe().reembolsado, pedidoDe().estado, stock()], ['reembolsado', 25000, 'cancelado', 50]);
  assert.equal(correos.length, 1);
  assert.match(correos[0].text, /Vamos a reembolsarte \$250\.00/);
});

test('clave equivocada o mal formada → el mismo 404; método equivocado → 405; sin secretos de Mercado Pago → 404; nada cambia', async () => {
  const t = montar();
  await comprar(t);
  const clave = pagoDe().clave as string;
  const malas = [clave.slice(0, -1) + (clave.endsWith('A') ? 'B' : 'A'), clave.slice(0, 42), `${clave}x`, 'nada', '%41'.repeat(43)];
  const respuestas = await Promise.all(malas.map((m) => cancelar(t, m)));
  for (const r of respuestas) assert.deepEqual([r.status, r.texto], [404, respuestas[0].texto]);
  // Es el mismo 404 que da el ticket (GET) con una clave mala.
  const ticket = await publico(t, `/api/en-linea/ticket/${malas[0]}`);
  assert.deepEqual([ticket.status, await ticket.text()], [404, respuestas[0].texto]);
  assert.equal((await cancelar(t, clave, 'GET')).status, 405);
  assert.equal((await cancelar(t, clave, 'PUT')).status, 405);
  assert.equal((await publico(t, `/api/en-linea/ticket/${clave}`, { method: 'POST' })).status, 405);
  assert.deepEqual(busquedas(), [], 'una clave mala o un método equivocado no preguntan nada a Mercado Pago');
  assert.deepEqual([pedidoDe().estado, stock()], ['apartado', 49]);
  // Sin los secretos la ruta no existe.
  delete (t.env as any).MP_ACCESS_TOKEN;
  assert.equal((await cancelar(t, clave)).status, 404);
  assert.deepEqual([pedidoDe().estado, stock()], ['apartado', 49]);
});

test('la respuesta de cancelar no lleva teléfono, correo ni dirección, y una falla inesperada no pone la clave en el log', async () => {
  const t = montar();
  await comprar(t, { ...ANA, entrega: 'envio', direccion: 'Calle Hidalgo 129, Centro, Soledad, SLP, 78430' });
  const clave = pagoDe().clave as string;
  const r = await cancelar(t, clave);
  assert.equal(r.status, 200);
  for (const dato of ['4441112222', 'ana@ejemplo.mx', 'Hidalgo', clave]) assert.equal(r.texto.includes(dato), false, dato);
  // Una falla de D1 al cancelar: 503 sin detalle; el log lleva solo el tipo de error.
  const t2 = montar();
  await comprar(t2);
  const clave2 = pagoDe().clave as string;
  const lineas: string[] = [];
  console.error = (...a: unknown[]) => { lineas.push(a.map(String).join(' ')); };
  (t2.env as any).DB = { prepare: () => { throw new Error('D1 caído'); }, batch: () => { throw new Error('D1 caído'); } };
  const falla = await cancelar(t2, clave2);
  assert.equal(falla.status, 503);
  assert.equal(lineas.some((l) => l.includes(clave2)), false);
  // El filtro del log de la petición también cubre el sufijo /cancelar.
  const lineas2: string[] = [];
  console.error = (...a: unknown[]) => { lineas2.push(a.map(String).join(' ')); };
  (t2.env as any).LIMITE_PORTAL = { limit: async () => { throw new Error('tope caído'); } };
  assert.equal((await cancelar(t2, clave2)).status, 500);
  const rutas = lineas2.map((l) => JSON.parse(l)).filter((l) => l.mensaje === 'fallo en la peticion').map((l) => l.pathname);
  assert.deepEqual(rutas, ['/api/en-linea/ticket/<clave>']);
  assert.equal(lineas2.some((l) => l.includes(clave2)), false);
});

test('cancelarEnLinea (Mercado Pago no abrió el pago) sigue exigiendo url_pago vacía; la cancelación del cliente no', async () => {
  const t = montar();
  await comprar(t);   // trae url_pago
  assert.equal(await cancelarEnLinea(t.env, t.ctx as never, ID), false);
  assert.deepEqual([pedidoDe().estado, stock()], ['apartado', 49]);
  assert.equal(await cancelarEnLinea(t.env, t.ctx as never, ID, true), true);
  assert.deepEqual([pedidoDe().estado, stock()], ['cancelado', 50]);
});
