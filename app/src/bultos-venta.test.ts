// node --test src/bultos-venta.test.ts
// Issue #1082: en una sucursal, la venta de una pieza con existencia 0 que viene en un bulto SELLADO hacia esa tienda la recibe y la vende en el
// mismo batch (cada unidad pasa a una «parte» ligada a la venta, #982, y luego la baja normal la descuenta). SQLite real con sus disparadores.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';

const PC_SALK = 'pcsalk@prueba.mx';
const PC_ROMERO = 'pcromero@prueba.mx';
const CAPTURISTA = 'cap@prueba.mx';
const ANA = 'ana@prueba.mx';
const BETO = 'beto@prueba.mx';
const PIN = '482913';
const LAMPARA = 'b2222222-2222-4222-8222-222222222222';
const PEDIDO = 'd4444444-4444-4444-8444-444444444444';

/** Un bulto sellado hacia `destino` con `piezas` (códigos, una unidad por escaneo); Salk y Romero sin existencia de nada. */
async function montar(piezas = ['ED-000001', 'ED-000001', 'ED-000002'], { destino = 'salk', cerrar = true } = {}) {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    (?, 'PC Salk', 'computadora', 1, 'salk', '', ''), (?, 'PC Romero', 'computadora', 1, 'romero', '', ''),
    (?, 'Cap', 'capturista', 1, '', '', ''), (?, 'Ana', 'cajero', 1, 'salk', '', ''), (?, 'Beto', 'cajero', 1, 'salk', '', '')`)
    .run(PC_SALK, PC_ROMERO, CAPTURISTA, ANA, BETO);
  t.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000002', 'Lámpara', 15000, 3, 'S40', '', '')`).run(LAMPARA);
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const yo = (correo: string) => (ruta: string, cuerpo?: unknown, metodo = 'POST') => { como(correo); return t.pedir(ruta, cuerpo, metodo); };
  const sesiones = new Map<string, string>();
  let conPin = false;
  const terminal = async (pc: string, cajero = ANA) => {
    if (!conPin) { como(DUENO); for (const c of [ANA, BETO]) await t.pedir('/api/cuentas/pin', { correo: c, pin: PIN }, 'PUT'); conPin = true; }
    como(pc);
    t.db.prepare('update usuarios set tienda = (select tienda from usuarios where correo = ?) where correo = ?').run(pc, cajero);
    const llave = `${pc}|${cajero}`;
    const token = sesiones.get(llave) ?? (await t.pedir('/api/cajeros/entrar', { correo: cajero, pin: PIN })).cuerpo.token as string;
    sesiones.set(llave, token);
    return (ruta: string, cuerpo?: unknown, metodo = 'POST') => {
      como(pc);
      t.db.prepare('update usuarios set tienda = (select tienda from usuarios where correo = ?) where correo = ?').run(pc, cajero);   // #850: la cajera sigue a la computadora en turno
      return t.pedir(ruta, cuerpo, metodo, { 'x-cajero': token });
    };
  };
  const cap = yo(CAPTURISTA), dueno = yo(DUENO);
  const armar = async (codigos: string[], hacia = destino, sellar = true) => {
    const r = await cap('/api/bultos', { id: crypto.randomUUID(), destino: hacia });
    const folio = r.cuerpo.folio as string;
    for (const codigo of codigos) assert.equal((await cap(`/api/bultos/${folio}/piezas`, { id: crypto.randomUUID(), codigo })).status, 201);
    if (sellar) assert.equal((await cap(`/api/bultos/${folio}/cerrar`, {})).status, 200);
    return folio;
  };
  const folio = await armar(piezas, destino, cerrar);
  const salk = await terminal(PC_SALK);
  const stock = (id = PRODUCTO) => (t.db.prepare('select stock from productos where id = ?').get(id) as { stock: number }).stock;
  const enSucursal = (de: string, id = PRODUCTO) =>
    (t.db.prepare('select unidades from existencia_tienda where producto_id = ? and tienda = ?').get(id, de) as { unidades: number } | undefined)?.unidades ?? 0;
  const enCamino = (id = PRODUCTO) => (t.db.prepare(`select coalesce(sum(l.cantidad), 0) as n from bulto_lineas l join bultos b on b.id = l.bulto_id
    where l.producto_id = ? and l.quitada_en is null and b.estado in ('abierto', 'cerrado')`).get(id) as { n: number }).n;
  const vendido = (id = PRODUCTO) => (t.db.prepare(`select coalesce(sum(l.cantidad - l.cancelada_cantidad), 0) as n from venta_lineas l join ventas v on v.id = l.venta_id
    where l.producto_id = ? and v.cancelada = 0`).get(id) as { n: number }).n;
  /** Soledad + sucursales + en camino + vendido: lo que el negocio tuvo de una pieza; no cambia con ningún bulto ni con vender sin recibir. */
  const suma = (id = PRODUCTO) => stock(id) + enSucursal('salk', id) + enSucursal('romero', id) + enCamino(id) + vendido(id);
  const partes = () => t.db.prepare(`select folio, transicion, recibido_por, destino, estado from bultos where folio like '%/%' order by folio`).all() as
    { folio: string; transicion: string; recibido_por: string; destino: string; estado: string }[];
  const vender = (quien: typeof salk, lineas: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
    quien('/api/ventas', { id: crypto.randomUUID(), lineas, forma_pago: 'efectivo', efectivo: 100000, caja: 'Salk 1', ...extra });
  const bulto = async (f = folio) => (await dueno(`/api/bultos/${f}`, undefined, 'GET')).cuerpo;
  const sumas = () => [suma(), suma(LAMPARA)];
  /** Cambia DB.batch para que, antes del batch grande de la venta, pase `antes` (otra computadora, otra caja, gerencia). Cuenta los intentos. */
  const espiar = (antes: () => Promise<unknown>) => {
    const DB = t.env.DB as any, original = DB.batch;
    const llamadas = { venta: 0 };
    let disparado = false;
    const envuelto = async (s: unknown[]) => {
      if (s.length < 4) return original.call(DB, s);   // la venta más corta (sin plan, una línea) son 4 sentencias; un escaneo suelto son 6 pero corre en `antes`
      llamadas.venta += 1;
      if (!disparado) { disparado = true; DB.batch = original; await antes(); DB.batch = envuelto; }
      return original.call(DB, s);
    };
    DB.batch = envuelto;
    return llamadas;
  };
  return { ...t, como, yo, cap, dueno, terminal, salk, folio, armar, stock, enSucursal, enCamino, vendido, suma, sumas, partes, vender, bulto, espiar };
}

