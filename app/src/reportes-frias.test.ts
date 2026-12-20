// node --test src/reportes-frias.test.ts — CRE-02 (#1161): piezas frías por tienda y categoría en /reportes → Inventario.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { tienda, PRODUCTO } from './prueba-d1.ts';
import { armarFrias, diasSinVenta } from './reportes-frias.ts';
import { vistaFrias } from '../public/reportes-frias.js';

const hace = (dias: number) => new Date(Date.now() - dias * 86_400_000).toISOString();

function pieza(db: DatabaseSync, cambios: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  const fila = { id, codigo: `ED-9${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`, nombre: 'Pieza de prueba', categoria: 'hogar', precio: 10000,
    stock: 1, sin_inventario: 0, destino: 'etiqueta', estado_analisis: 'listo', estado_fisico: 'nuevo', propietario: 'dolaron', semana_ingreso: 'S40',
    creado_en: hace(100), actualizado_en: hace(100), ...cambios };
  db.prepare(`insert into productos (${Object.keys(fila).join(',')}) values (${Object.keys(fila).map(() => '?').join(',')})`).run(...Object.values(fila) as never[]);
  return id;
}
const llega = (db: DatabaseSync, id: string, t: string, unidades: number, dias: number) =>
  db.prepare('insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, ?, ?, ?)').run(id, t, unidades, hace(dias));
function venta(db: DatabaseSync, id: string, t: string, dias: number, cancelada = 0) {
  const v = crypto.randomUUID();
  db.prepare(`insert into ventas (id, total, forma_pago, creado_en, registrado_en, tienda, cancelada) values (?, 1000, 'efectivo', ?, '', ?, ?)`).run(v, hace(dias), t, cancelada);
  db.prepare(`insert into venta_lineas (venta_id, producto_id, codigo, nombre, precio, cantidad) values (?, ?, 'X', 'X', 1000, 1)`).run(v, id);
}

test('diasSinVenta: lo más reciente entre la llegada y la última venta; sin llegada no se adivina', () => {
  assert.equal(diasSinVenta({ dias_llegada: 40, dias_venta: 10 }), 10);
  assert.equal(diasSinVenta({ dias_llegada: 5, dias_venta: 50 }), 5);
  assert.equal(diasSinVenta({ dias_llegada: 40, dias_venta: null }), 40);
  assert.equal(diasSinVenta({ dias_llegada: null, dias_venta: null }), null);
});

test('armarFrias: agrupa por tienda y categoría, tramos por antigüedad y la lista de las más caras', () => {
  const f = (tienda: string, categoria: string, precio: number, unidades: number, dias_llegada: number | null, dias_venta: number | null) =>
    ({ tienda, id: `${tienda}${categoria}${precio}`, codigo: `C${precio}`, nombre: 'P', categoria, precio, unidades, dias_llegada, dias_venta });
  const r = armarFrias([
    f('salk', 'hogar', 100, 2, 45, null), f('soledad', 'hogar', 300, 1, 95, 70), f('soledad', 'juguetes', 200, 3, 10, null),
    f('soledad', 'hogar', 50, 1, 200, 3), f('soledad', 'belleza', 10, 1, null, null),
  ], 30);
  assert.deepEqual(r.tiendas.map((t) => t.tienda), ['soledad', 'salk'], 'en el orden de TIENDAS');
  const sol = r.tiendas[0];
  assert.equal(sol.piezas, 4);
  assert.equal(sol.frias, 1);
  assert.equal(sol.valor_frias, 300);
  assert.equal(sol.sin_fecha, 1);
  assert.deepEqual(sol.tramos.map((t) => t.piezas), [0, 0, 1], 'la antigüedad es desde la llegada (95 días), no desde la venta');
  assert.deepEqual(r.categorias.map((c) => `${c.tienda}/${c.categoria}/${c.frias}`), ['soledad/hogar/1', 'salk/hogar/1']);
  assert.deepEqual(r.lista.map((p) => p.codigo), ['C300', 'C100']);
  assert.equal(r.lista[1].valor, 200);
});

