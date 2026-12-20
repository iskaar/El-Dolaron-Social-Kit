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

test('#1152: con el número del asistente, termina con el enlace «Lo quiero» de ESA pieza; sin él no cambia', () => {
  const base = textoPieza(pieza, { modo: 'produccion', tienda: 'romero' });
  assert.equal(textoPieza(pieza, { modo: 'produccion', tienda: 'romero', asistente: '' }), base);
  assert.equal(textoPieza(pieza, { modo: 'produccion', tienda: 'romero', asistente: '5214440000000' }),
    `${base}\n\nLo quiero 👉 https://wa.me/5214440000000?text=Quiero%20la%20ED-007243`);
  assert.match(textoPieza(pieza, { modo: 'prueba', tienda: 'romero', asistente: '5214440000000' }), /^\[Prueba · Coronel Romero\]\nZapatos[^]*\?text=Quiero%20la%20ED-007243$/);
});
