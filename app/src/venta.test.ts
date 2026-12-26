// node --test src/venta.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { PUERTA } from './prueba-caja.ts';
import { totales, agregar, leerMultiplicador, efectivoAlcanza, montosRapidos, BILLETES, montoTransferidoRazonable, EXCEDENTE_MAXIMO, saldoCanjeable, pagoConDolarones, conflictoSocioVale, esCupon, saldoPapel, repartoDeCanje, cuentaDe, dolaronesGanados, maximoCanje, desfaseReloj, anticipoDePedido, envioDe, anticipoMinimoDe, ANTICIPO, ANTICIPO_ENVIO, viernesDeEnvio, promoInauguracion, letreroPromo, PROMO_DESCUENTO, PROMO_MINIMO, transferenciaDe, CLAVE_DESDE, debePreguntarSocio, guiaVale, precioBuenFin, letreroBuenFin, hayCajaMayoreo } from '../public/venta.js';

interface Linea { codigo: string; nombre: string; precio: number; cantidad: number }
const pieza = (codigo: string, precio: number) => ({ codigo, nombre: codigo, precio });

test('caja: solo el regalo requiere ticket de $1,000, sin descontar los D solicitados', () => {
  const socio = { disponible: 520_00, regalo_disponible: 500_00 };
  assert.equal(saldoCanjeable(null, 1000_00), 0);
  assert.equal(saldoCanjeable(socio, 999_99), 20_00);
  assert.equal(saldoCanjeable(socio, 1000_00), 520_00);
  assert.equal(saldoCanjeable(socio, 1000_01), 520_00);
  assert.equal(saldoCanjeable({ disponible: 20_00, regalo_disponible: 0 }, 20_00), 20_00);
});

test('el total suma precio por cantidad', () => {
  const lineas: Linea[] = [
    { codigo: 'ED-000001', nombre: 'Ventilador', precio: 25000, cantidad: 1 },
    { codigo: 'G19', nombre: 'General $19', precio: 1900, cantidad: 3 },
  ];
  const { piezas, total } = totales(lineas);
  assert.equal(piezas, 4);
  assert.equal(total, 30700); // $250 + 3 x $19 = $307
});

test('el cambio y lo que falta nunca son negativos a la vez', () => {
  const lineas: Linea[] = [{ codigo: 'G49', nombre: 'General $49', precio: 4900, cantidad: 1 }];
  assert.deepEqual(totales(lineas, 10000), { piezas: 1, subtotal: 4900, descuento: 0, total: 4900, aPagar: 4900, cambio: 5100, falta: 0 });
  assert.deepEqual(totales(lineas, 2000), { piezas: 1, subtotal: 4900, descuento: 0, total: 4900, aPagar: 4900, cambio: 0, falta: 2900 });
  assert.deepEqual(totales(lineas, 4900), { piezas: 1, subtotal: 4900, descuento: 0, total: 4900, aPagar: 4900, cambio: 0, falta: 0 });
});

test('un ticket vacio no cobra nada', () => {
  assert.deepEqual(totales([]), { piezas: 0, subtotal: 0, descuento: 0, total: 0, aPagar: 0, cambio: 0, falta: 0 });
});

test('escanear dos veces el mismo bote sube la cantidad, no agrega un renglon', () => {
  let lineas = agregar([], pieza('G19', 1900));
  lineas = agregar(lineas, pieza('G19', 1900));
  assert.equal(lineas.length, 1);
  assert.equal(lineas[0].cantidad, 2);
  assert.equal(totales(lineas).total, 3800);
});

test('dos piezas distintas son dos renglones', () => {
  let lineas = agregar([], pieza('ED-000001', 25000));
  lineas = agregar(lineas, pieza('ED-000002', 8500));
  assert.equal(lineas.length, 2);
  assert.equal(totales(lineas).total, 33500);
});

test('efectivo vacio (0) no alcanza para un total mayor a cero', () => {
  // Antes: dejar el campo en blanco enviaba efectivo=0 y la guarda no se activaba.
  assert.equal(efectivoAlcanza({ formaPago: 'efectivo', total: 4000, efectivo: 0 }), false);
});

test('efectivo exacto o de sobra si alcanza', () => {
  assert.equal(efectivoAlcanza({ formaPago: 'efectivo', total: 4000, efectivo: 4000 }), true);
  assert.equal(efectivoAlcanza({ formaPago: 'efectivo', total: 4000, efectivo: 5000 }), true);
});

test('#830 botones rápidos: «Exacto» y hasta 3 billetes mayores que lo que se debe, en centavos enteros', () => {
  assert.deepEqual(BILLETES, [2000, 5000, 10000, 20000, 50000, 100000]);
  const montos = (aPagar: number) => montosRapidos(aPagar).map((m) => (m.exacto ? 'exacto' : '') + m.centavos);
  assert.deepEqual(montos(13000), ['exacto13000', '20000', '50000', '100000']);                 // $130: $200, $500, $1,000
  assert.deepEqual(montos(1500), ['exacto1500', '2000', '5000', '10000']);                      // $15: tope de 3 billetes (una sola fila en la pantalla)
  assert.deepEqual(montos(1999), ['exacto1999', '2000', '5000', '10000']);
  assert.deepEqual(montos(10000), ['exacto10000', '20000', '50000', '100000']);                 // el billete igual a lo que se debe ya es «Exacto»
  assert.deepEqual(montos(100000), ['exacto100000']);                                           // $1,000: ningún billete cubre más
  assert.deepEqual(montos(125050), ['exacto125050']);                                           // más de $1,000: solo «Exacto»
  assert.deepEqual(montos(1), ['exacto1', '2000', '5000', '10000']);                   // un centavo: Exacto es el importe, no un billete
  assert.deepEqual(montos(0), []);
  assert.deepEqual(montos(-500), []);                                                           // Dolarones o pedido de más: nada que cobrar
  for (const malo of [NaN, 12.5, '300' as unknown as number, null as unknown as number]) assert.deepEqual(montosRapidos(malo), []);
  // Todo es entero y cada billete cubre lo que se debe: no hay floats ni billetes que no alcancen.
  for (const a of [1, 99, 1999, 2000, 4999, 10001, 49999, 99999]) {
    for (const m of montosRapidos(a)) { assert.ok(Number.isInteger(m.centavos)); assert.ok(m.centavos >= a); }
    assert.equal(montosRapidos(a)[0].centavos, a);
    assert.ok(montosRapidos(a).length <= 4);
  }
});

