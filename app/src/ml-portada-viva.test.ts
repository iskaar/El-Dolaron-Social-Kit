// node --test src/ml-portada-viva.test.ts
// Portada aprobada como foto principal de una publicación viva (#894), contra una ML simulada: ninguna prueba toca la red. Datos inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO } from './prueba-d1.ts';   // primero: carga worker.ts, y con él los módulos que se importan en círculo
import { guardarTokens } from './mercadolibre.ts';
import { avisoPortada, cambiarPortadasVivas, revisionML } from './ml-portada-viva.ts';

const LLAVE = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
const PUBLICADO = '2026-11-01T12:00:00.000Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Llamada { metodo: string; ruta: string; cuerpo: any }
type Respuesta = { status?: number; cuerpo: unknown };
class SinRespuesta extends Error { constructor() { super('The operation was aborted due to timeout'); this.name = 'TimeoutError'; } }

/** ML con lo que importa aquí: un id de foto que no va en el PUT se borra, y un campo que no va no cambia. */
class SimFotos {
  llamadas: Llamada[] = [];
  items = new Map<string, any>();
  subidas = 0;
  /** Antes de atender; si devuelve algo, esa es la respuesta y ML no hace nada. */
  antes: ((l: Llamada) => Promise<Respuesta | void> | Respuesta | void) | null = null;
  /** Después de atender: sirve para perder la respuesta de algo que sí se hizo. */
  despues: ((l: Llamada) => void) | null = null;
  de(metodo: string, patron = /./) { return this.llamadas.filter((l) => l.metodo === metodo && patron.test(l.ruta)); }
  fotos(id = 'MLM1') { return this.items.get(id).pictures.map((x: any) => x.id); }
  responder({ metodo, ruta, cuerpo }: Llamada): Respuesta {
    if (metodo === 'POST' && ruta === '/pictures/items/upload') return { status: 201, cuerpo: { id: `NUEVA-${++this.subidas}` } };
    const item = this.items.get(/^\/items\/(MLM\d+)(\?|$)/.exec(ruta)?.[1] ?? '');
    if (item && metodo === 'GET') return { cuerpo: structuredClone(item) };
    if (item && metodo === 'PUT') { Object.assign(item, structuredClone(cuerpo)); return { cuerpo: structuredClone(item) }; }
    return { status: 404, cuerpo: { message: `no simulado: ${metodo} ${ruta}`, error: 'not_found' } };
  }
}

type Tienda = ReturnType<typeof tienda> & { sim: SimFotos };

