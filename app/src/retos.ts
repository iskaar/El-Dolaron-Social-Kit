/**
 * Retos (Issue #752, Fase 2 de #749): logros individuales pagados en Dolarones y la pantalla «Mis retos».
 * Ranking PRIVADO: nada aqui compara personas; cada empleada solo ve lo suyo.
 * Un cron diario revisa las ventas de hace 8 dias (el clawback de 7 dias queda implicito: cancelada o devuelta no paga).
 * Cada logro es una fila unica (correo, logro, ref) en `retos_logros`, asi que correr el cron dos veces no paga doble;
 * el credito es un lote de Dolarones `origen = 'reto'` (centavos: 1 D = 100) con id fijo `reto:<logro>`.
 */
import { lineasNetas } from './netas.ts';
import { hoyTienda, delDia } from './reportes.ts';
import { lunesDe, sumarDias, semanasBono, configBono, notaBono, loteBono, escalonesBono } from './equipo.ts';
import { porDelante, ritmoPct } from '../public/retos.js';
import { esGenerico } from '../public/venta.js';
import { TIENDA_CENTRAL, esTienda } from './cuentas.ts';
import { saldo, acreditarReto } from './dolarones.ts';
import { pushA } from './push.ts';

/** Dia de tienda AAAAMMDD como AAAA-MM-DD. */
const diaDe = (n: number) => String(n).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});

const OMISIONES = {
  reto_dias_viejo: 90, reto_d_viejo: 50, reto_stock_alto: 5, reto_d_stock: 30, reto_racha_dias: 5,
  reto_d_racha: 100, reto_d_socio: 30, reto_d_apartado: 30, reto_d_tope_mes: 500,
  // #1059: reto de bultos para una sola persona; apagado (0) por omision. `reto_bultos_empleado` es texto y se lee aparte.
  reto_bultos_desde: 0, reto_bultos_hasta: 0, reto_bultos_piezas: 300, reto_d_bultos: 0,
};
type ConfigRetos = typeof OMISIONES;
// El cron corre cada 15 min: la corrida diaria es la que cae a las 03:00 de la tienda (09:00 UTC).
export const esCorridaDiaria = (ms: number) => { const f = new Date(ms); return f.getUTCHours() === 9 && f.getUTCMinutes() < 15; };

export async function configRetos(env: Env): Promise<ConfigRetos> {
  const { results } = await env.DB.prepare(`select clave, valor from config where clave like 'reto\\_%' escape '\\'`)
    .all<{ clave: string; valor: string }>();
  const cfg = { ...OMISIONES };
  for (const { clave, valor } of results) {
    const n = Number(valor);
    if (clave in cfg && Number.isInteger(n) && n >= 0) cfg[clave as keyof ConfigRetos] = n;
  }
  return cfg;
}

/**
 * Reto de bultos (#1059): el id de la persona configurada, o null si el reto esta apagado (sin persona, sin periodo, sin premio,
 * o sin piezas por premio). El id es de `empleados`; quien lo use debe revisar que siga activa y con cuenta.
 */
async function empleadoDelReto(env: Env, cfg: ConfigRetos): Promise<string | null> {
  if (!(cfg.reto_d_bultos > 0 && cfg.reto_bultos_desde > 0 && cfg.reto_bultos_hasta >= cfg.reto_bultos_desde
    && cfg.reto_bultos_piezas > 0)) return null;
  const fila = await env.DB.prepare(`select valor from config where clave = 'reto_bultos_empleado'`).first<{ valor: string }>();
  return fila?.valor || null;
}

/**
 * Piezas del periodo que cuentan para el reto (#1073): bulto real (ni «parte» de #982 ni diferencia de #978) de Soledad a una sucursal,
 * sellado en el periodo (fecha de tienda, UTC-6); suma las unidades que no son ropa (las del bulto mas las de sus partes), sin minimo por bulto.
 * `validas`: de bultos ya recibidos y con neto de sobrantes/faltantes en cero por pieza (con diferencia, el bulto no aporta ninguna).
 * `en_camino`: de bultos cerrados (tambien a medio recibir pieza por pieza).
 */
