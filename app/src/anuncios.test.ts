// node --test src/anuncios.test.ts
// Anuncio de una promoción (#777): se escribe una vez en /cm y sale en el sitio y en el portal. Los textos de aquí son inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import worker from './worker.ts';
import { tienda, PRODUCTO } from './prueba-d1.ts';
import { promocionPublica } from './anuncios.ts';
import { TOPES, ENLACES, campos, errorDeAnuncio, enlaceDe, esDia, diaEscrito } from '../public/anuncio.js';

const HOST = 'portal.prueba';
const HOY = '2027-03-10';
const MEDIODIA = Date.parse(`${HOY}T18:00:00Z`);   // 12:00 en la tienda
const TEXTO = { titulo: 'Título de ejemplo', oferta: 'Oferta inventada', condiciones: 'Condiciones inventadas.', enlace: '' };
const anuncio = (extra: Record<string, unknown> = {}) => ({ id: crypto.randomUUID(), ...TEXTO, desde: HOY, hasta: '2027-03-12', ...extra });

/** Tienda de prueba con el reloj en HOY y el host público abierto. */
function montar(c: { mock: { timers: { enable(o: object): void; setTime(n: number): void } } }) {
  c.mock.timers.enable({ apis: ['Date'], now: MEDIODIA });
  const t = tienda();
  t.env.HOST_PORTAL = HOST;
  const publico = (metodo = 'GET') => worker.fetch!(new Request(`https://${HOST}/api/catalogo/promocion`, { method: metodo }) as never, t.env, t.ctx as never) as Promise<Response>;
  const promo = async () => (await (await publico()).json() as { promocion: Record<string, any> | null }).promocion;
  const filas = () => t.db.prepare('select * from anuncios_promocion order by rowid').all() as Record<string, any>[];
  const historial = () => t.db.prepare(`select antes, despues, cambiado_por from config_historial where clave = 'anuncio_promocion' order by rowid`).all() as Record<string, any>[];
  return { ...t, publico, promo, filas, historial };
}

test('la tabla nace vacía: sin anuncio, el público recibe null y nada más', async (c) => {
  const t = montar(c);
  const r = await t.publico();
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { promocion: null });
  assert.equal(r.headers.get('cache-control'), 'public, max-age=60');
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://eldolaron.com');
  assert.equal((await t.publico('POST')).status, 405);
  assert.equal((await t.publico('OPTIONS')).status, 204);
  assert.deepEqual((await t.pedir('/api/cm/anuncio', undefined, 'GET')).cuerpo, { hoy: HOY, anuncios: [] });
});

test('el endpoint público trae solo los campos públicos y el enlace de la lista', async (c) => {
  const t = montar(c);
  assert.equal((await t.pedir('/api/cm/anuncio', anuncio({ enlace: 'ropa' }))).status, 201);
  assert.deepEqual(await t.promo(), {
    titulo: 'Título de ejemplo', oferta: 'Oferta inventada', condiciones: 'Condiciones inventadas.', desde: HOY, hasta: '2027-03-12',
    enlace: { categoria: 'ropa', texto: 'Ver ropa y calzado', url: 'https://eldolaron.com/?categoria=ropa#catalogo' },
  });
  // En el host del personal la ruta pública no existe.
  assert.equal((await t.pedir('/api/catalogo/promocion', undefined, 'GET')).status, 404);
});

test('sale del primer minuto del primer día al último minuto del último, en hora de la tienda', async (c) => {
  const t = montar(c);
  assert.equal((await t.pedir('/api/cm/anuncio', anuncio({ desde: '2027-03-11', hasta: '2027-03-12' }))).status, 201);
  assert.equal(await t.promo(), null, 'programado: todavía no');
  const en = async (iso: string) => !!(await promocionPublica(t.env, Date.parse(iso)));
  assert.equal(await en('2027-03-11T05:59:59.999Z'), false);   // 10 de marzo, 23:59:59
  assert.equal(await en('2027-03-11T06:00:00.000Z'), true);    // 11 de marzo, 00:00
  assert.equal(await en('2027-03-13T05:59:59.999Z'), true);    // 12 de marzo, 23:59:59
  assert.equal(await en('2027-03-13T06:00:00.000Z'), false);   // 13 de marzo, 00:00
  c.mock.timers.setTime(Date.parse('2027-03-13T06:00:00Z'));
  assert.equal(await t.promo(), null);
  assert.equal((await t.pedir('/api/cm/anuncio', undefined, 'GET')).cuerpo.anuncios[0].estado, 'terminado');
});

