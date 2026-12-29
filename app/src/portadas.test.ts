import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda } from './prueba-d1.ts';
import { procesarPortadas, publicarPortada, reiniciarPortada, generarConGemini, comprobarConClaude, mejorarFotoOficial,
  esMarcaGoogle, dimensionesImagen, ampliarUrlTarget, INSTRUCCION_COMPROBAR, INSTRUCCION_COMPROBAR_GOOGLE,
  MODELO_IMAGEN, MODELO_IMAGEN_AI_STUDIO, SinImagen, type Dependencias, type Veredicto } from './portadas.ts';
import { hoyTienda } from './reportes.ts';
import worker from './worker.ts';

const PRODUCTO_PRUEBA = '00000000-0000-4000-8000-0000000000aa';
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const OK: Veredicto = { ok: true, problemas: [], foto_mala: false };
const fotos = (t: ReturnType<typeof tienda>) => t.env.FOTOS as any;
const llaves = (t: ReturnType<typeof tienda>) => [...fotos(t).objetos.keys()].filter((k: string) => !k.startsWith('fotos/')).sort();
const fila = (t: ReturnType<typeof tienda>, id = uuid(0)) => t.db.prepare('select * from productos where id=?').get(id) as Record<string, any>;
const revision = (t: ReturnType<typeof tienda>, id = uuid(0)) => JSON.parse(fila(t, id).portada_revision);
const MODELO = MODELO_IMAGEN;
/** La revisión completa, con los milisegundos (que varían) comprobados como números y puestos en 0 para poder comparar todo el objeto. */
function exacta(t: ReturnType<typeof tienda>, id = uuid(0)) {
  const r = revision(t, id);
  for (const campo of ['ms_generar', 'ms_comprobar']) { assert.ok(Number.isInteger(r[campo]) && r[campo] >= 0, `${campo}: ${r[campo]}`); r[campo] = 0; }
  return r;
}
const T1 = { entrada: 1300, salida: 1120 };   // los tokens de una generación en `dependencias`

test('migración 087: portada_estado existe y rechaza un valor fuera del check', () => {
  const t = tienda();
  try {
    assert.equal(t.db.prepare("select count(*) n from pragma_table_info('productos') where name in ('portada_estado','portada_origen','portada_fecha','portada_revision')").get()?.n, 4);
    t.db.prepare("update productos set portada_estado='lista', portada_origen='ia'").run();
    assert.throws(() => t.db.prepare("update productos set portada_estado='inventado'").run(), /CHECK/);
    assert.throws(() => t.db.prepare("update productos set portada_origen='otro'").run(), /CHECK/);
  } finally { t.db.close(); }
});

/** n piezas vendibles; la i cuesta (n - i) × $100, así la 0 es la más cara. */
async function preparar(n = 1, config: Record<string, string> = { portadas_activo: '1' }) {
  const t = tienda();
  for (const [clave, valor] of Object.entries(config)) t.db.prepare('insert into config (clave,valor) values (?,?)').run(clave, valor);
  for (let i = 0; i < n; i++) {
    const id = uuid(i);
    t.db.prepare(`insert into productos (id,codigo,nombre,marca,categoria,precio,estado_fisico,estado_analisis,destino,stock,foto_key,semana_ingreso,creado_en,actualizado_en,propietario)
      values (?,?,'Jeans','Levis','ropa',?,'nuevo','listo','etiqueta',3,?,'S40','','','dolaron')`).run(id, `ED-${i + 1}`, (n - i) * 10000, `fotos/${id}.jpg`);
    await fotos(t).put(`fotos/${id}.jpg`, new Uint8Array([1, 2, 3]));
  }
  (t.env as any).IMAGES = imagenes();
  return t;
}
// Como el binding real: output() es async y ahí falla la cuota (9422).
function imagenes(falla?: () => Error | null) {
  return { input() { const c = { transform() { return c; }, async output() { const e = falla?.(); if (e) throw e; return { response: () => new Response(new Uint8Array([7, 7])) }; } }; return c; } };
}
function dependencias(veredictos: Veredicto[] = [OK], generar?: Dependencias['generar']) {
  const llamadas = { generar: [] as string[][], comprobar: 0 };
  const deps: Dependencias = {
    async generar(env, foto, problemas) {
      llamadas.generar.push(problemas);
      if (generar) return generar(env, foto, problemas);
      return { bytes: new Uint8Array([9, 9, 9]).buffer, tipo: 'image/png', tokens: { entrada: 1300, salida: 1120 } };
    },
    async comprobar() { return veredictos[Math.min(llamadas.comprobar++, veredictos.length - 1)]; },
  };
  return { deps, llamadas };
}
const generada = { bytes: new Uint8Array([9]).buffer, tipo: 'image/png', tokens: { entrada: 1, salida: 1 } };

test('portadas: apagado o en 0 no cambia nada ni llama a generar', async () => {
  for (const config of [{}, { portadas_activo: '0' }]) {
    const t = await preparar(1, config); const { deps, llamadas } = dependencias();
    try {
      await procesarPortadas(t.env, deps);
      assert.equal(llamadas.generar.length, 0);
      assert.equal(fila(t).portada_estado, null);
      assert.deepEqual(llaves(t), []);
    } finally { t.db.close(); }
  }
});

test('portadas: toma las 3 más caras de las pendientes y salta lo que no es vendible', async () => {
  const t = await preparar(5); const { deps, llamadas } = dependencias();
  try {
    t.db.prepare('update productos set stock=0 where id=?').run(uuid(0)); // la más cara ya no se vende
    await procesarPortadas(t.env, deps);
    assert.equal(llamadas.generar.length, 3);
    assert.deepEqual([1, 2, 3, 4, 0].map((i) => fila(t, uuid(i)).portada_estado), ['revisar', 'revisar', 'revisar', null, null]);
  } finally { t.db.close(); }
});

test('portadas: ya existe extras/01.jpg pasa a lista manual, sin generar', async () => {
  const t = await preparar(1); const { deps, llamadas } = dependencias();
  try {
    await fotos(t).put(`extras/${uuid(0)}/01.jpg`, new Uint8Array([5]));
    const antes = fotos(t).objetos.get(`extras/${uuid(0)}/01.jpg`);
    await procesarPortadas(t.env, deps);
    assert.equal(llamadas.generar.length, 0);
    assert.deepEqual([fila(t).portada_estado, fila(t).portada_origen], ['lista', 'manual']);
    assert.equal(fotos(t).objetos.get(`extras/${uuid(0)}/01.jpg`), antes);
  } finally { t.db.close(); }
});

/** Una referencia confirmada de Target para `upc` (sin ceros iniciales, como la guarda imagenes_upc). */
function referencia(t: ReturnType<typeof tienda>, upc: string, confirmada = true) {
  t.db.prepare("insert into manifiesto (upc, descripcion, precio_usd, tcin, actualizado_en) values (?, 'x', 100, 'T1', '')").run(upc);
  t.db.prepare("insert into imagenes_upc (upc, tcin, url, nombre, confirmado_por, confirmado_en) values (?, 'T1', 'https://target.scene7.com/x', 'x', 'sistema', ?)")
    .run(upc, confirmada ? '2026-11-01T00:00:00Z' : '');
}

test('portadas: original con referencia confirmada de su UPC (aunque la pieza lo traiga con ceros) pasa a oficial sin generar; sin referencia se genera', async () => {
  const t = await preparar(4); const { deps, llamadas } = dependencias();
  try {
    // 0: referencia confirmada. 1: UPC con ceros iniciales y referencia guardada sin ceros. 2: sin referencia (p. ej. el botón «original» de /admin).
    // 3: referencia sin confirmar.
    t.db.prepare("update productos set recorte_estado='original', upc=? where id=?").run('840397509904', uuid(0));
    t.db.prepare("update productos set recorte_estado='original', upc=? where id=?").run('00840397509911', uuid(1));
    t.db.prepare("update productos set recorte_estado='original', upc=? where id=?").run('840397509928', uuid(2));
    t.db.prepare("update productos set recorte_estado='original', upc=? where id=?").run('840397509935', uuid(3));
    referencia(t, '840397509904'); referencia(t, '840397509911'); referencia(t, '840397509935', false);
    await procesarPortadas(t.env, deps);
    assert.deepEqual([0, 1, 2, 3].map((i) => fila(t, uuid(i)).portada_estado), ['oficial', 'oficial', 'revisar', 'revisar']);
    assert.equal(llamadas.generar.length, 2);
  } finally { t.db.close(); }
});

