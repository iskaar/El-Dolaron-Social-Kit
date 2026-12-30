// «Pedidos por pagar» del portal (#1130, parte de #1118; docs/PAGO-EN-LINEA-MERCADO-PAGO.md §6.1).
//
// Quien abre el pago con tarjeta y no lo termina se queda con pedidos esperando pago que el correo no le enlaza (el correo sale al pagar). Este
// navegador guarda solo las RUTAS de sus tickets (`/pedido/<clave>`, nunca nombre, teléfono, correo ni dirección) en localStorage, hasta 5, y
// aquí se consultan, se muestran con «Pagar» y «Cancelar» y se olvidan en cuanto dejan de estar por pagar. Lo comparten apartar.js (guarda la
// ruta al ir a Mercado Pago y compara piezas antes de comprar) y la sección #por-pagar del portal. La clave es la credencial del ticket: va solo
// en la ruta de la API (nunca en un texto visible) y todo lo que viene del servidor se pinta con textContent.
import { pesos } from './vender.js';
import { API_PORTAL } from './origen-compra.js';

/** La forma de la ruta de un ticket (la clave son 43 caracteres base64url): lo guardado que no la tenga ni se consulta ni se abre. */
export const TICKET_RUTA = /^\/pedido\/[A-Za-z0-9_-]{43}$/;
/** localStorage: las rutas de los pedidos por pagar de este navegador, JSON, las más viejas primero. */
export const RUTAS_POR_PAGAR = 'pedidos-por-pagar';
/** sessionStorage de antes de #1130: una sola ruta por pestaña. Si existe, se adopta en la lista y se quita. */
const RUTA_VIEJA = 'ticket-en-linea';
export const TOPE_RUTAS = 5;

// Cada operación lee y escribe de nuevo (sin copia en memoria), así que dos pestañas no se pisan salvo en el mismo instante.
// ponytail: leer-y-escribir no es atómico; dos pestañas que guardan en el mismo milisegundo pueden perder una ruta. Mejora: Web Locks.
const leer = () => {
  try {
    const lista = JSON.parse(localStorage.getItem(RUTAS_POR_PAGAR) ?? '[]');
    return Array.isArray(lista) ? [...new Set(lista.filter((r) => typeof r === 'string' && TICKET_RUTA.test(r)))] : [];
  } catch { return []; }
};
const escribir = (lista) => {
  try { lista.length ? localStorage.setItem(RUTAS_POR_PAGAR, JSON.stringify(lista)) : localStorage.removeItem(RUTAS_POR_PAGAR); }
  catch { /* sin almacenamiento: la ruta no se guarda y el pedido se abre desde su pantalla de pago */ }
};

/** Las rutas guardadas (válidas, de la más vieja a la más nueva); adopta la de sessionStorage de antes. */
export function rutasGuardadas() {
  let lista = leer();
  try {
    const vieja = sessionStorage.getItem(RUTA_VIEJA);
    if (vieja !== null) {
      sessionStorage.removeItem(RUTA_VIEJA);
      if (TICKET_RUTA.test(vieja) && !lista.includes(vieja)) { lista = [...lista, vieja].slice(-TOPE_RUTAS); escribir(lista); }
    }
  } catch { /* sin sessionStorage */ }
  return lista;
}
/** Guarda la ruta como la más nueva; con más de 5, se van las más viejas. Una ruta que no parece de un ticket no se guarda. */
export function guardarRuta(ruta) {
  if (!TICKET_RUTA.test(String(ruta ?? ''))) return;
  escribir([...leer().filter((r) => r !== ruta), ruta].slice(-TOPE_RUTAS));
}
export function quitarRuta(ruta) { escribir(leer().filter((r) => r !== ruta)); }

const claveDe = (ruta) => ruta.slice('/pedido/'.length);

/**
 * Consulta el ticket de una ruta. `por_pagar` (con `ticket`): sigue esperando pago. `fuera`: otro estado o 404; la ruta se quita. `sin_respuesta`:
 * falla de red o 5xx; la ruta se queda (sin red no se borra nada).
 */
export async function consultarRuta(ruta) {
  try {
    const r = await fetch(`${API_PORTAL}/api/en-linea/ticket/${claveDe(ruta)}`, { cache: 'no-store', headers: { accept: 'application/json' } });
    if (r.status === 404) { quitarRuta(ruta); return { ruta, estado: 'fuera' }; }
    if (!r.ok) return { ruta, estado: 'sin_respuesta' };
    const ticket = await r.json();
    if (ticket?.estado !== 'por_pagar') { quitarRuta(ruta); return { ruta, estado: 'fuera' }; }
    return { ruta, estado: 'por_pagar', ticket };
  } catch { return { ruta, estado: 'sin_respuesta' }; }
}

/** Consulta todas las rutas guardadas, en paralelo (a lo más 5); sin rutas no hay red. */
export const consultarPendientes = () => Promise.all(rutasGuardadas().map(consultarRuta));

/** `POST /api/en-linea/ticket/<clave>/cancelar` → `{ estado, ... }`: el ticket como quedó y, si no se pudo cancelar, `error`. Con TypeError (sin red) lanza. */
export async function cancelarRuta(ruta) {
  const r = await fetch(`${API_PORTAL}/api/en-linea/ticket/${claveDe(ruta)}/cancelar`, { method: 'POST', cache: 'no-store', headers: { accept: 'application/json' } });
  const cuerpo = await r.json().catch(() => ({}));
  return { status: r.status, cuerpo };
}

