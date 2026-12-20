// Resumen de /reportes (Issue #802): fechas, cubetas, ventana de comparacion, meta, hallazgos y el HTML del Resumen.
// Funciones puras (sin DOM): las usan el servidor (src/reportes-resumen.ts) y la pagina, y se prueban en
// src/reportes-resumen.test.ts. Todo el dinero va en centavos enteros; los dias son dias de la tienda (UTC-6).
import {
  escapar, pesos, pesosConSigno, cambio, flechaCambio, sumarDias, diaCorto, diaLargo, diaSemana, minigrafica, escalaNumero, pesosEje, promedioMovil,
  barrasHorizontales, apilada, tabla, textoPeriodo, columnas, leyendaSeries,
} from './graficas.js';

/* ---------- fechas ---------- */

const dos = (n) => String(n).padStart(2, '0');
const MS_DIA = 86_400_000;
/** Dias entre dos dias de la tienda, ambos inclusive. */
export const diasEntre = (desde, hasta) => Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / MS_DIA) + 1;
export const lunesDe = (dia) => sumarDias(dia, -((new Date(`${dia}T00:00:00Z`).getUTCDay() + 6) % 7));
/** Dias que tiene el mes del dia dado. */
export const diasDelMes = (dia) => new Date(Date.UTC(+dia.slice(0, 4), +dia.slice(5, 7), 0)).getUTCDate();
export const primeroDelMes = (dia) => `${dia.slice(0, 8)}01`;
export const ultimoDelMes = (dia) => `${dia.slice(0, 8)}${dos(diasDelMes(dia))}`;

/** El mismo dia del mes anterior; si ese mes no lo tiene (29 a 31), el ultimo del mes y `recortado: true`. */
export function mesAtras(dia) {
  let anio = +dia.slice(0, 4), mes = +dia.slice(5, 7) - 1;
  if (mes === 0) { anio -= 1; mes = 12; }
  const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const d = Math.min(+dia.slice(8, 10), ultimo);
  return { dia: `${anio}-${dos(mes)}-${dos(d)}`, recortado: d < +dia.slice(8, 10) };
}

/* ---------- comparacion ---------- */

export const COMPARACIONES = ['anterior', 'mes', 'ninguna'];
export const NOMBRES_COMPARACION = { anterior: 'Periodo anterior', mes: 'Mismo periodo del mes pasado', ninguna: 'Sin comparar' };

/**
 * La ventana contra la que se compara el periodo [desde, hasta] (dias de la tienda, inclusivos), o null sin comparar.
 *  - anterior: los mismos dias justo antes del periodo.
 *  - mes: el mismo rango un mes atras. Mismo largo que el periodo, y NUNCA invade el periodo ni se sale del mes pasado:
 *    · si el dia inicial existe el mes pasado, se abre ahi y, si el rango se pasara del largo (el mes pasado fue mas corto
 *      que el actual a mitad del rango), se corta en `desde + largo - 1`; si el dia final no existe (31 -> 30), se recorta
 *      al ultimo dia del mes pasado, asi que el mes entero contra el mes pasado entero es 31 dias contra 30;
 *    · si el dia inicial NO existe el mes pasado (29 a 31 en un mes que lo tiene y el pasado no), la ventana conserva el
 *      largo y termina donde termina el rango desplazado: 29-31 mar contra 26-28 feb, no contra un solo dia.
 * La cubeta i del periodo se compara con el dia i de la ventana, asi cada cubeta contra otra de igual largo.
 */
export function ventanaComparacion(desde, hasta, modo) {
  const dias = diasEntre(desde, hasta);
  if (modo === 'mes') {
    const a = mesAtras(desde), b = mesAtras(hasta);
    let inicio = a.dia, fin = b.dia;
    if (a.recortado) {
      inicio = sumarDias(fin, -(dias - 1));
      if (inicio < primeroDelMes(a.dia)) inicio = primeroDelMes(a.dia);
    } else if (diasEntre(inicio, fin) > dias) fin = sumarDias(inicio, dias - 1);
    return { desde: inicio, hasta: fin, dias: diasEntre(inicio, fin) };
  }
  if (modo === 'ninguna') return null;
  return { desde: sumarDias(desde, -dias), hasta: sumarDias(desde, -1), dias };
}

/* ---------- grano y cubetas ---------- */

export const GRANOS = ['dia', 'semana', 'mes'];

/**
 * Las cubetas de [desde, hasta]: un dia, una semana de lunes a domingo o un mes calendario. La primera y la ultima pueden
 * quedar cortadas por el periodo: llevan `parcial: true` (una semana a medias vende menos, y la grafica lo dice).
 */
export function cubetas(desde, hasta, grano) {
  const lista = [];
  for (let inicio = desde; inicio <= hasta;) {
    const unidad = grano === 'semana' ? [lunesDe(inicio), sumarDias(lunesDe(inicio), 6)]
      : grano === 'mes' ? [primeroDelMes(inicio), ultimoDelMes(inicio)] : [inicio, inicio];
    const fin = unidad[1] > hasta ? hasta : unidad[1];
    lista.push({ desde: inicio, hasta: fin, dias: diasEntre(inicio, fin), parcial: inicio !== unidad[0] || fin !== unidad[1] });
    inicio = sumarDias(fin, 1);
  }
  return lista;
}

/** Semana y mes solo se ofrecen si el periodo da al menos dos cubetas: un grano mas grueso que el periodo no dibuja una tendencia. */
export function granosPermitidos(desde, hasta) {
  return { dia: true, semana: cubetas(desde, hasta, 'semana').length >= 2, mes: cubetas(desde, hasta, 'mes').length >= 2 };
}

/** El grano que se usa: el pedido si el periodo lo permite; si no, por dia hasta 35 dias y por semana despues. */
export function granoEfectivo(pedido, desde, hasta) {
  const ok = granosPermitidos(desde, hasta);
  if (GRANOS.includes(pedido) && ok[pedido]) return pedido;
  return diasEntre(desde, hasta) <= 35 || !ok.semana ? 'dia' : 'semana';
}

const MEDIDAS = ['ventas', 'tickets', 'piezas', 'descuento', 'gastos'];

/**
 * De lo de cada dia a las cubetas del periodo, sus totales y los de la comparacion. `porDia`: Map dia -> {ventas, tickets,
 * piezas, descuento, gastos} (los dias que faltan valen cero). `ventana`: de ventanaComparacion o null. Los totales son la suma
 * de las cubetas: lo que dibuja la grafica y lo que dicen las tarjetas es lo mismo. La cubeta lleva `anterior` (null si la
 * ventana ya se acabo) con los dias que le tocaron; con `sinGastos` los gastos van en null (no se llevan por tienda).
 * `medidas` (Control y Equipo, #802) cambia las cifras que se suman por dia; por omision, las del Resumen.
 */
