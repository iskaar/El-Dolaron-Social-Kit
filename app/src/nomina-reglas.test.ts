// node --test src/nomina-reglas.test.ts
// #816: las reglas del reloj de nómina, sin base de datos. Importes sintéticos en centavos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MARCAS, aplica, festivoDe, festivosDe, marcaCerrada, marcaDelDia, marcaNormal, pagoDelDia, porConfirmar, reglasDePago } from '../public/nomina-reglas.js';

const SIN = reglasDePago({});
const LUNES = '2026-11-09', DOMINGO = '2026-11-15', FESTIVO = '2026-11-16';

test('la tabla del Issue: qué suma, qué cuenta como trabajado y qué como falta', () => {
  const tabla = Object.fromEntries(Object.entries(MARCAS).map(([k, m]) => [k, [m.paga, m.trabajado, m.falta].map(Number).join('')]));
  assert.deepEqual(tabla, {
    trabaja: '110', descanso: '000', movido: '000', extra: '110', vacaciones: '100', con_goce: '100', sin_goce: '000',
    incapacidad: '000', falta: '001', festivo_trabajado: '110', festivo_descansado: '100',
  });
});

test('los festivos del artículo 74, con los lunes que se mueven', () => {
  assert.deepEqual(festivosDe(2026).map((f) => f.fecha), ['2026-01-01', '2026-02-02', '2026-03-16', '2026-05-01', '2026-09-16', '2026-11-16', '2026-12-25']);
  assert.deepEqual(festivosDe(2027).map((f) => f.fecha), ['2027-01-01', '2027-02-01', '2027-03-15', '2027-05-01', '2027-09-16', '2027-11-15', '2027-12-25']);
  assert.equal(festivoDe('2030-10-01'), 'Cambio del Poder Ejecutivo Federal');
  assert.equal(festivoDe('2027-10-01'), null);
  assert.equal(festivoDe(FESTIVO), 'Día de la Revolución');
});

test('sin anotar nada se supone que trabaja; el descanso que cae en festivo sigue siendo descanso', () => {
  assert.equal(marcaNormal({ asignado: true, festivo: false }), 'trabaja');
  assert.equal(marcaNormal({ asignado: false, festivo: false }), 'descanso');
  assert.equal(marcaNormal({ asignado: true, festivo: true }), 'festivo_trabajado');
  assert.equal(marcaNormal({ asignado: false, festivo: true }), 'descanso');
});

test('una marca que no toca ese día no se acepta, y si el día asignado cambió después, no se paga', () => {
  for (const m of ['movido', 'vacaciones', 'con_goce', 'sin_goce', 'falta', 'trabaja', 'festivo_descansado']) assert.equal(aplica(m, { asignado: false, festivo: false }), false, m);
  assert.equal(aplica('incapacidad', { asignado: false, festivo: false }), true);
  assert.equal(aplica('extra', { asignado: false, festivo: false }), true);
  assert.equal(aplica('extra', { asignado: false, festivo: true }), false);   // en festivo es «Festivo trabajado»: lleva su pago
  assert.equal(aplica('festivo_trabajado', { asignado: false, festivo: true }), true);
  assert.equal(aplica('festivo_trabajado', { asignado: true, festivo: false }), false);
  assert.equal(aplica('inventada', { asignado: true, festivo: false }), false);
  assert.equal(marcaDelDia({ anotada: 'vacaciones', asignado: false, festivo: false }), 'descanso');
  assert.equal(marcaDelDia({ anotada: 'extra', asignado: true, festivo: false }), 'trabaja');
});

