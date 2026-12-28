// node --test src/retos.test.ts
// Retos (#752): logros con credito en Dolarones, cron diario idempotente, tope mensual, guardias y /api/retos/mios privado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { otorgarLogros, bultosDelReto, configRetos } from './retos.ts';
import { repartir } from './dolarones.ts';
import { hoyTienda } from './reportes.ts';
import { sumarDias, lunesDe } from './equipo.ts';
import { TIENDAS } from './cuentas.ts';

const DIA_MS = 86_400_000;
const D8 = sumarDias(hoyTienda(), -8);   // el dia que evalua el cron de hoy
const a = (dia: string) => `${dia}T18:00:00.000Z`;   // mediodia de la tienda (UTC-6) de ese dia
const ANTIGUO = '2025-01-01T00:00:00.000Z';

function escenario() {
  const t = tienda();
  const usuario = (correo: string, roles: string) => t.db.prepare(
    `insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, ?, ?, 1, '', '')`).run(correo, correo.split('@')[0], roles);
  usuario('ana@prueba.mx', 'cajero'); usuario('beto@prueba.mx', 'capturista');
  const config = (c: Record<string, number>) => {
    for (const [k, v] of Object.entries(c)) t.db.prepare('insert or replace into config (clave, valor) values (?, ?)').run(k, String(v));
  };
  // Solo el logro bajo prueba: los demas pagan 0 (desactivados).
  const soloUno = (activo: string, extra: Record<string, number> = {}) => config({
    reto_d_viejo: 0, reto_d_stock: 0, reto_d_racha: 0, reto_d_socio: 0, reto_d_apartado: 0, ...extra, ...(activo ? { [activo]: extra[activo] ?? 50 } : {}) });
  const empleado = async (nombre: string, correo: string) => {
    const id = crypto.randomUUID();
    const r = await t.pedir(`/api/nomina/empleados/${id}`, { nombre, periodo: 'diario', pago_dia: 30000, dias: [1, 2, 3], pin: '123456', correo });
    assert.equal(r.status, 201);
    return id;
  };
  const trabajo = (id: string, dia: string) => t.db.prepare(`insert into asistencias (empleado_id, fecha, entrada, origen) values (?, ?, '', 'manual')`).run(id, dia);
  const piezaAntigua = () => t.db.prepare('update productos set creado_en = ? where id = ?').run(ANTIGUO, PRODUCTO);
  /** Una venta de una pieza atendida por `vendedora` en el dia de la tienda `dia`. Devuelve el id de la venta. */
  const vender = async (vendedora: string, dia = D8, caja?: string) => {
    const id = crypto.randomUUID();
    const r = await t.pedir('/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, vendedora, caja });
    assert.equal(r.status, 201, r.cuerpo.error);
    t.db.prepare('update ventas set creado_en = ? where id = ?').run(a(dia), id);
    return id;
  };
  const logros = (correo = 'ana@prueba.mx') => (t.db.prepare('select logro, ref, d from retos_logros where correo = ? order by logro, ref').all(correo) as { logro: string; ref: string; d: number }[]).map((l) => ({ ...l }));
  const lotes = () => t.db.prepare(`select * from dolarones_lotes where origen = 'reto'`).all() as { cliente_id: string; importe: number; restante: number }[];
  const como = (correo: string) => { t.env.DEV_USUARIO = correo; };
  const mios = async (correo: string, ruta = '/api/retos/mios') => { como(correo); const r = await t.pedir(ruta); como(DUENO); return r; };
  return { t, config, soloUno, empleado, trabajo, piezaAntigua, vender, logros, lotes, mios };
}

test('antiguedad: un logro por linea aunque el cron corra dos veces, y paga un lote origen reto', async () => {
  const { t, soloUno, empleado, piezaAntigua, vender, logros, lotes, mios } = escenario();
  try {
    soloUno('reto_d_viejo');
    await empleado('Ana', 'ana@prueba.mx');
    piezaAntigua();
    const venta = await vender('ana@prueba.mx');
    const linea = (t.db.prepare('select id from venta_lineas where venta_id = ?').get(venta) as { id: number }).id;

    assert.equal(await otorgarLogros(t.env), 1);
    assert.equal(await otorgarLogros(t.env), 0);   // segunda corrida: nada nuevo
    assert.deepEqual(logros(), [{ logro: 'antiguedad', ref: String(linea), d: 50 }]);

    const cliente = (t.db.prepare(`select cliente_id from empleados where correo = 'ana@prueba.mx'`).get() as { cliente_id: string }).cliente_id;
    assert.ok(cliente);
    assert.equal((t.db.prepare('select registrado_por from clientes where id = ?').get(cliente) as { registrado_por: string }).registrado_por, 'retos');
    assert.deepEqual(lotes().map((l) => [l.cliente_id, l.importe, l.restante]), [[cliente, 5000, 5000]]);   // 50 D = 5,000 centavos
    const movs = t.db.prepare(`select tipo, importe, autor from dolarones_movimientos where cliente_id = ?`).all(cliente).map((m) => ({ ...m }));
    assert.deepEqual(movs, [{ tipo: 'reto', importe: 5000, autor: 'retos' }]);

    const r = await mios('ana@prueba.mx');
    assert.equal(r.cuerpo.saldo, 5000);
    assert.equal(r.cuerpo.logros.length, 1);
    // El lote se puede gastar como cualquier Dolaron (en un ticket chico, sin el minimo del regalo).
    const lote = { id: 'x', origen: 'reto', restante: 5000, disponible_desde: '2020-01-01T00:00:00Z', vence_en: '2099-01-01T00:00:00Z' };
    assert.deepEqual(repartir([lote], 3000, '2026-11-07T00:00:00Z', 5000), [{ id: 'x', importe: 3000 }]);
  } finally { t.db.close(); }
});

test('#1257 un genérico por precio no gana antigüedad ni desatorar; una pieza normal de la misma venta sí', async () => {
  const { t, soloUno, empleado, piezaAntigua, vender, logros } = escenario();
  try {
    soloUno('reto_d_viejo', { reto_d_stock: 30 });
    t.db.prepare('insert or replace into config (clave, valor) values (?, ?)').run('reto_d_stock', '30');
    await empleado('Ana', 'ana@prueba.mx');
    piezaAntigua();
    for (const codigo of ['SK1', 'CR1']) {
      t.db.prepare('update productos set codigo = ? where id = ?').run(codigo, PRODUCTO);
      await vender('ana@prueba.mx');
    }
    assert.equal(await otorgarLogros(t.env), 0);
    assert.deepEqual(logros(), []);
    t.db.prepare(`update productos set codigo = 'ED-000001' where id = ?`).run(PRODUCTO);
    assert.equal(await otorgarLogros(t.env), 4);   // las dos líneas, ya como pieza normal: antigüedad y desatorar
  } finally { t.db.close(); }
});

test('#1257 desatorar en una sucursal mira la existencia de esa tienda, no la de Soledad', async () => {
  const { t, soloUno, empleado, vender, logros } = escenario();
  try {
    soloUno('reto_d_stock', { reto_d_stock: 30 });
    await empleado('Ana', 'ana@prueba.mx');
    t.db.prepare(`update usuarios set tienda = 'salk' where correo in (?, 'ana@prueba.mx')`).run(DUENO);
    const enSalk = (n: number) => t.db.prepare(`insert or replace into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', ?, '')`).run(PRODUCTO, n);
    enSalk(2);
    await vender('ana@prueba.mx', D8, 'Salk 1');   // Salk 2 -> 1; Soledad tiene 50
    await otorgarLogros(t.env);
    assert.deepEqual(logros(), []);

    enSalk(5);
    t.db.prepare('update productos set stock = 0 where id = ?').run(PRODUCTO);   // Soledad sin nada
    const venta = await vender('ana@prueba.mx', D8, 'Salk 1');   // Salk 5 antes de vender
    const linea = (t.db.prepare('select id from venta_lineas where venta_id = ?').get(venta) as { id: number }).id;
    enSalk(4);
    await otorgarLogros(t.env);
    assert.ok(logros().some((l) => l.logro === 'desatorar' && l.ref === String(linea)));
  } finally { t.db.close(); }
});

test('desatorar usa el stock que habia al momento de la venta', async () => {
  const { t, soloUno, empleado, vender, logros } = escenario();
  try {
    soloUno('reto_d_stock', { reto_d_stock: 30 });
    await empleado('Ana', 'ana@prueba.mx');
    await vender('ana@prueba.mx');   // stock 50 -> 49
    t.db.prepare('update productos set stock = 3 where id = ?').run(PRODUCTO);   // quedan 3: antes de la venta habia 4 (< 5)
    await otorgarLogros(t.env);
    assert.deepEqual(logros(), []);
    t.db.prepare('update productos set stock = 4 where id = ?').run(PRODUCTO);   // antes de la venta habia 5
    await otorgarLogros(t.env);
    assert.deepEqual(logros().map((l) => [l.logro, l.d]), [['desatorar', 30]]);
  } finally { t.db.close(); }
});

test('tope mensual: lo que no cabe se registra con d = 0 y no paga', async () => {
  const { t, soloUno, empleado, piezaAntigua, vender, logros, lotes } = escenario();
  try {
    soloUno('reto_d_viejo', { reto_d_tope_mes: 60 });
    await empleado('Ana', 'ana@prueba.mx');
    piezaAntigua();
    for (let i = 0; i < 3; i++) await vender('ana@prueba.mx');
    assert.equal(await otorgarLogros(t.env), 3);
    assert.deepEqual(logros().map((l) => l.d).sort((x, y) => y - x), [50, 10, 0]);   // 50 + 10 = tope; el tercero, 0
    assert.equal(lotes().reduce((s, l) => s + l.importe, 0), 6000);
    assert.equal(lotes().length, 2);
    await otorgarLogros(t.env);
    assert.equal(lotes().length, 2);
  } finally { t.db.close(); }
});

test('guardias: venta cancelada, con devolucion o comprada por la propia empleada no pagan', async () => {
  const { t, soloUno, empleado, piezaAntigua, vender, logros } = escenario();
  try {
    soloUno('reto_d_viejo');
    await empleado('Ana', 'ana@prueba.mx');
    piezaAntigua();
    const cancelada = await vender('ana@prueba.mx');
    const devuelta = await vender('ana@prueba.mx');
    const propia = await vender('ana@prueba.mx');
    t.db.prepare('update ventas set cancelada = 1 where id = ?').run(cancelada);
    t.db.prepare('update ventas set devuelto = 100 where id = ?').run(devuelta);
    t.db.prepare(`insert into clientes (id, numero, nombre, telefono, bases_version, registrado_por, creado_en) values ('c-ana', 1, 'Ana', 'retos-x', 'v', 'retos', '')`).run();
    t.db.prepare(`update empleados set cliente_id = 'c-ana' where correo = 'ana@prueba.mx'`).run();
    t.db.prepare(`update ventas set cliente_id = 'c-ana' where id = ?`).run(propia);
    assert.equal(await otorgarLogros(t.env), 0);
    assert.deepEqual(logros(), []);
    assert.equal((t.db.prepare(`select count(*) as n from dolarones_lotes where origen = 'reto'`).get() as { n: number }).n, 0);
  } finally { t.db.close(); }
});

test('socio nuevo (compra el mismo dia) y apartado cerrado', async () => {
  const { t, soloUno, empleado, vender, logros } = escenario();
  try {
    soloUno('reto_d_socio', { reto_d_socio: 30, reto_d_apartado: 30 });
    await empleado('Ana', 'ana@prueba.mx');
    const cliente = (id: string, numero: number) => t.db.prepare(
      `insert into clientes (id, numero, nombre, telefono, bases_version, registrado_por, creado_en) values (?, ?, ?, ?, 'v', 'ana@prueba.mx', ?)`)
      .run(id, numero, id, `55000000${numero}`, a(D8));
    cliente('compra', 1); cliente('no-compra', 2);
    const v1 = await vender('beto@prueba.mx');   // la atiende otra persona: el socio nuevo es de quien lo registro
    t.db.prepare(`update ventas set cliente_id = 'compra' where id = ?`).run(v1);
    const v2 = await vender('ana@prueba.mx');
    t.db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, envio, vendedora, estado, vence_en, anticipo, forma_pago, saldo, saldo_vence_en, venta_id, creado_en, actualizado_en)
      values ('ped-1', 1, 'X', '5500000000', 'tienda', 0, 'ana@prueba.mx', 'vendido', '', 0, 'efectivo', 0, '', ?, '', '')`).run(v2);
    await otorgarLogros(t.env);
    assert.deepEqual(logros().map((l) => [l.logro, l.ref, l.d]), [['apartado', 'ped-1', 30], ['socio', 'compra', 30]]);
  } finally { t.db.close(); }
});

test('racha: se corta con un dia trabajado sin venta y paga una vez en cada multiplo', async () => {
  const { t, config, empleado, trabajo, vender, logros } = escenario();
  try {
    config({ reto_d_viejo: 0, reto_d_stock: 0, reto_d_socio: 0, reto_d_apartado: 0, reto_racha_dias: 3, reto_d_racha: 100 });
    const ana = await empleado('Ana', 'ana@prueba.mx');
    const beto = await empleado('Beto', 'beto@prueba.mx');
    // Ana: 7 dias trabajados seguidos con venta, el ultimo es D8; descansa un dia antes y eso no corta la racha (es un dia no trabajado).
    const dias = Array.from({ length: 7 }, (_, i) => sumarDias(D8, i - 6));
    for (const d of dias) { trabajo(ana, d); await vender('ana@prueba.mx', d); }
    // Beto: tres dias trabajados pero el de en medio sin venta.
    const bdias = [sumarDias(D8, -2), sumarDias(D8, -1), D8];
    for (const d of bdias) trabajo(beto, d);
    await vender('beto@prueba.mx', bdias[0]); await vender('beto@prueba.mx', bdias[2]);

    // El cron corre todos los dias: se simula cada corrida desde la que ve el tercer dia hasta hoy.
    for (let k = 8; k >= 0; k--) await otorgarLogros(t.env, Date.now() - k * DIA_MS);
    await otorgarLogros(t.env);   // y hoy otra vez
    assert.deepEqual(logros().map((l) => [l.logro, l.ref, l.d]), [['racha', dias[2], 100], ['racha', dias[5], 100]]);   // largos 3 y 6; el 7 no
    assert.deepEqual(logros('beto@prueba.mx'), []);
  } finally { t.db.close(); }
});

test('/api/retos/mios devuelve solo lo de quien pregunta', async () => {
  const { t, soloUno, empleado, piezaAntigua, vender, mios } = escenario();
  try {
    soloUno('reto_d_viejo');
    await empleado('Ana', 'ana@prueba.mx');
    await empleado('Beto', 'beto@prueba.mx');
    piezaAntigua();
    await vender('ana@prueba.mx'); await vender('ana@prueba.mx'); await vender('beto@prueba.mx');
    await otorgarLogros(t.env);

    const ana = (await mios('ana@prueba.mx', '/api/retos/mios?correo=beto@prueba.mx')).cuerpo;   // el parametro no cambia de persona
    const beto = (await mios('beto@prueba.mx')).cuerpo;
    assert.equal(ana.nombre, 'Ana');
    assert.equal(ana.logros.length, 2); assert.equal(ana.saldo, 10000);
    assert.equal(beto.logros.length, 1); assert.equal(beto.saldo, 5000);
    assert.equal(JSON.stringify([ana, beto]).includes('ana@prueba.mx'), false);   // ni correos ni posiciones de nadie
    assert.equal(JSON.stringify(ana).includes('Beto'), false);
    // Alguien sin cuenta ligada no ve nada ajeno.
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cris@prueba.mx', 'Cris', 'cajero', 1, '', '')`).run();
    const cris = (await mios('cris@prueba.mx')).cuerpo;
    assert.deepEqual([cris.logros, cris.saldo, cris.semana.tickets], [[], 0, 0]);
    // Una revendedora no entra.
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('rev@prueba.mx', 'Rev', 'revendedora', 1, '', '')`).run();
    assert.equal((await mios('rev@prueba.mx')).status, 403);
  } finally { t.db.close(); }
});

test('una base nueva (schema + migraciones) trae cliente_id y el libro de logros con su indice unico', () => {
  const t = tienda();
  try {
    assert.ok(t.db.prepare(`select 1 from pragma_table_info('empleados') where name = 'cliente_id'`).get());
    t.db.prepare(`insert into retos_logros (id, correo, logro, ref, d, creado_en) values ('1', 'a', 'x', 'r', 1, '')`).run();
    assert.throws(() => t.db.prepare(`insert into retos_logros (id, correo, logro, ref, d, creado_en) values ('2', 'a', 'x', 'r', 1, '')`).run());
  } finally { t.db.close(); }
});

test('ligar la cuenta de socia por telefono: el cron acredita ahi y no crea una cuenta de relleno', async () => {
  const { t, soloUno, empleado, piezaAntigua, vender, lotes } = escenario();
  try {
    soloUno('reto_d_viejo');
    const id = await empleado('Ana', 'ana@prueba.mx');
    t.db.prepare(`insert into clientes (id, numero, nombre, telefono, bases_version, registrado_por, creado_en) values ('socia', 1, 'Ana socia', '5512345678', 'v', 'otro@prueba.mx', '')`).run();
    const editar = (extra: Record<string, unknown>) => t.pedir(`/api/nomina/empleados/${id}`,
      { nombre: 'Ana', periodo: 'diario', pago_dia: 30000, dias: [1], ...extra }, 'PUT');

    assert.equal((await editar({ telefono_socia: '5599999999' })).status, 404);   // ningun socio con ese telefono
    assert.equal((await editar({ telefono_socia: '' })).status, 200);             // vacio: sin cambio
    assert.equal((t.db.prepare('select cliente_id from empleados where id = ?').get(id) as { cliente_id: string }).cliente_id, '');
    assert.equal((await editar({ telefono_socia: '+52 (55) 1234-5678' })).status, 200);   // se normaliza a 10 digitos
    assert.equal((t.db.prepare('select cliente_id from empleados where id = ?').get(id) as { cliente_id: string }).cliente_id, 'socia');
    assert.equal((await editar({})).status, 200);   // sin la llave tampoco la desliga
    assert.equal((t.db.prepare('select cliente_id from empleados where id = ?').get(id) as { cliente_id: string }).cliente_id, 'socia');

    const lista = (await t.pedir('/api/nomina')).cuerpo.empleados.find((e: { id: string }) => e.id === id);
    assert.deepEqual([lista.cliente_id, lista.cliente_telefono], ['socia', '5512345678']);

    piezaAntigua();
    await vender('ana@prueba.mx');
    await otorgarLogros(t.env);
    assert.deepEqual(lotes().map((l) => [l.cliente_id, l.importe]), [['socia', 5000]]);
    assert.equal((t.db.prepare('select count(*) as n from clientes').get() as { n: number }).n, 1);   // ninguna cuenta nueva
  } finally { t.db.close(); }
});

test('/api/retos/mios: el avance de la tienda arranca en Meta 1 con marcador minima_pct, bono por meta alcanzada y nunca ventas ni linea', async () => {
  const { t, config, empleado, vender, mios } = escenario();
  try {
    // Venta minima de Soledad = 50,000 (2 tickets); tope = 150,000 -> Meta 1 = 75k (minima_pct 67 %), Meta 2 = 100k, Meta 3 = 125k, La grande = 150k.
    config({ bono_tienda_desde: Number(sumarDias(lunesDe(hoyTienda()), -7).replaceAll('-', '')), bono_tienda_linea_soledad: 50000, bono_tienda_meta_tope: 150000, bono_tienda_linea_salk: 90000, bono_tienda_pb: 150 });
    await empleado('Ana', 'ana@prueba.mx');
    await vender('beto@prueba.mx', hoyTienda());   // 25,000 centavos de la semana, atendidos por otra persona
    const m = (await mios('ana@prueba.mx')).cuerpo;   // cuenta sin tienda: Soledad
    assert.equal(m.tienda_pct, 33);   // floor(25000 * 100 / 75000)
    assert.equal(Number.isInteger(m.tienda_pct), true);
    assert.equal(m.tienda_alcanzada, false);
    assert.equal(m.tienda_bolsa, 0);
    assert.equal(m.bono_pct, 1.5);
    assert.deepEqual(
      m.metas.map((x: { n: number; pct: number; bono: number; minima_pct?: number; lograda: boolean }) => ({ n: x.n, pct: x.pct, bono: x.bono, ...(x.minima_pct !== undefined ? { minima_pct: x.minima_pct } : {}), lograda: x.lograda })),
      [
        { n: 1, pct: 33, bono: 375, minima_pct: 67, lograda: false },
        { n: 2, pct: 25, bono: 750, lograda: false },
        { n: 3, pct: 20, bono: 1125, lograda: false },
        { n: 4, pct: 16, bono: 1500, lograda: false },
      ],
    );
    // Ni el total (25000), ni la linea (50000) ni el tope (150000), ni llaves con su nombre.
    const texto = JSON.stringify(m);
    for (const prohibido of ['25000', '50000', '75000', '100000', '125000', '150000', '90000']) assert.equal(texto.includes(prohibido), false, prohibido);
    assert.deepEqual(Object.keys(m).filter((k) => /meta|total|linea/.test(k) && !['tienda_alcanzada', 'metas'].includes(k)), []);
    assert.equal(m.semana.ventas, 0);   // lo de Ana, no lo de la tienda
    // En 50,000 (justo en la venta minima, pero sin llegar a Meta 1 de 75k): bolsa sigue en 0 (no es comision).
    await vender('beto@prueba.mx', hoyTienda());
    const enMinima = (await mios('ana@prueba.mx')).cuerpo;
    assert.equal(enMinima.tienda_alcanzada, false);
    assert.equal(enMinima.tienda_bolsa, 0);
    assert.equal(enMinima.metas[0].pct, 66);
    assert.equal(enMinima.metas[0].lograda, false);
    // En 75,000 (alcanza Meta 1): bolsa = 375 y Meta 1 lograda; barra pasa a Meta 2 (75 %).
    await vender('beto@prueba.mx', hoyTienda());
    const arriba = (await mios('ana@prueba.mx')).cuerpo;
    assert.equal(arriba.tienda_pct, 100);
    assert.equal(arriba.tienda_alcanzada, true);
    assert.equal(arriba.tienda_bolsa, 375);
    assert.deepEqual(arriba.metas.map((x: { pct: number; lograda: boolean }) => [x.pct, x.lograda]), [[100, true], [75, false], [60, false], [50, false]]);
    // Otra tienda tiene su propio avance: Beto es de Salk y lo vendido en Soledad no cuenta para su linea.
    t.db.prepare(`update usuarios set tienda = 'salk' where correo = 'beto@prueba.mx'`).run();
    const salk = (await mios('beto@prueba.mx')).cuerpo;
    assert.equal(salk.tienda_pct, 0);
    assert.equal(salk.tienda_alcanzada, false);
    assert.equal(salk.tienda_bolsa, 0);
    t.db.prepare(`update usuarios set tienda = 'romero' where correo = 'beto@prueba.mx'`).run();
    const sinLinea = (await mios('beto@prueba.mx')).cuerpo;   // Romero no tiene linea: bono apagado
    assert.deepEqual([sinLinea.tienda_pct, sinLinea.tienda_alcanzada, sinLinea.tienda_bolsa, sinLinea.metas], [0, false, 0, []]);
  } finally { t.db.close(); }
});

test('/api/retos/mios: racha en curso con datos reales; hoy sin venta no la corta ni la cuenta', async () => {
  const { t, empleado, trabajo, vender, mios } = escenario();
  try {
    const hoy = hoyTienda();
    const ana = await empleado('Ana', 'ana@prueba.mx');
    const sinFicha = (await mios('ana@prueba.mx')).cuerpo.racha;
    assert.deepEqual([sinFicha.largo, sinFicha.cajas, sinFicha.hoy], [0, 0, 'sin_registro']);
    for (const k of [2, 1]) { trabajo(ana, sumarDias(hoy, -k)); await vender('ana@prueba.mx', sumarDias(hoy, -k)); }
    trabajo(ana, hoy);   // llego hoy, todavia no vende
    const pendiente = (await mios('ana@prueba.mx')).cuerpo.racha;
    assert.deepEqual([pendiente.largo, pendiente.cajas, pendiente.meta, pendiente.d, pendiente.hoy], [2, 2, 5, 100, 'pendiente']);
    await vender('ana@prueba.mx', hoy);
    const vendio = (await mios('ana@prueba.mx')).cuerpo.racha;
    assert.deepEqual([vendio.largo, vendio.cajas, vendio.hoy], [3, 3, 'vendio']);
    // Un dia trabajado sin venta en el pasado la corta; un dia libre no.
    trabajo(ana, sumarDias(hoy, -4));   // sin venta
    trabajo(ana, sumarDias(hoy, -5)); await vender('ana@prueba.mx', sumarDias(hoy, -5));
    assert.equal((await mios('ana@prueba.mx')).cuerpo.racha.largo, 3);   // el -3 es libre (no trabajo); el -4 sin venta la corta
    // Una persona sin ficha de empleada no trae racha.
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cris@prueba.mx', 'Cris', 'cajero', 1, '', '')`).run();
    assert.equal((await mios('cris@prueba.mx')).cuerpo.racha, null);
  } finally { t.db.close(); }
});

