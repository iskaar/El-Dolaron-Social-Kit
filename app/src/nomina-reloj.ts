/**
 * Reloj de nómina (Issue #816): cada madrugada cierra el día anterior de cada persona activa. Supone que todos trabajan sus días asignados, salvo lo que
 * diga el calendario (`nomina_dias`). Las reglas son funciones puras en public/nomina-reglas.js; aquí solo se leen los días y se asientan.
 * APAGADO mientras `config.nomina_reloj_desde` esté vacía: la corrida lee esa llave y no escribe nada.
 *
 * El dinero sigue en el libro (`nomina_movimientos`), que nunca se borra ni se edita: el cierre suma con el mismo id del día trabajado manual
 * (`devengo:<persona>:<fecha>`) y una corrección escribe solo la diferencia. Lo que vale un día es la suma de sus devengos y ajustes.
 */
import { esMarca, MARCAS, aplica, diaDeSemana, festivoDe, marcaCerrada, marcaDelDia, marcaNormal, pagoDelDia, porConfirmar, reglasDePago } from '../public/nomina-reglas.js';
import { sumarDias } from '../public/graficas.js';
import { hoyTienda } from './reportes.ts';

type Marca = keyof typeof MARCAS;
export type ReglasPago = { festivo: number | null; dominical: number | null; minimo: number | null };

const RELOJ = 'reloj';
/** Días-persona por escritura: el JSON de una tanda queda muy por debajo del límite de D1 y cada tanda se confirma completa. */
const TANDA = 500;
const VUELTAS = 20;
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});
export const fechaReal = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;

/** `desde`: '' = apagado (vacía, o algo que no es una fecha real). `checador`: con él encendido cuentan las entradas reales. */
export async function configReloj(env: Env): Promise<{ desde: string; checador: boolean; reglas: ReglasPago }> {
  const { results } = await env.DB.prepare(
    `select clave, valor from config where clave in ('nomina_reloj_desde', 'nomina_festivo_factor', 'nomina_prima_dominical_pb', 'salario_minimo_dia')
     union all select 'checador', cast(checador_activo as text) from nomina_config where id = 1`,
  ).all<{ clave: string; valor: string }>();
  const config = Object.fromEntries(results.map((f) => [f.clave, f.valor]));
  return { desde: fechaReal(config.nomina_reloj_desde) ? config.nomina_reloj_desde : '', checador: config.checador === '1', reglas: reglasDePago(config) };
}

/* ---------- cómo está un día ---------- */

/** Lo que hay escrito de un día. `movimientos` (cuántos devengos y ajustes) es su versión: el libro solo crece, así que el mismo número es el mismo libro. */
const ESTADO = (persona: string, fecha: string) => `
  coalesce((select d.marca from nomina_dias d where d.empleado_id = ${persona} and d.fecha = ${fecha}), '') as anotada,
  exists(select 1 from asistencias a where a.empleado_id = ${persona} and a.fecha = ${fecha}) as entrada,
  (select count(*) from nomina_movimientos m where m.empleado_id = ${persona} and m.fecha = ${fecha} and m.tipo in ('devengo', 'ajuste')) as movimientos,
  coalesce((select sum(m.importe) from nomina_movimientos m where m.empleado_id = ${persona} and m.fecha = ${fecha} and m.tipo in ('devengo', 'ajuste')), 0) as neto,
  coalesce((select m.importe from nomina_movimientos m where m.id = 'devengo:' || ${persona} || ':' || ${fecha}), 0) as devengado`;
/** Que el día siga como se leyó, dentro de la misma escritura: lo que se calculó con otros datos no se asienta. */
const SIGUE_IGUAL = (persona: string, fecha: string) => `
  (select count(*) from nomina_movimientos m where m.empleado_id = ${persona} and m.fecha = ${fecha} and m.tipo in ('devengo', 'ajuste')) = j.value->>'movimientos'
  and exists(select 1 from asistencias a where a.empleado_id = ${persona} and a.fecha = ${fecha}) = j.value->>'entrada'
  and coalesce((select d.marca from nomina_dias d where d.empleado_id = ${persona} and d.fecha = ${fecha}), '') = j.value->>'anotada'`;

interface DiaLeido {
  id: string; fecha: string; dias: string; pago_dia: number; hora_entrada: string | null;
  anotada: string; entrada: number; movimientos: number; neto: number; devengado: number;
}

