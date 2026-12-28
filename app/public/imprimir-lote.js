import {
  conectarEtiquetera, reconectarEtiquetera, noImprime, etiqueteraLista, imprimirEtiquetas, historialTexto, detenerEnvio, envioDetenido,
  errorEnvio, etiquetaVigente, precioImpreso, gradoImpreso, esPropia, existenciaDe, precioCambiado,
} from '/etiquetera.js';

import { estadoEnvio, prepararYReclamar, liberarEnvio, noSalio, reclamarSinImprimir, sincronizarMarcas, seImprime, reclamarDeudas, soltarDeudas, mandarAPC, avisoPC } from './envio-etiquetas.js';
import { nombreEstado } from '/estados.js';
import { esRopa } from './ropa.js';

export async function iniciarEtiquetas(raiz = globalThis.document, vista = null) {
const document = { getElementById: (id) => raiz.getElementById ? raiz.getElementById(id) : raiz.querySelector('#' + id) };
const lista = document.getElementById('lista');
const resumen = document.getElementById('resumen');
const historial = document.getElementById('historial');
const pintarHistorial = () => { historial.textContent = historialTexto(); };
pintarHistorial();
const pesos = (centavos) => `$${Math.round(centavos / 100)}`;
const escapar = (texto) => texto.replace(/[<>&"]/g, (c) => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c]));

let piezas = [];
let verImpresas = false;
// Lo que el usuario quito de la seleccion. Sobrevive a los filtros: una pieza
// oculta por el filtro no se vuelve a marcar al cambiarlo.
const desmarcadas = new Set();
let filtroCodigo = '';
// Capturista elegido en el filtro (su correo, '' si la pieza no lo trae); null = todos (#779).
let filtroCapturista = null;
const quienDe = (correo) => String(correo ?? '').split('@')[0] || 'sin nombre';
// El lector manda el numero sin "ED-" y sin ceros de relleno ("0006" para
// ED-000006), asi que los digitos se comparan como numero. Tambien acepta
// escribir el codigo completo, o su inicio, como "ED-0000".
function coincideCodigo(codigo, filtro) {
  const texto = filtro.trim().toUpperCase();
  if (!texto) return true;
  if (texto.startsWith('ED')) return codigo.toUpperCase().startsWith(texto);
  return /^\d+$/.test(texto) && codigo.startsWith('ED-') && Number(codigo.slice(3)) === Number(texto);
}
const verBoton = document.getElementById('ver-impresas');
// #1161: la existencia de todas las tiendas, no solo Soledad. #1260: si cambió el precio, cada sucursal reimprime las suyas: aquí salen las de Soledad.
const copiasDe = (p) => Math.min(99, Math.max(1, (precioCambiado(p) ? p.stock : existenciaDe(p)) ?? 1));
const esDeSucursal = (p) => precioCambiado(p) && p.stock <= 0;   // #1260: cambió el precio de algo que ya no está en Soledad
const hora = (iso) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

/**
 * Solo lo que lleva etiqueta: los bins se cobran con la tarjeta de la caja.
 * En /inventario (`vista`) baja solo lo pendiente, ya filtrado en el servidor (#493); con «Mostrar impresas» (y en la
 * pantalla /etiquetas, que enseña también el grado) baja la lista completa.
 */
async function cargar() {
  const pedida = Date.now();
  const completa = !vista || verImpresas;
  const respuesta = await fetch(completa ? '/api/borradores?estado=listo' : '/api/etiquetas/pendientes', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!respuesta.ok) throw new Error(`Error HTTP ${respuesta.status}. Revisa la red y la sesión.`);
  const delTipo = (await respuesta.json())
    .filter((p) => p.destino === 'etiqueta' && p.precio > 0);
  // Lo vendido (existencia 0) no tiene etiqueta que sacar: no estorba en la lista ni frena el lote.
  piezas = delTipo.filter((p) => existenciaDe(p) > 0 && !esDeSucursal(p));   // #1161: también lo que está en una sucursal o en camino
  // Lo que ya salio desde otro dispositivo (#440) sale de la lista; lo soltado ahi regresa; las marcas
  // de antes del registro se suben en segundo plano.
  void sincronizarMarcas(delTipo, pedida);
  pintar();
}

function pintar() {
  const hechas = estadoEnvio().marcas;
  const idDudoso = localStorage.getItem(CLAVE_DUDOSA);
  // Las marcas de antes no guardaban el precio, ni el nombre y la talla (#361): se les
  // pone lo de hoy una vez, para que un cambio de aqui en adelante si se note. El
  // precio ya guardado se respeta: un cambio pendiente sigue arriba.
  for (const p of piezas) {
    const marca = hechas[p.id];
    if (marca && (marca.precio === undefined || marca.nombre === undefined)) {
      const lo = marca.precio === undefined ? p : { ...p, precio: marca.precio, precio_lista: marca.precio_lista };
      estadoEnvio(lo, 'marcar', marca.hora);
      hechas[p.id] = { hora: marca.hora, precio: lo.precio, precio_lista: lo.precio_lista, nombre: p.nombre ?? '', talla: p.talla ?? '' };
    }
  }
  const vigente = (p) => estadoEnvio(p).vigente;
  // Precio, nombre o talla cambiados despues de imprimir: la etiqueta pegada miente. Van arriba,
  // fuera de la numeracion, porque esas piezas ya no estan en la fila de captura.
  const separar = (lista) => {
    const cambiadas = lista.filter((p) => hechas[p.id] && !vigente(p));
    const pendientes = [...cambiadas, ...lista.filter((p) => !hechas[p.id])];
    return { cambiadas, pendientes, visibles: verImpresas ? [...cambiadas, ...lista.filter((p) => !cambiadas.includes(p))] : pendientes };
  };
  const todo = separar(piezas);
  // Cada capturista tiene su mesa (#779): con 2 o mas en la lista, un filtro deja ver, contar y mandar solo lo de uno.
  const capturistas = [...new Set(todo.visibles.map((p) => p.capturado_por ?? ''))];
  if (capturistas.length < 2 || !capturistas.includes(filtroCapturista)) filtroCapturista = null;
  const { cambiadas, pendientes, visibles } = filtroCapturista === null ? todo : separar(piezas.filter((p) => (p.capturado_por ?? '') === filtroCapturista));
  const cuadro = document.getElementById('capturistas');
  cuadro.hidden = capturistas.length < 2;
  cuadro.innerHTML = cuadro.hidden ? '' : [null, ...capturistas].map((c) => `<button type="button" data-capturista="${escapar(c ?? '')}" data-todos="${c === null}" aria-pressed="${c === filtroCapturista}">${c === null ? 'Todos' : escapar(quienDe(c))}</button>`).join('');
  if (vista) { vista.pintar({ piezas, hechas, pendientes, visibles, filtroCodigo, desmarcadas, idDudoso, copiasDe }); return; }
  verBoton.textContent = verImpresas ? 'Ocultar impresas' : `Mostrar impresas (${piezas.length - todo.pendientes.length})`;

  resumen.textContent = `${pendientes.length} piezas por etiquetar`
    + (cambiadas.length ? ` · ${cambiadas.length} corregidas para reimprimir (arriba)` : '');
  if (visibles.length === 0) {
    lista.innerHTML = `<div class="vacio">${piezas.length === 0
      ? 'Nada para etiquetar. Las piezas de bin no llevan etiqueta.'
      : 'Todo lo que había ya se imprimió.'}</div>`;
    return;
  }

  // El numero es la posicion en el orden de captura: las piezas se quedan
  // fisicamente donde se tomaron hasta que se les pega la etiqueta, asi que
  // contar "1, 2, 3..." contra la fila de piezas evita tener que adivinar
  // cual etiqueta impresa es de cual pieza. Las impresas no cuentan: ya se
  // etiquetaron y se quitaron de la fila.
  // El numero de cada pieza se fija antes de filtrar: el filtro oculta filas, no renumera.
  const numeros = new Map();
  let posicion = 0;
  for (const p of visibles) if (!hechas[p.id]) numeros.set(p.id, ++posicion);
  const mostradas = visibles.filter((p) => coincideCodigo(p.codigo ?? '', filtroCodigo));
  if (mostradas.length === 0) {
    lista.innerHTML = `<div class="vacio">Ningún código de barras coincide con «${escapar(filtroCodigo.trim())}».</div>`;
    return;
  }
  lista.innerHTML = '<div class="renglon" style="font-size:12px;color:#5b6478"><span></span><span></span><span></span><span>Pieza</span><span>Precio</span><span>Existencia</span><span>Etiquetas</span></div>'
    + mostradas.map((p) => {
      const marca = hechas[p.id];
      const impresa = marca && vigente(p);
      const cambiada = marca && !impresa;
      const dudosa = p.id === idDudoso;
      return `
    <label class="renglon${impresa ? ' impresa' : ''}${cambiada || dudosa ? ' cambiada' : ''}">
      <span class="posicion">${impresa ? '✓' : cambiada ? '↻' : numeros.get(p.id)}</span>
      <input type="checkbox" value="${p.id}" ${impresa || desmarcadas.has(p.id) ? '' : 'checked'}>
      ${p.foto_key ? `<img src="/api/foto/${p.id}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<span></span>'}
      <span>${escapar(p.nombre || 'Sin nombre')}${p.talla ? ` · ${escapar(p.talla)}` : ''}${dudosa
        ? '<span class="marca aviso">Envío incierto: revisa el papel y recupera esta pieza manualmente.</span>'
        : impresa
        ? `<span class="marca">Impresa ${hora(marca.hora)}${esPropia(marca) ? `<button type="button" class="claro" data-desde="${p.id}">No salió desde aquí</button>` : ' desde otro dispositivo'}</span>`
        : cambiada
          ? `<span class="marca aviso">La etiqueta pegada dice ${escapar(precioImpreso(marca) !== precioImpreso(p)
            ? pesos(marca.precio) : !esRopa(p) && gradoImpreso(marca) !== gradoImpreso(p) ? `grado ${nombreEstado(gradoImpreso(marca))}`
            : `«${marca.nombre}${marca.talla ? ` · ${marca.talla}` : ''}»`)}: reimprime y cámbiala.</span>`
          : ''}</span>
      <span class="precio">${pesos(p.precio)}${p.precio_lista > p.precio ? ` <s style="font-weight:400;color:#777">${pesos(p.precio_lista)}</s>` : ''}</span>
      <span>${existenciaDe(p)} ${existenciaDe(p) === 1 ? 'pieza' : 'piezas'}${p.existencia_donde ? `<small style="display:block;color:#5b6478">${escapar(p.existencia_donde)}</small>` : ''}</span>
      <input type="number" class="copias" data-id="${p.id}" min="1" max="99" value="${copiasDe(p)}" aria-label="Etiquetas a imprimir">
    </label>`;
    }).join('');
}

// Las casillas de seleccion, no los campos de cuantas etiquetas.
const casillas = () => lista.querySelectorAll('input[type=checkbox]');
// Solo afectan a las filas que se ven: lo que el filtro oculta no se toca.
document.getElementById('todas').addEventListener('click', () => {
  casillas().forEach((c) => {
    if (c.closest('.impresa')) { c.checked = false; return; }
    c.checked = true;
    desmarcadas.delete(c.value);
  });
});
document.getElementById('ninguna').addEventListener('click', () => {
  casillas().forEach((c) => { c.checked = false; desmarcadas.add(c.value); });
});
lista.addEventListener('change', (e) => {
  if (e.target.type !== 'checkbox') return;
  if (e.target.checked) desmarcadas.delete(e.target.value);
  else desmarcadas.add(e.target.value);
});
document.getElementById('capturistas').addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-capturista]');
  if (b) { filtroCapturista = b.dataset.todos === 'true' ? null : b.dataset.capturista; pintar(); }
});
document.getElementById('buscar-codigo').addEventListener('input', (e) => {
  filtroCodigo = e.target.value;
  pintar();
});
verBoton.addEventListener('click', async () => {
  verImpresas = !verImpresas;
  if (verImpresas && vista) try { await cargar(); } catch { /* sin red: se enseña lo ya cargado */ }
  pintar();
});

// Para piezas que ya traen etiqueta (impresa antes de que existiera esta marca,
// o en otra computadora). Cada una se marca un milisegundo despues de la
// anterior, en el orden de la lista: asi «No salió desde aquí» regresa esa y
// las de abajo, no el grupo entero.
document.getElementById('marcar').addEventListener('click', async () => {
  const ids = [...lista.querySelectorAll('.renglon:not(.impresa) input[type=checkbox]:checked')].map((c) => c.value);
  if (ids.length === 0) return;
  // También se pide el código, como al imprimir: marcada sin código salía de esta
  // lista y nunca llegaba a la caja (bug-log #11). A la que ya tiene se le respeta.
  for (let i = 0; i < ids.length; i += 100) {
    const respuesta = await fetch('/api/etiquetas', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ids.slice(i, i + 100) }),
    }).catch(() => null);
    if (!respuesta?.ok) {
      resumen.textContent = (await respuesta?.json().catch(() => ({})))?.error ?? 'No se pudieron marcar: revisa la red e intenta otra vez.';
      return;
    }
  }
  // Tambien en la base, para que el celular y las demas computadoras no las saquen otra vez (#440).
  let enBase;
  try { enBase = await reclamarSinImprimir(ids); } catch (error) {
    resumen.textContent = `No se pudieron marcar: ${error.message}`;
    return;
  }
  const base = Date.now();
  const porId = new Map(piezas.map((p) => [p.id, p]));
  ids.forEach((id, i) => estadoEnvio(porId.get(id), 'marcar', new Date(base + i).toISOString(), enBase.has(id), enBase.get(id)));
  const dudosa = localStorage.getItem(CLAVE_DUDOSA);
  if (ids.includes(dudosa) && estadoEnvio().marcas[dudosa]) localStorage.removeItem(CLAVE_DUDOSA);
  pintar();
  resumen.textContent = `${ids.length} ${ids.length === 1 ? 'pieza marcada' : 'piezas marcadas'} como impresas. Se regresan con «Mostrar impresas».`;
});
lista.addEventListener('click', async (e) => {
  const boton = e.target.closest('[data-desde]');
  if (!boton) return;
  e.preventDefault();
  // La base tambien las suelta, o la siguiente carga las volveria a marcar como impresas (#440).
  const soltadas = await noSalio(boton.dataset.desde);
  pintar();
  if (!soltadas) resumen.textContent = 'Regresaron a la lista, pero no se pudo avisar a la base: sin red, otro dispositivo o la siguiente carga podrían marcarlas otra vez. Revisa la red y repite «No salió desde aquí».';
});

/** Traduce la falla de Bluetooth a algo accionable parado junto a la impresora. */
function avisarFalla(error) {
  resumen.textContent = error.noImprime ? error.message   // «Este aparato no imprime» (#781): sin reclamar nada, la etiqueta sale en la PC
    : error.name === 'NotFoundError'
    ? 'No se escogió impresora. Préndela y vuelve a intentar, o usa «¿No aparece la impresora?».'
    : /disconnected/i.test(error.message)
      ? 'La impresora soltó la conexión. Apágala y préndela, cierra cualquier otra pestaña o programa que la use (y desconéctala del Bluetooth de Windows si aparece como conectada) y vuelve a intentar.'
      : `No se pudo conectar la impresora: ${error.message}`;
}

// La lista filtrada por nombre es la de diario. Esta es la salida para cuando
// la impresora no sale ahi: enseña todos los aparatos Bluetooth cercanos, que
// es como la sonda la encontro.
const estado = document.getElementById('impresora-estado');
const botonConectar = document.getElementById('conectar-impresora');
function pintarImpresora() {
  const lista = etiqueteraLista();
  estado.textContent = lista ? 'Impresora conectada' : 'Impresora no conectada';
  estado.style.color = lista ? '#2f7a3a' : '#D72B32';
  botonConectar.hidden = lista;
  vista?.conexion?.(lista);
}
pintarImpresora();
setInterval(pintarImpresora, 2000);   // el enlace se puede caer solo

// Web Bluetooth solo existe en Chrome/Edge y solo pide permiso desde un clic real.
async function conectarDesdeClic(cualquiera) {
  if (!navigator.bluetooth) {
    resumen.textContent = 'Este navegador no tiene Bluetooth web. Abre esta página en Chrome o Edge, en la computadora que tiene Bluetooth prendido.';
    return;
  }
  try {
    await conectarEtiquetera({ cualquiera });
    resumen.textContent = 'Impresora conectada. Ya puedes imprimir.';
  } catch (error) {
    avisarFalla(error);
  }
  pintarImpresora();
  if (avisoAutomatica && etiqueteraLista()) await iniciarAutomatica();   // el toque que conecta también reanuda la automática (#784)
}
botonConectar.addEventListener('click', () => conectarDesdeClic(false));
document.getElementById('otra').addEventListener('click', () => conectarDesdeClic(true));

document.getElementById('detener').addEventListener('click', () => {
  pausarAutomatica();   // a mano: se olvida que estaba encendida
  detenerEnvio();
});

let imprimiendo = false;
// Lo reclamado en la base (#492) y aun sin mandar: si el envio se corta se suelta. Tambien queda en este navegador, con un
// candado mientras se imprime: si la pagina se cierra a media tanda, la siguiente apertura suelta lo que nunca salio.
// ponytail: una sola clave por navegador; dos pestanas imprimiendo a la vez se pisarian (una sola impresora, no pasa).
const CLAVE_RECLAMADAS = 'etiqueta-reclamadas-sin-enviar', CANDADO_LOTE = 'etiqueta-lote';
const guardarSinEnviar = (sinEnviar) => {
  try {
    if (sinEnviar.size) localStorage.setItem(CLAVE_RECLAMADAS, JSON.stringify(Object.fromEntries(sinEnviar)));
    else localStorage.removeItem(CLAVE_RECLAMADAS);
  } catch { /* sin almacenamiento solo se pierde esta recuperacion */ }
};
function retenerCandado() {
  let soltar;
  const espera = new Promise((r) => { soltar = r; });
  void navigator.locks?.request(CANDADO_LOTE, {}, () => espera);
  return soltar;
}
async function recuperarReclamos() {
  try {
    const guardado = JSON.parse(localStorage.getItem(CLAVE_RECLAMADAS) || 'null');
    if (!guardado || !navigator.locks) return;
    // Con el candado libre ninguna pestana esta imprimiendo: lo guardado es de una pagina que se cerro.
    await navigator.locks.request(CANDADO_LOTE, { ifAvailable: true }, async (candado) => {
      if (candado && await liberarEnvio(Object.keys(guardado), guardado)) localStorage.removeItem(CLAVE_RECLAMADAS);
    });
  } catch { /* se reintenta en la siguiente apertura */ }
}
// Piezas cuyo envio se corto con etiquetas ya impresas: lo que falta se manda como reimpresion, para que el reclamo
// (que pudo no soltarse) las siga cubriendo y no se confunda con lo que saco otro dispositivo.
// id -> etiquetas que ya salieron en esos envios cortados: cuentan contra la existencia al continuar (#825).
const parciales = new Map();
document.getElementById('imprimir').addEventListener('click', () => {
  if (automaticaActiva) return;
  const ids = [...lista.querySelectorAll('input[type=checkbox]:checked')].map((c) => c.value);
  // Cuantas etiquetas pidio el usuario por pieza. Si piden mas que la existencia, `imprimir` pregunta cuantas piezas hay (#825).
  const pedidas = new Map([...lista.querySelectorAll('.copias')]
    .map((c) => [c.dataset.id, Math.min(99, Math.max(1, Math.round(Number(c.value)) || 1))]));
  return imprimir(ids, pedidas, false, { deLista: true });
});

/**
 * #825: cada etiqueta que sale es una unidad contada. Pedir mas copias que la existencia (descontando las que ya salieron en un envio
 * cortado) pregunta cuantas piezas hay: «Hay N» suma la diferencia por el ajuste auditado de siempre (quien y cuando, `fijar_a` con
 * `esperado`, folio idempotente, sin `etiquetas` para no dejar una deuda que las repita) y entonces imprime; «Hay M» imprime solo lo
 * contado. La existencia nunca cambia sin esa confirmacion. Devuelve las copias a imprimir (0 = ninguna) o null si no se imprime nada.
 */
const folios = new Map();   // pieza|existencia|total -> folio del ajuste: repetir «Hay N» tras una falla de red no suma dos veces
async function copiasContadas(p, pedida) {
  // #1161: se compara contra la existencia de todas las tiendas; «Hay N» suma la diferencia en Soledad (donde nace la existencia, R3 de #793).
  const existencia = existenciaDe(p);
  const salieron = parciales.get(p.id) ?? 0, total = salieron + pedida;
  if (total <= existencia) return pedida;
  const contadas = Math.max(0, existencia - salieron);
  const piezas = (n) => `${n} ${n === 1 ? 'pieza' : 'piezas'}`;
  const respuesta = await (vista?.preguntarExistencia ?? preguntarEnPagina)({
    pieza: p, pedida, contadas,
    texto: `Vas a imprimir ${pedida} ${pedida === 1 ? 'etiqueta' : 'etiquetas'}${salieron ? ` (ya salieron ${salieron})` : ''} y el sistema tiene ${piezas(existencia)}${p.existencia_donde ? ` (${p.existencia_donde})` : ''} de ${p.nombre || 'esta pieza'}. ¿Cuántas piezas hay?`,
    sumar: `Hay ${total}: sumar ${total - existencia} ${p.existencia_donde ? 'en Soledad' : 'a la existencia'} e imprimir`,
    imprimir: contadas ? `Hay ${existencia}: imprimir ${contadas}` : `Hay ${existencia}: no imprimir más`,
  });
  if (respuesta === 'contadas') return contadas;
  if (respuesta !== 'sumar') {
    resumen.textContent = 'No se imprimió: no se confirmó cuántas piezas hay. La existencia no cambió.';
    return null;
  }
  const llave = `${p.id}|${p.stock}|${total}`, folio = folios.get(llave) ?? crypto.randomUUID();
  folios.set(llave, folio);
  try {
    const r = await fetch(`/api/piezas/${p.id}/existencia`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: folio, fijar_a: p.stock + total - existencia, esperado: p.stock, motivo: 'entrada' }), signal: AbortSignal.timeout(15000) });
    const cuerpo = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(cuerpo.error ?? `Error HTTP ${r.status}. Revisa la red y la sesión.`);
    folios.delete(llave);
    const antes = p.stock;
    p.stock = cuerpo.despues ?? p.stock + total - existencia;
    if (p.existencia) p.existencia = { ...p.existencia, soledad: p.stock, total: p.existencia.total + p.stock - antes };
    return pedida;
  } catch (error) {
    resumen.textContent = `No se imprimió: no se pudo sumar a la existencia (${error.message}). Revisa la pieza y vuelve a intentar.`;
    return null;
  }
}
// Sin `vista.preguntarExistencia` (la pantalla /etiquetas) la pregunta es un recuadro de la propia página; sin recuadro (página vieja en caché) se imprime solo lo contado.
function preguntarEnPagina({ texto, sumar, imprimir }) {
  const caja = document.getElementById('existencia-pregunta');
  if (!caja) return Promise.resolve('contadas');
  return new Promise((resolver) => {
    const decidir = (respuesta) => { caja.hidden = true; resolver(respuesta); };
    document.getElementById('existencia-texto').textContent = texto;
    const botonSumar = document.getElementById('existencia-sumar'), botonImprimir = document.getElementById('existencia-imprimir');
    botonSumar.textContent = sumar; botonImprimir.textContent = imprimir;
    botonSumar.onclick = () => decidir('sumar');
    botonImprimir.onclick = () => decidir('contadas');
    document.getElementById('existencia-cancelar').onclick = () => decidir(null);
    caja.hidden = false;
  });
}

/**
 * `opciones.reimprimir`: reimpresion explicita (Reimprimir de Buscar y de la ficha, +1 de un lote nuevo): sale aunque
 * ya figure enviada y actualiza el reclamo. `opciones.deLista`: el boton de la lista; una fila ya impresa que se elige
 * a proposito tambien sale. Sin ellas, lo que ya reclamo otro dispositivo (PC o celular) se omite.
 */
async function imprimir(ids, pedidas = new Map(), automatico = false, opciones = {}) {
  avisoPC('');
  // «Este aparato no imprime» (#787): una reimpresión explícita no toca Bluetooth ni reclama: queda como deuda para la automática de la PC.
  if (!automatico && opciones.reimprimir === true && noImprime()) return mandarAPC(ids.map((id) => ({ producto_id: id, copias: Math.min(99, Math.max(1, pedidas.get(id) ?? 1)) })));
  if (imprimiendo && !automatico) resumen.textContent = 'Espera: todavía se están enviando etiquetas. No se imprimió; vuelve a pulsar al terminar.';   // #713: antes callaba
  if (imprimiendo || ids.length === 0) return false;
  vista?.inicio?.(ids, pedidas);
  imprimiendo = true;
  pintarControles();
  if (!automatico) detenerEnvio(false);
  let terminadas = 0, omitidas = 0, rechazadas = 0, retenidas = 0, sinContar = 0, sinSoltar = false;
  const sinEnviar = new Map();   // id -> hora del reclamo propio, de lo reclamado y aun sin mandar
  const soltarCandado = retenerCandado();
  try {
    // Pedir la impresora necesita un clic real, nunca el temporizador automático.
    if (!etiqueteraLista()) {
      if (automatico) {
        resumen.textContent = 'La impresora se desconectó. Conéctala y retoma la impresión automática.';
        return false;
      }
      try {
        await conectarEtiquetera();
      } catch (error) {
        avisarFalla(error);
        return false;
      } finally {
        pintarImpresora();
      }
    }

    // El servidor prepara y reclama hasta 100 piezas por llamada, asi que se manda por tramos.
    for (let i = 0; i < ids.length; i += 100) {
      if (envioDetenido()) return false;
      // El codigo se asigna aqui: una pieza sin etiqueta impresa no necesita codigo. Y en la misma llamada se reclama
      // en la base (#440, #492): si otro dispositivo ya la saco, no se repite.
      const { piezas: preparadas, reclamos } = await prepararYReclamar(ids.slice(i, i + 100), {
        reimprimir: opciones.reimprimir === true, deLista: opciones.deLista === true, forzadas: parciales,
      });
      for (const p of preparadas) if (reclamos.get(p.id).reclamada) sinEnviar.set(p.id, reclamos.get(p.id).etiqueta_en);
      guardarSinEnviar(sinEnviar);

      // #825: antes de mandar nada, lo pedido contra lo contado; la pregunta sale aqui, con la persona presente, y no a media tanda.
      // Cancelar o fallar la suma regresa false: el `finally` suelta lo reclamado y no sale ninguna etiqueta de este tramo.
      const copiasPor = new Map();
      if (!automatico) {
        for (const p of preparadas) {
          if (!reclamos.get(p.id).reclamada) continue;   // rechazada, omitida o cambiada: el ciclo de abajo la resuelve
          const aprobadas = await copiasContadas(p, pedidas.get(p.id) ?? copiasDe(p));
          if (aprobadas === null) return false;
          copiasPor.set(p.id, aprobadas);
        }
      }

      for (const p of preparadas) {
        if (envioDetenido()) return false;
        if (automatico && (!p.nombre?.trim() || p.precio <= 0 || existenciaDe(p) <= 0 || p.destino !== 'etiqueta')) {
          resumen.textContent = 'La pieza cambió antes de imprimir. Revisa la cola y retoma la sesión.';
          return false;
        }
        const reclamo = reclamos.get(p.id);
        if (reclamo.rechazada) { rechazadas += 1; if (reclamo.retenida) retenidas += 1; continue; }   // vendida o cambiada: se salta, no aborta el lote
        if (!reclamo.reclamada) {
          if (reclamo.cambio) {
            resumen.textContent = automatico ? 'La pieza cambió antes de imprimir. Revisa la cola y retoma la sesión.' : 'La pieza cambió antes de imprimir. Revisa la lista e intenta otra vez.';
            return false;
          }
          omitidas += 1;
          continue;
        }
        // Las que se pidieron en la columna Etiquetas (de inicio, una por pieza en existencia), topadas a lo contado (#825).
        const copias = automatico ? existenciaDe(p) : copiasPor.get(p.id);
        if (copias === 0) { sinContar += 1; continue; }   // «Hay M» con las M ya impresas: nada que sacar; el `finally` suelta el reclamo
        // Desde aqui lo que pase con esta pieza lo decide su envio, no el cierre del lote.
        sinEnviar.delete(p.id);
        guardarSinEnviar(sinEnviar);
        const detalle = `pieza ${terminadas + 1} de ${ids.length}`;
        resumen.textContent = `Imprimiendo ${detalle}: ${copias} ${copias === 1 ? 'etiqueta' : 'etiquetas'}…`;
        // Si se cierra la página durante BLE, no se reenvía una etiqueta incierta a ciegas.
        if (automatico) localStorage.setItem(CLAVE_DUDOSA, p.id);
        let hechasDePieza = 0;
        const salio = await imprimirEtiquetas(
          p, copias,
          (hechas) => { hechasDePieza = hechas; vista?.progreso?.(p, hechas, copias); resumen.textContent = `Imprimiendo ${detalle}: etiqueta ${hechas} de ${copias}…`; },
          (segundos) => { resumen.textContent = `Pausa de ${segundos} s para que la impresora vacíe lo que tiene (${detalle})…`; },
        );
        vista?.resultado?.(p, hechasDePieza, copias, salio);
        pintarHistorial();
        if (!salio) {
          // No salió: se libera el reclamo propio para que esta u otra pantalla pueda volver a sacarla. No se libera una
          // reimpresión forzada (las etiquetas anteriores siguen pegadas) ni un envío parcial (ya hay etiquetas pegadas
          // y otra pantalla podría reclamar entre liberar y continuar): se conserva el reclamo y lo que falta se
          // continúa como reimpresión.
          if (hechasDePieza > 0) parciales.set(p.id, (parciales.get(p.id) ?? 0) + hechasDePieza);
          const liberada = reclamo.forzada || hechasDePieza > 0 || await liberarEnvio([p.id], { [p.id]: reclamo.etiqueta_en });
          resumen.textContent = (envioDetenido()
            ? `Detenido en la pieza ${terminadas + 1} de ${ids.length}. Las que faltan siguen en la lista.`
            : `Se cortó en la pieza ${terminadas + 1} de ${ids.length} (${p.nombre}): ${errorEnvio()}. Las que faltan siguen en la lista.`)
            + (reclamo.forzada || hechasDePieza > 0 ? ' Las etiquetas que ya estaban pegadas siguen registradas.' : '')
            + (liberada ? '' : ' No se pudo avisar a la base: si otro dispositivo no la saca, usa «Mostrar impresas» y «No salió desde aquí».');
          return false;
        }
        parciales.delete(p.id);
        estadoEnvio(p, 'marcar', undefined, true, reclamo.etiqueta_en);
        if ((automatico || localStorage.getItem(CLAVE_DUDOSA) === p.id) && !estadoEnvio().marcas[p.id]) {
          throw new Error('No se pudo recordar el envío. Revisa el almacenamiento del navegador y la etiqueta.');
        }
        if (localStorage.getItem(CLAVE_DUDOSA) === p.id) localStorage.removeItem(CLAVE_DUDOSA);
        terminadas += 1;
      }
    }
    // Nada salió y no fue por falla de la impresora: se dice por qué, sin presentarlo como envío (#713).
    resumen.textContent = terminadas + omitidas === 0 && rechazadas > 0 && retenidas === rechazadas
      ? `No se imprimió: ${retenidas === 1 ? 'la pieza está' : 'las piezas están'} por aprobar: gerencia la${retenidas === 1 ? '' : 's'} aprueba en Revisar → «Por aprobar».`   // #1075: lo capturado en entrenamiento no sale hasta aprobarlo
      : terminadas + omitidas === 0 && rechazadas > 0
      ? `No se imprimió: ${rechazadas === 1 ? 'la pieza ya no se puede imprimir' : 'las piezas ya no se pueden imprimir'} (vendidas o cambiaron).`
      : `${terminadas} piezas enviadas${omitidas ? `; ${omitidas} ya las había enviado otro dispositivo y no se repitieron` : ''}${rechazadas ? `; ${rechazadas} ${rechazadas === 1 ? 'pieza ya no se puede imprimir' : 'piezas ya no se pueden imprimir'} (vendidas o cambiaron)` : ''}${sinContar ? `; ${sinContar} sin etiquetas nuevas: ya salieron todas las piezas contadas` : ''}. Si alguna no salió, usa «Mostrar impresas» y «No salió desde aquí».`;
    // true solo si salió alguna etiqueta o ya la había sacado otro dispositivo; si todo se rechazó (vendidas o cambiaron), nada salió.
    // Excepción (#468): la automática no se pausa si la única pieza se descartó entre listar y preparar (el servidor devuelve []):
    // no hubo falla de impresión. A mano sigue siendo false: nada salió y quien llama no debe decir «Etiqueta enviada».
    return terminadas + omitidas > 0 || (automatico && rechazadas === 0);
  } catch (error) {
    // Nada de fallar en silencio: si algo revienta a media lista, se dice donde.
    console.error('Etiquetas: fallo el lote', error);
    resumen.textContent = `Se detuvo en la pieza ${terminadas + 1} de ${ids.length}: ${error.message}`;
    return false;
  } finally {
    // Lo reclamado que no llego a mandarse (alto, corte, pieza cambiada) vuelve a la lista, aqui y en las demas pantallas.
    if (sinEnviar.size) {
      if (await liberarEnvio([...sinEnviar.keys()], Object.fromEntries(sinEnviar))) { sinEnviar.clear(); guardarSinEnviar(sinEnviar); } else sinSoltar = true;
    }
    soltarCandado();
    pintarHistorial();
    if (sinSoltar) resumen.textContent += ' No se pudo avisar a la base de las que no se mandaron: se sueltan solas al abrir esta página con red.';
    const aviso = resumen.textContent;
    try { await cargar(); } catch { /* el aviso del envío conserva prioridad */ }
    resumen.textContent = aviso;   // cargar() pinta el conteo encima; el aviso importa mas
    imprimiendo = false;
    pintarControles();
  }
}

/* ---------- impresión automática en la computadora ---------- */

const CLAVE_SESION = 'etiqueta-automatica-desde';
const CLAVE_DUDOSA = 'etiqueta-automatica-dudosa';
const botonAutomatica = document.getElementById('automatica');
let ambiente = null;
const automaticaDisponible = () => ambiente?.ambiente === 'sandbox' || ambiente?.ambiente === 'produccion';
let automaticaDesde = '';
// La sesión vive aquí: al empezar se lee completa una vez y después solo lo que cambió
// (`cambios`). Releerla entera cada 30 s agotaba la cuota diaria de lecturas de D1 (15/10).
let piezasSesion = new Map();
let cambiosDesde = null;   // hora del SERVIDOR de la última consulta, menos un traslape
const TRASLAPE_MS = 2 * 60_000;
let automaticaActiva = false;
let consultandoAutomatica = false;
// «Automática encendida» sobrevive a recargar la página (#784): sin esto una recarga la dejaba apagada sin avisar.
// Pausarla a mano, «Nueva sesión», «Este aparato no imprime» y el tope de 2000 la olvidan; una falla (impresora, red) la conserva.
const CLAVE_ENCENDIDA = 'etiqueta-automatica-encendida';
const recordarAutomatica = (encendida) => {
  try { if (encendida) localStorage.setItem(CLAVE_ENCENDIDA, '1'); else localStorage.removeItem(CLAVE_ENCENDIDA); } catch { /* sin almacenamiento no se recuerda */ }
};
const automaticaRecordada = () => { try { return localStorage.getItem(CLAVE_ENCENDIDA) === '1'; } catch { return false; } };
// Aviso persistente cuando la recarga no pudo reanudarla sola: queda en el botón hasta que un toque la reanude.
let avisoAutomatica = '';
const AVISO_RECONECTAR = 'La automática estaba encendida: toca para reconectar la impresora';

function pintarControles() {
  document.getElementById('imprimir').disabled = imprimiendo || automaticaActiva;
  document.getElementById('marcar').disabled = imprimiendo || automaticaActiva;
  botonAutomatica.disabled = !automaticaActiva && (imprimiendo || consultandoAutomatica);
  document.getElementById('nueva-sesion').disabled = automaticaActiva || imprimiendo || consultandoAutomatica;
  botonAutomatica.textContent = automaticaActiva ? 'Pausar impresión automática' : avisoAutomatica || 'Retomar / iniciar impresión automática';
  vista?.controles?.({ imprimiendo, automaticaActiva, avisoAutomatica });
}

/** `conservar`: pausa por falla (se vuelve a intentar al recargar); sin él es una pausa a mano y se olvida. */
function pausarAutomatica(conservar = false) {
  automaticaActiva = false;
  if (conservar !== true) { recordarAutomatica(false); avisoAutomatica = ''; }
  pintarControles();
}

async function iniciarAutomatica(reanudar = false) {
  if (!automaticaDisponible()) return;
  if (automaticaActiva) {
    pausarAutomatica();
    detenerEnvio();
    resumen.textContent = 'Impresión automática pausada. Las pendientes siguen en la sesión.';
    return;
  }
  if (imprimiendo || consultandoAutomatica) return;
  if (!navigator.bluetooth || !navigator.locks) {
    resumen.textContent = 'Abre esta página en Chrome o Edge en la computadora con Bluetooth.';
    if (reanudar) avisoAutomatica = 'La automática estaba encendida: ábrela en Chrome o Edge en la computadora con Bluetooth';
    return;
  }
  consultandoAutomatica = true;
  pintarControles();
  try {
    // El permiso se pide en el clic, antes de consultar el servidor. Al recargar (#784) no hay clic: solo se reconecta la ya recordada.
    if (!etiqueteraLista()) {
      if (!reanudar) await conectarEtiquetera();
      else if (!await reconectarEtiquetera()) { avisoAutomatica = AVISO_RECONECTAR; resumen.textContent = avisoAutomatica; return; }
    }
    const dudosa = localStorage.getItem(CLAVE_DUDOSA);
    if (dudosa) {
      resumen.textContent = `Envío incierto (${dudosa}). Revisa el papel y la foto; imprime esa pieza manualmente o márcala como impresa antes de retomar.`;
      if (reanudar) avisoAutomatica = 'La automática estaba encendida pero hay un envío incierto: revísalo antes de retomar';
      return;
    }
    const respuesta = await fetch('/api/salud', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!respuesta.ok) throw new Error('No se pudo iniciar la sesión.');
    const salud = await respuesta.json();
    if (!automaticaDisponible() || salud.ambiente !== ambiente.ambiente) return;
    automaticaDesde = localStorage.getItem(CLAVE_SESION) || salud.ahora;
    localStorage.setItem(CLAVE_SESION, automaticaDesde);
    cambiosDesde = null;
    automaticaActiva = true;
    avisoAutomatica = '';
    recordarAutomatica(true);
    detenerEnvio(false);
    resumen.textContent = reanudar ? 'Automática reanudada tras recargar. Esperando la siguiente foto.' : 'Automática activa. Toma las fotos en la cámara del mismo entorno; esperando nombre y precio.';
  } catch (error) {
    avisarFalla(error);
    if (reanudar) avisoAutomatica ||= AVISO_RECONECTAR;
  } finally {
    consultandoAutomatica = false;
    pintarImpresora();
    pintarControles();
  }
  await imprimirNuevas();
}

/** Al abrir la página: si la automática estaba encendida se reanuda sola, o el botón avisa por qué no (#784). */
async function reanudarAutomatica() {
  if (!automaticaRecordada()) return;
  if (noImprime()) return recordarAutomatica(false);   // «Este aparato no imprime» la apaga para siempre en este aparato
  if (!automaticaDisponible()) { resumen.textContent = 'La automática estaba encendida pero no se pudo confirmar el entorno. Recarga la página con red.'; return; }
  await iniciarAutomatica(true);
}

async function imprimirNuevas() {
  if (!automaticaActiva || consultandoAutomatica || imprimiendo) return;
  consultandoAutomatica = true;
  pintarControles();
  try {
    // Una sola pestaña de este navegador consume la sesión a la vez.
    await navigator.locks.request('etiqueta-automatica', { ifAvailable: true }, async (lock) => {
      if (!lock) { resumen.textContent = 'Ya imprime otra pantalla'; return; }
      if (localStorage.getItem(CLAVE_DUDOSA)) {
        pausarAutomatica(true);
        resumen.textContent = 'Hay un envío incierto. Revisa el papel y recupera esa pieza manualmente antes de retomar.';
        return;
      }
      const cambios = cambiosDesde ? `&cambios=${encodeURIComponent(cambiosDesde)}` : '';
      const respuesta = await fetch(`/api/borradores?desde=${encodeURIComponent(automaticaDesde)}${cambios}`, {
        cache: 'no-store', signal: AbortSignal.timeout(15000),
      });
      if (!respuesta.ok) throw new Error(`No se pudo consultar la cola (error HTTP ${respuesta.status}). Revisa la red y la sesión.`);
      const llegadas = await respuesta.json();
      if (!automaticaActiva) return;
      if (!cambios) piezasSesion = new Map();
      for (const p of llegadas) {
        if (p.estado_analisis === 'descartado') piezasSesion.delete(p.id);
        else piezasSesion.set(p.id, p);
      }
      sincronizarMarcas(llegadas.filter((p) => p.estado_analisis !== 'descartado'));   // lo que ya sacó otro dispositivo (#440)
      const servidor = Date.parse(respuesta.headers?.get?.('date') ?? '');
      const ahora = Number.isFinite(servidor) ? servidor : Date.now();
      cambiosDesde = new Date(ahora - TRASLAPE_MS).toISOString();
      const nuevas = [...piezasSesion.values()].sort((a, b) => a.creado_en.localeCompare(b.creado_en));
      const hechas = estadoEnvio().marcas;
      const cola = [];
      let esperando = '', bloqueo = '';
      // Cada capturista tiene su propia mesa: lo que espera de uno solo detiene las siguientes de ese mismo capturista (#779).
      const bloqueados = new Set();
      for (const p of nuevas) {
        // La automática imprime ropa y lo escaneado (#369); el resto de la mercancía general
        // se imprime a mano y nunca detiene la cola (#335).
        // Del escáner: `upc` con código, o vacío si se dio de alta solo con foto (#379). Las fotos de /captura lo traen nulo.
        const delEscaner = p.upc != null;
        if ((p.categoria !== 'ropa' && !delEscaner) || estadoEnvio(p).vigente || existenciaDe(p) <= 0 || esDeSucursal(p) || p.destino !== 'etiqueta') continue;
        if (bloqueados.has(p.capturado_por)) continue;
        const quien = `${p.nombre?.trim() || 'pieza sin nombre'} (capturada ${hora(p.creado_en)})`;
        // Una pieza nueva solo sale de aquí después de «Guardar» en su tarjeta de revisión (#573); mientras, no detiene la cola.
        if (p.por_aprobar || p.suma_por_aprobar) { esperando ||= `Falta que gerencia apruebe en Revisar → «Por aprobar»: ${quien}. La cola sigue.`; continue; }   // #1075
        if (p.por_revisar) { esperando ||= `Por revisar en la tarjeta (precio, cantidad y grado): ${quien}. La cola sigue.`; continue; }
        const lista = p.estado_analisis === 'listo' && p.nombre?.trim() && p.precio > 0;
        // Lo escaneado sale en cuanto se guarda: su cantidad se cierra en el escáner (otro código
        // o Guardar, #446). No detiene la cola: su etiqueta trae el nombre exacto del producto, así que
        // no depende del orden de la mesa, y una pieza que espera foto no frena las demás (#375).
        if (delEscaner && !lista) {
          // Sin coincidencia exacta (nombre y precio) va aparte: se revisa en el admin y sale cuando
          // quede lista; nunca detiene la cola (#385).
          esperando ||= p.estado_analisis === 'error'
            ? `Aparte para revisar en el admin: ${quien}. La cola sigue.`
            : `Identificando lo escaneado: ${quien}. La cola sigue.`;
          continue;
        }
        // Conservar el orden de la mesa aunque un análisis posterior termine primero.
        if (!lista) {
          bloqueo ||= (p.estado_analisis === 'error'
            ? `Una foto necesita revisión: ${quien}. Completa nombre y precio en la cola de revisión.`
            : `Esperando precio de: ${quien}.`) + (p.capturado_por ? ` Es de ${quienDe(p.capturado_por)}; lo de los demás sigue.` : '');
          bloqueados.add(p.capturado_por);
          continue;
        }
        cola.push(p);
      }
      if (cola.length) {
        if (!await imprimir(cola.map((p) => p.id), new Map(), true)) pausarAutomatica(true);
      } else {
        resumen.textContent = bloqueo || esperando || 'Automática activa. Esperando la siguiente foto.';
      }
      await imprimirDeudas();   // #783: después de la cola, nunca antes
      // shortcut: el endpoint limita a 2000 capturas por sesión; empezar otra al alcanzar el tope.
      if (!cambios && llegadas.length === 2000) {
        pausarAutomatica();
        resumen.textContent = 'La sesión llegó a 2000 fotos. Termina las pendientes manualmente y empieza otra sesión.';
      }
    });
  } catch (error) {
    pausarAutomatica(true);
    resumen.textContent = `${error.message} La impresión automática está pausada; retoma cuando se resuelva.`;
  } finally {
    consultandoAutomatica = false;
    pintarControles();
  }
}

/**
 * Etiquetas debidas por un «+N» capturado en otro aparato (#783): la pieza ya existía, así que no entra por `desde`/`creado_en`.
 * El servidor guarda una deuda por folio de suma; se reclama (una sola pantalla gana) y salen N copias, topadas a la existencia de ahora.
 * Va después de la cola y no espera a nadie. Consultar o reclamar con falla se reintenta en la siguiente vuelta sin pausar; si falla la
 * impresión sí se pausa, como en la cola, y lo reclamado que no salió se suelta (salvo lo que ya salió en parte: el resto se saca a mano).
 */
async function imprimirDeudas() {
  if (!automaticaActiva || imprimiendo) return;
  let ganadas, ahora;
  try {
    const respuesta = await fetch(`/api/etiquetas/deudas?desde=${encodeURIComponent(automaticaDesde)}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!respuesta.ok) return;
    const debidas = await respuesta.json();
    if (!debidas.length) return;
    const reclamo = await reclamarDeudas(debidas.map((d) => d.id));
    ganadas = debidas.filter((d) => reclamo.reclamadas.includes(d.id));
    ahora = reclamo.ahora;
  } catch { return; }
  const sinEnviar = Object.fromEntries(ganadas.map((d) => [d.id, ahora]));   // folio -> hora del reclamo propio, de lo aún sin mandar
  imprimiendo = true;
  pintarControles();
  try {
    for (const d of ganadas) {
      if (!automaticaActiva || envioDetenido()) return;
      const respuesta = await fetch('/api/etiquetas', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [d.producto_id] }), signal: AbortSignal.timeout(15000) });
      if (!respuesta.ok) throw new Error(`No se pudo preparar la etiqueta de una suma (error HTTP ${respuesta.status}).`);
      const [p] = await respuesta.json();
      const copias = Math.min(d.copias, existenciaDe(p) ?? 0);
      if (!p || !seImprime(p) || copias <= 0) { delete sinEnviar[d.id]; continue; }   // vendida o cambiada: nada que imprimir, la deuda queda saldada
      const de = d.reimpresion ? 'mandadas desde otro aparato' : 'de una suma';
      resumen.textContent = `Imprimiendo ${copias} ${copias === 1 ? 'etiqueta' : 'etiquetas'} ${de}: ${p.nombre}…`;
      localStorage.setItem(CLAVE_DUDOSA, p.id);   // como en la cola: si la página se cierra a media impresión, no se reenvía a ciegas
      let hechas = 0;
      const salio = await imprimirEtiquetas(p, copias,
        (n) => { hechas = n; resumen.textContent = `Etiquetas ${de} (${p.nombre}): ${n} de ${copias}…`; },
        (segundos) => { resumen.textContent = `Pausa de ${segundos} s para que la impresora vacíe lo que tiene…`; });
      pintarHistorial();
      if (!salio) {
        if (hechas > 0) delete sinEnviar[d.id];
        resumen.textContent = `Se cortó la impresión de las etiquetas ${de} (${p.nombre}): ${errorEnvio()}. `
          + (hechas > 0 ? `Salieron ${hechas} de ${copias}: saca las que faltan en Buscar → Reimprimir.` : 'Sigue pendiente.') + ' La impresión automática está pausada.';
        pausarAutomatica(true);
        return;
      }
      localStorage.removeItem(CLAVE_DUDOSA);
      delete sinEnviar[d.id];
    }
  } catch (error) {
    pausarAutomatica(true);
    resumen.textContent = `${error.message} La impresión automática está pausada; retoma cuando se resuelva.`;
  } finally {
    if (Object.keys(sinEnviar).length) await soltarDeudas(sinEnviar);
    imprimiendo = false;
    pintarControles();
  }
}

