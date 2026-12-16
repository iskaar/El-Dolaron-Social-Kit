// node --test src/reportes-dia-js.test.ts
// Las funciones puras de la vista Día (#1139): del JSON de GET /api/reportes/dia (con cifras inventadas que cumplen el contrato) al HTML, sin navegador.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  nombreDia, diaSemanaDe, esCompleto, horaCorte, textoCorte, tituloMismoDia, encabezadoDia, textoContexto, tarjetasDia, tarjetasDiaHtml,
  datosMismoDia, graficaMismoDia, tablaMismoDia, notaMismoDia, rangoHoras, datosRitmo, graficaRitmo, graficaHoras, tablaRitmo, lecturaRitmo,
  cambioSucursal, sucursalesHtml, tablaSucursales, lecturaMeta, metaDeProyeccion, ritmoEnPesos, barraMeta, renglonesMeta, metasHtml, tablaMetas,
  metaMesHtml, tablaMetaMes, vistaDia, graficaDe, NOTA_METAS, SEMANAS_DIA, REFRESCO_MS,
  ESTIMACION_DIA_PENDIENTE, ESTIMACION_SEMANA_PENDIENTE, textoCierreDia, sinEstimacionSemana, conHistoria,
  subtituloMetas, hastaCuandoSemana, historiaSemana, diaAvanceSemana,
} from '../public/reportes-dia.js';

/* ---------- una respuesta de ejemplo que cumple el contrato ---------- */

const PERFIL = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 80000, 150000, 210000, 260000, 240000, 230000, 250000, 300000, 280000, 190000, 90000, 0, 0, 0];
const escala = (k: number) => PERFIL.map((v) => Math.round(v * k));
const suma = (a: number[]) => a.reduce((s, v) => s + v, 0);
const hasta = (a: number[], corte: number) => a.reduce((s, v, h) => s + (h < Math.floor(corte) ? v : h === Math.floor(corte) ? Math.round((v * (corte % 1))) : 0), 0);
const tickets = (a: number[]) => a.map((v) => Math.round(v / 35000));

type Opciones = { esHoy?: boolean; tienda?: string; configurada?: boolean; semanas?: number; sinHistoria?: boolean; corte?: string };

function escalones(linea: number, tope: number, pb: number, ventas: number) {
  return [1, 2, 3, 4].map((n) => {
    const valor = linea + Math.floor(((tope - linea) * n) / 4);
    return { n, valor, bono: Math.floor(((valor - linea) * pb) / 10_000), lograda: ventas >= valor };
  });
}
function filaMeta(tienda: string, nombre: string, ventas: number, linea: number, proyeccion: number | null, dia: number, restantes: number, configurada: boolean) {
  const ritmo = Math.round((Math.min(Math.max(dia, 1), 7) * 100) / 7);
  const metas = configurada ? escalones(linea, 12_000_000, 500, ventas) : [];
  const logradas = metas.filter((m) => m.lograda);
  const sig = metas.find((m) => !m.lograda) ?? null;
  const pct = sig ? Math.floor((ventas * 100) / sig.valor) : 100;
  return {
    tienda, nombre, ventas, linea, metas,
    meta_lograda: logradas.at(-1)?.n ?? 0, bolsa: logradas.at(-1)?.bono ?? 0,
    siguiente: sig ? { n: sig.n, falta: sig.valor - ventas, por_dia: restantes ? Math.ceil((sig.valor - ventas) / restantes) : null } : null,
    proyeccion: restantes ? proyeccion : null,
    por_delante: metas.length ? (!sig || pct >= ritmo) : false,
  };
}