test('solo gerencia lo ve, lo publica, lo cambia o lo quita', async (c) => {
  const t = montar(c);
  const id = (await t.pedir('/api/cm/anuncio', anuncio())).cuerpo.anuncios[0].id;
  for (const rol of ['cajero', 'capturista', 'computadora', 'finanzas', 'auxiliar', 'revendedora', 'inversionista', 'supervisor', 'cajero,supervisor']) {
    const correo = `${rol.replace(',', '-')}@prueba.mx`;
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, ?, ?, 1, 'soledad', '', '')`).run(correo, rol, rol);
    t.env.DEV_USUARIO = correo;
    for (const [ruta, metodo, cuerpo] of [['', 'GET'], ['', 'POST', anuncio({ desde: '2027-04-01', hasta: '2027-04-02' })], [`/${id}`, 'PUT', { ...TEXTO, version: 1 }], [`/${id}/quitar`, 'POST', {}]] as const) {
      assert.equal((await t.pedir(`/api/cm/anuncio${ruta}`, cuerpo, metodo)).status, 403, `${metodo} ${ruta} ${rol}`);
    }
  }
  assert.equal(t.filas().length, 1);
  assert.ok(await t.promo());
});

test('queda quién y cuándo, también en el historial de /cm; un intento rechazado no deja rastro', async (c) => {
  const t = montar(c);
  const a = anuncio();
  await t.pedir('/api/cm/anuncio', a);
  await t.pedir('/api/cm/anuncio', anuncio());   // choca
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('otra@prueba.mx', 'Otra', 'dueno', 1, '', '')`).run();
  t.env.DEV_USUARIO = 'otra@prueba.mx';
  await t.pedir(`/api/cm/anuncio/${a.id}`, { ...a, oferta: 'Otra oferta inventada', version: 1 }, 'PUT');
  const r = await t.pedir(`/api/cm/anuncio/${a.id}/quitar`, {});
  assert.deepEqual([r.cuerpo.anuncios[0].actualizado_por, r.cuerpo.anuncios[0].retirado_por, r.cuerpo.anuncios[0].estado], ['Otra', 'Otra', 'quitado']);
  const [f] = t.filas();
  assert.deepEqual([f.creado_por, f.actualizado_por, f.retirado_por], ['dueno@prueba.mx', 'otra@prueba.mx', 'otra@prueba.mx']);
  const h = t.historial();
  assert.equal(h.length, 3);
  assert.deepEqual([h[0].antes, h[1].antes === h[0].despues, h[2].despues], [null, true, 'quitado']);
  assert.match(h[1].despues, /Otra oferta inventada/);
});

test('no acepta fechas pasadas, al revés, inventadas o demasiado largas, ni textos vacíos, largos o con etiquetas', async (c) => {
  const t = montar(c);
  for (const [extra, error] of [
    [{ desde: '2027-03-09' }, /primer día ya pasó/], [{ desde: '2027-03-01', hasta: '2027-03-09' }, /último día ya pasó/],
    [{ desde: '2027-03-12', hasta: '2027-03-11' }, /no puede ser antes/], [{ hasta: '' }, /último día/], [{ hasta: '2027-02-31' }, /último día/],
    [{ hasta: '2028-03-12' }, /hasta 92 días/], [{ titulo: ' ' }, /Escribe el título/], [{ titulo: 'x'.repeat(TOPES.titulo + 1) }, /máximo es 32/],
    [{ oferta: 'x'.repeat(TOPES.oferta + 1) }, /máximo es 90/], [{ condiciones: 'x'.repeat(TOPES.condiciones + 1) }, /máximo es 400/], [{ condiciones: '' }, /condiciones/],
    [{ oferta: '<img src=x onerror=alert(1)>' }, /solo texto/], [{ enlace: 'https://otro-sitio.example' }, /enlace de la lista/], [{ enlace: 'zapatos' }, /enlace de la lista/],
    [{ titulo: { a: 1 } }, /título/], [{ id: 'no-es-uuid' }, /Recarga/],
  ] as [Record<string, unknown>, RegExp][]) {
    const r = await t.pedir('/api/cm/anuncio', anuncio(extra));
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.match(r.cuerpo.error, error, JSON.stringify(extra));
  }
  assert.equal((await t.pedir('/api/cm/anuncio', [])).status, 400);
  assert.equal(t.filas().length, 0);
  assert.equal(t.historial().length, 0);
  // Los bordes que sí valen: solo hoy, y 92 días exactos.
  assert.equal(errorDeAnuncio(campos(anuncio({ hasta: HOY })), HOY), '');
  assert.equal(errorDeAnuncio(campos(anuncio({ hasta: '2027-06-09' })), HOY), '');
  assert.match(errorDeAnuncio(campos(anuncio({ hasta: '2027-06-10' })), HOY), /92 días/);
});