const conteos = (db: DatabaseSync) => Object.fromEntries((db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all() as { name: string }[])
  .map(({ name }) => [name, (db.prepare(`select count(*) as n from "${name}"`).get() as { n: number }).n]));

test('vender sin recibir: la pieza de un bulto sellado hacia esta tienda se recibe y se vende en un solo paso, y la suma se conserva', async () => {
  const m = await montar();
  const base = m.sumas();
  const venta = { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 100000, caja: 'Salk 1' };
  const r = await m.salk('/api/ventas', venta);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([m.enSucursal('salk'), m.enCamino(), m.stock(), m.vendido()], [0, 1, 48, 1]);
  assert.deepEqual(m.sumas(), base);
  assert.equal((m.db.prepare('select tienda from ventas where id = ?').get(venta.id) as { tienda: string }).tienda, 'salk');
  // El bulto sigue en camino con las demás; la unidad cuenta como recibida y vendida en caja, ligada a su venta y a quien cobró.
  const b = await m.bulto();
  assert.deepEqual([b.estado, b.piezas, b.recibidas, b.vendidas], ['cerrado', 3, 1, 1]);
  const [vendida, ...otras] = b.lineas.filter((l: any) => l.vendida);
  assert.equal(otras.length, 0);
  assert.deepEqual([vendida.codigo, vendida.recibida], ['ED-000001', true]);
  assert.equal(b.lineas.filter((l: any) => l.recibida).length, 1, 'solo esa');
  assert.deepEqual(m.partes().map((p) => [p.transicion, p.recibido_por, p.destino, p.estado]), [[`venta:${venta.id}`, ANA, 'salk', 'recibido']]);
  const mov = m.db.prepare("select tipo, cantidad, tienda from movimientos_existencia where producto_id = ? and tipo in ('venta') ").all(PRODUCTO) as any[];
  assert.deepEqual(mov.map((x) => [x.tipo, x.cantidad, x.tienda]), [['venta', -1, 'salk']]);
  // El mismo folio otra vez: contesta lo registrado, sin recibir ni descontar de nuevo.
  const repetida = await m.salk('/api/ventas', venta);
  assert.deepEqual([repetida.status, repetida.cuerpo.duplicada], [200, true]);
  assert.deepEqual([m.partes().length, m.enSucursal('salk'), m.enCamino(), m.vendido()], [1, 0, 1, 1]);
  assert.deepEqual(m.sumas(), base);
  assert.deepEqual([(await m.bulto()).recibidas, (await m.bulto()).vendidas], [1, 1]);
});

