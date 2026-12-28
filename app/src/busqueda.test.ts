// node --test src/busqueda.test.ts: registro de búsquedas (Issue #1094).
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import worker, { permitidaParaVendedor } from './worker.ts';
import { tienda, DUENO } from './prueba-d1.ts';
import { registrarBusqueda, esCodigo } from './busqueda.ts';
import { permiso, puede, type Rol } from './cuentas.ts';
import { crearRegistroBusqueda } from '../public/registro-busqueda.js';

type Punto = { blobs: string[]; doubles: number[]; indexes: string[] };
type Tienda = ReturnType<typeof tienda>;

function conEventos(t: Tienda) {
  const puntos: Punto[] = [];
  (t.env as any).EVENTOS = { writeDataPoint: (p: Punto) => { puntos.push(p); } };
  return puntos;
}
const busquedas = (puntos: Punto[]) => puntos.filter((p) => p.indexes[0] === 'busqueda');

let n = 0;
function pieza(t: Tienda, extra: Record<string, unknown> = {}) {
  n++;
  const f = {
    id: `b${String(n).padStart(7, '0')}-1111-4111-8111-111111111111`, codigo: `ED-${String(n + 500).padStart(6, '0')}`,
    nombre: 'Jeans', marca: 'Levis', categoria: 'ropa', talla: null, precio: 25000, precio_lista: 0, estado_fisico: 'nuevo',
    estado_analisis: 'listo', destino: 'etiqueta', sin_inventario: 0, stock: 3, propietario: 'dolaron', ...extra,
  } as Record<string, any>;
  f.foto_key = `fotos/${f.id}.jpg`;
  t.db.prepare(
    `insert into productos (id, codigo, nombre, marca, categoria, talla, precio, precio_lista, estado_fisico, estado_analisis, destino,
       sin_inventario, stock, foto_key, propietario, semana_ingreso, creado_en, actualizado_en)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'S40', ?, '')`,
  ).run(f.id, f.codigo, f.nombre, f.marca, f.categoria, f.talla, f.precio, f.precio_lista, f.estado_fisico, f.estado_analisis, f.destino,
    f.sin_inventario, f.stock, f.foto_key, f.propietario, f.creado_en ?? new Date(2026, 9, 1, 0, 0, n).toISOString());
  return f;
}
function cuenta(t: Tienda, correo: string, rol: string) {
  t.db.prepare("insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'Prueba', ?, 1, '', '', '')").run(correo, rol);
}

test('#1094 registrarBusqueda: punto con superficie, tipo, término normalizado y cubeta; cero, parcial, 1-5 y 6+', () => {
  const puntos: Punto[] = [];
  const env = { EVENTOS: { writeDataPoint: (p: Punto) => { puntos.push(p); } } } as unknown as Env;
  registrarBusqueda(env, 'sitio', '  Pantalón   LEVI’S  ', 0, true);
  registrarBusqueda(env, 'vender', 'chamarra', 0, false);
  registrarBusqueda(env, 'portal', 'chamarra', 3, true);
  registrarBusqueda(env, 'inventario', 'chamarra', 5, true);
  registrarBusqueda(env, 'mercadolibre', 'chamarra', 6, false);
  assert.deepEqual(puntos, [
    { blobs: ['busqueda', 'sitio', 'texto', 'pantalon levi’s', '0'], doubles: [0], indexes: ['busqueda'] },
    { blobs: ['busqueda', 'vender', 'texto', 'chamarra', '0_parcial'], doubles: [0], indexes: ['busqueda'] },
    { blobs: ['busqueda', 'portal', 'texto', 'chamarra', '1-5'], doubles: [3], indexes: ['busqueda'] },
    { blobs: ['busqueda', 'inventario', 'texto', 'chamarra', '1-5'], doubles: [5], indexes: ['busqueda'] },
    { blobs: ['busqueda', 'mercadolibre', 'texto', 'chamarra', '6+'], doubles: [6], indexes: ['busqueda'] },
  ]);
  // El término se recorta a 40 caracteres.
  registrarBusqueda(env, 'sitio', 'a'.repeat(100), 1, true);
  assert.equal(puntos.at(-1)!.blobs[3], 'a'.repeat(40));
});

test('#1094 un código, un número de 10 dígitos, un teléfono dentro de un nombre y un correo no dejan su valor', () => {
  const puntos: Punto[] = [];
  const env = { EVENTOS: { writeDataPoint: (p: Punto) => { puntos.push(p); } } } as unknown as Env;
  const valores = ['ED-000123', 'ed000123', '4441234567', '444 123 45 67', '(444) 123-4567', '+52 444 123 4567', '123', '012345678905',
    'juan 4441234567', 'juan 444-123-4567 camisa', 'camisa 444 123 4567'];
  for (const v of valores) registrarBusqueda(env, 'sitio', v, 1, true);
  assert.equal(puntos.length, valores.length);
  for (const p of puntos) {
    assert.equal(p.blobs[2], 'codigo');
    assert.equal(p.blobs[3], '');
    assert.ok(!JSON.stringify(p).match(/\d{3}|juan|camisa/), JSON.stringify(p));   // ni dígitos ni el resto del texto
  }
  // Un correo o cualquier texto con @ no se registra; tampoco lo vacío.
  for (const v of ['ana@correo.com', 'escribe a ana@', '@ana', '', '   ']) registrarBusqueda(env, 'sitio', v, 0, true);
  assert.equal(puntos.length, valores.length);
  // Lo que sí es nombre, aunque lleve cifras cortas.
  for (const v of ['jeans talla 32', 'levis 501', 'ED Hardy', 'xbox 360']) assert.equal(esCodigo(v), false, v);
});

