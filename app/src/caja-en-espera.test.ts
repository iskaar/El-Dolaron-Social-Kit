// node --test src/caja-en-espera.test.ts
// #821: «Venta en espera». Corre el código REAL de caja.html (la puerta, el ticket guardado, el pedido, el socio y el bloque de la espera) contra un DOM y un
// localStorage mínimos. Lo que se cuida: que dos tickets nunca se junten, que nada se cobre ni se aparte, y que al regresar todo se revise otra vez.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as venta from '../public/venta.js';
import { PUERTA } from './prueba-caja.ts';

const fuente = readFileSync('public/caja.html', 'utf8').replace(/\r\n/g, '\n');
const entre = (desde: string, hasta: string) => {
  const a = fuente.indexOf(desde), b = fuente.indexOf(hasta, a + desde.length);
  assert.ok(a >= 0 && b > a, `no se encontró «${desde}» … «${hasta}»`);
  return fuente.slice(a, b);
};
const linea = (desde: string) => entre(desde, '\n');

const PIEZAS = {
  'ED-009001': { id: 'p1', codigo: 'ED-009001', nombre: 'Ventilador', precio: 25000, stock: 1, estado_fisico: 'nuevo' },
  'ED-009002': { id: 'p2', codigo: 'ED-009002', nombre: 'Plancha', precio: 10000, stock: 5, estado_fisico: 'nuevo' },
  SK100: { id: 'p3', codigo: 'SK100', nombre: 'Banda 100', precio: 10000, stock: 40, estado_fisico: 'nuevo' },
} as Record<string, any>;
const renglon = (codigo: string, cantidad = 1, extra: object = {}) =>
  ({ codigo, nombre: PIEZAS[codigo].nombre, precio: PIEZAS[codigo].precio, precio_lista: PIEZAS[codigo].precio, producto_id: PIEZAS[codigo].id, cantidad, ...extra });
const LIBRE = { codigo: 'LIBRE', nombre: 'Sin etiqueta: Bocina', precio: 60000, producto_id: venta.LIBRE_ID, descripcion: 'Bocina', libre: true, cantidad: 1 };
const PEDIDO = { id: 'ped-1', folio: 17, cliente: 'Cliente de prueba', telefono: '', estado: 'apartado', entrega: 'tienda', anticipo: 5000, saldo: 5000, envio: 0,
  saldo_vence_en: '2099-01-01T00:00:00Z', vence_en: '2099-01-01T00:00:00Z', liquidado_en: null, lineas: [{ codigo: 'ED-009003', nombre: 'Licuadora', precio: 30000, cantidad: 1, producto_id: 'p9' }] };
const SOCIO = { id: 'cliente-secreto', numero: 7, nombre: 'Nombre del socio', disponible: 5000, regalo_disponible: 0, maximo: 5000, expira_en: '2099-01-01T00:00:00Z' };

interface Inicio {
  lineas?: any[]; socio?: any; vales?: any[]; codigoSocio?: string; pedido?: any; descuento?: any; idVenta?: string | null; duda?: any; cobrando?: boolean; sinPromo?: boolean;
  catalogo?: Record<string, any>; almacen?: Record<string, string>; pedidos?: 'ok' | 'rechaza' | 'sin-red'; escribir?: () => void;
}

