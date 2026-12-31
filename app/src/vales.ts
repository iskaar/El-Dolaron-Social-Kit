import { cuponAMedias, dolaronesGanados, enFinDeAnio, textoCuponAMedias, FIN_DE_ANIO, tasaDada } from '../public/venta.js';
import { basesListas, codigoAleatorio, disponibleDesde, promocionIniciada, sumarMeses } from './dolarones.ts';
import { verificarPinAprobacion } from './cajeros.ts';
import { leerUsuario, TIENDAS, esTienda } from './cuentas.ts';
import { cajaDe, CajaAjena } from './corte.ts';
import { avisarDueno } from './avisos.ts';
import { delDia, hoyTienda } from './reportes.ts';
import { insertarSolicitud, vencerCupones, aprobarEnLote, yaResuelta, rechazarSolicitud, CUPON_VENCIDO } from './cancelaciones.ts';

const CODIGO = /^DP-[A-Za-z0-9_-]{16}$/;
// ponytail: vale de prueba de 6 digitos (Issue #279), solo en el sandbox; produccion acepta solo DP-.
const CODIGO_PRUEBA = /^\d{6}$/;
export const codigoValeValido = (env: Env, codigo: string) =>
  CODIGO.test(codigo) || (env.AMBIENTE === 'sandbox' && CODIGO_PRUEBA.test(codigo));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const valesAbiertos = (env: Env, ahora = new Date()) => env.VALES_ABIERTOS === 'si' && basesListas(env) && promocionIniciada(env, ahora);
type Vale = { id: string; codigo: string; importe: number; restante: number; disponible_desde: string; vence_en: string; creado_en: string };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' },
});

// ponytail: el código al portador se conserva para reimprimir desde otra caja.
// Sólo APIs del personal autorizado lo exponen, no listas, portal ni logs.
export async function valeDeVenta(env: Env, id: string): Promise<Vale | null> {
  return env.DB.prepare(`select k.id, k.codigo, k.importe, k.restante, k.disponible_desde, k.vence_en, k.creado_en
    from vales_dolarones k join ventas v on v.id = k.venta_id where v.id = ? and v.cancelada = 0`)
    .bind(id).first<Vale>();
}

/** Los vales con que se pago la venta, en el orden en que se gastaron (se pueden juntar varios, Isaac 17/10). */
export async function valesUsadosEnVenta(env: Env, id: string): Promise<Vale[]> {
  return (await env.DB.prepare(`select k.id, k.codigo, k.importe, k.restante, k.disponible_desde, k.vence_en, k.creado_en
    from vales_dolarones k join vales_movimientos m on m.vale_id = k.id
    join ventas v on v.id = m.venta_id where m.venta_id = ? and m.tipo = 'canje' and v.cancelada = 0 order by m.id`)
    .bind(id).all<Vale>()).results;
}

/** Para respuestas: `vales_usados` y, para cajas viejas, `vale_usado` (el primero). */
export async function usadosEnVenta(env: Env, id: string) {
  const vales = await valesUsadosEnVenta(env, id);
  return { vale_usado:vales[0] ?? null, vales_usados:vales };
}

/** Lo que de `ventas.dolarones` (la suma) se pagó con papel: vales y cupones. El resto salió de la cuenta del socio (#927). Se lee de la bitácora. */
export async function papelDeVenta(env: Env, ventaId: string): Promise<number> {
  return (await env.DB.prepare(`select coalesce(-sum(importe), 0) as papel from vales_movimientos where venta_id = ? and tipo = 'canje'`)
    .bind(ventaId).first<{ papel:number }>())?.papel ?? 0;
}

/** ¿Algún vale o cupón pagó parte de este ticket? Entonces solo se cancela completo (no hay reparto parcial entre papel y cuenta). */
export async function pagoConPapel(env: Env, ventaId: string): Promise<boolean> {
  return !!await env.DB.prepare(`select 1 from vales_movimientos where venta_id = ? and tipo = 'canje' limit 1`).bind(ventaId).first();
}

// ponytail: tope de vales por ticket, para que una lista enorme no arme un batch enorme.
export const MAXIMO_VALES = 10;

/** #1339: '' si el vale sirve en esta tienda; si no, qué decirle a quien cobra. */
const fueraDeTienda = (soloTienda: string | null, tienda: string) => !soloTienda || soloTienda === tienda ? ''
  : `Este cupón solo vale en ${esTienda(soloTienda) ? TIENDAS[soloTienda].nombre : soloTienda}: aquí no se puede usar.`;

