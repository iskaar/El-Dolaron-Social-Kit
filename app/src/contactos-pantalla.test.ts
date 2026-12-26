// node --test src/contactos-pantalla.test.ts: pantalla /contactos de gerencia (Issue #1045, PR D). Teléfonos de ejemplo inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda } from './prueba-d1.ts';
import { permiso } from './cuentas.ts';
import { registrarContacto, contactoDe } from './contactos.ts';

const T0 = Math.floor(Date.parse('2026-12-01T10:00:00Z') / 1000);
const tel = (n: number) => `555000${String(n).padStart(4, '0')}`;   // 5550000001…
const filasCsv = (texto: string) => texto.replace(/^﻿/, '').split('\r\n').map((f) => f.split(','));

/** Cinco contactos con datos distintos: 1 socio con anuncio y grupo, 2 sin nada, 3 con clic y tienda, 4 salió del grupo, 5 escaló. */
async function abrir(llenar = true) {
  const t = tienda();
  if (llenar) {
    const alta = (cuerpo: Record<string, unknown>) => registrarContacto(t.env.DB, contactoDe(cuerpo)!);
    await alta({ tel: tel(1), hora: T0, tienda: 'salk', anuncio: { id: '120000000000001', tipo: 'ad' } });
    await alta({ tel: tel(2), hora: T0 + 60 });
    await alta({ tel: tel(3), hora: T0 + 120, tienda: 'romero', clic_grupo: true });
    await alta({ tel: tel(4), hora: T0 + 180, tienda: 'salk' });
    await alta({ tel: tel(5), hora: T0 + 240, tienda: 'soledad', escalo: true });
    const id = (n: number) => (t.db.prepare('select id from contactos_wa where telefono = ?').get(tel(n)) as { id: number }).id;
    t.db.prepare(`insert into contactos_wa_grupo (contacto_id, tienda, verificado_en, salio_en) values (?, 'salk', '2026-12-02T18:00:00.000Z', ''), (?, 'salk', '2026-12-02T18:00:00.000Z', '2026-12-05T18:00:00.000Z')`).run(id(1), id(4));
    t.db.prepare(`insert into clientes (id, numero, nombre, telefono, bases_version, registrado_por, creado_en) values ('c1', 1, 'Socio de prueba', ?, 'v', 'x', '')`).run(tel(1));
  }
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const lista = async (consulta = '') => (await t.pedir(`/api/contactos${consulta}`, undefined, 'GET')).cuerpo;
  const telefonos = async (consulta = '') => ((await lista(consulta)).contactos as { telefono: string }[]).map((c) => c.telefono);
  return { ...t, como, lista, telefonos };
}

test('permiso: pantalla, lectura, CSV y escrituras son solo de gerencia; sin sesión o con otro rol se rechaza', async () => {
  for (const [ruta, metodo] of [['/contactos', 'GET'], ['/api/contactos', 'GET'], ['/api/contactos.csv', 'GET'],
    ['/api/contactos/borrar', 'POST'], ['/api/contactos/no-registrar', 'POST']] as const) assert.deepEqual(permiso(ruta, metodo), [], ruta);
  const t = await abrir();
  try {
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cap@prueba.mx', 'Cap', 'capturista', 1, '', '')`).run();
    t.como('cap@prueba.mx');
    for (const [ruta, metodo] of [['/api/contactos', 'GET'], ['/api/contactos.csv', 'GET'], ['/api/contactos/borrar', 'POST'], ['/api/contactos/no-registrar', 'POST']] as const) {
      const r = await t.enviar(ruta, metodo === 'POST' ? { id: 1 } : undefined, metodo);
      assert.equal(r.status, 403, `${metodo} ${ruta}`);
    }
    const pagina = await t.enviar('/contactos');   // la pantalla redirige a /sin-acceso, nunca la sirve
    assert.equal(pagina.status, 302);
    assert.match(pagina.headers.get('location') ?? '', /sin-acceso/);
    assert.equal(t.db.prepare('select count(*) n from contactos_wa').get()!.n, 5);   // el 403 no tocó nada
    t.como('desconocido@prueba.mx');
    assert.ok([401, 403].includes((await t.enviar('/api/contactos')).status));
    t.como('dueno@prueba.mx');
    assert.equal((await t.enviar('/api/contactos')).status, 200);
  } finally { t.db.close(); }
});