test('#830 un comprobante de más de $5,000 sobre lo que se debe se manda revisar; hasta ahí se acepta (el excedente se resuelve a mano)', () => {
  assert.equal(EXCEDENTE_MAXIMO, 500000);
  assert.equal(montoTransferidoRazonable(30000, 30000), true);
  assert.equal(montoTransferidoRazonable(530000, 30000), true, 'justo $5,000 de más');
  assert.equal(montoTransferidoRazonable(530001, 30000), false, 'un centavo más');
  assert.equal(montoTransferidoRazonable(7501234567890, 30000), false, 'un código de barras escaneado en «Monto»');
  assert.equal(montoTransferidoRazonable(100, 30000), true, 'lo que falta lo rechaza transferenciaDe, no esta función');
});

test('tarjeta no se valida contra el efectivo', () => {
  assert.equal(efectivoAlcanza({ formaPago: 'tarjeta', total: 4000, efectivo: 0 }), true);
});

test('10 D por bloque completo de $100 pagado', async () => {
  const { dolaronesGanados } = await import('../public/venta.js');
  assert.equal(dolaronesGanados(9900), 0);        // $99 no llega al bloque
  assert.equal(dolaronesGanados(10000), 1000);    // $100 -> 10 D
  assert.equal(dolaronesGanados(25000), 2000);    // $250 -> 20 D
  assert.equal(dolaronesGanados(199900), 19000);  // $1,999 -> 190 D
  assert.equal(dolaronesGanados(-500), 0);
});

test('con Dolarones, el efectivo se compara contra lo que falta pagar', () => {
  const lineas: Linea[] = [{ codigo: 'X', nombre: 'X', precio: 25000, cantidad: 1 }];
  const t = totales(lineas, 20000, 5000);         // $250, paga 50 D y $200 en efectivo
  assert.equal(t.total, 25000);
  assert.equal(t.aPagar, 20000);
  assert.equal(t.cambio, 0);
  assert.equal(t.falta, 0);
});

test('papel: 5 D por bloque; Usar máximo cubre total o saldo elegible sin exceder autorización', () => {
  assert.equal(dolaronesGanados(9900, 5), 0);
  assert.equal(dolaronesGanados(10000, 5), 500);
  assert.equal(dolaronesGanados(25000, 5), 1000);
  assert.equal(dolaronesGanados(199900, 5), 9500);
  const s = { disponible:50000, maximo:50000, regalo_disponible:0, expira_en:'2030-01-01T00:00:00Z' };
  const ahora = Date.parse('2026-10-02T00:00:00Z');
  assert.equal(maximoCanje(s, 30000, ahora), 30000);
  assert.equal(maximoCanje({ ...s, disponible:12000 }, 30000, ahora), 12000);
  assert.equal(maximoCanje({ ...s, maximo:5000 }, 30000, ahora), 5000);
  assert.equal(maximoCanje({ ...s, regalo_disponible:49000 }, 30000, ahora), 1000);
  assert.equal(maximoCanje({ ...s, maximo:undefined }, 30000, ahora), 0, 'teléfono no autoriza');
  assert.equal(maximoCanje({ ...s, expira_en:'fecha inválida' }, 30000, ahora), 0);
  assert.equal(maximoCanje(s, 30000, Date.parse(s.expira_en)), 0);
});

test('reloj de la caja: avisa solo pasados 10 min, con signo, y una cabecera ilegible no avisa', () => {
  const servidor = 'Wed, 07 Oct 2026 18:00:00 GMT';
  const t = Date.parse(servidor);
  assert.equal(desfaseReloj(t, servidor), 0);
  assert.equal(desfaseReloj(t + 10 * 60_000, servidor), 0);
  assert.equal(desfaseReloj(t + 25 * 60_000, servidor), 25);     // adelantado
  assert.equal(desfaseReloj(t - 90 * 60_000, servidor), -90);    // atrasado
  assert.equal(desfaseReloj(t, null), 0);
  assert.equal(desfaseReloj(t, 'basura'), 0);
});

test('el anticipo de un pedido baja lo que se cobra: efectivo y cambio se miden contra el resto', () => {
  const lineas: Linea[] = [{ codigo: 'ED-000001', nombre: 'Ventilador', precio: 30000, cantidad: 1 }];
  // $100 de anticipo en un ticket de $300: faltan $200, no $300.
  const t = totales(lineas, 20000, 0, 0, 10000);
  assert.equal(t.total, 30000);
  assert.equal(t.aPagar, 20000);
  assert.equal(t.falta, 0);
  assert.equal(t.cambio, 0);
  assert.equal(totales(lineas, 25000, 0, 0, 10000).cambio, 5000);
  assert.equal(totales(lineas, 15000, 0, 0, 10000).falta, 5000);
  // Sin anticipo todo sigue igual.
  assert.equal(totales(lineas, 20000).aPagar, 30000);
  // Con Dolarones tambien: 300 - 50 D - 100 de anticipo = 150.
  assert.equal(totales(lineas, 0, 5000, 0, 10000).aPagar, 15000);
});

test('anticipoDePedido: el saldo, sin pasar de lo que falta tras los Dolarones', () => {
  assert.equal(anticipoDePedido(10000, 30000), 10000);            // saldo menor al ticket
  assert.equal(anticipoDePedido(50000, 30000), 30000);            // saldo mayor: solo el ticket, el resto queda a favor
  assert.equal(anticipoDePedido(50000, 30000, 5000), 25000);      // con Dolarones, lo que falta
  assert.equal(anticipoDePedido(10000, 5000, 5000), 0);           // todo cubierto con Dolarones
  assert.equal(anticipoDePedido(10000, 0), 0);                    // ticket vacio
  assert.equal(anticipoDePedido(0, 30000), 0);
});

test('envio de un pedido: $99 bajo $1,000 de piezas, gratis desde $1,000', () => {
  assert.equal(envioDe(0), 0);
  assert.equal(envioDe(1_00), 99_00);
  assert.equal(envioDe(999_99), 99_00);
  assert.equal(envioDe(1000_00), 0);
  assert.equal(envioDe(2500_00), 0);
});

test('apartado (#662): $100 fijos en tienda y envío; bajo $100 se paga el total', () => {
  for (const [subtotal, anticipo] of [[0, 0], [50_00, 50_00], [60_00, 60_00], [99_99, 99_99], [100_00, 100_00], [150_00, 100_00], [250_00, 100_00], [1000_00, 100_00]]) {
    assert.equal(anticipoMinimoDe(subtotal, 'recoger'), anticipo);
    assert.equal(anticipoMinimoDe(subtotal, 'tienda'), anticipo);
    assert.equal(anticipoMinimoDe(subtotal, 'envio'), anticipo);
  }
  assert.equal(ANTICIPO, 100_00);
  assert.equal(ANTICIPO_ENVIO, ANTICIPO);
});

