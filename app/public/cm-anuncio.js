// Anuncio de una promoción en /cm (#777). Se publica solo después de ver cómo queda; el servidor vuelve a revisar todo.
import { TOPES, ENLACES, campos, errorDeAnuncio, chocaCon, avisoDeChoque, enlaceDe, diaEscrito } from '/anuncio.js';

const $ = (id) => document.getElementById(id);
const form = $('form-anuncio');
const ESTADOS = { vigente: ['Se ve ahora', 'ok'], programado: ['Programado', 'override'], terminado: ['Terminó', 'vacio'], quitado: ['Se quitó', 'vacio'] };
let hoy = '', anuncios = [], editando = null;
let nuevo = crypto.randomUUID();   // el mismo id si se reintenta sin respuesta: el servidor no publica dos

// Todo entra con textContent: el texto lo escribe una persona.
function el(tag, clase, ...dentro) {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  e.append(...dentro);
  return e;
}
function boton(texto, alTocar) {
  const b = el('button', 'mini', texto);
  b.type = 'button';
  b.addEventListener('click', () => alTocar(b));
  return b;
}
function avisar(id, texto, error = false) {
  $(id).textContent = texto;
  $(id).classList.toggle('error', error);
}
const enSitio = (a) => a.desde > hoy ? `Se verá del ${diaEscrito(a.desde, hoy)} al ${diaEscrito(a.hasta, hoy)}` : `Se ve hasta el ${diaEscrito(a.hasta, hoy)}`;

async function pedir(ruta = '', metodo = 'GET', cuerpo) {
  const r = await fetch(`/api/cm/anuncio${ruta}`, { method: metodo, ...(cuerpo ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) } : {}) });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(datos.error || 'No se pudo. Intenta otra vez.'), { contesto: true });
  ({ hoy, anuncios } = datos);
  pintar();
}
const motivo = (e, sinRed) => e.contesto ? e.message : sinRed;

function tarjeta(a) {
  const [texto, clase] = ESTADOS[a.estado];
  const cuando = (iso) => new Date(iso).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'medium', timeStyle: 'short' });
  const art = el('article', `anuncio ${a.estado}`, el('span', `pill ${clase}`, texto), el('b', '', a.titulo), el('p', '', a.oferta), el('p', '', a.condiciones),
    el('small', '', `Del ${diaEscrito(a.desde, hoy)} al ${diaEscrito(a.hasta, hoy)}${enlaceDe(a.enlace) ? ` · Enlace: ${enlaceDe(a.enlace).texto}` : ''}`),
    el('small', '', a.retirado_en ? `Lo quitó ${a.retirado_por} · ${cuando(a.retirado_en)}` : `Lo guardó ${a.actualizado_por} · ${cuando(a.actualizado_en)}`));
  if (a.estado !== 'vigente' && a.estado !== 'programado') return art;
  const fila = el('div', 'fila-botones');
  const normales = () => fila.replaceChildren(boton('Cambiar', () => editar(a)), boton('Quitar', () => {
    const si = boton('Sí, quitarlo ya', async (b) => {
      b.disabled = true;
      try {
        await pedir(`/${a.id}/quitar`, 'POST', {});
        if (editando?.id === a.id) editar(null);
        avisar('aviso-form-anuncio', '');
        avisar('aviso-anuncios', 'Quitado. Deja de verse en el sitio y en el portal en un par de minutos.');
      } catch (e) {
        b.disabled = false;
        avisar('aviso-anuncios', motivo(e, 'Sin conexión: no se sabe si se quitó. Vuelve a tocar «Sí, quitarlo ya».'), true);
      }
    });
    fila.replaceChildren(si, boton('No, dejarlo', normales));
    si.focus();
  }));
  normales();
  art.append(fila);
  return art;
}

function pintar() {
  const activos = anuncios.filter((a) => a.estado === 'vigente' || a.estado === 'programado').sort((x, y) => x.desde < y.desde ? -1 : 1);
  const viejos = anuncios.filter((a) => !activos.includes(a));
  $('anuncios').replaceChildren(...(activos.length ? activos.map(tarjeta) : [el('p', 'desc', 'No hay ningún anuncio puesto.')]));
  if (viejos.length) $('anuncios').append(el('details', '', el('summary', '', `Anteriores (${viejos.length})`), ...viejos.map(tarjeta)));
  form.desde.min = form.hasta.min = editando ? '' : hoy;
}

