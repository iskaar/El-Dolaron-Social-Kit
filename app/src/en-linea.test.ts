// node --test src/en-linea.test.ts
// Pago con tarjeta en línea (#1118): tablas de la migración 099 y la compra del invitado contra SQLite real con todas las migraciones.
// Mercado Pago es un fetch de mentira: se reemplaza globalThis.fetch y se restaura al terminar cada prueba.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { apartarPortal, apartadosDeSocio, cancelarEnLinea, vencerPedidos, APARTADOS_PORTAL } from './pedidos.ts';
import { avisarSeparar, avisosDePedidos, marcarRenglon } from './avisos-pedidos.ts';
import { reportarPago } from './pagos-reportados.ts';
import { procesarPago, ejecutarReembolsos, listarReembolsos, resolverReembolso, textoCorreo, aplicarSiCompleto, aplicarPendientes, marcarFaltante, avisarNoRecogidos, buscarPagosPerdidos, CAJA_EN_LINEA } from './en-linea.ts';
import { vistaDe } from '../public/ticket-cliente.js';
import { TIENDAS } from './cuentas.ts';
import worker from './worker.ts';
import { readFileSync } from 'node:fs';
import { ESCENARIOS } from '../public/ayuda-contenido.js';

// Pedido mínimo, como en bultos-venta.test.ts: la FK de pagos_en_linea y reembolsos_en_linea necesita uno real.
const pedido = (db: ReturnType<typeof tienda>['db'], id: string, folio: number) =>
  db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en)
    values (?, ?, 'X', '4441234567', 'tienda', 'portal', 'apartado', 'z', 0, 0, 'transferencia', 'z', '', '')`).run(id, folio);

test('migración 099: las dos tablas existen y rechazan estados desconocidos', () => {
  const { db } = tienda();
  const tablas = db.prepare(`select name from sqlite_master where type = 'table' and name in ('pagos_en_linea', 'reembolsos_en_linea') order by name`)
    .all().map((r) => String(r.name));
  assert.deepEqual(tablas, ['pagos_en_linea', 'reembolsos_en_linea']);

  pedido(db, 'pa', 901);
  pedido(db, 'pb', 902);
  // Un renglón válido primero: así el fallo que se ve es el CHECK de estado y nada más.
  db.prepare(`insert into pagos_en_linea (pedido_id, clave, clave_corta, correo, esperado, estado, creado_en, actualizado_en)
    values ('pa', 'k1', '123456', 'a@b.mx', 100, 'creado', '', '')`).run();
  assert.throws(() => db.prepare(`insert into pagos_en_linea (pedido_id, clave, clave_corta, correo, esperado, estado, creado_en, actualizado_en)
    values ('pb', 'k2', '123457', 'a@b.mx', 100, 'inventado', '', '')`).run(), /CHECK constraint failed/);

  db.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
    values ('r1', 'pa', 'p1', 100, 'faltante', 'pendiente', 'a@b.mx', '', '')`).run();
  assert.throws(() => db.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
    values ('r2', 'pa', 'p2', 100, 'faltante', 'inventado', 'a@b.mx', '', '')`).run(), /CHECK constraint failed/);
});

/* ---------- comprar (POST /api/en-linea/comprar) ---------- */

const ID = 'c3333333-3333-4333-8333-333333333333';
const SECRETOS = { MP_ACCESS_TOKEN: 'token-de-prueba', MP_FIRMA_SECRETA: 'secreto-de-prueba', MP_RUTA_NOTIFICACIONES: 'ruta-de-prueba' };
const SOCIA = { nombre: 'Lucía Socia', telefono: '4441112222' };

const fetchReal = globalThis.fetch;
const errorReal = console.error;
afterEach(() => { globalThis.fetch = fetchReal; console.error = errorReal; });

/** Lo que se le pidió a Mercado Pago, ya en centavos; null si no se le pidió nada. */
let preferencia: { total: number; correo: string; vence: string; urlTicket: string; urlAviso: string; referencia: string } | null = null;
/** Cada URL que se pidió con fetch (Mercado Pago y push) y lo que se escribió en console.error. */
let llamadas: string[] = [];
let errores: string[] = [];
/** Los pagos que «tiene» Mercado Pago (GET /v1/payments/:id), lo que dijo cada push (descifrado) y cada correo al cliente. */
let pagosMP: Record<string, Record<string, unknown>> = {};
let pushes: { titulo: string; cuerpo: string; ruta?: string }[] = [];
let correos: { to: string; subject: string; text: string }[] = [];
let correosGerencia: { to: string; subject: string; text: string }[] = [];
/** true: Mercado Pago responde 500 al leer un pago (falla pasajera). */
let leerCaido = false;
/** true: Mercado Pago responde 500 a la búsqueda de pagos de un pedido. */
let buscarCaido = false;
/** Cada POST /v1/payments/:id/refunds (importe en pesos y llave de idempotencia) y qué pagos rechaza Mercado Pago al reembolsar. */
let reembolsosMP: { pago: string; importe: number; llave: string }[] = [];
let rechaza: (pagoId: string) => boolean = () => false;

/** Mercado Pago de mentira. `falla`: responde 500 a crear la preferencia. Lo que no es Mercado Pago (push) responde 201. */
function mpDeMentira(falla = false) {
  preferencia = null; llamadas = []; errores = []; pagosMP = {}; pushes = []; correos = []; leerCaido = false; buscarCaido = false; correosGerencia = [];
  reembolsosMP = []; rechaza = () => false;
  globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
    llamadas.push(String(url));
    if (!String(url).startsWith('https://api.mercadopago.com/')) {
      if (dispositivo) pushes.push(await leerPush(init.body as Uint8Array));
      return new Response('', { status: 201 });
    }
    const reembolso = /^https:\/\/api\.mercadopago\.com\/v1\/payments\/([^/]+)\/refunds$/.exec(String(url));
    if (reembolso) {
      reembolsosMP.push({ pago: reembolso[1], importe: JSON.parse(String(init.body)).amount, llave: (init.headers as Record<string, string>)['x-idempotency-key'] });
      return rechaza(reembolso[1]) ? new Response('{}', { status: 400 }) : Response.json({ id: 1 }, { status: 201 });
    }
    // La búsqueda del barrido (GET /v1/payments/search?external_reference=…): los pagos que «tiene» Mercado Pago para ese pedido.
    const busqueda = /^https:\/\/api\.mercadopago\.com\/v1\/payments\/search\?external_reference=([^&]+)$/.exec(String(url));
    if (busqueda) return buscarCaido ? new Response('{}', { status: 500 }) : Response.json({ results: Object.values(pagosMP)
      .filter((p) => p.external_reference === decodeURIComponent(busqueda[1])).map((p) => ({ id: p.id, status: p.status })) });
    const pago = /^https:\/\/api\.mercadopago\.com\/v1\/payments\/([^/]+)$/.exec(String(url));
    if (pago) return leerCaido ? new Response('{}', { status: 500 }) : pagosMP[pago[1]] ? Response.json(pagosMP[pago[1]]) : new Response('{}', { status: 404 });
    if (falla) return new Response('{}', { status: 500 });
    const c = JSON.parse(String(init.body));
    preferencia = { total: Math.round(c.items[0].unit_price * 100), correo: c.payer.email, vence: c.expiration_date_to,
      urlTicket: c.back_urls.success, urlAviso: c.notification_url, referencia: c.external_reference };
    return Response.json({ id: 'pref-1', init_point: 'https://mp/pagar' }, { status: 201 });
  }) as typeof fetch;
  console.error = (...a: unknown[]) => { errores.push(a.map(String).join(' ')); };
}

/** Tienda con host público y los tres secretos; PRODUCTO (ED-000001, $250, 50 piezas) queda a la venta en línea. */
function montar(secretos: Record<string, string> = SECRETOS) {
  const t = tienda();
  t.db.prepare("update productos set estado_analisis = 'listo', foto_key = 'fotos/x.jpg' where id = ?").run(PRODUCTO);
  Object.assign(t.env, { HOST_PORTAL: 'dolarones.prueba', ...secretos,
    // Al dueño van los avisos a gerencia; a cualquier otra dirección, los correos al cliente.
    CORREO: { send: async (m: { to: string; subject: string; text: string }) => { (m.to === DUENO ? correosGerencia : correos).push(m); } } });
  dispositivo = null;
  const comprarCon = async (cuerpo: Record<string, unknown>) => {
    const r = await worker.fetch!(new Request('https://dolarones.prueba/api/en-linea/comprar', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) }) as never, t.env, t.ctx as never);
    return { status: r.status, cuerpo: (await r.json()) as Record<string, any> };
  };
  return { ...t, comprarCon };
}
let db: ReturnType<typeof tienda>['db'];
let comprar: ReturnType<typeof montar>['comprarCon'];
const stock = () => (db.prepare('select stock from productos where id = ?').get(PRODUCTO) as { stock: number }).stock;
const contar = (sql: string, ...args: unknown[]) => (db.prepare(sql).get(...(args as never[])) as { n: number }).n;

test('comprar: crea el pedido en-linea, baja existencia, guarda el pago y devuelve la URL de Mercado Pago', async () => {
  ({ db, comprarCon: comprar } = montar());
  mpDeMentira();
  const r = await comprar({ id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx',
    precio: 1, total: 1, esperado: 1 });   // lo que el navegador diga del monto se ignora (R1)
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.url_pago, 'https://mp/pagar');
  assert.match(r.cuerpo.ticket, /^\/pedido\/[\w-]{43}$/);
  assert.deepEqual(Object.keys(r.cuerpo).sort(), ['folio', 'ticket', 'url_pago']);
  const p = db.prepare('select vendedora, estado, saldo, vence_en, folio, cliente, telefono from pedidos where id = ?').get(ID) as Record<string, any>;
  assert.equal(p.vendedora, 'en-linea');
  assert.deepEqual([p.estado, p.saldo, p.cliente, p.telefono, p.folio], ['apartado', 0, 'Ana', '4441112222', r.cuerpo.folio]);
  assert.ok(Date.parse(p.vence_en) - Date.now() <= 30 * 60_000);
  assert.ok(Date.parse(p.vence_en) - Date.now() > 29 * 60_000);
  assert.equal(stock(), 49);
  const g = db.prepare('select * from pagos_en_linea where pedido_id = ?').get(ID) as Record<string, any>;
  assert.equal(g.esperado, 25000);
  assert.deepEqual([g.estado, g.correo, g.direccion, g.preferencia_id, g.url_pago], ['creado', 'ana@ejemplo.mx', '', 'pref-1', 'https://mp/pagar']);
  assert.equal(r.cuerpo.ticket, `/pedido/${g.clave}`);
  assert.match(g.clave_corta, /^\d{6}$/);
  assert.equal(preferencia!.total, 25000);   // el monto sale de D1, no del cuerpo
  assert.deepEqual([preferencia!.referencia, preferencia!.correo, preferencia!.vence], [ID, 'ana@ejemplo.mx', p.vence_en]);
  assert.equal(preferencia!.urlTicket, `https://dolarones.prueba/pedido/${g.clave}`);
  assert.equal(preferencia!.urlAviso, 'https://dolarones.prueba/api/mp/notificaciones/ruta-de-prueba');
});

test('#1316 comprar desde eldolaron.com: Mercado Pago regresa al sitio, el aviso sigue en el portal y el sitio puede leer cada respuesta', async () => {
  const t = montar();
  db = t.db;
  mpDeMentira();
  const SITIO = 'https://eldolaron.com';
  const pedir = (ruta: string, method: string, origen: string, cuerpo?: unknown) => worker.fetch!(new Request(`https://dolarones.prueba${ruta}`, {
    method, headers: { origin: origen, 'content-type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined }) as never, t.env, t.ctx as never) as Promise<Response>;
  const cors = (r: Response) => r.headers.get('access-control-allow-origin');
  const ana = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };

  const previa = await pedir('/api/en-linea/comprar', 'OPTIONS', SITIO);
  assert.deepEqual([previa.status, cors(previa), previa.headers.get('access-control-allow-methods')], [204, SITIO, 'POST']);
  const r = await pedir('/api/en-linea/comprar', 'POST', SITIO, ana);
  assert.deepEqual([r.status, cors(r)], [201, SITIO]);
  const { ticket } = await r.json() as { ticket: string };
  assert.equal(preferencia!.urlTicket, `${SITIO}${ticket}`);
  assert.equal(preferencia!.urlAviso, 'https://dolarones.prueba/api/mp/notificaciones/ruta-de-prueba');
  const mal = await pedir('/api/en-linea/comprar', 'POST', SITIO, { ...ana, correo: 'x' });
  assert.deepEqual([mal.status, cors(mal)], [400, SITIO]);   // el error también se lee

  // El ticket y cancelar, con la clave en la ruta. Una clave mal formada, otro método u otro origen: sin CORS.
  const api = `/api/en-linea/ticket/${ticket.slice('/pedido/'.length)}`;
  const visto = await pedir(api, 'GET', SITIO);
  assert.deepEqual([visto.status, cors(visto)], [200, SITIO]);
  assert.equal((await pedir(`${api}/cancelar`, 'OPTIONS', SITIO)).headers.get('access-control-allow-methods'), 'POST');
  for (const [ruta, metodo, origen] of [[`${api}x`, 'GET', SITIO], [api, 'POST', SITIO], [`${api}/cancelar`, 'GET', SITIO], [api, 'GET', 'https://www.eldolaron.com'],
    ['/api/en-linea/comprar', 'OPTIONS', 'https://eldolaron.com.ejemplo.mx']])
    assert.equal(cors(await pedir(ruta, metodo, origen)), null, `${metodo} ${ruta} ${origen}`);
  const cancelado = await pedir(`${api}/cancelar`, 'POST', SITIO);
  assert.deepEqual([cancelado.status, cors(cancelado), stock()], [200, SITIO, 50]);

  // Otro origen no elige a dónde regresa el cliente: al host del portal.
  assert.equal((await pedir('/api/en-linea/comprar', 'POST', 'https://malo.ejemplo', { ...ana, id: 'e7777777-7777-4777-8777-777777777777' })).status, 201);
  assert.match(preferencia!.urlTicket, /^https:\/\/dolarones\.prueba\/pedido\/[\w-]{43}$/);
});

test('#1316 COMPRA_EN_SITIO: la config lo dice y los correos enlazan al ticket de eldolaron.com; apagado o sin Mercado Pago, todo queda en el portal', async () => {
  for (const [valor, base] of [['si', 'https://eldolaron.com'], [undefined, 'https://dolarones.prueba']] as const) {
    const t = montar();
    db = t.db;
    mpDeMentira();
    t.env.COMPRA_EN_SITIO = valor;
    const config = async () => {
      const r = await worker.fetch!(new Request('https://dolarones.prueba/api/portal/config') as never, t.env, t.ctx as never);
      return ((await r.json()) as { compra_en_sitio: boolean }).compra_en_sitio;
    };
    assert.equal(await config(), valor === 'si');
    assert.equal((await t.comprarCon({ id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' })).status, 201);
    pagosMP['1001'] = { id: 1001, status: 'approved', external_reference: ID, transaction_amount: 250, currency_id: 'MXN' };
    assert.equal(await procesarPago(t.env, t.ctx as never, '1001'), 'por_confirmar');
    await t.esperar();
    const { clave } = db.prepare('select clave from pagos_en_linea where pedido_id = ?').get(ID) as { clave: string };
    assert.ok(correos[0].text.includes(`${base}/pedido/${clave}`), correos[0].text);
    t.env.MP_ACCESS_TOKEN = undefined;
    assert.equal(await config(), false);
  }
});

test('comprar con envío: el envío lo calcula el servidor y la dirección se guarda', async () => {
  ({ db, comprarCon: comprar } = montar());
  mpDeMentira();
  const r = await comprar({ id: ID, codigos: ['ED-000001'], entrega: 'envio', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx',
    direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const g = db.prepare('select esperado, direccion from pagos_en_linea where pedido_id = ?').get(ID) as Record<string, any>;
  assert.deepEqual([g.esperado, g.direccion, preferencia!.total], [25000 + 9900, 'Calle Uno 123, Centro, San Luis Potosí, 78000', 34900]);
});

test('comprar dos veces con el mismo id: un pedido, misma url_pago, existencia 49', async () => {
  ({ db, comprarCon: comprar } = montar());
  mpDeMentira();
  const cuerpo = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };
  const [uno, dos] = [await comprar(cuerpo), await comprar(cuerpo)];
  assert.deepEqual([uno.status, dos.status], [201, 200]);
  assert.deepEqual(dos.cuerpo, uno.cuerpo);
  assert.equal(llamadas.filter((u) => u.startsWith('https://api.mercadopago.com/')).length, 1);
  assert.equal(contar('select count(*) as n from pedidos'), 1);
  assert.equal(stock(), 49);

  // El mismo id con otro teléfono no lee ni toma el pedido ajeno.
  const ajeno = await comprar({ ...cuerpo, telefono: '4449998888' });
  assert.equal(ajeno.status, 409);
  assert.equal(JSON.stringify(ajeno.cuerpo).includes('mp/pagar'), false);

  // Un intento que murió a medias (pedido creado, pago sin URL) sigue donde se quedó: misma clave, ahora con URL.
  db.prepare("update pagos_en_linea set url_pago = '', preferencia_id = '' where pedido_id = ?").run(ID);
  const clave = (db.prepare('select clave from pagos_en_linea where pedido_id = ?').get(ID) as { clave: string }).clave;
  const sigue = await comprar(cuerpo);
  assert.equal(sigue.status, 200, JSON.stringify(sigue.cuerpo));
  assert.deepEqual(sigue.cuerpo, uno.cuerpo);
  assert.equal((db.prepare('select clave from pagos_en_linea where pedido_id = ?').get(ID) as { clave: string }).clave, clave);
  assert.equal(stock(), 49);
});

test('Mercado Pago no responde: 502, pedido cancelado y existencia de vuelta en 50', async () => {
  ({ db, comprarCon: comprar } = montar());
  mpDeMentira(true);
  const cuerpo = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };
  const r = await comprar(cuerpo);
  assert.equal(r.status, 502);
  assert.equal(r.cuerpo.error, 'No pudimos abrir el pago. Intenta de nuevo.');
  assert.equal((db.prepare('select estado from pedidos where id = ?').get(ID) as { estado: string }).estado, 'cancelado');
  assert.equal(stock(), 50);
  // Sin datos del cliente en el log.
  assert.equal(errores.some((e) => /ana@ejemplo|4441112222/.test(e)), false);
  // El mismo id ya no abre un pago para un pedido cancelado ni vuelve a bajar la existencia.
  mpDeMentira();
  const otra = await comprar(cuerpo);
  assert.equal(otra.status, 409);
  assert.equal(preferencia, null);
  assert.equal(stock(), 50);
});

test('cancelarEnLinea no cancela un pedido con url_pago guardada; comprar responde con esa URL si otro intento la guardó', async () => {
  const t = montar();
  ({ db, comprarCon: comprar } = t);
  mpDeMentira();
  const cuerpo = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };
  assert.equal((await comprar(cuerpo)).status, 201);
  assert.equal(await cancelarEnLinea(t.env, t.ctx as never, ID), false);
  assert.equal((db.prepare('select estado from pedidos where id = ?').get(ID) as { estado: string }).estado, 'apartado');
  assert.equal(stock(), 49);

  // Dos intentos con el mismo id: mientras este espera a Mercado Pago, el otro guarda su URL; a este le falla la preferencia.
  const id = crypto.randomUUID();
  mpDeMentira(true);
  const falla = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    db.prepare("update pagos_en_linea set preferencia_id = 'pref-otro', url_pago = 'https://mp/otro' where pedido_id = ?").run(id);
    return falla(url as string, init);
  }) as typeof fetch;
  const r = await comprar({ ...cuerpo, id, correo: 'ana2@ejemplo.mx' });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.url_pago, 'https://mp/otro');
  assert.equal((db.prepare('select estado from pedidos where id = ?').get(id) as { estado: string }).estado, 'apartado');
  assert.equal(stock(), 48);
});

test('al revés: otro intento cancela el pedido mientras este espera a Mercado Pago → 502, sin url_pago y existencia de vuelta', async () => {
  const t = montar();
  ({ db, comprarCon: comprar } = t);
  mpDeMentira();
  const responde = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    assert.equal(await cancelarEnLinea(t.env, t.ctx as never, ID), true);   // al otro intento le falló la preferencia
    return responde(url as string, init);
  }) as typeof fetch;
  const r = await comprar({ id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' });
  assert.equal(r.status, 502);
  assert.equal(r.cuerpo.error, 'No pudimos abrir el pago. Intenta de nuevo.');
  assert.equal((db.prepare('select url_pago from pagos_en_linea where pedido_id = ?').get(ID) as { url_pago: string }).url_pago, '');
  assert.equal((db.prepare('select estado from pedidos where id = ?').get(ID) as { estado: string }).estado, 'cancelado');
  assert.equal(stock(), 50);
});

test('reintento de un pedido vencido sin pagar → 409 sin su URL; con el pago ya aprobado devuelve la respuesta guardada', async () => {
  const t = montar();
  ({ db, comprarCon: comprar } = t);
  mpDeMentira();
  const cuerpo = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };
  const primera = await comprar(cuerpo);
  assert.equal(primera.status, 201);
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 31 * 60_000)), 1);
  assert.equal(stock(), 50);
  mpDeMentira();
  const muerto = await comprar(cuerpo);
  assert.equal(muerto.status, 409);
  assert.equal(JSON.stringify(muerto.cuerpo).includes('mp/pagar'), false);
  assert.equal(preferencia, null);
  assert.equal(stock(), 50);
  // Pagado (aunque tarde): el ticket sigue siendo suyo y el reintento lo recibe, sin el enlace de pago (no se paga dos veces).
  db.prepare("update pagos_en_linea set estado = 'por_confirmar' where pedido_id = ?").run(ID);
  const pagado = await comprar(cuerpo);
  assert.equal(pagado.status, 200);
  assert.deepEqual(pagado.cuerpo, { folio: primera.cuerpo.folio, ticket: primera.cuerpo.ticket });
});

