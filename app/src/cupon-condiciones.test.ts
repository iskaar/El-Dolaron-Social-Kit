// node --test src/cupon-condiciones.test.ts
// #1339: cupones que valen en una sola tienda y se usan completos en una sola compra. Contra SQLite real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { cuponAMedias, pagoConDolarones, textoCuponAMedias } from '../public/venta.js';

const PRECIO = 25000;

function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, caja, tienda, creado_en, actualizado_en) values
    ('salk@prueba.mx', 'Salk', 'cajero', 1, '', 'salk', '', ''), ('sol@prueba.mx', 'Sol', 'cajero', 1, '', 'soledad', '', '')`).run();
  t.db.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 20, '')
    on conflict do update set unidades = 20`).run(PRODUCTO);
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const emitir = async (extra: Record<string, unknown> = {}) => {
    como(DUENO);
    const id = crypto.randomUUID();
    const r = await t.pedir('/api/cupones', { id, importe: 50000, motivo: 'prueba', ...extra });
    return { id, r, codigo: r.cuerpo.cupon?.codigo as string };
  };
  const en = (lugar: 'salk' | 'soledad') => como(lugar === 'salk' ? 'salk@prueba.mx' : 'sol@prueba.mx');
  const buscar = (lugar: 'salk' | 'soledad', codigo: string) => { en(lugar); return t.pedir('/api/vales/buscar', { codigo }); };
  const vender = (lugar: 'salk' | 'soledad', cantidad: number, codigo_vale: unknown, dolarones: number, extra: Record<string, unknown> = {}) => {
    en(lugar);
    return t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad }], forma_pago: 'efectivo',
      efectivo: PRECIO * cantidad - dolarones, codigo_vale, dolarones, caja: lugar === 'salk' ? 'Salk 1' : 'Caja 1', ...extra });
  };
  const resta = (id: string) => t.db.prepare('select restante from vales_dolarones where id = ?').get(id)!.restante;
  const ventas = () => t.db.prepare('select count(*) as n from ventas').get()!.n;
  return { ...t, como, emitir, buscar, vender, resta, ventas };
}

test('sin condiciones el cupón queda como siempre: en cualquier tienda y en partes', async () => {
  const t = montar();
  try {
    const { id, codigo, r } = await t.emitir();
    assert.deepEqual([r.cuerpo.cupon.solo_tienda, r.cuerpo.cupon.una_compra], [null, 0]);
    assert.equal((await t.buscar('salk', codigo)).cuerpo.una_compra, false);
    assert.equal((await t.vender('salk', 1, codigo, PRECIO)).status, 201);
    assert.equal(t.resta(id), 25000);
    assert.equal((await t.vender('soledad', 1, codigo, PRECIO)).status, 201);
    assert.equal(t.resta(id), 0);
    assert.equal((await t.emitir({ solo_tienda: 'luna' })).r.status, 400);
  } finally { t.db.close(); }
});

test('de una sola tienda: otra caja no lo carga ni lo cobra, aunque se salte la búsqueda; en la suya sí', async () => {
  const t = montar();
  try {
    const { id, codigo } = await t.emitir({ solo_tienda: 'salk' });
    const ajena = await t.buscar('soledad', codigo);
    assert.equal(ajena.status, 409);
    assert.match(ajena.cuerpo.error, /solo vale en Avenida Salk/);
    const cobro = await t.vender('soledad', 2, codigo, 50000);
    assert.equal(cobro.status, 409);
    assert.match(cobro.cuerpo.error, /solo vale en Avenida Salk/);
    assert.deepEqual([t.resta(id), t.ventas()], [50000, 0]);
    assert.equal((await t.buscar('salk', codigo)).status, 200);
    assert.equal((await t.vender('salk', 2, codigo, 50000)).status, 201);
    assert.equal(t.resta(id), 0);
  } finally { t.db.close(); }
});