test('portadas: reiniciarPortada nunca lanza (D1 sin las columnas de la 087 o R2 caído) y retomar o dar de alta una foto sigue funcionando', async () => {
  const t = tienda(); const registros: string[] = []; const error = console.error;
  console.error = (l: string) => { registros.push(l); };
  try {
    const base = t.env.DB; const r2 = t.env.FOTOS;
    // Código desplegado antes que la migración: ninguna sentencia de portadas puede ejecutarse.
    (t.env as any).DB = { ...base, prepare: (sql: string) => { if (/portada_/.test(sql)) throw new Error('no such column: portada_origen'); return base.prepare(sql); }, batch: base.batch };
    await reiniciarPortada(t.env, PRODUCTO_PRUEBA);
    assert.match(registros[0], /"mensaje":"reiniciarPortada fallido"/);
    const subir = (form: FormData) => worker.fetch!(new Request('https://caja.prueba/api/borradores', { method: 'POST', body: form }) as never, t.env, t.ctx as never);
    const foto = (id: string, extra: Record<string, string> = {}) => {
      const f = new FormData(); f.append('id', id); f.append('estado_fisico', 'nuevo');
      f.append('foto', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], `${id}.jpg`, { type: 'image/jpeg' }));
      for (const [k, v] of Object.entries(extra)) f.append(k, v);
      return f;
    };
    // Los dos sitios del Worker: pieza nueva y «Retomar foto».
    const id = crypto.randomUUID();
    assert.equal((await subir(foto(id, { cantidad: '2' }))).status, 201);
    assert.equal((await subir(foto(id, { solo_foto: '1' }))).status, 200);
    await t.esperar();
    assert.ok(registros.length >= 3);
    // R2 caído al borrar.
    (t.env as any).DB = base;
    (t.env as any).FOTOS = { ...r2, delete: async () => { throw new Error('R2 caído'); }, get: r2.get.bind(r2), put: r2.put.bind(r2), list: r2.list.bind(r2) };
    await reiniciarPortada(t.env, id);
    assert.match(registros.at(-1)!, /R2 caído/);
  } finally { console.error = error; t.db.close(); }
});

test('portadas: con aprobación (config ausente) un veredicto ok queda en revisar y NO llega a extras', async (t0) => {
  const t = await preparar(1); const { deps } = dependencias();
  const logs: string[] = []; const log = console.log;
  console.log = (l: string) => { logs.push(l); };
  t0.after(() => { console.log = log; });
  try {
    const antes = { ...fila(t) };
    await procesarPortadas(t.env, deps);
    const f = fila(t);
    assert.equal(f.portada_estado, 'revisar');
    assert.deepEqual(exacta(t), { ok: true, problemas: [], intentos: 1, tokens: T1, ms_generar: 0, ms_comprobar: 0, modelo: MODELO, tamano: '1K' });
    assert.deepEqual(llaves(t), [`portadas/${uuid(0)}.jpg`]);
    for (const c of ['foto_key', 'precio', 'stock', 'estado_analisis', 'nombre', 'marca']) assert.equal(f[c], antes[c], c);
    const registro = JSON.parse(logs.find((l) => l.includes('portada generada'))!);
    assert.deepEqual({ ...registro, ms: 0 }, { mensaje: 'portada generada', id: uuid(0), modelo: MODELO_IMAGEN, tamano: '1K', intento: 1, tokens_entrada: 1300, tokens_salida: 1120, ms: 0 });
    const comprobada = JSON.parse(logs.find((l) => l.includes('portada comprobada'))!);
    assert.deepEqual({ ...comprobada, ms: 0 }, { mensaje: 'portada comprobada', id: uuid(0), ok: true, foto_mala: false, problemas: [], ms: 0 });
  } finally { t.db.close(); }
});

test('portadas: con portadas_aprobacion en 0 un veredicto ok queda lista, ia, en extras y sin restos en portadas/', async () => {
  const t = await preparar(1, { portadas_activo: '1', portadas_aprobacion: '0' }); const { deps } = dependencias();
  try {
    await procesarPortadas(t.env, deps);
    assert.deepEqual([fila(t).portada_estado, fila(t).portada_origen], ['lista', 'ia']);
    assert.deepEqual(llaves(t), [`extras/${uuid(0)}/01.jpg`]);
    assert.deepEqual([...new Uint8Array(fotos(t).objetos.get(`extras/${uuid(0)}/01.jpg`))], [7, 7]);
    assert.deepEqual(exacta(t), { ok: true, problemas: [], intentos: 1, tokens: T1, ms_generar: 0, ms_comprobar: 0, modelo: MODELO, tamano: '1K' });
  } finally { t.db.close(); }
});

test('portadas: cualquier valor de aprobación distinto de 0 sigue pidiéndola', async () => {
  const t = await preparar(1, { portadas_activo: '1', portadas_aprobacion: 'no' }); const { deps } = dependencias();
  try {
    await procesarPortadas(t.env, deps);
    assert.equal(fila(t).portada_estado, 'revisar');
  } finally { t.db.close(); }
});

test('portadas: un veredicto no ok reintenta con los problemas; el segundo ok sigue su camino y el segundo fallo va a revisar', async () => {
  const malo: Veredicto = { ok: false, problemas: ['cambió el logo'], foto_mala: false };
  let t = await preparar(1); let d = dependencias([malo, OK]);
  try {
    await procesarPortadas(t.env, d.deps);
    assert.deepEqual(d.llamadas.generar, [[], ['cambió el logo']]);
    assert.deepEqual(exacta(t), { ok: true, problemas: [], intentos: 2, tokens: { entrada: 2600, salida: 2240 }, ms_generar: 0, ms_comprobar: 0, modelo: MODELO, tamano: '1K' });
    assert.equal(fila(t).portada_estado, 'revisar');
  } finally { t.db.close(); }
  t = await preparar(1); d = dependencias([malo, { ...malo, problemas: ['texto distinto'] }]);
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(d.llamadas.generar.length, 2);
    assert.deepEqual(exacta(t), { ok: false, problemas: ['texto distinto'], intentos: 2, tokens: { entrada: 2600, salida: 2240 }, ms_generar: 0, ms_comprobar: 0, modelo: MODELO, tamano: '1K' });
    assert.equal(fila(t).portada_estado, 'revisar');
    assert.deepEqual(llaves(t), [`portadas/${uuid(0)}.jpg`]);
  } finally { t.db.close(); }
});

test('portadas: foto_mala pasa a retomar con un solo intento y no deja restos', async () => {
  const t = await preparar(1); const { deps, llamadas } = dependencias([{ ok: false, problemas: ['etiqueta de precio sobre el producto'], foto_mala: true }]);
  try {
    await procesarPortadas(t.env, deps);
    assert.equal(llamadas.generar.length, 1);
    assert.equal(fila(t).portada_estado, 'retomar');
    assert.deepEqual(exacta(t), { ok: false, problemas: ['etiqueta de precio sobre el producto'], intentos: 1, tokens: T1, ms_generar: 0, ms_comprobar: 0, modelo: MODELO, tamano: '1K' });
    assert.deepEqual(llaves(t), []);
  } finally { t.db.close(); }
});