export async function bultosDelReto(env: Env, cfg: ConfigRetos) {
  // ponytail: una subconsulta por bulto del periodo; con miles de bultos habria que acotar `bultos` por fecha de cierre con un indice.
  const fila = await env.DB.prepare(
    `select coalesce(sum(case when estado = 'recibido' then general end), 0) as validas, coalesce(sum(case when estado = 'cerrado' then general end), 0) as en_camino from (
       select b.estado,
         (select coalesce(sum(l.cantidad), 0) from bulto_lineas l join productos p on p.id = l.producto_id
           where l.quitada_en is null and p.categoria <> 'ropa'
             and (l.bulto_id = b.id or l.bulto_id in (select d.id from bultos d where d.folio > b.folio || '/' and d.folio < b.folio || '0'))) as general
       from bultos b
       where b.estado in ('cerrado', 'recibido') and b.origen = '${TIENDA_CENTRAL}' and b.destino <> '${TIENDA_CENTRAL}'
         and b.folio not like '%/%' and b.transicion not like 'diferencia:%'
         and cast(strftime('%Y%m%d', b.cerrado_en, '-6 hours') as integer) between ?1 and ?2
         and not exists (select 1 from bultos x join bulto_lineas lx on lx.bulto_id = x.id
           where x.transicion = 'diferencia:' || b.folio and x.estado = 'recibido'
           group by lx.producto_id having sum(case when x.destino = b.destino then lx.cantidad else -lx.cantidad end) <> 0)
     )`,
  ).bind(cfg.reto_bultos_desde, cfg.reto_bultos_hasta).first<{ validas: number; en_camino: number }>();
  return { validas: fila?.validas ?? 0, en_camino: fila?.en_camino ?? 0 };
}

interface Candidato { correo: string; logro: string; ref: string; d: number }

/** Venta que cuenta: no cancelada, sin devolucion (ni de dinero ni de Dolarones) y que no es compra de la propia empleada. */
const VENTA_VALIDA = `v.cancelada = 0 and v.devuelto = 0 and v.dolarones_devueltos = 0 and v.cliente_id is not e.cliente_id`;

/** Dias trabajados de `e` hasta `hasta` (el mas reciente primero) y si en cada uno atendio al menos una venta. Base de la racha: la usa el cron y /api/retos/mios. */
async function diasConVenta(env: Env, e: { id: string; correo: string; cliente_id: string }, hasta: string, limite: number) {
  // ponytail: el dia de la venta se saca con diaTienda por fila; ventas_vendedora acota por persona. Con miles de ventas por persona, usar rangos por dia.
  const { results } = await env.DB.prepare(
    `select a.fecha, exists(select 1 from ventas v where v.vendedora = ?1 and v.cancelada = 0 and v.devuelto = 0
       and v.dolarones_devueltos = 0 and v.cliente_id is not ?2
       and substr(datetime(v.creado_en, '-6 hours'), 1, 10) = a.fecha) as vendio
     from asistencias a where a.empleado_id = ?3 and a.fecha <= ?4 order by a.fecha desc limit ?5`,
  ).bind(e.correo, e.cliente_id, e.id, hasta, limite).all<{ fecha: string; vendio: number }>();
  return results;
}

