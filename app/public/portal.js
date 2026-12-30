import qrcode from './vendor/qrcode-generator.js';
import { svgCode128, codigoEnDigitos, codigoDeDigitos } from './code128.js';
import { iniciarCatalogo } from './catalogo-ficha.js';
import { iniciarApartar } from './apartar.js';
import { iniciarCarrito, codigosDeUrl, codigosValidos, piezasDe } from './carrito.js';
import { iniciarApartados } from './apartados.js';
import { iniciarPagos } from './pagos.js';
import { iniciarPorPagar } from './pedidos-por-pagar.js';

const $ = (id) => document.getElementById(id);
const d = (c) => (c / 100).toLocaleString('es-MX', { maximumFractionDigits:2 }) + ' D';
const pesos = (c) => (c / 100).toLocaleString('es-MX', { style:'currency', currency:'MXN' });
const fecha = (iso) => new Date(iso).toLocaleDateString('es-MX', { timeZone:'America/Mexico_City' });
let perfil = null;   // { nombre, telefono } del socio con sesión (de /api/portal/yo): prellena el formulario de pago con tarjeta
let auth, sdk, config, confirmacion, verificador, siguiente = null, venceCodigo = 0, codigoTotalMs = 5 * 60_000, reenviarDesde = 0, socioListo = false, saldoCentavos = 0;
// #1195: el socio aceptó una versión anterior de las bases. Ya no se le detiene: ve las bases vigentes en una caja plegada
// y las acepta al pedir su código (el servidor registra la aceptación con ese mismo código).
let basesPendientes = false;
const BOTON_CODIGO = 'Mostrar mi código para caja', BOTON_CODIGO_Y_BASES = 'Mostrar mi código y aceptar las bases';
function pintarBasesPendientes(pendientes) {
  basesPendientes = pendientes;
  $('bases-nuevas').hidden = !pendientes;
  if (!pendientes) $('bases-nuevas-detalle').open = false;
  $('mostrar-codigo').textContent = pendientes ? BOTON_CODIGO_Y_BASES : BOTON_CODIGO;
  if (pendientes) $('mostrar-codigo').setAttribute('aria-describedby', 'bases-nuevas-nota');
  else $('mostrar-codigo').removeAttribute('aria-describedby');
}

