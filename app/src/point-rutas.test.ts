// node --test src/point-rutas.test.ts
// Cobro con la terminal Mercado Pago Point (#1179): migración 108, rutas /api/point/* y la orden que trae POST /api/ventas.
// SQLite real con todas las migraciones; Mercado Pago es un fetch de mentira (no hay red en CI).
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO } from './prueba-d1.ts';
import { permiso } from './cuentas.ts';

const fetchReal = globalThis.fetch;
const errorReal = console.error;
afterEach(() => { globalThis.fetch = fetchReal; console.error = errorReal; });

const TERMINALES = JSON.stringify({ 'Caja 1': 'TERMINAL-DE-PRUEBA' });
const SALK = 'duenosalk@prueba.mx';

interface OrdenMP { id: string; status: string; monto: string; llave: string }
/** Mercado Pago de mentira: crea una orden por llave de idempotencia (la misma llave devuelve la misma), y el estado lo cambia cada prueba. */
function mpDeMentira() {
  const ordenes = new Map<string, OrdenMP>();
  const creaciones: { llave: string; cuerpo: any }[] = [];
  const cancelaciones: { id: string; enTerminal: boolean }[] = [];
  const falla = { crear: 0, leer: false };   // `crear`: cuántas respuestas 503 faltan
  const estado = (id: string, status: string) => { ordenes.get(id)!.status = status; };
  console.error = () => {};
  globalThis.fetch = (async (url: any, init: any = {}) => {
    const u = String(url);
    const respuesta = (o: OrdenMP, status = 200) => new Response(JSON.stringify({ id: o.id, status: o.status, total_amount: o.monto, transactions: { payments: [{ id: `PAY-${o.id}`, amount: o.monto }] } }), { status });
    if (u === 'https://api.mercadopago.com/v1/orders' && init.method === 'POST') {
      if (falla.crear > 0) { falla.crear--; return new Response('{}', { status: 503 }); }
      const llave = new Headers(init.headers).get('x-idempotency-key')!;
      const cuerpo = JSON.parse(init.body);
      creaciones.push({ llave, cuerpo });
      let o = [...ordenes.values()].find((x) => x.llave === llave);
      if (!o) { o = { id: `ORD-${ordenes.size + 1}`, status: 'created', monto: cuerpo.transactions.payments[0].amount, llave }; ordenes.set(o.id, o); }
      return respuesta(o, 201);
    }
    const cancelar = /^https:\/\/api\.mercadopago\.com\/v1\/orders\/([^/]+)\/cancel$/.exec(u);
    if (cancelar) {
      const enTerminal = new Headers(init.headers).get('x-allow-cancelable-status') === 'at_terminal';
      cancelaciones.push({ id: cancelar[1], enTerminal });
      return new Response('{}', { status: enTerminal ? 202 : 200 });
    }
    const leer = /^https:\/\/api\.mercadopago\.com\/v1\/orders\/([^/]+)$/.exec(u);
    if (leer && ordenes.has(leer[1])) return falla.leer ? new Response('{}', { status: 500 }) : respuesta(ordenes.get(leer[1])!);
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { ordenes, creaciones, cancelaciones, falla, estado };
}

function montar(conTerminal = true) {
  const t = tienda();
  const env = t.env as unknown as Record<string, unknown>;
  if (conTerminal) { env.POINT_ACCESS_TOKEN = 'token-de-prueba'; env.POINT_TERMINALES = TERMINALES; }
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'Dueño Salk', 'dueno', 1, 'salk', '', '')`).run(SALK);
  t.db.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 10, '')`).run(PRODUCTO);
  const como = (correo: string) => { env.DEV_USUARIO = correo; };
  const cobrar = (venta_id: string, monto: number, caja = 'Caja 1') => t.pedir('/api/point/cobrar', { venta_id, caja, monto });
  /** Una venta de una pieza de $250: tarjeta completa, o «mixto» con `efectivo`. */
  const vender = (id: string, extra: Record<string, unknown> = {}) =>
    t.pedir('/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'tarjeta', efectivo: 0, caja: 'Caja 1', ...extra });
  return { ...t, como, cobrar, vender, env };
}
const id = () => crypto.randomUUID();
const PRECIO = 25000;

test('migración 108: la tabla existe, un intento por folio y un estado desconocido se rechaza', () => {
  const { db } = montar();
  const fila = (v: string, i: number, estado: string, orden = '') => db.prepare(`insert into cobros_point (venta_id, intento, orden_id, monto, caja, tienda, terminal_id, estado, creado_en, actualizado_en)
    values (?, ?, ?, 100, 'Caja 1', 'soledad', 'T', ?, '', '')`).run(v, i, orden, estado);
  fila('v1', 1, 'creado', 'O1');
  assert.throws(() => fila('v1', 1, 'creado', 'O2'), /UNIQUE|PRIMARY/);
  assert.throws(() => fila('v1', 2, 'creado', 'O1'), /UNIQUE/);   // una orden es de un solo intento
  fila('v1', 2, 'rechazado', 'O3');
  fila('v2', 1, 'creado');   // varias filas sin orden conocida sí caben
  fila('v3', 1, 'creado');
  assert.throws(() => fila('v4', 1, 'inventado'), /CHECK constraint failed/);
});

test('permiso: /api/point/* es de las cuentas de caja, como /api/ventas', () => {
  for (const ruta of ['/api/point/disponible', '/api/point/cobrar', `/api/point/${id()}`, `/api/point/${id()}/cancelar`])
    assert.equal(permiso(ruta, 'POST'), permiso('/api/ventas', 'POST'), ruta);
});

test('disponible: activo solo con los secretos y con terminal para esa caja', async () => {
  mpDeMentira();
  const t = montar();
  assert.deepEqual((await t.pedir('/api/point/disponible?caja=Caja%201', undefined, 'GET')).cuerpo, { activo: true });
  assert.deepEqual((await t.pedir('/api/point/disponible?caja=Caja%202', undefined, 'GET')).cuerpo, { activo: false });
  assert.deepEqual((await t.pedir('/api/point/disponible', undefined, 'GET')).cuerpo, { activo: false });
  assert.deepEqual((await t.pedir('/api/point/disponible?caja=Salk%201', undefined, 'GET')).status, 400);   // una caja de otra tienda: la misma regla que /api/ventas
  const apagado = montar(false);
  assert.deepEqual((await apagado.pedir('/api/point/disponible?caja=Caja%201', undefined, 'GET')).cuerpo, { activo: false });
});

test('cobrar: crea la orden con folio-intento como llave, el monto en pesos y la terminal de esa caja; guarda la fila', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const v = id();
  const r = await t.cobrar(v, 12345);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(r.cuerpo, { venta_id: v, intento: 1, orden: 'ORD-1', estado: 'creado', monto: 12345 });
  assert.equal(mp.creaciones[0].llave, `${v}-1`);
  assert.equal(mp.creaciones[0].cuerpo.external_reference, `${v}-1`);
  assert.equal(mp.creaciones[0].cuerpo.transactions.payments[0].amount, '123.45');
  assert.equal(mp.creaciones[0].cuerpo.config.point.terminal_id, 'TERMINAL-DE-PRUEBA');
  const fila = t.db.prepare('select * from cobros_point where venta_id = ?').get(v) as any;
  assert.deepEqual([fila.orden_id, fila.monto, fila.caja, fila.tienda, fila.estado], ['ORD-1', 12345, 'Caja 1', 'soledad', 'creado']);
});

