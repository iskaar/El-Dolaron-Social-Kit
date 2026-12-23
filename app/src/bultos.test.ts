// node --test src/bultos.test.ts
// Sucursales 2/3 (#793, #795): existencias por sucursal y bultos (R3 y R4).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { leerFolio, nuevoFolio, PATRON_FOLIO } from './bultos.ts';

const PC_SALK = 'pcsalk@prueba.mx';
const PC_ROMERO = 'pcromero@prueba.mx';
const PC_SOLEDAD = 'pcsoledad@prueba.mx';
const CAPTURISTA = 'cap@prueba.mx';
const ANA = 'ana@prueba.mx';
const PIN = '482913';
const PIEZA2 = 'b2222222-2222-4222-8222-222222222222';

function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    (?, 'PC Salk', 'computadora', 1, 'salk', '', ''), (?, 'PC Romero', 'computadora', 1, 'romero', '', ''),
    (?, 'PC Soledad', 'computadora', 1, 'soledad', '', ''), (?, 'Cap', 'capturista', 1, '', '', ''), (?, 'Ana', 'cajero', 1, '', '', '')`)
    .run(PC_SALK, PC_ROMERO, PC_SOLEDAD, CAPTURISTA, ANA);
  t.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000002', 'Lámpara', 15000, 3, 'S40', '', '')`).run(PIEZA2);
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const sesiones = new Map<string, string>();
  let conPin = false;
  const terminal = async (pc: string, cajero = ANA) => {   // la computadora de caja de una tienda con el PIN del cajero
    if (!conPin) { como(DUENO); await t.pedir('/api/cuentas/pin', { correo: ANA, pin: PIN }, 'PUT'); conPin = true; }   // poner el PIN cierra sus sesiones: una sola vez
    como(pc);
    // #850: la cajera solo vale en la tienda de su cuenta; estas pruebas la mueven de terminal, asi que su cuenta sigue a la computadora en turno.
    t.db.prepare('update usuarios set tienda = (select tienda from usuarios where correo = ?) where correo = ?').run(pc, cajero);
    const token = sesiones.get(pc) ?? (await t.pedir('/api/cajeros/entrar', { correo: cajero, pin: PIN })).cuerpo.token as string;
    sesiones.set(pc, token);
    return (ruta: string, cuerpo?: unknown, metodo = 'POST') => { como(pc); t.db.prepare('update usuarios set tienda = (select tienda from usuarios where correo = ?) where correo = ?').run(pc, cajero); return t.pedir(ruta, cuerpo, metodo, { 'x-cajero': token }); };
  };
  const yo = (correo: string) => (ruta: string, cuerpo?: unknown, metodo = 'POST') => { como(correo); return t.pedir(ruta, cuerpo, metodo); };
  const nuevoBulto = async (quien: ReturnType<typeof yo>, destino = 'salk', origen?: string) => {
    const r = await quien('/api/bultos', { id: crypto.randomUUID(), destino, ...(origen ? { origen } : {}) });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return r.cuerpo.folio as string;
  };
  const escanear = (quien: ReturnType<typeof yo>, folio: string, codigo: string, id = crypto.randomUUID(), extra = {}) =>
    quien(`/api/bultos/${folio}/piezas`, { id, codigo, ...extra });
  const stock = (id = PRODUCTO) => (t.db.prepare('select stock from productos where id = ?').get(id) as { stock: number }).stock;
  const enSucursal = (tiendaClave: string, id = PRODUCTO) =>
    (t.db.prepare('select unidades from existencia_tienda where producto_id = ? and tienda = ?').get(id, tiendaClave) as { unidades: number } | undefined)?.unidades ?? 0;
  const enCamino = (id = PRODUCTO) => (t.db.prepare(`select coalesce(sum(l.cantidad), 0) as n from bulto_lineas l join bultos b on b.id = l.bulto_id
    where l.producto_id = ? and l.quitada_en is null and b.estado in ('abierto', 'cerrado')`).get(id) as { n: number }).n;
  /** Soledad + sucursales + en camino: lo que el negocio tiene de una pieza (cambia solo con ventas, ajustes y capturas, nunca con un bulto). */
  const total = (id = PRODUCTO) => stock(id) + enSucursal('salk', id) + enSucursal('romero', id) + enCamino(id);
  /** Recibir un bulto completo sin escanear: desde #1081 solo lo hace gerencia (la caja escanea pieza por pieza). */
  const recibirCompleto = (folio: string) => yo(DUENO)('/api/bultos/recibir', { folio });
  return { ...t, como, terminal, yo, nuevoBulto, escanear, stock, enSucursal, enCamino, total, recibirCompleto };
}

const conteos = (db: DatabaseSync) => Object.fromEntries((db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all() as { name: string }[])
  .map(({ name }) => [name, (db.prepare(`select count(*) as n from "${name}"`).get() as { n: number }).n]));

test('folio: BU- y cinco caracteres sin 0, O, 1 ni I; se lee con o sin guion y en minúsculas; no se confunde con un código de pieza', () => {
  for (let i = 0; i < 200; i += 1) assert.match(nuevoFolio(), PATRON_FOLIO);
  assert.equal(leerFolio(' bu-k7q2m '), 'BU-K7Q2M');
  assert.equal(leerFolio('BUK7Q2M'), 'BU-K7Q2M');
  for (const malo of ['ED-000123', '123', 'P-17', 'DC-ABCDE', 'BU-K7Q20', 'BU-K7Q', '']) assert.equal(leerFolio(malo), null, malo);
});

test('armar: la misma pieza con el mismo UUID no se mete dos veces; cada escaneo baja Soledad y la suma se conserva', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap);
  const antes = m.total();
  const id = crypto.randomUUID();
  const primero = await m.escanear(cap, folio, 'ED-000001', id);
  assert.equal(primero.status, 201, JSON.stringify(primero.cuerpo));
  const otra = await m.escanear(cap, folio, 'ED-000001', id);
  assert.equal(otra.status, 200);
  assert.equal(otra.cuerpo.repetido, true);
  assert.equal(m.stock(), 49);
  assert.equal(m.enCamino(), 1);
  assert.equal((m.db.prepare('select count(*) as n from bulto_lineas').get() as { n: number }).n, 1);
  assert.equal((await m.escanear(cap, folio, '1')).status, 201, 'solo dígitos: el código completo se arma como en la caja');
  assert.equal(m.stock(), 48);
  assert.equal(m.total(), antes);
});

test('armar: meter más unidades de las que hay en el origen falla sin renglón; bandas, botes y mercancía de FEP no se escanean', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap);
  for (let i = 0; i < 3; i += 1) assert.equal((await m.escanear(cap, folio, 'ED-000002')).status, 201);
  const sinExistencia = await m.escanear(cap, folio, 'ED-000002');
  assert.equal(sinExistencia.status, 409);
  assert.match(sinExistencia.cuerpo.error, /No hay existencia de Lámpara/);
  assert.equal(m.stock(PIEZA2), 0);
  assert.equal((m.db.prepare('select count(*) as n from bulto_lineas where producto_id = ?').get(PIEZA2) as { n: number }).n, 3, 'sin renglón de la cuarta');
  const demas = await m.escanear(cap, folio, 'ED-000001', crypto.randomUUID(), { cantidad: 100 });
  assert.equal(demas.status, 400, 'tope por escaneo');
  m.db.prepare("update productos set sin_inventario = 1 where id = ?").run(PRODUCTO);
  assert.equal((await m.escanear(cap, folio, 'ED-000001')).status, 409);
  m.db.prepare("update productos set sin_inventario = 0, propietario = 'fep' where id = ?").run(PRODUCTO);
  assert.equal((await m.escanear(cap, folio, 'ED-000001')).status, 409);
  assert.equal((await m.escanear(cap, folio, 'ED-999999')).status, 404);
  assert.equal((await m.escanear(cap, folio, folio)).status, 400, 'el folio de un bulto no es una pieza');
});

test('armar: el trigger rechaza una línea en bulto cerrado o de pieza sin existencia contable, aunque se escriba directo', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap);
  await m.escanear(cap, folio, 'ED-000001');
  assert.equal((await cap(`/api/bultos/${folio}/cerrar`, {})).status, 200);
  const insertar = () => m.db.prepare(`insert into bulto_lineas (id, bulto_id, producto_id, cantidad, creado_por, creado_en)
    select ?, id, ?, 1, 'x', '' from bultos where folio = ?`).run(crypto.randomUUID(), PRODUCTO, folio);
  assert.throws(insertar, /bulto no abierto/);
  assert.equal((await m.escanear(cap, folio, 'ED-000001')).status, 409);
  assert.equal(m.stock(), 49);
});