/** Lo que ganaron las empleadas ligadas el dia `dia` de la tienda, sin importar si ya se registro. */
async function candidatosDelDia(env: Env, cfg: ConfigRetos, dia: string): Promise<Candidato[]> {
  const [desde, hasta] = delDia(dia);
  const salida: Candidato[] = [];
  const agregar = (filas: { correo: string; ref: string | number }[], logro: string, d: number) => {
    if (d > 0) for (const f of filas) salida.push({ correo: f.correo, logro, ref: String(f.ref), d });
  };

  // Antiguedad y Desatorar: por linea vendida.
  // #1257: el stock es el de la tienda donde se cobró (v.tienda): Soledad = productos.stock, una sucursal = existencia_tienda. Los genéricos
  // por precio (SK/CR, #980) quedan fuera de estos dos logros: no son mercancía vieja, y contar la sucursal les habría dado Desatorar.
  // ponytail: el stock al momento de la venta se reconstruye con stock actual - movimientos posteriores (movimientos_existencia),
  // una consulta por linea del dia; si el dia llegara a tener miles de lineas conviene pedirlo por producto.
  const { results: lineas } = await env.DB.prepare(
    `select e.correo, l.id as ref, p.codigo,
       coalesce(julianday(v.creado_en) - julianday(p.creado_en) >= ?, 0) as viejo,
       case when v.tienda = '${TIENDA_CENTRAL}' then p.stock
         else coalesce((select x.unidades from existencia_tienda x where x.producto_id = l.producto_id and x.tienda = v.tienda), 0) end
       + l.cantidad - coalesce((select sum(m.cantidad) from movimientos_existencia m
         where m.producto_id = l.producto_id and m.tienda = v.tienda and m.en > v.registrado_en), 0) >= ? as alto
     from venta_lineas l join ventas v on v.id = l.venta_id join productos p on p.id = l.producto_id
       join empleados e on e.correo = v.vendedora
     where e.activo = 1 and e.correo <> '' and ${VENTA_VALIDA} and v.creado_en >= ? and v.creado_en < ?
       and l.cantidad > l.cancelada_cantidad and p.sin_inventario = 0 and l.propietario = 'dolaron'`,
  ).bind(cfg.reto_dias_viejo, cfg.reto_stock_alto, desde, hasta).all<{ correo: string; ref: number; codigo: string | null; viejo: number; alto: number }>();
  const unicas = lineas.filter((l) => !esGenerico(l.codigo));
  agregar(unicas.filter((l) => l.viejo), 'antiguedad', cfg.reto_d_viejo);
  agregar(unicas.filter((l) => l.alto), 'desatorar', cfg.reto_d_stock);

  // Socio nuevo: lo registro ella y el socio compro ese mismo dia.
  const { results: socios } = await env.DB.prepare(
    `select e.correo, c.id as ref from clientes c join empleados e on e.correo = c.registrado_por
     where e.activo = 1 and e.correo <> '' and c.id <> e.cliente_id and c.creado_en >= ? and c.creado_en < ?
       and exists (select 1 from ventas v where v.cliente_id = c.id and ${VENTA_VALIDA} and v.creado_en >= ? and v.creado_en < ?)`,
  ).bind(desde, hasta, desde, hasta).all<{ correo: string; ref: string }>();
  agregar(socios, 'socio', cfg.reto_d_socio);

  // Apartado cerrado: el dia de la venta que lo liquido.
  const { results: apartados } = await env.DB.prepare(
    `select e.correo, p.id as ref from pedidos p join ventas v on v.id = p.venta_id join empleados e on e.correo = p.vendedora
     where p.estado = 'vendido' and e.activo = 1 and e.correo <> '' and ${VENTA_VALIDA} and v.creado_en >= ? and v.creado_en < ?`,
  ).bind(desde, hasta).all<{ correo: string; ref: string }>();
  agregar(apartados, 'apartado', cfg.reto_d_apartado);

  // Racha: dias TRABAJADOS seguidos (asistencias; los dias de descanso no la rompen) con al menos una venta atendida.
  // Un dia trabajado sin venta la corta. Se paga en cada multiplo exacto de la racha; ref = ese ultimo dia.
  if (cfg.reto_racha_dias > 0 && cfg.reto_d_racha > 0) {
    const { results: trabajan } = await env.DB.prepare(
      `select e.id, e.correo, e.cliente_id from empleados e join asistencias a on a.empleado_id = e.id
       where e.activo = 1 and e.correo <> '' and a.fecha = ?`,
    ).bind(dia).all<{ id: string; correo: string; cliente_id: string }>();
    for (const e of trabajan) {
      const dias = await diasConVenta(env, e, dia, cfg.reto_racha_dias * 40);
      let largo = 0;
      while (largo < dias.length && dias[largo].vendio) largo++;
      if (largo > 0 && largo % cfg.reto_racha_dias === 0) agregar([{ correo: e.correo, ref: dia }], 'racha', cfg.reto_d_racha);
    }
  }
  return salida;
}

/**
 * Cron diario: registra los logros de los dias 8 a 10 antes de hoy (tres dias para que una corrida perdida no pierda nada;
 * es idempotente) y paga en Dolarones los que no tengan su lote. Devuelve cuantos logros nuevos registro.
 */