test('reintento con el mismo id mientras no se paga: guarda el correo, la dirección y el nombre nuevos; ya pagado no los toca ni da url_pago', async () => {
  const t = montar();
  ({ db, comprarCon: comprar } = t);
  mpDeMentira();
  const cuerpo = { id: ID, codigos: ['ED-000001'], entrega: 'envio', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx',
    direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000' };
  const primera = await comprar(cuerpo);
  assert.equal(primera.status, 201, JSON.stringify(primera.cuerpo));
  // Vuelve de Mercado Pago con «atrás», corrige y toca «Ir a pagar» otra vez: mismo id, mismo teléfono.
  const corregido = { ...cuerpo, nombre: 'Ana María', correo: 'ana.maria@ejemplo.mx', direccion: 'Calle Dos 456, Centro, San Luis Potosí, 78000' };
  const otra = await comprar(corregido);
  assert.equal(otra.status, 200);
  assert.deepEqual(otra.cuerpo, primera.cuerpo);   // el mismo pago de siempre
  const g = pagoDe();
  assert.deepEqual([g.correo, g.direccion], ['ana.maria@ejemplo.mx', 'Calle Dos 456, Centro, San Luis Potosí, 78000']);
  assert.equal((db.prepare('select cliente from pedidos where id = ?').get(ID) as { cliente: string }).cliente, 'Ana María');
  assert.equal(llamadas.filter((u) => u.startsWith('https://api.mercadopago.com/')).length, 1);   // ni otra preferencia
  // Otro teléfono con el mismo id sigue sin tocar nada.
  assert.equal((await comprar({ ...corregido, telefono: '4449998888', correo: 'otra@ejemplo.mx' })).status, 409);
  assert.equal(pagoDe().correo, 'ana.maria@ejemplo.mx');
  // Ya pagado: responde el ticket sin enlace de pago y no cambia los datos (la tienda ya trabaja con ellos).
  db.prepare("update pagos_en_linea set estado = 'por_confirmar' where pedido_id = ?").run(ID);
  const pagado = await comprar({ ...corregido, nombre: 'Otra', correo: 'tarde@ejemplo.mx', direccion: 'Calle Tres 789, Centro, San Luis Potosí, 78000' });
  assert.deepEqual([pagado.status, pagado.cuerpo], [200, { folio: primera.cuerpo.folio, ticket: primera.cuerpo.ticket }]);
  assert.deepEqual([pagoDe().correo, pagoDe().direccion], ['ana.maria@ejemplo.mx', 'Calle Dos 456, Centro, San Luis Potosí, 78000']);
  assert.equal((db.prepare('select cliente from pedidos where id = ?').get(ID) as { cliente: string }).cliente, 'Ana María');
});

test('una falla inesperada responde 503 sin detalle y el log no lleva datos del cliente', async () => {
  const t = montar();
  ({ db, comprarCon: comprar } = t);
  mpDeMentira();
  t.env.DB.batch = (async () => { throw new Error('D1 caída 4441112222 ana@ejemplo.mx Calle Uno 123'); }) as never;
  const r = await comprar({ id: ID, codigos: ['ED-000001'], entrega: 'envio', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx',
    direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000' });
  assert.equal(r.status, 503);
  assert.deepEqual(r.cuerpo, { error: 'Servicio no disponible.' });
  assert.ok(errores.length > 0);
  assert.equal(errores.some((e) => /4441112222|ana@ejemplo|Calle Uno/.test(e)), false);
});

test('envío sin dirección → 400 campo "direccion"; correo inválido → 400 campo "correo"; teléfono de 9 dígitos → 400 campo "telefono"', async () => {
  ({ db, comprarCon: comprar } = montar());
  mpDeMentira();
  const base = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };
  const casos: [Record<string, unknown>, string][] = [
    [{ entrega: 'envio' }, 'direccion'],
    [{ entrega: 'envio', direccion: 'Calle corta' }, 'direccion'],
    [{ entrega: 'envio', direccion: 'x'.repeat(301) }, 'direccion'],
    [{ direccion: 'Calle Uno 123, Centro, San Luis Potosí' }, 'direccion'],   // para recoger no lleva dirección
    [{ correo: 'ana@ejemplo' }, 'correo'],
    [{ correo: `${'a'.repeat(64)}@${'b'.repeat(190)}.mx` }, 'correo'],      // más de 254 caracteres
    [{ telefono: '444111222' }, 'telefono'],
    [{ nombre: '' }, 'nombre'],
    [{ nombre: 'x'.repeat(81) }, 'nombre'],
  ];
  for (const [extra, campo] of casos) {
    const r = await comprar({ ...base, ...extra });
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.equal(r.cuerpo.campo, campo, JSON.stringify(extra));
    assert.ok(r.cuerpo.error);
  }
  assert.equal(contar('select count(*) as n from pedidos'), 0);
  assert.equal(stock(), 50);
  assert.equal(preferencia, null);
});

test('topes: tercer pedido sin pagar del mismo teléfono o correo → 409; con 20 sin pagar en la tienda → 409 «Intenta en unos minutos o regístrate»', async () => {
  ({ db, comprarCon: comprar } = montar());
  mpDeMentira();
  const compra = (telefono: string, correo: string, codigos = ['ED-000001']) =>
    comprar({ id: crypto.randomUUID(), codigos, entrega: 'tienda', nombre: 'Ana', telefono, correo });
  // Por teléfono (con correos distintos) y por correo (con teléfonos distintos).
  assert.equal((await compra('4441112222', 'a1@ejemplo.mx')).status, 201);
  assert.equal((await compra('4441112222', 'a2@ejemplo.mx')).status, 201);
  const tercera = await compra('4441112222', 'a3@ejemplo.mx');
  assert.equal(tercera.status, 409);
  assert.equal((await compra('4445556666', 'b@ejemplo.mx')).status, 201);
  assert.equal((await compra('4445557777', 'b@ejemplo.mx')).status, 201);
  assert.equal((await compra('4445558888', 'b@ejemplo.mx')).status, 409);
  assert.equal(stock(), 46);
  // Un pago aprobado ya no cuenta como «sin pagar».
  db.prepare("update pagos_en_linea set estado = 'por_confirmar' where correo = 'a1@ejemplo.mx'").run();
  assert.equal((await compra('4441112222', 'a3@ejemplo.mx')).status, 201);

  // Más de 10 piezas en un pedido: 400.
  assert.equal((await compra('4440000001', 'c@ejemplo.mx', Array.from({ length: 11 }, (_, i) => `ED-${String(i + 1).padStart(6, '0')}`))).status, 400);

  // 20 sin pagar en toda la tienda (sin renglón de pago todavía también cuentan).
  for (let i = 0; i < 16; i++) db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en)
    values (?, ?, 'X', ?, 'tienda', 'en-linea', 'apartado', 'z', 0, 0, 'transferencia', 'z', '', '')`).run(crypto.randomUUID(), 100 + i, `44400000${String(i).padStart(2, '0')}`);
  assert.equal(contar(`select count(*) as n from pedidos p where vendedora = 'en-linea' and estado = 'apartado'
    and not exists (select 1 from pagos_en_linea g where g.pedido_id = p.id and g.estado <> 'creado')`), 20);
  const llena = await compra('4447770000', 'd@ejemplo.mx');
  assert.equal(llena.status, 409);
  assert.match(llena.cuerpo.error, /Intenta en unos minutos o regístrate/);
});

test('sin secretos de Mercado Pago: 404', async () => {
  for (const falta of Object.keys(SECRETOS)) {
    ({ db, comprarCon: comprar } = montar({ ...SECRETOS, [falta]: '' }));
    mpDeMentira();
    const r = await comprar({ id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' });
    assert.equal(r.status, 404, falta);
    assert.equal(contar('select count(*) as n from pedidos'), 0);
  }
  // Va detrás del tope por IP del host público.
  const t = montar();
  (t.env as any).LIMITE_PORTAL = { limit: async () => ({ success: false }) };
  mpDeMentira();
  const r = await t.comprarCon({ id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' });
  assert.equal(r.status, 429);
  assert.equal(preferencia, null);
});

/** El dispositivo de conPush: con su llave privada la prueba lee lo que dice cada push. */
let dispositivo: { ua: CryptoKeyPair; auth: Uint8Array } | null = null;

/** Activa push con una suscripción del dueño (recibe los avisos de toda tienda y los de gerencia). */
async function conPush(t: ReturnType<typeof montar>) {
  const llaves = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  t.env.VAPID_JWK = JSON.stringify(await crypto.subtle.exportKey('jwk', llaves.privateKey));
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const auth = crypto.getRandomValues(new Uint8Array(16));
  dispositivo = { ua, auth };
  t.db.prepare("insert into push_suscripciones (endpoint, correo, p256dh, auth, creado_en) values ('https://push.prueba/dueno', ?, ?, ?, '')").run(DUENO,
    Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey) as ArrayBuffer).toString('base64url'), Buffer.from(auth).toString('base64url'));
}

/** RFC 8291 al revés (push.ts `cifrar`): el título y el cuerpo que recibiría el dispositivo. */
async function leerPush(cifrado: Uint8Array): Promise<{ titulo: string; cuerpo: string; ruta?: string }> {
  const { ua, auth } = dispositivo!;
  const hkdf = async (sal: Uint8Array, ikm: Uint8Array, info: Uint8Array | string, bits: number) => new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: sal, info: typeof info === 'string' ? new TextEncoder().encode(info) : info },
    await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bits));
  const sal = cifrado.slice(0, 16), asPublica = cifrado.slice(21, 86);
  const uaPublica = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey) as ArrayBuffer);
  const as = await crypto.subtle.importKey('raw', asPublica, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const compartido = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: as } as never, ua.privateKey, 256));
  const ikm = await hkdf(auth, compartido, new Uint8Array(Buffer.concat([Buffer.from('WebPush: info\0'), uaPublica, asPublica])), 256);
  const cek = await crypto.subtle.importKey('raw', await hkdf(sal, ikm, 'Content-Encoding: aes128gcm\0', 128), 'AES-GCM', false, ['decrypt']);
  const plano = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(sal, ikm, 'Content-Encoding: nonce\0', 96) }, cek, cifrado.slice(86)));
  const { titulo, cuerpo, ruta } = JSON.parse(new TextDecoder().decode(plano.slice(0, -1)));
  return { titulo, cuerpo, ruta };
}

test('un pedido en-linea sin pagar no sale en por_separar, no acepta «separar» y no manda push', async () => {
  const t = montar();
  ({ db, comprarCon: comprar } = t);
  await conPush(t);
  mpDeMentira();
  const r = await comprar({ id: ID, codigos: ['ED-000001'], entrega: 'tienda', recoge_en: 'salk', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  await t.esperar();
  assert.deepEqual(llamadas.filter((u) => !u.startsWith('https://api.mercadopago.com/')), []);
  assert.deepEqual((await avisosDePedidos(t.env, ['soledad'])).por_separar, []);
  assert.equal(await marcarRenglon(t.env, r.cuerpo.folio, PRODUCTO, 'separar', DUENO, ''), 'ya');

  // Con el pago aprobado sí se separa (lo avisará la tarea de notificaciones).
  db.prepare("update pagos_en_linea set estado = 'por_confirmar' where pedido_id = ?").run(ID);
  assert.equal((await avisosDePedidos(t.env, ['soledad'])).por_separar.length, 1);
  assert.equal(await marcarRenglon(t.env, r.cuerpo.folio, PRODUCTO, 'separar', DUENO, ''), 'ok');

  // Control: el apartado del portal con la misma pieza sí manda el push y sale por separar.
  llamadas.length = 0;
  const portal = await apartarPortal(new Request('https://dolarones.prueba/api/portal/apartar', { method: 'POST',
    body: JSON.stringify({ id: crypto.randomUUID(), codigo: 'ED-000001', entrega: 'tienda', recoge_en: 'salk' }) }) as never, t.env, t.ctx as never, SOCIA);
  assert.equal(portal.status, 201);
  await t.esperar();
  assert.deepEqual(llamadas, ['https://push.prueba/dueno']);
  assert.equal((await avisosDePedidos(t.env, ['soledad'])).por_separar.length, 1);
});

test('un pedido en-linea con el teléfono de una socia no aparece en apartadosDeSocio ni acepta reportarPago', async () => {
  const t = montar();
  ({ db, comprarCon: comprar } = t);
  mpDeMentira();
  const r = await comprar({ id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: SOCIA.telefono, correo: 'ana@ejemplo.mx' });
  assert.equal(r.status, 201);
  const mios = await (await apartadosDeSocio(t.env, SOCIA.telefono)).json() as { apartados: unknown[] };
  assert.deepEqual(mios.apartados, []);
  const pago = await reportarPago(r.cuerpo.folio, new Request('https://dolarones.prueba/api/portal/apartados/1/pago', { method: 'POST',
    body: JSON.stringify({ id: crypto.randomUUID(), clave_rastreo: 'ABCDEF123456' }) }), t.env, t.ctx as never,
  { quien: 'portal:socia', telefono: SOCIA.telefono, nombre: SOCIA.nombre });
  assert.equal(pago.status, 404);
  assert.equal(contar('select count(*) as n from pagos_reportados'), 0);
  // Tampoco ocupa uno de sus 3 apartados del portal.
  for (let i = 0; i < APARTADOS_PORTAL; i++) {
    const a = await apartarPortal(new Request('https://dolarones.prueba/api/portal/apartar', { method: 'POST',
      body: JSON.stringify({ id: crypto.randomUUID(), codigo: 'ED-000001', entrega: 'tienda' }) }) as never, t.env, t.ctx as never, SOCIA);
    assert.equal(a.status, 201);
  }
});

test('apartarPortal sigue igual: 201, 409 con no_disponibles, tope de 3', async () => {
  const t = montar();
  ({ db } = t);
  let consecutivo = 500;
  const pieza = (stockInicial: number) => {
    const id = crypto.randomUUID();
    const codigo = `ED-${String(++consecutivo).padStart(6, '0')}`;
    db.prepare(`insert into productos (id, codigo, nombre, precio, stock, estado_analisis, foto_key, semana_ingreso, creado_en, actualizado_en)
      values (?, ?, 'Chamarra Levis', 25000, ?, 'listo', 'fotos/x.jpg', 'S40', '', '')`).run(id, codigo, stockInicial);
    return codigo;
  };
  const apartar = async (codigos: string[], socio = SOCIA) => {
    const r = await apartarPortal(new Request('https://dolarones.prueba/api/portal/apartar', { method: 'POST',
      body: JSON.stringify({ id: crypto.randomUUID(), codigos, entrega: 'tienda' }) }) as never, t.env, t.ctx as never, socio);
    return { status: r.status, cuerpo: (await r.json()) as Record<string, any>, cache: r.headers.get('cache-control') };
  };
  const unica = pieza(1);
  const uno = await apartar([unica]);
  assert.equal(uno.status, 201);
  assert.equal(uno.cache, 'no-store');
  assert.deepEqual(Object.keys(uno.cuerpo).sort(), ['a_pagar', 'concepto', 'datos_pago', 'pedido']);
  const otra = pieza(1);
  const agotada = await apartar([otra, unica], { nombre: 'Marta Otra', telefono: '4449998888' });
  assert.equal(agotada.status, 409);
  assert.deepEqual(agotada.cuerpo.no_disponibles, [unica]);
  assert.equal((await apartar(['ED-999999'])).status, 404);
  assert.equal((await apartar([pieza(1)])).status, 201);
  assert.equal((await apartar([pieza(1)])).status, 201);
  const cuarta = await apartar([pieza(1)]);
  assert.equal(cuarta.status, 409);
  assert.match(cuarta.cuerpo.error, /3 apartados sin pago/);
});

/* ---------- notificación de Mercado Pago y procesarPago ---------- */

const ANA = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };

/** Un pago tal como lo devuelve GET /v1/payments/:id (en pesos): aprobado por $250 MXN para el pedido de Ana, salvo `cambios`. */
const enMP = (id: string, cambios: Record<string, unknown> = {}) => {
  pagosMP[id] = { id: Number(id), status: 'approved', external_reference: ID, transaction_amount: 250, currency_id: 'MXN', ...cambios };
};

/** La firma que calcularía Mercado Pago (el mismo manifiesto de mercadopago.test.ts). */
async function firmar(secreto: string, dataId: string, requestId: string, ts: string): Promise<string> {
  const llave = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', llave, new TextEncoder().encode(`id:${dataId};request-id:${requestId};ts:${ts};`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Avisa como Mercado Pago (id en la query y en el cuerpo, o solo en el cuerpo) y espera lo que quedó en ctx.waitUntil. */
async function avisar(t: ReturnType<typeof montar>, pagoId: string,
  { ruta = SECRETOS.MP_RUTA_NOTIFICACIONES, tipo = 'payment', secreto = SECRETOS.MP_FIRMA_SECRETA, enQuery = true } = {}) {
  const ts = String(Math.floor(Date.now() / 1000)), peticion = crypto.randomUUID();
  const r = await worker.fetch!(new Request(`https://dolarones.prueba/api/mp/notificaciones/${ruta}${enQuery ? `?data.id=${pagoId}&type=${tipo}` : ''}`, {
    method: 'POST', body: JSON.stringify({ action: 'payment.updated', type: tipo, data: { id: pagoId } }),
    headers: { 'content-type': 'application/json', 'x-request-id': peticion, 'x-signature': `ts=${ts},v1=${await firmar(secreto, pagoId, peticion, ts)}` },
  }) as never, t.env, t.ctx as never);
  await t.esperar();
  return { status: r.status, cuerpo: await r.text() };
}

