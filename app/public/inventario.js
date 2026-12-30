import { escucharLector } from './lector.js';
import { api, crearFicha, pesos, resolverRepetida } from './ficha.js';
import { $, nodo, boton, mensaje, hoja, confirmar, prepararHoja, stepper, cerrarHoja, ponerNeutro, bloquear } from './inventario-ui.js';
import { montarPrecio, refrescarPrecios } from './inventario-precio.js';
import { crearEnfocado } from './inventario-enfocado.js';
import { avisoPC } from './envio-etiquetas.js';
import { espejoEncendido, fijarEspejo, textoChip } from './espejo-captura.js';
import { crearRegistroBusqueda } from './registro-busqueda.js';

prepararHoja();
const registro = crearRegistroBusqueda('inventario');   // #1094: qué se busca en Buscar, una vez por intención
const pc = () => matchMedia('(min-width:1000px)').matches;
const identidad = await api('/api/yo');
const modos = identidad.modos_inventario || [];
if (!modos.length) location.replace('/sin-acceso');
const dueno = identidad.usuario?.roles.includes('dueno');
const nombreCentral = identidad.tiendas?.[0]?.nombre ?? 'Soledad';   // #1161: la tienda central va primero en TIENDAS
const entrenamiento = identidad.entrenamiento === true;   // #1075: solo captura; nada se imprime hasta que gerencia aprueba
if (entrenamiento) (await import('./etiquetera.js')).forzarNoImprime();
let modo, siguiente = null, consulta = '', generacion = 0, cambioModo = 0, apagar = null, piezaActual = null, filtroTimer, cargando = false;
const modulos = new Map(), activos = new Map();
// #969: la foto de una pieza sin código (Mercancía) es de gerencia; FEP (`finanzas`) no tiene manifiesto y captura solo con foto.
const fotoSinCodigo = dueno || entrenamiento || identidad.usuario?.roles.includes('finanzas') === true;   // entrenamiento (#1075): la foto sin código nace por aprobar
// Sin red, el celular encola la foto; la PC no encola nada y solo puede esperar (#967).
const sinRedCaptura = () => pc() || !fotoSinCodigo ? 'Sin red · espera la señal' : 'Sin red · toma foto';
let audioCtx = null;
function avisoFisico(tipo) {
  try {
    if (localStorage.getItem('inventario-vibracion') !== 'false') {
      navigator.vibrate?.(tipo === 'ok' ? 40 : [40, 40, 40]);
    }
    if (localStorage.getItem('inventario-sonido') !== 'false') {
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctx) return;
      audioCtx ??= new Ctx();
      if (audioCtx.state === 'suspended') void audioCtx.resume();
      const ahora = audioCtx.currentTime;
      const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tipo === 'ok' ? 880 : 440, ahora);
      gain.gain.setValueAtTime(0.08, ahora);
      gain.gain.exponentialRampToValueAtTime(0.001, ahora + (tipo === 'ok' ? 0.12 : 0.18));
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(ahora); osc.stop(ahora + 0.19);
    }
  } catch { /* sin audio o vibración en este aparato */ }
}
const foco = () => { if (pc()) { $('consulta').focus({ preventScroll:true }); $('consulta').select(); } };
const ficha = crearFicha({ mensaje, confirmar, integrada:true, antesCamara:apagarCamaras, tiendas:identidad.tiendas, tiendaCuenta:identidad.tienda ?? '',   // #1161
  alRepetida:(origen,destino,upc) => resolverRepetida(origen,destino,{...contexto,cerrar:cerrarHoja,upc,alTerminar:id=>ficha.abrir(id)}), elegirMotivo:() => new Promise(resolve => {
  const c=nodo('div',undefined,'chips');
  for(const [valor,texto] of [['correccion','Corrección'],['merma','Merma'],['robo','Robo'],['entrada','Entrada']]) c.append(boton(texto,()=>{ resolve(valor);cerrarHoja(); }));
  hoja('Motivo',c);$('hoja').addEventListener('close',()=>resolve(null),{once:true});
}), alAbrir(p, datos) {
  piezaActual = p; document.body.classList.add('con-ficha'); registro.enviar();   // abrir un resultado cierra la búsqueda (#1094)
  montarPrecio(contexto, $('bloque-precio'), p, datos?.solicitud_precio ?? null);
  $('solo-consulta').hidden = dueno || identidad.usuario?.editar_inventario === true;
  for (const b of document.querySelectorAll('.resultado')) b.setAttribute('aria-current', String(b.dataset.id === p.id));
  $('acciones-ficha').replaceChildren();
  // #724: con menos de 3 existencias es obligatorio confirmar en piso; desde 3 existencias también se puede marcar como verificada.
  if (p.stock > 0) $('acciones-ficha').append(nodo('p', p.existencia_confirmada_en
    ? `Existencia confirmada en piso: ${new Date(p.existencia_confirmada_en).toLocaleString('es-MX')} · ${p.existencia_confirmada_por}`
    : p.stock < 3
      ? 'Falta confirmar en piso: escanea la etiqueta de esta pieza para poder publicarla en Mercado Libre.'
      : 'Aún sin confirmar en piso: escanea su etiqueta ED- para marcarla verificada.', 'ayuda'));
  if (dueno || identidad.usuario?.editar_inventario === true) $('acciones-ficha').append(boton('Fijar a…', () => {
    const form=$('fijar');form.hidden=false;hoja('Fijar existencia',form);
    $('hoja').addEventListener('close',()=>{form.hidden=true;$('existencia').prepend(form);},{once:true});
  }));
  if (etiquetable({ ...p, existencia: p.existencia ?? datos?.existencia })) {   // #1161: la ficha trae el desglose aparte
    const imprimir = async (n) => (await cargar('imprimir')).imprimir([p.id], new Map([[p.id,n]]), { reimprimir:true });
    $('acciones-ficha').append(boton('Reimprimir etiqueta', () => imprimir(1), 'primario'), boton('Varias copias…', () => {
      let n = 1; const c = nodo('div'); c.append(stepper(n, v => n = v, { nombre:'Copias' }), boton('Imprimir', async () => { cerrarHoja(); await imprimir(n); }, 'primario')); hoja('Copias', c);
    }));
  }
  if (dueno || identidad.usuario?.editar_inventario === true) $('acciones-ficha').append(boton(pc() ? 'Foto con celular' : 'Foto nueva', async () => { await (await cargar('capturar')).fotoPieza(p); await ficha.abrir(p.id); }));
  foco();
} });

