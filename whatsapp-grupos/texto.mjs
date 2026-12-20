// El texto que acompaña a cada foto es el MISMO que arma /vender para compartir una pieza (#985): nombre con remate,
// talla, precio (y «antes») y código. Se importa de la app para que el grupo y quien vende digan lo mismo.
import { textoWhatsApp } from '../app/public/vender.js';

const NOMBRES = { soledad: 'Soledad', romero: 'Coronel Romero', salk: 'Av. Salk' };

/** #1152: abre el chat con el asistente oficial con el mensaje ya escrito y el código de la pieza. */
export const enlaceLoQuiero = (asistente, codigo) => `https://wa.me/${asistente}?text=${encodeURIComponent(`Quiero la ${codigo}`)}`;

/**
 * En modo prueba todo cae en un solo grupo: la primera línea dice a qué tienda habría ido.
 * Con `asistente` (config `whatsapp_asistente`) el texto termina con el enlace «Lo quiero»; sin él queda igual que /vender.
 */
export function textoPieza(pieza, { modo, tienda, asistente = '' }) {
  const base = textoWhatsApp([pieza]);
  const texto = asistente ? `${base}\n\nLo quiero 👉 ${enlaceLoQuiero(asistente, pieza.codigo)}` : base;
  return modo === 'prueba' ? `[Prueba · ${NOMBRES[tienda] ?? tienda}]\n${texto}` : texto;
}
