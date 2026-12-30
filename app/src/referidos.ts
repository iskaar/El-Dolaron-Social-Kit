/**
 * Referidos Dolarones (Issues #489, #597, #631, #1145). Las bases 2026-12-v10 (punto 7) los
 * describen; las reglas son estas:
 *
 * - Todo socio tiene codigo DOL para invitar (#1145).
 * - Quien se une (portal, o alta en la tienda desde #1265) con el codigo de un referente recibe 50 D (30 dias).
 * - Al cobrarle una compra con al menos $150 en dinero, el nuevo y el referente
 *   reciben 25 D cada uno (12 meses, desde la medianoche siguiente).
 * - Cada referente admite hasta 10 personas por mes, hora de la tienda (tambien en SQL:
 *   trigger referidos_tope_mes).
 * - Sin REFERIDOS_ABIERTO='si' el programa esta apagado.
 * - Codigo de familia y amigos (Issue #631): Isaac comparte CODIGO_PILOTO (50 registros, trigger
 *   piloto_tope). Da solo los 50 D al unirse, sin referente ni premio por compra.
 *
 * Centavos enteros como todo el dinero (1 D = 100). Nada aqui usa azar: el codigo
 * sale del numero de socio y los premios los fija la venta, en su mismo batch.
 */

import { disponibleDesde, sumarMeses, lotesDeBono, retirarDeLote, type Retiro } from './dolarones.ts';

export const D_ALTA = 50_00;
export const D_PREMIO = 25_00;
/** Dinero cobrado (total menos Dolarones usados) que libera el premio. */
export const MINIMO_COMPRA = 150_00;
/** Por referente y por mes. Tambien esta en migracion-105-referidos-tope-mensual.sql (trigger referidos_tope_mes). */
export const MAXIMO_REFERIDOS = 10;
/** creado_en cae en el mismo mes de la tienda (UTC-6) que el instante ISO del parametro. Igual que el trigger. */
const MISMO_MES = `strftime('%Y-%m', creado_en, '-6 hours') = strftime('%Y-%m', ?, '-6 hours')`;
// ponytail: un solo codigo fijo; tabla de codigos si algun dia hay otro piloto.
export const CODIGO_PILOTO = 'EDS1026';
/** Tambien esta en migracion-065-piloto-familia.sql (trigger piloto_tope). */
export const MAXIMO_PILOTO = 50;
export const DIAS_ALTA = 30;
export const MESES_PREMIO = 12;

/* ---------- codigo del referente, puro ---------- */

// Sin I ni O para no confundirlas con 1 y 0.
const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const verificador = (digitos: string) =>
  LETRAS[[...digitos].reduce((suma, d, i) => suma + Number(d) * (i + 1), 0) % LETRAS.length];

/** DOL + numero de socio + letra de verificacion. Ej.: socio 42 -> DOL42K. */
export const codigoReferido = (numero: number) => `DOL${numero}${verificador(String(numero))}`;

/** El numero de socio de un codigo bien escrito, o null. Acepta minusculas, espacios y guiones. */
export function numeroDeCodigo(texto: unknown): number | null {
  const m = /^(?:DOL)?(\d{1,7})([A-Z])$/.exec(String(texto ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  return m && m[1][0] !== '0' && verificador(m[1]) === m[2] ? Number(m[1]) : null;
}

/** Apagado de emergencia: quitar REFERIDOS_ABIERTO de wrangler.jsonc y desplegar. */
export const programaActivo = (env: Env) => env.REFERIDOS_ABIERTO === 'si';

/* ---------- D1 ---------- */

type Sentencia = D1PreparedStatement;

/**
 * Registro con codigo, para el mismo batch que crea el socio: la fila de referidos (o del
 * piloto, sin referente) y los 50 D.
 */
export function sentenciasDeAlta(env: Env, p: { nuevoId: string; referenteId: string | null; ahora: Date; autor?: string }): Sentencia[] {
  const iso = p.ahora.toISOString();
  const lote = crypto.randomUUID();
  return [
    p.referenteId
      ? env.DB.prepare(`insert into referidos (nuevo_id, referente_id, estado, creado_en) values (?, ?, 'pendiente', ?)`)
        .bind(p.nuevoId, p.referenteId, iso)
      : env.DB.prepare('insert into piloto_socios (cliente_id, creado_en) values (?, ?)').bind(p.nuevoId, iso),
    env.DB.prepare(`insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
      values (?, ?, 'referido', null, ?, ?, ?, ?, ?)`)
      .bind(lote, p.nuevoId, D_ALTA, D_ALTA, iso, new Date(p.ahora.getTime() + DIAS_ALTA * 86_400_000).toISOString(), iso),
    env.DB.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
      values (?, ?, null, 'alta_referido', ?, ?, ?)`).bind(p.nuevoId, lote, D_ALTA, p.autor ?? 'portal', iso),
  ];
}

export async function pendienteDe(env: Env, nuevoId: string): Promise<string | null> {
  const fila = await env.DB.prepare(`select referente_id from referidos where nuevo_id = ? and estado = 'pendiente'`)
    .bind(nuevoId).first<{ referente_id: string }>();
  return fila?.referente_id ?? null;
}

/**
 * Los 25 + 25 D que libera esta venta, para su MISMO batch. Todo cuelga del primer
 * UPDATE: solo gana una venta, asi que un reintento o dos cajas a la vez no pagan dos veces.
 */
export function sentenciasDeLiberacion(env: Env, p: {
  ventaId: string; nuevoId: string; referenteId: string; autor: string; ahora: Date;
}): Sentencia[] {
  const iso = p.ahora.toISOString();
  const desde = disponibleDesde(p.ahora);
  const vence = sumarMeses(p.ahora, MESES_PREMIO);
  const esta = `exists (select 1 from referidos where nuevo_id = ? and venta_id = ? and estado = 'liberado')`;
  const premio = (clienteId: string, tipo: 'referido' | 'referido_nuevo') => {
    const lote = crypto.randomUUID();
    return [
      env.DB.prepare(`insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
        select ?, ?, 'referido', null, ?, ?, ?, ?, ? where ${esta}`)
        .bind(lote, clienteId, D_PREMIO, D_PREMIO, desde, vence, iso, p.nuevoId, p.ventaId),
      env.DB.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
        select ?, ?, ?, ?, ?, ?, ? where ${esta}`)
        .bind(clienteId, lote, p.ventaId, tipo, D_PREMIO, p.autor, iso, p.nuevoId, p.ventaId),
    ];
  };
  return [
    env.DB.prepare(`update referidos set estado = 'liberado', venta_id = ?, liberado_en = ? where nuevo_id = ? and estado = 'pendiente'`)
      .bind(p.ventaId, iso, p.nuevoId),
    ...premio(p.referenteId, 'referido'),
    ...premio(p.nuevoId, 'referido_nuevo'),
  ];
}