test('el texto se guarda en un renglón y sin caracteres invisibles', async (c) => {
  const t = montar(c);
  await t.pedir('/api/cm/anuncio', anuncio({ titulo: '  Título \u202E de\u200B  ejemplo ', condiciones: 'Uno.\r\n\tDos & "tres".' }));
  const p = (await t.promo())!;
  assert.deepEqual([p.titulo, p.condiciones], ['Título de ejemplo', 'Uno. Dos & "tres".']);
});

test('solo uno a la vez: el que toca un día ocupado se rechaza y dice cuál; el siguiente sí se puede programar', async (c) => {
  const t = montar(c);
  await t.pedir('/api/cm/anuncio', anuncio());   // 10 al 12
  for (const [desde, hasta] of [['2027-03-12', '2027-03-15'], ['2027-03-11', '2027-03-11'], [HOY, '2027-04-01']]) {
    const r = await t.pedir('/api/cm/anuncio', anuncio({ desde, hasta }));
    assert.equal(r.status, 409);
    assert.match(r.cuerpo.error, /«Título de ejemplo», del 10 de marzo al 12 de marzo/);
  }
  assert.equal((await t.pedir('/api/cm/anuncio', anuncio({ titulo: 'El que sigue', desde: '2027-03-13', hasta: '2027-03-14' }))).status, 201);
  // Alargar el primero hasta tocar al segundo tampoco.
  const [primero] = t.filas();
  const r = await t.pedir(`/api/cm/anuncio/${primero.id}`, { ...TEXTO, desde: HOY, hasta: '2027-03-13', version: 1 }, 'PUT');
  assert.equal(r.status, 409);
  assert.match(r.cuerpo.error, /El que sigue/);
  assert.equal(t.filas()[0].hasta, '2027-03-12');
});

test('dos personas publican al mismo tiempo: queda uno', async (c) => {
  const t = montar(c);
  // Cada petición cede en su lectura previa, así que las dos escriben después de haber visto la tabla vacía.
  const r = await Promise.all([t.pedir('/api/cm/anuncio', anuncio({ titulo: 'Uno' })), t.pedir('/api/cm/anuncio', anuncio({ titulo: 'Dos' }))]);
  assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]);
  assert.equal(t.filas().length, 1);
  assert.equal(t.historial().length, 1);
});

test('reintentar con el mismo id no publica dos; con otro texto se rechaza; al día siguiente contesta igual', async (c) => {
  const t = montar(c);
  const a = anuncio();
  assert.equal((await t.pedir('/api/cm/anuncio', a)).status, 201);
  const otra = await t.pedir('/api/cm/anuncio', a);
  assert.deepEqual([otra.status, otra.cuerpo.repetido], [200, true]);
  assert.equal((await t.pedir('/api/cm/anuncio', { ...a, oferta: 'Otra cosa' })).status, 409);
  c.mock.timers.setTime(MEDIODIA + 86_400_000);
  assert.equal((await t.pedir('/api/cm/anuncio', a)).status, 200);
  const juntos = anuncio({ desde: '2027-04-01', hasta: '2027-04-02' });
  const r = await Promise.all([t.pedir('/api/cm/anuncio', juntos), t.pedir('/api/cm/anuncio', juntos)]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 201]);
  assert.equal(t.filas().length, 2);
  assert.equal(t.historial().length, 2);
});

