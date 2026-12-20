// node --test src/reinauguracion.test.ts
// Bono de reinauguración (Issue #1069): 150 D por una compra de $300 o más en dinero, una vez por socio, con cupo por tienda.
// Regla pura + SQLite real con todas las migraciones, como promo-meta.test.ts (#684).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reinauguracion, sentenciasDeVenta, disponibleDesde } from './dolarones.ts';
import { BASES } from './legal.ts';
import { tienda, codigoPrueba, PRODUCTO, DUENO } from './prueba-d1.ts';

const DIA = 86_400_000;
const BONO = 15_000;   // 150 D
const MINIMO = 30_000; // $300
const config = (extra: Record<string, string> = {}) => ({
  REINAUG_INICIO: new Date(Date.now() - DIA).toISOString(),
  REINAUG_FIN: new Date(Date.now() + 7 * DIA).toISOString(),
  REINAUG_VENCE: new Date(Date.now() + 60 * DIA).toISOString(),
  REINAUG_MINIMO: String(MINIMO),
  REINAUG_CUPO: '200',
  REINAUG_TIENDAS: `salk:${BONO},romero:${BONO}`,
  ...extra,
});

/* ---------- reglas puras ---------- */

test('reinauguracion: apagada si falta o está mal cualquier dato', () => {
  const ok = { REINAUG_INICIO: '2026-12-18T06:00:00Z', REINAUG_FIN: '2026-12-26T06:00:00Z', REINAUG_VENCE: '2027-02-01T06:00:00Z',
    REINAUG_MINIMO: '30000', REINAUG_CUPO: '200', REINAUG_TIENDAS: 'salk:15000, romero:15000' };
  assert.deepEqual(reinauguracion(ok as unknown as Env), {
    inicio: '2026-12-18T06:00:00.000Z', fin: '2026-12-26T06:00:00.000Z', vence: '2027-02-01T06:00:00.000Z',
    minimo: 30000, cupo: 200, tiendas: { salk: 15000, romero: 15000 },
  });
  const malos: [string, string | undefined][] = [
    ['REINAUG_INICIO', undefined], ['REINAUG_FIN', ''], ['REINAUG_VENCE', 'febrero'], ['REINAUG_FIN', '2026-99-99T00:00:00Z'],
    ['REINAUG_FIN', '2026-12-18T06:00:00Z'],     // fin = inicio
    ['REINAUG_VENCE', '2026-12-26T06:00:00Z'],   // vence con el fin: el bono no alcanzaría a usarse
    ['REINAUG_MINIMO', undefined], ['REINAUG_MINIMO', '0'], ['REINAUG_MINIMO', '300.50'], ['REINAUG_MINIMO', '-1'],
    ['REINAUG_CUPO', ''], ['REINAUG_CUPO', '0'], ['REINAUG_CUPO', 'doscientos'],
    ['REINAUG_TIENDAS', undefined], ['REINAUG_TIENDAS', ''], ['REINAUG_TIENDAS', 'salk'], ['REINAUG_TIENDAS', 'salk:0'],
    ['REINAUG_TIENDAS', 'salk:150.5'], ['REINAUG_TIENDAS', 'salk:15000,salk:15000'], ['REINAUG_TIENDAS', 'salk:15000,'], ['REINAUG_TIENDAS', ':15000'],
  ];
  for (const [campo, malo] of malos) assert.equal(reinauguracion({ ...ok, [campo]: malo } as unknown as Env), null, `${campo}=${malo}`);
  assert.equal(reinauguracion({} as Env), null);
});

/* ---------- con D1 ---------- */

const CUENTAS = { soledad: { correo: DUENO, caja: 'Caja 1' }, salk: { correo: 'salk@prueba.mx', caja: 'Salk 1' }, romero: { correo: 'romero@prueba.mx', caja: 'Romero 1' } } as const;
type Sucursal = keyof typeof CUENTAS;
let telefonos = 4460000000;

