// Cobro con tarjeta dentro de la hoja «Tu pedido» (#1318). Solo del sitio: compra.js lo carga con import() al tocar «Continuar».
// La tarjeta se escribe en el Card Payment Brick de Mercado Pago (aquí solo llega un token de un uso), el servidor cobra y la hoja cuenta cómo quedó
// con la etiqueta de la «ó». El monto, el correo y la referencia del cobro salen de la base: lo de aquí solo se muestra.
// La clave del ticket es su única credencial: va en la ruta de nuestra API y de nuestro ticket, nunca en un log, en medición ni a un tercero.
import { pesos } from "./vender.js";
import { API_PORTAL } from "./origen-compra.js";

const SDK = "https://sdk.mercadopago.com/js/v2";
const ESPERA_MS = 15_000;          // lo que se le da al script y al formulario para aparecer
const REENVIOS_MS = [2000, 5000];  // sin saber si se cobró se repite EL MISMO cuerpo: la llave de idempotencia del servidor no deja cobrar dos veces
const RETO_MS = 10 * 60_000;       // ponytail: tope de un reto abandonado; el reto del banco suele vencer antes
const TITULO = "Pagar con tarjeta";
const SIN_FORMULARIO = "No cargó el formulario. Puedes pagar en la página de Mercado Pago.";

// El ícono de la tienda: la «ó» con su etiqueta (la maqueta aprobada). «Aprobado» quieto es el ícono oficial; la estrella solo sale si el pago pasó.
const DIBUJO = `<svg class="cobro-marca" viewBox="-16 3.9 150 150" aria-hidden="true">
<path class="cobro-letra" fill-rule="evenodd" d="M55.15 42.03C48.59 42.69 42.22 44.92 36.83 48.7C31.45 52.48 27.15 57.75 24.54 63.78C21.93 69.81 20.86 76.53 21.47 83.07C22.08 89.6 24.45 95.95 28.44 101.22C32.43 106.47 37.9 110.56 43.96 113.03C50.02 115.49 56.71 116.43 63.27 115.86C69.83 115.28 76.27 113.15 81.69 109.39C87.1 105.64 91.36 100.34 93.85 94.27C96.34 88.2 97.17 81.46 96.52 74.92C95.86 68.37 93.68 62.01 89.82 56.65C85.97 51.3 80.59 47.1 74.53 44.65C68.46 42.21 61.71 41.36 55.15 42.03ZM57.66 69.07C60.42 68.73 63.37 69.69 65.47 71.53C67.56 73.37 68.83 76.1 69.06 78.92C69.29 81.74 68.5 84.66 66.8 86.92C65.09 89.19 62.51 90.8 59.75 91.14C56.98 91.48 54.03 90.56 51.94 88.71C49.84 86.86 48.57 84.1 48.35 81.27C48.12 78.45 48.93 75.56 50.64 73.3C52.33 71.04 54.9 69.41 57.66 69.07Z"/>
<g class="cobro-vuelta"><g class="cobro-etiqueta">
<path d="M67.08 48.25c0.52 0.37 1.16 0.53 1.79 0.43l9.22 -1.46c0.63 -0.1 1.19 -0.45 1.57 -0.96l18.58 -25.57c0.78 -1.07 0.54 -2.58 -0.53 -3.36l-17.71 -12.87c-1.07 -0.78 -2.58 -0.54 -3.36 0.53l-18.58 25.57c-0.37 0.52 -0.53 1.16 -0.43 1.79l1.46 9.22c0.1 0.63 0.45 1.19 0.96 1.57z" fill="#FFD447" stroke="#fff" stroke-width="5.1" stroke-linejoin="round" paint-order="stroke"/>
<path class="cobro-estrella" d="M75.82 18.42c0.36 -0.73 1.41 -0.73 1.77 0l2.34 4.74l5.23 0.76c0.81 0.12 1.13 1.11 0.55 1.69l-3.79 3.69l0.89 5.21c0.14 0.81 -0.71 1.42 -1.43 1.04l-4.68 -2.46l-4.68 2.46c-0.72 0.38 -1.57 -0.23 -1.43 -1.04l0.89 -5.21l-3.79 -3.69c-0.59 -0.57 -0.26 -1.57 0.55 -1.69l5.23 -0.76z"/>
<g class="cobro-puntos"><circle cx="69" cy="27.7" r="2.4" style="--i:0"/><circle cx="76.2" cy="27.7" r="2.4" style="--i:1"/><circle cx="83.4" cy="27.7" r="2.4" style="--i:2"/></g>
</g></g>
<path class="cobro-rayas" d="M66 14 61 6M96 2.500 98.500-6.500M107 32 116 34"/>
</svg>`;

