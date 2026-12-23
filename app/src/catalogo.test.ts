import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.ts';
import { tienda } from './prueba-d1.ts';

type Tienda = ReturnType<typeof tienda>;
const HOST = 'dolarones.prueba';

function publica() {
  const t = tienda();
  t.env.HOST_PORTAL = HOST;
  const llamar = (ruta: string, method = 'GET') =>
    worker.fetch!(new Request(`https://${HOST}${ruta}`, { method }) as never, t.env, t.ctx as never);
  return { ...t, llamar };
}

let n = 0;
/** Una pieza vendible salvo lo que se cambie. */
function pieza(t: Tienda, extra: Record<string, unknown> = {}): string {
  n++;
  const f = {
    id: `c${String(n).padStart(7, '0')}-1111-4111-8111-111111111111`, codigo: `ED-${String(n + 100).padStart(6, '0')}`,
    nombre: 'Jeans', marca: 'Levis', categoria: 'ropa', talla: null, precio: 25000, precio_lista: 0, estado_fisico: 'nuevo',
    estado_analisis: 'listo', destino: 'etiqueta', sin_inventario: 0, stock: 3, ...extra,
  } as Record<string, any>;
  f.foto_key = 'foto_key' in extra ? extra.foto_key : `fotos/${f.id}.jpg`;
  t.db.prepare(
    `insert into productos (id, codigo, nombre, marca, categoria, talla, precio, precio_lista, estado_fisico, estado_analisis, destino,
       sin_inventario, stock, foto_key, semana_ingreso, creado_en, actualizado_en)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'S40', ?, '')`,
  ).run(f.id, f.codigo, f.nombre, f.marca, f.categoria, f.talla, f.precio, f.precio_lista, f.estado_fisico, f.estado_analisis, f.destino,
    f.sin_inventario, f.stock, f.foto_key, f.creado_en ?? new Date(2026, 9, 1, 0, 0, n).toISOString());
  if (f.foto_key) (t.env.FOTOS as any).objetos.set(f.foto_key, Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]).buffer);
  return f.codigo;
}

const leer = async (r: Response) => (await r.json()) as Record<string, any>;

test('catalogo: lista solo piezas vendibles, sin campos internos', async () => {
  const t = publica();
  try {
    const buena = pieza(t, { nombre: 'Buena' });
    pieza(t, { stock: 0 });
    pieza(t, { precio: 0 });
    pieza(t, { foto_key: '' });
    pieza(t, { estado_analisis: 'pendiente' });
    pieza(t, { codigo: 'XX0001' });
    pieza(t, { estado_fisico: 'danado' });
    pieza(t, { estado_fisico: 'liquidacion' });
    pieza(t, { sin_inventario: 1 });
    pieza(t, { destino: 'banda_ju49' });
    const r = await t.llamar('/api/catalogo');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(r.headers.get('cache-control'), 'public, max-age=300');
    const c = await leer(r);
    assert.equal(c.total, 1);
    assert.equal(c.pagina, 1);
    assert.equal(c.hay_mas, false);
    assert.deepEqual(c.piezas, [{
      codigo: buena, nombre: 'Buena', marca: 'Levis', categoria: 'ropa', talla: null, para: null, calzado: null, precio: 25000, precio_lista: 0,
      foto: `https://${HOST}/api/catalogo/foto/${buena}`,
      recorte: null,
      llegado_en: '2026-10-01', tiendas: ['Soledad'], ultima: false,
    }]);
    assert.ok(!('stock' in c.piezas[0]), 'la existencia no sale');
  } finally { t.db.close(); }
});

test('catalogo (Issue #671): ?codigo= devuelve exactamente esa pieza vendible, o ninguna', async () => {
  const t = publica();
  try {
    const una = pieza(t, { stock: 1 });
    const prefijo = pieza(t, { codigo: `${una}7` });   // q=${una} también coincidiría con esta
    const agotada = pieza(t, { stock: 0 });
    const { piezas } = await leer(await t.llamar(`/api/catalogo?codigo=${una}`));
    assert.equal(piezas.length, 1);
    assert.equal(piezas[0].codigo, una);
    assert.equal(piezas[0].ultima, true);
    assert.ok(!('stock' in piezas[0]));
    const r = await t.llamar(`/api/catalogo?codigo=${prefijo}`);
    assert.equal(r.headers.get('cache-control'), 'public, max-age=300');
    assert.equal((await leer(r)).piezas[0].codigo, prefijo);
    assert.deepEqual((await leer(await t.llamar(`/api/catalogo?codigo=${agotada}`))).piezas, []);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?codigo=ED-999999'))).piezas, []);
    assert.equal((await t.llamar('/api/catalogo?codigo=xx')).status, 400);
    assert.equal((await t.llamar('/api/catalogo?codigo=')).status, 400);
  } finally { t.db.close(); }
});

test('catalogo: precio_lista solo si es mayor que el precio', async () => {
  const t = publica();
  try {
    const mayor = pieza(t, { precio: 10000, precio_lista: 19900 });
    const igual = pieza(t, { precio: 10000, precio_lista: 10000 });
    const menor = pieza(t, { precio: 10000, precio_lista: 500 });
    const { piezas } = await leer(await t.llamar('/api/catalogo'));
    const lista = (c: string) => piezas.find((p: any) => p.codigo === c).precio_lista;
    assert.equal(lista(mayor), 19900);
    assert.equal(lista(igual), 0);
    assert.equal(lista(menor), 0);
  } finally { t.db.close(); }
});