test('#1094 medir nunca rompe: sin EVENTOS o con un binding que lanza, no pasa nada', () => {
  assert.doesNotThrow(() => registrarBusqueda({} as Env, 'sitio', 'jeans', 1, true));
  const roto = { EVENTOS: { writeDataPoint: () => { throw new Error('sin cuota'); } } } as unknown as Env;
  assert.doesNotThrow(() => registrarBusqueda(roto, 'sitio', 'jeans', 1, true));
});

/* ---------- /api/catalogo (sitio y portal) ---------- */

function publica() {
  const t = tienda();
  t.env.HOST_PORTAL = 'dolarones.prueba';
  const llamar = (ruta: string, origen?: string) => worker.fetch!(new Request(`https://dolarones.prueba${ruta}`,
    { headers: origen ? { origin: origen } : {} }) as never, t.env, t.ctx as never);
  return { ...t, llamar };
}

test('#1094 /api/catalogo: solo con registrar=1 y primera página; el total es el real; sitio por Origin, portal si no', async () => {
  const t = publica();
  try {
    const puntos = conEventos(t);
    for (let i = 0; i < 30; i++) pieza(t, { nombre: 'Jeans', marca: 'Levis' });
    pieza(t, { nombre: 'Chamarra', marca: 'Zara' });
    // Sin registrar=1 (recargar, filtros, sugerencias, volver atrás): nada.
    for (const ruta of ['/api/catalogo?q=jeans', '/api/catalogo?q=jeans&registrar=0', '/api/catalogo?q=jeans&registrar=', '/api/catalogo?q=jeans&registrar=true', '/api/catalogo']) {
      const r = await t.llamar(ruta);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('cache-control'), 'public, max-age=300');
    }
    assert.equal(busquedas(puntos).length, 0);

    const sitio = await t.llamar('/api/catalogo?q=Jeans&registrar=1', 'https://eldolaron.com');
    assert.equal(sitio.status, 200);
    assert.equal(sitio.headers.get('cache-control'), 'no-store');   // una repetición idéntica sí llega al Worker
    assert.equal((await sitio.json() as any).total, 30);
    assert.equal((await t.llamar('/api/catalogo?q=zzzz&registrar=1')).status, 200);
    assert.equal((await t.llamar('/api/catalogo?q=chamarra&registrar=1&categoria=ropa')).status, 200);
    assert.deepEqual(busquedas(puntos), [
      { blobs: ['busqueda', 'sitio', 'texto', 'jeans', '6+'], doubles: [30], indexes: ['busqueda'] },
      { blobs: ['busqueda', 'portal', 'texto', 'zzzz', '0'], doubles: [0], indexes: ['busqueda'] },
      { blobs: ['busqueda', 'portal', 'texto', 'chamarra', '1-5'], doubles: [1], indexes: ['busqueda'] },
    ]);

    // Segunda página y cursor: no son una búsqueda nueva. Sin q, nada.
    const antes = puntos.length;
    const p1 = await (await t.llamar('/api/catalogo?q=jeans')).json() as any;
    await t.llamar('/api/catalogo?q=jeans&registrar=1&pagina=2');
    await t.llamar(`/api/catalogo?q=jeans&registrar=1&despues=${encodeURIComponent(p1.siguiente)}`);
    await t.llamar('/api/catalogo?registrar=1');
    await t.llamar('/api/catalogo?q=ED-000501&registrar=1');
    assert.equal(puntos.length - antes, 1, 'solo el de ED-… (un código, sin su valor)');
    assert.deepEqual(puntos.at(-1)!.blobs.slice(0, 4), ['busqueda', 'portal', 'codigo', '']);

    // Sin el binding o con uno que lanza, responde igual.
    (t.env as any).EVENTOS = undefined;
    assert.equal((await t.llamar('/api/catalogo?q=jeans&registrar=1')).status, 200);
    (t.env as any).EVENTOS = { writeDataPoint: () => { throw new Error('sin cuota'); } };
    assert.equal((await t.llamar('/api/catalogo?q=jeans&registrar=1')).status, 200);
  } finally { t.db.close(); }
});

/* ---------- /api/vender ---------- */

test('#1094 /api/vender: registra con registrar=1 en la primera página, con «0_parcial» si quedaban piezas por revisar; los canjes no', async () => {
  const t = tienda();
  try {
    const puntos = conEventos(t);
    pieza(t, { nombre: 'Blusa' });
    const pedir = (q: string) => t.pedir(`/api/vender?${q}`, undefined, 'GET');
    assert.equal((await pedir('q=blusa')).status, 200);
    assert.equal(busquedas(puntos).length, 0, 'sin registrar=1 no se registra (canjes por código, recargas, paginar)');
    assert.equal((await pedir('q=blusa&registrar=1')).status, 200);
    assert.equal((await pedir('q=nada&registrar=1')).status, 200);
    assert.deepEqual(busquedas(puntos).map((p) => p.blobs), [
      ['busqueda', 'vender', 'texto', 'blusa', '1-5'],
      ['busqueda', 'vender', 'texto', 'nada', '0'],
    ]);
    // #1095: con resultado cuenta aunque la pantalla diga encadenar=1 (solo se salta el tramo vacío que tiene siguiente).
    await pedir('q=blusa&registrar=1&encadenar=1');
    assert.deepEqual(busquedas(puntos).at(-1)!.blobs, ['busqueda', 'vender', 'texto', 'blusa', '1-5']);
    assert.equal(busquedas(puntos).length, 3);
    // Más de 240 candidatas sin coincidencia: cero encontradas pero quedaba catálogo por revisar.
    for (let i = 0; i < 250; i++) pieza(t, { nombre: `Taza ${i}` });
    const r = await pedir('q=jirafa&registrar=1');
    assert.notEqual(r.cuerpo.siguiente, null);
    assert.deepEqual(busquedas(puntos).at(-1)!.blobs, ['busqueda', 'vender', 'texto', 'jirafa', '0_parcial']);
    // «Ver más» y «Anterior» no mandan registrar=1 (ver la guarda de fuente más abajo): con cursor y sin él, nada.
    const antes = puntos.length;
    await pedir(`q=jirafa&cursor=${encodeURIComponent(r.cuerpo.siguiente)}`);
    assert.equal(puntos.length, antes);
    // #1095: la pantalla encadena tramos vacíos con registrar=1 en todos y encadenar=1 en los que seguirá pidiendo si vienen vacíos:
    // esos no cuentan; el último (sin encadenar, o con resultado) sí, una sola vez, con su propio resultado.
    await pedir('q=jirafa&registrar=1&encadenar=1');
    assert.equal(puntos.length, antes, 'vacío con siguiente y encadenar=1: la pantalla seguirá, no se cuenta');
    await pedir('q=jirafa&registrar=1');   // el último de una cadena que llegó al tope: sin encadenar, cuenta lo que haya (arriba: «0_parcial»)
    assert.equal(puntos.length, antes + 1);
    await pedir(`q=jirafa&registrar=1&encadenar=1&cursor=${encodeURIComponent(r.cuerpo.siguiente)}`);   // cola del catálogo: sin siguiente, cero de verdad
    assert.deepEqual(busquedas(puntos).at(-1)!.blobs, ['busqueda', 'vender', 'texto', 'jirafa', '0']);
    assert.equal(puntos.length, antes + 2);
    // Un código escrito se registra como tipo, sin el valor.
    await pedir('q=ED-000501&registrar=1');
    assert.deepEqual(busquedas(puntos).at(-1)!.blobs.slice(0, 4), ['busqueda', 'vender', 'codigo', '']);
    // Sin binding, responde igual.
    (t.env as any).EVENTOS = undefined;
    assert.equal((await pedir('q=blusa&registrar=1')).status, 200);
  } finally { t.db.close(); }
});

