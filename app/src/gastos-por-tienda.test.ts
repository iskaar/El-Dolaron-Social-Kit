// node --test src/gastos-por-tienda.test.ts
// Gastos, nómina y resultado por tienda (Issue #1110, parte de #802): de qué tienda es cada gasto y cada pago de nómina, el cuadre por tienda
// contra el total, la ruta que cambia la tienda y la migración 098 sobre datos anteriores a ella. Datos inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tienda as montar, DUENO, PRODUCTO } from './prueba-d1.ts';
import { TIENDAS } from './cuentas.ts';
import { hoyTienda } from './reportes.ts';
import { estadoHtml, notaEstado, porTiendaHtml, avisoTienda, tarjetasFinanzas } from '../public/reportes-finanzas.js';
import { tarjetasKpi } from '../public/reportes-resumen.js';

type T = ReturnType<typeof montar>;
const hoy = () => hoyTienda();
const suma = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const gasto = (extra: Record<string, unknown> = {}) => ({ fecha: hoy(), categoria: 'renta', importe: 1000, origen: 'fuera', ...extra });
const cuenta = (t: T, correo: string, roles: string, tiendaCuenta = '') =>
  t.db.prepare("insert into usuarios (correo, nombre, roles, activo, tienda, caja, creado_en, actualizado_en) values (?, 'Prueba', ?, 1, ?, '', '', '')").run(correo, roles, tiendaCuenta);
const tiendaDelGasto = (t: T, id: string) => (t.db.prepare('select tienda from gastos where id = ?').get(id) as { tienda: string }).tienda;

test('un gasto lleva su tienda: la elegida, «negocio», la de su caja o sin asignar; una tienda inventada se rechaza', async () => {
  const t = montar();
  const fuera = await t.pedir('/api/gastos', gasto({ tienda: 'salk' }));
  assert.equal(fuera.status, 201);
  assert.equal(fuera.cuerpo.tienda, 'salk');
  assert.equal(tiendaDelGasto(t, fuera.cuerpo.id), 'salk');
  assert.equal(tiendaDelGasto(t, (await t.pedir('/api/gastos', gasto({ tienda: 'negocio' }))).cuerpo.id), 'negocio');

  for (const mala of ['narnia', 'SALK', 'Soledad', 7, {}, ['salk']]) {
    const r = await t.pedir('/api/gastos', gasto({ tienda: mala }));
    assert.equal(r.status, 400, JSON.stringify(mala));
    assert.equal(r.cuerpo.error, 'Tienda invalida.');
  }
  assert.equal(t.db.prepare('select count(*) n from gastos').get()!.n, 2, 'lo rechazado no se guarda');

  // Cliente viejo (sin `tienda`): fuera de caja queda sin asignar; del cajón, con la tienda de la caja. Nunca falla.
  const viejoFuera = await t.pedir('/api/gastos', gasto());
  assert.equal(viejoFuera.status, 201);
  assert.equal(tiendaDelGasto(t, viejoFuera.cuerpo.id), '');
  const viejoCaja = await t.pedir('/api/gastos', gasto({ origen: 'caja', caja: 'Caja 2' }));
  assert.equal(viejoCaja.status, 201);
  assert.equal(tiendaDelGasto(t, viejoCaja.cuerpo.id), 'soledad');

  // Gerencia le puede poner otra tienda a un gasto de caja desde el principio.
  const otra = await t.pedir('/api/gastos', gasto({ origen: 'caja', caja: 'Caja 1', tienda: 'romero' }));
  assert.equal(tiendaDelGasto(t, otra.cuerpo.id), 'romero');
  t.db.close();
});

