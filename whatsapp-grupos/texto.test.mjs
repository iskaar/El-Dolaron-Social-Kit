import assert from 'node:assert/strict';
import test from 'node:test';
import { textoPieza } from './texto.mjs';

const pieza = { codigo: 'ED-007243', nombre: 'Zapatos Uni Thread Betsy 9.5', talla: '26.5', precio: 28000, precio_lista: 56981, tiendas: ['romero'] };

test('en producción el texto es el mismo de /vender: nombre con remate, talla, precio con «antes» y código', () => {
  assert.equal(textoPieza(pieza, { modo: 'produccion', tienda: 'romero' }), 'Zapatos Uni Thread Betsy 9.5 ✨✨✨\nTalla 26.5\n$280 (antes $569.81)\nED-007243');
  assert.equal(textoPieza({ ...pieza, talla: null, precio_lista: 0 }, { modo: 'produccion', tienda: 'romero' }), 'Zapatos Uni Thread Betsy 9.5 ✨✨✨\n$280\nED-007243');
});

test('en prueba la primera línea dice a qué tienda habría ido', () => {
  assert.match(textoPieza(pieza, { modo: 'prueba', tienda: 'romero' }), /^\[Prueba · Coronel Romero\]\nZapatos/);
});