test('/api/reportes/frias: existencia por tienda, llegada a la sucursal y última venta en ESA tienda', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  db.prepare('update productos set stock = 0 where id = ?').run(PRODUCTO);
  const friaSoledad = pieza(db, { precio: 90000 });                                  // capturada hace 100 días, nunca vendida
  const tibiaSoledad = pieza(db); venta(db, tibiaSoledad, 'soledad', 3);               // vendió una hace 3 días
  const canceladaSoledad = pieza(db); venta(db, canceladaSoledad, 'soledad', 2, 1);    // un ticket cancelado no la calienta
  const recienLlegada = pieza(db, { stock: 0, categoria: 'ropa' }); llega(db, recienLlegada, 'salk', 2, 5);   // capturada hace 100, llegó a Salk hace 5
  const friaSalk = pieza(db, { stock: 0, categoria: 'ropa', precio: 20000 }); llega(db, friaSalk, 'salk', 3, 40);
  const ambas = pieza(db); llega(db, ambas, 'salk', 1, 60); venta(db, ambas, 'salk', 1);   // Salk la vende; en Soledad sigue fría
  pieza(db, { stock: 0 });                                                              // agotada: no está en piso
  pieza(db, { destino: 'banda_100' });                                                  // banda: no es pieza individual
  pieza(db, { codigo: null });                                                          // sin código: no está etiquetada
  const r = await pedir('/api/reportes/frias?umbral=30', undefined, 'GET');
  assert.equal(r.status, 200);
  const { tiendas, lista, llegada_aproximada } = r.cuerpo;
  assert.equal(llegada_aproximada, false, 'con la migración 121 la llegada es exacta');
  const de = (clave: string) => tiendas.find((x: any) => x.tienda === clave);
  assert.equal(de('soledad').piezas, 4);
  assert.equal(de('soledad').frias, 3);   // fría, cancelada y ambas
  assert.equal(de('salk').piezas, 3);
  assert.equal(de('salk').frias, 1);
  assert.equal(de('salk').unidades_frias, 3);
  assert.equal(de('salk').valor_frias, 60000);
  const ids = lista.map((p: any) => `${p.tienda}:${p.id}`);
  assert.ok(ids.includes(`soledad:${friaSoledad}`) && ids.includes(`soledad:${canceladaSoledad}`) && ids.includes(`soledad:${ambas}`) && ids.includes(`salk:${friaSalk}`));
  assert.ok(!ids.includes(`soledad:${tibiaSoledad}`) && !ids.includes(`salk:${recienLlegada}`) && !ids.includes(`salk:${ambas}`));
  assert.equal(lista[0].id, friaSoledad, 'la más cara primero');
  assert.equal(lista.find((p: any) => p.id === friaSalk).dias_llegada, 40);
  // Con tienda elegida solo sale esa; con umbral más alto, menos frías.
  const salk = (await pedir('/api/reportes/frias?umbral=30&tienda=salk', undefined, 'GET')).cuerpo;
  assert.deepEqual(salk.tiendas.map((x: any) => x.tienda), ['salk']);
  assert.equal((await pedir('/api/reportes/frias?umbral=90', undefined, 'GET')).cuerpo.tiendas.find((x: any) => x.tienda === 'salk').frias, 0);
  assert.equal((await pedir('/api/reportes/frias?umbral=0', undefined, 'GET')).status, 400);
  assert.equal((await pedir('/api/reportes/frias?tienda=narnia', undefined, 'GET')).status, 400);
  // La pantalla lo pinta sin romperse, con y sin piezas frías.
  assert.match(vistaFrias(r.cuerpo), /Avenida Salk/);
  assert.match(vistaFrias({ ...r.cuerpo, tiendas: [], categorias: [], lista: [] }), /No hay piezas/);
});

test('/api/reportes/frias: solo gerencia; un cajero recibe 403', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values ('caja@prueba.mx', 'Caja', 'cajero', 1, 'soledad', '', '')`).run();
  (env as unknown as Record<string, string>).DEV_USUARIO = 'caja@prueba.mx';
  assert.equal((await pedir('/api/reportes/frias', undefined, 'GET')).status, 403);
});

test('/api/reportes/frias: sin la migración 121 usa actualizado_en y lo avisa', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  db.exec('drop trigger existencia_tienda_llega_insert; drop trigger existencia_tienda_llega_update; drop index existencia_tienda_llegada; alter table existencia_tienda drop column llegada_en');
  const p = pieza(db, { stock: 0 }); llega(db, p, 'salk', 1, 45);
  const r = (await pedir('/api/reportes/frias?tienda=salk', undefined, 'GET')).cuerpo;
  assert.equal(r.llegada_aproximada, true);
  assert.equal(r.tiendas[0].frias, 1);
  assert.match(vistaFrias(r), /aproximada/);
});
