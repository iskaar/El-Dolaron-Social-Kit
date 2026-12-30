// node --test src/dinero-banco.test.ts
// Tarjeta y transferencias de cada corte contra la terminal y el banco (#908, fase 3) contra SQLite real con todas las migraciones.
// Importes, nombres, notas y claves de prueba: inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO, PRODUCTO, datosTransferencia } from './prueba-d1.ts';
import { permiso } from './cuentas.ts';
import { pesos, respuestas, textoDinero, textoTerminal, textoTransferencias } from '../public/dinero-banco.js';

const ANA = 'ana@prueba.mx';
const FIN = 'fin@prueba.mx';
const BBVA = '40012';
const uuid = () => crypto.randomUUID();
const hoyTienda = (dias = 0) => new Date(Date.now() - 6 * 3_600_000 + dias * 86_400_000).toISOString().slice(0, 10);

function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    ('${ANA}', 'Ana', 'cajero', 1, '', '', ''), ('${FIN}', 'Fin', 'finanzas', 1, '', '', ''), ('otra@prueba.mx', 'Otra gerencia', 'dueno', 1, '', '', '')`).run();
  t.db.prepare(`update config set valor = '2026-01-01T06:00:00.000Z' where clave = 'banco_desde'`).run();
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  let n = 0;
  /** Un corte ya hecho, con lo de tarjeta que se quiera: solo lo que esta pantalla lee. */
  const corte = (sistema: number, terminal = sistema, caja = 'Caja 1', hasta = new Date(Date.now() - 3_600_000 + ++n).toISOString()) => {
    const id = uuid();
    t.db.prepare(`insert into cortes (id, caja, cajero, hasta, tickets, fondo_inicial, efectivo_ventas, efectivo_devoluciones, retiros, efectivo_esperado, efectivo_contado,
        diferencia, tarjeta_sistema, tarjeta_terminal, transferencias, dolarones, fondo_siguiente, entregado, creado_en)
      values (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?, ?, 0, 0, 0, 0, ?)`).run(id, caja, ANA, hasta, sistema, terminal, hasta);
    return id;
  };
  const ver = async () => (await t.pedir('/api/dinero/banco', undefined, 'GET')).cuerpo;
  const de = async (id: string) => (await ver()).cortes.find((c: any) => c.id === id);
  const revisar = (cuerpo: Record<string, unknown>) => t.pedir('/api/dinero/banco', { id: uuid(), tienda: 'soledad', fecha: hoyTienda(), ...cuerpo });
  const deposito = (partidas: string[], recibido: number, extra: Record<string, unknown> = {}) => revisar({ tipo: 'deposito', partidas, recibido, ...extra });
  const alBanco = (cajas: string[], desde = '2026-01-01', destino = 'banco') => t.pedir('/api/dinero/banco/destino', { id: uuid(), cajas, destino, desde });
  const vender = async (forma_pago: string, extra: Record<string, unknown> = {}) => {
    const id = uuid();
    const r = await t.pedir('/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago, efectivo: forma_pago === 'efectivo' ? 25000 : 0, caja: 'Caja 1', ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return id;
  };
  const cortar = async (tarjeta_terminal: number, caja = 'Caja 1') => {
    const r = await t.pedir('/api/cortes', { id: uuid(), caja, efectivo_contado: 50000, tarjeta_terminal });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    return r.cuerpo as Record<string, any>;
  };
  const cuenta = (tabla: string, donde = '1') => (t.db.prepare(`select count(*) as n from ${tabla} where ${donde}`).get() as { n: number }).n;
  return { ...t, como, corte, ver, de, revisar, deposito, alBanco, vender, cortar, cuenta };
}

test('roles: gerencia lee y escribe; finanzas solo lee, sin el saldo del titular; caja y sin cuenta, nada', async () => {
  const t = montar();
  const c = t.corte(10000, 9000);
  const escrituras = [['/api/dinero/banco', { id: uuid(), tipo: 'terminal', tienda: 'soledad', partidas: [c], nota: 'x' }, 'POST'], [`/api/dinero/banco/${uuid()}/retirar`, { nota: 'x' }, 'POST'],
    ['/api/dinero/banco/desde', { desde: '2026-02-01' }, 'PUT'], ['/api/dinero/banco/destino', { id: uuid(), cajas: ['Caja 1'], destino: 'banco', desde: '2026-02-01' }, 'POST']] as const;
  for (const quien of [ANA, 'nadie@prueba.mx']) {
    t.como(quien);
    assert.equal((await t.pedir('/api/dinero/banco', undefined, 'GET')).status, 403, quien);
    for (const [ruta, cuerpo, metodo] of escrituras) assert.equal((await t.pedir(ruta, cuerpo, metodo)).status, 403, `${quien} ${ruta}`);
  }
  t.como(FIN);
  const lectura = await t.ver();
  assert.deepEqual([lectura.puede_escribir, lectura.titular, lectura.cortes.length], [false, null, 1]);
  for (const [ruta, cuerpo, metodo] of escrituras) assert.equal((await t.pedir(ruta, cuerpo, metodo)).status, 403, `finanzas ${ruta}`);
  assert.equal(t.cuenta('banco_revisiones') + t.cuenta('tarjeta_destinos'), 0);
  t.como(DUENO);
  assert.equal((await t.ver()).puede_escribir, true);
  // Una ruta nueva bajo /api/dinero/ nace solo de gerencia.
  assert.deepEqual(permiso('/api/dinero/banco/otra', 'GET'), permiso('/reportes', 'GET'));
});

test('la terminal contra el sistema: igual, de más, de menos, sin tarjeta y solo devolución; lo que no cuadra se explica una vez', async () => {
  const t = montar();
  const casos = { cuadra: t.corte(10000), de_mas: t.corte(10000, 12000), de_menos: t.corte(10000, 9000), sin: t.corte(0), devuelve: t.corte(-3000, 0) };
  const estados = async () => Object.fromEntries(await Promise.all(Object.entries(casos).map(async ([k, id]) => [k, (await t.de(id)).estado_terminal])));
  assert.deepEqual(await estados(), { cuadra: 'cuadra', de_mas: 'no_cuadra', de_menos: 'no_cuadra', sin: 'sin_tarjeta', devuelve: 'devolucion' });
  const explicar = (id: string, nota = 'La cajera cobró a mano un ticket de más', extra = {}) => t.revisar({ tipo: 'terminal', partidas: [id], nota, ...extra });
  assert.equal((await explicar(casos.de_menos, ' ')).status, 400, 'sin nota no se guarda');
  assert.equal((await explicar(casos.cuadra)).status, 409, 'lo que cuadra no se explica');
  assert.equal((await explicar(casos.de_menos, 'x', { tienda: 'salk' })).status, 409, 'el corte es de otra tienda');
  const id = uuid();
  const r = await explicar(casos.de_menos, 'Error de dedo en el cierre', { id });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.esperado, r.cuerpo.recibido, r.cuerpo.diferencia, r.cuerpo.creado_por_nombre], [10000, 9000, -1000, 'Isaac']);
  assert.equal((await explicar(casos.de_menos, 'Error de dedo en el cierre', { id })).cuerpo.repetida, true);   // reintento
  assert.equal((await explicar(casos.de_mas, 'otro corte con el mismo id', { id })).status, 409);
  assert.equal((await explicar(casos.de_menos)).status, 409, 'ya lo explicó alguien');
  const c = await t.de(casos.de_menos);
  assert.deepEqual([c.estado_terminal, c.explicacion], ['explicado', 'Error de dedo en el cierre']);
  // El corte no se toca: la revisión va aparte.
  const fila = t.db.prepare('select tarjeta_sistema as s, tarjeta_terminal as t from cortes where id = ?').get(casos.de_menos) as { s: number; t: number };
  assert.deepEqual([fila.s, fila.t], [10000, 9000]);
});

test('el titular de la terminal: sus pagos cubren del corte más viejo al más nuevo y la cuenta es la de /reportes', async () => {
  const t = montar();
  const viejo = t.corte(5000, 5000, 'Caja 1', '2025-12-01T00:00:00.000Z');   // antes de «Revisar desde»: no se lista, pero lo debe
  const a = t.corte(10000), b = t.corte(8000, 7000, 'Salk 1'), c = t.corte(6000);
  const faltan = async () => Promise.all([a, b, c].map(async (id) => (await t.de(id)).pendiente));
  assert.deepEqual(await faltan(), [10000, 7000, 6000]);
  assert.equal(await t.de(viejo), undefined);
  // 5000 del viejo + 10000 de a + 3000 de b. Un pago entra por la caja y otro directo a gerencia: la misma cuenta.
  assert.equal((await t.pedir('/api/retiros', { id: uuid(), tipo: 'terminal', caja: 'Caja 1', importe: 8000 })).status, 201);
  assert.equal((await t.pedir('/api/terminal', { id: uuid(), importe: 10000 })).status, 201);
  assert.deepEqual(await faltan(), [0, 4000, 6000]);
  const reportes = (await t.pedir('/api/terminal', undefined, 'GET')).cuerpo;
  assert.deepEqual((await t.ver()).titular, { vendido: reportes.vendido, pagado: reportes.pagado, debe: reportes.debe, al_banco: 0 });
  assert.equal(reportes.debe, 10000);
  // Lo del titular no se registra como depósito: no se duplica su cuenta.
  const r = await t.deposito([c], 6000);
  assert.equal(r.status, 409);
  assert.match(r.cuerpo.error, /titular de la terminal/);
  // Pagó de más: nada pendiente y se ve cuánto.
  await t.pedir('/api/terminal', { id: uuid(), importe: 12000 });
  assert.deepEqual(await faltan(), [0, 0, 0]);
  assert.equal((await t.ver()).titular.debe, -2000);
});

test('a dónde llega la tarjeta se dice por caja y desde una fecha: los cortes anteriores siguen con el titular', async () => {
  const t = montar();
  const antes = t.corte(10000, 10000, 'Caja 1', '2026-03-01T03:00:00.000Z');   // 28/02 en la noche, hora de la tienda
  const despues = t.corte(20000, 20000, 'Caja 1', '2026-03-02T03:00:00.000Z');
  const otraCaja = t.corte(30000, 30000, 'Caja 2', '2026-03-02T03:00:00.000Z');
  const id = uuid();
  const cambio = { id, cajas: ['Caja 1'], destino: 'banco', desde: '2026-03-01' };
  assert.equal((await t.pedir('/api/dinero/banco/destino', cambio)).status, 200);
  assert.equal((await t.pedir('/api/dinero/banco/destino', cambio)).status, 200);   // reintento
  assert.equal(t.cuenta('tarjeta_destinos'), 1);
  const destinos = async () => Promise.all([antes, despues, otraCaja].map(async (c) => (await t.de(c)).destino));
  assert.deepEqual(await destinos(), ['titular', 'banco', 'titular']);
  const v = await t.ver();
  assert.deepEqual([v.titular.vendido, v.titular.al_banco], [40000, 20000]);
  assert.deepEqual(v.tiendas[0].cajas.map((c: any) => [c.caja, c.destino]), [['Caja 1', 'banco'], ['Caja 2', 'titular'], ['Caja 3', 'titular']]);
  // /reportes no cambia: su cuenta sigue sumando todos los cortes.
  assert.equal((await t.pedir('/api/terminal', undefined, 'GET')).cuerpo.vendido, 60000);
  // Corregir es agregar otra fila: gana la última. Con un depósito registrado ya no se puede mover ese corte.
  assert.equal((await t.alBanco(['Caja 1'], '2026-03-01', 'titular')).status, 200);
  assert.deepEqual(await destinos(), ['titular', 'titular', 'titular']);
  assert.equal((await t.alBanco(['Caja 1'], '2026-03-01')).status, 200);
  assert.equal((await t.deposito([despues], 20000)).status, 201);
  assert.equal((await t.alBanco(['Caja 1'], '2026-02-01', 'titular')).status, 409);
  assert.equal((await t.alBanco(['Caja 1'], '2026-03-05', 'titular')).status, 200, 'desde después del depósito sí');
  assert.deepEqual(await destinos(), ['titular', 'banco', 'titular']);
  // Una fecha futura no cambia lo de hoy; se avisa que sigue.
  assert.equal((await t.alBanco(['Caja 2'], hoyTienda(5))).status, 200);
  const caja2 = (await t.ver()).tiendas[0].cajas[1];
  assert.deepEqual([caja2.destino, caja2.sigue?.destino], ['titular', 'banco']);
  for (const malo of [{ cajas: ['Caja 9'] }, { cajas: [] }, { destino: 'otro' }, { desde: 'ayer' }, { id: 'x' }])
    assert.equal((await t.pedir('/api/dinero/banco/destino', { ...cambio, id: uuid(), ...malo })).status, 400, JSON.stringify(malo));
});

test('un depósito cubre varios cortes; la diferencia se nombra: comisión cierra, lo que falta sigue pendiente', async () => {
  const t = montar();
  await t.alBanco(['Caja 1', 'Caja 2']);
  const a = t.corte(10000), b = t.corte(20000, 20000, 'Caja 2');
  assert.equal((await t.deposito([a, b], 29000)).status, 400, 'una diferencia sin nombre no se guarda');
  const r = await t.deposito([a, b], 29000, { etiqueta: 'comision', fecha: hoyTienda(-1) });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.esperado, r.cuerpo.recibido, r.cuerpo.diferencia, r.cuerpo.etiqueta, r.cuerpo.fecha], [30000, 29000, -1000, 'comision', hoyTienda(-1)]);
  assert.deepEqual([(await t.de(a)).pendiente, (await t.de(b)).pendiente], [0, 0]);
  assert.equal((await t.deposito([a], 10000)).status, 409, 'ya está cubierto');

  // Un corte que llega en dos depósitos.
  const c = t.corte(50000);
  assert.equal((await t.deposito([c], 0, { etiqueta: 'pendiente' })).status, 400);
  assert.equal((await t.deposito([c], 30000, { etiqueta: 'pendiente' })).status, 201);
  assert.deepEqual([(await t.de(c)).llegado, (await t.de(c)).pendiente], [30000, 20000]);
  assert.equal((await t.deposito([c], 19300, { etiqueta: 'comision' })).cuerpo.esperado, 20000, 'el segundo se compara con lo que faltaba');
  assert.equal((await t.de(c)).pendiente, 0);

  // Agrupado e incompleto: cubre del más viejo al más nuevo.
  const d = t.corte(10000), e = t.corte(10000), f = t.corte(10000);
  assert.equal((await t.deposito([f, d, e], 14000, { etiqueta: 'pendiente' })).status, 201);
  assert.deepEqual(await Promise.all([d, e, f].map(async (x) => (await t.de(x)).pendiente)), [0, 6000, 10000]);
  // Lo que ya no va a llegar se cierra con su explicación; llegar de más también la pide.
  assert.equal((await t.deposito([e], 0, { etiqueta: 'perdido' })).status, 400);
  assert.equal((await t.deposito([e], 0, { etiqueta: 'perdido', nota: 'El banco devolvió el cobro' })).status, 201);
  assert.equal((await t.de(e)).pendiente, 0);
  assert.equal((await t.deposito([f], 11000)).status, 400);
  assert.equal((await t.deposito([f], 11000, { nota: 'Venía un cobro de otra cosa' })).cuerpo.etiqueta, 'de_mas');
  assert.equal((await t.ver()).revisiones.length, 6);
});

test('lo devuelto a tarjeta se descuenta de un depósito, no se queda esperando solo', async () => {
  const t = montar();
  await t.alBanco(['Caja 1']);
  const venta = t.corte(10000), devolucion = t.corte(-3000, 0);
  assert.equal((await t.de(devolucion)).pendiente, -3000);
  assert.equal((await t.deposito([devolucion], 0)).status, 400);
  assert.equal((await t.deposito([venta, devolucion], 5000, { etiqueta: 'pendiente' })).status, 201);   // esperaba 7000
  assert.deepEqual([(await t.de(venta)).pendiente, (await t.de(devolucion)).pendiente], [2000, 0]);
});

test('retirar una revisión la deja en el historial con quién y por qué, y lo que cubría vuelve a quedar pendiente', async () => {
  const t = montar();
  await t.alBanco(['Caja 1']);
  const c = t.corte(10000, 9000);
  const deposito = (await t.deposito([c], 4000, { etiqueta: 'pendiente' })).cuerpo.id;
  const explicada = (await t.revisar({ tipo: 'terminal', partidas: [c], nota: 'x' })).cuerpo.id;
  const retirar = (id: string, nota?: string) => t.pedir(`/api/dinero/banco/${id}/retirar`, { nota });
  assert.equal((await retirar(deposito)).status, 400, 'sin motivo no se retira');
  assert.equal((await retirar(uuid(), 'x')).status, 404);
  t.como('otra@prueba.mx');
  assert.equal((await retirar(deposito, 'Era de otro corte')).status, 200);
  assert.equal((await retirar(deposito, 'otra vez')).cuerpo.ya, true);
  assert.equal((await retirar(explicada, 'No era eso')).status, 200);
  assert.deepEqual([(await t.de(c)).pendiente, (await t.de(c)).estado_terminal], [9000, 'no_cuadra']);
  const fila = (await t.ver()).revisiones.find((r: any) => r.id === deposito);
  assert.deepEqual([fila.retirada_por_nombre, fila.retirada_nota, fila.recibido], ['Otra gerencia', 'Era de otro corte', 4000]);
  assert.equal(t.cuenta('banco_partidas'), 2, 'nada se borra');
  // Y se puede volver a revisar.
  assert.equal((await t.deposito([c], 9000)).status, 201);
  assert.equal((await t.revisar({ tipo: 'terminal', partidas: [c], nota: 'ahora sí' })).status, 201);
});

test('reintentos y dos personas a la vez: el mismo dinero no se cubre dos veces', async () => {
  const t = montar();
  await t.alBanco(['Caja 1']);
  const a = t.corte(10000, 9000), b = t.corte(20000);
  const id = uuid();
  const [x, y] = await Promise.all([1, 2].map(() => t.deposito([a], 9000, { id })));
  assert.deepEqual([x.status, y.status].sort(), [200, 201]);
  assert.equal((await t.deposito([a], 9000, { id })).cuerpo.repetida, true);
  assert.equal((await t.deposito([a], 8000, { id, etiqueta: 'comision' })).status, 409, 'el mismo id con otros datos no se da por guardado');
  assert.equal(t.cuenta('banco_revisiones'), 1);
  // Dos ids distintos, el mismo corte: uno entra completo y el otro no deja nada a medias.
  const dos = await Promise.all([t.deposito([b], 20000), t.deposito([b], 20000)]);
  assert.deepEqual(dos.map((r) => r.status).sort(), [201, 409]);
  // También si solo coinciden en uno de los cortes.
  const c = t.corte(5000), d = t.corte(6000), e = t.corte(7000);
  const cruzados = await Promise.all([t.deposito([c, d], 11000), t.deposito([d, e], 13000)]);
  assert.deepEqual(cruzados.map((r) => r.status).sort(), [201, 409]);
  assert.equal((t.db.prepare(`select coalesce(sum(importe), 0) as s from banco_partidas where ref = ?`).get(d) as { s: number }).s, 6000);
  assert.equal(t.cuenta('banco_revisiones'), 3);
  assert.equal(t.cuenta('banco_partidas', 'revision_id not in (select id from banco_revisiones)'), 0);
  const notas = await Promise.all([1, 2].map((n) => t.revisar({ tipo: 'terminal', partidas: [a], nota: `explicación ${n}` })));
  assert.deepEqual(notas.map((r) => r.status).sort(), [201, 409]);
});

test('transferencias: las de Banxico y las validadas en Avisos cuentan solas; las demás se marcan al verlas en el banco', async () => {
  const t = montar();
  const chica = await t.vender('transferencia');                                   // menos de $300: sin clave, Banxico no la ve
  const dos = [{ producto_id: PRODUCTO, cantidad: 2 }];
  const conBanco = await t.vender('transferencia', { lineas: dos, banco_emisor: BBVA, ...datosTransferencia(50000) });
  const rechazada = await t.vender('transferencia', { lineas: dos, banco_emisor: BBVA, ...datosTransferencia(50000) });
  await t.vender('efectivo');
  const cancelada = await t.vender('transferencia');
  assert.equal((await t.pedir(`/api/ventas/${cancelada}/cancelar`, { motivo: 'prueba', caja: 'Caja 1' })).status, 200);
  const cep = (id: string, estado: string) => t.db.prepare('update transferencias_spei set cep_estado = ? where venta_id = ?').run(estado, id);
  cep(rechazada, 'no_encontrada');
  const pendientes = async () => (await t.ver()).transferencias.map((x: any) => x.ref);
  assert.deepEqual((await pendientes()).sort(), [chica, conBanco, rechazada].map((x) => `venta:${x}`).sort(), 'la cancelada antes del corte no se espera');
  const corte = await t.cortar(0);
  let c = await t.de(corte.id);
  assert.deepEqual([c.transferencias, c.transferencias_pendientes, c.transferencias_faltan], [3, 3, 125000]);

  cep(conBanco, 'banxico_ok');
  assert.deepEqual((await pendientes()).sort(), [chica, rechazada].map((x) => `venta:${x}`).sort());
  // Lo que Banxico no confirmó se valida en Avisos, no en dos lugares.
  const enAvisos = await t.revisar({ tipo: 'transferencia', partidas: [`venta:${rechazada}`], recibido: 50000 });
  assert.equal(enAvisos.status, 409);
  assert.match(enAvisos.cuerpo.error, /Avisos/);
  const spei = (t.db.prepare('select id from transferencias_spei where venta_id = ?').get(rechazada) as { id: number }).id;
  assert.equal((await t.pedir(`/api/avisos/transferencias/${spei}/validar`, {})).status, 200);
  assert.deepEqual(await pendientes(), [`venta:${chica}`]);

  const ver = (extra = {}) => t.revisar({ tipo: 'transferencia', partidas: [`venta:${chica}`], recibido: 25000, ...extra });
  assert.equal((await ver({ recibido: 20000 })).status, 400, 'una transferencia llegó o no llegó: no hay comisión');
  assert.equal((await ver({ recibido: 20000, etiqueta: 'comision', nota: 'x' })).status, 400);
  assert.equal((await ver({ tienda: 'salk' })).status, 409);
  const a = await Promise.all([ver(), ver()]);
  assert.deepEqual(a.map((r) => r.status).sort(), [201, 409], 'dos personas a la vez: una sola la marca');
  c = await t.de(corte.id);
  assert.deepEqual([c.transferencias, c.transferencias_pendientes], [3, 0]);
  assert.deepEqual(await pendientes(), []);
  const id = a.find((r) => r.status === 201)!.cuerpo.id;
  assert.equal((await t.pedir(`/api/dinero/banco/${id}/retirar`, { nota: 'Era otra' })).status, 200);
  assert.deepEqual(await pendientes(), [`venta:${chica}`]);
  // La que ya no va a llegar se cierra con su explicación.
  assert.equal((await ver({ recibido: 0, etiqueta: 'perdido' })).status, 400);
  assert.equal((await ver({ recibido: 0, etiqueta: 'perdido', nota: 'El cliente nunca la mandó' })).status, 201);
  assert.deepEqual(await pendientes(), []);
});

test('el anticipo y los abonos de un pedido también son transferencias; sin caja cuentan en la tienda donde se recoge', async () => {
  const t = montar();
  const pedido = (id: string, folio: number, forma: string, anticipo: number, caja: string, recoge: string) => t.db.prepare(
    `insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, forma_pago, caja, saldo, saldo_vence_en, creado_en, actualizado_en, recoge_en)
     values (?, ?, 'Cliente de prueba', '0000000000', 'tienda', ?, 'apartado', '2099-01-01', ?, ?, ?, ?, '2099-01-01', ?, '', ?)`)
    .run(id, folio, ANA, anticipo, forma, caja, anticipo, new Date().toISOString(), recoge);
  const p1 = uuid(), p2 = uuid(), abono = uuid();
  pedido(p1, 901, 'transferencia', 15000, 'Salk 1', 'soledad');   // el dinero entró en Salk aunque recoja en Soledad
  pedido(p2, 902, 'efectivo', 0, '', 'romero');
  t.db.prepare(`insert into pedido_movimientos (id, pedido_id, tipo, solicitud, importe, forma_pago, caja, autor, creado_en, respuesta)
    values (?, ?, 'abono', '', 12000, 'transferencia', 'whatsapp', 'banxico', ?, '')`).run(abono, p2, new Date().toISOString());
  const lista = (await t.ver()).transferencias.map((x: any) => [x.ref, x.tienda, x.importe, x.donde, x.caja]).sort();
  assert.deepEqual(lista, [[`abono:${abono}`, 'romero', 12000, 'Pedido P-902', ''], [`pedido:${p1}`, 'salk', 15000, 'Pedido P-901', 'Salk 1']]);
  assert.equal((await t.revisar({ tipo: 'transferencia', tienda: 'romero', partidas: [`abono:${abono}`], recibido: 12000 })).status, 201);
  assert.equal((await t.ver()).transferencias.length, 1);
});

test('la forma de pago se corrige antes del corte y eso es lo que se revisa; después ya no, y la diferencia se explica', async () => {
  const t = montar();
  await t.alBanco(['Caja 1']);
  const a = await t.vender('efectivo'), b = await t.vender('transferencia');
  const corregir = (venta: string, forma_pago: string) => t.pedir(`/api/ventas/${venta}/corregir-pago`, { id: uuid(), forma_pago, motivo: 'era tarjeta', caja: 'Caja 1' });
  assert.equal((await corregir(a, 'tarjeta')).status, 201);
  assert.equal((await t.ver()).transferencias.length, 1);
  assert.equal((await corregir(b, 'tarjeta')).status, 201);
  assert.equal((await t.ver()).transferencias.length, 0, 'ya no es transferencia: no se espera en el banco');
  const tarde = await t.vender('efectivo');   // se cobró con tarjeta y nadie la corrigió a tiempo
  const corte = await t.cortar(75000);
  assert.equal(corte.tarjeta_sistema, 50000);
  assert.equal((await corregir(tarde, 'tarjeta')).status, 409, 'ya entró al corte');
  let c = await t.de(corte.id);
  assert.deepEqual([c.estado_terminal, c.sistema, c.terminal, c.cobrar], ['no_cuadra', 50000, 75000, 75000]);
  assert.equal((await t.revisar({ tipo: 'terminal', partidas: [corte.id], nota: 'Un ticket quedó en efectivo y era tarjeta' })).status, 201);
  assert.equal((await t.deposito([corte.id], 73000, { etiqueta: 'comision' })).status, 201);
  c = await t.de(corte.id);
  assert.deepEqual([c.estado_terminal, c.pendiente], ['explicado', 0]);

  // Devolver a la tarjeta al día siguiente resta del corte nuevo, también si se hace en otra caja: ese corte es el que lo descuenta del banco.
  const linea = (t.db.prepare('select id from venta_lineas where venta_id = ?').get(a) as { id: number }).id;
  const devuelta = await t.pedir(`/api/ventas/${a}/lineas/${linea}/cancelar`, { id: uuid(), cantidad: 1, motivo: 'no le quedó', caja: 'Caja 2' });
  assert.equal(devuelta.status, 201, JSON.stringify(devuelta.cuerpo));
  const otro = await t.cortar(0, 'Caja 2');
  assert.equal(otro.tarjeta_sistema, -25000);
  await t.alBanco(['Caja 2']);
  c = await t.de(otro.id);
  assert.deepEqual([c.estado_terminal, c.pendiente], ['devolucion', -25000]);
  assert.equal((await t.de(corte.id)).pendiente, 0, 'el corte ya cerrado no cambia');
});

test('terminal Point: lo que aprobó Mercado Pago cuenta solo, aunque se teclee mal el cierre', async () => {
  const t = montar();
  await t.alBanco(['Caja 1']);
  const point = (venta: string, monto: number, estado = 'aprobado') => t.db.prepare(`insert into cobros_point (venta_id, intento, monto, caja, tienda, terminal_id, estado, creado_en, actualizado_en)
    values (?, 1, ?, 'Caja 1', 'soledad', 'T', ?, '', '')`).run(venta, monto, estado);
  const a = await t.vender('tarjeta'), b = await t.vender('tarjeta');
  point(a, 25000);
  point(b, 25000, 'cancelado');
  const corte = await t.cortar(5000);   // tecleó mal
  assert.equal((await t.de(corte.id)).estado_terminal, 'no_cuadra', 'solo uno lo confirmó Mercado Pago');
  t.db.prepare(`update cobros_point set estado = 'aprobado' where venta_id = ?`).run(b);
  const c = await t.de(corte.id);
  assert.deepEqual([c.estado_terminal, c.cobrar], ['mercado_pago', 50000]);
  assert.equal((await t.revisar({ tipo: 'terminal', partidas: [corte.id], nota: 'x' })).status, 409, 'no hay nada que explicar');
});

test('«Revisar desde»: lo anterior no se pide ni se puede registrar; cada tienda va aparte', async () => {
  const t = montar();
  await t.alBanco(['Caja 1', 'Salk 1']);
  const viejo = t.corte(10000, 9000, 'Caja 1', '2026-02-01T00:00:00.000Z'), nuevo = t.corte(20000), salk = t.corte(30000, 30000, 'Salk 1');
  assert.equal((await t.ver()).cortes.length, 3);
  assert.equal((await t.pedir('/api/dinero/banco/desde', { desde: '2026-02-01' }, 'PUT')).status, 200);
  const v = await t.ver();
  assert.equal(v.desde, '2026-02-01T06:00:00.000Z', 'la medianoche de la tienda');
  assert.deepEqual(v.cortes.map((c: any) => [c.id, c.tienda]).sort(), [[nuevo, 'soledad'], [salk, 'salk']].sort());
  assert.equal((await t.deposito([viejo], 9000)).status, 409);
  assert.equal((await t.deposito([nuevo, salk], 50000)).status, 409, 'un depósito es de una tienda');
  assert.equal((await t.deposito([salk], 30000, { tienda: 'salk' })).status, 201);
  assert.equal((await t.pedir('/api/dinero/banco/desde', { desde: '01/02/2026' }, 'PUT')).status, 400);
  // La recolección tiene su propia fecha: no se mueve.
  assert.notEqual((await t.pedir('/api/dinero', undefined, 'GET')).cuerpo.desde, v.desde);
});

test('la migración deja todo vacío y apagado: sin nada desde antes, el titular en todas las cajas y nada pendiente', async () => {
  const t = tienda();
  t.db.prepare(`insert into cortes (id, caja, cajero, hasta, tickets, fondo_inicial, efectivo_ventas, efectivo_devoluciones, retiros, efectivo_esperado, efectivo_contado,
      diferencia, tarjeta_sistema, tarjeta_terminal, transferencias, dolarones, fondo_siguiente, entregado, creado_en)
    values (?, 'Caja 1', '', '2026-01-01T00:00:00.000Z', 0, 0, 0, 0, 0, 0, 0, 0, 5000, 4000, 0, 0, 0, 0, '')`).run(uuid());
  const v = (await t.pedir('/api/dinero/banco', undefined, 'GET')).cuerpo;
  assert.deepEqual([v.cortes, v.transferencias, v.revisiones, v.comision_bp], [[], [], [], null]);
  assert.ok(v.tiendas.every((x: any) => x.cajas.every((c: any) => c.destino === 'titular' && c.desde === null)));
  // Código antes que la migración: 503 claro aquí y /dinero sigue.
  t.db.exec(`drop table banco_partidas; drop table banco_revisiones; drop table tarjeta_destinos; delete from config where clave = 'banco_desde'; alter table arqueos drop column leido`);
  assert.equal((await t.pedir('/api/dinero/banco', undefined, 'GET')).status, 503);
  assert.equal((await t.pedir('/api/dinero/banco', { id: uuid(), tipo: 'deposito', tienda: 'soledad', fecha: hoyTienda(), partidas: [uuid()], recibido: 1 })).status, 503);
  assert.equal((await t.pedir('/api/dinero', undefined, 'GET')).status, 200);
});

test('datos inválidos: no se guarda nada', async () => {
  const t = montar();
  await t.alBanco(['Caja 1']);
  const c = t.corte(10000);
  for (const malo of [{ id: 'x' }, { tipo: 'otro' }, { tienda: 'luna' }, { partidas: [] }, { partidas: ['no'] }, { fecha: hoyTienda(1) }, { fecha: '2026-02-30' }, { recibido: -1 }, { recibido: 10.5 }, { recibido: '10000' }, { recibido: undefined }])
    assert.equal((await t.deposito([c], 10000, malo)).status, 400, JSON.stringify(malo));
  assert.equal((await t.revisar({ tipo: 'transferencia', partidas: [c], recibido: 1 })).status, 400, 'una transferencia no es un corte');
  assert.equal((await t.revisar({ tipo: 'transferencia', partidas: [`venta:${uuid()}`], recibido: 1 })).status, 409);
  assert.equal(t.cuenta('banco_revisiones') + t.cuenta('banco_partidas'), 0);
});

test('la pantalla contesta las tres preguntas con palabras: qué falta, cuánto y quién lo debe', () => {
  const corte = (extra: Record<string, unknown>) => ({ sistema: 10000, terminal: 10000, estado_terminal: 'cuadra', explicacion: null, destino: 'banco', cobrar: 10000, pendiente: 0,
    transferencias: 0, transferencias_pendientes: 0, transferencias_faltan: 0, ...extra });
  const contesta = (cortes: any[], transferencias: any[] = []) => respuestas(cortes, transferencias).map((r) => [r.respuesta, r.falta]);
  assert.deepEqual(contesta([corte({ transferencias: 2 })]), [['Sí', false], ['Nada pendiente', false], ['Nada pendiente', false]]);
  assert.deepEqual(contesta([corte({ sistema: 0, terminal: 0, cobrar: 0, estado_terminal: 'sin_tarjeta' })]), [['Sin cobros con tarjeta', false], ['Sin cobros con tarjeta', false], ['Sin transferencias', false]]);
  const malo = corte({ terminal: 9000, estado_terminal: 'no_cuadra', cobrar: 9000, pendiente: 4000 });
  assert.deepEqual(contesta([malo, corte({ destino: 'titular', pendiente: 10000 })], [{ importe: 25000 }]), [['No, en 1 corte', true],
    [`Faltan ${pesos(10000)} que debe el titular de la terminal y ${pesos(4000)} en el banco`, true], [`Falta 1 por confirmar: ${pesos(25000)}`, true]]);
  // Explicado no es lo mismo que haber cuadrado, y revisado no es lo mismo que haber llegado.
  const explicado = { ...malo, estado_terminal: 'explicado', explicacion: 'error de dedo', pendiente: 0 };
  assert.deepEqual(contesta([explicado])[0], ['Sí, menos en 1 corte ya explicado', false]);
  assert.equal(textoTerminal(malo), `La terminal dio ${pesos(9000)} y el sistema ${pesos(10000)}: faltan ${pesos(1000)}`);
  assert.match(textoTerminal(explicado), /Explicado: error de dedo$/);
  assert.equal(textoDinero(malo), `Falta en el banco: ${pesos(4000)} de ${pesos(9000)}`);
  assert.equal(textoDinero(explicado), 'Revisado en el banco');
  assert.equal(textoDinero(corte({ destino: 'titular', pendiente: 10000 })), `El titular debe ${pesos(10000)}`);
  assert.equal(textoDinero(corte({ destino: 'titular' })), 'El titular ya lo pagó');
  assert.equal(textoDinero(corte({ cobrar: -3000, pendiente: -3000 })), `Por descontar del próximo depósito: ${pesos(3000)}`);
  assert.equal(textoTransferencias(corte({ transferencias: 3, transferencias_pendientes: 1, transferencias_faltan: 25000 })), `Falta 1 de 3: ${pesos(25000)}`);
});
