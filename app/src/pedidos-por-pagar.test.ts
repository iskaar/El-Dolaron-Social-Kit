// node --test src/pedidos-por-pagar.test.ts
// «Pedidos por pagar» del portal (#1130): la lista de rutas de ticket de este navegador (localStorage), su consulta, la sección que las muestra con
// «Pagar» y «Cancelar», y el botón «Cancelar pedido» de la página del ticket. Navegador de mentira: localStorage, fetch y un DOM mínimo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as lista from '../public/pedidos-por-pagar.js';

const ruta = (c: string) => `/pedido/${c.repeat(43)}`;
const R = { a: ruta('a'), b: ruta('b'), c: ruta('c'), d: ruta('d'), e: ruta('e'), f: ruta('f') };
const LLAVE = 'pedidos-por-pagar';

const poner = (nombre: string, valor: unknown) => Object.defineProperty(globalThis, nombre, { value: valor, configurable: true, writable: true });
const quitar = (...nombres: string[]) => { for (const n of nombres) delete (globalThis as Record<string, unknown>)[n]; };
const almacen = (datos: Record<string, string>) => ({ setItem: (k: string, v: string) => { datos[k] = v; }, getItem: (k: string) => datos[k] ?? null, removeItem: (k: string) => { delete datos[k]; } });

/** Un navegador: localStorage y sessionStorage compartidos por las «pestañas» que lo usen. */
function navegador() {
  const local: Record<string, string> = {}, sesion: Record<string, string> = {};
  poner('localStorage', almacen(local)); poner('sessionStorage', almacen(sesion));
  return { local, sesion, guardadas: () => JSON.parse(local[LLAVE] ?? '[]') as string[], restaurar: () => quitar('localStorage', 'sessionStorage') };
}

test('guardarRuta: las más nuevas al final, sin repetir, con tope de 5; solo rutas con forma de ticket', () => {
  const nav = navegador();
  try {
    for (const c of ['a', 'b', 'c', 'd', 'e']) lista.guardarRuta(R[c as 'a']);
    assert.deepEqual(nav.guardadas(), [R.a, R.b, R.c, R.d, R.e]);
    lista.guardarRuta(R.f);   // la sexta saca a la más vieja
    assert.deepEqual(nav.guardadas(), [R.b, R.c, R.d, R.e, R.f]);
    lista.guardarRuta(R.c);   // repetida: pasa a ser la más nueva, no se duplica
    assert.deepEqual(nav.guardadas(), [R.b, R.d, R.e, R.f, R.c]);
    for (const mala of ['', 'x', '/pedido/corta', `${R.a}x`, `https://malo.example${R.a}`, `/pedido/${'a'.repeat(42)}!`, null, undefined, 42])
      lista.guardarRuta(mala as never);
    assert.deepEqual(nav.guardadas(), [R.b, R.d, R.e, R.f, R.c]);
    assert.deepEqual(lista.rutasGuardadas(), [R.b, R.d, R.e, R.f, R.c]);
    // Nunca nombre, teléfono, correo ni dirección: lo guardado es solo un arreglo de rutas.
    assert.match(nav.local[LLAVE], /^\[("\/pedido\/[A-Za-z0-9_-]{43}",?)+\]$/);
  } finally { nav.restaurar(); }
});

test('quitarRuta y limpieza: la última ruta quitada borra la llave; lo guardado dañado se ignora', () => {
  const nav = navegador();
  try {
    lista.guardarRuta(R.a); lista.guardarRuta(R.b);
    lista.quitarRuta(R.a);
    assert.deepEqual(nav.guardadas(), [R.b]);
    lista.quitarRuta(R.b);
    assert.equal(LLAVE in nav.local, false);
    lista.quitarRuta(R.c);   // una que no está: nada pasa
    for (const dañado of ['no es json', '{"a":1}', '"/pedido/x"', 'null', JSON.stringify([R.a, 'x', 3, null, `${R.b}x`, R.a])]) {
      nav.local[LLAVE] = dañado;
      assert.deepEqual(lista.rutasGuardadas(), dañado.includes(R.a) ? [R.a] : [], dañado);
    }
  } finally { nav.restaurar(); }
});