/**
 * Cancelar la venta que libero: los dos lotes se retiran y el referido vuelve a
 * pendiente. Lo que el comprador ya gasto de los suyos va en `falta` (#1214) y se le descuenta. Si quien gasto
 * fue la persona que lo invito, no se le cobra a este cliente ni se le perdona a aquella: `impide` detiene la cancelacion, como antes.
 */
export async function sentenciasDeReversoReferido(env: Env, ventaId: string, autor: string, ahora: string): Promise<Retiro & { impide?: string }> {
  const lotes = await lotesDeBono(env, ventaId, ['referido', 'referido_nuevo'], 'reverso_referido');
  const retiros = lotes.map((l) => ({ ajeno: l.tipo === 'referido', ...retirarDeLote(env, l, l.retira, { ventaId, autor, ahora, tipo: 'reverso_referido' }) }));
  return {
    sentencias: [...retiros.flatMap((r) => r.sentencias),
      env.DB.prepare(`update referidos set estado = 'pendiente', venta_id = null, liberado_en = null where venta_id = ?`).bind(ventaId)],
    falta: retiros.reduce((n, r) => n + r.falta, 0),
    ...(retiros.some((r) => r.ajeno && r.falta > 0) ? { impide: 'Quien invitó a este cliente ya usó los Dolarones que ganó con esta compra. Requiere aclaración presencial antes de cancelar.' } : {}),
  };
}

/** referenteId null: codigo del piloto. */
type Revision = { ok: true; referenteId: string | null } | { ok: false; status: number; error: string };

const lleno: Revision = { ok: false, status: 409, error: 'Ese código ya llegó a su límite de referidos. Quítalo para registrarte sin él.' };

/** El codigo que escribio quien se registra: el de familia y amigos, o el DOL de otro socio que este mes no esta lleno. */
export async function revisarCodigo(env: Env, codigo: unknown, quien: { uid: string; telefono: string }, ahora: Date): Promise<Revision> {
  if (!programaActivo(env)) return { ok: false, status: 400, error: 'Los referidos todavía no están disponibles. Quita el código para registrarte.' };
  if (String(codigo ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '') === CODIGO_PILOTO) {
    const { total } = (await env.DB.prepare('select count(*) as total from piloto_socios').first<{ total: number }>())!;
    return total >= MAXIMO_PILOTO ? lleno : { ok: true, referenteId: null };
  }
  const invalido: Revision = { ok: false, status: 400, error: 'Ese código no es válido. Revísalo o quítalo para registrarte sin él.' };
  const numero = numeroDeCodigo(codigo);
  if (!numero) return invalido;
  const referente = await env.DB.prepare('select id, telefono, auth_uid from clientes where numero = ?')
    .bind(numero).first<{ id: string; telefono: string; auth_uid: string | null }>();
  if (!referente) return invalido;
  if (referente.telefono === quien.telefono || referente.auth_uid === quien.uid)
    return { ok: false, status: 400, error: 'No puedes usar tu propio código.' };
  const { total } = (await env.DB.prepare(`select count(*) as total from referidos where referente_id = ? and ${MISMO_MES}`)
    .bind(referente.id, ahora.toISOString()).first<{ total: number }>())!;
  if (total >= MAXIMO_REFERIDOS) return lleno;
  return { ok: true, referenteId: referente.id };
}

/** Lo que muestra el portal: tu codigo, cuantos llevas (en total y este mes) y como va tu propia invitacion. */
export async function resumenReferidos(env: Env, socio: { id: string; numero: number }) {
  const puede = programaActivo(env);
  const llevas = puede ? await env.DB.prepare(
    `select count(*) as total, coalesce(sum(estado = 'liberado'), 0) as liberados, coalesce(sum(${MISMO_MES}), 0) as este_mes
     from referidos where referente_id = ?`)
    .bind(new Date().toISOString(), socio.id).first<{ total: number; liberados: number; este_mes: number }>() : null;
  const mio = await env.DB.prepare('select estado from referidos where nuevo_id = ?').bind(socio.id).first<{ estado: string }>();
  return {
    habilitado: programaActivo(env), puede_referir: puede,
    codigo: puede ? codigoReferido(socio.numero) : null,
    maximo: MAXIMO_REFERIDOS, este_mes: llevas?.este_mes ?? 0, referidos: llevas?.total ?? 0, liberados: llevas?.liberados ?? 0,
    pendientes: (llevas?.total ?? 0) - (llevas?.liberados ?? 0),
    premio: D_PREMIO, alta: D_ALTA, minimo_compra: MINIMO_COMPRA,
    mi_referido: mio ? { estado: mio.estado } : null,
  };
}