test('cobrar: validaciones (folio, monto entero positivo, caja ajena, sin terminal) y sin ellas no se llama a Mercado Pago', async () => {
  const mp = mpDeMentira();
  const t = montar();
  assert.equal((await t.cobrar('no-es-uuid', 100)).status, 400);
  for (const monto of [0, -5, 10.5, '100', null, 2 ** 40]) assert.equal((await t.pedir('/api/point/cobrar', { venta_id: id(), caja: 'Caja 1', monto })).status, 400, String(monto));
  assert.equal((await t.cobrar(id(), 100, 'Salk 1')).status, 400);   // caja de otra tienda
  const sin = await t.cobrar(id(), 100, 'Caja 2');   // de esta tienda, pero sin terminal configurada
  assert.equal(sin.status, 503);
  assert.equal(sin.cuerpo.sin_terminal, true);
  assert.equal(mp.creaciones.length, 0);
  const apagado = montar(false);
  assert.equal((await apagado.cobrar(id(), 100)).status, 503);
  assert.equal(mp.creaciones.length, 0);
});

test('idempotencia: el mismo folio no crea dos órdenes (ni tras recargar la caja); otro monto con la orden viva se rechaza', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const v = id();
  const a = await t.cobrar(v, 30000);
  const b = await t.cobrar(v, 30000);
  assert.deepEqual(b.cuerpo, a.cuerpo);
  assert.equal(mp.creaciones.length, 1);
  // La terminal ya la tiene: el estado pasa a en_terminal y sigue siendo la misma orden.
  mp.estado('ORD-1', 'at_terminal');
  assert.deepEqual((await t.cobrar(v, 30000)).cuerpo, { ...a.cuerpo, estado: 'en_terminal' });
  const otro = await t.cobrar(v, 20000);
  assert.equal(otro.status, 409);
  assert.match(otro.cuerpo.error, /otro monto/);
  assert.equal(mp.creaciones.length, 1);
  // Aprobada: sigue siendo la misma, y por otro monto tampoco.
  mp.estado('ORD-1', 'processed');
  assert.equal((await t.cobrar(v, 30000)).cuerpo.estado, 'aprobado');
  assert.equal((await t.cobrar(v, 20000)).status, 409);
  assert.equal(mp.creaciones.length, 1);
});