async function conML(prueba: (t: Tienda) => Promise<void>, config: Record<string, string> = { ml_portada_viva_activo: '1' }) {
  const real = globalThis.fetch;
  const t = Object.assign(tienda(), { sim: new SimFotos() });
  Object.assign(t.env, { ML_CLIENT_ID: '1', ML_CLIENT_SECRET: 'x', ML_LLAVE_TOKENS: LLAVE, ML_RUTA_NOTIFICACIONES: 'r', ML_REDIRECT_URI: 'https://e.prueba/ml/callback' });
  globalThis.fetch = (async (entrada: unknown, init: RequestInit = {}) => {
    const u = new URL(String(entrada));
    assert.equal(u.origin, 'https://api.mercadolibre.com');
    const l: Llamada = { metodo: init.method ?? 'GET', ruta: u.pathname + u.search, cuerpo: init.body instanceof FormData ? 'imagen' : init.body ? JSON.parse(String(init.body)) : undefined };
    t.sim.llamadas.push(l);
    const r = (await t.sim.antes?.(l)) || t.sim.responder(l);
    t.sim.despues?.(l);
    return new Response(JSON.stringify(r.cuerpo), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    await guardarTokens(t.env, { access_token: 'AT', refresh_token: 'RT', expires_in: 10800, user_id: 5 });
    for (const [clave, valor] of Object.entries(config)) t.db.prepare('insert into config (clave, valor) values (?, ?)').run(clave, valor);
    await prueba(t);
  } finally { globalThis.fetch = real; t.db.close(); }
}

const portadaR2 = (t: Tienda, n: number, contenido = `portada ${n}`) => (t.env.FOTOS as any).put(`extras/${uuid(n)}/01.jpg`, contenido, { httpMetadata: { contentType: 'image/jpeg' } });
/** Pieza n publicada como MLM{n} con las fotos A (de la tienda) y B (que subió una persona), y con portada aprobada después. La 1 es la más cara. */
async function publicada(t: Tienda, n = 1, producto: Record<string, unknown> = {}, publicacion: Record<string, unknown> = {}, ml: Record<string, unknown> = {}) {
  const p = { id: uuid(n), codigo: `ED-${String(100 + n).padStart(6, '0')}`, nombre: `Pieza inventada ${n}`, precio: 100000 - n * 1000, stock: 3, estado_fisico: 'nuevo', estado_analisis: 'listo', propietario: 'dolaron',
    semana_ingreso: 'S40', creado_en: '', actualizado_en: '', portada_estado: 'lista', portada_origen: 'ia', portada_fecha: '2026-12-01T00:00:00.000Z', ...producto };
  const m = { producto_id: uuid(n), ml_item_id: `MLM${n}`, estado: 'activa', publicado_en: PUBLICADO, actualizado_en: PUBLICADO, ...publicacion };
  for (const [tabla, fila] of [['productos', p], ['ml_publicaciones', m]] as const) {
    t.db.prepare(`insert into ${tabla} (${Object.keys(fila).join(', ')}) values (${Object.keys(fila).map(() => '?').join(', ')})`).run(...Object.values(fila) as never[]);
  }
  t.sim.items.set(`MLM${n}`, { id: `MLM${n}`, status: 'active', sub_status: [], price: 500, available_quantity: 3, title: 'Título', pictures: [{ id: 'A' }, { id: 'B' }], ...ml });
  await portadaR2(t, n);
}
const fila = (t: Tienda, n = 1) => t.db.prepare('select * from ml_portadas_vivas where ml_item_id = ?').get(`MLM${n}`) as Record<string, any> | undefined;
/** Como si ya hubiera pasado la espera. */
const pasaElTiempo = (t: Tienda) => t.db.prepare("update ml_portadas_vivas set no_antes_de = '' where no_antes_de < '9999'").run();
const otraPortada = async (t: Tienda, n: number, contenido: string, fecha: string) => {
  await portadaR2(t, n, contenido);
  t.db.prepare("update productos set portada_estado = 'lista', portada_fecha = ? where id = ?").run(fecha, uuid(n));
};
const lista = async (t: Tienda) => (await t.pedir('/api/ml/piezas?filtro=publicadas')).cuerpo;

test('apagado (sin renglón o en 0): ni una llamada a Mercado Libre ni una fila', async () => {
  for (const config of [{}, { ml_portada_viva_activo: '0' }, { ml_portada_viva_solo: 'ED-000101' }]) {
    await conML(async (t) => {
      await publicada(t);
      await cambiarPortadasVivas(t.env);
      assert.equal(t.sim.llamadas.length, 0);
      assert.equal(fila(t), undefined);
    }, config as Record<string, string>);
  }
});

test('encendido: una sola petición con la portada primero y todas las fotos que ya tenía; la segunda corrida no llama a nadie', () => conML(async (t) => {
  await publicada(t);
  await cambiarPortadasVivas(t.env);
  assert.deepEqual(t.sim.de('PUT').map((l) => [l.ruta, l.cuerpo]), [['/items/MLM1', { pictures: [{ id: 'NUEVA-1' }, { id: 'A' }, { id: 'B' }] }]]);
  const { price, available_quantity, title, status } = t.sim.items.get('MLM1');
  assert.deepEqual({ price, available_quantity, title, status }, { price: 500, available_quantity: 3, title: 'Título', status: 'active' });
  const f = fila(t)!;
  assert.deepEqual([f.estado, f.picture_id, f.nuestras, f.fotos_antes, f.intentos, f.error, f.turno, f.portada_fecha], ['puesta', 'NUEVA-1', '["NUEVA-1"]', '["A","B"]', 0, '', '', '2026-12-01T00:00:00.000Z']);
  assert.ok(f.puesta_en && f.huella.length === 64);
  const antes = t.sim.llamadas.length;
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.llamadas.length, antes);
}));

test('se corta después de subir: la siguiente corrida usa la foto ya subida', () => conML(async (t) => {
  await publicada(t);
  let lecturas = 0;
  t.sim.antes = (l) => { if (l.metodo === 'GET' && ++lecturas === 2) throw new SinRespuesta(); };
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.de('PUT').length, 0);
  assert.deepEqual([fila(t)!.estado, fila(t)!.picture_id, fila(t)!.intentos, fila(t)!.error], ['pendiente', 'NUEVA-1', 1, 'Mercado Libre no contestó a tiempo.']);
  await cambiarPortadasVivas(t.env);
  assert.equal(lecturas, 2, 'espera antes de volver a intentar');
  pasaElTiempo(t);
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.subidas, 1);
  assert.deepEqual(t.sim.fotos(), ['NUEVA-1', 'A', 'B']);
}));

