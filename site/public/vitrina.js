// Vitrina de la portada (#1306): elige qué piezas del catálogo salen en cada cartel, mueve el carrusel y pinta la promo vigente.
// catalogo.js pide los datos y decide qué pasa al tocar; aquí no se consulta la API. Sin piezas suficientes, un cartel no sale.
(() => {
  const TOPE_DUO = 100_00;     // el dúo nunca pasa de $100
  const MINIMO_DUO = 60_00;    // por debajo ya no se antoja como oferta de dos

  const conRecorte = (p) => /^https?:\/\//.test((p && p.recorte) || "");
  const tiendaEnComun = (a, b) => (a.tiendas || []).find((t) => (b.tiendas || []).includes(t)) || "";

  // El dúo: dos piezas distintas que ya están en la misma tienda y juntas no pasan de $100. Gana la suma exacta de $100; luego que sean
  // dos juguetes, luego que sean del mismo departamento y al final la suma más alta. null = hoy no hay un par que valga la pena.
  function elegirDuo(piezas) {
    const lista = (Array.isArray(piezas) ? piezas : []).filter(conRecorte);
    let mejor = null, puntos = -1;
    for (let i = 0; i < lista.length; i++) for (let j = i + 1; j < lista.length; j++) {
      const a = lista[i], b = lista[j], suma = a.precio + b.precio, tienda = tiendaEnComun(a, b);
      if (!tienda || suma > TOPE_DUO || suma < MINIMO_DUO || a.codigo === b.codigo || a.nombre === b.nombre) continue;
      const juguetes = a.categoria === "juguetes" && b.categoria === "juguetes";
      const valor = (suma === TOPE_DUO ? 4 : 0) + (juguetes ? 2 : 0) + (a.categoria === b.categoria ? 1 : 0) + suma / (TOPE_DUO * 10);
      if (valor > puntos) { puntos = valor; mejor = { piezas: [a, b], suma, tienda, juguetes }; }
    }
    return mejor;
  }

  // Reparte las piezas entre los carteles sin repetir ninguna. `mezclar` (surtido, de catalogo.js) alterna departamentos.
  // `baratas` son recortes de hasta $100 y `nuevas` los de esta semana; `aMitad` también es de catalogo.js. Un cartel con menos de 2 piezas queda en null.
  function repartir({ baratas = [], nuevas = [], mezclar = (x) => x, aMitad }) {
    const usadas = new Set();
    const tomar = (lista, n = 3) => {
      const elegidas = mezclar(lista.filter((p) => conRecorte(p) && !usadas.has(p.codigo))).slice(0, n);
      if (elegidas.length < 2) return null;
      for (const p of elegidas) usadas.add(p.codigo);
      return elegidas;
    };
    const duo = elegirDuo(baratas);
    if (duo) for (const p of duo.piezas) usadas.add(p.codigo);
    const cien = tomar(baratas.filter((p) => p.precio <= 100_00));
    const semana = tomar(nuevas);
    const mitad = tomar([...nuevas, ...baratas].filter((p, i, todas) => aMitad(p) && todas.findIndex((x) => x.codigo === p.codigo) === i));
    return { cien, duo, semana, mitad, usadas };
  }

  // ---- Promo ----
  // Una promo es { titulo, oferta, condiciones, desde, hasta, enlace: { texto, href } | null }. Sale de una fila .promo-row de .promo-ledger, da igual
  // si se escribió a mano en index.html (cifra en .promo-metric) o si la puso promo.js con lo que se guarda en /cm (#777: la oferta va en .promo-copy strong).
  const texto = (nodo, sel) => ((nodo.querySelector(sel) || {}).textContent || "").trim();
  function promoDeFila(fila) {
    const enlace = fila.querySelector("a.promo-link"), parrafos = [...fila.querySelectorAll(".promo-copy p")].map((p) => p.textContent.trim());
    const oferta = texto(fila, ".promo-copy strong") || [texto(fila, ".promo-metric"), texto(fila, ".promo-stamp > span")].filter(Boolean).join(" ");
    return {
      titulo: texto(fila, "h3"), oferta, condiciones: parrafos.filter((p) => p && p !== oferta).join(" "),
      desde: fila.getAttribute("data-desde") || "", hasta: fila.getAttribute("data-hasta") || "",
      enlace: enlace ? { texto: enlace.textContent.replace(/→\s*$/, "").trim(), href: enlace.getAttribute("href") } : null,
    };
  }
  // «20% en ropa» → ["20%", "en ropa"]: la cifra va en grande solo si la oferta empieza con ella; si no, la frase queda entera.
  function partirOferta(oferta) {
    const [cifra] = /^(\$\d[\d.,]*|\d[\d.,]*\s*%|\d+\s*[x×]\s*\d+)(?=\s|$)/i.exec(oferta) || [""];
    return [cifra, oferta.slice(cifra.length).trim()];
  }
  // «2026-12-31» → «31 de dic»
  const MES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const diaCorto = (iso) => { const [, m, d] = iso.split("-"); return `${Number(d)} de ${MES[Number(m) - 1]}`; };

  // Pinta las promos vigentes: la primera en la franja y en el primer cartel; todas en la hoja «Promos». Con la lista vacía no queda rastro de ninguna.
  function pintarPromos(promos, doc = document) {
    const por = (id) => doc.getElementById(id);
    const poner = (id, valor) => { const n = por(id); if (n) n.textContent = valor || ""; };
    const primera = promos[0], cartel = doc.querySelector('[data-cartel="promo"]');
    for (const n of [por("strip-promo"), por("promos-tab"), cartel]) if (n) n.hidden = !primera;
    if (por("strip-envio")) por("strip-envio").hidden = false;   // caben los dos; en celular la promo toma su lugar (tienda.css)
    if (primera) {
      const [cifra, resto] = partirOferta(primera.oferta);
      poner("strip-promo-titulo", primera.titulo || "Promo");
      poner("strip-promo-hasta", `hasta el ${diaCorto(primera.hasta)}`);
      poner("cartel-promo-titulo", primera.titulo);
      poner("cartel-promo-cifra", cifra);
      poner("cartel-promo-dato", resto);
      if (cartel) cartel.setAttribute("aria-label", primera.titulo || "Promo");
    }
    const lista = por("promo-tarjetas");
    if (lista) lista.replaceChildren(...promos.map((p) => {
      const crear = (tag, clase, valor) => { const n = doc.createElement(tag); if (clase) n.className = clase; n.textContent = valor || ""; return n; };
      const li = crear("li", "promo-tarjeta"), [cifra, resto] = partirOferta(p.oferta);
      li.append(crear("h3", "", p.titulo));
      if (cifra) li.append(crear("strong", "promo-cifra", cifra));
      if (resto) li.append(crear("span", "promo-dato", resto));
      if (p.condiciones) li.append(crear("p", "", p.condiciones));
      li.append(crear("p", "promo-vigencia", `Hasta el ${diaCorto(p.hasta)}.`));
      if (p.enlace && p.enlace.href) { const a = crear("a", "btn btn-yellow", p.enlace.texto || "Ver más"); a.setAttribute("href", p.enlace.href); li.append(a); }
      return li;
    }));
  }

  // ---- Carteles ----
  // Pone las piezas de un cartel: recorte inclinado con su precio. La foto espera (data-src) hasta que toque verla.
  function ponerPiezas(cartel, piezas, { precio, alTocar }) {
    const zona = cartel.querySelector(".cartel-zona");
    for (const vieja of zona.querySelectorAll(".cartel-pieza")) vieja.remove();
    piezas.forEach((pieza, i) => {
      const boton = document.createElement("button");
      boton.type = "button";
      boton.className = `cartel-pieza p${i + 1}`;
      const img = new Image();
      img.alt = pieza.nombre === "Ropa" ? "Ropa americana" : pieza.nombre;
      img.decoding = "async";
      img.draggable = false;
      img.dataset.src = pieza.recorte;
      img.addEventListener("load", () => boton.classList.add("lista"));
      img.addEventListener("error", () => boton.remove());
      const etiqueta = document.createElement("strong");
      etiqueta.textContent = precio(pieza.precio);
      boton.append(img, etiqueta);
      boton.addEventListener("click", () => alTocar(pieza, boton, img));
      zona.append(boton);
    });
  }
  function cargarFotos(cartel) {
    if (!cartel) return;
    for (const img of cartel.querySelectorAll("img[data-src]")) {
      if (img.closest(".cartel-pieza") && getComputedStyle(img.closest(".cartel-pieza")).display === "none") continue;   // en celular la tercera no sale
      img.src = img.dataset.src;
      img.removeAttribute("data-src");
    }
  }

  // Carrusel: se desliza con el dedo (scroll-snap), con las flechas, con las pestañas y con el teclado. No avanza solo.
  function carrusel(raiz) {
    const fila = raiz.querySelector(".vitrina-fila"), pie = raiz.querySelector(".vitrina-pie");
    const pestanas = [...raiz.querySelectorAll("[data-ir]")];
    const calmado = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const visibles = () => [...fila.children].filter((c) => !c.hidden);
    let clave = "";
    let tocado = false;   // nadie lo ha movido: si llega una promo, abre en ella
    let destino = null;   // mientras la fila viaja hacia un cartel pedido, los de en medio no se marcan
    function marcar(cartel) {
      if (!cartel) return;
      clave = cartel.dataset.cartel;
      for (const c of fila.children) c.inert = c !== cartel;   // lo que no se ve no recibe el foco
      for (const p of pestanas) p.setAttribute("aria-pressed", String(p.dataset.ir === clave));
      cargarFotos(cartel);
    }
    const indice = () => Math.max(0, visibles().findIndex((c) => c.dataset.cartel === clave));
    function ir(i, animar = true) {
      const lista = visibles();
      if (!lista.length) return;
      const cartel = lista[(i + lista.length) % lista.length];
      const x = cartel.offsetLeft - lista[0].offsetLeft;
      destino = Math.abs(fila.scrollLeft - x) > 2 ? cartel : null;
      marcar(cartel);
      fila.scrollTo({ left: x, behavior: animar && !calmado() ? "smooth" : "instant" });
    }
    let cuadro = 0;
    fila.addEventListener("scroll", () => {
      if (cuadro) return;
      cuadro = requestAnimationFrame(() => {
        cuadro = 0;
        const lista = visibles();
        if (!lista.length) return;
        const cerca = lista.reduce((a, b) => (Math.abs(b.offsetLeft - lista[0].offsetLeft - fila.scrollLeft) < Math.abs(a.offsetLeft - lista[0].offsetLeft - fila.scrollLeft) ? b : a));
        if (destino && cerca !== destino) return;
        destino = null;
        if (cerca.dataset.cartel !== clave) marcar(cerca);
        cargarFotos(lista[lista.indexOf(cerca) + 1]);
      });
    }, { passive: true });
    // El dedo o la rueda mandan: si interrumpen un viaje, vuelve a contar lo que se ve.
    for (const gesto of ["pointerdown", "wheel", "touchstart"]) fila.addEventListener(gesto, () => { destino = null; tocado = true; cargarFotos(visibles()[indice() + 1]); }, { passive: true });
    fila.addEventListener("keydown", (ev) => {
      if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
      ev.preventDefault();
      tocado = true;
      const teniaFoco = document.activeElement !== fila && fila.contains(document.activeElement);
      ir(indice() + (ev.key === "ArrowLeft" ? -1 : 1));
      if (teniaFoco) fila.focus({ preventScroll: true });   // el botón enfocado se quedó en el cartel anterior
    });
    pie.addEventListener("click", (ev) => {
      const boton = ev.target.closest("button");
      if (!boton) return;
      tocado = true;
      if (boton.dataset.paso) ir(indice() + Number(boton.dataset.paso));
      else ir(visibles().findIndex((c) => c.dataset.cartel === boton.dataset.ir));
    });
    // Al girar el teléfono o cambiar el ancho, el cartel de ahora se queda en su lugar.
    let ancho = fila.clientWidth;
    if (typeof ResizeObserver === "function") new ResizeObserver(() => { if (fila.clientWidth !== ancho) { ancho = fila.clientWidth; ir(indice(), false); } }).observe(fila);
    return {
      // Se llama cada vez que cambian los carteles: sin al menos dos, las pestañas no hacen falta (el renglón queda apartado para que nada brinque).
      actualizar() {
        const lista = visibles();
        for (const p of pestanas) p.hidden = !lista.some((c) => c.dataset.cartel === p.dataset.ir);
        pie.classList.toggle("una", lista.length < 2);
        const aqui = (tocado && lista.find((c) => c.dataset.cartel === clave)) || lista[0];
        if (aqui) ir(lista.indexOf(aqui), false);
      },
      inicio: () => ir(0),
      cargarSiguiente: () => cargarFotos(visibles()[indice() + 1]),
    };
  }

  const Vitrina = { elegirDuo, repartir, promoDeFila, partirOferta, pintarPromos, ponerPiezas, cargarFotos, carrusel };
  if (typeof module !== "undefined") module.exports = Vitrina;
  else globalThis.Vitrina = Vitrina;
})();