test('si queda la ruta del sessionStorage de antes, se adopta como la más nueva y se quita; una mal formada solo se quita', () => {
  const nav = navegador();
  try {
    lista.guardarRuta(R.a);
    nav.sesion['ticket-en-linea'] = R.b;
    assert.deepEqual(lista.rutasGuardadas(), [R.a, R.b]);
    assert.deepEqual(nav.guardadas(), [R.a, R.b]);
    assert.equal('ticket-en-linea' in nav.sesion, false);
    nav.sesion['ticket-en-linea'] = 'https://malo.example/pedido/x';
    assert.deepEqual(lista.rutasGuardadas(), [R.a, R.b]);
    assert.equal('ticket-en-linea' in nav.sesion, false);
    // Ya estaba en la lista: no se repite.
    nav.sesion['ticket-en-linea'] = R.a;
    assert.deepEqual(lista.rutasGuardadas(), [R.a, R.b]);
  } finally { nav.restaurar(); }
});

test('dos pestañas del mismo navegador comparten la lista: lo que guarda una lo ve la otra y lo que quita una desaparece en la otra', () => {
  const nav = navegador();
  try {
    lista.guardarRuta(R.a);   // pestaña 1
    lista.guardarRuta(R.b);   // pestaña 2 (otra lectura de la misma lista)
    assert.deepEqual(lista.rutasGuardadas(), [R.a, R.b]);
    lista.quitarRuta(R.a);    // pestaña 1 cancela
    assert.deepEqual(lista.rutasGuardadas(), [R.b]);
  } finally { nav.restaurar(); }
});

test('sin almacenamiento (modo privado o bloqueado) nada lanza', () => {
  poner('localStorage', { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('bloqueado'); }, removeItem() { throw new Error('bloqueado'); } });
  poner('sessionStorage', { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('bloqueado'); }, removeItem() { throw new Error('bloqueado'); } });
  try {
    lista.guardarRuta(R.a); lista.quitarRuta(R.a);
    assert.deepEqual(lista.rutasGuardadas(), []);
  } finally { quitar('localStorage', 'sessionStorage'); }
  // Y sin los objetos siquiera (Node, sin navegador).
  assert.deepEqual(lista.rutasGuardadas(), []);
});

/** fetch de mentira: encola respuestas por orden; un Error se lanza. */
function red(...cola: any[]) {
  const llamadas: { url: string; metodo: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    llamadas.push({ url, metodo: init.method ?? 'GET' });
    const r = cola.shift();
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.cuerpo), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { llamadas, agregar: (...r: any[]) => cola.push(...r), restaurar: () => { globalThis.fetch = original; } };
}
const TICKET = (extra: Record<string, unknown> = {}) => ({ status: 200, cuerpo: { folio: 12, estado: 'por_pagar', total: 29000, url_pago: 'https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=1',
  lineas: [{ nombre: 'Chamarra Levis', precio: 25000 }, { nombre: 'Blusa floral', precio: 4000 }], codigos: ['ED-000123', 'ED-000124'], ...extra } });

test('consultarRuta: por pagar se queda; otro estado o 404 se quitan; sin red o 5xx NO se borra', async () => {
  const nav = navegador(); const r = red();
  try {
    for (const [respuesta, estado, seQueda] of [
      [TICKET(), 'por_pagar', true],
      [TICKET({ estado: 'confirmando' }), 'fuera', false],
      [TICKET({ estado: 'cancelado' }), 'fuera', false],
      [{ status: 404, cuerpo: { error: 'Ticket no encontrado.' } }, 'fuera', false],
      [{ status: 503, cuerpo: { error: 'Servicio no disponible.' } }, 'sin_respuesta', true],
      [{ status: 502, cuerpo: {} }, 'sin_respuesta', true],
      [new TypeError('Failed to fetch'), 'sin_respuesta', true],
    ] as const) {
      lista.guardarRuta(R.a);
      r.agregar(respuesta);
      const x = await lista.consultarRuta(R.a);
      assert.equal(x.estado, estado);
      assert.equal(lista.rutasGuardadas().includes(R.a), seQueda, `${estado}: ${seQueda ? 'se queda' : 'se quita'}`);
      lista.quitarRuta(R.a);
    }
    // La consulta pide el ticket de esa clave, sin cookies ni credenciales.
    assert.equal(r.llamadas[0].url, `/api/en-linea/ticket/${'a'.repeat(43)}`);
    // Sin rutas guardadas no hay red.
    r.llamadas.length = 0;
    assert.deepEqual(await lista.consultarPendientes(), []);
    assert.equal(r.llamadas.length, 0);
  } finally { r.restaurar(); nav.restaurar(); }
});