test('se pierde la respuesta de la subida: no sube sin fin, se detiene a los 4 intentos y dice por qué', () => conML(async (t) => {
  await publicada(t);
  t.sim.despues = (l) => { if (l.ruta === '/pictures/items/upload') throw new SinRespuesta(); };
  for (let i = 0; i < 8; i++) { await cambiarPortadasVivas(t.env); pasaElTiempo(t); }
  assert.equal(t.sim.subidas, 4);
  assert.equal(t.sim.de('PUT').length, 0);
  assert.equal(fila(t)!.estado, 'detenida');
  const { portada } = (await lista(t)).piezas[0].publicacion;
  assert.deepEqual([portada.texto, portada.mal, portada.reintentar], ['No se cambió la foto principal: Mercado Libre no contestó a tiempo.', true, true]);
}));

test('se pierde la respuesta del cambio pero ML sí lo hizo: la siguiente corrida lo comprueba y no lo repite', () => conML(async (t) => {
  await publicada(t);
  t.sim.despues = (l) => { if (l.metodo === 'PUT') { t.sim.despues = null; throw new SinRespuesta(); } };
  await cambiarPortadasVivas(t.env);
  assert.equal(fila(t)!.estado, 'pendiente');
  assert.ok(fila(t)!.enviada_en);
  pasaElTiempo(t);
  await cambiarPortadasVivas(t.env);
  assert.deepEqual([fila(t)!.estado, t.sim.subidas, t.sim.de('PUT').length], ['puesta', 1, 1]);
  assert.deepEqual(t.sim.fotos(), ['NUEVA-1', 'A', 'B']);
}));

test('se pierde el cambio y ML le puso otro id a la portada: tampoco se duplica', () => conML(async (t) => {
  await publicada(t);
  t.sim.despues = (l) => { if (l.metodo === 'PUT') { t.sim.despues = null; t.sim.items.get('MLM1').pictures[0].id = 'OTRO-ID'; throw new SinRespuesta(); } };
  await cambiarPortadasVivas(t.env);
  pasaElTiempo(t);
  await cambiarPortadasVivas(t.env);
  assert.deepEqual([fila(t)!.estado, t.sim.subidas, t.sim.de('PUT').length], ['puesta', 1, 1]);
  assert.match(fila(t)!.error, /revísala en Mercado Libre/);
}));