export function resultado(p, alElegir = () => ficha.abrir(p.id), reimprimir = false) {
  const li = nodo('li'), b = boton('', alElegir, 'resultado'), foto = nodo('span', undefined, 'mini-foto'), imagen = nodo('img');
  const conFoto = p.tiene_foto || p.foto_key;
  b.dataset.id = p.id; imagen.alt = ''; imagen.loading = 'lazy';
  foto.textContent = 'Sin foto';
  if (conFoto) { imagen.src = `/api/foto/${p.id}`; foto.replaceChildren(imagen); }
  imagen.onerror = () => { foto.textContent = 'Sin foto'; };
  const texto = nodo('span', undefined, 'texto-pieza'), codigo = nodo(p.codigo ? 'code' : 'small', p.codigo || 'Sin código');
  const detalle = nodo('small'); detalle.append(nodo('strong', pesos(p.precio)), nodo('span', `${p.upc ? ` · ${p.upc}` : ''}${p.talla ? ` · talla ${p.talla}` : ''}${!conFoto ? ' · sin foto' : ''}`));
  texto.append(codigo, nodo('b', p.nombre || 'Sin nombre'), detalle);
  // #1161: con unidades fuera de Soledad, el número dice de dónde es («Soledad ×0 · total 3»).
  const repartida = p.existencia && p.existencia.total !== p.stock;
  b.append(foto, texto, nodo('span', repartida ? `${nombreCentral} ×${p.stock} · total ${p.existencia.total}` : `×${p.stock}`, repartida ? 'insignia larga' : 'insignia')); li.append(b);
  if (reimprimir) li.className = 'fila-busqueda';
  if (reimprimir && p.codigo && etiquetable(p)) {
    const imprimir = boton('', async (boton) => {
      bloquear(boton, 'Espera el envío'); boton.setAttribute('aria-busy', 'true');
      try { if (await contexto.imprimir([p.id], new Map([[p.id,1]]), { reimprimir:true }) && !avisoPC()) mensaje(`Etiqueta enviada · ${p.codigo}`, 'etiqueta'); }   // con «Este aparato no imprime» el aviso «Mandadas N a la PC» ya salió (#787)
      finally { bloquear(boton, ''); boton.setAttribute('aria-busy', 'false'); }
    }, 'reimprimir-pieza');
    const icono = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), uso = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    icono.setAttribute('class', 'icono'); icono.setAttribute('aria-hidden', 'true'); icono.setAttribute('focusable', 'false'); uso.setAttribute('href', '#i-impresora'); icono.append(uso); imprimir.prepend(icono);
    imprimir.append(nodo('span', 'Reimprimir', 'txt-reimprimir')); imprimir.setAttribute('aria-label', `Reimprimir etiqueta ${p.codigo}`); imprimir.title = `Reimprimir etiqueta ${p.codigo}`; li.append(imprimir);
  }
  return li;
}
// Reimprimir pide quedarse con la etiqueta en la base, que rechaza lo vendido o no listo: ahi el boton no se ofrece.
// #1161: con existencia en cualquier tienda o en camino, no solo en Soledad.
function etiquetable(p) { return p.destino === 'etiqueta' && (p.existencia?.total ?? p.stock) > 0 && (p.estado_analisis ?? 'listo') === 'listo'; }
const NEUTRO_BUSCAR = 'Busca por código o nombre';
const TOPE_TRAMOS = 5;   // #1095: peticiones seguidas por búsqueda si el tramo viene vacío pero queda catálogo
const filtroCorto = (q) => q.length > 0 && q.length < 3 && !/^\d+$/.test(q);
async function buscar(mas = false, abrir = false) {
  clearTimeout(filtroTimer);
  if (mas && (!siguiente || cargando)) return;
  if (!navigator.onLine) return mensaje('Este modo necesita red', 'aviso');
  const turno = ++generacion;
  if (!mas) { const q = $('consulta').value.trim(); consulta = filtroCorto(q) ? '' : q; siguiente = null; $('mas').hidden = true; $('resultados').replaceChildren(); ficha.cerrar(); piezaActual = null; document.body.classList.remove('con-ficha'); }
  cargando = true; bloquear($('mas'), 'Cargando piezas'); $('resultados').setAttribute('aria-busy', 'true');
  mensaje('Buscando…');
  try {
    const pedir = (cursor) => api(`/api/piezas?${new URLSearchParams({ q:consulta, ...($('tienda')?.value ? { tienda:$('tienda').value } : {}), ...(cursor ? { cursor } : {}) })}`);
    let datos = await pedir(mas ? siguiente : null);
    if (turno !== generacion) return;
    // #1095: un tramo vacío con `siguiente` no es «no hay»: seguir solo, hasta TOPE_TRAMOS peticiones; cambiar la búsqueda (turno) lo corta.
    for (let n = 1; !datos.piezas.length && datos.siguiente && n < TOPE_TRAMOS; n++) {
      mensaje('Buscando en piezas más antiguas…');
      datos = await pedir(datos.siguiente);
      if (turno !== generacion) return;
    }
    siguiente = datos.siguiente; $('mas').hidden = !siguiente;
    $('resultados').append(...datos.piezas.map((p) => resultado(p, undefined, true)));
    const total = $('resultados').children.length; $('resumen').className = 'ayuda';
    $('resumen').textContent = consulta ? `${total}${siguiente ? '+' : ''} ${total === 1 && !siguiente ? 'resultado' : 'resultados'} para «${consulta}»` : 'Todo el inventario · más recientes primero';
    mensaje(filtroCorto($('consulta').value.trim()) ? 'Escribe 3 letras o un código' : siguiente && !total ? 'Aún quedan piezas más antiguas por revisar. Toca «Cargar más» para seguir.' : NEUTRO_BUSCAR);
    if (!mas) registro.anotar(consulta, datos.piezas.length, !siguiente, abrir);   // #1094: Enter, escaneo o ?pieza= (abrir) cuentan ya; escribir, tras 1.5 s quieto
    if (abrir && consulta && !mas && datos.piezas.length === 1 && !siguiente) await ficha.abrir(datos.piezas[0].id);
  } catch(e) { if (turno === generacion) mensaje(e.message, 'error'); }
  finally { if (turno === generacion) { cargando = false; bloquear($('mas'), ''); $('resultados').setAttribute('aria-busy', 'false'); } }
}
const problemas = {};
const contexto = { $, nodo, boton, mensaje, hoja, confirmar, api, pesos, identidad, dueno, entrenamiento, fotoSinCodigo, pc, foco, ficha, resultado, problemas,
  pieza:() => piezaActual, cambiarModo, imprimir:async (...args) => (await cargar('imprimir')).imprimir(...args) };
