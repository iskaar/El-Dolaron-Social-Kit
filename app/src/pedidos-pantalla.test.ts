import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transferenciaDe, importeDeComprobante, envioDe, anticipoMinimoDe } from '../public/venta.js';

const fuente = readFileSync('public/pedidos.html', 'utf8').replace(/\r\n/g, '\n');

test('el módulo de pedidos completo tiene sintaxis válida', () => {
  const script = fuente.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/gm, '');
  const FuncionAsincrona = Object.getPrototypeOf(async () => {}).constructor;
  assert.doesNotThrow(() => new FuncionAsincrona(script));
});

function pantalla(memoria: Map<string, string>, enviar: (ruta: string, cuerpo: any) => Promise<any>, permiteGuardar = true, lista: any[] = [{ folio: 17, cliente: 'Ana', faltante: 24900 }]) {
  const elementos = new Map<string, any>();
  const impresiones: { c: any; opciones: any }[] = [];
  const $ = (id: string) => {
    if (!elementos.has(id)) elementos.set(id, {
      value: '', hidden: false, disabled: false, textContent: '', className: '',
      addEventListener(tipo: string, fn: any) { this[tipo] = fn; },
      showModal() { this.open = true; },
      focus() { this.enfocado = true; },
      close() { this.open = false; },
      removeAttribute(nombre: string) { delete this[nombre]; },
    });
    return elementos.get(id);
  };
  $('caja-nombre').value = 'Caja 1';
  const contexto = {
    $, crypto, JSON, Number, Math, transferenciaDe, importeDeComprobante,
    localStorage: {
      getItem: (k: string) => memoria.get(k) ?? null,
      setItem: (k: string, v: string) => { if (!permiteGuardar) throw new Error('sin memoria'); memoria.set(k, v); },
      removeItem: (k: string) => memoria.delete(k),
    },
    pedidos: lista, pagosVistos: new Map(),
    buscarPieza: () => ({ id: 'pieza-1' }), pesos: (n: number) => `$${n / 100}`, fecha: (s: string) => String(s).slice(0, 10),
    decir: (id: string, texto: string) => { $(id).textContent = texto; },
    cargarLista: async () => {}, cargarCatalogo: async () => {},
    imprimirComprobante: (c: any, opciones: any) => { impresiones.push({ c, opciones }); },
    fetch: (ruta: string, opciones: any) => enviar(ruta, JSON.parse(opciones.body)),
  };
  const bloque = fuente.slice(fuente.indexOf('const CLAVE_MOVIMIENTO ='), fuente.indexOf('\npintar();\nawait cargarCatalogo();'));
  // Las ayudas de clave de rastreo (#593) viven antes del bloque: centavos, leerTransferencia, errorTransferencia, avisoExcedente.
  const ayudas = fuente.slice(fuente.indexOf('const centavos ='), fuente.indexOf("gerencia.` : '';") + "gerencia.` : '';".length);
  // Los mensajes de WhatsApp (nombreDe, totalDe, mensajeAbono, textoRecibo...) viven antes del bloque (#878).
  const mensajes = fuente.slice(fuente.indexOf('const enlaceWhatsApp ='), fuente.indexOf('/* ---------- crear'));
  const abrir = runInNewContext(`${ayudas}\n${mensajes}\n${bloque}\nabrirMovimiento`, contexto);
  return { $, abrir, lista, impresiones, guardar: () => $('form-mover').submit({ preventDefault() {} }) };
}

test('abono con respuesta perdida conserva ID, importe y caja, incluso al recargar la página', async () => {
  const memoria = new Map<string, string>();
  const enviados: any[] = [];
  const primera = pantalla(memoria, async (_ruta, cuerpo) => { enviados.push(cuerpo); throw new Error('respuesta perdida'); });
  primera.abrir(17, 'abono');
  primera.$('mover-importe').value = '123.45';
  primera.$('mover-forma').value = 'tarjeta';
  await primera.guardar();
  assert.equal(memoria.size, 1);
  assert.match(primera.$('mover-aviso').textContent, /No recibas otra vez el dinero/);
  const segunda = pantalla(memoria, async (ruta, cuerpo) => {
    assert.equal(ruta, '/api/pedidos/17/abonos');
    enviados.push(cuerpo);
    return { ok: true, status: 200, json: async () => ({ faltante: 12555 }) };
  });
  segunda.abrir(99, 'pieza'); // un movimiento pendiente manda sobre un nuevo formulario
  // El reintento sigue igual (#878): conserva su importe, no deja tocarlo y el botón no cambia de nombre.
  assert.equal(segunda.$('mover-guardar').textContent, 'Reintentar el mismo movimiento');
  assert.equal(segunda.$('mover-importe').value, '123.45');
  assert.equal(segunda.$('mover-importe').disabled, true);
  assert.equal(segunda.$('mover-todo').disabled, true);
  segunda.$('mover-importe').value = '999';
  segunda.$('caja-nombre').value = 'Caja 2';
  await segunda.guardar();
  assert.deepEqual(enviados[1], enviados[0]);
  assert.equal(enviados[0].importe, 12345);
  assert.equal(enviados[0].caja, 'Caja 1');
  assert.equal(memoria.size, 0);
});

test('sin memoria durable no se envía un abono; un fallo 500 conserva el intento', async () => {
  const memoria = new Map<string, string>();
  let enviados = 0;
  const sinMemoria = pantalla(memoria, async () => { enviados++; }, false);
  sinMemoria.abrir(17, 'abono');
  sinMemoria.$('mover-forma').value = 'efectivo';
  sinMemoria.$('mover-importe').value = '100';   // #878: el importe ya no abre prellenado
  await sinMemoria.guardar();
  assert.equal(enviados, 0);
  assert.equal(memoria.size, 0);
  assert.match(sinMemoria.$('mover-aviso').textContent, /Habilita la memoria/);
  const p = pantalla(memoria, async () => ({ ok: false, status: 500, json: async () => ({ error: 'fallo' }) }));
  p.abrir(17, 'abono');
  p.$('mover-forma').value = 'efectivo';
  p.$('mover-importe').value = '100';   // #878: el importe ya no abre prellenado
  await p.guardar();
  assert.equal(memoria.size, 1);
  assert.equal(p.$('recuperar-movimiento').hidden, false);
  assert.equal(p.$('mover-guardar').disabled, false);
});

test('Por enviar separa los viernes confirmados de los paquetes pendientes y muestra lo que falta', () => {
  const html = new Map<string, any>();
  const $ = (id: string) => {
    if (!html.has(id)) html.set(id, {});
    return html.get(id);
  };
  const base = { cliente: 'Ana', telefono: '4441234567', vendedora: 'caja@prueba.mx', entrega: 'envio', guia: '',
    anticipo: 10000, subtotal: 25000, envio: 9900, saldo: 10000, vence_en: '2030-01-01', lineas: [] };
  const pedidos = [
    { ...base, folio: 1, estado: 'apartado', liquidado_en: null, viernes_envio: null, faltante: 24900 },
    { ...base, folio: 2, estado: 'vendido', liquidado_en: '2026-10-22T19:00:00-06:00', viernes_envio: '2026-10-23', faltante: 0, saldo: 0 },
    { ...base, folio: 3, estado: 'vendido', liquidado_en: '2026-10-22T20:00:00-06:00', viernes_envio: '2026-10-30', faltante: 0, saldo: 0 },
  ];
  const bloque = fuente.slice(fuente.indexOf('const vendedoraDe ='), fuente.indexOf("$('actualizar').addEventListener"));
  const pintar = runInNewContext(`${bloque}\npintarLista`, {
    $, pedidos, Date, guardadas: new Map(), escapar: String, pesos: (n: number) => `$${n / 100}`, dia: () => '2026-10-22',
    fecha: (s: string) => s.slice(0, 10), piezasDe: () => 'Prenda', totalDe: () => 34900,
    enlaceWhatsApp: () => '#', mensajeConfirmar: () => '', mensajeGuia: () => '', mensajeSaldo: () => '',
  });
  pintar();
  const envios = $('lista-envios').innerHTML;
  assert.match(envios, /Por liquidar · viernes pendiente/);
  assert.match(envios, /Viernes 2026-10-23/);
  assert.match(envios, /Viernes 2026-10-30/);
  assert.match(envios, /Falta \$249/);
  assert.match(envios, /data-mover="1"/);
  assert.doesNotMatch(envios, /data-guia="1"/);
  assert.match(envios, /data-guia="2"/);
  assert.match(envios, /Liquidado: no vence/);
});

test('un apartado de revendedora (anticipo 0) dice «Sin anticipo · vence … · nombre» y trae su botón de abono; el normal con anticipo también, sin Sin anticipo (#575, #838)', () => {
  const html = new Map<string, any>();
  const $ = (id: string) => { if (!html.has(id)) html.set(id, {}); return html.get(id); };
  const base = { cliente: 'Ana', telefono: '4441234567', entrega: 'tienda', estado: 'apartado', guia: '', liquidado_en: null, envio: 0,
    subtotal: 20000, vence_en: '2030-01-01T12:00:00.000Z', lineas: [] };
  const pedidos = [
    { ...base, folio: 1, vendedora: 'ana@revende.mx', vendedora_nombre: 'Ana <R>', anticipo: 0, saldo: 0, faltante: 20000 },
    { ...base, folio: 2, vendedora: 'caja@prueba.mx', vendedora_nombre: 'Marta', anticipo: 3000, saldo: 3000, faltante: 17000 },
    { ...base, folio: 3, entrega: 'envio', vendedora: 'bety@revende.mx', vendedora_nombre: 'Bety', anticipo: 0, saldo: 0, faltante: 29900, viernes_envio: null },
  ];
  const bloque = fuente.slice(fuente.indexOf('const vendedoraDe ='), fuente.indexOf("$('actualizar').addEventListener"));
  const pintar = runInNewContext(`${bloque}
pintarLista`, {
    $, pedidos, Date, guardadas: new Map(), escapar: (t: string) => String(t).replace(/</g, '&lt;'), pesos: (n: number) => `$${n / 100}`, dia: () => '2026-10-22',
    fecha: (s: string) => s.slice(0, 10), piezasDe: () => 'Prenda', totalDe: () => 20000,
    enlaceWhatsApp: () => '#', mensajeConfirmar: () => '', mensajeRecordar: () => '', mensajeGuia: () => '', mensajeSaldo: () => '', BANCOS: [],
  });
  pintar();
  const apartados = $('lista-apartados').innerHTML as string;
  const [reventa, normal] = apartados.split('<div class="pedido">').slice(1);
  assert.match(reventa, /Sin anticipo · Vence (?:hoy,|el) 2030-01-01 · Ana &lt;R>/);
  assert.match(reventa, /data-mover="1" data-tipo="abono"/);
  assert.match(reventa, /Pagado \$0 de \$200 · Falta \$200/);
  assert.match(reventa, /data-cancelar="1"/);
  assert.doesNotMatch(normal, /Sin anticipo/);
  // #838: el apartado normal también recibe abonos, dice cuántos días quedan y que el abono no los alarga.
  assert.match(normal, /data-mover="2" data-tipo="abono"/);
  assert.match(normal, /Vence (?:hoy,|el) 2030-01-01 \((?:quedan \d+ días; )?los abonos no lo alargan\)/);
  assert.match(normal, /data-cancelar="2"/);
  assert.match($('lista-envios').innerHTML, /Sin anticipo · Vence el 2030-01-01 · Bety; cada pieza/);
});

test('abono por transferencia: sin clave o con monto menor el error queda junto al campo y no se envía ni se guarda nada', async () => {
  const memoria = new Map<string, string>();
  const enviados: any[] = [];
  const p = pantalla(memoria, async (_ruta, cuerpo) => { enviados.push(cuerpo); return { ok: true, status: 200, json: async () => ({ faltante: 0, excedente_transferencia: 1000 }) }; });
  p.abrir(17, 'abono');
  p.$('mover-forma').value = 'transferencia';
  await p.guardar();
  assert.match(p.$('mover-clave-error').textContent, /Escribe la clave de rastreo/);
  p.$('mover-clave').value = ' ejemplo 123456 ';
  await p.guardar();
  assert.match(p.$('mover-clave-error').textContent, /Escribe el monto que dice el comprobante/);
  assert.equal(p.$('mover-monto').enfocado, true);
  assert.equal(enviados.length, 0);
  assert.equal(memoria.size, 0);
  p.$('mover-monto').value = '60';
  await p.guardar();
  // El CEP de Banxico pide el banco emisor (#603): sin elegirlo no se envía y el error queda junto a su campo.
  assert.match(p.$('mover-clave-error').textContent, /Elige el banco/);
  assert.equal(p.$('mover-banco').enfocado, true);
  assert.equal(enviados.length, 0);
  p.$('mover-banco').value = '40012';
  await p.guardar();
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].banco_emisor, '40012');
  assert.equal(enviados[0].clave_rastreo, 'EJEMPLO123456');
  assert.equal(enviados[0].monto_transferido, 6000);
  assert.equal(enviados[0].importe, 6000);   // #875: el abono es lo que dice el comprobante, no se captura aparte
  assert.match(p.$('aviso-lista').textContent, /Movimiento de P-17 registrado.*Sobraron \$10/);
});

