// node --test src/impresora.test.ts
// Solo la parte de texto del ticket: el envio por WebUSB necesita hardware real
// y no se puede probar aqui (ver el issue #32 para la validacion fisica).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIN_DE_ANIO } from '../public/venta.js';
import { sinAcentos, centrarTexto, renglonMontoTexto, explicarErrorUsb, COLUMNAS } from '../public/impresora.js';

test('sinAcentos quita acentos y enye, sin romper el resto del texto', () => {
  assert.equal(sinAcentos('Almohada azúl, Peña'), 'Almohada azul, Pena');
});

test('sinAcentos cambia lo que no es ASCII por "?", en vez de mandarlo tal cual', () => {
  assert.equal(sinAcentos('日本語'), '???');
});

test('centrarTexto reparte el espacio sobrante a los lados', () => {
  const resultado = centrarTexto('EL DOLARON');
  assert.equal(resultado.length, Math.floor((COLUMNAS - 'EL DOLARON'.length) / 2) + 'EL DOLARON'.length);
  assert.ok(resultado.startsWith(' '.repeat(Math.floor((COLUMNAS - 'EL DOLARON'.length) / 2))));
});

test('centrarTexto con texto mas largo que el papel no lo recorta ni truena', () => {
  const largo = 'x'.repeat(COLUMNAS + 10);
  assert.equal(centrarTexto(largo), largo);
});

test('renglonMontoTexto llena el ancho completo del papel', () => {
  const resultado = renglonMontoTexto('TOTAL', '$150.00');
  assert.equal(resultado.length, COLUMNAS);
  assert.ok(resultado.startsWith('TOTAL'));
  assert.ok(resultado.endsWith('$150.00'));
});

test('renglonMontoTexto dejando un espacio minimo si etiqueta y monto no caben', () => {
  const etiqueta = 'x'.repeat(COLUMNAS);
  const resultado = renglonMontoTexto(etiqueta, '$1.00');
  assert.equal(resultado, `${etiqueta} $1.00`);
});

test('explicarErrorUsb siempre trae el error real; Access denied y NetworkError agregan que hacer', () => {
  const denegado = explicarErrorUsb({ name: 'SecurityError', message: 'Access denied.' });
  assert.ok(denegado.startsWith('SecurityError: Access denied.') && denegado.includes('WinUSB'));
  assert.ok(explicarErrorUsb({ name: 'NetworkError', message: 'Unable to claim interface.' }).includes('Otra pestaña'));
  assert.equal(explicarErrorUsb({ name: 'InvalidStateError', message: 'x' }), 'InvalidStateError: x');
});

// ---- Envio por WebUSB con una impresora falsa (Issue #97) ----

function impresoraFalsa() {
  const pedazos: Uint8Array[] = [];
  const dev = {
    vendorId: 0x04b8,
    opened: false,
    configuration: { configurationValue: 1 },
    configurations: [{ interfaces: [{ interfaceNumber: 0, alternates: [{ endpoints: [{ direction: 'out', endpointNumber: 1 }] }] }] }],
    fallarEn: -1,
    async open() { dev.opened = true; },
    async close() { dev.opened = false; },
    async selectConfiguration() {},
    async claimInterface() {},
    async clearHalt() {},
    async transferOut(_endpoint: number, datos: Uint8Array) {
      if (pedazos.length === dev.fallarEn) { dev.fallarEn = -1; throw new DOMException('A transfer error has occurred.', 'NetworkError'); }
      pedazos.push(datos.slice());
      return { status: 'ok', bytesWritten: datos.length };
    },
  };
  Object.defineProperty(globalThis.navigator, 'usb', { value: { getDevices: async () => [dev] }, configurable: true });
  return { dev, pedazos };
}

test('Conectar impresora ofrece la Epson y la Kinwodon POS80', async () => {
  let filtros: unknown;
  const kinwodon = { ...impresoraFalsa().dev, vendorId: 0x0416, opened: false };
  Object.defineProperty(globalThis.navigator, 'usb', {
    value: { requestDevice: async (opciones: { filters: unknown }) => { filtros = opciones.filters; return kinwodon; } },
    configurable: true,
  });
  const { conectarImpresora, impresoraLista } = await import('../public/impresora.js');
  await conectarImpresora();
  assert.deepEqual(filtros, [{ vendorId: 0x04b8 }, { vendorId: 0x0416 }]);
  assert.equal(impresoraLista(), true);
});

