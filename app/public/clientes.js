// Pantalla /clientes (gerencia): directorio de socios, validacion temporal por PIN y bitacora completa de Dolarones.
// Todo dato del servidor se inserta con textContent (nunca HTML dinamico). El token de identidad vive solo en memoria.
const $ = (id) => document.getElementById(id);

const ENCABEZADO_ID = 'x-identidad-socios';
const FORMAS = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', mixto: 'Mixto' };
const CANALES = { portal: 'Portal', tienda: 'Tienda', equipo: 'Equipo' };
const ESTADO_TICKET = {
  acreditado: { txt: 'Acreditado', cls: 'ok' },
  por_liberar: { txt: 'Por liberar', cls: 'ojo' },
  sin_derecho: { txt: 'Sin derecho', cls: '' },
  pendiente_revisar: { txt: 'Por revisar', cls: 'mal' },
  cancelado: { txt: 'Cancelado', cls: '' },
  antes_promocion: { txt: 'Antes de promo', cls: '' },
};
const ESTADO_LOTE = {
  disponible: { txt: 'Disponible', cls: 'ok' },
  por_liberar: { txt: 'Por liberar', cls: 'ojo' },
  agotado: { txt: 'Agotado', cls: '' },
  vencido: { txt: 'Vencido', cls: '' },
};
const ORIGEN_LOTE = {
  compra: 'Compra',
  promo: 'Bono promoción',
  reinauguracion: 'Bono reinauguración',
  regalo: 'Regalo apertura',
  referido: 'Referidos',
  reto: 'Equipo (reto)',
};

const estado = {
  pagina: 1,
  filtro: '',
  tipo: 'clientes',
  canal: '',
  orden: 'actividad',
  q: '',
  seleccionado: null,
  tab: 'bitacora',
  catBitacora: 'todo',
  verificado: false,
  expiraMs: 0,
  tienePin: true,
  migracionPendiente: false,
  reqLista: 0,
  reqDetalle: 0,
  ultimoDetalle: null,
};

// Token temporal de identidad en memoria (nunca en almacenamiento del navegador ni URL).
let tokenIdentidad = '';

const el = (tag, clase, texto) => {
  const n = document.createElement(tag);
  if (clase) n.className = clase;
  if (texto !== undefined && texto !== null) n.textContent = String(texto);
  return n;
};

const num = (n) => Number(n ?? 0).toLocaleString('es-MX');
const dos = (c) => (Number(c ?? 0) / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pesos = (c) => `$${dos(c)}`;
const dol = (c) => `${dos(c)} D`;
const telFmt = (t) => (t && t.length === 10 ? `${t.slice(0, 3)} ${t.slice(3, 6)} ${t.slice(6)}` : t || 'Sin teléfono');

/** En celular cada renglón se apila: cada celda lleva el nombre de su columna. */
function rotular(thead, tbody) {
  const nombres = [...thead.querySelectorAll('th')].map((th) => th.textContent);
  for (const tr of tbody.children) [...tr.children].forEach((td, i) => { td.dataset.col = nombres[i] ?? ''; });
  return tbody;
}

function limpiarNodos(nodo) {
  while (nodo.firstChild) nodo.removeChild(nodo.firstChild);
}

function mostrarError(texto) {
  const e = $('error-global');
  e.hidden = !texto;
  e.textContent = texto || '';
}

function cabeceras(extra = {}) {
  const h = { ...extra };
  if (tokenIdentidad) h[ENCABEZADO_ID] = tokenIdentidad;
  return h;
}

async function pedirJson(url, opts = {}) {
  const r = await fetch(url, { cache: 'no-store', ...opts, headers: cabeceras(opts.headers || {}) });
  const cuerpo = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, cuerpo };
}

function actualizarIdentidad(verificado, expiraIso, migracionPendiente) {
  estado.verificado = !!verificado;
  estado.expiraMs = expiraIso ? Date.parse(expiraIso) : 0;
  estado.migracionPendiente = !!migracionPendiente;
  if (!estado.verificado) tokenIdentidad = '';

  const avisoMig = $('aviso-migracion');
  avisoMig.hidden = !estado.migracionPendiente;
  if (estado.migracionPendiente) {
    avisoMig.textContent = 'Falta ejecutar la migración 109 (sesiones confidenciales) en la base de datos. Mientras tanto solo está disponible la vista sin datos personales.';
  }

  $('q').placeholder = estado.verificado
    ? 'Buscar por #socio, nombre, teléfono, correo, DOL… o folio'
    : 'Buscar por #socio, DOL… o folio de ticket';
  $('btn-identidad').hidden = estado.verificado;
  $('btn-bloquear').hidden = !estado.verificado;
  pintarRelojIdentidad();
}

function pintarRelojIdentidad() {
  const pill = $('estado-id');
  if (!estado.verificado) {
    pill.className = 'estado';
    pill.textContent = 'Vista sin datos personales';
    return;
  }
  const restanSeg = Math.max(0, Math.floor((estado.expiraMs - Date.now()) / 1000));
  if (restanSeg <= 0) {
    actualizarIdentidad(false, null, estado.migracionPendiente);
    cargarTodo();
    return;
  }
  const min = String(Math.floor(restanSeg / 60)).padStart(2, '0');
  const seg = String(restanSeg % 60).padStart(2, '0');
  pill.className = 'estado ok';
  pill.textContent = `Datos completos · ${min}:${seg}`;
}

setInterval(() => {
  if (estado.verificado) pintarRelojIdentidad();
}, 1000);