test('catalogo (Issue #646): ultima solo con stock 1, llegado_en solo el dia y nunca la existencia', async () => {
  const t = publica();
  try {
    const una = pieza(t, { stock: 1 });
    const dos = pieza(t, { stock: 2 });
    const { piezas } = await leer(await t.llamar('/api/catalogo'));
    const de = (c: string) => piezas.find((p: any) => p.codigo === c);
    assert.equal(de(una).ultima, true);
    assert.equal(de(dos).ultima, false);
    for (const p of piezas) {
      assert.match(p.llegado_en, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(!('stock' in p) && !('cantidad' in p) && !('creado_en' in p));
    }
    // destacados: ambos ordenes traen llegado_en sin existencia; ultima sigue solo en ?orden=precio.
    const porVentas = (await leer(await t.llamar('/api/catalogo/destacados'))).piezas;
    const porPrecio = (await leer(await t.llamar('/api/catalogo/destacados?orden=precio'))).piezas;
    for (const p of [...porVentas, ...porPrecio]) {
      assert.match(p.llegado_en, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(!('stock' in p) && !('creado_en' in p));
    }
    assert.ok(porVentas.every((p: any) => !('ultima' in p)));
    assert.equal(porPrecio.find((p: any) => p.codigo === una).ultima, true);
    assert.equal(porPrecio.find((p: any) => p.codigo === dos).ultima, false);
  } finally { t.db.close(); }
});

test('catalogo: publica el recorte solo cuando listo y protege la ruta con CORS y vendibilidad', async () => {
  const t = publica();
  try {
    const buena = pieza(t, { nombre: 'Con recorte' });
    const id = t.db.prepare('select id from productos where codigo=?').get(buena)!.id;
    t.db.prepare("update productos set recorte_estado='listo',recorte_revision='ok' where id=?").run(id);
    (t.env.FOTOS as any).objetos.set(`recortes/${id}.webp`, new Uint8Array([1]).buffer);
    const listado = await leer(await t.llamar('/api/catalogo'));
    assert.match(listado.piezas.find((p: any) => p.codigo === buena).recorte, /\/api\/catalogo\/recorte\//);
    const r = await t.llamar(`/api/catalogo/recorte/${buena}`);
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/webp');
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://eldolaron.com');
    assert.equal((await t.llamar('/api/catalogo/recorte/ED-999999')).status, 404);
    assert.equal((await t.llamar('/api/catalogo/recorte/ED-999999', 'OPTIONS')).status, 204);
  } finally { t.db.close(); }
});

test('catalogo: filtro por categoria y 400 si no existe o la pagina es invalida', async () => {
  const t = publica();
  try {
    pieza(t, { categoria: 'ropa' });
    const hogar = pieza(t, { categoria: 'hogar' });
    const c = await leer(await t.llamar('/api/catalogo?categoria=hogar'));
    assert.deepEqual(c.piezas.map((p: any) => p.codigo), [hogar]);
    assert.equal(c.total, 1);
    for (const mala of ['categoria=zapatos', 'categoria=', 'pagina=0', 'pagina=-1', 'pagina=abc', 'pagina=1.5', 'pagina=' + '9'.repeat(30)]) {
      assert.equal((await t.llamar(`/api/catalogo?${mala}`)).status, 400, mala);
    }
  } finally { t.db.close(); }
});

test('catalogo: 24 por pagina, mas nuevas primero', async () => {
  const t = publica();
  try {
    const codigos = Array.from({ length: 25 }, () => pieza(t));
    const p1 = await leer(await t.llamar('/api/catalogo'));
    assert.equal(p1.piezas.length, 24);
    assert.equal(p1.hay_mas, true);
    assert.equal(p1.total, 25);
    assert.equal(p1.piezas[0].codigo, codigos[24]);
    const p2 = await leer(await t.llamar('/api/catalogo?pagina=2'));
    assert.deepEqual(p2.piezas.map((p: any) => p.codigo), [codigos[0]]);
    assert.equal(p2.hay_mas, false);
    assert.equal(p2.pagina, 2);
    const p3 = await leer(await t.llamar('/api/catalogo?pagina=3'));
    assert.deepEqual(p3.piezas, []);
    assert.equal(p3.total, 25);
  } finally { t.db.close(); }
});

test('catalogo: CORS solo para eldolaron.com, OPTIONS 204 y otros metodos 405', async () => {
  const t = publica();
  try {
    pieza(t);
    const r = await t.llamar('/api/catalogo');
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://eldolaron.com');
    const o = await t.llamar('/api/catalogo', 'OPTIONS');
    assert.equal(o.status, 204);
    assert.equal(o.headers.get('access-control-allow-origin'), 'https://eldolaron.com');
    assert.match(o.headers.get('access-control-allow-methods') ?? '', /GET/);
    assert.equal((await t.llamar('/api/catalogo/foto/ED-000001', 'OPTIONS')).status, 204);
    assert.equal((await t.llamar('/api/catalogo', 'POST')).status, 405);
    assert.equal((await t.llamar('/api/catalogo/foto/ED-000001', 'DELETE')).status, 405);
  } finally { t.db.close(); }
});

test('catalogo: foto solo de piezas vendibles', async () => {
  const t = publica();
  try {
    const buena = pieza(t);
    const r = await t.llamar(`/api/catalogo/foto/${buena}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/jpeg');
    assert.equal(r.headers.get('cache-control'), 'public, max-age=86400');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('content-security-policy'), 'sandbox');   // #1161 (SEG-05)
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [0xff, 0xd8, 0xff, 0xd9]);
    for (const extra of [{ stock: 0 }, { precio: 0 }, { estado_analisis: 'pendiente' }, { estado_fisico: 'danado' }, { estado_fisico: 'liquidacion' }, { sin_inventario: 1 }]) {
      assert.equal((await t.llamar(`/api/catalogo/foto/${pieza(t, extra)}`)).status, 404, JSON.stringify(extra));
    }
    // Pieza vendible cuya foto ya no esta en R2.
    const huerfana = pieza(t);
    (t.env.FOTOS as any).objetos.clear();
    assert.equal((await t.llamar(`/api/catalogo/foto/${huerfana}`)).status, 404);
    for (const mala of ['ED-999999', 'ED-', 'ED-1234567890123', 'ed-000101', 'XX0001', '..%2Fx', 'ED-1/x']) {
      assert.equal((await t.llamar(`/api/catalogo/foto/${mala}`)).status, 404, mala);
    }
  } finally { t.db.close(); }
});

test('catalogo: el host publico no abre rutas del personal', async () => {
  const t = publica();
  try {
    for (const ruta of ['/api/productos', '/caja', '/admin', '/api/yo', '/api/foto/a1111111-1111-4111-8111-111111111111', '/api/catalogo/otra']) {
      assert.equal((await t.llamar(ruta)).status, 404, ruta);
    }
  } finally { t.db.close(); }
});

test('catalogo destacados: mas vendido en 14 dias y vendible primero; completa con lo mas nuevo', async () => {
  const t = publica();
  try {
    pieza(t, { nombre: 'Vieja' });
    const hot = pieza(t, { nombre: 'Hot' });
    const tibia = pieza(t, { nombre: 'Tibia' });
    const cancelada = pieza(t, { nombre: 'Cancelada' });
    const agotada = pieza(t, { nombre: 'Agotada', stock: 0 });
    const antigua = pieza(t, { nombre: 'Antigua' });
    pieza(t, { nombre: 'Nueva' });
    const hoy = new Date().toISOString();
    const mes = new Date(Date.now() - 30 * 86_400_000).toISOString();
    let v = 0;
    const venta = (codigo: string, cantidad: number, creado: string, canc = 0) => {
      const id = `v${++v}`;
      t.db.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, cancelada)
        values (?, 100, 'efectivo', 100, 0, ?, ?, ?)`).run(id, creado, creado, canc);
      t.db.prepare('insert into venta_lineas (venta_id, codigo, nombre, precio, cantidad) values (?, ?, ?, 100, ?)').run(id, codigo, 'x', cantidad);
    };
    venta(hot, 3, hoy);
    venta(tibia, 1, hoy);
    venta(cancelada, 9, hoy, 1);
    venta(agotada, 9, hoy);
    venta(antigua, 9, mes);
    const r = await t.llamar('/api/catalogo/destacados');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://eldolaron.com');
    const nombres = (await leer(r)).piezas.map((p: any) => p.nombre);
    assert.deepEqual(nombres, ['Hot', 'Tibia', 'Nueva', 'Antigua', 'Cancelada', 'Vieja']);
    assert.ok(!nombres.includes('Agotada'));
  } finally { t.db.close(); }
});

test('catalogo destacados ?orden=precio (Issue #339): lo de mayor precio que sigue a la venta', async () => {
  const t = publica();
  try {
    pieza(t, { nombre: 'Barata', precio: 5000 });
    pieza(t, { nombre: 'Cara', precio: 150000, categoria: 'mascotas', stock: 1 });
    pieza(t, { nombre: 'Agotada', precio: 900000, stock: 0 });
    pieza(t, { nombre: 'Media', precio: 99900 });
    const r = await t.llamar('/api/catalogo/destacados?orden=precio');
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://eldolaron.com');
    const piezas = (await leer(r)).piezas;
    assert.deepEqual(piezas.map((p: any) => p.nombre), ['Cara', 'Media', 'Barata']);
    // Solo la marca de última pieza; la existencia no sale.
    assert.deepEqual(piezas.map((p: any) => p.ultima), [true, false, false]);
    assert.ok(piezas.every((p: any) => !('stock' in p)));
  } finally { t.db.close(); }
});

test('catalogo (Issue #220): nombre interno o sin foto o sin precio no sale en lista ni en destacados', async () => {
  const t = publica();
  try {
    const buena = pieza(t, { nombre: 'Blusa floreada' });
    const tarjeta = pieza(t, { nombre: 'Tarjeta regalo PlayStation Store $100' });
    pieza(t, { nombre: 'DAMA 150 12' });
    pieza(t, { nombre: 'Sin foto', foto_key: '' });
    pieza(t, { nombre: 'Sin precio', precio: 0 });
    const lista = await leer(await t.llamar('/api/catalogo'));
    assert.deepEqual(lista.piezas.map((p: any) => p.codigo).sort(), [buena, tarjeta].sort());
    assert.equal(lista.total, 2);
    const dest = await leer(await t.llamar('/api/catalogo/destacados'));
    assert.deepEqual(dest.piezas.map((p: any) => p.codigo).sort(), [buena, tarjeta].sort());
  } finally { t.db.close(); }
});

test('catalogo (Issue #220): revision solo para el personal, con los motivos', async () => {
  const t = tienda();
  const personal = (ruta: string) => worker.fetch!(new Request(`https://personal.prueba${ruta}`) as never, t.env, t.ctx as never);
  try {
    const bien = pieza(t, { nombre: 'Blusa' });
    const banda = pieza(t, { nombre: 'DAMA 150 12' });
    const sinFoto = pieza(t, { nombre: 'Gorra', foto_key: '' });
    const sinPrecio = pieza(t, { nombre: 'Cinto', precio: 0 });
    const todo = pieza(t, { nombre: 'CAJA 9', precio: 0, foto_key: '' });
    pieza(t, { nombre: 'Agotada', stock: 0 });
    const r = await personal('/api/catalogo/revision');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const { piezas } = await leer(r);
    const motivos = Object.fromEntries(piezas.map((p: any) => [p.codigo, p.motivos]));
    assert.deepEqual(Object.keys(motivos).sort(), [banda, sinFoto, sinPrecio, todo].sort());
    assert.ok(!(bien in motivos));
    assert.deepEqual(motivos[banda], ['nombre_interno']);
    assert.deepEqual(motivos[sinFoto], ['sin_foto']);
    assert.deepEqual(motivos[sinPrecio], ['sin_precio']);
    assert.deepEqual(motivos[todo], ['sin_foto', 'sin_precio', 'nombre_interno']);
    assert.equal(piezas.find((p: any) => p.codigo === banda).nombre, 'DAMA 150 12');
    assert.equal(piezas.find((p: any) => p.codigo === banda).id.length, 36);
  } finally { t.db.close(); }
});

test('catalogo (Issue #220): revision no existe en el host publico', async () => {
  const t = publica();
  try {
    pieza(t, { nombre: 'DAMA 150 12' });
    assert.equal((await t.llamar('/api/catalogo/revision')).status, 404);
  } finally { t.db.close(); }
});

test('catalogo: una pieza sin nombre no sale en el sitio, y la revision lo dice', async () => {
  const t = publica();
  const personal = (ruta: string) => worker.fetch!(new Request(`https://personal.prueba${ruta}`) as never, t.env, t.ctx as never);
  try {
    const buena = pieza(t, { nombre: 'Blusa' });
    const sinNombre = pieza(t, { nombre: '   ' });   // la IA a veces devuelve el nombre vacio
    const lista = await leer(await t.llamar('/api/catalogo'));
    assert.deepEqual(lista.piezas.map((p: any) => p.codigo), [buena]);
    const { piezas } = await leer(await personal('/api/catalogo/revision'));
    assert.deepEqual(piezas.find((p: any) => p.codigo === sinNombre)?.motivos, ['sin_nombre']);
  } finally { t.db.close(); }
});

test('catalogo (Issue #241): nombre interno en minusculas o con $ tampoco sale; un nombre normal si', async () => {
  const t = publica();
  try {
    const buena = pieza(t, { nombre: 'Tarjeta regalo PlayStation Store $100' });
    const jeans = pieza(t, { nombre: "Jeans Levi's 501 Hombre" });
    for (const nombre of ['dama 50', 'Dama 150 12', 'Juguetes $49', '  caballero 80  ']) pieza(t, { nombre });
    const lista = await leer(await t.llamar('/api/catalogo'));
    assert.deepEqual(lista.piezas.map((p: any) => p.codigo).sort(), [buena, jeans].sort());
  } finally { t.db.close(); }
});

test('catalogo (Issue #241): con cursor, una venta entre paginas no se salta ninguna pieza', async () => {
  const t = publica();
  try {
    const codigos = Array.from({ length: 26 }, () => pieza(t));
    const p1 = await leer(await t.llamar('/api/catalogo'));
    assert.equal(p1.piezas.length, 24);
    assert.equal(typeof p1.siguiente, 'string');
    // Se vende la mas nueva (ya mostrada en la pagina 1).
    t.db.prepare('update productos set stock = 0 where codigo = ?').run(codigos[25]);
    const p2 = await leer(await t.llamar(`/api/catalogo?despues=${encodeURIComponent(p1.siguiente)}`));
    assert.deepEqual(p2.piezas.map((p: any) => p.codigo), [codigos[1], codigos[0]]);
    assert.equal(p2.hay_mas, false);
    assert.equal(p2.siguiente, null);
    // Con pagina (offset) se hubiera saltado codigos[1]: lo que el sitio hacia antes.
    const viejo = await leer(await t.llamar('/api/catalogo?pagina=2'));
    assert.deepEqual(viejo.piezas.map((p: any) => p.codigo), [codigos[0]]);
    for (const malo of ['x', 'sin-tilde', '2026~ED-1;drop', '~ED-1']) {
      assert.equal((await t.llamar(`/api/catalogo?despues=${encodeURIComponent(malo)}`)).status, 400, malo);
    }
  } finally { t.db.close(); }
});

test('la caja pide solo lo cambiado del catalogo, incluidas las piezas que salen de venta', async () => {
  const t = tienda();
  const PRODUCTO = 'a1111111-1111-4111-8111-111111111111';
  t.db.prepare(`update productos set actualizado_en = '2026-10-15T10:00:00.000Z' where id = ?`).run(PRODUCTO);
  const otra = crypto.randomUUID();
  t.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000002', 'Lampara', 0, 1, 'S41', '', '2026-10-15T12:00:00.000Z')`).run(otra);
  const r = await t.pedir('/api/catalogo?desde=2026-10-15T11:00:00.000Z', undefined, 'GET');
  assert.equal(r.status, 200);
  assert.ok(Date.parse(r.cuerpo.ahora));
  // Las bandas que siembra la migracion 066 tienen fecha de hoy: tambien llegan a la caja.
  const cambios = r.cuerpo.piezas.map((p: any) => [p.codigo, p.precio]);
  assert.deepEqual(cambios.filter(([c]: any) => !/^[A-Z]{1,2}\d+$/.test(c)), [['ED-000002', 0]]);
  assert.ok(cambios.some(([c]: any) => c === 'MN39'), 'la banda MN39 deberia viajar en el delta');
  assert.equal((await t.pedir('/api/catalogo?desde=ayer', undefined, 'GET')).status, 400);
  // Sin `desde`, la lista completa de siempre (la usan pedidos y la carga inicial de la caja).
  assert.ok(Array.isArray((await t.pedir('/api/catalogo', undefined, 'GET')).cuerpo));
});

test('catalogo (Issue #241): busqueda ?q= por nombre, marca, codigo o talla sin importar acentos y escapando comodines', async () => {
  const t = publica();
  try {
    const jabon = pieza(t, { nombre: 'Jabón corporal Dove', marca: 'Dove', categoria: 'belleza' });
    const nino = pieza(t, { nombre: 'Ropa', marca: '', categoria: 'ropa', talla: 'Niño 10 años / L' });
    const cien = pieza(t, { nombre: 'Jugo 100% manzana', marca: 'Tree Top', categoria: 'despensa' });
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?q=jabon'))).piezas.map((p: any) => p.codigo), [jabon]);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?q=DOVE'))).piezas.map((p: any) => p.codigo), [jabon]);
    assert.deepEqual((await leer(await t.llamar(`/api/catalogo?q=${jabon}`))).piezas.map((p: any) => p.codigo), [jabon]);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?q=nino+10'))).piezas.map((p: any) => p.codigo), [nino]);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?q=100%25'))).piezas.map((p: any) => p.codigo), [cien]);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?categoria=ropa&q=dove'))).piezas, []);
    assert.equal((await t.llamar('/api/catalogo?q=' + 'a'.repeat(81))).status, 400);
  } finally { t.db.close(); }
});