test('al cargar reabre la impresora de tickets, no otro USB que la sonda haya autorizado', async () => {
  const { dev } = impresoraFalsa();
  const kinwodon = { ...dev, vendorId: 0x0416, opened: false, async open() { kinwodon.opened = true; } };
  const otro = { ...dev, vendorId: 0x1234, opened: false, async open() { otro.opened = true; } };
  const { reconectarImpresora } = await import('../public/impresora.js');
  Object.defineProperty(globalThis.navigator, 'usb', { value: { getDevices: async () => [otro, kinwodon] }, configurable: true });
  assert.equal(await reconectarImpresora(), true);
  assert.equal(otro.opened, false);
  assert.equal(kinwodon.opened, true);
  Object.defineProperty(globalThis.navigator, 'usb', { value: { getDevices: async () => [otro] }, configurable: true });
  assert.equal(await reconectarImpresora(), false);
});

const ticketLargo = () => ({
  venta: { total: 99900, forma_pago: 'efectivo', efectivo: 100000, cambio: 100, creado_en: '2026-10-02T17:00:00Z' },
  lineas: Array.from({ length: 60 }, (_, i) => ({ nombre: `Pieza de prueba ${i}`, precio: 1900, cantidad: 1 })),
});

test('el ticket sale en pedazos de a lo mas PEDAZO bytes, completo y en orden', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket, PEDAZO } = await import('../public/impresora.js');
  assert.equal(await reconectarImpresora(), true);
  const { venta, lineas } = ticketLargo();
  assert.equal(await imprimirTicket(venta, lineas), true);
  assert.ok(pedazos.length > 1, 'un ticket largo va en varios pedazos');
  assert.ok(pedazos.every((p) => p.length <= PEDAZO));
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.flatMap((p) => [...p])));
  assert.match(texto, /Pieza de prueba 0\n[\s\S]*Pieza de prueba 59\n[\s\S]*Gracias por tu compra/);
});

test('tras una falla, el cajon vuelve a abrir en el siguiente cobro sin recargar', async () => {
  const { dev, pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket, abrirCajon, errorImpresora, impresoraLista, PEDAZO } = await import('../public/impresora.js');
  await reconectarImpresora();
  dev.fallarEn = 1;                                   // se corta a media transferencia
  const { venta, lineas } = ticketLargo();
  assert.equal(await imprimirTicket(venta, lineas), false);
  assert.match(errorImpresora(), new RegExp(`NetworkError.*a los ${PEDAZO} de`));
  assert.equal(impresoraLista(), false);
  assert.equal(await abrirCajon(), true);             // reabre sola, sin pedir permiso
  assert.equal(errorImpresora(), '');
  assert.deepEqual([...pedazos.at(-1)!], [0x1b, 0x70, 0x00, 25, 250]);
});

test('cajon y ticket van en fila: nunca se enciman en el puerto', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket, abrirCajon } = await import('../public/impresora.js');
  await reconectarImpresora();
  const antes = pedazos.length;
  const { venta, lineas } = ticketLargo();
  await Promise.all([abrirCajon(), imprimirTicket(venta, lineas)]);
  assert.deepEqual([...pedazos[antes]], [0x1b, 0x70, 0x00, 25, 250]);   // el cajon completo, primero
  assert.equal(pedazos[antes + 1][0], 0x1b);                             // luego arranca el ticket (ESC @)
  assert.equal(pedazos[antes + 1][1], 0x40);
});

test('el ticket arranca con EL DOLARON en texto grande y centrado, sin imagen', async () => {
  const { dev, pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket } = await import('../public/impresora.js');
  await reconectarImpresora();
  const { venta, lineas } = ticketLargo();
  assert.equal(await imprimirTicket(venta, lineas), true);
  const bytes = Uint8Array.from(pedazos.flatMap((p) => [...p]));
  assert.deepEqual([...bytes.slice(0, 8)], [0x1b, 0x40, 0x1b, 0x61, 1, 0x1b, 0x21, 0x30]);
  assert.equal(new TextDecoder().decode(bytes.slice(8, 18)), 'EL DOLARON');
  assert.ok(!bytes.some((b, i) => b === 0x1d && bytes[i + 1] === 0x76), 'ningun GS v 0 (imagen)');
  void dev;
});