test('lista: por último mensaje descendente, fecha de tienda (UTC-6), socio solo sí/no y totales de toda la tabla', async () => {
  const t = await abrir();
  try {
    const r = await t.lista();
    assert.deepEqual(r.contactos.map((c: any) => c.telefono), [tel(5), tel(4), tel(3), tel(2), tel(1)]);
    assert.deepEqual(r.totales, { contactos: 5, con_tienda: 4, clic_grupo: 1, en_grupo: 1, socios: 1 });
    assert.equal(r.total, 5);
    const uno = r.contactos.find((c: any) => c.telefono === tel(1));
    assert.equal(uno.primer_mensaje, '2026-12-01 04:00');   // 10:00 UTC = 04:00 en la tienda
    assert.equal(uno.socio, true);
    assert.equal(uno.anuncio_id, '120000000000001');
    assert.equal(uno.anuncio_tipo, 'ad');
    assert.deepEqual(uno.grupos, [{ tienda: 'salk', desde: '2026-12-02', salio: '' }]);
    assert.equal(JSON.stringify(r).includes('Socio de prueba'), false);   // el cruce no filtra datos del socio
    assert.equal(r.contactos.find((c: any) => c.telefono === tel(3)).clic_grupo_tienda, 'romero');
    assert.equal(r.contactos.find((c: any) => c.telefono === tel(5)).escalo, '2026-12-01 04:04');
    assert.equal(r.contactos.find((c: any) => c.telefono === tel(4)).grupos[0].salio, '2026-12-05');
  } finally { t.db.close(); }
});

test('filtros: tienda, anuncio, clic al grupo, en el grupo y búsqueda por teléfono; uno inválido es 400', async () => {
  const t = await abrir();
  try {
    assert.deepEqual(await t.telefonos('?tienda=salk'), [tel(4), tel(1)]);
    assert.deepEqual(await t.telefonos('?anuncio=si'), [tel(1)]);
    assert.deepEqual(await t.telefonos('?anuncio=no'), [tel(5), tel(4), tel(3), tel(2)]);
    assert.deepEqual(await t.telefonos('?clic_grupo=si'), [tel(3)]);
    assert.deepEqual(await t.telefonos('?en_grupo=si'), [tel(1)]);   // quien salió ya no cuenta como «en el grupo»
    assert.deepEqual(await t.telefonos('?en_grupo=no'), [tel(5), tel(4), tel(3), tel(2)]);
    assert.deepEqual(await t.telefonos('?q=0003'), [tel(3)]);
    assert.deepEqual(await t.telefonos('?q=555-000%200002'), [tel(2)]);   // solo cuentan los dígitos
    assert.deepEqual(await t.telefonos('?tienda=salk&en_grupo=no'), [tel(4)]);
    assert.deepEqual(await t.telefonos('?q=0009'), []);
    const sinNada = await t.lista('?q=0009');
    assert.equal(sinNada.total, 0);
    assert.equal(sinNada.totales.contactos, 5);   // los totales no dependen del filtro
    for (const mala of ['?tienda=otra', '?anuncio=quizas', '?clic_grupo=1', '?en_grupo=x']) assert.equal((await t.pedir(`/api/contactos${mala}`, undefined, 'GET')).status, 400, mala);
  } finally { t.db.close(); }
});

