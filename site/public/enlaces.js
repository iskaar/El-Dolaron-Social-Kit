(() => {
  // Hub /enlaces (Issue #1006): vitrina 3D conectada a D1 (/api/catalogo) con cascada
  // (hoy -> esta semana -> más reciente -> respaldo local) y tarjeta interactiva de las 3 tiendas.
  const API_DEFAULT = "https://dolarones.eldolaron.com";
  const SHARE_URL = "https://eldolaron.com/enlaces";

  function apiBase(search) {
    try {
      const url = new URL(new URLSearchParams(search).get("api"));
      if (/^https?:$/.test(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return url.origin;
    } catch {}
    return API_DEFAULT;
  }

  // Medición de clics (Issue #1024): id fijo del botón (data-ev) + utm de llegada saneados. Sin cookies ni almacenamiento ni identificadores;
  // text/plain evita la consulta previa de CORS y sendBeacon no frena la navegación. Si falla o no hay red, el botón funciona igual.
  const utm = Object.fromEntries(["utm_source", "utm_campaign", "utm_content"].map((k) => [k,
    (new URLSearchParams(location.search).get(k) || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40)]));
  function medir(boton) {
    try {
      const url = `${apiBase(location.search)}/api/catalogo/evento`;
      const cuerpo = JSON.stringify({ evento: "enlace_clic", boton, ...utm });
      if (!(navigator.sendBeacon && navigator.sendBeacon(url, cuerpo))) fetch(url, { method: "POST", body: cuerpo, keepalive: true }).catch(() => {});
    } catch {}
  }
  document.addEventListener("click", (e) => {
    const b = e.target instanceof Element && e.target.closest("[data-ev]");
    if (b) medir(b.dataset.ev);
  });

  const fmtPrecio = (centavos) => new Intl.NumberFormat("es-MX", {
    style: "currency", currency: "MXN",
    minimumFractionDigits: centavos % 100 === 0 ? 0 : 2, maximumFractionDigits: 2,
  }).format((Number(centavos) || 0) / 100);

  const https = (u) => /^https:\/\//.test(u || "");
  const mod = (n, m) => ((n % m) + m) % m;
  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // =====================================================================
  // 1. VITRINA 3D EN VIVO — NOVEDADES DEL DÍA
  // =====================================================================
  const arena = document.getElementById("showcase-arena");
  const deckViewport = document.getElementById("deck-viewport");
  const dotsWrap = document.getElementById("deck-dots");
  const activeMeta = document.getElementById("active-meta");
  const activeKicker = document.getElementById("active-kicker");
  const activeTitle = document.getElementById("active-title");
  const arenaSource = document.getElementById("arena-source");
  const liveBadgeText = document.getElementById("live-badge-text");
  const fallbackPila = document.getElementById("fallback-pila");

  let items = [];
  let slideNodes = [];
  let dotNodes = [];
  let current = 0;
  let autoTimer = null;
  let paused = false;

  function buildDeck(list, badgeLabel, sourceLabel) {
    items = list.slice(0, 8);
    if (!items.length) return;
    if (fallbackPila) fallbackPila.hidden = true;
    deckViewport.querySelectorAll(".slide-3d").forEach((n) => n.remove());
    dotsWrap.innerHTML = "";
    slideNodes = [];
    dotNodes = [];

    if (badgeLabel && liveBadgeText) liveBadgeText.textContent = badgeLabel;
    if (sourceLabel && arenaSource) arenaSource.textContent = sourceLabel;

    items.forEach((p, idx) => {
      const slide = document.createElement("div");
      slide.className = "slide-3d";
      slide.dataset.index = String(idx);

      const wrap = document.createElement("div");
      wrap.className = "cutout-wrap";

      const img = document.createElement("img");
      img.className = "cutout-img";
      img.src = p.recorte || p.foto || "assets/pila-640.webp";
      img.alt = p.nombre || "Producto de El Dolarón";
      img.loading = idx < 3 ? "eager" : "lazy";
      img.draggable = false;
      img.onerror = () => {
        if (img.src !== p.foto && https(p.foto)) {
          img.src = p.foto;
          img.classList.add("is-photo");
        } else {
          img.src = "assets/pila-640.webp";
        }
      };

      const tag = document.createElement("div");
      tag.className = "price-tag-3d";
      const strong = document.createElement("strong");
      strong.textContent = fmtPrecio(p.precio);
      tag.append(strong);
      if (p.precio_lista > p.precio) {
        const s = document.createElement("s");
        s.textContent = `Antes ${fmtPrecio(p.precio_lista)}`;
        tag.append(s);
      }
      wrap.append(img, tag);

      const pct = p.precio_lista > p.precio ? Math.round((1 - p.precio / p.precio_lista) * 100) : 0;
      if (p.ultima === true) {
        const stamp = document.createElement("div");
        stamp.className = "off-stamp";
        stamp.textContent = pct >= 20 ? `-${pct}%` : "¡Última!";
        wrap.append(stamp);
      } else if (pct >= 15) {
        const stamp = document.createElement("div");
        stamp.className = "off-stamp";
        stamp.textContent = `-${pct}%`;
        wrap.append(stamp);
      }

      slide.append(wrap);
      slide.addEventListener("click", () => {
        if (idx === current) {
          medir("vitrina_pieza");
          window.location.href = `/?pieza=${encodeURIComponent(p.codigo)}`;
        } else {
          goTo(idx);
        }
      });

      deckViewport.append(slide);
      slideNodes.push(slide);

      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "deck-dot";
      dot.setAttribute("aria-label", `Ver novedad ${idx + 1}: ${p.nombre}`);
      dot.addEventListener("click", () => goTo(idx));
      dotsWrap.append(dot);
      dotNodes.push(dot);
    });

    current = 0;
    paintDeck();
    startAuto();
  }

  function paintDeck() {
    const len = items.length;
    if (!len) return;
    slideNodes.forEach((node, idx) => {
      const d = mod(idx - current, len);
      let pos = "hidden";
      if (d === 0) pos = "center";
      else if (d === 1) pos = "right";
      else if (d === len - 1) pos = "left";
      else if (d === 2) pos = "far-right";
      else if (d === len - 2) pos = "far-left";
      node.dataset.pos = pos;
    });
    dotNodes.forEach((d, idx) => d.setAttribute("aria-current", String(idx === current)));

    const p = items[current];
    const parts = [];
    if (p.marca) parts.push(p.marca);
    if (Array.isArray(p.tiendas) && p.tiendas.length) parts.push(`En ${p.tiendas.join(" · ")}`);
    else parts.push("Disponible hoy");
    activeKicker.textContent = parts.join(" · ");
    activeTitle.textContent = p.nombre;
    activeMeta.href = `/?pieza=${encodeURIComponent(p.codigo)}`;
  }

  function goTo(idx) {
    if (!items.length) return;
    current = mod(idx, items.length);
    paintDeck();
    restartAuto();
  }
  function startAuto() {
    if (prefersReduced || autoTimer || items.length < 2) return;
    autoTimer = setInterval(() => {
      if (!paused) {
        current = mod(current + 1, items.length);
        paintDeck();
      }
    }, 3500);
  }
  function restartAuto() {
    if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
    startAuto();
  }

  document.getElementById("deck-prev")?.addEventListener("click", (e) => { e.stopPropagation(); goTo(current - 1); });
  document.getElementById("deck-next")?.addEventListener("click", (e) => { e.stopPropagation(); goTo(current + 1); });

  // Deslizar táctil en celular
  let swipeX = null, swipeY = null;
  deckViewport?.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    swipeX = e.clientX; swipeY = e.clientY; paused = true;
  });
  deckViewport?.addEventListener("pointerup", (e) => {
    paused = false;
    if (swipeX === null) return;
    const dx = e.clientX - swipeX, dy = e.clientY - swipeY;
    swipeX = swipeY = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      goTo(current + (dx < 0 ? 1 : -1));
    }
  });
  deckViewport?.addEventListener("pointercancel", () => { swipeX = swipeY = null; paused = false; });

  // Parallax 3D con puntero en escritorio
  if (arena && !prefersReduced && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    arena.addEventListener("pointerenter", () => { paused = true; });
    arena.addEventListener("pointermove", (e) => {
      const r = arena.getBoundingClientRect();
      const nx = ((e.clientX - r.left) / r.width - 0.5) * 2;
      const ny = ((e.clientY - r.top) / r.height - 0.5) * 2;
      arena.style.setProperty("--mx", nx.toFixed(2));
      arena.style.setProperty("--my", ny.toFixed(2));
      const active = slideNodes[current];
      if (active) {
        active.style.setProperty("--ry", `${(nx * 16).toFixed(1)}deg`);
        active.style.setProperty("--rx", `${(-ny * 12).toFixed(1)}deg`);
      }
    });
    arena.addEventListener("pointerleave", () => {
      paused = false;
      arena.style.setProperty("--mx", "0");
      arena.style.setProperty("--my", "0");
      slideNodes.forEach((n) => { n.style.removeProperty("--ry"); n.style.removeProperty("--rx"); });
    });
  }

  async function pedirCatalogo(base, query) {
    const r = await fetch(`${base}/api/catalogo?${query}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return [];
    const d = await r.json();
    return (Array.isArray(d?.piezas) ? d.piezas : []).filter((p) => p && https(p.recorte) && p.precio > 0);
  }

  async function cargarNovedades() {
    const base = apiBase(location.search);
    // Cascada: últimas 24 h -> últimos 7 días -> más recientes con recorte -> respaldo local pila.json
    const intentos = [
      { query: "recorte=1&dias=1", badge: "Novedades hoy", source: "Subido hoy · Desliza" },
      { query: "recorte=1&dias=7", badge: "Esta semana", source: "Recién llegado · Desliza" },
      { query: "recorte=1", badge: "Catálogo en vivo", source: "En tienda hoy · Desliza" },
    ];
    for (const paso of intentos) {
      try {
        const piezas = await pedirCatalogo(base, paso.query);
        if (piezas.length >= 3) {
          // Prioriza piezas con marca o descuento visible manteniendo frescura
          const ordenadas = [...piezas].sort((a, b) => {
            const score = (x) => (x.precio_lista > x.precio ? 2 : 0) + (x.marca ? 1 : 0);
            return score(b) - score(a);
          });
          buildDeck(ordenadas, paso.badge, paso.source);
          return;
        }
      } catch {}
    }
    // Respaldo local sin API: usa pila.json para mostrar al menos el título del catálogo
    try {
      const r = await fetch("assets/pila.json", { headers: { accept: "application/json" } });
      if (r.ok) {
        const d = await r.json();
        const primera = d?.piezas?.[0];
        if (primera) {
          activeKicker.textContent = "Catálogo en vivo · Cambia todos los días";
          activeTitle.textContent = `${primera.nombre} y más piezas en tienda`;
        }
      }
    } catch {}
  }
  cargarNovedades();

  // =====================================================================
  // 2. 3 TIENDAS: MAPA REAL + FACHADA REAL + MAPA INTERACTIVO + STREET VIEW
  // =====================================================================
  function getSlpNow() {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Mexico_City", weekday: "short", hour: "numeric", minute: "numeric", hour12: false,
    }).formatToParts(new Date());
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return { day: dayMap[map.weekday] ?? 1, mins: parseInt(map.hour, 10) * 60 + parseInt(map.minute, 10) };
  }

  const STORES = {
    soledad: {
      zone: "Centro de Soledad",
      address: "Jardín Hidalgo 129",
      ref: "Frente al jardín, entre Farmacia Salumax y Coppel.",
      hoursMain: "Todos los días · 11:00 a. m. a 8:00 p. m.",
      hoursSub: "Lunes a domingo",
      isOpen: ({ mins }) => mins >= 11 * 60 && mins < 20 * 60,
      mapImg: "assets/mapa-soledad.webp",
      mapAlt: "Mapa de El Dolarón Soledad en Jardín Hidalgo 129",
      facadeImg: "assets/fachada-soledad.webp",
      facadeAlt: "Fachada real de El Dolarón Soledad en Jardín Hidalgo 129",
      pinLabel: "El Dolarón · Jardín Hidalgo 129",
      pinX: "48%",
      pinY: "51%",
      embedQuery: "El Dolarón, Jardín Hidalgo 129, Soledad de Graciano Sánchez, S.L.P.",
      streetView: "https://www.google.com/maps/place/El+Dolar%C3%B3n/@22.1869192,-100.9366987,17z",
      maps: "https://www.google.com/maps/dir/?api=1&destination=Jard%C3%ADn%20Hidalgo%20129%2C%20Zona%20Centro%2C%20Soledad%20de%20Graciano%20S%C3%A1nchez%2C%20San%20Luis%20Potos%C3%AD%2C%2078430",
      group: "https://eldolaron.com/general",
    },
    romero: {
      zone: "Col. Independencia · S.L.P.",
      address: "Prol. Coronel Romero 515-A",
      ref: "Frente a Ciudad Judicial, a una cuadra del Mercado San Luis 400.",
      hoursMain: "Lunes a sábado · 9:00 a. m. a 7:00 p. m.",
      hoursSub: "Domingos cerrado",
      isOpen: ({ day, mins }) => day >= 1 && day <= 6 && mins >= 9 * 60 && mins < 19 * 60,
      mapImg: "assets/mapa-romero.webp",
      mapAlt: "Mapa de El Dolarón Coronel Romero 515-A frente a Ciudad Judicial",
      facadeImg: "assets/fachada-romero.webp",
      facadeAlt: "Vista exterior de Prol. Coronel Romero 515-A en Col. Independencia",
      pinLabel: "El Dolarón · Cnel. Romero 515-A",
      pinX: "52.5%",
      pinY: "54%",
      embedQuery: "Prol. Coronel Romero 515, Independencia, 78330 San Luis Potosí, S.L.P.",
      streetView: "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=22.1390978,-100.9830423&heading=99&pitch=0",
      maps: "https://www.google.com/maps/dir/?api=1&destination=Prol.+Coronel+Romero+515-A%2C+Col.+Independencia%2C+San+Luis+Potos%C3%AD%2C+S.L.P.",
      group: "https://chat.whatsapp.com/JL3BmCeiTG605owdTL2IHQ",
    },
    salk: {
      zone: "Col. Progreso · S.L.P.",
      address: "Av. Salk 1010",
      ref: "Esquina con La Place, junto a la Primaria Carlos A. Carrillo y frente a la Parroquia Ntra. Sra. de la Paz.",
      hoursMain: "Lunes a sábado · 10:00 a. m. a 8:00 p. m.",
      hoursSub: "Domingos · 10:00 a. m. a 3:00 p. m.",
      isOpen: ({ day, mins }) => (day === 0 ? mins >= 10 * 60 && mins < 15 * 60 : mins >= 10 * 60 && mins < 20 * 60),
      mapImg: "assets/mapa-salk.webp",
      mapAlt: "Mapa de El Dolarón Av. Salk 1010 esquina con La Place",
      facadeImg: "assets/fachada-salk.webp",
      facadeAlt: "Vista exterior de Av. Salk 1010 esquina con La Place",
      pinLabel: "El Dolarón · Av. Salk 1010",
      pinX: "43%",
      pinY: "43%",
      embedQuery: "Av Salk 1010, Progreso, 78370 San Luis Potosí, S.L.P.",
      streetView: "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=22.1272264,-100.9514048&heading=221&pitch=0",
      maps: "https://www.google.com/maps/dir/?api=1&destination=Av.+Salk+1010%2C+Col.+Progreso%2C+San+Luis+Potos%C3%AD%2C+S.L.P.",
      group: "https://chat.whatsapp.com/JhnVd8oEChs99rUptOUdLJ",
    },
  };

  const panel = document.getElementById("panel-store");
  const elImg = document.getElementById("store-visual-img");
  const elPinAnchor = document.getElementById("map-pin-anchor");
  const elPinLabel = document.getElementById("map-pin-label");
  const elCredit = document.getElementById("visual-credit");
  const elIframe = document.getElementById("store-visual-iframe");
  const elStreetView = document.getElementById("store-streetview-link");
  const modeBtns = document.querySelectorAll("[data-visual-mode]");
  const elZone = document.getElementById("store-zone");
  const elAddr = document.getElementById("store-address");
  const elRef = document.getElementById("store-ref");
  const elHMain = document.getElementById("store-hours-main");
  const elHSub = document.getElementById("store-hours-sub");
  const elOpen = document.getElementById("store-open-now");
  const elMaps = document.getElementById("store-maps-link");
  const elGroup = document.getElementById("store-group-link");
  const tabs = document.querySelectorAll(".store-tab");

  let activeStoreKey = "soledad";
  let activeVisualMode = "map";

  function applyVisualMode(mode) {
    activeVisualMode = mode;
    modeBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.visualMode === mode)));
    const s = STORES[activeStoreKey];
    if (!s) return;

    if (mode === "live") {
      elIframe.src = `https://maps.google.com/maps?q=${encodeURIComponent(s.embedQuery)}&t=&z=17&ie=UTF8&iwloc=&output=embed`;
      elIframe.hidden = false;
      elPinAnchor.hidden = true;
      elCredit.hidden = true;
      return;
    }

    elIframe.hidden = true;
    elIframe.removeAttribute("src");

    if (mode === "facade") {
      elImg.src = s.facadeImg;
      elImg.alt = s.facadeAlt;
      elImg.classList.remove("is-map");
      elPinAnchor.hidden = true;
      elCredit.textContent = activeStoreKey === "soledad" ? "Foto real · Fachada" : "Referencia Street View";
      elCredit.hidden = false;
    } else {
      elImg.src = s.mapImg;
      elImg.alt = s.mapAlt;
      elImg.classList.add("is-map");
      elPinAnchor.style.left = s.pinX;
      elPinAnchor.style.top = s.pinY;
      elPinLabel.textContent = s.pinLabel;
      elPinAnchor.hidden = false;
      elCredit.textContent = "© OpenStreetMap";
      elCredit.hidden = false;
    }
  }
  modeBtns.forEach((b) => b.addEventListener("click", () => applyVisualMode(b.dataset.visualMode)));

  function renderStore(key) {
    const s = STORES[key];
    if (!s) return;
    activeStoreKey = key;
    tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.store === key)));
    panel.setAttribute("aria-labelledby", `tab-${key}`);
    panel.style.animation = "none";
    void panel.offsetWidth;
    panel.style.animation = "";

    elStreetView.href = s.streetView;
    elStreetView.dataset.ev = `calle_${key}`;
    elMaps.dataset.ev = `llegar_${key}`;
    elGroup.dataset.ev = `tienda_grupo_${key}`;
    elZone.textContent = s.zone;
    elAddr.textContent = s.address;
    elRef.textContent = s.ref;
    elHMain.textContent = s.hoursMain;
    elHSub.textContent = s.hoursSub;
    try {
      const open = s.isOpen(getSlpNow());
      elOpen.textContent = open ? "● Abierto ahora" : "● Cerrado ahora";
      elOpen.classList.toggle("closed", !open);
    } catch {
      elOpen.textContent = "";
    }
    elMaps.href = s.maps;
    elGroup.href = s.group;
    applyVisualMode(activeVisualMode);
  }
  tabs.forEach((t) => t.addEventListener("click", () => renderStore(t.dataset.store)));
  renderStore("soledad");

  // =====================================================================
  // 3. COMPARTIR / COPIAR ENLACE + MODAL QR
  // =====================================================================
  const toast = document.getElementById("toast");
  let toastTimer;
  function showToast(msg) {
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2200);
  }

  document.getElementById("btn-share")?.addEventListener("click", async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: "El Dolarón · Enlaces y 3 tiendas",
          text: "Catálogo en vivo, grupos de WhatsApp, Mis Dolarones y ubicaciones de El Dolarón en S.L.P.",
          url: SHARE_URL,
        });
        return;
      } catch {}
    }
    try {
      await navigator.clipboard.writeText(SHARE_URL);
      showToast("Enlace copiado: eldolaron.com/enlaces");
    } catch {
      showToast(SHARE_URL);
    }
  });

  const qrDialog = document.getElementById("qr-dialog");
  document.getElementById("btn-qr")?.addEventListener("click", () => qrDialog?.showModal());
  document.getElementById("qr-close")?.addEventListener("click", () => qrDialog?.close());
  qrDialog?.addEventListener("click", (e) => { if (e.target === qrDialog) qrDialog.close(); });
})();