test('el corte impreso trae lo esperado, lo contado, el faltante en negritas y dos firmas', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirCorte } = await import('../public/impresora.js');
  await reconectarImpresora();
  const antes = pedazos.length;
  assert.equal(await imprimirCorte({
    caja: 'Caja 2', cajero: 'caja@prueba.mx', desde: null, hasta: '2026-10-03T02:05:00Z', tickets: 12,
    fondo_inicial: 50000, efectivo_ventas: 180000, efectivo_devoluciones: 4900, retiros: 100000,
    efectivo_esperado: 125100, efectivo_contado: 120100, diferencia: -5000,
    tarjeta_sistema: 60000, tarjeta_terminal: 60000, transferencias: 14900, dolarones: 5000,
    fondo_siguiente: 50000, entregado: 70100, gastos: 0,
    notas: 'Se cayo un billete detras del cajon',
  }), true);
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.slice(antes).flatMap((p) => [...p])));
  assert.match(texto, /CORTE DE CAJA/);
  assert.match(texto, /Caja: Caja 2/);
  assert.match(texto, /primer corte de esta caja/);
  assert.match(texto, /= Esperado +\$1251\.00/);
  assert.match(texto, /Contado +\$1201\.00/);
  assert.match(texto, /\x1bE\x01FALTANTE +\$50\.00/);
  assert.match(texto, /SE ENTREGA +\$701\.00/);
  assert.match(texto, /Se cayo un billete/);
  assert.match(texto, /Entrega: _+\n +caja@prueba\.mx[\s\S]*Recibe: +_+/);
});

test('el corte impreso dice cuantas formas de pago se corrigieron solo si hubo (#831)', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirCorte } = await import('../public/impresora.js');
  await reconectarImpresora();
  const corte = {
    caja: 'Caja 1', cajero: 'caja@prueba.mx', desde: null, hasta: '2026-10-03T02:05:00Z', tickets: 3,
    fondo_inicial: 50000, efectivo_ventas: 25000, efectivo_devoluciones: 0, retiros: 0, gastos: 0,
    efectivo_esperado: 75000, efectivo_contado: 75000, diferencia: 0,
    tarjeta_sistema: 0, tarjeta_terminal: 0, transferencias: 0, dolarones: 0,
    fondo_siguiente: 50000, entregado: 25000, notas: '', conteo: '{}',
  };
  const imprimir = async (c: object) => {
    const antes = pedazos.length;
    await imprimirCorte(c);
    return new TextDecoder().decode(Uint8Array.from(pedazos.slice(antes).flatMap((p) => [...p])));
  };
  assert.match(await imprimir({ ...corte, formas_corregidas: 2 }), /Ventas cobradas: 3\nFormas de pago corregidas: 2\n/);
  assert.doesNotMatch(await imprimir({ ...corte, formas_corregidas: 0 }), /Formas de pago corregidas/);
  assert.doesNotMatch(await imprimir(corte), /Formas de pago corregidas/);
});

test('el retiro impreso trae importe, motivo y firmas', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirRetiro } = await import('../public/impresora.js');
  await reconectarImpresora();
  const antes = pedazos.length;
  await imprimirRetiro({ caja: 'Caja 1', cajero: 'caja@prueba.mx', creado_en: '2026-10-02T20:00:00Z', importe: 100000, motivo: 'Caja fuerte' });
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.slice(antes).flatMap((p) => [...p])));
  assert.match(texto, /RETIRO DE EFECTIVO[\s\S]*IMPORTE +\$1000\.00[\s\S]*Caja fuerte[\s\S]*Recibe:/);
});

test('el gasto impreso dice GASTO DE CAJA y el concepto', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirRetiro } = await import('../public/impresora.js');
  await reconectarImpresora();
  const antes = pedazos.length;
  await imprimirRetiro({ tipo: 'gasto', caja: 'Caja 1', cajero: 'caja@prueba.mx', creado_en: '2026-10-02T20:00:00Z', importe: 4500, motivo: 'Garrafon de agua' });
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.slice(antes).flatMap((p) => [...p])));
  assert.match(texto, /GASTO DE CAJA[\s\S]*IMPORTE +\$45\.00[\s\S]*Concepto:\nGarrafon de agua/);
});