test('paginación: 50 por página, la segunda trae el resto', async () => {
  const t = await abrir(false);
  try {
    for (let n = 1; n <= 53; n++) await registrarContacto(t.env.DB, contactoDe({ tel: tel(n), hora: T0 + n })!);
    const uno = await t.lista();
    assert.equal(uno.contactos.length, 50);
    assert.equal(uno.total, 53);
    assert.equal(uno.contactos[0].telefono, tel(53));
    const dos = await t.lista('?pagina=2');
    assert.deepEqual(dos.contactos.map((c: any) => c.telefono), [tel(3), tel(2), tel(1)]);
  } finally { t.db.close(); }
});

test('CSV: mismas columnas y filtros, BOM, en el grupo solo si sigue; permiso de gerencia', async () => {
  const t = await abrir();
  try {
    const todos = await t.pedirTexto('/api/contactos.csv');
    assert.equal(todos.status, 200);
    assert.match(todos.tipo, /text\/csv/);
    assert.ok(todos.texto.startsWith('﻿'));
    const filas = filasCsv(todos.texto);
    assert.deepEqual(filas[0], ['telefono', 'primer_mensaje', 'ultimo_mensaje', 'tienda', 'anuncio_tipo', 'anuncio_id', 'clic_grupo', 'clic_grupo_tienda', 'escalo',
      'en_grupo', 'grupo', 'socio', 'no_registrar']);
    assert.equal(filas.length, 6);
    const por = (n: number) => filas.find((f) => f[0] === tel(n))!;
    assert.deepEqual(por(1), [tel(1), '2026-12-01 04:00', '2026-12-01 04:00', 'salk', 'ad', '120000000000001', '', '', '', 'sí', 'salk 2026-12-02', 'sí', 'no']);
    assert.deepEqual(por(4).slice(9), ['no', '', 'no', 'no']);   // salió del grupo
    assert.equal(por(3)[6], '2026-12-01 04:02');
    assert.equal(por(3)[7], 'romero');
    const filtrado = filasCsv((await t.pedirTexto('/api/contactos.csv?tienda=salk&en_grupo=no')).texto);
    assert.deepEqual(filtrado.slice(1).map((f) => f[0]), [tel(4)]);
    assert.equal((await t.enviar('/api/contactos.csv?tienda=otra')).status, 400);
  } finally { t.db.close(); }
});

test('borrar: elimina el renglón y sus marcas de grupo; id inválido 400, inexistente 404', async () => {
  const t = await abrir();
  try {
    const id = (t.db.prepare('select id from contactos_wa where telefono = ?').get(tel(1)) as { id: number }).id;
    assert.equal((await t.pedir('/api/contactos/borrar', { id: 'x' })).status, 400);
    assert.equal((await t.pedir('/api/contactos/borrar', { id: 0 })).status, 400);
    assert.equal((await t.pedir('/api/contactos/borrar', { id: 99999 })).status, 404);
    assert.equal((await t.pedir('/api/contactos/borrar', { id })).status, 200);
    assert.equal(t.db.prepare('select count(*) n from contactos_wa where id = ?').get(id)!.n, 0);
    assert.equal(t.db.prepare('select count(*) n from contactos_wa_grupo where contacto_id = ?').get(id)!.n, 0);
    assert.equal(t.db.prepare('select count(*) n from contactos_wa').get()!.n, 4);
    assert.equal((await t.pedir('/api/contactos/borrar', { id })).status, 404);   // repetirlo no rompe nada
    assert.equal((await t.pedir('/api/contactos/borrar', undefined, 'GET')).status, 404);
  } finally { t.db.close(); }
});

