// node --test src/no-la-encuentro.test.ts
// #1259: «No la encuentro» en un apartado que no es en línea: primero otra pieza; si no, el dinero queda como saldo a favor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';

const CAJA_SALK = 'cajasalk@prueba.mx';
const uno = <T>(f: T) => ({ ...(f as object) });

function montar() {
  const t = tienda();
  t.db.prepare("insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'Caja Salk', 'cajero', 1, 'salk', '', '')").run(CAJA_SALK);
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const pedir = async (quien: string, ruta: string, cuerpo?: unknown) => { como(quien); const r = await t.pedir(ruta, cuerpo); await t.esperar?.(); return r; };
  let n = 500;
  const pieza = (precio: number, stock: number) => {
    const id = crypto.randomUUID();
    const codigo = `ED-${String(++n).padStart(6, '0')}`;
    t.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, estado_analisis, foto_key, semana_ingreso, creado_en, actualizado_en)
      values (?, ?, ?, ?, ?, 'listo', 'fotos/x.jpg', 'S40', '', '')`).run(id, codigo, `Pieza ${n}`, precio, stock);
    return { id, codigo };
  };
  const apartar = async (productos: string[], extra: Record<string, unknown> = {}) => {
    const r = await pedir(DUENO, '/api/pedidos', { id: crypto.randomUUID(), lineas: productos.map((producto_id) => ({ producto_id, cantidad: 1 })),
      cliente: 'Ana', telefono: '4441234567', entrega: 'tienda', anticipo: 10000, forma_pago: 'efectivo', caja: 'Caja 1', ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return r.cuerpo.pedido as { id: string; folio: number };
  };
  const falta = (quien: string, folio: number, producto: string, cuerpo: Record<string, unknown>) =>
    pedir(quien, `/api/avisos/pedidos/${folio}/${producto}/faltante`, cuerpo);
  const pedido = (id: string) => uno(t.db.prepare('select estado, saldo, envio from pedidos where id = ?').get(id)) as { estado: string; saldo: number; envio: number };
  const stock = (id: string) => (t.db.prepare('select stock from productos where id = ?').get(id) as { stock: number }).stock;
  const lineas = (id: string) => t.db.prepare('select producto_id from pedido_lineas where pedido_id = ?').all(id).map((f) => (f as { producto_id: string }).producto_id);
  const ajustes = () => t.db.prepare('select producto_id, motivo, cantidad, tienda from conteo_ajustes').all().map(uno);
  return { ...t, pedir, pieza, apartar, falta, pedido, stock, lineas, ajustes };
}

test('sin otra pieza: el apartado se cancela con saldo a favor, sin dinero fuera del cajón; la faltante queda como ajuste y no vuelve a la venta', async () => {
  const m = montar();
  const a = m.pieza(25000, 1);
  const p = await m.apartar([a.id]);
  const movimientos = () => (m.db.prepare('select (select count(*) from retiros) + (select count(*) from devoluciones) + (select count(*) from ventas) as n').get() as { n: number }).n;
  const cuerpo = { id: crypto.randomUUID(), sin_otra: true };
  const r = await m.falta(DUENO, p.folio, a.id, cuerpo);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(m.pedido(p.id), { estado: 'cancelado', saldo: 10000, envio: 0 });
  assert.equal(m.stock(a.id), 0);
  assert.deepEqual(m.ajustes(), [{ producto_id: a.id, motivo: 'no encontrada', cantidad: 1, tienda: 'soledad' }]);
  assert.equal(movimientos(), 0);
  assert.equal((await m.falta(DUENO, p.folio, a.id, cuerpo)).status, 200, 'reintento');
  assert.equal(m.ajustes().length, 1);
});

test('con otra pieza: cambia en el mismo apartado, conserva el dinero y aparta la nueva una sola vez', async () => {
  const m = montar();
  const a = m.pieza(25000, 1);
  const b = m.pieza(30000, 2);
  const p = await m.apartar([a.id]);
  const cuerpo = { id: crypto.randomUUID(), sustituto: b.codigo };
  const r = await m.falta(DUENO, p.folio, a.id, cuerpo);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.saldo, r.cuerpo.faltante, r.cuerpo.cancelado], [10000, 20000, false]);
  assert.deepEqual(m.lineas(p.id), [b.id]);
  assert.deepEqual([m.stock(a.id), m.stock(b.id)], [0, 1]);
  assert.equal((await m.falta(DUENO, p.folio, a.id, cuerpo)).status, 200);
  assert.equal(m.stock(b.id), 1);
});

test('con más piezas y sin otra: solo sale la faltante y el dinero sigue en el apartado', async () => {
  const m = montar();
  const a = m.pieza(25000, 1);
  const b = m.pieza(30000, 1);
  const p = await m.apartar([a.id, b.id]);
  assert.equal((await m.falta(DUENO, p.folio, a.id, { id: crypto.randomUUID(), sin_otra: true })).status, 200);
  assert.deepEqual(m.pedido(p.id), { estado: 'apartado', saldo: 10000, envio: 0 });
  assert.deepEqual(m.lineas(p.id), [b.id]);
});

test('solo la tienda que tiene la pieza; la consulta da el WhatsApp para ofrecer otra; sin elegir o con una pieza que no sirve no cambia nada', async () => {
  const m = montar();
  const a = m.pieza(25000, 1);
  const agotada = m.pieza(30000, 0);
  const p = await m.apartar([a.id]);
  const ruta = `/api/avisos/pedidos/${p.folio}/${a.id}/faltante`;
  assert.equal((await m.pedir(CAJA_SALK, ruta)).status, 403);
  assert.equal((await m.falta(CAJA_SALK, p.folio, a.id, { id: crypto.randomUUID(), sin_otra: true })).status, 403);
  const visto = await m.pedir(DUENO, ruta);
  assert.deepEqual([visto.status, visto.cuerpo.telefono, visto.cuerpo.cliente], [200, '4441234567', 'Ana']);
  for (const cuerpo of [{ id: crypto.randomUUID() }, { id: crypto.randomUUID(), sustituto: agotada.codigo }, { id: crypto.randomUUID(), sustituto: 'ED-999999' }])
    assert.notEqual((await m.falta(DUENO, p.folio, a.id, cuerpo)).status, 200);
  assert.deepEqual([m.pedido(p.id).estado, m.lineas(p.id), m.ajustes().length], ['apartado', [a.id], 0]);
});

test('envío que con el cambio queda pagado: se liquida una vez y lo que sobra queda como saldo a favor', async () => {
  const m = montar();
  const a = m.pieza(25000, 1);
  const b = m.pieza(30000, 1);
  const p = await m.apartar([a.id, b.id], { entrega: 'envio' });
  assert.equal((await m.pedir(DUENO, `/api/pedidos/${p.folio}/abonos`, { id: crypto.randomUUID(), importe: 30000, forma_pago: 'efectivo', caja: 'Caja 1' })).status, 200);
  const cuerpo = { id: crypto.randomUUID(), sin_otra: true };
  assert.equal((await m.falta(DUENO, p.folio, b.id, cuerpo)).status, 200);
  assert.equal((await m.falta(DUENO, p.folio, b.id, cuerpo)).status, 200);
  assert.deepEqual(m.pedido(p.id), { estado: 'vendido', saldo: 5100, envio: 9900 });
  assert.deepEqual(m.db.prepare('select total, anticipo, efectivo from ventas').all().map((f) => ({ ...f })), [{ total: 34900, anticipo: 34900, efectivo: 0 }]);
});