test('viernes de envío: corte estricto del jueves 20:00, con UTC-6 fijo', () => {
  for (const [instante, viernes] of [
    ['2026-10-22T19:59:59.999-06:00', '2026-10-23'],
    ['2026-10-22T20:00:00-06:00', '2026-10-30'],
    ['2026-10-23T00:00:00-06:00', '2026-10-30'],
    ['2026-10-23T19:00:00-06:00', '2026-10-30'],
    ['2026-10-24T09:00:00-06:00', '2026-10-30'],
    ['2026-10-25T09:00:00-06:00', '2026-10-30'],
    // #1209: 25 de diciembre y 1 de enero cerrados, sin salida; el corte del jueves 24 no adelanta nada.
    ['2026-12-17T20:00:00-06:00', '2027-01-08'],
    ['2026-12-24T19:59:00-06:00', '2027-01-08'],
    ['2026-12-31T19:59:00-06:00', '2027-01-08'],
    ['2026-12-31T20:00:00-06:00', '2027-01-08'],
    // Incluso en fechas históricas con horario de verano se usa UTC-6 fijo.
    ['2020-07-03T01:59:00Z', '2020-07-03'],
    ['2020-07-03T02:00:00Z', '2020-07-10'],
  ]) assert.equal(viernesDeEnvio(instante), viernes, instante);
});

// Cobro con pedido (Issue #269): el saldo solo existe en el servidor, asi que nunca se encola sin red.
const cajaFuente = readFileSync('public/caja.html', 'utf8');
const cobroPedido = (fetchSimulado: () => Promise<unknown>, forma = 'efectivo', opciones: { sinPedido?: boolean; valores?: Record<string, string>; socio?: unknown; sinRed?: boolean; respuestaSocio?: string } = {}) => {
  const preguntasSocio: number[] = [];
  const abiertas: string[] = [];
  const guardadas: unknown[] = [];
  const enviadas: any[] = [];
  const elementos = new Map<string, any>();
  const $ = (id: string) => {
    if (!elementos.has(id)) elementos.set(id, { value: opciones.valores?.[id] ?? (id === 'efectivo' ? '200' : ''), textContent: '', style: {}, focus() { this.enfocado = true; } });
    return elementos.get(id);
  };
  const contexto: Record<string, unknown> = {
    crypto, Date, $, AbortSignal, Object, Math, totales, efectivoAlcanza, saldoCanjeable, pagoConDolarones, dolaronesGanados, anticipoDePedido, transferenciaDe, CLAVE_DESDE, montoTransferidoRazonable, ...PUERTA,
    lineas: [{ producto_id: 'p1', codigo: 'ED-000001', nombre: 'Ventilador', precio: 30000, cantidad: 1 }],
    socio: opciones.socio ?? null, valesCargados: [], catalogo: new Map(), debePreguntarSocio, navigator: { onLine: !opciones.sinRed },
    preguntarSocio: async () => { preguntasSocio.push(1); return opciones.respuestaSocio ?? 'cobrar'; }, abrirAlta: () => abiertas.push('/socios'), pedidoCargado: opciones.sinPedido ? null : { id: 'ped-1', folio: 17, saldo: 10000 },
    impresionRemota: () => false, exigirCaja: () => true, cajaActual: () => 'Caja 1', quienCobra: () => '', dolaronesPedidos: () => 0,
    descuento: null, descuentoAplicado: () => 0, promoActual: () => 0, totalNeto: () => 30000, pintarDescuento() {}, revisarVencimientoDescuento: () => false,
    pesos: String, dolares: String, pintar() {}, quitarSocio() {}, sincronizar() {}, refrescarMeta() {}, cargarCatalogo() {},
    abrirCajon() {}, imprimirTicket: () => ({ then() {} }), pintarImpresora() {}, promoConfig: null,
    store: async (almacen: string, _modo: string, fn: any) => fn({ put(v: unknown) { if (almacen === 'ventas') guardadas.push(v); } }),
    fetch: async (ruta: string, opciones: any) => { enviadas.push({ ruta, ...JSON.parse(opciones.body) }); return fetchSimulado(); },
  };
  const avisoRojo = cajaFuente.slice(cajaFuente.indexOf('const avisoRojo ='), cajaFuente.indexOf('\n', cajaFuente.indexOf('const avisoRojo =')));
  const conPedido = cajaFuente.slice(cajaFuente.indexOf('async function cobrarConPedido('), cajaFuente.indexOf('/* ---------- cobro: primero'));
  const cobro = cajaFuente.slice(cajaFuente.indexOf('async function cobrar('), cajaFuente.indexOf('let sincronizando = false;'));
  const errorClave = cajaFuente.slice(cajaFuente.indexOf('function errorClave('), cajaFuente.indexOf("for (const id of ['clave-rastreo'"));
  const cobrarReal = runInNewContext(`let idVenta = null, creadoEnVenta = null, cobrando = false, folioIncierto = null, cobroIncierto = null;
    ${avisoRojo}\n${conPedido}\n${errorClave}\n${cobro}; cobrar`, contexto);
  // El argumento es el botón de cobro que se tocó (#830): por omisión, el que dice `forma`.
  return { cobrar: (f = forma) => cobrarReal(f), contexto, guardadas, enviadas, preguntasSocio, abiertas, $ };
};

// Reemplaza la prueba de la ventana «¿Efectivo o tarjeta?» (17/10, #260): ahora no hay forma por omisión ni ventana, el botón tocado es la elección.
test('17/10 (#830): la forma sale del botón tocado; tarjeta no manda el efectivo escrito y lo borra; sin una forma conocida no se cobra', async () => {
  const ok = async () => ({ ok: true, status: 201, json: async () => ({ id: 'x', ganados: 0, vale_emitido: null, saldo_pedido: 0 }) });
  const conTarjeta = cobroPedido(ok, 'tarjeta');            // escribió $200 y toca «Cobrar con tarjeta»
  await conTarjeta.cobrar();
  assert.equal(conTarjeta.enviadas[0].forma_pago, 'tarjeta');
  assert.equal(conTarjeta.enviadas[0].efectivo, 0);
  assert.equal(conTarjeta.$('efectivo').value, '');
  const conEfectivo = cobroPedido(ok, 'efectivo');
  await conEfectivo.cobrar();
  assert.equal(conEfectivo.enviadas[0].forma_pago, 'efectivo');
  assert.equal(conEfectivo.enviadas[0].efectivo, 20000);
  for (const rara of ['', 'Efectivo', 'cheque']) {
    const ninguna = cobroPedido(ok, rara);
    await ninguna.cobrar();
    assert.equal(ninguna.enviadas.length, 0, String(rara));
    assert.equal(ninguna.guardadas.length, 0, String(rara));
    assert.equal(ninguna.$('efectivo').value, '200', 'sin forma no se toca nada');
  }
  const sinDinero = cobroPedido(ok, 'sin-dinero');          // ese botón solo existe con todo cubierto: con $200 por cobrar no cobra
  await sinDinero.cobrar();
  assert.equal(sinDinero.enviadas.length, 0);
});

