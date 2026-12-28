// node --test src/nomina-reloj.test.ts
// #816: el cierre diario contra la base completa (schema + migraciones). Personas e importes sintéticos.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.ts';
import { tienda, DUENO } from './prueba-d1.ts';
import { cerrarDias, anotarDia } from './nomina-reloj.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const PAGO = 10_000;
/** 03:00 de la tienda de ese día. El 1 de noviembre de 2026 es domingo; el lunes 16 es festivo. */
const corrida = (dia: string) => Date.parse(`${dia}T09:00:00Z`);

type T = ReturnType<typeof tienda>;
const poner = (t: T, clave: string, valor: string) =>
  t.db.prepare('insert into config (clave, valor) values (?, ?) on conflict (clave) do update set valor = excluded.valor').run(clave, valor);
/** Descansa el domingo, salvo que se diga otra cosa. */
function persona(t: T, id: string, mas: { dias?: number[]; pago?: number; alta?: string; ingreso?: string; hora?: string } = {}) {
  t.db.prepare(`insert into empleados (id, nombre, periodo, pago_dia, dias, hora_entrada, pin_hash, creado_en, fecha_ingreso) values (?, ?, 'quincenal', ?, ?, ?, 'x:y', ?, ?)`)
    .run(id, `Persona ${id[0]}`, mas.pago ?? PAGO, JSON.stringify(mas.dias ?? [1, 2, 3, 4, 5, 6]), mas.hora ?? null, mas.alta ?? '2026-01-05T15:00:00.000Z', mas.ingreso ?? '');
}
function encendido(desde = '2026-11-02', mas = {}) {
  const t = tienda();
  poner(t, 'nomina_reloj_desde', desde);
  persona(t, A, mas);
  return t;
}
const anotar = async (t: T, fecha: string, marca: string, ahora = corrida('2026-11-20'), id = A) => {
  const r = await anotarDia(new Request('https://caja.prueba/', { method: 'PUT', body: JSON.stringify({ empleado_id: id, fecha, marca, nota: '' }) }), t.env, DUENO, ahora);
  return { status: r.status, cuerpo: await r.json() as Record<string, any> };
};
const movimientos = (t: T, id = A) => t.db.prepare('select id, fecha, tipo, importe, nota, creado_por from nomina_movimientos where empleado_id = ? order by fecha, rowid').all(id) as Record<string, any>[];
const saldo = (t: T, id = A) => Number(t.db.prepare('select coalesce(sum(importe), 0) n from nomina_movimientos where empleado_id = ?').get(id)!.n);
const trabajados = (t: T, id = A) => t.db.prepare('select fecha from asistencias where empleado_id = ? order by fecha').all(id).map((f) => f.fecha);
const cierre = (t: T, fecha: string, id = A) => t.db.prepare('select marca, asignado, pago_dia from nomina_cierres where empleado_id = ? and fecha = ?').get(id, fecha);
const foto = (t: T) => JSON.stringify(['nomina_movimientos', 'asistencias', 'nomina_cierres', 'nomina_dias', 'empleados', 'config', 'retiros'].map((x) => t.db.prepare(`select * from ${x} order by 1, 2`).all()));

/* ---------- apagado ---------- */

test('apagado (la llave vacía de la migración, ausente o mal escrita) no escribe nada, ni por el cron de verdad', async () => {
  for (const valor of ['', null, '20261102', '2026-02-31', 'hoy']) {
    const t = tienda();
    persona(t, A);
    assert.equal(t.db.prepare(`select valor from config where clave = 'nomina_reloj_desde'`).get()!.valor, '');   // así la deja la migración
    if (valor === null) t.db.prepare(`delete from config where clave = 'nomina_reloj_desde'`).run(); else poner(t, 'nomina_reloj_desde', valor);
    const antes = foto(t);
    const sentencias: string[] = [];
    const base = t.env.DB;
    const env = { ...t.env, DB: { ...base, prepare: (sql: string) => { sentencias.push(sql); return base.prepare(sql); } } } as Env;
    assert.equal(await cerrarDias(env, corrida('2026-11-20')), 0);
    assert.ok(sentencias.length > 0 && sentencias.every((s) => /^\s*select/i.test(s)), sentencias.join('\n'));
    await worker.scheduled!({ scheduledTime: corrida('2026-11-20') } as never, t.env, t.ctx as never);
    await t.esperar(); await t.esperar();
    assert.equal(foto(t), antes, String(valor));
  }
});