export async function buscarVale(request: Request, env: Env, tienda: string): Promise<Response> {
  const body = await request.json().then((c) => c ?? {}, () => ({})) as { codigo?: unknown };
  const codigo = String(body.codigo ?? '');
  if (!codigoValeValido(env, codigo)) return json({ error:'Código de vale inválido.' }, 400);
  const ahora = new Date().toISOString();
  const vale = await env.DB.prepare(`select k.restante, k.importe, k.vence_en, k.origen, k.solo_tienda, k.una_compra, v.cliente_id
    from vales_dolarones k
    left join ventas v on v.id = k.venta_id where k.codigo = ? and coalesce(v.cancelada, 0) = 0
    and k.restante > 0 and k.disponible_desde <= ? and k.vence_en > ?`)
    .bind(codigo, ahora, ahora).first<{ restante:number; importe:number; vence_en:string; origen:string; solo_tienda:string | null; una_compra:number; cliente_id:string | null }>();
  if (!vale) return json({ error:'Vale no disponible: aún no liberado, vencido, agotado o cancelado.' }, 403);
  const ajena = fueraDeTienda(vale.solo_tienda, tienda);
  if (ajena) return json({ error:ajena }, 409);
  // Solo informativo para la caja (#758): `completo` = lo mismo que exige reclamarVale para pasarlo a una cuenta.
  const completo = vale.origen === 'compra' && vale.restante === vale.importe && !vale.cliente_id;
  return json({ vale:true, disponible:vale.restante, maximo:vale.restante,
    expira_en:vale.vence_en, regalo_disponible:0, por_liberar:0, origen:vale.origen, completo, una_compra:!!vale.una_compra });
}

export async function reimprimirVale(env: Env, id: string): Promise<Response> {
  if (!UUID.test(id)) return json({ error:'Venta inválida.' }, 400);
  const vale = await valeDeVenta(env, id);
  if (!vale || vale.restante <= 0 || vale.vence_en <= new Date().toISOString())
    return json({ error:'Esta venta no tiene vale con saldo vigente.' }, 404);
  return json(vale);
}

/** Cupón = vale sin compra (`origen` devolucion o manual). El origen sale de D1, nunca del navegador; un código que no existe tampoco pasa. */
async function todosSonCupones(env: Env, codigos: string[]): Promise<boolean> {
  const { results } = await env.DB.prepare(`select origen from vales_dolarones where codigo in (${codigos.map(() => '?').join(',')})`)
    .bind(...codigos).all<{ origen:string }>();
  return results.length === new Set(codigos).size && results.every((k) => k.origen !== 'compra');
}

type Resultado = { ok:true; sentencias:D1PreparedStatement[]; emitido:Vale | null; papel:number }
  | { ok:false; error:string; status:number };

/**
 * Emisión y canje van en el mismo batch que dinero, stock y venta.
 *
 * `dolarones` es el importe TOTAL pagado con Dolarones: papel y cuenta (#927; con socio, el papel son solo cupones). El servidor lo reparte, nunca la caja: el papel va
 * primero (hasta su saldo vigente) y lo que sobre lo paga la cuenta del socio. `papel` es lo que salió de vales y cupones; quien
 * llama paga el resto con `sentenciasDeVenta`. Sin socio todo el importe tiene que salir del papel.
 */
