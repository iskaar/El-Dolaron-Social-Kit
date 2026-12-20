// node --test src/contactos-importar.test.ts: recuperación de los últimos 7 días desde el KV de WhatsApp (Issue #1045, PR F).
// Eventos y teléfonos INVENTADOS (5215550000001…); nunca datos reales.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda } from './prueba-d1.ts';
import { contactosDeEvento, TANDA_IMPORTAR } from './contactos.ts';

const T0 = Math.floor(Date.parse('2026-12-01T10:00:00Z') / 1000);
const wa = (n: number) => `52155500${String(n).padStart(5, '0')}`;   // 5215550000001… (521 + 10 dígitos)
const tel10 = (n: number) => `55500${String(n).padStart(5, '0')}`;    // los 10 dígitos canónicos

const evento = (mensajes: unknown[], campo = 'messages') => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: campo, value: { messages: mensajes } }] }] });
const texto = (n: number, hora: number, extra: Record<string, unknown> = {}) => ({ id: `wamid.${n}.${hora}`, from: wa(n), type: 'text', text: { body: 'TEXTO-SECRETO' }, timestamp: String(hora), ...extra });

/** KV en memoria con `list` paginado por cursor (como el real) y conteo de llamadas. */
function almacen(datos: Record<string, string> = {}) {
  const guardados = new Map<string, string>(Object.entries(datos));
  const llamadas = { list: 0, get: 0 };
  const kv = {
    list: async ({ prefix, limit = 1000, cursor }: { prefix: string; limit?: number; cursor?: string }) => {
      llamadas.list++;
      const claves = [...guardados.keys()].filter((k) => k.startsWith(prefix)).sort();
      const desde = cursor ? Number(atob(cursor)) : 0;
      const keys = claves.slice(desde, desde + limit).map((name) => ({ name }));
      const fin = desde + keys.length >= claves.length;
      return fin ? { list_complete: true, keys } : { list_complete: false, keys, cursor: btoa(String(desde + keys.length)) };
    },
    get: async (nombre: string) => { llamadas.get++; return guardados.get(nombre) ?? null; },
  } as unknown as KVNamespace;
  return { kv, guardados, llamadas };
}

async function abrir(datos: Record<string, string> = {}) {
  const t = tienda();
  const k = almacen(datos);
  (t.env as unknown as { WHATSAPP_EVENTOS: KVNamespace }).WHATSAPP_EVENTOS = k.kv;
  const importar = (cursor?: string) => t.pedir('/api/contactos/importar', cursor === undefined ? {} : { cursor });
  /** Repite como la pantalla hasta `terminado`. */
  const todo = async () => {
    let cursor = '', tandas = 0, leidos = 0, contactos = 0;
    for (;;) {
      const r = await importar(cursor);
      assert.equal(r.status, 200);
      tandas++; leidos += r.cuerpo.leidos; contactos += r.cuerpo.contactos;
      if (r.cuerpo.terminado) return { tandas, leidos, contactos };
      cursor = r.cuerpo.cursor;
    }
  };
  const filas = () => t.db.prepare('select * from contactos_wa order by telefono, bsuid').all() as Record<string, any>[];
  return { ...t, ...k, importar, todo, filas };
}

test('varias tandas con cursor: recorre todas las claves, una llamada a list por petición y a lo sumo TANDA gets', async () => {
  const total = TANDA_IMPORTAR * 2 + 4;
  const datos: Record<string, string> = {};
  for (let i = 1; i <= total; i++) datos[`event:${String(i).padStart(4, '0')}`] = evento([texto(i, T0 + i)]);
  const t = await abrir(datos);
  try {
    const primera = await t.importar();
    assert.equal(primera.cuerpo.leidos, TANDA_IMPORTAR);
    assert.equal(primera.cuerpo.terminado, false);
    assert.ok(primera.cuerpo.cursor);
    assert.deepEqual([t.llamadas.list, t.llamadas.get], [1, TANDA_IMPORTAR]);
    t.db.exec('delete from contactos_wa');
    t.llamadas.list = 0; t.llamadas.get = 0;
    const r = await t.todo();
    assert.deepEqual(r, { tandas: 3, leidos: total, contactos: total });
    assert.deepEqual([t.llamadas.list, t.llamadas.get], [3, total]);
    const filas = t.filas();
    assert.equal(filas.length, total);
    assert.equal(filas[0].telefono, tel10(1));   // 521 + 10 dígitos → 10 dígitos
    assert.equal(filas[0].primer_mensaje, new Date((T0 + 1) * 1000).toISOString());
  } finally { t.db.close(); }
});