test('de una sola compra: no se gasta en partes ni pierde saldo; cancelar la compra lo regresa completo', async () => {
  const t = montar();
  try {
    const { id, codigo } = await t.emitir({ una_compra: true });
    assert.equal((await t.buscar('soledad', codigo)).cuerpo.una_compra, true);
    const chico = await t.vender('soledad', 1, codigo, PRECIO);
    assert.equal(chico.status, 409);
    assert.match(chico.cuerpo.error, /una sola compra: al ticket le faltan \$250/);
    const parte = await t.vender('soledad', 3, codigo, 10000);   // el ticket alcanza, pero se pidió solo una parte
    assert.equal(parte.status, 409);
    assert.match(parte.cuerpo.error, /úsalo completo o quítalo/);
    assert.deepEqual([t.resta(id), t.ventas()], [50000, 0]);

    const venta = crypto.randomUUID();
    assert.equal((await t.vender('soledad', 3, codigo, 50000, { id: venta })).status, 201);
    assert.equal(t.resta(id), 0);
    t.como(DUENO);
    const cancelada = await t.pedir(`/api/ventas/${venta}/cancelar`, { motivo: 'prueba', caja: 'Caja 1' });
    assert.equal(cancelada.status, 200, JSON.stringify(cancelada.cuerpo));
    assert.equal(t.resta(id), 50000);
    assert.equal((await t.vender('soledad', 1, codigo, PRECIO)).status, 409);
  } finally { t.db.close(); }
});

test('junto con otro cupón que vence antes, el de una sola compra se gasta primero y completo', async () => {
  const t = montar();
  try {
    const comun = await t.emitir({ importe: 10000 });
    t.db.prepare('update vales_dolarones set vence_en = ? where id = ?').run(new Date(Date.now() + 86_400_000).toISOString(), comun.id);
    const unico = await t.emitir({ una_compra: true });
    assert.equal((await t.vender('soledad', 2, [comun.codigo, unico.codigo], 50000)).status, 201);
    assert.deepEqual([t.resta(unico.id), t.resta(comun.id)], [0, 10000]);
  } finally { t.db.close(); }
});

test('pedido a gerencia: ve las condiciones y el cupón aprobado las conserva', async () => {
  const t = montar();
  try {
    t.como('sol@prueba.mx');
    const id = crypto.randomUUID();
    assert.equal((await t.pedir('/api/cupones', { id, importe: 50000, motivo: 'prueba', caja: 'Caja 1', solicitar: true, solo_tienda: 'salk', una_compra: true })).status, 202);
    t.como(DUENO);
    const [s] = (await t.pedir('/api/solicitudes/cupones', undefined, 'GET')).cuerpo as any[];
    assert.deepEqual([s.tienda, s.condiciones], ['soledad', 'Solo vale en Avenida Salk · Se usa completo en una sola compra']);
    assert.equal((await t.pedir(`/api/solicitudes/${id}/resolver`, { aprobar: true })).status, 200);
    const { cupon } = (await t.pedir('/api/cupones', { id })).cuerpo;
    assert.deepEqual([cupon.solo_tienda, cupon.una_compra], ['salk', 1]);
  } finally { t.db.close(); }
});

test('la caja lo sabe antes de cobrar en la terminal: a medias no está autorizado y dice cuánto falta', () => {
  const vence = new Date(Date.now() + 86_400_000).toISOString();
  const cupon = { codigo: 'a', disponible: 150000, expira_en: vence, una_compra: true };
  const pago = (total: number, usados: number, extra = {}) =>
    pagoConDolarones({ socio: { vale: true, disponible: 150000 }, vales: [cupon], codigoSocio: 'a', total, usados, ...extra });
  assert.equal(pago(90000, 90000).autorizado, false);
  assert.equal(textoCuponAMedias(pago(90000, 90000).aMedias!, 90000),
    'El cupón de 1,500 D se usa completo en una sola compra: al ticket le faltan $600. Agrega piezas o quita el cupón.');
  assert.equal(pago(160000, 150000).autorizado, true);
  assert.equal(pago(90000, 90000, { ahora: 0 }).autorizado, true);   // reintento de un cobro en duda: el servidor contesta `duplicada`
  assert.equal(cuponAMedias([cupon, { ...cupon, codigo: 'b', disponible: 50000 }], 150000), null);   // el que no hace falta no se toca
  assert.equal(cuponAMedias([{ ...cupon, una_compra: false }], 100), null);
});