test('portadas: el tope diario corta (2 de 3), cuenta en el día de la tienda y un valor no numérico vale 100', async () => {
  let t = await preparar(3, { portadas_activo: '1', portadas_tope_diario: '2' }); let d = dependencias();
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(d.llamadas.generar.length, 2);
    assert.deepEqual([0, 1, 2].map((i) => fila(t, uuid(i)).portada_estado), ['revisar', 'revisar', null]);
    assert.equal(t.db.prepare('select valor from config where clave=?').get(`portadas_generadas_${hoyTienda()}`)?.valor, '2');
    await procesarPortadas(t.env, d.deps);
    assert.equal(d.llamadas.generar.length, 2);
  } finally { t.db.close(); }
  for (const valor of ['mucho', '', '-1', '2.5']) {
    t = await preparar(3, { portadas_activo: '1', portadas_tope_diario: valor }); d = dependencias();
    try {
      await procesarPortadas(t.env, d.deps);
      assert.equal(d.llamadas.generar.length, 3, valor);
    } finally { t.db.close(); }
  }
});

test('portadas: el tope también corta el reintento y la pieza queda en revisar con su veredicto', async () => {
  const t = await preparar(1, { portadas_activo: '1', portadas_tope_diario: '1' });
  const d = dependencias([{ ok: false, problemas: ['forma distinta'], foto_mala: false }]);
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(d.llamadas.generar.length, 1);
    assert.deepEqual(exacta(t), { ok: false, problemas: ['forma distinta'], intentos: 1, tokens: T1, ms_generar: 0, ms_comprobar: 0, modelo: MODELO, tamano: '1K' });
  } finally { t.db.close(); }
});

test('portadas: si generar falla por el proveedor (429, 5xx, red) la pieza sigue pendiente; un 4xx la marca error', async () => {
  for (const mensaje of ['Gemini 429: cuota', 'Gemini 503: no disponible', 'The operation was aborted due to timeout']) {
    const t = await preparar(2); const d = dependencias([OK], async () => { throw new Error(mensaje); });
    try {
      await procesarPortadas(t.env, d.deps);
      assert.equal(d.llamadas.generar.length, 1, 'se detiene: el proveedor está mal');
      assert.deepEqual([0, 1].map((i) => fila(t, uuid(i)).portada_estado), [null, null]);
      assert.deepEqual(llaves(t), []);
      assert.equal(aviso(t).id, uuid(0), mensaje);   // #898: lo que los agentes pueden leer desde D1
      assert.match(aviso(t).mensaje, new RegExp(mensaje.slice(0, 12)));
    } finally { t.db.close(); }
  }
  const t = await preparar(1); const d = dependencias([OK], async () => { throw new Error('Gemini 400: imagen inválida'); });
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(fila(t).portada_estado, 'error');
    assert.match(revision(t).problemas[0], /400/);
    assert.equal(aviso(t), null, 'un 4xx es culpa de la pieza, no del proveedor');
  } finally { t.db.close(); }
});

const aviso = (t: ReturnType<typeof tienda>) => { const f = t.db.prepare("select valor from config where clave='portadas_ultimo_aviso'").get(); return f ? JSON.parse(f.valor) : null; };
const generadas = (t: ReturnType<typeof tienda>) => t.db.prepare('select valor from config where clave=?').get(`portadas_generadas_${hoyTienda()}`)?.valor;

test('portadas: un 401/403 del generador detiene la corrida sin marcar la pieza ni gastar el tope, y deja el aviso en config (#898)', async () => {
  const HTTP = (status: number) => Object.assign(new Error(`${status} {"error":"x"}`), { status });   // como los errores del SDK de Anthropic
  for (const error of [new Error('Gemini 403: This API method requires billing to be enabled'), new Error('Gemini 401: API key not valid'), HTTP(401), HTTP(403)]) {
    const t = await preparar(3, { portadas_activo: '1' });
    t.db.prepare('insert into config (clave,valor) values (?,?)').run(`portadas_generadas_${hoyTienda()}`, '5');
    const d = dependencias([OK], async () => { throw error; });
    try {
      await procesarPortadas(t.env, d.deps);
      assert.equal(d.llamadas.generar.length, 1, 'las demás piezas no se intentan');
      assert.deepEqual([0, 1, 2].map((i) => fila(t, uuid(i)).portada_estado), [null, null, null]);
      assert.equal(generadas(t), '5', 'el lugar gastado se devolvió');
      assert.deepEqual(llaves(t), []);
      const a = aviso(t);
      assert.deepEqual(Object.keys(a).sort(), ['en', 'id', 'mensaje', 'status']);
      assert.ok(!Number.isNaN(Date.parse(a.en)));
      assert.equal(a.id, uuid(0));
      assert.equal(a.status, Number(/\d{3}/.exec(error.message)![0]));
      assert.equal(a.mensaje, error.message.slice(0, 300));
    } finally { t.db.close(); }
  }
});

test('portadas: el aviso no guarda la llave ni la URL de la petición y recorta el mensaje a 300 caracteres (#898)', async () => {
  const t = await preparar(1); const d = dependencias([OK], async () => { throw new Error(`Gemini 403: ${'x'.repeat(400)} https://aiplatform.googleapis.com/v1/x:generateContent?key=SECRETA`); });
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(aviso(t).mensaje.length, 300);
    const e = dependencias([OK], async () => { throw new Error('fetch failed https://aiplatform.googleapis.com/v1/x:generateContent?key=SECRETA&alt=json'); });
    await procesarPortadas(t.env, e.deps);
    assert.doesNotMatch(t.db.prepare("select valor from config where clave='portadas_ultimo_aviso'").get()!.valor, /SECRETA/);
  } finally { t.db.close(); }
});

test('portadas: un 403 del comprobador con la imagen ya pagada deja la pieza pendiente con la cruda, y la siguiente corrida no vuelve a generar (#898)', async () => {
  const t = await preparar(1); const d = dependencias(); let cerrado = true;
  const comprobar = d.deps.comprobar;
  d.deps.comprobar = async (...args) => { if (cerrado) throw Object.assign(new Error('403 forbidden'), { status: 403 }); return comprobar(...args); };
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(fila(t).portada_estado, null);
    assert.deepEqual(llaves(t), [`portadas/${uuid(0)}.cruda`]);
    assert.equal(generadas(t), '1', 'la imagen ya se pagó: el lugar no se devuelve');
    assert.deepEqual([aviso(t).id, aviso(t).status], [uuid(0), 403]);
    cerrado = false;
    await procesarPortadas(t.env, d.deps);
    assert.equal(d.llamadas.generar.length, 1);
    assert.equal(fila(t).portada_estado, 'revisar');
    assert.equal(generadas(t), '1');
  } finally { t.db.close(); }
});

test('portadas: la cuota de IMAGES (9422) también deja el aviso, con status null (#898)', async () => {
  const t = await preparar(1); const { deps } = dependencias();
  try {
    (t.env as any).IMAGES = imagenes(() => new Error('9422 quota exceeded'));
    await procesarPortadas(t.env, deps);
    assert.deepEqual({ ...aviso(t), en: 0 }, { en: 0, id: uuid(0), status: null, mensaje: '9422 quota exceeded' });
  } finally { t.db.close(); }
});

test('portadas: si no se puede escribir el aviso, la corrida hace lo mismo de siempre y no lanza (#898)', async () => {
  const t = await preparar(2); const d = dependencias([OK], async () => { throw new Error('Gemini 403: billing'); });
  const registros: string[] = []; const error = console.error;
  console.error = (l: string) => { registros.push(l); };
  try {
    const base = t.env.DB;
    (t.env as any).DB = { ...base, prepare: (sql: string) => { if (/portadas_ultimo_aviso/.test(sql)) throw new Error('D1 caída'); return base.prepare(sql); }, batch: base.batch };
    await procesarPortadas(t.env, d.deps);
    assert.equal(d.llamadas.generar.length, 1);
    assert.deepEqual([0, 1].map((i) => fila(t, uuid(i)).portada_estado), [null, null]);
    assert.equal(generadas(t), '0');
    assert.ok(registros.some((l) => l.includes('D1 caída')));
  } finally { console.error = error; t.db.close(); }
});

