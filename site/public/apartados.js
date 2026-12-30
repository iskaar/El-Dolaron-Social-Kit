// «Mis apartados» del monedero (Issue #669, B3 de #643; docs/UX-COMPRA.md §5).
//
// GET /api/portal/apartados trae los pedidos del teléfono del socio (también los que levantó la tienda por WhatsApp):
// aquí solo se pintan. Los textos de estado salen de funciones puras (estadoApartado, detalleApartado) para poder probarlas.
import { pesos, fechaLegible, agruparMias } from './vender.js';
import { APARTADO, fechaCorta } from './catalogo-ficha.js';
import { aPagarDe, textoUbicacion } from './apartar.js';

const HORA = 3_600_000;
// Un pedido del carrito (#681) trae varias piezas: los textos de abajo pasan al plural.
const varias = (p) => p.lineas?.length > 1;

/** Chip de estado: { clase, texto }. Cuenta regresiva en horas (P9 de REVENDEDORAS-UX): más de 6 h ámbar, 6 h o menos rojo. */
export function estadoApartado(p, ahora = Date.now()) {
  if (p.estado === 'cancelado') return { clase: 'cerrada', texto: '✕ Cancelado' };
  if (p.estado === 'vencido') return { clase: 'cerrada', texto: `✕ Vencido · ${varias(p) ? 'las piezas volvieron' : 'la pieza volvió'} a la venta` };
  if (p.estado === 'vendido') {
    if (p.entrega !== 'envio') return { clase: 'ok', texto: '✓ Compra completada' };
    return p.guia ? { clase: 'ok', texto: `✓ Enviado · guía ${p.guia}` }
      : { clase: 'ok', texto: `✓ Pagado · Se envía el viernes${p.viernes_envio ? ` ${fechaCorta(p.viernes_envio)}` : ''}` };
  }
  if (p.estado !== 'apartado') return { clase: 'cerrada', texto: String(p.estado) };
  const reporte = p.pago_reportado;
  if (reporte?.estado === 'pendiente') return { clase: 'aviso', texto: '⏳ Pago en revisión · la tienda lo está revisando' };
  if (p.saldo > 0) {
    return p.entrega === 'envio' ? { clase: 'aviso', texto: `✓ Pago recibido (${pesos(p.saldo)}) · completa el pago para el envío` }
      : p.lista_para_entregar === false ? { clase: 'aviso', texto: `✓ Pago recibido · tu pieza llega a ${p.recoge_en_nombre} en 24 horas desde tu pago; te avisamos` }
      : { clase: 'ok', texto: '✓ Pago recibido · Listo para recoger' };
  }
  // Un reporte rechazado no quita el plazo: el motivo va primero y la cuenta regresiva en el detalle.
  if (reporte?.estado === 'rechazado') return { clase: 'alerta', texto: `⚠ No encontramos tu pago${reporte.motivo ? `: ${reporte.motivo}` : ''}` };
  const resta = Date.parse(p.vence_en) - ahora;
  if (!(resta > 0)) return { clase: 'alerta', texto: `⚠ Ya venció · en unos minutos ${varias(p) ? 'las piezas vuelven' : 'la pieza vuelve'} a la venta` };
  const horas = Math.floor(resta / HORA);
  if (horas < 1) return { clase: 'alerta', texto: '⚠ Vence en menos de 1 h' };
  return { clase: resta <= 6 * HORA ? 'alerta' : 'aviso', texto: `${resta <= 6 * HORA ? '⚠' : '⏳'} Vence en ${horas} h` };
}