/* ---------- KPIs y directorio ---------- */

function pintarKpis(t) {
  const cont = $('kpis');
  limpiarNodos(cont);
  const tarjetas = [
    { etq: 'Socios registrados', val: num(t.socios), sub: t.equipo ? `+ ${num(t.equipo)} de equipo` : 'Clientes Dolarones' },
    { etq: 'Con saldo vivo', val: num(t.con_saldo), sub: `${num(t.con_portal)} con acceso al portal` },
    { etq: 'Saldo disponible', val: dol(t.disponible), sub: 'Listo para canjear en caja' },
    { etq: 'Por liberar', val: dol(t.por_liberar), sub: `Pasivo vivo total: ${dol(t.saldo_vivo)}` },
    { etq: 'Por revisar', val: num(t.por_revisar), sub: 'Compras o apartados con alertas', alerta: t.por_revisar > 0, filtro: 'revisar' },
  ];
  for (const k of tarjetas) {
    const nodo = k.filtro ? el('button', `kpi${k.alerta ? ' alerta' : ''}`) : el('div', `kpi${k.alerta ? ' alerta' : ''}`);
    if (k.filtro) {
      nodo.type = 'button';
      nodo.addEventListener('click', () => aplicarFiltroRapido(k.filtro));
    }
    nodo.append(el('span', 'etq', k.etq), el('span', 'val', k.val), el('span', 'sub', k.sub));
    cont.append(nodo);
  }
}

function aplicarFiltroRapido(f) {
  estado.filtro = f;
  estado.pagina = 1;
  for (const b of $('filtros-rapidos').querySelectorAll('button')) {
    b.setAttribute('aria-pressed', b.dataset.filtro === f ? 'true' : 'false');
  }
  cargarDirectorio();
}

function urlDirectorio() {
  const p = new URLSearchParams();
  if (estado.tipo !== 'clientes') p.set('tipo', estado.tipo);
  if (estado.canal) p.set('canal', estado.canal);
  if (estado.filtro) p.set('filtro', estado.filtro);
  if (estado.orden !== 'actividad') p.set('orden', estado.orden);
  if (estado.q.trim()) p.set('q', estado.q.trim());
  if (estado.pagina > 1) p.set('pagina', String(estado.pagina));
  const qs = p.toString();
  return `/api/clientes${qs ? '?' + qs : ''}`;
}

async function cargarDirectorio() {
  const seq = ++estado.reqLista;
  $('cuenta-dir').textContent = 'Cargando socios…';
  try {
    const { ok, cuerpo } = await pedirJson(urlDirectorio());
    if (seq !== estado.reqLista) return;
    if (!ok) {
      mostrarError(cuerpo.error ?? 'No se pudo cargar el directorio de socios.');
      $('cuenta-dir').textContent = '';
      return;
    }
    mostrarError('');
    actualizarIdentidad(cuerpo.verificado, cuerpo.expira_en, cuerpo.migracion_pendiente);
    pintarKpis(cuerpo.totales);
    pintarDirectorio(cuerpo);
  } catch {
    if (seq === estado.reqLista) { mostrarError('Sin conexión: no se pudo cargar el directorio.'); $('cuenta-dir').textContent = ''; }
  }
}

function pintarDirectorio(d) {
  $('aviso-busqueda').hidden = !d.busqueda_restringida;
  $('btn-limpiar-q').hidden = !estado.q.trim();
  $('cuenta-dir').textContent = d.total === 0
    ? 'Sin coincidencias'
    : `${num(d.total)} ${d.total === 1 ? 'socio' : 'socios'}`;

  const lista = $('lista-socios');
  limpiarNodos(lista);
  if (!d.clientes.length) {
    lista.append(el('p', 'vacio', d.busqueda_restringida
      ? 'Valida tu identidad con tu PIN para buscar por nombre, teléfono o correo.'
      : 'Ningún socio coincide con estos filtros.'));
  } else {
    for (const c of d.clientes) {
      const item = el('button', 'socio-item');
      item.type = 'button';
      item.setAttribute('role', 'listitem');
      if (estado.seleccionado && (String(estado.seleccionado) === String(c.numero) || estado.seleccionado === c.id)) {
        item.setAttribute('aria-current', 'true');
      }
      item.addEventListener('click', () => seleccionarSocio(c.numero));

      const top = el('div', 'socio-item-top');
      const titulo = c.nombre ? `#${c.numero} · ${c.nombre}` : `Socio #${c.numero}`;
      top.append(el('span', 'socio-item-nombre', titulo), el('span', 'monto', dol(c.saldo_vivo)));

      const meta = el('div', 'nota', [CANALES[c.canal] ?? c.canal, c.tiene_portal ? 'Portal activo' : 'Sin portal',
        `${num(c.compras_count)} ${c.compras_count === 1 ? 'compra' : 'compras'} (${pesos(c.compras_netas)})`, ...(c.telefono ? [telFmt(c.telefono)] : [])].join(' · '));
      const avisos = el('div', 'fila');
      if (c.alertas > 0) avisos.append(el('span', 'estado mal', `⚠ ${c.alertas} por revisar`));
      if (c.por_liberar > 0) avisos.append(el('span', 'estado ojo', `+${dol(c.por_liberar)} por liberar`));

      item.append(top, meta, avisos);
      lista.append(item);
    }
  }

  const nav = $('paginacion');
  limpiarNodos(nav);
  const paginas = Math.max(1, Math.ceil(d.total / d.por_pagina));
  if (paginas > 1) {
    const ant = el('button', 'btn btn-ghost btn-chico', 'Anterior');
    ant.type = 'button';
    ant.disabled = d.pagina <= 1;
    ant.addEventListener('click', () => { estado.pagina--; cargarDirectorio(); });
    const sig = el('button', 'btn btn-ghost btn-chico', 'Siguiente');
    sig.type = 'button';
    sig.disabled = d.pagina >= paginas;
    sig.addEventListener('click', () => { estado.pagina++; cargarDirectorio(); });
    nav.append(ant, el('span', '', `Página ${d.pagina} de ${paginas}`), sig);
  }
}

