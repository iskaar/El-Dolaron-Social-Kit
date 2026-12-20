// node --test src/contactos.test.ts: registro de contactos de WhatsApp (Issue #1045). Teléfonos de ejemplo inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.ts';
import { tienda } from './prueba-d1.ts';
import { telefonoWa, limpiarContactos, borrarContacto, contactoDe } from './contactos.ts';
import { cuerpoDeContacto } from '../../whatsapp/contacto.mjs';

const TOKEN = 'token-de-prueba-largo-0123456789';
const TEL = '5215550000001';          // 521 + 10 dígitos
const NACIONAL = '5550000001';
const T0 = Math.floor(Date.parse('2026-12-01T10:00:00Z') / 1000);
const cab = (token: string | null = TOKEN) => (token === null ? {} : { 'x-asistente-token': token });

function abrir() {
  const t = tienda();
  t.env.ASISTENTE_TOKEN = TOKEN;
  const enviar = (cuerpo: unknown, token: string | null = TOKEN) => t.pedir('/api/asistente/contacto', cuerpo, 'POST', cab(token));
  const filas = () => t.db.prepare('select * from contactos_wa order by id').all() as Record<string, any>[];
  return { t, enviar, filas };
}

test('normalización: 52, 521 y 10 dígitos dan la misma forma que clientes.telefono', () => {
  for (const v of ['5215550000001', '525550000001', '5550000001', '+52 1 555 000 0001', '+52 (555) 000-0001', '555-000-0001'])
    assert.equal(telefonoWa(v), NACIONAL, v);
  for (const v of ['', null, undefined, '12345', '55500000011', '521555000', '5415550000001', '52155500000011']) assert.equal(telefonoWa(v), null, String(v));
});

test('alta: guarda solo la lista cerrada, con el teléfono normalizado y sin que el asistente tenga que leerla de vuelta', async () => {
  const { t, enviar, filas } = abrir();
  try {
    const r = await t.pedir('/api/asistente/contacto', { tel: TEL, hora: T0, tienda: 'salk', anuncio: { id: '120000000000001', tipo: 'ad' }, clic_grupo: true, escalo: true }, 'POST', cab());
    assert.equal(r.status, 204);
    const [f] = filas();
    const iso = new Date(T0 * 1000).toISOString();
    assert.deepEqual({ ...f, id: 0 }, { id: 0, telefono: NACIONAL, bsuid: '', primer_mensaje: iso, ultimo_mensaje: iso, tienda: 'salk', anuncio_id: '120000000000001',
      anuncio_tipo: 'ad', clic_grupo_en: iso, clic_grupo_tienda: 'salk', escalo_en: iso, no_registrar: 0, token_grupo: '' });
    // Solo por POST: no hay lectura.
    assert.equal((await t.pedir('/api/asistente/contacto', undefined, 'GET', cab())).status, 404);
    assert.equal((await enviar({ tel: TEL }, null)).status, 401);
  } finally { t.db.close(); }
});

test('repetir el mismo mensaje no cambia nada; el 52, el 521 y los 10 dígitos son la misma persona', async () => {
  const { enviar, filas, t } = abrir();
  try {
    const cuerpo = { tel: TEL, hora: T0, tienda: 'romero', anuncio: { id: '111', tipo: 'post' } };
    assert.equal((await enviar(cuerpo)).status, 204);
    const antes = JSON.stringify(filas());
    for (const tel of [TEL, '525550000001', NACIONAL]) assert.equal((await enviar({ ...cuerpo, tel })).status, 204);
    assert.equal(JSON.stringify(filas()), antes);
  } finally { t.db.close(); }
});

test('actualización parcial: conserva el primer mensaje y el anuncio, sube el último, no pisa con vacío', async () => {
  const { enviar, filas, t } = abrir();
  try {
    await enviar({ tel: TEL, hora: T0, tienda: 'salk', anuncio: { id: '111', tipo: 'ad' }, clic_grupo: true });
    // Mensaje posterior sin tienda, sin anuncio y sin banderas: solo sube el último.
    await enviar({ tel: TEL, hora: T0 + 3600 });
    let [f] = filas();
    assert.equal(f.primer_mensaje, new Date(T0 * 1000).toISOString());
    assert.equal(f.ultimo_mensaje, new Date((T0 + 3600) * 1000).toISOString());
    assert.deepEqual([f.tienda, f.anuncio_id, f.anuncio_tipo, f.clic_grupo_tienda], ['salk', '111', 'ad', 'salk']);
    assert.equal(f.clic_grupo_en, new Date(T0 * 1000).toISOString());
    assert.equal(f.escalo_en, '');
    // Cambia de tienda y escala; el anuncio nuevo NO reemplaza al del primer contacto.
    await enviar({ tel: TEL, hora: T0 + 7200, tienda: 'romero', anuncio: { id: '222', tipo: 'post' }, escalo: true });
    [f] = filas();
    assert.deepEqual([f.tienda, f.anuncio_id, f.anuncio_tipo, f.escalo_en], ['romero', '111', 'ad', new Date((T0 + 7200) * 1000).toISOString()]);
    // Un reintento viejo (hora anterior) no baja el último mensaje ni devuelve la tienda anterior.
    await enviar({ tel: TEL, hora: T0 + 10, tienda: 'soledad' });
    [f] = filas();
    assert.deepEqual([f.tienda, f.ultimo_mensaje], ['romero', new Date((T0 + 7200) * 1000).toISOString()]);
    // Un primer mensaje que llega tarde sí adelanta el primero.
    await enviar({ tel: TEL, hora: T0 - 60 });
    assert.equal(filas()[0].primer_mensaje, new Date((T0 - 60) * 1000).toISOString());
    assert.equal(filas().length, 1);
  } finally { t.db.close(); }
});

