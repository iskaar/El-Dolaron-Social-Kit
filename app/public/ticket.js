// Desglose de un ticket ya cobrado (Issue #138), para la ventana de la caja
// (donde se cancelan piezas) y la de reportes (solo consulta). Recibe lo que
// devuelve GET /api/ventas/:id y regresa HTML; los eventos los pone cada pantalla.

// Nombres de piezas, correos y motivos los escriben otras personas: texto, nunca HTML.
export const escapar = (texto) =>
  String(texto ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
// Siempre con centavos (Issue #166): lo que se ve aqui debe coincidir con el ticket impreso y con los reportes.
const dos = (centavos) => (centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pesos = (centavos) => `$${dos(centavos)}`;
const dolares = (centavos) => `${dos(centavos)} D`;
const hora = (iso) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
const fecha = (iso) => new Date(iso).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' });
const FORMAS = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', mixto: 'Mixto' };

/** Un ticket mixto (#956): lo que entró en efectivo y lo que se cobró en la terminal. `cambio` es 0 en un mixto; se resta por si acaso. */
export const partesMixto = (t) => ({
  efectivo: t.efectivo - t.cambio,
  tarjeta: t.total - t.dolarones - (t.anticipo ?? 0) - t.efectivo + t.cambio,
});

/** Lo que el ticket sigue valiendo: total menos lo devuelto por piezas, en dinero y en Dolarones. */
export const vigente = (t) => (t.cancelada ? 0 : t.total - t.devuelto - t.dolarones_devueltos);

/**
 * Un renglon de la lista de tickets. `data-ticket` abre la ventana. Con `completo`
 * (reportes, donde la lista cruza dias y cajas) lleva fecha, caja, socio y Dolarones.
 */
export function renglonTicket(t, { completo = false, fechas = { fecha, hora } } = {}) {
  asegurarEstilos();
  const parcial = !t.cancelada && t.cancelada_cantidad > 0;
  const estado = t.cancelada ? 'cancelado' : parcial ? `${t.cancelada_cantidad} de ${t.cantidad} devueltas` : '';
  return `
    <button type="button" class="ticket-fila ${t.cancelada ? 'cancelada' : ''}" data-ticket="${escapar(t.id)}">
      <span class="ticket-principal">
        <b>${pesos(vigente(t))}</b>${parcial ? ` <s>${pesos(t.total)}</s>` : ''}
        · ${completo ? `${fechas.fecha(t.creado_en)} ` : ''}${fechas.hora(t.creado_en)} · ${FORMAS[t.forma_pago] ?? escapar(t.forma_pago)}
        ${completo ? `· ${escapar(t.caja || 'sin caja')}${t.con_socio ? ' · socio' : ''}${t.dolarones ? ` · ${dolares(t.dolarones)}` : ''}` : ''}
        <span class="piezas">${escapar(t.piezas)}</span>
      </span>
      <span class="ticket-estado">${estado}</span>
    </button>`;
}

/**
 * El contenido de la ventana. Con `editable`, cada pieza que sigue en el
 * ticket lleva «Cancelar» y al final va «Cancelar todo lo que queda». `resaltar`: ids de
 * las lineas que la busqueda de una devolucion encontro (#764).
 */
export function pintarDetalle(t, { editable = false, resaltar = [], fechas = { fecha, hora } } = {}) {
  asegurarEstilos();
  const { fecha, hora } = fechas;   // reportes pasa los formatos compartidos (graficas.js); la caja, los de siempre
  const quedan = t.lineas.reduce((n, l) => n + l.cantidad - l.cancelada_cantidad, 0);
  const pendiente = t.devolucion_pendiente;   // #837: una devolución de dinero espera a gerencia; mientras tanto el ticket no se toca
  const puedeCancelar = editable && !t.cancelada && quedan > 0 && !pendiente;
  // #1134 (regla de Isaac, 20/12/2026): una caja de mayoreo no se devuelve por pieza; solo completa, dentro de 7 días (lo valida el servidor).
  const cajas = t.mayoreo ?? [];
  const socio = t.socio ? ` · Socio #${t.socio.numero} ${escapar(t.socio.nombre)}` : '';

  const renglones = t.lineas.map((l) => {
    const resto = l.cantidad - l.cancelada_cantidad;
    return `
      <tr class="${resto === 0 || t.cancelada ? 'devuelta' : ''}${resaltar.includes(l.id) ? ' buscada' : ''}">
        <td>${escapar(l.nombre)}<div class="codigo">${escapar(l.codigo)}</div>${resaltar.includes(l.id) ? '<div class="menos">Pieza buscada</div>' : ''}</td>
        <td class="num">${resto}${l.cancelada_cantidad ? `<div class="menos">${l.cancelada_cantidad} cancelada${l.cancelada_cantidad > 1 ? 's' : ''}</div>` : ''}</td>
        <td class="num">${pesos(l.precio)}</td>
        <td class="num">${pesos(l.precio * resto)}</td>
        <td>${puedeCancelar && resto > 0 && !cajas.length ? `<button type="button" class="quitar" data-cancelar-linea="${l.id}" data-quedan="${resto}">Cancelar</button>` : ''}</td>
      </tr>
      <tr class="form-linea" id="form-linea-${l.id}" hidden><td colspan="5"></td></tr>`;
  }).join('');

  const enDinero = t.devuelto - (t.devuelto_cupon ?? 0) - (t.devuelto_descontado ?? 0);
  const cifras = [
    t.descuento ? ['Subtotal', pesos(t.total + t.descuento)] : null,
    t.descuento ? ['Descuento', `− ${pesos(t.descuento)}`] : null,
    ['Total cobrado', pesos(t.total)],
    // Con vale impreso y cuenta de socio juntos (#927) se dice cuánto fue de cada uno; con uno solo, el renglón de siempre.
    ...(t.dolarones_papel > 0 && t.dolarones > t.dolarones_papel
      ? [['Pagado con vale impreso', dolares(t.dolarones_papel)], ['Pagado con Dolarones de la cuenta', dolares(t.dolarones - t.dolarones_papel)]]
      : [t.dolarones ? ['Pagado con Dolarones', dolares(t.dolarones)] : null]),
    t.anticipo ? [`Anticipo${t.pedido_folio ? ` P-${t.pedido_folio}` : ' de pedido'}`, `− ${pesos(t.anticipo)}`] : null,
    t.forma_pago === 'mixto' ? ['Pagado en efectivo', pesos(partesMixto(t).efectivo)] : null,
    t.forma_pago === 'mixto' ? ['Pagado con tarjeta', pesos(partesMixto(t).tarjeta)] : null,
    t.efectivo && t.forma_pago !== 'mixto' ? ['Efectivo recibido / cambio', `${pesos(t.efectivo)} / ${pesos(t.cambio)}`] : null,
    enDinero ? ['Devuelto en dinero', `− ${pesos(enDinero)}`] : null,
    t.devuelto_cupon ? [t.devoluciones.some((d) => d.lote_id) ? 'Cambiado por cupón o abono' : 'Cambiado por cupón', `− ${pesos(t.devuelto_cupon)}`] : null,
    t.devuelto_descontado ? ['Descontado: Dolarones ya gastados', `− ${pesos(t.devuelto_descontado)}`] : null,
    t.dolarones_devueltos ? ['Regresado al saldo', `− ${dolares(t.dolarones_devueltos)}`] : null,
    t.devuelto || t.dolarones_devueltos || t.cancelada ? ['Queda vendido', pesos(vigente(t)), 'fuerte'] : null,
  ].filter(Boolean);

  const historial = t.devoluciones.length === 0 ? '' : `
    <h3>Piezas canceladas</h3>
    <ul class="historial">${t.devoluciones.map((d, i) => `
      <li><b>${d.cantidad} × ${escapar(d.nombre)}</b> — ${d.lote_id ? `${dolares(d.abono ?? d.cupon)} a la cuenta del socio` : d.cupon ? `cupón por ${pesos(d.cupon)}` : pesos(d.importe)}${d.dolarones ? ` + ${dolares(d.dolarones)}` : ''}${d.descontado ? ` (menos ${pesos(d.descontado)} de Dolarones ya gastados)` : ''}${d.defectuosa ? ' · <b>defectuosa</b>: no regresó a la venta' : ''}
        ${editable ? `<button type="button" class="secundario" data-imprimir-devolucion="${i}">Imprimir comprobante</button>` : ''}
        ${editable && d.vale_id && t.devoluciones.findIndex((x) => x.vale_id === d.vale_id) === i
          ? `<button type="button" class="secundario" data-reimprimir-cupon="${escapar(d.vale_id)}">Reimprimir cupón</button>` : ''}
        <div>${fecha(d.creado_en)} ${hora(d.creado_en)} · ${escapar(d.caja || 'sin caja')} · ${escapar(d.autor)} · «${escapar(d.motivo)}»</div></li>`).join('')}
    </ul>`;

  // Corregir la forma de pago (#831): `corregible` (el servidor) trae a cuales formas se puede cambiar; vacio o ausente: ningun boton.
  const corregida = (t.correcciones ?? []).length === 0 ? '' : `
    <ul class="historial">${t.correcciones.map((c) => `
      <li><b>Forma de pago corregida: antes ${FORMAS[c.forma_anterior] ?? escapar(c.forma_anterior)}</b>
        <div>${fecha(c.creado_en)} ${hora(c.creado_en)} · ${escapar(c.caja || 'sin caja')} · ${escapar(c.autor)} · «${escapar(c.motivo)}»</div></li>`).join('')}
    </ul>`;
  const puedeCorregir = editable && !t.cancelada && (t.corregible ?? []).length > 0;
  // #956: un mixto no se corrige (el servidor tampoco lo permite); sin esta nota no habría ningún botón ni razón.
  const sinCorregir = editable && !t.cancelada && t.forma_pago === 'mixto'
    ? '<p class="nota">Un ticket mixto no se corrige: cancélalo y vuelve a cobrar.</p>' : '';

  const esperando = !pendiente ? '' : `<p class="ticket-cancelado" role="status">Hay una devolución esperando a gerencia en este ticket${pendiente.resumen ? `: ${escapar(pendiente.resumen)}` : ''}.
      ${editable ? `<button type="button" class="secundario" data-retirar-solicitud="${escapar(pendiente.id)}">Retirar la solicitud</button>` : ''}</p>`;
  // #1161: la cancelación completa pedida a gerencia también se ve y se retira (el cliente ya se fue o cambió de idea).
  const cancelacion = t.cancelada || !t.cancelacion_pendiente ? '' : `<p class="ticket-cancelado" role="status">Hay una cancelación del ticket esperando a gerencia.
      ${editable ? `<button type="button" class="secundario" data-retirar-solicitud="${escapar(t.cancelacion_pendiente.id)}">Retirar la solicitud</button>` : ''}</p>`;

  return `
    <h2>Ticket de las ${hora(t.creado_en)}</h2>
    ${esperando}
    ${cancelacion}
    <p class="nota">${fecha(t.creado_en)} · ${FORMAS[t.forma_pago] ?? escapar(t.forma_pago)} · ${escapar(t.caja || 'sin caja')}
      · cobró ${escapar(t.cajero || '—')}${socio}</p>
    ${t.cancelada ? `<p class="ticket-cancelado">Ticket cancelado completo ${fecha(t.cancelada_en)} ${hora(t.cancelada_en)}
      por ${escapar(t.cancelada_por)}: «${escapar(t.motivo_cancelacion)}»${t.cancelada_descontado ? `. Se descontaron ${pesos(t.cancelada_descontado)} de Dolarones ya gastados.` : ''}
      ${editable ? '<button type="button" class="secundario" data-imprimir-cancelacion>Imprimir comprobante</button>' : ''}
      ${editable && t.cupon_cancelacion ? `<button type="button" class="secundario" data-reimprimir-cupon="${escapar(t.cupon_cancelacion.id)}">Reimprimir cupón</button>` : ''}</p>` : ''}
    <table class="desglose">
      <thead><tr><th>Pieza</th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Importe</th><th></th></tr></thead>
      <tbody>${renglones}</tbody>
    </table>
    <table class="cifras">${cifras.map(([a, b, clase = '']) => `<tr class="${clase}"><td>${a}</td><td class="num">${b}</td></tr>`).join('')}</table>
    ${historial}
    ${corregida}
    ${sinCorregir}
    ${puedeCorregir ? `<div class="corregir-pago"><button type="button" class="secundario" data-corregir-pago>Corregir forma de pago</button><div id="form-pago" hidden></div></div>` : ''}
    ${cajas.length ? `<p class="nota">${cajas.map((c) => `${escapar(c.nombre)} de mayoreo ${escapar(c.folio)}`).join(' · ')}: ${CAJA_COMPLETA}</p>` : ''}
    ${editable && !t.cancelada && !t.socio && !cajas.length ? '<button type="button" class="secundario" data-imprimir-vale>Imprimir vale</button>' : ''}
    ${puedeCancelar ? `
      <div class="cancelar-todo">
        <button type="button" class="quitar" data-cancelar-todo>${cajas.length ? 'Devolver la caja completa' : `Cancelar todo lo que queda (${quedan} pieza${quedan > 1 ? 's' : ''})`}</button>
        <div id="form-todo" hidden></div>
      </div>` : ''}`;
}

/** #1134: lo que la ventana del ticket dice de una caja de mayoreo vendida. */
export const CAJA_COMPLETA = 'no se devuelven piezas sueltas. Si no coincide con su lista, se cambia o se reembolsa la caja completa dentro de 7 días, en Soledad.';

/** Lo que imprime imprimirDevolucion para la devolucion `i` del ticket (piezas sueltas). Un abono a la cuenta (#1214) lleva todas sus piezas: es uno solo. */
export function comprobanteDevolucion(t, i) {
  const d = t.devoluciones[i];
  const filas = d.lote_id ? t.devoluciones.filter((x) => x.lote_id === d.lote_id) : [d];
  const suma = (campo) => filas.reduce((n, x) => n + (x[campo] ?? 0), 0);
  return {
    titulo: 'DEVOLUCION DE PIEZAS', caja: d.caja, cajero: d.autor, creado_en: d.creado_en,
    ticket_creado_en: t.creado_en, forma_pago: d.forma_pago ?? (t.forma_pago === 'mixto' ? 'efectivo' : t.forma_pago),   // un mixto devuelve piezas siempre en efectivo (#956)
    piezas: filas.map((x) => ({ nombre: x.nombre, cantidad: x.cantidad, importe: x.importe + (x.cupon ?? 0) + (x.descontado ?? 0) + x.dolarones })),
    dinero: suma('importe'), dolarones: suma('dolarones'), cupon: d.lote_id ? 0 : suma('cupon'), motivo: d.motivo,
    ...(suma('descontado') ? { descontado: suma('descontado') } : {}),
    ...(d.lote_id ? { abono: d.abono ?? suma('cupon') } : {}),
    ...(d.defectuosa ? { defectuosa: true } : {}),
  };
}

/** Lo que imprime imprimirDevolucion al cancelar el ticket completo: solo lo que quedaba. */
export function comprobanteCancelacion(t) {
  // #1252: el anticipo va en cupón, no en dinero. #1214: lo gastado baja primero el dinero (en un mixto, su efectivo) y luego ese cupón, igual que cancelarCore.
  const dia = t.total - t.dolarones - t.devuelto - (t.anticipo ?? 0) + (t.anticipo_devuelto ?? 0);
  const descontado = t.cancelada_descontado ?? 0;
  const delDinero = Math.min(descontado, dia);
  const anticipo = (t.anticipo ?? 0) - (t.anticipo_devuelto ?? 0) - (descontado - delDinero);
  const efectivo = Math.max(0, partesMixto(t).efectivo - delDinero);
  return {
    titulo: 'CANCELACION DE TICKET', caja: t.cancelada_caja, cajero: t.cancelada_por, creado_en: t.cancelada_en,
    ticket_creado_en: t.creado_en, forma_pago: t.forma_pago,
    piezas: t.lineas.filter((l) => l.cantidad > l.cancelada_cantidad).map((l) => ({
      nombre: l.nombre, cantidad: l.cantidad - l.cancelada_cantidad, importe: l.precio * (l.cantidad - l.cancelada_cantidad),
    })),
    dinero: dia - delDinero, dolarones: t.dolarones - t.dolarones_devueltos, motivo: t.motivo_cancelacion,
    ...(descontado ? { descontado } : {}),
    ...(anticipo > 0 ? { cupon: anticipo } : {}),
    // Un mixto (#956): la parte en efectivo sale del cajón y la de tarjeta se cancela en la terminal; el comprobante lleva las dos.
    ...(t.forma_pago === 'mixto' ? { en_efectivo: efectivo, en_tarjeta: dia - delDinero - efectivo } : {}),
  };
}

// Con `cupon` (el % que el dueño regresa en cupón, Issue #330) va el boton para devolver en cupón: es lo primero que se ofrece (#837).
// El cupón es opcional para el cliente (bases v5, punto 6 quater): el cajero le dice el importe y que puede pedir su dinero.
// Devolver dinero (efectivo, tarjeta o transferencia) lo aprueba el dueño: el servidor lo exige, aquí solo se muestra el camino.
// Con `conSocio` (#1214) lo mismo del cupón se puede abonar a la cuenta del socio del ticket, sin papel.
const botonCupon = (cupon, dato, conAnticipo = false, conSocio = false) => cupon
  ? `<button type="button" class="cupon" ${dato}>Devolver en cupón${conAnticipo ? '' : ` (${cupon}% en Dolarones)`}</button>
     ${conSocio ? `<button type="button" class="cupon" ${dato} data-a-cuenta>Abonar a la cuenta del socio${conAnticipo ? '' : ` (${cupon}% en Dolarones)`}</button>` : ''}
     <small>Solo si el cliente lo acepta: dile el importe y que puede pedir su dinero.</small>` : '';

// #1214 (Isaac, 23/12/2026): la pieza que falló se devuelve completa y no vuelve a la venta. El servidor exige a gerencia.
const casillaDefectuosa = `<label class="casilla"><input type="checkbox" class="defectuosa"> Pieza defectuosa: se devuelve completa y no regresa al anaquel (la aprueba gerencia)</label>`;

/**
 * Lo que se devuelve cuando la compra ganó Dolarones que ya se gastaron, o la pieza es defectuosa (#1214): valor, lo gastado y lo que sale, tal como lo
 * calculó el servidor (centavos). `data-gastados` es lo que la caja manda después como `descuento`: se confirma lo que se ve. Sin nada que explicar, ''.
 * `en`: '' (dinero), 'cupon' o 'cuenta'. `nota`: qué hacer ahora, junto a las cifras.
 */
export function pintarDesglose(d, en = '', nota = '') {
  if (!d || (!d.gastados && d.perdonados === undefined)) return '';
  const filas = [
    ['Valor de lo que se devuelve', pesos(d.valor)],
    d.gastados ? ['Dolarones de esta compra ya gastados', `− ${pesos(d.gastados)}`] : null,
    d.perdonados ? ['Dolarones ya gastados: no se descuentan', dolares(d.perdonados)] : null,
    en && d.cupon !== d.devuelve ? ['Queda', pesos(d.devuelve)] : null,
    en ? [en === 'cuenta' ? 'Se devuelve a la cuenta del socio' : 'Se devuelve en cupón', dolares(d.cupon ?? 0), 'fuerte'] : ['Se devuelve', pesos(d.devuelve), 'fuerte'],
    !en && d.cupon ? ['De eso, en cupón (anticipo)', dolares(d.cupon)] : null,
    d.dolarones ? ['Regresa al saldo del socio', dolares(d.dolarones)] : null,
  ].filter(Boolean);
  return `<table class="cifras desglose-dolarones" data-gastados="${d.gastados}">${nota ? `<caption>${nota}</caption>` : ''}${filas.map(([a, b, clase = '']) => `<tr class="${clase}"><td>${a}</td><td class="num">${b}</td></tr>`).join('')}</table>`;
}

/**
 * El formulario de una pieza: cuantas (si hay mas de una) y el motivo. Con `soloCupon` (#927: socio que pagó con cupón) solo se ofrece
 * el cupón: el dinero de una pieza no se reparte entre cupón y cuenta, y devolver dinero es cancelar el ticket completo.
 */
export function formularioPieza(lineaId, quedan, cupon = null, forma = 'efectivo', soloCupon = false, conAnticipo = false, conSocio = false) {
  // #1252: mientras quede anticipo en el ticket la pieza solo se devuelve en cupón (el servidor lo exige).
  if (conAnticipo) return `
    <div class="form-cancelar">
      ${quedan > 1 ? `<label>Cuántas <input type="number" class="cantidad-cancelar" min="1" max="${quedan}" value="1" inputmode="numeric"></label>` : ''}
      <input type="text" class="motivo-cancelar" maxlength="200" placeholder="Motivo de la cancelación">
      ${casillaDefectuosa}
      ${botonCupon(cupon, `data-cupon-linea="${lineaId}"`, true, conSocio)}
      <small>Esta venta usó anticipo: la pieza se devuelve en cupón, no sale dinero del cajón. Lo aprueba tu supervisor o gerencia.</small>
      <div class="botones"><button type="button" class="secundario" data-volver>Volver</button></div>
    </div>`;
  if (soloCupon) return `
    <div class="form-cancelar">
      ${quedan > 1 ? `<label>Cuántas <input type="number" class="cantidad-cancelar" min="1" max="${quedan}" value="1" inputmode="numeric"></label>` : ''}
      <input type="text" class="motivo-cancelar" maxlength="200" placeholder="Motivo de la cancelación">
      ${casillaDefectuosa}
      ${botonCupon(cupon, `data-cupon-linea="${lineaId}"`)}
      <small>Este ticket se pagó con vale o cupón: la pieza solo se devuelve en cupón (lo que pagó la cuenta regresa a su saldo). Para devolver dinero hay que cancelar el ticket completo.</small>
      <div class="cancelar-normal" hidden>
        <small>Esta pieza se pagó con Dolarones de la cuenta: no hay dinero ni cupón que dar. Se cancela normal y los Dolarones regresan a su saldo.</small>
        <button type="button" class="secundario" data-confirmar-linea="${lineaId}">Cancelar la pieza</button>
      </div>
      <div class="botones"><button type="button" class="secundario" data-volver>Volver</button></div>
    </div>`;
  // Con tarjeta o transferencia, el cajero dice por donde regresa el dinero: el corte lo cuenta asi. Un mixto (#956) siempre regresa en efectivo: no hay que elegir.
  return `
    <div class="form-cancelar">
      ${quedan > 1 ? `<label>Cuántas <input type="number" class="cantidad-cancelar" min="1" max="${quedan}" value="1" inputmode="numeric"></label>` : ''}
      <input type="text" class="motivo-cancelar" maxlength="200" placeholder="Motivo de la cancelación">
      ${casillaDefectuosa}
      ${botonCupon(cupon, `data-cupon-linea="${lineaId}"`, false, conSocio)}
      <div class="dinero">
        <small>${cupon ? 'Si el cliente prefiere su dinero' : 'Para devolver dinero'}: lo aprueba tu supervisor o gerencia (con su PIN aquí, o enviando la solicitud a gerencia).</small>
        ${forma === 'mixto' ? '<small>El dinero se devuelve en efectivo, del cajón; la parte pagada con tarjeta no se mueve.</small>' : ''}
        ${forma !== 'efectivo' && forma !== 'mixto' ? `<select class="devolver-en" aria-label="Cómo se devuelve el dinero">
          <option value="">¿Cómo se devuelve el dinero?</option>
          <option value="${forma}">${forma === 'tarjeta' ? 'A la tarjeta, en la terminal' : 'Por transferencia'}</option>
          <option value="efectivo">En efectivo, del cajón</option>
        </select>` : ''}
        <div class="botones">
          <button type="button" class="secundario" data-volver>Volver</button>
          <button type="button" class="secundario" data-confirmar-linea="${lineaId}">Devolver dinero</button>
        </div>
      </div>
    </div>`;
}

/** Por dónde regresa el dinero de una cancelación completa (#1161): el corte la resta de la forma en que se cobró. */
export function comoRegresa(forma) {
  if (forma === 'tarjeta') return 'Se cobró con tarjeta: el dinero se cancela en la terminal, no sale del cajón.';
  if (forma === 'transferencia') return 'Se cobró por transferencia: gerencia lo regresa por transferencia, no sale del cajón.';
  if (forma === 'mixto') return 'La parte en efectivo sale del cajón y la de tarjeta se cancela en la terminal.';
  return 'El dinero sale del cajón, en efectivo.';
}

/** `anticipo`: lo que queda de él en el ticket; `pagado`: lo cobrado en dinero ese día (#1252). */
export function formularioTodo(cupon = null, forma = 'efectivo', anticipo = 0, pagado = 0, conSocio = false) {
  const regresa = anticipo > 0
    ? `El anticipo (${pesos(anticipo)}) regresa como cupón de tienda. ${pagado > 0 ? `Lo pagado ese día: ${comoRegresa(forma)}` : 'No sale dinero del cajón.'}`
    : comoRegresa(forma);
  return `
    <div class="form-cancelar">
      <p class="nota">${regresa}</p>
      <input type="text" class="motivo-cancelar" maxlength="200" placeholder="Motivo de la cancelación">
      ${botonCupon(cupon, 'data-cupon-todo', anticipo > 0, conSocio)}
      <div class="botones">
        <button type="button" class="secundario" data-volver>Volver</button>
        <button type="button" class="quitar" data-confirmar-todo>Confirmar cancelación</button>
      </div>
    </div>`;
}

/** El formulario de corregir la forma de pago (#831): a cual cambia y por que. `formas` son las que el servidor permite. */
export function formularioCorreccion(formas) {
  return `
    <div class="form-cancelar">
      <select class="forma-nueva" aria-label="Forma de pago correcta">
        <option value="">¿Con qué se pagó en realidad?</option>
        ${formas.map((f) => `<option value="${escapar(f)}">${FORMAS[f] ?? escapar(f)}</option>`).join('')}
      </select>
      <input type="text" class="motivo-pago" maxlength="200" placeholder="Motivo de la corrección">
      <div class="botones">
        <button type="button" class="secundario" data-volver>Volver</button>
        <button type="button" class="quitar" data-confirmar-pago>Confirmar corrección</button>
      </div>
    </div>`;
}

let estilos = false;
function asegurarEstilos() {
  if (estilos) return;
  estilos = true;
  const css = document.createElement('style');
  css.textContent = `
    .ventana-ticket h3 { font-size: 14px; color: #16366B; margin: 14px 0 6px; }
    .ventana-ticket .desglose, .ventana-ticket .cifras { width: 100%; border-collapse: collapse; font-size: 14px;
      font-variant-numeric: tabular-nums; }
    .ventana-ticket .desglose th { font-size: 12px; color: #5b6478; font-weight: 600; text-align: left; padding: 4px; }
    .ventana-ticket .desglose td { padding: 7px 4px; border-bottom: 1px solid #dfe3ea; vertical-align: top; }
    .ventana-ticket .num { text-align: right; white-space: nowrap; }
    .ventana-ticket .codigo { font-size: 11px; color: #78839a; font-family: ui-monospace, monospace; }
    .ventana-ticket .menos { font-size: 11px; color: #D72B32; }
    .ventana-ticket tr.buscada td { background: #fff4c2; }
    .ventana-ticket tr.buscada td:first-child { box-shadow: inset 4px 0 #D72B32; }
    .ventana-ticket tr.devuelta td:not(:last-child) { color: #9aa2b1; text-decoration: line-through; }
    .ventana-ticket .cifras { margin-top: 10px; }
    .ventana-ticket .cifras td { padding: 3px 4px; }
    .ventana-ticket .cifras tr.fuerte td { font-weight: 800; }
    .ventana-ticket button.quitar { border: 1px solid #D72B32; background: #fff; color: #D72B32; border-radius: 8px;
      padding: 6px 10px; font-size: 13px; cursor: pointer; white-space: nowrap; }
    .ventana-ticket button.quitar:disabled { opacity: .5; cursor: not-allowed; }
    .ventana-ticket button.cupon { border: 1px solid #1f7a4d; background: #1f7a4d; color: #fff; border-radius: 8px;
      padding: 6px 10px; font-size: 13px; cursor: pointer; white-space: nowrap; }
    .ventana-ticket button.cupon:disabled { opacity: .5; cursor: not-allowed; }
    .ventana-ticket .form-cancelar button.cupon { width: 100%; padding: 12px; font-size: 15px; font-weight: 700; white-space: normal; }
    .ventana-ticket .form-cancelar .dinero { display: grid; gap: 6px; margin-top: 4px; padding-top: 8px; border-top: 1px dashed #dfe3ea; }
    .ventana-ticket .form-cancelar small { color: #5b6478; font-size: 12px; }
    .ventana-ticket button.secundario { border: 1px solid #dfe3ea; background: #fff; color: #5b6478; border-radius: 8px;
      padding: 6px 10px; font-size: 13px; cursor: pointer; }
    .ventana-ticket .form-cancelar { display: grid; gap: 6px; padding: 6px 0; }
    .ventana-ticket .form-cancelar input { width: 100%; padding: 8px; font-size: 15px; border: 1px solid #dfe3ea;
      border-radius: 8px; }
    .ventana-ticket .form-cancelar label { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #5b6478; margin: 0; }
    .ventana-ticket .form-cancelar label input { width: 90px; }
    .ventana-ticket .form-cancelar .casilla { min-height: 40px; color: #16366B; cursor: pointer; }
    .ventana-ticket .form-cancelar .casilla input { width: 20px; height: 20px; flex: none; }
    .ventana-ticket .desglose-dolarones { background: #fff4c2; border-radius: 8px; margin: 0; font-size: 14px; }
    .ventana-ticket .desglose-dolarones td { padding: 5px 8px; }
    .ventana-ticket .desglose-dolarones caption { text-align: left; padding-bottom: 6px; font-size: 14px; font-weight: 600; color: #D72B32; }
    /* #1214: en el celular la tabla de piezas es más ancha que la ventana: el formulario se queda en lo visible, para que no se corten los importes. */
    .ventana-ticket .desglose .form-cancelar { max-width: calc(90vw - 50px); }
    .ventana-ticket .botones { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
    .ventana-ticket .cancelar-todo, .ventana-ticket .corregir-pago { margin-top: 14px; }
    .ventana-ticket .historial { margin: 0; padding-left: 18px; font-size: 13px; }
    .ventana-ticket .historial div { color: #5b6478; font-size: 12px; }
    .ventana-ticket .historial li { margin-bottom: 6px; }
    .ventana-ticket .historial button, .ventana-ticket .ticket-cancelado button { margin-left: 6px; padding: 3px 8px; font-size: 12px; }
    .ventana-ticket .ticket-cancelado { background: #fdecec; color: #D72B32; border-radius: 8px; padding: 8px 10px; font-size: 13px; }
    .ticket-fila { display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%;
      padding: 8px 4px; border: 0; border-bottom: 1px solid #dfe3ea; background: none; font: inherit; font-size: 13px;
      text-align: left; cursor: pointer; color: inherit; }
    .ticket-fila:hover { background: #f4f6f9; }
    .ticket-fila .ticket-principal { min-width: 0; }
    .ticket-fila .piezas { display: block; color: #78839a; font-size: 11px; overflow: hidden; text-overflow: ellipsis;
      white-space: nowrap; max-width: 260px; }
    .ticket-fila s { color: #9aa2b1; font-size: 12px; }
    .ticket-fila.cancelada .ticket-principal { opacity: .5; text-decoration: line-through; }
    .ticket-fila .ticket-estado { font-size: 11px; color: #D72B32; white-space: nowrap; }`;
  document.head.append(css);
}