test('/api/retos/mios: Dolarones en camino con su fecha, logros por tipo e ids para el aviso de premio nuevo', async () => {
  const { t, soloUno, empleado, piezaAntigua, vender, mios } = escenario();
  try {
    soloUno('reto_d_viejo');
    await empleado('Ana', 'ana@prueba.mx');
    piezaAntigua();
    await vender('ana@prueba.mx'); await vender('ana@prueba.mx');
    await otorgarLogros(t.env);
    const cliente = (t.db.prepare(`select cliente_id from empleados where correo = 'ana@prueba.mx'`).get() as { cliente_id: string }).cliente_id;
    const futuro = new Date(Date.now() + 3 * DIA_MS).toISOString();
    t.db.prepare(`insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
      values ('lote-futuro', ?, 'compra', null, 8000, 8000, ?, '2099-01-01T00:00:00Z', '')`).run(cliente, futuro);
    const m = (await mios('ana@prueba.mx')).cuerpo;
    assert.equal(m.por_liberar, 8000);
    assert.equal(m.liberan_el, futuro);
    assert.deepEqual(m.logros_por_tipo, { antiguedad: 2 });
    assert.equal(m.logros.every((l: { id: string }) => typeof l.id === 'string' && l.id.length > 0), true);
    assert.ok(m.reglas.every((r: { etiqueta: string }) => r.etiqueta));
    // Sin cuenta ligada no hay fecha que inventar.
    const sola = (await mios('beto@prueba.mx')).cuerpo;
    assert.deepEqual([sola.liberan_el, sola.por_liberar, sola.racha], [null, 0, null]);
  } finally { t.db.close(); }
});