test('quitar una pieza la regresa al origen una sola vez', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap);
  await m.escanear(cap, folio, 'ED-000001');
  const linea = (m.db.prepare('select id from bulto_lineas').get() as { id: string }).id;
  assert.equal(m.stock(), 49);
  assert.equal((await cap(`/api/bultos/${folio}/quitar`, { linea })).status, 200);
  assert.equal(m.stock(), 50);
  const otra = await cap(`/api/bultos/${folio}/quitar`, { linea });
  assert.equal(otra.status, 200);
  assert.equal(otra.cuerpo.repetido, true);
  assert.equal(m.stock(), 50, 'el reintento no suma otra vez');
  assert.equal(m.total(), 50);
  assert.equal((await cap(`/api/bultos/${folio}/cerrar`, {})).status, 409, 'un bulto sin piezas no se cierra');
});

test('cancelar un bulto abierto devuelve todo al origen, una sola vez; uno cerrado ya no se cancela', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap);
  for (const [codigo, veces] of [['ED-000001', 2], ['ED-000002', 3]] as const) for (let i = 0; i < veces; i += 1) await m.escanear(cap, folio, codigo);
  const quitada = (m.db.prepare('select id from bulto_lineas where producto_id = ? limit 1').get(PRODUCTO) as { id: string }).id;
  await cap(`/api/bultos/${folio}/quitar`, { linea: quitada });
  assert.deepEqual([m.stock(), m.stock(PIEZA2)], [49, 0]);
  const r = await cap(`/api/bultos/${folio}/cancelar`, {});
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual([m.stock(), m.stock(PIEZA2)], [50, 3]);
  const otra = await cap(`/api/bultos/${folio}/cancelar`, {});
  assert.equal(otra.status, 200);
  assert.equal(otra.cuerpo.ya_estaba, true);
  assert.deepEqual([m.stock(), m.stock(PIEZA2)], [50, 3], 'cancelar dos veces devuelve una');
  assert.equal((await m.escanear(cap, folio, 'ED-000001')).status, 409);
  const cerrado = await m.nuevoBulto(cap);
  await m.escanear(cap, cerrado, 'ED-000001');
  await cap(`/api/bultos/${cerrado}/cerrar`, {});
  assert.equal((await cap(`/api/bultos/${cerrado}/cancelar`, {})).status, 409);
  assert.equal(m.stock(), 49);
});

test('recibir completo (#1081): la caja no puede; gerencia sí, en un solo paso y dos veces suma una; tienda equivocada rechaza y dice a dónde va', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap, 'salk');
  await m.escanear(cap, folio, 'ED-000001'); await m.escanear(cap, folio, 'ED-000001'); await m.escanear(cap, folio, 'ED-000002');
  const salk = await m.terminal(PC_SALK), romero = await m.terminal(PC_ROMERO);
  const total = [m.total(), m.total(PIEZA2)];
  assert.equal((await salk('/api/bultos/recibir', { folio })).status, 409, 'abierto: aún no sale de Soledad');
  assert.equal((await cap(`/api/bultos/${folio}/cerrar`, {})).status, 200);
  assert.deepEqual([m.total(), m.total(PIEZA2)], total);
  const equivocada = await romero('/api/bultos/recibir', { folio });
  assert.equal(equivocada.status, 409);
  assert.match(equivocada.cuerpo.error, /va a Avenida Salk/);
  assert.equal(m.enSucursal('romero') + m.enSucursal('salk'), 0);
  const entrantes = await salk('/api/bultos/entrantes', undefined, 'GET');
  assert.deepEqual(entrantes.cuerpo.map((b: { folio: string }) => b.folio), [folio]);
  assert.deepEqual((await romero('/api/bultos/entrantes', undefined, 'GET')).cuerpo, []);
  const antes = conteos(m.db);
  const caja = await salk('/api/bultos/recibir', { folio });
  assert.equal(caja.status, 403);
  assert.equal(caja.cuerpo.error, 'Solo gerencia recibe un bulto completo sin escanear: escanea sus piezas. Si no puedes, avisa a gerencia.');
  assert.deepEqual([conteos(m.db), m.enSucursal('salk'), m.enSucursal('salk', PIEZA2)], [antes, 0, 0], 'la caja no movió nada');
  const recibido = await m.yo(DUENO)('/api/bultos/recibir', { folio: folio.toLowerCase().replace('-', '') });
  assert.equal(recibido.status, 200, JSON.stringify(recibido.cuerpo));
  assert.equal(recibido.cuerpo.estado, 'recibido');
  assert.equal(recibido.cuerpo.piezas, 3);
  assert.deepEqual([m.enSucursal('salk'), m.enSucursal('salk', PIEZA2)], [2, 1]);
  assert.deepEqual([m.total(), m.total(PIEZA2)], total, 'la suma se conserva');
  const otra = await m.recibirCompleto(folio);
  assert.equal(otra.status, 200);
  assert.equal(otra.cuerpo.ya_estaba, true);
  assert.deepEqual([m.enSucursal('salk'), m.enSucursal('salk', PIEZA2)], [2, 1], 'recibir dos veces suma una');
  assert.equal((await salk('/api/bultos/recibir', { folio })).cuerpo.ya_estaba, true, 'ya recibido: la caja ve lo mismo y no suma');
  assert.equal((await romero('/api/bultos/recibir', { folio })).status, 409, 'ya recibido, la tienda equivocada sigue rechazada');
  assert.equal((await salk('/api/bultos/recibir', { folio: 'ED-000001' })).status, 400);
  assert.equal((await salk('/api/bultos/recibir', { folio: 'BU-ZZZZZ' })).status, 404);
});

test('recibir completo: solo gerencia, a la tienda destino del bulto; la computadora sin PIN, la caja y un capturista no', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap, 'romero');
  await m.escanear(cap, folio, 'ED-000001');
  await cap(`/api/bultos/${folio}/cerrar`, {});
  m.como(PC_ROMERO);
  assert.equal((await m.pedir('/api/bultos/recibir', { folio })).status, 401, 'sin PIN');
  assert.equal((await cap('/api/bultos/recibir', { folio })).status, 403);
  assert.equal((await (await m.terminal(PC_ROMERO))('/api/bultos/recibir', { folio })).status, 403, 'la caja del destino tampoco');
  assert.equal(m.enSucursal('romero'), 0);
  const dueno = await m.recibirCompleto(folio);
  assert.equal(dueno.status, 200, JSON.stringify(dueno.cuerpo));
  assert.equal(m.enSucursal('romero'), 1, 'entra al destino del bulto, no a la tienda de gerencia');
  assert.equal(m.enSucursal('salk'), 0);
});

test('regresar a Soledad: el mismo flujo con otro origen; el capturista no arma desde sucursal, gerencia sí', async () => {
  const m = montar();
  m.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 5, '')").run(PRODUCTO);
  const cap = m.yo(CAPTURISTA), dueno = m.yo(DUENO);
  assert.equal((await cap('/api/bultos', { id: crypto.randomUUID(), destino: 'soledad', origen: 'salk' })).status, 403);
  const folio = await m.nuevoBulto(dueno, 'soledad', 'salk');
  const total = m.total();
  await m.escanear(dueno, folio, 'ED-000001'); await m.escanear(dueno, folio, 'ED-000001');
  assert.deepEqual([m.enSucursal('salk'), m.stock()], [3, 50]);
  for (let i = 0; i < 4; i += 1) await m.escanear(dueno, folio, 'ED-000001');
  assert.equal((await m.escanear(dueno, folio, 'ED-000001')).status, 409, 'solo había 5 en la sucursal');
  assert.equal(m.enSucursal('salk'), 0);
  assert.equal(m.total(), total);
  await dueno(`/api/bultos/${folio}/cerrar`, {});
  const r = await dueno('/api/bultos/recibir', { folio });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual([m.stock(), m.enSucursal('salk')], [55, 0]);
  assert.equal(m.total(), total);
});

test('la suma Soledad + sucursales + en camino se conserva en cada operación de bulto', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const base = m.total();
  const revisar = (que: string) => assert.equal(m.total(), base, que);
  const folio = await m.nuevoBulto(cap, 'salk');
  for (let i = 0; i < 5; i += 1) await m.escanear(cap, folio, 'ED-000001'); revisar('armar');
  await cap(`/api/bultos/${folio}/quitar`, { linea: (m.db.prepare('select id from bulto_lineas limit 1').get() as { id: string }).id }); revisar('quitar');
  await cap(`/api/bultos/${folio}/cerrar`, {}); revisar('cerrar');
  await m.recibirCompleto(folio); revisar('recibir');
  const segundo = await m.nuevoBulto(cap, 'romero');
  await m.escanear(cap, segundo, 'ED-000001'); revisar('armar otro');
  await cap(`/api/bultos/${segundo}/cancelar`, {}); revisar('cancelar');
  assert.equal(m.enSucursal('salk'), 4);
  assert.equal(m.stock(), 46);
});

