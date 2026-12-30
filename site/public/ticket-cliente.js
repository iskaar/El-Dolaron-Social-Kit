// Ticket del cliente de la compra con tarjeta (#1118, docs/PAGO-EN-LINEA-MERCADO-PAGO.md §6.1). Lo abre desde su correo, en /pedido/<clave>
// (host público, sin sesión): la clave de la URL es su única credencial y esta página solo la manda a GET /api/en-linea/ticket/<clave>.
// El nombre no es `ticket.js`: ese es el desglose de tickets cobrados de la caja y de Reportes (solo del personal).
// `vistaDe` es pura y se prueba sin DOM (src/ticket.test.ts); lo demás solo pinta con textContent: los nombres de las piezas son texto, nunca HTML.
import qrcode from './vendor/qrcode-generator.js';
import { pesos } from './vender.js';
import { fechaCorta, WHATSAPP } from './catalogo-ficha.js';
import { quitarRuta, cancelarRuta, resultadoDeCancelar } from './pedidos-por-pagar.js';
import { API_PORTAL } from './origen-compra.js';

const SONDEO_MS = 20_000;
const BANCO = 'Tu banco puede tardar varios días en reflejarlo.';

/**
 * Lo que dice el ticket en cada estado, sin tocar el DOM. `titulo`; `lineas`: los párrafos; `piezas`: lo que lleva el pedido y, tachado,
 * lo que no se encontró con lo que se le reembolsa; `pagar`: el enlace de vuelta a Mercado Pago (solo https) o null; `ayuda`: el WhatsApp de la tienda con su folio, solo en un cancelado sin pago registrado o con dinero sin devolver; `qr`: el texto del
 * código, solo cuando está listo para entregar.
 */