test('solo BSUID: se registra sin teléfono y luego se completa; una hora futura se acota a ahora', async () => {
  const { enviar, filas, t } = abrir();
  try {
    assert.equal((await enviar({ bsuid: 'MX.ejemplo-0001', hora: T0 })).status, 204);
    assert.deepEqual([filas()[0].telefono, filas()[0].bsuid], ['', 'MX.ejemplo-0001']);
    assert.equal((await enviar({ bsuid: 'MX.ejemplo-0001', hora: T0 + 5, tienda: 'soledad' })).status, 204);
    assert.equal(filas().length, 1);
    assert.equal(filas()[0].tienda, 'soledad');
    // Llega el teléfono de otra persona con un BSUID ya tomado: no choca ni se roba el BSUID.
    assert.equal((await enviar({ tel: TEL, bsuid: 'MX.ejemplo-0001', hora: T0 })).status, 204);
    assert.deepEqual(filas().map((f) => [f.telefono, f.bsuid]), [['', 'MX.ejemplo-0001'], [NACIONAL, '']]);
    // Futuro: se acota.
    assert.equal((await enviar({ tel: '5215550000002', hora: Math.floor(Date.now() / 1000) + 86400 * 30 })).status, 204);
    assert.ok(Date.parse(filas()[2].ultimo_mensaje) <= Date.now());
  } finally { t.db.close(); }
});

test('no_registrar: quien pidió no ser registrada no se actualiza', async () => {
  const { enviar, filas, t } = abrir();
  try {
    await enviar({ tel: TEL, hora: T0 });
    t.db.prepare(`update contactos_wa set no_registrar = 1, tienda = '', ultimo_mensaje = '2026-01-01T00:00:00.000Z', primer_mensaje = '2026-01-01T00:00:00.000Z'`).run();
    const antes = JSON.stringify(filas());
    assert.equal((await enviar({ tel: TEL, hora: T0 + 100, tienda: 'salk', anuncio: { id: '9', tipo: 'ad' }, clic_grupo: true, escalo: true })).status, 204);
    assert.equal(JSON.stringify(filas()), antes);
  } finally { t.db.close(); }
});

test('400 por campo extra, valores fuera de lista, sin identificador o cuerpo grande; nada se guarda', async () => {
  const { enviar, filas, t } = abrir();
  try {
    const bueno = { tel: TEL, hora: T0, tienda: 'salk', anuncio: { id: '111', tipo: 'ad' } };
    const malos: unknown[] = [
      { ...bueno, nombre: 'Persona Ejemplo' }, { ...bueno, texto: 'hola' }, { ...bueno, ctwa_clid: 'abc' }, { ...bueno, tienda: 'centro' }, { ...bueno, tienda: 7 },
      { ...bueno, anuncio: { id: '111', tipo: 'video' } }, { ...bueno, anuncio: { id: 'abc', tipo: 'ad' } }, { ...bueno, anuncio: { id: '1'.repeat(33), tipo: 'ad' } },
      { ...bueno, anuncio: { id: '111' } }, { ...bueno, anuncio: { id: '111', tipo: 'ad', url: 'https://x.test' } }, { ...bueno, anuncio: 'ad' },
      { ...bueno, tel: '12345' }, { ...bueno, tel: 5215550000001 }, { ...bueno, tel: 'tel 5215550000001' }, { ...bueno, bsuid: 'con espacio' }, { ...bueno, bsuid: 7 },
      { ...bueno, hora: 'ayer' }, { ...bueno, hora: 1.5 }, { ...bueno, hora: -1 }, { ...bueno, escalo: 'si' }, { ...bueno, clic_grupo: 1 },
      { hora: T0, tienda: 'salk' }, {}, 'hola', [bueno], null, { ...bueno, tel: undefined, bsuid: undefined },
    ];
    for (const malo of malos) assert.equal((await enviar(malo)).status, 400, JSON.stringify(malo));
    const largo = await t.enviar('/api/asistente/contacto', { ...bueno, bsuid: 'a'.repeat(700) }, 'POST', cab());
    assert.equal(largo.status, 400);
    assert.equal(filas().length, 0);
  } finally { t.db.close(); }
});