/** Abre la caja. Con `almacen` de otra, es la misma computadora recargada. */
function abrir(op: Inicio = {}) {
  const almacen = op.almacen ?? {};
  const elementos = new Map<string, any>();
  const foco: string[] = [];
  const $ = (id: string) => {
    if (!elementos.has(id)) {
      const e: any = { id, value: '', textContent: '', innerHTML: '', hidden: false, style: {}, dataset: {}, oyentes: {} as Record<string, any[]>,
        addEventListener(t: string, f: any) { (e.oyentes[t] ??= []).push(f); }, focus() { foco.push(id); }, replaceChildren() {} };
      elementos.set(id, e);
    }
    return elementos.get(id);
  };
  const peticiones: string[] = [];
  const ventana: Record<string, any[]> = {};
  const contexto: Record<string, unknown> = {
    ...PUERTA, ...venta, $, dolares: String, escapar: String, pesos: (c: number) => `$${c / 100}`, Promise, Date, Math, Number, JSON, Object, setTimeout: () => 1, clearTimeout() {},
    setInterval: () => 1, clearInterval() {}, navigator: { onLine: true }, location: { reload() {} }, tiendaCaja: 'soledad', Map,
    localStorage: { getItem: (k: string) => almacen[k] ?? null, setItem: (k: string, v: string) => { op.escribir?.(); almacen[k] = v; }, removeItem: (k: string) => { delete almacen[k]; } },
    addEventListener: (t: string, f: any) => { (ventana[t] ??= []).push(f); },
    catalogo: new Map(Object.entries(op.catalogo ?? PIEZAS)), precioHoy: (p: any) => p.precio, preguntarDolarones() {}, codigoDeDigitos: () => null, confirmarReemplazo: async () => true,
    limpiarDatosTransferencia() {}, pintarDescuento() {}, ocultarEnMano() {}, horaDe: () => '10:05', L: op.lineas, INICIO: op,
    fetch: async (ruta: string) => {
      peticiones.push(ruta);
      if (op.pedidos === 'sin-red') throw new TypeError('sin red');
      return op.pedidos === 'rechaza' ? { ok: false, json: async () => ({ error: 'El pedido P-17 ya se entregó.' }) } : { ok: true, json: async () => ({ pedido: PEDIDO }) };
    },
  };
  const caja = runInNewContext(`
    let lineas = [], idVenta = null, creadoEnVenta = null, cobrando = false, folioIncierto = null, cobroIncierto = null, descuento = null, pedidoCargado = null, socio = null, valesCargados = [],
      codigoSocio = '', codigoLlegada = '', usarTodos = false, whatsappCodigo = false, whatsappEnviado = null, busquedaSocio = 0, sinPromo = false, valesPrueba = false;
    function pintar() { guardarTicket(); }
    ${entre('function ticketEnDuda() {', '// Pedido por WhatsApp cargado')}
    ${entre("const CLAVE_TICKET = 'caja-ticket';", 'const descuentoAplicado')}
    const descuentoCerrado = ${linea('const descuentoCerrado = ').slice('const descuentoCerrado = '.length)}
    ${linea('const avisoRojo =')}
    ${entre('function pintarSocio()', "$('buscar-socio').addEventListener")}
    ${entre('async function cargarPedido(', '/** Quita el pedido')}
    if (INICIO.lineas) lineas = L;
    if (INICIO.socio) { socio = INICIO.socio; codigoSocio = INICIO.codigoSocio ?? ''; }
    if (INICIO.vales) valesCargados = INICIO.vales;
    if (INICIO.pedido) pedidoCargado = INICIO.pedido;
    if (INICIO.descuento) descuento = INICIO.descuento;
    if (INICIO.idVenta) idVenta = INICIO.idVenta;
    if (INICIO.duda) cobroIncierto = INICIO.duda;
    cobrando = !!INICIO.cobrando; sinPromo = !!INICIO.sinPromo;
    ${entre('/* ---------- venta en espera (#821)', '/* ---------- fin de la venta en espera (#821)')}
    ({ estado: () => JSON.parse(JSON.stringify({ lineas, idVenta, descuento, pedidoCargado, socio, valesCargados, codigoSocio, sinPromo })),
       escanear: (l) => cambiarTicket(() => { lineas = [...lineas, l]; }), cobrada: () => { lineas = []; pintar(); } })`, contexto);
  return {
    ...caja, $, almacen, peticiones, foco,
    clic: async (id: string) => { for (const f of $(id).oyentes.click) await f(); },
    otraPestana: () => { for (const f of ventana.storage) f({ key: 'caja-ticket-espera' }); },
    aviso: () => $('aviso').textContent as string,
    guardada: () => JSON.parse(almacen['caja-ticket-espera'] ?? 'null'),
  };
}
const codigos = (c: any) => c.estado().lineas.map((l: any) => [l.codigo, l.cantidad, l.precio]);

test('#821 poner en espera vacía el ticket y guarda solo las piezas: ni socio, ni códigos, ni vales, ni folio de venta', async () => {
  const c = abrir({ lineas: [renglon('ED-009001'), renglon('ED-009002', 2), LIBRE], socio: SOCIO, codigoSocio: 'DC-secreto', vales: [{ codigo: 'DP-secreto' }], sinPromo: true });
  assert.equal(c.$('venta-espera').hidden, true);
  await c.clic('poner-espera');
  const e = c.estado();
  assert.deepEqual([e.lineas, e.idVenta, e.descuento, e.pedidoCargado, e.socio, e.valesCargados, e.codigoSocio, e.sinPromo], [[], null, null, null, null, [], '', false]);
  const texto = c.almacen['caja-ticket-espera'];
  for (const secreto of ['secreto', 'Nombre del socio', 'DC-', 'DP-']) assert.ok(!texto.includes(secreto), `guardó ${secreto}`);
  assert.deepEqual(Object.keys(c.guardada()).sort(), ['conSocio', 'guardado', 'lineas', 'pedido', 'piezas', 'sinPromo']);
  assert.equal(c.$('venta-espera').hidden, false);
  assert.equal(c.$('espera-texto').textContent, 'Venta en espera desde las 10:05: 4 piezas');
  assert.deepEqual(c.peticiones, [], 'no le dice nada al servidor: no vende ni aparta');
});

