// node --test src/retiros-custodia.test.ts
// Retiros con firma en /dinero y dinero para cambio (Issue #1256, DIN-02 y DIN-07). Importes y nombres de prueba: inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO } from './prueba-d1.ts';

const ANA = 'ana@prueba.mx';
const PIN_ANA = '482913';

async function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values ('${ANA}', 'Ana', 'cajero', 1, '', '', '')`).run();
  await t.pedir('/api/cuentas/pin', { correo: ANA, pin: PIN_ANA }, 'PUT');
  t.db.prepare(`insert or replace into config (clave, valor) values ('tope_retiro', '10000000')`).run();
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const mover = (tipo: string, importe: number, caja = 'Caja 1', id: string = crypto.randomUUID()) =>
    t.pedir('/api/retiros', { id, tipo, caja, importe, motivo: 'prueba' });
  const cortar = (contado: number, caja = 'Caja 1') => t.pedir('/api/cortes', { id: crypto.randomUUID(), caja, efectivo_contado: contado, tarjeta_terminal: 0 });
  const dinero = async (clave = 'soledad') => (await t.pedir('/api/dinero', undefined, 'GET')).cuerpo.tiendas.find((x: any) => x.clave === clave);
  const recoger = (cortes: string[], contado: number, extra: Record<string, unknown> = {}) =>
    t.pedir('/api/dinero/recolecciones', { id: crypto.randomUUID(), tienda: 'soledad', cortes, contado, ...extra });
  return { ...t, como, mover, cortar, dinero, recoger };
}

test('DIN-02: un retiro queda pendiente de recoger en su tienda y se recoge con la misma firma que un corte', async () => {
  const t = await montar();
  const id = crypto.randomUUID();
  assert.equal((await t.mover('retiro', 30000, 'Caja 1', id)).status, 201);
  assert.equal((await t.mover('retiro', 30000, 'Caja 1', id)).status, 201);   // reintento: el mismo, una sola vez
  let soledad = await t.dinero();
  assert.equal(soledad.total, 30000);
  assert.deepEqual(soledad.cortes.map((c: any) => [c.id, c.tipo, c.entregado]), [[id, 'retiro', 30000]]);
  assert.equal((await t.dinero('salk')).total, 0);

  // El corte de la caja resta el retiro como siempre; lo que entrega va aparte: nada se cuenta dos veces.
  const corte = (await t.cortar(50000)).cuerpo;
  assert.equal(corte.retiros, 30000);
  assert.equal((await t.dinero()).total, 30000 + corte.entregado);

  const r = await t.recoger([id], 30000, { entrego: ANA, pin: PIN_ANA });
  assert.equal(r.status, 201);
  assert.equal(r.cuerpo.esperado, 30000);
  assert.equal(r.cuerpo.entrego, ANA);
  assert.deepEqual(r.cuerpo.cortes.map((c: any) => c.id), [id]);
  soledad = await t.dinero();
  assert.equal(soledad.total, corte.entregado);
  assert.equal((await t.recoger([id], 30000)).status, 409);
});

test('la caja firma después una recolección de retiros: el aviso los cuenta aparte de los cortes', async () => {
  const t = await montar();
  const id = crypto.randomUUID();
  await t.mover('retiro', 30000, 'Caja 1', id);
  assert.equal((await t.recoger([id], 30000)).status, 201);
  t.como(ANA);
  const [aviso] = (await t.pedir('/api/avisos', undefined, 'GET')).cuerpo.recolecciones;
  assert.deepEqual([aviso.cortes, aviso.retiros, aviso.cambios], [0, 1, 0]);
  assert.equal((await t.pedir(`/api/avisos/recolecciones/${aviso.id}/firmar`, {})).status, 200);
});

test('los retiros anteriores al arranque no aparecen como pendientes', async () => {
  const t = await montar();
  t.db.prepare(`insert into retiros (id, tipo, caja, cajero, importe, motivo, creado_en) values (?, 'retiro', 'Caja 1', ?, 5000, 'viejo', '2000-01-01T00:00:00.000Z')`)
    .run(crypto.randomUUID(), ANA);
  t.db.prepare(`update config set valor = '1999-01-01T00:00:00.000Z' where clave = 'recolecciones_desde'`).run();
  assert.equal((await t.dinero()).total, 0);
});

test('DIN-07: el dinero para cambio no es venta, sobrante ni faltante', async () => {
  const t = await montar();
  await t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, caja: 'Caja 1' });
  const id = crypto.randomUUID();
  assert.equal((await t.mover('cambio', 20000, 'Caja 1', id)).status, 201);
  assert.equal((await t.mover('cambio', 20000, 'Caja 1', id)).status, 201);
  assert.equal((await t.dinero()).total, 0);   // lo que entra no es algo por recoger
  const c = (await t.cortar(95000)).cuerpo;    // fondo 50000 + venta 25000 + cambio 20000
  assert.deepEqual([c.efectivo_ventas, c.retiros, c.diferencia, c.cambio_entra, c.cambio_sale], [25000, 0, 0, 20000, 0]);
});

test('el cambio que regresa no cuenta como retiro, se firma al recogerlo y no pasa de lo que entró', async () => {
  const t = await montar();
  assert.equal((await t.mover('cambio_sale', 100)).status, 409);
  await t.mover('cambio', 20000);
  assert.equal((await t.mover('cambio_sale', 20001)).status, 409);
  assert.equal((await t.mover('cambio_sale', 100, 'Caja 2')).status, 409);   // por caja
  const id = crypto.randomUUID();
  assert.equal((await t.mover('cambio_sale', 20000, 'Caja 1', id)).status, 201);
  assert.equal((await t.mover('cambio_sale', 20000, 'Caja 1', id)).status, 201);   // reintento
  assert.equal((await t.mover('cambio_sale', 100)).status, 409);
  assert.deepEqual((await t.dinero()).cortes.map((c: any) => [c.tipo, c.entregado]), [['cambio_sale', 20000]]);
  const c = (await t.cortar(50000)).cuerpo;
  assert.deepEqual([c.retiros, c.diferencia, c.cambio_entra, c.cambio_sale], [0, 0, 20000, 20000]);
});

test('el cambio que regresa respeta el tope de retiros sin aprobación', async () => {
  const t = await montar();
  t.db.prepare(`update config set valor = '1000' where clave = 'tope_retiro'`).run();
  t.como(ANA);
  await t.mover('cambio', 20000);
  const r = await t.mover('cambio_sale', 20000);
  assert.equal(r.status, 403);
  assert.equal(r.cuerpo.requiere_aprobacion, true);
});
