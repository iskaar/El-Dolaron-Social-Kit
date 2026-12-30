// node --test src/devolver-gastados.test.ts
// Devolver una compra cuyos Dolarones ya se gastaron (Issue #1214) contra SQLite real. Importes inventados; el primero es el ejemplo del Issue.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, codigoPrueba, PRODUCTO, DUENO } from './prueba-d1.ts';
import { comprobanteCancelacion, comprobanteDevolucion, formularioPieza, formularioTodo, pintarDesglose } from '../public/ticket.js';

const DOSCIENTOS = 'b2222222-2222-4222-8222-222222222222';
const TRESCIENTOS = 'c3333333-3333-4333-8333-333333333333';
const BARATA = 'd4444444-4444-4444-8444-444444444444';
const [TIENDA, ANA, SUP] = ['tienda@prueba.mx', 'ana@prueba.mx', 'sup@prueba.mx'];
const [PIN_DUENO, PIN_ANA, PIN_SUP] = ['111222', '482913', '735190'];
const DIA = 86_400_000;
let telefonos = 4470000000;

type Fila = Record<string, any>;

/** Sesión de gerencia por omisión. `cajera()` deja la terminal con Ana en turno y los PIN puestos. */
function montar() {
  const t = tienda();
  Object.assign(t.env, { VALES_ABIERTOS: 'si' });
  for (const [id, codigo, nombre, precio] of [[DOSCIENTOS, 'ED-200', 'Licuadora', 20000], [TRESCIENTOS, 'ED-300', 'Cafetera', 30000], [BARATA, 'ED-005', 'Cuchara', 500]] as const)
    t.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en) values (?, ?, ?, ?, 50, 'S40', '', '')`).run(id, codigo, nombre, precio);
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  let quien: Record<string, string> = {};
  const cajera = async () => {
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, caja, tienda, creado_en, actualizado_en) values
      ('${TIENDA}', 'Computadora', 'computadora', 1, '', 'soledad', '', ''), ('${ANA}', 'Ana', 'cajero', 1, '', '', '', ''),
      ('${SUP}', 'Sara', 'cajero,supervisor', 1, '', '', '', '')`).run();
    for (const [correo, pin] of [[DUENO, PIN_DUENO], [ANA, PIN_ANA], [SUP, PIN_SUP]]) await t.pedir('/api/cuentas/pin', { correo, pin }, 'PUT');
    como(TIENDA);
    quien = { 'x-cajero': (await t.pedir('/api/cajeros/entrar', { correo: ANA, pin: PIN_ANA })).cuerpo.token as string };
  };
  const gerencia = () => { como(DUENO); quien = {}; };
  const turno = async (correo: string, pin: string) => { como(TIENDA); quien = { 'x-cajero': (await t.pedir('/api/cajeros/entrar', { correo, pin })).cuerpo.token as string }; };
  const pedir = (ruta: string, cuerpo?: unknown) => t.pedir(ruta, cuerpo, cuerpo === undefined ? 'GET' : 'POST', quien);
  const alta = async () => (await pedir('/api/socios', { id: crypto.randomUUID(), nombre: 'Cliente', telefono: String(++telefonos), acepta_bases: true, declara_mayor_edad: true })).cuerpo as Fila;
  /** Un ticket en efectivo con esas piezas; `efectivo` cubre lo que no se paga con Dolarones. */
  const vender = async (piezas: string[], extra: Fila = {}) => {
    const id = crypto.randomUUID();
    const total = piezas.reduce((s, p) => s + (t.db.prepare('select precio from productos where id = ?').get(p) as Fila).precio, 0);
    const r = await pedir('/api/ventas', { id, lineas: piezas.map((p) => ({ producto_id: p, cantidad: 1 })), forma_pago: 'efectivo',
      efectivo: total - (extra.dolarones ?? 0), caja: 'Caja 1', ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return { id, ...r.cuerpo } as Fila;
  };
  const liberar = () => t.db.prepare("update dolarones_lotes set disponible_desde = '2000-01-01T00:00:00Z'").run();
  /** El socio gasta `d` centavos de D en otro ticket: el gasto de verdad, con su código. `caja` aparte para no revolver el corte. */
  const gastar = async (socio: Fila, d: number, caja = 'Caja 2') => {
    liberar();
    return vender([PRODUCTO], { cliente_id: socio.id, dolarones: d, codigo_socio: await codigoPrueba(t.db, socio.id), caja });
  };
  const linea = (venta: string, producto: string) => (t.db.prepare('select id from venta_lineas where venta_id = ? and producto_id = ?').get(venta, producto) as Fila).id as number;
  const devolver = (venta: string, producto: string, extra: Fila = {}) => pedir(`/api/ventas/${venta}/lineas/${linea(venta, producto)}/cancelar`,
    { id: crypto.randomUUID(), cantidad: 1, motivo: 'no le sirvió', caja: 'Caja 1', ...extra });
  const cancelar = (venta: string, extra: Fila = {}) => pedir(`/api/ventas/${venta}/cancelar`, { motivo: 'se arrepintió', caja: 'Caja 1', ...extra });
  const cupon = (venta: string, producto: string, extra: Fila = {}) => pedir(`/api/ventas/${venta}/cupon`,
    { id: crypto.randomUUID(), lineas: [{ linea: linea(venta, producto), cantidad: 1 }], motivo: 'prefiere cambio', caja: 'Caja 1', ...extra });
  const cortar = async (contado: number, caja = 'Caja 1') => (await pedir('/api/cortes',
    { id: crypto.randomUUID(), caja, efectivo_contado: contado, tarjeta_terminal: 0, sin_efectivo: contado === 0 })).cuerpo;
  const venta = (id: string) => ({ ...t.db.prepare('select devuelto, devuelto_cupon, devuelto_descontado, cancelada, cancelada_descontado, dolarones_devueltos from ventas where id = ?').get(id) }) as Fila;
  const devoluciones = () => (t.db.prepare('select * from devoluciones order by creado_en, rowid').all() as Fila[]).map((d) => ({ ...d }));
  const lote = (id: string) => ({ ...t.db.prepare('select * from dolarones_lotes where venta_id = ?').get(id) }) as Fila;
  const stock = (producto: string) => (t.db.prepare('select stock from productos where id = ?').get(producto) as Fila).stock as number;
  /** La bitácora explica cada lote y cada vale, y ninguno queda en negativo ni arriba de su importe. */
  const cuadra = async () => {
    for (const l of t.db.prepare(`select l.id, l.importe, l.restante, coalesce((select sum(importe) from dolarones_movimientos where lote_id = l.id), 0) as suma from dolarones_lotes l where origen <> 'regalo'`).all() as Fila[]) {
      assert.equal(l.suma, l.restante, `lote ${JSON.stringify(l)}`);
      assert.ok(l.restante >= 0 && l.restante <= l.importe);
    }
    for (const v of t.db.prepare('select restante, importe from vales_dolarones').all() as Fila[]) assert.ok(v.restante >= 0 && v.restante <= v.importe);
    for (const v of t.db.prepare(`select v.id, v.devuelto, v.devuelto_cupon, v.devuelto_descontado, coalesce(sum(d.importe), 0) as dinero, coalesce(sum(d.cupon), 0) as cupon, coalesce(sum(d.descontado), 0) as descontado
      from ventas v left join devoluciones d on d.venta_id = v.id group by v.id`).all() as Fila[]) {
      assert.deepEqual([v.devuelto_cupon, v.devuelto_descontado, v.devuelto], [v.cupon, v.descontado, v.dinero + v.cupon + v.descontado], 'ventas y devoluciones dicen lo mismo');
    }
    // Cada comprobante impreso suma: piezas − lo descontado = dinero + cupón o abono + lo que volvió al saldo.
    for (const { id } of t.db.prepare('select distinct venta_id as id from devoluciones union select id from ventas where cancelada = 1').all() as Fila[]) {
      const ticket = (await pedir(`/api/ventas/${id}`)).cuerpo;
      const recibos: Fila[] = ticket.devoluciones.map((_: Fila, i: number) => comprobanteDevolucion(ticket, i));
      if (ticket.cancelada) recibos.push(comprobanteCancelacion(ticket));
      for (const r of recibos) {
        if (r.abono === undefined) assert.equal(r.piezas.reduce((s: number, p: Fila) => s + p.importe, 0) - (r.descontado ?? 0), r.dinero + (r.cupon ?? 0) + r.dolarones, JSON.stringify(r));
        if (r.en_tarjeta !== undefined) assert.equal(r.en_efectivo + r.en_tarjeta, r.dinero);
        assert.ok(Math.min(r.dinero, r.cupon ?? 0, r.en_efectivo ?? 0, r.en_tarjeta ?? 0) >= 0, JSON.stringify(r));
      }
    }
    const rep = (await t.pedir('/api/reportes/dolarones?dias=1')).cuerpo;
    assert.equal(rep.cuadre.ok, true, JSON.stringify(rep.cuadre));
    assert.equal(rep.cuadre.total.otros, 0, 'ningún movimiento sin clasificar');
  };
  return { ...t, pedir, como, cajera, gerencia, turno, alta, vender, liberar, gastar, linea, devolver, cancelar, cupon, cortar, venta, devoluciones, lote, stock, cuadra };
}

/** $500: una pieza de $200 y otra de $300, con socio. Gana 50 D y gasta `gasto` centavos de ellos en otro ticket. */
async function quinientos(t: ReturnType<typeof montar>, gasto: number, extra: Fila = {}) {
  const socio = await t.alta();
  const v = await t.vender([DOSCIENTOS, TRESCIENTOS], { cliente_id: socio.id, ...extra });
  assert.equal(v.ganados, 5000);
  if (gasto) await t.gastar(socio, gasto);
  assert.equal(t.lote(v.id).restante, 5000 - gasto);
  return { socio, id: v.id as string };
}

test('el ejemplo del Issue: $500, sus 50 D gastados, regresa una pieza de $200: se descuentan 20 y se devuelven $180', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  const antes = t.stock(DOSCIENTOS);

  // Sin haber visto el descuento no se escribe nada, ni siquiera con sesión de gerencia: se responde el desglose.
  const aviso = await t.devolver(id, DOSCIENTOS);
  assert.equal(aviso.status, 409, JSON.stringify(aviso.cuerpo));
  assert.equal(aviso.cuerpo.confirmar_descuento, true);
  assert.match(aviso.cuerpo.error, /Los Dolarones ganados con esta compra ya se usaron/);
  assert.deepEqual(aviso.cuerpo.desglose, { valor: 20000, gastados: 2000, devuelve: 18000, dolarones: 0 });
  assert.equal(t.devoluciones().length, 0);
  assert.equal(t.stock(DOSCIENTOS), antes);

  const uno = crypto.randomUUID();
  const r = await t.devolver(id, DOSCIENTOS, { id: uno, descuento: 2000 });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.devuelto, 18000);
  assert.equal(r.cuerpo.descontado, 2000);
  assert.deepEqual(t.venta(id), { devuelto: 20000, devuelto_cupon: 0, devuelto_descontado: 2000, cancelada: 0, cancelada_descontado: 0, dolarones_devueltos: 0 });
  const [d] = t.devoluciones();
  assert.deepEqual([d.importe, d.descontado, d.perdonado, d.defectuosa, d.aprobado_por], [18000, 2000, 0, 0, DUENO]);
  assert.equal(t.stock(DOSCIENTOS), antes + 1);
  assert.equal(t.lote(id).restante, 0);

  // Un reintento con el mismo id no devuelve otra vez.
  const otra = await t.devolver(id, DOSCIENTOS, { id: uno, descuento: 2000 });
  assert.deepEqual([otra.status, otra.cuerpo.duplicada, otra.cuerpo.importe], [200, true, 18000]);
  assert.equal(t.devoluciones().length, 1);
  assert.equal(t.stock(DOSCIENTOS), antes + 1);

  // El cajón: 500 de fondo + 500 de la venta − 180.
  const c = await t.cortar(50000 + 32000);
  assert.deepEqual([c.efectivo_ventas, c.efectivo_devoluciones, c.diferencia], [32000, 0, 0]);
  await t.cuadra();
});

