// Run: node tools/check_site_catalogo.cjs
const assert = require("node:assert/strict");
const { precio, apiBase, codigoDePieza, viernesDeEnvio, fechaCorta, lineaApartado, entregas, enlaceLoQuiero, BANDAS, filtrosDeUrl, localesDeUrl, aMitad, cumpleLocales, paramsDeFiltros, busquedaConFiltros, pasoDeslizar,
  TOPE_CARRITO, CLAVE_CARRITO, codigosValidos, agregarCodigo, urlPortal, piezasDe } = require("../site/public/catalogo.js");

assert.equal(precio(15000), "$150");
assert.equal(precio(24950), "$249.50");
assert.equal(precio(5), "$0.05");
const { textoPiezas, surtido } = require("../site/public/catalogo.js");

// Anaquel de la portada: solo recortes, sin nombres repetidos, un departamento por vuelta y antes lo que trae marca y precio de lista.
{
  const p = (nombre, categoria, mas = {}) => ({ nombre, categoria, precio: 100, recorte: "https://x/r.webp", ...mas });
  const fila = surtido([p("Taza", "hogar"), p("Vela", "hogar", { marca: "Threshold", precio_lista: 300 }), p("Vela", "hogar"),
    p("Bolsa", "accesorios"), p("Sin recorte", "ropa", { recorte: null })]);
  assert.deepEqual(fila.map((x) => x.nombre), ["Vela", "Bolsa", "Taza"]);
  assert.deepEqual(surtido(undefined), []);
}
assert.deepEqual([0, 1, 34, 4694].map(textoPiezas), ["0 piezas", "1 pieza", "34 piezas", "4,694 piezas"]);
assert.equal(apiBase(""), "https://dolarones.eldolaron.com");
assert.equal(apiBase("?api=http://127.0.0.1:8787"), "http://127.0.0.1:8787");
for (const bad of ["javascript:alert(1)", "https://evil.example", "ftp://127.0.0.1", "no-es-url"]) {
  assert.equal(apiBase("?api=" + encodeURIComponent(bad)), "https://dolarones.eldolaron.com");
}

// ?pieza= (Issue #590): solo códigos válidos; lo demás se ignora.
assert.equal(codigoDePieza("?pieza=ED-000123"), "ED-000123");
assert.equal(codigoDePieza("?x=1&pieza=ed-7"), "ED-7");
for (const bad of ["", "?pieza=", "?pieza=ED-", "?pieza=ED-1%20OR%201", "?pieza=<script>", "?pieza=ED-12345678901", "?q=ED-1"]) assert.equal(codigoDePieza(bad), "");

// Ficha (Issue #645): viernes de envío (jueves 20:00 hora de tienda = corte), línea de apartado y enlace de «Lo quiero».
assert.equal(viernesDeEnvio("2026-10-31T18:00:00Z"), "2026-11-06");   // sábado
assert.equal(viernesDeEnvio("2026-11-06T01:59:00Z"), "2026-11-06");   // jueves 19:59 en la tienda
assert.equal(viernesDeEnvio("2026-11-06T02:00:00Z"), "2026-11-13");   // jueves 20:00: ya pasó el corte
assert.equal(viernesDeEnvio("2026-11-06T16:00:00Z"), "2026-11-13");   // viernes
assert.equal(fechaCorta("2026-11-06"), "6 de noviembre");
assert.equal(fechaCorta("2026-12-18"), "18 de diciembre");
const SABADO = Date.parse("2026-10-31T18:00:00Z");
assert.equal(lineaApartado({ precio: 15000 }), "Te quedan $50 por pagar. Te la guardamos 7 días.");
assert.deepEqual([5000, 10000].map((precio) => lineaApartado({ precio })), ["Se paga completa al apartar.", "Se paga completa al apartar."]);
// Entrega estimada: ya está ahí, 24 horas en otra tienda, viernes por envío.
assert.deepEqual(entregas({ tiendas: ["Avenida Salk"] }, SABADO), [["Recoger en Avenida Salk", "Ya está en la tienda"],
  ["Recoger en Soledad", "En 24 horas desde tu compra"], ["Recoger en Coronel Romero", "Desde el lunes 2 de noviembre"], ["Envío nacional", "Sale el viernes 6 de noviembre. $99, gratis desde $1,000"]]);
assert.equal(entregas({ tiendas: ["Soledad", "Coronel Romero", "Avenida Salk"] }, SABADO).length, 2);   // está en las tres: nada que trasladar
assert.deepEqual(entregas({}, SABADO).slice(0, 2).map(([d]) => d), ["Recoger donde está la pieza", "Recoger en otra tienda"]);
const sudadera = { nombre: "Sudadera Nike", talla: "M", codigo: "ED-001850", precio: 15000 };
assert.equal(enlaceLoQuiero(sudadera), "https://wa.me/524445437754?text=Quiero%20producto%20ED-001850");   // solo el código, nada más

// Deslizar entre piezas (#690, igual que el portal #688): izquierda = siguiente, derecha = anterior; corto o vertical no cuenta.
assert.equal(pasoDeslizar(-80, 10), 1);
assert.equal(pasoDeslizar(80, -10), -1);
assert.equal(pasoDeslizar(-40, 0), 0);
assert.equal(pasoDeslizar(-80, 70), 0);
assert.equal(pasoDeslizar(0, -200), 0);

// Filtros (Issue #672): la URL y la consulta a la API usan los mismos nombres; lo malformado se ignora y ?pieza=/?api= se conservan.
assert.deepEqual(BANDAS.map(([k, v]) => `${k}=${v}`), ["precio_max=5000", "precio_max=8000", "precio_max=10000", "precio_max=15000", "precio_min=20000"]);
assert.deepEqual(filtrosDeUrl(""), { categoria: "", calzado: false, para: "", talla: "", banda: -1, dias: false });
assert.deepEqual(filtrosDeUrl("?categoria=ropa&talla=%20Ni%C3%B1o%206%20a%C3%B1os%20/%20S&precio_max=8000&dias=7"), { categoria: "ropa", calzado: false, para: "", talla: "Niño 6 años / S", banda: 1, dias: true });
assert.deepEqual(filtrosDeUrl("?precio_min=20000"), { categoria: "", calzado: false, para: "", talla: "", banda: 4, dias: false });
assert.deepEqual(filtrosDeUrl("?categoria=armas&precio_max=123&dias=99&talla=" + "x".repeat(40)), { categoria: "", calzado: false, para: "", talla: "x".repeat(30), banda: -1, dias: false });
assert.equal(paramsDeFiltros({ categoria: "ropa", talla: "M", banda: 4, dias: true }).toString(), "categoria=ropa&talla=M&precio_min=20000&dias=7");
assert.equal(paramsDeFiltros({ categoria: "", talla: "", banda: -1, dias: false }).toString(), "");
assert.equal(busquedaConFiltros("?pieza=ED-9&api=http%3A%2F%2F127.0.0.1%3A8787&dias=7&precio_max=5000", { categoria: "ropa", talla: "", banda: 4, dias: false }),
  "?pieza=ED-9&api=http%3A%2F%2F127.0.0.1%3A8787&categoria=ropa&precio_min=20000");
assert.equal(busquedaConFiltros("?categoria=ropa&talla=M", { categoria: "", talla: "", banda: -1, dias: false }), "");

// Ropa y calzado (#1204): `calzado` y `para` solo valen en ropa y van en la URL.
const deRopa = filtrosDeUrl("?categoria=ropa&calzado=1&para=nino");
assert.deepEqual([deRopa.calzado, deRopa.para], [true, "nino"]);
assert.equal(paramsDeFiltros(deRopa).toString(), "categoria=ropa&calzado=1&para=nino");
assert.deepEqual([filtrosDeUrl("?categoria=hogar&calzado=1&para=nino"), filtrosDeUrl("?categoria=ropa&para=adulto")].map((f) => [f.calzado, f.para]), [[false, ""], [false, ""]]);
assert.equal(busquedaConFiltros("?categoria=ropa&calzado=1&para=nino", filtrosDeUrl("")), "");

// Catálogo en una página falsa (Issue #241): reintento, talla, tiempo agotado y botón Reintentar.
// Horario de las tiendas (#1200): el cierre depende del día (Salk cierra a las 3 el domingo). Hora SLP = UTC-6.
const { estadoSucursal, SUCURSALES } = require("../site/public/catalogo.js");
const enSlp = (dia, hora) => Date.UTC(2026, 11, dia, hora + 6);   // 20/12/2026 es domingo
assert.deepEqual(estadoSucursal("salk", enSlp(20, 14)), { abierta: true, texto: "Abierto ahora · cierra 3:00 p. m." });
assert.equal(estadoSucursal("salk", enSlp(20, 15)).texto, "Cerrado · abre mañana a las 10:00 a. m.");
assert.equal(estadoSucursal("salk", enSlp(21, 19)).texto, "Abierto ahora · cierra 8:00 p. m.");
assert.equal(estadoSucursal("romero", enSlp(19, 20)).texto, "Cerrado · abre el lunes a las 9:00 a. m.");
assert.equal(estadoSucursal("soledad", enSlp(21, 8)).texto, "Cerrado · abre hoy a las 11:00 a. m.");
// Navidad y Año Nuevo 2026 (Isaac, 22/12/2026): 24 y 31 con horario propio, 25 y 1 cerrado; otros años no se afirma nada (#1034).
const { avisoFiestas, lineaDolarones } = require("../site/public/catalogo.js");
const texto = (clave, iso) => estadoSucursal(clave, iso)?.texto;
for (const dia of ["2026-12-24", "2026-12-31"]) {
  assert.equal(texto("soledad", `${dia}T17:30:00Z`), "Cerrado · abre hoy a las 12:00 p. m.");
  assert.equal(texto("soledad", `${dia}T18:00:00Z`), "Abierto ahora · cierra 9:00 p. m.");
  assert.equal(texto("romero", `${dia}T18:00:00Z`), "Abierto ahora · cierra 7:00 p. m.");
  assert.equal(texto("salk", `${dia}T18:00:00Z`), "Abierto ahora · cierra 7:00 p. m.");
}
assert.equal(texto("soledad", "2026-12-24T03:00:00Z"), "Cerrado · abre mañana a las 12:00 p. m.");   // 23, 9 p. m.
assert.equal(texto("soledad", "2026-12-25T18:00:00Z"), "Cerrado · abre mañana a las 11:00 a. m.");
assert.equal(texto("romero", "2027-01-01T18:00:00Z"), "Cerrado · abre mañana a las 9:00 a. m.");
assert.equal(estadoSucursal("soledad", "2027-12-24T18:00:00Z"), null);
assert.equal(avisoFiestas("salk", "2026-12-26T18:00:00Z"), "24 y 31 de diciembre: 11:00 a. m. a 7:00 p. m. Cerrado el 25 de diciembre y el 1 de enero.");
assert.equal(avisoFiestas("salk", "2027-01-02T18:00:00Z"), "");
const especial = (archivo) => require("node:fs").readFileSync(`${__dirname}/../site/public/${archivo}`, "utf8").match(/HORARIO_ESPECIAL = (.*)/)[1];
assert.equal(especial("catalogo.js"), especial("enlaces.js"));
// Sin salida los viernes 25 de diciembre y 1 de enero; lo que llegaría con la tienda cerrada se recoge el siguiente día que abre.
assert.equal(viernesDeEnvio("2026-12-22T18:00:00Z"), "2027-01-08");
assert.equal(viernesDeEnvio("2027-01-02T18:00:00Z"), "2027-01-08");
assert.deepEqual(entregas({ tiendas: ["Soledad"] }, "2026-12-24T18:00:00Z")[1], ["Recoger en Coronel Romero o Avenida Salk", "Desde el sábado 26 de diciembre"]);
// Dolarones: 10 por cada $100 completos, igual que dolaronesGanados de la app.
assert.equal(lineaDolarones(25000, "esta pieza"), "Con esta pieza ganas 20 Dolarones como socio");
assert.equal(lineaDolarones(9900, "esta pieza"), "Suma $100 en tu compra y ganas 10 Dolarones como socio");

