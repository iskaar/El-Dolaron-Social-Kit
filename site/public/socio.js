// Monedero real de Dolarones en la portada (#1201). La lógica y los textos son los del portal (app/public/portal.js);
// si cambian allá, revísalos aquí. El sitio no guarda tokens, teléfonos ni códigos: la sesión la administra Firebase.
(() => {
  const API_PORTAL = "https://dolarones.eldolaron.com";
  // Marca sin datos personales: «este navegador ya entró». Solo con ella se carga Firebase sin que lo pidan.
  const MARCA = "socio-dolaron";
  const BOTON_CODIGO = "Mostrar mi código para caja", BOTON_CODIGO_Y_BASES = "Mostrar mi código y aceptar las bases";
  const SIN_RED = "No hay conexión. Revisa tu internet o cambia entre Wi-Fi y datos, e intenta otra vez.";

  const $ = (id) => document.getElementById(id);
  const raiz = document.documentElement;
  const seccion = $("top-highlight"), tarjeta = $("member-card"), frente = $("card-face-front"), reverso = $("card-face-back");
  if (!seccion || !tarjeta || !frente || !reverso) return;
  const telefonoIn = $("acc-phone"), otpIn = $("acc-otp"), chip = $("saldo-chip"), extra = $("socio-extra"), detalle = $("acc-pane-auth");
  const hoja = $("sheet-dolarones"), dialogo = $("codigo-dialogo");

  const d = (c) => (c / 100).toLocaleString("es-MX", { maximumFractionDigits: 2 }) + " D";
  const pesos = (c) => (c / 100).toLocaleString("es-MX", { style: "currency", currency: "MXN" });
  const fecha = (iso) => new Date(iso).toLocaleDateString("es-MX", { timeZone: "America/Mexico_City" });
  const fechaLarga = (iso) => new Date(iso).toLocaleDateString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "long", year: "numeric" });

  let config = null, pidiendoConfig = null, preparando = null, auth = null, sdk = null, verificador = null, confirmacion = null;
  let turno = 0;          // invalida respuestas de una sesión o carga anterior
  let recien = false;     // entró en esta visita: la tarjeta gira; si ya traía sesión, «socio que regresa»
  let reenviarDesde = 0, relojReenvio = 0;
  let basesPendientes = false, venceCodigo = 0, codigoTotalMs = 1, relojCodigo = 0, reintentar = () => location.reload();

  function marcar(recordar) {
    try {
      localStorage.removeItem(MARCA); sessionStorage.removeItem(MARCA);
      if (recordar !== null) (recordar ? localStorage : sessionStorage).setItem(MARCA, "1");
    } catch { /* sin almacenamiento: entrará de nuevo al recargar */ }
  }
  function marcado() {
    try { return Boolean(localStorage.getItem(MARCA) || sessionStorage.getItem(MARCA)); } catch { return false; }
  }

  function conLimite(promesa, ms = 15_000) {
    let reloj;
    return Promise.race([promesa, new Promise((_, no) => { reloj = setTimeout(() => no(Object.assign(new Error("tiempo"), { name: "AbortError" })), ms); })])
      .finally(() => clearTimeout(reloj));
  }
  async function pedir(ruta, opciones = {}) {
    const corte = new AbortController();
    const reloj = setTimeout(() => corte.abort(), 15_000);
    try {
      const r = await fetch(API_PORTAL + "/api/portal/" + ruta, { ...opciones, cache: "no-store", credentials: "omit", signal: corte.signal });
      const datos = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(datos.error || "No se pudo completar. Intenta de nuevo."), { status: r.status });
      return datos;
    } finally { clearTimeout(reloj); }
  }
  async function api(ruta, body, method = body === undefined ? "GET" : "POST") {
    if (!auth?.currentUser) throw Object.assign(new Error("Vuelve a iniciar sesión."), { status: 401 });
    const token = await conLimite(auth.currentUser.getIdToken());
    return pedir(ruta, { method,
      headers: { authorization: "Bearer " + token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
  }
  function textoError(e) {
    if (e.name === "AbortError") return "La conexión tardó demasiado. Revisa tu internet e intenta otra vez.";
    // fetch() e import() sin red lanzan TypeError con el texto del navegador, en inglés (#1192).
    if (e instanceof TypeError) return SIN_RED;
    return ({
      "auth/invalid-verification-code": "El código SMS no coincide. Revísalo e intenta otra vez.",
      "auth/code-expired": "El código SMS venció. Solicita otro.",
      "auth/too-many-requests": "Se hicieron demasiados intentos. Espera unos minutos antes de reintentar.",
      "auth/quota-exceeded": "No se pueden enviar códigos en este momento. Intenta más tarde.",
      "auth/invalid-phone-number": "Escribe un número mexicano de 10 dígitos.",
      "auth/captcha-check-failed": "Repite la verificación de seguridad.",
      "auth/network-request-failed": "No hay conexión. Revisa tu red e intenta otra vez.",
    })[e.code] || (e.code ? "No se pudo entrar. Intenta de nuevo." : e.message) || "No se pudo entrar. Intenta de nuevo.";
  }

  function pedirConfig() {
    pidiendoConfig ||= pedir("config").then((c) => (config = c)).catch((e) => { pidiendoConfig = null; throw e; });
    return pidiendoConfig;
  }
  // Config + SDK + primer estado de sesión. No se llama para quien solo mira el catálogo.
  function preparar() {
    preparando ||= (async () => {
      await pedirConfig();
      if (!config.firebase) throw new Error("Estamos preparando tu monedero. El acceso aún no está disponible.");
      const [app, modulo] = await conLimite(Promise.all([
        import("https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js"),
        import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js"),
      ]));
      sdk = modulo;
      auth = sdk.getAuth(app.initializeApp(config.firebase));
      auth.languageCode = "es";
      await conLimite(new Promise((listo) => sdk.onAuthStateChanged(auth, (usuario) => { listo(); alCambiarSesion(usuario); })));
    })().catch((e) => { preparando = null; e.carga = true; throw e; });
    return preparando;
  }

  // ---------- Los cuatro estados ----------
  // invitado (paso «celular» o «codigo») · registro · socio (recién entró) · regresa
  function pintar(estado, paso = "celular") {
    const miembro = estado === "socio" || estado === "regresa";
    const invitado = estado === "invitado";
    if (!miembro) { if (hoja.open) hoja.close(); devolver(); ocultarCodigo(); if (dialogo.open) dialogo.close(); }
    raiz.classList.remove("socio-conocido");
    seccion.hidden = estado === "regresa";
    tarjeta.classList.toggle("is-flipped", miembro);
    frente.inert = miembro;
    reverso.inert = !miembro;
    const enCodigo = invitado && paso === "codigo";
    $("front-mid").hidden = !(invitado && !enCodigo);
    $("front-alt").hidden = !(enCodigo || estado === "registro");
    $("acc-sms-form").hidden = !(invitado && !enCodigo);
    $("acc-code-form").hidden = !enCodigo;
    $("under-phone").hidden = !(invitado && !enCodigo);
    $("under-code").hidden = !enCodigo;
    $("registro-form").hidden = estado !== "registro";
    $("under-falla").hidden = true;
    $("guest-benefits-toggle").hidden = !invitado;
    extra.hidden = !miembro;
    detalle.hidden = !miembro;
    $("acc-pane-guest").hidden = miembro;
    chip.hidden = !miembro;
    chip.disabled = false;
    mensaje();
  }
  function mensaje(texto = "", info = false) {
    const p = $("phone-msg");
    p.textContent = texto;
    p.classList.toggle("is-info", info);
  }
  function altFrente(titulo, texto) {
    $("front-alt-title").textContent = titulo;
    $("front-alt-text").textContent = texto;
  }
  // Algo no cargó: tarjeta a la vista, explicación, «Reintentar» y el portal como salida.
  function falla(texto, repetir) {
    raiz.classList.remove("socio-conocido");
    seccion.hidden = false;
    chip.hidden = true;
    mensaje(texto);
    reintentar = repetir;
    $("under-falla").hidden = false;
  }

  function alCambiarSesion(usuario) {
    turno++;
    ocultarCodigo();
    if (usuario) { cargarSocio(); return; }
    recien = false;
    marcar(null);
    for (const id of ["socio-nombre", "socio-numero", "saldo-valor", "saldo-pesos", "socio-msg"]) $(id).textContent = "";
    $("saldo-lotes").replaceChildren();
    $("saldo-proximo").replaceChildren();
    reiniciarMonedero();
    $("registro-form").reset();
    confirmacion = null;
    otpIn.value = "";
    pintar("invitado");
  }

  async function cargarSocio() {
    const mio = ++turno;
    if (!marcado()) marcar($("acc-recordar").checked);   // en la misma clase de almacenamiento que la sesión
    // El código ya se aceptó: fuera el formulario, o tocar «Confirmar» mientras carga pide otra vez los 6 dígitos.
    if (!$("acc-code-form").hidden) {
      $("acc-code-form").hidden = $("under-code").hidden = true;
      altFrente("Código correcto", "Estamos abriendo tu monedero.");
    }
    if (!seccion.hidden) mensaje("Cargando tu monedero…", true);
    $("under-falla").hidden = true;
    try {
      const yo = await api("yo");
      const s = await api("saldo");
      if (mio !== turno) return;
      pintarSocio(yo, s);
      pintar(recien ? "socio" : "regresa");
      if (recien) {
        document.dispatchEvent(new CustomEvent("dolaron:set-accordion", { detail: { open: false } }));
        $("socio-msg").textContent = "¡Listo! Ya estás en tu monedero. Saldo disponible: " + $("saldo-valor").textContent + ".";
        $("mostrar-codigo").focus({ preventScroll: true });
      } else $("socio-msg").textContent = "";
    } catch (e) {
      if (mio !== turno) return;
      if (e.status === 401) return sesionVencida();
      if (e.status !== 404) return falla(textoError(e), cargarSocio);
      pintar("registro");
      altFrente("Falta un paso", "Completa tu membresía para continuar.");
      if (!config.registro_abierto) {
        $("registro-form").hidden = true;
        mensaje("Las nuevas membresías todavía no están abiertas.");
        $("under-falla").hidden = false;
        reintentar = cargarSocio;
        return;
      }
      $("reg-referido-campo").hidden = !config.referidos;
      $("reg-nombre").focus({ preventScroll: true });
    }
  }

  async function sesionVencida() {
    try { await sdk.signOut(auth); } catch { /* la pantalla vuelve a «entrar» de todos modos */ }
    alCambiarSesion(null);
    mensaje("Tu sesión venció. Vuelve a entrar con tu celular.");
  }

  function pintarSocio(yo, s) {
    basesPendientes = yo.bases_version !== config.bases_version;
    $("bases-nuevas").hidden = !basesPendientes;
    if (!basesPendientes) $("bases-nuevas-detalle").open = false;
    $("texto-bases-nuevas").textContent = config.bases;
    $("mostrar-codigo").textContent = basesPendientes ? BOTON_CODIGO_Y_BASES : BOTON_CODIGO;
    if (basesPendientes) $("mostrar-codigo").setAttribute("aria-describedby", "bases-nuevas-nota");
    else $("mostrar-codigo").removeAttribute("aria-describedby");
    $("socio-nombre").textContent = yo.nombre;
    $("socio-numero").textContent = "#" + yo.numero;
    // El sitio se publica solo y la app no: mientras el servidor no conteste el historial, queda el enlace al portal (#1306).
    const conHistorial = Boolean(config.historial_en_sitio), saldo = $("mono-saldo");
    $("mono-tabs").hidden = !conHistorial;
    $("mono-saldo-titulo").hidden = conHistorial;
    $("ver-detalle").textContent = conHistorial ? "Ver mi monedero" : "Detalle de tu saldo";
    $("mono-portal").textContent = conHistorial ? "Abrir el portal Dolarones" : "Ver recibos y apartados en el portal";
    if (conHistorial) { saldo.setAttribute("role", "tabpanel"); saldo.setAttribute("aria-labelledby", "mono-tab-saldo"); saldo.tabIndex = 0; }
    reiniciarMonedero();
    pintarSaldo(s);
  }

  // ---------- Movimientos, compras y apartados (#1306) ----------
  // monedero.js se carga al abrir la primera de esas pestañas; aquí solo se cambia de una a otra.
  let monedero = null;
  const pestanas = [...document.querySelectorAll("#mono-tabs [role=tab]")];
  async function verPestana(clave) {
    for (const t of pestanas) {
      const activa = t.dataset.mono === clave;
      t.setAttribute("aria-selected", String(activa));
      t.tabIndex = activa ? 0 : -1;
      $("mono-" + t.dataset.mono).hidden = !activa;
    }
    if (clave === "saldo") return;
    const mio = turno;
    try {
      monedero ||= (await conLimite(import("./monedero.js"))).iniciarMonedero({ api, textoError, alVencer: sesionVencida });
      if (mio === turno) monedero.mostrar(clave);
    } catch (e) { if (mio === turno) $("mono-" + clave).textContent = textoError(e); }
  }
  function reiniciarMonedero() { monedero?.limpiar(); verPestana("saldo"); }
  for (const [i, t] of pestanas.entries()) {
    t.addEventListener("click", () => verPestana(t.dataset.mono));
    t.addEventListener("keydown", (ev) => {
      const a = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: pestanas.length - 1 }[ev.key];
      if (a === undefined) return;
      ev.preventDefault();
      const otra = pestanas[(a + pestanas.length) % pestanas.length];
      otra.focus();
      verPestana(otra.dataset.mono);
    });
  }

  function pintarSaldo(s) {
    const total = Number(s.disponible_total) || 0;
    $("saldo-valor").textContent = d(total);
    $("saldo-pesos").textContent = "= " + pesos(total);
    $("saldo-pendiente").hidden = !s.por_liberar;
    $("saldo-pendiente").textContent = s.por_liberar ? "Por liberar: " + d(s.por_liberar) : "";
    $("saldo-minimo").hidden = !s.regalo_sujeto_minimo;
    $("saldo-chip-valor").textContent = d(total);
    chip.setAttribute("aria-label", "Mis Dolarones: " + d(total) + " disponibles. Abrir mi monedero");
    const lotes = s.lotes.map((l) => {
      const li = document.createElement("li");
      li.textContent = d(l.restante) + (l.origen === "regalo" ? " de apertura" : l.origen === "referido" ? " por referidos" : l.origen === "promo" ? " de bono de noviembre" : l.origen === "reinauguracion" ? " de bono de reinauguración" : l.origen === "reto" ? " por retos" : " por compras") +
        " · vence " + fecha(l.vence_en) + (Date.parse(l.disponible_desde) > Date.now() ? " · disponible desde " + fecha(l.disponible_desde) : "");
      return li;
    });
    if (!lotes.length) { const li = document.createElement("li"); li.textContent = "Aún no tienes saldo vigente."; lotes.push(li); }
    $("saldo-lotes").replaceChildren(...lotes);
    // Lo que vence primero, siempre a la vista; los lotes ya vienen por fecha de vencimiento.
    const dia = s.lotes.length ? fechaLarga(s.lotes[0].vence_en) : "", cuanto = document.createElement("strong");
    cuanto.textContent = d(s.lotes.filter((l) => fechaLarga(l.vence_en) === dia).reduce((n, l) => n + l.restante, 0));
    $("saldo-proximo").hidden = !dia;
    $("saldo-proximo").replaceChildren(...(dia ? ["Próximo vencimiento: ", cuanto, " el " + dia] : []));
  }

  // ---------- Entrar con celular y SMS ----------
  async function ocupado(boton, aviso, trabajo, donde = mensaje) {
    if (boton.disabled) return;
    boton.disabled = true;
    donde(aviso, true);
    try { await trabajo(); }
    catch (e) {
      if (e.status === 401) sesionVencida();
      else if (e.carga) falla(textoError(e), () => location.reload());   // el navegador puede recordar el módulo fallido (#1192)
      else donde(textoError(e));
    } finally { boton.disabled = false; }
  }

  async function enviarSms(boton) {
    const telefono = telefonoIn.value.trim();
    if (!/^[0-9]{10}$/.test(telefono)) {
      mensaje("Escribe los 10 dígitos de tu celular.");
      telefonoIn.setAttribute("aria-invalid", "true");
      telefonoIn.focus();
      return;
    }
    await ocupado(boton, "Enviando tu código por SMS…", async () => {
      const faltan = Math.ceil((reenviarDesde - Date.now()) / 1000);
      if (faltan > 0) throw new Error("Espera " + faltan + " segundos antes de pedir otro SMS.");
      await preparar();
      if (auth.currentUser) { recien = true; await cargarSocio(); return; }
      await conLimite(sdk.setPersistence(auth, $("acc-recordar").checked ? sdk.browserLocalPersistence : sdk.browserSessionPersistence));
      // Un verificador por página: crear otro sobre el mismo botón falla con «already been rendered» (#865).
      verificador ??= new sdk.RecaptchaVerifier(auth, "acc-enviar", { size: "invisible" });
      confirmacion = await conLimite(sdk.signInWithPhoneNumber(auth, "+52" + telefono, verificador), 60_000);
      reenviarDesde = Date.now() + 60_000;
      contarReenvio();
      pintar("invitado", "codigo");
      altFrente("Escribe tu código", "Lo enviamos por SMS al +52 " + telefono);
      mensaje("Revisa tus mensajes de texto.", true);
      otpIn.value = "";
      otpIn.focus({ preventScroll: true });
    });
  }
  function contarReenvio() {
    const boton = $("acc-reenviar");
    clearInterval(relojReenvio);
    const paso = () => {
      const faltan = Math.ceil((reenviarDesde - Date.now()) / 1000);
      boton.disabled = faltan > 0;
      boton.textContent = faltan > 0 ? "Reenviar código (" + faltan + " s)" : "Reenviar código";
      if (faltan <= 0) clearInterval(relojReenvio);
    };
    relojReenvio = setInterval(paso, 1000);
    paso();
  }

  telefonoIn.addEventListener("focus", () => { preparar().catch(() => { /* se explica al enviar */ }); });
  telefonoIn.addEventListener("input", () => { mensaje(); telefonoIn.removeAttribute("aria-invalid"); });
  $("acc-sms-form").addEventListener("submit", (ev) => { ev.preventDefault(); enviarSms($("acc-enviar")); });
  $("acc-reenviar").addEventListener("click", () => enviarSms($("acc-reenviar")).then(() => { if (reenviarDesde > Date.now()) contarReenvio(); }));
  $("acc-cambiar").addEventListener("click", () => {
    confirmacion = null;
    pintar("invitado");
    mensaje("Revisa el número. El reenvío estará disponible un minuto después del último SMS.", true);
    telefonoIn.focus({ preventScroll: true });
  });
  $("acc-code-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const codigo = otpIn.value.trim();
    if (!/^[0-9]{6}$/.test(codigo)) { mensaje("Escribe los 6 dígitos del código SMS."); otpIn.focus(); return; }
    ocupado($("acc-verificar"), "Entrando…", async () => {
      recien = true;
      await conLimite(confirmacion.confirm(codigo), 30_000);   // onAuthStateChanged carga el monedero
      otpIn.value = "";
    });
  });
  // Al teclear (o autollenar) el sexto dígito se envía solo.
  otpIn.addEventListener("input", () => {
    if (/^[0-9]{6}$/.test(otpIn.value.trim()) && !$("acc-verificar").disabled) $("acc-code-form").requestSubmit();
  });

  $("registro-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    ocupado($("reg-enviar"), "Creando tu membresía…", async () => {
      const codigo = config.referidos ? $("reg-referido").value.trim() : "";
      const r = await api("registro", { nombre: $("reg-nombre").value, acepta_bases: $("reg-acepta").checked,
        declara_mayor_edad: $("reg-acepta").checked, bases_version: config.bases_version,
        ...(codigo ? { referido_codigo: codigo } : {}) });
      recien = true;
      await cargarSocio();
      if (r.referido_otorgado) $("socio-msg").textContent = "¡Listo! Recibiste " + d(r.referido_otorgado) + " por unirte con un código.";
    });
  });

  $("acc-reintentar").addEventListener("click", () => { $("under-falla").hidden = true; reintentar(); });

  for (const boton of document.querySelectorAll("[data-salir]")) boton.addEventListener("click", () => ocupado(boton, "Cerrando sesión…", async () => {
    try { await api("codigo", undefined, "DELETE"); } catch { /* el código también vence en 5 minutos */ }
    await conLimite(sdk.signOut(auth));
    alCambiarSesion(null);
    mensaje("Cerraste tu sesión.", true);
    $("dolarones-title").focus();
  }, (texto) => { mensaje(texto); $("socio-msg").textContent = texto; }));

  // ---------- Hoja «Mis Dolarones» (chip de la cabecera) ----------
  // No se clona nada: el reverso y el detalle se mudan a la hoja y regresan al cerrarla.
  function devolver() {
    if (reverso.parentElement === tarjeta) return;
    tarjeta.append(reverso);
    $("card-under").append(extra);
    document.querySelector(".accordion-panel").prepend(detalle);
  }
  chip.addEventListener("click", () => {
    if (hoja.open) return;
    $("sheet-card-slot").append(reverso, extra);
    $("sheet-detail").append(detalle);
    reiniciarMonedero();   // cada vez que se abre, lo de las pestañas se vuelve a pedir
    hoja.showModal();
    const mio = turno;
    api("saldo").then((s) => { if (mio === turno) pintarSaldo(s); })
      .catch((e) => { if (mio !== turno) return; if (e.status === 401) sesionVencida(); else $("socio-msg").textContent = "No pudimos actualizar tu saldo. " + textoError(e); });
  });
  hoja.addEventListener("close", () => { devolver(); if (!chip.hidden) chip.focus({ preventScroll: true }); });

  // ---------- Pase para caja (mismo dibujo que app/public/portal.js) ----------
  function ocultarCodigo() {
    venceCodigo = 0;
    clearInterval(relojCodigo);
    $("codigo-panel").hidden = true;
    $("codigo-qr").replaceChildren();
    $("codigo-barras").replaceChildren();
    $("codigo-legible").textContent = "";
  }
  function cuentaRegresiva() {
    if (!venceCodigo) return;
    const restaMs = venceCodigo - Date.now();
    const segundos = Math.ceil(restaMs / 1000);
    if (segundos <= 0) { ocultarCodigo(); mensajeCodigo("Tu código venció. Genera uno nuevo."); return; }
    $("codigo-tiempo").textContent = "Vence en " + Math.floor(segundos / 60) + ":" + String(segundos % 60).padStart(2, "0");
    $("codigo-barra-fill").style.width = Math.max(0, Math.min(100, (restaMs / codigoTotalMs) * 100)) + "%";
  }
  function mensajeCodigo(texto = "") { $("codigo-msg").textContent = texto; }

  // Solo a petición: cada código invalida el anterior.
  function generarCodigo() {
    if (!dialogo.open) dialogo.showModal();
    return ocupado($("codigo-renovar"), "Generando tu código…", async () => {
      const mio = turno;
      const aceptaBases = basesPendientes;
      let r, qrcode, code128;
      try {
        [{ default: qrcode }, code128] = await conLimite(Promise.all([import("./vendor/qrcode-generator.js"), import("./code128.js")]));
        r = await api("codigo", aceptaBases ? { acepta_bases: true, bases_version: config.bases_version } : {});
      } catch (e) {
        if (e.status !== 429) ocultarCodigo();   // con 429 el anterior sigue vigente
        throw e;
      }
      if (mio !== turno) return;
      if (!/^DC-[A-Za-z0-9_-]{16}$/.test(r.codigo)) throw new Error("No se pudo generar el código. Intenta otra vez.");
      if (aceptaBases) {   // el servidor ya guardó la aceptación junto con este código
        basesPendientes = false;
        $("bases-nuevas").hidden = true;
        $("mostrar-codigo").textContent = BOTON_CODIGO;
        $("mostrar-codigo").removeAttribute("aria-describedby");
      }
      ocultarCodigo();
      const digitos = code128.codigoEnDigitos(r.codigo);
      const qr = qrcode(0, "M"); qr.addData(digitos, "Numeric"); qr.make();
      // margin 4 = zona muda mínima del estándar; el tamaño lo da el CSS.
      $("codigo-qr").innerHTML = qr.createSvgTag({ cellSize: 1, margin: 4, scalable: true });
      $("codigo-barras").innerHTML = code128.svgCode128(digitos, { alto: 24 });
      $("codigo-legible").textContent = r.codigo;
      $("codigo-importe").textContent = r.maximo ? "Puedes usar hasta " + d(r.maximo) + ". En caja te preguntan si los usas." : "Esta compra acumula Dolarones.";
      venceCodigo = Math.min(Date.parse(r.expira_en), Date.now() + 5 * 60_000);
      codigoTotalMs = Math.max(1000, venceCodigo - Date.now());
      $("codigo-panel").hidden = false;
      cuentaRegresiva();
      relojCodigo = setInterval(cuentaRegresiva, 1000);
      mensajeCodigo("Muestra tu código en caja.");
    }, mensajeCodigo);
  }
  $("mostrar-codigo").addEventListener("click", () => {
    if (venceCodigo > Date.now()) dialogo.showModal();
    else { ocultarCodigo(); generarCodigo(); }
  });
  $("codigo-renovar").addEventListener("click", generarCodigo);
  dialogo.addEventListener("close", () => { if (!reverso.inert) $("mostrar-codigo").focus({ preventScroll: true }); });

  // ---------- Bases y aviso de privacidad ----------
  for (const boton of document.querySelectorAll("[data-legal]")) boton.addEventListener("click", async () => {
    const clave = boton.getAttribute("data-legal");
    $("legal-title").textContent = clave === "bases" ? "Bases del programa Dolarones" : "Aviso de privacidad";
    $("legal-texto").textContent = "Cargando…";
    $("legal-dialogo").showModal();
    try { $("legal-texto").textContent = (await pedirConfig())[clave] || "No pudimos cargar este texto. Escríbenos por WhatsApp al 444 543 7754."; }
    catch (e) { $("legal-texto").textContent = textoError(e); }
  });

  // Con la marca, recupera la sesión sin que la pidan; mientras tanto el chip ocupa su lugar.
  if (marcado()) {
    chip.hidden = false;
    chip.disabled = true;
    chip.setAttribute("aria-label", "Cargando tus Dolarones");
    preparar().catch((e) => falla(textoError(e), () => location.reload()));
  }
})();