test('venta en sucursal: baja la existencia de esa sucursal y no la de Soledad; la venta guarda su tienda; el reintento no vuelve a bajar', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA), salk = await m.terminal(PC_SALK);
  const folio = await m.nuevoBulto(cap, 'salk');
  for (let i = 0; i < 3; i += 1) await m.escanear(cap, folio, 'ED-000001');
  await cap(`/api/bultos/${folio}/cerrar`, {});
  await m.recibirCompleto(folio);
  const id = crypto.randomUUID();
  const venta = { id, lineas: [{ producto_id: PRODUCTO, cantidad: 2 }], forma_pago: 'efectivo', efectivo: 50000, caja: 'Salk 1' };
  assert.equal((await salk('/api/ventas', venta)).status, 201);
  assert.deepEqual([m.enSucursal('salk'), m.stock()], [1, 47]);
  assert.deepEqual({ ...(m.db.prepare('select tienda, caja from ventas where id = ?').get(id) as object) }, { tienda: 'salk', caja: 'Salk 1' });
  assert.equal((await salk('/api/ventas', venta)).status, 200);
  assert.equal(m.enSucursal('salk'), 1);
  const demas = await salk('/api/ventas', { ...venta, id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 2 }] });
  assert.equal(demas.status, 409, 'más de las que hay en la sucursal aborta el ticket');
  assert.equal(m.enSucursal('salk'), 1);
});

test('dos ventas concurrentes por la última unidad de una sucursal: gana una', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA), salk = await m.terminal(PC_SALK);
  const folio = await m.nuevoBulto(cap, 'salk');
  await m.escanear(cap, folio, 'ED-000001');
  await cap(`/api/bultos/${folio}/cerrar`, {});
  await m.recibirCompleto(folio);
  const una = () => salk('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, caja: 'Salk 2' });
  const resultados = await Promise.all([una(), una()]);
  assert.deepEqual(resultados.map((r) => r.status).sort(), [201, 409]);
  assert.equal(m.enSucursal('salk'), 0);
  assert.equal((m.db.prepare('select count(*) as n from ventas').get() as { n: number }).n, 1);
});

test('venta en sucursal de una pieza que nunca llegó aborta sin venta, sin Dolarones y sin fila a medias', async () => {
  const m = montar();
  const salk = await m.terminal(PC_SALK);
  m.como(DUENO);
  await m.pedir('/api/socios', { nombre: 'Socia', telefono: '4441234567' }, 'POST').catch(() => null);
  const antes = conteos(m.db);
  const r = await salk('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, caja: 'Salk 1' });
  assert.equal(r.status, 409);
  assert.deepEqual(conteos(m.db), antes);
  assert.equal(m.stock(), 50);
});

test('devolución y cancelación entran a la tienda donde se hacen, aunque la venta fuera de otra', async () => {
  const m = montar();
  const salk = await m.terminal(PC_SALK), soledad = await m.terminal(PC_SOLEDAD);
  const venta = async (id: string, cantidad: number) => {
    const r = await soledad('/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad }], forma_pago: 'efectivo', efectivo: 100000, caja: 'Caja 1' });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  };
  const a = crypto.randomUUID(), b = crypto.randomUUID();
  await venta(a, 3); await venta(b, 2);
  assert.equal(m.stock(), 45);
  // Una pieza suelta devuelta en Salk entra a Salk. Devolver dinero la aprueba el dueño con su PIN (#837).
  const linea = (m.db.prepare('select id from venta_lineas where venta_id = ?').get(a) as { id: number }).id;
  m.como(DUENO);
  await m.pedir('/api/cuentas/pin', { correo: DUENO, pin: '111222' }, 'PUT');
  const pieza = await salk(`/api/ventas/${a}/lineas/${linea}/cancelar`, { id: crypto.randomUUID(), cantidad: 1, motivo: 'no le quedó', caja: 'Salk 1', aprobador: DUENO, pin: '111222' });
  assert.equal(pieza.status, 201, JSON.stringify(pieza.cuerpo));
  assert.deepEqual([m.enSucursal('salk'), m.stock()], [1, 45]);
  assert.equal((m.db.prepare('select tienda, caja from devoluciones').get() as { tienda: string }).tienda, 'salk');
  // Un ticket cancelado completo en Romero entra a Romero.
  const romero = await m.terminal(PC_ROMERO);
  const completa = await romero(`/api/ventas/${b}/cancelar`, { motivo: 'error', caja: 'Romero 1' });
  assert.equal(completa.status, 200, JSON.stringify(completa.cuerpo));
  assert.deepEqual([m.enSucursal('romero'), m.stock()], [2, 45]);
  assert.equal((m.db.prepare('select cancelada_tienda as t, cancelada_caja as c from ventas where id = ?').get(b) as { t: string }).t, 'romero');
  // Sin caja una terminal de sucursal no cancela: de la caja sale la tienda si el dueño aprueba a distancia.
  assert.equal((await salk(`/api/ventas/${a}/cancelar`, { motivo: 'x' })).status, 400);
  // En Soledad, lo de siempre.
  const c = crypto.randomUUID(); await venta(c, 1);
  assert.equal((await soledad(`/api/ventas/${c}/cancelar`, { motivo: 'error', caja: 'Caja 1' })).status, 200);
  assert.equal(m.stock(), 45);
});

test('el catálogo de la caja trae la existencia de su tienda, también en el incremental', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA), salk = await m.terminal(PC_SALK), soledad = await m.terminal(PC_SOLEDAD);
  const existencia = async (quien: typeof salk, id = PRODUCTO) => ((await quien('/api/catalogo', undefined, 'GET')).cuerpo as { id: string; stock: number }[]).find((p) => p.id === id)?.stock;
  assert.equal(await existencia(salk), 0, 'la pieza nunca llegó a Salk');
  assert.equal(await existencia(soledad), 50);
  const desde = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 5));
  const folio = await m.nuevoBulto(cap, 'salk');
  await m.escanear(cap, folio, 'ED-000001'); await m.escanear(cap, folio, 'ED-000001');
  await cap(`/api/bultos/${folio}/cerrar`, {});
  await m.recibirCompleto(folio);
  assert.equal(await existencia(salk), 2);
  const incremental = await salk(`/api/catalogo?desde=${encodeURIComponent(desde)}`, undefined, 'GET');
  assert.equal((incremental.cuerpo.piezas as { id: string; stock: number }[]).find((p) => p.id === PRODUCTO)?.stock, 2, 'recibir mueve existencia_tienda, no productos');
  assert.equal(await existencia(soledad), 48);
});