test('cobro con pedido sin red: avisa y no encola la venta ni cierra el ticket', async () => {
  const c = cobroPedido(async () => { throw new Error('sin red'); });
  await c.cobrar();
  assert.equal(c.guardadas.length, 0);
  assert.equal(c.enviadas.length, 1);
  assert.equal(c.enviadas[0].pedido_id, 'ped-1');
  assert.equal(c.enviadas[0].anticipo, 10000);
  assert.match(c.$('aviso').textContent, /Sin red.*pedido/);
  assert.equal((c.contexto.pedidoCargado as any).folio, 17);      // sigue cargado para reintentar
  assert.equal((c.contexto.lineas as unknown[]).length, 1);
});

test('cobro con pedido: espera al servidor, manda anticipo y cobra solo el resto', async () => {
  const c = cobroPedido(async () => ({ ok: true, status: 201, json: async () => ({ id: 'x', ganados: 0, vale_emitido: null, saldo_pedido: 0 }) }));
  await c.cobrar();
  assert.equal(c.guardadas.length, 0);                              // nunca pasa por la cola local
  assert.equal(c.enviadas[0].anticipo, 10000);
  assert.equal(c.enviadas[0].efectivo, 20000);
  assert.match(c.$('aviso').textContent, /Cobrado\. Cambio 0.*Anticipo P-17 −10000\./);
  assert.equal(c.contexto.pedidoCargado, null);
  assert.equal((c.contexto.lineas as unknown[]).length, 0);
});

// Transferencia desde $300 (#593): la caja pide la clave de rastreo y el monto, y el cobro espera al servidor.
const idToTransferencia = { 'clave-rastreo': ' ejemplo 123456 ', 'monto-transferido': '300', 'banco-emisor': '40012' };
test('caja: transferencia de $300 o mas sin clave no se cobra; el error queda junto al campo', async () => {
  const c = cobroPedido(async () => { throw new Error('no debe pedir nada'); }, 'transferencia', { sinPedido: true });
  await c.cobrar();
  assert.equal(c.enviadas.length, 0);
  assert.equal(c.guardadas.length, 0);
  assert.match(c.$('clave-error').textContent, /Escribe la clave de rastreo/);
  assert.equal(c.$('clave-rastreo').enfocado, true);
  const poco = cobroPedido(async () => { throw new Error('no debe pedir nada'); }, 'transferencia',
    { sinPedido: true, valores: { ...idToTransferencia, 'monto-transferido': '299.99' } });
  await poco.cobrar();
  assert.equal(poco.enviadas.length, 0);
  assert.match(poco.$('clave-error').textContent, /Pídele al cliente que transfiera lo que falta/);
  assert.equal(poco.$('monto-transferido').enfocado, true);
});

test('caja: transferencia con clave pero sin banco no se cobra; el error queda junto al campo del banco (#603)', async () => {
  const c = cobroPedido(async () => { throw new Error('no debe pedir nada'); }, 'transferencia',
    { sinPedido: true, valores: { ...idToTransferencia, 'banco-emisor': '' } });
  await c.cobrar();
  assert.equal(c.enviadas.length, 0);
  assert.equal(c.guardadas.length, 0);
  assert.match(c.$('clave-error').textContent, /Elige el banco/);
  assert.equal(c.$('banco-emisor').enfocado, true);
});

test('caja: transferencia con clave se manda normalizada, espera al servidor y avisa el excedente; sin red no se encola', async () => {
  const ok = async () => ({ ok: true, status: 201, json: async () => ({ id: 'x', ganados: 0, vale_emitido: null, saldo_pedido: null, excedente_transferencia: 1500 }) });
  const c = cobroPedido(ok, 'transferencia', { sinPedido: true, valores: { ...idToTransferencia, 'monto-transferido': '315' } });
  await c.cobrar();
  assert.equal(c.enviadas[0].forma_pago, 'transferencia');
  assert.equal(c.enviadas[0].clave_rastreo, 'EJEMPLO123456');
  assert.equal(c.enviadas[0].monto_transferido, 31500);
  assert.equal(c.enviadas[0].banco_emisor, '40012');   // el CEP de Banxico lo pide (#603)
  assert.equal(c.guardadas.length, 0);
  assert.match(c.$('aviso').textContent, /Cobrado.*Sobraron 1500 en la transferencia/);
  assert.equal(c.$('clave-rastreo').value, '');   // el siguiente ticket empieza limpio

  const sinRed = cobroPedido(async () => { throw new Error('sin red'); }, 'transferencia', { sinPedido: true, valores: idToTransferencia });
  await sinRed.cobrar();
  assert.equal(sinRed.guardadas.length, 0);
  assert.match(sinRed.$('aviso').textContent, /Sin red.*clave de rastreo/);
  assert.equal((sinRed.contexto.lineas as unknown[]).length, 1);
});

test('caja: transferencia bajo $300 sigue como siempre, sin clave y con la cola local', async () => {
  const c = cobroPedido(async () => { throw new Error('sin red'); }, 'transferencia', { sinPedido: true });
  (c.contexto.lineas as any[])[0].precio = 29999;
  await c.cobrar();
  assert.equal(c.guardadas.length, 1);                       // se encola como hoy
  assert.equal(c.enviadas[0].clave_rastreo, undefined);
});

test('cobro con pedido rechazado por el servidor deja el ticket y el pedido para corregir', async () => {
  const c = cobroPedido(async () => ({ ok: false, status: 409, json: async () => ({ error: 'El saldo del pedido cambió o venció. Vuelve a cargarlo.' }) }));
  await c.cobrar();
  assert.match(c.$('aviso').textContent, /Vuelve a cargarlo/);
  assert.equal((c.contexto.pedidoCargado as any).folio, 17);
  assert.equal(c.guardadas.length, 0);
});

test('3* antes del codigo agrega 3 piezas en un renglon (#358)', () => {
  assert.deepEqual(leerMultiplicador('ED-000123'), { cantidad: 1, codigo: 'ED-000123' });
  assert.deepEqual(leerMultiplicador('3*123'), { cantidad: 3, codigo: '123' });
  assert.deepEqual(leerMultiplicador(' 12 * juguetes 49'), { cantidad: 12, codigo: 'juguetes 49' });
  assert.equal(leerMultiplicador('0*123'), null);
  assert.equal(leerMultiplicador('100*123'), null);
  let lineas = agregar([], pieza('G19', 1900), 3);
  lineas = agregar(lineas, pieza('G19', 1900));
  assert.equal(lineas.length, 1);
  assert.equal(lineas[0].cantidad, 4);
  assert.equal(totales(lineas).total, 7600);
});