test('idempotente: importar dos veces deja la tabla exactamente igual', async () => {
  const t = await abrir({
    'event:a': evento([texto(1, T0), texto(1, T0 + 500)]),
    'event:b': evento([texto(2, T0 + 60, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'tienda:salk', title: 'x' } } })]),
    'event:c': evento([texto(3, T0 + 120, { referral: { source_id: '120000000000001', source_type: 'ad' } })]),
  });
  try {
    await t.todo();
    const primera = JSON.stringify(t.filas());
    assert.equal(t.filas().length, 3);
    const otra = await t.todo();
    assert.equal(otra.contactos, 4);   // procesa lo mismo...
    assert.equal(JSON.stringify(t.filas()), primera);   // ...y no cambia nada
    const uno = t.filas().find((f) => f.telefono === tel10(1))!;
    assert.equal(uno.primer_mensaje, new Date(T0 * 1000).toISOString());
    assert.equal(uno.ultimo_mensaje, new Date((T0 + 500) * 1000).toISOString());
  } finally { t.db.close(); }
});

test('extrae tienda del toque de botón válido y anuncio con referral; nada más (sin texto ni ctwa_clid)', async () => {
  const toque = (id: string) => texto(1, T0, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title: 'Tienda' } } });
  const t = await abrir({
    'event:1': evento([toque('tienda:romero')]),
    'event:2': evento([texto(2, T0, { referral: { source_id: '120000000000002', source_type: 'post', ctwa_clid: 'CLID-SECRETO', headline: 'Titular' } })]),
    'event:3': evento([toque('tienda:inventada')]),   // mismo teléfono 1, clave inexistente: no pisa 'romero'
    'event:4': evento([{ ...toque('tienda:salk'), from: wa(4) }, texto(5, T0, { referral: { source_id: 'abc', source_type: 'ad' } }), texto(6, T0, { referral: { source_id: '123', source_type: 'story' } })]),
  });
  try {
    await t.todo();
    const f = (n: number) => t.filas().find((x) => x.telefono === tel10(n))!;
    assert.equal(f(1).tienda, 'romero');
    assert.deepEqual([f(2).anuncio_id, f(2).anuncio_tipo, f(2).tienda], ['120000000000002', 'post', '']);
    assert.equal(f(4).tienda, 'salk');
    assert.deepEqual([f(5).anuncio_id, f(5).anuncio_tipo], ['', '']);   // source_id no numérico
    assert.deepEqual([f(6).anuncio_id, f(6).anuncio_tipo], ['', '']);   // source_type fuera de {ad, post}
    assert.equal(f(1).escalo_en, ''); assert.equal(f(1).clic_grupo_en, '');   // no marca escaló ni clic
    const volcado = JSON.stringify(t.filas()) + JSON.stringify(t.db.prepare('select * from contactos_wa_grupo').all());
    assert.ok(!/TEXTO-SECRETO|CLID-SECRETO|Titular/.test(volcado));
  } finally { t.db.close(); }
});

test('BSUID sin teléfono: se registra por BSUID; con ambos se guardan los dos; BSUID inválido se descarta', async () => {
  const t = await abrir({
    'event:1': evento([{ id: 'w1', from_user_id: 'MX.1234567890', type: 'text', text: { body: 'x' }, timestamp: String(T0) }]),
    'event:2': evento([texto(2, T0, { from_user_id: 'MX.ABCDEF' })]),
    'event:3': evento([texto(3, T0, { from_user_id: 'no valido!' })]),
    'event:4': evento([{ id: 'w4', from_user_id: 'sin espacios no', type: 'text', timestamp: String(T0) }]),   // sin teléfono y BSUID inválido: se salta
  });
  try {
    await t.todo();
    const filas = t.filas();
    assert.equal(filas.length, 3);
    assert.deepEqual(filas.find((f) => f.bsuid === 'MX.1234567890')!.telefono, '');
    assert.deepEqual(filas.find((f) => f.telefono === tel10(2))!.bsuid, 'MX.ABCDEF');
    assert.deepEqual(filas.find((f) => f.telefono === tel10(3))!.bsuid, '');
  } finally { t.db.close(); }
});