test('vender sin recibir: dos unidades en un ticket, la última deja el bulto recibido y recibir el resto por folio solo suma lo que quedaba', async () => {
  const m = await montar();
  const base = m.sumas();
  const dos = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 1 }, { producto_id: PRODUCTO, cantidad: 1 }]);
  assert.equal(dos.status, 201, JSON.stringify(dos.cuerpo));
  assert.deepEqual([m.enSucursal('salk'), m.enCamino(), m.partes().length, (await m.bulto()).estado], [0, 0, 2, 'cerrado'], 'la lámpara aún falta');
  // Gerencia recibe el bulto empezado por folio: solo entra lo que quedaba (la lámpara).
  const resto = await m.dueno('/api/bultos/recibir', { folio: m.folio });
  assert.equal(resto.status, 200, JSON.stringify(resto.cuerpo));
  assert.deepEqual([m.enSucursal('salk'), m.enSucursal('salk', LAMPARA), m.enCamino(), m.enCamino(LAMPARA)], [0, 1, 0, 0]);
  assert.deepEqual([resto.cuerpo.estado, resto.cuerpo.piezas, resto.cuerpo.recibidas, resto.cuerpo.vendidas], ['recibido', 3, 3, 2]);
  assert.deepEqual(m.sumas(), base);

  // La última unidad del bulto, vendida: el bulto queda recibido, igual que con el último escaneo.
  const n = await montar(['ED-000002']);
  const ultima = await n.vender(n.salk, [{ producto_id: LAMPARA, cantidad: 1 }]);
  assert.equal(ultima.status, 201, JSON.stringify(ultima.cuerpo));
  const b = await n.bulto();
  assert.deepEqual([b.estado, b.piezas, b.recibidas, b.vendidas, n.enCamino(LAMPARA), n.enSucursal('salk', LAMPARA), n.vendido(LAMPARA)], ['recibido', 1, 1, 1, 0, 0, 1]);
  assert.deepEqual(n.sumas(), [50, 3]);
});

test('vender sin recibir: con existencia en la tienda la venta es la de siempre y el bulto no se toca', async () => {
  const m = await montar();
  m.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 1, '')").run(PRODUCTO);
  const base = m.sumas();
  const r = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 1 }]);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([m.enSucursal('salk'), m.enCamino(), m.partes().length], [0, 2, 0]);
  assert.deepEqual([(await m.bulto()).recibidas, (await m.bulto()).vendidas], [0, 0]);
  assert.deepEqual(m.sumas(), base);
  // Existencia mayor que 0 pero insuficiente: fuera de la regla, el 409 de siempre nombrando la pieza.
  const antes = conteos(m.db);
  m.db.prepare("update existencia_tienda set unidades = 1 where producto_id = ?").run(PRODUCTO);
  const dos = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 2 }]);
  assert.equal(dos.status, 409);
  assert.match(dos.cuerpo.error, /Ventilador/);
  assert.deepEqual({ ...conteos(m.db), existencia_tienda: 0 }, { ...antes, existencia_tienda: 0 });
});

