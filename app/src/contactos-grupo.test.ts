// node --test src/contactos-grupo.test.ts: carga de la lista de integrantes de un grupo (Issue #1045, PR E). Teléfonos de ejemplo inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda } from './prueba-d1.ts';
import { registrarContacto, contactoDe, telefonosDeTexto, MIN_PARA_SALIDAS } from './contactos.ts';

const T0 = Math.floor(Date.parse('2026-12-01T10:00:00Z') / 1000);
const tel = (n: number) => `555000${String(n).padStart(4, '0')}`;   // 5550000001…

/** `n` contactos inventados (5550000001…) y atajos para cargar texto y leer las marcas de grupo. */
async function abrir(n = 8) {
  const t = tienda();
  for (let i = 1; i <= n; i++) await registrarContacto(t.env.DB, contactoDe({ tel: tel(i), hora: T0 + i })!);
  const cargar = (tiendaClave: string, texto: string) => t.pedir('/api/contactos/grupo', { tienda: tiendaClave, texto });
  const marcas = (clave = 'salk') => t.db.prepare(`select c.telefono, g.verificado_en, g.salio_en from contactos_wa_grupo g join contactos_wa c on c.id = g.contacto_id
    where g.tienda = ? order by c.telefono`).all(clave) as { telefono: string; verificado_en: string; salio_en: string }[];
  const lista = (...ns: number[]) => ns.map((x) => tel(x)).join('\n');
  return { ...t, cargar, marcas, lista };
}

test('analizador: toma teléfonos con +, espacios, guiones, puntos y paréntesis, en líneas o separados; ignora nombres, fechas y repetidos', () => {
  const texto = [
    'Integrantes (12)', '+52 1 555 000 0001', '~Persona de prueba   +52 555-000-0002', '(555) 000 0003', '555.000.0004, 5550000005; 525550000006',
    '‪+52 555 000 0007‬', '5550000001', 'Se unió el 01/12/2026 a las 10:30', 'Tienda 24 horas 7', 'Admin del grupo', '12345', '+1 (415) 555 0100',
  ].join('\n');
  // El +1 con 11 dígitos no tiene forma de teléfono mexicano y se ignora; el 5550000001 repetido cuenta una vez.
  assert.deepEqual(telefonosDeTexto(texto), [1, 2, 3, 4, 5, 6, 7].map(tel));
});

test('analizador: números pegados con espacio de por medio se leen uno a uno y un texto sin teléfonos da vacío', () => {
  assert.deepEqual(telefonosDeTexto('5550000001 5550000002\n5550000003'), [tel(1), tel(2), tel(3)]);
  assert.deepEqual(telefonosDeTexto('Hola\nsin números 12 34\n'), []);
  assert.deepEqual(telefonosDeTexto(''), []);
});

test('carga: marca a los contactos presentes, descarta a quien no es contacto y no guarda ningún teléfono nuevo', async () => {
  const t = await abrir();
  try {
    const antes = (t.db.prepare('select telefono from contactos_wa order by id').all() as { telefono: string }[]).map((f) => f.telefono);
    const r = await t.cargar('salk', `${t.lista(1, 2, 3, 4, 5)}\n+52 555 999 0001\n5559990002`);
    assert.equal(r.status, 200);
    assert.deepEqual({ ...r.cuerpo }, { tienda: 'salk', leidos: 7, contactos: 5, no_coinciden: 2, nuevos: 5, ya_estaban: 0, salieron: 0, salidas_aplicadas: true, minimo: MIN_PARA_SALIDAS });
    assert.deepEqual(t.marcas().map((m) => m.telefono), [tel(1), tel(2), tel(3), tel(4), tel(5)]);
    assert.ok(t.marcas().every((m) => m.salio_en === '' && /^2\d{3}-\d\d-\d\dT/.test(m.verificado_en)));
    assert.deepEqual((t.db.prepare('select telefono from contactos_wa order by id').all() as { telefono: string }[]).map((f) => f.telefono), antes);   // los ajenos no se guardaron
    assert.equal(t.db.prepare('select count(*) n from contactos_wa_grupo').get()!.n, 5);
    assert.equal(t.marcas('romero').length, 0);   // solo la tienda elegida
  } finally { t.db.close(); }
});

test('idempotente: repetir la misma lista deja las mismas marcas y no cuenta salidas; actualiza verificado_en', async () => {
  const t = await abrir();
  try {
    const texto = t.lista(1, 2, 3, 4, 5, 6);
    await t.cargar('salk', texto);
    const a = t.marcas();
    t.db.prepare(`update contactos_wa_grupo set verificado_en = '2026-01-01T00:00:00.000Z'`).run();
    const r = await t.cargar('salk', texto);
    assert.deepEqual({ nuevos: r.cuerpo.nuevos, ya_estaban: r.cuerpo.ya_estaban, salieron: r.cuerpo.salieron }, { nuevos: 0, ya_estaban: 6, salieron: 0 });
    const b = t.marcas();
    assert.deepEqual(b.map((m) => [m.telefono, m.salio_en]), a.map((m) => [m.telefono, m.salio_en]));
    assert.ok(b.every((m) => m.verificado_en > '2026-12-01'));
  } finally { t.db.close(); }
});