// Promos de la portada (#1200): vigentes del día `desde` al día `hasta` inclusive, en hora de tienda; sin `hasta` no salen.
const { promoVigente } = require("../site/public/catalogo.js");
const NOCHE_21 = enSlp(21, 23);   // en UTC ya es 22
assert.equal(promoVigente(null, "2026-12-21", NOCHE_21), true);
assert.equal(promoVigente(null, "2026-12-20", NOCHE_21), false);
assert.equal(promoVigente("2026-12-21", "2026-12-31", NOCHE_21), true);
assert.equal(promoVigente("2026-12-22", "2026-12-31", NOCHE_21), false);
for (const mala of [null, "", "31/12/2026"]) assert.equal(promoVigente(null, mala, NOCHE_21), false);

// Vitrina (#1306): qué piezas salen en cada cartel del carrusel.
const { elegirDuo, repartir, promoDeFila, partirOferta, pintarPromos } = require("../site/public/vitrina.js");
{
  const p = (codigo, precio, mas = {}) => ({ codigo, nombre: `Pieza ${codigo}`, categoria: "hogar", precio, tiendas: ["Soledad"], recorte: `https://x/${codigo}.webp`, ...mas });
  const J = { categoria: "juguetes" }, codigos = (r) => r && r.piezas.map((x) => x.codigo).join("+");
  // El dúo está junto en una misma tienda y nunca pasa de $100; gana la suma exacta, luego dos juguetes, luego la suma más alta.
  assert.equal(codigos(elegirDuo([p("ED-1", 40_00), p("ED-2", 60_00), p("ED-3", 40_00, J), p("ED-4", 60_00, J)])), "ED-3+ED-4");
  assert.equal(codigos(elegirDuo([p("ED-1", 40_00, J), p("ED-2", 50_00, J), p("ED-3", 30_00), p("ED-4", 70_00)])), "ED-3+ED-4");
  assert.equal(codigos(elegirDuo([p("ED-1", 40_00), p("ED-2", 50_00), p("ED-3", 30_00)])), "ED-1+ED-2");
  assert.deepEqual([elegirDuo([p("ED-1", 40_00, J), p("ED-2", 60_00, J)])].map((d) => [d.suma, d.tienda, d.juguetes]), [[100_00, "Soledad", true]]);
  // Sin par que valga la pena no hay cartel: otra tienda, más de $100, muy barato, la misma pieza dos veces o sin recorte.
  for (const mala of [[p("ED-1", 40_00), p("ED-2", 60_00, { tiendas: ["Avenida Salk"] })], [p("ED-1", 60_00), p("ED-2", 60_00)], [p("ED-1", 10_00), p("ED-2", 20_00)],
    [p("ED-1", 50_00), p("ED-1", 50_00)], [p("ED-1", 50_00), p("ED-2", 50_00, { nombre: "Pieza ED-1" })], [p("ED-1", 40_00), p("ED-2", 60_00, { recorte: null })], [p("ED-1", 100_00)], [], undefined]) assert.equal(elegirDuo(mala), null);

  // «A mitad de precio o menos»: solo con precio de lista de al menos el doble.
  assert.deepEqual([[50, 100], [50, 99], [50, null], [0, 100]].map(([precio, precio_lista]) => aMitad({ precio, precio_lista })), [true, false, false, false]);
  const baratas = [p("ED-1", 40_00, J), p("ED-2", 60_00, J), p("ED-3", 80_00), p("ED-4", 90_00), p("ED-5", 100_00, { precio_lista: 300_00 }), p("ED-6", 20_00, { precio_lista: 50_00 }), p("ED-7", 70_00)];
  const nuevas = [p("ED-7", 70_00), p("ED-8", 500_00, { precio_lista: 1000_00 }), p("ED-9", 250_00), p("ED-10", 300_00), p("ED-11", 300_00, { precio_lista: 900_00 })];
  const r = repartir({ baratas, nuevas, aMitad });
  const todos = [r.cien, r.duo.piezas, r.semana, r.mitad].flat().map((x) => x.codigo);
  assert.equal(new Set(todos).size, todos.length);                                // ninguna pieza en dos carteles
  assert.deepEqual([...r.usadas].sort(), [...todos].sort());
  assert.ok(r.cien.every((x) => x.precio <= 100_00) && r.mitad.every(aMitad));
  assert.deepEqual(Object.values(repartir({ baratas: [], nuevas: [p("ED-9", 250_00)], aMitad })).slice(0, 4), [null, null, null, null]);   // con menos de dos piezas, ese cartel no sale
}

// Promos (#1200, #1306): la franja, el cartel, el botón de «Explorar» y la hoja salen de la misma promo vigente; sin una, no queda rastro de ninguna.
{
  const HOY = Date.UTC(2026, 11, 21, 18);
  const nodo = (textContent = "") => ({ hidden: null, textContent, hijos: [], attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] ?? null; }, append(...x) { this.hijos.push(...x); }, replaceChildren(...x) { this.hijos = x; } });
  // Las dos formas de una fila: escrita a mano en index.html y la que arma promo.js (#777). Datos inventados para la prueba.
  const fila = (desde, hasta, partes, parrafos) => ({ getAttribute: (k) => ({ "data-desde": desde, "data-hasta": hasta })[k], querySelector: (k) => (partes[k] ? Object.assign(nodo(partes[k]), { attrs: { href: "?categoria=ropa#catalogo" } }) : null), querySelectorAll: () => parrafos.map(nodo) });
  const aMano = (desde, hasta) => fila(desde, hasta, { h3: " Prueba ", ".promo-metric": "9%", ".promo-stamp > span": "de prueba" }, ["Condición."]);
  const deCm = (desde, hasta, oferta = "9% de prueba") => fila(desde, hasta, { h3: "Prueba", ".promo-metric": "31 dic", ".promo-stamp > span": "Último día", ".promo-copy strong": oferta, "a.promo-link": "Ver ropa y calzado →" }, [oferta, "Condición."]);
  const pintar = (...filas) => {
    const nodos = {}, por = (id) => (nodos[id] ||= nodo());
    pintarPromos(filas.map(promoDeFila).filter((x) => promoVigente(x.desde, x.hasta, HOY)), { getElementById: por, querySelector: () => por("cartel"), createElement: () => nodo() });
    return { nodos, ocultos: ["strip-promo", "cartel", "promos-tab"].map((id) => nodos[id].hidden), tarjetas: nodos["promo-tarjetas"].hijos };
  };
  for (const hacer of [aMano, deCm]) {
    for (const caso of [[], [hacer("2026-12-01", "2026-12-20")], [hacer("2026-12-22", "2026-12-31")], [hacer("2026-12-01", null)]]) {   // ninguna, vencida, futura y sin fecha de fin
      const { ocultos, tarjetas, nodos } = pintar(...caso);
      assert.deepEqual([ocultos, tarjetas.length, nodos["strip-envio"].hidden], [[true, true, true], 0, false]);
      assert.ok(!nodos["cartel-promo-titulo"]);
    }
    const { ocultos, tarjetas, nodos } = pintar(hacer("2026-12-01", "2026-12-20"), hacer("2026-12-01", "2026-12-31"));
    assert.deepEqual([ocultos, tarjetas.length], [[false, false, false], 1]);
    assert.deepEqual(["strip-promo-titulo", "strip-promo-hasta", "cartel-promo-titulo", "cartel-promo-cifra", "cartel-promo-dato"].map((id) => nodos[id].textContent), ["Prueba", "hasta el 31 de dic", "Prueba", "9%", "de prueba"]);
    assert.deepEqual(tarjetas[0].hijos.map((n) => n.textContent), ["Prueba", "9%", "de prueba", "Condición.", "Hasta el 31 de dic.", ...(hacer === deCm ? ["Ver ropa y calzado"] : [])]);
  }
  // La cifra va en grande solo si la oferta empieza con ella; nunca se cambia el orden de lo que se escribió.
  assert.deepEqual(["20% en ropa", "2x1 en juguetes", "$50 cualquier taza", "3 piezas por $100", "Hasta 20% en ropa", "Llévate una taza"].map(partirOferta),
    [["20%", "en ropa"], ["2x1", "en juguetes"], ["$50", "cualquier taza"], ["", "3 piezas por $100"], ["", "Hasta 20% en ropa"], ["", "Llévate una taza"]]);
  // Lo que promo.js (#777) busca en la página sigue ahí, y ninguna fila publicada va sin fecha de fin.
  const html = require("node:fs").readFileSync(`${__dirname}/../site/public/index.html`, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  for (const algo of ['class="promo-ledger"', 'id="promos-tab"', '<dialog class="sheet-dialog" id="promos-drawer"', 'id="strip-promo"', 'id="strip-envio"', 'id="strip-promo-titulo"', 'id="strip-promo-hasta"']) assert.ok(html.includes(algo), algo);
  for (const f of html.match(/<li class="promo-row"[^>]*>/g) || []) assert.match(f, /data-hasta="\d{4}-\d{2}-\d{2}"/);
}