test('portadas: si IMAGES falla con 9422 después de generar, lo pagado queda en cruda y la siguiente corrida no genera otra vez', async () => {
  const t = await preparar(1); const { deps, llamadas } = dependencias();
  try {
    let cuota = true;
    (t.env as any).IMAGES = imagenes(() => (cuota ? new Error('9422 quota exceeded') : null));
    await procesarPortadas(t.env, deps);
    assert.equal(fila(t).portada_estado, null);
    assert.deepEqual(llaves(t), [`portadas/${uuid(0)}.cruda`]);
    assert.equal(fotos(t).objetos.get(`portadas/${uuid(0)}.cruda`).byteLength, 3);
    cuota = false;
    await procesarPortadas(t.env, deps);
    assert.equal(llamadas.generar.length, 1);
    assert.equal(fila(t).portada_estado, 'revisar');
    assert.deepEqual(llaves(t), [`portadas/${uuid(0)}.jpg`]);
    assert.equal(t.db.prepare('select valor from config where clave=?').get(`portadas_generadas_${hoyTienda()}`)?.valor, '1');
    // Retomó la imagen ya pagada: esta corrida no generó, así que no se anota costo ni tiempo de generar (#895).
    assert.deepEqual(exacta(t), { ok: true, problemas: [], intentos: 1, tokens: { entrada: 0, salida: 0 }, ms_generar: 0, ms_comprobar: 0, modelo: MODELO, tamano: '1K' });
  } finally { t.db.close(); }
});

test('portadas: una cruda de una foto anterior no se reanuda', async () => {
  const t = await preparar(1); const { deps, llamadas } = dependencias();
  try {
    await fotos(t).put(`portadas/${uuid(0)}.cruda`, new Uint8Array([4]), { customMetadata: { foto_etag: 'otra-foto' } });
    await procesarPortadas(t.env, deps);
    assert.equal(llamadas.generar.length, 1);
  } finally { t.db.close(); }
});

test('portadas: el modelo sin imagen deja la pieza en error con el motivo', async () => {
  const t = await preparar(1); const d = dependencias([OK], async () => { throw new SinImagen('El modelo respondió sin imagen: no puedo editar esto.'); });
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(fila(t).portada_estado, 'error');
    assert.match(revision(t).problemas[0], /sin imagen/);
    assert.deepEqual({ ...revision(t), problemas: [] }, { ok: false, problemas: [], intentos: 0, tokens: { entrada: 0, salida: 0 }, ms_generar: 0, ms_comprobar: 0, modelo: MODELO, tamano: '1K' });
    assert.deepEqual(llaves(t), []);
  } finally { t.db.close(); }
});

test('portadas: si comprobar falla con un 4xx después de generar, el error conserva lo gastado', async () => {
  const t = await preparar(1);
  const d = dependencias(); d.deps.comprobar = async () => { throw new Error('Gemini 400: imagen inválida'); };
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(fila(t).portada_estado, 'error');
    assert.deepEqual({ ...exacta(t), problemas: [] }, { ok: false, problemas: [], intentos: 0, tokens: T1, ms_generar: 0, ms_comprobar: 0, modelo: MODELO, tamano: '1K' });
  } finally { t.db.close(); }
});

test('portadas: si la foto cambia mientras se genera, el resultado se descarta', async () => {
  const t = await preparar(1);
  const d = dependencias([OK], async (env) => {
    await (env.FOTOS as any).put(`fotos/${uuid(0)}.jpg`, new Uint8Array([8, 8]));
    return generada;
  });
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(fila(t).portada_estado, null);
    assert.deepEqual(llaves(t), []);
  } finally { t.db.close(); }
});

test('portadas: una pieza descartada mientras se genera no recibe portada ni llega a extras', async () => {
  for (const aprobacion of ['1', '0']) {
    const t = await preparar(1, { portadas_activo: '1', portadas_aprobacion: aprobacion });
    const d = dependencias([OK], async () => {
      t.db.prepare("update productos set estado_analisis='descartado' where id=?").run(uuid(0));
      return generada;
    });
    try {
      await procesarPortadas(t.env, d.deps);
      assert.equal(fila(t).portada_estado, null, aprobacion);
      assert.deepEqual(llaves(t), [], aprobacion);
    } finally { t.db.close(); }
  }
});

test('portadas: publicarPortada pasa la portada en espera a extras una sola vez y no pisa una publicada', async () => {
  const t = await preparar(1); const { deps } = dependencias();
  try {
    await procesarPortadas(t.env, deps);
    assert.equal(await publicarPortada(t.env, uuid(0)), true);
    assert.deepEqual([fila(t).portada_estado, fila(t).portada_origen], ['lista', 'ia']);
    assert.deepEqual(llaves(t), [`extras/${uuid(0)}/01.jpg`]);
    assert.equal(await publicarPortada(t.env, uuid(0)), false);
    // Ya hay una publicada (otra corrida o una persona): no se pisa y el estado no cambia.
    t.db.prepare("update productos set portada_estado='revisar', portada_origen=null where id=?").run(uuid(0));
    await fotos(t).put(`portadas/${uuid(0)}.jpg`, new Uint8Array([1]));
    const publicada = fotos(t).objetos.get(`extras/${uuid(0)}/01.jpg`);
    assert.equal(await publicarPortada(t.env, uuid(0)), false);
    assert.equal(fotos(t).objetos.get(`extras/${uuid(0)}/01.jpg`), publicada);
    assert.equal(fila(t).portada_estado, 'revisar');
    // Una pieza fuera de revisión tampoco publica ni deja huella en extras.
    t.db.prepare("update productos set portada_estado='retomar' where id=?").run(uuid(0));
    await fotos(t).delete(`extras/${uuid(0)}/01.jpg`);
    assert.equal(await publicarPortada(t.env, uuid(0)), false);
    assert.ok(!fotos(t).objetos.has(`extras/${uuid(0)}/01.jpg`));
  } finally { t.db.close(); }
});

test('portadas: reiniciarPortada borra lo de origen ia y deja null; lo manual se conserva y pasa a revisar', async () => {
  const t = await preparar(2);
  try {
    for (const [i, origen] of [[0, 'ia'], [1, 'manual']] as const) {
      await fotos(t).put(`extras/${uuid(i)}/01.jpg`, new Uint8Array([1]));
      await fotos(t).put(`portadas/${uuid(i)}.jpg`, new Uint8Array([1]));
      await fotos(t).put(`portadas/${uuid(i)}.cruda`, new Uint8Array([1]));
      t.db.prepare("update productos set portada_estado='lista', portada_origen=? where id=?").run(origen, uuid(i));
    }
    await reiniciarPortada(t.env, uuid(0));
    await reiniciarPortada(t.env, uuid(1));
    const f0 = fila(t, uuid(0));
    assert.deepEqual([f0.portada_estado, f0.portada_origen, f0.portada_revision], [null, null, null]);
    assert.deepEqual(llaves(t), [`extras/${uuid(1)}/01.jpg`]);
    assert.deepEqual([fila(t, uuid(1)).portada_estado, fila(t, uuid(1)).portada_origen], ['revisar', 'manual']);
    // Una pieza sin origen (portada en espera, error, retomar) vuelve a la cola sin tocar extras.
    await fotos(t).put(`extras/${uuid(0)}/01.jpg`, new Uint8Array([2]));
    t.db.prepare("update productos set portada_estado='error' where id=?").run(uuid(0));
    await reiniciarPortada(t.env, uuid(0));
    assert.equal(fila(t, uuid(0)).portada_estado, null);
    assert.ok(fotos(t).objetos.has(`extras/${uuid(0)}/01.jpg`));
  } finally { t.db.close(); }
});