test('no registrar: deja solo el teléfono con la marca, sin grupos; un mensaje nuevo ya no lo escribe y la limpieza lo conserva', async () => {
  const t = await abrir();
  try {
    const id = (t.db.prepare('select id from contactos_wa where telefono = ?').get(tel(1)) as { id: number }).id;
    assert.equal((await t.pedir('/api/contactos/no-registrar', { id })).status, 200);
    const fila = t.db.prepare('select * from contactos_wa where id = ?').get(id) as Record<string, unknown>;
    assert.deepEqual({ ...fila }, { id, telefono: tel(1), bsuid: '', primer_mensaje: '', ultimo_mensaje: '', tienda: '', anuncio_id: '', anuncio_tipo: '',
      clic_grupo_en: '', clic_grupo_tienda: '', escalo_en: '', no_registrar: 1, token_grupo: '' });
    assert.equal(t.db.prepare('select count(*) n from contactos_wa_grupo where contacto_id = ?').get(id)!.n, 0);
    // Vuelve a escribir: no se toca nada.
    await registrarContacto(t.env.DB, contactoDe({ tel: tel(1), hora: T0 + 9999, tienda: 'romero', escalo: true })!);
    assert.equal((t.db.prepare('select tienda, ultimo_mensaje from contactos_wa where id = ?').get(id) as Record<string, string>).tienda, '');
    // En la pantalla aparece marcado y fuera de los totales.
    const r = await t.lista();
    assert.equal(r.contactos.find((c: any) => c.telefono === tel(1)).no_registrar, true);
    assert.deepEqual(r.totales, { contactos: 4, con_tienda: 3, clic_grupo: 1, en_grupo: 0, socios: 0 });
    assert.equal((await t.pedir('/api/contactos/no-registrar', { id: 99999 })).status, 404);
  } finally { t.db.close(); }
});

test('sin la migración 096: lectura, CSV y acciones responden 503 con un mensaje claro', async () => {
  const t = await abrir(false);
  try {
    t.db.exec('drop table contactos_wa_grupo; drop table contactos_wa;');
    for (const r of [await t.pedir('/api/contactos', undefined, 'GET'), await t.pedir('/api/contactos/borrar', { id: 1 }), await t.pedir('/api/contactos.csv', undefined, 'GET')]) {
      assert.equal(r.status, 503);
      assert.match(r.cuerpo.error, /migración 096/);
    }
  } finally { t.db.close(); }
});

test('la página: enlazada desde /mensajes, estado vacío, errores y textos sin «dueño»', () => {
  const html = readFileSync('public/contactos.html', 'utf8');
  assert.match(readFileSync('public/mensajes.html', 'utf8'), /href="\/contactos"/);
  assert.match(html, /Todavía no hay contactos registrados\./);
  assert.match(html, /mostrarError\(cuerpo\.error/);
  assert.doesNotMatch(html.replace(/<style[\s\S]*?<\/style>/, ''), /dueñ?o/i);
  assert.doesNotMatch(html, /innerHTML\s*=\s*[^'"\s]/);   // los datos entran solo con textContent
});

test('#1161 (WA-20): las tiendas de la pantalla salen de cuentas.ts por la API, no escritas a mano', async () => {
  const { TIENDAS } = await import('./cuentas.ts');
  const t = await abrir(false);
  try {
    const cuerpo = await t.lista();
    assert.deepEqual(cuerpo.tiendas, Object.entries(TIENDAS).map(([clave, x]) => ({ clave, nombre: x.nombre })));
  } finally { t.db.close(); }
  const html = readFileSync(new URL('../public/contactos.html', import.meta.url), 'utf8');
  for (const { nombre } of Object.values(TIENDAS)) assert.ok(!html.includes(nombre), nombre);
  assert.match(html, /ponerTiendas\(cuerpo\.tiendas\)/);
});

test('#1045: la recuperación de una sola vez ya se retiró: ni botón en la pantalla ni ruta en el servidor', async () => {
  const t = await abrir(false);
  try { assert.equal((await t.pedir('/api/contactos/importar', {})).status, 404); } finally { t.db.close(); }
  assert.doesNotMatch(readFileSync(new URL('../public/contactos.html', import.meta.url), 'utf8'), /recuperar|contactos\/importar/i);
});
