// Chat de la caja (Issue #1114): mensajes entre tiendas y WhatsApp de clientes de esta tienda. Sin dependencias.
// La ventana es un <dialog> modal: mientras está abierta el lector no cobra (caja.html: `libre` del lector) y al cerrarla
// el foco vuelve a #codigo. Solo sondea mientras está abierta; cerrada, la marca de «nuevo» llega con /api/avisos.
const $ = (id) => document.getElementById(id);
const CLAVE_VISTO = 'chat-visto';   // id del último mensaje interno que esta computadora ya mostró
const CADA_MS = 8000;
const hora = (iso) => new Date(iso).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** ¿Hay mensajes internos que esta computadora no ha mostrado? `ultimo` viene de /api/avisos. */
export const hayNuevo = (ultimo, visto) => Number(ultimo) > (Number(visto) || 0);
/** Texto de la marca del botón «Chat» ('' = sin marca). */
export const marcaChat = (nuevo, whatsapp) => [nuevo ? 'nuevo' : '', whatsapp > 0 ? `${whatsapp} WhatsApp` : ''].filter(Boolean).join(' · ');
/** Renglón de la lista de conversaciones de WhatsApp. */
export const tituloConversacion = (c) => [`${c.nombre || 'Cliente'}${c.fin ? ` ···${c.fin}` : ''}`, ...(c.apartados?.length ? [`apartado ${c.apartados.join(', ')}`] : []),
  ...(c.espera ? ['espera respuesta'] : [])].join(' · ');

/** #1161: los mensajes que aún no se pintaron. Envío y sondeo pueden leer a la vez el mismo `desde`; sin esto se veían repetidos. */
export const mensajesNuevos = (mensajes, ultimo) => (mensajes ?? []).filter((m) => m.id > ultimo);

const leerVisto = () => { try { return Number(localStorage.getItem(CLAVE_VISTO)) || 0; } catch { return 0; } };
const guardarVisto = (id) => { try { if (id > leerVisto()) localStorage.setItem(CLAVE_VISTO, String(id)); } catch { /* sin almacenamiento: solo se pierde la marca */ } };

