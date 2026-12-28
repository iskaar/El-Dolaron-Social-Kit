/**
 * Reglas del reloj de nómina (Issue #816): qué hace cada marca del calendario con el dinero, los días trabajados y las faltas. Funciones puras y sin
 * dependencias de la pantalla: el servidor (src/nomina-reloj.ts) calcula con ellas lo que escribe y /nomina enseña lo mismo antes de guardar.
 * Dinero en centavos MXN enteros; días de la tienda como AAAA-MM-DD.
 */
import { sumarDias } from './graficas.js';

/**
 * La tabla aprobada en el Issue. `paga`: suma el pago del día. `trabajado`: cuenta para el bono de la tienda y la racha (va a `asistencias`).
 * `falta`: cuenta como falta. El descanso semanal no suma porque el pago por día ya lo trae prorrateado.
 */
export const MARCAS = {
  trabaja: { nombre: 'Trabaja', paga: true, trabajado: true, falta: false },
  descanso: { nombre: 'Descanso semanal', paga: false, trabajado: false, falta: false },
  movido: { nombre: 'Descanso movido', paga: false, trabajado: false, falta: false },
  extra: { nombre: 'Día extra', paga: true, trabajado: true, falta: false },
  vacaciones: { nombre: 'Vacaciones', paga: true, trabajado: false, falta: false },
  con_goce: { nombre: 'Permiso con goce', paga: true, trabajado: false, falta: false },
  sin_goce: { nombre: 'Permiso sin goce', paga: false, trabajado: false, falta: false },
  incapacidad: { nombre: 'Incapacidad', paga: false, trabajado: false, falta: false },
  falta: { nombre: 'Falta', paga: false, trabajado: false, falta: true },
  festivo_trabajado: { nombre: 'Festivo trabajado', paga: true, trabajado: true, falta: false },
  festivo_descansado: { nombre: 'Festivo descansado', paga: true, trabajado: false, falta: false },
};
export const esMarca = (v) => typeof v === 'string' && Object.hasOwn(MARCAS, v);

/** 0 = domingo ... 6 = sábado, como `empleados.dias`. */
export const diaDeSemana = (fecha) => new Date(`${fecha}T12:00:00Z`).getUTCDay();

/** El n-ésimo lunes de un mes (1-12). */
const lunesN = (anio, mes, n) => {
  const primero = `${anio}-${String(mes).padStart(2, '0')}-01`;
  return sumarDias(primero, (8 - diaDeSemana(primero)) % 7 + 7 * (n - 1));
};

/**
 * Descansos obligatorios del artículo 74 de la Ley Federal del Trabajo, por fecha. El 1 de octubre solo cuenta el año del cambio de Presidencia (2024, 2030...).
 * No trae el día de la jornada electoral (fracción IX): lo fija la ley electoral de cada elección, no el calendario.
 */
export function festivosDe(anio) {
  return [
    { fecha: `${anio}-01-01`, nombre: 'Año Nuevo' },
    { fecha: lunesN(anio, 2, 1), nombre: 'Día de la Constitución' },
    { fecha: lunesN(anio, 3, 3), nombre: 'Natalicio de Benito Juárez' },
    { fecha: `${anio}-05-01`, nombre: 'Día del Trabajo' },
    { fecha: `${anio}-09-16`, nombre: 'Día de la Independencia' },
    ...(anio % 6 === 2 ? [{ fecha: `${anio}-10-01`, nombre: 'Cambio del Poder Ejecutivo Federal' }] : []),
    { fecha: lunesN(anio, 11, 3), nombre: 'Día de la Revolución' },
    { fecha: `${anio}-12-25`, nombre: 'Navidad' },
  ];
}
/** El nombre del festivo de ese día, o null. */
export const festivoDe = (fecha) => festivosDe(Number(fecha.slice(0, 4))).find((f) => f.fecha === fecha)?.nombre ?? null;

/** Lo que vale el día si nadie anota nada: se supone que todos trabajan sus días asignados. El descanso semanal que cae en festivo no recibe extra. */
export const marcaNormal = ({ asignado, festivo }) => (!asignado ? 'descanso' : festivo ? 'festivo_trabajado' : 'trabaja');

