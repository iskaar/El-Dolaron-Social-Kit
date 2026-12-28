// node --test src/revendedoras.test.ts
// Revendedoras externas (Issue #575): rol propio, apartado de 48 h sin anticipo, pago solo por la tienda,
// privacidad entre ellas y reporte. SQLite real con todas las migraciones, detras del fetch del Worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { tienda, DUENO, PRODUCTO, datosTransferencia } from './prueba-d1.ts';
import { permiso, puede, esDeCaja, ROL_POR_OMISION, type Rol } from './cuentas.ts';
import { vencerPedidos } from './pedidos.ts';
import { inicioMesTienda, comisionMes } from '../public/vender.js';
import { comisionDelMes, calendario } from './tablero-comun.ts';

const ANA = 'ana@revende.mx';
const BETY = 'bety@revende.mx';
const CAJERO = 'caja@prueba.mx';

let consecutivo = 5000;
/** Pieza lista para /api/vender (foto, analisis, etiqueta) y para apartar. */
function pieza(db: DatabaseSync, cambios: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  const fila = { id, codigo: `ED-${String(++consecutivo).padStart(6, '0')}`, nombre: "Blusa de algodón", categoria: 'ropa', talla: 'M',
    marca: 'Target', precio: 20000, precio_lista: 30000, estado_analisis: 'listo', estado_fisico: 'nuevo', stock: 1, sin_inventario: 0,
    destino: 'etiqueta', foto_key: `fotos/${id}.jpg`, propietario: 'dolaron', semana_ingreso: 'S43',
    creado_en: new Date().toISOString(), actualizado_en: new Date().toISOString(), ...cambios };
  db.prepare(`insert into productos (${Object.keys(fila).join(',')}) values (${Object.keys(fila).map(() => '?').join(',')})`).run(...Object.values(fila) as never[]);
  return fila;
}
function cuenta(db: DatabaseSync, correo: string, roles: string, nombre = correo.split('@')[0]) {
  db.prepare("insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, ?, ?, 1, ?, '', '')")
    .run(correo, nombre, roles, roles.includes('computadora') ? 'soledad' : '');   // R2 de #793
}
const stockDe = (db: DatabaseSync, id: string) => (db.prepare('select stock from productos where id = ?').get(id) as { stock: number }).stock;
const comoUsuario = (env: Env, correo: string) => { (env as unknown as Record<string, string>).DEV_USUARIO = correo; };

type Tienda = ReturnType<typeof tienda>;
const mundo = () => {
  const t = tienda();
  cuenta(t.db, ANA, 'revendedora', 'Ana R.');
  cuenta(t.db, BETY, 'revendedora', 'Bety R.');
  cuenta(t.db, CAJERO, 'cajero', 'Marta');
  return t;
};
const apartar = (t: Tienda, productos: string[], extra: Record<string, unknown> = {}) => {
  const cuerpo = { id: crypto.randomUUID(), lineas: productos.map((producto_id) => ({ producto_id, cantidad: 1 })),
    cliente: 'Carla', telefono: '4441234567', entrega: 'tienda', ...extra };
  return t.pedir('/api/vender/apartar', cuerpo).then((r) => ({ ...r, id: cuerpo.id as string }));
};
const abonar = (t: Tienda, folio: number, importe: number, extra: Record<string, unknown> = {}) =>
  t.pedir(`/api/pedidos/${folio}/abonos`, { id: crypto.randomUUID(), importe, forma_pago: 'efectivo', caja: 'Caja 1',
    ...(extra.forma_pago === 'transferencia' && !('clave_rastreo' in extra) ? datosTransferencia(importe) : {}), ...extra });
const cobrar = (t: Tienda, pedido: { id: string }, productoId: string, anticipo: number, efectivo: number, extra: Record<string, unknown> = {}) =>
  t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: productoId, cantidad: 1 }], forma_pago: 'efectivo', efectivo,
    caja: 'Caja 1', pedido_id: pedido.id, anticipo, ...extra });
const fila = (db: DatabaseSync, sql: string, ...args: unknown[]) => db.prepare(sql).get(...args as never[]) as Record<string, any>;

test('#1261: al guardar la venta y en «Mis ventas» llegan los datos de pago del portal (null sin configurar)', async () => {
  const t = mundo();
  comoUsuario(t.env, ANA);
  const env = t.env as unknown as Record<string, string | undefined>;
  env.PORTAL_DATOS_PAGO = ' Banco de prueba\nTitular de prueba ';
  const r = await apartar(t, [pieza(t.db).id]);
  assert.equal(r.cuerpo.datos_pago, 'Banco de prueba\nTitular de prueba');
  assert.ok(r.cuerpo.pedido.folio);
  assert.equal((await t.pedir('/api/vender/mios', undefined, 'GET')).cuerpo.datos_pago, 'Banco de prueba\nTitular de prueba');
  delete env.PORTAL_DATOS_PAGO;
  assert.equal((await apartar(t, [pieza(t.db).id])).cuerpo.datos_pago, null);
  assert.equal((await t.pedir('/api/vender/mios', undefined, 'GET')).cuerpo.datos_pago, null);
});

/* ---------- permisos ---------- */

test('el rol existe, /cuentas lo ofrece y no es el de omision', async () => {
  const t = mundo();
  const lista = (await t.pedir('/api/cuentas', undefined, 'GET')).cuerpo;
  assert.ok(lista.roles.includes('revendedora'));
  assert.notEqual(ROL_POR_OMISION, 'revendedora');
  t.db.close();
});

test('la revendedora abre /vender y lo suyo; todo lo demas de la tienda le da 403 o la manda a sin-acceso', async () => {
  const t = mundo();
  const p = pieza(t.db);
  comoUsuario(t.env, ANA);
  for (const ruta of ['/api/vender', '/api/interesados', '/api/vender/mios', `/api/foto/${p.id}`, `/api/recortes/${p.id}/imagen`]) {
    const r = await t.pedir(ruta, undefined, 'GET');
    assert.notEqual(r.status, 403, ruta);
    assert.notEqual(r.status, 401, ruta);
  }
  for (const [ruta, metodo] of [
    ['/api/ventas', 'GET'], ['/api/ventas', 'POST'], ['/api/cortes', 'GET'], ['/api/cortes', 'POST'], ['/api/retiros', 'POST'],
    ['/api/pedidos', 'GET'], ['/api/pedidos', 'POST'], ['/api/pedidos/1', 'GET'], ['/api/pedidos/1/abonos', 'POST'], ['/api/pedidos/1/cancelar', 'POST'],
    ['/api/pedidos/1/piezas', 'POST'], ['/api/cuentas', 'GET'], ['/api/cuentas', 'PUT'], ['/api/reportes', 'GET'], ['/api/catalogo', 'GET'],
    ['/api/cajon', 'POST'], ['/api/descuentos', 'POST'], ['/api/avisos', 'GET'], ['/api/socios', 'GET'], ['/api/conteo', 'GET'],
    ['/api/impresiones', 'GET'], ['/api/piezas', 'GET'], ['/api/borradores', 'GET'], ['/api/nomina/entrada', 'POST'],
  ] as const) {
    const r = await t.pedir(ruta, metodo === 'GET' ? undefined : {}, metodo);
    assert.equal(r.status, 403, `${metodo} ${ruta}`);
  }
  // Las pantallas de la tienda no se abren: el servidor la manda a sin-acceso, y `/` a su unica pantalla.
  for (const ruta of ['/caja', '/pedidos', '/avisos', '/reportes', '/cuentas', '/socios', '/tarjeta-bandas']) {
    const r = await t.pedir(ruta, undefined, 'GET');
    assert.equal(r.status, 302, ruta);
    assert.match(r.ubicacion ?? '', /\/sin-acceso/, ruta);
  }
  for (const ruta of ['/', '/index', '/index.html']) {
    const r = await t.pedir(ruta, undefined, 'GET');
    assert.equal(r.status, 302, ruta);
    assert.equal(new URL(r.ubicacion!).pathname, '/vender', ruta);
  }
  t.db.close();
});

test('permiso(): la revendedora solo entra a las reglas de /vender; sus rutas nuevas y el PIN de la computadora', () => {
  const ana = { correo: ANA, nombre: '', caja: '', activo: true, editar_inventario: false, roles: ['revendedora'] as Rol[] };
  const abiertas: [string, string][] = [['/vender', 'GET'], ['/vender.js', 'GET'], ['/api/vender', 'GET'], ['/api/interesados', 'GET'],
    ['/api/interesados', 'POST'], ['/api/interesados/x', 'PATCH'], ['/api/foto/x', 'GET'], ['/api/recortes/x/imagen', 'GET'],
    ['/api/vender/apartar', 'POST'], ['/api/vender/mios', 'GET'], ['/api/vender/apartados/12/cancelar', 'POST']];
  for (const [ruta, metodo] of abiertas) assert.equal(puede(ana, permiso(ruta, metodo)), true, `${metodo} ${ruta}`);
  // Solo lectura de fotos: escribir en /api/foto o aprobar un recorte no es suyo.
  for (const [ruta, metodo] of [['/api/foto/x', 'PUT'], ['/api/recortes/x/aprobar', 'POST'], ['/api/vender/otra', 'GET'], ['/', 'GET'], ['/caja', 'GET'], ['/pedidos', 'GET']])
    assert.equal(puede(ana, permiso(ruta, metodo)), false, `${metodo} ${ruta}`);
  // La computadora de caja sigue necesitando el PIN en /vender y sus API: esDeCaja no puede perder esas reglas.
  for (const [ruta, metodo] of [['/vender', 'GET'], ['/vender.js', 'GET'], ['/api/vender', 'GET'], ['/api/interesados', 'GET'],
    ['/api/vender/apartar', 'POST'], ['/api/vender/mios', 'GET'], ['/api/vender/apartados/3/cancelar', 'POST']])
    assert.equal(esDeCaja(permiso(ruta, metodo)), true, `${metodo} ${ruta}`);
});

test('regresion: la computadora sin PIN recibe 401 pin:true en /api/vender* y /api/interesados*', async () => {
  const t = mundo();
  cuenta(t.db, 'pc@prueba.mx', 'computadora');
  comoUsuario(t.env, 'pc@prueba.mx');
  for (const [ruta, metodo] of [['/api/vender', 'GET'], ['/api/interesados', 'GET'], ['/api/vender/mios', 'GET']] as const) {
    const r = await t.pedir(ruta, undefined, metodo);
    assert.equal(r.status, 401, ruta);
    assert.equal(r.cuerpo.pin, true, ruta);
  }
  const r = await t.pedir('/api/vender/apartar', {});
  assert.equal(r.status, 401);
  assert.equal(r.cuerpo.pin, true);
  t.db.close();
});