test('vender sin recibir: un bulto abierto, de otra tienda o de otra computadora no cuenta; el 409 es el de siempre y no se mueve nada', async () => {
  const abierto = await montar(['ED-000001'], { cerrar: false });
  const romero = await montar(['ED-000001'], { destino: 'romero' });
  for (const [m, que] of [[abierto, 'abierto'], [romero, 'hacia otra tienda']] as const) {
    const antes = conteos(m.db), base = m.sumas();
    const r = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 1 }]);
    assert.equal(r.status, 409, `${que}: ${JSON.stringify(r.cuerpo)}`);
    assert.match(r.cuerpo.error, /No hay existencia suficiente en esta sucursal/);
    assert.match(r.cuerpo.error, /Ventilador/);
    assert.deepEqual(conteos(m.db), antes);
    assert.deepEqual(m.sumas(), base);
  }
  // Un bulto que sí es de aquí pero no alcanza para lo pedido: tampoco se toma nada.
  const m = await montar(['ED-000001']);
  const antes = conteos(m.db);
  const demas = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 2 }]);
  assert.equal(demas.status, 409);
  assert.deepEqual(conteos(m.db), antes);
});

test('vender sin recibir: una pieza comprometida (apartada, orden de Mercado Libre) no se toma del bulto', async () => {
  const m = await montar(['ED-000001']);
  m.db.exec(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en)
    values ('pa', 17, 'X', '4441234567', 'tienda', 'portal', 'apartado', 'z', 0, 0, 'transferencia', 'z', '', '')`);
  m.db.prepare("insert into pedido_lineas (pedido_id, producto_id, cantidad, precio) values ('pa', ?, 1, 100)").run(PRODUCTO);
  const antes = conteos(m.db);
  assert.equal((await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 1 }])).status, 409);
  assert.deepEqual(conteos(m.db), antes);
  const dato = await m.salk('/api/existencia?codigo=ED-000001', undefined, 'GET');
  assert.equal(dato.cuerpo.del_bulto, undefined, 'la caja tampoco la ofrece');
});

test('«La tengo en la mano» con un bulto sellado hacia esta tienda: la marca se ignora, sin ajuste ni motivo; con bulto abierto se rechaza como siempre', async () => {
  const m = await montar();
  const base = m.sumas();
  const r = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 1, en_mano: { motivo: 'no_se', esperado: 0 } }]);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal((m.db.prepare("select count(*) n from conteo_ajustes where motivo = 'hallada_en_caja'").get() as { n: number }).n, 0);
  assert.deepEqual([(await m.bulto()).vendidas, m.enSucursal('salk'), m.vendido()], [1, 0, 1]);
  assert.deepEqual(m.sumas(), base);
  const abierto = await montar(['ED-000001'], { cerrar: false });
  const no = await abierto.vender(abierto.salk, [{ producto_id: PRODUCTO, cantidad: 1, en_mano: { motivo: 'no_se', esperado: 0 } }]);
  assert.equal(no.status, 409);
  assert.match(no.cuerpo.error, /Va en el bulto BU-/);
});

test('un genérico SK/CR sigue la misma regla cuando aplica', async () => {
  const m = await montar(['ED-000001']);
  m.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en)
    values ('c3333333-3333-4333-8333-333333333333', 'SK300', 'Genérico $300', 30000, 5, 'S40', '', '')`).run();
  const GEN = 'c3333333-3333-4333-8333-333333333333';
  const folio = await m.armar(['SK300', 'SK300']);
  const base = m.suma(GEN);
  const r = await m.vender(m.salk, [{ producto_id: GEN, cantidad: 2 }]);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([m.enSucursal('salk', GEN), m.enCamino(GEN), m.vendido(GEN), (await m.bulto(folio)).estado], [0, 0, 2, 'recibido']);
  assert.equal(m.suma(GEN), base);
  // Sin bulto que cubra: el comportamiento de #980/#993 no cambia (la marca se acepta con existencia parcial).
  const marca = await m.vender(m.salk, [{ producto_id: GEN, cantidad: 1, en_mano: { motivo: 'otra_etiqueta', esperado: 0 } }]);
  assert.equal(marca.status, 201, JSON.stringify(marca.cuerpo));
  assert.equal((m.db.prepare("select count(*) n from conteo_ajustes where motivo = 'hallada_en_caja'").get() as { n: number }).n, 1);
});