test('el cambio no llegó a ML: se repite con la foto ya subida', () => conML(async (t) => {
  await publicada(t);
  t.sim.antes = (l) => { if (l.metodo === 'PUT') { t.sim.antes = null; throw new SinRespuesta(); } };
  await cambiarPortadasVivas(t.env);
  pasaElTiempo(t);
  await cambiarPortadasVivas(t.env);
  assert.deepEqual([fila(t)!.estado, t.sim.subidas, t.sim.de('PUT').length], ['puesta', 1, 2]);
  assert.deepEqual(t.sim.fotos(), ['NUEVA-1', 'A', 'B']);
}));

test('el Worker muere a medias una y otra vez: los intentos se cuentan al empezar y también se detiene', () => conML(async (t) => {
  await publicada(t);
  t.db.prepare(`insert into ml_portadas_vivas (ml_item_id, producto_id, huella, intentos, turno, no_antes_de, actualizado_en)
    values ('MLM1', ?, ?, 4, 'muerto', '2026-12-01T00:00:00.000Z', '')`).run(uuid(1), Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('portada 1'))).toString('hex'));
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.llamadas.length, 0);
  assert.equal(fila(t)!.estado, 'detenida');
}));

test('400: se detiene a la primera, sigue con las demás y no se vuelve a intentar sola', () => conML(async (t) => {
  await publicada(t, 1); await publicada(t, 2);
  t.sim.antes = (l) => l.metodo === 'PUT' && l.ruta === '/items/MLM1' ? { status: 400, cuerpo: { message: 'Validation error', error: 'validation_error', cause: [{ code: 'item.pictures.invalid', message: 'Picture not allowed' }] } } : undefined;
  await cambiarPortadasVivas(t.env);
  assert.deepEqual([fila(t, 1)!.estado, fila(t, 1)!.error, fila(t, 2)!.estado], ['detenida', 'Picture not allowed', 'puesta']);
  const antes = t.sim.llamadas.length;
  pasaElTiempo(t);
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.llamadas.length, antes);
  assert.deepEqual(t.sim.fotos('MLM1'), ['A', 'B']);

  // «Volver a intentar» solo lo forma otra vez: lo manda el cron.
  t.sim.antes = null;
  const r = await t.pedir(`/api/ml/portada/${uuid(1)}/reintentar`, {});
  assert.deepEqual([r.status, t.sim.llamadas.length], [200, antes]);
  await cambiarPortadasVivas(t.env);
  assert.equal(fila(t, 1)!.estado, 'puesta');
  assert.deepEqual(t.sim.fotos('MLM1').slice(1), ['A', 'B']);
}));

test('403: puede ser de la cuenta, así que no sigue con las demás en esa corrida', () => conML(async (t) => {
  await publicada(t, 1); await publicada(t, 2);
  t.sim.antes = (l) => l.metodo === 'PUT' ? { status: 403, cuerpo: { message: 'forbidden', error: 'forbidden' } } : undefined;
  await cambiarPortadasVivas(t.env);
  assert.deepEqual([fila(t, 1)!.estado, fila(t, 2), t.sim.de('PUT').length], ['detenida', undefined, 1]);
}));

test('429 y cuota de fotos agotada: para toda la corrida, no gasta intentos y sigue después', async () => {
  for (const [status, message] of [[429, 'too many requests'], [400, 'Superaste tu cuota asignada']] as const) {
    await conML(async (t) => {
      await publicada(t, 1); await publicada(t, 2);
      t.sim.antes = (l) => l.metodo === 'POST' ? { status, cuerpo: { message, error: 'x' } } : undefined;
      for (let i = 0; i < 6; i++) { await cambiarPortadasVivas(t.env); if (i < 5) pasaElTiempo(t); }
      assert.deepEqual([fila(t, 1)!.estado, fila(t, 1)!.intentos, fila(t, 2)], ['pendiente', 0, undefined]);
      assert.ok(fila(t, 1)!.no_antes_de > new Date(Date.now() + 50 * 60_000).toISOString());
      t.sim.antes = null; pasaElTiempo(t);
      await cambiarPortadasVivas(t.env);
      assert.deepEqual([fila(t, 1)!.estado, fila(t, 2)!.estado], ['puesta', 'puesta']);
    });
  }
});

