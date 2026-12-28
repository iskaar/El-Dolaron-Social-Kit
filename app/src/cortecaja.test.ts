// node --test src/cortecaja.test.ts
// Corte de caja (Issue #100) contra SQLite real con todas las migraciones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, codigoPrueba, PRODUCTO, DUENO } from './prueba-d1.ts';
import { claveFondo } from '../public/fondos.js';

type Pedir = ReturnType<typeof tienda>['pedir'];

// Ventas de $250 (el producto de prueba) en la caja que se diga.
const vender = (pedir: Pedir, caja: string, extra: Record<string, unknown> = {}) => {
  const venta = {
    id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }],
    forma_pago: 'efectivo', efectivo: 25000, caja, ...extra,
  };
  return pedir('/api/ventas', venta).then((r) => ({ ...r, id: venta.id }));
};
const cancelar = (pedir: Pedir, id: string, caja: string) =>
  pedir(`/api/ventas/${id}/cancelar`, { motivo: 'prueba', caja });
// El cajero escribe solo el total de efectivo del cajon (Isaac, 28/09).
const cortar = (pedir: Pedir, caja: string, contado: number, extra: Record<string, unknown> = {}) =>
  pedir('/api/cortes', { id: crypto.randomUUID(), caja, efectivo_contado: contado, tarjeta_terminal: 0, ...extra });
const salida = (pedir: Pedir, tipo: string, importe: number, caja = 'Caja 1') =>
  pedir('/api/retiros', { id: crypto.randomUUID(), tipo, caja, importe, motivo: tipo === 'gasto' ? 'garrafon de agua' : 'caja fuerte', ...(tipo === 'gasto' ? { categoria: 'agua' } : {}) });

test('24/10: un corte sin contar el efectivo se rechaza y no se lleva las ventas; con el cajón vacío confirmado sí pasa', async () => {
  const { db, pedir } = tienda();
  await vender(pedir, 'Caja 1');
  const sinContar = await cortar(pedir, 'Caja 1', 0);
  assert.equal(sinContar.status, 400);
  assert.match(sinContar.cuerpo.error, /No se contó el efectivo/);
  assert.equal((db.prepare('select count(*) as n from ventas where corte_id is not null').get() as { n: number }).n, 0, 'las ventas siguen sin corte');
  assert.equal((db.prepare('select count(*) as n from cortes').get() as { n: number }).n, 0);
  assert.equal((await cortar(pedir, 'Caja 1', 0, { sin_efectivo: true })).status, 201);
  assert.equal((await cortar(pedir, 'Caja 1', 25000)).status, 201, 'con efectivo contado no hace falta confirmar');
});