test('vale usa Code128 nativo con longitud, saldo y vencimiento; no raster ni comandos inyectados', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket, imprimirVale, codigoBarrasVale } = await import('../public/impresora.js');
  await reconectarImpresora();
  const vale = { codigo:'DP-abcdefghijklmnop', restante:1000,
    disponible_desde:'2026-10-03T06:00:00Z', vence_en:'2026-11-01T18:00:00Z', creado_en:'2026-10-02T18:00:00Z' };
  const codigo = codigoBarrasVale(vale.codigo);
  const pos = [...codigo].findIndex((b,i) => b===0x1d && codigo[i+1]===0x6b);
  // Conjunto C: {C + 15 pares de los 30 dígitos que el lector escribe y la caja traduce.
  const { codigoEnDigitos, codigoDeDigitos } = await import('../public/code128.js');
  const digitos = codigoEnDigitos(vale.codigo);
  assert.deepEqual([...codigo.slice(pos,pos+4)], [0x1d,0x6b,73,17]);
  assert.deepEqual([...codigo.slice(pos+4,pos+21)], [0x7b,0x43,...digitos.match(/../g)!.map(Number)]);
  assert.equal(codigoDeDigitos(digitos), vale.codigo);
  assert.equal(codigoDeDigitos('000123'), null);   // etiqueta de pieza: sigue siendo pieza
  assert.throws(() => codigoBarrasVale('DP-abc\x1b@'), /inválido/);
  const { venta, lineas } = ticketLargo();
  await imprimirTicket({ ...venta, vale_emitido:vale }, lineas);
  await imprimirVale(vale);
  const bytes = Uint8Array.from(pedazos.flatMap((p) => [...p]));
  const texto = new TextDecoder().decode(bytes);
  assert.match(texto, /Saldo del vale +10\.00 D/);
  assert.match(texto, /Vence:.*2026/);
  assert.match(texto, /Disponible: 03\/10\/2026, (00:00|12:00 a\.m\.)/);
  assert.doesNotMatch(texto, /Usalo en tu siguiente compra/);
  assert.match(texto, /Copias comparten el saldo/);
  // El ticket no lleva código de barras; el vale sale aparte, más la reimpresión: 2.
  assert.equal(bytes.filter((b,i) => b===0x1d && bytes[i+1]===0x6b).length, 2);
  assert.equal(texto.split('DP-abcdefghijklmnop').length-1, 3);
  assert.ok(!bytes.some((b,i) => b===0x1d && bytes[i+1]===0x76), 'sin imagen raster');
});

test('vale nuevo anuncia siguiente compra en ticket y reimpresión; socio conserva mañana', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket, imprimirVale } = await import('../public/impresora.js');
  await reconectarImpresora();
  const vale = { codigo:'DP-abcdefghijklmnop', restante:1000, creado_en:'2026-10-02T18:00:00.000Z',
    disponible_desde:'2026-10-02T18:00:00Z', vence_en:'2026-11-01T18:00:00Z' };
  const { venta, lineas } = ticketLargo();
  await imprimirTicket({ ...venta, vale_emitido:vale, vale_usado:vale,
    socio:{ numero:1, ganados:2000, saldo:0 } }, lineas);
  await imprimirVale({ ...vale, disponible_desde:'2026-10-02T17:59:59Z' });
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.flatMap((p) => [...p])));
  assert.equal(texto.split('Usalo en tu siguiente compra').length - 1, 4);   // ticket x2, vale aparte, reimpresión
  assert.doesNotMatch(texto, /Disponible:/);
  assert.match(texto, /Ganaste \(usables desde manana\)/);
  assert.match(texto, /Vence: 01\/11\/2026, 12:00/);
});

test('un ticket pendiente no imprime un barcode gastable', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket } = await import('../public/impresora.js');
  await reconectarImpresora();
  const { venta, lineas } = ticketLargo();
  await imprimirTicket({ ...venta, vale_pendiente:true }, lineas);
  const bytes = Uint8Array.from(pedazos.flatMap((p) => [...p]));
  assert.match(new TextDecoder().decode(bytes), /Elegibilidad de vale sin confirmar/);
  assert.ok(!bytes.some((b,i) => b===0x1d && bytes[i+1]===0x6b));
});

test('ticket de socio en cola no anuncia Dolarones antes de la respuesta del servidor', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket } = await import('../public/impresora.js');
  await reconectarImpresora();
  const { venta, lineas } = ticketLargo();
  await imprimirTicket({ ...venta, socio:{ numero:1, ganados:0, saldo:0 }, recompensa_pendiente:true }, lineas);
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.flatMap((p) => [...p])));
  assert.match(texto, /Dolarones de compra sin confirmar/);
  assert.doesNotMatch(texto, /Ganaste/);
});

test('el corte impreso lista las piezas del conteo, de mayor a menor', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirCorte } = await import('../public/impresora.js');
  await reconectarImpresora();
  const antes = pedazos.length;
  await imprimirCorte({
    caja: 'Caja 1', cajero: 'caja@prueba.mx', desde: null, hasta: '2026-10-03T02:05:00Z', tickets: 1,
    fondo_inicial: 50000, efectivo_ventas: 25000, efectivo_devoluciones: 0, retiros: 0, gastos: 0,
    efectivo_esperado: 75000, efectivo_contado: 75000, diferencia: 0,
    tarjeta_sistema: 0, tarjeta_terminal: 0, transferencias: 0, dolarones: 0,
    fondo_siguiente: 50000, entregado: 25000, notas: '',
    conteo: JSON.stringify({ '5000': 1, '50000': 1, '10000': 2 }),
  });
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.slice(antes).flatMap((p) => [...p])));
  assert.match(texto, /CONTEO\n +1 x \$500\.00 +\$500\.00\n +2 x \$100\.00 +\$200\.00\n +1 x \$50\.00 +\$50\.00/);
});