test('ML contesta que no al cambio y luego una persona cambia la foto principal: la portada se manda y la foto de la persona se queda', () => conML(async (t) => {
  await publicada(t);
  t.sim.antes = (l) => l.metodo === 'PUT' ? { status: 429, cuerpo: { message: 'too many requests', error: 'x' } } : undefined;
  await cambiarPortadasVivas(t.env);
  t.sim.antes = null;
  t.sim.items.get('MLM1').pictures.unshift({ id: 'C' });
  pasaElTiempo(t);
  await cambiarPortadasVivas(t.env);
  assert.deepEqual([t.sim.fotos(), t.sim.subidas, fila(t)!.error], [['NUEVA-1', 'C', 'A', 'B'], 1, '']);
}));

test('dos corridas a la vez: una sola subida y un solo cambio', () => conML(async (t) => {
  await publicada(t);
  t.sim.antes = async () => { await new Promise((r) => setTimeout(r, 5)); };
  await Promise.all([cambiarPortadasVivas(t.env), cambiarPortadasVivas(t.env), cambiarPortadasVivas(t.env)]);
  assert.deepEqual([t.sim.subidas, t.sim.de('PUT').length, fila(t)!.estado], [1, 1, 'puesta']);
}));

test('otra corrida empieza mientras esta sube la foto o manda el cambio: no la toma', async () => {
  for (const metodo of ['POST', 'PUT']) {
    await conML(async (t) => {
      await publicada(t);
      let otra = false;
      t.sim.antes = async (l) => { if (l.metodo === metodo && !otra) { otra = true; await cambiarPortadasVivas(t.env); } };
      await cambiarPortadasVivas(t.env);
      assert.deepEqual([otra, t.sim.subidas, t.sim.de('PUT').length, fila(t)!.estado, t.sim.fotos()], [true, 1, 1, 'puesta', ['NUEVA-1', 'A', 'B']], metodo);
    });
  }
});

test('alguien agrega una foto en ML mientras se sube la portada: se conserva', () => conML(async (t) => {
  await publicada(t);
  t.sim.despues = (l) => { if (l.metodo === 'POST') t.sim.items.get('MLM1').pictures.push({ id: 'C' }); };
  await cambiarPortadasVivas(t.env);
  assert.deepEqual(t.sim.fotos(), ['NUEVA-1', 'A', 'B', 'C']);
}));

test('mientras se sube cambia algo en la tienda (interruptor, portada, venta, grado o pausa): no se escribe en ML', async () => {
  for (const cambio of ["update config set valor = '0' where clave = 'ml_portada_viva_activo'", "update productos set portada_estado = 'retomar'", "update productos set portada_fecha = '2026-12-05T00:00:00.000Z'",
    'update productos set stock = 0', "update productos set estado_fisico = 'danado'", "update ml_publicaciones set estado = 'pausada_por_venta'"]) {
    await conML(async (t) => {
      await publicada(t);
      t.sim.despues = (l) => { if (l.metodo === 'POST') t.db.exec(cambio); };
      await cambiarPortadasVivas(t.env);
      assert.equal(t.sim.subidas, 1, cambio);
      assert.equal(t.sim.de('PUT').length, 0, cambio);
      assert.equal(fila(t)!.estado, 'pendiente');
    });
  }
});

