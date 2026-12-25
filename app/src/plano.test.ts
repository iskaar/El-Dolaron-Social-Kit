// node --test src/plano.test.ts
// Plano del local (#756): lectura para piso, asignar áreas solo el dueño, validación del letrero y del empleado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO } from './prueba-d1.ts';
import { NUM, LETREROS, FX, COLS, PUERTAS, SALON } from '../public/plano.js';
import { letrero } from '../public/letreros.js';

function escenario() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('ana@prueba.mx', 'ana', 'cajero', 1, '', '')`).run();
  const empleado = async (nombre: string, correo = '') => {
    const id = crypto.randomUUID();
    assert.equal((await t.pedir(`/api/nomina/empleados/${id}`, { nombre, periodo: 'diario', pago_dia: 30000, dias: [1], pin: '123456', correo })).status, 201);
    return id;
  };
  const como = (correo: string) => { t.env.DEV_USUARIO = correo; };
  return { t, empleado, como };
}

test('el plano tiene los letreros 1-36 una sola vez y letreros.js solo da letreros del plano', () => {
  const nums = Object.values(NUM).flat().sort((a, b) => (a as number) - (b as number));
  assert.deepEqual(nums, Array.from({ length: LETREROS }, (_, i) => i + 1));
  for (const categoria of ['ropa', 'hogar', 'juguetes', 'despensa', 'otros', ''])
    for (const nombre of ['', 'Vestido', 'Toalla de playa', 'Peluche', 'Detergente']) assert.ok(nums.includes(letrero({ categoria, nombre })));
});

// #1220: el dibujo sale del levantamiento del 25/12. Un mueble mal puesto se ve encimado o fuera del local.
test('la geometría del plano: una entrada en el cuarto, 13.10 m de columnas a fondo y muebles que caben sin encimarse', () => {
  type Caja = { x: number; y: number; w: number; h: number };
  const seEnciman = (a: Caja, b: Caja) => a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;
  const muebles = FX as (Caja & { id: string; zone: string })[];
  const columnas = (COLS as (Caja & { n: string })[]).map((c) => ({ id: c.n, x: c.x - c.w / 2, y: c.y - c.h / 2, w: c.w, h: c.h }));

  assert.deepEqual(PUERTAS.map(([a, b]) => [a, b]), [[1.23, 3.26], [5.18, 6.84]]);   // una sola entrada en el cuarto (núm. 125) y el acceso (núm. 129)
  assert.ok(Math.abs(SALON.y1 - SALON.columnas - 13.1) < 1e-9);
  assert.ok(Math.abs(SALON.der(SALON.columnas) - SALON.x0 - 6.42) < 1e-9 && Math.abs(SALON.der(SALON.y1) - SALON.x0 - 6.83) < 1e-9);

  for (const f of muebles) {
    const donde = `${f.id} (${f.zone})`;
    assert.ok([f.x, f.y, f.w, f.h].every(Number.isFinite) && f.w > 0 && f.h > 0, donde);
    // Cuarto de entrada 4.64 × 3.21 y acceso de 1.70 × 2.57 (cinta); lo demás va dentro del salón.
    if (f.zone === 'Cuarto de entrada') assert.ok(f.x >= 0 && f.x + f.w <= 4.64 && f.y >= 0 && f.y + f.h <= 3.21, donde);
    else if (f.zone === 'Acceso') assert.ok(f.x >= 5.16 && f.x + f.w <= SALON.der(f.y + f.h) && f.y >= 0 && f.y + f.h <= 2.57, donde);
    else assert.ok(f.x >= SALON.x0 - 1e-9 && f.x + f.w <= SALON.der(f.y + f.h / 2) + 1e-9 && f.y >= SALON.y0 && f.y + f.h <= SALON.y1 + 1e-9, donde);
  }
  for (const [i, a] of muebles.entries()) {
    for (const b of muebles.slice(i + 1)) assert.ok(!seEnciman(a, b), `${a.id} se encima con ${b.id}`);
    for (const c of columnas) assert.ok(!seEnciman(a, c), `${a.id} se encima con la columna ${c.id}`);
  }
});

test('GET /api/plano: forma, quién soy y solo empleados activos', async () => {
  const { t, empleado, como } = escenario();
  try {
    const ana = await empleado('Ana', 'ana@prueba.mx');
    const baja = await empleado('Baja');
    assert.equal((await t.pedir('/api/plano', { areas: { 3: ana, 7: baja } }, 'PUT')).status, 200);
    t.db.prepare('update empleados set activo = 0 where id = ?').run(baja);
    como('ana@prueba.mx');
    const r = await t.pedir('/api/plano');
    assert.equal(r.status, 200);
    assert.deepEqual(r.cuerpo, { areas: { 3: ana }, nombres: {}, empleados: [{ id: ana, nombre: 'Ana' }], yo: ana, puede_asignar: false });
    como(DUENO);
    const dueno = await t.pedir('/api/plano');
    assert.equal(dueno.cuerpo.yo, null);
    assert.equal(dueno.cuerpo.puede_asignar, true);
  } finally { t.db.close(); }
});

test('gerencia asigna y se conserva; otro rol recibe 403 y no cambia nada', async () => {
  const { t, empleado, como } = escenario();
  try {
    const ana = await empleado('Ana', 'ana@prueba.mx');
    como('ana@prueba.mx');
    assert.equal((await t.pedir('/api/plano', { areas: { 1: ana } }, 'PUT')).status, 403);
    como(DUENO);
    assert.equal((await t.pedir('/api/plano', { areas: { 1: ana, 36: ana } }, 'PUT')).status, 200);
    como('ana@prueba.mx');
    assert.deepEqual((await t.pedir('/api/plano')).cuerpo.areas, { 1: ana, 36: ana });
    como(DUENO);
    assert.equal((await t.pedir('/api/plano', { areas: {} }, 'PUT')).status, 200);   // quitar todas
    assert.deepEqual((await t.pedir('/api/plano')).cuerpo.areas, {});
  } finally { t.db.close(); }
});

test('letrero fuera de 1-36 o empleado inexistente/inactivo: 400 y no guarda', async () => {
  const { t, empleado } = escenario();
  try {
    const ana = await empleado('Ana');
    const baja = await empleado('Baja');
    t.db.prepare('update empleados set activo = 0 where id = ?').run(baja);
    for (const areas of [{ 0: ana }, { 37: ana }, { '01': ana }, { x: ana }, { 1.5: ana }, { 1: 'nadie' }, { 1: baja }, { 1: 7 }, [ana]]) {
      assert.equal((await t.pedir('/api/plano', { areas }, 'PUT')).status, 400, JSON.stringify(areas));
    }
    assert.equal((await t.pedir('/api/plano', {}, 'PUT')).status, 400);
    assert.equal(t.db.prepare(`select count(*) as n from config where clave = 'plano_areas'`).get()!.n, 0);
  } finally { t.db.close(); }
});

test('gerencia renombra letreros: se conserva, se mezcla, vacío lo quita; otro rol recibe 403', async () => {
  const { t, empleado, como } = escenario();
  try {
    await empleado('Ana', 'ana@prueba.mx');
    como('ana@prueba.mx');
    assert.equal((await t.pedir('/api/plano', { nombres: { 5: 'Caja' } }, 'PUT')).status, 403);
    assert.deepEqual((await t.pedir('/api/plano')).cuerpo.nombres, {});
    como(DUENO);
    const r = await t.pedir('/api/plano', { nombres: { 5: '  Caja y exhibidor  ', 22: 'Cabello y peinado', 36: 'Ñandú'.repeat(16) } }, 'PUT');
    assert.equal(r.status, 200);
    assert.deepEqual(r.cuerpo.nombres, { 5: 'Caja y exhibidor', 22: 'Cabello y peinado', 36: 'Ñandú'.repeat(16) });
    como('ana@prueba.mx');   // todos lo leen
    assert.equal((await t.pedir('/api/plano')).cuerpo.nombres[22], 'Cabello y peinado');
    como(DUENO);
    assert.equal((await t.pedir('/api/plano', { nombres: { 22: '', 5: '   ' } }, 'PUT')).status, 200);   // vacío = vuelve al del plano
    assert.deepEqual((await t.pedir('/api/plano')).cuerpo.nombres, { 36: 'Ñandú'.repeat(16) });
  } finally { t.db.close(); }
});

test('nombres inválidos: letrero fuera de 1-36, texto largo o que no es texto dan 400 y no guardan nada', async () => {
  const { t } = escenario();
  try {
    assert.equal((await t.pedir('/api/plano', { nombres: { 1: 'Bien' } }, 'PUT')).status, 200);
    for (const nombres of [{ 0: 'x' }, { 37: 'x' }, { '01': 'x' }, { x: 'x' }, { 1.5: 'x' }, { 2: 'a'.repeat(81) }, { 2: 7 }, { 2: null }, { 2: ['x'] }, { 1: 'Otro', 2: 7 }, ['x'], null, 'x'])
      assert.equal((await t.pedir('/api/plano', { nombres }, 'PUT')).status, 400, JSON.stringify(nombres));
    assert.equal((await t.pedir('/api/plano', { nombres: { 2: 'a'.repeat(80) } }, 'PUT')).status, 200);   // 80 sí
    assert.deepEqual((await t.pedir('/api/plano')).cuerpo.nombres, { 1: 'Bien', 2: 'a'.repeat(80) });
  } finally { t.db.close(); }
});

test('guardar solo áreas no borra los nombres, y solo nombres no borra las áreas', async () => {
  const { t, empleado } = escenario();
  try {
    const ana = await empleado('Ana');
    assert.equal((await t.pedir('/api/plano', { nombres: { 5: 'Caja' } }, 'PUT')).status, 200);
    assert.equal((await t.pedir('/api/plano', { areas: { 3: ana } }, 'PUT')).status, 200);
    let g = (await t.pedir('/api/plano')).cuerpo;
    assert.deepEqual([g.areas, g.nombres], [{ 3: ana }, { 5: 'Caja' }]);
    assert.equal((await t.pedir('/api/plano', { nombres: { 7: 'Joyería' } }, 'PUT')).status, 200);
    g = (await t.pedir('/api/plano')).cuerpo;
    assert.deepEqual([g.areas, g.nombres], [{ 3: ana }, { 5: 'Caja', 7: 'Joyería' }]);
    // juntos, y si uno es inválido no se guarda ninguno
    assert.equal((await t.pedir('/api/plano', { areas: { 4: ana }, nombres: { 99: 'x' } }, 'PUT')).status, 400);
    assert.equal((await t.pedir('/api/plano', { areas: { 4: ana }, nombres: { 8: 'Uñas' } }, 'PUT')).status, 200);
    g = (await t.pedir('/api/plano')).cuerpo;
    assert.deepEqual([g.areas, g.nombres], [{ 4: ana }, { 5: 'Caja', 7: 'Joyería', 8: 'Uñas' }]);
  } finally { t.db.close(); }
});