/* ---------- Detalle del socio y bitacora ---------- */

// En celular el detalle ocupa el lugar del directorio: se abre desde arriba y al volver se regresa a la misma altura.
const unaColumna = matchMedia('(max-width: 1059px)');
let alturaDirectorio = 0;

function seleccionarSocio(numeroOId) {
  if (unaColumna.matches && !$('workspace').classList.contains('con-seleccion')) alturaDirectorio = scrollY;
  estado.seleccionado = String(numeroOId);
  $('workspace').classList.add('con-seleccion');
  if (unaColumna.matches) scrollTo(0, 0);
  history.replaceState(null, '', `#${encodeURIComponent(estado.seleccionado)}`);
  for (const btn of $('lista-socios').querySelectorAll('.socio-item')) {
    const esEste = btn.querySelector('.socio-item-nombre')?.textContent?.startsWith(`#${numeroOId} `)
      || btn.querySelector('.socio-item-nombre')?.textContent === `Socio #${numeroOId}`;
    btn.setAttribute('aria-current', esEste ? 'true' : 'false');
  }
  cargarDetalle();
}

async function cargarDetalle() {
  if (!estado.seleccionado) return;
  const seq = ++estado.reqDetalle;
  const cont = $('detalle-contenido');
  $('detalle-vacio').hidden = true;
  cont.hidden = false;
  if (!estado.ultimoDetalle || String(estado.ultimoDetalle.socio?.numero) !== String(estado.seleccionado)) {
    limpiarNodos(cont);
    cont.append(el('p', 'vacio', 'Cargando información y bitácora del socio…'));
  }

  try {
    const { ok, cuerpo } = await pedirJson(`/api/clientes/${encodeURIComponent(estado.seleccionado)}`);
    if (seq !== estado.reqDetalle) return;
    if (!ok) {
      limpiarNodos(cont);
      cont.append(el('p', 'aviso mal', cuerpo.error ?? 'No se pudo cargar el detalle del socio.'));
      return;
    }
    actualizarIdentidad(cuerpo.verificado, cuerpo.expira_en, cuerpo.migracion_pendiente);
    estado.ultimoDetalle = cuerpo;
    pintarDetalle(cuerpo);
  } catch {
    if (seq === estado.reqDetalle) {
      limpiarNodos(cont);
      cont.append(el('p', 'aviso mal', 'Sin conexión: no se pudo cargar el detalle del socio.'));
    }
  }
}