test('estados terminales: rechazado, vencido y cancelado cierran el intento; el reintento crea el siguiente con otra referencia', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const v = id();
  let n = 0;
  for (const [mpEstado, nuestro] of [['failed', 'rechazado'], ['expired', 'vencido'], ['canceled', 'cancelado']] as const) {
    n++;
    const c = await t.cobrar(v, 30000);
    assert.equal(c.cuerpo.intento, n, nuestro);
    mp.estado(`ORD-${n}`, mpEstado);
    const g = await t.pedir(`/api/point/${v}`, undefined, 'GET');
    assert.equal(g.cuerpo.estado, nuestro);
    assert.equal(g.cuerpo.intento, n);
  }
  assert.deepEqual(mp.creaciones.map((c) => c.cuerpo.external_reference), [`${v}-1`, `${v}-2`, `${v}-3`]);
  // Un estado terminal no se pisa: lo que ya quedó no cambia aunque Mercado Pago diga otra cosa después.
  mp.estado('ORD-3', 'processed');
  assert.equal((await t.pedir(`/api/point/${v}`, undefined, 'GET')).cuerpo.estado, 'cancelado');
});

test('estado: un folio desconocido o de otra tienda es 404; sin red a Mercado Pago se devuelve lo último que se sabe', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const v = id();
  await t.cobrar(v, 30000);
  assert.equal((await t.pedir(`/api/point/${id()}`, undefined, 'GET')).status, 404);
  assert.equal((await t.pedir('/api/point/no-es-uuid', undefined, 'GET')).status, 404);
  mp.falla.leer = true;
  assert.equal((await t.pedir(`/api/point/${v}`, undefined, 'GET')).cuerpo.estado, 'creado');
  mp.falla.leer = false;
  t.como(SALK);
  assert.equal((await t.pedir(`/api/point/${v}`, undefined, 'GET')).status, 404);
  assert.equal((await t.pedir(`/api/point/${v}/cancelar`, {})).status, 404);
});

test('cancelar: pide la cancelación a Mercado Pago (con permiso en la terminal) y el estado se confirma después', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const v = id();
  await t.cobrar(v, 30000);
  mp.estado('ORD-1', 'at_terminal');
  const c = await t.pedir(`/api/point/${v}/cancelar`, {});
  assert.equal(c.status, 200);
  assert.deepEqual(mp.cancelaciones, [{ id: 'ORD-1', enTerminal: true }]);
  assert.equal(c.cuerpo.estado, 'en_terminal');   // 202: aún no confirmada
  mp.estado('ORD-1', 'canceled');
  assert.equal((await t.pedir(`/api/point/${v}`, undefined, 'GET')).cuerpo.estado, 'cancelado');
  // Ya terminada: no se vuelve a pedir nada.
  assert.equal((await t.pedir(`/api/point/${v}/cancelar`, {})).cuerpo.estado, 'cancelado');
  assert.equal(mp.cancelaciones.length, 1);
});