export async function otorgarLogros(env: Env, ahora = Date.now()): Promise<number> {
  const cfg = await configRetos(env);
  const iso = new Date(ahora).toISOString();
  const mes = hoyTienda(ahora).slice(0, 7);
  let nuevos = 0;
  for (const atras of [10, 9, 8]) {
    for (const c of await candidatosDelDia(env, cfg, sumarDias(hoyTienda(ahora), -atras))) {
      // El tope mensual se calcula en la misma sentencia: lo que no cabe se registra con d = 0.
      const r = await env.DB.prepare(
        `insert into retos_logros (id, correo, logro, ref, d, creado_en)
         select ?1, ?2, ?3, ?4, max(0, min(?5, ?6 - coalesce((select sum(d) from retos_logros
           where correo = ?2 and logro <> 'bultos' and substr(datetime(creado_en, '-6 hours'), 1, 7) = ?7), 0))), ?8
         where 1 on conflict (correo, logro, ref) do nothing`,
      ).bind(crypto.randomUUID(), c.correo, c.logro, c.ref, c.d, cfg.reto_d_tope_mes, mes, iso).run();
      nuevos += r.meta.changes;
    }
  }

  // Reto de bultos (#1059): con el estado de hoy, una tanda por cada `reto_bultos_piezas` piezas validas (#1073). Sin recorte del tope mensual.
  // Lo ya registrado no se quita si despues aparece una diferencia: el siguiente bulto valido repone el hueco.
  const idBultos = await empleadoDelReto(env, cfg);
  const persona = idBultos
    ? await env.DB.prepare(`select correo from empleados where id = ? and activo = 1 and correo <> ''`).bind(idBultos).first<{ correo: string }>() : null;
  if (persona) {
    const { validas } = await bultosDelReto(env, cfg);
    for (let n = 1; n <= Math.floor(validas / cfg.reto_bultos_piezas); n++) {
      const r = await env.DB.prepare(
        `insert into retos_logros (id, correo, logro, ref, d, creado_en) values (?, ?, 'bultos', ?, ?, ?) on conflict (correo, logro, ref) do nothing`,
      ).bind(crypto.randomUUID(), persona.correo, `${cfg.reto_bultos_desde}:${n}`, cfg.reto_d_bultos, iso).run();
      nuevos += r.meta.changes;
    }
  }

  // Pago: todo logro con d > 0 sin lote. Tambien repara una corrida que se corto entre registrar y pagar.
  const { results: porPagar } = await env.DB.prepare(
    `select r.id, r.logro, r.d, e.id as empleado, e.nombre, e.correo, e.cliente_id from retos_logros r
     join empleados e on e.correo = r.correo
     where r.d > 0 and not exists (select 1 from dolarones_lotes where id = 'reto:' || r.id) order by r.creado_en, r.id`,
  ).all<{ id: string; logro: string; d: number; empleado: string; nombre: string; correo: string; cliente_id: string }>();
  const cuentas = new Map<string, string>();   // la lista trae cliente_id de antes de pagar: la cuenta recien creada se recuerda aqui
  for (const p of porPagar) {
    const cliente = await acreditarReto(env, { id: p.empleado, nombre: p.nombre, correo: p.correo, cliente_id: cuentas.get(p.empleado) ?? p.cliente_id }, `reto:${p.id}`, p.d * 100, ahora);
    cuentas.set(p.empleado, cliente);
    await pushA(env, p.correo, '¡Ganaste un reto!', `${ETIQUETAS[p.logro] ?? p.logro}: +${p.d} Dolarones.`)
      .catch((error) => console.error(JSON.stringify({ mensaje: 'push de reto fallido', error: String(error).slice(0, 200) })));
  }
  return nuevos;
}

const ETIQUETAS: Record<string, string> = {
  antiguedad: 'Pieza con antigüedad', desatorar: 'Desatorar inventario', racha: 'Racha de días con venta',
  socio: 'Socio nuevo', apartado: 'Apartado cerrado', bultos: 'Bultos que llegan bien',
};