test('#821 sobrevive a recargar: la caja abre con el ticket vacío y el letrero, y al regresar vuelven las piezas', async () => {
  const antes = abrir({ lineas: [renglon('ED-009001'), renglon('ED-009002', 2), LIBRE], sinPromo: true });
  await antes.clic('poner-espera');
  const c = abrir({ almacen: antes.almacen });
  assert.deepEqual(c.estado().lineas, [], 'nunca se carga sola');
  assert.equal(c.$('venta-espera').hidden, false);
  await c.clic('espera-retomar');
  assert.deepEqual(codigos(c), [['ED-009001', 1, 25000], ['ED-009002', 2, 10000], ['LIBRE', 1, 60000]]);
  assert.equal(c.estado().lineas[2].descripcion, 'Bocina', 'la línea sin etiqueta llega completa al cobro');
  assert.equal(c.estado().idVenta, null, 'es otra venta: folio nuevo al cobrar');
  assert.equal(c.estado().sinPromo, true, '«ya usó la promo» sigue valiendo para este cliente');
  assert.equal(c.guardada(), null, 'ya no está en espera: no puede regresar dos veces');
  assert.equal(c.$('venta-espera').hidden, true);
  assert.equal(c.aviso(), 'Se retomó la venta en espera: 4 piezas.');
  await c.clic('espera-retomar');
  assert.equal(codigos(c).length, 3, 'otro toque no la duplica');
});

test('#821 dos tickets nunca se juntan: con piezas, socio, vale, pedido o descuento en pantalla no regresa y los dos quedan intactos', async () => {
  const antes = abrir({ lineas: [renglon('ED-009001')] });
  await antes.clic('poner-espera');
  const espera = antes.almacen['caja-ticket-espera'];
  const casos: Inicio[] = [{ lineas: [renglon('ED-009002')] }, { socio: SOCIO }, { vales: [{ codigo: 'DP-1' }] }, { pedido: { id: 'ped-1', folio: 17, saldo: 5000 } }, { descuento: { id: 'd1', estado: 'pendiente' } }];
  for (const caso of casos) {
    const c = abrir({ ...caso, almacen: { 'caja-ticket-espera': espera } });
    const ticket = c.estado();
    await c.clic('espera-retomar');
    assert.match(c.aviso(), /^Primero cobra o cancela la venta que está en pantalla/);
    assert.deepEqual(c.estado(), ticket);
    assert.equal(c.almacen['caja-ticket-espera'], espera);
  }
});

test('#821 lo que no se puede poner en espera se dice y el ticket sigue igual', async () => {
  const ticket = [renglon('ED-009001')];
  const casos: [string, Inicio, RegExp][] = [
    ['vacío', {}, /^El ticket está vacío/],
    ['ya hay una', { lineas: ticket, almacen: { 'caja-ticket-espera': JSON.stringify(venta.ventaEnEspera({ lineas: [renglon('ED-009002')] } as any)) } }, /^Ya hay una venta en espera/],
    ['cobro en duda', { lineas: ticket, idVenta: 'folio-1', duda: { id: 'folio-1', boton: 'tarjeta', efectivo: 0, cuerpo: { id: 'folio-1' } } }, /^Primero termina el cobro pendiente/],
    ['cobrando', { lineas: ticket, cobrando: true }, /^$/],
    ['descuento aprobado', { lineas: ticket, descuento: { id: 'd1', estado: 'aprobada', monto: 1000 } }, /^Este ticket tiene un descuento/],
    ['descuento pendiente', { lineas: ticket, descuento: { id: 'd1', estado: 'pendiente', monto: 1000 } }, /^Este ticket tiene un descuento/],
    ['caja de mayoreo', { lineas: [{ codigo: 'BU-ABCDE', nombre: 'Caja', precio: 100000, cantidad: 1, caja_mayoreo: 'BU-ABCDE' }] }, /^Una caja de mayoreo no se pone en espera/],
    ['sin memoria', { lineas: ticket, escribir: () => { throw new Error('QuotaExceededError'); } }, /no pudo guardar la venta en espera\. El ticket sigue aquí\./],
  ];
  for (const [nombre, op, aviso] of casos) {
    const c = abrir(op);
    const antes = c.estado(), guardada = c.almacen['caja-ticket-espera'];
    await c.clic('poner-espera');
    assert.match(c.aviso(), aviso, nombre);
    assert.deepEqual(c.estado(), antes, nombre);
    assert.equal(c.almacen['caja-ticket-espera'], guardada, nombre);
  }
});