test('un gasto de la caja de una sucursal es de esa sucursal, y un retiro tipo gasto sin fila en gastos también', async () => {
  const t = montar();
  t.db.prepare('update usuarios set tienda = ? where correo = ?').run('salk', DUENO);
  const caja = await t.pedir('/api/gastos', gasto({ origen: 'caja', caja: 'Salk 1', categoria: 'limpieza' }));
  assert.equal(caja.status, 201, JSON.stringify(caja.cuerpo));
  assert.equal(tiendaDelGasto(t, caja.cuerpo.id), 'salk');

  const retiro = (id: string, cajaR: string) => t.db.prepare(
    "insert into retiros (id, tipo, caja, cajero, importe, motivo, corte_id, creado_en, categoria) values (?, 'gasto', ?, 'c@prueba.mx', 500, 'Sin fila', null, ?, 'luz')")
    .run(id, cajaR, `${hoy()}T18:00:00.000Z`);
  retiro('r-romero', 'Romero 2'); retiro('r-soledad', 'Caja 3'); retiro('r-vacia', '');
  const lista = (await t.pedir(`/api/gastos?mes=${hoy().slice(0, 7)}`, undefined, 'GET')).cuerpo.gastos as { id: string; tienda: string }[];
  const de = (id: string) => lista.find((g) => g.id === id)?.tienda;
  assert.equal(de('r-romero'), 'romero');
  assert.equal(de('r-soledad'), 'soledad');
  assert.equal(de('r-vacia'), 'soledad', 'una caja desconocida cuenta como Soledad, igual que tiendaDeCaja');
  assert.equal(de(caja.cuerpo.id), 'salk');
  assert.equal(lista.filter((g) => g.id === caja.cuerpo.id).length, 1, 'el gasto de caja sigue contando una sola vez');
  t.db.close();
});

test('PUT /api/gastos/:id/tienda cambia solo la tienda; valida, no encuentra lo que no existe y respeta los permisos de gastos', async () => {
  const t = montar();
  const { cuerpo: { id } } = await t.pedir('/api/gastos', gasto({ nota: 'Original', importe: 4321 }));
  const cambiar = (idGasto: string, tiendaNueva: unknown) => t.pedir(`/api/gastos/${idGasto}/tienda`, { tienda: tiendaNueva }, 'PUT');
  assert.equal((await cambiar(id, 'romero')).status, 200);
  assert.deepEqual({ ...t.db.prepare('select tienda, importe, nota, categoria from gastos where id = ?').get(id) }, { tienda: 'romero', importe: 4321, nota: 'Original', categoria: 'renta' });
  assert.equal((await cambiar(id, 'negocio')).cuerpo.tienda, 'negocio');
  for (const mala of ['', 'narnia', null, undefined, 3]) assert.equal((await cambiar(id, mala)).status, 400, String(mala));
  assert.equal(tiendaDelGasto(t, id), 'negocio', 'lo inválido no cambia nada');
  assert.equal((await cambiar(crypto.randomUUID(), 'salk')).status, 404);
  assert.equal((await cambiar('no-es-uuid', 'salk')).status, 400);
  assert.equal((await t.pedir(`/api/gastos/${id}/tienda`, undefined, 'GET')).status, 405);
  assert.equal((await t.pedir(`/api/gastos/${id}/tienda`, {}, 'DELETE')).status, 405);

  // Los mismos permisos que registrar gastos: el auxiliar sí, el cajero y el inversionista no.
  cuenta(t, 'aux@prueba.mx', 'auxiliar'); cuenta(t, 'caj@prueba.mx', 'cajero'); cuenta(t, 'inv@prueba.mx', 'inversionista');
  t.env.DEV_USUARIO = 'aux@prueba.mx';
  assert.equal((await cambiar(id, 'salk')).status, 200);
  for (const correo of ['caj@prueba.mx', 'inv@prueba.mx']) {
    t.env.DEV_USUARIO = correo;
    assert.equal((await cambiar(id, 'romero')).status, 403, correo);
  }
  assert.equal(tiendaDelGasto(t, id), 'salk');
  t.db.close();
});

