/**
 * Tarjeta y transferencias de cada corte contra la terminal y el banco (Issue #908, fase 3; tablas de la migración 151). Solo revisa: lee cortes, ventas,
 * transferencias y pagos de la terminal, y no cambia ninguno. Contesta tres preguntas:
 * 1. ¿La terminal dio lo mismo que el sistema? Sale del corte; si no cuadra, gerencia escribe por qué. Si Mercado Pago aprobó todos los cobros del corte
 *    (terminal Point, #1179) ya está confirmado.
 * 2. ¿Llegó ese dinero? Depende de la terminal de la caja (`tarjeta_destinos`): la del titular se paga en efectivo y su cuenta es la de #515 (`rutaTerminal`):
 *    aquí solo se reparten sus pagos del corte más viejo al más nuevo. La que deposita en el banco la confirma gerencia, escribiendo lo que llegó y de qué cortes.
 * 3. ¿Llegaron las transferencias? Las que ya confirmó Banxico o validó gerencia en /avisos (cep.ts) cuentan solas; las demás las marca gerencia al verlas en el banco.
 * Leer: gerencia y `finanzas`, como /dinero; escribir: solo gerencia (cuentas.ts). Una revisión no se borra: se retira y lo que cubría vuelve a quedar pendiente.
 */
import { TIENDAS, CAJAS, TIENDA_CENTRAL, tiendaDeCaja, leerUsuario, esTienda, type Tienda } from './cuentas.ts';
import { CUENTA_TERMINAL } from './corte.ts';
import { EN_AVISOS } from './cep.ts';
import { hoyTienda } from './reportes.ts';
import { fechaValida } from './gastos.ts';
import { CLAVE_COMISION, bpDeConfig } from '../public/reportes-finanzas.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF = /^(venta|pedido|abono):[0-9a-f-]{36}$/i;
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});
const texto = (valor: unknown, max: number) => String(valor ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const CLAVE_DESDE = 'banco_desde';
const DESDE = `(select valor from config where clave = '${CLAVE_DESDE}')`;
const MAX_PARTIDAS = 200;
const HISTORIAL = 30;
const OTRA_VEZ = 'Eso cambió mientras lo revisabas (otra persona lo registró o ya no está pendiente): abre /dinero otra vez.';
const SIN_MIGRAR = () => json({ error: 'Falta actualizar el sistema (migración 151): avisa a gerencia.' }, 503);

/* ---------- lo que hay que revisar ---------- */

// A dónde llega lo cobrado con tarjeta en la caja del corte `c`: lo último que dijo gerencia para esa fecha; sin nada, el titular de la terminal (#515).
const DESTINO = `coalesce((select d.destino from tarjeta_destinos d where d.caja = c.caja and d.desde <= c.hasta order by d.desde desc, d.rowid desc limit 1), 'titular')`;
/**
 * Los cortes desde «Revisar desde». `cobrar` es lo que debe llegar: la regla de la cuenta con el titular (el cierre de la terminal o, si no se capturó, el sistema),
 * salvo en una terminal que deposita en el banco cuyos cobros aprobó todos Mercado Pago: ahí manda esa suma y no lo que se tecleó.
 */
const CORTES = `select b.*, case when b.destino = 'banco' and b.point > 0 and b.point = b.sistema then b.sistema else b.cuenta end as cobrar from (
  select c.id, c.caja, c.cajero, c.hasta, c.tarjeta_sistema as sistema, c.tarjeta_terminal as terminal, ${CUENTA_TERMINAL} as cuenta, ${DESTINO} as destino,
    coalesce(q.monto, 0) as point,
    (select coalesce(sum(x.importe), 0) from banco_partidas x where x.ref = c.id and x.vigente = 1 and x.tipo = 'deposito') as cubierto,
    (select r.nota from banco_partidas x join banco_revisiones r on r.id = x.revision_id where x.ref = c.id and x.vigente = 1 and x.tipo = 'terminal') as explicado
  from cortes c left join (select v.corte_id, sum(p.monto) as monto from cobros_point p cross join ventas v on v.id = p.venta_id
      where p.estado = 'aprobado' and v.corte_id is not null group by v.corte_id) q on q.corte_id = c.id   -- desde los cobros, no desde las ventas de cada corte: D1 cobra lo leído
  where c.hasta >= ${DESDE}) b`;
interface Corte { id: string; caja: string; cajero: string; hasta: string; sistema: number; terminal: number; cuenta: number; destino: 'titular' | 'banco';
  point: number; cubierto: number; explicado: string | null; cobrar: number }

/**
 * Las transferencias desde «Revisar desde», una por pago: ticket, anticipo o abono de un pedido, por lo que se cobró (lo que se devolvió después salió aparte).
 * Un ticket cancelado antes de su corte no cuenta, igual que en el corte. `revision` = la que ya la dio por vista.
 */
const TRANSFERENCIAS = `select t.*, (select x.revision_id from banco_partidas x where x.ref = t.ref and x.vigente = 1 and x.tipo = 'transferencia') as revision from (
  select 'venta:' || v.id as ref, v.creado_en as en, v.caja, v.tienda, '' as recoge_en, v.total - v.dolarones - v.anticipo as importe, v.corte_id, null as folio,
    s.cep_estado, coalesce(${EN_AVISOS}, 0) as en_avisos
  from ventas v left join transferencias_spei s on s.origen = 'venta' and s.venta_id = v.id left join cortes c on c.id = v.corte_id
  where v.forma_pago = 'transferencia' and v.creado_en >= ${DESDE} and v.total - v.dolarones - v.anticipo > 0 and (v.cancelada = 0 or v.cancelada_en > c.hasta)
  union all
  select 'pedido:' || p.id, p.creado_en, p.caja, '', p.recoge_en, p.anticipo, p.corte_id, p.folio, s.cep_estado, coalesce(${EN_AVISOS}, 0)
  from pedidos p left join transferencias_spei s on s.origen = 'anticipo' and s.pedido_id = p.id
  where p.forma_pago = 'transferencia' and p.anticipo > 0 and p.creado_en >= ${DESDE}
  union all
  select 'abono:' || m.id, m.creado_en, m.caja, '', p.recoge_en, m.importe, m.corte_id, p.folio, s.cep_estado, coalesce(${EN_AVISOS}, 0)
  from pedido_movimientos m join pedidos p on p.id = m.pedido_id left join transferencias_spei s on s.origen = 'abono' and s.movimiento_id = m.id
  where m.tipo = 'abono' and m.forma_pago = 'transferencia' and m.creado_en >= ${DESDE}) t`;
interface Transferencia { ref: string; en: string; caja: string; tienda: string; recoge_en: string; importe: number; corte_id: string | null; folio: number | null;
  cep_estado: string | null; en_avisos: number; revision: string | null }

/** La tienda que recibió la transferencia: la de la venta, la de la caja y, sin caja (WhatsApp, #1154), donde se recoge el pedido. */
const tiendaDeTransferencia = (t: Transferencia): Tienda =>
  esTienda(t.tienda) ? t.tienda : CAJAS.includes(t.caja) ? tiendaDeCaja(t.caja) : esTienda(t.recoge_en) ? t.recoge_en : TIENDA_CENTRAL;
/** Ya confirmada sin que nadie la revise aquí: Banxico, o gerencia en /avisos. */
const confirmadaSola = (t: Transferencia) => t.cep_estado === 'banxico_ok' || t.cep_estado === 'validada_manual';
const vista = (t: Transferencia) => confirmadaSola(t) || t.revision !== null;

/** Cómo quedó la terminal contra el sistema en un corte. Uno que solo devolvió a tarjeta no se puede teclear (la caja no acepta negativos): no pide explicación. */
const estadoTerminal = (c: Corte) =>
  c.explicado !== null ? 'explicado' : c.sistema === 0 && c.terminal === 0 ? 'sin_tarjeta' : c.terminal === c.sistema ? 'cuadra'
    : c.point > 0 && c.point === c.sistema ? 'mercado_pago' : c.sistema < 0 && c.terminal === 0 ? 'devolucion' : 'no_cuadra';

/**
 * La cuenta con el titular de la terminal (#515), sin otra cuenta: los mismos cortes y los mismos pagos que /reportes, menos los cortes de cajas que gerencia dijo que
 * llegan al banco (`al_banco`; sin ninguna, es la misma cifra). Los pagos no dicen de qué corte son: cubren del más viejo al más nuevo.
 */
async function cuentaDelTitular(env: Env, cortes: Corte[]) {
  const t = (await env.DB.prepare(`select coalesce(sum(case when destino = 'titular' then cuenta end), 0) as vendido,
      coalesce(sum(case when destino = 'titular' and hasta < ${DESDE} then cuenta end), 0) as antes, coalesce(sum(case when destino = 'banco' then cuenta end), 0) as al_banco,
      (select coalesce(sum(importe), 0) from retiros where tipo = 'terminal') as pagado
    from (select c.hasta, ${CUENTA_TERMINAL} as cuenta, ${DESTINO} as destino from cortes c)`).first<{ vendido: number; antes: number; al_banco: number; pagado: number }>())!;
  let queda = t.pagado - t.antes;
  const pagado = new Map<string, number>();
  for (const c of cortes) {   // del más viejo al más nuevo
    if (c.destino !== 'titular') continue;
    pagado.set(c.id, c.cuenta <= 0 ? c.cuenta : Math.min(c.cuenta, Math.max(0, queda)));
    queda -= c.cuenta;
  }
  return { pagado, resumen: { vendido: t.vendido, pagado: t.pagado, debe: t.vendido - t.pagado, al_banco: t.al_banco } };
}

async function listar(env: Env, correo: string): Promise<Response> {
  const config = async (clave: string) => (await env.DB.prepare('select valor from config where clave = ?').bind(clave).first<{ valor: string }>())?.valor ?? null;
  const desde = await config(CLAVE_DESDE);
  if (desde === null) return SIN_MIGRAR();
  const [{ results: cortes }, { results: transferencias }, { results: destinos }, { results: usuarios }, usuario, comision] = await Promise.all([
    env.DB.prepare(`${CORTES} order by b.hasta, b.id`).all<Corte>(),
    env.DB.prepare(`select * from (${TRANSFERENCIAS}) order by en, ref`).all<Transferencia>(),
    env.DB.prepare('select caja, destino, desde from tarjeta_destinos order by desde, rowid').all<{ caja: string; destino: string; desde: string }>(),
    env.DB.prepare('select correo, nombre from usuarios').all<{ correo: string; nombre: string }>(),
    leerUsuario(env, correo), config(CLAVE_COMISION),
  ]);
  const nombre = new Map(usuarios.map((u) => [u.correo, u.nombre]));
  const titular = await cuentaDelTitular(env, cortes);
  const ahora = new Date().toISOString();
  const gerencia = usuario?.roles.includes('dueno') ?? false;

  const deCorte = new Map<string | null, Transferencia[]>();
  for (const t of transferencias) deCorte.set(t.corte_id, [...(deCorte.get(t.corte_id) ?? []), t]);
  const filas = cortes.map((c) => {
    const llegado = c.destino === 'banco' ? c.cubierto : titular.pagado.get(c.id)!;
    const suyas = deCorte.get(c.id) ?? [], faltan = suyas.filter((t) => !vista(t));
    const tienda = tiendaDeCaja(c.caja);
    return { id: c.id, tienda, caja: c.caja, cajero: nombre.get(c.cajero) || c.cajero, hasta: c.hasta, sistema: c.sistema, terminal: c.terminal, estado_terminal: estadoTerminal(c),
      explicacion: c.explicado, destino: c.destino, cobrar: c.cobrar, llegado, pendiente: c.cobrar - llegado,
      transferencias: suyas.length, transferencias_pendientes: faltan.length, transferencias_faltan: faltan.reduce((s, t) => s + t.importe, 0) };
  });
  const porRevisar = (f: typeof filas[number]) => f.estado_terminal === 'no_cuadra' || f.pendiente !== 0 || f.transferencias_pendientes > 0;
  const recientes = new Set(filas.slice(-HISTORIAL).map((f) => f.id));

  return json({
    desde, puede_escribir: gerencia, comision_bp: bpDeConfig(comision),
    titular: gerencia ? titular.resumen : null,   // el saldo completo de esa cuenta es solo de gerencia, como en /reportes
    tiendas: (Object.keys(TIENDAS) as Tienda[]).map((clave) => ({ clave, nombre: TIENDAS[clave].nombre,
      cajas: TIENDAS[clave].cajas.map((caja) => {
        const suyos = destinos.filter((d) => d.caja === caja);
        const cambio = (d: typeof destinos[number] | undefined) => d ? { destino: d.destino, desde: d.desde } : null;
        // Ordenados por fecha: el vigente es el último que ya empezó y `sigue`, el primero que todavía no.
        return { caja, ...(cambio(suyos.filter((d) => d.desde <= ahora).at(-1)) ?? { destino: 'titular', desde: null }), sigue: cambio(suyos.find((d) => d.desde > ahora)) };
      }) })),
    // Lo pendiente siempre, por viejo que sea; de lo que ya quedó, solo los últimos cortes. Del más nuevo al más viejo.
    cortes: filas.filter((f) => porRevisar(f) || recientes.has(f.id)).reverse(),
    transferencias: transferencias.filter((t) => !vista(t)).map((t) => ({ ref: t.ref, tienda: tiendaDeTransferencia(t), caja: CAJAS.includes(t.caja) ? t.caja : '', en: t.en, importe: t.importe,
      donde: t.folio !== null ? `Pedido P-${t.folio}` : `Ticket ${t.ref.slice(6, 14).toUpperCase()}`, banxico: t.cep_estado, en_avisos: t.en_avisos === 1 })),
    revisiones: await historial(env),
  });
}

const CON_NOMBRES = `select r.*, (select nombre from usuarios where correo = r.creado_por) as creado_por_nombre,
  (select nombre from usuarios where correo = r.retirada_por) as retirada_por_nombre from banco_revisiones r`;

async function historial(env: Env) {
  const { results } = await env.DB.prepare(`${CON_NOMBRES} order by r.creado_en desc, r.id limit ?`).bind(HISTORIAL).all<{ id: string; tienda: string }>();
  const { results: partidas } = await env.DB.prepare(`select x.revision_id, x.importe, c.caja, c.hasta from banco_partidas x left join cortes c on c.id = x.ref
     where x.revision_id in (select value from json_each(?)) order by c.hasta, x.ref`).bind(JSON.stringify(results.map((r) => r.id)))
    .all<{ revision_id: string; importe: number; caja: string | null; hasta: string | null }>();
  return results.map((r) => ({ ...r, tienda_nombre: esTienda(r.tienda) ? TIENDAS[r.tienda].nombre : r.tienda,
    partidas: partidas.filter((p) => p.revision_id === r.id).map(({ importe, caja, hasta }) => ({ importe, caja, hasta })) }));
}

/* ---------- lo que registra gerencia ---------- */

interface Partida { ref: string; pendiente: number; importe: number }

/**
 * De qué corte es lo que llegó cuando falta una parte: lo devuelto a tarjeta se descuenta entero y lo demás cubre del corte más viejo al más nuevo.
 * Un corte al que no le tocó nada no lleva partida: sigue pendiente completo.
 */
function repartir(cortes: Corte[], recibido: number): Partida[] {
  const partidas = cortes.map((c) => ({ ref: c.id, pendiente: c.cobrar - c.cubierto, importe: 0 }));
  let queda = recibido;
  for (const p of partidas) if (p.pendiente < 0) { p.importe = p.pendiente; queda -= p.pendiente; }
  for (const p of partidas) if (p.pendiente > 0) { p.importe = Math.min(p.pendiente, queda); queda -= p.importe; }
  return partidas;
}

async function revisar(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  const tipo = String(cuerpo.tipo ?? '');
  const tienda = String(cuerpo.tienda ?? '');
  const refs = Array.isArray(cuerpo.partidas) ? [...new Set(cuerpo.partidas.map(String))] : [];
  const nota = texto(cuerpo.nota, 300);
  const hoy = hoyTienda();
  const fecha = tipo === 'terminal' ? hoy : cuerpo.fecha;
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (!['terminal', 'deposito', 'transferencia'].includes(tipo)) return json({ error: 'Tipo de revisión inválido.' }, 400);
  if (!esTienda(tienda)) return json({ error: 'Tienda invalida.' }, 400);
  if (refs.length > MAX_PARTIDAS) return json({ error: `Son demasiados a la vez: marca hasta ${MAX_PARTIDAS}.` }, 400);
  if (!refs.length || (tipo === 'terminal' && refs.length > 1) || !refs.every((r) => (tipo === 'transferencia' ? REF : UUID).test(r)))
    return json({ error: tipo === 'transferencia' ? 'Marca las transferencias que viste en el banco.' : 'Elige los cortes.' }, 400);
  if (!fechaValida(fecha) || fecha > hoy) return json({ error: 'Fecha invalida.' }, 400);
  if (tipo !== 'terminal' && !(Number.isInteger(cuerpo.recibido) && Number(cuerpo.recibido) >= 0 && Number(cuerpo.recibido) <= 100_000_000))
    return json({ error: 'Escribe cuánto llegó al banco.' }, 400);
  if (await env.DB.prepare('select valor from config where clave = ?').bind(CLAVE_DESDE).first() === null) return SIN_MIGRAR();

  // Reenvío tras red caída: la misma revisión. Con otros datos no es un reenvío y no se da por guardado lo que se tecleó ahora.
  const leer = () => env.DB.prepare(`${CON_NOMBRES} where r.id = ?`).bind(id).first<{ tipo: string; tienda: string; fecha: string; recibido: number }>();
  const repetida = async () => {
    const previa = await leer();
    if (!previa) return null;
    const { results: cubre } = await env.DB.prepare('select ref from banco_partidas where revision_id = ?').bind(id).all<{ ref: string }>();
    return previa.tipo === tipo && previa.tienda === tienda && cubre.every((p) => refs.includes(p.ref))
        && (tipo === 'terminal' || (previa.recibido === cuerpo.recibido && previa.fecha === fecha))
      ? json({ ...previa, repetida: true }) : json({ error: 'Eso ya se guardó con otros datos: abre /dinero otra vez.' }, 409);
  };
  const previa = await repetida();
  if (previa) return previa;

  const ids = JSON.stringify(refs);
  let esperado: number, recibido = Number(cuerpo.recibido), etiqueta = '', partidas: Partida[];
  if (tipo === 'transferencia') {
    const { results } = await env.DB.prepare(`select * from (${TRANSFERENCIAS}) where ref in (select value from json_each(?))`).bind(ids).all<Transferencia>();
    if (results.length !== refs.length || results.some((t) => vista(t) || tiendaDeTransferencia(t) !== tienda)) return json({ error: OTRA_VEZ }, 409);
    esperado = results.reduce((s, t) => s + t.importe, 0);
    // Las que Banxico no confirmó tienen su lista en /avisos: se dan por buenas ahí, una sola vez, y aquí quedan confirmadas solas.
    if (recibido >= esperado && results.some((t) => t.en_avisos === 1)) return json({ error: 'Una de esas transferencias se valida en Avisos: ahí Banxico no la confirmó.' }, 409);
    if (recibido < esperado && (cuerpo.etiqueta !== 'perdido' || !nota))
      return json({ error: 'Llegó menos de lo que marcaste. Desmarca la que no ha llegado o, si ya no va a llegar, dilo y escribe por qué.' }, 400);
    partidas = results.map((t) => ({ ref: t.ref, pendiente: t.importe, importe: t.importe }));
  } else {
    const { results } = await env.DB.prepare(`select * from (${CORTES}) where id in (select value from json_each(?)) order by hasta, id`).bind(ids).all<Corte>();
    if (results.length !== refs.length || results.some((c) => tiendaDeCaja(c.caja) !== tienda)) return json({ error: OTRA_VEZ }, 409);
    if (tipo === 'terminal') {
      const [c] = results;
      if (estadoTerminal(c) !== 'no_cuadra') return json({ error: OTRA_VEZ }, 409);
      if (!nota) return json({ error: 'Escribe por qué la terminal y el sistema no dan lo mismo.' }, 400);
      esperado = c.sistema; recibido = c.terminal;
      partidas = [{ ref: c.id, pendiente: 0, importe: c.terminal - c.sistema }];
    } else {
      if (results.some((c) => c.destino !== 'banco')) return json({ error: 'Lo de esa caja lo entrega en efectivo el titular de la terminal: no se espera en el banco.' }, 409);
      if (results.some((c) => c.cobrar === c.cubierto)) return json({ error: OTRA_VEZ }, 409);
      esperado = results.reduce((s, c) => s + c.cobrar - c.cubierto, 0);
      if (esperado < 0) return json({ error: 'Lo devuelto a tarjeta se descuenta de un depósito: marca también un corte con cobros.' }, 400);
      if (recibido < esperado) {
        etiqueta = String(cuerpo.etiqueta ?? '');
        if (!['comision', 'pendiente', 'perdido'].includes(etiqueta)) return json({ error: 'Llegó menos de lo que se cobró: di si es la comisión, si falta o si ya no va a llegar.' }, 400);
        if (etiqueta === 'pendiente' && recibido === 0) return json({ error: 'Si no ha llegado nada, déjalo pendiente: no hay nada que registrar.' }, 400);
      }
      partidas = repartir(results, etiqueta === 'pendiente' ? recibido : esperado);
    }
  }
  const diferencia = recibido - esperado;
  if (tipo !== 'terminal' && diferencia > 0) etiqueta = 'de_mas';
  if (tipo === 'transferencia' && diferencia < 0) etiqueta = 'perdido';
  if (['de_mas', 'perdido'].includes(etiqueta) && !nota)
    return json({ error: etiqueta === 'de_mas' ? 'Llegó más de lo que marcaste: marca el corte que falta o escribe de qué es.' : 'Escribe por qué ese dinero ya no va a llegar.' }, 400);

  // Todo en un batch. Un depósito solo entra si lo pendiente de cada corte sigue siendo lo que se leyó: dos personas a la vez no cubren el mismo dinero dos veces.
  // La explicación de la terminal y las transferencias las protege el índice único (el batch se deshace). Las partidas exigen que la revisión sea la de ESTA petición.
  const ahora = new Date().toISOString();
  const lista = JSON.stringify(partidas);
  try {
    const [marca] = await env.DB.batch([
      env.DB.prepare(`insert into banco_revisiones (id, tipo, tienda, fecha, esperado, recibido, diferencia, etiqueta, nota, creado_por, creado_en)
        select ?1, ?2, ?3, ?4, ?5, ?6, ?6 - ?5, ?7, ?8, ?9, ?10 where ?2 != 'deposito' or not exists (
          select 1 from json_each(?11) j left join (${CORTES}) c on c.id = j.value->>'ref'
           where c.id is null or c.destino != 'banco' or c.cobrar - c.cubierto != j.value->>'pendiente')`)
        .bind(id, tipo, tienda, fecha, esperado, recibido, etiqueta, nota, correo, ahora, lista),
      env.DB.prepare(`insert into banco_partidas (revision_id, tipo, ref, importe) select ?1, ?2, j.value->>'ref', j.value->>'importe' from json_each(?3) j
        where (j.value->>'importe' != 0 or ?2 = 'terminal') and exists (select 1 from banco_revisiones where id = ?1 and creado_por = ?4 and creado_en = ?5)`)
        .bind(id, tipo, lista, correo, ahora),
    ]);
    if (marca.meta.changes) return json(await leer(), 201);
  } catch (error) {
    if (!String(error).includes('UNIQUE')) throw error;
  }
  return await repetida() ?? json({ error: OTRA_VEZ }, 409);
}

/** Deshacer: la revisión se queda en el historial con quién la retiró y por qué, y lo que cubría vuelve a quedar pendiente. Repetirlo no cambia nada. */
async function retirar(id: string, request: Request, env: Env, correo: string): Promise<Response> {
  const nota = texto(((await request.json().catch(() => ({}))) as { nota?: unknown }).nota, 300);
  if (!nota) return json({ error: 'Escribe por qué la retiras.' }, 400);
  const [marca] = await env.DB.batch([
    env.DB.prepare('update banco_revisiones set retirada_por = ?, retirada_en = ?, retirada_nota = ? where id = ? and retirada_en is null').bind(correo, new Date().toISOString(), nota, id),
    env.DB.prepare('update banco_partidas set vigente = 0 where revision_id = ?1 and exists (select 1 from banco_revisiones where id = ?1 and retirada_en is not null)').bind(id),
  ]);
  if (marca.meta.changes) return json({ ok: true, id });
  return await env.DB.prepare('select 1 as x from banco_revisiones where id = ?').bind(id).first() ? json({ ok: true, id, ya: true }) : json({ error: 'Esa revisión no existe.' }, 404);
}

const medianoche = (valor: unknown) => fechaValida(valor) ? `${valor}T06:00:00.000Z` : null;   // la de la tienda (UTC-6)

/** A dónde llega lo cobrado con tarjeta en unas cajas desde una fecha. No reescribe lo dicho antes: agrega. No se mueven cortes que ya tienen un depósito registrado. */
async function cambiarDestino(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  const destino = String(cuerpo.destino ?? '');
  const cajas = Array.isArray(cuerpo.cajas) ? [...new Set(cuerpo.cajas.map(String))] : [];
  const desde = medianoche(cuerpo.desde);
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (!['titular', 'banco'].includes(destino)) return json({ error: 'Elige a dónde llega el dinero de la terminal.' }, 400);
  if (!cajas.length || !cajas.every((c) => CAJAS.includes(c))) return json({ error: 'Caja invalida.' }, 400);
  if (!desde) return json({ error: 'Fecha invalida.' }, 400);
  await env.DB.prepare(`insert into tarjeta_destinos (id, caja, destino, desde, creado_por, creado_en)
    select ?1, value, ?3, ?4, ?5, ?6 from json_each(?2) where ?3 = 'banco' or not exists (select 1 from banco_partidas x join cortes c on c.id = x.ref
      where x.tipo = 'deposito' and x.vigente = 1 and c.hasta >= ?4 and c.caja in (select value from json_each(?2)))
    on conflict (id, caja) do nothing`).bind(id, JSON.stringify(cajas), destino, desde, correo, new Date().toISOString()).run();
  const quedo = await env.DB.prepare('select destino, desde from tarjeta_destinos where id = ? limit 1').bind(id).first<{ destino: string; desde: string }>();
  if (!quedo) return json({ error: 'Ya hay depósitos registrados de cortes desde esa fecha: retíralos primero o elige una fecha posterior.' }, 409);
  return json({ id, cajas, ...quedo });
}

async function cambiarDesde(request: Request, env: Env): Promise<Response> {
  const desde = medianoche(((await request.json().catch(() => ({}))) as { desde?: unknown }).desde);
  if (!desde) return json({ error: 'Fecha invalida.' }, 400);
  const r = await env.DB.prepare('update config set valor = ? where clave = ?').bind(desde, CLAVE_DESDE).run();
  return r.meta.changes ? json({ desde }) : SIN_MIGRAR();
}

/** /api/dinero/banco*: lo que no es GET ya pasó por «solo gerencia» en cuentas.ts. */
export async function rutaBanco(request: Request, env: Env, url: URL, correo: string): Promise<Response> {
  const { pathname } = url;
  try {
    if (pathname === '/api/dinero/banco' && request.method === 'GET') return await listar(env, correo);
    if (pathname === '/api/dinero/banco' && request.method === 'POST') return await revisar(request, env, correo);
    if (pathname === '/api/dinero/banco/desde' && request.method === 'PUT') return await cambiarDesde(request, env);
    if (pathname === '/api/dinero/banco/destino' && request.method === 'POST') return await cambiarDestino(request, env, correo);
    const retiro = /^\/api\/dinero\/banco\/([^/]+)\/retirar$/.exec(pathname);
    if (retiro && request.method === 'POST') return await retirar(retiro[1], request, env, correo);
  } catch (error) {
    if (/no such table: (banco_|tarjeta_destinos)/.test(String(error))) return SIN_MIGRAR();
    throw error;
  }
  return json({ error: 'Metodo no permitido.' }, 405);
}
