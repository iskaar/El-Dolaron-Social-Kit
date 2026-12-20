// Página /mayoreo (Issue #1134): las cajas de mayoreo publicadas (chica, mediana o grande, a precio fijo), con su manifiesto. Solo lee GET /api/catalogo/cajas;
// tamaño, precio, ahorro y disponibilidad los decide el servidor. `?caja=BU-XXXXX` abre una caja concreta (el enlace que se comparte en el grupo).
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
    const info = el("div", "", null, el("h2", "", c.nombre),
      el("p", "datos", [piezas(c.piezas), `Folio ${c.folio}`, c.tienda && `Se recoge en ${c.tienda}`].filter(Boolean).join(" · ")));
    const fotos = c.manifiesto.filter((p) => p.foto).slice(0, 8);
    if (fotos.length) info.append(el("div", "fotos", null, ...fotos.map((p) => {
      const img = el("img"); img.src = p.foto; img.alt = p.nombre; img.loading = "lazy"; img.width = 84; img.height = 105;
      img.addEventListener("error", () => img.remove());
      return img;
    })));

    const dato = (titulo, valor, tachado) => el("div", "", null, el("dt", "", titulo), el("dd", "", null, tachado ? el("s", "", valor) : valor));
    const cifras = el("dl");
    if (c.precio_lista > c.valor) cifras.append(dato("Precio de lista", pesos(c.precio_lista), true));
    cifras.append(dato("En tienda, pieza por pieza", pesos(c.valor), true));
    const wa = el("a", "button button-whatsapp", "La quiero por WhatsApp");
    wa.href = `https://wa.me/524445437754?text=${encodeURIComponent(`Hola, me interesa la ${c.nombre.toLowerCase()} de mayoreo ${c.folio}: ${piezas(c.piezas)} en ${pesos(c.precio)}.`)}`;
    const precios = el("div", "precios", null, cifras, el("p", "final", pesos(c.precio)));
    if (c.ahorro > 0) precios.append(el("p", "ahorro", `${c.ahorro} % menos que en tienda`));
    precios.append(el("p", "datos", `Cada pieza te sale en promedio a ${pesos(Math.round(c.precio / c.piezas / 100) * 100)}`), wa);

    const cabeza = el("tr", "", null, ...[["Pieza", ""], ["Cant.", "num"], ["Lista", "num lista"], ["Tienda", "num"]].map(([t, clase]) => { const th = el("th", clase, t); th.scope = "col"; return th; }));
    const tabla = el("table", "", null, el("thead", "", null, cabeza), el("tbody", "", null, ...c.manifiesto.map(renglon)));
    // Reglas de Isaac del 20/12/2026: debajo de la lista, lo que vale de ella.
    const reglas = el("p", "reglas", "Se vende completa, como dice esta lista. Si no coincide, te cambiamos o te reembolsamos la caja completa dentro de 7 días. Solo se recoge en Soledad. No da ni se paga con Dolarones.");
    const li = el("li", "caja", null, el("div", "caja-resumen", null, info, precios),
      el("details", "", null, el("summary", "", `Ver todo lo que trae (${piezas(c.piezas)})`), tabla, reglas));
    li.id = `caja-${c.folio}`;
    return li;
  }

  // ?caja=BU-XXXXX: con o sin guion, en minúsculas o mayúsculas. Solo se usa para comparar con los folios que mandó el servidor.
  const pedida = (new URLSearchParams(location.search).get("caja") || "").trim().toUpperCase().replace(/^BU-?/, "BU-");

  fetch(`${API}/api/catalogo/cajas`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status)))).then(({ cajas }) => {
    const elegida = /^BU-[A-Z0-9]{5}$/.test(pedida) ? cajas.find((c) => c.folio === pedida) : null;
    const yaNo = /^BU-[A-Z0-9]{5}$/.test(pedida) && !elegida ? `La caja ${pedida} ya no está disponible. ` : "";
    if (!cajas.length) return aviso(`${yaNo}Hoy no hay cajas disponibles. Pregúntanos por WhatsApp cuándo sale la siguiente.`);
    // La caja del enlace va primero, abierta y marcada.
    $("cajas").replaceChildren(...(elegida ? [elegida, ...cajas.filter((c) => c !== elegida)] : cajas).map(tarjeta));
    if (elegida || cajas.length === 1) $("cajas").querySelector("details").open = true;
    if (elegida) { $("cajas").firstElementChild.classList.add("elegida"); $("cajas").firstElementChild.scrollIntoView({ block: "start" }); }
    $("estado").hidden = true;
    $("otra").textContent = yaNo ? `${yaNo}Estas son las que hay hoy.` : "";
    $("otra").hidden = !yaNo;
  }).catch(() => aviso("No pudimos cargar las cajas en este momento. Pregúntanos por WhatsApp."));
})();