/* ---------- asistente ---------- */

test('#1094 asistente: registra el q que recibe buscarProductos y cuántas devolvió; sin q, nada', async () => {
  const t = tienda();
  try {
    t.env.ASISTENTE_TOKEN = 'token-de-prueba-largo-0123456789';
    const puntos = conEventos(t);
    t.db.prepare(`insert into productos (id, codigo, nombre, precio_lista, precio, estado_fisico, estado_analisis, stock, categoria, foto_key, semana_ingreso, creado_en, actualizado_en)
      values (?, 'ED-000777', 'Camisa polo', 100, 100, 'nuevo', 'listo', 1, 'ropa', '', 'S41', '', '')`).run(crypto.randomUUID());
    const buscar = (q: string) => t.pedir(`/api/asistente/productos${q}`, undefined, 'GET', { 'x-asistente-token': 'token-de-prueba-largo-0123456789' });
    assert.equal((await buscar('?q=camisa')).status, 200);
    assert.equal((await buscar('?q=sombrero')).status, 200);
    assert.equal((await buscar('?categoria=ropa')).status, 200);
    assert.equal((await buscar('?q=4441234567')).status, 200);
    assert.deepEqual(busquedas(puntos).map((p) => p.blobs), [
      ['busqueda', 'asistente', 'texto', 'camisa', '1-5'],
      ['busqueda', 'asistente', 'texto', 'sombrero', '0'],
      ['busqueda', 'asistente', 'codigo', '', '0'],
    ]);
    t.env.EVENTOS = undefined;
    assert.equal((await buscar('?q=camisa')).status, 200);
  } finally { t.db.close(); }
});

/* ---------- POST /api/busqueda ---------- */

test('#1094 POST /api/busqueda: valida, responde 204 y respeta los permisos de cada pantalla', async () => {
  const t = tienda();
  try {
    const puntos = conEventos(t);
    cuenta(t, 'cap@prueba.mx', 'capturista');
    cuenta(t, 'fep@prueba.mx', 'finanzas');
    cuenta(t, 'caja@prueba.mx', 'cajero');
    cuenta(t, 'compu@prueba.mx', 'computadora');
    cuenta(t, 'rev@prueba.mx', 'revendedora');
    cuenta(t, 'entrena@prueba.mx', 'entrenamiento,capturista');
    const aviso = { superficie: 'inventario', q: 'Pantalón', encontrados: 0, agotada: true };
    const como = (correo: string, cuerpo: unknown = aviso, metodo = 'POST') => { t.env.DEV_USUARIO = correo; return t.pedir('/api/busqueda', cuerpo, metodo); };

    const ok = await como(DUENO);
    assert.equal(ok.status, 204);
    assert.deepEqual(busquedas(puntos).map((p) => p.blobs), [['busqueda', 'inventario', 'texto', 'pantalon', '0']]);
    for (const superficie of ['inventario', 'pieza']) for (const correo of ['cap@prueba.mx', 'fep@prueba.mx'])
      assert.equal((await como(correo, { ...aviso, superficie })).status, 204, `${correo} ${superficie}`);
    // Mercado Libre es solo de gerencia, como su pantalla.
    assert.equal((await como(DUENO, { ...aviso, superficie: 'mercadolibre' })).status, 204);
    assert.equal((await como('cap@prueba.mx', { ...aviso, superficie: 'mercadolibre' })).status, 403);
    assert.equal(busquedas(puntos).length, 1 + 4 + 1);
    // Quien no usa esas pantallas, ni sesión de entrenamiento: nada se escribe.
    const antes = puntos.length;
    for (const correo of ['caja@prueba.mx', 'compu@prueba.mx', 'rev@prueba.mx', 'entrena@prueba.mx', 'nadie@prueba.mx'])
      assert.ok([401, 403].includes((await como(correo)).status), correo);
    assert.equal(puntos.length, antes);
    // Solo POST.
    t.env.DEV_USUARIO = DUENO;
    assert.equal((await t.pedir('/api/busqueda', undefined, 'GET')).status, 405);

    // Superficies que no se avisan desde el navegador, tipos y tamaño.
    t.env.DEV_USUARIO = DUENO;
    for (const malo of [{ ...aviso, superficie: 'sitio' }, { ...aviso, superficie: 'portal' }, { ...aviso, superficie: 'vender' }, { ...aviso, superficie: 'asistente' },
      { ...aviso, superficie: 'caja' }, { ...aviso, superficie: undefined }, { ...aviso, q: 7 }, { ...aviso, q: 'x'.repeat(81) }, { ...aviso, encontrados: -1 },
      { ...aviso, encontrados: 1.5 }, { ...aviso, encontrados: '3' }, { ...aviso, encontrados: 1e9 }, { ...aviso, agotada: 'si' }, { ...aviso, agotada: undefined },
      { ...aviso, relleno: 'x'.repeat(400) }, [aviso], 'hola', null])
      assert.equal((await t.pedir('/api/busqueda', malo)).status, 400, JSON.stringify(malo));
    assert.equal(puntos.length, antes);
    // Con @ o vacío responde 204 y no escribe (la misma regla del registro).
    assert.equal((await t.pedir('/api/busqueda', { ...aviso, q: 'ana@correo.com' })).status, 204);
    assert.equal((await t.pedir('/api/busqueda', { ...aviso, q: '' })).status, 204);
    assert.equal(puntos.length, antes);
    // Sin el binding, igual.
    (t.env as any).EVENTOS = undefined;
    assert.equal((await t.pedir('/api/busqueda', aviso)).status, 204);
  } finally { t.db.close(); }
});