function pintarDetalle(d) {
  const cont = $('detalle-contenido');
  limpiarNodos(cont);
  const s = d.socio;

  // Boton volver (solo visible en movil)
  const volver = el('button', 'btn btn-ghost btn-volver', '← Volver al directorio');
  volver.type = 'button';
  volver.addEventListener('click', () => {
    estado.seleccionado = null;
    $('workspace').classList.remove('con-seleccion');
    $('detalle-contenido').hidden = true;
    $('detalle-vacio').hidden = false;
    history.replaceState(null, '', location.pathname);
    if (unaColumna.matches) scrollTo(0, alturaDirectorio);
  });
  cont.append(volver);

  // Cabecera
  const cab = el('div', 'ficha-cabecera');
  const izq = el('div');
  const h2 = el('h2', 'ficha-titulo');
  h2.append(el('span', '', s.nombre ? `#${s.numero} · ${s.nombre}` : `Socio #${s.numero}`));
  if (s.es_equipo) h2.append(el('span', 'estado ojo', 'Cuenta de equipo'));
  izq.append(h2);
  izq.append(el('p', 'nota', `Alta: ${s.creado_tienda || '—'} · Canal: ${CANALES[s.canal] ?? s.canal} · Bases: ${s.bases_version || '—'}`));

  const badges = el('div', 'ficha-badges');
  badges.append(el('span', `estado ${s.tiene_portal ? 'ok' : ''}`, s.tiene_portal ? 'Portal activo (SMS)' : 'Sin portal todavía'));
  if (s.codigo_referido) badges.append(el('span', 'estado', `Código ${s.codigo_referido}`));
  if (s.codigo_activo) badges.append(el('span', 'estado ok', `Código DC- activo (máx. ${dol(s.codigo_activo.maximo)})`));
  if (s.piloto) badges.append(el('span', 'estado', 'Piloto familia y amigos'));
  cab.append(izq, badges);
  cont.append(cab);

  // Caja de privacidad / datos confidenciales
  if (!d.verificado) {
    const caja = el('div', 'caja-privacidad bloqueada');
    const txt = el('div');
    txt.append(
      el('strong', '', 'Datos personales ocultos por seguridad'),
      el('div', 'nota', 'Nombre, teléfono, correo, quien registró y nombres de referidos se muestran solo tras validar tu identidad con PIN de gerencia.'),
    );
    const btn = el('button', 'btn btn-navy', 'Validar identidad con PIN');
    btn.type = 'button';
    btn.addEventListener('click', abrirModalPin);
    caja.append(txt, btn);
    cont.append(caja);
  } else {
    const caja = el('div', 'caja-privacidad abierta');
    const grid = el('div', 'datos-personales');

    const cTel = el('div', 'dato-p');
    cTel.append(el('span', '', 'Teléfono'));
    const telWrap = el('div', 'dato-tel');
    telWrap.append(el('b', '', telFmt(s.telefono)));
    if (s.telefono) {
      const copiar = el('button', 'btn btn-ghost btn-chico', 'Copiar');
      copiar.type = 'button';
      copiar.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(s.telefono);
          copiar.textContent = 'Copiado';
          setTimeout(() => { copiar.textContent = 'Copiar'; }, 1500);
        } catch { /* sin permiso de portapapeles */ }
      });
      telWrap.append(copiar);
    }
    cTel.append(telWrap);

    const cCorreo = el('div', 'dato-p');
    cCorreo.append(el('span', '', 'Correo'), el('b', '', s.correo || 'Sin correo'));

    const cAlta = el('div', 'dato-p');
    cAlta.append(el('span', '', 'Registrado por'), el('b', '', s.registrado_por || '—'));

    const cBases = el('div', 'dato-p');
    cBases.append(el('span', '', 'Aceptó bases'), el('b', '', s.bases_aceptadas_tienda || s.creado_tienda || '—'));

    grid.append(cTel, cCorreo, cAlta, cBases);
    caja.append(grid);
    cont.append(caja);
  }

  // Saldos y cuadre contable
  const q = d.cuadre;
  const saldos = el('div', 'saldos-grid');
  for (const [etq, val] of [
    ['Disponible hoy', dol(q.disponible)],
    ['Por liberar', dol(q.por_liberar)],
    ['Vencido histórico', dol(q.guardado_vencido)],
    ['Total emitido', dol(q.emitido)],
    ['Canjeado neto', dol(q.canjeado_neto)],
  ]) {
    const c = el('div', 'saldo-celda');
    c.append(el('span', '', etq), el('b', '', val));
    saldos.append(c);
  }
  cont.append(saldos);

  const banda = el('div', `aviso cuadre ${q.cuadra ? 'ok' : 'mal'}`);
  banda.append(
    el('strong', '', q.cuadra ? '✓ Libro del socio cuadrado al centavo' : `⚠ Descuadre detectado (${dol(q.diferencia)})`),
    el('span', '', `Emitido ${dol(q.emitido)} − canjeado ${dol(q.canjeado_neto)} − vencido ${dol(q.vencido)} − retirado ${dol(q.retirado)} = vivo ${dol(q.vivo_calculado)}`),
  );
  cont.append(banda);

  // Diagnostico automatico de quejas / alertas
  if (d.diagnostico.length > 0) {
    const diag = el('div', 'diagnostico');
    for (const item of d.diagnostico) {
      const box = el('div', `aviso diag-item ${{ alerta: 'mal', aviso: 'ojo' }[item.nivel] ?? ''}`);
      box.append(el('b', '', item.titulo), el('span', '', item.detalle));
      diag.append(box);
    }
    cont.append(diag);
  }

  // Tabs
  const tabs = el('div', 'pestanas');
  tabs.setAttribute('role', 'tablist');
  const definicionTabs = [
    ['bitacora', `Bitácora completa (${d.bitacora.length})`],
    ['tickets', `Tickets y compras (${d.tickets.length})`],
    ['lotes', `Lotes (${d.lotes.length})`],
    ['otros', `Vales, referidos y apartados (${d.vales_reclamados.length + d.referidos.invitados.length + d.pedidos.length})`],
  ];
  const panel = el('div', 'tab-panel');
  const pintarTab = () => {
    for (const b of tabs.querySelectorAll('button')) {
      b.setAttribute('aria-selected', b.dataset.tab === estado.tab ? 'true' : 'false');
    }
    limpiarNodos(panel);
    if (estado.tab === 'bitacora') pintarBitacora(panel, d);
    else if (estado.tab === 'tickets') pintarTickets(panel, d);
    else if (estado.tab === 'lotes') pintarLotes(panel, d);
    else pintarOtros(panel, d);
  };
  for (const [clave, titulo] of definicionTabs) {
    const b = el('button', '', titulo);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.dataset.tab = clave;
    b.setAttribute('aria-selected', estado.tab === clave ? 'true' : 'false');
    b.addEventListener('click', () => { estado.tab = clave; pintarTab(); });
    tabs.append(b);
  }
  cont.append(tabs, panel);
  pintarTab();
}