const pagoDe = (id = ID) => db.prepare('select * from pagos_en_linea where pedido_id = ?').get(id) as Record<string, any>;
const pedidoDe = (id = ID) => db.prepare('select estado, saldo, liquidado_en from pedidos where id = ?').get(id) as Record<string, any>;
const reembolsos = () => db.prepare('select id, pedido_id, pago_id, importe, motivo, estado from reembolsos_en_linea order by id').all().map((f) => ({ ...f }));
/** procesarPago y lo que dejó en ctx.waitUntil (avisos y correos). */
const procesar = async (t: ReturnType<typeof montar>, pagoId: string) => {
  const r = await procesarPago(t.env, t.ctx as never, pagoId);
  await t.esperar();
  return r;
};

/** El pedido de Ana (ED-000001, $250, recoge en Soledad) esperando su pago; el dueño tiene push. */
async function conPedido() {
  const t = montar();
  ({ db, comprarCon: comprar } = t);
  await conPush(t);
  mpDeMentira();
  const r = await comprar(ANA);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  await t.esperar();
  assert.deepEqual(pushes, []);
  return { ...t, folio: r.cuerpo.folio as number };
}

const nombreDe = (codigo: string) => (db.prepare('select nombre from productos where codigo = ?').get(codigo) as { nombre: string }).nombre;

test('#1291: «Pieza por separar» dice qué piezas son: un push por tienda, con las tres primeras y cuántas más', async () => {
  const t = await conPedido();
  const piezas = ['A', 'B', 'C', 'D'].map((letra, i) => {
    const producto_id = crypto.randomUUID();
    db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, estado_analisis, creado_en, actualizado_en)
      values (?, ?, ?, 20000, 1, 'S40', 'listo', '', '')`).run(producto_id, `ED-90000${i}`, `Pieza ${letra}`);
    return { tienda: 'soledad', producto_id, cantidad: i === 1 ? 2 : 1 };
  });
  await avisarSeparar(t.env, 7, 'salk', [...piezas, { ...piezas[0]!, tienda: 'romero' }]);
  assert.deepEqual(pushes.map((p) => p.cuerpo).sort(), [
    'Separa ED-900000 · Pieza A para el pedido P-7. Se recoge en Avenida Salk.',
    'Separa ED-900000 · Pieza A, ED-900001 · Pieza B (2 piezas), ED-900002 · Pieza C y 1 más para el pedido P-7. Se recoge en Avenida Salk.',
  ].sort());
  assert.deepEqual([...new Set(pushes.map((p) => `${p.titulo} ${p.ruta}`))], ['Pieza por separar /avisos?ver=P-7']);
});

test('pago aprobado: por_confirmar, saldo del pedido sigue en 0, la tienda recibe el aviso y el cliente el correo', async () => {
  const t = await conPedido();
  enMP('1001');
  assert.equal((await avisar(t, '1001')).status, 200);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pago_id, g.pagado, g.reembolsado], ['por_confirmar', '1001', 25000, 0]);
  assert.ok(g.aprobado_en);
  // R4: Mercado Pago ya cobró, pero para la tienda todavía no es una venta.
  assert.deepEqual({ ...pedidoDe() }, { estado: 'apartado', saldo: 0, liquidado_en: null });
  assert.equal(contar('select count(*) as n from pedido_movimientos'), 0);
  assert.equal(stock(), 49);
  assert.deepEqual(pushes, [{ titulo: 'Pieza por separar · Pagado en línea',
    cuerpo: `Separa ED-000001 · ${nombreDe('ED-000001')} para el pedido P-${t.folio}. Se recoge en Soledad. WhatsApp del cliente: 4441112222.`, ruta: `/avisos?ver=P-${t.folio}` }]);
  assert.equal((await avisosDePedidos(t.env, ['soledad'])).por_separar.length, 1);
  assert.equal(correos.length, 1);
  assert.equal(correos[0].to, 'ana@ejemplo.mx');
  assert.match(correos[0].subject, new RegExp(`^Recibimos tu pago · Pedido P-${t.folio}$`));
  assert.ok(correos[0].text.includes(`https://dolarones.prueba/pedido/${g.clave}`), correos[0].text);
  assert.ok(correos[0].text.includes('$250.00'), correos[0].text);
  assert.equal(errores.some((e) => /4441112222|ana@ejemplo/.test(e)), false);
});

test('la misma notificación dos veces: un solo aviso, un solo correo, pagado = esperado', async () => {
  const t = await conPedido();
  enMP('1001');
  // Dos a la vez (la notificación y su reintento), otra por la ruta y otra más tarde: el mismo resultado.
  assert.deepEqual(await Promise.all([procesar(t, '1001'), procesar(t, '1001')]), ['por_confirmar', 'por_confirmar']);
  assert.equal((await avisar(t, '1001')).status, 200);
  assert.equal(await procesar(t, '1001'), 'por_confirmar');
  assert.equal(pushes.length, 1);
  assert.equal(correos.length, 1);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pago_id, g.pagado, g.esperado, g.reembolsado], ['por_confirmar', '1001', 25000, 25000, 0]);
  assert.deepEqual(reembolsos(), []);
});

test('monto distinto al esperado: no se aplica y avisa a gerencia', async () => {
  const t = await conPedido();
  enMP('1001', { transaction_amount: 249.99 });
  enMP('1002', { currency_id: 'USD' });
  assert.equal(await procesar(t, '1001'), 'ignorado');
  assert.equal(await procesar(t, '1002'), 'ignorado');
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pago_id, g.pagado], ['creado', null, 0]);
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago en línea que no cuadra', 'Pago en línea que no cuadra']);
  assert.ok(pushes[0].cuerpo.includes(`P-${t.folio}`) && pushes[0].cuerpo.includes('1001'), pushes[0].cuerpo);
  assert.equal(correos.length, 0);
  // Otro pedido, un pago no aprobado o uno que Mercado Pago no conoce: nada, ni aviso.
  enMP('1003', { external_reference: crypto.randomUUID() });
  enMP('1004', { status: 'rejected' });
  for (const id of ['1003', '1004', '9999']) assert.equal(await procesar(t, id), 'ignorado', id);
  assert.equal(pushes.length, 2);
  assert.equal(pagoDe().estado, 'creado');
  // El pago correcto todavía entra.
  enMP('1005');
  assert.equal(await procesar(t, '1005'), 'por_confirmar');
});

test('monto distinto: el mismo pago por la notificación, el barrido y el ticket avisa una sola vez; dos a la vez, también una', async () => {
  const t = await conPedido();
  enMP('1001', { transaction_amount: 249.99 });
  assert.equal((await avisar(t, '1001')).status, 200);
  assert.equal(await barrer(t), 1);
  await worker.fetch!(new Request(`https://dolarones.prueba/api/en-linea/ticket/${pagoDe().clave}?pago=1001`) as never, t.env, t.ctx as never);
  await t.esperar();
  await Promise.all([procesar(t, '1001'), procesar(t, '1001')]);
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago en línea que no cuadra']);
  assert.equal(correosGerencia.length, 1);
  // El dinero no cambia: sigue sin aplicarse.
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pago_id, g.pagado], ['creado', null, 0]);
  // Otro pago que tampoco cuadra sí avisa (una vez).
  enMP('1002', { currency_id: 'USD' });
  await procesar(t, '1002');
  await barrer(t);
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago en línea que no cuadra', 'Pago en línea que no cuadra']);
});

test('firma inválida → 401; ruta secreta equivocada → 404; tipo que no es payment → 200 sin leer el pago', async () => {
  const t = await conPedido();
  enMP('1001');
  const leidos = () => llamadas.filter((u) => u.includes('/v1/payments/')).length;
  assert.equal((await avisar(t, '1001', { secreto: 'otro-secreto' })).status, 401);
  const otra = await avisar(t, '1001', { ruta: 'ruta-de-prueba-x' });
  assert.equal(otra.status, 404);
  assert.equal((await avisar(t, '1001', { ruta: 'ruta-de-prueb' })).status, 404);
  assert.equal((await avisar(t, '1001', { tipo: 'merchant_order' })).status, 200);
  // Apagado (falta un secreto): el mismo 404 que una ruta equivocada.
  assert.deepEqual(await avisar({ ...t, env: { ...t.env, MP_ACCESS_TOKEN: '' } }, '1001'), otra);
  assert.equal(leidos(), 0);
  assert.equal(pagoDe().estado, 'creado');
  // El id puede llegar solo en el cuerpo ({ type, data: { id } }): con su firma, el pago entra.
  assert.equal((await avisar(t, '1001', { enQuery: false })).status, 200);
  assert.equal(leidos(), 1);
  assert.equal(pagoDe().estado, 'por_confirmar');
});

test('el mismo aviso en formato IPN (?topic=…&id=…) se acusa con 200 y no hace nada; con la ruta equivocada, 404; un aviso de Webhooks sin firma, 401', async () => {
  const t = await conPedido();
  enMP('1001');
  const mandar = async (cola: string, ruta = SECRETOS.MP_RUTA_NOTIFICACIONES) => {
    const r = await worker.fetch!(new Request(`https://dolarones.prueba/api/mp/notificaciones/${ruta}?${cola}`, { method: 'POST',
      headers: { 'x-request-id': 'r', 'x-signature': 'ts=1,v1=ff' }, body: JSON.stringify({ topic: 'payment', type: 'payment', data: { id: '1001' } }) }) as never, t.env, t.ctx as never);
    await t.esperar();
    return r.status;
  };
  assert.deepEqual([await mandar('id=1001&topic=payment'), await mandar('id=55&topic=merchant_order')], [200, 200]);
  assert.equal(await mandar('id=1001&topic=payment', 'otra'), 404);
  // `topic` no sirve para saltarse la firma de un aviso que sí trae `data.id`.
  assert.deepEqual([await mandar('data.id=1001&type=payment'), await mandar('data.id=1001&type=payment&topic=payment')], [401, 401]);
  assert.equal(llamadas.filter((u) => u.includes('/v1/payments/')).length, 0);
  assert.equal(pagoDe().estado, 'creado');
});

test('#1118: un aviso sin firma buena deja en el log solo la causa, con la misma respuesta 401', async () => {
  const t = await conPedido();
  enMP('1001');
  const avisos: string[] = [], antes = console.warn;
  console.warn = (...a: unknown[]) => { avisos.push(a.map(String).join(' ')); };
  try {
    const mandar = async (cola: string, headers: Record<string, string>) => {
      const r = await worker.fetch!(new Request(`https://dolarones.prueba/api/mp/notificaciones/${SECRETOS.MP_RUTA_NOTIFICACIONES}${cola}`,
        { method: 'POST', headers, body: JSON.stringify({ type: 'payment' }) }) as never, t.env, t.ctx as never);
      await t.esperar();
      return [r.status, await r.text()];
    };
    const firma = { 'x-signature': 'ts=1704908010,v1=ff', 'x-request-id': 'peticion-secreta' }, no = [401, JSON.stringify({ error: 'Firma inválida.' })];
    assert.deepEqual(await mandar('?data.id=1001&type=payment', { 'x-request-id': 'peticion-secreta' }), no);
    assert.deepEqual(await mandar('?data.id=1001&type=payment', { 'x-signature': firma['x-signature'] }), no);
    assert.deepEqual(await mandar('', firma), no);
    assert.deepEqual(await mandar('?data.id=1001&type=payment', firma), no);
    // Una firma buena no escribe nada.
    assert.equal((await avisar(t, '1001')).status, 200);
  } finally { console.warn = antes; }
  // Igualdad exacta: cualquier dato de más (la clave, la firma, el id, la ruta) rompe la prueba.
  assert.deepEqual(avisos, ['falta_x_signature', 'falta_x_request_id', 'falta_id', 'no_coincide']
    .map((causa) => JSON.stringify({ mensaje: 'aviso de Mercado Pago rechazado', causa })));
});

test('Mercado Pago no responde al leer el pago: 500 para que reintente, nada cambia; el reintento ya sano deja por_confirmar con un aviso y un correo', async () => {
  const t = await conPedido();
  enMP('1001');
  leerCaido = true;
  const caido = await avisar(t, '1001');
  assert.equal(caido.status, 500);
  assert.equal(caido.cuerpo.includes('1001'), false);
  assert.equal(await procesar(t, '1001'), 'reintentar');
  assert.deepEqual([pagoDe().estado, pagoDe().pago_id], ['creado', null]);
  assert.deepEqual([pushes.length, correos.length], [0, 0]);
  // Mercado Pago reenvía la misma notificación.
  leerCaido = false;
  assert.equal((await avisar(t, '1001')).status, 200);
  assert.deepEqual([pagoDe().estado, pagoDe().pago_id], ['por_confirmar', '1001']);
  assert.deepEqual([pushes.length, correos.length], [1, 1]);
  // Un id que Mercado Pago no conoce (el simulador del panel): definitivo, 200 y nada más.
  assert.equal((await avisar(t, '4040')).status, 200);
  assert.equal(await procesar(t, '4040'), 'ignorado');
  assert.deepEqual([pushes.length, correos.length], [1, 1]);
});

test('una falla de D1 al procesar el pago: 500 para que reintente y el log sin datos del cliente', async () => {
  const t = await conPedido();
  enMP('1001');
  const prepare = t.env.DB.prepare;
  t.env.DB.prepare = ((sql: string) => /^update pagos_en_linea/.test(sql.trim())
    ? { bind: () => ({ run: async () => { throw new Error('D1_ERROR: database is locked'); } }) }
    : prepare(sql)) as never;
  assert.equal((await avisar(t, '1001')).status, 500);
  assert.equal(pagoDe().estado, 'creado');
  assert.ok(errores.some((e) => e.includes('procesar pago en línea fallido') && e.includes('database is locked')), errores.join('\n'));
  assert.equal(errores.some((e) => /4441112222|ana@ejemplo/.test(e)), false);
  assert.deepEqual([pushes.length, correos.length], [0, 0]);
  t.env.DB.prepare = prepare;
  assert.equal((await avisar(t, '1001')).status, 200);
  assert.equal(pagoDe().estado, 'por_confirmar');
});

test('pago aprobado después de vencer: reembolso tardio por el total y el pedido sigue vencido', async () => {
  const t = await conPedido();
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 31 * 60_000)), 1);
  assert.equal(stock(), 50);
  enMP('1001');
  assert.equal((await avisar(t, '1001')).status, 200);
  assert.equal(await procesar(t, '1001'), 'reembolsado');   // repetida: nada nuevo
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pago_id, g.pagado, g.reembolsado], ['reembolsado', '1001', 25000, 25000]);
  assert.deepEqual(reembolsos(), [{ id: 'tardio:1001', pedido_id: ID, pago_id: '1001', importe: 25000, motivo: 'tardio', estado: 'hecho' }]);
  assert.equal(pedidoDe().estado, 'vencido');
  assert.equal(stock(), 50);
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago tardío: se reembolsa']);
  assert.equal(correos.length, 1);
  assert.match(correos[0].subject, new RegExp(`P-${t.folio}`));
  assert.match(correos[0].text, /Vamos a reembolsarte \$250\.00 a la misma tarjeta\. Tu banco puede tardar unos días en reflejarlo\./);
  // Un segundo pago para el mismo pedido muerto también se devuelve completo, contra su propio id.
  enMP('1002');
  assert.equal(await procesar(t, '1002'), 'reembolsado');
  assert.deepEqual(reembolsos().map((r) => [r.id, r.pago_id, r.importe]), [['duplicado:1002', '1002', 25000], ['tardio:1001', '1001', 25000]]);
  assert.equal(pagoDe().reembolsado, 25000);
});

test('dos pagos distintos a la vez para un pedido vencido: los dos se reembolsan completos y el renglón cuadra', async () => {
  const t = await conPedido();
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 31 * 60_000)), 1);
  enMP('1001'); enMP('1002');
  assert.deepEqual(await Promise.all([procesar(t, '1001'), procesar(t, '1002')]), ['reembolsado', 'reembolsado']);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pagado, g.reembolsado], ['reembolsado', 25000, 25000]);
  assert.deepEqual(reembolsos().map((r) => [r.pago_id, r.importe]), [['1001', 25000], ['1002', 25000]]);
  assert.equal(errores.length, 0, errores.join('\n'));
});

test('segundo pago aprobado para el mismo pedido: reembolso duplicado contra ese pago_id; el primero sigue por_confirmar', async () => {
  const t = await conPedido();
  enMP('1001'); enMP('1002');
  assert.equal((await avisar(t, '1001')).status, 200);
  assert.equal((await avisar(t, '1002')).status, 200);
  assert.equal((await avisar(t, '1002')).status, 200);
  assert.equal(await procesar(t, '1002'), 'reembolsado');
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pago_id, g.pagado, g.reembolsado], ['por_confirmar', '1001', 25000, 0]);
  assert.deepEqual(reembolsos(), [{ id: 'duplicado:1002', pedido_id: ID, pago_id: '1002', importe: 25000, motivo: 'duplicado', estado: 'hecho' }]);
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pieza por separar · Pagado en línea', 'Pago duplicado: se reembolsa']);
  assert.ok(pushes[1].cuerpo.includes(`P-${t.folio}`) && pushes[1].cuerpo.includes('1002'), pushes[1].cuerpo);
  assert.equal(correos.length, 1);
  assert.equal(stock(), 49);
});

test('vencerPedidos no vence un pedido por_confirmar ni uno aplicado, aunque vence_en ya pasó', async () => {
  const t = await conPedido();
  const otros = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [i, id] of otros.entries())
    assert.equal((await comprar({ ...ANA, id, telefono: `444000000${i}`, correo: `otro${i}@ejemplo.mx` })).status, 201);
  db.prepare("update pagos_en_linea set estado = 'por_confirmar' where pedido_id = ?").run(ID);
  db.prepare("update pagos_en_linea set estado = 'aplicado' where pedido_id = ?").run(otros[0]);
  assert.equal(stock(), 47);
  // Ni a los 30 minutos ni a los 8 días (R12: pagado espera a que lo recojan); el que sigue sin pagar sí vence.
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 8 * 86_400_000)), 1);
  assert.deepEqual([ID, ...otros].map((id) => pedidoDe(id).estado), ['apartado', 'apartado', 'vencido']);
  assert.equal(stock(), 48);
});

test('notificación de refunded que la app no pidió: no mueve saldo ni existencia y avisa a gerencia', async () => {
  const t = await conPedido();
  enMP('1001'); enMP('1002');
  await avisar(t, '1001');
  await avisar(t, '1002');   // duplicado: su reembolso sí lo pidió la app
  pushes = [];
  enMP('1001', { status: 'refunded' });
  assert.equal((await avisar(t, '1001')).status, 200);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pago_id, g.pagado, g.reembolsado], ['por_confirmar', '1001', 25000, 0]);
  assert.deepEqual({ ...pedidoDe() }, { estado: 'apartado', saldo: 0, liquidado_en: null });
  assert.equal(stock(), 49);
  assert.deepEqual(pushes.map((p) => p.titulo), ['Reembolso hecho en Mercado Pago']);
  assert.ok(pushes[0].cuerpo.includes(`P-${t.folio}`) && pushes[0].cuerpo.includes('1001'), pushes[0].cuerpo);
  // El reembolso que pidió la app no avisa; un contracargo siempre; un pago que la app nunca registró, nunca.
  enMP('1002', { status: 'refunded' });
  await avisar(t, '1002');
  enMP('1002', { status: 'charged_back' });
  await avisar(t, '1002');
  enMP('1003', { status: 'refunded' });
  await avisar(t, '1003');
  assert.deepEqual(pushes.map((p) => p.titulo), ['Reembolso hecho en Mercado Pago', 'Contracargo en Mercado Pago']);
  assert.equal(reembolsos().length, 1);
  assert.equal(correos.length, 1);
  assert.equal(pagoDe().reembolsado, 0);
});

/* ---------- barrido de pagos perdidos (R3, C1 de la revisión final) ---------- */

/** El ticket del cliente por su ruta pública. */
const ticketDe = async (t: ReturnType<typeof montar>, id = ID) => (await (await worker.fetch!(new Request(`https://dolarones.prueba/api/en-linea/ticket/${pagoDe(id).clave}`) as never,
  t.env, t.ctx as never)).json()) as Record<string, any>;
