// node --test src/dolarones-faltan.test.ts — CRE-01 (#1161): «te faltan $X para tus siguientes Dolarones» en la caja.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { faltaParaDolarones, textoFaltaDolarones } from '../public/dolarones-faltan.js';
import { dolaronesGanados } from '../public/venta.js';

test('usa la misma regla que acredita el servidor: 10 D por cada $100 completos pagados en dinero', () => {
  assert.deepEqual(faltaParaDolarones(7000), { ganados: 0, falta: 3000, siguientes: 1000 });
  assert.deepEqual(faltaParaDolarones(9999), { ganados: 0, falta: 1, siguientes: 1000 });
  assert.deepEqual(faltaParaDolarones(10000), { ganados: 1000, falta: 10000, siguientes: 2000 });
  assert.deepEqual(faltaParaDolarones(25000), { ganados: 2000, falta: 5000, siguientes: 3000 });
  for (const pagado of [1, 9999, 10000, 17050, 29900, 100000]) {
    const f = faltaParaDolarones(pagado);
    assert.equal(f.ganados, dolaronesGanados(pagado), 'lo que gana es exactamente dolaronesGanados');
    assert.equal(f.siguientes, dolaronesGanados(pagado + f.falta), 'pagar lo que falta da exactamente el siguiente bloque');
    assert.equal(dolaronesGanados(pagado + f.falta - 1), f.ganados, 'un centavo menos no alcanza');
  }
});

test('texto para la cajera: con socio dice cuánto gana y cuánto falta; sin socio invita al alta solo si ganaría algo', () => {
  assert.equal(textoFaltaDolarones(7000, true), 'Con $30.00 más gana 10 D');
  assert.equal(textoFaltaDolarones(25000, true), 'Gana 20 D · con $50.00 más gana 30 D');
  assert.equal(textoFaltaDolarones(25000, false), 'Si se hace socio hoy, gana 20 D con esta compra');
  assert.equal(textoFaltaDolarones(7000, false), '');
  assert.equal(textoFaltaDolarones(0, true), '', 'pagado todo con Dolarones o ticket vacío: nada');
  assert.equal(textoFaltaDolarones(-500, true), '');
});

test('la caja lo muestra junto al total con lo pagado en dinero (sin Dolarones) y lo omite con un pedido cargado o una caja de mayoreo (#1134)', () => {
  const caja = readFileSync('public/caja.html', 'utf8');
  assert.match(caja, /import \{ textoFaltaDolarones \} from '\/dolarones-faltan\.js';/);
  assert.match(caja, /anticipo \|\| hayCajaMayoreo\(lineas\) \? '' : textoFaltaDolarones\(t\.total - usados, !!socio && !socio\.vale, Date\.now\(\)\)/);
});
