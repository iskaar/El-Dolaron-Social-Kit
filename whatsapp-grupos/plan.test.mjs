import assert from 'node:assert/strict';
import test from 'node:test';
import { avisoInterruptor, candidatas, desfaseMaxMs, horaTienda, leToca, resumenTienda } from './plan.mjs';

const config = { desde: 11 * 60, hasta: 19 * 60 + 30, maxPorDia: 2, minutosEntre: 45, orden: 'precio' };
// México no tiene horario de verano: siempre UTC-6. 18:00Z = 12:00 en tienda.
const mediodia = new Date('2026-12-11T18:00:00Z');
const pieza = (codigo, precio, tiendas = ['soledad']) => ({ codigo, precio, tiendas });

test('horaTienda usa la hora de México, también al cruzar la medianoche UTC', () => {
  assert.deepEqual(horaTienda(mediodia), { fecha: '2026-12-11', minuto: 720 });
  assert.deepEqual(horaTienda(new Date('2026-12-12T01:30:00Z')), { fecha: '2026-12-11', minuto: 19 * 60 + 30 });
  assert.deepEqual(horaTienda(new Date('2026-12-12T06:00:00Z')), { fecha: '2026-12-12', minuto: 0 });
});

test('leToca respeta el horario: desde incluido, hasta excluido', () => {
  const vacio = { publicadas: {} };
  assert.equal(leToca(vacio, 'soledad', config, new Date('2026-12-11T16:59:00Z')), false); // 10:59
  assert.equal(leToca(vacio, 'soledad', config, new Date('2026-12-11T17:00:00Z')), true);  // 11:00
  assert.equal(leToca(vacio, 'soledad', config, new Date('2026-12-12T01:29:00Z')), true);  // 19:29
  assert.equal(leToca(vacio, 'soledad', config, new Date('2026-12-12T01:30:00Z')), false); // 19:30
});

test('leToca espera la pausa entre publicaciones más el desfase', () => {
  const estado = { publicadas: { soledad: { 'ED-0001': '2026-12-11T17:20:00.000Z' } } }; // 11:20
  assert.equal(leToca(estado, 'soledad', config, new Date('2026-12-11T18:04:00Z')), false); // 44 min después
  assert.equal(leToca(estado, 'soledad', config, new Date('2026-12-11T18:05:00Z')), true);  // 45 min
  assert.equal(leToca(estado, 'soledad', config, new Date('2026-12-11T18:05:00Z'), 5 * 60_000), false);
  assert.equal(leToca(estado, 'romero', config, new Date('2026-12-11T17:21:00Z')), true, 'la pausa es por tienda');
});

test('#1157: el desfase al azar llega a 10 minutos pero nunca pasa de la pausa', () => {
  assert.equal(desfaseMaxMs({ minutosEntre: 45 }), 10 * 60_000);
  assert.equal(desfaseMaxMs({ minutosEntre: 5 }), 5 * 60_000);
});

test('leToca no pasa el tope del día y el tope se reinicia al día siguiente de la tienda', () => {
  const estado = { publicadas: { soledad: { 'ED-0001': '2026-12-11T17:00:00.000Z', 'ED-0002': '2026-12-11T18:00:00.000Z' } } };
  assert.equal(resumenTienda(estado, 'soledad', new Date('2026-12-11T23:00:00Z')).hoyPublicadas, 2);
  assert.equal(leToca(estado, 'soledad', config, new Date('2026-12-11T23:00:00Z')), false);
  assert.equal(leToca(estado, 'soledad', config, new Date('2026-12-12T17:00:00Z')), true);
});

test('lo publicado a las 19:00 de ayer (ya 01:00 UTC de hoy) cuenta para ayer', () => {
  const estado = { publicadas: { soledad: { 'ED-0001': '2026-12-11T01:00:00.000Z' } } }; // 10/12 19:00 en tienda
  assert.equal(resumenTienda(estado, 'soledad', mediodia).hoyPublicadas, 0);
});

test('candidatas: solo las de esa tienda, sin las ya publicadas ahí ni las descartadas', () => {
  const piezas = [pieza('ED-0001', 100), pieza('ED-0002', 300, ['romero']), pieza('ED-0003', 200, ['soledad', 'romero']), pieza('ED-0004', 50)];
  const estado = { publicadas: { soledad: { 'ED-0001': '2026-12-11T17:00:00.000Z' } } };
  assert.deepEqual(candidatas(piezas, estado, 'soledad', config, new Set(['ED-0004'])).map((p) => p.codigo), ['ED-0003']);
  assert.deepEqual(candidatas(piezas, estado, 'romero', config).map((p) => p.codigo), ['ED-0002', 'ED-0003'], 'publicada en Soledad sigue pendiente en Romero');
  assert.deepEqual(candidatas(piezas, estado, 'salk', config), []);
});

test('candidatas: orden por precio (mayor primero, empate por código) o el del catálogo', () => {
  const piezas = [pieza('ED-0009', 100), pieza('ED-0002', 300), pieza('ED-0001', 300)];
  const vacio = { publicadas: {} };
  assert.deepEqual(candidatas(piezas, vacio, 'soledad', config).map((p) => p.codigo), ['ED-0001', 'ED-0002', 'ED-0009']);
  assert.deepEqual(candidatas(piezas, vacio, 'soledad', { ...config, orden: 'reciente' }).map((p) => p.codigo), ['ED-0009', 'ED-0002', 'ED-0001']);
  assert.deepEqual(piezas.map((p) => p.codigo), ['ED-0009', 'ED-0002', 'ED-0001'], 'no reordena la lista recibida');
});

test('avisoInterruptor (#1159) solo habla cuando el estado cambia, no cada minuto', () => {
  assert.equal(avisoInterruptor(undefined, false), 'Apagado desde /cm; no publico.');
  assert.equal(avisoInterruptor(undefined, true), 'Encendido desde /cm; publico.');
  assert.equal(avisoInterruptor(false, false), null);
  assert.equal(avisoInterruptor(true, true), null);
  assert.equal(avisoInterruptor(true, false), 'Apagado desde /cm; no publico.');
  assert.equal(avisoInterruptor(false, true), 'Encendido desde /cm; publico.');
});