test('un pago o adelanto de nómina lleva la tienda de la cuenta de la persona al registrarlo y no la pierde si luego cambia', async () => {
  const t = montar();
  const empleado = '11111111-1111-4111-8111-111111111111', sinCuenta = '22222222-2222-4222-8222-222222222222';
  cuenta(t, 'caj@prueba.mx', 'cajero', 'salk');
  const alta = (idE: string, correo?: string) => t.pedir(`/api/nomina/empleados/${idE}`, { nombre: 'Persona', periodo: 'diario', pago_dia: 10000, dias: [], pin: '123456', ...(correo ? { correo } : {}) });
  assert.equal((await alta(empleado, 'caj@prueba.mx')).status, 201);
  assert.equal((await alta(sinCuenta)).status, 201);
  const mover = async (idE: string, tipo: string, extra: Record<string, unknown> = {}) => {
    const id = crypto.randomUUID();
    const r = await t.pedir('/api/nomina/movimientos', { id, empleado_id: idE, tipo, fecha: hoy(), importe: 1500, origen: 'fuera', ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return (t.db.prepare('select tienda from nomina_movimientos where id = ?').get(id) as { tienda: string }).tienda;
  };
  const primero = await mover(empleado, 'adelanto');
  assert.equal(primero, 'salk');
  t.db.prepare("update usuarios set tienda = 'romero' where correo = 'caj@prueba.mx'").run();   // la persona se cambia de tienda
  assert.equal(await mover(empleado, 'adelanto'), 'romero');
  assert.equal(t.db.prepare("select count(*) n from nomina_movimientos where tienda = 'salk'").get()!.n, 1, 'el pago anterior conserva su tienda');
  t.db.prepare("update usuarios set tienda = '' where correo = 'caj@prueba.mx'").run();          // cuenta sin tienda = Soledad
  assert.equal(await mover(empleado, 'adelanto', { origen: 'caja', caja: 'Caja 1' }), 'soledad');
  assert.equal(await mover(sinCuenta, 'adelanto'), '', 'sin cuenta ligada: sin asignar');
  // Un devengo no es gasto: no lleva tienda.
  const dev = await t.pedir('/api/nomina/movimientos', { id: crypto.randomUUID(), empleado_id: empleado, tipo: 'devengo', fecha: hoy(), importe: 10000, origen: 'manual' });
  assert.equal(dev.status, 201, JSON.stringify(dev.cuerpo));
  assert.equal(t.db.prepare("select tienda from nomina_movimientos where tipo = 'devengo'").get()!.tienda, '');
  t.db.close();
});

test('#1161: la auxiliar (sin tienda) paga del cajón de una sucursal: la caja vale si es de la tienda del gasto o de la persona', async () => {
  const t = montar();
  cuenta(t, 'aux@prueba.mx', 'auxiliar'); cuenta(t, 'caj@prueba.mx', 'cajero', 'salk');
  t.env.DEV_USUARIO = 'aux@prueba.mx';
  const luz = await t.pedir('/api/gastos', gasto({ origen: 'caja', caja: 'Salk 1', tienda: 'salk', categoria: 'luz' }));
  assert.equal(luz.status, 201, JSON.stringify(luz.cuerpo));
  assert.equal(tiendaDelGasto(t, luz.cuerpo.id), 'salk');
  assert.equal((t.db.prepare('select caja from retiros where id = ?').get(luz.cuerpo.retiro_id) as { caja: string }).caja, 'Salk 1', 'el retiro es del cajón de Salk');
  // La caja de otra tienda que no es ni la del gasto ni la de la cuenta se rechaza y no deja nada.
  const ajena = await t.pedir('/api/gastos', gasto({ origen: 'caja', caja: 'Salk 1', tienda: 'romero' }));
  assert.equal(ajena.status, 400);
  assert.equal(t.db.prepare("select count(*) n from retiros where caja = 'Salk 1'").get()!.n, 1);
  // Como antes: una caja de la tienda de la cuenta (Soledad) sigue valiendo.
  assert.equal((await t.pedir('/api/gastos', gasto({ origen: 'caja', caja: 'Caja 3', tienda: 'soledad' }))).status, 201);

  // Nómina: adelanto a una persona de Salk con el efectivo del cajón de Salk.
  const empleado = '33333333-3333-4333-8333-333333333333';
  assert.equal((await t.pedir(`/api/nomina/empleados/${empleado}`, { nombre: 'Persona', periodo: 'diario', pago_dia: 10000, dias: [], pin: '123456', correo: 'caj@prueba.mx' })).status, 201);
  assert.equal(((await t.pedir('/api/nomina', undefined, 'GET')).cuerpo.empleados as { id: string; tienda: string }[]).find((e) => e.id === empleado)?.tienda, 'salk', 'la lista trae la tienda de la persona');
  const adelanto = (caja: string) => t.pedir('/api/nomina/movimientos', { id: crypto.randomUUID(), empleado_id: empleado, tipo: 'adelanto', fecha: hoy(), importe: 1500, origen: 'caja', caja });
  const bien = await adelanto('Salk 2');
  assert.equal(bien.status, 201, JSON.stringify(bien.cuerpo));
  assert.equal(t.db.prepare("select count(*) n from retiros where tipo = 'nomina' and caja = 'Salk 2'").get()!.n, 1);
  assert.equal((await adelanto('Romero 1')).status, 400, 'ni de la persona ni de la cuenta');
  assert.equal((await adelanto('Caja 1')).status, 201, 'como antes, la de la cuenta');
  t.db.close();
});

/** Un día de la tienda con de todo y de cada tienda; devuelve las cifras que se esperan. */
async function sembrar(t: T) {
  t.db.prepare('update productos set stock = 100000 where id = ?').run(PRODUCTO);
  t.db.prepare("insert into empleados (id, nombre, periodo, pago_dia, creado_en) values ('e1', 'E', 'diario', 30000, '')").run();
  const dia = hoy();
  const vender = async (tiendaV: string, piezas: number, hora: number) => {
    const id = crypto.randomUUID();
    const r = await t.pedir('/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad: piezas }], forma_pago: 'efectivo', efectivo: 25000 * piezas, caja: 'Caja 1' });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    const cuando = `${dia}T${String(hora).padStart(2, '0')}:00:00.000Z`;
    t.db.prepare('update ventas set creado_en = ?, registrado_en = ?, tienda = ? where id = ?').run(cuando, cuando, tiendaV, id);
  };
  await vender('soledad', 2, 15); await vender('salk', 1, 16);
  const g = (categoria: string, importe: number, tiendaG: string) =>
    t.db.prepare("insert into gastos (id, fecha, categoria, importe, nota, origen, retiro_id, creado_por, creado_en, tienda) values (?, ?, ?, ?, '', 'fuera', null, 'x', '', ?)")
      .run(crypto.randomUUID(), dia, categoria, importe, tiendaG);
  g('renta', 100000, 'soledad'); g('luz', 30000, 'salk'); g('publicidad', 20000, 'negocio'); g('limpieza', 5000, '');
  g('inversionistas', 70000, 'salk');   // reparto: no se reparte entre tiendas ni resta del resultado
  const retiro = (id: string, tipo: string, cajaR: string, importe: number) => t.db.prepare(
    "insert into retiros (id, tipo, caja, cajero, importe, motivo, corte_id, creado_en, categoria) values (?, ?, ?, 'c@prueba.mx', ?, 'm', null, ?, ?)")
    .run(id, tipo, cajaR, importe, `${dia}T18:00:00.000Z`, tipo === 'gasto' ? 'otros' : '');
  retiro('rg-salk', 'gasto', 'Salk 1', 7000);          // gasto de caja sin fila en `gastos`: de la tienda de su caja
  retiro('rs-romero', 'retiro', 'Romero 1', 3000); retiro('rs-soledad', 'retiro', 'Caja 1', 1000);   // sin clasificar
  const m = (tipo: string, importe: number, tiendaM: string) =>
    t.db.prepare("insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, creado_por, creado_en, tienda) values (?, 'e1', ?, ?, ?, 'x', '', ?)")
      .run(crypto.randomUUID(), dia, tipo, importe, tiendaM);
  m('pago', -40000, 'soledad'); m('adelanto', 10000, 'salk'); m('pago', -6000, '');
  return { dia, q: `desde=${dia}&hasta=${dia}` };
}
const pedirReporte = (t: T, ruta: string, q: string) => t.pedir(`/api/reportes/${ruta}?${q}`, undefined, 'GET');

test('Finanzas, todas las tiendas: «Resultado por tienda» suma al centavo lo mismo que el estado de resultados', async () => {
  const t = montar();
  const { q } = await sembrar(t);
  const f = (await pedirReporte(t, 'finanzas', q)).cuerpo;
  const fila = (clave: string) => f.por_tienda.find((x: { clave: string }) => x.clave === clave);
  assert.deepEqual(f.por_tienda.map((x: { clave: string }) => x.clave), ['soledad', 'salk', 'romero', 'negocio', '']);
  assert.deepEqual({ ...fila('soledad') }, { clave: 'soledad', nombre: 'Soledad', ventas: 50000, gastos: 100000, nomina: 40000, resultado: -90000 });
  assert.deepEqual({ ...fila('salk') }, { clave: 'salk', nombre: 'Avenida Salk', ventas: 25000, gastos: 30000 + 7000, nomina: 10000, resultado: -22000 });
  assert.deepEqual({ ...fila('romero') }, { clave: 'romero', nombre: 'Coronel Romero', ventas: 0, gastos: 0, nomina: 0, resultado: 0 });
  assert.deepEqual({ ...fila('negocio') }, { clave: 'negocio', nombre: 'Todo el negocio', ventas: 0, gastos: 20000, nomina: 0, resultado: -20000 });
  assert.deepEqual({ ...fila('') }, { clave: '', nombre: 'Sin asignar', ventas: 0, gastos: 5000, nomina: 6000, resultado: -11000 });
  // El cuadre: la suma de las filas es el total de las tarjetas y del estado de resultados; los pagos a inversionistas quedan fuera de todo.
  const filas = f.por_tienda as { ventas: number; gastos: number; nomina: number; resultado: number }[];
  assert.equal(suma(filas.map((x) => x.ventas)), f.totales.ventas);
  assert.equal(suma(filas.map((x) => x.gastos + x.nomina)), f.totales.gastos);
  assert.equal(suma(filas.map((x) => x.resultado)), f.totales.ventas - f.totales.gastos);
  assert.equal(suma(f.estado.total_gastos), f.totales.gastos);
  assert.equal(f.totales.gastos, 100000 + 37000 + 20000 + 5000 + 56000);
  assert.equal(f.totales.inversionistas, 70000);
  assert.deepEqual(f.retiros_sin_clasificar, { n: 2, importe: 4000 });
  assert.equal(f.gastos_sin_asignar, null);
  const html = porTiendaHtml(f);
  assert.match(html, /Todo el negocio/);
  assert.match(html, /Sin asignar/);
  assert.match(html, /<tr class="total"><td>Total<\/td>/);
  assert.equal(avisoTienda(f), '');
  t.db.close();
});

test('Finanzas con una tienda: sus gastos, nómina y retiros, el resultado antes de gastos generales y el aviso de lo sin asignar', async () => {
  const t = montar();
  const { q } = await sembrar(t);
  const salk = (await pedirReporte(t, 'finanzas', `${q}&tienda=salk`)).cuerpo;
  assert.equal(salk.totales.ventas, 25000);
  assert.equal(salk.totales.gastos, 30000 + 7000 + 10000);
  assert.equal(salk.totales.inversionistas, null);
  assert.equal(salk.gastos_sin_asignar, 5000 + 6000);
  assert.equal(salk.por_tienda, null);
  assert.deepEqual(salk.retiros_sin_clasificar, { n: 0, importe: 0 });
  assert.equal(suma(salk.estado.total_gastos), salk.totales.gastos);
  assert.equal(salk.estado.inversionistas, undefined);
  const romero = (await pedirReporte(t, 'finanzas', `${q}&tienda=romero`)).cuerpo;
  assert.equal(romero.totales.gastos, 0);
  assert.deepEqual(romero.retiros_sin_clasificar, { n: 1, importe: 3000 }, 'el retiro se asigna por su caja');
  const soledad = (await pedirReporte(t, 'finanzas', `${q}&tienda=soledad`)).cuerpo;
  assert.equal(soledad.totales.gastos, 100000 + 40000);
  assert.deepEqual(soledad.retiros_sin_clasificar, { n: 1, importe: 1000 });

  // La pantalla: se rotula lo que el resultado no incluye y no pide «Todas las tiendas» para lo que ya se ve.
  assert.match(estadoHtml(salk), /Resultado operativo \(antes de gastos generales\)/);
  assert.doesNotMatch(estadoHtml(salk), /Pagos a inversionistas/);
  assert.match(notaEstado(salk), /antes de los gastos generales/);
  const tarjetas = tarjetasFinanzas(salk);
  assert.match(tarjetas.find((k: { clave: string }) => k.clave === 'resultado')!.pie, /antes de los gastos generales y del costo de la mercancía/);
  assert.match(tarjetas.find((k: { clave: string }) => k.clave === 'gastos')!.nota, /\$110\.00 de gastos y nómina sin tienda/);
  assert.equal(tarjetas.find((k: { clave: string }) => k.clave === 'gastos')!.valor, '$470.00');
  assert.equal(tarjetas.find((k: { clave: string }) => k.clave === 'inversionistas')!.valor, '—');
  assert.match(avisoTienda(salk), /\$110\.00 de gastos y nómina sin tienda/);
  assert.equal(porTiendaHtml(salk), '');
  // Sin nada por asignar el aviso no se queja.
  t.db.prepare("update gastos set tienda = 'negocio' where tienda = ''").run();
  t.db.prepare("update nomina_movimientos set tienda = 'negocio' where tienda = ''").run();
  assert.doesNotMatch(avisoTienda((await pedirReporte(t, 'finanzas', `${q}&tienda=salk`)).cuerpo), /sin tienda/);
  t.db.close();
});

test('Resumen con una tienda: gastos, resultado y retiros sin clasificar son de esa tienda; sin tienda no cambia ni un centavo', async () => {
  const t = montar();
  const { q } = await sembrar(t);
  const todo = (await pedirReporte(t, 'resumen', q)).cuerpo;
  assert.equal(todo.totales.gastos, 100000 + 37000 + 20000 + 5000 + 56000);   // sin los pagos a inversionistas, con la nómina
  assert.deepEqual(todo.retiros_sin_clasificar, { n: 2, importe: 4000 });
  assert.equal(todo.gastos_sin_asignar, null);
  const salk = (await pedirReporte(t, 'resumen', `${q}&tienda=salk`)).cuerpo;
  assert.equal(salk.totales.gastos, 47000);
  assert.equal(salk.totales.ventas, 25000);
  assert.equal(salk.gastos_sin_asignar, 11000);
  assert.deepEqual(salk.retiros_sin_clasificar, { n: 0, importe: 0 });
  assert.deepEqual((await pedirReporte(t, 'resumen', `${q}&tienda=romero`)).cuerpo.retiros_sin_clasificar, { n: 1, importe: 3000 });
  const tarjetas = tarjetasKpi(salk, null);
  assert.equal(tarjetas.find((k: { clave: string }) => k.clave === 'gastos')!.valor, '$470.00');
  assert.match(tarjetas.find((k: { clave: string }) => k.clave === 'gastos')!.nota, /Faltan \$110\.00 de gastos y nómina sin tienda/);
  assert.match(tarjetas.find((k: { clave: string }) => k.clave === 'resultado')!.pie, /antes de los gastos generales y del costo de la mercancía/);
  assert.doesNotMatch(JSON.stringify(tarjetas), /Todas las tiendas/);
  t.db.close();
});

test('/tablero no se mueve por la tienda de los gastos: repartirlos o no da la misma suma', async () => {
  const t = montar();
  await sembrar(t);
  const luego = (await t.pedir('/api/tablero', undefined, 'GET')).cuerpo;
  assert.ok(luego.gastos);
  t.db.prepare("update gastos set tienda = ''").run();
  t.db.prepare("update nomina_movimientos set tienda = ''").run();
  assert.deepEqual((await t.pedir('/api/tablero', undefined, 'GET')).cuerpo.gastos, luego.gastos, 'repartir o no los gastos por tienda no mueve el tablero');
  t.db.close();
});

test('migración 098 sobre datos anteriores: gasto de caja con la tienda de su caja, pago y adelanto con la de la cuenta; nada más cambia', () => {
  const db = new DatabaseSync(':memory:');
  const previas = readdirSync('.').filter((f) => /^migracion-\d+/.test(f) && f < 'migracion-098').sort();
  for (const f of ['schema.sql', ...previas]) db.exec(readFileSync(f, 'utf8'));
  db.exec(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    ('salk@x.mx', 'A', 'cajero', 1, 'salk', '', ''), ('sin@x.mx', 'B', 'cajero', 1, '', '', ''), ('rom@x.mx', 'C', 'capturista', 1, 'romero', '', '')`);
  db.exec(`insert into empleados (id, nombre, periodo, pago_dia, correo, creado_en) values
    ('e-salk', 'A', 'diario', 100, 'salk@x.mx', ''), ('e-sin', 'B', 'diario', 100, 'sin@x.mx', ''), ('e-rom', 'C', 'diario', 100, 'rom@x.mx', ''),
    ('e-nada', 'D', 'diario', 100, '', ''), ('e-fantasma', 'E', 'diario', 100, 'nadie@x.mx', '')`);
  const mov = db.prepare("insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, creado_por, creado_en) values (?, ?, '2026-05-10', ?, ?, 'x', '')");
  mov.run('m1', 'e-salk', 'pago', -500); mov.run('m2', 'e-salk', 'adelanto', 200); mov.run('m3', 'e-sin', 'pago', -300); mov.run('m4', 'e-rom', 'adelanto', 100);
  mov.run('m5', 'e-nada', 'pago', -400); mov.run('m6', 'e-fantasma', 'pago', -50); mov.run('m7', 'e-salk', 'devengo', 100); mov.run('m8', 'e-salk', 'bono', 60);
  const ret = db.prepare("insert into retiros (id, tipo, caja, cajero, importe, motivo, corte_id, creado_en, categoria) values (?, 'gasto', ?, 'c@x.mx', 10, 'm', null, '2026-05-10T18:00:00Z', 'luz')");
  ret.run('r1', 'Salk 2'); ret.run('r2', 'Romero 1'); ret.run('r3', 'Caja 2');
  const gas = db.prepare("insert into gastos (id, fecha, categoria, importe, nota, origen, retiro_id, creado_por, creado_en) values (?, '2026-05-10', 'luz', 10, '', ?, ?, 'x', '')");
  gas.run('g1', 'caja', 'r1'); gas.run('g2', 'caja', 'r2'); gas.run('g3', 'caja', 'r3'); gas.run('g4', 'caja', 'r-borrado'); gas.run('g5', 'fuera', null);
  const antes = { gastos: db.prepare('select count(*) n, sum(importe) s from gastos').get(), nomina: db.prepare('select count(*) n, sum(importe) s from nomina_movimientos').get() };

  db.exec(readFileSync('migracion-098-gastos-por-tienda.sql', 'utf8'));

  const de = (tabla: string) => Object.fromEntries((db.prepare(`select id, tienda from ${tabla}`).all() as { id: string; tienda: string }[]).map((f) => [f.id, f.tienda]));
  assert.deepEqual(de('gastos'), { g1: 'salk', g2: 'romero', g3: 'soledad', g4: 'soledad', g5: '' });
  assert.deepEqual(de('nomina_movimientos'), { m1: 'salk', m2: 'salk', m3: 'soledad', m4: 'romero', m5: '', m6: '', m7: '', m8: '' });
  assert.deepEqual({ gastos: db.prepare('select count(*) n, sum(importe) s from gastos').get(), nomina: db.prepare('select count(*) n, sum(importe) s from nomina_movimientos').get() }, antes);
  // Lo que se guarde sin decir tienda queda sin asignar: el valor por omisión de la columna.
  db.exec("insert into gastos (id, fecha, categoria, importe, nota, origen, creado_por, creado_en) values ('g6', '2026-12-12', 'luz', 10, '', 'fuera', 'x', '')");
  assert.equal(de('gastos').g6, '');
});

test('la pantalla de gastos ofrece las tiendas del servidor, llena la de la caja y oculta de verdad lo que debe ocultar', () => {
  const html = readFileSync('public/gastos.html', 'utf8');
  const claves = [...html.matchAll(/\['(\w+)', '[^']+'\]/g)].map((m) => m[1]).filter((c) => c === 'negocio' || c in TIENDAS);
  assert.deepEqual(claves, [...Object.keys(TIENDAS), 'negocio']);
  for (const [clave, { nombre }] of Object.entries(TIENDAS)) assert.ok(html.includes(`['${clave}', '${nombre}']`), nombre);
  assert.match(html, /<label>¿De qué tienda es\?<select id="tienda" required>/);
  assert.match(html, /<option data-tienda="soledad">Caja 1<\/option>/);
  assert.match(html, /<optgroup label="\$\{escapar\(t\.nombre\)\}">/, '#1161: las cajas de las tres tiendas salen de /api/yo');
  // #918: un label con display:grid ignora `hidden`; la regla tiene que valer para todas las etiquetas ocultables.
  assert.match(html, /label\[hidden\]\s*\{\s*display:none;/);
  assert.match(html, /\/tienda`, \{ method:'PUT'/);
  assert.doesNotMatch(html, /dueño/i);
});