test('gastados en parte: se descuenta solo lo que ya no está en su lote', async () => {
  const t = montar();
  // 35 D gastados, quedan 15: de los 20 que hay que retirar, 15 salen del saldo y 5 del dinero.
  const { id } = await quinientos(t, 3500);
  assert.deepEqual((await t.devolver(id, DOSCIENTOS)).cuerpo.desglose, { valor: 20000, gastados: 500, devuelve: 19500, dolarones: 0 });
  assert.equal((await t.devolver(id, DOSCIENTOS, { descuento: 500 })).cuerpo.devuelto, 19500);
  assert.equal(t.lote(id).restante, 0);

  // 10 D gastados, quedan 40: alcanza para retirar 20 y no hay nada que descontar (antes también se rechazaba).
  const b = await quinientos(t, 1000);
  const r = await t.devolver(b.id, DOSCIENTOS);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.devuelto, r.cuerpo.descontado], [20000, 0]);
  assert.equal(t.lote(b.id).restante, 2000);
  await t.cuadra();
});

test('dos devoluciones del mismo ticket descuentan en total lo gastado, ni más ni menos', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  assert.equal((await t.devolver(id, DOSCIENTOS, { descuento: 2000 })).status, 201);
  assert.deepEqual((await t.devolver(id, TRESCIENTOS)).cuerpo.desglose, { valor: 30000, gastados: 3000, devuelve: 27000, dolarones: 0 });
  assert.equal((await t.devolver(id, TRESCIENTOS, { descuento: 3000 })).cuerpo.devuelto, 27000);
  assert.deepEqual([t.venta(id).devuelto, t.venta(id).devuelto_descontado], [50000, 5000]);
  assert.equal((await t.cortar(55000)).diferencia, 0);
  await t.cuadra();
});