function ejemplo({ esHoy = true, tienda = '', configurada = true, semanas = 4, sinHistoria = false, corte = '13:37' }: Opciones = {}) {
  const [hh, mm] = corte.split(':').map(Number);
  const corteH = esHoy ? hh + mm / 60 : 24;
  const hoyPorHora = esHoy ? PERFIL.map((v, h) => (h < hh ? Math.round(v * 1.14) : h === hh ? Math.round((v * 1.14 * mm) / 60) : 0)) : escala(1.08);
  const factores = [1.05, 0.92, 0, 1.1, 0.97, 1.02, 0.88, 1.0, 1.04, 0.95, 0.99, 1.01].slice(0, semanas);
  const pasados = factores.map((k, i) => {
    const por_hora = sinHistoria ? escala(0) : escala(k);
    const t = tickets(por_hora);
    return {
      fecha: new Date(Date.parse('2026-12-15T12:00:00Z') - (i + 1) * 7 * 86_400_000).toISOString().slice(0, 10),
      ventas: suma(por_hora), tickets: suma(t), piezas: suma(t) * 3,
      a_esta_hora: esHoy ? hasta(por_hora, corteH) : suma(por_hora), tickets_a_esta_hora: esHoy ? hasta(t, corteH) : suma(t),
      por_hora, cuenta: suma(t) > 0,
    };
  });
  const validos = pasados.filter((p) => p.cuenta);
  const prom = (f: (p: typeof pasados[number]) => number) => (validos.length ? Math.round(suma(validos.map(f)) / validos.length) : 0);
  const promedio = {
    dias_validos: validos.length, ventas: prom((p) => p.ventas), tickets: prom((p) => p.tickets), piezas: prom((p) => p.piezas),
    a_esta_hora: prom((p) => p.a_esta_hora), tickets_a_esta_hora: prom((p) => p.tickets_a_esta_hora),
    por_hora: PERFIL.map((_, h) => prom((p) => p.por_hora[h])),
  };
  const dia = { fecha: '2026-12-15', ventas: suma(hoyPorHora), tickets: suma(tickets(hoyPorHora)), piezas: suma(tickets(hoyPorHora)) * 3, por_hora: hoyPorHora, tickets_por_hora: tickets(hoyPorHora) };
  // El servidor no proyecta con menos del 15 % de lo que se vende normalmente en el día (MIN_FRACCION_PROYECCION).
  const alcanza = (parte: number, todo: number) => parte > 0 && parte * 100 >= 15 * todo;
  const proyeccion_dia = esHoy && alcanza(promedio.a_esta_hora, promedio.ventas) ? Math.round((dia.ventas * promedio.ventas) / promedio.a_esta_hora) : null;
  const reparto = [['soledad', 'Soledad', 0.5, 4], ['salk', 'Avenida Salk', 0.3, 3], ['romero', 'Coronel Romero', 0.2, 1]] as const;
  let resto = dia.ventas;
  const tiendas = reparto.map(([clave, nombre, k, dv], i) => {
    const ventas = i === reparto.length - 1 ? resto : Math.round(dia.ventas * k);
    resto -= ventas;
    const a = Math.round(promedio.a_esta_hora * k * (clave === 'romero' ? 0.6 : 1));
    return { tienda: clave, nombre, ventas, tickets: Math.round(dia.tickets * k), a_esta_hora_prom: a, ventas_prom: Math.round(promedio.ventas * k), dias_validos: Math.min(dv, validos.length),
      hace_una_semana: Math.round(pasados[0].a_esta_hora * k), proyeccion_dia: esHoy && alcanza(a, Math.round(promedio.ventas * k)) ? Math.round((ventas * promedio.ventas * k) / a) : null };
  });
  const restantes = esHoy ? 6 : 0;
  const semanaFilas = [
    filaMeta('soledad', 'Soledad', 2_950_000, 6_000_000, 9_516_129, 2, restantes, configurada),
    filaMeta('salk', 'Avenida Salk', 5_600_000, 3_000_000, 15_000_000, 2, restantes, configurada),
    filaMeta('romero', 'Coronel Romero', 700_000, 2_000_000, null, 2, restantes, configurada),
  ];
  const mesFilas = [
    { tienda: 'soledad', nombre: 'Soledad', meta: 30_000_000, ventas: 15_000_000, avance_pct: 50, proyeccion: 31_000_000 },
    { tienda: 'salk', nombre: 'Avenida Salk', meta: 0, ventas: 9_000_000, avance_pct: 0, proyeccion: 18_600_000 },
    { tienda: 'romero', nombre: 'Coronel Romero', meta: 10_000_000, ventas: 2_500_000, avance_pct: 25, proyeccion: 5_166_667 },
  ];
  const solo = <T extends { tienda: string }>(filas: T[]) => (tienda ? filas.filter((f) => f.tienda === tienda) : filas);
  return {
    fecha: '2026-12-15', dia_semana: 2, es_hoy: esHoy, corte: esHoy ? corte : '24:00', tienda, semanas,
    dia, pasados, promedio, proyeccion_dia,
    tiendas: tienda ? null : tiendas,   // con tienda elegida llega null
    metas: {
      semana: { lunes: '2026-12-14', dia: 2, dias_restantes: restantes, ritmo_pct: 29, configurada, tiendas: solo(semanaFilas) },
      mes: { mes: '2026-12', tiendas: solo(mesFilas) },
    },
  };
}

/* ---------- textos ---------- */