test('#821 un ticket que ya se intentó cobrar avisa primero (la terminal pudo haber cobrado) y pide un segundo toque', async () => {
  const c = abrir({ lineas: [renglon('ED-009001')], idVenta: 'folio-1' });
  await c.clic('poner-espera');
  assert.match(c.aviso(), /Si la terminal ya cobró o el cliente ya transfirió, no lo pongas en espera/);
  assert.equal(c.guardada(), null);
  await c.clic('poner-espera');
  assert.equal(c.guardada().piezas, 1);
  assert.deepEqual(c.estado().lineas, []);
});

test('#821 al regresar se revisa contra el catálogo de ahora: lo vendido, caducado, sin existencia o «en la mano» no entra y se dice; el precio es el de hoy', async () => {
  const antes = abrir({ lineas: [renglon('ED-009001'), renglon('ED-009002', 3), renglon('SK100', 2, { en_mano: { motivo: 'no_se', esperado: 0 } })] });
  await antes.clic('poner-espera');
  const con = (cambios: Record<string, object>) => Object.fromEntries(Object.entries(PIEZAS).map(([k, p]) => [k, { ...p, ...cambios[k] }]));
  const c = abrir({ almacen: { ...antes.almacen }, catalogo: con({ 'ED-009001': { stock: 0 }, 'ED-009002': { precio: 12000 } }) });
  await c.clic('espera-retomar');
  assert.deepEqual(codigos(c), [['ED-009002', 3, 12000]]);
  assert.equal(c.aviso(), 'Se retomó la venta en espera: 3 piezas. Falta: Ventilador, Banda 100. Escanea otra vez lo que falta y la caja dice por qué. Cambió el precio: Plancha, ahora $120.');
  assert.equal(c.$('aviso').style.color, '#D72B32');
  for (const cambio of [{ estado_fisico: 'caducado' }, { stock: 2 }]) {
    const d = abrir({ almacen: { ...antes.almacen }, catalogo: con({ 'ED-009002': cambio }) });
    await d.clic('espera-retomar');
    assert.deepEqual(codigos(d), [['ED-009001', 1, 25000]], JSON.stringify(cambio));
  }
  // Nada de lo guardado se puede vender: no entra nada y la venta sigue en espera (se borra a propósito).
  const nada = abrir({ almacen: { ...antes.almacen }, catalogo: con({ 'ED-009001': { stock: 0 }, 'ED-009002': { stock: 0 } }) });
  await nada.clic('espera-retomar');
  assert.deepEqual(nada.estado().lineas, []);
  assert.match(nada.aviso(), /^No se pudo retomar la venta en espera\. Escanea otra vez: Ventilador, Plancha, Banda 100\.$/);
  assert.ok(nada.guardada());
  const vacio = abrir({ almacen: { ...antes.almacen }, catalogo: {} });
  await vacio.clic('espera-retomar');
  assert.match(vacio.aviso(), /^El catálogo no ha cargado/);
  assert.ok(vacio.guardada());
});

test('#821 la misma pieza única no regresa si se cobró en esta caja mientras estaba en espera', async () => {
  const c = abrir({ lineas: [renglon('ED-009001'), renglon('ED-009002')], catalogo: { ...PIEZAS, 'ED-009001': { ...PIEZAS['ED-009001'], stock: 1 } } });
  await c.clic('poner-espera');
  c.escanear(renglon('ED-009001'));
  await c.clic('espera-retomar');
  assert.equal(codigos(c).length, 1, 'con el otro ticket abierto no regresa');
  const d = abrir({ almacen: { 'caja-ticket-espera': c.almacen['caja-ticket-espera'] }, catalogo: { ...PIEZAS, 'ED-009001': { ...PIEZAS['ED-009001'], stock: 0 } } });
  await d.clic('espera-retomar');
  assert.deepEqual(codigos(d), [['ED-009002', 1, 10000]]);
});