// Vale de papel (Issue #258): su QR abre /v#<dígitos>. Se guarda en este teléfono hasta
// entrar o registrarse, y entonces pasa a la cuenta sin volver a escanear. El código va
// después de '#': nunca llega al servidor ni a sus registros.
const VALE = 'vale-pendiente';
const valePendiente = () => { try { return localStorage.getItem(VALE); } catch { return null; } };
function guardarVale(codigo) {
  try { codigo ? localStorage.setItem(VALE, codigo) : localStorage.removeItem(VALE); } catch { /* sin almacenamiento: sigue en memoria */ }
  valeEnMemoria = codigo;
  $('vale-aviso').hidden = !codigo;
}
let valeEnMemoria = null;
{
  const leido = codigoDeDigitos(location.hash.slice(1));
  if (leido?.startsWith('DP-')) { guardarVale(leido); history.replaceState(null, '', '/' + location.search); }
  else if (valePendiente()) guardarVale(valePendiente());
}
// Referidos (#489): el enlace /?r=DOL42K se guarda en este teléfono hasta registrarse. El código
// no es un secreto: solo dice quién invitó. Se precarga en el formulario y se puede borrar.
const REF = 'referido-pendiente';
const referidoPendiente = () => { try { return localStorage.getItem(REF) || ''; } catch { return ''; } };
function guardarReferido(codigo) {
  try { codigo ? localStorage.setItem(REF, codigo) : localStorage.removeItem(REF); } catch { /* sin almacenamiento: sigue en el campo */ }
}
{
  const leido = new URLSearchParams(location.search).get('r');
  if (leido && /^[A-Za-z0-9 -]{3,20}$/.test(leido)) {
    guardarReferido(leido.toUpperCase());
    // Solo se quita ?r=; conserva lo demás (p. ej. ?pieza=, que reabrirá la ficha: Issue #649).
    const url = new URL(location.href); url.searchParams.delete('r');
    history.replaceState(null, '', '/' + url.search + url.hash);
  }
  $('referido').value = referidoPendiente();
}
// Red de origen (#748): el utm_source del anuncio se recuerda en esta pestaña hasta registrarse. Solo dice de qué red llegó la visita.
const ORIGEN = 'origen-visita';
let origenVisita = new URLSearchParams(location.search).get('utm_source')?.slice(0, 40) ?? '';
try {
  if (origenVisita) sessionStorage.setItem(ORIGEN, origenVisita);
  else origenVisita = sessionStorage.getItem(ORIGEN) ?? '';
} catch { /* sin almacenamiento: vale lo que trae la URL */ }
// Catálogo (#649, D7, #1016): una sola sección a ancho completo. Sin sesión va debajo de registro; con sesión, debajo del monedero.
function ubicarCatalogo(dentroDelMonedero) {
  if (dentroDelMonedero) $('monedero').after($('catalogo'));
  else $('registro').after($('catalogo'));
}
function mostrarNavegacionSocio(activa) {
  $('nav-socio').hidden = !activa;
  $('mobile-dock').hidden = !activa;
  $('hdr-saldo').hidden = !activa;
  document.body.classList.toggle('con-sesion', activa);
  transferenciaSaldo.sincronizar(activa);
}
let enlaceReferido = '';
async function referidos() {
  try {
    const r = await api('referidos');
    $('referidos').hidden = !(r.habilitado && (r.puede_referir || r.mi_referido));
    $('ref-mio').hidden = !r.mi_referido;
    if (r.mi_referido) $('ref-mio').textContent = r.mi_referido.estado === 'liberado'
      ? 'Ya recibiste ' + d(r.premio) + ' por tu primera compra de ' + pesos(r.minimo_compra) + ' o más.'
      : 'Haz tu primera compra de ' + pesos(r.minimo_compra) + ' o más en la tienda y recibes ' + d(r.premio) + ' más.';
    $('ref-invita').hidden = !r.puede_referir;
    if (!r.puede_referir) return;
    enlaceReferido = location.origin + '/?r=' + r.codigo;
    $('ref-codigo').textContent = r.codigo;
    $('ref-cuenta').textContent = r.este_mes + ' de ' + r.maximo + ' invitados este mes · ' + r.liberados + ' con su primera compra' +
      (r.pendientes ? ' · ' + r.pendientes + ' por comprar' : '');
    $('ref-whatsapp').href = 'https://wa.me/?text=' + encodeURIComponent('Únete a Dolarones de El Dolarón con mi código ' + r.codigo + ' y recibe 50 D: ' + enlaceReferido);
  } catch { $('referidos').hidden = true; /* Sin referidos, el monedero sigue igual. */ }
}
async function pasarVale() {
  const codigo = valeEnMemoria;
  if (!codigo) return;
  try {
    const r = await api('vale', { codigo });
    guardarVale(null);
    estado(r.ya_estaba ? 'Ese vale ya estaba en tu cuenta.'
      : '¡Listo! Pasamos ' + d(r.importe) + ' a tu cuenta. Los puedes usar desde el ' + fecha(r.disponible_desde) + '.');
    await actualizarSaldo();
    siguiente = null;
    await recibos();
  } catch (e) {
    // Vencido, usado, de otra cuenta o tope semanal: reintentar no cambia nada. Sin red o sesión, se queda.
    if (e.status >= 400 && e.status < 500 && e.status !== 401) guardarVale(null);
    estado(e.message, true);
  }
}
function estado(mensaje = '', error = false) {
  $('estado').textContent = mensaje;
  $('estado').classList.toggle('error', error);
}
async function api(ruta, body, method = body === undefined ? 'GET' : 'POST') {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error('Vuelve a iniciar sesión.');
  const r = await fetch('/api/portal/' + ruta, { method,
    headers:{ authorization:'Bearer ' + token, 'content-type':'application/json' },
    body:body === undefined ? undefined : JSON.stringify(body), cache:'no-store' });
  const datos = await r.json();
  if (!r.ok) throw Object.assign(new Error(datos.error || 'No se pudo completar. Intenta de nuevo.'), { status:r.status, datos });
  return datos;
}
function ocultarCodigo() {
  venceCodigo = 0;
  $('codigo-panel').hidden = true;
  $('barcode').replaceChildren();
  $('codigo-legible').textContent = '';
  $('codigo-barra-fill').style.width = '100%';
  if ($('codigo-dialogo').open) $('codigo-dialogo').close();
}
function errorDeAuth(error) {
  // fetch() e import() sin red lanzan TypeError con el texto del navegador, en inglés (#1192).
  if (error instanceof TypeError) { console.error(error); return 'No hay conexión. Revisa tu internet o cambia entre Wi-Fi y datos, e intenta otra vez.'; }
  return ({
    'auth/invalid-verification-code':'El código SMS no coincide. Revísalo e intenta otra vez.',
    'auth/code-expired':'El código SMS venció. Solicita otro.',
    'auth/too-many-requests':'Se hicieron demasiados intentos. Espera unos minutos antes de reintentar.',
    'auth/quota-exceeded':'No se pueden enviar códigos en este momento. Intenta más tarde.',
    'auth/invalid-phone-number':'Escribe un número mexicano de 10 dígitos.',
    'auth/captcha-check-failed':'Repite la verificación de seguridad.',
    'auth/network-request-failed':'No hay conexión. Revisa tu red e intenta otra vez.',
  })[error.code] || error.message || 'No se pudo entrar. Intenta de nuevo.';
}
// Apartar (#668, #681): sin sesión de socio, el resumen manda al registro y, al terminar, vuelve a las mismas piezas.
// Las piezas pendientes (una o varias) esperan en sessionStorage: también las que llegan del sitio con ?carrito=.
const APARTAR = 'apartar-pieza';
function guardarPendientes(codigos) {
  try { sessionStorage.setItem(APARTAR, codigos.join(',')); } catch { /* sin almacenamiento: tendrá que volver a abrir el carrito */ }
}
function irAAcceso(codigos) {
  guardarPendientes(codigos);
  $('ficha-dialogo').close();
  $('carrito-dialogo').close();
  const destino = [$('registro'), $('acceso')].find((s) => !s.hidden) ?? $('estado');
  destino.scrollIntoView({ behavior:'smooth', block:'start' });
}
function piezasPendientes() {
  try { const lista = (sessionStorage.getItem(APARTAR) || '').split(','); sessionStorage.removeItem(APARTAR); return codigosValidos(lista); }
  catch { return []; }
}
// Abre el resumen de apartar con las piezas que siguen disponibles; las vendidas salen del carrito.
async function abrirResumen(codigos) {
  const { disponibles, vendidas, fallaron } = await piezasDe(codigos);
  carrito.quitar(vendidas);
  if (fallaron.length) { estado('No pudimos revisar tus piezas. Revisa tu red y abre el carrito otra vez.', true); return; }
  if (!disponibles.length) { estado('Esas piezas ya se vendieron. Mira lo nuevo en el catálogo.', true); return; }
  apartador.abrir(disponibles, codigos.length > 1 ? 'carrito' : 'comprar_ya');
}
function abrirPendientes() {
  const codigos = piezasPendientes();
  if (codigos.length) abrirResumen(codigos);
}
async function cargarCuenta() {
  const uid = auth.currentUser?.uid;
  socioListo = false;
  ocultarCodigo();
  $('recibos').replaceChildren();
  siguiente = null;
  try {
    const yo = await api('yo');
    if (!uid || uid !== auth.currentUser?.uid) return;
    $('acceso').hidden = true;
    $('registro').hidden = true;
    ubicarCatalogo(false);   // el monedero se oculta mientras recarga: el catálogo no
    $('monedero').hidden = true;
    mostrarNavegacionSocio(false);
    $('salir').hidden = false;
    pintarBasesPendientes(yo.bases_version !== config.bases_version);
    guardarReferido(null);
    perfil = { nombre: yo.nombre, telefono: yo.telefono };
    $('titular').textContent = yo.nombre;
    $('numero').textContent = '#' + yo.numero;
    await actualizarSaldo();
    await recibos();
    if (uid !== auth.currentUser?.uid) return;
    $('monedero').hidden = false;
    mostrarNavegacionSocio(true);
    estado();
    referidos();
    misApartados.cargar();
    ubicarCatalogo(true);
    socioListo = true;
    abrirPendientes();
    // Pasar un vale sigue pidiendo las bases vigentes: espera en este teléfono hasta que las acepte con su código.
    if (basesPendientes) { if (valeEnMemoria) estado('Para pasar tu vale a tu cuenta, toca «' + BOTON_CODIGO_Y_BASES + '».'); }
    else await pasarVale();
  } catch (e) {
    if (!uid || uid !== auth.currentUser?.uid) return;
    ubicarCatalogo(false);
    $('monedero').hidden = true;
    mostrarNavegacionSocio(false);
    $('registro').hidden = e.status !== 404 || !config.registro_abierto;
    $('acceso').hidden = true;
    $('salir').hidden = false;
    estado(e.status === 404 ? (config.registro_abierto ? 'Completa tu membresía para continuar.' : 'Las nuevas membresías todavía no están abiertas.') : errorDeAuth(e), e.status !== 404);
  }
}
// Promo de noviembre (#684): sin promo_meta (apagada o fuera de fechas) la sección no existe.
function pintarPromo(p) {
  $('promo-meta').hidden = !p;
  if (!p) return;
  const bloque = p.acumulado % p.meta;
  $('promo-texto').textContent = 'Llevas ' + pesos(bloque) + ' de ' + pesos(p.meta) + ' en noviembre' +
    (p.acumulado >= p.meta ? ' (pagaste ' + pesos(p.acumulado) + ' en total)' : '') +
    '. Te faltan ' + pesos(p.meta - bloque) + ' para ganar ' + d(p.bono) + (p.bonos ? ' más.' : '.');
  $('promo-barra').value = bloque / p.meta;
  $('promo-barra').setAttribute('aria-valuetext', pesos(bloque) + ' de ' + pesos(p.meta));
  $('promo-bonos').textContent = p.bonos
    ? 'Bonos ganados: ' + p.bonos + ' (' + d(p.bonos * p.bono) + '). Cada ' + pesos(p.meta) + ' en dinero suma otro.'
    : 'Aún no ganas bono. Cada ' + pesos(p.meta) + ' que pagues en dinero este mes suma ' + d(p.bono) + ', sin tope.';
}
// Anuncio de una promoción (#777): el mismo que sale en eldolaron.com, escrito por gerencia en /cm. Sin uno vigente, o si no carga, no se ve.
function pintarAvisoPromo(p) {
  $('aviso-promo').hidden = !p;
  if (!p) return;
  $('aviso-promo-titulo').textContent = p.titulo;
  $('aviso-promo-hasta').textContent = 'Hasta el ' + new Date(p.hasta + 'T12:00:00Z').toLocaleDateString('es-MX', { timeZone:'UTC', day:'numeric', month:'short' });
  $('aviso-promo-oferta').textContent = p.oferta;
  $('aviso-promo-condiciones').textContent = p.condiciones;
  $('aviso-promo-enlace').hidden = !p.enlace;
  if (p.enlace) { $('aviso-promo-enlace').textContent = p.enlace.texto + ' →'; $('aviso-promo-enlace').href = p.enlace.url; }
}
async function avisoPromo() {
  let p = null;
  try {
    const r = await fetch('/api/catalogo/promocion', { signal:AbortSignal.timeout?.(4000) });
    if (r.ok) p = (await r.json()).promocion;
  } catch { /* sin red o tarde: el portal sigue igual */ }
  pintarAvisoPromo(p);
}
async function actualizarSaldo() {
  const s = await api('saldo');
  saldoCentavos = Number(s.disponible_total) || 0;
  const textoSaldo = d(saldoCentavos);
  $('saldo').textContent = textoSaldo;
  $('hdr-saldo-valor').textContent = textoSaldo;
  $('hdr-saldo').setAttribute('aria-label', 'Saldo disponible: ' + textoSaldo + '. Ir a mi monedero');
  $('saldo-compras').textContent = d(s.disponible_compras);
  $('saldo-regalo').textContent = d(s.regalo_sujeto_minimo);
  $('saldo-pendiente').textContent = d(s.por_liberar);
  $('minimo').hidden = !s.regalo_sujeto_minimo;
  pintarPromo(s.promo_meta);
  $('vencimientos').replaceChildren(...s.lotes.map((l) => {
    const li = document.createElement('li');
    li.textContent = d(l.restante) + (l.origen === 'regalo' ? ' de apertura' : l.origen === 'referido' ? ' por referidos' : l.origen === 'promo' ? ' de bono de noviembre' : l.origen === 'reinauguracion' ? ' de bono de reinauguración' : l.origen === 'reto' ? ' por retos' : ' por compras') +
      ' · vence ' + fecha(l.vence_en) + (Date.parse(l.disponible_desde) > Date.now() ? ' · disponible desde ' + fecha(l.disponible_desde) : '');
    return li;
  }));
  if (!s.lotes.length) $('vencimientos').textContent = 'Aún no tienes saldo vigente.';
}
async function recibos() {
  const pagina = await api('recibos?limit=10' + (siguiente ? '&cursor=' + encodeURIComponent(siguiente) : ''));
  if (!siguiente) $('recibos').replaceChildren();
  for (const r of pagina.recibos) {
    const boton = document.createElement('button');
    boton.type = 'button';
    const dia = document.createElement('span'), monto = document.createElement('strong');
    dia.textContent = fecha(r.creado_en) + (r.cancelada ? ' · cancelada' : '');
    monto.textContent = pesos(r.total);
    boton.append(dia, monto);
    boton.addEventListener('click', () => abrirRecibo(r.id));
    $('recibos').append(boton);
  }
  if (!$('recibos').childElementCount) $('recibos').textContent = 'Aquí aparecerán tus compras identificadas en caja.';
  siguiente = pagina.siguiente;
  $('mas-recibos').hidden = !siguiente;
}
async function abrirRecibo(id) {
  const uid = auth.currentUser?.uid;
  try {
    const r = await api('recibos/' + encodeURIComponent(id));
    if (!uid || uid !== auth.currentUser?.uid) return;
    const textos = [fecha(r.creado_en) + (r.cancelada ? ' · Compra cancelada' : ''),
      ...r.lineas.map((l) => l.nombre + ' × ' + l.cantidad + ' · ' + pesos(l.precio * l.cantidad)),
      'Total: ' + pesos(r.total), 'Dolarones usados: ' + d(r.d_usados),
      'Pagado en dinero: ' + pesos(r.pago_monetario), 'Forma de pago: ' + r.forma_pago,
      'Dolarones ganados: ' + d(r.d_ganados) + (r.cancelada ? ' (cancelados)' : ''),
      ...(r.d_bonos > 0 ? ['Bonos de esta compra: ' + d(r.d_bonos)] : [])];   // #1161 (VEN-13): promoción, reinauguración o referido
    $('detalle-recibo').replaceChildren(...textos.map((texto) => {
      const p = document.createElement('p'); p.textContent = texto; return p;
    }));
    $('recibo-dialogo').showModal();
  } catch (e) { estado(errorDeAuth(e), true); }
}
async function accion(boton, trabajo) {
  boton.disabled = true; estado('Procesando…');
  try { await trabajo(); } catch (e) { estado(errorDeAuth(e), true); }
  finally { boton.disabled = false; }
}
$('telefono-form').addEventListener('submit', (e) => {
  e.preventDefault();
  accion($('enviar'), async () => {
    if (Date.now() < reenviarDesde) throw new Error('Espera un minuto antes de pedir otro SMS.');
    await sdk.setPersistence(auth, $('recordar').checked ? sdk.browserLocalPersistence : sdk.browserSessionPersistence);
    // Un verificador por página: con reCAPTCHA invisible, crear otro sobre el mismo botón falla con «already been rendered» (#865).
    verificador ??= new sdk.RecaptchaVerifier(auth, 'enviar', { size:'invisible' });
    confirmacion = await sdk.signInWithPhoneNumber(auth, '+52' + $('telefono').value.trim(), verificador);
    reenviarDesde = Date.now() + 60_000;
    $('destino-sms').textContent = 'Enviamos un código al +52 ' + $('telefono').value.trim();
    $('telefono-form').hidden = true; $('sms-form').hidden = false; $('sms').focus();
    estado('Revisa tus mensajes de texto.');
  });
});
$('sms-form').addEventListener('submit', (e) => {
  e.preventDefault();
  accion($('verificar'), async () => {
    await confirmacion.confirm($('sms').value.trim());
    $('sms').value = '';
  });
});
// Al teclear (o autollenar) el sexto dígito se envía solo; el botón queda para quien pegue el código.
$('sms').addEventListener('input', () => {
  if (/^[0-9]{6}$/.test($('sms').value.trim()) && !$('verificar').disabled) $('sms-form').requestSubmit();
});
$('cambiar-telefono').addEventListener('click', () => {
  confirmacion = null; $('sms').value = '';
  $('sms-form').hidden = true; $('telefono-form').hidden = false; $('telefono').focus();
  estado('Revisa el número. El reenvío estará disponible un minuto después del último SMS.');
});
$('registro-form').addEventListener('submit', (e) => {
  e.preventDefault();
  accion($('registrar'), async () => {
    const codigo = config.referidos ? $('referido').value.trim() : '';
    const r = await api('registro', { nombre:$('nombre').value, acepta_bases:$('acepta').checked,
      declara_mayor_edad:$('acepta').checked, bases_version:config.bases_version,
      ...(codigo ? { referido_codigo:codigo } : {}), ...(origenVisita ? { origen:origenVisita } : {}) });
    guardarReferido(null);
    await cargarCuenta();
    if (r.referido_otorgado) estado('¡Listo! Recibiste ' + d(r.referido_otorgado) + ' por unirte con un código.');
  });
});
$('ver-aviso').addEventListener('click', () => {
  $('aviso').open = true; $('aviso').scrollIntoView({ behavior:'smooth', block:'start' });
});
$('codigo-form').addEventListener('submit', (e) => {
  e.preventDefault();
  accion($('mostrar-codigo'), async () => {
    const uid = auth.currentUser?.uid;
    ocultarCodigo();
    const aceptaBases = basesPendientes;
    const r = await api('codigo', aceptaBases ? { acepta_bases:true, bases_version:config.bases_version } : {});
    if (!uid || uid !== auth.currentUser?.uid) return;
    if (!/^DC-[A-Za-z0-9_-]{16}$/.test(r.codigo)) throw new Error('No se pudo generar el código. Intenta otra vez.');
    if (aceptaBases) pintarBasesPendientes(false);   // el servidor ya guardó la aceptación junto con este código
    const digitos = codigoEnDigitos(r.codigo);
    const qr = qrcode(0, 'M'); qr.addData(digitos, 'Numeric'); qr.make();
    // margin 4 = zona muda mínima del estándar; el tamaño lo da el CSS.
    $('qr').innerHTML = qr.createSvgTag({ cellSize:1, margin:4, scalable:true });
    $('barcode').innerHTML = svgCode128(digitos, { alto:24 });
    $('codigo-legible').textContent = r.codigo;
    $('codigo-importe').textContent = r.maximo ? 'Puedes usar hasta ' + d(r.maximo) + '. En caja te preguntan si los usas.' : 'Esta compra acumula Dolarones.';
    venceCodigo = Math.min(Date.parse(r.expira_en), Date.now() + 5 * 60_000);
    codigoTotalMs = Math.max(1000, venceCodigo - Date.now());
    $('codigo-panel').hidden = false;
    if (!$('codigo-dialogo').open) $('codigo-dialogo').showModal();
    cuentaRegresiva(); estado('Muestra tu código en caja.');
    if (aceptaBases && valeEnMemoria) await pasarVale();
  });
});
$('codigo-cerrar').addEventListener('click', () => $('codigo-dialogo').close());
$('codigo-dialogo').addEventListener('click', (ev) => { if (ev.target === $('codigo-dialogo')) $('codigo-dialogo').close(); });
$('dock-codigo').addEventListener('click', () => {
  if (venceCodigo > Date.now() && !$('codigo-panel').hidden) {
    if (!$('codigo-dialogo').open) $('codigo-dialogo').showModal();
  } else if (basesPendientes) {
    // El botón «Código» del dock no dice que acepta las bases: lleva al botón que sí lo dice (#1195).
    $('codigo-form').scrollIntoView({ behavior:'smooth', block:'center' });
    $('mostrar-codigo').focus({ preventScroll:true });
  } else $('codigo-form').requestSubmit();
});
function cuentaRegresiva() {
  if (!venceCodigo) return;
  const restaMs = venceCodigo - Date.now();
  const segundos = Math.ceil(restaMs / 1000);
  if (segundos <= 0) { ocultarCodigo(); estado('Tu código venció. Genera uno nuevo.'); return; }
  $('codigo-tiempo').textContent = 'Vence en ' + Math.floor(segundos / 60) + ':' + String(segundos % 60).padStart(2, '0');
  $('codigo-barra-fill').style.width = Math.max(0, Math.min(100, (restaMs / codigoTotalMs) * 100)) + '%';
}
setInterval(cuentaRegresiva, 1000);
$('ref-copiar').addEventListener('click', () => accion($('ref-copiar'), async () => {
  await navigator.clipboard.writeText(enlaceReferido);
  estado('Enlace copiado.');
}));
$('reintentar').addEventListener('click', () => location.reload());
$('actualizar').addEventListener('click', () => accion($('actualizar'), cargarCuenta));
$('mas-recibos').addEventListener('click', () => accion($('mas-recibos'), async () => { await recibos(); estado(); }));
$('salir').addEventListener('click', () => accion($('salir'), async () => {
  try { await api('codigo', undefined, 'DELETE'); } catch { /* El código también vence en 5 minutos. */ }
  await sdk.signOut(auth);
}));

