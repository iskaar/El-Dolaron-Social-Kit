/** Nómina interna (Issue #326): centavos MXN y un libro de movimientos por empleado.
 * Devengo, adelanto y bono son positivos; pago, abono y ajuste son negativos.
 * Se le debe = devengo + pago + abono + ajuste + bono. Adelantos por descontar = adelanto + abono.
 * Pago y adelanto de caja crean un retiro 'nomina' que el corte resta; fuera no toca el corte.
 */
import { CAJAS, TIENDA_CENTRAL, cajasDe, esTienda } from './cuentas.ts';
import { CLAVE_DIA_TIENDA_DESDE, fechaDeNumero, lunesDe, notaBono, loteBono } from './equipo.ts';
import { cajaDe, nombreCaja } from './corte.ts';
import { pagadoCon, tienePagadoCon } from './dinero.ts';
import { hashPin } from './dolarones.ts';
import { historialConfig } from './cm.ts';
import { vendedoras, esVendedora } from './cajeros.ts';
import { anotarDia, configReloj } from './nomina-reloj.ts';
import { calendarioNomina } from './nomina-calendario.ts';
import { festivoDe, marcaCerrada, MARCAS } from '../public/nomina-reglas.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PIN_INTENTOS = 5;
const IMPORTE_MAXIMO = 10_000_000;
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});
const texto = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const fechaValida = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;
const hoyTienda = (ahora = Date.now()) => new Date(ahora - 6 * 3600_000).toISOString().slice(0, 10);
const DEBE = `coalesce(sum(case tipo when 'devengo' then importe when 'pago' then importe
  when 'abono' then importe when 'ajuste' then importe when 'bono' then importe else 0 end), 0)`;
const ADELANTOS = `coalesce(sum(case tipo when 'adelanto' then importe when 'abono' then importe else 0 end), 0)`;

interface ConfigNomina {
  checador_activo: number;
  bono_centavos: number;
  tolerancia_minutos: number;
  retardos_permitidos: number;
  faltas_permitidas: number;
}

async function configNomina(env: Env): Promise<ConfigNomina> {
  return await env.DB.prepare('select * from nomina_config where id = 1').first<ConfigNomina>() ?? {
    checador_activo: 0, bono_centavos: 0, tolerancia_minutos: 0, retardos_permitidos: 0, faltas_permitidas: 0,
  };
}

/** #1264: lo de una persona dada de baja es solo de gerencia; para las demás cuentas no existe. */
const oculta = async (env: Env, id: string, gerencia: boolean) =>
  !gerencia && !!await env.DB.prepare('select 1 from empleados where id = ? and activo = 0').bind(id).first();
const NO_ESTA = () => json({ error: 'Empleado no encontrado.' }, 404);

