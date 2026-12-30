// node --test src/caja-ventana-ticket.test.ts
// Issue #945: cerrar la ventana del ticket («Cerrar» o Esc) mientras una cancelación, una aprobación o un cupón espera al servidor no debe
// perder el final: el aviso, el comprobante o el cupón y los refrescos salen aunque la ventana ya no esté. El código REAL de public/caja.html
// (la ventana del ticket y las devoluciones) corre contra una pantalla mínima; la petición se deja a medias, se cierra la ventana y recién entonces responde.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { comprobanteCancelacion, comprobanteDevolucion, pintarDesglose } from '../public/ticket.js';

const fuente = readFileSync('public/caja.html', 'utf8').replace(/\r\n/g, '\n');
const entre = (desde: string, hasta: string) => {
  const i = fuente.indexOf(desde);
  assert.ok(i >= 0, `no está: ${desde}`);
  const j = fuente.indexOf(hasta, i + desde.length);
  assert.ok(j > i, `no está: ${hasta}`);
  return fuente.slice(i, j);
};

function elemento(extra: Record<string, unknown> = {}) {
  const e: any = { hidden: false, textContent: '', innerHTML: '', value: '', style: {}, dataset: {}, oyentes: {} as Record<string, (ev?: any) => any>, enfocado: 0,
    addEventListener(tipo: string, f: (ev?: any) => any) { e.oyentes[tipo] = f; },
    insertAdjacentHTML() {}, querySelector: () => null, querySelectorAll: () => [], focus() { e.enfocado++; }, ...extra };
  return e;
}

/** Una promesa que se resuelve a mano: la respuesta del servidor llega cuando la prueba lo decide. */
function diferida<T>() {
  let resolver!: (v: T) => void;
  const promesa = new Promise<T>((ok) => { resolver = ok; });
  return { promesa, resolver };
}

const respuesta = (cuerpo: unknown, status = 200) => ({ ok: status < 400, status, json: async () => cuerpo });

function ticketServidor(estado: { cancelada: boolean }) {
  return {
    id: 'VENTA-0001', creado_en: '2026-11-26T10:00:00Z', forma_pago: 'efectivo', total: 5000, dolarones: 0, dolarones_devueltos: 0, devuelto: 0,
    cancelada: estado.cancelada ? 1 : 0, cancelada_caja: 'caja-1', cancelada_por: 'cajero', cancelada_en: '2026-11-26T10:05:00Z', motivo_cancelacion: 'motivo',
    lineas: [{ nombre: 'Pieza', precio: 5000, cantidad: 1, cancelada_cantidad: 0 }],
    devoluciones: [{ id: 'DEV-1', nombre: 'Pieza', cantidad: 1, importe: 5000, dolarones: 0, cupon: 0, autor: 'cajero', caja: 'caja-1', creado_en: '2026-11-26T10:05:00Z', motivo: 'motivo' }],
  };
}