test('sin respuesta de Mercado Pago al crear: 503 con sin_terminal; el reintento repite la misma llave (no hay dos órdenes)', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const v = id();
  mp.falla.crear = 1;
  const a = await t.cobrar(v, 30000);
  assert.equal(a.status, 503);
  assert.equal(a.cuerpo.sin_terminal, true);
  const b = await t.cobrar(v, 30000);
  assert.equal(b.status, 200);
  assert.equal(b.cuerpo.intento, 1);
  assert.equal(mp.creaciones.length, 1);
  assert.equal(mp.creaciones[0].llave, `${v}-1`);
});

/* ---------- POST /api/ventas con point_orden ---------- */

/** Un cobro aprobado en la terminal para `v` por `monto`. */
async function aprobado(t: ReturnType<typeof montar>, mp: ReturnType<typeof mpDeMentira>, v: string, monto: number) {
  const c = await t.cobrar(v, monto);
  assert.equal(c.status, 200, JSON.stringify(c.cuerpo));
  mp.estado(c.cuerpo.orden, 'processed');
  return c.cuerpo.orden as string;
}

test('venta con tarjeta: la orden aprobada de ese folio y de ese monto se registra; sin tocar Mercado Pago de más', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const v = id();
  const orden = await aprobado(t, mp, v, PRECIO);
  const r = await t.vender(v, { point_orden: orden });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.total, PRECIO);
  // El reintento de la misma venta (respuesta perdida) contesta lo registrado.
  const otra = await t.vender(v, { point_orden: orden });
  assert.equal(otra.status, 200);
  assert.equal(otra.cuerpo.duplicada, true);
  // Y su cobro ya no se puede repetir: la venta existe.
  assert.equal((await t.cobrar(v, PRECIO)).status, 409);
});

test('venta «Mixto»: la terminal cobra solo la parte en tarjeta', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const bien = id(), mal = id();
  const orden = await aprobado(t, mp, bien, PRECIO - 10000);
  assert.equal((await t.vender(bien, { forma_pago: 'mixto', efectivo: 10000, point_orden: orden })).status, 201);
  const ordenTotal = await aprobado(t, mp, mal, PRECIO);   // cobró todo en la terminal pero el ticket paga $100 en efectivo
  const r = await t.vender(mal, { forma_pago: 'mixto', efectivo: 10000, point_orden: ordenTotal });
  assert.equal(r.status, 409);
  assert.match(r.cuerpo.error, /no es por lo que este ticket cobra con tarjeta/);
});

test('point_orden rechazada: ajena, inexistente, no aprobada, de otro monto, de otra caja o con otra forma de pago; nada se registra', async () => {
  const mp = mpDeMentira();
  // Cada caso en su propia tienda de prueba: un cobro aprobado sin registrar bloquearía a los demás de la misma caja.
  const ventas = (t: ReturnType<typeof montar>) => t.db.prepare('select count(*) as n from ventas').get()!.n;
  {
    const t = montar();
    const a = id();
    const ordenA = await aprobado(t, mp, a, PRECIO);
    const r = await t.vender(id(), { point_orden: ordenA });   // de otro folio
    assert.equal(r.status, 409);
    assert.match(r.cuerpo.error, /no es de este ticket/);
    assert.equal((await t.vender(a, { point_orden: 'ORD-INVENTADA' })).status, 409);   // inexistente
    // Con efectivo o transferencia no hay tarjeta que respaldar; un valor que no es texto tampoco.
    assert.equal((await t.vender(a, { forma_pago: 'efectivo', efectivo: PRECIO, point_orden: ordenA })).status, 400);
    assert.equal((await t.vender(a, { point_orden: 12 })).status, 400);
    assert.equal((await t.vender(a, { point_orden: '' })).status, 400);
    assert.equal(ventas(t), 0);
    // La misma orden y el mismo folio desde la caja de otra tienda: la orden es de Caja 1 de Soledad.
    t.como(SALK);
    assert.equal((await t.vender(a, { point_orden: ordenA, caja: 'Salk 1' })).status, 409);
    assert.equal(ventas(t), 0);
  }
  {
    const t = montar();   // todavía en la terminal: no aprobada
    const c = id();
    const viva = (await t.cobrar(c, PRECIO)).cuerpo.orden;
    const r = await t.vender(c, { point_orden: viva });
    assert.equal(r.status, 409);
    assert.match(r.cuerpo.error, /no aprobó/);
    assert.equal(ventas(t), 0);
  }
  {
    const t = montar();   // aprobada, pero por otro monto
    const d = id();
    const r = await t.vender(d, { point_orden: await aprobado(t, mp, d, PRECIO - 100) });
    assert.equal(r.status, 409);
    assert.match(r.cuerpo.error, /no es por lo que este ticket cobra con tarjeta/);
    assert.equal(ventas(t), 0);
  }
});