/**
 * ¿Esa marca tiene sentido ese día? Unas vacaciones en el descanso semanal pagarían dos veces el mismo día (ya va prorrateado), y un día extra solo existe
 * en un día que no tocaba. En festivo se usa «Festivo trabajado», no «Trabaja» ni «Día extra», para que lleve su pago. La incapacidad sí cruza descansos.
 */
export function aplica(marca, { asignado, festivo }) {
  switch (marca) {
    case 'trabaja': return asignado && !festivo;
    case 'descanso': return !asignado;
    case 'extra': return !asignado && !festivo;
    case 'festivo_trabajado': return festivo;
    case 'festivo_descansado': return asignado && festivo;
    case 'incapacidad': return true;
    default: return esMarca(marca) && asignado;   // movido, vacaciones, permisos y falta
  }
}

/** La marca de un día que se trabajó o que no, según si tocaba y si era festivo. */
const trabajado = ({ asignado, festivo }) => (festivo ? 'festivo_trabajado' : asignado ? 'trabaja' : 'extra');
const ausente = ({ asignado }) => (asignado ? 'falta' : 'descanso');

/**
 * La marca con la que se cierra un día. Manda lo anotado (si aplica: los días asignados pudieron cambiar después); si no, una entrada ya registrada vale como
 * trabajado; si no, lo normal. Con el checador encendido cuentan las entradas reales: sin entrada no hay día trabajado, y un festivo sin entrada es descansado.
 */
export function marcaDelDia({ anotada = '', asignado, festivo, entrada = false, checador = false }) {
  const dia = { asignado, festivo };
  const marca = anotada && aplica(anotada, dia) ? anotada : entrada ? trabajado(dia) : marcaNormal(dia);
  if (!checador || entrada || !MARCAS[marca].trabajado) return marca;
  return asignado && festivo ? 'festivo_descansado' : ausente(dia);
}

/** Un día cerrado que después se quitó o se anotó con los botones de siempre («Quitar día», «Día trabajado»): se lee como quedó, no como se cerró. */
export function marcaCerrada({ marca, asignado, festivo, entrada }) {
  if (MARCAS[marca].trabajado === entrada) return marca;
  return entrada ? trabajado({ asignado, festivo }) : ausente({ asignado });
}

/**
 * Lo que depende de la contadora, tal como está en `config`. Vacío o mal escrito = null: no se aplica y se ve «falta confirmar».
 * `festivo`: centésimas (300 = tres veces el pago del día, que es el total del día y no un extra). `dominical`: puntos base (2500 = 25 %). `minimo`: centavos.
 */
export function reglasDePago(config) {
  const numero = (valor, patron, min, max) => {
    const n = patron.test(String(valor ?? '').trim()) ? Number(valor) : NaN;
    return n >= min && n <= max ? n : null;
  };
  const factor = numero(config.nomina_festivo_factor, /^\d{1,2}(\.\d{1,2})?$/, 1, 10);
  return {
    festivo: factor === null ? null : Math.round(factor * 100),
    dominical: numero(config.nomina_prima_dominical_pb, /^\d{1,5}$/, 0, 10_000),
    minimo: numero(config.salario_minimo_dia, /^\d{1,7}$/, 1, 9_999_999),
  };
}

/** Las reglas sin confirmar que tocarían ese día: 'festivo' y/o 'dominical'. */
export function porConfirmar(marca, fecha, reglas) {
  return [
    ...(marca === 'festivo_trabajado' && reglas.festivo === null ? ['festivo'] : []),
    ...(MARCAS[marca].trabajado && diaDeSemana(fecha) === 0 && reglas.dominical === null ? ['dominical'] : []),
  ];
}

/** Lo que suma ese día, en centavos. La prima dominical va a todo domingo trabajado y se suma al festivo; una regla sin confirmar no suma nada. */
export function pagoDelDia(marca, pagoDia, fecha, reglas) {
  if (!MARCAS[marca].paga) return 0;
  const dia = marca === 'festivo_trabajado' && reglas.festivo !== null ? Math.round(pagoDia * reglas.festivo / 100) : pagoDia;
  const prima = MARCAS[marca].trabajado && diaDeSemana(fecha) === 0 && reglas.dominical !== null ? Math.round(pagoDia * reglas.dominical / 10_000) : 0;
  return dia + prima;
}
