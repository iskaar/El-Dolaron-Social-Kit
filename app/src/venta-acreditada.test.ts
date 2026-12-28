// node --test src/venta-acreditada.test.ts
// #1142: la venta de un pedido se acredita a la tienda que atendió al cliente (ventas.tienda_acreditada); el dinero, la existencia, el corte y las
// devoluciones siguen siendo de la tienda de la caja que cobró (ventas.tienda).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { apartarRevendedora, tiendaQueAtendio } from './pedidos.ts';
import { semanasBono, lunesDe } from './equipo.ts';
import { hoyTienda } from './reportes.ts';

const CAJERA = { soledad: 'cajasoledad@prueba.mx', salk: 'cajasalk@prueba.mx', romero: 'cajaromero@prueba.mx' } as const;
const CAJA = { soledad: 'Caja 1', salk: 'Salk 1', romero: 'Romero 1' } as const;
const REVENDEDORA = 'revsin@prueba.mx';
type T = keyof typeof CAJERA;

function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    (?, 'Caja Soledad', 'cajero', 1, '', '', ''), (?, 'Caja Salk', 'cajero', 1, 'salk', '', ''), (?, 'Caja Romero', 'cajero', 1, 'romero', '', ''),
    (?, 'Rev Sin', 'revendedora', 1, '', '', '')`).run(CAJERA.soledad, CAJERA.salk, CAJERA.romero, REVENDEDORA);
  for (const clave of ['salk', 'romero'])
    t.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, ?, 10, '')").run(PRODUCTO, clave);
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const pedir = (quien: string, ruta: string, cuerpo?: unknown, metodo = cuerpo === undefined ? 'GET' : 'POST') => { como(quien); return t.pedir(ruta, cuerpo, metodo); };
  /** Apartado con anticipo levantado en la caja de `desde`, para recoger en `recoge`. */
  const apartar = async (desde: T, recoge: T) => {
    const r = await pedir(CAJERA[desde], '/api/pedidos', { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], cliente: 'Cliente Prueba',
      telefono: '4441234567', entrega: 'tienda', anticipo: 10000, forma_pago: 'efectivo', caja: CAJA[desde], recoge_en: recoge });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return r.cuerpo.pedido as { id: string; saldo: number; folio: number };
  };
  /** Un apartado sin caja (como /vender): lo levanta una cuenta, sin dinero. */
  const apartarDesdeVender = async (correo: string, recoge: T) => {
    const r = await apartarRevendedora(new Request('https://x/api/vender/apartar', { method: 'POST', body: JSON.stringify({
      id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], cliente: 'Cliente Prueba', telefono: '4441234567', entrega: 'tienda', recoge_en: recoge }) }) as never,
    t.env, t.ctx as never, correo);
    const cuerpo = (await r.json()) as { pedido: { id: string } };
    assert.equal(r.status, 201, JSON.stringify(cuerpo));
    return cuerpo.pedido;
  };
  /** Cobra el pedido en una caja de `en` (el ticket lleva el saldo como anticipo). */
  const cobrar = async (pedido: { id: string; saldo: number }, en: T) => {
    const id = crypto.randomUUID();
    const r = await pedir(CAJERA[en], '/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000 - pedido.saldo,
      caja: CAJA[en], pedido_id: pedido.id, anticipo: pedido.saldo });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return id;
  };
  /** `tienda_acreditada` es la que leen los reportes (vacía = la de la caja); `guardada`, lo que dice la columna. */
  const venta = (id: string) => ({ ...t.db.prepare(`select tienda, coalesce(nullif(tienda_acreditada, ''), tienda) as tienda_acreditada, anticipo, total, tienda_acreditada as guardada
    from ventas where id = ?`).get(id) } as { tienda: string; tienda_acreditada: string; anticipo: number; total: number; guardada: string });
  const unidades = (clave: string) => (t.db.prepare('select unidades from existencia_tienda where producto_id = ? and tienda = ?').get(PRODUCTO, clave) as { unidades: number }).unidades;
  const ventasDe = async (clave = '') => {
    const r = await pedir(DUENO, `/api/reportes/resumen?dias=1${clave ? `&tienda=${clave}` : ''}`);
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    return r.cuerpo as { totales: { ventas: number; tickets: number }; tiendas: { clave: string; totales: { ventas: number }; meta: { avance_pct: number } | null }[] | null };
  };
  return { ...t, como, pedir, apartar, apartarDesdeVender, cobrar, venta, unidades, ventasDe };
}

test('levantado en Salk con anticipo, recoge y se liquida en Romero: el dinero y la pieza son de Romero, la venta completa es de Salk', async () => {
  const m = montar();
  m.db.prepare("insert into config (clave, valor) values ('meta_ventas_mes_salk', '10000000'), ('meta_ventas_mes_romero', '10000000')").run();
  const pedido = await m.apartar('salk', 'romero');
  const id = await m.cobrar(pedido, 'romero');
  assert.deepEqual(m.venta(id), { tienda: 'romero', tienda_acreditada: 'salk', anticipo: 10000, total: 25000, guardada: 'salk' });
  // El corte de Salk cuenta el anticipo; el de Romero, la liquidación. La existencia sale de Romero, donde estaba la pieza.
  const corte = (t: T) => m.pedir(CAJERA[t], '/api/cortes', { id: crypto.randomUUID(), caja: CAJA[t], efectivo_contado: 1, tarjeta_terminal: 0 });
  const cSalk = await corte('salk'), cRomero = await corte('romero');
  assert.deepEqual([cSalk.status, cRomero.status], [201, 201], JSON.stringify([cSalk.cuerpo, cRomero.cuerpo]));
  assert.deepEqual([cSalk.cuerpo.efectivo_ventas, cRomero.cuerpo.efectivo_ventas], [10000, 15000]);
  assert.deepEqual([m.unidades('salk'), m.unidades('romero')], [10, 9]);
  // Ventas por tienda, comparativo y meta: toda la venta es de Salk.
  const salk = await m.ventasDe('salk'), romero = await m.ventasDe('romero'), todas = await m.ventasDe();
  assert.deepEqual([salk.totales.ventas, salk.totales.tickets, romero.totales.ventas, romero.totales.tickets], [25000, 1, 0, 0]);
  const porTienda = Object.fromEntries(todas.tiendas!.map((x) => [x.clave, x]));
  assert.deepEqual([porTienda.salk.totales.ventas, porTienda.romero.totales.ventas, porTienda.soledad.totales.ventas], [25000, 0, 0]);
  assert.ok(porTienda.salk.meta!.avance_pct > 0 && porTienda.romero.meta!.avance_pct === 0, 'la meta de Salk avanza, la de Romero no');
  // La suma de las tres tiendas es el total del negocio.
  assert.equal(todas.tiendas!.reduce((s, x) => s + x.totales.ventas, 0), todas.totales.ventas);
  assert.equal(todas.totales.ventas, 25000);
  // /reportes: ventas y lista de tickets de Salk; el dinero (forma de pago) sigue en la caja donde entró.
  const reporte = async (clave: string) => (await m.pedir(DUENO, `/api/reportes?dias=1&tienda=${clave}&partes=resumen,forma_pago`)).cuerpo as
    { resumen: { total: number }; por_forma_pago: { forma_pago: string; total: number }[] };
  const efectivo = (r: Awaited<ReturnType<typeof reporte>>) => r.por_forma_pago.find((f) => f.forma_pago === 'efectivo')?.total ?? 0;
  const [rSalk, rRomero] = [await reporte('salk'), await reporte('romero')];
  assert.deepEqual([rSalk.resumen.total, rRomero.resumen.total], [25000, 0]);
  assert.deepEqual([efectivo(rSalk), efectivo(rRomero)], [10000, 15000]);
  const tickets = async (clave: string) => (await m.pedir(DUENO, `/api/reportes/tickets?dias=1&tienda=${clave}`)).cuerpo as { tickets: { id: string; tienda: string; tienda_acreditada: string }[] };
  assert.deepEqual((await tickets('salk')).tickets.map((x) => [x.id, x.tienda, x.tienda_acreditada]), [[id, 'romero', 'salk']]);
  assert.deepEqual((await tickets('romero')).tickets, []);
  // «Ventas de hoy» de la caja de Romero sigue leyendo la tienda que cobró; la de Salk no la ve.
  const hoy = async (t: T) => (await m.pedir(CAJERA[t], '/api/ventas?lista=1')).cuerpo as unknown as { id: string }[];
  assert.deepEqual([(await hoy('romero')).map((x) => x.id), (await hoy('salk')).map((x) => x.id)], [[id], []]);
  // El bono de la tienda (línea, metas, bolsa) lee la acreditada.
  const [semana] = await semanasBono(m.env, [lunesDe(hoyTienda())], undefined, true);
  assert.deepEqual(semana.tiendas.map((x) => [x.tienda, x.ventas]), [['soledad', 0], ['salk', 25000], ['romero', 0]]);
  // #1252: con anticipo la cancelación la aprueba gerencia; el anticipo regresa en cupón y a Salk se le resta lo que le sumó.
  const pedida = await m.pedir(CAJERA.romero, `/api/ventas/${id}/cancelar`, { motivo: 'prueba', caja: 'Romero 1', solicitar: true });
  assert.equal(pedida.status, 202, JSON.stringify(pedida.cuerpo));
  assert.equal((await m.pedir(DUENO, `/api/solicitudes/${(pedida.cuerpo as { solicitud_id: string }).solicitud_id}/resolver`, { aprobar: true })).status, 200);
  assert.deepEqual([(await m.ventasDe('salk')).totales.ventas, (await m.ventasDe()).totales.ventas], [0, 0]);
});

test('recogido en la misma tienda que lo levantó: todo igual que hoy', async () => {
  const m = montar();
  const id = await m.cobrar(await m.apartar('salk', 'salk'), 'salk');
  assert.deepEqual(m.venta(id), { tienda: 'salk', tienda_acreditada: 'salk', anticipo: 10000, total: 25000, guardada: '' }, 'misma tienda: la columna queda vacía');
  assert.deepEqual([(await m.ventasDe('salk')).totales.ventas, (await m.ventasDe('romero')).totales.ventas], [25000, 0]);
});

test('pedido del portal (o de una revendedora sin tienda) que se recoge en Romero: se acredita a Romero', async () => {
  const m = montar();
  const portal = await m.apartarDesdeVender(REVENDEDORA, 'romero');
  m.db.prepare("update pedidos set vendedora = 'portal' where id = ?").run(portal.id);
  const revendedora = await m.apartarDesdeVender(REVENDEDORA, 'romero');
  for (const p of [portal, revendedora]) {
    const id = await m.cobrar({ id: p.id, saldo: 0 }, 'romero');
    assert.deepEqual([m.venta(id).tienda, m.venta(id).tienda_acreditada], ['romero', 'romero']);
  }
});

test('levantado desde /vender por una cuenta de personal de Salk, recoge en Soledad: se acredita a Salk; cancelarlo le resta a Salk', async () => {
  const m = montar();
  const pedido = await m.apartarDesdeVender(CAJERA.salk, 'soledad');
  const id = await m.cobrar({ id: pedido.id, saldo: 0 }, 'soledad');
  assert.deepEqual([m.venta(id).tienda, m.venta(id).tienda_acreditada], ['soledad', 'salk']);
  assert.deepEqual([(await m.ventasDe('salk')).totales.ventas, (await m.ventasDe('soledad')).totales.ventas], [25000, 0]);
  // La pieza vuelve a la tienda que cancela (R3 de #793); el ticket deja de sumarle a Salk.
  const r = await m.pedir(CAJERA.soledad, `/api/ventas/${id}/cancelar`, { motivo: 'prueba' });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual([(await m.ventasDe('salk')).totales.ventas, (await m.ventasDe()).totales.ventas], [0, 0]);
});

test('venta de mostrador, sin pedido: se acredita a la tienda que la cobra', async () => {
  const m = montar();
  const id = crypto.randomUUID();
  const r = await m.pedir(CAJERA.romero, '/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, caja: CAJA.romero });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([m.venta(id).tienda, m.venta(id).tienda_acreditada], ['romero', 'romero']);
  assert.deepEqual([(await m.ventasDe('romero')).totales.ventas, (await m.ventasDe('salk')).totales.ventas], [25000, 0]);
});

test('una venta anterior a la migración (tienda_acreditada vacía) se acredita a la tienda de su caja', async () => {
  const m = montar();
  const id = await m.cobrar(await m.apartar('salk', 'salk'), 'salk');
  m.db.prepare("update ventas set tienda_acreditada = '' where id = ?").run(id);
  assert.deepEqual([(await m.ventasDe('salk')).totales.ventas, (await m.ventasDe('romero')).totales.ventas], [25000, 0]);
});

test('un saldo a favor de un pedido cancelado que se gasta en otra tienda es venta de mostrador de la caja que cobra', async () => {
  const m = montar();
  const pedido = await m.apartar('salk', 'salk');
  assert.equal((await m.pedir(CAJERA.salk, `/api/pedidos/${pedido.folio}/cancelar`, {})).status, 200);
  const id = await m.cobrar(pedido, 'romero');
  assert.deepEqual([m.venta(id).tienda, m.venta(id).tienda_acreditada], ['romero', 'romero']);
});

test('tiendaQueAtendio: caja, luego cuenta de personal (sin tienda = Soledad), luego donde se entrega', () => {
  const pedido = (caja: string) => ({ caja, recoge_en: 'romero' });
  assert.equal(tiendaQueAtendio(pedido('Salk 2'), null), 'salk');
  assert.equal(tiendaQueAtendio(pedido('Salk 2'), { tienda: 'romero', roles: 'cajero' }), 'salk', 'la caja manda sobre la cuenta');
  assert.equal(tiendaQueAtendio(pedido(''), { tienda: 'salk', roles: 'cajero' }), 'salk');
  assert.equal(tiendaQueAtendio(pedido(''), { tienda: '', roles: 'cajero' }), 'soledad', 'personal sin tienda cuenta como Soledad');
  assert.equal(tiendaQueAtendio(pedido(''), { tienda: '', roles: 'revendedora' }), 'romero', 'revendedora sin tienda: donde se entrega');
  assert.equal(tiendaQueAtendio(pedido(''), { tienda: 'salk', roles: 'revendedora' }), 'salk', 'revendedora con tienda: la suya');
  assert.equal(tiendaQueAtendio(pedido(''), null), 'romero', 'portal y pago en línea: donde se entrega');
});