test('promo de inauguracion (#487): $100 desde $300.00 exactos, nada por debajo ni fuera de la ventana', () => {
  const ventana = { desde: '2026-10-24T17:00:00Z', hasta: '2026-10-26T02:00:00Z' };
  const dentro = Date.parse('2026-10-24T18:00:00Z');
  assert.equal(PROMO_DESCUENTO, 10000);
  assert.equal(PROMO_MINIMO, 30000);
  assert.equal(promoInauguracion(30000, dentro, ventana), 10000, 'borde: $300.00 exactos');
  assert.equal(promoInauguracion(29999, dentro, ventana), 0, '$299.99');
  assert.equal(promoInauguracion(500000, dentro, ventana), 10000, 'monto fijo, no porcentaje');
  assert.equal(promoInauguracion(30000, Date.parse('2026-10-24T16:59:59Z'), ventana), 0, 'antes de abrir');
  assert.equal(promoInauguracion(30000, Date.parse('2026-10-26T02:00:00Z'), ventana), 0, 'ya cerro');
  assert.equal(promoInauguracion(30000, dentro, null), 0, 'sin configurar');
});

test('letrero de promos en la caja: cuántas quedan solo dentro de la ventana', () => {
  const ventana = { desde: '2026-10-24T17:00:00Z', hasta: '2026-10-26T02:00:00Z' };
  const dentro = Date.parse('2026-10-24T18:00:00Z');
  assert.equal(letreroPromo({ ...ventana, restantes: 37 }, dentro), 'Promos de $100: quedan 37');
  assert.equal(letreroPromo({ ...ventana, restantes: 0 }, dentro), 'Promo de $100 agotada');
  assert.equal(letreroPromo(ventana, dentro), 'Promo $100 activa', 'sin tope');
  assert.equal(letreroPromo({ ...ventana, restantes: 37 }, Date.parse('2026-10-24T16:59:59Z')), '', 'antes de abrir');
  assert.equal(letreroPromo({ ...ventana, restantes: 37 }, Date.parse('2026-10-26T02:00:00Z')), '', 'ya cerró');
  assert.equal(letreroPromo(null, dentro), '', 'sin configurar');
});

test('cobrar sin socio real pregunta (#730): sin socio o solo con vale, y solo con red', () => {
  assert.equal(debePreguntarSocio(null, true), true);
  assert.equal(debePreguntarSocio({ vale: true, disponible: 100_00 }, true), true);
  assert.equal(debePreguntarSocio({ numero: 7, disponible: 0 }, true), false);
  assert.equal(debePreguntarSocio(null, false), false);
  assert.equal(debePreguntarSocio({ vale: true }, false), false);
});

test('cobrar sin socio (#730): «buscarlo» y «darlo de alta» no cobran y dejan el foco en el socio; «cobrar así» cobra como hoy', async () => {
  const ok = async () => ({ ok: true, status: 201, json: async () => ({ id: 'x', ganados: 0, vale_emitido: null, saldo_pedido: null }) });
  for (const [respuesta, abre] of [['buscar', 0], ['alta', 1], ['', 0]] as const) {
    const c = cobroPedido(ok, 'tarjeta', { sinPedido: true, respuestaSocio: respuesta });
    await c.cobrar();
    assert.equal(c.preguntasSocio.length, 1, respuesta);
    assert.equal(c.enviadas.length, 0, respuesta);               // nada se cobra ni se encola
    assert.equal(c.guardadas.length, 0, respuesta);
    assert.deepEqual(c.abiertas, abre ? ['/socios'] : [], respuesta);
    assert.equal(c.$('socio').enfocado, true, respuesta);
  }
  const asi = cobroPedido(ok, 'tarjeta', { sinPedido: true, respuestaSocio: 'cobrar' });
  await asi.cobrar();
  assert.equal(asi.enviadas.length, 1);
  assert.equal(asi.enviadas[0].cliente_id, null);
  assert.deepEqual(asi.abiertas, []);
});

test('cobrar con socio real, o sin red, no pregunta; con solo vale sí (#730)', async () => {
  const ok = async () => ({ ok: true, status: 201, json: async () => ({ id: 'x', ganados: 0, vale_emitido: null, saldo_pedido: null }) });
  const conSocio = cobroPedido(ok, 'tarjeta', { sinPedido: true, socio: { id: 's1', numero: 7, disponible: 0 } });
  await conSocio.cobrar();
  assert.equal(conSocio.preguntasSocio.length, 0);
  assert.equal(conSocio.enviadas.length, 1);
  const sinRed = cobroPedido(ok, 'tarjeta', { sinPedido: true, sinRed: true });
  await sinRed.cobrar();
  assert.equal(sinRed.preguntasSocio.length, 0);
  assert.equal(sinRed.enviadas.length, 1);
  const conVale = cobroPedido(ok, 'tarjeta', { sinPedido: true, socio: { vale: true, disponible: 0 }, respuestaSocio: 'buscar' });
  await conVale.cobrar();
  assert.equal(conVale.preguntasSocio.length, 1);
  assert.equal(conVale.enviadas.length, 0);
});

test('guía de vale para quien quiere ser socio (#758): QR solo si todos son de compra completos y vigentes', () => {
  const ahora = Date.parse('2026-11-08T12:00:00Z');
  const completo = { codigo: 'DP-1', completo: true, expira_en: '2026-11-30T00:00:00Z' };
  const cupon = { codigo: 'DP-2', completo: false, expira_en: '2026-11-30T00:00:00Z' };
  const vencido = { ...completo, expira_en: '2026-11-08T11:00:00Z' };
  assert.equal(guiaVale([], ahora), '');
  assert.equal(guiaVale(undefined, ahora), '');
  assert.match(guiaVale([completo], ahora), /QR.*pasa a su cuenta al doble.*hasta 2 vales por semana.*busca como socio/);
  assert.match(guiaVale([completo, completo], ahora), /^Son vales de compra completos/);
  assert.match(guiaVale([cupon], ahora), /no se pueden pasar a una cuenta.*sin ser socio.*no acumula.*antes de que venza/);
  assert.doesNotMatch(guiaVale([cupon], ahora), /QR/);
  assert.match(guiaVale([vencido], ahora), /no se pueden pasar/, 'venció en el ticket: ya no pasa');
  assert.match(guiaVale([completo, cupon], ahora), /un cupón o un vale usado en parte, no/, 'mezcla: mensaje corto y genérico');
  assert.equal(guiaVale([{ codigo: 'DP-3', expira_en: '2026-11-30T00:00:00Z' }], ahora).includes('QR'), false, 'servidor viejo sin `completo`');
});

