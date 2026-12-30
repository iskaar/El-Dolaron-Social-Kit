// node --test src/vales.test.ts: Worker + SQLite real, todas las migraciones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { sentenciasVale } from './vales.ts';

const venta = (extra:Record<string, unknown> = {}) => ({ id:crypto.randomUUID(),
  lineas:[{ producto_id:PRODUCTO, cantidad:1 }], forma_pago:'efectivo', efectivo:25000, caja:'Caja 1', ...extra });
function abrir() {
  const t = tienda();
  t.env.VALES_ABIERTOS = 'si';
  const emitir = async () => {
    const v = venta();
    const r = await t.pedir('/api/ventas', v);
    assert.equal(r.status, 201);
    return { v, vale:r.cuerpo.vale_emitido };
  };
  const canjear = (codigo:string, usados=1000, extra:Record<string, unknown> = {}) =>
    t.pedir('/api/ventas', venta({ codigo_vale:codigo, dolarones:usados, efectivo:25000-usados, ...extra }));
  const cancelar = (id:string) => t.pedir(`/api/ventas/${id}/cancelar`, { motivo:'prueba', caja:'Caja 1' });
  return { ...t, emitir, canjear, cancelar };
}

test('varios vales en un ticket (17/10): gasta primero el que vence antes, no toca el que sobra y cancelar los regresa', async () => {
  const t = abrir();
  try {
    const [a, b, c] = [(await t.emitir()).vale, (await t.emitir()).vale, (await t.emitir()).vale];   // 10 D cada uno
    t.db.prepare(`update vales_dolarones set vence_en = '2099-01-01T00:00:00.000Z' where id = ?`).run(a.id);
    t.db.prepare(`update vales_dolarones set vence_en = '2098-01-01T00:00:00.000Z' where id = ?`).run(b.id);
    const restante = (id:string) => t.db.prepare('select restante from vales_dolarones where id = ?').get(id)!.restante;

    assert.equal((await t.canjear([a.codigo, a.codigo] as never, 500)).status, 400);
    assert.equal((await t.canjear([a.codigo, b.codigo] as never, 2001)).status, 409);   // juntos tienen 20 D
    const canje = await t.canjear([a.codigo, b.codigo, c.codigo] as never, 1500);
    assert.equal(canje.status, 201, JSON.stringify(canje.cuerpo));
    // c vence primero (30 dias), luego b (2098); a (2099) no hacia falta.
    assert.deepEqual([restante(c.id), restante(b.id), restante(a.id)], [0, 500, 1000]);
    assert.deepEqual(canje.cuerpo.vales_usados.map((v:{ id:string }) => v.id), [c.id, b.id]);
    assert.equal(canje.cuerpo.vale_usado.id, c.id);
    assert.equal(t.db.prepare(`select count(*) as n from vales_movimientos where vale_id = ? and tipo = 'canje'`).get(a.id)!.n, 0);

    assert.equal((await t.cancelar(canje.cuerpo.id)).status, 200);
    assert.deepEqual([restante(c.id), restante(b.id), restante(a.id)], [1000, 1000, 1000]);
  } finally { t.db.close(); }
});

test('un cupón y un vale se juntan en un ticket; el reintento con el mismo folio no gasta dos veces', async () => {
  const t = abrir();
  try {
    const { vale } = await t.emitir();                                          // 10 D
    const cupon = (await t.pedir('/api/cupones', { id:crypto.randomUUID(), importe:1500, motivo:'cortesía' })).cuerpo.cupon;   // 15 D
    t.db.prepare(`update vales_dolarones set vence_en = '2098-01-01T00:00:00.000Z' where id = ?`).run(vale.id);
    const restante = (id:string) => t.db.prepare('select restante from vales_dolarones where id = ?').get(id)!.restante;
    const pedido = venta({ codigo_vale:[vale.codigo, cupon.codigo], dolarones:2000, efectivo:25000 - 2000 });
    const canje = await t.pedir('/api/ventas', pedido);
    assert.equal(canje.status, 201, JSON.stringify(canje.cuerpo));
    // El cupón vence a los 30 días, antes que el vale de 2098: sale primero.
    assert.deepEqual(canje.cuerpo.vales_usados.map((v:{ id:string }) => v.id), [cupon.id, vale.id]);
    assert.deepEqual([restante(cupon.id), restante(vale.id)], [0, 500]);

    const repetido = await t.pedir('/api/ventas', pedido);
    assert.equal(repetido.status, 200);
    assert.equal(repetido.cuerpo.duplicada, true);
    assert.deepEqual(repetido.cuerpo.vales_usados.map((v:{ id:string }) => v.id), [cupon.id, vale.id]);
    assert.equal(repetido.cuerpo.vale_usado.id, cupon.id);
    assert.deepEqual([restante(cupon.id), restante(vale.id)], [0, 500]);
    // Otra lista de vales con el mismo folio es otra venta: no se acepta.
    assert.equal((await t.pedir('/api/ventas', { ...pedido, codigo_vale:[vale.codigo] })).status, 409);
  } finally { t.db.close(); }
});