function pintarBitacora(panel, d) {
  const categorias = [
    ['todo', 'Todo'],
    ['abono', 'Abonos'],
    ['canje', 'Canjes'],
    ['reverso', 'Reversos'],
    ['vencimiento', 'Vencimientos'],
    ['sin_abono', 'Sin abono / alertas'],
    ['sin_derecho', 'Sin derecho (<$100)'],
    ['vale', 'Vales'],
  ];
  const barra = el('div', 'filtros-bitacora');
  for (const [clave, etiqueta] of categorias) {
    const b = el('button', 'chip-filtro', etiqueta);
    b.type = 'button';
    b.setAttribute('aria-pressed', estado.catBitacora === clave ? 'true' : 'false');
    b.addEventListener('click', () => {
      estado.catBitacora = clave;
      pintarBitacora(panel, d);
    });
    barra.append(b);
  }
  limpiarNodos(panel);
  panel.append(barra);

  const eventos = d.bitacora.filter((e) => {
    if (estado.catBitacora === 'todo') return true;
    if (estado.catBitacora === 'sin_abono') return e.categoria === 'sin_abono' || e.categoria === 'pedido_sin_socio';
    return e.categoria === estado.catBitacora;
  });

  if (!eventos.length) {
    panel.append(el('p', 'vacio', 'No hay eventos en esta categoría.'));
    return;
  }

  const wrap = el('div', 'deslizable');
  const tabla = el('table', 'tabla');
  const thead = el('thead');
  const trH = el('tr');
  for (const [t, cls] of [['Fecha (tienda)', ''], ['Movimiento / suceso', ''], ['Importe', 'num'], ['Saldo mov.', 'num'], ['Ticket', ''], ...(d.verificado ? [['Autor', '']] : [])]) {
    trH.append(el('th', cls, t));
  }
  thead.append(trH);

  const tbody = el('tbody');
  for (const e of eventos) {
    const tr = el('tr', (e.categoria === 'sin_abono' || e.categoria === 'pedido_sin_socio') ? 'resaltada' : '');
    tr.append(el('td', '', e.fecha_tienda || '—'));

    const tdEv = el('td');
    tdEv.append(el('strong', '', e.titulo), el('span', 'subtexto', e.detalle));
    tr.append(tdEv);

    const clsImp = e.importe == null ? 'num' : e.importe > 0 ? 'num pos' : 'num';
    const txtImp = e.importe == null ? '—' : `${e.importe > 0 ? '+' : ''}${dol(e.importe)}`;
    tr.append(el('td', clsImp, txtImp));
    tr.append(el('td', 'num', e.saldo_despues == null ? '—' : dol(e.saldo_despues)));

    const tdTic = el('td');
    if (e.venta_id) {
      const btn = el('button', 'btn btn-ghost btn-chico', 'Ver ticket');
      btn.type = 'button';
      btn.addEventListener('click', () => abrirTicket(d.socio.numero, e.venta_id));
      tdTic.append(btn);
    } else {
      tdTic.textContent = '—';
    }
    tr.append(tdTic);

    if (d.verificado) tr.append(el('td', 'subtexto', e.autor || '—'));
    tbody.append(tr);
  }
  tabla.append(thead, rotular(thead, tbody));
  wrap.append(tabla);
  panel.append(wrap);
}

function pintarTickets(panel, d) {
  if (!d.tickets.length) {
    panel.append(el('p', 'vacio', 'Este socio todavía no tiene ventas ligadas a su cuenta.'));
    return;
  }
  const wrap = el('div', 'deslizable');
  const tabla = el('table', 'tabla');
  const thead = el('thead');
  const trH = el('tr');
  for (const [t, cls] of [
    ['Fecha / tienda', ''],
    ['Compra y pago', ''],
    ['Total', 'num'],
    ['Dinero neto', 'num'],
    ['D esperados', 'num'],
    ['D acreditados', 'num'],
    ['Estado Dolarones', ''],
    ['', ''],
  ]) {
    trH.append(el('th', cls, t));
  }
  thead.append(trH);

  const tbody = el('tbody');
  for (const t of d.tickets) {
    const tr = el('tr', t.estado_dolarones === 'pendiente_revisar' ? 'resaltada' : '');
    const tdF = el('td');
    tdF.append(el('span', '', t.fecha_tienda));
    tdF.append(el('span', 'subtexto', `${t.tienda_nombre || 'Tienda'} · ${t.caja || 'sin caja'}`));
    if (t.desfase_sync) tdF.append(el('span', 'estado ojo', `Sincronizada ${t.registrado_tienda}`));

    const tdP = el('td');
    tdP.append(el('strong', '', t.piezas_resumen));
    const descPago = [FORMAS[t.forma_pago] ?? t.forma_pago];
    if (t.dolarones_usados > 0) descPago.push(`usó ${dol(t.dolarones_usados)}`);
    if (t.pedido_folio) descPago.push(`Apartado P-${t.pedido_folio}`);
    tdP.append(el('span', 'subtexto', descPago.join(' · ')));

    const st = ESTADO_TICKET[t.estado_dolarones] ?? { txt: t.estado_dolarones, cls: '' };
    const tdEst = el('td');
    tdEst.append(el('span', `estado ${st.cls}`, st.txt), el('span', 'subtexto', t.explicacion_dolarones));

    const tdAcc = el('td');
    const btn = el('button', 'btn btn-ghost btn-chico', 'Detalle');
    btn.type = 'button';
    btn.addEventListener('click', () => abrirTicket(d.socio.numero, t.id));
    tdAcc.append(btn);

    tr.append(
      tdF,
      tdP,
      el('td', 'num', pesos(t.total)),
      el('td', 'num', pesos(t.dinero_neto)),
      el('td', 'num', dol(t.d_esperados)),
      el('td', 'num pos', dol(t.d_acreditados_compra + t.d_acreditados_bonos)),
      tdEst,
      tdAcc,
    );
    tbody.append(tr);
  }
  tabla.append(thead, rotular(thead, tbody));
  wrap.append(tabla);
  panel.append(wrap);
}