test('el corte impreso de un corte por total (sin conteo) no trae tabla de denominaciones (#817)', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirCorte } = await import('../public/impresora.js');
  await reconectarImpresora();
  const antes = pedazos.length;
  await imprimirCorte({
    caja: 'Caja 1', cajero: 'caja@prueba.mx', desde: null, hasta: '2026-10-03T02:05:00Z', tickets: 1,
    fondo_inicial: 50000, efectivo_ventas: 25000, efectivo_devoluciones: 0, retiros: 0, gastos: 0,
    efectivo_esperado: 75000, efectivo_contado: 123450, diferencia: 48450,
    tarjeta_sistema: 0, tarjeta_terminal: 0, transferencias: 0, dolarones: 0,
    fondo_siguiente: 50000, entregado: 73450, notas: '', conteo: '{}',
  });
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.slice(antes).flatMap((p) => [...p])));
  assert.match(texto, /Contado +\$1234\.50/);
  assert.doesNotMatch(texto, /CONTEO/);
});

test('QR del vale (Issue #258): URL al portal con el código tras #; la caja lo sigue leyendo; invita solo si está completo', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirVale, codigoQrVale, URL_VALE } = await import('../public/impresora.js');
  const { codigoEnDigitos, codigoDeDigitos } = await import('../public/code128.js');
  await reconectarImpresora();
  const vale = { codigo:'DP-abcdefghijklmnop', importe:1000, restante:1000, creado_en:'2026-10-02T18:00:00.000Z',
    disponible_desde:'2026-10-02T18:00:00Z', vence_en:'2026-11-01T18:00:00Z' };
  const url = URL_VALE + codigoEnDigitos(vale.codigo);
  assert.equal(url, 'https://dolarones.eldolaron.com/v#' + codigoEnDigitos(vale.codigo));
  assert.ok(new TextDecoder().decode(codigoQrVale(vale.codigo)).includes(url));
  assert.equal(codigoDeDigitos(url), vale.codigo);   // la cámara de la caja lee el QR nuevo
  await imprimirVale(vale);
  await imprimirVale({ ...vale, restante:400 });      // usado en parte: ya no se puede pasar
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.flatMap((p) => [...p])));
  assert.equal(texto.split('registrate y recibe el doble').length - 1, 1);
  // Vale del 31 de diciembre (#1335): el papel dice desde cuándo y hasta cuándo sirve, y no promete el doble al registrarse.
  const antes = pedazos.length;
  await imprimirVale({ ...vale, creado_en:'2026-12-31T18:00:00.000Z', disponible_desde:FIN_DE_ANIO.fin, vence_en:FIN_DE_ANIO.vence });
  const finDeAnio = new TextDecoder().decode(Uint8Array.from(pedazos.slice(antes).flatMap((p) => [...p])));
  assert.match(finDeAnio, /Disponible: 0?1\/0?1\/2027/);
  assert.match(finDeAnio, /Vence: 31\/0?1\/2027/);
  assert.match(finDeAnio, /Presenta este papel en enero para usarlo\./);
  assert.match(finDeAnio, /registrate y guardalo en tu cuenta/);
  assert.doesNotMatch(finDeAnio, /el doble/);
});

test('cupón con condiciones (#1339): el papel dice en qué tienda vale y que se usa completo; sin condiciones no dice nada', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirVale } = await import('../public/impresora.js');
  await reconectarImpresora();
  const cupon = { codigo: 'DP-abcdefghijklmnop', importe: 150000, restante: 150000, creado_en: '2026-12-31T18:00:00.000Z', origen: 'manual',
    disponible_desde: '2026-12-31T18:00:00.000Z', vence_en: '2027-01-30T18:00:00.000Z' };
  const imprimir = async (extra: Record<string, unknown>) => {
    pedazos.length = 0;
    await imprimirVale({ ...cupon, ...extra });
    return new TextDecoder().decode(Uint8Array.from(pedazos.flatMap((p) => [...p])));
  };
  const con = await imprimir({ solo_tienda: 'salk', una_compra: 1 });
  assert.match(con, /Vale solo en la tienda Avenida Salk\./);
  assert.match(con, /Se usa completo en una sola compra\./);
  assert.doesNotMatch(await imprimir({ solo_tienda: null, una_compra: 0 }), /solo en la tienda|una sola compra/);
});

