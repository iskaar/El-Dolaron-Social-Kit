/** #1264: con alguien dado de baja, gerencia liquida el saldo; solo gerencia cambia las reglas del bono. Cifras inventadas. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO } from './prueba-d1.ts';
import { permiso, puede } from './cuentas.ts';

const A = '11111111-1111-4111-8111-111111111111';
const AUX = 'aux@prueba.mx';
const hoy = () => new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
const REGLAS = { checador_activo: true, bono_centavos: 111, tolerancia_minutos: 1, retardos_permitidos: 1, faltas_permitidas: 1 };

function armar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, 'Aux', 'auxiliar', 1, '', '')`).run(AUX);
  t.db.prepare(`insert into empleados (id, nombre, periodo, pago_dia, dias, pin_hash, creado_en) values (?, 'Persona Ficticia', 'diario', 1000, '[0,1,2,3,4,5,6]', 'x:y', '2020-01-01T12:00:00Z')`).run(A);
  return t;
}
type Tienda = ReturnType<typeof tienda>;
const como = (t: Tienda, correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
const libro = (t: Tienda, tipo: string, importe: number) =>
  t.db.prepare(`insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, creado_por, creado_en) values (?, ?, '2026-01-05', ?, ?, 'prueba', '2026-01-05T12:00:00Z')`)
    .run(crypto.randomUUID(), A, tipo, importe);
const baja = (t: Tienda) => t.pedir(`/api/nomina/empleados/${A}`, {}, 'DELETE');
const mover = (t: Tienda, tipo: string, importe: number, extra: Record<string, unknown> = {}) =>
  t.pedir('/api/nomina/movimientos', { id: crypto.randomUUID(), empleado_id: A, tipo, fecha: hoy(), importe, origen: 'fuera', pagado_con: 'efectivo', ...extra });
const saldos = async (t: Tienda) => {
  const e = (await t.pedir('/api/nomina')).cuerpo.empleados.find((x: any) => x.id === A);
  return [e.debe, e.adelantos];
};

test('después de la baja gerencia paga lo que se debe y cobra los adelantos, hasta dejar el saldo en cero', async () => {
  const t = armar();
  libro(t, 'devengo', 1000); libro(t, 'adelanto', 1500);
  assert.equal((await baja(t)).status, 200);
  const pago = await mover(t, 'pago', 700, { abono: 300 });
  assert.equal(pago.status, 201, JSON.stringify(pago.cuerpo));
  assert.deepEqual(await saldos(t), [0, 1200]);
  const cuerpo = { id: crypto.randomUUID() };
  assert.equal((await mover(t, 'cobro', 1200, cuerpo)).status, 201);
  assert.equal((await mover(t, 'cobro', 1200, cuerpo)).status, 201, 'repetir no cobra dos veces');
  assert.deepEqual(await saldos(t), [0, 0]);
  assert.equal((await mover(t, 'cobro', 1)).status, 400, 'no se cobra de más');
  assert.equal((await t.pedir(`/api/nomina/${A}/movimientos`)).cuerpo.movimientos.length, 5, 'el historial sigue');
});

test('cobrar también regresa lo pagado de más: entra a la caja de gerencia y baja el gasto de nómina', async () => {
  const t = armar();
  libro(t, 'adelanto', 400); libro(t, 'pago', -250);   // adelanto de 400 y 250 pagados de más
  await baja(t);
  assert.ok((await t.pedir('/api/dinero/arqueos', { id: crypto.randomUUID(), contado: 0, nota: 'inicio' })).status < 300);
  await new Promise((r) => setTimeout(r, 5));
  const r = await mover(t, 'cobro', 650);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual(await saldos(t), [0, 0]);
  const nuevos = t.db.prepare(`select tipo, importe, origen, pagado_con from nomina_movimientos where creado_por <> 'prueba' order by tipo`).all().map((f) => ({ ...f }));
  assert.deepEqual(nuevos, [{ tipo: 'adelanto', importe: -400, origen: 'fuera', pagado_con: 'efectivo' }, { tipo: 'pago', importe: 250, origen: 'fuera', pagado_con: 'efectivo' }]);
  assert.equal((await t.pedir('/api/dinero')).cuerpo.saldo.esperado, 650);
});

test('a una persona dada de baja no se le anotan días, adelantos ni bonos; no checa; y a una activa no se le «cobra»', async () => {
  const t = armar();
  libro(t, 'devengo', 1000);
  assert.equal((await mover(t, 'cobro', 1)).status, 400);
  await t.pedir('/api/nomina/config', REGLAS, 'PUT');
  await baja(t);
  for (const tipo of ['adelanto', 'devengo', 'ajuste']) assert.equal((await mover(t, tipo, 100, { origen: tipo === 'devengo' ? 'manual' : 'fuera' })).status, 409, tipo);
  assert.equal((await mover(t, 'pago', 1000, { bono: 1, nota: 'x' })).status, 400);
  assert.equal((await mover(t, 'cobro', 1, { origen: 'caja' })).status, 400, 'lo que devuelve no entra al cajón');
  assert.equal((await t.pedir('/api/nomina/entrada', { empleado_id: A, pin: '123456' })).status, 404);
});

test('las otras cuentas no ven a la persona dada de baja ni le mueven nada', async () => {
  const t = armar();
  libro(t, 'devengo', 1000);
  t.db.prepare(`insert into nomina_cierres (empleado_id, fecha, marca, asignado, pago_dia, version, cerrado_en) values (?, '2026-01-05', 'trabaja', 1, 1000, 'v', '')`).run(A);
  await baja(t);
  const rango = '/api/nomina/calendario?desde=2026-01-05&hasta=2026-01-11';
  assert.equal((await t.pedir(rango)).cuerpo.personas.length, 1);
  como(t, AUX);
  assert.deepEqual((await t.pedir('/api/nomina')).cuerpo.empleados, []);
  assert.deepEqual((await t.pedir(rango)).cuerpo.personas, []);
  assert.equal((await t.pedir(`/api/nomina/${A}/movimientos`)).status, 404);
  assert.equal((await mover(t, 'pago', 1000)).status, 404);
  assert.equal((await mover(t, 'cobro', 1)).status, 404);
  assert.equal((await t.pedir('/api/nomina/dias', { empleado_id: A, fecha: '2026-01-05', marca: 'falta' }, 'PUT')).status, 404);
});

test('las reglas del bono solo las cambia gerencia; la auxiliar las sigue viendo y conserva lo demás', async () => {
  const t = armar();
  const aux = { correo: AUX, nombre: 'Aux', roles: ['auxiliar'], activo: true } as never;
  assert.equal(puede(aux, permiso('/api/nomina/config', 'PUT')), false);
  assert.equal(puede(aux, permiso('/api/nomina/movimientos', 'POST')), true);
  como(t, AUX);
  assert.equal((await t.pedir('/api/nomina/config', REGLAS, 'PUT')).status, 403);
  const vista = (await t.pedir('/api/nomina')).cuerpo;
  assert.equal(vista.gerencia, false);
  assert.equal(vista.config.bono_centavos, 0);
  assert.equal((await mover(t, 'adelanto', 100)).status, 201);
  como(t, DUENO);
  assert.equal((await t.pedir('/api/nomina/config', REGLAS, 'PUT')).status, 200);
});
