// node --test src/regalo-personal.test.ts
// #1337: regalo de fin de año al personal. Cupones de 200 D sin PIN, solo el 31/12/2026: 4 en Soledad y 2 por turno en Salk y Romero.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO } from './prueba-d1.ts';
import { regaloPersonal } from '../public/venta.js';

const MANANA = Date.parse('2026-12-31T17:00:00Z');   // 11:00 en la tienda
const TARDE = Date.parse('2026-12-31T21:30:00Z');    // 15:30

function montar(clave: string) {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, caja, tienda, creado_en, actualizado_en)
    values ('ana@prueba.mx', 'Ana', 'cajero', 1, '', ?, '', '')`).run(clave);
  (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = 'ana@prueba.mx';
  const pedir = (turno?: string) => t.pedir('/api/cupones/personal', { turno });
  const vales = () => t.db.prepare('select id, importe, restante, origen, autor, motivo, vence_en from vales_dolarones order by id').all() as any[];
  return { ...t, pedirRegalo: pedir, vales };
}

test('la regla: solo el 31/12 en hora de la tienda; la tarde abre a las 14:00', () => {
  assert.deepEqual(regaloPersonal('soledad', MANANA).map((t) => [t.turno, t.cupones, t.abierto]), [['dia', 4, true]]);
  for (const s of ['salk', 'romero']) {
    assert.deepEqual(regaloPersonal(s, MANANA).map((t) => [t.turno, t.cupones, t.abierto]), [['manana', 2, true], ['tarde', 2, false]]);
    assert.deepEqual(regaloPersonal(s, '2026-12-31T20:00:00Z').map((t) => t.abierto), [true, true]);
  }
  assert.deepEqual(regaloPersonal('soledad', '2026-12-31T05:59:59Z'), []);
  assert.deepEqual(regaloPersonal('soledad', '2027-01-01T06:00:00Z'), []);
  for (const s of [null, '', 'otra', 'toString']) assert.deepEqual(regaloPersonal(s, MANANA), []);
});

test('Soledad: 4 juntos con una cuenta de cajero; tocar otra vez trae los mismos y uno gastado ya no sale', async (c) => {
  c.mock.timers.enable({ apis: ['Date'], now: MANANA });
  const t = montar('soledad');
  try {
    const r = await t.pedirRegalo('dia');
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    assert.equal(r.cuerpo.cupones.length, 4);
    assert.equal(new Set(r.cuerpo.cupones.map((k: any) => k.codigo)).size, 4);
    assert.ok(t.vales().every((v) => v.importe === 20000 && v.origen === 'manual' && v.autor === 'ana@prueba.mx' && v.vence_en === '2027-01-30T17:00:00.000Z'));
    assert.match(t.vales()[0].motivo, /Regalo de fin de año al personal .*Soledad, todo el equipo, 1 de 4/);

    const otra = await t.pedirRegalo('dia');
    assert.equal(otra.status, 200);
    assert.equal(otra.cuerpo.duplicada, true);
    assert.deepEqual(otra.cuerpo.cupones.map((k: any) => k.codigo), r.cuerpo.cupones.map((k: any) => k.codigo));
    assert.equal(t.vales().length, 4);

    // Paga como cualquier cupón: ticket de $250, 200 D y $50 en efectivo.
    const venta = await t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo',
      efectivo: 5000, codigo_vale: r.cuerpo.cupones[0].codigo, dolarones: 20000, caja: 'Caja 1' });
    assert.equal(venta.status, 201, JSON.stringify(venta.cuerpo));
    assert.equal((await t.pedirRegalo('dia')).cuerpo.cupones.length, 3);
    assert.equal(t.vales().filter((v) => v.motivo.startsWith('Regalo')).length, 4);
  } finally { t.db.close(); }
});

for (const clave of ['salk', 'romero']) test(`${clave}: 2 por turno, la tarde desde las 14:00, 4 en total`, async (c) => {
  c.mock.timers.enable({ apis: ['Date'], now: MANANA });
  const t = montar(clave);
  try {
    assert.equal((await t.pedirRegalo('manana')).cuerpo.cupones.length, 2);
    const temprano = await t.pedirRegalo('tarde');
    assert.equal(temprano.status, 409);
    assert.match(temprano.cuerpo.error, /desde las 2:00 p\. m\./);
    for (const turno of ['dia', 'otro', undefined]) assert.equal((await t.pedirRegalo(turno)).status, 400);
    c.mock.timers.setTime(TARDE);
    assert.equal((await t.pedirRegalo('tarde')).cuerpo.cupones.length, 2);
    for (const turno of ['manana', 'tarde', 'manana', 'tarde']) assert.equal((await t.pedirRegalo(turno)).status, 200);
    assert.equal(t.vales().length, 4);
  } finally { t.db.close(); }
});

test('dos cajas a la vez: un solo juego de cupones', async (c) => {
  c.mock.timers.enable({ apis: ['Date'], now: MANANA });
  const t = montar('soledad');
  try {
    const [a, b] = await Promise.all([t.pedirRegalo('dia'), t.pedirRegalo('dia')]);
    assert.deepEqual(a.cuerpo.cupones.map((k: any) => k.codigo).sort(), b.cuerpo.cupones.map((k: any) => k.codigo).sort());
    assert.equal(t.vales().length, 4);
  } finally { t.db.close(); }
});

test('fuera del 31/12 no se emite nada', async (c) => {
  for (const dia of ['2026-12-30T18:00:00Z', '2027-01-01T18:00:00Z']) {
    c.mock.timers.enable({ apis: ['Date'], now: Date.parse(dia) });
    const t = montar('soledad');
    try {
      assert.equal((await t.pedirRegalo('dia')).status, 409);
      assert.equal(t.vales().length, 0);
    } finally { t.db.close(); c.mock.timers.reset(); }
  }
});
