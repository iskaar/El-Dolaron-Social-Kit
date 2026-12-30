// Resumen de un paso para apartar (Issue #668 B1 de #643; carrito y «Comprar ya» en #681; docs/UX-COMPRA.md §4.2 y §5).
//
// El mismo resumen sirve para «Comprar ya» (una pieza) y para «Apartar todo» del carrito (hasta 10): lista de piezas, cómo la recibe
// (recoger preseleccionado), lo que aparta hoy y lo que falta. El navegador solo manda { id, codigos, entrega } a
// POST /api/portal/apartar; precio, existencia, anticipo y envío los decide el servidor (las cuentas de aquí solo se muestran).
// Con `pago_tarjeta` (#1118) el mismo resumen ofrece también «Pagar con tarjeta»: un formulario de contacto y POST /api/en-linea/comprar (ver abajo).
// venta.js no se sirve en el host del portal: envioDe se copia aquí y src/apartar.test.ts la ata a venta.js.
import { pesos, fechaLegible, tiendaSugerida, notaRecoge } from './vender.js';
import { APARTADO, ENVIO_COSTO, ENVIO_GRATIS_DESDE, viernesDeEnvio, fechaCorta, WHATSAPP, enlaceLoQuiero } from './catalogo-ficha.js';
import { TICKET_RUTA, guardarRuta, rutasGuardadas, consultarPendientes } from './pedidos-por-pagar.js';
import { API_PORTAL, ORIGEN } from './origen-compra.js';

/** Copia de envioDe (app/public/venta.js): bajo $1,000 el envío cuesta $99. Se calcula sobre el subtotal de TODO el pedido. */
export const envioDe = (precio) => (precio > 0 && precio < ENVIO_GRATIS_DESDE ? ENVIO_COSTO : 0);
/** Lo que se paga al apartar: $100 por todo el pedido, o el total de las piezas si cuestan menos (anticipoMinimoDe de venta.js). */
export const aPagarDe = (precio) => Math.min(precio, APARTADO);

/** Las cuentas del resumen para un subtotal y una entrega: lo mismo que calcula el servidor al crear el pedido. */
export function resumenDe(subtotal, entrega) {
  const envio = entrega === 'envio' ? envioDe(subtotal) : 0;
  const apartas = aPagarDe(subtotal);
  return { subtotal, envio, total: subtotal + envio, apartas, falta: subtotal + envio - apartas };
}

/** Qué pasa según cómo la quiere: una frase corta, con los importes que calcula el servidor al apartar. `piezas` solo cambia el plural. */
export function explicaEntrega(precio, entrega, ahora = Date.now(), piezas = 1, tienda = 'Soledad') {
  const varias = piezas > 1;
  const pagar = aPagarDe(precio);
  if (entrega !== 'envio') {
    return pagar >= precio
      ? `Pagas ${pesos(precio)} por transferencia y pasas por ${varias ? 'ellas' : 'ella'} a ${tienda}.`
      : `Pagas ${pesos(pagar)} por transferencia y el resto al recoger${varias ? 'las' : 'la'}. Con tu pago te ${varias ? 'las' : 'la'} guardamos 7 días.`;
  }
  const envio = envioDe(precio);
  const resto = precio + envio - pagar;
  return `Pagas ${pesos(pagar)} ahora${resto ? ` y abonas el resto (${pesos(resto)}${envio ? `, con envío de ${pesos(envio)}` : ', el envío es gratis'}); cada abono te da 7 días más` : ''}. `
    + `Cuando el pago esté completo sale el viernes (si fuera hoy, el ${fechaCorta(viernesDeEnvio(ahora))}).`;
}

/**
 * Dónde está lo apartado (#800): si ya está en la tienda donde se recoge, o en cuál está y que la mandan al pagar. Solo nombres de tienda,
 * nunca cuántas hay ni horarios. '' si el servidor no manda `lista` (respuesta anterior).
 */
