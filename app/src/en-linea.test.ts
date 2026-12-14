// node --test src/en-linea.test.ts
// Pago con tarjeta en línea (#1118): tablas de la migración 099 y la compra del invitado contra SQLite real con todas las migraciones.
// Mercado Pago es un fetch de mentira: se reemplaza globalThis.fetch y se restaura al terminar cada prueba.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { apartarPortal, apartadosDeSocio, cancelarEnLinea, vencerPedidos, APARTADOS_PORTAL } from './pedidos.ts';
import { avisosDePedidos, marcarRenglon } from './avisos-pedidos.ts';
import { reportarPago } from './pagos-reportados.ts';
import worker from './worker.ts';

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

/** Mercado Pago de mentira. `falla`: responde 500 a crear la preferencia. Lo que no es Mercado Pago (push) responde 201. */
function mpDeMentira(falla = false) {
  preferencia = null; llamadas = []; errores = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
    llamadas.push(String(url));
    if (!String(url).startsWith('https://api.mercadopago.com/')) return new Response('', { status: 201 });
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
  Object.assign(t.env, { HOST_PORTAL: 'dolarones.prueba', ...secretos });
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
  // Pagado (aunque tarde): el ticket sigue siendo suyo y el reintento lo recibe igual que antes.
  db.prepare("update pagos_en_linea set estado = 'por_confirmar' where pedido_id = ?").run(ID);
  const pagado = await comprar(cuerpo);
  assert.equal(pagado.status, 200);
  assert.deepEqual(pagado.cuerpo, primera.cuerpo);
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

/** Activa push con una suscripción del dueño (recibe los avisos de toda tienda). */
async function conPush(t: ReturnType<typeof montar>) {
  const llaves = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  t.env.VAPID_JWK = JSON.stringify(await crypto.subtle.exportKey('jwk', llaves.privateKey));
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  t.db.prepare("insert into push_suscripciones (endpoint, correo, p256dh, auth, creado_en) values ('https://push.prueba/dueno', ?, ?, ?, '')").run(DUENO,
    Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey) as ArrayBuffer).toString('base64url'),
    Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url'));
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