test('ticket con cupón y cuenta de socio juntos (#927) dice cuánto fue de cada uno, el saldo del cupón y el del socio; con uno solo, el renglón de siempre', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket } = await import('../public/impresora.js');
  await reconectarImpresora();
  const cupon = { codigo: 'DP-abcdefghijklmnop', restante: 500, creado_en: '2026-10-02T18:00:00.000Z', origen: 'manual',
    disponible_desde: '2026-10-02T18:00:00Z', vence_en: '2026-11-01T18:00:00Z' };
  const { venta, lineas } = ticketLargo();
  const imprimir = async (extra: Record<string, unknown>) => {
    pedazos.length = 0;
    await imprimirTicket({ ...venta, ...extra }, lineas);
    return new TextDecoder().decode(Uint8Array.from(pedazos.flatMap((p) => [...p])));
  };
  const junto = await imprimir({ dolarones: 3000, dolarones_papel: 1000, vales_usados: [cupon], socio: { numero: 1, ganados: 2000, saldo: 3000 } });
  assert.match(junto, /Vale impreso\s+-\$10\.00/);
  assert.match(junto, /Dolarones de cuenta\s+-\$20\.00/);
  assert.match(junto, /A pagar\s+\$969\.00/);
  assert.match(junto, /SALDO DEL VALE ANTERIOR/);
  assert.match(junto, /Socio #1[\s\S]*Saldo disponible/);
  const soloCuenta = await imprimir({ dolarones: 3000, dolarones_papel: 0, socio: { numero: 1, ganados: 0, saldo: 3000 } });
  assert.match(soloCuenta, /Dolarones\s+-\$30\.00/);
  assert.doesNotMatch(soloCuenta, /Vale impreso|Dolarones de cuenta/);
  const soloPapel = await imprimir({ dolarones: 1000, dolarones_papel: 1000, vales_usados: [cupon] });
  assert.match(soloPapel, /Dolarones\s+-\$10\.00/);
  assert.doesNotMatch(soloPapel, /Dolarones de cuenta/);
});

// ---- Pago mixto (#956) ----

const textoDe = (pedazos: Uint8Array[], desde = 0) => new TextDecoder().decode(Uint8Array.from(pedazos.slice(desde).flatMap((p) => [...p])));

test('#956 el ticket de un pago mixto trae Efectivo y Tarjeta, sin Cambio ni la palabra TARJETA suelta', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket } = await import('../public/impresora.js');
  await reconectarImpresora();
  const lineas = [{ nombre: 'Pieza de prueba', precio: 30000, cantidad: 1 }];
  const venta = { total: 30000, forma_pago: 'mixto', efectivo: 10000, cambio: 0, creado_en: '2026-11-26T17:00:00Z' };
  assert.equal(await imprimirTicket(venta, lineas), true);
  const texto = textoDe(pedazos);
  assert.match(texto, /TOTAL +\$300\.00\nEfectivo +\$100\.00\nTarjeta +\$200\.00\n-+\n/);
  assert.doesNotMatch(texto, /Cambio/);
  assert.doesNotMatch(texto, /\nTARJETA\n/);
  // Con Dolarones y anticipo el reparto es sobre lo que se pagó en dinero.
  const antes = pedazos.length;
  await imprimirTicket({ ...venta, dolarones: 5000, anticipo: 5000, pedido_folio: 17 }, lineas);
  const con = textoDe(pedazos, antes);
  assert.match(con, /A pagar +\$200\.00\nEfectivo +\$100\.00\nTarjeta +\$100\.00\n/);
  // Una reimpresión trae la parte en efectivo en `efectivo`: es la misma cuenta.
  const otra = pedazos.length;
  await imprimirTicket({ total: 30000, forma_pago: 'efectivo', efectivo: 30000, cambio: 0, creado_en: '2026-11-26T17:00:00Z' }, lineas);
  assert.match(textoDe(pedazos, otra), /Efectivo +\$300\.00\nCambio +\$0\.00\n/);
});

