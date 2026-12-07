// Respuestas fijas del FAQ aprobado por Isaac (Issues #285, #497, #583 y #1025). Datos de las 3
// sucursales (dirección, horario, mapa y grupo) de sucursales.mjs, que una prueba compara con el sitio.
// Apartado y envío salen de site/public/index.html (#visitanos y «Cómo comprar»). No hay promoción
// vigente (la inauguración terminó, #583). Precios y existencias no están aquí: caen en el respaldo o en el modelo.
import { BIENVENIDA, ENLACES, LISTA_GRUPOS, LISTA_HORARIOS, LISTA_TIENDAS, PREGUNTA_TIENDA, fichaDe, sucursalesEn } from './sucursales.mjs';

const normalizar = (texto) => texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^\p{L}\p{N}\s]/gu, ' ');

const APARTADO = 'Sí apartamos: dejas $100 (o el total si cuesta menos) y te la guardamos 7 días; la recoges en cualquiera de las 3 tiendas. Escríbenos qué te interesa y el equipo te confirma.';
const ENVIO = 'Sí enviamos a todo el país. Los envíos salen los viernes (pedidos hasta el jueves a las 8 p. m.): cuestan $99 y son gratis desde $1,000. Para apartar tu pieza se dejan $100 (o el total si cuesta menos). Escríbenos qué te interesa y el equipo te confirma el pedido.';

const RESPUESTAS = [
  // Issue #583: sin promo vigente. Sigue primero para que «¿a qué hora es la inauguración?» no caiga en horario.
  { clave: 'promo', palabras: ['inauguracion', 'inaguracion', 'promocion', 'promociones', 'promo', 'promos', 'descuento', 'descuentos', 'ofertas', 'cupon', 'cien pesos', '100 pesos', 'oferta', 'primeras'],
    texto: `Por ahora no tenemos ninguna promoción vigente.
En los grupos de WhatsApp te enteras primero de lo que llega:
${LISTA_GRUPOS}
Y te esperamos en cualquiera de nuestras 3 tiendas. ${PREGUNTA_TIENDA}` },
  { clave: 'apartado', palabras: ['apartar', 'aparto', 'apartado', 'apartan', 'separar', 'separan', 'reservar'], texto: APARTADO },
  { clave: 'envio', palabras: ['envio', 'envios', 'enviar', 'envian', 'domicilio', 'entregan', 'mandan'], texto: ENVIO },
  // Con una sucursal nombrada (o dos), la ficha va antes que las respuestas generales de grupo, ubicación y horario.
  { sucursal: true },
  { clave: 'grupos', palabras: ['grupo', 'grupos', 'unirme', 'unirse', 'unirnos', 'enlaces', 'link', 'links'],
    texto: `Tenemos un grupo de WhatsApp por tienda:
${LISTA_GRUPOS}
Todos nuestros enlaces: ${ENLACES}` },
  { clave: 'ubicacion', palabras: ['ubicacion', 'ubicaciones', 'direccion', 'direcciones', 'donde', 'llegar', 'ubicados', 'calle', 'mapa', 'sucursal', 'sucursales', 'tiendas'],
    texto: `Tenemos 3 tiendas en San Luis Potosí:
${LISTA_TIENDAS}
${PREGUNTA_TIENDA}` },
  { clave: 'horario', palabras: ['horario', 'horarios', 'abren', 'abre', 'abierto', 'cierran', 'cierra', 'hora'],
    texto: `Cada tienda tiene su horario:
${LISTA_HORARIOS}
${PREGUNTA_TIENDA}` },
  { clave: 'telefono', palabras: ['telefono', 'numero', 'llamar', 'marcar', 'whatsapp'],
    texto: 'Puedes escribirnos por este WhatsApp o llamar al 444 543 7754. El teléfono fijo es 444 854 5980 (no es WhatsApp).' },
];
const SALUDO = { clave: 'saludo', palabras: ['hola', 'buenas', 'buenos', 'buen'], texto: BIENVENIDA };
const RESPALDO = 'Gracias por escribirnos. Eso lo confirma el equipo y te responde por este mismo chat durante el horario de las tiendas.';

const contiene = (palabras, texto) => palabras.some((p) => new RegExp(`\\b${p}\\b`).test(texto));

/**
 * Respuesta fija si el mensaje cae en el FAQ o es un saludo; null si hace falta el modelo (Issue #499).
 * El texto prellenado de los anuncios de Clic a WhatsApp empieza con «Hola», así que su bienvenida sale por
 * el saludo; cualquier otra pregunta, aunque venga de un anuncio, va al modelo (Issue #1025).
 * `clave` identifica la respuesta para el resumen anónimo (#1030): promo, apartado, envio, sucursal:<clave>, grupos,
 * ubicacion (también con dos o más tiendas nombradas), horario, telefono o saludo.
 */
export function respuestaFijaConClave(texto) {
  const limpio = normalizar(String(texto ?? ''));
  for (const r of RESPUESTAS) {
    if (r.sucursal) {
      const claves = sucursalesEn(limpio);
      if (claves.length === 1) return { clave: `sucursal:${claves[0]}`, texto: fichaDe(claves[0]) };
      if (claves.length > 1) return { clave: 'ubicacion', texto: `Tenemos 3 tiendas en San Luis Potosí:
${LISTA_TIENDAS}
${PREGUNTA_TIENDA}` };
    } else if (contiene(r.palabras, limpio)) return { clave: r.clave, texto: r.texto };
  }
  if (contiene(SALUDO.palabras, limpio)) return { clave: SALUDO.clave, texto: SALUDO.texto };
  return null;
}
export const respuestaFija = (texto) => respuestaFijaConClave(texto)?.texto ?? null;

/**
 * Issue #499: un mensaje corto que cae en el FAQ se contesta fijo, sin modelo (gratis, al instante
 * y siempre igual). Uno largo o que no cae va al modelo, aunque traiga una palabra del FAQ:
 * «¿dónde consigo talla M?» no es una pregunta de ubicación.
 */
export const PALABRAS_SIMPLE = 8;
export const esSimple = (texto) => String(texto ?? '').trim().split(/\s+/).filter(Boolean).length <= PALABRAS_SIMPLE;

/** Respuesta para un mensaje de texto del cliente. Nunca usa datos de clientes ni de inventario. */
export function respuestaPara(texto) {
  return respuestaFija(texto) ?? RESPALDO;
}
