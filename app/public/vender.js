/** Compartir desde caja (#431). Los precios siempre llegan en centavos enteros. */
export const pesos = (centavos) => `$${(centavos / 100).toLocaleString('es-MX', {
  minimumFractionDigits: centavos % 100 ? 2 : 0, maximumFractionDigits: 2,
})}`;

/** Vacío es opcional; null es inválido. Acepta formato mexicano con +52. */
export function telefonoInteresado(valor) {
  if (typeof valor !== 'string' || valor.length > 24 || !/^[\d\s()+.\-]*$/.test(valor)) return null;
  let digitos = valor.replace(/\D/g, '');
  if (!valor.trim()) return '';
  if (digitos.length === 12 && digitos.startsWith('52')) digitos = digitos.slice(2);
  return /^\d{10}$/.test(digitos) ? digitos : null;
}

/** Permite pegar «quiero la ED-000123» o leer los números de la etiqueta. */
export function codigoDeRespuesta(texto) {
  // Los clientes escriben «ED-2335» sin ceros; la etiqueta dice ED-002335 (mismo relleno que caja y pedidos).
  const digitos = /\bED-(\d{1,10})\b/i.exec(texto)?.[1] ?? /^\s*(\d{1,10})\s*$/.exec(texto)?.[1];
  return digitos ? `ED-${digitos.padStart(6, '0')}` : null;
}

/**
 * #882: lo que dice el título sobre las tarjetas (solo personal). `tienda` y `categoria` son nombres; vacío = todas.
 * #924: «Llamativos» y `compartida` (solo lo que también hay en otra tienda) al final.
 * Ejemplos: «Lo nuevo en Avenida Salk», «Recomendados para Avenida Salk», «Llamativos en Soledad · también en otra tienda».
 */
export function tituloLista({ orden = 'nuevo', tienda = '', categoria = '', q = '', hoy = false, compartida = false } = {}) {
  const donde = tienda || 'todas las tiendas';
  const resto = (categoria && (orden !== 'nuevo' || q || hoy) ? ` · ${categoria}` : '') + (compartida ? ' · también en otra tienda' : '');
  if (orden === 'llamativo') return `Llamativos en ${donde}${resto}`;
  if (orden === 'recomendado') return `Recomendados para ${donde}${resto}`;
  if (q) return `Resultados de «${q}» en ${donde}${resto}`;
  if (hoy) return `Ingresadas hoy en ${donde}${resto}`;
  return `${categoria || 'Lo nuevo'} en ${donde}${resto}`;
}

const NL = '\n';
const unaLinea = (texto) => String(texto ?? '').replace(/\s+/g, ' ').trim();

const REMATES = ['🤩🤩🤩', '😍😍😍', '🔥🔥🔥', '✨✨✨'];
// Rota por pieza: dígitos del código módulo 4 (sin dígitos, el primero). Así un grupo no ve siempre el mismo y es comprobable.
const remate = (codigo) => REMATES[Number(/\d+/.exec(String(codigo))?.[0] ?? 0) % REMATES.length];

/**
 * #985: el texto que acompaña a la foto. Una pieza: frase de venta (#987; el nombre si no la tiene) con un remate de emojis, talla (si existe), precio y código;
 * quien vende lo usa para contestar por las características. Varias (1 a 10): un renglón por pieza, sin cierre.
 */
export function textoWhatsApp(piezas) {
  if (!piezas.length || piezas.length > 10) throw new Error('Selecciona de 1 a 10 piezas.');
  const frase = (p) => unaLinea(p.descripcion_venta) || unaLinea(p.nombre);   // #987: la frase de venta, o el nombre si aún no la tiene
  const talla = (p) => unaLinea(p.talla) && `Talla ${unaLinea(p.talla)}`;   // la marca no va: Isaac, 2/12
  if (piezas.length > 1) return piezas.map((p) => [p.codigo, frase(p), talla(p), pesos(p.precio)].filter(Boolean).join(' · ')).join(NL);
  const p = piezas[0];
  return [`${frase(p)} ${remate(p.codigo)}`, talla(p),
    `${pesos(p.precio)}${p.precio_lista > p.precio ? ` (antes ${pesos(p.precio_lista)})` : ''}`, p.codigo].filter(Boolean).join(NL);
}

export const enlaceApartar = (i) => '/pedidos?' + new URLSearchParams({
  codigo: i.codigo, cliente: i.cliente, telefono: i.telefono,
});

/** No promete disponibilidad si la pieza ya quedó apartada o vendida. */
export const textoSeguimiento = (i, revendedora = false) => `Hola ${i.cliente}, la ${i.nombre} ${i.codigo} `
  + (i.disponibilidad === 'Disponible' ? `sigue disponible. ${revendedora ? 'Dime y te la aparto, o' : 'Apártala con $100 por 7 días o'} te la enviamos el viernes.`
    : i.disponibilidad === 'Apartada' ? 'está apartada. Te avisamos si vuelve a estar disponible.' : 'ya se vendió. Podemos ayudarte a buscar otra pieza.');

/* ---------- Revendedoras (#579): textos y estados que no dependen del DOM ---------- */

const ZONA = 'America/Mexico_City';
const partes = (valor, opciones) => Object.fromEntries(new Intl.DateTimeFormat('es-MX', { timeZone: ZONA, hourCycle: 'h23', ...opciones })
  .formatToParts(new Date(valor)).map((p) => [p.type, p.value]));