test('el corte cuadra: fondo + efectivo - devoluciones - retiros, y tarjeta, transferencia y Dolarones aparte', async () => {
  const { db, pedir } = tienda();
  const socio = (await pedir('/api/socios', {
    id: crypto.randomUUID(), nombre: 'Cliente', telefono: '4449990000', pin: '1234', acepta_bases: true, declara_mayor_edad:true,
  })).cuerpo;
  assert.equal((await pedir('/api/portal/llegada', { codigo: await codigoPrueba(db, socio.id) })).status, 200);

  await vender(pedir, 'Caja 1');                                                      // +250 efectivo
  await vender(pedir, 'Caja 1', { forma_pago: 'tarjeta', efectivo: 0 });              // +250 tarjeta
  await vender(pedir, 'Caja 1', { forma_pago: 'transferencia', efectivo: 0 });        // +250 transferencia
  const cancelada = await vender(pedir, 'Caja 1');                                    // cancelada antes del corte: no cuenta (#123)
  assert.equal((await cancelar(pedir, cancelada.id, 'Caja 1')).status, 200);
  assert.equal((await vender(pedir, 'Caja 1', {
    cliente_id: socio.id, dolarones: 5000, codigo_socio:await codigoPrueba(db, socio.id), efectivo: 95000,
    lineas: [{ producto_id: PRODUCTO, cantidad: 4 }],
  })).status, 201); // Ticket de $1,000: 50 D de apertura + $950.
  await vender(pedir, 'Caja 2');                                                      // otra caja: no cuenta
  assert.equal((await salida(pedir, 'retiro', 20000)).status, 201);
  assert.equal((await salida(pedir, 'gasto', 5000)).status, 201);

  // Esperado: 500 + (250 + 950) - 200 retiro - 50 gasto = 1,450
  const r = await cortar(pedir, 'Caja 1', 145000, { tarjeta_terminal: 25000, notas: 'todo bien' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const c = r.cuerpo;
  assert.equal(c.tickets, 4);
  assert.equal(c.fondo_inicial, 50000);
  assert.equal(c.efectivo_ventas, 120000);
  assert.equal(c.efectivo_devoluciones, 0);
  assert.equal(c.retiros, 20000);
  assert.equal(c.gastos, 5000);
  assert.equal(c.efectivo_esperado, 145000);
  assert.equal(c.efectivo_contado, 145000);
  assert.equal(c.diferencia, 0);
  assert.equal(c.tarjeta_sistema, 25000);
  assert.equal(c.tarjeta_terminal, 25000);
  assert.equal(c.transferencias, 25000);
  assert.equal(c.dolarones, 5000);
  assert.equal(c.fondo_siguiente, 50000);
  assert.equal(c.entregado, 95000);
  assert.equal(c.cajero, DUENO);
  assert.equal(c.desde, null);
  assert.equal(c.notas, 'todo bien');
});

test('cancelar en otra caja o en otro turno resta donde se devuelve el dinero', async () => {
  const { pedir } = tienda();
  const venta = await vender(pedir, 'Caja 1');
  const primero = (await cortar(pedir, 'Caja 1', 75000)).cuerpo;   // 500 + 250
  assert.equal(primero.diferencia, 0);

  assert.equal((await cancelar(pedir, venta.id, 'Caja 2')).status, 200);   // el dinero sale de la Caja 2

  const caja1 = (await cortar(pedir, 'Caja 1', 50000)).cuerpo;
  assert.equal(caja1.tickets, 0);
  assert.equal(caja1.fondo_inicial, 50000);                                 // lo que se quedo en el corte anterior
  assert.equal(caja1.efectivo_devoluciones, 0);
  assert.equal(caja1.diferencia, 0);
  assert.equal(caja1.desde, primero.hasta);

  // Caja 2 arranca con el fondo de la configuracion, devolvio 250 y contaron 200: faltan 50.
  const caja2 = (await cortar(pedir, 'Caja 2', 20000)).cuerpo;
  assert.equal(caja2.efectivo_devoluciones, 25000);
  assert.equal(caja2.efectivo_esperado, 25000);
  assert.equal(caja2.diferencia, -5000);
  assert.equal(caja2.fondo_siguiente, 20000);                               // no alcanza el fondo: se queda todo
  assert.equal(caja2.entregado, 0);
});

test('el fondo sale de la configuracion y un corte no se cuenta dos veces', async () => {
  const { db, pedir } = tienda();
  db.prepare(`update config set valor = '100000' where clave = 'fondo_caja'`).run();
  await vender(pedir, 'Caja 1');
  const id = crypto.randomUUID();
  const primero = await pedir('/api/cortes', { id, caja: 'Caja 1', efectivo_contado: 125000, tarjeta_terminal: 0 });
  assert.equal(primero.cuerpo.efectivo_esperado, 125000);
  assert.equal(primero.cuerpo.entregado, 25000);
  // Reenvio con otro conteo: regresa el corte original, no se vuelve a contar.
  const reenvio = await pedir('/api/cortes', { id, caja: 'Caja 1', efectivo_contado: 200000, tarjeta_terminal: 0 });
  assert.equal(reenvio.status, 200);
  assert.equal(reenvio.cuerpo.efectivo_contado, 125000);
  const { n } = db.prepare('select count(*) as n from cortes').get() as { n: number };
  assert.equal(n, 1);
  assert.equal((await pedir('/api/cortes?caja=Caja%201')).cuerpo.id, id);   // para reimprimir
});

test('#863: claveFondo da la clave de config de cada caja', () => {
  assert.equal(claveFondo('Salk 1'), 'fondo_caja_salk_1');
  assert.equal(claveFondo('Caja 2'), 'fondo_caja_caja_2');
  assert.equal(claveFondo(' Coronel  Romero 1 '), 'fondo_caja_coronel_romero_1');
});

test('#863: el fondo propio de la caja manda sobre el centralizado; quitarlo la regresa al centralizado', async () => {
  const { db, pedir } = tienda();
  db.prepare(`update config set valor = '221000' where clave = 'fondo_caja'`).run();
  assert.equal((await pedir('/api/config', { fondo_caja_caja_2: 100000 }, 'PUT')).status, 200);
  await vender(pedir, 'Caja 1');
  // Caja 1 sin fondo propio: el centralizado.
  const caja1 = (await cortar(pedir, 'Caja 1', 246000)).cuerpo;
  assert.equal(caja1.fondo_inicial, 221000);
  assert.equal(caja1.diferencia, 0);
  await vender(pedir, 'Caja 2');
  // Primer corte de Caja 2: arranca con su fondo y deja ese fondo; lo demas se entrega.
  const caja2 = (await cortar(pedir, 'Caja 2', 125000)).cuerpo;
  assert.equal(caja2.fondo_inicial, 100000);
  assert.equal(caja2.diferencia, 0);
  assert.equal(caja2.fondo_siguiente, 100000);
  assert.equal(caja2.entregado, 25000);
  // Quitarle el fondo propio: el siguiente corte deja el centralizado (todo, si no alcanza).
  const quitado = await pedir('/api/config', { fondo_caja_caja_2: null }, 'PUT');
  assert.equal(quitado.status, 200);
  assert.equal(quitado.cuerpo.fondo_caja_caja_2, undefined);
  await vender(pedir, 'Caja 2');
  const otra = (await cortar(pedir, 'Caja 2', 125000)).cuerpo;
  assert.equal(otra.fondo_inicial, 100000);
  assert.equal(otra.fondo_siguiente, 125000);
  // null solo borra fondos de caja: otra clave con null sigue siendo invalida.
  assert.equal((await pedir('/api/config', { tope_retiro: null }, 'PUT')).status, 400);
});

test('datos invalidos no hacen corte ni retiro', async () => {
  const { pedir } = tienda();
  assert.equal((await cortar(pedir, '', 0)).status, 400);
  assert.equal((await cortar(pedir, 'Caja 1', -100)).status, 400);
  assert.equal((await cortar(pedir, 'Caja 1', 10.5)).status, 400);
  assert.equal((await cortar(pedir, 'Caja 1', 0, { tarjeta_terminal: -1 })).status, 400);
  assert.equal((await salida(pedir, 'propina', 100)).status, 400);
  assert.equal((await pedir('/api/retiros', { id: crypto.randomUUID(), caja: 'Caja 1', importe: 0, motivo: 'x' })).status, 400);
  assert.equal((await pedir('/api/retiros', { id: crypto.randomUUID(), caja: 'Caja 1', importe: 100, motivo: '' })).status, 400);
});

test('la venta guarda caja y cajero; el cajero corta y retira, quien solo captura no; gerencia ve los cortes', async () => {
  const { db, env, pedir } = tienda();
  db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values
    ('caja@prueba.mx', 'K', 'cajero', 1, '', ''), ('captura@prueba.mx', 'C', 'capturista', 1, '', '')`).run();
  const como = (correo: string) => { (env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };

  como('caja@prueba.mx');
  const venta = await vender(pedir, 'Caja 1');
  const fila = db.prepare('select caja, cajero from ventas where id = ?').get(venta.id) as { caja: string; cajero: string };
  assert.deepEqual({ ...fila }, { caja: 'Caja 1', cajero: 'caja@prueba.mx' });
  assert.equal((await cortar(pedir, 'Caja 1', 75000)).status, 201);
  assert.equal((await pedir('/api/reportes?dias=1')).status, 403);

  como('captura@prueba.mx');
  assert.equal((await cortar(pedir, 'Caja 1', 0)).status, 403);
  assert.equal((await pedir('/api/retiros', { id: crypto.randomUUID(), caja: 'Caja 1', importe: 100, motivo: 'x' })).status, 403);

  como(DUENO);
  const r = (await pedir('/api/reportes?dias=1')).cuerpo;
  assert.equal(r.cortes.length, 1);
  assert.equal(r.cortes[0].caja, 'Caja 1');
  assert.equal(r.cortes[0].cajero, 'caja@prueba.mx');
});

test('gastos: el cajero registra hasta $100 sin aprobacion; mas de $100, solo gerencia', async () => {
  const { db, env, pedir } = tienda();
  db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values
    ('caja@prueba.mx', 'K', 'cajero', 1, '', '')`).run();
  const como = (correo: string) => { (env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };

  como('caja@prueba.mx');
  const gasto = await salida(pedir, 'gasto', 10000);                       // $100 justos: pasa
  assert.equal(gasto.status, 201);
  assert.equal(gasto.cuerpo.tipo, 'gasto');
  assert.equal(gasto.cuerpo.cajero, 'caja@prueba.mx');
  const mayor = await salida(pedir, 'gasto', 10001);                       // $100.01: no
  assert.equal(mayor.status, 403);
  assert.match(mayor.cuerpo.error, /gerencia/);
  assert.equal((await salida(pedir, 'retiro', 500000)).status, 403);       // un retiro sin tope fijado pide aprobacion (#846; el tope y el PIN, en retiros-tope.test.ts)

  como(DUENO);
  assert.equal((await salida(pedir, 'retiro', 500000)).status, 201);        // gerencia lo registra en su sesion
  assert.equal((await salida(pedir, 'gasto', 35000)).status, 201);          // gerencia registra el gasto mayor

  const r = (await pedir('/api/reportes?dias=1')).cuerpo;
  assert.deepEqual(r.retiros.map((x: { tipo: string; importe: number }) => [x.tipo, x.importe]).sort(),
    [['gasto', 10000], ['gasto', 35000], ['retiro', 500000]].sort());
});

test('el cajero con caja asignada cobra, gasta y corta en su caja, entre en la computadora que entre', async () => {
  const { db, env, pedir } = tienda();
  db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values
    ('ana@prueba.mx', 'Ana', 'cajero', 1, '', '')`).run();
  const como = (correo: string) => { (env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };

  // El dueno le asigna la Caja 1 en /cuentas; una caja que no existe no se guarda.
  assert.equal((await pedir('/api/cuentas', { correo: 'ana@prueba.mx', nombre: 'Ana', roles: ['cajero'], caja: 'Caja 9' }, 'PUT')).status, 400);
  const guardada = await pedir('/api/cuentas', { correo: 'ana@prueba.mx', nombre: 'Ana', roles: ['cajero'], caja: 'Caja 1' }, 'PUT');
  assert.equal(guardada.cuerpo.caja, 'Caja 1');
  // Guardar sin mandar la caja (el alta, p.ej.) no se la quita.
  await pedir('/api/cuentas', { correo: 'ana@prueba.mx', nombre: 'Ana L.', roles: ['cajero'] }, 'PUT');

  como('ana@prueba.mx');
  assert.equal((await pedir('/api/yo')).cuerpo.usuario.caja, 'Caja 1');
  // Ana esta en la computadora de la Caja 2: todo cae en la Caja 1.
  const venta = await vender(pedir, 'Caja 2');
  assert.equal((db.prepare('select caja from ventas where id = ?').get(venta.id) as { caja: string }).caja, 'Caja 1');
  const gasto = await salida(pedir, 'gasto', 3000, 'Caja 2');
  assert.equal(gasto.cuerpo.caja, 'Caja 1');
  const corte = (await cortar(pedir, 'Caja 2', 72000)).cuerpo;
  assert.equal(corte.caja, 'Caja 1');
  assert.equal(corte.efectivo_esperado, 50000 + 25000 - 3000);
  assert.equal(corte.diferencia, 0);

  // El dueno no tiene caja asignada: usa la de la computadora.
  como(DUENO);
  const suya = await vender(pedir, 'Caja 2');
  assert.equal((db.prepare('select caja from ventas where id = ?').get(suya.id) as { caja: string }).caja, 'Caja 2');
});

test('#1251 (antes #123): cobrada en una caja y cancelada en otra antes de cualquier corte: la resta quien entregó el dinero, una sola vez', async () => {
  const { pedir } = tienda();
  const venta = await vender(pedir, 'Caja 1');
  assert.equal((await cancelar(pedir, venta.id, 'Caja 3')).status, 200);

  // Caja 3 corta antes que Caja 1 y ya la resta: de su cajon salieron los $250.
  const caja3 = (await cortar(pedir, 'Caja 3', 25000)).cuerpo;
  assert.deepEqual([caja3.efectivo_devoluciones, caja3.diferencia], [25000, 0]);
  const caja1 = (await cortar(pedir, 'Caja 1', 75000)).cuerpo;
  assert.deepEqual([caja1.tickets, caja1.efectivo_ventas, caja1.diferencia], [0, 25000, 0]);
  // Y un corte posterior de Caja 3 no la resta otra vez.
  const otra = (await cortar(pedir, 'Caja 3', 25000)).cuerpo;
  assert.deepEqual([otra.efectivo_devoluciones, otra.diferencia], [0, 0]);
});

test('#123: una pieza devuelta despues del corte de su venta resta en la caja donde se devolvio', async () => {
  const { pedir } = tienda();
  const venta = await vender(pedir, 'Caja 1', { lineas: [{ producto_id: PRODUCTO, cantidad: 2 }], efectivo: 50000 });
  assert.equal((await cortar(pedir, 'Caja 1', 100000)).cuerpo.efectivo_ventas, 50000);
  const linea = (await pedir(`/api/ventas/${venta.id}`)).cuerpo.lineas[0].id;
  const r = await pedir(`/api/ventas/${venta.id}/lineas/${linea}/cancelar`,
    { id: crypto.randomUUID(), cantidad: 1, motivo: 'prueba', caja: 'Caja 2' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const caja2 = (await cortar(pedir, 'Caja 2', 25000)).cuerpo;   // fondo 500 - 250 devueltos
  assert.equal(caja2.efectivo_devoluciones, 25000);
  assert.equal(caja2.diferencia, 0);
});

test('pieza de un ticket con tarjeta devuelta en efectivo: sale del cajon y la tarjeta queda completa (17/10)', async () => {
  const { db, pedir } = tienda();
  const devolver = async (id: string, devolver_en?: string) => {
    const linea = (await pedir(`/api/ventas/${id}`)).cuerpo.lineas[0].id;
    const r = await pedir(`/api/ventas/${id}/lineas/${linea}/cancelar`,
      { id: crypto.randomUUID(), cantidad: 1, motivo: 'prueba', caja: 'Caja 1', devolver_en });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  };
  const dos = { forma_pago: 'tarjeta', efectivo: 0, lineas: [{ producto_id: PRODUCTO, cantidad: 2 }] };
  const enCaja = await vender(pedir, 'Caja 1', dos);
  await devolver(enCaja.id, 'efectivo');
  const aTarjeta = await vender(pedir, 'Caja 1', dos);
  await devolver(aTarjeta.id);                                     // sin decir: regresa a la tarjeta, como antes
  assert.deepEqual(db.prepare('select forma_pago from devoluciones order by creado_en').all().map((d: any) => d.forma_pago),
    ['efectivo', 'tarjeta']);

  // Terminal: 500 + 500 - 250 = 750. Cajon: fondo 500 - 250 = 250.
  const c = (await cortar(pedir, 'Caja 1', 25000, { tarjeta_terminal: 75000 })).cuerpo;
  assert.equal(c.tarjeta_sistema, 75000);
  assert.equal(c.efectivo_devoluciones, 25000);
  assert.equal(c.diferencia, 0);

  // Ya contada en ese corte, otra pieza devuelta en efectivo resta del cajon del siguiente; la tarjeta no.
  await devolver(enCaja.id, 'efectivo');
  const siguiente = (await cortar(pedir, 'Caja 1', 0, { sin_efectivo: true })).cuerpo;
  assert.equal(siguiente.efectivo_devoluciones, 25000);
  assert.equal(siguiente.tarjeta_sistema, 0);
  assert.equal(siguiente.diferencia, 0);
});

test('el conteo por billete y moneda suma lo contado y se guarda; uno invalido no hace corte', async () => {
  const { db, pedir } = tienda();
  await vender(pedir, 'Caja 1');
  const conteo = { '50000': 1, '10000': 2, '5000': 1 };   // $500 + 2 x $100 + $50 = $750 = fondo + venta
  const r = await pedir('/api/cortes', { id: crypto.randomUUID(), caja: 'Caja 1', conteo, tarjeta_terminal: 0 });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.efectivo_contado, 75000);
  assert.equal(r.cuerpo.diferencia, 0);
  assert.deepEqual(JSON.parse(r.cuerpo.conteo), conteo);

  for (const malo of [{ '777': 1 }, { '10000': 1.5 }, { '10000': -1 }]) {
    const x = await pedir('/api/cortes', { id: crypto.randomUUID(), caja: 'Caja 1', conteo: malo, tarjeta_terminal: 0 });
    assert.equal(x.status, 400);
  }
  assert.equal((db.prepare('select count(*) as n from cortes').get() as { n: number }).n, 1);
});

test('#515: el pago de la terminal que entra al cajón se suma al esperado; el que recibe gerencia no toca el corte', async () => {
  const { db, env, pedir } = tienda();
  db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('caja@prueba.mx', 'K', 'cajero', 1, '', '')`).run();
  const como = (correo: string) => { (env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  await vender(pedir, 'Caja 1', { forma_pago: 'tarjeta', efectivo: 0 });   // $250 con su terminal
  const entra = await pedir('/api/retiros', { id: crypto.randomUUID(), tipo: 'terminal', caja: 'Caja 1', importe: 21800 });
  assert.equal(entra.status, 201, JSON.stringify(entra.cuerpo));
  assert.equal(entra.cuerpo.motivo, 'Pago de la terminal');

  // Fondo 500 + 218 que entró: con 718 en el cajón cuadra, ya no es sobrante.
  const c = (await cortar(pedir, 'Caja 1', 71800, { tarjeta_terminal: 25000 })).cuerpo;
  assert.equal(c.efectivo_esperado, 71800);
  assert.equal(c.diferencia, 0);
  assert.equal(c.entrada_terminal, 21800);
  assert.equal((await pedir('/api/cortes?caja=Caja%201', undefined, 'GET')).cuerpo.entrada_terminal, 21800, 'reimprimir trae la línea');

  // Al dueño, fuera del cajón: el siguiente corte no lo espera.
  const id = crypto.randomUUID();
  const t = await pedir('/api/terminal', { id, importe: 1000 });
  assert.equal(t.status, 201);
  assert.equal((await pedir('/api/terminal', { id, importe: 1000 })).cuerpo.pagado, 22800, 'reenviar no duplica');
  assert.deepEqual([t.cuerpo.vendido, t.cuerpo.pagado, t.cuerpo.debe], [25000, 22800, 2200]);
  assert.deepEqual(t.cuerpo.pagos.map((p: { caja: string }) => p.caja).sort(), ['', 'Caja 1']);
  await vender(pedir, 'Caja 1');
  assert.equal((await cortar(pedir, 'Caja 1', 75000)).cuerpo.efectivo_esperado, 75000);

  // Sin cierre de la terminal (cortes de antes del 24/10) se cuenta lo de tarjeta del sistema.
  db.prepare(`update cortes set tarjeta_terminal = 0`).run();
  assert.equal((await pedir('/api/terminal', undefined, 'GET')).cuerpo.vendido, 25000);

  como('caja@prueba.mx');
  assert.equal((await pedir('/api/terminal', undefined, 'GET')).status, 403);
  assert.equal((await pedir('/api/terminal', { id: crypto.randomUUID(), importe: 100 })).status, 403);
});

test('#976: la recarga de celular entra al cajón: sube el esperado, no duplica y no toca ventas ni la cuenta de la terminal', async () => {
  const { db, pedir } = tienda();
  const ventasAntes = (db.prepare('select count(*) as n from ventas').get() as { n: number }).n;
  const id = crypto.randomUUID();
  const r = await pedir('/api/retiros', { id, tipo: 'recarga', caja: 'Caja 1', importe: 5000, motivo: 'Telcel' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.tipo, 'recarga');
  assert.equal(r.cuerpo.motivo, 'Telcel');
  assert.equal((await pedir('/api/retiros', { id, tipo: 'recarga', caja: 'Caja 1', importe: 5000, motivo: 'Telcel' })).status, 201, 'reintento');
  assert.equal((await pedir('/api/retiros', { id: crypto.randomUUID(), tipo: 'recarga', caja: 'Caja 1', importe: 2000 })).cuerpo.motivo, 'Recarga', 'sin compañía queda «Recarga»');
  assert.equal((db.prepare(`select count(*) as n from retiros where tipo = 'recarga'`).get() as { n: number }).n, 2, 'el reintento no duplica');
  assert.equal((await pedir('/api/retiros', { id: crypto.randomUUID(), tipo: 'recarga', caja: 'Caja 1', importe: 0 })).status, 400);

  // Fondo 500 + 70 que entraron: con 570 en el cajón cuadra. No necesita aprobación ni PIN.
  const c = (await cortar(pedir, 'Caja 1', 57000)).cuerpo;
  assert.equal(c.efectivo_esperado, 57000);
  assert.equal(c.diferencia, 0);
  assert.equal(c.recargas, 7000);
  assert.equal(c.recargas_n, 2);
  assert.equal(c.entrada_terminal, 0);
  assert.equal(c.retiros, 0);
  assert.equal((await pedir('/api/cortes?caja=Caja%201', undefined, 'GET')).cuerpo.recargas, 7000, 'reimprimir trae la línea');

  // No es venta ni pago de la terminal; el siguiente corte ya no las espera.
  assert.equal((db.prepare('select count(*) as n from ventas').get() as { n: number }).n, ventasAntes);
  assert.equal((await pedir('/api/terminal', undefined, 'GET')).cuerpo.pagado, 0);
  const siguiente = (await cortar(pedir, 'Caja 1', 57000, { sin_efectivo: false })).cuerpo;
  assert.equal(siguiente.efectivo_esperado, 50000, 'solo el fondo: las recargas ya quedaron en el corte anterior');
  assert.equal(siguiente.recargas, 0);
});

// #1251 (regla de Isaac, 27/12): la caja que entrega el efectivo es la que lo resta, aunque la venta todavía no haya entrado a ningún corte.
const devolver = async (t: ReturnType<typeof tienda>, id: string, caja: string, extra: Record<string, unknown> = {}) => {
  const linea = (t.db.prepare('select id from venta_lineas where venta_id = ?').get(id) as { id: number }).id;
  const r = await t.pedir(`/api/ventas/${id}/lineas/${linea}/cancelar`, { id: crypto.randomUUID(), cantidad: 1, motivo: 'no le quedo', caja, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
};
const dos = { lineas: [{ producto_id: PRODUCTO, cantidad: 2 }], efectivo: 50000 };
/** Corta las dos cajas en el orden dado; los conteos son lo que hay físicamente, así que ambas deben cuadrar. */
const cortarAmbas = async (pedir: Pedir, orden: string[], contado: Record<string, number>, extra: Record<string, Record<string, unknown>> = {}) => {
  const salida: Record<string, any> = {};
  for (const caja of orden) salida[caja] = (await cortar(pedir, caja, contado[caja], extra[caja])).cuerpo;
  return salida;
};

for (const orden of [['Caja 1', 'Caja 2'], ['Caja 2', 'Caja 1']]) {
  test(`#1251: pieza de una venta sin cortar, devuelta en otra caja: la resta quien entrega el dinero (corta primero ${orden[0]})`, async () => {
    const t = tienda();
    const v = await vender(t.pedir, 'Caja 1', dos);
    await devolver(t, v.id, 'Caja 2');
    const c = await cortarAmbas(t.pedir, orden, { 'Caja 1': 100000, 'Caja 2': 25000 });
    assert.deepEqual([c['Caja 1'].efectivo_ventas, c['Caja 1'].efectivo_devoluciones, c['Caja 1'].diferencia], [50000, 0, 0]);
    assert.deepEqual([c['Caja 2'].efectivo_ventas, c['Caja 2'].efectivo_devoluciones, c['Caja 2'].diferencia], [0, 25000, 0]);
  });

  test(`#1251: venta sin cortar cancelada completa en otra caja (corta primero ${orden[0]})`, async () => {
    const t = tienda();
    const v = await vender(t.pedir, 'Caja 1', dos);
    assert.equal((await cancelar(t.pedir, v.id, 'Caja 2')).status, 200);
    const c = await cortarAmbas(t.pedir, orden, { 'Caja 1': 100000, 'Caja 2': 0 }, { 'Caja 2': { sin_efectivo: true } });
    assert.deepEqual([c['Caja 1'].efectivo_ventas, c['Caja 1'].diferencia], [50000, 0]);
    assert.deepEqual([c['Caja 2'].efectivo_devoluciones, c['Caja 2'].efectivo_esperado, c['Caja 2'].diferencia], [50000, 0, 0]);
  });
}

test('#1251: una pieza devuelta en otra caja y el resto cancelado: cada cajón cuadra con lo que entró y salió', async () => {
  for (const cancelaEn of ['Caja 1', 'Caja 3']) {
    const t = tienda();
    const v = await vender(t.pedir, 'Caja 1', dos);
    await devolver(t, v.id, 'Caja 2');
    assert.equal((await cancelar(t.pedir, v.id, cancelaEn)).status, 200);
    // Caja 1 cobró 500; quien cancela entrega 250; la Caja 2 entregó 250.
    const uno = (await cortar(t.pedir, 'Caja 1', cancelaEn === 'Caja 1' ? 75000 : 100000)).cuerpo;
    assert.equal(uno.diferencia, 0, cancelaEn);
    assert.equal((await cortar(t.pedir, 'Caja 2', 25000)).cuerpo.diferencia, 0);
    if (cancelaEn === 'Caja 3') assert.equal((await cortar(t.pedir, 'Caja 3', 25000)).cuerpo.diferencia, 0);
  }
});

test('#1251: venta con tarjeta devuelta en efectivo en otra caja: la tarjeta de quien cobró no baja; mixto cancelado en otra caja: su efectivo se queda', async () => {
  const t = tienda();
  const tarjeta = await vender(t.pedir, 'Caja 1', { ...dos, forma_pago: 'tarjeta', efectivo: 0 });
  await devolver(t, tarjeta.id, 'Caja 2', { devolver_en: 'efectivo' });
  const mixto = await vender(t.pedir, 'Caja 1', { ...dos, forma_pago: 'mixto', efectivo: 20000 });
  assert.equal(mixto.status, 201, JSON.stringify(mixto.cuerpo));
  assert.equal((await cancelar(t.pedir, mixto.id, 'Caja 2')).status, 200);
  const uno = (await cortar(t.pedir, 'Caja 1', 70000)).cuerpo;   // 500 de fondo + 200 del mixto
  assert.deepEqual([uno.diferencia, uno.tarjeta_sistema], [0, 50000]);
  const dosC = (await cortar(t.pedir, 'Caja 2', 5000)).cuerpo;   // 500 - 250 - 200
  assert.deepEqual([dosC.efectivo_devoluciones, dosC.diferencia], [45000, 0]);
});