/** Ventas netas, tickets, socios nuevos y apartados cerrados atendidos por `correo` en [desdeDia, hastaDia). */
async function numerosDe(env: Env, correo: string, desdeDia: string, hastaDia: string) {
  const [desde, hasta] = [delDia(desdeDia)[0], delDia(hastaDia)[0]];
  const [ventas, socios, apartados] = await Promise.all([
    env.DB.prepare(
      `${lineasNetas('v.creado_en >= ? and v.creado_en < ? and v.vendedora = ?')}
       select count(distinct venta) as tickets, coalesce(sum(neta), 0) as ventas from netas where propietario = 'dolaron'`,
    ).bind(desde, hasta, correo).first<{ tickets: number; ventas: number }>(),
    env.DB.prepare('select count(*) as n from clientes where registrado_por = ? and creado_en >= ? and creado_en < ?')
      .bind(correo, desde, hasta).first<{ n: number }>(),
    env.DB.prepare(
      `select count(*) as n from pedidos p join ventas v on v.id = p.venta_id
       where p.vendedora = ? and p.estado = 'vendido' and v.cancelada = 0 and v.creado_en >= ? and v.creado_en < ?`,
    ).bind(correo, desde, hasta).first<{ n: number }>(),
  ]);
  return { ventas: ventas?.ventas ?? 0, tickets: ventas?.tickets ?? 0, socios: socios?.n ?? 0, apartados: apartados?.n ?? 0 };
}

/** Dia de la semana de un dia de tienda: 1 = lunes ... 7 = domingo. */
const diaSemana = (dia: string) => (new Date(`${dia}T12:00:00Z`).getUTCDay() + 6) % 7 + 1;

/**
 * Metas semanales de una tienda (#760, #935, #1038, #1057):
 * - Sin etapa de "base" aparte: 4 metas iguales entre `linea` (venta minima) y `tope` (La grande): Meta 1, Meta 2, Meta 3 y La grande (n = 1..4).
 * - Requiere `linea > 0` y `tope > linea`; sin ambos devuelve `[]`.
 * - Cada barra se mide desde $0 hasta su meta (`floor(ventas * 100 / valor)`) y se logra al alcanzarla (`ventas >= valor`).
 * - Meta 1 lleva `minima_pct` (`round(linea * 100 / valor_1)`): el marcador de venta minima dentro de la primer barra.
 * - `bono` es la bolsa fija en centavos al alcanzar esa meta (no es comision continua ni se suman entre metas).
 * - `ritmo_pct`: posicion del ritmo esperado del dia `dia` sobre la barra (`ritmoPct(dia)`).
 * Nunca salen ventas ni venta minima ni tope en pesos; solo porcentajes y bolsa de bono.
 */
export function metasDe(ventas: number, linea: number, tope: number, pb = 0, dia?: number) {
  const escalones = escalonesBono(linea, tope, pb);
  if (!escalones.length) return [];
  const ritmo_pct = dia != null ? ritmoPct(dia) : undefined;
  return escalones.map((e) => ({
    n: e.n,
    pct: e.valor > 0 ? Math.floor(ventas * 100 / e.valor) : 0,
    bono: e.bono,
    ...(e.n === 1 ? { minima_pct: Math.min(99, Math.max(1, Math.round(linea * 100 / e.valor))) } : {}),
    ...(ritmo_pct !== undefined ? { ritmo_pct } : {}),
    lograda: ventas >= e.valor,
  }));
}

export async function avanceTienda(env: Env, tienda: string, lunes: string, dia: number, bono?: Awaited<ReturnType<typeof configBono>>) {
  bono ??= await configBono(env);
  const [{ tiendas }] = await semanasBono(env, [lunes], bono, true);
  const plan = tiendas.find((t) => t.tienda === (esTienda(tienda) ? tienda : TIENDA_CENTRAL))!;
  const metas = metasDe(plan.ventas, plan.linea, bono.tope, bono.pb, dia);
  return { nombre: plan.nombre, pct: metas[0]?.pct ?? 0, alcanzada: plan.alcanzada, bolsa: plan.bolsa, metas };
}

/**
 * GET /api/caja/meta: lo que necesita la franja de la caja (#935, #1057) de la tienda de la cuenta que pregunta:
 * metas (base sin bono + metas con bono y su bolsa acumulada objetivo), bolsa acumulada actual, día de la semana (1 = lunes)
 * y si va por delante del ritmo. Sin ventas ni línea base en pesos. Sin tienda o sin línea: `metas` vacío.
 */