test('generarConGemini: pide la imagen cuadrada al modelo de Vertex con la foto y los problemas, y devuelve bytes, tipo y tokens', async (t0) => {
  const t = tienda(); const original = globalThis.fetch;
  t0.after(() => { globalThis.fetch = original; });
  (t.env as any).VERTEX_API_KEY = 'llave-vertex';
  let url = ''; let cuerpo: any;
  globalThis.fetch = (async (destino: string, init: RequestInit) => {
    url = destino; cuerpo = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'listo' }, { inlineData: { mimeType: 'image/png', data: btoa('PNGDATA') } }] } }],
      usageMetadata: { promptTokenCount: 1400, candidatesTokenCount: 1120 } }));
  }) as typeof fetch;
  try {
    const r = await generarConGemini(t.env, new Uint8Array([1, 2, 3]).buffer, ['cambió el logo']);
    assert.ok(url.includes(`/models/${MODELO_IMAGEN}:generateContent?key=llave-vertex`));
    assert.equal(cuerpo.contents[0].role, 'user');
    assert.deepEqual(cuerpo.contents[0].parts[0], { inlineData: { mimeType: 'image/jpeg', data: btoa('\x01\x02\x03') } });
    assert.match(cuerpo.contents[0].parts[1].text, /cambió el logo/);
    assert.deepEqual(cuerpo.generationConfig.responseModalities, ['TEXT', 'IMAGE']);
    assert.equal(cuerpo.generationConfig.imageConfig.aspectRatio, '1:1');
    assert.equal(r.tipo, 'image/png');
    assert.equal(new TextDecoder().decode(r.bytes), 'PNGDATA');
    assert.deepEqual(r.tokens, { entrada: 1400, salida: 1120 });
    // Sin imagen en la respuesta: SinImagen con lo que dijo el modelo.
    globalThis.fetch = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'No puedo.' }] } }] }))) as typeof fetch;
    await assert.rejects(generarConGemini(t.env, new ArrayBuffer(1), []), (e: unknown) => e instanceof SinImagen && /No puedo/.test((e as Error).message));
  } finally { t.db.close(); }
});

/** Pone las llaves de Gemini de la prueba (undefined = ausente) y simula fetch: devuelve las URLs a las que se llamó. */
function conLlaves(t0: { after: (f: () => void) => void }, t: ReturnType<typeof tienda>, llaves: Record<string, string | undefined>, respuesta: () => Response) {
  const original = globalThis.fetch; const urls: string[] = [];
  t0.after(() => { globalThis.fetch = original; });
  Object.assign(t.env, { VERTEX_API_KEY: undefined, GEMINI_API_KEY: undefined, GEMINI2_API_KEY: undefined }, llaves);
  globalThis.fetch = (async (destino: string) => { urls.push(destino); return respuesta(); }) as typeof fetch;
  return urls;
}
const IMAGEN_OK = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: btoa('PNG') } }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 6 } }));

test('generarConGemini: con GEMINI_API_KEY (o GEMINI2_API_KEY) va a AI Studio con su modelo aunque haya VERTEX_API_KEY; sin ella, a Vertex; sin ninguna lanza (#900)', async (t0) => {
  const t = tienda();
  try {
    const urls = conLlaves(t0, t, { VERTEX_API_KEY: 'llave-vertex', GEMINI_API_KEY: 'llave-studio' }, IMAGEN_OK);
    await generarConGemini(t.env, new ArrayBuffer(1), []);
    Object.assign(t.env, { GEMINI_API_KEY: undefined, GEMINI2_API_KEY: 'llave-2' });
    await generarConGemini(t.env, new ArrayBuffer(1), []);
    Object.assign(t.env, { GEMINI2_API_KEY: undefined });
    await generarConGemini(t.env, new ArrayBuffer(1), []);
    assert.deepEqual(urls, [
      `https://generativelanguage.googleapis.com/v1beta/models/${MODELO_IMAGEN_AI_STUDIO}:generateContent?key=llave-studio`,
      `https://generativelanguage.googleapis.com/v1beta/models/${MODELO_IMAGEN_AI_STUDIO}:generateContent?key=llave-2`,
      `https://aiplatform.googleapis.com/v1/publishers/google/models/${MODELO_IMAGEN}:generateContent?key=llave-vertex`,
    ]);
    Object.assign(t.env, { VERTEX_API_KEY: undefined });
    await assert.rejects(generarConGemini(t.env, new ArrayBuffer(1), []), /GEMINI_API_KEY.*VERTEX_API_KEY/);
    assert.equal(urls.length, 3, 'sin llave no se llama a nadie');
  } finally { t.db.close(); }
});

test('portadas: la revisión y el log guardan el modelo del transporte usado (#900)', async (t0) => {
  for (const [llaves, esperado, host] of [
    [{ GEMINI_API_KEY: 'llave-studio', VERTEX_API_KEY: 'llave-vertex' }, MODELO_IMAGEN_AI_STUDIO, 'generativelanguage.googleapis.com'],
    [{ VERTEX_API_KEY: 'llave-vertex' }, MODELO_IMAGEN, 'aiplatform.googleapis.com'],
  ] as const) {
    const t = await preparar(1);
    const urls = conLlaves(t0, t, llaves, IMAGEN_OK);
    const registros: any[] = []; const log = console.log;
    console.log = (m: string) => { try { registros.push(JSON.parse(m)); } catch { /* otro log */ } };
    try {
      await procesarPortadas(t.env, { generar: generarConGemini, comprobar: async () => OK });
      assert.equal(new URL(urls[0]).host, host);
      assert.equal(revision(t).modelo, esperado);
      assert.equal(registros.find((r) => r.mensaje === 'portada generada').modelo, esperado);
    } finally { console.log = log; t.db.close(); }
  }
});

test('portadas: un 403 de AI Studio detiene la corrida sin marcar ni gastar tope, y ni el aviso ni el log llevan la URL ni la llave (#900)', async (t0) => {
  const t = await preparar(3);
  const urls = conLlaves(t0, t, { GEMINI_API_KEY: 'LLAVE-SECRETA' }, () => new Response('{"error":{"code":403,"message":"billing"}}', { status: 403 }));
  t.db.prepare('insert into config (clave,valor) values (?,?)').run(`portadas_generadas_${hoyTienda()}`, '5');
  const errores: string[] = []; const consola = console.error;
  console.error = (m: string) => { errores.push(String(m)); };
  try {
    await procesarPortadas(t.env, { generar: generarConGemini, comprobar: async () => OK });
    assert.equal(urls.length, 1, 'las demás piezas no se intentan');
    assert.match(urls[0], /^https:\/\/generativelanguage\.googleapis\.com\//);
    assert.deepEqual([0, 1, 2].map((i) => fila(t, uuid(i)).portada_estado), [null, null, null]);
    assert.equal(generadas(t), '5');
    assert.equal(aviso(t).status, 403);
    assert.match(aviso(t).mensaje, /^Gemini 403: /);
    for (const texto of [JSON.stringify(aviso(t)), ...errores]) assert.doesNotMatch(texto, /LLAVE-SECRETA|googleapis|key=/);
    assert.equal(errores.length, 1);
  } finally { console.error = consola; t.db.close(); }
});

test('comprobarConClaude: manda las dos imágenes completas y normaliza el veredicto', async () => {
  const t = tienda();
  try {
    let enviadas: string[] = [];
    const v = await comprobarConClaude(t.env, new Uint8Array([1]).buffer, new Uint8Array([2]).buffer, async (foto) => {
      enviadas = foto as string[];
      return { ok: true, problemas: ['x', 3], foto_mala: undefined };
    });
    assert.deepEqual(enviadas, [btoa('\x01'), btoa('\x02')]);
    assert.deepEqual(v, { ok: true, problemas: ['x', '3'], foto_mala: false });
    // Solo un true de verdad cuenta como ok.
    assert.equal((await comprobarConClaude(t.env, new ArrayBuffer(1), new ArrayBuffer(1), async () => ({ ok: 'si', problemas: [] }))).ok, false);
    // foto_mala gana sobre ok: una portada «fiel» a una foto mala no se publica.
    assert.deepEqual(await comprobarConClaude(t.env, new ArrayBuffer(1), new ArrayBuffer(1), async () => ({ ok: true, problemas: [], foto_mala: true })),
      { ok: false, problemas: [], foto_mala: true });
  } finally { t.db.close(); }
});

// --- #906: modelo y tamaño por config, y gemini-nano-banana-2.1 por la API Interactions ---
const NANO = 'gemini-nano-banana-2.1';
const INTERACCION_OK = () => new Response(JSON.stringify({ status: 'completed', steps: [
  { type: 'thought', summary: [{ type: 'image', data: btoa('PRUEBA'), mime_type: 'image/png' }] },
  { type: 'model_output', content: [{ type: 'text', text: 'listo' }, { type: 'image', data: btoa('FINAL'), mime_type: 'image/jpeg' }] },
], usage: { total_input_tokens: 450, total_output_tokens: 1520, total_thought_tokens: 300 } }));
/** Como conLlaves, pero guarda también los encabezados de la llave y de la revisión y el cuerpo de cada petición. */
function espiar(t0: { after: (f: () => void) => void }, t: ReturnType<typeof tienda>, llaves: Record<string, string | undefined>, respuesta: () => Response) {
  const original = globalThis.fetch; const llamadas: { url: string; llave: string | null; revision: string | null; cuerpo: any }[] = [];
  t0.after(() => { globalThis.fetch = original; });
  Object.assign(t.env, { VERTEX_API_KEY: undefined, GEMINI_API_KEY: undefined, GEMINI2_API_KEY: undefined }, llaves);
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers);
    llamadas.push({ url, llave: h.get('x-goog-api-key'), revision: h.get('api-revision'), cuerpo: JSON.parse(String(init.body)) });
    return respuesta();
  }) as typeof fetch;
  return llamadas;
}
const STUDIO = (modelo: string) => `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=llave-studio`;
const INTERACTIONS = 'https://generativelanguage.googleapis.com/v1beta/interactions';