test('nombres de día, corte y títulos: «Martes contra martes pasados», «Sábado contra sábados pasados»', () => {
  assert.equal(nombreDia(2), 'martes');
  assert.equal(nombreDia(6, true), 'sábados');
  assert.equal(diaSemanaDe('2026-12-15'), 2);
  assert.equal(diaSemanaDe('2026-12-20'), 7);
  const d = ejemplo();
  assert.equal(tituloMismoDia(d), 'Martes contra martes pasados');
  assert.equal(tituloMismoDia({ ...d, dia_semana: 6 }), 'Sábado contra sábados pasados');
  assert.equal(tituloMismoDia({ ...d, dia_semana: 3 }), 'Miércoles contra miércoles pasados');
  assert.equal(esCompleto(d), false);
  assert.ok(Math.abs(horaCorte(d) - (13 + 37 / 60)) < 1e-9);
  assert.equal(textoCorte(d), 'hasta las 13:37');
  const pasado = ejemplo({ esHoy: false });
  assert.equal(esCompleto(pasado), true);
  assert.equal(horaCorte(pasado), 24);
  assert.equal(textoCorte(pasado), 'el día completo');
  assert.deepEqual(SEMANAS_DIA, [4, 8, 12]);
  assert.equal(REFRESCO_MS, 300_000);
});

test('el encabezado de arriba dice qué día se ve y contra qué, sin esperar la respuesta (el periodo no aplica)', () => {
  assert.deepEqual(encabezadoDia('2026-12-15', 4, true), { etiqueta: 'Hoy', texto: 'martes 15 dic 2026', contra: 'Contra los 4 martes anteriores, a la misma hora' });
  assert.deepEqual(encabezadoDia('2026-12-12', 8, false), { etiqueta: 'Día', texto: 'sábado 12 dic 2026', contra: 'Contra los 8 sábados anteriores' });
});

test('el contexto: hasta qué hora, cuántos días forman el promedio y el refresco', () => {
  const d = ejemplo();
  const t = textoContexto(d, { actualizado: '15 dic 2026, 1:37 p.m.' });
  assert.match(t, /^Hoy, martes, 15 de diciembre de 2026, hasta las 13:37 \(hora de la tienda\)/);
  assert.match(t, /los 4 martes anteriores/);
  assert.match(t, /3 martes tuvieron ventas y forman el promedio; los días sin ventas no cuentan/);
  assert.match(t, /Todas las tiendas\./);
  assert.match(t, /Se actualiza cada 5 minutos mientras la ves \(última: 15 dic 2026, 1:37 p\.m\.\)/);
  const p = textoContexto(ejemplo({ esHoy: false }), { nombreTienda: 'Soledad' });
  assert.match(p, /^Martes, 15 de diciembre de 2026, día completo, contra el día completo/);
  assert.match(p, /Solo Soledad\./);
  assert.doesNotMatch(p, /Se actualiza/);
  assert.match(textoContexto(ejemplo({ sinHistoria: true })), /Ninguno de esos martes tuvo ventas: no hay promedio/);
});

/* ---------- 1. tarjetas ---------- */