test('el apartado sin anticipo es solo de la revendedora: cajero, dueno y computadora con PIN reciben 403 y no se aparta nada', async () => {
  const t = mundo();
  const p = pieza(t.db);
  for (const correo of [CAJERO, DUENO]) {
    comoUsuario(t.env, correo);
    const r = await apartar(t, [p.id]);
    assert.equal(r.status, 403, correo);
    assert.equal((await t.pedir('/api/vender/mios', undefined, 'GET')).status, 403, correo);
    assert.equal((await t.pedir('/api/vender/apartados/1/cancelar', {})).status, 403, correo);
  }
  // Quien tiene revendedora Y cajero es personal: conserva el flujo de la tienda (con anticipo).
  cuenta(t.db, 'doble@prueba.mx', 'cajero,revendedora');
  comoUsuario(t.env, 'doble@prueba.mx');
  assert.equal((await apartar(t, [p.id])).status, 403);
  assert.equal(stockDe(t.db, p.id as string), 1);
  assert.equal((t.db.prepare('select count(*) as n from pedidos').get() as any).n, 0);
  t.db.close();
});

/* ---------- apartar ---------- */

test('apartar como revendedora: stock -1 una vez, sin dinero, 48 h, y el reintento con el mismo UUID no repite', async () => {
  const t = mundo();
  const p = pieza(t.db);
  comoUsuario(t.env, ANA);
  const r = await apartar(t, [p.id as string]);
  await t.esperar();
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const ped = r.cuerpo.pedido;
  assert.equal(ped.vendedora, ANA);
  assert.equal(ped.estado, 'apartado');
  assert.equal(ped.anticipo, 0);
  assert.equal(ped.saldo, 0);
  assert.equal(ped.caja, '');
  assert.equal(ped.entrega, 'tienda');
  assert.equal(ped.envio, 0);
  assert.equal(ped.faltante, 20000);
  assert.equal(ped.liquidado_en, null);
  const horas = (Date.parse(ped.vence_en) - Date.parse(ped.creado_en)) / 3_600_000;
  assert.ok(Math.abs(horas - 48) < 0.01, `${horas} h`);
  const meses = (Date.parse(ped.saldo_vence_en) - Date.parse(ped.vence_en)) / 86_400_000;
  assert.ok(meses >= 28 && meses <= 31, `${meses} d`);
  assert.equal(stockDe(t.db, p.id as string), 0);
  // sin movimientos ni ventas: no entro dinero
  assert.equal((t.db.prepare('select count(*) as n from pedido_movimientos').get() as any).n, 0);
  assert.equal((t.db.prepare('select count(*) as n from ventas').get() as any).n, 0);

  const otra = await t.pedir('/api/vender/apartar', { id: r.id, lineas: [{ producto_id: p.id, cantidad: 1 }], cliente: 'Carla', telefono: '4441234567', entrega: 'tienda' });
  assert.equal(otra.status, 200);
  assert.equal(otra.cuerpo.pedido.folio, ped.folio);
  assert.equal(stockDe(t.db, p.id as string), 0);
  assert.equal((t.db.prepare('select count(*) as n from pedidos').get() as any).n, 1);

  // El cuerpo no decide el dinero: anticipo, forma de pago y caja se ignoran.
  const q = pieza(t.db);
  const manipulado = await apartar(t, [q.id as string], { anticipo: 99999, forma_pago: 'efectivo', caja: 'Caja 2', saldo: 5 });
  assert.equal(manipulado.status, 201);
  assert.deepEqual([manipulado.cuerpo.pedido.anticipo, manipulado.cuerpo.pedido.saldo, manipulado.cuerpo.pedido.caja, manipulado.cuerpo.pedido.forma_pago],
    [0, 0, '', 'transferencia']);

  // Otra revendedora no puede leer ni repetir el pedido de Ana con su UUID.
  comoUsuario(t.env, BETY);
  const robo = await t.pedir('/api/vender/apartar', { id: r.id, lineas: [{ producto_id: p.id, cantidad: 1 }], cliente: 'X', telefono: '4441234567', entrega: 'tienda' });
  assert.equal(robo.status, 409);
  assert.equal(robo.cuerpo.pedido, undefined);
  t.db.close();
});

test('dos revendedoras por la misma pieza unica: una gana, la otra recibe 409 y el stock no baja de cero', async () => {
  const t = mundo();
  const p = pieza(t.db);
  comoUsuario(t.env, ANA);
  assert.equal((await apartar(t, [p.id as string])).status, 201);
  comoUsuario(t.env, BETY);
  const r = await apartar(t, [p.id as string]);
  assert.equal(r.status, 409);
  assert.match(r.cuerpo.error, /ya no está disponible/);
  assert.equal(stockDe(t.db, p.id as string), 0);
  assert.equal((t.db.prepare('select count(*) as n from pedidos').get() as any).n, 1);
  // la pieza apartada ya no sale en /api/vender
  assert.equal((await t.pedir('/api/vender', undefined, 'GET')).cuerpo.piezas.length, 0);
  t.db.close();
});

test('piezas de FEP, sin etiqueta o sin inventario se rechazan sin tocar existencias', async () => {
  const t = mundo();
  comoUsuario(t.env, ANA);
  const fep = pieza(t.db, { propietario: 'fep' });
  const sinCodigo = pieza(t.db, { codigo: null });
  const banda = pieza(t.db, { sin_inventario: 1 });
  for (const p of [fep, sinCodigo, banda]) {
    const r = await apartar(t, [p.id as string]);
    assert.equal(r.status, 400, JSON.stringify(r.cuerpo));
    assert.equal(stockDe(t.db, p.id as string), 1);
  }
  // una linea buena con una de FEP: no se aparta ni la buena
  const buena = pieza(t.db);
  assert.equal((await apartar(t, [buena.id as string, fep.id as string])).status, 400);
  assert.equal(stockDe(t.db, buena.id as string), 1);
  assert.equal((await apartar(t, [])).status, 400);
  assert.equal((await apartar(t, [buena.id as string], { telefono: '123' })).status, 400);
  assert.equal((await apartar(t, [buena.id as string], { cliente: ' ' })).status, 400);
  assert.equal((await apartar(t, [buena.id as string], { entrega: 'domicilio' })).status, 400);
  assert.equal((t.db.prepare('select count(*) as n from pedidos').get() as any).n, 0);
  t.db.close();
});

test('tope de 10 piezas apartadas abiertas por revendedora; cancelar una libera lugar y las demas no se afectan', async () => {
  const t = mundo();
  const piezas = Array.from({ length: 12 }, () => pieza(t.db).id as string);
  comoUsuario(t.env, ANA);
  const primeras = await apartar(t, piezas.slice(0, 6));
  assert.equal(primeras.status, 201, JSON.stringify(primeras.cuerpo));
  assert.equal((await apartar(t, piezas.slice(6, 10))).status, 201);
  const de_mas = await apartar(t, [piezas[10]]);
  assert.equal(de_mas.status, 409);
  assert.match(de_mas.cuerpo.error, /Máximo 10/);
  assert.equal(stockDe(t.db, piezas[10]), 1);
  // Bety tiene su propio tope
  comoUsuario(t.env, BETY);
  assert.equal((await apartar(t, [piezas[10]])).status, 201);
  // Ana cancela el pedido de 6 y ya cabe otra
  comoUsuario(t.env, ANA);
  assert.equal((await t.pedir(`/api/vender/apartados/${primeras.cuerpo.pedido.folio}/cancelar`, {})).status, 200);
  assert.equal((await apartar(t, [piezas[11]])).status, 201);
  // Con el pago registrado, el pedido ya no cuenta para el tope
  assert.equal((await apartar(t, Array.from({ length: 5 }, () => pieza(t.db).id as string))).status, 201);   // 10 sin pago
  const extra = pieza(t.db).id as string;
  assert.equal((await apartar(t, [extra])).status, 409);
  const ultimo = fila(t.db, "select folio from pedidos where vendedora = ? and estado = 'apartado' order by folio desc limit 1", ANA);
  comoUsuario(t.env, DUENO);
  assert.equal((await t.pedir(`/api/pedidos/${ultimo.folio}/abonos`, { id: crypto.randomUUID(), importe: 1000, forma_pago: 'efectivo', caja: 'Caja 1' })).status, 200);
  comoUsuario(t.env, ANA);
  assert.equal((await apartar(t, [extra])).status, 201);
  t.db.close();
});

test('envio de revendedora: costo de envio, sin cobrar paquete ni emitir ticket, y se liquida con abonos del personal', async () => {
  const t = mundo();
  comoUsuario(t.env, ANA);
  // PRODUCTO vale $250: envio $99
  const r = await apartar(t, [PRODUCTO], { entrega: 'envio' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const ped = r.cuerpo.pedido;
  assert.equal(ped.envio, 9900);
  assert.equal(ped.saldo, 0);
  assert.equal(ped.faltante, 34900);
  assert.equal(ped.liquidado_en, null);
  assert.equal(fila(t.db, 'select stock from productos where id = ?', PRODUCTO).stock, 49);
  assert.equal((t.db.prepare('select count(*) as n from ventas').get() as any).n, 0);

  // El personal registra el dinero: abonos que extienden el plazo y, al completar, liquidan el paquete.
  comoUsuario(t.env, DUENO);
  const a1 = await abonar(t, ped.folio, 10000, { forma_pago: 'transferencia' });
  assert.equal(a1.status, 200, JSON.stringify(a1.cuerpo));
  assert.equal(a1.cuerpo.faltante, 24900);
  assert.equal(a1.cuerpo.liquidado_en, null);
  const a2 = await abonar(t, ped.folio, 24900, { forma_pago: 'transferencia' });
  assert.equal(a2.status, 200, JSON.stringify(a2.cuerpo));
  assert.ok(a2.cuerpo.liquidado_en);
  const cerrado = fila(t.db, 'select estado, saldo, venta_id, liquidado_en from pedidos where id = ?', ped.id);
  assert.equal(cerrado.estado, 'vendido');
  assert.ok(cerrado.venta_id);
  assert.equal(fila(t.db, 'select stock from productos where id = ?', PRODUCTO).stock, 49);   // sin segundo descuento
  assert.equal(fila(t.db, 'select total from ventas where id = ?', cerrado.venta_id).total, 34900);
  t.db.close();
});

/* ---------- vencimiento y cancelacion ---------- */

test('a las 48 h el cron devuelve la pieza una sola vez; antes no la toca', async () => {
  const t = mundo();
  const p = pieza(t.db);
  comoUsuario(t.env, ANA);
  const r = await apartar(t, [p.id as string]);
  assert.equal(stockDe(t.db, p.id as string), 0);
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 47 * 3_600_000)), 0);
  assert.equal(stockDe(t.db, p.id as string), 0);
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 49 * 3_600_000)), 1);
  assert.equal(stockDe(t.db, p.id as string), 1);
  assert.equal(await vencerPedidos(t.env, new Date(Date.now() + 50 * 3_600_000)), 0);
  assert.equal(stockDe(t.db, p.id as string), 1);
  assert.equal(fila(t.db, 'select estado from pedidos where id = ?', r.id).estado, 'vencido');
  // vuelve a la lista de piezas
  assert.equal((await t.pedir('/api/vender', undefined, 'GET')).cuerpo.piezas.length, 1);
  t.db.close();
});

