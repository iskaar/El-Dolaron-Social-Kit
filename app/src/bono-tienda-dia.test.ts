/** #1263: el día cuenta para el bono de la tienda donde se trabajó, desde la fecha que ponga gerencia. Cifras inventadas. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO, PRODUCTO } from './prueba-d1.ts';
import { permiso, puede } from './cuentas.ts';
import { lunesDe } from './equipo.ts';
import { hoyTienda } from './reportes.ts';

const sumar = (dia: string, n: number) => new Date(Date.parse(`${dia}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const LUNES = sumar(lunesDe(hoyTienda()), -14);   // una semana cerrada
const ID = '11111111-1111-4111-8111-111111111111';

async function armar() {
  const t = tienda();
  const usuario = (correo: string, roles: string, suTienda = '') => t.db.prepare(
    `insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, ?, ?, 1, ?, '', '')`).run(correo, correo.split('@')[0], roles, suTienda);
  usuario('uno@prueba.mx', 'cajero'); usuario('aux@prueba.mx', 'auxiliar'); usuario('pcsalk@prueba.mx', 'computadora', 'salk');
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const config = (clave: string, valor: number) => t.db.prepare('insert into config (clave, valor) values (?, ?) on conflict (clave) do update set valor = excluded.valor').run(clave, String(valor));
  await t.pedir(`/api/nomina/empleados/${ID}`, { nombre: 'Persona Uno', periodo: 'diario', pago_dia: 1000, dias: [1, 2, 3], pin: '123456', correo: 'uno@prueba.mx' });
  const dias = (n: number) => { for (let i = 0; i < n; i++) t.db.prepare(`insert into asistencias (empleado_id, fecha, entrada, origen) values (?, ?, '', 'manual')`).run(ID, sumar(LUNES, i)); };
  const vender = async (suTienda: string) => {
    const id = crypto.randomUUID();
    assert.equal((await t.pedir('/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000 })).status, 201);
    t.db.prepare('update ventas set creado_en = ?, tienda = ? where id = ?').run(`${sumar(LUNES, 2)}T18:00:00.000Z`, suTienda, id);
  };
  const reglaDesde = (fecha: string) => config('bono_dia_tienda_desde', Number(fecha.replaceAll('-', '')));
  const enTienda = (fecha: string, s: string) => t.pedir('/api/nomina/dias/tienda', { empleado_id: ID, fecha, tienda: s }, 'PUT');
  const partes = async () => Object.fromEntries(((await t.pedir('/api/reportes/equipo')).cuerpo.semanas.find((s: any) => s.lunes === LUNES).tiendas as any[])
    .filter((x) => x.partes.length).map((x) => [x.tienda, x.partes.map((p: any) => ({ dias: p.dias, importe: p.importe, d: p.d, registrado: p.registrado }))]));
  const guardadas = () => t.db.prepare('select fecha, tienda from nomina_dia_tienda').all().map((f) => ({ ...f }));
  return { t, como, config, dias, vender, reglaDesde, enTienda, partes, guardadas };
}

/** Tres días trabajados; dos tiendas con venta en su primera meta: bolsa de 2,500 centavos cada una. */
async function conBono() {
  const m = await armar();
  m.dias(3);
  await m.vender('soledad'); await m.vender('salk');
  m.config('bono_tienda_desde', Number(sumar(LUNES, -35).replaceAll('-', '')));
  for (const [clave, valor] of [['bono_tienda_linea_soledad', 15000], ['bono_tienda_linea_salk', 15000], ['bono_tienda_meta_tope', 55000],
    ['bono_tienda_pb', 2500], ['bono_d_cada', 100], ['bono_d_tope', 30]] as const) m.config(clave, valor);
  return m;
}

test('sin fecha, o antes de la fecha, el día sigue contando para su tienda', async () => {
  const m = await conBono();
  m.t.db.prepare(`insert into nomina_dia_tienda (empleado_id, fecha, tienda, anotado_por, anotado_en) values (?, ?, 'salk', 'prueba', '')`).run(ID, sumar(LUNES, 2));
  const igual = { soledad: [{ dias: 3, importe: 2500, d: 25, registrado: false }] };
  assert.deepEqual(await m.partes(), igual, 'apagada');
  m.reglaDesde(sumar(LUNES, 3));
  assert.deepEqual(await m.partes(), igual, 'ese día es anterior');
});