let cargaSdk = null;
/** El script de Mercado Pago, una sola vez (autorizado solo para esto); si no carga, el siguiente intento lo vuelve a pedir. */
function sdk() {
  return cargaSdk ??= new Promise((ok, mal) => {
    if (window.MercadoPago) return ok();
    const script = document.createElement("script");
    const fallar = () => { script.remove(); cargaSdk = null; mal(new Error("sdk")); };
    const reloj = setTimeout(fallar, ESPERA_MS);
    script.src = SDK;
    script.onload = () => { clearTimeout(reloj); window.MercadoPago ? ok() : fallar(); };
    script.onerror = () => { clearTimeout(reloj); fallar(); };
    document.head.append(script);
  });
}

/** El formulario con los colores y radios del sitio. Letra de 16 px o más: con menos, iOS hace zoom al tocar un campo. */
function estilo() {
  const css = getComputedStyle(document.documentElement);
  const v = (nombre) => css.getPropertyValue(nombre).trim();
  return {
    textPrimaryColor: v("--navy-deep"), textSecondaryColor: v("--ink-muted"), baseColor: v("--navy"), baseColorFirstVariant: v("--navy-hover"),
    buttonTextColor: v("--white"), formBackgroundColor: v("--white"), inputBackgroundColor: v("--white"), errorColor: v("--red-text"),
    outlinePrimaryColor: v("--navy"), outlineSecondaryColor: v("--line-control"),
    borderRadiusSmall: v("--r-sm"), borderRadiusMedium: v("--r-md"), borderRadiusLarge: v("--r-lg"), borderRadiusFull: v("--r-boton"),
    fontSizeExtraSmall: "13px", fontSizeSmall: "16px", fontSizeMedium: "16px", fontSizeLarge: "18px",
    inputVerticalPadding: "12px", inputHorizontalPadding: "12px", formPadding: "0px",
  };
}

let sesion = null;   // la compra que la hoja tiene a su cargo; una nueva suelta la anterior

/**
 * La hoja ya muestra `.apartar-cobro` (apartar.js): aquí se llena. Regresa en cuanto queda a su cargo. `alSalir()` al cerrar la hoja o volver a los datos.
 */