test('cancelar: solo lo propio, solo apartado sin pago; dos veces devuelve la existencia una vez', async () => {
  const t = mundo();
  const p = pieza(t.db);
  const q = pieza(t.db);
  comoUsuario(t.env, ANA);
  const suyo = await apartar(t, [p.id as string]);
  const folio = suyo.cuerpo.pedido.folio;
  // otra revendedora y un pedido de la tienda: 404, sin tocar nada
  comoUsuario(t.env, BETY);
  assert.equal((await t.pedir(`/api/vender/apartados/${folio}/cancelar`, {})).status, 404);
  comoUsuario(t.env, DUENO);
  const deTienda = await t.pedir('/api/pedidos', { id: crypto.randomUUID(), lineas: [{ producto_id: q.id, cantidad: 1 }], cliente: 'Z',
    telefono: '4441234567', entrega: 'tienda', anticipo: 10000, forma_pago: 'efectivo', caja: 'Caja 1' });
  assert.equal(deTienda.status, 201);
  comoUsuario(t.env, ANA);
  assert.equal((await t.pedir(`/api/vender/apartados/${deTienda.cuerpo.pedido.folio}/cancelar`, {})).status, 404);
  assert.equal(stockDe(t.db, p.id as string), 0);
  assert.equal(stockDe(t.db, q.id as string), 0);

  assert.equal((await t.pedir(`/api/vender/apartados/${folio}/cancelar`, {})).status, 200);
  assert.equal(stockDe(t.db, p.id as string), 1);
  const otra = await t.pedir(`/api/vender/apartados/${folio}/cancelar`, {});
  assert.equal(otra.status, 409);
  assert.equal(stockDe(t.db, p.id as string), 1);
  assert.equal(fila(t.db, 'select estado from pedidos where id = ?', suyo.id).estado, 'cancelado');
  assert.equal((await t.pedir('/api/vender/apartados/999/cancelar', {})).status, 404);
  assert.equal((await t.pedir('/api/vender/apartados/1/cancelar', undefined, 'GET')).status, 405);

  // con un abono de la tienda ya no cancela ella: solo el personal
  const r = pieza(t.db);
  const pagado = await apartar(t, [r.id as string]);
  comoUsuario(t.env, DUENO);
  assert.equal((await abonar(t, pagado.cuerpo.pedido.folio, 5000)).status, 200);
  comoUsuario(t.env, ANA);
  const negado = await t.pedir(`/api/vender/apartados/${pagado.cuerpo.pedido.folio}/cancelar`, {});
  assert.equal(negado.status, 409);
  assert.equal(stockDe(t.db, r.id as string), 0);
  assert.equal(fila(t.db, 'select estado from pedidos where id = ?', pagado.id).estado, 'apartado');
  t.db.close();
});

test('si el personal registra un pago entre la lectura y el batch de cancelar, la condicion en SQL lo detiene', async () => {
  const t = mundo();
  const p = pieza(t.db);
  comoUsuario(t.env, ANA);
  const r = await apartar(t, [p.id as string]);
  const batch = t.env.DB.batch.bind(t.env.DB);
  t.env.DB.batch = (async (sentencias: D1PreparedStatement[]) => {
    t.db.prepare('update pedidos set saldo = 5000 where id = ?').run(r.id);   // llego un abono despues de la lectura
    return batch(sentencias);
  }) as typeof t.env.DB.batch;
  const cancelar = await t.pedir(`/api/vender/apartados/${r.cuerpo.pedido.folio}/cancelar`, {});
  assert.equal(cancelar.status, 409);
  assert.equal(stockDe(t.db, p.id as string), 0);
  assert.equal(fila(t.db, 'select estado from pedidos where id = ?', r.id).estado, 'apartado');
  t.db.close();
});

test('/api/vender/mios: solo los suyos, lo de hoy y el mes en curso, con estado, plazo y lineas; lo cerrado en otro mes se pide por mes (#1001)', async () => {
  const t = mundo();
  const [a, b, c] = [pieza(t.db), pieza(t.db), pieza(t.db)];
  comoUsuario(t.env, ANA);
  const suyo = await apartar(t, [a.id as string], { cliente: 'Carla' });
  const viejo = await apartar(t, [b.id as string]);
  // Se apartó y se venció hace 70 días: ya no es de este mes.
  const hace70 = new Date(Date.now() - 70 * 86_400_000).toISOString();
  t.db.prepare("update pedidos set creado_en = ?, actualizado_en = ?, estado = 'vencido' where id = ?").run(hace70, hace70, viejo.id);
  comoUsuario(t.env, BETY);
  await apartar(t, [c.id as string], { cliente: 'Secreta' });
  comoUsuario(t.env, ANA);
  const r = await t.pedir('/api/vender/mios', undefined, 'GET');
  assert.equal(r.status, 200);
  assert.equal(r.cuerpo.pedidos.length, 1);
  const m = r.cuerpo.pedidos[0];
  assert.equal(m.folio, suyo.cuerpo.pedido.folio);
  assert.equal(m.estado, 'apartado');
  assert.equal(m.cliente, 'Carla');
  assert.equal(m.entrega, 'tienda');
  assert.equal(m.subtotal, 20000);
  assert.equal(m.cancelable, true);
  assert.equal(m.liquidado_en, null);
  assert.equal(m.lineas[0].codigo, a.codigo);
  assert.equal(m.vence_en, suyo.cuerpo.pedido.vence_en);
  assert.ok(!JSON.stringify(r.cuerpo).includes('Secreta'));
  // El historial ya no se corta a 60 días: la vencida de hace 70 sale al pedir su mes, y solo ella.
  const deEseMes = await t.pedir(`/api/vender/mios?mes=${inicioMesTienda(Date.parse(hace70)).slice(0, 7)}`, undefined, 'GET');
  assert.equal(deEseMes.status, 200);
  assert.deepEqual(deEseMes.cuerpo.pedidos.map((p: any) => [p.folio, p.estado, p.actualizado_en]), [[viejo.cuerpo.pedido.folio, 'vencido', hace70]]);
  t.db.close();
});

/* ---------- ganancia por escalones del mes (#997) ---------- */

test('#997 /api/vender/mios: la ganancia sale de lo que la tienda ya cobró en el mes, también lo que se recoge en tienda (sin liquidado_en)', async () => {
  const t = mundo();
  const [a, b, c, d] = [pieza(t.db), pieza(t.db, { precio: 30000 }), pieza(t.db), pieza(t.db, { precio: 50000 })];
  comoUsuario(t.env, ANA);
  const recoge = (await apartar(t, [a.id as string])).cuerpo.pedido;                       // $200, la recoge en tienda
  const envio = (await apartar(t, [b.id as string], { entrega: 'envio' })).cuerpo.pedido;  // $300 + $99 de envío
  const abierto = (await apartar(t, [c.id as string])).cuerpo.pedido;                      // sigue apartado: no gana todavía
  comoUsuario(t.env, BETY);
  const deBety = (await apartar(t, [d.id as string])).cuerpo.pedido;                       // $500 de otra revendedora

  comoUsuario(t.env, DUENO);
  assert.equal((await cobrar(t, recoge, a.id as string, 0, 20000)).status, 201);
  assert.equal((await abonar(t, envio.folio, 39900, { forma_pago: 'transferencia' })).status, 200);
  assert.equal((await cobrar(t, deBety, d.id as string, 0, 50000)).status, 201);
  // Lo que se recoge se cobra en caja y no lleva liquidado_en: la fecha de cobro es la de su ticket.
  assert.equal(fila(t.db, 'select liquidado_en from pedidos where id = ?', recoge.id).liquidado_en, null);

  comoUsuario(t.env, ANA);
  const r = await t.pedir('/api/vender/mios', undefined, 'GET');
  assert.equal(r.status, 200);
  const de = (folio: number) => r.cuerpo.pedidos.find((p: any) => p.folio === folio);
  // $200 + $300 de piezas; el envío de $99 no cuenta y lo de Bety tampoco. Todo al 7 %: $14 + $21.
  assert.deepEqual(r.cuerpo.ganancia, { mes: 50000, semana: 3500 });
  assert.equal(de(recoge.folio).estado, 'vendido');
  assert.equal(de(recoge.folio).ganancia, 1400);
  assert.equal(de(envio.folio).ganancia, 2100);
  assert.equal(de(abierto.folio).ganancia, null);
  assert.ok(r.cuerpo.pedidos.every((p: any) => p.folio !== deBety.folio));

  // Un ticket cancelado deja de contar: ni en el mes ni en esa venta.
  t.db.prepare('update ventas set cancelada = 1 where pedido_id = ?').run(recoge.id);
  const sin = (await t.pedir('/api/vender/mios', undefined, 'GET')).cuerpo;
  assert.deepEqual(sin.ganancia, { mes: 30000, semana: 2100 });
  assert.equal(sin.pedidos.find((p: any) => p.folio === recoge.folio).ganancia, null);

  comoUsuario(t.env, BETY);
  assert.deepEqual((await t.pedir('/api/vender/mios', undefined, 'GET')).cuerpo.ganancia, { mes: 50000, semana: 3500 });
  t.db.close();
});

test('#997 /api/vender/mios: cada venta gana la diferencia del acumulado de su mes; cuenta todo lo cobrado aunque no quepa en la lista, y el mes pasado no suma', async () => {
  const t = mundo();
  const grande = pieza(t.db, { precio: 4_990_000 });   // $49,900: deja el mes a $100 del segundo escalón
  const [chica, vieja, pasada] = [pieza(t.db), pieza(t.db, { precio: 1_000_000 }), pieza(t.db, { precio: 2_000_000 })];
  comoUsuario(t.env, ANA);
  const pedidos = [];
  for (const p of [grande, chica, vieja, pasada]) pedidos.push((await apartar(t, [p.id as string])).cuerpo.pedido);
  const [pGrande, pChica, pVieja, pPasada] = pedidos;
  comoUsuario(t.env, DUENO);
  for (const [ped, p] of [[pGrande, grande], [pChica, chica], [pVieja, vieja], [pPasada, pasada]] as const)
    assert.equal((await cobrar(t, ped, p.id as string, 0, p.precio as number)).status, 201);
  const ahora = Date.now();
  const mover = (ped: { id: string }, ms: number) => t.db.prepare('update ventas set creado_en = ? where pedido_id = ?').run(new Date(ms).toISOString(), ped.id);
  // Las tres de este mes se cobraron en ese orden (en el mismo instante desempata el folio): grande, chica y vieja.
  // Se apartó hace 70 días pero la tienda la cobró ahora: cuenta en este mes y sale en la lista (#1001: la fecha es la del ticket). $10,000 ya en 9 %.
  t.db.prepare('update pedidos set creado_en = ? where id = ?').run(new Date(ahora - 70 * 86_400_000).toISOString(), pVieja.id);
  // Cobrada hace 40 días: es de otro mes y no es de esta semana. No mueve el acumulado de este mes.
  mover(pPasada, ahora - 40 * 86_400_000);

  comoUsuario(t.env, ANA);
  const r = (await t.pedir('/api/vender/mios', undefined, 'GET')).cuerpo;
  const de = (folio: number) => r.pedidos.find((p: any) => p.folio === folio);
  assert.equal(de(pVieja.folio).ganancia, 90_000);     // 9 % de $10,000
  assert.equal(r.ganancia.mes, 4_990_000 + 20_000 + 1_000_000);
  assert.equal(de(pGrande.folio).ganancia, 349_300);   // 7 % de $49,900
  assert.equal(de(pChica.folio).ganancia, 1_600);      // $100 al 7 % + $100 al 9 %: con 10 % parejo eran $20
  // La cobrada hace 40 días es una venta de ese mes (#1001: cada venta sale en el mes de su cobro): ahí está, con 7 % de $20,000.
  assert.equal(de(pPasada.folio), undefined);
  const pasado = (await t.pedir(`/api/vender/mios?mes=${inicioMesTienda(ahora - 40 * 86_400_000).slice(0, 7)}`, undefined, 'GET')).cuerpo;
  assert.deepEqual(pasado.pedidos.map((p: any) => [p.folio, p.ganancia]), [[pPasada.folio, 140_000]]);
  assert.deepEqual([pasado.vista.cobrado, pasado.vista.ganado], [2_000_000, 140_000]);
  // Lo que se paga el lunes: comisión del acumulado del mes ($60,100) = $3,500 + 9 % de $10,100.
  assert.equal(r.ganancia.semana, 350_000 + 90_900);
  t.db.close();
});

