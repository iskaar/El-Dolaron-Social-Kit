// node --test src/traspasos.test.ts
// Issue #1141: pedir una pieza que está en otra tienda, sin apartado y sin dinero. La solicitud es una fila de `traspasos`; la pieza que viaja es un
// bulto de una pieza (bultos.ts). SQLite real con sus disparadores. Invariante en cada paso: Soledad + sucursales + en bultos no cambia.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { permiso } from './cuentas.ts';

const CAJERO = { soledad: 'cajerosoledad@prueba.mx', salk: 'cajerosalk@prueba.mx', romero: 'cajeroromero@prueba.mx' };
const REVENDEDORA = 'revendedora@prueba.mx';
const PC_ROMERO = 'pcromero@prueba.mx';
const LAMPARA = 'b2222222-2222-4222-8222-222222222222';   // pieza única que solo está en Salk
const GENERICA = 'c3333333-3333-4333-8333-333333333333';   // genérico SK con varias unidades en Salk

async function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    (?, 'Cajero Soledad', 'cajero', 1, '', '', ''), (?, 'Cajero Salk', 'cajero', 1, 'salk', '', ''), (?, 'Cajero Romero', 'cajero', 1, 'romero', '', ''),
    (?, 'Revendedora', 'revendedora', 1, '', '', ''), (?, 'PC Romero', 'computadora', 1, 'romero', '', '')`)
    .run(CAJERO.soledad, CAJERO.salk, CAJERO.romero, REVENDEDORA, PC_ROMERO);
  t.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000002', 'Lámpara', 15000, 0, 'S40', '', ''), (?, 'SK7', 'Peluche genérico', 5000, 0, 'S40', '', '')`).run(LAMPARA, GENERICA);
  t.db.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 1, ''), (?, 'salk', 5, ''), (?, 'salk', 3, '')`)
    .run(LAMPARA, GENERICA, PRODUCTO);
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const yo = (correo: string) => (ruta: string, cuerpo?: unknown, metodo = 'POST') => { como(correo); return t.pedir(ruta, cuerpo, metodo); };
  const romero = yo(CAJERO.romero), salk = yo(CAJERO.salk), soledad = yo(CAJERO.soledad), dueno = yo(DUENO);
  const existencia = (tienda: string, id: string) => tienda === 'soledad'
    ? (t.db.prepare('select stock from productos where id = ?').get(id) as { stock: number }).stock
    : (t.db.prepare('select unidades from existencia_tienda where producto_id = ? and tienda = ?').get(id, tienda) as { unidades: number } | undefined)?.unidades ?? 0;
  const enCamino = (id: string) => (t.db.prepare(`select coalesce(sum(l.cantidad), 0) as n from bulto_lineas l join bultos b on b.id = l.bulto_id
    where l.producto_id = ? and l.quitada_en is null and b.estado in ('abierto', 'cerrado')`).get(id) as { n: number }).n;
  /** Soledad + sucursales + en bultos (sin apartados en estas pruebas): lo que la pieza suma en todo momento. */
  const suma = (id: string) => ['soledad', 'salk', 'romero'].reduce((n, x) => n + existencia(x, id), 0) + enCamino(id);
  const avisos = async (quien: ReturnType<typeof yo>) => { const r = await quien('/api/avisos', undefined, 'GET'); assert.equal(r.status, 200); return r.cuerpo.traspasos as any[]; };
  const pedir = (quien: ReturnType<typeof yo>, producto: string, origen: string, extra: Record<string, unknown> = {}) =>
    quien('/api/traspasos', { id: crypto.randomUUID(), producto_id: producto, origen, ...extra });
  const accion = (quien: ReturnType<typeof yo>, id: string, que: string) => quien(`/api/traspasos/${id}/${que}`, {});
  const fila = (id: string) => t.db.prepare('select * from traspasos where id = ?').get(id) as any;
  const bultoDe = (id: string) => t.db.prepare('select b.* from bultos b join traspasos t on t.bulto_id = b.id where t.id = ?').get(id) as any;
  const correos: any[] = [];
  (t.env as any).CORREO = { send: async (m: unknown) => { correos.push(m); } };
  return { ...t, como, yo, romero, salk, soledad, dueno, existencia, enCamino, suma, avisos, pedir, accion, fila, bultoDe, correos };
}

test('Romero pide una pieza que está en Salk: aparece en los avisos de Salk, no en los de Soledad, y la existencia no cambia', async () => {
  const m = await montar();
  const base = m.suma(LAMPARA);
  const r = await m.pedir(m.romero, LAMPARA, 'salk', { nota: 'La quiere una clienta de hoy' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.situacion, r.cuerpo.origen, r.cuerpo.destino, r.cuerpo.cantidad], ['pedida', 'salk', 'romero', 1]);
  const deSalk = await m.avisos(m.salk);
  assert.deepEqual(deSalk.map((x) => [x.id, x.situacion, x.acciones]), [[r.cuerpo.id, 'pedida', ['mandar', 'no-encuentro', 'no-mando']]]);
  assert.equal(deSalk[0].nota, 'La quiere una clienta de hoy');
  assert.deepEqual((await m.avisos(m.romero)).map((x) => x.acciones), [['cancelar']], 'quien pidió ve en qué va y puede cancelar');
  assert.deepEqual(await m.avisos(m.soledad), []);
  assert.equal((await m.avisos(m.dueno)).length, 1, 'gerencia ve todas');
  assert.deepEqual([m.existencia('salk', LAMPARA), m.existencia('romero', LAMPARA), m.suma(LAMPARA)], [1, 0, base]);
  // Repetir el mismo toque (mismo UUID) devuelve la misma solicitud; no se duplica.
  const otra = await m.romero('/api/traspasos', { id: r.cuerpo.id, producto_id: LAMPARA, origen: 'salk', nota: 'La quiere una clienta de hoy' });
  assert.deepEqual([otra.status, otra.cuerpo.repetido], [200, true]);
  assert.equal((m.db.prepare('select count(*) as n from traspasos').get() as { n: number }).n, 1);
});

test('«Ya la mandé» baja Salk una sola vez aunque se repita; la pieza va en camino y solo Romero la recibe, una sola vez', async () => {
  const m = await montar();
  const base = m.suma(LAMPARA);
  const { cuerpo: { id } } = await m.pedir(m.romero, LAMPARA, 'salk');
  const mandada = await m.accion(m.salk, id, 'mandar');
  assert.equal(mandada.status, 200, JSON.stringify(mandada.cuerpo));
  assert.equal(mandada.cuerpo.situacion, 'en_camino');
  const repetida = await m.accion(m.salk, id, 'mandar');
  assert.deepEqual([repetida.status, repetida.cuerpo.ya_estaba], [200, true]);
  assert.deepEqual([m.existencia('salk', LAMPARA), m.existencia('romero', LAMPARA), m.enCamino(LAMPARA), m.suma(LAMPARA)], [0, 0, 1, base]);
  assert.equal((m.db.prepare("select count(*) as n from bultos").get() as { n: number }).n, 1, 'un solo bulto');
  assert.deepEqual([m.bultoDe(id).estado, m.bultoDe(id).origen, m.bultoDe(id).destino], ['cerrado', 'salk', 'romero']);
  // En camino no es de ninguna tienda: Salk no la puede vender (ya no la tiene) y tampoco puede recibirla.
  const venta = await m.salk('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: LAMPARA, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 100000, caja: 'Salk 1' });
  assert.notEqual(venta.status, 201);
  assert.equal((await m.accion(m.salk, id, 'llego')).status, 403);
  assert.equal((await m.accion(m.soledad, id, 'llego')).status, 403);
  assert.equal((await m.accion(m.salk, id, 'cancelar')).status, 403, 'tampoco cancela lo que pidió otra tienda');
  assert.deepEqual([m.existencia('romero', LAMPARA), m.suma(LAMPARA)], [0, base]);
  // Los avisos: Romero ve «Ya llegó»; Salk no tiene nada por hacer.
  assert.deepEqual((await m.avisos(m.romero)).map((x) => [x.situacion, x.acciones]), [['en_camino', ['llego']]]);
  assert.deepEqual((await m.avisos(m.salk)).map((x) => x.acciones), [[]]);

  const llego = await m.accion(m.romero, id, 'llego');
  assert.equal(llego.status, 200, JSON.stringify(llego.cuerpo));
  assert.equal(llego.cuerpo.situacion, 'recibida');
  const otra = await m.accion(m.romero, id, 'llego');
  assert.deepEqual([otra.status, otra.cuerpo.ya_estaba], [200, true]);
  assert.deepEqual([m.existencia('romero', LAMPARA), m.existencia('salk', LAMPARA), m.enCamino(LAMPARA), m.suma(LAMPARA)], [1, 0, 0, base]);
  assert.deepEqual(await m.avisos(m.romero), []);
  // Queda en el rastro de existencia: salida de Salk y entrada a Romero.
  const mov = m.db.prepare(`select tipo, cantidad, tienda from movimientos_existencia where producto_id = ? and tipo like 'bulto%' order by tipo`).all(LAMPARA) as any[];
  assert.deepEqual(mov.map((x) => [x.tipo, x.cantidad, x.tienda]), [['bulto_entrada', 1, 'romero'], ['bulto_salida', -1, 'salk']]);
});

test('la computadora de Romero sin cajero con PIN no pide', async () => {
  const m = await montar();
  m.como(PC_ROMERO);
  const sinPin = await m.pedir(m.yo(PC_ROMERO), LAMPARA, 'salk');
  assert.deepEqual([sinPin.status, sinPin.cuerpo.pin], [401, true]);
  assert.equal((m.db.prepare('select count(*) as n from traspasos').get() as { n: number }).n, 0);
});

test('Salk vende la pieza antes de mandarla: «Ya la mandé» responde que ya no hay, la solicitud se cierra y nada se descuenta', async () => {
  const m = await montar();
  const { cuerpo: { id } } = await m.pedir(m.romero, LAMPARA, 'salk');
  const venta = await m.salk('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: LAMPARA, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 100000, caja: 'Salk 1' });
  assert.equal(venta.status, 201, JSON.stringify(venta.cuerpo));
  const r = await m.accion(m.salk, id, 'mandar');
  assert.equal(r.status, 409);
  assert.match(r.cuerpo.error, /Ya no hay/);
  assert.deepEqual([m.fila(id).estado, m.fila(id).motivo], ['rechazada', 'ya_no_hay']);
  assert.deepEqual([m.existencia('salk', LAMPARA), m.existencia('romero', LAMPARA), m.enCamino(LAMPARA)], [0, 0, 0]);
  assert.equal((m.db.prepare('select count(*) as n from bultos').get() as { n: number }).n, 0);
  // Quien pidió ve el motivo por unos días.
  assert.deepEqual((await m.avisos(m.romero)).map((x) => [x.situacion, x.motivo]), [['rechazada', 'ya_no_hay']]);
  // Y ya no se puede pedir una pieza sin unidades en el origen.
  assert.equal((await m.pedir(m.romero, LAMPARA, 'salk')).status, 409);
});

test('«No la encuentro» y «No la mando»: la solicitud se cierra, la existencia no cambia y gerencia recibe aviso', async () => {
  const m = await montar();
  const base = m.suma(LAMPARA);
  for (const [que, motivo] of [['no-encuentro', 'no_encuentro'], ['no-mando', 'no_mando']] as const) {
    const { cuerpo: { id } } = await m.pedir(m.romero, LAMPARA, 'salk');
    m.correos.length = 0;
    const r = await m.accion(m.salk, id, que);
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    await m.esperar();
    assert.deepEqual([m.fila(id).estado, m.fila(id).motivo], ['rechazada', motivo]);
    assert.deepEqual([m.existencia('salk', LAMPARA), m.suma(LAMPARA)], [1, base]);
    assert.equal(m.correos.length, 1, 'un aviso a gerencia');
    assert.equal(m.correos[0].to, DUENO);
    assert.match(m.correos[0].text, /LAMPARA|ED-000002/i);
    assert.equal((await m.accion(m.salk, id, 'no-mando')).cuerpo.ya_estaba, true);
    assert.equal((await m.accion(m.salk, id, 'mandar')).status, 409, 'cerrada: no se manda después');
  }
});

test('quien pidió la cancela mientras no haya salido; después ya no', async () => {
  const m = await montar();
  const { cuerpo: { id } } = await m.pedir(m.romero, LAMPARA, 'salk');
  assert.equal((await m.accion(m.salk, id, 'cancelar')).status, 403);
  assert.equal((await m.accion(m.romero, id, 'cancelar')).status, 200);
  assert.equal(m.fila(id).estado, 'cancelada');
  assert.equal((await m.accion(m.salk, id, 'mandar')).status, 409);
  const otra = await m.pedir(m.romero, LAMPARA, 'salk');
  assert.equal(otra.status, 201, 'cancelada la anterior, se puede pedir otra vez');
  await m.accion(m.salk, otra.cuerpo.id, 'mandar');
  assert.equal((await m.accion(m.romero, otra.cuerpo.id, 'cancelar')).status, 409);
});

test('gerencia marca «no llegó»: la unidad vuelve a Salk una vez; solo gerencia; si ya se recibió, no', async () => {
  const m = await montar();
  const base = m.suma(LAMPARA);
  const { cuerpo: { id } } = await m.pedir(m.romero, LAMPARA, 'salk');
  await m.accion(m.salk, id, 'mandar');
  assert.equal((await m.accion(m.salk, id, 'no-llego')).status, 403);
  assert.equal((await m.accion(m.romero, id, 'no-llego')).status, 403);
  assert.deepEqual((await m.avisos(m.dueno)).map((x) => x.acciones), [['llego', 'no-llego']]);
  const r = await m.accion(m.dueno, id, 'no-llego');
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.situacion, 'no_llego');
  const otra = await m.accion(m.dueno, id, 'no-llego');
  assert.deepEqual([otra.status, otra.cuerpo.ya_estaba], [200, true]);
  assert.deepEqual([m.existencia('salk', LAMPARA), m.existencia('romero', LAMPARA), m.enCamino(LAMPARA), m.suma(LAMPARA)], [1, 0, 0, base]);
  assert.equal(m.bultoDe(id).estado, 'cancelado');
  const faltantes = (await m.dueno('/api/avisos/faltantes', undefined, 'GET')).cuerpo as any[];   // #1291: queda en «Faltantes»
  assert.deepEqual(faltantes.map((f) => [f.que, f.codigo, f.quien, f.destino_nombre]), [['no_llego', 'ED-000002', DUENO, 'Coronel Romero']]);
  assert.equal((await m.accion(m.romero, id, 'llego')).status, 409, 'ya no está en camino');
  // Una pieza que sí llegó no se puede dar por perdida.
  const sig = await m.pedir(m.romero, LAMPARA, 'salk');
  await m.accion(m.salk, sig.cuerpo.id, 'mandar');
  await m.accion(m.romero, sig.cuerpo.id, 'llego');
  assert.equal((await m.accion(m.dueno, sig.cuerpo.id, 'no-llego')).status, 409);
  assert.equal(m.suma(LAMPARA), base);
});

test('una pieza de Soledad pedida por una sucursal baja productos.stock', async () => {
  const m = await montar();
  const base = m.suma(PRODUCTO);
  const { cuerpo: { id } } = await m.pedir(m.salk, PRODUCTO, 'soledad');
  assert.deepEqual((await m.avisos(m.soledad)).map((x) => x.acciones), [['mandar', 'no-encuentro', 'no-mando']]);
  assert.equal((await m.accion(m.soledad, id, 'mandar')).status, 200);
  await m.esperar();
  assert.deepEqual([m.existencia('soledad', PRODUCTO), m.enCamino(PRODUCTO), m.suma(PRODUCTO)], [49, 1, base]);
  assert.equal((await m.accion(m.salk, id, 'llego')).status, 200);
  assert.deepEqual([m.existencia('soledad', PRODUCTO), m.existencia('salk', PRODUCTO), m.suma(PRODUCTO)], [49, 4, base]);
});

test('una pieza que viaja hacia Soledad: «Ya llegó» sube productos.stock; «no llegó» la regresa a la sucursal', async () => {
  const m = await montar();
  const base = m.suma(LAMPARA);
  const a = (await m.pedir(m.soledad, LAMPARA, 'salk')).cuerpo.id;
  await m.accion(m.salk, a, 'mandar');
  assert.equal((await m.accion(m.soledad, a, 'llego')).status, 200);
  assert.deepEqual([m.existencia('soledad', LAMPARA), m.existencia('salk', LAMPARA), m.suma(LAMPARA)], [1, 0, base]);
  const b = (await m.pedir(m.salk, LAMPARA, 'soledad')).cuerpo.id;
  await m.accion(m.soledad, b, 'mandar');
  assert.deepEqual([m.existencia('soledad', LAMPARA), m.suma(LAMPARA)], [0, base]);
  await m.accion(m.dueno, b, 'no-llego');
  assert.deepEqual([m.existencia('soledad', LAMPARA), m.existencia('salk', LAMPARA), m.suma(LAMPARA)], [1, 0, base], 'regresa al origen (Soledad)');
});

test('revendedora y terminal ajena: no crean solicitudes ni piden a nombre de otra tienda', async () => {
  const m = await montar();
  assert.equal(permiso('/api/traspasos', 'POST') !== 'cuenta', true);
  const rev = await m.pedir(m.yo(REVENDEDORA), LAMPARA, 'salk');
  assert.equal(rev.status, 403);
  const ajena = await m.pedir(m.romero, LAMPARA, 'salk', { destino: 'soledad' });
  assert.equal(ajena.status, 403);
  assert.equal((m.db.prepare('select count(*) as n from traspasos').get() as { n: number }).n, 0);
  // Gerencia sí puede escoger el destino.
  const g = await m.pedir(m.dueno, LAMPARA, 'salk', { destino: 'romero' });
  assert.deepEqual([g.status, g.cuerpo.destino], [201, 'romero']);
});

test('límites: la propia tienda, una pieza sin unidades, una pieza única de varias unidades y lo que solo se vende en Soledad', async () => {
  const m = await montar();
  assert.equal((await m.pedir(m.salk, LAMPARA, 'salk')).status, 400, 'a la propia tienda');
  assert.equal((await m.pedir(m.romero, LAMPARA, 'soledad')).status, 409, 'sin unidades en el origen');
  assert.equal((await m.pedir(m.romero, LAMPARA, 'salk', { cantidad: 2 })).status, 400, 'una pieza única va de una en una');
  assert.equal((await m.pedir(m.romero, LAMPARA, 'tienda-que-no-existe')).status, 400);
  assert.equal((await m.pedir(m.romero, LAMPARA, 'salk', { nota: 'x'.repeat(201) })).status, 400);
  m.db.prepare("update productos set propietario = 'fep' where id = ?").run(LAMPARA);
  assert.equal((await m.pedir(m.romero, LAMPARA, 'salk')).status, 409, 'FEP se vende solo en Soledad');
  assert.equal((m.db.prepare('select count(*) as n from traspasos').get() as { n: number }).n, 0);
});

test('genérico con varias unidades: se piden varias, se manda lo que hay y no más', async () => {
  const m = await montar();
  const base = m.suma(GENERICA);
  assert.equal((await m.pedir(m.romero, GENERICA, 'salk', { cantidad: 9 })).status, 409, 'más de lo que tiene el origen');
  const { cuerpo: { id } } = await m.pedir(m.romero, GENERICA, 'salk', { cantidad: 3 });
  // Salk vende 3 antes de mandar: le quedan 2 y la solicitud pide 3.
  const venta = await m.salk('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: GENERICA, cantidad: 3 }], forma_pago: 'efectivo', efectivo: 100000, caja: 'Salk 1' });
  assert.equal(venta.status, 201, JSON.stringify(venta.cuerpo));
  const r = await m.accion(m.salk, id, 'mandar');
  assert.equal(r.status, 409);
  assert.deepEqual([m.existencia('salk', GENERICA), m.enCamino(GENERICA)], [2, 0]);
  const dos = (await m.pedir(m.romero, GENERICA, 'salk', { cantidad: 2 })).cuerpo.id;
  assert.equal((await m.accion(m.salk, dos, 'mandar')).status, 200);
  assert.equal((await m.accion(m.romero, dos, 'llego')).status, 200);
  assert.deepEqual([m.existencia('salk', GENERICA), m.existencia('romero', GENERICA), m.suma(GENERICA)], [0, 2, base - 3]);
});

test('dos solicitudes iguales a la vez: queda una', async () => {
  const m = await montar();
  const [a, b] = await Promise.all([m.pedir(m.romero, LAMPARA, 'salk'), m.pedir(m.romero, LAMPARA, 'salk')]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  assert.equal((m.db.prepare("select count(*) as n from traspasos where estado = 'pedida'").get() as { n: number }).n, 1);
  // El mismo UUID dos veces a la vez: una sola fila y las dos respuestas dicen lo mismo.
  const id = crypto.randomUUID();
  const [c, d] = await Promise.all([m.pedir(m.salk, GENERICA, 'salk', { id }).catch(() => null), m.pedir(m.soledad, GENERICA, 'salk', { id })]);
  assert.ok(c === null || c.status >= 400);
  assert.equal([c?.status, d.status].filter((s) => s === 201).length, 1);
  assert.equal((m.db.prepare('select count(*) as n from traspasos where id = ?').get(id) as { n: number }).n, 1);
});

test('dos cajas tocan «Ya la mandé» a la vez: la unidad sale una sola vez', async () => {
  const m = await montar();
  const base = m.suma(GENERICA);
  const id = (await m.pedir(m.romero, GENERICA, 'salk', { cantidad: 2 })).cuerpo.id;
  const [a, b] = await Promise.all([m.accion(m.salk, id, 'mandar'), m.accion(m.salk, id, 'mandar')]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal([a, b].filter((r) => r.cuerpo.ya_estaba).length, 1);
  assert.deepEqual([m.existencia('salk', GENERICA), m.enCamino(GENERICA), m.suma(GENERICA)], [3, 2, base]);
  assert.equal((m.db.prepare('select count(*) as n from bultos').get() as { n: number }).n, 1);
});

test('si la caja de Romero la escanea con «recibir pieza» (#982), la solicitud queda recibida y no se suma dos veces', async () => {
  const m = await montar();
  const base = m.suma(LAMPARA);
  const { cuerpo: { id } } = await m.pedir(m.romero, LAMPARA, 'salk');
  await m.accion(m.salk, id, 'mandar');
  const escaneo = await m.romero('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo: 'ED-000002' });
  assert.equal(escaneo.status, 201, JSON.stringify(escaneo.cuerpo));
  assert.deepEqual([m.existencia('romero', LAMPARA), m.suma(LAMPARA)], [1, base]);
  const otra = await m.accion(m.romero, id, 'llego');
  assert.deepEqual([otra.status, otra.cuerpo.situacion, otra.cuerpo.ya_estaba], [200, 'recibida', true]);
  assert.deepEqual([m.existencia('romero', LAMPARA), m.suma(LAMPARA)], [1, base]);
});

test('los demás bultos conservan su regla: un bulto cerrado que no es de un traspaso no pasa a cancelado', async () => {
  const m = await montar();
  const { cuerpo: { id } } = await m.pedir(m.romero, LAMPARA, 'salk');
  await m.accion(m.salk, id, 'mandar');
  const otro = crypto.randomUUID();
  m.db.prepare(`insert into bultos (id, folio, origen, destino, estado, creado_por, creado_en, transicion) values (?, 'BU-ZZZZ2', 'soledad', 'salk', 'abierto', 'x', '', '')`).run(otro);
  m.db.prepare(`insert into bulto_lineas (id, bulto_id, producto_id, cantidad, creado_por, creado_en) values (?, ?, ?, 1, 'x', '')`).run(crypto.randomUUID(), otro, PRODUCTO);
  m.db.prepare(`update bultos set estado = 'cerrado', transicion = 'otro' where id = ?`).run(otro);
  assert.throws(() => m.db.prepare(`update bultos set estado = 'cancelado' where id = ?`).run(otro), /transicion de bulto invalida/);
});
