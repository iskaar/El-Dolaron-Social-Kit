// Catálogo completo y ficha de pieza del portal (Issue #649, docs/UX-COMPRA.md §4).
//
// COPIA DELIBERADA de site/public/catalogo.js (Issue #645): el sitio nunca importa de app/ ni la app de site/.
// Si cambian los botones de la ficha (#681), el enlace de «¿Dudas?», la línea de apartado, el zoom o los filtros (#672), cámbialos en los dos lados.
// venta.js no se sirve en el host del portal (lo prueba portal.test.ts), por eso las constantes y viernesDeEnvio
// se copian aquí; src/catalogo-ficha.test.ts falla si se separan de venta.js o de categorias.js.

import { lienzoDeDatos } from './vender.js';

export const WHATSAPP = 'https://wa.me/524445437754';

// Copia de app/public/categorias.js (CATEGORIAS), con «Todo» al inicio.
export const CATEGORIAS = [
  ['', 'Todo'], ['ropa', 'Ropa y calzado'], ['accesorios', 'Bolsas y accesorios'],
  ['belleza', 'Belleza y cuidado personal'], ['hogar', 'Hogar y cocina'],
  ['jardin', 'Jardín y exteriores'], ['electronica', 'Electrónica'], ['juguetes', 'Juguetes'],
  ['mascotas', 'Mascotas'], ['papeleria', 'Papelería y libros'], ['despensa', 'Despensa'],
  ['deportes', 'Deportes'], ['otros', 'Otros'],
];

// Copia de app/public/venta.js (ANTICIPO, ENVIO_COSTO, ENVIO_GRATIS_DESDE), en centavos.
export const APARTADO = 100_00;
export const ENVIO_COSTO = 99_00;
export const ENVIO_GRATIS_DESDE = 1000_00;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// Los precios llegan en centavos MXN enteros.
export function precio(centavos) {
  const cents = Number(centavos) || 0;
  return new Intl.NumberFormat('es-MX', {
    style: 'currency', currency: 'MXN',
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2,
  }).format(cents / 100);
}

// ?pieza=ED-000123 (Issue #590, mismo formato que CODIGO en app/src/catalogo.ts); lo malformado se ignora.
export function codigoDePieza(search) {
  const valor = (new URLSearchParams(search).get('pieza') || '').trim();
  return /^ED-\d{1,10}$/i.test(valor) ? valor.toUpperCase() : '';
}

// Filtros del catálogo (Issue #672). COPIA DELIBERADA en site/public/catalogo.js: cambia los dos lados.
// Bandas de precio en centavos: [parámetro de la API, valor, rótulo]. «Hasta» es inclusivo; «$200 o más» es precio_min.
export const BANDAS = [
  ['precio_max', 5000, 'Hasta $50'], ['precio_max', 8000, 'Hasta $80'], ['precio_max', 10000, 'Hasta $100'],
  ['precio_max', 15000, 'Hasta $150'], ['precio_min', 20000, '$200 o más'],
];
const DIAS_NUEVO = 7;   // «Llegó esta semana»
const TALLA_MAX = 30;   // mismo tope que la API
const PARAMS_FILTRO = ['categoria', 'talla', 'precio_min', 'precio_max', 'dias'];

// Estado de los filtros desde la URL (?categoria=&talla=&precio_max=&dias=); lo desconocido o malformado se ignora.
export function filtrosDeUrl(search) {
  const u = new URLSearchParams(search);
  const categoria = u.get('categoria') || '';
  return {
    categoria: CATEGORIAS.some(([clave]) => clave === categoria) ? categoria : '',
    talla: (u.get('talla') || '').trim().replace(/\s+/g, ' ').slice(0, TALLA_MAX),
    banda: BANDAS.findIndex(([k, v]) => u.get(k) === String(v)),   // -1 = ninguna
    dias: u.get('dias') === String(DIAS_NUEVO),
  };
}
// Los mismos nombres sirven para la URL de la página y para la consulta a la API.
export function paramsDeFiltros(elegido) {
  const p = new URLSearchParams();
  if (elegido.categoria) p.set('categoria', elegido.categoria);
  if (elegido.talla) p.set('talla', elegido.talla);
  if (elegido.banda >= 0) p.set(BANDAS[elegido.banda][0], String(BANDAS[elegido.banda][1]));
  if (elegido.dias) p.set('dias', String(DIAS_NUEVO));
  return p;
}
// La búsqueda de la página con los filtros puestos: conserva cualquier otro parámetro (?pieza=, referidos…).
export function busquedaConFiltros(search, elegido) {
  const u = new URLSearchParams(search);
  for (const k of PARAMS_FILTRO) u.delete(k);
  for (const [k, v] of paramsDeFiltros(elegido)) u.set(k, v);
  const s = u.toString();
  return s ? `?${s}` : '';
}