// Filtros que la API no tiene (#1306): van en la URL de la página y nunca en la consulta.
assert.deepEqual(localesDeUrl("?tienda=salk&mitad=1&ultima=1"), { tienda: "salk", mitad: true, ultima: true });
assert.deepEqual(localesDeUrl("?tienda=otra&mitad=si"), { tienda: "", mitad: false, ultima: false });
assert.equal(paramsDeFiltros({ ...filtrosDeUrl(""), tienda: "salk", mitad: true, ultima: true }).toString(), "");
assert.equal(busquedaConFiltros("?tienda=soledad&mitad=1&ultima=1&api=x", { ...filtrosDeUrl(""), tienda: "salk" }), "?api=x&tienda=salk");
{
  const pieza = { precio: 5000, precio_lista: 10000, ultima: true, tiendas: ["Avenida Salk", "Soledad"] };
  assert.deepEqual([{}, { tienda: "salk" }, { tienda: "romero" }, { mitad: true, ultima: true, tienda: "soledad" }].map((x) => cumpleLocales(pieza, x)), [true, true, false, true]);
  assert.deepEqual([{ mitad: true }, { ultima: true }, { tienda: "salk" }].map((x) => cumpleLocales({ precio: 5000 }, x)), [false, false, false]);
}

const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
let fuente = readFileSync(join(__dirname, "../site/public/catalogo.js"), "utf8");
class Nodo {
  constructor() { this.children = []; this.listeners = {}; this.attrs = {}; this.hidden = false; this.textContent = ""; this.value = ""; this.open = false; this.focused = false; this.style = {}; this.inert = false; this.classes = new Set(); this.classList = { add: (v) => this.classes.add(v), remove: (v) => this.classes.delete(v) }; }
  append(...xs) { this.children.push(...xs); }
  prepend(...xs) { this.children.unshift(...xs); }
  replaceChildren(...xs) { this.children = xs; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k]; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 375 }; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(k, fn) { this.listeners[k] = fn; }
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; if (this.listeners.close) this.listeners.close(); }
}
function pagina(fetcher, extra = {}) {
  const selectores = [
    ".controles", ".catalog-grid", ".catalog-status", ".catalog-more", ".catalog-fallback", ".catalog-retry",
    ".catalog-search", ".search-input", ".catalog-clear", ".piece-dialog", ".piece-dialog-close",
    ".piece-dialog-img", ".piece-dialog-title", ".piece-dialog-meta", ".piece-dialog-price",
    ".piece-dialog-photo", ".piece-dialog-stamp", ".ficha-zoom", ".ficha-otra-foto", ".ficha-pista", ".ficha-apartado", ".ficha-compra", ".ficha-comprar", ".ficha-carrito", ".ficha-dudas",
    ".cart-button", ".cart-n", ".cart-dialog", ".cart-title", ".cart-notice", ".cart-empty", ".cart-list", ".cart-summary", ".cart-total", ".cart-apartar", ".cart-close",
    ".ficha-compartir", ".ficha-aviso", ".piece-dialog-head", ".piece-dialog-scroll", ".piece-dialog-bar",
    ".catalog-filters", ".filter-size", ".filter-size-select", ".chips-para", ".size-chips", ".chips-talla", "#catalogo-title",
  ];
  const partes = Object.fromEntries(selectores.map((k) => [k, new Nodo()]));
  partes[".catalog-clear"].hidden = true;
  partes[".cart-dialog"].querySelectorAll = () => [partes[".cart-close"]];
  const root = new Nodo();
  root.querySelector = (k) => partes[k];
  const relojes = [];
  vm.runInNewContext(fuente, {
    document: { querySelector: () => null, getElementById: (id) => (id === "catalogo" ? root : id === "buscados" && extra.buscados ? extra.buscados : (extra.cabecera && extra.cabecera[id]) || null), createElement: () => new Nodo(), ...extra.document },
    location: { search: extra.search || "" }, Image: extra.Image || class extends Nodo {}, matchMedia: extra.matchMedia, fetch: fetcher, ...extra.contexto, AbortController, URL, URLSearchParams, Intl, Number, String, encodeURIComponent,
    setTimeout: (fn) => relojes.push(fn), clearTimeout: () => {},
  });
  // Los menús de la barra: Departamento, Precio y Tienda. `elegir` hace lo mismo que la persona: cambia el valor y avisa.
  const menu = (clave) => partes[".controles"].children[["categoria", "precio", "tienda"].indexOf(clave)].children[1];
  const elegir = async (clave, valor) => { menu(clave).value = valor; menu(clave).listeners.change(); await tick(); };
  const textos = () => partes[".catalog-grid"].children.map((li) => li.children[1].children.map((n) => n.textContent));
  return { partes, root, relojes, textos, menu, elegir };
}
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  // Página 2 falla una vez: el reintento pide la MISMA (mismo cursor) y no se salta piezas.
  const pedidas = [];
  const busquedas = [];
  let falla = true;
  const p = pagina(async (url) => {
    const params = new URL(url).searchParams;
    const despues = params.get("despues");
    const q = params.get("q");
    pedidas.push(despues);
    busquedas.push(q);
    if (q === "nada") return { ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null }) };
    if (despues === "c1" && falla) { falla = false; throw new Error("red"); }
    const n = despues === "c1" ? 2 : 1;
    return {
      ok: true,
      json: async () => ({
        piezas: [{ nombre: "Pieza " + n, codigo: "ED-" + n, marca: "Levis", precio: 10000, talla: n === 1 ? "M" : null, foto: "https://dolarones.eldolaron.com/api/catalogo/foto/ED-" + n, recorte: "https://dolarones.eldolaron.com/api/catalogo/recorte/ED-" + n }],
        total: 2, hay_mas: n === 1, siguiente: n === 1 ? "c1" : null,
      }),
    };
  });
  await tick();
  p.partes[".catalog-more"].listeners.click(); await tick();
  assert.match(p.partes[".catalog-status"].textContent, /Intenta de nuevo/);
  p.partes[".catalog-more"].listeners.click(); await tick();
  assert.deepEqual(pedidas, [null, "c1", "c1"]);
  assert.deepEqual(p.textos().map((t) => t[0]), ["Pieza 1", "Pieza 2"]);
  assert.deepEqual(p.textos()[0].slice(0, 3), ["Pieza 1", "Levis", "Talla M"]);   // marca y talla visibles
  assert.ok(!p.textos()[1].some((t) => /Talla/.test(t)));                         // sin talla, sin etiqueta vacía

  // Visor de foto completa: abre el diálogo, enfoca Cerrar y al cerrar devuelve el foco a la foto.
  const tarjeta1 = p.partes[".catalog-grid"].children[0];
  const fotoBtn = tarjeta1.children[1].children.at(-1);   // el foco vuelve al botón «Lo quiero»
  assert.ok(tarjeta1.children[0].classes.has("con-recorte"));
  assert.match(tarjeta1.children[0].children[0].src, /recorte/);
  tarjeta1.listeners.click();
  assert.equal(p.partes[".piece-dialog"].open, true);
  assert.equal(p.partes[".piece-dialog-title"].textContent, "Pieza 1");
  assert.equal(p.partes[".piece-dialog-meta"].textContent, "Levis · Talla M · ED-1");
  assert.equal(p.partes[".piece-dialog-close"].focused, true);
  assert.deepEqual([p.partes[".piece-dialog-img"].src.includes("/recorte/"), p.partes[".ficha-otra-foto"].hidden, p.partes[".ficha-otra-foto"].textContent], [true, false, "Ver foto completa"]);
  p.partes[".piece-dialog-close"].listeners.click();
  assert.equal(p.partes[".piece-dialog"].open, false);
  assert.equal(fotoBtn.focused, true);

  // #513: con imagen oficial, la ficha abre con ella y el botón enseña la foto de la tienda, de ida y vuelta.
  const oficial = "https://dolarones.eldolaron.com/api/catalogo/foto/ED-1?v=oficial", deTienda = "https://dolarones.eldolaron.com/api/catalogo/foto/ED-1?propia=1";
  const dos = pagina(async () => ({ ok: true, json: async () => ({ piezas: [{ nombre: "Pieza 1", codigo: "ED-1", precio: 10000, foto: oficial, foto_tienda: deTienda, recorte: null }], total: 1, hay_mas: false, siguiente: null }) }));
  await tick();
  dos.partes[".catalog-grid"].children[0].listeners.click();
  const otra = dos.partes[".ficha-otra-foto"], grande = dos.partes[".piece-dialog-img"];
  assert.deepEqual([grande.src, otra.hidden, otra.textContent], [oficial, false, "Ver foto de la tienda"]);
  otra.listeners.click();
  assert.deepEqual([grande.src, otra.textContent], [deTienda, "Ver foto oficial"]);
  otra.listeners.click();
  assert.deepEqual([grande.src, otra.textContent], [oficial, "Ver foto de la tienda"]);
  assert.ok(!dos.partes[".piece-dialog-photo"].classes.has("con-recorte"));

  // Morph del visor (View Transitions): la miniatura suelta su nombre, el visor abre y Esc cierra devolviendo el foco.
  const sinMovimiento = { matches: false };
  const morph = pagina(async () => ({
    ok: true,
    json: async () => ({ piezas: [{ nombre: "Pieza 1", codigo: "ED-1", precio: 10000, foto: "https://dolarones.eldolaron.com/api/catalogo/foto/ED-1" }], total: 1, hay_mas: false, siguiente: null }),
  }), {
    matchMedia: () => sinMovimiento,
    document: { startViewTransition: (fn) => { const p = Promise.resolve().then(fn); return { finished: p, ready: p, updateCallbackDone: p }; } },
    Image: class extends Nodo { decode() { return Promise.resolve(); } },
  });
  await tick();
  const morphLi = morph.partes[".catalog-grid"].children[0];
  const morphBtn = morphLi.children[1].children.at(-1);
  const morphImg = morphLi.children[0].children[0];
  morphLi.listeners.click();
  assert.equal(morphImg.style.viewTransitionName, "pieza-foto");   // única en la captura «antes»
  await tick();
  assert.equal(morph.partes[".piece-dialog"].open, true);
  assert.equal(morphImg.style.viewTransitionName, "");
  morph.partes[".piece-dialog"].listeners.cancel({ preventDefault() {} });
  await tick();
  assert.equal(morph.partes[".piece-dialog"].open, false);
  assert.equal(morphImg.style.viewTransitionName, "");
  assert.equal(morphBtn.focused, true);

  // Enlace a una pieza (Issue #590): busca el código y abre el visor solo con coincidencia exacta.
  const consultas = [];
  const enlace = pagina(async (url) => {
    const q = new URL(url).searchParams.get("q");
    consultas.push(q);
    const piezas = q === "ED-9" ? [{ nombre: "Otra", codigo: "ED-90", precio: 1000, foto: "https://x/y.jpg" }, { nombre: "Chamarra", codigo: "ED-9", precio: 30000, foto: "https://x/z.jpg" }] : [];
    return { ok: true, json: async () => ({ piezas, total: piezas.length, hay_mas: false, siguiente: null }) };
  }, { search: "?pieza=ED-9" });
  await tick();
  assert.deepEqual(consultas, ["ED-9"]);
  assert.equal(enlace.partes[".search-input"].value, "ED-9");
  assert.equal(enlace.partes[".piece-dialog"].open, true);
  assert.equal(enlace.partes[".piece-dialog-title"].textContent, "Chamarra");
  const vendida = pagina(async (url) => { consultas.push(new URL(url).searchParams.get("q")); return { ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null }) }; }, { search: "?pieza=ED-5" });
  await tick();
  assert.equal(vendida.partes[".piece-dialog"].open, false);
  assert.match(vendida.partes[".catalog-status"].textContent, /No encontramos piezas para «ED-5»/);
  const mala = pagina(async (url) => { consultas.push(new URL(url).searchParams.get("q")); return { ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null }) }; }, { search: "?pieza=hola" });
  await tick();
  assert.equal(consultas.at(-1), null);   // malformado: carga normal, sin búsqueda

  // Ficha (Issue #645, #681): datos, última pieza, línea de apartado, «Comprar ya», «¿Dudas?», zoom y Compartir.
  const copiados = [];
  const eventos = [];
  const almacen = new Map();
  const ficha = pagina(async () => ({
    ok: true,
    json: async () => ({ piezas: [
      { nombre: "Chamarra", marca: "Levis", talla: "L", codigo: "ED-5", precio: 30000, precio_lista: 90000, ultima: true, foto: "https://x/f.jpg", recorte: "https://x/r.png" },
      { nombre: "Taza", categoria: "hogar", codigo: "ED-6", precio: 4000, foto: "https://x/t.jpg" },
    ], total: 2, hay_mas: false, siguiente: null }),
  }), { contexto: { localStorage: { getItem: (k) => (almacen.has(k) ? almacen.get(k) : null), setItem: (k, v) => almacen.set(k, v) },
    navigator: { clipboard: { writeText: async (t) => copiados.push(t) }, sendBeacon: (url, cuerpo) => { eventos.push(JSON.parse(cuerpo).evento); return true; } } } });
  await tick();
  const f = ficha.partes;
  const abre = (i) => f[".catalog-grid"].children[i].listeners.click();
  abre(0);
  assert.equal(f[".piece-dialog-meta"].textContent, "Levis · Talla L · ED-5");
  assert.equal(f[".piece-dialog-price"].children[0].textContent, "$300");   // la etiqueta amarilla; siguen la lista tachada y el ahorro
  assert.equal(f[".piece-dialog-price"].children.at(-1).textContent, "Ahorras $600");
  assert.equal(f[".piece-dialog-stamp"].hidden, false);
  assert.equal(f[".ficha-apartado"].textContent, "Para apartar pagas $100");
  assert.equal(f[".ficha-compra"].textContent, "Te quedan $200 por pagar. Te la guardamos 7 días.");
  assert.equal(f[".ficha-pista"].hidden, false);   // primera vez, sin sessionStorage: se muestra
  // Con recorte, la ficha abre como la tarjeta y la foto completa está a un toque (#1306); si el recorte no llega, sale la completa.
  assert.deepEqual([f[".piece-dialog-img"].src, f[".ficha-otra-foto"].textContent], ["https://x/r.png", "Ver foto completa"]);
  assert.ok(f[".piece-dialog-photo"].classes.has("con-recorte"));
  f[".ficha-otra-foto"].listeners.click();
  assert.deepEqual([f[".piece-dialog-img"].src, f[".ficha-otra-foto"].textContent], ["https://x/f.jpg", "Ver recorte"]);
  assert.ok(!f[".piece-dialog-photo"].classes.has("con-recorte"));
  f[".ficha-otra-foto"].listeners.click();
  f[".piece-dialog-img"].listeners.error();
  assert.deepEqual([f[".piece-dialog-img"].src, f[".ficha-otra-foto"].hidden], ["https://x/f.jpg", true]);
  abre(1);
  assert.equal(f[".piece-dialog-meta"].textContent, "Hogar y cocina · ED-6");   // sin marca, la categoría
  assert.equal(f[".piece-dialog-stamp"].hidden, true);                          // sin `ultima`, nada
  assert.deepEqual([f[".piece-dialog-img"].src, f[".ficha-otra-foto"].hidden], ["https://x/t.jpg", true]);   // una sola foto: sin botón
  assert.equal(f[".ficha-apartado"].textContent, "Para apartar pagas $40");
  assert.match(f[".ficha-compra"].textContent, /^Se paga completa al apartar\./);
  // «¿Dudas?» es un enlace directo a WhatsApp con solo el código; «Comprar ya» lleva al portal con la pieza en la URL (#681). «Lo quiero» ya no es botón.
  abre(0);
  assert.equal(f[".ficha-dudas"].href, "https://wa.me/524445437754?text=Quiero%20producto%20ED-5");
  assert.equal(f[".ficha-comprar"].href, "https://dolarones.eldolaron.com/?carrito=ED-5");
  assert.equal(f[".ficha-carrito"].textContent, "Agregar al carrito");
  abre(1);
  assert.equal(f[".ficha-dudas"].href, "https://wa.me/524445437754?text=Quiero%20producto%20ED-6");   // se actualiza con la pieza abierta
  assert.equal(f[".ficha-comprar"].href, "https://dolarones.eldolaron.com/?carrito=ED-6");
  assert.equal(f[".piece-dialog"].open, true);
  // Medición (#651, #681): abrir manda ficha_abierta; «¿Dudas?» solo lo_quiero; «Comprar ya» solo comprar_ya; nada de apartar_*, preguntar ni whatsapp_abierto.
  eventos.length = 0;
  abre(0);
  f[".ficha-dudas"].listeners.click();
  f[".ficha-comprar"].listeners.click();
  assert.deepEqual(eventos, ["ficha_abierta", "lo_quiero", "comprar_ya"]);
  // «Agregar al carrito»: guarda el código, cuenta, avisa (aria-live), pasa a «Ver carrito» y no lo agrega dos veces.
  eventos.length = 0;
  assert.equal(f[".cart-n"].textContent, "Carrito (0)");
  f[".ficha-carrito"].listeners.click();
  assert.equal(almacen.get("carrito-dolaron"), '["ED-5"]');
  assert.equal(f[".cart-n"].textContent, "Carrito (1)");
  assert.equal(f[".ficha-aviso"].textContent, "Agregado al carrito. Llevas 1 pieza.");
  assert.equal(f[".ficha-carrito"].textContent, "En tu carrito (1) · Ver carrito");
  assert.deepEqual(eventos, ["carrito_agregar"]);
  f[".ficha-carrito"].listeners.click();   // ya está: abre el carrito, no agrega otra vez
  assert.equal(almacen.get("carrito-dolaron"), '["ED-5"]');
  assert.deepEqual(eventos, ["carrito_agregar"]);
  assert.equal(f[".cart-dialog"].open, true);
  f[".cart-dialog"].close();
  abre(1);
  assert.equal(f[".ficha-carrito"].textContent, "Agregar al carrito");   // otra pieza: el botón vuelve a agregar
  f[".piece-dialog"].listeners.cancel({ preventDefault() {} });   // Esc cierra la ficha
  assert.equal(f[".piece-dialog"].open, false);
  abre(0);
  // Zoom: doble toque acerca a 2.5×, otro doble toque vuelve a 1×, cerrar reinicia.
  const foto = f[".piece-dialog-photo"];
  const toque = (id, t, x, y) => { const e = { pointerId: id, clientX: x, clientY: y, timeStamp: t, target: { closest: () => null } }; foto.listeners.pointerdown(e); foto.listeners.pointerup({ ...e, type: "pointerup" }); };
  toque(1, 1000, 150, 190); toque(1, 1100, 152, 190);
  assert.match(f[".piece-dialog-img"].style.transform, /scale\(2\.5\)/);
  assert.ok(foto.classes.has("acercada"));
  assert.equal(f[".ficha-zoom"].textContent, "Alejar");
  toque(1, 2000, 150, 190); toque(1, 2100, 150, 190);
  assert.equal(f[".piece-dialog-img"].style.transform, "");
  toque(1, 3000, 150, 190); toque(1, 3600, 150, 190);   // dos toques lentos no son doble toque
  assert.equal(f[".piece-dialog-img"].style.transform, "");
  // Pellizco: dos dedos que se separan al doble escalan y el tope es 4×.
  const d = (id, x, y) => ({ pointerId: id, clientX: x, clientY: y, timeStamp: 5000, target: { closest: () => null } });
  foto.listeners.pointerdown(d(1, 100, 190)); foto.listeners.pointerdown(d(2, 200, 190));
  foto.listeners.pointermove(d(2, 300, 190));   // distancia 100 → 200
  assert.match(f[".piece-dialog-img"].style.transform, /scale\(2\)/);
  foto.listeners.pointermove(d(2, 900, 190));   // pasa de 4×
  assert.match(f[".piece-dialog-img"].style.transform, /scale\(4\)/);
  f[".piece-dialog-close"].listeners.click();
  assert.equal(f[".piece-dialog-img"].style.transform, "");
  // Compartir sin navigator.share copia el enlace de la pieza y avisa.
  abre(0);
  await f[".ficha-compartir"].listeners.click();
  assert.deepEqual(copiados, ["https://eldolaron.com/?pieza=ED-5"]);
  assert.equal(f[".ficha-aviso"].textContent, "Enlace copiado");

  // Hoja del carrito (#681): revisa cada pieza contra el catálogo, marca «Se vendió», «Apartar todo» lleva al portal solo las disponibles.
  const guardados = new Map([["carrito-dolaron", '["ED-5","ED-9","ED-6"]']]);
  const eventosBolsa = [];
  const catalogoBolsa = [{ nombre: "Chamarra", codigo: "ED-5", precio: 30000, foto: "https://x/f.jpg" }, { nombre: "Taza", codigo: "ED-6", precio: 4000, foto: "https://x/t.jpg" }];
  const contextoBolsa = (almacenBolsa) => ({ localStorage: { getItem: (k) => (almacenBolsa.has(k) ? almacenBolsa.get(k) : null), setItem: (k, v) => almacenBolsa.set(k, v) },
    navigator: { sendBeacon: (url, cuerpo) => { eventosBolsa.push(JSON.parse(cuerpo).evento); return true; } } });
  const bolsa = pagina(async (url) => {
    const c = new URL(url).searchParams.get("codigo");
    const piezas = catalogoBolsa.filter((p) => !c || p.codigo === c);
    return { ok: true, json: async () => ({ piezas, total: piezas.length, hay_mas: false, siguiente: null }) };
  }, { contexto: contextoBolsa(guardados) });
  await tick();
  const b = bolsa.partes;
  assert.equal(b[".cart-n"].textContent, "Carrito (3)");   // lo guardado antes se recupera
  b[".cart-button"].listeners.click();
  assert.equal(b[".cart-dialog"].open, true);
  assert.equal(b[".cart-title"].focused, true);
  await tick();
  assert.deepEqual(b[".cart-list"].children.map((li) => li.children[1].children.map((n) => n.textContent)), [["Chamarra", "$300"], ["ED-9", "Se vendió"], ["Taza", "$40"]]);
  assert.equal(b[".cart-total"].textContent, "$340");   // la vendida no suma
  assert.equal(b[".cart-notice"].textContent, "Una pieza ya se vendió: no cuenta en el total.");
  assert.equal(b[".cart-apartar"].hidden, false);
  assert.equal(b[".cart-apartar"].href, "https://dolarones.eldolaron.com/?carrito=ED-5,ED-6");   // la vendida no viaja al portal
  assert.match(b[".cart-list"].children[1].className, /vendida/);
  assert.equal(b[".cart-list"].children[0].children[2].attrs["aria-label"], "Quitar Chamarra del carrito");
  eventosBolsa.length = 0;
  b[".cart-apartar"].listeners.click();
  assert.deepEqual(eventosBolsa, ["carrito_apartar", "carrito_apartar"]);   // una por pieza que viaja
  b[".cart-list"].children[0].children[2].listeners.click();   // Quitar la chamarra
  assert.equal(guardados.get("carrito-dolaron"), '["ED-9","ED-6"]');
  assert.equal(b[".cart-total"].textContent, "$40");
  assert.equal(b[".cart-notice"].textContent, "Quitaste Chamarra.");
  assert.equal(b[".cart-apartar"].href, "https://dolarones.eldolaron.com/?carrito=ED-6");
  b[".cart-dialog"].close();   // la vendida ya se avisó: sale del carrito al cerrar
  assert.equal(guardados.get("carrito-dolaron"), '["ED-6"]');
  assert.equal(b[".cart-n"].textContent, "Carrito (1)");
  // Sin red no deja apartar algo que no pudo revisar, y no borra piezas por un fallo.
  const sinRed = new Map([["carrito-dolaron", '["ED-5"]']]);
  let hayRed = true;
  const caida = pagina(async (url) => {
    if (new URL(url).searchParams.get("codigo") && !hayRed) throw new Error("red");
    return { ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null }) };
  }, { contexto: contextoBolsa(sinRed) });
  await tick();
  hayRed = false;
  caida.partes[".cart-button"].listeners.click();
  await tick();
  assert.equal(caida.partes[".cart-apartar"].hidden, true);
  assert.match(caida.partes[".cart-notice"].textContent, /No pudimos revisar todas las piezas/);
  assert.equal(caida.partes[".cart-list"].children[0].children[1].children[1].textContent, "No pudimos revisarla");
  caida.partes[".cart-dialog"].close();
  assert.equal(sinRed.get("carrito-dolaron"), '["ED-5"]');
  // Vacío: lo dice y no ofrece apartar.
  const vacia = pagina(async () => ({ ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null }) }), { contexto: contextoBolsa(new Map()) });
  await tick();
  vacia.partes[".cart-button"].listeners.click();
  assert.equal(vacia.partes[".cart-empty"].hidden, false);
  assert.equal(vacia.partes[".cart-summary"].hidden, true);

  // Tarjetas (Issue #648): «Lo quiero» abre la ficha, sin chip «Ver foto» ni WhatsApp directo, y el sello solo con `ultima: true`.
  const solo = (nodo, clase) => nodo.children.filter((n) => String(n.className).split(" ").includes(clase));
  const [conSello, sinSello] = f[".catalog-grid"].children;
  for (const li of [conSello, sinSello]) {
    const [foto, cuerpo] = li.children;
    const quiero = cuerpo.children.at(-1);
    assert.equal(quiero.textContent, "Lo quiero");
    assert.equal(quiero.type, "button");
    assert.match(quiero.className, /(^| )piece-quiero( |$)/);
    assert.equal(quiero.href, undefined);                       // no es un enlace a WhatsApp
    assert.equal(cuerpo.children.at(-2).textContent, "Disponible");
    assert.equal(cuerpo.children.at(-2).className, "piece-disp");
    assert.ok(![...foto.children, ...cuerpo.children].some((n) => /Ver foto/.test(n.textContent)));
    assert.equal(typeof li.listeners.click, "function");         // toda la tarjeta abre la ficha
  }
  assert.equal(solo(conSello.children[0], "wanted-stamp").length, 1);
  assert.equal(solo(conSello.children[0], "wanted-stamp")[0].textContent, "¡Última pieza!");
  assert.equal(solo(sinSello.children[0], "wanted-stamp").length, 0);
  assert.equal(conSello.children[1].children.at(-1).attrs["aria-label"], "Lo quiero: Chamarra, última pieza");
  assert.equal(sinSello.children[1].children.at(-1).attrs["aria-label"], "Lo quiero: Taza");
  // Clic en el botón abre la ficha de esa pieza; el foco vuelve al botón al cerrar.
  f[".piece-dialog-close"].listeners.click();
  const botonTaza = sinSello.children[1].children.at(-1);
  sinSello.listeners.click();
  assert.equal(f[".piece-dialog-title"].textContent, "Taza");
  f[".piece-dialog-close"].listeners.click();
  assert.equal(botonTaza.focused, true);

  // «Los más buscados»: mismas reglas en la otra lista.
  const lista = new Nodo();
  const seccion = new Nodo();
  seccion.hidden = true;
  seccion.querySelector = () => lista;
  const mas = pagina(async (url) => {
    if (new URL(url).pathname.endsWith("/destacados")) {
      return { ok: true, json: async () => ({ piezas: [
        { nombre: "Maleta", codigo: "ED-11", precio: 50000, precio_lista: 90000, ultima: true, foto: "https://x/1.jpg" },
        { nombre: "Bolsa", codigo: "ED-12", precio: 40000, ultima: false, foto: "https://x/2.jpg" },
        { nombre: "Reloj", codigo: "ED-13", precio: 30000, ultima: false, foto: "https://x/3.jpg" },
      ] }) };
    }
    return { ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null }) };
  }, { buscados: seccion, document: { createElement: () => new Nodo() } });
  await tick(); await tick();
  assert.equal(seccion.hidden, false);
  const items = lista.children.map((li) => li.children[0]);
  assert.equal(items.length, 3);
  const sellos = items.map((it) => solo(it.children[0], "wanted-stamp").length);
  assert.deepEqual(sellos, [1, 0, 0]);
  for (const it of items) {
    const quiero = it.children[1].children.at(-1);
    assert.equal(quiero.textContent, "Lo quiero");
    assert.equal(quiero.href, undefined);
    assert.equal(it.children[1].children.at(-2).textContent, "Disponible");
    assert.ok(!it.children[0].children.some((n) => /Ver foto/.test(n.textContent)));
    assert.equal(typeof it.listeners.click, "function");
  }
  assert.equal(items[0].children[1].children.at(-1).attrs["aria-label"], "Lo quiero: Maleta, última pieza");
  items[1].listeners.click();
  assert.equal(mas.partes[".piece-dialog"].open, true);
  assert.equal(mas.partes[".piece-dialog-title"].textContent, "Bolsa");
  assert.equal(mas.partes[".piece-dialog-stamp"].hidden, true);

  // Búsqueda por ?q= y botón Limpiar.
  p.partes[".search-input"].value = "  nada  ";
  p.partes[".catalog-search"].listeners.submit({ preventDefault() {} });
  await tick();
  assert.equal(busquedas.at(-1), "nada");
  assert.equal(p.partes[".catalog-clear"].hidden, false);
  assert.match(p.partes[".catalog-status"].textContent, /No encontramos piezas para «nada»/);
  p.partes[".catalog-clear"].listeners.click();
  await tick();
  assert.equal(busquedas.at(-1), null);
  assert.equal(p.partes[".catalog-clear"].hidden, true);

  // Sin respuesta: a los 15 s se rinde, muestra el respaldo y «Reintentar» vuelve a cargar con los filtros.
  let responde = false;
  const lenta = pagina((url, { signal }) => responde
    ? Promise.resolve({ ok: true, json: async () => ({ piezas: [{ nombre: "Ya", codigo: "ED-9", precio: 100 }], total: 1, hay_mas: false, siguiente: null }) })
    : new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason))));
  await tick();
  assert.equal(lenta.partes[".catalog-status"].textContent, "Cargando piezas…");
  lenta.relojes[0]();   // pasan los 15 s
  await tick();
  assert.equal(lenta.partes[".catalog-fallback"].hidden, false);
  assert.equal(lenta.partes[".controles"].hidden, true);
  assert.equal(lenta.partes[".catalog-search"].hidden, true);
  assert.equal(lenta.root.attrs["aria-busy"], undefined);
  responde = true;
  lenta.partes[".catalog-retry"].listeners.click(); await tick();
  assert.equal(lenta.partes[".controles"].hidden, false);
  assert.equal(lenta.partes[".catalog-search"].hidden, false);
  assert.equal(lenta.partes[".catalog-fallback"].hidden, true);
  assert.deepEqual(lenta.textos().map((t) => t[0]), ["Ya"]);
  // Filtros (Issue #672, #1306): menús de la barra, menú de talla, lo elegido con su ×, URL compartible y búsqueda `q` intacta.
  const consultas2 = [];
  const empujadas = [];
  const sitio = { search: "?api=http%3A%2F%2F127.0.0.1%3A8787&talla=XL&dias=7", pathname: "/", hash: "#catalogo" };
  const puestos = new Nodo();   // #active-filters: cada filtro puesto, con su ×
  const quitar = async (texto) => { puestos.children.find((n) => n.attrs["aria-label"] === `Quitar ${texto}`).listeners.click(); await tick(); };
  const enPuestos = () => puestos.children.map((n) => n.textContent || n.children[0].textContent);
  const filtrada = pagina(async (url) => {
    const u = new URL(url);
    consultas2.push(u.searchParams);
    const solo = u.searchParams.get("q") === "ninguna" || u.searchParams.get("precio_min") === "99999";
    return { ok: true, json: async () => ({ piezas: solo ? [] : [{ nombre: "Pieza", codigo: "ED-1", precio: 5000, foto: "https://x/1.jpg" }], total: solo ? 0 : 1, hay_mas: false, siguiente: null,
      ...(u.searchParams.get("tallas") === "1" ? { tallas: ["S", "M", "L"] } : {}) }) };
  }, {
    cabecera: { "active-filters": puestos },
    contexto: { location: sitio, history: { pushState: (_, __, destino) => { empujadas.push(destino); sitio.search = destino.slice(destino.indexOf("?")).replace(/#.*/, ""); } } },
  });
  await tick();
  const g = filtrada.partes;
  assert.equal(consultas2[0].get("talla"), "XL");               // vienen de la URL
  assert.equal(consultas2[0].get("dias"), "7");
  assert.equal(consultas2[0].get("tallas"), "1");               // el menú se pide con la primera página
  assert.equal(g[".catalog-filters"].hidden, false);
  assert.deepEqual(g[".filter-size-select"].children.map((o) => o.value), ["", "XL", "S", "M", "L"]);   // la elegida se conserva aunque no venga
  assert.equal(g[".filter-size-select"].value, "XL");
  assert.equal(g[".filter-size"].hidden, false);
  assert.deepEqual(filtrada.menu("precio").children.map((o) => o.textContent), ["Precio", "Hasta $50", "Hasta $80", "Hasta $100", "Hasta $150", "$200 o más"]);
  assert.deepEqual(filtrada.menu("tienda").children.map((o) => o.textContent), ["Tienda", "Soledad", "Coronel Romero", "Avenida Salk"]);
  assert.deepEqual(enPuestos(), ["Talla XL", "Esta semana", "Limpiar"]);
  // Búsqueda y filtros se combinan; quitar un filtro no borra `q`.
  g[".search-input"].value = "levis";
  g[".catalog-search"].listeners.submit({ preventDefault() {} });
  await tick();
  assert.equal(consultas2.at(-1).get("q"), "levis");
  await filtrada.elegir("precio", "0");
  assert.equal(consultas2.at(-1).get("precio_max"), "5000");
  assert.equal(consultas2.at(-1).get("q"), "levis");
  assert.equal(consultas2.at(-1).get("despues"), null);          // vuelve a la primera página
  assert.equal(filtrada.menu("precio").value, "0");
  assert.match(empujadas.at(-1), /^\/\?api=.*&talla=XL&precio_max=5000&dias=7#catalogo$/);
  await filtrada.elegir("precio", "4");                           // una banda a la vez
  assert.equal(consultas2.at(-1).get("precio_max"), null);
  assert.equal(consultas2.at(-1).get("precio_min"), "20000");
  await quitar("$200 o más");
  assert.equal(consultas2.at(-1).get("precio_min"), null);
  assert.equal(filtrada.menu("precio").value, "");
  await quitar("Esta semana");
  assert.equal(consultas2.at(-1).get("dias"), null);
  assert.equal(consultas2.at(-1).get("q"), "levis");
  g[".filter-size-select"].value = "M";
  g[".filter-size-select"].listeners.change(); await tick();
  assert.equal(consultas2.at(-1).get("talla"), "M");
  assert.match(sitio.search, /talla=M/);
  assert.match(sitio.search, /api=/);                             // lo demás de la URL se conserva
  // Cambiar de categoría suelta la talla (las tallas dependen de la categoría) y conserva precio.
  await filtrada.elegir("precio", "0");
  await filtrada.elegir("categoria", "hogar");
  assert.deepEqual(enPuestos(), ["«levis»", "Hogar y cocina", "Hasta $50", "Limpiar"]);
  assert.equal(consultas2.at(-1).get("categoria"), "hogar");
  assert.equal(consultas2.at(-1).get("talla"), null);
  assert.equal(consultas2.at(-1).get("precio_max"), "5000");
  // Sin resultados con filtros, el aviso lo dice.
  assert.equal(g[".catalog-status"].textContent, "1 pieza");   // el total se anuncia en el aria-live
  await filtrada.elegir("precio", "4");
  assert.equal(consultas2.at(-1).get("precio_min"), "20000");
  g[".search-input"].value = "ninguna";
  g[".catalog-search"].listeners.submit({ preventDefault() {} });
  await tick();
  assert.match(g[".catalog-status"].textContent, /No encontramos piezas para «ninguna» con esos filtros/);
  g[".search-input"].value = "";
  g[".catalog-clear"].listeners.click(); await tick();
  puestos.children.at(-1).listeners.click(); await tick();        // «Limpiar» quita todo de una vez
  assert.equal(consultas2.at(-1).toString(), "tallas=1");
  assert.deepEqual([sitio.search, puestos.hidden], ["?api=http%3A%2F%2F127.0.0.1%3A8787", true]);
  const sinPiezas = pagina(async (url) => ({ ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null, tallas: [] }) }), { search: "?dias=7" });
  await tick();
  assert.equal(sinPiezas.partes[".catalog-status"].textContent, "No hay piezas con esos filtros. Quita alguno para ver más.");
  assert.equal(sinPiezas.partes[".filter-size"].hidden, true);   // sin tallas, sin menú
  const enTodo = pagina(async () => ({ ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null, tallas: ["S", "M"] }) }), { search: "" });
  await tick();
  assert.equal(enTodo.partes[".filter-size"].hidden, true);      // en «Todo» no hay menú de talla aunque haya tallas

  // Ropa y calzado (#1204) con una API que clasifica.
  const deClasifica = [];
  let caido = false;
  const sitioRopa = { search: "?categoria=ropa", pathname: "/", hash: "" };
  const conClasifica = pagina(async (url) => {
    if (caido) throw new Error("red");
    deClasifica.push(new URL(url).searchParams);
    return { ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null, tallas: ["M", "Niño 6 años"], clasifica_ropa: true }) };
  }, { contexto: { location: sitioRopa, history: { pushState: (_, __, destino) => { sitioRopa.search = destino.slice(1); } } } });
  await tick();
  const r = conClasifica.partes;
  const rotulosDe = (caja) => r[caja].children.map((c) => c.textContent);
  const pedida = () => ["categoria", "calzado", "para", "talla"].map((k) => deClasifica.at(-1).get(k));
  assert.deepEqual(pedida(), ["ropa", "0", null, null]);
  assert.deepEqual(conClasifica.menu("categoria").children.slice(0, 3).map((o) => o.textContent), ["Departamento", "Ropa", "Calzado"]);
  assert.deepEqual(rotulosDe(".chips-para"), ["Mujer", "Hombre", "Niña", "Niño", "Bebé"]);
  assert.equal(r[".chips-para"].hidden, false);
  assert.equal(r[".size-chips"].hidden, true);      // sin «para quién» no hay control de talla
  assert.equal(r[".filter-size"].hidden, true);
  r[".chips-para"].children[3].listeners.click(); await tick();   // Niño
  assert.deepEqual(pedida(), ["ropa", "0", "nino", null]);
  assert.equal(r[".size-chips"].hidden, false);
  assert.deepEqual(rotulosDe(".chips-talla"), ["M", "6 años"]);
  r[".chips-talla"].children[1].listeners.click(); await tick();
  assert.deepEqual(pedida(), ["ropa", "0", "nino", "Niño 6 años"]);   // la talla viaja completa
  assert.equal(r["#catalogo-title"].textContent, "Ropa · Niño · Talla 6 años");
  await conClasifica.elegir("categoria", "calzado");                  // conserva «para quién», suelta la talla
  assert.deepEqual(pedida(), ["ropa", "1", "nino", null]);
  assert.equal(sitioRopa.search, "?categoria=ropa&calzado=1&para=nino");
  r[".chips-talla"].children[0].listeners.click(); await tick();
  r[".chips-para"].children[0].listeners.click(); await tick();       // otro «para quién» suelta la talla
  assert.deepEqual(pedida(), ["ropa", "1", "mujer", null]);
  r[".chips-para"].children[0].listeners.click(); await tick();       // tocar la elegida la quita
  assert.deepEqual(pedida(), ["ropa", "1", null, null]);
  await conClasifica.elegir("categoria", "hogar");                    // otra categoría: menú de talla de siempre
  assert.deepEqual(pedida(), ["hogar", null, null, null]);
  assert.equal(r[".chips-para"].hidden, true);
  assert.equal(r[".filter-size"].hidden, false);
  caido = true;
  await conClasifica.elegir("categoria", "");                         // todo, sin red: el menú de talla no se queda
  assert.equal(r[".filter-size"].hidden, true);
  caido = false;
  r[".catalog-retry"].listeners.click(); await tick();
  assert.equal(r["#catalogo-title"].focused, true);                   // Reintentar se esconde: el foco va al título

  // En «Calzado» las tallas van por el número que se ve; en «Ropa», como las manda el servidor.
  const revueltas = ["22", "23", "Niño 10", "Niño 11-12", "Niño 11", "Niño 10.5"];
  for (const [calzado, orden] of [["&calzado=1", ["10", "10.5", "11", "11-12", "22", "23"]], ["", ["22", "23", "10", "11-12", "11", "10.5"]]]) {
    const zapatos = pagina(async () => ({ ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null, tallas: revueltas, clasifica_ropa: true }) }),
      { search: `?categoria=ropa&para=nino${calzado}` });
    await tick();
    assert.deepEqual(zapatos.partes[".chips-talla"].children.map((c) => c.textContent), orden);
  }

  // La API de hoy no manda `clasifica_ropa`: todo como antes.
  const deVieja = [];
  const sinClasifica = pagina(async (url) => { deVieja.push(new URL(url).searchParams); return { ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null, tallas: ["M"] }) }; },
    { search: "?categoria=ropa&calzado=1&para=nino" });
  await tick();
  const s = sinClasifica.partes;
  assert.deepEqual(sinClasifica.menu("categoria").children.slice(0, 3).map((c) => c.textContent), ["Departamento", "Ropa y calzado", "Bolsas y accesorios"]);
  assert.equal(s[".chips-para"].hidden, true);
  assert.equal(s[".size-chips"].hidden, true);
  assert.equal(s[".filter-size"].hidden, false);
  assert.equal(s["#catalogo-title"].textContent, "Ropa y calzado");
  await sinClasifica.elegir("precio", "0");
  assert.deepEqual([deVieja.at(-1).get("calzado"), deVieja.at(-1).get("para")], [null, null]);

  // Un enlace a una sección dispara popstate con los mismos filtros: no se recarga la rejilla (#1200). Si cambian, sí.
  const deHistorial = [];
  const lugar = { search: "?categoria=hogar" };
  let alVolver;
  pagina(async (url) => { deHistorial.push(new URL(url).searchParams.get("categoria")); return { ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null }) }; },
    { contexto: { location: lugar, addEventListener: (k, fn) => { if (k === "popstate") alVolver = fn; } } });
  await tick();
  alVolver(); await tick();
  assert.deepEqual(deHistorial, ["hogar"]);
  lugar.search = ""; alVolver(); await tick();
  assert.deepEqual(deHistorial, ["hogar", null]);

  // Una API anterior a #672 no manda `tallas`: los filtros no se muestran.
  const vieja = pagina(async () => ({ ok: true, json: async () => ({ piezas: [{ nombre: "Pieza", codigo: "ED-1", precio: 5000 }], total: 1, hay_mas: false, siguiente: null }) }));
  await tick();
  assert.equal(vieja.partes[".catalog-filters"].hidden, true);

  // Registro de búsquedas (#1094/#1095): `registrar=1` solo al ENVIAR una búsqueda con texto (formulario del catálogo, de la cabecera o «Ver todos»);
  // las sugerencias piden `sugerencias=1` y nunca registran; filtros, «ver más», Limpiar, ?pieza= y Reintentar no mandan `registrar`.
  const pedidasReg = [];
  const nodoCab = {};
  for (const id of ["header-search-form", "header-search-input", "header-search-suggest"]) nodoCab[id] = new Nodo();
  nodoCab["header-search-form"].contains = () => true;
  const reg = pagina(async (url) => {
    pedidasReg.push(new URL(url).searchParams);
    return { ok: true, json: async () => ({ piezas: [{ nombre: "Pieza", marca: "Levis", codigo: "ED-1", precio: 5000, foto: "https://x/1.jpg" }], total: 2, hay_mas: true, siguiente: "c1" }) };
  }, { cabecera: nodoCab });
  await tick();
  const sinRegistro = () => pedidasReg.every((u) => !u.has("registrar"));
  assert.equal(pedidasReg.length, 1);                              // carga inicial
  assert.equal(pedidasReg[0].has("registrar"), false);
  reg.partes[".catalog-more"].listeners.click(); await tick();     // «ver más»
  assert.equal(pedidasReg.at(-1).get("despues"), "c1");
  assert.equal(pedidasReg.at(-1).has("registrar"), false);
  // Sugerencias al teclear: `sugerencias=1`, sin `registrar`.
  nodoCab["header-search-input"].value = "levi";
  nodoCab["header-search-input"].listeners.input();
  await reg.relojes.at(-1)(); await tick();
  assert.equal(pedidasReg.at(-1).get("q"), "levi");
  assert.equal(pedidasReg.at(-1).get("sugerencias"), "1");
  assert.equal(pedidasReg.at(-1).has("registrar"), false);
  assert.ok(sinRegistro());
  // Enviar el formulario del catálogo: registra; y la URL de la página no lleva `registrar` ni `q`.
  reg.partes[".search-input"].value = " levis ";
  reg.partes[".catalog-search"].listeners.submit({ preventDefault() {} }); await tick();
  assert.equal(pedidasReg.at(-1).get("q"), "levis");
  assert.equal(pedidasReg.at(-1).get("registrar"), "1");
  assert.equal(pedidasReg.at(-1).has("sugerencias"), false);
  // Con la búsqueda puesta: «ver más», filtros y Limpiar no registran.
  reg.partes[".catalog-more"].listeners.click(); await tick();
  assert.equal(pedidasReg.at(-1).get("q"), "levis");
  assert.equal(pedidasReg.at(-1).has("registrar"), false);
  await reg.elegir("precio", "0");                                 // «Hasta $50»
  assert.equal(pedidasReg.at(-1).get("precio_max"), "5000");
  assert.equal(pedidasReg.at(-1).get("q"), "levis");
  assert.equal(pedidasReg.at(-1).has("registrar"), false);
  await reg.elegir("categoria", "hogar");
  assert.equal(pedidasReg.at(-1).has("registrar"), false);
  // Formulario de la cabecera y «Ver todos los resultados» (es el submit de ese formulario): registran.
  nodoCab["header-search-input"].value = "jeans";
  nodoCab["header-search-form"].listeners.submit({ preventDefault() {} }); await tick();
  assert.equal(pedidasReg.at(-1).get("q"), "jeans");
  assert.equal(pedidasReg.at(-1).get("registrar"), "1");
  // Enviar vacío no registra; Limpiar tampoco.
  reg.partes[".search-input"].value = "  ";
  reg.partes[".catalog-search"].listeners.submit({ preventDefault() {} }); await tick();
  assert.equal(pedidasReg.at(-1).has("q"), false);
  assert.equal(pedidasReg.at(-1).has("registrar"), false);
  reg.partes[".catalog-clear"].listeners.click(); await tick();
  assert.equal(pedidasReg.at(-1).has("registrar"), false);
  // Entrar con ?pieza=ED-1 busca el código, pero no es una búsqueda tecleada: no registra.
  const porPieza = [];
  pagina(async (url) => { porPieza.push(new URL(url).searchParams); return { ok: true, json: async () => ({ piezas: [], total: 0, hay_mas: false, siguiente: null }) }; }, { search: "?pieza=ED-1" });
  await tick();
  assert.equal(porPieza[0].get("q"), "ED-1");
  assert.equal(porPieza[0].has("registrar"), false);

  // Filtro por tienda (#1306): la API no lo tiene, así que se revisan páginas; nunca más de 6 por toque, y sin decir un total que no se sabe.
  const enSalk = new Set([30, 200, 290]);   // de 312 piezas (13 páginas), solo 3 están en Avenida Salk
  const pedidasTienda = [];
  let frenar = null;
  const avance = new Nodo();
  const porTienda = pagina(async (url, { signal }) => {
    const u = new URL(url).searchParams, desde = Number(u.get("despues") || 0);
    pedidasTienda.push(u);
    if (frenar === pedidasTienda.length) await new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason)));
    return { ok: true, json: async () => ({ piezas: Array.from({ length: 24 }, (_, i) => ({ nombre: `Pieza ${desde + i}`, codigo: `ED-${desde + i}`, precio: 5000, tiendas: [enSalk.has(desde + i) ? "Avenida Salk" : "Soledad"] })),
      total: 312, hay_mas: desde + 24 < 312, siguiente: String(desde + 24), tallas: [] }) };
  }, { search: "?tienda=salk", cabecera: { "catalog-avance": avance } });
  const mas6 = porTienda.partes[".catalog-more"], conteo = porTienda.partes[".catalog-status"];
  for (let i = 0; i < 9; i++) await tick();
  assert.equal(pedidasTienda.length, 6);                                      // se detiene sola
  assert.ok(pedidasTienda.every((u) => !u.has("tienda")));                     // la API no recibe lo que no entiende
  assert.deepEqual(porTienda.textos().map((t) => t[0]), ["Pieza 30"]);
  assert.equal(conteo.textContent, "1 pieza hasta ahora");
  assert.equal(avance.textContent, "Revisamos 144 de 312 piezas, de la más nueva a la más vieja.");
  assert.deepEqual([mas6.hidden, mas6.textContent], [false, "Seguir buscando"]);
  porTienda.partes[".catalog-grid"].children[0].listeners.click();
  // «Detener» a media búsqueda: se queda con lo encontrado y se puede seguir.
  frenar = 8;
  mas6.listeners.click(); await tick(); await tick();
  assert.equal(mas6.textContent, "Detener");
  mas6.listeners.click(); await tick();
  assert.deepEqual([pedidasTienda.length, mas6.textContent, avance.textContent], [8, "Seguir buscando", "Revisamos 168 de 312 piezas, de la más nueva a la más vieja."]);
  frenar = null;
  mas6.listeners.click();
  for (let i = 0; i < 9; i++) await tick();
  assert.equal(pedidasTienda[8].get("despues"), "168");                       // sigue donde se quedó, sin saltarse ni repetir
  assert.deepEqual(porTienda.textos().map((t) => t[0]), ["Pieza 30", "Pieza 200", "Pieza 290"]);
  assert.deepEqual([conteo.textContent, mas6.hidden, avance.hidden], ["3 piezas", true, true]);   // ya se revisó todo: ahora sí es el total

  // «Agregar» desde la tarjeta (#1306): guarda solo el código, ofrece «Deshacer» de lo último y no rebasa el tope de 10.
  {
    const ids = {};
    for (const id of ["recibo", "recibo-texto", "recibo-suma", "recibo-deshacer", "toast", "sheet-lleno"]) ids[id] = new Nodo();
    ids.recibo.matches = () => false;
    ids["sheet-lleno"].querySelector = () => null;
    const guardado = new Map([["carrito-dolaron", '["ED-90"]']]), medidos = [];
    let rejilla = null;
    const tienda = pagina(async () => ({ ok: true, json: async () => ({ piezas: [1, 2, 3].map((n) => ({ nombre: `Pieza ${n}`, codigo: `ED-${n}`, precio: n * 1000 })), total: 3, hay_mas: false, siguiente: null }) }), {
      cabecera: ids,
      document: { querySelectorAll: (k) => (k === ".agregar[data-codigo]" && rejilla ? rejilla.children.map((li) => li.children[2]) : []) },
      contexto: { localStorage: { getItem: (k) => (guardado.has(k) ? guardado.get(k) : null), setItem: (k, v) => guardado.set(k, v) }, navigator: { sendBeacon: (_, c) => { medidos.push(JSON.parse(c).evento); return true; } } },
    });
    rejilla = tienda.partes[".catalog-grid"];
    await tick();
    const boton = (i) => rejilla.children[i].children[2];
    const toca = (i) => boton(i).listeners.click({ stopPropagation() {} });
    const enCarrito = () => JSON.parse(guardado.get("carrito-dolaron"));
    assert.equal(boton(0).attrs["aria-label"], "Agregar al carrito: Pieza 1");
    toca(0);
    assert.deepEqual([enCarrito(), medidos, tienda.partes[".piece-dialog"].open], [["ED-90", "ED-1"], ["carrito_agregar"], false]);   // no abre la ficha
    assert.deepEqual([ids.recibo.hidden, ids["recibo-texto"].textContent, ids["recibo-suma"].textContent], [false, "Agregaste $10", "2 piezas"]);   // de ED-90 no se sabe el precio: no se inventa un total
    assert.deepEqual([boton(0).attrs["data-dentro"], boton(0).attrs["aria-label"]], ["true", "En carrito: Pieza 1. Ver carrito"]);
    toca(1);
    ids["recibo-deshacer"].listeners.click();
    assert.deepEqual(enCarrito(), ["ED-90", "ED-1"]);                         // solo quita lo último
    assert.deepEqual([ids.recibo.hidden, ids.toast.textContent, boton(1).attrs["data-dentro"], boton(0).attrs["data-dentro"]], [true, "Cambio deshecho", "false", "true"]);
    ids["recibo-deshacer"].listeners.click();
    assert.deepEqual(enCarrito(), ["ED-90", "ED-1"]);                         // dos veces no quita de más
    toca(0);
    assert.equal(tienda.partes[".cart-dialog"].open, true);                   // ya estaba: lleva a ver el carrito
    assert.deepEqual(enCarrito(), ["ED-90", "ED-1"]);
    // Lleno: avisa y no agrega.
    guardado.set("carrito-dolaron", JSON.stringify(Array.from({ length: 10 }, (_, i) => `ED-${i + 50}`)));
    const llena = pagina(async () => ({ ok: true, json: async () => ({ piezas: [{ nombre: "Pieza 1", codigo: "ED-1", precio: 1000 }], total: 1, hay_mas: false, siguiente: null }) }), { cabecera: ids,
      contexto: { localStorage: { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => guardado.set(k, v) } } });
    await tick();
    llena.partes[".catalog-grid"].children[0].children[2].listeners.click({ stopPropagation() {} });
    assert.equal(ids["sheet-lleno"].open, true);
    assert.equal(enCarrito().length, 10);
    assert.ok(!enCarrito().includes("ED-1"));
  }

  // El carrito del sitio es copia del del portal (app/public/carrito.js): mismas reglas, mismo tope, misma clave y el mismo ?carrito=.
  const portal = await import(require("node:url").pathToFileURL(join(__dirname, "../app/public/carrito.js")).href);
  assert.equal(TOPE_CARRITO, 10);
  assert.equal(portal.TOPE_CARRITO, TOPE_CARRITO);
  assert.equal(portal.CLAVE_CARRITO, CLAVE_CARRITO);
  const muchas = Array.from({ length: 14 }, (_, i) => `ED-${i + 1}`);
  for (const entrada of [[" ed-1 ", "ED-1", "ED-2", "otra cosa", 7, null, "ED-12345678901"], "ED-1", [], muchas, undefined, ["ED-0000000001", "ed-000123"]])
    assert.deepEqual(codigosValidos(entrada), portal.codigosValidos(entrada), JSON.stringify(entrada));
  for (const lista of [[], ["ED-1"], muchas.slice(0, 10)]) for (const codigo of ["ED-1", "ED-99"])
    assert.deepEqual(agregarCodigo(lista, codigo), portal.agregarCodigo(lista, codigo));
  assert.equal(agregarCodigo(muchas.slice(0, 10), "ED-99").estado, "lleno");
  // Lo que arma el sitio, lo lee el portal: ?carrito=ED-1,ED-2 → los mismos códigos (y lo ajeno se ignora).
  assert.equal(urlPortal(["ed-1", "ED-2", "basura"]), "https://dolarones.eldolaron.com/?carrito=ED-1,ED-2");
  assert.deepEqual(portal.codigosDeUrl(new URL(urlPortal(["ED-1", "ED-2", "ED-3"])).search), ["ED-1", "ED-2", "ED-3"]);
  assert.equal(new URL(urlPortal(muchas)).origin, "https://dolarones.eldolaron.com");
  assert.equal(portal.codigosDeUrl(new URL(urlPortal(muchas)).search).length, 10);
  // La misma revisión contra el catálogo: disponible, vendida o fallo de red.
  const pedirFalso = async (url) => {
    const c = new URL(url, "https://x").searchParams.get("codigo");
    if (c === "ED-3") throw new Error("red");
    if (c === "ED-4") return { ok: false, json: async () => ({}) };
    return { ok: true, json: async () => ({ piezas: c === "ED-1" ? [{ codigo: "ED-1", nombre: "A", precio: 100 }] : [] }) };
  };
  assert.deepEqual(await piezasDe(["ED-1", "ED-2", "ED-3", "ED-4"], "https://dolarones.eldolaron.com", pedirFalso), await portal.piezasDe(["ED-1", "ED-2", "ED-3", "ED-4"], pedirFalso));
  // Compra con tarjeta (#1316): compra.js es un módulo (import()); aquí se sustituye su carga para ver los clics con y sin interruptor.
  {
    const original = fuente;
    fuente = fuente.replace('import("./compra.js")', "cargarCompra()");
    assert.notEqual(fuente, original);
    const abiertas = [], pieza = { nombre: "Taza", codigo: "ED-6", precio: 4000, foto: "https://x/t.jpg" };
    const probar = async (preparar) => {
      const destino = { search: "" };
      const s = pagina(async () => ({ ok: true, json: async () => ({ piezas: [pieza], total: 1, hay_mas: false, siguiente: null }) }),
        { contexto: { cargarCompra: async () => ({ preparar }), location: destino } });
      await tick();
      s.partes[".catalog-grid"].children[0].listeners.click();   // abre la ficha: empieza a preparar
      const tocar = (mas = {}) => {
        const ev = { button: 0, frenado: false, preventDefault() { this.frenado = true; }, currentTarget: { closest: () => s.partes[".piece-dialog"] }, ...mas };
        s.partes[".ficha-comprar"].listeners.click(ev);
        return ev;
      };
      return { s, tocar, destino };
    };
    const abrir = { abrir: (piezas, origen) => abiertas.push([piezas.map((p) => p.codigo), origen]) };
    let a = await probar(async () => abrir);
    await tick();
    assert.equal(a.tocar({ ctrlKey: true }).frenado, false);   // otra pestaña: el enlace de siempre
    assert.equal(a.tocar().frenado, true);
    assert.equal(JSON.stringify(abiertas), '[[["ED-6"],"comprar_ya"]]');   // los arreglos vienen del contexto de la página
    a = await probar(async () => null);   // interruptor apagado
    await tick();
    assert.equal(a.tocar().frenado, false);
    a = await probar(async () => { throw new Error("red"); });   // no contestó: enlace de siempre, y se reintenta al abrir otra vez
    await tick();
    assert.equal(a.tocar().frenado, false);
    let soltar;
    a = await probar(() => new Promise((r) => { soltar = r; }));   // todavía en camino: espera y va al portal
    assert.equal(a.tocar().frenado, true);
    await tick();
    soltar(null);
    await tick();
    assert.equal(a.destino.href, "https://dolarones.eldolaron.com/?carrito=ED-6");
    fuente = original;
  }

  console.log("Validated catalog prices in centavos, WhatsApp text, development-only API override, search, ficha (Comprar ya, Agregar al carrito, ¿Dudas?), carrito (hoja, revisión, ?carrito= del portal), cards (Lo quiero button, stamp only with ultima), retry, size and timeout, carousel picks (duo, $100, half price), promo on/off, bounded store search, card add with undo and full cart");
})().catch((error) => { console.error(error); process.exitCode = 1; });