export async function rutaNomina(request: Request, env: Env, url: URL, correo: string, tienda: string, gerencia = false, tiendaPropia = ''): Promise<Response> {
  if (request.method === 'GET' && url.pathname === '/api/nomina/checador') {
    if (!(await configNomina(env)).checador_activo) return json({ error: 'Checador apagado.' }, 404);
    const { results } = await env.DB.prepare('select id, nombre from empleados where activo=1 order by nombre').all();
    return json({ empleados: results });
  }
  if (request.method === 'POST' && url.pathname === '/api/nomina/entrada') return marcarEntrada(request, env, tiendaPropia);
  if (request.method === 'GET' && url.pathname === '/api/nomina') {
    const { results } = await env.DB.prepare(
      `select e.id, e.nombre, e.periodo, e.pago_dia, e.dias, e.hora_entrada, e.activo, e.correo, e.cliente_id,
         (select case when c.telefono like 'retos-%' then '' else c.telefono end from clientes c where c.id = e.cliente_id) as cliente_telefono,
         (select ${DEBE} from nomina_movimientos m where m.empleado_id = e.id) as debe,
         (select ${ADELANTOS} from nomina_movimientos m where m.empleado_id = e.id) as adelantos,
         coalesce((select coalesce(nullif(u.tienda, ''), ?) from usuarios u where u.correo = e.correo and e.correo <> ''), '') as tienda
       from empleados e where e.activo = 1 or ? order by e.activo desc, e.nombre`,
    ).bind(TIENDA_CENTRAL, gerencia ? 1 : 0).all();   // #1161: `tienda` (la de su cuenta ligada, como el pago) para ofrecer las cajas de esa tienda
    // `cuentas`: a quien se puede ligar un empleado (#751); /api/vendedoras es de caja y la nomina la ve el auxiliar.
    return json({ empleados: results, config: await configNomina(env), cuentas: await vendedoras(env), gerencia });
  }

  if (request.method === 'PUT' && url.pathname === '/api/nomina/config') return guardarConfig(request, env, correo);
  const edicion = /^\/api\/nomina\/empleados\/([^/]+)$/.exec(url.pathname);
  if (edicion && ['POST', 'PUT', 'DELETE'].includes(request.method)) return guardarEmpleado(request, env, edicion[1]);
  const historial = /^\/api\/nomina\/([^/]+)\/movimientos$/.exec(url.pathname);
  if (historial && UUID.test(historial[1]) && request.method === 'GET') {
    const desde = url.searchParams.get('desde') || '0000-01-01';
    const hasta = url.searchParams.get('hasta') || '9999-12-31';
    if (!fechaValida(desde) || !fechaValida(hasta) || desde > hasta) return json({ error: 'Rango inválido.' }, 400);
    if (await oculta(env, historial[1], gerencia)) return NO_ESTA();
    const { results } = await env.DB.prepare(
      `select * from nomina_movimientos where empleado_id = ? and fecha between ? and ?
       order by fecha desc, creado_en desc`,
    ).bind(historial[1], desde, hasta).all();
    return json({ movimientos: results });
  }
  const periodo = /^\/api\/nomina\/([^/]+)\/periodo$/.exec(url.pathname);
  if (periodo && UUID.test(periodo[1]) && request.method === 'GET') return resumenPeriodo(env, periodo[1]);
  if (request.method === 'GET' && url.pathname === '/api/nomina/calendario') return calendarioNomina(url, env, Date.now(), gerencia);   // #816
  if (request.method === 'PUT' && url.pathname === '/api/nomina/dias/tienda') return anotarTienda(request, env, correo);   // #1263: solo gerencia (cuentas.ts)
  if (request.method === 'PUT' && url.pathname === '/api/nomina/dias') {   // #816: marca de un día del calendario
    const c = await request.clone().json().catch(() => ({})) as Record<string, unknown>;
    return await oculta(env, String(c.empleado_id ?? ''), gerencia) ? NO_ESTA() : anotarDia(request, env, correo);
  }
  if (request.method === 'POST' && url.pathname === '/api/nomina/movimientos') {
    return registrarMovimiento(request, env, correo, tienda, gerencia);
  }
  return json({ error: 'Método no permitido.' }, 405);
}

async function guardarConfig(request: Request, env: Env, correo: string): Promise<Response> {
  const c = await request.json().catch(() => ({})) as Record<string, unknown>;
  const checador = c.checador_activo === true;
  const bono = Number(c.bono_centavos);
  const tolerancia = Number(c.tolerancia_minutos);
  const retardos = Number(c.retardos_permitidos);
  const faltas = Number(c.faltas_permitidas);
  if (![bono, tolerancia, retardos, faltas].every(Number.isInteger) || bono < 0 || bono > IMPORTE_MAXIMO
      || tolerancia < 0 || tolerancia > 240 || retardos < 0 || retardos > 31 || faltas < 0 || faltas > 31) {
    return json({ error: 'Configuración del bono inválida.' }, 400);
  }
  // #1161: el cambio queda en el historial de /cm, como si se hubiera hecho allá (mismas claves y origen).
  const antes = await configNomina(env);
  const despues = { checador_activo: checador ? 1 : 0, bono_centavos: bono, tolerancia_minutos: tolerancia, retardos_permitidos: retardos, faltas_permitidas: faltas };
  const historial = await historialConfig(env, correo, 'nomina_config',
    (Object.keys(despues) as (keyof ConfigNomina)[]).map((k) => [k, String(antes[k]), String(despues[k])] as const));
  await env.DB.batch([env.DB.prepare(
    `insert into nomina_config (id, checador_activo, bono_centavos, tolerancia_minutos, retardos_permitidos, faltas_permitidas)
     values (1, ?, ?, ?, ?, ?) on conflict(id) do update set checador_activo=excluded.checador_activo,
       bono_centavos=excluded.bono_centavos, tolerancia_minutos=excluded.tolerancia_minutos,
       retardos_permitidos=excluded.retardos_permitidos, faltas_permitidas=excluded.faltas_permitidas`,
  ).bind(despues.checador_activo, bono, tolerancia, retardos, faltas), ...historial]);
  return json(await configNomina(env));
}