test('cancelar esa venta regresa la unidad a la tienda donde se hace y el bulto no cambia', async () => {
  const m = await montar();
  const base = m.sumas();
  const venta = { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 100000, caja: 'Salk 1' };
  assert.equal((await m.salk('/api/ventas', venta)).status, 201);
  const antes = await m.bulto();
  const c = await m.salk(`/api/ventas/${venta.id}/cancelar`, { motivo: 'error', caja: 'Salk 1' });
  assert.equal(c.status, 200, JSON.stringify(c.cuerpo));
  assert.deepEqual([m.enSucursal('salk'), m.enCamino()], [1, 1]);
  const despues = await m.bulto();
  assert.deepEqual([despues.estado, despues.piezas, despues.recibidas, despues.vendidas], [antes.estado, antes.piezas, antes.recibidas, antes.vendidas]);
  assert.deepEqual(m.sumas(), base);
});

test('carrera: si alguien escanea la pieza en /bultos entre la lectura y el batch, la venta se decide otra vez con lo real y termina bien', async () => {
  const m = await montar();
  const base = m.sumas();
  const otra = await m.terminal(PC_SALK, BETO);
  const llamadas = m.espiar(async () => { assert.equal((await otra('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo: 'ED-000001' })).status, 201); });
  const r = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 1 }]);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(llamadas.venta, 2, 'un intento abortado y el que quedó');
  // El escaneo ganó la unidad; la venta vendió esa ya recibida (existencia 1 → 0) y no tomó otra del bulto.
  assert.deepEqual([m.enSucursal('salk'), m.enCamino(), m.vendido(), m.partes().map((p) => p.transicion)], [0, 1, 1, ['parte']]);
  assert.deepEqual(m.sumas(), base);
  assert.equal((m.db.prepare('select count(*) n from ventas').get() as { n: number }).n, 1);
});

test('carrera: si gerencia recibe el bulto por folio entre la lectura y el batch, la venta sale con la existencia que llegó', async () => {
  const m = await montar();
  const base = m.sumas();
  const llamadas = m.espiar(async () => { assert.equal((await m.dueno('/api/bultos/recibir', { folio: m.folio })).status, 200); });
  const r = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 1 }]);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(llamadas.venta, 2);
  assert.deepEqual([m.enSucursal('salk'), m.enSucursal('salk', LAMPARA), m.enCamino(), m.partes().length, (await m.bulto()).estado], [1, 1, 0, 0, 'recibido']);
  assert.deepEqual(m.sumas(), base);
});

test('carrera: si otra caja vende la última unidad entre la lectura y el batch, la venta falla limpia con el 409 de existencia, nunca 500 ni existencia negativa', async () => {
  const m = await montar(['ED-000002']);
  const base = m.sumas();
  const otra = await m.terminal(PC_SALK, BETO);
  const llamadas = m.espiar(async () => { assert.equal((await m.vender(otra, [{ producto_id: LAMPARA, cantidad: 1 }], { caja: 'Salk 2' })).status, 201); });
  const r = await m.vender(m.salk, [{ producto_id: LAMPARA, cantidad: 1 }]);
  assert.equal(r.status, 409, JSON.stringify(r.cuerpo));
  assert.match(r.cuerpo.error, /Lámpara/);
  assert.equal(llamadas.venta >= 2, true);
  assert.deepEqual([m.enSucursal('salk', LAMPARA), m.enCamino(LAMPARA), m.vendido(LAMPARA), (m.db.prepare('select count(*) n from ventas').get() as { n: number }).n], [0, 0, 1, 1]);
  assert.equal(m.partes().length, 1, 'una sola parte: la de la caja que sí vendió');
  assert.deepEqual(m.sumas(), base);
});