/* ---------- pago del personal ---------- */

test('abono del personal a un apartado de revendedora: entra al corte de su caja, es idempotente y extiende el plazo', async () => {
  const t = mundo();
  const p = pieza(t.db, { precio: 30000 });
  comoUsuario(t.env, ANA);
  const r = await apartar(t, [p.id as string]);
  const ped = r.cuerpo.pedido;
  comoUsuario(t.env, DUENO);

  const id = crypto.randomUUID();
  const cuerpo = { id, importe: 12000, forma_pago: 'efectivo', caja: 'Caja 1' };
  const a = await t.pedir(`/api/pedidos/${ped.folio}/abonos`, cuerpo);
  assert.equal(a.status, 200, JSON.stringify(a.cuerpo));
  assert.equal(a.cuerpo.saldo, 12000);
  assert.equal(a.cuerpo.faltante, 18000);
  assert.equal(a.cuerpo.liquidado_en, null);
  const despues = fila(t.db, 'select estado, saldo, anticipo, vence_en, saldo_vence_en, venta_id, revision from pedidos where id = ?', ped.id);
  assert.equal(despues.estado, 'apartado');
  assert.equal(despues.saldo, 12000);
  assert.equal(despues.anticipo, 0);   // sigue siendo un apartado de revendedora
  assert.equal(despues.venta_id, null);   // en tienda no se liquida ni se emite ticket
  const dias = (Date.parse(despues.vence_en) - Date.now()) / 86_400_000;
  assert.ok(dias > 6.9 && dias < 8 && despues.vence_en.endsWith('T05:59:59.999Z'), `vence en ${dias} d (antes 2)`);   // #1010: al fin del día de tienda del día 7
  assert.ok(Date.parse(despues.saldo_vence_en) > Date.parse(despues.vence_en));
  assert.equal(stockDe(t.db, p.id as string), 0);
  assert.equal((t.db.prepare('select count(*) as n from ventas').get() as any).n, 0);

  // Mismo id y mismo cuerpo: la misma respuesta y un solo cobro. Mismo id, otro cuerpo: 409.
  const repetido = await t.pedir(`/api/pedidos/${ped.folio}/abonos`, cuerpo);
  assert.deepEqual(repetido.cuerpo, a.cuerpo);
  assert.equal(fila(t.db, 'select saldo from pedidos where id = ?', ped.id).saldo, 12000);
  assert.equal((t.db.prepare('select count(*) as n from pedido_movimientos').get() as any).n, 1);
  assert.equal((await t.pedir(`/api/pedidos/${ped.folio}/abonos`, { ...cuerpo, importe: 12001 })).status, 409);
  // no se pasa de lo que falta
  assert.equal((await abonar(t, ped.folio, 18001)).status, 400);
  assert.equal(fila(t.db, 'select saldo from pedidos where id = ?', ped.id).saldo, 12000);

  // El corte de Caja 1 cuenta el abono; en Caja 2 no aparece.
  const corte = await t.pedir('/api/cortes', { id: crypto.randomUUID(), caja: 'Caja 1', efectivo_contado: 62000, tarjeta_terminal: 0 });
  assert.equal(corte.status, 201, JSON.stringify(corte.cuerpo));
  assert.equal(corte.cuerpo.efectivo_ventas, 12000);
  assert.equal(corte.cuerpo.efectivo_esperado, 62000);   // fondo $500 + $120
  const otra = await t.pedir('/api/cortes', { id: crypto.randomUUID(), caja: 'Caja 1', efectivo_contado: 50000 });
  assert.equal(otra.cuerpo.efectivo_ventas, 0);   // no se cuenta dos veces
  t.db.close();
});

test('el abono a un apartado normal de tienda (con anticipo) se acepta sin mover su plazo (#838); la pieza y el envio de la tienda no cambian', async () => {
  const t = mundo();
  const p = pieza(t.db);
  const normal = await t.pedir('/api/pedidos', { id: crypto.randomUUID(), lineas: [{ producto_id: p.id, cantidad: 1 }], cliente: 'Z',
    telefono: '4441234567', entrega: 'tienda', anticipo: 10000, forma_pago: 'efectivo', caja: 'Caja 1' });
  assert.equal(normal.status, 201);
  assert.equal((await abonar(t, normal.cuerpo.pedido.folio, 100)).status, 200);
  const despues = fila(t.db, 'select saldo, vence_en, saldo_vence_en from pedidos where id = ?', normal.cuerpo.pedido.id);
  assert.equal(despues.saldo, 10100);
  assert.equal(despues.vence_en, normal.cuerpo.pedido.vence_en);
  assert.equal(despues.saldo_vence_en, normal.cuerpo.pedido.saldo_vence_en);
  assert.equal((t.db.prepare('select count(*) as n from pedido_movimientos').get() as any).n, 1);
  // agregar piezas sigue siendo solo de paquetes de envio, tambien para el apartado de revendedora
  comoUsuario(t.env, ANA);
  const q = pieza(t.db);
  const suyo = await apartar(t, [q.id as string]);
  comoUsuario(t.env, DUENO);
  const mas = await t.pedir(`/api/pedidos/${suyo.cuerpo.pedido.folio}/piezas`, { id: crypto.randomUUID(), producto_id: PRODUCTO, cantidad: 1 });
  assert.equal(mas.status, 409);
  assert.equal(fila(t.db, 'select stock from productos where id = ?', PRODUCTO).stock, 50);
  t.db.close();
});

test('un apartado de revendedora vencido ya no recibe abonos', async () => {
  const t = mundo();
  const p = pieza(t.db);
  comoUsuario(t.env, ANA);
  const r = await apartar(t, [p.id as string]);
  t.db.prepare('update pedidos set vence_en = ? where id = ?').run(new Date(Date.now() - 1000).toISOString(), r.id);
  comoUsuario(t.env, DUENO);
  assert.equal((await abonar(t, r.cuerpo.pedido.folio, 100)).status, 409);
  assert.equal((t.db.prepare('select count(*) as n from pedido_movimientos').get() as any).n, 0);
  t.db.close();
});

test('recoger en caja un apartado SIN abono: lo cobra completo, queda vendido y la existencia baja una sola vez', async () => {
  const t = mundo();
  const p = pieza(t.db, { precio: 20000 });
  comoUsuario(t.env, ANA);
  const r = await apartar(t, [p.id as string]);
  assert.equal(stockDe(t.db, p.id as string), 0);
  comoUsuario(t.env, DUENO);
  // La caja carga el apartado con GET /api/pedidos/<folio> y cobra con su id (anticipo 0).
  const cargado = (await t.pedir(`/api/pedidos/${r.cuerpo.pedido.folio}`, undefined, 'GET')).cuerpo.pedido;
  assert.equal(cargado.anticipo, 0);
  assert.equal(cargado.saldo, 0);
  const v = await cobrar(t, r.cuerpo.pedido, p.id as string, 0, 20000);
  await t.esperar();
  assert.equal(v.status, 201, JSON.stringify(v.cuerpo));
  assert.equal(v.cuerpo.total, 20000);
  assert.equal(v.cuerpo.anticipo, 0);
  assert.equal(stockDe(t.db, p.id as string), 0);   // devuelta por el apartado y descontada por la venta: no queda en -1 ni en 1
  const cerrado = fila(t.db, 'select estado, saldo, venta_id from pedidos where id = ?', r.id);
  assert.equal(cerrado.estado, 'vendido');
  assert.ok(cerrado.venta_id);
  const corte = await t.pedir('/api/cortes', { id: crypto.randomUUID(), caja: 'Caja 1', efectivo_contado: 70000 });
  assert.equal(corte.cuerpo.efectivo_ventas, 20000);
  // un segundo cobro con el mismo pedido ya no tiene apartado: 409 y nada cambia
  const otra = await cobrar(t, r.cuerpo.pedido, p.id as string, 0, 20000);
  assert.equal(otra.status, 409, JSON.stringify(otra.cuerpo));
  assert.equal(stockDe(t.db, p.id as string), 0);
  t.db.close();
});

test('recoger en caja un apartado CON abono parcial: el abono es del corte donde entro y la caja cobra solo el resto', async () => {
  const t = mundo();
  const p = pieza(t.db, { precio: 20000 });
  comoUsuario(t.env, ANA);
  const r = await apartar(t, [p.id as string]);
  comoUsuario(t.env, DUENO);
  assert.equal((await abonar(t, r.cuerpo.pedido.folio, 5000, { forma_pago: 'transferencia', caja: 'Caja 2' })).status, 200);
  const cargado = (await t.pedir(`/api/pedidos/${r.cuerpo.pedido.folio}`, undefined, 'GET')).cuerpo.pedido;
  assert.equal(cargado.saldo, 5000);
  // el anticipo no puede pasar del saldo
  assert.equal((await cobrar(t, r.cuerpo.pedido, p.id as string, 5001, 15000)).status, 409);
  assert.equal(stockDe(t.db, p.id as string), 0);
  const v = await cobrar(t, r.cuerpo.pedido, p.id as string, 5000, 15000);
  assert.equal(v.status, 201, JSON.stringify(v.cuerpo));
  assert.equal(v.cuerpo.anticipo, 5000);
  assert.equal(v.cuerpo.saldo_pedido, 0);
  assert.equal(stockDe(t.db, p.id as string), 0);
  assert.equal(fila(t.db, 'select estado from pedidos where id = ?', r.id).estado, 'vendido');
  // Caja 1 cobro $150 en efectivo; la transferencia de $50 entro en Caja 2. Juntas suman el precio de la pieza.
  const caja1 = await t.pedir('/api/cortes', { id: crypto.randomUUID(), caja: 'Caja 1', efectivo_contado: 65000 });
  assert.equal(caja1.cuerpo.efectivo_ventas, 15000);
  assert.equal(caja1.cuerpo.transferencias, 0);
  const caja2 = await t.pedir('/api/cortes', { id: crypto.randomUUID(), caja: 'Caja 2', efectivo_contado: 50000 });
  assert.equal(caja2.cuerpo.transferencias, 5000);
  const reportes = (await t.pedir('/api/reportes?dias=1', undefined, 'GET')).cuerpo;
  assert.equal(reportes.resumen.total, 20000);
  t.db.close();
});