export async function sentenciasVale(env: Env, p: {
  ventaId:string; clienteId:string | null; codigo:unknown; dolarones:number; total:number; autor:string; ahora:Date;
  /** Hora de la venta en la caja; decide si es del 31 de diciembre (#1335). Omitida: `ahora`. */
  hora?:Date;
  /** Tienda de la caja que cobra (#1339). Sin ella no pasa ningún cupón de una sola tienda. */
  tienda?:string;
}): Promise<Resultado> {
  // Sin vales, el importe lo valida sentenciasDeVenta (socio) con su propio aviso: aquí solo se emite.
  // Uno (texto, como siempre) o varios vales juntos (lista). Con socio solo entran cupones (#927): un vale de compra no se junta con una membresía.
  const codigos = (Array.isArray(p.codigo) ? p.codigo : p.codigo ? [p.codigo] : []).map(String);
  const NO_JUNTOS = 'Usa vales o una membresía, no ambos en el mismo ticket.';
  if (codigos.length && (codigos.some((c) => !codigoValeValido(env, c)) || (p.clienteId && !(await todosSonCupones(env, codigos)))))
    return { ok:false, status:400, error:NO_JUNTOS };
  if (new Set(codigos).size !== codigos.length || codigos.length > MAXIMO_VALES)
    return { ok:false, status:400, error:`Cada vale una sola vez, hasta ${MAXIMO_VALES} por ticket.` };
  if (codigos.length && (!Number.isSafeInteger(p.total) || p.total < 0 || !Number.isSafeInteger(p.dolarones) || p.dolarones < 0 || p.dolarones > p.total))
    return { ok:false, status:400, error:'Importe de Dolarones inválido.' };
  const ahora = p.ahora.toISOString();
  const sentencias:D1PreparedStatement[] = [];
  let papel = 0;
  if (codigos.length && p.dolarones > 0) {
    const { results:vales } = await env.DB.prepare(`select k.id, k.restante, k.vence_en, k.solo_tienda, k.una_compra from vales_dolarones k
      left join ventas v on v.id = k.venta_id
      where k.codigo in (${codigos.map(() => '?').join(',')}) and coalesce(v.cancelada, 0) = 0 and k.restante > 0
      and k.disponible_desde <= ? and k.vence_en > ? order by k.una_compra desc, k.vence_en, k.id`)
      .bind(...codigos, ahora, ahora).all<{ id:string; restante:number; vence_en:string; solo_tienda:string | null; una_compra:number }>();
    const saldo = vales.reduce((suma, k) => suma + k.restante, 0);
    if (vales.length !== codigos.length || (!p.clienteId && saldo < p.dolarones))
      return { ok:false, status:409, error:'Vale no disponible o saldo insuficiente. Vuelve a escanearlo.' };
    // Papel primero (bases, punto 8); con socio, lo que el papel no cubre lo paga su cuenta.
    papel = Math.min(p.dolarones, saldo);
    // #1339: el de otra tienda no pasa, y el de una sola compra se gasta completo o no se gasta.
    const ajena = vales.map((k) => fueraDeTienda(k.solo_tienda, p.tienda ?? '')).find(Boolean);
    if (ajena) return { ok:false, status:409, error:ajena };
    const aMedias = cuponAMedias(vales.map((k) => ({ disponible:k.restante, expira_en:k.vence_en, una_compra:!!k.una_compra })), papel);
    if (aMedias) return { ok:false, status:409, error:textoCuponAMedias(aMedias, p.total) };
    // Primero los de una sola compra y luego el que vence antes (bases, punto 8); uno que no hace falta no se toca.
    let falta = papel;
    for (const vale of vales) {
      const usa = Math.min(vale.restante, falta);
      if (usa === 0) break;
      falta -= usa;
      sentencias.push(
        env.DB.prepare(`update vales_dolarones set restante = case
          when disponible_desde <= ? and vence_en > ? and vence_en > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          and coalesce((select cancelada from ventas where id = venta_id), 0) = 0
          and (una_compra = 0 or restante = ?)
          then restante - ? else -1 end where id = ?`).bind(ahora, ahora, usa, usa, vale.id),
        env.DB.prepare(`insert into vales_movimientos (vale_id, venta_id, tipo, importe, autor, creado_en)
          values (?, ?, 'canje', ?, ?, ?)`).bind(vale.id, p.ventaId, -usa, p.autor, ahora),
      );
    }
  }
  let emitido:Vale | null = null;
  const finDeAnio = env.FIN_DE_ANIO === 'si' && enFinDeAnio(p.hora ?? p.ahora);
  const ganados = dolaronesGanados(p.total - p.dolarones, finDeAnio ? FIN_DE_ANIO.tasa : 5);
  if (!p.clienteId && valesAbiertos(env, p.ahora) && ganados > 0) {
    emitido = { id:crypto.randomUUID(), codigo:codigoAleatorio('DP'), importe:ganados, restante:ganados,
      disponible_desde:finDeAnio ? FIN_DE_ANIO.fin : ahora,
      vence_en:finDeAnio ? FIN_DE_ANIO.vence : new Date(p.ahora.getTime() + 30 * 86_400_000).toISOString(), creado_en:ahora };
    sentencias.push(
      env.DB.prepare(`insert into vales_dolarones
        (id, venta_id, codigo, importe, restante, disponible_desde, vence_en, creado_en) values (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(emitido.id, p.ventaId, emitido.codigo, ganados, ganados, emitido.disponible_desde, emitido.vence_en, ahora),
      env.DB.prepare(`insert into vales_movimientos (vale_id, venta_id, tipo, importe, autor, creado_en)
        values (?, ?, 'emision', ?, ?, ?)`).bind(emitido.id, p.ventaId, ganados, p.autor, ahora),
    );
  }
  return { ok:true, sentencias, emitido, papel };
}

/** Retira lo ganado de más; importe original y vencimiento quedan intactos. Un vale ya pasado a una
 * cuenta no se toca: su venta ya es de socio y la ajusta su lote (dolarones.ts, devoluciones.ts). */
export async function retirarVale(env: Env, ventaId:string, autor:string, ahora:string, pagadoRestante = 0): Promise<D1PreparedStatement[]> {
  const vale = await env.DB.prepare(`select k.id, k.importe, k.vence_en,
    coalesce((select -sum(importe) from vales_movimientos where vale_id = k.id and tipo = 'retiro'), 0) as retirado
    from vales_dolarones k where k.venta_id = ? and k.reclamado_por is null`).bind(ventaId)
    .first<{ id:string; importe:number; vence_en:string; retirado:number }>();
  if (!vale) return [];
  const retira = Math.max(0, vale.importe - vale.retirado - dolaronesGanados(pagadoRestante, tasaDada(vale.vence_en, 5)));
  if (retira === 0) return [];
  return [
    // También se comprueba dentro del batch: un canje en otra caja aborta todo.
    env.DB.prepare(`update vales_dolarones set restante = case
      when restante = importe + coalesce((select sum(importe) from vales_movimientos
        where vale_id = vales_dolarones.id and tipo = 'retiro'), 0)
      then restante - ? else -1 end where id = ?`).bind(retira, vale.id),
    env.DB.prepare(`insert into vales_movimientos (vale_id, venta_id, tipo, importe, autor, creado_en)
      values (?, ?, 'retiro', ?, ?, ?)
      on conflict (vale_id, venta_id, tipo) do update set importe = importe + excluded.importe,
        autor = excluded.autor, creado_en = excluded.creado_en`).bind(vale.id, ventaId, -retira, autor, ahora),
  ];
}

/** Lo que de los vales o cupones usados en la venta sigue gastado (canje menos lo ya reasignado), por vale; el que vence al último primero (igual que las cuentas). */
async function papelGastado(env: Env, ventaId: string) {
  const { results } = await env.DB.prepare(`select m.vale_id, -sum(m.importe) as importe
    from vales_movimientos m join vales_dolarones k on k.id = m.vale_id
    where m.venta_id = ? and m.tipo in ('canje', 'reverso_canje') group by m.vale_id having sum(m.importe) < 0
    order by max(k.vence_en) desc, m.vale_id`).bind(ventaId).all<{ vale_id:string; importe:number }>();
  return results;
}

/** Cuánto del papel usado en la venta todavía puede reasignarse en un cupón nuevo (#927). */
export async function papelPorReemitir(env: Env, ventaId: string): Promise<number> {
  return (await papelGastado(env, ventaId)).reduce((suma, v) => suma + v.importe, 0);
}

const SUMA_AL_MOVIMIENTO = `on conflict (vale_id, venta_id, tipo) do update set importe = importe + excluded.importe,
  autor = excluded.autor, creado_en = excluded.creado_en`;

/**
 * Devolución parcial en cupón de un ticket con socio que usó cupones (#927): la parte de la pieza que pagó un cupón viejo NO regresa a ese cupón;
 * se suma 1:1 al cupón nuevo. Aquí solo queda asentado en la bitácora del cupón viejo, sin tocar su `restante`: un `reverso_canje` (lo gastado en
 * este ticket baja) y un `retiro` igual de signo contrario (ese valor ya salió en el cupón nuevo). Así lo canjeado neto de la venta sigue cuadrando
 * con `ventas.dolarones - dolarones_devueltos` y una cancelación completa posterior no lo devuelve dos veces (reponerValesUsados descuenta lo reasignado).
 * Los renglones se suman si hay varias devoluciones (índice único vale, venta y tipo).
 */
export async function sentenciasPapelReemitido(env: Env, ventaId: string, importe: number, autor: string, ahora: string): Promise<D1PreparedStatement[]> {
  const sentencias: D1PreparedStatement[] = [];
  let falta = importe;
  for (const v of await papelGastado(env, ventaId)) {
    if (falta <= 0) break;
    const toma = Math.min(v.importe, falta);
    falta -= toma;
    sentencias.push(
      env.DB.prepare(`insert into vales_movimientos (vale_id, venta_id, tipo, importe, autor, creado_en) values (?, ?, 'reverso_canje', ?, ?, ?) ${SUMA_AL_MOVIMIENTO}`)
        .bind(v.vale_id, ventaId, toma, autor, ahora),
      env.DB.prepare(`insert into vales_movimientos (vale_id, venta_id, tipo, importe, autor, creado_en) values (?, ?, 'retiro', ?, ?, ?) ${SUMA_AL_MOVIMIENTO}`)
        .bind(v.vale_id, ventaId, -toma, autor, ahora),
    );
  }
  if (falta > 0) throw new Error('papel por reasignar mayor que lo gastado');
  return sentencias;
}

/** Cancelar la venta completa: lo gastado en ella regresa al vale o cupón del que salió, con su vencimiento (menos lo ya reasignado a un cupón nuevo). */
export async function reponerValesUsados(env: Env, ventaId:string, autor:string, ahora:string): Promise<D1PreparedStatement[]> {
  return (await papelGastado(env, ventaId)).flatMap((c) => [
    env.DB.prepare('update vales_dolarones set restante = restante + ? where id = ?').bind(c.importe, c.vale_id),
    env.DB.prepare(`insert into vales_movimientos (vale_id, venta_id, tipo, importe, autor, creado_en)
      values (?, ?, 'reverso_canje', ?, ?, ?) ${SUMA_AL_MOVIMIENTO}`).bind(c.vale_id, ventaId, c.importe, autor, ahora),
  ]);
}

// Pasar el vale a la cuenta (Issue #258). Isaac: solo vales completos y vigentes,
// lo abonado sigue las reglas de cuenta y hay un tope por semana.
// ponytail: tope fijo; volverlo variable si Isaac lo cambia seguido.
export const RECLAMOS_POR_SEMANA = 2;
const SEMANA = 7 * 86_400_000;

export async function reclamarVale(env: Env, clienteId: string, codigo: string): Promise<Response> {
  if (!CODIGO.test(codigo)) return json({ error:'Código de vale inválido.' }, 400);
  const ahora = new Date();
  const iso = ahora.toISOString();
  const haceUnaSemana = new Date(ahora.getTime() - SEMANA).toISOString();
  const k = await env.DB.prepare(`select k.id, k.venta_id, k.importe, k.restante, k.vence_en, k.creado_en, k.reclamado_por, k.origen,
      v.total, v.dolarones, v.devuelto, v.cancelada, v.cliente_id
    from vales_dolarones k left join ventas v on v.id = k.venta_id where k.codigo = ?`).bind(codigo).first<{
      id:string; venta_id:string; importe:number; restante:number; vence_en:string; creado_en:string; reclamado_por:string | null;
      origen:string; total:number; dolarones:number; devuelto:number; cancelada:number; cliente_id:string | null }>();
  if (!k) return json({ error:'No encontramos ese vale.' }, 404);
  if (k.origen !== 'compra') return json({ error:'Este es un cupón: se usa directo en la caja, no se pasa a una cuenta.' }, 409);
  if (k.reclamado_por === clienteId) {
    const lote = await env.DB.prepare('select importe, disponible_desde, vence_en from dolarones_lotes where venta_id = ?')
      .bind(k.venta_id).first();
    return json({ ya_estaba:true, ...lote });
  }
  if (k.reclamado_por) return json({ error:'Este vale ya se pasó a otra cuenta.' }, 409);
  if (k.cancelada) return json({ error:'La compra de este vale se canceló.' }, 409);
  if (k.vence_en <= iso) return json({ error:'Este vale ya venció.' }, 409);
  // #731 (Isaac, 26/12/2026): una compra pagada en parte con Dolarones sí se pasa; abajo solo cuenta lo pagado en dinero.
  if (k.restante !== k.importe || k.cliente_id)
    return json({ error:'Solo se puede pasar un vale completo y sin usar.' }, 409);
  const usados = await env.DB.prepare('select count(*) as n from vales_dolarones where reclamado_por = ? and reclamado_en > ?')
    .bind(clienteId, haceUnaSemana).first<{ n:number }>();
  if ((usados?.n ?? 0) >= RECLAMOS_POR_SEMANA)
    return json({ error:`Puedes pasar hasta ${RECLAMOS_POR_SEMANA} vales por semana. Intenta en unos días.` }, 429);

  // Tarifa de socio sobre lo cobrado en dinero; disponible y vencimiento como cuenta, desde la compra.
  const compra = new Date(k.creado_en);
  // Un vale del 31 de diciembre (#1335) ya trae la tasa de fin de año: pasa con los mismos Dolarones y las mismas fechas.
  const importe = dolaronesGanados(k.total - k.dolarones - k.devuelto, tasaDada(k.vence_en, 10));
  const lote = { id:crypto.randomUUID(), ...(k.vence_en === FIN_DE_ANIO.vence ? { disponible_desde:FIN_DE_ANIO.fin, vence_en:k.vence_en }
    : { disponible_desde:disponibleDesde(compra), vence_en:sumarMeses(compra, 12) }) };
  try {
    await env.DB.batch([
      // Todo se vuelve a comprobar aquí (otro teléfono, la caja, el tope): -1 dispara
      // vale_saldo_valido y deshace el batch completo.
      env.DB.prepare(`update vales_dolarones set restante = case
          when restante = importe and reclamado_por is null and vence_en > ?
            and (select cancelada = 0 and cliente_id is null from ventas where id = venta_id)
            and (select count(*) from vales_dolarones where reclamado_por = ? and reclamado_en > ?) < ?
          then 0 else -1 end,
        reclamado_por = ?, reclamado_en = ? where id = ?`)
        .bind(iso, clienteId, haceUnaSemana, RECLAMOS_POR_SEMANA, clienteId, iso, k.id),
      // La venta pasa a ser del socio: recibos, cancelación y devoluciones siguen las reglas de cuenta.
      env.DB.prepare('update ventas set cliente_id = ? where id = ? and cliente_id is null').bind(clienteId, k.venta_id),
      env.DB.prepare(`insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
        values (?, ?, 'compra', ?, ?, ?, ?, ?, ?)`)
        .bind(lote.id, clienteId, k.venta_id, importe, importe, lote.disponible_desde, lote.vence_en, iso),
      env.DB.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
        values (?, ?, ?, 'compra', ?, 'portal-vale', ?)`).bind(clienteId, lote.id, k.venta_id, importe, iso),
    ]);
  } catch (error) {
    if (String(error).includes('saldo de vale invalido') || String(error).includes('UNIQUE'))
      return json({ error:'El vale cambió mientras lo pasábamos. Vuelve a escanearlo.' }, 409);
    throw error;
  }
  return json({ importe, disponible_desde:lote.disponible_desde, vence_en:lote.vence_en }, 201);
}