export function armarCubetas({ desde, hasta, grano, ventana, porDia, sinGastos = false, medidas = MEDIDAS }) {
  const ceros = () => Object.fromEntries(medidas.map((m) => [m, 0]));
  const sumarEn = (destino, fuente) => { if (fuente) for (const m of medidas) destino[m] += fuente[m] ?? 0; };
  const totales = ceros();
  const anterior = ventana ? ceros() : null;
  let indice = 0;
  const lista = cubetas(desde, hasta, grano).map((c) => {
    const fila = { ...c, ...ceros(), anterior: null };
    const previa = ventana ? { ...ceros(), dias: 0 } : null;
    for (let k = 0; k < c.dias; k++, indice++) {
      sumarEn(fila, porDia.get(sumarDias(c.desde, k)));
      if (ventana && indice < ventana.dias) { sumarEn(previa, porDia.get(sumarDias(ventana.desde, indice))); previa.dias += 1; }
    }
    if (previa && previa.dias > 0) fila.anterior = previa;
    sumarEn(totales, fila);
    if (fila.anterior) sumarEn(anterior, fila.anterior);
    if (sinGastos) { fila.gastos = null; if (fila.anterior) fila.anterior.gastos = null; }
    return fila;
  });
  if (sinGastos) { totales.gastos = null; if (anterior) anterior.gastos = null; }
  return { cubetas: lista, totales, anterior };
}

export { promedioMovil };   // el de graficas.js: lo usan Resumen (centavos enteros) y Capturas (un decimal)

/* ---------- meta del mes ---------- */

/** Las claves de config de la meta del mes (centavos, 0 = apagada): la del negocio (la usa tambien /tablero) y una por tienda (#1108). */
export const CLAVE_META = 'meta_ventas_mes';
export const claveMetaTienda = (tienda) => `${CLAVE_META}_${tienda}`;

/**
 * La meta del mes de la tienda contra lo vendido a la fecha. `acumuladoPorDia[i]` = ventas netas acumuladas al dia i+1 del mes; su
 * largo son los dias transcurridos (el ultimo dia del periodo, no hoy). Proyeccion lineal: lo acumulado entre los dias transcurridos
 * por los dias del mes; un mes ya cerrado proyecta lo que se vendio. `confiable` pide al menos 7 dias de historia.
 * Sin meta (monto null) devuelve lo acumulado y nada que comparar.
 */
export function calcularMeta({ monto, acumuladoPorDia, diasMes }) {
  const transcurridos = acumuladoPorDia.length;
  const acumulado = transcurridos ? acumuladoPorDia[transcurridos - 1] : 0;
  const cerrado = transcurridos >= diasMes;
  const proyeccion = transcurridos === 0 ? 0 : cerrado ? acumulado : Math.round((acumulado * diasMes) / transcurridos);
  const base = { dias_mes: diasMes, transcurridos, cerrado, acumulado, acumulado_por_dia: acumuladoPorDia, proyeccion, confiable: cerrado || transcurridos >= 7 };
  if (!(monto > 0)) return { ...base, monto: null, avance_pct: null, proyeccion_pct: null, brecha: null, brecha_pct: null };
  const un = (v) => Math.round(v * 10) / 10;
  return {
    ...base, monto,
    avance_pct: un((acumulado * 100) / monto), proyeccion_pct: un((proyeccion * 100) / monto),
    brecha: proyeccion - monto, brecha_pct: un(((proyeccion - monto) * 100) / monto),
  };
}

/** El ritmo de la meta por cubeta: monto / dias del mes por los dias de la cubeta. Solo si la cubeta cae entera en el mes de la meta (una semana a caballo entre dos meses no tiene un ritmo honesto). */
export function ritmoPorCubeta(lista, meta, mes) {
  if (!meta?.monto) return lista.map(() => null);
  const primero = `${mes}-01`, ultimo = ultimoDelMes(primero);
  return lista.map((c) => (c.desde < primero || c.hasta > ultimo ? null : Math.round((meta.monto * c.dias) / meta.dias_mes)));
}

/* ---------- que cambio: reglas fijas, sin texto generado ---------- */