// Modo enfocado (#461): solo celular y Capturar; la navegación se oculta con el mismo [hidden] que ya usa el modo único.
const enfocado = contexto.enfocado = crearEnfocado({ $, problemas, aplica:() => !pc() && modo === 'capturar',
  alCambiar:(on) => { $('modos').hidden = on || modos.length === 1; if (on) void activos.get('capturar')?.empezar?.(); } });
async function cargar(nombre) {
  if (!modulos.has(nombre)) {
    const archivo = { imprimir:'./inventario-imprimir.js', capturar:'./inventario-capturar.js', revisar:'./inventario-revisar.js' }[nombre];
    modulos.set(nombre, import(archivo).then((m) => m.iniciar(contexto)).then(instancia => {
      activos.set(nombre,instancia);if(modo!==nombre)instancia.pausar?.();return instancia;
    }).catch(e=>{modulos.delete(nombre);throw e;}));
  }
  return modulos.get(nombre);
}
async function apagarCamaras() {
  await apagar?.(); apagar = null; $('visor').hidden = true;
  for (const instancia of activos.values()) instancia.pausar?.();
}
async function cambiarModo(nuevo) {
  if (!modos.includes(nuevo)) return;
  const turno=++cambioModo;
  await apagarCamaras();if(turno!==cambioModo)return; clearTimeout(filtroTimer); registro.cancelar(); ++generacion; cargando = false; ficha.cerrar(); piezaActual = null; document.body.classList.remove('con-ficha');
  modo = nuevo; enfocado.aplicar(); if (dueno && nuevo !== 'revisar') actualizarPrecios();
  localStorage.setItem('inventario-modo', modo); history.replaceState(null, '', `${location.pathname}${location.search}#${modo}`);
  $('consulta').value='';
  for (const b of document.querySelectorAll('[data-modo]')) { const activo = b.dataset.modo === modo; b.setAttribute('aria-selected', String(activo)); b.tabIndex = activo ? 0 : -1; $(b.getAttribute('aria-controls')).hidden = !activo; }
  $('busqueda').hidden = modo === 'capturar' && !pc();
  $('consulta').placeholder = { capturar:'UPC, ED- o nombre', buscar:'ED-, nombre o UPC', revisar:'Buscar en la cola', imprimir:'Código para filtrar' }[modo];
  $('consulta').inputMode = modo === 'buscar' ? 'search' : 'none';
  $('camara-etiqueta').hidden = modo !== 'buscar';
  const neutros = { capturar: pc() ? 'Escanea o escribe' : fotoSinCodigo ? 'Escanea o toma foto' : 'Escanea un código', buscar: NEUTRO_BUSCAR, revisar: 'Revisa tus piezas', imprimir: 'Etiquetas por imprimir' };
  ponerNeutro(neutros[modo]);
  mensaje(navigator.onLine ? neutros[modo] : modo === 'capturar' ? sinRedCaptura() : 'Este modo necesita red', navigator.onLine ? 'neutro' : 'aviso');
  if (modo === 'buscar') { $('detalle-buscar').append($('ficha')); await buscar(); if (turno !== cambioModo) return; }
  // Las fases siguientes activan estos módulos sin cargar hardware al abrir Buscar.
  if ($( `modo-${modo}`).dataset.activo) {
    const instancia=await cargar(modo);if(turno!==cambioModo)return;await instancia.abrir?.();
  }
  foco();
}
for (const b of document.querySelectorAll('[data-modo]')) {
  b.hidden = !modos.includes(b.dataset.modo); b.onclick = () => cambiarModo(b.dataset.modo).catch(e=>mensaje(e.message,'error'));

}
if (modos.length === 1) $('modos').hidden = true;
$('modos').addEventListener('keydown', (e) => {
  const teclas = ['ArrowLeft','ArrowRight','Home','End']; if (!teclas.includes(e.key)) return;
  e.preventDefault(); const i = modos.indexOf(modo), n = e.key === 'Home' ? 0 : e.key === 'End' ? modos.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + modos.length) % modos.length;
  void cambiarModo(modos[n]);
});
// Precios por revisar (#451): el dueño ve cuántas esperan en la pestaña Revisar, con número y no solo con color.
const insigniaPrecios = nodo('span', '', 'insignia insignia-modo'); insigniaPrecios.hidden = true; insigniaPrecios.setAttribute('aria-hidden', 'true');
// La insignia de Revisar suma los precios por revisar (#451) y lo capturado en entrenamiento por aprobar (#1075, GET /api/aprobaciones; Revisar la refresca al cargar).
let nPrecios = 0, nAprobar = 0;
const actualizarPrecios = () => {
  if (!navigator.onLine) return;
  refrescarPrecios().catch(() => {});
  api('/api/aprobaciones').then((a) => document.dispatchEvent(new CustomEvent('aprobaciones', { detail:a.conteo }))).catch(() => {});
};
if (dueno) {
  $('tab-revisar').append(insigniaPrecios);
  document.addEventListener('precios', (e) => {
    nPrecios = e.detail; pintarInsignia();
  });
  document.addEventListener('aprobaciones', (e) => { nAprobar = e.detail; pintarInsignia(); });
  function pintarInsignia() {
    const n = nPrecios + nAprobar; insigniaPrecios.hidden = !n; insigniaPrecios.textContent = n > 99 ? '99+' : String(n);
    if (n) $('tab-revisar').setAttribute('aria-label', `Revisar, ${n} por atender (${nPrecios} ${nPrecios === 1 ? 'precio' : 'precios'}, ${nAprobar} por aprobar)`); else $('tab-revisar').removeAttribute('aria-label');
  }
  addEventListener('online', actualizarPrecios);
}
// Escanear (lector o cámara; no teclear) la etiqueta ED- de la pieza abierta confirma su existencia en piso (#724).
async function confirmarEnPiso(codigo, origen) {
  const p = piezaActual;
  if (origen === 'caja' || !p?.codigo || p.stock < 1) return;
  if (p.codigo !== codigo.trim().toUpperCase()) {
    avisoFisico('aviso');
    return mensaje('Escanea la etiqueta ED- (no el UPC) para confirmar en piso.', 'aviso');
  }
  if (!(dueno || identidad.usuario?.editar_inventario === true)) {
    avisoFisico('aviso');
    return mensaje('Tu cuenta no puede confirmar existencias.', 'aviso');
  }
  if (p.existencia_confirmada_en) { avisoFisico('ok'); return mensaje(`Ya confirmada en piso · ${p.codigo}`, 'ok'); }
  try {
    await api(`/api/piezas/${p.id}/confirmar-existencia`, { codigo:p.codigo, esperado:p.stock });
    avisoFisico('ok');
    await ficha.abrir(p.id); mensaje(`Existencia confirmada en piso · ${p.codigo}`, 'ok');
  } catch (e) { avisoFisico('aviso'); mensaje(e.message, 'error'); }
}
async function recibir({ codigo, origen }) {
  if ($('hoja').open) return;
  $('consulta').value = codigo;
  if (modo === 'buscar') { await buscar(false, true); await confirmarEnPiso(codigo, origen); }
  else if ($(`modo-${modo}`).dataset.activo) await (await cargar(modo)).leer?.(codigo);
}
const lector=escucharLector((lectura) => recibir(lectura).catch(e=>mensaje(e.message,'error')), { caja:$('consulta'), alCortar:() => mensaje('Lectura incompleta: escanea otra vez.','error') });
contexto.recibir=(codigo,origen)=>lector.recibir(codigo,origen);
$('busqueda').onsubmit = (e) => { e.preventDefault(); void lector.recibir($('consulta').value,'caja'); };
// #1161: las tiendas del filtro salen de /api/yo (TIENDAS en el servidor), no de una lista escrita a mano.
if ($('tienda') && identidad.tiendas?.length) $('tienda').replaceChildren(Object.assign(nodo('option', 'En cualquier tienda'), { value:'' }),
  ...identidad.tiendas.map((t) => Object.assign(nodo('option', `En ${t.nombre}`), { value:t.clave })), Object.assign(nodo('option', 'En camino (bulto)'), { value:'en_camino' }));