test('catalogo (#1095): palabras sueltas en cualquier orden, sin acentos ni apóstrofos; solo apóstrofos o símbolos no traen todo', async () => {
  const t = publica();
  try {
    const jeans = pieza(t, { nombre: 'Jeans', marca: "Levi's" });
    const camisa = pieza(t, { nombre: 'Camisa polo', marca: 'Ralph Lauren', talla: 'M' });
    const pantalon = pieza(t, { nombre: 'Pantalón de mezclilla', marca: 'Wrangler' });
    pieza(t, { nombre: 'Jugo 100% manzana', marca: 'Tree_Top' });
    const buscar = async (q: string) => (await leer(await t.llamar(`/api/catalogo?q=${encodeURIComponent(q)}`))).piezas.map((p: any) => p.codigo);
    // «levis jeans» encuentra nombre «Jeans» marca «Levi's» (la consulta ya no es una sola subcadena)
    for (const q of ['levis jeans', 'jeans levis', "Levi's jeans", 'LEVI’S  Jeans', 'levis', 'evi jea']) assert.deepEqual(await buscar(q), [jeans], q);
    // nombre, marca, código y talla a la vez, en cualquier orden
    assert.deepEqual(await buscar(`polo lauren ${camisa} m`), [camisa]);
    assert.deepEqual(await buscar('ralph camisa'), [camisa]);
    // todas son obligatorias
    assert.deepEqual(await buscar('levis camisa'), []);
    assert.deepEqual(await buscar('pantalon mezclilla'), [pantalon]);
    assert.deepEqual(await buscar('PANTALÓN wrangler'), [pantalon]);
    // % y _ son letras, no comodines; sin LIKE no hay límite de 50 bytes por patrón
    assert.equal((await buscar('100%')).length, 1);
    assert.equal((await buscar('tree_top')).length, 1);
    assert.deepEqual(await buscar('%%'), []);
    assert.deepEqual(await buscar('a_a'), []);
    // sin palabras (solo apóstrofos): cero, nunca el catálogo entero
    for (const q of ["'", "’’'", '` ´']) assert.deepEqual(await buscar(q), [], q);
    const total = (await leer(await t.llamar("/api/catalogo?q=%27"))).total;
    assert.equal(total, 0);
    // más de 8 palabras: solo cuentan las primeras 8
    assert.deepEqual(await buscar('jeans levis j e n s l v zzz'), [jeans]);
  } finally { t.db.close(); }
});