function pintarLotes(panel, d) {
  if (!d.lotes.length) {
    panel.append(el('p', 'vacio', 'Este socio no tiene lotes de Dolarones registrados.'));
    return;
  }
  const wrap = el('div', 'deslizable');
  const tabla = el('table', 'tabla');
  const thead = el('thead');
  const trH = el('tr');
  for (const [t, cls] of [
    ['Origen', ''],
    ['Estado', ''],
    ['Emitido', 'num'],
    ['Restante', 'num'],
    ['Disponible desde', ''],
    ['Vence', ''],
    ['Cuadre', ''],
  ]) {
    trH.append(el('th', cls, t));
  }
  thead.append(trH);

  const tbody = el('tbody');
  for (const l of d.lotes) {
    const tr = el('tr', l.cuadra ? '' : 'resaltada');
    const tdOrig = el('td');
    tdOrig.append(el('strong', '', ORIGEN_LOTE[l.origen] ?? l.origen), el('span', 'subtexto', `Creado ${l.creado_tienda}`));
    const st = ESTADO_LOTE[l.estado] ?? { txt: l.estado, cls: '' };
    const tdEst = el('td');
    tdEst.append(el('span', `estado ${st.cls}`, st.txt));
    const tdCuadre = el('td');
    tdCuadre.append(el('span', `estado ${l.cuadra ? 'ok' : 'mal'}`, l.cuadra ? '✓ Cuadra' : `Dif ${dol(l.diferencia)}`));

    tr.append(
      tdOrig,
      tdEst,
      el('td', 'num', dol(l.importe)),
      el('td', 'num', dol(l.restante)),
      el('td', '', l.disponible_tienda),
      el('td', '', l.vence_tienda),
      tdCuadre,
    );
    tbody.append(tr);
  }
  tabla.append(thead, rotular(thead, tbody));
  wrap.append(tabla);
  panel.append(wrap);
}

function pintarOtros(panel, d) {
  // Apertura / piloto
  const resumen = el('div', 'tarjetas-resumen');
  const cApertura = el('div', 'info-caja');
  cApertura.append(
    el('b', '', 'Premio de apertura'),
    el('span', '', d.socio.premio_apertura
      ? `Canal ${d.socio.premio_apertura.canal} · orden #${d.socio.premio_apertura.orden} · ${dol(d.socio.premio_apertura.importe)}${d.socio.premio_apertura.primera_llegada ? ' (Primera llegada)' : ''}`
      : 'Sin premio de apertura asignado.'),
  );
  const cRef = el('div', 'info-caja');
  const inv = d.referidos.invitado_por;
  cRef.append(
    el('b', '', 'Invitación recibida'),
    el('span', '', inv
      ? `Invitado por Socio #${inv.numero}${inv.nombre ? ` (${inv.nombre})` : ''} · estado: ${inv.estado}`
      : 'No se registró con código de referido.'),
  );
  resumen.append(cApertura, cRef);
  panel.append(resumen);

  // Vales reclamados
  const sVales = el('div', 'subseccion');
  sVales.append(el('h3', '', `Vales de papel pasados a cuenta (${d.vales_reclamados.length})`));
  if (!d.vales_reclamados.length) {
    sVales.append(el('p', 'nota', 'Ningún vale de papel pasado a esta cuenta.'));
  } else {
    const wrap = el('div', 'deslizable');
    const tabla = el('table', 'tabla');
    const thead = el('thead');
    const trH = el('tr');
    for (const t of ['Reclamado el', 'Compra original', 'Vale papel', 'Acreditado socio', 'Ticket']) trH.append(el('th', '', t));
    thead.append(trH);
    const tbody = el('tbody');
    for (const v of d.vales_reclamados) {
      const tr = el('tr');
      const tdBtn = el('td');
      const b = el('button', 'btn btn-ghost btn-chico', 'Ver ticket');
      b.type = 'button';
      b.addEventListener('click', () => abrirTicket(d.socio.numero, v.venta_id));
      tdBtn.append(b);
      tr.append(
        el('td', '', v.reclamado_tienda),
        el('td', '', `${v.creado_tienda} · ${pesos(v.venta_total ?? 0)}`),
        el('td', 'num', dol(v.importe)),
        el('td', 'num pos', dol(v.lote_importe ?? v.importe)),
        tdBtn,
      );
      tbody.append(tr);
    }
    tabla.append(thead, rotular(thead, tbody));
    wrap.append(tabla);
    sVales.append(wrap);
  }
  panel.append(sVales);

  // Invitados por este socio
  const sInv = el('div', 'subseccion');
  sInv.append(el('h3', '', `Personas invitadas (${d.referidos.invitados.length})`));
  if (!d.referidos.invitados.length) {
    sInv.append(el('p', 'nota', 'Todavía no tiene referidos registrados.'));
  } else {
    const wrap = el('div', 'deslizable');
    const tabla = el('table', 'tabla');
    const thead = el('thead');
    const trH = el('tr');
    for (const t of ['Invitado', 'Estado', 'Registro', 'Liberación']) trH.append(el('th', '', t));
    thead.append(trH);
    const tbody = el('tbody');
    for (const i of d.referidos.invitados) {
      const tr = el('tr');
      tr.append(
        el('td', '', i.nombre ? `#${i.numero} · ${i.nombre}` : `Socio #${i.numero}`),
        el('td', '', i.estado === 'liberado' ? 'Liberado (+25 D)' : 'Pendiente (compra ≥ $150)'),
        el('td', '', i.creado_tienda),
        el('td', '', i.liberado_tienda || '—'),
      );
      tbody.append(tr);
    }
    tabla.append(thead, rotular(thead, tbody));
    wrap.append(tabla);
    sInv.append(wrap);
  }
  panel.append(sInv);

  // Apartados / Pedidos vinculados por telefono
  const sPed = el('div', 'subseccion');
  sPed.append(el('h3', '', `Apartados y pedidos del teléfono (${d.pedidos.length})`));
  if (!d.pedidos.length) {
    sPed.append(el('p', 'nota', 'No hay apartados registrados con el teléfono de este socio.'));
  } else {
    const wrap = el('div', 'deslizable');
    const tabla = el('table', 'tabla');
    const thead = el('thead');
    const trH = el('tr');
    for (const t of ['Folio', 'Estado', 'Entrega', 'Anticipo / Saldo', 'Creado', 'Venta final']) trH.append(el('th', '', t));
    thead.append(trH);
    const tbody = el('tbody');
    for (const p of d.pedidos) {
      const tr = el('tr', p.sin_socio_en_venta ? 'resaltada' : '');
      const tdF = el('td');
      tdF.append(el('strong', '', `P-${p.folio}`));
      if (p.cliente) tdF.append(el('span', 'subtexto', p.cliente));
      const tdEst = el('td');
      tdEst.append(el('span', `estado ${p.sin_socio_en_venta ? 'mal' : ''}`, p.sin_socio_en_venta ? 'Vendido sin socio' : p.estado));
      const tdVen = el('td');
      if (p.venta_id) {
        const b = el('button', 'btn btn-ghost btn-chico', 'Ver venta');
        b.type = 'button';
        b.addEventListener('click', () => abrirTicket(d.socio.numero, p.venta_id));
        tdVen.append(b);
      } else {
        tdVen.textContent = '—';
      }
      tr.append(
        tdF,
        tdEst,
        el('td', '', p.entrega === 'envio' ? `Envío (${pesos(p.envio)})` : 'Tienda'),
        el('td', 'num', `${pesos(p.anticipo)} / ${pesos(p.saldo)}`),
        el('td', '', p.creado_tienda),
        tdVen,
      );
      tbody.append(tr);
    }
    tabla.append(thead, rotular(thead, tbody));
    wrap.append(tabla);
    sPed.append(wrap);
  }
  panel.append(sPed);
}