test('la portada se cambia después: la nueva sustituye a la anterior y las demás fotos siguen', () => conML(async (t) => {
  await publicada(t);
  await cambiarPortadasVivas(t.env);
  await otraPortada(t, 1, 'otra portada', '2026-12-10T00:00:00.000Z');
  assert.match((await lista(t)).piezas[0].publicacion.portada.texto, /La portada cambió: la nueva se manda sola/);
  await cambiarPortadasVivas(t.env);
  assert.deepEqual(t.sim.fotos(), ['NUEVA-2', 'A', 'B']);
  assert.deepEqual([fila(t)!.estado, fila(t)!.nuestras], ['puesta', '["NUEVA-1","NUEVA-2"]']);

  // La misma imagen aprobada otra vez no se manda.
  const antes = t.sim.llamadas.length;
  await otraPortada(t, 1, 'otra portada', '2026-12-11T00:00:00.000Z');
  await cambiarPortadasVivas(t.env);
  assert.deepEqual([t.sim.llamadas.length, fila(t)!.portada_fecha], [antes, '2026-12-11T00:00:00.000Z']);

  // Rechazada después: nada se quita solo y la pantalla lo avisa.
  t.db.prepare("update productos set portada_estado = 'retomar'").run();
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.llamadas.length, antes);
  const { portada } = (await lista(t)).piezas[0].publicacion;
  assert.deepEqual([portada.mal, portada.regresar], [true, true]);
  assert.match(portada.texto, /ya no está aprobada/);
}));

test('máximo de fotos: con 11 caben 12; con 12 no se toca y se explica', () => conML(async (t) => {
  const fotos = (n: number) => ({ pictures: Array.from({ length: n }, (_, i) => ({ id: `F${i}` })) });
  await publicada(t, 1, {}, {}, fotos(11)); await publicada(t, 2, {}, {}, fotos(12));
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.fotos('MLM1').length, 12);
  assert.deepEqual([t.sim.fotos('MLM2').length, t.sim.subidas, fila(t, 2)!.estado], [12, 1, 'omitida']);
  assert.match((await lista(t)).piezas.find((x: any) => x.publicacion.ml_item_id === 'MLM2').publicacion.portada.texto, /Ya tiene 12 fotos/);
}));

test('no aplica: grado B a D, usada, sin existencias, pausada, cerrada, sin portada aprobada o de clientes, y ni se llama a ML', () => conML(async (t) => {
  await publicada(t, 1, { estado_fisico: 'danado' });
  await publicada(t, 2, { estado_fisico: 'liquidacion' });
  await publicada(t, 3, {}, { usada: 1 });
  await publicada(t, 4, { stock: 0 });
  await publicada(t, 5, {}, { estado: 'pausada' });
  await publicada(t, 6, {}, { estado: 'cerrada' });
  await publicada(t, 7, { portada_estado: 'revisar' });
  await publicada(t, 8, { portada_estado: 'oficial' });
  await publicada(t, 9, {}, { estado: 'error' });
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.llamadas.length, 0);
}));

test('catálogo, moderación definitiva, pausada en ML o fotos ilegibles: se lee y no se cambia; esperando corrección, sí', () => conML(async (t) => {
  await publicada(t, 1, {}, {}, { catalog_listing: true });
  await publicada(t, 2, {}, {}, { status: 'under_review', sub_status: ['forbidden'] });
  await publicada(t, 3, {}, {}, { status: 'paused' });
  await publicada(t, 4, {}, {}, { status: 'under_review', sub_status: ['waiting_for_patch'] });
  await publicada(t, 5, {}, {}, { pictures: [] });
  await cambiarPortadasVivas(t.env); await cambiarPortadasVivas(t.env);
  assert.deepEqual(t.sim.de('PUT').map((l) => l.ruta), ['/items/MLM4']);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => fila(t, n)!.estado), ['omitida', 'omitida', 'pendiente', 'puesta', 'pendiente']);
  assert.match(fila(t, 1)!.error, /catálogo/);
  assert.match(fila(t, 5)!.error, /no devolvió completas las fotos/);
  const antes = t.sim.llamadas.length;
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.llamadas.length, antes);
}));