test('carrera: el tope de reintentos (3) nunca deja un 500 aunque cada intento pierda la unidad que eligió', async () => {
  const m = await montar(['ED-000001', 'ED-000001', 'ED-000001', 'ED-000001']);
  m.db.exec(`insert into bultos (id, folio, origen, destino, estado, creado_por, creado_en) values ('ajeno', 'BU-ZZZZ2', 'soledad', 'salk', 'recibido', 'x', '')`);
  const DB = m.env.DB as any, original = DB.batch;
  let intentos = 0;
  // Antes de cada batch grande, la unidad más vieja pasa a otro bulto (como si otra computadora la hubiera recibido).
  DB.batch = async (s: unknown[]) => {
    if (s.length >= 8) {
      intentos += 1;
      m.db.prepare(`update bulto_lineas set bulto_id = 'ajeno' where id = (select l.id from bulto_lineas l join bultos b on b.id = l.bulto_id
        where l.producto_id = ? and l.quitada_en is null and b.estado = 'cerrado' order by b.cerrado_en, l.creado_en, l.id limit 1)`).run(PRODUCTO);
    }
    return original.call(DB, s);
  };
  const r = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 1 }]);
  DB.batch = original;
  assert.equal(r.status, 409, JSON.stringify(r.cuerpo));
  assert.match(r.cuerpo.error, /No hay existencia suficiente en esta sucursal/);
  assert.equal(intentos, 3);
  assert.deepEqual([m.enSucursal('salk'), m.partes().length, (m.db.prepare('select count(*) n from ventas').get() as { n: number }).n, m.enCamino()], [0, 0, 0, 1]);
});

test('/api/existencia: dice de qué bulto sellado hacia esta tienda se cobraría y cuántas unidades vienen; sin eso no agrega nada', async () => {
  const m = await montar();
  const donde = async (quien: typeof m.salk, codigo = 'ED-000001') => (await quien(`/api/existencia?codigo=${codigo}`, undefined, 'GET')).cuerpo;
  assert.deepEqual((await donde(m.salk)).del_bulto, { folio: m.folio, unidades: 2 });
  assert.deepEqual((await donde(m.salk, 'ED-000002')).del_bulto, { folio: m.folio, unidades: 1 });
  const romero = await m.terminal(PC_ROMERO);
  assert.equal((await donde(romero)).del_bulto, undefined, 'va a otra tienda');
  assert.equal((await donde(romero)).bulto.aqui, false);
  m.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 1, '')").run(PRODUCTO);
  assert.equal((await donde(m.salk)).del_bulto, undefined, 'con existencia aquí no aplica');
  assert.equal((await donde(m.salk)).bulto.aqui, true, 'lo que ya respondía sigue igual');
});

test('con un pedido en el ticket la regla queda apagada: sus piezas apartadas vuelven a la existencia dentro del batch y el bulto no se toca', async () => {
  const m = await montar();
  m.db.exec(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en, recoge_en)
    values ('${PEDIDO}', 17, 'X', '4441234567', 'tienda', 'portal', 'apartado', 'z', 0, 0, 'transferencia', '2999-01-01T00:00:00Z', '', '', 'salk')`);
  m.db.prepare("insert into pedido_lineas (pedido_id, producto_id, cantidad, precio, tienda) values (?, ?, 1, 25000, 'salk')").run(PEDIDO, PRODUCTO);
  const r = await m.vender(m.salk, [{ producto_id: PRODUCTO, cantidad: 1 }], { pedido_id: PEDIDO, anticipo: 0 });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([m.partes().length, m.enCamino(), (await m.bulto()).vendidas], [0, 2, 0]);
  assert.equal(m.enSucursal('salk'), 0, 'la apartada volvió a la existencia y salió en la venta');
});