test('cambiar uno que ya empezó: conserva su primer día, sube la versión y otra pantalla atrasada no lo pisa', async (c) => {
  const t = montar(c);
  const a = anuncio();
  await t.pedir('/api/cm/anuncio', a);
  c.mock.timers.setTime(MEDIODIA + 86_400_000);
  const cambio = { ...a, hasta: '2027-03-14', oferta: 'Corregida', version: 1 };
  assert.equal((await t.pedir(`/api/cm/anuncio/${a.id}`, cambio, 'PUT')).status, 200);
  assert.deepEqual([(await t.promo())!.oferta, t.filas()[0].version], ['Corregida', 2]);
  assert.equal((await t.pedir(`/api/cm/anuncio/${a.id}`, cambio, 'PUT')).cuerpo.repetido, true, 'reintento sin respuesta');
  const atrasada = await t.pedir(`/api/cm/anuncio/${a.id}`, { ...a, oferta: 'Vieja', version: 1 }, 'PUT');
  assert.equal(atrasada.status, 409);
  assert.match(atrasada.cuerpo.error, /otra pantalla/);
  assert.equal((await t.pedir(`/api/cm/anuncio/${a.id}`, { ...cambio, desde: '2027-03-09', version: 2 }, 'PUT')).status, 400, 'no se mueve a otro día pasado');
  assert.equal(t.historial().length, 2);
  assert.equal((await t.pedir(`/api/cm/anuncio/${crypto.randomUUID()}`, cambio, 'PUT')).status, 404);
  c.mock.timers.setTime(Date.parse('2027-03-20T18:00:00Z'));
  assert.equal((await t.pedir(`/api/cm/anuncio/${a.id}`, { ...cambio, hasta: '2027-03-25', version: 2 }, 'PUT')).status, 409, 'el terminado no revive');
});

test('quitarlo surte efecto en la siguiente consulta, se puede repetir y libera los días', async (c) => {
  const t = montar(c);
  const a = anuncio();
  await t.pedir('/api/cm/anuncio', a);
  assert.ok(await t.promo());
  assert.equal((await t.pedir(`/api/cm/anuncio/${a.id}/quitar`, {})).status, 200);
  assert.equal(await t.promo(), null);
  assert.equal((await t.pedir(`/api/cm/anuncio/${a.id}/quitar`, {})).cuerpo.repetido, true);
  assert.equal(t.historial().length, 2);
  assert.equal((await t.pedir(`/api/cm/anuncio/${a.id}`, { ...a, version: 2, oferta: 'Revivir' }, 'PUT')).status, 409);
  assert.equal((await t.pedir('/api/cm/anuncio', anuncio())).status, 201);
  assert.equal((await t.pedir('/api/cm/anuncio/nada/quitar', {})).status, 404);
  assert.equal((await t.pedir('/api/cm/anuncio', {}, 'DELETE')).status, 405);
});

test('es solo el anuncio: ni la caja, ni el catálogo, ni el asistente cambian con uno puesto', async (c) => {
  const t = montar(c);
  t.db.prepare(`update productos set foto_key = 'fotos/x.jpg', categoria = 'ropa', estado_fisico = 'nuevo', estado_analisis = 'listo', destino = 'etiqueta' where id = ?`).run(PRODUCTO);
  t.env.ASISTENTE_TOKEN = 'x';
  const foto = async () => {
    const catalogo = await (await worker.fetch!(new Request(`https://${HOST}/api/catalogo`) as never, t.env, t.ctx as never)).json();
    const venta = await t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, caja: 'Caja 1' });
    const asistente = await t.pedir('/api/asistente/promocion', undefined, 'GET');
    return { catalogo: (catalogo as any).piezas.map((p: any) => [p.codigo, p.precio, p.precio_lista]), venta: [venta.status, venta.cuerpo.total], asistente: [asistente.status, asistente.cuerpo] };
  };
  const antes = await foto();
  assert.equal(antes.venta[0], 201);
  assert.equal(antes.catalogo.length, 1);
  await t.pedir('/api/cm/anuncio', anuncio({ oferta: 'Todo a mitad de precio (inventado)', enlace: 'ropa' }));
  assert.deepEqual(await foto(), antes);
});

