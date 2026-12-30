/**
 * Recolección del efectivo de los cortes por tienda (Issue #909, fase 1 de #908). Solo gerencia (cuentas.ts).
 *
 * Un corte fija cuánto se entrega (`entregado`). Gerencia recoge, cuenta y escribe el total; quien entrega firma con su PIN.
 * Cada corte entra a una sola recolección: `recolecciones_cortes.corte_id` es llave primaria (migración 089) y las marcas y la
 * recolección se escriben en un mismo batch. Lo esperado sale de lo que de verdad quedó marcado, no de lo que mandó la pantalla:
 * si otro dispositivo se adelantó con un corte, la recolección lo deja fuera y la respuesta lo dice.
 *
 * Fase 2 (Issue #910, migración 090): saldo esperado del efectivo de gerencia desde el último arqueo, movimientos manuales y arqueos.
 * Leer /api/dinero y /dinero: gerencia y `finanzas`; escribir: solo gerencia (cuentas.ts).
 *
 * Fase 3 (#908): tarjeta y transferencias contra la terminal y el banco, en dinero-banco.ts (/api/dinero/banco).
 *
 * #1256: un retiro de caja (y el cambio que regresa) se recoge igual que un corte, en las mismas tablas:
 * `recolecciones_cortes.corte_id` es el id del corte o el del retiro (ver ENTREGAS).
 */
