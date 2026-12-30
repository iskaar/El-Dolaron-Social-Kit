// Reglas del anuncio de una promoción (#777), iguales en la pantalla (/cm) y en el servidor (anuncios.ts). Funciones puras.
// Es solo el anuncio: nada de aquí toca un precio, un descuento ni los Dolarones.
import { CATEGORIAS } from './categorias.js';

/** Letras como máximo. El título cabe en un renglón de la franja del sitio en un celular, junto con «hasta el 27 dic». */
export const TOPES = { titulo: 32, oferta: 90, condiciones: 400 };
/** Días que puede durar: atrapa un año mal escrito, que dejaría la promoción anunciada de más. */
export const DIAS_MAXIMO = 92;
const SITIO = 'https://eldolaron.com/';

const DIA = /^\d{4}-\d{2}-\d{2}$/;
/** AAAA-MM-DD que existe en el calendario (31 de febrero, no). */
export const esDia = (d) => typeof d === 'string' && DIA.test(d) && !Number.isNaN(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
/** «27 de diciembre», con el año cuando no es el de `hoy`. */
export const diaEscrito = (d, hoy = d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('es-MX',
  { timeZone: 'UTC', day: 'numeric', month: 'long', ...(d.slice(0, 4) === hoy.slice(0, 4) ? {} : { year: 'numeric' }) });

/** A dónde puede llevar: el catálogo o un departamento de eldolaron.com. Lista cerrada; nunca una dirección escrita a mano. */
export const ENLACES = [['', 'Sin enlace'], ['catalogo', 'Todo el catálogo'], ...CATEGORIAS];
export function enlaceDe(clave) {
  if (clave === 'catalogo') return { categoria: null, texto: 'Ver el catálogo', url: `${SITIO}#catalogo` };
  const nombre = CATEGORIAS.find(([c]) => c === clave)?.[1];
  return nombre ? { categoria: clave, texto: `Ver ${nombre[0].toLowerCase()}${nombre.slice(1)}`, url: `${SITIO}?categoria=${clave}#catalogo` } : null;
}

/** 'quitado', 'terminado', 'vigente' o 'programado', según el día de la tienda. */
export const estadoDe = (a, hoy) => a.retirado_en ? 'quitado' : a.hasta < hoy ? 'terminado' : a.desde <= hoy ? 'vigente' : 'programado';

/** Solo texto en un renglón: sin saltos, dobles espacios ni caracteres invisibles. */
const limpio = (t) => typeof t === 'string' ? t.normalize('NFC').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\p{Cf}+/gu, '').replace(/ {2,}/g, ' ').trim() : '';
const TEXTOS = [['titulo', 'Escribe el título.', 'El título tiene'], ['oferta', 'Escribe la oferta.', 'La oferta tiene'],
  ['condiciones', 'Escribe las condiciones.', 'Las condiciones tienen']];

/** Los campos del anuncio, limpios. No dice si son válidos (`errorDeAnuncio`). */
export const campos = (d) => ({
  titulo: limpio(d?.titulo), oferta: limpio(d?.oferta), condiciones: limpio(d?.condiciones),
  desde: String(d?.desde ?? ''), hasta: String(d?.hasta ?? ''), enlace: String(d?.enlace ?? ''),
});

/**
 * Por qué no se puede publicar, en palabras de quien lo escribe; '' si está bien. `a` sale de `campos`.
 * `desdeAnterior`: al cambiar uno que ya empezó, su primer día puede quedarse como estaba aunque ya haya pasado.
 */
export function errorDeAnuncio(a, hoy, desdeAnterior = '') {
  for (const [campo, falta, tiene] of TEXTOS) {
    if (a[campo].length < 3) return falta;
    if (a[campo].length > TOPES[campo]) return `${tiene} ${a[campo].length} letras; el máximo es ${TOPES[campo]}.`;
    if (/[<>]/.test(a[campo])) return `${tiene} un signo < o >. Escribe solo texto.`;
  }
  if (!esDia(a.desde)) return 'Escoge el primer día.';
  if (!esDia(a.hasta)) return 'Escoge el último día.';
  if (a.hasta < a.desde) return 'El último día no puede ser antes que el primero.';
  if (a.hasta < hoy) return 'El último día ya pasó.';
  if (a.desde < hoy && a.desde !== desdeAnterior) return 'El primer día ya pasó. Pon hoy o un día que venga.';
  if ((Date.parse(a.hasta) - Date.parse(a.desde)) / 86_400_000 + 1 > DIAS_MAXIMO) return `Puede durar hasta ${DIAS_MAXIMO} días. Revisa las fechas.`;
  if (!ENLACES.some(([clave]) => clave === a.enlace)) return 'Escoge el enlace de la lista.';
  return '';
}

/** El que ya ocupa alguno de esos días (solo se ve uno a la vez), o undefined. */
export const chocaCon = (a, otros, id = '') => otros.find((o) => o.id !== id && !o.retirado_en && o.desde <= a.hasta && o.hasta >= a.desde);
export const avisoDeChoque = (o, hoy) => `Ya hay un anuncio esos días: «${o.titulo}», del ${diaEscrito(o.desde, hoy)} al ${diaEscrito(o.hasta, hoy)}. Solo se ve uno a la vez: cambia las fechas o quita ese primero.`;
