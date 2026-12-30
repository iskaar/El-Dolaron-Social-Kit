// node --test src/nomina-recibo.test.ts
// #816, entrega 3: los días del recibo de pago contra la base completa. Personas e importes sintéticos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda, DUENO } from './prueba-d1.ts';
import { cerrarDias, anotarDia } from './nomina-reloj.ts';
import { reciboHtml } from '../public/nomina-recibo.js';

const A = '11111111-1111-4111-8111-111111111111';
const PAGO = 10_000;
/** 03:00 de la tienda de ese día. El 1 de noviembre de 2026 es domingo; el lunes 16 es festivo. */
const corrida = (dia: string) => Date.parse(`${dia}T09:00:00Z`);
type T = ReturnType<typeof tienda>;

/** Descansa el domingo. `desde`: arranque del reloj; '' = apagado. */
function con(desde: string, alta = '2026-11-02T15:00:00.000Z') {
  const t = tienda();
  t.db.prepare(`update config set valor = ? where clave = 'nomina_reloj_desde'`).run(desde);
  t.db.prepare(`insert into empleados (id, nombre, periodo, pago_dia, dias, pin_hash, creado_en) values (?, 'Persona A', 'quincenal', ?, '[1,2,3,4,5,6]', 'x:y', ?)`).run(A, PAGO, alta);
  return t;
}
const anotar = async (t: T, fecha: string, marca: string, ahora: number) => {
  const r = await anotarDia(new Request('https://caja.prueba/', { method: 'PUT', body: JSON.stringify({ empleado_id: A, fecha, marca, nota: '' }) }), t.env, DUENO, ahora);
  assert.equal(r.status, 200, `${fecha} ${marca}: ${await r.clone().text()}`);
};
/** Un pago al mediodía de la tienda. */
const pagar = (t: T, id: string, fecha: string, hora = '18:00:00') => {
  t.db.prepare(`insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, nota, creado_por, creado_en) values (?, ?, ?, 'pago', -1, '', 'x', ?)`).run(id, A, fecha, `${fecha}T${hora}.000Z`);
};
/** «Día trabajado» y «Quitar día» como los escribe la pantalla, con su hora. */
const diaManual = (t: T, fecha: string, creado = `${fecha}T20:00:00.000Z`) => {
  t.db.prepare(`insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, nota, creado_por, creado_en) values (?, ?, ?, 'devengo', ?, '', 'x', ?)`).run(`devengo:${A}:${fecha}`, A, fecha, PAGO, creado);
  t.db.prepare(`insert into asistencias (empleado_id, fecha, entrada, origen) values (?, ?, ?, 'manual')`).run(A, fecha, `${fecha}T18:00:00.000Z`);
};
const quitarDia = (t: T, fecha: string, creado: string) => {
  t.db.prepare(`insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, nota, creado_por, creado_en) values (?, ?, ?, 'ajuste', ?, '', 'x', ?)`).run(`q:${fecha}`, A, fecha, -PAGO, creado);
  t.db.prepare('delete from asistencias where empleado_id = ? and fecha = ?').run(A, fecha);
};
const recibo = async (t: T, pago: string) => {
  const r = await t.pedir(`/api/nomina/${A}/recibo?pago=${pago}`, undefined, 'GET');
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  return r.cuerpo;
};

test('vacaciones, permisos y festivo descansado se pagan pero no salen como trabajados', async () => {
  const t = con('2026-11-02');
  const antes = corrida('2026-11-02');
  await anotar(t, '2026-11-03', 'vacaciones', antes);
  await anotar(t, '2026-11-04', 'vacaciones', antes);
  await anotar(t, '2026-11-05', 'con_goce', antes);
  await anotar(t, '2026-11-06', 'sin_goce', antes);
  await anotar(t, '2026-11-07', 'falta', antes);
  await anotar(t, '2026-11-16', 'festivo_descansado', antes);
  await cerrarDias(t.env, corrida('2026-11-17'));
  pagar(t, 'p1', '2026-11-17');
  // Del 2 al 16 hay 13 días asignados: 7 trabajados, 4 pagados sin trabajar, un permiso sin goce y una falta.
  assert.deepEqual(await recibo(t, 'p1'), {
    desde: '2026-11-02', hasta: '2026-11-17', devengado: 11 * PAGO, trabajados: 7,
    pagados: [{ nombre: 'Vacaciones', dias: 2 }, { nombre: 'Permiso con goce', dias: 1 }, { nombre: 'Festivo descansado', dias: 1 }],
    correcciones: [], faltas: 1, retardos: 0, bono: 0,
  });
});

