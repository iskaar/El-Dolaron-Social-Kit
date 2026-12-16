// GET /api/reportes/dia (Issue #1139): la vista «Día» de /reportes. Un dia contra los mismos dias de la semana de las N semanas
// anteriores (dia completo y «a esta hora»), su ritmo por hora, cada sucursal contra su propio promedio y las metas de cada una:
// la semana (las del bono) y el mes (#1108).
// Dos definiciones a proposito: las ventas del dia, de las horas, del mes y la historia de las proyecciones son el neto de Resumen
// (`lineasNetas`, solo lo de El Dolaron, con revendedoras); las ventas de la meta semanal son las del bono y la caja (`semanasBono`:
// sin revendedoras, con FEP).
// Consultas: 1) ventas por dia, tienda y hora sobre UN rango (de lo mas viejo entre las N semanas y el dia 1 del mes, hasta el fin de
// `fecha`); 2) las metas del mes en config; 3) configBono; y las 4 de `semanasBono` para la semana de `fecha`. Nada por producto.
import { lineasNetas } from './netas.ts';
import { DIA, hoyTienda } from './reportes.ts';
import { TIENDAS, esTienda, type Tienda } from './cuentas.ts';
import { apertura } from './tablero-comun.ts';
import { configBono, escalonesBono, lunesDe, semanasBono, sumarDias } from './equipo.ts';
import { metasDe } from './retos.ts';
import { porDelante, ritmoPct } from '../public/retos.js';
import { calcularMeta, claveMetaTienda, diasDelMes, primeroDelMes } from '../public/reportes-resumen.js';

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});

export const SEMANAS_DIA = [4, 8, 12];
const CLAVES = Object.keys(TIENDAS) as Tienda[];

/**
 * Las proyecciones (cierre del dia y de la semana) dividen lo que hay entre la fraccion que normalmente ya se llevaba a esta hora.
 * A primera hora del dia, o el lunes temprano, esa fraccion es de unos centavos y la proyeccion sale disparatada (una venta de $250
 * a las 9:05 «proyectaba» cientos de miles). Por debajo de este porcentaje (lo que se llevaba a esta hora contra el dia o la semana
 * completa, en la historia) no se proyecta: sale null. Decision de Isaac (#1139).
 */
export const MIN_FRACCION_PROYECCION = 15;
/** ¿La parte llevada (`parte` de `todo`) alcanza para proyectar? En enteros: sin redondeos de por medio. */
const alcanza = (parte: number, todo: number) => parte > 0 && parte * 100 >= MIN_FRACCION_PROYECCION * todo;

/** Dia de la semana de un dia de tienda: 1 = lunes ... 7 = domingo. */
export const diaSemana = (dia: string) => (new Date(`${dia}T12:00:00Z`).getUTCDay() + 6) % 7 + 1;
/** La hora de la tienda (UTC-6) de un instante: 'HH:MM:SS'. */
export const relojTienda = (ahora: number) => new Date(ahora - 6 * 3_600_000).toISOString().slice(11, 19);
const diaReal = (dia: string) => DIA.test(dia) && new Date(`${dia}T12:00:00Z`).toISOString().slice(0, 10) === dia;

/**
 * Una fila por dia de tienda, tienda, hora y lado del corte. Solo los dias de la semana que se comparan hora por hora (el de `fecha` y, con la
 * semana en curso, el de hoy) traen la hora; los demas van con hora -1 (el dia entero). `antes` = 0 solo para lo vendido despues del reloj del corte
 * en esos dias. Un ticket cae en una sola fila: los tickets suman sin repetirse. Un solo SELECT (D1 admite 5 terminos por compound; aqui no hay union).
 */
export const consultaDia = (filtro: string) => `${lineasNetas(filtro)},
  h as (select n.venta, n.neta, n.cant, v.tienda, datetime(n.creado_en, '-6 hours') as l
        from netas n join ventas v on v.id = n.venta where n.propietario = 'dolaron')
  select substr(l, 1, 10) as dia, tienda,
    case when strftime('%w', l) in (?, ?) then cast(substr(l, 12, 2) as integer) else -1 end as hora,
    case when strftime('%w', l) in (?, ?) and substr(l, 12, 8) > ? then 0 else 1 end as antes,
    count(distinct venta) as tickets, coalesce(sum(neta), 0) as ventas, coalesce(sum(cant), 0) as piezas
  from h group by 1, 2, 3, 4`;