test('una pieza y luego el resto completo: el segundo descuento no repite el primero y el cajón cuadra', async () => {
  for (const [caja, contado] of [['Caja 1', 50000 + 50000 - 18000 - 27000]] as const) {
    const t = montar();
    const { id } = await quinientos(t, 5000);
    await t.devolver(id, DOSCIENTOS, { descuento: 2000 });
    const aviso = await t.cancelar(id);
    assert.equal(aviso.status, 409);
    assert.deepEqual(aviso.cuerpo.desglose, { valor: 30000, gastados: 3000, devuelve: 27000, dolarones: 0 });
    assert.equal(t.venta(id).cancelada, 0);
    const r = await t.cancelar(id, { descuento: 3000 });
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    assert.deepEqual([r.cuerpo.devuelto, r.cuerpo.descontado], [27000, 3000]);
    assert.deepEqual([t.venta(id).cancelada, t.venta(id).cancelada_descontado], [1, 3000]);
    const c = await t.cortar(contado, caja);
    assert.deepEqual([c.efectivo_ventas, c.efectivo_devoluciones, c.diferencia], [5000, 0, 0]);
    await t.cuadra();
  }
});

test('cancelar completo pasado el corte: sale lo que quedaba menos lo gastado', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  assert.equal((await t.cortar(100000)).diferencia, 0);
  assert.equal((await t.cancelar(id, { descuento: 5000 })).cuerpo.devuelto, 45000);
  const c = await t.cortar(50000 - 45000);
  assert.deepEqual([c.efectivo_ventas, c.efectivo_devoluciones, c.diferencia], [0, 45000, 0]);
  await t.cuadra();
});

test('el dinero sale de otra caja (#1251): cada cajón cuadra con lo que de verdad salió', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  await t.devolver(id, DOSCIENTOS, { descuento: 2000, caja: 'Caja 3' });
  await t.cancelar(id, { descuento: 3000, caja: 'Caja 3' });
  assert.equal((await t.cortar(100000)).diferencia, 0, 'la que cobró conserva los $500');
  const tres = await t.cortar(50000 - 18000 - 27000, 'Caja 3');
  assert.deepEqual([tres.efectivo_devoluciones, tres.diferencia], [45000, 0]);
  await t.cuadra();
});

test('pieza de FEP devuelta después del corte: a FEP se le resta el valor completo, haya descuento o no', async () => {
  for (const gasto of [0, 5000]) {
    const t = montar();
    t.db.prepare("update productos set propietario = 'fep' where id = ?").run(TRESCIENTOS);
    const { id } = await quinientos(t, gasto);
    assert.equal((await t.cortar(50000 + 50000)).fep_por_pagar, 30000);
    const r = await t.devolver(id, TRESCIENTOS, { descuento: gasto ? 3000 : 0 });
    assert.equal(r.cuerpo.devuelto, gasto ? 27000 : 30000, JSON.stringify(r.cuerpo));
    const c = await t.cortar(50000 - r.cuerpo.devuelto);
    assert.deepEqual([c.fep_por_pagar, c.diferencia], [-30000, 0], `gasto ${gasto}`);
  }
});

test('tarjeta y transferencia: lo descontado se queda en la terminal o en la cuenta', async () => {
  for (const forma of ['tarjeta', 'transferencia']) {
    for (const antes of [true, false]) {   // se devuelve antes o después del corte que contó la venta
      const t = montar();
      const { id } = await quinientos(t, 5000, { forma_pago: forma, efectivo: 0, ...(forma === 'transferencia' ? { clave_rastreo: 'INVENTADA0001', monto_transferido: 50000 } : {}) });
      const campo = forma === 'tarjeta' ? 'tarjeta_sistema' : 'transferencias';
      if (!antes) assert.equal((await t.cortar(50000))[campo], 50000);
      await t.devolver(id, DOSCIENTOS, { descuento: 2000 });
      await t.cancelar(id, { descuento: 3000 });
      const c = await t.cortar(50000);
      assert.deepEqual([c[campo], c.diferencia], [antes ? 5000 : -45000, 0], `${forma}, antes: ${antes}`);
      await t.cuadra();
    }
  }
  // Cobrado con tarjeta y regresado en efectivo: la terminal conserva los $500 y del cajón salen $180.
  const t = montar();
  const { id } = await quinientos(t, 5000, { forma_pago: 'tarjeta', efectivo: 0 });
  await t.devolver(id, DOSCIENTOS, { descuento: 2000, devolver_en: 'efectivo' });
  const c = await t.cortar(50000 - 18000);
  assert.deepEqual([c.tarjeta_sistema, c.efectivo_devoluciones, c.diferencia], [50000, 18000, 0]);
});

test('pago mixto: la pieza regresa en efectivo menos lo gastado; el ticket completo descuenta primero del efectivo', async () => {
  const t = montar();
  const a = await quinientos(t, 5000, { forma_pago: 'mixto', efectivo: 30000 });
  const pieza = await t.devolver(a.id, DOSCIENTOS, { descuento: 2000 });
  assert.deepEqual([pieza.cuerpo.devuelto, pieza.cuerpo.forma_pago], [18000, 'efectivo']);
  let c = await t.cortar(50000 + 30000 - 18000);
  assert.deepEqual([c.tarjeta_sistema, c.diferencia], [20000, 0]);

  // $30 en efectivo y $470 con tarjeta; 50 D gastados: el efectivo no sale y de la tarjeta se cancelan $450. Fondo del corte anterior: $500.
  for (const antes of [true, false]) {
    const u = montar();
    const b = await quinientos(u, 5000, { forma_pago: 'mixto', efectivo: 3000 });
    if (!antes) assert.equal((await u.cortar(53000)).tarjeta_sistema, 47000);
    const r = await u.cancelar(b.id, { descuento: 5000 });
    assert.deepEqual([r.cuerpo.devuelto, r.cuerpo.descontado, r.cuerpo.en_efectivo, r.cuerpo.en_tarjeta], [45000, 5000, 0, 45000]);
    const papel: Fila = comprobanteCancelacion((await u.pedir(`/api/ventas/${b.id}`)).cuerpo);
    assert.deepEqual([papel.dinero, papel.descontado, papel.en_efectivo, papel.en_tarjeta], [45000, 5000, 0, 45000], 'el comprobante dice lo mismo que el servidor');
    c = await u.cortar(antes ? 53000 : 50000);
    assert.deepEqual([c.tarjeta_sistema, c.diferencia], [antes ? 2000 : -45000, 0], `antes: ${antes}`);
    await u.cuadra();
  }
});

