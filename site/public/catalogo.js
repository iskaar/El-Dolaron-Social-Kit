(() => {
  const WHATSAPP = "https://wa.me/524445437754";
  const API = "https://dolarones.eldolaron.com";
  // Copia de app/public/categorias.js: el sitio no importa código de otras carpetas.
  const CATEGORIAS = [
    ["", "Todo"], ["ropa", "Ropa y calzado"], ["accesorios", "Bolsas y accesorios"],
    ["belleza", "Belleza y cuidado personal"], ["hogar", "Hogar y cocina"],
    ["jardin", "Jardín y exteriores"], ["electronica", "Electrónica"], ["juguetes", "Juguetes"],
    ["mascotas", "Mascotas"], ["papeleria", "Papelería y libros"], ["despensa", "Despensa"],
    ["deportes", "Deportes"], ["otros", "Otros"],
  ];

  // Deslizar horizontal sobre la foto (#690, igual que el portal #688): +1 = siguiente (dedo hacia la izquierda), -1 = anterior, 0 = no fue un deslizar.
  // Pide 60 px y que el gesto sea claramente horizontal para no robar el scroll vertical de la ficha.
  function pasoDeslizar(dx, dy, umbral = 60) {
    if (Math.abs(dx) < umbral || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
    return dx < 0 ? 1 : -1;
  }

  // Los precios llegan en centavos MXN enteros.
  function precio(centavos) {
    const cents = Number(centavos) || 0;
    return new Intl.NumberFormat("es-MX", {
      style: "currency", currency: "MXN",
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2,
    }).format(cents / 100);
  }

  // ?api= solo sirve para desarrollo: únicamente acepta http(s) hacia esta misma máquina.
  function apiBase(search) {
    try {
      const url = new URL(new URLSearchParams(search).get("api"));
      if (/^https?:$/.test(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return url.origin;
    } catch {}
    return API;
  }

  // Issue #590: ?pieza=ED-000123 (mismo formato que CODIGO en app/src/catalogo.ts); lo malformado se ignora.
  function codigoDePieza(search) {
    const valor = (new URLSearchParams(search).get("pieza") || "").trim();
    return /^ED-\d{1,10}$/i.test(valor) ? valor.toUpperCase() : "";
  }

  // Filtros del catálogo (Issue #672). COPIA DELIBERADA en app/public/catalogo-ficha.js: cambia los dos lados.
  // Bandas de precio en centavos: [parámetro de la API, valor, rótulo]. «Hasta» es inclusivo; «$200 o más» es precio_min.
  const BANDAS = [
    ["precio_max", 5000, "Hasta $50"], ["precio_max", 8000, "Hasta $80"], ["precio_max", 10000, "Hasta $100"],
    ["precio_max", 15000, "Hasta $150"], ["precio_min", 20000, "$200 o más"],
  ];
  const DIAS_NUEVO = 7;   // «Llegó esta semana»
  const TALLA_MAX = 30;   // mismo tope que la API
  // Para quién es la prenda (#1204): solo con `categoria=ropa` y una API que clasifica (`clasifica_ropa`).
  const PARA = [["mujer", "Mujer"], ["hombre", "Hombre"], ["nina", "Niña"], ["nino", "Niño"], ["bebe", "Bebé"]];
  const PARAMS_FILTRO = ["categoria", "calzado", "para", "talla", "precio_min", "precio_max", "dias"];
  // Filtros que la API no tiene (#1306): por tienda, «a mitad de precio o menos» y «última pieza». Van en la URL de la página, nunca en la consulta;
  // `cargar` revisa el catálogo página por página y se queda con las que cumplen.
  const PARAMS_LOCALES = ["tienda", "mitad", "ultima"];
  // En pantalla, «Niño 6 años» se lee «6 años» (ya se eligió para quién); a la API va completa.
  const tallaCorta = (t) => t.replace(/^Niño /, "");

  // Estado de los filtros desde la URL (?categoria=&calzado=&para=&talla=&precio_max=&dias=); lo desconocido o malformado se ignora.
  function filtrosDeUrl(search) {
    const u = new URLSearchParams(search);
    const categoria = u.get("categoria") || "";
    const para = categoria === "ropa" ? u.get("para") : "";
    return {
      categoria: CATEGORIAS.some(([clave]) => clave === categoria) ? categoria : "",
      calzado: categoria === "ropa" && u.get("calzado") === "1",   // sin él, `ropa` es «Ropa»
      para: PARA.some(([clave]) => clave === para) ? para : "",
      talla: (u.get("talla") || "").trim().replace(/\s+/g, " ").slice(0, TALLA_MAX),
      banda: BANDAS.findIndex(([k, v]) => u.get(k) === String(v)),   // -1 = ninguna
      dias: u.get("dias") === String(DIAS_NUEVO),
    };
  }
  function localesDeUrl(search) {
    const u = new URLSearchParams(search);
    const tienda = u.get("tienda");
    return { tienda: Object.values(CLAVE_TIENDA).includes(tienda) ? tienda : "", mitad: u.get("mitad") === "1", ultima: u.get("ultima") === "1" };
  }
  // Precio de lista de al menos el doble del precio.
  const aMitad = (p) => p.precio > 0 && p.precio_lista >= 2 * p.precio;
  const cumpleLocales = (p, f) => (!f.tienda || (p.tiendas || []).some((t) => CLAVE_TIENDA[t] === f.tienda)) && (!f.mitad || aMitad(p)) && (!f.ultima || p.ultima === true);

  // Los mismos nombres sirven para la URL de la página y para la consulta a la API.
  function paramsDeFiltros(elegido) {
    const p = new URLSearchParams();
    if (elegido.categoria) p.set("categoria", elegido.categoria);
    if (elegido.calzado) p.set("calzado", "1");
    if (elegido.para) p.set("para", elegido.para);
    if (elegido.talla) p.set("talla", elegido.talla);
    if (elegido.banda >= 0) p.set(BANDAS[elegido.banda][0], String(BANDAS[elegido.banda][1]));
    if (elegido.dias) p.set("dias", String(DIAS_NUEVO));
    return p;
  }
  // La búsqueda de la página con los filtros puestos: conserva ?pieza=, ?api= y cualquier otro parámetro.
  function busquedaConFiltros(search, elegido) {
    const u = new URLSearchParams(search);
    for (const k of [...PARAMS_FILTRO, ...PARAMS_LOCALES]) u.delete(k);
    for (const [k, v] of paramsDeFiltros(elegido)) u.set(k, v);
    if (elegido.tienda) u.set("tienda", elegido.tienda);
    if (elegido.mitad) u.set("mitad", "1");
    if (elegido.ultima) u.set("ultima", "1");
    const s = u.toString();
    return s ? `?${s}` : "";
  }

  // Apartado y envío (Issue #645). Copia de app/public/venta.js (ANTICIPO_ENVIO, ENVIO_COSTO, ENVIO_GRATIS_DESDE):
  // el sitio no importa de app/. Si allá cambian, cámbialas aquí y en los textos de la ficha.
  const APARTADO = 100_00;
  const ENVIO_COSTO = 99_00;
  const ENVIO_GRATIS_DESDE = 1000_00;
  const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

  // Reloj de la tienda (SLP, UTC-6 fijo): se lee con los métodos getUTC*.
  const enTienda = (instante) => new Date(new Date(instante).getTime() - 6 * 3_600_000);

  // Navidad y Año Nuevo 2026 (Isaac, 22/12/2026): null = las 3 cerradas; la tienda que no aparece abre en su horario normal. Misma línea que enlaces.js.
  const HORARIO_ESPECIAL = { "2026-12-24": { soledad: [12, 21], salk: [11, 19] }, "2026-12-25": null, "2026-12-31": { soledad: [12, 21], salk: [11, 19] }, "2027-01-01": null };
  // Otros años, esos días no se afirma si abren hasta tener el dato (#1034).
  const FESTIVOS_SIN_HORARIO = ["12-24", "12-25", "12-31", "01-01"];
  const masDias = (local, n) => new Date(local.getTime() + n * 86_400_000);
  // [abre, cierra] de esa tienda ese día; null = cerrada; undefined = festivo sin horario confirmado.
  function horarioDelDia(clave, local) {
    const iso = local.toISOString().slice(0, 10), normal = SUCURSALES[clave].horario[local.getUTCDay()];
    if (iso in HORARIO_ESPECIAL) return HORARIO_ESPECIAL[iso] && (HORARIO_ESPECIAL[iso][clave] || normal);
    return FESTIVOS_SIN_HORARIO.includes(iso.slice(5)) ? undefined : normal;
  }
  // Los días de fiesta, para decirlos junto al horario de siempre; "" cuando ya pasaron.
  const enFiestas = (ahora = Date.now()) => enTienda(ahora).toISOString().slice(0, 10) <= "2027-01-01";
  function avisoFiestas(clave, ahora) {
    const [abre, cierra] = horarioDelDia(clave, new Date("2026-12-24T00:00:00Z"));
    return enFiestas(ahora) ? `24 y 31 de diciembre: ${horaTexto(abre)} a ${horaTexto(cierra)} Cerrado el 25 de diciembre y el 1 de enero.` : "";
  }

  // Una promo de la portada (#1200) vale del día `desde` (opcional) al día `hasta` inclusive; sin `hasta` bien escrito no se muestra.
  const DIA = /^\d{4}-\d{2}-\d{2}$/;
  function promoVigente(desde, hasta, ahora = Date.now()) {
    const hoy = enTienda(ahora).toISOString().slice(0, 10);
    return DIA.test(hasta || "") && hoy <= hasta && (!desde || (DIA.test(desde) && hoy >= desde));
  }

  // Copia de viernesDeEnvio (app/public/venta.js): viernes en fecha de tienda; el jueves a las 20:00 ya pasó el corte. UTC-6 fijo.
  // El viernes que la tienda cierra no hay salida: se pasa al siguiente.
  const SIN_SALIDA = ["2026-12-25", "2027-01-01"];
  function viernesDeEnvio(instante) {
    const local = enTienda(instante);
    const dia = local.getUTCDay();
    let dias = (5 - dia + 7) % 7;
    if (dia === 5 || (dia === 4 && local.getUTCHours() >= 20)) dias += 7;
    local.setUTCDate(local.getUTCDate() + dias);
    while (SIN_SALIDA.includes(local.toISOString().slice(0, 10))) local.setUTCDate(local.getUTCDate() + 7);
    return local.toISOString().slice(0, 10);
  }
  // «2026-11-06» → «6 de noviembre»
  const fechaCorta = (iso) => { const [, m, d] = iso.split("-"); return `${Number(d)} de ${MESES[Number(m) - 1]}`; };

  // «Cómo se compra», en la ficha y en el carrito: lo que se paga hoy y lo que falta. El apartado es de $100 por pedido, o el total si cuesta menos.
  const pagoDeHoy = (centavos) => Math.min(centavos, APARTADO);
  function lineaApartado(pieza) {
    return pieza.precio <= APARTADO ? "Se paga completa al apartar." : `Te quedan ${precio(pieza.precio - APARTADO)} por pagar. Te la guardamos 7 días.`;
  }

  // Lo que gana un socio (app/public/venta.js, dolaronesGanados): 10 D por cada $100 completos.
  const dolaronesDe = (centavos) => Math.floor(Math.max(0, centavos) / 100_00) * 10;
  const lineaDolarones = (centavos, que) => dolaronesDe(centavos)
    ? `Con ${que} ganas ${dolaronesDe(centavos).toLocaleString("es-MX")} Dolarones como socio`
    : "Suma $100 en tu compra y ganas 10 Dolarones como socio";

  // Entrega estimada (Isaac, 22/12/2026): donde ya está, se recoge; en otra tienda llega en 24 horas desde la compra; por envío, el viernes.
  // Si a las 24 horas esa tienda no abre, se dice el siguiente día que abre.
  const CLAVE_TIENDA = { "Soledad": "soledad", "Coronel Romero": "romero", "Avenida Salk": "salk" };
  const TIENDAS = Object.keys(CLAVE_TIENDA);
  function llegaATienda(clave, ahora) {
    let dias = 1;
    while (!horarioDelDia(clave, masDias(enTienda(ahora), dias))) dias++;
    const dia = masDias(enTienda(ahora), dias);
    return dias === 1 ? "En 24 horas desde tu compra" : `Desde el ${DIAS_SEMANA[dia.getUTCDay()]} ${fechaCorta(dia.toISOString().slice(0, 10))}`;
  }
  function entregas(pieza, ahora = Date.now()) {
    const aqui = TIENDAS.filter((t) => (pieza.tiendas || []).includes(t));
    const otras = aqui.length ? TIENDAS.filter((t) => !aqui.includes(t)) : [];
    const llegadas = new Map();   // «cuándo» → tiendas: las que coinciden van en un solo renglón
    for (const t of otras) { const cuando = llegaATienda(CLAVE_TIENDA[t], ahora); llegadas.set(cuando, [...(llegadas.get(cuando) || []), t]); }
    return [
      [aqui.length ? `Recoger en ${aqui.join(" o ")}` : "Recoger donde está la pieza", "Ya está en la tienda"],
      ...(aqui.length ? [...llegadas].map(([cuando, t]) => [`Recoger en ${t.join(" o ")}`, cuando]) : [["Recoger en otra tienda", llegaATienda("soledad", ahora)]]),
      ["Envío nacional", `Sale el viernes ${fechaCorta(viernesDeEnvio(ahora))}. ${precio(ENVIO_COSTO)}, gratis desde ${precio(ENVIO_GRATIS_DESDE)}`],
    ];
  }

  // Horario por día (0 = domingo): [abre, cierra] en horas de tienda (SLP, UTC-6 fijo); sin par, cerrado ese día.
  const DIAS_SEMANA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const horaTexto = (h) => `${h % 12 || 12}:00 ${h < 12 ? "a. m." : "p. m."}`;
  // null = festivo sin horario confirmado: no se pinta el estado.
  function estadoSucursal(clave, ahora = Date.now()) {
    const local = enTienda(ahora);
    const dia = local.getUTCDay(), hora = local.getUTCHours();
    const hoy = horarioDelDia(clave, local);
    if (hoy === undefined) return null;
    if (hoy && hora >= hoy[0] && hora < hoy[1]) return { abierta: true, texto: `Abierto ahora · cierra ${horaTexto(hoy[1])}` };
    for (let i = 0; i <= 7; i++) {
      const par = horarioDelDia(clave, masDias(local, i));
      if (par === undefined) break;   // la próxima apertura cae en festivo sin dato: tampoco se promete
      if (!par || (i === 0 && hora >= par[0])) continue;
      const cuando = i === 0 ? "hoy" : i === 1 ? "mañana" : `el ${DIAS_SEMANA[(dia + i) % 7]}`;
      return { abierta: false, texto: `Cerrado · abre ${cuando} a las ${horaTexto(par[0])}` };
    }
    return { abierta: false, texto: "Cerrado ahora" };
  }
  const SUCURSALES = {
    soledad: {
      name: "Soledad · Jardín Hidalgo 129", logo: "El Dolarón Soledad",
      addr: "Zona Centro, Soledad de Graciano Sánchez, San Luis Potosí, C.P. 78430",
      ref: "Frente al jardín, entre Farmacia Salumax y Coppel.",
      hours: "Todos los días · 11:00 a. m. a 8:00 p. m.",
      img: "assets/fachada-soledad.webp", foto: true,   // foto propia de la fachada; Salk sigue con la placa del logo
      maps: "https://www.google.com/maps/dir/?api=1&destination=Jard%C3%ADn%20Hidalgo%20129%2C%20Zona%20Centro%2C%20Soledad%20de%20Graciano%20S%C3%A1nchez%2C%20San%20Luis%20Potos%C3%AD%2C%2078430",
      wa: "https://eldolaron.com/general",
      horario: Array(7).fill([11, 20]),
    },
    romero: {
      name: "Prol. Coronel Romero 515-A", logo: "El Dolarón Coronel",
      addr: "Col. Independencia, San Luis Potosí, S.L.P.",
      ref: "Frente a Ciudad Judicial, a una cuadra del Mercado San Luis 400.",
      hours: "Lunes a sábado · 9:00 a. m. a 7:00 p. m. (Domingos cerrado)",
      img: "assets/fachada-romero.webp", foto: true,
      maps: "https://www.google.com/maps/dir/?api=1&destination=Prol.+Coronel+Romero+515-A%2C+Col.+Independencia%2C+San+Luis+Potos%C3%AD%2C+S.L.P.",
      wa: "https://chat.whatsapp.com/JL3BmCeiTG605owdTL2IHQ",
      horario: [null, ...Array(6).fill([9, 19])],
    },
    salk: {
      name: "Av. Salk 1010", logo: "El Dolarón Salk",
      addr: "Col. Progreso, San Luis Potosí, S.L.P.",
      ref: "Esquina con La Place, junto a la Primaria Carlos A. Carrillo y frente a la Parroquia Ntra. Sra. de la Paz.",
      hours: "Lunes a sábado · 10:00 a. m. a 8:00 p. m. · Dom 10:00 a. m. a 3:00 p. m.",
      img: "assets/sucursal-salk.webp",
      maps: "https://www.google.com/maps/dir/?api=1&destination=Av.+Salk+1010%2C+Col.+Progreso%2C+San+Luis+Potos%C3%AD%2C+S.L.P.",
      wa: "https://chat.whatsapp.com/JhnVd8oEChs99rUptOUdLJ",
      horario: [[10, 15], ...Array(6).fill([10, 20])],
    },
  };

  // «¿Dudas? Pregunta por WhatsApp» (docs/UX-COMPRA.md §4, #681): un solo mensaje corto; el equipo pregunta recoger o envío en el chat.
  const enlaceLoQuiero = (pieza) => `${WHATSAPP}?text=${encodeURIComponent(`Quiero producto ${pieza.codigo}`)}`;

  // Carrito (Issue #681, C2 de #643). COPIA DELIBERADA de app/public/carrito.js (el sitio no importa de app/): misma clave, mismo tope
  // de 10 piezas, mismos códigos ED-… y misma revisión contra GET /api/catalogo?codigo=. tools/check_site_catalogo.cjs vigila que sigan iguales.
  // ponytail: el carrito vive en el localStorage de ESTE navegador, sin cuenta ni sincronía entre dispositivos y aparte del del portal;
  // «Comprar ya» y «Comprar o apartar» pasan las piezas al portal por la URL (o, con el interruptor de #1316, abren la hoja de compra
  // aquí mismo); en los dos casos el servidor revisa todo de nuevo (precio, existencia y sesión).
  const TOPE_CARRITO = 10;
  const CLAVE_CARRITO = "carrito-dolaron";
  const PORTAL = "https://dolarones.eldolaron.com";
  const CODIGO = /^ED-\d{1,10}$/;
  // Códigos válidos, en mayúsculas, sin repetir (son piezas únicas) y hasta el tope.
  const codigosValidos = (lista) => [...new Set((Array.isArray(lista) ? lista : []).map((c) => String(c == null ? "" : c).trim().toUpperCase()).filter((c) => CODIGO.test(c)))].slice(0, TOPE_CARRITO);
  // { lista, estado: 'agregado' | 'ya_estaba' | 'lleno' }
  function agregarCodigo(lista, codigo) {
    if (lista.includes(codigo)) return { lista, estado: "ya_estaba" };
    if (lista.length >= TOPE_CARRITO) return { lista, estado: "lleno" };
    return { lista: [...lista, codigo], estado: "agregado" };
  }
  // El portal lee ?carrito=ED-1,ED-2, lo suma a su carrito y abre el resumen de esas piezas (con registro si no hay sesión).
  const urlPortal = (codigos) => `${PORTAL}/?carrito=${codigosValidos(codigos).join(",")}`;
  // Revisa cada código contra el catálogo público: disponible, vendida (el catálogo ya no la trae) o fallo de red.
  async function piezasDe(codigos, base, pedir = (url) => fetch(url, { cache: "no-store", headers: { accept: "application/json" } })) {
    const lecturas = await Promise.all(codigos.map(async (codigo) => {
      try {
        const r = await pedir(`${base}/api/catalogo?codigo=${encodeURIComponent(codigo)}`);
        if (!r.ok) return { codigo, fallo: true };
        const pieza = ((await r.json()).piezas || []).find((x) => x.codigo === codigo);
        return pieza ? { codigo, pieza } : { codigo, vendida: true };
      } catch { return { codigo, fallo: true }; }
    }));
    return { disponibles: lecturas.filter((l) => l.pieza).map((l) => l.pieza), vendidas: lecturas.filter((l) => l.vendida).map((l) => l.codigo),
      fallaron: lecturas.filter((l) => l.fallo).map((l) => l.codigo) };
  }

  const textoPiezas = (n) => `${n.toLocaleString("es-MX")} ${n === 1 ? "pieza" : "piezas"}`;

  // Mezcla para el carrusel y el arranque de la rejilla: una pieza por departamento y vuelta a empezar, para que se vea qué vende la tienda.
  // Dentro de cada uno van antes las que traen marca y precio de lista; sin nombres repetidos.
  function surtido(piezas) {
    const nombres = new Set();
    const departamentos = new Map();
    for (const p of Array.isArray(piezas) ? piezas : []) {
      if (!/^https?:\/\//.test(p.recorte || "") || nombres.has(p.nombre)) continue;
      nombres.add(p.nombre);
      if (!departamentos.has(p.categoria)) departamentos.set(p.categoria, []);
      departamentos.get(p.categoria).push(p);
    }
    const peso = (p) => Number(Boolean(p.marca)) + Number(p.precio_lista > p.precio);
    const filas = [...departamentos.values()].map((f) => f.sort((a, b) => peso(b) - peso(a)));
    const mezcla = [];
    for (let i = 0; filas.some((f) => f[i]); i++) for (const f of filas) if (f[i]) mezcla.push(f[i]);
    return mezcla;
  }

  if (typeof module !== "undefined") module.exports = { surtido, textoPiezas, precio, apiBase, codigoDePieza, viernesDeEnvio, fechaCorta, lineaApartado, lineaDolarones, avisoFiestas, entregas, enlaceLoQuiero, BANDAS, filtrosDeUrl, localesDeUrl, aMitad, cumpleLocales, paramsDeFiltros, busquedaConFiltros, pasoDeslizar,
    TOPE_CARRITO, CLAVE_CARRITO, codigosValidos, agregarCodigo, urlPortal, piezasDe, estadoSucursal, SUCURSALES, promoVigente };

  // Los precios con su precio de lista tachado, igual en tarjetas y visor.
  // #891: tarjeta de características. COPIA DELIBERADA de dibujarTarjetaDatos y partirNombre (app/public/vender.js): cambia los dos lados.
  function partirDato(ctx, texto, anchoMax, lineasMax) {
    const cabe = (t) => ctx.measureText(t).width <= anchoMax;
    const recortar = (t) => {
      if (cabe(t)) return t;
      let corto = t;
      while (corto && !cabe(`${corto}…`)) corto = corto.slice(0, -1);
      return `${corto.trimEnd()}…`;
    };
    let resto = String(texto).replace(/\s+/g, " ").trim();
    const lineas = [];
    while (resto && lineas.length < lineasMax) {
      if (lineas.length === lineasMax - 1 || cabe(resto)) { lineas.push(recortar(resto)); break; }
      let corte = resto.length;
      while (corte > 1 && !cabe(resto.slice(0, corte))) corte--;
      const espacio = resto.lastIndexOf(" ", corte);
      const fin = espacio > 0 ? espacio : corte;
      lineas.push(resto.slice(0, fin).trimEnd());
      resto = resto.slice(fin).trimStart();
    }
    return lineas;
  }
  function dibujarTarjetaDatos(canvas, foto, logo, datos) {
    const LADO = 1080, CORTE = 520, MARGEN = 44, VINETA = 36;
    canvas.width = canvas.height = LADO;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, LADO, LADO);
    ctx.fillStyle = "#16366B";
    ctx.fillRect(CORTE, 0, LADO - CORTE, LADO);
    ctx.imageSmoothingQuality = "high";
    const cabe = Math.min((CORTE - 40) / foto.naturalWidth, (LADO - 300) / foto.naturalHeight);
    const ancho = foto.naturalWidth * cabe, alto = foto.naturalHeight * cabe;
    ctx.drawImage(foto, (CORTE - ancho) / 2, (LADO - alto) / 2, ancho, alto);
    ctx.drawImage(logo, 28, LADO - 28 - 240 * logo.naturalHeight / logo.naturalWidth, 240, 240 * logo.naturalHeight / logo.naturalWidth);
    // La letra se achica hasta que los datos caben enteros.
    let letra = 46, bloques, total;
    do {
      letra -= 2;
      ctx.font = `700 ${letra}px system-ui, sans-serif`;
      bloques = datos.map((dato) => partirDato(ctx, dato, LADO - CORTE - 2 * MARGEN - VINETA, 5));
      total = bloques.reduce((suma, b) => suma + b.length * letra * 1.25, 0) + (bloques.length - 1) * letra;
    } while (total > LADO - 2 * MARGEN && letra > 24);
    ctx.textBaseline = "top";
    let y = (LADO - total) / 2;
    for (const lineas of bloques) {
      ctx.fillStyle = "#FFD447";
      ctx.fillRect(CORTE + MARGEN, y + letra * 0.3, letra * 0.4, letra * 0.4);
      ctx.fillStyle = "#fff";
      for (const linea of lineas) { ctx.fillText(linea, CORTE + MARGEN + VINETA, y); y += letra * 1.25; }
      y += letra;
    }
    return canvas;
  }
  const cargarImagen = (src) => new Promise((ok, no) => {
    const img = new Image();
    img.crossOrigin = "anonymous";   // la portada viene del portal: sin esto el lienzo no se puede leer
    img.onload = () => ok(img);
    img.onerror = no;
    img.src = src;
  });

  function pintarPrecio(nodo, pieza) {
    const etiqueta = document.createElement("strong");
    etiqueta.className = "etiqueta";
    etiqueta.textContent = precio(pieza.precio);
    nodo.replaceChildren(etiqueta);
    if (pieza.precio_lista > pieza.precio) {
      const lista = document.createElement("s");
      const aviso = document.createElement("span");
      aviso.className = "sr-only";
      aviso.textContent = "Precio de lista ";
      lista.append(aviso, precio(pieza.precio_lista));
      nodo.append(lista);
    }
  }

  // Piezas de las dos listas (Issue #648): sello «¡Última pieza!», línea «Disponible» y botón «Lo quiero».
  // El botón de la tarjeta abre la ficha; WhatsApp se abre desde la ficha.
  function crearSello() {
    const sello = document.createElement("span");
    sello.className = "wanted-stamp";
    sello.setAttribute("aria-hidden", "true");
    sello.textContent = "¡Última pieza!";
    return sello;
  }
  function crearBadgeAhorro(pieza, grande) {
    if (!pieza || !(pieza.precio_lista > pieza.precio)) return null;
    const pct = Math.round(((pieza.precio_lista - pieza.precio) / pieza.precio_lista) * 100);
    if (pct < 10) return null;
    const badge = document.createElement("span");
    badge.className = grande ? "save-badge save-badge-lg" : "save-badge";
    badge.textContent = `-${pct}%`;
    return badge;
  }
  function lineaDisponible(pieza) {
    const linea = document.createElement("p");
    linea.className = "piece-disp";
    linea.textContent = pieza && Array.isArray(pieza.tiendas) && pieza.tiendas.length ? (pieza.tiendas.length > 2 ? `En las ${pieza.tiendas.length} tiendas` : pieza.tiendas.join(" · ")) : "Disponible";
    return linea;
  }
  function botonQuieroTarjeta(pieza, clase) {
    const boton = document.createElement("button");
    boton.type = "button";
    boton.className = `button button-sweep piece-quiero ${clase}`.trim();
    boton.textContent = "Lo quiero";
    boton.setAttribute("aria-label", `Lo quiero: ${pieza.nombre}${pieza.ultima === true ? ", última pieza" : ""}`);
    return boton;
  }

  // «Los más buscados» (Issue #339): lo de mayor precio que sigue a la venta, en tarjetas como las del catálogo (Issue #630).
  // Si la API falla o trae menos de 3 con foto, la sección se queda oculta.
  async function buscados(seccion) {
    try {
      const response = await fetch(`${apiBase(location.search)}/api/catalogo/destacados?orden=precio`, { headers: { accept: "application/json" } });
      if (!response.ok) return;
      const { piezas } = await response.json();
      const conFoto = (Array.isArray(piezas) ? piezas : []).filter((p) => /^https?:\/\//.test(p.foto || ""));
      if (conFoto.length < 3) return;
      // Un Worker anterior a #339 ignora ?orden=precio y manda los más vendidos sin `ultima`: no son «los más buscados».
      if (!conFoto.every((p) => typeof p.ultima === "boolean")) return;
      const lista = seccion.querySelector(".wanted-grid");
      for (const pieza of conFoto) {
        const li = document.createElement("li");
        const item = document.createElement("article");
        item.className = "wanted-item";
        item.setAttribute("aria-label", pieza.ultima ? `${pieza.nombre}, última pieza` : pieza.nombre);
        // Toda la tarjeta abre la ficha; la foto ya no es un botón aparte.
        const foto = document.createElement("div");
        foto.className = "wanted-photo";
        const img = new Image();
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        // Una foto rota quita su tarjeta; con menos de 3 la sección vuelve a ocultarse.
        if (pieza.recorte) foto.classList.add("con-recorte");
        img.addEventListener("error", () => {
          if (pieza.recorte && img.src === pieza.recorte) { foto.classList.remove("con-recorte"); img.src = pieza.foto; return; }
          li.remove(); if (lista.children.length < 3) seccion.hidden = true;
        });
        img.src = pieza.recorte || pieza.foto;
        foto.append(img);
        const ahorroBadge = crearBadgeAhorro(pieza, true);
        if (ahorroBadge) foto.append(ahorroBadge);
        if (pieza.ultima) foto.append(crearSello());   // lo dice el servidor cuando queda una sola pieza
        const cuerpo = document.createElement("div");
        cuerpo.className = "wanted-body";
        // Marca (lo que vende «calidad americana») o, si no hay, la categoría.
        const rubro = pieza.marca || (CATEGORIAS.find(([k]) => k === pieza.categoria) || [])[1];
        const linea = document.createElement("p");
        linea.className = "piece-brand";
        linea.textContent = rubro && rubro !== "Otros" ? rubro : "";
        const nombre = document.createElement("h3");
        nombre.className = "wanted-name";
        nombre.textContent = pieza.nombre;
        const valor = document.createElement("p");
        valor.className = "wanted-price";
        valor.textContent = precio(pieza.precio);
        if (pieza.precio_lista > pieza.precio) {
          // Precio de lista tachado y el ahorro en pesos, calculado con los mismos centavos que manda la API.
          const antes = document.createElement("span");
          antes.className = "wanted-was";
          const lista = document.createElement("s");
          const aviso = document.createElement("span");
          aviso.className = "sr-only";
          aviso.textContent = "Precio de lista ";
          lista.append(aviso, precio(pieza.precio_lista));
          const ahorro = document.createElement("b");
          ahorro.textContent = `Ahorras ${precio(pieza.precio_lista - pieza.precio)}`;
          antes.append(lista, ahorro);
          valor.append(antes);
        }
        const quiero = botonQuieroTarjeta(pieza, "wanted-ask");
        cuerpo.append(linea, nombre, valor, lineaDisponible(), quiero);
        item.addEventListener("click", () => abrirVisor(pieza, quiero, img));
        item.append(foto, cuerpo);
        li.append(item);
        lista.append(li);
      }
      seccion.hidden = false;
    } catch {}
  }
  const destacados = typeof document !== "undefined" && document.getElementById("buscados");
  if (destacados) buscados(destacados);
  const root = typeof document !== "undefined" && document.getElementById("catalogo");
  if (!root) return;

  const base = apiBase(location.search);
  // Medición de la ficha (Issue #651): solo evento, código de pieza y origen. text/plain evita la consulta previa de CORS; errores en silencio.
  function evento(nombre, codigo) {
    try {
      const url = `${base}/api/catalogo/evento`;
      const cuerpo = JSON.stringify({ evento: nombre, codigo, origen: "sitio" });
      if (!(navigator.sendBeacon && navigator.sendBeacon(url, cuerpo))) fetch(url, { method: "POST", body: cuerpo, keepalive: true }).catch(() => {});
    } catch {}
  }
  const grid = root.querySelector(".catalog-grid");
  const status = root.querySelector(".catalog-status");
  const more = root.querySelector(".catalog-more");
  const fallback = root.querySelector(".catalog-fallback");
  const retry = root.querySelector(".catalog-retry");
  const vacio = root.querySelector(".catalog-empty");
  const searchForm = root.querySelector(".catalog-search");
  const searchInput = root.querySelector(".search-input");
  const clearBtn = root.querySelector(".catalog-clear");
  const filtros = root.querySelector(".catalog-filters");
  const controles = root.querySelector(".controles");
  const tallaBox = root.querySelector(".filter-size");
  const tallaSelect = root.querySelector(".filter-size-select");
  const chipsPara = root.querySelector(".chips-para");
  const tallaFila = root.querySelector(".size-chips");
  const chipsTalla = root.querySelector(".chips-talla");
  const dialog = root.querySelector(".piece-dialog");
  const dialogClose = root.querySelector(".piece-dialog-close");
  const dialogImg = root.querySelector(".piece-dialog-img");
  const dialogTitle = root.querySelector(".piece-dialog-title");
  const dialogMeta = root.querySelector(".piece-dialog-meta");
  const dialogPrice = root.querySelector(".piece-dialog-price");
  const fotoBox = root.querySelector(".piece-dialog-photo");
  const selloUltima = root.querySelector(".piece-dialog-stamp");
  const botonZoom = root.querySelector(".ficha-zoom");
  const pista = root.querySelector(".ficha-pista");
  const otraFoto = root.querySelector(".ficha-otra-foto");
  const entrega = root.querySelector(".ficha-entrega");
  const compra = root.querySelector(".ficha-compra");
  const pagoFicha = root.querySelector(".ficha-apartado");
  const botonComprar = root.querySelector(".ficha-comprar");
  const botonCarrito = root.querySelector(".ficha-carrito");
  const botonDudas = root.querySelector(".ficha-dudas");
  const botonCompartir = root.querySelector(".ficha-compartir");
  const avisoFicha = root.querySelector(".ficha-aviso");
  const botonAnterior = root.querySelector(".ficha-anterior");
  const botonSiguiente = root.querySelector(".ficha-siguiente");
  const contador = root.querySelector(".ficha-contador");
  const fichaScroll = root.querySelector(".piece-dialog-scroll");
  const carritoBoton = root.querySelector(".cart-button");
  const carritoN = root.querySelector(".cart-n");
  const cartDialog = root.querySelector(".cart-dialog");
  const cartTitle = root.querySelector(".cart-title");
  const cartNotice = root.querySelector(".cart-notice");
  const cartEmpty = root.querySelector(".cart-empty");
  const cartList = root.querySelector(".cart-list");
  const cartSummary = root.querySelector(".cart-summary");
  const cartTotal = root.querySelector(".cart-total");
  const cartApartar = root.querySelector(".cart-apartar");
  let actual = null;   // pieza que muestra la ficha
  const cargadas = [];   // [{ pieza, boton }] en el orden de las tarjetas: por aquí se desliza la ficha (#690)
  let total = 0;
  let totalSeguro = true;   // falso mientras un filtro local no termina de revisar el catálogo: no se dice un total que no se sabe
  const elegido = { ...filtrosDeUrl(location.search), ...localesDeUrl(location.search) };   // categoría, talla, banda de precio, «Llegó esta semana» (#672) y los locales (#1306)
  let clasifica = null;   // ¿la API separa ropa, calzado y para quién? (#1204); null hasta la primera respuesta
  let busqueda = "";
  let duo = null;   // las dos piezas del cartel «El dúo» (#1306)
  let deseada = codigoDePieza(location.search);   // pieza a abrir tras la primera carga (#590)
  let focoAnterior = null;
  // Cursor de la última página que SÍ llegó: un fallo reintenta la misma (Issue #241).
  // `pagina` solo por si el sitio se publica antes que la API con cursor: la API nueva lo ignora con `despues`.
  let siguiente = null;
  let proxima = 1;
  let controller = null;
  const TIEMPO = "tiempo";
  let cargado = false;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const porId = (id) => (typeof document !== "undefined" && typeof document.getElementById === "function" ? document.getElementById(id) : null);
  // Icono del sprite de index.html; null donde no se puede crear SVG.
  function icono(nombre, lado = 22, clase = "") {
    if (typeof document.createElementNS !== "function") return null;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    for (const [k, v] of [["width", lado], ["height", lado], ["aria-hidden", "true"], ...(clase ? [["class", clase]] : [])]) svg.setAttribute(k, String(v));
    use.setAttribute("href", `#ico-${nombre}`);
    svg.appendChild(use);
    return svg;
  }
  const conIconos = (nodo, ...hijos) => { nodo.replaceChildren(...hijos.filter(Boolean)); return nodo; };
  const nombreDe = (pieza) => (pieza.nombre === "Ropa" ? "Ropa americana" : pieza.nombre);   // ponytail: la ropa se captura sin nombre propio
  // Una animación corta de una sola vez: la clase se quita al terminar.
  function pulso(nodo, clase) {
    if (!nodo || !nodo.classList || typeof nodo.offsetWidth !== "number") return;
    nodo.classList.remove(clase);
    void nodo.offsetWidth;
    nodo.classList.add(clase);
    nodo.addEventListener("animationend", () => nodo.classList.remove(clase), { once: true });
  }

  // Morph miniatura → visor con View Transitions (Chrome 111+, Safari 18+, Firefox 144+).
  // Sin soporte o con movimiento reducido, el visor abre y cierra de golpe como hasta ahora.
  const conMorph = typeof document.startViewTransition === "function"
    && typeof matchMedia === "function" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  let fotoOrigen = null;   // la <img> de la tarjeta que abrió el visor

  // ---- Ficha: zoom con gestos (Issue #645) ----
  // Doble toque 1× ↔ 2.5×, pellizco entre 1× y 4×, arrastre mueve la foto acercada. Pointer events + transform, sin librería;
  // `touch-action: none` en el contenedor (styles.css) evita que el navegador se quede el gesto o acerque la página (mismo truco que stickers.js, #537).
  const ZOOM_DOBLE = 2.5;
  const ZOOM_MAX = 4;
  const zoom = { s: 1, x: 0, y: 0 };
  const punteros = new Map();   // id → {x, y}
  let pellizco = null;          // {d, s} al empezar con dos dedos
  let toque = null;             // {t, x, y, movido} del dedo que está abajo
  let ultimoToque = null;       // {t, x, y} del toque corto anterior (para el doble)
  const limite = (v, a, b) => Math.min(b, Math.max(a, v));

  function pintarZoom() {
    const r = fotoBox.getBoundingClientRect();
    const mx = (r.width * (zoom.s - 1)) / 2, my = (r.height * (zoom.s - 1)) / 2;
    zoom.x = limite(zoom.x, -mx, mx);
    zoom.y = limite(zoom.y, -my, my);
    dialogImg.style.transform = zoom.s === 1 ? "" : `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})`;
    fotoBox.classList[zoom.s > 1 ? "add" : "remove"]("acercada");
    if (botonZoom) { botonZoom.textContent = zoom.s > 1 ? "Alejar" : "Acercar"; botonZoom.setAttribute("aria-pressed", String(zoom.s > 1)); }
  }
  // Cambia la escala dejando fijo el punto (px, py), medido desde el centro de la foto.
  function acercarEn(nueva, px, py) {
    nueva = limite(nueva, 1, ZOOM_MAX);
    const k = nueva / zoom.s;
    zoom.x = px - (px - zoom.x) * k;
    zoom.y = py - (py - zoom.y) * k;
    zoom.s = nueva;
    if (nueva === 1) { zoom.x = 0; zoom.y = 0; }
    if (nueva > 1 && pista) pista.hidden = true;
    pintarZoom();
  }
  function reiniciarZoom() {
    if (!fotoBox || !dialogImg) return;
    punteros.clear(); pellizco = null; toque = null; ultimoToque = null;
    zoom.s = 1; zoom.x = 0; zoom.y = 0;
    if (pista) pista.hidden = true;
    pintarZoom();
  }
  const centroDe = () => { const r = fotoBox.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const alternarZoom = (x, y) => { const c = centroDe(); acercarEn(zoom.s > 1 ? 1 : ZOOM_DOBLE, x - c.x, y - c.y); };

  if (fotoBox && dialogImg) {
    fotoBox.addEventListener("pointerdown", (e) => {
      if (e.target && e.target.closest && e.target.closest("button")) return;   // el botón Acercar no es parte del gesto
      punteros.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (typeof fotoBox.setPointerCapture === "function") { try { fotoBox.setPointerCapture(e.pointerId); } catch {} }
      if (punteros.size === 1) toque = { t: e.timeStamp, x: e.clientX, y: e.clientY, movido: false };
      else if (punteros.size === 2) {
        const [a, b] = [...punteros.values()];
        pellizco = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: zoom.s };
        if (toque) { toque.movido = true; toque.pellizco = true; }
      }
    });
    fotoBox.addEventListener("pointermove", (e) => {
      const antes = punteros.get(e.pointerId);
      if (!antes) return;
      const nuevo = { x: e.clientX, y: e.clientY };
      if (toque && Math.hypot(nuevo.x - toque.x, nuevo.y - toque.y) > 10) toque.movido = true;
      if (punteros.size === 2 && pellizco) {
        const viejo = [...punteros.values()];
        const m0 = { x: (viejo[0].x + viejo[1].x) / 2, y: (viejo[0].y + viejo[1].y) / 2 };
        punteros.set(e.pointerId, nuevo);
        const [a, b] = [...punteros.values()];
        const m1 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const c = centroDe();
        acercarEn(pellizco.s * (Math.hypot(a.x - b.x, a.y - b.y) / pellizco.d), m1.x - c.x, m1.y - c.y);
        zoom.x += m1.x - m0.x; zoom.y += m1.y - m0.y;
        pintarZoom();
      } else {
        punteros.set(e.pointerId, nuevo);
        if (zoom.s > 1) { zoom.x += nuevo.x - antes.x; zoom.y += nuevo.y - antes.y; pintarZoom(); }
      }
    });
    const soltar = (e) => {
      if (!punteros.delete(e.pointerId)) return;
      pellizco = null;
      if (punteros.size > 0) { if (toque) toque.movido = true; return; }   // quedó un dedo: sigue como arrastre, no cuenta como toque
      if (toque && toque.movido && !toque.pellizco && zoom.s === 1 && e.type === "pointerup") {
        const paso = pasoDeslizar(e.clientX - toque.x, e.clientY - toque.y);
        if (paso) { toque = null; ultimoToque = null; moverFicha(paso); return; }
      }
      const corto = toque && !toque.movido && e.type === "pointerup" && e.timeStamp - toque.t < 300;
      if (!corto) { ultimoToque = null; toque = null; return; }
      if (ultimoToque && e.timeStamp - ultimoToque.t < 300 && Math.hypot(toque.x - ultimoToque.x, toque.y - ultimoToque.y) < 30) {
        ultimoToque = null;
        alternarZoom(toque.x, toque.y);
      } else ultimoToque = { t: e.timeStamp, x: toque.x, y: toque.y };
      toque = null;
    };
    fotoBox.addEventListener("pointerup", soltar);
    fotoBox.addEventListener("pointercancel", soltar);
  }
  // Las dos caras de la foto en la ficha: [foto, cómo se llama en el botón]. Abre con la primera; con una sola, el botón no sale.
  // #513: con imagen oficial primero, el servidor manda además la foto que tomó la tienda. #1306: el recorte abre la ficha, como en la tarjeta,
  // y el botón enseña la foto completa. Para que la ficha vuelva a abrir con la foto completa: FICHA_CON_RECORTE = false.
  const FICHA_CON_RECORTE = true;
  const esFoto = (u) => /^https?:\/\//.test(u || "");
  function fotosDeFicha(pieza) {
    const recorte = FICHA_CON_RECORTE && esFoto(pieza.recorte);
    const primera = recorte ? [pieza.recorte, "Ver recorte"] : [pieza.foto, "Ver foto oficial"];
    const segunda = esFoto(pieza.foto_tienda) ? [pieza.foto_tienda, "Ver foto de la tienda"] : recorte && esFoto(pieza.foto) ? [pieza.foto, "Ver foto completa"] : null;
    return [primera, segunda].filter(Boolean);
  }
  let caraFoto = 0;
  function ponerFoto(cara) {
    const fotos = fotosDeFicha(actual), [src] = fotos[cara] || [];
    caraFoto = cara;
    reiniciarZoom();
    if (src) dialogImg.src = src; else dialogImg.removeAttribute("src");
    if (fotoBox) {
      fotoBox.classList[src && src === actual.recorte ? "add" : "remove"]("con-recorte");
      for (let n = 1; n <= 6; n++) fotoBox.classList[n === tono(actual) ? "add" : "remove"](`tono-${n}`);
      esperarFoto(Boolean(src));
    }
    if (otraFoto) { otraFoto.hidden = fotos.length < 2; if (fotos.length > 1) otraFoto.textContent = fotos[1 - cara][1]; }
  }
  if (otraFoto) otraFoto.addEventListener("click", () => ponerFoto(1 - caraFoto));
  // Sin gestos (teclado, lector de pantalla): el mismo cambio 1× ↔ 2.5× con un botón.
  if (botonZoom) botonZoom.addEventListener("click", () => { const c = centroDe(); alternarZoom(c.x, c.y); });

  // Pista de 3 s la primera vez de la sesión; sin almacenamiento, siempre.
  function mostrarPista() {
    if (!pista) return;
    try { if (sessionStorage.getItem("ficha-pista")) return; sessionStorage.setItem("ficha-pista", "1"); } catch {}
    if (typeof matchMedia === "function" && matchMedia("(pointer: fine)")?.matches) pista.textContent = "Haz doble clic para acercar";
    pista.hidden = false;
    setTimeout(() => { pista.hidden = true; }, 3000);
  }

  // ---- Ficha: «Comprar ya», «Agregar al carrito», «¿Dudas?» (enlace directo a WhatsApp) y Compartir ----
  // Debajo de la descripción, nunca en lugar de la foto. Si no se puede dibujar, no se enseña.
  async function pintarTarjeta(pieza) {
    const tarjeta = root.querySelector(".ficha-tarjeta");
    if (!tarjeta) return;
    tarjeta.hidden = true;
    if (!pieza.caracteristicas) return;
    try {
      const [foto, logo] = await Promise.all([cargarImagen(pieza.tarjeta_foto), cargarImagen("assets/el-dolaron-logo.png")]);
      const lienzo = dibujarTarjetaDatos(document.createElement("canvas"), foto, logo, pieza.caracteristicas);
      if (actual !== pieza) return;   // ya se pasó a otra pieza
      tarjeta.src = lienzo.toDataURL("image/jpeg", 0.85);
      tarjeta.alt = `Características: ${pieza.caracteristicas.join(". ")}.`;
      tarjeta.hidden = false;
    } catch { /* sin portada o sin red: la ficha queda igual */ }
  }

  async function compartir() {
    if (!actual) return;
    evento("compartir", actual.codigo);
    const url = `https://eldolaron.com/?pieza=${encodeURIComponent(actual.codigo)}`;
    try {
      if (navigator.share) { await navigator.share({ title: actual.nombre, text: `${actual.nombre} en El Dolarón`, url }); return; }
    } catch (error) { if (error && error.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(url); avisoFicha.textContent = "Enlace copiado"; }
    catch { avisoFicha.textContent = `Copia este enlace: ${url}`; }
  }
  // «lo_quiero» sigue siendo el evento de «abrió WhatsApp desde la ficha»: la métrica de #651 no cambia de nombre.
  if (botonDudas) botonDudas.addEventListener("click", () => { if (actual) evento("lo_quiero", actual.codigo); });   // el enlace lo abre el navegador
  // ---- Compra con tarjeta sin salir del sitio (#1316) ----
  // compra.js no viaja en la carga inicial: se pide al abrir la ficha o el carrito. `hojaCompra`: undefined = aún no se sabe; null = aquí no se
  // compra (interruptor apagado o no contestó; un fallo se reintenta la siguiente vez) y los enlaces al portal funcionan como siempre.
  let hojaCompra, preparando = null, seccionPorPagar = null;
  const porPagar = () => seccionPorPagar || (seccionPorPagar = import("./pedidos-por-pagar.js").then((m) => m.iniciarPorPagar()).catch(() => { seccionPorPagar = null; }));
  function prepararCompra() {
    if (!preparando) {
      hojaCompra = undefined;
      preparando = import("./compra.js").then((m) => m.preparar({ quitar: quitarDelCarrito, portal: urlPortal, porPagar }))
        .then((c) => (hojaCompra = c), () => { preparando = null; return (hojaCompra = null); });
    }
    return preparando;
  }
  // El href del portal sigue puesto: sin interceptar (sin compra aquí, o Ctrl/Cmd para otra pestaña) el enlace hace lo de siempre.
  function comprarAqui(ev, piezas, origen) {
    if (!ev || !piezas.length || hojaCompra === null || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
    ev.preventDefault();
    if (hojaCompra) { hojaCompra.abrir(piezas, origen); return; }
    const href = urlPortal(piezas.map((p) => p.codigo)), hoja = ev.currentTarget.closest("dialog");
    prepararCompra().then((c) => {
      if (hoja && !hoja.open) return;   // se arrepintió mientras llegaba la respuesta
      if (c) c.abrir(piezas, origen); else location.href = href;
    });
  }
  // «Comprar ya» es un enlace al portal con la pieza en la URL; el evento sale antes de que cambie la página.
  if (botonComprar) botonComprar.addEventListener("click", (ev) => { if (actual) { evento("comprar_ya", actual.codigo); comprarAqui(ev, [actual], "comprar_ya"); } });
  if (botonCompartir) botonCompartir.addEventListener("click", compartir);

  // ---- Carrito: lista de códigos en este navegador, botón «Carrito (n)» y hoja con las piezas ----
  const docAll = (sel) => (typeof document !== "undefined" && typeof document.querySelectorAll === "function" ? [...document.querySelectorAll(sel)] : []);
  let carrito = [];
  try { carrito = codigosValidos(JSON.parse(localStorage.getItem(CLAVE_CARRITO) || "[]")); } catch {}
  function guardarCarrito() {
    try { localStorage.setItem(CLAVE_CARRITO, JSON.stringify(carrito)); } catch {}
    if (carritoN) carritoN.textContent = `Carrito (${carrito.length})`;
    for (const badge of docAll("[data-cart-count]")) {
      badge.textContent = String(carrito.length);
      if (badge.classList.contains("cart-badge")) badge.hidden = !carrito.length;   // el cero no se anuncia
    }
    for (const boton of docAll(".agregar[data-codigo]")) pintarAgregar(boton);
    pintarDuo();
  }
  function pulsarCarrito() {
    for (const badge of docAll("[data-cart-count]")) {
      if (!badge.classList) continue;
      badge.classList.remove("cart-bump");
      void badge.offsetWidth;
      badge.classList.add("cart-bump");
    }
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try { navigator.vibrate(10); } catch {}
    }
  }

  // ---- Agregar desde la tarjeta, con «Deshacer» (#1306). Las reglas son las de siempre (agregarCodigo): sin repetidas y hasta 10 piezas ----
  const precios = new Map();   // código → centavos de lo que ya se vio en esta visita: para el recibo, sin pedir nada
  function pintarAgregar(boton) {
    const dentro = carrito.includes(boton.getAttribute("data-codigo")), antes = boton.getAttribute("data-dentro");
    if (antes === String(dentro)) return;
    boton.setAttribute("data-dentro", String(dentro));
    boton.setAttribute("aria-label", dentro ? `En carrito: ${boton.getAttribute("data-nombre")}. Ver carrito` : `Agregar al carrito: ${boton.getAttribute("data-nombre")}`);
    const nuevo = dentro && antes === "false";
    conIconos(boton, icono(dentro ? "check" : "cart", 19, nuevo ? "trazo" : ""), el("span", "", dentro ? "En carrito" : "Agregar"), nuevo ? icono("rays", 18, "rayos") : null);
  }
  function botonAgregar(pieza) {
    const boton = el("button", "agregar");
    boton.type = "button";
    boton.setAttribute("data-codigo", pieza.codigo);
    boton.setAttribute("data-nombre", nombreDe(pieza));
    precios.set(pieza.codigo, pieza.precio);
    pintarAgregar(boton);
    boton.addEventListener("click", (ev) => {
      if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();   // la tarjeta completa abre la ficha
      agregarPiezas([pieza], boton);
    });
    return boton;
  }
  // Agrega todas o ninguna: medio dúo no es lo que la persona pidió. Lo que ya estaba lleva a ver el carrito.
  function agregarPiezas(piezas, boton) {
    const faltan = piezas.filter((p) => !carrito.includes(p.codigo));
    if (!faltan.length) { abrirCarrito(boton); return; }
    let lista = carrito;
    for (const p of faltan) {
      const r = agregarCodigo(lista, p.codigo);
      if (r.estado === "lleno") { abrirHoja("sheet-lleno", boton); return; }
      lista = r.lista;
    }
    carrito = lista;
    for (const p of faltan) { precios.set(p.codigo, p.precio); evento("carrito_agregar", p.codigo); }
    guardarCarrito();
    pulsarCarrito();
    mostrarRecibo(faltan, boton);
  }
  // El recibo toma el lugar de los accesos de la cabecera: qué se agregó, «Deshacer» y cómo va el carrito.
  const recibo = porId("recibo"), DURA_RECIBO = 5500;
  let recienAgregadas = [], botonRecibo = null, relojRecibo = 0;
  function ocultarRecibo() {
    clearTimeout(relojRecibo);
    if (recibo) recibo.hidden = true;
  }
  function mostrarRecibo(piezas, boton) {
    recienAgregadas = piezas.map((p) => p.codigo);
    botonRecibo = boton || null;
    if (!recibo) return;
    ocultarRecibo();
    const aviso = porId("toast");
    if (aviso) aviso.hidden = true;
    void recibo.offsetWidth;   // si ya estaba a la vista, vuelve a entrar
    porId("recibo-texto").textContent = piezas.length > 1 ? "Agregaste el dúo" : `Agregaste ${precio(piezas[0].precio)}`;
    // El total solo si se sabe el precio de todas; si alguna viene de otra visita, se dice cuántas van.
    porId("recibo-suma").textContent = carrito.every((c) => precios.has(c))
      ? `${carrito.length} · ${precio(carrito.reduce((s, c) => s + precios.get(c), 0))}` : textoPiezas(carrito.length);
    recibo.hidden = false;
    esperarRecibo();
  }
  function esperarRecibo() {
    clearTimeout(relojRecibo);
    relojRecibo = setTimeout(() => {
      if (recibo.matches(":hover, :focus-within")) esperarRecibo(); else ocultarRecibo();   // no se va mientras lo están usando
    }, DURA_RECIBO);
  }
  function deshacer() {
    carrito = carrito.filter((c) => !recienAgregadas.includes(c));   // solo lo último; lo demás del carrito no se toca
    recienAgregadas = [];
    guardarCarrito();
    ocultarRecibo();
    showToast("Cambio deshecho");
    if (botonRecibo && botonRecibo.isConnected && !botonRecibo.closest("[inert]")) botonRecibo.focus({ preventScroll: true });
  }
  if (porId("recibo-deshacer")) porId("recibo-deshacer").addEventListener("click", deshacer);

  guardarCarrito();
  // Quien vuelve de Mercado Pago sin pagar ve sus «Pedidos por pagar» (#1316); sin ninguno guardado no se pide nada.
  try { if (localStorage.getItem("pedidos-por-pagar")) porPagar(); } catch {}
  // Otra pestaña cambió el carrito: esta lo recoge.
  if (typeof addEventListener === "function") addEventListener("storage", (e) => {
    if (e.key !== CLAVE_CARRITO) return;
    try { carrito = codigosValidos(JSON.parse(e.newValue || "[]")); } catch { carrito = []; }
    guardarCarrito();
  });
  // Con la pieza ya en el carrito el botón pasa a «Ver carrito» (como Amazon): un segundo toque no la agrega otra vez.
  function pintarBotonCarrito() {
    const enCarrito = Boolean(actual && carrito.includes(actual.codigo));
    if (botonCarrito) {
      botonCarrito.textContent = enCarrito ? `En tu carrito (${carrito.length}) · Ver carrito` : "Agregar al carrito";
      if (botonCarrito.classList) botonCarrito.classList[enCarrito ? "add" : "remove"]("is-added");
    }
  }
  if (botonCarrito) botonCarrito.addEventListener("click", () => {
    if (!actual) return;
    if (carrito.includes(actual.codigo)) { abrirCarrito(); return; }
    const r = agregarCodigo(carrito, actual.codigo);
    carrito = r.lista;
    guardarCarrito();
    if (r.estado === "agregado") {
      evento("carrito_agregar", actual.codigo);
      pulsarCarrito();
      if (avisoFicha) avisoFicha.textContent = `Agregado al carrito. Llevas ${carrito.length} ${carrito.length === 1 ? "pieza" : "piezas"}.`;
    } else if (r.estado === "lleno" && avisoFicha) avisoFicha.textContent = "Tu carrito está lleno (10 piezas). Aparta lo que llevas y luego sigue con las demás.";
    pintarBotonCarrito();
  });
  let revision = { disponibles: [], vendidas: [], fallaron: [] };
  let generacion = 0;
  function pintarCarrito() {
    const { disponibles, vendidas, fallaron } = revision;
    const suma = disponibles.reduce((s, p) => s + p.precio, 0);
    cartList.replaceChildren(...carrito.map((codigo) => {
      const pieza = disponibles.find((p) => p.codigo === codigo);
      const vendida = vendidas.includes(codigo);
      const fallo = fallaron.includes(codigo);
      const li = el("li", `linea cart-item${vendida ? " vendida" : ""}`);
      const foto = miniatura(pieza);
      const nombre = pieza ? nombreDe(pieza) : codigo;
      if (pieza) precios.set(codigo, pieza.precio);
      const datos = el("div", "cart-data");
      datos.append(el("p", "cart-name", nombre),
        el("p", vendida || fallo ? "cart-price cart-sold" : "cart-price", vendida ? "Se vendió" : fallo ? "No pudimos revisarla" : pieza ? precio(pieza.precio) : ""));
      const quitar = el("button", "cart-remove");
      conIconos(quitar, icono("close", 20));
      quitar.type = "button";
      quitar.setAttribute("aria-label", `Quitar ${nombre} del carrito`);
      quitar.addEventListener("click", () => {
        carrito = carrito.filter((c) => c !== codigo);
        guardarCarrito();
        revision = { disponibles: disponibles.filter((p) => p.codigo !== codigo), vendidas: vendidas.filter((c) => c !== codigo), fallaron: fallaron.filter((c) => c !== codigo) };
        cartNotice.textContent = `Quitaste ${nombre}.`;
        pintarCarrito();
        const siguiente = cartList.querySelector && cartList.querySelector(".cart-remove");
        (siguiente || cartTitle).focus();
        pintarBotonCarrito();
      });
      li.append(foto, datos, quitar);
      return li;
    }));
    cartTitle.textContent = `Tu carrito (${carrito.length})`;
    cartEmpty.hidden = carrito.length > 0;
    cartSummary.hidden = carrito.length === 0;
    cartTotal.textContent = precio(suma);
    const falta = suma - pagoDeHoy(suma);
    const poner = (id, texto) => { const n = porId(id); if (n) n.textContent = texto; };
    poner("cart-apartado", `Para apartar pagas ${precio(pagoDeHoy(suma))}`);
    poner("cart-apartado-nota", `${falta ? `Te quedan ${precio(falta)} por pagar.` : "Es el total de tus piezas."} Guardamos tu pedido 7 días.`);
    // Lo que todavía cabe en $100, con las bandas de precio que ya existen.
    const cabe = porId("cart-cabe"), banda = BANDAS.reduce((mejor, [k, v], i) => (k === "precio_max" && v <= APARTADO - suma ? i : mejor), -1);
    if (cabe) {
      cabe.hidden = !suma || banda < 0 || carrito.length >= TOPE_CARRITO;
      if (!cabe.hidden) {
        poner("cart-cabe-nota", `Con lo que llevas te quedan ${precio(APARTADO - suma)}.`);
        porId("cart-cabe-ver").querySelector("span").textContent = `Ver piezas de ${BANDAS[banda][2].toLowerCase()}`;
        porId("cart-cabe-ver").onclick = () => verDesdeHoja((f) => { f.banda = banda; });
      }
    }
    const gana = document.getElementById("cart-dolarones");
    if (gana) gana.textContent = lineaDolarones(suma, "estas piezas");
    // Barra de progreso de envío nacional gratis ($1,000) si existe en la hoja del carrito.
    const shipText = cartDialog && cartDialog.querySelector ? cartDialog.querySelector(".cart-ship-text") : null;
    const shipFill = cartDialog && cartDialog.querySelector ? cartDialog.querySelector(".cart-ship-fill") : null;
    if (shipFill) shipFill.style.width = `${Math.min(100, Math.round((suma / ENVIO_GRATIS_DESDE) * 100))}%`;
    if (shipText) {
      shipText.textContent = suma === 0
        ? `Envío nacional gratis desde ${precio(ENVIO_GRATIS_DESDE)} (si no, ${precio(ENVIO_COSTO)}).`
        : suma < ENVIO_GRATIS_DESDE
          ? `Te faltan ${precio(ENVIO_GRATIS_DESDE - suma)} para envío nacional gratis.`
          : "¡Tienes envío nacional gratis!";
    }
    // «Comprar o apartar» lleva solo las piezas que siguen disponibles, y no sin haberlas podido revisar.
    const puede = disponibles.length > 0 && fallaron.length === 0;
    cartApartar.hidden = !puede;
    if (puede) cartApartar.href = urlPortal(disponibles.map((p) => p.codigo));
  }
  // Guardados (lista de códigos en localStorage, mismo patrón que el carrito)
  const CLAVE_GUARDADOS = "guardados-dolaron";
  const TOPE_GUARDADOS = 20;
  const guardadosValidos = (lista) => [...new Set((Array.isArray(lista) ? lista : []).map((c) => String(c == null ? "" : c).trim().toUpperCase()).filter((c) => CODIGO.test(c)))].slice(0, TOPE_GUARDADOS);
  let guardados = [];
  try { if (typeof localStorage !== "undefined") guardados = guardadosValidos(JSON.parse(localStorage.getItem(CLAVE_GUARDADOS) || "[]")); } catch {}

  let toastTimer = 0;
  function showToast(msg) {
    const t = porId("toast");
    if (!t) return;
    ocultarRecibo();   // los dos salen arriba
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
  }
  function guardarFavoritos() {
    try { if (typeof localStorage !== "undefined") localStorage.setItem(CLAVE_GUARDADOS, JSON.stringify(guardados)); } catch {}
    syncGuardadosUI();
  }
  function syncGuardadosUI() {
    if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
    for (const n of docAll("[data-saved-count]")) { n.textContent = String(guardados.length); n.hidden = guardados.length === 0; }
    const count = porId("saved-count");
    if (count) count.textContent = String(guardados.length);
    for (const btn of docAll(".save-heart-btn[data-codigo]")) {
      const saved = guardados.includes(btn.getAttribute("data-codigo"));
      if (btn.classList) btn.classList.toggle("is-saved", saved);
      btn.setAttribute("aria-pressed", String(saved));
    }
    const pieceSave = document.getElementById("piece-save-btn");
    if (pieceSave && actual) {
      const saved = guardados.includes(actual.codigo);
      if (pieceSave.classList) pieceSave.classList.toggle("is-saved", saved);
      pieceSave.setAttribute("aria-pressed", String(saved));
      pieceSave.setAttribute("aria-label", saved ? "Quitar de Guardados" : "Guardar pieza");
    }
  }
  function toggleGuardado(codigo, boton) {
    const i = guardados.indexOf(codigo);
    pulso(boton, i >= 0 ? "recien-quitado" : "recien-guardado");
    if (i < 0) for (const b of docAll('.link-guardados, [data-bottom="guardados"]')) pulso(b, "recien-guardado");
    if (i >= 0) { guardados.splice(i, 1); showToast("Quitado de Guardados"); }
    else {
      if (guardados.length >= TOPE_GUARDADOS) { showToast(`Máximo ${TOPE_GUARDADOS} piezas en Guardados`); return; }
      guardados.push(codigo);
      showToast("Agregado a Guardados");
    }
    guardarFavoritos();
  }
  syncGuardadosUI();

  // Foto chica de una pieza en las hojas (carrito, Guardados): el recorte si lo hay.
  function miniatura(pieza) {
    const marco = el("span", "linea-foto");
    const src = pieza && [pieza.recorte, pieza.foto].find((u) => /^https?:\/\//.test(u || ""));
    if (!src) return marco;
    const img = new Image();
    img.alt = ""; img.loading = "lazy"; img.decoding = "async";
    img.addEventListener("error", () => { if (img.src !== pieza.foto && pieza.foto) img.src = pieza.foto; else img.remove(); });
    img.src = src;
    marco.append(img);
    return marco;
  }

  // ---- Hojas: una a la vez. Al pasar de una a otra, el foco vuelve al final a quien abrió la primera ----
  let cartFocoAnterior = null, hojaFocoAnterior = null;
  const origenDe = (nodo) => {
    const dentro = nodo && typeof nodo.closest === "function" ? nodo.closest("dialog") : null;
    return !dentro ? nodo : dentro === dialog ? focoAnterior : dentro === cartDialog ? cartFocoAnterior : hojaFocoAnterior;
  };
  const cerrarOtras = (menos) => { for (const d of docAll("dialog[open]")) if (d !== menos) d.close(); };
  function abrirHoja(id, disparador) {
    const hoja = porId(id);
    if (!hoja || typeof hoja.showModal !== "function") return;
    const origen = origenDe(disparador) || (document.activeElement && typeof document.activeElement.focus === "function" ? document.activeElement : null);
    ocultarRecibo();
    cerrarOtras(hoja);
    hojaFocoAnterior = origen;
    if (!hoja.open) hoja.showModal();
    const cuerpo = hoja.querySelector(".sheet-body");
    if (cuerpo) cuerpo.scrollTop = 0;
    if (typeof document.dispatchEvent === "function" && typeof CustomEvent === "function") document.dispatchEvent(new CustomEvent("dolaron:hoja", { detail: { id } }));
  }

  // Lo que se fue a Mercado Pago o resultó vendido sale del carrito (memoria, localStorage, contadores y la hoja si está abierta).
  function quitarDelCarrito(codigos) {
    const queda = (c) => !codigos.includes(c);
    carrito = carrito.filter(queda);
    revision = { disponibles: revision.disponibles.filter((p) => queda(p.codigo)), vendidas: revision.vendidas.filter(queda), fallaron: revision.fallaron.filter(queda) };
    guardarCarrito();
    if (cartDialog && cartDialog.open) pintarCarrito();
    pintarBotonCarrito();
  }

  async function abrirCarrito(disparador) {
    if (!cartDialog) return;
    prepararCompra();
    const quien = origenDe(disparador);
    ocultarRecibo();
    cerrarOtras(cartDialog);
    cartFocoAnterior = quien && typeof quien.focus === "function"
      ? quien
      : (typeof document !== "undefined" && document.activeElement && typeof document.activeElement.focus === "function" ? document.activeElement : null);
    const mia = ++generacion;
    cartNotice.textContent = "";
    revision = { disponibles: [], vendidas: [], fallaron: [] };
    cartList.replaceChildren();
    cartEmpty.hidden = true;
    cartSummary.hidden = true;
    cartTitle.textContent = `Tu carrito (${carrito.length})`;
    if (typeof cartDialog.showModal === "function") cartDialog.showModal(); else cartDialog.open = true;
    cartTitle.focus();
    if (!carrito.length) { pintarCarrito(); return; }
    cartNotice.textContent = "Revisando que sigan disponibles…";
    const r = await piezasDe(carrito, base);
    if (mia !== generacion || !cartDialog.open) return;
    revision = r;
    pintarCarrito();
    cartNotice.textContent = r.fallaron.length ? "No pudimos revisar todas las piezas. Revisa tu red y vuelve a abrir el carrito."
      : r.vendidas.length ? `${r.vendidas.length === 1 ? "Una pieza ya se vendió" : `${r.vendidas.length} piezas ya se vendieron`}: no ${r.vendidas.length === 1 ? "cuenta" : "cuentan"} en el total.` : "";
  }
  if (cartDialog) {
    if (carritoBoton) carritoBoton.addEventListener("click", () => abrirCarrito(carritoBoton));
    for (const disparador of docAll("[data-open-cart]")) {
      if (disparador !== carritoBoton) disparador.addEventListener("click", () => abrirCarrito(disparador.closest(".recibo") ? botonRecibo || disparador : disparador));   // el recibo se va: el foco vuelve a la tarjeta
    }
    cartApartar.addEventListener("click", (ev) => {
      for (const p of revision.disponibles) evento("carrito_apartar", p.codigo);
      comprarAqui(ev, revision.disponibles, "carrito");
    });
    for (const cerrar of cartDialog.querySelectorAll(".cart-close")) cerrar.addEventListener("click", () => cartDialog.close());
    cartDialog.addEventListener("click", (ev) => { if (ev.target === cartDialog) cartDialog.close(); });
    // Las que ya se vendieron se avisaron una vez: al cerrar salen del carrito.
    cartDialog.addEventListener("close", () => {
      generacion++;
      if (revision.vendidas.length) { carrito = carrito.filter((c) => !revision.vendidas.includes(c)); guardarCarrito(); }
      pintarBotonCarrito();
      if (cartFocoAnterior && typeof cartFocoAnterior.focus === "function") cartFocoAnterior.focus();
      cartFocoAnterior = null;
    });
  }

  // La foto de la ficha espera sobre el marcador y aparece al llegar; si ya estaba lista, sin animación.
  let esperandoFoto = false;
  function fotoLista(animada) {
    if (!esperandoFoto) return;
    esperandoFoto = false;
    fotoBox.classList.remove("is-loading");
    if (animada) fotoBox.classList.add("is-loaded");
  }
  const fotoYaLlego = () => dialogImg.complete && dialogImg.naturalWidth > 0;
  function esperarFoto(hayFoto) {
    fotoBox.classList.remove("is-loaded");
    fotoBox.classList[hayFoto ? "add" : "remove"]("is-loading");
    esperandoFoto = hayFoto;
    if (hayFoto && fotoYaLlego()) fotoLista(false);
  }
  if (dialogImg && fotoBox) {
    dialogImg.addEventListener("load", () => fotoLista(true));
    dialogImg.addEventListener("error", () => {
      if (actual && actual.recorte && actual.foto && dialogImg.src === actual.recorte) { ponerFoto(1); if (otraFoto) otraFoto.hidden = true; return; }   // el recorte no llegó: la foto completa
      fotoLista(false);
    });
  }

  function pintarVisor(pieza) {
    if (dialogTitle) dialogTitle.textContent = pieza.nombre;
    actual = pieza;
    evento("ficha_abierta", pieza.codigo);
    precios.set(pieza.codigo, pieza.precio);
    recordar(pieza);
    reiniciarZoom();
    if (dialogImg) { dialogImg.alt = pieza.nombre; ponerFoto(0); }
    if (dialogMeta) {
      // Marca (o categoría si no hay) · talla · código
      const rubro = pieza.marca || (CATEGORIAS.find(([k]) => k === pieza.categoria) || [])[1];
      dialogMeta.textContent = [rubro && rubro !== "Otros" ? rubro : "", pieza.talla ? `Talla ${pieza.talla}` : "", pieza.codigo].filter(Boolean).join(" · ");
    }
    if (dialogPrice) {
      pintarPrecio(dialogPrice, pieza);
      if (pieza.precio_lista > pieza.precio) {
        const ahorro = document.createElement("b");
        ahorro.textContent = `Ahorras ${precio(pieza.precio_lista - pieza.precio)}`;
        dialogPrice.append(ahorro);
      }
    }
    if (selloUltima) selloUltima.hidden = pieza.ultima !== true;   // lo decide el servidor; sin el campo no se muestra nada
    if (entrega) entrega.replaceChildren(...entregas(pieza).map(([donde, cuando]) => {
      const fila = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = donde; dd.textContent = cuando;
      fila.append(dt, dd);
      return fila;
    }));
    const textoPieza = root.querySelector(".ficha-descripcion");   // #723: solo llega si gerencia la aprobó
    if (textoPieza) { textoPieza.textContent = pieza.descripcion || ""; textoPieza.hidden = !pieza.descripcion; }
    void pintarTarjeta(pieza);
    if (pagoFicha) pagoFicha.textContent = `Para apartar pagas ${precio(pagoDeHoy(pieza.precio))}`;
    if (compra) compra.textContent = lineaApartado(pieza);
    const gana = document.getElementById("piece-dolarones");
    if (gana) gana.textContent = lineaDolarones(pieza.precio, "esta pieza");
    if (avisoFicha) avisoFicha.textContent = "";
    if (botonDudas) botonDudas.href = enlaceLoQuiero(pieza);
    if (botonComprar) botonComprar.href = urlPortal([pieza.codigo]);
    pintarBotonCarrito();
    pintarNav();
    syncGuardadosUI();
    void pintarParecidas(pieza);
  }
  // Otra pieza con la ficha ya abierta: el contenido entra con un movimiento corto del lado al que se fue.
  function cambiarFicha(pieza, lado) {
    fotoOrigen = null;   // el cierre ya no vuelve a la miniatura que abrió la ficha
    reiniciarZoom();
    pintarVisor(pieza);
    if (fichaScroll) fichaScroll.scrollTop = 0;
    entrar(fichaScroll && fichaScroll.querySelector ? fichaScroll.querySelector(".piece-split") : null, lado);
  }
  function abrirVisor(pieza, disparador, img) {
    if (!dialog) return;
    prepararCompra();
    if (dialog.open && typeof dialog.closest === "function") { cambiarFicha(pieza, 1); return; }   // desde «Más de…»
    focoAnterior = origenDe(disparador);
    ocultarRecibo();
    cerrarOtras(dialog);
    fotoOrigen = img || null;
    pintarVisor(pieza);
    if (fichaScroll) fichaScroll.scrollTop = 0;
    const morph = Boolean(conMorph && fotoOrigen && fotoOrigen.style);
    dialog.classList?.[morph ? "add" : "remove"]("con-morph");   // con morph no corre la entrada de las hojas (tienda.css)
    const abrir = () => {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.open = true;
      if (dialogClose && typeof dialogClose.focus === "function") dialogClose.focus();
      mostrarPista();
    };
    if (!morph) { abrir(); return; }
    // El nombre debe ser único en pantalla: la miniatura lo lleva solo en la captura «antes»;
    // la foto del visor lo tiene en CSS y solo está en pantalla con el diálogo abierto.
    fotoOrigen.style.viewTransitionName = "pieza-foto";
    document.startViewTransition(async () => {
      fotoOrigen.style.viewTransitionName = "";
      abrir();
      // La foto grande necesita tamaño antes de la captura «después»; tope de 250 ms para no congelar la página.
      await Promise.race([dialogImg && typeof dialogImg.decode === "function" ? dialogImg.decode().catch(() => {}) : null, new Promise((r) => setTimeout(r, 250))]);
      if (dialogImg && fotoYaLlego()) fotoLista(false);   // que el morph no termine sobre el marcador
    });
  }

  // ---- Anterior / Siguiente (#690): recorre `cargadas` en el orden del catálogo; al final pide la siguiente página ----
  // Por código y no por objeto: la pieza que abre la portada (stickers.js) también cuenta si está en el catálogo cargado.
  const indiceActual = () => (actual ? cargadas.findIndex((c) => c.pieza.codigo === actual.codigo) : -1);
  function pintarNav() {
    if (!botonAnterior || !botonSiguiente || !contador) return;
    const i = indiceActual();
    botonAnterior.disabled = i <= 0;
    botonSiguiente.disabled = i < 0 || (i >= cargadas.length - 1 && more.hidden);
    // Con un filtro local a medio revisar solo se sabe cuántas van: «3 de 14+».
    contador.textContent = i < 0 ? "" : totalSeguro ? `${i + 1} de ${Math.max(total, cargadas.length).toLocaleString("es-MX")}` : `${i + 1} de ${cargadas.length}+`;
  }
  let moviendo = false;
  async function moverFicha(paso) {
    if (moviendo || !dialog || !dialog.open) return;
    const i = indiceActual();
    if (i < 0) return;
    const j = i + paso;
    if (j >= cargadas.length && !more.hidden) {
      moviendo = true; botonSiguiente.disabled = true;
      try { await cargar(false); } finally { moviendo = false; }
      if (!dialog.open || indiceActual() !== i) return;
    }
    if (j < 0 || j >= cargadas.length) { pintarNav(); return; }
    if (!focoAnterior?.classList?.contains("cartel-pieza")) focoAnterior = cargadas[j].boton;   // desde el carrusel no se salta al catálogo
    cambiarFicha(cargadas[j].pieza, paso);
  }
  if (botonAnterior) botonAnterior.addEventListener("click", () => moverFicha(-1));
  if (botonSiguiente) botonSiguiente.addEventListener("click", () => moverFicha(1));
  if (dialog) dialog.addEventListener("keydown", (ev) => {
    if (ev.target.matches("input, textarea, select")) return;
    if (ev.key === "ArrowLeft") { ev.preventDefault(); moverFicha(-1); }
    else if (ev.key === "ArrowRight") { ev.preventDefault(); moverFicha(1); }
  });

  // Lo visto en esta visita, del más reciente al más viejo: sale en «Explorar». Vive en memoria, no se guarda.
  const vistas = [];
  function recordar(pieza) {
    const i = vistas.findIndex((p) => p.codigo === pieza.codigo);
    if (i >= 0) vistas.splice(i, 1);
    vistas.unshift(pieza);
    vistas.length = Math.min(vistas.length, 8);
  }
  // Tarjeta chica de los carriles («Más de…» y «Vistos recientemente»).
  function piezaDeCarril(pieza, conAgregar) {
    const li = el("li", `tono-${tono(pieza)}`);
    const boton = el("button", "carril-pieza");
    boton.type = "button";
    const datos = el("span", "carril-datos");
    datos.append(el("b", "", precio(pieza.precio)), el("span", "carril-nombre", nombreDe(pieza)));
    boton.append(miniatura(pieza), datos);
    boton.addEventListener("click", () => abrirVisor(pieza, boton));
    li.append(boton);
    if (conAgregar) li.append(botonAgregar(pieza));
    return li;
  }
  // «Más de juguetes»: con lo que ya se cargó; si no alcanza, una sola consulta por departamento en toda la visita.
  const deDepartamento = new Map();   // categoría → promesa con sus piezas
  const PARECIDAS = 8;
  async function pintarParecidas(pieza) {
    const caja = porId("parecidas"), fila = porId("parecidas-fila");
    if (!caja || !fila || !pieza.categoria) return;
    const juntas = () => {
      const unicas = new Map([...cargadas.map((c) => c.pieza), ...dePortada].map((p) => [p.codigo, p]));
      return [...unicas.values()].filter((p) => p.categoria === pieza.categoria && p.codigo !== pieza.codigo);
    };
    const cerca = (lista) => lista.sort((a, b) => Number(Boolean(b.recorte)) - Number(Boolean(a.recorte)) || Math.abs(a.precio - pieza.precio) - Math.abs(b.precio - pieza.precio)).slice(0, PARECIDAS);
    const pintar = (lista) => {
      caja.hidden = lista.length < 2;
      porId("parecidas-titulo").textContent = `Más de ${(CATEGORIAS.find(([k]) => k === pieza.categoria) || [])[1].toLowerCase()}`;
      fila.replaceChildren(...lista.map((p) => piezaDeCarril(p, true)));
      fila.scrollLeft = 0;
    };
    let lista = juntas();
    pintar(cerca(lista));
    if (lista.length >= 4) return;
    if (!deDepartamento.has(pieza.categoria)) deDepartamento.set(pieza.categoria, pedirPiezas(`categoria=${pieza.categoria}`).then((d) => d.piezas || []).catch(() => { deDepartamento.delete(pieza.categoria); return []; }));
    const mas = await deDepartamento.get(pieza.categoria);
    if (actual !== pieza) return;   // ya se pasó a otra
    const codigos = new Set(lista.map((p) => p.codigo));
    lista = [...lista, ...mas.filter((p) => p.codigo !== pieza.codigo && !codigos.has(p.codigo))];
    pintar(cerca(lista));
  }

  // La portada (vitrina.js) y otros abren el mismo visor con este evento.
  if (typeof document.addEventListener === "function") document.addEventListener("dolaron:ver-pieza", (ev) => { const d = ev.detail || {}; if (d.pieza) abrirVisor(d.pieza, d.disparador, d.img); });

  function cerrarVisor() {
    const morph = Boolean(conMorph && fotoOrigen && fotoOrigen.style);
    dialog.classList?.[morph ? "add" : "remove"]("con-morph");
    if (!morph) { dialog.close(); return; }
    const origen = fotoOrigen;
    const t = document.startViewTransition(() => { dialog.close(); origen.style.viewTransitionName = "pieza-foto"; });
    t.finished.then(() => { origen.style.viewTransitionName = ""; });
  }

  if (dialogClose && dialog) {
    dialogClose.addEventListener("click", () => {
      if (typeof dialog.close === "function") cerrarVisor();
      else { dialog.open = false; if (focoAnterior && typeof focoAnterior.focus === "function") focoAnterior.focus(); }
    });
    // Esc y el fondo cierran con el mismo morph.
    dialog.addEventListener("cancel", (ev) => { ev.preventDefault(); cerrarVisor(); });
    dialog.addEventListener("click", (ev) => { if (ev.target === dialog && typeof dialog.close === "function") cerrarVisor(); });
    dialog.addEventListener("close", () => {
      reiniciarZoom();
      if (focoAnterior && typeof focoAnterior.focus === "function") focoAnterior.focus();
    });
  }

  // Fondo pastel de la foto: sale del código, así una pieza siempre lleva el mismo.
  const tono = (pieza) => Number(String(pieza.codigo).replace(/\D/g, "")) % 6 + 1;
  function tarjeta(pieza) {
    const li = el("li", `piece tono-${tono(pieza)}`);
    const conFoto = /^https?:\/\//.test(pieza.foto || "");
    const photo = el("div", "piece-photo");
    let img = null;
    if (conFoto) {
      if (pieza.recorte) photo.classList.add("con-recorte");
      img = new Image();
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      photo.classList.add("is-loading");
      img.addEventListener("load", () => { photo.classList.remove("is-loading"); photo.classList.add("is-loaded"); });
      img.addEventListener("error", () => {
        if (pieza.recorte && img.src === pieza.recorte) { photo.classList.remove("con-recorte"); img.src = pieza.foto; }
        else { img.remove(); photo.classList.remove("is-loading"); }
      });
      img.src = pieza.recorte || pieza.foto;
      photo.append(img);
    }
    if (pieza.ultima === true) photo.append(crearSello());
    if (typeof document !== "undefined" && typeof document.createElementNS === "function") {
      const heartBtn = el("button", `save-heart-btn${guardados.includes(pieza.codigo) ? " is-saved" : ""}`);
      heartBtn.type = "button";
      heartBtn.setAttribute("data-codigo", pieza.codigo);
      heartBtn.setAttribute("aria-pressed", String(guardados.includes(pieza.codigo)));
      heartBtn.setAttribute("aria-label", `Guardar ${pieza.nombre}`);
      heartBtn.append(icono("heart"), icono("rays", 16, "rayos"));
      heartBtn.addEventListener("click", (ev) => {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        toggleGuardado(pieza.codigo, heartBtn);
      });
      photo.append(heartBtn);
    }
    const body = el("div", "piece-body");
    body.append(el("h3", "", nombreDe(pieza)));
    // La marca va aparte solo si el nombre no la dice ya («Agenda Moleskine»).
    if (pieza.marca && !String(pieza.nombre).toLowerCase().includes(pieza.marca.toLowerCase())) body.append(el("p", "piece-brand", pieza.marca));
    if (pieza.talla) body.append(el("p", "piece-size", `Talla ${pieza.talla}`));
    const price = el("p", "piece-price");
    pintarPrecio(price, pieza);
    if (pieza.precio_lista > pieza.precio) {
      const ahorroPct = Math.round(((pieza.precio_lista - pieza.precio) / pieza.precio_lista) * 100);
      if (ahorroPct >= 10) price.append(el("span", "pct-pill", `-${ahorroPct}%`));
    }
    const quiero = botonQuieroTarjeta(pieza, "");
    body.append(price, lineaDisponible(pieza), quiero);
    li.append(photo, body, botonAgregar(pieza));
    // Toda la tarjeta abre la ficha (menos el corazón y «Agregar»); el foco vuelve al botón al cerrarla.
    li.addEventListener("click", () => abrirVisor(pieza, quiero, img));
    cargadas.push({ pieza, boton: quiero });
    return li;
  }

  // ---- Filtros (Issue #672, #1306): menús en la barra, hoja «Filtrar» y, en ropa, «para quién» y talla a la vista (#1204) ----
  const hayLocales = (f = elegido) => Boolean(f.tienda || f.mitad || f.ultima);
  const hayFiltros = () => Boolean(elegido.para || elegido.talla) || elegido.banda >= 0 || elegido.dias || hayLocales();
  const chipsExtra = [];       // [() => ¿activo?, chip]
  const ropaClasificada = (f = elegido) => clasifica === true && f.categoria === "ropa";
  // Con una API que clasifica, «Ropa y calzado» se parte en dos.
  const opcionesCategoria = () => CATEGORIAS.flatMap(([clave, nombre]) =>
    (clave === "ropa" && clasifica ? [[clave, "Ropa", false], [clave, "Calzado", true]] : [[clave, nombre, false]]));
  const nombreCategoria = () => (opcionesCategoria().find(([k, , c]) => k === elegido.categoria && c === elegido.calzado) || [])[1];
  const nombrePara = () => (PARA.find(([k]) => k === elegido.para) || [])[1];
  const nombreTienda = () => TIENDAS.find((t) => CLAVE_TIENDA[t] === elegido.tienda);
  const textoTalla = () => `Talla ${elegido.para ? tallaCorta(elegido.talla) : elegido.talla}`;
  // Cambiar de categoría o entre «Ropa» y «Calzado» suelta la talla; «para quién» se conserva mientras siga en ropa.
  function irACategoria(clave, calzado = false, f = elegido) {
    f.categoria = clave; f.calzado = calzado; f.talla = "";
    if (clave !== "ropa") f.para = "";
  }
  // Los mismos filtros salen en la barra (se aplican al elegir) y en la hoja «Filtrar» (se aplican con «Ver piezas»): [opciones, leer, poner].
  const FACETAS = {
    categoria: { rotulo: "Departamento", opciones: () => opcionesCategoria().slice(1).map(([k, nombre, calzado]) => [calzado ? "calzado" : k, nombre]),
      leer: (f) => (f.calzado ? "calzado" : f.categoria), poner: (f, v) => irACategoria(v === "calzado" ? "ropa" : v, v === "calzado", f) },
    precio: { rotulo: "Precio", opciones: () => BANDAS.map(([, , nombre], i) => [String(i), nombre]), leer: (f) => (f.banda < 0 ? "" : String(f.banda)), poner: (f, v) => { f.banda = v === "" ? -1 : Number(v); } },
    tienda: { rotulo: "Tienda", opciones: () => TIENDAS.map((t) => [CLAVE_TIENDA[t], t]), leer: (f) => f.tienda, poner: (f, v) => { f.tienda = v; } },
    seleccion: { rotulo: "Selección", opciones: () => [["semana", "Llegó esta semana"], ["mitad", "A mitad de precio o menos"], ["ultima", "Última pieza"]],
      leer: (f) => (f.dias ? "semana" : f.mitad ? "mitad" : f.ultima ? "ultima" : ""), poner: (f, v) => { f.dias = v === "semana"; f.mitad = v === "mitad"; f.ultima = v === "ultima"; } },
    para: { rotulo: "Para quién", opciones: () => PARA, leer: (f) => f.para, poner: (f, v) => { f.para = v; f.talla = ""; } },
    talla: { rotulo: "Talla", opciones: (f, tallas) => (f.talla && !tallas.includes(f.talla) ? [f.talla, ...tallas] : tallas).map((t) => [t, f.para && !tallas.includes(tallaCorta(t)) ? tallaCorta(t) : t]),
      leer: (f) => f.talla, poner: (f, v) => { f.talla = v; } },
  };
  function llenarFaceta(select, clave, f, vacia, tallas = []) {
    const { opciones, leer } = FACETAS[clave];
    select.replaceChildren(...[["", vacia], ...opciones(f, tallas)].map(([valor, texto]) => { const o = el("option", "", texto); o.value = valor; return o; }));
    select.value = leer(f);
  }
  // Barra: Departamento, Precio y Tienda. En celular no caben: ahí todo está en «Filtros».
  const enBarra = ["categoria", "precio", "tienda"].map((clave) => {
    const select = el("select", `ctl-${clave}`), caja = el("label", "control");
    caja.append(el("span", "sr-only", FACETAS[clave].rotulo), select);
    const flecha = icono("down", 16);
    if (flecha) caja.append(flecha);
    select.addEventListener("change", () => aplicar(() => FACETAS[clave].poner(elegido, select.value)));
    if (controles) controles.append(caja);
    return [clave, select, caja];
  });
  function pintarBarra() {
    for (const [clave, select, caja] of enBarra) {
      llenarFaceta(select, clave, elegido, FACETAS[clave].rotulo);
      caja.classList[select.value ? "add" : "remove"]("puesto");
    }
    const alguno = !sinFiltrar();
    for (const b of docAll("[data-abrir-filtros]")) { b.classList.toggle("puesto", alguno); b.setAttribute("aria-label", alguno ? "Filtrar. Hay filtros puestos" : "Filtrar"); }
  }
  // El control que se usó ya no está: el foco del teclado pasa al título del catálogo, no a <body>.
  const enfocarTitulo = () => titulo?.focus?.();

  // Lo elegido se ve y se quita aquí, uno por uno. En ropa, «para quién» y la talla ya tienen sus propios botones con ×.
  const activeFiltersBox = porId("active-filters");
  function filtrosPuestos() {
    const enSusBotones = ropaClasificada();
    return [
      [busqueda && `«${busqueda}»`, quitarBusqueda],
      [elegido.categoria && nombreCategoria(), () => irACategoria("")],
      [!enSusBotones && elegido.talla && textoTalla(), () => { elegido.talla = ""; }],
      [elegido.banda >= 0 && BANDAS[elegido.banda][2], () => { elegido.banda = -1; }],
      [elegido.tienda && nombreTienda(), () => { elegido.tienda = ""; }],
      [elegido.dias && "Esta semana", () => { elegido.dias = false; }],
      [elegido.mitad && "A mitad de precio o menos", () => { elegido.mitad = false; }],
      [elegido.ultima && "Última pieza", () => { elegido.ultima = false; }],
    ].filter(([texto]) => texto);
  }
  function pintarFiltrosActivos() {
    if (!activeFiltersBox) return;
    const puestos = filtrosPuestos();
    const pastillas = puestos.map(([texto, quitar]) => {
      const pill = el("button", "active-pill");
      conIconos(pill, el("span", "", texto), icono("close", 16));
      pill.type = "button";
      pill.setAttribute("aria-label", `Quitar ${texto}`);
      pill.addEventListener("click", () => { aplicar(quitar); enfocarTitulo(); });
      return pill;
    });
    if (puestos.length + Number(Boolean(elegido.para)) > 1) {
      const todo = el("button", "active-clear", "Limpiar");
      todo.type = "button";
      todo.addEventListener("click", () => { limpiarTodo(); enfocarTitulo(); });
      pastillas.push(todo);
    }
    activeFiltersBox.hidden = !pastillas.length;
    activeFiltersBox.replaceChildren(...pastillas);
  }
  function quitarBusqueda() {
    busqueda = "";
    for (const i of [searchInput, porId("header-search-input")]) if (i) i.value = "";
    if (clearBtn) clearBtn.hidden = true;
  }
  const quitarFiltros = (f = elegido) => { irACategoria("", false, f); f.banda = -1; f.dias = false; f.tienda = ""; f.mitad = false; f.ultima = false; };
  // Sin búsqueda ni filtros: «Limpiar», «Ver todo» e Inicio.
  const limpiarTodo = () => aplicar(() => { quitarBusqueda(); quitarFiltros(); });
  // Los enlaces de «Explorar», de las tiendas y del pie empiezan de cero, igual que si se abrieran en otra pestaña.
  function verSolo(poner) {
    aplicar(() => { quitarBusqueda(); quitarFiltros(); poner(elegido); });
    irACatalogo();
  }
  // Desde una hoja: se cierra, y el foco pasa a los resultados y no al botón que la abrió.
  function verDesdeHoja(poner) {
    focoAnterior = cartFocoAnterior = hojaFocoAnterior = null;
    verSolo(poner);
    cerrarOtras();
    titulo?.focus?.({ preventScroll: true });
  }

  // El título dice qué se está viendo. Con departamento basta con él (y, en ropa, para quién y talla): lo demás va en los chips de abajo.
  const titulo = root.querySelector("#catalogo-title");
  function pintarTitulo() {
    if (!titulo) return;
    const partes = (elegido.categoria ? [nombreCategoria(), nombrePara(), elegido.talla && textoTalla()] : [
      elegido.banda >= 0 && BANDAS[elegido.banda][2],
      elegido.talla && textoTalla(),
      elegido.dias && "Llegó esta semana",
      elegido.mitad && "A mitad de precio o menos",
      elegido.ultima && "Última pieza",
      nombreTienda(),
    ]).filter(Boolean);
    titulo.textContent = busqueda ? "Resultados" : partes.join(" · ") || "Hallazgos";
    titulo.classList[partes.length || busqueda ? "remove" : "add"]("con-rayos");
  }

  // ---- Carrusel de la portada (vitrina.js) ----
  // Dos consultas: recortes de hasta $100 y recortes de esta semana. De ahí salen los cuatro carteles; si fallan, queda el cartel de la marca.
  const seccionVitrina = porId("vitrina"), V = typeof Vitrina === "undefined" ? null : Vitrina;
  const sinFiltrar = () => !busqueda && !elegido.categoria && !hayFiltros();
  let dePortada = [];              // todo lo que llegó para el carrusel: también abre la rejilla y alimenta «Más de…»
  let enPortada = new Set();       // códigos que salen en un cartel: en la rejilla van al final, para no verlos dos veces seguidas
  let portadaLista = null, carrusel = null;
  const pedirPiezas = async (consulta) => {
    const r = await fetch(`${base}/api/catalogo?${consulta}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  async function pintarVitrina() {
    const [baratas, nuevas] = await Promise.all(["recorte=1&precio_max=10000", "recorte=1&dias=7"].map((q) => pedirPiezas(q).then((d) => d.piezas || []).catch(() => [])));
    const reparto = V.repartir({ baratas, nuevas, mezclar: surtido, aMitad });
    enPortada = reparto.usadas;
    dePortada = [...new Map([...nuevas, ...baratas].map((p) => [p.codigo, p])).values()];
    for (const p of dePortada) precios.set(p.codigo, p.precio);
    duo = reparto.duo && reparto.duo.piezas;
    if (duo) {
      porId("duo-titulo").textContent = `${reparto.duo.juguetes ? "Dos juguetes" : "Dos piezas"} por ${precio(reparto.duo.suma)}`;
      porId("duo-nota").textContent = `${reparto.duo.juguetes ? "Los" : "Las"} dos están en ${reparto.duo.tienda}.`;
      pintarDuo();
    }
    const alTocar = (pieza, boton, img) => abrirVisor(pieza, boton, img);
    let hay = false;
    for (const cartel of seccionVitrina.querySelectorAll("[data-cartel]")) {
      const clave = cartel.dataset.cartel;
      if (clave === "promo" || clave === "marca") continue;
      const piezas = clave === "duo" ? duo : reparto[clave];
      cartel.hidden = !piezas;
      if (piezas) { hay = true; V.ponerPiezas(cartel, piezas, { precio, alTocar }); }
    }
    seccionVitrina.querySelector('[data-cartel="marca"]').hidden = hay;
    carrusel.actualizar();
    // El siguiente cartel se adelanta cuando la página ya está quieta; los demás, al deslizar.
    const luego = typeof requestIdleCallback === "function" ? (fn) => requestIdleCallback(fn, { timeout: 4000 }) : (fn) => setTimeout(fn, 1500);
    if (document.readyState === "complete") luego(carrusel.cargarSiguiente); else addEventListener("load", () => luego(carrusel.cargarSiguiente), { once: true });
  }
  function pintarDuo() {
    const boton = porId("duo-agregar");
    if (!boton || !duo) return;
    const llevas = duo.filter((p) => carrito.includes(p.codigo)).length;
    conIconos(boton, icono("cart", 20), el("span", "", ["Agregar los dos", "Completar dúo", "Ver carrito"][llevas]));
  }
  if (porId("duo-agregar")) porId("duo-agregar").addEventListener("click", () => { if (duo) agregarPiezas(duo, porId("duo-agregar")); });

  // Lo nuevo en la rejilla o en la ficha entra con un movimiento corto (180 ms); `lado` 1 o -1 = de la derecha o de la izquierda.
  function entrar(nodo, lado = 0) {
    if (!nodo || typeof nodo.animate !== "function" || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
    nodo.animate([{ opacity: .2, transform: lado ? `translateX(${lado * 18}px)` : "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "cubic-bezier(.165,.84,.44,1)" });
  }

  function pintar() {
    pintarBarra();
    for (const [talla, chip] of chipsDeTalla) chip.setAttribute("aria-pressed", String(talla === elegido.talla));
    for (const [activo, chip] of chipsExtra) chip.setAttribute("aria-pressed", String(activo()));
    if (tallaSelect) tallaSelect.value = elegido.talla;
    verFiltros();
    pintarFiltrosActivos();
  }
  // Qué filas se ven según lo elegido; las tallas solo si son de la categoría y «para quién» de ahora (una carga fallida no deja las de antes).
  const claveTallas = () => `${elegido.categoria}|${elegido.calzado}|${elegido.para}`;
  let tallasDe = null;      // clave de las tallas pintadas
  let tallasAhora = [];     // esas tallas, para la hoja «Filtrar»
  let hayTallas = false;
  let chipsDeTalla = [];    // [talla, chip]
  let listaDeTalla = "";
  function verFiltros() {
    const ropa = ropaClasificada();
    const alDia = hayTallas && tallasDe === claveTallas();
    if (chipsPara) chipsPara.hidden = !ropa;
    if (tallaFila) tallaFila.hidden = !(ropa && elegido.para && alDia);
    // En «Todo» no hay menú de talla: la mayoría de las piezas no lleva talla. Sale al elegir una categoría que sí tiene.
    if (tallaBox) tallaBox.hidden = !(!ropa && alDia && (elegido.categoria || elegido.talla));
  }
  // En ropa las tallas son botones; se rehacen solo si cambia la lista, para no perder el foco del que se acaba de tocar.
  function pintarChipsTalla(lista) {
    if (!chipsTalla || JSON.stringify(lista) === listaDeTalla) return;
    listaDeTalla = JSON.stringify(lista);
    const enfocada = chipsDeTalla.find(([, chip]) => chip === document.activeElement)?.[0];
    chipsDeTalla = lista.map((talla) => {
      const chip = el("button", "chip", lista.includes(tallaCorta(talla)) ? talla : tallaCorta(talla));   // «22» y «Niño 22» no se confunden
      chip.type = "button";
      chip.setAttribute("aria-pressed", String(talla === elegido.talla));
      chip.addEventListener("click", () => aplicar(() => { elegido.talla = elegido.talla === talla ? "" : talla; }));
      return [talla, chip];
    });
    chipsTalla.replaceChildren(...chipsDeTalla.map(([, chip]) => chip));
    if (enfocada !== undefined) (chipsDeTalla.find(([talla]) => talla === enfocada)?.[1] || titulo)?.focus();
    const puesta = chipsDeTalla.find(([talla]) => talla === elegido.talla)?.[1];
    if (puesta) chipsTalla.scrollLeft = puesta.offsetLeft - 8;   // en celular la fila se desliza
  }
  // Menú de tallas con las que hay en la categoría y búsqueda actuales; si la elegida ya no está, se conserva para no esconder el filtro.
  function pintarTallas(tallas) {
    if (!tallaSelect) return;
    const lista = elegido.talla && !tallas.includes(elegido.talla) ? [elegido.talla, ...tallas] : tallas;
    tallaSelect.replaceChildren(...[["", "Todas las tallas"], ...lista.map((t) => [t, t])].map(([valor, texto]) => { const o = el("option", "", texto); o.value = valor; return o; }));
    tallaSelect.value = elegido.talla;
    tallasDe = claveTallas();
    tallasAhora = tallas;
    hayTallas = lista.length > 0;
    // En calzado, sin el «Niño » el orden del servidor (adulto primero) se ve al azar: van por número, «11» antes de «11-12».
    const numero = (t) => parseFloat(tallaCorta(t)) || Infinity;
    const enOrden = elegido.calzado ? [...lista].sort((a, b) => numero(a) - numero(b) || tallaCorta(a).length - tallaCorta(b).length) : lista;
    pintarChipsTalla(ropaClasificada() && elegido.para ? enOrden : []);
  }
  // Cada cambio de filtro vuelve a la página 1, queda en la URL (compartir y botón Atrás) y recarga; la búsqueda `q` no se toca.
  function aplicar(cambio) {
    cambio();
    if (typeof history !== "undefined" && typeof history.pushState === "function") {
      const nueva = busquedaConFiltros(location.search, elegido);
      // Elegido desde una hoja: su entrada del historial (hojas.js) pasa a ser la del filtro, y Atrás regresa a lo que había antes de abrirla.
      if (nueva !== location.search) history[history.state && history.state.hoja ? "replaceState" : "pushState"](null, "", `${location.pathname}${nueva}${location.hash}`);
    }
    pintar();
    cargar(true);
  }
  // Un enlace a una sección (#dolarones, #visitanos) también dispara popstate: si los filtros no cambiaron, no se recarga la rejilla.
  if (typeof addEventListener === "function") addEventListener("popstate", () => {
    const nuevos = { ...filtrosDeUrl(location.search), ...localesDeUrl(location.search) };
    if (Object.keys(nuevos).every((k) => nuevos[k] === elegido[k])) return;
    Object.assign(elegido, nuevos); pintar(); cargar(true);
  });

  const ABRE_CON = 10;     // piezas del carrusel con las que abre la rejilla de la portada
  const avance = porId("catalog-avance");
  let totalTodo = 0;       // cuántas piezas hay a la venta, según la última carga sin filtros

  // Tarjetas fantasma de cada carga, con la forma de las reales; el texto de estado sigue para lector de pantalla.
  function esqueleto() {
    const li = el("li", "piece piece-skeleton");
    li.setAttribute("aria-hidden", "true");
    const body = el("div", "piece-body");
    body.append(el("span", "sk-line"), el("span", "sk-line sk-short"), el("span", "sk-line sk-price"));
    li.append(el("div", "piece-photo is-loading"), body, el("span", "agregar"));
    return li;
  }
  // El conteo se ve; mientras hay tarjetas fantasma o la salida «sin resultados», solo lo oye el lector de pantalla.
  function decirEstado(texto, clase = "") {
    status.textContent = texto;
    for (const c of ["is-quiet", "sr-only"]) status.classList[c === clase ? "add" : "remove"](c);
  }
  // Sin resultados: el mensaje con «Ver todo» y la pregunta por WhatsApp.
  function pintarVacio(mensaje) {
    if (!vacio) return;
    vacio.hidden = !mensaje;
    if (!mensaje) return;
    vacio.querySelector(".catalog-empty-text").textContent = mensaje;
    vacio.querySelector(".catalog-empty-wa").href = `${WHATSAPP}?text=${encodeURIComponent(busqueda ? `Hola, busco «${busqueda}»` : "Hola, ¿qué piezas tienen disponibles?")}`;
  }

  // La consulta de la primera página: la usan `cargar` y el conteo de la hoja «Filtrar», que así reaprovechan la misma respuesta.
  function consulta(f, q) {
    const params = paramsDeFiltros(f);
    if (f.categoria === "ropa" && !f.calzado && clasifica !== false) params.set("calzado", "0");   // una API anterior lo ignora
    if (q) params.set("q", q);
    return params;
  }
  let adelanto = null;   // { clave, data }: la primera página que ya trajo el conteo de «Filtrar»

  // Con un filtro local se revisan páginas seguidas hasta juntar 12 piezas o llegar a 6 páginas (144 piezas) por toque; después, «Seguir buscando».
  const META_LOCAL = 12, PAGINAS_LOCAL = 6;
  const DETENER = "detener";
  let revisadas = 0;       // piezas del catálogo revisadas para este filtro
  let mostradas = new Set();   // códigos en la rejilla: la portada adelanta piezas que después vuelven a venir en su página
  let recorriendo = false;

  // `registrar` (#1094): solo cuando la persona ENVÍA una búsqueda con texto; nunca en filtros, «ver más», Atrás, Limpiar ni la carga inicial.
  // Es solo de la petición: no entra a la URL de la página ni a las páginas siguientes.
  async function cargar(reiniciar, registrar = false) {
    if (controller) controller.abort();
    const mio = (controller = new AbortController());
    // 15 s por página y se da por fallida: una red lenta no deja «Cargando…» para siempre.
    let reloj = setTimeout(() => mio.abort(TIEMPO), 15000);
    const local = hayLocales();
    const habia = grid.children.length > 0;
    if (reiniciar) { siguiente = null; proxima = 1; revisadas = 0; mostradas = new Set(); cargadas.length = 0; pintarFiltrosActivos(); pintarTitulo(); }
    fallback.hidden = true;
    more.hidden = true;
    const fantasma = reiniciar;   // siempre tarjetas fantasma al cambiar de lista: la página no se encoge ni salta
    if (fantasma) grid.replaceChildren(...Array.from({ length: 8 }, esqueleto));
    // Las filas de filtros salen como pastillas fantasma, con su altura real, para que la rejilla no salte al llegar la respuesta.
    if (fantasma && !cargado && filtros) {
      filtros.hidden = false; filtros.inert = true; filtros.classList.add("is-reserved");
      // Solo se aparta lo que va a salir: el menú con una talla puesta; en ropa, «para quién» y, ya elegido, las tallas.
      if (tallaBox) tallaBox.hidden = !elegido.talla || Boolean(elegido.para);
      if (chipsPara) chipsPara.hidden = elegido.categoria !== "ropa";
      if (tallaFila) {
        tallaFila.hidden = !elegido.para;
        if (elegido.para && chipsTalla) { listaDeTalla = ""; chipsTalla.replaceChildren(...["XS", "S", "M", "L", "XL"].map((t) => el("span", "chip", t))); }
      }
    }
    pintarVacio("");
    decirEstado("Cargando piezas…", fantasma ? "is-quiet" : "");
    root.setAttribute("aria-busy", "true");
    let sinRejilla = fantasma;   // la rejilla todavía tiene tarjetas fantasma
    let nuevas = 0, hayMas = false;
    const paginaDe = async (primera) => {
      const params = consulta(elegido, busqueda);
      if (proxima > 1) params.set("pagina", proxima);
      if (siguiente) params.set("despues", siguiente);
      if (primera) params.set("tallas", "1");   // el menú de tallas se arma con la primera página de cada búsqueda
      if (primera && adelanto && adelanto.clave === params.toString()) return adelanto.data;
      if (primera && registrar && busqueda) params.set("registrar", "1");
      const response = await fetch(`${base}/api/catalogo?${params}`, { signal: mio.signal, headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data || !Array.isArray(data.piezas)) throw new Error("Respuesta inesperada");
      return data;
    };
    const avisoLocal = () => {
      const donde = Math.max(total, revisadas).toLocaleString("es-MX");
      if (avance) { avance.hidden = !hayMas; avance.textContent = hayMas ? `Revisamos ${revisadas.toLocaleString("es-MX")} de ${donde} piezas, de la más nueva a la más vieja.` : ""; }
    };
    try {
      if (local) { recorriendo = true; more.textContent = "Detener"; more.hidden = false; if (reiniciar && avance) avance.hidden = true; }
      for (let vuelta = 1; ; vuelta++) {
        const primera = reiniciar && vuelta === 1;
        const data = await paginaDe(primera);
        if (!cargado && portadaLista) await Promise.race([portadaLista, new Promise((r) => setTimeout(r, 1200))]);
        if (mio.signal.aborted) throw new Error("Cancelada");
        cargado = true;
        proxima += 1;
        siguiente = data.siguiente || null;
        hayMas = Boolean(data.hay_mas);
        total = Number(data.total) || 0;
        if (primera) {
          adelanto = null;
          if (controles) controles.hidden = false;
          if (searchForm) searchForm.hidden = false;
          clasifica = data.clasifica_ropa === true;
          if (!clasifica) { elegido.calzado = false; elegido.para = ""; }
          // Una API anterior a #672 no manda `tallas` ni filtra: sin ella no se muestran filtros que no hacen nada.
          if (filtros) { filtros.hidden = !Array.isArray(data.tallas); if (!filtros.hidden) pintarTallas(data.tallas); }
          pintar(); pintarTitulo();
          if (sinFiltrar()) totalTodo = total;
        }
        if (filtros) { filtros.inert = false; filtros.classList.remove("is-reserved"); }
        revisadas += data.piezas.length;
        let piezas = data.piezas.filter((p) => !mostradas.has(p.codigo) && (!local || cumpleLocales(p, elegido)));
        if (primera && sinFiltrar()) {
          // La portada abre con recortes ya cargados para el carrusel (los que no salieron en un cartel) y sigue con lo más nuevo; lo de los carteles, al final.
          const antes = surtido(dePortada.filter((p) => !enPortada.has(p.codigo))).slice(0, ABRE_CON);
          const codigos = new Set(antes.map((p) => p.codigo));
          const lugar = (p) => (enPortada.has(p.codigo) ? 2 : p.recorte ? 0 : 1);
          piezas = [...antes, ...piezas.filter((p) => !codigos.has(p.codigo)).sort((a, b) => lugar(a) - lugar(b))];
        }
        for (const p of piezas) mostradas.add(p.codigo);
        nuevas += piezas.length;
        const sigue = local && hayMas && nuevas < META_LOCAL && vuelta < PAGINAS_LOCAL;
        if (sinRejilla && (piezas.length || !sigue)) { grid.replaceChildren(); sinRejilla = false; if (habia) entrar(grid); }
        grid.append(...piezas.map(tarjeta));
        if (deseada) {   // Issue #590: solo coincidencia exacta; si no está, queda el mensaje de búsqueda vacía
          const pieza = data.piezas.find((x) => x.codigo === deseada);
          deseada = "";
          if (pieza) abrirVisor(pieza, null, null);
        }
        if (local) avisoLocal();
        if (!sigue) break;
        decirEstado(`Buscando… ${textoPiezas(cargadas.length)} hasta ahora`);
        clearTimeout(reloj);
        reloj = setTimeout(() => mio.abort(TIEMPO), 15000);
      }
      terminar();
    } catch (error) {
      if (mio.signal.aborted && mio.signal.reason === DETENER) { if (sinRejilla) grid.replaceChildren(); hayMas = true; avisoLocal(); terminar(); return; }
      if (mio.signal.aborted && mio.signal.reason !== TIEMPO) return;   // otra búsqueda la reemplazó
      if (sinRejilla) grid.replaceChildren();
      if (fantasma && filtros) { filtros.inert = false; filtros.classList.remove("is-reserved"); if (!cargado) filtros.hidden = true; }
      decirEstado("");
      if (!cargado) {
        if (controles) controles.hidden = true;
        if (searchForm) searchForm.hidden = true;
      }
      more.textContent = local ? "Seguir buscando" : "Ver más";
      if (!grid.children.length) { fallback.hidden = false; more.hidden = true; if (avance) avance.hidden = true; }
      else { more.hidden = false; status.textContent = "No pudimos cargar más piezas. Intenta de nuevo."; }
    } finally {
      clearTimeout(reloj);
      if (controller === mio) { root.removeAttribute("aria-busy"); recorriendo = false; }
    }
    // Cómo queda la lista: el conteo, el botón y, si no hay nada, la salida.
    function terminar() {
      totalSeguro = !local || !hayMas;
      if (local && !hayMas) total = cargadas.length;
      if (!local && avance) avance.hidden = true;
      more.hidden = !hayMas;
      more.textContent = local ? "Seguir buscando" : "Ver más";
      if (dialog && dialog.open) pintarNav();
      const mensaje = grid.children.length ? ""
        : local && hayMas
          ? `Todavía no aparece ninguna entre las ${revisadas.toLocaleString("es-MX")} piezas más nuevas. Puedes seguir buscando.`
          : busqueda
            ? `No encontramos piezas para «${busqueda}»${hayFiltros() ? " con esos filtros" : ""}. Prueba otra palabra o pregunta por WhatsApp.`
            : hayFiltros()
              ? "No hay piezas con esos filtros. Quita alguno para ver más."
              : "Por ahora no hay piezas en esta categoría. Prueba otra o pregunta por WhatsApp.";
      decirEstado(mensaje || (totalSeguro ? textoPiezas(total || grid.children.length) : `${textoPiezas(cargadas.length)} hasta ahora`), mensaje && vacio ? "sr-only" : "");
      pintarVacio(mensaje);
    }
  }

  if (searchForm && searchInput) {
    searchForm.addEventListener("submit", (ev) => {
      if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
      busqueda = String(searchInput.value || "").trim();
      const hIn = document.getElementById("header-search-input");
      if (hIn) hIn.value = busqueda;
      if (clearBtn) clearBtn.hidden = !busqueda;
      cargar(true, true);
    });
  }
  if (clearBtn && searchInput) {
    clearBtn.addEventListener("click", () => {
      searchInput.value = "";
      const hIn = document.getElementById("header-search-input");
      if (hIn) hIn.value = "";
      busqueda = "";
      clearBtn.hidden = true;
      cargar(true);
    });
  }

  // ---- Atajos por departamento (Issue #1008): son enlaces reales; aquí filtran sin recargar ----
  const irACatalogo = () => {
    if (root && typeof root.scrollIntoView === "function") root.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const bandaDe = (centavos) => BANDAS.findIndex(([, v]) => v === centavos);
  const VER = {
    semana: (f) => { f.dias = true; }, mitad: (f) => { f.mitad = true; }, ultima: (f) => { f.ultima = true; },
    50: (f) => { f.banda = bandaDe(50_00); }, cien: (f) => { f.banda = bandaDe(100_00); }, 150: (f) => { f.banda = bandaDe(150_00); }, 200: (f) => { f.banda = bandaDe(200_00); },
  };
  for (const a of docAll("[data-cat-jump], [data-ver], [data-tienda]")) a.addEventListener("click", (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return;   // abrir en otra pestaña sigue funcionando
    ev.preventDefault();
    const { catJump, ver, tienda } = a.dataset;
    const poner = catJump ? (f) => irACategoria(catJump, "calzado" in a.dataset, f) : ver ? VER[ver] : (f) => { f.tienda = tienda; };
    if (a.closest("dialog")) verDesdeHoja(poner); else verSolo(poner);
  });

  // ---- Buscador global en cabecera con sugerencias en vivo (Issue #1008) ----
  const hForm = document.getElementById("header-search-form");
  const hInput = document.getElementById("header-search-input");
  const hSuggest = document.getElementById("header-search-suggest");
  if (hForm && hInput) {
    let sugTimer = null;
    let sugCtrl = null;
    const cerrarSug = () => { if (hSuggest) hSuggest.hidden = true; };
    const ejecutarBusquedaGlobal = (texto) => {
      clearTimeout(sugTimer);   // una sugerencia en camino no se abre encima de los resultados
      if (sugCtrl) sugCtrl.abort();
      busqueda = String(texto || "").trim();
      hInput.value = busqueda;
      if (searchInput) searchInput.value = busqueda;
      if (clearBtn) clearBtn.hidden = !busqueda;
      cerrarSug();
      cargar(true, true);
      irACatalogo();
    };
    hForm.addEventListener("submit", (ev) => {
      if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
      ejecutarBusquedaGlobal(hInput.value);
    });
    if (hSuggest) {
      hInput.addEventListener("input", () => {
        clearTimeout(sugTimer);
        const val = String(hInput.value || "").trim();
        if (val.length < 2) { cerrarSug(); return; }
        sugTimer = setTimeout(async () => {
          if (sugCtrl) sugCtrl.abort();
          const mio = (sugCtrl = new AbortController());
          const low = val.toLowerCase();
          const cats = opcionesCategoria().filter(([k, n]) => k && n.toLowerCase().includes(low)).slice(0, 2);
          let piezas = [];
          try {
            const r = await fetch(`${base}/api/catalogo?q=${encodeURIComponent(val)}&sugerencias=1`, { signal: mio.signal, headers: { accept: "application/json" } });
            if (r.ok) { const d = await r.json(); piezas = (Array.isArray(d && d.piezas) ? d.piezas : []).slice(0, 5); }
          } catch { if (mio.signal.aborted) return; }
          if (mio.signal.aborted) return;
          const nodos = [];
          for (const [clave, nombre, calzado] of cats) {
            const b = el("button", "suggest-cat");
            b.type = "button";
            conIconos(b, icono("explore", 20), el("span", "", `Ir a ${nombre}`));
            b.addEventListener("click", () => { cerrarSug(); verSolo((f) => irACategoria(clave, calzado, f)); });
            nodos.push(b);
          }
          for (const p of piezas) {
            const b = el("button", "suggest-item");
            b.type = "button";
            const img = new Image();
            img.alt = "";
            img.src = /^https?:\/\//.test(p.recorte || "") ? p.recorte : (p.foto || "");
            const meta = el("span", "suggest-meta");
            meta.append(el("strong", "", nombreDe(p)), el("small", "", [p.marca, p.codigo].filter(Boolean).join(" · ")));
            b.append(img, meta, el("span", "suggest-price", precio(p.precio)));
            b.addEventListener("click", () => { cerrarSug(); abrirVisor(p, hInput, img); });   // la lista ya no está: el foco vuelve al buscador
            nodos.push(b);
          }
          if (!nodos.length) {
            nodos.push(el("p", "suggest-empty", `Sin sugerencias para «${val}». Toca la lupa para ver todo.`));
          } else {
            const ver = el("button", "suggest-all", `Ver todos los resultados para «${val}»`);
            ver.type = "submit";
            nodos.push(ver);
          }
          hSuggest.replaceChildren(...nodos);
          hSuggest.hidden = false;
        }, 220);
      });
      if (typeof document.addEventListener === "function") {
        document.addEventListener("click", (ev) => { if (hForm.contains && !hForm.contains(ev.target)) cerrarSug(); });
        hForm.addEventListener("focusout", (ev) => { if (ev.relatedTarget && !hForm.contains(ev.relatedTarget)) cerrarSug(); });
        // Flechas para recorrer las sugerencias; Esc las cierra y regresa al buscador.
        hForm.addEventListener("keydown", (ev) => {
          if (hSuggest.hidden) return;
          if (ev.key === "Escape") { ev.preventDefault(); cerrarSug(); hInput.focus(); return; }
          if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
          ev.preventDefault();
          const filas = [...hSuggest.querySelectorAll("button")];
          (filas[filas.indexOf(document.activeElement) + (ev.key === "ArrowUp" ? -1 : 1)] || hInput).focus();
        });
      }
    }
  }

  // Para quién y la talla son botones a la vista.
  function chipFiltro(texto, activo, cambio, fila) {
    const chip = el("button", "chip", texto);
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(activo()));
    chip.addEventListener("click", () => aplicar(cambio));
    chipsExtra.push([activo, chip]);
    if (fila) fila.append(chip);
  }
  // Para quién: una sola; tocar la elegida la quita.
  for (const [clave, nombre] of PARA) chipFiltro(nombre, () => elegido.para === clave, () => { elegido.para = elegido.para === clave ? "" : clave; elegido.talla = ""; }, chipsPara);
  if (tallaSelect) tallaSelect.addEventListener("change", () => aplicar(() => { elegido.talla = tallaSelect.value; }));
  more.addEventListener("click", () => { if (recorriendo && controller) controller.abort(DETENER); else cargar(false); });
  if (vacio) vacio.querySelector(".catalog-empty-all").addEventListener("click", () => { limpiarTodo(); enfocarTitulo(); });
  // Safari de iPhone solo pinta :active si hay un oyente de toque.
  if (typeof document.addEventListener === "function") document.addEventListener("touchstart", () => {}, { passive: true });
  retry.addEventListener("click", () => { cargar(true); enfocarTitulo(); });
  if (deseada && searchInput) {   // la búsqueda del servidor ya incluye `codigo`
    busqueda = deseada;
    searchInput.value = deseada;
    if (clearBtn) clearBtn.hidden = false;
  } else deseada = "";
  if (V && seccionVitrina) {
    carrusel = V.carrusel(seccionVitrina);
    // Promos (#1200, #1306): cada fila vigente de .promo-ledger va a la franja, al carrusel y a la hoja «Promos» (vitrina.js), esté en el HTML
    // o la agregue otro script después (#777).
    const filasDePromo = document.querySelector(".promo-ledger");
    for (const fila of docAll(".promo-ledger .promo-row")) if (!promoVigente(fila.getAttribute("data-desde"), fila.getAttribute("data-hasta"))) fila.remove();
    const pintarPromos = () => {
      V.pintarPromos(docAll(".promo-ledger .promo-row").map(V.promoDeFila).filter((p) => promoVigente(p.desde, p.hasta)));
      carrusel.actualizar();
    };
    pintarPromos();
    if (filasDePromo && typeof MutationObserver === "function") new MutationObserver(pintarPromos).observe(filasDePromo, { childList: true });
    // «Ver ropa y calzado →»: a un filtro de esta misma página se llega sin recargarla.
    porId("promo-tarjetas")?.addEventListener("click", (ev) => {
      const a = ev.target.closest("a");
      if (!a || ev.ctrlKey || ev.metaKey || ev.shiftKey || a.hash !== "#catalogo" || a.origin !== location.origin || a.pathname !== location.pathname) return;
      ev.preventDefault();
      verDesdeHoja((f) => Object.assign(f, filtrosDeUrl(a.search), localesDeUrl(a.search)));
    });
    portadaLista = pintarVitrina();
  }
  pintarBarra();
  cargar(true);
  // Quien llega por un enlace con filtros ve sus resultados, no la portada.
  if ((elegido.categoria || hayFiltros()) && !location.hash && typeof root.scrollIntoView === "function") root.scrollIntoView({ block: "start", behavior: "instant" });

  // ---- Interfaz de portada (hojas, Guardados, sucursales y tarjeta de socio) ----
  if (typeof document !== "undefined" && typeof document.getElementById === "function") {
    const pieceSaveBtn = document.getElementById("piece-save-btn");
    if (pieceSaveBtn) pieceSaveBtn.addEventListener("click", () => { if (actual) toggleGuardado(actual.codigo, pieceSaveBtn); });

    const sheetGuardados = document.getElementById("sheet-guardados");
    async function cargarGuardados() {
      const list = document.getElementById("saved-list");
      const empty = document.getElementById("saved-empty");
      const notice = document.getElementById("saved-notice");
      if (!list || !empty) return;
      list.replaceChildren();
      if (notice) notice.textContent = "";
      empty.hidden = guardados.length > 0;
      if (!guardados.length) return;
      if (notice) notice.textContent = "Revisando piezas guardadas…";
      const r = await piezasDe(guardados, base);
      if (!sheetGuardados || !sheetGuardados.open) return;
      if (notice) notice.textContent = r.fallaron.length ? "No pudimos revisar todas tus piezas guardadas." : "";
      list.replaceChildren(...guardados.map((codigo) => {
        const p = r.disponibles.find((x) => x.codigo === codigo);
        const vendida = r.vendidas.includes(codigo);
        const li = el("li", "linea");
        const nombre = p ? nombreDe(p) : codigo;
        const datos = el(p ? "button" : "div", "linea-datos");
        datos.append(el("span", "linea-nombre", nombre), el("strong", "", vendida ? "Se vendió" : p ? precio(p.precio) : "No pudimos revisarla"));
        if (p) { datos.type = "button"; datos.addEventListener("click", () => abrirVisor(p, datos)); }
        const quitar = el("button", "cart-remove");
        quitar.type = "button";
        quitar.setAttribute("aria-label", `Quitar ${nombre} de Guardados`);
        conIconos(quitar, icono("close", 20));
        quitar.addEventListener("click", () => {
          toggleGuardado(codigo);
          li.remove();
          empty.hidden = guardados.length > 0;
          (list.querySelector(".cart-remove") || sheetGuardados.querySelector("[data-close-sheet]")).focus();
        });
        li.append(...[miniatura(p), datos, p && botonAgregar(p), quitar].filter(Boolean));
        return li;
      }));
    }

    const alAbrir = { "sheet-guardados": cargarGuardados, "sheet-tiendas": pintarEstados, "sheet-explorar": pintarExplorar };
    if (typeof document.addEventListener === "function") document.addEventListener("dolaron:hoja", (ev) => alAbrir[ev.detail.id]?.());
    for (const d of docAll(".sheet-dialog")) {
      if (d === cartDialog) continue;
      d.addEventListener("click", (ev) => { if (ev.target === d) d.close(); });
      d.addEventListener("close", () => {
        if (hojaFocoAnterior && typeof hojaFocoAnterior.focus === "function" && !document.querySelector("dialog[open]")) {
          hojaFocoAnterior.focus({ preventScroll: true });
          hojaFocoAnterior = null;
        }
      });
    }
    for (const btn of docAll("[data-open-sheet]")) {
      btn.addEventListener("click", () => abrirHoja(btn.getAttribute("data-open-sheet"), btn));
    }
    for (const btn of docAll("[data-close-sheet]")) {
      btn.addEventListener("click", () => {
        const dlg = btn.closest && btn.closest("dialog");
        if (dlg && typeof dlg.close === "function") dlg.close();
      });
    }

    // Carrito o Guardados vacíos: «Ver catálogo» cierra lo abierto y baja; el desplazamiento va después de que cada hoja devuelva el foco.
    for (const btn of docAll("[data-go-catalog]")) {
      btn.addEventListener("click", () => {
        for (const d of docAll("dialog[open]")) d.close();
        setTimeout(irACatalogo, 0);
      });
    }

    // Explorar: lo visto en esta visita y cuántas piezas hay, con lo que ya se sabe. No consulta nada.
    function pintarExplorar() {
      const caja = porId("vistos");
      caja.hidden = !vistas.length;
      porId("vistos-fila").replaceChildren(...vistas.map((p) => piezaDeCarril(p)));
      porId("explorar-todo").textContent = totalTodo ? `Ver las ${textoPiezas(totalTodo)}` : "Ver todas las piezas";
    }
    porId("explorar-todo")?.addEventListener("click", () => verDesdeHoja(() => {}));

    // Filtrar: se arma un borrador y nada cambia hasta «Ver piezas». El número sale de la consulta real, y esa respuesta es la que se pinta al aceptar.
    const facetas = porId("facetas"), botonAplicar = porId("filtros-aplicar");
    let borrador = null, tallasBorrador = [], relojConteo = 0, conteo = null;
    const claveDe = (f) => { const p = consulta(f, busqueda); p.set("tallas", "1"); return p.toString(); };
    function pintarFacetas() {
      const ropa = ropaClasificada(borrador);
      const claves = ["categoria", "precio", "tienda", "seleccion", ...(ropa ? ["para"] : []), ...((ropa ? borrador.para : borrador.categoria) && (tallasBorrador.length || borrador.talla) ? ["talla"] : [])];
      const enfocada = facetas.contains(document.activeElement) ? document.activeElement.dataset.faceta : "";
      facetas.replaceChildren(...claves.map((clave) => {
        const caja = el("label", `faceta faceta-${clave}`), select = el("select");
        select.dataset.faceta = clave;
        llenarFaceta(select, clave, borrador, "Cualquiera", tallasBorrador);
        select.addEventListener("change", () => { FACETAS[clave].poner(borrador, select.value); if (clave === "categoria" || clave === "para") tallasBorrador = []; pintarFacetas(); contar(); });
        caja.append(el("span", "", FACETAS[clave].rotulo), select);
        return caja;
      }));
      if (enfocada) facetas.querySelector(`[data-faceta="${enfocada}"]`)?.focus({ preventScroll: true });
    }
    function decirConteo(n) {
      botonAplicar.disabled = n === 0;
      botonAplicar.textContent = n === undefined ? "Ver piezas" : n ? `Ver ${textoPiezas(n)}` : "Sin resultados";
    }
    function contar(espera = 300) {
      clearTimeout(relojConteo);
      if (conteo) conteo.abort();
      const f = { ...borrador }, clave = claveDe(f);
      const mio = (conteo = new AbortController());
      decirConteo();
      relojConteo = setTimeout(async () => {
        try {
          const r = await fetch(`${base}/api/catalogo?${clave}`, { signal: mio.signal, headers: { accept: "application/json" } });
          const data = await r.json();
          if (!r.ok || mio.signal.aborted || !Array.isArray(data.piezas)) return;
          adelanto = { clave, data };
          tallasBorrador = Array.isArray(data.tallas) ? data.tallas : [];
          pintarFacetas();
          decirConteo(hayLocales(f) ? undefined : Number(data.total) || 0);   // con tienda, mitad de precio o última pieza no se sabe cuántas son
        } catch {}
      }, espera);
    }
    for (const b of docAll("[data-abrir-filtros]")) b.addEventListener("click", () => {
      borrador = { ...elegido };
      tallasBorrador = tallasDe === claveTallas() ? tallasAhora : [];
      pintarFacetas();
      decirConteo(cargado && totalSeguro ? total : undefined);   // lo que ya se está viendo: sin otra consulta
      abrirHoja("sheet-filtros", b);
    });
    const aceptarFiltros = (poner) => {
      clearTimeout(relojConteo);
      if (conteo) conteo.abort();
      hojaFocoAnterior = null;
      aplicar(poner);
      cerrarOtras();
      irACatalogo();
      titulo?.focus?.({ preventScroll: true });
    };
    botonAplicar?.addEventListener("click", () => aceptarFiltros(() => Object.assign(elegido, borrador)));
    porId("filtros-limpiar")?.addEventListener("click", () => aceptarFiltros(() => { quitarBusqueda(); quitarFiltros(); }));
    // Al pasar la barra del catálogo, el botón «Filtrar» queda en la cabecera fija.
    const barra = porId("barra-catalogo"), cabecera = porId("masthead");
    if (barra && cabecera && typeof IntersectionObserver === "function") new IntersectionObserver(([e]) => cabecera.classList.toggle("sin-barra", e.boundingClientRect.bottom < 0 && !e.isIntersecting)).observe(barra);

    // Inicio (logo y barra inferior): lo de siempre, sin filtros, desde arriba y en el primer cartel.
    function irAInicio() {
      focoAnterior = cartFocoAnterior = hojaFocoAnterior = null;
      cerrarOtras();
      if (!sinFiltrar()) limpiarTodo();
      carrusel?.inicio();
      scrollTo({ top: 0, behavior: typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }
    for (const a of docAll("[data-inicio]")) a.addEventListener("click", (ev) => {
      if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      ev.preventDefault();
      irAInicio();
    });

    // Barra inferior móvil: marca la hoja abierta; sin ninguna, se está en Inicio.
    const HOJA_DE = { explorar: "sheet-explorar", guardados: "sheet-guardados", tiendas: "sheet-tiendas", carrito: "cart-dialog" };
    function marcarPestana() {
      for (const t of docAll("[data-bottom]")) {
        const id = HOJA_DE[t.dataset.bottom];
        const aqui = id ? Boolean(porId(id)?.open) : !document.querySelector("dialog[open]");
        if (aqui) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current");
      }
    }
    // «close» no burbujea: en captura se oye el de cualquier hoja.
    if (typeof document.addEventListener === "function") {
      document.addEventListener("close", marcarPestana, true);
      document.addEventListener("dolaron:hoja", marcarPestana);
    }
    for (const btn of docAll("[data-bottom]")) btn.addEventListener("click", () => {
      const cual = btn.dataset.bottom;
      if (cual === "inicio") irAInicio();
      else if (cual !== "carrito") abrirHoja(HOJA_DE[cual], btn);   // el carrito lo abre [data-open-cart]
      marcarPestana();
    });

    // Sucursales: estado según la hora de la tienda (se recalcula cada vez que se pinta), en la sección, en la hoja y en las pestañas móviles
    function pintarEstado(pill, key) {
      if (!pill) return;
      const estado = estadoSucursal(key);
      pill.hidden = !estado;
      if (!estado) return;
      pill.textContent = `● ${estado.texto}`;
      pill.classList.toggle("closed", !estado.abierta);
    }
    function pintarFiestas(nodo, texto) {
      if (!nodo) return;
      nodo.textContent = texto;
      nodo.hidden = !texto;
    }
    function pintarEstados() {
      for (const k of Object.keys(SUCURSALES)) {
        const estado = estadoSucursal(k);
        for (const dot of docAll(`[data-dot="${k}"]`)) {
          dot.hidden = !estado;
          dot.classList.toggle("closed", Boolean(estado) && !estado.abierta);
        }
        for (const pill of docAll(`[data-branch-status="${k}"]`)) pintarEstado(pill, k);
        for (const nodo of docAll(`[data-fiestas="${k}"]`)) pintarFiestas(nodo, avisoFiestas(k));
      }
      pintarFiestas(document.getElementById("envio-fiestas"), enFiestas() ? "No hay salida el 25 de diciembre ni el 1 de enero." : "");
    }
    if (typeof setInterval === "function") setInterval(pintarEstados, 60_000);
    if (typeof document.addEventListener === "function") document.addEventListener("visibilitychange", pintarEstados);
    let inlineActive = "soledad";
    const mobileStoreMQ = typeof matchMedia === "function" ? matchMedia("(max-width: 820px)") : null;
    function syncInlineBranches() {
      const isMob = Boolean(mobileStoreMQ && mobileStoreMQ.matches);
      for (const card of docAll("[data-branch-card]")) {
        card.hidden = isMob && card.getAttribute("data-branch-card") !== inlineActive;
      }
      for (const tab of docAll("[data-inline-branch]")) {
        tab.setAttribute("aria-selected", String(tab.getAttribute("data-inline-branch") === inlineActive));
      }
    }
    for (const tab of docAll("[data-inline-branch]")) {
      tab.addEventListener("click", () => { inlineActive = tab.getAttribute("data-inline-branch"); syncInlineBranches(); });
    }
    if (mobileStoreMQ && typeof mobileStoreMQ.addEventListener === "function") mobileStoreMQ.addEventListener("change", syncInlineBranches);
    syncInlineBranches();

    pintarEstados();

    // Acordeón de beneficios de Dolarones + brillo de la tarjeta (entrar y el saldo viven en socio.js)
    const dolAcc = document.getElementById("dolarones-accordion");
    const saldoBtns = docAll("[data-card-saldo-btn]");
    const desktopMQ = typeof matchMedia === "function" ? matchMedia("(min-width: 900px)") : null;
    let accOpen = false;
    function syncAccA11y() {
      if (!dolAcc) return;
      const visible = accOpen || Boolean(desktopMQ && desktopMQ.matches);
      dolAcc.setAttribute("aria-hidden", String(!visible));
      dolAcc.inert = !visible;
    }
    function setAccordion(open) {
      accOpen = open;
      for (const b of saldoBtns) b.setAttribute("aria-expanded", String(open));
      if (dolAcc) dolAcc.classList.toggle("is-open", open);
      syncAccA11y();
    }
    if (desktopMQ && typeof desktopMQ.addEventListener === "function") desktopMQ.addEventListener("change", syncAccA11y);
    syncAccA11y();
    for (const btn of saldoBtns) {
      btn.addEventListener("click", () => setAccordion(btn.getAttribute("aria-expanded") !== "true"));
    }
    if (typeof document.addEventListener === "function") {
      document.addEventListener("dolaron:set-accordion", (ev) => setAccordion(Boolean(ev.detail && ev.detail.open)));
    }

    const faceFront = document.getElementById("card-face-front");
    const faceBack = document.getElementById("card-face-back");
    const sheenOk = typeof matchMedia === "function"
      && matchMedia("(hover: hover) and (pointer: fine)").matches
      && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    function bindSheen(card) {
      if (!card || !sheenOk) return;
      card.addEventListener("pointermove", (e) => {
        const r = card.getBoundingClientRect();
        card.style.setProperty("--sx", `${((e.clientX - r.left) / r.width) * 100}%`);
        card.style.setProperty("--sy", `${((e.clientY - r.top) / r.height) * 100}%`);
      });
    }
    bindSheen(faceFront);
    bindSheen(faceBack);
    const mdesc = document.querySelector(".member-desc");
    if (mdesc && faceFront && typeof ResizeObserver === "function") {
      const parts = mdesc.querySelectorAll(".md-part");
      if (parts.length >= 2) {
        const [mdA, mdB] = parts;
        const fitMemberDesc = () => {
          if (!mdA.offsetParent) return;
          mdesc.classList.remove("is-stacked");
          mdesc.classList.toggle("is-stacked", mdB.getBoundingClientRect().top > mdA.getBoundingClientRect().top + 1);
        };
        new ResizeObserver(fitMemberDesc).observe(faceFront);
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitMemberDesc);
      }
    }
  }
})();
