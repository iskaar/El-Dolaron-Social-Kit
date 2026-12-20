// Mensajes con botones de WhatsApp (Issue #1034). Un mensaje es un texto o { cuerpo, botones?, enlace?, imagen? }:
//   botones → hasta 3 botones de respuesta ({ id, title }); su toque llega como mensaje `interactive` (button_reply).
//   enlace  → UN botón de enlace { titulo, url, directo? } (cta_url); `imagen` es su encabezado (URL pública). `directo` (#1044) es el enlace
//             sin medir: el respaldo en texto y el historial lo usan en lugar de `url`.
// Límites de Meta: 3 botones, título ≤ 20, id ≤ 256, cuerpo ≤ 1024. Solo se mandan dentro de las 24 h de un mensaje del cliente.
export const comoMensaje = (m) => (typeof m === 'string' ? { cuerpo: m } : m);
export const esInteractivo = (m) => Boolean(m.botones || m.enlace);

/** Carga de la API de Meta (sin `messaging_product` ni `to`). */
export const cargaDe = (m) => (m.botones ? {
  type: 'interactive',
  interactive: { type: 'button', body: { text: m.cuerpo },
    action: { buttons: m.botones.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })) } },
} : m.enlace ? {
  type: 'interactive',
  interactive: { type: 'cta_url', ...(m.imagen ? { header: { type: 'image', image: { link: m.imagen } } } : {}), body: { text: m.cuerpo },
    action: { name: 'cta_url', parameters: { display_text: m.enlace.titulo, url: m.enlace.url } } },
} : { type: 'text', text: { body: m.cuerpo } });

const lista = (t) => (t.length > 1 ? `${t.slice(0, -1).join(', ')} o ${t.at(-1)}` : t.join(''));

/** Texto corto equivalente si Meta rechaza el interactivo: los enlaces en claro y los botones como opciones para escribir. */
export const respaldoDe = (x) => ((m) => m.botones ? `${m.cuerpo}\nEscribe: ${lista(m.botones.map((b) => b.title))}.`
  : m.enlace ? `${m.cuerpo}\n${m.enlace.titulo}: ${m.enlace.directo ?? m.enlace.url}` : m.cuerpo)(comoMensaje(x));

/** Versión legible para el historial y para /mensajes: incluye los títulos de los botones. */
export const legibleDe = (x) => ((m) => m.botones ? `${m.cuerpo}\n[Botones: ${m.botones.map((b) => b.title).join(' | ')}]`
  : m.enlace ? `${m.cuerpo}\n[Botón: ${m.enlace.titulo}] ${m.enlace.directo ?? m.enlace.url}` : m.cuerpo)(comoMensaje(x));
