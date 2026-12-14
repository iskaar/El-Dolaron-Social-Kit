// Página /mayoreo (Issue #1134): las cajas que gerencia ofrece, con su manifiesto. Solo lee GET /api/catalogo/cajas; precio y disponibilidad los decide el servidor.
(() => {
  const local = new URLSearchParams(location.search).get("api");   // igual que catalogo.js: solo para probar en la propia computadora
  const API = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(local || "") ? local : "https://dolarones.eldolaron.com";
  const $ = (id) => document.getElementById(id);
  const pesos = (centavos) => (centavos / 100).toLocaleString("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: centavos % 100 ? 2 : 0 });
  const piezas = (n) => `${n} pieza${n === 1 ? "" : "s"}`;
  // Todo entra con textContent: los nombres vienen de la captura.
  const el = (tag, clase, texto, ...hijos) => {
    const e = document.createElement(tag);
    if (clase) e.className = clase;
    if (texto != null) e.textContent = texto;
    e.append(...hijos);
    return e;
  };

  const aviso = (texto) => { $("estado-texto").textContent = texto; $("estado-wa").hidden = false; $("estado").hidden = false; };

  function renglon(p) {
    const nombre = el("td", "", p.nombre);
    const detalle = [p.marca, p.talla && `Talla ${p.talla}`, p.codigo].filter(Boolean).join(" · ");
    nombre.append(el("small", "", detalle));
    if (p.condicion) nombre.append(el("small", "condicion", p.condicion));
    return el("tr", "", null, nombre, el("td", "num", p.cantidad), el("td", "num lista", p.precio_lista ? pesos(p.precio_lista) : "—"), el("td", "num", pesos(p.precio)));
  }

  function tarjeta(c) {
    const info = el("div", "", null, el("h2", "", `Caja de ${piezas(c.piezas)}`),
      el("p", "datos", [`Folio ${c.folio}`, c.tienda && `Se recoge en ${c.tienda}`].filter(Boolean).join(" · ")));
    const fotos = c.manifiesto.filter((p) => p.foto).slice(0, 8);
    if (fotos.length) info.append(el("div", "fotos", null, ...fotos.map((p) => {
      const img = el("img"); img.src = p.foto; img.alt = p.nombre; img.loading = "lazy"; img.width = 84; img.height = 105;
      img.addEventListener("error", () => img.remove());
      return img;
    })));

    const dato = (titulo, valor, tachado) => el("div", "", null, el("dt", "", titulo), el("dd", "", null, tachado ? el("s", "", valor) : valor));
    const cifras = el("dl");
    if (c.precio_lista > c.precio_tienda) cifras.append(dato("Precio de lista", pesos(c.precio_lista), true));
    cifras.append(dato("En tienda, pieza por pieza", pesos(c.precio_tienda), true));
    const wa = el("a", "button button-whatsapp", "La quiero por WhatsApp");
    wa.href = `https://wa.me/524445437754?text=${encodeURIComponent(`Hola, me interesa la caja ${c.folio} de mayoreo: ${piezas(c.piezas)} en ${pesos(c.precio)}.`)}`;
    const precios = el("div", "precios", null, cifras, el("p", "final", pesos(c.precio)),
      el("p", "ahorro", `${c.descuento} % menos que en tienda`), el("p", "datos", `Cada pieza te sale en promedio a ${pesos(Math.round(c.precio / c.piezas / 100) * 100)}`), wa);

    const cabeza = el("tr", "", null, ...[["Pieza", ""], ["Cant.", "num"], ["Lista", "num lista"], ["Tienda", "num"]].map(([t, clase]) => { const th = el("th", clase, t); th.scope = "col"; return th; }));
    const tabla = el("table", "", null, el("thead", "", null, cabeza), el("tbody", "", null, ...c.manifiesto.map(renglon)));
    return el("li", "caja", null, el("div", "caja-resumen", null, info, precios),
      el("details", "", null, el("summary", "", `Ver todo lo que trae (${piezas(c.piezas)})`), tabla));
  }

  fetch(`${API}/api/catalogo/cajas`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status)))).then(({ cajas }) => {
    if (!cajas.length) return aviso("Hoy no hay cajas disponibles. Pregúntanos por WhatsApp cuándo sale la siguiente.");
    $("cajas").replaceChildren(...cajas.map(tarjeta));
    if (cajas.length === 1) $("cajas").querySelector("details").open = true;
    $("estado").hidden = true;
    $("notas").hidden = false;
  }).catch(() => aviso("No pudimos cargar las cajas en este momento. Pregúntanos por WhatsApp."));
})();