test('catalogo (#1095): ?sugerencias=1 devuelve 5 filas sin total, tallas ni count(*), valida el valor y nunca registra una búsqueda', async () => {
  const t = publica();
  try {
    const puntos: any[] = [];
    (t.env as any).EVENTOS = { writeDataPoint: (p: unknown) => puntos.push(p) };
    for (let i = 0; i < 8; i++) pieza(t, { nombre: 'Jeans', marca: "Levi's", talla: 'M' });
    pieza(t, { nombre: 'Camisa', marca: 'Polo' });
    const sqls: string[] = [];
    const preparar = t.env.DB.prepare.bind(t.env.DB);
    t.env.DB.prepare = (sql: string) => { sqls.push(sql); return preparar(sql); };
    const r = await t.llamar('/api/catalogo?q=levis+jeans&sugerencias=1&tallas=1&registrar=1&pagina=2');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'public, max-age=300');
    const c = await leer(r);
    assert.deepEqual(Object.keys(c), ['piezas']);
    assert.equal(c.piezas.length, 5);
    assert.ok(c.piezas.every((p: any) => p.nombre === 'Jeans' && p.marca === "Levi's"));
    const consulta = sqls.filter((s) => s.includes('from productos p'));
    assert.equal(consulta.length, 1, 'una sola lectura');
    assert.ok(!/count\(|distinct/i.test(consulta[0]) && /limit \?/.test(consulta[0]) && !/offset/.test(consulta[0]), consulta[0]);
    assert.equal(puntos.filter((p) => p.indexes[0] === 'busqueda').length, 0, 'sugerir no es buscar');
    assert.deepEqual(Object.keys(c.piezas[0]).sort(), Object.keys((await leer(await t.llamar('/api/catalogo?q=levis'))).piezas[0]).sort(), 'la misma forma de pieza');
    // Sin q, también 5; con pocas coincidencias, las que haya.
    assert.equal((await leer(await t.llamar('/api/catalogo?sugerencias=1'))).piezas.length, 5);
    assert.equal((await leer(await t.llamar('/api/catalogo?q=polo&sugerencias=1'))).piezas.length, 1);
    assert.deepEqual((await leer(await t.llamar("/api/catalogo?q=%27&sugerencias=1"))).piezas, []);
    for (const v of ['0', '2', 'true', '']) assert.equal((await t.llamar(`/api/catalogo?q=jeans&sugerencias=${v}`)).status, 400, v);
    // El resto de la ruta sigue igual: total y tallas solo en la búsqueda completa.
    const completa = await leer(await t.llamar('/api/catalogo?q=jeans&tallas=1'));
    assert.equal(completa.total, 8);
    assert.deepEqual(completa.tallas, ['M']);
  } finally { t.db.close(); }
});