const busquedas = () => llamadas.filter((u) => u.includes('/v1/payments/search?'));
const barrer = async (t: ReturnType<typeof montar>) => { const n = await buscarPagosPerdidos(t.env, t.ctx as never); await t.esperar(); await t.esperar(); return n; };

test('barrido: un pedido vencido cuyo pago aprobado nunca se notificó → reembolso tardío, y el ticket ya no dice que no se cobró', async () => {
  const t = await conPedido();
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 31 * 60_000)), 1);
  // Antes del barrido: cancelado sin pago registrado; el ticket no afirma que no se cobró (la app no lo sabe).
  const antes = vistaDe(await ticketDe(t)).lineas.join('|');
  assert.doesNotMatch(antes, /No te cobramos nada/);
  assert.match(antes, new RegExp(`no recibimos tu pago\\. Si pagaste, escríbenos por WhatsApp con tu folio P-${t.folio}\\.`));
  enMP('1001');   // Mercado Pago lo cobró; ni la notificación ni el regreso del cliente llegaron
  assert.equal(await barrer(t), 1);
  assert.deepEqual(busquedas(), [`https://api.mercadopago.com/v1/payments/search?external_reference=${ID}`]);
  assert.deepEqual(reembolsos(), [{ id: 'tardio:1001', pedido_id: ID, pago_id: '1001', importe: 25000, motivo: 'tardio', estado: 'hecho' }]);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pago_id, g.pagado, g.reembolsado], ['reembolsado', '1001', 25000, 25000]);
  assert.deepEqual([pedidoDe().estado, stock()], ['vencido', 50]);
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago tardío: se reembolsa']);
  assert.equal(correos.length, 1);
  const despues = await ticketDe(t);
  assert.deepEqual([despues.estado, despues.cobrado, despues.reembolsado], ['cancelado', true, 25000]);
  assert.doesNotMatch(vistaDe(despues).lineas.join('|'), /No te cobramos nada|no recibimos tu pago/);
  assert.match(vistaDe(despues).lineas.join('|'), /Te reembolsamos \$250/);
  // Ya no es `creado`: el siguiente barrido no lo vuelve a buscar.
  llamadas = [];
  assert.equal(await barrer(t), 0);
  assert.deepEqual(busquedas(), []);
  assert.equal(errores.some((e) => /4441112222|ana@ejemplo/.test(e)), false);
});

test('barrido: un pedido vivo con su pago aprobado sin registrar pasa a por_confirmar; el cron lo corre solo con Mercado Pago activo', async () => {
  const t = await conPedido();
  enMP('1001');
  const cron = async (env: Env) => { await worker.scheduled!({ scheduledTime: Date.now() } as never, env, t.ctx as never); await t.esperar(); await t.esperar(); };
  await cron({ ...t.env, MP_ACCESS_TOKEN: '' });
  assert.deepEqual([busquedas(), pagoDe().estado], [[], 'creado']);
  await cron(t.env);
  assert.equal(busquedas().length, 1);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pago_id, g.pagado], ['por_confirmar', '1001', 25000]);
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pieza por separar · Pagado en línea']);
  assert.equal(correos.length, 1);
  assert.deepEqual(reembolsos(), []);
});

test('barrido: la búsqueda no se puede leer → nada cambia y no lanza; una falla de D1 tampoco lanza', async () => {
  const t = await conPedido();
  enMP('1001');
  buscarCaido = true;
  assert.equal(await barrer(t), 0);
  assert.deepEqual([pagoDe().estado, pagoDe().pago_id, pushes.length, correos.length, reembolsos().length], ['creado', null, 0, 0, 0]);
  assert.equal(busquedas().length, 1);
  assert.equal(errores.some((e) => /4441112222|ana@ejemplo/.test(e)), false);
  // Leer el pago falla (la búsqueda sí respondió): sigue `creado` y el siguiente barrido lo vuelve a intentar.
  buscarCaido = false; leerCaido = true;
  assert.equal(await barrer(t), 1);
  assert.equal(pagoDe().estado, 'creado');
  leerCaido = false;
  assert.equal(await barrer(t), 1);
  assert.equal(pagoDe().estado, 'por_confirmar');
  const roto = { ...t.env, DB: { prepare() { throw new Error('D1 caída'); } } } as unknown as Env;
  errores = [];
  assert.equal(await buscarPagosPerdidos(roto, t.ctx as never), 0);
  assert.ok(errores.length);
});

