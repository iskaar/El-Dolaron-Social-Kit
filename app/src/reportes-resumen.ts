// GET /api/reportes/resumen (Issue #802): el Resumen ejecutivo de /reportes.
// Ventas netas, tickets, piezas, descuentos y gastos del periodo y de la comparacion, por cubeta (dia, semana o mes); canales,
// categorias y la meta del mes. Las ventas salen de `lineasNetas` (mismo neto que /api/reportes), los gastos de la misma
// definicion que el tablero de inversionistas. Ocho consultas, todas sobre un rango: nada por producto. Con tienda (#1110) los gastos y la nomina son
// los de esa tienda y se avisa de lo que aun no tiene tienda.
// Sin tienda trae ademas `tiendas` (#1108): el comparativo de las tres sale de la misma consulta 1, con la tienda ACREDITADA en el group by (#1142:
// la que atendio al cliente; los descuentos y la primera venta siguen siendo de la tienda que cobro).
import { lineasNetas, acreditadaSql } from './netas.ts';
import { GASTOS_DEL_MES, tiendaDeCajaSql } from './gastos.ts';
import { diaTienda, rangoDe } from './reportes.ts';
import { TIENDAS, TIENDA_CENTRAL, cajasDe, esTienda, type Tienda } from './cuentas.ts';
import { SQL_ML, apertura, canalML, type FilaML } from './tablero-comun.ts';
import { sumarDias } from '../public/graficas.js';
import {
  COMPARACIONES, GRANOS, CLAVE_META, armarCubetas, calcularMeta, claveMetaTienda, granoEfectivo, primeroDelMes, ventanaComparacion,
} from '../public/reportes-resumen.js';

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});

type Medidas = { ventas: number; tickets: number; piezas: number; descuento: number; gastos: number };
const dia = (porDia: Map<string, Medidas>, clave: string) => {
  let m = porDia.get(clave);
  if (!m) { m = { ventas: 0, tickets: 0, piezas: 0, descuento: 0, gastos: 0 }; porDia.set(clave, m); }
  return m;
};
const entre = (clave: string, desde: string, hasta: string) => clave >= desde && clave <= hasta;

/** Los canales como /tablero (tablero-comun.ts): sin pedido = tienda; pedido de una revendedora = revendedoras; el resto, WhatsApp. */
export const CANAL = `case when v.pedido_id is null then 'tienda' when u.correo is not null then 'revendedoras' else 'whatsapp' end`;

const CLAVES_TIENDA = Object.keys(TIENDAS) as Tienda[];
const CLAVES_META = [CLAVE_META, ...CLAVES_TIENDA.map(claveMetaTienda)];