test('#956 el comprobante de cancelar un mixto lleva las dos salidas: efectivo del cajón y cancelar en la terminal', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirDevolucion } = await import('../public/impresora.js');
  await reconectarImpresora();
  const base = { titulo: 'CANCELACION DE TICKET', caja: 'Caja 1', cajero: 'cajero', creado_en: '2026-11-26T18:00:00Z', ticket_creado_en: '2026-11-26T17:00:00Z',
    forma_pago: 'mixto', piezas: [{ nombre: 'Pieza', cantidad: 1, importe: 30000 }], dinero: 30000, dolarones: 0, motivo: 'Se arrepintio' };
  assert.equal(await imprimirDevolucion({ ...base, en_efectivo: 10000, en_tarjeta: 20000 }), true);
  const texto = textoDe(pedazos);
  assert.match(texto, /DEVUELTO EN EFECTIVO +\$100\.00\nCANCELAR EN TERMINAL +\$200\.00\n/);
  assert.doesNotMatch(texto, /DEVUELTO EN TARJETA/);
  // Una pieza de un mixto se devuelve siempre en efectivo: el comprobante dice una sola salida.
  const antes = pedazos.length;
  await imprimirDevolucion({ ...base, titulo: 'DEVOLUCION DE PIEZAS', forma_pago: 'efectivo', dinero: 10000 });
  const pieza = textoDe(pedazos, antes);
  assert.match(pieza, /DEVUELTO EN EFECTIVO +\$100\.00/);
  assert.doesNotMatch(pieza, /CANCELAR EN TERMINAL/);
});

/* ---------- #1009: comprobante de apartado ---------- */

const pedidoApartado = {
  folio: 17, cliente: 'Ana López', telefono: '4441234567', entrega: 'tienda', estado: 'apartado', liquidado_en: null, viernes_envio: null,
  subtotal: 25000, envio: 0, anticipo: 10000, saldo: 10000, faltante: 15000, recoge_en_nombre: 'Soledad', vence_en: '2026-12-13T05:59:59.999Z',
  lineas: [{ nombre: 'Chamarra de mezclilla', cantidad: 1, precio: 15000 }, { nombre: 'Playera', cantidad: 2, precio: 5000 }],
};

test('#1009 el comprobante de apartado trae folio grande, cliente, piezas, total, pagado, falta, dónde y hasta cuándo, y nunca el teléfono', async () => {
  const { bytesApartado } = await import('../public/impresora.js');
  const bytes: Uint8Array = bytesApartado(pedidoApartado, new Date('2026-12-06T18:00:00Z'));
  const texto = new TextDecoder().decode(bytes);
  assert.match(texto, /COMPROBANTE DE APARTADO/);
  assert.ok(texto.includes('\x1b!0P-17\n'), 'folio en doble tamaño (ESC ! 0x30), igual que el nombre de la tienda');
  assert.match(texto, /Fecha: 06\/12\/2026/);
  assert.match(texto, /Cliente: Ana Lopez/);
  assert.match(texto, /Chamarra de mezclilla\n +1 x \$150\.00 +\$150\.00\n/);
  assert.match(texto, /Playera\n +2 x \$50\.00 +\$100\.00\n/);
  assert.match(texto, /TOTAL +\$250\.00\n/);
  assert.match(texto, /Pagado +\$100\.00\n/);
  assert.match(texto, /\x1bE\x01FALTA +\$150\.00\n\x1bE\x00/);
  assert.match(texto, /Recoge en: Soledad/);
  assert.match(texto, /A mas tardar el 12 de diciembre de 2026\./);
  assert.match(texto, /Presenta este folio en caja para recoger/);
  assert.ok(!texto.includes('4441234567'), 'sin teléfono');
  assert.ok(!bytes.some((b, i) => b === 0x1d && (bytes[i + 1] === 0x6b || bytes[i + 1] === 0x28)), 'sin código de barras ni QR');
  assert.deepEqual([...bytes.slice(-7)], [0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00], 'termina con corte');
  // Todo renglón cabe en el papel.
  assert.ok(texto.split('\n').every((l) => l.replace(/\x1b[^\n]/g, '').length <= COLUMNAS + 8), 'ningún renglón pasa del ancho');
});

test('#1009 el comprobante de un abono dice lo pagado y lo que falta al momento; liquidado dice «Ya esta pagado completo»; un envío trae su fecha y sus reglas', async () => {
  const { bytesApartado } = await import('../public/impresora.js');
  const de = (p: object) => new TextDecoder().decode(bytesApartado({ ...pedidoApartado, ...p }));
  const abonado = de({ saldo: 20000, faltante: 5000 });
  assert.match(abonado, /Pagado +\$200\.00\n/);
  assert.match(abonado, /FALTA +\$50\.00/);
  assert.match(abonado, /Al recogerlo pagas lo que falta: \$50\.00\./);
  const pagado = de({ saldo: 25000, faltante: 0 });
  assert.match(pagado, /Pagado +\$250\.00\n/);
  assert.match(pagado, /FALTA +\$0\.00/);
  assert.match(pagado, /Ya esta pagado completo\./);
  const envio = de({ entrega: 'envio', envio: 9900, saldo: 10000, faltante: 24900 });
  assert.match(envio, /Envio +\$99\.00\n/);
  assert.match(envio, /TOTAL +\$349\.00\n/);
  assert.match(envio, /Tu paquete vence el 12 de diciembre de 2026;/);
  assert.match(envio, /antes del jueves a las/);
  assert.doesNotMatch(envio, /Recoge en/);
  const liquidado = de({ entrega: 'envio', envio: 9900, saldo: 0, faltante: 0, estado: 'vendido', liquidado_en: '2026-12-07T15:00:00Z', viernes_envio: '2026-12-11' });
  assert.match(liquidado, /Pagado +\$349\.00\n/);
  assert.match(liquidado, /Liquidado\. Sale el viernes 11 de diciembre de\s2026\./);
});