test('antes de su fecha de arranque tampoco escribe', async () => {
  const t = encendido('2026-11-20');
  assert.equal(await cerrarDias(t.env, corrida('2026-11-20')), 0);
  assert.equal(movimientos(t).length, 0);
});

/* ---------- el cierre ---------- */

test('el cron de las 03:00 cierra el día anterior: suma el pago del día, lo cuenta como trabajado y no toca hoy', async () => {
  const t = encendido('2026-11-03', { hora: '10:00' });
  await worker.scheduled!({ scheduledTime: corrida('2026-11-04') + 15 * 60_000 } as never, t.env, t.ctx as never);   // la corrida de 03:15 no es la diaria
  await t.esperar(); await t.esperar();
  assert.equal(movimientos(t).length, 0);
  await worker.scheduled!({ scheduledTime: corrida('2026-11-04') } as never, t.env, t.ctx as never);
  await t.esperar(); await t.esperar();
  assert.deepEqual(movimientos(t).map((m) => ({ ...m })), [
    { id: `devengo:${A}:2026-11-03`, fecha: '2026-11-03', tipo: 'devengo', importe: PAGO, nota: 'Reloj: Trabaja', creado_por: 'reloj' }]);
  assert.deepEqual({ ...t.db.prepare('select fecha, entrada, origen from asistencias').get() }, { fecha: '2026-11-03', entrada: '2026-11-03T16:00:00.000Z', origen: 'manual' });
});

test('cada marca hace lo que dice la tabla, y el descanso semanal no suma', async () => {
  const t = encendido();   // del lunes 2 al domingo 15; descansa en domingo
  const semana: [string, string][] = [['2026-11-03', 'movido'], ['2026-11-04', 'vacaciones'], ['2026-11-05', 'con_goce'], ['2026-11-06', 'sin_goce'], ['2026-11-07', 'incapacidad'],
    ['2026-11-08', 'extra'], ['2026-11-09', 'falta']];
  for (const [fecha, marca] of semana) assert.equal((await anotar(t, fecha, marca, corrida('2026-11-02'))).status, 200, marca);
  assert.equal(movimientos(t).length, 0);   // anotar un día por venir no mueve dinero
  assert.equal(await cerrarDias(t.env, corrida('2026-11-12')), 10);   // 2 al 11
  assert.deepEqual(movimientos(t).map((m) => [m.fecha.slice(8), m.importe]), [['02', PAGO], ['04', PAGO], ['05', PAGO], ['08', PAGO], ['10', PAGO], ['11', PAGO]]);
  assert.deepEqual(trabajados(t), ['2026-11-02', '2026-11-08', '2026-11-10', '2026-11-11']);
  assert.equal(cierre(t, '2026-11-09')!.marca, 'falta');
  await cerrarDias(t.env, corrida('2026-11-16'));
  assert.equal(cierre(t, '2026-11-15')!.marca, 'descanso');
  assert.equal(movimientos(t).some((m) => m.fecha === '2026-11-15'), false);
});

test('repetir la corrida no duplica', async () => {
  const t = encendido();
  await cerrarDias(t.env, corrida('2026-11-07'));
  const antes = foto(t);
  assert.equal(await cerrarDias(t.env, corrida('2026-11-07')), 0);
  assert.equal(await cerrarDias(t.env, corrida('2026-11-07')), 0);
  assert.equal(foto(t), antes);
  assert.equal(saldo(t), 5 * PAGO);
});