botonAutomatica.addEventListener('click', () => iniciarAutomatica());
document.getElementById('nueva-sesion').addEventListener('click', () => {
  if (!automaticaDisponible() || automaticaActiva || imprimiendo || consultandoAutomatica) return;
  localStorage.removeItem(CLAVE_SESION);
  recordarAutomatica(false);
  avisoAutomatica = '';
  pintarControles();
  resumen.textContent = 'Nueva sesión preparada. Inicia la impresión automática antes de tomar las próximas fotos; las pendientes anteriores quedan para impresión manual.';
});
// Con `cambios` cada consulta lee solo lo modificado (índice de la migración 038), y la tienda está en
// Workers Paid: 3 s deja salir la etiqueta casi al guardar (#383). Releer la sesión entera a 2 s agotó
// la cuota gratuita de D1 (#313); no quitar `cambios`.
const CONSULTA_AUTOMATICA_MS = 3000;
setInterval(imprimirNuevas, CONSULTA_AUTOMATICA_MS);
try {
  const respuesta = await fetch('/api/salud', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (respuesta.ok) ambiente = await respuesta.json();
  botonAutomatica.hidden = !automaticaDisponible();
  document.getElementById('nueva-sesion').hidden = botonAutomatica.hidden;
  document.getElementById('ayuda-automatica').hidden = botonAutomatica.hidden;
} catch { /* sin confirmar el entorno, solo queda la impresión manual */ }

await recuperarReclamos();
try {
  await cargar();
} catch (error) {
  console.error('Etiquetas: falló la carga inicial', error);
  lista.innerHTML = '<div class="vacio">No se pudo cargar la lista.</div>';
  resumen.textContent = `No se pudo cargar la lista de etiquetas: ${error.message} Recarga la página para intentar de nuevo.`;
}
const reanudacion = reanudarAutomatica();   // sin esperar: no frena la apertura de la página (reconectar puede tardar)
return { imprimir, pintar, cargar, iniciarAutomatica, pausarAutomatica, reanudacion,
  conexion: conectarDesdeClic, activa: () => automaticaActiva,
  filtrar(codigo) { filtroCodigo = codigo; pintar(); },
  seleccionar(ids) { for (const p of piezas) { if (ids.includes(p.id)) desmarcadas.delete(p.id); else desmarcadas.add(p.id); } pintar(); },
};
}