export function textoUbicacion(pedido) {
  const fuera = (pedido.lineas ?? []).filter((l) => l.lista === false);
  if (!pedido.recoge_en_nombre || !(pedido.lineas ?? []).some((l) => typeof l.lista === 'boolean')) return '';
  const varias = pedido.lineas.length > 1;
  if (!fuera.length) return pedido.entrega === 'envio' ? '' : `${varias ? 'Tus piezas ya están' : 'Tu pieza ya está'} en ${pedido.recoge_en_nombre}.`;
  const donde = [...new Set(fuera.map((l) => l.tienda_nombre))].join(' y ');
  return pedido.entrega === 'envio'
    ? `${fuera.length > 1 ? 'Algunas piezas están' : 'Una pieza está'} en ${donde}: la mandan a ${pedido.recoge_en_nombre} antes de enviar tu paquete.`
    : `${fuera.length > 1 ? 'Algunas piezas están' : 'Tu pieza está'} en ${donde}: llega${fuera.length > 1 ? 'n' : ''} a ${pedido.recoge_en_nombre} en 24 horas desde tu pago y te avisamos.`;
}

/** «$99 (gratis desde $1,000) · sale el viernes 6 de noviembre»; con subtotal desde $1,000, «Gratis · sale…». */
export const textoEnvio = (subtotal, ahora = Date.now()) =>
  `${envioDe(subtotal) ? `${pesos(ENVIO_COSTO)} (gratis desde ${pesos(ENVIO_GRATIS_DESDE)})` : 'Gratis'} · sale el viernes ${fechaCorta(viernesDeEnvio(ahora))}`;

export const mensajePague = (folio) => `Pagué el apartado P-${folio}`;
export const mensajeDatos = (folio) => `Quiero pagar el apartado P-${folio}. ¿Me das los datos para transferir?`;
export const enlaceWhatsApp = (texto) => `${WHATSAPP}?text=${encodeURIComponent(texto)}`;

/** La CLABE (18 dígitos) dentro del texto de datos de pago, aunque venga con espacios o guiones; '' si no hay. */
export function clabeDe(texto) {
  const junto = String(texto ?? '').replace(/(?<=\d)[ -](?=\d)/g, '');
  return /(?<!\d)\d{18}(?!\d)/.exec(junto)?.[0] ?? '';
}

export const horasHasta = (iso, ahora = Date.now()) => Math.max(1, Math.ceil((Date.parse(iso) - ahora) / 3_600_000));

/* ---------- pago con tarjeta en línea (#1118, docs/PAGO-EN-LINEA-MERCADO-PAGO.md §6.1) ---------- */

/** Mismas reglas que el servidor (correo-cliente.ts, pedidos.ts y en-linea.ts); src/apartar.test.ts las ata a esas fuentes. */
export const CORREO_VALIDO = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
export function telefonoDe(valor) {
  let digitos = String(valor ?? '').replace(/\D/g, '');
  if (digitos.length === 12 && digitos.startsWith('52')) digitos = digitos.slice(2);
  return digitos.length === 10 ? digitos : null;
}
const texto = (valor) => String(valor ?? '').replace(/\s+/g, ' ').trim();
const correoDe = (valor) => String(valor ?? '').trim().toLowerCase();
const SIN_PAGO = 'No pudimos abrir el pago. Intenta de nuevo.';
// La ruta del ticket (`/pedido/<clave>`) se guarda al ir a Mercado Pago en localStorage, hasta 5, y solo la ruta, nunca nombre, teléfono, correo
// ni dirección: ver pedidos-por-pagar.js (#1130), que también tiene la forma de esa ruta (TICKET_RUTA).

/** `{ campo, error }` del primer dato inválido, en el orden del formulario, o null. Los textos son los del servidor. */
export function validarContacto({ nombre, correo, telefono, direccion, entrega }) {
  const n = texto(nombre), c = correoDe(correo);
  if (!n || n.length > 80) return { campo: 'nombre', error: 'Escribe tu nombre (hasta 80 letras).' };
  if (c.length > 254 || !CORREO_VALIDO.test(c)) return { campo: 'correo', error: 'Revisa tu correo: ahí te mandamos tu ticket.' };
  if (!telefonoDe(telefono)) return { campo: 'telefono', error: 'Tu WhatsApp debe tener 10 dígitos.' };
  const d = texto(direccion);
  if (entrega === 'envio' && (d.length < 15 || d.length > 300))
    return { campo: 'direccion', error: 'Escribe la dirección completa del envío: calle, número, colonia, ciudad y código postal.' };
  return null;
}