/* ---------- privacidad ---------- */

test('interesados: la revendedora siempre ve y descarta solo los suyos; el personal sigue viendo todos', async () => {
  const t = mundo();
  const p = pieza(t.db);
  const crear = async (correo: string, cliente: string) => {
    comoUsuario(t.env, correo);
    const id = crypto.randomUUID();
    assert.equal((await t.pedir('/api/interesados', { id, producto_id: p.id, cliente, telefono: '4441234567', nota: '' })).status, 201);
    return id;
  };
  const deAna = await crear(ANA, 'Cliente de Ana');
  const deBety = await crear(BETY, 'Cliente de Bety');
  await crear(CAJERO, 'Cliente de caja');

  comoUsuario(t.env, ANA);
  for (const query of ['', '?mios=1']) {
    const lista = (await t.pedir(`/api/interesados${query}`, undefined, 'GET')).cuerpo.interesados;
    assert.deepEqual(lista.map((i: any) => i.cliente), ['Cliente de Ana'], query);
  }
  assert.equal((await t.pedir('/api/interesados?mios=otro', undefined, 'GET')).status, 400);
  // no puede descartar el de otra: 404 y sigue abierto
  const ajeno = await t.pedir(`/api/interesados/${deBety}`, { estado: 'descartado' }, 'PATCH');
  assert.equal(ajeno.status, 404);
  assert.equal(fila(t.db, 'select estado from interesados where id = ?', deBety).estado, 'abierto');
  assert.equal((await t.pedir(`/api/interesados/${deAna}`, { estado: 'descartado' }, 'PATCH')).status, 200);
  assert.equal(fila(t.db, 'select estado from interesados where id = ?', deAna).estado, 'descartado');

  // el personal ve todo y puede descartar cualquiera, como antes
  comoUsuario(t.env, CAJERO);
  assert.equal((await t.pedir('/api/interesados', undefined, 'GET')).cuerpo.interesados.length, 2);
  assert.equal((await t.pedir(`/api/interesados/${deBety}`, { estado: 'descartado' }, 'PATCH')).status, 200);
  t.db.close();
});

test('/api/vender: la cola de una revendedora muestra orden y hora, no clientes ni vendedoras ajenas; el personal lo ve completo', async () => {
  const t = mundo();
  const p = pieza(t.db);
  const anota = async (correo: string, cliente: string) => {
    comoUsuario(t.env, correo);
    assert.equal((await t.pedir('/api/interesados', { id: crypto.randomUUID(), producto_id: p.id, cliente, telefono: '', nota: '' })).status, 201);
  };
  await anota(BETY, 'Cliente de Bety');
  await anota(ANA, 'Cliente de Ana');
  await anota(CAJERO, 'Cliente de caja');

  comoUsuario(t.env, ANA);
  const cola = (await t.pedir('/api/vender', undefined, 'GET')).cuerpo.piezas[0].cola;
  assert.equal(cola.length, 3);   // la posicion se conserva
  assert.deepEqual(cola.map((i: any) => i.vendedora_nombre), ['Otra vendedora', 'Ana R.', 'Otra vendedora']);
  assert.deepEqual(cola.map((i: any) => i.cliente), ['', 'Cliente de Ana', '']);
  assert.ok(cola.every((i: any) => i.creado_en));
  const texto = JSON.stringify(cola);
  for (const secreto of ['Cliente de Bety', 'Cliente de caja', BETY, CAJERO, 'Marta']) assert.ok(!texto.includes(secreto), secreto);

  comoUsuario(t.env, CAJERO);
  const completa = (await t.pedir('/api/vender', undefined, 'GET')).cuerpo.piezas[0].cola;
  assert.deepEqual(completa.map((i: any) => i.cliente), ['Cliente de Bety', 'Cliente de Ana', 'Cliente de caja']);
  assert.ok(completa.every((i: any) => i.vendedora.includes('@')));
  t.db.close();
});

test('/api/yo dice si la cuenta es revendedora (la pantalla decide con eso)', async () => {
  const t = mundo();
  comoUsuario(t.env, ANA);
  assert.equal((await t.pedir('/api/yo', undefined, 'GET')).cuerpo.revendedora, true);
  comoUsuario(t.env, CAJERO);
  assert.equal((await t.pedir('/api/yo', undefined, 'GET')).cuerpo.revendedora, false);
  comoUsuario(t.env, DUENO);
  assert.equal((await t.pedir('/api/yo', undefined, 'GET')).cuerpo.revendedora, false);
  t.db.close();
});

/* ---------- reporte ---------- */

test('/api/reportes: por revendedora, pedidos vendidos, piezas e importe de lo que cerro en caja; sin cancelados ni tickets de la tienda', async () => {
  const t = mundo();
  const [a, b, c, d] = [pieza(t.db, { precio: 20000 }), pieza(t.db, { precio: 30000 }), pieza(t.db, { precio: 10000 }), pieza(t.db, { precio: 40000 })];
  comoUsuario(t.env, ANA);
  const pa = await apartar(t, [a.id as string, b.id as string]);
  const pb = await apartar(t, [c.id as string]);
  comoUsuario(t.env, BETY);
  const pc = await apartar(t, [d.id as string]);
  comoUsuario(t.env, DUENO);
  // un apartado normal de la tienda, otro vendedor: no sale en el reporte de revendedoras
  const e = pieza(t.db, { precio: 5000 });
  const normal = await t.pedir('/api/pedidos', { id: crypto.randomUUID(), lineas: [{ producto_id: e.id, cantidad: 1 }], cliente: 'Z',
    telefono: '4441234567', entrega: 'tienda', anticipo: 5000, forma_pago: 'efectivo', caja: 'Caja 1' });
  assert.equal(normal.status, 201);

  const cobra = async (ped: { id: string }, productos: Record<string, unknown>[], anticipo = 0) => {
    const total = productos.reduce((s, x) => s + (x.precio as number), 0);
    const r = await t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas: productos.map((x) => ({ producto_id: x.id, cantidad: 1 })),
      forma_pago: 'efectivo', efectivo: total - anticipo, caja: 'Caja 1', pedido_id: ped.id, anticipo });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return r;
  };
  await cobra(pa.cuerpo.pedido, [a, b]);          // Ana: 2 piezas, $500
  const cancelada = await cobra(pb.cuerpo.pedido, [c]);   // Ana: se cancela despues
  await cobra(pc.cuerpo.pedido, [d]);             // Bety: 1 pieza, $400
  await cobra(normal.cuerpo.pedido, [e], 5000);   // #838: un apartado vigente gasta todo su saldo (min(saldo, total))
  t.db.prepare('update ventas set cancelada = 1 where id = ?').run(fila(t.db, 'select id from ventas where pedido_id = ?', pb.cuerpo.pedido.id).id);
  void cancelada;

  const r = (await t.pedir('/api/reportes?dias=1', undefined, 'GET')).cuerpo;
  assert.deepEqual(r.revendedoras.map((x: any) => ({ ...x })), [
    { vendedora: ANA, nombre: 'Ana R.', pedidos: 1, piezas: 2, importe: 50000 },
    { vendedora: BETY, nombre: 'Bety R.', pedidos: 1, piezas: 1, importe: 40000 },
  ]);
  // Fuera del rango no suma
  t.db.prepare("update ventas set creado_en = '2020-01-01T00:00:00.000Z'").run();
  assert.deepEqual((await t.pedir('/api/reportes?dias=1', undefined, 'GET')).cuerpo.revendedoras, []);
  // Quien deja de ser revendedora ya no sale
  t.db.prepare("update ventas set creado_en = ?").run(new Date().toISOString());
  t.db.prepare("update usuarios set roles = 'cajero' where correo = ?").run(ANA);
  assert.deepEqual((await t.pedir('/api/reportes?dias=1', undefined, 'GET')).cuerpo.revendedoras.map((x: any) => x.vendedora), [BETY]);
  t.db.close();
});

/* ---------- pantallas ---------- */

test('las pantallas que cambian (vender, caja, reportes, pedidos) siguen con sintaxis valida y la caja carga el apartado sin anticipo', async () => {
  const { readFileSync } = await import('node:fs');
  const FuncionAsincrona = Object.getPrototypeOf(async () => {}).constructor;
  for (const pagina of ['vender', 'caja', 'reportes', 'pedidos']) {
    const html = readFileSync(`public/${pagina}.html`, 'utf8').replace(/\r\n/g, '\n');
    const modulo = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import[\s\S]*?;$/gm, '');
    assert.doesNotThrow(() => new FuncionAsincrona(modulo), pagina);
  }
  const caja = readFileSync('public/caja.html', 'utf8');
  // Sin esta condicion la caja contesta «no tiene saldo a favor» y el apartado sin abono no se puede cobrar al recoger.
  assert.match(caja, /p\.entrega === 'tienda' && p\.anticipo === 0 && Date\.parse\(p\.vence_en\) > Date\.now\(\)/);
  const vender = readFileSync('public/vender.html', 'utf8');
  assert.match(vender, /Guardar venta/);
  assert.match(vender, /Quien la compró paga en la tienda/);
  assert.match(vender, /\/api\/vender\/apartar/);
});

test('todo pago que la tienda registra de una revendedora por transferencia lleva clave de rastreo unica (#593)', async () => {
  const t = mundo();
  comoUsuario(t.env, ANA);
  const r = await apartar(t, [PRODUCTO]);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));   // la revendedora nunca captura dinero ni clave
  assert.equal((t.db.prepare('select count(*) as n from transferencias_spei').get() as any).n, 0);
  const folio = r.cuerpo.pedido.folio;

  comoUsuario(t.env, CAJERO);
  const sin = await abonar(t, folio, 5000, { forma_pago: 'transferencia', clave_rastreo: '' });
  assert.equal(sin.status, 400);
  assert.equal(sin.cuerpo.campo, 'clave');
  const dato = datosTransferencia(5000);
  const bien = await abonar(t, folio, 5000, { forma_pago: 'transferencia', ...dato });
  assert.equal(bien.status, 200, JSON.stringify(bien.cuerpo));
  const fila = t.db.prepare('select origen, registrado_por, verificacion, monto, aplicado from transferencias_spei').get() as Record<string, any>;
  assert.deepEqual({ ...fila }, { origen: 'abono', registrado_por: CAJERO, verificacion: 'cajero', monto: 5000, aplicado: 5000 });
  const otra = await abonar(t, folio, 5000, { forma_pago: 'transferencia', ...dato });
  assert.equal(otra.status, 409);
  assert.equal(otra.cuerpo.campo, 'clave');
  assert.equal(saldoDelFolio(t.db, folio), 5000);
  t.db.close();
});
const saldoDelFolio = (db: DatabaseSync, folio: number) => (db.prepare('select saldo from pedidos where folio = ?').get(folio) as { saldo: number }).saldo;