test('si lo gastado vale igual o más que la pieza no se cobra ni se perdona: aclaración presencial, sin escribir nada', async () => {
  const t = montar();
  const socio = await t.alta();
  // $500 exactos con una cuchara de $5: sin ella quedan $495 y se pierden 10 D, más que la pieza.
  t.db.prepare('update productos set precio = 19500 where id = ?').run(DOSCIENTOS);
  const v = await t.vender([DOSCIENTOS, TRESCIENTOS, BARATA], { cliente_id: socio.id });
  await t.gastar(socio, 5000);
  for (const extra of [{}, { descuento: 1000 }]) {
    for (const r of [await t.devolver(v.id, BARATA, extra), await t.cupon(v.id, BARATA, extra)]) {
      assert.equal(r.status, 409, JSON.stringify(r.cuerpo));
      assert.equal(r.cuerpo.confirmar_descuento, undefined);
      assert.match(r.cuerpo.error, /aclaración presencial/);
      assert.match(r.cuerpo.error, /\$10\.00.*\$5\.00/);
    }
  }
  assert.equal(t.devoluciones().length, 0);
  assert.deepEqual([t.venta(v.id).devuelto, t.lote(v.id).restante], [0, 0]);
  await t.cuadra();
});

test('el saldo cambia entre el cálculo y la escritura: no se escribe nada y se responde el desglose nuevo', async () => {
  const t = montar();
  const { socio, id } = await quinientos(t, 1000);
  // Quedan 40 D: devolver $200 no descuenta. Justo antes de escribir, otra caja gasta 30.
  const db = t.env.DB as unknown as { batch: (s: unknown[]) => Promise<unknown> };
  const original = db.batch;
  let coló = false;
  db.batch = async (s) => {
    if (!coló) { coló = true; db.batch = original; await t.gastar(socio, 3000); }
    return original(s);
  };
  const antes = t.stock(DOSCIENTOS);
  const r = await t.devolver(id, DOSCIENTOS);
  assert.equal(r.status, 409, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.confirmar_descuento, true);
  assert.deepEqual(r.cuerpo.desglose, { valor: 20000, gastados: 1000, devuelve: 19000, dolarones: 0 });
  assert.deepEqual([t.devoluciones().length, t.venta(id).devuelto, t.stock(DOSCIENTOS), t.lote(id).restante], [0, 0, antes, 1000]);
  assert.equal((await t.devolver(id, DOSCIENTOS, { descuento: 1000 })).status, 201);
  await t.cuadra();

  // Lo mismo al cancelar completo y con el importe anterior ya confirmado.
  const b = await quinientos(t, 1000);
  coló = false;
  db.batch = async (s) => {
    if (!coló) { coló = true; db.batch = original; await t.gastar(b.socio, 500); }
    return original(s);
  };
  const c = await t.cancelar(b.id, { descuento: 1000 });
  assert.deepEqual([c.status, c.cuerpo.confirmar_descuento, c.cuerpo.desglose?.gastados], [409, true, 1500]);
  assert.equal(t.venta(b.id).cancelada, 0);

  // Y en cupón o a la cuenta: ni cupón, ni abono, ni devolución.
  for (const a_cuenta of [false, true]) {
    const d = await quinientos(t, 1000);
    const cuantos = () => (t.db.prepare(`select (select count(*) from devoluciones) + (select count(*) from vales_dolarones) + (select count(*) from dolarones_lotes where origen = 'devolucion') as n`).get() as Fila).n;
    const habia = cuantos();
    coló = false;
    db.batch = async (s) => {
      if (!coló) { coló = true; db.batch = original; await t.gastar(d.socio, 3000); }
      return original(s);
    };
    const r2 = await t.cupon(d.id, DOSCIENTOS, { a_cuenta });
    assert.deepEqual([r2.status, r2.cuerpo.desglose?.gastados], [409, 1000], JSON.stringify(r2.cuerpo));
    assert.deepEqual([cuantos(), t.venta(d.id).devuelto], [habia, 0]);
  }
  await t.cuadra();
});

test('sin socio: el vale de la compra ya se usó y se descuenta igual, también en dos devoluciones', async () => {
  const t = montar();
  const v = await t.vender([DOSCIENTOS, TRESCIENTOS]);
  const vale = v.vale_emitido;
  assert.equal(vale.importe, 2500);
  await t.vender([PRODUCTO], { dolarones: 2500, codigo_vale: vale.codigo, caja: 'Caja 2' });
  // Quedan $300: el vale sería de 15 D, sobran 10.
  assert.deepEqual((await t.devolver(v.id, DOSCIENTOS)).cuerpo.desglose, { valor: 20000, gastados: 1000, devuelve: 19000, dolarones: 0 });
  assert.equal((await t.devolver(v.id, DOSCIENTOS, { descuento: 1000 })).status, 201);
  assert.equal((await t.devolver(v.id, TRESCIENTOS)).cuerpo.desglose.gastados, 1500);
  assert.equal((await t.cancelar(v.id, { descuento: 1500 })).cuerpo.devuelto, 28500);
  assert.equal((await t.cortar(50000 + 50000 - 19000 - 28500)).diferencia, 0);
  await t.cuadra();
});

test('el gasto se deshace después: los Dolarones que ya se pagaron al devolver son del cliente y no se retiran otra vez', async () => {
  const t = montar();
  const socio = await t.alta();
  const v = await t.vender([DOSCIENTOS, TRESCIENTOS], { cliente_id: socio.id });
  const otro = await t.gastar(socio, 5000);
  await t.devolver(v.id, DOSCIENTOS, { descuento: 2000 });
  assert.equal((await t.cancelar(otro.id, { caja: 'Caja 2' })).status, 200);
  assert.equal(t.lote(v.id).restante, 5000);
  // Del resto se retiran los 30 que quedaban por retirar; los 20 que pagó se le quedan.
  const r = await t.cancelar(v.id);
  assert.deepEqual([r.status, r.cuerpo.devuelto, r.cuerpo.descontado], [200, 30000, 0]);
  assert.equal(t.lote(v.id).restante, 2000);
  await t.cuadra();
});

