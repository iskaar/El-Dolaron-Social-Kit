/**
 * Los días del recibo de pago (Issue #816, entrega 3). El dinero ya salía bien; los días se contaban en la pantalla como «fechas con devengo», y así
 * unas vacaciones contaban como trabajadas y un día corregido en el calendario desaparecía. Aquí cada día vale lo que dice el calendario
 * (nomina-reglas.js), y en cada recibo entra lo que el libro sumó entre el pago anterior y este. Solo lee.
 */
import { diaDeSemana, festivoDe, marcaCerrada, marcaDelDia, MARCAS } from '../public/nomina-reglas.js';
import { sumarDias } from '../public/graficas.js';
import { configReloj } from './nomina-reloj.ts';
import { hoyTienda } from './reportes.ts';

type Marca = keyof typeof MARCAS;
export interface PersonaNomina { id: string; dias: string; hora_entrada: string | null; creado_en: string }

/** Primer día de una persona sin pagos: el de su alta, en la fecha de la tienda. */
export const primerDia = (creadoEn: string): string => {
  const ms = Date.parse(creadoEn);
  return Number.isNaN(ms) ? (creadoEn.slice(0, 10) || hoyTienda()) : hoyTienda(ms);
};

/** Faltas y retardos entre dos fechas (inclusive). `cerrado`: esa falta la dice el cierre del reloj. */
export async function contarAsistencia(env: Env, persona: PersonaNomina, inicio: string, hasta: string, tolerancia: number) {
  const dias: number[] = JSON.parse(persona.dias);
  const { results: asistencias } = await env.DB.prepare('select fecha, entrada from asistencias where empleado_id=? and fecha between ? and ?')
    .bind(persona.id, inicio, hasta).all<{ fecha: string; entrada: string }>();
  const marcadas = new Map(asistencias.map((a) => [a.fecha, a.entrada]));
  // #816: lo anotado en el calendario y lo que cerró el reloj. Sin nada de eso (reloj apagado), un día asignado sin entrada es falta, como siempre.
  const reloj = await configReloj(env);
  const { results: anotados } = await env.DB.prepare(
    `select fecha, marca, asignado, 1 as cerrado from nomina_cierres where empleado_id = ?1 and fecha between ?2 and ?3
     union all select fecha, marca, 0, 0 from nomina_dias d where empleado_id = ?1 and fecha between ?2 and ?3
       and not exists (select 1 from nomina_cierres c where c.empleado_id = d.empleado_id and c.fecha = d.fecha)`,
  ).bind(persona.id, inicio, hasta).all<{ fecha: string; marca: Marca; asignado: number; cerrado: number }>();
  const calendario = new Map(anotados.map((a) => [a.fecha, a]));
  const esFalta = (dia: string, asignado: boolean) => {
    const a = calendario.get(dia);
    if (a) return MARCAS[a.cerrado ? marcaCerrada({ marca: a.marca, asignado: a.asignado === 1, festivo: !!festivoDe(dia), entrada: false }) as Marca : a.marca].falta;
    return asignado && !(reloj.desde && !reloj.checador && dia >= reloj.desde);   // el reloj encendido todavía no lo cierra: no es falta
  };
  const faltas: { fecha: string; cerrado: boolean }[] = [];
  let retardos = 0;
  for (let dia = inicio; dia <= hasta; dia = sumarDias(dia, 1)) {
    const asignado = dias.includes(diaDeSemana(dia));
    const entrada = marcadas.get(dia);
    if (!entrada) { if (esFalta(dia, asignado)) faltas.push({ fecha: dia, cerrado: !!calendario.get(dia)?.cerrado }); }
    else if (asignado && persona.hora_entrada) {
      const hora = new Date(Date.parse(entrada) - 6 * 3600_000).toISOString().slice(11, 16);
      const minutos = (Number(hora.slice(0, 2)) * 60) + Number(hora.slice(3));
      const esperada = Number(persona.hora_entrada.slice(0, 2)) * 60 + Number(persona.hora_entrada.slice(3));
      if (minutos > esperada + tolerancia) retardos++;
    }
  }
  return { faltas, retardos, relojDesde: reloj.desde };
}

interface DiaDelRecibo { fecha: string; cerrada: string; asignado: number; anotada: string; entrada: number; importe: number; previo: number }

/**
 * GET /api/nomina/<persona>/recibo?pago=<id>: lo que dice el recibo de ese pago. null = ese pago no es de esa persona.
 * Un día que ya iba en un recibo anterior no se vuelve a contar: su corrección sale aparte, con su fecha y su importe.
 */