test('#838 el primer pago de un apartado de revendedora da sus 7 días; el segundo abono no mueve vence_en', async () => {
  const t = mundo();
  const p = pieza(t.db, { precio: 30000 });
  comoUsuario(t.env, ANA);
  const ped = (await apartar(t, [p.id as string])).cuerpo.pedido;
  comoUsuario(t.env, DUENO);
  assert.equal((await abonar(t, ped.folio, 5000)).status, 200);
  const dias = (Date.parse(fila(t.db, 'select vence_en from pedidos where id = ?', ped.id).vence_en) - Date.now()) / 86_400_000;
  assert.ok(dias > 6.9 && dias < 8, String(dias));   // #1010: al fin del día de tienda del día 7
  const corto = new Date(Date.now() + 3_600_000).toISOString();
  t.db.prepare('update pedidos set vence_en = ? where id = ?').run(corto, ped.id);
  const saldoVence = fila(t.db, 'select saldo_vence_en from pedidos where id = ?', ped.id).saldo_vence_en;
  assert.equal((await abonar(t, ped.folio, 5000)).status, 200);
  const despues = fila(t.db, 'select saldo, vence_en, saldo_vence_en from pedidos where id = ?', ped.id);
  assert.equal(despues.saldo, 10000);
  assert.equal(despues.vence_en, corto);
  assert.equal(despues.saldo_vence_en, saldoVence);
  t.db.close();
});

/* ---------- «Mis ventas» como tablero (#1001, Fase 1): historial por mes, búsqueda, historia de cada venta y una sola base de ganancia ---------- */

const verMios = (t: Tienda, consulta = '') => t.pedir(`/api/vender/mios${consulta}`, undefined, 'GET');
const mesDe = (ms: number) => inicioMesTienda(ms).slice(0, 7);
/** Una venta ya cobrada, escrita directo en la base (para tener cientos sin pasar por la caja). `cuando`: fecha del apartado y del ticket. */
function ventaVieja(t: Tienda, vendedora: string, folio: number, cliente: string, p: { id: unknown; codigo: unknown; nombre: unknown; precio: unknown }, cuando: string) {
  const [pedidoId, ventaId] = [crypto.randomUUID(), crypto.randomUUID()];
  t.db.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, caja, cajero, anticipo, tienda)
    values (?, ?, 'efectivo', ?, 0, ?, ?, 'Caja 1', ?, 0, 'soledad')`).run(ventaId, p.precio as number, p.precio as number, cuando, cuando, CAJERO);
  t.db.prepare(`insert into venta_lineas (venta_id, producto_id, codigo, nombre, precio, cantidad, propietario) values (?, ?, ?, ?, ?, 1, 'dolaron')`)
    .run(ventaId, p.id as string, p.codigo as string, p.nombre as string, p.precio as number);
  t.db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, envio, vendedora, estado, vence_en, anticipo, forma_pago, caja, saldo,
      saldo_vence_en, venta_id, creado_en, actualizado_en) values (?, ?, ?, '4441234567', 'tienda', 0, ?, 'vendido', ?, 0, 'transferencia', '', 0, ?, ?, ?, ?)`)
    .run(pedidoId, folio, cliente, vendedora, cuando, cuando, ventaId, cuando, cuando);
  t.db.prepare('update ventas set pedido_id = ? where id = ?').run(pedidoId, ventaId);
  t.db.prepare("insert into pedido_lineas (pedido_id, producto_id, cantidad, precio, tienda) values (?, ?, 1, ?, 'soledad')").run(pedidoId, p.id as string, p.precio as number);
  return { pedidoId, ventaId, folio };
}
/** El día 10 a mediodía (hora de la tienda) del mes que está `atras` meses antes de hoy. */
const diaDeHace = (atras: number, dia = 10) => { const [a, m] = mesDe(Date.now()).split('-').map(Number); return new Date(Date.UTC(a, m - 1 - atras, dia, 18)).toISOString(); };

test('#1001 /api/vender/mios: con más de 100 ventas de hace más de 60 días, cualquiera se encuentra por mes o buscando, con su ganancia', async () => {
  const t = mundo();
  const p = pieza(t.db, { nombre: 'Blusa de algodón', precio: 20000 });
  const cuando = diaDeHace(3), mes = mesDe(Date.parse(cuando));
  assert.ok(Date.now() - Date.parse(cuando) > 60 * 86_400_000, 'las ventas de la prueba tienen más de 60 días');
  for (let n = 1; n <= 130; n++) ventaVieja(t, ANA, n, `Clienta ${String(n).padStart(3, '0')}`, p, new Date(Date.parse(cuando) + n * 60_000).toISOString());
  comoUsuario(t.env, ANA);

  // Por omisión (lo de hoy y el mes en curso) no salen, pero el mes sí está en «meses anteriores» con lo cobrado y lo ganado.
  const hoy = (await verMios(t)).cuerpo;
  assert.equal(hoy.pedidos.length, 0);
  assert.deepEqual(hoy.ganancia, { mes: 0, semana: 0 });
  assert.equal(hoy.mi_mes.mes, mesDe(Date.now()));
  assert.equal(hoy.mi_mes.cobrado, 0);
  assert.deepEqual(hoy.meses, [{ mes, cobrado: 130 * 20000, ganado: comisionMes(130 * 20000), ventas: 130 }]);
  assert.deepEqual(hoy.vista, { mes: mesDe(Date.now()), q: '', cobrado: 0, ganado: 0, hay_mas: false });

  // Por mes: las 130 completas (la lista vieja se cortaba a 100 y a 60 días), cada una con su ganancia; todas suman la comisión del mes.
  const delMes = (await verMios(t, `?mes=${mes}`)).cuerpo;
  assert.equal(delMes.pedidos.length, 130);
  assert.equal(delMes.vista.hay_mas, false);
  assert.deepEqual([delMes.vista.mes, delMes.vista.cobrado, delMes.vista.ganado], [mes, 2_600_000, comisionMes(2_600_000)]);
  assert.equal(delMes.pedidos.reduce((s: number, x: any) => s + x.ganancia, 0), comisionMes(2_600_000));
  assert.ok(delMes.pedidos.every((x: any) => x.estado === 'vendido' && x.cobrado === 20000 && x.cobrado_en && x.devuelto === null));
  // Otro mes no trae nada de ese.
  assert.equal((await verMios(t, `?mes=${mesDe(Date.parse(diaDeHace(5)))}`)).cuerpo.pedidos.length, 0);

  // Buscando: una sola, de hace más de 60 días, por cliente (sin acentos ni mayúsculas), por folio y por código.
  const una = (await verMios(t, '?q=clienta 077')).cuerpo;
  assert.deepEqual(una.pedidos.map((x: any) => [x.folio, x.cliente]), [[77, 'Clienta 077']]);
  assert.equal(una.pedidos[0].ganancia, 1400);
  assert.deepEqual([una.vista.mes, una.vista.q, una.vista.cobrado], [null, 'clienta 077', null]);
  assert.deepEqual((await verMios(t, '?q=P-77')).cuerpo.pedidos.map((x: any) => x.folio), [77]);
  assert.deepEqual((await verMios(t, '?q=77')).cuerpo.pedidos.map((x: any) => x.folio), [77]);
  // Una búsqueda amplia trae las 100 más recientes y avisa que hay más; dentro de un mes cabe el mes completo.
  const amplia = (await verMios(t, '?q=CLIENTA')).cuerpo;
  assert.equal(amplia.pedidos.length, 100);
  assert.equal(amplia.vista.hay_mas, true);
  assert.equal(amplia.pedidos[0].folio, 130);
  assert.equal((await verMios(t, `?q=blusa&mes=${mes}`)).cuerpo.pedidos.length, 100);
  assert.equal((await verMios(t, `?q=${encodeURIComponent(String(p.codigo).replace('ED-00', 'ed-'))}`)).cuerpo.pedidos.length, 100);   // «ed-5001» sin ceros
  t.db.close();
});

test('#1001 /api/vender/mios busca sin acentos por cliente, pieza, código o folio; rechaza mes mal formado y búsquedas enormes; el texto nunca entra al SQL', async () => {
  const t = mundo();
  const [a, b] = [pieza(t.db, { nombre: 'Lámpara de piedra' }), pieza(t.db, { nombre: 'Bolsa tejida' })];
  comoUsuario(t.env, ANA);
  const maria = (await apartar(t, [a.id as string], { cliente: 'María José Ñáñez' })).cuerpo.pedido;
  const otro = (await apartar(t, [b.id as string], { cliente: "O'Brien" })).cuerpo.pedido;
  const folios = async (q: string) => (await verMios(t, `?q=${encodeURIComponent(q)}`)).cuerpo.pedidos.map((x: any) => x.folio);
  for (const q of ['maria', 'MARÍA JOSÉ', 'nanez', 'lampara', 'Lámpara', String(a.codigo), String(a.codigo).toLowerCase(), `P-${maria.folio}`, `p${maria.folio}`])
    assert.deepEqual(await folios(q), [maria.folio], q);
  assert.deepEqual(await folios('bolsa'), [otro.folio]);
  assert.deepEqual(await folios("o'brien"), [otro.folio]);
  // Caracteres de SQL o de LIKE son texto: no encuentran todo ni rompen la consulta.
  for (const q of ["' or 1=1 --", '%%', '__', "x'); drop table pedidos; --", '") or ("1"="1']) {
    const r = await verMios(t, `?q=${encodeURIComponent(q)}`);
    assert.equal(r.status, 200, q);
    assert.deepEqual(r.cuerpo.pedidos, [], q);
  }
  assert.equal(fila(t.db, 'select count(*) as n from pedidos').n, 2);
  // Entradas inválidas: mensaje claro y nada de datos.
  for (const mes of ['2026-13', '2026-1', '26-12', 'diciembre', '2026-12-01', "2026-12' or '1'='1", '']) {
    const r = await verMios(t, `?mes=${encodeURIComponent(mes)}`);
    assert.deepEqual([r.status, r.cuerpo.error, r.cuerpo.pedidos], [400, 'Ese mes no existe. Elige otro mes.', undefined], mes);
  }
  const largo = await verMios(t, `?q=${'a'.repeat(81)}`);
  assert.deepEqual([largo.status, largo.cuerpo.error], [400, 'Busca con menos letras (máximo 80).']);
  assert.equal((await verMios(t, `?q=${'a'.repeat(80)}`)).status, 200);
  const corta = await verMios(t, '?q=a');
  assert.deepEqual([corta.status, corta.cuerpo.error], [400, 'Escribe al menos 2 letras para buscar.']);
  // Solo espacios es «sin búsqueda»: responde lo de siempre.
  assert.equal((await verMios(t, '?q=%20%20')).cuerpo.pedidos.length, 2);
  // Solo lectura: cualquier otro método no pasa.
  assert.equal((await t.pedir('/api/vender/mios?mes=2026-12', {})).status, 405);
  t.db.close();
});