test('una entrada ya registrada vale como trabajado; con el checador encendido, sin entrada no hay día trabajado', () => {
  assert.equal(marcaDelDia({ asignado: false, festivo: false, entrada: true }), 'extra');
  assert.equal(marcaDelDia({ asignado: false, festivo: true, entrada: true }), 'festivo_trabajado');
  assert.equal(marcaDelDia({ anotada: 'falta', asignado: true, festivo: false, entrada: true }), 'falta');
  assert.equal(marcaDelDia({ asignado: true, festivo: false, checador: true }), 'falta');
  assert.equal(marcaDelDia({ asignado: true, festivo: true, checador: true }), 'festivo_descansado');
  assert.equal(marcaDelDia({ anotada: 'extra', asignado: false, festivo: false, checador: true }), 'descanso');
  assert.equal(marcaDelDia({ anotada: 'vacaciones', asignado: true, festivo: false, checador: true }), 'vacaciones');
  assert.equal(marcaDelDia({ asignado: true, festivo: false, entrada: true, checador: true }), 'trabaja');
});

test('un día cerrado que se quitó o se anotó con los botones de siempre se lee como quedó', () => {
  assert.equal(marcaCerrada({ marca: 'trabaja', asignado: true, festivo: false, entrada: false }), 'falta');
  assert.equal(marcaCerrada({ marca: 'falta', asignado: true, festivo: false, entrada: true }), 'trabaja');
  assert.equal(marcaCerrada({ marca: 'descanso', asignado: false, festivo: false, entrada: true }), 'extra');
  assert.equal(marcaCerrada({ marca: 'vacaciones', asignado: true, festivo: false, entrada: false }), 'vacaciones');
});

test('sin confirmar con la contadora no se inventa nada: festivo y domingo pagan el día normal y se dice qué falta', () => {
  assert.deepEqual(SIN, { festivo: null, dominical: null, minimo: null });
  assert.equal(pagoDelDia('festivo_trabajado', 10_001, FESTIVO, SIN), 10_001);
  assert.equal(pagoDelDia('trabaja', 10_001, DOMINGO, SIN), 10_001);
  assert.deepEqual(porConfirmar('festivo_trabajado', FESTIVO, SIN), ['festivo']);
  assert.deepEqual(porConfirmar('trabaja', DOMINGO, SIN), ['dominical']);
  assert.deepEqual(porConfirmar('vacaciones', DOMINGO, SIN), []);
  assert.deepEqual(porConfirmar('trabaja', LUNES, SIN), []);
});

test('con las reglas puestas: el factor es el total del día y la prima va a todo domingo trabajado, sumada al festivo', () => {
  const reglas = reglasDePago({ nomina_festivo_factor: '2.5', nomina_prima_dominical_pb: '1000', salario_minimo_dia: '100' });
  assert.deepEqual(reglas, { festivo: 250, dominical: 1000, minimo: 100 });
  assert.equal(pagoDelDia('festivo_trabajado', 10_001, FESTIVO, reglas), 25_003);   // 25002.5 redondea al centavo
  assert.equal(pagoDelDia('trabaja', 10_001, DOMINGO, reglas), 11_001);
  assert.equal(pagoDelDia('festivo_trabajado', 10_000, '2028-01-01', reglas), 25_000);   // sábado
  assert.equal(pagoDelDia('festivo_trabajado', 10_000, '2034-01-01', reglas), 26_000);   // 1 de enero en domingo
  assert.equal(pagoDelDia('festivo_descansado', 10_000, FESTIVO, reglas), 10_000);
  assert.equal(pagoDelDia('vacaciones', 10_000, DOMINGO, reglas), 10_000);
  assert.equal(pagoDelDia('sin_goce', 10_000, DOMINGO, reglas), 0);
});

test('una llave mal escrita cuenta como sin confirmar; cero en la prima sí es una respuesta', () => {
  assert.deepEqual(reglasDePago({ nomina_festivo_factor: 'triple', nomina_prima_dominical_pb: '25%', salario_minimo_dia: '-1' }), SIN);
  assert.deepEqual(reglasDePago({ nomina_festivo_factor: '0', nomina_prima_dominical_pb: '0', salario_minimo_dia: '' }), { festivo: null, dominical: 0, minimo: null });
});
