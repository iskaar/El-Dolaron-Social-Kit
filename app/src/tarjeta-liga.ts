/**
 * Tarjeta compartible de competencia entre sucursales y revendedoras (#1038).
 * GET /api/reportes/equipo/tarjeta[?semana=actual|AAAA-MM-DD]: SOLO porcentajes, metas logradas y posicion.
 * Nunca salen pesos, centavos, lineas, bolsas, correos ni cifras fijas de ventas.
 */
import { TIENDAS, type Tienda } from './cuentas.ts';
import { configBono, lunesDe, semanasBono, semanasCerradas, sumarDias } from './equipo.ts';
import { BASE_COMISION, LINEAS_COMISION } from './pedidos.ts';
import { delDia, hoyTienda } from './reportes.ts';
import { metasDe } from './retos.ts';
import { panelMetas, porDelante, ritmoPct } from '../public/retos.js';
import { avanceEscalon } from '../public/vender.js';

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

const diaSemana = (dia: string) => (new Date(`${dia}T12:00:00Z`).getUTCDay() + 6) % 7 + 1;
const ORDEN_TIENDAS = Object.keys(TIENDAS) as Tienda[];
const ES_FECHA = /^\d{4}-\d{2}-\d{2}$/;

export interface SucursalTarjeta {
  tienda: Tienda;
  nombre: string;
  posicion: number;
  tiene_meta: boolean;
  tuvo_ventas: boolean;
  pct_meta1: number;
  pct_visible: number;
  alcanzada: boolean;
  record: boolean;
  logradas: number;
  total_metas: number;
  metas: { n: number; pct: number; lograda: boolean }[];
  actual: { n: number; pct: number; etiqueta: string } | null;
  por_delante: boolean;
}

export interface RevendedoraTarjeta {
  nombre: string;
  escalon_pct: number;
  siguiente_pct: number | null;
  avance_pct: number;
  participacion_pct: number | null;
  empatadas: number;
  total_activas: number;
}

/**
 * Ordena las sucursales de mejor a menor avance porcentual: primero las que tienen meta activa,
 * luego mas metas logradas, luego mayor porcentaje en su meta visible, luego mayor % sobre Meta 1.
 * Empates exactos comparten posicion.
 */
export function ordenarSucursales(lista: Omit<SucursalTarjeta, 'posicion'>[]): SucursalTarjeta[] {
  const ordenadas = [...lista].sort((a, b) =>
    Number(b.tiene_meta) - Number(a.tiene_meta)
    || b.logradas - a.logradas
    || b.pct_visible - a.pct_visible
    || b.pct_meta1 - a.pct_meta1
    || Number(b.tuvo_ventas) - Number(a.tuvo_ventas)
    || ORDEN_TIENDAS.indexOf(a.tienda) - ORDEN_TIENDAS.indexOf(b.tienda),
  );
  const mismaMarca = (a: Omit<SucursalTarjeta, 'posicion'>, b: Omit<SucursalTarjeta, 'posicion'>) =>
    a.tiene_meta === b.tiene_meta && a.logradas === b.logradas && a.pct_visible === b.pct_visible && a.pct_meta1 === b.pct_meta1;
  return ordenadas.map((item, i) => {
    const posicion = i === 0 ? 1 : mismaMarca(item, ordenadas[i - 1]) ? 0 : i + 1;
    return { ...item, posicion };
  }).map((item, i, arr) => ({ ...item, posicion: item.posicion || arr[i - 1].posicion }));
}