test('abono por transferencia (#875): un solo importe, el del comprobante topado a lo que falta, y un renglón que dice qué se registra', async () => {
  const enviados: any[] = [];
  const p = pantalla(new Map(), async (_ruta, cuerpo) => { enviados.push(cuerpo); return { ok: true, status: 200, json: async () => ({ faltante: 0 }) }; });
  p.abrir(17, 'abono');   // falta $249
  p.$('mover-forma').value = 'transferencia';   // la forma por omisión de la pantalla real
  p.$('mover-forma').change();
  assert.equal(p.$('mover-importe-bloque').hidden, true);                 // transferencia es la forma por omisión: no se escribe el abono
  assert.equal(p.$('mover-transf').hidden, false);
  p.$('mover-forma').value = 'efectivo';
  p.$('mover-forma').change();
  assert.equal(p.$('mover-importe-bloque').hidden, false);               // efectivo y tarjeta: un solo campo, como siempre
  assert.equal(p.$('mover-transf').hidden, true);
  assert.equal(p.$('mover-cobro').textContent, '');
  p.$('mover-forma').value = 'transferencia';
  p.$('mover-forma').change();
  assert.match(p.$('mover-cobro').textContent, /Sube la foto del comprobante/);
  p.$('mover-monto').value = '100';
  p.$('mover-monto').input();
  assert.equal(p.$('mover-cobro').textContent, 'Se registra un abono de $100. Faltan $149.');
  p.$('mover-monto').value = '300';
  p.$('mover-monto').input();
  assert.match(p.$('mover-cobro').textContent, /^Se registra un abono de \$249\. No falta nada\. Sobraron \$51 en la transferencia/);
  p.$('mover-clave').value = 'EJEMPLO123456';
  p.$('mover-banco').value = '40012';
  await p.guardar();
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].importe, 24900);
  assert.equal(enviados[0].monto_transferido, 30000);
  assert.deepEqual(Object.keys(enviados[0]).sort(), ['banco_emisor', 'caja', 'clave_rastreo', 'forma_pago', 'id', 'importe', 'monto_transferido']);
});

test('abono: si el servidor rechaza la clave, el cuadro sigue abierto con el error junto al campo y el intento siguiente usa ID nuevo', async () => {
  const memoria = new Map<string, string>();
  const enviados: any[] = [];
  const p = pantalla(memoria, async (_ruta, cuerpo) => {
    enviados.push(cuerpo);
    return enviados.length === 1
      ? { ok: false, status: 409, json: async () => ({ error: 'Esa clave de rastreo ya se usó en el pedido P-3.', campo: 'clave' }) }
      : { ok: true, status: 200, json: async () => ({ faltante: 0 }) };
  });
  p.abrir(17, 'abono');
  p.$('mover-importe').value = '50';
  p.$('mover-forma').value = 'transferencia';
  p.$('mover-clave').value = 'EJEMPLO123456';
  p.$('mover-monto').value = '50';
  p.$('mover-banco').value = 'otro';
  await p.guardar();
  assert.match(p.$('mover-clave-error').textContent, /ya se usó en el pedido P-3/);
  assert.equal(memoria.size, 0);                      // nada se registró: no queda intento pendiente
  assert.equal(p.$('mover-guardar').disabled, false);
  assert.equal(p.$('mover-clave').disabled, false);
  p.$('mover-clave').value = 'EJEMPLO654321';
  await p.guardar();
  assert.equal(enviados.length, 2);
  assert.notEqual(enviados[1].id, enviados[0].id);
  assert.equal(enviados[1].clave_rastreo, 'EJEMPLO654321');
});

test('un apartado del portal (#668) se muestra como «Portal» y, sin anticipo, trae su botón de abono', () => {
  const html = new Map<string, any>();
  const $ = (id: string) => { if (!html.has(id)) html.set(id, {}); return html.get(id); };
  const base = { cliente: 'Lucía', telefono: '4441112222', entrega: 'tienda', estado: 'apartado', guia: '', liquidado_en: null, envio: 0,
    subtotal: 20000, vence_en: '2030-01-01T12:00:00.000Z', lineas: [], vendedora: 'portal', vendedora_nombre: null, anticipo: 0, saldo: 0, faltante: 20000, folio: 4 };
  const bloque = fuente.slice(fuente.indexOf('const vendedoraDe ='), fuente.indexOf("$('actualizar').addEventListener"));
  const pintar = runInNewContext(`${bloque}
pintarLista`, {
    $, pedidos: [base], Date, guardadas: new Map(), escapar: (t: string) => String(t).replace(/</g, '&lt;'), pesos: (n: number) => `$${n / 100}`, dia: () => '2026-10-22',
    fecha: (s: string) => s.slice(0, 10), piezasDe: () => 'Prenda', totalDe: () => 20000,
    enlaceWhatsApp: () => '#', mensajeConfirmar: () => '', mensajeRecordar: () => '', mensajeGuia: () => '', mensajeSaldo: () => '', BANCOS: [],
  });
  pintar();
  const apartados = $('lista-apartados').innerHTML as string;
  assert.match(apartados, /Sin anticipo · Vence (?:hoy,|el) 2030-01-01 · Portal/);
  assert.match(apartados, /Tienda · Portal/);
  assert.match(apartados, /data-mover="4" data-tipo="abono"/);
  assert.doesNotMatch(apartados, /portal</);
});

/* ---------- #838: días que quedan, en días de calendario de la tienda ---------- */

function apartadosEn(ahoraIso: string, pedidos: any[]) {
  const html = new Map<string, any>();
  const $ = (id: string) => { if (!html.has(id)) html.set(id, {}); return html.get(id); };
  const fijo = Date.parse(ahoraIso);
  class FechaFija extends Date { static now() { return fijo; } }
  const base = { cliente: 'Ana', telefono: '4441234567', entrega: 'tienda', estado: 'apartado', guia: '', liquidado_en: null, envio: 0,
    subtotal: 25000, lineas: [], vendedora: 'caja@prueba.mx', vendedora_nombre: 'Marta', anticipo: 10000, saldo: 10000, faltante: 15000 };
  const bloque = fuente.slice(fuente.indexOf('const vendedoraDe ='), fuente.indexOf("$('actualizar').addEventListener"));
  const pintar = runInNewContext(`${bloque}\npintarLista`, {
    $, pedidos: pedidos.map((p, i) => ({ ...base, folio: i + 1, ...p })), Date: FechaFija, guardadas: new Map(), escapar: String, pesos: (n: number) => `$${n / 100}`,
    dia: (t: number) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }),
    fecha: (s: string) => s.slice(0, 10), piezasDe: () => 'Prenda', totalDe: () => 25000,
    enlaceWhatsApp: () => '#', mensajeConfirmar: () => '', mensajeRecordar: () => '', mensajeGuia: () => '', mensajeSaldo: () => '', BANCOS: [],
  });
  pintar();
  return ($('lista-apartados').innerHTML as string).split('<div class="pedido">').slice(1);
}

test('días que quedan: de calendario en hora de tienda, no ventanas de 24 horas; el día del plazo dice «Vence hoy» sin «queda 1 día»', () => {
  const [manana, finDeDia, hoy, cinco, mananaTarde] = apartadosEn('2026-11-22T08:00:00-06:00', [
    { vence_en: '2026-11-23T10:00:00-06:00' },          // mañana: 1 día
    { vence_en: '2026-11-22T23:30:00-06:00' },          // hoy mismo, tarde
    { vence_en: '2026-11-22T20:00:00-06:00' },
    { vence_en: '2026-11-27T10:00:00-06:00' },          // 5 días
    { vence_en: '2026-11-23T23:00:00-06:00' },          // 39 h después, pero sigue siendo mañana: 1 día
  ]);
  assert.match(manana, /\(queda 1 día; los abonos no lo alargan\)/);
  assert.match(mananaTarde, /\(queda 1 día; los abonos no lo alargan\)/);
  assert.match(cinco, /\(quedan 5 días; los abonos no lo alargan\)/);
  for (const c of [finDeDia, hoy]) {
    assert.match(c, /Vence hoy, /);
    assert.doesNotMatch(c, /queda/);
    assert.match(c, /\(los abonos no lo alargan\)/);
  }
});

test('«Recibir abono» se oculta en un apartado normal vencido o sin faltante; el de revendedora sigue con su botón', () => {
  const [vigente, vencido, pagado, reventa] = apartadosEn('2026-11-22T08:00:00-06:00', [
    { vence_en: '2026-11-25T10:00:00-06:00' },
    { vence_en: '2026-11-22T07:00:00-06:00' },
    { vence_en: '2026-11-25T10:00:00-06:00', saldo: 25000, faltante: 0 },
    { vence_en: '2026-11-22T20:00:00-06:00', anticipo: 0, saldo: 0, faltante: 25000, vendedora: 'ana@revende.mx', vendedora_nombre: 'Ana' },
  ]);
  assert.match(vigente, /data-tipo="abono"/);
  assert.doesNotMatch(vencido, /data-tipo="abono"/);
  assert.match(vencido, /Venció el/);
  assert.doesNotMatch(vencido, /los abonos no lo alargan/);
  assert.doesNotMatch(pagado, /data-tipo="abono"/);
  assert.match(reventa, /data-tipo="abono"/);
});

test('revendedora o portal sin pago no dice «los abonos no lo alargan»; con un pago sí y con sus días', () => {
  const [sinPago, conPago] = apartadosEn('2026-11-22T08:00:00-06:00', [
    { vence_en: '2026-11-23T10:00:00-06:00', anticipo: 0, saldo: 0, faltante: 25000, vendedora: 'portal' },
    { vence_en: '2026-11-28T10:00:00-06:00', anticipo: 0, saldo: 5000, faltante: 20000, vendedora: 'portal' },
  ]);
  assert.doesNotMatch(sinPago, /los abonos no lo alargan/);
  assert.match(sinPago, /Sin anticipo · Vence el/);
  assert.match(conPago, /\(quedan 6 días; los abonos no lo alargan\)/);
  assert.match(conPago, /data-tipo="abono"/);
});

test('nuevo apartado por transferencia (#875): el anticipo sale del comprobante; tienda hasta el total, envío abre con el mínimo, efectivo escribe el suyo', () => {
  const campos = new Map<string, any>();
  const $ = (id: string) => { if (!campos.has(id)) campos.set(id, { value: '' }); return campos.get(id); };
  let tipoEntrega = 'tienda';
  let respuestaAqui: string | undefined = 'no';
  const bloque = fuente.slice(fuente.indexOf('function calcular() {'), fuente.indexOf('function pintar() {'))
    + fuente.slice(fuente.indexOf('/** Renglón de solo lectura con lo que se va a registrar con transferencia'), fuente.indexOf('function validar() {'));
  const desde = fuente.indexOf('const centavos =');
  const ayudas = fuente.slice(desde, fuente.indexOf('\n', desde));
  const avisoSrc = fuente.slice(fuente.indexOf('const avisoExcedente ='), fuente.indexOf("gerencia.` : '';") + "gerencia.` : '';".length);
  const piezas = [{ precio: 25000, cantidad: 1 }];
  const { calcular, textoCobro } = runInNewContext(`${ayudas}\n${avisoSrc}\n${bloque}\n({ calcular, textoCobro })`, {
    $, piezas, Number, Math, envioDe, anticipoMinimoDe, importeDeComprobante, pesos: (n: number) => `$${n / 100}`,
    entrega: () => tipoEntrega, telefonoLimpio: () => '4441234567', aqui: () => respuestaAqui,
  });
  $('cliente').value = 'Ana'; $('caja-nombre').value = 'Caja 1'; $('forma').value = 'transferencia';
  $('monto-transf').value = '150';
  assert.equal(calcular().anticipo, 15000);
  assert.equal(calcular().motivo, '');
  // #1009: sin contestar «¿El cliente está aquí en la tienda?» no se aparta, y dice por qué; con cualquier respuesta sí.
  respuestaAqui = undefined;
  assert.equal(calcular().motivo, 'Elige si el cliente está aquí en la tienda.');
  respuestaAqui = 'si';
  assert.equal(calcular().motivo, '');
  respuestaAqui = 'no';
  assert.equal(textoCobro(calcular()), 'Se registra anticipo de $150. Faltan $100.');
  $('monto-transf').value = '400';
  assert.equal(calcular().anticipo, 25000);                                  // topado al total del apartado
  assert.match(textoCobro(calcular()), /^Se registra anticipo de \$250\. No falta nada\. Sobraron \$150 en la transferencia/);
  $('monto-transf').value = '50';
  assert.equal(calcular().anticipo, 10000);                                  // menos del mínimo: queda el mínimo y transferenciaDe lo rechaza al apartar
  assert.match(textoCobro(calcular()), /El comprobante dice \$50 y el anticipo mínimo es \$100/);
  $('monto-transf').value = '';
  assert.match(textoCobro(calcular()), /Sube la foto del comprobante/);
  tipoEntrega = 'envio';
  $('monto-transf').value = '300';
  assert.equal(calcular().anticipo, 10000);                                  // envío: el paquete abre con el mínimo
  assert.match(textoCobro(calcular()), /^Se registra anticipo de \$100\. Faltan \$249\. Sobraron \$200/);
  tipoEntrega = 'tienda';
  $('forma').value = 'efectivo';
  $('anticipo').value = '120';
  assert.equal(calcular().anticipo, 12000);                                  // efectivo: un solo campo, como siempre
  assert.equal(textoCobro(calcular()), '');
});

