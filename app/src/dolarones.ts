/**
 * Dolarones v1 (Issue #81): socios, saldo por lotes y lo que una venta o una
 * cancelacion le hacen a ese saldo. Reglas en docs/RECOMPENSAS-DOLARONES.md.
 *
 * Centavos enteros, como el resto del dinero: 1 D = 100. El saldo no se guarda
 * en una columna: es la suma de `restante` de los lotes vigentes, y cada lote
 * solo baja dentro del mismo batch que registra la venta.
 */

import { dolaronesGanados, MINIMO_REGALO } from '../public/venta.js';
import { MINIMO_COMPRA, D_PREMIO, D_ALTA, pendienteDe, sentenciasDeLiberacion, programaActivo, revisarCodigo, sentenciasDeAlta, codigoReferido } from './referidos.ts';
import { TIENDAS, esTienda } from './cuentas.ts';
import { registrarConsentimiento } from './bienvenida-whatsapp.ts';

// America/Mexico_City no tiene horario de verano desde 2022: siempre UTC-6.
const MX = -6 * 3_600_000;
export const INTENTOS_PIN = 5;
export const BLOQUEO_PIN = 15 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ---------- reglas, puras para probarlas sin D1 ---------- */

const MESES_COMPRA = 12;

/** Lo ganado en una compra se usa desde la medianoche siguiente, hora de la tienda. */
export function disponibleDesde(ahora: Date): string {
  const local = new Date(ahora.getTime() + MX);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1) - MX).toISOString();
}

/** Misma fecha y hora local N meses despues; si ese dia no existe, el ultimo del mes. */
export function sumarMeses(ahora: Date, meses: number): string {
  const local = new Date(ahora.getTime() + MX);
  const anio = local.getUTCFullYear();
  const mes = local.getUTCMonth() + meses;
  const ultimo = new Date(Date.UTC(anio, mes + 1, 0)).getUTCDate();
  const destino = Date.UTC(anio, mes, Math.min(local.getUTCDate(), ultimo),
    local.getUTCHours(), local.getUTCMinutes(), local.getUTCSeconds(), local.getUTCMilliseconds());
  return new Date(destino - MX).toISOString();
}

export interface Lote {
  id: string;
  origen: string;
  restante: number;
  disponible_desde: string;
  vence_en: string;
}

/**
 * De que lotes sale un canje: primero el que vence antes. null si no alcanza.
 * Es solo la propuesta: el UPDATE vuelve a comprobar saldo y vigencia.
 */
export function repartir(lotes: Lote[], importe: number, ahora: string, total: number): { id: string; importe: number }[] | null {
  const usables = lotes
    .filter((l) => l.restante > 0 && l.disponible_desde <= ahora && l.vence_en > ahora)
    .filter((l) => l.origen === 'compra' || l.origen === 'referido' || l.origen === 'promo' || l.origen === 'reinauguracion' || l.origen === 'reto' || l.origen === 'devolucion' || (l.origen === 'regalo' && total >= MINIMO_REGALO))
    .sort((a, b) => a.vence_en.localeCompare(b.vence_en) || a.id.localeCompare(b.id));
  const reparto: { id: string; importe: number }[] = [];
  let falta = importe;
  for (const lote of usables) {
    if (falta === 0) break;
    const toma = Math.min(lote.restante, falta);
    reparto.push({ id: lote.id, importe: toma });
    falta -= toma;
  }
  return falta > 0 ? null : reparto;
}

/* ---------- promo de noviembre (Issue #684), reglas puras ---------- */

/** Cada $3,000 en dinero pagado durante el periodo dan 300 D de bono, sin tope. Centavos. */
export const PROMO_META = 300_000;
export const PROMO_BONO = 30_000;

export interface PromoMeta { inicio: string; fin: string; vence: string }

/**
 * Periodo y vigencia del bono, de PROMO_META_INICIO / _FIN / _VENCE (ISO, UTC). Con cualquiera
 * ausente o mal formada, o un periodo vacio, la promo esta apagada y nada cambia. Se normalizan
 * a toISOString() porque se comparan como texto contra `creado_en`.
 */
export function promoMeta(env: Env): PromoMeta | null {
  const crudo = [env.PROMO_META_INICIO, env.PROMO_META_FIN, env.PROMO_META_VENCE];
  if (!crudo.every((v) => !!v && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v) && Number.isFinite(Date.parse(v)))) return null;
  const [inicio, fin, vence] = crudo.map((v) => new Date(v!).toISOString());
  return inicio < fin ? { inicio, fin, vence } : null;
}

/** El instante cae en el periodo: inicio incluido, fin excluido. */
export const enPeriodoDePromo = (meta: PromoMeta, instante: Date) => {
  const iso = instante.toISOString();
  return iso >= meta.inicio && iso < meta.fin;
};

/**
 * Bonos nuevos que gana una venta: los multiplos de `meta` que el acumulado alcanza al sumar
 * `dineroVenta` y que todavia no se han pagado. `otorgados` (bonos vigentes del socio en el
 * periodo) vale por omision lo que el acumulado ya tenia, que es el caso normal. Contarlos
 * aparte cubre dos casos: encender la promo despues del 1/11 (el rezago se paga en la primera
 * venta) y una devolucion que bajo el acumulado (no se vuelve a pagar el mismo bloque).
 */
export function bonosDeMeta(acumuladoAntes: number, dineroVenta: number, meta = PROMO_META,
  otorgados = Math.floor(acumuladoAntes / meta)): number {
  return Math.max(0, Math.floor((acumuladoAntes + Math.max(0, dineroVenta)) / meta) - otorgados);
}

/* ---------- bono de reinauguracion (Issue #1069), reglas puras ---------- */

export interface Reinauguracion {
  inicio: string; fin: string; vence: string;
  /** Dinero pagado minimo en UN ticket, centavos. */
  minimo: number;
  /** Bonos que da cada tienda participante. */
  cupo: number;
  /** tienda -> centavos de D del bono (15000 = 150 D). */
  tiendas: Record<string, number>;
}

const FECHA_ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
const ENTERO_POSITIVO = /^[1-9]\d{0,9}$/;

/**
 * Configuracion del bono, de REINAUG_INICIO / _FIN / _VENCE (ISO, UTC), REINAUG_MINIMO (centavos),
 * REINAUG_CUPO (bonos por tienda) y REINAUG_TIENDAS ("salk:15000,romero:15000": tienda:centavos de D).
 * Con cualquiera ausente o mal formada (fechas ilegibles, inicio >= fin, vencimiento antes del fin, enteros que no son
 * positivos, tienda repetida) la promo esta apagada y nada cambia. La clave de tienda se compara tal cual con `ventas.tienda`.
 */