test('buscar vale dice origen y si está completo (#758): solo el de compra intacto se puede pasar a una cuenta', async () => {
  const t = abrir();
  try {
    const { vale } = await t.emitir();
    const cupon = (await t.pedir('/api/cupones', { id:crypto.randomUUID(), importe:1500, motivo:'cortesía' })).cuerpo.cupon;
    const buscar = async (codigo:string) => (await t.pedir('/api/vales/buscar', { codigo })).cuerpo;
    const intacto = await buscar(vale.codigo);
    assert.equal(intacto.origen, 'compra');
    assert.equal(intacto.completo, true);
    assert.equal(intacto.disponible, 1000, 'lo que ya devolvía no cambia');
    const delCupon = await buscar(cupon.codigo);
    assert.deepEqual([delCupon.origen, delCupon.completo], ['manual', false]);
    // Usado en parte: no se puede pasar. El que sale de una compra pagada en parte con vale, sí (#731).
    const canje = await t.canjear(vale.codigo, 500);
    assert.equal(canje.status, 201);
    assert.equal((await buscar(vale.codigo)).completo, false);
    const nuevo = await buscar(canje.cuerpo.vale_emitido.codigo);
    assert.deepEqual([nuevo.origen, nuevo.completo], ['compra', true]);
  } finally { t.db.close(); }
});

test('ticket pagado con vale: pieza responde 409; completo devuelve dinero, stock y saldo una sola vez', async () => {
  const t = abrir();
  try {
    const { vale } = await t.emitir();
    const canje = await t.canjear(vale.codigo, 500);
    const ruta = `/api/ventas/${canje.cuerpo.id}`;
    const antes = (await t.pedir(ruta)).cuerpo;
    const movimientos = t.db.prepare('select * from vales_movimientos order by id').all();
    const parcial = await t.pedir(`${ruta}/lineas/${antes.lineas[0].id}/cancelar`, {
      id:crypto.randomUUID(), cantidad:1, motivo:'prueba', caja:'Caja 1',
    });
    assert.equal(parcial.status, 409);
    assert.match(parcial.cuerpo.error, /cancélalo completo/);
    assert.deepEqual((await t.pedir(ruta)).cuerpo, antes);
    assert.deepEqual(t.db.prepare('select * from vales_movimientos order by id').all(), movimientos);
    assert.equal(t.db.prepare('select stock from productos where id=?').get(PRODUCTO)!.stock, 48);
    const r = await t.cancelar(canje.cuerpo.id);
    assert.equal(r.status, 200);
    assert.equal(r.cuerpo.devuelto, 24500);
    assert.equal(r.cuerpo.dolarones, 500);
    assert.equal((await t.cancelar(canje.cuerpo.id)).cuerpo.ya_estaba, true);
    const original = t.db.prepare('select * from vales_dolarones where id=?').get(vale.id)!;
    assert.equal(original.restante, 1000);
    assert.equal(original.vence_en, vale.vence_en);
    assert.equal(t.db.prepare('select restante from vales_dolarones where id=?').get(canje.cuerpo.vale_emitido.id)!.restante, 0);
    assert.equal(t.db.prepare('select stock from productos where id=?').get(PRODUCTO)!.stock, 49);
    const corte = (await t.pedir('/api/cortes', { id:crypto.randomUUID(), caja:'Caja 1',
      efectivo_contado:75000, tarjeta_terminal:0 })).cuerpo;
    assert.equal(corte.efectivo_ventas, 25000);        // el canje se cancelo antes del corte: no cuenta (#123)
    assert.equal(corte.efectivo_devoluciones, 0);
    assert.equal(corte.dolarones, 0);
    assert.equal(corte.diferencia, 0);
  } finally { t.db.close(); }
});