/** Mejor revendedora de la semana [lunes, lunes + 7): solo nombre, escalon mensual y porcentajes (cero pesos). */
async function revendedoraDestacada(env: Env, lunes: string, diaReferencia: string): Promise<RevendedoraTarjeta | null> {
  const [desdeSemana] = delDia(lunes);
  const [hastaSemana] = delDia(sumarDias(lunes, 7));
  const { results } = await env.DB.prepare(
    `select p.vendedora as correo, coalesce(nullif(trim(u.nombre), ''), p.vendedora) as nombre, ${BASE_COMISION} as subtotal
     from ventas v
       join pedidos p on p.id = v.pedido_id
       join usuarios u on u.correo = p.vendedora and (',' || u.roles || ',') like '%,revendedora,%'
       ${LINEAS_COMISION}
     where v.cancelada = 0 and v.creado_en >= ? and v.creado_en < ?
     group by p.vendedora
     having subtotal > 0
     order by subtotal desc, nombre asc`,
  ).bind(desdeSemana, hastaSemana).all<{ correo: string; nombre: string; subtotal: number }>();

  if (!results.length) return null;
  const mayor = results[0].subtotal;
  const totalSemana = results.reduce((s, r) => s + r.subtotal, 0);
  const ganadoras = results.filter((r) => r.subtotal === mayor);

  // Escalón mensual de la ganadora (en el mes de la fecha de cierre/corte de esa semana, sin ver ventas posteriores a esa semana).
  const inicioMes = `${diaReferencia.slice(0, 7)}-01`;
  const [desdeMes] = delDia(inicioMes);
  const acum = await env.DB.prepare(
    `select ${BASE_COMISION} as subtotal
     from ventas v
       join pedidos p on p.id = v.pedido_id
       ${LINEAS_COMISION}
     where p.vendedora = ? and v.cancelada = 0 and v.creado_en >= ? and v.creado_en < ?`,
  ).bind(ganadoras[0].correo, desdeMes, hastaSemana).first<{ subtotal: number }>();

  const escalon = avanceEscalon(acum?.subtotal ?? 0);
  return {
    nombre: ganadoras.map((g) => g.nombre).join(' y '),
    escalon_pct: escalon.pct,
    siguiente_pct: escalon.siguiente,
    avance_pct: escalon.avance,
    participacion_pct: results.length >= 2 && totalSemana > 0 ? Math.round((mayor * 100) / totalSemana) : null,
    empatadas: ganadoras.length,
    total_activas: results.length,
  };
}

export async function tarjetaEquipo(url: URL, env: Env, ahora = Date.now()): Promise<Response> {
  const hoy = hoyTienda(ahora);
  const lunesActual = lunesDe(hoy);
  const pedida = (url.searchParams.get('semana') ?? '').trim();
  let lunes = lunesActual;
  if (pedida && pedida !== 'actual') {
    if (!ES_FECHA.test(pedida) || Number.isNaN(Date.parse(`${pedida}T12:00:00Z`)) || lunesDe(pedida) !== pedida) {
      return json({ error: 'La semana debe ser «actual» o un lunes válido (AAAA-MM-DD).' }, 400);
    }
    if (pedida > lunesActual) return json({ error: 'Esa semana todavía no empieza.' }, 400);
    lunes = pedida;
  }

  const enVivo = lunes === lunesActual;
  const domingo = sumarDias(lunes, 6);
  const dia = enVivo ? diaSemana(hoy) : 7;
  const bono = await configBono(env);
  const [[plan], revendedora] = await Promise.all([
    semanasBono(env, [lunes], bono, enVivo),
    revendedoraDestacada(env, lunes, enVivo ? hoy : domingo),
  ]);

  const sucursales = ordenarSucursales(plan.tiendas.map((t) => {
    const metas = metasDe(t.ventas, t.linea, bono.tope);
    const panel = panelMetas(metas);
    const pctMeta1 = metas[0]?.pct ?? 0;
    const pctVisible = panel.actual ? panel.actual.pct : (metas.at(-1)?.pct ?? 0);
    return {
      tienda: t.tienda,
      nombre: t.nombre,
      tiene_meta: metas.length > 0,
      tuvo_ventas: t.ventas > 0,
      pct_meta1: pctMeta1,
      pct_visible: pctVisible,
      alcanzada: t.alcanzada,
      record: enVivo ? false : t.record,
      logradas: panel.logradas,
      total_metas: metas.length,
      metas,
      actual: panel.actual ? { n: panel.actual.n, pct: panel.actual.pct, etiqueta: panel.actual.etiqueta } : null,
      por_delante: porDelante(metas, dia),
    };
  }));

  const lideres = sucursales.filter((s) => s.posicion === 1 && s.tiene_meta && s.tuvo_ventas).map((s) => s.tienda);
  const semanas = [
    { clave: 'actual', lunes: lunesActual, domingo: sumarDias(lunesActual, 6), en_vivo: true },
    ...semanasCerradas(hoy, 6).map((l) => ({ clave: l, lunes: l, domingo: sumarDias(l, 6), en_vivo: false })),
  ];

  return json({
    modo: enVivo ? 'en_vivo' : 'cierre',
    lunes,
    domingo,
    hoy,
    dia,
    ritmo_pct: ritmoPct(dia),
    lideres,
    sucursales,
    revendedora,
    semanas_disponibles: semanas,
  });
}