test('una corrida perdida (y una que falla a la mitad) se recupera en la siguiente, sin huecos ni dobles', async () => {
  const t = encendido();
  persona(t, B, { pago: 7_000 });
  await cerrarDias(t.env, corrida('2026-11-04'));   // 2 y 3
  // El 5 falla dentro del batch: no debe quedar ni el cierre ni el dinero ni el día trabajado.
  const base = t.env.DB;
  const roto = { ...t.env, DB: { ...base, batch: (s: any[]) => base.batch([...s, base.prepare('insert into nomina_movimientos (id) values (null)')]) } } as Env;
  const antes = foto(t);
  await assert.rejects(cerrarDias(roto, corrida('2026-11-05')));
  assert.equal(foto(t), antes);
  // El 6 ni corrió. El 7 cierra 4, 5 y 6.
  assert.equal(await cerrarDias(t.env, corrida('2026-11-07')), 6);
  assert.deepEqual([saldo(t), saldo(t, B)], [5 * PAGO, 5 * 7_000]);
  assert.equal(new Set(movimientos(t).map((m) => m.fecha)).size, 5);
});

test('dos corridas a la vez pagan una sola vez', async () => {
  const t = encendido();
  persona(t, B, { pago: 7_000 });
  const cerrados = await Promise.all([1, 2, 3, 4].map(() => cerrarDias(t.env, corrida('2026-11-09'))));
  assert.equal(cerrados.reduce((s, n) => s + n, 0), 14);
  assert.deepEqual([saldo(t), saldo(t, B)], [6 * PAGO, 6 * 7_000]);
  assert.equal(t.db.prepare('select count(*) n from nomina_cierres').get()!.n, 14);
});

test('una marca que entra mientras el reloj calcula no se pierde: ese día se vuelve a leer', async () => {
  const t = encendido('2026-11-03');
  const base = t.env.DB;
  let metida = false;
  const env = { ...t.env, DB: { ...base, batch: async (s: any[]) => {
    if (!metida) { metida = true; await anotar(t, '2026-11-03', 'sin_goce', corrida('2026-11-04')); }
    return base.batch(s);
  } } } as Env;
  assert.equal(await cerrarDias(env, corrida('2026-11-04')), 1);
  assert.equal(cierre(t, '2026-11-03')!.marca, 'sin_goce');
  assert.equal(saldo(t), 0);
});

test('más días pendientes que una tanda también se cierran completos', async () => {
  const t = encendido('2025-01-01', { alta: '2024-01-01T00:00:00Z', dias: [0, 1, 2, 3, 4, 5, 6] });
  assert.equal(await cerrarDias(t.env, corrida('2026-11-01')), 669);
  assert.equal(saldo(t), 669 * PAGO);
});

/* ---------- desde cuándo ---------- */

test('quien entra después del arranque cuenta desde su ingreso; sin fecha, desde el día en que se dio de alta; la baja no suma', async () => {
  const t = encendido('2026-11-02', { ingreso: '2026-11-05', alta: '2026-11-10T15:00:00.000Z' });
  persona(t, B, { alta: '2026-11-07T03:00:00.000Z' });   // las 21:00 del 6 en la tienda
  await cerrarDias(t.env, corrida('2026-11-08'));
  assert.deepEqual(movimientos(t).map((m) => m.fecha), ['2026-11-05', '2026-11-06', '2026-11-07']);
  assert.deepEqual(movimientos(t, B).map((m) => m.fecha), ['2026-11-06', '2026-11-07']);
  t.db.prepare('update empleados set activo = 0 where id = ?').run(B);
  await cerrarDias(t.env, corrida('2026-11-11'));
  assert.equal(movimientos(t, B).length, 2);
});

/* ---------- lo que ya anotó una persona o el checador ---------- */