function montar() {
  const els = new Map<string, any>();
  const dialogo = elemento({ open: false });
  dialogo.showModal = () => { dialogo.open = true; dialogo.showModales = (dialogo.showModales ?? 0) + 1; };
  dialogo.close = () => { if (dialogo.open) { dialogo.open = false; dialogo.oyentes.close?.(); } };
  const $ = (id: string) => {
    if (!els.has(id)) els.set(id, id === 'dialogo-ticket' ? dialogo : elemento(id === 'dialogo-devolucion' ? { open: false } : {}));
    return els.get(id);
  };
  const servidor = { cancelada: false, solicitud: diferida<any>(), peticiones: [] as string[], urls: [] as string[], cuerpos: [] as any[], pedidas: [] as unknown[],
    ticket: ticketServidor as (e: { cancelada: boolean }) => unknown };
  const impresos: any[] = [];
  const vales: any[] = [];
  const contexto: Record<string, unknown> = {
    $, escapar: String, pesos: (n: number) => `$${n / 100}`, dolares: (n: number) => `D${n / 100}`, cuponPorcentaje: 10,
    cajaActual: () => 'caja-1', crypto: { randomUUID: () => 'UUID-1' }, localStorage: { getItem: () => null, setItem() {} },
    setInterval: () => 1, clearInterval() {}, document: {},
    pintarDetalle: () => '', formularioPieza: () => '', formularioTodo: () => '', formularioCorreccion: () => '',
    impresoraLista: () => true, errorImpresora: () => '', enPractica: () => false, sinPapel: String, pintarImpresora() {},
    imprimirTicket: async () => true, imprimirVale: async (v: unknown) => { vales.push(v); return true; },
    imprimirDevolucion: async (d: unknown) => { impresos.push(d); return true; },
    comprobanteCancelacion, comprobanteDevolucion, pintarDesglose,
    cargarTickets: async () => {}, cargarCatalogo: async () => {}, reimprimirValeDeVenta: async () => {},
    fetch: (url: string, init?: { method?: string; body?: string }) => {
      servidor.peticiones.push(`${init?.method ?? 'GET'} ${url.split('?')[0]}`);
      servidor.urls.push(url);
      if (init?.body) servidor.cuerpos.push(JSON.parse(init.body));
      if (url.includes('devoluciones-pedidas')) return Promise.resolve(respuesta(servidor.pedidas));
      if (!init?.method) return Promise.resolve(respuesta(servidor.ticket(servidor)));
      return servidor.solicitud.promesa;   // el POST espera a que la prueba responda
    },
  };
  const rutina = runInNewContext(`${entre('let encontradas = new Map();', '/* ---------- eventos ---------- */')}
    ({ abrirTicket, revisarDevoluciones, aprobacion: () => aprobacionCancelar })`, contexto);
  const clic = (dataset: Record<string, string | undefined>, { form = {}, panel = {}, conFormulario = (_f: any) => {} } = {}) => {
    const boton = elemento({ dataset, closest: (s: string) => (s === 'button' ? boton : s === '.aprobacion' ? panelEl : formEl) });
    const campos: Record<string, any> = { '.motivo-cancelar': elemento({ value: 'motivo' }), '.motivo-pago': elemento({ value: 'motivo' }), ...form };
    const formEl = elemento({ querySelector: (s: string) => campos[s] ?? null, querySelectorAll: () => [], parentElement: elemento() });
    conFormulario(formEl);
    const camposPanel: Record<string, any> = { '.aviso-aprobacion': elemento(), '.pin-dueno': elemento({ value: '123456' }), '.aprobador': elemento({ value: 'g@x' }), ...panel };
    const panelEl = elemento({ querySelector: (s: string) => camposPanel[s] ?? null, querySelectorAll: () => [] });
    return $('ticket-contenido').oyentes.click({ target: { closest: (s: string) => (s === 'button' ? boton : null) } });
  };
  const cerrarVentana = () => dialogo.close();
  return { ...rutina, $, dialogo, servidor, impresos, vales, clic, cerrarVentana };
}

test('#945 cancelación: con la ventana cerrada a media petición el aviso y el comprobante salen y la ventana no se reabre', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  assert.equal(c.dialogo.open, true);
  const pendiente = c.clic({ confirmarTodo: '' });
  c.cerrarVentana();   // Esc o «Cerrar» mientras el servidor trabaja
  c.servidor.cancelada = true;
  c.servidor.solicitud.resolver(respuesta({ id: 'DEV-1', devuelto: 5000 }, 200));
  await pendiente;   // sin el arreglo: TypeError por ticketAbierto = null
  assert.equal(c.impresos.length, 1, 'se imprime el comprobante para firmar');
  assert.equal(c.impresos[0].titulo, 'CANCELACION DE TICKET');
  assert.match(c.$('aviso').textContent, /Ticket cancelado\. Devuelve \$50/);
  assert.match(c.$('aviso').textContent, /Comprobante impreso/);
  assert.match(c.$('aviso').textContent, /VENTA-00/, 'dice de qué ticket habla');
  assert.equal(c.dialogo.open, false, 'no se reabre la ventana que el cajero cerró');
  assert.equal(c.dialogo.showModales, 1);
});

