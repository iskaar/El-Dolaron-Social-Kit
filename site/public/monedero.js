// El monedero dentro del sitio (#1306, parte 2): movimientos, compras con su recibo y apartados. Solo lee; cancelar un apartado o
// reportar su pago sigue en el portal. socio.js lo carga al abrir una de esas pestañas y solo si el servidor ya contesta esas rutas.
// Los textos de estado de un apartado son los del portal (apartados.js es copia de app/public/).
import { agruparMias, pesos } from "./vender.js";
import { estadoApartado, detalleApartado, puedeAvisarPago } from "./apartados.js";

const PORTAL = "https://dolarones.eldolaron.com";
const enD = (c) => (c / 100).toLocaleString("es-MX", { maximumFractionDigits: 2 }) + " D";
const fecha = (iso) => new Date(iso).toLocaleDateString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "short", year: "numeric" });

/** Qué pasó, dicho a quien lo ve. Los tipos son los de app/src/reversos.ts más «vencido»; check_site_monedero.cjs revisa que no falte uno. */
export const MOVIMIENTOS = {
  compra: "Ganaste por tu compra",
  canje: "Usaste en una compra",
  reverso_canje: "Regresaron a tu saldo por una compra cancelada o devuelta",
  reverso_compra: "Se retiraron por una compra cancelada o devuelta",
  promo: "Bono de promoción",
  reverso_promo: "Se retiró un bono de promoción por una compra cancelada",
  reinauguracion: "Bono de reinauguración",
  reverso_reinauguracion: "Se retiró el bono de reinauguración por una compra cancelada o devuelta",
  reto: "Cumpliste un reto",
  regalo: "Regalo de apertura",
  reemplazo: "Cambio de tu regalo de apertura",
  alta_referido: "Te uniste con el código de un socio",
  referido: "Alguien que invitaste hizo su primera compra",
  referido_nuevo: "Tu primera compra como invitado",
  reverso_referido: "Se retiró un premio de invitación por una compra cancelada",
  vencido: "Vencieron sin usarse",
};
/** Con un tipo que esta versión no conoce, dice al menos si sumó o restó. */
export const textoMovimiento = (m) => MOVIMIENTOS[m.tipo] ?? (m.importe > 0 ? "Se sumaron a tu saldo" : "Se descontaron de tu saldo");
export const importeMovimiento = (m) => (m.importe > 0 ? "+" : "−") + enD(Math.abs(m.importe));

const FORMAS = { efectivo: "Efectivo", tarjeta: "Tarjeta", transferencia: "Transferencia", mixto: "Más de una forma de pago" };
/** Los renglones de abajo del recibo: [concepto, valor]. */
export function cuentasRecibo(r) {
  return [
    ["Total", pesos(r.total)],
    ...(r.d_usados > 0 ? [["Dolarones usados", "−" + enD(r.d_usados)], ["Pagado en dinero", pesos(r.pago_monetario)]] : []),
    ["Forma de pago", FORMAS[r.forma_pago] ?? r.forma_pago],
    ["Dolarones ganados", enD(r.d_ganados) + (r.cancelada ? " (cancelados)" : "")],
    ...(r.d_bonos > 0 ? [["Bonos de esta compra", enD(r.d_bonos)]] : []),
  ];
}
/** El sitio no usa los signos (✓ ⏳ ⚠ ✕) con que el portal empieza cada estado: el color y el texto lo dicen. */
export const sinSigno = (texto) => texto.replace(/^[^\p{L}\p{N}¿¡$]+/u, "");

const el = (etiqueta, clase, ...hijos) => {
  const nodo = document.createElement(etiqueta);
  if (clase) nodo.className = clase;
  nodo.append(...hijos.filter((h) => h !== null && h !== undefined));
  return nodo;
};
const boton = (clase, texto, alTocar) => {
  const b = el("button", clase, texto);
  b.type = "button";
  b.addEventListener("click", alTocar);
  return b;
};