test('un día ya anotado a mano no se paga dos veces; uno que se quitó a mano no vuelve', async () => {
  const t = encendido();
  const manual = (tipo: string, fecha: string) => t.pedir('/api/nomina/movimientos', { id: crypto.randomUUID(), empleado_id: A, tipo, fecha, importe: PAGO, ...(tipo === 'devengo' ? { origen: 'manual' } : {}) });
  assert.equal((await manual('devengo', '2026-11-02')).status, 201);
  assert.equal((await manual('devengo', '2026-11-03')).status, 201);
  assert.equal((await manual('ajuste', '2026-11-03')).status, 201);
  assert.equal((await manual('devengo', '2026-11-08')).status, 201);   // domingo: día extra anotado a mano
  await cerrarDias(t.env, corrida('2026-11-09'));
  assert.equal(saldo(t), 6 * PAGO);   // 2, 4, 5, 6, 7 y 8
  assert.deepEqual([cierre(t, '2026-11-02')!.marca, cierre(t, '2026-11-03')!.marca, cierre(t, '2026-11-08')!.marca], ['trabaja', 'falta', 'extra']);
  // Y al revés: un día que cerró el reloj no se puede volver a anotar a mano, pero sí quitar.
  assert.equal((await manual('devengo', '2026-11-04')).status, 409);
  assert.equal((await manual('ajuste', '2026-11-04')).status, 201);
  assert.equal(saldo(t), 5 * PAGO);
  assert.equal((await manual('ajuste', '2026-11-04')).status, 400);
});

test('con el checador encendido cuentan las entradas reales; los días libres pagados sí se suman', async () => {
  const t = encendido();
  t.db.prepare('update nomina_config set checador_activo = 1').run();
  t.db.prepare(`insert into asistencias values (?, '2026-11-02', '2026-11-02T16:00:00.000Z', 'pin')`).run(A);
  t.db.prepare(`insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, nota, creado_por, creado_en) values (?, ?, '2026-11-02', 'devengo', ?, 'Entrada marcada', 'checador', '')`).run(`devengo:${A}:2026-11-02`, A, PAGO);
  await anotar(t, '2026-11-04', 'vacaciones', corrida('2026-11-03'));
  await cerrarDias(t.env, corrida('2026-11-06'));
  assert.deepEqual(movimientos(t).map((m) => [m.fecha, m.importe]), [['2026-11-02', PAGO], ['2026-11-04', PAGO]]);
  assert.deepEqual(trabajados(t), ['2026-11-02']);
  // Al apagarlo no se pagan de golpe los días sin entrada que ya pasaron.
  t.db.prepare('update nomina_config set checador_activo = 0').run();
  await cerrarDias(t.env, corrida('2026-11-07'));
  assert.deepEqual(movimientos(t).map((m) => m.fecha), ['2026-11-02', '2026-11-04', '2026-11-06']);
});

/* ---------- lo que depende de la contadora ---------- */

test('festivo y domingo: sin confirmar suman el día normal y la nota lo dice; confirmados, llevan su regla', async () => {
  const t = encendido('2026-11-15', { dias: [0, 1] });
  await cerrarDias(t.env, corrida('2026-11-17'));
  assert.deepEqual(movimientos(t).map((m) => [m.importe, m.nota]), [
    [PAGO, 'Reloj: Trabaja; falta confirmar prima dominical'], [PAGO, 'Reloj: Festivo trabajado; falta confirmar pago del festivo']]);

  const c = encendido('2026-11-15', { dias: [0, 1] });
  poner(c, 'nomina_festivo_factor', '2.5'); poner(c, 'nomina_prima_dominical_pb', '1000');
  await cerrarDias(c.env, corrida('2026-11-17'));
  assert.deepEqual(movimientos(c).map((m) => [m.importe, m.nota]), [[11_000, 'Reloj: Trabaja'], [25_000, 'Reloj: Festivo trabajado']]);
});

/* ---------- corregir ---------- */