test('portadas (#906): sin filas de config la petición es la de hoy (generateContent, 1K) salvo el texto, y la instrucción es una edición estricta', async (t0) => {
  const t = await preparar(1);
  const llamadas = espiar(t0, t, { GEMINI_API_KEY: 'llave-studio' }, IMAGEN_OK);
  try {
    await procesarPortadas(t.env, { generar: generarConGemini, comprobar: async () => OK });
    assert.equal(llamadas.length, 1);
    assert.equal(llamadas[0].url, STUDIO(MODELO_IMAGEN_AI_STUDIO));
    const { contents, generationConfig, ...resto } = llamadas[0].cuerpo;
    assert.deepEqual(resto, {});
    assert.deepEqual(generationConfig, { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '1:1', imageSize: '1K' } });
    assert.equal(contents[0].role, 'user');
    assert.equal(contents[0].parts[0].inlineData.mimeType, 'image/jpeg');
    const texto: string = contents[0].parts[1].text;
    for (const frase of [/edit of the attached product photo, not a new image/, /same arrangement of its parts/, /lettering, logos, barcode, numbers/,
      /Change only the background and the lighting/, /Never add, complete, translate or guess any text/, /Remove nothing that belongs to the product/]) assert.match(texto, frase);
    assert.equal(llamadas[0].llave, null, 'generateContent lleva la llave en la URL, como siempre');
    assert.equal(revision(t).modelo, MODELO_IMAGEN_AI_STUDIO);
    assert.equal(revision(t).tamano, '1K');
    assert.equal(aviso(t), null, 'sin filas no hay aviso');
  } finally { t.db.close(); }
});

test('portadas (#906): cada modelo permitido con cada tamaño arma su petición, va a su URL y queda en portada_revision y en el log', async (t0) => {
  for (const modelo of [MODELO_IMAGEN_AI_STUDIO, NANO]) for (const tamano of ['1K', '2K']) {
    const t = await preparar(1, { portadas_activo: '1', portadas_modelo: modelo, portadas_tamano: tamano });
    const llamadas = espiar(t0, t, { GEMINI_API_KEY: 'llave-studio', VERTEX_API_KEY: 'llave-vertex' }, modelo === NANO ? INTERACCION_OK : IMAGEN_OK);
    const registros: any[] = []; const log = console.log;
    console.log = (m: string) => { try { registros.push(JSON.parse(m)); } catch { /* otro log */ } };
    try {
      await procesarPortadas(t.env, { generar: generarConGemini, comprobar: async () => OK });
      const { url, cuerpo, llave, revision: rev } = llamadas[0];
      if (modelo === NANO) {
        assert.equal(url, INTERACTIONS);
        assert.equal(llave, 'llave-studio'); assert.equal(rev, '2026-05-20');
        assert.equal(cuerpo.model, NANO);
        assert.equal(cuerpo.input[0].type, 'text'); assert.match(cuerpo.input[0].text, /edit of the attached product photo/);
        assert.deepEqual(cuerpo.input[1], { type: 'image', mime_type: 'image/jpeg', data: btoa('\x01\x02\x03') });
        assert.deepEqual(cuerpo.response_format, { type: 'image', mime_type: 'image/jpeg', aspect_ratio: '1:1', image_size: tamano });
        assert.deepEqual(Object.keys(cuerpo).sort(), ['input', 'model', 'response_format']);
      } else {
        assert.equal(url, STUDIO(modelo));
        assert.deepEqual(cuerpo.generationConfig.imageConfig, { aspectRatio: '1:1', imageSize: tamano });
      }
      assert.equal(revision(t).modelo, modelo); assert.equal(revision(t).tamano, tamano);
      const generada = registros.find((r) => r.mensaje === 'portada generada');
      assert.equal(generada.modelo, modelo); assert.equal(generada.tamano, tamano);
      assert.equal(aviso(t), null);
    } finally { console.log = log; t.db.close(); }
  }
});

test('portadas (#906): un modelo o tamaño desconocido cae a lo de hoy, deja el aviso en portadas_ultimo_aviso y la corrida sigue', async (t0) => {
  for (const [config, modelo, tamano, texto] of [
    [{ portadas_modelo: 'gemini-inventado' }, MODELO_IMAGEN_AI_STUDIO, '1K', /portadas_modelo «gemini-inventado»/],
    [{ portadas_modelo: 'constructor' }, MODELO_IMAGEN_AI_STUDIO, '1K', /portadas_modelo «constructor»/],
    [{ portadas_modelo: NANO, portadas_tamano: '2k' }, NANO, '1K', /portadas_tamano «2k».*se usa 1K/],
    [{ portadas_tamano: '4K' }, MODELO_IMAGEN_AI_STUDIO, '1K', /portadas_tamano «4K»/],
    [{ portadas_modelo: '' }, MODELO_IMAGEN_AI_STUDIO, '1K', /portadas_modelo «»/],
  ] as const) {
    const t = await preparar(1, { portadas_activo: '1', ...config });
    espiar(t0, t, { GEMINI_API_KEY: 'llave-studio' }, modelo === NANO ? INTERACCION_OK : IMAGEN_OK);
    try {
      await procesarPortadas(t.env, { generar: generarConGemini, comprobar: async () => OK });
      assert.equal(fila(t).portada_estado, 'revisar', 'la pieza se generó igual');
      assert.equal(revision(t).modelo, modelo); assert.equal(revision(t).tamano, tamano);
      const a = aviso(t);
      assert.match(a.mensaje, texto); assert.equal(a.status, null); assert.equal(a.id, null);
    } finally { t.db.close(); }
  }
});

test('portadas (#906): con Vertex (sin llave de AI Studio) las filas de config no cuentan: mismo modelo, 1K y sin aviso', async (t0) => {
  const t = await preparar(1, { portadas_activo: '1', portadas_modelo: NANO, portadas_tamano: '2K' });
  const llamadas = espiar(t0, t, { VERTEX_API_KEY: 'llave-vertex' }, IMAGEN_OK);
  try {
    await procesarPortadas(t.env, { generar: generarConGemini, comprobar: async () => OK });
    assert.equal(llamadas[0].url, `https://aiplatform.googleapis.com/v1/publishers/google/models/${MODELO_IMAGEN}:generateContent?key=llave-vertex`);
    assert.equal(llamadas[0].cuerpo.generationConfig.imageConfig.imageSize, '1K');
    assert.equal(revision(t).modelo, MODELO_IMAGEN); assert.equal(revision(t).tamano, '1K');
    assert.equal(aviso(t), null);
  } finally { t.db.close(); }
});