test('#1094 /api/busqueda: reglas de permiso y hosts cerrados por defecto', async () => {
  const roles: Rol[] = ['dueno', 'capturista', 'finanzas', 'cajero', 'computadora', 'revendedora', 'auxiliar', 'inversionista'];
  for (const rol of roles)
    assert.equal(puede({ correo: '', nombre: '', caja: '', activo: true, roles: [rol] }, permiso('/api/busqueda', 'POST')), ['dueno', 'capturista', 'finanzas'].includes(rol), rol);
  assert.equal(puede(null, permiso('/api/busqueda', 'POST')), false);
  // Host del celular (captura): puede avisar y bajar el helper; no lee nada de vuelta.
  assert.equal(permitidaParaVendedor('/api/busqueda', 'POST'), true);
  assert.equal(permitidaParaVendedor('/api/busqueda', 'GET'), false);
  assert.equal(permitidaParaVendedor('/registro-busqueda.js', 'GET'), true);
  // Host público del portal y de revendedoras: la ruta no existe.
  const t = tienda();
  try {
    t.env.HOST_PORTAL = 'caja.prueba';
    assert.equal((await t.pedir('/api/busqueda', { superficie: 'inventario', q: 'a b', encontrados: 0, agotada: true })).status, 404);
  } finally { t.db.close(); }
});

test('#1094 las rutas de datos de piezas y Mercado Libre no registran por sí solas (el navegador avisa)', async () => {
  const t = tienda();
  try {
    const puntos = conEventos(t);
    await t.pedir('/api/piezas?q=ventilador', undefined, 'GET');
    await t.pedir('/api/ml/piezas?q=ventilador', undefined, 'GET');
    await t.pedir('/api/piezas?q=ventilador&registrar=1', undefined, 'GET');
    assert.equal(busquedas(puntos).length, 0);
  } finally { t.db.close(); }
});

/* ---------- helper del navegador ---------- */

test('#1094 helper del navegador: una vez por intención, a los 1.5 s quieto o antes si se pide, nunca dos veces seguidas la misma', async (c) => {
  c.mock.timers.enable({ apis: ['setTimeout'] });
  const enviados: any[] = [];
  const original = globalThis.fetch;
  (globalThis as any).fetch = (ruta: string, init: any) => { enviados.push({ ruta, ...init, cuerpo: JSON.parse(init.body) }); return Promise.resolve(new Response(null, { status: 204 })); };
  try {
    const r = crearRegistroBusqueda('inventario');
    // Escribir «lev», «levi», «levis»: cada cambio suelta lo anterior y solo la última, tras 1.5 s, sale.
    r.anotar('lev', 3, true); c.mock.timers.tick(1000); r.cancelar();
    r.anotar('levi', 3, true); c.mock.timers.tick(1000); r.cancelar();
    r.anotar('levis', 2, true); c.mock.timers.tick(1499);
    assert.equal(enviados.length, 0);
    c.mock.timers.tick(1);
    assert.equal(enviados.length, 1);
    assert.deepEqual(enviados[0].cuerpo, { superficie: 'inventario', q: 'levis', encontrados: 2, agotada: true });
    assert.equal(enviados[0].ruta, '/api/busqueda');
    assert.equal(enviados[0].method, 'POST');
    // La misma consulta otra vez (otro filtro, otra recarga): no se repite.
    r.anotar('Levis', 2, true, true);
    assert.equal(enviados.length, 1);
    // Abrir un resultado manda lo anotado de una vez; sin nada anotado, no manda nada.
    r.anotar('jeans', 0, false); r.enviar(); r.enviar();
    assert.equal(enviados.length, 2);
    assert.deepEqual(enviados[1].cuerpo, { superficie: 'inventario', q: 'jeans', encontrados: 0, agotada: false });
    c.mock.timers.tick(5000);
    assert.equal(enviados.length, 2, 'el reloj de lo ya enviado no manda de nuevo');
    // Enter o escaneo: `ya`. Vacío no se manda. Si fetch falla, no rompe.
    r.anotar('   ', 0, true, true);
    (globalThis as any).fetch = () => { throw new Error('sin red'); };
    assert.doesNotThrow(() => r.anotar('falla', 1, true, true));
    assert.equal(enviados.length, 2);
  } finally { (globalThis as any).fetch = original; }
});

