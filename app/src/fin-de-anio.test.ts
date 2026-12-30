// node --test src/fin-de-anio.test.ts
// Fin de año (Issue #1335): solo el 31/12/2026, 50 D por cada $100 en dinero, en cuenta y en vale, para usar del 1 al 31/01/2027.
// Worker + SQLite real con el reloj de JavaScript fijo en ese día.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dolaronesGanados, enFinDeAnio, FIN_DE_ANIO, guiaVale } from '../public/venta.js';
import { textoFaltaDolarones } from '../public/dolarones-faltan.js';
import { reclamarVale } from './vales.ts';
import { tienda, codigoPrueba, PRODUCTO } from './prueba-d1.ts';

const MEDIODIA = '2026-12-31T18:00:00.000Z';
const [INICIO, FIN, VENCE] = ['2026-12-31T06:00:00.000Z', '2027-01-01T06:00:00.000Z', '2027-02-01T05:59:59.000Z'];   // vence así para que el ticket diga 31/01/2027, no 01/02

/** La pieza de la tienda de prueba cuesta $250: `cantidad` piezas en efectivo. */
function abrir(c: TestContext, ahora = MEDIODIA, encendida = true) {
  c.mock.timers.enable({ apis: ['Date'], now: Date.parse(ahora) });
  const t = tienda();
  c.after(() => t.db.close());
  t.env.VALES_ABIERTOS = 'si';
  if (encendida) t.env.FIN_DE_ANIO = 'si';
  const reloj = (iso: string) => c.mock.timers.setTime(Date.parse(iso));
  const socio = async (telefono = '4440000001') => (await t.pedir('/api/socios', { id: crypto.randomUUID(), nombre: 'Cliente', telefono,
    acepta_bases: true, declara_mayor_edad: true })).cuerpo.id as string;
  const vender = async (cliente_id: string | null, cantidad = 1, extra: Record<string, unknown> = {}) => {
    const r = await t.pedir('/api/ventas', { id: crypto.randomUUID(), ...(cliente_id ? { cliente_id } : {}), lineas: [{ producto_id: PRODUCTO, cantidad }],
      forma_pago: 'efectivo', efectivo: 25000 * cantidad, caja: 'Caja 1', ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return r.cuerpo;
  };
  const lote = (venta: string) => ({ ...t.db.prepare('select importe, restante, disponible_desde, vence_en from dolarones_lotes where venta_id = ?').get(venta) });
  const vale = (venta: string) => ({ ...t.db.prepare('select importe, restante, disponible_desde, vence_en from vales_dolarones where venta_id = ?').get(venta) });
  const devolverUna = async (venta: string) => {
    const linea = (await t.pedir(`/api/ventas/${venta}`, undefined, 'GET')).cuerpo.lineas[0].id;
    const r = await t.pedir(`/api/ventas/${venta}/lineas/${linea}/cancelar`, { id: crypto.randomUUID(), cantidad: 1, motivo: 'talla', caja: 'Caja 1' });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  };
  return { ...t, reloj, socio, vender, lote, vale, devolverUna };
}

test('la regla: el 31 completo, hora de la tienda, y nada más; sin hora manda la tasa de siempre', () => {
  assert.deepEqual([FIN_DE_ANIO.inicio, FIN_DE_ANIO.fin, FIN_DE_ANIO.vence], [INICIO, FIN, VENCE]);
  assert.deepEqual(['2026-12-31T05:59:59.999Z', INICIO, '2027-01-01T05:59:59.999Z', FIN].map((h) => enFinDeAnio(h)), [false, true, true, false]);
  assert.deepEqual([enFinDeAnio(null), enFinDeAnio('no es fecha')], [false, false]);
  assert.deepEqual([9999, 10000, 19999, 25000, 199900].map((p) => dolaronesGanados(p, 10, MEDIODIA)), [0, 5000, 5000, 10000, 95000]);
  assert.deepEqual([dolaronesGanados(25000), dolaronesGanados(25000, 5), dolaronesGanados(25000, 10, FIN)], [2000, 1000, 2000]);
});

test('socio y sin socio ganan 50 D por cada $100 y se usan del 1 al 31 de enero', async (c) => {
  const t = abrir(c);
  const id = await t.socio();
  const conSocio = await t.vender(id), sinSocio = await t.vender(null);
  const esperado = { importe: 10000, restante: 10000, disponible_desde: FIN, vence_en: VENCE };
  assert.equal(conSocio.ganados, 10000);
  assert.equal(conSocio.vale_emitido, null);
  assert.deepEqual(t.lote(conSocio.id), esperado);
  assert.equal(sinSocio.vale_emitido.importe, 10000);
  assert.deepEqual(t.vale(sinSocio.id), esperado);

  const buscar = async (iso: string) => { t.reloj(iso); return (await t.pedir('/api/vales/buscar', { codigo: sinSocio.vale_emitido.codigo })).status; };
  assert.deepEqual([await buscar('2027-01-01T05:59:59.000Z'), await buscar(FIN), await buscar('2027-02-01T05:59:58.000Z'), await buscar(VENCE)], [403, 200, 200, 403]);
});

test('lo pagado con Dolarones no cuenta tampoco ese día', async (c) => {
  const t = abrir(c);
  const id = await t.socio();
  await t.pedir('/api/portal/llegada', { codigo: await codigoPrueba(t.db, id) });
  const saldo = '2026-12-01T00:00:00.000Z';
  t.db.prepare(`insert into dolarones_lotes (id, cliente_id, origen, importe, restante, disponible_desde, vence_en, creado_en)
    values ('previo', ?, 'referido', 10000, 10000, ?, '2027-06-01T00:00:00.000Z', ?)`).run(id, saldo, saldo);
  const v = await t.vender(id, 1, { dolarones: 10000, efectivo: 15000, codigo_socio: await codigoPrueba(t.db, id) });
  assert.equal(v.ganados, 5000);   // $150 en dinero: un bloque
});

test('la hora de la venta decide: sin red el 31 y sincronizada el 2 sí gana; un segundo antes o después del día, no', async (c) => {
  const t = abrir(c, '2027-01-02T18:00:00.000Z');
  const id = await t.socio();
  const tarde = { creado_en: '2027-01-01T05:59:59.000Z', sin_red: true };
  const a = await t.vender(id, 1, tarde), b = await t.vender(null, 1, tarde);
  assert.deepEqual([a.ganados, b.vale_emitido.importe], [10000, 10000]);
  assert.deepEqual([t.lote(a.id).vence_en, t.vale(b.id).vence_en], [VENCE, VENCE]);
  for (const creado_en of ['2026-12-31T05:59:59.000Z', FIN]) {
    const x = await t.vender(id, 1, { creado_en, sin_red: true }), y = await t.vender(null, 1, { creado_en, sin_red: true });
    assert.deepEqual([x.ganados, y.vale_emitido.importe], [2000, 1000], creado_en);
  }
});

test('devolver una pieza en enero recalcula con la tasa del 31, en cuenta y en vale', async (c) => {
  const t = abrir(c);
  const conSocio = await t.vender(await t.socio(), 3), sinSocio = await t.vender(null, 3);   // $750: 350 D
  assert.deepEqual([t.lote(conSocio.id).restante, t.vale(sinSocio.id).restante], [35000, 35000]);
  t.reloj('2027-01-03T18:00:00.000Z');
  await t.devolverUna(conSocio.id);
  await t.devolverUna(sinSocio.id);
  assert.deepEqual([t.lote(conSocio.id).restante, t.vale(sinSocio.id).restante], [25000, 25000]);   // quedan $500: 250 D
});

test('cancelar el ticket completo retira todo', async (c) => {
  const t = abrir(c);
  const conSocio = await t.vender(await t.socio()), sinSocio = await t.vender(null);
  for (const v of [conSocio, sinSocio]) assert.equal((await t.pedir(`/api/ventas/${v.id}/cancelar`, { motivo: 'prueba', caja: 'Caja 1' })).status, 200);
  assert.deepEqual([t.lote(conSocio.id).restante, t.vale(sinSocio.id).restante], [0, 0]);
});

test('pasar el vale a una cuenta conserva los mismos Dolarones y fechas; uno de otro día sigue al doble', async (c) => {
  const t = abrir(c);
  const id = await t.socio();
  const delDia = await t.vender(null);
  const paso = await reclamarVale(t.env, id, delDia.vale_emitido.codigo);
  assert.deepEqual([paso.status, await paso.json()], [201, { importe: 10000, disponible_desde: FIN, vence_en: VENCE }]);
  t.reloj('2027-01-05T18:00:00.000Z');
  const normal = await t.vender(null);
  assert.equal(normal.vale_emitido.importe, 1000);
  assert.equal((await (await reclamarVale(t.env, id, normal.vale_emitido.codigo)).json() as { importe: number }).importe, 2000);
});

test('sin FIN_DE_ANIO nada cambia ese día; producción y sandbox la traen encendida', async (c) => {
  const t = abrir(c, MEDIODIA, false);
  assert.deepEqual([(await t.vender(await t.socio())).ganados, (await t.vender(null)).vale_emitido.importe], [2000, 1000]);
  for (const f of ['wrangler.jsonc', 'wrangler.sandbox.jsonc']) assert.match(readFileSync(f, 'utf8'), /^\s*"FIN_DE_ANIO": "si",/m, f);
});

test('la caja lo dice: línea del total y guía del vale', () => {
  assert.equal(textoFaltaDolarones(13000, true, MEDIODIA), 'Gana 50 D · con $70.00 más gana 100 D');
  assert.equal(textoFaltaDolarones(13000, true, FIN), 'Gana 10 D · con $70.00 más gana 20 D');
  const guia = (expira_en: string) => guiaVale([{ completo: true, expira_en }], Date.parse(MEDIODIA));
  assert.match(guia(VENCE), /pasa a su cuenta \(hasta 2 vales por semana; los del 31 de diciembre pasan con los mismos Dolarones\)/);
  assert.match(guia('2027-01-20T18:00:00.000Z'), /al doble \(10 D por cada \$100 en vez de 5; hasta 2 vales por semana\)/);
});