$('tienda')?.addEventListener('change', () => void buscar());   // #798: filtrar por dónde está la pieza
$('consulta').addEventListener('input', () => {
  if (modo !== 'buscar') return;
  clearTimeout(filtroTimer); registro.cancelar(); ficha.cerrar(); piezaActual = null; document.body.classList.remove('con-ficha');
  const q = $('consulta').value.trim();
  if (filtroCorto(q) && !consulta) { bloquear($('mas'), cargando ? 'Cargando piezas' : ''); mensaje('Escribe 3 letras o un código'); return; }
  ++generacion; cargando = false;
  if (!q || filtroCorto(q)) { void buscar(); return; }
  bloquear($('mas'), 'Espera el filtro');
  filtroTimer = setTimeout(() => { void buscar(); }, 250);
});
$('mas').onclick = () => buscar(true);
const observador = globalThis.IntersectionObserver ? new IntersectionObserver((entradas) => {
  if (modo === 'buscar' && !document.body.classList.contains('con-ficha') && entradas.some(e => e.isIntersecting) && $('mas').getAttribute('aria-disabled') !== 'true') void buscar(true);
}, { rootMargin:'160px' }) : null;
observador?.observe($('mas'));
$('volver').onclick = async () => { if(modo==='revisar') (await cargar('revisar')).cerrar(); ficha.cerrar(); piezaActual = null; document.body.classList.remove('con-ficha'); foco(); };
$('solo-consulta').onclick = () => hoja('Solo consulta', nodo('p', 'Tu cuenta no puede editar. Pídelo a gerencia.'));
$('camara-etiqueta').onclick = async () => {
  try { await apagarCamaras(); $('visor').hidden = false; const { abrirCamara } = await import('./camara.js'); apagar = await abrirCamara('visor', (codigo) => recibir({ codigo, origen:'camara' })); }
  catch(e) { mensaje(e.message, 'error'); }
};
$('menu').onclick = () => {
  const c = nodo('div', undefined, 'formulario');
  if (!pc() && modo === 'capturar') c.append(boton('⌨ Escribir', () => { cerrarHoja(); $('busqueda').hidden = false; $('consulta').inputMode = 'numeric'; $('consulta').focus(); }));
  for (const [clave, texto] of [['sonido','Sonido'],['vibracion','Vibración']]) {
    const b = boton(texto, () => { const activo = localStorage.getItem(`inventario-${clave}`) !== 'false'; localStorage.setItem(`inventario-${clave}`, String(!activo)); b.setAttribute('aria-checked', String(!activo)); });
    b.setAttribute('role','switch'); b.setAttribute('aria-checked', String(localStorage.getItem(`inventario-${clave}`) !== 'false')); c.append(b);
  }
  if (!pc() && modo === 'capturar') c.append(interruptorEspejo());
  if (!pc() && modo === 'capturar') {
    const e = boton('Modo enfocado', () => { cerrarHoja(); enfocado.poner(!enfocado.activo()); });
    e.setAttribute('role','switch'); e.setAttribute('aria-checked', String(enfocado.activo())); c.append(e);
  }
  const inicio = nodo('a','Inicio'); inicio.href = '/'; if (!entrenamiento) c.append(inicio);   // entrenamiento: «/» y /admin la devuelven a Inventario
  if (!entrenamiento && !identidad.vendedor && (dueno || identidad.usuario?.roles.includes('capturista'))) { const a = nodo('a','Ajustes'); a.href = '/admin'; c.append(a); }
  c.append(boton('Cerrar sesión', async () => (await import('./cerrar-sesion.js')).cerrarSesion({ confirmar })));
  hoja('Menú', c);
};
$('chip-red').onclick = () => { const c = nodo('div'); c.append(nodo('p', $('chip-red').textContent), boton('Subir ahora', async () => { await (await cargar('capturar')).subir?.(); } ,'primario')); hoja('Red', c); };
// Espejo de captura (#775): la tarjeta de Capturar se comparte con el otro aparato de la misma cuenta; se enciende o apaga por aparato.
const interruptorEspejo = () => {
  const b = boton('Espejo con el otro aparato', () => { fijarEspejo(!espejoEncendido()); b.setAttribute('aria-checked', String(espejoEncendido())); $('chip-celular').textContent = textoChip(); });
  b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(espejoEncendido())); return b;
};
$('chip-celular').textContent = textoChip();
$('chip-celular').onclick = () => {
  const c = nodo('div', undefined, 'formulario'), a = nodo('a', 'Cámara para la PC (respaldo)'); a.href = '/camara-remota';
  c.append(interruptorEspejo(), nodo('p', 'Lo que escaneas aquí aparece en el celular y al revés: foto, cantidad, grado, nombre y precio.', 'ayuda'), a); hoja('Espejo de captura', c);
};
$('chip-impresora').onclick = async () => { if ($('modo-imprimir').dataset.activo) await (await cargar('imprimir')).conexion(); else mensaje('Conecta desde Etiquetas', 'aviso'); };
document.addEventListener('click', (e) => {
  const b=e.target.closest?.('[aria-disabled="true"]');
  if (b) { e.preventDefault();e.stopImmediatePropagation();mensaje(b.dataset.motivo||'Espera un momento','aviso'); }
}, true);
document.addEventListener('keydown', (e) => {
  if (e.altKey && e.key === '0') { e.preventDefault(); enfocado.alternar(); }
  if (e.altKey && /^[1-4]$/.test(e.key)) { e.preventDefault(); void cambiarModo(['capturar','buscar','revisar','imprimir'][Number(e.key)-1]); }
  if (e.key === 'Escape' && !$('hoja').open) { $('consulta').value = ''; ficha.cerrar(); document.body.classList.remove('con-ficha'); if (modo === 'buscar') void buscar(); foco(); }
  if (e.key === 'Enter' && pc() && e.target === $('consulta') && !$('consulta').value && !$('hoja').open) {
    e.preventDefault();const b=[...$(`modo-${modo}`).querySelectorAll('.primario')].find(b=>b.getClientRects().length);b?.click();
  }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) void apagarCamaras(); });