test('barrido: no busca pedidos de hace más de 24 horas ni sin url_pago; hasta 20 por corrida, los más nuevos primero', async () => {
  const t = await conPedido();
  const otro = crypto.randomUUID(), viejo = crypto.randomUUID();
  assert.equal((await comprar({ ...ANA, id: otro, telefono: '4440000001', correo: 'b@ejemplo.mx' })).status, 201);
  assert.equal((await comprar({ ...ANA, id: viejo, telefono: '4440000002', correo: 'c@ejemplo.mx' })).status, 201);
  db.prepare("update pagos_en_linea set url_pago = '' where pedido_id = ?").run(otro);   // un intento roto: nunca abrió un pago
  db.prepare('update pagos_en_linea set creado_en = ? where pedido_id = ?').run(new Date(Date.now() - 25 * 3_600_000).toISOString(), viejo);
  llamadas = [];
  await barrer(t);
  assert.deepEqual(busquedas(), [`https://api.mercadopago.com/v1/payments/search?external_reference=${ID}`]);

  // 22 dentro de la ventana: salen los 20 más nuevos (los vivos siempre entran: los topes del invitado los dejan en 20 o menos).
  db.prepare("update pagos_en_linea set url_pago = 'https://mp/x' where pedido_id = ?").run(otro);
  const ids: string[] = [];
  for (let i = 0; i < 20; i++) {
    const id = crypto.randomUUID();
    ids.push(id);
    db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en)
      values (?, ?, 'X', '4449990000', 'tienda', 'en-linea', 'vencido', 'z', 0, 0, 'transferencia', 'z', '', '')`).run(id, 700 + i);
    db.prepare(`insert into pagos_en_linea (pedido_id, clave, clave_corta, correo, esperado, estado, url_pago, creado_en, actualizado_en)
      values (?, ?, '000000', 'x@ejemplo.mx', 100, 'creado', 'https://mp/x', ?, '')`).run(id, `k${i}`, new Date(Date.now() - (20 - i) * 60_000 - 3_600_000).toISOString());
  }
  llamadas = [];
  await barrer(t);
  const buscados = busquedas().map((u) => decodeURIComponent(u.split('=')[1]));
  // Los dos pedidos vivos de la prueba son los más nuevos; después, los vencidos del más nuevo al más viejo, y los dos más viejos esperan.
  assert.equal(buscados.length, 20);
  assert.deepEqual(buscados.slice(0, 2).sort(), [ID, otro].sort());
  assert.deepEqual(buscados.slice(2), ids.slice(2).reverse());
});

test('barrido: dos a la vez no procesan dos veces el mismo pago', async () => {
  const t = await conPedido();
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 31 * 60_000)), 1);
  enMP('1001');
  await Promise.all([buscarPagosPerdidos(t.env, t.ctx as never), buscarPagosPerdidos(t.env, t.ctx as never)]);
  await t.esperar(); await t.esperar();
  assert.deepEqual(reembolsos().map((r) => [r.id, r.estado]), [['tardio:1001', 'hecho']]);
  assert.deepEqual(reembolsosMP.map((r) => r.llave), ['tardio:1001']);
  assert.equal(pagoDe().reembolsado, 25000);
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago tardío: se reembolsa']);
  assert.equal(correos.length, 1);
});

test('textoCorreo: cada tipo trae folio, importe en pesos y el enlace del ticket', () => {
  const d = { folio: 12, total: 45050, enlace: 'https://dolarones.prueba/pedido/k', recoge: 'Soledad', pieza: 'Ventilador', importe: 25000 };
  for (const tipo of ['pago', 'confirmado', 'listo', 'faltante', 'tardio'] as const) {
    const { asunto, texto } = textoCorreo(tipo, d);
    assert.match(asunto, /P-12\b/, tipo);
    for (const debe of ['P-12', '$450.50', d.enlace]) assert.ok(texto.includes(debe), `${tipo}: ${debe}`);
  }
  assert.match(textoCorreo('listo', d).texto, /Enseña el QR de tu ticket en caja/);
  assert.match(textoCorreo('listo', { ...d, recoge: undefined, viernes: 'viernes 19 de diciembre' }).texto, /viernes 19 de diciembre/);
  // El correo sale al guardar la intención, antes de que Mercado Pago reembolse: futuro, nunca «te reembolsamos».
  for (const correo of [textoCorreo('faltante', d), textoCorreo('tardio', d), textoCorreo('faltante', { ...d, total: 0 })]) {
    assert.ok(correo.texto.includes('Vamos a reembolsarte $250.00 a la misma tarjeta. Tu banco puede tardar unos días en reflejarlo.'), correo.texto);
    assert.doesNotMatch(`${correo.asunto}\n${correo.texto}`, /Te reembolsamos/);
  }
  assert.ok(textoCorreo('faltante', d).texto.includes('Ventilador'));
});

/* ---------- ejecutar reembolsos ---------- */

const reembolso = (id: string) => ({ ...db.prepare('select estado, intentos from reembolsos_en_linea where id = ?').get(id) as Record<string, any> });
const REEMBOLSO_FALLIDO = (folio: number) => `No se pudo reembolsar $250.00 del pedido P-${folio}. La app lo vuelve a intentar sola cada 6 horas. `
  + 'No lo reembolses a mano en Mercado Pago: se podría reembolsar dos veces. Revisa que la cuenta de Mercado Pago tenga saldo disponible. '
  + 'Si no va a pasar, márcalo como resuelto en Pedidos y después devuélvelo tú.';
/** Un reembolso `pendiente` puesto directo en la tabla (`creado` fija el orden: más viejo primero). */
const pendiente = (id: string, pago: string, creado: string) => db.prepare(`insert into reembolsos_en_linea
  (id, pedido_id, pago_id, producto_id, nombre, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
  values (?1, ?2, ?3, null, '', 5000, 'faltante', 'pendiente', 'sistema', ?4, ?4)`).run(id, ID, pago, creado);
/** Un pedido vencido y su pago 1001 aprobado tarde: queda el reembolso `tardio:1001` por $250. */
async function conReembolsoTardio() {
  const t = await conPedido();
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 31 * 60_000)), 1);
  enMP('1001');
  return t;
}

test('reembolso pendiente: una llamada a Mercado Pago con importe en pesos y la llave = id; queda hecho', async () => {
  const t = await conReembolsoTardio();
  assert.equal(await procesar(t, '1001'), 'reembolsado');   // procesarPago lo ejecuta en ctx.waitUntil
  assert.deepEqual(reembolsosMP, [{ pago: '1001', importe: 250, llave: 'tardio:1001' }]);
  assert.deepEqual(reembolso('tardio:1001'), { estado: 'hecho', intentos: 0 });
  assert.equal(pagoDe().reembolsado, 25000);   // ya contaba desde que se pidió
});

test('Mercado Pago rechaza: intentos 1, 2 y al tercero fallido con aviso a gerencia; reembolsado no cambia', async () => {
  const t = await conReembolsoTardio();
  rechaza = () => true;
  await procesar(t, '1001');
  assert.deepEqual(reembolso('tardio:1001'), { estado: 'pendiente', intentos: 1 });
  assert.equal(await ejecutarReembolsos(t.env), 0);
  assert.deepEqual(reembolso('tardio:1001'), { estado: 'pendiente', intentos: 2 });
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago tardío: se reembolsa']);
  assert.equal(await ejecutarReembolsos(t.env), 0);
  assert.deepEqual(reembolso('tardio:1001'), { estado: 'fallido', intentos: 3 });
  assert.deepEqual(pushes.slice(1), [{ titulo: 'Reembolso fallido', cuerpo: REEMBOLSO_FALLIDO(t.folio), ruta: `/avisos?ver=P-${t.folio}` }]);
  // La app sigue reintentando con su llave: un reembolso a mano más el reintento podría devolver dos veces. El correo dice lo mismo.
  assert.doesNotMatch(pushes[1].cuerpo, /se puede reembolsar a mano/i);
  assert.deepEqual(correosGerencia.filter((c) => c.subject === 'Reembolso fallido').map((c) => c.text), [REEMBOLSO_FALLIDO(t.folio)]);
  // Antes de 6 horas un fallido no se vuelve a mandar, y el cliente sigue a deber: `reembolsado` no se toca.
  assert.equal(await ejecutarReembolsos(t.env), 0);
  assert.equal(reembolsosMP.length, 3);
  assert.equal(pushes.length, 2);
  assert.equal(pagoDe().reembolsado, 25000);
  assert.equal(errores.some((e) => /4441112222|ana@ejemplo/.test(e)), false);
});

/** Hace `horas` que se tocó la fila por última vez. */
const tocadoHace = (id: string, horas: number) => db.prepare('update reembolsos_en_linea set actualizado_en = ? where id = ?')
  .run(new Date(Date.now() - horas * 3_600_000).toISOString(), id);
/** Un pedido vencido con su reembolso tardío ya `fallido` tras tres rechazos. */
async function conReembolsoFallido() {
  const t = await conReembolsoTardio();
  rechaza = () => true;
  await procesar(t, '1001');
  await ejecutarReembolsos(t.env);
  await ejecutarReembolsos(t.env);
  assert.deepEqual(reembolso('tardio:1001'), { estado: 'fallido', intentos: 3 });
  return t;
}

test('un fallido de menos de 6 horas no se reintenta; uno más viejo sí, con la misma llave, y queda hecho', async () => {
  const t = await conReembolsoFallido();
  rechaza = () => false;
  tocadoHace('tardio:1001', 5.9);
  assert.equal(await ejecutarReembolsos(t.env), 0);
  assert.equal(reembolsosMP.length, 3);
  tocadoHace('tardio:1001', 6.1);
  assert.equal(await ejecutarReembolsos(t.env), 1);
  assert.deepEqual(reembolsosMP.map((r) => r.llave), ['tardio:1001', 'tardio:1001', 'tardio:1001', 'tardio:1001']);
  assert.equal(reembolso('tardio:1001').estado, 'hecho');
  assert.equal(await ejecutarReembolsos(t.env), 0);
  assert.equal(reembolsosMP.length, 4);
  assert.equal(pagoDe().reembolsado, 25000);
});

test('el aviso de «Reembolso fallido» sale una sola vez aunque los reintentos lentos sigan fallando; los pendientes van primero', async () => {
  const t = await conReembolsoFallido();
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago tardío: se reembolsa', 'Reembolso fallido']);
  for (let i = 0; i < 3; i++) {
    tocadoHace('tardio:1001', 7);
    assert.equal(await ejecutarReembolsos(t.env), 0);
  }
  assert.equal(reembolsosMP.length, 6);
  assert.deepEqual(reembolso('tardio:1001'), { estado: 'fallido', intentos: 6 });
  assert.ok(Date.now() - Date.parse(db.prepare("select actualizado_en from reembolsos_en_linea where id = 'tardio:1001'").get()!.actualizado_en as string) < 60_000);
  await t.esperar();
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago tardío: se reembolsa', 'Reembolso fallido']);
  // Un pendiente sale antes que un fallido más viejo.
  rechaza = () => false;
  tocadoHace('tardio:1001', 7);
  pendiente('nuevo', 'X9', '2027-01-01T00:00:00Z');
  reembolsosMP = [];
  assert.equal(await ejecutarReembolsos(t.env), 2);
  assert.deepEqual(reembolsosMP.map((r) => r.llave), ['nuevo', 'tardio:1001']);
});

test('un aviso a gerencia llega por push y por correo a los dueños, sin datos del cliente; si un canal falla, el otro sale igual', async () => {
  const t = await conReembolsoTardio();
  assert.equal(await procesar(t, '1001'), 'reembolsado');
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago tardío: se reembolsa']);
  assert.deepEqual(correosGerencia.map((c) => [c.to, c.subject, c.text]), [[DUENO, 'Pago tardío: se reembolsa', pushes[0].cuerpo]]);
  assert.equal(correos.length, 1);   // el del cliente, aparte
  for (const texto of [...pushes.map((p) => p.cuerpo), ...correosGerencia.map((c) => c.text)])
    assert.doesNotMatch(texto, /4441112222|ana@ejemplo|Calle/);

  // El push falla (sin red hacia el servicio de push): el correo sale igual y procesarPago no lanza.
  const conRed = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).startsWith('https://push.prueba/')) throw new TypeError('sin red');
    return conRed(url as string, init);
  }) as typeof fetch;
  pushes = []; correosGerencia = [];
  enMP('1002');
  assert.equal(await procesar(t, '1002'), 'reembolsado');
  assert.deepEqual([pushes.length, correosGerencia.map((c) => c.subject)], [0, ['Pago duplicado: se reembolsa']]);
  globalThis.fetch = conRed;

  // El correo falla: el push sale igual.
  t.env.CORREO = { send: async () => { throw new Error('correo caído'); } } as never;
  enMP('1003');
  assert.equal(await procesar(t, '1003'), 'reembolsado');
  assert.deepEqual(pushes.map((p) => p.titulo), ['Pago duplicado: se reembolsa']);
  assert.equal(errores.some((e) => /4441112222|ana@ejemplo/.test(e)), false);
});

test('ejecutarReembolsos dos veces seguidas: la fila hecha no se vuelve a mandar', async () => {
  const t = await conReembolsoTardio();
  rechaza = () => true;
  await procesar(t, '1001');   // un intento fallido
  rechaza = () => false;
  assert.equal(await ejecutarReembolsos(t.env), 1);
  assert.equal(await ejecutarReembolsos(t.env), 0);
  assert.deepEqual(reembolsosMP.map((r) => r.llave), ['tardio:1001', 'tardio:1001']);   // el fallo y el que pasó
  assert.equal(reembolso('tardio:1001').estado, 'hecho');
});

test('dos corridas a la vez sobre el tercer fallo: un solo fallido y un solo aviso', async () => {
  const t = await conReembolsoTardio();
  rechaza = () => true;
  await procesar(t, '1001');
  db.prepare("update reembolsos_en_linea set intentos = 2 where id = 'tardio:1001'").run();
  pushes = [];
  assert.deepEqual(await Promise.all([ejecutarReembolsos(t.env), ejecutarReembolsos(t.env)]), [0, 0]);
  assert.deepEqual(reembolso('tardio:1001'), { estado: 'fallido', intentos: 3 });
  assert.deepEqual(pushes.map((p) => p.titulo), ['Reembolso fallido']);
});

test('una fila que falla no frena a las demás; salen las más viejas primero y 20 por corrida', async () => {
  const t = await conPedido();
  rechaza = (pago) => pago === 'X1';
  pendiente('a', 'X1', '2026-01-01T00:00:00Z');
  pendiente('b', 'X2', '2026-01-01T00:00:01Z');
  assert.equal(await ejecutarReembolsos(t.env), 1);
  assert.deepEqual([reembolso('a'), reembolso('b')], [{ estado: 'pendiente', intentos: 1 }, { estado: 'hecho', intentos: 0 }]);
  db.prepare("update reembolsos_en_linea set estado = 'hecho'").run();
  for (let i = 0; i < 22; i++) pendiente(`r${String(i).padStart(2, '0')}`, `Y${i}`, `2026-02-01T00:00:${String(i).padStart(2, '0')}Z`);
  assert.equal(await ejecutarReembolsos(t.env), 20);
  assert.deepEqual(db.prepare("select id from reembolsos_en_linea where estado = 'pendiente' order by id").all().map((f) => f.id), ['r20', 'r21']);
});

test('el cron ejecuta los reembolsos pendientes solo con Mercado Pago activo', async () => {
  const t = await conPedido();
  pendiente('a', 'X1', '2026-01-01T00:00:00Z');
  const cron = async (env: Env) => { await worker.scheduled!({ scheduledTime: Date.now() } as never, env, t.ctx as never); await t.esperar(); };
  await cron({ ...t.env, MP_ACCESS_TOKEN: '' });
  assert.deepEqual([reembolsosMP.length, reembolso('a')], [0, { estado: 'pendiente', intentos: 0 }]);
  await cron(t.env);
  assert.deepEqual([reembolsosMP.map((r) => r.llave), reembolso('a').estado], [['a'], 'hecho']);
});

/* ---------- aplicar el pago cuando todo está separado (R4, R5, R6, R12, R19) ---------- */

const SIN_VENCER = '9999-12-31T00:00:00.000Z';
const ED2 = 'b2222222-2222-4222-8222-222222222222';
const movimientos = () => db.prepare('select * from pedido_movimientos order by rowid').all().map((f) => ({ ...f })) as Record<string, any>[];
const pedidoCompleto = (id = ID) => ({ ...db.prepare('select * from pedidos where id = ?').get(id) as Record<string, any> });

/**
 * Compra `cuerpo` (por omisión la de Ana: ED-000001, $250, recoge en Soledad) y deja su pago aprobado (`por_confirmar`). `antes` corre
 * con la tienda ya montada (para poner más piezas a la venta). `separar` es el toque de Avisos, por la ruta, como lo hace piso.
 */
async function pagado(cuerpo: Record<string, unknown> = ANA, antes = () => {}) {
  const t = montar();
  ({ db, comprarCon: comprar } = t);
  antes();
  await conPush(t);
  mpDeMentira();
  const r = await comprar(cuerpo);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  enMP('1001', { external_reference: cuerpo.id, transaction_amount: pagoDe(String(cuerpo.id)).esperado / 100 });
  assert.equal(await procesar(t, '1001'), 'por_confirmar');
  assert.deepEqual(errores, [], errores.join('\n'));   // sin esto un push fallido aquí pasaría inadvertido
  pushes = []; correos = [];
  const folio = r.cuerpo.folio as number;
  const separar = async (producto = PRODUCTO) => { const s = await t.pedir(`/api/avisos/pedidos/${folio}/${producto}/separar`, {}); await t.esperar(); return s; };
  const faltante = async (producto = PRODUCTO) => { const s = await t.pedir(`/api/avisos/pedidos/${folio}/${producto}/faltante`, {}); await t.esperar(); return s; };
  return { ...t, folio, separar, faltante };
}
/** ED-000002, $100, a la venta en línea en Soledad. */
const segundaPieza = () => db.prepare(`insert into productos (id, codigo, nombre, precio, stock, estado_analisis, foto_key, semana_ingreso, creado_en, actualizado_en)
  values (?, 'ED-000002', 'Lámpara', 10000, 5, 'listo', 'fotos/x.jpg', 'S40', '', '')`).run(ED2);

test('separar la última pieza aplica el pago: saldo = total, abono tarjeta en caja en-linea, pago aplicado', async () => {
  const t = await pagado({ ...ANA, codigos: ['ED-000001', 'ED-000002'] }, segundaPieza);
  // La primera pieza: la respuesta de siempre y nada de dinero todavía (R4).
  const una = await t.separar();
  assert.deepEqual([una.status, una.cuerpo], [200, { ok: true }]);
  assert.deepEqual([pagoDe().estado, pedidoDe().saldo, movimientos().length], ['por_confirmar', 0, 0]);
  // La última: la misma respuesta, y el neto entra al libro una vez (R5).
  const otra = await t.separar(ED2);
  assert.deepEqual([otra.status, otra.cuerpo], [200, { ok: true }]);
  const g = pagoDe();
  assert.equal(g.estado, 'aplicado');
  assert.ok(g.aplicado_en);
  const p = pedidoCompleto();
  assert.deepEqual([p.estado, p.saldo, p.vence_en, p.saldo_vence_en, p.liquidado_en], ['apartado', 35000, SIN_VENCER, SIN_VENCER, null]);
  const [m, ...mas] = movimientos();
  assert.equal(mas.length, 0);
  assert.equal(CAJA_EN_LINEA, 'en-linea');
  assert.deepEqual([m.pedido_id, m.tipo, m.importe, m.forma_pago, m.caja, m.autor, m.corte_id], [ID, 'abono', 35000, 'tarjeta', 'en-linea', 'en-linea', null]);
  assert.deepEqual(JSON.parse(m.solicitud), { folio: t.folio, tipo: 'abono', importe: 35000, formaPago: 'tarjeta', caja: 'en-linea' });
  assert.deepEqual(JSON.parse(m.respuesta), { movimiento_id: m.id, pedido_id: ID, folio: t.folio, saldo: 35000, faltante: 0,
    liquidado_en: null, viernes_envio: null, excedente_transferencia: 0 });

  // La misma forma que un abono de la caja (moverPaquete): mismas columnas llenas y mismas llaves en su JSON.
  const portal = await apartarPortal(new Request('https://dolarones.prueba/api/portal/apartar', { method: 'POST',
    body: JSON.stringify({ id: crypto.randomUUID(), codigo: 'ED-000001', entrega: 'tienda' }) }) as never, t.env, t.ctx as never, SOCIA);
  const folioPortal = ((await portal.json()) as { pedido: { folio: number } }).pedido.folio;
  await t.esperar();   // el aviso del apartado va en waitUntil: si queda suelto, llega al dispositivo de la prueba siguiente y no lo descifra
  pushes = [];   // el del control es legítimo; lo que se afirma abajo es que aplicar el pago no avisa
  const abono = await t.pedir(`/api/pedidos/${folioPortal}/abonos`, { id: crypto.randomUUID(), importe: 1000, forma_pago: 'tarjeta', caja: 'Caja 1' });
  assert.equal(abono.status, 200, JSON.stringify(abono.cuerpo));
  const caja = movimientos()[1];
  assert.deepEqual(Object.keys(m).filter((k) => m[k] !== null), Object.keys(caja).filter((k) => caja[k] !== null));
  for (const k of ['solicitud', 'respuesta']) assert.deepEqual(Object.keys(JSON.parse(m[k])), Object.keys(JSON.parse(caja[k])), k);

  // Pedidos: nada por cobrar, y «Ver pagos» lo muestra.
  const leido = (await t.pedir(`/api/pedidos/${t.folio}`, undefined, 'GET')).cuerpo.pedido;
  assert.deepEqual([leido.faltante, leido.pagos.length, leido.pagos[0].importe, leido.pagos[0].caja], [0, 1, 35000, 'en-linea']);
  assert.deepEqual(pushes, []);
});

test('con una pieza sin separar no aplica nada', async () => {
  const t = await pagado({ ...ANA, codigos: ['ED-000001', 'ED-000002'] }, segundaPieza);
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  assert.equal(await aplicarSiCompleto(t.env, t.ctx as never, ID), false);
  await t.esperar();
  assert.deepEqual([pagoDe().estado, pagoDe().aplicado_en, pedidoDe().saldo, movimientos().length], ['por_confirmar', null, 0, 0]);
  assert.deepEqual([pushes, errores], [[], []]);
  // Un pedido que no existe (o que no es en línea): tampoco.
  assert.equal(await aplicarSiCompleto(t.env, t.ctx as never, crypto.randomUUID()), false);
});

test('aplicarSiCompleto dos veces: un solo abono', async () => {
  const t = await pagado();
  assert.equal(await marcarRenglon(t.env, t.folio, PRODUCTO, 'separar', DUENO, ''), 'ok');   // separada sin pasar por la ruta
  // Dos a la vez (las dos leen antes de que la otra escriba): la guarda del batch deja pasar una.
  const dos = await Promise.all([aplicarSiCompleto(t.env, t.ctx as never, ID), aplicarSiCompleto(t.env, t.ctx as never, ID)]);
  assert.deepEqual(dos.sort(), [false, true]);
  assert.equal(await aplicarSiCompleto(t.env, t.ctx as never, ID), false);
  await t.esperar();
  assert.equal(movimientos().length, 1);
  assert.deepEqual([pedidoDe().saldo, pagoDe().estado], [25000, 'aplicado']);
  assert.deepEqual([errores, pushes], [[], []]);   // una carrera perdida no es una falla
});

test('neto distinto del total: no aplica y avisa a gerencia una vez; una falla inesperada avisa y no cambia la respuesta de separar', async () => {
  const t = await pagado();
  db.prepare('update pagos_en_linea set reembolsado = 5000 where pedido_id = ?').run(ID);
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  assert.deepEqual([pagoDe().estado, pedidoDe().saldo, movimientos().length], ['por_confirmar', 0, 0]);
  assert.deepEqual(pushes, [{ titulo: 'Pago en línea que no cuadra',
    cuerpo: `El pedido P-${t.folio} tiene $200.00 pagados en línea y suma $250.00. No se aplicó: revísalo.`, ruta: `/avisos?ver=P-${t.folio}` }]);

  // D1 falla al escribir: false, una línea fija en el log sin datos del cliente, aviso a gerencia con el folio (el cron reintenta), y la
  // marca de Avisos responde igual.
  db.prepare('update pagos_en_linea set reembolsado = 0 where pedido_id = ?').run(ID);
  db.prepare('update pedido_lineas set separada_en = null where pedido_id = ?').run(ID);
  pushes = [];
  const batch = t.env.DB.batch.bind(t.env.DB);
  t.env.DB.batch = (async (s: D1PreparedStatement[]) => s.length === 1 ? batch(s) : Promise.reject(new Error('D1 caída 4441112222 ana@ejemplo.mx'))) as never;
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  assert.deepEqual([pagoDe().estado, pedidoDe().saldo, movimientos().length], ['por_confirmar', 0, 0]);
  assert.deepEqual(errores, [JSON.stringify({ mensaje: 'aplicar pago en línea fallido', tipo: 'Error' })]);
  assert.deepEqual(pushes, [{ titulo: 'Pago en línea sin registrar', cuerpo: `No se pudo registrar el pago del pedido P-${t.folio} con sus piezas separadas. `
    + 'Se reintenta solo cada 15 minutos; si sigue, revísalo.', ruta: `/avisos?ver=P-${t.folio}` }]);
  // Volver a tocar «Separar» ya no lo aplica (la pieza ya está separada: 409): lo recoge el cron.
  t.env.DB.batch = batch as never;
  errores.length = 0; pushes = [];
  assert.equal((await t.separar()).status, 409);
  assert.deepEqual([pagoDe().estado, movimientos().length], ['por_confirmar', 0]);
  assert.equal(await aplicarPendientes(t.env, t.ctx as never), 1);
  assert.deepEqual([pagoDe().estado, pedidoDe().saldo, movimientos().length], ['aplicado', 25000, 1]);
});

test('la guarda del batch compara el neto con las líneas de ahora: una línea que cambia tras la lectura no aplica', async () => {
  const t = await pagado();
  assert.equal(await marcarRenglon(t.env, t.folio, PRODUCTO, 'separar', DUENO, ''), 'ok');
  const batch = t.env.DB.batch.bind(t.env.DB);
  t.env.DB.batch = (async (s: D1PreparedStatement[]) => {
    db.prepare('update pedido_lineas set precio = 20000 where pedido_id = ?').run(ID);   // entre la lectura y el batch
    return batch(s);
  }) as never;
  assert.equal(await aplicarSiCompleto(t.env, t.ctx as never, ID), false);
  await t.esperar();
  assert.deepEqual([pagoDe().estado, pedidoDe().saldo, movimientos().length], ['por_confirmar', 0, 0]);
  assert.deepEqual([errores, pushes], [[], []]);   // la guarda no es una falla
});

test('cron: aplica los por_confirmar con todo separado, los más viejos primero; uno que falla no frena a los demás; solo con MP activo', async () => {
  const t = await pagado(ANA, segundaPieza);
  const ID2 = crypto.randomUUID();
  const r = await comprar({ id: ID2, codigos: ['ED-000002'], entrega: 'tienda', nombre: 'Bety', telefono: '4443334444', correo: 'bety@ejemplo.mx' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  enMP('1002', { external_reference: ID2, transaction_amount: 100 });
  assert.equal(await procesar(t, '1002'), 'por_confirmar');
  db.prepare("update pagos_en_linea set aprobado_en = '2026-01-01T00:00:00.000Z' where pedido_id = ?").run(ID2);   // el más viejo
  // Una tercera, sin separar, no se toma.
  assert.equal(await marcarRenglon(t.env, t.folio, PRODUCTO, 'separar', DUENO, ''), 'ok');
  assert.equal(await marcarRenglon(t.env, r.cuerpo.folio, ED2, 'separar', DUENO, ''), 'ok');
  pushes = []; correos = [];

  // La primera escritura (la del más viejo) falla: el de Ana se aplica igual.
  const batch = t.env.DB.batch.bind(t.env.DB);
  let fallas = 1;
  t.env.DB.batch = (async (s: D1PreparedStatement[]) => s.length > 1 && fallas-- > 0 ? Promise.reject(new Error('D1 caída')) : batch(s)) as never;
  assert.equal(await aplicarPendientes(t.env, t.ctx as never), 1);
  await t.esperar();
  assert.deepEqual([pagoDe(ID2).estado, pagoDe().estado], ['por_confirmar', 'aplicado']);
  assert.equal(pushes.length, 1);
  t.env.DB.batch = batch as never;
  errores.length = 0; pushes = [];

  // El cron: nada sin Mercado Pago activo; con él, el que faltaba.
  const cron = async (env: Env) => { await worker.scheduled!({ scheduledTime: Date.now() } as never, env, t.ctx as never); await t.esperar(); };
  await cron({ ...t.env, MP_ACCESS_TOKEN: '' });
  assert.equal(pagoDe(ID2).estado, 'por_confirmar');
  await cron(t.env);
  assert.deepEqual([pagoDe(ID2).estado, pedidoDe(ID2).saldo], ['aplicado', 10000]);
  assert.equal(movimientos().length, 2);
  assert.equal(await aplicarPendientes(t.env, t.ctx as never), 0);
});

/* ---------- el personal no toca un pedido en línea sin pago aplicado ---------- */

const POR_CONFIRMAR = 'Este pedido se pagó en línea y aún no se confirma. Separa sus piezas en Avisos.';
const SIN_PAGAR = 'Este pedido en línea aún no está pagado.';
const cobrar = (t: Awaited<ReturnType<typeof pagado>>, anticipo: number, efectivo: number) => t.pedir('/api/ventas', { id: crypto.randomUUID(),
  lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo, caja: 'Caja 1', pedido_id: ID, anticipo });
const abonar = (t: Awaited<ReturnType<typeof pagado>>) => t.pedir(`/api/pedidos/${t.folio}/abonos`,
  { id: crypto.randomUUID(), importe: 1000, forma_pago: 'tarjeta', caja: 'Caja 1' });
const cancelar = (t: Awaited<ReturnType<typeof pagado>>) => t.pedir(`/api/pedidos/${t.folio}/cancelar`, {});
const foto = () => ({ pedido: { ...pedidoCompleto() }, pago: { ...pagoDe() }, stock: stock(), ventas: db.prepare('select count(*) as n from ventas').get(),
  movimientos: movimientos().length });

test('por_confirmar: cobrarlo en caja, abonarle o cancelarlo desde Pedidos → 409 y nada cambia', async () => {
  const t = await pagado();
  const antes = foto();
  for (const r of [await cobrar(t, 0, 25000), await abonar(t), await cancelar(t)])
    assert.deepEqual([r.status, r.cuerpo.error], [409, POR_CONFIRMAR]);
  await t.esperar();
  assert.deepEqual(foto(), antes);
  assert.deepEqual(pedidoDe().estado, 'apartado');
});

test('creado (sin pagar): las mismas tres → 409 «aún no está pagado»', async () => {
  const t = await conPedido();
  const antes = foto();
  for (const r of [await cobrar(t as never, 0, 25000), await abonar(t as never), await cancelar(t as never)])
    assert.deepEqual([r.status, r.cuerpo.error], [409, SIN_PAGAR]);
  assert.deepEqual(foto(), antes);
});

test('aplicado: el abono sigue la regla de cualquier apartado', async () => {
  const t = await pagado();
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  // Ya pagado completo: un abono más pasa de lo que falta, como en cualquier apartado liquidado.
  const a = await abonar(t);
  assert.equal(a.status, 400);
  assert.equal(a.cuerpo.error, 'El abono no puede pasar de lo que falta por pagar.');
});

test('aplicado: «Cancelar apartado» (saldo a favor) ya no cancela un pedido pagado en línea, ni a la caja ni a gerencia: 409 y nada cambia', async () => {
  const t = await pagado(ANA, () => db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    ('cajerosoledad@prueba.mx', 'Cajero Soledad', 'cajero', 1, '', '', '')`).run());
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const antes = foto();
  for (const correo of ['cajerosoledad@prueba.mx', DUENO]) {
    como(correo);
    const c = await cancelar(t);
    assert.deepEqual([c.status, c.cuerpo.error], [409, 'Este pedido se pagó en línea. Gerencia lo cancela con «Cancelar y reembolsar».'], correo);
    await t.esperar();
    assert.deepEqual(foto(), antes);
  }
});

test('aplicado: se cobra en caja', async () => {
  const t = await pagado();
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  const v = await cobrar(t, 25000, 0);
  assert.equal(v.status, 201, JSON.stringify(v.cuerpo));
  assert.deepEqual({ ...pedidoDe() }, { estado: 'vendido', saldo: 0, liquidado_en: null });
});

test('la regla también va en el SQL del batch: si el pago deja de estar aplicado entre la lectura y la escritura, no se cobra', async () => {
  const t = await pagado();
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  const batch = t.env.DB.batch.bind(t.env.DB);
  t.env.DB.batch = (async (s: D1PreparedStatement[]) => {
    db.prepare("update pagos_en_linea set estado = 'por_confirmar' where pedido_id = ?").run(ID);
    return batch(s);
  }) as never;
  const antes = { ...foto(), pago: { ...pagoDe(), estado: 'por_confirmar' } };
  const v = await cobrar(t, 25000, 0);
  assert.equal(v.status, 409, JSON.stringify(v.cuerpo));
  // (Cancelar ya no llega al batch con un pedido en línea: lo rechaza antes, con o sin pago aplicado.)
  assert.deepEqual(foto(), antes);
});