test('#945 cancelación con la ventana abierta: todo sigue igual (aviso y comprobante en la ventana)', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  const pendiente = c.clic({ confirmarTodo: '' });
  c.servidor.cancelada = true;
  c.servidor.solicitud.resolver(respuesta({ id: 'DEV-1', devuelto: 5000 }, 200));
  await pendiente;
  assert.equal(c.impresos.length, 1);
  assert.match(c.$('ticket-aviso').textContent, /Ticket cancelado\. Devuelve \$50.*Comprobante impreso/);
  assert.equal(c.$('aviso').textContent, '', 'el aviso principal no se toca');
});

test('#945 aprobación con PIN de una pieza: con la ventana cerrada a media petición sale el aviso y el comprobante', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  // Primero el servidor pide aprobación de gerencia para devolver dinero de la pieza.
  const pide = c.clic({ confirmarLinea: '1' }, { form: { '.devolver-en': elemento({ value: 'efectivo' }) } });
  c.servidor.solicitud.resolver(respuesta({ error: 'Pide al supervisor.', requiere_aprobacion: true, duenos: [] }, 403));
  await pide;
  assert.equal(c.aprobacion().linea, '1');
  c.servidor.solicitud = diferida();
  const pendiente = c.clic({ aprobarPin: '' });
  c.cerrarVentana();
  c.servidor.solicitud.resolver(respuesta({ id: 'DEV-1', devuelto: 5000 }, 200));
  await pendiente;   // sin el arreglo: TypeError en aprobacionCancelar.cantidad
  assert.equal(c.impresos.length, 1);
  assert.equal(c.impresos[0].titulo, 'DEVOLUCION DE PIEZAS');
  assert.match(c.$('aviso').textContent, /Pieza cancelada\. Devuelve \$50/);
  assert.equal(c.dialogo.open, false);
});

test('#945 aprobación a distancia: con la ventana cerrada la solicitud queda vigilada', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  const pide = c.clic({ confirmarTodo: '' });
  c.servidor.solicitud.resolver(respuesta({ error: 'Pasaron 5 minutos.', requiere_aprobacion: true, duenos: [] }, 403));
  await pide;
  c.servidor.solicitud = diferida();
  const pendiente = c.clic({ enviarDueno: '' });
  c.cerrarVentana();
  c.servidor.solicitud.resolver(respuesta({ solicitud_id: 'SOL-1' }, 202));
  await pendiente;   // sin el arreglo: TypeError en ticketAbierto.id
  // #1161: se vigila con lo que dice el servidor (lista de esta caja con las cancelaciones), no con una variable en memoria.
  assert.ok(c.servidor.urls.some((u) => u.includes('/api/ventas/devoluciones-pedidas?') && u.includes('cancelaciones=1')));
});

test('#945 cupón: con la ventana cerrada a media petición el cupón se imprime y el aviso es visible', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  const pendiente = c.clic({ cuponTodo: '' });
  c.cerrarVentana();
  c.servidor.cancelada = true;
  c.servidor.solicitud.resolver(respuesta({ cupon: { codigo: 'CUP-1', importe: 5000 }, dolarones: 0 }, 200));
  await pendiente;   // sin el arreglo: TypeError por ticketAbierto = null
  assert.deepEqual(c.vales, [{ codigo: 'CUP-1', importe: 5000 }], 'el cupón sale por la impresora');
  assert.match(c.$('aviso').textContent, /Cupón de D50 impreso/);
  assert.equal(c.dialogo.open, false, 'no se reabre la ventana');
});

test('#945 un fallo con la ventana cerrada también se ve en el aviso principal', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  const pendiente = c.clic({ cuponTodo: '' });
  c.cerrarVentana();
  c.servidor.solicitud.resolver(respuesta({ error: 'Ya no se puede.' }, 409));
  await pendiente;
  assert.match(c.$('aviso').textContent, /Ya no se puede\./);
  assert.equal(c.vales.length, 0);
});

/* ---------- ticket mixto (#956) ---------- */

const mixtoServidor = (estado: { cancelada: boolean }) => ({ ...ticketServidor(estado), forma_pago: 'mixto', total: 5000, efectivo: 2000, cambio: 0, anticipo: 0 });