addEventListener('blur', () => { void apagarCamaras(); });
function red() { $('chip-red').textContent = navigator.onLine ? '● Red' : '▲ Sin red'; $('chip-red').classList.toggle('aviso', !navigator.onLine);ficha.repintar(); if (!navigator.onLine) mensaje(sinRedCaptura(), 'aviso'); }
addEventListener('online', red); addEventListener('offline', red); red();
visualViewport?.addEventListener('resize', () => document.body.classList.toggle('teclado-abierto', visualViewport.height < innerHeight * .7));
await cambiarModo(new URLSearchParams(location.search).has('pieza') ? 'buscar' : modos.includes(location.hash.slice(1)) ? location.hash.slice(1) : modos.includes(localStorage.getItem('inventario-modo')) ? localStorage.getItem('inventario-modo') : modos[0]);
// Celular (#440): recupera sin clic la impresora que el navegador recuerda; si no se puede, el chip sigue pidiendo conectarla.
// «Este aparato no imprime» (#781): no reconecta ni toca Bluetooth (reconectarEtiquetera lo respeta) y el chip lo dice desde el inicio.
if (modos.includes('imprimir')) void import('./etiquetera.js').then(async (m) => {
  if (m.noImprime()) { $('chip-impresora').textContent = '○ No imprime'; $('chip-impresora').classList.remove('aviso'); }
  // La automática estaba encendida (#784): el motor de Imprimir la reanuda al cargar, aunque la PC siga en Capturar.
  else if (pc() && (() => { try { return localStorage.getItem('etiqueta-automatica-encendida') === '1'; } catch { return false; } })()) await cargar('imprimir');
  else if (!pc() && navigator.bluetooth?.getDevices && await m.reconectarEtiquetera()) { $('chip-impresora').textContent = '● Impresora · Lista'; $('chip-impresora').classList.remove('aviso'); }
}).catch(() => {});
const inicial = new URLSearchParams(location.search).get('pieza'); if (inicial) { $('consulta').value = inicial; await buscar(false, true); }
