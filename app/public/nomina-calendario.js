/**
 * Vista Calendario de /nomina (Issue #816): del JSON de GET /api/nomina/calendario al HTML. Funciones puras (sin DOM), probadas en
 * src/nomina-calendario.test.ts; nomina.html pone los eventos. El mes completo en computadora, una semana en celular.
 * Lo que hace cada marca con el dinero sale de nomina-reglas.js, el mismo archivo con el que calcula el servidor.
 */
import { escapar, pesos, sumarDias, diaLargo } from './graficas.js';
import { lunesDe, ultimoDelMes } from './reportes-resumen.js';
import { MARCAS, aplica, diaDeSemana, marcaNormal, pagoDelDia, porConfirmar } from './nomina-reglas.js';

/** Lo que cabe en la celda del mes y en la de la semana. La leyenda y la etiqueta de cada celda dicen el nombre completo. */
const CORTO = { trabaja: ['·', '·'], descanso: ['Des', 'Desc.'], movido: ['Mov', 'Movido'], extra: ['Ext', 'Extra'], vacaciones: ['Vac', 'Vacac.'], con_goce: ['P+', 'P. c/g'],
  sin_goce: ['P−', 'P. s/g'], incapacidad: ['Inc', 'Incap.'], falta: ['Fal', 'Falta'], festivo_trabajado: ['FT', 'Fest. T'], festivo_descansado: ['FD', 'Fest. D'] };
const INICIAL = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
const CORTA = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/* ---------- fechas ---------- */