test('si la base falla responde 503 sin romper al asistente', async () => {
  const { enviar, t } = abrir();
  try {
    t.db.exec('drop table contactos_wa_grupo; drop table contactos_wa');
    assert.equal((await enviar({ tel: TEL })).status, 503);
  } finally { t.db.close(); }
});

test('limpieza: borra lo de más de 12 meses (y sus marcas de grupo); conserva lo vigente y a quien pidió no ser registrada', async () => {
  const { enviar, filas, t } = abrir();
  try {
    const ahora = Date.parse('2026-12-07T12:00:00Z');
    const dias = (n: number) => Math.floor((ahora - n * 86400_000) / 1000);
    await enviar({ tel: '5215550000011', hora: dias(400) });   // vencido
    await enviar({ tel: '5215550000012', hora: dias(364) });   // vigente
    await enviar({ tel: '5215550000013', hora: dias(500) });   // vencido, pero pidió no ser registrada
    t.db.prepare(`update contactos_wa set no_registrar = 1 where telefono = '5550000013'`).run();
    const vencido = filas().find((f) => f.telefono === '5550000011')!.id;
    t.db.prepare(`insert into contactos_wa_grupo (contacto_id, tienda, verificado_en) values (?, 'salk', '2026-06-01')`).run(vencido);
    await limpiarContactos(t.env.DB, ahora);
    assert.deepEqual(filas().map((f) => f.telefono), ['5550000012', '5550000013']);
    assert.equal((t.db.prepare('select count(*) as n from contactos_wa_grupo').get() as { n: number }).n, 0);
  } finally { t.db.close(); }
});

test('el cron diario (09:00 UTC) corre la limpieza; una corrida de las 09:15 no', async () => {
  const { enviar, filas, t } = abrir();
  try {
    await enviar({ tel: '5215550000011', hora: Math.floor((Date.now() - 400 * 86400_000) / 1000) });
    const correr = async (hora: string) => { await worker.scheduled!({ scheduledTime: Date.parse(hora) } as never, t.env, t.ctx as never); await t.esperar(); };
    await correr('2026-12-07T09:15:00Z');
    assert.equal(filas().length, 1);
    await correr('2026-12-07T09:00:00Z');
    assert.equal(filas().length, 0);
  } finally { t.db.close(); }
});

test('borrar un contacto a petición quita el renglón y sus marcas de grupo, y nada más', async () => {
  const { enviar, filas, t } = abrir();
  try {
    await enviar({ tel: '5215550000011', hora: T0 }); await enviar({ tel: '5215550000012', hora: T0 });
    const [a, b] = filas();
    for (const f of [a, b]) t.db.prepare(`insert into contactos_wa_grupo (contacto_id, tienda, verificado_en) values (?, 'salk', '2026-12-01')`).run(f.id);
    await borrarContacto(t.env.DB, a.id);
    assert.deepEqual(filas().map((f) => f.id), [b.id]);
    assert.deepEqual((t.db.prepare('select contacto_id from contactos_wa_grupo').all() as { contacto_id: number }[]).map((f) => f.contacto_id), [b.id]);
  } finally { t.db.close(); }
});

test('lo que arma el Worker de WhatsApp (whatsapp/contacto.mjs) cumple la lista cerrada de contactoDe, con todos sus campos y con los mínimos', () => {
  const mensaje = { from_user_id: 'MX.13491208655302741918', timestamp: String(T0), text: { body: 'no viaja' }, referral: { source_id: '120000000000001', source_type: 'ad', ctwa_clid: 'no viaja' } };
  for (const caso of [
    { de: TEL, mensaje, tienda: 'salk', escalo: true },
    { de: TEL, mensaje: {} },
    { de: 'MX.13491208655302741918', mensaje: { timestamp: String(T0), referral: { source_id: '5', source_type: 'post' } }, tienda: 'romero' },
    { de: NACIONAL, mensaje: { timestamp: 'no es una hora' }, tienda: 'otra' },
  ]) {
    const cuerpo = cuerpoDeContacto(caso);
    assert.ok(cuerpo, JSON.stringify(caso));
    const c = contactoDe(cuerpo);
    assert.ok(c, `la app rechaza ${JSON.stringify(cuerpo)}`);
    assert.equal(c.telefono, caso.de === 'MX.13491208655302741918' ? '' : NACIONAL);
    assert.equal(c.clicGrupo, false, 'el bot nunca manda clic_grupo');
  }
  assert.deepEqual(contactoDe(cuerpoDeContacto({ de: TEL, mensaje, tienda: 'salk', escalo: true })), { telefono: NACIONAL, bsuid: 'MX.13491208655302741918', hora: T0,
    tienda: 'salk', anuncioId: '120000000000001', anuncioTipo: 'ad', clicGrupo: false, escalo: true });
});