export async function reporteResumen(url: URL, env: Env, ahora = Date.now()): Promise<Response> {
  const rango = rangoDe(url, ahora);
  const periodo = { desde: rango.dia_desde, hasta: rango.dia_hasta, dias: rango.dias };

  const pedida = url.searchParams.get('tienda') ?? '';
  if (pedida && !esTienda(pedida)) return json({ error: 'Tienda invalida.' }, 400);
  const tienda: Tienda | null = esTienda(pedida) ? pedida : null;
  const deTienda = tienda ? ` and ${acreditadaSql('v')} = '${tienda}'` : '';          // la clave sale de TIENDAS: segura en el SQL
  const deTiendaSola = tienda ? ` and tienda = '${tienda}'` : '';

  const comparar = url.searchParams.get('comparar') || 'anterior';
  if (!COMPARACIONES.includes(comparar)) return json({ error: 'Comparacion invalida.' }, 400);
  const granoPedido = url.searchParams.get('grano') ?? '';
  if (granoPedido && !GRANOS.includes(granoPedido)) return json({ error: 'Grano invalido.' }, 400);
  const grano: string = granoEfectivo(granoPedido, periodo.desde, periodo.hasta);

  const ventana: { desde: string; hasta: string; dias: number } | null = ventanaComparacion(periodo.desde, periodo.hasta, comparar);
  const mes = periodo.hasta.slice(0, 7);
  const inicioMes = primeroDelMes(periodo.hasta);

  // Lo que hay que leer: el periodo, la comparacion y, para la meta, el mes de la fecha final desde el dia 1.
  const lecturaDesde = [periodo.desde, ventana?.desde ?? periodo.desde, inicioMes].sort()[0];
  const ventasDesde = apertura(lecturaDesde), ventasHasta = apertura(sumarDias(periodo.hasta, 1));
  const comparaDesde = apertura(ventana ? (ventana.desde < periodo.desde ? ventana.desde : periodo.desde) : periodo.desde);
  const ventanaA = [apertura(periodo.desde), ventasHasta], ventanaB = ventana ? [apertura(ventana.desde), apertura(sumarDias(ventana.hasta, 1))] : null;
  const fechaFin = sumarDias(periodo.hasta, 1);
  const fechaIni = ventana && ventana.desde < periodo.desde ? ventana.desde : periodo.desde;

  const [filasDia, filasCategoria, filasDescuento, filasGasto, filasML, filasMeta, sinClasificar, primeras] = await Promise.all([
    // 1. Ventas netas, tickets y piezas por dia, canal y tienda. Un ticket tiene un solo dia, un solo canal y una sola tienda: los tickets suman sin repetirse.
    env.DB.prepare(
      `${lineasNetas(`v.creado_en >= ? and v.creado_en < ?${deTienda}`)}
       select ${diaTienda('n.creado_en')} as dia, ${CANAL} as canal, ${acreditadaSql('v')} as tienda,
         count(distinct n.venta) as tickets, coalesce(sum(n.neta), 0) as ventas, coalesce(sum(n.cant), 0) as piezas
       from netas n join ventas v on v.id = n.venta
         left join pedidos p on p.id = v.pedido_id
         left join usuarios u on u.correo = p.vendedora and (',' || u.roles || ',') like '%,revendedora,%'
       where n.propietario = 'dolaron' group by 1, 2, 3`,
    ).bind(ventasDesde, ventasHasta).all<{ dia: string; canal: string; tienda: string; tickets: number; ventas: number; piezas: number }>(),
    // 2. Por categoria (las bandas juntas, como /api/reportes), el periodo y la comparacion en la misma pasada.
    env.DB.prepare(
      `${lineasNetas(`v.creado_en >= ? and v.creado_en < ?${deTienda}`)}
       select case when p.sin_inventario = 1 then 'bandas' else coalesce(nullif(p.categoria, ''), 'sin categoria') end as categoria,
         coalesce(sum(case when n.creado_en >= ? and n.creado_en < ? then n.neta end), 0) as total,
         coalesce(sum(case when n.creado_en >= ? and n.creado_en < ? then n.cant end), 0) as piezas,
         coalesce(sum(case when n.creado_en >= ? and n.creado_en < ? then n.neta end), 0) as anterior
       from netas n left join productos p on p.id = n.producto_id
       where n.propietario = 'dolaron' group by 1`,   // por posicion: `group by categoria` agrupaba por la columna p.categoria y mezclaba las bandas con la ropa (#802)
    ).bind(comparaDesde, ventasHasta, ...ventanaA, ...ventanaA, ...(ventanaB ?? ['', ''])).all<{ categoria: string; total: number; piezas: number; anterior: number }>(),
    // 3. Lo descontado por dia: la misma suma de `ventas.descuento` (sin cancelados) que el bloque de descuentos de /api/reportes.
    env.DB.prepare(
      `select ${diaTienda('creado_en')} as dia, coalesce(sum(descuento), 0) as descuento from ventas
       where cancelada = 0 and descuento > 0 and creado_en >= ? and creado_en < ?${deTiendaSola} group by dia`,
    ).bind(comparaDesde, ventasHasta).all<{ dia: string; descuento: number }>(),
    // 4. Gastos de operacion por dia y tienda: la definicion del tablero (GASTOS_DEL_MES sin pagos a inversionistas) mas la nomina pagada
    //    (pagos y adelantos; el libro guarda el pago en negativo). Con tienda se suman los de esa tienda y aparte los que aun no tienen (#1110).
    env.DB.prepare(
      `select fecha, tienda, sum(importe) as importe from (
         select fecha, tienda, importe from (${GASTOS_DEL_MES}) where categoria != 'inversionistas'
         union all
         select fecha, tienda, case tipo when 'adelanto' then importe else -importe end from nomina_movimientos
         where tipo in ('adelanto', 'pago') and fecha >= ? and fecha < ?
       ) group by fecha, tienda`,
    ).bind(fechaIni, fechaFin, `${fechaIni}T00:00:00`, `${fechaFin}T00:00:00`, fechaIni, fechaFin).all<{ fecha: string; tienda: string; importe: number }>(),
    // 5. Mercado Libre, aparte de las ventas (como el tablero): periodo y comparacion. No lleva tienda.
    tienda ? Promise.resolve({ results: [] as (FilaML & { ventana: string })[] }) : env.DB.prepare(
      `select case when m.recibido_en >= ? and m.recibido_en < ? then 'a' else 'b' end as ventana, ${SQL_ML}
       from ml_ventas m join productos p on p.id = m.producto_id
         left join ml_publicaciones pub on pub.producto_id = m.producto_id
       where m.estado != 'cancelada' and p.propietario = 'dolaron'
         and ((m.recibido_en >= ? and m.recibido_en < ?) or (m.recibido_en >= ? and m.recibido_en < ?))
       group by ventana`,
    ).bind(...ventanaA, ...ventanaA, ...(ventanaB ?? ['', ''])).all<FilaML & { ventana: string }>(),
    // 6. Las metas del mes: la del negocio y una por tienda (`meta_ventas_mes_<tienda>`, #1108). 0 o ausente = sin meta.
    env.DB.prepare(`select clave, valor from config where clave in (${CLAVES_META.map((c) => `'${c}'`).join(', ')})`).all<{ clave: string; valor: string }>(),
    // 7. Retiros de caja sin clasificar: dinero que salio del cajon como `retiro` (no `gasto`) y no esta en `gastos`. NO entran a los gastos
    //    (no se sabe que son: nomina, reparto u otra cosa); solo se cuentan para que la pantalla diga lo que el total deja fuera. Con tienda, los de sus cajas.
    env.DB.prepare(
      `select count(*) as n, coalesce(sum(r.importe), 0) as importe from retiros r
       where r.tipo = 'retiro' and r.creado_en >= ? and r.creado_en < ?
         and not exists (select 1 from gastos g where g.retiro_id = r.id)${tienda ? ` and ${tiendaDeCajaSql('r.caja')} = '${tienda}'` : ''}`,
    ).bind(...ventanaA).first<{ n: number; importe: number }>(),
    // 8. El dia de la primera venta de cada tienda (la que no sea cancelada), de todo el historial: «Abrió el ...» en el comparativo. Con tienda no hace falta.
    //    La central recorre el indice de creado_en y se detiene en su primera venta (la primera del historial). Una sucursal entra por el indice de
    //    sus cajas (una venta se cobra en una caja de su tienda, #793) y lee solo sus ventas: recorrer por fecha leia la tabla entera si aun no vendia (#1161).
    tienda ? Promise.resolve(null) : env.DB.prepare(
      `select ${CLAVES_TIENDA.map((t) => (t === TIENDA_CENTRAL
        ? `(select ${diaTienda('creado_en')} from ventas where cancelada = 0 and tienda = '${t}' order by creado_en limit 1) as ${t}`
        : `(select ${diaTienda('min(creado_en)')} from ventas indexed by ventas_caja_corte where caja in (${cajasDe(t).map((c) => `'${c}'`).join(', ')}) and cancelada = 0 and tienda = '${t}') as ${t}`)).join(', ')}`,
    ).first<Record<string, string | null>>(),
  ]);

  // --- de las filas a un mapa por dia
  const porDia = new Map<string, Medidas>();
  // Por canal, la ventana A (periodo) y la B (comparacion) se acumulan aparte.
  const porCanal = { a: new Map<string, { ventas: number; tickets: number }>(), b: new Map<string, { ventas: number; tickets: number }>() };
  const acumula = (m: Map<string, { ventas: number; tickets: number }>, canal: string, f: { ventas: number; tickets: number }) => {
    const x = m.get(canal) ?? { ventas: 0, tickets: 0 };
    x.ventas += f.ventas; x.tickets += f.tickets; m.set(canal, x);
  };
  const porTienda = new Map<string, Map<string, Medidas>>();
  for (const f of filasDia.results) {
    const m = dia(porDia, f.dia);
    m.ventas += f.ventas; m.tickets += f.tickets; m.piezas += f.piezas;
    let propias = porTienda.get(f.tienda);
    if (!propias) porTienda.set(f.tienda, propias = new Map());
    const mt = dia(propias, f.dia);
    mt.ventas += f.ventas; mt.tickets += f.tickets; mt.piezas += f.piezas;
    if (entre(f.dia, periodo.desde, periodo.hasta)) acumula(porCanal.a, f.canal, f);
    if (ventana && entre(f.dia, ventana.desde, ventana.hasta)) acumula(porCanal.b, f.canal, f);
  }
  for (const f of filasDescuento.results) dia(porDia, f.dia).descuento += f.descuento;
  let gastosSinAsignar = 0;   // con tienda: lo del periodo que aun no tiene tienda (no se suma, se avisa)
  for (const f of filasGasto.results) {
    if (tienda && !f.tienda && entre(f.fecha, periodo.desde, periodo.hasta)) gastosSinAsignar += f.importe;
    if (!tienda || f.tienda === tienda) dia(porDia, f.fecha).gastos += f.importe;
  }

  const { cubetas, totales, anterior } = armarCubetas({ desde: periodo.desde, hasta: periodo.hasta, grano, ventana, porDia });

  // --- el mejor dia del periodo
  let mejor: { dia: string; ventas: number; tickets: number } | null = null;
  let diasConVentas = 0;
  for (let d = periodo.desde; d <= periodo.hasta; d = sumarDias(d, 1)) {
    const m = porDia.get(d);
    if (m && m.tickets > 0) {
      diasConVentas += 1;
      if (!mejor || m.ventas > mejor.ventas) mejor = { dia: d, ventas: m.ventas, tickets: m.tickets };
    }
  }

  // --- canales
  const canal = (clave: string) => ({
    ventas: porCanal.a.get(clave)?.ventas ?? 0, tickets: porCanal.a.get(clave)?.tickets ?? 0,
    anterior: ventana ? porCanal.b.get(clave)?.ventas ?? 0 : null,
  });
  const fila = (clave: string) => filasML.results.find((f) => f.ventana === clave) ?? null;
  const mlA = canalML(fila('a'));
  const mercadoLibre = tienda ? null : { ...mlA, anterior: ventana ? canalML(fila('b')).total : null };

  // --- categorias: las del periodo y las que solo vendieron en la comparacion, de mayor a menor
  const categorias = filasCategoria.results.filter((f) => f.total !== 0 || f.anterior !== 0 || f.piezas !== 0)
    .map((f) => ({ ...f, anterior: ventana ? f.anterior : 0 }))
    .sort((a, b) => b.total - a.total || b.anterior - a.anterior || a.categoria.localeCompare(b.categoria));

  // --- meta del mes de la fecha final, a esa fecha; ignora el rango elegido. La del negocio, o la de la tienda elegida (#1108): cada una sale de su clave.
  const diasMes = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate();
  const montos = new Map(filasMeta.results.map((f) => [f.clave, Number(f.valor)]));
  const metaDe = (clave: string, ventasDelDia: Map<string, Medidas>) => {
    const crudo = montos.get(clave);
    const acumulado: number[] = [];
    let suma = 0;
    for (let d = inicioMes; d <= periodo.hasta; d = sumarDias(d, 1)) { suma += ventasDelDia.get(d)?.ventas ?? 0; acumulado.push(suma); }
    return calcularMeta({ monto: Number.isSafeInteger(crudo) && crudo! > 0 ? crudo : null, acumuladoPorDia: acumulado, diasMes });
  };
  const metaMes = metaDe(tienda ? claveMetaTienda(tienda) : CLAVE_META, porDia);   // con tienda, `porDia` ya es solo de esa tienda

  // --- el comparativo de las tiendas (#1108): sale de las mismas filas del dia; la suma de las tres es el total de arriba, al centavo.
  const tiendas = tienda ? null : CLAVES_TIENDA.map((clave) => {
    const propias = porTienda.get(clave) ?? new Map<string, Medidas>();
    const { cubetas: propiasCubetas, totales: propios, anterior: previo } = armarCubetas({
      desde: periodo.desde, hasta: periodo.hasta, grano, ventana, porDia: propias, medidas: ['ventas', 'tickets', 'piezas'],
    });
    const m = metaDe(claveMetaTienda(clave), propias);
    return {
      clave, nombre: TIENDAS[clave].nombre, totales: propios, anterior: previo, serie: propiasCubetas.map((c) => (c as unknown as Medidas).ventas),
      primera_venta: primeras?.[clave] ?? null,
      meta: m.monto ? { monto: m.monto, avance_pct: m.avance_pct, proyeccion: m.proyeccion, proyeccion_pct: m.proyeccion_pct, cerrado: m.cerrado, confiable: m.confiable } : null,
    };
  });

  return json({
    periodo, comparar, comparacion: ventana, grano, tienda: tienda ?? '',
    totales, anterior,
    cubetas,
    canales: { tienda: canal('tienda'), whatsapp: canal('whatsapp'), revendedoras: canal('revendedoras'), mercado_libre: mercadoLibre },
    categorias,
    retiros_sin_clasificar: { n: sinClasificar?.n ?? 0, importe: sinClasificar?.importe ?? 0 },
    gastos_sin_asignar: tienda ? gastosSinAsignar : null,
    mejor_dia: mejor, dias_con_ventas: diasConVentas,
    meta_mes: mes, meta: metaMes,
    tiendas,
  });
}