test('salidas: quien ya no aparece recibe salio_en una sola vez; si vuelve, se limpia', async () => {
  const t = await abrir();
  try {
    await t.cargar('salk', t.lista(1, 2, 3, 4, 5, 6));
    const r = await t.cargar('salk', t.lista(1, 2, 3, 4, 5, 7));   // sale el 6, entra el 7
    assert.deepEqual({ nuevos: r.cuerpo.nuevos, ya_estaban: r.cuerpo.ya_estaban, salieron: r.cuerpo.salieron }, { nuevos: 1, ya_estaban: 5, salieron: 1 });
    const salio = t.marcas().find((m) => m.telefono === tel(6))!;
    assert.match(salio.salio_en, /^2\d{3}-/);
    assert.equal(t.marcas().find((m) => m.telefono === tel(7))!.salio_en, '');
    // Otra carga donde sigue ausente: conserva la primera fecha de salida y no la vuelve a contar.
    t.db.prepare(`update contactos_wa_grupo set salio_en = '2026-11-30T00:00:00.000Z' where salio_en <> ''`).run();
    const r2 = await t.cargar('salk', t.lista(1, 2, 3, 4, 5, 7));
    assert.equal(r2.cuerpo.salieron, 0);
    assert.equal(t.marcas().find((m) => m.telefono === tel(6))!.salio_en, '2026-11-30T00:00:00.000Z');
    // Vuelve a aparecer: cuenta como nuevo y sin salio_en.
    const r3 = await t.cargar('salk', t.lista(1, 2, 3, 4, 5, 6, 7));
    assert.equal(r3.cuerpo.nuevos, 1);
    assert.equal(t.marcas().find((m) => m.telefono === tel(6))!.salio_en, '');
    // Las marcas de otra tienda no se tocan.
    await t.cargar('romero', t.lista(1, 2, 3, 4, 5));
    await t.cargar('salk', t.lista(1, 2, 3, 4, 5));
    assert.equal(t.marcas('romero').filter((m) => m.salio_en !== '').length, 0);
  } finally { t.db.close(); }
});

test('salvaguarda: con menos de MIN_PARA_SALIDAS teléfonos se marca a los presentes pero no se saca a nadie', async () => {
  const t = await abrir();
  try {
    await t.cargar('salk', t.lista(1, 2, 3, 4, 5, 6));
    const r = await t.cargar('salk', t.lista(1, 2));   // pegado parcial o equivocado
    assert.equal(r.status, 200);
    assert.deepEqual({ leidos: r.cuerpo.leidos, salieron: r.cuerpo.salieron, aplicadas: r.cuerpo.salidas_aplicadas }, { leidos: 2, salieron: 0, aplicadas: false });
    assert.equal(t.marcas().filter((m) => m.salio_en !== '').length, 0);
    assert.equal(t.marcas().length, 6);
    // Justo en el umbral sí cuenta.
    const justo = await t.cargar('salk', t.lista(1, 2, 3, 4, 5));
    assert.equal(justo.cuerpo.salidas_aplicadas, true);
    assert.equal(justo.cuerpo.salieron, 1);
  } finally { t.db.close(); }
});

test('no registrar: quien pidió que no lo registren no entra a ninguna marca de grupo', async () => {
  const t = await abrir();
  try {
    const id = (t.db.prepare('select id from contactos_wa where telefono = ?').get(tel(1)) as { id: number }).id;
    assert.equal((await t.pedir('/api/contactos/no-registrar', { id })).status, 200);
    const r = await t.cargar('salk', t.lista(1, 2, 3, 4, 5, 6));
    assert.equal(r.cuerpo.contactos, 5);
    assert.deepEqual(t.marcas().map((m) => m.telefono), [tel(2), tel(3), tel(4), tel(5), tel(6)]);
  } finally { t.db.close(); }
});

test('validación: tienda desconocida, cuerpo mal formado, texto sin teléfonos o demasiado grande no escriben nada', async () => {
  const t = await abrir();
  try {
    assert.equal((await t.cargar('otra', t.lista(1, 2, 3, 4, 5))).status, 400);
    assert.equal((await t.pedir('/api/contactos/grupo', { tienda: 'salk' })).status, 400);
    assert.equal((await t.pedir('/api/contactos/grupo', { tienda: 'salk', texto: 5 })).status, 400);
    const vacio = await t.cargar('salk', 'Integrantes: nombres sin números');
    assert.equal(vacio.status, 400);
    assert.match(vacio.cuerpo.error, /ningún teléfono/);
    assert.equal((await t.cargar('salk', `${t.lista(1, 2, 3, 4, 5)}\n${'x'.repeat(200_001)}`)).status, 413);
    assert.equal((await t.pedir('/api/contactos/grupo', undefined, 'GET')).status, 404);
    assert.equal(t.db.prepare('select count(*) n from contactos_wa_grupo').get()!.n, 0);
  } finally { t.db.close(); }
});

test('permiso: solo gerencia carga listas; otro rol recibe 403 y no se escribe nada', async () => {
  const t = await abrir();
  try {
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cap@prueba.mx', 'Cap', 'capturista', 1, '', '')`).run();
    (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = 'cap@prueba.mx';
    assert.equal((await t.cargar('salk', t.lista(1, 2, 3, 4, 5))).status, 403);
    assert.equal(t.db.prepare('select count(*) n from contactos_wa_grupo').get()!.n, 0);
  } finally { t.db.close(); }
});

test('la lista cargada aparece en /api/contactos como «en el grupo» y la página trae la sección con su aviso', async () => {
  const t = await abrir();
  try {
    await t.cargar('romero', t.lista(1, 2, 3, 4, 5));
    const r = (await t.pedir('/api/contactos?en_grupo=si', undefined, 'GET')).cuerpo;
    assert.equal(r.total, 5);
    assert.equal(r.totales.en_grupo, 5);
    assert.equal(r.contactos[0].grupos[0].tienda, 'romero');
    const html = readFileSync('public/contactos.html', 'utf8');
    assert.match(html, /Cargar integrantes de un grupo/);
    assert.match(html, /guardados en su agenda pueden aparecer con nombre y sin número/);
    assert.match(html, /\/api\/contactos\/grupo/);
  } finally { t.db.close(); }
});