test('#1001 aislamiento: una revendedora nunca recibe ventas, clientes ni cobros de otra, tampoco con ?q=, ?mes= ni mandando otro correo', async () => {
  const t = mundo();
  const [mia, suya, vieja] = [pieza(t.db, { nombre: 'Blusa de Ana' }), pieza(t.db, { nombre: 'Tetera secreta' }), pieza(t.db, { nombre: 'Tetera antigua', precio: 90000 })];
  comoUsuario(t.env, ANA);
  const deAna = (await apartar(t, [mia.id as string], { cliente: 'Carla' })).cuerpo.pedido;
  comoUsuario(t.env, BETY);
  const deBety = (await apartar(t, [suya.id as string], { cliente: 'Secreta Pérez', telefono: '4440009999' })).cuerpo.pedido;
  const cuando = diaDeHace(2), mesViejo = mesDe(Date.parse(cuando));
  const antigua = ventaVieja(t, BETY, 900, 'Secreta Antigua', vieja, cuando);
  comoUsuario(t.env, DUENO);
  assert.equal((await abonar(t, deBety.folio, 5000)).status, 200);   // un abono de Bety: tampoco debe verse

  comoUsuario(t.env, ANA);
  const ajeno = /Secreta|Tetera|4440009999|bety@|Bety/;
  const consultas = ['', `?mes=${mesDe(Date.now())}`, `?mes=${mesViejo}`, '?q=secreta', '?q=tetera', '?q=perez', `?q=${suya.codigo}`, `?q=${vieja.codigo}`,
    `?q=P-${deBety.folio}`, `?q=${deBety.folio}`, '?q=900', `?q=secreta&mes=${mesViejo}`, '?q=4440009999',
    `?vendedora=${BETY}`, `?correo=${BETY}&q=secreta`, `?vendedora=${BETY}&mes=${mesViejo}`];
  for (const consulta of consultas) {
    const r = await verMios(t, consulta);
    assert.equal(r.status, 200, consulta);
    assert.ok(r.cuerpo.pedidos.every((p: any) => p.folio === deAna.folio), `${consulta}: ${JSON.stringify(r.cuerpo.pedidos.map((p: any) => p.folio))}`);
    assert.ok(!ajeno.test(JSON.stringify({ ...r.cuerpo, vista: { ...r.cuerpo.vista, q: '' } })), consulta);   // `vista.q` solo repite lo que ella escribió
    // Lo cobrado y lo ganado también son solo suyos: Ana no ha cobrado nada.
    assert.deepEqual(r.cuerpo.ganancia, { mes: 0, semana: 0 }, consulta);
    assert.deepEqual([r.cuerpo.mi_mes.cobrado, r.cuerpo.meses], [0, []], consulta);
  }
  // Y lo propio sí se encuentra con los mismos caminos.
  assert.deepEqual((await verMios(t, '?q=carla')).cuerpo.pedidos.map((p: any) => p.folio), [deAna.folio]);
  assert.deepEqual((await verMios(t, `?q=${deAna.folio}`)).cuerpo.pedidos.map((p: any) => p.folio), [deAna.folio]);

  // Bety ve lo suyo completo y nada de Ana.
  comoUsuario(t.env, BETY);
  const suyo = (await verMios(t, `?mes=${mesViejo}`)).cuerpo;
  assert.deepEqual(suyo.pedidos.map((p: any) => p.folio), [antigua.folio]);
  assert.deepEqual(suyo.meses, [{ mes: mesViejo, cobrado: 90000, ganado: 6300, ventas: 1 }]);
  const hoy = (await verMios(t)).cuerpo;
  assert.deepEqual(hoy.pedidos.map((p: any) => p.folio), [deBety.folio]);
  assert.equal(hoy.pedidos[0].abonos.length, 1);
  assert.ok(!/Carla|Blusa de Ana|ana@/.test(JSON.stringify(hoy)));
  t.db.close();
});

test('#1001 /api/vender/mios: cada venta trae su historia (foto, abonos, lo que falta, fecha de cobro) y nunca caja, corte ni quién del personal la tocó', async () => {
  const t = mundo();
  const [a, b] = [pieza(t.db, { nombre: 'Blusa de algodón' }), pieza(t.db, { nombre: 'Bolsa tejida', recorte_estado: 'listo', recorte_revision: 'ok' })];
  comoUsuario(t.env, ANA);
  const pedido = (await apartar(t, [a.id as string, b.id as string], { cliente: 'Carla' })).cuerpo.pedido;   // $400 para recoger
  const reporte = await t.pedir(`/api/vender/apartados/${pedido.folio}/pago`, { id: crypto.randomUUID(), clave_rastreo: datosTransferencia(0).clave_rastreo });
  assert.equal(reporte.status, 201, JSON.stringify(reporte.cuerpo));
  // La cajera Marta registra dos abonos en su caja (el primero acepta el reporte): nada de eso es de la revendedora.
  comoUsuario(t.env, DUENO);
  assert.equal((await abonar(t, pedido.folio, 15000, { forma_pago: 'transferencia', acepta_reporte: true })).status, 200);   // #1161: desde «Registrar pago»
  assert.equal((await abonar(t, pedido.folio, 5000)).status, 200);
  // Aunque los dos abonos caigan en el mismo milisegundo, salen en el orden en que se registraron (su id es un UUID al azar).
  t.db.prepare('update pedido_movimientos set creado_en = ? where pedido_id = ?').run(new Date().toISOString(), pedido.id);

  comoUsuario(t.env, ANA);
  const abierto = (await verMios(t)).cuerpo;
  const m = abierto.pedidos[0];
  assert.deepEqual(Object.keys(m).sort(), ['abonos', 'actualizado_en', 'cancelable', 'cliente', 'cobrado', 'cobrado_en', 'creado_en', 'devuelto', 'entrega', 'envio',
    'estado', 'faltante', 'folio', 'ganancia', 'guia', 'liquidado_en', 'lineas', 'lista_para_entregar', 'pago_reportado', 'recoge_en_nombre', 'saldo', 'subtotal',
    'telefono', 'vence_en', 'viernes_envio'].sort());
  assert.deepEqual(m.abonos.map((x: any) => [x.importe, x.forma_pago, Object.keys(x).sort().join()]),
    [[15000, 'transferencia', 'creado_en,forma_pago,importe'], [5000, 'efectivo', 'creado_en,forma_pago,importe']]);
  assert.ok(m.abonos.every((x: any) => Number.isFinite(Date.parse(x.creado_en))));
  assert.deepEqual([m.saldo, m.faltante, m.subtotal, m.guia, m.viernes_envio, m.cobrado_en, m.cobrado, m.devuelto, m.ganancia], [20000, 20000, 40000, '', null, null, null, null, null]);
  assert.deepEqual(Object.keys(m.pago_reportado).sort(), ['estado', 'motivo', 'reportado_en']);
  assert.equal(m.pago_reportado.estado, 'aceptado');
  // La foto de cada pieza es la misma ruta que arma /api/vender (recorte aprobado o foto original) y su rol ya la puede leer.
  assert.deepEqual(m.lineas.map((l: any) => [l.nombre, l.foto, Object.keys(l).sort().join()]), [
    ['Blusa de algodón', `/api/foto/${a.id}`, 'cantidad,codigo,foto,lista,nombre,precio,tienda_nombre'],
    ['Bolsa tejida', `/api/recortes/${b.id}/imagen`, 'cantidad,codigo,foto,lista,nombre,precio,tienda_nombre']]);
  const ana = { correo: ANA, nombre: '', caja: '', activo: true, editar_inventario: false, roles: ['revendedora'] as Rol[] };
  for (const l of m.lineas) assert.equal(puede(ana, permiso(l.foto, 'GET')), true, l.foto);

  // Cobrada en caja: fecha del ticket, base cobrada y ganancia; y sigue sin salir nada interno.
  comoUsuario(t.env, DUENO);
  const venta = await t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas: [a, b].map((p) => ({ producto_id: p.id, cantidad: 1 })), forma_pago: 'efectivo', efectivo: 20000,
    caja: 'Caja 1', pedido_id: pedido.id, anticipo: 20000 });
  assert.equal(venta.status, 201, JSON.stringify(venta.cuerpo));
  comoUsuario(t.env, ANA);
  const cerrado = (await verMios(t)).cuerpo;
  const v = cerrado.pedidos[0];
  assert.equal(v.estado, 'vendido');
  assert.equal(v.cobrado_en, fila(t.db, 'select creado_en from ventas where pedido_id = ?', pedido.id).creado_en);
  assert.deepEqual([v.cobrado, v.ganancia, v.faltante, v.devuelto], [40000, 2800, 0, null]);
  assert.equal(v.liquidado_en, null);   // se recogió en tienda: la fecha de cobro es la del ticket
  for (const cuerpo of [abierto, cerrado]) {
    const texto = JSON.stringify(cuerpo);
    const interno = /"caja"|"corte|corte_id|autor|revisad|cajero|vendedora|Caja 1|Marta|Isaac|@prueba\.mx|@revende\.mx|clave|PRUEBA0/i;
    assert.ok(!interno.test(texto), `sale «${texto.match(interno)?.[0]}» en ${texto.slice(Math.max(0, (texto.match(interno)?.index ?? 0) - 60), (texto.match(interno)?.index ?? 0) + 60)}`);
  }
  t.db.close();
});