// Umbrales: por debajo de ellos la regla calla (un hallazgo flojo es ruido). Montos en centavos.
export const UMBRALES = {
  categoriaMonto: 100_000,       // una categoria se reporta si cambio al menos $1,000 ...
  categoriaPorVentas: 0.02,      // ... y al menos 2 % de las ventas netas del periodo ...
  categoriaPct: 15,              // ... y al menos 15 % contra su propio periodo comparado
  mejorDiaMinDias: 7,            // el mejor dia solo dice algo con 7 dias o mas ...
  mejorDiaMinConVentas: 5,       // ... 5 con ventas ...
  mejorDiaVeces: 1.5,            // ... y si supera 1.5 veces el promedio diario
  mejorDiaMinTickets: 3,
  descuentoPp: 2,                // el descuento sobre bruto subio 2 puntos o mas ...
  descuentoMonto: 50_000,        // ... y suma al menos $500
  gastosPct: 20,                 // los gastos subieron 20 % o mas ...
  gastosMonto: 100_000,          // ... y al menos $1,000
  pisoViejoPct: 15,              // 9 semanas o mas en piso: al menos 15 % del valor ...
  pisoViejoMonto: 500_000,       // ... y al menos $5,000
};
export const MAX_HALLAZGOS = 4;
const un = (v) => v.toLocaleString('es-MX', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const entero = (v) => Math.round(v).toLocaleString('es-MX');

/**
 * Hasta MAX_HALLAZGOS hallazgos, los problemas primero. Cada uno: { clave, tono: 'bien'|'mal'|'neu', partes: [[texto, negrita?]..] }.
 * `d` es la respuesta de /api/reportes/resumen mas `inventario` (de /api/reportes). Sin comparacion, las reglas que comparan
 * callan. Si el periodo comparado tuvo otro largo (mes contra mes de distinto numero de dias), lo comparado se escala al
 * largo del periodo. Devuelve [] antes que un hallazgo debil.
 */
export function hallazgos(d, { nombreCategoria = (c) => c } = {}) {
  const U = UMBRALES;
  const t = d.totales;
  const hechos = {};
  const comp = d.comparacion && d.anterior && d.anterior.tickets > 0 ? d.comparacion : null;
  const factor = comp ? d.periodo.dias / comp.dias : 1;

  if (comp) {
    const cambios = d.categorias.map((c) => {
      const previo = c.anterior * factor, delta = c.total - previo;
      return { ...c, previo, delta, pct: previo > 0 ? (delta * 100) / previo : null };
    }).filter((c) => c.pct !== null && Math.abs(c.delta) >= Math.max(U.categoriaMonto, U.categoriaPorVentas * t.ventas) && Math.abs(c.pct) >= U.categoriaPct);
    const sube = cambios.filter((c) => c.delta > 0).sort((a, b) => b.delta - a.delta)[0];
    const baja = cambios.filter((c) => c.delta < 0).sort((a, b) => a.delta - b.delta)[0];
    if (sube) hechos.categoria_crece = { tono: 'bien', partes: [[nombreCategoria(sube.categoria), true], [` es la categoría que más creció: ${pesosConSigno(Math.round(sube.delta))} (+${un(sube.pct)} %) contra el periodo comparado.`]] };
    if (baja) hechos.categoria_cae = { tono: 'mal', partes: [[nombreCategoria(baja.categoria), true], [` es la categoría que más cayó: ${pesosConSigno(Math.round(baja.delta))} (−${un(Math.abs(baja.pct))} %) contra el periodo comparado.`]] };

    const pctAntes = d.anterior.ventas + d.anterior.descuento > 0 ? (d.anterior.descuento * 100) / (d.anterior.ventas + d.anterior.descuento) : null;
    const pctAhora = t.ventas + t.descuento > 0 ? (t.descuento * 100) / (t.ventas + t.descuento) : null;
    if (pctAntes !== null && pctAhora !== null && pctAhora - pctAntes >= U.descuentoPp && t.descuento >= U.descuentoMonto) {
      hechos.descuento_sube = { tono: 'mal', partes: [['El descuento sobre el bruto subió', true], [` de ${un(pctAntes)} % a ${un(pctAhora)} % (+${un(pctAhora - pctAntes)} pp): ${pesos(t.descuento)} dejados de cobrar.`]] };
    }
    if (t.gastos != null && d.anterior.gastos > 0) {
      const previo = d.anterior.gastos * factor, delta = t.gastos - previo;
      if ((delta * 100) / previo >= U.gastosPct && delta >= U.gastosMonto) {
        hechos.gastos_suben = { tono: 'mal', partes: [['Los gastos subieron', true], [` ${pesosConSigno(Math.round(delta))} (+${un((delta * 100) / previo)} %) contra el periodo comparado: ${pesos(t.gastos)}.`]] };
      }
    }
  }

  const mejor = d.mejor_dia;
  if (mejor && d.periodo.dias >= U.mejorDiaMinDias && d.dias_con_ventas >= U.mejorDiaMinConVentas && mejor.tickets >= U.mejorDiaMinTickets
      && t.ventas > 0 && mejor.ventas >= U.mejorDiaVeces * (t.ventas / d.periodo.dias)) {
    hechos.mejor_dia = { tono: 'bien', partes: [['El mejor día fue el ' + diaLargo(mejor.dia).replace(/ de \d{4}$/, ''), true],
      [`, con ${pesos(mejor.ventas)} en ${entero(mejor.tickets)} ${mejor.tickets === 1 ? 'ticket' : 'tickets'}: ${un(mejor.ventas / (t.ventas / d.periodo.dias))} veces el promedio diario.`]] };
  }

  const viejo = d.inventario?.por_antiguedad?.find((x) => x.tramo === '9+');
  if (viejo && d.inventario.valor > 0 && viejo.valor >= U.pisoViejoMonto && (viejo.valor * 100) / d.inventario.valor >= U.pisoViejoPct) {
    const piso = d.tienda ? `el piso de ${d.nombre_tienda || 'la tienda elegida'}` : 'piso';   // #1109: con una tienda elegida, el inventario es el suyo
    hechos.piso_viejo = { tono: 'neu', partes: [[`${entero(viejo.unidades)} piezas`, true], [` llevan 9 semanas o más en ${piso} (${pesos(viejo.valor)}, ${un((viejo.valor * 100) / d.inventario.valor)} % del valor en ${piso}). Son candidatas a rebaja.`]] };
  }

  return ['descuento_sube', 'gastos_suben', 'categoria_cae', 'categoria_crece', 'mejor_dia', 'piso_viejo']
    .filter((clave) => hechos[clave]).slice(0, MAX_HALLAZGOS).map((clave) => ({ clave, ...hechos[clave] }));
}

/* ---------- KPI: cambio por significado, no por direccion ---------- */

/**
 * Cambio de una tarjeta contra la comparacion: { flecha, texto, tono } o null si no hay con que comparar.
 * `tipo`: 'pct' (porcentaje; sin base si lo previo es 0), 'pp' (puntos porcentuales entre dos porcentajes) o 'abs' (cifras con signo, como el
 * resultado: con base positiva, porcentaje; si no, la diferencia en pesos). `bueno`: 'sube', 'baja' o 'neutro': el color sale de lo que
 * significa (gastos y descuento que suben son malos), la flecha de la direccion, y las dos van escritas.
 */
export function cambioKpi(actual, previo, { tipo = 'pct', bueno = 'sube' } = {}) {
  if (actual == null || previo == null) return null;
  let direccion, texto;
  if (tipo === 'pp') {
    const diferencia = Math.round((actual - previo) * 10) / 10;
    direccion = diferencia > 0 ? 'sube' : diferencia < 0 ? 'baja' : 'igual';
    texto = `${un(Math.abs(diferencia))} pp`;
    texto = direccion === 'sube' ? `+${texto}` : direccion === 'baja' ? `−${texto}` : texto;
  } else if (tipo === 'abs' && !(previo > 0)) {
    direccion = actual > previo ? 'sube' : actual < previo ? 'baja' : 'igual';
    texto = pesosConSigno(actual - previo);
  } else {
    const c = cambio(actual, previo);
    if (!c) return null;
    direccion = c.direccion; texto = c.texto;
  }
  const tono = direccion === 'igual' || bueno === 'neutro' ? 'neu' : direccion === bueno ? 'bien' : 'mal';
  return { flecha: direccion === 'sube' ? '▲' : direccion === 'baja' ? '▼' : '=', texto, tono, direccion };
}

/* ---------- texto ---------- */

const mayuscula = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const pct1 = (v) => `${un(v)} %`;
const cuenta = (n, uno, varios) => `${entero(n)} ${n === 1 ? uno : varios}`;
const nombreMes = (mes) => mayuscula(new Date(`${mes}-15T12:00:00`).toLocaleDateString('es-MX', { month: 'long' }));
const mesCorto = (dia) => new Date(`${dia.slice(0, 7)}-15T12:00:00`).toLocaleDateString('es-MX', { month: 'short', year: '2-digit' }).replace('.', '');
/**
 * «21 sep – 18 oct». Lleva el año (en los dos extremos) cuando el rango cruza de año o cae en un año distinto de `anioRef`
 * (el del periodo que se mira): «14 nov 2024 – 14 nov 2025» nunca se lee como del periodo actual.
 */
export const rangoTexto = (desde, hasta, anioRef = '') => {
  if (desde.slice(0, 4) !== hasta.slice(0, 4) || (anioRef && desde.slice(0, 4) !== anioRef)) return textoPeriodo(desde, hasta);
  return desde === hasta ? diaCorto(desde) : `${diaCorto(desde)} – ${diaCorto(hasta)}`;
};

/** El nombre de la cubeta en la pantalla: nunca «cubeta», siempre la unidad (día, semana o mes). */
export const unidadGrano = (grano, n) => ({ dia: n === 1 ? 'día' : 'días', semana: n === 1 ? 'semana' : 'semanas', mes: n === 1 ? 'mes' : 'meses' }[grano]);
/** «La primera o la última semana está cortada por el periodo», con el genero de cada unidad («El primer o el último mes está cortado...»). */
export const cortadaPorElPeriodo = (grano) => (grano === 'mes' ? 'El primer o el último mes está cortado por el periodo' : `La primera o la última ${unidadGrano(grano, 1)} está cortada por el periodo`);
export const COMPARACION_POR_GRANO = { dia: 'día contra día', semana: 'semana contra semana', mes: 'mes contra mes' };

/** «Comparado con 21 sep – 18 oct» (y el aviso cuando los dos periodos no tienen el mismo largo). */
export function textoComparacion(d) {
  if (!d.comparacion) return TEXTO_COMPARACION.apagada;
  const c = d.comparacion, anio = d.periodo.hasta.slice(0, 4);
  const base = d.comparar === 'mes' ? `Comparado con el mismo periodo del mes pasado: ${rangoTexto(c.desde, c.hasta, anio)}` : `Comparado con ${rangoTexto(c.desde, c.hasta, anio)}`;
  return c.dias === d.periodo.dias ? base : `${base} (${cuenta(c.dias, 'día', 'días')} contra ${d.periodo.dias})`;
}
export const vsCorto = (d) => (d.comparar === 'mes' ? 'vs mes pasado' : 'vs anterior');

/* ---------- tarjetas ---------- */

const razon = (a, b) => (b > 0 ? a / b : null);

/** Las 8 tarjetas: valor, cambio, serie para la minigrafica y pie. `inv` es el inventario en piso (de /api/reportes) o null. */
export function tarjetasKpi(d, inv) {
  const t = d.totales, a = d.anterior, sc = d.cubetas;
  const hayComp = !!(a && a.tickets > 0);
  const vs = vsCorto(d);
  const ticket = (x) => (x.tickets ? Math.round(x.ventas / x.tickets) : null);
  const ppt = (x) => razon(x.piezas, x.tickets);
  const descPct = (x) => (x.ventas + x.descuento > 0 ? (x.descuento * 100) / (x.ventas + x.descuento) : null);
  const serie = (f) => sc.map(f);
  const cierre = d.meta && d.meta.monto ? d.meta : null;
  const resultado = (x) => x.ventas - x.gastos;
  const deTienda = !!d.tienda;   // #1110: con una tienda, sus gastos y nomina; falta lo que aun no tiene tienda
  const dias = d.periodo.dias;
  // Retiros de caja sin clasificar (no son gasto conocido): se avisan, no se suman.
  const sinClasificar = d.retiros_sin_clasificar && d.retiros_sin_clasificar.n > 0 ? d.retiros_sin_clasificar : null;

  const tarjetas = [
    { clave: 'ventas', etiqueta: 'Ventas netas', valor: pesos(t.ventas), cambio: hayComp ? cambioKpi(t.ventas, a.ventas) : null,
      serie: serie((c) => c.ventas), clase: 's1', pie: cierre ? null : `${pesos(Math.round(t.ventas / dias))} por día`,
      avance: cierre ? { pct: cierre.avance_pct, texto: `Meta de ${nombreMes(d.meta_mes).toLowerCase()}: ${pct1(cierre.avance_pct)} · día ${cierre.transcurridos} de ${cierre.dias_mes}` } : null },
    { clave: 'tickets', etiqueta: 'Tickets', valor: entero(t.tickets), cambio: hayComp ? cambioKpi(t.tickets, a.tickets) : null,
      serie: serie((c) => c.tickets), clase: 's1', pie: `${un(t.tickets / dias)} por día` },
    { clave: 'ticket', etiqueta: 'Ticket promedio', valor: ticket(t) == null ? '—' : pesos(ticket(t)), cambio: hayComp ? cambioKpi(ticket(t), ticket(a)) : null,
      serie: serie(ticket), clase: 's1', pie: null },
    { clave: 'piezas', etiqueta: 'Piezas por ticket', valor: ppt(t) == null ? '—' : ppt(t).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      cambio: hayComp ? cambioKpi(ppt(t), ppt(a)) : null, serie: serie(ppt), clase: 's1', pie: `${cuenta(t.piezas, 'pieza', 'piezas')} en el periodo` },
    { clave: 'descuento', etiqueta: 'Descuento sobre bruto', valor: descPct(t) == null ? '—' : pct1(descPct(t)),
      cambio: hayComp ? cambioKpi(descPct(t), descPct(a), { tipo: 'pp', bueno: 'baja' }) : null, serie: serie(descPct), clase: 's2',
      pie: `${pesos(t.descuento)} en descuentos y promociones` },
    { clave: 'gastos', etiqueta: 'Gastos', valor: pesos(t.gastos),
      cambio: a && a.gastos > 0 ? cambioKpi(t.gastos, a.gastos, { bueno: 'baja' }) : null,
      serie: serie((c) => c.gastos), clase: 's2',
      pie: t.ventas > 0 ? `${pct1((t.gastos * 100) / t.ventas)} de las ventas netas` : 'Sin ventas en el periodo',
      nota: [sinClasificar ? `No incluye ${cuenta(sinClasificar.n, 'retiro', 'retiros')} de caja por ${pesos(sinClasificar.importe)} sin clasificar (nómina u otros)` : '',
        d.gastos_sin_asignar > 0 ? `Faltan ${pesos(d.gastos_sin_asignar)} de gastos y nómina sin tienda: asígnalos en Gastos` : ''].filter(Boolean).join(' · ') || null },
    { clave: 'resultado', etiqueta: 'Resultado operativo', valor: pesos(resultado(t)),
      cambio: a ? cambioKpi(resultado(t), resultado(a), { tipo: 'abs' }) : null,
      serie: serie(resultado), clase: 's3', pie: `Ventas netas − gastos, antes ${deTienda ? 'de los gastos generales y ' : ''}del costo de la mercancía${sinClasificar ? ' y de los retiros sin clasificar' : ''}` },
  ];

  // Valor en piso: una foto de AHORA (no hay historial de inventario): sin minigrafica ni cambio.
  const edad = inv ? edadPromedio(inv) : null;
  tarjetas.push({ clave: 'piso', etiqueta: 'Valor en piso', valor: inv ? pesos(inv.valor) : '—', cambio: null, serie: [], clase: 's1', foto: true,
    pie: inv ? `${cuenta(inv.unidades, 'pieza', 'piezas')}${edad == null ? '' : ` · ${entero(edad)} días de antigüedad promedio`} · foto de hoy, ${d.tienda ? d.nombre_tienda || 'la tienda elegida' : 'todo el negocio'}` : 'Cargando el inventario…' });
  return tarjetas.map((k) => ({ ...k, vs, hayComp, comparando: !!d.comparacion }));
}

/** Antiguedad promedio en dias, ponderada por piezas de cada categoria (las sin fecha no entran a su promedio). */
export function edadPromedio(inv) {
  const filas = (inv.por_categoria ?? []).filter((c) => c.dias_promedio != null && c.piezas > 0);
  const piezas = filas.reduce((s, c) => s + c.piezas, 0);
  return piezas ? filas.reduce((s, c) => s + c.dias_promedio * c.piezas, 0) / piezas : null;
}

/**
 * EL VOCABULARIO DE LA COMPARACION (#802 B1): lo que dice el renglon de cambio de una tarjeta, igual en las diez vistas. Se decide aqui y nadie
 * escribe otra frase:
 *  - hay cambio calculado: chip «▲ +12.3 %» (flecha y signo escritos, el color solo los refuerza) y `vs` («vs anterior», «vs mes pasado»);
 *  - la comparacion esta apagada («Sin comparar» en «Comparar con»): «Sin comparar»;
 *  - el periodo comparado no tiene datos (ni una venta): «Sin datos en el periodo comparado» (vale para tarjetas de cualquier tema, no solo ventas);
 *  - hay datos en el periodo comparado pero esta cifra no tiene base (era cero o no existia): «Sin base de comparación»;
 *  - la cifra es una foto de ahora y no tiene historial (inventario en piso, cola por revisar): «Foto de hoy: sin historial para comparar».
 * Una vista vieja sin comparacion (Tickets) no escribe nada. `k.delta` (texto) reemplaza el renglon cuando la tarjeta lo explica con sus
 * palabras (p. ej. «Cargando…»); `k.sinDelta` lo omite.
 */
export const TEXTO_COMPARACION = {
  apagada: 'Sin comparar',
  foto: 'Foto de hoy: sin historial para comparar',
  sinDatos: 'Sin datos en el periodo comparado',
  sinBase: 'Sin base de comparación',
};
export function deltaHtml(k) {
  if (k.sinDelta) return '';
  let texto;
  if (k.delta) texto = k.delta;
  else if (k.foto) texto = TEXTO_COMPARACION.foto;
  else if (!k.comparando) texto = TEXTO_COMPARACION.apagada;
  else if (k.cambio) return `<div class="delta"><span class="chip ${k.cambio.tono}">${escapar(`${k.cambio.flecha} ${k.cambio.texto}`)}</span>${escapar(k.vs)}</div>`;
  else texto = k.hayComp ? TEXTO_COMPARACION.sinBase : TEXTO_COMPARACION.sinDatos;
  return `<div class="delta">${escapar(texto)}</div>`;
}

export function tarjetasHtml(tarjetas) {
  return tarjetas.map((k) => {
    const delta = deltaHtml(k);
    const mini = k.serie.length >= 2 ? `<div class="mini-caja">${minigrafica(k.serie, { clase: k.clase, etiqueta: `Tendencia de ${k.etiqueta}` })}</div>` : '';
    const avance = k.avance
      ? `<div class="avance" role="img" aria-label="${escapar(k.avance.texto)}"><i style="width:${Math.min(100, Math.max(0, k.avance.pct))}%"></i></div><div class="pie">${escapar(k.avance.texto)}</div>` : '';
    return `<div class="tarjeta kpi"><div class="etq">${escapar(k.etiqueta)}</div><div class="valor">${escapar(k.valor)}</div>${delta}${mini}${avance}${k.pie ? `<div class="pie">${escapar(k.pie)}</div>` : ''}${k.nota ? `<div class="pie aviso-pie">${escapar(k.nota)}</div>` : ''}</div>`;
  }).join('');
}

/* ---------- la serie principal ---------- */

export const etiquetaCubeta = (c, grano, n) => (grano === 'dia' ? (n <= 10 ? `${diaSemana(c.desde)} ${c.desde.slice(8).replace(/^0/, '')}` : diaCorto(c.desde))
  : grano === 'semana' ? diaCorto(c.desde) : mesCorto(c.desde));
export const tituloCubeta = (c, grano) => (grano === 'dia' ? mayuscula(diaLargo(c.desde))
  : `${grano === 'semana' ? `Semana del ${rangoTexto(c.desde, c.hasta)}` : mayuscula(new Date(`${c.desde.slice(0, 7)}-15T12:00:00`).toLocaleDateString('es-MX', { month: 'long', year: 'numeric' }))}${c.parcial ? ` (parcial: ${c.dias} ${c.dias === 1 ? 'día' : 'días'})` : ''}`);

/** Lo que pide graficaTiempo: una fila por cubeta con su comparacion alineada, el promedio movil (solo por dia) y el ritmo de la meta. */
export function datosTendencia(d) {
  const media = d.grano === 'dia' ? promedioMovil(d.cubetas.map((c) => c.ventas), 7) : d.cubetas.map(() => null);
  const ritmo = ritmoPorCubeta(d.cubetas, d.meta && d.meta.monto ? d.meta : null, d.meta_mes);
  const hayComp = !!(d.anterior && d.anterior.tickets > 0);
  return d.cubetas.map((c, i) => {
    const detalle = [`${cuenta(c.tickets, 'ticket', 'tickets')} · ${cuenta(c.piezas, 'pieza', 'piezas')}`];
    if (c.parcial) detalle.push(`${mayuscula(unidadGrano(d.grano, 1))} parcial: el periodo la corta`);
    if (c.anterior && hayComp) {
      const camb = cambio(c.ventas, c.anterior.ventas);
      detalle.push(`Comparado: ${pesos(c.anterior.ventas)}${camb ? ` · ${flechaCambio(camb)}` : ''}${c.anterior.dias < c.dias ? ` (solo ${c.anterior.dias} de ${c.dias} días)` : ''}`);
    }
    if (media[i] != null) detalle.push(`Promedio de 7 días: ${pesos(media[i])}`);
    if (ritmo[i] != null) detalle.push(`Ritmo de la meta: ${pesos(ritmo[i])}`);
    return {
      clave: c.desde, etiqueta: etiquetaCubeta(c, d.grano, d.cubetas.length), titulo: tituloCubeta(c, d.grano), valor: c.ventas, detalle,
      media: media[i], comparacion: hayComp && c.anterior ? c.anterior.ventas : null, ritmo: ritmo[i],
    };
  });
}

/** La leyenda de la tendencia: solo lo que de verdad se dibuja. */
export function leyendaTendencia(d) {
  const hayComp = !!(d.anterior && d.anterior.tickets > 0);
  const items = [['barra', `Ventas netas por ${d.grano === 'dia' ? 'día' : d.grano}`]];
  if (d.grano === 'dia' && d.cubetas.length >= 7) items.push(['media', 'Promedio móvil de 7 días']);
  if (hayComp) items.push(['comp', d.comparar === 'mes' ? 'Mismo periodo del mes pasado' : 'Periodo anterior']);
  if (d.meta && d.meta.monto) items.push(['ritmo', 'Ritmo de la meta']);
  return `<div class="leyenda-linea">${items.map(([clase, texto]) => `<span><i class="llave-${clase}"></i>${escapar(texto)}</span>`).join('')}</div>${
    d.comparacion && !hayComp ? `<p class="nota">${TEXTO_COMPARACION.sinDatos}: no hay línea de comparación.</p>` : ''}`;
}

export function tablaTendencia(d) {
  const hayComp = !!(d.anterior && d.anterior.tickets > 0);
  const filas = d.cubetas.map((c) => [
    tituloCubeta(c, d.grano), pesos(c.ventas), c.tickets, c.piezas, hayComp ? (c.anterior ? pesos(c.anterior.ventas) : '—') : '—',
  ]);
  return tabla([d.grano === 'dia' ? 'Día' : d.grano === 'semana' ? 'Semana' : 'Mes', 'Ventas netas', 'Tickets', 'Piezas', 'Comparado'], filas, [1, 2, 3, 4]);
}

/* ---------- meta ---------- */

/** La etiqueta del campo de la meta de una tienda en /cm, y la que cita Resumen para decir donde se fija. */
export const textoMetaTienda = (nombre) => `Meta de ventas del mes · ${nombre} ($)`;

export function metaHtml(d) {
  const m = d.meta, mes = nombreMes(d.meta_mes);
  if (!m.monto) {
    const dondeSeFija = d.tienda
      ? `<a href="/cm">Centro de Mando</a> → Precios, Dólar y Meta → «${escapar(textoMetaTienda(d.nombre_tienda))}»`
      : '<a href="/admin">Cola de revisión</a> → Configuración → «Meta de ventas del mes $ (tablero)»';
    return `<div class="meta-num">${escapar(pesos(m.acumulado))} <small>vendido en ${escapar(mes.toLowerCase())} al día ${m.transcurridos}</small></div>
      <p class="vacio">No hay una meta de ventas${d.tienda ? ` de ${escapar(d.nombre_tienda)}` : ''} para ${escapar(mes.toLowerCase())}. Se fija en ${dondeSeFija}; con 0 se apaga.</p>`;
  }
  const brecha = cambioKpi(m.proyeccion, m.monto);
  const final = m.cerrado;
  return `<div class="meta-num">${escapar(pct1(m.avance_pct))} <small>de ${escapar(pesos(m.monto))}</small></div>
    <dl class="pares"><dt>Acumulado al día ${m.transcurridos} de ${m.dias_mes}</dt><dd class="num">${escapar(pesos(m.acumulado))}</dd>
      <dt>${final ? 'Cierre del mes' : 'Proyección de cierre del mes'}</dt><dd class="num"><b>${escapar(pesos(m.proyeccion))}</b></dd>
      <dt>${final ? 'Contra la meta' : 'Proyección contra la meta'}</dt><dd class="num">${brecha ? `<span class="chip ${brecha.tono}">${escapar(`${brecha.flecha} ${brecha.texto}`)}</span> ${escapar(pesosConSigno(m.brecha))}` : '—'}</dd></dl>
    <p class="nota">${final ? 'Mes cerrado: la proyección es lo vendido.' : `Proyección lineal: lo acumulado ÷ ${m.transcurridos} ${m.transcurridos === 1 ? 'día' : 'días'} de la tienda × ${m.dias_mes} días del mes.${m.confiable ? '' : ' Con menos de 7 días la proyección es poco confiable.'}`}
      La meta es del mes de la fecha final del periodo, sin importar cuántos días se vean.</p>`;
}

/** Acumulado contra el ritmo de la meta y la proyeccion, por dia del mes. */
export function graficaMeta(d, { ancho, alto = 190 }) {
  const m = d.meta;
  if (!m || !m.monto || !m.transcurridos) return '';
  const ml = 58, mr = 12, mt = 12, mb = 24;
  const pw = Math.max(40, ancho - ml - mr), ph = alto - mt - mb;
  const maximo = Math.max(m.monto, m.proyeccion, m.acumulado);
  const { tope, marcas } = escalaNumero(maximo, { objetivo: 3, dinero: true });
  const x = (dia) => ml + ((dia - 1) / Math.max(1, m.dias_mes - 1)) * pw;
  const y = (v) => mt + ph - (v / tope) * ph;
  const rejilla = marcas.map((v) => `<line class="${v === 0 ? 'eje' : 'rejilla'}" x1="${ml}" x2="${ancho - mr}" y1="${y(v)}" y2="${y(v)}"/><text class="marca" x="${ml - 8}" y="${y(v) + 4}" text-anchor="end">${pesosEje(v)}</text>`).join('');
  const dias = Array.from({ length: m.dias_mes }, (_, i) => i + 1);
  const ejeX = dias.filter((n) => n === 1 || n % 5 === 0 || n === m.dias_mes).map((n) => `<text class="marca" x="${x(n)}" y="${alto - 6}" text-anchor="middle">${n}</text>`).join('');
  const ritmo = (n) => (m.monto * n) / m.dias_mes;
  const real = m.acumulado_por_dia.map((v, i) => `${x(i + 1).toFixed(1)},${y(v).toFixed(1)}`);
  const trazoReal = real.length > 1 ? `<path class="trazo" d="M${real.join(' L')}"/>` : '';
  const zonas = m.acumulado_por_dia.map((v, i) => `<rect class="hit pasiva" x="${(x(i + 1) - pw / m.dias_mes / 2).toFixed(1)}" y="${mt}" width="${(pw / m.dias_mes).toFixed(1)}" height="${ph}"
    data-tip="${escapar([`Día ${i + 1}`, pesos(v), `Ritmo de la meta: ${pesos(Math.round(ritmo(i + 1)))}`].join('\n'))}"/>`).join('');
  return `<svg class="svg-grafica" width="${ancho}" height="${alto}" viewBox="0 0 ${ancho} ${alto}" role="img"
    aria-label="Acumulado del mes contra la meta: ${escapar(pesos(m.acumulado))} al día ${m.transcurridos}, proyección ${escapar(pesos(m.proyeccion))}">
    ${rejilla}${ejeX}
    <path class="ritmo" d="M${x(1)},${y(ritmo(1))} L${x(m.dias_mes)},${y(m.monto)}"/>
    ${m.cerrado ? '' : `<path class="comp" d="M${x(m.transcurridos)},${y(m.acumulado)} L${x(m.dias_mes)},${y(m.proyeccion)}"/>`}
    ${trazoReal}<circle class="punto-fin" cx="${x(m.transcurridos)}" cy="${y(m.acumulado)}" r="4"/>${zonas}</svg>
    <div class="leyenda-linea"><span><i class="llave-ritmo"></i>Meta</span>${m.cerrado ? '' : '<span><i class="llave-comp"></i>Proyección</span>'}<span><i class="llave-barra"></i>Acumulado real</span></div>`;
}

export function tablaMeta(d) {
  const m = d.meta;
  if (!m || !m.monto) return '';
  return tabla(['Día del mes', 'Acumulado', 'Ritmo de la meta'], m.acumulado_por_dia.map((v, i) => [String(i + 1), pesos(v), pesos(Math.round((m.monto * (i + 1)) / m.dias_mes))]), [1, 2]);
}

/* ---------- que cambio, canales, categorias ---------- */

export function hallazgosHtml(lista) {
  if (lista.length < 2) {
    return '<p class="vacio">Sin cambios relevantes en este periodo: ninguna regla pasó su umbral.</p>';
  }
  const glifo = { bien: '▲', mal: '▼', neu: '●' };
  return `<ul class="hallazgos">${lista.map((h) => `<li><span class="g d ${h.tono}" aria-hidden="true">${glifo[h.tono]}</span>
    <span>${h.partes.map(([texto, negrita]) => (negrita ? `<b>${escapar(texto)}</b>` : escapar(texto))).join('')}</span></li>`).join('')}</ul>`;
}

const CANALES = [['tienda', 'Tienda', 'var(--serie-1)'], ['whatsapp', 'WhatsApp', 'var(--serie-2)'], ['revendedoras', 'Revendedoras', 'var(--serie-3)']];

export function canalesHtml(d) {
  const hayComp = !!(d.anterior && d.anterior.tickets > 0);
  const items = CANALES.map(([clave, nombre, color]) => {
    const c = d.canales[clave], camb = hayComp ? cambioKpi(c.ventas, c.anterior) : null;
    return { nombre, valor: c.ventas, color, texto: pesos(c.ventas), extra: camb ? `${camb.flecha} ${camb.texto}` : hayComp ? '—' : '' };
  });
  const ml = d.canales.mercado_libre;
  const aparte = ml
    ? `<p class="nota"><b>Mercado Libre, aparte:</b> ${escapar(pesos(ml.total))} · ${escapar(cuenta(ml.piezas, 'pieza', 'piezas'))}${hayComp && ml.anterior > 0 ? ` · ${escapar(`${cambioKpi(ml.total, ml.anterior).flecha} ${cambioKpi(ml.total, ml.anterior).texto}`)}` : ''}.
       No suma a las ventas netas${ml.estimado ? `; es un estimado: ${escapar(cuenta(ml.piezas - ml.piezas_reales, 'pieza', 'piezas'))} con el precio publicado, no el real de la orden` : ''}.</p>`
    : '<p class="nota">Mercado Libre no se registra por tienda.</p>';
  return `${apilada(items)}${aparte}`;
}

export function tablaCanales(d) {
  const hayComp = !!(d.anterior && d.anterior.tickets > 0);
  const filas = CANALES.map(([clave, nombre]) => {
    const c = d.canales[clave], camb = hayComp ? cambioKpi(c.ventas, c.anterior) : null;
    return [nombre, pesos(c.ventas), c.tickets, hayComp ? pesos(c.anterior) : '—', camb ? `${camb.flecha} ${camb.texto}` : '—'];
  });
  return tabla(['Canal', 'Ventas netas', 'Tickets', 'Comparado', 'Cambio'], filas, [1, 2, 3, 4]);
}

/** Categorias contra la comparacion: las 8 mayores y «Otras». Mismas reglas que la barra de categorias de Ventas. */
export function categoriasHtml(d, nombreCategoria = (c) => c) {
  const hayComp = !!(d.anterior && d.anterior.tickets > 0);
  const cats = d.categorias;
  if (!cats.some((c) => c.total > 0)) return '<div class="vacio">Sin ventas en este periodo.</div>';
  const principales = cats.slice(0, cats.length > 9 ? 8 : 9);
  const resto = cats.slice(principales.length);
  const filas = resto.length ? [...principales, { categoria: `Otras (${resto.length})`, total: resto.reduce((s, c) => s + c.total, 0), piezas: resto.reduce((s, c) => s + c.piezas, 0),
    anterior: resto.reduce((s, c) => s + c.anterior, 0), literal: true }] : principales;
  return barrasHorizontales(filas.map((c) => {
    const nombre = c.literal ? c.categoria : nombreCategoria(c.categoria), camb = hayComp ? cambioKpi(c.total, c.anterior) : null;
    const nueva = hayComp && !camb && c.total > 0;
    return { nombre, valor: c.total, texto: pesos(c.total), sub: camb ? `${camb.flecha} ${camb.texto}` : nueva ? 'nueva' : '', direccion: camb ? camb.direccion : 'igual',
      tip: `${nombre}\n${pesos(c.total)}\n${cuenta(c.piezas, 'pieza', 'piezas')} · ${un(d.totales.ventas > 0 ? (c.total * 100) / d.totales.ventas : 0)} % del total${hayComp ? `\nComparado: ${c.anterior > 0 ? pesos(c.anterior) : 'sin ventas'}` : ''}` };
  }));
}

export function tablaCategorias(d, nombreCategoria = (c) => c) {
  const hayComp = !!(d.anterior && d.anterior.tickets > 0);
  return tabla(['Categoría', 'Ventas netas', 'Piezas', '% del total', 'Comparado', 'Cambio'], d.categorias.map((c) => {
    const camb = hayComp ? cambioKpi(c.total, c.anterior) : null;
    return [nombreCategoria(c.categoria), pesos(c.total), c.piezas, `${un(d.totales.ventas > 0 ? (c.total * 100) / d.totales.ventas : 0)} %`, hayComp ? pesos(c.anterior) : '—', camb ? `${camb.flecha} ${camb.texto}` : '—'];
  }), [1, 2, 3, 4, 5]);
}

/* ---------- por tienda (#1108) ---------- */

// El orden de TIENDAS en el servidor es el de las tres filas y el de los colores; el nombre siempre va escrito (el color no es lo unico).
const colorTienda = (i) => `var(--serie-${(i % 3) + 1})`;
const primeraVenta = (t, d) => (t.primera_venta ? rangoTexto(t.primera_venta, t.primera_venta, d.periodo.hasta.slice(0, 4)) : '—');
const hayComparacion = (d) => !!(d.comparacion && d.anterior && d.anterior.tickets > 0);

/**
 * El cambio de una tienda contra la comparacion: { texto, tono } o null si no hay con que comparar. Una tienda que no vendia al empezar la
 * ventana de comparacion (abrio dentro de ella o dentro del periodo) no tiene un porcentaje honesto: dice cuando abrio.
 */
export function cambioTienda(t, d) {
  if (!d.comparacion) return null;
  if (t.primera_venta && t.primera_venta > d.comparacion.desde) return { texto: `Abrió el ${primeraVenta(t, d)}`, tono: 'neu' };
  const c = cambioKpi(t.totales.ventas, t.anterior?.ventas);
  return c ? { texto: `${c.flecha} ${c.texto}`, tono: c.tono } : null;
}

const pctDelTotal = (ventas, total) => (total > 0 ? pct1((ventas * 100) / total) : '—');
const ticketDe = (x) => (x.tickets ? pesos(Math.round(x.ventas / x.tickets)) : '—');
const textoProyeccion = (m) => `${m.cerrado ? 'Cierre' : 'Proyección'} ${pesos(m.proyeccion)} (${pct1(m.proyeccion_pct)})${m.confiable ? '' : ', poco confiable'}`;

/** La tabla «Por tienda» de la pantalla: el nombre de cada tienda es un boton que la elige en el filtro (`data-tienda`). */
export function tiendasHtml(d) {
  const total = d.totales;
  const celdaCambio = (c) => (c ? `<span class="chip ${c.tono}">${escapar(c.texto)}</span>` : '—');
  const filas = d.tiendas.map((t) => {
    const m = t.meta;
    return `<tr><td><button type="button" class="liga-tienda" data-tienda="${escapar(t.clave)}" title="${escapar(`Ver solo ${t.nombre}`)}">${escapar(t.nombre)}</button></td>
      <td class="num">${escapar(pesos(t.totales.ventas))}</td><td class="num">${escapar(pctDelTotal(t.totales.ventas, total.ventas))}</td>
      <td class="num">${escapar(entero(t.totales.tickets))}</td><td class="num">${escapar(ticketDe(t.totales))}</td><td class="num">${escapar(entero(t.totales.piezas))}</td>
      <td>${celdaCambio(cambioTienda(t, d))}</td><td class="num">${escapar(primeraVenta(t, d))}</td>
      <td>${m ? `${escapar(pct1(m.avance_pct))} de ${escapar(pesos(m.monto))}<div class="avance" role="img" aria-label="${escapar(`Avance de la meta de ${t.nombre}: ${pct1(m.avance_pct)}`)}"><i style="width:${Math.min(100, Math.max(0, m.avance_pct))}%"></i></div>
        <div class="pie">${escapar(textoProyeccion(m))}</div>` : '—'}</td></tr>`;
  }).join('');
  const cambioTotal = hayComparacion(d) ? cambioKpi(total.ventas, d.anterior.ventas) : null;
  return `<table class="tabla fija tabla-tiendas"><thead><tr><th>Tienda</th><th class="num">Ventas netas</th><th class="num">% del total</th><th class="num">Tickets</th>
      <th class="num">Ticket promedio</th><th class="num">Piezas</th><th>Cambio</th><th class="num">Primera venta</th><th>Meta de ${escapar(nombreMes(d.meta_mes).toLowerCase())}</th></tr></thead>
    <tbody>${filas}<tr class="total"><td>Total</td><td class="num">${escapar(pesos(total.ventas))}</td><td class="num">${escapar(total.ventas > 0 ? pct1(100) : '—')}</td>
      <td class="num">${escapar(entero(total.tickets))}</td><td class="num">${escapar(ticketDe(total))}</td><td class="num">${escapar(entero(total.piezas))}</td>
      <td>${celdaCambio(cambioTotal ? { texto: `${cambioTotal.flecha} ${cambioTotal.texto}`, tono: cambioTotal.tono } : null)}</td><td></td><td></td></tr></tbody></table>
    <p class="nota">Mercado Libre no es de ninguna tienda y no entra aquí. Toca el nombre de una tienda para ver solo esa.</p>`;
}

/** La misma tabla sin botones (la de «Ver tabla» y el CSV): la meta va en columnas de numeros. */
export function tablaTiendas(d) {
  const total = d.totales, hayComp = hayComparacion(d);
  const filas = d.tiendas.map((t) => {
    const m = t.meta;
    return [t.nombre, pesos(t.totales.ventas), pctDelTotal(t.totales.ventas, total.ventas), t.totales.tickets, ticketDe(t.totales), t.totales.piezas,
      hayComp ? pesos(t.anterior.ventas) : '—', cambioTienda(t, d)?.texto ?? '—', primeraVenta(t, d),
      m ? pesos(m.monto) : '—', m ? pct1(m.avance_pct) : '—', m ? pesos(m.proyeccion) : '—'];
  });
  const c = hayComp ? cambioKpi(total.ventas, d.anterior.ventas) : null;
  filas.push(['Total', pesos(total.ventas), total.ventas > 0 ? pct1(100) : '—', total.tickets, ticketDe(total), total.piezas,
    hayComp ? pesos(d.anterior.ventas) : '—', c ? `${c.flecha} ${c.texto}` : '—', '—', '—', '—', '—']);
  return tabla(['Tienda', 'Ventas netas', '% del total', 'Tickets', 'Ticket promedio', 'Piezas', 'Comparado', 'Cambio', 'Primera venta', `Meta de ${nombreMes(d.meta_mes).toLowerCase()}`, 'Avance de la meta', 'Proyección del mes'],
    filas, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
}

const seriesTiendas = (d) => d.tiendas.map((t, i) => ({ nombre: t.nombre, color: colorTienda(i), valores: t.serie }));
export const leyendaTiendas = (d) => leyendaSeries(seriesTiendas(d));

/** La tendencia de las tres, apiladas: la altura es el total de Resumen y cada color, lo que puso su tienda. */
export function graficaTiendas(d, { ancho, alto = 260 }) {
  if (d.tiendas.every((t) => t.serie.every((v) => v === 0))) return '<div class="vacio">Sin ventas en este periodo.</div>';
  return columnas({ categorias: d.cubetas.map((c) => ({ etiqueta: etiquetaCubeta(c, d.grano, d.cubetas.length), titulo: tituloCubeta(c, d.grano) })),
    series: seriesTiendas(d), ancho, alto, modo: 'apiladas', fmtEje: pesosEje, fmtValor: pesos,
    descripcion: `Ventas netas de ${d.tiendas.map((t) => t.nombre).join(', ')}, por ${unidadGrano(d.grano, 1)}` });
}

export function tablaTiendasTiempo(d) {
  return tabla([mayuscula(unidadGrano(d.grano, 1)), ...d.tiendas.map((t) => t.nombre), 'Total'],
    d.cubetas.map((c, i) => [tituloCubeta(c, d.grano), ...d.tiendas.map((t) => pesos(t.serie[i])), pesos(c.ventas)]), d.tiendas.map((_, i) => i + 1).concat([d.tiendas.length + 1]));
}