function abrir(encendida: Record<string, string> | false = config()) {
  const t = tienda();
  for (const s of ['salk', 'romero'] as const) {
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, ?, 'dueno', 1, ?, '', '')`).run(CUENTAS[s].correo, s, s);
    t.db.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, ?, 1000, '')`).run(PRODUCTO, s);
  }
  if (encendida) Object.assign(t.env, encendida);
  const como = (s: Sucursal) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = CUENTAS[s].correo; };
  const alta = async () => {
    como('soledad');
    const r = await t.pedir('/api/socios', { id: crypto.randomUUID(), nombre: 'Cliente', telefono: String(telefonos++), acepta_bases: true, declara_mayor_edad: true });
    await t.pedir('/api/portal/llegada', { codigo: await codigoPrueba(t.db, r.cuerpo.id) });
    return r.cuerpo as Record<string, any>;
  };
  /** Venta de `piezas` piezas de `precio` centavos cada una en esa sucursal; `dolarones` se paga con saldo. */
  const comprar = async (s: Sucursal, socio: Record<string, any> | null, precio: number, extra: Record<string, unknown> = {}, piezas = 1) => {
    como(s);
    t.db.prepare('update productos set precio = ? where id = ?').run(precio, PRODUCTO);
    const dolarones = Number(extra.dolarones ?? 0);
    const total = precio * piezas;
    return t.pedir('/api/ventas', { id: crypto.randomUUID(), ...(socio ? { cliente_id: socio.id } : {}), lineas: [{ producto_id: PRODUCTO, cantidad: piezas }],
      forma_pago: 'efectivo', efectivo: total - dolarones, caja: CUENTAS[s].caja,
      ...(dolarones ? { codigo_socio: await codigoPrueba(t.db, socio!.id) } : {}), ...extra });
  };
  const bonos = () => t.db.prepare("select * from dolarones_lotes where origen = 'reinauguracion' order by rowid").all() as
    { id: string; cliente_id: string; venta_id: string | null; importe: number; restante: number; disponible_desde: string; vence_en: string }[];
  /** Saldo canjeable de tipo 'compra' sin venta, para pagar parte de un ticket con Dolarones. */
  const darSaldo = (socio: Record<string, any>, centavos: number) => t.db.prepare(
    `insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
     values (?, ?, 'compra', null, ?, ?, '2026-01-01', '2099-01-01', '2026-01-01')`).run(crypto.randomUUID(), socio.id, centavos, centavos);
  return { ...t, como, alta, comprar, bonos, darSaldo };
}

test('mínimo exacto: $299.99 no da bono y $300 sí, además del 10 % de siempre', async () => {
  const t = abrir();
  const [a, b] = [await t.alta(), await t.alta()];
  const corta = await t.comprar('salk', a, MINIMO - 1);
  assert.equal(corta.status, 201, JSON.stringify(corta.cuerpo));
  assert.equal(corta.cuerpo.bono_reinauguracion, 0);
  assert.equal(t.bonos().length, 0);

  const justa = await t.comprar('salk', b, MINIMO);
  assert.equal(justa.cuerpo.bono_reinauguracion, BONO);
  assert.equal(justa.cuerpo.ganados, 3_000, 'el 10 % normal no cambia');
  const [lote] = t.bonos();
  assert.deepEqual([lote.cliente_id, lote.venta_id, lote.importe, lote.restante], [b.id, null, BONO, BONO]);
  assert.equal(lote.vence_en, new Date(t.env.REINAUG_VENCE!).toISOString());
  assert.equal(lote.disponible_desde, disponibleDesde(new Date()), 'se usa desde la medianoche siguiente');
  assert.deepEqual({ ...t.db.prepare('select tipo, importe, venta_id from dolarones_movimientos where lote_id = ?').get(lote.id) },
    { tipo: 'reinauguracion', importe: BONO, venta_id: justa.cuerpo.id });
  assert.equal(justa.cuerpo.saldo.por_liberar, 3_000 + BONO);
  // La reimpresión del ticket (detalle con ?imprimir=1) trae el bono para su renglón.
  const detalle = (await t.pedir(`/api/ventas/${justa.cuerpo.id}?imprimir=1`, undefined, 'GET')).cuerpo;
  assert.equal(detalle.socio.bono_reinauguracion, BONO);
  t.db.close();
});

