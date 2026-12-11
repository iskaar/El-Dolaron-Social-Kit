// El texto que acompaña a cada foto es el MISMO que arma /vender para compartir una pieza (#985): nombre con remate,
// talla, precio (y «antes») y código. Se importa de la app para que el grupo y quien vende digan lo mismo.
import { textoWhatsApp } from '../app/public/vender.js';

const NOMBRES = { soledad: 'Soledad', romero: 'Coronel Romero', salk: 'Av. Salk' };

/** En modo prueba todo cae en un solo grupo: la primera línea dice a qué tienda habría ido. */
export function textoPieza(pieza, { modo, tienda }) {
  const texto = textoWhatsApp([pieza]);
  return modo === 'prueba' ? `[Prueba · ${NOMBRES[tienda] ?? tienda}]\n${texto}` : texto;
}