/** Un día listo para asentarse: la marca que le toca y la diferencia entre lo que debe valer y lo que ya dice el libro. */
function asiento(d: DiaLeido, marca: Marca, asignado: boolean, pagoDia: number, importe: number, nota: string) {
  const { id, fecha, anotada, entrada, movimientos } = d;
  return {
    empleado_id: id, fecha, dias: d.dias, pago_actual: d.pago_dia, anotada, entrada, movimientos,
    marca, asignado: asignado ? 1 : 0, pago_dia: pagoDia, trabajado: MARCAS[marca].trabajado ? 1 : 0, diferencia: importe - d.neto, nota,
    // El primer devengo del día lleva el id de siempre: el botón «Día trabajado» y el checador ven que ya está. Los demás, uno propio.
    primero: d.devengado === 0 ? 1 : 0,
    // La entrada que se anota sola es la hora en que entra (mediodía si no tiene): no cuenta como retardo.
    hora: new Date(`${fecha}T${d.hora_entrada || '12:00'}:00-06:00`).toISOString(),
  };
}
type Asiento = ReturnType<typeof asiento>;

/** Libro y días trabajados de los asientos cuyo cierre quedó con esta `version`. Van en el mismo batch que ese cierre: si no entró, no escriben nada. */
function sentenciasDe(env: Env, asientos: Asiento[], version: string, quien: string, ahora: string): D1PreparedStatement[] {
  const filas = JSON.stringify(asientos);
  const ASENTADOS = `json_each(?1) j join nomina_cierres c on c.empleado_id = j.value->>'empleado_id' and c.fecha = j.value->>'fecha' and c.version = ?2`;
  return [
    env.DB.prepare(
      `insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, nota, creado_por, creado_en)
       select case when j.value->>'diferencia' < 0 then 'ajuste:' || c.empleado_id || ':' || c.fecha || ':' || c.version
           when j.value->>'primero' = 1 then 'devengo:' || c.empleado_id || ':' || c.fecha
           else 'devengo:' || c.empleado_id || ':' || c.fecha || ':' || c.version end,
         c.empleado_id, c.fecha, case when j.value->>'diferencia' < 0 then 'ajuste' else 'devengo' end, j.value->>'diferencia', j.value->>'nota', ?3, ?4
       from ${ASENTADOS} where j.value->>'diferencia' <> 0`,
    ).bind(filas, version, quien, ahora),
    env.DB.prepare(
      `insert into asistencias (empleado_id, fecha, entrada, origen)
       select c.empleado_id, c.fecha, j.value->>'hora', 'manual' from ${ASENTADOS} where j.value->>'trabajado' = 1 on conflict (empleado_id, fecha) do nothing`,
    ).bind(filas, version),
    ...(asientos.some((a) => a.entrada && !a.trabajado) ? [env.DB.prepare(
      `delete from asistencias where (empleado_id, fecha) in (select c.empleado_id, c.fecha from ${ASENTADOS} where j.value->>'trabajado' = 0)`,
    ).bind(filas, version)] : []),
  ];
}

/* ---------- el cierre diario ---------- */

/**
 * Días sin cerrar de las personas activas, desde la fecha más tardía entre el arranque y su ingreso (sin fecha de ingreso, el día en que se dio de alta:
 * una persona nueva no cobra días de antes de existir) hasta `ayer`.
 */
// ponytail: recorre persona x día desde el arranque en cada corrida diaria (con 10 personas, unas 3,650 búsquedas por índice por año encendido); si pesara, guardar hasta dónde quedó cerrado cada quien.
async function porCerrar(env: Env, desde: string, ayer: string): Promise<DiaLeido[]> {
  const { results } = await env.DB.prepare(
    `with recursive fechas(fecha) as (select ?1 union all select date(fecha, '+1 day') from fechas where fecha < ?2)
     select e.id, f.fecha, e.dias, e.pago_dia, e.hora_entrada, ${ESTADO('e.id', 'f.fecha')}
     from empleados e join fechas f
       on f.fecha >= case when e.fecha_ingreso <> '' then e.fecha_ingreso else coalesce(date(e.creado_en, '-6 hours'), substr(e.creado_en, 1, 10)) end
     where e.activo = 1 and not exists (select 1 from nomina_cierres c where c.empleado_id = e.id and c.fecha = f.fecha)
     order by f.fecha, e.id limit ${TANDA}`,
  ).bind(desde, ayer).all<DiaLeido>();
  return results;
}

/** En la nota del movimiento queda escrito qué regla faltaba cuando se sumó el día, para encontrarlo después. */
const PENDIENTES: Record<string, string> = { festivo: 'pago del festivo', dominical: 'prima dominical' };
const sinConfirmar = (marca: Marca, fecha: string, reglas: ReglasPago) =>
  porConfirmar(marca, fecha, reglas).map((r) => `; falta confirmar ${PENDIENTES[r]}`).join('');