async function marcarEntrada(request: Request, env: Env, tiendaPropia: string): Promise<Response> {
  const config = await configNomina(env);
  if (!config.checador_activo) return json({ error: 'Checador apagado.' }, 404);
  const c = await request.json().catch(() => ({})) as Record<string, unknown>;
  const empleadoId = String(c.empleado_id ?? '');
  const pin = String(c.pin ?? '');
  if (!UUID.test(empleadoId) || !/^\d{6}$/.test(pin)) return json({ error: 'Empleado o PIN inválido.' }, 400);
  const empleado = await env.DB.prepare('select id, pin_hash, pin_fallos, pin_bloqueo from empleados where id = ? and activo = 1')
    .bind(empleadoId).first<{ id: string; pin_hash: string; pin_fallos: number; pin_bloqueo: string }>();
  if (!empleado) return json({ error: 'Empleado no encontrado.' }, 404);
  const ahora = new Date().toISOString();
  // Una entrada vale un dia de sueldo: tras PIN_INTENTOS fallos se bloquea 15 min, como el PIN de cajero.
  const bloqueado = () => json({ error: 'PIN bloqueado por intentos fallidos. Espera 15 minutos.' }, 423);
  if (empleado.pin_bloqueo > ahora) return bloqueado();
  // El intento se cuenta ANTES de comparar, como verificarPin en cajeros.ts (#1161): si se contara despues, una rafaga
  // en paralelo (todas leyeron "0 fallos") probaria cientos de PIN por ventana. Asi solo PIN_INTENTOS comparan.
  const hasta = new Date(Date.now() + 15 * 60_000).toISOString();
  const reservado = await env.DB.prepare(
    `update empleados set pin_fallos = pin_fallos + 1
     where id = ? and pin_hash = ? and pin_bloqueo <= ? and pin_fallos < ? returning pin_fallos`,
  ).bind(empleadoId, empleado.pin_hash, ahora, PIN_INTENTOS).first();
  if (!reservado) {
    // Los intentos ya estan repartidos: se cierra la ventana (tambien repara un contador que quedo en el tope).
    await env.DB.prepare(
      'update empleados set pin_bloqueo = ?, pin_fallos = 0 where id = ? and pin_hash = ? and pin_fallos >= ? and pin_bloqueo <= ?',
    ).bind(hasta, empleadoId, empleado.pin_hash, PIN_INTENTOS, ahora).run();
    return bloqueado();
  }
  const [sal, hash] = empleado.pin_hash.split(':');
  if (!sal || !hash || await hashPin(pin, sal) !== hash) {
    // El ultimo intento permitido que falla bloquea; sin tocar un PIN recien cambiado.
    await env.DB.prepare(
      'update empleados set pin_bloqueo = ?, pin_fallos = 0 where id = ? and pin_hash = ? and pin_fallos >= ? and pin_bloqueo <= ?',
    ).bind(hasta, empleadoId, empleado.pin_hash, PIN_INTENTOS, ahora).run();
    return json({ error: 'PIN incorrecto.' }, 401);
  }
  // Confirmar y limpiar fallos juntos: el PIN o el bloqueo pudieron cambiar durante PBKDF2.
  const autorizado = await env.DB.prepare(
    'update empleados set pin_fallos = 0 where id = ? and pin_hash = ? and pin_bloqueo <= ? returning id',
  ).bind(empleadoId, empleado.pin_hash, ahora).first();
  if (!autorizado) return json({ error: 'PIN bloqueado o recién cambiado. Intenta otra vez.' }, 423);
  const fecha = hoyTienda();
  const id = `devengo:${empleadoId}:${fecha}`;
  const existente = await env.DB.prepare('select fecha from asistencias where empleado_id = ? and fecha = ?')
    .bind(empleadoId, fecha).first();
  if (existente) return json({ fecha, repetida: true });
  await env.DB.batch([
    env.DB.prepare('insert into asistencias (empleado_id, fecha, entrada, origen) values (?, ?, ?, ?) on conflict do nothing')
      .bind(empleadoId, fecha, ahora, 'pin'),
    env.DB.prepare(`insert into nomina_movimientos (id, empleado_id, fecha, tipo, importe, nota, creado_por, creado_en)
      values (?, ?, ?, 'devengo', (select pago_dia from empleados where id = ?), 'Entrada marcada', 'checador', ?)
      on conflict(id) do nothing`).bind(id, empleadoId, fecha, empleadoId, ahora),
    // #1263: dónde se marcó, si la cuenta de ese equipo tiene tienda propia. Sin ella no se supone nada: cuenta como siempre.
    ...(esTienda(tiendaPropia) ? [env.DB.prepare(`insert into nomina_dia_tienda (empleado_id, fecha, tienda, anotado_por, anotado_en) values (?, ?, ?, 'checador', ?)
      on conflict(empleado_id, fecha) do nothing`).bind(empleadoId, fecha, tiendaPropia, ahora)] : []),
  ]);
  return json({ fecha, repetida: false }, 201);
}

/**
 * PUT /api/nomina/dias/tienda { empleado_id, fecha, tienda } (#1263): gerencia dice dónde se trabajó un día; `tienda: ''` lo regresa a la de la persona.
 * No aplica antes de `bono_dia_tienda_desde` ni en una semana con el bono ya asentado: lo pasado no se mueve.
 */
