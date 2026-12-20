// Conteo de alto valor (#1161): lo que /conteo hace sin DOM, para probarlo aparte.

/** El código que mandó el lector: solo dígitos («0006») es ED-000006, como en la caja; lo demás, en mayúsculas. */
export function codigoLeido(texto) {
  const limpio = String(texto ?? '').trim().toUpperCase();
  return /^\d{1,6}$/.test(limpio) ? `ED-${limpio.padStart(6, '0')}` : limpio;
}

/**
 * Una lectura suma 1 a lo contado de su pieza. `contados`: id -> número contado ('' o ausente = 0). Devuelve
 * `{ id, contado }` con el nuevo total, o null si el código no está en la lista (no es de alto valor o no es de esta tienda).
 */
export function sumarLectura(piezas, contados, texto) {
  const codigo = codigoLeido(texto);
  const pieza = piezas.find((p) => String(p.codigo ?? '').toUpperCase() === codigo);
  if (!pieza) return null;
  const antes = Number(contados[pieza.id]);
  return { id: pieza.id, contado: (Number.isInteger(antes) && antes >= 0 ? antes : 0) + 1 };
}

/** El día de la tienda (UTC-6, sin horario de verano) de una fecha: AAAA-MM-DD. El conteo de la noche no se cruza con el de mañana. */
export const diaTienda = (fecha = new Date()) => new Date(fecha.getTime() - 6 * 3_600_000).toISOString().slice(0, 10);

/** Llave del avance guardado en este aparato: una por tienda y por día de tienda. */
export const llaveConteo = (tienda, fecha = new Date()) => `conteo-avance:${tienda || 'cuenta'}:${diaTienda(fecha)}`;

/** Guarda lo contado (solo lo que tiene número). Sin almacenamiento (modo privado lleno), no pasa nada: el conteo sigue en pantalla. */
export function guardarAvance(almacen, llave, contados) {
  try {
    const limpio = Object.fromEntries(Object.entries(contados).filter(([, n]) => n !== '' && n !== null && n !== undefined)
      .map(([id, n]) => [id, Number(n)]).filter(([, n]) => Number.isInteger(n) && n >= 0 && n <= 9999));
    if (Object.keys(limpio).length) almacen.setItem(llave, JSON.stringify(limpio));
    else almacen.removeItem(llave);
  } catch { /* sin almacenamiento */ }
}

/** Lo guardado para esta llave, solo de piezas que siguen en la lista y con números válidos. Borra los avances de otros días. */
export function leerAvance(almacen, llave, piezas) {
  try {
    for (let i = almacen.length - 1; i >= 0; i -= 1) {
      const otra = almacen.key(i);
      if (otra?.startsWith('conteo-avance:') && otra !== llave && otra.slice(-10) !== llave.slice(-10)) almacen.removeItem(otra);
    }
    const guardado = JSON.parse(almacen.getItem(llave) ?? '{}');
    const ids = new Set(piezas.map((p) => p.id));
    return Object.fromEntries(Object.entries(guardado ?? {}).filter(([id, n]) => ids.has(id) && Number.isInteger(n) && n >= 0 && n <= 9999));
  } catch { return {}; }
}
