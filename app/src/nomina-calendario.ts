/**
 * GET /api/nomina/calendario?desde=&hasta= (Issue #816): personas x días para la vista Calendario de /nomina. Solo lee.
 * Cada día sale con la marca que vale: la del cierre si el reloj ya lo cerró; si no, la que le tocaría hoy (lo anotado, una entrada ya registrada o lo normal).
 */
import { diaDeSemana, festivoDe, marcaCerrada, marcaDelDia } from '../public/nomina-reglas.js';
import { sumarDias } from '../public/graficas.js';
import { TIENDAS, TIENDA_CENTRAL } from './cuentas.ts';
import { configReloj, fechaReal } from './nomina-reloj.ts';
import { CLAVE_DIA_TIENDA_DESDE, fechaDeNumero } from './equipo.ts';
import { hoyTienda } from './reportes.ts';

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});
/** Un mes con sus semanas completas son 42 días como mucho. */
const MAX_DIAS = 62;

interface Persona { id: string; nombre: string; puesto: string; dias: string; pago_dia: number; fecha_ingreso: string; activo: number; tienda: string; ultimo: string | null }
interface Apunte { empleado_id: string; fecha: string }

export async function calendarioNomina(url: URL, env: Env, ahora = Date.now(), gerencia = false): Promise<Response> {
  const desde = url.searchParams.get('desde'), hasta = url.searchParams.get('hasta');
  if (!fechaReal(desde) || !fechaReal(hasta) || desde > hasta || sumarDias(desde, MAX_DIAS) <= hasta) return json({ error: 'Rango inválido.' }, 400);
  const hoy = hoyTienda(ahora);
  // Por persona: la llave de cada tabla empieza en empleado_id, así cada lectura va por índice.
  const delRango = <F>(columnas: string, tabla: string, resto = '') =>
    env.DB.prepare(`select x.empleado_id, x.fecha${columnas} from empleados e join ${tabla} x on x.empleado_id = e.id and x.fecha between ?1 and ?2 ${resto}`)
      .bind(desde, hasta).all<Apunte & F>().then((r) => new Map(r.results.map((f) => [`${f.empleado_id}|${f.fecha}`, f])));
  const [reloj, { results: personas }, cierres, marcas, entradas, importes, trabajadas, regla] = await Promise.all([
    configReloj(env),
    // `tienda`: la suya; si no tiene, la de su cuenta ligada (sin tienda = la central, como el bono y los pagos); sin cuenta, ''.
    env.DB.prepare(
      `select e.id, e.nombre, e.puesto, e.dias, e.pago_dia, e.fecha_ingreso, e.activo,
         coalesce(nullif(e.tienda, ''), (select coalesce(nullif(u.tienda, ''), ?3) from usuarios u where u.correo = e.correo and e.correo <> ''), '') as tienda,
         (select max(c.fecha) from nomina_cierres c where c.empleado_id = e.id) as ultimo
       from empleados e where e.activo = 1 or (?4 and exists (select 1 from nomina_cierres c where c.empleado_id = e.id and c.fecha between ?1 and ?2))
       order by e.nombre, e.id`,
    ).bind(desde, hasta, TIENDA_CENTRAL, gerencia ? 1 : 0).all<Persona>(),
    delRango<{ marca: string; asignado: number; pago_dia: number }>(', x.marca, x.asignado, x.pago_dia', 'nomina_cierres'),
    delRango<{ marca: string; nota: string; por: string; anotado_en: string }>(
      `, x.marca, x.nota, x.anotado_en, coalesce(nullif(u.nombre, ''), x.anotado_por) as por`, 'nomina_dias', 'left join usuarios u on u.correo = x.anotado_por'),
    delRango('', 'asistencias'),
    delRango<{ importe: number }>(', sum(x.importe) as importe', 'nomina_movimientos', `where x.tipo in ('devengo', 'ajuste') group by 1, 2`),
    delRango<{ tienda: string }>(', x.tienda', 'nomina_dia_tienda'),
    env.DB.prepare('select valor from config where clave = ?').bind(CLAVE_DIA_TIENDA_DESDE).first<{ valor: string }>(),
  ]);

  const fechas: string[] = [];
  for (let f = desde; f <= hasta; f = sumarDias(f, 1)) fechas.push(f);
  const festivos = Object.fromEntries(fechas.map((f) => [f, festivoDe(f)]).filter(([, nombre]) => nombre));

  return json({
    hoy, desde, hasta, festivos,
    reloj: { desde: reloj.desde, checador: reloj.checador, ultimo: personas.map((p) => p.ultimo ?? '').sort().at(-1) || null },
    reglas: reloj.reglas,
    // #1263: '' = la regla está apagada o quien mira no la cambia; la pantalla no enseña «Trabajó en».
    dia_tienda_desde: gerencia ? fechaDeNumero(Number(regla?.valor ?? 0)) : '',
    tiendas: Object.entries(TIENDAS).map(([clave, t]) => ({ clave, nombre: t.nombre })),
    personas: personas.map((p) => {
      const suyos = JSON.parse(p.dias) as number[];
      const dias: Record<string, unknown> = {};
      for (const fecha of fechas) {
        const llave = `${p.id}|${fecha}`;
        const cierre = cierres.get(llave), anotada = marcas.get(llave), entrada = entradas.has(llave), festivo = fecha in festivos;
        if (!cierre && (!p.activo || (p.fecha_ingreso && fecha < p.fecha_ingreso))) continue;   // todavía no entraba, o ya no está: sin celda
        const asignado = cierre ? cierre.asignado === 1 : suyos.includes(diaDeSemana(fecha));
        dias[fecha] = {
          marca: cierre ? marcaCerrada({ marca: cierre.marca, asignado, festivo, entrada })
            : marcaDelDia({ anotada: anotada?.marca, asignado, festivo, entrada, checador: reloj.checador && fecha < hoy }),
          asignado, cerrado: !!cierre, importe: importes.get(llave)?.importe ?? 0, pago_dia: cierre?.pago_dia ?? p.pago_dia,
          ...(trabajadas.has(llave) ? { trabajo_en: trabajadas.get(llave)!.tienda } : {}),
          ...(anotada ? { anotada: anotada.marca, nota: anotada.nota, por: anotada.por, cuando: anotada.anotado_en } : {}),
        };
      }
      return { id: p.id, nombre: p.nombre, puesto: p.puesto, tienda: p.tienda, activo: p.activo === 1, sin_dias: !suyos.length, dias };
    }),
  });
}