test('catalogo (Issue #526): ?recorte=1 lista solo piezas con recorte listo y revisado, con total, q y cursor', async () => {
  const t = publica();
  try {
    const con = (codigo: string, estado: string | null, revision: string | null) =>
      t.db.prepare('update productos set recorte_estado = ?, recorte_revision = ? where codigo = ?').run(estado, revision, codigo);
    const buena = pieza(t, { nombre: 'Chamarra' });
    const sinRevisar = pieza(t, { nombre: 'Gorra' });
    const sinRecorte = pieza(t, { nombre: 'Bota' });
    con(buena, 'listo', 'ok');
    con(sinRevisar, 'listo', 'pendiente');
    const filtrado = await leer(await t.llamar('/api/catalogo?recorte=1'));
    assert.deepEqual(filtrado.piezas.map((p: any) => p.codigo), [buena]);
    assert.equal(filtrado.total, 1);
    assert.match(filtrado.piezas[0].recorte, /\/api\/catalogo\/recorte\//);
    for (const q of ['', '?recorte=0', '?recorte=', '?recorte=si']) {
      const todo = await leer(await t.llamar(`/api/catalogo${q}`));
      assert.deepEqual(todo.piezas.map((p: any) => p.codigo).sort(), [buena, sinRevisar, sinRecorte].sort(), q);
      assert.equal(todo.total, 3, q);
    }
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?recorte=1&q=chamarra'))).piezas.map((p: any) => p.codigo), [buena]);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?recorte=1&q=gorra'))).piezas, []);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?recorte=1&categoria=hogar'))).piezas, []);
    // Cursor: POR_PAGINA es 24, asi que 25 con recorte pagina; las sin recorte no cuentan.
    const mas = Array.from({ length: 24 }, () => pieza(t));
    for (const c of mas) con(c, 'listo', 'ok');
    const p1 = await leer(await t.llamar('/api/catalogo?recorte=1'));
    assert.equal(p1.piezas.length, 24);
    assert.equal(p1.total, 25);
    assert.equal(p1.hay_mas, true);
    const p2 = await leer(await t.llamar(`/api/catalogo?recorte=1&despues=${encodeURIComponent(p1.siguiente)}`));
    assert.deepEqual(p2.piezas.map((p: any) => p.codigo), [buena]);
    assert.equal(p2.hay_mas, false);
    assert.equal(p2.siguiente, null);
  } finally { t.db.close(); }
});

test('catalogo (Issue #651): POST /evento escribe solo evento, codigo y origen y responde 204', async () => {
  const t = publica();
  try {
    const puntos: any[] = [];
    (t.env as any).EVENTOS = { writeDataPoint: (p: unknown) => puntos.push(p) };
    const enviar = (cuerpo: string, ruta = '/api/catalogo/evento', host = HOST, method = 'POST') =>
      worker.fetch!(new Request(`https://${host}${ruta}`, { method, ...(method === 'POST' ? { body: cuerpo } : {}),
        headers: { 'content-type': 'text/plain;charset=UTF-8', 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'x', cookie: 'a=b' } }) as never, t.env, t.ctx as never);
    const bueno = JSON.stringify({ evento: 'lo_quiero', codigo: 'ED-000123', origen: 'sitio' });
    const r = await enviar(bueno);
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://eldolaron.com');
    assert.deepEqual(puntos, [{ blobs: ['lo_quiero', 'ED-000123', 'sitio'], indexes: ['lo_quiero'] }]);
    for (const e of ['ficha_abierta', 'apartar_recoger', 'apartar_envio', 'preguntar', 'whatsapp_abierto', 'compartir', 'apartado_portal', 'carrito_agregar', 'comprar_ya', 'carrito_apartar', 'pagar_tarjeta'])
      assert.equal((await enviar(JSON.stringify({ evento: e, codigo: 'ED-1', origen: 'portal' }))).status, 204);
    assert.equal(puntos.length, 12);

    const malos = [
      '{"evento":"otro","codigo":"ED-000123","origen":"sitio"}',
      '{"evento":"lo_quiero","codigo":"XX-1","origen":"sitio"}',
      '{"evento":"lo_quiero","codigo":"ED-12345678901","origen":"sitio"}',
      '{"evento":"lo_quiero","codigo":"ED-1","origen":"app"}',
      '{"evento":"lo_quiero","codigo":"ED-1"}',
      '{"evento":["lo_quiero"],"codigo":"ED-1","origen":"sitio"}',
      'no es json', 'null', '[]', '',
      JSON.stringify({ evento: 'lo_quiero', codigo: 'ED-1', origen: 'sitio', relleno: 'x'.repeat(400) }),
    ];
    for (const m of malos) assert.equal((await enviar(m)).status, 400, m);
    assert.equal(puntos.length, 12, 'lo invalido no escribe');

    assert.equal((await enviar('', '/api/catalogo/evento', HOST, 'GET')).status, 405);
    const o = await enviar('', '/api/catalogo/evento', HOST, 'OPTIONS');
    assert.equal(o.status, 204);
    assert.match(o.headers.get('access-control-allow-methods') ?? '', /POST/);
    assert.equal(o.headers.get('access-control-allow-origin'), 'https://eldolaron.com');

    // Solo el host publico: en el del personal la ruta no existe (cae en Access).
    const n = puntos.length;
    const staff = await enviar(bueno, '/api/catalogo/evento', 'escaner.prueba');
    assert.notEqual(staff.status, 204);
    assert.equal(puntos.length, n);
  } finally { t.db.close(); }
});