test('#884 /api/existencia: en qué tienda sí hay la pieza (sin la propia, sin cuántas), el bulto y el apartado; 400, 404 y rol sin caja', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA), salk = await m.terminal(PC_SALK), soledad = await m.terminal(PC_SOLEDAD), romero = await m.terminal(PC_ROMERO);
  const donde = async (quien: typeof salk, codigo = 'ED-000001') => {
    const r = await quien(`/api/existencia?codigo=${codigo}`, undefined, 'GET');
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    return r.cuerpo;
  };
  // Solo en Soledad: Salk la ve ahí; Soledad (la propia) no se nombra a sí misma.
  assert.deepEqual(await donde(salk), { tiendas: ['Soledad'], bulto: null, apartada: null });
  assert.deepEqual(await donde(soledad), { tiendas: [], bulto: null, apartada: null });
  // Solo en otra sucursal, y en dos tiendas a la vez: nombres en el orden de TIENDAS, sin la propia ni cuántas unidades.
  m.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'romero', 7, '')").run(PRODUCTO);
  assert.deepEqual(await donde(salk), { tiendas: ['Soledad', 'Coronel Romero'], bulto: null, apartada: null });
  assert.deepEqual(await donde(romero), { tiendas: ['Soledad'], bulto: null, apartada: null });
  m.db.prepare('update productos set stock = 0 where id = ?').run(PRODUCTO);
  assert.deepEqual(await donde(salk), { tiendas: ['Coronel Romero'], bulto: null, apartada: null });
  // Vendida en todas.
  m.db.prepare('update existencia_tienda set unidades = 0').run();
  assert.deepEqual(await donde(salk), { tiendas: [], bulto: null, apartada: null });
  // En un bulto cerrado hacia Salk: aquí (Salk) hay que recibirlo; Romero ve que va a otra tienda.
  m.db.prepare('update productos set stock = 3 where id = ?').run(PRODUCTO);
  const folio = await m.nuevoBulto(cap, 'salk');
  await m.escanear(cap, folio, 'ED-000001');
  await cap(`/api/bultos/${folio}/cerrar`, {});
  assert.deepEqual((await donde(salk)).bulto, { folio, destino: 'Avenida Salk', aqui: true });
  assert.deepEqual((await donde(romero)).bulto, { folio, destino: 'Avenida Salk', aqui: false });
  // Apartada: gana el folio del apartado vigente; una cancelada no cuenta.
  m.db.exec(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en)
      values ('pa', 17, 'X', '4441234567', 'tienda', 'portal', 'apartado', 'z', 0, 0, 'transferencia', 'z', '', ''),
             ('pc', 18, 'X', '4441234567', 'tienda', 'portal', 'cancelado', 'z', 0, 0, 'transferencia', 'z', '', '')`);
  m.db.prepare("insert into pedido_lineas (pedido_id, producto_id, cantidad, precio) values ('pc', ?, 1, 100)").run(PRODUCTO);
  assert.equal((await donde(salk)).apartada, null);
  m.db.prepare("insert into pedido_lineas (pedido_id, producto_id, cantidad, precio) values ('pa', ?, 1, 100)").run(PRODUCTO);
  assert.equal((await donde(salk)).apartada, 'P-17');
  // Pieza sin inventario (banda): todo vacío. Sin código: 400. Código que no existe: 404. Un rol sin caja no entra.
  m.db.prepare("insert into productos (id, codigo, nombre, precio, stock, sin_inventario, semana_ingreso, creado_en, actualizado_en) values ('b3333333-3333-4333-8333-333333333333', 'ZZ50', 'Banda de prueba', 5000, 0, 1, 'S40', '', '')").run();
  assert.deepEqual(await donde(salk, 'ZZ50'), { tiendas: [], bulto: null, apartada: null });
  assert.equal((await salk('/api/existencia', undefined, 'GET')).status, 400);
  assert.equal((await salk('/api/existencia?codigo=ED-999999', undefined, 'GET')).status, 404);
  assert.equal((await cap('/api/existencia?codigo=ED-000001', undefined, 'GET')).status, 403);
});

test('#993 /api/existencia: el apartado de un genérico SK/CR no se ofrece (es de otra pieza con la misma etiqueta); el de una pieza única sí', async () => {
  const m = montar();
  const salk = await m.terminal(PC_SALK);
  m.db.exec(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en)
    values ('pa', 17, 'X', '4441234567', 'tienda', 'portal', 'apartado', 'z', 0, 0, 'transferencia', 'z', '', '')`);
  m.db.prepare("insert into pedido_lineas (pedido_id, producto_id, cantidad, precio) values ('pa', ?, 1, 100)").run(PRODUCTO);
  assert.equal((await salk('/api/existencia?codigo=ED-000001', undefined, 'GET')).cuerpo.apartada, 'P-17');
  for (const codigo of ['SK80', 'CR80']) {
    m.db.prepare('update productos set codigo = ? where id = ?').run(codigo, PRODUCTO);
    const r = await salk(`/api/existencia?codigo=${codigo}`, undefined, 'GET');
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    assert.equal(r.cuerpo.apartada, null, codigo);
  }
});

test('una cuenta de sucursal no captura ni ajusta Soledad; sus pedidos y ventas con pedido llegan a la validación (#800: ya no son solo de Soledad)', async () => {
  const m = montar();
  const salk = await m.terminal(PC_SALK);
  assert.equal((await salk('/api/pedidos', {})).status, 400);
  assert.equal((await salk('/api/ventas', { id: crypto.randomUUID(), pedido_id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, caja: 'Salk 1' })).status, 409);
  m.db.prepare("insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values ('capsalk@prueba.mx', 'Cap', 'capturista', 1, 'salk', '', '')").run();
  const cap = m.yo('capsalk@prueba.mx');
  assert.equal((await cap(`/api/piezas/${PRODUCTO}/existencia`, { id: crypto.randomUUID(), delta: 1, motivo: 'entrada' })).status, 403);
  assert.equal((await cap('/api/borradores/manual', {})).status, 403);
  assert.equal(m.stock(), 50);
});