test('un día corregido antes de pagarlo cuenta como quedó, aunque la corrección no mueva dinero', async () => {
  const t = con('2026-11-02');
  await cerrarDias(t.env, corrida('2026-11-08'));   // del lunes 2 al sábado 7: seis trabajados
  await anotar(t, '2026-11-03', 'vacaciones', corrida('2026-11-08'));   // misma paga: el libro no se mueve
  await anotar(t, '2026-11-04', 'falta', corrida('2026-11-08'));
  await anotar(t, '2026-11-05', 'falta', corrida('2026-11-08'));
  await anotar(t, '2026-11-05', '', corrida('2026-11-08'));             // y se arrepintió: sí trabajó
  pagar(t, 'p1', '2026-11-08');
  const r = await recibo(t, 'p1');
  assert.deepEqual([r.trabajados, r.pagados, r.faltas, r.devengado], [4, [{ nombre: 'Vacaciones', dias: 1 }], 1, 5 * PAGO]);
});

test('la corrección de un día ya pagado sale en su renglón: no se cuenta otra vez ni estira el periodo', async () => {
  const t = con('2026-11-02');
  await anotar(t, '2026-11-04', 'falta', corrida('2026-11-02'));
  await cerrarDias(t.env, corrida('2026-11-08'));
  pagar(t, 'p1', '2026-11-08');
  assert.deepEqual([(await recibo(t, 'p1')).trabajados, (await recibo(t, 'p1')).faltas], [5, 1]);
  await cerrarDias(t.env, corrida('2026-11-15'));                       // del lunes 9 al sábado 14
  await anotar(t, '2026-11-04', '', corrida('2026-11-15'));             // sí había trabajado
  await anotar(t, '2026-11-05', 'falta', corrida('2026-11-15'));        // y este no
  pagar(t, 'p2', '2026-11-15');
  const r = await recibo(t, 'p2');
  assert.deepEqual([r.desde, r.trabajados, r.faltas, r.devengado], ['2026-11-08', 6, 0, 6 * PAGO]);
  assert.deepEqual(r.correcciones, [{ fecha: '2026-11-04', nombre: 'Trabaja', importe: PAGO }, { fecha: '2026-11-05', nombre: 'Falta', importe: -PAGO }]);
});

test('cada día sale en un solo recibo, también el día en que se paga', async () => {
  const t = con('2026-11-02');
  await cerrarDias(t.env, corrida('2026-11-10'));                       // hasta el lunes 9
  pagar(t, 'p1', '2026-11-10');
  await anotar(t, '2026-11-10', 'falta', corrida('2026-11-10') + 12 * 3_600_000);   // el martes 10, después de pagarle
  await cerrarDias(t.env, corrida('2026-11-13'));
  pagar(t, 'p2', '2026-11-13');
  const [uno, dos] = [await recibo(t, 'p1'), await recibo(t, 'p2')];
  assert.deepEqual([uno.trabajados, uno.faltas, dos.trabajados, dos.faltas], [7, 0, 2, 1]);
});

test('con el reloj apagado: los días anotados a mano, los que se quitaron y las faltas, como siempre', async () => {
  const t = con('');
  for (const d of ['2026-11-02', '2026-11-03', '2026-11-04']) diaManual(t, d);
  quitarDia(t, '2026-11-03', '2026-11-04T21:00:00.000Z');
  pagar(t, 'p1', '2026-11-05', '22:00:00');
  const r = await recibo(t, 'p1');
  assert.deepEqual([r.desde, r.trabajados, r.pagados, r.faltas, r.devengado], ['2026-11-02', 2, [], 2, 2 * PAGO]);   // faltas: el 3 y el 5
  // Pagadas a mano y anotadas como vacaciones en el calendario: el recibo dice lo mismo que el calendario.
  diaManual(t, '2026-11-06');
  await anotar(t, '2026-11-06', 'vacaciones', corrida('2026-11-06'));
  pagar(t, 'p2', '2026-11-07');
  assert.deepEqual([(await recibo(t, 'p2')).trabajados, (await recibo(t, 'p2')).pagados], [0, [{ nombre: 'Vacaciones', dias: 1 }]]);
});

