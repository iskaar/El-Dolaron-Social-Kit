import assert from 'node:assert/strict';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { anotar, estadoVacio, guardarEstado, leerEstado, podar, rutaEstado } from './estado.mjs';

test('un archivo por modo; sin archivo el estado está vacío', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grupos-'));
  assert.notEqual(rutaEstado(dir, 'prueba'), rutaEstado(dir, 'produccion'));
  assert.deepEqual(await leerEstado(rutaEstado(dir, 'prueba')), estadoVacio());
});

test('anotar no modifica el estado recibido y guardar/leer conserva todo, sin dejar temporales', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grupos-'));
  const ruta = rutaEstado(dir, 'prueba');
  const antes = estadoVacio();
  const despues = anotar(anotar(antes, 'soledad', 'ED-0001', new Date('2026-12-11T17:00:00Z')), 'romero', 'ED-0001', new Date('2026-12-11T17:05:00Z'));
  assert.deepEqual(antes, estadoVacio());
  await guardarEstado(ruta, despues);
  assert.deepEqual(await leerEstado(ruta), { publicadas: { soledad: { 'ED-0001': '2026-12-11T17:00:00.000Z' }, romero: { 'ED-0001': '2026-12-11T17:05:00.000Z' } } });
  assert.deepEqual(await readdir(dir), ['estado-prueba.json']);
});

test('un estado ilegible NO se toma como vacío (republicaría todo)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grupos-'));
  await writeFile(rutaEstado(dir, 'prueba'), '{"publicadas":');
  await assert.rejects(leerEstado(rutaEstado(dir, 'prueba')));
  await writeFile(rutaEstado(dir, 'prueba'), '{"otra":1}');
  await assert.rejects(leerEstado(rutaEstado(dir, 'prueba')), /formato/);
});

test('podar olvida lo de hace más de 45 días y conserva lo demás', () => {
  const estado = { publicadas: { soledad: { 'ED-0001': '2026-10-01T17:00:00.000Z', 'ED-0002': '2026-12-01T17:00:00.000Z' } } };
  assert.deepEqual(podar(estado, new Date('2026-12-11T17:00:00Z')), { publicadas: { soledad: { 'ED-0002': '2026-12-01T17:00:00.000Z' } } });
});