/** El cuerpo de POST /api/en-linea/comprar. La dirección solo viaja con envío; `recoge_en` solo al recoger (un envío sale de Soledad). */
export function cuerpoCompra(id, codigos, entrega, recogeEn, contacto) {
  const envio = entrega === 'envio';
  return { id, codigos, entrega, recoge_en: envio ? '' : recogeEn ?? '', nombre: texto(contacto.nombre),
    telefono: telefonoDe(contacto.telefono) ?? '', correo: correoDe(contacto.correo), direccion: envio ? texto(contacto.direccion) : '' };
}

export const textoTarjeta = (total) => `Pagar ${pesos(total)} con tarjeta`;

/** Sin sesión y sin token: el invitado compra con su formulario. El error trae `status` y `datos`, como el `api` del portal. */
async function comprarEnLinea(cuerpo) {
  const r = await fetch(`${API_PORTAL}/api/en-linea/comprar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo), cache: 'no-store' });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(datos.error || 'No se pudo completar. Intenta de nuevo.'), { status: r.status, datos });
  return datos;
}

// Medición (Issue #651): solo evento, código y origen. Errores en silencio.
function medir(nombre, codigo) {
  try {
    const cuerpo = JSON.stringify({ evento: nombre, codigo, origen: ORIGEN }), url = `${API_PORTAL}/api/catalogo/evento`;
    if (!(navigator.sendBeacon && navigator.sendBeacon(url, cuerpo))) fetch(url, { method: 'POST', body: cuerpo, keepalive: true }).catch(() => {});
  } catch { /* medir nunca rompe el apartado */ }
}

const nombreDe = (lineas) => lineas.length > 1 ? `${lineas.length} piezas` : lineas[0]?.nombre ?? 'Pieza';
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * Arma la hoja <dialog id="apartar-dialogo"> (portal.html). `api(ruta, cuerpo)` es la del portal (token incluido; el error trae
 * `status` y `datos`), `estaListo()` dice si hay un socio registrado, `irAAcceso(codigos)` lleva al registro y vuelve al resumen al
 * terminar, `alTerminar()` se llama al cerrar la confirmación, `alVerApartados()` si toca «Ver mis apartados» (#669), `alPagar(info)` si
 * toca «Ya pagué» (#670: abre la hoja de pago), `alApartar(codigos)` cuando el servidor creó el pedido y `alAgotarse(codigos)` cuando
 * dice que algunas ya no están (para que el carrito las quite). Devuelve { abrir(piezas, origen) }, con `origen` 'comprar_ya' o 'carrito'.
 * Pago con tarjeta (#1118): `conTarjeta()` dice si la config del portal trae `pago_tarjeta` (sin ella, todo es como antes) y `datosSocio()`
 * devuelve `{ nombre, telefono }` del socio con sesión para prellenar el formulario (o null). `alComprar(codigos)` cuando el pedido quedó creado y la
 * persona se va a Mercado Pago. En eldolaron.com (#1316) no hay sesión de socio: su hoja no trae la confirmación de la transferencia (`.apartar-listo`).
 * `pagarAqui(datos)` (#1318, solo el sitio): con él y con la vista `.apartar-cobro`, la tarjeta se escribe en esta hoja en vez de irse a Mercado Pago.
 * Recibe `{ ticket, url_pago, total, correo, piezas }` (`total` es el del servidor) y regresa cuando la hoja queda a su cargo; si lanza, se va a `url_pago`.
 */
export function iniciarApartar({ api, estaListo, irAAcceso, alTerminar, alVerApartados, alPagar, alApartar, alAgotarse, conTarjeta, datosSocio, alComprar, pagarAqui }) {
  const dialogo = document.getElementById('apartar-dialogo');
  if (!dialogo) return { abrir() {} };
  const q = (sel) => dialogo.querySelector(sel);
  const titulo = q('.apartar-titulo'), lista = q('.apartar-piezas');
  const form = q('.apartar-form'), enviar = q('.apartar-enviar'), error = q('.apartar-error'), explica = q('.apartar-explica');
  const radios = [...dialogo.querySelectorAll('input[name="apartar-entrega"]')];
  // Como #800: con el HTML viejo en caché y este script nuevo faltan estos nodos; sin ellos no hay camino de tarjeta y se aparta como antes.
  const contacto = q('.apartar-contacto'), botonTarjeta = q('.apartar-tarjeta');
  const vistas = { invitado: q('.apartar-invitado'), form, ...(contacto ? { contacto } : {}), ...(q('.apartar-listo') ? { listo: q('.apartar-listo') } : {}), ...(q('.apartar-cobro') ? { cobro: q('.apartar-cobro') } : {}), vacio: q('.apartar-vacio') };
  const aqui = !!(pagarAqui && vistas.cobro);   // #1318: con HTML viejo en caché no hay vista de cobro y se paga como antes
  let piezas = [], origen = 'comprar_ya', intento = null, hecho = false, pagar = null, compra = null;
  const conPagoEnLinea = () => !!(contacto && botonTarjeta && conTarjeta?.() === true);
  const mostrar = (nodo, si) => { if (nodo) nodo.hidden = !si; };

  const entrega = () => radios.find((r) => r.checked)?.value === 'envio' ? 'envio' : 'tienda';
  // #800: con el HTML viejo en caché y este script nuevo no existen estos nodos: todo lo de abajo es opcional y sin ellos se aparta como antes.
  const recoge = q('.apartar-recoge'), bloqueRecoge = q('.apartar-recoge-bloque');
  const tiendaElegida = () => recoge?.selectedOptions?.[0]?.textContent ?? 'Soledad';
  // #1161 (VEN-01, PED-08): las opciones de «¿Dónde recoges?» (las llena portal.js desde /api/portal/config) y la última que eligió este navegador.
  const notaBloque = bloqueRecoge?.querySelector?.('.nota'), NOTA_BLOQUE = notaBloque?.textContent ?? '';
  const opcionesRecoge = () => [...(recoge?.options ?? [])].map((o) => ({ clave: o.value, nombre: o.textContent }));
  const ULTIMA_RECOGE = 'portal-recoge';
  const ultimaRecoge = () => { try { return localStorage.getItem(ULTIMA_RECOGE) ?? ''; } catch { return ''; } };
  const subtotal = () => piezas.reduce((suma, p) => suma + p.precio, 0);
  function ver(vista, texto) {
    for (const [clave, nodo] of Object.entries(vistas)) nodo.hidden = clave !== vista;
    lista.hidden = vista === 'listo' || vista === 'cobro' || vista === 'vacio';
    titulo.textContent = texto;
  }
  function pintarLista() {
    lista.replaceChildren(...piezas.map((p) => {
      const li = el('li', 'apartar-linea');
      li.append(el('span', 'apartar-linea-nombre', p.nombre), el('b', '', pesos(p.precio)));
      return li;
    }));
  }
  function pintarForm() {
    const r = resumenDe(subtotal(), entrega());
    pintarLista();
    q('.apartar-total').textContent = `Total ${pesos(r.total)}`;
    q('.apartar-desglose').textContent = r.envio ? `Piezas ${pesos(r.subtotal)} + envío ${pesos(r.envio)}` : entrega() === 'envio' ? 'Envío gratis' : '';
    q('.apartar-apartas').textContent = `Apartas con ${pesos(r.apartas)}`;
    q('.apartar-falta').textContent = r.falta > 0 ? `Falta por pagar ${pesos(r.falta)} ${entrega() === 'envio' ? 'antes del envío' : 'al recoger'}.` : 'No falta nada: pagas todo ahora.';
    explica.textContent = explicaEntrega(r.subtotal, entrega(), Date.now(), piezas.length, tiendaElegida());
    if (bloqueRecoge) bloqueRecoge.hidden = entrega() === 'envio';   // un envío sale de Soledad
    if (notaBloque) notaBloque.textContent = notaRecoge(piezas.map((p) => p.tiendas), tiendaElegida(), piezas.length > 1) || NOTA_BLOQUE;   // #1161: dónde está
    q('.apartar-envio-costo').textContent = textoEnvio(r.subtotal);
    // Con pago en línea la tarjeta es la acción principal; la transferencia (con $100 de anticipo) queda debajo y solo para socios.
    const tarjeta = conPagoEnLinea(), socio = estaListo();
    enviar.textContent = tarjeta ? `Apartar con ${pesos(r.apartas)} (transferencia)` : `Apartar por ${pesos(r.apartas)}`;
    if (tarjeta) form.dataset.tarjeta = ''; else delete form.dataset.tarjeta;
    mostrar(q('.apartar-transferencia'), socio);
    enviar.hidden = !socio;
    mostrar(botonTarjeta, tarjeta);
    if (tarjeta) botonTarjeta.textContent = textoTarjeta(r.total);
    mostrar(q('.apartar-tarjeta-nota'), tarjeta);
    mostrar(q('.apartar-otras'), tarjeta && !socio);
  }
  function mostrarInvitado() {
    pintarLista();
    q('.apartar-whatsapp').href = enlaceLoQuiero(piezas);
    ver('invitado', 'Apartar');
  }
  for (const r of radios) r.addEventListener('change', pintarForm);
  recoge?.addEventListener('change', pintarForm);

  function pintarListo(r) {
    const { pedido } = r;
    q('.apartar-folio').textContent = `Folio ${r.concepto}`;
    q('.apartar-vence').textContent = `Tienes hasta el ${fechaLegible(pedido.vence_en)} (${horasHasta(pedido.vence_en)} h) para pagar. Si no, ${pedido.lineas.length > 1 ? 'las piezas vuelven' : 'la pieza vuelve'} a la venta.`;
    q('.apartar-monto').textContent = pesos(r.a_pagar);
    q('.apartar-concepto').textContent = r.concepto;
    q('.apartar-entrega-info').textContent = [explicaEntrega(pedido.subtotal, pedido.entrega, Date.now(), pedido.lineas.length, pedido.recoge_en_nombre ?? 'Soledad'), textoUbicacion(pedido)].filter(Boolean).join(' ');
    const datos = q('.apartar-datos'), clabe = clabeDe(r.datos_pago);
    datos.textContent = r.datos_pago ?? '';
    q('.apartar-con-datos').hidden = !r.datos_pago;
    q('.apartar-copiar-clabe').hidden = !clabe;
    q('.apartar-copiar-clabe').dataset.clabe = clabe;
    q('.apartar-sin-datos').hidden = !!r.datos_pago;
    q('.apartar-pedir-datos').href = enlaceWhatsApp(mensajeDatos(pedido.folio));
    q('.apartar-pague-wa').href = enlaceWhatsApp(mensajePague(pedido.folio));
    pagar = { folio: pedido.folio, nombre: nombreDe(pedido.lineas), monto: r.a_pagar, concepto: r.concepto, datos_pago: r.datos_pago };
  }

  // El servidor dijo que algunas ya no están (409/404 con `no_disponibles`): se quitan del resumen y del carrito y se avisa cuáles.
  // `verbo` es lo que se vuelve a hacer: 'apartar' (transferencia) o 'pagar' (tarjeta); desde el formulario de tarjeta se regresa al resumen.
  function quitarAgotadas(codigos, verbo = 'apartar') {
    const fuera = piezas.filter((p) => codigos.includes(p.codigo));
    piezas = piezas.filter((p) => !codigos.includes(p.codigo));
    alAgotarse?.(codigos);
    if (!piezas.length) { ver('vacio', 'Ya no están disponibles'); return; }
    ver('form', 'Tu pedido');
    pintarForm();
    error.textContent = `${fuera.length === 1 ? 'Se vendió' : 'Se vendieron'} ${fuera.map((p) => p.nombre).join(', ') || 'una pieza'} y ${fuera.length === 1 ? 'la quitamos' : 'las quitamos'} de tu pedido. Revisa el total y vuelve a ${verbo}.`;
  }

  // El mismo UUID mientras sean las mismas piezas y entrega: un reintento tras perder la red no aparta (ni compra) dos veces.
  const claveDe = (codigos, eleccion) => `${codigos.join(',')}|${eleccion}|${eleccion === 'tienda' ? recoge?.value ?? '' : ''}`;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    // Enter en el resumen de un invitado: su acción es la tarjeta, no apartar (el botón de apartar está oculto).
    if (!estaListo()) { if (conPagoEnLinea()) botonTarjeta.click(); return; }
    const eleccion = entrega();
    const codigos = piezas.map((p) => p.codigo);
    const clave = claveDe(codigos, eleccion);
    if (intento?.clave !== clave) intento = { clave, id: crypto.randomUUID() };
    enviar.disabled = true; error.textContent = '';
    try {
      const r = await api('apartar', { id: intento.id, codigos, entrega: eleccion, ...(eleccion === 'tienda' && recoge?.value ? { recoge_en: recoge.value } : {}) });
      intento = null; hecho = true;
      if (eleccion === 'tienda' && recoge?.value) { try { localStorage.setItem(ULTIMA_RECOGE, recoge.value); } catch { /* conveniencia */ } }
      for (const codigo of codigos) {
        medir('apartado_portal', codigo);
        if (origen === 'carrito') medir('carrito_apartar', codigo);
      }
      alApartar?.(codigos);
      pintarListo(r);
      ver('listo', codigos.length > 1 ? '¡Apartadas!' : '¡Apartada!');
      titulo.focus();
    } catch (err) {
      const fuera = err.datos?.no_disponibles;
      if (Array.isArray(fuera) && fuera.length) quitarAgotadas(fuera);
      else error.textContent = err instanceof TypeError ? 'No pudimos conectar. Revisa tu red e intenta de nuevo: no se aparta dos veces.'
        : err.status === 401 ? 'Vuelve a iniciar sesión para apartar.' : err.message;
    } finally { enviar.disabled = false; }
  });

  if (contacto && botonTarjeta) {
    const campos = Object.fromEntries(['nombre', 'correo', 'telefono', 'direccion'].map((c) => [c, { campo: q(`.contacto-${c}`), error: q(`.contacto-${c}-error`) }]));
    const errorGeneral = q('.contacto-error'), enviarContacto = q('.contacto-enviar');
    const limpiarErrores = () => {
      for (const { campo, error: texto } of Object.values(campos)) { texto.textContent = ''; campo.removeAttribute('aria-invalid'); }
      errorGeneral.textContent = '';
      mostrar(pendienteContacto, false);
    };
    // Un error de un dato va bajo su campo (y el foco ahí); cualquier otro, en el espacio general de la hoja.
    const mostrarFalla = ({ campo, error: texto }) => {
      const f = campos[campo];
      if (!f) { errorGeneral.textContent = texto; return; }
      f.error.textContent = texto; f.campo.setAttribute('aria-invalid', 'true'); f.campo.focus();
    };
    function pintarContacto() {
      const r = resumenDe(subtotal(), entrega());
      q('.contacto-total').textContent = `Total ${pesos(r.total)}`;
      mostrar(q('.contacto-direccion-bloque'), entrega() === 'envio');
      enviarContacto.textContent = aqui ? 'Continuar' : `Ir a pagar ${pesos(r.total)}`;
    }

    // Si este navegador ya mandó a la persona a Mercado Pago con ESTAS piezas y ese pedido sigue esperando pago, no se crea otro: sus piezas siguen
    // retenidas por ese pedido y un id nuevo recibiría un 409 «no disponibles» que mentiría («se vendió») y vaciaría su carrito. Se ofrece ir a
    // «Pedidos por pagar» (#1130). Un pedido por pagar con OTRAS piezas no estorba: el servidor decide (tope de 2 por cliente).
    // Un ticket que ya no espera pago se olvida; sin red, no se borra y la compra sigue como siempre (consultarRuta).
    const pendiente = q('.apartar-pendiente'), pendienteContacto = q('.contacto-pendiente');
    // Sin `codigos` (un servidor anterior) no se sabe qué piezas retiene: se trata como las mismas, como antes de #1130.
    const retiene = (ticket, codigos) => !Array.isArray(ticket.codigos) || ticket.codigos.some((c) => codigos.includes(c));

    botonTarjeta.addEventListener('click', async () => {
      const codigos = piezas.map((p) => p.codigo);
      let choca = false;
      // La compra que esta misma hoja ya creó (volvió desde el formulario de tarjeta, #1318) no choca consigo misma: se sigue con su mismo id.
      const misma = compra?.creada && compra.clave === claveDe(codigos, entrega());
      if (!misma && rutasGuardadas().length) {   // sin ticket guardado no hay espera ni consulta
        botonTarjeta.disabled = true;
        try { choca = (await consultarPendientes()).some((x) => x.estado === 'por_pagar' && retiene(x.ticket, codigos)); } finally { botonTarjeta.disabled = false; }
      }
      mostrar(pendiente, choca);
      if (choca) {
        if (pendiente) pendiente.href = '#por-pagar';
        error.textContent = 'Ya tienes un pedido esperando pago con estas piezas. Págalo o cancélalo en «Pedidos por pagar»; si no, se libera solo en unos minutos.';
        return;
      }
      error.textContent = '';
      limpiarErrores();
      const yo = estaListo() ? datosSocio?.() : null;   // con sesión, nombre y teléfono del socio (sin pisar lo que ya escribió); el correo siempre se pide
      if (yo?.nombre && !campos.nombre.campo.value) campos.nombre.campo.value = yo.nombre;
      if (yo?.telefono && !campos.telefono.campo.value) campos.telefono.campo.value = telefonoDe(yo.telefono) ?? '';
      pintarContacto();
      ver('contacto', 'Pagar con tarjeta');
      titulo.focus();
    });
    q('.contacto-volver').addEventListener('click', () => { ver('form', 'Tu pedido'); titulo.focus(); });
    q('.cobro-volver')?.addEventListener('click', () => { ver('contacto', 'Pagar con tarjeta'); titulo.focus(); });
    q('.apartar-otras')?.addEventListener('click', () => { mostrarInvitado(); titulo.focus(); });

    contacto.addEventListener('submit', async (e) => {
      e.preventDefault();
      limpiarErrores();
      const eleccion = entrega();
      const datos = { nombre: campos.nombre.campo.value, correo: campos.correo.campo.value, telefono: campos.telefono.campo.value,
        direccion: campos.direccion.campo.value, entrega: eleccion };
      const falla = validarContacto(datos);
      if (falla) { mostrarFalla(falla); return; }
      const codigos = piezas.map((p) => p.codigo);
      const clave = claveDe(codigos, eleccion);
      if (compra?.clave !== clave) compra = { clave, id: crypto.randomUUID() };
      enviarContacto.disabled = true;
      try {
        const cuerpo = cuerpoCompra(compra.id, codigos, eleccion, eleccion === 'tienda' ? recoge?.value : '', datos);
        const r = await comprarEnLinea(cuerpo);
        // Sin `url_pago`: ese pedido ya se pagó (volvió con «atrás» y tocó otra vez). Se abre su ticket, no otro pago.
        if (r.url_pago === undefined && TICKET_RUTA.test(r.ticket ?? '')) { location.href = r.ticket; return; }
        if (!/^https:\/\//.test(r.url_pago ?? '')) throw Object.assign(new Error(SIN_PAGO), { status: 502 });
        // Solo la ruta del ticket (la clave va en ella, no el contacto): si la persona vuelve sin pagar, «Pedidos por pagar» la muestra (#1130).
        guardarRuta(r.ticket ?? '');
        for (const codigo of codigos) medir('pagar_tarjeta', codigo);
        alComprar?.(codigos);
        compra.creada = true;
        // El id se conserva: un segundo toque (o volver con «atrás») recibe la misma url_pago mientras no se pague.
        if (!aqui || !Number.isInteger(r.total) || r.total <= 0) { location.href = r.url_pago; return; }
        ver('cobro', 'Pagar con tarjeta');
        titulo.focus();
        try { await pagarAqui({ ticket: r.ticket, url_pago: r.url_pago, total: r.total, correo: cuerpo.correo, piezas: codigos.length }); }
        catch { location.href = r.url_pago; }   // no cargó nuestro módulo: la página de Mercado Pago, como siempre
      } catch (err) {
        if (err instanceof TypeError) errorGeneral.textContent = 'No pudimos conectar. Revisa tu red e intenta de nuevo: no se hace el pedido dos veces.';
        else {
          compra = null;   // el servidor contestó (502, 503, 409…): ese id quedó gastado y el próximo intento lleva otro
          const fuera = err.datos?.no_disponibles;
          if (Array.isArray(fuera) && fuera.length) { quitarAgotadas(fuera, 'pagar'); titulo.focus(); }   // cambió la vista: el foco va al título, como en los demás cambios
          else {
            mostrarFalla({ campo: err.datos?.campo, error: err.message });
            // El tope por cliente (#1130): si este navegador tiene pedidos por pagar, se ofrece ir a verlos para pagarlos o cancelarlos.
            if (err.status === 409 && err.datos?.tope === 'cliente' && rutasGuardadas().length) mostrar(pendienteContacto, true);
          }
        }
      } finally { enviarContacto.disabled = false; }
    });
  }

  q('.apartar-registrar').addEventListener('click', () => { const codigos = piezas.map((p) => p.codigo); dialogo.close(); irAAcceso(codigos); });
  q('.apartar-copiar-clabe')?.addEventListener('click', async (e) => {
    const aviso = q('.apartar-copiado');
    try { await navigator.clipboard.writeText(e.currentTarget.dataset.clabe); aviso.textContent = 'CLABE copiada.'; }
    catch { aviso.textContent = 'No se pudo copiar: mantén presionado el número para copiarlo.'; }
  });
  q('.apartar-pague')?.addEventListener('click', () => { if (pagar) alPagar?.(pagar); });
  q('.apartar-ver')?.addEventListener('click', () => { dialogo.close(); alVerApartados?.(); });
  // «Ver pedidos por pagar» (#1130) es un enlace a #por-pagar: la hoja se cierra para que se vea la sección (la navegación sigue sola).
  for (const ir of [q('.apartar-pendiente'), q('.contacto-pendiente')]) ir?.addEventListener('click', () => dialogo.close());
  for (const cerrar of dialogo.querySelectorAll('.apartar-cerrar')) cerrar.addEventListener('click', () => dialogo.close());
  dialogo.addEventListener('click', (ev) => { if (ev.target === dialogo) dialogo.close(); });
  dialogo.addEventListener('close', () => { const fue = hecho; hecho = false; if (fue) alTerminar?.(); });

  return {
    abrir(elegidas, desde = 'comprar_ya') {
      if (!elegidas.length) return;
      piezas = elegidas.map(({ codigo, nombre, precio, tiendas }) => ({ codigo, nombre, precio, tiendas })); origen = desde; hecho = false; intento = null; compra = null;
      // #1161 (VEN-01, PED-08): se recoge por omisión donde ya están todas las piezas; si están repartidas, la última que eligió (o Soledad).
      const sugerida = tiendaSugerida(piezas.map((p) => p.tiendas), opcionesRecoge(), ultimaRecoge());
      if (recoge && sugerida) recoge.value = sugerida;
      error.textContent = '';
      if (q('.apartar-copiado')) q('.apartar-copiado').textContent = '';
      mostrar(q('.apartar-pendiente'), false); mostrar(q('.contacto-pendiente'), false);
      contacto?.reset?.();   // nada de datos de contacto de una compra anterior en una hoja que se vuelve a abrir
      if (estaListo() || conPagoEnLinea()) {
        radios[0].checked = true;   // «Recoger en tienda» preseleccionada: un toque si no cambia nada
        pintarForm();
        ver('form', 'Tu pedido');
      } else mostrarInvitado();
      dialogo.showModal();
      titulo.focus();
    },
  };
}