// #1214: se gastan 15 de los 25 D; la pieza retira 15 y solo quedan 10, así que faltan 5 y sin confirmar el descuento no se escribe nada.
test('emisor con crédito gastado: pieza y ticket completo responden 409 sin confirmar el descuento, también con canje concurrente', async () => {
  for (const concurrente of [false, true]) {
    const t = abrir();
    try {
      const v = venta({ lineas:[{ producto_id:PRODUCTO, cantidad:2 }], efectivo:50000 });
      const vale = (await t.pedir('/api/ventas', v)).cuerpo.vale_emitido;
      const antes = (await t.pedir(`/api/ventas/${v.id}`)).cuerpo;
      if (concurrente) {
        const batch = t.env.DB.batch.bind(t.env.DB);
        t.env.DB.batch = async (sentencias) => {
          t.env.DB.batch = batch;
          assert.equal((await t.canjear(vale.codigo, 1500)).status, 201);
          return batch(sentencias);
        };
      } else assert.equal((await t.canjear(vale.codigo, 1500)).status, 201);
      const r = await t.pedir(`/api/ventas/${v.id}/lineas/${antes.lineas[0].id}/cancelar`, {
        id:crypto.randomUUID(), cantidad:1, motivo:'prueba', caja:'Caja 1',
      });
      assert.equal(r.status, 409);
      assert.match(r.cuerpo.error, /ya se usaron/);
      assert.equal(r.cuerpo.desglose.gastados, 500);
      assert.equal((await t.cancelar(v.id)).status, 409);
      assert.deepEqual((await t.pedir(`/api/ventas/${v.id}`)).cuerpo, antes);
      assert.equal(t.db.prepare('select stock from productos where id=?').get(PRODUCTO)!.stock, 47);
      assert.equal(t.db.prepare('select restante from vales_dolarones where id=?').get(vale.id)!.restante, 1000);
      assert.equal(t.db.prepare("select count(*) as n from vales_movimientos where tipo='retiro'").get()!.n, 0);
      const corte = (await t.pedir('/api/cortes', { id:crypto.randomUUID(), caja:'Caja 1',
        efectivo_contado:123500, tarjeta_terminal:0 })).cuerpo;
      assert.equal(corte.efectivo_devoluciones, 0);
      assert.equal(corte.diferencia, 0);
    } finally { t.db.close(); }
  }
});

test('emisor: piezas sucesivas y cancelación completa recalculan el vale sin duplicar retiros', async () => {
  for (const completo of [false, true]) {
    const t = abrir();
    try {
      const v = venta({ lineas:[{ producto_id:PRODUCTO, cantidad:2 }], efectivo:50000 });
      const vale = (await t.pedir('/api/ventas', v)).cuerpo.vale_emitido;
      assert.equal(vale.importe, 2500);
      const linea = (await t.pedir(`/api/ventas/${v.id}`)).cuerpo.lineas[0].id;
      const ruta = `/api/ventas/${v.id}/lineas/${linea}/cancelar`;
      const p = { id:crypto.randomUUID(), cantidad:1, motivo:'prueba', caja:'Caja 1' };
      const r = await t.pedir(ruta, p);
      assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
      assert.equal(r.cuerpo.devuelto, 25000);
      assert.equal((await t.pedir(ruta, p)).cuerpo.duplicada, true);
      const parcial = t.db.prepare('select * from vales_dolarones where id=?').get(vale.id)!;
      assert.equal(parcial.restante, 1000);
      assert.equal(parcial.importe, 2500);
      assert.equal(parcial.vence_en, vale.vence_en);
      const fin = completo ? await t.cancelar(v.id) : await t.pedir(ruta, { ...p, id:crypto.randomUUID() });
      assert.equal(fin.status, completo ? 200 : 201, JSON.stringify(fin.cuerpo));
      assert.equal(fin.cuerpo.devuelto, 25000);
      assert.equal(t.db.prepare('select restante from vales_dolarones where id=?').get(vale.id)!.restante, 0);
      assert.equal(t.db.prepare('select sum(importe) as n from vales_movimientos where vale_id=?').get(vale.id)!.n, 0);
      assert.equal(t.db.prepare('select stock from productos where id=?').get(PRODUCTO)!.stock, 50);
      if (!completo) assert.equal((await t.cancelar(v.id)).status, 200, 'completar tras devolver todas las piezas');
      const corte = (await t.pedir('/api/cortes', { id:crypto.randomUUID(), caja:'Caja 1',
        efectivo_contado:50000, tarjeta_terminal:0 })).cuerpo;
      assert.equal(corte.efectivo_devoluciones, 0);     // devuelto antes del corte: no cuenta (#123)
      assert.equal(corte.diferencia, 0);
    } finally { t.db.close(); }
  }
});