test('enlaces: lista cerrada, y el sitio acepta exactamente los que manda el servidor', () => {
  const { destino, vigente } = createRequire(import.meta.url)('../../site/public/promo.js');
  for (const [clave] of ENLACES) {
    const e = enlaceDe(clave);
    assert.equal(destino(e), clave === '' ? '' : clave === 'catalogo' ? '#catalogo' : `?categoria=${clave}#catalogo`);
  }
  assert.equal(enlaceDe('https://otro.example'), null);
  for (const url of ['https://otro.example/#catalogo', 'javascript:alert(1)', 'https://eldolaron.com.otro.example/#catalogo', 'https://eldolaron.com/?categoria=ropa&x=1#catalogo', null]) assert.equal(destino({ texto: 'x', url }), '');
  const p = { ...TEXTO, desde: HOY, hasta: HOY };
  assert.ok(vigente({ promocion: p }, Date.parse(`${HOY}T06:00:00Z`)));
  assert.ok(vigente({ promocion: p }, Date.parse('2027-03-11T05:59:59Z')));
  assert.equal(vigente({ promocion: p }, Date.parse('2027-03-11T06:00:00Z')), null);
  for (const mala of [null, 'x', [], {}, { promocion: null }, { promocion: 'x' }, { promocion: { ...p, titulo: 5 } }, { promocion: { ...p, hasta: 'mañana' } }, { promocion: { ...p, oferta: '' } }]) assert.equal(vigente(mala, MEDIODIA), null);
  assert.equal(esDia('2027-02-29'), false);
  assert.deepEqual([diaEscrito('2027-01-05', HOY), diaEscrito('2028-01-05', HOY)], ['5 de enero', '5 de enero de 2028']);
});

/* ---------- lo que se pinta ---------- */

/** Página mínima para los dos scripts: solo lo que usan. */
class Nodo {
  hijos: (Nodo | string)[] = []; clase = ''; attrs: Record<string, string> = {}; oyentes: Record<string, () => void> = {}; hidden = true; href = ''; open = false; padre: Nodo | null = null;
  tag: string;
  constructor(tag = 'div') { this.tag = tag; }
  set className(c: string) { this.clase = c; }
  append(...x: (Nodo | string)[]) { for (const n of x) if (n instanceof Nodo) n.padre = this; this.hijos.push(...x); }
  remove() { this.padre!.hijos = this.padre!.hijos.filter((h) => h !== this); }
  set textContent(t: string) { this.hijos = [t]; }
  get textContent(): string { return this.hijos.map((h) => typeof h === 'string' ? h : h.textContent).join(''); }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  addEventListener(k: string, f: () => void) { this.oyentes[k] = f; }
  click() { this.oyentes.click?.(); }
  close() { this.open = false; }
  todos(): Nodo[] { return this.hijos.flatMap((h) => h instanceof Nodo ? [h, ...h.todos()] : []); }
  querySelector(s: string) { return this.todos().find((n) => n.clase === s.slice(1)) ?? null; }
}
const vuelta = () => new Promise((r) => setImmediate(r));