test('catalogo (Issue #1024): /evento enlace_clic valida el boton y sanea los utm', async () => {
  const t = publica();
  try {
    const puntos: any[] = [];
    (t.env as any).EVENTOS = { writeDataPoint: (p: unknown) => puntos.push(p) };
    const enviar = (c: unknown) => worker.fetch!(new Request(`https://${HOST}/api/catalogo/evento`, { method: 'POST', body: typeof c === 'string' ? c : JSON.stringify(c),
      headers: { 'content-type': 'text/plain;charset=UTF-8', 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'x', cookie: 'a=b' } }) as never, t.env, t.ctx as never);

    const r = await enviar({ evento: 'enlace_clic', boton: 'grupo_salk', utm_source: 'facebook', utm_campaign: 'dic-26', utm_content: 'video_1' });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://eldolaron.com');
    assert.deepEqual(puntos, [{ blobs: ['enlace_clic', 'grupo_salk', 'facebook', 'dic-26', 'video_1'], indexes: ['enlace_clic'] }]);

    // Sin utm: llegan vacios. Con basura: minusculas, solo [a-z0-9_-] y 40 caracteres como maximo; lo que no es texto se descarta.
    await enviar({ evento: 'enlace_clic', boton: 'whatsapp' });
    await enviar({ evento: 'enlace_clic', boton: 'qr', utm_source: 'FaceBook<script>', utm_campaign: ['a'], utm_content: `A B/c?d=é${'x'.repeat(60)}` });
    assert.deepEqual(puntos[1].blobs, ['enlace_clic', 'whatsapp', '', '', '']);
    assert.deepEqual(puntos[2].blobs, ['enlace_clic', 'qr', 'facebookscript', '', `abcd${'x'.repeat(36)}`]);

    // Todo boton de la pagina entra; lo desconocido no escribe.
    const ids = ['vitrina_pieza', 'vitrina_catalogo', 'dolarones', 'whatsapp', 'instagram', 'facebook', 'saldo', 'compartir', 'qr',
      ...['soledad', 'romero', 'salk'].flatMap(s => [`grupo_${s}`, `llegar_${s}`, `calle_${s}`, `tienda_grupo_${s}`])];
    for (const boton of ids) assert.equal((await enviar({ evento: 'enlace_clic', boton })).status, 204, boton);
    assert.equal(puntos.length, 3 + ids.length);
    const n = puntos.length;
    for (const m of [{ evento: 'enlace_clic', boton: 'otro' }, { evento: 'enlace_clic' }, { evento: 'enlace_clic', boton: ['qr'] },
      { evento: 'enlace_clic', boton: 'QR' }, { evento: 'enlace_clic', boton: 'lo_quiero', utm_source: 'x' },
      { evento: 'enlace_clic', boton: 'qr', relleno: 'x'.repeat(400) }])
      assert.equal((await enviar(m)).status, 400, JSON.stringify(m).slice(0, 80));
    assert.equal(puntos.length, n, 'lo invalido no escribe');

    // Los eventos de la ficha siguen igual: enlace_clic no se acepta con la forma de pieza, ni al reves.
    assert.equal((await enviar({ evento: 'enlace_clic', codigo: 'ED-1', origen: 'sitio' })).status, 400);
    assert.equal((await enviar({ evento: 'lo_quiero', boton: 'qr' })).status, 400);
    assert.equal(puntos.length, n);
  } finally { t.db.close(); }
});

test('catalogo (Issue #1044): /evento grupo_clic valida tienda y origen y sanea los utm', async () => {
  const t = publica();
  try {
    const puntos: any[] = [];
    (t.env as any).EVENTOS = { writeDataPoint: (p: unknown) => puntos.push(p) };
    const enviar = (c: unknown) => worker.fetch!(new Request(`https://${HOST}/api/catalogo/evento`, { method: 'POST', body: JSON.stringify(c) }) as never, t.env, t.ctx as never);
    for (const tienda of ['soledad', 'romero', 'salk']) for (const origen of ['bot', 'pagina', 'alta'])   // alta: bienvenida al socio (#1147)
      assert.equal((await enviar({ evento: 'grupo_clic', tienda, origen, utm_source: 'FaceBook', utm_campaign: 'dic-26', utm_content: 'Video 1<x>' })).status, 204);
    assert.equal(puntos.length, 9);
    assert.deepEqual(puntos[0], { blobs: ['grupo_clic', 'soledad', 'bot', 'facebook', 'dic-26', 'video1x'], indexes: ['grupo_clic'] });
    assert.deepEqual(puntos[8].blobs, ['grupo_clic', 'salk', 'alta', 'facebook', 'dic-26', 'video1x']);
    await enviar({ evento: 'grupo_clic', tienda: 'salk', origen: 'bot' });
    assert.deepEqual(puntos[9].blobs, ['grupo_clic', 'salk', 'bot', '', '', '']);
    const n = puntos.length;
    for (const m of [{ evento: 'grupo_clic' }, { evento: 'grupo_clic', tienda: 'otra', origen: 'bot' }, { evento: 'grupo_clic', tienda: 'salk', origen: 'sitio' },
      { evento: 'grupo_clic', tienda: ['salk'], origen: 'bot' }, { evento: 'grupo_clic', tienda: 'https://x.com', origen: 'bot' }])
      assert.equal((await enviar(m)).status, 400, JSON.stringify(m));
    assert.equal(puntos.length, n, 'lo invalido no escribe');
  } finally { t.db.close(); }
});

test('catalogo (Issue #651): sin el binding EVENTOS responde 204 igual', async () => {
  const t = publica();
  try {
    delete (t.env as any).EVENTOS;
    const r = await worker.fetch!(new Request(`https://${HOST}/api/catalogo/evento`, { method: 'POST', body: '{"evento":"compartir","codigo":"ED-5","origen":"portal"}' }) as never, t.env, t.ctx as never);
    assert.equal(r.status, 204);
  } finally { t.db.close(); }
});

test('catalogo (Issue #651): /evento pasa por el tope por IP del host publico', async () => {
  const t = publica();
  try {
    (t.env as any).LIMITE_PORTAL = { limit: async () => ({ success: false }) };
    const r = await worker.fetch!(new Request(`https://${HOST}/api/catalogo/evento`, { method: 'POST', body: '{"evento":"compartir","codigo":"ED-5","origen":"portal"}' }) as never, t.env, t.ctx as never);
    assert.equal(r.status, 429);
  } finally { t.db.close(); }
});

const haceDias = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const codigos = (c: Record<string, any>) => c.piezas.map((p: any) => p.codigo);