/** `api(ruta)` es la de socio.js (con la sesión); `alVencer()` cierra la sesión; `textoError(e)` la explica. */
export function iniciarMonedero({ api, textoError, alVencer }) {
  const hoja = document.getElementById("sheet-compra"), cuerpo = document.getElementById("compra-cuerpo");
  let vuelta = 0;            // invalida lo que se pidió antes de cerrar sesión o de volver a abrir la hoja
  const abiertas = new Set();

  const movimiento = (m) => el("li", "mono-fila",
    el("span", "mono-que", textoMovimiento(m), el("small", "", fecha(m.fecha))),
    el("strong", m.importe > 0 ? "mono-suma" : "", importeMovimiento(m)));

  function compra(r) {
    const abrir = boton("mono-fila mono-abre", "", () => abrirRecibo(r.id));
    abrir.append(el("span", "mono-que", fecha(r.creado_en), el("small", "", r.cancelada ? "Cancelada · ver recibo" : "Ver recibo")), el("strong", "", pesos(r.total)));
    return el("li", "", abrir);
  }

  function apartado(p) {
    const ahora = Date.now(), estado = estadoApartado(p, ahora), varias = p.lineas.length > 1, primera = p.lineas[0];
    const foto = el("span", "mono-foto");
    if (primera) {
      const img = new Image(64, 64);
      img.alt = ""; img.loading = "lazy"; img.decoding = "async";
      img.addEventListener("error", () => img.remove());   // una pieza vendida ya no tiene foto pública
      img.src = `${PORTAL}/api/catalogo/foto/${encodeURIComponent(primera.codigo)}`;
      foto.append(img);
    }
    return el("li", "mono-apartado", foto, el("div", "",
      el("strong", "", varias ? `${p.lineas.length} piezas` : primera?.nombre ?? "Pieza"),
      varias ? el("ul", "mono-piezas", ...p.lineas.map((l) => el("li", "", `${l.nombre} · ${pesos(l.precio * l.cantidad)}`))) : null,
      el("p", "mono-datos", `P-${p.folio} · ${pesos(p.subtotal + p.envio)} · ${p.entrega === "envio" ? "Envío" : `Recoger en ${p.recoge_en_nombre || "Soledad"}`}`),
      el("p", `mono-estado es-${estado.clase}`, sinSigno(estado.texto)),
      ...detalleApartado(p, ahora).map((t) => el("p", "mono-datos", t))));
  }
  function pintarApartados({ apartados }) {
    const { esperando, pagadas, anteriores } = agruparMias(apartados), activos = [...esperando, ...pagadas];
    const enlace = el("a", "acc-portal-link", "Reportar mi pago o cancelar en el portal");
    Object.assign(enlace, { href: `${PORTAL}/#apartados`, target: "_blank", rel: "noopener" });
    return [
      activos.length ? el("ul", "mono-lista", ...activos.map(apartado)) : el("p", "mono-vacio", "No tienes apartados abiertos."),
      activos.some((p) => p.cancelable || puedeAvisarPago(p)) ? el("div", "mono-portal", enlace, el("p", "acc-consent", "El portal te pide entrar otra vez con tu celular.")) : null,
      anteriores.length ? el("details", "mono-previos", el("summary", "", `Anteriores (${anteriores.length})`), el("ul", "mono-lista", ...anteriores.map(apartado))) : null,
    ].filter(Boolean);
  }

  const VISTAS = {
    movimientos: { ruta: "movimientos?limit=20", filas: (r) => r.movimientos.map(movimiento),
      vacio: "Todavía no hay movimientos. Aquí verás lo que ganas, lo que usas y lo que vence." },
    compras: { ruta: "recibos?limit=10", filas: (r) => r.recibos.map(compra),
      vacio: "Todavía no hay compras. Aparecen aquí cuando muestras tu código o das tu número de socio en caja." },
    apartados: { ruta: "apartados" },
  };

  const cargando = () => { const p = el("p", "mono-carga", "Cargando…"); p.setAttribute("role", "status"); return p; };

  async function cargar(vista, cursor = "") {
    const mia = vuelta, panel = document.getElementById(`mono-${vista}`), { ruta, filas, vacio } = VISTAS[vista];
    const teniaFoco = panel.contains(document.activeElement);
    if (cursor) panel.lastChild.replaceWith(cargando()); else panel.replaceChildren(cargando());
    try {
      const r = await api(ruta + (cursor && "&cursor=" + encodeURIComponent(cursor)));
      if (mia !== vuelta) return;
      panel.lastChild.remove();
      if (!filas) { panel.append(...pintarApartados(r)); return; }
      const nuevas = filas(r);
      if (cursor) panel.querySelector(".mono-lista").append(...nuevas);
      else panel.append(nuevas.length ? el("ul", "mono-lista", ...nuevas) : el("p", "mono-vacio", vacio));
      if (r.siguiente) panel.append(boton("btn btn-ghost mono-mas", "Ver más", () => cargar(vista, r.siguiente)));
      if (teniaFoco) (nuevas[0]?.querySelector("button") ?? panel).focus({ preventScroll: true });
    } catch (e) {
      if (mia !== vuelta) return;
      if (e.status === 401) { alVencer(); return; }
      const aviso = el("p", "", textoError(e));
      aviso.setAttribute("role", "alert");
      panel.lastChild.replaceWith(el("div", "mono-falla", aviso, boton("btn btn-ghost", "Reintentar", () => cargar(vista, cursor))));
      if (teniaFoco) panel.lastChild.lastChild.focus({ preventScroll: true });
    }
  }

  async function abrirRecibo(id) {
    const mia = vuelta;
    cuerpo.replaceChildren(cargando());
    if (!hoja.open) hoja.showModal();
    try {
      const r = await api("recibos/" + encodeURIComponent(id));
      if (mia !== vuelta) return;
      cuerpo.replaceChildren(
        el("p", "mono-datos", fecha(r.creado_en)),
        ...(r.cancelada ? [el("p", "mono-estado es-cerrada", "Compra cancelada")] : []),
        el("ul", "mono-lista", ...r.lineas.map((l) => el("li", "mono-fila", el("span", "mono-que", l.nombre, l.cantidad > 1 ? el("small", "", `${l.cantidad} × ${pesos(l.precio)}`) : null),
          el("strong", "", pesos(l.precio * l.cantidad))))),
        el("dl", "mono-cuentas", ...cuentasRecibo(r).map(([que, cuanto]) => el("div", "", el("dt", "", que), el("dd", "", cuanto)))),
        el("p", "sheet-note", "Es tu comprobante de compra, no una factura."));
    } catch (e) {
      if (mia !== vuelta) return;
      if (e.status === 401) { hoja.close(); alVencer(); return; }
      const aviso = el("p", "", textoError(e));
      aviso.setAttribute("role", "alert");
      cuerpo.replaceChildren(el("div", "mono-falla", aviso, boton("btn btn-ghost", "Reintentar", () => abrirRecibo(id))));
    }
  }

  return {
    mostrar(vista) { if (!abiertas.has(vista)) { abiertas.add(vista); cargar(vista); } },
    /** Al cerrar sesión y cada vez que se abre la hoja: nada de lo anterior se queda. */
    limpiar() {
      vuelta++; abiertas.clear();
      for (const vista of Object.keys(VISTAS)) document.getElementById(`mono-${vista}`).replaceChildren();
      if (hoja.open) hoja.close();
      cuerpo.replaceChildren();
    },
  };
}