export function reinauguracion(env: Env): Reinauguracion | null {
  const fechas = [env.REINAUG_INICIO, env.REINAUG_FIN, env.REINAUG_VENCE];
  if (!fechas.every((v) => !!v && FECHA_ISO.test(v) && Number.isFinite(Date.parse(v)))) return null;
  const [inicio, fin, vence] = fechas.map((v) => new Date(v!).toISOString());
  if (!(inicio < fin && fin < vence)) return null;
  const minimo = String(env.REINAUG_MINIMO ?? ''), cupo = String(env.REINAUG_CUPO ?? '');
  if (!ENTERO_POSITIVO.test(minimo) || !ENTERO_POSITIVO.test(cupo)) return null;
  const tiendas: Record<string, number> = {};
  for (const par of String(env.REINAUG_TIENDAS ?? '').split(',')) {
    const m = /^\s*([a-z][a-z0-9_]*)\s*:\s*([1-9]\d{0,9})\s*$/.exec(par);
    if (!m || Object.hasOwn(tiendas, m[1])) return null;
    tiendas[m[1]] = Number(m[2]);
  }
  return { inicio, fin, vence, minimo: Number(minimo), cupo: Number(cupo), tiendas };
}

export const hex = (bytes: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** PIN de CAJEROS; ya no se usa para socios. PBKDF2-SHA256, 100,000 vueltas. */
export async function hashPin(pin: string, salHex: string): Promise<string> {
  const llave = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const sal = Uint8Array.from(salHex.match(/../g)!.map((h) => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: 100_000 }, llave, 256));
}

/* ---------- D1 ---------- */

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