/* ---------- Dialogos: PIN de identidad y detalle de ticket ---------- */

function abrirModalPin() {
  $('pin-error').hidden = true;
  $('pin-error').textContent = '';
  $('pin-input').value = '';
  $('dlg-identidad').showModal();
  $('pin-input').focus();
}

$('pin-cancelar').addEventListener('click', () => $('dlg-identidad').close());

$('form-pin').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = $('pin-input').value.trim();
  if (!/^\d{6}$/.test(pin)) {
    $('pin-error').textContent = 'El PIN debe tener exactamente 6 dígitos.';
    $('pin-error').hidden = false;
    return;
  }
  $('pin-enviar').disabled = true;
  $('pin-error').hidden = true;
  try {
    const { ok, cuerpo } = await pedirJson('/api/clientes/identidad', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    if (!ok) {
      $('pin-error').textContent = cuerpo.error ?? 'No se pudo validar tu identidad.';
      $('pin-error').hidden = false;
      return;
    }
    tokenIdentidad = cuerpo.token || '';
    actualizarIdentidad(true, cuerpo.expira_en, false);
    $('dlg-identidad').close();
    $('pin-input').value = '';
    await cargarTodo();
  } catch {
    $('pin-error').textContent = 'Sin conexión: intenta de nuevo.';
    $('pin-error').hidden = false;
  } finally {
    $('pin-enviar').disabled = false;
  }
});

$('btn-identidad').addEventListener('click', abrirModalPin);
$('btn-validar-busqueda').addEventListener('click', abrirModalPin);

$('btn-bloquear').addEventListener('click', async () => {
  await pedirJson('/api/clientes/identidad', { method: 'DELETE' }).catch(() => null);
  tokenIdentidad = '';
  actualizarIdentidad(false, null, estado.migracionPendiente);
  await cargarTodo();
});

$('dlg-ticket-cerrar').addEventListener('click', () => $('dlg-ticket').close());