test('vale anónimo al 5%, 30 días exactos, sin socio, cerrado por defecto y sin bases', async () => {
  const t = abrir();
  try {
    delete t.env.VALES_ABIERTOS;
    assert.equal((await t.pedir('/api/ventas', venta())).cuerpo.vale_emitido, null);
    t.env.VALES_ABIERTOS = 'si';
    const version = t.env.BASES_APROBADAS_VERSION; delete t.env.BASES_APROBADAS_VERSION;
    assert.equal((await t.pedir('/api/ventas', venta())).cuerpo.vale_emitido, null);
    t.env.BASES_APROBADAS_VERSION = version;
    const { v, vale } = await t.emitir();
    assert.match(vale.codigo, /^DP-[A-Za-z0-9_-]{16}$/);
    assert.equal(vale.importe, 1000); // $250: dos bloques, 5 D c/u
    const row = t.db.prepare('select * from vales_dolarones where id=?').get(vale.id)!;
    assert.equal(Date.parse(String(row.vence_en)) - Date.parse(String(row.creado_en)), 30 * 86400000);
    assert.equal(t.db.prepare('select count(*) as n from clientes').get()!.n, 0);
    assert.equal(t.db.prepare('select count(*) as n from dolarones_lotes').get()!.n, 0);
    assert.equal(row.disponible_desde, row.creado_en);
    assert.equal(row.creado_en, t.db.prepare('select registrado_en from ventas where id=?').get(v.id)!.registrado_en);
    assert.equal((await t.pedir('/api/vales/buscar', { codigo:vale.codigo })).status, 200, 'disponible para la siguiente compra');
    const reintento = await t.pedir('/api/ventas', v);
    assert.equal(reintento.cuerpo.vale_emitido.codigo, vale.codigo);
    assert.equal(t.db.prepare('select count(*) as n from vales_dolarones').get()!.n, 1);
    assert.deepEqual((await t.pedir(`/api/ventas/${v.id}/vale`, {})).cuerpo, vale);
  } finally { t.db.close(); }
});

test('vale de venta en cola usa hora del servidor al sincronizar, no la hora del dispositivo', async () => {
  const t = abrir();
  try {
    t.env.PROMOCION_INICIO = new Date(Date.now() + 60_000).toISOString();
    const antes = await t.pedir('/api/ventas', venta({ creado_en:'2026-10-02T18:00:00.000Z' }));
    assert.equal(antes.status, 201);
    assert.equal(antes.cuerpo.vale_emitido, null);
    assert.equal((await t.pedir('/api/vales/config', undefined, 'GET')).cuerpo.habilitado, false);
    t.env.PROMOCION_INICIO = new Date(Date.now() - 60_000).toISOString();
    const v = venta({ creado_en:'2026-09-01T18:00:00.000Z' });
    const despues = await t.pedir('/api/ventas', v);
    assert.equal(despues.status, 201);
    assert.equal(despues.cuerpo.vale_emitido.importe, 1000);
    const confirmado = t.db.prepare('select registrado_en from ventas where id=?').get(v.id)!.registrado_en;
    assert.equal(despues.cuerpo.vale_emitido.disponible_desde, confirmado);
    assert.equal(despues.cuerpo.vale_emitido.creado_en, confirmado);
    assert.equal(Date.parse(despues.cuerpo.vale_emitido.vence_en) - Date.parse(String(confirmado)), 30 * 86400000);
    assert.deepEqual((await t.pedir('/api/ventas', v)).cuerpo.vale_emitido, despues.cuerpo.vale_emitido);
    assert.equal((await t.pedir('/api/vales/config', undefined, 'GET')).cuerpo.habilitado, true);
  } finally { t.db.close(); }
});