const texto = (valor: unknown, max: number) => String(valor ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export const basesListas = (env: Env) => !!env.BASES_APROBADAS_VERSION &&
  !env.BASES_APROBADAS_VERSION.startsWith('borrador') && !!env.PORTAL_BASES_TEXTO?.trim() &&
  !!env.PORTAL_AVISO_TEXTO?.trim() &&
  // Un dato sin llenar ({{RFC}}) nunca llega al cliente: el portal sigue cerrado.
  !`${env.PORTAL_BASES_TEXTO}${env.PORTAL_AVISO_TEXTO}`.includes('{{');

/** La hora fiable de aceptación de la venta decide si ya inició la promoción. */
export function promocionIniciada(env: Env, ahora: Date): boolean {
  const inicio = env.PROMOCION_INICIO;
  return !!inicio && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(inicio) &&
    Number.isFinite(Date.parse(inicio)) && ahora.getTime() >= Date.parse(inicio);
}

export async function saldo(env: Env, clienteId: string, ahora: string): Promise<{ disponible: number; por_liberar: number; regalo_disponible: number }> {
  const fila = await env.DB.prepare(
    `select coalesce(sum(case when disponible_desde <= ? then restante end), 0) as disponible,
            coalesce(sum(case when disponible_desde > ? then restante end), 0) as por_liberar,
            coalesce(sum(case when disponible_desde <= ? and origen = 'regalo' then restante end), 0) as regalo_disponible
     from dolarones_lotes where cliente_id = ? and vence_en > ?`,
  )
    .bind(ahora, ahora, ahora, clienteId, ahora)
    .first<{ disponible: number; por_liberar: number; regalo_disponible: number }>();
  return { disponible: fila?.disponible ?? 0, por_liberar: fila?.por_liberar ?? 0, regalo_disponible: fila?.regalo_disponible ?? 0 };
}

export interface FilaCliente {
  id: string;
  numero: number;
  nombre: string;
  telefono: string;
}

export async function socioConSaldo(env: Env, cliente: FilaCliente) {
  return { ...cliente, ...(await saldo(env, cliente.id, new Date().toISOString())) };
}

/**
 * #1147: el grupo de WhatsApp de la sucursal donde se registra, para la bienvenida. Enlace medible del sitio (#1044, origen `alta`):
 * cuenta el clic y redirige al grupo de esa tienda; la lista de grupos vive solo en site/src/grupos.mjs. Sin tienda (computadora
 * de caja sin asignar) no hay grupo y la bienvenida sale sin él.
 */
export const grupoDeAlta = (tienda: string) =>
  esTienda(tienda) ? { tienda, nombre: TIENDAS[tienda].nombre, url: `https://eldolaron.com/g/${tienda}/alta` } : null;

/**
 * #1265: el alta de la tienda acepta y muestra códigos de referido con el programa abierto y la promoción iniciada, como el portal.
 * Además pide REFERIDOS_EN_TIENDA='si', el interruptor propio de la tienda (bases v14, punto 7).
 */
export const referidosEnCaja = (env: Env) => env.REFERIDOS_EN_TIENDA === 'si' && programaActivo(env) && promocionIniciada(env, new Date());

/** Lo que la bienvenida dice del código del socio nuevo; null con el programa cerrado. */
const invitacionDe = (env: Env, numero: number) => referidosEnCaja(env)
  ? { codigo: codigoReferido(numero), alta: D_ALTA, premio: D_PREMIO, minimo_compra: MINIMO_COMPRA } : null;

/**
 * Alta en la tienda, por alguien con sesion en la caja. Reintentar con el mismo id devuelve el mismo socio.
 * `tienda` es la de la cuenta de Access (tiendaDe), nunca la del navegador: solo decide el grupo de la bienvenida.
 */
export async function registrarSocio(request: Request, env: Env, autor: string, tienda = ''): Promise<Response> {
  const cuerpo = (await request.json().then((c) => c ?? {}, () => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  const nombre = texto(cuerpo.nombre, 80);
  const telefono = String(cuerpo.telefono ?? '').replace(/\D/g, '');
  const correo = texto(cuerpo.correo, 200).toLowerCase();

  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (nombre.length < 2) return json({ error: 'Escribe el nombre del cliente.' }, 400);
  if (telefono.length !== 10) return json({ error: 'El telefono debe tener 10 digitos.' }, 400);
  if (correo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return json({ error: 'Correo invalido.' }, 400);
  if (cuerpo.acepta_bases !== true) return json({ error: 'El cliente tiene que aceptar las bases y el aviso de privacidad.' }, 400);
  if (cuerpo.declara_mayor_edad !== true) return json({ error: 'El cliente debe declarar que es mayor de 18 años.' }, 400);
  if (!basesListas(env))
    return json({ error: 'Altas cerradas hasta aprobar las bases y el aviso.' }, 503);

  const leer = (campo: 'id' | 'telefono', valor: string) =>
    env.DB.prepare(`select id, numero, nombre, telefono from clientes where ${campo} = ?`).bind(valor).first<FilaCliente>();

  const previo = await leer('id', id);
  // Reintento del alta (la respuesta se perdió): quien la hizo recupera su prueba de llegada mientras siga vigente.
  const grupo = grupoDeAlta(tienda);
  // #1150: el cliente aceptó la bienvenida automática por WhatsApp; null = no aceptó, no está configurada o falta la migración 106.
  const conBienvenida = (clienteId: string) =>
    cuerpo.acepta_whatsapp === true && grupo ? registrarConsentimiento(env, clienteId, tienda, autor) : Promise.resolve(null);
  const reintento = async (socio: FilaCliente) => json({ ...await socioConSaldo(env, socio), invitacion: invitacionDe(env, socio.numero),
    prueba_llegada: await emitirPruebaAlta(env, id, autor, new Date()),
    llegada_pendiente: await llegadaPendiente(env, id), grupo, bienvenida: await conBienvenida(socio.id) });
  if (previo) return reintento(previo);
  const mismoTelefono = await leer('telefono', telefono);
  if (mismoTelefono) return json({ error: `Ese telefono ya es el socio #${mismoTelefono.numero}.` }, 409);

  const ahora = new Date();
  const ahoraIso = ahora.toISOString();
  // #1265: mismo código y mismas reglas que el portal (revisarCodigo). Rechazado: no se crea nada y la cajera puede quitarlo.
  // La tienda no tiene sesión SMS: uid vacío; el código propio lo corta el teléfono.
  const codigo = String(cuerpo.referido_codigo ?? '').trim();
  let referido: { referenteId: string | null } | null = null;
  if (codigo) {
    if (!referidosEnCaja(env)) return json({ error: 'Los referidos todavía no están disponibles. Quita el código para registrarte.' }, 400);
    const revision = await revisarCodigo(env, codigo, { uid: '', telefono }, ahora);
    if (!revision.ok) return json({ error: revision.error }, revision.status);
    referido = revision;
  }
  // El alta presencial no acredita una llegada ni asigna un premio. #109
  // exige que personal registre la llegada con la ruta dedicada.
  try {
    // Con código, socio + referido + 50 D van juntos: si el tope se llenó entre tanto, no queda nada a medias.
    await env.DB.batch([env.DB.prepare(
        `insert into clientes (id, numero, nombre, telefono, correo, bases_version, bases_aceptadas_en, registrado_por, creado_en)
         select ?, coalesce(max(numero), 0) + 1, ?, ?, ?, ?, ?, ?, ? from clientes`,
      ).bind(id, nombre, telefono, correo, env.BASES_APROBADAS_VERSION, ahoraIso, autor, ahoraIso),
      ...(referido ? sentenciasDeAlta(env, { nuevoId: id, referenteId: referido.referenteId, ahora, autor }) : [])]);
  } catch (error) {
    // La otra petición del mismo alta ganó la carrera: es un reintento, sin segundo premio.
    const ganado = await leer('id', id);
    if (ganado) return reintento(ganado);
    if (String(error).includes('clientes.telefono')) return json({ error: 'Ese telefono ya es socio.' }, 409);
    if (/tope de referidos|tope del piloto/.test(String(error)))
      return json({ error: 'Ese código ya llegó a su límite de referidos. Quítalo para registrarte sin él.' }, 409);
    throw error;
  }

  const socio = (await leer('id', id))!;
  return json({ ...(await socioConSaldo(env, socio)), regalo: 0, regalo_vence: null,
    referido_otorgado: referido ? D_ALTA : 0, invitacion: invitacionDe(env, socio.numero),
    prueba_llegada: await emitirPruebaAlta(env, id, autor, ahora), llegada_pendiente: await llegadaPendiente(env, id), grupo, bienvenida: await conBienvenida(id) }, 201);
}

const VIGENCIA_PRUEBA_ALTA = 30 * 60_000;

/**
 * #844: prueba de un solo uso para acreditar la llegada del socio que ESTA sesión de caja acaba de crear, sin el código del portal.
 * Solo existe si el socio lo registró `autor` hace menos de 30 minutos y la prueba anterior no se usó; reemitirla (reintento del alta) invalida la anterior.
 * Se guarda el hash; la legible solo viaja en esta respuesta. Devuelve null si no corresponde emitirla.
 */
async function emitirPruebaAlta(env: Env, clienteId: string, autor: string, ahora: Date): Promise<string | null> {
  const prueba = codigoAleatorio('DA');
  // El vencimiento sale del alta (creado_en + 30 min), no de la emisión: reintentar el alta no alarga la vida de la prueba.
  // Sin la migración 083 (tabla ausente) o ante cualquier fallo, el alta sigue y la llegada se acredita con el código del portal.
  try {
    const { meta } = await env.DB.prepare(`insert into pruebas_alta (cliente_id, token_hash, autor, creado_en, expira_en)
      select id, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', creado_en, '+30 minutes') from clientes
      where id = ? and registrado_por = ? and creado_en > ?
      on conflict (cliente_id) do update set token_hash = excluded.token_hash, creado_en = excluded.creado_en,
        expira_en = excluded.expira_en where pruebas_alta.usada_en = '' and pruebas_alta.autor = excluded.autor`)
      .bind(await hashPrueba(prueba), autor, ahora.toISOString(), clienteId, autor,
        new Date(ahora.getTime() - VIGENCIA_PRUEBA_ALTA).toISOString()).run();
    return meta.changes ? prueba : null;
  } catch { return null; }
}

export async function hashPrueba(prueba: unknown): Promise<string> {
  const texto = String(prueba ?? '');
  return /^DA-[A-Za-z0-9_-]{16}$/.test(texto)
    ? hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto))) : '';
}

/**
 * Socio dueño de una prueba de alta vigente y emitida a `autor`; `usada` si esa misma sesión ya la gastó (reintento tras una respuesta perdida).
 * undefined si no tiene la forma, null si no vale (vencida, de otra sesión o desconocida). No la consume.
 */
export async function socioDePrueba(env: Env, prueba: unknown, autor: string): Promise<{ id: string; usada: boolean } | null | undefined> {
  const hash = await hashPrueba(prueba);
  if (!hash) return undefined;
  const fila = await env.DB.prepare(`select cliente_id, usada_en from pruebas_alta where token_hash = ? and expira_en > ? and autor = ?`)
    .bind(hash, new Date().toISOString(), autor).first<{ cliente_id: string; usada_en: string }>();
  return fila ? { id: fila.cliente_id, usada: fila.usada_en !== '' } : null;
}

/** Consume la prueba tras acreditar; la condición va en la sentencia: solo la primera la gasta. */
export async function consumirPrueba(env: Env, prueba: unknown, autor: string): Promise<void> {
  await env.DB.prepare(`update pruebas_alta set usada_en = ? where token_hash = ? and usada_en = '' and autor = ?`)
    .bind(new Date().toISOString(), await hashPrueba(prueba), autor).run();
}

/** La caja busca por telefono (10 digitos) o por numero de socio. */
export async function buscarSocio(url: URL, env: Env): Promise<Response> {
  const crudo = url.searchParams.get('q') ?? '';
  // Unas letras (un código DV-… viejo, un nombre) no son un número de socio: sin esto cargaba al socio de sus dígitos.
  const q = /[a-z]/i.test(crudo) ? '' : crudo.replace(/\D/g, '');
  if (!q) return json({ error: 'Escribe el telefono o el numero de socio.' }, 400);
  const cliente = await env.DB.prepare(
    `select id, numero, nombre, telefono from clientes where ${q.length === 10 ? 'telefono' : 'numero'} = ?`,
  )
    .bind(q.length === 10 ? q : Number(q))
    .first<FilaCliente>();
  if (!cliente) return json({ error: 'No hay socio con ese telefono o numero.' }, 404);
  return json(await socioConSaldo(env, cliente));
}

type Resultado = { ok: true; sentencias: D1PreparedStatement[]; ganados: number; referido?: number; bono_promo?: number; bono_reinauguracion?: number } | { ok: false; status: number; error: string };

/**
 * Lo que una venta le hace al saldo, como sentencias para el MISMO batch que
 * inserta la venta: o todo o nada. La autorización se consume en ese batch.
 *
 * `dolarones` es lo que paga la CUENTA del socio. `papel` (#927) es lo que ya pagaron vales y cupones impresos
 * (los resuelve sentenciasVale en el mismo batch): no sale de la cuenta ni necesita su código, pero tampoco cuenta
 * como dinero para lo ganado, la promo ni los referidos.
 */
export async function sentenciasDeVenta(env: Env, p: {
  ventaId: string; clienteId: string | null; dolarones: number; codigo: string;
  total: number; autor: string; ahora: Date; papel?: number;
  /** Hora de la venta en la caja (`creado_en`); decide si cae en el periodo de la promo. Omitida: `ahora`. */
  hora?: Date;
  /** Tienda de la cuenta que cobra (nunca del navegador); decide el bono de reinauguracion (#1069). Omitida: Soledad, como `ventas.tienda`. */
  tienda?: string;
}): Promise<Resultado> {
  const papel = p.papel ?? 0;
  if (!Number.isSafeInteger(p.dolarones) || p.dolarones < 0 || !Number.isSafeInteger(papel) || papel < 0 || p.dolarones + papel > p.total) {
    return { ok: false, status: 400, error: 'Importe de Dolarones invalido.' };
  }
  if (!p.clienteId) {
    return p.dolarones > 0 ? { ok: false, status: 400, error: 'Para pagar con Dolarones hace falta el socio.' } : { ok: true, sentencias: [], ganados: 0 };
  }
  const cliente = await env.DB.prepare('select id from clientes where id = ?')
    .bind(p.clienteId)
    .first<{ id: string }>();
  if (!cliente) return { ok: false, status: 400, error: 'El socio no existe.' };

  const ahoraIso = p.ahora.toISOString();
  const sentencias: D1PreparedStatement[] = [];

  if (p.dolarones > 0) {
    // #1137: el código que le llegó por WhatsApp (DW-######) es del socio que la caja buscó; su huella lleva el id del socio.
    const porWhatsapp = esCodigoWhatsapp(p.codigo);
    const tokenHash = porWhatsapp ? await hashCodigoWhatsapp(cliente.id, p.codigo) : await hashCodigo(p.codigo);
    if (!tokenHash) return { ok: false, status: 403, error: 'Escanea un código vigente autorizado por el cliente.' };
    const autorizado = porWhatsapp
      ? await env.DB.prepare(`select 1 from codigos_cliente k
        where k.cliente_id = ? and token_hash = ? and venta_id = '' and expira_en > ?
        and maximo >= ? and k.auth_uid = '${AUTH_WHATSAPP}' and ${WHATSAPP_SIN_AGOTAR}`)
        .bind(cliente.id, tokenHash, ahoraIso, p.dolarones).first()
      : await env.DB.prepare(`select 1 from codigos_cliente k join clientes c on c.id = k.cliente_id
      where k.cliente_id = ? and token_hash = ? and venta_id = '' and expira_en > ?
      and maximo >= ? and k.auth_uid = c.auth_uid`)
      .bind(cliente.id, tokenHash, ahoraIso, p.dolarones).first();
    if (!autorizado) {
      if (porWhatsapp) await contarFalloWhatsapp(env, cliente.id, tokenHash);
      return { ok: false, status: 403, error: porWhatsapp
        ? 'Código de WhatsApp vencido, usado, equivocado o importe no autorizado. Manda otro código.'
        : 'Código vencido, usado o importe no autorizado. El cliente debe generar otro.' };
    }
    // Volver a comprobar dentro del batch: otro cajero, un nuevo código o el
    // reloj real pueden invalidar lo leído. NULL dispara el trigger y revierte
    // también venta, existencias y saldo. Cerrar sesión revoca sin borrar la fila.
    sentencias.push(porWhatsapp
      ? env.DB.prepare(`update codigos_cliente set venta_id = case
      when token_hash = ? and venta_id = '' and expira_en > ?
      and expira_en > strftime('%Y-%m-%dT%H:%M:%fZ', 'now') and maximo >= ?
      and auth_uid = '${AUTH_WHATSAPP}'
      then ? else null end where cliente_id = ?`)
      .bind(tokenHash, ahoraIso, p.dolarones, p.ventaId, cliente.id)
      : env.DB.prepare(`update codigos_cliente set venta_id = case
      when token_hash = ? and venta_id = '' and expira_en > ?
      and expira_en > strftime('%Y-%m-%dT%H:%M:%fZ', 'now') and maximo >= ?
      and auth_uid = (select auth_uid from clientes where id = ?)
      then ? else null end where cliente_id = ?`)
      .bind(tokenHash, ahoraIso, p.dolarones, cliente.id, p.ventaId, cliente.id));

    const { results: lotes } = await env.DB.prepare(
      'select id, origen, restante, disponible_desde, vence_en from dolarones_lotes where cliente_id = ? and restante > 0 and vence_en > ?',
    )
      .bind(cliente.id, ahoraIso)
      .all<Lote>();
    const reparto = repartir(lotes, p.dolarones, ahoraIso, p.total);
    if (!reparto) return { ok: false, status: 409, error: p.total < MINIMO_REGALO
      ? 'Saldo canjeable insuficiente. Los regalos de apertura requieren un ticket de $1,000 MXN o mas, antes de descontar Dolarones.'
      : 'Saldo de Dolarones insuficiente.' };

    for (const parte of reparto) {
      // -1 si el lote vencio o aun no se libera entre la lectura y el batch:
      // el trigger lote_no_negativo aborta la venta completa.
      sentencias.push(
        env.DB.prepare(
          `update dolarones_lotes set restante = case when vence_en > ? and disponible_desde <= ?
           and (origen in ('compra', 'referido', 'promo', 'reinauguracion', 'reto', 'devolucion') or (origen = 'regalo' and ? >= ?)) then restante - ? else -1 end
           where id = ?`,
        ).bind(ahoraIso, ahoraIso, p.total, MINIMO_REGALO, parte.importe, parte.id),
        env.DB.prepare(
          `insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
           values (?, ?, ?, 'canje', ?, ?, ?)`,
        ).bind(cliente.id, parte.id, p.ventaId, -parte.importe, p.autor, ahoraIso),
      );
    }
  }

  const dinero = p.total - p.dolarones - papel;   // lo pagado en efectivo, tarjeta o transferencia
  const ganados = promocionIniciada(env, p.ahora) ? dolaronesGanados(dinero) : 0;
  if (ganados > 0) {
    const lote = crypto.randomUUID();
    sentencias.push(
      env.DB.prepare(
        `insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
         values (?, ?, 'compra', ?, ?, ?, ?, ?, ?)`,
      ).bind(lote, cliente.id, p.ventaId, ganados, ganados, disponibleDesde(p.ahora), sumarMeses(p.ahora, MESES_COMPRA), ahoraIso),
      env.DB.prepare(
        `insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
         values (?, ?, ?, 'compra', ?, ?, ?)`,
      ).bind(cliente.id, lote, p.ventaId, ganados, p.autor, ahoraIso),
    );
  }
  const bono = await sentenciasDePromo(env, { ...p, dinero }, cliente.id);
  sentencias.push(...bono.sentencias);
  const reinaug = sentenciasDeReinauguracion(env, p, cliente.id);
  sentencias.push(...reinaug.sentencias);
  // Referidos (#489): la primera compra con $150 en dinero libera 25 D al nuevo y 25 D a quien lo invitó.
  const referente = dinero >= MINIMO_COMPRA ? await pendienteDe(env, cliente.id) : null;
  if (referente) sentencias.push(...sentenciasDeLiberacion(env, {
    ventaId: p.ventaId, nuevoId: cliente.id, referenteId: referente, autor: p.autor, ahora: p.ahora }));
  return { ok: true, sentencias, ganados, referido: referente ? D_PREMIO : 0, bono_promo: bono.bonos * PROMO_BONO, bono_reinauguracion: reinaug.bono };
}

/**
 * Promo de noviembre (#684): el dinero pagado (total menos Dolarones) de las ventas no canceladas del
 * socio en el periodo, sin esta venta (todavia no esta insertada), mas el de esta, da los bonos. Cada
 * bono es un lote origen 'promo' SIN venta_id (el indice unico lotes_venta deja un lote por venta y
 * esa plaza es de lo ganado por compra) enlazado por su movimiento 'promo', como los referidos.
 * Una devolucion parcial resta del progreso pero no retira bonos ya pagados (devoluciones.ts solo toca
 * el lote con venta_id): el bloque no se paga dos veces y hay que reunirlo de nuevo.
 * ponytail: cada lote verifica en el batch cuantos bonos hay ya (dos cajas a la vez no pagan doble);
 * la que pierde la carrera no paga y la siguiente venta del socio lo recupera con bonosDeMeta.
 */
/** Bonos de la promo que el socio (?1) conserva: su venta cae en el periodo (?2, ?3) y no esta cancelada. */
const BONOS_VIGENTES = `(select count(*) from dolarones_movimientos m join ventas v on v.id = m.venta_id
  where m.cliente_id = ?1 and m.tipo = 'promo' and v.cancelada = 0 and v.creado_en >= ?2 and v.creado_en < ?3)`;

/** Dinero pagado del socio en el periodo (?1, ?2, ?3), sin canceladas ni lo devuelto. */
const DINERO_DEL_PERIODO = `coalesce((select sum(max(0, total - dolarones - devuelto)) from ventas
  where cliente_id = ?1 and cancelada = 0 and creado_en >= ?2 and creado_en < ?3), 0)`;

/** Para el portal (#684): como va el socio en la meta. null si la promo esta apagada o fuera de su periodo. */
export async function progresoDePromo(env: Env, clienteId: string, ahora: Date) {
  const meta = promoMeta(env);
  if (!meta || !enPeriodoDePromo(meta, ahora)) return null;
  const fila = await env.DB.prepare(`select ${DINERO_DEL_PERIODO} as acumulado, ${BONOS_VIGENTES} as bonos`)
    .bind(clienteId, meta.inicio, meta.fin).first<{ acumulado: number; bonos: number }>();
  return { acumulado: fila?.acumulado ?? 0, meta: PROMO_META, bono: PROMO_BONO, fin: meta.fin, bonos: fila?.bonos ?? 0 };
}

async function sentenciasDePromo(env: Env, p: { ventaId: string; dinero: number; autor: string; ahora: Date; hora?: Date },
  clienteId: string): Promise<{ sentencias: D1PreparedStatement[]; bonos: number }> {
  const meta = promoMeta(env);
  const dinero = p.dinero;   // total menos Dolarones de la cuenta y menos papel
  if (!meta || dinero <= 0 || !enPeriodoDePromo(meta, p.hora ?? p.ahora)) return { sentencias: [], bonos: 0 };
  const previo = await env.DB.prepare(
    `select ${DINERO_DEL_PERIODO} as acumulado, ${BONOS_VIGENTES} as otorgados`,
  ).bind(clienteId, meta.inicio, meta.fin).first<{ acumulado: number; otorgados: number }>();
  const otorgados = previo?.otorgados ?? 0;
  const bonos = bonosDeMeta(previo?.acumulado ?? 0, dinero, PROMO_META, otorgados);
  const ahoraIso = p.ahora.toISOString();
  const sentencias: D1PreparedStatement[] = [];
  for (let k = 0; k < bonos; k++) {
    const lote = crypto.randomUUID();
    sentencias.push(
      env.DB.prepare(
        `insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
         select ?4, ?1, 'promo', null, ?5, ?5, ?6, ?7, ?8 where ${BONOS_VIGENTES} = ?9`,
      ).bind(clienteId, meta.inicio, meta.fin, lote, PROMO_BONO, disponibleDesde(p.ahora), meta.vence, ahoraIso, otorgados + k),
      env.DB.prepare(
        `insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
         select ?, ?, ?, 'promo', ?, ?, ? where exists (select 1 from dolarones_lotes where id = ?)`,
      ).bind(clienteId, lote, p.ventaId, PROMO_BONO, p.autor, ahoraIso, lote),
    );
  }
  return { sentencias, bonos };
}

/**
 * Bonos de reinauguracion (#1069) ya dados, sin retirar, de ventas en la ventana (?1, ?2), mas el `filtro` (cliente o tienda).
 * Un bono retirado (movimiento 'reverso_reinauguracion' de su lote) libera su lugar: del socio y del cupo de la tienda.
 */
const LUGARES_REINAUG = (filtro: string) => `(select count(*) from dolarones_movimientos m join ventas v on v.id = m.venta_id
  where m.tipo = 'reinauguracion' and v.creado_en >= ?1 and v.creado_en < ?2 and ${filtro}
  and not exists (select 1 from dolarones_movimientos r where r.lote_id = m.lote_id and r.tipo = 'reverso_reinauguracion'))`;

/**
 * Bono de reinauguracion (#1069): una venta de una tienda participante, con socio y al menos `minimo` en dinero pagado
 * (total menos Dolarones) en UN ticket, da el bono de su tienda: un lote origen 'reinauguracion' SIN venta_id (como el de
 * #684) enlazado por su movimiento. "Una vez por socio" y "cupo por tienda" se comprueban DENTRO del INSERT: D1 corre el
 * batch completo antes del siguiente, asi que dos cajas por el ultimo lugar dejan solo una, y una lectura previa no
 * decide nada. Si el INSERT no escribe fila (ya lo gano, cupo lleno) el movimiento tampoco; la venta sigue igual.
 * El worker relee lo realmente otorgado para el aviso. Sin red cuenta la hora de la venta (`hora`), como #684.
 */
function sentenciasDeReinauguracion(env: Env, p: { ventaId: string; total: number; dolarones: number; papel?: number; autor: string; ahora: Date; hora?: Date; tienda?: string },
  clienteId: string): { sentencias: D1PreparedStatement[]; bono: number } {
  // Solo dinero (punto 7 ter): lo pagado con un cupón impreso (#927, `papel`) tampoco cuenta, igual que lo ganado, la promo y los referidos.
  const r = reinauguracion(env);
  const monto = r?.tiendas[p.tienda ?? 'soledad'] ?? 0;
  const ahoraIso = p.ahora.toISOString(), hora = (p.hora ?? p.ahora).toISOString();
  if (!r || !monto || p.total - p.dolarones - (p.papel ?? 0) < r.minimo || hora < r.inicio || hora >= r.fin || ahoraIso >= r.vence) return { sentencias: [], bono: 0 };
  const lote = crypto.randomUUID();
  return { bono: monto, sentencias: [
    env.DB.prepare(
      `insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
       select ?3, ?4, 'reinauguracion', null, ?5, ?5, ?6, ?7, ?8
       where ${LUGARES_REINAUG('m.cliente_id = ?4')} = 0 and ${LUGARES_REINAUG('v.tienda = ?9')} < ?10`,
    ).bind(r.inicio, r.fin, lote, clienteId, monto, disponibleDesde(p.ahora), r.vence, ahoraIso, p.tienda ?? 'soledad', r.cupo),
    env.DB.prepare(
      `insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
       select ?, ?, ?, 'reinauguracion', ?, ?, ? where exists (select 1 from dolarones_lotes where id = ?)`,
    ).bind(clienteId, lote, p.ventaId, monto, p.autor, ahoraIso, lote),
  ] };
}

/** El bono de reinauguracion que esta venta conserva (0 si no lo ganó o ya se retiro): para el aviso, el ticket y los reintentos. */
export async function bonoDeReinauguracion(env: Env, ventaId: string): Promise<number> {
  return (await env.DB.prepare(`select coalesce(sum(importe), 0) as importe from dolarones_movimientos where venta_id = ? and tipo in ('reinauguracion', 'reverso_reinauguracion')`)
    .bind(ventaId).first<{ importe: number }>())?.importe ?? 0;
}

/** Lo que gerencia ve (/cm): bonos dados por tienda contra el cupo. null si la promo esta apagada. */
export async function cupoDeReinauguracion(env: Env): Promise<{ tienda: string; bonos: number; cupo: number }[] | null> {
  const r = reinauguracion(env);
  if (!r) return null;
  const { results } = await env.DB.prepare(`select v.tienda, count(*) as n from dolarones_movimientos m join ventas v on v.id = m.venta_id
    where m.tipo = 'reinauguracion' and v.creado_en >= ? and v.creado_en < ?
    and not exists (select 1 from dolarones_movimientos r where r.lote_id = m.lote_id and r.tipo = 'reverso_reinauguracion') group by v.tienda`)
    .bind(r.inicio, r.fin).all<{ tienda: string; n: number }>();
  return Object.keys(r.tiendas).map((tienda) => ({ tienda, bonos: results.find((f) => f.tienda === tienda)?.n ?? 0, cupo: r.cupo }));
}

/** Lo que hace un programa al devolver: sus sentencias y `falta`, los Dolarones por retirar que ya no están en su lote o vale (se gastaron). */
export interface Retiro { sentencias: D1PreparedStatement[]; falta: number }

/**
 * Retira `retira` de un lote (#1214). Lo que sigue en él sale del saldo, como siempre; lo que ya se gastó (`falta`) se descuenta del dinero que se
 * devuelve o, en una pieza defectuosa (`perdona`), no se cobra. La bitácora lleva el retiro COMPLETO y, si hubo falta, un renglón a favor por ella: así
 * sus movimientos siguen sumando `restante` y la siguiente devolución del ticket sabe cuánto quedó saldado. El saldo leído es condición de la escritura:
 * si cambió (otra caja, el portal), -1 dispara lote_no_negativo y aborta el batch completo; quien llama vuelve a calcular.
 */
export function retirarDeLote(env: Env, lote: { id: string; cliente_id: string; restante: number }, retira: number,
  p: { ventaId: string; autor: string; ahora: string; perdona?: boolean; tipo: 'reverso_compra' | 'reverso_promo' | 'reverso_reinauguracion' | 'reverso_referido' }): Retiro {
  if (retira <= 0) return { sentencias: [], falta: 0 };
  const toma = Math.min(lote.restante, retira);
  const falta = retira - toma;
  const asentar = (tipo: 'descuento_devolucion' | 'perdon_defectuosa' | typeof p.tipo, importe: number) => env.DB.prepare(
    `insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en) values (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(lote.cliente_id, lote.id, p.ventaId, tipo, importe, p.autor, p.ahora);
  return { falta, sentencias: [
    env.DB.prepare('update dolarones_lotes set restante = case when restante = ? then restante - ? else -1 end where id = ?').bind(lote.restante, toma, lote.id),
    asentar(p.tipo, -retira),
    ...(falta > 0 ? [asentar(p.perdona ? 'perdon_defectuosa' : 'descuento_devolucion', falta)] : []),
  ] };
}

/** Los lotes de un bono de esta venta (enlazados por su movimiento) con lo que falta por retirar de cada uno. */
export async function lotesDeBono(env: Env, ventaId: string, tipos: string[], reverso: string) {
  const { results } = await env.DB.prepare(`select l.id, l.cliente_id, l.importe, l.restante, m.tipo, l.importe + coalesce((select sum(importe) from dolarones_movimientos
      where lote_id = l.id and tipo = ?), 0) as retira
    from dolarones_movimientos m join dolarones_lotes l on l.id = m.lote_id
    where m.venta_id = ? and m.tipo in (${tipos.map(() => '?').join(', ')}) order by m.id`)
    .bind(reverso, ventaId, ...tipos).all<{ id: string; cliente_id: string; importe: number; restante: number; tipo: string; retira: number }>();
  return results;
}

const juntar = (retiros: Retiro[]): Retiro => ({ sentencias: retiros.flatMap((r) => r.sentencias), falta: retiros.reduce((n, r) => n + r.falta, 0) });

/** Deshacer una venta: los Dolarones usados regresan a sus lotes y los ganados
 * se retiran. Para el mismo batch que marca la venta cancelada. Referidos, bono de promo y vales
 * los suma reversos.ts (un solo registro de programas, Issue #765).
 *
 * Si el cliente ya gastó parte de lo ganado (#135), la cancelación no procede sola: `falta` dice cuánto
 * y se descuenta con aprobación (#1214). ponytail: lo que regresa a un lote ya
 * vencido se pierde; la restitucion de 30 dias del plan espera aprobacion.
 */
export async function sentenciasDeCancelacion(env: Env, ventaId: string, autor: string, ahora: string): Promise<Retiro> {
  // Por lote, lo canjeado menos lo que ya regreso por piezas canceladas sueltas (Issue #138).
  const { results: canjes } = await env.DB.prepare(
    `select cliente_id, lote_id, -sum(importe) as importe from dolarones_movimientos
     where venta_id = ? and tipo in ('canje', 'reverso_canje') group by cliente_id, lote_id having sum(importe) < 0`,
  )
    .bind(ventaId)
    .all<{ cliente_id: string; lote_id: string; importe: number }>();
  const compra = await loteDeCompra(env, ventaId);
  const ganado = compra ? retirarDeLote(env, compra, compra.importe - compra.retirado, { ventaId, autor, ahora, tipo: 'reverso_compra' }) : { sentencias: [], falta: 0 };
  return { falta: ganado.falta, sentencias: [
    ...canjes.flatMap((c) => [
      env.DB.prepare('update dolarones_lotes set restante = restante + ? where id = ?').bind(c.importe, c.lote_id),
      env.DB.prepare(
        `insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
         values (?, ?, ?, 'reverso_canje', ?, ?, ?)`,
      ).bind(c.cliente_id, c.lote_id, ventaId, c.importe, autor, ahora),
    ]),
    ...ganado.sentencias,
  ] };
}

/** El lote que ganó la compra, con lo ya retirado (o descontado) por devoluciones anteriores. */
const loteDeCompra = (env: Env, ventaId: string) => env.DB.prepare(
  `select l.id, l.cliente_id, l.importe, l.restante,
     coalesce((select -sum(importe) from dolarones_movimientos
               where lote_id = l.id and tipo = 'reverso_compra'), 0) as retirado
   from dolarones_lotes l where l.venta_id = ?`,
).bind(ventaId).first<{ id: string; cliente_id: string; importe: number; restante: number; retirado: number }>();

/**
 * Cancelar una pieza del ticket (Issue #138): regresan `dolarones` al saldo y
 * lo ganado se recalcula sobre `pagadoRestante`, el dinero que el ticket sigue
 * teniendo cobrado. Para el mismo batch que registra la devolucion.
 *
 * Lo que regresa va al lote que vence al ultimo: al cliente le dura mas. Lo
 * ganado de más se retira; lo que de eso ya se gastó va en `falta`, como al cancelar
 * el ticket completo (#135, #1214).
 */
export async function sentenciasDeDevolucion(env: Env, p: {
  ventaId: string; dolarones: number; pagadoRestante: number; autor: string; ahora: string; perdona?: boolean;
}): Promise<Retiro> {
  const sentencias: D1PreparedStatement[] = [];

  let falta = p.dolarones;
  for (const canje of falta > 0 ? await canjesPendientes(env, p.ventaId) : []) {
    if (falta === 0) break;
    const regresa = Math.min(canje.importe, falta);
    falta -= regresa;
    sentencias.push(
      env.DB.prepare('update dolarones_lotes set restante = restante + ? where id = ?').bind(regresa, canje.lote_id),
      env.DB.prepare(
        `insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
         values (?, ?, ?, 'reverso_canje', ?, ?, ?)`,
      ).bind(canje.cliente_id, canje.lote_id, p.ventaId, regresa, p.autor, p.ahora),
    );
  }

  const compra = await loteDeCompra(env, p.ventaId);
  if (!compra) return { sentencias, falta: 0 };
  const ganado = retirarDeLote(env, compra, Math.max(0, compra.importe - compra.retirado - dolaronesGanados(p.pagadoRestante)),
    { ventaId: p.ventaId, autor: p.autor, ahora: p.ahora, perdona: p.perdona, tipo: 'reverso_compra' });
  return { sentencias: [...sentencias, ...ganado.sentencias], falta: ganado.falta };
}

/** Lo que la CUENTA del socio todavia tiene canjeado en esta venta (lo que aun puede regresar a sus lotes); el resto de `ventas.dolarones` fue papel (#927). */
export async function canjeDeCuentaPendiente(env: Env, ventaId: string): Promise<number> {
  return (await canjesPendientes(env, ventaId)).reduce((suma, c) => suma + c.importe, 0);
}

/** Lo canjeado en una venta que todavia no regresa a su lote, por lote; el que vence al ultimo primero. */
async function canjesPendientes(env: Env, ventaId: string) {
  const { results } = await env.DB.prepare(
    `select m.cliente_id, m.lote_id, -sum(m.importe) as importe
     from dolarones_movimientos m join dolarones_lotes l on l.id = m.lote_id
     where m.venta_id = ? and m.tipo in ('canje', 'reverso_canje')
     group by m.cliente_id, m.lote_id having sum(m.importe) < 0
     order by max(l.vence_en) desc, m.lote_id`,
  )
    .bind(ventaId)
    .all<{ cliente_id: string; lote_id: string; importe: number }>();
  return results;
}

/** El bono de noviembre se retira entero; lo que ya se gastó va en `falta` (#1214). */
export async function sentenciasDeReversoPromo(env: Env, ventaId: string, autor: string, ahora: string): Promise<Retiro> {
  return juntar((await lotesDeBono(env, ventaId, ['promo'], 'reverso_promo'))
    .map((l) => retirarDeLote(env, l, l.retira, { ventaId, autor, ahora, tipo: 'reverso_promo' })));
}

/**
 * Retira el bono de reinauguracion de la venta (#1069), igual que el de #684: el lote se quita entero y lo que ya se
 * gastó va en `falta` (#1214). Con `pagadoRestante` (devolucion de piezas) solo
 * se retira si el dinero que sigue pagado queda bajo REINAUG_MINIMO; sin minimo legible no se retira nada.
 * El movimiento 'reverso_reinauguracion' libera el lugar del socio y del cupo.
 */
export async function sentenciasDeReversoReinauguracion(env: Env, ventaId: string, autor: string, ahora: string, pagadoRestante?: number, perdona = false): Promise<Retiro> {
  if (pagadoRestante !== undefined && !(ENTERO_POSITIVO.test(String(env.REINAUG_MINIMO ?? '')) && pagadoRestante < Number(env.REINAUG_MINIMO))) return { sentencias: [], falta: 0 };
  return juntar((await lotesDeBono(env, ventaId, ['reinauguracion'], 'reverso_reinauguracion'))
    .map((l) => retirarDeLote(env, l, l.retira, { ventaId, autor, ahora, perdona, tipo: 'reverso_reinauguracion' })));
}

/**
 * Abono a la cuenta del socio en lugar de un cupón de papel (#1214): un lote disponible ya, con la vigencia de lo demás de la cuenta. No nace de comprar:
 * no gana bonos ni cuenta para promociones, y su origen lo deja aparte en los reportes. `id`: el de la devolución (un reintento no abona dos veces).
 */
export function abonoPorDevolucion(env: Env, p: { id: string; clienteId: string; ventaId: string; importe: number; autor: string; ahora: Date }):
  { abono: { id: string; importe: number; vence_en: string }; sentencias: D1PreparedStatement[] } {
  const iso = p.ahora.toISOString();
  const vence = sumarMeses(p.ahora, MESES_COMPRA);
  return { abono: { id: p.id, importe: p.importe, vence_en: vence }, sentencias: [
    env.DB.prepare(`insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
      values (?, ?, 'devolucion', null, ?, ?, ?, ?, ?)`).bind(p.id, p.clienteId, p.importe, p.importe, iso, vence, iso),
    env.DB.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
      values (?, ?, ?, 'devolucion', ?, ?, ?)`).bind(p.clienteId, p.id, p.ventaId, p.importe, p.autor, iso),
  ] };
}