// Animación tipo transferencia de dinero al bajar/subir pantalla (#1016):
// Arco punteado + 3 monedas «D» + odómetro sincronizado hacia la pastilla anclada (GPU-only, respeta reduced-motion).
const transferenciaSaldo = (() => {
  const heroNum = $('saldo'), pill = $('hdr-saldo'), pillNum = $('hdr-saldo-valor');
  const pillCoin = pill?.querySelector('.hdr-saldo-coin'), masthead = document.querySelector('.masthead');
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let anclado = false, activos = [], odoRaf = 0, scrollRaf = 0;

  function limpiar() {
    if (odoRaf) { cancelAnimationFrame(odoRaf); odoRaf = 0; }
    for (const item of activos) { try { item.anim?.cancel(); } catch {} item.el?.remove(); }
    activos = [];
    pill?.classList.remove('recibido');
    heroNum?.classList.remove('recibido');
  }
  const puntoCurva = (t, p0, cp, p1) => {
    const u = 1 - t;
    return { x: u * u * p0.x + 2 * u * t * cp.x + t * t * p1.x, y: u * u * p0.y + 2 * u * t * cp.y + t * t * p1.y };
  };
  function lanzarTrazo(p0, cp, p1, dur) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'd-transfer-trail'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', `M ${p0.x} ${p0.y} Q ${cp.x} ${cp.y} ${p1.x} ${p1.y}`);
    path.setAttribute('fill', 'none'); path.setAttribute('stroke', '#16366B');
    path.setAttribute('stroke-width', '2'); path.setAttribute('stroke-dasharray', '5 6'); path.setAttribute('stroke-linecap', 'round');
    svg.append(path); document.body.append(svg);
    const anim = svg.animate([{ opacity:0 }, { opacity:0.42, offset:0.28 }, { opacity:0.35, offset:0.72 }, { opacity:0 }],
      { duration:dur + 110, easing:'ease-out', fill:'forwards' });
    activos.push({ el:svg, anim });
    anim.onfinish = () => svg.remove();
  }
  function transferir(haciaBarra) {
    limpiar();
    anclado = haciaBarra;
    const total = saldoCentavos;
    if (reduceMotion?.matches || !document.body.animate || total <= 0) {
      pill.classList.toggle('visible', haciaBarra);
      heroNum.classList.toggle('transferido', haciaBarra);
      heroNum.textContent = d(total); pillNum.textContent = d(total);
      return;
    }
    const headerBottom = masthead.getBoundingClientRect().bottom;
    const heroRect = heroNum.getBoundingClientRect();
    const pillRect = (pillCoin || pillNum).getBoundingClientRect();
    if (!heroRect.height || !pillRect.height) {
      pill.classList.toggle('visible', haciaBarra);
      heroNum.classList.toggle('transferido', haciaBarra);
      return;
    }
    const pHero = { x:heroRect.left + heroRect.width * 0.5, y:Math.max(heroRect.top + heroRect.height * 0.5, headerBottom + 22) };
    const pPill = { x:pillRect.left + pillRect.width * 0.5, y:pillRect.top + pillRect.height * 0.5 };
    const p0 = haciaBarra ? pHero : pPill, p1 = haciaBarra ? pPill : pHero;
    const cp = {
      x:Math.max(24, Math.min(window.innerWidth - 24, (p0.x + p1.x) / 2 + (haciaBarra ? 48 : -48))),
      y:Math.max(18, (p0.y + p1.y) / 2 - 36),
    };
    pill.classList.toggle('visible', haciaBarra);
    heroNum.classList.toggle('transferido', haciaBarra);
    const DUR = 290, STAGGER = 52, MONEDAS = 3, PASOS = 12;
    lanzarTrazo(p0, cp, p1, DUR + STAGGER * (MONEDAS - 1));
    for (let i = 0; i < MONEDAS; i++) {
      const token = document.createElement('span');
      token.className = 'd-token-fly'; token.setAttribute('aria-hidden', 'true'); token.textContent = 'D';
      document.body.append(token);
      const frames = [];
      for (let s = 0; s <= PASOS; s++) {
        const t = s / PASOS, pt = puntoCurva(t, p0, cp, p1);
        const sc = haciaBarra ? 1.06 - 0.34 * t : 0.72 + 0.34 * t;
        const rot = (haciaBarra ? 1 : -1) * Math.sin(t * Math.PI) * 18;
        const op = t < 0.12 ? t / 0.12 : t > 0.88 ? (1 - t) / 0.12 : 1;
        frames.push({ transform:`translate3d(${pt.x}px, ${pt.y}px, 0) scale(${sc.toFixed(3)}) rotate(${rot.toFixed(1)}deg)`, opacity:op });
      }
      const anim = token.animate(frames, { duration:DUR, delay:i * STAGGER, easing:'cubic-bezier(.22, .68, .32, 1)', fill:'both' });
      activos.push({ el:token, anim });
      anim.onfinish = () => {
        token.remove();
        if (i === MONEDAS - 1) {
          const receptor = haciaBarra ? pill : heroNum;
          receptor.classList.remove('recibido'); void receptor.offsetWidth; receptor.classList.add('recibido');
        }
      };
    }
    const inicio = performance.now(), durOdo = DUR + STAGGER * (MONEDAS - 1);
    const paso = (ahora) => {
      const raw = Math.min(1, (ahora - inicio) / durOdo), k = 1 - Math.pow(1 - raw, 4);
      if (haciaBarra) { pillNum.textContent = d(Math.round((total * k) / 100) * 100); heroNum.textContent = d(Math.round((total * (1 - k)) / 100) * 100); }
      else { heroNum.textContent = d(Math.round((total * k) / 100) * 100); pillNum.textContent = d(Math.round((total * (1 - k)) / 100) * 100); }
      if (raw < 1) odoRaf = requestAnimationFrame(paso);
      else { odoRaf = 0; heroNum.textContent = d(total); pillNum.textContent = d(total); }
    };
    odoRaf = requestAnimationFrame(paso);
  }
  function revisar(silencioso = false) {
    scrollRaf = 0;
    if (!heroNum || !pill || !masthead || $('monedero').hidden) {
      limpiar(); anclado = false;
      pill?.classList.remove('visible'); heroNum?.classList.remove('transferido');
      return;
    }
    const headerBottom = masthead.getBoundingClientRect().bottom;
    const rect = heroNum.getBoundingClientRect();
    const deberiaAnclar = anclado ? rect.top < headerBottom + 20 : rect.top <= headerBottom + 4;
    if (deberiaAnclar === anclado) return;
    if (silencioso) {
      anclado = deberiaAnclar;
      pill.classList.toggle('visible', anclado);
      heroNum.classList.toggle('transferido', anclado);
      heroNum.textContent = d(saldoCentavos); pillNum.textContent = d(saldoCentavos);
      return;
    }
    transferir(deberiaAnclar);
  }
  window.addEventListener('scroll', () => { if (!scrollRaf) scrollRaf = requestAnimationFrame(() => revisar(false)); }, { passive:true });
  window.addEventListener('resize', () => revisar(true), { passive:true });
  return { sincronizar(activa) { if (!activa) { limpiar(); anclado = false; pill?.classList.remove('visible'); heroNum?.classList.remove('transferido'); } else revisar(true); } };
})();