// Cifras inventadas para las pruebas de #935; ninguna es un importe real.
const LINEA = 50000, TOPE = 150000, LINEA_SALK = 90000, VENTA = 25000;
const PESOS_DE_LA_TIENDA = ['25000', '50000', '75000', '100000', '125000', '150000', '90000'];

test('/api/caja/meta: porcentajes de la tienda de la CUENTA, mismas metas que /api/retos/mios, sin pesos y sin tomar nada de la peticion', async () => {
  const { t, config, vender, mios } = escenario();
  try {
    config({ bono_tienda_desde: Number(sumarDias(lunesDe(hoyTienda()), -7).replaceAll('-', '')), bono_tienda_linea_soledad: LINEA, bono_tienda_meta_tope: TOPE, bono_tienda_linea_salk: LINEA_SALK, bono_tienda_pb: 150 });
    const cuenta = (correo: string, roles: string, tiendaCuenta = '') => t.db.prepare(
      `insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, ?, ?, 1, ?, '', '')`).run(correo, correo.split('@')[0], roles, tiendaCuenta);
    cuenta('cajasalk@prueba.mx', 'cajero', 'salk'); cuenta('cajaromero@prueba.mx', 'cajero', 'romero');
    cuenta('pcsalk@prueba.mx', 'computadora', 'salk'); cuenta('pcsola@prueba.mx', 'computadora'); cuenta('rev@prueba.mx', 'revendedora');
    await vender('beto@prueba.mx', hoyTienda());   // lo vendido en Soledad esta semana
    const caja = async (correo: string, ruta = '/api/caja/meta', cuerpo?: unknown) => {
      t.env.DEV_USUARIO = correo; const r = cuerpo === undefined ? await t.pedir(ruta) : await t.pedir(ruta, cuerpo); t.env.DEV_USUARIO = DUENO; return r;
    };

    const ana = await caja('ana@prueba.mx');   // cajera sin tienda: la central
    assert.equal(ana.status, 200);
    assert.deepEqual(Object.keys(ana.cuerpo).sort(), ['bolsa', 'dia', 'metas', 'por_delante', 'tienda']);
    assert.equal(ana.cuerpo.tienda, TIENDAS.soledad.nombre);
    assert.equal(ana.cuerpo.bolsa, 0);
    assert.deepEqual(ana.cuerpo.metas, (await mios('ana@prueba.mx')).cuerpo.metas);   // misma fuente
    assert.deepEqual(ana.cuerpo.metas.map((x: { pct: number }) => x.pct), [33, 25, 20, 16]);
    assert.equal(ana.cuerpo.metas[0].minima_pct, 67);
    assert.equal(ana.cuerpo.dia, (new Date(`${hoyTienda()}T12:00:00Z`).getUTCDay() + 6) % 7 + 1);
    assert.equal(ana.cuerpo.por_delante, 33 >= Math.round(ana.cuerpo.dia * 100 / 7));
    const texto = JSON.stringify(ana.cuerpo);
    for (const prohibido of PESOS_DE_LA_TIENDA) assert.equal(texto.includes(prohibido), false, prohibido);
    assert.equal(texto.includes('@'), false);
    // El navegador no elige tienda ni persona.
    assert.deepEqual((await caja('ana@prueba.mx', '/api/caja/meta?tienda=salk&correo=cajasalk@prueba.mx')).cuerpo, ana.cuerpo);
    // Otra tienda ve la suya: lo vendido en Soledad no cuenta; Romero no tiene linea.
    const salk = await caja('cajasalk@prueba.mx');
    assert.deepEqual([salk.status, salk.cuerpo.tienda, salk.cuerpo.bolsa, salk.cuerpo.por_delante], [200, TIENDAS.salk.nombre, 0, false]);
    assert.deepEqual(salk.cuerpo.metas.map((x: { n: number; pct: number; lograda: boolean }) => [x.n, x.pct, x.lograda]),
      [[1, 0, false], [2, 0, false], [3, 0, false], [4, 0, false]]);
    assert.deepEqual((await caja('cajaromero@prueba.mx')).cuerpo.metas, []);
    // La computadora de caja entra sin PIN (la franja se pinta antes) y tiene la tienda de su cuenta; sin tienda asignada, nada.
    const pcSalk = await caja('pcsalk@prueba.mx');
    assert.deepEqual([pcSalk.status, pcSalk.cuerpo.tienda], [200, TIENDAS.salk.nombre]);
    assert.deepEqual((await caja('pcsola@prueba.mx')).cuerpo, { tienda: '', metas: [], bolsa: 0, dia: ana.cuerpo.dia, por_delante: false });
    // Quien no abre /caja no entra: capturista, revendedora, y escribir no existe.
    assert.equal((await caja('beto@prueba.mx')).status, 403);
    assert.equal((await caja('rev@prueba.mx')).status, 403);
    assert.equal((await caja('ana@prueba.mx', '/api/caja/meta', {})).status, 403);
    // Gerencia lo puede leer (la tienda central).
    assert.equal((await t.pedir('/api/caja/meta')).status, 200);
  } finally { t.db.close(); }
});