export const leerAbono = (env: Env, id: string) => env.DB.prepare(`select id, importe, vence_en from dolarones_lotes where id = ? and origen = 'devolucion'`)
  .bind(id).first<{ id: string; importe: number; vence_en: string }>();

export const codigoAleatorio =(prefijo: 'DC' | 'DV' | 'DP' | 'DA') => prefijo + '-' +
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12)))).replace(/\+/g, '-').replace(/\//g, '_');

export async function hashCodigo(codigo: string): Promise<string | null> {
  if (!/^D[CV]-[A-Za-z0-9_-]{16}$/.test(codigo)) return null;
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codigo)));
}

/* ---------- código por WhatsApp (#1137) ---------- */

/**
 * La caja manda 6 dígitos al WhatsApp del socio (codigo-whatsapp.ts) y los guarda en `codigos_cliente`, en la misma fila
 * que el código del portal, con este auth_uid: ningún uid de Firebase se llama así. En la venta viajan como `DW-######`.
 */
export const AUTH_WHATSAPP = 'whatsapp';
/** Tecleos equivocados (en «Validar» o en la venta) que anulan el código. */
export const INTENTOS_WHATSAPP = 5;
/** SQL: el último envío al socio de la fila `k` no se ha tecleado mal INTENTOS_WHATSAPP veces. */
export const WHATSAPP_SIN_AGOTAR = `coalesce((select e.intentos from codigos_whatsapp_envios e
  where e.cliente_id = k.cliente_id order by e.id desc limit 1), 0) < ${INTENTOS_WHATSAPP}`;