test('resultadoDeCancelar: 200 cancelado y 404 quitan la ruta; 409 solo si ya no está por pagar; 5xx y 503 la dejan', () => {
  const v = lista.resultadoDeCancelar;
  assert.deepEqual(v({ status: 200, cuerpo: { estado: 'cancelado' } }, 12), { listo: true, quitar: true, texto: 'Cancelaste el pedido P-12. Las piezas ya volvieron a la venta.' });
  assert.deepEqual(v({ status: 404, cuerpo: { error: 'Ticket no encontrado.' } }, 12), { listo: false, quitar: true, texto: 'Ya no encontramos este pedido.' });
  assert.deepEqual(v({ status: 409, cuerpo: { estado: 'confirmando', error: 'Tu pago ya se registró.' } }, 12), { listo: false, quitar: true, texto: 'Tu pago ya se registró.' });
  assert.deepEqual(v({ status: 409, cuerpo: { estado: 'por_pagar', error: 'Tu pedido cambió.' } }, 12), { listo: false, quitar: false, texto: 'Tu pedido cambió.' });
  assert.deepEqual(v({ status: 503, cuerpo: { error: 'No pudimos confirmar si ya pagaste.' } }, 12), { listo: false, quitar: false, texto: 'No pudimos confirmar si ya pagaste.' });
  assert.deepEqual(v({ status: 500, cuerpo: {} }, 12), { listo: false, quitar: false, texto: 'No pudimos cancelar. Intenta de nuevo.' });
});

/* ---------- la sección del portal, contra un DOM mínimo ---------- */