// Socio y vale no se juntan (#758): se pregunta antes de quitar uno por otro, y cancelar deja el ticket intacto.
const buscarConAviso = (inicial: { socio?: any; vales?: any[] }, texto: string, respuesta: string, vale = false, origen?: string) => {
  const elementos = new Map<string, any>();
  const $ = (id: string) => {
    if (!elementos.has(id)) elementos.set(id, { value: '', textContent: '', innerHTML: '', hidden: false, style: {}, focus() { this.enfocado = true; },
      ...(id === 'dlg-reemplazo' ? { open: false, returnValue: '', showModal() { this.open = true; },
        addEventListener(_: string, fn: () => void) { setTimeout(() => { this.open = false; this.returnValue = respuesta; fn(); }); } } : {}) });
    return elementos.get(id);
  };
  $('socio').value = texto;
  const pedidos: string[] = [];
  const cuerpo = vale ? { vale: true, disponible: 1000, maximo: 1000, expira_en: '2099-01-01T00:00:00Z', completo: origen !== 'manual', ...(origen ? { origen } : {}) }
    : { numero: 7, nombre: 'Ana', disponible: 500, maximo: 500, expira_en: '2099-01-01T00:00:00Z' };
  const contexto = { $, guiaVale, conflictoSocioVale, dolares: String, escapar: String, idVenta: 'x', pintar() {}, ticketEnDuda: () => false, preguntarDolarones() {}, avisoRojo() {}, setTimeout, Promise, Date, Math,
    fetch: async (ruta: string) => { pedidos.push(ruta); return { ok: true, json: async () => cuerpo }; },
    codigoDeDigitos: () => null, hayCajaMayoreo };   // #1134: buscarSocio rechaza con una caja de mayoreo en el ticket
  const bloque = cajaFuente.slice(cajaFuente.indexOf('function pintarSocio()'), cajaFuente.indexOf("$('buscar-socio').addEventListener"));
  const buscar = runInNewContext(`let socio = ${JSON.stringify(inicial.socio ?? null)}, valesCargados = ${JSON.stringify(inicial.vales ?? [])}, busquedaSocio = 0,
    cobrando = false, valesPrueba = false, codigoSocio = '', codigoLlegada = '', usarTodos = false, whatsappCodigo = false, whatsappEnviado = null, lineas = [];
    ${cajaFuente.slice(cajaFuente.indexOf('function cambiarTicket('), cajaFuente.indexOf('// Pedido por WhatsApp cargado'))}
    ${bloque}; ({ buscarSocio, estado: () => ({ socio, valesCargados }) })`, contexto);
  return { ...buscar, $, pedidos };
};
const valeEnTicket = { socio: { vale: true, disponible: 1000, maximo: 1000, expira_en: '2099-01-01T00:00:00Z' }, vales: [{ codigo: 'DP-AAAAAAAAAAAAAAAA', completo: true, expira_en: '2099-01-01T00:00:00Z' }] };
const socioEnTicket = { socio: { numero: 7, nombre: 'Ana', disponible: 500, maximo: 500, expira_en: '2099-01-01T00:00:00Z' } };

test('buscar socio con un vale de compra en el ticket pregunta; cancelar deja el vale y no consulta nada', async () => {
  const c = buscarConAviso(valeEnTicket, '#7', '');
  await c.buscarSocio();
  assert.match(c.$('dlg-reemplazo-texto').textContent, /no se combinan.*el vale sale del ticket.*QR/);
  assert.equal(c.$('dlg-reemplazo-ok').textContent, 'Quitar el vale y buscar al socio');
  assert.equal(c.pedidos.length, 0);
  assert.equal(c.estado().socio.vale, true);
  assert.equal(c.estado().valesCargados.length, 1);
  assert.equal(c.$('socio').value, '');
});

test('buscar socio con vale en el ticket y aceptar: sale el vale y entra el socio', async () => {
  const c = buscarConAviso(valeEnTicket, '#7', 'quitar');
  await c.buscarSocio();
  assert.deepEqual(c.pedidos, ['/api/socios?q=%237']);
  assert.equal(c.estado().socio.numero, 7);
  assert.equal(c.estado().valesCargados.length, 0);
});