test('desde la fecha, el día cuenta donde se trabajó; la persona cobra una sola vez la suma, con su tope semanal', async () => {
  const m = await conBono();
  m.reglaDesde(LUNES);
  assert.equal((await m.enTienda(sumar(LUNES, 2), 'salk')).status, 200);
  assert.deepEqual(await m.partes(), {
    soledad: [{ dias: 2, importe: 2500, d: 30, registrado: false }],
    salk: [{ dias: 1, importe: 2500, d: 0, registrado: false }],
  });
  assert.equal((await m.t.pedir('/api/reportes/equipo/bono', { semana: LUNES })).status, 201);
  assert.equal((await m.t.pedir('/api/reportes/equipo/bono', { semana: LUNES })).status, 200, 'repetir no duplica');
  const movimientos = m.t.db.prepare(`select id, importe from nomina_movimientos where tipo = 'bono'`).all().map((f) => ({ ...f }));
  assert.deepEqual(movimientos, [{ id: `bono-tienda:${LUNES}:${ID}`, importe: 5000 }]);
  assert.equal((m.t.db.prepare('select importe from dolarones_lotes where id = ?').get(`bono-tienda:${LUNES}:${ID}`) as { importe: number }).importe, 3000);
  assert.deepEqual(await m.partes(), {
    soledad: [{ dias: 2, importe: 2500, d: 30, registrado: true }],
    salk: [{ dias: 1, importe: 2500, d: 0, registrado: true }],
  });
  assert.equal((await m.enTienda(sumar(LUNES, 2), '')).status, 409, 'con el bono asentado ya no se mueve');
});

test('el checador deja anotada la tienda de la computadora donde se marcó', async () => {
  const m = await armar();
  m.t.db.prepare('update nomina_config set checador_activo = 1').run();
  m.como('pcsalk@prueba.mx');
  assert.equal((await m.t.pedir('/api/nomina/entrada', { empleado_id: ID, pin: '123456' })).status, 201);
  assert.deepEqual(m.guardadas(), [{ fecha: hoyTienda(), tienda: 'salk' }]);
});

test('una cuenta sin tienda propia no anota nada al checar', async () => {
  const m = await armar();
  m.t.db.prepare('update nomina_config set checador_activo = 1').run();
  assert.equal((await m.t.pedir('/api/nomina/entrada', { empleado_id: ID, pin: '123456' })).status, 201);
  assert.deepEqual(m.guardadas(), []);
});

test('a mano solo gerencia dice dónde se trabajó, y no antes de la fecha', async () => {
  const m = await armar();
  assert.equal((await m.enTienda(LUNES, 'salk')).status, 400, 'apagada');
  m.reglaDesde(sumar(LUNES, 1));
  assert.equal((await m.enTienda(LUNES, 'salk')).status, 400);
  assert.equal((await m.enTienda(sumar(LUNES, 1), 'otra')).status, 400);
  assert.equal((await m.enTienda(sumar(LUNES, 1), 'salk')).status, 200);
  const calendario = (await m.t.pedir(`/api/nomina/calendario?desde=${LUNES}&hasta=${sumar(LUNES, 6)}`)).cuerpo;
  assert.equal(calendario.dia_tienda_desde, sumar(LUNES, 1));
  assert.equal(calendario.personas[0].dias[sumar(LUNES, 1)].trabajo_en, 'salk');
  const aux = { correo: 'aux@prueba.mx', nombre: 'Aux', roles: ['auxiliar'], activo: true } as never;
  assert.equal(puede(aux, permiso('/api/nomina/dias/tienda', 'PUT')), false);
  m.como('aux@prueba.mx');
  assert.equal((await m.enTienda(sumar(LUNES, 1), '')).status, 403);
  m.como(DUENO);
  assert.equal((await m.enTienda(sumar(LUNES, 1), '')).status, 200);
  assert.deepEqual(m.guardadas(), []);
});

test('/cm no acepta una fecha pasada para la regla: lo ya trabajado no se mueve', async () => {
  const m = await armar();
  const guardar = (fecha: string) => m.t.pedir('/api/cm', { config: { bono_dia_tienda_desde: Number(fecha.replaceAll('-', '')) } }, 'PUT');
  assert.equal((await guardar(sumar(hoyTienda(), -1))).status, 400);
  assert.equal((await guardar(hoyTienda())).status, 200);
  assert.equal((await guardar('0')).status, 200);
});

test('la fecha de la regla no se cambia por /api/config, que no revisa que sea de hoy en adelante', async () => {
  const m = await armar();
  assert.equal((await m.t.pedir('/api/config', { bono_dia_tienda_desde: 20200101 }, 'PUT')).status, 400);
});