/* ---------- #878: abonos más sencillos ---------- */

test('abono en efectivo (#878): el importe abre vacío, «Todo lo que falta» lo llena y el botón de guardar dice cuánto se registra', async () => {
  const enviados: any[] = [];
  const p = pantalla(new Map(), async (_ruta, cuerpo) => { enviados.push(cuerpo); return { ok: true, status: 200, json: async () => ({ faltante: 0 }) }; });
  p.$('mover-importe').value = '999';   // un valor de la vez anterior no se arrastra
  p.abrir(17, 'abono');   // falta $249
  p.$('mover-forma').value = 'efectivo';
  p.$('mover-forma').change();
  assert.equal(p.$('mover-importe').value, '');
  assert.equal(p.$('mover-todo').textContent, 'Todo lo que falta: $249');
  assert.equal(p.$('mover-guardar').textContent, 'Guardar');
  // Un «Guardar» rápido con el campo vacío no registra nada.
  await p.guardar();
  assert.equal(enviados.length, 0);
  assert.match(p.$('mover-aviso').textContent, /Escribe el abono/);
  p.$('mover-importe').value = '200';
  p.$('mover-importe').input();
  assert.equal(p.$('mover-guardar').textContent, 'Guardar abono de $200');
  p.$('mover-importe').value = '';
  p.$('mover-importe').input();
  assert.equal(p.$('mover-guardar').textContent, 'Guardar');
  p.$('mover-todo').click();
  assert.equal(p.$('mover-importe').value, '249');
  assert.equal(p.$('mover-guardar').textContent, 'Guardar abono de $249');
  // Con transferencia el importe sale del comprobante, y el botón lo dice igual.
  p.$('mover-forma').value = 'transferencia';
  p.$('mover-forma').change();
  assert.equal(p.$('mover-guardar').textContent, 'Guardar');
  p.$('mover-monto').value = '100';
  p.$('mover-monto').input();
  assert.equal(p.$('mover-guardar').textContent, 'Guardar abono de $100');
  p.$('mover-monto').value = '300';
  p.$('mover-monto').input();
  assert.equal(p.$('mover-guardar').textContent, 'Guardar abono de $249');   // topado a lo que falta
  p.$('mover-forma').value = 'efectivo';
  p.$('mover-forma').change();
  await p.guardar();
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].importe, 24900);
  // Una pieza sigue diciendo «Guardar».
  p.abrir(17, 'pieza');
  assert.equal(p.$('mover-guardar').textContent, 'Guardar');
});

test('tras guardar un abono sale el recibo con lo pagado, lo que falta y su enlace de WhatsApp; abrir otro movimiento lo oculta (#878)', async () => {
  const pedido = { folio: 17, cliente: 'Ana López', telefono: '4441234567', entrega: 'tienda', estado: 'apartado', subtotal: 25000, envio: 0, anticipo: 10000, saldo: 10000,
    faltante: 15000, vence_en: '2026-11-25T10:00:00.000Z', liquidado_en: null, viernes_envio: null, lineas: [] };
  const p = pantalla(new Map(), async () => {
    Object.assign(p.lista[0], { saldo: 15000, faltante: 10000 });   // la lista ya refrescada
    return { ok: true, status: 200, json: async () => ({ faltante: 10000 }) };
  }, true, [pedido]);
  p.abrir(17, 'abono');
  p.$('mover-forma').value = 'efectivo';
  p.$('mover-importe').value = '50';
  await p.guardar();
  assert.equal(p.$('recibo').hidden, false);
  assert.equal(p.$('recibo-texto').textContent, 'Abono de $50 registrado en P-17 · Ana López lleva $150 de $250 · faltan $100');
  assert.equal(p.$('recibo-wa').hidden, false);
  const href = p.$('recibo-wa').href as string;
  assert.ok(href.startsWith('https://wa.me/524441234567?text='));
  assert.match(decodeURIComponent(href), /Hola Ana, recibimos tu abono de \$50 para tu apartado P-17 en El Dolarón\. Llevas pagado \$150 de \$250; te faltan \$100/);
  assert.match(p.$('recibo-cajon').textContent, /cajón/);
  p.abrir(17, 'abono');
  assert.equal(p.$('recibo').hidden, true);
});

test('el recibo sin el pedido en la lista es solo texto, sin enlace; por transferencia no habla del cajón (#878)', async () => {
  const p = pantalla(new Map(), async () => ({ ok: true, status: 200, json: async () => ({}) }));
  p.abrir(17, 'abono');
  p.$('mover-forma').value = 'efectivo';
  p.$('mover-importe').value = '50';
  p.lista.length = 0;   // el pedido ya no está en la lista (se liquidó y salió, venció...)
  p.$('recibo-wa').href = 'https://wa.me/524440000000?text=de%20otro%20cliente';   // el recibo anterior
  await p.guardar();
  assert.equal(p.$('recibo-texto').textContent, 'Abono de $50 registrado en P-17.');
  assert.equal(p.$('recibo-wa').hidden, true);
  assert.equal(p.$('recibo-wa').href, undefined);   // sin enlace: no se le manda el recibo anterior a otro cliente
  const q = pantalla(new Map(), async () => ({ ok: true, status: 200, json: async () => ({}) }));
  q.abrir(17, 'abono');
  q.$('mover-forma').value = 'transferencia';
  q.$('mover-clave').value = 'EJEMPLO123456';
  q.$('mover-banco').value = '40012';
  q.$('mover-monto').value = '50';
  await q.guardar();
  assert.equal(q.$('recibo-cajon').textContent, '');
});

function mensajes() {
  const bloque = fuente.slice(fuente.indexOf('const enlaceWhatsApp ='), fuente.indexOf('/* ---------- crear'));
  return runInNewContext(`${bloque}\n({ mensajeAbono, textoRecibo, mensajeRecordar, mensajeConfirmar, pagadoDe })`, {
    pesos: (n: number) => `$${n / 100}`, fecha: (s: string) => s.slice(0, 10), encodeURIComponent,
  });
}
const base = { folio: 17, cliente: 'Ana López', telefono: '4441234567', recoge_en: 'soledad', lineas: [{ nombre: 'Lámpara', cantidad: 1 }], anticipo: 10000, estado: 'apartado', liquidado_en: null, viernes_envio: null, envio: 0,
  subtotal: 25000, saldo: 15000, faltante: 10000, vence_en: '2026-11-25T10:00:00.000Z' };

test('mensajeAbono (#878): recoger con faltante, recoger pagado, envío abierto y envío liquidado', () => {
  const { mensajeAbono, textoRecibo } = mensajes();
  assert.equal(mensajeAbono({ ...base, entrega: 'tienda' }, 5000),
    'Hola Ana, recibimos tu abono de $50 para tu apartado P-17 en El Dolarón. Llevas pagado $150 de $250; te faltan $100, que pagas al recogerlo. Recógelo a más tardar el 2026-11-25.');
  assert.equal(mensajeAbono({ ...base, entrega: 'tienda', saldo: 25000, faltante: 0 }, 10000),
    'Hola Ana, recibimos tu abono de $100 para tu apartado P-17 en El Dolarón. Ya está pagado completo. Recógelo a más tardar el 2026-11-25.');
  const envio = { ...base, entrega: 'envio', envio: 9900, saldo: 15000, faltante: 19900 };
  assert.equal(mensajeAbono(envio, 5000),
    'Hola Ana, recibimos tu abono de $50 para tu apartado P-17 en El Dolarón. Llevas pagado $150 de $349 (envío incluido); te faltan $199. Tu paquete vence el 2026-11-25; cada pieza o abono renueva 7 días.');
  const liquidado = { ...envio, estado: 'vendido', saldo: 0, faltante: 0, liquidado_en: '2026-11-20T12:00:00.000Z', viernes_envio: '2026-11-27' };
  assert.equal(mensajeAbono(liquidado, 19900),
    'Hola Ana, recibimos tu abono de $199 para tu apartado P-17 en El Dolarón. Con esto tu paquete quedó liquidado. Sale el viernes 2026-11-27.');
  // El renglón del aviso: lo pagado sale del pedido refrescado, y un envío liquidado sigue en la lista como vendido.
  assert.equal(textoRecibo(17, { ...base, entrega: 'tienda' }, 5000), 'Abono de $50 registrado en P-17 · Ana López lleva $150 de $250 · faltan $100');
  assert.equal(textoRecibo(17, { ...base, entrega: 'tienda', saldo: 25000, faltante: 0 }, 5000), 'Abono de $50 registrado en P-17 · Ana López lleva $250 de $250 · pagado completo');
  assert.equal(textoRecibo(17, liquidado, 19900), 'Abono de $199 registrado en P-17 · Ana López lleva $349 de $349 · liquidado: sale el viernes 2026-11-27');
});

test('«recordar» dice lo pagado y lo que falta; «confirmar» dice lo pagado real, no solo el anticipo (#878)', () => {
  const { mensajeRecordar, mensajeConfirmar, pagadoDe } = mensajes();
  const tienda = { ...base, entrega: 'tienda' };
  assert.match(mensajeRecordar(tienda), /vence el 2026-11-25\. Llevas pagado \$150; te faltan \$100\. ¡Te esperamos!$/);
  assert.match(mensajeRecordar({ ...tienda, saldo: 25000, faltante: 0 }), /Ya está pagado\. ¡Te esperamos!$/);
  assert.doesNotMatch(mensajeRecordar({ ...tienda, saldo: 0, anticipo: 0, faltante: 25000 }), /pagado/);
  // Recién apartado: lo pagado es el anticipo. Con abonos, es el saldo; liquidado o vendido, el total.
  assert.match(mensajeConfirmar({ ...tienda, saldo: 10000 }), /Anticipo recibido: \$100\. Total: \$250\./);
  assert.match(mensajeConfirmar(tienda), /Pagado hasta ahora: \$150\. Total: \$250\./);
  const liquidado = { ...tienda, entrega: 'envio', envio: 9900, estado: 'vendido', saldo: 0, faltante: 0, liquidado_en: '2026-11-20T12:00:00.000Z', viernes_envio: '2026-11-27' };
  assert.equal(pagadoDe(liquidado), 34900);
  assert.match(mensajeConfirmar(liquidado), /Pagado hasta ahora: \$349\. Total: \$349\. Liquidado\. Sale el viernes/);
});

const tarjeta = { cliente: 'Ana', telefono: '4441234567', entrega: 'tienda', estado: 'apartado', guia: '', liquidado_en: null, envio: 0, subtotal: 25000, lineas: [],
  vendedora: 'caja@prueba.mx', vendedora_nombre: 'Marta', anticipo: 10000, saldo: 10000, faltante: 15000, vence_en: '2030-01-01T12:00:00.000Z', revision: 3 };