import { TIENDAS, CAJAS, tiendaDeCaja, apruebaDinero, leerRoles, leerUsuario, esTienda, type Rol } from './cuentas.ts';
import { atiende, verificarPinAprobacion } from './cajeros.ts';
import { hoyTienda, delDia } from './reportes.ts';
import { fechaValida } from './gastos.ts';
import { rutaBanco } from './dinero-banco.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});
const texto = (valor: unknown, max: number) => String(valor ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const CLAVE_DESDE = 'recolecciones_desde';
const MAX_CORTES = 200;
const HISTORIAL = 30;

/** Quien puede entregar el efectivo de una tienda: su personal con PIN (cajero, capturista, supervisor) o gerencia. */
const puedeEntregar = (roles: Rol[]) => atiende(roles) || apruebaDinero(roles);

interface Pendiente { id: string; caja: string; cajero: string; cajero_nombre: string | null; hasta: string; entregado: number; diferencia: number; tipo: string; motivo: string }

/** Todo lo que sale de una caja y gerencia recoge: la entrega de cada corte y cada retiro o cambio que regresa. */
const ENTREGAS = `(select id, caja, cajero, hasta, entregado, diferencia, 'corte' as tipo, '' as motivo from cortes
  union all select id, caja, cajero, creado_en, importe, 0, tipo, motivo from retiros where tipo in ('retiro', 'cambio_sale'))`;
// Pendiente desde «Contar desde»; los retiros, además, solo desde la migración 140 (sin ella no hay fecha y ninguno cuenta).
const porRecoger = (desde: string) => `c.entregado > 0 and c.hasta >= ${desde}
  and (c.tipo = 'corte' or c.hasta >= (select valor from config where clave = 'retiros_custodia_desde'))
  and not exists (select 1 from recolecciones_cortes x where x.corte_id = c.id)`;

const desdeConfig = async (env: Env) =>
  (await env.DB.prepare('select valor from config where clave = ?').bind(CLAVE_DESDE).first<{ valor: string }>())?.valor ?? null;
const SIN_MIGRAR = () => json({ error: 'Falta actualizar el sistema (migración 089): avisa a gerencia.' }, 503);

const CON_NOMBRES = `select r.*, (select nombre from usuarios where correo = r.recibio) as recibio_nombre,
            (select nombre from usuarios where correo = r.entrego) as entrego_nombre from recolecciones r`;
const CORTES_DE = `select x.recoleccion_id, c.id, c.caja, c.hasta, c.entregado, c.tipo from recolecciones_cortes x join ${ENTREGAS} c on c.id = x.corte_id`;
const conTienda = <T extends { tienda: string }>(fila: T, cortes: unknown[]) =>
  ({ ...fila, tienda_nombre: esTienda(fila.tienda) ? TIENDAS[fila.tienda].nombre : fila.tienda, cortes });

const leerRecoleccion = async (env: Env, id: string) => {
  const fila = await env.DB.prepare(`${CON_NOMBRES} where r.id = ?`).bind(id).first<Record<string, unknown> & { tienda: string }>();
  if (!fila) return null;
  const { results: cortes } = await env.DB.prepare(`select c.id, c.caja, c.hasta, c.entregado, c.tipo from recolecciones_cortes x join ${ENTREGAS} c on c.id = x.corte_id
     where x.recoleccion_id = ? order by c.hasta`).bind(id).all();
  return conTienda(fila, cortes);
};

/**
 * DAT-04 (#1161): cajas con dinero que ningún corte contó. Un corte barre lo de su caja con `corte_id is null` (corte.ts); si una caja deja de
 * cortar (se dejó de usar, una venta sin red llegó después del último corte de la noche), esas ventas y retiros quedan fuera de toda
 * recolección sin que nadie se entere. Aquí solo se avisa: no corta nada ni manda mensajes. Una caja sale si lo más viejo sin cortar
 * tiene más de `HORAS_SIN_CORTE`. Se consulta por las cajas conocidas (CAJAS) para usar los índices (caja, corte_id).
 */
export const HORAS_SIN_CORTE = 24;
export async function cajasSinCorte(env: Env, ahora = Date.now()) {
  const cajas = JSON.stringify(CAJAS);
  const de = (tabla: string, extra = '') => `select '${tabla}' as tabla, caja, count(*) as n, min(creado_en) as desde from ${tabla}
    where caja in (select value from json_each(?1)) and corte_id is null${extra} group by caja`;
  const { results } = await env.DB.prepare([
    de('ventas', ' and cancelada = 0'), de('retiros'), de('devoluciones'), de('pedidos'), de('pedido_movimientos', " and tipo = 'abono'"),
  ].join(' union all ')).bind(cajas).all<{ tabla: string; caja: string; n: number; desde: string }>();
  const limite = new Date(ahora - HORAS_SIN_CORTE * 3_600_000).toISOString();
  const { results: ultimos } = await env.DB.prepare('select caja, max(hasta) as hasta from cortes where caja in (select value from json_each(?1)) group by caja')
    .bind(cajas).all<{ caja: string; hasta: string }>();
  const porCaja = new Map<string, { caja: string; tienda: string; tienda_nombre: string; desde: string; ultimo_corte: string | null;
    ventas: number; retiros: number; devoluciones: number; apartados: number }>();
  for (const f of results) {
    const t = tiendaDeCaja(f.caja);
    const c = porCaja.get(f.caja) ?? { caja: f.caja, tienda: t, tienda_nombre: TIENDAS[t].nombre, desde: f.desde,
      ultimo_corte: ultimos.find((u) => u.caja === f.caja)?.hasta ?? null, ventas: 0, retiros: 0, devoluciones: 0, apartados: 0 };
    if (f.desde < c.desde) c.desde = f.desde;
    if (f.tabla === 'ventas') c.ventas += f.n;
    else if (f.tabla === 'retiros') c.retiros += f.n;
    else if (f.tabla === 'devoluciones') c.devoluciones += f.n;
    else c.apartados += f.n;   // anticipos de pedidos y abonos de apartados
    porCaja.set(f.caja, c);
  }
  return [...porCaja.values()].filter((c) => c.desde < limite).sort((a, b) => CAJAS.indexOf(a.caja) - CAJAS.indexOf(b.caja));
}

async function listar(env: Env, correo: string): Promise<Response> {
  const desde = await desdeConfig(env);
  if (desde === null) return SIN_MIGRAR();
  const { results: pendientes } = await env.DB.prepare(
    `select c.id, c.caja, c.cajero, u.nombre as cajero_nombre, c.hasta, c.entregado, c.diferencia, c.tipo, c.motivo from ${ENTREGAS} c
       left join usuarios u on u.correo = c.cajero
      where ${porRecoger('?')}
      order by c.hasta`,
  ).bind(desde).all<Pendiente>();
  const { results: usuarios } = await env.DB.prepare(
    `select correo, nombre, roles, tienda from usuarios where activo = 1 and pin_hash != '' order by nombre`,
  ).all<{ correo: string; nombre: string; roles: string; tienda: string }>();
  const tiendas = (Object.keys(TIENDAS) as (keyof typeof TIENDAS)[]).map((clave) => {
    const cortes = pendientes.filter((c) => tiendaDeCaja(c.caja) === clave);
    return {
      clave, nombre: TIENDAS[clave].nombre, cortes, total: cortes.reduce((suma, c) => suma + c.entregado, 0),
      // Quienes pueden firmar la entrega: personal de esa tienda (sin tienda cuenta como Soledad, igual que en la caja) y gerencia.
      personal: usuarios.filter((u) => {
        const roles = leerRoles(u.roles);
        return u.correo.toLowerCase() !== correo.toLowerCase() && puedeEntregar(roles) && (roles.includes('dueno') || (esTienda(u.tienda) ? u.tienda : 'soledad') === clave);
      }).map(({ correo, nombre }) => ({ correo, nombre })),
    };
  });
  // Historial en dos consultas (las últimas recolecciones y todos sus cortes), agrupado aquí.
  const { results: ultimas } = await env.DB.prepare(`${CON_NOMBRES} order by r.creado_en desc, r.id limit ?`)
    .bind(HISTORIAL).all<Record<string, unknown> & { id: string; tienda: string }>();
  const { results: deEllas } = await env.DB.prepare(`${CORTES_DE} where x.recoleccion_id in (select value from json_each(?)) order by c.hasta`)
    .bind(JSON.stringify(ultimas.map((r) => r.id))).all<{ recoleccion_id: string; id: string; caja: string; hasta: string; entregado: number; tipo: string }>();
  const recolecciones = ultimas.map((r) =>
    conTienda(r, deEllas.filter((c) => c.recoleccion_id === r.id).map(({ id, caja, hasta, entregado, tipo }) => ({ id, caja, hasta, entregado, tipo }))));
  const extra = await caja(env, correo);
  // Quien solo lee (`finanzas`) no firma entregas: no recibe la lista de personal con PIN.
  return json({ desde, tiendas: extra.puede_escribir ? tiendas : tiendas.map((t) => ({ ...t, personal: [] })), recolecciones, ...extra,
    sin_corte: await cajasSinCorte(env) });   // DAT-04 (#1161)
}

// --- Caja de gerencia (#910) ---

/**
 * Una fila cuenta si es posterior al arqueo `a`: fecha mayor, o la misma fecha y registrada después. «Después» no lo dice solo la hora: `creado_en` se
 * toma al empezar la petición, y lo que cae en el mismo milisegundo, o venía en camino mientras se guardaba el arqueo, no contaba ni antes ni después
 * (nota de CI en #908). `leido` (migración 151) guarda hasta qué fila de cada tabla vio el arqueo: lo que llegó después cuenta aunque su hora no sea mayor.
 * La hora se queda como segunda señal: un gasto borrado libera su lugar en la tabla y el siguiente lo ocupa. Un arqueo sin `leido` se compara solo por hora.
 */
const FUENTES = ['recolecciones', 'retiros', 'dinero_movimientos', 'gastos', 'nomina_movimientos'] as const;
type Fuente = typeof FUENTES[number];
const LEIDO = `json_object(${FUENTES.map((t) => `'${t}', (select coalesce(max(rowid), 0) from ${t})`).join(', ')})`;
const despues = (t: Fuente, conLeido: boolean) =>
  conLeido ? `(${t}.creado_en > a.creado_en or ${t}.rowid > json_extract(nullif(a.leido, ''), '$.${t}'))` : `${t}.creado_en > a.creado_en`;
const posterior = (t: Fuente, conLeido: boolean) => `(${t}.fecha > a.fecha or (${t}.fecha = a.fecha and ${despues(t, conLeido)}))`;
/** ¿Ya existe `arqueos.leido`? Sin la migración 151 todo sigue como antes. */
const tieneLeido = (env: Env) => env.DB.prepare('select leido from arqueos limit 0').first().then(() => true, () => false);

/** Cada renglón del saldo, como subconsulta sobre `arqueos a`. */
function renglones(conLeido: boolean) {
  const suma = (columna: string, t: Fuente, donde: string) => `(select coalesce(sum(${columna}), 0) from ${t} where ${donde})`;
  const movidos = (tipo: string) => suma('importe', 'dinero_movimientos', `tipo = '${tipo}' and ${posterior('dinero_movimientos', conLeido)}`);
  return {
    recolecciones: suma('contado', 'recolecciones', despues('recolecciones', conLeido)),
    terminal: suma('importe', 'retiros', `tipo = 'terminal' and caja = '' and ${despues('retiros', conLeido)}`),
    entradas: movidos('entrada'),
    gastos: suma('importe', 'gastos', `origen = 'fuera' and pagado_con = 'efectivo' and ${posterior('gastos', conLeido)}`),
    nomina: suma("case tipo when 'adelanto' then importe else -importe end", 'nomina_movimientos',
      `origen = 'fuera' and pagado_con = 'efectivo' and tipo in ('pago', 'adelanto') and ${posterior('nomina_movimientos', conLeido)}`),
    depositos: movidos('deposito'), a_tienda: movidos('a_tienda'), salidas: movidos('salida'),
  };
}
type Desglose = Record<keyof ReturnType<typeof renglones>, number>;
const ENTRA = ['recolecciones', 'terminal', 'entradas'];
/** Lo contado en el arqueo `a` más lo que entró y menos lo que salió después. */
const esperadoSql = (conLeido: boolean) =>
  `a.contado${Object.entries(renglones(conLeido)).map(([clave, sql]) => ` ${ENTRA.includes(clave) ? '+' : '-'} ${sql}`).join('')}`;

const COLUMNAS_ARQUEO = ['id', 'fecha', 'esperado', 'contado', 'diferencia', 'nota', 'creado_por', 'creado_en'].map((c) => `a.${c}`).join(', ');
interface Arqueo { id: string; fecha: string; esperado: number; contado: number; diferencia: number; nota: string; creado_por: string; creado_en: string }

/** Saldo esperado desde `arqueo`: lo contado entonces más lo que entró y menos lo que salió después. */
async function saldoDesde(env: Env, arqueo: Arqueo) {
  const conLeido = await tieneLeido(env);
  const { esperado, ...d } = (await env.DB.prepare(
    `select ${Object.entries(renglones(conLeido)).map(([clave, sql]) => `${sql} as ${clave}`).join(', ')}, ${esperadoSql(conLeido)} as esperado from arqueos a where a.id = ?`,
  ).bind(arqueo.id).first<Desglose & { esperado: number }>())!;
  return { arqueo: arqueo.id, desde: arqueo.creado_en, base: arqueo.contado, ...d, esperado };
}

const ULTIMO_PRIMERO = 'a.creado_en desc, a.rowid desc';   // dos arqueos en el mismo instante: el último es el que entró después
const ultimoArqueo = (env: Env) =>
  env.DB.prepare(`select ${COLUMNAS_ARQUEO} from arqueos a order by ${ULTIMO_PRIMERO} limit 1`).first<Arqueo>();
const NOMBRE = (columna: string) => `(select nombre from usuarios where correo = ${columna})`;
const SIN_MIGRAR_090 = () => json({ error: 'Falta actualizar el sistema (migración 090): avisa a gerencia.' }, 503);
const migrada = (env: Env) => env.DB.prepare('select 1 from arqueos limit 0').first().then(() => true, () => false);

/** ¿Ya existe la columna `pagado_con`? Gastos y nómina siguen guardando si el código llega antes que la migración 090. */
export const tienePagadoCon = (env: Env, tabla: 'gastos' | 'nomina_movimientos') =>
  env.DB.prepare(`select pagado_con from ${tabla} limit 0`).first().then(() => true, () => false);

/** «¿Con qué se pagó?» de un gasto o pago de nómina: solo importa con origen 'fuera' (Efectivo por omisión, también para un cliente viejo); null = inválido. */
export const pagadoCon = (origen: unknown, valor: unknown): 'efectivo' | 'banco' | '' | null =>
  origen !== 'fuera' ? '' : valor === undefined || valor === null || valor === '' ? 'efectivo' : valor === 'efectivo' || valor === 'banco' ? valor : null;

/** Lo que /api/dinero suma a la fase 1: saldo, últimos arqueos y movimientos, y si quien mira puede escribir. Siempre las mismas consultas. */
async function caja(env: Env, correo: string) {
  const puede_escribir = (await leerUsuario(env, correo))?.roles.includes('dueno') ?? false;
  if (!(await migrada(env))) return { caja_lista: false, puede_escribir, saldo: null, arqueos: [], movimientos: [] };
  const { results: arqueos } = await env.DB.prepare(
    `select ${COLUMNAS_ARQUEO}, ${NOMBRE('a.creado_por')} as creado_por_nombre from arqueos a order by ${ULTIMO_PRIMERO} limit ?`).bind(HISTORIAL).all<Arqueo>();
  const { results: movimientos } = await env.DB.prepare(
    `select m.*, ${NOMBRE('m.creado_por')} as creado_por_nombre from dinero_movimientos m order by m.creado_en desc, m.id limit ?`).bind(HISTORIAL).all();
  // Sin arqueo todavía no hay saldo: la pantalla pide el primero.
  return { caja_lista: true, puede_escribir, saldo: arqueos[0] ? await saldoDesde(env, arqueos[0]) : null, arqueos, movimientos };
}

async function movimiento(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  const tipo = String(cuerpo.tipo ?? '');
  const importe = Number(cuerpo.importe);
  const nota = texto(cuerpo.nota, 300);
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (!['deposito', 'a_tienda', 'entrada', 'salida'].includes(tipo)) return json({ error: 'Tipo de movimiento invalido.' }, 400);
  if (!Number.isInteger(importe) || importe <= 0 || importe > 100_000_000) return json({ error: 'Importe invalido.' }, 400);
  if ((tipo === 'entrada' || tipo === 'salida') && !nota) return json({ error: 'Escribe una nota que explique el movimiento.' }, 400);
  const ahora = new Date().toISOString();
  const hoy = hoyTienda(Date.parse(ahora));
  // Misma validación de fecha que los gastos; sin fecha es hoy, y una fecha futura no se acepta.
  const fecha = cuerpo.fecha === undefined || cuerpo.fecha === null || cuerpo.fecha === '' ? hoy : cuerpo.fecha;
  if (!fechaValida(fecha) || fecha > hoy) return json({ error: 'Fecha invalida.' }, 400);
  if (!(await migrada(env))) return SIN_MIGRAR_090();
  // Sin arqueo no hay saldo que mover: el movimiento se perdería en silencio al hacer el primero.
  if (!await ultimoArqueo(env)) return json({ error: 'Haz primero el arqueo inicial.' }, 409);
  // Siempre se guarda; `cuenta` dice si mueve el saldo, con la misma regla que lo calcula: posterior al último arqueo.
  const conLeido = await tieneLeido(env);
  const leer = () => env.DB.prepare(`select dinero_movimientos.*, (select ${posterior('dinero_movimientos', conLeido)} from arqueos a order by ${ULTIMO_PRIMERO} limit 1) as cuenta
     from dinero_movimientos where id = ?`).bind(id).first<{ cuenta: number }>();
  const con = (fila: { cuenta: number }, extra: Record<string, unknown> = {}) => json({ ...fila, ...extra, cuenta: fila.cuenta === 1 }, extra.repetida ? 200 : 201);
  const previo = await leer();
  if (previo) return con(previo, { repetida: true });
  await env.DB.prepare(
    `insert into dinero_movimientos (id, fecha, tipo, importe, nota, creado_por, creado_en) values (?, ?, ?, ?, ?, ?, ?) on conflict (id) do nothing`,
  ).bind(id, fecha, tipo, importe, nota, correo, ahora).run();
  return con((await leer())!);
}

async function arqueo(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  const contado = Number(cuerpo.contado);
  const nota = texto(cuerpo.nota, 300);
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (!Number.isInteger(contado) || contado < 0 || contado > 100_000_000) return json({ error: 'Total contado invalido.' }, 400);
  if (!(await migrada(env))) return SIN_MIGRAR_090();
  const leer = () => env.DB.prepare(`select ${COLUMNAS_ARQUEO} from arqueos a where a.id = ?`).bind(id).first<Arqueo>();
  const previo = await leer();
  if (previo) return json({ ...previo, repetida: true });

  const ultimo = await ultimoArqueo(env);
  // El primer arqueo es el saldo inicial: lo contado es lo esperado, sin diferencia.
  const esperado = ultimo ? (await saldoDesde(env, ultimo)).esperado : contado;
  const diferencia = contado - esperado;
  if (diferencia !== 0 && !nota) return json({ error: 'Hay diferencia entre lo esperado y lo contado: escribe una nota que la explique.' }, 400);
  // `ahora` después de leer el saldo: nada de lo que ya se contó trae una hora mayor. Y solo se inserta si el último arqueo sigue siendo el que se leyó
  // y lo esperado sigue siendo lo mismo: ni dos arqueos sobre el mismo anterior, ni un movimiento que entró a medio cálculo y no se vería en ninguno.
  const conLeido = await tieneLeido(env);
  const ahora = new Date().toISOString();
  const resultado = await env.DB.prepare(
    `insert into arqueos (id, fecha, esperado, contado, diferencia, nota, creado_por, creado_en${conLeido ? ', leido' : ''})
     select ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8${conLeido ? `, ${LEIDO}` : ''}
      where coalesce((select a.id from arqueos a order by ${ULTIMO_PRIMERO} limit 1), '') = ?9
        and coalesce((select ${esperadoSql(conLeido)} from arqueos a where a.id = ?9), ?3) = ?3
     on conflict (id) do nothing`,
  ).bind(id, hoyTienda(Date.parse(ahora)), esperado, contado, diferencia, nota, correo, ahora, ultimo?.id ?? '').run();
  if (!resultado.meta.changes) {
    const ya = await leer();
    return ya ? json({ ...ya, repetida: true }) : json({ error: 'Se registró otro arqueo o un movimiento mientras contabas: abre /dinero otra vez.' }, 409);
  }
  return json(await leer(), 201);
}

async function recoger(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  const tienda = String(cuerpo.tienda ?? '');
  const contado = Number(cuerpo.contado);
  const nota = texto(cuerpo.nota, 300);
  const pedidos = Array.isArray(cuerpo.cortes) ? [...new Set(cuerpo.cortes.map(String))] : [];
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (!esTienda(tienda)) return json({ error: 'Tienda invalida.' }, 400);
  if (pedidos.length === 0 || pedidos.length > MAX_CORTES || !pedidos.every((c) => UUID.test(c))) return json({ error: 'Elige los cortes que recoges.' }, 400);
  if (!Number.isInteger(contado) || contado < 0 || contado > 100_000_000) return json({ error: 'Total contado invalido.' }, 400);

  const desde = await desdeConfig(env);
  if (desde === null) return SIN_MIGRAR();

  // Reenvío tras red caída: la misma recolección, sin volver a pedir el PIN ni a marcar nada.
  const previo = await leerRecoleccion(env, id);
  if (previo) return previo.tienda === tienda ? json({ ...previo, repetida: true }) : json({ error: 'Ese identificador ya se usó en otra tienda.' }, 409);

  // Firma de quien entrega: su PIN, con los 5 intentos y 15 minutos de la aprobación (cajeros.ts), contados aparte de su acceso a la caja.
  // Sin `entrego` se guarda sin firma. No se firma a uno mismo. Un PIN malo no registra nada: se verifica antes de tocar los cortes.
  let entrego = '';
  if (cuerpo.entrego) {
    entrego = String(cuerpo.entrego).trim().toLowerCase();
    if (entrego === correo) return json({ error: 'Quien recibe no puede firmar la entrega: elige a quien entrega.' }, 400);
    const firma = await verificarPinAprobacion(env, entrego, String(cuerpo.pin ?? ''), `recoleccion:${tienda}`, puedeEntregar, tienda);
    if ('error' in firma) return json({ error: firma.error }, firma.status);
    entrego = firma.fila.correo;
  }

  // Candidatos: de lo pedido, de esta tienda, aún sin recolección y desde la fecha de arranque.
  const { results: candidatos } = await env.DB.prepare(
    `select c.id, c.caja, c.entregado from ${ENTREGAS} c
      where c.id in (select value from json_each(?)) and ${porRecoger('?')}`,
  ).bind(JSON.stringify(pedidos), desde).all<{ id: string; caja: string; entregado: number }>();
  const propios = candidatos.filter((c) => tiendaDeCaja(c.caja) === tienda);
  if (propios.length === 0) return json({ error: 'Esos cortes ya no están pendientes en esta tienda: abre /dinero otra vez.' }, 409);
  const previsto = propios.reduce((suma, c) => suma + c.entregado, 0);
  if (contado !== previsto && !nota) return json({ error: 'Hay diferencia entre lo esperado y lo contado: escribe una nota que la explique.' }, 400);

  // Marcar y registrar en un mismo batch. Lo esperado se calcula de lo que de verdad quedó marcado (otro dispositivo pudo adelantarse entre
  // la lectura y aquí); si no quedó marcado ninguno, no se inserta nada. Los candidatos se vuelven a filtrar en SQL.
  const ahora = new Date().toISOString();
  try {
    await env.DB.batch([
      env.DB.prepare(
        `insert into recolecciones_cortes (corte_id, recoleccion_id)
         select c.id, ?1 from ${ENTREGAS} c
          where c.id in (select value from json_each(?2)) and ${porRecoger('?3')}`,
      ).bind(id, JSON.stringify(propios.map((c) => c.id)), desde),
      env.DB.prepare(
        `insert into recolecciones (id, tienda, recibio, entrego, esperado, contado, diferencia, nota, creado_en)
         select ?1, ?2, ?3, ?4, suma, ?5, ?5 - suma, ?6, ?7
           from (select coalesce(sum(c.entregado), 0) as suma, count(*) as n
                   from recolecciones_cortes x join ${ENTREGAS} c on c.id = x.corte_id where x.recoleccion_id = ?1)
          where n > 0`,
      ).bind(id, tienda, correo, entrego, contado, nota, ahora),
    ]);
  } catch (error) {
    // Dos envíos del mismo id a la vez: el segundo choca con la llave y el primero ya quedó.
    const ya = await leerRecoleccion(env, id);
    if (ya) return json({ ...ya, repetida: true });
    // La diferencia pedía nota y lo pendiente cambió entre la lectura y el batch: el batch se deshizo entero.
    if (String(error).includes('CHECK constraint')) return json({ error: 'Lo pendiente cambió mientras contabas: abre /dinero otra vez.' }, 409);
    throw error;
  }
  const recoleccion = await leerRecoleccion(env, id);
  // Ningún corte quedó marcado (otro dispositivo se adelantó con todos): no se creó nada.
  if (!recoleccion) return json({ error: 'Esos cortes ya los recogió otro dispositivo: abre /dinero otra vez.' }, 409);
  const tomados = recoleccion.cortes.length;
  return json({ ...recoleccion, pedidos: pedidos.length, tomados, parcial: tomados < pedidos.length }, 201);
}

/**
 * Las recolecciones de hoy que esperan la firma de la caja (#1018): sin firma (`entrego = ''`), de las tiendas dadas y que `quien` no recibió.
 * Va en /api/avisos: sin las tablas de la migración 089 (base vieja) responde [] y los demás avisos siguen.
 */
export async function recoleccionesSinFirma(env: Env, tiendas: readonly string[], quien: string) {
  const [desde, hasta] = delDia(hoyTienda());
  try {
    const { results } = await env.DB.prepare(
      `select r.id, r.tienda, r.creado_en, r.esperado, r.contado, r.diferencia, r.nota,
              (select count(*) from recolecciones_cortes x join cortes c on c.id = x.corte_id where x.recoleccion_id = r.id) as cortes,
              (select count(*) from recolecciones_cortes x join retiros t on t.id = x.corte_id where x.recoleccion_id = r.id and t.tipo = 'retiro') as retiros,
              (select count(*) from recolecciones_cortes x join retiros t on t.id = x.corte_id where x.recoleccion_id = r.id and t.tipo = 'cambio_sale') as cambios
         from recolecciones r
        where r.entrego = '' and r.creado_en >= ? and r.creado_en < ? and r.recibio != ? and r.tienda in (select value from json_each(?))
        order by r.creado_en, r.id`,
    ).bind(desde, hasta, quien, JSON.stringify(tiendas)).all<{ tienda: string }>();
    return results.map((r) => ({ ...r, tienda_nombre: esTienda(r.tienda) ? TIENDAS[r.tienda].nombre : r.tienda }));
  } catch (error) {
    if (String(error).includes('no such table')) return [];
    throw error;
  }
}

/**
 * La caja firma la entrega de una recolección (#1018). `firmante` = el correo de quien está en turno (su PIN) o de gerencia; la cuenta
 * compartida de la computadora nunca llega aquí (worker.ts la sustituye por el cajero del PIN). `tienda` = la de la terminal; '' = gerencia, de cualquiera.
 * Un solo update con todas las precondiciones: sin firma, de la tienda, de hoy y que no la recibió quien firma. Cero filas: se lee por qué.
 */
export async function firmarRecoleccion(env: Env, id: string, firmante: string, tienda: string): Promise<Response> {
  const [desde, hasta] = delDia(hoyTienda());
  const resultado = await env.DB.prepare(
    `update recolecciones set entrego = ?1
      where id = ?2 and entrego = '' and (?3 = '' or tienda = ?3) and creado_en >= ?4 and creado_en < ?5 and recibio != ?1`,
  ).bind(firmante, id, tienda, desde, hasta).run();
  if (resultado.meta.changes) return json({ ok: true, id });
  const fila = await env.DB.prepare('select tienda, recibio, entrego, creado_en from recolecciones where id = ?')
    .bind(id).first<{ tienda: string; recibio: string; entrego: string; creado_en: string }>();
  // Repetir el toque (red lenta, dos toques) no es un error si ya la firmó esta misma persona.
  if (fila?.entrego === firmante) return json({ ok: true, id, ya: true });
  const aqui = !!fila && (tienda === '' || fila.tienda === tienda);
  const motivo = !aqui ? 'Esa entrega no está pendiente en esta caja.'
    : fila.entrego ? 'Ya la firmó otra persona.'
    : fila.recibio === firmante ? 'Quien recibió el dinero no puede firmar la entrega.'
    : 'Solo se firma el mismo día de la recolección; quedó sin firma.';
  return json({ error: motivo }, 409);
}

async function cambiarDesde(request: Request, env: Env): Promise<Response> {
  const { desde } = (await request.json().catch(() => ({}))) as { desde?: unknown };
  // Una fecha (AAAA-MM-DD) es la medianoche de la tienda (UTC-6); también se acepta un ISO completo.
  const crudo = typeof desde === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(desde) ? `${desde}T06:00:00.000Z` : desde;
  const fecha = typeof crudo === 'string' ? new Date(crudo) : null;
  if (!fecha || Number.isNaN(fecha.valueOf())) return json({ error: 'Fecha invalida.' }, 400);
  const resultado = await env.DB.prepare('update config set valor = ? where clave = ?').bind(fecha.toISOString(), CLAVE_DESDE).run();
  if (!resultado.meta.changes) return SIN_MIGRAR();
  return json({ desde: fecha.toISOString() });
}

export async function rutaDinero(request: Request, env: Env, url: URL, correo: string): Promise<Response> {
  if (url.pathname === '/api/dinero' && request.method === 'GET') return listar(env, correo);
  if (url.pathname === '/api/dinero/movimientos' && request.method === 'POST') return movimiento(request, env, correo);
  if (url.pathname === '/api/dinero/arqueos' && request.method === 'POST') return arqueo(request, env, correo);
  if (url.pathname === '/api/dinero/recolecciones' && request.method === 'POST') return recoger(request, env, correo);
  if (url.pathname === '/api/dinero/desde' && request.method === 'PUT') return cambiarDesde(request, env);
  if (url.pathname === '/api/dinero/banco' || url.pathname.startsWith('/api/dinero/banco/')) return rutaBanco(request, env, url, correo);   // #908, fase 3
  return json({ error: 'Metodo no permitido.' }, 405);
}
