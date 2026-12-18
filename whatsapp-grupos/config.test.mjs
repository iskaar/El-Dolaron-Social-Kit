import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { destinos, validarConfig } from './config.mjs';

const ejemplo = JSON.parse(await readFile(new URL('./config.ejemplo.json', import.meta.url), 'utf8'));
const G = (n) => `12036300000000000${n}@g.us`;

test('el ejemplo arranca en modo prueba y solo le falta el grupo de prueba', () => {
  assert.equal(ejemplo.modo, 'prueba');
  assert.throws(() => validarConfig(ejemplo), /falta "grupo_prueba"/);
  const c = validarConfig({ ...ejemplo, grupo_prueba: G(1) });
  assert.deepEqual({ desde: c.desde, hasta: c.hasta, maxPorDia: c.maxPorDia, minutosEntre: c.minutosEntre }, { desde: 660, hasta: 1170, maxPorDia: 8, minutosEntre: 45 });
});

test('en prueba TODAS las tiendas van al grupo de prueba, aunque los grupos reales estén configurados', () => {
  const c = validarConfig({ ...ejemplo, grupo_prueba: G(1), grupos: { soledad: G(2), romero: G(3), salk: G(4) } });
  assert.deepEqual(destinos(c), [{ tienda: 'soledad', jid: G(1) }, { tienda: 'romero', jid: G(1) }, { tienda: 'salk', jid: G(1) }]);
});

test('en producción solo salen las tiendas con grupo, cada una al suyo', () => {
  assert.throws(() => validarConfig({ ...ejemplo, modo: 'produccion' }), /falta al menos un grupo/);
  const c = validarConfig({ ...ejemplo, modo: 'produccion', grupo_prueba: G(1), grupos: { soledad: G(2), romero: '', salk: G(4) } });
  assert.deepEqual(destinos(c), [{ tienda: 'soledad', jid: G(2) }, { tienda: 'salk', jid: G(4) }]);
});

test('rechaza valores fuera de rango y los reporta juntos', () => {
  assert.throws(() => validarConfig({ ...ejemplo, grupo_prueba: '5214440000000@s.whatsapp.net', catalogo: 'http://x', dias: 0, max_por_dia: 500,
    minutos_entre_publicaciones: 1, orden: 'azar', horario: { desde: '20:00', hasta: '11:00' }, grupos: { centro: G(1) } }),
  (e) => ['"catalogo"', '"grupos.centro"', '"grupo_prueba"', '"dias"', '"max_por_dia"', '"minutos_entre_publicaciones"', '"orden"', '"horario"'].every((x) => e.message.includes(x)));
  assert.throws(() => validarConfig({ ...ejemplo, grupo_prueba: G(1), modo: 'real' }), /"modo"/);
  assert.equal(validarConfig({ ...ejemplo, grupo_prueba: G(1), max_por_dia: 120 }).maxPorDia, 120); // #1157: todas las piezas de una tienda
  assert.throws(() => validarConfig([]), /objeto/);
});

test('#1152: "whatsapp_asistente" es opcional; con valor, solo dígitos con lada de país', () => {
  assert.equal(validarConfig({ ...ejemplo, grupo_prueba: G(1) }).asistente, '');
  const { whatsapp_asistente: _, ...sinCampo } = ejemplo;
  assert.equal(validarConfig({ ...sinCampo, grupo_prueba: G(1) }).asistente, '');
  assert.equal(validarConfig({ ...ejemplo, grupo_prueba: G(1), whatsapp_asistente: '5214440000000' }).asistente, '5214440000000');
  for (const malo of ['444 000 0000', '+5214440000000', '4440000000', 5214440000000])
    assert.throws(() => validarConfig({ ...ejemplo, grupo_prueba: G(1), whatsapp_asistente: malo }), /"whatsapp_asistente"/);
});