test('#956 cancelar un ticket mixto: el aviso dice cuánto devolver en efectivo y cuánto cancelar en la terminal, y el comprobante lleva las dos partes', async () => {
  const c = montar();
  c.servidor.ticket = mixtoServidor;
  await c.abrirTicket('VENTA-0001');
  const pendiente = c.clic({ confirmarTodo: '' });
  c.servidor.cancelada = true;
  c.servidor.solicitud.resolver(respuesta({ id: 'DEV-1', devuelto: 5000, en_efectivo: 2000, en_tarjeta: 3000 }, 200));
  await pendiente;
  assert.match(c.$('ticket-aviso').textContent, /^Ticket cancelado\. Devuelve \$20 en efectivo y cancela \$30 en la terminal y regresa las piezas al anaquel\./);
  assert.equal(c.impresos.length, 1);
  assert.equal(c.impresos[0].titulo, 'CANCELACION DE TICKET');
  assert.equal(c.impresos[0].en_efectivo, 2000);
  assert.equal(c.impresos[0].en_tarjeta, 3000);
  // Sin esa respuesta (otra forma de pago) el aviso es el de siempre.
  const normal = montar();
  await normal.abrirTicket('VENTA-0001');
  const otra = normal.clic({ confirmarTodo: '' });
  normal.servidor.cancelada = true;
  normal.servidor.solicitud.resolver(respuesta({ id: 'DEV-1', devuelto: 5000 }, 200));
  await otra;
  assert.match(normal.$('ticket-aviso').textContent, /^Ticket cancelado\. Devuelve \$50 y regresa/);
  assert.equal(normal.impresos[0].en_tarjeta, undefined);
});

test('#956 un mixto al que el servidor rechaza cancelar (409 con piezas devueltas) muestra el mensaje del servidor y no imprime', async () => {
  const c = montar();
  c.servidor.ticket = mixtoServidor;
  await c.abrirTicket('VENTA-0001');
  const pendiente = c.clic({ confirmarTodo: '' });
  c.servidor.solicitud.resolver(respuesta({ error: 'Este ticket mixto ya tiene piezas devueltas: devuelve lo que queda pieza por pieza.' }, 409));
  await pendiente;
  assert.match(c.$('ticket-aviso').textContent, /ya tiene piezas devueltas/);
  assert.equal(c.impresos.length, 0);
});

test('#956 el detalle de un ticket mixto: Efectivo y Tarjeta en vez de recibido/cambio, sin corregir y la nota de por qué', async () => {
  const previo = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ textContent: '' }), head: { append() {} } } });
  try {
    const { pintarDetalle, renglonTicket, formularioPieza, partesMixto } = await import('../public/ticket.js');
    const t = { id: 'VENTA-0001', creado_en: '2026-11-26T10:00:00Z', forma_pago: 'mixto', total: 30000, dolarones: 0, dolarones_devueltos: 0, devuelto: 0, anticipo: 0,
      efectivo: 10000, cambio: 0, cancelada: 0, corregible: [], correcciones: [],
      lineas: [{ id: 1, nombre: 'Pieza', codigo: 'ED-1', precio: 30000, cantidad: 1, cancelada_cantidad: 0 }], devoluciones: [] };
    assert.deepEqual(partesMixto(t), { efectivo: 10000, tarjeta: 20000 });
    assert.deepEqual(partesMixto({ ...t, dolarones: 5000, anticipo: 5000 }), { efectivo: 10000, tarjeta: 10000 }, 'Dolarones y anticipo salen antes de repartir');
    const html = pintarDetalle(t, { editable: true });
    assert.match(html, /Pagado en efectivo<\/td><td class="num">\$100\.00/);
    assert.match(html, /Pagado con tarjeta<\/td><td class="num">\$200\.00/);
    assert.doesNotMatch(html, /Efectivo recibido \/ cambio/);
    assert.match(html, /Un ticket mixto no se corrige: cancélalo y vuelve a cobrar\./);
    assert.doesNotMatch(html, /data-corregir-pago/);
    assert.match(renglonTicket(t), /· Mixto/);
    assert.doesNotMatch(pintarDetalle(t), /Un ticket mixto no se corrige/, 'en reportes (solo consulta) no hay nada que explicar');
    // Una pieza de un mixto: sin elegir cómo se devuelve (siempre efectivo, del cajón) y con la nota.
    const mixto = formularioPieza(1, 1, null, 'mixto');
    assert.doesNotMatch(mixto, /<select/);
    assert.doesNotMatch(mixto, /devolver-en/);
    assert.match(mixto, /se devuelve en efectivo, del cajón/);
    assert.match(formularioPieza(1, 1, null, 'tarjeta'), /<select class="devolver-en"/);
    assert.doesNotMatch(formularioPieza(1, 1, null, 'efectivo'), /<select/);
    // El de otra forma conserva «Efectivo recibido / cambio».
    assert.match(pintarDetalle({ ...t, forma_pago: 'efectivo' }), /Efectivo recibido \/ cambio/);
  } finally {
    if (previo) Object.defineProperty(globalThis, 'document', previo); else delete (globalThis as any).document;
  }
});