test('bono de reinauguración gastado: se descuenta si la devolución lo hace perder y no se toca si se conserva', async () => {
  const bono = 15000;
  const t = montar();
  Object.assign(t.env, { REINAUG_INICIO: new Date(Date.now() - DIA).toISOString(), REINAUG_FIN: new Date(Date.now() + DIA).toISOString(),
    REINAUG_VENCE: new Date(Date.now() + 60 * DIA).toISOString(), REINAUG_MINIMO: '30000', REINAUG_CUPO: '200', REINAUG_TIENDAS: `soledad:${bono}` });
  const socio = await t.alta();
  const v = await t.vender([DOSCIENTOS, TRESCIENTOS], { cliente_id: socio.id });
  assert.equal(v.bono_reinauguracion, bono);
  await t.gastar(socio, bono);   // vence antes: sale del bono y los 50 D de la compra siguen enteros
  assert.equal(t.lote(v.id).restante, 5000);
  // Devolver $200 deja $300: conserva el bono; se retiran 20 D del saldo y no se descuenta nada.
  assert.deepEqual([(await t.devolver(v.id, DOSCIENTOS)).status, t.venta(v.id).devuelto_descontado], [201, 0]);
  // Lo demás lo hace perder: 150 D gastados.
  assert.deepEqual((await t.devolver(v.id, TRESCIENTOS)).cuerpo.desglose, { valor: 30000, gastados: bono, devuelve: 15000, dolarones: 0 });
  assert.equal((await t.devolver(v.id, TRESCIENTOS, { descuento: bono })).cuerpo.devuelto, 15000);
  await t.cuadra();
});

test('bono de noviembre gastado: devolver una pieza no lo toca; cancelar la compra lo descuenta', async () => {
  const t = montar();
  Object.assign(t.env, { PROMO_META_INICIO: new Date(Date.now() - DIA).toISOString(), PROMO_META_FIN: new Date(Date.now() + DIA).toISOString(), PROMO_META_VENCE: new Date(Date.now() + 60 * DIA).toISOString() });
  t.db.prepare('update productos set precio = 290000 where id = ?').run(TRESCIENTOS);
  const socio = await t.alta();
  const v = await t.vender([DOSCIENTOS, TRESCIENTOS], { cliente_id: socio.id });   // $3,100: 310 D y el bono de 300 D
  assert.equal(v.bono_promo, 30000);
  await t.gastar(socio, 20000);
  assert.equal((await t.devolver(v.id, DOSCIENTOS)).status, 201);
  const r = await t.cancelar(v.id);
  assert.deepEqual(r.cuerpo.desglose, { valor: 290000, gastados: 20000, devuelve: 270000, dolarones: 0 });
  assert.equal((await t.cancelar(v.id, { descuento: 20000 })).status, 200);
  await t.cuadra();
});

test('la cajera necesita aprobación para descontar, aunque sea dentro de los 5 minutos: PIN o solicitud, con el descuento confirmado', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  await t.cajera();
  const exige = await t.cancelar(id);
  assert.equal(exige.status, 403, JSON.stringify(exige.cuerpo));
  assert.equal(exige.cuerpo.requiere_aprobacion, true);
  assert.deepEqual(exige.cuerpo.desglose, { valor: 50000, gastados: 5000, devuelve: 45000, dolarones: 0 });
  assert.deepEqual(exige.cuerpo.duenos.map((d: Fila) => d.correo), [DUENO, SUP]);

  // Una caja con la página anterior manda el PIN sin haber visto el descuento: no se escribe nada y no gasta un intento del aprobador.
  const vieja = await t.cancelar(id, { aprobador: SUP, pin: '000000' });
  assert.deepEqual([vieja.status, vieja.cuerpo.confirmar_descuento], [409, true]);
  assert.equal((t.db.prepare('select count(*) as n from intentos_aprobacion').get() as Fila).n, 0);
  assert.equal((await t.cancelar(id, { solicitar: true })).status, 409);
  assert.equal((t.db.prepare('select count(*) as n from solicitudes').get() as Fila).n, 0);

  assert.equal((await t.cancelar(id, { aprobador: SUP, pin: '000000', descuento: 5000 })).status, 403);
  assert.equal(t.venta(id).cancelada, 0);
  assert.equal((await t.cancelar(id, { aprobador: SUP, pin: PIN_SUP, descuento: 5000 })).status, 200);
  assert.deepEqual([t.venta(id).cancelada, t.venta(id).cancelada_descontado], [1, 5000]);

  // Una pieza, con PIN.
  t.gerencia();
  const b = await quinientos(t, 5000);
  await t.turno(ANA, PIN_ANA);
  const pieza = await t.devolver(b.id, DOSCIENTOS);
  assert.deepEqual([pieza.status, pieza.cuerpo.desglose.devuelve], [403, 18000]);
  assert.equal((await t.devolver(b.id, DOSCIENTOS, { aprobador: SUP, pin: PIN_SUP })).status, 409);
  assert.equal((await t.devolver(b.id, DOSCIENTOS, { aprobador: SUP, pin: PIN_SUP, descuento: 2000 })).cuerpo.devuelto, 18000);
  assert.equal(t.devoluciones()[0].aprobado_por, SUP);
  t.gerencia();
  await t.cuadra();
});

test('a distancia: gerencia ve cuánto sale, y si el saldo cambió mientras esperaba la solicitud se rechaza sin mover nada', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  const b = await quinientos(t, 1000);
  const c = await quinientos(t, 5000);
  await t.cajera();
  const uno = crypto.randomUUID();
  assert.equal((await t.devolver(id, DOSCIENTOS, { id: uno, solicitar: true, descuento: 2000 })).status, 202);
  assert.equal((await t.devolver(b.id, DOSCIENTOS, { id: crypto.randomUUID(), solicitar: true })).status, 202);
  const total = (await t.cancelar(c.id, { solicitar: true, descuento: 5000 })).cuerpo.solicitud_id;
  t.gerencia();
  const lista = (await t.pedir('/api/solicitudes/cancelaciones')).cuerpo as unknown as Fila[];
  assert.deepEqual(lista.map((f) => f.por_devolver).sort(), [18000, 20000, 45000]);
  assert.match(lista.find((f) => f.id === uno)!.resumen, /\$180\.00.*\$20\.00/);
  assert.equal((await t.pedir(`/api/solicitudes/${uno}/resolver`, { aprobar: true })).status, 200);
  assert.deepEqual([t.devoluciones()[0].importe, t.devoluciones()[0].aprobado_por], [18000, DUENO]);
  assert.equal((await t.pedir(`/api/solicitudes/${total}/resolver`, { aprobar: true })).status, 200);
  assert.equal(t.venta(c.id).cancelada_descontado, 5000);

  // El socio b gasta otros 30 D antes de que respondan: lo que se pidió ($200) ya no es lo que corresponde.
  await t.gastar(b.socio, 3000);
  const pendiente = lista.find((f) => f.venta_id === b.id)!.id;
  const r = await t.pedir(`/api/solicitudes/${pendiente}/resolver`, { aprobar: true });
  assert.equal(r.status, 409, JSON.stringify(r.cuerpo));
  assert.match(r.cuerpo.error, /vuelve a pedirla/);
  assert.deepEqual([t.devoluciones().length, t.venta(b.id).devuelto], [1, 0]);
  assert.equal((t.db.prepare('select estado from solicitudes where id = ?').get(pendiente) as Fila).estado, 'rechazada');
  await t.cuadra();
});