test('cuenta el dinero pagado, no el total: con Dolarones el ticket de $500 con $300 en dinero sí, con $200 no', async () => {
  const t = abrir();
  const [a, b] = [await t.alta(), await t.alta()];
  t.darSaldo(a, 30_000); t.darSaldo(b, 30_000);
  const bajo = await t.comprar('romero', a, 50_000, { dolarones: 30_000 });   // $500 total, $200 en dinero
  assert.equal(bajo.status, 201, JSON.stringify(bajo.cuerpo));
  assert.equal(bajo.cuerpo.bono_reinauguracion, 0);
  const justo = await t.comprar('romero', b, 60_000, { dolarones: 30_000 });  // $600 total, $300 en dinero
  assert.equal(justo.status, 201, JSON.stringify(justo.cuerpo));
  assert.equal(justo.cuerpo.bono_reinauguracion, BONO);
  assert.equal(t.bonos().length, 1);
  t.db.close();
});

test('una vez por socio en toda la promoción: ni en la misma tienda ni en la otra', async () => {
  const t = abrir();
  const socio = await t.alta();
  assert.equal((await t.comprar('salk', socio, MINIMO)).cuerpo.bono_reinauguracion, BONO);
  assert.equal((await t.comprar('salk', socio, 2 * MINIMO)).cuerpo.bono_reinauguracion, 0);
  const otra = await t.comprar('romero', socio, 2 * MINIMO);
  assert.equal(otra.status, 201);
  assert.equal(otra.cuerpo.bono_reinauguracion, 0);
  assert.equal(t.bonos().length, 1);
  t.db.close();
});

test('cupo por tienda: el último lugar lo toma uno solo y la otra tienda tiene el suyo', async () => {
  const t = abrir(config({ REINAUG_CUPO: '2' }));
  const socios = [await t.alta(), await t.alta(), await t.alta(), await t.alta()];
  assert.equal((await t.comprar('salk', socios[0], MINIMO)).cuerpo.bono_reinauguracion, BONO);
  assert.equal((await t.comprar('salk', socios[1], MINIMO)).cuerpo.bono_reinauguracion, BONO);
  const lleno = await t.comprar('salk', socios[2], MINIMO);
  assert.equal(lleno.status, 201, 'sin cupo la venta se cobra igual');
  assert.equal(lleno.cuerpo.bono_reinauguracion, 0);
  assert.equal(lleno.cuerpo.ganados, 3_000);
  assert.equal((await t.comprar('romero', socios[2], MINIMO)).cuerpo.bono_reinauguracion, BONO, 'Romero lleva su propio cupo');
  assert.equal(t.bonos().length, 3);
  t.db.close();
});

test('#927: lo pagado con un cupón impreso (papel) no cuenta como dinero para el mínimo del bono', async () => {
  const t = abrir(config());
  const socio = await t.alta();
  const preparar = (papel: number) => sentenciasDeVenta(t.env, { ventaId: crypto.randomUUID(), clienteId: socio.id, dolarones: 0, papel, codigo: '',
    total: MINIMO, autor: 'caja', ahora: new Date(), tienda: 'salk' });
  const conCupon = await preparar(100);   // $300 de ticket, $1 con cupón: $299 en dinero
  assert.ok(conCupon.ok);
  assert.equal(conCupon.bono_reinauguracion, 0);
  const soloDinero = await preparar(0);
  assert.ok(soloDinero.ok);
  assert.equal(soloDinero.bono_reinauguracion, BONO);
  t.db.close();
});