test('#998 /api/caja/meta y /api/retos/mios: una venta de revendedora no mueve el porcentaje; una venta normal si', async () => {
  const { t, config, empleado, vender, mios } = escenario();
  try {
    config({ bono_tienda_desde: Number(sumarDias(lunesDe(hoyTienda()), -7).replaceAll('-', '')), bono_tienda_linea_soledad: LINEA, bono_tienda_meta_tope: TOPE, bono_tienda_pb: 150 });
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('rev@prueba.mx', 'rev', 'revendedora', 1, '', '')`).run();
    await empleado('Ana', 'ana@prueba.mx');
    const pcts = async () => {
      t.env.DEV_USUARIO = 'ana@prueba.mx'; const caja = (await t.pedir('/api/caja/meta')).cuerpo; t.env.DEV_USUARIO = DUENO;
      const m = (await mios('ana@prueba.mx')).cuerpo;
      assert.deepEqual(caja.metas, m.metas);   // la barra y Mis retos salen del mismo total
      return [m.tienda_pct, ...caja.metas.map((x: { pct: number }) => x.pct)];
    };
    await vender('beto@prueba.mx', hoyTienda());   // una venta normal: 25,000 contra metas 75k, 100k, 125k, 150k
    assert.deepEqual(await pcts(), [33, 33, 25, 20, 16]);

    // El apartado de una revendedora cobrado en la caja de la tienda: la venta existe, pero la barra no se mueve.
    const deRevendedora = await vender('ana@prueba.mx', hoyTienda());
    t.db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, envio, vendedora, estado, vence_en, anticipo, forma_pago,
        saldo, saldo_vence_en, venta_id, creado_en, actualizado_en)
      values ('p-rev', 1, 'c', '4440000000', 'tienda', 0, 'rev@prueba.mx', 'vendido', '', 0, 'efectivo', 0, '', ?, '', '')`).run(deRevendedora);
    t.db.prepare(`update ventas set pedido_id = 'p-rev' where id = ?`).run(deRevendedora);
    assert.deepEqual(await pcts(), [33, 33, 25, 20, 16]);
    assert.equal((await mios('ana@prueba.mx')).cuerpo.semana.ventas, VENTA);   // lo propio de quien atendio no cambia: sigue siendo su venta

    // Si la cuenta que levanto el pedido no es revendedora (una cajera por WhatsApp), es venta de la tienda y cuenta.
    t.db.prepare(`update pedidos set vendedora = 'ana@prueba.mx' where id = 'p-rev'`).run();
    assert.deepEqual(await pcts(), [66, 66, 50, 40, 33]);
    t.db.prepare(`update pedidos set vendedora = 'rev@prueba.mx' where id = 'p-rev'`).run();

    await vender('beto@prueba.mx', hoyTienda());   // otra venta normal si la mueve (50,000)
    assert.deepEqual(await pcts(), [66, 66, 50, 40, 33]);
    await vender('beto@prueba.mx', hoyTienda());   // al llegar a 75,000 alcanza Meta 1 (100 %)
    assert.deepEqual(await pcts(), [100, 100, 75, 60, 50]);
  } finally { t.db.close(); }
});