// Viernes que la tienda cierra (Isaac, 22/12/2026, #1209): no hay salida y se pasa al siguiente.
const SIN_SALIDA = ['2026-12-25', '2027-01-01'];
// Copia de viernesDeEnvio (app/public/venta.js): viernes en fecha de tienda; el jueves a las 20:00 ya pasó el corte. UTC-6 fijo.
export function viernesDeEnvio(instante) {
  const local = new Date(new Date(instante).getTime() - 6 * 3_600_000);
  const dia = local.getUTCDay();
  let dias = (5 - dia + 7) % 7;
  if (dia === 5 || (dia === 4 && local.getUTCHours() >= 20)) dias += 7;
  local.setUTCDate(local.getUTCDate() + dias);
  while (SIN_SALIDA.includes(local.toISOString().slice(0, 10))) local.setUTCDate(local.getUTCDate() + 7);
  return local.toISOString().slice(0, 10);
}
// «2026-11-06» → «6 de noviembre»
export const fechaCorta = (iso) => { const [, m, d] = iso.split('-'); return `${Number(d)} de ${MESES[Number(m) - 1]}`; };

// La línea única de «cómo se compra» de la ficha.
export function lineaApartado(pieza, ahora = Date.now()) {
  const paga = pieza.precio < APARTADO ? 'Se paga completa al apartar.' : `Apártala con ${precio(APARTADO)} por 7 días.`;
  return `${paga} Recógela en cualquiera de las 3 tiendas (si está en otra, llega en 24 horas desde tu compra) o te la enviamos el viernes ${fechaCorta(viernesDeEnvio(ahora))} (envío nacional gratis desde ${precio(ENVIO_GRATIS_DESDE)}; si no, ${precio(ENVIO_COSTO)}).`;
}

// «¿Dudas? Pregunta por WhatsApp» (docs/UX-COMPRA.md §4, #681): un solo mensaje corto; el equipo pregunta recoger o envío en el chat.
// Una pieza o varias (el resumen del carrito para quien aún no se registra).
export function enlaceLoQuiero(piezas) {
  const codigos = [].concat(piezas).map((p) => p.codigo);
  const texto = codigos.length > 1 ? `Quiero estos productos: ${codigos.join(', ')}` : `Quiero producto ${codigos[0]}`;
  return `${WHATSAPP}?text=${encodeURIComponent(texto)}`;
}

