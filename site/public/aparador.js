(() => {
  // Aparador dinámico de portada (Issue #1008): dos carriles verticales en CSS puro (cinta horizontal en celular)
  // alimentados con piezas reales del catálogo. Si falla la red o hay pocas piezas, queda la pila semanal como respaldo.
  const API = "https://dolarones.eldolaron.com";
  const META = 12;
  const MINIMO = 6;
  const PAGINAS = 2;

  function precio(centavos) {
    const cents = Number(centavos) || 0;
    return new Intl.NumberFormat("es-MX", {
      style: "currency", currency: "MXN",
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2,
    }).format(cents / 100);
  }

  function porcentajeAhorro(p) {
    if (!p || !(p.precio_lista > p.precio)) return 0;
    return Math.round(((p.precio_lista - p.precio) / p.precio_lista) * 100);
  }

  function apiBase(search) {
    try {
      const url = new URL(new URLSearchParams(search).get("api"));
      if (/^https?:$/.test(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return url.origin;
    } catch {}
    return API;
  }

  const esHttp = (u) => /^https?:\/\//.test(u || "");
  const el = (tag, clase, texto) => {
    const n = document.createElement(tag);
    if (clase) n.className = clase;
    if (texto !== undefined) n.textContent = texto;
    return n;
  };

  function armarCarriles(piezas) {
    const unicas = [];
    const vistos = new Set();
    for (const p of Array.isArray(piezas) ? piezas : []) {
      if (!p || !p.codigo || vistos.has(p.codigo) || !esHttp(p.foto)) continue;
      vistos.add(p.codigo);
      unicas.push(p);
      if (unicas.length >= META) break;
    }
    const mitad = Math.ceil(unicas.length / 2);
    return [unicas.slice(0, mitad), unicas.slice(mitad)];
  }

  async function traerPiezas(base, signal) {
    const lista = [];
    const vistos = new Set();
    const agregar = (arr) => {
      for (const p of Array.isArray(arr) ? arr : []) {
        if (!p || !p.codigo || vistos.has(p.codigo) || !esHttp(p.foto)) continue;
        vistos.add(p.codigo);
        lista.push(p);
      }
    };
    let despues = null;
    for (let i = 0; i < PAGINAS && lista.length < META; i++) {
      const params = new URLSearchParams({ recorte: "1" });
      if (despues) params.set("despues", despues);
      const r = await fetch(`${base}/api/catalogo?${params}`, { signal, headers: { accept: "application/json" } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      agregar((d && d.piezas || []).filter((p) => esHttp(p.recorte) || esHttp(p.foto)));
      if (!d || !d.hay_mas || !d.siguiente) break;
      despues = d.siguiente;
    }
    // Si hubo pocos recortes, completa con piezas normales del catálogo para no dejar el aparador vacío.
    if (lista.length < MINIMO) {
      const r = await fetch(`${base}/api/catalogo`, { signal, headers: { accept: "application/json" } });
      if (r.ok) {
        const d = await r.json();
        agregar(d && d.piezas);
      }
    }
    return lista.slice(0, META);
  }

  function crearTarjeta(p, esClon, prioridad) {
    const btn = el("button", "float-card");
    btn.type = "button";
    btn.setAttribute("aria-label", `Ver ${p.nombre}, ${precio(p.precio)}`);
    if (esClon) {
      btn.setAttribute("aria-hidden", "true");
      btn.tabIndex = -1;
    }
    const thumb = el("span", `float-thumb${esHttp(p.recorte) ? " con-recorte" : ""}`);
    const img = new Image();
    img.alt = "";
    img.loading = prioridad ? "eager" : "lazy";
    img.decoding = "async";
    img.addEventListener("error", () => {
      if (esHttp(p.recorte) && img.src === p.recorte && esHttp(p.foto)) {
        thumb.classList.remove("con-recorte");
        img.src = p.foto;
      }
    });
    img.src = esHttp(p.recorte) ? p.recorte : p.foto;
    thumb.append(img);
    const pct = porcentajeAhorro(p);
    if (pct >= 10) thumb.append(el("span", "save-badge", `-${pct}%`));

    const marca = p.marca || "";
    const nombre = p.nombre === "Ropa" ? "Ropa americana" : p.nombre;
    const priceRow = el("span", "float-price-row");
    const price = el("span", "float-price", precio(p.precio));
    if (p.precio_lista > p.precio) {
      const s = el("s", "", precio(p.precio_lista));
      price.append(" ", s);
    }
    priceRow.append(price);

    btn.append(thumb);
    if (marca) btn.append(el("span", "float-brand", marca));
    btn.append(el("span", "float-name", nombre), priceRow);
    btn.addEventListener("click", () => {
      document.dispatchEvent(new CustomEvent("dolaron:ver-pieza", { detail: { pieza: p, disparador: btn, img } }));
    });
    return btn;
  }

  async function arrancar() {
    if (typeof document === "undefined" || typeof fetch !== "function") return null;
    const stage = document.getElementById("showcase-stage");
    const track1 = document.getElementById("lane-track-1");
    const track2 = document.getElementById("lane-track-2");
    if (!stage || !track1 || !track2) return null;

    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(), 15000);
    const piezas = await traerPiezas(apiBase(location.search), control.signal).finally(() => clearTimeout(reloj));
    if (piezas.length < MINIMO) return null;

    const [carril1, carril2] = armarCarriles(piezas);
    const sinMovimiento = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

    const poblar = (track, items) => {
      const nodos = items.map((p, i) => crearTarjeta(p, false, i < 3));
      if (!sinMovimiento) nodos.push(...items.map((p) => crearTarjeta(p, true, false)));
      track.replaceChildren(...nodos);
    };
    poblar(track1, carril1);
    poblar(track2, carril2);

    const pauseBtn = document.getElementById("toggle-motion");
    const prevBtn = document.getElementById("showcase-prev");
    const nextBtn = document.getElementById("showcase-next");
    const laneUp = document.getElementById("lane-up");
    const laneDown = document.getElementById("lane-down");
    let pausadoManual = false;
    let tocando = false;
    let resumeTimer = 0;

    const esMovil = () => typeof matchMedia === "function" && matchMedia("(max-width: 960px)").matches;
    const marcarPausa = (pausado) => {
      pausadoManual = pausado;
      if (pauseBtn) {
        pauseBtn.setAttribute("aria-pressed", String(pausado));
        pauseBtn.textContent = pausado ? "▶ Reanudar" : "❚❚ Pausar";
      }
    };

    if (pauseBtn) {
      pauseBtn.hidden = sinMovimiento;
      pauseBtn.addEventListener("click", () => {
        const pausado = stage.classList.toggle("paused");
        if (!pausado) stage.classList.remove("manual");
        marcarPausa(pausado);
      });
    }

    const pausarTemporal = (ms = 4000) => {
      tocando = true;
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => { tocando = false; }, ms);
    };

    const mover = (dir) => {
      pausarTemporal(5000);
      if (esMovil() && laneUp && typeof laneUp.scrollBy === "function") {
        laneUp.scrollBy({ left: dir * 190, behavior: sinMovimiento ? "auto" : "smooth" });
      } else if (laneUp && typeof laneUp.scrollBy === "function") {
        stage.classList.add("manual");
        laneUp.scrollBy({ top: dir * 210, behavior: sinMovimiento ? "auto" : "smooth" });
        if (laneDown && typeof laneDown.scrollBy === "function") {
          laneDown.scrollBy({ top: dir * 210, behavior: sinMovimiento ? "auto" : "smooth" });
        }
      }
    };
    if (prevBtn) prevBtn.addEventListener("click", () => mover(-1));
    if (nextBtn) nextBtn.addEventListener("click", () => mover(1));

    // En celular el carrusel es 100 % manipulable con el dedo: el auto-scroll suave cede de inmediato al toque o arrastre.
    if (laneUp && typeof laneUp.addEventListener === "function") {
      laneUp.addEventListener("touchstart", () => { tocando = true; clearTimeout(resumeTimer); }, { passive: true });
      laneUp.addEventListener("touchend", () => pausarTemporal(4000), { passive: true });
      laneUp.addEventListener("pointerdown", () => { tocando = true; clearTimeout(resumeTimer); }, { passive: true });
      laneUp.addEventListener("pointerup", () => pausarTemporal(4000), { passive: true });
      laneUp.addEventListener("wheel", () => {
        if (!esMovil()) stage.classList.add("manual");
        pausarTemporal(4500);
      }, { passive: true });

      if (!sinMovimiento && typeof requestAnimationFrame === "function") {
        let fraccion = 0;
        const avanzar = () => {
          if (esMovil() && !pausadoManual && !tocando && laneUp.scrollWidth > laneUp.clientWidth) {
            fraccion += 0.45;
            if (fraccion >= 1) {
              const paso = Math.floor(fraccion);
              fraccion -= paso;
              laneUp.scrollLeft += paso;
              const mitad = laneUp.scrollWidth / 2;
              if (mitad > 0 && laneUp.scrollLeft >= mitad) laneUp.scrollLeft -= mitad;
            }
          }
          requestAnimationFrame(avanzar);
        };
        requestAnimationFrame(avanzar);
      }
    }

    stage.classList.add("listo");
    const fallback = stage.querySelector(".showcase-fallback");
    if (fallback) fallback.hidden = true;

    // Comparte las piezas ya cargadas con catalogo.js para poblar las miniaturas de pasillos sin pedirlas de nuevo.
    if (typeof document.dispatchEvent === "function" && typeof CustomEvent === "function") {
      document.dispatchEvent(new CustomEvent("dolaron:piezas-cargadas", { detail: { piezas } }));
    }
    return { piezas, carril1, carril2, stage };
  }

  const hecho = arrancar().catch(() => null);
  if (typeof module !== "undefined") module.exports = { precio, porcentajeAhorro, apiBase, armarCarriles, hecho };
})();