class Nodo {
  hidden = false; textContent = ''; className = ''; href = ''; rel = ''; type = ''; disabled = false; hijos: Nodo[] = [];
  oyentes: Record<string, (e?: any) => any> = {}; attrs: Record<string, string> = {};
  tag: string;
  constructor(tag = 'div') { this.tag = tag; }
  addEventListener(tipo: string, f: (e?: any) => any) { this.oyentes[tipo] = f; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  append(...h: Nodo[]) { this.hijos.push(...h); }
  replaceChildren(...h: Nodo[]) { this.hijos = h; }
  /** Todo el texto que se ve, de este nodo para abajo. */
  texto(): string { return [this.textContent, ...this.hijos.map((h) => h.texto())].filter(Boolean).join(' | '); }
  buscar(clase: string): Nodo[] { return [...(this.className.split(' ').includes(clase) ? [this] : []), ...this.hijos.flatMap((h) => h.buscar(clase))]; }
}
function pantalla() {
  const nodos = new Map<string, Nodo>();
  const sel = (s: string) => nodos.get(s) ?? nodos.set(s, new Nodo()).get(s)!;
  const seccion: any = Object.assign(new Nodo('section'), { hidden: true, querySelector: (s: string) => sel(s) });
  const dialogo: any = Object.assign(new Nodo('dialog'), { abierto: false, showModal() { this.abierto = true; }, close() { this.abierto = false; }, querySelector: (s: string) => sel(`dlg ${s}`) });
  const globales: Record<string, (e?: any) => any> = {};
  const documento: any = { getElementById: (id: string) => (id === 'por-pagar' ? seccion : id === 'por-pagar-cancelar' ? dialogo : null),
    createElement: (tag: string) => new Nodo(tag), addEventListener: (t: string, f: any) => { globales[`doc:${t}`] = f; }, visibilityState: 'visible' };
  poner('document', documento);
  poner('addEventListener', (t: string, f: any) => { globales[t] = f; });
  return { sel, seccion, dialogo, globales, lista: () => sel('.por-pagar-lista'), aviso: () => sel('.por-pagar-aviso'), falla: () => sel('.por-pagar-falla'),
    si: () => sel('dlg .cancelar-si'), no: () => sel('dlg .cancelar-no'), pregunta: () => sel('dlg .cancelar-pregunta'), error: () => sel('dlg .cancelar-error'),
    restaurar: () => quitar('document', 'addEventListener') };
}
const esperar = () => new Promise((r) => setImmediate(r));
const tarjetas = (p: ReturnType<typeof pantalla>) => p.lista().hijos;

test('la sección: sin rutas no se ve y no hay red; con rutas muestra folio, piezas, total, «Pagar» y «Cancelar», el más nuevo primero', async () => {
  const nav = navegador(); const r = red(); const p = pantalla();
  try {
    lista.iniciarPorPagar();
    await esperar();
    assert.equal(p.seccion.hidden, true);
    assert.equal(r.llamadas.length, 0);
    lista.guardarRuta(R.a); lista.guardarRuta(R.b);
    r.agregar(TICKET({ folio: 11 }), TICKET({ folio: 12, total: 4000, lineas: [{ nombre: '<img src=x onerror=alert(1)>', precio: 4000 }] }));
    await p.globales['doc:visibilitychange']();   // volver a la pestaña
    await esperar();
    assert.equal(p.seccion.hidden, false);
    assert.equal(tarjetas(p).length, 2);
    // El más nuevo (B, folio 12) primero; el nombre es texto, nunca HTML.
    assert.match(tarjetas(p)[0].texto(), /P-12 · \$40 \| <img src=x onerror=alert\(1\)> · \$40/);
    assert.match(tarjetas(p)[1].texto(), /P-11 · \$290 \| Chamarra Levis · \$250 \| Blusa floral · \$40/);
    const [pagar] = tarjetas(p)[1].buscar('por-pagar-pagar');
    assert.equal(pagar.tag, 'a');
    assert.equal(pagar.href, TICKET().cuerpo.url_pago);
    assert.equal(pagar.rel, 'noopener');
    assert.equal(tarjetas(p)[1].buscar('por-pagar-cancelar')[0].attrs['aria-label'], 'Cancelar el pedido P-11');
    for (const t of tarjetas(p)) assert.equal(JSON.stringify(t).includes('a'.repeat(43)), false, 'la clave del ticket no se muestra');
  } finally { r.restaurar(); nav.restaurar(); p.restaurar(); }
});

test('la sección: «Pagar» solo con una url_pago https; un pedido que ya no está por pagar sale de la lista y de la memoria', async () => {
  const nav = navegador(); const r = red(); const p = pantalla();
  try {
    lista.guardarRuta(R.a); lista.guardarRuta(R.b); lista.guardarRuta(R.c);
    r.agregar(TICKET({ url_pago: 'javascript:alert(1)' }), TICKET({ estado: 'confirmando' }), { status: 404, cuerpo: {} });
    lista.iniciarPorPagar();
    await esperar(); await esperar();
    assert.equal(tarjetas(p).length, 1);
    assert.equal(tarjetas(p)[0].buscar('por-pagar-pagar').length, 0);
    assert.equal(tarjetas(p)[0].buscar('por-pagar-cancelar').length, 1);
    assert.deepEqual(nav.guardadas(), [R.a]);   // solo queda la que sigue por pagar
  } finally { r.restaurar(); nav.restaurar(); p.restaurar(); }
});

test('la sección sin red: no borra nada, avisa y no inventa pedidos; al volver la red se carga solo', async () => {
  const nav = navegador(); const r = red(); const p = pantalla();
  try {
    lista.guardarRuta(R.a); lista.guardarRuta(R.b);
    r.agregar(new TypeError('Failed to fetch'), { status: 503, cuerpo: {} });
    lista.iniciarPorPagar();
    await esperar(); await esperar();
    assert.deepEqual(nav.guardadas(), [R.a, R.b]);
    assert.equal(tarjetas(p).length, 0);
    assert.equal(p.seccion.hidden, false, 'se ve, para decir que no se pudo revisar');
    assert.match(p.falla().textContent, /No pudimos revisar todos tus pedidos por pagar\. Revisa tu red\./);
    r.agregar(TICKET({ folio: 5 }), TICKET({ folio: 6 }));
    await p.globales.online();
    await esperar();
    assert.equal(tarjetas(p).length, 2);
    assert.equal(p.falla().textContent, '');
  } finally { r.restaurar(); nav.restaurar(); p.restaurar(); }
});

async function conUnPedido() {
  const nav = navegador(); const r = red(); const p = pantalla();
  lista.guardarRuta(R.a);
  r.agregar(TICKET({ folio: 12 }));
  lista.iniciarPorPagar();
  await esperar(); await esperar();
  assert.equal(tarjetas(p).length, 1);
  return { nav, r, p };
}
const tocarCancelar = (p: ReturnType<typeof pantalla>) => tarjetas(p)[0].buscar('por-pagar-cancelar')[0].oyentes.click();

test('cancelar desde la sección: pide confirmar en su diálogo, cancela, quita la ruta y avisa; «No, regresar» no cancela nada', async () => {
  const { nav, r, p } = await conUnPedido();
  try {
    r.llamadas.length = 0;
    tocarCancelar(p);
    assert.equal(p.dialogo.abierto, true);
    assert.match(p.pregunta().textContent, /^¿Cancelar el pedido P-12\? Las piezas vuelven a la venta\. No se te cobra nada\.$/);
    p.no().oyentes.click();
    assert.deepEqual([p.dialogo.abierto, r.llamadas.length], [false, 0]);
    tocarCancelar(p);
    r.agregar({ status: 200, cuerpo: { folio: 12, estado: 'cancelado' } });
    await p.si().oyentes.click();
    assert.deepEqual(r.llamadas, [{ url: `/api/en-linea/ticket/${'a'.repeat(43)}/cancelar`, metodo: 'POST' }]);
    assert.equal(p.dialogo.abierto, false);
    assert.equal(p.aviso().textContent, 'Cancelaste el pedido P-12. Las piezas ya volvieron a la venta.');
    assert.equal(tarjetas(p).length, 0);
    assert.deepEqual(nav.guardadas(), []);
    assert.equal(p.seccion.hidden, false, 'la sección sigue a la vista con su aviso');
    assert.equal(p.si().disabled, false);
  } finally { r.restaurar(); nav.restaurar(); p.restaurar(); }
});

test('cancelar con el pago ya registrado (409): la ruta se quita y el mensaje es el del servidor; con Mercado Pago sin respuesta (503) o sin red, queda todo y se puede reintentar', async () => {
  const { nav, r, p } = await conUnPedido();
  try {
    tocarCancelar(p);
    r.agregar({ status: 503, cuerpo: { error: 'No pudimos confirmar si ya pagaste. Intenta de nuevo en un momento.' } }, new TypeError('Failed to fetch'));
    await p.si().oyentes.click();
    assert.equal(p.error().textContent, 'No pudimos confirmar si ya pagaste. Intenta de nuevo en un momento.');
    assert.deepEqual([p.dialogo.abierto, tarjetas(p).length, nav.guardadas()], [true, 1, [R.a]]);
    await p.si().oyentes.click();
    assert.match(p.error().textContent, /^No pudimos conectar\. Revisa tu red/);
    assert.deepEqual([tarjetas(p).length, nav.guardadas()], [1, [R.a]]);
    r.agregar({ status: 409, cuerpo: { folio: 12, estado: 'confirmando', error: 'Tu pago ya se registró, así que el pedido no se cancela. Tu ticket está en tu correo.' } });
    await p.si().oyentes.click();
    assert.equal(p.dialogo.abierto, false);
    assert.equal(p.aviso().textContent, 'Tu pago ya se registró, así que el pedido no se cancela. Tu ticket está en tu correo.');
    assert.deepEqual([tarjetas(p).length, nav.guardadas()], [0, []]);
  } finally { r.restaurar(); nav.restaurar(); p.restaurar(); }
});

test('con el HTML viejo en caché y este script nuevo (sin la sección) no pasa nada', async () => {
  const nav = navegador(); const r = red();
  poner('document', { getElementById: () => null });
  try {
    lista.guardarRuta(R.a);
    const x = lista.iniciarPorPagar();
    await x.cargar();
    assert.equal(r.llamadas.length, 0);
  } finally { quitar('document'); r.restaurar(); nav.restaurar(); }
});

/* ---------- las páginas ---------- */

test('portal.html: la sección «Pedidos por pagar» va antes de «Mis apartados» y fuera del monedero (con o sin sesión); su diálogo tiene lo que el módulo busca; accesibilidad', () => {
  const html = readFileSync('public/portal.html', 'utf8');
  const js = readFileSync('public/pedidos-por-pagar.js', 'utf8');
  assert.ok(html.indexOf('id="por-pagar"') < html.indexOf('id="monedero"'), 'fuera y antes del monedero');
  assert.ok(html.indexOf('id="por-pagar"') < html.indexOf('id="apartados"'));
  assert.match(html, /<section id="por-pagar" class="por-pagar" hidden aria-labelledby="titulo-por-pagar">/);
  assert.match(html, /<p class="por-pagar-aviso nota" role="status" aria-live="polite"><\/p>/);
  assert.match(html, /<dialog id="por-pagar-cancelar" aria-labelledby="por-pagar-cancelar-titulo">/);
  const dialogo = /<dialog id="por-pagar-cancelar"[\s\S]*?<\/dialog>/.exec(html)![0];
  for (const clase of ['cancelar-pregunta', 'cancelar-error', 'cancelar-si', 'cancelar-no']) assert.ok(dialogo.includes(`class="${clase}`) || dialogo.includes(`${clase} `) || dialogo.includes(`${clase}"`), clase);
  assert.match(dialogo, /class="cancelar-error apartar-error" role="alert"/);
  for (const sel of ['.por-pagar-lista', '.por-pagar-aviso', '.por-pagar-falla']) assert.ok(html.includes(sel.slice(1)), sel);
  assert.match(js, /getElementById\('por-pagar'\)/);
  assert.match(js, /getElementById\('por-pagar-cancelar'\)/);
  // Los enlaces de «Ver pedidos por pagar» y el módulo cargado desde el portal.
  assert.match(html, /<a class="apartar-pendiente boton-enlace" href="#por-pagar" hidden>Ver pedidos por pagar<\/a>/);
  assert.match(html, /<a class="contacto-pendiente boton-enlace" href="#por-pagar" hidden>Ver pedidos por pagar<\/a>/);
  assert.match(readFileSync('public/portal.js', 'utf8'), /import \{ iniciarPorPagar \} from '\.\/pedidos-por-pagar\.js';[\s\S]*\niniciarPorPagar\(\);/);
  // Todo lo que viene del servidor entra con textContent: nada de innerHTML con datos.
  assert.equal(/innerHTML|insertAdjacentHTML|outerHTML/.test(js), false);
  assert.equal(/\bconfirm\(|\balert\(/.test(js), false);
});

test('ticket.html: «Cancelar pedido» oculto de entrada, con su diálogo propio y su aviso accesible', () => {
  const html = readFileSync('public/ticket.html', 'utf8');
  assert.match(html, /<button id="ticket-cancelar-abrir" class="secundario ticket-cancelar" type="button" hidden>Cancelar pedido<\/button>/);
  assert.match(html, /<dialog id="ticket-cancelar" aria-labelledby="ticket-cancelar-titulo">/);
  assert.match(html, /<p id="ticket-cancelar-error" class="cancelar-error apartar-error" role="alert"><\/p>/);
  assert.equal(/\bconfirm\(/.test(readFileSync('public/ticket-cliente.js', 'utf8')), false);
});

test('ticket-cliente.js con el HTML viejo en caché (sin el botón ni el diálogo): sigue pintando el ticket', async () => {
  const nodo = () => ({ textContent: '', hidden: false, href: '', innerHTML: '', classList: { toggle() {} }, replaceChildren() {} });
  const nodos = new Map<string, ReturnType<typeof nodo>>();
  const NUEVOS = new Set(['ticket-cancelar-abrir', 'ticket-cancelar', 'ticket-cancelar-si', 'ticket-cancelar-no', 'ticket-cancelar-error']);
  const originales = { setTimeout: globalThis.setTimeout, fetch: globalThis.fetch };
  const clave = 'Z'.repeat(43);
  poner('document', { getElementById: (id: string) => (NUEVOS.has(id) ? null : nodos.get(id) ?? nodos.set(id, nodo()).get(id)), createElement: nodo });
  poner('location', { pathname: `/pedido/${clave}`, search: '' });
  poner('history', { replaceState() {} });
  globalThis.fetch = (async () => Response.json({ folio: 3, estado: 'por_pagar', lineas: [{ nombre: 'Lámpara', precio: 10000 }], faltantes: [], total: 10000, reembolsado: 0,
    cobrado: false, sin_reembolsar: 0, por_reembolsar: 0, entrega: 'tienda', recoge_en_nombre: 'Soledad', viernes_envio: null, guia: null, url_pago: 'https://mp/pagar' })) as typeof fetch;
  globalThis.setTimeout = ((() => 0) as unknown) as typeof setTimeout;
  try {
    await import(new URL('../public/ticket-cliente.js?viejo', import.meta.url).href);
    await esperar(); await esperar();
    assert.match(nodos.get('ticket-titulo')!.textContent, /Pedido P-3 · Por pagar/);
    assert.equal(nodos.get('ticket')!.hidden, false);
  } finally {
    globalThis.setTimeout = originales.setTimeout; globalThis.fetch = originales.fetch;
    quitar('document', 'location', 'history');
  }
});