test('generarConGemini (#906): la respuesta de Interactions da la última imagen de model_output (no las de pensamiento), su tipo y los tokens', async (t0) => {
  const t = tienda();
  const llamadas = espiar(t0, t, { GEMINI2_API_KEY: 'llave-2' }, INTERACCION_OK);
  try {
    const r = await generarConGemini(t.env, new ArrayBuffer(1), ['falta la palabra Combo'], { modelo: NANO, tamano: '2K' });
    assert.equal(new TextDecoder().decode(r.bytes), 'FINAL');
    assert.equal(r.tipo, 'image/jpeg');
    assert.deepEqual(r.tokens, { entrada: 450, salida: 1520 });
    assert.match(llamadas[0].cuerpo.input[0].text, /A previous attempt had these problems, avoid them: falta la palabra Combo\./);
    assert.equal(llamadas[0].llave, 'llave-2');
    assert.doesNotMatch(llamadas[0].url, /key=|llave/);
    // Sin imagen (solo texto, solo imagen de pensamiento, estado fallido o vacía): SinImagen con el motivo.
    for (const [cuerpo, motivo] of [
      [{ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'No puedo editar esto.' }] }] }, /No puedo editar esto/],
      [{ status: 'completed', steps: [{ type: 'thought', summary: [{ type: 'image', data: btoa('X') }] }] }, /respuesta vacía/],
      [{ status: 'failed', steps: [] }, /estado failed/],
      [{}, /respuesta vacía/],
    ] as const) {
      globalThis.fetch = (async () => new Response(JSON.stringify(cuerpo))) as typeof fetch;
      await assert.rejects(generarConGemini(t.env, new ArrayBuffer(1), [], { modelo: NANO, tamano: '1K' }),
        (e: unknown) => e instanceof SinImagen && motivo.test((e as Error).message));
    }
    // Sin `usage` los tokens son 0 y sin tipo de imagen se asume PNG.
    globalThis.fetch = (async () => new Response(JSON.stringify({ steps: [{ type: 'model_output', content: [{ type: 'image', data: btoa('Z') }] }] }))) as typeof fetch;
    const sinUso = await generarConGemini(t.env, new ArrayBuffer(1), [], { modelo: NANO, tamano: '1K' });
    assert.deepEqual(sinUso.tokens, { entrada: 0, salida: 0 }); assert.equal(sinUso.tipo, 'image/png');
  } finally { t.db.close(); }
});

test('portadas (#906): un error de Interactions sigue la clasificación (403 detiene sin marcar, 400 marca error) sin llave en el aviso; sin llave lanza', async (t0) => {
  const t = await preparar(2, { portadas_activo: '1', portadas_modelo: NANO });
  const llamadas = espiar(t0, t, { GEMINI_API_KEY: 'LLAVE-SECRETA' }, () => new Response('{"error":{"code":403,"message":"billing"}}', { status: 403 }));
  t.db.prepare('insert into config (clave,valor) values (?,?)').run(`portadas_generadas_${hoyTienda()}`, '5');
  const consola = console.error; console.error = () => {};
  try {
    await procesarPortadas(t.env, { generar: generarConGemini, comprobar: async () => OK });
    assert.equal(llamadas.length, 1);
    assert.deepEqual([0, 1].map((i) => fila(t, uuid(i)).portada_estado), [null, null]);
    assert.equal(generadas(t), '5');
    assert.equal(aviso(t).status, 403); assert.match(aviso(t).mensaje, /^Gemini 403: /);
    assert.doesNotMatch(JSON.stringify(aviso(t)), /LLAVE-SECRETA|googleapis|key=/);
    // 400: la pieza queda en error con el motivo y el modelo usado.
    globalThis.fetch = (async () => new Response('{"error":{"message":"image_size inválido"}}', { status: 400 })) as typeof fetch;
    await procesarPortadas(t.env, { generar: generarConGemini, comprobar: async () => OK });
    assert.equal(fila(t, uuid(0)).portada_estado, 'error');
    assert.match(revision(t).problemas[0], /^Gemini 400: .*image_size/);
    assert.equal(revision(t).modelo, NANO); assert.equal(revision(t).tamano, '1K');
    Object.assign(t.env, { GEMINI_API_KEY: undefined, GEMINI2_API_KEY: undefined });
    await assert.rejects(generarConGemini(t.env, new ArrayBuffer(1), [], { modelo: NANO, tamano: '1K' }), /GEMINI_API_KEY/);
  } finally { console.error = consola; t.db.close(); }
});

// --- #1064: portadas híbridas (Ruta 3), revisor calibrado, prioridad ML y mejora de oficiales chicas ---

/** Construye un PNG mínimo válido de ancho × alto (solo cabecera IHDR). */
function pngFalso(ancho: number, alto: number): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
  const v = new DataView(b.buffer);
  v.setUint32(16, ancho); v.setUint32(20, alto);
  return b;
}

test('portadas (#1064): esMarcaGoogle, dimensionesImagen, ampliarUrlTarget e instrucción calibrada', () => {
  for (const m of ['', 'Threshold', 'Brightroom', 'Room Essentials', 'Heyday', 'Mainstays', 'Genérica']) {
    assert.equal(esMarcaGoogle(m), true, m);
  }
  for (const m of ['Disney', 'Apple', 'Levis', 'Funko', 'Hasbro', 'Nike']) {
    assert.equal(esMarcaGoogle(m), false, m);
  }
  assert.deepEqual(dimensionesImagen(pngFalso(1200, 900)), { ancho: 1200, alto: 900 });
  assert.deepEqual(dimensionesImagen(pngFalso(400, 400)), { ancho: 400, alto: 400 });
  assert.equal(dimensionesImagen(new Uint8Array([1, 2, 3])), null);
  assert.equal(
    ampliarUrlTarget('https://target.scene7.com/is/image/Target/GUEST_123?wid=400&hei=400'),
    'https://target.scene7.com/is/image/Target/GUEST_123?wid=1200&hei=1200&qlt=90',
  );
  assert.equal(ampliarUrlTarget('https://otra.tienda.com/img.jpg'), null);
  assert.match(INSTRUCCION_COMPROBAR, /NO marques como problema.*fondo blanco puro.*sombra suave/i);
  assert.match(INSTRUCCION_COMPROBAR_GOOGLE, /exactamente el mismo producto/i);
});

test('portadas (#1064): marca propia usa Google Search + Claude sin gastar cupo de IA; marca con licencia va directo a IA', async () => {
  const t = await preparar(2, { portadas_activo: '1', portadas_aprobacion: '0' });
  t.db.prepare("update productos set categoria='hogar', marca='Threshold', nombre='Vela aromática' where id=?").run(uuid(0));
  t.db.prepare("update productos set categoria='juguetes', marca='Disney', nombre='Muñeco Stitch' where id=?").run(uuid(1));
  const googleLlamadas: string[] = [];
  const instrucciones: (string | undefined)[] = [];
  const d = dependencias([OK, OK]);
  const comprobarBase = d.deps.comprobar;
  d.deps.comprobar = async (env, orig, port, inst) => { instrucciones.push(inst); return comprobarBase(env, orig, port, inst); };
  d.deps.buscarGoogle = async (_env, pieza) => {
    googleLlamadas.push(pieza.id);
    return [{ bytes: pngFalso(800, 800).buffer as ArrayBuffer, pagina: 'https://target.com/p/vela', imagen: 'https://target.scene7.com/vela.jpg' }];
  };
  try {
    await procesarPortadas(t.env, d.deps);
    assert.deepEqual(googleLlamadas, [uuid(0)], 'solo la marca propia buscó en Google');
    assert.equal(d.llamadas.generar.length, 1, 'Threshold no gastó generación IA; Disney sí');
    assert.equal(generadas(t), '1', 'el tope diario solo contó la generación IA de Disney');
    assert.deepEqual([fila(t, uuid(0)).portada_estado, fila(t, uuid(0)).portada_origen], ['lista', 'ia']);
    assert.equal(revision(t, uuid(0)).fuente, 'google');
    assert.equal(revision(t, uuid(0)).pagina, 'https://target.com/p/vela');
    assert.equal(instrucciones[0], INSTRUCCION_COMPROBAR_GOOGLE);
    assert.equal(instrucciones[1], INSTRUCCION_COMPROBAR);
    assert.ok(fotos(t).objetos.has(`extras/${uuid(0)}/01.jpg`));
    assert.ok(fotos(t).objetos.has(`extras/${uuid(1)}/01.jpg`));
  } finally { t.db.close(); }
});