test('#956 el comprobante de una pieza devuelta de un mixto sale en efectivo y el de la cancelación lleva las dos partes', async () => {
  const { comprobanteDevolucion, comprobanteCancelacion } = await import('../public/ticket.js');
  const t: any = { creado_en: '2026-11-26T10:00:00Z', forma_pago: 'mixto', total: 30000, dolarones: 0, dolarones_devueltos: 0, devuelto: 0, anticipo: 0, efectivo: 10000, cambio: 0,
    cancelada_caja: 'Caja 1', cancelada_por: 'cajero', cancelada_en: '2026-11-26T10:05:00Z', motivo_cancelacion: 'motivo',
    lineas: [{ nombre: 'Pieza', precio: 30000, cantidad: 1, cancelada_cantidad: 0 }],
    devoluciones: [{ id: 'x', nombre: 'Pieza', cantidad: 1, importe: 10000, dolarones: 0, caja: 'Caja 1', autor: 'cajero', motivo: 'm', creado_en: '2026-11-26T10:01:00Z' }] };
  assert.equal(comprobanteDevolucion(t, 0).forma_pago, 'efectivo');
  const cancelacion = comprobanteCancelacion(t);
  assert.equal(cancelacion.en_efectivo, 10000);
  assert.equal(cancelacion.en_tarjeta, 20000);
  assert.equal((comprobanteCancelacion({ ...t, forma_pago: 'tarjeta' }) as any).en_tarjeta, undefined);
});

/* ---------- #1161: auditoría de posventa ---------- */

test('#1161 DIN-04 dos cancelaciones resueltas a distancia: cada una se avisa, la aprobada imprime su comprobante UNA vez y sobrevive a recargar', async () => {
  const c = montar();
  const ahora = new Date().toISOString();
  c.servidor.cancelada = true;   // el ticket que trae el servidor ya está cancelado (la aprobada)
  c.servidor.pedidas = [
    { id: 'SOL-1', tipo: 'cancelacion', estado: 'aprobada', venta_id: 'VENTA-0001', creado_en: ahora, resuelto_en: ahora, hecha: true },
    { id: 'SOL-2', tipo: 'cancelacion', estado: 'rechazada', venta_id: 'VENTA-0002', creado_en: ahora, resuelto_en: ahora, rechazo: 'Pasó el corte: vuelve a pedirla.', hecha: false },
  ];
  const avisos: string[] = [];
  const aviso = c.$('aviso');
  Object.defineProperty(aviso, 'textContent', { get: () => avisos.at(-1) ?? '', set: (v: string) => { avisos.push(v); } });
  await c.revisarDevoluciones();   // lo que hace la caja al cargar: no depende de la memoria de la página
  assert.equal(c.impresos.length, 1);
  assert.equal(c.impresos[0].titulo, 'CANCELACION DE TICKET');
  assert.ok(avisos.some((a) => /Gerencia aprobó la cancelación del ticket\. Devuelve \$50 en efectivo/.test(a)), avisos.join(' | '));
  assert.ok(avisos.some((a) => /No se canceló el ticket: Pasó el corte/.test(a)), 'la segunda no pisa a la primera');
  await c.revisarDevoluciones();
  assert.equal(c.impresos.length, 1, 'no se reimprime');
});