function cierreDe(d: DiaLeido, reglas: ReglasPago, checador: boolean): Asiento {
  const dia = { asignado: (JSON.parse(d.dias) as number[]).includes(diaDeSemana(d.fecha)), festivo: !!festivoDe(d.fecha) };
  // El pago del día es el que ya se anotó (a mano o con el checador); si no, el de hoy.
  const pagoDia = d.devengado || d.pago_dia;
  // Alguien anotó el día y luego lo quitó con «Quitar día», sin marca en el calendario: ya decidió una persona, el reloj no lo vuelve a sumar.
  if (!d.anotada && !d.entrada && d.movimientos > 0) return asiento(d, marcaCerrada({ marca: 'trabaja', ...dia, entrada: false }), dia.asignado, pagoDia, d.neto, '');
  const marca = marcaDelDia({ anotada: d.anotada, ...dia, entrada: !!d.entrada, checador }) as Marca;
  return asiento(d, marca, dia.asignado, pagoDia, pagoDelDia(marca, pagoDia, d.fecha, reglas), `Reloj: ${MARCAS[marca].nombre}${sinConfirmar(marca, d.fecha, reglas)}`);
}

/**
 * Cierra todos los días pendientes hasta ayer (día de la tienda). Repetirla, o correr dos a la vez, no duplica: hay un cierre por persona y fecha y lo demás
 * cuelga de él en el mismo batch. Si una corrida se pierde, la siguiente cierra lo que faltó. Devuelve cuántos días cerró.
 */
export async function cerrarDias(env: Env, ahora = Date.now()): Promise<number> {
  const { desde, checador, reglas } = await configReloj(env);
  const ayer = sumarDias(hoyTienda(ahora), -1);
  if (!desde || desde > ayer) return 0;
  let cerrados = 0;
  for (let vuelta = 0; vuelta < VUELTAS; vuelta++) {
    const pendientes = await porCerrar(env, desde, ayer);
    if (!pendientes.length) return cerrados;
    const asientos = pendientes.map((d) => cierreDe(d, reglas, checador));
    const version = crypto.randomUUID();
    const iso = new Date(ahora).toISOString();
    const [cierres] = await env.DB.batch([
      env.DB.prepare(
        `insert into nomina_cierres (empleado_id, fecha, marca, asignado, pago_dia, version, cerrado_en)
         select e.id, j.value->>'fecha', j.value->>'marca', j.value->>'asignado', j.value->>'pago_dia', ?2, ?3
         from json_each(?1) j join empleados e on e.id = j.value->>'empleado_id'
         where e.activo = 1 and e.dias = j.value->>'dias' and e.pago_dia = j.value->>'pago_actual' and ${SIGUE_IGUAL('e.id', `j.value->>'fecha'`)}
         on conflict (empleado_id, fecha) do nothing`,
      ).bind(JSON.stringify(asientos), version, iso),
      ...sentenciasDe(env, asientos, version, RELOJ, iso),
    ]);
    cerrados += cierres.meta.changes;   // lo que cambió mientras se calculaba se vuelve a leer en la siguiente vuelta
  }
  throw new Error('El reloj de nómina no terminó de cerrar los días pendientes; la siguiente corrida sigue donde quedó.');
}

/* ---------- anotar en el calendario ---------- */

const RAZONES: Partial<Record<Marca, string>> = {
  trabaja: 'Ese día no le toca trabajar o es festivo: usa «Día extra» o «Festivo trabajado».',
  descanso: 'Ese día le toca trabajar: usa «Descanso movido».',
  extra: 'Un día extra es en su descanso y fuera de festivo.',
  festivo_trabajado: 'Ese día no es festivo oficial.',
  festivo_descansado: 'Solo aplica en un festivo oficial que le tocaba trabajar.',
};

/**
 * PUT /api/nomina/dias { empleado_id, fecha, marca, nota }: anota la marca de un día (anotarla es aprobarla: guarda quién y cuándo). `marca: ''`, o la normal
 * de ese día, quita lo anotado. Un día por venir solo guarda la marca. Un día que el reloj ya cerró se corrige al momento: el libro recibe la diferencia
 * (positiva o contraria) con el pago por día de cuando se cerró y las reglas de hoy; no se borra nada. Repetir la petición no vuelve a mover dinero.
 */