async function sitio(responder: (url: string, o: { signal: AbortSignal }) => Promise<unknown>, { aMano = false } = {}) {
  const ids: Record<string, Nodo> = Object.fromEntries(['promos-tab', 'promos-drawer', 'strip-promo', 'strip-envio', 'strip-promo-titulo', 'strip-promo-hasta'].map((i) => [i, new Nodo()]));
  ids['strip-envio'].hidden = false;
  const lista = new Nodo('ul');
  if (aMano) { const f = new Nodo('li'); f.className = 'promo-row'; lista.append(f); ids['promos-tab'].hidden = false; ids['strip-promo'].hidden = false; ids['strip-envio'].hidden = true; }
  const documento = Object.assign(new Nodo(), { visibilityState: 'visible', getElementById: (i: string) => ids[i] ?? null, querySelector: (s: string) => s === '.promo-ledger' ? lista : null, createElement: (t: string) => new Nodo(t) });
  const relojes: (() => void)[] = [];
  const pedidas: string[] = [];
  vm.runInNewContext(readFileSync('../site/public/promo.js', 'utf8'), {
    document: documento, location: { search: '' }, URLSearchParams, AbortController, Date, setTimeout: (f: () => void) => relojes.push(f), clearTimeout() {},
    fetch: (u: string, o: { signal: AbortSignal }) => { pedidas.push(u); return responder(u, o); },
  });
  await vuelta(); await vuelta();
  const estado = () => ({ pestana: !ids['promos-tab'].hidden, promo: !ids['strip-promo'].hidden, envio: !ids['strip-envio'].hidden, filas: lista.hijos.length });
  return { ids, lista, documento, relojes, pedidas, estado };
}
const NADA = { pestana: false, promo: false, envio: true, filas: 0 };
const con = (cuerpo: unknown, ok = true) => async () => ({ ok, json: async () => cuerpo });

test('sitio: con un anuncio llena el cajón, la pestaña y la franja; el texto entra como texto', async (c) => {
  const t = montar(c);
  await t.pedir('/api/cm/anuncio', anuncio({ titulo: 'Uno & "dos"', enlace: 'hogar' }));
  const s = await sitio(async () => t.publico());
  assert.deepEqual(s.pedidas, ['https://dolarones.eldolaron.com/api/catalogo/promocion']);
  assert.deepEqual(s.estado(), { pestana: true, promo: true, envio: false, filas: 1 });
  assert.deepEqual([s.ids['strip-promo-titulo'].textContent, s.ids['strip-promo-hasta'].textContent], ['Uno & "dos"', 'hasta el 12 mar']);
  const fila = s.lista.hijos[0] as Nodo;
  assert.deepEqual([fila.clase, fila.attrs], ['promo-row', { 'data-desde': HOY, 'data-hasta': '2027-03-12' }]);
  assert.equal(fila.textContent, '12 marÚltimo díaUno & "dos"Oferta inventadaCondiciones inventadas.Ver hogar y cocina →');
  const enlace = fila.querySelector('.promo-link')!;
  assert.equal(enlace.attrs.href, '?categoria=hogar#catalogo');
  let abierto = 0;
  s.ids['promos-tab'].oyentes.click = () => { abierto++; };
  s.ids['strip-promo'].click();
  assert.equal(abierto, 1, 'la franja abre el cajón');
  // Al volver a la pestaña después de quitarlo, todo queda como estaba.
  await t.pedir(`/api/cm/anuncio/${t.filas()[0].id}/quitar`, {});
  s.documento.oyentes.visibilitychange(); await vuelta(); await vuelta(); await vuelta();
  assert.deepEqual(s.estado(), NADA);
  assert.doesNotMatch(readFileSync('../site/public/promo.js', 'utf8'), /innerHTML|insertAdjacentHTML|document\.write/);
});

test('sitio: sin la ruta, con falla, basura, vencido o tarde, la página queda como si no hubiera promoción', async (c) => {
  c.mock.timers.enable({ apis: ['Date'], now: MEDIODIA });
  const p = { ...TEXTO, desde: HOY, hasta: HOY };
  for (const [caso, r] of Object.entries({
    'sin anuncio': con({ promocion: null }), '404': con({ error: 'x' }, false), 'sin red': async () => { throw new TypeError('Failed to fetch'); },
    'no es JSON': async () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } }), 'otra cosa': con([1, 2]), vacío: con(null),
    'vencido': con({ promocion: { ...p, desde: '2027-03-01', hasta: '2027-03-09' } }), 'a medias': con({ promocion: { titulo: 'x' } }),
  })) assert.deepEqual((await sitio(r)).estado(), NADA, caso);
  const lento = await sitio((_u, { signal }) => new Promise((_, mal) => signal.addEventListener('abort', () => mal(signal.reason))));
  assert.deepEqual(lento.estado(), NADA);
  lento.relojes[0](); await vuelta(); await vuelta();
  assert.deepEqual(lento.estado(), NADA, 'a los 4 segundos deja de esperar');
});