test('dos ventas por el último lugar del cupo, o dos del mismo socio, dejan un solo bono (la precondición va en el batch)', async () => {
  const t = abrir(config({ REINAUG_CUPO: '1' }));
  const [a, b] = [await t.alta(), await t.alta()];
  const hora = new Date();
  const preparar = (cliente: string, ventaId = crypto.randomUUID()) =>
    sentenciasDeVenta(t.env, { ventaId, clienteId: cliente, dolarones: 0, codigo: '', total: MINIMO, autor: 'caja', ahora: hora, tienda: 'salk' });
  const venta = (id: string, cliente: string) => t.env.DB.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, cliente_id, dolarones, tienda)
    values (?, ?, 'efectivo', ?, 0, ?, ?, ?, 0, 'salk')`).bind(id, MINIMO, MINIMO, hora.toISOString(), hora.toISOString(), cliente);

  // Las dos cajas leyeron el estado antes de que cualquiera escribiera.
  const [x, y] = [crypto.randomUUID(), crypto.randomUUID()];
  const [pa, pb] = await Promise.all([preparar(a.id, x), preparar(b.id, y)]);
  assert.ok(pa.ok && pb.ok);
  assert.equal(pa.bono_reinauguracion, BONO);
  assert.equal(pb.bono_reinauguracion, BONO, 'las dos esperaban ganarlo');
  await t.env.DB.batch([venta(x, a.id), ...pa.sentencias]);
  await t.env.DB.batch([venta(y, b.id), ...pb.sentencias]);
  assert.equal(t.bonos().length, 1);
  assert.equal(t.bonos()[0].cliente_id, a.id);
  assert.equal(t.db.prepare("select count(*) as n from dolarones_movimientos where tipo = 'reinauguracion'").get()!.n, 1, 'sin lote no hay movimiento');

  // Mismo socio, dos cajas a la vez, con cupo de sobra.
  Object.assign(t.env, { REINAUG_CUPO: '50' });
  const c = await t.alta();
  const [p1, p2] = [crypto.randomUUID(), crypto.randomUUID()];
  const [qa, qb] = await Promise.all([preparar(c.id, p1), preparar(c.id, p2)]);
  assert.ok(qa.ok && qb.ok);
  await t.env.DB.batch([venta(p1, c.id), ...qa.sentencias]);
  await t.env.DB.batch([venta(p2, c.id), ...qb.sentencias]);
  assert.equal(t.bonos().filter((l) => l.cliente_id === c.id).length, 1);
  t.db.close();
});

test('cancelar la venta retira el bono y libera su lugar; si ya se gastó, la cancelación no procede', async () => {
  const t = abrir(config({ REINAUG_CUPO: '1' }));
  const [a, b, c] = [await t.alta(), await t.alta(), await t.alta()];
  const primera = await t.comprar('salk', a, MINIMO);
  assert.equal(primera.cuerpo.bono_reinauguracion, BONO);
  assert.equal((await t.comprar('salk', b, MINIMO)).cuerpo.bono_reinauguracion, 0, 'cupo lleno');

  assert.equal((await t.pedir(`/api/ventas/${primera.cuerpo.id}/cancelar`, { motivo: 'prueba', caja: 'Salk 1' })).status, 200);
  assert.equal(t.bonos()[0].restante, 0);
  assert.equal(t.db.prepare("select sum(importe) as n from dolarones_movimientos where lote_id = ?").get(t.bonos()[0].id)!.n, 0);
  // #1079: reimprimir el ticket cancelado ya no anuncia el bono retirado.
  assert.equal((await t.pedir(`/api/ventas/${primera.cuerpo.id}?imprimir=1`, undefined, 'GET')).cuerpo.socio.bono_reinauguracion, 0);
  // Como en #684: el lugar se libera y el socio de la venta cancelada puede volver a ganarlo con otra compra.
  const nueva = await t.comprar('salk', c, MINIMO);
  assert.equal(nueva.cuerpo.bono_reinauguracion, BONO);
  assert.equal(t.bonos().length, 2);
  const otra = await t.comprar('salk', a, MINIMO);
  assert.equal(otra.cuerpo.bono_reinauguracion, 0, 'el cupo de 1 volvió a llenarse');

  // El bono gastado detiene la cancelación (igual que lo ganado por compra).
  t.db.prepare("update dolarones_lotes set disponible_desde = '2026-01-01' where origen = 'reinauguracion'").run();
  t.db.prepare("update dolarones_lotes set restante = 0 where origen = 'regalo'").run();
  const gasto = await t.comprar('salk', c, 25_000, { dolarones: 10_000 });
  assert.equal(gasto.status, 201, JSON.stringify(gasto.cuerpo));
  const lote = t.bonos().find((l) => l.cliente_id === c.id)!;
  assert.equal(t.db.prepare('select restante from dolarones_lotes where id = ?').get(lote.id)!.restante, BONO - 10_000);
  const r = await t.pedir(`/api/ventas/${nueva.cuerpo.id}/cancelar`, { motivo: 'prueba', caja: 'Salk 1' });
  assert.equal(r.status, 409);
  assert.equal(t.db.prepare('select cancelada from ventas where id = ?').get(nueva.cuerpo.id)!.cancelada, 0);
  assert.equal(t.db.prepare('select restante from dolarones_lotes where id = ?').get(lote.id)!.restante, BONO - 10_000);
  t.db.close();
});

test('devolución parcial: bajo el mínimo retira el bono y libera el lugar; en $300 exactos lo conserva', async () => {
  const t = abrir(config({ REINAUG_CUPO: '2' }));
  const [a, b, c] = [await t.alta(), await t.alta(), await t.alta()];
  const devolver = async (ventaId: string, cantidad = 1) => {
    const lineaId = (await t.pedir(`/api/ventas/${ventaId}`, undefined, 'GET')).cuerpo.lineas[0].id;
    return t.pedir(`/api/ventas/${ventaId}/lineas/${lineaId}/cancelar`, { id: crypto.randomUUID(), cantidad, motivo: 'no le quedo', caja: 'Salk 1' });
  };
  // 3 piezas de $150 = $450: devolver una deja $300 exactos: el bono se queda.
  const vA = await t.comprar('salk', a, 15_000, {}, 3);
  assert.equal(vA.cuerpo.bono_reinauguracion, BONO);
  assert.equal((await devolver(vA.cuerpo.id)).status, 201);
  assert.equal(t.bonos()[0].restante, BONO);
  const enTicket = async () => (await t.pedir(`/api/ventas/${vA.cuerpo.id}?imprimir=1`, undefined, 'GET')).cuerpo.socio.bono_reinauguracion;
  assert.equal(await enTicket(), BONO, 'bono conservado: la reimpresión lo sigue mostrando');
  // Devolver otra deja $150: bajo el mínimo, se retira.
  const baja = await devolver(vA.cuerpo.id);
  assert.equal(baja.status, 201, JSON.stringify(baja.cuerpo));
  assert.equal(t.bonos()[0].restante, 0);
  assert.equal(t.db.prepare("select count(*) as n from dolarones_movimientos where tipo = 'reverso_reinauguracion'").get()!.n, 1);
  assert.equal(await enTicket(), 0, '#1079: bono retirado, la reimpresión no lo anuncia');

  // 2 piezas de $200 = $400: devolver una deja $200: se retira de una vez.
  const vB = await t.comprar('salk', b, 20_000, {}, 2);
  assert.equal(vB.cuerpo.bono_reinauguracion, BONO);
  assert.equal((await devolver(vB.cuerpo.id)).status, 201);
  assert.equal(t.bonos().find((l) => l.cliente_id === b.id)!.restante, 0);
  // Los dos bonos retirados liberaron sus lugares: el cupo de 2 alcanza para otro socio.
  assert.equal((await t.comprar('salk', c, MINIMO)).cuerpo.bono_reinauguracion, BONO);
  // Una devolución sobre un bono ya retirado no falla ni lo retira otra vez.
  const lineas = (await t.pedir(`/api/ventas/${vB.cuerpo.id}`, undefined, 'GET')).cuerpo;
  assert.equal(lineas.cancelada, 0);
  assert.equal((await devolver(vB.cuerpo.id)).status, 201);
  assert.equal(t.db.prepare("select count(*) as n from dolarones_movimientos where tipo = 'reverso_reinauguracion' and lote_id = ?").get(t.bonos().find((l) => l.cliente_id === b.id)!.id)!.n, 1);
  t.db.close();
});

test('si el socio ya gastó el bono, la devolución que lo retiraría se detiene', async () => {
  const t = abrir();
  const a = await t.alta();
  const venta = await t.comprar('salk', a, 20_000, {}, 2);
  assert.equal(venta.cuerpo.bono_reinauguracion, BONO);
  t.db.prepare("update dolarones_lotes set disponible_desde = '2026-01-01' where origen = 'reinauguracion'").run();
  t.db.prepare("update dolarones_lotes set restante = 0 where origen = 'regalo'").run();
  assert.equal((await t.comprar('salk', a, 25_000, { dolarones: 10_000 })).status, 201);
  const lineaId = (await t.pedir(`/api/ventas/${venta.cuerpo.id}`, undefined, 'GET')).cuerpo.lineas[0].id;
  const r = await t.pedir(`/api/ventas/${venta.cuerpo.id}/lineas/${lineaId}/cancelar`, { id: crypto.randomUUID(), cantidad: 1, motivo: 'prueba', caja: 'Salk 1' });
  assert.equal(r.status, 409);
  assert.equal(t.db.prepare('select cancelada_cantidad from venta_lineas where id = ?').get(lineaId)!.cancelada_cantidad, 0);
  t.db.close();
});

test('tienda que no participa, ticket sin socio y venta de Soledad: no hay bono', async () => {
  const t = abrir();
  const socio = await t.alta();
  const soledad = await t.comprar('soledad', socio, 2 * MINIMO);
  assert.equal(soledad.status, 201);
  assert.equal(soledad.cuerpo.bono_reinauguracion, 0);
  const mostrador = await t.comprar('salk', null, 2 * MINIMO);
  assert.equal(mostrador.status, 201);
  assert.equal(mostrador.cuerpo.bono_reinauguracion, 0);
  assert.equal(t.bonos().length, 0);
  // Y el mismo socio, en una tienda que sí participa, todavía puede ganarlo.
  assert.equal((await t.comprar('romero', socio, MINIMO)).cuerpo.bono_reinauguracion, BONO);
  t.db.close();
});

test('apagada o a medias, la venta y el saldo son los de siempre', async () => {
  const { REINAUG_INICIO, ...sinInicio } = config();
  const casos: Record<string, string>[] = [{}, sinInicio, config({ REINAUG_CUPO: 'muchos' }), config({ REINAUG_TIENDAS: 'salk' }),
    config({ REINAUG_MINIMO: '300.00' }), config({ REINAUG_VENCE: new Date(Date.now() - DIA).toISOString() })];
  for (const caso of casos) {
    const t = abrir(false);
    Object.assign(t.env, caso);
    const socio = await t.alta();
    const r = await t.comprar('salk', socio, 70_000);
    assert.equal(r.status, 201, JSON.stringify(caso));
    assert.equal(r.cuerpo.bono_reinauguracion, 0, JSON.stringify(caso));
    assert.deepEqual(r.cuerpo.saldo, { disponible: 50_000, por_liberar: 7_000, regalo_disponible: 50_000 });
    assert.equal(t.bonos().length, 0);
    t.db.close();
  }
});

test('venta sin red: cuenta la hora real de la venta, no la del servidor', async () => {
  const t = abrir();
  const [a, b] = [await t.alta(), await t.alta()];
  // Registrada hoy pero cobrada antes de que empezara la promoción: no cuenta.
  const antes = await t.comprar('salk', a, MINIMO, { creado_en: new Date(Date.now() - 3 * DIA).toISOString() });
  assert.equal(antes.status, 201, JSON.stringify(antes.cuerpo));
  assert.equal(antes.cuerpo.bono_reinauguracion, 0);
  // Cobrada dentro de la ventana aunque la promoción ya haya terminado al sincronizar: cuenta.
  Object.assign(t.env, { REINAUG_INICIO: new Date(Date.now() - 10 * DIA).toISOString(), REINAUG_FIN: new Date(Date.now() - 5 * DIA).toISOString() });
  const dentro = await t.comprar('romero', b, MINIMO, { creado_en: new Date(Date.now() - 7 * DIA).toISOString() });
  assert.equal(dentro.status, 201, JSON.stringify(dentro.cuerpo));
  assert.equal(dentro.cuerpo.bono_reinauguracion, BONO);
  const ahora = await t.comprar('romero', a, MINIMO);
  assert.equal(ahora.cuerpo.bono_reinauguracion, 0, 'una venta de hoy cae fuera de esa ventana');
  assert.equal(t.bonos().length, 1);
  t.db.close();
});

test('reintentar el mismo folio no duplica el bono y repite el aviso', async () => {
  const t = abrir();
  const socio = await t.alta();
  const venta = { id: crypto.randomUUID(), cliente_id: socio.id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25_000, caja: 'Salk 1' };
  t.db.prepare('update productos set precio = ? where id = ?').run(MINIMO, PRODUCTO);
  t.como('salk');
  const primera = await t.pedir('/api/ventas', { ...venta, efectivo: MINIMO });
  assert.equal(primera.status, 201, JSON.stringify(primera.cuerpo));
  assert.equal(primera.cuerpo.bono_reinauguracion, BONO);
  const otra = await t.pedir('/api/ventas', { ...venta, efectivo: MINIMO });
  assert.equal(otra.cuerpo.duplicada, true);
  assert.equal(otra.cuerpo.bono_reinauguracion, BONO);
  assert.equal(t.bonos().length, 1);
  t.db.close();
});

test('/cm enciende el bono sin desplegar, rechaza datos mal formados y muestra los bonos por tienda contra el cupo', async () => {
  const t = abrir(false);
  const c = config();
  assert.equal((await t.pedir('/api/cm', { env: { REINAUG_TIENDAS: 'salk:15000,salk:15000' } }, 'PUT')).status, 400);
  assert.equal((await t.pedir('/api/cm', { env: { REINAUG_TIENDAS: 'norte:15000' } }, 'PUT')).status, 400);
  assert.equal((await t.pedir('/api/cm', { env: { REINAUG_TIENDAS: 'salk:150.5' } }, 'PUT')).status, 400);
  assert.equal((await t.pedir('/api/cm', { env: { REINAUG_MINIMO: '0' } }, 'PUT')).status, 400);
  assert.equal((await t.pedir('/api/cm', { env: { REINAUG_CUPO: 'x' } }, 'PUT')).status, 400);
  assert.equal((await t.pedir('/api/cm', { env: { REINAUG_INICIO: c.REINAUG_FIN, REINAUG_FIN: c.REINAUG_INICIO } }, 'PUT')).status, 400);
  assert.equal((await t.pedir('/api/cm', undefined, 'GET')).cuerpo.reinauguracion, null, 'apagado: nada que mostrar');

  const guardado = await t.pedir('/api/cm', { env: { ...c, REINAUG_TIENDAS: 'salk:15000, romero:15000' } }, 'PUT');
  assert.equal(guardado.status, 200, JSON.stringify(guardado.cuerpo));
  // #1079: la respuesta del guardado ya trae la tarjeta encendida, sin recargar.
  assert.deepEqual(guardado.cuerpo.reinauguracion, [{ tienda: 'salk', bonos: 0, cupo: 200 }, { tienda: 'romero', bonos: 0, cupo: 200 }]);
  const socio = await t.alta();
  assert.equal((await t.comprar('salk', socio, MINIMO)).cuerpo.bono_reinauguracion, BONO);
  const estado = (await t.pedir('/api/cm', undefined, 'GET')).cuerpo;
  assert.deepEqual(estado.reinauguracion, [{ tienda: 'salk', bonos: 1, cupo: 200 }, { tienda: 'romero', bonos: 0, cupo: 200 }]);
  assert.equal(estado.env_overrides.find((e: { clave: string }) => e.clave === 'REINAUG_TIENDAS').efectivo, 'salk:15000,romero:15000');
  // Heredar del wrangler (sin valor) lo apaga otra vez.
  assert.equal((await t.pedir('/api/cm', { env: { REINAUG_CUPO: null } }, 'PUT')).cuerpo.reinauguracion, null);
  t.db.close();
});

test('las bases publicadas traen el 7 ter y wrangler pide aceptar esa misma versión', () => {
  assert.ok(BASES.includes('\n7 ter. Bono de reinauguración de diciembre de 2026\n'));
  const version = /^Versión (\S+),/m.exec(BASES)![1];
  for (const archivo of ['wrangler.jsonc', 'wrangler.sandbox.jsonc'])
    assert.ok(readFileSync(archivo, 'utf8').includes(`"BASES_APROBADAS_VERSION": "${version}"`), archivo);
  assert.equal(version, '2026-12-v12');   // v12 (#1195): código del portal o de WhatsApp (puntos 8 y 9) sobre la v11
  assert.ok(BASES.includes('al domingo 20 de diciembre de 2026 a las 23:59:59'));
});

test('la caja, el ticket, el portal y la guía conocen el bono; wrangler lo deja apagado', () => {
  const caja = readFileSync('public/caja.html', 'utf8');
  assert.match(caja, /if \(cuerpo\.bono_reinauguracion > 0\) socioTicket\.bono_reinauguracion = cuerpo\.bono_reinauguracion;/);
  assert.match(caja, /Bono de reinauguración: \+\$\{dolares\(socioTicket\.bono_reinauguracion\)\}/);
  assert.match(caja, /Bono de reinauguración: \+\$\{dolares\(cuerpo\.bono_reinauguracion\)\}/);
  assert.match(readFileSync('public/impresora.js', 'utf8'), /venta\.socio\.bono_reinauguracion\) partes\.push\(renglonMonto\('Bono reinauguracion \(desde manana\)'/);
  assert.match(readFileSync('public/portal.js', 'utf8'), /origen === 'reinauguracion'/);
  for (const archivo of ['wrangler.jsonc', 'wrangler.sandbox.jsonc']) {
    const sinComentarios = readFileSync(archivo, 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    assert.doesNotMatch(sinComentarios, /REINAUG_/, `${archivo}: el bono debe quedar apagado`);
  }
});