test('envío: al aplicar queda vendido y liquidado con su ticket, al precio pagado', async () => {
  const t = await pagado({ ...ANA, entrega: 'envio', direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000' });
  db.prepare('update productos set precio = 30000 where id = ?').run(PRODUCTO);   // el catálogo cambia después del pago
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  const p = pedidoCompleto();
  assert.equal(p.estado, 'vendido');
  assert.equal(p.saldo, 0);
  assert.ok(p.liquidado_en);
  const v = { ...db.prepare('select * from ventas where id = ?').get(p.venta_id) as Record<string, any> };
  assert.deepEqual([v.total, v.forma_pago, v.caja, v.cajero, v.anticipo, v.pedido_id, v.tienda, v.creado_en, v.corte_id],
    [34900, 'tarjeta', 'en-linea', 'en-linea', 34900, ID, 'soledad', p.liquidado_en, null]);
  assert.deepEqual(db.prepare('select codigo, precio, cantidad from venta_lineas where venta_id = ? order by codigo').all(v.id).map((f) => ({ ...f })),
    [{ codigo: 'ED-000001', precio: 25000, cantidad: 1 }, { codigo: 'ENVIO', precio: 9900, cantidad: 1 }]);
  const [m] = movimientos();
  assert.equal(m.id, v.id);   // como moverPaquete: el ticket lleva el id del abono que lo liquidó
  assert.deepEqual([m.importe, JSON.parse(m.respuesta).saldo, JSON.parse(m.respuesta).liquidado_en], [34900, 0, p.liquidado_en]);
  assert.ok(JSON.parse(m.respuesta).viernes_envio);
  assert.equal(pagoDe().estado, 'aplicado');
  assert.equal(stock(), 49);
  // Entra a la lista de envíos por mandar, como hoy.
  const lista = (await t.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos as { folio: number; estado: string }[];
  assert.deepEqual(lista.filter((x) => x.folio === t.folio).map((x) => x.estado), ['vendido']);
});

test('recoger: el precio de catálogo sube después del pago y la caja cobra lo pagado; el saldo cubre el total', async () => {
  const t = await pagado();
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  db.prepare('update productos set precio = 30000 where id = ?').run(PRODUCTO);
  const leido = (await t.pedir(`/api/pedidos/${t.folio}`, undefined, 'GET')).cuerpo.pedido;
  assert.deepEqual([leido.lineas[0].precio, leido.subtotal, leido.saldo, leido.faltante], [25000, 25000, 25000, 0]);
  const id = crypto.randomUUID();
  const v = await t.pedir('/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 0,
    caja: 'Caja 1', pedido_id: ID, anticipo: 25000 });
  assert.equal(v.status, 201, JSON.stringify(v.cuerpo));
  assert.deepEqual([v.cuerpo.total, v.cuerpo.cambio], [25000, 0]);
  assert.equal((db.prepare('select precio from venta_lineas where venta_id = ?').get(id) as { precio: number }).precio, 25000);
  assert.deepEqual({ ...pedidoDe() }, { estado: 'vendido', saldo: 0, liquidado_en: null });
  // Control: un apartado del portal para recoger sigue al precio de catálogo del día.
  const portal = await apartarPortal(new Request('https://dolarones.prueba/api/portal/apartar', { method: 'POST',
    body: JSON.stringify({ id: crypto.randomUUID(), codigo: 'ED-000001', entrega: 'tienda' }) }) as never, t.env, t.ctx as never, SOCIA);
  const folioPortal = ((await portal.json()) as { pedido: { folio: number } }).pedido.folio;
  await t.esperar();   // el aviso del apartado va en waitUntil: si queda suelto, llega al dispositivo de la prueba siguiente y no lo descifra
  db.prepare('update productos set precio = 32000 where id = ?').run(PRODUCTO);
  assert.equal((await t.pedir(`/api/pedidos/${folioPortal}`, undefined, 'GET')).cuerpo.pedido.lineas[0].precio, 32000);
});

test('el abono en-linea no entra al corte de ninguna caja y en Reportes sale como «en línea»', async () => {
  const t = await pagado({ ...ANA, entrega: 'envio', direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000' });
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  // El corte del día de la caja (GET /api/ventas): ni el abono ni el ticket del envío.
  const hoy = (await t.pedir('/api/ventas', undefined, 'GET')).cuerpo as { total: number; piezas: number; por_forma_pago: { forma_pago: string; tickets: number }[] };
  assert.deepEqual([hoy.total, hoy.piezas, hoy.por_forma_pago.reduce((s, f) => s + f.tickets, 0)], [0, 0, 0]);
  assert.equal(hoy.por_forma_pago.some((f) => f.forma_pago === 'tarjeta'), false);
  // Un corte en cada caja de cada tienda (el código real de corte.ts): ninguno toma el abono ni el ticket.
  for (const [clave, { cajas }] of Object.entries(TIENDAS)) {
    db.prepare('update usuarios set tienda = ? where correo = ?').run(clave, DUENO);
    for (const caja of cajas) {
      const c = await t.pedir('/api/cortes', { id: crypto.randomUUID(), caja, efectivo_contado: 0, sin_efectivo: true, tarjeta_terminal: 0 });
      assert.equal(c.status, 201, `${caja}: ${JSON.stringify(c.cuerpo)}`);
      assert.deepEqual([c.cuerpo.tickets, c.cuerpo.tarjeta_sistema, c.cuerpo.efectivo_ventas, c.cuerpo.transferencias], [0, 0, 0, 0], caja);
    }
  }
  // La caja virtual no se puede cortar.
  assert.equal((await t.pedir('/api/cortes', { id: crypto.randomUUID(), caja: CAJA_EN_LINEA, efectivo_contado: 0, sin_efectivo: true, tarjeta_terminal: 0 })).status, 400);
  assert.equal(movimientos()[0].corte_id, null);
  assert.equal((db.prepare('select corte_id from ventas where pedido_id = ?').get(ID) as { corte_id: string | null }).corte_id, null);

  // Reportes: el dinero sale como «en línea», aparte de «tarjeta», y las formas suman lo vendido (nada doble ni perdido).
  db.prepare("update usuarios set tienda = '' where correo = ?").run(DUENO);
  const r = (await t.pedir('/api/reportes?dias=1', undefined, 'GET')).cuerpo;
  const forma = (f: string) => (r.por_forma_pago as { forma_pago: string; total: number }[]).find((x) => x.forma_pago === f)?.total ?? 0;
  assert.deepEqual([forma('en línea'), forma('tarjeta')], [34900, 0]);
  assert.equal((r.por_forma_pago as { total: number }[]).reduce((s, x) => s + x.total, 0), r.resumen.total);
  assert.equal(r.resumen.total, 34900);
});

test('pieza en otra sucursal: tras aplicar aparece en por_mandar (ya tiene dinero registrado)', async () => {
  const t = await pagado({ ...ANA, recoge_en: 'salk' });   // la pieza está en Soledad y se recoge en Salk
  assert.equal(await marcarRenglon(t.env, t.folio, PRODUCTO, 'separar', DUENO, ''), 'ok');
  assert.deepEqual((await avisosDePedidos(t.env, ['soledad'])).por_mandar, []);   // por confirmar: no se manda todavía
  assert.equal(await aplicarSiCompleto(t.env, t.ctx as never, ID), true);
  const mandar = (await avisosDePedidos(t.env, ['soledad'])).por_mandar;
  assert.deepEqual(mandar.map((a) => [a.folio, a.codigo, a.recoge_en]), [[t.folio, 'ED-000001', 'salk']]);
});

test('un pedido aplicado se cobra en caja 40 días después: el saldo no venció', async (c) => {
  const t = await pagado();
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  c.mock.timers.enable({ apis: ['Date'], now: Date.now() + 40 * 86_400_000 });
  assert.equal(await vencerPedidos(t.env), 0);
  assert.equal(pedidoDe().estado, 'apartado');
  const v = await t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 0,
    caja: 'Caja 1', pedido_id: ID, anticipo: 25000 });
  assert.equal(v.status, 201, JSON.stringify(v.cuerpo));
  assert.deepEqual({ ...pedidoDe() }, { estado: 'vendido', saldo: 0, liquidado_en: null });
});

/* ---------- «No la encuentro» (R5, R7, R11, Review Focus 4) ---------- */

const DOS = { ...ANA, codigos: ['ED-000001', 'ED-000002'] };
const ENVIO = { ...ANA, entrega: 'envio', direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000' };
const stockDe = (id: string) => (db.prepare('select stock from productos where id = ?').get(id) as { stock: number }).stock;
const lineas = (id = ID) => db.prepare('select producto_id from pedido_lineas where pedido_id = ? order by producto_id').all(id).map((f) => f.producto_id);
const ajustes = () => db.prepare(`select producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, tienda from conteo_ajustes
  where motivo = 'no encontrada' order by rowid`).all().map((f) => ({ ...f }));
const reembolsosFaltante = () => db.prepare(`select id, producto_id, nombre, importe, pago_id, estado, pedido_por from reembolsos_en_linea
  where motivo = 'faltante' order by rowid`).all().map((f) => ({ ...f })) as Record<string, any>[];
const YA = 'Alguien más ya lo marcó, o ya no aplica. Recarga la lista.';

test('falta 1 de 2: reembolso por su precio, renglón fuera, existencia sigue descontada, ajuste «no encontrada» a nombre de quien la reportó', async () => {
  const t = await pagado(DOS, segundaPieza);
  const revision = pedidoCompleto().revision;
  assert.deepEqual([stockDe(PRODUCTO), stockDe(ED2)], [49, 4]);
  // En Avisos sale marcada como pagada en línea, con el WhatsApp del cliente.
  const antes = (await avisosDePedidos(t.env, ['soledad'])).por_separar;
  assert.deepEqual(antes.map((a) => [a.codigo, a.en_linea, a.telefono]), [['ED-000002', true, '4441112222'], ['ED-000001', true, '4441112222']]);

  const r = await t.faltante(ED2);
  assert.deepEqual([r.status, r.cuerpo], [200, { ok: true }]);
  const [f, ...mas] = reembolsosFaltante();
  assert.equal(mas.length, 0);
  assert.match(f.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual({ ...f, id: '' }, { id: '', producto_id: ED2, nombre: 'Lámpara', importe: 10000, pago_id: '1001', estado: 'hecho', pedido_por: DUENO });
  assert.deepEqual(reembolsosMP, [{ pago: '1001', importe: 100, llave: f.id }]);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pagado, g.reembolsado], ['por_confirmar', 35000, 10000]);
  // La pieza sale del pedido y no vuelve a la venta (R11): la existencia no se toca; el ajuste deja el rastro de la pérdida.
  assert.deepEqual(lineas(), [PRODUCTO]);
  assert.deepEqual([stockDe(PRODUCTO), stockDe(ED2)], [49, 4]);
  assert.deepEqual(ajustes(), [{ producto_id: ED2, codigo: 'ED-000002', nombre: 'Lámpara', motivo: 'no encontrada', cantidad: 1, antes: 5, despues: 4,
    ajustado_por: DUENO, tienda: 'soledad' }]);
  const p = pedidoCompleto();
  assert.deepEqual([p.estado, p.saldo, p.revision], ['apartado', 0, revision + 1]);
  assert.equal(movimientos().length, 0);
  // Gerencia sabe quién la reportó; el cliente, cuánto se le devuelve y en cuánto queda su pedido.
  assert.deepEqual(pushes, [{ titulo: 'Pieza no encontrada', cuerpo: `P-${t.folio}: Lámpara (ED-000002) no se encontró. La reportó ${DUENO}.`, ruta: `/avisos?ver=P-${t.folio}` }]);
  assert.equal(correos.length, 1);
  assert.equal(correos[0].to, 'ana@ejemplo.mx');
  assert.equal(correos[0].subject, `Una pieza de tu pedido P-${t.folio} no está`);
  for (const debe of ['Lámpara', 'Vamos a reembolsarte $100.00 a la misma tarjeta.', 'Tu pedido queda en $250.00', `https://dolarones.prueba/pedido/${g.clave}`])
    assert.ok(correos[0].text.includes(debe), debe);
  assert.deepEqual((await avisosDePedidos(t.env, ['soledad'])).por_separar.map((a) => a.codigo), ['ED-000001']);
  assert.deepEqual(errores, [], errores.join('\n'));
});

test('falta 1 de 2 y la otra ya estaba separada: se aplica el neto y el pedido queda pagado', async () => {
  const t = await pagado(DOS, segundaPieza);
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  assert.equal(pagoDe().estado, 'por_confirmar');
  assert.deepEqual((await t.faltante(ED2)).cuerpo, { ok: true });
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pagado, g.reembolsado], ['aplicado', 35000, 10000]);
  const [m, ...mas] = movimientos();
  assert.equal(mas.length, 0);
  assert.deepEqual([m.importe, m.caja, pedidoDe().saldo, pedidoDe().estado], [25000, 'en-linea', 25000, 'apartado']);
  assert.deepEqual(pushes.map((x) => x.titulo), ['Pieza no encontrada']);   // el neto cuadra: sin «no cuadra»
});

test('falta la única pieza de un envío: reembolso de precio + envío, pedido cancelado, pago reembolsado', async () => {
  const t = await pagado(ENVIO);
  assert.equal(pagoDe().pagado, 34900);
  assert.deepEqual((await t.faltante()).cuerpo, { ok: true });
  assert.deepEqual(reembolsosFaltante().map((r) => [r.producto_id, r.importe, r.estado]), [[PRODUCTO, 34900, 'hecho']]);
  assert.deepEqual(reembolsosMP.map((r) => r.importe), [349]);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pagado, g.reembolsado], ['reembolsado', 34900, 34900]);
  const p = pedidoCompleto();
  assert.deepEqual([p.estado, p.saldo, p.liquidado_en, p.venta_id], ['cancelado', 0, null, null]);
  assert.deepEqual(lineas(), []);
  assert.equal(stock(), 49);   // no vuelve a la venta
  assert.deepEqual(ajustes().map((a) => [a.antes, a.despues]), [[50, 49]]);
  assert.equal(movimientos().length, 0);
  // Sin nada que quede, el correo dice que se canceló y se devolvió todo (no «Tu pedido queda en $0.00»).
  assert.ok(correos[0].text.includes('cancelamos tu pedido') && correos[0].text.includes('$349.00'), correos[0].text);
  assert.equal(correos[0].text.includes('queda en'), false, correos[0].text);
  // Nada queda por regresar al piso ni por separar, y el cron no lo toca.
  const listas = await avisosDePedidos(t.env, ['soledad']);
  assert.deepEqual([listas.por_separar, listas.por_regresar], [[], []]);
  assert.equal(await aplicarPendientes(t.env, t.ctx as never), 0);
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 8 * 86_400_000)), 0);
  assert.equal(stock(), 49);
});

test('pedido de $1,050 con envío gratis: falta una de $100 y el envío sigue en $0', async () => {
  const t = await pagado({ ...ENVIO, codigos: ['ED-000001', 'ED-000002'] }, () => {
    segundaPieza();
    db.prepare('update productos set precio = 95000 where id = ?').run(PRODUCTO);
  });
  assert.deepEqual([pagoDe().pagado, pedidoCompleto().envio], [105000, 0]);
  assert.deepEqual((await t.faltante(ED2)).cuerpo, { ok: true });
  assert.deepEqual(reembolsosFaltante().map((r) => r.importe), [10000]);
  assert.equal(pedidoCompleto().envio, 0);   // R7: bajó de $1,000 y el envío sigue gratis
  assert.ok(correos[0].text.includes('Tu pedido queda en $950.00'), correos[0].text);
  // Al separar la que queda se aplica el neto ($950) y el paquete queda liquidado sin cobrar envío.
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  const p = pedidoCompleto();
  assert.deepEqual([pagoDe().estado, p.estado, p.envio], ['aplicado', 'vendido', 0]);
  const v = db.prepare('select total from ventas where id = ?').get(p.venta_id) as { total: number };
  assert.equal(v.total, 95000);
  assert.deepEqual(db.prepare("select codigo from venta_lineas where venta_id = ? and codigo = 'ENVIO'").all(p.venta_id), []);
});

test('faltante dos veces sobre el mismo renglón: la segunda responde «ya» y hay un solo reembolso', async () => {
  const t = await pagado(DOS, segundaPieza);
  assert.equal((await t.faltante(ED2)).status, 200);
  const otra = await t.faltante(ED2);
  assert.deepEqual([otra.status, otra.cuerpo.error], [409, YA]);
  assert.equal(reembolsosFaltante().length, 1);
  assert.equal(ajustes().length, 1);
  assert.equal(pagoDe().reembolsado, 10000);
  assert.deepEqual(pushes.map((x) => x.titulo), ['Pieza no encontrada']);
  assert.equal(correos.length, 1);
  // Dos a la vez sobre la que queda (ya es la última): un solo reembolso, por lo que queda del pago, y nunca más de lo pagado.
  pushes = []; correos = [];
  const dos = await Promise.all([marcarFaltante(t.env, t.ctx as never, t.folio, PRODUCTO, DUENO, ''), marcarFaltante(t.env, t.ctx as never, t.folio, PRODUCTO, DUENO, '')]);
  await t.esperar();
  assert.deepEqual(dos.sort(), ['ok', 'ya']);
  assert.deepEqual(reembolsosFaltante().map((r) => r.importe), [10000, 25000]);
  assert.deepEqual([pagoDe().estado, pagoDe().reembolsado, pedidoDe().estado], ['reembolsado', 35000, 'cancelado']);
  assert.deepEqual([pushes.length, correos.length], [1, 1]);
  assert.equal(stock(), 49);
  assert.deepEqual(errores, [], errores.join('\n'));
});

test('dos faltantes a la vez sobre las dos piezas: la que termina segunda reembolsa lo que queda (con el envío) y cancela', async () => {
  const t = await pagado({ ...ENVIO, codigos: ['ED-000001', 'ED-000002'] }, segundaPieza);
  assert.equal(pagoDe().pagado, 44900);
  const dos = await Promise.all([marcarFaltante(t.env, t.ctx as never, t.folio, PRODUCTO, DUENO, ''), marcarFaltante(t.env, t.ctx as never, t.folio, ED2, DUENO, '')]);
  await t.esperar();
  assert.deepEqual(dos, ['ok', 'ok']);
  assert.deepEqual(reembolsosFaltante().map((r) => [r.producto_id, r.importe]), [[PRODUCTO, 25000], [ED2, 19900]]);
  assert.deepEqual([pagoDe().estado, pagoDe().reembolsado, pedidoDe().estado], ['reembolsado', 44900, 'cancelado']);
  assert.deepEqual(errores, [], errores.join('\n'));
});

test('separar y faltante a la vez sobre el mismo renglón: gana una sola; nunca hay reembolso de una pieza separada', async () => {
  // «Separar» entra entre la lectura de «No la encuentro» y su batch: la pieza queda separada y no hay reembolso.
  {
    const t = await pagado();
    const batch = t.env.DB.batch.bind(t.env.DB);
    let separada: string | null = null;
    t.env.DB.batch = (async (s: D1PreparedStatement[]) => {
      if (separada === null) { t.env.DB.batch = batch as never; separada = await marcarRenglon(t.env, t.folio, PRODUCTO, 'separar', DUENO, ''); }
      return batch(s);
    }) as never;
    assert.equal(await marcarFaltante(t.env, t.ctx as never, t.folio, PRODUCTO, DUENO, ''), 'ya');
    await t.esperar();
    assert.equal(separada, 'ok');
    assert.deepEqual([reembolsosFaltante(), ajustes(), reembolsosMP, pushes, correos], [[], [], [], [], []]);
    assert.deepEqual([pagoDe().reembolsado, pagoDe().estado, pedidoDe().estado, lineas()], [0, 'por_confirmar', 'apartado', [PRODUCTO]]);
    assert.ok((db.prepare('select separada_en from pedido_lineas where pedido_id = ?').get(ID) as { separada_en: string | null }).separada_en);
  }
  // Al revés: «No la encuentro» entra entre la lectura de «Separar» y su batch: separar ya no encuentra el renglón.
  {
    const t = await pagado();
    const batch = t.env.DB.batch.bind(t.env.DB);
    let faltante: string | null = null;
    t.env.DB.batch = (async (s: D1PreparedStatement[]) => {
      if (faltante === null) { t.env.DB.batch = batch as never; faltante = await marcarFaltante(t.env, t.ctx as never, t.folio, PRODUCTO, DUENO, ''); }
      return batch(s);
    }) as never;
    assert.equal(await marcarRenglon(t.env, t.folio, PRODUCTO, 'separar', DUENO, ''), 'ya');
    await t.esperar();
    assert.equal(faltante, 'ok');
    assert.deepEqual(reembolsosFaltante().map((r) => r.importe), [25000]);
    assert.deepEqual([pagoDe().estado, pedidoDe().estado, lineas(), movimientos().length], ['reembolsado', 'cancelado', [], 0]);
  }
  // Las dos con Promise.all, en los dos órdenes: siempre una «ok» y la otra no.
  for (const primero of ['separar', 'faltante']) {
    const t = await pagado();
    const separar = () => marcarRenglon(t.env, t.folio, PRODUCTO, 'separar', DUENO, '');
    const faltar = () => marcarFaltante(t.env, t.ctx as never, t.folio, PRODUCTO, DUENO, '');
    const [a, b] = await Promise.all(primero === 'separar' ? [separar(), faltar()] : [faltar(), separar()]);
    await t.esperar();
    assert.deepEqual([a, b], ['ok', 'ya'], primero);
    const separada = !!(db.prepare('select separada_en from pedido_lineas where pedido_id = ?').get(ID) as { separada_en: string | null } | undefined)?.separada_en;
    assert.equal(separada, primero === 'separar', primero);
    assert.equal(reembolsosFaltante().length, primero === 'separar' ? 0 : 1, primero);
  }
});

