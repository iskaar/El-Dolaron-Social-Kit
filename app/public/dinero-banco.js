// «Tarjeta y transferencias» de /dinero (#908, fase 3): por tienda y por corte, si la terminal dio lo mismo que el sistema, si ese dinero ya llegó y si llegaron
// las transferencias. Todo sale de /api/dinero/banco; aquí no se calcula ningún saldo, solo se nombra. Va aparte: si falla, el resto de /dinero sigue igual.
// Los textos (`respuestas`, `textoTerminal`, `textoDinero`, `textoTransferencias`) son funciones puras y se prueban en src/dinero-banco.test.ts.
export const pesos = (centavos) => (centavos / 100).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const escapar = (texto) => String(texto ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fechaHora = (iso) => new Date(iso).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'short' });
const dia = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date(iso));
const diaCorto = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('es-MX', { timeZone: 'UTC', dateStyle: 'short' });
const suma = (xs) => xs.reduce((s, x) => s + x, 0);
const cuantos = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const signo = (n) => (n > 0 ? '+' : '') + pesos(n);

/* ---------- los textos ---------- */

const DE_BANCO = (c) => c.destino === 'banco';
/** Las tres respuestas de una tienda. `falta` = todavía hay algo que hacer; `vacio` = no hay nada que contestar. */
export function respuestas(cortes, transferencias) {
  const malos = cortes.filter((c) => c.estado_terminal === 'no_cuadra').length, explicados = cortes.filter((c) => c.estado_terminal === 'explicado').length;
  const banco = suma(cortes.filter(DE_BANCO).map((c) => c.pendiente)), titular = suma(cortes.filter((c) => !DE_BANCO(c)).map((c) => c.pendiente));
  const faltan = suma(transferencias.map((t) => t.importe));
  const conTarjeta = cortes.some((c) => c.sistema !== 0 || c.terminal !== 0);
  const dinero = [titular > 0 && `${pesos(titular)} que debe el titular de la terminal`, banco > 0 && `${pesos(banco)} en el banco`].filter(Boolean);
  return [
    { pregunta: '¿La terminal dio lo mismo que el sistema?', falta: malos > 0, vacio: !conTarjeta,
      respuesta: malos ? `No, en ${cuantos(malos, 'corte', 'cortes')}` : explicados ? `Sí, menos en ${cuantos(explicados, 'corte ya explicado', 'cortes ya explicados')}` : conTarjeta ? 'Sí' : 'Sin cobros con tarjeta' },
    { pregunta: '¿Llegó el dinero de la tarjeta?', falta: dinero.length > 0, vacio: !conTarjeta,
      respuesta: dinero.length ? `Faltan ${dinero.join(' y ')}` : banco < 0 ? `Nada pendiente; el banco va a descontar ${pesos(-banco)} de devoluciones` : conTarjeta ? 'Nada pendiente' : 'Sin cobros con tarjeta' },
    { pregunta: '¿Llegaron las transferencias?', falta: transferencias.length > 0, vacio: !transferencias.length && !cortes.some((c) => c.transferencias),
      respuesta: transferencias.length ? `${transferencias.length === 1 ? 'Falta' : 'Faltan'} ${transferencias.length} por confirmar: ${pesos(faltan)}` : cortes.some((c) => c.transferencias) ? 'Nada pendiente' : 'Sin transferencias' },
  ];
}
const comparar = (c) => `La terminal dio ${pesos(c.terminal)} y el sistema ${pesos(c.sistema)}: ${c.terminal < c.sistema ? 'faltan' : 'sobran'} ${pesos(Math.abs(c.terminal - c.sistema))}`;
export function textoTerminal(c) {
  if (c.estado_terminal === 'sin_tarjeta') return 'Sin tarjeta';
  if (c.estado_terminal === 'cuadra') return `Igual: ${pesos(c.sistema)}`;
  if (c.estado_terminal === 'mercado_pago') return `${pesos(c.sistema)}, confirmado por Mercado Pago`;
  if (c.estado_terminal === 'devolucion') return `Solo devoluciones a tarjeta: ${pesos(c.sistema)}`;
  return c.explicacion === null ? comparar(c) : `${comparar(c)}. Explicado: ${c.explicacion}`;
}
export function textoDinero(c) {
  if (c.cobrar === 0) return '—';
  const parte = c.pendiente === c.cobrar ? '' : ` de ${pesos(c.cobrar)}`;
  if (!DE_BANCO(c)) return c.pendiente > 0 ? `El titular debe ${pesos(c.pendiente)}${parte}` : c.cobrar < 0 ? 'Descontado de la cuenta del titular' : 'El titular ya lo pagó';
  return c.pendiente > 0 ? `Falta en el banco: ${pesos(c.pendiente)}${parte}` : c.pendiente < 0 ? `Por descontar del próximo depósito: ${pesos(-c.pendiente)}` : 'Revisado en el banco';
}
export const textoTransferencias = (c) => !c.transferencias ? '—'
  : c.transferencias_pendientes ? `${c.transferencias_pendientes === 1 ? 'Falta' : 'Faltan'} ${c.transferencias_pendientes} de ${c.transferencias}: ${pesos(c.transferencias_faltan)}` : `${cuantos(c.transferencias, 'revisada', 'revisadas')}`;

