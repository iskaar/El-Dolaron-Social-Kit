/**
 * #1260: la lista de etiquetas de una sucursal. Aquí solo el orden reclamar → imprimir → soltar; el papel sale por etiquetera.js (mismo camino
 * y misma calibración que en Soledad) y «quién la saca» lo decide la base (etiquetas_deuda): dos computadoras no imprimen la misma.
 */

/**
 * @param api (metodo, cuerpo) => respuesta JSON de /api/etiquetas-tienda; lanza si falla
 * @param imprimir () => true solo si salieron TODAS las copias
 * @param recordar (reclamo | null) guarda el reclamo en curso ({ id: hora }) para soltarlo si la página se cierra a media impresión
 * @returns 'impresa' | 'otra' (ya la sacó otra computadora o volvió a cambiar) | 'pendiente' (no salió completa: sigue en la lista) |
 *   'sin_soltar' (no salió y no se pudo avisar: se suelta sola al volver a abrir la página con red)
 */
export async function imprimirUna(id, { api, imprimir, recordar }) {
  const r = await api('POST', { ids: [id] });
  if (!r.reclamadas.includes(id)) return 'otra';
  const reclamo = { [id]: r.ahora };
  recordar(reclamo);
  let salio = false;
  try { salio = await imprimir(); } catch (error) { if (!await soltar(api, reclamo, recordar)) return 'sin_soltar'; throw error; }
  if (salio) { recordar(null); return 'impresa'; }
  return await soltar(api, reclamo, recordar) ? 'pendiente' : 'sin_soltar';
}

/** «No salió»: regresa a la lista. false si no se pudo avisar (el reclamo se queda recordado). */
export async function soltar(api, reclamo, recordar) {
  try { await api('DELETE', { ids: Object.keys(reclamo), etiquetas_en: reclamo }); } catch { return false; }
  recordar(null);
  return true;
}