type Fila = { dia: string; tienda: string; hora: number; antes: number; tickets: number; ventas: number; piezas: number };
type Medida = {
  fecha: string; ventas: number; tickets: number; piezas: number; a_esta_hora: number; tickets_a_esta_hora: number;
  por_hora: number[]; tickets_por_hora: number[];
};

/** Lo de un dia a partir de sus filas. Con `cortar`, «a esta hora» es lo de antes del corte; sin el, el dia completo. */
function medir(fecha: string, filas: Fila[], cortar: boolean): Medida {
  const m: Medida = {
    fecha, ventas: 0, tickets: 0, piezas: 0, a_esta_hora: 0, tickets_a_esta_hora: 0,
    por_hora: Array(24).fill(0), tickets_por_hora: Array(24).fill(0),
  };
  for (const f of filas) {
    m.ventas += f.ventas; m.tickets += f.tickets; m.piezas += f.piezas;
    if (f.hora >= 0) { m.por_hora[f.hora] += f.ventas; m.tickets_por_hora[f.hora] += f.tickets; }
    if (!cortar || f.antes) { m.a_esta_hora += f.ventas; m.tickets_a_esta_hora += f.tickets; }
  }
  return m;
}

/** Promedio (enteros, Math.round) de los dias que cuentan; sin ninguno, todo en 0. */
function promediar(dias: Medida[]) {
  const n = dias.length;
  const prom = (valor: (m: Medida) => number) => (n ? Math.round(dias.reduce((s, m) => s + valor(m), 0) / n) : 0);
  return {
    dias_validos: n, ventas: prom((m) => m.ventas), tickets: prom((m) => m.tickets), piezas: prom((m) => m.piezas),
    a_esta_hora: prom((m) => m.a_esta_hora), tickets_a_esta_hora: prom((m) => m.tickets_a_esta_hora),
    por_hora: Array.from({ length: 24 }, (_, h) => prom((m) => m.por_hora[h])),
  };
}

const porDia = (filas: Fila[]) => {
  const mapa = new Map<string, Fila[]>();
  for (const f of filas) { const lista = mapa.get(f.dia); if (lista) lista.push(f); else mapa.set(f.dia, [f]); }
  return mapa;
};