test('#1001 una sola base de ganancia: con devolución parcial y con ticket cancelado, «Mis ventas» da el mismo número que el tablero de gerencia', async () => {
  const t = mundo();
  const [grande, chica, otra, ajena] = [pieza(t.db, { precio: 4_990_000 }), pieza(t.db, { precio: 30_000 }), pieza(t.db, { precio: 100_000 }), pieza(t.db, { precio: 50_000 })];
  comoUsuario(t.env, ANA);
  const doble = (await apartar(t, [grande.id as string, chica.id as string])).cuerpo.pedido;   // $49,900 + $300: cruza al segundo escalón
  const sola = (await apartar(t, [otra.id as string])).cuerpo.pedido;                          // $1,000
  comoUsuario(t.env, BETY);
  const deBety = (await apartar(t, [ajena.id as string])).cuerpo.pedido;                       // $500 de otra revendedora
  comoUsuario(t.env, DUENO);
  const cobro = (pedido: { id: string }, piezas: Record<string, unknown>[]) => t.pedir('/api/ventas', { id: crypto.randomUUID(),
    lineas: piezas.map((p) => ({ producto_id: p.id, cantidad: 1 })), forma_pago: 'efectivo', efectivo: piezas.reduce((s, p) => s + (p.precio as number), 0),
    caja: 'Caja 1', pedido_id: pedido.id, anticipo: 0 });
  const ticketDoble = await cobro(doble, [grande, chica]);
  assert.equal(ticketDoble.status, 201, JSON.stringify(ticketDoble.cuerpo));
  // El ticket de la segunda se cobra después (en el mismo instante desempata el folio): el orden del mes es doble, sola.
  const ticketSola = await cobro(sola, [otra]);
  assert.equal(ticketSola.status, 201);
  assert.equal((await cobro(deBety, [ajena])).status, 201);

  const gerencia = () => comisionDelMes(t.env, calendario());   // el número del tablero: suma por persona
  const deAna = async () => { comoUsuario(t.env, ANA); const r = (await verMios(t)).cuerpo; comoUsuario(t.env, DUENO); return r; };
  const bety = comisionMes(50_000);
  let r = await deAna();
  const de = (cuerpo: any, folio: number) => cuerpo.pedidos.find((p: any) => p.folio === folio);
  assert.equal(r.ganancia.mes, 5_120_000);
  assert.equal(de(r, doble.folio).ganancia, 349_300 + 700 + 1_800);   // $49,900 y $100 al 7 %, $200 al 9 %
  assert.equal(de(r, sola.folio).ganancia, 9_000);                    // $1,000 ya en 9 %
  assert.equal(await gerencia(), comisionMes(5_120_000) + bety);
  assert.equal(de(r, doble.folio).ganancia + de(r, sola.folio).ganancia, comisionMes(r.ganancia.mes));

  // Devuelven la pieza de $300 del primer ticket: los dos lados bajan igual, y la venta que seguía se recalcula con el acumulado nuevo.
  const linea = fila(t.db, 'select id from venta_lineas where venta_id = ? and producto_id = ?', ticketDoble.cuerpo.id, chica.id).id;
  const devolucion = await t.pedir(`/api/ventas/${ticketDoble.cuerpo.id}/lineas/${linea}/cancelar`, { id: crypto.randomUUID(), cantidad: 1, motivo: 'no le quedó', caja: 'Caja 1' });
  assert.equal(devolucion.status, 201, JSON.stringify(devolucion.cuerpo));
  r = await deAna();
  assert.equal(r.ganancia.mes, 5_090_000);
  assert.equal(r.mi_mes.cobrado, 5_090_000);
  assert.equal(r.mi_mes.ganado, comisionMes(5_090_000));
  const devuelta = de(r, doble.folio);
  assert.equal(devuelta.subtotal, 5_020_000);      // las piezas del pedido no cambian
  assert.equal(devuelta.cobrado, 4_990_000);       // lo que el ticket sigue valiendo: la base de la ganancia
  assert.equal(devuelta.ganancia, 349_300);
  assert.deepEqual({ ...devuelta.devuelto, fecha: null }, { importe: 30_000, piezas: 1, fecha: null, completa: false });
  assert.equal(devuelta.devuelto.fecha, fila(t.db, 'select creado_en from devoluciones where venta_id = ?', ticketDoble.cuerpo.id).creado_en);
  assert.equal(de(r, sola.folio).ganancia, 700 + 8_100);   // $100 al 7 % y $900 al 9 %
  assert.equal(await gerencia(), comisionMes(5_090_000) + bety);
  assert.equal(devuelta.ganancia + de(r, sola.folio).ganancia, (await gerencia()) - bety);
  // Con la base vieja (las piezas del pedido, sin restar lo devuelto) ella veía $30 más que gerencia.
  assert.notEqual(comisionMes(5_120_000), comisionMes(5_090_000));
  assert.ok(!/no le quedó|Caja 1|dueno@/.test(JSON.stringify(r)), 'el motivo y la caja de la devolución no salen');

  // Cancelan completo el segundo ticket: deja de contar en los dos lados y la venta queda marcada como devuelta.
  assert.equal((await t.pedir(`/api/ventas/${ticketSola.cuerpo.id}/cancelar`, { motivo: 'se arrepintió', caja: 'Caja 1' })).status, 200);
  r = await deAna();
  const cancelada = de(r, sola.folio);
  assert.deepEqual([cancelada.estado, cancelada.ganancia, cancelada.cobrado], ['vendido', null, null]);
  assert.deepEqual([cancelada.devuelto.importe, cancelada.devuelto.piezas, cancelada.devuelto.completa], [100_000, 1, true]);
  assert.ok(Number.isFinite(Date.parse(cancelada.devuelto.fecha)));
  assert.equal(r.ganancia.mes, 4_990_000);
  assert.equal(await gerencia(), comisionMes(4_990_000) + bety);
  assert.equal(de(r, doble.folio).ganancia, (await gerencia()) - bety);
  t.db.close();
});

test('#1001 lo de hoy incluye el envío pagado sin guía aunque sea de otro mes; con guía pasa a su mes y trae el viernes y la guía', async () => {
  const t = mundo();
  const p = pieza(t.db, { precio: 30000 });
  comoUsuario(t.env, ANA);
  const envio = (await apartar(t, [p.id as string], { entrega: 'envio' })).cuerpo.pedido;
  comoUsuario(t.env, DUENO);
  assert.equal((await abonar(t, envio.folio, 39900, { forma_pago: 'transferencia' })).status, 200);   // liquidado: emite su ticket
  // Todo pasó hace dos meses: apartado, abono y ticket.
  const cuando = diaDeHace(2), mes = mesDe(Date.parse(cuando));
  t.db.prepare('update pedidos set creado_en = ?, actualizado_en = ?, liquidado_en = ? where id = ?').run(cuando, cuando, cuando, envio.id);
  t.db.prepare('update ventas set creado_en = ? where pedido_id = ?').run(cuando, envio.id);
  t.db.prepare('update pedido_movimientos set creado_en = ? where pedido_id = ?').run(cuando, envio.id);

  comoUsuario(t.env, ANA);
  let hoy = (await verMios(t)).cuerpo;
  assert.deepEqual(hoy.pedidos.map((x: any) => x.folio), [envio.folio]);
  const m = hoy.pedidos[0];
  assert.deepEqual([m.estado, m.entrega, m.guia, m.cobrado, m.ganancia, m.envio], ['vendido', 'envio', '', 30000, 2100, 9900]);   // el envío no cuenta para la ganancia
  assert.match(m.viernes_envio, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(new Date(`${m.viernes_envio}T12:00:00Z`).getUTCDay(), 5);
  assert.deepEqual(m.abonos.map((x: any) => [x.importe, x.forma_pago, x.creado_en]), [[39900, 'transferencia', cuando]]);
  assert.equal(m.cobrado_en, cuando);

  comoUsuario(t.env, DUENO);
  assert.equal((await t.pedir(`/api/pedidos/${envio.folio}/guia`, { guia: 'DHL 123456' }, 'PUT')).status, 200);
  comoUsuario(t.env, ANA);
  hoy = (await verMios(t)).cuerpo;
  assert.deepEqual(hoy.pedidos, []);   // ya salió: es una venta concretada de su mes, no un pendiente de hoy
  const deSuMes = (await verMios(t, `?mes=${mes}`)).cuerpo;
  assert.deepEqual(deSuMes.pedidos.map((x: any) => [x.folio, x.guia]), [[envio.folio, 'DHL 123456']]);
  assert.deepEqual((await verMios(t, '?q=' + envio.folio)).cuerpo.pedidos.map((x: any) => x.guia), ['DHL 123456']);
  t.db.close();
});

test('#1161 VEN-04: al apartar la pieza a su cliente, su anotación con ese teléfono se cierra; las de otros teléfonos y vendedoras siguen', async () => {
  const t = mundo();
  const p = pieza(t.db);
  const anotar = (cliente: string, telefono: string) =>
    t.pedir('/api/interesados', { id: crypto.randomUUID(), producto_id: p.id, cliente, telefono, nota: '' });
  comoUsuario(t.env, BETY);
  assert.equal((await anotar('Carla', '4441234567')).status, 201);   // otra revendedora, mismo teléfono: no es suya
  comoUsuario(t.env, ANA);
  assert.equal((await anotar('Carla', '4441234567')).status, 201);
  assert.equal((await anotar('Dora', '4447654321')).status, 201);   // otra clienta de Ana
  const r = await apartar(t, [p.id]);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const abiertas = (await t.pedir('/api/interesados', undefined, 'GET')).cuerpo.interesados.map((i: any) => i.cliente);
  assert.deepEqual(abiertas, ['Dora'], 'la de Carla (ya vendida) se cerró; la de Dora sigue');
  comoUsuario(t.env, BETY);
  assert.deepEqual((await t.pedir('/api/interesados', undefined, 'GET')).cuerpo.interesados.map((i: any) => i.cliente), ['Carla'], 'lo de otra revendedora no se toca');
  // Un reintento con el mismo id no falla ni reabre nada.
  comoUsuario(t.env, ANA);
  const otra = await t.pedir('/api/vender/apartar', { id: r.id, lineas: [{ producto_id: p.id, cantidad: 1 }], cliente: 'Carla', telefono: '4441234567', entrega: 'tienda' });
  assert.ok(otra.status < 300, JSON.stringify(otra.cuerpo));
  t.db.close();
});

test('#1161 VEN-04: el pedido que levanta el personal en /pedidos cierra las anotaciones del personal con ese teléfono; las de revendedoras siguen', async () => {
  const t = mundo();
  const p = pieza(t.db);
  const anotar = (cliente: string, telefono: string) =>
    t.pedir('/api/interesados', { id: crypto.randomUUID(), producto_id: p.id, cliente, telefono, nota: '' });
  comoUsuario(t.env, CAJERO);
  assert.equal((await anotar('Carla', '4441234567')).status, 201);
  assert.equal((await anotar('Dora', '4447654321')).status, 201);   // otra clienta: sigue
  comoUsuario(t.env, ANA);
  assert.equal((await anotar('Carla', '4441234567')).status, 201);   // la revendedora, mismo teléfono: es suya, no se toca
  comoUsuario(t.env, DUENO);   // «Apartar» desde Interesados: /pedidos con pieza, nombre y WhatsApp
  const r = await t.pedir('/api/pedidos', { id: crypto.randomUUID(), lineas: [{ producto_id: p.id, cantidad: 1 }], cliente: 'Carla',
    telefono: '4441234567', entrega: 'tienda', anticipo: 10000, forma_pago: 'efectivo', caja: 'Caja 1' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const abiertas = (t.db.prepare("select cliente, vendedora from interesados where estado = 'abierto' order by cliente, vendedora").all() as any[])
    .map((i) => [i.cliente, i.vendedora]);
  assert.deepEqual(abiertas, [['Carla', ANA], ['Dora', CAJERO]]);
  t.db.close();
});