test('sitio: una promo escrita a mano en index.html conserva la franja; la de /cm va debajo en el cajón', async (c) => {
  c.mock.timers.enable({ apis: ['Date'], now: MEDIODIA });
  const s = await sitio(con({ promocion: { ...TEXTO, desde: HOY, hasta: HOY } }), { aMano: true });
  assert.deepEqual(s.estado(), { pestana: true, promo: true, envio: false, filas: 2 });
  assert.equal(s.ids['strip-promo-titulo'].textContent, '');
  assert.deepEqual((await sitio(con(null, false), { aMano: true })).estado(), { pestana: true, promo: true, envio: false, filas: 1 });
  const html = readFileSync('../site/public/index.html', 'utf8');
  assert.ok(html.indexOf('src="catalogo.js"') < html.indexOf('src="promo.js"'), 'después de catalogo.js');
  for (const id of ['promos-tab', 'promos-drawer', 'strip-promo', 'strip-envio', 'strip-promo-titulo', 'strip-promo-hasta']) assert.ok(html.includes(`id="${id}"`), id);
});

test('portal: con anuncio se ve la tarjeta; sin él, o si falla, no existe', async (c) => {
  const t = montar(c);
  const js = readFileSync('public/portal.js', 'utf8');
  const cuerpo = js.slice(js.indexOf('function pintarAvisoPromo('), js.indexOf('async function actualizarSaldo('));
  const abrir = async (responder: () => Promise<unknown>) => {
    const ids: Record<string, Nodo> = {};
    const $ = (id: string) => (ids[id] ??= new Nodo());
    await new Function('$', 'fetch', `${cuerpo}; return avisoPromo();`)($, responder);
    return ids;
  };
  assert.equal((await abrir(() => t.publico()))['aviso-promo'].hidden, true);
  await t.pedir('/api/cm/anuncio', anuncio({ titulo: 'Uno & "dos"' }));
  const sin = await abrir(() => t.publico());
  assert.deepEqual([sin['aviso-promo'].hidden, sin['aviso-promo-titulo'].textContent, sin['aviso-promo-hasta'].textContent, sin['aviso-promo-enlace'].hidden], [false, 'Uno & "dos"', 'Hasta el 12 mar', true]);
  await t.pedir(`/api/cm/anuncio/${t.filas()[0].id}`, { ...TEXTO, desde: HOY, hasta: '2027-03-12', enlace: 'catalogo', version: 1 }, 'PUT');
  const enlace = (await abrir(() => t.publico()))['aviso-promo-enlace'];
  assert.deepEqual([enlace.hidden, enlace.href, enlace.textContent], [false, 'https://eldolaron.com/#catalogo', 'Ver el catálogo →']);
  for (const mala of [con({}, false), con({ promocion: null }), async () => { throw new TypeError('sin red'); }]) assert.equal((await abrir(mala))['aviso-promo'].hidden, true);
  assert.match(js, /iniciarPorPagar\(\);\navisoPromo\(\);/, 'no espera a la sesión ni a Firebase');
  assert.match(readFileSync('public/portal.html', 'utf8'), /<section id="aviso-promo"[^>]* hidden /);
});

test('/cm: el formulario dice junto al botón que no cambia precios, recuerda las marcas y no usa innerHTML', () => {
  const html = readFileSync('public/cm.html', 'utf8');
  const js = readFileSync('public/cm-anuncio.js', 'utf8');
  assert.match(html, /<div class="solo-anuncia"><b>Esto solo anuncia: no cambia ningún precio\.<\/b>[^\n]*precio normal[^\n]*<\/div>\s*<div class="fila-botones"><button id="btn-publicar-anuncio"/);
  assert.match(html, /programas en los que la tienda no esté registrada/);
  assert.match(html, /id="anuncio-previa" hidden/);
  assert.doesNotMatch(js, /innerHTML|\bconfirm\(|\balert\(/);
  for (const [, id] of js.matchAll(/\$\('([^']+)'\)/g)) assert.ok(html.includes(`id="${id}"`), id);
});