test('/api/caja/meta: sin linea, sin tope o sin fecha de inicio del bono, metas vacio; con todas logradas, por delante del ritmo', async () => {
  const { t, config, vender } = escenario();
  try {
    const pedir = async (correo = 'ana@prueba.mx') => { t.env.DEV_USUARIO = correo; const r = await t.pedir('/api/caja/meta'); t.env.DEV_USUARIO = DUENO; return r.cuerpo; };
    assert.deepEqual((await pedir()).metas, []);   // nada configurado
    config({ bono_tienda_linea_soledad: LINEA, bono_tienda_meta_tope: TOPE });   // sin fecha de inicio: apagado
    assert.deepEqual((await pedir()).metas, []);
    config({ bono_tienda_desde: Number(sumarDias(lunesDe(hoyTienda()), -7).replaceAll('-', '')), bono_tienda_linea_soledad: 10000, bono_tienda_meta_tope: 0 });
    assert.deepEqual((await pedir()).metas, []);   // sin tope > linea no hay metas
    config({ bono_tienda_meta_tope: 22000, bono_tienda_pb: 1000 });
    await vender('beto@prueba.mx', hoyTienda());   // 25,000 contra tope 22,000: todas las metas logradas, bolsa topada en La grande (1200)
    const cuerpo = await pedir();
    assert.equal(cuerpo.metas.length, 4);
    assert.equal(cuerpo.metas.every((m: { lograda: boolean }) => m.lograda), true);
    assert.equal(cuerpo.bolsa, 1200);
    assert.equal(cuerpo.por_delante, true);
  } finally { t.db.close(); }
});