/** Las líneas de abajo del chip: qué pagar y hasta cuándo. */
export function detalleApartado(p, ahora = Date.now()) {
  if (p.estado !== 'apartado') return [];
  const lineas = [];
  const total = p.subtotal + p.envio;
  if (p.saldo === 0) {
    if (p.pago_reportado?.estado === 'pendiente') return [`Ya mandaste tu pago de ${pesos(Math.min(total, APARTADO))}: te avisamos al registrarlo.`];
    lineas.push(`Para ${varias(p) ? 'apartarlas' : 'apartarla'} paga ${pesos(Math.min(p.subtotal, APARTADO))} por transferencia. Total ${pesos(total)}.`);
    if (p.faltante > 0) lineas.push(`Falta por pagar ${pesos(p.faltante)}.`);
    if (Date.parse(p.vence_en) > ahora) lineas.push(`Tienes hasta el ${fechaLegible(p.vence_en)}`);
    const donde = textoUbicacion(p);   // #800: ya está en la tienda donde recoges, o en cuál está y que la mandan al pagar
    if (donde) lineas.push(donde);
    return lineas;
  }
  if (p.faltante > 0) lineas.push(`Falta por pagar ${pesos(p.faltante)}${p.entrega === 'envio' ? '.' : varias(p) ? ' al recogerlas.' : ' al recogerla.'}`);
  else lineas.push('Ya está pagada.');
  lineas.push(p.entrega === 'envio' ? `Completa el pago antes del ${fechaLegible(p.vence_en)}; después sale el viernes.`
    : `${varias(p) ? 'Recógelas' : 'Recógela'} en ${p.recoge_en_nombre ?? 'Soledad'} antes del ${fechaLegible(p.vence_en)}`);
  return lineas;
}

/** ¿Tiene sentido «Ya pagué»? Solo sin dinero registrado y sin un pago ya en revisión. */
export const puedeAvisarPago = (p) => p.estado === 'apartado' && p.saldo === 0 && p.pago_reportado?.estado !== 'pendiente';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
// Las piezas de un pedido del carrito, una por renglón (la foto de la tarjeta es la primera).
function piezasDe(p) {
  const ul = el('ul', 'apartado-piezas');
  ul.append(...p.lineas.map((l) => el('li', '', `${l.nombre} · ${pesos(l.precio * l.cantidad)}`)));
  return ul;
}

/**
 * Arma <section id="apartados"> (portal.html). `api(ruta, cuerpo)` es la del portal (token incluido); `alPagar(info)` abre la hoja «Ya pagué» (pagos.js, #670).
 * Devuelve { cargar(), limpiar() }: cargar() vuelve a pedir la lista; limpiar() oculta todo al cerrar sesión.
 */