test('orden: tres por corrida, primero las que ML marcó por la foto o espera corregir, luego las más caras; en prueba, solo la elegida', async () => {
  await conML(async (t) => {
    await publicada(t, 1); await publicada(t, 2); await publicada(t, 3);
    await publicada(t, 4, {}, { tags: '["good_quality_picture","poor_quality_thumbnail"]' });
    await publicada(t, 5, {}, { sub_status: 'warning,waiting_for_patch' });
    await cambiarPortadasVivas(t.env);
    assert.deepEqual(t.sim.de('PUT').map((l) => l.ruta), ['/items/MLM4', '/items/MLM5', '/items/MLM1']);
    await cambiarPortadasVivas(t.env);
    assert.deepEqual(t.sim.de('PUT').slice(3).map((l) => l.ruta), ['/items/MLM2', '/items/MLM3']);
  });
  await conML(async (t) => {
    await publicada(t, 1); await publicada(t, 2);
    await cambiarPortadasVivas(t.env);
    assert.deepEqual(t.sim.de('PUT').map((l) => l.ruta), ['/items/MLM2']);
    assert.deepEqual((await lista(t)).piezas.map((x: any) => x.publicacion.portada?.texto ?? null).sort(), ['Foto principal cambiada por la portada.', null]);
  }, { ml_portada_viva_activo: '1', ml_portada_viva_solo: 'ED-000102' });
});

test('se publicó cuando la portada ya existía: no se manda otra vez', () => conML(async (t) => {
  await publicada(t, 1, {}, { publicado_en: new Date(Date.now() + 1000).toISOString() });
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.llamadas.length, 0);
  assert.equal(fila(t)!.estado, 'de_origen');
  assert.equal((await lista(t)).piezas[0].publicacion.portada, null);
}));

test('regresar la foto anterior: quita solo la portada, aunque el interruptor esté apagado, y no se vuelve a mandar sola', () => conML(async (t) => {
  await publicada(t);
  await cambiarPortadasVivas(t.env);
  assert.equal((await lista(t)).piezas[0].publicacion.portada.regresar, true);
  t.sim.items.get('MLM1').pictures.push({ id: 'C' });   // lo que una persona agregó después también se queda
  t.db.prepare("update config set valor = '0'").run();
  const r = await t.pedir(`/api/ml/portada/${uuid(1)}/regresar`, {});
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(t.sim.de('PUT').at(-1)!.cuerpo, { pictures: [{ id: 'A' }, { id: 'B' }, { id: 'C' }] });
  t.db.prepare("update config set valor = '1'").run();
  const antes = t.sim.llamadas.length;
  await cambiarPortadasVivas(t.env);
  assert.equal(t.sim.llamadas.length, antes);
  assert.equal((await lista(t)).piezas[0].publicacion.portada.reintentar, true);
  assert.equal((await t.pedir(`/api/ml/portada/${uuid(1)}/regresar`, {})).status, 404);   // ya no hay nada que regresar
  await otraPortada(t, 1, 'otra', new Date().toISOString());
  await cambiarPortadasVivas(t.env);
  assert.deepEqual(t.sim.fotos(), ['NUEVA-2', 'A', 'B', 'C']);
}));

test('regresar: nunca deja la publicación sin fotos, no choca con el cron y si ML falla se puede repetir', () => conML(async (t) => {
  await publicada(t);
  await cambiarPortadasVivas(t.env);
  const regresar = () => t.pedir(`/api/ml/portada/${uuid(1)}/regresar`, {});
  t.sim.items.get('MLM1').pictures = [{ id: 'NUEVA-1' }];
  assert.equal((await regresar()).status, 409);
  t.sim.items.get('MLM1').pictures = [{ id: 'NUEVA-1' }, { id: 'A' }];
  t.sim.antes = (l) => l.metodo === 'PUT' ? { status: 500, cuerpo: { message: 'internal' } } : undefined;
  assert.equal((await regresar()).status, 502);
  t.sim.antes = null;
  t.db.prepare("update ml_portadas_vivas set turno = 'cron', no_antes_de = ?").run(new Date(Date.now() + 60_000).toISOString());
  assert.equal((await regresar()).status, 409);
  t.db.prepare("update ml_portadas_vivas set turno = '', no_antes_de = ''").run();
  assert.equal((await regresar()).status, 200);
  assert.deepEqual(t.sim.fotos(), ['A']);
}));