test('faltante en un apartado normal (portal o caja): sin la respuesta del cliente no toca nada (#1259)', async () => {
  const t = await pagado(ANA, segundaPieza);
  const portal = await apartarPortal(new Request('https://dolarones.prueba/api/portal/apartar', { method: 'POST',
    body: JSON.stringify({ id: crypto.randomUUID(), codigo: 'ED-000002', entrega: 'tienda', recoge_en: 'salk' }) }) as never, t.env, t.ctx as never, SOCIA);
  const folioPortal = ((await portal.json()) as { pedido: { folio: number } }).pedido.folio;
  await t.esperar();
  pushes = [];
  const foto = () => JSON.stringify([db.prepare('select * from pedidos order by folio').all(), db.prepare('select * from pedido_lineas order by pedido_id').all(),
    db.prepare('select * from pagos_en_linea').all(), db.prepare('select id, stock from productos order by id').all(),
    db.prepare('select count(*) as n from conteo_ajustes').get(), db.prepare('select count(*) as n from reembolsos_en_linea').get()]);
  const antes = foto();
  const r = await t.pedir(`/api/avisos/pedidos/${folioPortal}/${ED2}/faltante`, { id: crypto.randomUUID() });
  assert.equal(r.status, 400, JSON.stringify(r.cuerpo));
  // Una pieza que no está en el pedido: 404, como separar.
  assert.equal((await t.pedir(`/api/avisos/pedidos/${folioPortal}/${PRODUCTO}/faltante`, { id: crypto.randomUUID() })).status, 404);
  assert.equal((await t.pedir(`/api/avisos/pedidos/99999/${PRODUCTO}/faltante`, { id: crypto.randomUUID() })).status, 404);
  // En línea sin pagar o ya aplicado tampoco (R11: solo pagado y por confirmar).
  db.prepare("update pagos_en_linea set estado = 'creado' where pedido_id = ?").run(ID);
  assert.equal((await t.faltante()).status, 409);
  db.prepare("update pagos_en_linea set estado = 'aplicado' where pedido_id = ?").run(ID);
  assert.equal((await t.faltante()).status, 409);
  db.prepare("update pagos_en_linea set estado = 'por_confirmar' where pedido_id = ?").run(ID);
  assert.equal(foto(), antes);
  assert.deepEqual([pushes, correos, reembolsosMP], [[], [], []]);
  // El apartado del portal no lleva «Pagado en línea» ni el teléfono del cliente.
  const fila = (await avisosDePedidos(t.env, ['soledad'])).por_separar.find((a) => a.folio === folioPortal)!;
  assert.deepEqual([fila.en_linea, 'telefono' in fila], [false, false]);
});

test('pieza en otra sucursal: solo esa tienda (o gerencia) la reporta, y el ajuste es de la existencia de esa tienda', async () => {
  const t = await pagado({ ...ANA, recoge_en: 'salk' }, () => {
    db.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 3, '')`).run(PRODUCTO);
    db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
      ('cajerosoledad@prueba.mx', 'Cajero Soledad', 'cajero', 1, '', '', ''), ('cajerosalk@prueba.mx', 'Cajero Salk', 'cajero', 1, 'salk', '', '')`).run();
  });
  assert.equal((db.prepare('select tienda from pedido_lineas where pedido_id = ?').get(ID) as { tienda: string }).tienda, 'salk');
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  como('cajerosoledad@prueba.mx');
  assert.equal((await t.faltante()).status, 409);
  assert.equal(reembolsosFaltante().length, 0);
  como('cajerosalk@prueba.mx');
  assert.deepEqual((await t.faltante()).cuerpo, { ok: true });
  assert.deepEqual(ajustes().map((a) => [a.tienda, a.antes, a.despues, a.ajustado_por]), [['salk', 3, 2, 'cajerosalk@prueba.mx']]);
  assert.deepEqual([stock(), (db.prepare(`select unidades from existencia_tienda where producto_id = ? and tienda = 'salk'`).get(PRODUCTO) as { unidades: number }).unidades], [50, 2]);
  assert.equal(pushes[0].cuerpo, `P-${t.folio}: Ventilador (ED-000001) no se encontró. La reportó cajerosalk@prueba.mx.`);
});

test('ayuda-contenido cita «No la encuentro» y src/ayuda.test.ts pasa', () => {
  const avisos = readFileSync('public/avisos.html', 'utf8');
  for (const texto of ['No la encuentro', 'Pagado en línea', '¿Segura que no está? Se le reembolsará al cliente y se avisará a gerencia.'])
    assert.ok(avisos.includes(texto), texto);
  const e = (ESCENARIOS as unknown as { id: string; pasos: string[]; ojo?: string; pantalla: string; textos: (string | string[])[] }[])
    .find((x) => x.pasos.some((p) => p.includes('«No la encuentro»')));
  assert.ok(e, 'ningún escenario cita «No la encuentro»');
  assert.equal(e.pantalla, 'avisos');
  assert.ok(e.textos.includes('No la encuentro'));
  // Lo que tiene que saber quien la toca: a quién se le devuelve, que gerencia se entera y que la pieza no vuelve a la venta.
  assert.match(e.ojo ?? '', /reembols/);
  assert.match(e.ojo ?? '', /[Gg]erencia/);
  assert.match(e.ojo ?? '', /no vuelve a la venta/);
});

/* ---------- validar la entrega y Pedidos (R12, R16) ---------- */

type Pagado = Awaited<ReturnType<typeof pagado>>;
const validar = (t: Pagado, cuerpo: unknown, folio = t.folio) => t.pedir(`/api/pedidos/${folio}/validar-entrega`, cuerpo);
const validacion = () => ({ ...db.prepare('select validado_en, validado_por, validado_con from pagos_en_linea where pedido_id = ?').get(ID) as Record<string, any> });
const SIN_VALIDAR = { validado_en: null, validado_por: null, validado_con: null };
/** El pedido de Ana con su pago ya aplicado (su única pieza separada). */
async function aplicado(cuerpo: Record<string, unknown> = ANA, antes = () => {}) {
  const t = await pagado(cuerpo, antes);
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  assert.equal(pagoDe().estado, 'aplicado');
  return t;
}

test('validar-entrega: clave correcta por qr → con «qr»; tecleada → «clave»; 4 dígitos correctos → «telefono»', async () => {
  const t = await aplicado();
  const { clave_corta } = pagoDe();
  assert.deepEqual(validacion(), SIN_VALIDAR);
  // El QR del ticket es `EDL-<folio>-<clave corta>`: el servidor saca la clave y exige que el folio sea el de la URL.
  const qr = await validar(t, { clave: `EDL-${t.folio}-${clave_corta}`, via: 'qr' });
  assert.deepEqual([qr.status, qr.cuerpo], [200, { ok: true, con: 'qr' }]);
  const v = validacion();
  assert.deepEqual([v.validado_con, v.validado_por], ['qr', DUENO]);
  assert.ok(Math.abs(Date.now() - Date.parse(v.validado_en)) < 60_000);
  // Validar de nuevo es un registro, no un candado: queda lo último (quién, cuándo y cómo).
  const tecleada = await validar(t, { clave: clave_corta, via: 'clave' });
  assert.deepEqual([tecleada.status, tecleada.cuerpo], [200, { ok: true, con: 'clave' }]);
  assert.equal(validacion().validado_con, 'clave');
  const sinVia = await validar(t, { clave: clave_corta });
  assert.deepEqual([sinVia.status, sinVia.cuerpo.con], [200, 'clave']);
  // `via` no se cree: «qr» es lo que el servidor vio llegar con la forma `EDL-<folio>-<clave>`, no lo que diga el cuerpo.
  const mentida = await validar(t, { clave: clave_corta, via: 'qr' });
  assert.deepEqual([mentida.status, mentida.cuerpo.con, validacion().validado_con], [200, 'clave', 'clave']);
  const escaneada = await validar(t, { clave: `EDL-${t.folio}-${clave_corta}`, via: 'clave' });
  assert.deepEqual([escaneada.status, escaneada.cuerpo.con, validacion().validado_con], [200, 'qr', 'qr']);
  const sinViaQr = await validar(t, { clave: `EDL-${t.folio}-${clave_corta}` });
  assert.equal(sinViaQr.cuerpo.con, 'qr');
  const delTelefono = await validar(t, { telefono4: '2222', via: 'qr' });
  assert.equal(delTelefono.cuerpo.con, 'telefono');
  const telefono = await validar(t, { telefono4: '2222' });
  assert.deepEqual([telefono.status, telefono.cuerpo], [200, { ok: true, con: 'telefono' }]);
  assert.equal(validacion().validado_con, 'telefono');
});

test('validar-entrega no bloquea el cierre en caja (R16): sin validar se cobra igual', async () => {
  const t = await aplicado();
  assert.deepEqual(validacion(), SIN_VALIDAR);
  const v = await cobrar(t, 25000, 0);
  assert.equal(v.status, 201, JSON.stringify(v.cuerpo));
  assert.equal(pedidoDe().estado, 'vendido');
});

test('validar-entrega: clave o dígitos equivocados → 403 y no guarda nada; pedido sin pago aplicado → 409', async () => {
  const t = await aplicado();
  const { clave_corta } = pagoDe();
  const otra = clave_corta === '000000' ? '000001' : '000000';
  const mal = [{ clave: otra, via: 'clave' }, { clave: `EDL-${t.folio}-${otra}`, via: 'qr' }, { telefono4: '0000' },
    { clave: `EDL-${t.folio + 1}-${clave_corta}`, via: 'qr' }];   // la clave buena con el folio de otro pedido
  for (const cuerpo of mal) {
    const r = await validar(t, cuerpo);
    assert.deepEqual([r.status, r.cuerpo], [403, { error: 'No coincide.' }], JSON.stringify(cuerpo));
  }
  assert.deepEqual(validacion(), SIN_VALIDAR);
  // Lo que ni parece clave ni dígitos no se compara: 400, no guarda nada y no dice cuál sería la buena.
  for (const cuerpo of [{}, { clave: '12345' }, { clave: '1234567' }, { clave: 'abcdef' }, { telefono4: '123' }, { telefono4: '12345' }, { telefono4: 2222 }, { clave: 123456 }]) {
    const r = await validar(t, cuerpo);
    assert.equal(r.status, 400, JSON.stringify(cuerpo));
    assert.ok(!JSON.stringify(r.cuerpo).includes(clave_corta));
  }
  assert.deepEqual(validacion(), SIN_VALIDAR);
  assert.equal((await validar(t, { telefono4: '2222' }, 987654)).status, 404);
  // Un apartado que no es de pago en línea tampoco.
  const portal = await apartarPortal(new Request('https://dolarones.prueba/api/portal/apartar', { method: 'POST',
    body: JSON.stringify({ id: crypto.randomUUID(), codigo: 'ED-000001', entrega: 'tienda' }) }) as never, t.env, t.ctx as never, SOCIA);
  const folioPortal = ((await portal.json()) as { pedido: { folio: number } }).pedido.folio;
  await t.esperar();
  assert.equal((await validar(t, { telefono4: '1112' }, folioPortal)).status, 409);
});

test('validar-entrega: con el pago por confirmar o sin pagar → 409 aunque la clave sea la buena', async () => {
  const t = await pagado();
  const { clave_corta } = pagoDe();
  const r = await validar(t, { clave: clave_corta });
  assert.deepEqual([r.status, r.cuerpo.error], [409, POR_CONFIRMAR]);
  db.prepare("update pagos_en_linea set estado = 'creado' where pedido_id = ?").run(ID);
  const c = await validar(t, { telefono4: '2222' });
  assert.deepEqual([c.status, c.cuerpo.error], [409, SIN_PAGAR]);
  assert.deepEqual(validacion(), SIN_VALIDAR);
});

test('validar-entrega: la tienda se comprueba como en cualquier acción de Pedidos; el nombre de quien valida queda', async () => {
  const t = await aplicado(ANA, () => db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    ('cajerosoledad@prueba.mx', 'Cajero Soledad', 'cajero', 1, '', '', ''), ('cajerosalk@prueba.mx', 'Cajero Salk', 'cajero', 1, 'salk', '', '')`).run());
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  como('cajerosalk@prueba.mx');   // el pedido se recoge en Soledad
  const ajeno = await validar(t, { clave: pagoDe().clave_corta });
  assert.equal(ajeno.status, 403);
  assert.deepEqual(validacion(), SIN_VALIDAR);
  como('cajerosoledad@prueba.mx');
  assert.deepEqual((await validar(t, { telefono4: '0000' })).cuerpo, { error: 'No coincide.' });
  const bueno = await validar(t, { clave: pagoDe().clave_corta });
  assert.deepEqual([bueno.status, bueno.cuerpo], [200, { ok: true, con: 'clave' }]);
  assert.equal(validacion().validado_por, 'cajerosoledad@prueba.mx');
});

test('GET /api/pedidos: el pedido en línea trae en_linea con su estado y dirección; los demás no', async () => {
  const t = await aplicado({ ...ANA, entrega: 'envio', direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000' });
  const portal = await apartarPortal(new Request('https://dolarones.prueba/api/portal/apartar', { method: 'POST',
    body: JSON.stringify({ id: crypto.randomUUID(), codigo: 'ED-000001', entrega: 'tienda' }) }) as never, t.env, t.ctx as never, SOCIA);
  const folioPortal = ((await portal.json()) as { pedido: { folio: number } }).pedido.folio;
  await t.esperar();
  const lista = (await t.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos as Record<string, any>[];
  const linea = lista.find((x) => x.folio === t.folio)!, otro = lista.find((x) => x.folio === folioPortal)!;
  assert.deepEqual(linea.en_linea, { estado: 'aplicado', direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000', validado_con: null, correo: 'ana@ejemplo.mx', neto: 34900 });
  assert.ok(otro && !otro.en_linea);   // null: no es un pedido en línea
  // La lectura por folio trae lo mismo, y con la validación hecha, cómo se hizo.
  assert.equal((await validar(t, { telefono4: '2222' })).status, 200);
  const leido = (await t.pedir(`/api/pedidos/${t.folio}`, undefined, 'GET')).cuerpo.pedido;
  assert.deepEqual(leido.en_linea, { estado: 'aplicado', direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000', validado_con: 'telefono', correo: 'ana@ejemplo.mx', neto: 34900 });
  assert.ok(!(await t.pedir(`/api/pedidos/${folioPortal}`, undefined, 'GET')).cuerpo.pedido.en_linea);
  // Ni la clave del ticket ni la corta salen jamás.
  const crudo = JSON.stringify([lista, leido]);
  for (const secreto of [pagoDe().clave, pagoDe().clave_corta, 'clave_corta']) assert.ok(!crudo.includes(secreto), secreto);
});

test('GET /api/pedidos: un pedido en línea con el pago por confirmar sale con su estado', async () => {
  const t = await pagado();
  const lista = (await t.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos as Record<string, any>[];
  assert.deepEqual(lista.map((x) => [x.folio, x.en_linea?.estado]), [[t.folio, 'por_confirmar']]);
});

test('gerencia ve el pedido en línea que se entregó sin validar; la caja no, y al validarlo sale de la lista', async () => {
  const t = await aplicado(ANA, () => db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    ('cajerosoledad@prueba.mx', 'Cajero Soledad', 'cajero', 1, '', '', '')`).run());
  const v = await cobrar(t, 25000, 0);
  assert.equal(v.status, 201, JSON.stringify(v.cuerpo));
  assert.equal(pedidoDe().estado, 'vendido');
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const folios = async () => ((await t.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos as { folio: number }[]).map((x) => x.folio);
  assert.deepEqual(await folios(), [t.folio]);
  como('cajerosoledad@prueba.mx');
  assert.deepEqual(await folios(), []);
  como(DUENO);
  assert.equal((await validar(t, { telefono4: '2222' })).status, 200);   // ya entregado: se registra cómo
  assert.deepEqual(await folios(), []);
});

/* ---------- avisarNoRecogidos (R12) ---------- */

const aplicadoHace = (dias: number) => db.prepare('update pagos_en_linea set aplicado_en = ? where pedido_id = ?')
  .run(new Date(Date.now() - dias * 86_400_000 - 60_000).toISOString(), ID);

test('avisarNoRecogidos: avisa una vez a los 7 días y no libera las piezas', async () => {
  const t = await aplicado();
  aplicadoHace(6);
  assert.equal(await avisarNoRecogidos(t.env), 0);   // aún no
  aplicadoHace(7);
  const antes = { pedido: pedidoCompleto(), lineas: lineas(), stock: stock() };
  assert.equal(await avisarNoRecogidos(t.env), 1);
  await t.esperar();
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].titulo, 'Pedido pagado sin recoger');
  assert.match(pushes[0].cuerpo, new RegExp(`P-${t.folio}`));
  assert.match(pushes[0].cuerpo, /7 días/);
  assert.ok(pagoDe().aviso_7d_en);
  // Otra corrida del cron: nada. Y el pedido, sus piezas y la existencia siguen igual (no se libera solo).
  assert.equal(await avisarNoRecogidos(t.env), 0);
  await t.esperar();
  assert.equal(pushes.length, 1);
  assert.deepEqual({ pedido: pedidoCompleto(), lineas: lineas(), stock: stock() }, antes);
  assert.equal(pedidoCompleto().vence_en, SIN_VENCER);
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 90 * 86_400_000)), 0);
  assert.equal(pedidoCompleto().estado, 'apartado');
});

test('avisarNoRecogidos: dos corridas a la vez mandan un solo push; no toma envíos, pagos por confirmar ni pedidos ya entregados', async () => {
  const t = await aplicado();
  aplicadoHace(8);
  const hechos = await Promise.all([avisarNoRecogidos(t.env), avisarNoRecogidos(t.env)]);
  await t.esperar();
  assert.equal(hechos[0] + hechos[1], 1);
  assert.equal(pushes.length, 1);
  // Ya entregado (vendido): no hay nada que recoger.
  db.prepare('update pagos_en_linea set aviso_7d_en = null where pedido_id = ?').run(ID);
  db.prepare("update pedidos set estado = 'vendido' where id = ?").run(ID);
  assert.equal(await avisarNoRecogidos(t.env), 0);
  db.prepare("update pedidos set estado = 'apartado', entrega = 'envio' where id = ?").run(ID);
  assert.equal(await avisarNoRecogidos(t.env), 0);
  db.prepare("update pedidos set entrega = 'tienda' where id = ?").run(ID);
  db.prepare("update pagos_en_linea set estado = 'por_confirmar' where pedido_id = ?").run(ID);
  assert.equal(await avisarNoRecogidos(t.env), 0);
  db.prepare("update pagos_en_linea set estado = 'aplicado' where pedido_id = ?").run(ID);
  assert.equal(await avisarNoRecogidos(t.env), 1);
});

test('avisarNoRecogidos nunca lanza y el cron lo corre solo con Mercado Pago activo', async () => {
  const t = await aplicado();
  aplicadoHace(9);
  const cron = async (env: Env) => { await worker.scheduled!({ scheduledTime: Date.now() } as never, env, t.ctx as never); await t.esperar(); };
  await cron({ ...t.env, MP_ACCESS_TOKEN: '' });
  assert.deepEqual([pushes.length, pagoDe().aviso_7d_en], [0, null]);
  await cron(t.env);
  assert.equal(pushes.length, 1);
  assert.ok(pagoDe().aviso_7d_en);
  const roto = { ...t.env, DB: { prepare() { throw new Error('D1 caída'); } } } as unknown as Env;
  errores = [];
  assert.equal(await avisarNoRecogidos(roto), 0);
  assert.ok(errores.length);
  assert.ok(!errores.join('').includes('ana@ejemplo.mx'));
});

