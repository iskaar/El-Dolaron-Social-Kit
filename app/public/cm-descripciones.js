// Descripción de cada pieza en /cm (#723). Solo gerencia: aprobar borradores, llenar lo que ya existe (cuesta dinero) y las muestras.
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const miles = (n) => Number(n).toLocaleString('es-MX');
const dolares = (n) => `US$${Number(n).toFixed(5)}`;

const boton = $('btn-muestras');
const aviso = $('aviso-muestras');
let corrida = crypto.randomUUID();   // se repite en un reintento: el servidor no genera ni cobra dos veces la misma
let resumen = { pendientes: 0, costo_pieza_usd: 0 };
let borradores = [], llenando = false;
const POR_VEZ = 500;

function avisar(texto, error = false) {
  aviso.textContent = texto;
  aviso.classList.toggle('error', error);
}

function pintar(datos) {
  const { piezas, total } = datos;
  resumen = datos;
  if (!llenando) pintarEstimado();
  if (datos.en_curso) {
    avisar(`Escribiendo… van ${piezas.length} de hasta ${datos.maximo}.`);
    setTimeout(cargar, 5000);
  } else if (!datos.corrida) {
    avisar('Todavía no hay muestras.');
  } else if (!piezas.length) {
    avisar(datos.fin ? 'No hay piezas con foto y existencia que no tengan ya un borrador.' : 'La última corrida se interrumpió. Vuelve a generar.', !datos.fin);
  } else {
    avisar(`${datos.fin ? '' : 'La última corrida se interrumpió; esto alcanzó a guardarse. '}${total.con_texto} de ${piezas.length} con texto. `
      + `Costo real: ${dolares(total.costo_usd)} (${miles(total.tokens_entrada)} tokens de entrada y ${miles(total.tokens_salida)} de salida), `
      + `${dolares(total.costo_usd / piezas.length)} por pieza. Modelo: ${datos.modelo}.`);
  }
  $('muestras').innerHTML = piezas.map((p) => `<article class="muestra">
    <img src="/api/foto/${esc(p.id)}?propia=1" alt="Foto de ${esc(p.nombre)}" loading="lazy" width="104" height="104">
    <div>
      <h3>${esc(p.nombre)}</h3>
      <small>${esc([p.codigo, p.grado].filter(Boolean).join(' · '))}</small>
      <p${p.error ? ' class="error"' : ''}>${esc(p.error || p.descripcion || 'Sin texto.')}</p>
      ${p.caracteristicas?.length ? `<ul>${p.caracteristicas.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}
      <small>${miles(p.tokens_entrada)} + ${miles(p.tokens_salida)} tokens · ${dolares(p.costo_usd)}</small>
    </div>
  </article>`).join('');
}

async function pedir(opciones, ruta = '') {
  const r = await fetch(`/api/cm/descripciones${ruta}`, opciones);
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(datos.error || 'No se pudieron leer las descripciones.');
  return datos;
}

function cuantas() {
  const n = Math.floor(Number($('cuantas').value));
  return Math.max(0, Math.min(n || 0, POR_VEZ, resumen.pendientes));
}

/** El costo se enseña ANTES de tocar el botón, con lo que costó de verdad cada pieza en la última corrida. */
function pintarEstimado(texto = '') {
  const n = cuantas();
  $('aviso-llenar').textContent = `${texto}Faltan ${miles(resumen.pendientes)} piezas con foto y existencia. `
    + (n ? `Llenar ${miles(n)} cuesta cerca de ${dolares(n * resumen.costo_pieza_usd)}.` : '');
  $('btn-llenar').textContent = n ? `Llenar ${miles(n)} piezas` : 'Llenar';
  $('btn-llenar').disabled = !n;
}

async function llenar() {
  const total = cuantas();
  if (!total || !confirm(`Se van a escribir ${miles(total)} borradores. Costo estimado: ${dolares(total * resumen.costo_pieza_usd)}. ¿Seguir?`)) return;
  llenando = true;
  $('btn-llenar').disabled = boton.disabled = true;
  let hechas = 0, costo = 0, fin = '';
  try {
    // De 20 en 20: cada tanda es una corrida. Cerrar la pantalla detiene las que faltan.
    while (hechas < total) {
      $('aviso-llenar').textContent = `Escribiendo… ${miles(hechas)} de ${miles(total)}. No cierres la pantalla.`;
      const datos = await pedir({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ corrida, llenar: Math.min(total - hechas, resumen.maximo) }) });
      if (datos.en_curso) throw new Error('Esa tanda sigue escribiéndose. Espera un momento y vuelve a tocar.');
      corrida = crypto.randomUUID();
      pintar(datos);
      if (!datos.piezas.length) break;
      hechas += datos.piezas.length;
      costo += datos.total.costo_usd;
      if (!datos.total.con_texto && datos.piezas.every((p) => p.tokens_entrada === 0)) throw new Error(datos.piezas[0].error || 'Claude no está contestando.');
    }
    fin = `Listo: ${miles(hechas)} piezas, ${dolares(costo)}. `;
  } catch (e) {
    fin = `Se detuvo en ${miles(hechas)} piezas (${dolares(costo)}). ${e instanceof TypeError ? 'Sin conexión.' : e.message} `;
    if (!(e instanceof TypeError)) corrida = crypto.randomUUID();
  } finally {
    llenando = false;
    boton.disabled = false;
    pintarEstimado(fin);
    await cargarBorradores();
  }
}

async function cargarBorradores(despues = '') {
  try {
    const datos = await pedir(undefined, `/borradores${despues ? `?despues=${despues}` : ''}`);
    if (despues && !datos.piezas.length) return cargarBorradores();   // se acabó la lista: otra vez desde lo más nuevo
    borradores = datos.piezas;
    $('aviso-borradores').classList.remove('error');
    $('aviso-borradores').textContent = datos.total ? `${miles(datos.total)} borradores sin aprobar. Lee, corrige o marca «Quitar» y aprueba.` : 'No hay borradores por aprobar.';
    $('borradores').innerHTML = borradores.map((p, i) => `<article class="muestra">
      <img src="/api/foto/${esc(p.id)}?propia=1" alt="Foto de ${esc(p.nombre)}" loading="lazy" width="104" height="104">
      <div>
        <h3>${esc(p.nombre)}</h3><small>${esc(p.codigo)}</small>
        <textarea data-i="${i}" maxlength="500" aria-label="Descripción de ${esc(p.nombre)}">${esc(p.descripcion)}</textarea>
        <textarea data-datos="${i}" aria-label="Datos de la tarjeta de ${esc(p.nombre)}, uno por renglón" placeholder="Datos de la tarjeta, uno por renglón (hasta 5)">${esc(p.caracteristicas.join('\n'))}</textarea>
        <label class="quitar"><input type="checkbox" data-quitar="${i}"> Quitar descripción y datos</label>
        <small class="error" id="falla-${esc(p.id)}"></small>
      </div>
    </article>`).join('');
    $('btn-aprobar').hidden = !borradores.length;
    $('btn-otros').hidden = datos.total <= borradores.length;
  } catch (e) {
    $('aviso-borradores').classList.add('error');
    $('aviso-borradores').textContent = e instanceof TypeError ? 'Sin conexión. Recarga la página.' : e.message;
  }
}

async function aprobar() {
  const piezas = borradores.map((p, i) => {
    const quitar = document.querySelector(`[data-quitar="${i}"]`).checked;
    return { id: p.id, visto: p.descripcion, datos_visto: p.caracteristicas,
      texto: quitar ? '' : document.querySelector(`textarea[data-i="${i}"]`).value,
      datos: quitar ? [] : document.querySelector(`textarea[data-datos="${i}"]`).value.split('\n').map((d) => d.trim()).filter(Boolean) };
  });
  $('btn-aprobar').disabled = true;
  try {
    const r = await pedir({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ piezas }) }, '/revisar');
    if (!r.fallas.length) await cargarBorradores();
    else {
      // Lo que sí se pudo ya quedó; lo demás se queda en pantalla con lo escrito y su motivo.
      const falla = new Map(r.fallas.map((f) => [f.id, f.error]));
      for (const [i, p] of borradores.entries()) {
        const tarjeta = document.querySelector(`textarea[data-i="${i}"]`).closest('article');
        tarjeta.hidden = !falla.has(p.id);
        $(`falla-${p.id}`).textContent = falla.get(p.id) ?? '';
      }
      $('aviso-borradores').textContent = `Aprobadas ${r.hechas}. Corrige ${r.fallas.length} y vuelve a aprobar.`;
      // Las ya aprobadas salen de la lista: volver a mandarlas diría que cambiaron.
      for (let i = borradores.length - 1; i >= 0; i -= 1) {
        if (!falla.has(borradores[i].id)) { document.querySelector(`textarea[data-i="${i}"]`).closest('article').remove(); borradores.splice(i, 1); }
      }
      [...$('borradores').children].forEach((tarjeta, i) => {
        tarjeta.querySelector('textarea').dataset.i = i;
        tarjeta.querySelector('textarea[data-datos]').dataset.datos = i;
        tarjeta.querySelector('input').dataset.quitar = i;
      });
    }
  } catch (e) {
    $('aviso-borradores').classList.add('error');
    $('aviso-borradores').textContent = e instanceof TypeError ? 'Sin conexión. Vuelve a tocar «Aprobar».' : e.message;
  } finally {
    $('btn-aprobar').disabled = false;
  }
}

async function cargar() {
  try {
    pintar(await pedir());
  } catch (e) {
    avisar(e instanceof TypeError ? 'Sin conexión. Recarga la página para ver las muestras.' : e.message, true);
  }
}

boton.addEventListener('click', async () => {
  boton.disabled = true;
  avisar('Escribiendo hasta 20 borradores. Puede tardar un par de minutos; no cierres la pantalla.');
  try {
    const datos = await pedir({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ corrida }) });
    if (!datos.en_curso) corrida = crypto.randomUUID();
    pintar(datos);
  } catch (e) {
    if (!(e instanceof TypeError)) corrida = crypto.randomUUID();   // el servidor contestó que no: el siguiente toque es otra corrida
    avisar(e instanceof TypeError ? 'Se perdió la conexión. Vuelve a tocar el botón: lo ya generado no se cobra otra vez.' : e.message, true);
  } finally {
    boton.disabled = false;
  }
});

$('cuantas').addEventListener('input', () => pintarEstimado());
$('btn-llenar').addEventListener('click', llenar);
$('btn-aprobar').addEventListener('click', aprobar);
$('btn-otros').addEventListener('click', () => cargarBorradores(borradores.at(-1)?.fila));

await Promise.all([cargar(), cargarBorradores()]);