test('el bono del recibo suma todo el del periodo; lo que devuelve una baja no cierra un periodo', async () => {
  const t = con('');
  diaManual(t, '2026-11-02');
  const suma = (id: string, tipo: string, importe: number, creado: string) => t.db.prepare(
    `insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, nota, creado_por, creado_en) values (?, ?, '2026-11-03', ?, ?, '', 'x', ?)`).run(id, A, tipo, importe, creado);
  suma('semanal', 'bono', 700, '2026-11-03T10:00:00.000Z');
  suma('devuelto', 'pago', 50, '2026-11-03T11:00:00.000Z');
  suma('p1:bono', 'bono', 300, '2026-11-04T18:00:00.000Z');
  pagar(t, 'p1', '2026-11-04');
  const r = await recibo(t, 'p1');
  assert.deepEqual([r.trabajados, r.bono], [1, 1000]);
});

test('la ruta: solo quien ve nómina, solo pagos de esa persona, y el de una baja solo gerencia', async () => {
  const t = con('');
  diaManual(t, '2026-11-02');
  pagar(t, 'p1', '2026-11-03');
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('aux@prueba.mx', 'Auxiliar', 'auxiliar', 1, '', ''), ('cajero@prueba.mx', 'Cajero', 'cajero', 1, '', '')`).run();
  const estado = async (ruta: string) => (await t.pedir(ruta, undefined, 'GET')).status;
  const ruta = `/api/nomina/${A}/recibo?pago=p1`;
  assert.equal(await estado(ruta), 200);
  for (const mala of [`/api/nomina/${A}/recibo`, `/api/nomina/${A}/recibo?pago=devengo:${A}:2026-11-02`, `/api/nomina/22222222-2222-4222-8222-222222222222/recibo?pago=p1`]) assert.equal(await estado(mala), 404, mala);
  t.env.DEV_USUARIO = 'cajero@prueba.mx';
  assert.equal(await estado(ruta), 403);
  t.env.DEV_USUARIO = 'aux@prueba.mx';
  assert.equal(await estado(ruta), 200);
  t.db.prepare('update empleados set activo = 0').run();
  assert.equal(await estado(ruta), 404);
  t.env.DEV_USUARIO = DUENO;
  assert.equal(await estado(ruta), 200);
});

test('el recibo impreso dice trabajados, pagados sin trabajar y correcciones; /nomina ya no cuenta días por su cuenta', () => {
  const datos = { desde: '2026-11-02', hasta: '2026-11-17', devengado: 50_000, trabajados: 3, pagados: [{ nombre: 'Vacaciones', dias: 2 }, { nombre: 'Permiso con goce', dias: 1 }],
    correcciones: [{ fecha: '2026-10-30', nombre: 'Falta', importe: -PAGO }], faltas: 0, retardos: 0, bono: 0 };
  const pago = { importe: 50_000, abono: 0, origen: 'caja', caja: 'Caja <1>' };
  const html = reciboHtml('Ana <b>', datos, pago);
  assert.match(html, /Ana &lt;b&gt;/);
  assert.match(html, /Días trabajados: 3</);
  assert.match(html, /Días pagados sin trabajar: 3 \(Vacaciones: 2 días; Permiso con goce: 1 día\)/);
  assert.match(html, /viernes, 30 de octubre de 2026 \(quedó como Falta\): −\$100\.00/);
  assert.match(html, /Sale de: Caja &lt;1&gt;/);
  assert.doesNotMatch(reciboHtml('Ana', { ...datos, pagados: [], correcciones: [] }, pago), /sin trabajar|Corrección/);
  assert.doesNotMatch(readFileSync('public/nomina.html', 'utf8'), /diasTrabajados/);
});