test('regresar y reintentar son de gerencia', () => conML(async (t) => {
  await publicada(t);
  await cambiarPortadasVivas(t.env);
  const antes = t.sim.llamadas.length;
  t.db.prepare("insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('caja@prueba.mx', 'Caja', 'caja,capturista', 1, '', '')").run();
  t.env.DEV_USUARIO = 'caja@prueba.mx';
  for (const accion of ['regresar', 'reintentar']) assert.equal((await t.pedir(`/api/ml/portada/${uuid(1)}/${accion}`, {})).status, 403);
  assert.equal(t.sim.llamadas.length, antes);
  t.env.DEV_USUARIO = DUENO;
  assert.equal((await t.pedir(`/api/ml/portada/${uuid(9)}/regresar`, {})).status, 404);
  assert.equal((await t.pedir(`/api/ml/portada/${uuid(9)}/reintentar`, {})).status, 409);
}));

test('/mercadolibre: «en revisión» aparte de «activa», con el motivo, y las dos contadas; estado y totales de siempre no cambian', () => conML(async (t) => {
  await publicada(t, 1);
  await publicada(t, 2, { portada_estado: null }, { sub_status: 'waiting_for_patch', tags: '["poor_quality_thumbnail"]' });
  await publicada(t, 3, {}, { sub_status: 'under_review' });
  await publicada(t, 4, { portada_estado: null }, { tags: '["poor_quality_thumbnail"]' });
  await publicada(t, 5, {}, { sub_status: 'warning' });
  await publicada(t, 6, {}, { estado: 'pausada', sub_status: 'waiting_for_patch' });
  const r = await lista(t);
  assert.deepEqual(r.conteo, { activas: 3, en_revision: 2, por_foto: 1 });
  const de = Object.fromEntries(r.piezas.map((x: any) => [x.publicacion.ml_item_id, x.publicacion]));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => de[`MLM${n}`].estado), ['activa', 'activa', 'activa', 'activa', 'activa', 'pausada']);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => { const v = de[`MLM${n}`].revision; return v && [v.en_revision, v.por_foto]; }), [null, [true, true], [true, false], [false, true], [false, false], null]);
  assert.match(de.MLM2.revision.texto, /^Mercado Libre no se la enseña a los compradores: dice que la foto principal es de mala calidad\. Cámbiala en Mercado Libre/);
  assert.match(de.MLM3.revision.texto, /para ver qué pide corregir/);
  assert.match(de.MLM5.revision.texto, /en 2 días/);
  assert.equal((await t.pedir('/api/ml/piezas?filtro=todas')).cuerpo.conteo, undefined);
}, {}));

test('qué hacer con una marcada por la foto: solo dice «se manda sola» cuando de verdad se manda', () => {
  const f = { estado: 'activa', codigo: 'ED-1', portada_estado: 'lista', estado_fisico: 'nuevo', usada: 0, pv_estado: null };
  const texto = (mas: object, cfg = { activo: true, solo: '' }) => revisionML({ ...f, ...mas }, [], ['poor_quality_thumbnail'], cfg)!.texto;
  assert.match(texto({}), /se manda sola/);
  assert.match(texto({}, { activo: true, solo: 'ED-1' }), /se manda sola/);
  for (const cfg of [{ activo: false, solo: '' }, { activo: true, solo: 'ED-2' }]) assert.match(texto({}, cfg), /enciende el cambio automático/);
  for (const mas of [{ portada_estado: 'revisar' }, { estado_fisico: 'danado' }, { pv_estado: 'detenida' }, { pv_estado: 'de_origen' }]) assert.match(texto(mas), /Cámbiala en Mercado Libre/);
  assert.match(texto({ pv_estado: 'puesta' }), /ya se mandó/);
  assert.equal(avisoPortada(f, { activo: false, solo: '' }), null);
});