test('/api/retos/mios: «mi bono de la semana pasada» sale solo de lo asentado y solo para su dueña; sin asentar no hay importe', async () => {
  const { t, config, empleado, trabajo, vender, mios } = escenario();
  try {
    const pasada = sumarDias(lunesDe(hoyTienda()), -7);
    // linea = 10,000, tope = 25,000 -> La grande = 25,000 -> bolsa = floor(15000 * 1000 / 10000) = 1500.
    // Ana 3 dias y Beto 2 dias (total 5) -> 900 para Ana y 600 para Beto (distintos a los bonos de metas 375/750/1125/1500).
    config({ bono_tienda_desde: Number(sumarDias(pasada, -7).replaceAll('-', '')), bono_tienda_linea_soledad: 10000, bono_tienda_meta_tope: 25000, bono_tienda_pb: 1000, bono_d_cada: 100, bono_d_tope: 50 });
    const ana = await empleado('Ana', 'ana@prueba.mx');
    const beto = await empleado('Beto', 'beto@prueba.mx');
    for (let i = 0; i < 3; i++) trabajo(ana, sumarDias(pasada, i));
    for (let i = 0; i < 2; i++) trabajo(beto, sumarDias(pasada, i));
    await vender('beto@prueba.mx', sumarDias(pasada, 2));   // 25,000 alcanza La grande: bolsa de 1,500, 3 de 5 dias para Ana

    // Aun sin asentar: no hay importe (no se recalcula) y el JSON no trae la parte de Ana ni cifras de venta.
    const antes = (await mios('ana@prueba.mx')).cuerpo;
    assert.deepEqual(antes.bono_pasado, { semana: pasada, registrado: false, importe: null, d: null });
    assert.equal(JSON.stringify(antes).includes('900'), false);

    assert.equal((await t.pedir('/api/reportes/equipo/bono', { semana: pasada })).status, 201);
    const a = (await mios('ana@prueba.mx', '/api/retos/mios?correo=beto@prueba.mx&empleado=' + beto)).cuerpo;   // la peticion no cambia de persona
    const b = (await mios('beto@prueba.mx')).cuerpo;
    assert.deepEqual(a.bono_pasado, { semana: pasada, registrado: true, importe: 900, d: 9 });
    assert.deepEqual(b.bono_pasado, { semana: pasada, registrado: true, importe: 600, d: 6 });
    // Cada quien ve lo suyo: nada de la otra persona ni ventas/linea/tope de la tienda.
    assert.equal(JSON.stringify(a).includes('600'), false);
    assert.equal(JSON.stringify(a).includes('Beto'), false);
    for (const prohibido of ['25000', '10000']) { assert.equal(JSON.stringify(a).includes(prohibido), false, prohibido); assert.equal(JSON.stringify(b).includes(prohibido), false, prohibido); }
    assert.deepEqual(Object.keys(a.bono_pasado).sort(), ['d', 'importe', 'registrado', 'semana']);
    // Cambiar la config despues de asentar no cambia lo que se muestra: es lo pagado, no un recalculo.
    config({ bono_tienda_pb: 100, bono_tienda_linea_soledad: 20000 });
    assert.deepEqual((await mios('ana@prueba.mx')).cuerpo.bono_pasado, { semana: pasada, registrado: true, importe: 900, d: 9 });
    // Alguien sin ficha de empleada, o que no estaba en el reparto, no ve importe aunque la semana ya este asentada.
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cris@prueba.mx', 'Cris', 'cajero', 1, '', '')`).run();
    assert.deepEqual((await mios('cris@prueba.mx')).cuerpo.bono_pasado, { semana: pasada, registrado: false, importe: null, d: null });
  } finally { t.db.close(); }
});

// ---- #1059/#1073: reto de bultos por piezas acumuladas. Bultos armados con la API real; `reto_bultos_piezas` chico para no crear cientos de piezas. ----
const ROPA = 'c3333333-3333-4333-8333-333333333333';
const sinGuion = (dia: string) => Number(dia.replaceAll('-', ''));
const camisa = (db: ReturnType<typeof tienda>['db']) => db.prepare(`insert into productos (id, codigo, nombre, categoria, precio, stock, semana_ingreso, creado_en, actualizado_en)
  values (?, 'ED-000003', 'Camisa', 'ropa', 9000, 100, 'S40', '', '')`).run(ROPA);