export async function reciboPago(env: Env, persona: PersonaNomina, pagoId: string, tolerancia: number) {
  const pago = await env.DB.prepare(`select fecha, creado_en from nomina_movimientos where id = ? and empleado_id = ? and tipo = 'pago' and importe < 0`)
    .bind(pagoId, persona.id).first<{ fecha: string; creado_en: string }>();
  if (!pago) return null;
  // `importe < 0`: lo que devuelve una baja también es 'pago', pero en positivo (#1264), y no cierra ningún periodo.
  const anterior = await env.DB.prepare(`select fecha, creado_en from nomina_movimientos where empleado_id = ? and tipo = 'pago' and importe < 0 and creado_en < ?
    order by creado_en desc limit 1`).bind(persona.id, pago.creado_en).first<{ fecha: string; creado_en: string }>();
  const desde = anterior?.creado_en ?? '';
  const [{ results: dias }, bonos] = await Promise.all([
    env.DB.prepare(
      `with del_periodo(fecha) as (
         select fecha from nomina_movimientos where empleado_id = ?1 and tipo in ('devengo', 'ajuste') and creado_en > ?2 and creado_en <= ?3
         union select fecha from nomina_cierres where empleado_id = ?1 and cerrado_en > ?2 and cerrado_en <= ?3)
       select p.fecha, coalesce(c.marca, '') as cerrada, coalesce(c.asignado, 0) as asignado, coalesce(d.marca, '') as anotada,
         exists(select 1 from asistencias a where a.empleado_id = ?1 and a.fecha = p.fecha) as entrada,
         coalesce((select sum(m.importe) from nomina_movimientos m where m.empleado_id = ?1 and m.fecha = p.fecha and m.tipo in ('devengo', 'ajuste')
           and m.creado_en > ?2 and m.creado_en <= ?3), 0) as importe,
         (coalesce(c.cerrado_en <= ?2, 0) or exists(select 1 from nomina_movimientos m where m.empleado_id = ?1 and m.fecha = p.fecha
           and m.tipo in ('devengo', 'ajuste') and m.creado_en <= ?2)) as previo
       from del_periodo p left join nomina_cierres c on c.empleado_id = ?1 and c.fecha = p.fecha
         left join nomina_dias d on d.empleado_id = ?1 and d.fecha = p.fecha
       order by p.fecha`,
    ).bind(persona.id, desde, pago.creado_en).all<DiaDelRecibo>(),
    env.DB.prepare(`select coalesce(sum(importe), 0) as total from nomina_movimientos where empleado_id = ? and tipo = 'bono' and creado_en > ? and creado_en <= ?`)
      .bind(persona.id, desde, pago.creado_en).first<{ total: number }>(),
  ]);

  const suyos: number[] = JSON.parse(persona.dias);
  const marcaDe = (d: DiaDelRecibo): Marca => {
    const festivo = !!festivoDe(d.fecha), entrada = !!d.entrada;
    // Sin cierre, un día sin entrada no se supone trabajado (`checador`): si estaba en el libro, alguien lo quitó.
    return (d.cerrada ? marcaCerrada({ marca: d.cerrada, asignado: d.asignado === 1, festivo, entrada })
      : marcaDelDia({ anotada: d.anotada, asignado: suyos.includes(diaDeSemana(d.fecha)), festivo, entrada, checador: true })) as Marca;
  };
  const nuevos = dias.filter((d) => !d.previo).map((d) => ({ ...d, marca: marcaDe(d) }));
  const cuantos = (marca: string) => nuevos.filter((d) => d.marca === marca).length;

  const inicio = anterior ? sumarDias(anterior.fecha, 1) : primerDia(persona.creado_en);
  const asistencia = await contarAsistencia(env, persona, inicio, pago.fecha, tolerancia);
  // Los días del reloj cuentan en el recibo del pago que los alcanza ya cerrados, como su dinero: el día en que se paga se cierra después y va en el siguiente.
  const sinReloj = asistencia.faltas.filter((f) => !f.cerrado && !(asistencia.relojDesde && f.fecha >= asistencia.relojDesde)).length;
  return {
    desde: nuevos[0]?.fecha ?? pago.fecha, hasta: pago.fecha,
    devengado: dias.reduce((s, d) => s + d.importe, 0),
    trabajados: nuevos.filter((d) => MARCAS[d.marca].trabajado).length,
    pagados: Object.entries(MARCAS).filter(([marca, m]) => m.paga && !m.trabajado && cuantos(marca)).map(([marca, m]) => ({ nombre: m.nombre, dias: cuantos(marca) })),
    correcciones: dias.filter((d) => d.previo && d.importe).map((d) => ({ fecha: d.fecha, nombre: MARCAS[marcaDe(d)].nombre, importe: d.importe })),
    faltas: sinReloj + nuevos.filter((d) => d.cerrada && MARCAS[d.marca].falta).length,
    retardos: asistencia.retardos,
    bono: bonos?.total ?? 0,
  };
}