export function cobrar({ llave, ticket, url_pago, total, correo, piezas, alSalir }) {
  sesion?.salir();
  const hoja = document.getElementById("apartar-dialogo");
  const q = (sel) => hoja.querySelector(sel);
  const vista = q(".apartar-cobro");
  // Se cerró o se volvió a los datos mientras cargaba este módulo: no se monta nada.
  if (!hoja.open || vista.hidden) { alSalir?.(); return; }

  const titulo = q(".apartar-titulo"), tarjeta = q(".cobro-tarjeta"), cajaReto = q("#cobro-reto"), resultado = q(".cobro-resultado");
  const carga = q(".cobro-carga"), falla = q(".cobro-falla"), mp = q(".cobro-mp"), boton = q(".cobro-accion"), otra = q(".cobro-otra");
  const volver = q(".cobro-volver");
  if (!resultado.querySelector(".cobro-marca")) resultado.insertAdjacentHTML("afterbegin", DIBUJO);
  const marca = resultado.querySelector(".cobro-marca");
  const clave = ticket.slice("/pedido/".length);
  const varias = piezas > 1;
  let vivo = true, formulario = null, banco = null, turno = 0, alPulsar = null, despertar = null;

  const yo = sesion = { salir };
  function desmontar(brick, caja) {
    try { brick?.unmount(); } catch { /* ya no estaba */ }
    caja.replaceChildren();
  }
  function salir() {
    if (!vivo) return;
    vivo = false; turno++;
    hoja.removeEventListener("close", salir);
    volver.removeEventListener("click", salir);
    despertar?.();
    desmontar(formulario, q("#cobro-formulario"));
    desmontar(banco, cajaReto);
    cajaReto.hidden = true; resultado.hidden = true;
    if (sesion === yo) sesion = null;
    alSalir?.();
  }
  hoja.addEventListener("close", salir);
  volver.addEventListener("click", salir);
  boton.onclick = () => alPulsar?.();

  /** Una de las tres caras de la hoja: la tarjeta, el reto del banco o el resultado. */
  function mostrar(cual, encabezado = TITULO) {
    for (const nodo of [tarjeta, cajaReto, resultado]) nodo.hidden = nodo !== cual;
    titulo.textContent = encabezado;
    vista.closest(".sheet-body")?.scrollTo(0, 0);
  }

  function sinFormulario() {
    carga.hidden = true;
    falla.textContent = SIN_FORMULARIO;
    mp.classList.replace("btn-ghost", "btn-navy");
  }

  /** Cada intento lleva un formulario nuevo: el token es de un solo uso. */
  async function montar() {
    // ponytail: la persona vuelve a escribir su tarjeta; con una llave de prueba se puede ver si basta con dejar montado el mismo formulario.
    const mio = ++turno;
    desmontar(formulario, q("#cobro-formulario")); formulario = null;
    mostrar(tarjeta);
    titulo.focus({ preventScroll: true });
    q(".cobro-total").textContent = `Total ${pesos(total)}`;
    mp.href = url_pago;
    mp.classList.replace("btn-navy", "btn-ghost");
    falla.textContent = ""; carga.hidden = false;
    const reloj = setTimeout(() => { if (vivo && mio === turno) sinFormulario(); }, ESPERA_MS);
    const listo = () => {
      clearTimeout(reloj);
      if (!vivo || mio !== turno) return;
      carga.hidden = true; falla.textContent = "";
      mp.classList.replace("btn-navy", "btn-ghost");
    };
    try {
      await sdk();
      if (!vivo || mio !== turno) return clearTimeout(reloj);
      const creado = await new window.MercadoPago(llave, { locale: "es-MX" }).bricks().create("cardPayment", "cobro-formulario", {
        initialization: { amount: total / 100, payer: { email: correo } },
        customization: {
          visual: { hideFormTitle: true, texts: { formSubmit: `Pagar ${pesos(total)}` }, style: { theme: "default", customVariables: estilo() } },
          paymentMethods: { minInstallments: 1, maxInstallments: 1 },
        },
        callbacks: {
          onReady: listo,
          onSubmit: (datos) => mandar(datos),
          onError: (error) => { if (error?.type === "critical" && vivo && mio === turno) { clearTimeout(reloj); sinFormulario(); } },
        },
      });
      if (!vivo || mio !== turno) creado?.unmount(); else formulario = creado;
    } catch {
      clearTimeout(reloj);
      if (vivo && mio === turno) sinFormulario();
    }
  }

  /* ---------- el resultado ---------- */

  function pintar(estado, cabeza, texto, { accion, enlace } = {}) {
    if (estado !== "cobrando") {
      // Termina la vuelta desde donde va la etiqueta; entre más le falta, más tarda.
      const giro = getComputedStyle(marca.querySelector(".cobro-vuelta")).transform;
      const m = giro && giro !== "none" ? new DOMMatrix(giro) : null;
      const desde = m ? (Math.atan2(m.b, m.a) * 180 / Math.PI + 360) % 360 : 0;
      resultado.style.setProperty("--desde", `${desde}deg`);
      resultado.style.setProperty("--t", `${Math.round(180 + (360 - desde) * 1.1)}ms`);
    }
    mostrar(resultado);
    marca.dataset.e = estado;
    q(".cobro-titulo").textContent = cabeza;
    q(".cobro-texto").textContent = texto;
    const monto = q(".cobro-monto");
    monto.textContent = pesos(total);
    monto.hidden = estado !== "si";
    resultado.classList.remove("cambia"); void resultado.offsetWidth; resultado.classList.add("cambia");
    boton.hidden = !accion;
    if (accion) { boton.textContent = accion[0]; alPulsar = accion[1]; }
    otra.hidden = !enlace;
    otra.href = url_pago;
    otra.classList.toggle("btn-navy", enlace === "principal");
    otra.classList.toggle("btn-ghost", enlace !== "principal");
    (accion ? boton : enlace ? otra : titulo).focus({ preventScroll: true });
  }
  const cobrando = () => pintar("cobrando", "Cobrando…", "No cierres esta ventana.");
  const verPedido = (pago) => ["Ver mi pedido", () => { location.href = pago ? `${ticket}?payment_id=${encodeURIComponent(pago)}` : ticket; }];
  const reintentar = ["Intentar de nuevo", () => montar()];

  function terminar(r) {
    if (r.resultado === "aprobado")
      pintar("si", "¡Pago recibido!", `La tienda confirma ${varias ? "tus piezas" : "tu pieza"} y te avisamos por correo.`, { accion: verPedido() });
    else if (r.resultado === "rechazado")
      pintar("no", "No pasó el pago", `No se hizo el cobro. ${r.mensaje || "Revisa los datos o prueba con otra tarjeta."} ${varias ? "Tus piezas siguen guardadas." : "Tu pieza sigue guardada."}`,
        { accion: reintentar });
    else if (r.resultado === "reembolsado")
      pintar("no", "Tu pago llegó tarde", "El pedido ya había vencido, así que te devolvemos todo a la misma tarjeta.", { accion: verPedido() });
    else if (r.resultado === "reto" && r.reto?.url) retar(r);
    // Aquí no se sabe si se cobró: ni «lo está revisando el banco» ni la promesa de un correo que, sin cobro, nunca sale.
    else pintar("rev", "Estamos confirmando tu pago", "No pagues otra vez. Si pasó, te avisamos por correo.", { accion: verPedido(r.resultado === "revision" ? r.pago : "") });
  }

  /** Seguro que no se cobró (4xx o `sin_cobro`). */
  function sinCobro(motivo) {
    if (motivo === "vencido")
      pintar("no", "Se acabó el tiempo", `No se hizo el cobro y ${varias ? "las piezas volvieron" : "la pieza volvió"} al catálogo.`, { accion: ["Cerrar", () => hoja.close()] });
    else if (motivo === "tope")
      pintar("no", "Demasiados intentos", "No se hizo el cobro. Puedes pagar en la página de Mercado Pago.", { enlace: "principal" });
    else
      pintar("no", "No pasó el pago", "No se hizo el cobro. Intenta de nuevo o paga en la página de Mercado Pago.", { accion: reintentar, enlace: "segundo" });
  }

  /** `{ status, datos }` de `…/pagar`, o null sin respuesta. */
  async function pedir(cuerpo) {
    try {
      const r = await fetch(`${API_PORTAL}/api/en-linea/ticket/${clave}/pagar`,
        { method: "POST", headers: { "content-type": "application/json" }, body: cuerpo, cache: "no-store", signal: AbortSignal.timeout(45_000) });
      const datos = await r.json().catch(() => null);
      return { status: r.status, datos };
    } catch { return null; }
  }
  const seguroQueNo = (r) => (r.status >= 400 && r.status < 500) || r.datos?.motivo === "sin_cobro";

  let ocupado = false;
  async function mandar(datos) {
    if (!vivo || ocupado) return;
    ocupado = true;
    const cuerpo = JSON.stringify({ token: datos.token, medio: datos.payment_method_id, emisor: datos.issuer_id, dispositivo: window.MP_DEVICE_SESSION_ID });
    cobrando();
    // Tras un envío sin respuesta clara, solo un 200 con `resultado` es definitivo: un 4xx o `sin_cobro` posterior no dice nada del primero.
    let dudoso = false;
    try {
      for (let i = 0; i <= REENVIOS_MS.length; i++) {
        if (i) await new Promise((ok) => setTimeout(ok, REENVIOS_MS[i - 1]));
        if (!vivo) return;
        const r = await pedir(cuerpo);
        if (!vivo) { alSalir?.(); return; }   // cerró a medio cobro: «Pedidos por pagar» se vuelve a leer con lo que haya pasado
        if (r && r.status < 300 && r.datos?.resultado) return terminar(r.datos);
        if (r && !dudoso && seguroQueNo(r)) return sinCobro(r.datos?.motivo);
        dudoso = true;
      }
      terminar({ resultado: "revision" });
    } finally { ocupado = false; }
  }

  /** 3DS: el banco pide confirmar aquí mismo. El aviso del reto solo apura la pregunta: cómo quedó lo dice el servidor. */
  async function retar({ pago, reto }) {
    const mio = ++turno;
    let avisado = false, cerrado = false, limite = Date.now() + RETO_MS;
    const oir = (e) => { if (!avisado && e.data?.status === "COMPLETE") { avisado = true; despertar?.(); } };
    const quitarBanco = () => { cerrado = true; desmontar(banco, cajaReto); banco = null; };
    addEventListener("message", oir);
    desmontar(formulario, q("#cobro-formulario")); formulario = null;
    mostrar(cajaReto, "Confirma con tu banco");
    titulo.focus({ preventScroll: true });
    const caja = document.createElement("div");
    caja.id = "cobro-banco";
    cajaReto.replaceChildren(caja);
    new window.MercadoPago(llave, { locale: "es-MX" }).bricks().create("statusScreen", "cobro-banco", {
      initialization: { paymentId: pago, additionalInfo: { externalResourceURL: reto.url, creq: reto.creq } },
      customization: { visual: { style: { theme: "default", customVariables: estilo() } } },
      callbacks: { onReady: () => {}, onError: (error) => { if (error?.type === "critical") { limite = 0; despertar?.(); } } },
    }).then((creado) => { if (!vivo || cerrado || mio !== turno) creado?.unmount(); else banco = creado; }, () => {});
    try {
      while (Date.now() < limite) {
        // Mientras el reto está abierto se pregunta cada 5 s por si su aviso no llega; ya avisado, cada 2 s durante 20 s.
        if (!(avisado && !cerrado)) await new Promise((ok) => { const reloj = setTimeout(ok, cerrado ? 2000 : 5000); despertar = () => { clearTimeout(reloj); ok(); }; });
        if (!vivo) return;
        if (avisado && !cerrado) { quitarBanco(); limite = Date.now() + 20_000; cobrando(); }
        const r = await pedir(JSON.stringify({ pago }));
        if (!vivo) return;
        const como = r && r.status < 300 ? r.datos?.resultado : null;
        if (como && como !== "pendiente") { quitarBanco(); cobrando(); return terminar(r.datos); }
      }
      quitarBanco();
      cobrando();
      // Reto abandonado o que no abrió: el servidor lo cierra y entonces sí se sabe. Si el banco ya contestó no se cierra: puede tardar en reflejarse.
      const fin = avisado ? null : await pedir(JSON.stringify({ pago, cerrar: true }));
      if (vivo) terminar(fin && fin.status < 300 && fin.datos?.resultado ? fin.datos : { resultado: "revision", pago });
    } finally { removeEventListener("message", oir); despertar = null; }
  }

  montar();
}
