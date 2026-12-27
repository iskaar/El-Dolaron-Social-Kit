// node --test src/caja-botones-cobro.test.ts
// Issue #830: tres botones de cobro (efectivo, tarjeta, transferencia), sin forma por omisión. Reemplaza la ventana «¿Efectivo o tarjeta?» (#260, 17/10).
// Corre el pintar(), el cobrar(), el guardado del ticket y el cableado REALES de public/caja.html contra una pantalla mínima
// (un solo foco, Enter del lector, clic de ratón) sin navegador.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { PUERTA } from './prueba-caja.ts';
import {
  totales, efectivoAlcanza, mixtoValido, saldoCanjeable, pagoConDolarones, dolaronesGanados, anticipoDePedido, transferenciaDe, CLAVE_DESDE, debePreguntarSocio,
  descuentoDe, TOPE_DESCUENTO, huellaTicket, promoInauguracion, TICKET_VIGENTE_MS, maximoCanje, montosRapidos, montoTransferidoRazonable, MINIMO_REGALO, SIN_RED_EN_MANO, ordenEnPantalla, botonDeCobro,
} from '../public/venta.js';
import { textoFaltaDolarones } from '../public/dolarones-faltan.js';   // CRE-01 (#1161): pintar() lo usa junto al total

const fuente = readFileSync('public/caja.html', 'utf8').replace(/\r\n/g, '\n');
const entre = (desde: string, hasta: string) => {
  const i = fuente.indexOf(desde);
  assert.ok(i >= 0, `no está: ${desde}`);
  const j = fuente.indexOf(hasta, i + desde.length);
  assert.ok(j > i, `no está: ${hasta}`);
  return fuente.slice(i, j);
};

const FORMA: Record<string, string> = {
  'cobrar-efectivo': 'efectivo', 'cobrar-tarjeta': 'tarjeta', 'cobrar-transferencia': 'transferencia', 'cobrar-mixto': 'mixto', 'cobrar-sin-dinero': 'sin-dinero',
};
const BOTONES = Object.keys(FORMA);
const DE_DINERO = ['cobrar-efectivo', 'cobrar-tarjeta', 'cobrar-transferencia', 'cobrar-mixto'];
const CAMPOS = new Set(['codigo', 'efectivo', 'socio', 'clave-rastreo', 'monto-transferido']);
const ESCANEO = '7501234567890';

/* ---------- pantalla mínima: un solo foco, como el navegador ---------- */

