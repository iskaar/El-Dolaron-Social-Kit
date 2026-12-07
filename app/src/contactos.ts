// Registro de contactos de WhatsApp (Issue #1045). Teléfono, fechas, tienda elegida, anuncio de origen y dos banderas;
// nunca texto de mensajes, nombre de perfil ni ctwa_clid. Lo escribe solo POST /api/asistente/contacto (detrás del token).
import { telefonoDe } from './pedidos.ts';
import { esTienda } from './cuentas.ts';

export const MESES_CONSERVACION = 12;
const TIPOS_ANUNCIO = ['ad', 'post'];
const CAMPOS = ['tel', 'bsuid', 'hora', 'tienda', 'anuncio', 'clic_grupo', 'escalo'];

/**
 * Teléfono canónico = los 10 dígitos nacionales, la misma forma de `clientes.telefono` (cruce con socios).
 * Meta puede entregar México como 52 + 10 dígitos, como 521 + 10 (el «1» antiguo de celulares) o ya en 10: las tres dan lo mismo.
 * `telefonoDe` quita el 52 de 12 dígitos; aquí solo se quita antes el «1» de los 13. Otra longitud = null.
 */
export function telefonoWa(valor: unknown): string | null {
  const digitos = String(valor ?? '').replace(/\D/g, '');
  return telefonoDe(digitos.length === 13 && digitos.startsWith('521') ? digitos.slice(3) : digitos);
}

export type Contacto = {
  telefono: string; bsuid: string; hora: number; tienda: string; anuncioId: string; anuncioTipo: string; clicGrupo: boolean; escalo: boolean;
};

/**
 * Cuerpo de lista cerrada: `tel` y/o `bsuid` (al menos uno), `hora` (segundos unix, opcional), `tienda`, `anuncio: {id, tipo}`,
 * `clic_grupo`, `escalo`. Cualquier campo de más, valor fuera de formato o sin identificador = null (400).
 */
export function contactoDe(cuerpo: unknown): Contacto | null {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return null;
  const c = cuerpo as Record<string, unknown>;
  if (Object.keys(c).some((k) => !CAMPOS.includes(k))) return null;
  let telefono = '';
  if (c.tel !== undefined) {
    if (typeof c.tel !== 'string' || !/^\+?\d{10,15}$/.test(c.tel)) return null;
    telefono = telefonoWa(c.tel) ?? '';
    if (!telefono) return null;
  }
  if (c.bsuid !== undefined && (typeof c.bsuid !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(c.bsuid))) return null;
  const bsuid = (c.bsuid as string | undefined) ?? '';
  if (!telefono && !bsuid) return null;
  if (c.hora !== undefined && (!Number.isSafeInteger(c.hora) || (c.hora as number) < 1)) return null;
  if (c.tienda !== undefined && !esTienda(c.tienda)) return null;
  let anuncioId = '', anuncioTipo = '';
  if (c.anuncio !== undefined) {
    const a = c.anuncio as Record<string, unknown> | null;
    if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some((k) => k !== 'id' && k !== 'tipo')
      || typeof a.id !== 'string' || !/^\d{1,32}$/.test(a.id) || typeof a.tipo !== 'string' || !TIPOS_ANUNCIO.includes(a.tipo)) return null;
    anuncioId = a.id; anuncioTipo = a.tipo;
  }
  for (const b of [c.clic_grupo, c.escalo]) if (b !== undefined && typeof b !== 'boolean') return null;
  return { telefono, bsuid, hora: (c.hora as number | undefined) ?? 0, tienda: (c.tienda as string | undefined) ?? '', anuncioId, anuncioTipo,
    clicGrupo: c.clic_grupo === true, escalo: c.escalo === true };
}