test('#1009 imprimirApartado sale por el USB en pedazos y soltarImpresora cierra el puerto para que la caja lo vuelva a tomar', async () => {
  const { dev, pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirApartado, soltarImpresora, impresoraLista, PEDAZO } = await import('../public/impresora.js');
  assert.equal(await reconectarImpresora(), true);
  assert.equal(dev.opened, true);
  assert.equal(await imprimirApartado(pedidoApartado), true);
  assert.ok(pedazos.length > 1 && pedazos.every((p) => p.length <= PEDAZO));
  assert.match(textoDe(pedazos), /COMPROBANTE DE APARTADO[\s\S]*P-17[\s\S]*FALTA +\$150\.00/);
  await soltarImpresora();
  assert.equal(dev.opened, false);
  assert.equal(impresoraLista(), false);
  // Sin puerto abierto, el siguiente envío vuelve a abrirlo solo (permiso ya dado).
  assert.equal(await imprimirApartado(pedidoApartado), true);
  assert.equal(dev.opened, true);
  await soltarImpresora();
});

test('#1134: el ticket de una caja de mayoreo dice su folio y las reglas de Isaac (20/12/2026); uno normal no', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket } = await import('../public/impresora.js');
  assert.equal(await reconectarImpresora(), true);
  const venta = { total: 195_000, forma_pago: 'efectivo', efectivo: 200_000, cambio: 5_000, creado_en: '2026-12-20T17:00:00Z',
    mayoreo: [{ folio: 'BU-ABCDE', nombre: 'Caja chica', piezas: 30 }] };
  assert.equal(await imprimirTicket(venta, [{ nombre: 'Caja chica de mayoreo · 30 piezas', precio: 195_000, cantidad: 1 }]), true);
  const texto = new TextDecoder().decode(Uint8Array.from(pedazos.flatMap((p) => [...p]))).replace(/\s+/g, ' ');
  assert.match(texto, /Caja chica de mayoreo BU-ABCDE \(30 piezas\)/);
  assert.match(texto, /Se vende como dice su lista\. No da Dolarones y no se paga con Dolarones\. Se recoge en Soledad\. No se devuelven piezas sueltas: si no coincide con su lista, se cambia o se reembolsa la caja completa dentro de 7 dias\./);
  pedazos.length = 0;
  const { venta: normal, lineas } = ticketLargo();
  assert.equal(await imprimirTicket(normal, lineas), true);
  assert.doesNotMatch(new TextDecoder().decode(Uint8Array.from(pedazos.flatMap((p) => [...p]))), /mayoreo|Soledad/i);
});

test('#1215: el ticket de venta trae la política de cambios en negritas; el de una caja de mayoreo solo sus reglas', async () => {
  const { pedazos } = impresoraFalsa();
  const { reconectarImpresora, imprimirTicket } = await import('../public/impresora.js');
  assert.equal(await reconectarImpresora(), true);
  const { venta, lineas } = ticketLargo();
  const impreso = () => new TextDecoder().decode(Uint8Array.from(pedazos.flatMap((p) => [...p])));
  assert.equal(await imprimirTicket(venta, lineas), true);
  const politica = impreso().match(/\x1bE\x01([\s\S]*?)\x1bE\x00/)?.[1] ?? '';
  assert.ok(politica.split('\n').every((l) => l.length <= COLUMNAS), politica);
  assert.equal(politica.replace(/\s+/g, ' ').trim(), 'No contamos con cambios ni devoluciones. Ropa: sin devoluciones. '
    + 'Mercancia: nos reservamos el derecho. Tienes hasta 7 dias para presentar tu reclamacion. '
    + 'Consulta las bases y condiciones en eldolaron.com/devoluciones');
  pedazos.length = 0;
  assert.equal(await imprimirTicket({ ...venta, mayoreo: [{ folio: 'BU-ABCDE', nombre: 'Caja chica', piezas: 30 }] }, lineas), true);
  assert.doesNotMatch(impreso(), /No contamos con cambios/);
});