/* ---------- cupones (Issue #330) ---------- */

export const VIGENCIA_CUPON = 30 * 86_400_000;
/** Lo que se regresa en cupón por cada peso devuelto; lo elige el dueño en /reportes (config `cupon_porcentaje`). */
export async function porcentajeCupon(env: Env): Promise<number> {
  const fila = await env.DB.prepare(`select valor from config where clave = 'cupon_porcentaje'`).first<{ valor:string }>();
  const n = Number(fila?.valor);
  return Number.isInteger(n) && n >= 1 && n <= 200 ? n : 100;
}

export type Cupon = Vale & { origen:'devolucion' | 'manual'; solo_tienda:string | null; una_compra:number };
/** Condiciones de un cupón de la tienda (#1339): dónde vale (null = en todas) y si se gasta completo en una sola compra. */
type Condiciones = { solo_tienda:string | null; una_compra:number };
/** Las que mandó la caja, o null si la tienda no existe. Sin nada, el cupón de siempre. */
function leerCondiciones(cuerpo: Record<string, unknown>): Condiciones | null {
  const tienda = cuerpo.solo_tienda || null;
  return tienda !== null && !esTienda(tienda) ? null : { solo_tienda:tienda, una_compra:cuerpo.una_compra === true ? 1 : 0 };
}
/** «Solo vale en Avenida Salk · se usa completo en una sola compra», para gerencia; '' sin condiciones. */
const textoCondiciones = (c: Condiciones) => [c.solo_tienda && `Solo vale en ${esTienda(c.solo_tienda) ? TIENDAS[c.solo_tienda].nombre : c.solo_tienda}`,
  c.una_compra && 'Se usa completo en una sola compra'].filter(Boolean).join(' · ');

