// Vista «Día» de /reportes (Issue #1139): un día contra el mismo día de semanas pasadas («martes contra martes pasados»), el ritmo de
// venta por hora y cómo va cada sucursal con sus metas. Del JSON de GET /api/reportes/dia al HTML y las gráficas.
// Funciones puras (sin DOM): se prueban en src/reportes-dia-js.test.ts; solo `montarDia` toca document. Todo el dinero va en centavos
// enteros; las horas y los días son de la tienda (UTC-6), como los manda el servidor.
import { escapar, pesos, pesosEje, diaCorto, diaLargo, tabla, escalaNumero, textoHora, rangoHora } from './graficas.js';
import { cambioKpi, deltaHtml, textoMetaTienda } from './reportes-resumen.js';
import { nombreMeta } from './retos.js';

/** Contra cuántas semanas se puede comparar (el servidor acepta las mismas) y cada cuánto se refresca un día que es hoy. */
export const SEMANAS_DIA = [4, 8, 12];
export const REFRESCO_MS = 5 * 60_000;

const DIAS = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const DIAS_PLURAL = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados', 'domingos'];
/** 1 = lunes … 7 = domingo; en plural: «martes», «sábados». */
export const nombreDia = (n, plural = false) => (plural ? DIAS_PLURAL : DIAS)[n] ?? '';
/** El día de la semana (1 = lunes … 7 = domingo) de un día AAAA-MM-DD. */
export const diaSemanaDe = (fecha) => ((new Date(`${fecha}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

const mayuscula = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const n0 = (n) => Number(n ?? 0).toLocaleString('es-MX');
const cuenta = (n, uno, varios) => `${n0(n)} ${n === 1 ? uno : varios}`;
const pct1 = (v) => `${Number(v).toLocaleString('es-MX', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
const acota = (v) => Math.min(100, Math.max(0, v));
const razon = (a, b) => (b > 0 ? Math.round(a / b) : null);

/* ---------- el corte: «a esta hora» ---------- */

/** Un día que no es hoy se compara completo: el corte llega como «24:00». */
export const esCompleto = (d) => d.corte === '24:00';
/** «13:37» -> 13.6166…; «24:00» -> 24. */
export function horaCorte(d) {
  const [h, m] = String(d.corte ?? '24:00').split(':').map(Number);
  return Math.min(24, (h || 0) + (m || 0) / 60);
}
/** «hasta las 13:37» o «el día completo». */
export const textoCorte = (d) => (esCompleto(d) ? 'el día completo' : `hasta las ${d.corte}`);
/** El día que se ve: «Hoy» o «Martes 8 dic». */
const etiquetaDia = (d) => (d.es_hoy ? 'Hoy' : mayuscula(`${nombreDia(d.dia_semana)} ${diaCorto(d.fecha)}`));
const haceUnaSemana = (d) => d.pasados[0] ?? null;

/** «Martes contra martes pasados», «Sábado contra sábados pasados». */
export const tituloMismoDia = (d) => `${mayuscula(nombreDia(d.dia_semana))} contra ${nombreDia(d.dia_semana, true)} pasados`;

/**
 * Lo que se lee arriba de la barra de filtros mientras se ve Día (el periodo de las demás vistas no aplica aquí): el día, y contra qué
 * se compara. No espera la respuesta: sale de la fecha pedida (vacía = hoy) y las semanas.
 */
export function encabezadoDia(fecha, semanas, esHoy) {
  const n = diaSemanaDe(fecha);
  return {
    etiqueta: esHoy ? 'Hoy' : 'Día',
    texto: `${nombreDia(n)} ${diaCorto(fecha)} ${fecha.slice(0, 4)}`,
    contra: `Contra los ${semanas} ${nombreDia(n, true)} anteriores${esHoy ? ', a la misma hora' : ''}`,
  };
}

/**
 * La frase de arriba de la vista: qué día, hasta qué hora y contra qué. `nombreTienda` vacío = todas; `actualizado` es la hora de la
 * respuesta como se escribe en /reportes («15 dic 2026, 1:37 p.m.»).
 */
export function textoContexto(d, { nombreTienda = '', actualizado = '' } = {}) {
  const plural = nombreDia(d.dia_semana, true), p = d.promedio, N = d.pasados.length;
  const dia = mayuscula(diaLargo(d.fecha));
  const que = d.es_hoy ? `Hoy, ${diaLargo(d.fecha)}, hasta las ${d.corte} (hora de la tienda)` : `${dia}, día completo`;
  const contra = d.es_hoy
    ? `contra lo que llevaban a esa misma hora los ${N} ${plural} anteriores`
    : `contra el día completo de los ${N} ${plural} anteriores`;
  const validos = p.dias_validos === 0
    ? `Ninguno de esos ${plural} tuvo ventas: no hay promedio contra el cual comparar.`
    : p.dias_validos < N
      ? `${cuenta(p.dias_validos, `${nombreDia(d.dia_semana)} tuvo`, `${plural} tuvieron`)} ventas y ${p.dias_validos === 1 ? 'es' : 'forman'} el promedio; los días sin ventas no cuentan.`
      : `El promedio es de los ${N}.`;
  const tienda = nombreTienda ? `Solo ${nombreTienda}.` : 'Todas las tiendas.';
  const refresco = d.es_hoy ? ` Se actualiza cada 5 minutos mientras la ves${actualizado ? ` (última: ${actualizado})` : ''}.` : '';
  return `${que}, ${contra}. ${validos} ${tienda} Ventas netas, las mismas de Resumen.${refresco}`;
}

/* ---------- estimaciones que todavía no salen ---------- */

/**
 * El servidor no proyecta hasta que se lleva al menos el 15 % de lo que normalmente se vende (a primera hora del día, o el lunes temprano,
 * la proyección sale disparatada): ese null no es un error ni falta de datos, y se dice así. El otro null es no tener historia con ventas.
 */
export const ESTIMACION_DIA_PENDIENTE = 'La estimación aparece cuando avance el día';
export const ESTIMACION_SEMANA_PENDIENTE = 'La estimación aparece cuando avance la semana';
/** El texto del cierre de un día que es hoy, con o sin estimación. `diasValidos`: los mismos días pasados con ventas (de la tienda o de todo). */
export const textoCierreDia = (proyeccion, diasValidos) => (proyeccion != null ? `${pesos(proyeccion)} (estimación)`
  : diasValidos > 0 ? ESTIMACION_DIA_PENDIENTE : 'Sin días anteriores con ventas para estimar');

/* ---------- 1. tarjetas ---------- */

/**
 * Una comparación de tarjeta con el vocabulario de todas las vistas (`deltaHtml` de reportes-resumen.js): el chip con flecha y signo y
 * contra qué; o, si no hay con qué comparar, la razón en palabras. `previo` null = no hay ese dato; 0 = no hay base.
 */
function comparar(actual, previo, vs, sinDato, sinBase, opciones) {
  if (actual == null) return { delta: '—' };
  if (previo == null) return { delta: sinDato };
  const c = cambioKpi(actual, previo, opciones);
  return c ? { cambio: c, vs, comparando: true, hayComp: true } : { delta: sinBase };
}

/**
 * Las tarjetas: ventas, tickets, ticket promedio y piezas del día, cada una contra el promedio de los mismos días a esta hora y contra
 * hace una semana; si es hoy, una quinta con el cierre estimado. Las piezas de los días pasados solo vienen del día completo: con un corte
 * a media jornada no se comparan (sería contra un día entero).
 */
export function tarjetasDia(d) {
  const p = d.promedio, s = haceUnaSemana(d), completo = esCompleto(d);
  const dia = nombreDia(d.dia_semana), plural = nombreDia(d.dia_semana, true);
  const hay = p.dias_validos > 0;
  const semanaOk = s && s.cuenta;
  const vsProm = completo ? `vs promedio de los ${plural}` : 'vs promedio a esta hora';
  const vsSemana = s ? `vs el ${dia} ${diaCorto(s.fecha)}${completo ? '' : ' a esta hora'}` : '';
  const sinProm = `Sin ${plural} anteriores con ventas para comparar`;
  const sinBaseProm = completo ? `Los ${plural} anteriores no vendieron` : `Los ${plural} anteriores aún no vendían a esta hora`;
  const sinSemana = !s ? `Sin el ${dia} anterior` : `El ${dia} ${diaCorto(s.fecha)} no hubo ventas: no se compara`;
  const sinBaseSemana = s ? `El ${dia} ${diaCorto(s.fecha)} aún no vendía a esta hora` : sinSemana;
  const dos = (actual, prom, semana, opciones) => [
    comparar(actual, hay ? prom : null, vsProm, sinProm, sinBaseProm, opciones),
    comparar(actual, semanaOk ? semana : null, vsSemana, sinSemana, sinBaseSemana, opciones),
  ];
  const ventasProm = completo ? p.ventas : p.a_esta_hora;
  const ticketsProm = completo ? p.tickets : p.tickets_a_esta_hora;
  const ventasSemana = s ? (completo ? s.ventas : s.a_esta_hora) : 0;
  const ticketsSemana = s ? (completo ? s.tickets : s.tickets_a_esta_hora) : 0;
  const ticket = razon(d.dia.ventas, d.dia.tickets);

  const tarjetas = [
    { clave: 'ventas', etiqueta: 'Ventas netas', valor: pesos(d.dia.ventas), comparaciones: dos(d.dia.ventas, ventasProm, ventasSemana),
      pie: !hay ? '' : completo ? `Promedio de los ${plural}: ${pesos(p.ventas)}` : `Promedio a esta hora: ${pesos(p.a_esta_hora)} · del día completo: ${pesos(p.ventas)}` },
    { clave: 'tickets', etiqueta: 'Tickets', valor: n0(d.dia.tickets), comparaciones: dos(d.dia.tickets, ticketsProm, ticketsSemana),
      pie: hay ? `Promedio ${completo ? 'del día' : 'a esta hora'}: ${n0(ticketsProm)}` : '' },
    { clave: 'ticket', etiqueta: 'Ticket promedio', valor: ticket == null ? '—' : pesos(ticket),
      comparaciones: dos(ticket, razon(ventasProm, ticketsProm) ?? 0, s ? razon(ventasSemana, ticketsSemana) ?? 0 : 0),
      pie: ticket == null ? 'Sin tickets todavía' : 'Ventas netas ÷ tickets' },
    { clave: 'piezas', etiqueta: 'Piezas', valor: n0(d.dia.piezas),
      comparaciones: completo ? dos(d.dia.piezas, p.piezas, s ? s.piezas : 0) : [{ delta: 'Se comparan al cerrar el día: de los días pasados solo hay piezas del día completo' }],
      pie: hay ? `Promedio del día completo: ${n0(p.piezas)} ${p.piezas === 1 ? 'pieza' : 'piezas'}` : '' },
  ];
  if (d.es_hoy) {
    tarjetas.push({ clave: 'cierre', etiqueta: 'Cierre del día · estimación', valor: d.proyeccion_dia != null ? pesos(d.proyeccion_dia) : hay ? 'Aún no' : 'Sin estimación',
      comparaciones: d.proyeccion_dia != null && hay ? [comparar(d.proyeccion_dia, p.ventas, `vs promedio del día de los ${plural}`, sinProm, sinBaseProm)] : [],
      pie: d.proyeccion_dia == null
        ? (hay ? `${ESTIMACION_DIA_PENDIENTE}: cuando a esta hora los ${plural} anteriores ya llevaban al menos el 15 % de su venta del día.` : `Sin ${plural} anteriores con ventas: no hay con qué estimar.`)
        : `Estimación: lo vendido hasta las ${d.corte} × el día completo ÷ lo que llevaban a esta hora los ${plural} anteriores.` });
  }
  return tarjetas;
}

/** El mismo marcado de las tarjetas de todas las vistas (`tarjeta kpi`), con dos renglones de comparación en lugar de uno. */
export function tarjetasDiaHtml(tarjetas) {
  return tarjetas.map((k) => `<div class="tarjeta kpi${k.clave === 'cierre' ? ' estimacion' : ''}"><div class="etq">${escapar(k.etiqueta)}</div><div class="valor">${escapar(k.valor)}</div>${
    k.comparaciones.map((c) => deltaHtml(c)).join('')}${k.pie ? `<div class="pie">${escapar(k.pie)}</div>` : ''}</div>`).join('');
}

/* ---------- gráficas: piezas compartidas (escala de dinero, rejilla, columnas) ---------- */

const MARGEN = { ml: 58, mr: 14, mt: 18, mb: 26 };

function marco(ancho, alto, maximo) {
  const { ml, mr, mt, mb } = MARGEN;
  const { tope, marcas } = escalaNumero(maximo, { dinero: true });
  const pw = Math.max(40, ancho - ml - mr), ph = alto - mt - mb;
  const y = (v) => mt + ph - (v / tope) * ph;
  const rejilla = marcas.map((m) => `<line class="${m === 0 ? 'eje' : 'rejilla'}" x1="${ml}" x2="${ancho - mr}" y1="${y(m).toFixed(1)}" y2="${y(m).toFixed(1)}"/>
    <text class="marca" x="${ml - 8}" y="${(y(m) + 4).toFixed(1)}" text-anchor="end">${escapar(pesosEje(m))}</text>`).join('');
  return { pw, ph, y, rejilla, ml, mt };
}

/** Una columna con la punta redondeada (4 px como mucho) anclada a la base. `estilo` es CSS en línea; '' si no mide nada. */
function columna(x, w, top, base, estilo, clase = '') {
  if (base - top < 0.5) return '';
  const r = Math.min(4, (base - top) / 2, w / 2);
  return `<path${clase ? ` class="${clase}"` : ''} d="M${x.toFixed(1)},${base.toFixed(1)} V${(top + r).toFixed(1)} Q${x.toFixed(1)},${top.toFixed(1)} ${(x + r).toFixed(1)},${top.toFixed(1)} H${(x + w - r).toFixed(1)} Q${(x + w).toFixed(1)},${top.toFixed(1)} ${(x + w).toFixed(1)},${(top + r).toFixed(1)} V${base.toFixed(1)} Z" style="${estilo}"/>`;
}

const hit = (x, y, w, h, lineas) => `<rect class="hit pasiva" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, w).toFixed(1)}" height="${h.toFixed(1)}"
  data-tip="${escapar(lineas.join('\n'))}" tabindex="0" role="img" aria-label="${escapar(lineas.join(', '))}"/>`;

/** Leyenda de una gráfica: `items` = [{ tipo: 'caja'|'linea'|'punteada'|'estimacion', color, texto }]. Nada depende solo del color: va el nombre. */
export const leyendaDia = (items) => `<div class="leyenda-linea dia-leyenda">${items.map((i) =>
  `<span><i class="dia-llave ${i.tipo}" style="--c:${i.color}"></i>${escapar(i.texto)}</span>`).join('')}</div>`;

/* ---------- 2. el mismo día, semanas pasadas ---------- */

/** Las columnas, de la semana más vieja a la más nueva y el día que se ve al final: el tiempo corre a la derecha. */
export function datosMismoDia(d) {
  const completo = esCompleto(d), dia = nombreDia(d.dia_semana);
  const pasados = [...d.pasados].reverse().map((p) => ({
    fecha: p.fecha, actual: false, cuenta: p.cuenta,
    a_esta_hora: completo ? p.ventas : p.a_esta_hora, ventas: p.ventas, tickets: p.tickets,
    etiqueta: diaCorto(p.fecha),
    titulo: `${mayuscula(dia)} ${diaCorto(p.fecha)} ${p.fecha.slice(0, 4)}`,
  }));
  const este = { fecha: d.fecha, actual: true, cuenta: true, a_esta_hora: d.dia.ventas, ventas: d.es_hoy ? null : d.dia.ventas, tickets: d.dia.tickets,
    etiqueta: d.es_hoy ? 'Hoy' : diaCorto(d.fecha), titulo: d.es_hoy ? `Hoy, ${dia} ${diaCorto(d.fecha)}` : `${mayuscula(dia)} ${diaCorto(d.fecha)} ${d.fecha.slice(0, 4)}` };
  return {
    columnas: [...pasados, este],
    promedio: d.promedio.dias_validos > 0 ? (completo ? d.promedio.ventas : d.promedio.a_esta_hora) : null,
    estimacion: d.es_hoy ? d.proyeccion_dia : null,
  };
}

export function leyendaMismoDia(d) {
  const completo = esCompleto(d), plural = nombreDia(d.dia_semana, true), m = datosMismoDia(d);
  return leyendaDia([
    { tipo: 'caja', color: 'var(--serie-2)', texto: d.es_hoy ? `Hoy, ${textoCorte(d)}` : etiquetaDia(d) },
    { tipo: 'caja', color: 'var(--serie-1)', texto: completo ? `${mayuscula(plural)} pasados` : `${mayuscula(plural)} pasados, ${textoCorte(d)}` },
    ...(completo ? [] : [{ tipo: 'caja', color: 'var(--dia-resto)', texto: 'El resto de su día' }]),
    ...(m.promedio != null ? [{ tipo: 'punteada', color: 'var(--tinta)', texto: `${completo ? 'Promedio' : 'Promedio a esta hora'}: ${pesos(m.promedio)}` }] : []),
    ...(m.estimacion != null ? [{ tipo: 'estimacion', color: 'var(--serie-2)', texto: 'Cierre estimado de hoy' }] : []),
  ]);
}

/** Columnas del día y de cada día pasado; la parte «a esta hora» de cada día pasado abajo, el resto encima en un tono neutro. */
export function graficaMismoDia(d, ancho, alto = ancho >= 480 ? 340 : 240) {
  const m = datosMismoDia(d), completo = esCompleto(d);
  const cols = m.columnas;
  const maximo = Math.max(0, ...cols.map((c) => c.ventas ?? c.a_esta_hora), m.promedio ?? 0, m.estimacion ?? 0);
  if (maximo === 0) return `<div class="vacio">Sin ventas este ${escapar(nombreDia(d.dia_semana))} ni los ${escapar(nombreDia(d.dia_semana, true))} anteriores.</div>`;
  const { pw, ph, y, rejilla, ml, mt } = marco(ancho, alto, maximo);
  const slot = pw / cols.length, w = Math.min(38, slot * 0.62), base = y(0);
  const paso = Math.max(1, Math.ceil(46 / slot));
  const cuerpo = cols.map((c, i) => {
    const x = ml + i * slot + (slot - w) / 2, cx = ml + i * slot + slot / 2;
    let barras = '';
    if (c.actual) {
      if (m.estimacion != null && m.estimacion > c.a_esta_hora) {
        barras += `<rect class="dia-estimado" x="${x.toFixed(1)}" y="${y(m.estimacion).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(1, y(c.a_esta_hora) - y(m.estimacion) - 2).toFixed(1)}" rx="3"/>`;
      }
      barras += columna(x, w, y(c.a_esta_hora), base, 'fill:var(--serie-2)');
    } else if (!c.cuenta) {
      barras += `<text class="dia-sin" x="${cx.toFixed(1)}" y="${(base - 6).toFixed(1)}" text-anchor="middle">⊘</text>`;
    } else {
      const resto = completo ? 0 : Math.max(0, c.ventas - c.a_esta_hora);
      if (resto > 0) {
        barras += c.a_esta_hora > 0 ? `<rect x="${x.toFixed(1)}" y="${y(c.a_esta_hora).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(0.5, base - y(c.a_esta_hora)).toFixed(1)}" style="fill:var(--serie-1)"/>` : '';
        barras += columna(x, w, y(c.ventas), y(c.a_esta_hora) - (c.a_esta_hora > 0 ? 2 : 0), 'fill:var(--dia-resto)');
      } else barras += columna(x, w, y(c.a_esta_hora), base, 'fill:var(--serie-1)');
    }
    const lineas = [c.titulo];
    if (c.actual) {
      lineas.push(`${pesos(c.a_esta_hora)}${completo ? '' : ` ${textoCorte(d)}`}`, cuenta(c.tickets, 'ticket', 'tickets'));
      if (m.estimacion != null) lineas.push(`Cierre estimado: ${pesos(m.estimacion)} (estimación)`);
    } else if (!c.cuenta) lineas.push('Sin ventas', 'No cuenta para el promedio');
    else if (completo) lineas.push(pesos(c.ventas), cuenta(c.tickets, 'ticket', 'tickets'));
    else lineas.push(`${pesos(c.a_esta_hora)} ${textoCorte(d)}`, `Día completo: ${pesos(c.ventas)}`, cuenta(c.tickets, 'ticket del día', 'tickets del día'));
    if (m.promedio != null) lineas.push(`${completo ? 'Promedio' : 'Promedio a esta hora'}: ${pesos(m.promedio)}`);
    const etiqueta = (cols.length - 1 - i) % paso === 0
      ? `<text class="marca${c.actual ? ' dia-actual' : ''}" x="${cx.toFixed(1)}" y="${alto - 8}" text-anchor="middle">${escapar(c.etiqueta)}</text>` : '';
    return `<g class="col">${barras}${etiqueta}${hit(ml + i * slot, mt, slot, ph, lineas)}</g>`;
  }).join('');
  // Etiquetas directas solo en la columna del día: lo que lleva (sobre su columna) y, encima del contorno, la estimación.
  const ultima = cols.at(-1), xu = Math.min(ml + (cols.length - 0.5) * slot, ancho - 34);
  const conEstimacion = m.estimacion != null && m.estimacion > ultima.a_esta_hora;
  const valor = (ultima.a_esta_hora > 0
    ? `<text class="valor-max" x="${xu.toFixed(1)}" y="${(y(ultima.a_esta_hora) - 6).toFixed(1)}" text-anchor="middle">${escapar(pesosEje(ultima.a_esta_hora))}</text>` : '')
    + (conEstimacion && y(ultima.a_esta_hora) - y(m.estimacion) > 30
      ? `<text class="dia-estimado-txt" x="${xu.toFixed(1)}" y="${(y(m.estimacion) - 6).toFixed(1)}" text-anchor="middle">${escapar(`≈ ${pesosEje(m.estimacion)}`)}</text>` : '');
  const promedio = m.promedio != null
    ? `<line class="dia-promedio" x1="${ml}" x2="${(ml + pw).toFixed(1)}" y1="${y(m.promedio).toFixed(1)}" y2="${y(m.promedio).toFixed(1)}"/>` : '';
  const desc = `${tituloMismoDia(d)}: ${cols.length - 1} ${nombreDia(d.dia_semana, true)} anteriores y ${d.es_hoy ? 'hoy' : 'el día elegido'}, ventas netas ${textoCorte(d)}`;
  return `<svg class="svg-grafica" width="${ancho}" height="${alto}" viewBox="0 0 ${ancho} ${alto}" role="group" aria-label="${escapar(desc)}">${rejilla}${cuerpo}${promedio}${valor}</svg>`;
}

/** La tabla de «Ver tabla» (y del CSV): el día y cada día pasado, con y sin el corte, y el promedio. */
export function tablaMismoDia(d) {
  const completo = esCompleto(d), plural = nombreDia(d.dia_semana, true), p = d.promedio;
  const fila = (nombre, aHora, ventas, tickets, cuentaTxt) => (completo ? [nombre, ventas, tickets, cuentaTxt] : [nombre, aHora, ventas, tickets, cuentaTxt]);
  const filas = [
    fila(d.es_hoy ? `Hoy (${diaCorto(d.fecha)} ${d.fecha.slice(0, 4)})` : `${diaCorto(d.fecha)} ${d.fecha.slice(0, 4)}`, pesos(d.dia.ventas), d.es_hoy ? '—' : pesos(d.dia.ventas), n0(d.dia.tickets), 'Es el día que se ve'),
    ...d.pasados.map((x) => fila(`${diaCorto(x.fecha)} ${x.fecha.slice(0, 4)}`, x.cuenta ? pesos(x.a_esta_hora) : '—', pesos(x.ventas), n0(x.tickets),
      x.cuenta ? 'Sí' : 'No: sin ventas')),
    fila(`Promedio (${cuenta(p.dias_validos, nombreDia(d.dia_semana), plural)} con ventas)`, p.dias_validos ? pesos(p.a_esta_hora) : '—', p.dias_validos ? pesos(p.ventas) : '—',
      p.dias_validos ? n0(p.tickets) : '—', ''),
  ];
  const corte = textoCorte(d);
  return completo
    ? tabla(['Día', 'Ventas netas', 'Tickets', 'Cuenta para el promedio'], filas, [1, 2])
    : tabla(['Día', `Ventas ${corte}`, 'Ventas del día completo', 'Tickets del día', 'Cuenta para el promedio'], filas, [1, 2, 3]);
}

export function notaMismoDia(d) {
  const plural = nombreDia(d.dia_semana, true);
  const sin = d.pasados.filter((p) => !p.cuenta);
  const partes = [
    esCompleto(d)
      ? `Cada columna es la venta neta del día completo. La línea punteada es el promedio de los ${plural} con ventas.`
      : `La parte de abajo de cada ${nombreDia(d.dia_semana)} pasado es lo que llevaba ${textoCorte(d)}, lo que se compara con hoy; encima, lo que vendió el resto del día. La línea punteada es el promedio a esta hora.`,
    sin.length ? `⊘ ${sin.map((p) => diaCorto(p.fecha)).join(', ')}: sin ventas, no cuenta para el promedio (la tienda estuvo cerrada o aún no abría).` : '',
    d.es_hoy && d.proyeccion_dia != null ? 'El contorno punteado sobre hoy es el cierre estimado: una estimación, no una venta.' : '',
    d.es_hoy && d.proyeccion_dia == null && d.promedio.dias_validos > 0 ? `${ESTIMACION_DIA_PENDIENTE}.` : '',
  ];
  return partes.filter(Boolean).join(' ');
}

/* ---------- 3. ritmo por hora ---------- */

/** Las horas que se dibujan: de la primera a la última con ventas en cualquiera de las series (y la hora del corte); sin ventas, de 9 a 21. */
export function rangoHoras(d) {
  const s = haceUnaSemana(d);
  const series = [d.dia.por_hora, d.promedio.por_hora, ...(s?.cuenta ? [s.por_hora] : [])];
  const con = [];
  for (let h = 0; h < 24; h++) if (series.some((x) => (x?.[h] ?? 0) > 0)) con.push(h);
  let desde = con.length ? con[0] : 9, hasta = con.length ? con.at(-1) : 21;
  if (!esCompleto(d)) { const h = Math.min(23, Math.floor(horaCorte(d))); desde = Math.min(desde, h); hasta = Math.max(hasta, h); }
  return { desde, hasta };
}

/**
 * El acumulado por hora: un valor por cada hora en punto de `desde` a `hasta + 1` (lo vendido ANTES de esa hora). El de hoy se corta en el
 * corte: las horas en punto después del corte son null (no hay dato, no es cero) y `puntoCorte` trae el último punto, con todo lo vendido
 * (lo mismo que la tarjeta). `porHora` es la venta de cada hora; la de hoy es null después del corte.
 *
 * Con el corte en punto («14:00») ya pudo venderse algo en ese minuto: la tarjeta lo cuenta, así que la hora del corte va como hora en
 * curso (un minuto adentro) y lo de ese minuto sale en la línea, en su columna y en la tabla.
 */
export function datosRitmo(d) {
  const { desde, hasta } = rangoHoras(d);
  const completo = esCompleto(d), s = haceUnaSemana(d);
  const corte = completo ? horaCorte(d) : Math.max(horaCorte(d), Math.floor(horaCorte(d)) + 1 / 60);
  const horas = Array.from({ length: hasta - desde + 1 }, (_, i) => desde + i);
  const limites = [...horas, hasta + 1];
  const acumulado = (arr) => {
    let suma = 0;
    for (let h = 0; h < desde; h++) suma += arr[h] ?? 0;
    return limites.map((b, i) => (i === 0 ? suma : (suma += arr[b - 1] ?? 0)));
  };
  const total = d.dia.por_hora.reduce((a, v) => a + (v ?? 0), 0);
  const hoy = acumulado(d.dia.por_hora).map((v, i) => (limites[i] <= corte ? v : null));
  return {
    desde, hasta, horas, limites, corte,
    hoy, promedio: acumulado(d.promedio.por_hora), semana: s?.cuenta ? acumulado(s.por_hora) : null,
    puntoCorte: !completo && corte > desde && corte < hasta + 1 ? { x: corte, v: total } : null,
    porHora: {
      hoy: horas.map((h) => (h < corte ? d.dia.por_hora[h] ?? 0 : null)),
      promedio: horas.map((h) => d.promedio.por_hora[h] ?? 0),
      semana: s?.cuenta ? horas.map((h) => s.por_hora[h] ?? 0) : null,
    },
  };
}

export function leyendaRitmo(d) {
  const s = haceUnaSemana(d), plural = nombreDia(d.dia_semana, true);
  return leyendaDia([
    { tipo: 'linea', color: 'var(--serie-2)', texto: d.es_hoy ? 'Hoy' : etiquetaDia(d) },
    ...(d.promedio.dias_validos ? [{ tipo: 'linea', color: 'var(--serie-1)', texto: `Promedio de ${cuenta(d.promedio.dias_validos, nombreDia(d.dia_semana), plural)}` }] : []),
    ...(s?.cuenta ? [{ tipo: 'punteada', color: 'var(--tinta-2)', texto: `Hace una semana (${diaCorto(s.fecha)})` }] : []),
  ]);
}

const trazo = (pts, clase) => (pts.length > 1 ? `<path class="${clase}" d="M${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' L')}"/>` : '');

/** Acumulado del día por hora contra el promedio y contra hace una semana: tres líneas sobre una sola escala; la de hoy termina en el corte. */
export function graficaRitmo(d, ancho, alto = 230) {
  const r = datosRitmo(d);
  const todos = [...r.hoy, ...r.promedio, ...(r.semana ?? []), r.puntoCorte?.v ?? 0].filter((v) => v != null);
  const maximo = Math.max(0, ...todos);
  if (maximo === 0) return `<div class="vacio">Sin ventas ${d.es_hoy ? 'todavía hoy' : 'ese día'} ni a esas horas los ${escapar(nombreDia(d.dia_semana, true))} anteriores.</div>`;
  const { pw, ph, y, rejilla, ml, mt } = marco(ancho, alto, maximo);
  const span = r.hasta + 1 - r.desde, paso1 = pw / span;
  const x = (h) => ml + ((h - r.desde) / span) * pw;
  const cada = Math.max(1, Math.ceil(40 / paso1));
  const ejeX = r.limites.map((b, i) => (i % cada === 0 ? `<text class="marca" x="${x(b).toFixed(1)}" y="${alto - 8}" text-anchor="middle">${b}</text>` : '')).join('');
  const puntos = (vals) => r.limites.map((b, i) => (vals[i] == null ? null : [x(b), y(vals[i])])).filter(Boolean);
  const hoy = puntos(r.hoy);
  if (r.puntoCorte) hoy.push([x(r.puntoCorte.x), y(r.puntoCorte.v)]);
  const fin = hoy.at(-1);
  const completo = esCompleto(d);
  const ahora = !completo && r.corte >= r.desde && r.corte <= r.hasta + 1
    ? `<line class="dia-ahora" x1="${x(r.corte).toFixed(1)}" x2="${x(r.corte).toFixed(1)}" y1="${mt}" y2="${(mt + ph).toFixed(1)}"/>
      <text class="dia-ahora-txt" x="${x(r.corte).toFixed(1)}" y="${mt - 5}" text-anchor="${x(r.corte) > ancho - 60 ? 'end' : 'middle'}">${escapar(d.corte)}</text>` : '';
  const totalHoy = r.puntoCorte ? r.puntoCorte.v : r.hoy.filter((v) => v != null).at(-1) ?? 0;
  // La cifra de hoy va donde no la cruzan las otras líneas: arriba a la izquierda si va por encima del promedio (las líneas suben a la derecha), abajo a la derecha si va por debajo.
  const arriba = totalHoy >= (completo ? d.promedio.ventas : d.promedio.a_esta_hora);
  const izquierda = fin && (arriba ? fin[0] - ml > 60 : fin[0] > ancho - 110);
  const pegada = arriba && fin && fin[1] - 10 < mt + 14;   // hasta arriba: a su lado, para no chocar con la hora del corte
  const etiquetaFin = fin && totalHoy > 0
    ? `<text class="dia-fin-txt" x="${(izquierda ? fin[0] - (pegada ? 10 : 8) : fin[0] + 8).toFixed(1)}" y="${(pegada ? fin[1] + 4 : arriba ? fin[1] - 10 : Math.min(fin[1] + 18, mt + ph - 4)).toFixed(1)}" text-anchor="${izquierda ? 'end' : 'start'}">${escapar(pesosEje(totalHoy))}</text>` : '';
  const zonas = r.limites.slice(1).map((b, j) => {
    const i = j + 1;
    const lineas = [`Hasta las ${textoHora(b)}`];
    lineas.push(r.hoy[i] != null ? `${d.es_hoy ? 'Hoy' : etiquetaDia(d)}: ${pesos(r.hoy[i])}` : `${d.es_hoy ? 'Hoy' : etiquetaDia(d)}: aún no${r.puntoCorte && b > r.corte && b - 1 < r.corte ? ` (a las ${d.corte}: ${pesos(r.puntoCorte.v)})` : ''}`);
    if (d.promedio.dias_validos) lineas.push(`Promedio: ${pesos(r.promedio[i])}`);
    if (r.semana) lineas.push(`Hace una semana: ${pesos(r.semana[i])}`);
    return hit(x(b) - paso1 / 2, mt, paso1, ph, lineas);
  }).join('');
  const desc = `Ventas acumuladas por hora ${d.es_hoy ? `de hoy hasta las ${d.corte}` : 'del día'}, contra el promedio${r.semana ? ' y contra hace una semana' : ''}`;
  return `<svg class="svg-grafica" width="${ancho}" height="${alto}" viewBox="0 0 ${ancho} ${alto}" role="group" aria-label="${escapar(desc)}">
    ${rejilla}${ejeX}${ahora}
    ${d.promedio.dias_validos ? trazo(puntos(r.promedio), 'dia-l-prom') : ''}${r.semana ? trazo(puntos(r.semana), 'dia-l-semana') : ''}${trazo(hoy, 'dia-l-hoy')}
    ${fin ? `<circle class="dia-fin" cx="${fin[0].toFixed(1)}" cy="${fin[1].toFixed(1)}" r="4"/>` : ''}${etiquetaFin}${zonas}</svg>`;
}

/** La venta de cada hora: hoy contra el promedio, columna junto a columna. La hora en curso va atenuada (aún no termina). */
export function graficaHoras(d, ancho, alto = 170) {
  const r = datosRitmo(d);
  const maximo = Math.max(0, ...r.porHora.hoy.map((v) => v ?? 0), ...r.porHora.promedio);
  if (maximo === 0) return '';
  const { pw, ph, y, rejilla, ml, mt } = marco(ancho, alto, maximo);
  const slot = pw / r.horas.length, grupo = Math.min(slot * 0.78, 30), w = Math.max(2, (grupo - 2) / 2), base = y(0);
  const cada = Math.max(1, Math.ceil(30 / slot));
  const hayProm = d.promedio.dias_validos > 0;
  const cuerpo = r.horas.map((h, i) => {
    const x0 = ml + i * slot + (slot - grupo) / 2;
    const vHoy = r.porHora.hoy[i], vProm = r.porHora.promedio[i];
    const enCurso = !esCompleto(d) && h === Math.floor(r.corte);
    const barras = (vHoy ? columna(x0, w, y(vHoy), base, 'fill:var(--serie-2)', enCurso ? 'dia-en-curso' : '') : '')
      + (hayProm && vProm ? columna(x0 + w + 2, w, y(vProm), base, 'fill:var(--serie-1)') : '');
    const lineas = [rangoHora(h),
      vHoy == null ? `${d.es_hoy ? 'Hoy' : etiquetaDia(d)}: aún no` : `${d.es_hoy ? 'Hoy' : etiquetaDia(d)}: ${pesos(vHoy)}${enCurso ? ` (hasta las ${d.corte}, la hora va en curso)` : ''}`,
      ...(hayProm ? [`Promedio: ${pesos(vProm)}`] : []), ...(r.porHora.semana ? [`Hace una semana: ${pesos(r.porHora.semana[i])}`] : [])];
    const etq = (i % cada === 0) ? `<text class="marca" x="${(ml + i * slot + slot / 2).toFixed(1)}" y="${alto - 8}" text-anchor="middle">${h}</text>` : '';
    return `<g class="col">${barras}${etq}${hit(ml + i * slot, mt, slot, ph, lineas)}</g>`;
  }).join('');
  return `<svg class="svg-grafica" width="${ancho}" height="${alto}" viewBox="0 0 ${ancho} ${alto}" role="group" aria-label="${escapar(`Venta de cada hora, ${d.es_hoy ? 'hoy' : 'el día'} contra el promedio`)}">${rejilla}${cuerpo}</svg>`;
}

export function tablaRitmo(d) {
  const r = datosRitmo(d), hayProm = d.promedio.dias_validos > 0;
  const quien = d.es_hoy ? 'Hoy' : etiquetaDia(d);
  const enc = ['Hora', quien, ...(hayProm ? ['Promedio'] : []), ...(r.semana ? ['Hace una semana'] : []),
    `${quien}, acumulado`, ...(hayProm ? ['Promedio, acumulado'] : []), ...(r.semana ? ['Hace una semana, acumulado'] : [])];
  const filas = r.horas.map((h, i) => [rangoHora(h),
    r.porHora.hoy[i] == null ? '—' : pesos(r.porHora.hoy[i]), ...(hayProm ? [pesos(r.porHora.promedio[i])] : []), ...(r.semana ? [pesos(r.porHora.semana[i])] : []),
    r.hoy[i + 1] == null ? (h < r.corte ? pesos(r.puntoCorte?.v ?? 0) : '—') : pesos(r.hoy[i + 1]),
    ...(hayProm ? [pesos(r.promedio[i + 1])] : []), ...(r.semana ? [pesos(r.semana[i + 1])] : [])]);
  return tabla(enc, filas, enc.map((_, i) => i).slice(1));
}

/** Una frase con la lectura: cuánto lleva contra el promedio a esta hora y contra la misma hora de hace una semana. */
export function lecturaRitmo(d) {
  const p = d.promedio, s = haceUnaSemana(d), completo = esCompleto(d);
  const actual = d.dia.ventas, prom = completo ? p.ventas : p.a_esta_hora;
  const partes = [];
  const quien = d.es_hoy ? `Hoy, ${textoCorte(d)},` : `${etiquetaDia(d)},`;
  if (!p.dias_validos) partes.push(`${quien} ${pesos(actual)}. Sin ${nombreDia(d.dia_semana, true)} anteriores con ventas para comparar.`);
  else {
    const c = cambioKpi(actual, prom);
    partes.push(c ? `${quien} ${pesos(actual)}: ${c.flecha} ${c.texto} contra el promedio${completo ? '' : ' a esta hora'} (${pesos(prom)}).` : `${quien} ${pesos(actual)}; el promedio${completo ? '' : ' a esta hora'} es $0.00.`);
  }
  if (s?.cuenta) {
    const sv = completo ? s.ventas : s.a_esta_hora, c = cambioKpi(actual, sv);
    if (c) partes.push(`Hace una semana ${completo ? 'vendió' : 'llevaba'} ${pesos(sv)} (${c.flecha} ${c.texto}).`);
  }
  return partes.join(' ');
}

/* ---------- 4. por sucursal ---------- */

/** El cambio de una tienda contra su propio promedio a esta hora: { texto, tono } (el chip). Una tienda sin días con ventas lo dice. */
export function cambioSucursal(t, d) {
  if (!t.dias_validos) return { texto: `Sin ${nombreDia(d.dia_semana, true)} anteriores con ventas`, tono: 'neu' };
  const c = cambioKpi(t.ventas, t.a_esta_hora_prom);
  return c ? { texto: `${c.flecha} ${c.texto}`, tono: c.tono } : { texto: esCompleto(d) ? 'Sin base: su promedio es $0.00' : 'Sin base: a esta hora aún no vendía', tono: 'neu' };
}

export function sucursalesHtml(d) {
  const lista = d.tiendas ?? [];
  if (!lista.length) return '<div class="vacio">Sin tiendas que comparar.</div>';
  const completo = esCompleto(d), plural = nombreDia(d.dia_semana, true);
  const maximo = Math.max(1, ...lista.flatMap((t) => [t.ventas, t.a_esta_hora_prom]));
  const ancho = (v) => (v > 0 ? Math.max(0.6, (v * 100) / maximo) : 0).toFixed(2);
  const leyenda = leyendaDia([{ tipo: 'caja', color: 'var(--serie-2)', texto: d.es_hoy ? `Hoy, ${textoCorte(d)}` : etiquetaDia(d) },
    { tipo: 'caja', color: 'var(--serie-1)', texto: completo ? 'Su promedio del día' : 'Su promedio a esta hora' }]);
  return `${leyenda}<ul class="dia-suc">${lista.map((t) => {
    const c = cambioSucursal(t, d);
    const tip = [t.nombre, `${d.es_hoy ? 'Hoy' : etiquetaDia(d)}: ${pesos(t.ventas)} · ${cuenta(t.tickets, 'ticket', 'tickets')}`,
      t.dias_validos ? `Promedio ${completo ? 'del día' : 'a esta hora'}: ${pesos(t.a_esta_hora_prom)} (${cuenta(t.dias_validos, nombreDia(d.dia_semana), plural)} con ventas)` : `Sin ${plural} anteriores con ventas`,
      `Hace una semana: ${pesos(t.hace_una_semana)}`,
      ...(d.es_hoy ? [`Cierre: ${textoCierreDia(t.proyeccion_dia, t.dias_validos)}`] : [])].join('\n');
    return `<li class="dia-suc-fila" data-tip="${escapar(tip)}">
      <span class="dia-suc-nombre">${escapar(t.nombre)}</span>
      <span class="dia-suc-barras" aria-hidden="true"><span class="pista"><i class="hoy" style="width:${ancho(t.ventas)}%"></i></span><span class="pista"><i class="prom" style="width:${ancho(t.a_esta_hora_prom)}%"></i></span></span>
      <span class="dia-suc-cifras"><b>${escapar(pesos(t.ventas))}</b> <span class="chip ${c.tono}">${escapar(c.texto)}</span>
        <small>${t.dias_validos ? `promedio ${escapar(pesos(t.a_esta_hora_prom))}` : 'sin promedio'}${t.proyeccion_dia != null ? ` · cierre estimado ${escapar(pesos(t.proyeccion_dia))}` : d.es_hoy && t.dias_validos ? ' · cierre estimado: cuando avance el día' : ''}</small></span>
    </li>`;
  }).join('')}</ul>`;
}

export function tablaSucursales(d) {
  const completo = esCompleto(d), plural = nombreDia(d.dia_semana, true), p = d.promedio, s = haceUnaSemana(d);
  const filas = (d.tiendas ?? []).map((t) => [t.nombre, pesos(t.ventas), n0(t.tickets), t.dias_validos ? pesos(t.a_esta_hora_prom) : '—', cambioSucursal(t, d).texto,
    pesos(t.hace_una_semana), t.dias_validos ? pesos(t.ventas_prom) : '—', ...(d.es_hoy ? [t.proyeccion_dia != null ? pesos(t.proyeccion_dia) : t.dias_validos ? 'Cuando avance el día' : '—'] : []), n0(t.dias_validos)]);
  const cTotal = p.dias_validos ? cambioKpi(d.dia.ventas, completo ? p.ventas : p.a_esta_hora) : null;
  filas.push(['Total', pesos(d.dia.ventas), n0(d.dia.tickets), p.dias_validos ? pesos(completo ? p.ventas : p.a_esta_hora) : '—', cTotal ? `${cTotal.flecha} ${cTotal.texto}` : '—',
    s ? pesos(completo ? s.ventas : s.a_esta_hora) : '—', p.dias_validos ? pesos(p.ventas) : '—', ...(d.es_hoy ? [d.proyeccion_dia != null ? pesos(d.proyeccion_dia) : p.dias_validos ? 'Cuando avance el día' : '—'] : []), n0(p.dias_validos)]);
  const enc = ['Tienda', d.es_hoy ? `Hoy, ${textoCorte(d)}` : 'Ventas netas', 'Tickets', completo ? 'Promedio del día' : 'Promedio a esta hora', 'Cambio',
    completo ? 'Hace una semana' : 'Hace una semana, a esta hora', 'Promedio del día completo', ...(d.es_hoy ? ['Cierre estimado'] : []), `${mayuscula(plural)} con ventas`];
  return tabla(enc, filas, enc.map((_, i) => i).slice(1).filter((i) => i !== 4));
}

/* ---------- 5. metas de la semana por sucursal ---------- */

const nombreDe = (t) => (n) => nombreMeta(n, t.metas.length);

/** «Meta 2 lograda · faltan $X para Meta 3 ($Y por día)». Semana cerrada: «faltaron». Sin metas, null. */
export function lecturaMeta(t, semana) {
  if (!t.metas.length) return null;
  const nombre = nombreDe(t);
  const logro = t.meta_lograda ? `${nombre(t.meta_lograda)} lograda` : 'Ninguna meta lograda';
  if (!t.siguiente) return `${logro}: es la meta más alta de la semana`;
  const sig = t.siguiente;
  if (semana.dias_restantes === 0 || sig.por_dia == null) return `${logro} · faltaron ${pesos(sig.falta)} para ${nombre(sig.n)}`;
  return `${logro} · faltan ${pesos(sig.falta)} para ${nombre(sig.n)} (${pesos(sig.por_dia)} por día)`;
}

/** La meta a la que llegaría la proyección (la última con valor <= proyección), o null si no llega a Meta 1. */
export function metaDeProyeccion(t) {
  if (t.proyeccion == null) return null;
  const alcanzadas = t.metas.filter((m) => t.proyeccion >= m.valor);
  return alcanzadas.length ? alcanzadas.at(-1).n : 0;
}

/** El valor del ritmo de hoy sobre la barra: el mismo marcador de la caja (`ritmo_pct` de la meta que sigue), en pesos. Semana cerrada o sin meta pendiente: null. */
export const ritmoEnPesos = (t, semana) => (t.siguiente && semana.dias_restantes > 0 ? Math.round((semana.ritmo_pct * t.metas.find((m) => m.n === t.siguiente.n).valor) / 100) : null);

/** La barra de 0 a La grande de una tienda: lo vendido, la estimación de cierre, las marcas de venta mínima y de cada meta, y el ritmo de hoy. */
export function barraMeta(t, semana) {
  const nombre = nombreDe(t);
  const tope = Math.max(1, t.metas.at(-1).valor);
  const pos = (v) => acota((v * 100) / tope).toFixed(2);
  const ritmo = ritmoEnPesos(t, semana);
  const proy = t.proyeccion != null && t.proyeccion > t.ventas ? t.proyeccion : null;
  const marcas = [{ valor: t.linea, corto: 'Mín.', largo: 'Venta mínima', clase: 'minima', tip: `Venta mínima\n${pesos(t.linea)}` },
    ...t.metas.map((m) => ({ valor: m.valor, corto: m.n === t.metas.length ? 'LG' : `M${m.n}`, largo: nombre(m.n), clase: m.lograda ? 'lograda' : '',
      tip: `${nombre(m.n)}\n${pesos(m.valor)}\nBono: ${pesos(m.bono)}${m.lograda ? '\nLograda' : ''}` }))];
  const aria = [`${t.nombre}: ${pesos(t.ventas)} de ${pesos(tope)} (La grande)`, lecturaMeta(t, semana),
    ritmo != null ? `ritmo de hoy ${pesos(ritmo)}` : '', proy != null ? `cierre estimado ${pesos(proy)}` : ''].filter(Boolean).join('; ');
  return `<div class="dia-meta-barra" role="img" aria-label="${escapar(aria)}">
    <div class="pista">
      ${proy != null ? `<i class="proy" style="left:${pos(t.ventas)}%;width:${(acota((proy * 100) / tope) - acota((t.ventas * 100) / tope)).toFixed(2)}%"></i>` : ''}
      <i class="avance" style="width:${pos(t.ventas)}%"></i>
      ${marcas.map((m) => `<span class="tope-meta ${m.clase}" style="left:${pos(m.valor)}%" data-tip="${escapar(m.tip)}"></span>`).join('')}
      ${ritmo != null ? `<span class="ritmo-meta" style="left:${pos(ritmo)}%" data-tip="${escapar(`Ritmo de hoy para ${nombre(t.siguiente.n)}\n${pesos(ritmo)}\n${semana.ritmo_pct} % de la semana, igual que la caja`)}">▼</span>` : ''}
    </div>
    <div class="etiquetas" aria-hidden="true">${marcas.map((m, i) => `<span class="${m.clase}${i === marcas.length - 1 ? ' ultima' : ''}" style="left:${pos(m.valor)}%"><span class="largo">${escapar(m.largo)}</span><span class="corto">${escapar(m.corto)}</span></span>`).join('')}</div>
  </div>`;
}

/**
 * El día de la semana (1 = lunes) hasta el que va el avance: con la semana abierta es HOY (`8 - dias_restantes`), no el día elegido
 * (`semana.dia`, que puede ser un día pasado de esta misma semana); cerrada, el domingo.
 */
export const diaAvanceSemana = (semana) => (semana.dias_restantes > 0 ? 8 - semana.dias_restantes : 7);

/** Por qué una semana abierta no trae estimación: sin historia, o (con historia, o sin saberlo hasta el martes) porque apenas empieza. */
export const sinEstimacionSemana = (semana, conHistoria) => (conHistoria === false || (conHistoria === null && diaAvanceSemana(semana) > 2)
  ? 'sin estimación (no hay semanas anteriores con ventas)' : ESTIMACION_SEMANA_PENDIENTE.toLowerCase());

/**
 * ¿La tienda tiene semanas anteriores con ventas para estimar la semana? `semanas_historia` (cuántas de las semanas anteriores vendieron) lo dice:
 * 0 = no. Si la respuesta no lo trae, `alterno` (lo que se sabe por sus días: `conHistoria`).
 */
export const historiaSemana = (t, alterno = null) => (Number.isInteger(t.semanas_historia) ? t.semanas_historia > 0 : alterno);

/** ¿La tienda tiene días pasados con ventas? Con una tienda elegida es el promedio de arriba; si no, su fila de «Por sucursal». null = no se sabe. */
export function conHistoria(d, clave) {
  if (d.tienda) return d.promedio.dias_validos > 0;
  const f = Array.isArray(d.tiendas) ? d.tiendas.find((x) => x.tienda === clave) : null;
  return f ? f.dias_validos > 0 : null;
}

/**
 * Lo que se lee de cada tienda bajo su nombre: estado contra el ritmo, la meta, la bolsa y la estimación de cierre. `conHistoria`: si la
 * tienda tiene días pasados con ventas (false = abrió hace poco, no hay con qué estimar; null = no se sabe). Sin estimación y con historia,
 * es que la semana apenas empieza (el servidor no proyecta con menos del 15 % de lo que se vende en una semana).
 */
export function renglonesMeta(t, semana, conHistoria = null) {
  const nombre = nombreDe(t);
  const abierta = semana.dias_restantes > 0;
  const renglones = [];
  if (abierta && t.siguiente) renglones.push({ clase: t.por_delante ? 'bien' : 'mal', texto: t.por_delante ? '▲ Por delante del ritmo' : '▼ Por detrás del ritmo' });
  renglones.push({ clase: 'lectura', texto: lecturaMeta(t, semana) });
  const primera = t.metas[0];
  renglones.push({ clase: '', texto: t.bolsa > 0 ? `Bolsa alcanzada: ${pesos(t.bolsa)}` : `Sin bono todavía: ${nombre(1)} paga ${pesos(primera.bono)}` });
  if (t.ventas < t.linea) renglones.push({ clase: '', texto: `Le faltan ${pesos(t.linea - t.ventas)} para la venta mínima (${pesos(t.linea)})` });
  if (abierta) {
    if (t.proyeccion == null) renglones.push({ clase: 'sec', texto: `Cierre de la semana: ${sinEstimacionSemana(semana, historiaSemana(t, conHistoria))}` });
    else {
      const llega = metaDeProyeccion(t);
      renglones.push({ clase: 'sec', texto: `Cierre estimado de la semana: ${pesos(t.proyeccion)} (estimación) · ${llega ? `llegaría a ${nombre(llega)}` : `no llegaría a ${nombre(1)}`}` });
    }
  }
  return renglones;
}

const rangoSemana = (lunes) => {
  const domingo = new Date(Date.parse(`${lunes}T12:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
  return `${diaCorto(lunes)} – ${diaCorto(domingo)}`;
};

/** La semana abierta va hasta hoy aunque se vea un día pasado de ella: el subtítulo cuenta desde hoy («día 4 de 7 · 4 días quedan contando hoy»). */
export function subtituloMetas(d) {
  const s = d.metas.semana;
  const estado = s.dias_restantes > 0 ? `día ${diaAvanceSemana(s)} de 7 · ${cuenta(s.dias_restantes, 'día queda', 'días quedan')} contando hoy` : 'semana cerrada';
  return `lunes a domingo, ${rangoSemana(s.lunes)} · ${estado}`;
}

/** Hasta dónde llegan las ventas de la semana: hoy a la hora del corte; o, viendo un día pasado de la semana en curso, hasta hoy y no hasta ese día. */
export function hastaCuandoSemana(d) {
  const s = d.metas.semana;
  if (s.dias_restantes === 0) return '';
  if (d.es_hoy) return `Las ventas de la semana llegan hasta las ${d.corte} de hoy.`;
  return `La semana sigue abierta: sus ventas, el ritmo y lo que falta van hasta hoy, ${nombreDia(diaAvanceSemana(s))}, no hasta el ${nombreDia(d.dia_semana)} ${diaCorto(d.fecha)} que se ve arriba.`;
}

export const NOTA_METAS = 'Para las metas no cuentan las ventas de revendedoras y sí las de FEP, igual que el bono y la caja: por eso no coinciden con las ventas netas de arriba.';

export function metasHtml(d, { nombreTienda = '' } = {}) {
  const s = d.metas.semana;
  const nota = `<p class="nota">${escapar(NOTA_METAS)}${hastaCuandoSemana(d) ? ` ${escapar(hastaCuandoSemana(d))}` : ''}</p>`;
  if (!s.configurada) {
    const ventas = s.tiendas.length ? `<table class="tabla"><thead><tr><th>Tienda</th><th class="num">Ventas de la semana</th></tr></thead><tbody>${
      s.tiendas.map((t) => `<tr><td>${escapar(t.nombre)}</td><td class="num">${escapar(pesos(t.ventas))}</td></tr>`).join('')}</tbody></table>` : '';
    return `<p class="dia-aviso">El bono semanal por tienda no está configurado (falta la fecha de inicio o la meta tope, La grande): no hay metas contra las cuales medir.
      Se configura en <a href="/cm#bonos">Centro de mando → Bonos</a>.</p>${ventas}${nota}`;
  }
  const ritmo = s.dias_restantes > 0 ? `<span><i class="dia-llave ritmo">▼</i>Ritmo de hoy: ${s.ritmo_pct} % del camino a la meta que sigue (la misma marca de la caja)</span>` : '';
  const leyenda = `<div class="leyenda-linea dia-leyenda"><span><i class="dia-llave caja" style="--c:var(--serie-1)"></i>Vendido en la semana</span>
    ${s.dias_restantes > 0 ? '<span><i class="dia-llave estimacion" style="--c:var(--serie-1)"></i>Cierre estimado</span>' : ''}<span><i class="dia-llave tope"></i>Venta mínima (Mín.) y metas: M1, M2, M3 y LG, La grande</span>${ritmo}</div>`;
  const tarjetas = s.tiendas.map((t) => {
    const cabeza = `<div class="dia-meta-cab"><h5>${escapar(t.nombre)}</h5><span class="dia-meta-ventas">${escapar(pesos(t.ventas))}</span></div>`;
    if (!t.metas.length) {
      return `<div class="dia-meta">${cabeza}<p class="nota" style="margin:0">Sin venta mínima configurada para ${escapar(t.nombre)}: no hay metas. Se configura en <a href="/cm#bonos">Centro de mando → Bonos</a>.</p></div>`;
    }
    return `<div class="dia-meta">${cabeza}${barraMeta(t, s)}
      <ul class="dia-meta-txt">${renglonesMeta(t, s, conHistoria(d, t.tienda)).map((r) => `<li class="${r.clase}">${escapar(r.texto)}</li>`).join('')}</ul></div>`;
  }).join('');
  const sola = nombreTienda && s.tiendas.length === 1;
  return `${leyenda}<div class="dia-metas${sola ? ' una' : ''}">${tarjetas}</div>${nota}`;
}

export function tablaMetas(d) {
  const s = d.metas.semana;
  if (!s.configurada) return '';
  const filas = s.tiendas.filter((t) => t.metas.length).map((t) => {
    const nombre = nombreDe(t), v = (n) => t.metas.find((m) => m.n === n);
    return [t.nombre, pesos(t.ventas), pesos(t.linea), ...[1, 2, 3, 4].map((n) => (v(n) ? pesos(v(n).valor) : '—')),
      t.meta_lograda ? nombre(t.meta_lograda) : 'Ninguna', pesos(t.bolsa),
      t.siguiente ? nombre(t.siguiente.n) : '—', t.siguiente ? pesos(t.siguiente.falta) : '—', t.siguiente?.por_dia != null ? pesos(t.siguiente.por_dia) : '—',
      ritmoEnPesos(t, s) == null ? '—' : pesos(ritmoEnPesos(t, s)), s.dias_restantes > 0 ? (t.por_delante ? 'Por delante' : 'Por detrás') : '—',
      t.proyeccion != null ? pesos(t.proyeccion) : s.dias_restantes > 0 ? mayuscula(sinEstimacionSemana(s, historiaSemana(t, conHistoria(d, t.tienda)))) : '—'];
  });
  return tabla(['Tienda', 'Ventas de la semana', 'Venta mínima', 'Meta 1', 'Meta 2', 'Meta 3', 'La grande', 'Meta lograda', 'Bolsa', 'Siguiente meta', 'Falta', 'Por día', 'Ritmo de hoy', 'Contra el ritmo', 'Cierre estimado'],
    filas, [1, 2, 3, 4, 5, 6, 8, 10, 11, 12, 14]);
}

/* ---------- meta del mes por tienda ---------- */

const nombreMes = (mes) => new Date(`${mes}-15T12:00:00`).toLocaleDateString('es-MX', { month: 'long' });

export function metaMesHtml(d) {
  const m = d.metas.mes;
  if (!m.tiendas.length) return '<div class="vacio">Sin tiendas.</div>';
  return `<ul class="dia-mes">${m.tiendas.map((t) => {
    if (!(t.meta > 0)) {
      return `<li><div class="dia-meta-cab"><h5>${escapar(t.nombre)}</h5><span class="dia-meta-ventas">${escapar(pesos(t.ventas))}</span></div>
        <p class="nota" style="margin:2px 0 0">Sin meta del mes. Se fija en <a href="/cm">Centro de mando</a> → Precios, Dólar y Meta → «${escapar(textoMetaTienda(t.nombre))}».</p></li>`;
    }
    return `<li><div class="dia-meta-cab"><h5>${escapar(t.nombre)}</h5><span class="dia-meta-ventas">${escapar(pct1(t.avance_pct))} <small>de ${escapar(pesos(t.meta))}</small></span></div>
      <div class="avance" role="img" aria-label="${escapar(`Avance de la meta de ${nombreMes(m.mes)} de ${t.nombre}: ${pct1(t.avance_pct)}`)}"><i style="width:${acota(t.avance_pct)}%"></i></div>
      <p class="nota" style="margin:4px 0 0">${escapar(`${pesos(t.ventas)} vendidos en ${nombreMes(m.mes)}${t.proyeccion != null ? ` · cierre estimado ${pesos(t.proyeccion)} (estimación, como en Resumen)` : ''}`)}</p></li>`;
  }).join('')}</ul>
  <p class="nota">La meta del mes se mide con las ventas netas de Resumen (con revendedoras), no con la regla del bono.</p>`;
}

export function tablaMetaMes(d) {
  const m = d.metas.mes;
  return tabla(['Tienda', `Ventas de ${nombreMes(m.mes)}`, 'Meta del mes', 'Avance', 'Cierre estimado'],
    m.tiendas.map((t) => [t.nombre, pesos(t.ventas), t.meta > 0 ? pesos(t.meta) : 'Sin meta', t.meta > 0 ? pct1(t.avance_pct) : '—', t.proyeccion == null ? '—' : pesos(t.proyeccion)]), [1, 2, 3, 4]);
}

/* ---------- la vista ---------- */

function panel(id, titulo, sub, cuerpo, tablaHtml, nota = '') {
  return `<article class="panel" id="${id}"><header><h4>${escapar(titulo)}${sub ? ` <span class="subtitulo">${escapar(sub)}</span>` : ''}</h4>${tablaHtml ? '<button type="button" class="alterna">Ver tabla</button>' : ''}</header>
    <div class="${tablaHtml ? 'vista-grafica' : ''}">${cuerpo}</div>${tablaHtml ? `<div class="vista-tabla">${tablaHtml}</div>` : ''}${nota ? `<p class="nota">${nota}</p>` : ''}</article>`;
}

/**
 * Todo el HTML de la vista; las gráficas SVG van en huecos `data-grafica` que `montarDia` llena al conocer su ancho. `nombreTienda`: la
 * tienda elegida arriba (vacío = todas); `actualizado`: la hora de la respuesta, ya escrita.
 */
export function vistaDia(d, { nombreTienda = '', actualizado = '' } = {}) {
  const plural = nombreDia(d.dia_semana, true);
  const mes = nombreMes(d.metas.mes.mes);
  const conTiendas = !d.tienda && Array.isArray(d.tiendas) && d.tiendas.length > 0;
  const nombre = nombreTienda || (d.tienda ? d.metas.semana.tiendas[0]?.nombre ?? '' : '');
  return `
    <p class="nota dia-contexto">${escapar(textoContexto(d, { nombreTienda: nombre, actualizado }))}</p>
    <div class="tarjetas" id="dia-kpis">${tarjetasDiaHtml(tarjetasDia(d))}</div>
    <div class="malla iguales">
      ${panel('dia-mismo', tituloMismoDia(d), `ventas netas, ${d.pasados.length} semanas`, `${leyendaMismoDia(d)}<div data-grafica="mismo"></div>`, tablaMismoDia(d), escapar(notaMismoDia(d)))}
      ${panel('dia-ritmo', 'Ritmo por hora', 'hora de la tienda', `<p class="dia-lectura">${escapar(lecturaRitmo(d))}</p>${leyendaRitmo(d)}<div data-grafica="ritmo"></div>
        <p class="nota dia-sub">Venta de cada hora</p><div data-grafica="horas"></div>`, tablaRitmo(d),
        escapar(`Arriba, lo acumulado hasta cada hora en punto; abajo, lo que se vendió en cada hora.${d.es_hoy ? ` La línea de hoy termina a las ${d.corte}; la columna de la hora en curso va atenuada porque aún no termina.` : ''} El promedio es de los ${plural} con ventas.`))}
    </div>
    ${conTiendas ? panel('dia-tiendas', 'Por sucursal', d.es_hoy ? `hoy contra su promedio a esta hora` : `contra el promedio de sus ${plural}`, sucursalesHtml(d), tablaSucursales(d),
      escapar(`Cada tienda contra su propia historia: una tienda que abrió hace poco no tiene promedio de los días en que aún no abría. Mercado Libre no es de ninguna tienda y no entra.`)) : ''}
    ${panel('dia-metas', d.tienda ? 'Metas de la semana' : 'Metas de la semana por sucursal', subtituloMetas(d), metasHtml(d, { nombreTienda: nombre }), tablaMetas(d))}
    ${panel('dia-mes', d.tienda ? `Meta de ${mes}` : `Meta de ${mes} por sucursal`, 'ventas netas del mes', metaMesHtml(d), tablaMetaMes(d))}`;
}

/** Las gráficas SVG del ancho que hay. */
export function graficaDe(clave, d, ancho) {
  if (clave === 'mismo') return graficaMismoDia(d, ancho);
  if (clave === 'ritmo') return graficaRitmo(d, ancho);
  if (clave === 'horas') return graficaHoras(d, ancho);
  return '';
}

/* ---------- lo que el refresco conserva: los paneles en «Ver tabla» y dónde estaba el foco ---------- */

const ENFOCABLES = 'a[href], button, input, select, textarea, [tabindex]';

/** Lo que se ve de cada panel antes de volver a pintar: cuáles están en tabla (y cuánto se desplazó su tabla) y el elemento con el foco. */
export function estadoVista(raiz, activo = raiz.ownerDocument?.activeElement) {
  const tablas = [...raiz.querySelectorAll('.panel.en-tabla[id]')].map((p) => {
    const v = p.querySelector('.vista-tabla');
    return { id: p.id, arriba: v?.scrollTop ?? 0, izquierda: v?.scrollLeft ?? 0 };
  });
  let foco = null;
  const panel = activo && activo !== raiz && raiz.contains(activo) ? activo.closest('[id]') : null;
  if (panel && raiz.contains(panel)) {
    const grafica = activo.closest('[data-grafica]')?.dataset.grafica ?? '';
    const caja = grafica ? activo.closest('[data-grafica]') : panel;
    foco = { panel: panel.id, grafica, csv: activo.matches('.csv-panel'),
      indice: [...caja.querySelectorAll(ENFOCABLES)].filter((x) => !x.matches('.csv-panel')).indexOf(activo) };
  }
  return { tablas, foco };
}

/** Vuelve a poner los paneles en tabla y el foco donde estaba, sin mover la página. El botón «CSV» se agrega después (reportes.html): se espera. */
export function restaurarVista(raiz, { tablas = [], foco = null } = {}) {
  for (const t of tablas) {
    const p = raiz.querySelector(`#${CSS.escape(t.id)}`);
    if (!p) continue;
    p.classList.add('en-tabla');
    const boton = p.querySelector('header .alterna');
    if (boton) boton.textContent = 'Ver gráfica';
    const v = p.querySelector('.vista-tabla');
    if (v) { v.scrollTop = t.arriba; v.scrollLeft = t.izquierda; }
  }
  if (!foco) return;
  const panel = raiz.querySelector(`#${CSS.escape(foco.panel)}`);
  if (!panel) return;
  const enfocar = (el) => {
    const grupo = el.closest('svg.svg-grafica');   // dentro de una gráfica, el enfocado es la parada del tabulador (graficas.js activarTeclado)
    const items = grupo ? [...grupo.querySelectorAll('[tabindex]')] : [];
    if (items.length > 1) { grupo.dataset.parada = '1'; for (const x of items) x.setAttribute('tabindex', x === el ? '0' : '-1'); }
    el.focus({ preventScroll: true });
  };
  if (foco.csv) {
    setTimeout(() => {
      const b = panel.isConnected && panel.querySelector('.csv-panel');
      const libre = !raiz.ownerDocument.activeElement || raiz.ownerDocument.activeElement === raiz.ownerDocument.body;
      if (b && libre) enfocar(b);   // si entretanto se enfocó otra cosa, no se le quita
    });
    return;
  }
  const caja = foco.grafica ? panel.querySelector(`[data-grafica="${CSS.escape(foco.grafica)}"]`) : panel;
  const lista = caja ? [...caja.querySelectorAll(ENFOCABLES)].filter((x) => !x.matches('.csv-panel')) : [];
  const el = lista[Math.min(Math.max(foco.indice, 0), lista.length - 1)] ?? panel.querySelector('header .alterna');
  if (el) enfocar(el);
}

/**
 * Pinta la vista en `raiz` y redibuja cada gráfica cuando cambia su ancho (al girar el teléfono, al volver de «Ver tabla»). Al volver a
 * pintar (el refresco de cada 5 minutos, otro día) conserva los paneles puestos en «Ver tabla» y el foco.
 */
export function montarDia(raiz, d, opciones = {}) {
  const previo = estadoVista(raiz);
  const pagina = raiz.ownerDocument?.scrollingElement, y = pagina?.scrollTop ?? 0;
  raiz.innerHTML = vistaDia(d, opciones);
  restaurarVista(raiz, { tablas: previo.tablas });   // antes de medir las gráficas: un panel en tabla no se mide
  raiz._observadores?.forEach((o) => o.disconnect());
  raiz._observadores = [...raiz.querySelectorAll('[data-grafica]')].map((el) => {
    let antes = 0;
    const pintar = () => {
      const ancho = Math.floor(el.clientWidth);
      if (!ancho || ancho === antes) return;
      antes = ancho;
      el.innerHTML = graficaDe(el.dataset.grafica, d, ancho);
    };
    pintar();
    const o = new ResizeObserver(pintar);
    o.observe(el);
    return o;
  });
  restaurarVista(raiz, { foco: previo.foco });   // con las gráficas ya dibujadas: el foco puede estar en una columna
  // Mientras se vuelve a pintar, las gráficas están un momento vacías y el anclaje de desplazamiento del navegador puede mover la página: se deja donde estaba.
  if (pagina && pagina.scrollTop !== y) pagina.scrollTop = y;
}
