// Lo ya publicado, por tienda: { publicadas: { soledad: { 'ED-000001': '2026-12-11T17:00:00.000Z' } } }.
// Un archivo por modo (estado-prueba.json, estado-produccion.json): lo que se probó no cuenta como publicado en los grupos reales.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const DIAS_MEMORIA = 45; // muy por encima del máximo de "dias" (30): una pieza olvidada ya no puede volver a ser candidata
export const rutaEstado = (carpeta, modo) => join(carpeta, `estado-${modo}.json`);
export const estadoVacio = () => ({ publicadas: {} });

export async function leerEstado(ruta) {
  let texto;
  try { texto = await readFile(ruta, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return estadoVacio(); throw e; }
  // Un estado ilegible no se trata como vacío: eso republicaría todo. Que lo vea una persona.
  const e = JSON.parse(texto);
  if (!e || typeof e.publicadas !== 'object' || e.publicadas === null) throw new Error(`${ruta} no tiene el formato esperado.`);
  return e;
}

/** Devuelve un estado nuevo con la pieza anotada; no modifica el recibido. */
export function anotar(estado, tienda, codigo, ahora) {
  return { ...estado, publicadas: { ...estado.publicadas, [tienda]: { ...estado.publicadas[tienda], [codigo]: ahora.toISOString() } } };
}

export function podar(estado, ahora) {
  const limite = new Date(ahora.getTime() - DIAS_MEMORIA * 86_400_000).toISOString();
  return { ...estado, publicadas: Object.fromEntries(Object.entries(estado.publicadas)
    .map(([t, piezas]) => [t, Object.fromEntries(Object.entries(piezas).filter(([, cuando]) => cuando >= limite))])) };
}

/** Escritura atómica: archivo temporal + rename, para que un corte no deje el estado a medias. */
export async function guardarEstado(ruta, estado) {
  const tmp = `${ruta}.tmp`;
  await writeFile(tmp, JSON.stringify(estado), { mode: 0o600 });
  await rename(tmp, ruta);
}