test('escanear un vale de compra con socio en el ticket pregunta; cancelar deja al socio, aceptar lo cambia por el vale', async () => {
  const cancela = buscarConAviso(socioEnTicket, 'DP-BBBBBBBBBBBBBBBB', '', true);
  await cancela.buscarSocio();
  assert.match(cancela.$('dlg-reemplazo-texto').textContent, /socio en el ticket \(#7 · Ana\).*no se combinan/);
  assert.deepEqual(cancela.pedidos, ['/api/vales/buscar'], 'el vale se consulta primero: de su origen depende si se pregunta (#927)');
  assert.equal(cancela.estado().socio.numero, 7);
  assert.equal(cancela.$('socio').value, '#7');

  const acepta = buscarConAviso(socioEnTicket, 'DP-BBBBBBBBBBBBBBBB', 'quitar', true);
  await acepta.buscarSocio();
  assert.deepEqual(acepta.pedidos, ['/api/vales/buscar']);
  assert.equal(acepta.estado().socio.vale, true);
  assert.equal(acepta.estado().valesCargados[0].completo, true);
});

const cuponEnTicket = { socio: { vale: true, disponible: 1000, maximo: 1000, expira_en: '2099-01-01T00:00:00Z' },
  vales: [{ codigo: 'DP-CCCCCCCCCCCCCCCC', disponible: 1000, completo: false, expira_en: '2099-01-01T00:00:00Z', origen: 'manual' }] };
const mixtoEnTicket = { socio: { vale: true, disponible: 2000, maximo: 2000, expira_en: '2099-01-01T00:00:00Z' },
  vales: [cuponEnTicket.vales[0], { codigo: 'DP-AAAAAAAAAAAAAAAA', disponible: 1000, completo: true, expira_en: '2099-01-01T00:00:00Z', origen: 'compra' }] };

test('un cupón se suma al socio del ticket sin preguntar y el socio no cambia (#927)', async () => {
  for (const origen of ['manual', 'devolucion']) {
    const c = buscarConAviso({ ...socioEnTicket, vales: [] }, 'DP-BBBBBBBBBBBBBBBB', '', true, origen);
    await c.buscarSocio();
    assert.deepEqual(c.pedidos, ['/api/vales/buscar']);
    assert.equal(c.$('dlg-reemplazo-texto').textContent, '', 'no se preguntó');
    assert.equal(c.estado().socio.numero, 7);
    assert.equal(c.estado().socio.vale, undefined);
    assert.deepEqual([...c.estado().valesCargados].map((v: any) => [v.codigo, v.origen]), [['DP-BBBBBBBBBBBBBBBB', origen]]);
    assert.equal(c.$('socio').value, '', 'el siguiente cupón se escanea aquí mismo');
    assert.match(c.$('socio-info').innerHTML, /#7 · Ana[\s\S]*Cupón/);
    assert.doesNotMatch(c.$('socio-info').innerHTML, /Vale impreso/);
  }
});

test('buscar al socio con solo cupones en el ticket no pregunta y los conserva; con un vale de compra pregunta y solo salen los vales de compra (#927)', async () => {
  const solo = buscarConAviso(cuponEnTicket, '#7', '');
  await solo.buscarSocio();
  assert.equal(solo.$('dlg-reemplazo-texto').textContent, '');
  assert.equal(solo.estado().socio.numero, 7);
  assert.equal(solo.estado().valesCargados.length, 1);

  const cancela = buscarConAviso(mixtoEnTicket, '#7', '');
  await cancela.buscarSocio();
  assert.match(cancela.$('dlg-reemplazo-texto').textContent, /Hay un vale de compra.*no se combinan.*los cupones sí.*el vale sale del ticket/);
  assert.equal(cancela.pedidos.length, 0);
  assert.equal(cancela.estado().valesCargados.length, 2);
  assert.equal(cancela.estado().socio.vale, true);

  const acepta = buscarConAviso(mixtoEnTicket, '#7', 'quitar');
  await acepta.buscarSocio();
  assert.equal(acepta.estado().socio.numero, 7);
  assert.deepEqual([...acepta.estado().valesCargados].map((v: any) => v.origen), ['manual'], 'el cupón se queda');
});

test('un vale de compra escaneado con cupones y sin socio se suma; con socio reemplaza al socio y los cupones se quedan (#927)', async () => {
  const sinSocio = buscarConAviso(cuponEnTicket, 'DP-BBBBBBBBBBBBBBBB', '', true, 'compra');
  await sinSocio.buscarSocio();
  assert.equal(sinSocio.$('dlg-reemplazo-texto').textContent, '');
  assert.equal(sinSocio.estado().valesCargados.length, 2);

  const conSocio = { socio: socioEnTicket.socio, vales: cuponEnTicket.vales };
  const acepta = buscarConAviso(conSocio, 'DP-BBBBBBBBBBBBBBBB', 'quitar', true, 'compra');
  await acepta.buscarSocio();
  assert.equal(acepta.estado().socio.vale, true);
  assert.deepEqual([...acepta.estado().valesCargados].map((v: any) => v.origen), ['manual', 'compra']);
  assert.equal(acepta.estado().socio.disponible, 2000);
});

test('conflictoSocioVale: solo un vale de compra choca con el socio; un vale sin origen cuenta como de compra', () => {
  const socio = { numero: 7, disponible: 500 }, agregado = { vale: true };
  const cupon = { codigo: 'DP-1', origen: 'devolucion' }, compra = { codigo: 'DP-2', origen: 'compra' }, viejo = { codigo: 'DP-3' };
  assert.deepEqual([esCupon(cupon), esCupon(compra), esCupon(viejo), esCupon(undefined)], [true, false, false, false]);
  // Escanear un vale
  assert.equal(conflictoSocioVale({ socio, vales: [], esVale: true, origen: 'manual' }).pregunta, '');
  assert.equal(conflictoSocioVale({ socio, vales: [], esVale: true, origen: 'compra' }).pregunta, 'quitar-socio');
  assert.equal(conflictoSocioVale({ socio, vales: [], esVale: true }).pregunta, 'quitar-socio', 'sin origen, lo prudente');
  assert.equal(conflictoSocioVale({ socio: agregado, vales: [compra], esVale: true, origen: 'compra' }).pregunta, '', 'con vales solos se suma');
  assert.equal(conflictoSocioVale({ socio: null, vales: [], esVale: true, origen: 'compra' }).pregunta, '');
  // Buscar al socio
  const c = conflictoSocioVale({ socio: agregado, vales: [cupon, compra, viejo], esVale: false });
  assert.deepEqual([c.pregunta, c.quitar, c.quedan], ['quitar-vales', [compra, viejo], [cupon]]);
  assert.equal(conflictoSocioVale({ socio: agregado, vales: [cupon], esVale: false }).pregunta, '');
  assert.equal(conflictoSocioVale({ socio, vales: [], esVale: false }).pregunta, '');
});

test('pagoConDolarones (#927): cupones primero y la cuenta pone el resto; la cuenta pide su código, su máximo y su vigencia', () => {
  const ahora = Date.parse('2026-11-25T12:00:00Z');
  const cuenta = { numero: 7, disponible: 5000, regalo_disponible: 0, maximo: 2000, expira_en: '2026-11-25T12:05:00Z' };
  const cupones = [{ codigo: 'DP-1', disponible: 1500, expira_en: '2026-12-25T00:00:00Z' }];
  const p = (extra: Record<string, unknown>) => pagoConDolarones({ socio: cuenta, vales: cupones, codigoSocio: 'DC-x', total: 25000, ahora, ...extra });
  assert.deepEqual(repartoDeCanje(1000, 1500), { papel: 1000, cuenta: 0 });
  assert.deepEqual(repartoDeCanje(3000, 1500), { papel: 1500, cuenta: 1500 });
  assert.deepEqual(repartoDeCanje(-5, 1500), { papel: 0, cuenta: 0 });
  assert.equal(cuentaDe({ vale: true }), null);
  assert.equal(saldoPapel(cupones, ahora), 1500);
  assert.equal(saldoPapel([{ disponible: 100, expira_en: '2026-01-01T00:00:00Z' }], ahora), 0);
  // «Usar máximo»: 15 D de cupones + 20 D que autorizó el código; no más que el ticket.
  assert.equal(p({}).maximo, 3500);
  assert.equal(p({ total: 2000 }).maximo, 2000);
  assert.equal(p({ codigoSocio: '', socio: { ...cuenta, maximo: undefined, expira_en: undefined } }).maximo, 1500, 'por teléfono solo el papel');
  assert.equal(p({}).canjeable, 1500 + 5000);
  // Autorización: el papel solo no pide código; la cuenta, sí, y dentro de su máximo.
  assert.equal(p({ usados: 1500, codigoSocio: '' }).autorizado, true);
  assert.equal(p({ usados: 1600, codigoSocio: '' }).autorizado, false);
  assert.equal(p({ usados: 3500 }).autorizado, true);
  assert.equal(p({ usados: 3501 }).autorizado, false, 'la cuenta pasa de lo que autorizó el código');
  assert.equal(p({ usados: 1600, ahora: Date.parse('2026-11-25T12:10:00Z') }).autorizado, false, 'el código venció');
  assert.equal(p({ usados: 1600, ahora: 0 }).autorizado, true, 'folio en duda: se reintenta con lo mismo');
  assert.deepEqual(p({ usados: 3000 }).reparto, { papel: 1500, cuenta: 1500 });
  // Un cupón que ya venció en el ticket frena el cobro aunque la cuenta alcance (el servidor rechazaría el ticket).
  const vencido = [...cupones, { codigo: 'DP-2', disponible: 100, expira_en: '2026-11-25T11:00:00Z' }];
  assert.equal(p({ vales: vencido, usados: 500 }).autorizado, false);
  // Solo vales (sin socio de verdad): como antes, el máximo es su saldo.
  const soloVales = pagoConDolarones({ socio: { vale: true, disponible: 1500 }, vales: cupones, codigoSocio: 'DP-1', total: 25000, usados: 1500, ahora });
  assert.deepEqual([soloVales.maximo, soloVales.autorizado, soloVales.canjeable], [1500, true, 1500]);
  assert.equal(pagoConDolarones({ socio: null, vales: [], total: 25000, ahora }).maximo, 0);
});

test('sumar otro vale a un vale, o un socio a otro socio, no pregunta (no hay mezcla)', async () => {
  const sumar = buscarConAviso(valeEnTicket, 'DP-BBBBBBBBBBBBBBBB', '', true);
  await sumar.buscarSocio();
  assert.equal(sumar.$('dlg-reemplazo').open, false);
  assert.equal(sumar.estado().valesCargados.length, 2);
  const otro = buscarConAviso(socioEnTicket, '#7', '');
  await otro.buscarSocio();
  assert.equal(otro.$('dlg-reemplazo-texto').textContent, '');
});

test('ventana «¿El cliente es socio?» con vale: guía y «Usar el vale sin socio»; sin vale conserva su texto', async () => {
  const preguntarSocio = cajaFuente.slice(cajaFuente.indexOf('function preguntarSocio('), cajaFuente.indexOf('/** El error de la clave'));
  const armar = (socio: unknown, valesCargados: unknown[]) => {
    const boton = { textContent: '' }; const texto = { textContent: '' };
    const d: any = { returnValue: 'x', showModal() {}, addEventListener() {}, querySelector: () => boton };
    const $ = (id: string) => (id === 'dlg-socio' ? d : texto);
    runInNewContext(`${preguntarSocio}; preguntarSocio()`, { $, socio, valesCargados, guiaVale, conflictoSocioVale, Promise, dolaronesGanados, valesHabilitados: null, dolares: String, pesos: String });   // #1161 (CAJA-10)
    return { boton: boton.textContent, texto: texto.textContent };
  };
  const cupon = armar({ vale: true }, [{ codigo: 'DP-1', completo: false, expira_en: '2099-01-01T00:00:00Z' }]);
  assert.equal(cupon.boton, 'Usar el vale sin socio');
  assert.match(cupon.texto, /no se pueden pasar a una cuenta.*sin ser socio/);
  const compra = armar({ vale: true }, [{ codigo: 'DP-1', completo: true, expira_en: '2099-01-01T00:00:00Z' }]);
  assert.match(compra.texto, /escanear su QR/);
  const sin = armar(null, []);
  assert.equal(sin.boton, 'No quiere ser socio: cobrar así');
  assert.doesNotMatch(sin.texto, /vale/i);
});

// Buen Fin (#772): 14/11 00:00 a 17/11 23:59:59 hora de la tienda (UTC-6).
const BUENFIN = { desde: '2026-11-14T06:00:00Z', hasta: '2026-11-18T06:00:00Z' };
const T = (iso: string) => Date.parse(iso);

test('Buen Fin: 30 % en mercancia general y 20 % en ropa dentro de la ventana', () => {
  const dentro = T('2026-11-15T18:00:00Z');
  assert.equal(precioBuenFin(25000, 'hogar', dentro, BUENFIN), 17500);
  assert.equal(precioBuenFin(25000, 'ropa', dentro, BUENFIN), 20000);
  assert.equal(precioBuenFin(25000, undefined, dentro, BUENFIN), 17500);
});

test('Buen Fin: los limites son [desde, hasta) y fuera nada cambia', () => {
  assert.equal(precioBuenFin(25000, 'hogar', T('2026-11-14T05:59:59.999Z'), BUENFIN), 25000);
  assert.equal(precioBuenFin(25000, 'hogar', T('2026-11-14T06:00:00Z'), BUENFIN), 17500);
  assert.equal(precioBuenFin(25000, 'hogar', T('2026-11-18T05:59:59.999Z'), BUENFIN), 17500);
  assert.equal(precioBuenFin(25000, 'hogar', T('2026-11-18T06:00:00Z'), BUENFIN), 25000);
  assert.equal(precioBuenFin(25000, 'hogar', T('2026-11-15T18:00:00Z'), null), 25000);
  assert.equal(precioBuenFin(25000, 'hogar', T('2026-11-15T18:00:00Z'), { desde: 'x', hasta: 'y' }), 25000);
});

test('Buen Fin: el precio baja a peso entero (nunca menos del % anunciado), el 0 sigue en 0 y no queda gratis', () => {
  const dentro = T('2026-11-15T18:00:00Z');
  assert.equal(precioBuenFin(9900, 'hogar', dentro, BUENFIN), 6900);     // 69.30 -> 69
  assert.equal(precioBuenFin(11900, 'ropa', dentro, BUENFIN), 9500);     // 95.20 -> 95
  assert.equal(precioBuenFin(12000, 'ropa', dentro, BUENFIN), 9600);
  assert.equal(precioBuenFin(0, 'hogar', dentro, BUENFIN), 0);
  assert.equal(precioBuenFin(100, 'hogar', dentro, BUENFIN), 100);       // $1 no pasa a $0
  assert.equal(precioBuenFin(5000, 'hogar', dentro, BUENFIN), 3500);
});

test('Buen Fin: letrero solo con la ventana abierta', () => {
  assert.equal(letreroBuenFin(BUENFIN, T('2026-11-16T12:00:00Z')), 'Descuento: 30 % · ropa 20 %');
  assert.equal(letreroBuenFin(BUENFIN, T('2026-11-18T12:00:00Z')), '');
  assert.equal(letreroBuenFin(null, T('2026-11-16T12:00:00Z')), '');
});