test('una revendedora de cualquier tienda llega a la validación al apartar (#800); ropa-ia y piezas siguen sin escribir Soledad desde sucursal', async () => {
  const m = montar();
  const cuenta = (correo: string, roles: string) => m.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'X', ?, 1, 'salk', '', '')`).run(correo, roles);
  cuenta('rev@prueba.mx', 'revendedora'); cuenta('duenosalk@prueba.mx', 'dueno'); cuenta('capsalk@prueba.mx', 'capturista');
  const antes = conteos(m.db);
  const rev = m.yo('rev@prueba.mx'), duenoSalk = m.yo('duenosalk@prueba.mx'), cap = m.yo('capsalk@prueba.mx');
  const apartar = await rev('/api/vender/apartar', { id: crypto.randomUUID(), producto_id: PRODUCTO, cliente: 'Ana', telefono: '4441234567' });
  assert.equal(apartar.status, 400, JSON.stringify(apartar.cuerpo));   // sin `lineas`: la validación, no un rechazo por tienda
  assert.doesNotMatch(apartar.cuerpo.error, /solo de Soledad/);
  assert.equal((await cap('/api/ropa-ia/x', {})).status, 403);
  assert.equal((await duenoSalk(`/api/piezas/${PRODUCTO}/existencia`, { id: crypto.randomUUID(), delta: -1, motivo: 'merma' })).status, 403);
  assert.deepEqual(conteos(m.db), antes);
  assert.equal(m.stock(), 50);
});

test('fusión, juntar y descarte se bloquean si la pieza tiene unidades en una sucursal o en camino', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap, 'salk');
  await m.escanear(cap, folio, 'ED-000001');
  const descartar = () => m.yo(DUENO)(`/api/borradores/${PRODUCTO}`, {}, 'DELETE');
  const enCamino = await descartar();
  assert.equal(enCamino.status, 409, JSON.stringify(enCamino.cuerpo));
  assert.match(enCamino.cuerpo.error, /sucursal o en camino/);
  assert.notEqual(m.stock(), 0);
  const otra = 'c3333333-3333-4333-8333-333333333333';
  m.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en) values (?, 'ED-000003', 'Lámpara 2', 15000, 1, 'S40', '', '')`).run(otra);
  const juntar = await m.yo(DUENO)(`/api/piezas/${PRODUCTO}/juntar`, { id: crypto.randomUUID(), destino_id: otra });
  assert.equal(juntar.status, 409);
  assert.match(juntar.cuerpo.error, /sucursal o en camino/);
  // En una sucursal, recibido, sigue bloqueado; con la existencia en cero deja de estarlo.
  await cap(`/api/bultos/${folio}/cerrar`, {});
  await m.recibirCompleto(folio);
  assert.equal((await descartar()).status, 409);
  const borrador = 'd4444444-4444-4444-8444-444444444444';
  m.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en) values (?, 'ED-000004', 'Repetida', 15000, 1, 'S40', '', '')`).run(borrador);
  m.db.prepare("update productos set codigo = null where id = ?").run(otra);
  m.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'romero', 1, '')").run(borrador);
  const fusion = await m.yo(DUENO)(`/api/borradores/${borrador}/fusionar`, { destino_id: otra });
  assert.equal(fusion.status, 409);
  assert.match(fusion.cuerpo.error, /sucursal o en camino/);
});

test('ajuste de faltante o sobrante en sucursal: sobre su propia existencia, con renglón en conteo_ajustes con tienda, idempotente y solo de gerencia', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA), dueno = m.yo(DUENO);
  const folio = await m.nuevoBulto(cap, 'romero');
  for (let i = 0; i < 4; i += 1) await m.escanear(cap, folio, 'ED-000001');
  await cap(`/api/bultos/${folio}/cerrar`, {});
  await m.recibirCompleto(folio);
  const ajustar = (cuerpo: Record<string, unknown>, quien = dueno) => quien(`/api/piezas/${PRODUCTO}/existencia`, { id: crypto.randomUUID(), tienda: 'romero', ...cuerpo });
  const id = crypto.randomUUID();
  const faltante = await ajustar({ id, fijar_a: 3, esperado: 4, motivo: 'merma' });
  assert.equal(faltante.status, 200, JSON.stringify(faltante.cuerpo));
  assert.deepEqual([m.enSucursal('romero'), m.stock()], [3, 46], 'Soledad no se toca');
  assert.deepEqual({ ...(m.db.prepare('select tienda, antes, despues, motivo from conteo_ajustes where id = ?').get(id) as object) }, { tienda: 'romero', antes: 4, despues: 3, motivo: 'merma' });
  assert.equal((await ajustar({ id, fijar_a: 3, esperado: 4, motivo: 'merma' })).status, 200);
  assert.equal(m.enSucursal('romero'), 3, 'el mismo folio no descuenta dos veces');
  assert.equal((await ajustar({ fijar_a: 2, esperado: 4, motivo: 'merma' })).status, 409, 'esperado vencido');
  assert.equal((await ajustar({ delta: 2, motivo: 'correccion' })).status, 200, 'sobrante');
  assert.equal(m.enSucursal('romero'), 5);
  assert.equal((await ajustar({ delta: -9, motivo: 'robo' })).status, 409, 'no baja de cero');
  assert.equal((await ajustar({ delta: 1, motivo: 'entrada' })).status, 400);
  assert.equal((await ajustar({ delta: 1, motivo: 'correccion' }, cap)).status, 403);
  assert.equal((await ajustar({ delta: 1, motivo: 'correccion', tienda: 'otra' })).status, 400);
  // Una pieza que nunca llegó a esa sucursal: sobrante crea la existencia con rastro.
  const sobrante = await dueno(`/api/piezas/${PIEZA2}/existencia`, { id: crypto.randomUUID(), tienda: 'salk', delta: 1, motivo: 'correccion' });
  assert.equal(sobrante.status, 200, JSON.stringify(sobrante.cuerpo));
  assert.equal(m.enSucursal('salk', PIEZA2), 1);
});

test('la ficha de la pieza trae lo que hay en sucursales y los movimientos por bulto; el historial de Soledad no mezcla a las sucursales', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap, 'salk');
  await m.escanear(cap, folio, 'ED-000001'); await m.escanear(cap, folio, 'ED-000001');
  await cap(`/api/bultos/${folio}/cerrar`, {});
  await m.recibirCompleto(folio);
  const ficha = (await m.yo(DUENO)(`/api/piezas/${PRODUCTO}`, undefined, 'GET')).cuerpo;
  assert.deepEqual(ficha.en_sucursales, [{ tienda: 'salk', unidades: 2 }]);
  assert.deepEqual(ficha.movimientos_bulto.map((x: { tipo: string; cantidad: number; tienda: string }) => [x.tipo, x.cantidad, x.tienda]).sort(),
    [['bulto_entrada', 1, 'salk'], ['bulto_entrada', 1, 'salk'], ['bulto_salida', -1, 'soledad'], ['bulto_salida', -1, 'soledad']].sort());
  const soledad = m.db.prepare(`select coalesce(sum(cantidad), 0) as n from movimientos_existencia where producto_id = ? and tienda = 'soledad'`).get(PRODUCTO) as { n: number };
  assert.equal(soledad.n, -2, 'la vista de Soledad solo ve las salidas del bulto');
});

test('la pantalla de bultos: abre para dueño, capturista y caja; la API de armar no es de la caja y la de recibir sí', async () => {
  const m = montar();
  m.como(PC_SALK);
  assert.notEqual((await m.enviar('/bultos', undefined, 'GET')).status, 403);
  m.como(ANA);
  assert.equal((await m.pedir('/api/bultos', { id: crypto.randomUUID(), destino: 'salk' })).status, 403, 'armar no es del cajero');
  assert.equal((await m.pedir('/api/bultos', undefined, 'GET')).status, 403);
});

/** Un bulto de Soledad a Romero con `n` piezas ED-000001, cerrado y recibido; `diferencia` es la llamada de gerencia (#978). */
async function recibido(n = 2) {
  const m = montar();
  const cap = m.yo(CAPTURISTA), dueno = m.yo(DUENO);
  const folio = await m.nuevoBulto(cap, 'romero');
  for (let i = 0; i < n; i += 1) await m.escanear(cap, folio, 'ED-000001');
  await cap(`/api/bultos/${folio}/cerrar`, {});
  await m.recibirCompleto(folio);
  const diferencia = (tipo: string, codigo: string, id = crypto.randomUUID(), quien = dueno) => quien(`/api/bultos/${folio}/diferencia`, { id, tipo, codigo });
  return { ...m, cap, dueno, folio, diferencia };
}

test('sobrante (#978): pasa del origen a la sucursal sin duplicar, queda ligado al bulto y el reintento no mueve dos veces', async () => {
  const m = await recibido();
  const antes = m.total(PIEZA2), id = crypto.randomUUID();
  const r = await m.diferencia('sobro', '2', id);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([m.stock(PIEZA2), m.enSucursal('romero', PIEZA2), m.enCamino(PIEZA2), m.total(PIEZA2)], [2, 1, 0, antes]);
  assert.deepEqual(r.cuerpo.diferencias.map((d: { tipo: string; codigo: string }) => [d.tipo, d.codigo]), [['sobro', 'ED-000002']]);
  const otra = await m.diferencia('sobro', 'ED-000002', id);
  assert.equal(otra.status, 200);
  assert.equal(otra.cuerpo.repetido, true);
  assert.equal(m.enSucursal('romero', PIEZA2), 1);
  assert.equal((await m.diferencia('sobro', 'ED-000001', id)).status, 409, 'el mismo UUID no sirve para otra pieza');
  // Una más de un producto que sí venía en el bulto también baja Soledad.
  assert.equal((await m.diferencia('sobro', 'ED-000001')).status, 201);
  assert.deepEqual([m.stock(), m.enSucursal('romero')], [47, 3]);
  // El movimiento no sale como un bulto más en las listas y el historial de la pieza lo cuenta en las dos tiendas.
  assert.deepEqual((await m.dueno('/api/bultos?estado=recibido', undefined, 'GET')).cuerpo.map((b: { folio: string }) => b.folio), [m.folio]);
  const ficha = (await m.dueno(`/api/piezas/${PIEZA2}`, undefined, 'GET')).cuerpo;
  assert.deepEqual(ficha.movimientos_bulto.map((x: { tipo: string; tienda: string }) => [x.tipo, x.tienda]).sort(), [['bulto_entrada', 'romero'], ['bulto_salida', 'soledad']]);
  // Deshacer es el movimiento contrario.
  assert.equal((await m.diferencia('falto', 'ED-000002')).status, 201);
  assert.deepEqual([m.stock(PIEZA2), m.enSucursal('romero', PIEZA2)], [3, 0]);
});

test('faltante (#978): lo que se quedó en Soledad regresa; sin existencia en la sucursal no hay movimiento', async () => {
  const m = await recibido(1);
  assert.equal((await m.diferencia('falto', 'ED-000001')).status, 201);
  assert.deepEqual([m.stock(), m.enSucursal('romero')], [50, 0]);
  const antes = conteos(m.db);
  const r = await m.diferencia('falto', 'ED-000001');
  assert.equal(r.status, 409);
  assert.match(r.cuerpo.error, /ya no tiene existencia en Coronel Romero/);
  assert.equal(r.cuerpo.agregable, undefined);
  assert.deepEqual(conteos(m.db), antes);
  assert.deepEqual([m.stock(), m.enSucursal('romero')], [50, 0]);
});

test('sobrante con el origen en 0 (#978): no entra solo; se ofrece agregarlo salvo que esté apartado o en otro bulto', async () => {
  const m = await recibido();
  m.db.prepare('update productos set stock = 0 where id = ?').run(PIEZA2);
  const antes = conteos(m.db);
  const r = await m.diferencia('sobro', 'ED-000002');
  assert.equal(r.status, 409);
  assert.deepEqual(r.cuerpo.agregable, { producto_id: PIEZA2, codigo: 'ED-000002', nombre: 'Lámpara', tienda: 'romero', esperado: 0 });
  assert.deepEqual(conteos(m.db), antes);
  // Lo que manda la pantalla con «Agregarla de todos modos».
  const agregada = await m.dueno(`/api/piezas/${PIEZA2}/existencia`, { id: crypto.randomUUID(), tienda: 'romero', fijar_a: 1, esperado: 0, motivo: 'correccion' });
  assert.equal(agregada.status, 200, JSON.stringify(agregada.cuerpo));
  assert.equal(m.enSucursal('romero', PIEZA2), 1);
  // En otro bulto: se nombra y no se ofrece.
  m.db.prepare('update productos set stock = 1 where id = ?').run(PIEZA2);
  const otro = await m.nuevoBulto(m.cap, 'salk');
  await m.escanear(m.cap, otro, 'ED-000002');
  const enOtro = await m.diferencia('sobro', 'ED-000002');
  assert.equal(enOtro.status, 409);
  assert.match(enOtro.cuerpo.error, new RegExp(otro));
  assert.equal(enOtro.cuerpo.agregable, undefined);
  await m.cap(`/api/bultos/${otro}/cancelar`, {});
  // Apartada: tampoco.
  m.db.prepare('update productos set stock = 0 where id = ?').run(PIEZA2);
  m.db.exec(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en)
    values ('pa', 17, 'X', '4441234567', 'tienda', 'portal', 'apartado', 'z', 0, 0, 'transferencia', 'z', '', '')`);
  m.db.prepare("insert into pedido_lineas (pedido_id, producto_id, cantidad, precio) values ('pa', ?, 1, 100)").run(PIEZA2);
  const apartada = await m.diferencia('sobro', 'ED-000002');
  assert.equal(apartada.status, 409);
  assert.match(apartada.cuerpo.error, /apartado/);
  assert.equal(apartada.cuerpo.agregable, undefined);
});