function listas(pedidos: any[], busca: string) {
  const html = new Map<string, any>();
  const $ = (id: string) => { if (!html.has(id)) html.set(id, {}); return html.get(id); };
  $('buscar-pedido').value = busca;
  const bloque = fuente.slice(fuente.indexOf('const vendedoraDe ='), fuente.indexOf("$('actualizar').addEventListener"));
  const { pintarLista, pagosVistos } = runInNewContext(`${bloque}\n({ pintarLista, pagosVistos })`, {
    $, pedidos, Date, guardadas: new Map(), escapar: String, pesos: (n: number) => `$${n / 100}`, dia: () => '2026-10-22',
    fecha: (s: string) => s.slice(0, 10), piezasDe: () => 'Prenda', totalDe: () => 25000,
    enlaceWhatsApp: () => '#', mensajeConfirmar: () => '', mensajeRecordar: () => '', mensajeGuia: () => '', mensajeSaldo: () => '', BANCOS: [],
  });
  return { $, pintarLista, pagosVistos, pedidos };
}

test('buscador (#878): sin acentos ni mayúsculas, por folio («17» o «P-17»), nombre o teléfono, en las tres listas; sin coincidencias lo dice', () => {
  const pedidos = [
    { ...tarjeta, folio: 17, cliente: 'María Pérez', telefono: '4441112222' },
    { ...tarjeta, folio: 18, cliente: 'José Díaz', telefono: '4443334444' },
    { ...tarjeta, folio: 19, cliente: 'Lucía Soto', telefono: '4445556666', entrega: 'envio', envio: 9900, viernes_envio: null },
    { ...tarjeta, folio: 20, cliente: 'Rosa Gil', telefono: '4447778888', estado: 'vencido', saldo: 5000, saldo_vence_en: '2030-01-01T00:00:00.000Z' },
  ];
  const ver = (busca: string) => {
    const l = listas(pedidos, busca);
    l.pintarLista();
    return [...(l.$('lista-apartados').innerHTML + l.$('lista-envios').innerHTML + l.$('lista-saldos').innerHTML).matchAll(/class="folio">P-(\d+)</g)].map((m) => m[1]);
  };
  assert.deepEqual(ver(''), ['17', '18', '19', '20']);
  assert.deepEqual(ver('17'), ['17']);
  assert.deepEqual(ver('P-17'), ['17']);
  assert.deepEqual(ver('p17'), ['17']);
  assert.deepEqual(ver('maria'), ['17']);
  assert.deepEqual(ver('MARÍA PEREZ'), ['17']);
  assert.deepEqual(ver('jose'), ['18']);
  assert.deepEqual(ver('44455'), ['19']);
  assert.deepEqual(ver('rosa'), ['20']);
  const nada = listas(pedidos, 'zzz');
  nada.pintarLista();
  for (const id of ['lista-apartados', 'lista-envios', 'lista-saldos']) assert.match(nada.$(id).innerHTML, /Ningún pedido coincide\./);
  const sinFiltro = listas([], '');
  sinFiltro.pintarLista();
  assert.match(sinFiltro.$('lista-apartados').innerHTML, /No hay apartados\./);
});

test('«Ver pagos» (#878): solo en tarjetas con algo pagado; lo abierto sigue abierto con su copia al repintar la lista', () => {
  const l = listas([{ ...tarjeta, folio: 1 }, { ...tarjeta, folio: 2, anticipo: 0, saldo: 0, faltante: 25000 }, { ...tarjeta, folio: 3, anticipo: 0, saldo: 5000, faltante: 20000 }], '');
  l.pintarLista();
  const [uno, dos, tres] = (l.$('lista-apartados').innerHTML as string).split('<div class="pedido">').slice(1);
  assert.match(uno, /<details class="pagos" data-pagos="1"><summary>Ver pagos<\/summary>/);
  assert.doesNotMatch(dos, /Ver pagos/);
  assert.match(tres, /data-pagos="3"/);
  l.pagosVistos.set(1, { html: '<ul><li>copia</li></ul>', revision: 3 });
  l.pintarLista();   // el refresco de 60 s
  const abierto = (l.$('lista-apartados').innerHTML as string).split('<div class="pedido">')[1];
  assert.match(abierto, /data-pagos="1" open><summary>Ver pagos<\/summary><div class="lista-pagos"><ul><li>copia<\/li><\/ul><\/div>/);
  // Otra caja registró un abono: la revisión del pedido cambió, la copia se descarta y la tarjeta queda cerrada.
  l.pedidos[0].revision = 4;
  l.pintarLista();
  const cerrado = (l.$('lista-apartados').innerHTML as string).split('<div class="pedido">')[1];
  assert.match(cerrado, /<details class="pagos" data-pagos="1"><summary>Ver pagos<\/summary><div class="lista-pagos"><\/div>/);
  assert.equal(l.pagosVistos.has(1), false);
});

test('«Ver pagos» (#878): un renglón por pago con hora de tienda, importe, forma, caja, quién y tipo; el texto del servidor va escapado', () => {
  const bloque = fuente.slice(fuente.indexOf('const horaTienda ='), fuente.indexOf('function ponerPagos'));
  const { pagosHtml } = runInNewContext(`${bloque}\n({ pagosHtml })`, {
    ZONA: 'America/Mexico_City', Date, pesos: (n: number) => `$${n / 100}`, escapar: (t: string) => String(t).replace(/</g, '&lt;'),
  });
  const html = pagosHtml([
    { tipo: 'anticipo', importe: 10000, forma_pago: 'efectivo', caja: 'Caja 2', quien: 'Isaac', creado_en: '2026-11-10T16:00:00.000Z' },
    { tipo: 'abono', importe: 5000, forma_pago: 'tarjeta', caja: 'Caja <1>', quien: '<b>Marta', creado_en: '2026-11-11T02:30:00.000Z' },
  ]);
  const renglones = html.split('<li>').slice(1);
  assert.equal(renglones.length, 2);
  assert.match(renglones[0], /^10 nov\.?,? 10:00 a\.? ?m\.? · <b>\$100<\/b> · efectivo · Caja 2 · Isaac · anticipo<\/li>/i);
  assert.match(renglones[1], /^10 nov\.?,? 8:30 p\.? ?m\.? · <b>\$50<\/b> · tarjeta · Caja &lt;1> · &lt;b>Marta · abono<\/li>/i);   // 02:30 UTC es 20:30 del día anterior en la tienda
  assert.match(pagosHtml([]), /Sin pagos registrados/);
});

/* ---------- #1011: pagado completo, mensaje de confirmación y pieza de otra tienda ---------- */

test('#1011: un apartado en tienda sin faltante dice «Pagado completo: entrégalo en la caja con P-N»; con faltante o vencido no', () => {
  const [pagado, debe, vencido, reventa] = apartadosEn('2026-11-22T08:00:00-06:00', [
    { vence_en: '2026-11-25T10:00:00-06:00', saldo: 25000, faltante: 0 },
    { vence_en: '2026-11-25T10:00:00-06:00' },
    { vence_en: '2026-11-22T07:00:00-06:00', saldo: 25000, faltante: 0 },
    { vence_en: '2026-11-25T10:00:00-06:00', anticipo: 0, saldo: 25000, faltante: 0, vendedora: 'ana@revende.mx' },
  ]);
  assert.match(pagado, /Pagado completo: entrégalo en la caja con P-1</);
  assert.doesNotMatch(pagado, /data-tipo="abono"/);
  assert.doesNotMatch(debe, /Pagado completo/);
  assert.doesNotMatch(vencido, /Pagado completo/);
  assert.match(reventa, /Pagado completo: entrégalo en la caja con P-4</);
  // #1161: pagado completo no ofrece «Recibir abono» tampoco al de revendedora (el servidor respondería 400).
  assert.doesNotMatch(reventa, /data-tipo="abono"/);
});

test('#1011: la confirmación de «tienda» dice lo que falta al recoger y que guarde su folio; la de envío no cambia', () => {
  const { mensajeConfirmar } = mensajes();
  const tienda = { ...base, entrega: 'tienda', saldo: 10000 };
  assert.match(mensajeConfirmar(tienda), /anticipo queda como saldo a favor por 1 mes\. Al recogerlo pagas lo que falta: \$100\. Guarda tu folio P-17\.$/);
  assert.match(mensajeConfirmar({ ...tienda, saldo: 25000, faltante: 0 }), /Ya está pagado completo\. Guarda tu folio P-17\.$/);
  assert.doesNotMatch(mensajeConfirmar({ ...tienda, saldo: 25000, faltante: 0 }), /Al recogerlo/);
  const envio = mensajeConfirmar({ ...base, entrega: 'envio', envio: 9900, saldo: 10000, faltante: 24900 });
  assert.doesNotMatch(envio, /Guarda tu folio/);
});

function apartando(catalogo: Record<string, any>, existencia: (ruta: string) => Promise<any>) {
  const html = new Map<string, any>();
  const $ = (id: string) => { if (!html.has(id)) html.set(id, { value: '', textContent: '', className: '' }); return html.get(id); };
  const piezas: any[] = [];
  const peticiones: string[] = [];
  const bloque = fuente.slice(fuente.indexOf('/** Sin existencia en esta tienda'), fuente.indexOf("$('codigo').addEventListener('keydown'"));
  const agregar = runInNewContext(`${bloque}\nagregarPieza`, {
    piezas, encodeURIComponent, navigator: { onLine: false }, cargarCatalogo: async () => {}, pintar: () => {},
    decir: (id: string, texto: string, clase = '') => { $(id).textContent = texto; $(id).className = clase; },
    buscarPieza: (t: string) => catalogo[t],
    fetch: async (ruta: string) => { peticiones.push(ruta); return existencia(ruta); },
  });
  return { agregar, piezas, peticiones, aviso: () => $('aviso-pieza').textContent as string, clase: () => $('aviso-pieza').className as string };
}
const enSalk = { ok: true, json: async () => ({ tiendas: ['Avenida Salk'], bulto: null, apartada: null }) };
const enNinguna = { ok: true, json: async () => ({ tiendas: [], bulto: null, apartada: null }) };
const lampara = { id: 'p1', codigo: 'ED-000001', nombre: 'Lámpara', precio: 25000, stock: 0 };

test('#1011: una pieza sin existencia aquí pero con existencia en otra tienda se agrega y dice dónde está', async () => {
  const p = apartando({ 'ED-000001': lampara }, async () => enSalk);
  await p.agregar('ED-000001');
  assert.equal(p.piezas.length, 1);
  assert.equal(p.piezas[0].donde, 'Avenida Salk');
  assert.equal(p.aviso(), '✓ Lámpara · Está en Avenida Salk: esa tienda la manda');
  assert.equal(p.clase(), 'ok');
  assert.deepEqual(p.peticiones, ['/api/existencia?codigo=ED-000001']);
  await p.agregar('ED-000001');   // sin cantidades de otra tienda: no se suma otra
  assert.equal(p.piezas.length, 1);
  assert.equal(p.piezas[0].cantidad, 1);
  assert.equal(p.aviso(), 'Lámpara ya está en este apartado.');
  assert.equal(p.peticiones.length, 1);
});

test('#1011: sin existencia en ninguna tienda se rechaza con el texto de siempre; sin red, con un texto que no afirma que se vendió', async () => {
  const ninguna = apartando({ 'ED-000001': lampara }, async () => enNinguna);
  await ninguna.agregar('ED-000001');
  assert.equal(ninguna.piezas.length, 0);
  assert.equal(ninguna.aviso(), 'Lámpara ya se vendió o está apartada.');
  assert.equal(ninguna.clase(), 'error');
  for (const falla of [async () => { throw new Error('sin red'); }, async () => ({ ok: false, json: async () => ({}) })]) {
    const sinRed = apartando({ 'ED-000001': lampara }, falla);
    await sinRed.agregar('ED-000001');
    assert.equal(sinRed.piezas.length, 0);
    assert.match(sinRed.aviso(), /no está en esta tienda y sin red no se sabe si hay en otra/);
    assert.doesNotMatch(sinRed.aviso(), /se vendió/);
  }
});

test('#1011: con existencia aquí no se consulta a otras tiendas; la cuenta contra lo que hay sigue igual', async () => {
  const p = apartando({ 'ED-000002': { ...lampara, id: 'p2', codigo: 'ED-000002', stock: 1 } }, async () => enSalk);
  await p.agregar('ED-000002');
  await p.agregar('ED-000002');
  assert.equal(p.piezas[0].cantidad, 1);
  assert.equal(p.aviso(), 'Lámpara: solo hay 1 en existencia.');
  assert.deepEqual(p.peticiones, []);
});