export function iniciarChat({ alCerrar }) {
  const dialogo = $('dialogo-chat');
  let yo = null, ultimoId = 0, timer = null, senal = { chat: 0, whatsapp: 0 };
  let conversaciones = [], abierta = null;
  const decir = (texto = '') => { $('chat-msg').textContent = texto; };
  const pintarMarca = () => {
    const marca = marcaChat(hayNuevo(senal.chat, leerVisto()), senal.whatsapp);
    $('chat-n').hidden = !marca;
    $('chat-n').textContent = marca;
    $('chat-wa-n').hidden = !(senal.whatsapp > 0);
    $('chat-wa-n').textContent = String(senal.whatsapp || '');
  };
  const burbuja = (mio, cabecera, texto) => {
    const m = document.createElement('div');
    m.className = `chat-m${mio ? ' mio' : ''}`;
    const c = document.createElement('small'), t = document.createElement('span');
    c.textContent = cabecera; t.textContent = texto;
    m.append(c, t);
    return m;
  };
  const alFinal = (lista) => { lista.scrollTop = lista.scrollHeight; };

  /* ---------- Sucursales ---------- */
  async function cargar() {
    try {
      const r = await fetch(`/api/chat?desde=${ultimoId}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return decir(d.error || 'No se pudo leer el chat.');
      if (!yo) {
        yo = { tienda: d.tienda, gerencia: !!d.gerencia, tiendas: d.tiendas };
        for (const [clave, nombre] of Object.entries(d.tiendas)) if (yo.gerencia || clave !== yo.tienda) $('chat-para').append(new Option(`Solo ${nombre}`, clave));
      }
      const lista = $('chat-lista');
      if (!ultimoId) lista.replaceChildren();
      for (const m of mensajesNuevos(d.mensajes, ultimoId)) {
        const de = m.gerencia ? 'Gerencia' : yo.tiendas[m.tienda] ?? m.tienda;
        lista.append(burbuja(m.tienda === yo.tienda && !!m.gerencia === yo.gerencia,
          `${de} · ${m.nombre}${m.para ? ` → solo ${yo.tiendas[m.para] ?? m.para}` : ''} · ${hora(m.creado_en)}`, m.texto));
        ultimoId = Math.max(ultimoId, m.id);
      }
      if (!lista.children.length) { const p = document.createElement('p'); p.className = 'nota'; p.textContent = 'Todavía no hay mensajes entre tiendas.'; lista.append(p); }
      else if (d.mensajes.length) { lista.querySelector('p.nota')?.remove(); alFinal(lista); }
      guardarVisto(ultimoId);
      pintarMarca();
    } catch { decir('Sin red: el chat no se pudo actualizar.'); }
  }
  $('chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const texto = $('chat-texto').value.trim();
    if (!texto) return;
    const boton = $('chat-enviar');
    boton.disabled = true; decir();
    try {
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ texto, para: $('chat-para').value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) decir(d.error || 'No se pudo enviar.');
      else { $('chat-texto').value = ''; await cargar(); }
    } catch { decir('Sin red: el mensaje no se envió. Intenta de nuevo.'); }
    boton.disabled = false;
    $('chat-texto').focus();
  });

  /* ---------- WhatsApp de clientes ---------- */
  function pintarConversaciones() {
    const caja = $('wa-conversaciones');
    if (!conversaciones.length) { const p = document.createElement('p'); p.className = 'nota'; p.textContent = 'Nadie de esta tienda ha escrito en las últimas 24 horas.'; return caja.replaceChildren(p); }
    caja.replaceChildren(...conversaciones.map((c) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = `wa-fila${c.espera ? ' espera' : ''}`;
      const t = document.createElement('strong'), u = document.createElement('span');
      t.textContent = tituloConversacion(c);
      u.textContent = c.mensajes.at(-1)?.texto ?? '';
      b.append(t, u);
      b.addEventListener('click', () => abrir(c));
      return b;
    }));
  }
  function abrir(c) {
    abierta = c;
    $('wa-conversaciones').hidden = $('wa-actualizar').hidden = !!c;
    $('wa-abierta').hidden = !c;
    if (!c) return;
    $('wa-quien').textContent = tituloConversacion({ ...c, espera: false });
    $('wa-lista').replaceChildren(...c.mensajes.map((m) => burbuja(m.sentido === 'saliente',
      `${m.sentido === 'saliente' ? m.por || 'El Dolarón' : c.nombre || 'Cliente'} · ${hora(m.hora)}`, m.texto)));
    alFinal($('wa-lista'));
    $('wa-texto').focus();
  }
  async function cargarWa() {
    decir('Buscando conversaciones…');
    try {
      const r = await fetch('/api/chat/whatsapp');
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return decir(d.error || 'No se pudieron leer los WhatsApp.');
      conversaciones = d.conversaciones;
      decir();
      abrir(null);
      pintarConversaciones();
    } catch { decir('Sin red: no se pudieron leer los WhatsApp.'); }
  }
  $('wa-volver').addEventListener('click', () => { abrir(null); pintarConversaciones(); });
  $('wa-actualizar').addEventListener('click', cargarWa);
  $('wa-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const texto = $('wa-texto').value.trim();
    if (!texto || !abierta) return;
    const boton = $('wa-enviar'), c = abierta;
    boton.disabled = true; decir();
    try {
      const r = await fetch('/api/chat/whatsapp/responder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ de: c.de, texto }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) decir(d.error || 'No se pudo enviar.');
      else {
        c.mensajes.push({ sentido: 'saliente', texto, hora: d.creado || new Date().toISOString(), por: 'esta caja' });
        c.espera = false;
        $('wa-texto').value = '';
        if (abierta === c) abrir(c);
      }
    } catch { decir('Sin red: no se sabe si el mensaje salió. Actualiza la lista antes de reenviarlo.'); }
    boton.disabled = false;
  });

  /* ---------- Ventana ---------- */
  function ver(whatsapp) {
    $('chat-sucursales').hidden = whatsapp;
    $('chat-whatsapp').hidden = !whatsapp;
    $('chat-ver-sucursales').setAttribute('aria-pressed', String(!whatsapp));
    $('chat-ver-whatsapp').setAttribute('aria-pressed', String(whatsapp));
    decir();
    if (whatsapp) cargarWa(); else $('chat-texto').focus();
  }
  $('chat-ver-sucursales').addEventListener('click', () => ver(false));
  $('chat-ver-whatsapp').addEventListener('click', () => ver(true));
  $('abrir-chat').addEventListener('click', () => {
    if (dialogo.open) return;
    dialogo.showModal();
    ver(false);
    cargar();
    timer = setInterval(() => { if (!document.hidden) cargar(); }, CADA_MS);
  });
  $('chat-cerrar').addEventListener('click', () => dialogo.close());
  dialogo.addEventListener('close', () => { clearInterval(timer); timer = null; alCerrar(); });

  return {
    /** Lo que trae /api/avisos: `chat` (id del último mensaje interno ajeno) y `whatsapp` (personas que esperan respuesta). */
    avisar(nueva) { senal = { ...senal, ...nueva }; pintarMarca(); },
  };
}