async function anotarTienda(request: Request, env: Env, correo: string): Promise<Response> {
  const c = await request.json().catch(() => ({})) as Record<string, unknown>;
  const persona = typeof c.empleado_id === 'string' ? c.empleado_id : '';
  const { fecha } = c;
  const donde = String(c.tienda ?? '');
  if (!persona || !fechaValida(fecha) || (donde !== '' && !esTienda(donde))) return json({ error: 'Persona, fecha o tienda inválida.' }, 400);
  const llave = await env.DB.prepare('select valor from config where clave = ?').bind(CLAVE_DIA_TIENDA_DESDE).first<{ valor: string }>();
  const desde = fechaDeNumero(Number(llave?.valor ?? 0));
  if (!desde || fecha < desde) return json({ error: 'La tienda donde se trabajó todavía no aplica para ese día.' }, 400);
  if (!await env.DB.prepare('select 1 from empleados where id = ?').bind(persona).first()) return json({ error: 'Empleado no encontrado.' }, 404);
  const semana = lunesDe(fecha);
  if (await env.DB.prepare(`select 1 from nomina_movimientos where tipo = 'bono' and nota = ?1
      union all select 1 from dolarones_lotes where id >= ?2 and id < ?3 limit 1`)
    .bind(notaBono(semana), loteBono(semana, ''), `bono-tienda:${semana};`).first()) {
    return json({ error: 'El bono de esa semana ya se asentó: el día ya no cambia de tienda.' }, 409);
  }
  if (donde) {
    await env.DB.prepare(`insert into nomina_dia_tienda (empleado_id, fecha, tienda, anotado_por, anotado_en) values (?, ?, ?, ?, ?)
      on conflict(empleado_id, fecha) do update set tienda = excluded.tienda, anotado_por = excluded.anotado_por, anotado_en = excluded.anotado_en`)
      .bind(persona, fecha, donde, correo, new Date().toISOString()).run();
  } else await env.DB.prepare('delete from nomina_dia_tienda where empleado_id = ? and fecha = ?').bind(persona, fecha).run();
  return json({ empleado_id: persona, fecha, tienda: donde });
}

