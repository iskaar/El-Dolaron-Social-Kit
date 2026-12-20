import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda } from './prueba-d1.ts';

// SEG-01 (#1161): el PIN del checador cuenta el intento antes de comparar, como verificarPin en cajeros.ts.
const id = '11111111-1111-4111-8111-111111111111';
const pin = '123456';

async function preparar() {
  const t = tienda();
  await t.pedir(`/api/nomina/empleados/${id}`, {
    nombre: 'Empleado prueba', periodo: 'quincenal', pago_dia: 10000, dias: [0, 1, 2, 3, 4, 5, 6], hora_entrada: '', pin,
  });
  await t.pedir('/api/nomina/config', {
    checador_activo: true, bono_centavos: 0, tolerancia_minutos: 0, retardos_permitidos: 0, faltas_permitidas: 0,
  }, 'PUT');
  return t;
}

test('una ráfaga en paralelo de PIN equivocados solo compara 5 y no deja pasar el correcto', async () => {
  const t = await preparar();
  const intentos = Array.from({ length: 40 }, (_, i) => String(100000 + i));
  const r = await Promise.all([...intentos, pin].map((p) => t.pedir('/api/nomina/entrada', { empleado_id: id, pin: p })));
  const estados = r.map((x) => x.status);
  assert.ok(estados.filter((s) => s === 401).length <= 5, JSON.stringify(estados));
  assert.ok(estados.every((s) => s === 401 || s === 423), JSON.stringify(estados));
  // El correcto, metido al final de la ráfaga, ya no marca la entrada.
  assert.equal(estados.at(-1), 423);
  assert.equal(t.db.prepare('select count(*) n from asistencias where empleado_id=?').get(id)!.n, 0);
  assert.ok(String(t.db.prepare('select pin_bloqueo b from empleados where id=?').get(id)!.b) > new Date().toISOString());
});

test('el PIN correcto limpia los fallos y la entrada se marca', async () => {
  const t = await preparar();
  for (let i = 0; i < 4; i++) assert.equal((await t.pedir('/api/nomina/entrada', { empleado_id: id, pin: '000000' })).status, 401);
  assert.equal((await t.pedir('/api/nomina/entrada', { empleado_id: id, pin })).status, 201);
  assert.equal(t.db.prepare('select pin_fallos n from empleados where id=?').get(id)!.n, 0);
});
