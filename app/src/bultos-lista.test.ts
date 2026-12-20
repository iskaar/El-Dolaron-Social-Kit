// node --test src/bultos-lista.test.ts
// #1081: la lista agrupada de /bultos al recibir: un renglón por artículo, con su estado de color y los contadores de arriba.
import test from 'node:test';
import assert from 'node:assert/strict';
import { agruparLineas, contadores } from '../public/bultos-lista.js';

const l = (producto_id: string, recibida: boolean, extra: Record<string, unknown> = {}) =>
  ({ id: crypto.randomUUID(), producto_id, codigo: `ED-${producto_id}`, nombre: `Pieza ${producto_id}`, cantidad: 1, recibida, ...extra });

test('agruparLineas: un renglón por artículo con n de m, y el estado rojo, amarillo o verde', () => {
  const r = agruparLineas([l('1', false), l('2', true), l('1', true), l('1', false), l('3', false), l('2', true)]);
  assert.deepEqual(r.map((x: any) => [x.codigo, x.recibidas, x.total, x.estado]), [
    ['ED-3', 0, 1, 'ninguna'], ['ED-1', 1, 3, 'algunas'], ['ED-2', 2, 2, 'todas'],
  ]);
  assert.equal(r[1].nombre, 'Pieza 1');
  assert.deepEqual(Object.keys(r[0]).sort(), ['codigo', 'estado', 'nombre', 'precio', 'producto_id', 'recibidas', 'total', 'ultima', 'vendidas']);
});

test('agruparLineas al armar: el renglón más reciente del grupo es el que se quita', () => {
  const a = l('1', false, { id: 'a', precio: 500 }), b = l('2', false, { id: 'b' }), c = l('1', false, { id: 'c', precio: 500 });
  const r = agruparLineas([a, b, c]);
  assert.deepEqual(r.map((x: any) => [x.producto_id, x.total, x.ultima.id, x.precio]), [['1', 2, 'c', 500], ['2', 1, 'b', undefined]]);
});

test('agruparLineas: pendientes arriba y completas abajo, sin mover el orden de llegada dentro de cada grupo', () => {
  const r = agruparLineas([l('a', true), l('b', false), l('c', true), l('d', false), l('e', false), l('e', true)]);
  assert.deepEqual(r.map((x: any) => x.producto_id), ['b', 'd', 'e', 'a', 'c']);
});

test('agruparLineas: una pieza vendida en caja cuenta como recibida y se distingue; un renglón de varias unidades suma su cantidad', () => {
  const r = agruparLineas([l('1', true, { vendida: true }), l('1', false), l('2', true, { cantidad: 3 }), l('2', false, { cantidad: 2 })]);
  const uno = r.find((x: any) => x.producto_id === '1'), dos = r.find((x: any) => x.producto_id === '2');
  assert.deepEqual([uno.recibidas, uno.vendidas, uno.total, uno.estado], [1, 1, 2, 'algunas']);
  assert.deepEqual([dos.recibidas, dos.vendidas, dos.total, dos.estado], [3, 0, 5, 'algunas']);
  assert.equal(agruparLineas([l('1', true, { vendida: true })])[0].estado, 'todas', 'vendida: ya no falta');
  assert.equal(agruparLineas([l('1', false, { vendida: true })])[0].vendidas, 0, 'sin recibida no hay vendida (el servidor las manda juntas)');
});

test('contadores: piezas recibidas de total y artículos completos de total; sin líneas todo en cero', () => {
  const r = agruparLineas([l('1', true), l('1', false), l('2', true), l('2', true), l('3', false)]);
  assert.deepEqual(contadores(r), { piezas: 5, recibidas: 3, articulos: 3, completos: 1 });
  assert.deepEqual(agruparLineas([]), []);
  assert.deepEqual(agruparLineas(), []);
  assert.deepEqual(contadores([]), { piezas: 0, recibidas: 0, articulos: 0, completos: 0 });
});