test('ignora ecos, estados, mensajes del sistema, eventos corruptos o con forma inesperada, sin romper la tanda', async () => {
  const t = await abrir({
    'event:00': 'esto no es JSON {{{',
    'event:01': 'null',
    'event:02': JSON.stringify({ entry: 'no es lista' }),
    'event:03': JSON.stringify({ entry: [null, 5, { changes: [null, { field: 'messages', value: { messages: [null, 'x', 7, { type: 'text', from: wa(90), timestamp: 'mañana' }] } }] }] }),
    'event:04': evento([{ id: 'e', to: wa(91), from: wa(91), type: 'text', timestamp: String(T0) }], 'smb_message_echoes'),
    'event:05': JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { statuses: [{ id: 's', status: 'delivered', recipient_id: wa(92), timestamp: String(T0) }] } }] }] }),
    'event:06': evento([texto(93, T0, { type: 'system' })]),
    'event:07': evento([{ id: 'x', from: '123', type: 'text', timestamp: String(T0) }]),   // teléfono con forma inválida y sin BSUID
    'event:08': evento([texto(94, 0)]),   // sin hora válida
    'event:09': evento([texto(1, T0)]),   // el único bueno
    'saliente:zzz': JSON.stringify({ para: wa(95) }),   // otra clave: no se lista con el prefijo `event:`
  });
  try {
    const r = await t.todo();
    assert.equal(r.leidos, 10);
    assert.equal(r.contactos, 1);
    assert.deepEqual(t.filas().map((f) => f.telefono), [tel10(1)]);
  } finally { t.db.close(); }
});

test('no_registrar se respeta: quien pidió la baja no se vuelve a escribir', async () => {
  const t = await abrir({ 'event:1': evento([texto(1, T0, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'tienda:salk', title: 'x' } } })]), 'event:2': evento([texto(2, T0)]) });
  try {
    t.db.prepare(`insert into contactos_wa (telefono, primer_mensaje, ultimo_mensaje, no_registrar) values (?, '', '', 1)`).run(tel10(1));
    await t.todo();
    const baja = t.filas().find((f) => f.telefono === tel10(1))!;
    assert.deepEqual([baja.primer_mensaje, baja.ultimo_mensaje, baja.tienda, baja.no_registrar], ['', '', '', 1]);
    assert.equal(t.filas().length, 2);   // el otro sí se registró
  } finally { t.db.close(); }
});

test('contactosDeEvento: solo campos de lista cerrada, uno por mensaje entrante', () => {
  const [c, ...resto] = contactosDeEvento(JSON.parse(evento([texto(1, T0, { profile: { name: 'Nombre' } })])));
  assert.equal(resto.length, 0);
  assert.deepEqual(c, { telefono: tel10(1), bsuid: '', hora: T0, tienda: '', anuncioId: '', anuncioTipo: '', clicGrupo: false, escalo: false });
});

test('permiso: solo gerencia importa; otro rol 403 sin leer el KV; cursor inválido 400; sin KV 503; GET no existe', async () => {
  const t = await abrir({ 'event:1': evento([texto(1, T0)]) });
  try {
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cap@prueba.mx', 'Cap', 'capturista', 1, '', '')`).run();
    const env = t.env as unknown as { DEV_USUARIO: string; WHATSAPP_EVENTOS?: KVNamespace };
    const duenio = env.DEV_USUARIO;
    env.DEV_USUARIO = 'cap@prueba.mx';
    assert.equal((await t.importar()).status, 403);
    assert.deepEqual([t.llamadas.list, t.llamadas.get], [0, 0]);
    assert.equal(t.filas().length, 0);
    env.DEV_USUARIO = duenio;
    for (const cursor of ['con espacio', 'a'.repeat(513), '../etc', '<script>', 'x\ny', 5, {}, ['a']]) {
      assert.equal((await t.importar(cursor as string)).status, 400, JSON.stringify(cursor));
    }
    assert.equal((await t.importar()).status, 200);   // gerencia sí
    assert.equal((await t.pedir('/api/contactos/importar', undefined, 'GET')).status, 404);
    assert.deepEqual(t.filas().map((f) => f.telefono), [tel10(1)]);
    delete env.WHATSAPP_EVENTOS;
    assert.equal((await t.importar()).status, 503);
  } finally { t.db.close(); }
});

test('pantalla: botón con confirmación y repetición por cursor hasta terminado; sin logs de teléfonos en la ruta', () => {
  const html = readFileSync('public/contactos.html', 'utf8');
  assert.match(html, />Recuperar los últimos 7 días</);
  assert.match(html, /últimos 7 días \(sin el texto de sus mensajes\)\. Se puede repetir sin duplicar a nadie\./);
  assert.match(html, /\/api\/contactos\/importar/);
  assert.match(html, /d\.terminado/);
  assert.ok(!/dueño/i.test(html));
  const fuente = readFileSync('src/contactos.ts', 'utf8');
  assert.ok(!/console\./.test(fuente.slice(fuente.indexOf('Recuperación de los últimos 7 días'))));
});