/** Con un anuncio: lo carga en el formulario para cambiarlo. Con null: formulario en blanco. */
function editar(a) {
  editando = a;
  form.reset();
  if (a) for (const campo of ['titulo', 'oferta', 'condiciones', 'desde', 'hasta', 'enlace']) form[campo].value = a[campo];
  $('anuncio-modo').textContent = a ? `Cambiar «${a.titulo}»` : 'Escribir uno nuevo';
  $('btn-publicar-anuncio').textContent = a ? 'Guardar los cambios' : 'Publicar';
  $('btn-dejar-anuncio').hidden = !a;
  $('anuncio-previa').hidden = true;
  avisar('aviso-form-anuncio', '');
  form.desde.min = form.hasta.min = a ? '' : hoy;
  if (a) form.titulo.focus();
}

function previa(a) {
  const [dia, mes] = new Date(`${a.hasta}T12:00:00Z`).toLocaleDateString('es-MX', { timeZone: 'UTC', day: 'numeric', month: 'short' }).split(' ');
  const enlace = enlaceDe(a.enlace);
  const verPiezas = () => enlace ? [el('p', '', el('u', '', `${enlace.texto} →`))] : [];
  $('previa-sitio').replaceChildren(
    el('div', 'franja', el('b', '', a.titulo), ` · hasta el ${dia} ${mes}`),
    el('div', 'fila', el('div', '', el('div', 'dia', dia, el('small', '', ` ${mes}`)), el('small', '', 'Último día')),
      el('div', '', el('b', '', a.titulo), el('p', '', el('b', '', a.oferta)), el('p', '', a.condiciones), ...verPiezas())));
  $('previa-portal').replaceChildren(
    el('div', 'cabeza', a.titulo, el('span', '', `HASTA EL ${dia} ${mes}`.toUpperCase())), el('p', '', el('b', '', a.oferta)), el('p', '', a.condiciones), ...verPiezas());
  $('anuncio-previa-titulo').textContent = `Así se va a ver · ${enSitio(a)}`;
}

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const a = campos(Object.fromEntries(new FormData(form)));
  const otro = chocaCon(a, anuncios.filter((o) => o.estado === 'vigente' || o.estado === 'programado'), editando?.id);
  const error = errorDeAnuncio(a, hoy, editando?.desde) || (otro ? avisoDeChoque(otro, hoy) : '');
  avisar('aviso-form-anuncio', error, true);
  $('anuncio-previa').hidden = Boolean(error);
  if (error) return;
  previa(a);
  $('anuncio-previa-titulo').focus({ preventScroll: true });
  $('anuncio-previa').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
});
// Cambiar una letra después de verlo obliga a verlo otra vez: se publica exactamente lo que se vio.
form.addEventListener('input', () => { $('anuncio-previa').hidden = true; avisar('aviso-form-anuncio', ''); });
$('btn-dejar-anuncio').addEventListener('click', () => editar(null));

$('btn-publicar-anuncio').addEventListener('click', async (ev) => {
  const b = ev.currentTarget, a = campos(Object.fromEntries(new FormData(form))), era = editando;
  b.disabled = true;
  avisar('aviso-form-anuncio', 'Guardando…');
  try {
    await (era ? pedir(`/${era.id}`, 'PUT', { ...a, version: era.version }) : pedir('', 'POST', { ...a, id: nuevo }));
    nuevo = crypto.randomUUID();
    editar(null);
    avisar('aviso-anuncios', '');
    avisar('aviso-form-anuncio', `${era ? 'Cambios guardados' : 'Listo'}. ${enSitio(a)}. Los cambios tardan un par de minutos en verse.`);
  } catch (e) {
    if (e.contesto && !era) nuevo = crypto.randomUUID();   // el servidor dijo que no: el siguiente intento es otro anuncio
    avisar('aviso-form-anuncio', motivo(e, 'Sin conexión: no se sabe si se guardó. Vuelve a tocar el botón; no se publica dos veces.'), true);
  } finally {
    b.disabled = false;
  }
});

for (const [campo, tope] of Object.entries(TOPES)) form[campo].maxLength = tope;
form.enlace.append(...ENLACES.map(([clave, nombre]) => new Option(nombre, clave)));
try { await pedir(); }
catch (e) { avisar('aviso-anuncios', motivo(e, 'Sin conexión. Recarga la página.'), true); }