export const mesValido = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m ?? '');
export const nombreMes = (mes) => `${MESES[Number(mes.slice(5)) - 1]} de ${mes.slice(0, 4)}`;
export const moverMes = (mes, n) => { const i = Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5)) - 1 + n; return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`; };
const entre = (desde, hasta) => { const dias = []; for (let d = desde; d <= hasta; d = sumarDias(d, 1)) dias.push(d); return dias; };
/** Lo que se pide para un mes: sus semanas completas (de lunes a domingo), así la vista por semana no se corta en el cambio de mes. */
export const rangoDelMes = (mes) => ({ desde: lunesDe(`${mes}-01`), hasta: sumarDias(lunesDe(ultimoDelMes(`${mes}-01`)), 6) });
/** El mes al que pertenece una semana: el que tiene más de sus días (el de su jueves). */
export const mesDeSemana = (lunes) => sumarDias(lunes, 3).slice(0, 7);
/** La semana con la que abre un mes: la de hoy si es el mes en curso; si no, la primera que es más suya que del mes anterior. */
export const semanaDelMes = (mes, hoy) => lunesDe(hoy.slice(0, 7) === mes ? hoy : `${mes}-04`);
export function textoSemana(lunes) {
  const fin = sumarDias(lunes, 6), nombre = (d) => MESES[Number(d.slice(5, 7)) - 1];
  return lunes.slice(0, 7) === fin.slice(0, 7) ? `Del ${Number(lunes.slice(8))} al ${Number(fin.slice(8))} de ${nombre(fin)}`
    : `Del ${Number(lunes.slice(8))} de ${nombre(lunes)} al ${Number(fin.slice(8))} de ${nombre(fin)}`;
}
const mayuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/* ---------- la cuadrícula ---------- */

/** Personas del filtro, por tienda y en el orden de las tiendas; quien no tiene tienda va al final. */
export function gruposDe(datos, filtro) {
  const vistas = datos.personas.filter((p) => (!filtro.tienda || p.tienda === filtro.tienda) && (!filtro.persona || p.id === filtro.persona));
  return [...datos.tiendas, { clave: '', nombre: 'Sin tienda' }].map((t) => ({ ...t, personas: vistas.filter((p) => p.tienda === t.clave) })).filter((g) => g.personas.length);
}
/** Cuántas personas de esa tienda trabajan ese día. Cuenta a todas, aunque el filtro enseñe a una sola. */
export const cobertura = (datos, tienda, fecha) => datos.personas.filter((p) => p.tienda === tienda && p.dias[fecha] && MARCAS[p.dias[fecha].marca].trabajado).length;

const claseDia = (datos, d) => [diaDeSemana(d) % 6 === 0 ? 'fin' : '', d === datos.hoy ? 'hoy' : '', datos.festivos[d] ? 'fiesta' : ''].filter(Boolean).join(' ');
const nombreMarca = (dia) => MARCAS[dia.marca].nombre;

function celda(datos, p, fecha, modo) {
  const dia = p.dias[fecha], clase = claseDia(datos, fecha);
  if (!dia) return `<td class="${clase}"></td>`;
  const texto = `${p.nombre}, ${diaLargo(fecha)}: ${nombreMarca(dia)}${dia.anotada ? ', anotado a mano' : ''}${dia.cerrado ? ', día cerrado' : ', sin cerrar'}`;
  return `<td class="${clase}"><button type="button" tabindex="-1" class="c m-${dia.marca} ${dia.cerrado ? 'cer' : 'abi'}${dia.anotada ? ' anot' : ''}" data-celda="${escapar(p.id)}|${fecha}" title="${escapar(texto)}" aria-label="${escapar(texto)}">${CORTO[dia.marca][modo]}</button></td>`;
}
const filaCobertura = (datos, grupo, dias) => dias.map((d) => {
  const n = cobertura(datos, grupo.clave, d);
  return `<td class="${claseDia(datos, d)}" aria-label="${n} ${n === 1 ? 'persona trabaja' : 'personas trabajan'} el ${diaLargo(d)}">${n}</td>`;
}).join('');
const cabeza = (datos, d, arriba) => `<th scope="col" class="dia ${claseDia(datos, d)}" title="${escapar(diaLargo(d) + (datos.festivos[d] ? ` · festivo oficial: ${datos.festivos[d]}` : ''))}">${arriba}<b>${Number(d.slice(8))}</b></th>`;
const SIN_NADIE = '<p class="vacio">Nadie coincide con el filtro.</p>';

/** Computadora: personas x días del mes. */
export function tablaMes(datos, filtro, mes) {
  const grupos = gruposDe(datos, filtro);
  if (!grupos.length) return SIN_NADIE;
  const dias = entre(`${mes}-01`, ultimoDelMes(`${mes}-01`));
  return `<table class="cal mes"><caption class="solo-lector">Calendario de ${nombreMes(mes)}: una fila por persona y una columna por día</caption>
    <thead><tr><th scope="col" class="nom">Persona</th>${dias.map((d) => cabeza(datos, d, INICIAL[diaDeSemana(d)])).join('')}</tr></thead>
    ${grupos.map((g) => `<tbody><tr class="gr"><th scope="rowgroup" colspan="${dias.length + 1}"><span>${escapar(g.nombre)}</span></th></tr>
      ${g.personas.map((p) => `<tr><th scope="row" class="nom" title="${escapar(p.nombre)}">${escapar(p.nombre)}${p.puesto ? `<small>${escapar(p.puesto)}</small>` : ''}</th>${dias.map((d) => celda(datos, p, d, 0)).join('')}</tr>`).join('')}
      <tr class="cob"><th scope="row" class="nom">Trabajan</th>${filaCobertura(datos, g, dias)}</tr></tbody>`).join('')}</table>`;
}

/** Celular: una semana, con el nombre de cada persona arriba de sus siete días. */
export function tablaSemana(datos, filtro, lunes) {
  const grupos = gruposDe(datos, filtro);
  if (!grupos.length) return SIN_NADIE;
  const dias = entre(lunes, sumarDias(lunes, 6));
  return `<table class="cal sem"><caption class="solo-lector">${textoSemana(lunes)}: los siete días de cada persona</caption>
    <thead><tr>${dias.map((d) => cabeza(datos, d, CORTA[diaDeSemana(d)])).join('')}</tr></thead>
    ${grupos.map((g) => `<tbody><tr class="gr"><th scope="rowgroup" colspan="7">${escapar(g.nombre)}</th></tr>
      ${g.personas.map((p) => `<tr class="nrow"><th scope="rowgroup" colspan="7">${escapar(p.nombre)}${p.puesto ? `<small>${escapar(p.puesto)}</small>` : ''}</th></tr><tr>${dias.map((d) => celda(datos, p, d, 1)).join('')}</tr>`).join('')}
      <tr class="nrow cobt"><th scope="rowgroup" colspan="7">${g.clave ? `Trabajan en ${escapar(g.nombre)}` : 'Trabajan sin tienda asignada'}</th></tr><tr class="cob">${filaCobertura(datos, g, dias)}</tr></tbody>`).join('')}</table>`;
}

export const leyenda = () => Object.entries(MARCAS).map(([k, m]) => `<span class="sw m-${k}"><b aria-hidden="true">${CORTO[k][0]}</b>${m.nombre}</span>`).join('');

/* ---------- lo que se dice arriba ---------- */

const corta = (d) => `${CORTA[diaDeSemana(d)]} ${Number(d.slice(8))} ${MESES[Number(d.slice(5, 7)) - 1].slice(0, 3)}`;
/** Cómo está el reloj: apagado, encendido o con el checador, que manda sobre él. */
export function textoReloj({ desde, checador, ultimo }) {
  if (!desde) return { encendido: false, chip: 'Reloj apagado', texto: 'Los días no se cierran solos: lo que anotes aquí queda guardado y todavía no mueve dinero.' };
  const cerrado = ultimo ? ` Cerrado hasta el ${corta(ultimo)}.` : ' Todavía no cierra ningún día.';
  return { encendido: true, chip: `Reloj encendido desde el ${corta(desde)}`, texto: `Cada madrugada cierra el día anterior.${cerrado}${checador ? ' El checador está encendido: cuentan las entradas reales, no el supuesto de que todos trabajan.' : ''}` };
}
/** Las reglas que faltan, o '' si ya están todas. */
export function textoReglas(reglas) {
  const faltan = [reglas.festivo === null && 'el pago del festivo trabajado', reglas.dominical === null && 'la prima dominical', reglas.minimo === null && 'el salario mínimo del día'].filter(Boolean);
  if (!faltan.length) return '';
  const lista = faltan.length > 1 ? `${faltan.slice(0, -1).join(', ')} y ${faltan.at(-1)}` : faltan[0];
  return `Falta confirmar con la contadora: ${lista}. No se ${faltan.length > 1 ? 'aplican' : 'aplica'} todavía${reglas.festivo === null || reglas.dominical === null ? '; mientras tanto, esos días suman el pago normal' : ''}.`;
}
export const textoFestivos = (datos, dias) => {
  const lista = dias.filter((d) => datos.festivos[d]);
  return lista.length ? `${lista.length === 1 ? 'Festivo oficial' : 'Festivos oficiales'}: ${lista.map((d) => `${corta(d)}, ${datos.festivos[d]}`).join('; ')}.` : '';
};
export const diasDe = (mes) => entre(`${mes}-01`, ultimoDelMes(`${mes}-01`));
export const diasDeSemana = (lunes) => entre(lunes, sumarDias(lunes, 6));

/* ---------- la hoja de un día ---------- */

/** Las marcas que se pueden poner ese día, con la normal primero. */
export function opcionesDe(datos, fecha, dia) {
  const cual = { asignado: dia.asignado, festivo: !!datos.festivos[fecha] }, normal = marcaNormal(cual);
  return { normal, marcas: [normal, ...Object.keys(MARCAS).filter((m) => m !== normal && aplica(m, cual))] };
}
/** Lo que pasa con esa marca, antes de guardarla. `ajuste` (centavos) solo existe en un día cerrado: lo que se movería en el libro. */
export function efectoDe(datos, fecha, dia, marca) {
  const importe = pagoDelDia(marca, dia.pago_dia, fecha, datos.reglas);
  return { importe, trabajado: MARCAS[marca].trabajado, falta: MARCAS[marca].falta, confirmar: porConfirmar(marca, fecha, datos.reglas), ajuste: dia.cerrado ? importe - dia.importe : null };
}
const si = (v) => (v ? 'sí' : 'no');
export function efectoHtml(datos, fecha, dia, marca) {
  const e = efectoDe(datos, fecha, dia, marca);
  const falta = { festivo: 'cuánto se paga el festivo trabajado', dominical: 'la prima dominical' };
  return `<span>Suma al sueldo: <b>${pesos(e.importe)}</b></span><span>Cuenta como trabajado: <b>${si(e.trabajado)}</b></span><span>Cuenta como falta: <b>${si(e.falta)}</b></span>`
    + (e.confirmar.length ? `<span class="confirmar">Falta confirmar ${e.confirmar.map((c) => falta[c]).join(' y ')}: por ahora suma el pago normal.</span>` : '')
    + (e.ajuste === null ? '' : `<span class="ajuste">${e.ajuste ? `Al guardar, el libro recibe <b>${e.ajuste > 0 ? '+' : ''}${pesos(e.ajuste)}</b>.` : 'Al guardar, el dinero de ese día no cambia.'}</span>`);
}
/** Qué quiere decir guardar una marca ese día, según si el reloj ya lo cerró, lo va a cerrar o no le toca. */
export function avisoDelDia(datos, fecha, dia) {
  if (dia.cerrado) return { clase: 'cerrado', texto: `El reloj ya cerró este día: en el libro vale ${pesos(dia.importe)}. Si lo cambias se anota la diferencia; no se borra nada.` };
  if (!datos.reloj.desde) return { clase: '', texto: 'El reloj está apagado: esto queda anotado y no mueve dinero.' };
  if (fecha < datos.reloj.desde) return { clase: '', texto: 'Es anterior al arranque del reloj: queda anotado y no mueve dinero.' };
  return { clase: '', texto: fecha < datos.hoy ? 'El reloj lo cierra en su siguiente corrida.' : 'Día sin cerrar: el reloj lo cierra la madrugada siguiente.' };
}
/** La nota se guarda con la marca; lo normal no lleva marca, así que ahí no se pide. */
export function hojaHtml(datos, persona, fecha, cuando) {
  const dia = persona.dias[fecha], { normal, marcas } = opcionesDe(datos, fecha, dia), aviso = avisoDelDia(datos, fecha, dia);
  const elegida = marcas.includes(dia.marca) ? dia.marca : normal;
  const tienda = datos.tiendas.find((t) => t.clave === persona.tienda)?.nombre;
  return `<h3 id="dia-titulo">${escapar(persona.nombre)}<small>${escapar([mayuscula(diaLargo(fecha)), tienda, datos.festivos[fecha] && `festivo oficial: ${datos.festivos[fecha]}`].filter(Boolean).join(' · '))}</small></h3>
    <p class="aviso-dia ${aviso.clase}">${escapar(aviso.texto)}</p>
    <fieldset class="opts" data-normal="${normal}"><legend class="solo-lector">Marca del día</legend>${marcas.map((m) => `<label class="opt m-${m}"><input type="radio" name="marca" value="${m}"${m === elegida ? ' checked' : ''}><i aria-hidden="true"></i><span>${MARCAS[m].nombre}${m === normal ? '<small>lo normal para ese día</small>' : ''}</span></label>`).join('')}</fieldset>
    <div class="efecto" id="dia-efecto" aria-live="polite">${efectoHtml(datos, fecha, dia, elegida)}</div>
    ${datos.dia_tienda_desde && fecha >= datos.dia_tienda_desde ? `<label class="campo-alto">Trabajó en<select name="tienda" data-antes="${escapar(dia.trabajo_en ?? '')}"><option value="">Su tienda</option>${datos.tiendas.map((t) => `<option value="${escapar(t.clave)}"${t.clave === dia.trabajo_en ? ' selected' : ''}>${escapar(t.nombre)}</option>`).join('')}</select></label>
    <p class="nota">Si ese día cubrió en otra tienda, cuenta para el bono de esa tienda.</p>` : ''}
    <label class="campo-alto" id="dia-nota"${elegida === normal ? ' hidden' : ''}>Nota (opcional)<input name="nota" maxlength="200" autocomplete="off" value="${escapar(dia.nota ?? '')}"></label>
    <p class="nota">${dia.anotada ? `Lo aprobó ${escapar(dia.por)}, ${escapar(cuando(dia.cuando))}. Si lo cambias, queda a tu nombre.` : 'Anotarlo es aprobarlo: queda guardado quién y cuándo.'}</p>`;
}