test('tarjetas: cada cifra contra el promedio a esta hora y contra hace una semana, con el vocabulario de todas las vistas', () => {
  const d = ejemplo();
  const k = tarjetasDia(d);
  assert.deepEqual(k.map((x) => x.clave), ['ventas', 'tickets', 'ticket', 'piezas', 'cierre']);
  const html = tarjetasDiaHtml(k);
  assert.equal(html.match(/class="tarjeta kpi/g)!.length, 5);
  assert.match(html, /vs promedio a esta hora/);
  assert.match(html, /vs el martes 8 dic a esta hora/);
  const ventas = k[0].comparaciones;
  assert.equal(ventas[0].cambio.direccion, 'sube', 'hoy va 14 % arriba del perfil');
  assert.match(k[0].pie, /Promedio a esta hora: \$[\d,]+\.\d\d · del día completo/);
  // piezas: los días pasados solo traen el día completo, a media jornada no se comparan
  assert.equal(k[3].comparaciones.length, 1);
  assert.match(k[3].comparaciones[0].delta, /Se comparan al cerrar el día/);
  // el cierre de hoy va rotulado como estimación
  assert.match(k[4].etiqueta, /estimación/);
  assert.equal(k[4].valor.startsWith('$'), true);
  assert.match(k[4].pie, /^Estimación:/);
});

test('tarjetas de un día pasado: todo contra el día completo, piezas incluidas, y sin cierre estimado', () => {
  const k = tarjetasDia(ejemplo({ esHoy: false }));
  assert.deepEqual(k.map((x) => x.clave), ['ventas', 'tickets', 'ticket', 'piezas']);
  assert.equal(k[3].comparaciones.length, 2);
  assert.ok(k[3].comparaciones[0].cambio, 'las piezas sí se comparan con el día completo');
  assert.match(tarjetasDiaHtml(k), /vs promedio de los martes/);
  assert.match(tarjetasDiaHtml(k), /vs el martes 8 dic</);
});

test('sin días con ventas no hay promedio ni estimación, y se dice por qué', () => {
  const d = ejemplo({ sinHistoria: true });
  const k = tarjetasDia(d);
  assert.equal(d.proyeccion_dia, null);
  assert.equal(k[0].comparaciones[0].delta, 'Sin martes anteriores con ventas para comparar');
  assert.match(k[0].comparaciones[1].delta, /El martes 8 dic no hubo ventas/);
  assert.equal(k[4].valor, 'Sin estimación');
  assert.match(k[4].pie, /Sin martes anteriores con ventas/);
});

test('a primera hora no hay estimación (menos del 15 % de lo normal): se lee «aparece cuando avance el día», no como error', () => {
  const d = ejemplo({ corte: '10:20' });
  assert.equal(d.proyeccion_dia, null);
  assert.ok(d.promedio.dias_validos > 0);
  const k = tarjetasDia(d).find((x) => x.clave === 'cierre')!;
  assert.equal(k.valor, 'Aún no');
  assert.match(k.pie, /^La estimación aparece cuando avance el día/);
  assert.equal(textoCierreDia(null, 3), ESTIMACION_DIA_PENDIENTE);
  assert.equal(textoCierreDia(123456, 3), '$1,234.56 (estimación)');
  assert.equal(textoCierreDia(null, 0), 'Sin días anteriores con ventas para estimar');
  assert.match(notaMismoDia(d), /La estimación aparece cuando avance el día\./);
  assert.match(tablaSucursales(d), /Cuando avance el día/);
  assert.match(sucursalesHtml(d), /Cierre: La estimación aparece cuando avance el día/);
  assert.doesNotMatch(graficaMismoDia(d, 500), /dia-estimado/);
});

test('el lunes temprano la semana no trae estimación: «aparece cuando avance la semana»; una tienda sin historia lo dice distinto', () => {
  const d = ejemplo();
  const s = { ...d.metas.semana, dia: 1 };
  const t = { ...s.tiendas[0], proyeccion: null };
  assert.match(renglonesMeta(t, s, true).map((x) => x.texto).join('\n'), /Cierre de la semana: la estimación aparece cuando avance la semana/);
  assert.match(renglonesMeta(t, s, false).map((x) => x.texto).join('\n'), /sin estimación \(no hay semanas anteriores con ventas\)/);
  assert.equal(sinEstimacionSemana(s, null), 'la estimación aparece cuando avance la semana');
  // Sin saber la historia, la sospecha depende de cuánto avanzó la semana HASTA HOY (no del día elegido): el jueves ya debería haber estimación.
  assert.equal(sinEstimacionSemana({ ...s, dias_restantes: 4 }, null), 'sin estimación (no hay semanas anteriores con ventas)');
  assert.equal(sinEstimacionSemana({ ...s, dia: 4 }, null), 'la estimación aparece cuando avance la semana', 'hoy es martes aunque se vea otro día');
  assert.equal(conHistoria(d, 'romero'), true);
  assert.equal(conHistoria({ ...d, tiendas: d.tiendas!.map((x) => (x.tienda === 'romero' ? { ...x, dias_validos: 0 } : x)) }, 'romero'), false);
  assert.equal(conHistoria(ejemplo({ tienda: 'salk' }), 'salk'), true);
  assert.equal(ESTIMACION_SEMANA_PENDIENTE, 'La estimación aparece cuando avance la semana');
});

test('semanas_historia decide si la semana no tiene con qué estimar; sin el campo, lo de antes', () => {
  const d = ejemplo();
  const s = { ...d.metas.semana, dias_restantes: 4, ritmo_pct: 57 };   // jueves: ya pasó el martes
  const t = { ...s.tiendas[0], proyeccion: null };
  const cierre = (fila: object, alterno: boolean | null) => renglonesMeta(fila, s, alterno).map((x) => x.texto).find((x) => x.startsWith('Cierre'));
  // 0 semanas con ventas: sin historia, aunque la tienda sí tenga días con ventas (`dias_validos`)
  assert.equal(cierre({ ...t, semanas_historia: 0 }, true), 'Cierre de la semana: sin estimación (no hay semanas anteriores con ventas)');
  // con semanas con ventas y sin proyección: la semana aún no avanza lo suficiente, aunque `dias_validos` diga otra cosa
  assert.equal(cierre({ ...t, semanas_historia: 3 }, false), 'Cierre de la semana: la estimación aparece cuando avance la semana');
  assert.equal(cierre({ ...t, semanas_historia: 3 }, null), 'Cierre de la semana: la estimación aparece cuando avance la semana');
  // sin el campo: lo que digan sus días, y si no se sabe, cuánto avanzó la semana
  assert.equal(cierre(t, true), 'Cierre de la semana: la estimación aparece cuando avance la semana');
  assert.equal(cierre(t, false), 'Cierre de la semana: sin estimación (no hay semanas anteriores con ventas)');
  assert.equal(historiaSemana({ semanas_historia: 0 }, true), false);
  assert.equal(historiaSemana({ semanas_historia: 2 }, false), true);
  assert.equal(historiaSemana({}, null), null);
  assert.equal(historiaSemana({ semanas_historia: null }, true), true);
  // la tabla usa lo mismo
  const filas = d.metas.semana.tiendas.map((x) => ({ ...x, proyeccion: null, semanas_historia: x.tienda === 'romero' ? 0 : 4 }));
  const tabla = tablaMetas({ ...d, metas: { ...d.metas, semana: { ...d.metas.semana, tiendas: filas } } });
  assert.equal(tabla.match(/La estimación aparece cuando avance la semana/g)!.length, 2);
  assert.equal(tabla.match(/Sin estimación \(no hay semanas anteriores con ventas\)/g)!.length, 1);
});

test('un día pasado de la semana en curso: el avance de la semana es hasta hoy, y se dice', () => {
  // hoy es jueves 17 dic; se ve el martes 15: `semana.dia` es el martes, pero las ventas, el ritmo y lo que falta van hasta hoy
  const d = ejemplo({ esHoy: false });
  d.metas.semana = { ...d.metas.semana, dia: 2, dias_restantes: 4, ritmo_pct: 57 };
  assert.equal(diaAvanceSemana(d.metas.semana), 4);
  const sub = subtituloMetas(d);
  assert.equal(sub, 'lunes a domingo, 14 dic – 20 dic · día 4 de 7 · 4 días quedan contando hoy');
  assert.doesNotMatch(sub, /día 2 de 7/);
  assert.equal(hastaCuandoSemana(d), 'La semana sigue abierta: sus ventas, el ritmo y lo que falta van hasta hoy, jueves, no hasta el martes 15 dic que se ve arriba.');
  assert.ok(metasHtml(d).includes(hastaCuandoSemana(d)), 'la nota se ve bajo las metas');
  // hoy: hasta la hora del corte
  const h = ejemplo();
  assert.equal(subtituloMetas(h), 'lunes a domingo, 14 dic – 20 dic · día 2 de 7 · 6 días quedan contando hoy');
  assert.equal(hastaCuandoSemana(h), 'Las ventas de la semana llegan hasta las 13:37 de hoy.');
  // semana cerrada: nada que avisar
  const c = ejemplo({ esHoy: false });
  assert.match(subtituloMetas(c), /semana cerrada$/);
  assert.equal(hastaCuandoSemana(c), '');
  // sin bono configurado, la nota también lo dice (las ventas de la semana se siguen viendo)
  const sinBono = ejemplo({ esHoy: false, configurada: false });
  sinBono.metas.semana = { ...sinBono.metas.semana, dias_restantes: 4 };
  assert.match(metasHtml(sinBono), /La semana sigue abierta/);
});

test('hace una semana cerrada: no se compara contra un cero', () => {
  const d = ejemplo();
  d.pasados[0] = { ...d.pasados[0], ventas: 0, tickets: 0, piezas: 0, a_esta_hora: 0, tickets_a_esta_hora: 0, por_hora: PERFIL.map(() => 0), cuenta: false };
  const k = tarjetasDia(d);
  assert.equal(k[0].comparaciones[1].delta, 'El martes 8 dic no hubo ventas: no se compara');
});

/* ---------- 2. el mismo día, semanas pasadas ---------- */

test('mismo día: de la semana más vieja a hoy, con la parte «a esta hora» y los días sin ventas marcados', () => {
  const d = ejemplo();
  const m = datosMismoDia(d);
  assert.deepEqual(m.columnas.map((c) => c.etiqueta), ['17 nov', '24 nov', '1 dic', '8 dic', 'Hoy']);
  assert.equal(m.columnas[1].cuenta, false);
  assert.equal(m.promedio, d.promedio.a_esta_hora);
  assert.equal(m.estimacion, d.proyeccion_dia);
  const svg = graficaMismoDia(d, 600);
  assert.match(svg, /<svg class="svg-grafica"/);
  assert.match(svg, /Sin ventas, No cuenta para el promedio/, 'el día cerrado lo dice en su globo');
  assert.match(svg, />⊘</);
  assert.match(svg, /var\(--dia-resto\)/, 'el resto de cada día pasado, aparte');
  assert.match(svg, /class="dia-estimado"/);
  assert.match(svg, /Cierre estimado: \$[\d,]+\.\d\d \(estimación\)/);
  assert.equal(svg.match(/class="hit pasiva"/g)!.length, 5);
  const tabla = tablaMismoDia(d);
  assert.match(tabla, /Ventas hasta las 13:37/);
  assert.match(tabla, /No: sin ventas/);
  assert.match(tabla, /Promedio \(3 martes con ventas\)/);
  assert.match(notaMismoDia(d), /⊘ 24 nov: sin ventas, no cuenta para el promedio/);
});

test('mismo día de un día pasado: una sola parte (el día completo) y sin estimación', () => {
  const d = ejemplo({ esHoy: false, semanas: 12 });
  const m = datosMismoDia(d);
  assert.equal(m.columnas.length, 13);
  assert.equal(m.columnas.at(-1)!.etiqueta, '15 dic');
  assert.equal(m.estimacion, null);
  const svg = graficaMismoDia(d, 380);
  assert.doesNotMatch(svg, /--dia-resto/);
  assert.doesNotMatch(svg, /dia-estimado/);
  assert.doesNotMatch(tablaMismoDia(d), /Ventas hasta las/);
  assert.match(graficaMismoDia(ejemplo({ sinHistoria: true, esHoy: false }), 380), /class="svg-grafica"/, 'el día sí vendió: hay columna');
});

/* ---------- 3. ritmo por hora ---------- */

test('ritmo: el acumulado de hoy se corta en el corte; el promedio y hace una semana siguen el día completo', () => {
  const d = ejemplo();
  const r = datosRitmo(d);
  assert.deepEqual([r.desde, r.hasta], [10, 20]);
  assert.equal(r.limites.length, 12);
  assert.equal(r.hoy[0], 0);
  assert.equal(r.hoy[3], d.dia.por_hora[10] + d.dia.por_hora[11] + d.dia.por_hora[12], 'a las 13:00 lleva lo de 10, 11 y 12');
  assert.equal(r.hoy[4], null, 'las 14:00 todavía no llegan: no es un cero');
  assert.deepEqual(r.puntoCorte, { x: 13 + 37 / 60, v: d.dia.ventas });
  assert.equal(r.promedio.at(-1), d.promedio.ventas, 'el promedio acumulado cierra en el promedio del día');
  assert.equal(r.porHora.hoy[3], d.dia.por_hora[13], 'la hora en curso trae lo que lleva');
  assert.ok(d.dia.por_hora[13] > 0);
  assert.equal(r.porHora.hoy[4], null);
  const svg = graficaRitmo(d, 600);
  assert.match(svg, /class="dia-l-hoy"/);
  assert.match(svg, /class="dia-l-prom"/);
  assert.match(svg, /class="dia-l-semana"/);
  assert.match(svg, /class="dia-ahora"/);
  assert.match(svg, /Hasta las 15:00, Hoy: aún no/);
  assert.match(graficaHoras(d, 600), /dia-en-curso/);
  const t = tablaRitmo(d);
  assert.match(t, /14:00–15:00<\/td><td class="num">—<\/td>/);
  assert.match(lecturaRitmo(d), /^Hoy, hasta las 13:37, \$[\d,]+\.\d\d: ▲ \+[\d.]+% contra el promedio a esta hora/);
});

test('corte en punto (14:00): lo vendido en ese minuto sale en la línea, en su columna y en la tabla, igual que en la tarjeta', () => {
  const d = ejemplo({ corte: '14:00' });
  d.dia.por_hora[14] = 5_000;   // una venta de $50 a las 14:00:20
  d.dia.ventas += 5_000;
  const r = datosRitmo(d);
  assert.equal(r.puntoCorte!.v, d.dia.ventas, 'la línea termina en lo mismo que dice la tarjeta');
  assert.ok(r.puntoCorte!.x > 14 && r.puntoCorte!.x < 14.1);
  assert.equal(r.hoy[r.limites.indexOf(14)], d.dia.ventas - 5_000, 'a las 14:00 en punto, lo de antes');
  assert.equal(r.hoy[r.limites.indexOf(15)], null);
  assert.equal(r.porHora.hoy[r.horas.indexOf(14)], 5_000, 'la hora del corte es la hora en curso');
  assert.equal(r.porHora.hoy[r.horas.indexOf(15)], null);
  const fila = tablaRitmo(d).split('<tr>').find((x) => x.includes('14:00–15:00'))!;
  assert.match(fila, /<td class="num">\$50\.00<\/td>/);
  const total = (d.dia.ventas / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  assert.ok(fila.includes(`$${total}`), 'el acumulado de la hora en curso es todo lo vendido');
  assert.match(graficaHoras(d, 600), /dia-en-curso/);
  assert.match(graficaRitmo(d, 600), /class="dia-ahora"/);
  // sin venta en ese minuto, la línea igual llega a lo de la tarjeta
  const e = ejemplo({ corte: '14:00' });
  assert.equal(datosRitmo(e).puntoCorte!.v, e.dia.ventas);
});

test('ritmo de un día completo: sin corte, sin «ahora», la línea llega al final', () => {
  const d = ejemplo({ esHoy: false });
  const r = datosRitmo(d);
  assert.equal(r.puntoCorte, null);
  assert.equal(r.hoy.at(-1), d.dia.ventas);
  assert.doesNotMatch(graficaRitmo(d, 500), /dia-ahora/);
  assert.equal(rangoHoras({ ...d, dia: { ...d.dia, por_hora: PERFIL.map(() => 0) }, promedio: { ...d.promedio, por_hora: PERFIL.map(() => 0) }, pasados: [] }).desde, 9, 'sin ventas, de 9 a 21');
});

/* ---------- 4. por sucursal ---------- */

test('por sucursal: cada tienda contra su propio promedio a esta hora, con el % escrito; la que abrió hace poco lo dice', () => {
  const d = ejemplo();
  const html = sucursalesHtml(d);
  assert.equal(html.match(/class="dia-suc-fila"/g)!.length, 3);
  assert.match(html, /Coronel Romero/);
  assert.match(html, /class="chip (bien|mal|neu)">[▲▼=] [+−]?[\d.]+%/);
  const sin = cambioSucursal({ ...d.tiendas![2], dias_validos: 0 }, d);
  assert.deepEqual(sin, { texto: 'Sin martes anteriores con ventas', tono: 'neu' });
  const t = tablaSucursales(d);
  assert.match(t, /Promedio a esta hora/);
  assert.match(t, /<td>Total<\/td><td class="num">\$/);
  const filas = d.tiendas!;
  assert.equal(filas.reduce((s, f) => s + f.ventas, 0), d.dia.ventas, 'el ejemplo cuadra como pide el contrato');
});

test('con una tienda elegida no hay panel por sucursal y las metas son solo de esa', () => {
  const d = ejemplo({ tienda: 'salk' });
  const html = vistaDia(d, { nombreTienda: 'Avenida Salk' });
  assert.doesNotMatch(html, /id="dia-tiendas"/);
  assert.match(html, /Solo Avenida Salk\./);
  assert.equal(html.match(/class="dia-meta"/g)!.length, 1);
  assert.match(html, /class="dia-metas una"/);
  assert.match(vistaDia(ejemplo()), /id="dia-tiendas"/);
});

/* ---------- 5. metas ---------- */

test('metas de la semana: «Meta 1 lograda · faltan $X para Meta 2 ($Y por día)», la bolsa, el ritmo de la caja y la estimación', () => {
  const d = ejemplo();
  const s = d.metas.semana;
  const [soledad, salk, romero] = s.tiendas;
  assert.equal(lecturaMeta(salk, s), 'Meta 1 lograda · faltan $19,000.00 para Meta 2 ($3,166.67 por día)');
  assert.equal(lecturaMeta(soledad, s), 'Ninguna meta lograda · faltan $45,500.00 para Meta 1 ($7,583.34 por día)');
  assert.equal(ritmoEnPesos(salk, s), Math.round((29 * 7_500_000) / 100), 'el ritmo es el de la caja: ritmo_pct de la meta que sigue');
  assert.equal(metaDeProyeccion(salk), 4);
  assert.equal(metaDeProyeccion(soledad), 2);
  const r = renglonesMeta(salk, s).map((x) => x.texto);
  assert.equal(r[0], '▲ Por delante del ritmo');
  assert.match(r.join('\n'), /Bolsa alcanzada: \$1,125\.00/);
  assert.match(r.join('\n'), /Cierre estimado de la semana: \$150,000\.00 \(estimación\) · llegaría a La grande/);
  const rr = renglonesMeta(romero, s, false).map((x) => x.texto).join('\n');   // abrió hace poco: sin semanas anteriores con ventas
  assert.match(rr, /▼ Por detrás del ritmo/);
  assert.match(rr, /Sin bono todavía: Meta 1 paga \$\d/);
  assert.match(rr, /Le faltan \$13,000\.00 para la venta mínima/);
  assert.match(rr, /sin estimación \(no hay semanas anteriores con ventas\)/);
  const barra = barraMeta(salk, s);
  assert.match(barra, /role="img" aria-label="Avenida Salk: \$56,000\.00 de \$120,000\.00 \(La grande\)/);
  assert.equal(barra.match(/class="tope-meta/g)!.length, 5, 'venta mínima y las cuatro metas');
  assert.match(barra, /class="ritmo-meta"/);
  assert.match(barra, /class="proy"/);
  assert.match(barra, /<span class="largo">La grande<\/span><span class="corto">LG<\/span>/);
  const html = metasHtml(d);
  assert.ok(html.includes(NOTA_METAS), 'la nota de revendedoras y FEP se ve');
  assert.match(NOTA_METAS, /no cuentan las ventas de revendedoras y sí las de FEP, igual que el bono y la caja/);
  assert.match(tablaMetas(d), /<th class="num">La grande<\/th>/);
  assert.match(tablaMetas(d), /<td>Meta 2<\/td><td class="num">\$19,000\.00<\/td><td class="num">\$3,166\.67<\/td>/);
});

test('semana cerrada: «faltaron», sin ritmo ni estimación ni «por delante»', () => {
  const d = ejemplo({ esHoy: false });
  const s = d.metas.semana;
  assert.equal(lecturaMeta(s.tiendas[1], s), 'Meta 1 lograda · faltaron $19,000.00 para Meta 2');
  assert.equal(ritmoEnPesos(s.tiendas[1], s), null);
  assert.doesNotMatch(barraMeta(s.tiendas[1], s), /ritmo-meta/);
  const r = renglonesMeta(s.tiendas[1], s).map((x) => x.texto).join('\n');
  assert.doesNotMatch(r, /ritmo|Cierre estimado/);
});

test('La grande lograda: no hay siguiente meta', () => {
  const d = ejemplo();
  const s = d.metas.semana;
  const t = { ...s.tiendas[1], ventas: 12_500_000, metas: s.tiendas[1].metas.map((m) => ({ ...m, lograda: true })), meta_lograda: 4, bolsa: 450_000, siguiente: null, por_delante: true };
  assert.equal(lecturaMeta(t, s), 'La grande lograda: es la meta más alta de la semana');
  assert.equal(ritmoEnPesos(t, s), null);
});

test('bono sin configurar: lo dice y manda a /cm#bonos; las ventas de la semana se siguen viendo', () => {
  const d = ejemplo({ configurada: false });
  const html = metasHtml(d);
  assert.match(html, /El bono semanal por tienda no está configurado/);
  assert.match(html, /<a href="\/cm#bonos">Centro de mando → Bonos<\/a>/);
  assert.match(html, /Ventas de la semana/);
  assert.doesNotMatch(html, /dia-meta-barra/);
  assert.equal(tablaMetas(d), '');
  assert.equal(lecturaMeta(d.metas.semana.tiendas[0], d.metas.semana), null);
});

test('meta del mes: avance y estimación; sin meta, «Sin meta del mes» con el enlace a /cm', () => {
  const d = ejemplo();
  const html = metaMesHtml(d);
  assert.match(html, /50\.0 %/);
  assert.match(html, /cierre estimado \$310,000\.00 \(estimación, como en Resumen\)/);
  assert.match(html, /Sin meta del mes\. Se fija en <a href="\/cm">Centro de mando<\/a>/);
  assert.match(html, /Meta de ventas del mes · Avenida Salk/);
  assert.match(html, /con revendedoras/);
  assert.match(tablaMetaMes(d), /Sin meta/);
});

/* ---------- la vista ---------- */

test('la vista completa: paneles con «Ver tabla», huecos de gráfica y nombres escapados', () => {
  const d = ejemplo();
  d.tiendas![0].nombre = 'Soledad <b>';
  const html = vistaDia(d);
  for (const id of ['dia-mismo', 'dia-ritmo', 'dia-tiendas', 'dia-metas', 'dia-mes']) assert.match(html, new RegExp(`<article class="panel" id="${id}"`), id);
  assert.equal(html.match(/class="alterna"/g)!.length, 5);
  assert.equal(html.match(/data-grafica="/g)!.length, 3);
  assert.match(html, /<h4>Martes contra martes pasados/);
  assert.ok(!html.includes('Soledad <b>'));
  assert.ok(html.includes('Soledad &lt;b&gt;'));
  for (const clave of ['mismo', 'ritmo', 'horas']) assert.match(graficaDe(clave, d, 480), /<svg class="svg-grafica"/, clave);
  assert.equal(graficaDe('otra', d, 480), '');
});

test('/reportes: la pestaña «Día» va justo después de Resumen, con su sección, su CSS y sus controles', () => {
  const html = readFileSync('public/reportes.html', 'utf8');
  assert.match(html, /<a href="#resumen" data-v="resumen">Resumen<\/a>\s*<a href="#dia" data-v="dia">Día<\/a>/);
  assert.match(html, /<section class="vista" id="v-dia" data-vista="dia" aria-labelledby="h-dia" hidden>/);
  assert.match(html, /<link rel="stylesheet" href="\/reportes-dia.css">/);
  assert.match(html, /import \{ montarDia, encabezadoDia, SEMANAS_DIA, REFRESCO_MS \} from '\/reportes-dia.js';/);
  assert.match(html, /const VISTAS = \['resumen', 'dia',/);
  assert.match(html, /<input type="date" id="f-fecha">/);
  for (const n of SEMANAS_DIA) assert.match(html, new RegExp(`data-semanas="${n}"`));
  assert.match(html, /\/api\/reportes\/dia\?/);
});