test('vale de venta A se canjea en B un segundo después, en el mismo minuto; A no admite su propio vale', async (ctx) => {
  const ahora = Math.floor(Date.now() / 60000) * 60000 + 10000;
  ctx.mock.timers.enable({ apis:['Date'], now:ahora });
  const t = abrir();
  try {
    const { v, vale } = await t.emitir();
    assert.equal(vale.disponible_desde, new Date(ahora).toISOString());
    assert.equal((await t.canjear(vale.codigo, 500, { id:v.id })).status, 409);
    assert.equal(t.db.prepare("select count(*) as n from vales_movimientos where tipo='canje'").get()!.n, 0);
    assert.equal(t.db.prepare('select restante from vales_dolarones where id=?').get(vale.id)!.restante, 1000);
    ctx.mock.timers.tick(1000);
    const b = await t.canjear(vale.codigo, 500);
    assert.equal(b.status, 201);
    assert.equal(b.cuerpo.vale_usado.restante, 500);
    const confirmado = t.db.prepare('select registrado_en from ventas where id=?').get(b.cuerpo.id)!.registrado_en;
    assert.equal(confirmado, new Date(ahora + 1000).toISOString());
    assert.equal(String(confirmado).slice(0, 16), vale.creado_en.slice(0, 16));
    assert.equal(t.db.prepare('select count(*) as n from ventas').get()!.n, 2);
    assert.equal(t.db.prepare('select stock from productos where id=?').get(PRODUCTO)!.stock, 48);
  } finally { t.db.close(); }
});

test('el vale aún no confirmado en el batch no puede canjearse en la venta que lo emite', async () => {
  const t = abrir();
  try {
    const p = { ventaId:crypto.randomUUID(), clienteId:null, codigo:'', dolarones:0,
      total:25000, autor:DUENO, ahora:new Date() };
    const emision = await sentenciasVale(t.env, p);
    assert.ok(emision.ok && emision.emitido);
    assert.equal(t.db.prepare('select count(*) as n from vales_dolarones').get()!.n, 0);
    const intento = await sentenciasVale(t.env, { ...p, codigo:emision.emitido.codigo, dolarones:500 });
    assert.ok(!intento.ok);
    assert.equal(intento.status, 409);
    assert.equal(t.db.prepare('select count(*) as n from vales_movimientos').get()!.n, 0);
  } finally { t.db.close(); }
});

test('vale antiguo conserva su disponibilidad futura para consulta y canje', async () => {
  const t = abrir();
  try {
    const { v, vale } = await t.emitir();
    const futuro = new Date(Date.now() + 86400000).toISOString();
    t.db.prepare('update vales_dolarones set disponible_desde=? where id=?').run(futuro, vale.id);
    assert.equal((await t.pedir('/api/vales/buscar', { codigo:vale.codigo })).status, 403);
    assert.equal((await t.canjear(vale.codigo, 500)).status, 409);
    assert.equal((await t.pedir(`/api/ventas/${v.id}/vale`, {})).cuerpo.disponible_desde, futuro);
    assert.equal(t.db.prepare('select restante from vales_dolarones where id=?').get(vale.id)!.restante, 1000);
  } finally { t.db.close(); }
});

test('socios conservan 10%, teléfono sólo acumula y no emite vale en paralelo', async () => {
  const t = abrir();
  try {
    const socio = (await t.pedir('/api/socios', { id:crypto.randomUUID(), nombre:'Cliente',
      telefono:'4441234567', acepta_bases:true, declara_mayor_edad:true })).cuerpo;
    const r = await t.pedir('/api/ventas', venta({ cliente_id:socio.id }));
    assert.equal(r.cuerpo.ganados, 2000);
    assert.equal(r.cuerpo.vale_emitido, null);
    assert.equal(t.db.prepare('select count(*) as n from vales_dolarones').get()!.n, 0);
    t.db.prepare("update dolarones_lotes set disponible_desde='2000-01-01T00:00:00Z'").run();
    const encontrado = (await t.pedir('/api/socios?q=4441234567')).cuerpo;
    assert.equal(encontrado.disponible, 2000);
    assert.equal((await t.pedir('/api/ventas', venta({ cliente_id:encontrado.id, dolarones:1000 }))).status, 403);
    const { vale } = await t.emitir();
    assert.equal((await t.canjear(vale.codigo, 500, { cliente_id:socio.id })).status, 400);
  } finally { t.db.close(); }
});

