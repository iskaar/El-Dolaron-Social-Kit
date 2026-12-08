/**
 * Tarjetas compartibles de competencia (#1038, #1040, #1057):
 *  - Sucursales (Soledad, Avenida Salk, Coronel Romero): meta base sin bono (palabra BONO), metas con bono, porcentajes y bolsa acumulada/objetivo.
 *  - Revendedoras (aparte): podio semanal con escalon mensual y avance porcentual (cero pesos).
 * GET /api/reportes/equipo/tarjeta[?semana=actual|AAAA-MM-DD]: nunca salen ventas, lineas, topes, correos ni cifras de venta.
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
const MAX_REVENDEDORAS_PODIO = 3;

export interface SucursalTarjeta {
  tienda: Tienda;
  nombre: string;
  posicion: number;
  tiene_meta: boolean;
  tuvo_ventas: boolean;
  en_base: boolean;
  pct_meta1: number;
  pct_visible: number;
  alcanzada: boolean;
  bolsa: number;
  bono_siguiente: number;
  record: boolean;
  logradas: number;
  total_metas: number;
  logradas_bono: number;
  total_bono: number;
  metas: { n: number; es_base: boolean; pct: number; bono: number; ritmo_pct?: number; lograda: boolean }[];
  actual: { n: number; es_base: boolean; pct: number; bono: number; ritmo_pct?: number; etiqueta: string } | null;
  por_delante: boolean;
}

export interface RevendedoraTarjeta {
  posicion: number;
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

/**
 * Podio semanal de revendedoras [lunes, lunes + 7): top 3 con posicion, escalon mensual y porcentajes (cero pesos).
 * Empates exactos comparten posicion.
 */
async function podioRevendedoras(env: Env, lunes: string, diaReferencia: string): Promise<{
  lista: RevendedoraTarjeta[];
  lideres: string[];
  total_activas: number;
}> {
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

  if (!results.length) return { lista: [], lideres: [], total_activas: 0 };

  const totalSemana = results.reduce((s, r) => s + r.subtotal, 0);
  const inicioMes = `${diaReferencia.slice(0, 7)}-01`;
  const [desdeMes] = delDia(inicioMes);
  const top = results.slice(0, MAX_REVENDEDORAS_PODIO);

  // Acumulado mensual de las del podio (una sola consulta para las <= 3 elegidas, acotada al fin de esa semana).
  const placeholders = top.map(() => '?').join(', ');
  const { results: meses } = await env.DB.prepare(
    `select p.vendedora as correo, ${BASE_COMISION} as subtotal
     from ventas v
       join pedidos p on p.id = v.pedido_id
       ${LINEAS_COMISION}
     where p.vendedora in (${placeholders}) and v.cancelada = 0 and v.creado_en >= ? and v.creado_en < ?
     group by p.vendedora`,
  ).bind(...top.map((r) => r.correo), desdeMes, hastaSemana).all<{ correo: string; subtotal: number }>();
  const acumMes = new Map(meses.map((m) => [m.correo, m.subtotal]));

  const lista: RevendedoraTarjeta[] = [];
  for (let i = 0; i < top.length; i++) {
    const r = top[i];
    const posicion = i === 0 ? 1 : r.subtotal === top[i - 1].subtotal ? lista[i - 1].posicion : i + 1;
    const empatadas = results.filter((x) => x.subtotal === r.subtotal).length;
    const escalon = avanceEscalon(acumMes.get(r.correo) ?? 0);
    lista.push({
      posicion,
      nombre: r.nombre,
      escalon_pct: escalon.pct,
      siguiente_pct: escalon.siguiente,
      avance_pct: escalon.avance,
      participacion_pct: results.length >= 2 && totalSemana > 0 ? Math.round((r.subtotal * 100) / totalSemana) : null,
      empatadas,
      total_activas: results.length,
    });
  }

  const mayor = results[0].subtotal;
  const lideres = results.filter((r) => r.subtotal === mayor).map((r) => r.nombre);
  return { lista, lideres, total_activas: results.length };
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
  const [[plan], rev] = await Promise.all([
    semanasBono(env, [lunes], bono, enVivo),
    podioRevendedoras(env, lunes, enVivo ? hoy : domingo),
  ]);

  const sucursales = ordenarSucursales(plan.tiendas.map((t) => {
    const metas = metasDe(t.ventas, t.linea, bono.tope, bono.pb, dia);
    const panel = panelMetas(metas);
    const pctMeta1 = panel.base?.pct ?? 0;
    const pctVisible = panel.actual ? panel.actual.pct : (metas.at(-1)?.pct ?? 0);
    return {
      tienda: t.tienda,
      nombre: t.nombre,
      tiene_meta: metas.length > 0,
      tuvo_ventas: t.ventas > 0,
      en_base: panel.enBase,
      pct_meta1: pctMeta1,
      pct_visible: pctVisible,
      alcanzada: t.alcanzada,
      bolsa: t.bolsa,
      bono_siguiente: panel.siguienteBono?.bono ?? 0,
      record: enVivo ? false : t.record,
      logradas: panel.logradas,
      total_metas: metas.length,
      logradas_bono: panel.logradasBono,
      total_bono: panel.totalBono,
      metas,
      actual: panel.actual
        ? {
            n: panel.actual.n,
            es_base: panel.actual.es_base,
            pct: panel.actual.pct,
            bono: panel.actual.bono,
            ritmo_pct: panel.actual.ritmo_pct,
            etiqueta: panel.actual.etiqueta,
          }
        : null,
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
    revendedora: rev.lista[0] ?? null,
    revendedoras: rev.lista,
    lideres_revendedoras: rev.lideres,
    total_revendedoras_activas: rev.total_activas,
    semanas_disponibles: semanas,
  });
}