test('catalogo (#672): talla compara normalizada y exacta, y se combina con q y categoria', async () => {
  const t = publica();
  try {
    const m = pieza(t, { talla: 'M' });
    const xl = pieza(t, { talla: 'XL' });
    const nino = pieza(t, { talla: 'Niño 6 años / S' });
    pieza(t, { talla: null });
    const taza = pieza(t, { categoria: 'hogar', talla: 'M', nombre: 'Taza' });
    assert.deepEqual(codigos(await leer(await t.llamar('/api/catalogo?talla=m'))).sort(), [m, taza].sort());
    assert.deepEqual(codigos(await leer(await t.llamar('/api/catalogo?talla=%20xl%20'))), [xl]);
    assert.deepEqual(codigos(await leer(await t.llamar(`/api/catalogo?talla=${encodeURIComponent('  NINO   6 ANOS / s ')}`))), [nino]);
    assert.deepEqual(codigos(await leer(await t.llamar('/api/catalogo?talla=X'))), [], 'exacta, no por contener');
    assert.deepEqual(codigos(await leer(await t.llamar('/api/catalogo?talla=M&categoria=ropa'))), [m]);
    assert.deepEqual(codigos(await leer(await t.llamar('/api/catalogo?talla=M&q=taza'))), [taza]);
    assert.equal((await leer(await t.llamar('/api/catalogo?talla=m'))).total, 2);
    assert.equal((await leer(await t.llamar('/api/catalogo?talla='))).total, 5, 'vacia = sin filtro');
    // Un valor con comillas o SQL es solo texto: no coincide con nada y no rompe.
    const r = await t.llamar(`/api/catalogo?talla=${encodeURIComponent("M' or '1'='1")}`);
    assert.equal(r.status, 200);
    assert.equal((await leer(r)).total, 0);
    assert.equal((await t.llamar(`/api/catalogo?talla=${'a'.repeat(31)}`)).status, 400);
    assert.equal((await t.llamar(`/api/catalogo?talla=${encodeURIComponent('Niño 12-18 meses / XL')}`)).status, 200, 'la talla guardada mas larga cabe');
  } finally { t.db.close(); }
});

test('catalogo (#672): precio_min y precio_max son inclusivos y validan enteros', async () => {
  const t = publica();
  try {
    const p50 = pieza(t, { precio: 5000 });
    const p80 = pieza(t, { precio: 8000 });
    const p150 = pieza(t, { precio: 15000 });
    const p200 = pieza(t, { precio: 20000 });
    const p350 = pieza(t, { precio: 35000 });
    const lista = async (q: string) => codigos(await leer(await t.llamar(`/api/catalogo?${q}`))).sort();
    assert.deepEqual(await lista('precio_max=5000'), [p50]);
    assert.deepEqual(await lista('precio_max=8000'), [p50, p80].sort());
    assert.deepEqual(await lista('precio_min=20000'), [p200, p350].sort());
    assert.deepEqual(await lista('precio_min=8000&precio_max=15000'), [p80, p150].sort());
    assert.deepEqual(await lista('precio_min=0'), [p50, p80, p150, p200, p350].sort());
    assert.equal((await leer(await t.llamar('/api/catalogo?precio_min=20000'))).total, 2);
    for (const malo of ['precio_max=abc', 'precio_max=-1', 'precio_max=1.5', 'precio_max=', 'precio_min=x', 'precio_min=1e3', 'precio_max=1234567890', 'precio_min=9000&precio_max=8000']) {
      const r = await t.llamar(`/api/catalogo?${malo}`);
      assert.equal(r.status, 400, malo);
      assert.match((await leer(r)).error, /precio/i, malo);
    }
  } finally { t.db.close(); }
});

test('catalogo (#672): dias deja solo lo que llego en esos dias (1 a 30)', async () => {
  const t = publica();
  try {
    const hoy = pieza(t, { creado_en: haceDias(0.1) });
    const hace5 = pieza(t, { creado_en: haceDias(5) });
    const hace10 = pieza(t, { creado_en: haceDias(10) });
    pieza(t); // 1/10/2026: ya fuera de cualquier ventana
    const lista = async (q: string) => codigos(await leer(await t.llamar(`/api/catalogo?${q}`))).sort();
    assert.deepEqual(await lista('dias=7'), [hoy, hace5].sort());
    assert.deepEqual(await lista('dias=1'), [hoy]);
    assert.deepEqual(await lista('dias=30'), [hoy, hace5, hace10].sort());
    assert.equal((await leer(await t.llamar('/api/catalogo?dias=7'))).total, 2);
    assert.equal((await lista('')).length, 4);
    for (const malo of ['dias=0', 'dias=31', 'dias=abc', 'dias=-3', 'dias=', 'dias=7.5']) assert.equal((await t.llamar(`/api/catalogo?${malo}`)).status, 400, malo);
  } finally { t.db.close(); }
});

test('catalogo (#672): tallas=1 lista las tallas distintas en orden conocido, sin la existencia', async () => {
  const t = publica();
  try {
    pieza(t, { talla: 'XL' }); pieza(t, { talla: 'M' }); pieza(t, { talla: 'M' }); pieza(t, { talla: 'S' });
    pieza(t, { talla: 'Niño 6 años / S' }); pieza(t, { talla: '27' }); pieza(t, { talla: null });
    pieza(t, { talla: 'Rara B' }); pieza(t, { talla: 'Rara A' });          // fuera de la lista conocida: al final, alfabetico
    pieza(t, { talla: 'XXS', stock: 0 });                                   // no vendible: su talla no sale
    pieza(t, { categoria: 'hogar', talla: 'L', nombre: 'Taza', precio: 3000 });
    const sin = await leer(await t.llamar('/api/catalogo'));
    assert.ok(!('tallas' in sin), 'solo si se pide');
    const c = await leer(await t.llamar('/api/catalogo?tallas=1'));
    assert.deepEqual(c.tallas, ['S', 'M', 'L', 'XL', '27', 'Niño 6 años / S', 'Rara A', 'Rara B']);
    assert.ok(!JSON.stringify(c).includes('"stock"'));
    // Sigue la categoria, la busqueda y los demas filtros, pero NO la talla elegida (el menu no se reduce a una opcion).
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?tallas=1&categoria=hogar'))).tallas, ['L']);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?tallas=1&categoria=ropa&talla=M'))).tallas, ['S', 'M', 'XL', '27', 'Niño 6 años / S', 'Rara A', 'Rara B']);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?tallas=1&precio_max=5000'))).tallas, ['L']);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?tallas=1&q=taza'))).tallas, ['L']);
    assert.deepEqual((await leer(await t.llamar('/api/catalogo?tallas=1&dias=7'))).tallas, []);
    assert.equal((await t.llamar('/api/catalogo?tallas=2')).status, 400);
    assert.equal((await t.llamar('/api/catalogo?tallas=')).status, 400);
  } finally { t.db.close(); }
});

test('catalogo (#672): filtros combinados con cursor; total y pagina siguiente usan el mismo filtro', async () => {
  const t = publica();
  try {
    const buenas: string[] = [];
    for (let i = 0; i < 30; i++) {
      buenas.push(pieza(t, { talla: 'M', precio: 9000, creado_en: haceDias(2 + i * 0.01) }));
      pieza(t, { talla: 'L', precio: 9000, creado_en: haceDias(2 + i * 0.01) });          // otra talla
      pieza(t, { talla: 'M', precio: 30000, creado_en: haceDias(2 + i * 0.01) });         // otro precio
    }
    pieza(t, { talla: 'M', precio: 9000, creado_en: haceDias(20) });                       // llego hace mucho
    const filtros = 'talla=m&precio_max=10000&precio_min=5000&dias=7';
    const p1 = await leer(await t.llamar(`/api/catalogo?${filtros}&tallas=1`));
    assert.equal(p1.total, 30);
    assert.equal(p1.piezas.length, 24);
    assert.equal(p1.hay_mas, true);
    assert.ok(p1.tallas.includes('L'), 'la lista de tallas ignora la talla elegida');
    const p2 = await leer(await t.llamar(`/api/catalogo?${filtros}&despues=${encodeURIComponent(p1.siguiente)}`));
    assert.equal(p2.total, 30, 'el total no cambia con el cursor');
    assert.equal(p2.piezas.length, 6);
    assert.equal(p2.hay_mas, false);
    assert.deepEqual([...codigos(p1), ...codigos(p2)].sort(), [...buenas].sort());
    assert.equal(p1.piezas[0].precio, 9000);
    assert.equal(p1.piezas[0].talla, 'M');
  } finally { t.db.close(); }
});