test('en cupón: se descuenta del dinero antes de pasarlo a cupón, con aprobación y sin sacar nada del cajón', async () => {
  const t = montar();
  t.db.prepare(`insert into config (clave, valor) values ('cupon_porcentaje', '110') on conflict (clave) do update set valor = excluded.valor`).run();
  const { id } = await quinientos(t, 5000);
  await t.cajera();
  const exige = await t.cupon(id, DOSCIENTOS);
  assert.equal(exige.status, 403, JSON.stringify(exige.cuerpo));
  assert.deepEqual(exige.cuerpo.desglose, { valor: 20000, gastados: 2000, devuelve: 18000, dolarones: 0, cupon: 19800 });
  assert.equal((await t.cupon(id, DOSCIENTOS, { aprobador: SUP, pin: PIN_SUP })).status, 409);
  const uno = crypto.randomUUID();
  const r = await t.cupon(id, DOSCIENTOS, { id: uno, aprobador: SUP, pin: PIN_SUP, descuento: 2000 });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.cupon.importe, r.cuerpo.descontado], [19800, 2000]);
  assert.equal((await t.cupon(id, DOSCIENTOS, { id: uno, descuento: 2000 })).cuerpo.duplicada, true);
  assert.deepEqual(t.venta(id), { devuelto: 20000, devuelto_cupon: 18000, devuelto_descontado: 2000, cancelada: 0, cancelada_descontado: 0, dolarones_devueltos: 0 });
  t.gerencia();
  const c = await t.cortar(100000);
  assert.deepEqual([c.efectivo_ventas, c.diferencia], [50000, 0], 'no salió dinero');

  // A distancia, con todo lo que queda.
  await t.turno(ANA, PIN_ANA);
  const dos = crypto.randomUUID();
  assert.equal((await t.pedir(`/api/ventas/${id}/cupon`, { id: dos, lineas: 'todo', motivo: 'cambio', caja: 'Caja 1', solicitar: true, descuento: 3000 })).status, 202);
  t.gerencia();
  assert.equal((await t.pedir(`/api/solicitudes/${dos}/resolver`, { aprobar: true })).status, 200);
  assert.equal((t.db.prepare('select importe from vales_dolarones where id = ?').get(dos) as Fila).importe, 29700);
  await t.cuadra();
});

test('ticket pagado con anticipo: lo gastado baja primero lo pagado ese día y luego el cupón', async () => {
  for (const [anticipo, cupon, dinero] of [[10000, 10000, 35000], [47000, 45000, 0], [50000, 45000, 0]]) {
    const t = montar();
    const { id } = await quinientos(t, 5000);
    // El anticipo entró otro día: el ticket lo lleva aparte y el cajón de hoy solo cobró la diferencia.
    t.db.prepare('update ventas set anticipo = ?, efectivo = ? where id = ?').run(anticipo, 50000 - anticipo, id);
    const aviso = await t.cancelar(id);
    assert.equal(aviso.cuerpo.desglose.devuelve, 45000);
    const r = await t.cancelar(id, { descuento: 5000 });
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    assert.deepEqual([r.cuerpo.cupon.importe, r.cuerpo.devuelto], [cupon, dinero], `anticipo ${anticipo}`);
    const papel: Fila = comprobanteCancelacion((await t.pedir(`/api/ventas/${id}`)).cuerpo);
    assert.deepEqual([papel.cupon, papel.dinero, papel.descontado], [cupon, dinero, 5000], 'el comprobante dice lo mismo que el servidor');
    assert.equal((await t.cortar(50000 + (50000 - anticipo) - dinero)).diferencia, 0, `anticipo ${anticipo}`);
    await t.cuadra();
  }
});

/* ---------- pieza defectuosa: valor completo, sin regresar a la existencia ---------- */

test('defectuosa: se devuelve el valor completo aunque los Dolarones ya se gastaron, y la pieza no vuelve a la venta', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  const antes = t.stock(DOSCIENTOS);
  const uno = crypto.randomUUID();
  const r = await t.devolver(id, DOSCIENTOS, { id: uno, defectuosa: true, motivo: 'no enciende' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.devuelto, r.cuerpo.descontado, r.cuerpo.defectuosa], [20000, 0, true]);
  const [d] = t.devoluciones();
  assert.deepEqual([d.importe, d.descontado, d.perdonado, d.defectuosa, d.motivo, d.aprobado_por], [20000, 0, 2000, 1, 'no enciende', DUENO]);
  assert.equal(t.stock(DOSCIENTOS), antes);
  // La salida queda como merma, el registro que ya existe para lo dañado, y la vista de movimientos suma cero.
  const merma = t.db.prepare("select motivo, cantidad, antes, despues, venta_id, razon, ajustado_por, tienda from conteo_ajustes where producto_id = ?").all(DOSCIENTOS).map((f) => ({ ...f }));
  assert.deepEqual(merma, [{ motivo: 'merma', cantidad: 1, antes: antes + 1, despues: antes, venta_id: id, razon: 'defectuosa', ajustado_por: DUENO, tienda: 'soledad' }]);
  const tipos = t.db.prepare("select tipo, cantidad from movimientos_existencia where producto_id = ? and tipo in ('devolucion', 'merma')").all(DOSCIENTOS) as Fila[];
  assert.equal(tipos.reduce((s, f) => s + f.cantidad, 0), 0);
  // Reintentar no la da de baja dos veces.
  assert.equal((await t.devolver(id, DOSCIENTOS, { id: uno, defectuosa: true })).cuerpo.duplicada, true);
  assert.equal((t.db.prepare('select count(*) as n from conteo_ajustes').get() as Fila).n, 1);
  // Lo perdonado ya quedó saldado: la otra pieza, por gusto, descuenta solo lo suyo.
  assert.equal((await t.devolver(id, TRESCIENTOS)).cuerpo.desglose.gastados, 3000);
  assert.equal((await t.cortar(50000 + 50000 - 20000)).diferencia, 0);
  await t.cuadra();
});