/**
 * Lo que se hace con la respuesta de cancelar: `{ listo, quitar, texto }`. 200 cancelado: listo y la ruta se quita. 404 y 409 con un estado que
 * ya no es por pagar: la ruta se quita y el texto dice cómo quedó. 409 que sigue por pagar, 5xx: la ruta se queda y el texto es el del servidor.
 */
export function resultadoDeCancelar({ status, cuerpo }, folio) {
  if (status === 200 && cuerpo?.estado === 'cancelado') return { listo: true, quitar: true, texto: `Cancelaste el pedido P-${folio}. Las piezas ya volvieron a la venta.` };
  if (status === 404) return { listo: false, quitar: true, texto: 'Ya no encontramos este pedido.' };
  const quitar = status === 409 && !!cuerpo?.estado && cuerpo.estado !== 'por_pagar';
  return { listo: false, quitar, texto: cuerpo?.error || 'No pudimos cancelar. Intenta de nuevo.' };
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * Arma <section id="por-pagar"> (portal.html), con o sin sesión. Devuelve { cargar() }: vuelve a consultar los pedidos guardados. Se vuelve a
 * cargar solo al regresar a la pestaña o a la página (volver de Mercado Pago) y al volver la red. Con el HTML viejo en caché y este script
 * nuevo faltan nodos: sin la sección no hace nada.
 */
export function iniciarPorPagar() {
  const seccion = document.getElementById('por-pagar');
  if (!seccion) return { cargar: async () => {} };
  const q = (sel) => seccion.querySelector(sel);
  const lista = q('.por-pagar-lista'), aviso = q('.por-pagar-aviso'), falla = q('.por-pagar-falla');
  const dialogo = document.getElementById('por-pagar-cancelar');
  const pregunta = dialogo?.querySelector('.cancelar-pregunta'), error = dialogo?.querySelector('.cancelar-error'), confirmar = dialogo?.querySelector('.cancelar-si');
  let items = [], sinRespuesta = false, generacion = 0, aCancelar = null;

  function tarjeta(p) {
    const t = p.ticket;
    const li = el('li', 'por-pagar-item');
    li.append(el('p', 'por-pagar-folio', `P-${t.folio} · ${pesos(t.total)}`));
    const piezas = el('ul', 'apartado-piezas');
    piezas.append(...t.lineas.map((l) => el('li', '', `${l.nombre} · ${pesos(l.precio)}`)));
    li.append(piezas);
    const acciones = el('div', 'apartado-acciones');
    if (/^https:\/\//.test(t.url_pago ?? '')) {
      const pagar = el('a', 'boton-enlace por-pagar-pagar', 'Pagar');
      pagar.href = t.url_pago; pagar.rel = 'noopener';
      acciones.append(pagar);
    }
    const cancelar = el('button', 'secundario por-pagar-cancelar', 'Cancelar');
    cancelar.type = 'button';
    cancelar.setAttribute('aria-label', `Cancelar el pedido P-${t.folio}`);
    cancelar.addEventListener('click', () => abrirCancelar(p));
    acciones.append(cancelar);
    li.append(acciones);
    return li;
  }
  function pintar() {
    lista.replaceChildren(...items.map(tarjeta));
    if (falla) falla.textContent = sinRespuesta ? 'No pudimos revisar todos tus pedidos por pagar. Revisa tu red.' : '';
    seccion.hidden = !items.length && !sinRespuesta && !aviso.textContent;
  }

  async function cargar() {
    const mia = ++generacion;
    const r = await consultarPendientes();
    if (mia !== generacion) return;   // llegó una carga más nueva
    items = r.filter((x) => x.estado === 'por_pagar').reverse();   // el más nuevo primero
    sinRespuesta = r.some((x) => x.estado === 'sin_respuesta');
    if (!items.length) aviso.textContent = '';
    pintar();
  }

  function abrirCancelar(p) {
    aCancelar = p;
    if (!dialogo) return;
    pregunta.textContent = `¿Cancelar el pedido P-${p.ticket.folio}? ${p.ticket.lineas.length > 1 ? 'Las piezas vuelven' : 'La pieza vuelve'} a la venta. No se te cobra nada.`;
    error.textContent = '';
    dialogo.showModal();
  }
  confirmar?.addEventListener('click', async () => {
    const p = aCancelar;
    if (!p) return;
    confirmar.disabled = true; error.textContent = '';
    try {
      const veredicto = resultadoDeCancelar(await cancelarRuta(p.ruta), p.ticket.folio);
      if (veredicto.quitar) { quitarRuta(p.ruta); items = items.filter((x) => x.ruta !== p.ruta); }
      if (veredicto.listo || veredicto.quitar) { dialogo.close(); aviso.textContent = veredicto.texto; pintar(); }
      else error.textContent = veredicto.texto;
    } catch (e) {
      error.textContent = e instanceof TypeError ? 'No pudimos conectar. Revisa tu red e intenta de nuevo: no se cobra nada.' : 'No pudimos cancelar. Intenta de nuevo.';
    } finally { confirmar.disabled = false; }
  });
  dialogo?.querySelector('.cancelar-no')?.addEventListener('click', () => dialogo.close());

  addEventListener('pageshow', (e) => { if (e.persisted) cargar(); });
  addEventListener('online', () => cargar());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') cargar(); });
  cargar();
  return { cargar };
}