const NOMBRE_DESTINO = { titular: 'el titular de la terminal, que lo entrega en efectivo', banco: 'el banco' };
const QUE = { terminal: 'Terminal contra sistema', deposito: 'Depósito de la terminal', transferencia: 'Transferencias' };
const ETIQUETA = { comision: 'comisión de la terminal', pendiente: 'falta una parte', perdido: 'ya no va a llegar', de_mas: 'llegó de más' };

/* ---------- la pantalla ---------- */

let raiz, datos = null, retirando = '';
const abiertas = new Set();
// Un identificador por formulario hasta que se guarde: reintentar con mala señal no lo registra dos veces.
const ids = {};
const hoy = () => dia(new Date().toISOString());
const deTienda = (clave) => [datos.cortes.filter((c) => c.tienda === clave), datos.transferencias.filter((t) => t.tienda === clave)];
const deCorte = (c) => `${fechaHora(c.hasta)} · ${c.caja} · ${c.cajero}`;
const nota = (texto, obligatoria = false) => `<label class="ancho">${texto}<textarea name="nota" maxlength="300" rows="2"${obligatoria ? ' required' : ''}></textarea></label>`;
const estadoForma = '<p class="ancho estado-forma" role="status" aria-live="polite"></p>';
const renglon = (valor, monto, texto, importe) => `<label class="corte"><input type="checkbox" name="partida" value="${escapar(valor)}" data-monto="${monto}"><span>${texto}</span><b>${pesos(importe)}</b></label>`;