test('catalogo (#1159): bot_grupos_activo, apagado por omisión; solo gerencia lo enciende desde /cm y queda en el historial', async () => {
  const t = publica();
  try {
    const codigo = pieza(t);
    const estado = async () => ({
      lista: (await leer(await t.llamar('/api/catalogo'))).bot_grupos_activo,
      una: (await leer(await t.llamar(`/api/catalogo?codigo=${codigo}`))).bot_grupos_activo,
    });
    assert.deepEqual(await estado(), { lista: false, una: false }); // sin override: apagado

    // Un cajero no puede cambiarlo.
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values ('cajera@prueba.mx', 'Cajera', 'cajero', 1, 'soledad', '', '')`).run();
    const gerencia = t.env.DEV_USUARIO;
    t.env.DEV_USUARIO = 'cajera@prueba.mx';
    assert.equal((await t.pedir('/api/cm', { env: { BOT_GRUPOS_ACTIVO: 'si' } }, 'PUT')).status, 403);
    assert.deepEqual(await estado(), { lista: false, una: false });

    // Gerencia: valida, enciende y apaga; solo 'si' o ''.
    t.env.DEV_USUARIO = gerencia;
    assert.equal((await t.pedir('/api/cm', { env: { BOT_GRUPOS_ACTIVO: 'quizá' } }, 'PUT')).status, 400);
    assert.equal((await t.pedir('/api/cm', { env: { BOT_GRUPOS_ACTIVO: 'si' } }, 'PUT')).status, 200);
    assert.deepEqual(await estado(), { lista: true, una: true });
    assert.equal((await t.pedir('/api/cm', { env: { BOT_GRUPOS_ACTIVO: '' } }, 'PUT')).status, 200);
    assert.deepEqual(await estado(), { lista: false, una: false });
    assert.equal((await t.pedir('/api/cm', { env: { BOT_GRUPOS_ACTIVO: 'si' } }, 'PUT')).status, 200);
    assert.equal((await t.pedir('/api/cm', { env: { BOT_GRUPOS_ACTIVO: null } }, 'PUT')).status, 200); // heredar = apagado
    assert.deepEqual(await estado(), { lista: false, una: false });

    const { cuerpo } = await t.pedir('/api/cm/historial', undefined, 'GET');
    assert.ok(JSON.stringify(cuerpo).includes('BOT_GRUPOS_ACTIVO'));
    // Lo demás de la respuesta sigue igual: el interruptor es lo único que se agrega.
    assert.deepEqual(Object.keys(await leer(await t.llamar('/api/catalogo'))).sort(), ['bot_grupos_activo', 'clasifica_ropa', 'hay_mas', 'pagina', 'piezas', 'siguiente', 'total']);
  } finally { t.db.close(); }
});

test('catalogo (Issue #1204): para quién y calzado, con sus filtros y la lista de tallas del conjunto filtrado', async () => {
  const t = publica();
  try {
    const marcar = (extra: Record<string, unknown>, para: string | null, calzado: number | null) => {
      const codigo = pieza(t, extra);
      t.db.prepare('update productos set para = ?, calzado = ? where codigo = ?').run(para, calzado, codigo);
      return codigo;
    };
    const mujer = marcar({ talla: 'M' }, 'mujer', 0);
    const hombre = marcar({ talla: 'L' }, 'hombre', 0);
    const adulto = marcar({ talla: '26' }, 'adulto', 1);
    const nina = marcar({ talla: 'S' }, 'nina', 0);
    const nino = marcar({ talla: 'XS' }, 'nino', null);
    const infantil = marcar({ talla: '15' }, 'infantil', 1);
    const bebe = marcar({ talla: 'XL' }, 'bebe', 0);
    const sinClasificar = marcar({ talla: 'XXL' }, null, null);
    const noSupo = marcar({ talla: null }, '', null);
    const otra = marcar({ categoria: 'juguetes' }, 'mujer', 1);   // fuera de ropa los datos no cuentan
    const ver = async (q: string) => leer(await t.llamar(`/api/catalogo?${q}`));
    const codigos = async (q: string) => (await ver(q)).piezas.map((p: any) => p.codigo).sort();
    const son = (...c: string[]) => c.sort();

    const todo = await ver('');
    // Falta 1 de 9 prendas (más del 10 %): todavía no se anuncian los filtros; ya clasificada, sí.
    assert.equal(todo.clasifica_ropa, false);
    t.db.prepare("update productos set para = '' where codigo = ?").run(sinClasificar);
    assert.equal((await ver('')).clasifica_ropa, true);
    t.db.prepare('update productos set para = null where codigo = ?').run(sinClasificar);
    const de = (c: string) => todo.piezas.find((p: any) => p.codigo === c);
    assert.deepEqual([de(adulto).para, de(adulto).calzado, de(mujer).calzado], ['adulto', true, false]);
    for (const c of [sinClasificar, noSupo, otra]) assert.deepEqual([de(c).para, de(c).calzado], [null, null]);

    assert.deepEqual(await codigos('para=mujer'), son(mujer, adulto));
    assert.deepEqual(await codigos('para=hombre'), son(hombre, adulto));
    assert.deepEqual(await codigos('para=nina'), son(nina, infantil));
    assert.deepEqual(await codigos('para=nino'), son(nino, infantil));
    assert.deepEqual(await codigos('para=bebe'), son(bebe));
    assert.deepEqual(await codigos('calzado=1'), son(adulto, infantil));
    assert.deepEqual(await codigos('calzado=0'), son(mujer, hombre, nina, nino, bebe, sinClasificar, noSupo, otra));
    assert.deepEqual(await codigos('para=mujer&calzado=0&categoria=ropa'), son(mujer));
    assert.deepEqual((await ver('para=mujer&tallas=1&talla=M')).tallas.sort(), ['26', 'M']);
    assert.deepEqual((await ver('calzado=1&tallas=1')).tallas.sort(), ['15', '26']);
    for (const q of ['para=adulto', 'para=infantil', 'para=', 'para=toString', 'calzado=si', 'calzado=']) {
      assert.equal((await t.llamar(`/api/catalogo?${q}`)).status, 400, q);
    }
  } finally { t.db.close(); }
});