async function retoBultos(extra: Record<string, string> = {}) {
  const e = escenario();
  const { t } = e;
  camisa(t.db);
  const ana = await e.empleado('Ana', 'ana@prueba.mx');
  await e.empleado('Beto', 'beto@prueba.mx');
  const hoy = hoyTienda();
  const desde = sinGuion(sumarDias(hoy, -5));
  const cfg = (c: Record<string, string>) => { for (const [k, v] of Object.entries(c)) t.db.prepare('insert or replace into config (clave, valor) values (?, ?)').run(k, v); };
  e.soloUno('');   // los retos de venta quedan apagados: solo se prueba el de bultos
  cfg({ reto_bultos_empleado: ana, reto_bultos_desde: String(desde), reto_bultos_hasta: String(sinGuion(hoy)),
    reto_bultos_piezas: '7', reto_d_bultos: '40', ...extra });
  /** Un bulto de Soledad a `destino` con las líneas [código, cantidad]; cerrado, y recibido por folio si `recibir`. */
  const bulto = async (lineas: [string, number][], { destino = 'salk', recibir = true, origen = '' } = {}) => {
    const r = await t.pedir('/api/bultos', { id: crypto.randomUUID(), destino, ...(origen ? { origen } : {}) });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    const folio = r.cuerpo.folio as string;
    for (const [codigo, cantidad] of lineas) {
      const p = await t.pedir(`/api/bultos/${folio}/piezas`, { id: crypto.randomUUID(), codigo, cantidad });
      assert.equal(p.status, 201, JSON.stringify(p.cuerpo));
    }
    assert.equal((await t.pedir(`/api/bultos/${folio}/cerrar`, {})).status, 200);
    if (recibir) assert.equal((await t.pedir('/api/bultos/recibir', { folio })).status, 200);
    return folio;
  };
  const diferencia = async (folio: string, tipo: 'sobro' | 'falto', codigo = 'ED-000001') => {
    const r = await t.pedir(`/api/bultos/${folio}/diferencia`, { id: crypto.randomUUID(), tipo, codigo });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  };
  /** Recibir pieza por pieza (#982) necesita la tienda destino: gerencia pasa un momento a la cuenta de Salk. */
  const porPieza = async (codigo: string, veces: number) => {
    t.db.prepare(`update usuarios set tienda = 'salk' where correo in (?, 'ana@prueba.mx')`).run(DUENO);
    try { for (let i = 0; i < veces; i++) assert.equal((await t.pedir('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo })).status, 201); }
    finally { t.db.prepare(`update usuarios set tienda = '' where correo = ?`).run(DUENO); }
  };
  const logrosBultos = () => (t.db.prepare(`select ref, d from retos_logros where correo = 'ana@prueba.mx' and logro = 'bultos' order by ref`).all() as { ref: string; d: number }[]).map((l) => ({ ...l }));
  return { ...e, ana, desde, cfg, bulto, diferencia, porPieza, logrosBultos, hoy };
}

test('#1059 #1073 reto de bultos: suman las piezas de los bultos válidos y solo ellas; el cron paga una tanda por cada N piezas, sin duplicar', async () => {
  const r = await retoBultos();
  const { t } = r;
  try {
    const v1 = await r.bulto([['ED-000001', 3]]);                        // válido (3 piezas generales)
    await r.bulto([['ED-000001', 2], ['ED-000003', 6]]);                 // aporta 2: las 6 de ropa no suman
    await r.bulto([['ED-000001', 2]]);                                   // chico: sin mínimo por bulto, aporta 2
    const camino = await r.bulto([['ED-000001', 3]], { recibir: false }); // en camino
    const falta = await r.bulto([['ED-000001', 3]]); await r.diferencia(falta, 'falto');   // faltante sin resolver: no cuenta
    const neto = await r.bulto([['ED-000001', 3]]); await r.diferencia(neto, 'sobro'); await r.diferencia(neto, 'falto');   // sobrante y faltante de la misma pieza: neto cero, cuenta
    await r.bulto([['ED-000001', 1], ['ED-000001', 1], ['ED-000001', 1]], { recibir: false });
    await r.porPieza('ED-000001', 3);                                    // recibido pieza por pieza completo: cuenta (sus unidades están en las partes)
    await r.bulto([['ED-000001', 1], ['ED-000001', 1], ['ED-000001', 1]], { recibir: false });
    await r.porPieza('ED-000001', 1);                                    // a medio recibir: sigue en camino
    const viejo = await r.bulto([['ED-000001', 3]]);
    t.db.prepare('update bultos set cerrado_en = ? where folio = ?').run(a(sumarDias(r.hoy, -9)), viejo);   // fuera del periodo
    await r.bulto([['ED-000001', 3]], { origen: 'salk', destino: 'romero' });   // entre sucursales: no es de Soledad

    const cfg = await configRetos(t.env);
    assert.deepEqual(await bultosDelReto(t.env, cfg), { validas: 13, en_camino: 6 });   // válidas: 3 + 2 + 2 + neto 3 + piezas 3; en camino: camino 3 y el medio recibido 3

    // Tandas de 7 piezas: con 13 válidas, una tanda.
    assert.equal(await otorgarLogros(t.env), 1);
    assert.deepEqual(r.logrosBultos(), [{ ref: `${r.desde}:1`, d: 40 }]);
    assert.equal(await otorgarLogros(t.env), 0);                        // segunda corrida: ni logro ni lote nuevo
    assert.deepEqual(r.logrosBultos(), [{ ref: `${r.desde}:1`, d: 40 }]);
    assert.deepEqual(r.lotes().map((l) => l.importe), [4000]);
    assert.deepEqual(r.logros('beto@prueba.mx'), [], 'otra empleada no recibe nada');

    // Llega el que iba en camino: 16 válidas, segunda tanda.
    assert.equal((await t.pedir('/api/bultos/recibir', { folio: camino })).status, 200);
    assert.equal(await otorgarLogros(t.env), 1);
    assert.deepEqual(r.logrosBultos().map((l) => l.ref), [`${r.desde}:1`, `${r.desde}:2`]);
    assert.equal(r.lotes().length, 2);

    // Una diferencia posterior no revierte lo pagado ni lo duplica; el siguiente bulto válido solo repone el hueco.
    await r.diferencia(v1, 'falto');
    assert.deepEqual(await bultosDelReto(t.env, cfg), { validas: 13, en_camino: 3 });
    assert.equal(await otorgarLogros(t.env), 0);
    assert.equal(r.logrosBultos().length, 2);
    await r.bulto([['ED-000001', 3]]);                                  // 16 válidas otra vez: la tanda 2 ya estaba pagada
    assert.equal(await otorgarLogros(t.env), 0);
    await r.bulto([['ED-000001', 3]]); await r.bulto([['ED-000001', 3]]);   // 22 válidas: tercera tanda
    assert.equal(await otorgarLogros(t.env), 1);
    assert.deepEqual(r.logrosBultos().map((l) => l.ref), [`${r.desde}:1`, `${r.desde}:2`, `${r.desde}:3`]);
    assert.equal(r.lotes().length, 3);
  } finally { t.db.close(); }
});

test('#1073 reto de bultos: varios bultos chicos suman una tanda; con diferencia no aportan; la ropa no suma', async () => {
  const r = await retoBultos({ reto_bultos_piezas: '10' });
  const { t } = r;
  try {
    // Ninguno llega a 10 por sí solo.
    await r.bulto([['ED-000001', 4]]);
    await r.bulto([['ED-000001', 3], ['ED-000003', 20]]);   // 3 generales; las 20 de ropa no suman
    const cfg = await configRetos(t.env);
    assert.deepEqual(await bultosDelReto(t.env, cfg), { validas: 7, en_camino: 0 });
    assert.equal(await otorgarLogros(t.env), 0, 'con 7 de 10 todavía no hay premio');

    const malo = await r.bulto([['ED-000001', 5]]); await r.diferencia(malo, 'falto');   // con diferencia: no aporta ninguna pieza
    assert.deepEqual(await bultosDelReto(t.env, cfg), { validas: 7, en_camino: 0 });
    assert.equal(await otorgarLogros(t.env), 0);

    await r.bulto([['ED-000001', 3]]);   // 10 en total repartidas en tres bultos
    assert.equal(await otorgarLogros(t.env), 1);
    assert.deepEqual(r.logrosBultos(), [{ ref: `${r.desde}:1`, d: 40 }]);
    await r.bulto([['ED-000001', 9]]);   // 19: todavía una sola tanda
    assert.equal(await otorgarLogros(t.env), 0);
    await r.bulto([['ED-000001', 1]]);   // 20: la segunda
    assert.equal(await otorgarLogros(t.env), 1);
    assert.deepEqual(r.logrosBultos().map((l) => l.ref), [`${r.desde}:1`, `${r.desde}:2`]);
  } finally { t.db.close(); }
});

test('#1059 reto de bultos: el premio no se recorta con el tope mensual ni gasta el tope de los otros logros', async () => {
  const r = await retoBultos({ reto_bultos_piezas: '6' });
  const { t } = r;
  try {
    r.soloUno('reto_d_viejo', { reto_d_tope_mes: 60 });   // tope de 60: dos tandas de 40 lo rebasan
    r.piezaAntigua();
    for (let i = 0; i < 4; i++) await r.bulto([['ED-000001', 3]]);
    await otorgarLogros(t.env);   // primero se pagan los de bultos (80 D, más que el tope) y después llegan los de venta
    assert.deepEqual(r.logrosBultos().map((l) => l.d), [40, 40], 'sin recorte');
    for (let i = 0; i < 3; i++) await r.vender('ana@prueba.mx');
    await otorgarLogros(t.env);
    // Los de venta siguen con su tope completo: 50 + 10 + 0, como si no existiera el reto de bultos.
    assert.deepEqual(r.logros().filter((l) => l.logro === 'antiguedad').map((l) => l.d).sort((x, y) => y - x), [50, 10, 0]);
    const m = (await r.mios('ana@prueba.mx')).cuerpo;
    assert.deepEqual(m.mes, { ganado: 60, tope: 60 });
    assert.deepEqual(m.logros_por_tipo, { antiguedad: 3, bultos: 2 });
  } finally { t.db.close(); }
});

test('#1059 reto de bultos: solo la persona configurada ve el reto; las claves no salen de /api/config', async () => {
  const r = await retoBultos({ reto_bultos_piezas: '4' });
  const { t } = r;
  try {
    await r.bulto([['ED-000001', 3]]); await r.bulto([['ED-000001', 3]], { recibir: false });
    await otorgarLogros(t.env);
    const ana = (await r.mios('ana@prueba.mx')).cuerpo;
    const d = String(r.desde);
    assert.deepEqual(ana.bultos, { validas: 3, en_camino: 3, piezas: 4, d: 40, desde: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, hasta: r.hoy, tandas: 0 });
    const beto = (await r.mios('beto@prueba.mx')).cuerpo;
    assert.equal('bultos' in beto, false);
    assert.equal(JSON.stringify(beto).includes('bultos'), false);
    assert.deepEqual(beto.reglas, ana.reglas, 'las reglas fijas no cambian para nadie');
    // Se renueva el reto con otro periodo: las tandas del anterior no cuentan para el avance del nuevo.
    await r.bulto([['ED-000001', 3]]);
    await otorgarLogros(t.env);
    assert.equal((await r.mios('ana@prueba.mx')).cuerpo.bultos.tandas, 1);
    const nuevo = String(sinGuion(sumarDias(r.hoy, -2)));
    r.cfg({ reto_bultos_desde: nuevo });
    const renovado = (await r.mios('ana@prueba.mx')).cuerpo.bultos;
    assert.deepEqual([renovado.tandas, renovado.validas], [0, 6]);
    // Persona inactiva: tampoco.
    t.db.prepare(`update empleados set activo = 0 where correo = 'ana@prueba.mx'`).run();
    assert.equal('bultos' in (await r.mios('ana@prueba.mx')).cuerpo, false);
    t.db.prepare(`update empleados set activo = 1 where correo = 'ana@prueba.mx'`).run();

    // GET /api/config: gerencia las ve; un capturista, no.
    const dueno = (await t.pedir('/api/config')).cuerpo;
    assert.equal(dueno.reto_d_bultos, '40');
    assert.equal(dueno.reto_bultos_empleado, r.ana);
    t.env.DEV_USUARIO = 'beto@prueba.mx';
    const capturista = await t.pedir('/api/config');
    t.env.DEV_USUARIO = DUENO;
    assert.equal(capturista.status, 200);
    assert.deepEqual(Object.keys(capturista.cuerpo).filter((k) => k.startsWith('reto_bultos_') || k === 'reto_d_bultos'), []);
  } finally { t.db.close(); }
});

test('#1059 reto de bultos: sin configuración, o apagado, o sin cuenta, no pasa nada', async () => {
  const e = escenario();
  const { t } = e;
  try {
    const ana = await e.empleado('Ana', 'ana@prueba.mx');
    const folio = (await t.pedir('/api/bultos', { id: crypto.randomUUID(), destino: 'salk' })).cuerpo.folio as string;
    await t.pedir(`/api/bultos/${folio}/piezas`, { id: crypto.randomUUID(), codigo: 'ED-000001', cantidad: 9 });
    await t.pedir(`/api/bultos/${folio}/cerrar`, {});
    assert.equal((await t.pedir('/api/bultos/recibir', { folio })).status, 200);
    const hoy = hoyTienda();
    const cfg = (c: Record<string, string>) => { for (const [k, v] of Object.entries(c)) t.db.prepare('insert or replace into config (clave, valor) values (?, ?)').run(k, v); };
    const desde = String(sinGuion(sumarDias(hoy, -5)));
    const nada = async () => {
      assert.equal(await otorgarLogros(t.env), 0); assert.deepEqual(e.logros(), []); assert.equal(e.lotes().length, 0);
      assert.equal('bultos' in (await e.mios('ana@prueba.mx')).cuerpo, false);
    };
    await nada();                                                           // sin ninguna clave
    cfg({ reto_bultos_desde: desde, reto_bultos_hasta: String(sinGuion(hoy)), reto_bultos_piezas: '9', reto_d_bultos: '40', reto_bultos_empleado: '' });
    await nada();                                                           // sin persona
    cfg({ reto_bultos_empleado: ana, reto_d_bultos: '0' }); await nada();   // sin premio
    cfg({ reto_d_bultos: '40', reto_bultos_desde: '0' }); await nada();     // sin periodo
    cfg({ reto_bultos_desde: desde, reto_bultos_hasta: String(sinGuion(sumarDias(hoy, -6))) }); await nada();   // periodo al revés
    cfg({ reto_bultos_hasta: String(sinGuion(hoy)), reto_bultos_piezas: '0' }); await nada();                   // sin piezas por premio
    cfg({ reto_bultos_piezas: '9', reto_bultos_empleado: 'no-existe' }); await nada();                       // persona que no existe
    cfg({ reto_bultos_empleado: ana });
    t.db.prepare(`update empleados set activo = 0 where id = ?`).run(ana); await nada();                        // persona dada de baja
    t.db.prepare(`update empleados set activo = 1, correo = '' where id = ?`).run(ana); await nada();           // sin cuenta ligada
    t.db.prepare(`update empleados set correo = 'ana@prueba.mx' where id = ?`).run(ana);
    // Ya completo, paga: confirma que lo anterior no pasaba por otra razón.
    assert.equal(await otorgarLogros(t.env), 1);
    assert.equal(e.logros().length, 1);
  } finally { t.db.close(); }
});