test('#1161 DIN-04 una cancelación aprobada sin que el ticket quedara cancelado no se da por hecha ni imprime', async () => {
  const c = montar();
  const ahora = new Date().toISOString();
  c.servidor.pedidas = [{ id: 'SOL-1', tipo: 'cancelacion', estado: 'aprobada', venta_id: 'VENTA-0001', creado_en: ahora, resuelto_en: ahora, hecha: false }];
  await c.revisarDevoluciones();
  assert.equal(c.impresos.length, 0);
  assert.doesNotMatch(c.$('aviso').textContent, /aprobó/);
});

test('#1161 DIN-10 cancelar completo un ticket con tarjeta o transferencia dice por dónde regresa el dinero, no «Devuelve»', async () => {
  for (const [forma, esperado] of [['tarjeta', /^Ticket cancelado\. Cancela \$50 en la terminal \(no sale del cajón\)/],
    ['transferencia', /^Ticket cancelado\. Gerencia regresa \$50 por transferencia \(no sale del cajón\)/],
    ['efectivo', /^Ticket cancelado\. Devuelve \$50 en efectivo y regresa/]] as const) {
    const c = montar();
    c.servidor.ticket = (e) => ({ ...ticketServidor(e), forma_pago: forma });
    await c.abrirTicket('VENTA-0001');
    const pendiente = c.clic({ confirmarTodo: '' });
    c.servidor.cancelada = true;
    c.servidor.solicitud.resolver(respuesta({ id: 'DEV-1', devuelto: 5000, forma_pago: forma }, 200));
    await pendiente;
    assert.match(c.$('ticket-aviso').textContent, esperado);
  }
  const { formularioTodo, comoRegresa } = await import('../public/ticket.js');
  assert.match(formularioTodo(null, 'tarjeta'), /se cancela en la terminal, no sale del cajón/);
  assert.match(formularioTodo(null, 'transferencia'), /gerencia lo regresa por transferencia/);
  assert.match(formularioTodo(null, 'efectivo'), /sale del cajón, en efectivo/);
  assert.equal(comoRegresa(undefined), 'El dinero sale del cajón, en efectivo.');
});

test('#1161 DIN-11 pedir aprobación para devolver dinero de una pieza: sin TypeError y el PIN queda con el foco', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  const pin = elemento();
  let celdaPintada = '';
  const pide = c.clic({ confirmarLinea: '1' }, {
    form: { '.devolver-en': elemento({ value: 'efectivo' }) },
    // Como el DOM real: al reemplazar el contenido de la celda, el formulario queda sin padre.
    conFormulario: (formEl: any) => {
      let suelto = false;
      const celda = elemento({ querySelector: (s: string) => (s === '.pin-dueno' ? pin : null) });
      Object.defineProperty(celda, 'innerHTML', { get: () => celdaPintada, set: (v: string) => { celdaPintada = v; suelto = true; } });
      Object.defineProperty(formEl, 'parentElement', { get: () => (suelto ? null : celda) });
    },
  });
  c.servidor.solicitud.resolver(respuesta({ error: 'Pide al supervisor.', requiere_aprobacion: true, duenos: [{ correo: 's@x', nombre: 'Sup' }] }, 403));
  await pide;   // sin el arreglo: TypeError (form.parentElement es null)
  assert.match(celdaPintada, /Aprobar con PIN/);
  assert.equal(pin.enfocado, 1);
});

const solicitud = (extra: Record<string, unknown> = {}) => ({ id: 'CUP-1', tipo: 'cupon', estado: 'aprobada', venta_id: null, en_cupon: null, importe_cupon: 20000,
  rechazo: null, creado_en: new Date().toISOString(), resuelto_en: new Date().toISOString(), ...extra });

