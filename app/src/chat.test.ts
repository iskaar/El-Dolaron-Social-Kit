// node --test src/chat.test.ts
// #1114: chat de la caja. Cada tienda ve solo lo suyo (mensajes internos y WhatsApp de clientes), el autor y la tienda los pone el servidor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO } from './prueba-d1.ts';
import { limpiarChat } from './chat.ts';
import { permiso, puede, type Usuario } from './cuentas.ts';
import { hayNuevo, marcaChat, tituloConversacion, mensajesNuevos } from '../public/chat.js';

const CAJERO = { soledad: 'cajerosoledad@prueba.mx', salk: 'cajerosalk@prueba.mx', romero: 'cajeroromero@prueba.mx' };

function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    (?, 'Ana', 'cajero', 1, '', '', ''), (?, 'Beto', 'cajero', 1, 'salk', '', ''), (?, 'Caro', 'cajero', 1, 'romero', '', '')`)
    .run(CAJERO.soledad, CAJERO.salk, CAJERO.romero);
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const escribir = async (correo: string, cuerpo: unknown) => { como(correo); return t.pedir('/api/chat', cuerpo); };
  const leer = async (correo: string, desde = 0) => { como(correo); const r = await t.pedir(`/api/chat?desde=${desde}`); assert.equal(r.status, 200, correo); return r.cuerpo as any; };
  const avisos = async (correo: string) => { como(correo); const r = await t.pedir('/api/avisos'); assert.equal(r.status, 200, correo); return r.cuerpo as any; };
  return { ...t, como, escribir, leer, avisos };
}

/* ---------- Sucursales ---------- */

test('un mensaje a todas lo ven las tres tiendas, con la tienda de la cuenta y el nombre del autor', async () => {
  const m = montar();
  // El navegador no decide tienda, autor ni gerencia: lo que mande de más se ignora.
  const r = await m.escribir(CAJERO.salk, { texto: '  ¿Alguien tiene bolsas grandes?  ', tienda: 'soledad', autor: 'otro@x.mx', gerencia: 1 });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  for (const correo of [CAJERO.soledad, CAJERO.salk, CAJERO.romero, DUENO]) {
    const { mensajes } = await m.leer(correo);
    assert.deepEqual(mensajes.map((x: any) => [x.tienda, x.para, x.gerencia, x.nombre, x.texto]), [['salk', '', 0, 'Beto', '¿Alguien tiene bolsas grandes?']], correo);
  }
  assert.equal(m.db.prepare('select autor from chat_mensajes').get()!.autor, CAJERO.salk);
  const propio = await m.leer(CAJERO.salk);
  assert.equal(propio.tienda, 'salk');
  assert.equal(propio.gerencia, false);
  assert.deepEqual(propio.tiendas, { soledad: 'Soledad', salk: 'Avenida Salk', romero: 'Coronel Romero' });
});

test('un mensaje directo solo lo ven la tienda que lo manda, la que lo recibe y gerencia', async () => {
  const m = montar();
  assert.equal((await m.escribir(CAJERO.salk, { texto: 'Te mando el bulto a las 5', para: 'romero' })).status, 201);
  assert.equal((await m.leer(CAJERO.salk)).mensajes.length, 1);
  assert.equal((await m.leer(CAJERO.romero)).mensajes.length, 1);
  assert.equal((await m.leer(DUENO)).mensajes.length, 1);
  assert.equal((await m.leer(CAJERO.soledad)).mensajes.length, 0, 'Soledad no ve un mensaje entre Salk y Romero');
  // Tampoco le marca «nuevo» a Soledad, ni a quien lo escribió.
  assert.equal((await m.avisos(CAJERO.soledad)).chat, 0);
  assert.equal((await m.avisos(CAJERO.salk)).chat, 0);
  assert.equal((await m.avisos(CAJERO.romero)).chat, 1);
});

test('gerencia escribe como gerencia y eso sí le marca «nuevo» a su misma tienda', async () => {
  const m = montar();
  assert.equal((await m.escribir(DUENO, { texto: 'Hoy cerramos a las 8' })).status, 201);
  const [mensaje] = (await m.leer(CAJERO.soledad)).mensajes;
  assert.equal(mensaje.gerencia, 1);
  assert.equal((await m.avisos(CAJERO.soledad)).chat, mensaje.id);
  assert.equal((await m.avisos(DUENO)).chat, 0, 'a quien lo escribió no');
});

test('`desde` trae solo lo nuevo; se rechaza el texto vacío o largo, una tienda que no existe y escribirse a la propia tienda', async () => {
  const m = montar();
  const uno = await m.escribir(CAJERO.soledad, { texto: 'uno' });
  await m.escribir(CAJERO.salk, { texto: 'dos' });
  assert.deepEqual((await m.leer(CAJERO.romero, uno.cuerpo.id)).mensajes.map((x: any) => x.texto), ['dos']);
  assert.deepEqual((await m.leer(CAJERO.romero, Number('nada'))).mensajes.map((x: any) => x.texto), ['uno', 'dos']);
  for (const cuerpo of [{ texto: '   ' }, { texto: 'x'.repeat(501) }, { texto: 'hola', para: 'tijuana' }, { texto: 'hola', para: 'salk' }, { para: 'romero' }, 'hola'])
    assert.equal((await m.escribir(CAJERO.salk, cuerpo)).status, 400, JSON.stringify(cuerpo));
  assert.equal(m.db.prepare('select count(*) as n from chat_mensajes').get()!.n, 2);
});

test('permisos: el chat es de caja (con PIN); capturista y revendedora no entran', () => {
  const con = (roles: Usuario['roles']) => ({ correo: 'x', nombre: '', roles, activo: true, caja: '', tienda: '', editar_inventario: false });
  for (const [ruta, metodo] of [['/api/chat', 'GET'], ['/api/chat', 'POST'], ['/api/chat/whatsapp', 'GET'], ['/api/chat/whatsapp/responder', 'POST']]) {
    const regla = permiso(ruta, metodo);
    assert.equal(regla, permiso('/api/avisos', 'GET'), ruta);
    assert.equal(puede(con(['cajero']), regla), true);
    assert.equal(puede(con(['capturista']), regla), false);
    assert.equal(puede(con(['revendedora']), regla), false);
  }
});

test('sin la migración, /api/avisos sigue contestando y el chat dice que no está activado', async () => {
  const m = montar();
  m.db.exec('drop table chat_mensajes');
  assert.equal((await m.avisos(CAJERO.salk)).chat, 0);
  m.como(CAJERO.salk);
  assert.equal((await m.pedir('/api/chat?desde=0')).status, 503);
  assert.equal((await m.pedir('/api/chat', { texto: 'hola' })).status, 503);
});

test('limpieza: se borran los mensajes de más de 30 días', async () => {
  const m = montar();
  const ahora = Date.parse('2026-12-13T12:00:00Z');
  const poner = (texto: string, dias: number) => m.db.prepare(`insert into chat_mensajes (tienda, autor, texto, creado_en) values ('salk', 'x', ?, ?)`)
    .run(texto, new Date(ahora - dias * 86400_000).toISOString());
  poner('viejo', 31); poner('reciente', 29);
  await limpiarChat(m.env.DB, ahora);
  assert.deepEqual(m.db.prepare('select texto from chat_mensajes').all().map((x) => x.texto), ['reciente']);
});

/* ---------- WhatsApp de clientes ---------- */

const evento = (id: string, de: string, haceMinutos: number, texto: string, nombre = 'Lupita') => JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: {
  contacts: [{ wa_id: de, profile: { name: nombre } }],
  messages: [{ id, from: de, type: 'text', text: { body: texto }, timestamp: String(Math.floor((Date.now() - haceMinutos * 60_000) / 1000)) }] } }] }] });

function almacen(datos: Record<string, string>) {
  const guardados = new Map<string, string>(Object.entries(datos));
  let listas = 0;
  const kv = {
    list: async ({ prefix }: { prefix: string }) => { listas++; return { list_complete: true, keys: [...guardados.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, expiration: 1900000000 })) }; },
    get: async (name: string) => guardados.get(name) ?? null,
    put: async (name: string, valor: string) => { guardados.set(name, valor); },
  } as unknown as KVNamespace;
  return { kv, guardados, listas: () => listas };
}

const SALK = '5214441112233', ROMERO = '5214442223344', SIN_TIENDA = '5214443334455', APARTADO = '5214445556677', VIEJO = '5214446667788';
function conWhatsApp() {
  const m = montar();
  const a = almacen({
    'event:1': evento('a', SALK, 30, '¿Tienen licuadoras?'), 'tienda:5214441112233': 'salk',
    'event:2': evento('b', ROMERO, 20, 'Voy para allá', 'Paco'), 'tienda:5214442223344': 'romero',
    'event:3': evento('c', SIN_TIENDA, 10, 'Hola'),
    'event:4': evento('d', APARTADO, 5, '¿Hasta cuándo recojo?', 'Doña Mary'),
    'event:5': evento('e', VIEJO, 25 * 60, 'Gracias'), 'tienda:5214446667788': 'salk',
  });
  Object.assign(m.env, { WHATSAPP_EVENTOS: a.kv, WHATSAPP_ACCESS_TOKEN: 'token', WHATSAPP_PHONE_NUMBER_ID: '111' });
  // Apartado vigente que se recoge en Salk, de un teléfono que no eligió tienda con el asistente; y uno cancelado que no cuenta.
  const pedido = (id: string, folio: number, telefono: string, estado: string, recogeEn: string) => m.db.prepare(
    `insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, caja, recoge_en, creado_en, actualizado_en)
     values (?, ?, 'X', ?, 'tienda', 'portal', ?, 'z', 10000, 0, 'transferencia', 'z', 'Salk 1', ?, '', '')`).run(id, folio, telefono, estado, recogeEn);
  pedido('p1', 17, '4445556677', 'apartado', 'salk');
  pedido('p2', 18, '4443334455', 'cancelado', 'salk');
  const ver = async (correo: string) => { m.como(correo); const r = await m.pedir('/api/chat/whatsapp'); assert.equal(r.status, 200, correo); return r.cuerpo.conversaciones as any[]; };
  const responder = async (correo: string, de: string, texto = 'Sí tenemos, a $350') => { m.como(correo); return m.pedir('/api/chat/whatsapp/responder', { de, texto }); };
  return { ...m, ...a, ver, responder };
}
const conMeta = async (estado: number, accion: () => Promise<unknown>) => {
  const llamadas: any[] = [], original = globalThis.fetch;
  globalThis.fetch = (async (url: string, opciones: any) => { llamadas.push({ url, cuerpo: JSON.parse(opciones.body) }); return new Response(JSON.stringify({ messages: [{ id: 'wamid.x' }] }), { status: estado }); }) as typeof fetch;
  try { await accion(); } finally { globalThis.fetch = original; }
  return llamadas;
};

test('cada tienda ve solo a quien la eligió o tiene un apartado vigente ahí, y solo dentro de las 24 h', async () => {
  const w = conWhatsApp();
  const salk = await w.ver(CAJERO.salk);
  assert.deepEqual(salk.map((c) => [c.de, c.nombre, c.fin, c.apartados, c.espera]), [
    [APARTADO, 'Doña Mary', '6677', ['P-17'], true],
    [SALK, 'Lupita', '2233', [], true],
  ]);
  assert.deepEqual(salk[1].mensajes.map((x: any) => [x.sentido, x.texto]), [['entrante', '¿Tienen licuadoras?']]);
  assert.deepEqual((await w.ver(CAJERO.romero)).map((c) => c.de), [ROMERO]);
  assert.deepEqual(await w.ver(CAJERO.soledad), [], 'quien no eligió tienda queda para gerencia en /mensajes');
  // La caja no sondea el KV: tres lecturas seguidas (una por tienda) hicieron un solo recorrido (un `list` de entrantes y uno de salientes).
  assert.equal(w.listas(), 2);
});

test('contestar: sale por Meta a nombre del cajero, pausa al asistente y la conversación ya trae la respuesta', async () => {
  const w = conWhatsApp();
  let r: any;
  const llamadas = await conMeta(200, async () => { r = await w.responder(CAJERO.salk, SALK); });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual(llamadas.map((l) => [l.url, l.cuerpo.to, l.cuerpo.text.body]), [['https://graph.facebook.com/v26.0/111/messages', SALK, 'Sí tenemos, a $350']]);
  assert.equal(JSON.parse(w.guardados.get('saliente:wamid.x')!).enviado_por, CAJERO.salk);
  assert.equal(w.guardados.get(`pausado:${SALK}`), '1');
  const lupita = (await w.ver(CAJERO.salk)).find((c) => c.de === SALK);   // ahora es la más reciente: va primero
  assert.deepEqual(lupita.mensajes.map((x: any) => [x.sentido, x.texto, x.por]), [['entrante', '¿Tienen licuadoras?', ''], ['saliente', 'Sí tenemos, a $350', 'cajerosalk']]);
  assert.equal(lupita.espera, false);
});

test('una tienda no puede contestar la conversación de otra, ni una sin tienda, ni una de hace más de 24 h', async () => {
  const w = conWhatsApp();
  const llamadas = await conMeta(200, async () => {
    for (const de of [ROMERO, SIN_TIENDA, VIEJO, '5214440000000']) assert.equal((await w.responder(CAJERO.salk, de)).status, 404, de);
    assert.equal((await w.responder(CAJERO.salk, 'abc')).status, 400);
    assert.equal((await w.responder(CAJERO.salk, SALK, ' ')).status, 400);
  });
  assert.deepEqual(llamadas, [], 'nada salió hacia Meta');
});

test('si Meta falla, el cajero lo sabe y no queda nada guardado; sin KV (sandbox) responde 503', async () => {
  const w = conWhatsApp();
  let r: any;
  await conMeta(500, async () => { r = await w.responder(CAJERO.salk, SALK); });
  assert.equal(r.status, 502);
  assert.equal(w.guardados.has('saliente:wamid.x'), false);
  assert.equal(w.guardados.has(`pausado:${SALK}`), false);
  const m = montar();
  m.como(CAJERO.salk);
  assert.equal((await m.pedir('/api/chat/whatsapp')).status, 503);
  assert.equal((await m.pedir('/api/chat/whatsapp/responder', { de: SALK, texto: 'hola' })).status, 503);
});

/* ---------- Pantalla ---------- */

test('marca del botón «Chat» y renglón de la conversación', () => {
  assert.equal(hayNuevo(5, 4), true);
  assert.equal(hayNuevo(5, 5), false);
  assert.equal(hayNuevo(0, null), false);
  assert.equal(marcaChat(false, 0), '');
  assert.equal(marcaChat(true, 0), 'nuevo');
  assert.equal(marcaChat(true, 2), 'nuevo · 2 WhatsApp');
  assert.equal(tituloConversacion({ nombre: 'Mary', fin: '6677', apartados: ['P-17'], espera: true }), 'Mary ···6677 · apartado P-17 · espera respuesta');
  assert.equal(tituloConversacion({ nombre: '', fin: '', apartados: [], espera: false }), 'Cliente');
});

test('la ventana de la caja: abre, pinta, escribe a las tiendas, contesta un WhatsApp y al cerrar devuelve el foco', async () => {
  const { readFileSync } = await import('node:fs');
  const { iniciarChat } = await import('../public/chat.js');
  const html = readFileSync('public/caja.html', 'utf8');
  const nodo = (id = ''): any => {
    const oyentes: Record<string, (e: unknown) => unknown> = {}, hijos: any[] = [];
    const e: any = { id, hidden: false, textContent: '', value: '', disabled: false, className: '', children: hijos, open: false, atributos: {} as Record<string, string>,
      addEventListener: (n: string, f: (e: unknown) => unknown) => { oyentes[n] = f; }, emitir: (n: string) => oyentes[n]?.({ preventDefault() {} }),
      append: (...x: unknown[]) => { hijos.push(...x); }, replaceChildren: (...x: unknown[]) => { hijos.splice(0, hijos.length, ...x); },
      setAttribute: (k: string, v: string) => { e.atributos[k] = v; }, querySelector: () => null, focus() {}, remove() {},
      showModal() { e.open = true; }, close() { e.open = false; oyentes.close?.({}); } };
    return e;
  };
  const nodos = new Map<string, any>(), guardado = new Map<string, string>(), pedidos: { url: string; cuerpo: any }[] = [];
  // Un id que chat.js use y la caja no tenga devuelve null, como en el navegador: la prueba truena igual que tronaría la caja.
  const $ = (id: string) => { if (!html.includes(`id="${id}"`)) return null; if (!nodos.has(id)) nodos.set(id, nodo(id)); return nodos.get(id); };
  const g = globalThis as any, antes = { document: g.document, localStorage: g.localStorage, Option: g.Option, fetch: g.fetch };
  g.document = { hidden: false, getElementById: $, createElement: () => nodo() };
  Object.defineProperty(g, 'localStorage', { configurable: true, writable: true, value: { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => { guardado.set(k, v); } } });
  g.Option = class { text: string; value: string; constructor(text: string, value: string) { this.text = text; this.value = value; } };
  const conversacion = { de: SALK, nombre: 'Lupita', fin: '2233', ultimo: '', apartados: ['P-17'], espera: true, mensajes: [{ sentido: 'entrante', texto: '¿Tienen licuadoras?', hora: '2026-12-13T18:00:00Z', por: '' }] };
  g.fetch = (async (url: string, opciones?: { body: string }) => {
    pedidos.push({ url, cuerpo: opciones ? JSON.parse(opciones.body) : null });
    const cuerpo = url.startsWith('/api/chat?') ? { tienda: 'salk', gerencia: false, tiendas: { soledad: 'Soledad', salk: 'Avenida Salk', romero: 'Coronel Romero' },
        mensajes: url.endsWith('desde=0') ? [{ id: 7, tienda: 'romero', para: 'salk', gerencia: 0, nombre: 'Caro', texto: '¿Me prestas cambio?', creado_en: '2026-12-13T18:00:00Z' }] : [] }
      : url === '/api/chat/whatsapp' ? { conversaciones: [conversacion] } : { id: 8, creado: '2026-12-13T18:05:00Z' };
    return new Response(JSON.stringify(cuerpo), { status: opciones ? 201 : 200 });
  }) as typeof fetch;
  const tantito = () => new Promise((r) => setTimeout(r, 5));
  let cerrado = 0;
  try {
    const chat = iniciarChat({ alCerrar: () => { cerrado++; } });
    chat.avisar({ chat: 7, whatsapp: 1 });
    assert.equal($('chat-n').textContent, 'nuevo · 1 WhatsApp');
    assert.equal($('chat-n').hidden, false);

    $('abrir-chat').emitir('click');
    await tantito();
    assert.equal($('dialogo-chat').open, true);
    // La hora (de la tienda) la escribe Intl y su formato cambia entre versiones de ICU: solo se comprueba que va después.
    assert.deepEqual($('chat-lista').children.map((b: any) => [b.className, b.children[0].textContent.split(' · ').slice(0, 2), b.children[1].textContent]),
      [['chat-m', ['Coronel Romero', 'Caro → solo Avenida Salk'], '¿Me prestas cambio?']]);
    assert.deepEqual($('chat-para').children.map((o: any) => o.value), ['soledad', 'romero'], 'no se ofrece escribirle a la propia tienda');
    assert.equal(guardado.get('chat-visto'), '7');
    assert.equal($('chat-n').textContent, '1 WhatsApp', 'lo ya mostrado deja de ser «nuevo»');

    $('chat-texto').value = ' Sí, mando $500 en monedas ';
    $('chat-para').value = 'romero';
    await $('chat-form').emitir('submit');
    assert.deepEqual(pedidos.find((p) => p.cuerpo && p.url === '/api/chat')?.cuerpo, { texto: 'Sí, mando $500 en monedas', para: 'romero' });
    assert.equal($('chat-texto').value, '');

    $('chat-ver-whatsapp').emitir('click');
    await tantito();
    assert.equal($('chat-sucursales').hidden, true);
    const [fila] = $('wa-conversaciones').children;
    assert.deepEqual([fila.className, fila.children[0].textContent], ['wa-fila espera', 'Lupita ···2233 · apartado P-17 · espera respuesta']);
    fila.emitir('click');
    assert.equal($('wa-abierta').hidden, false);
    assert.equal($('wa-conversaciones').hidden, true);
    $('wa-texto').value = 'Sí tenemos';
    await $('wa-form').emitir('submit');
    assert.deepEqual(pedidos.at(-1), { url: '/api/chat/whatsapp/responder', cuerpo: { de: SALK, texto: 'Sí tenemos' } });
    assert.deepEqual($('wa-lista').children.map((b: any) => [b.className, b.children[1].textContent]), [['chat-m', '¿Tienen licuadoras?'], ['chat-m mio', 'Sí tenemos']]);

    $('chat-cerrar').emitir('click');
    assert.equal($('dialogo-chat').open, false);
    assert.equal(cerrado, 1, 'al cerrar, la caja devuelve el foco al lector');
  } finally {
    if ($('dialogo-chat').open) $('dialogo-chat').close();   // apaga el sondeo aunque algo falle
    Object.assign(g, { document: antes.document, Option: antes.Option, fetch: antes.fetch });
    Object.defineProperty(g, 'localStorage', { configurable: true, writable: true, value: antes.localStorage });
  }
});

test('#1161 envío y sondeo a la vez no pintan dos veces el mismo mensaje', async () => {
  const { readFileSync } = await import('node:fs');
  const lote = [{ id: 7 }, { id: 8 }, { id: 9 }];
  // Las dos lecturas pidieron desde=6; la primera ya pintó hasta 9: la segunda no agrega nada.
  assert.deepEqual(mensajesNuevos(lote, 6).map((m) => m.id), [7, 8, 9]);
  assert.deepEqual(mensajesNuevos(lote, 9), []);
  assert.deepEqual(mensajesNuevos(lote, 8).map((m) => m.id), [9]);
  assert.deepEqual(mensajesNuevos(undefined, 0), []);
  assert.match(readFileSync('public/chat.js', 'utf8'), /for \(const m of mensajesNuevos\(d\.mensajes, ultimoId\)\)/);
});