export function iniciarApartados({ api, alPagar }) {
  const seccion = document.getElementById('apartados');
  if (!seccion) return { cargar: async () => {}, limpiar() {} };
  const q = (sel) => seccion.querySelector(sel);
  const lista = q('.apartados-lista'), previos = q('.apartados-previos'), listaPrevios = q('.apartados-previos-lista'), aviso = q('.apartados-aviso');
  const dialogo = document.getElementById('apartado-cancelar'), confirmar = dialogo?.querySelector('.cancelar-si'), pregunta = dialogo?.querySelector('.cancelar-pregunta'), falla = dialogo?.querySelector('.cancelar-error');
  let datos = [], datosPago = null, folioACancelar = 0, generacion = 0;

  function tarjeta(p, ahora) {
    const primera = p.lineas[0];
    const chip = estadoApartado(p, ahora);
    const li = el('li', 'apartado');
    const foto = el('span', 'apartado-foto');
    if (primera) {
      const img = new Image();
      img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
      img.addEventListener('error', () => img.remove());   // una pieza vendida ya no tiene foto pública
      img.src = `/api/catalogo/foto/${encodeURIComponent(primera.codigo)}`;
      foto.append(img);
    }
    const cuerpo = el('div', 'apartado-cuerpo');
    cuerpo.append(
      el('p', 'apartado-nombre', p.lineas.length > 1 ? `${p.lineas.length} piezas` : primera?.nombre ?? 'Pieza'),
      ...(p.lineas.length > 1 ? [piezasDe(p)] : []),
      el('p', 'apartado-datos', `P-${p.folio} · ${pesos(p.subtotal + p.envio)} · ${p.entrega === 'envio' ? 'Envío' : `Recoger en ${p.recoge_en_nombre || 'Soledad'}`}`),   // #1161 (VEN-14): siempre con el nombre; sin él (servidor anterior), Soledad
      el('p', `apartado-chip ${chip.clase}`, chip.texto),
      ...detalleApartado(p, ahora).map((t) => el('p', 'apartado-detalle', t)),
    );
    const acciones = el('div', 'apartado-acciones');
    if (puedeAvisarPago(p)) {
      const rechazado = p.pago_reportado?.estado === 'rechazado';
      const pague = el('button', 'apartado-pague', rechazado ? 'Mandar otro pago' : 'Ya pagué');
      pague.type = 'button';
      pague.addEventListener('click', () => alPagar?.({ folio: p.folio, nombre: p.lineas.length > 1 ? `${p.lineas.length} piezas` : primera?.nombre ?? 'Pieza', monto: aPagarDe(p.subtotal), concepto: `P-${p.folio}`, datos_pago: datosPago,
        rechazado: rechazado ? `La tienda no encontró tu pago${p.pago_reportado.motivo ? `: ${p.pago_reportado.motivo}` : ''}. Manda otro comprobante.` : '' }));
      acciones.append(pague);
    }
    if (p.cancelable) {
      const cancelar = el('button', 'secundario apartado-cancelar', 'Cancelar');
      cancelar.type = 'button';
      cancelar.addEventListener('click', () => abrirCancelar(p));
      acciones.append(cancelar);
    }
    if (acciones.children.length) cuerpo.append(acciones);
    li.append(foto, cuerpo);
    return li;
  }

  // Se repinta cada minuto: la cuenta regresiva sale del reloj, no de otra petición.
  function pintar() {
    const ahora = Date.now();
    const { esperando, pagadas, anteriores } = agruparMias(datos);
    lista.replaceChildren(...[...esperando, ...pagadas].map((p) => tarjeta(p, ahora)));
    listaPrevios.replaceChildren(...anteriores.map((p) => tarjeta(p, ahora)));
    previos.hidden = !anteriores.length;
    q('.apartados-resumen-previos').textContent = `Anteriores (${anteriores.length})`;
    seccion.hidden = !datos.length;
  }
  setInterval(() => { if (!seccion.hidden) pintar(); }, 60_000);

  async function cargar() {
    const mia = ++generacion;
    try {
      const r = await api('apartados');
      if (mia !== generacion) return;   // llegó una carga más nueva (o cerraron sesión)
      datos = r.apartados; datosPago = r.datos_pago ?? null;
      pintar();
    } catch { if (mia === generacion && !datos.length) seccion.hidden = true; /* sin apartados, el monedero sigue igual */ }
  }

  function abrirCancelar(p) {
    folioACancelar = p.folio;
    pregunta.textContent = `¿Cancelar el apartado P-${p.folio}? ${varias(p) ? 'Las piezas vuelven' : 'La pieza vuelve'} a la venta. No se te cobra nada.`;
    falla.textContent = '';
    dialogo.showModal();
  }
  confirmar?.addEventListener('click', async () => {
    confirmar.disabled = true; falla.textContent = '';
    try {
      await api(`apartados/${folioACancelar}/cancelar`, {});
      dialogo.close();
      aviso.textContent = `Cancelaste el apartado P-${folioACancelar}.`;
      await cargar();
    } catch (e) {
      falla.textContent = e instanceof TypeError ? 'No pudimos conectar. Revisa tu red e intenta de nuevo.' : e.message;
      if (e.status === 409 || e.status === 404) await cargar();   // cambió en la tienda: se muestra como quedó
    } finally { confirmar.disabled = false; }
  });
  dialogo?.querySelector('.cancelar-no')?.addEventListener('click', () => dialogo.close());

  return {
    cargar,
    limpiar() { generacion++; datos = []; seccion.hidden = true; lista.replaceChildren(); listaPrevios.replaceChildren(); aviso.textContent = ''; },
  };
}