/**
 * Alta o actualización idempotente en UNA sentencia (el `on conflict` evita carreras entre dos mensajes del mismo número):
 * primer mensaje = el menor, último = el mayor; tienda, clic y escaló solo se actualizan con valor (nunca se pisan con vacío);
 * el anuncio es el del primer contacto que lo trajo. Si la persona pidió no ser registrada (`no_registrar = 1`) no se toca nada.
 * Un reintento con los mismos datos no cambia nada. `hora` en segundos unix; no se acepta una hora futura.
 */
export async function registrarContacto(db: D1Database, c: Contacto, ahora = Date.now()): Promise<void> {
  const ts = new Date(Math.min(c.hora ? c.hora * 1000 : ahora, ahora)).toISOString();
  let bsuid = c.bsuid;
  // ponytail: si ese BSUID ya es de otro renglón no se copia (el índice único lo rechazaría); queda el renglón del teléfono.
  if (c.telefono && bsuid && await db.prepare('select 1 as x from contactos_wa where bsuid = ? and telefono <> ?').bind(bsuid, c.telefono).first()) bsuid = '';
  const llave = c.telefono ? 'telefono' : 'bsuid';   // constante interna, nunca del cuerpo
  await db.prepare(`insert into contactos_wa (telefono, bsuid, primer_mensaje, ultimo_mensaje, tienda, anuncio_id, anuncio_tipo, clic_grupo_en, clic_grupo_tienda, escalo_en)
    values (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    on conflict (${llave}) where ${llave} <> '' do update set
      bsuid = case when contactos_wa.bsuid = '' then excluded.bsuid else contactos_wa.bsuid end,
      primer_mensaje = min(contactos_wa.primer_mensaje, excluded.primer_mensaje),
      tienda = case when excluded.tienda <> '' and excluded.ultimo_mensaje >= contactos_wa.ultimo_mensaje then excluded.tienda else contactos_wa.tienda end,
      anuncio_tipo = case when contactos_wa.anuncio_id = '' then excluded.anuncio_tipo else contactos_wa.anuncio_tipo end,
      anuncio_id = case when contactos_wa.anuncio_id = '' then excluded.anuncio_id else contactos_wa.anuncio_id end,
      clic_grupo_tienda = case when excluded.clic_grupo_tienda <> '' then excluded.clic_grupo_tienda else contactos_wa.clic_grupo_tienda end,
      clic_grupo_en = max(contactos_wa.clic_grupo_en, excluded.clic_grupo_en),
      escalo_en = max(contactos_wa.escalo_en, excluded.escalo_en),
      ultimo_mensaje = max(contactos_wa.ultimo_mensaje, excluded.ultimo_mensaje)
    where contactos_wa.no_registrar = 0`)
    .bind(c.telefono, bsuid, ts, c.tienda, c.anuncioId, c.anuncioTipo, c.clicGrupo ? ts : '', c.clicGrupo ? c.tienda : '', c.escalo ? ts : '').run();
}

/** Conservación (12 meses desde el último mensaje): borra lo vencido y sus marcas de grupo. Conserva `no_registrar`: borrarlo reabriría el registro. */
export async function limpiarContactos(db: D1Database, ahora = Date.now()): Promise<void> {
  const limite = new Date(ahora);
  limite.setUTCMonth(limite.getUTCMonth() - MESES_CONSERVACION);
  const vencidos = `select id from contactos_wa where ultimo_mensaje < ?1 and no_registrar = 0`;
  await db.batch([
    db.prepare(`delete from contactos_wa_grupo where contacto_id in (${vencidos})`).bind(limite.toISOString()),
    db.prepare(`delete from contactos_wa where id in (${vencidos})`).bind(limite.toISOString()),
  ]);
}

/** Borrado a petición de una persona (ARCO): el renglón y sus marcas de grupo. Sin ruta todavía: la usará la pantalla de gerencia (PR D). */
export async function borrarContacto(db: D1Database, id: number): Promise<void> {
  await db.batch([
    db.prepare('delete from contactos_wa_grupo where contacto_id = ?').bind(id),
    db.prepare('delete from contactos_wa where id = ?').bind(id),
  ]);
}