/* ---------- #1009: «¿El cliente está aquí?» y el comprobante impreso ---------- */

test('#1009 la pregunta «¿El cliente está aquí en la tienda?» existe, sin respuesta por omisión, y no viaja al servidor', () => {
  const radios = [...fuente.matchAll(/<input type="radio" name="aqui"[^>]*>/g)].map((m) => m[0]);
  assert.equal(radios.length, 2);
  assert.ok(radios.every((r) => !/checked/.test(r) && /required/.test(r)), 'ninguna viene marcada y las dos son obligatorias');
  assert.match(fuente, /<legend>¿El cliente está aquí en la tienda\?<\/legend>/);
  assert.match(fuente, /Sí, está aquí/);
  assert.match(fuente, /No, es por WhatsApp/);
  const cuerpo = fuente.slice(fuente.indexOf('const cuerpo = {'), fuente.indexOf("decir('clave-error', '');"));
  assert.doesNotMatch(cuerpo, /aqui|estaAqui/, 'la respuesta no se manda a /api/pedidos');
  // «Apartar» pide contestarla antes de revisar el anticipo, así que sin responder no registra.
  assert.ok(fuente.indexOf("motivo = 'Elige si el cliente está aquí en la tienda.'") > fuente.indexOf("motivo = 'El WhatsApp debe tener 10 dígitos.'"));
});

test('#1009 tras un abono en efectivo se intenta abrir el cajón (sin imprimir); en tarjeta no, y el botón del recibo sigue al pedido', async () => {
  const pedido = { folio: 17, cliente: 'Ana López', telefono: '4441234567', entrega: 'tienda', estado: 'apartado', subtotal: 25000, envio: 0, anticipo: 10000, saldo: 10000,
    faltante: 15000, vence_en: '2026-11-25T10:00:00.000Z', liquidado_en: null, viernes_envio: null, lineas: [] };
  const ok = async () => ({ ok: true, status: 200, json: async () => ({ faltante: 0 }) });
  const efectivo = pantalla(new Map(), ok, true, [pedido]);
  efectivo.abrir(17, 'abono');
  efectivo.$('mover-forma').value = 'efectivo';
  efectivo.$('mover-importe').value = '50';
  await efectivo.guardar();
  assert.equal(efectivo.$('recibo-imprimir').hidden, false);
  assert.equal(efectivo.impresiones.length, 1);
  assert.equal(efectivo.impresiones[0].opciones.imprimir, false);
  assert.equal(efectivo.impresiones[0].c.pedido.folio, 17);
  assert.equal(efectivo.impresiones[0].c.efectivo, true);
  const tarjeta = pantalla(new Map(), ok, true, [{ ...pedido }]);
  tarjeta.abrir(17, 'abono');
  tarjeta.$('mover-forma').value = 'tarjeta';
  tarjeta.$('mover-importe').value = '50';
  await tarjeta.guardar();
  assert.equal(tarjeta.impresiones.length, 0);
  // Sin el pedido en la lista no hay de dónde imprimir: el botón se oculta.
  const sin = pantalla(new Map(), ok);
  sin.abrir(17, 'abono');
  sin.$('mover-forma').value = 'tarjeta';
  sin.$('mover-importe').value = '50';
  sin.lista.length = 0;
  await sin.guardar();
  assert.equal(sin.$('recibo-imprimir').hidden, true);
});

function comprobante(op: { practica?: boolean; usb?: boolean; permiso?: boolean; imprime?: boolean; cajon?: boolean } = {}) {
  const elementos = new Map<string, any>();
  const $ = (id: string) => {
    if (!elementos.has(id)) elementos.set(id, { value: '', textContent: '', className: '', hidden: false, checked: true, dataset: {},
      addEventListener(tipo: string, fn: any) { this[tipo] = fn; }, focus() {}, scrollIntoView() {} });
    return elementos.get(id);
  };
  const llamadas: string[] = [];
  let lista = false;
  const contexto = {
    $, navigator: op.usb === false ? {} : { usb: {} }, pedidos: [], piezas: [], idIntento: 'x', anticipoTocado: true,
    document: { querySelectorAll: () => [$('radio-aqui')], querySelector: () => $('radio-entrega') },
    decir: (id: string, texto: string, clase = '') => { $(id).textContent = texto; $(id).clase = clase; },
    pintar() {}, cargarLista() {}, cargarCatalogo() {}, mostrarTransferencia() {}, limpiarAdjunto() {},
    piezasDe: () => 'Pieza', totalDe: () => 25000, pesos: (n: number) => `$${n / 100}`, fecha: (s: string) => s.slice(0, 10), enlaceWhatsApp: () => '#',
    mensajeConfirmar: () => '', avisoExcedente: () => '', Promise, String,
    impresoraLista: () => lista, enPractica: () => !!op.practica, MENSAJE_PRACTICA: 'Práctica',
    reconectarImpresora: async () => { llamadas.push('reconectar'); lista = op.permiso ?? true; return lista; },
    conectarImpresora: async () => { llamadas.push('conectar'); lista = true; },
    abrirCajon: async () => { llamadas.push('cajon'); return op.cajon ?? true; },
    imprimirApartado: async () => { llamadas.push('imprimir'); const bien = op.imprime ?? true; if (!bien) lista = false; return bien; },
    soltarImpresora: async () => { llamadas.push('soltar'); lista = false; },
    explicarErrorUsb: (e: any) => String(e?.message ?? e), errorImpresora: () => 'NetworkError: a los 64 de 900 bytes',
  };
  const bloque = fuente.slice(fuente.indexOf('function mostrarListo('), fuente.indexOf("$('otro-apartado')"));
  const { mostrarListo } = runInNewContext(`${bloque}\n({ mostrarListo })`, contexto);
  const esperar = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
  return { $, llamadas, mostrarListo, esperar };
}
const apartado = { folio: 17, cliente: 'Ana', telefono: '4441234567', entrega: 'tienda', anticipo: 10000, faltante: 15000, vence_en: '2026-11-25T10:00:00.000Z' };

test('#1009 con «No, es por WhatsApp» no se toca la impresora; con «Sí» se imprime solo, el cajón primero, y se suelta al terminar', async () => {
  const no = comprobante();
  no.mostrarListo(apartado, 'efectivo', 0, false);
  await no.esperar();
  assert.deepEqual(no.llamadas, []);
  assert.match(no.$('listo-aviso').textContent, /cajón/, 'queda la nota de siempre');
  assert.equal(no.$('listo').hidden, false);
  const si = comprobante();
  si.mostrarListo(apartado, 'efectivo', 0, true);
  await si.esperar();
  assert.deepEqual(si.llamadas, ['reconectar', 'cajon', 'imprimir', 'soltar']);
  assert.equal(si.$('listo-impresion').textContent, 'Comprobante impreso.');
  assert.equal(si.$('listo-aviso').textContent, '', 'el cajón abrió: ya no hace falta la nota');
  assert.equal(si.$('listo-folio').textContent, 'P-17');
  // Con tarjeta no se abre el cajón.
  const tarjeta = comprobante();
  tarjeta.mostrarListo(apartado, 'tarjeta', 0, true);
  await tarjeta.esperar();
  assert.deepEqual(tarjeta.llamadas, ['reconectar', 'imprimir', 'soltar']);
});

test('#1009 si la impresión falla el apartado ya está registrado: avisa en claro, suelta el USB y «Imprimir comprobante» reintenta sin reabrir el cajón', async () => {
  const c = comprobante({ imprime: false });
  c.mostrarListo(apartado, 'efectivo', 0, true);
  await c.esperar();
  assert.deepEqual(c.llamadas, ['reconectar', 'cajon', 'imprimir', 'soltar']);
  const aviso = c.$('listo-impresion');
  assert.equal(aviso.clase, 'error');
  assert.match(aviso.textContent, /^El apartado P-17 ya quedó registrado, pero el comprobante no salió: NetworkError.*Imprimir comprobante.*WhatsApp/);
  assert.equal(c.$('listo').hidden, false, 'el panel con su folio y el WhatsApp siguen ahí');
  await c.$('listo-imprimir').click();   // un clic real: la pantalla vuelve a intentar
  await c.esperar();
  assert.equal(c.llamadas.filter((l) => l === 'cajon').length, 1, 'el cajón no se vuelve a abrir');
  assert.equal(c.llamadas.filter((l) => l === 'imprimir').length, 2);
  assert.equal(c.llamadas.filter((l) => l === 'soltar').length, 2);
});

test('#1009 sin permiso previo no se pide solo (no hay clic); el botón sí lo pide, y sin WebUSB solo avisa', async () => {
  const c = comprobante({ permiso: false });
  c.mostrarListo(apartado, 'transferencia', 0, true);
  await c.esperar();
  assert.deepEqual(c.llamadas, ['reconectar', 'soltar']);
  assert.match(c.$('listo-impresion').textContent, /ya quedó registrado.*no salió.*no está lista/);
  await c.$('listo-imprimir').click();
  await c.esperar();
  assert.deepEqual(c.llamadas.slice(2), ['reconectar', 'conectar', 'imprimir', 'soltar']);
  assert.equal(c.$('listo-impresion').textContent, 'Comprobante impreso.');
  const celular = comprobante({ usb: false });
  celular.mostrarListo(apartado, 'transferencia', 0, true);
  await celular.esperar();
  assert.ok(!celular.llamadas.includes('imprimir'));
  assert.match(celular.$('listo-impresion').textContent, /este navegador no puede usar la impresora/);
});

test('#821 en el sandbox el apartado queda registrado, pero ni solo ni con el botón se toca la impresora o el cajón', async () => {
  const p = comprobante({ practica: true });
  p.mostrarListo(apartado, 'efectivo', 0, true);
  await p.esperar();
  p.$('listo-imprimir').click();
  await p.esperar();
  assert.deepEqual(p.llamadas, []);
  assert.equal(p.$('listo-impresion').textContent, 'Práctica');
});