/** «2:35 p. m.» en la hora de la tienda; a mano porque cada motor escribe distinto «p.m.». */
export function horaLegible(valor) {
  const { hour, minute } = partes(valor, { hour: 'numeric', minute: '2-digit' });
  const h = Number(hour) % 24;
  return `${h % 12 || 12}:${minute} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

/** «jueves 30 oct»; con `ahoraMs`, el año solo si no es el de hoy («jueves 30 oct 2025»). Acepta un instante o un día de la tienda 'AAAA-MM-DD'. */
export function diaLegible(valor, ahoraMs = null) {
  const cuando = /^\d{4}-\d{2}-\d{2}$/.test(valor) ? `${valor}T12:00:00-06:00` : valor;
  const { weekday, day, month, year } = partes(cuando, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
  const otroAnio = ahoraMs !== null && year !== partes(ahoraMs, { year: 'numeric' }).year;
  return `${weekday} ${day} ${month.replace('.', '')}${otroAnio ? ` ${year}` : ''}`;
}

/** «jueves 30 oct, 2:00 p. m.»; con `ahoraMs`, el año solo si no es el de hoy. */
export const fechaLegible = (valor, ahoraMs = null) => `${diaLegible(valor, ahoraMs)}, ${horaLegible(valor)}`;

/** «30 nov al 6 dic» (o «7 al 13 dic» si no cambia el mes), de dos días de la tienda 'AAAA-MM-DD'. */
export function semanaLegible(desde, hasta) {
  const de = (dia) => partes(`${dia}T12:00:00-06:00`, { day: 'numeric', month: 'short' });
  const a = de(desde), b = de(hasta), corto = (p) => p.month.replace('.', '');
  return `${a.day}${a.month === b.month ? '' : ` ${corto(a)}`} al ${b.day} ${corto(b)}`;
}

/** «diciembre 2026» a partir de 'AAAA-MM'. */
export function nombreMes(mes) {
  const { month, year } = Object.fromEntries(new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', month: 'long', year: 'numeric' })
    .formatToParts(new Date(`${mes}-15T12:00:00Z`)).map((p) => [p.type, p.value]));
  return `${month} ${year}`;
}

export const enlaceCliente = (telefono, texto) => `https://wa.me/52${telefono}?text=${encodeURIComponent(texto)}`;

/**
 * Mensaje prellenado para el cliente al que se le apartó una pieza. `pieza`: { nombre, codigo, precio, talla? } en centavos.
 * #1161 (VEN-02): con `entrega: 'envio'` dice el costo del envío y el total (`envio` en centavos, como lo calculó el servidor);
 * al recoger, en qué tienda (`recogeEn`, nombre). Sin esos datos (una venta anterior), el mismo texto de siempre.
 * #1261: con `folio` y `datosPago` (los del portal, texto libre del servidor) dice dónde transferir y con qué concepto.
 */
export const textoAvisoCliente = (pieza, cliente, venceEn, { entrega = '', envio = 0, recogeEn = '', folio = 0, datosPago = '' } = {}) => `Hola ${unaLinea(cliente)}, ya te aparté ${unaLinea(pieza.nombre)}`
  + `${pieza.talla ? ` talla ${unaLinea(pieza.talla)}` : ''} (${pieza.codigo}) por ${pesos(pieza.precio)}`
  + (entrega === 'envio' ? (envio > 0 ? ` + envío ${pesos(envio)} = ${pesos(pieza.precio + envio)}` : ', con envío gratis')
    : unaLinea(recogeEn) ? `. La recoges en ${unaLinea(recogeEn)}` : '') + '. '
  + `La tengo apartada hasta el ${fechaLegible(venceEn)} `
  + (folio && datosPago?.trim() ? `Para pagar, transfiere con el concepto P-${folio} a:\n${datosPago.trim()}\nCuando pagues, mándame tu comprobante.`
    : 'Para pagar, escríbeme y te paso los datos de la tienda.');

/**
 * #1161 (VEN-01): la tienda donde se recoge por omisión, para no mandar por traspaso una pieza que ya está donde el cliente la puede recoger.
 * `tiendasDePiezas`: por pieza, los nombres de las tiendas donde está (`p.tiendas` de /api/vender y /api/catalogo); `tiendas`: [{ clave, nombre }]
 * (el orden de TIENDAS, Soledad primero); `propia`: la clave preferida (la tienda de la cuenta o la última elegida).
 * Si hay tiendas donde están todas las piezas: la propia si es una de ellas, si no la primera. Si no: la propia, o la primera de la lista.
 * Una pieza sin `tiendas` (respuesta anterior) no decide nada.
 */
export function tiendaSugerida(tiendasDePiezas, tiendas, propia = '') {
  const valida = tiendas.some((t) => t.clave === propia) ? propia : '';
  const conDato = tiendasDePiezas.filter((l) => Array.isArray(l) && l.length);
  const todas = conDato.length ? tiendas.filter((t) => conDato.every((l) => l.includes(t.nombre))).map((t) => t.clave) : [];
  if (todas.length) return todas.includes(valida) ? valida : todas[0];
  return valida || (tiendas[0]?.clave ?? '');
}

/** #1161 (VEN-01): la nota bajo «¿En qué tienda la recoge?»: si ya está ahí o de dónde la mandan. Solo nombres de tienda. '' sin datos. */
export function notaRecoge(tiendasDePiezas, recogeEn, varias = false) {
  const conDato = tiendasDePiezas.filter((l) => Array.isArray(l) && l.length);
  if (!recogeEn || !conDato.length) return '';
  if (conDato.every((l) => l.includes(recogeEn))) return `${varias ? 'Las piezas ya están' : 'La pieza ya está'} en ${recogeEn}.`;
  const fuera = [...new Set(conDato.filter((l) => !l.includes(recogeEn)).flat())].join(' y ');
  return `${varias ? 'Hay piezas' : 'La pieza está'} en ${fuera}: llega${varias ? 'n' : ''} a ${recogeEn} en 24 horas desde la compra y se avisa.`;
}

/** #1161 (VEN-03): ¿alguien más anotó a un cliente en la pieza? Las anotaciones ajenas llegan a la revendedora con `vendedora: ''`. */
export const otraLaQuiere = (cola, correo) => (cola ?? []).some((i) => i.vendedora !== correo);

/**
 * Bienvenida al socio recién dado de alta (#739). El mínimo de $1,000 solo se menciona si el alta trae regalo de apertura (regalo > 0 centavos).
 * #1265: si trae `invitacion`, dice su código para invitar.
 * #1147: si el alta trae `grupo` (la tienda de la cuenta que registró, decidida en el servidor), cierra con el enlace al grupo de esa sucursal.
 */
export const textoBienvenidaSocio = (socio) => `Hola ${unaLinea(socio.nombre)}, te damos la bienvenida a Dolarones de El Dolarón. `
  + `Tu número de socio es el ${socio.numero}. Para ver tu saldo de Dolarones, entra con tu celular a https://dolarones.eldolaron.com`
  + (socio.regalo > 0 ? ' Tu regalo de apertura se usa en compras de $1,000 MXN o más antes de descontar Dolarones.' : '')
  // #1265: su código para invitar; código e importes los manda el servidor (solo con los referidos abiertos).
  + (socio.invitacion ? `\n\nTu código para invitar es ${socio.invitacion.codigo}. Quien se una con él recibe ${socio.invitacion.alta / 100} Dolarones, `
    + `y con su primera compra de ${pesos(socio.invitacion.minimo_compra)} o más en dinero ustedes dos reciben ${socio.invitacion.premio / 100} Dolarones cada uno.` : '')
  + (socio.grupo?.url ? `\n\nNuestro grupo de ${unaLinea(socio.grupo.nombre)}: ${socio.grupo.url}` : '');

const HORA = 3_600_000;
/** Chip de «Mis ventas»: { clase, texto }. Umbrales: más de 6 h ámbar, 6 h o menos rojo, menos de 1 h «menos de 1 h». */
export function estadoMia(pedido, ahoraMs) {
  // #1001: el ticket se canceló o se devolvieron todas sus piezas: ya no es una venta cobrada.
  if (pedido.estado === 'vendido' && pedido.devuelto?.completa) return { clase: 'cerrada', texto: '✕ Devuelta' };
  if (pedido.estado === 'vendido') return { clase: 'ok', texto: '✓ Cobrada: la tienda ya cobró' };
  if (pedido.estado === 'vencido') return { clase: 'cerrada', texto: '✕ Se venció · la pieza volvió a la venta' };
  if (pedido.estado === 'cancelado') return { clase: 'cerrada', texto: '✕ Cancelada' };
  if (pedido.estado !== 'apartado') return { clase: 'cerrada', texto: String(pedido.estado) };
  if (pedido.saldo > 0) return { clase: 'ok', texto: `✓ La tienda ya registró su pago · Recoger antes del ${fechaLegible(pedido.vence_en)}` };
  // #609: el comprobante que ella mandó. Pendiente no se vence; rechazado trae el motivo de la tienda y puede mandar otro.
  const reporte = pedido.pago_reportado;
  if (reporte?.estado === 'pendiente') return { clase: 'aviso', texto: 'Pago enviado · la tienda lo revisa' };
  if (reporte?.estado === 'rechazado') return { clase: 'alerta', texto: `⚠ La tienda no encontró el pago${reporte.motivo ? `: ${reporte.motivo}` : ''}` };
  const plazo = plazoMia(pedido, ahoraMs);
  if (!plazo) return { clase: 'alerta', texto: '⚠ Ya venció. En unos minutos la pieza vuelve a la venta.' };
  return plazo.pronto ? { clase: 'alerta', texto: `⚠ Se vence pronto · ${plazo.texto}` } : { clase: 'aviso', texto: `⏳ Esperando pago · ${plazo.texto}` };
}
/** Lo que le queda a un apartado, en horas: { texto: «te quedan 3 h», pronto: 6 h o menos }; null si el plazo ya pasó. */
function plazoMia(pedido, ahoraMs) {
  const resta = Date.parse(pedido.vence_en) - ahoraMs;
  if (!(resta > 0)) return null;
  const horas = Math.floor(resta / HORA);
  return { texto: horas < 1 ? 'te queda menos de 1 h' : `te quedan ${horas} h`, pronto: resta <= 6 * HORA };
}

/** Esperando pago (lo más urgente arriba), Ya pagadas y Anteriores (folio descendente). */
export function agruparMias(pedidos) {
  const porVence = (a, b) => Date.parse(a.vence_en) - Date.parse(b.vence_en);
  const porFolio = (a, b) => b.folio - a.folio;
  const apartados = pedidos.filter((p) => p.estado === 'apartado');
  return {
    esperando: apartados.filter((p) => !(p.saldo > 0)).sort(porVence),
    pagadas: [...apartados.filter((p) => p.saldo > 0).sort(porVence), ...pedidos.filter((p) => p.estado === 'vendido').sort(porFolio)],
    anteriores: pedidos.filter((p) => p.estado !== 'apartado' && p.estado !== 'vendido').sort(porFolio),
  };
}

/* ---------- «Mis ventas» como tablero (#1001): grupos por urgencia, dónde va la pieza y la historia de cada venta ---------- */

/**
 * Los grupos de «Mis ventas», en el orden en que se ven. Los cinco primeros son los pendientes, del más urgente al menos.
 * `clase` es la del chip (color); `icono` y `titulo` son la palabra: un estado nunca se distingue solo por color.
 */
export const GRUPOS_MIAS = [
  { clave: 'urgente', clase: 'alerta', icono: '⚠', titulo: 'Se vencen pronto' },
  { clave: 'rechazado', clase: 'alerta', icono: '⚠', titulo: 'La tienda no encontró el pago' },
  { clave: 'esperando', clase: 'aviso', icono: '⏳', titulo: 'Esperando pago' },
  { clave: 'revision', clase: 'aviso', icono: '🔎', titulo: 'Pago enviado: la tienda lo revisa' },
  { clave: 'pagada', clase: 'ok', icono: '📦', titulo: 'Pagadas: falta recoger o enviar' },
  { clave: 'cobrada', clase: 'ok', icono: '✓', titulo: 'Concretadas' },
  { clave: 'anterior', clase: 'cerrada', icono: '✕', titulo: 'Anteriores' },
];

/** En qué grupo va una venta (clave de GRUPOS_MIAS). Sigue el mismo orden de preguntas que estadoMia: el chip y el grupo dicen lo mismo. */
export function grupoMia(pedido, ahoraMs) {
  if (pedido.estado === 'vendido') {
    if (pedido.devuelto?.completa) return 'anterior';
    // Un envío ya pagado sigue pendiente hasta que la tienda registra su guía.
    return pedido.entrega === 'envio' && !pedido.guia ? 'pagada' : 'cobrada';
  }
  if (pedido.estado !== 'apartado') return 'anterior';
  if (pedido.saldo > 0) return 'pagada';
  if (pedido.pago_reportado?.estado === 'pendiente') return 'revision';
  if (pedido.pago_reportado?.estado === 'rechazado') return 'rechazado';
  return Date.parse(pedido.vence_en) - ahoraMs <= 6 * HORA ? 'urgente' : 'esperando';
}

/**
 * «Mis ventas» por grupos: solo los que tienen ventas, en el orden de GRUPOS_MIAS (del más urgente al menos, luego concretadas y anteriores),
 * cada uno con sus `pedidos`: en los pendientes la que vence antes arriba, en concretadas la cobrada más reciente y en anteriores por folio
 * descendente. El primero es el que se abre de entrada. `cuantosPendientes`: las ventas de los cinco grupos de pendientes.
 */
export function tableroMias(pedidos, ahoraMs) {
  const porGrupo = new Map(GRUPOS_MIAS.map((g) => [g.clave, []]));
  for (const p of pedidos) porGrupo.get(grupoMia(p, ahoraMs)).push(p);
  const porFolio = (a, b) => b.folio - a.folio;
  const porVence = (a, b) => (a.estado === 'apartado' ? 0 : 1) - (b.estado === 'apartado' ? 0 : 1) || Date.parse(a.vence_en) - Date.parse(b.vence_en) || porFolio(a, b);
  const porCobro = (a, b) => (Date.parse(b.cobrado_en) || 0) - (Date.parse(a.cobrado_en) || 0) || porFolio(a, b);
  const grupos = GRUPOS_MIAS.map((g, i) => ({ ...g, pedidos: porGrupo.get(g.clave).sort(i < 5 ? porVence : g.clave === 'cobrada' ? porCobro : porFolio) }))
    .filter((g) => g.pedidos.length);
  return { grupos, cuantosPendientes: grupos.filter((g) => g.clave !== 'cobrada' && g.clave !== 'anterior').reduce((n, g) => n + g.pedidos.length, 0) };
}

/**
 * Lo que urge de una venta, para su renglón: { clase, icono, texto } en pocas palabras. El grupo ya dice el estado; esto dice el dato:
 * cuánto le queda, cuánto falta, cuándo sale o cuánto ganó.
 */
export function urgeMia(pedido, ahoraMs) {
  const grupo = grupoMia(pedido, ahoraMs), plazo = plazoMia(pedido, ahoraMs);
  const quedan = plazo ? plazo.texto.replace(/^t/, 'T') : 'Ya venció';
  if (grupo === 'urgente') return { clase: 'alerta', icono: '⚠', texto: quedan };
  if (grupo === 'rechazado') return { clase: 'alerta', icono: '⚠', texto: quedan };
  if (grupo === 'esperando') return { clase: 'aviso', icono: '⏳', texto: quedan };
  if (grupo === 'revision') return { clase: 'aviso', icono: '🔎', texto: 'La tienda lo revisa' };
  if (grupo === 'pagada') {
    if (pedido.estado === 'vendido') return { clase: 'ok', icono: '📦', texto: pedido.viernes_envio ? `Sale el ${diaLegible(pedido.viernes_envio, ahoraMs)}` : 'Falta enviarla' };
    if (pedido.faltante > 0) return { clase: 'ok', icono: '💰', texto: `Falta pagar ${pesos(pedido.faltante)}` };
    return pedido.entrega === 'envio' ? { clase: 'ok', icono: '📦', texto: 'Falta enviarla' }
      : pedido.lista_para_entregar === false ? { clase: 'ok', icono: '🚚', texto: 'Viene de otra tienda' } : { clase: 'ok', icono: '📍', texto: 'Falta recogerla' };
  }
  if (grupo === 'cobrada') return { clase: 'ok', icono: '💚', texto: pedido.ganancia != null ? `Tu ganancia: ${pesos(pedido.ganancia)}` : 'Cobrada' };
  return { clase: 'cerrada', icono: '✕', texto: pedido.estado === 'vencido' ? 'Se venció' : pedido.estado === 'cancelado' ? 'Cancelada' : 'Devuelta' };
}

/**
 * El único botón del renglón de una venta, solo cuando hay un siguiente paso obvio: { clave: 'avisar' | 'pago', texto } o null.
 * Lo demás (cancelar, escribirle, mandar el comprobante desde otro estado) vive en «la venta completa».
 */
export function pasoMia(pedido, ahoraMs) {
  const grupo = grupoMia(pedido, ahoraMs);
  // Con el plazo ya vencido el mensaje «te la tengo apartada hasta…» sería falso: sin botón.
  if (grupo === 'urgente') return pedido.telefono && Date.parse(pedido.vence_en) > ahoraMs ? { clave: 'avisar', texto: 'Avisarle' } : null;
  if (grupo === 'rechazado') return { clave: 'pago', texto: 'Mandar otro' };
  if (grupo === 'esperando') return { clave: 'pago', texto: 'Ya me pagó' };
  return null;
}

const FORMAS = { efectivo: 'en efectivo', tarjeta: 'con tarjeta', transferencia: 'por transferencia' };

/**
 * «La venta completa»: lo que ha pasado con una venta, en orden. Cada paso es { icono, texto, cuando? } (`cuando` ya viene escrito).
 * Solo usa lo que manda /api/vender/mios: nada de caja, corte ni quién del personal lo registró.
 */
export function historiaMia(pedido, ahoraMs) {
  const fecha = (valor) => (Number.isFinite(Date.parse(valor)) ? fechaLegible(valor, ahoraMs) : '');
  const pasos = [{ t: Date.parse(pedido.creado_en) || 0, icono: '🛍️', texto: 'La apartaste', cuando: fecha(pedido.creado_en) }];
  const reporte = pedido.pago_reportado;
  if (reporte) {
    pasos.push({ t: Date.parse(reporte.reportado_en) || 0, icono: '📸', texto: 'Mandaste el comprobante', cuando: fecha(reporte.reportado_en) });
    if (reporte.estado === 'pendiente') pasos.push({ t: Date.parse(reporte.reportado_en) || 0, icono: '🔎', texto: 'La tienda lo está revisando' });
    if (reporte.estado === 'rechazado') pasos.push({ t: Date.parse(reporte.reportado_en) || 0, icono: '⚠', texto: `La tienda no encontró el pago${reporte.motivo ? `: ${reporte.motivo}` : ''}` });
  }
  for (const a of pedido.abonos ?? [])
    pasos.push({ t: Date.parse(a.creado_en) || 0, icono: '💵', texto: `La tienda registró ${pesos(a.importe)} ${FORMAS[a.forma_pago] ?? ''}`.trim(), cuando: fecha(a.creado_en) });
  pasos.sort((a, b) => a.t - b.t);   // estable: el aviso de la tienda queda junto a su comprobante
  const sigue = (icono, texto, cuando = '') => pasos.push({ icono, texto, cuando });
  if (pedido.estado === 'apartado') {
    if (pedido.faltante > 0) sigue('💰', `Falta pagar ${pesos(pedido.faltante)}`, pedido.saldo > 0 ? '' : `Tiene hasta el ${fecha(pedido.vence_en)}`);
    else sigue('✓', 'Ya está pagada');
    if (pedido.entrega === 'envio') sigue('📦', 'Envío a su casa', 'Sale un viernes, cuando esté pagada');
    else if (pedido.lista_para_entregar) sigue('📍', `Lista para recoger en ${pedido.recoge_en_nombre || 'la tienda'}`, pedido.saldo > 0 ? `Recoger antes del ${fecha(pedido.vence_en)}` : '');
    else sigue('🚚', 'La pieza viene de otra tienda', `Avisan cuando llegue a ${pedido.recoge_en_nombre || 'la tienda'}`);
  }
  if (pedido.estado === 'vendido') {
    sigue('✓', 'La tienda ya cobró', fecha(pedido.cobrado_en));
    if (pedido.entrega === 'envio') {
      if (pedido.guia) sigue('📦', `Enviada. Guía: ${pedido.guia}`);
      else sigue('📦', pedido.viernes_envio ? `Sale el ${diaLegible(pedido.viernes_envio, ahoraMs)}` : 'Sale el viernes', 'Aquí verás su guía');
    }
    if (pedido.devuelto?.completa) sigue('✕', 'Se devolvió la venta', [fecha(pedido.devuelto.fecha), 'Ya no cuenta para tu ganancia'].filter(Boolean).join(' · '));
    else if (pedido.devuelto) sigue('↩', `Devolvieron ${pedido.devuelto.piezas === 1 ? '1 pieza' : `${pedido.devuelto.piezas} piezas`}: ${pesos(pedido.devuelto.importe)}`, fecha(pedido.devuelto.fecha));
    if (pedido.ganancia != null && !pedido.devuelto?.completa) sigue('💚', `Tu ganancia: ${pesos(pedido.ganancia)}`, 'Se paga el lunes siguiente al cobro');
  }
  if (pedido.estado === 'vencido') sigue('✕', 'Se venció. La pieza volvió a la venta', fecha(pedido.actualizado_en));
  if (pedido.estado === 'cancelado') sigue('✕', 'Se canceló. La pieza volvió a la venta', fecha(pedido.actualizado_en));
  return pasos.map(({ icono, texto, cuando }) => ({ icono, texto, cuando: cuando || '' }));
}

/**
 * Ganancia de la revendedora (#997, Isaac 3/12/2026): escalones sobre lo que la tienda le cobró en el mes calendario, sin envío.
 * Cada porcentaje aplica solo a la parte que cae en su tramo. `hasta` en centavos. Única definición: /vender, el manual y el tablero.
 */
export const ESCALONES = [{ hasta: 5_000_000, pct: 7 }, { hasta: 15_000_000, pct: 9 }, { hasta: 30_000_000, pct: 11 }, { hasta: Infinity, pct: 13 }];

/** Los tramos que alcanza un acumulado mensual (centavos): [{ pct, base }], `base` = lo vendido dentro de ese escalón. */
export function tramosMes(acumulado) {
  const tramos = [];
  let desde = 0;
  for (const { hasta, pct } of ESCALONES) {
    if (!(acumulado > desde)) break;
    tramos.push({ pct, base: Math.min(acumulado, hasta) - desde });
    desde = hasta;
  }
  return tramos;
}

/** Ganancia (centavos) de un acumulado mensual. Se redondea una sola vez: la ganancia de cada venta es la diferencia entre dos acumulados y todas suman el total. */
export const comisionMes = (acumulado) => Math.round(tramosMes(acumulado).reduce((suma, t) => suma + t.base * t.pct, 0) / 100);

/** En qué escalón va: `pct` es lo que gana la siguiente venta; `falta` (centavos) para el escalón `siguiente` (null en el más alto). */
export function escalonDe(acumulado) {
  const i = ESCALONES.findIndex((e) => acumulado < e.hasta);
  const siguiente = ESCALONES[i + 1];
  return { pct: ESCALONES[i].pct, siguiente: siguiente?.pct ?? null, falta: siguiente ? ESCALONES[i].hasta - acumulado : 0 };
}

/** Renglón de «Mis ventas»: en qué escalón va y cuánto le falta para el siguiente. */
export function textoEscalon(cobradoMes) {
  const e = escalonDe(cobradoMes);
  return e.siguiente ? `Ahora ganas ${e.pct} % de cada venta. Te faltan ${pesos(e.falta)} para ganar ${e.siguiente} %.`
    : `Ahora ganas ${e.pct} % de cada venta: el escalón más alto.`;
}

/** El renglón corto de la tarjeta «Mi mes»: solo cuánto falta para el siguiente escalón. */
export function textoFaltaEscalon(cobradoMes) {
  const e = escalonDe(cobradoMes);
  return e.siguiente ? `Te faltan ${pesos(e.falta)} para ganar ${e.siguiente} %` : `Ya ganas ${e.pct} %: el escalón más alto`;
}

/** La barra de «Mi mes» (#1001): lo de escalonDe más `avance`, el porcentaje (0 a 100) recorrido dentro del escalón en que va. */
export function avanceEscalon(acumulado) {
  const e = escalonDe(acumulado), i = ESCALONES.findIndex((x) => x.pct === e.pct);
  const desde = i > 0 ? ESCALONES[i - 1].hasta : 0, hasta = ESCALONES[i].hasta;
  return { ...e, avance: Number.isFinite(hasta) ? Math.max(0, Math.min(100, Math.round(100 * (acumulado - desde) / (hasta - desde)))) : 100 };
}

// La hora de la tienda es UTC-6 fijo, como en el servidor (tablero-comun.ts).
const MX = -6 * 3_600_000, DIA = 86_400_000;
const mesTienda = (ms) => new Date(ms + MX).toISOString().slice(0, 7);
const diaTienda = (ms) => new Date(ms + MX).toISOString().slice(0, 10);
/** Las 00:00 del día 1 (hora de la tienda) del mes de `ms`, en ISO. */
export const inicioMesTienda = (ms) => new Date(Date.parse(`${mesTienda(ms)}-01T00:00:00Z`) - MX).toISOString();
/** El lunes 00:00 (hora de la tienda) de la semana de `ms`, en milisegundos. */
const lunesTienda = (ms) => { const local = ms + MX; return local - (local % DIA) - ((new Date(local).getUTCDay() + 6) % 7) * DIA - MX; };

/**
 * La única cuenta de la ganancia: cada cobro, en orden, con el mes en que cuenta y lo que gana =
 * comisionMes(acumulado del mes con él) − comisionMes(acumulado antes). gananciasDe y mesesDe solo suman estas filas.
 */
function conGanancia(cobros) {
  const acumulado = new Map();
  return cobros.map((c) => ({ ...c, t: Date.parse(c.cobrado_en) })).filter((c) => Number.isFinite(c.t)).sort((a, b) => a.t - b.t || a.folio - b.folio)
    .map((c) => {
      const mes = mesTienda(c.t), antes = acumulado.get(mes) ?? 0;
      acumulado.set(mes, antes + c.subtotal);
      return { ...c, mes, gana: comisionMes(antes + c.subtotal) - comisionMes(antes) };
    });
}

/**
 * `cobros`: lo que la tienda ya le cobró, [{ folio, cobrado_en (ISO), subtotal (centavos, sin envío) }]. Deben venir todos los de cada mes que toque.
 * Cada venta cuenta en el mes de su cobro y gana comisionMes(acumulado con ella) − comisionMes(acumulado antes).
 * Devuelve { mes, semana, porFolio }: lo cobrado en el mes en curso, la ganancia de la semana (lunes 00:00 a domingo 23:59; se paga
 * el lunes siguiente; si cruza de mes suma los dos tramos) y la ganancia de cada venta por folio.
 */
export function gananciasDe(cobros, ahoraMs) {
  const lunes = lunesTienda(ahoraMs), actual = mesTienda(ahoraMs), porFolio = new Map();
  let mes = 0, semana = 0;
  for (const c of conGanancia(cobros)) {
    porFolio.set(c.folio, c.gana);
    if (c.mes === actual) mes += c.subtotal;
    if (c.t >= lunes && c.t < lunes + 7 * DIA) semana += c.gana;
  }
  return { mes, semana, porFolio };
}

/**
 * «Mi mes» (#1001), con los mismos cobros y la misma cuenta que gananciasDe. Devuelve:
 * - `actual`: { mes 'AAAA-MM', cobrado, ganado, ventas, semanas }. Cada semana va de lunes a domingo (días de la tienda 'AAAA-MM-DD'),
 *   toca el mes en curso y trae lo cobrado y lo ganado en la semana ENTERA, que es lo que se paga el lunes `pago` (si cruza de mes suma
 *   los dos tramos, igual que `semana` en gananciasDe). Sin semanas futuras; `actual: true` en la de hoy.
 * - `anteriores`: los meses pasados con algo cobrado, el más reciente primero: { mes, cobrado, ganado, ventas }.
 */
export function mesesDe(cobros, ahoraMs) {
  const filas = conGanancia(cobros), hoy = mesTienda(ahoraMs), porMes = new Map();
  for (const c of filas) {
    const m = porMes.get(c.mes) ?? { mes: c.mes, cobrado: 0, ganado: 0, ventas: 0 };
    porMes.set(c.mes, { mes: c.mes, cobrado: m.cobrado + c.subtotal, ganado: m.ganado + c.gana, ventas: m.ventas + (c.subtotal > 0 ? 1 : 0) });
  }
  const semanas = [];
  for (let lunes = lunesTienda(Date.parse(inicioMesTienda(ahoraMs))); lunes <= ahoraMs; lunes += 7 * DIA) {
    const suyas = filas.filter((c) => c.t >= lunes && c.t < lunes + 7 * DIA);
    semanas.push({ desde: diaTienda(lunes), hasta: diaTienda(lunes + 6 * DIA), pago: diaTienda(lunes + 7 * DIA),
      cobrado: suyas.reduce((s, c) => s + c.subtotal, 0), ganado: suyas.reduce((s, c) => s + c.gana, 0), actual: ahoraMs < lunes + 7 * DIA });
  }
  return { actual: { ...(porMes.get(hoy) ?? { mes: hoy, cobrado: 0, ganado: 0, ventas: 0 }), semanas },
    anteriores: [...porMes.values()].filter((m) => m.mes < hoy && m.cobrado > 0).sort((a, b) => (a.mes < b.mes ? 1 : -1)) };
}

/**
 * #891: tarjeta de características, cuadrada: la portada a un lado y los datos al otro, tal como están guardados. La dibuja el navegador
 * (no se guarda ni va a Mercado Libre). COPIA DELIBERADA en site/public/catalogo.js: cambia los dos lados.
 */
export function dibujarTarjetaDatos(canvas, foto, logo, datos) {
  const LADO = 1080, CORTE = 520, MARGEN = 44, VINETA = 36;
  canvas.width = canvas.height = LADO;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, LADO, LADO);
  ctx.fillStyle = '#16366B';
  ctx.fillRect(CORTE, 0, LADO - CORTE, LADO);
  ctx.imageSmoothingQuality = 'high';
  const cabe = Math.min((CORTE - 40) / foto.naturalWidth, (LADO - 300) / foto.naturalHeight);
  const ancho = foto.naturalWidth * cabe, alto = foto.naturalHeight * cabe;
  ctx.drawImage(foto, (CORTE - ancho) / 2, (LADO - alto) / 2, ancho, alto);
  ctx.drawImage(logo, 28, LADO - 28 - 240 * logo.naturalHeight / logo.naturalWidth, 240, 240 * logo.naturalHeight / logo.naturalWidth);
  // La letra se achica hasta que los datos caben enteros.
  let letra = 46, bloques, total;
  do {
    letra -= 2;
    ctx.font = `700 ${letra}px system-ui, sans-serif`;
    bloques = datos.map((dato) => partirNombre(ctx, dato, LADO - CORTE - 2 * MARGEN - VINETA, 5));
    total = bloques.reduce((suma, b) => suma + b.length * letra * 1.25, 0) + (bloques.length - 1) * letra;
  } while (total > LADO - 2 * MARGEN && letra > 24);
  ctx.textBaseline = 'top';
  let y = (LADO - total) / 2;
  for (const lineas of bloques) {
    ctx.fillStyle = '#FFD447';
    ctx.fillRect(CORTE + MARGEN, y + letra * 0.3, letra * 0.4, letra * 0.4);
    ctx.fillStyle = '#fff';
    for (const linea of lineas) { ctx.fillText(linea, CORTE + MARGEN + VINETA, y); y += letra * 1.25; }
    y += letra;
  }
  return canvas;
}