test('canje parcial y copia comparten saldo; ticket pagado con D no genera otros D', async () => {
  const t = abrir();
  try {
    const { v, vale } = await t.emitir();
    t.db.prepare('update productos set precio=10000 where id=?').run(PRODUCTO);
    const id = crypto.randomUUID();
    const r = await t.canjear(vale.codigo, 500, { id, efectivo:9500 });
    assert.equal(r.status, 201);
    assert.equal(r.cuerpo.vale_usado.restante, 500);
    assert.equal(r.cuerpo.vale_emitido, null, '$95 monetarios no llegan al bloque');
    const copia = await t.pedir(`/api/ventas/${v.id}/vale`, {});
    assert.equal(copia.cuerpo.codigo, vale.codigo);
    assert.equal(copia.cuerpo.restante, 500);
    assert.equal(copia.cuerpo.vence_en, vale.vence_en);
    const mismo = await t.canjear(vale.codigo, 500, { id, efectivo:9500 });
    assert.equal(mismo.status, 200);
    assert.equal(mismo.cuerpo.vale_usado.restante, 500);
    assert.equal((await t.canjear(vale.codigo, 501, { efectivo:9500 })).status, 409);
    assert.equal((await t.canjear(vale.codigo, 500, { efectivo:9500 })).status, 201);
    assert.equal((await t.pedir('/api/vales/buscar', { codigo:vale.codigo })).status, 403);
    assert.equal((await t.pedir(`/api/ventas/${v.id}/vale`, {})).status, 404);
  } finally { t.db.close(); }
});

test('dos cajas leen el vale antes de gastar: el segundo batch revierte venta, stock y emisión', async () => {
  const t = abrir();
  try {
    const { vale } = await t.emitir();
    const batch = t.env.DB.batch.bind(t.env.DB);
    let inyectar = true;
    t.env.DB.batch = async (sentencias) => {
      if (inyectar) {
        inyectar = false;
        assert.equal((await t.canjear(vale.codigo, 800, { caja:'Caja 2' })).status, 201);
      }
      return batch(sentencias);
    };
    const r = await t.canjear(vale.codigo, 800);
    assert.equal(r.status, 409);
    assert.equal(t.db.prepare('select restante from vales_dolarones where id=?').get(vale.id)!.restante, 200);
    assert.equal(t.db.prepare('select count(*) as n from ventas').get()!.n, 2);
    assert.equal(t.db.prepare('select stock from productos where id=?').get(PRODUCTO)!.stock, 48);
    assert.equal(t.db.prepare('select count(*) as n from vales_dolarones').get()!.n, 2);
  } finally { t.db.close(); }
});

test('caducar en vuelo o fallar stock revierte canje y emisión; valores inválidos no tocan nada', async () => {
  const t = abrir();
  try {
    const { vale } = await t.emitir();
    for (const usados of [-1, 1.1, 25001]) assert.equal((await t.canjear(vale.codigo, usados)).status, 400);
    assert.equal((await t.canjear('DP-inventado')).status, 400);
    t.db.prepare('update productos set stock=0 where id=?').run(PRODUCTO);
    assert.equal((await t.canjear(vale.codigo, 500)).status, 409);
    assert.equal(t.db.prepare('select restante from vales_dolarones where id=?').get(vale.id)!.restante, 1000);
    t.db.prepare('update productos set stock=49 where id=?').run(PRODUCTO);
    const batch = t.env.DB.batch.bind(t.env.DB);
    t.env.DB.batch = async (sentencias) => {
      t.db.prepare("update vales_dolarones set vence_en='2000-01-01T00:00:00.000Z' where id=?").run(vale.id);
      return batch(sentencias);
    };
    assert.equal((await t.canjear(vale.codigo, 500)).status, 409);
    assert.equal(t.db.prepare('select count(*) as n from ventas').get()!.n, 1);
    assert.equal(t.db.prepare('select count(*) as n from vales_dolarones').get()!.n, 1);
    assert.equal((await t.pedir('/api/vales/buscar', { codigo:vale.codigo })).status, 403);
  } finally { t.db.close(); }
});