// El catálogo es público: arranca aunque el monedero no esté disponible.
// #1130: los pedidos por pagar de este navegador (con o sin sesión): no dependen de Firebase ni del monedero.
iniciarPorPagar();
avisoPromo();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') avisoPromo(); });   // una pestaña abierta días no deja un anuncio vencido
// «Ya pagué» (#670): la hoja de pago la abren «Mis apartados» y la confirmación de apartar; al mandar, la lista se refresca.
const pagos = iniciarPagos({ api, token:() => auth.currentUser?.getIdToken(), alReportar:() => misApartados.cargar() });
const misApartados = iniciarApartados({ api, alPagar:(info) => pagos.abrir(info) });
// Carrito (#681): el resumen (apartar.js) sirve a «Comprar ya» y a «Apartar todo»; apartar una pieza o saber que se vendió la saca del carrito.
const apartador = iniciarApartar({ api, estaListo:() => socioListo, irAAcceso, alTerminar:() => { $('ficha-dialogo').close(); $('carrito-dialogo').close(); },
  alApartar:(codigos) => carrito.quitar(codigos), alAgotarse:(codigos) => carrito.quitar(codigos),
  alPagar:(info) => pagos.abrir(info),
  conTarjeta:() => config?.pago_tarjeta === true, datosSocio:() => perfil,   // #1118: la config llega después de crear la hoja
  alVerApartados: async () => { await misApartados.cargar(); $('apartados').scrollIntoView({ behavior:'smooth', block:'start' }); } });