/** La tarjeta de características de una pieza, con la foto de `ruta` (su portada aprobada). */
export async function lienzoDeDatos(ruta, datos) {
  const [foto, logo] = await Promise.all([cargarImagen(globalThis.fotoSms ? await globalThis.fotoSms(ruta) : ruta), cargarImagen('/el-dolaron-logo.png')]);
  return dibujarTarjetaDatos(document.createElement('canvas'), foto, logo, datos);
}

export async function crearTarjetaDatos(pieza) {
  const canvas = await lienzoDeDatos(`/api/foto/${pieza.id}?portada=1`, pieza.caracteristicas);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('No se pudo preparar la tarjeta. Intenta otra vez.');
  return new File([blob], `${pieza.codigo}-datos.jpg`, { type: 'image/jpeg' });
}

/** Parte el nombre en hasta `lineasMax` líneas que caben en `anchoMax`; recorta con «…». `ctx`: cualquier objeto con measureText. */
export function partirNombre(ctx, texto, anchoMax, lineasMax) {
  const cabe = (t) => ctx.measureText(t).width <= anchoMax;
  const recortar = (t) => {
    if (cabe(t)) return t;
    let corto = t;
    while (corto && !cabe(`${corto}…`)) corto = corto.slice(0, -1);
    return `${corto.trimEnd()}…`;
  };
  let resto = unaLinea(texto);
  const lineas = [];
  while (resto && lineas.length < lineasMax) {
    if (lineas.length === lineasMax - 1 || cabe(resto)) { lineas.push(recortar(resto)); break; }
    let corte = resto.length;
    while (corte > 1 && !cabe(resto.slice(0, corte))) corte--;
    const espacio = resto.lastIndexOf(' ', corte);
    const fin = espacio > 0 ? espacio : corte;
    lineas.push(resto.slice(0, fin).trimEnd());
    resto = resto.slice(fin).trimStart();
  }
  return lineas;
}