export function vistaDe(t) {
  const folio = `P-${t.folio}`;
  const suma = t.lineas.reduce((s, l) => s + l.precio, 0);
  const envio = t.total > 0 ? t.total - suma : 0;
  const piezas = [
    ...t.lineas.map((l) => ({ texto: `${l.nombre} · ${pesos(l.precio)}`, tachada: false })),
    ...(envio > 0 ? [{ texto: `Envío · ${pesos(envio)}`, tachada: false }] : []),
    ...t.faltantes.map((f) => ({ texto: `${f.nombre} · reembolso ${pesos(f.importe)}`, tachada: true })),
  ];
  // «Te reembolsamos» solo lo que Mercado Pago ya devolvió; lo pendiente (o que falló y se reintenta), en futuro.
  // `devuelto_aparte`: Mercado Pago no lo aceptó y la tienda lo devuelve por su cuenta; no se afirma que ya llegó ni que fue a la tarjeta.
  const porReembolsar = t.por_reembolsar ?? 0, aparte = t.devuelto_aparte ?? 0, hecho = t.reembolsado - porReembolsar - aparte;
  const reembolsos = (por) => [
    ...(hecho > 0 ? [`Te reembolsamos ${pesos(hecho)} a tu tarjeta${por}. ${BANCO}`] : []),
    ...(porReembolsar > 0 ? [`Vamos a reembolsarte ${pesos(porReembolsar)}.`] : []),
    ...(aparte > 0 ? [`La tienda te devuelve ${pesos(aparte)} directamente, no por Mercado Pago. Si no lo has recibido, escríbenos por WhatsApp con tu folio ${folio}.`] : []),
  ];
  const sale = t.viernes_envio ? `Sale el viernes ${fechaCorta(t.viernes_envio)}.` : 'Sale en el envío del viernes.';
  const recoge = `Recoge en ${t.recoge_en_nombre}.`;
  const pagado = pesos(t.total + t.reembolsado);
  const total = `Total pagado: ${pesos(t.total)}`;
  const reembolso = reembolsos(' por lo que no encontramos');
  const vista = (titulo, lineas, extra = {}) => ({ titulo: `Pedido ${folio} · ${titulo}`, lineas, piezas, pagar: null, ayuda: null, qr: null, ...extra });
  switch (t.estado) {
    case 'por_pagar':
      return vista('Por pagar', [
        `Total ${pesos(t.total)}.`,
        'Te guardamos tus piezas 30 minutos para que pagues con tarjeta. Si no pagas a tiempo, vuelven al catálogo.',
        'Si ya pagaste, espera un momento: esta página se actualiza sola.',
      ], { pagar: /^https:\/\//.test(t.url_pago ?? '') ? t.url_pago : null });
    case 'confirmando':
      return vista('Confirmando', [
        `Recibimos tu pago de ${pagado}.`,
        'Estamos confirmando tus piezas en la tienda. Te avisamos por correo.',
        t.entrega === 'envio' ? 'Lo enviamos en cuanto las confirmemos (los envíos salen los viernes).' : recoge, ...reembolso,
      ]);
    case 'confirmado':
      return vista('Confirmado', [
        'Confirmamos todas tus piezas.',
        t.entrega === 'envio' ? sale : `Te avisamos por correo cuando estén listas para recogerse en ${t.recoge_en_nombre}.`,
        total, ...reembolso,
      ]);
    case 'listo':
      return vista('Listo para recoger', [
        'Enséñalo en caja para recoger.', recoge,
        ...(t.clave_corta ? [`Clave: ${t.clave_corta} (si el lector no lee el código, díctala en caja).`] : []),
        total, ...reembolso,
      ], { qr: t.qr ?? null });
    case 'enviado':
      return vista('Enviado', ['Tu pedido va en camino.', ...(t.guia ? [`Guía: ${t.guia}`] : []), total, ...reembolso]);
    case 'entregado':
      return vista('Entregado', ['Pedido entregado. Gracias por tu compra.', total, ...reembolso]);
    default: {   // cancelado: sin lista de piezas (ya no son un pedido vivo)
      const base = { piezas: [] };
      const whatsapp = `${WHATSAPP}?text=${encodeURIComponent(`Hola, mi pedido ${folio} se canceló y quiero revisar mi pago.`)}`;
      // Sin pago registrado la app no sabe si Mercado Pago cobró algo que nunca le avisó: no afirma que no se cobró.
      if (!t.cobrado)
        return vista('Cancelado', [`Este pedido se canceló porque no recibimos tu pago. Si pagaste, escríbenos por WhatsApp con tu folio ${folio}.`], { ...base, ayuda: whatsapp });
      if (t.sin_reembolsar === 0)
        return vista('Cancelado', ['Cancelamos tu pedido.', ...reembolsos('')], base);
      // Cobrado y sin devolver todo (por ejemplo, la tienda lo canceló ya confirmado): no se promete nada; se revisa a mano.
      return vista('Cancelado', [`Cancelamos tu pedido ${folio}. Escríbenos por WhatsApp con tu folio ${folio} y revisamos tu pago.`], { ...base, ayuda: whatsapp });
    }
  }
}

/* ---------- la página (solo en el navegador) ---------- */

/** El pago que Mercado Pago agrega al regresar al cliente (`payment_id`, o `collection_id`): el servidor lo vuelve a pedir a Mercado Pago. */
const pagoDeLaUrl = (busqueda) => {
  const q = new URLSearchParams(busqueda);
  return [q.get('payment_id'), q.get('collection_id'), q.get('pago')].find((v) => /^\d{1,20}$/.test(v ?? '')) ?? null;
};

function arrancar() {
  const $ = (id) => document.getElementById(id);
  const clave = location.pathname.split('/').pop();
  const estado = (texto, error = false) => { $('estado').textContent = texto; $('estado').classList.toggle('error', error); };
  const parrafos = (contenedor, textos) => contenedor.replaceChildren(...textos.map((texto) => {
    const p = document.createElement('p');
    p.textContent = texto;
    return p;
  }));

  function pintar(t) {
    const v = vistaDe(t);
    $('ticket-titulo').textContent = v.titulo;
    parrafos($('ticket-lineas'), v.lineas);
    $('ticket-piezas').replaceChildren(...v.piezas.map((pieza) => {
      const li = document.createElement('li');
      li.textContent = pieza.texto;
      li.classList.toggle('tachada', pieza.tachada);
      return li;
    }));
    $('ticket-ayuda').hidden = !v.ayuda;
    if (v.ayuda) $('ticket-ayuda').href = v.ayuda;
    $('ticket-pagar').hidden = !v.pagar;
    if (v.pagar) $('ticket-pagar').href = v.pagar;
    // #1130: «Cancelar pedido» solo mientras espera pago. Un ticket que ya no lo espera sale también de «Pedidos por pagar» de este navegador.
    const cancelar = $('ticket-cancelar-abrir');
    if (cancelar) cancelar.hidden = t.estado !== 'por_pagar';
    if (t.estado !== 'por_pagar') quitarRuta(location.pathname);
    $('ticket-qr').hidden = !v.qr;
    if (v.qr) {
      const qr = qrcode(0, 'M'); qr.addData(v.qr); qr.make();
      // margin 4 = zona muda mínima del estándar; el tamaño lo da el CSS.
      $('qr').innerHTML = qr.createSvgTag({ cellSize: 1, margin: 4, scalable: true });
    }
    $('ticket').hidden = false;
    estado('');
  }

  // #1130: cancelar con su diálogo propio, sin el cuadro del navegador. Con el HTML viejo en caché y este script nuevo faltan los nodos: no hay botón y nada se rompe.
  const dialogo = $('ticket-cancelar'), confirmar = $('ticket-cancelar-si'), falla = $('ticket-cancelar-error');
  $('ticket-cancelar-abrir')?.addEventListener?.('click', () => { falla.textContent = ''; dialogo.showModal(); });
  $('ticket-cancelar-no')?.addEventListener?.('click', () => dialogo.close());
  confirmar?.addEventListener?.('click', async () => {
    confirmar.disabled = true; falla.textContent = '';
    try {
      const respuesta = await cancelarRuta(location.pathname);
      const v = resultadoDeCancelar(respuesta, respuesta.cuerpo?.folio ?? '');
      if (v.quitar) quitarRuta(location.pathname);
      if (v.listo || v.quitar) {
        dialogo.close();
        if (respuesta.cuerpo?.estado) pintar(respuesta.cuerpo);   // el ticket como quedó (cancelado, o ya pagado si el pago ganó)
        if (v.listo) parrafos($('ticket-lineas'), ['Cancelaste este pedido. Las piezas ya volvieron a la venta.']);
        estado(v.listo ? '' : v.texto, !v.listo);
      } else falla.textContent = v.texto;
    } catch (e) {
      falla.textContent = e instanceof TypeError ? 'No pudimos conectar. Revisa tu red e intenta de nuevo: no se cobra nada.' : 'No pudimos cancelar. Intenta de nuevo.';
    } finally { confirmar.disabled = false; }
  });

  async function ciclo(pago) {
    let siguiente = true;
    try {
      const r = await fetch(`${API_PORTAL}/api/en-linea/ticket/${encodeURIComponent(clave)}${pago ? `?pago=${pago}` : ''}`, { cache: 'no-store', headers: { accept: 'application/json' } });
      if (r.status === 404) {
        siguiente = false;
        estado('No encontramos este pedido. Revisa que el enlace de tu correo esté completo.', true);
      } else if (!r.ok) {
        throw new Error('ticket');
      } else {
        const t = await r.json();
        pintar(t);
        siguiente = t.estado === 'por_pagar' || t.estado === 'confirmando';
        // Mientras siga por pagar, cada sondeo vuelve a mandar el pago: si el primero no se pudo leer en Mercado Pago, el siguiente lo reintenta.
        if (t.estado !== 'por_pagar') pago = null;
      }
    } catch {
      estado('No pudimos actualizar tu pedido. Lo intentamos de nuevo en unos segundos.', true);
    }
    if (siguiente) setTimeout(() => ciclo(pago), SONDEO_MS);
  }

  const pago = pagoDeLaUrl(location.search);
  // La clave es de quien tiene el enlace: sin lo que Mercado Pago le agregó, para que lo que se comparta sea solo el enlace del ticket.
  if (location.search) history.replaceState(null, '', location.pathname);
  ciclo(pago);
}

if (typeof document !== 'undefined') arrancar();