test('#1241 cupón aprobado a distancia: se imprime solo, una vez, y queda para reimprimir; pendiente se puede quitar', async () => {
  const c = montar();
  c.servidor.pedidas = [solicitud({ estado: 'pendiente', resuelto_en: null })];
  await c.revisarDevoluciones();
  assert.equal(c.vales.length, 0);
  assert.match(c.$('cupon-pedidos').innerHTML, /D200 · esperando a gerencia[\s\S]*data-quitar-cupon="CUP-1"/);
  c.servidor.pedidas = [solicitud()];
  c.servidor.solicitud.resolver(respuesta({ cupon: { codigo: 'DP-X' }, duplicada: true }));
  await c.revisarDevoluciones();
  await c.revisarDevoluciones();
  assert.deepEqual(c.vales, [{ codigo: 'DP-X' }]);
  assert.match(c.$('aviso').textContent, /Gerencia aprobó el cupón de D200: ya se imprimió/);
  assert.match(c.$('cupon-pedidos').innerHTML, /data-imprimir-cupon="CUP-1"/);
});

test('#1241 si el servidor falla al traer el cupón aprobado no se da por mostrado: la siguiente vuelta lo imprime', async () => {
  const c = montar();
  c.servidor.pedidas = [solicitud()];
  c.servidor.solicitud.resolver(respuesta({}, 500));
  await c.revisarDevoluciones();
  assert.equal(c.vales.length, 0);
  assert.equal(c.$('aviso').textContent, '');
  c.servidor.solicitud = diferida();
  c.servidor.solicitud.resolver(respuesta({ cupon: { codigo: 'DP-X' } }));
  await c.revisarDevoluciones();
  assert.equal(c.vales.length, 1);
});

test('#1241 rechazado o resuelto hace rato no imprime nada y lo dice', async () => {
  const c = montar();
  c.servidor.pedidas = [solicitud({ estado: 'rechazada' })];
  await c.revisarDevoluciones();
  assert.match(c.$('aviso').textContent, /Gerencia rechazó el cupón de D200\./);
  const viejo = new Date(Date.now() - 45 * 60_000).toISOString();
  c.servidor.pedidas = [solicitud({ id: 'CUP-2', creado_en: viejo, resuelto_en: viejo })];
  await c.revisarDevoluciones();
  assert.match(c.$('aviso').textContent, /imprímelo en «Más opciones»/);
  assert.equal(c.vales.length, 0);
});

test('#1241 devolución en cupón fuera de plazo: pedirla avisa que no se entregue nada; aprobada imprime el cupón y manda la pieza al anaquel', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  const pide = c.clic({ cuponLinea: '1', solicitarCupon: '' });
  c.servidor.solicitud.resolver(respuesta({ pendiente: true, solicitud_id: 'UUID-1' }, 202));
  await pide;
  await new Promise((ok) => setImmediate(ok));   // la vuelta que dispara la solicitud termina antes de la siguiente
  assert.equal(c.vales.length, 0);
  assert.match(c.$('ticket-aviso').textContent, /Solicitud enviada a gerencia: no entregues nada todavía/);
  c.servidor.solicitud = diferida();
  c.servidor.solicitud.resolver(respuesta({ codigo: 'DP-Y' }));
  c.servidor.pedidas = [solicitud({ id: 'UUID-1', tipo: 'devolucion', en_cupon: 1, venta_id: 'VENTA-0001' })];
  await c.revisarDevoluciones();
  assert.deepEqual(c.vales, [{ codigo: 'DP-Y' }]);
  assert.ok(c.servidor.peticiones.includes('POST /api/ventas/VENTA-0001/cupon/UUID-1'));
  assert.match(c.$('ticket-aviso').textContent, /ya se imprimió\. No sale dinero del cajón: regresa la pieza al anaquel/);
});

/* ---------- #1214: Dolarones de la compra que ya se gastaron ---------- */

/** Un campo del formulario que recuerda el desglose que le ponen debajo; `visto` es lo que después encuentra la caja con [data-gastados]. */
function conDesglose() {
  const puesto: { html: string } = { html: '' };
  const campos: Record<string, any> = { '.motivo-cancelar': elemento({ value: 'motivo', insertAdjacentHTML: (_d: string, h: string) => { puesto.html = h; } }) };
  Object.defineProperty(campos, '[data-gastados]', { get: () => { const n = /data-gastados="(\d+)"/.exec(puesto.html)?.[1]; return n ? { dataset: { gastados: n } } : null; } });
  return { puesto, campos };
}
const DESGLOSE = { valor: 5000, gastados: 500, devuelve: 4500, dolarones: 0 };