export const esCodigoWhatsapp = (codigo: string) => /^DW-\d{6}$/.test(codigo);

/** Huella del código de WhatsApp: lleva el id del socio, así dos socios con los mismos 6 dígitos no chocan (token_hash es único). */
export async function hashCodigoWhatsapp(clienteId: string, codigo: string): Promise<string | null> {
  if (!esCodigoWhatsapp(codigo)) return null;
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${codigo}:${clienteId}`)));
}

/**
 * Un tecleo equivocado del código vivo del socio suma un intento a su último envío; al quinto, el código se anula.
 * Si no hay código vivo (vencido o ya usado) o la huella es la buena (falló otra cosa, p. ej. el importe), no cuenta.
 * Devuelve los intentos que quedan, o null si no contó.
 */
export async function contarFalloWhatsapp(env: Env, clienteId: string, tokenHash: string | null): Promise<number | null> {
  const vivo = await env.DB.prepare(`select token_hash from codigos_cliente
    where cliente_id = ? and auth_uid = '${AUTH_WHATSAPP}' and venta_id = '' and expira_en > ?`)
    .bind(clienteId, new Date().toISOString()).first<{ token_hash: string }>();
  if (!vivo || vivo.token_hash === tokenHash) return null;
  const fila = await env.DB.prepare(`update codigos_whatsapp_envios set intentos = intentos + 1
    where id = (select max(id) from codigos_whatsapp_envios where cliente_id = ?) returning intentos`)
    .bind(clienteId).first<{ intentos: number }>();
  const intentos = fila?.intentos ?? INTENTOS_WHATSAPP;
  if (intentos >= INTENTOS_WHATSAPP)
    await env.DB.prepare(`update codigos_cliente set expira_en = '' where cliente_id = ? and auth_uid = '${AUTH_WHATSAPP}' and venta_id = ''`)
      .bind(clienteId).run();
  return Math.max(0, INTENTOS_WHATSAPP - intentos);
}

/** Socio dueño de un código DC- vigente y sin usar, o null. No lo consume: sirve para identificar (caja, llegada física #839). */
export async function clientePorCodigo(env: Env, codigo: unknown) {
  const texto = String(codigo ?? '');
  const hash = await hashCodigo(texto);
  if (!hash || !texto.startsWith('DC-')) return undefined;
  return await env.DB.prepare(`select c.id, c.numero, c.nombre, c.telefono, k.maximo, k.expira_en
    from codigos_cliente k join clientes c on c.id = k.cliente_id
    where token_hash = ? and venta_id = '' and expira_en > ? and k.auth_uid = c.auth_uid`)
    .bind(hash, new Date().toISOString()).first<FilaCliente & { maximo: number; expira_en: string }>() ?? null;
}

/** La caja ofrece acreditar la llegada solo si acreditarla cambiaría algo: sin premio y con cupo de tienda, o a tiempo de ser la primera llegada. */
export async function llegadaPendiente(env: Env, clienteId: string): Promise<boolean> {
  if (!promocionAbierta(env) || env.PREMIOS_APERTURA !== 'si') return false;
  return !!await env.DB.prepare(`select 1 where not exists (select 1 from premios_apertura where cliente_id = ? and canal = 'tienda')
    and ((not exists (select 1 from premios_apertura where cliente_id = ?)
      and exists (select 1 from premios_apertura where canal = 'tienda' and cliente_id is null))
    or not exists (select 1 from primera_llegada))`).bind(clienteId, clienteId).first();
}

export function promocionAbierta(env: Env): boolean {
  return env.PORTAL_REGISTRO_ABIERTO === 'si' && basesListas(env) && promocionIniciada(env, new Date());
}

/** El lector manda el código por POST: nunca tokens en URL, historial o logs. */
export async function buscarPorCodigo(request: Request, env: Env): Promise<Response> {
  const body = await request.json().then((c) => c ?? {}, () => ({})) as { codigo?: unknown };
  const cliente = await clientePorCodigo(env, body.codigo);
  if (cliente === undefined) return json({ error: 'Código de socio inválido.' }, 400);
  if (!cliente) return json({ error: 'Código vencido o usado. Pide al cliente que genere otro.' }, 403);
  const respuesta = json({ ...await socioConSaldo(env, cliente), llegada_pendiente: await llegadaPendiente(env, cliente.id) });
  respuesta.headers.set('cache-control', 'no-store');
  return respuesta;
}

/* ---------- credito a empleadas (retos #752 y bono por tienda #930) ---------- */

// ponytail: el credito vence como el de una compra (12 meses); si Isaac prefiere otro plazo, cambia esta constante.
const MESES_VIGENCIA = 12;
export interface Empleada { id: string; nombre: string; correo: string; cliente_id: string }

/** La cuenta de socio de la empleada; se crea al primer credito. Telefono de relleno (unico): para canjear, Isaac pone el real. */
export async function clienteDe(env: Env, e: Empleada, ahora: string): Promise<string> {
  if (e.cliente_id) return e.cliente_id;
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `insert into clientes (id, numero, nombre, telefono, bases_version, registrado_por, creado_en)
       select ?, coalesce(max(numero), 0) + 1, ?, ?, ?, 'retos', ? from clientes where 1 on conflict do nothing`,
    ).bind(id, e.nombre, `retos-${e.id}`, env.BASES_APROBADAS_VERSION || 'retos', ahora),
    // Con dos corridas a la vez gana la primera fila del telefono de relleno (unico): la otra no falla y se queda con esa cuenta.
    env.DB.prepare(`update empleados set cliente_id = (select id from clientes where telefono = ?) where id = ? and cliente_id = ''
      and exists (select 1 from clientes where telefono = ?)`).bind(`retos-${e.id}`, e.id, `retos-${e.id}`),
  ]);
  const cliente = (await env.DB.prepare('select cliente_id from empleados where id = ?').bind(e.id).first<{ cliente_id: string }>())?.cliente_id;
  if (!cliente) throw new Error('No se pudo crear la cuenta de socio de la empleada; reintenta.');
  return cliente;
}

/** Lote `origen = 'reto'` con id fijo: repetir la llamada no duplica ni el lote ni su movimiento. Devuelve la cuenta. */
export async function acreditarReto(env: Env, e: Empleada, lote: string, centavos: number, ahora: number): Promise<string> {
  const iso = new Date(ahora).toISOString();
  const cliente = await clienteDe(env, e, iso);
  await env.DB.batch([
    env.DB.prepare(
      `insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
       values (?, ?, 'reto', null, ?, ?, ?, ?, ?) on conflict (id) do nothing`,
    ).bind(lote, cliente, centavos, centavos, iso, sumarMeses(new Date(ahora), MESES_VIGENCIA), iso),
    env.DB.prepare(
      `insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
       select ?, ?, null, 'reto', ?, 'retos', ? where not exists (select 1 from dolarones_movimientos where lote_id = ? and tipo = 'reto')`,
    ).bind(cliente, lote, centavos, iso, lote),
  ]);
  return cliente;
}