// Deslizar horizontal sobre la foto (#688): +1 = siguiente (dedo hacia la izquierda), -1 = anterior, 0 = no fue un deslizar.
// Pide 60 px y que el gesto sea claramente horizontal para no robar el scroll vertical de la ficha.
export function pasoDeslizar(dx, dy, umbral = 60) {
  if (Math.abs(dx) < umbral || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const rubroDe = (pieza) => pieza.marca || (CATEGORIAS.find(([k]) => k === pieza.categoria) || [])[1];
const TIEMPO = 'tiempo';

/**
 * Arma el catálogo en <section id="catalogo"> y la ficha en <dialog id="ficha-dialogo"> (portal.html).
 * `opciones.comprar(pieza)` (#668/#681) abre el resumen de «Comprar ya» (apartar.js); `opciones.carrito` (carrito.js) da
 * { tiene(codigo), agregar(pieza), cantidad(), abrir() } para «Agregar al carrito». Sin cada una, su botón no se muestra.
 */
export function iniciarCatalogo(opciones = {}) {
  const root = document.getElementById('catalogo');
  const dialog = document.getElementById('ficha-dialogo');
  if (!root || !dialog) return;
  const q = (sel) => root.querySelector(sel);
  const f = (sel) => dialog.querySelector(sel);
  const chips = q('.chips'), grid = q('.catalogo-grid'), status = q('.catalogo-estado'), more = q('.catalogo-mas');
  const fallback = q('.catalogo-falla'), retry = q('.catalogo-reintentar');
  const searchForm = q('.catalogo-buscar'), searchInput = q('.catalogo-buscar input'), clearBtn = q('.catalogo-limpiar');
  const filtros = q('.catalogo-filtros'), tallaBox = q('.catalogo-talla'), tallaSelect = q('.catalogo-talla-select'), chipsFiltros = q('.chips-filtros');
  const dialogClose = f('.ficha-cerrar'), dialogImg = f('.ficha-img'), dialogTitle = f('.ficha-titulo');
  const dialogMeta = f('.ficha-meta'), dialogPrice = f('.ficha-precio');
  const fotoBox = f('.ficha-foto'), selloUltima = f('.ficha-sello'), botonZoom = f('.ficha-zoom'), pista = f('.ficha-pista'), otraFoto = f('.ficha-otra-foto');
  const datosImg = f('.ficha-tarjeta'), textoPieza = f('.ficha-descripcion'), compra = f('.ficha-compra'), precioBarra = f('.ficha-barprecio'), botonDudas = f('.ficha-dudas');
  const botonCompartir = f('.ficha-compartir'), avisoFicha = f('.ficha-aviso'), botonComprar = f('.ficha-comprar'), botonCarrito = f('.ficha-carrito');
  const botonAnterior = f('.ficha-anterior'), botonSiguiente = f('.ficha-siguiente'), contador = f('.ficha-contador'), fichaScroll = f('.ficha-scroll');
  const elegido = filtrosDeUrl(location.search);   // categoría, talla, banda de precio y «Llegó esta semana» (#672)
  let actual = null, busqueda = '', focoAnterior = null, controller = null, cargado = false;
  let deseada = codigoDePieza(location.search);   // pieza a abrir tras la primera carga (#590)
  let siguiente = null;                           // cursor de la última página que SÍ llegó: un fallo reintenta la misma (#241)
  const cargadas = [];                            // [{ pieza, boton }] en el orden del catálogo: por aquí se desliza la ficha (#688)
  let total = 0;

  // ---- Zoom con gestos (copia de la ficha del sitio, Issue #645) ----
  // Doble toque 1× ↔ 2.5×, pellizco entre 1× y 4×, arrastre mueve la foto acercada. Pointer events + transform, sin librería;
  // `touch-action: none` en el contenedor (portal.css) evita que el navegador se quede el gesto o acerque la página.
  const ZOOM_DOBLE = 2.5, ZOOM_MAX = 4;
  const zoom = { s: 1, x: 0, y: 0 };
  const punteros = new Map();   // id → {x, y}
  let pellizco = null, toque = null, ultimoToque = null;
  const limite = (v, a, b) => Math.min(b, Math.max(a, v));
  function pintarZoom() {
    const r = fotoBox.getBoundingClientRect();
    const mx = (r.width * (zoom.s - 1)) / 2, my = (r.height * (zoom.s - 1)) / 2;
    zoom.x = limite(zoom.x, -mx, mx);
    zoom.y = limite(zoom.y, -my, my);
    dialogImg.style.transform = zoom.s === 1 ? '' : `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})`;
    fotoBox.classList.toggle('acercada', zoom.s > 1);
    botonZoom.textContent = zoom.s > 1 ? 'Alejar' : 'Acercar';
    botonZoom.setAttribute('aria-pressed', String(zoom.s > 1));
  }
  // Cambia la escala dejando fijo el punto (px, py), medido desde el centro de la foto.
  function acercarEn(nueva, px, py) {
    nueva = limite(nueva, 1, ZOOM_MAX);
    const k = nueva / zoom.s;
    zoom.x = px - (px - zoom.x) * k;
    zoom.y = py - (py - zoom.y) * k;
    zoom.s = nueva;
    if (nueva === 1) { zoom.x = 0; zoom.y = 0; }
    if (nueva > 1) pista.hidden = true;
    pintarZoom();
  }
  function reiniciarZoom() {
    punteros.clear(); pellizco = null; toque = null; ultimoToque = null;
    zoom.s = 1; zoom.x = 0; zoom.y = 0;
    pista.hidden = true;
    pintarZoom();
  }
  const centroDe = () => { const r = fotoBox.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const alternarZoom = (x, y) => { const c = centroDe(); acercarEn(zoom.s > 1 ? 1 : ZOOM_DOBLE, x - c.x, y - c.y); };

  fotoBox.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;   // el botón Acercar no es parte del gesto
    punteros.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { fotoBox.setPointerCapture(e.pointerId); } catch { /* sin captura: el gesto sigue dentro de la foto */ }
    if (punteros.size === 1) toque = { t: e.timeStamp, x: e.clientX, y: e.clientY, movido: false };
    else if (punteros.size === 2) {
      const [a, b] = [...punteros.values()];
      pellizco = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: zoom.s };
      if (toque) { toque.movido = true; toque.pellizco = true; }
    }
  });
  fotoBox.addEventListener('pointermove', (e) => {
    const antes = punteros.get(e.pointerId);
    if (!antes) return;
    const nuevo = { x: e.clientX, y: e.clientY };
    if (toque && Math.hypot(nuevo.x - toque.x, nuevo.y - toque.y) > 10) toque.movido = true;
    if (punteros.size === 2 && pellizco) {
      const viejo = [...punteros.values()];
      const m0 = { x: (viejo[0].x + viejo[1].x) / 2, y: (viejo[0].y + viejo[1].y) / 2 };
      punteros.set(e.pointerId, nuevo);
      const [a, b] = [...punteros.values()];
      const m1 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const c = centroDe();
      acercarEn(pellizco.s * (Math.hypot(a.x - b.x, a.y - b.y) / pellizco.d), m1.x - c.x, m1.y - c.y);
      zoom.x += m1.x - m0.x; zoom.y += m1.y - m0.y;
      pintarZoom();
    } else {
      punteros.set(e.pointerId, nuevo);
      if (zoom.s > 1) { zoom.x += nuevo.x - antes.x; zoom.y += nuevo.y - antes.y; pintarZoom(); }
    }
  });
  const soltar = (e) => {
    if (!punteros.delete(e.pointerId)) return;
    pellizco = null;
    if (punteros.size > 0) { if (toque) toque.movido = true; return; }   // quedó un dedo: sigue como arrastre, no cuenta como toque
    if (toque?.movido && !toque.pellizco && zoom.s === 1 && e.type === 'pointerup') {
      const paso = pasoDeslizar(e.clientX - toque.x, e.clientY - toque.y);
      if (paso) { toque = null; ultimoToque = null; moverFicha(paso); return; }
    }
    const corto = toque && !toque.movido && e.type === 'pointerup' && e.timeStamp - toque.t < 300;
    if (!corto) { ultimoToque = null; toque = null; return; }
    if (ultimoToque && e.timeStamp - ultimoToque.t < 300 && Math.hypot(toque.x - ultimoToque.x, toque.y - ultimoToque.y) < 30) {
      ultimoToque = null;
      alternarZoom(toque.x, toque.y);
    } else ultimoToque = { t: e.timeStamp, x: toque.x, y: toque.y };
    toque = null;
  };
  fotoBox.addEventListener('pointerup', soltar);
  fotoBox.addEventListener('pointercancel', soltar);
  // #513: alterna la imagen oficial y la foto que tomó la tienda.
  otraFoto.addEventListener('click', () => {
    const tienda = dialogImg.src !== actual.foto_tienda;
    reiniciarZoom();
    dialogImg.src = tienda ? actual.foto_tienda : actual.foto;
    otraFoto.textContent = tienda ? 'Ver foto oficial' : 'Ver foto de la tienda';
  });
  // Sin gestos (teclado, lector de pantalla): el mismo cambio 1× ↔ 2.5× con un botón.
  botonZoom.addEventListener('click', () => { const c = centroDe(); alternarZoom(c.x, c.y); });

  // Pista de 3 s la primera vez de la sesión; sin almacenamiento, siempre.
  function mostrarPista() {
    try { if (sessionStorage.getItem('ficha-pista')) return; sessionStorage.setItem('ficha-pista', '1'); } catch { /* sin almacenamiento */ }
    pista.hidden = false;
    setTimeout(() => { pista.hidden = true; }, 3000);
  }

  // Medición de la ficha (Issue #651): solo evento, código de pieza y origen. Mismo host, sin CORS; errores en silencio.
  function evento(nombre, codigo) {
    try {
      const cuerpo = JSON.stringify({ evento: nombre, codigo, origen: 'portal' });
      if (!(navigator.sendBeacon && navigator.sendBeacon('/api/catalogo/evento', cuerpo))) fetch('/api/catalogo/evento', { method: 'POST', body: cuerpo, keepalive: true }).catch(() => {});
    } catch { /* medir nunca rompe la ficha */ }
  }

  // #891: tarjeta de características, debajo de la foto principal (nunca en su lugar). Si no se puede dibujar, no se enseña.
  async function pintarTarjeta(pieza) {
    datosImg.hidden = true;
    if (!pieza.caracteristicas) return;
    try {
      const lienzo = await lienzoDeDatos(new URL(pieza.tarjeta_foto, location.href).pathname, pieza.caracteristicas);   // aquí es el mismo origen
      if (actual !== pieza) return;   // ya se pasó a otra pieza
      datosImg.src = lienzo.toDataURL('image/jpeg', 0.85);
      datosImg.alt = `Características: ${pieza.caracteristicas.join('. ')}.`;
      datosImg.hidden = false;
    } catch { /* sin portada o sin red: la ficha queda igual */ }
  }

  // ---- «Comprar ya», «Agregar al carrito», «¿Dudas?» (enlace directo a WhatsApp) y Compartir ----
  async function compartir() {
    if (!actual) return;
    evento('compartir', actual.codigo);
    const url = `https://eldolaron.com/?pieza=${encodeURIComponent(actual.codigo)}`;
    try {
      if (navigator.share) { await navigator.share({ title: actual.nombre, text: `${actual.nombre} en El Dolarón`, url }); return; }
    } catch (error) { if (error?.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); avisoFicha.textContent = 'Enlace copiado'; }
    catch { avisoFicha.textContent = `Copia este enlace: ${url}`; }
  }
  // «lo_quiero» sigue siendo el evento de «abrió WhatsApp desde la ficha»: la métrica de #651 no cambia de nombre.
  botonDudas.addEventListener('click', () => { if (actual) evento('lo_quiero', actual.codigo); });   // el enlace lo abre el navegador
  botonCompartir.addEventListener('click', compartir);
  botonComprar.hidden = !opciones.comprar;
  botonComprar.addEventListener('click', () => { if (!actual) return; evento('comprar_ya', actual.codigo); opciones.comprar(actual); });
  // Con la pieza ya en el carrito el botón pasa a «Ver carrito» (como Amazon): un segundo toque no la agrega otra vez.
  const carrito = opciones.carrito;
  botonCarrito.hidden = !carrito;
  const pintarCarrito = () => {
    botonCarrito.textContent = actual && carrito?.tiene(actual.codigo) ? `En tu carrito (${carrito.cantidad()}) · Ver carrito` : 'Agregar al carrito';
  };
  botonCarrito.addEventListener('click', () => {
    if (!actual) return;
    if (carrito.tiene(actual.codigo)) { carrito.abrir(); return; }
    const estado = carrito.agregar(actual);
    if (estado === 'agregado') {
      evento('carrito_agregar', actual.codigo);
      avisoFicha.textContent = `Agregado al carrito. Llevas ${carrito.cantidad()} ${carrito.cantidad() === 1 ? 'pieza' : 'piezas'}.`;
    } else if (estado === 'lleno') avisoFicha.textContent = 'Tu carrito está lleno (10 piezas). Aparta lo que llevas y luego sigue con las demás.';
    pintarCarrito();
  });

  function pintarFicha(pieza) {
    actual = pieza;
    evento('ficha_abierta', pieza.codigo);
    reiniciarZoom();
    dialogTitle.textContent = pieza.nombre;
    dialogImg.src = pieza.foto; dialogImg.alt = pieza.nombre;   // siempre la foto completa, no el recorte
    otraFoto.hidden = !pieza.foto_tienda; otraFoto.textContent = 'Ver foto de la tienda';   // #513: con imagen oficial primero, la que tomó la tienda
    const rubro = rubroDe(pieza);
    dialogMeta.textContent = [rubro && rubro !== 'Otros' ? rubro : '', pieza.talla ? `Talla ${pieza.talla}` : '', pieza.codigo,
      // #800: en qué tienda está (nombre; nunca cuántas hay). Sin el campo (servidor anterior) no se dice nada.
      pieza.tiendas?.length ? `Está en ${pieza.tiendas.join(' y ')}` : ''].filter(Boolean).join(' · ');
    pintarPrecio(dialogPrice, pieza);
    if (pieza.precio_lista > pieza.precio) dialogPrice.append(el('b', '', `Ahorras ${precio(pieza.precio_lista - pieza.precio)}`));
    precioBarra.textContent = precio(pieza.precio);
    selloUltima.hidden = pieza.ultima !== true;   // lo decide el servidor; sin el campo no se muestra nada
    textoPieza.textContent = pieza.descripcion || '';   // #723: solo llega si gerencia la aprobó
    textoPieza.hidden = !pieza.descripcion;
    void pintarTarjeta(pieza);
    compra.textContent = lineaApartado(pieza);
    avisoFicha.textContent = '';
    botonDudas.href = enlaceLoQuiero(pieza);
    pintarCarrito();
    pintarNav();
  }
  function abrirFicha(pieza, disparador) {
    focoAnterior = disparador;
    pintarFicha(pieza);
    dialog.showModal();
    dialogClose.focus();
    mostrarPista();
  }
  // ---- Anterior / Siguiente (#688): recorre `cargadas` en el orden del catálogo; al final pide la siguiente página ----
  const indiceActual = () => cargadas.findIndex((c) => c.pieza === actual);
  function pintarNav() {
    const i = indiceActual();
    botonAnterior.disabled = i <= 0;
    botonSiguiente.disabled = i < 0 || (i >= cargadas.length - 1 && more.hidden);
    contador.textContent = i < 0 ? '' : `${i + 1} de ${Math.max(total, cargadas.length)}`;
  }
  let moviendo = false;
  async function moverFicha(paso) {
    if (moviendo || !dialog.open) return;
    const i = indiceActual();
    if (i < 0) return;
    let j = i + paso;
    if (j >= cargadas.length && !more.hidden) {
      moviendo = true; botonSiguiente.disabled = true;
      try { await cargar(false); } finally { moviendo = false; }
      if (!dialog.open || indiceActual() !== i) return;
    }
    if (j < 0 || j >= cargadas.length) { pintarNav(); return; }
    focoAnterior = cargadas[j].boton;
    reiniciarZoom();
    pintarFicha(cargadas[j].pieza);
    fichaScroll.scrollTop = 0;
  }
  botonAnterior.addEventListener('click', () => moverFicha(-1));
  botonSiguiente.addEventListener('click', () => moverFicha(1));
  dialog.addEventListener('keydown', (ev) => {
    if (ev.target.matches('input, textarea, select')) return;
    if (ev.key === 'ArrowLeft') { ev.preventDefault(); moverFicha(-1); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); moverFicha(1); }
  });
  dialogClose.addEventListener('click', () => dialog.close());
  // Esc cierra la ficha (comportamiento nativo del dialog); el fondo (fuera del cuadro) también.
  dialog.addEventListener('click', (ev) => { if (ev.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => {
    reiniciarZoom();
    if (focoAnterior?.isConnected) focoAnterior.focus();
  });

  // Precio con su precio de lista tachado.
  function pintarPrecio(nodo, pieza) {
    nodo.textContent = precio(pieza.precio);
    if (pieza.precio_lista > pieza.precio) {
      const lista = el('s');
      lista.append(el('span', 'solo-lectores', 'Precio de lista '), precio(pieza.precio_lista));
      nodo.append(lista);
    }
  }

  // La tarjeta entera abre la ficha, nunca WhatsApp.
  function tarjeta(pieza) {
    const li = el('li');
    const boton = el('button', 'pieza');
    boton.type = 'button';
    boton.setAttribute('aria-label', `Ver ${pieza.nombre}, ${precio(pieza.precio)}${pieza.ultima ? ', última pieza' : ''}`);
    const foto = el('span', pieza.recorte ? 'pieza-foto con-recorte' : 'pieza-foto');
    const img = new Image();
    img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
    img.addEventListener('error', () => {
      if (pieza.recorte && img.src === pieza.recorte) { foto.classList?.remove('con-recorte'); img.src = pieza.foto; }
      else img.remove();
    });
    img.src = pieza.recorte || pieza.foto;
    foto.append(img);
    if (pieza.ultima) foto.append(el('span', 'pieza-sello', '¡Última pieza!'));
    if (pieza.precio_lista > pieza.precio) {
      const pct = Math.round((1 - pieza.precio / pieza.precio_lista) * 100);
      if (pct >= 5) foto.append(el('span', 'pieza-ahorro', `-${pct}%`));
    }
    const rubro = rubroDe(pieza);
    const nombre = el('span', 'pieza-nombre', pieza.nombre === 'Ropa' ? 'Ropa americana' : pieza.nombre);
    const detalle = el('span', 'pieza-detalle', [rubro && rubro !== 'Otros' ? rubro : '', pieza.talla ? `Talla ${pieza.talla}` : ''].filter(Boolean).join(' · '));
    const valor = el('strong', 'pieza-precio');
    pintarPrecio(valor, pieza);
    const disp = el('span', 'pieza-disp', 'Disponible');
    boton.append(foto, nombre, detalle, valor, disp);
    boton.addEventListener('click', () => abrirFicha(pieza, boton));
    cargadas.push({ pieza, boton });
    li.append(boton);
    return li;
  }

  async function pedir(params, signal) {
    const r = await fetch(`/api/catalogo?${params}`, { signal, headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    if (!Array.isArray(data?.piezas)) throw new Error('Respuesta inesperada');
    return data;
  }

  // Una pieza por código: está entre las ya cargadas o se pide (la búsqueda del servidor incluye `codigo`). Si no aparece, no pasa nada.
  async function abrirPorCodigo(codigo, piezas = []) {
    let pieza = piezas.find((x) => x.codigo === codigo);
    if (!pieza) { try { pieza = (await pedir(new URLSearchParams({ q: codigo }))).piezas.find((x) => x.codigo === codigo); } catch { /* sin la pieza, queda el catálogo */ } }
    if (pieza && !dialog.open) abrirFicha(pieza, null);
    return pieza;
  }
  // ?pieza= (#590): se abre tras la primera carga.
  async function abrirDeseada(piezas) {
    const codigo = deseada; deseada = '';
    if (codigo) await abrirPorCodigo(codigo, piezas);
  }

  // ---- Filtros (#672): chips de categoría, de precio y «Llegó esta semana», más el menú de talla ----
  const hayFiltros = () => Boolean(elegido.talla) || elegido.banda >= 0 || elegido.dias;
  const chipsCategoria = [];   // [clave, chip]
  const chipsExtra = [];       // [() => ¿activo?, chip]
  function pintar() {
    for (const [clave, chip] of chipsCategoria) chip.setAttribute('aria-pressed', String(clave === elegido.categoria));
    for (const [activo, chip] of chipsExtra) chip.setAttribute('aria-pressed', String(activo()));
    tallaSelect.value = elegido.talla;
  }
  // Menú de tallas con las que hay en la categoría y búsqueda actuales; si la elegida ya no está, se conserva para no esconder el filtro.
  function pintarTallas(tallas) {
    const lista = elegido.talla && !tallas.includes(elegido.talla) ? [elegido.talla, ...tallas] : tallas;
    tallaSelect.replaceChildren(...[['', 'Todas las tallas'], ...lista.map((t) => [t, t])].map(([valor, texto]) => { const o = el('option', '', texto); o.value = valor; return o; }));
    tallaSelect.value = elegido.talla;
    tallaBox.hidden = lista.length === 0;
  }
  // Cada cambio de filtro vuelve a la página 1, queda en la URL (compartir y botón Atrás) y recarga; la búsqueda `q` no se toca.
  function aplicar(cambio) {
    cambio();
    const nueva = busquedaConFiltros(location.search, elegido);
    if (nueva !== location.search) history.pushState(null, '', `${location.pathname}${nueva}${location.hash}`);
    pintar();
    cargar(true);
  }
  addEventListener('popstate', () => { Object.assign(elegido, filtrosDeUrl(location.search)); pintar(); cargar(true); });

  // `registrar` (#1094): solo la carga que nace de enviar el buscador cuenta como una búsqueda; filtros, «Ver más», Atrás y reintentos no.
  async function cargar(reiniciar, registrar = false) {
    controller?.abort();
    const mio = (controller = new AbortController());
    // 15 s y se da por fallida: una red lenta no deja «Cargando…» para siempre.
    const reloj = setTimeout(() => mio.abort(TIEMPO), 15000);
    if (reiniciar) { siguiente = null; grid.replaceChildren(); cargadas.length = 0; }
    fallback.hidden = true;
    more.hidden = true;
    status.textContent = 'Cargando piezas…';
    root.setAttribute('aria-busy', 'true');
    const params = paramsDeFiltros(elegido);
    if (siguiente) params.set('despues', siguiente);
    if (busqueda) params.set('q', busqueda);
    if (reiniciar) params.set('tallas', '1');   // el menú de tallas se arma con la primera página de cada búsqueda
    if (registrar && busqueda) params.set('registrar', '1');
    try {
      const data = await pedir(params, mio.signal);
      if (mio.signal.aborted) throw new Error('Cancelada');
      const primera = !cargado;
      cargado = true;
      chips.hidden = false;
      searchForm.hidden = false;
      // Una API anterior a #672 no manda `tallas` ni filtra: sin ella no se muestran filtros que no hacen nada.
      if (reiniciar) { filtros.hidden = !Array.isArray(data.tallas); if (!filtros.hidden) pintarTallas(data.tallas); }
      siguiente = data.siguiente || null;
      grid.append(...data.piezas.map(tarjeta));
      more.hidden = !data.hay_mas;
      total = Number(data.total) || 0;
      if (dialog.open) pintarNav();
      status.textContent = grid.children.length ? `${grid.children.length} de ${Number(data.total) || grid.children.length} piezas` : busqueda
        ? `No encontramos piezas para «${busqueda}»${hayFiltros() ? ' con esos filtros' : ''}. Prueba otra palabra o pregunta por WhatsApp.`
        : hayFiltros()
          ? 'No hay piezas con esos filtros. Quita alguno para ver más.'
          : 'Por ahora no hay piezas en esta categoría. Prueba otra o pregunta por WhatsApp.';
      if (primera) abrirDeseada(data.piezas);
    } catch {
      if (mio.signal.aborted && mio.signal.reason !== TIEMPO) return;   // otra búsqueda la reemplazó
      status.textContent = '';
      if (!cargado) { chips.hidden = true; searchForm.hidden = true; }
      if (!grid.children.length) fallback.hidden = false;
      else { more.hidden = false; status.textContent = 'No pudimos cargar más piezas. Intenta de nuevo.'; }
    } finally {
      clearTimeout(reloj);
      if (controller === mio) root.removeAttribute('aria-busy');
    }
  }

  searchForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    busqueda = searchInput.value.trim();
    clearBtn.hidden = !busqueda;
    cargar(true, true);
  });
  clearBtn.addEventListener('click', () => {
    searchInput.value = ''; busqueda = ''; clearBtn.hidden = true;
    cargar(true);
  });
  for (const [clave, nombre] of CATEGORIAS) {
    const chip = el('button', 'chip', nombre);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(clave === elegido.categoria));
    chip.addEventListener('click', () => {
      if (clave === elegido.categoria) return;
      aplicar(() => { elegido.categoria = clave; elegido.talla = ''; });   // las tallas dependen de la categoría
    });
    chipsCategoria.push([clave, chip]);
    chips.append(chip);
  }
  // Un filtro de precio a la vez; tocar el activo lo quita. «Llegó esta semana» se combina con todo.
  function chipFiltro(texto, activo, cambio) {
    const chip = el('button', 'chip', texto);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(activo()));
    chip.addEventListener('click', () => aplicar(cambio));
    chipsExtra.push([activo, chip]);
    chipsFiltros.append(chip);
  }
  chipFiltro('Llegó esta semana', () => elegido.dias, () => { elegido.dias = !elegido.dias; });
  BANDAS.forEach(([, , rotulo], i) => chipFiltro(rotulo, () => elegido.banda === i, () => { elegido.banda = elegido.banda === i ? -1 : i; }));
  tallaSelect.addEventListener('change', () => aplicar(() => { elegido.talla = tallaSelect.value; }));
  more.addEventListener('click', () => cargar(false));
  retry.addEventListener('click', () => cargar(true));
  cargar(true);
}