test('corregir un día cerrado escribe la diferencia, con quién la hizo, y nunca borra ni edita el libro', async () => {
  const t = encendido();
  await cerrarDias(t.env, corrida('2026-11-07'));
  const original = movimientos(t);
  const pasos: [string, number, number, boolean][] = [   // marca, lo que se mueve, lo que vale el día, si cuenta como trabajado
    ['falta', -PAGO, 0, false], ['vacaciones', PAGO, PAGO, false], ['sin_goce', -PAGO, 0, false], ['', PAGO, PAGO, true], ['con_goce', 0, PAGO, false]];
  let libro = original.length;
  for (const [marca, diferencia, vale, trabajado] of pasos) {
    const r = await anotar(t, '2026-11-04', marca);
    assert.deepEqual([r.status, r.cuerpo.cerrado, r.cuerpo.diferencia], [200, true, diferencia], marca);
    if (diferencia) libro++;
    assert.equal(movimientos(t).length, libro, marca);
    assert.equal(saldo(t), 4 * PAGO + vale, marca);
    assert.equal(trabajados(t).includes('2026-11-04'), trabajado, marca);
    // Repetir la petición (reintento de red) no mueve nada más.
    assert.equal((await anotar(t, '2026-11-04', marca)).cuerpo.diferencia, 0, marca);
    assert.equal(movimientos(t).length, libro, marca);
  }
  const libroFinal = movimientos(t);
  for (const m of original) assert.deepEqual(libroFinal.find((x) => x.id === m.id), m);   // lo original sigue igual
  const correcciones = libroFinal.filter((m) => m.creado_por !== 'reloj');
  assert.deepEqual(correcciones.map((m) => [m.tipo, m.importe, m.creado_por]), [['ajuste', -PAGO, DUENO], ['devengo', PAGO, DUENO], ['ajuste', -PAGO, DUENO], ['devengo', PAGO, DUENO]]);
  assert.equal(correcciones[0].nota, 'Corrección: Trabaja → Falta');
  assert.equal(await cerrarDias(t.env, corrida('2026-11-07')), 0);   // y el reloj no lo vuelve a tocar
});

test('corregir usa el pago por día de cuando se cerró y si le tocaba entonces, no los de hoy', async () => {
  const t = encendido();
  await cerrarDias(t.env, corrida('2026-11-07'));
  t.db.prepare(`update empleados set pago_dia = 99999, dias = '[1]' where id = ?`).run(A);   // el miércoles 4 ya no le toca
  assert.equal((await anotar(t, '2026-11-04', 'falta')).cuerpo.diferencia, -PAGO);
  assert.equal((await anotar(t, '2026-11-04', 'con_goce')).cuerpo.diferencia, PAGO);
  assert.equal(saldo(t), 5 * PAGO);
});

test('volver a guardar un festivo ya cerrado cuando la regla se confirma suma lo que faltaba', async () => {
  const t = encendido('2026-11-16');
  await cerrarDias(t.env, corrida('2026-11-17'));
  poner(t, 'nomina_festivo_factor', '3');
  assert.equal((await anotar(t, '2026-11-16', 'festivo_trabajado')).cuerpo.diferencia, 2 * PAGO);
  assert.equal(saldo(t), 3 * PAGO);
  assert.equal((await anotar(t, '2026-11-16', 'festivo_descansado')).cuerpo.diferencia, -2 * PAGO);
  assert.equal(saldo(t), PAGO);
});

test('corregir un día que ya se pagó deja el ajuste para el siguiente pago', async () => {
  const t = encendido();
  await cerrarDias(t.env, corrida('2026-11-07'));
  const pagar = (importe: number) => t.pedir('/api/nomina/movimientos', { id: crypto.randomUUID(), empleado_id: A, tipo: 'pago', importe, abono: 0, bono: 0, origen: 'fuera' });
  assert.equal((await pagar(5 * PAGO)).status, 201);
  assert.equal((await anotar(t, '2026-11-04', 'falta')).status, 200);
  assert.equal(saldo(t), -PAGO);
  await cerrarDias(t.env, corrida('2026-11-08'));   // un día más: lo descontado y lo nuevo se compensan
  assert.equal(saldo(t), 0);
  assert.equal((await pagar(1)).status, 400);
});

test('dos correcciones a la vez, o una corrección mientras se quita el día con el botón de siempre, no descuadran el libro', async () => {
  const t = encendido();
  await cerrarDias(t.env, corrida('2026-11-07'));
  await Promise.all([anotar(t, '2026-11-04', 'falta'), anotar(t, '2026-11-04', 'sin_goce'), anotar(t, '2026-11-04', 'falta')]);
  assert.equal(saldo(t), 4 * PAGO);
  // El botón «Quitar día» gana justo antes de que la corrección escriba: la corrección se recalcula y no descuenta dos veces.
  const base = t.env.DB;
  let metida = false;
  const env = { ...t.env, DB: { ...base, batch: async (s: any[]) => {
    if (!metida) { metida = true; assert.equal((await t.pedir('/api/nomina/movimientos', { id: crypto.randomUUID(), empleado_id: A, tipo: 'ajuste', fecha: '2026-11-05', importe: PAGO })).status, 201); }
    return base.batch(s);
  } } } as Env;
  const r = await anotar({ ...t, env } as T, '2026-11-05', 'falta');
  assert.deepEqual([r.status, r.cuerpo.diferencia], [200, 0]);
  assert.equal(saldo(t), 3 * PAGO);
});