test('pedidos.html y ayuda-contenido citan «Validar entrega» y «Pagado en línea»', () => {
  const html = readFileSync('public/pedidos.html', 'utf8');
  for (const texto of ['Validar entrega', 'Pagado en línea ✓', 'Pago por confirmar', 'En línea, sin pagar', 'Entregado sin validar', 'Separa sus piezas en Avisos para confirmar el pago.'])
    assert.ok(html.includes(texto), texto);
  const e = (ESCENARIOS as unknown as { id: string; pasos: string[]; ojo?: string; pantalla: string; textos: (string | string[])[] }[])
    .find((x) => x.pasos.some((p) => p.includes('«Validar entrega»')));
  assert.ok(e, 'ningún escenario cita «Validar entrega»');
  assert.equal(e.pantalla, 'pedidos');
  for (const texto of ['Validar entrega', 'Pagado en línea ✓', 'Pago por confirmar']) assert.ok(e.textos.includes(texto), texto);
  const todo = JSON.stringify(e);
  assert.match(todo, /últimos 4/);
  assert.match(todo, /QR/);
  // Cancelar un pedido pagado en línea lo devuelve a la tarjeta («Cancelar y reembolsar»), ya no a saldo a favor.
  assert.doesNotMatch(todo, /reembolso a la tarjeta se hace aparte|queda como saldo a favor por un mes/);
  assert.match(todo, /Cancelar y reembolsar/);
  // Y hay un escenario para gerencia que lo explica, sin mandar a reembolsar también en el panel.
  const c = (ESCENARIOS as unknown as { id: string; pantalla: string; ojo?: string }[]).find((x) => x.id === 'cancelar-pedido-en-linea');
  assert.ok(c);
  assert.equal(c.pantalla, 'pedidos');
  assert.match(c.ojo ?? '', /No reembolses también en el panel de Mercado Pago/);
  assert.doesNotMatch(readFileSync('public/pedidos.html', 'utf8'), /No reembolses también la tarjeta/);
});

/* ---------- «Marcar como resuelto» un reembolso que Mercado Pago no aceptó (gerencia) ---------- */

const resolver = (t: ConPedir, folio: number, id: unknown) => t.pedir(`/api/pedidos/${folio}/resolver-reembolso`, { id });
const resuelto = (id: string) => ({ ...db.prepare(`select r.estado, s.resuelto_por, s.resuelto_en is not null as con_fecha from reembolsos_en_linea r
  left join reembolsos_resueltos s on s.id = r.id where r.id = ?`).get(id) as Record<string, any> });
const fallidosDe = async (t: ConPedir) => (await t.pedir('/api/pedidos', undefined, 'GET')).cuerpo.reembolsos as Record<string, any>[] | undefined;

test('marcar como resuelto: sale de la lista, queda quién y cuándo, la app deja de reintentar y el ticket no dice que volvió a la tarjeta', async () => {
  const t = await conReembolsoFallido();
  assert.deepEqual((await fallidosDe(t))!.map((r) => [r.id, r.folio, r.importe, r.intentos]), [['tardio:1001', t.folio, 25000, 3]]);
  const r = await resolver(t, t.folio, 'tardio:1001');
  assert.deepEqual([r.status, r.cuerpo], [200, { ok: true }]);
  assert.deepEqual(resuelto('tardio:1001'), { estado: 'hecho', resuelto_por: DUENO, con_fecha: 1 });
  assert.deepEqual(await fallidosDe(t), []);
  assert.equal(pagoDe().reembolsado, 25000);   // ya contaba: no se suma otra vez
  rechaza = () => false;
  tocadoHace('tardio:1001', 100);
  assert.equal(await ejecutarReembolsos(t.env), 0);
  assert.equal(reembolsosMP.length, 3);   // ninguna llamada nueva a Mercado Pago
  const ticket = await ticketDe(t);
  assert.deepEqual([ticket.por_reembolsar, ticket.devuelto_aparte], [0, 25000]);
  const texto = vistaDe(ticket).lineas.join('|');
  assert.match(texto, /La tienda te devuelve \$250 directamente, no por Mercado Pago/);
  assert.doesNotMatch(texto, /a tu tarjeta|Vamos a reembolsarte/);
  // Otra vez: 409 y no cambia quién lo marcó.
  assert.equal((await resolver(t, t.folio, 'tardio:1001')).status, 409);
});

test('marcar como resuelto solo lo hace gerencia, sobre un fallido de ese folio', async () => {
  const t = await conReembolsoFallido();
  assert.equal((await resolver(t, t.folio + 1, 'tardio:1001')).status, 404);
  for (const id of ['otro', '', null, 5, { a: 1 }]) assert.equal((await resolver(t, t.folio, id)).status, 404, JSON.stringify(id));
  assert.equal((await t.pedir(`/api/pedidos/${t.folio}/resolver-reembolso`, undefined, 'GET')).status, 405);
  // Uno que la app todavía intenta, o que ya pasó, no se marca.
  for (const estado of ['pendiente', 'hecho']) {
    db.prepare("update reembolsos_en_linea set estado = ? where id = 'tardio:1001'").run(estado);
    assert.equal((await resolver(t, t.folio, 'tardio:1001')).status, 409, estado);
    assert.deepEqual(resuelto('tardio:1001'), { estado, resuelto_por: null, con_fecha: 0 });
  }
  db.prepare("update reembolsos_en_linea set estado = 'fallido' where id = 'tardio:1001'").run();
  const sinPermiso = await resolverReembolso(t.folio, new Request('https://x/', { method: 'POST', body: '{"id":"tardio:1001"}' }), t.env, 'caja@prueba.mx', false);
  assert.equal(sinPermiso.status, 403);
  assert.equal(reembolso('tardio:1001').estado, 'fallido');
});

test('un reintento que pasa mientras gerencia lo marca: queda marcado y avisa que no lo devuelva otra vez', async () => {
  const t = await conReembolsoFallido();
  tocadoHace('tardio:1001', 7);
  pushes = [];
  // Mercado Pago lo acepta y, antes de que la app lo anote, gerencia lo marca.
  rechaza = () => {
    db.exec("insert into reembolsos_resueltos values ('tardio:1001', 'x', 'g'); update reembolsos_en_linea set estado = 'hecho' where id = 'tardio:1001'");
    return false;
  };
  assert.equal(await ejecutarReembolsos(t.env), 0);
  assert.deepEqual(pushes.map((p) => p.titulo), ['El reembolso sí pasó']);
  assert.match(pushes[0].cuerpo, /No se lo devuelvas al cliente otra vez/);
});

/* ---------- «Reembolsos»: la lista de gerencia (R13c) ---------- */

test('lista de reembolsos: en cualquier estado y con su número de pago, el más reciente primero; solo gerencia y solo GET', async () => {
  const t = await conReembolsoFallido();
  const lista = async () => (await t.pedir('/api/pedidos/reembolsos', undefined, 'GET')).cuerpo.reembolsos as Record<string, any>[];
  const { creado_en, cliente, telefono, ...uno } = (await lista())[0];
  assert.deepEqual(uno, { pago_id: '1001', nombre: `Pedido P-${t.folio}`, importe: 25000, motivo: 'tardio', folio: t.folio, estado: 'fallido' });
  assert.ok(creado_en && cliente && telefono);
  for (const estado of ['pendiente', 'hecho', 'fallido']) {
    db.prepare("update reembolsos_en_linea set estado = ? where id = 'tardio:1001'").run(estado);
    assert.equal((await lista())[0].estado, estado);
  }
  // Lo que gerencia marcó queda «hecho» en la tabla, pero Mercado Pago no lo devolvió: la lista no puede decir que sí.
  assert.equal((await resolver(t, t.folio, 'tardio:1001')).status, 200);
  assert.equal((await lista())[0].estado, 'resuelto');
  db.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, producto_id, nombre, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
    values ('otro', ?, '1002', null, 'Lentes', 1900, 'faltante', 'hecho', 'x', '2099-01-01T00:00:00.000Z', '')`).run(ID);
  assert.deepEqual((await lista()).map((r) => r.pago_id), ['1002', '1001']);
  assert.equal((await t.pedir('/api/pedidos/reembolsos', {})).status, 405);
  assert.equal((await listarReembolsos(t.env, false)).status, 403);
});

/* ---------- «Cancelar y reembolsar» (gerencia, I2 de la revisión final) ---------- */

type ConPedir = { pedir: ReturnType<typeof montar>['pedir']; esperar: () => Promise<void> };
const cancelarYReembolsar = (t: ConPedir, folio: number) => t.pedir(`/api/pedidos/${folio}/cancelar-en-linea`, {});
const reembolsosCancelado = () => db.prepare(`select id, pedido_id, pago_id, importe, motivo, estado, pedido_por from reembolsos_en_linea
  where motivo = 'cancelado' order by rowid`).all().map((f) => ({ ...f })) as Record<string, any>[];
const enListaPedidos = async (t: ConPedir, folio: number) =>
  ((await t.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos as { folio: number }[]).some((x) => x.folio === folio);
/** «en línea» en Reportes (la misma consulta de Ventas y Finanzas: consultaFormaPago). */
const formaEnLinea = async (t: ConPedir) => (((await t.pedir('/api/reportes?dias=1', undefined, 'GET')).cuerpo.por_forma_pago ?? []) as
  { forma_pago: string; total: number }[]).find((x) => x.forma_pago === 'en línea')?.total ?? 0;
const cajeroSoledad = () => db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
  ('cajerosoledad@prueba.mx', 'Cajero Soledad', 'cajero', 1, '', '', '')`).run();
const apartarDeSocia = async (t: ReturnType<typeof montar>) => apartarPortal(new Request('https://dolarones.prueba/api/portal/apartar', { method: 'POST',
  body: JSON.stringify({ id: crypto.randomUUID(), codigo: 'ED-000001', entrega: 'tienda' }) }) as never, t.env, t.ctx as never, SOCIA);

test('cancelar y reembolsar un pedido por confirmar: piezas a la venta, cancelado sin saldo a favor, un reembolso «cancelado» por todo, correo y ticket', async () => {
  const t = await pagado();
  assert.equal(stock(), 49);
  const r = await cancelarYReembolsar(t, t.folio);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  await t.esperar();
  assert.equal(stock(), 50);
  const p = pedidoCompleto();
  assert.deepEqual([p.estado, p.saldo], ['cancelado', 0]);
  assert.deepEqual(reembolsosCancelado(), [{ id: `cancelado:${ID}`, pedido_id: ID, pago_id: '1001', importe: 25000, motivo: 'cancelado', estado: 'hecho', pedido_por: DUENO }]);
  assert.deepEqual(reembolsosMP, [{ pago: '1001', importe: 250, llave: `cancelado:${ID}` }]);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pagado, g.reembolsado], ['reembolsado', 25000, 25000]);
  assert.equal(movimientos().length, 0);   // nunca entró al libro
  assert.equal(await formaEnLinea(t), 0);   // y por eso no se resta nada
  // Sin saldo a favor: no sale en «Saldos a favor» (ni en ninguna lista de Pedidos), y sale de «por separar» en Avisos.
  assert.equal(await enListaPedidos(t, t.folio), false);
  assert.deepEqual((await avisosDePedidos(t.env, ['soledad'])).por_separar, []);
  // La pieza se vuelve a vender: otro pedido la aparta.
  assert.equal((await apartarDeSocia(t)).status, 201);
  await t.esperar();
  // El correo: el folio en el asunto, el reembolso en futuro, su ticket y la firma de siempre, sin motivo inventado.
  assert.equal(correos.length, 1);
  assert.equal(correos[0].subject, `Cancelamos tu pedido P-${t.folio}`);
  assert.equal(correos[0].text, ['Hola:', `Cancelamos tu pedido P-${t.folio}.`,
    'Vamos a reembolsarte $250.00 a la misma tarjeta. Tu banco puede tardar unos días en reflejarlo.',
    `Tu ticket: https://dolarones.prueba/pedido/${g.clave}`, 'El Dolarón'].join('\n\n'));
  // El ticket: cancelado, con el reembolso hecho y sin piezas «no encontradas».
  const ticket = await ticketDe(t);
  assert.deepEqual([ticket.estado, ticket.cobrado, ticket.sin_reembolsar, ticket.por_reembolsar, ticket.reembolsado, ticket.faltantes],
    ['cancelado', true, 0, 0, 25000, []]);
  assert.deepEqual(vistaDe(ticket).lineas, ['Cancelamos tu pedido.', 'Te reembolsamos $250 a tu tarjeta. Tu banco puede tardar varios días en reflejarlo.']);
  assert.deepEqual(errores, [], errores.join('\n'));
});

test('cancelar y reembolsar un pedido aplicado para recoger: «en línea» queda en cero en Reportes y el corte de la caja no cambia', async () => {
  const t = await pagado();
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  assert.equal(pagoDe().estado, 'aplicado');
  assert.equal(await formaEnLinea(t), 25000);
  const corteAntes = (await t.pedir('/api/ventas', undefined, 'GET')).cuerpo;
  rechaza = () => true;   // Mercado Pago aún no devuelve: el ticket lo dice en futuro
  const r = await cancelarYReembolsar(t, t.folio);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  await t.esperar();
  assert.deepEqual([stock(), pedidoCompleto().estado, pedidoCompleto().saldo], [50, 'cancelado', 0]);
  assert.deepEqual(reembolsosCancelado().map((x) => [x.importe, x.motivo, x.estado]), [[25000, 'cancelado', 'pendiente']]);
  assert.deepEqual([pagoDe().estado, pagoDe().reembolsado], ['reembolsado', 25000]);
  // El abono se queda en el libro y el reembolso lo compensa el mismo día: «en línea» suma cero.
  assert.equal(movimientos().length, 1);
  assert.equal(await formaEnLinea(t), 0);
  // El resumen del día y el corte de la caja: iguales que antes.
  assert.deepEqual((await t.pedir('/api/ventas', undefined, 'GET')).cuerpo, corteAntes);
  const c = await t.pedir('/api/cortes', { id: crypto.randomUUID(), caja: 'Caja 1', efectivo_contado: 0, sin_efectivo: true, tarjeta_terminal: 0 });
  assert.equal(c.status, 201, JSON.stringify(c.cuerpo));
  assert.deepEqual([c.cuerpo.tickets, c.cuerpo.tarjeta_sistema, c.cuerpo.efectivo_ventas, c.cuerpo.transferencias], [0, 0, 0, 0]);
  // Sin saldo a favor aunque el abono siga en el libro.
  assert.equal(await enListaPedidos(t, t.folio), false);
  const ticket = await ticketDe(t);
  assert.deepEqual([ticket.estado, ticket.por_reembolsar], ['cancelado', 25000]);
  assert.deepEqual(vistaDe(ticket).lineas, ['Cancelamos tu pedido.', 'Vamos a reembolsarte $250.']);
});

test('cancelar y reembolsar con una pieza ya reembolsada como faltante: el reembolso es lo que queda y reembolsado = pagado', async () => {
  const t = await pagado(DOS, segundaPieza);
  assert.deepEqual((await t.faltante(ED2)).cuerpo, { ok: true });
  assert.equal(pagoDe().reembolsado, 10000);
  const r = await cancelarYReembolsar(t, t.folio);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  await t.esperar();
  assert.deepEqual(reembolsosCancelado().map((x) => x.importe), [25000]);
  const g = pagoDe();
  assert.deepEqual([g.estado, g.pagado, g.reembolsado], ['reembolsado', 35000, 35000]);
  // La pieza que no se encontró sigue fuera (su existencia no vuelve); la otra sí.
  assert.deepEqual([stockDe(PRODUCTO), stockDe(ED2)], [50, 4]);
  // El ticket lista la faltante, no el reembolso de la cancelación.
  assert.deepEqual((await ticketDe(t)).faltantes, [{ nombre: 'Lámpara', importe: 10000 }]);
});

test('cancelar y reembolsar sin nada por reembolsar: cancela sin renglón de reembolso', async () => {
  const t = await pagado();
  db.prepare('update pagos_en_linea set reembolsado = pagado where pedido_id = ?').run(ID);
  const r = await cancelarYReembolsar(t, t.folio);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  await t.esperar();
  assert.deepEqual([pedidoCompleto().estado, pedidoCompleto().saldo, stock(), pagoDe().estado], ['cancelado', 0, 50, 'reembolsado']);
  assert.deepEqual(reembolsosCancelado(), []);
  assert.deepEqual(reembolsosMP, []);
  assert.equal(correos.length, 1);
  assert.doesNotMatch(correos[0].text, /reembols/);
});

test('cancelar y reembolsar: la caja → 403 y nada cambia', async () => {
  const t = await pagado(ANA, cajeroSoledad);
  (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = 'cajerosoledad@prueba.mx';
  const antes = foto();
  const r = await cancelarYReembolsar(t, t.folio);
  assert.deepEqual([r.status, r.cuerpo.error], [403, 'Tu cuenta no tiene permiso para esto.']);
  await t.esperar();
  assert.deepEqual(foto(), antes);
  assert.deepEqual(reembolsos(), []);
});

test('cancelar y reembolsar: sin pagar, enviado, no en línea y ya cancelado → 409 con su texto y nada cambia', async () => {
  const estado = () => ({ pedidos: db.prepare('select * from pedidos order by id').all().map((f) => ({ ...f })),
    pagos: db.prepare('select * from pagos_en_linea order by pedido_id').all().map((f) => ({ ...f })), reembolsos: reembolsos(), stock: stock() });
  const caso = async (t: ConPedir, folio: number, texto: string) => {
    const antes = estado();
    const r = await cancelarYReembolsar(t, folio);
    await t.esperar();
    assert.deepEqual([r.status, r.cuerpo.error], [409, texto]);
    assert.deepEqual(estado(), antes);
  };
  const sinPagar = await conPedido();
  await caso(sinPagar, sinPagar.folio, 'Este pedido en línea aún no está pagado: si no se paga, se cancela solo.');
  const enviado = await pagado(ENVIO);
  assert.deepEqual((await enviado.separar()).cuerpo, { ok: true });
  await caso(enviado, enviado.folio, 'Este pedido ya se entregó o se envió: el reembolso se hace en Mercado Pago.');
  const portal = await apartarDeSocia(enviado);
  await enviado.esperar();
  await caso(enviado, ((await portal.json()) as { pedido: { folio: number } }).pedido.folio, 'Este pedido no se pagó en línea: se cancela con «Cancelar apartado».');
  const cancelado = await pagado();
  assert.equal((await cancelarYReembolsar(cancelado, cancelado.folio)).status, 200);
  await cancelado.esperar();
  await caso(cancelado, cancelado.folio, 'Este pedido ya se canceló o se reembolsó.');
  assert.equal((await cancelarYReembolsar(cancelado, 99999)).status, 404);
});

test('cancelar y reembolsar dos veces a la vez: uno cancela, el otro 409, y hay un solo reembolso', async () => {
  const t = await pagado();
  const [a, b] = await Promise.all([cancelarYReembolsar(t, t.folio), cancelarYReembolsar(t, t.folio)]);
  await t.esperar();
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(reembolsosCancelado().length, 1);
  assert.equal(reembolsosMP.length, 1);
  assert.deepEqual([stock(), pagoDe().reembolsado, correos.length], [50, 25000, 1]);
});

test('migración 100 dos veces: conserva los reembolsos y su índice, acepta «cancelado» y sigue rechazando un motivo inventado', () => {
  const { db: base } = tienda();
  pedido(base, 'pa', 901);
  base.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
    values ('r1', 'pa', 'p1', 100, 'faltante', 'hecho', 'a@b.mx', 'c', 'd')`).run();
  const antes = base.prepare('select * from reembolsos_en_linea').all().map((f) => ({ ...f }));
  // El segundo pase rehace la tabla igual y se detiene en la columna que ya existe (lo dice su encabezado).
  assert.throws(() => base.exec(readFileSync('migracion-100-cancelar-en-linea.sql', 'utf8')), /duplicate column name: avisos_monto/);
  assert.deepEqual(base.prepare('select * from reembolsos_en_linea').all().map((f) => ({ ...f })), antes);
  assert.ok(base.prepare(`select 1 as x from sqlite_master where type = 'index' and name = 'reembolsos_en_linea_estado'`).get());
  base.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
    values ('r2', 'pa', 'p1', 100, 'cancelado', 'pendiente', 'a@b.mx', '', '')`).run();
  assert.throws(() => base.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
    values ('r3', 'pa', 'p1', 100, 'inventado', 'pendiente', 'a@b.mx', '', '')`).run(), /CHECK constraint failed/);
});
