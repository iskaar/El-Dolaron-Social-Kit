(() => {
  // Hub /enlaces (Issue #1006): anaquel con lo más nuevo, estado de las 3 tiendas, compartir y QR.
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

  // El anaquel: lo más nuevo con recorte. Hoy -> esta semana -> lo más reciente; si no hay nada, se oculta y la página queda completa.
  const anaquel = document.getElementById("anaquel");
  const lista = anaquel.querySelector(".anaquel-lista");
  const EN_ANAQUEL = 7;
  const el = (tag, clase, texto) => Object.assign(document.createElement(tag), { className: clase || "", ...(texto === undefined ? {} : { textContent: texto }) });

  async function pedirPiezas(consulta) {
    const r = await fetch(`${apiBase(location.search)}/api/catalogo?${consulta}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return [];
    const nombres = new Set();
    return ((await r.json())?.piezas || []).filter((p) => p && https(p.recorte) && p.precio > 0 && !nombres.has(p.nombre) && nombres.add(p.nombre));
  }

  async function pintarAnaquel() {
    let fila = [];
    for (const consulta of ["recorte=1&dias=1", "recorte=1&dias=7", "recorte=1"]) {
      try { fila = await pedirPiezas(consulta); } catch {}
      if (fila.length >= EN_ANAQUEL) break;
    }
    const agregar = () => {
      const p = fila.shift();
      if (!p) return;
      const li = el("li");
      const a = el("a", "anaquel-pieza");
      a.href = `/?pieza=${encodeURIComponent(p.codigo)}`;
      a.dataset.ev = "vitrina_pieza";
      const img = el("img");
      img.alt = "";
      img.decoding = "async";
      // Los recortes traen 24 px de aire abajo: se bajan para que la pieza se apoye en el anaquel.
      img.addEventListener("load", () => { img.style.translate = `0 ${(2400 / img.naturalHeight).toFixed(2)}%`; li.classList.add("is-puesta"); });
      img.addEventListener("error", () => { li.remove(); agregar(); if (!lista.firstElementChild) anaquel.hidden = true; });
      const foto = el("span", "anaquel-foto");
      foto.append(img);
      const rotulo = el("span", "anaquel-rotulo");
      rotulo.append(el("b", "etiqueta", fmtPrecio(p.precio)), el("span", "anaquel-nombre", p.nombre === "Ropa" ? "Ropa americana" : p.nombre));
      a.append(foto, rotulo);
      li.append(a);
      lista.append(li);
      img.src = p.recorte;
    };
    for (let i = 0; i < EN_ANAQUEL; i++) agregar();
    anaquel.hidden = !lista.firstElementChild;
  }
  pintarAnaquel();

  // Abierto o cerrado, con la hora de San Luis Potosí. Horas por día, de domingo a sábado; null = cerrado.
  const HORARIOS = {
    soledad: Array(7).fill([11, 20]),
    romero: [null, ...Array(6).fill([9, 19])],
    salk: [[10, 15], ...Array(6).fill([10, 20])],
  };
  // Navidad y Año Nuevo 2026 (Isaac, 22/12/2026): null = las 3 cerradas; la tienda que no aparece abre en su horario normal. Misma línea que catalogo.js.
  const HORARIO_ESPECIAL = { "2026-12-24": { soledad: [12, 21], salk: [11, 19] }, "2026-12-25": null, "2026-12-31": { soledad: [12, 21], salk: [11, 19] }, "2027-01-01": null };
  // Otros años, esos días no se afirma si abren hasta tener el dato (#1034).
  const FESTIVOS_SIN_HORARIO = ["12-24", "12-25", "12-31", "01-01"];
  const horaTexto = (h) => `${h % 12 || 12}:00 ${h < 12 ? "a" : "p"}. m.`;
  function pintarEstados() {
    const partes = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Mexico_City", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", hour12: false })
      .formatToParts(new Date()).map((p) => [p.type, p.value]));
    const fecha = `${partes.year}-${partes.month}-${partes.day}`, especial = HORARIO_ESPECIAL[fecha];
    if (fecha <= "2027-01-01") for (const nodo of document.querySelectorAll("[data-fiestas]")) {
      const [abre, cierra] = HORARIO_ESPECIAL["2026-12-24"][nodo.dataset.fiestas] || HORARIOS[nodo.dataset.fiestas][4];
      nodo.textContent = `24 y 31 de diciembre: ${horaTexto(abre)} a ${horaTexto(cierra)} Cerrado el 25 de diciembre y el 1 de enero.`;
      nodo.hidden = false;
    }
    if (especial === undefined && FESTIVOS_SIN_HORARIO.includes(fecha.slice(5))) return;
    const dia = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(partes.weekday);
    const hora = Number(partes.hour) % 24;
    for (const nodo of document.querySelectorAll("[data-estado]")) {
      const hoy = especial === null ? null : especial?.[nodo.dataset.estado] || HORARIOS[nodo.dataset.estado][dia];
      const abierta = Boolean(hoy) && hora >= hoy[0] && hora < hoy[1];
      nodo.textContent = abierta ? `Abierto ahora, cierra ${horaTexto(hoy[1])}` : "Cerrado ahora";
      nodo.classList.toggle("cerrada", !abierta);
      nodo.hidden = false;
    }
  }
  try { pintarEstados(); } catch {}

  // Compartir, copiar el enlace y ver el QR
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