function formaExplicar(c) {
  return `<form class="panel" data-que="terminal" data-llave="${c.id}"><p>${escapar(deCorte(c))}<br><b class="falta">${escapar(comparar(c))}.</b></p>
    ${datos.puede_escribir ? `<div class="campos">${nota('¿Por qué no dan lo mismo?', true)}<button type="submit">Guardar explicación</button>${estadoForma}</div>` : ''}</form>`;
}
function formaDeposito(clave, cortes) {
  const lista = cortes.map((c) => datos.puede_escribir ? renglon(c.id, c.pendiente, escapar(deCorte(c)) + (c.pendiente < 0 ? '<br><span class="suave">Devolución a tarjeta: el banco la descuenta</span>' : ''), c.pendiente)
    : `<div class="corte"><span>${escapar(deCorte(c))}</span><b>${pesos(c.pendiente)}</b></div>`).join('');
  return `<form class="panel" data-que="deposito" data-llave="${clave}"><h3>Falta que llegue al banco</h3>
    ${datos.puede_escribir ? '<p class="suave">Cuando veas el depósito en el banco, marca de qué cortes es y escribe cuánto llegó. Uno solo puede traer varios cortes.</p>' : ''}<div>${lista}</div>
    ${datos.puede_escribir ? `<div class="campos">
      <div class="ancho resumen"><span>Lo marcado suma</span><b data-esperado>${pesos(0)}</b></div>
      <label>¿Qué día llegó?<input name="fecha" type="date" value="${hoy()}" max="${hoy()}" required></label>
      <label>¿Cuánto llegó? ($)<input name="recibido" type="number" min="0" step="0.01" inputmode="decimal" required></label>
      <p class="ancho" data-diferencia hidden></p>
      <label class="ancho" data-motivo hidden>¿Por qué llegó menos?<select name="etiqueta"><option value="">Elige…</option><option value="comision">Es la comisión de la terminal</option>
        <option value="pendiente">Falta una parte: se sigue esperando</option><option value="perdido">Ya no va a llegar</option></select></label>
      ${nota('Nota (obligatoria si llegó de más o si ya no va a llegar)')}
      <button type="submit">Guardar depósito</button>${estadoForma}</div>` : ''}</form>`;
}
function formaTransferencias(clave, lista) {
  const dias = [...new Set(lista.map((t) => dia(t.en)))];
  return `<form class="panel" data-que="transferencia" data-llave="${clave}"><h3>Transferencias por confirmar</h3>
    ${datos.puede_escribir ? '<p class="suave">Marca las que ya viste en el banco. Las que Banxico confirma no salen aquí.</p>' : ''}
    ${dias.map((d) => {
      const suyas = lista.filter((t) => dia(t.en) === d), total = suma(suyas.map((t) => t.importe));
      const titulo = `<span><b>${diaCorto(d)}</b> · ${cuantos(suyas.length, 'transferencia', 'transferencias')}</span><b>${pesos(total)}</b>`;
      return `<div class="dia">${datos.puede_escribir ? `<label class="corte"><input type="checkbox" data-dia aria-label="Marcar todas las del ${diaCorto(d)}">${titulo}</label>` : `<div class="corte">${titulo}</div>`}
        ${suyas.map((t) => {
          const texto = `${escapar(t.donde)}${t.caja ? ` · ${escapar(t.caja)}` : ''}${t.en_avisos ? '<br><span class="suave">Banxico no la confirmó: si llegó, valídala en ' + (datos.puede_escribir ? '<a href="/avisos#transferencias">Avisos</a>' : 'Avisos') + '</span>' : ''}`;
          return datos.puede_escribir ? renglon(t.ref, t.importe, texto, t.importe) : `<div class="corte"><span>${texto}</span><b>${pesos(t.importe)}</b></div>`;
        }).join('')}</div>`;
    }).join('')}
    ${datos.puede_escribir ? `<div class="campos">
      <div class="ancho resumen"><span>Lo marcado suma</span><b data-esperado>${pesos(0)}</b></div>
      <label class="ancho">¿Qué día las viste en el banco?<input name="fecha" type="date" value="${hoy()}" max="${hoy()}" required></label>
      ${nota('Nota (obligatoria si ya no van a llegar)')}
      <button type="submit" value="llego">Ya llegaron</button><button type="submit" value="perdido" class="claro">Ya no van a llegar</button>${estadoForma}</div>` : ''}</form>`;
}
function panel(clave) {
  const [cortes, transferencias] = deTienda(clave);
  const malos = cortes.filter((c) => c.estado_terminal === 'no_cuadra');
  const banco = cortes.filter((c) => DE_BANCO(c) && c.pendiente !== 0).reverse(), titular = cortes.filter((c) => !DE_BANCO(c) && c.pendiente > 0);
  return `${malos.length ? `<div class="panel"><h3>La terminal no dio lo mismo que el sistema</h3>${malos.map(formaExplicar).join('')}</div>` : ''}
    ${banco.length ? formaDeposito(clave, banco) : ''}
    ${titular.length ? `<div class="panel"><h3>Lo debe el titular de la terminal</h3>
      <p class="suave">Entrega en efectivo lo que se cobra en su terminal. Aquí no se marca: ${datos.puede_escribir ? 'registra su pago en <a href="/reportes#finanzas">Reportes, Terminal de tarjeta</a>, y' : 'cuando se registra su pago'} se descuenta del corte más viejo al más nuevo.</p></div>` : ''}
    ${transferencias.length ? formaTransferencias(clave, transferencias) : ''}
    ${cortes.length ? `<div class="panel"><h3>Corte por corte</h3><div class="tabla"><table><thead><tr><th>Corte</th><th>Terminal</th><th>Dinero de la tarjeta</th><th>Transferencias</th></tr></thead><tbody>${cortes.map((c) => `<tr>
      <td data-label="Corte">${escapar(deCorte(c))}</td><td data-label="Terminal"${c.estado_terminal === 'no_cuadra' ? ' class="falta"' : ''}>${escapar(textoTerminal(c))}</td>
      <td data-label="Dinero"${c.pendiente > 0 ? ' class="falta"' : ''}>${escapar(textoDinero(c))}</td><td data-label="Transferencias"${c.transferencias_pendientes ? ' class="falta"' : ''}>${escapar(textoTransferencias(c))}</td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
}
function tienda(t) {
  const [cortes, transferencias] = deTienda(t.clave);
  if (!cortes.length && !transferencias.length) return `<div class="tienda"><b class="nombre">${escapar(t.nombre)}</b><p class="suave">Nada que revisar todavía desde el ${diaCorto(dia(datos.desde))}.</p></div>`;
  const tres = respuestas(cortes, transferencias), abierta = abiertas.has(t.clave);
  return `<div class="tienda"><b class="nombre">${escapar(t.nombre)}</b>
    <dl class="preguntas">${tres.map((r) => `<div><dt>${r.pregunta}</dt><dd class="${r.falta ? 'falta' : r.vacio ? 'suave' : 'sobra'}">${escapar(r.respuesta)}</dd></div>`).join('')}</dl>
    <button type="button" class="claro" data-abrir="${t.clave}" aria-expanded="${abierta}">${abierta ? 'Cerrar' : tres.some((r) => r.falta) ? 'Revisar' : 'Ver los cortes'}</button>${abierta ? panel(t.clave) : ''}</div>`;
}
function cuentaTitular() {
  const c = datos.titular;
  if (!c || (!c.vendido && !c.pagado)) return '';
  return `<p class="suave">Cuenta completa con el titular de la terminal, de todas las tiendas y desde el principio: cobró ${pesos(c.vendido)}, ha pagado ${pesos(c.pagado)} y ${
    c.debe > 0 ? `debe <b>${pesos(c.debe)}</b>` : c.debe < 0 ? `va adelantado <b>${pesos(-c.debe)}</b>` : 'está al corriente'}.${
    c.al_banco ? ` No incluye ${pesos(c.al_banco)} de las cajas que depositan en el banco; en Reportes esa cuenta los sigue sumando.` : ''}</p>`;
}
function historial() {
  if (!datos.revisiones.length) return '';
  return `<details${retirando ? ' open' : ''}><summary>Lo que ya se revisó</summary><div class="tabla"><table><thead><tr><th>Fecha</th><th>Tienda</th><th>Qué</th><th>Esperado</th><th>Recibido</th><th>Diferencia</th><th>Registró</th><th></th></tr></thead><tbody>${
    datos.revisiones.map((r) => `<tr${r.retirada_en ? ' class="retirada"' : ''}><td data-label="Fecha">${diaCorto(r.fecha)}</td><td data-label="Tienda">${escapar(r.tienda_nombre)}</td>
      <td data-label="Qué"><span>${QUE[r.tipo]}${r.partidas.some((p) => p.hasta) ? `: ${escapar(r.partidas.filter((p) => p.hasta).map((p) => `${p.caja} del ${diaCorto(dia(p.hasta))}`).join(', '))}` : ` (${r.partidas.length})`}${
        r.nota ? `<br><span class="suave">${escapar(r.nota)}</span>` : ''}</span></td>
      <td data-label="Esperado">${pesos(r.esperado)}</td><td data-label="Recibido">${pesos(r.recibido)}</td>
      <td data-label="Diferencia">${r.diferencia ? `${signo(r.diferencia)}${ETIQUETA[r.etiqueta] ? `, ${ETIQUETA[r.etiqueta]}` : ''}` : '—'}</td><td data-label="Registró">${escapar(r.creado_por_nombre || r.creado_por)}</td>
      <td>${r.retirada_en ? `<span class="suave">Retirada por ${escapar(r.retirada_por_nombre || r.retirada_por)} el ${escapar(fechaHora(r.retirada_en))}: ${escapar(r.retirada_nota)}</span>`
        : !datos.puede_escribir ? '' : retirando === r.id ? `<form class="campos" data-que="retirar" data-llave="${r.id}">${nota('¿Por qué la retiras? Lo que cubría vuelve a quedar pendiente.', true)}
          <button type="submit">Retirar</button><button type="button" class="claro" data-retirar="">Cancelar</button>${estadoForma}</form>` : `<button type="button" class="claro" data-retirar="${r.id}">Retirar</button>`}</td></tr>`).join('')}</tbody></table></div></details>`;
}
function ajustes() {
  if (!datos.puede_escribir) return '';
  return `<details><summary>Desde cuándo se revisa y a dónde llega la tarjeta</summary>
    <form class="panel" data-que="desde" data-llave=""><p class="suave">Los cortes y transferencias anteriores a esta fecha no se piden aquí.</p>
      <div class="campos"><label>Revisar desde<input name="desde" type="date" value="${dia(datos.desde)}" required></label><button type="submit" style="align-self:end">Guardar fecha</button>${estadoForma}</div></form>
    <form class="panel" data-que="destino" data-llave=""><p class="suave">Lo que cobra la terminal de cada caja llega a:</p>
      <ul>${datos.tiendas.flatMap((t) => t.cajas).map((c) => `<li><b>${escapar(c.caja)}</b>: ${NOMBRE_DESTINO[c.destino]}${c.desde ? `, desde el ${diaCorto(dia(c.desde))}` : ''}${c.sigue ? `. Desde el ${diaCorto(dia(c.sigue.desde))}: ${NOMBRE_DESTINO[c.sigue.destino]}` : ''}</li>`).join('')}</ul>
      <p class="suave">Cámbialo solo si la terminal de esa caja deposita en una cuenta de la tienda. Los cortes anteriores a la fecha no se mueven.</p>
      <div class="campos"><fieldset class="ancho"><legend>Cajas que cambian</legend>${datos.tiendas.flatMap((t) => t.cajas).map((c) => `<label class="caja"><input type="checkbox" name="partida" value="${escapar(c.caja)}">${escapar(c.caja)}</label>`).join('')}</fieldset>
        <label>Ahora el dinero llega a<select name="destino" required><option value="">Elige…</option><option value="banco">El banco</option><option value="titular">El titular de la terminal, en efectivo</option></select></label>
        <label>Desde el corte del día<input name="desde" type="date" value="${hoy()}" required></label><button type="submit">Guardar</button>${estadoForma}</div></form></details>`;
}
function pintar() {
  raiz.innerHTML = datos.tiendas.map(tienda).join('') + cuentaTitular() + historial() + ajustes();
}

const marcadas = (form) => [...form.querySelectorAll('input[name=partida]:checked')];
const centavos = (campo) => campo.value === '' ? null : Math.round(Number(campo.value) * 100);
function recalcular(form) {
  const esperado = suma(marcadas(form).map((c) => Number(c.dataset.monto)));
  form.querySelector('[data-esperado]').textContent = pesos(esperado);
  if (form.dataset.que !== 'deposito') return;
  const recibido = centavos(form.elements.recibido), dif = recibido === null || !marcadas(form).length ? 0 : recibido - esperado;
  const salida = form.querySelector('[data-diferencia]');
  salida.hidden = !dif;
  // El porcentaje es una pista y solo si gerencia ya lo configuró en Reportes: nunca se da por bueno.
  const pista = dif < 0 && esperado > 0 && datos.comision_bp > 0 ? ` Con la comisión configurada en Reportes serían ${pesos(Math.round(esperado * datos.comision_bp / 10_000))}.` : '';
  salida.textContent = dif < 0 ? `Llegaron ${pesos(-dif)} menos de lo marcado.${pista}` : `Llegaron ${pesos(dif)} más de lo marcado: marca el corte que falta o escribe de qué es.`;
  salida.className = `ancho ${dif < 0 ? 'falta' : 'sobra'}`;
  form.querySelector('[data-motivo]').hidden = dif >= 0;
  form.elements.etiqueta.required = dif < 0;
}

/** Lo que manda cada formulario: [ruta, método, cuerpo, aviso al guardar]. */
function peticion(form, boton) {
  const { que, llave } = form.dataset, f = form.elements, partidas = marcadas(form).map((c) => c.value);
  if (que === 'desde') return ['/desde', 'PUT', { desde: f.desde.value }, 'Fecha guardada.'];
  if (que === 'retirar') return [`/${llave}/retirar`, 'POST', { nota: f.nota.value }, 'Retirada: lo que cubría vuelve a estar pendiente.'];
  if (que === 'terminal') return ['', 'POST', { tipo: que, tienda: datos.cortes.find((c) => c.id === llave).tienda, partidas: [llave], nota: f.nota.value }, 'Explicación guardada.'];
  if (!partidas.length) throw new Error(que === 'destino' ? 'Marca al menos una caja.' : que === 'deposito' ? 'Marca de qué cortes es.' : 'Marca al menos una transferencia.');
  if (que === 'destino') return ['/destino', 'POST', { cajas: partidas, destino: f.destino.value, desde: f.desde.value }, 'Guardado.'];
  const comun = { tipo: que, tienda: llave, partidas, fecha: f.fecha.value, nota: f.nota.value };
  if (que === 'deposito') return ['', 'POST', { ...comun, recibido: centavos(f.recibido), etiqueta: f.etiqueta.value }, 'Depósito guardado.'];
  return boton?.value === 'perdido' ? ['', 'POST', { ...comun, recibido: 0, etiqueta: 'perdido' }, 'Guardado: esas transferencias ya no se esperan.']
    : ['', 'POST', { ...comun, recibido: suma(marcadas(form).map((c) => Number(c.dataset.monto))) }, 'Transferencias confirmadas.'];
}

async function cargar() {
  const r = await fetch('/api/dinero/banco', { cache: 'no-store' });
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(cuerpo.error || 'No se pudo cargar lo de tarjeta y transferencias.');
  datos = cuerpo;
  pintar();
}

export function montar(contenedor, avisar) {
  raiz = contenedor;
  raiz.addEventListener('click', (e) => {
    const abrir = e.target.closest('[data-abrir]')?.dataset.abrir, retirar = e.target.closest('[data-retirar]')?.dataset.retirar;
    if (abrir) { abiertas.has(abrir) ? abiertas.delete(abrir) : abiertas.add(abrir); pintar(); }
    if (retirar !== undefined) { retirando = retirar; pintar(); }
  });
  raiz.addEventListener('input', (e) => {
    const form = e.target.closest('form');
    if (!['deposito', 'transferencia'].includes(form?.dataset.que)) return;
    const grupo = e.target.closest('.dia');
    if (grupo) {   // el día marca los suyos y se marca solo cuando están todos
      const suyas = [...grupo.querySelectorAll('input[name=partida]')], todo = grupo.querySelector('[data-dia]');
      if (e.target === todo) suyas.forEach((c) => { c.checked = todo.checked; }); else todo.checked = suyas.every((c) => c.checked);
    }
    recalcular(form);
  });
  raiz.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target, estado = form.querySelector('.estado-forma'), botones = [...form.querySelectorAll('button')];
    const decir = (texto) => { estado.textContent = texto; };
    botones.forEach((b) => { b.disabled = true; }); decir(''); avisar('');
    try {
      const [ruta, method, cuerpo, listo] = peticion(form, e.submitter);
      const llave = `${form.dataset.que}:${form.dataset.llave}`;
      ids[llave] ||= crypto.randomUUID();
      const r = await fetch(`/api/dinero/banco${ruta}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: ids[llave], ...cuerpo }) });
      const respuesta = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(respuesta.error || 'No se pudo guardar.');
      delete ids[llave]; retirando = '';
      await cargar();
      avisar(listo);
    } catch (error) { decir(error.message); botones.forEach((b) => { b.disabled = false; }); }
  });
  return cargar();
}