export async function reporteDia(url: URL, env: Env, ahora = Date.now()): Promise<Response> {
  const q = url.searchParams;
  const hoy = hoyTienda(ahora);
  const fecha = q.get('fecha') || hoy;
  if (!diaReal(fecha)) return json({ error: 'Fecha invalida: usa el formato AAAA-MM-DD.' }, 400);
  if (fecha > hoy) return json({ error: 'La fecha no puede ser futura.' }, 400);
  const semanasTexto = q.get('semanas') || '4';
  const semanas = Number(semanasTexto);
  if (!SEMANAS_DIA.includes(semanas) || String(semanas) !== semanasTexto) return json({ error: 'Semanas invalidas: 4, 8 o 12.' }, 400);
  const pedida = q.get('tienda') ?? '';
  if (pedida && !esTienda(pedida)) return json({ error: 'Tienda invalida.' }, 400);
  const tienda: Tienda | null = esTienda(pedida) ? pedida : null;
  const deTienda = tienda ? ` and v.tienda = '${tienda}'` : '';          // la clave sale de TIENDAS: segura en el SQL
  const lasTiendas = tienda ? [tienda] : CLAVES;

  // --- calendario. «A esta hora»: hoy, el reloj de la tienda; otro dia, el dia completo.
  const esHoy = fecha === hoy;
  const reloj = relojTienda(ahora);
  const corte = esHoy ? reloj.slice(0, 5) : '24:00';
  const dia = diaSemana(fecha);
  const lunes = lunesDe(fecha);
  // La semana de `fecha` sigue abierta si incluye hoy: entonces su avance va hasta hoy a esta hora (el dia `diaCorte`); cerrada, hasta el domingo.
  const abierta = sumarDias(lunes, 6) >= hoy;
  const diaCorte = abierta ? diaSemana(hoy) : 7;
  const diasRestantes = abierta ? 8 - diaCorte : 0;
  const pasadas = Array.from({ length: semanas }, (_, i) => sumarDias(fecha, -7 * (i + 1)));
  const lunesPrevios = Array.from({ length: semanas }, (_, i) => sumarDias(lunes, -7 * (i + 1)));
  const primero = primeroDelMes(fecha);
  const desde = lunesPrevios.at(-1)! < primero ? lunesPrevios.at(-1)! : primero;
  // Dias de la semana (SQLite %w: 0 = domingo) que van hora por hora, y el reloj que parte la hora del corte (sin semana abierta no se parte nada).
  const conHora = [String(dia % 7), String((abierta ? diaCorte : dia) % 7)];
  const relojCorte = abierta ? reloj : '24:00:00';

  const [ventas, metasMes, { bono, plan }] = await Promise.all([
    env.DB.prepare(consultaDia(`v.creado_en >= ? and v.creado_en < ?${deTienda}`))
      .bind(apertura(desde), apertura(sumarDias(fecha, 1)), ...conHora, ...conHora, relojCorte).all<Fila>(),
    // La meta del mes de cada tienda (#1108): `meta_ventas_mes_<tienda>`; 0, ausente o basura = sin meta.
    env.DB.prepare(`select clave, valor from config where clave in (${CLAVES.map((t) => `'${claveMetaTienda(t)}'`).join(', ')})`)
      .all<{ clave: string; valor: string }>(),
    // La semana con la regla del bono, la misma de la caja (`avanceTienda`): sin historial de record.
    configBono(env).then(async (bono) => ({ bono, plan: (await semanasBono(env, [lunes], bono, true))[0] })),
  ]);

  const todas = porDia(ventas.results);
  const deCada = new Map(CLAVES.map((t) => [t, porDia(ventas.results.filter((f) => f.tienda === t))]));

  // --- el dia, los mismos dias de semanas pasadas y su promedio, para un juego de filas (todas o las de una tienda)
  const comparar = (filas: Map<string, Fila[]>) => {
    const delDia = medir(fecha, filas.get(fecha) ?? [], false);
    // Un dia sin ni un ticket (cerrado, o la tienda aun no abria) no entra al promedio.
    const pasados = pasadas.map((d) => { const m = medir(d, filas.get(d) ?? [], esHoy); return { ...m, cuenta: m.tickets > 0 }; });
    const promedio = promediar(pasados.filter((p) => p.cuenta));
    const proyeccion = esHoy && alcanza(promedio.a_esta_hora, promedio.ventas)
      ? Math.round(delDia.ventas * promedio.ventas / promedio.a_esta_hora) : null;
    return { delDia, pasados, promedio, proyeccion };
  };
  const general = comparar(tienda ? deCada.get(tienda)! : todas);

  const tiendas = tienda ? null : CLAVES.map((t) => {
    const c = comparar(deCada.get(t)!);
    return {
      tienda: t, nombre: TIENDAS[t].nombre, ventas: c.delDia.ventas, tickets: c.delDia.tickets,
      a_esta_hora_prom: c.promedio.a_esta_hora, ventas_prom: c.promedio.ventas, dias_validos: c.promedio.dias_validos,
      hace_una_semana: c.pasados[0].a_esta_hora, proyeccion_dia: c.proyeccion,
    };
  });

  // --- la semana: cifras del bono; la proyeccion usa la historia de la tienda (neto de Resumen) hasta el mismo dia y hora.
  const configurada = !!bono.desde && bono.tope > 0 && lunes >= bono.desde;
  // `semanas`: cuantas de las N semanas anteriores tuvieron ventas (las que usa la proyeccion), con la semana cerrada tambien. Sin ellas
  // la proyeccion es null por falta de historia; con ellas, puede ser null por el umbral (o porque la semana ya cerro).
  const historiaSemana = (filas: Map<string, Fila[]>, ventasMeta: number) => {
    let parcial = 0, completa = 0, semanas = 0;
    for (const l of lunesPrevios) {
      let p = 0, c = 0;
      for (let i = 0; i < 7; i++) {
        for (const f of filas.get(sumarDias(l, i)) ?? []) {
          c += f.ventas;
          if (i < diaCorte - 1 || (i === diaCorte - 1 && f.antes)) p += f.ventas;
        }
      }
      if (c > 0) { parcial += p; completa += c; semanas++; }   // solo las semanas con ventas
    }
    // fraccion = parcial / completa; semana cerrada, sin semanas con ventas o por debajo del umbral: null.
    const proyeccion = abierta && completa > 0 && alcanza(parcial, completa) ? Math.round(ventasMeta * completa / parcial) : null;
    return { semanas, proyeccion };
  };
  const semana = {
    lunes, dia, dias_restantes: diasRestantes, ritmo_pct: ritmoPct(diaCorte), configurada,
    tiendas: lasTiendas.map((t) => {
      const b = plan.tiendas.find((x) => x.tienda === t)!;
      const metas = (configurada ? escalonesBono(b.linea, bono.tope, bono.pb) : [])
        .map((e) => ({ n: e.n, valor: e.valor, bono: e.bono, lograda: b.ventas >= e.valor }));
      const sigue = metas.find((m) => !m.lograda);
      const historia = historiaSemana(deCada.get(t)!, b.ventas);
      return {
        tienda: t, nombre: b.nombre, ventas: b.ventas, linea: b.linea, metas, meta_lograda: b.meta_lograda, bolsa: b.bolsa,
        siguiente: sigue ? {
          n: sigue.n, falta: sigue.valor - b.ventas, por_dia: diasRestantes > 0 ? Math.ceil((sigue.valor - b.ventas) / diasRestantes) : null,
        } : null,
        proyeccion: historia.proyeccion, semanas_historia: historia.semanas,
        por_delante: porDelante(metasDe(b.ventas, b.linea, bono.tope, bono.pb, diaCorte), diaCorte),
      };
    }),
  };

  // --- el mes de `fecha`, del dia 1 a `fecha`: el mismo calculo de la meta de Resumen.
  const montos = new Map(metasMes.results.map((f) => [f.clave, Number(f.valor)]));
  const mes = {
    mes: fecha.slice(0, 7),
    tiendas: lasTiendas.map((t) => {
      const filas = deCada.get(t)!;
      const acumulado: number[] = [];
      let suma = 0;
      for (let d = primero; d <= fecha; d = sumarDias(d, 1)) { suma += (filas.get(d) ?? []).reduce((s, f) => s + f.ventas, 0); acumulado.push(suma); }
      const crudo = montos.get(claveMetaTienda(t));
      const monto = Number.isSafeInteger(crudo) && crudo! > 0 ? crudo! : 0;
      const m = calcularMeta({ monto: monto || null, acumuladoPorDia: acumulado, diasMes: diasDelMes(fecha) });
      return {
        tienda: t, nombre: TIENDAS[t].nombre, meta: monto, ventas: m.acumulado,
        avance_pct: monto ? m.avance_pct : 0, proyeccion: monto ? m.proyeccion : null,
      };
    }),
  };

  const { delDia, pasados, promedio, proyeccion } = general;
  return json({
    fecha, dia_semana: dia, es_hoy: esHoy, corte, tienda: tienda ?? '', semanas,
    dia: { fecha, ventas: delDia.ventas, tickets: delDia.tickets, piezas: delDia.piezas, por_hora: delDia.por_hora, tickets_por_hora: delDia.tickets_por_hora },
    pasados: pasados.map((p) => ({
      fecha: p.fecha, ventas: p.ventas, tickets: p.tickets, piezas: p.piezas, a_esta_hora: p.a_esta_hora,
      tickets_a_esta_hora: p.tickets_a_esta_hora, por_hora: p.por_hora, cuenta: p.cuenta,
    })),
    promedio,
    proyeccion_dia: proyeccion,
    tiendas,
    metas: { semana, mes },
  });
}