test('diferencias (#978): solo gerencia, solo en un bulto recibido y con las mismas piezas que pueden viajar', async () => {
  const m = await recibido();
  const antes = conteos(m.db);
  assert.equal((await m.diferencia('sobro', 'ED-000002', crypto.randomUUID(), m.cap)).status, 403);
  assert.equal((await m.diferencia('sobro', 'ED-000002', crypto.randomUUID(), await m.terminal(PC_ROMERO) as never)).status, 403, 'la cajera con PIN no');
  assert.equal((await m.diferencia('otra', 'ED-000002')).status, 400);
  assert.equal((await m.diferencia('sobro', 'ED-000002', 'x' as never)).status, 400);
  assert.equal((await m.diferencia('sobro', m.folio)).status, 400);
  assert.equal((await m.diferencia('sobro', 'ED-999999')).status, 404);
  m.db.prepare("update productos set propietario = 'fep' where id = ?").run(PIEZA2);
  assert.equal((await m.diferencia('sobro', 'ED-000002')).status, 409);
  m.db.prepare("update productos set propietario = 'dolaron', sin_inventario = 1 where id = ?").run(PIEZA2);
  assert.equal((await m.diferencia('sobro', 'ED-000002')).status, 409);
  const abierto = await m.nuevoBulto(m.cap, 'romero');
  assert.equal((await m.dueno(`/api/bultos/${abierto}/diferencia`, { id: crypto.randomUUID(), tipo: 'sobro', codigo: 'ED-000001' })).status, 409);
  assert.equal(conteos(m.db).bultos, antes.bultos + 1, 'solo el bulto abierto de esta prueba');
  assert.equal(conteos(m.db).bulto_lineas, antes.bulto_lineas);
  assert.deepEqual([m.stock(), m.enSucursal('romero')], [48, 2]);
});

async function enCaminoASalk(destino = 'salk') {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const folio = await m.nuevoBulto(cap, destino);
  for (const codigo of ['ED-000001', 'ED-000001', 'ED-000002']) await m.escanear(cap, folio, codigo);
  assert.equal((await cap(`/api/bultos/${folio}/cerrar`, {})).status, 200);
  const salk = await m.terminal(PC_SALK);
  const recibir = (codigo: string, id: string = crypto.randomUUID(), extra = {}) => salk('/api/bultos/recibir-pieza', { id, codigo, ...extra });
  const estado = () => (m.db.prepare('select estado from bultos where folio = ?').get(folio) as { estado: string }).estado;
  return { ...m, cap, folio, salk, recibir, estado };
}

test('#982 recibir por pieza: cada una entra sola, un reintento no suma, la última recibe el bulto y la suma se conserva', async () => {
  const m = await enCaminoASalk();
  const antes = m.total(), id = crypto.randomUUID();
  const r = await m.recibir('1', id);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.folio, r.cuerpo.recibidas, r.cuerpo.piezas, r.cuerpo.entro.codigo], [m.folio, 1, 3, 'ED-000001']);
  assert.equal((await m.recibir('ED-000001', id)).cuerpo.repetido, true);
  assert.deepEqual([m.enSucursal('salk'), m.enCamino(), m.total(), m.estado()], [1, 1, antes, 'cerrado']);
  assert.equal((await m.recibir('ED-000002', id)).status, 409, 'el mismo UUID con otra pieza');
  await m.recibir('ED-000002');
  const ultima = await m.recibir('ED-000001');
  assert.deepEqual([ultima.cuerpo.estado, ultima.cuerpo.recibidas, ultima.cuerpo.lineas.length], ['recibido', 3, 3]);
  assert.deepEqual([m.enSucursal('salk'), m.enSucursal('salk', PIEZA2), m.enCamino(), m.total()], [2, 1, 0, antes]);
  const mov = m.db.prepare("select tienda, sum(cantidad) n from movimientos_existencia where producto_id = ? and tipo like 'bulto%' group by tienda order by tienda").all(PRODUCTO);
  assert.deepEqual(mov.map((x: any) => [x.tienda, x.n]), [['salk', 2], ['soledad', -2]]);
  const lista = (await m.yo(DUENO)('/api/bultos?estado=recibido', undefined, 'GET')).cuerpo;
  assert.deepEqual(lista.map((b: any) => [b.folio, b.piezas]), [[m.folio, 3]], 'las partes no salen en la lista');
});

test('#982 una pieza de más, de otro bulto u otra tienda se rechaza sin mover nada', async () => {
  const m = await enCaminoASalk();
  await m.recibir('ED-000002');
  const antes = conteos(m.db), stock = m.stock(PIEZA2);
  const demas = await m.recibir('ED-000002');
  assert.equal(demas.status, 409);
  assert.equal(demas.cuerpo.sobra.codigo, 'ED-000002');
  assert.equal((await m.recibir('ED-000002', crypto.randomUUID(), { avisar: true })).cuerpo.avisado, true);
  assert.equal((await m.recibir('ED-000001', crypto.randomUUID(), { avisar: true })).status, 409, 'avisar nunca recibe');
  assert.equal((await m.recibir('234')).status, 404);
  assert.equal((await m.recibir('ED-000001', 'no-uuid')).status, 400);
  const sigue = conteos(m.db);
  const romero = await m.terminal(PC_ROMERO);
  assert.equal((await romero('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo: 'ED-000001' })).status, 409);
  assert.deepEqual([sigue, m.stock(PIEZA2), m.enSucursal('salk', PIEZA2), m.enSucursal('salk'), m.enSucursal('romero')], [antes, stock, 1, 0, 0]);
});

test('#982 #1081 bulto empezado: por folio solo lo completa gerencia (la caja recibe 403) y solo suma lo que faltaba', async () => {
  const m = await enCaminoASalk();
  const antes = m.total();
  await m.recibir('ED-000001');
  const antesDeLaCaja = conteos(m.db);
  assert.equal((await m.salk('/api/bultos/recibir', { folio: m.folio })).status, 403);
  assert.deepEqual(conteos(m.db), antesDeLaCaja);
  assert.deepEqual([m.enSucursal('salk'), m.enSucursal('salk', PIEZA2)], [1, 0], 'solo la pieza escaneada');
  const parte = (m.db.prepare("select folio from bultos where folio like '%/%'").get() as { folio: string }).folio;
  assert.equal((await m.yo(DUENO)(`/api/bultos/${encodeURIComponent(parte)}/cancelar`, {})).status, 400, 'una parte no se toca por su folio');
  const r = await m.yo(DUENO)('/api/bultos/recibir', { folio: m.folio });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.piezas, m.enSucursal('salk'), m.enSucursal('salk', PIEZA2), m.total()], [3, 2, 1, antes]);
  assert.equal((await m.recibir('ED-000001')).status, 409, 'ya no queda nada por recibir');
  assert.equal((await m.salk('/api/bultos/recibir', { folio: m.folio })).cuerpo.ya_estaba, true);
});

test('#982 si el folio se recibe entre la lectura y el batch, todo se deshace', async () => {
  const m = await enCaminoASalk();
  const DB = m.env.DB as any, original = DB.batch;
  DB.batch = async (s: unknown[]) => {
    DB.batch = original;
    m.db.prepare("update bultos set estado = 'recibido' where folio = ?").run(m.folio);
    return original.call(DB, s);
  };
  const r = await m.recibir('ED-000001');
  assert.equal(r.status, 409, JSON.stringify(r.cuerpo));
  assert.equal(m.enSucursal('salk'), 0);
  assert.equal((m.db.prepare("select count(*) n from bultos where folio like '%/%'").get() as any).n, 0);
});

// ---- #1081: abrir el bulto en vez de recibirlo, lista para la tienda destino y «terminé de revisar» ----
/** Los correos que salen hacia gerencia (avisarDueno, sin push): `esperar()` deja que termine lo que la respuesta dejó pendiente. */
function conCorreo(m: ReturnType<typeof montar>) {
  const correos: { to: string; subject: string; text: string }[] = [];
  m.env.CORREO = { async send(c: { to: string; subject: string; text: string }) { correos.push(c); return { messageId: 'x' }; } } as never;
  return correos;
}
type Quien = (ruta: string, cuerpo?: unknown, metodo?: string) => Promise<{ status: number; cuerpo: any }>;
const GET = (quien: Quien, ruta: string) => quien(ruta, undefined, 'GET');

test('#1081 abrir un bulto por folio: la tienda destino y gerencia lo ven con su lista; otra tienda, abierto, cancelado o sin folio no; no se mueve nada', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA), salk = await m.terminal(PC_SALK), romero = await m.terminal(PC_ROMERO);
  const folio = await m.nuevoBulto(cap, 'salk');
  const abierto = `/api/bultos/entrantes?folio=${folio}`;
  assert.equal((await GET(salk, abierto)).status, 409, 'abierto: aún lo arman');
  for (const codigo of ['ED-000001', 'ED-000001', 'ED-000002']) await m.escanear(cap, folio, codigo);
  await cap(`/api/bultos/${folio}/cerrar`, {});
  const cancelado = await m.nuevoBulto(cap, 'salk');
  await m.escanear(cap, cancelado, 'ED-000001'); await cap(`/api/bultos/${cancelado}/cancelar`, {});
  const antes = conteos(m.db), existencias = [m.enSucursal('salk'), m.stock(), m.enCamino()];

  const r = await GET(salk, abierto);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.folio, r.cuerpo.estado, r.cuerpo.piezas, r.cuerpo.recibidas, r.cuerpo.lineas.length], [folio, 'cerrado', 3, 0, 3]);
  assert.ok(r.cuerpo.lineas.every((l: { recibida: boolean }) => l.recibida === false));
  assert.equal((await GET(salk, `/api/bultos/entrantes?folio=${folio.toLowerCase().replace('-', '')}`)).status, 200, 'se lee con o sin guion, en minúsculas');
  const otra = await GET(romero, abierto);
  assert.equal(otra.status, 409);
  assert.match(otra.cuerpo.error, /va a Avenida Salk/);
  assert.equal((await GET(m.yo(DUENO), abierto)).status, 200, 'gerencia lo ve desde cualquier tienda');
  assert.equal((await GET(cap, abierto)).status, 403, 'un capturista no entra a recibir');
  assert.equal((await GET(salk, `/api/bultos/entrantes?folio=${cancelado}`)).status, 409);
  assert.equal((await GET(salk, '/api/bultos/entrantes?folio=BU-ZZZZZ')).status, 404);
  for (const malo of ['', 'ED-000001', 'x']) assert.equal((await GET(salk, `/api/bultos/entrantes?folio=${malo}`)).status, 400, malo);
  assert.deepEqual([conteos(m.db), m.enSucursal('salk'), m.stock(), m.enCamino()], [antes, ...existencias], 'abrir no escribe nada');

  // Con una pieza recibida la lista lo dice; ya recibido completo, el bulto se sigue abriendo.
  await salk('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo: 'ED-000002', folio });
  const una = await GET(salk, abierto);
  assert.deepEqual([una.cuerpo.recibidas, una.cuerpo.lineas.filter((l: { recibida: boolean }) => l.recibida).map((l: { codigo: string }) => l.codigo)], [1, ['ED-000002']]);
  await m.recibirCompleto(folio);
  const completo = await GET(salk, abierto);
  assert.deepEqual([completo.status, completo.cuerpo.estado, completo.cuerpo.recibidas, completo.cuerpo.piezas], [200, 'recibido', 3, 3]);
  assert.equal((await GET(romero, abierto)).status, 409, 'recibido: otra tienda sigue sin verlo');
});

