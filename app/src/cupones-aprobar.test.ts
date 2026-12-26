// node --test src/cupones-aprobar.test.ts
// #1241: la caja pide a gerencia, a distancia, el cupón de monto libre y la devolución en cupón fuera de plazo. Nada se emite ni se mueve hasta que
// aprueba; aprobar es una sola vez; vence al terminar el día de la tienda. Contra SQLite real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { CUPON_VENCIDO, HAY_DEVOLUCION } from './cancelaciones.ts';

const DIA = 86_400_000;

async function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, caja, tienda, creado_en, actualizado_en) values
    ('compu@prueba.mx', 'Computadora', 'computadora', 1, '', 'soledad', '', ''), ('ana@prueba.mx', 'Ana', 'cajero', 1, '', 'soledad', '', ''),
    ('beto@prueba.mx', 'Beto', 'cajero', 1, '', 'soledad', '', '')`).run();
  for (const [correo, pin] of [[DUENO, '111222'], ['ana@prueba.mx', '482913'], ['beto@prueba.mx', '735190']]) await t.pedir('/api/cuentas/pin', { correo, pin }, 'PUT');
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  como('compu@prueba.mx');
  const entrar = async (correo: string, pin: string) => ({ 'x-cajero': (await t.pedir('/api/cajeros/entrar', { correo, pin })).cuerpo.token as string });
  const ana = await entrar('ana@prueba.mx', '482913');
  const beto = await entrar('beto@prueba.mx', '735190');
  const caja = (ruta: string, cuerpo?: unknown, metodo = 'POST', quien: Record<string, string> = ana) => { como('compu@prueba.mx'); return t.pedir(ruta, cuerpo, metodo, quien); };
  const gerencia = (ruta: string, cuerpo?: unknown, metodo = 'POST') => { como(DUENO); return t.pedir(ruta, cuerpo, metodo); };
  const resolver = (id: string, aprobar: boolean) => gerencia(`/api/solicitudes/${id}/resolver`, { aprobar });
  const pedidos = async (nombre = 'Caja 1', extra = '&cancelaciones=1&cupones=1') =>
    (await caja(`/api/ventas/devoluciones-pedidas?caja=${encodeURIComponent(nombre)}${extra}`, undefined, 'GET')).cuerpo as any[];
  const vales = () => t.db.prepare('select id, importe, origen, autor, aprobado_por, creado_en, vence_en from vales_dolarones').all() as any[];
  const estado = (id: string) => ({ ...t.db.prepare(`select estado, resuelto_por, json_extract(datos, '$.rechazo') as rechazo from solicitudes where id = ?`).get(id) }) as any;
  const deAyer = (id: string) => t.db.prepare('update solicitudes set creado_en = ? where id = ?').run(new Date(Date.now() - DIA).toISOString(), id);
  /** Un cupón de monto libre pedido por Ana. */
  const pedirCupon = async (extra: Record<string, unknown> = {}) => {
    const id = crypto.randomUUID();
    return { id, r: await caja('/api/cupones', { id, importe: 20000, motivo: 'precio mal puesto', caja: 'Caja 1', solicitar: true, ...extra }) };
  };
  /** Una venta de dos piezas de hace 8 días y su devolución en cupón pedida por Ana (una pieza). */
  const vieja = async () => {
    const venta = crypto.randomUUID();
    assert.equal((await caja('/api/ventas', { id: venta, lineas: [{ producto_id: PRODUCTO, cantidad: 2 }], forma_pago: 'efectivo', efectivo: 50000, caja: 'Caja 1' })).status, 201);
    const hace8 = new Date(Date.now() - 8 * DIA).toISOString();
    t.db.prepare('update ventas set creado_en = ?, registrado_en = ? where id = ?').run(hace8, hace8, venta);
    const linea = (await caja(`/api/ventas/${venta}`, undefined, 'GET')).cuerpo.lineas[0].id as number;
    const pedir = (id: string, extra: Record<string, unknown> = {}) =>
      caja(`/api/ventas/${venta}/cupon`, { id, lineas: [{ linea, cantidad: 1 }], motivo: 'no le quedó', caja: 'Caja 1', solicitar: true, ...extra });
    return { venta, linea, pedir };
  };
  const stock = () => (t.db.prepare('select stock from productos where id = ?').get(PRODUCTO) as { stock: number }).stock;
  return { ...t, ana, beto, caja, gerencia, resolver, pedidos, vales, estado, deAyer, pedirCupon, vieja, stock };
}

test('cupón de monto libre: pedirlo no emite nada; gerencia lo ve y lo aprueba una sola vez; la caja que lo pidió lo imprime', async () => {
  const t = await montar();
  const { id, r } = await t.pedirCupon();
  assert.equal(r.status, 202, JSON.stringify(r.cuerpo));
  assert.equal(t.vales().length, 0);
  assert.equal((await t.caja('/api/cupones', { id, importe: 20000, motivo: 'precio mal puesto', caja: 'Caja 1', solicitar: true })).status, 202);   // doble clic
  assert.equal((await t.caja('/api/solicitudes/cupones', undefined, 'GET')).status, 403);   // la lista es de gerencia
  const lista = (await t.gerencia('/api/solicitudes/cupones', undefined, 'GET')).cuerpo;
  assert.equal(lista.length, 1);
  assert.deepEqual([lista[0].importe, lista[0].nombre, lista[0].motivo, lista[0].caja, lista[0].tienda], [20000, 'Ana', 'precio mal puesto', 'Caja 1', 'soledad']);
  assert.equal((await t.pedidos())[0].estado, 'pendiente');

  assert.equal((await t.resolver(id, true)).status, 200);
  assert.equal((await t.resolver(id, true)).status, 409);
  const [vale, ...resto] = t.vales();
  assert.equal(resto.length, 0);
  assert.deepEqual([vale.id, vale.importe, vale.origen, vale.autor, vale.aprobado_por], [id, 20000, 'manual', 'ana@prueba.mx', DUENO]);
  assert.equal(Date.parse(vale.vence_en) - Date.parse(vale.creado_en), 30 * DIA);
  const [p] = await t.pedidos();
  assert.deepEqual([p.tipo, p.estado, p.hecha, p.importe_cupon], ['cupon', 'aprobada', true, 20000]);
  const impreso = await t.caja('/api/cupones', { id });   // la caja lo trae para imprimir, solo con su id
  assert.equal(impreso.status, 200);
  assert.match(impreso.cuerpo.cupon.codigo, /^DP-/);
  // Solo la caja que lo pidió lo recibe, y una página anterior no lo ve.
  assert.deepEqual(await t.pedidos('Caja 2'), []);
  assert.deepEqual(await t.pedidos('Caja 1', '&cancelaciones=1'), []);
});

test('el cajero no aprueba lo suyo; rechazado o retirado no emite, y con el mismo id ya no se puede usar el PIN', async () => {
  const t = await montar();
  const uno = await t.pedirCupon();
  assert.equal((await t.caja(`/api/solicitudes/${uno.id}/resolver`, { aprobar: true })).status, 403);
  // Pendiente: el PIN con el mismo id no emite otro por fuera.
  assert.equal((await t.pedirCupon({ id: uno.id, solicitar: undefined, aprobador: DUENO, pin: '111222' })).r.status, 202);
  assert.equal((await t.resolver(uno.id, false)).status, 200);
  assert.equal((await t.resolver(uno.id, true)).status, 409);
  assert.equal((await t.pedirCupon({ id: uno.id })).r.status, 409);
  const dos = await t.pedirCupon();
  assert.equal((await t.caja(`/api/cupones/${dos.id}/retirar`, {}, 'POST', t.beto)).status, 403);   // lo pidió Ana
  assert.equal((await t.caja(`/api/cupones/${dos.id}/retirar`, {})).status, 200);
  assert.equal((await t.resolver(dos.id, true)).status, 409);
  assert.equal(t.vales().length, 0);
});

test('sin caja o con datos malos no se pide; el PIN y la sesión de gerencia siguen emitiendo directo', async () => {
  const t = await montar();
  for (const malo of [{ caja: '' }, { motivo: ' ' }, { importe: 0 }, { importe: 1_000_100 }]) assert.equal((await t.pedirCupon(malo)).r.status, 400);
  assert.equal(t.db.prepare('select count(*) as n from solicitudes').get()!.n, 0);
  assert.equal((await t.pedirCupon({ solicitar: undefined, aprobador: DUENO, pin: '111222' })).r.status, 201);
  assert.equal((await t.gerencia('/api/cupones', { id: crypto.randomUUID(), importe: 5000, motivo: 'x', solicitar: true })).status, 201);
});

test('dos gerentes a la vez: el lote que pierde revierte entero (ni cupón de más ni aprobación cambiada)', async () => {
  const t = await montar();
  const { id } = await t.pedirCupon();
  const r = await Promise.all([t.resolver(id, true), t.resolver(id, true), t.resolver(id, false)]);
  assert.equal(r.filter((x) => x.status === 200).length, 1, JSON.stringify(r.map((x) => x.cuerpo)));
  assert.equal(t.vales().length, t.estado(id).estado === 'aprobada' ? 1 : 0);
});

test('vence al terminar el día de la tienda: aprobar tarde no emite, y las listas la cierran con su razón', async () => {
  const t = await montar();
  const a = await t.pedirCupon();
  t.deAyer(a.id);
  const tarde = await t.resolver(a.id, true);
  assert.equal(tarde.status, 409);
  assert.equal(tarde.cuerpo.error, CUPON_VENCIDO);
  const b = await t.pedirCupon();
  t.deAyer(b.id);
  assert.deepEqual((await t.gerencia('/api/solicitudes/cupones', undefined, 'GET')).cuerpo, []);
  for (const { id } of [a, b]) assert.deepEqual(t.estado(id), { estado: 'rechazada', resuelto_por: 'vencida', rechazo: CUPON_VENCIDO });
  assert.equal(t.vales().length, 0);
});

test('devolución fuera de plazo: pedirla no mueve nada y frena el ticket; aprobada regresa la pieza y emite el cupón', async () => {
  const t = await montar();
  const { venta, linea, pedir } = await t.vieja();
  const antes = t.stock();
  const id = crypto.randomUUID();
  const r = await pedir(id);
  assert.equal(r.status, 202, JSON.stringify(r.cuerpo));
  assert.equal((await pedir(id)).status, 202);   // doble clic
  assert.equal(t.stock(), antes);
  assert.equal(t.vales().length, 0);
  const detalle = (await t.caja(`/api/ventas/${venta}`, undefined, 'GET')).cuerpo;
  assert.equal(detalle.devolucion_pendiente.id, id);
  assert.match(detalle.devolucion_pendiente.resumen, /^1 × .+ por un cupón de 250 D$/);
  assert.equal((await pedir(crypto.randomUUID())).cuerpo.error, HAY_DEVOLUCION);
  assert.equal((await t.caja(`/api/ventas/${venta}/lineas/${linea}/cancelar`, { id: crypto.randomUUID(), cantidad: 1, motivo: 'x', caja: 'Caja 1', solicitar: true })).cuerpo.error, HAY_DEVOLUCION);
  const [fila] = (await t.gerencia('/api/solicitudes/cancelaciones', undefined, 'GET')).cuerpo;
  assert.deepEqual([fila.id, fila.en_cupon, fila.por_devolver], [id, 1, null]);

  const ok = await t.resolver(id, true);
  assert.equal(ok.status, 200, JSON.stringify(ok.cuerpo));
  assert.equal(ok.cuerpo.estado, 'aprobada');
  assert.equal((await t.resolver(id, true)).status, 409);
  assert.equal(t.stock(), antes + 1);
  const [vale, ...resto] = t.vales();
  assert.equal(resto.length, 0);
  assert.deepEqual([vale.id, vale.importe, vale.origen, vale.autor, vale.aprobado_por], [id, 25000, 'devolucion', 'ana@prueba.mx', DUENO]);
  const [p] = await t.pedidos();
  assert.deepEqual([p.en_cupon, p.estado, p.hecha, p.venta_id], [1, 'aprobada', true, venta]);
  assert.match((await t.caja(`/api/ventas/${venta}/cupon/${id}`, {})).cuerpo.codigo, /^DP-/);
  assert.equal((await t.caja(`/api/ventas/${venta}`, undefined, 'GET')).cuerpo.devuelto_cupon, 25000);
});

test('devolución fuera de plazo: si el ticket o el porcentaje cambió queda rechazada con la razón; vencida o retirada suelta el ticket', async () => {
  const t = await montar();
  const { venta, pedir } = await t.vieja();
  const antes = t.stock();
  const uno = crypto.randomUUID();
  await pedir(uno);
  t.db.prepare('update ventas set revision = revision + 1 where id = ?').run(venta);
  assert.equal((await t.resolver(uno, true)).status, 409);
  assert.match(t.estado(uno).rechazo, /El ticket cambió/);
  const dos = crypto.randomUUID();
  await pedir(dos);
  assert.equal((await t.gerencia('/api/config', { cupon_porcentaje: 80 }, 'PUT')).status, 200);
  assert.equal((await t.resolver(dos, true)).status, 409);
  const tres = crypto.randomUUID();
  assert.equal((await pedir(tres)).status, 202);
  t.deAyer(tres);
  const cuatro = crypto.randomUUID();
  assert.equal((await pedir(cuatro)).status, 202);   // la de ayer venció: ya no frena
  assert.equal(t.estado(tres).estado, 'rechazada');
  assert.equal((await t.caja(`/api/ventas/${venta}/retirar-solicitud`, { id: cuatro })).status, 200);
  assert.equal((await t.resolver(cuatro, true)).status, 409);
  assert.equal(t.stock(), antes);
  assert.equal(t.vales().length, 0);
});

test('dentro del plazo «solicitar» no estorba: el cajero da el cupón solo, sin pedir a nadie', async () => {
  const t = await montar();
  const { venta, pedir } = await t.vieja();
  const hoy = new Date().toISOString();
  t.db.prepare('update ventas set creado_en = ?, registrado_en = ? where id = ?').run(hoy, hoy, venta);
  assert.equal((await pedir(crypto.randomUUID())).status, 201);
  assert.equal(t.db.prepare('select count(*) as n from solicitudes').get()!.n, 0);
});

test('una devolución en cupón pendiente frena vender «en la mano» solo su pieza', async () => {
  const t = await montar();
  const { linea, pedir } = await t.vieja();
  await pedir(crypto.randomUUID());
  const { COMPROMISOS_SQL } = await import('./venta-en-mano.ts');
  const libre = () => t.db.prepare(`select ${COMPROMISOS_SQL} as libre`).get(PRODUCTO, PRODUCTO, PRODUCTO)!.libre;
  assert.equal(libre(), 0);
  t.db.prepare(`update solicitudes set datos = json_set(datos, '$.lineas[0].linea', ?)`).run(linea + 1);
  assert.equal(libre(), 1);
});