/** Un cupón nuevo: un vale sin compra, disponible ya y por 30 días. Su `id` lo pone quien lo pide (reenviar no duplica). */
export function nuevoCupon(env: Env, p: {
  id:string; origen:'devolucion' | 'manual'; importe:number; ahora:Date; ventaOrigen?:string; motivo:string; autor:string; aprobadoPor?:string; condiciones?:Condiciones;
}): { cupon:Cupon; sentencia:D1PreparedStatement } {
  const creado = p.ahora.toISOString();
  const cupon:Cupon = { id:p.id, codigo:codigoAleatorio('DP'), importe:p.importe, restante:p.importe, disponible_desde:creado,
    vence_en:new Date(p.ahora.getTime() + VIGENCIA_CUPON).toISOString(), creado_en:creado, origen:p.origen,
    solo_tienda:p.condiciones?.solo_tienda ?? null, una_compra:p.condiciones?.una_compra ?? 0 };
  return { cupon, sentencia:env.DB.prepare(`insert into vales_dolarones (id, venta_id, codigo, importe, restante, disponible_desde,
      vence_en, creado_en, origen, venta_origen, motivo, autor, aprobado_por, solo_tienda, una_compra) values (?, null, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(cupon.id, cupon.codigo, cupon.importe, cupon.importe, creado, cupon.vence_en, creado, p.origen,
      p.ventaOrigen ?? null, p.motivo, p.autor, p.aprobadoPor ?? null, cupon.solo_tienda, cupon.una_compra) };
}

export const leerCupon = (env: Env, id: string) => env.DB.prepare(`select id, codigo, importe, restante, disponible_desde,
  vence_en, creado_en, origen, solo_tienda, una_compra from vales_dolarones where id = ? and origen != 'compra'`).bind(id).first<Cupon>();

const MAXIMO_CUPON = 1_000_000;   // ponytail: $10,000 por cupón manual; subirlo si Isaac lo pide

/**
 * Cupón de monto libre (cortesía, aclaración): la caja lo pide a gerencia con `solicitar` (#1241, resolverCupon), o lo emite
 * ahí mismo con el PIN de un dueño, o sin PIN si quien cobra es dueño. `id` de la caja: un reenvío no emite dos; ya emitido, basta el `id` para reimprimirlo.
 */
export async function emitirCuponManual(request: Request, env: Env, correo: string, tienda = '', ctx?: ExecutionContext): Promise<Response> {
  const cuerpo = await request.json().then((c) => c ?? {}, () => ({})) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  if (!UUID.test(id)) return json({ error:'Identificador inválido.' }, 400);
  const emitido = await leerCupon(env, id);
  if (emitido) return json({ cupon:emitido, duplicada:true });
  const importe = Number(cuerpo.importe);
  if (!Number.isInteger(importe) || importe < 100 || importe > MAXIMO_CUPON)
    return json({ error:'El cupón va de 1 a 10,000 Dolarones.' }, 400);
  const motivo = String(cuerpo.motivo ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!motivo) return json({ error:'Escribe el motivo del cupón.' }, 400);
  const condiciones = leerCondiciones(cuerpo);
  if (!condiciones) return json({ error:'Elige en qué tienda vale el cupón.' }, 400);
  // Ya pedido a gerencia con este id: no se emite por otro camino (quien quiera usar el PIN, primero lo quita).
  const pedido = await env.DB.prepare('select estado from solicitudes where id = ?').bind(id).first<{ estado:string }>();
  if (pedido) return pedido.estado === 'pendiente' ? json({ pendiente:true, solicitud_id:id }, 202)
    : json({ error:`Esa solicitud ya estaba ${pedido.estado}: vuelve a pedir el cupón.` }, 409);

  let aprobo = correo;
  const usuario = await leerUsuario(env, correo);
  if (!usuario?.roles.includes('dueno')) {
    if (cuerpo.solicitar === true) return await solicitarCupon(request, env, ctx, { id, importe, motivo, condiciones, correo, nombre:usuario?.nombre ?? '', caja:cuerpo.caja, tienda });
    aprobo = String(cuerpo.aprobador ?? '').trim().toLowerCase();
    // #1161 (CAJA-03): fallos por aprobador y por caja (#837), aparte del acceso: equivocarse aquí no bloquea el PIN del dueño en todas las cajas.
    const caja = await cajaDe(env, correo, cuerpo.caja, tienda).catch(() => '');
    const verificado = await verificarPinAprobacion(env, aprobo, String(cuerpo.pin ?? ''), caja, (roles) => roles.includes('dueno'), tienda);
    if ('error' in verificado) return json({ error:verificado.error }, verificado.status);
  }
  const { cupon, sentencia } = nuevoCupon(env, { id, origen:'manual', importe, ahora:new Date(), motivo, autor:correo, aprobadoPor:aprobo, condiciones });
  try { await sentencia.run(); }
  catch (error) {
    const ya = await leerCupon(env, id);
    if (ya) return json({ cupon:ya, duplicada:true });
    throw error;
  }
  return json({ cupon }, 201);
}

/** El cupón queda pendiente en `solicitudes` (tipo `cupon`, con el id del cupón) y se avisa a gerencia. No se emite nada hasta que lo aprueben. */
async function solicitarCupon(request: Request, env: Env, ctx: ExecutionContext | undefined, p: {
  id:string; importe:number; motivo:string; condiciones:Condiciones; correo:string; nombre:string; caja:unknown; tienda:string;
}): Promise<Response> {
  let caja = '';
  try { caja = await cajaDe(env, p.correo, p.caja, p.tienda); } catch (error) { if (!(error instanceof CajaAjena)) throw error; }
  // El cupón aprobado sale en la caja que lo pidió: sin caja no saldría en ninguna.
  if (!caja) return json({ error:'Elige arriba qué caja es esta computadora.' }, 400);
  try {
    await insertarSolicitud(env, p.id, p.correo, p.nombre, p.motivo, { importe:p.importe, ...p.condiciones, caja, tienda:p.tienda, via:'remoto' },
      new Date().toISOString(), null, 'cupon').run();
  } catch (error) {
    if (!String(error).includes('UNIQUE')) throw error;
    return json({ pendiente:true, solicitud_id:p.id }, 202);   // doble clic: ya quedó pedido
  }
  avisarDueno(env, ctx, request, `Cupón por aprobar: ${p.importe / 100} D`,
    `${p.nombre || p.correo} pide un cupón de ${p.importe / 100} Dolarones.\nMotivo: ${p.motivo}`
    + (textoCondiciones(p.condiciones) ? `\n${textoCondiciones(p.condiciones)}.` : '')
    + `\nTienda: ${esTienda(p.tienda) ? TIENDAS[p.tienda].nombre : p.tienda} · ${caja}`);
  return json({ pendiente:true, solicitud_id:p.id }, 202);
}

/** Gerencia aprueba o rechaza un cupón pedido (la llama resolverSolicitud). La aprobación y el cupón van en un solo lote; sus 30 días cuentan desde aquí. */
export async function resolverCupon(env: Env, id: string, aprobar: boolean, dueno: string): Promise<Response> {
  const s = await env.DB.prepare('select correo, justificacion, datos, creado_en from solicitudes where id = ?').bind(id)
    .first<{ correo:string; justificacion:string; datos:string; creado_en:string }>();
  if (!s) return json({ error:'La solicitud no existe.' }, 404);
  const otra = () => json({ error:'Otra persona ya la resolvió.' }, 409);
  if (!aprobar) return await rechazarSolicitud(env, id, dueno, null) ? json({ id, estado:'rechazada' }) : otra();
  if (s.creado_en < delDia(hoyTienda())[0]) {
    await rechazarSolicitud(env, id, 'vencida', CUPON_VENCIDO);
    return json({ error:CUPON_VENCIDO }, 409);
  }
  const ahora = new Date();
  // Una solicitud de antes de #1339 no trae condiciones: sale el cupón de siempre.
  const { importe, solo_tienda = null, una_compra = 0 } = JSON.parse(s.datos) as { importe:number } & Partial<Condiciones>;
  const { sentencia } = nuevoCupon(env, { id, origen:'manual', importe, ahora, motivo:s.justificacion, autor:s.correo, aprobadoPor:dueno,
    condiciones:{ solo_tienda, una_compra } });
  try { await env.DB.batch([aprobarEnLote(env, id, dueno, ahora.toISOString()), sentencia]); }
  catch (error) { if (yaResuelta(error)) return otra(); throw error; }
  return json({ id, estado:'aprobada' });
}

/** Para /avisos y /cuentas: los cupones de monto libre que esperan a gerencia. Los de una devolución van con las devoluciones (listarCancelaciones). */
export async function listarCupones(env: Env): Promise<Response> {
  await vencerCupones(env);
  const { results } = await env.DB.prepare(
    `select id, correo, nombre, justificacion as motivo, creado_en, json_extract(datos, '$.importe') as importe,
       json_extract(datos, '$.caja') as caja, json_extract(datos, '$.tienda') as tienda,
       json_extract(datos, '$.solo_tienda') as solo_tienda, coalesce(json_extract(datos, '$.una_compra'), 0) as una_compra
     from solicitudes where tipo = 'cupon' and estado = 'pendiente' order by creado_en`,
  ).all<{ tienda:string } & Condiciones>();
  return json(results.map((f) => ({ ...f, tienda_nombre:esTienda(f.tienda) ? TIENDAS[f.tienda].nombre : '', condiciones:textoCondiciones(f) })));
}