export async function metaCaja(env: Env, tienda: string, ahora = Date.now()): Promise<Response> {
  const hoy = hoyTienda(ahora);
  const dia = diaSemana(hoy);
  if (!esTienda(tienda)) return json({ tienda: '', metas: [], bolsa: 0, dia, por_delante: false });
  const { nombre, metas, bolsa } = await avanceTienda(env, tienda, lunesDe(hoy), dia);
  return json({ tienda: nombre, metas, bolsa, dia, por_delante: porDelante(metas, dia) });
}

/**
 * Lo que gerencia YA asento de la semana cerrada anterior a esta, de ESTA empleada (id sacado del correo del servidor): su movimiento de nomina
 * de tipo bono y su lote de Dolarones, con los ids fijos de `registrarBonoSemana`. Nunca un recalculo: sin asentar, `registrado` es false y no hay importes.
 */
async function bonoPasado(env: Env, empleado: string | undefined, lunes: string) {
  const semana = sumarDias(lunes, -7);
  const [pago, lote] = empleado ? await Promise.all([
    env.DB.prepare(`select importe from nomina_movimientos where id = ? and empleado_id = ? and tipo = 'bono' and nota = ?`)
      .bind(`bono-tienda:${semana}:${empleado}`, empleado, notaBono(semana)).first<{ importe: number }>(),
    env.DB.prepare('select importe from dolarones_lotes where id = ?').bind(loteBono(semana, empleado)).first<{ importe: number }>(),
  ]) : [null, null];
  if (!pago && !lote) return { semana, registrado: false, importe: null, d: null };
  return { semana, registrado: true, importe: pago?.importe ?? 0, d: (lote?.importe ?? 0) / 100 };
}

/**
 * GET /api/retos/mios: SOLO lo de quien pregunta (correo del servidor, nunca de la peticion): su semana contra su promedio
 * de las 4 semanas cerradas anteriores, sus logros y el saldo de su cuenta. Dinero en centavos; `d` en Dolarones enteros.
 */