test('defectuosa: lo que el socio no ha gastado sí se retira, y sin socio el vale se trata igual', async () => {
  const t = montar();
  const { id } = await quinientos(t, 3500);
  assert.equal((await t.devolver(id, DOSCIENTOS, { defectuosa: true })).cuerpo.devuelto, 20000);
  assert.deepEqual([t.lote(id).restante, t.devoluciones()[0].perdonado], [0, 500]);

  const v = await t.vender([DOSCIENTOS, TRESCIENTOS]);
  await t.vender([PRODUCTO], { dolarones: 2500, codigo_vale: v.vale_emitido.codigo, caja: 'Caja 2' });
  assert.equal((await t.devolver(v.id, DOSCIENTOS, { defectuosa: true })).cuerpo.devuelto, 20000);
  assert.equal((await t.devolver(v.id, TRESCIENTOS)).cuerpo.desglose.gastados, 1500, 'lo perdonado no se cobra después');
  await t.cuadra();
});

test('defectuosa: solo gerencia la aprueba (ni la cajera ni la supervisora), con motivo', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  await t.cajera();
  assert.equal((await t.devolver(id, DOSCIENTOS, { defectuosa: true, motivo: ' ' })).status, 400);
  const exige = await t.devolver(id, DOSCIENTOS, { defectuosa: true });
  assert.equal(exige.status, 403);
  assert.deepEqual(exige.cuerpo.duenos.map((d: Fila) => d.correo), [DUENO]);
  assert.equal((await t.devolver(id, DOSCIENTOS, { defectuosa: true, aprobador: SUP, pin: PIN_SUP })).status, 404, 'el PIN de la supervisora no sirve aquí');
  await t.turno(SUP, PIN_SUP);
  assert.equal((await t.devolver(id, DOSCIENTOS, { defectuosa: true })).status, 403);
  assert.equal((await t.cupon(id, DOSCIENTOS, { defectuosa: true })).status, 403);
  assert.equal(t.devoluciones().length, 0);
  assert.equal((await t.devolver(id, DOSCIENTOS, { defectuosa: true, aprobador: DUENO, pin: PIN_DUENO })).status, 201);
  assert.equal(t.devoluciones()[0].aprobado_por, DUENO);

  // A distancia: la solicitud dice que es defectuosa y al aprobarse no regresa a la existencia.
  const antes = t.stock(TRESCIENTOS);
  const uno = crypto.randomUUID();
  assert.equal((await t.devolver(id, TRESCIENTOS, { id: uno, defectuosa: true, solicitar: true })).status, 202);
  t.gerencia();
  assert.match(((await t.pedir('/api/solicitudes/cancelaciones')).cuerpo as unknown as Fila[])[0].resumen, /defectuosa/i);
  assert.equal((await t.pedir(`/api/solicitudes/${uno}/resolver`, { aprobar: true })).status, 200);
  const d = t.devoluciones().find((x) => x.id === uno)!;
  assert.deepEqual([d.importe, d.defectuosa, t.stock(TRESCIENTOS)], [30000, 1, antes]);
  await t.cuadra();
});