test('cancelación revierte canje sin ampliar vida, retira emisión y no devuelve dos veces', async () => {
  const t = abrir();
  try {
    const { v, vale } = await t.emitir();
    const canje = await t.canjear(vale.codigo, 500);
    assert.equal(canje.status, 201);
    assert.equal((await t.cancelar(v.id)).status, 409, 'emisor con saldo gastado requiere resolución');
    assert.equal(t.db.prepare('select cancelada from ventas where id=?').get(v.id)!.cancelada, 0);
    assert.equal((await t.cancelar(canje.cuerpo.id)).status, 200);
    assert.equal((await t.cancelar(canje.cuerpo.id)).status, 200);
    const original = t.db.prepare('select * from vales_dolarones where id=?').get(vale.id)!;
    assert.equal(original.restante, 1000);
    assert.equal(original.vence_en, vale.vence_en);
    assert.equal(t.db.prepare('select restante from vales_dolarones where id=?').get(canje.cuerpo.vale_emitido.id)!.restante, 0);
    assert.equal((await t.cancelar(v.id)).status, 200);
    assert.equal((await t.pedir(`/api/ventas/${v.id}/vale`, {})).status, 404);
    assert.equal((await t.canjear(vale.codigo, 500)).status, 409);
  } finally { t.db.close(); }
});

test('cancelar el emisor mientras otro cajero tiene el vale leído aborta el canje completo', async () => {
  const t = abrir();
  try {
    const { v, vale } = await t.emitir();
    const batch = t.env.DB.batch.bind(t.env.DB);
    let inyectar = true;
    t.env.DB.batch = async (sentencias) => {
      if (inyectar) { inyectar = false; assert.equal((await t.cancelar(v.id)).status, 200); }
      return batch(sentencias);
    };
    assert.equal((await t.canjear(vale.codigo, 500)).status, 409);
    assert.equal(t.db.prepare('select count(*) as n from ventas').get()!.n, 1);
    assert.equal(t.db.prepare('select stock from productos where id=?').get(PRODUCTO)!.stock, 50);
  } finally { t.db.close(); }
});

test('vale no expone saldo/código al portal público ni a capturistas; al cerrar emisión respeta vales previos', async () => {
  const t = abrir();
  try {
    const { v, vale } = await t.emitir();
    t.env.VALES_ABIERTOS = 'no';
    assert.equal((await t.canjear(vale.codigo, 500)).status, 201);
    assert.equal(t.db.prepare('select count(*) as n from vales_dolarones').get()!.n, 1);
    t.db.exec('drop trigger siempre_un_dueno');   // la prueba le cambia el rol a la unica cuenta
    t.db.prepare("update usuarios set roles='capturista' where correo=?").run(DUENO);
    assert.equal((await t.pedir('/api/vales/buscar', { codigo:vale.codigo })).status, 403);
    assert.equal((await t.pedir(`/api/ventas/${v.id}/vale`, {})).status, 403);
    t.env.HOST_PORTAL = 'caja.prueba';
    assert.equal((await t.pedir('/api/vales/buscar', { codigo:vale.codigo })).status, 404);
    assert.equal((await t.pedir(`/api/ventas/${v.id}/vale`, {})).status, 404);
  } finally { t.db.close(); }
});

test('vale de prueba de 6 digitos (Issue #279) solo se acepta en sandbox', async () => {
  const t = abrir();
  try {
    const { v } = await t.emitir();
    // Vale de prueba sin vencimiento, disponible ya: lo que se inserta en el sandbox.
    t.db.prepare("update vales_dolarones set codigo='279406', disponible_desde='2020-01-01T00:00:00Z', vence_en='2099-12-31T23:59:59Z' where venta_id=?").run(v.id);
    t.env.AMBIENTE = 'produccion';
    assert.equal((await t.pedir('/api/vales/buscar', { codigo:'279406' })).status, 400);
    t.env.AMBIENTE = 'sandbox';
    const r = await t.pedir('/api/vales/buscar', { codigo:'279406' });
    assert.equal(r.status, 200);
    assert.equal(r.cuerpo.disponible, t.db.prepare('select restante from vales_dolarones where venta_id=?').get(v.id)!.restante);
  } finally { t.db.close(); }
});