test('#1009 las reglas del comprobante son las del mensaje de WhatsApp: la misma redacción está en mensajeConfirmar', async () => {
  const { bytesApartado } = await import('../public/impresora.js');
  const mensaje = fuente.slice(fuente.indexOf('const mensajeConfirmar ='), fuente.indexOf('// #800: la pieza vino de otra tienda'));
  const papel = (p: object) => new TextDecoder().decode(bytesApartado({ cliente: 'Ana', folio: 17, lineas: [], subtotal: 0, envio: 0, saldo: 0, faltante: 0, estado: 'apartado',
    recoge_en_nombre: 'Soledad', vence_en: '2026-11-25T18:00:00.000Z', ...p } as never)).replace(/\n/g, ' ');
  const sinTildes = (t: string) => t.replace(/[áéíóú]/g, (c) => ({ á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u' }[c] as string));
  for (const frase of ['Si no lo recoges a tiempo, tu anticipo queda como saldo a favor por 1 mes.', 'Al recogerlo pagas lo que falta:', 'Ya está pagado completo.']) {
    assert.ok(mensaje.includes(frase), `mensajeConfirmar ya no dice: ${frase}`);
  }
  const tienda = papel({ entrega: 'tienda', faltante: 15000 });
  assert.ok(tienda.includes('Si no lo recoges a tiempo, tu anticipo queda como saldo a favor por 1 mes.'));
  assert.ok(tienda.includes('Al recogerlo pagas lo que falta: $150.00.'));
  assert.ok(papel({ entrega: 'tienda', faltante: 0 }).includes('Ya esta pagado completo.'));
  const envio = papel({ entrega: 'envio', liquidado_en: null });
  for (const frase of ['Liquida piezas + envío antes del jueves a las 20:00 para salir ese viernes; desde esa hora sale el viernes siguiente. Envío $99, gratis desde $1,000 en piezas.',
    'cada pieza o abono renueva 7 días. Al vencer, lo pagado queda como saldo a favor por 1 mes.']) {
    assert.ok(mensaje.includes(frase), `mensajeConfirmar ya no dice: ${frase}`);
    assert.ok(envio.includes(sinTildes(frase)), `el comprobante no dice: ${frase}`);
  }
});

/* ---------- pedido pagado en línea (#1118, R12, R16) ---------- */

const VENCE_9999 = '9999-12-31T00:00:00.000Z';
const enLinea = (estado: string, extra: object = {}) => ({ estado, direccion: '', validado_con: null, correo: 'ana@ejemplo.mx', ...extra });
const deLinea = { cliente: 'Ana', telefono: '4441112222', vendedora: 'en-linea', entrega: 'tienda', estado: 'apartado', guia: '', liquidado_en: null, envio: 0,
  subtotal: 25000, anticipo: 0, lineas: [], recoge_en: 'soledad', recoge_en_nombre: 'Soledad' };

function pintarLineas(pedidos: any[], esDueno = true) {
  const html = new Map<string, any>();
  const $ = (id: string) => { if (!html.has(id)) html.set(id, {}); return html.get(id); };
  const bloque = fuente.slice(fuente.indexOf('const vendedoraDe ='), fuente.indexOf("$('actualizar').addEventListener"));
  const { pintarLista } = runInNewContext(`${bloque}\n({ pintarLista })`, {
    $, pedidos, esDueno, Date, guardadas: new Map(), escapar: (t: string) => String(t).replace(/</g, '&lt;'), pesos: (n: number) => `$${n / 100}`, dia: () => '2026-10-22',
    fecha: (s: string) => s.slice(0, 10), piezasDe: () => 'Prenda', totalDe: (p: any) => p.subtotal + p.envio,
    enlaceWhatsApp: (_t: string, texto: string) => `wa:${texto}`, mensajeConfirmar: () => 'confirmar', mensajeRecordar: () => 'recordar', mensajeGuia: () => '', mensajeSaldo: () => '',
  });
  pintarLista();
  return $;
}

test('pedido en línea: en lugar de la fecha dice «Pagado en línea ✓», «Pago por confirmar» o «En línea, sin pagar»; nunca la fecha del año 9999', () => {
  const $ = pintarLineas([
    { ...deLinea, folio: 1, vence_en: VENCE_9999, saldo: 25000, faltante: 0, en_linea: enLinea('aplicado') },
    { ...deLinea, folio: 2, vence_en: '2026-10-22T20:30:00.000Z', saldo: 0, faltante: 25000, en_linea: enLinea('por_confirmar') },
    { ...deLinea, folio: 3, vence_en: '2026-10-22T20:30:00.000Z', saldo: 0, faltante: 25000, en_linea: enLinea('creado') },
  ]);
  const [aplicado, porConfirmar, sinPagar] = ($('lista-apartados').innerHTML as string).split('<div class="pedido">').slice(1);
  assert.match(aplicado, /Pagado en línea ✓/);
  assert.match(aplicado, /Pagado completo: entrégalo en la caja con P-1/);
  assert.match(porConfirmar, /Pago por confirmar/);
  assert.match(sinPagar, /En línea, sin pagar/);
  for (const tarjeta of [aplicado, porConfirmar, sinPagar]) {
    assert.doesNotMatch(tarjeta, /9999|Vence|Venció|los abonos no lo alargan/);
    assert.match(tarjeta, /En línea/);   // el dueño del pedido: «En línea», no el texto crudo
  }
});

test('pedido en línea sin pago aplicado: dice qué hacer y no ofrece cobrar, abonar ni mensajes; con el pago aplicado trae «Validar entrega»', () => {
  const $ = pintarLineas([
    { ...deLinea, folio: 1, vence_en: VENCE_9999, saldo: 25000, faltante: 0, en_linea: enLinea('aplicado') },
    { ...deLinea, folio: 2, vence_en: '2026-10-22T20:30:00.000Z', saldo: 0, faltante: 25000, en_linea: enLinea('por_confirmar') },
    { ...deLinea, folio: 3, vence_en: '2026-10-22T20:30:00.000Z', saldo: 0, faltante: 25000, en_linea: enLinea('creado') },
  ]);
  const [aplicado, porConfirmar, sinPagar] = ($('lista-apartados').innerHTML as string).split('<div class="pedido">').slice(1);
  assert.match(porConfirmar, /Separa sus piezas en Avisos para confirmar el pago\./);
  for (const t of [porConfirmar, sinPagar]) {
    assert.doesNotMatch(t, /data-mover|data-validar|wa:|Validar entrega|Cancelar apartado/);
  }
  assert.doesNotMatch(sinPagar, /data-cancelar/);   // sin pagar se cancela solo
  assert.match(sinPagar, /Espera su pago con tarjeta/);
  assert.doesNotMatch(sinPagar, /Separa sus piezas/);   // sin pagar no hay nada en Avisos
  assert.match(aplicado, /data-validar="1"[^>]*>Validar entrega</);
  assert.doesNotMatch(aplicado, /data-mover/);   // ya está pagado completo
  // Gerencia (esDueno): «Cancelar y reembolsar» en lo pagado en línea, por confirmar o aplicado; nunca «Cancelar apartado» (saldo a favor).
  assert.match(aplicado, /data-cancelar="1">Cancelar y reembolsar</);
  assert.match(porConfirmar, /data-cancelar="2">Cancelar y reembolsar</);
  assert.doesNotMatch(aplicado, /Cancelar apartado/);
  // La caja no: el servidor lo rechaza (403), así que la pantalla no ofrece el botón; un apartado normal conserva «Cancelar apartado».
  const caja = pintarLineas([
    { ...deLinea, folio: 1, vence_en: VENCE_9999, saldo: 25000, faltante: 0, en_linea: enLinea('aplicado') },
    { ...deLinea, folio: 2, vendedora: 'caja@prueba.mx', vence_en: '2030-01-01T12:00:00.000Z', saldo: 3000, faltante: 22000, anticipo: 3000, en_linea: null },
    { ...deLinea, folio: 3, vence_en: '2026-10-22T20:30:00.000Z', saldo: 0, faltante: 25000, en_linea: enLinea('por_confirmar') },
  ], false);
  const [lineaCaja, normalCaja, porConfirmarCaja] = (caja('lista-apartados').innerHTML as string).split('<div class="pedido">').slice(1);
  assert.doesNotMatch(lineaCaja, /data-cancelar/);
  assert.doesNotMatch(porConfirmarCaja, /data-cancelar/);
  assert.match(lineaCaja, /data-validar="1"/);
  assert.match(normalCaja, /data-cancelar="2">Cancelar apartado</);
  // Gerencia en un apartado normal: «Cancelar apartado», como siempre.
  const normalGerencia = pintarLineas([{ ...deLinea, folio: 2, vendedora: 'caja@prueba.mx', vence_en: '2030-01-01T12:00:00.000Z', saldo: 3000, faltante: 22000, anticipo: 3000, en_linea: null }]);
  assert.match(normalGerencia('lista-apartados').innerHTML, /data-cancelar="2">Cancelar apartado</);
  assert.doesNotMatch(normalGerencia('lista-apartados').innerHTML, /Cancelar y reembolsar/);
  // Los demás apartados no traen el botón.
  const otro = pintarLineas([{ ...deLinea, folio: 4, vendedora: 'caja@prueba.mx', vence_en: '2030-01-01T12:00:00.000Z', saldo: 3000, faltante: 22000, en_linea: null }]);
  assert.doesNotMatch(otro('lista-apartados').innerHTML, /data-validar|Validar entrega|En línea/);
});

test('«Cancelar y reembolsar» confirma en la misma ventana con el folio y lo que vuelve a la tarjeta, y llama a su ruta; un apartado normal sigue con saldo a favor', async () => {
  const bloque = fuente.slice(fuente.indexOf("document.querySelector('main').addEventListener('click', (e) => {\n  const boton = e.target.closest('button[data-cancelar]');"),
    fuente.indexOf('/* ---------- piezas y abonos'));
  const abrir = async (en_linea: unknown) => {
    const el: Record<string, any> = {};
    const $ = (id: string) => (el[id] ??= { showModal() {}, close() {}, addEventListener(tipo: string, fn: any) { this[tipo] = fn; }, dataset: {} });
    const rutas: string[] = [];
    const avisos: string[] = [];
    let alClic: any;
    runInNewContext(bloque, { document: { querySelector: () => ({ addEventListener: (_: string, fn: any) => { alClic = fn; } }) }, $, Number, pesos: (n: number) => `$${n / 100}`,
      pedidos: [{ folio: 5, cliente: 'Ana', saldo: 25000, en_linea }], botonOrigen: null, folioACancelar: null,
      fetch: async (ruta: string) => { rutas.push(ruta); return { ok: true, json: async () => ({}) }; },
      decir: (_: string, t: string) => avisos.push(t), cargarLista: () => {}, cargarCatalogo: () => {} });
    alClic({ target: { closest: () => ({ dataset: { cancelar: '5' }, focus() {} }) } });
    const vista = { titulo: el['dlg-cancelar-titulo'].textContent, texto: el['dlg-cancelar-texto'].textContent, si: el['dlg-cancelar-si'].textContent };
    await el['dlg-cancelar-si'].click();
    return { ...vista, rutas, avisos };
  };
  const linea = await abrir({ estado: 'aplicado', neto: 25000 });
  assert.deepEqual([linea.titulo, linea.texto, linea.si], ['¿Cancelar y reembolsar P-5?',
    'Se cancela el pedido P-5, sus piezas vuelven a la venta y se reembolsan $250 a la tarjeta del cliente. No se puede deshacer.', 'Sí, cancelar y reembolsar']);
  assert.deepEqual(linea.rutas, ['/api/pedidos/5/cancelar-en-linea']);
  assert.doesNotMatch(linea.avisos.join(), /Saldos a favor/);
  // Lo que queda de un pago por confirmar con una pieza ya reembolsada: el neto, no el saldo (que sigue en 0).
  assert.match((await abrir({ estado: 'por_confirmar', neto: 15000 })).texto, /se reembolsan \$150 a la tarjeta/);
  const normal = await abrir(null);
  assert.deepEqual([normal.titulo, normal.si], ['¿Cancelar el apartado P-5?', 'Sí, cancelar apartado']);
  assert.match(normal.texto, /queda como saldo a favor de Ana por 1 mes\.$/);
  assert.doesNotMatch(normal.texto, /tarjeta|Mercado Pago/);
  assert.deepEqual(normal.rutas, ['/api/pedidos/5/cancelar']);
});

test('pedido en línea validado: la tarjeta dice cómo; el envío trae su dirección y no trae «confirmar»', () => {
  const $ = pintarLineas([
    { ...deLinea, folio: 1, vence_en: VENCE_9999, saldo: 25000, faltante: 0, en_linea: enLinea('aplicado', { validado_con: 'telefono' }) },
    { ...deLinea, folio: 2, entrega: 'envio', envio: 9900, vence_en: '2026-10-22T20:30:00.000Z', saldo: 0, faltante: 34900, viernes_envio: null,
      en_linea: enLinea('por_confirmar', { direccion: 'Calle <Uno> 123, Centro' }) },
    { ...deLinea, folio: 3, entrega: 'envio', envio: 9900, estado: 'vendido', vence_en: VENCE_9999, saldo: 0, faltante: 0, liquidado_en: '2026-10-22T19:00:00.000Z', viernes_envio: '2026-10-23',
      en_linea: enLinea('aplicado', { direccion: 'Calle Dos 45, Centro' }) },
  ]);
  assert.match($('lista-apartados').innerHTML, /Entrega validada con los últimos 4 dígitos del teléfono\./);
  const envios = $('lista-envios').innerHTML as string;
  assert.match(envios, /Dirección de envío:<\/b> Calle &lt;Uno> 123, Centro/);
  assert.match(envios, /Dirección de envío:<\/b> Calle Dos 45, Centro/);
  assert.match(envios, /Pago por confirmar/);
  assert.match(envios, /Pagado en línea ✓/);
  assert.doesNotMatch(envios, /9999|wa:|data-mover="2"|Cancelar apartado/);
  assert.match(envios, /data-cancelar="2">Cancelar y reembolsar</);   // por confirmar: gerencia lo cancela y reembolsa
  assert.doesNotMatch(envios, /data-cancelar="3"/);   // ya enviado (vendido): se reembolsa en Mercado Pago
  assert.match(envios, /data-guia="3"/);
});

test('«Entregado sin validar»: la sección solo aparece con pedidos en línea entregados sin validación', () => {
  const vendido = { ...deLinea, estado: 'vendido', vence_en: VENCE_9999, saldo: 0, faltante: 0 };
  const $ = pintarLineas([
    { ...vendido, folio: 1, en_linea: enLinea('aplicado') },
    { ...vendido, folio: 2, en_linea: enLinea('aplicado', { validado_con: 'qr' }) },
    { ...vendido, folio: 3, en_linea: null, vendedora: 'caja@prueba.mx', saldo: 0 },
  ]);
  assert.equal($('titulo-sin-validar').hidden, false);
  const sin = $('lista-sin-validar').innerHTML as string;
  assert.match(sin, /P-1/);
  assert.match(sin, /Entregado sin validar/);
  assert.doesNotMatch(sin, /P-2|P-3|9999/);
  const vacia = pintarLineas([{ ...vendido, folio: 2, en_linea: enLinea('aplicado', { validado_con: 'qr' }) }]);
  assert.equal(vacia('titulo-sin-validar').hidden, true);
  assert.equal(vacia('lista-sin-validar').innerHTML, '');
});

/** El bloque de «Reembolsos que no pasaron» (#1118) con su lista, su ventana y lo que se mandó al servidor. */
function bloqueReembolsos(reembolsos: any[], fetch: (ruta: string, o: any) => Promise<any> = async () => ({ ok: true, json: async () => ({}) }), busca = '') {
  const bloque = fuente.slice(fuente.indexOf('let reembolsos = [];'), fuente.indexOf('/** «Ver pagos» (#878)'));
  const el: Record<string, any> = { 'buscar-pedido': { value: busca, addEventListener() {} } };
  const $ = (id: string) => (el[id] ??= { showModal() {}, close() { this.cerrar?.(); }, addEventListener(tipo: string, fn: any) { this[tipo === 'close' ? 'cerrar' : tipo] = fn; } });
  const avisos: string[] = [];
  let alClic: any;
  let recargas = 0;
  const { pintar } = runInNewContext(`${bloque}\n({ pintar: (r) => { reembolsos = r; pintarReembolsos(); } })`, {
    document: { querySelector: () => ({ addEventListener: (_: string, fn: any) => { alClic = fn; } }) }, $, JSON, pesos: (n: number) => `$${n / 100}`, fetch,
    escapar: (t: string) => String(t).replace(/</g, '&lt;'), fecha: (x: string) => x.slice(0, 10), coincide: (r: any, q: string) => !q || `P-${r.folio}` === q,
    decir: (_: string, t: string) => avisos.push(t), cargarLista: () => { recargas++; } });
  pintar(reembolsos);
  return { $, avisos, recargas: () => recargas, tocar: (id: string) => alClic({ target: { closest: () => ({ dataset: { resolver: id }, focus() {} }) } }) };
}
const SIN_PASAR = { id: 'cancelado:a1', folio: 9, cliente: 'Ana <b>', telefono: '4441112222', importe: 25000, intentos: 3, creado_en: '2026-12-14T18:00:00.000Z' };

test('«Reembolsos que no pasaron»: la sección solo sale si hay alguno que coincida, con su cliente escapado y su botón', () => {
  const { $ } = bloqueReembolsos([SIN_PASAR]);
  assert.equal($('titulo-reembolsos').hidden, false);
  const lista = $('lista-reembolsos').innerHTML as string;
  assert.match(lista, /P-9.*Ana &lt;b>.*Faltan por devolver \$250.*3 intentos desde el 2026-12-14/s);
  assert.match(lista, /data-resolver="cancelado:a1">Marcar como resuelto</);
  for (const vacia of [bloqueReembolsos([]), bloqueReembolsos([SIN_PASAR], undefined, 'P-8')])
    assert.deepEqual([vacia.$('titulo-reembolsos').hidden, vacia.$('lista-reembolsos').innerHTML], [true, '']);
});

test('«Marcar como resuelto» dice que el dinero se devuelve después, manda el id a su ruta y, sin red, no invita a pagar', async () => {
  const abrir = async (fetch: (ruta: string, o: any) => Promise<any>) => {
    const b = bloqueReembolsos([{ ...SIN_PASAR, cliente: 'Ana' }], fetch);
    b.tocar('cancelado:a1');
    const texto = b.$('dlg-resolver-texto').textContent as string;
    await b.$('dlg-resolver-si').click();
    return { texto, avisos: b.avisos, recargas: b.recargas() };
  };
  const llamadas: unknown[] = [];
  const bien = await abrir(async (ruta, o) => { llamadas.push([ruta, o.method, o.body]); return { ok: true, json: async () => ({ ok: true }) }; });
  assert.match(bien.texto, /deja de intentar el reembolso de \$250 del pedido P-9.*Después devuélvele el dinero a Ana/s);
  assert.deepEqual(llamadas, [['/api/pedidos/9/resolver-reembolso', 'POST', '{"id":"cancelado:a1"}']]);
  assert.deepEqual([bien.avisos, bien.recargas], [['La app ya no intentará este reembolso. Ahora devuélvele $250 a Ana (P-9).'], 1]);
  const ya = await abrir(async () => ({ ok: false, json: async () => ({ error: 'Este reembolso ya se hizo.' }) }));
  assert.deepEqual(ya.avisos, ['Este reembolso ya se hizo.']);
  const sinRed = await abrir(async () => { throw new TypeError('sin red'); });
  assert.match(sinRed.avisos[0], /Actualiza la lista antes de devolver el dinero/);
});

/** El bloque de «Reembolsos» (#1118, R13c): se abre, se pide al servidor y se filtra con el buscador. */
function bloqueHistorial(fetch: (ruta: string) => Promise<any>) {
  const bloque = fuente.slice(fuente.indexOf('let historial = null;'), fuente.indexOf('/* ---------- un reembolso que Mercado Pago no aceptó'));
  const el: Record<string, any> = {};
  const $ = (id: string) => (el[id] ??= { value: '', innerHTML: '', addEventListener(tipo: string, fn: any) { this[tipo] = fn; } });
  const { cargar } = runInNewContext(`${bloque}\n({ cargar: cargarHistorial })`, { $, fetch, pesos: (n: number) => `$${n / 100}`, fecha: (x: string) => x.slice(0, 10),
    escapar: (t: string) => String(t).replace(/</g, '&lt;'), coincide: (r: any, q: string) => !q || `P-${r.folio}` === q });
  return { $, cargar, lista: () => $('lista-historial').innerHTML as string };
}
const REEMBOLSOS = [
  { folio: 14, cliente: 'Ana <b>', telefono: '4441112222', pago_id: '1002', nombre: 'Perro <i>', importe: 179900, motivo: 'faltante', estado: 'hecho', creado_en: '2026-12-27T19:59:43.535Z' },
  { folio: 11, cliente: 'Luis', telefono: '4443334444', pago_id: '1001', nombre: 'Pedido P-11', importe: 15000, motivo: 'cancelado', estado: 'resuelto', creado_en: '2026-12-27T19:55:31.346Z' },
];

test('«Reembolsos» se pide al abrirlo, trae el número de pago y el motivo, escapa lo del cliente y se filtra con el buscador', async () => {
  const rutas: string[] = [];
  const b = bloqueHistorial(async (ruta) => { rutas.push(ruta); return { ok: true, json: async () => ({ reembolsos: REEMBOLSOS, tope: 200 }) }; });
  b.$('historial-reembolsos').toggle();   // al cerrarse no se pide nada
  assert.deepEqual(rutas, []);
  b.$('historial-reembolsos').open = true;
  b.$('historial-reembolsos').toggle();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(rutas, ['/api/pedidos/reembolsos']);
  assert.match(b.lista(), /P-14.*Ana &lt;b>.*\$1799<.*Mercado Pago lo aceptó ✓.*Perro &lt;i> · Pieza no encontrada.*2026-12-27 · Pago de Mercado Pago 1002/s);
  // Lo que marcó gerencia no se presenta como devuelto por Mercado Pago.
  assert.match(b.lista().slice(b.lista().indexOf('P-11')), /\$150<.*Marcado como resuelto.*Gerencia canceló el pedido.*1001/s);
  assert.doesNotMatch(b.lista(), /más recientes/);
  b.$('buscar-pedido').value = 'P-11';
  b.$('buscar-pedido').input();
  assert.doesNotMatch(b.lista(), /P-14/);
  b.$('buscar-pedido').value = 'P-99';
  b.$('buscar-pedido').input();
  assert.match(b.lista(), /Ningún reembolso coincide/);
});

test('«Reembolsos» sin ninguno, con el tope lleno y sin red: lo dice, y sin red no borra lo que ya se veía', async () => {
  let responder: () => Promise<any> = async () => { throw new TypeError('sin red'); };
  const b = bloqueHistorial(() => responder());
  await b.cargar();
  assert.match(b.lista(), /No se pudieron cargar los reembolsos/);
  responder = async () => ({ ok: true, json: async () => ({ reembolsos: [], tope: 200 }) });
  await b.cargar();
  assert.match(b.lista(), /Todavía no hay reembolsos/);
  responder = async () => ({ ok: true, json: async () => ({ reembolsos: REEMBOLSOS, tope: 2 }) });
  await b.cargar();
  assert.match(b.lista(), /Solo se ven los 2 más recientes/);
  responder = async () => ({ ok: false, json: async () => ({ error: 'x' }) });
  await b.cargar();
  assert.match(b.lista(), /P-14/);
});

test('los mensajes de WhatsApp de un pedido en línea no dicen «a más tardar» ni la fecha del año 9999', () => {
  const bloque = fuente.slice(fuente.indexOf('const enlaceWhatsApp ='), fuente.indexOf('/* ---------- crear'));
  const { mensajeLista, mensajeRecordar, mensajeAbono } = runInNewContext(`${bloque}\n({ mensajeLista, mensajeRecordar, mensajeAbono })`, {
    pesos: (n: number) => `$${n / 100}`, fecha: (s: string) => s.slice(0, 10), encodeURIComponent,
  });
  const p = { ...base, entrega: 'tienda', vendedora: 'en-linea', vence_en: VENCE_9999, saldo: 25000, faltante: 0, en_linea: enLinea('aplicado'), recoge_en_nombre: 'Soledad' };
  for (const texto of [mensajeLista(p), mensajeRecordar(p), mensajeAbono(p, 5000)]) {
    assert.doesNotMatch(texto, /9999|a más tardar|vence/i);
  }
  assert.match(mensajeLista(p), /ya está en Soledad \(Jardín Hidalgo #129\)\. Recógelo; menciona P-17 en caja\./);
  assert.match(mensajeRecordar(p), /tu pedido P-17 ya está pagado y te espera en Soledad/);
  // Los de siempre no cambian.
  const normal = { ...p, vendedora: 'caja@prueba.mx', en_linea: null, vence_en: '2026-11-25T10:00:00.000Z', saldo: 15000, faltante: 10000 };
  assert.match(mensajeLista(normal), /Recógelo a más tardar el 2026-11-25; menciona P-17 en caja\./);
  assert.match(mensajeRecordar(normal), /vence el 2026-11-25/);
});

/** La ventana «Validar entrega»: el texto que escribe el lector o la cámara, la clave tecleada o los 4 dígitos, y lo que dice el servidor. */
function ventanaValidar(responder: (ruta: string, cuerpo: any) => Promise<any>) {
  const elementos = new Map<string, any>();
  const $ = (id: string) => {
    if (!elementos.has(id)) elementos.set(id, {
      value: '', hidden: false, disabled: false, textContent: '', className: '',
      addEventListener(tipo: string, fn: any) { (this.oyentes ??= {})[tipo] = fn; },   // `close` es también un método: los oyentes no pueden ir en `this[tipo]`
      showModal() { this.open = true; }, focus() { this.enfocado = true; }, close() { this.open = false; this.oyentes?.close?.(); },
    });
    return elementos.get(id);
  };
  const recargas: number[] = [];
  const bloque = fuente.slice(fuente.indexOf('let folioAValidar = null;'), fuente.indexOf('/* ---------- cancelar un apartado'));
  const como = fuente.slice(fuente.indexOf('const COMO_SE_VALIDO ='), fuente.indexOf('\n', fuente.indexOf('const COMO_SE_VALIDO =')));
  const { abrirValidacion } = runInNewContext(`${como}\n${bloque}\n({ abrirValidacion })`, {
    $, JSON, navigator: {}, pedidos: [{ folio: 17, cliente: 'Ana' }], cargarLista: () => { recargas.push(1); },
    decir: (id: string, texto: string, clase = '') => { $(id).textContent = texto; $(id).className = clase; },
    fetch: (ruta: string, opciones: any) => responder(ruta, JSON.parse(opciones.body)),
  });
  const enviar = async () => { await $('form-validar').oyentes.submit({ preventDefault() {} }); await new Promise((ok) => setTimeout(ok, 0)); };
  return { $, abrirValidacion, enviar, recargas };
}
const respuesta = (status: number, cuerpo: object) => async () => ({ ok: status < 400, status, json: async () => cuerpo });

test('«Validar entrega»: el QR (lector o cámara) viaja como qr, la clave tecleada como clave y los 4 dígitos como telefono4; el lector escribe en el campo enfocado', async () => {
  const enviados: { ruta: string; cuerpo: any }[] = [];
  // Como el servidor: «qr» es la forma `EDL-<folio>-<clave>`, no algo que mande la pantalla.
  const v = ventanaValidar(async (ruta, cuerpo) => { enviados.push({ ruta, cuerpo });
    return { ok: true, status: 200, json: async () => ({ ok: true, con: cuerpo.telefono4 ? 'telefono' : cuerpo.clave.startsWith('EDL-') ? 'qr' : 'clave' }) }; });
  v.abrirValidacion(17);
  assert.equal(v.$('dlg-validar').open, true);
  assert.equal(v.$('validar-clave').enfocado, true);
  v.$('validar-clave').value = '  EDL-17-123456 ';   // el lector manda el texto y Enter: el formulario se envía solo
  await v.enviar();
  assert.deepEqual(enviados[0], { ruta: '/api/pedidos/17/validar-entrega', cuerpo: { clave: 'EDL-17-123456' } });   // sin `via`: el servidor no la cree
  assert.equal(v.$('dlg-validar').open, false);
  assert.match(v.$('aviso-lista').textContent, /Entrega de P-17 validada con el QR del ticket/);
  assert.equal(v.recargas.length, 1);
  v.abrirValidacion(17);
  v.$('validar-clave').value = '123456';
  await v.enviar();
  assert.deepEqual(enviados[1].cuerpo, { clave: '123456' });
  v.abrirValidacion(17);
  v.$('validar-telefono').value = '2222';
  await v.enviar();
  assert.deepEqual(enviados[2].cuerpo, { telefono4: '2222' });
  assert.match(v.$('aviso-lista').textContent, /validada con los últimos 4 dígitos del teléfono/);
  // Sin nada escrito no se manda nada.
  v.abrirValidacion(17);
  await v.enviar();
  assert.equal(enviados.length, 3);
  assert.equal(v.$('validar-aviso').className, 'error');
});

test('«Validar entrega»: «No coincide.» deja la ventana abierta para corregir; sin red lo dice y deja reintentar', async () => {
  const mal = ventanaValidar(respuesta(403, { error: 'No coincide.' }));
  mal.abrirValidacion(17);
  mal.$('validar-clave').value = '000000';
  await mal.enviar();
  assert.deepEqual([mal.$('dlg-validar').open, mal.$('validar-aviso').textContent, mal.$('validar-guardar').disabled, mal.recargas.length], [true, 'No coincide.', false, 0]);
  const sinRed = ventanaValidar(async () => { throw new Error('sin red'); });
  sinRed.abrirValidacion(17);
  sinRed.$('validar-telefono').value = '2222';
  await sinRed.enviar();
  assert.deepEqual([sinRed.$('dlg-validar').open, sinRed.$('validar-guardar').disabled], [true, false]);
  assert.match(sinRed.$('validar-aviso').textContent, /Sin red: no se validó/);
});

test('#1161: con un pago reportado por revisar no sale «Cancelar apartado» y sí «Recibir abono» aunque haya vencido; sin reporte, vencido no ofrece abono', () => {
  const reporte = { id: 1, revendedora: 'Ana R.', clave: 'X', monto: 10000 };
  const [conReporte, vencidoConReporte, vencidoReventa, sinReporte] = apartadosEn('2026-11-22T08:00:00-06:00', [
    { vence_en: '2026-11-25T10:00:00-06:00', anticipo: 0, saldo: 0, faltante: 25000, vendedora: 'ana@revende.mx', reporte },
    { vence_en: '2026-11-22T07:00:00-06:00', anticipo: 0, saldo: 0, faltante: 25000, vendedora: 'ana@revende.mx', reporte },
    { vence_en: '2026-11-22T07:00:00-06:00', anticipo: 0, saldo: 0, faltante: 25000, vendedora: 'ana@revende.mx' },
    { vence_en: '2026-11-25T10:00:00-06:00', anticipo: 0, saldo: 0, faltante: 25000, vendedora: 'ana@revende.mx' },
  ]);
  assert.doesNotMatch(conReporte, /data-cancelar=/);
  assert.match(conReporte, /data-registrar="1"/);
  assert.match(conReporte, /data-tipo="abono"/);
  assert.match(vencidoConReporte, /data-tipo="abono"/);
  assert.doesNotMatch(vencidoReventa, /data-tipo="abono"/);
  assert.match(sinReporte, /data-cancelar="4"/);
  // En «Por enviar» tampoco se cancela con el reporte pendiente.
  const l = listas([{ ...tarjeta, folio: 9, entrega: 'envio', anticipo: 0, saldo: 0, faltante: 25000, viernes_envio: null, reporte }], '');
  l.pintarLista();
  assert.doesNotMatch(l.$('lista-envios').innerHTML, /data-cancelar=/);
  assert.match(l.$('lista-envios').innerHTML, /data-registrar="9"/);
});

test('#1161: cancelar un apartado sin nada pagado no promete saldo a favor de $0; el WhatsApp de saldo dice «se canceló» o «venció»', async () => {
  const bloque = fuente.slice(fuente.indexOf("document.querySelector('main').addEventListener('click', (e) => {\n  const boton = e.target.closest('button[data-cancelar]');"),
    fuente.indexOf('/* ---------- piezas y abonos'));
  const abrir = async (saldo: number) => {
    const el: Record<string, any> = {};
    const $ = (id: string) => (el[id] ??= { showModal() {}, close() {}, addEventListener(tipo: string, fn: any) { this[tipo] = fn; }, dataset: {} });
    const avisos: string[] = [];
    let alClic: any;
    runInNewContext(bloque, { document: { querySelector: () => ({ addEventListener: (_: string, fn: any) => { alClic = fn; } }) }, $, Number, pesos: (n: number) => `$${n / 100}`,
      pedidos: [{ folio: 5, cliente: 'Ana', saldo, en_linea: null }], botonOrigen: null, folioACancelar: null, cancelarConSaldo: false,
      fetch: async () => ({ ok: true, json: async () => ({}) }), decir: (_: string, t: string) => avisos.push(t), cargarLista: () => {}, cargarCatalogo: () => {} });
    alClic({ target: { closest: () => ({ dataset: { cancelar: '5' }, focus() {} }) } });
    const texto = el['dlg-cancelar-texto'].textContent;
    await el['dlg-cancelar-si'].click();
    return { texto, aviso: avisos.join() };
  };
  const sinPago = await abrir(0);
  assert.equal(sinPago.texto, 'Las piezas vuelven a la venta. No hay pago registrado.');
  assert.doesNotMatch(sinPago.aviso, /saldo/i);
  const conPago = await abrir(10000);
  assert.match(conPago.texto, /lo pagado \(\$100\) queda como saldo a favor de Ana/);
  assert.match(conPago.aviso, /Saldos a favor/);

  const linea = fuente.split('\n').find((x) => x.startsWith('const mensajeSaldo ='))!;
  const mensajeSaldo = runInNewContext(`${linea}\nmensajeSaldo`, { nombreDe: (p: any) => p.cliente, pesos: (n: number) => `$${n / 100}`, fecha: (s: string) => s.slice(0, 10) });
  const p = { folio: 7, cliente: 'Ana', saldo: 10000, saldo_vence_en: '2030-01-01' };
  assert.match(mensajeSaldo({ ...p, estado: 'cancelado' }), /P-7 se canceló\./);
  assert.doesNotMatch(mensajeSaldo({ ...p, estado: 'cancelado' }), /venció/);
  assert.match(mensajeSaldo({ ...p, estado: 'vencido' }), /P-7 venció\./);
});

test('#1161: «Registrar pago» manda acepta_reporte con el abono; «Recibir abono» no', async () => {
  const enviados: any[] = [];
  const ok = async (_ruta: string, cuerpo: any) => { enviados.push(cuerpo); return { ok: true, status: 200, json: async () => ({ movimiento_id: cuerpo.id, saldo: 100, faltante: 0 }) }; };
  for (const reporte of [{ clave: null, monto: null }, null]) {
    const p = pantalla(new Map(), ok);
    p.abrir(17, 'abono', reporte);
    p.$('mover-forma').value = 'efectivo';
    p.$('mover-importe').value = '50';
    await p.guardar();
  }
  assert.deepEqual(enviados.map((c) => c.acepta_reporte), [true, undefined]);
});

test('#1161: buscar un folio que ya no está en la lista lo pide al servidor y lo muestra de solo lectura con su estado; si no existe, lo dice', async () => {
  const html = new Map<string, any>();
  const $ = (id: string) => { if (!html.has(id)) html.set(id, {}); return html.get(id); };
  const rutas: string[] = [];
  const respuestas: Record<string, any> = {
    '/api/pedidos/120': { ok: true, status: 200, json: async () => ({ pedido: { ...tarjeta, folio: 120, estado: 'vendido', actualizado_en: '2026-11-02T18:00:00.000Z',
      creado_en: '2026-10-30T18:00:00.000Z', lineas: [{ nombre: 'Blusa', cantidad: 1 }], pagos: [{ importe: 10000 }] } }) },
    '/api/pedidos/121': { ok: false, status: 404, json: async () => ({ error: 'El pedido no existe.' }) },
  };
  const bloque = fuente.slice(fuente.indexOf('const vendedoraDe ='), fuente.indexOf("$('actualizar').addEventListener"));
  const pintarLista = runInNewContext(`${bloque}\npintarLista`, {
    $, pedidos: [{ ...tarjeta, folio: 17 }], Date, guardadas: new Map(), escapar: String, pesos: (n: number) => `$${n / 100}`, dia: () => '2026-10-22',
    fecha: (s: string) => s.slice(0, 10), piezasDe: (p: any) => p.lineas.map((l: any) => l.nombre).join(', '), totalDe: () => 25000,
    enlaceWhatsApp: () => '#', mensajeConfirmar: () => '', mensajeRecordar: () => '', mensajeGuia: () => '', mensajeSaldo: () => '', BANCOS: [],
    pagosHtml: (pagos: any[]) => `<ul>${pagos.map((g) => `<li>${g.importe}</li>`).join('')}</ul>`,
    fetch: async (ruta: string) => { rutas.push(ruta); return respuestas[ruta]; },
  });
  const buscar = async (texto: string) => { $('buscar-pedido').value = texto; pintarLista(); await new Promise((r) => setTimeout(r, 0)); return ($('buscado').innerHTML ?? '') as string; };
  assert.equal(await buscar('17'), '');   // está en la lista: no se pide nada
  const vendido = await buscar('P-120');
  assert.match(vendido, /P-120/);
  assert.match(vendido, /<b>Vendido<\/b> desde el 2026-11-02/);
  assert.match(vendido, /Blusa/);
  assert.match(vendido, /<li>10000<\/li>/);
  assert.doesNotMatch(vendido, /<button/);
  await buscar('P-120');   // repintar (cada 60 s) no lo vuelve a pedir
  assert.match(await buscar('p121'), /No existe el pedido P-121\./);
  assert.equal(await buscar('ana'), '');
  assert.deepEqual(rutas, ['/api/pedidos/120', '/api/pedidos/121']);
});

test('#1258: el folio de otra tienda (403) sale con «Recibir abono», sin teléfono', async () => {
  const html = new Map<string, any>();
  const $ = (id: string) => { if (!html.has(id)) html.set(id, {}); return html.get(id); };
  const otro = { ...tarjeta, folio: 30, cliente: 'Rosa', telefono: '', recoge_en_nombre: 'Soledad', faltante: 5000, lineas: [{ nombre: 'Blusa', cantidad: 1 }] };
  const bloque = fuente.slice(fuente.indexOf('const vendedoraDe ='), fuente.indexOf("$('actualizar').addEventListener"));
  const pintarLista = runInNewContext(`${bloque}\npintarLista`, {
    $, pedidos: [], Date, guardadas: new Map(), escapar: String, pesos: (n: number) => `$${n / 100}`, dia: () => '2026-10-22',
    fecha: (s: string) => String(s).slice(0, 10), piezasDe: (p: any) => p.lineas.map((l: any) => l.nombre).join(', '), totalDe: () => 25000,
    fetch: async () => ({ ok: false, status: 403, json: async () => ({ error: 'de otra tienda' }) }),
    paraAbonar: async () => otro,
  });
  $('buscar-pedido').value = 'P-30';
  pintarLista();
  await new Promise((r) => setTimeout(r, 0));
  assert.match($('buscado').innerHTML, /Apartado de otra tienda: se recoge en Soledad\./);
  assert.match($('buscado').innerHTML, /data-mover="30" data-tipo="abono">Recibir abono/);
});