export async function misRetos(env: Env, correo: string, ahora = Date.now()): Promise<Response> {
  const hoy = hoyTienda(ahora);
  const lunes = lunesDe(hoy);
  const iso = new Date(ahora).toISOString();
  const [semana, previas, cfg, logros, porTipo, mes, emp, bono, cuentaApp] = await Promise.all([
    numerosDe(env, correo, lunes, sumarDias(lunes, 7)),
    numerosDe(env, correo, sumarDias(lunes, -28), lunes),
    configRetos(env),
    env.DB.prepare('select id, creado_en, logro, d from retos_logros where correo = ? order by creado_en desc, id limit 50')
      .bind(correo).all<{ id: string; creado_en: string; logro: string; d: number }>(),
    env.DB.prepare('select logro, count(*) as n from retos_logros where correo = ? group by logro').bind(correo).all<{ logro: string; n: number }>(),
    env.DB.prepare(`select coalesce(sum(d), 0) as d from retos_logros where correo = ? and logro <> 'bultos' and substr(datetime(creado_en, '-6 hours'), 1, 7) = ?`)
      .bind(correo, hoy.slice(0, 7)).first<{ d: number }>(),
    env.DB.prepare('select id, nombre, cliente_id from empleados where correo = ? and activo = 1').bind(correo).first<{ id: string; nombre: string; cliente_id: string }>(),
    configBono(env),
    env.DB.prepare('select tienda from usuarios where correo = ?').bind(correo).first<{ tienda: string }>(),
  ]);
  // La tienda de quien pregunta (la de su cuenta; '' = la central): mismo total y linea que el bono; salen porcentajes y bolsa de bono (nunca ventas ni linea base).
  const dia = diaSemana(hoy);
  const avance = await avanceTienda(env, cuentaApp?.tienda || TIENDA_CENTRAL, lunes, dia, bono);
  const promedio = Object.fromEntries(Object.entries(previas).map(([k, v]) => [k, Math.round(v * 10 / 4) / 10]));
  const cuenta = emp?.cliente_id ? await saldo(env, emp.cliente_id, iso) : null;
  const liberan = emp?.cliente_id
    ? await env.DB.prepare('select min(disponible_desde) as d from dolarones_lotes where cliente_id = ?1 and vence_en > ?2 and disponible_desde > ?2 and restante > 0')
      .bind(emp.cliente_id, iso).first<{ d: string | null }>()
    : null;

  // Racha en curso: dias trabajados seguidos con venta. Un dia de hoy aun sin venta no la corta ni la cuenta (todavia puede vender).
  let racha = null;
  if (emp && cfg.reto_racha_dias > 0 && cfg.reto_d_racha > 0) {
    let dias = await diasConVenta(env, { id: emp.id, correo, cliente_id: emp.cliente_id }, hoy, cfg.reto_racha_dias * 40);
    const trabajoHoy = dias[0]?.fecha === hoy;
    const estado = !trabajoHoy ? 'sin_registro' : dias[0].vendio ? 'vendio' : 'pendiente';
    if (estado === 'pendiente') dias = dias.slice(1);
    let largo = 0;
    while (largo < dias.length && dias[largo].vendio) largo++;
    // Cajas llenas del bloque actual: el premio cae en cada multiplo, asi que 5 muestra 5 de 5 y 6 muestra 1 de 5.
    racha = { largo, cajas: largo ? (largo - 1) % cfg.reto_racha_dias + 1 : 0, meta: cfg.reto_racha_dias, d: cfg.reto_d_racha, hoy: estado };
  }
  // Reto de bultos (#1059): solo la persona configurada ve la regla y el avance; para las demas la llave no existe.
  const bultos = emp && emp.id === await empleadoDelReto(env, cfg)
    ? { ...await bultosDelReto(env, cfg), piezas: cfg.reto_bultos_piezas, d: cfg.reto_d_bultos,
      desde: diaDe(cfg.reto_bultos_desde), hasta: diaDe(cfg.reto_bultos_hasta), tandas: (await env.DB.prepare(`select count(*) as n from retos_logros where correo = ? and logro = 'bultos' and ref like ?`)
        .bind(correo, `${cfg.reto_bultos_desde}:%`).first<{ n: number }>())?.n ?? 0 }   // solo las del periodo en curso
    : null;
  return json({
    nombre: emp?.nombre ?? '', semana: { desde: lunes, hoy, dia, ...semana }, promedio_4_semanas: promedio,
    // Avance de SU tienda: porcentajes y bolsa de bono acumulada/objetivo (#760, #1057). Ni las ventas ni la meta base ni el tope salen del servidor.
    tienda: avance.nombre, tienda_pct: avance.pct, tienda_alcanzada: avance.alcanzada, tienda_bolsa: avance.bolsa, bono_pct: bono.pb / 100, metas: avance.metas,
    bono_pasado: await bonoPasado(env, emp?.id, lunes),
    racha, liberan_el: liberan?.d ?? null,
    logros: logros.results.map((l) => ({ id: l.id, fecha: l.creado_en, logro: l.logro, etiqueta: ETIQUETAS[l.logro] ?? l.logro, d: l.d })),
    logros_por_tipo: Object.fromEntries(porTipo.results.map((t) => [t.logro, t.n])),
    mes: { ganado: mes?.d ?? 0, tope: cfg.reto_d_tope_mes },   // sin el reto de bultos: ni se recorta con el tope ni lo consume
    ...(bultos ? { bultos } : {}),
    saldo: cuenta?.disponible ?? 0, por_liberar: cuenta?.por_liberar ?? 0,
    reglas: [
      { logro: 'antiguedad', texto: `Vende una pieza con ${cfg.reto_dias_viejo} días o más en inventario`, d: cfg.reto_d_viejo },
      { logro: 'desatorar', texto: `Vende una pieza de un producto con ${cfg.reto_stock_alto} o más en existencia`, d: cfg.reto_d_stock },
      { logro: 'racha', texto: `${cfg.reto_racha_dias} días trabajados seguidos, cada uno con al menos una venta`, d: cfg.reto_d_racha },
      { logro: 'socio', texto: 'Registra un socio que compra ese mismo día', d: cfg.reto_d_socio },
      { logro: 'apartado', texto: 'Cierra un apartado tuyo', d: cfg.reto_d_apartado },
    ].map((r) => ({ ...r, etiqueta: ETIQUETAS[r.logro] })),
  });
}