test('#821 el pedido se vuelve a pedir al servidor; si no lo da, no entra nada y la venta sigue en espera', async () => {
  const lineas = [{ codigo: 'ED-009003', nombre: 'Licuadora', precio: 30000, producto_id: 'p9', cantidad: 1, dePedido: true }, renglon('ED-009002')];
  const antes = abrir({ lineas, pedido: { id: 'ped-1', folio: 17, saldo: 5000 } });
  await antes.clic('poner-espera');
  assert.equal(antes.$('espera-texto').textContent, 'Venta en espera desde las 10:05: 2 piezas y pedido P-17');
  assert.deepEqual(antes.guardada().lineas.map((l: any) => l.codigo), ['ED-009002'], 'las piezas del pedido no se guardan: las dice el servidor');

  const c = abrir({ almacen: { ...antes.almacen } });
  await c.clic('espera-retomar');
  assert.deepEqual(c.peticiones, ['/api/pedidos/17']);
  assert.deepEqual(codigos(c), [['ED-009003', 1, 30000], ['ED-009002', 1, 10000]]);
  assert.deepEqual(c.estado().pedidoCargado, { id: 'ped-1', folio: 17, saldo: 5000 });
  assert.equal(c.guardada(), null);

  for (const [pedidos, motivo] of [['rechaza', 'El pedido P-17 ya se entregó.'], ['sin-red', 'Sin red: no se puede cargar un pedido. Intenta otra vez cuando haya conexión.']] as const) {
    const d = abrir({ almacen: { ...antes.almacen }, pedidos });
    await d.clic('espera-retomar');
    assert.deepEqual([d.estado().lineas, d.estado().pedidoCargado], [[], null]);
    assert.equal(d.aviso(), `${motivo} La venta sigue en espera.`);
    assert.ok(d.guardada());
  }
});

test('#821 recuerda buscar otra vez al socio, porque no se guarda', async () => {
  const antes = abrir({ lineas: [renglon('ED-009002')], socio: SOCIO });
  await antes.clic('poner-espera');
  const c = abrir({ almacen: antes.almacen });
  await c.clic('espera-retomar');
  assert.equal(c.estado().socio, null);
  assert.equal(c.aviso(), 'Se retomó la venta en espera: 1 pieza. Busca otra vez al socio o escanea su vale.');
});

test('#821 borrarla pide dos toques, y si otra pestaña la regresó esta deja de mostrarla', async () => {
  const c = abrir({ lineas: [renglon('ED-009002')] });
  await c.clic('poner-espera');
  await c.clic('espera-borrar');
  assert.ok(c.guardada(), 'el primer toque solo avisa');
  assert.equal(c.$('espera-borrar').textContent, 'Toca otra vez para borrarla');
  await c.clic('espera-borrar');
  assert.equal(c.guardada(), null);
  assert.equal(c.$('venta-espera').hidden, true);

  const d = abrir({ lineas: [renglon('ED-009002')] });
  await d.clic('poner-espera');
  delete d.almacen['caja-ticket-espera'];
  d.otraPestana();
  assert.equal(d.$('venta-espera').hidden, true);
  await d.clic('espera-retomar');
  assert.deepEqual(d.estado().lineas, [], 'no regresa lo que otra pestaña ya regresó');
});

test('#821 lector: los tres botones devuelven el foco a #codigo y el ratón no se los da', async () => {
  const c = abrir({ lineas: [renglon('ED-009002')] });
  for (const id of ['poner-espera', 'espera-borrar', 'espera-retomar']) {
    let evitado = false;
    for (const f of c.$(id).oyentes.mousedown) f({ preventDefault() { evitado = true; } });
    assert.ok(evitado, id);
    c.foco.length = 0;
    await c.clic(id);
    assert.equal(c.foco.at(-1), 'codigo', id);
  }
});

test('#821 leerEspera: lo que no se entiende es «no hay» y un renglón manipulado no entra', () => {
  for (const texto of [null, '', '{', '{}', '[]', '{"guardado":1,"lineas":[]}', '{"guardado":"x","lineas":[{}]}']) assert.equal(venta.leerEspera(texto as any), null, String(texto));
  const r = venta.revisarEspera({ lineas: [{ codigo: 'ED-009002', cantidad: -1, precio: 1 }, { codigo: 'ED-009002', cantidad: 1.5, precio: 1 }, { ...LIBRE, precio: 0 }, { codigo: 'NO-EXISTE', nombre: 'Nada', cantidad: 1, precio: 1 }] } as any,
    new Map(Object.entries(PIEZAS)), (p: any) => p.precio);
  assert.equal(r.entran.length, 0);
  assert.equal(r.fuera.length, 4);
});