async function abrirTicket(numeroSocio, ventaId) {
  const cuerpo = $('dlg-ticket-cuerpo');
  limpiarNodos(cuerpo);
  cuerpo.append(el('p', 'vacio', 'Cargando ticket…'));
  $('dlg-ticket').showModal();
  try {
    const { ok, cuerpo: d } = await pedirJson(`/api/clientes/${encodeURIComponent(numeroSocio)}/ticket/${encodeURIComponent(ventaId)}`);
    limpiarNodos(cuerpo);
    if (!ok) {
      cuerpo.append(el('p', 'aviso mal', d.error ?? 'No se pudo abrir el ticket.'));
      return;
    }
    const v = d.venta;
    $('dlg-ticket-titulo').textContent = `Ticket · ${v.fecha_tienda}`;
    cuerpo.append(el('p', 'nota', `${v.tienda_nombre || 'Tienda'} · ${v.caja || 'sin caja'} · ${FORMAS[v.forma_pago] ?? v.forma_pago}${v.cajero ? ` · cobró ${v.cajero}` : ''}${d.socio.nombre ? ` · Socio #${d.socio.numero} (${d.socio.nombre})` : ` · Socio #${d.socio.numero}`}`));
    if (!d.socio.ligado_al_ticket) {
      cuerpo.append(el('div', 'aviso mal', 'Esta venta vino de un apartado con el teléfono del socio, pero se cobró sin asignar socio en caja.'));
    }
    if (v.cancelada) {
      cuerpo.append(el('div', 'aviso mal', `Ticket cancelado completo el ${v.cancelada_en}${v.cancelada_por ? ` por ${v.cancelada_por}` : ''}: ${v.motivo_cancelacion || 'sin motivo'}.`));
    }

    const wrap = el('div', 'deslizable');
    const tabla = el('table', 'tabla');
    const thead = el('thead');
    const trH = el('tr');
    for (const [t, cls] of [['Pieza', ''], ['Cant.', 'num'], ['Precio', 'num'], ['Importe', 'num']]) trH.append(el('th', cls, t));
    thead.append(trH);
    const tbody = el('tbody');
    for (const l of d.lineas) {
      const restan = l.cantidad - l.cancelada_cantidad;
      const tr = el('tr');
      const tdNom = el('td');
      tdNom.append(el('strong', '', l.nombre), el('span', 'subtexto codigo', l.codigo));
      if (l.cancelada_cantidad > 0) tdNom.append(el('span', 'subtexto', `${l.cancelada_cantidad} devuelta(s)`));
      tr.append(tdNom, el('td', 'num', String(restan)), el('td', 'num', pesos(l.precio)), el('td', 'num', pesos(l.precio * restan)));
      tbody.append(tr);
    }
    tabla.append(thead, rotular(thead, tbody));
    wrap.append(tabla);
    cuerpo.append(wrap);

    const pares = el('dl', 'ticket-pares');
    const addPar = (k, val) => { pares.append(el('dt', '', k), el('dd', '', val)); };
    addPar('Total ticket', pesos(v.total));
    if (v.descuento > 0) addPar('Descuento', `− ${pesos(v.descuento)}`);
    if (v.dolarones > 0) addPar('Pagado con Dolarones', dol(v.dolarones));
    if (v.anticipo > 0) addPar(`Anticipo${v.pedido_folio ? ` P-${v.pedido_folio}` : ''}`, `− ${pesos(v.anticipo)}`);
    if (v.devuelto > 0) addPar('Devuelto', `− ${pesos(v.devuelto)}`);
    if (v.dolarones_devueltos > 0) addPar('Dolarones regresados', dol(v.dolarones_devueltos));
    cuerpo.append(pares);

    const hMovs = el('h3', '', `Movimientos de Dolarones en este ticket (${d.movimientos_dolarones.length})`);
    cuerpo.append(hMovs);
    if (!d.movimientos_dolarones.length) {
      cuerpo.append(el('p', 'nota', 'Este ticket no generó ni consumió movimientos de Dolarones para este socio.'));
    } else {
      const mWrap = el('div', 'deslizable');
      const mTab = el('table', 'tabla');
      const mHead = el('thead');
      const mTrH = el('tr');
      for (const t of ['Fecha', 'Concepto', 'Importe', 'Vigencia']) mTrH.append(el('th', '', t));
      mHead.append(mTrH);
      const mBody = el('tbody');
      for (const m of d.movimientos_dolarones) {
        const tr = el('tr');
        tr.append(
          el('td', '', m.fecha_tienda),
          el('td', '', m.titulo),
          el('td', m.importe >= 0 ? 'num pos' : 'num', `${m.importe >= 0 ? '+' : ''}${dol(m.importe)}`),
          el('td', '', m.vence_tienda ? `Hasta ${m.vence_tienda.slice(0, 10)}` : '—'),
        );
        mBody.append(tr);
      }
      mTab.append(mHead, rotular(mHead, mBody));
      mWrap.append(mTab);
      cuerpo.append(mWrap);
    }
  } catch {
    limpiarNodos(cuerpo);
    cuerpo.append(el('p', 'aviso mal', 'Sin conexión: no se pudo cargar el ticket.'));
  }
}

/* ---------- Eventos ---------- */

async function cargarTodo() {
  await Promise.all([cargarDirectorio(), estado.seleccionado ? cargarDetalle() : Promise.resolve()]);
}

for (const b of $('filtros-rapidos').querySelectorAll('button')) {
  b.addEventListener('click', () => aplicarFiltroRapido(b.dataset.filtro ?? ''));
}

$('f-tipo').addEventListener('change', (e) => { estado.tipo = e.target.value; estado.pagina = 1; cargarDirectorio(); });
$('f-canal').addEventListener('change', (e) => { estado.canal = e.target.value; estado.pagina = 1; cargarDirectorio(); });
$('f-orden').addEventListener('change', (e) => { estado.orden = e.target.value; estado.pagina = 1; cargarDirectorio(); });

let esperaBuscar;
$('q').addEventListener('input', (e) => {
  estado.q = e.target.value;
  estado.pagina = 1;
  clearTimeout(esperaBuscar);
  esperaBuscar = setTimeout(cargarDirectorio, 260);
});
$('form-buscar').addEventListener('submit', (e) => {
  e.preventDefault();
  estado.q = $('q').value;
  estado.pagina = 1;
  cargarDirectorio();
});
$('btn-limpiar-q').addEventListener('click', () => {
  $('q').value = '';
  estado.q = '';
  estado.pagina = 1;
  cargarDirectorio();
});

const hashInicial = decodeURIComponent(location.hash.replace(/^#/, '')).trim();
if (hashInicial) {
  estado.seleccionado = hashInicial;
  $('workspace').classList.add('con-seleccion');
}

cargarTodo();