test('#1214 quien aprueba con su sesión: el primer toque enseña el desglose sin devolver nada y el segundo manda lo que se vio', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  const { puesto, campos } = conDesglose();
  const conFormulario = (f: any) => { f.querySelector = (s: string) => campos[s] ?? null; };
  const primero = c.clic({ confirmarTodo: '' }, { conFormulario });
  c.servidor.solicitud.resolver(respuesta({ error: 'Los Dolarones ganados…', confirmar_descuento: true, desglose: DESGLOSE }, 409));
  await primero;
  assert.equal(c.servidor.cuerpos[0].descuento, 0);
  assert.equal(c.impresos.length, 0);
  assert.match(puesto.html, /\$50\.00[\s\S]*\$5\.00[\s\S]*\$45\.00/);
  assert.match(puesto.html, /Todavía no se devuelve nada/);

  c.servidor.solicitud = diferida();
  const segundo = c.clic({ confirmarTodo: '' }, { conFormulario });
  c.servidor.cancelada = true;
  c.servidor.ticket = (e) => ({ ...ticketServidor(e), cancelada_descontado: 500 });
  c.servidor.solicitud.resolver(respuesta({ devuelto: 4500, descontado: 500, forma_pago: 'efectivo' }, 200));
  await segundo;
  assert.equal(c.servidor.cuerpos[1].descuento, 500);
  assert.match(c.$('ticket-aviso').textContent, /Devuelve \$45 en efectivo y regresa las piezas al anaquel\. Se descontaron \$5 de Dolarones ya gastados\./);
  assert.deepEqual([c.impresos[0].dinero, c.impresos[0].descontado], [4500, 500]);
});

test('#1214 pieza defectuosa con PIN: la petición la lleva las dos veces y el aviso manda apartarla, no al anaquel', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  const pide = c.clic({ confirmarLinea: '1' }, { form: { '.defectuosa': { checked: true } } });
  c.servidor.solicitud.resolver(respuesta({ error: 'la aprueba gerencia', requiere_aprobacion: true, duenos: [], desglose: { ...DESGLOSE, gastados: 0, perdonados: 500, devuelve: 5000 } }, 403));
  await pide;
  c.servidor.solicitud = diferida();
  const pendiente = c.clic({ aprobarPin: '' }, { panel: { '[data-gastados]': { dataset: { gastados: '0' } } } });
  c.servidor.solicitud.resolver(respuesta({ id: 'DEV-1', devuelto: 5000, defectuosa: true, forma_pago: 'efectivo' }, 200));
  await pendiente;
  assert.deepEqual(c.servidor.cuerpos.map((x) => [x.defectuosa, x.descuento]), [[true, 0], [true, 0]]);
  assert.match(c.$('ticket-aviso').textContent, /Devuelve \$50 en efectivo y aparta la pieza con lo dañado \(no regresa al anaquel\)/);
});

test('#1214 abonar a la cuenta: no imprime cupón, imprime el comprobante del abono y dice que no sale dinero', async () => {
  const c = montar();
  await c.abrirTicket('VENTA-0001');
  const pendiente = c.clic({ cuponLinea: '1', aCuenta: '' });
  c.servidor.ticket = (e) => { const t = ticketServidor(e); return { ...t, devoluciones: [{ ...t.devoluciones[0], id: 'DEV-9', lote_id: 'DEV-9', importe: 0, cupon: 4500, descontado: 500, abono: 4500 }] }; };
  c.servidor.solicitud.resolver(respuesta({ id: 'DEV-9', abono: { id: 'DEV-9', importe: 4500 }, dolarones: 0, descontado: 500 }, 201));
  await pendiente;
  assert.equal(c.servidor.cuerpos[0].a_cuenta, true);
  assert.equal(c.vales.length, 0);
  assert.deepEqual([c.impresos[0].abono, c.impresos[0].descontado, c.impresos[0].dinero, c.impresos[0].piezas[0].importe], [4500, 500, 0, 5000]);
  assert.match(c.$('ticket-aviso').textContent, /Se abonaron D45 a la cuenta del socio: ya los puede usar\. No sale dinero del cajón: regresa la pieza al anaquel\. Se descontaron \$5.*Comprobante impreso/);
});