test('#1081 recibidos esta semana: solo los de esta tienda, de los últimos 7 días, sin partes ni diferencias y sin líneas', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA), salk = await m.terminal(PC_SALK), romero = await m.terminal(PC_ROMERO);
  const hecho = async (destino: string, codigos: string[]) => {
    const folio = await m.nuevoBulto(cap, destino);
    for (const c of codigos) await m.escanear(cap, folio, c);
    await cap(`/api/bultos/${folio}/cerrar`, {});
    return folio;
  };
  const completo = await hecho('salk', ['ED-000001', 'ED-000002']);
  await m.recibirCompleto(completo);
  const porPieza = await hecho('salk', ['ED-000001', 'ED-000001']);
  for (let i = 0; i < 2; i += 1) assert.equal((await salk('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo: 'ED-000001', folio: porPieza })).status, 201);
  const viejo = await hecho('salk', ['ED-000001']); await m.recibirCompleto(viejo);
  m.db.prepare('update bultos set recibido_en = ? where folio = ?').run(new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(), viejo);
  const pendiente = await hecho('salk', ['ED-000001']);
  const deRomero = await hecho('romero', ['ED-000001']); await m.recibirCompleto(deRomero);
  assert.equal((await m.yo(DUENO)(`/api/bultos/${completo}/diferencia`, { id: crypto.randomUUID(), tipo: 'sobro', codigo: 'ED-000002' })).status, 201);

  const r = await GET(salk, '/api/bultos/entrantes?recibidos=1');
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(r.cuerpo.map((b: { folio: string }) => b.folio).sort(), [completo, porPieza].sort(), 'no el viejo, el pendiente, el de otra tienda, las partes ni la diferencia');
  assert.ok(r.cuerpo.every((b: { lineas?: unknown; estado: string }) => b.lineas === undefined && b.estado === 'recibido'));
  assert.deepEqual((await GET(romero, '/api/bultos/entrantes?recibidos=1')).cuerpo.map((b: { folio: string }) => b.folio), [deRomero]);
  assert.deepEqual((await GET(salk, '/api/bultos/entrantes')).cuerpo.map((b: { folio: string }) => b.folio), [pendiente], 'sin parámetros: lo que viene en camino, como siempre');
});

test('#1081 terminé de revisar: avisa a gerencia solo si falta algo o hubo rechazos, con las dos listas, y no escribe nada', async () => {
  const m = montar();
  const correos = conCorreo(m);
  const cap = m.yo(CAPTURISTA), salk = await m.terminal(PC_SALK), romero = await m.terminal(PC_ROMERO);
  const folio = await m.nuevoBulto(cap, 'salk');
  for (const codigo of ['ED-000001', 'ED-000001', 'ED-000002']) await m.escanear(cap, folio, codigo);
  await cap(`/api/bultos/${folio}/cerrar`, {});
  const revisar = (cuerpo: unknown, quien: Quien = salk) => quien('/api/bultos/revisado', cuerpo);
  const salieron = async () => { await m.esperar(); return correos.length; };
  await salk('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo: 'ED-000001', folio });
  const antes = conteos(m.db), existencias = [m.enSucursal('salk'), m.enSucursal('salk', PIEZA2), m.stock(), m.enCamino()];

  const r = await revisar({ folio, rechazadas: [' ed-000009', 'ED-000009', 'sk80'] });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(r.cuerpo, { avisado: true, faltan: 2, rechazadas: 2 });
  assert.equal(await salieron(), 1, 'un solo correo a gerencia');
  const [correo] = correos;
  assert.equal(correo.to, DUENO);
  assert.equal(correo.subject, 'Bulto revisado con diferencias: Avenida Salk');
  assert.match(correo.text, new RegExp(folio));
  assert.match(correo.text, /Faltan \(2\): ED-000001 Ventilador ×1; ED-000002 Lámpara ×1\./);
  assert.match(correo.text, /No venían \(2\): ED-000009, SK80\./);
  assert.match(correo.text, /Revísalo en https:\/\/caja\.prueba\/bultos/);
  assert.deepEqual([conteos(m.db), m.enSucursal('salk'), m.enSucursal('salk', PIEZA2), m.stock(), m.enCamino()], [antes, ...existencias], 'no escribe nada');

  // Solo faltantes: sin «No venían». Completo y sin rechazos: no avisa. Completo con un rechazo: solo «No venían».
  correos.length = 0;
  assert.deepEqual((await revisar({ folio })).cuerpo, { avisado: true, faltan: 2, rechazadas: 0 });
  await m.esperar();
  assert.doesNotMatch(correos[0].text, /No venían/);
  for (const codigo of ['ED-000001', 'ED-000002']) await salk('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo, folio });
  correos.length = 0;
  assert.deepEqual((await revisar({ folio })).cuerpo, { avisado: false });
  assert.deepEqual((await revisar({ folio, rechazadas: [] })).cuerpo, { avisado: false });
  assert.equal(await salieron(), 0, 'sin diferencias no hay correo');
  assert.deepEqual((await revisar({ folio, rechazadas: ['ED-000009'] })).cuerpo, { avisado: true, faltan: 0, rechazadas: 1 }, 'recibido completo, pero hubo una pieza que no venía');
  await m.esperar();
  assert.doesNotMatch(correos[0].text, /Faltan/);

  // Quién y qué: la tienda destino o gerencia; un bulto abierto o inexistente no.
  correos.length = 0;
  assert.equal((await revisar({ folio, rechazadas: ['ED-000009'] }, romero)).status, 409);
  assert.equal((await revisar({ folio, rechazadas: ['ED-000009'] }, cap)).status, 403);
  assert.equal((await revisar({ folio: 'BU-ZZZZZ' })).status, 404);
  assert.equal((await revisar({ folio: 'ED-000001' })).status, 400);
  assert.equal((await revisar({ folio: await m.nuevoBulto(cap, 'salk') })).status, 409, 'abierto');
  assert.equal(await salieron(), 0);
  assert.equal((await revisar({ folio, rechazadas: ['ED-000009'] }, m.yo(DUENO))).status, 200, 'gerencia también');
});

test('#1081 terminé de revisar: valida la lista de rechazadas (hasta 100, solo letras, dígitos y guion) y recorta lo largo', async () => {
  const m = montar();
  const correos = conCorreo(m);
  const cap = m.yo(CAPTURISTA), salk = await m.terminal(PC_SALK);
  const folio = await m.nuevoBulto(cap, 'salk');
  await m.escanear(cap, folio, 'ED-000001');
  await cap(`/api/bultos/${folio}/cerrar`, {});
  const antes = conteos(m.db);
  for (const malo of ['no es arreglo', [1], [{}], [null], ['ED 1$'], ['A'.repeat(25)], [''], ['  '], ['ñ'], Array.from({ length: 101 }, (_, i) => `X${i}`)]) {
    assert.equal((await salk('/api/bultos/revisado', { folio, rechazadas: malo })).status, 400, JSON.stringify(malo).slice(0, 40));
  }
  await m.esperar();
  assert.deepEqual([correos.length, conteos(m.db)], [0, antes], 'una lista inválida no avisa ni escribe');

  const largas = Array.from({ length: 100 }, (_, i) => `X${i}`);
  assert.deepEqual((await salk('/api/bultos/revisado', { folio, rechazadas: largas })).cuerpo, { avisado: true, faltan: 1, rechazadas: 100 });
  await m.esperar();
  assert.match(correos[0].text, /No venían \(100\): X0, X1,.*X39, y 60 más\./);
  assert.doesNotMatch(correos[0].text, /X40\b/);
  // Muchos artículos distintos faltando: la lista de faltantes también se recorta.
  const muchos = await m.nuevoBulto(cap, 'salk');
  for (let i = 0; i < 45; i += 1) {
    const codigo = `ED-9${String(i).padStart(5, '0')}`;
    m.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en) values (?, ?, ?, 100, 1, 'S40', '', '')`).run(crypto.randomUUID(), codigo, `Pieza ${i}`);
    await m.escanear(cap, muchos, codigo);
  }
  await cap(`/api/bultos/${muchos}/cerrar`, {});
  correos.length = 0;
  assert.deepEqual((await salk('/api/bultos/revisado', { folio: muchos })).cuerpo, { avisado: true, faltan: 45, rechazadas: 0 });
  await m.esperar();
  assert.match(correos[0].text, /Faltan \(45\): ED-900000 Pieza 0 ×1;.*ED-900039 Pieza 39 ×1; y 5 más\./);
});

test('#1217 bulto contado: gerencia lo manda sin escanear; cada pieza sale de Soledad al escanearla en la sucursal y la última lo recibe', async () => {
  const m = montar();
  const jefa = m.yo(DUENO);
  const id = crypto.randomUUID();
  const cuerpo = { id, destino: 'salk', piezas_contadas: 2 };
  const antes = [m.total(), m.stock(), m.stock(PIEZA2)];
  assert.equal((await m.yo(CAPTURISTA)('/api/bultos', { ...cuerpo, id: crypto.randomUUID() })).status, 403);
  for (const malo of [0, -1, 1.5, 1000, 'x']) assert.equal((await jefa('/api/bultos', { ...cuerpo, id: crypto.randomUUID(), piezas_contadas: malo })).status, 400, String(malo));
  const nuevo = await jefa('/api/bultos', cuerpo);
  assert.equal(nuevo.status, 201, JSON.stringify(nuevo.cuerpo));
  const { folio } = nuevo.cuerpo;
  assert.deepEqual([nuevo.cuerpo.estado, nuevo.cuerpo.piezas, nuevo.cuerpo.recibidas, nuevo.cuerpo.etiqueta.piezas], ['cerrado', 2, 0, 2]);
  assert.equal((await jefa('/api/bultos', cuerpo)).cuerpo.folio, folio);   // reintento: el mismo bulto
  assert.equal((await jefa('/api/bultos', { ...cuerpo, piezas_contadas: 3 })).status, 409);
  assert.deepEqual([m.total(), m.stock(), m.stock(PIEZA2)], antes);

  const salk = await m.terminal(PC_SALK), romero = await m.terminal(PC_ROMERO);
  const visto = await salk(`/api/bultos/entrantes?folio=${folio}`, undefined, 'GET');
  assert.deepEqual([visto.cuerpo.piezas, visto.cuerpo.recibidas, visto.cuerpo.lineas.length, 'contado' in visto.cuerpo], [2, 0, 0, false]);
  assert.equal((await jefa('/api/bultos', undefined, 'GET')).cuerpo.find((b: any) => b.folio === folio).piezas, 2);

  const recibir = (quien: typeof salk, codigo: string, escaneo = crypto.randomUUID()) => quien('/api/bultos/recibir-pieza', { id: escaneo, codigo, folio });
  assert.equal((await recibir(romero, 'ED-000002')).status, 409);   // otra tienda
  const uno = crypto.randomUUID();
  const primera = await recibir(salk, 'ED-000002', uno);
  assert.equal(primera.status, 201, JSON.stringify(primera.cuerpo));
  assert.deepEqual([primera.cuerpo.folio, primera.cuerpo.recibidas, primera.cuerpo.piezas, primera.cuerpo.estado], [folio, 1, 2, 'cerrado']);
  assert.equal((await recibir(salk, 'ED-000002', uno)).cuerpo.repetido, true);
  assert.deepEqual([m.stock(PIEZA2), m.enSucursal('salk', PIEZA2)], [antes[2] - 1, 1]);
  assert.deepEqual((await salk('/api/bultos/revisado', { folio })).cuerpo, { avisado: true, faltan: 1, rechazadas: 0 });

  // Sin existencia en Soledad no entra ni cuenta.
  m.db.prepare('update productos set stock = 0 where id = ?').run(PIEZA2);
  const sin = await recibir(salk, 'ED-000002');
  assert.equal(sin.status, 409);
  assert.ok(sin.cuerpo.sobra);

  const segunda = await recibir(salk, 'ED-000001');
  assert.deepEqual([segunda.status, segunda.cuerpo.recibidas, segunda.cuerpo.piezas, segunda.cuerpo.estado], [201, 2, 2, 'recibido']);
  assert.equal(m.total(), antes[0]);
  assert.equal((await recibir(salk, 'ED-000001')).status, 409);   // ya entraron las contadas
  assert.deepEqual([m.stock(), m.enSucursal('salk')], [antes[1] - 1, 1]);
});

test('#1217 bulto contado: al último lugar solo entra una de dos piezas a la vez, y gerencia lo cierra con lo recibido sin mover nada', async () => {
  const m = montar();
  const jefa = m.yo(DUENO);
  const mandar = async (n: number) => (await jefa('/api/bultos', { id: crypto.randomUUID(), destino: 'salk', piezas_contadas: n })).cuerpo.folio as string;
  const uno = await mandar(1);
  const salk = await m.terminal(PC_SALK);
  const dos = await Promise.all(['ED-000001', 'ED-000002'].map((codigo) => salk('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo, folio: uno })));
  assert.deepEqual(dos.map((r) => r.status).sort(), [201, 409]);
  assert.equal(m.enSucursal('salk') + m.enSucursal('salk', PIEZA2), 1);

  const folio = await mandar(5);
  await salk('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo: 'ED-000002', folio });
  const foto = () => [m.stock(), m.stock(PIEZA2), m.enSucursal('salk'), m.enSucursal('salk', PIEZA2)];
  const antes = foto();
  assert.equal((await salk('/api/bultos/recibir', { folio })).status, 403);
  const cerrado = await m.recibirCompleto(folio);
  assert.deepEqual([cerrado.status, cerrado.cuerpo.estado, cerrado.cuerpo.recibidas, cerrado.cuerpo.piezas, cerrado.cuerpo.ya_estaba], [200, 'recibido', 1, 5, false]);
  assert.equal((await m.recibirCompleto(folio)).cuerpo.ya_estaba, true);
  assert.deepEqual(foto(), antes);
  assert.equal((await salk('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo: 'ED-000001', folio })).status, 409);
});