class Pantalla {
  activo = 'body';
  elementos = new Map<string, Elemento>();
  el(id: string): Elemento {
    if (!this.elementos.has(id)) this.elementos.set(id, new Elemento(id, this));
    return this.elementos.get(id)!;
  }
}
class Elemento {
  id: string;
  p: Pantalla;
  value = '';
  textContent = '';
  innerHTML = '';
  hidden = false;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  oyentes: Record<string, ((e: any) => unknown)[]> = {};
  #disabled = false;
  constructor(id: string, p: Pantalla) { this.id = id; this.p = p; }
  get disabled() { return this.#disabled; }
  // Un elemento que se deshabilita con el foco lo pierde, igual que en el navegador.
  set disabled(v: boolean) { this.#disabled = v; if (v && this.p.activo === this.id) this.p.activo = 'body'; }
  focus() { if (!this.#disabled) this.p.activo = this.id; }
  addEventListener(tipo: string, f: (e: any) => unknown) { (this.oyentes[tipo] ??= []).push(f); }
  async disparar(tipo: string, evento: any = {}) {
    evento.target ??= this;
    for (const f of this.oyentes[tipo] ?? []) await f(evento);
  }
}

interface Opciones {
  efectivo?: string;
  precio?: number;
  remota?: boolean;
  descuento?: unknown;
  respuestaSocio?: string;
  sinCaja?: boolean;
  pedido?: { id: string; folio: number; saldo: number };
  valores?: Record<string, string>;
  datosVisibles?: boolean;                      // el bloque de la transferencia ya está a la vista
  dolarones?: number;                           // Dolarones del ticket (con socio y código de prueba)
  fetch?: (n: number) => Promise<unknown>;      // n = número de petición, desde 1
  almacen?: Record<string, string>;             // localStorage compartido entre «cargas» de la caja
  recargar?: boolean;                           // arranca como una caja recién abierta: el ticket sale del almacén
  enMano?: boolean;                             // #832: el renglón lleva «La tengo en la mano»
  enLinea?: boolean;                            // navigator.onLine (por omisión, sí)
  lineas?: any[];                               // #931: el ticket de la prueba, en el orden de captura
  vales?: unknown[];                            // #933: vales ya cargados en el ticket (con `socio` de vale)
  codigo?: string;                              // #933: código de socio o de vale con el que se cobra
  sinPromo?: boolean;                           // #933: «Ya usó la promo» tocado
  dolaronesReal?: boolean;                      // #933: `dolaronesPedidos` real (lee el campo de Dolarones) en vez del número fijo
  socio?: Record<string, unknown> | null;       // #933: socio ya ligado al ticket (si no, el de `dolarones`)
  caja?: string;                                // #933: la caja que muestra el selector (cambia entre el intento y el reintento)
  promoRestantes?: number;                      // #933: cupo de la promo al armar (por omisión 5)
  promo?: boolean;                              // #933: promoActual/totalNeto REALES, con una promo vigente que se puede apagar a mitad de la duda
}

const respuestaOk = async () => ({ ok: true, status: 201, json: async () => ({ id: 'x', ganados: 0, vale_emitido: null, saldo_pedido: 0 }) });
const sinRed = async () => { throw new Error('sin red'); };
const rechazo = (error: string, status = 409) => async () => ({ ok: false, status, json: async () => ({ error }) });

function armar(op: Opciones = {}) {
  const p = new Pantalla();
  const enviadas: any[] = [];
  const guardadas: unknown[] = [];
  const preguntas: number[] = [];
  const cajones: number[] = [];
  const impresos: any[][] = [];                // lo que se manda a imprimir: (venta, lineas)
  const crudas: string[] = [];                 // el cuerpo de cada petición, tal cual salió (#933: el reintento debe ser idéntico byte a byte)
  const vivo = { caja: op.sinCaja ? '' : op.caja ?? 'Caja 1', remota: !!op.remota };   // lo que la pantalla dice AHORA y puede cambiar entre intentos
  const almacen = op.almacen ?? {};
  const $ = (id: string) => p.el(id);
  $('efectivo').value = op.efectivo ?? '300';
  $('imprimir-en').value = 'Caja 2';
  $('datos-transferencia').hidden = !op.datosVisibles;
  $('cobrar-sin-dinero').hidden = true;
  for (const [id, valor] of Object.entries(op.valores ?? {})) $(id).value = valor;
  for (const id of BOTONES) $(id).dataset.forma = FORMA[id];
  const socio = op.socio !== undefined ? op.socio : op.dolarones
    ? { id: 's1', numero: 7, disponible: 500000, regalo_disponible: 0, maximo: 500000, expira_en: '2099-01-01T00:00:00Z', vale: false } : null;
  let n = 0;
  const contexto: Record<string, any> = {
    crypto, Date, JSON, ordenEnPantalla, $, AbortSignal, Object, Math, Number, String, vistos: [] as unknown[], totales, efectivoAlcanza, mixtoValido, saldoCanjeable, pagoConDolarones, dolaronesGanados,
    anticipoDePedido, transferenciaDe, CLAVE_DESDE, debePreguntarSocio, descuentoDe, TOPE_DESCUENTO, maximoCanje, montosRapidos, montoTransferidoRazonable,
    MINIMO_REGALO, textoFaltaDolarones, ...PUERTA, addEventListener() {}, location: { reload() {} }, navigator: { onLine: op.enLinea ?? true }, window: { open() {} }, ocultarEnMano() {}, SIN_RED_EN_MANO,
    localStorage: { getItem: (k: string) => almacen[k] ?? null, setItem: (k: string, v: string) => { almacen[k] = v; } },
    document: { querySelectorAll: (s: string) => (s === '#botones-cobro button' ? BOTONES.map($) : []), createElement: () => ({ style: {}, textContent: '' }) },
    lineas: op.recargar ? [] : op.lineas ?? [{ producto_id: 'p1', codigo: 'ED-000001', nombre: 'Ventilador', precio: op.precio ?? 30000, cantidad: 1, ...(op.enMano ? { en_mano: { motivo: 'no_se', esperado: 0 } } : {}) }],
    errorImpresora: () => 'no conectada', enPractica: () => false, socio, valesCargados: op.vales ?? [], catalogo: new Map(), pedidoCargado: op.recargar ? null : op.pedido ?? null,
    descuento: op.descuento ? { huella: huellaTicket([{ producto_id: 'p1', cantidad: 1 }], op.precio ?? 30000), ...op.descuento } : null,
    huellaTicket, TICKET_VIGENTE_MS, quitarDescuentoEnServidor() {}, descuentoCerrado: () => false, revisarVencimientoDescuento: () => false,
    preguntarSocio: async () => { preguntas.push(1); return op.respuestaSocio ?? 'cobrar'; }, abrirAlta() {},
    impresionRemota: () => vivo.remota, cajaActual: () => vivo.caja, quienCobra: () => 'ana@prueba.mx', ...(op.dolaronesReal ? {} : { dolaronesPedidos: () => op.dolarones ?? 0 }),
    descuentoAplicado: () => 0, promoActual: () => 0, totalNeto: () => op.precio ?? 30000, pintarDescuento() {}, promoAgotada() {},
    pintarPromoCupo() {}, revisarCancelarArmado() {}, pintarTopeDescuento() {}, pintarImpresionRemota() {}, escapar: String, pesos: String, dolares: String,
    quitarSocio() {}, sincronizar() {}, refrescarMeta() {}, cargarCatalogo() {}, pintarImpresora() {}, promoConfig: null,
    abrirCajon: async () => { cajones.push(1); return true; }, imprimirTicket: async (...args: any[]) => { impresos.push(args); return true; },
    store: async (almacenIdb: string, _m: string, fn: any) => fn({ put(v: unknown) { if (almacenIdb === 'ventas') guardadas.push(v); } }),
    fetch: async (_ruta: string, o: any) => { crudas.push(o.body); enviadas.push(JSON.parse(o.body)); n++; return (op.fetch ?? respuestaOk)(n); },
  };
  const avisoRojo = fuente.slice(fuente.indexOf('const avisoRojo ='), fuente.indexOf('\n', fuente.indexOf('const avisoRojo =')));
  if (op.promo) {
    for (const k of ['promoActual', 'totalNeto']) delete contexto[k];
    contexto.promoInauguracion = promoInauguracion;
    contexto.promoConfig = { desde: '2020-01-01T00:00:00Z', hasta: '2099-01-01T00:00:00Z', restantes: op.promoRestantes ?? 5 };
  }
  const promoReal = op.promo ? entre('const promoActual =', 'function pintarDescuento(') : '';
  const falla = entre('function textoFalla(', '/**\n * Escribir o escanear P-17');
  const conDolarones = entre('async function cobrarConDolarones(', '/* ---------- pedidos por WhatsApp');
  const conPedido = entre('async function cobrarConPedido(', '/* ---------- cobro: primero');
  const errorClave = entre('function errorClave(', "for (const id of ['clave-rastreo'");
  const exigirCaja = entre('function exigirCaja() {', '/* ---------- almacen local');
  const pintar = entre('function pintar() {', 'function buscarPieza(');
  const guardado = entre("const CLAVE_TICKET = 'caja-ticket';", 'const descuentoAplicado');
  const cobro = entre('async function cobrar(', 'let sincronizando = false;');
  const cableado = entre('/* ---------- botones de cobro (#830) ---------- */', '// Para cambiar billetes sin cobrar nada.');
  const rutinas = runInNewContext(`let idVenta = null, creadoEnVenta = null, cobrando = false, folioIncierto = null, cobroIncierto = null,
      usarTodos = false, whatsappCodigo = false, whatsappEnviado = null, sinPromo = ${!!op.sinPromo}, codigoSocio = ${JSON.stringify(op.codigo ?? (op.dolarones ? 'DC-x' : ''))};
    ${op.dolaronesReal ? entre('function dolaronesPedidos()', '/* ---------- descuentos con') : ''}
    ${promoReal}
    ${pintar}\n${guardado}\n${avisoRojo}\n${falla}\n${conDolarones}\n${conPedido}\n${errorClave}\n${exigirCaja}\n${cobro}\n${cableado}
    ({ pintar, estado: () => ({ idVenta, folioIncierto, cobroIncierto }), venta: () => JSON.parse(JSON.stringify({ socio, codigoSocio, valesCargados, sinPromo, usarTodos })) })`, contexto);
  rutinas.pintar();                                          // como al abrir la caja

  return {
    p, $, enviadas, crudas, vivo, guardadas, cajones, almacen, contexto, rutinas, preguntas, impresos,
    venta: () => rutinas.venta() as { socio: any; codigoSocio: string; valesCargados: any[]; sinPromo: boolean; usarTodos: boolean },
    estado: () => rutinas.estado() as { idVenta: string | null; folioIncierto: string | null; cobroIncierto: any },
    habilitados: () => BOTONES.filter((id) => !$(id).disabled),
    /** Un clic de ratón: el navegador enfoca el botón (si está habilitado) y solo entonces corre el manejador. */
    clic: async (id: string) => { if ($(id).disabled) return; $(id).focus(); await $(id).disparar('click'); },
    /** Lo que hace el lector: escribe en lo que tenga el foco y manda Enter; el navegador pulsa un botón con foco si nadie cancela el Enter. */
    escanear: async (texto = ESCANEO) => {
      for (const letra of texto) {
        const el = p.elementos.get(p.activo);
        if (el && CAMPOS.has(el.id)) { el.value += letra; await el.disparar('input'); }
      }
      const el = p.elementos.get(p.activo);
      if (!el) return;
      const enter = { key: 'Enter', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      await el.disparar('keydown', enter);
      if (!enter.defaultPrevented && BOTONES.includes(el.id)) await el.disparar('click');
    },
  };
}

const respiro = () => new Promise((r) => setTimeout(r, 0));

/* ---------- seguridad del lector: tras cada salida, un escaneo no cobra ---------- */

test('#830 lector: tras cobrar, el foco queda en #codigo y un escaneo no cobra otra vez ni cae en un botón', async () => {
  const c = armar();
  await c.clic('cobrar-efectivo');
  assert.equal(c.enviadas.length, 1);
  assert.equal(c.p.activo, 'codigo');
  await c.escanear();
  assert.equal(c.enviadas.length, 1, 'el escaneo posterior no cobra');
  assert.equal(c.$('codigo').value, ESCANEO, 'lo escaneado cae en #codigo');
});

test('#830 lector: «Escribe cuánto te dio el cliente» deja el foco en #codigo: lo que escanee el lector NO se vuelve el efectivo recibido', async () => {
  for (const efectivo of ['', '0']) {
    const c = armar({ efectivo });
    await c.clic('cobrar-efectivo');
    assert.match(c.$('aviso').textContent, /^Escribe cuánto te dio el cliente: toca «Exacto», un billete o escríbelo en «Efectivo recibido»\.$/);
    assert.equal(c.p.activo, 'codigo');
    await c.escanear();
    assert.equal(c.$('codigo').value, ESCANEO, 'el escaneo cae en #codigo');
    assert.equal(c.$('efectivo').value, efectivo, '#efectivo no recibió ni un dígito');
    assert.equal(c.enviadas.length, 0);
  }
});

const SALIDAS: [string, Opciones, string, RegExp, string][] = [
  ['efectivo vacío', { efectivo: '' }, 'cobrar-efectivo', /^Escribe cuánto te dio el cliente/, 'codigo'],
  ['efectivo insuficiente', { efectivo: '100' }, 'cobrar-efectivo', /^Faltan/, 'codigo'],
  ['efectivo en el celular con impresión remota', { remota: true }, 'cobrar-efectivo', /En el celular sólo tarjeta o transferencia/, 'codigo'],
  ['descuento esperando a gerencia', { descuento: { estado: 'pendiente', tipo: 'monto', subtotal: 30000, monto: 1000 } }, 'cobrar-tarjeta', /esperando a gerencia/, 'codigo'],
  ['ventana de socio: «Es socio: buscarlo»', { respuestaSocio: 'buscar' }, 'cobrar-tarjeta', /^$/, 'socio'],
  ['ventana de socio: «Darlo de alta»', { respuestaSocio: 'alta' }, 'cobrar-tarjeta', /^$/, 'socio'],
  ['ventana de socio: cerrada con Enter o Escape', { respuestaSocio: '' }, 'cobrar-tarjeta', /^$/, 'socio'],
  ['transferencia: el primer clic solo muestra los datos', {}, 'cobrar-transferencia', /Llena la clave, el monto y el banco/, 'codigo'],
  ['el servidor rechaza la venta', { fetch: rechazo('No hay existencia suficiente para completar la venta.') }, 'cobrar-tarjeta', /No hay existencia suficiente/, 'codigo'],
];
test('#830 lector: tras cada salida del cobro que no cobra, el foco está en #codigo (o en el campo de la ventana a la que se vuelve) y un escaneo no cobra', async () => {
  for (const [nombre, op, boton, aviso, foco] of SALIDAS) {
    const c = armar(op);
    await c.clic(boton);
    const antes = c.enviadas.length;                       // el rechazo del servidor sí llegó a pedir; lo demás ni eso
    assert.ok(antes <= (nombre.startsWith('el servidor') ? 1 : 0), `${nombre}: ${antes} peticiones`);
    assert.equal(c.guardadas.length, 0, nombre);
    assert.match(c.$('aviso').textContent, aviso, nombre);
    assert.equal(c.p.activo, foco, `${nombre}: foco`);
    assert.ok(!BOTONES.includes(c.p.activo), `${nombre}: ningún botón de cobro conserva el foco`);
    const campos = ['clave-rastreo', 'monto-transferido', 'efectivo'].map((id) => c.$(id).value);
    await c.escanear();
    assert.equal(c.enviadas.length, antes, `${nombre}: el escaneo no cobra`);
    assert.equal(c.guardadas.length, 0, nombre);
    if (foco === 'codigo') assert.deepEqual(['clave-rastreo', 'monto-transferido', 'efectivo'].map((id) => c.$(id).value), campos, `${nombre}: el escaneo no tocó ningún campo de pago`);
    assert.equal(c.$(boton).disabled, false, `${nombre}: el botón queda disponible para otro clic`);
  }
});

test('#830 lector: sin caja elegida, el foco que deja la caja real (exigirCaja) no cobra con un escaneo', async () => {
  const c = armar({ sinCaja: true });
  await c.clic('cobrar-tarjeta');
  assert.match(c.$('aviso').textContent, /Elige arriba qué caja es esta computadora/);
  assert.equal(c.p.activo, 'caja-nombre', 'exigirCaja lleva el foco al selector de caja');
  await c.escanear();
  assert.equal(c.enviadas.length, 0);
  assert.equal(c.guardadas.length, 0);
  assert.equal(c.$('efectivo').value, '300', 'ni siquiera el campo de efectivo cambió');
});

test('#830 transferencia ≥ $300: el primer clic solo muestra los datos y deja el foco en #codigo; un error real lleva al campo que falló', async () => {
  const c = armar();
  await c.clic('cobrar-transferencia');
  assert.equal(c.$('datos-transferencia').hidden, false);
  assert.equal(c.p.activo, 'codigo', 'una pieza escaneada no puede volverse clave o monto');
  await c.escanear();
  assert.equal(c.$('clave-rastreo').value, '');
  assert.equal(c.$('monto-transferido').value, '');
  assert.equal(c.enviadas.length, 0);

  const clave = armar({ datosVisibles: true });
  await clave.clic('cobrar-transferencia');
  assert.match(clave.$('clave-error').textContent, /Escribe la clave de rastreo/);
  assert.equal(clave.p.activo, 'clave-rastreo');
  const banco = armar({ datosVisibles: true, valores: { 'clave-rastreo': 'EJEMPLO123456', 'monto-transferido': '300' } });
  await banco.clic('cobrar-transferencia');
  assert.match(banco.$('clave-error').textContent, /Elige el banco/);
  assert.equal(banco.p.activo, 'banco-emisor');
  for (const x of [clave, banco]) { await x.escanear(); assert.equal(x.enviadas.length, 0); }
});

test('#830 transferencia: un monto de más de $5,000 sobre lo que se debe (un código escaneado en «Monto») no cobra; $5,000 de más sí', async () => {
  const datos = { 'clave-rastreo': 'EJEMPLO123456', 'banco-emisor': '40012' };
  const absurdo = armar({ datosVisibles: true, valores: { ...datos, 'monto-transferido': ESCANEO } });
  await absurdo.clic('cobrar-transferencia');
  assert.equal(absurdo.$('clave-error').textContent, 'Revisa el monto del comprobante.');
  assert.equal(absurdo.p.activo, 'monto-transferido');
  assert.equal(absurdo.enviadas.length, 0);
  const justo = armar({ datosVisibles: true, valores: { ...datos, 'monto-transferido': '5300' } });
  await justo.clic('cobrar-transferencia');
  assert.equal(justo.enviadas.length, 1);
  assert.equal(justo.enviadas[0].monto_transferido, 530000);
});

test('#830 transferencia: con los datos escondidos el clic solo los muestra aunque queden valores de antes que pasarían; se limpian con el ticket', async () => {
  const viejos = { 'clave-rastreo': 'EJEMPLO123456', 'monto-transferido': '300', 'banco-emisor': '40012' };
  const c = armar({ valores: viejos });                    // quedaron de otra venta y el bloque está escondido
  await c.clic('cobrar-transferencia');
  assert.equal(c.enviadas.length, 0, 'no cobra con datos que nadie vio');
  assert.equal(c.$('datos-transferencia').hidden, false);
  await c.clic('cobrar-transferencia');                    // ya a la vista: el segundo clic sí cobra
  assert.equal(c.enviadas.length, 1);
  assert.equal(c.enviadas[0].clave_rastreo, 'EJEMPLO123456');

  // Otra forma que se completa limpia lo de la transferencia; también un ticket que se queda vacío.
  const otra = armar({ valores: viejos, datosVisibles: true });
  await otra.clic('cobrar-tarjeta');
  assert.equal(otra.enviadas.length, 1);
  for (const id of Object.keys(viejos)) assert.equal(otra.$(id).value, '', id);
  const vacio = armar({ valores: viejos, datosVisibles: true });
  vacio.contexto.lineas = [];
  vacio.rutinas.pintar();
  for (const id of Object.keys(viejos)) assert.equal(vacio.$(id).value, '', `ticket vacío: ${id}`);
});

test('#830 lector: Enter con el foco en un botón de cobro o en un rápido no cobra (el peor caso: un Tab o un clic que dejó el foco ahí)', async () => {
  for (const id of BOTONES) {
    const c = armar({ pedido: { id: 'ped-1', folio: 17, saldo: 30000 } });
    c.$(id).focus();
    assert.equal(c.p.activo, id);
    await c.escanear();
    assert.equal(c.enviadas.length, 0, id);
    assert.equal(c.guardadas.length, 0, id);
  }
  const rapido = armar({ efectivo: '' });
  const enter = { key: 'Enter', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, target: { dataset: { centavos: '50000' } } };
  await rapido.$('rapidos').disparar('keydown', enter);
  assert.equal(enter.defaultPrevented, true, 'el Enter no activa un botón rápido');
  // El control: sin ese freno, el mismo Enter sí cobraría; el clic (o Espacio) sigue funcionando.
  const control = armar();
  await control.clic('cobrar-efectivo');
  assert.equal(control.enviadas.length, 1);
});

test('#830 lector: Enter dentro de «Efectivo recibido» no cobra, no cambia el monto y manda el foco a #codigo', async () => {
  const c = armar({ efectivo: '350' });
  c.$('efectivo').focus();
  const enter = { key: 'Enter', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  await c.$('efectivo').disparar('keydown', enter);
  assert.equal(c.p.activo, 'codigo');
  assert.equal(c.$('efectivo').value, '350');
  assert.equal(c.enviadas.length, 0);
  await c.escanear();
  assert.equal(c.$('efectivo').value, '350', 'el siguiente escaneo ya no cae en el efectivo');
  assert.equal(c.enviadas.length, 0);
});

test('#830 no hay cobro sin un clic en un botón de cobro: ni teclear el efectivo, ni la forma, ni un valor desconocido', async () => {
  const c = armar({ efectivo: '' });
  c.$('efectivo').value = '300';
  await c.$('efectivo').disparar('input');                 // escribir lo que dieron no elige nada ni cobra
  assert.equal(c.enviadas.length, 0);
  assert.equal(c.guardadas.length, 0);
  // cobrar() solo acepta las formas de los botones: cualquier otra cosa no cobra.
  const rara = armar();
  const boton = rara.$('cobrar-efectivo');
  for (const forma of [undefined, '', 'Efectivo', 'cheque']) {
    boton.dataset.forma = forma as string;
    await boton.disparar('click');
  }
  assert.equal(rara.enviadas.length, 0);
  assert.equal(rara.guardadas.length, 0);
  assert.equal(rara.$('efectivo').value, '300', 'sin forma no se toca nada');
  // Ningún rastro del selector, de la ventana ni de un único «Cobrar»; solo una llamada a cobrar() y es la del clic.
  assert.doesNotMatch(fuente, /id="forma"|\$\('forma'\)|dlg-forma|preguntarForma|formaElegida|id="cobrar"|\$\('cobrar'\)/);
  const codigo = fuente.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.deepEqual(codigo.match(/(?<!function )\bcobrar\(/g), ['cobrar('], 'cobrar() solo se llama desde el clic de un botón de cobro');
  assert.match(codigo, /boton\.addEventListener\('click', \(\) => cobrar\(boton\.dataset\.forma\)\)/);
});

/* ---------- cada botón es la elección y el cobro ---------- */

test('#830 tarjeta: un clic cobra con tarjeta, no manda efectivo y borra lo que hubiera en «Efectivo recibido»', async () => {
  const c = armar({ efectivo: '300' });
  await c.clic('cobrar-tarjeta');
  assert.equal(c.enviadas.length, 1);
  assert.equal(c.enviadas[0].forma_pago, 'tarjeta');
  assert.equal(c.enviadas[0].efectivo, 0);
  assert.equal(c.$('efectivo').value, '');
  // Aunque el cobro no se complete, tocar tarjeta ya borró el efectivo: manda la elección explícita.
  const pendiente = armar({ efectivo: '300', descuento: { estado: 'pendiente', tipo: 'monto', subtotal: 30000, monto: 1000 } });
  await pendiente.clic('cobrar-tarjeta');
  assert.equal(pendiente.enviadas.length, 0);
  assert.equal(pendiente.$('efectivo').value, '');
});

/* ---------- «Mixto» (#956): parte en efectivo y el resto con tarjeta ---------- */

test('#956 mixto: con menos efectivo que el total manda forma «mixto» y esa parte, abre el cajón y dice las dos partes', async () => {
  const c = armar({ efectivo: '100' });                    // $300 por cobrar: $100 en efectivo y $200 en la terminal
  await c.clic('cobrar-mixto');
  assert.equal(c.enviadas.length, 1);
  assert.equal(c.enviadas[0].forma_pago, 'mixto');
  assert.equal(c.enviadas[0].efectivo, 10000);
  await respiro();
  assert.equal(c.cajones.length, 1, 'hay efectivo de por medio: el cajón se abre');
  assert.equal(c.$('aviso').textContent, 'Cobrado. Efectivo 10000 · tarjeta 20000');
  assert.equal(c.impresos.length, 1);
  assert.equal(c.impresos[0][0].forma_pago, 'mixto', 'el ticket impreso lleva las dos partes');
  assert.equal(c.impresos[0][0].efectivo, 10000);
  assert.equal(c.p.activo, 'codigo');
  // El anticipo sale del total antes de repartir: con $100 de anticipo quedan $200 por cobrar.
  const pedido = armar({ efectivo: '50', pedido: PEDIDO_PARCIAL });
  await pedido.clic('cobrar-mixto');
  assert.equal(pedido.enviadas[0].efectivo, 5000);
  assert.match(pedido.$('aviso').textContent, /^Cobrado\. Efectivo 5000 · tarjeta 15000/);
});

test('#956 mixto: sin efectivo o con efectivo igual o mayor al total no cobra y dice qué escribir', async () => {
  for (const efectivo of ['', '300', '500']) {
    const c = armar({ efectivo });
    await c.clic('cobrar-mixto');
    assert.equal(c.enviadas.length, 0, `efectivo «${efectivo}»`);
    assert.equal(c.guardadas.length, 0);
    assert.equal(c.cajones.length, 0);
    assert.equal(c.$('aviso').textContent, 'Para «Mixto» escribe en «Efectivo recibido» lo que el cliente da en efectivo (menos que el total) y cobra el resto en la terminal.');
    assert.equal(c.$('aviso').style.color, '#D72B32');
    assert.equal(c.p.activo, 'codigo', 'el lector sigue en su campo: un escaneo no cae en el efectivo');
    assert.equal(c.$('efectivo').value, efectivo, 'no se borra lo escrito');
    assert.equal(c.estado().idVenta, null, 'un cobro que no sale no gasta el folio');
  }
  assert.equal(mixtoValido({ total: 30000, efectivo: 30000 }), false);
});

test('#956 mixto: conserva «Efectivo recibido» (Tarjeta lo borra)', async () => {
  const rechazada = armar({ efectivo: '100', fetch: rechazo('No hay existencia suficiente para completar la venta.') });
  await rechazada.clic('cobrar-mixto');
  assert.equal(rechazada.enviadas.length, 1);
  assert.equal(rechazada.$('efectivo').value, '100', 'Mixto no borra el efectivo');
  const tarjeta = armar({ efectivo: '100', fetch: rechazo('No hay existencia suficiente para completar la venta.') });
  await tarjeta.clic('cobrar-tarjeta');
  assert.equal(tarjeta.enviadas[0].forma_pago, 'tarjeta');
  assert.equal(tarjeta.enviadas[0].efectivo, 0);
  assert.equal(tarjeta.$('efectivo').value, '', 'Tarjeta sí lo borra');
});

test('#956 mixto: un rechazo del servidor dice que la parte en tarjeta ya se cobró en la terminal', async () => {
  const c = armar({ efectivo: '100', fetch: rechazo('No hay existencia suficiente para completar la venta.') });
  await c.clic('cobrar-mixto');
  assert.match(c.$('aviso').textContent, /^No hay existencia suficiente.* Si la terminal ya cobró 20000 de la parte en tarjeta, no vuelvas a cobrar en la terminal\. Corrige el ticket/);
  assert.equal(c.cajones.length, 0);
});

test('#956 mixto: sin red se encola igual que otra venta, con su forma y su efectivo, y el ticket impreso lleva las dos partes', async () => {
  const c = armar({ efectivo: '100', fetch: sinRed });
  await c.clic('cobrar-mixto');
  assert.equal(c.guardadas.length, 1);
  assert.equal((c.guardadas[0] as any).forma_pago, 'mixto');
  assert.equal((c.guardadas[0] as any).efectivo, 10000);
  assert.equal((c.guardadas[0] as any).sin_red, true);
  assert.equal((c.guardadas[0] as any).cajero, 'ana@prueba.mx');   // #942: la cola guarda quién cobró
  assert.equal(c.cajones.length, 1);
  assert.equal(c.impresos[0][0].forma_pago, 'mixto');
  assert.match(c.$('aviso').textContent, /^Cobrado\. Efectivo 10000 · tarjeta 20000/);
});

test('#956 mixto: en el celular (otra caja) no se cobra y lo dice', async () => {
  const c = armar({ efectivo: '100', remota: true });
  await c.$('cobrar-mixto').disparar('click');
  assert.equal(c.enviadas.length, 0);
  assert.equal(c.$('aviso').textContent, 'En el celular sólo tarjeta o transferencia');
});

test('#956 mixto: «Faltan» ofrece «Mixto» y el botón se habilita como los demás', async () => {
  const c = armar({ efectivo: '100' });
  assert.match(c.$('cambio').textContent, /^Faltan 20000 · «Mixto» cobra el resto con tarjeta$/);
  assert.equal(c.$('cobrar-mixto').disabled, false);
  assert.match(fuente, /<button id="cobrar-mixto" type="button" data-forma="mixto" aria-label="[^"]+" disabled>Mixto<\/button>/);
  const vacio = armar();
  vacio.contexto.lineas = [];
  vacio.rutinas.pintar();
  assert.equal(vacio.$('cobrar-mixto').disabled, true, 'sin piezas no hay nada que cobrar');
});

test('#830 efectivo: cobra solo con el monto recibido; el cambio sale de lo escrito y vacío ya no es «exacto»', async () => {
  const vacio = armar({ efectivo: '' });
  await vacio.clic('cobrar-efectivo');
  assert.equal(vacio.enviadas.length, 0);
  const exacto = armar({ efectivo: '300' });
  await exacto.clic('cobrar-efectivo');
  assert.equal(exacto.enviadas[0].forma_pago, 'efectivo');
  assert.equal(exacto.enviadas[0].efectivo, 30000);
  assert.match(exacto.$('aviso').textContent, /^Cobrado\./);
  assert.equal(exacto.cajones.length, 1, 'efectivo recibido: el cajón se abre');
  const billete = armar({ efectivo: '500' });
  await billete.clic('cobrar-efectivo');
  assert.equal(billete.enviadas[0].efectivo, 50000);
  assert.match(billete.$('aviso').textContent, /^Cobrado\. Cambio 20000/);
});

test('#830 transferencia: bajo $300 un clic cobra; desde $300 el primer clic muestra los datos y con datos válidos el segundo cobra, sin efectivo', async () => {
  const baja = armar({ precio: 29999, efectivo: '300' });
  await baja.clic('cobrar-transferencia');
  assert.equal(baja.enviadas.length, 1);
  assert.equal(baja.enviadas[0].forma_pago, 'transferencia');
  assert.equal(baja.enviadas[0].efectivo, 0);
  assert.equal(baja.enviadas[0].clave_rastreo, undefined);
  assert.equal(baja.$('efectivo').value, '');
  assert.equal(baja.cajones.length, 0, 'sin efectivo no se abre el cajón');

  const c = armar({ efectivo: '300' });
  await c.clic('cobrar-transferencia');
  assert.equal(c.enviadas.length, 0, 'sin datos no cobra');
  assert.equal(c.$('efectivo').value, '', 'transferencia también borra el efectivo escrito');
  c.$('clave-rastreo').value = ' ejemplo 123456 ';
  c.$('monto-transferido').value = '300';
  c.$('banco-emisor').value = '40012';
  await c.clic('cobrar-transferencia');
  assert.equal(c.enviadas.length, 1);
  assert.equal(c.enviadas[0].forma_pago, 'transferencia');
  assert.equal(c.enviadas[0].clave_rastreo, 'EJEMPLO123456');
  assert.equal(c.enviadas[0].monto_transferido, 30000);
  assert.equal(c.p.activo, 'codigo');
});

test('#830 rápidos: «Exacto» y los billetes solo llenan el campo, devuelven el foco al lector y no cobran', async () => {
  const c = armar({ efectivo: '' });
  await c.$('rapidos').disparar('click', { target: { dataset: { centavos: '50000' } } });
  assert.equal(c.$('efectivo').value, '500');
  assert.equal(c.p.activo, 'codigo');
  assert.equal(c.enviadas.length, 0);
  await c.escanear();
  assert.equal(c.enviadas.length, 0);
  await c.$('rapidos').disparar('click', { target: { dataset: {} } });   // el hueco entre botones no hace nada
  assert.equal(c.$('efectivo').value, '500');
  await c.clic('cobrar-efectivo');                                       // cobra el botón de cobro, con lo que quedó en el campo
  assert.equal(c.enviadas[0].efectivo, 50000);
});

/* ---------- nada por pagar en dinero ---------- */

const TODO_CUBIERTO = { id: 'ped-1', folio: 17, saldo: 30000 };
test('#830 nada por pagar en dinero (Dolarones, vale o pedido lo cubren): un solo botón cierra la venta como siempre, sin abrir el cajón', async () => {
  const c = armar({ pedido: TODO_CUBIERTO, efectivo: '' });
  await c.clic('cobrar-sin-dinero');
  assert.equal(c.enviadas.length, 1);
  assert.equal(c.enviadas[0].forma_pago, 'efectivo', 'igual que hoy: sin dinero de por medio se registra efectivo en cero');
  assert.equal(c.enviadas[0].efectivo, 0);
  assert.equal(c.enviadas[0].anticipo, 30000);
  await respiro();
  assert.equal(c.cajones.length, 0, 'sin efectivo recibido no se abre el cajón');
  const celular = armar({ pedido: TODO_CUBIERTO, efectivo: '', remota: true });
  await celular.clic('cobrar-sin-dinero');
  assert.equal(celular.enviadas[0].forma_pago, 'tarjeta', 'en el celular nunca efectivo, igual que hoy');
  assert.equal(celular.enviadas[0].imprimir_en, 'Caja 2');
});

test('#830 «Cobrar: ya está pagado» con dinero por cobrar no cobra y lo dice', async () => {
  const c = armar();
  await c.$('cobrar-sin-dinero').disparar('click');         // el botón está escondido; aun así llegara
  assert.match(c.$('aviso').textContent, /Todavía queda dinero por cobrar: toca «Efectivo», «Tarjeta» o «Transferencia»\./);
  assert.equal(c.$('aviso').style.color, '#D72B32');
  assert.equal(c.enviadas.length, 0);
  assert.equal(c.p.activo, 'codigo');
});

/* ---------- pintar(): qué botones hay y cuáles se pueden tocar ---------- */

test('#830 pintar: ticket vacío, con dinero por cobrar, todo cubierto y cobrando; solo se ve y se habilita lo que corresponde', async () => {
  const vacio = armar();
  vacio.contexto.lineas = [];
  vacio.rutinas.pintar();
  assert.deepEqual(vacio.habilitados(), [], 'sin piezas no hay nada que cobrar');
  assert.equal(vacio.$('rapidos').innerHTML, '');

  const normal = armar({ efectivo: '' });                  // $300 por cobrar
  assert.deepEqual(normal.habilitados(), [...DE_DINERO, 'cobrar-sin-dinero'], 'habilitados todos; el grupo que no toca va escondido');
  assert.equal(normal.$('botones-dinero').hidden, false);
  assert.equal(normal.$('cobrar-sin-dinero').hidden, true);
  assert.deepEqual([...normal.$('rapidos').innerHTML.matchAll(/data-centavos="(\d+)"/g)].map((m) => m[1]), ['30000', '50000', '100000'], 'Exacto y los billetes que cubren');
  assert.match(normal.$('rapidos').innerHTML, /Exacto/);

  const cubierto = armar({ pedido: TODO_CUBIERTO, efectivo: '' });
  assert.equal(cubierto.$('botones-dinero').hidden, true, 'no hay forma de pago que elegir');
  assert.equal(cubierto.$('cobrar-sin-dinero').hidden, false);
  assert.equal(cubierto.$('cobrar-sin-dinero').disabled, false);
  assert.equal(cubierto.$('rapidos').innerHTML, '');

  let soltar: () => void = () => {};
  const espera = new Promise<void>((r) => { soltar = r; });
  const ocupada = armar({ fetch: async () => { await espera; return respuestaOk(); } });
  const cobro = ocupada.clic('cobrar-tarjeta');
  await respiro();
  assert.deepEqual(ocupada.habilitados(), [], 'mientras se cobra no hay nada que tocar');
  assert.match(ocupada.$('rapidos').innerHTML, /disabled/);
  await ocupada.clic('cobrar-efectivo');                   // deshabilitado: ni llega
  await ocupada.$('cobrar-efectivo').disparar('click');    // y aunque llegara, cobrar() lo ignora
  assert.equal(ocupada.enviadas.length, 1);
  soltar();
  await cobro;
  assert.deepEqual(ocupada.habilitados(), [], 'vendida: el ticket quedó vacío');
  assert.equal(ocupada.p.activo, 'codigo');
});

/* ---------- folio en duda: el reintento sale con lo mismo y del mismo botón ---------- */

const PEDIDO_PARCIAL = { id: 'ped-1', folio: 17, saldo: 10000 };
test('#830 folio en duda: tras un timeout solo se deja tocar el mismo botón y el reintento manda el mismo cuerpo aunque cambie el efectivo', async () => {
  const c = armar({ pedido: PEDIDO_PARCIAL, efectivo: '200', fetch: (n) => (n === 1 ? sinRed() : respuestaOk()) });
  await c.clic('cobrar-efectivo');
  assert.equal(c.enviadas.length, 1);
  assert.match(c.$('aviso').textContent, /Toca otra vez el botón «Efectivo»: con el mismo folio no se cobra dos veces/);
  assert.equal(c.estado().cobroIncierto.boton, 'efectivo');
  assert.deepEqual(c.habilitados(), ['cobrar-efectivo'], 'solo el mismo botón');
  assert.equal(c.p.activo, 'codigo');
  // Otro botón: ni se puede tocar ni, aunque llegara el clic, manda nada.
  await c.clic('cobrar-tarjeta');
  await c.$('cobrar-tarjeta').disparar('click');
  assert.equal(c.enviadas.length, 1);
  assert.match(c.$('aviso').textContent, /^El cobro anterior quedó en duda\. Toca otra vez el botón «Efectivo»/);
  // El mismo botón con otro efectivo escrito: se reenvía lo guardado.
  c.$('efectivo').value = '999';
  await c.clic('cobrar-efectivo');
  assert.equal(c.enviadas.length, 2);
  assert.deepEqual(c.enviadas[1], c.enviadas[0], 'cuerpo idéntico: mismo folio, forma, efectivo y fecha');
  assert.equal(c.enviadas[1].efectivo, 20000);
  assert.match(c.$('aviso').textContent, /^Cobrado/);
  assert.equal(c.estado().cobroIncierto, null);
});

test('#956 folio en duda con «Mixto»: solo se deja tocar «Mixto» y el reintento manda el mismo reparto aunque cambie el efectivo', async () => {
  const c = armar({ pedido: PEDIDO_PARCIAL, efectivo: '50', fetch: (n) => (n === 1 ? sinRed() : respuestaOk()) });
  await c.clic('cobrar-mixto');
  assert.equal(c.enviadas.length, 1);
  assert.match(c.$('aviso').textContent, /Toca otra vez el botón «Mixto»: con el mismo folio no se cobra dos veces/);
  assert.equal(c.estado().cobroIncierto.boton, 'mixto');
  assert.equal(c.estado().cobroIncierto.efectivo, 5000);
  assert.equal(botonDeCobro(c.estado().cobroIncierto), 'el botón «Mixto»', 'el aviso de «primero termina el cobro pendiente» nombra el botón');
  assert.deepEqual(c.habilitados(), ['cobrar-mixto'], 'solo el mismo botón');
  await c.clic('cobrar-tarjeta');
  await c.$('cobrar-tarjeta').disparar('click');
  assert.equal(c.enviadas.length, 1);
  assert.match(c.$('aviso').textContent, /^El cobro anterior quedó en duda\. Toca otra vez el botón «Mixto»/);
  c.$('efectivo').value = '150';
  await c.clic('cobrar-mixto');
  assert.equal(c.enviadas.length, 2);
  assert.deepEqual(c.enviadas[1], c.enviadas[0], 'mismo folio, forma y reparto');
  assert.equal(c.enviadas[1].efectivo, 5000);
  assert.equal(c.estado().cobroIncierto, null);
});

test('#830 folio en duda: una respuesta del servidor suelta la duda y vuelven todos los botones', async () => {
  const c = armar({ pedido: PEDIDO_PARCIAL, efectivo: '200', fetch: (n) => (n === 1 ? sinRed() : rechazo('El saldo del pedido cambió o venció. Vuelve a cargarlo.')()) });
  await c.clic('cobrar-efectivo');
  assert.deepEqual(c.habilitados(), ['cobrar-efectivo']);
  await c.clic('cobrar-efectivo');
  assert.equal(c.enviadas.length, 2);
  assert.match(c.$('aviso').textContent, /Vuelve a cargarlo/);
  assert.equal(c.estado().cobroIncierto, null);
  assert.equal(c.estado().folioIncierto, null);
  assert.deepEqual(DE_DINERO.filter((id) => c.habilitados().includes(id)), DE_DINERO, 'los tres botones de dinero vuelven');
});

test('#830 folio en duda: recargar la caja conserva el botón, el efectivo y el folio; el reintento sale idéntico', async () => {
  const antes = armar({ pedido: PEDIDO_PARCIAL, efectivo: '200', fetch: sinRed });
  await antes.clic('cobrar-efectivo');
  assert.deepEqual(antes.habilitados(), ['cobrar-efectivo']);
  const folio = antes.estado().idVenta;
  assert.ok(folio);

  // La caja se vuelve a abrir: el ticket sale del almacén, el campo de efectivo está vacío.
  const despues = armar({ almacen: antes.almacen, recargar: true, efectivo: '', fetch: respuestaOk });
  assert.equal(despues.estado().idVenta, folio);
  assert.equal(despues.estado().cobroIncierto.boton, 'efectivo');
  assert.deepEqual(despues.habilitados(), ['cobrar-efectivo'], 'solo el mismo botón, también tras recargar');
  await despues.clic('cobrar-efectivo');
  assert.equal(despues.enviadas.length, 1);
  assert.deepEqual(despues.enviadas[0], antes.enviadas[0], 'mismo folio, forma, efectivo, fecha y pedido');
  assert.match(despues.$('aviso').textContent, /^Cobrado/);
  assert.equal(despues.estado().cobroIncierto, null);
});

test('#830 folio en duda: una transferencia reintenta con la clave y el monto guardados aunque se hayan editado', async () => {
  const datos = { 'clave-rastreo': 'EJEMPLO123456', 'monto-transferido': '300', 'banco-emisor': '40012' };
  const c = armar({ datosVisibles: true, valores: datos, fetch: (n) => (n === 1 ? sinRed() : respuestaOk()) });
  await c.clic('cobrar-transferencia');
  assert.match(c.$('aviso').textContent, /Toca otra vez el botón «Transferencia»/);
  assert.deepEqual(c.habilitados(), ['cobrar-transferencia']);
  c.$('monto-transferido').value = '350';
  c.$('clave-rastreo').value = 'OTRA999999';
  await c.clic('cobrar-transferencia');
  assert.equal(c.enviadas.length, 2);
  assert.deepEqual(c.enviadas[1], c.enviadas[0]);
  assert.equal(c.enviadas[1].clave_rastreo, 'EJEMPLO123456');
  assert.equal(c.enviadas[1].monto_transferido, 30000);
});

test('#830 folio en duda con Dolarones: el aviso nombra el botón y solo ese queda habilitado', async () => {
  const c = armar({ dolarones: 5000, efectivo: '250', fetch: (n) => (n === 1 ? Promise.reject(new DOMException('timeout', 'TimeoutError')) : respuestaOk()) });
  await c.clic('cobrar-efectivo');
  assert.match(c.$('aviso').textContent, /^No se supo si se cobró\. Toca otra vez el botón «Efectivo»: con el mismo folio no se cobra dos veces/);
  assert.deepEqual(c.habilitados(), ['cobrar-efectivo']);
  c.$('efectivo').value = '700';
  await c.clic('cobrar-efectivo');
  assert.equal(c.enviadas.length, 2);
  assert.deepEqual(c.enviadas[1], c.enviadas[0]);
  assert.equal(c.enviadas[1].codigo_socio, 'DC-x');
});

/* ---------- #832: una venta con una pieza «La tengo en la mano» no se encola; usa el folio en duda de #830 ---------- */

const cincoXX = async () => ({ ok: false, status: 503, json: async () => ({}) });
const timeout = async () => { throw new DOMException('timeout', 'TimeoutError'); };
const RESPUESTAS_DESCONOCIDAS: [string, () => Promise<unknown>][] = [['sin red', sinRed], ['timeout', timeout], ['5xx', cincoXX]];

test('#832 en la mano: con respuesta desconocida no se escribe nada en IndexedDB; queda el folio en duda de #830 (solo el mismo botón) y el reintento sale idéntico', async () => {
  for (const [que, falla] of RESPUESTAS_DESCONOCIDAS) {
    const c = armar({ enMano: true, fetch: (n) => (n === 1 ? falla() : respuestaOk()) });
    await c.clic('cobrar-tarjeta');
    assert.equal(c.enviadas.length, 1, que);
    assert.equal(c.guardadas.length, 0, `${que}: nada en IndexedDB`);
    assert.match(c.$('aviso').textContent, /^No se supo si se cobró\. Toca otra vez el botón «Tarjeta»: con el mismo folio no se cobra dos veces/, que);
    assert.equal(c.estado().cobroIncierto.boton, 'tarjeta', que);
    assert.deepEqual(c.habilitados(), ['cobrar-tarjeta'], `${que}: solo el mismo botón`);
    assert.equal(c.p.activo, 'codigo', que);
    await c.clic('cobrar-efectivo');
    assert.equal(c.enviadas.length, 1, `${que}: otro botón no manda nada`);
    await c.clic('cobrar-tarjeta');
    assert.equal(c.enviadas.length, 2, que);
    assert.deepEqual(c.enviadas[1], c.enviadas[0], `${que}: mismo folio y mismo cuerpo, con la marca`);
    assert.deepEqual(c.enviadas[1].lineas[0].en_mano, { motivo: 'no_se', esperado: 0 });
    assert.match(c.$('aviso').textContent, /^Cobrado/, que);
    assert.equal(c.estado().cobroIncierto, null, que);
    assert.equal(c.guardadas.length, 0, que);
  }
});

test('#832 en la mano: recargar la caja con el cobro en duda conserva la marca, el folio y el botón', async () => {
  const antes = armar({ enMano: true, fetch: sinRed });
  await antes.clic('cobrar-tarjeta');
  const folio = antes.estado().idVenta;
  const despues = armar({ almacen: antes.almacen, recargar: true, fetch: respuestaOk });
  assert.equal(despues.estado().idVenta, folio);
  assert.deepEqual(despues.habilitados(), ['cobrar-tarjeta']);
  await despues.clic('cobrar-tarjeta');
  assert.deepEqual(despues.enviadas[0], antes.enviadas[0]);
  assert.equal(despues.guardadas.length, 0);
});

test('#832 en la mano: una respuesta definitiva del servidor al reintento suelta la duda (no queda el ticket trabado)', async () => {
  const c = armar({ enMano: true, fetch: (n) => (n === 1 ? sinRed() : rechazo('Va en el bulto BU-K7Q2M: recíbelo primero en «Bultos».')()) });
  await c.clic('cobrar-tarjeta');
  assert.deepEqual(c.habilitados(), ['cobrar-tarjeta']);
  await c.clic('cobrar-tarjeta');
  assert.match(c.$('aviso').textContent, /Va en el bulto/);
  assert.equal(c.estado().cobroIncierto, null);
  assert.equal(c.estado().folioIncierto, null);
  assert.deepEqual(DE_DINERO.filter((id) => c.habilitados().includes(id)), DE_DINERO);
  assert.equal(c.guardadas.length, 0);
});

test('#832 en la mano: sin red no se envía ni se encola, y sin la marca la venta sigue en cola como siempre', async () => {
  const marcada = armar({ enMano: true, enLinea: false, fetch: sinRed });
  await marcada.clic('cobrar-tarjeta');
  assert.equal(marcada.enviadas.length, 0);
  assert.equal(marcada.guardadas.length, 0);
  assert.equal(marcada.$('aviso').textContent, SIN_RED_EN_MANO);
  assert.equal(marcada.p.activo, 'codigo');
  assert.equal(marcada.estado().cobroIncierto, null, 'no hubo cobro: no hay duda');
  for (const [que, falla] of RESPUESTAS_DESCONOCIDAS) {
    const normal = armar({ fetch: falla });
    await normal.clic('cobrar-tarjeta');
    assert.equal(normal.guardadas.length, 1, `${que}: una venta sin la marca se encola`);
    assert.equal(normal.estado().cobroIncierto, null, que);
  }
});

test('#832 en la mano: la marca viaja en su línea (motivo y existencia que vio la caja) y solo en ella; sin marca el cuerpo no cambia', async () => {
  const c = armar({ enMano: true });
  await c.clic('cobrar-tarjeta');
  assert.deepEqual(c.enviadas[0].lineas, [{ codigo: 'ED-000001', nombre: 'Ventilador', precio: 30000, cantidad: 1, producto_id: 'p1', en_mano: { motivo: 'no_se', esperado: 0 } }]);
  const normal = armar();
  await normal.clic('cobrar-tarjeta');
  assert.deepEqual(Object.keys(normal.enviadas[0].lineas[0]), ['codigo', 'nombre', 'precio', 'cantidad', 'producto_id']);
});

test('#1082 pieza de un bulto sin recibir: su nota no viaja al servidor; sin red no se envía ni se encola y con respuesta desconocida queda en duda, como «La tengo en la mano»', async () => {
  const linea = () => ({ producto_id: 'p1', codigo: 'ED-000001', nombre: 'Ventilador', precio: 30000, cantidad: 1, del_bulto: { folio: 'BU-K7Q2M', unidades: 1 } });
  const c = armar({ lineas: [linea()] });
  await c.clic('cobrar-tarjeta');
  assert.deepEqual(Object.keys(c.enviadas[0].lineas[0]), ['codigo', 'nombre', 'precio', 'cantidad', 'producto_id']);
  const sin = armar({ lineas: [linea()], enLinea: false, fetch: sinRed });
  await sin.clic('cobrar-tarjeta');
  assert.deepEqual([sin.enviadas.length, sin.guardadas.length, sin.$('aviso').textContent], [0, 0, SIN_RED_EN_MANO]);
  for (const [que, falla] of RESPUESTAS_DESCONOCIDAS) {
    const duda = armar({ lineas: [linea()], fetch: falla });
    await duda.clic('cobrar-tarjeta');
    assert.equal(duda.guardadas.length, 0, `${que}: no se encola`);
    assert.equal(duda.estado().cobroIncierto.boton, 'tarjeta', que);
  }
});

/* ---------- #931: lo último escaneado arriba, solo en pantalla ---------- */

// Orden de captura A, B, C. B se escaneó otra vez al final (sumó una pieza): en pantalla va primero, en los datos sigue en su lugar.
const TICKET_931 = [
  { producto_id: 'pa', codigo: 'ED-A', nombre: 'Pieza A', precio: 10000, cantidad: 1, tocada: 1000 },
  { producto_id: 'pb', codigo: 'ED-B', nombre: 'Pieza B', precio: 20000, cantidad: 2, tocada: 3000 },
  { producto_id: 'pc', codigo: 'ED-C', nombre: 'Pieza C', precio: 30000, cantidad: 1, tocada: 2000 },
];
const codigosEnPantalla = (html: string) => [...html.matchAll(/class="codigo">(ED-[A-C])/g)].map((m) => m[1]);

test('#931 pantalla: el ticket dibuja lo último escaneado arriba (incluida una pieza repetida que ya estaba) y el ✕ quita la línea real, no la de pantalla', async () => {
  const c = armar({ lineas: structuredClone(TICKET_931).map((l) => ({ ...l, tocada: l.tocada + Date.now() })) });
  assert.deepEqual(codigosEnPantalla(c.$('ticket').innerHTML), ['ED-B', 'ED-C', 'ED-A']);
  // Cada ✕ lleva el índice REAL en `lineas` (B es la 1, aunque salga primero).
  assert.deepEqual([...c.$('ticket').innerHTML.matchAll(/data-quitar="(\d+)"/g)].map((m) => m[1]), ['1', '2', '0']);
  assert.deepEqual(c.contexto.lineas.map((l: any) => l.codigo), ['ED-A', 'ED-B', 'ED-C'], 'pintar() no reordena los datos');
  // Sin sello (ticket de antes de este cambio o de un pedido) cae al más nuevo primero por posición.
  const viejo = armar({ lineas: TICKET_931.map(({ tocada, ...l }) => l) });
  assert.deepEqual(codigosEnPantalla(viejo.$('ticket').innerHTML), ['ED-C', 'ED-B', 'ED-A']);
});

test('#931 pantalla: solo el renglón recién tocado se resalta (y sigue donde lo dejó la animación); uno viejo no', () => {
  const ahora = Date.now();
  const c = armar({ lineas: [{ ...TICKET_931[0], tocada: ahora - 60_000 }, { ...TICKET_931[1], tocada: ahora - 300 }] });
  const html: string = c.$('ticket').innerHTML;
  assert.equal((html.match(/class="renglon nuevo"/g) ?? []).length, 1);
  assert.match(html, /class="renglon nuevo" style="animation-delay:-\d+ms"[\s\S]*ED-B/);
  assert.ok(html.indexOf('renglon nuevo') < html.indexOf('ED-A'), 'el resaltado es el de arriba');
  assert.equal(c.$('ticket').scrollTop, 0);
});

for (const forma of ['con red', 'sin red (se encola)']) {
  test(`#931 lo que se envía, se encola y se imprime sale en el orden de captura y sin el dato de pantalla (${forma})`, async () => {
    const c = armar({ lineas: structuredClone(TICKET_931), fetch: forma === 'con red' ? respuestaOk : sinRed });
    // Antes de cobrar la pantalla dibuja B primero: si el envío usara ese orden, esta prueba lo vería.
    assert.deepEqual(codigosEnPantalla(c.$('ticket').innerHTML), ['ED-B', 'ED-C', 'ED-A']);
    await c.clic('cobrar-tarjeta');
    const salida = forma === 'con red' ? c.enviadas[0].lineas : (c.guardadas[0] as any).lineas;
    assert.deepEqual(salida.map((l: any) => l.codigo), ['ED-A', 'ED-B', 'ED-C']);
    assert.ok(salida.every((l: any) => !('tocada' in l)), 'el sello de pantalla no viaja');
    assert.deepEqual(c.impresos[0][1].map((l: any) => l.codigo), ['ED-A', 'ED-B', 'ED-C'], 'el ticket impreso lleva el mismo orden');
  });
}

test('#931 pantalla: con el reloj atrasado (sello en el futuro) ningún renglón se resalta ni fija el scroll arriba', () => {
  const futuro = Date.now() + 3_600_000;
  const c = armar({ lineas: TICKET_931.map((l) => ({ ...l, tocada: futuro })) });
  assert.equal((c.$('ticket').innerHTML.match(/renglon nuevo/g) ?? []).length, 0);
  assert.equal(c.$('ticket').scrollTop, undefined);
});

/* ---------- #933: el reintento de un cobro en duda manda EXACTAMENTE lo que se mandó ---------- */

const SOCIO_D = { id: 's1', numero: 7, nombre: 'Ana', disponible: 500000, regalo_disponible: 0, maximo: 500000, expira_en: '2099-01-01T00:00:00Z', vale: false };
const SOCIO_VALE = { vale: true, disponible: 20000, maximo: 20000, regalo_disponible: 0, expira_en: '2099-01-01T00:00:00Z' };
const timeoutUnaVez = (n: number) => (n === 1 ? Promise.reject(new DOMException('timeout', 'TimeoutError')) : respuestaOk());

/** La caja se cierra y se vuelve a abrir con el mismo almacén: efectivo y Dolarones vacíos, sin socio, y lo «vivo» (caja, quién atendió, impresión, promo) puede ser otro. */
const recargada = (antes: ReturnType<typeof armar>, op: Opciones = {}) =>
  armar({ almacen: antes.almacen, recargar: true, efectivo: '', socio: null, dolaronesReal: true, fetch: respuestaOk, ...op });

/** Lo que cambia entre el primer intento y el reintento sin que el cajero toque el ticket: se apaga la promo, se cae /api/yo, cambia el turno o la impresora. */
const cambiarLoVivo = (c: ReturnType<typeof armar>) => {
  c.vivo.caja = 'Caja 3';
  c.vivo.remota = true;
  c.$('vendedora').value = '';
  c.contexto.promoConfig = { ...c.contexto.promoConfig, restantes: 0 };
};
const VIVO_ANTES = { promo: true, dolaronesReal: true, caja: 'Caja 1', valores: { vendedora: 'turno@prueba.mx' } };
const VIVO_DESPUES = { promo: true, promoRestantes: 0, caja: 'Caja 3', remota: true, valores: { vendedora: '' } };

test('#933 sin recargar: aunque cambien la caja, quién atendió, la impresora y la promo, el reintento sale idéntico byte a byte y el botón sigue ahí', async () => {
  const c = armar({ ...VIVO_ANTES, socio: SOCIO_D, codigo: 'DC-x', valores: { ...VIVO_ANTES.valores, dolarones: '100' }, efectivo: '100', fetch: timeoutUnaVez });
  await c.clic('cobrar-efectivo');
  assert.equal(c.enviadas[0].promo, 10000, 'el primer intento llevaba la promo');
  assert.equal(c.enviadas[0].caja, 'Caja 1');
  assert.equal(c.enviadas[0].vendedora, 'turno@prueba.mx');
  const total = c.$('total').textContent;
  cambiarLoVivo(c);
  c.rutinas.pintar();                                          // el refresco de cada minuto
  assert.equal(c.$('total').textContent, total, 'con el cobro en duda los totales son los del primer intento');
  assert.deepEqual(c.habilitados(), ['cobrar-efectivo']);
  await c.clic('cobrar-efectivo');
  assert.equal(c.crudas.length, 2);
  assert.equal(c.crudas[1], c.crudas[0], 'mismo cuerpo, byte a byte');
  assert.match(c.$('aviso').textContent, /^Cobrado/);
  assert.equal(c.estado().cobroIncierto, null);
});

test('#933 recargando: aunque lo vivo sea otro, el reintento sale idéntico byte a byte (Dolarones + efectivo + promo + socio)', async () => {
  const antes = armar({ ...VIVO_ANTES, socio: SOCIO_D, codigo: 'DC-x', valores: { ...VIVO_ANTES.valores, dolarones: '100' }, efectivo: '100', fetch: timeoutUnaVez });
  await antes.clic('cobrar-efectivo');
  const despues = recargada(antes, VIVO_DESPUES);
  assert.equal(despues.estado().idVenta, antes.estado().idVenta);
  assert.deepEqual(despues.habilitados(), ['cobrar-efectivo']);
  assert.equal(despues.$('total').textContent, antes.$('total').textContent, 'la promo apagada no mueve el total');
  await despues.clic('cobrar-efectivo');
  assert.deepEqual(despues.crudas, [antes.crudas[0]]);
  assert.match(despues.$('aviso').textContent, /^Cobrado/);
});

for (const [nombre, recarga] of [['sin recargar', false], ['recargando', true]] as const) {
  test(`#933 «Cobrar: ya está pagado» (${nombre}): la forma de pago se resolvió con la impresora del primer intento; si luego está en modo remoto el cuerpo no cambia`, async () => {
    const antes = armar({ ...VIVO_ANTES, socio: SOCIO_D, codigo: 'DC-x', valores: { ...VIVO_ANTES.valores, dolarones: '200' }, efectivo: '', fetch: timeoutUnaVez });
    await antes.clic('cobrar-sin-dinero');
    assert.equal(antes.enviadas[0].forma_pago, 'efectivo');
    assert.equal(antes.enviadas[0].imprimir_en, undefined);
    let c = antes;
    if (recarga) c = recargada(antes, VIVO_DESPUES); else cambiarLoVivo(antes);
    c.rutinas.pintar();
    assert.equal(c.$('cobrar-sin-dinero').hidden, false, 'el botón que hay que tocar sigue a la vista');
    assert.equal(c.$('botones-dinero').hidden, true);
    assert.deepEqual(c.habilitados(), ['cobrar-sin-dinero']);
    await c.clic('cobrar-sin-dinero');
    assert.equal(c.crudas.at(-1), antes.crudas[0]);
    assert.match(c.$('aviso').textContent, /^Cobrado/);
  });
}

test('#933 recargando con impresión remota en el primer intento: el reintento sigue yendo a esa caja aunque ya no esté el modo remoto', async () => {
  const antes = armar({ ...VIVO_ANTES, remota: true, socio: SOCIO_D, codigo: 'DC-x', valores: { ...VIVO_ANTES.valores, dolarones: '100' }, efectivo: '', fetch: timeoutUnaVez });
  await antes.clic('cobrar-tarjeta');
  assert.equal(antes.enviadas[0].imprimir_en, 'Caja 2');
  assert.equal(antes.enviadas[0].forma_pago, 'tarjeta');
  const despues = recargada(antes, { ...VIVO_DESPUES, remota: false, caja: 'Caja 1' });
  await despues.clic('cobrar-tarjeta');
  assert.deepEqual(despues.crudas, [antes.crudas[0]]);
});

test('#933 recargar con el cobro en duda: Dolarones que cubren todo. El botón sigue ahí y el reintento manda el mismo socio, código y Dolarones', async () => {
  const antes = armar({ dolaronesReal: true, socio: SOCIO_D, codigo: 'DC-x', valores: { dolarones: '300' }, efectivo: '', fetch: timeoutUnaVez });
  assert.equal(antes.$('cobrar-sin-dinero').hidden, false, 'Dolarones cubren todo: un solo botón');
  await antes.clic('cobrar-sin-dinero');
  assert.equal(antes.enviadas[0].dolarones, 30000);
  assert.equal(antes.enviadas[0].cliente_id, 's1');
  assert.equal(antes.enviadas[0].codigo_socio, 'DC-x');
  const despues = recargada(antes);
  assert.equal(despues.estado().idVenta, antes.estado().idVenta);
  assert.deepEqual(despues.venta().socio, SOCIO_D);
  assert.equal(despues.venta().codigoSocio, 'DC-x');
  assert.equal(despues.$('dolarones').value, '300');
  assert.equal(despues.$('cobrar-sin-dinero').hidden, false, 'el botón que hay que tocar existe tras recargar');
  assert.deepEqual(despues.habilitados(), ['cobrar-sin-dinero']);
  await despues.clic('cobrar-sin-dinero');
  assert.deepEqual(despues.crudas, [antes.crudas[0]], 'la misma venta, con el mismo folio');
});

test('#933 recargar con el cobro en duda: vales juntos en el ticket', async () => {
  // Con su vencimiento, como los manda el servidor: desde #927 la caja no cobra con un vale que no sabe vigente.
  const vales = [{ codigo: 'DP-A', disponible: 10000, expira_en: '2099-01-01T00:00:00Z' }, { codigo: 'DP-B', disponible: 10000, expira_en: '2099-01-01T00:00:00Z' }];
  const antes = armar({ dolaronesReal: true, socio: SOCIO_VALE, vales, codigo: 'DP-A', valores: { dolarones: '200' }, efectivo: '100', fetch: timeoutUnaVez });
  await antes.clic('cobrar-efectivo');
  assert.deepEqual(antes.enviadas[0].codigo_vale, ['DP-A', 'DP-B']);
  const despues = recargada(antes);
  assert.deepEqual(despues.venta().valesCargados, vales);
  await despues.clic('cobrar-efectivo');
  assert.deepEqual(despues.crudas, [antes.crudas[0]]);
});

// #927 + #933: un socio que paga con un cupón y con su cuenta. El cobro en duda es ESA venta: los dos códigos, el socio y el cupón.
for (const [nombre, recarga] of [['sin recargar', false], ['recargando', true]] as const) {
  test(`#927 cobro en duda de un socio con cupón y cuenta (${nombre}): el reintento manda el mismo cuerpo, con los dos códigos, y el ticket conserva socio y cupón`, async () => {
    const cupones = [{ codigo: 'DP-C', disponible: 10000, expira_en: '2099-01-01T00:00:00Z', completo: false, origen: 'devolucion' }];
    const antes = armar({ dolaronesReal: true, socio: SOCIO_D, vales: cupones, codigo: 'DC-x', valores: { dolarones: '200' }, efectivo: '100', fetch: timeoutUnaVez });
    await antes.clic('cobrar-efectivo');
    assert.equal(antes.enviadas[0].cliente_id, 's1');
    assert.equal(antes.enviadas[0].dolarones, 20000, 'el total en Dolarones: cupón + cuenta');
    assert.equal(antes.enviadas[0].codigo_vale, 'DP-C');
    assert.equal(antes.enviadas[0].codigo_socio, 'DC-x');
    assert.equal(antes.estado().cobroIncierto?.id, antes.estado().idVenta, 'quedó en duda');
    const c = recarga ? recargada(antes) : antes;
    assert.equal(c.estado().idVenta, antes.estado().idVenta);
    assert.deepEqual(c.venta().socio, SOCIO_D, 'el socio sigue en el ticket');
    assert.equal(c.venta().codigoSocio, 'DC-x');
    assert.deepEqual(c.venta().valesCargados, cupones, 'el cupón sigue en el ticket, con su origen');
    assert.equal(c.$('dolarones').value, '200');
    assert.deepEqual(c.habilitados(), ['cobrar-efectivo']);
    await c.clic('cobrar-efectivo');
    assert.equal(c.crudas.at(-1), antes.crudas[0], 'mismo cuerpo, byte a byte');
    assert.equal(antes.crudas.length + (recarga ? c.crudas.length : 0), 2, 'un intento y un reintento');
    assert.match(c.$('aviso').textContent, /^Cobrado/);
    assert.equal(c.estado().cobroIncierto, null);
    // La respuesta de esta prueba no trae el reparto (servidor anterior): el ticket impreso lleva el de la caja, cupón primero, y el saldo del socio solo baja por la cuenta.
    const impreso = c.impresos[0][0];
    assert.equal(impreso.dolarones_papel, 10000);
    assert.equal(impreso.socio.saldo, SOCIO_D.disponible - 10000);
  });
}

test('#933 recargar con el cobro en duda: socio con pedido y «ya usó la promo»', async () => {
  const antes = armar({ pedido: PEDIDO_PARCIAL, socio: SOCIO_D, sinPromo: true, efectivo: '200', dolaronesReal: true, fetch: sinRed });
  await antes.clic('cobrar-efectivo');
  assert.equal(antes.enviadas[0].cliente_id, 's1');
  const despues = recargada(antes);
  assert.equal(despues.venta().sinPromo, true, '«Ya usó la promo» sigue tocado');
  assert.equal(despues.venta().usarTodos, false);
  await despues.clic('cobrar-efectivo');
  assert.deepEqual(despues.crudas, [antes.crudas[0]], 'mismo cliente_id');
});

test('#933 con el cobro en duda caja, «¿Quién atendió?», «Imprimir en otra caja», «Cancelar venta» y «Pedir descuento» se ven apagados; al resolverse vuelven (y el que ya estaba apagado sigue)', async () => {
  const c = armar({ ...VIVO_ANTES, socio: SOCIO_D, codigo: 'DC-x', valores: { ...VIVO_ANTES.valores, dolarones: '100' }, efectivo: '100',
    fetch: (n) => (n === 1 ? timeout() : rechazo('Código de socio usado, vencido o actualizado.', 403)()) });
  c.$('caja-nombre').disabled = true;                          // la caja asignada por gerencia: apagada desde siempre
  const apagados = () => ['caja-nombre', 'vendedora', 'imprimir-en', 'modo-remoto', 'cancelar', 'pedir-descuento'].filter((id) => c.$(id).disabled);
  assert.deepEqual(apagados(), ['caja-nombre']);
  await c.clic('cobrar-efectivo');
  assert.deepEqual(apagados(), ['caja-nombre', 'vendedora', 'imprimir-en', 'modo-remoto', 'cancelar', 'pedir-descuento']);
  await c.clic('cobrar-efectivo');                             // el servidor contesta: la duda se cierra
  assert.equal(c.estado().cobroIncierto, null);
  // («Imprimir en otra caja» y su casilla las vuelve a encender pintarImpresionRemota(), que aquí es un doble: ver impresiones.test.ts.)
  assert.deepEqual(apagados().filter((id) => !['imprimir-en', 'modo-remoto'].includes(id)), ['caja-nombre'], 'solo sigue apagada la que gerencia asignó');
});

test('#933 lo guardado de la venta existe solo mientras dura la duda: sin duda, tras la respuesta del servidor y tras cobrar no queda código ni socio en el navegador', async () => {
  const guardado = (c: ReturnType<typeof armar>) => JSON.parse(c.almacen['caja-ticket']);
  const normal = armar({ dolaronesReal: true, socio: SOCIO_D, codigo: 'DC-x', valores: { dolarones: '100' }, efectivo: '200' });
  normal.rutinas.pintar();
  assert.equal(guardado(normal).venta, undefined, 'un ticket con socio pero sin duda se guarda como siempre');
  assert.doesNotMatch(normal.almacen['caja-ticket'], /DC-x/);
  const duda = armar({ dolaronesReal: true, socio: SOCIO_D, codigo: 'DC-x', valores: { dolarones: '100' }, efectivo: '200', fetch: (n) => (n === 1 ? timeout() : rechazo('Código de socio usado, vencido o actualizado.', 403)()) });
  await duda.clic('cobrar-efectivo');
  assert.equal(guardado(duda).venta.codigoSocio, 'DC-x');
  assert.equal(JSON.parse(duda.almacen['caja-ticket']).cobroIncierto.cuerpo.codigo_socio, 'DC-x');
  await duda.clic('cobrar-efectivo');                                   // el servidor contesta: la duda se cierra
  assert.equal(duda.estado().cobroIncierto, null);
  assert.equal(guardado(duda).venta, undefined);
  assert.doesNotMatch(duda.almacen['caja-ticket'], /DC-x/);
});

test('#933 compatibilidad: un ticket con cobro en duda guardado por la versión anterior (sin cuerpo) carga como siempre y se puede cancelar; uno con basura se ignora', async () => {
  const lineas = [{ producto_id: 'p1', codigo: 'ED-000001', nombre: 'Ventilador', precio: 30000, cantidad: 1 }];
  const viejo = { guardado: Date.now(), lineas, descuento: null, idVenta: 'f1', creadoEnVenta: '2026-11-25T12:00:00.000Z', pedidoCargado: null,
    cobroIncierto: { id: 'f1', boton: 'tarjeta', efectivo: 0, transf: null } };
  const almacen: Record<string, string> = { 'caja-ticket': JSON.stringify(viejo), 'otra-clave': 'intacta' };
  const c = armar({ almacen, recargar: true, efectivo: '', socio: null, dolaronesReal: true, fetch: respuestaOk });
  assert.equal(c.estado().idVenta, 'f1');
  assert.equal(c.estado().cobroIncierto.boton, 'tarjeta');
  assert.equal(c.venta().socio, null);
  assert.equal(c.$('cancelar').disabled, false, 'sin cuerpo guardado no hay repetición idéntica posible: «Cancelar venta» sigue disponible');
  assert.equal(c.$('pedir-descuento').disabled, true);
  assert.deepEqual(c.habilitados().filter((id) => id.startsWith('cobrar-')), ['cobrar-tarjeta']);
  await c.clic('cobrar-tarjeta');
  assert.equal(c.enviadas[0].id, 'f1');
  assert.equal(c.enviadas[0].cliente_id, null);
  assert.equal(almacen['otra-clave'], 'intacta');
  // Un `venta` que no es de ese cobro (folio distinto) o sin duda se ignora.
  for (const g of [{ ...viejo, venta: { socio: SOCIO_D, codigoSocio: 'DC-x' }, cobroIncierto: null }, { ...viejo, idVenta: 'f2', venta: { socio: SOCIO_D, codigoSocio: 'DC-x' } }]) {
    const x = armar({ almacen: { 'caja-ticket': JSON.stringify(g) }, recargar: true, efectivo: '', socio: null, dolaronesReal: true });
    assert.equal(x.venta().socio, null);
    assert.equal(x.venta().codigoSocio, '');
  }
});

test('#933 con el cobro en duda el reintento no pregunta «¿el cliente es socio?»: esa ventana ofrece buscar o dar de alta, que cambiaría la venta', async () => {
  const c = armar({ pedido: PEDIDO_PARCIAL, efectivo: '200', fetch: (n) => (n === 1 ? sinRed() : respuestaOk()) });
  await c.clic('cobrar-efectivo');
  assert.equal(c.preguntas.length, 1, 'la primera vez sí se pregunta (#730)');
  await c.clic('cobrar-efectivo');
  assert.equal(c.preguntas.length, 1, 'el reintento va directo');
  assert.equal(c.crudas[1], c.crudas[0]);
  assert.match(c.$('aviso').textContent, /^Cobrado/);
});

/* ---------- #1161 (CAJA-02): sin red, lo que espera al servidor no sale ni deja el folio en duda ---------- */

test('#1161 CAJA-02 sin red: pedido, Dolarones o transferencia con clave no mandan nada, no dejan el cobro en duda y el ticket sigue libre; con red sí cobran', async () => {
  const transf = { datosVisibles: true, valores: { 'clave-rastreo': 'EJEMPLO123456', 'monto-transferido': '300', 'banco-emisor': '40012' } };
  const CASOS: [string, Opciones, string][] = [
    ['pedido', { pedido: { id: 'ped-1', folio: 17, saldo: 10000 } }, 'cobrar-tarjeta'],
    ['Dolarones', { dolarones: 5000 }, 'cobrar-tarjeta'],
    ['transferencia con clave', transf, 'cobrar-transferencia'],
  ];
  for (const [que, op, boton] of CASOS) {
    const c = armar({ ...op, enLinea: false, fetch: sinRed });
    await c.clic(boton);
    assert.equal(c.enviadas.length, 0, `${que}: no sale ninguna petición`);
    assert.equal(c.guardadas.length, 0, `${que}: no se encola`);
    assert.equal(c.estado().cobroIncierto, null, `${que}: no queda en duda`);
    assert.equal(c.estado().folioIncierto, null, que);
    assert.match(c.$('aviso').textContent, /^Sin red: esta venta necesita conexión/, que);
    assert.doesNotMatch(c.$('aviso').textContent, /otra forma|de nuevo|No se supo/, `${que}: no invita a cobrar de otra forma`);
    assert.deepEqual(DE_DINERO.filter((id) => c.habilitados().includes(id)), DE_DINERO, `${que}: todos los botones siguen`);
    assert.equal(c.p.activo, 'codigo', que);
    // Control: con red (aunque el fetch falle) sigue el camino de siempre: un intento y el folio en duda (#933).
    const conRed = armar({ ...op, fetch: sinRed });
    await conRed.clic(boton);
    assert.equal(conRed.enviadas.length, 1, `${que}: con red sí se intenta`);
    assert.notEqual(conRed.estado().cobroIncierto, null, `${que}: con red y sin respuesta queda en duda, como hoy`);
  }
  // Una venta normal sin red se sigue encolando.
  const normal = armar({ enLinea: false, fetch: sinRed });
  await normal.clic('cobrar-tarjeta');
  assert.equal(normal.guardadas.length, 1);
});

/* ---------- #1161 (CAJA-13): el cambio queda en el número grande ---------- */

test('#1161 CAJA-13 tras cobrar en efectivo el total grande dice el cambio hasta la pieza siguiente; con tarjeta no', async () => {
  for (const enLinea of [true, false]) {
    const c = armar({ efectivo: '500', precio: 32000, enLinea, fetch: enLinea ? respuestaOk : sinRed });
    await c.clic('cobrar-efectivo');
    assert.match(c.$('aviso').textContent, /^Cobrado\. Cambio 18000/);
    assert.equal(c.$('total').textContent, 'Cambio 18000', `en línea: ${enLinea}`);
    c.rutinas.pintar();
    assert.equal(c.$('total').textContent, 'Cambio 18000', 'otro pintar() con el ticket vacío no lo borra');
    c.contexto.lineas = [{ producto_id: 'p2', codigo: 'ED-000002', nombre: 'Lámpara', precio: 10000, cantidad: 1 }];
    c.rutinas.pintar();
    assert.equal(c.$('total').textContent, '10000', 'el siguiente escaneo lo limpia');
    c.contexto.lineas = [];
    c.rutinas.pintar();
    assert.equal(c.$('total').textContent, '0', 'y no vuelve si el ticket se vacía otra vez');
  }
  const tarjeta = armar({ precio: 32000 });
  await tarjeta.clic('cobrar-tarjeta');
  assert.equal(tarjeta.$('total').textContent, '0');
});

test('#1161 CAJA-16 una venta con pieza «en la mano» o de bulto espera 15 s al servidor antes de quedar en duda; la normal (que se encola) sigue en 5 s', async () => {
  const delBulto = [{ producto_id: 'p1', codigo: 'ED-000001', nombre: 'Ventilador', precio: 30000, cantidad: 1, del_bulto: { folio: 'BU-K7Q2M', unidades: 1 } }];
  for (const [que, op, ms] of [['en la mano', { enMano: true }, 15000], ['de bulto', { lineas: delBulto }, 15000], ['normal', {}, 5000]] as [string, Opciones, number][]) {
    const c = armar(op);
    const pedidos: number[] = [];
    c.contexto.AbortSignal = { timeout: (n: number) => { pedidos.push(n); return AbortSignal.timeout(n); } };
    await c.clic('cobrar-tarjeta');
    assert.deepEqual(pedidos, [ms], que);
  }
});
