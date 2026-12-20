// node --test src/caja-busqueda-marca-talla.test.ts
// #1095 (arreglo 4, caja): el catálogo de la caja trae marca y talla, y su búsqueda local los usa. Trozos reales de public/caja.html
// en un contexto simulado (como caja-catalogo-reintento.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { tienda, PRODUCTO } from './prueba-d1.ts';

const fuente = readFileSync('public/caja.html', 'utf8').replace(/\r\n/g, '\n');
const i = fuente.indexOf('const sinAcentos = (t) => t.normalize');
const trozo = fuente.slice(i, fuente.indexOf('/* ---------- «La tengo en la mano»', i));
assert.ok(i >= 0 && trozo.includes('function buscarPorTexto'));

const pieza = (codigo: string, nombre: string, extra: Record<string, unknown> = {}) => ({ id: `id-${codigo}`, codigo, nombre, precio: 5000, estado_fisico: 'nuevo', ...extra });
const buscador = (piezas: any[]) => {
  const catalogo = new Map(piezas.map((p) => [p.codigo, p]));
  return runInNewContext(`${trozo}; buscarPorTexto`, { catalogo, Set, Map }) as (t: string) => any[];
};
const codigos = (r: any[]) => Array.from(r, (p) => p.codigo);   // Array.from: el arreglo del contexto simulado es de otro «realm»

const surtido = [
  pieza('ED-000001', 'Jeans', { marca: "Levi's", talla: '32' }),
  pieza('ED-000002', 'Pantalón', { marca: 'Nike', talla: 'M' }),
  pieza('ED-000003', 'Chamarra', { marca: "Levi's", talla: 'XL' }),
  pieza('ED-000004', 'Juguetes 50', { marca: '', talla: null }),
];

test('una marca: «levis» encuentra Levi\'s, con o sin apóstrofo y con mayúsculas', () => {
  const buscar = buscador(surtido);
  for (const q of ['levis', "Levi's", 'LEVI’S', 'levi`s']) assert.deepEqual(codigos(buscar(q)).sort(), ['ED-000001', 'ED-000003'], q);
});

test('marca + prenda en cualquier orden', () => {
  const buscar = buscador(surtido);
  assert.deepEqual(codigos(buscar('levis jeans')), ['ED-000001']);
  assert.deepEqual(codigos(buscar('jeans levis')), ['ED-000001']);
  assert.deepEqual(codigos(buscar('nike pantalon')), ['ED-000002']);
});

test('una talla, sola o con la marca; las palabras enteras van primero', () => {
  const buscar = buscador([...surtido, pieza('ED-000005', 'Camisa', { marca: 'Mango', talla: 'S' })]);
  assert.deepEqual(codigos(buscar('xl')), ['ED-000003']);
  assert.deepEqual(codigos(buscar('levis 32')), ['ED-000001']);
  assert.equal(codigos(buscar('m'))[0], 'ED-000002');   // «M» es la talla entera de Nike; en «Mango» solo está contenida
});

test('la copia vieja de IndexedDB (sin marca ni talla) sigue buscando y no mete «undefined»', () => {
  const vieja = [pieza('ED-000001', 'Jeans'), pieza('ED-000002', 'Juguetes 50')];
  const buscar = buscador(vieja);
  assert.deepEqual(codigos(buscar('jeans')), ['ED-000001']);
  assert.deepEqual(codigos(buscar('50')), ['ED-000002']);
  assert.equal(buscar('undefined').length, 0);
  assert.equal(buscar('null').length, 0);
  assert.equal(buscar('levis').length, 0);
});

test('conserva el orden de palabras enteras, el tope de 10, la exclusión de caducado y la consulta vacía', () => {
  const buscar = buscador([pieza('ED-000150', 'Banda $150'), pieza('ED-000050', 'Banda 50'), pieza('ED-000099', 'Banda 50', { estado_fisico: 'caducado' })]);
  assert.deepEqual(codigos(buscar('50')), ['ED-000050', 'ED-000150']);
  assert.equal(buscador(Array.from({ length: 25 }, (_, n) => pieza(`ED-${100 + n}`, 'Playera', { marca: 'Nike' })))('nike').length, 10);
  for (const q of ['', '   ', "'", "’ ` ´"]) assert.equal(buscar(q).length, 0, JSON.stringify(q));
});

test('/api/catalogo trae marca y talla, completo y con ?desde=, sin cambiar el resto de la forma', async () => {
  const { db, pedir } = tienda();
  db.prepare("update productos set marca = ?, talla = ?, actualizado_en = ? where id = ?").run("Levi's", 'M', new Date().toISOString(), PRODUCTO);
  const completo = (await pedir('/api/catalogo', undefined, 'GET')).cuerpo as unknown as Record<string, unknown>[];
  const incremental = (await pedir('/api/catalogo?desde=2000-01-01T00:00:00Z', undefined, 'GET')).cuerpo.piezas as Record<string, unknown>[];
  for (const lista of [completo, incremental]) {
    const p = lista.find((x) => x.id === PRODUCTO)!;
    assert.deepEqual(
      Object.keys(p).sort(),
      ['categoria', 'codigo', 'estado_fisico', 'id', 'marca', 'nombre', 'precio', 'propietario', 'sin_inventario', 'stock', 'talla'],
    );
    assert.deepEqual([p.marca, p.talla], ["Levi's", 'M']);
  }
});