test('defectuosa en cupón y en una sucursal: cupón completo y la merma queda en esa tienda', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values ('salk@prueba.mx', 'Salk', 'dueno', 1, 'salk', '', '')`).run();
  t.como('salk@prueba.mx');
  const antes = t.stock(DOSCIENTOS);
  const r = await t.cupon(id, DOSCIENTOS, { defectuosa: true, caja: 'Salk 1' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.cupon.importe, r.cuerpo.descontado], [20000, 0]);
  assert.equal(t.stock(DOSCIENTOS), antes);
  assert.equal((t.db.prepare('select coalesce(sum(unidades), 0) as n from existencia_tienda where producto_id = ?').get(DOSCIENTOS) as Fila).n, 0);
  const m = t.db.prepare("select antes, despues, tienda from conteo_ajustes where motivo = 'merma'").get() as Fila;
  assert.deepEqual({ ...m }, { antes: 1, despues: 0, tienda: 'salk' });
  t.gerencia();
  await t.cuadra();
});

/* ---------- abono a la cuenta del socio ---------- */

test('a la cuenta del socio: abona lo mismo que el cupón, sirve para pagar y no gana Dolarones ni bonos', async () => {
  const t = montar();
  const { socio, id } = await quinientos(t, 0);
  const uno = crypto.randomUUID();
  const r = await t.cupon(id, DOSCIENTOS, { id: uno, a_cuenta: true });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.cupon, undefined);
  assert.equal(r.cuerpo.abono.importe, 20000);
  const abono = t.db.prepare('select * from dolarones_lotes where id = ?').get(uno) as Fila;
  assert.deepEqual([abono.cliente_id, abono.origen, abono.venta_id, abono.importe, abono.restante], [socio.id, 'devolucion', null, 20000, 20000]);
  assert.ok(abono.disponible_desde <= new Date().toISOString());
  assert.ok(Date.parse(abono.vence_en) > Date.now() + 360 * DIA, 'la misma vigencia que lo demás de la cuenta');
  assert.equal((t.db.prepare('select count(*) as n from vales_dolarones').get() as Fila).n, 0);
  assert.deepEqual(t.db.prepare('select tipo, importe from dolarones_movimientos where venta_id = ? order by id').all(id).map((m) => ({ ...m })),
    [{ tipo: 'compra', importe: 5000 }, { tipo: 'reverso_compra', importe: -2000 }, { tipo: 'devolucion', importe: 20000 }]);

  // Reintento: ni otro abono ni otra devolución.
  const otra = await t.cupon(id, DOSCIENTOS, { id: uno, a_cuenta: true });
  assert.deepEqual([otra.cuerpo.duplicada, otra.cuerpo.abono.importe], [true, 20000]);
  assert.equal(t.devoluciones().length, 1);
  assert.deepEqual([t.devoluciones()[0].cupon, t.devoluciones()[0].lote_id, t.devoluciones()[0].vale_id], [20000, uno, null]);

  // Paga con él un ticket de $250 sin esperar: lo pagado con el abono no gana nada.
  const pago = await t.vender([PRODUCTO], { cliente_id: socio.id, dolarones: 20000, codigo_socio: await codigoPrueba(t.db, socio.id) });
  assert.equal(pago.ganados, 0);
  assert.equal((t.db.prepare('select restante from dolarones_lotes where id = ?').get(uno) as Fila).restante, 0);
  // Del cajón no salió nada: $500 de la venta y $50 del segundo ticket.
  const c = await t.cortar(50000 + 50000 + 5000);
  assert.deepEqual([c.efectivo_ventas, c.diferencia], [55000, 0]);
  // En el reporte va aparte de lo ganado por comprar.
  const rep = (await t.pedir('/api/reportes/dolarones?dias=1')).cuerpo;
  assert.deepEqual(rep.por_origen.filter((o: Fila) => o.origen === 'abono').map((o: Fila) => [o.nombre, o.emitido, o.canjeado]), [['Abono por devolución', 20000, 20000]]);
  assert.equal(rep.periodo.costo, 0, 'pagar con el abono no es costo del programa: era dinero del cliente');
  // El ticket ya no se cancela completo: ese dinero se quedó en el cajón.
  assert.match((await t.cancelar(id)).cuerpo.error, /pieza por pieza/);
  await t.cuadra();
});

test('a la cuenta con Dolarones gastados: descuenta, pide aprobación y respeta el porcentaje del cupón', async () => {
  const t = montar();
  t.db.prepare(`insert into config (clave, valor) values ('cupon_porcentaje', '90') on conflict (clave) do update set valor = excluded.valor`).run();
  const { id } = await quinientos(t, 5000);
  await t.cajera();
  assert.deepEqual((await t.cupon(id, DOSCIENTOS, { a_cuenta: true })).cuerpo.desglose, { valor: 20000, gastados: 2000, devuelve: 18000, dolarones: 0, cupon: 16200 });
  const r = await t.cupon(id, DOSCIENTOS, { a_cuenta: true, aprobador: SUP, pin: PIN_SUP, descuento: 2000 });
  assert.equal(r.cuerpo.abono.importe, 16200);
  assert.equal(t.devoluciones()[0].aprobado_por, SUP);
  // A distancia también: la solicitud recuerda que va a la cuenta.
  const dos = crypto.randomUUID();
  assert.equal((await t.cupon(id, TRESCIENTOS, { id: dos, a_cuenta: true, solicitar: true, descuento: 3000 })).status, 202);
  t.gerencia();
  assert.match(((await t.pedir('/api/solicitudes/cancelaciones')).cuerpo as unknown as Fila[])[0].resumen, /cuenta/);
  assert.equal((await t.pedir(`/api/solicitudes/${dos}/resolver`, { aprobar: true })).status, 200);
  assert.equal((t.db.prepare('select importe from dolarones_lotes where id = ?').get(dos) as Fila).importe, 24300);
  await t.cuadra();
});

test('a la cuenta: solo con socio en el ticket', async () => {
  const t = montar();
  const v = await t.vender([DOSCIENTOS, TRESCIENTOS]);
  const r = await t.cupon(v.id, DOSCIENTOS, { a_cuenta: true });
  assert.equal(r.status, 409);
  assert.match(r.cuerpo.error, /no tiene socio/);
  assert.equal(t.devoluciones().length, 0);
});

/* ---------- reportes ---------- */

test('los reportes cuadran: lo vendido baja el valor completo y la lista de devoluciones dice lo que salió', async () => {
  const t = montar();
  const { id } = await quinientos(t, 5000);
  await t.devolver(id, DOSCIENTOS, { descuento: 2000 });
  await t.cancelar(id, { descuento: 3000 });
  const rep = (await t.pedir('/api/reportes?dias=1')).cuerpo;
  assert.equal(rep.resumen.total, 25000, 'solo queda el otro ticket');
  assert.equal(rep.cancelaciones.total, 45000);
  const control = (await t.pedir('/api/reportes/control?dias=1')).cuerpo;
  assert.match(JSON.stringify(control), /50000/);
  const hoy = (await t.pedir('/api/ventas')).cuerpo;
  assert.equal(hoy.total, 25000 - 5000);
  await t.cuadra();
});

/* ---------- lo que ve la caja ---------- */

test('el desglose enseña valor, Dolarones gastados y lo que se devuelve, y guarda lo que la caja confirma', () => {
  const html = pintarDesglose({ valor: 20000, gastados: 2000, devuelve: 18000, dolarones: 0 });
  assert.match(html, /data-gastados="2000"/);
  assert.match(html, /Valor de lo que se devuelve<\/td><td class="num">\$200\.00[\s\S]*ya gastados<\/td><td class="num">− \$20\.00[\s\S]*Se devuelve<\/td><td class="num">\$180\.00/);
  assert.match(pintarDesglose({ valor: 20000, gastados: 2000, devuelve: 18000, dolarones: 0, cupon: 18000 }, 'cuenta'), /Se devuelve a la cuenta del socio<\/td><td class="num">180\.00 D/);
  const defectuosa = pintarDesglose({ valor: 20000, gastados: 0, perdonados: 2000, devuelve: 20000, dolarones: 0 });
  assert.match(defectuosa, /no se descuentan<\/td><td class="num">20\.00 D[\s\S]*Se devuelve<\/td><td class="num">\$200\.00/);
  assert.match(defectuosa, /data-gastados="0"/);
  assert.equal(pintarDesglose({ valor: 20000, gastados: 0, devuelve: 20000, dolarones: 0 }), '', 'sin nada gastado la pantalla queda como siempre');
});

test('el formulario ofrece la pieza defectuosa siempre y el abono solo con socio; el ticket completo no tiene defectuosa', () => {
  const socio = formularioPieza(1, 1, 100, 'efectivo', false, false, true);
  assert.match(socio, /type="checkbox" class="defectuosa"/);
  assert.match(socio, /data-cupon-linea="1" data-a-cuenta>Abonar a la cuenta del socio/);
  const sin = formularioPieza(1, 1, 100, 'efectivo');
  assert.match(sin, /class="defectuosa"/);
  assert.doesNotMatch(sin, /data-a-cuenta/);
  assert.doesNotMatch(formularioPieza(1, 1, 100, 'efectivo', true, false, true), /data-a-cuenta/, 'pagado con cupón: solo cupón');
  assert.match(formularioTodo(100, 'efectivo', 0, 0, true), /data-cupon-todo data-a-cuenta/);
  assert.doesNotMatch(formularioTodo(100, 'efectivo'), /data-a-cuenta|defectuosa/);
  assert.doesNotMatch(formularioTodo(null, 'efectivo', 0, 0, true), /data-a-cuenta/, 'mayoreo: ni cupón ni abono');
});