test('portadas (#1064): si Google devuelve foto < 500 px o Claude la rechaza, cae a generación IA', async () => {
  const t = await preparar(1, { portadas_activo: '1', portadas_aprobacion: '0' });
  t.db.prepare("update productos set categoria='hogar', marca='Brightroom', nombre='Organizador' where id=?").run(uuid(0));
  const d = dependencias([{ ok: false, problemas: ['otro color'], foto_mala: false }, OK]);
  d.deps.buscarGoogle = async () => [
    { bytes: pngFalso(400, 400).buffer as ArrayBuffer, pagina: 'https://ej.com/chica', imagen: 'https://ej.com/chica.png' },
    { bytes: pngFalso(900, 900).buffer as ArrayBuffer, pagina: 'https://ej.com/otra', imagen: 'https://ej.com/otra.png' },
  ];
  try {
    await procesarPortadas(t.env, d.deps);
    assert.equal(d.llamadas.generar.length, 1, 'al fallar candidatas de Google, generó con IA');
    assert.equal(fila(t, uuid(0)).portada_estado, 'lista');
    assert.equal(revision(t, uuid(0)).fuente, undefined);
  } finally { t.db.close(); }
});

test('portadas (#1064): la cola prioriza mercancía general con stock >= 3 sin publicar en ML sobre piezas más caras con stock < 3 o ropa', async () => {
  const t = await preparar(4, { portadas_activo: '1', portadas_tope_diario: '2' });
  // 0 ($400): ropa stock 3; 1 ($300): hogar stock 1 (bloqueada por piso); 2 ($200): hogar stock 3 (lista ML); 3 ($100): juguetes stock 4 (lista ML).
  t.db.prepare("update productos set categoria='ropa', stock=3 where id=?").run(uuid(0));
  t.db.prepare("update productos set categoria='hogar', stock=1 where id=?").run(uuid(1));
  t.db.prepare("update productos set categoria='hogar', stock=3 where id=?").run(uuid(2));
  t.db.prepare("update productos set categoria='juguetes', stock=4 where id=?").run(uuid(3));
  const d = dependencias();
  try {
    await procesarPortadas(t.env, d.deps);
    assert.deepEqual([0, 1, 2, 3].map((i) => fila(t, uuid(i)).portada_estado), [null, null, 'revisar', 'revisar']);
  } finally { t.db.close(); }
});

test('portadas (#894): primero lo que ya está a la venta en ML y ML marcó por la foto o espera corregir, aunque sea lo más barato', async () => {
  const t = await preparar(6, { portadas_activo: '1', portadas_tope_diario: '2' });
  t.db.prepare("update productos set categoria='hogar', existencia_confirmada_en='2026-11-01T00:00:00.000Z' where id in (?, ?)").run(uuid(0), uuid(1));   // las que hasta hoy iban primero
  const publicar = (i: number, estado: string, sub: string, tags: string) => t.db.prepare(`insert into ml_publicaciones (producto_id, ml_item_id, estado, sub_status, tags, actualizado_en)
    values (?, ?, ?, ?, ?, '')`).run(uuid(i), `MLM${i}`, estado, sub, tags);
  publicar(2, 'activa', 'warning', '["good_quality_thumbnail"]');   // sin marca que esconda ni foto mala
  publicar(3, 'pausada', '', '["poor_quality_thumbnail"]');         // no está a la venta
  publicar(4, 'activa', '', '["brand_verified","poor_quality_thumbnail"]');
  publicar(5, 'activa', 'warning,waiting_for_patch', '[]');
  const d = dependencias();
  try {
    await procesarPortadas(t.env, d.deps);
    assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => fila(t, uuid(i)).portada_estado), [null, null, null, null, 'revisar', 'revisar']);
    assert.equal(d.llamadas.generar.length, 2, 'el tope no cambia');
  } finally { t.db.close(); }
});

test('portadas (#1064): mejorarFotoOficial sube copia 1200 de Target o reencola a IA sin volver a marcar oficial', async (t0) => {
  const origFetch = globalThis.fetch;
  t0.after(() => { globalThis.fetch = origFetch; });
  const t = await preparar(2, { portadas_activo: '1' });
  t.db.prepare("update productos set recorte_estado='original', portada_estado='oficial', upc='00840397509904' where id=?").run(uuid(0));
  t.db.prepare("update productos set recorte_estado='original', portada_estado='oficial', upc='00840397509911' where id=?").run(uuid(1));
  referencia(t, '840397509904');
  referencia(t, '840397509911');
  t.db.prepare("update imagenes_upc set url='https://target.scene7.com/is/image/Target/GUEST_A?wid=400&hei=400' where upc='840397509904'").run();
  t.db.prepare("update imagenes_upc set url='https://target.scene7.com/is/image/Target/GUEST_B?wid=400&hei=400' where upc='840397509911'").run();
  globalThis.fetch = (async (url: string) => {
    if (url.includes('GUEST_A') && url.includes('wid=1200')) {
      return new Response(pngFalso(1200, 1200), { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return new Response('bloqueado', { status: 403 });
  }) as typeof fetch;
  try {
    assert.equal(await mejorarFotoOficial(t.env, uuid(0), '00840397509904'), true);
    assert.equal(fila(t, uuid(0)).portada_estado, 'lista');
    assert.ok(fotos(t).objetos.has(`extras/${uuid(0)}/01.jpg`));

    assert.equal(await mejorarFotoOficial(t.env, uuid(1), '00840397509911'), false);
    assert.equal(fila(t, uuid(1)).portada_estado, null);
    assert.ok(fila(t, uuid(1)).portada_revision, 'deja revision para que la pasada oficial no la vuelva a marcar');
    const d = dependencias([OK]);
    await procesarPortadas(t.env, d.deps);
    assert.equal(fila(t, uuid(1)).portada_estado, 'revisar', 'el cron la generó con IA en vez de re-marcarla oficial');
  } finally { t.db.close(); }
});

test('portadas (#1076): piezas confirmadas en piso (stock 1-2) pasan antes que stock >= 3 sin confirmar aunque sean más baratas', async () => {
  const t = await preparar(3, { portadas_activo: '1', portadas_tope_diario: '1' });
  // 0 ($300): hogar stock 4 sin confirmar; 1 ($200): hogar stock 3 sin confirmar; 2 ($100): hogar stock 1 confirmada en piso.
  t.db.prepare("update productos set categoria='hogar', stock=4 where id=?").run(uuid(0));
  t.db.prepare("update productos set categoria='hogar', stock=3 where id=?").run(uuid(1));
  t.db.prepare("update productos set categoria='hogar', stock=1, existencia_confirmada_en='2026-12-09T12:00:00Z' where id=?").run(uuid(2));
  const d = dependencias();
  try {
    await procesarPortadas(t.env, d.deps);
    assert.deepEqual([0, 1, 2].map((i) => fila(t, uuid(i)).portada_estado), [null, null, 'revisar']);
  } finally { t.db.close(); }
});