test('la venta lee la orden en Mercado Pago si la fila aún dice «en terminal» (sin que nadie haya preguntado el estado)', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const v = id();
  const orden = (await t.cobrar(v, PRECIO)).cuerpo.orden;
  mp.estado(orden, 'at_terminal');
  await t.pedir(`/api/point/${v}`, undefined, 'GET');
  mp.estado(orden, 'processed');   // aprobada después de la última lectura
  assert.equal((await t.vender(v, { point_orden: orden })).status, 201);
});

test('venta «a mano» con tarjeta encima de un cobro que la terminal ya aprobó para ese folio: se rechaza (se cobraría dos veces)', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const v = id();
  await aprobado(t, mp, v, PRECIO);
  const r = await t.vender(v);   // sin point_orden
  assert.equal(r.status, 409);
  assert.match(r.cuerpo.error, /ya aprobó el cobro/);
  // Sin terminal configurada (o con otro folio) la venta con tarjeta sigue como siempre.
  assert.equal((await t.vender(id())).status, 201);
  const apagado = montar(false);
  assert.equal((await apagado.vender(id())).status, 201);
});

test('un cobro aprobado cuya venta no se registró bloquea otro en esa caja, salvo por el mismo monto (se reusa su folio)', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const a = id(), b = id();
  const orden = await aprobado(t, mp, a, PRECIO);
  // Otro ticket por otro monto: no se cobra encima.
  const otro = await t.cobrar(b, PRECIO - 5000);
  assert.equal(otro.status, 409);
  assert.deepEqual(otro.cuerpo.cobro_pendiente, { venta_id: a, monto: PRECIO });
  // Por el mismo monto, la caja recibe el folio pendiente y registra la venta con él.
  assert.equal((await t.cobrar(b, PRECIO)).cuerpo.cobro_pendiente.venta_id, a);
  assert.equal((await t.vender(a, { point_orden: orden })).status, 201);
  // Ya registrada, la caja queda libre otra vez.
  assert.equal((await t.cobrar(b, PRECIO - 5000)).status, 200);
  assert.equal(mp.creaciones.length, 2);
});

test('una orden viva de otro folio ocupa la terminal; vencida, deja de estorbar', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const a = id(), b = id();
  await t.cobrar(a, PRECIO);
  const ocupada = await t.cobrar(b, PRECIO);
  assert.equal(ocupada.status, 409);
  assert.equal(ocupada.cuerpo.terminal_ocupada, true);
  mp.estado('ORD-1', 'expired');
  assert.equal((await t.cobrar(b, PRECIO)).status, 200);
});

test('el log nunca lleva el token ni el id de la terminal', async () => {
  const mp = mpDeMentira();
  const t = montar();
  const lineas: string[] = [];
  console.error = (...a: unknown[]) => { lineas.push(a.map(String).join(' ')); };
  mp.falla.crear = 1;
  await t.cobrar(id(), 30000);
  assert.ok(lineas.length > 0, 'el fallo se registra');
  assert.doesNotMatch(lineas.join('\n'), /token-de-prueba|TERMINAL-DE-PRUEBA/);
});