async function guardarEmpleado(request: Request, env: Env, id: string): Promise<Response> {
  if (!UUID.test(id)) return json({ error: 'Identificador inválido.' }, 400);
  if (request.method === 'DELETE') {
    await env.DB.prepare('update empleados set activo = 0 where id = ?').bind(id).run();
    return json({ id, activo: false });
  }
  const c = await request.json().catch(() => ({})) as Record<string, unknown>;
  const nombre = texto(c.nombre, 80);
  const periodo = String(c.periodo);
  const pagoDia = Number(c.pago_dia);
  const dias = Array.isArray(c.dias) ? c.dias : [];
  const hora = c.hora_entrada === '' || c.hora_entrada == null ? null : String(c.hora_entrada);
  const pin = String(c.pin ?? '');
  // Cuenta de la app (#751): sin la llave no se toca lo ya ligado; '' desliga; si no, debe ser cajero/capturista activo.
  const correo = c.correo === undefined ? null : String(c.correo).trim();
  if (correo && !(await esVendedora(env, correo))) return json({ error: 'Esa cuenta no existe o no es de cajero o capturista.' }, 400);
  // Cuenta de socia (#752): el telefono de un socio existente (se normaliza como en la caja: solo digitos). Vacio o ausente no toca la liga.
  const digitos = String(c.telefono_socia ?? '').replace(/\D/g, '');
  const telefonoSocia = digitos.length === 12 && digitos.startsWith('52') ? digitos.slice(2) : digitos;
  let clienteId: string | null = null;
  if (telefonoSocia) {
    clienteId = (await env.DB.prepare('select id from clientes where telefono = ?').bind(telefonoSocia).first<{ id: string }>())?.id ?? null;
    if (!clienteId) return json({ error: 'No hay ningún socio con ese teléfono.' }, 404);
    if (await env.DB.prepare('select 1 from empleados where cliente_id = ? and id <> ?').bind(clienteId, id).first())
      return json({ error: 'Esa cuenta de socio ya está ligada a otro empleado.' }, 409);
  }
  if (!nombre || !['diario', 'quincenal'].includes(periodo)) return json({ error: 'Nombre o periodo inválido.' }, 400);
  if (!Number.isInteger(pagoDia) || pagoDia <= 0 || pagoDia > IMPORTE_MAXIMO) return json({ error: 'Pago diario inválido.' }, 400);
  if (!dias.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return json({ error: 'Días inválidos.' }, 400);
  if (hora !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) return json({ error: 'Hora de entrada inválida.' }, 400);
  if (pin && !/^\d{6}$/.test(pin)) return json({ error: 'El PIN debe tener 6 dígitos.' }, 400);
  const existente = await env.DB.prepare('select pin_hash from empleados where id = ?').bind(id).first<{ pin_hash: string }>();
  let pinHash = existente?.pin_hash ?? '';
  if (pin) {
    const sal = crypto.getRandomValues(new Uint8Array(16));
    const salHex = [...sal].map((b) => b.toString(16).padStart(2, '0')).join('');
    pinHash = `${salHex}:${await hashPin(pin, salHex)}`;
  }
  if (!pinHash) return json({ error: 'Asigna un PIN de 6 dígitos al empleado.' }, 400);
  try {
    if (request.method === 'POST') {
      await env.DB.prepare(`insert into empleados (id, nombre, periodo, pago_dia, dias, hora_entrada, pin_hash, correo, creado_en)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict(id) do nothing`)
        .bind(id, nombre, periodo, pagoDia, JSON.stringify(dias), hora, pinHash, correo ?? '', new Date().toISOString()).run();
    } else {
      await env.DB.prepare(`update empleados set nombre=?, periodo=?, pago_dia=?, dias=?, hora_entrada=?, pin_hash=?, correo=coalesce(?, correo), cliente_id=coalesce(?, cliente_id) where id=?`)
        .bind(nombre, periodo, pagoDia, JSON.stringify(dias), hora, pinHash, correo, clienteId, id).run();
    }
  } catch (error) {
    if (/unique/i.test(String(error))) return json({ error: 'Esa cuenta ya está ligada a otro empleado.' }, 409);
    throw error;
  }
  return json({ id, nombre, periodo, pago_dia: pagoDia, dias, hora_entrada: hora, tiene_pin: !!pinHash, correo }, request.method === 'POST' ? 201 : 200);
}

async function resumenPeriodo(env: Env, empleadoId: string): Promise<Response> {
  const empleado = await env.DB.prepare('select id, dias, hora_entrada, creado_en from empleados where id = ? and activo = 1')
    .bind(empleadoId).first<{ id: string; dias: string; hora_entrada: string | null; creado_en: string }>();
  if (!empleado) return json({ error: 'Empleado no encontrado.' }, 404);
  const config = await configNomina(env);
  const pago = await env.DB.prepare(`select fecha from nomina_movimientos where empleado_id=? and tipo='pago'
    order by creado_en desc limit 1`).bind(empleadoId).first<{ fecha: string }>();
  const creadoMs = Date.parse(empleado.creado_en);
  const desde = pago?.fecha ?? (Number.isNaN(creadoMs) ? (empleado.creado_en.slice(0, 10) || hoyTienda()) : hoyTienda(creadoMs));
  const hasta = hoyTienda();
  const inicio = new Date(`${desde}T12:00:00Z`);
  if (pago) inicio.setUTCDate(inicio.getUTCDate() + 1);
  const dias: number[] = JSON.parse(empleado.dias);
  const { results: asistencias } = await env.DB.prepare(
    'select fecha, entrada from asistencias where empleado_id=? and fecha>? and fecha<=?',
  ).bind(empleadoId, pago?.fecha ?? new Date(inicio.getTime() - 86400_000).toISOString().slice(0, 10), hasta)
    .all<{ fecha: string; entrada: string }>();
  const marcadas = new Map(asistencias.map((a) => [a.fecha, a.entrada]));
  // #816: lo anotado en el calendario y lo que cerró el reloj. Sin nada de eso (reloj apagado), un día asignado sin entrada es falta, como siempre.
  const reloj = await configReloj(env);
  const { results: anotados } = await env.DB.prepare(
    `select fecha, marca, asignado, 1 as cerrado from nomina_cierres where empleado_id = ?1 and fecha between ?2 and ?3
     union all select fecha, marca, 0, 0 from nomina_dias d where empleado_id = ?1 and fecha between ?2 and ?3
       and not exists (select 1 from nomina_cierres c where c.empleado_id = d.empleado_id and c.fecha = d.fecha)`,
  ).bind(empleadoId, inicio.toISOString().slice(0, 10), hasta).all<{ fecha: string; marca: keyof typeof MARCAS; asignado: number; cerrado: number }>();
  const calendario = new Map(anotados.map((a) => [a.fecha, a]));
  const esFalta = (dia: string, asignado: boolean) => {
    const a = calendario.get(dia);
    if (a) return MARCAS[a.cerrado ? marcaCerrada({ marca: a.marca, asignado: a.asignado === 1, festivo: !!festivoDe(dia), entrada: false }) as keyof typeof MARCAS : a.marca].falta;
    return asignado && !(reloj.desde && !reloj.checador && dia >= reloj.desde);   // el reloj encendido todavía no lo cierra: no es falta
  };
  let faltas = 0;
  let retardos = 0;
  for (let fecha = inicio; ; fecha.setUTCDate(fecha.getUTCDate() + 1)) {
    const dia = fecha.toISOString().slice(0, 10);
    if (dia > hasta) break;
    const asignado = dias.includes(fecha.getUTCDay());
    const entrada = marcadas.get(dia);
    if (!entrada) { if (esFalta(dia, asignado)) faltas++; }
    else if (asignado) {
      if (empleado.hora_entrada) {
        const hora = new Date(Date.parse(entrada) - 6 * 3600_000).toISOString().slice(11, 16);
        const minutos = (Number(hora.slice(0, 2)) * 60) + Number(hora.slice(3));
        const esperada = Number(empleado.hora_entrada.slice(0, 2)) * 60 + Number(empleado.hora_entrada.slice(3));
        if (minutos > esperada + config.tolerancia_minutos) retardos++;
      }
    }
  }
  const bonoSugerido = config.checador_activo && faltas <= config.faltas_permitidas
    && retardos <= config.retardos_permitidos ? config.bono_centavos : 0;
  return json({ desde, hasta, faltas, retardos, bono_sugerido: bonoSugerido });
}

async function registrarMovimiento(request: Request, env: Env, correo: string, tienda: string, gerencia: boolean): Promise<Response> {
  const c = await request.json().catch(() => ({})) as Record<string, unknown>;
  const id = typeof c.id === 'string' && UUID.test(c.id) ? c.id : '';
  const empleadoId = typeof c.empleado_id === 'string' ? c.empleado_id : '';
  const tipo = String(c.tipo);
  const fecha = c.fecha ?? hoyTienda();
  const nota = texto(c.nota, 200);
  if (!id || !UUID.test(empleadoId) || !fechaValida(fecha)) return json({ error: 'Identificador, empleado o fecha inválido.' }, 400);
  if (!['devengo', 'ajuste', 'adelanto', 'pago', 'cobro'].includes(tipo)) return json({ error: 'Tipo inválido.' }, 400);
  if (tipo === 'devengo' && c.origen !== 'manual') return json({ error: 'El día trabajado requiere registro manual.' }, 400);
  const repetido = await env.DB.prepare('select * from nomina_movimientos where id = ?').bind(id).first();
  if (repetido) return json(repetido, 201);
  // #1110: la tienda de la persona al registrar, congelada como `ventas.tienda`: la de su cuenta ligada (sin tienda = Soledad, como el bono); sin cuenta, sin asignar.
  const empleado = await env.DB.prepare(`select pago_dia, activo, coalesce((select coalesce(nullif(u.tienda, ''), ?) from usuarios u
      where u.correo = empleados.correo and empleados.correo <> ''), '') as tienda from empleados where id=?`)
    .bind(TIENDA_CENTRAL, empleadoId).first<{ pago_dia: number; activo: number; tienda: string }>();
  if (!empleado || (!empleado.activo && !gerencia)) return NO_ESTA();
  // #1264: con la baja solo se liquida el saldo: pagarle lo que se le debe y anotar lo que devuelve.
  const deBaja = !empleado.activo;
  if (deBaja && tipo !== 'pago' && tipo !== 'cobro') return json({ error: 'Está dada de baja: solo se le paga lo que se le debe y se anota lo que devuelve.' }, 409);
  if (!deBaja && tipo === 'cobro') return json({ error: '«Cobrar» es para quien ya está de baja; a los demás se les descuenta del pago.' }, 400);
  const monto = tipo === 'devengo' ? empleado.pago_dia : Number(c.importe);
  if (!Number.isInteger(monto) || monto <= 0 || monto > IMPORTE_MAXIMO) return json({ error: 'Importe inválido.' }, 400);
  if (tipo === 'devengo') {
    const diaId = `devengo:${empleadoId}:${fecha}`;
    const marcado = await env.DB.prepare('select id from nomina_movimientos where id=?').bind(diaId).first();
    if (marcado) return json({ error: 'Ese día ya se devengó.' }, 409);
    if (c.origen === 'manual') {
      const entrada = await env.DB.prepare('select fecha from asistencias where empleado_id=? and fecha=?')
        .bind(empleadoId, fecha).first();
      if (entrada) return json({ error: 'Ese día ya tiene entrada.' }, 409);
    }
  }
  if (tipo === 'ajuste') {
    const diaId = `devengo:${empleadoId}:${fecha}`;
    if (!await env.DB.prepare('select id from nomina_movimientos where id=?').bind(diaId).first()) {
      return json({ error: 'No hay día devengado para quitar.' }, 404);
    }
  }
  const origen = ['pago', 'adelanto'].includes(tipo) ? c.origen : null;
  if (['pago', 'adelanto'].includes(tipo) && origen !== 'caja' && origen !== 'fuera') return json({ error: 'Origen inválido.' }, 400);
  const pagado = pagadoCon(origen, c.pagado_con);   // '¿Con qué se pagó?' (#910): solo el pago o adelanto de origen fuera
  if (pagado === null) return json({ error: 'Forma de pago inválida.' }, 400);
  if (tipo === 'cobro') {
    // El corte no tiene entradas de dinero: lo que devuelve lo recibe gerencia fuera del cajón.
    const forma = pagadoCon('fuera', c.pagado_con);
    if (c.origen !== 'fuera' || forma === null) return json({ error: 'Lo que devuelve se recibe fuera de caja, en efectivo o transferencia.' }, 400);
    return registrarCobro(env, { id, empleadoId, fecha, monto, nota, pagado: forma, correo, tienda: empleado.tienda });
  }
  let bono = 0;
  let resumen: Record<string, number> = { faltas: 0, retardos: 0 };
  if (deBaja && Number(c.bono ?? 0) !== 0) return json({ error: 'A una baja no se le agrega bono.' }, 400);
  if (tipo === 'pago' && !deBaja) {
    const config = await configNomina(env);
    const periodo = await resumenPeriodo(env, empleadoId);
    const calculado = await periodo.json() as Record<string, number>;
    resumen = calculado;
    bono = Number(c.bono ?? 0);
    if (!Number.isInteger(bono) || bono < 0 || bono > IMPORTE_MAXIMO || (!config.checador_activo && bono > 0)) {
      return json({ error: 'Bono inválido.' }, 400);
    }
    if (bono > (calculado.bono_sugerido ?? 0) && !nota) {
      return json({ error: 'Escribe una nota para el bono manual.' }, 400);
    }
  }
  const abono = tipo === 'pago' ? Number(c.abono ?? 0) : 0;
  if (tipo === 'pago') {
    const saldos = await env.DB.prepare(`select ${DEBE} as debe, ${ADELANTOS} as adelantos from nomina_movimientos
      where empleado_id=?`).bind(empleadoId).first<{ debe: number; adelantos: number }>();
    if (!Number.isInteger(abono) || abono < 0 || abono > (saldos?.adelantos ?? 0)
        || monto + abono > (saldos?.debe ?? 0) + bono) return json({ error: 'El pago o abono excede el saldo disponible.' }, 400);
  }
  const ahora = new Date().toISOString();
  const sentencias: D1PreparedStatement[] = [];
  let caja = '';
  if (origen === 'caja') {
    // #1161: el pago o adelanto de una persona de sucursal puede salir del cajón de su tienda; si no, como antes, de una caja de la tienda de la cuenta (cajaDe).
    const elegida = nombreCaja(c.caja);
    caja = cajasDe(empleado.tienda).includes(elegida) ? elegida : await cajaDe(env, correo, c.caja, tienda);
    if (!CAJAS.includes(caja)) return json({ error: 'Caja inválida.' }, 400);
    sentencias.push(env.DB.prepare(`insert into retiros (id,tipo,caja,cajero,importe,motivo,corte_id,creado_en,categoria)
      values (?, 'nomina', ?, ?, ?, ?, null, ?, '') on conflict(id) do nothing`)
      .bind(id, caja, correo, monto, tipo === 'pago' ? 'Pago de nómina' : 'Adelanto de nómina', ahora));
  }
  const importeLibro = ['adelanto', 'devengo'].includes(tipo) ? monto : -monto;
  const movimientoId = tipo === 'devengo' ? `devengo:${empleadoId}:${fecha}` : id;
  const conPagado = await tienePagadoCon(env, 'nomina_movimientos');   // antes de la migración 090 se guarda como siempre
  sentencias.push(env.DB.prepare(`insert into nomina_movimientos (id,empleado_id,fecha,tipo,importe,nota,origen,retiro_id,creado_por,creado_en,tienda${conPagado ? ',pagado_con' : ''})
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${conPagado ? ', ?' : ''}) on conflict(id) do nothing`)
    .bind(movimientoId, empleadoId, fecha, tipo, tipo === 'pago' ? -monto : importeLibro,
      nota, origen, caja ? id : null, correo, ahora, origen ? empleado.tienda : '',   // solo pago y adelanto (los unicos con origen) cuentan como gasto de la tienda
      ...(conPagado ? [pagado] : [])));
  if (tipo === 'pago' && bono > 0) {
    sentencias.push(env.DB.prepare(`insert into nomina_movimientos (id,empleado_id,fecha,tipo,importe,nota,origen,creado_por,creado_en)
      values (?, ?, ?, 'bono', ?, ?, ?, ?, ?) on conflict(id) do nothing`)
      .bind(`${id}:bono`, empleadoId, fecha, bono, nota || 'Bono de nómina', origen, correo, ahora));
  }
  if (tipo === 'devengo' && c.origen === 'manual') {
    sentencias.push(env.DB.prepare(`insert into asistencias (empleado_id, fecha, entrada, origen) values (?, ?, ?, 'manual')
      on conflict(empleado_id, fecha) do nothing`)
      .bind(empleadoId, fecha, new Date(`${fecha}T12:00:00-06:00`).toISOString()));
  }
  if (tipo === 'ajuste') {
    // Lo que vale el día: su devengo menos lo ya ajustado, más lo que haya sumado una corrección del calendario (#816).
    const dia = await env.DB.prepare(`select coalesce(sum(importe), 0) as importe from nomina_movimientos
      where empleado_id=? and fecha=? and tipo in ('devengo', 'ajuste')`).bind(empleadoId, fecha).first<{ importe: number }>();
    if (monto > (dia?.importe ?? 0)) {
      return json({ error: 'El ajuste excede el día trabajado.' }, 400);
    }
    sentencias.push(env.DB.prepare('delete from asistencias where empleado_id=? and fecha=?').bind(empleadoId, fecha));
  }
  if (abono) {
    sentencias.push(env.DB.prepare(`insert into nomina_movimientos (id,empleado_id,fecha,tipo,importe,nota,origen,creado_por,creado_en)
      values (?, ?, ?, 'abono', ?, 'Abono descontado del pago', ?, ?, ?) on conflict(id) do nothing`)
      .bind(`${id}:abono`, empleadoId, fecha, -abono, origen, correo, ahora));
  }
  await env.DB.batch(sentencias);
  return json({ id, empleado_id: empleadoId, fecha, tipo, importe: importeLibro, neto: tipo === 'pago' ? monto : null,
    abono, bono, origen, pagado_con: pagado, retiro_id: caja ? id : null, ...resumen }, 201);
}

/**
 * #1264: lo que devuelve alguien dado de baja: sus adelantos sin descontar y, después, lo que se le pagó de más. No hay tipo nuevo en el libro:
 * es un adelanto en negativo y un pago en positivo, así que el gasto de nómina (reportes) y la caja de gerencia (dinero.ts) lo suman solos.
 * El tope va en la misma escritura: dos a la vez no cobran de más, y repetir el id no duplica.
 */
async function registrarCobro(env: Env, c: { id: string; empleadoId: string; fecha: string; monto: number; nota: string; pagado: string; correo: string; tienda: string }): Promise<Response> {
  const saldos = await env.DB.prepare(`select ${DEBE} as debe, ${ADELANTOS} as adelantos from nomina_movimientos where empleado_id=?`)
    .bind(c.empleadoId).first<{ debe: number; adelantos: number }>();
  const adelantos = Math.max(0, saldos?.adelantos ?? 0), deMas = Math.max(0, -(saldos?.debe ?? 0));
  if (c.monto > adelantos + deMas) return json({ error: 'Es más de lo que debe.' }, 400);
  const deAdelanto = Math.min(c.monto, adelantos), dePago = c.monto - deAdelanto;
  const ahora = new Date().toISOString();
  const conPagado = await tienePagadoCon(env, 'nomina_movimientos');
  const asentar = (id: string, tipo: 'adelanto' | 'pago', importe: number, nota: string, condicion: string, ...valores: (string | number)[]) =>
    env.DB.prepare(`insert into nomina_movimientos (id,empleado_id,fecha,tipo,importe,nota,origen,creado_por,creado_en,tienda${conPagado ? ',pagado_con' : ''})
      select ?, ?, ?, ?, ?, ?, 'fuera', ?, ?, ?${conPagado ? ', ?' : ''} where ${condicion} on conflict(id) do nothing`)
      .bind(id, c.empleadoId, c.fecha, tipo, importe, c.nota || nota, c.correo, ahora, c.tienda, ...(conPagado ? [c.pagado] : []), ...valores);
  const alcanza = `(select ${ADELANTOS} from nomina_movimientos where empleado_id = ?) >= ? and (select ${DEBE} from nomina_movimientos where empleado_id = ?) <= ?`;
  const tope = [c.empleadoId, deAdelanto, c.empleadoId, dePago ? -dePago : Number.MAX_SAFE_INTEGER];
  const sentencias: D1PreparedStatement[] = [];
  if (deAdelanto) sentencias.push(asentar(c.id, 'adelanto', -deAdelanto, 'Devolución de adelanto', alcanza, ...tope));
  if (dePago) {
    sentencias.push(deAdelanto
      ? asentar(`${c.id}:pago`, 'pago', dePago, 'Devolución de pago de más', 'exists (select 1 from nomina_movimientos where id = ? and creado_en = ?)', c.id, ahora)
      : asentar(c.id, 'pago', dePago, 'Devolución de pago de más', alcanza, ...tope));
  }
  const [primero] = await env.DB.batch(sentencias);
  if (!primero.meta.changes && !await env.DB.prepare('select 1 from nomina_movimientos where id = ?').bind(c.id).first()) {
    return json({ error: 'El saldo cambió en otra pantalla. Vuelve a intentar.' }, 409);
  }
  return json({ id: c.id, empleado_id: c.empleadoId, fecha: c.fecha, tipo: 'cobro', importe: c.monto, origen: 'fuera', pagado_con: c.pagado }, 201);
}