const carrito = iniciarCarrito({ alApartar:(piezas) => apartador.abrir(piezas, 'carrito') });
$('hdr-carrito').addEventListener('click', () => carrito.abrir());
iniciarCatalogo({ comprar:(pieza) => apartador.abrir([pieza], 'comprar_ya'), carrito });
// Del sitio llega ?carrito=ED-1,ED-2 («Comprar ya» o «Apartar todo»): se suma al carrito de aquí y, en cuanto se sabe si hay sesión,
// abre el resumen de esas piezas (con sesión, directo; sin sesión, con el aviso de registro). Se quita de la URL para no repetirlo al recargar.
{
  const url = new URL(location.href);
  const llegada = codigosDeUrl(location.search);
  if (url.searchParams.has('carrito')) { url.searchParams.delete('carrito'); history.replaceState(null, '', '/' + url.search + url.hash); }
  if (llegada.length) { carrito.sumar(llegada); guardarPendientes(llegada); }
}

try {
  const r = await fetch('/api/portal/config', { cache:'no-store' });
  if (!r.ok) throw new Error('El monedero no está disponible. Intenta más tarde.');
  config = await r.json();
  $('texto-bases').textContent = config.bases;
  $('texto-bases-nuevas').textContent = config.bases;   // #1195: la caja plegada muestra el mismo texto vigente, literal
  $('texto-aviso').textContent = config.aviso;
  $('legal').hidden = !config.bases || !config.aviso;
  $('referido-campo').hidden = !config.referidos;
  // #1161 (VEN-14, PED-08): «¿Dónde recoges?» con las tiendas de TIENDAS (una sola fuente: la config del portal).
  if (Array.isArray(config.tiendas) && config.tiendas.length)
    $('apartar-recoge').replaceChildren(...config.tiendas.map((t) => new Option(t.nombre, t.clave)));
  if (!config.firebase) throw new Error('Estamos preparando tu monedero. El acceso aún no está disponible.');
  const app = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js');
  sdk = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js');
  auth = sdk.getAuth(app.initializeApp(config.firebase));
  auth.languageCode = 'es';
  sdk.onAuthStateChanged(auth, (user) => {
    ocultarCodigo();
    if (user) { cargarCuenta(); return; }
    socioListo = false;
    perfil = null;
    saldoCentavos = 0;
    misApartados.limpiar();
    ubicarCatalogo(false);
    $('monedero').hidden = true; $('registro').hidden = true; $('salir').hidden = true;
    mostrarNavegacionSocio(false);
    $('acceso').hidden = false; $('telefono-form').hidden = false; $('sms-form').hidden = true;
    $('titular').textContent = ''; $('recibos').replaceChildren();
    $('recibo-dialogo').close(); $('detalle-recibo').replaceChildren();
    estado();
    abrirPendientes();   // sin sesión: el resumen de lo que llegó del sitio, con el aviso de registro
  });
} catch (e) {
  // Sin Firebase no hay formulario de entrada. Recargar, no repetir el import: el navegador puede recordar el módulo fallido (#1192).
  estado(errorDeAuth(e), true);
  $('reintentar').hidden = false;
}
