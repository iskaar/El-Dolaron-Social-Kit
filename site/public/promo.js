// Promoción escrita en /cm (#777): pide GET /api/catalogo/promocion y la pone en el cajón PROMOS y en la franja, con las mismas piezas
// que una fila escrita a mano en index.html. Va después de catalogo.js, que ya quitó las filas vencidas y conectó la pestaña y el cajón.
// Si la API no existe todavía, falla, tarda o contesta otra cosa, la página queda como si no hubiera promoción.
(() => {
  const local = typeof location === "undefined" ? "" : new URLSearchParams(location.search).get("api");   // igual que catalogo.js: solo para probar en la propia computadora
  const API = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(local || "") ? local : "https://dolarones.eldolaron.com";
  const ESPERA = 4000;
  const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const DIA = /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/;
  const diaMes = (dia) => [String(Number(dia.slice(8))), MESES[Number(dia.slice(5, 7)) - 1]];

  // La respuesta, solo si está completa y vigente hoy en la tienda (UTC-6); si no, null.
  function vigente(respuesta, ahora = Date.now()) {
    const p = respuesta && respuesta.promocion;
    if (!p || ![p.titulo, p.oferta, p.condiciones].every((t) => typeof t === "string" && t.trim())) return null;
    const hoy = new Date(ahora - 6 * 3_600_000).toISOString().slice(0, 10);
    return DIA.test(p.desde) && DIA.test(p.hasta) && p.desde <= hoy && hoy <= p.hasta ? p : null;
  }
  // Solo a esta misma página (catálogo o departamento); cualquier otra dirección se ignora.
  function destino(enlace) {
    const url = enlace && typeof enlace.texto === "string" ? String(enlace.url) : "";
    return /^https:\/\/eldolaron\.com\/(\?categoria=[a-z]+)?#catalogo$/.test(url) ? url.slice("https://eldolaron.com/".length) : "";
  }

  if (typeof module !== "undefined") module.exports = { vigente, destino };
  if (typeof document === "undefined") return;

  const $ = (id) => document.getElementById(id);
  const lista = document.querySelector(".promo-ledger"), pestana = $("promos-tab"), cajon = $("promos-drawer");
  const franja = $("strip-promo"), envio = $("strip-envio"), titulo = $("strip-promo-titulo"), hasta = $("strip-promo-hasta");
  if (!lista || !pestana || !cajon) return;
  const aMano = Boolean(lista.querySelector(".promo-row"));   // una escrita en index.html conserva la franja; la de /cm va debajo en el cajón
  const conFranja = !aMano && franja && envio && titulo && hasta;
  if (conFranja) franja.addEventListener("click", () => pestana.click());

  // Todo entra con textContent: el texto lo escribe una persona.
  function el(tag, clase, ...dentro) {
    const e = document.createElement(tag);
    if (clase) e.className = clase;
    e.append(...dentro);
    return e;
  }
  function hacerFila(p) {
    const [dia, mes] = diaMes(p.hasta), copia = el("div", "promo-copy", el("h3", "", p.titulo), el("p", "", el("strong", "", p.oferta)), el("p", "", p.condiciones));
    const href = destino(p.enlace);
    if (href) {
      const a = el("a", "promo-link", `${p.enlace.texto} →`);
      a.setAttribute("href", href);
      a.addEventListener("click", () => cajon.close());
      copia.append(a);
    }
    const fila = el("li", "promo-row", el("div", "promo-stamp", el("strong", "promo-metric", dia, el("span", "promo-unit", ` ${mes}`)), el("span", "", "Último día")), copia);
    fila.setAttribute("data-desde", p.desde);
    fila.setAttribute("data-hasta", p.hasta);
    return fila;
  }
  let fila = null;
  function pintar(p) {
    if (fila) fila.remove();
    fila = p ? hacerFila(p) : null;
    if (fila) lista.append(fila);
    pestana.hidden = !fila && !aMano;
    if (!conFranja) return;
    if (p) { titulo.textContent = p.titulo; hasta.textContent = `hasta el ${diaMes(p.hasta).join(" ")}`; }
    franja.hidden = !p;
    envio.hidden = Boolean(p);
  }
  async function pedir() {
    if (cajon.open) return;
    const corte = new AbortController();
    const reloj = setTimeout(() => corte.abort(), ESPERA);
    let p = null;
    try {
      const r = await fetch(`${API}/api/catalogo/promocion`, { signal: corte.signal });
      if (r.ok) p = vigente(await r.json());
    } catch { /* sin red, tarde o sin la ruta: no hay promoción que enseñar */ } finally { clearTimeout(reloj); }
    if ((p || fila) && !cajon.open) pintar(p);
  }
  pedir();
  // Una pestaña que se quedó abierta: al volver a ella se revisa otra vez, por si ya terminó o se quitó.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pedir(); });
})();
