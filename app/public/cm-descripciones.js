// Muestras de descripción por pieza en /cm (#723). Solo gerencia; los textos son borradores y no salen de esta pantalla.
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const miles = (n) => Number(n).toLocaleString('es-MX');
const dolares = (n) => `US$${Number(n).toFixed(5)}`;

const boton = $('btn-muestras');
const aviso = $('aviso-muestras');
let corrida = crypto.randomUUID();   // se repite en un reintento: el servidor no genera ni cobra dos veces la misma

function avisar(texto, error = false) {
  aviso.textContent = texto;
  aviso.classList.toggle('error', error);
}

function pintar(datos) {
  const { piezas, total } = datos;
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
      <small>${miles(p.tokens_entrada)} + ${miles(p.tokens_salida)} tokens · ${dolares(p.costo_usd)}</small>
    </div>
  </article>`).join('');
}

async function pedir(opciones) {
  const r = await fetch('/api/cm/descripciones', opciones);
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(datos.error || 'No se pudieron leer las muestras.');
  return datos;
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

await cargar();