export async function anotarDia(request: Request, env: Env, correo: string, ahora = Date.now()): Promise<Response> {
  const c = await request.json().catch(() => ({})) as Record<string, unknown>;
  const persona = typeof c.empleado_id === 'string' ? c.empleado_id : '';
  const { fecha } = c;
  const nota = String(c.nota ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!persona || !fechaReal(fecha)) return json({ error: 'Persona o fecha inválida.' }, 400);
  if (c.marca !== '' && !esMarca(c.marca)) return json({ error: 'Marca inválida.' }, 400);
  if (Math.abs(Date.parse(fecha) - Date.parse(hoyTienda(ahora))) > 400 * 86_400_000) return json({ error: 'Esa fecha está a más de un año de hoy.' }, 400);
  const { checador, reglas } = await configReloj(env);

  for (let intento = 0; intento < 5; intento++) {
    const d = await env.DB.prepare(
      `select e.id, ?2 as fecha, e.dias, e.pago_dia, e.hora_entrada, e.activo, c.marca as cerrada, c.asignado, c.pago_dia as pago_cierre, c.version, ${ESTADO('e.id', '?2')}
       from empleados e left join nomina_cierres c on c.empleado_id = e.id and c.fecha = ?2 where e.id = ?1`,
    ).bind(persona, fecha).first<DiaLeido & { activo: number; cerrada: Marca | null; asignado: number; pago_cierre: number; version: string }>();
    if (!d || (!d.activo && !d.cerrada)) return json({ error: 'Empleado no encontrado.' }, 404);
    const dia = { asignado: d.cerrada ? d.asignado === 1 : (JSON.parse(d.dias) as number[]).includes(diaDeSemana(fecha)), festivo: !!festivoDe(fecha) };
    // Quitar la marca regresa el día a lo normal; con el checador encendido, a lo que diga la entrada real.
    const marca = (c.marca !== '' ? c.marca
      : d.cerrada && checador ? marcaDelDia({ ...dia, entrada: !!d.entrada, checador }) : marcaNormal(dia)) as Marca;
    if (!aplica(marca, dia)) return json({ error: RAZONES[marca] ?? 'Ese día es su descanso semanal: ya va incluido en el pago por día.' }, 400);
    const quita = c.marca === '' || marca === marcaNormal(dia);
    const iso = new Date(ahora).toISOString();
    // Con el día cerrado, la marca entra solo si su cierre también (la misma `version`); sin cerrar, solo si el reloj no lo cerró mientras tanto.
    const escribirMarca = (condicion: string, ...valores: string[]) => (quita
      ? env.DB.prepare(`delete from nomina_dias where empleado_id = ?1 and fecha = ?2 and ${condicion}`).bind(persona, fecha, ...valores)
      : env.DB.prepare(
        `insert into nomina_dias (empleado_id, fecha, marca, nota, anotado_por, anotado_en) select ?1, ?2, ?${valores.length + 3}, ?${valores.length + 4}, ?${valores.length + 5}, ?${valores.length + 6}
         where ${condicion} on conflict (empleado_id, fecha) do update set marca = excluded.marca, nota = excluded.nota, anotado_por = excluded.anotado_por, anotado_en = excluded.anotado_en`,
      ).bind(persona, fecha, ...valores, marca, nota, correo, iso));

    if (!d.cerrada) {
      const r = await escribirMarca('not exists (select 1 from nomina_cierres where empleado_id = ?1 and fecha = ?2)').run();
      if (r.meta.changes || (quita && !d.anotada)) return json({ empleado_id: persona, fecha, marca, anotada: !quita, cerrado: false, diferencia: 0 });
      continue;
    }

    const antes = marcaCerrada({ marca: d.cerrada, ...dia, entrada: !!d.entrada }) as Marca;
    const a = asiento(d, marca, dia.asignado, d.pago_cierre, pagoDelDia(marca, d.pago_cierre, fecha, reglas), `Corrección: ${MARCAS[antes].nombre} → ${MARCAS[marca].nombre}${sinConfirmar(marca, fecha, reglas)}`);
    const version = crypto.randomUUID();
    const [cierre] = await env.DB.batch([
      env.DB.prepare(
        `update nomina_cierres set marca = ?2, version = ?3 where empleado_id = ?4 and fecha = ?5 and version = ?6
           and exists (select 1 from json_each(?1) j where ${SIGUE_IGUAL('?4', '?5')})`,
      ).bind(JSON.stringify([a]), marca, version, persona, fecha, d.version),
      escribirMarca('exists (select 1 from nomina_cierres where empleado_id = ?1 and fecha = ?2 and version = ?3)', version),
      ...sentenciasDe(env, [a], version, correo, iso),
    ]);
    if (cierre.meta.changes) return json({ empleado_id: persona, fecha, marca, anotada: !quita, cerrado: true, diferencia: a.diferencia });
  }
  return json({ error: 'Ese día está cambiando en otra pantalla. Intenta de nuevo.' }, 409);
}