function cargarImagen(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No cargó una foto. Toca «Actualizar» y vuelve a intentar.'));
    img.src = src;
  });
}

/**
 * Se prepara antes del toque final: iPhone necesita el gesto para navigator.share.
 * #985: la foto completa con su propia proporción (hasta 1080 × 1920), el precio (#989: grande, en pastilla amarilla) arriba a la izquierda,
 * el código chico abajo a la izquierda y el logo chico abajo a la derecha. El nombre, la talla y el precio anterior van en el texto.
 */
export async function crearTarjeta(pieza) {
  // #991: con el acceso por SMS (vender-sms.js) la foto pide token y se baja como blob local; con Access, la ruta tal cual.
  const [foto, logo] = await Promise.all([cargarImagen(globalThis.fotoSms ? await globalThis.fotoSms(pieza.foto) : pieza.foto), cargarImagen('/el-dolaron-logo.png')]);
  const escala = Math.min(1080 / foto.naturalWidth, 1920 / foto.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(foto.naturalWidth * escala);
  canvas.height = Math.round(foto.naturalHeight * escala);
  const { width: W, height: H } = canvas;
  const u = W / 1080;   // las medidas de abajo son para 1080 de ancho
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';   // los recortes traen transparencia y el JPEG no
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(foto, 0, 0, W, H);
  const pastilla = (x, y, ancho, alto, radio, relleno, borde = 0) => {
    ctx.fillStyle = relleno;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, ancho, alto, radio); else ctx.rect(x, y, ancho, alto);
    ctx.fill();
    ctx.shadowColor = 'transparent';   // la sombra es solo del relleno: ni borde ni texto la heredan
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    if (borde) { ctx.strokeStyle = '#fff'; ctx.lineWidth = borde; ctx.stroke(); }
  };
  ctx.textBaseline = 'middle';
  // #989: precio grande en pastilla amarilla de la marca con borde blanco y sombra marcada, legible de lejos sobre fotos claras y oscuras.
  const precio = pesos(pieza.precio);
  const margen = 36 * u, relleno = 36 * u;
  const medir = (letra) => { ctx.font = `900 ${letra}px system-ui, sans-serif`; return ctx.measureText(precio).width; };
  let letra = 136 * u, anchoPrecio = medir(letra);
  const disponible = W - 2 * (margen + relleno);
  if (anchoPrecio > disponible) { letra *= disponible / anchoPrecio; anchoPrecio = medir(letra); }   // se achica la letra, no se comprime
  const alto = 1.45 * letra;
  ctx.shadowColor = 'rgba(0,0,0,.35)';
  ctx.shadowBlur = 24 * u;
  ctx.shadowOffsetY = 6 * u;
  pastilla(margen, margen, anchoPrecio + 2 * relleno, alto, 0.3 * alto, '#FFD447', 8 * u);
  ctx.fillStyle = '#16366B';
  ctx.fillText(precio, margen + relleno, margen + alto / 2);
  // Código: lo que el cliente contesta.
  ctx.font = `700 ${30 * u}px system-ui, sans-serif`;
  const anchoCodigo = Math.min(ctx.measureText(pieza.codigo).width, 330 * u);
  pastilla(36 * u, H - 36 * u - 50 * u, anchoCodigo + 28 * u, 50 * u, 14 * u, 'rgba(255,255,255,.85)');
  ctx.fillStyle = '#000';
  ctx.fillText(pieza.codigo, 50 * u, H - 36 * u - 25 * u, anchoCodigo);
  // El logo ya trae su contorno blanco: va directo sobre la foto, sin cuadro.
  const anchoLogo = 200 * u, altoLogo = anchoLogo * logo.naturalHeight / logo.naturalWidth;
  ctx.drawImage(logo, W - 28 * u - anchoLogo, H - 28 * u - altoLogo, anchoLogo, altoLogo);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('No se pudo preparar la tarjeta. Intenta otra vez.');
  return new File([blob], `${pieza.codigo}.jpg`, { type: 'image/jpeg' });
}

/** Copia ANTES del envío: WhatsApp en iPhone a veces omite el texto junto a archivos. */
export async function compartirTarjetas(files, texto) {
  if (!files.length || files.length > 10) throw new Error('Comparte de 1 a 10 tarjetas.');
  let copiado = false;
  try { await navigator.clipboard.writeText(texto); copiado = true; } catch { /* el texto queda visible para copiar a mano */ }
  if (navigator.canShare?.({ files }) && navigator.share) {
    try {
      await navigator.share({ files, text: texto });
      return { compartida: true, copiado };
    } catch (error) {
      if (error.name === 'AbortError') return { compartida: false, copiado };
      throw new Error('No se pudo abrir WhatsApp. Abre “¿No se abrió WhatsApp?” abajo.');
    }
  }
  descargarTarjetas(files, texto);
  return { compartida: true, copiado, descarga: true };
}

export function descargarTarjetas(files, texto) {
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
}