test('#1094 el portal y /vender mandan registrar=1 solo al enviar el buscador, y los demás cargan sin él', () => {
  const portal = readFileSync('public/catalogo-ficha.js', 'utf8');
  assert.equal(portal.match(/cargar\([^)]*true\)/g)!.filter((c) => c === 'cargar(true, true)').length, 1);   // un solo origen: el submit
  assert.match(portal, /searchForm\.addEventListener\('submit'[\s\S]*?cargar\(true, true\)/);
  assert.equal(portal.match(/set\('registrar'/g)!.length, 1);
  const vender = readFileSync('public/vender.html', 'utf8');
  assert.equal(vender.match(/registrarEnvio = true/g)!.length, 1);
  assert.match(vender, /\$\('filtros'\)\.addEventListener\('submit'[\s\S]*?registrarEnvio = true;\s*cargarPiezas\(\)/);
  assert.match(vender, /const registrar = registrarEnvio && !cursores\.at\(-1\);\s*registrarEnvio = false;/);   // solo la primera página, y se gasta en la primera carga
  assert.equal(vender.match(/params\.set\('registrar'/g)!.length, 1);
});

/* ---------- #1095: la misma palabra da lo mismo en todas las rutas ---------- */

const TOKEN_ASISTENTE = 'token-de-prueba-largo-0123456789';

test('#1095 «pantalon» y «Pantalón» dan lo mismo en /api/piezas, /api/vender, /api/ml/piezas y el asistente; las palabras van en cualquier orden', async () => {
  const t = tienda();
  try {
    t.env.ASISTENTE_TOKEN = TOKEN_ASISTENTE;
    const pantalon = pieza(t, { nombre: 'Pantalón de mezclilla', marca: 'Wrangler' });
    pieza(t, { nombre: 'Camisa', marca: 'Polo' });
    const codigos = (r: { cuerpo: Record<string, any> }, lista = 'piezas') => (r.cuerpo[lista] as any[]).map((p) => p.codigo ?? p.producto?.codigo);
    const rutas: [string, (q: string) => Promise<string[]>][] = [
      ['/api/piezas', async (q) => codigos(await t.pedir(`/api/piezas?q=${encodeURIComponent(q)}`, undefined, 'GET'))],
      ['/api/vender', async (q) => codigos(await t.pedir(`/api/vender?q=${encodeURIComponent(q)}`, undefined, 'GET'))],
      ['/api/ml/piezas', async (q) => codigos(await t.pedir(`/api/ml/piezas?q=${encodeURIComponent(q)}&filtro=todas`, undefined, 'GET'))],
      ['asistente', async (q) => (await t.pedir(`/api/asistente/productos?q=${encodeURIComponent(q)}`, undefined, 'GET', { 'x-asistente-token': TOKEN_ASISTENTE }))
        .cuerpo.productos.map((p: { nombre: string }) => p.nombre)],
    ];
    for (const [ruta, buscar] of rutas) {
      const esperado = ruta === 'asistente' ? ['Pantalón de mezclilla'] : [pantalon.codigo];
      for (const q of ['pantalon', 'Pantalón', 'PANTALON', 'mezclilla pantalon', 'pantalón mez']) assert.deepEqual(await buscar(q), esperado, `${ruta} «${q}»`);
      assert.deepEqual(await buscar('pantalon camisa'), [], `${ruta}: todas las palabras son obligatorias`);
    }
    // Solo apóstrofos: cero, no el catálogo entero (en las rutas con consulta de al menos 3 caracteres).
    for (const q of ["'''", "’’’"]) for (const [ruta, buscar] of rutas) assert.deepEqual(await buscar(q), [], `${ruta} «${q}»`);
  } finally { t.db.close(); }
});

test('#1095 /api/vender y el asistente buscan también en la marca', async () => {
  const t = tienda();
  try {
    t.env.ASISTENTE_TOKEN = TOKEN_ASISTENTE;
    const jeans = pieza(t, { nombre: 'Jeans', marca: "Levi's" });
    pieza(t, { nombre: 'Jeans', marca: 'Wrangler' });
    pieza(t, { nombre: 'Camisa', marca: 'Polo' });
    const vender = async (q: string) => (await t.pedir(`/api/vender?q=${encodeURIComponent(q)}`, undefined, 'GET')).cuerpo.piezas.map((p: any) => p.codigo);
    const asistente = async (q: string) => (await t.pedir(`/api/asistente/productos?q=${encodeURIComponent(q)}`, undefined, 'GET', { 'x-asistente-token': TOKEN_ASISTENTE }))
      .cuerpo.productos.length;
    assert.deepEqual(await vender('levis'), [jeans.codigo]);
    assert.deepEqual(await vender("jeans LEVI'S"), [jeans.codigo]);
    assert.deepEqual((await vender('jeans')).length, 2);
    assert.deepEqual(await vender('polo camisa'), [(await vender('camisa'))[0]]);
    assert.equal(await asistente('levis'), 1);
    assert.equal(await asistente('levis jeans'), 1);
    assert.equal(await asistente('jeans'), 2);
    assert.equal(await asistente('wrangler camisa'), 0);
  } finally { t.db.close(); }
});

test('#1095 asistente: primero donde más palabras coinciden enteras en nombre o marca; actualizado_en solo desempata; sin coincidencias, vacío', async () => {
  const t = tienda();
  try {
    t.env.ASISTENTE_TOKEN = TOKEN_ASISTENTE;
    const fecha = (p: { id: string }, dia: number) => t.db.prepare('update productos set actualizado_en = ? where id = ?').run(`2026-11-${String(dia).padStart(2, '0')}T10:00:00Z`, p.id);
    const buscar = async (q: string) => (await t.pedir(`/api/asistente/productos?q=${encodeURIComponent(q)}`, undefined, 'GET', { 'x-asistente-token': TOKEN_ASISTENTE }))
      .cuerpo.productos.map((p: { nombre: string }) => p.nombre);
    fecha(pieza(t, { nombre: 'Jeans', marca: "Levi's" }), 1);
    fecha(pieza(t, { nombre: 'Jeanshorts largos', marca: 'Levis' }), 20);   // «jeans» solo dentro de otra palabra
    fecha(pieza(t, { nombre: 'Jeans slim', marca: 'Wrangler' }), 10);
    fecha(pieza(t, { nombre: 'Chamarra de mezclilla', marca: 'Levis' }), 25);
    // Dos palabras enteras (nombre y marca) antes que una sola, aunque la de una sola sea más nueva.
    assert.deepEqual(await buscar('levis jeans'), ['Jeans', 'Jeanshorts largos']);
    // Mismo puntaje: la fecha desempata, más nueva primero; la palabra solo dentro de otra va al final aunque sea más nueva.
    assert.deepEqual(await buscar('jeans'), ['Jeans slim', 'Jeans', 'Jeanshorts largos']);
    assert.deepEqual(await buscar('levis'), ['Chamarra de mezclilla', 'Jeanshorts largos', 'Jeans']);
    // Sin coincidencias de todas las palabras, vacío; nunca parciales.
    assert.deepEqual(await buscar('levis zapatos'), []);
    assert.deepEqual(await buscar('chamarra jeans'), []);
    // Sin q, el orden de siempre: lo más reciente primero.
    assert.equal((await buscar(''))[0], 'Chamarra de mezclilla');
  } finally { t.db.close(); }
});

/* ---------- #1095: tramos vacíos encadenados en inventario (Buscar) y /vender ---------- */

import { runInNewContext } from 'node:vm';

class NodoFalso {
  value = ''; textContent = ''; hidden = false; disabled = false; className = ''; children: unknown[] = [];
  classList = { add() {}, remove() {} };
  append(...n: unknown[]) { this.children.push(...n); }
  replaceChildren(...n: unknown[]) { this.children = n; }
  setAttribute() {}
}
const nodos = () => { const m = new Map<string, NodoFalso>(); return { $: (id: string) => { if (!m.has(id)) m.set(id, new NodoFalso()); return m.get(id)!; } }; };
const pieza1 = { id: 'p1', codigo: 'ED-000900', nombre: 'Chamarra' };

function inventarioBuscar(responder: (url: string) => unknown) {
  const { $ } = nodos(), mensajes: string[] = [], avisos: unknown[][] = [], urls: string[] = [];
  const fuente = readFileSync('public/inventario.js', 'utf8');
  const codigo = fuente.slice(fuente.indexOf('const NEUTRO_BUSCAR'), fuente.indexOf('const problemas'));
  const api = runInNewContext(`let siguiente = null, consulta = '', generacion = 0, piezaActual = null, filtroTimer, cargando = false;
    ${codigo}\n({ buscar, estado: () => ({ siguiente, consulta, cargando }) })`, {
    $, URLSearchParams, clearTimeout() {}, navigator: { onLine: true }, document: { body: new NodoFalso() }, bloquear() {},
    mensaje: (t: string) => mensajes.push(t), resultado: (p: unknown) => p, ficha: { cerrar() {}, abrir: async () => {} },
    registro: { anotar: (...a: unknown[]) => avisos.push(a) },
    api: async (url: string) => { urls.push(url); return responder(url); },
  });
  return { $, api, mensajes, avisos, urls };
}

test('#1095 inventario Buscar: un tramo vacío con siguiente sigue solo hasta encontrar, con aviso y un solo registro con el resultado final', async () => {
  let n = 0;
  const ui = inventarioBuscar(() => ++n < 3 ? { piezas: [], siguiente: `2026-10-01~${n}` } : { piezas: [pieza1], siguiente: '2026-09-01~9' });
  ui.$('consulta').value = 'chamarra'; await ui.api.buscar();
  assert.equal(n, 3);
  assert.ok(ui.urls[1].includes('cursor=2026-10-01%7E1') && ui.urls[2].includes('cursor=2026-10-01%7E2'), ui.urls.join(' '));
  assert.deepEqual(ui.mensajes.slice(0, 3), ['Buscando…', 'Buscando en piezas más antiguas…', 'Buscando en piezas más antiguas…']);
  assert.equal(ui.$('resultados').children.length, 1); assert.equal(ui.$('mas').hidden, false);
  assert.deepEqual(ui.avisos, [['chamarra', 1, false, false]]);
});

test('#1095 inventario Buscar: tope de 5 peticiones seguidas, no dice «no hay» si quedan piezas, y «Cargar más» sigue otros 5', async () => {
  let n = 0;
  const ui = inventarioBuscar(() => ++n === 8 ? { piezas: [pieza1], siguiente: null } : { piezas: [], siguiente: `2026-10-01~${n}` });
  ui.$('consulta').value = 'jirafa'; await ui.api.buscar();
  assert.equal(n, 5);
  assert.equal(ui.$('mas').hidden, false); assert.equal(ui.$('resultados').children.length, 0);
  assert.match(ui.mensajes.at(-1)!, /Aún quedan piezas más antiguas por revisar/);
  assert.deepEqual(ui.avisos, [['jirafa', 0, false, false]], 'el tope se registra como cero parcial, una vez');
  await ui.api.buscar(true);
  assert.equal(n, 8, 'otro tramo de hasta 5 peticiones desde el cursor');
  assert.equal(ui.$('resultados').children.length, 1); assert.equal(ui.$('mas').hidden, true);
  assert.equal(ui.avisos.length, 1, '«Cargar más» no vuelve a registrar');
});

test('#1095 inventario Buscar: agotado sin nada dice cero de verdad; una consulta nueva a media cadena corta la vieja', async () => {
  let n = 0;
  const vacia = inventarioBuscar(() => ({ piezas: [], siguiente: ++n < 3 ? `2026-10-01~${n}` : null }));
  vacia.$('consulta').value = 'jirafa'; await vacia.api.buscar();
  assert.equal(n, 3); assert.equal(vacia.$('mas').hidden, true);
  assert.deepEqual(vacia.avisos, [['jirafa', 0, true, false]]);
  // La segunda búsqueda empieza mientras la primera espera su 2.ª respuesta: la primera no pide la 3.ª ni pinta ni registra.
  n = 0; let soltar: (c: unknown) => void = () => {};
  const ui = inventarioBuscar((url) => url.includes('q=vieja')
    ? (++n === 2 ? new Promise((ok) => { soltar = ok; }) : { piezas: [], siguiente: `2026-10-01~${n}` })
    : { piezas: [pieza1], siguiente: null });
  ui.$('consulta').value = 'vieja'; const vieja = ui.api.buscar();
  await new Promise(setImmediate); await new Promise(setImmediate);
  ui.$('consulta').value = 'nueva'; await ui.api.buscar();
  soltar({ piezas: [], siguiente: '2026-10-01~2' }); await vieja;
  assert.equal(n, 2); assert.equal(ui.urls.filter((u) => u.includes('q=vieja')).length, 2);
  assert.deepEqual(ui.avisos, [['nueva', 1, true, false]]); assert.equal(ui.$('resultados').children.length, 1);
});

function venderCargar(responder: (url: string) => unknown, { registrarEnvio = false, cursores = [null] as (string | null)[], vistaPendiente = false } = {}) {
  const { $ } = nodos(), urls: string[] = [], avisosVistos: string[] = [];
  const fuente = readFileSync('public/vender.html', 'utf8');
  const codigo = fuente.slice(fuente.indexOf('async function cargarPiezas()'), fuente.indexOf("$('filtros').addEventListener('input'"));
  const api = runInNewContext(`const TOPE_TRAMOS = 5; let cancelarCadena = false, cargando = false, siguiente = null, piezas = [], baseDe = 'tienda';
    let consulta = new URLSearchParams({ q: 'jirafa' }), cursores = ${JSON.stringify(cursores)}, registrarEnvio = ${registrarEnvio}, vistaPendiente = ${vistaPendiente};
    ${codigo}\n({ cargarPiezas, cancelar: () => { cancelarCadena = true; }, estado: () => ({ siguiente, piezas, cursores, registrarEnvio }) })`, {
    $, URLSearchParams, api: async (url: string) => { urls.push(url); return responder(url); }, pintarTitulo() {}, listaAlDia() {}, sr() {}, cambiarVista() {},
    pintarPiezas() {}, conVista: () => false, mensaje: (e: Error) => e.message,
    decir: (id: string, t: string) => { $(id).textContent = t; avisosVistos.push(t); },
  });
  return { $, api, urls, avisosVistos };
}
const params = (url: string) => new URLSearchParams(url.split('?')[1]);

test('#1095 /vender: encadena tramos vacíos con el cursor de cada uno, sin tocar la pila de Anterior / Ver más', async () => {
  let n = 0;
  const ui = venderCargar(() => ++n < 4 ? { piezas: [], siguiente: `c${n}` } : { piezas: [{ id: 'a' }], siguiente: 'c9' });
  await ui.api.cargarPiezas();
  assert.equal(n, 4);
  assert.deepEqual(ui.urls.map((u) => params(u).get('cursor')), [null, 'c1', 'c2', 'c3']);
  assert.ok(ui.urls.every((u) => !params(u).has('registrar') && !params(u).has('encadenar')), 'sin registrar no se manda nada de medición');
  const e = ui.api.estado();
  assert.deepEqual([...e.cursores], [null], 'la pila de páginas no se toca'); assert.equal(e.siguiente, 'c9');
  assert.equal(ui.$('aviso').textContent, '', 'el aviso de búsqueda se quita al terminar');
  assert.equal(ui.avisosVistos[0], 'Buscando en piezas más antiguas…');
  assert.equal(ui.$('siguiente').disabled, false); assert.equal(ui.$('anterior').disabled, true);
});

test('#1095 /vender: tope de 5 peticiones y deja «Ver más piezas» para seguir; con resultado o agotado no sigue', async () => {
  let n = 0;
  const ui = venderCargar(() => { n++; return { piezas: [], siguiente: `c${n}` }; });
  await ui.api.cargarPiezas();
  assert.equal(n, 5); assert.equal(ui.api.estado().siguiente, 'c5'); assert.equal(ui.$('siguiente').disabled, false);
  n = 0; const agotada = venderCargar(() => { n++; return { piezas: [], siguiente: null }; });
  await agotada.api.cargarPiezas(); assert.equal(n, 1); assert.equal(agotada.$('siguiente').disabled, true);
  n = 0; const hay = venderCargar(() => { n++; return { piezas: [{ id: 'a' }], siguiente: 'c1' }; });
  await hay.api.cargarPiezas(); assert.equal(n, 1);
  // «Ver más piezas» (cursor ya en la pila) también encadena, con cursor propio por tramo.
  n = 0; const mas = venderCargar(() => ++n < 3 ? { piezas: [], siguiente: `d${n}` } : { piezas: [{ id: 'b' }], siguiente: null }, { cursores: [null, 'c5'] });
  await mas.api.cargarPiezas();
  assert.deepEqual(mas.urls.map((u) => params(u).get('cursor')), ['c5', 'd1', 'd2']);
  assert.deepEqual([...mas.api.estado().cursores], [null, 'c5']);
});

test('#1095 /vender: cambiar un filtro o la vista a media cadena la corta', async () => {
  let n = 0; let ui: ReturnType<typeof venderCargar>;
  ui = venderCargar(() => { if (++n === 2) ui.api.cancelar(); return { piezas: [], siguiente: `c${n}` }; });
  await ui.api.cargarPiezas();
  assert.equal(n, 2, 'termina el tramo en vuelo y no pide otro');
  let m = 0;
  const vista = venderCargar(() => { m++; return { piezas: [], siguiente: `c${m}` }; }, { vistaPendiente: true });
  await vista.api.cargarPiezas(); assert.equal(m, 1);
});

test('#1095 /vender: la búsqueda enviada manda registrar=1 en todos los tramos y encadenar=1 en los 4 primeros; el servidor cuenta solo el último', async () => {
  let n = 0;
  const ui = venderCargar(() => { n++; return { piezas: [], siguiente: `c${n}` }; }, { registrarEnvio: true });
  await ui.api.cargarPiezas();
  assert.equal(n, 5);
  assert.deepEqual(ui.urls.map((u) => [params(u).get('registrar'), params(u).get('encadenar')]), [['1', '1'], ['1', '1'], ['1', '1'], ['1', '1'], ['1', null]]);
  assert.equal(ui.api.estado().registrarEnvio, false, 'se gasta en la primera carga');
  n = 0; const corta = venderCargar(() => ++n < 2 ? { piezas: [], siguiente: 'c1' } : { piezas: [{ id: 'a' }], siguiente: null }, { registrarEnvio: true });
  await corta.api.cargarPiezas();
  assert.deepEqual(corta.urls.map((u) => [params(u).get('registrar'), params(u).get('encadenar')]), [['1', '1'], ['1', '1']]);
  // Con cursor en la pila («Ver más» / «Anterior») nunca se mide.
  const ver = venderCargar(() => ({ piezas: [], siguiente: null }), { registrarEnvio: true, cursores: [null, 'c1'] });
  await ver.api.cargarPiezas(); assert.ok(!params(ver.urls[0]).has('registrar'));
});

/* ---------- #1289: la descripción aprobada también se busca ---------- */

test('#1289 catálogo, /vender y asistente encuentran por la descripción y los datos aprobados, nunca por un borrador; /inventario sigue igual', async () => {
  const t = tienda();
  try {
    t.env.ASISTENTE_TOKEN = TOKEN_ASISTENTE;
    const sarten = pieza(t, { nombre: 'Sartén', marca: 'Lodge', categoria: 'hogar' });
    const olla = pieza(t, { nombre: 'Olla', marca: 'Cinsa', categoria: 'hogar' });
    const sin = pieza(t, { nombre: 'Vaso', marca: 'Ozark', categoria: 'hogar' });
    const texto = (p: { id: string }, descripcion: string, datos: string, estado: string) => t.db.prepare(`update productos set descripcion = ?, descripcion_estado = ?,
      caracteristicas = ?, caracteristicas_estado = ? where id = ?`).run(descripcion, estado, datos, estado, p.id);
    texto(sarten, 'Sirve para freír (tortillas) sobre la estufa.', '["Hierro fundido","Con asa"]', 'ia');
    texto(olla, 'Sirve para hervir cebolla.', '["Peltre"]', 'borrador');

    const asistente = async (q: string) => (await t.pedir(`/api/asistente/productos?q=${encodeURIComponent(q)}`, undefined, 'GET', { 'x-asistente-token': TOKEN_ASISTENTE }))
      .cuerpo.productos as Record<string, any>[];
    const vender = async (q: string) => (await t.pedir(`/api/vender?q=${encodeURIComponent(q)}`, undefined, 'GET')).cuerpo.piezas.map((p: any) => p.codigo);
    const catalogo = async (q: string) => {
      t.env.HOST_PORTAL = 'caja.prueba';
      const r = await t.pedir(`/api/catalogo?q=${encodeURIComponent(q)}`, undefined, 'GET');
      t.env.HOST_PORTAL = undefined as never;
      return r.cuerpo.piezas.map((p: any) => p.codigo);
    };
    for (const [ruta, buscar] of [['vender', vender], ['catalogo', catalogo], ['asistente', async (q: string) => (await asistente(q)).map((p) => p.nombre)]] as const) {
      const esperado = ruta === 'asistente' ? ['Sartén'] : [sarten.codigo];
      // Palabra de la descripción (también tras un signo), dato aprobado y mezcla con el nombre; sin acentos.
      for (const q of ['freir', 'tortillas', 'hierro', 'asa estufa', 'sarten freír']) assert.deepEqual(await buscar(q), esperado, `${ruta} «${q}»`);
      // Borrador: no cuenta. Y en la prosa solo desde el inicio de una palabra: «ortillas» no es «tortillas».
      for (const q of ['hervir', 'peltre', 'ortillas']) assert.deepEqual(await buscar(q), [], `${ruta} «${q}»`);
      // Sin descripción, como antes.
      assert.deepEqual(await buscar('ozar'), ruta === 'asistente' ? ['Vaso'] : [sin.codigo], ruta);
    }
    assert.deepEqual((await t.pedir('/api/piezas?q=hierro', undefined, 'GET')).cuerpo.piezas, []);

    // El asistente recibe lo aprobado y nada del borrador.
    const [s] = await asistente('sarten');
    assert.deepEqual([s.descripcion, s.datos], ['Sirve para freír (tortillas) sobre la estufa.', ['Hierro fundido', 'Con asa']]);
    const [o] = await asistente('olla');
    assert.deepEqual([o.nombre, 'descripcion' in o, 'datos' in o], ['Olla', false, false]);

    // Caben 5: la que coincide por nombre va antes que las que solo lo dicen en la descripción, aunque sean más nuevas.
    for (let i = 0; i < 5; i++) {
      const p = pieza(t, { nombre: `Base ${i}`, marca: 'X', categoria: 'hogar' });
      texto(p, 'Base para poner una olla.', '', 'persona');
      t.db.prepare("update productos set actualizado_en = '2026-12-01' where id = ?").run(p.id);
    }
    assert.equal((await asistente('olla'))[0].nombre, 'Olla');
  } finally { t.db.close(); }
});