test('el libro no acepta una marca que no toca, una fecha irreal ni una persona que no existe', async () => {
  const t = encendido();
  const errores: [string, string, number][] = [['2026-11-08', 'vacaciones', 400], ['2026-11-04', 'extra', 400], ['2026-11-04', 'festivo_trabajado', 400], ['2026-11-16', 'trabaja', 400],
    ['2026-11-04', 'inventada', 400], ['2026-02-30', 'falta', 400], ['2036-11-04', 'falta', 400]];
  for (const [fecha, marca, estado] of errores) assert.equal((await anotar(t, fecha, marca)).status, estado, `${fecha} ${marca}`);
  assert.equal((await anotar(t, '2026-11-04', 'falta', undefined, B)).status, 404);
  assert.equal(t.db.prepare('select count(*) n from nomina_dias').get()!.n, 0);
});

/* ---------- la ruta, los permisos y las faltas de siempre ---------- */

test('PUT /api/nomina/dias: dueño y auxiliar, nadie más; guarda quién y cuándo, y quitarla la borra', async () => {
  const t = tienda();
  persona(t, A, { dias: [0, 1, 2, 3, 4, 5, 6] });
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('aux@prueba.mx', 'Auxiliar', 'auxiliar', 1, '', ''), ('cajero@prueba.mx', 'Cajero', 'cajero', 1, '', '')`).run();
  const manana = new Date(Date.now() + 18 * 3_600_000).toISOString().slice(0, 10);
  const pedir = (marca: string) => t.pedir('/api/nomina/dias', { empleado_id: A, fecha: manana, marca, nota: '  Pidió   el día ' }, 'PUT');
  t.env.DEV_USUARIO = 'cajero@prueba.mx';
  assert.equal((await pedir('con_goce')).status, 403);
  t.env.DEV_USUARIO = 'aux@prueba.mx';
  assert.equal((await pedir('con_goce')).status, 200);
  const fila = t.db.prepare('select marca, nota, anotado_por, anotado_en from nomina_dias').get()!;
  assert.deepEqual([fila.marca, fila.nota, fila.anotado_por], ['con_goce', 'Pidió el día', 'aux@prueba.mx']);
  assert.ok(Math.abs(Date.parse(String(fila.anotado_en)) - Date.now()) < 60_000);
  assert.equal((await pedir('')).status, 200);
  assert.equal(t.db.prepare('select count(*) n from nomina_dias').get()!.n, 0);
  assert.equal(movimientos(t).length, 0);
});

test('las faltas del periodo: igual que siempre con el reloj apagado; con él, solo las que dice el calendario', async () => {
  const dia = (n: number) => new Date(Date.now() - 6 * 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);
  const t = tienda();
  persona(t, A, { dias: [0, 1, 2, 3, 4, 5, 6], alta: `${dia(3)}T18:00:00.000Z` });
  const faltas = async () => (await t.pedir(`/api/nomina/${A}/periodo`, undefined, 'GET')).cuerpo.faltas;
  assert.equal(await faltas(), 4);   // tres días y hoy, sin entrada
  poner(t, 'nomina_reloj_desde', dia(3));
  assert.equal(await faltas(), 0);   // pendientes de cerrar: no son faltas
  assert.equal((await t.pedir('/api/nomina/dias', { empleado_id: A, fecha: dia(2), marca: 'falta' }, 'PUT')).status, 200);
  assert.equal((await t.pedir('/api/nomina/dias', { empleado_id: A, fecha: dia(1), marca: 'con_goce' }, 'PUT')).status, 200);
  await cerrarDias(t.env);
  assert.equal(await faltas(), 1);
});
