/**
 * Imagen oficial primero, foto de la tienda después (Issue #513, decisión de Isaac del 26/12/2026).
 * `foto_key` sigue siendo la foto propia y nada de aquí la toca: Mercado Libre, portadas, recortes y la IA la usan igual que siempre.
 * La oficial se elige al LEER, con esta condición, así que apagar `foto_oficial_activo` en /cm regresa todo a la foto propia al momento.
 * El cron que prepara cada pieza es procesarFotosOficiales (imagenes-upc.ts); este módulo no lo importa para no hacer un ciclo.
 */
import { puedeEditarInventario, type Usuario } from './cuentas.ts';

const FOTO_OFICIAL_ACTIVA = `coalesce((select valor from config where clave = 'foto_oficial_activo'), '0') = '1'`;

/** Grado A: la única pieza a la que la imagen oficial puede ir primero. */
export const GRADO_A = `p.estado_fisico = 'nuevo'`;
/**
 * La pieza `p` tiene dos fotos: la suya y una oficial preparada cuya referencia sigue confirmada y sigue siendo la misma imagen.
 * Solo grado A: en una dañada o de liquidación la oficial no enseña el defecto, así que se queda con la foto de la tienda.
 */
export const TIENE_OFICIAL = `coalesce(p.foto_oficial like 'https:%' and ${GRADO_A} and ${FOTO_OFICIAL_ACTIVA}
  and exists (select 1 from imagenes_upc i join manifiesto m on m.upc = i.upc and m.tcin = i.tcin
    where i.upc = ltrim(p.upc, '0') and i.url = p.foto_oficial and i.confirmado_en <> ''), 0)`;
/** Lo mismo, y nadie pidió enseñar primero la foto de la tienda. */
export const OFICIAL_PRIMERO = `(p.foto_primero is null and ${TIENE_OFICIAL})`;
/** Lo que `abrirFoto` necesita de la pieza `p`. */
export const COLUMNAS_FOTO = `p.foto_key, p.upc, p.foto_oficial, ${OFICIAL_PRIMERO} as oficial_primero`;
export interface FotosDePieza { foto_key: string; upc: string | null; foto_oficial: string | null; oficial_primero: number }

export async function fotoOficialActiva(env: Env): Promise<boolean> {
  return !!await env.DB.prepare(`select 1 as x where ${FOTO_OFICIAL_ACTIVA}`).first();
}

/** Llave en R2 de una imagen oficial: una sola copia por UPC y URL, compartida por todas sus piezas. */
export async function llaveOficial(upc: string, url: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return `imagenes-upc/${upc}/${Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** La foto que va primero; con `propia`, siempre la de la tienda. Si la oficial no está en R2, se enseña la propia. */
export async function abrirFoto(env: Env, p: FotosDePieza, propia = false): Promise<R2ObjectBody | null> {
  if (p.oficial_primero && !propia) {
    const oficial = await env.FOTOS.get(await llaveOficial((p.upc ?? '').replace(/^0+/, ''), p.foto_oficial!));
    if (oficial && !oficial.customMetadata?.pendiente) return oficial;
    await oficial?.body.cancel();
  }
  return env.FOTOS.get(p.foto_key);
}

/**
 * Después de subir a R2 una foto propia nueva: si la pieza solo tenía la copia de la oficial (''), vuelve a evaluarse. Mover `actualizado_en`
 * hace que una evaluación que leyó la foto anterior no se guarde.
 */
export async function reevaluarFotoOficial(env: Env, id: string): Promise<void> {
  await env.DB.prepare(`update productos set foto_oficial = nullif(foto_oficial, ''), actualizado_en = ? where id = ?`)
    .bind(new Date().toISOString(), id).run();
}

const json = (cuerpo: unknown, status = 200) => Response.json(cuerpo, { status, headers: { 'cache-control': 'no-store' } });

/** POST /api/piezas/:id/foto-principal {principal: 'propia'|'oficial'}: cuál se enseña primero. No borra ni mueve fotos; Mercado Libre no cambia. */
export async function cambiarFotoPrincipal(request: Request, env: Env, id: string, usuario: Usuario | null): Promise<Response> {
  if (!puedeEditarInventario(usuario)) return json({ error: 'Tu cuenta no tiene permiso para editar inventario.' }, 403);
  const cuerpo = await request.json().catch(() => null) as { principal?: unknown } | null;
  const principal = cuerpo?.principal;
  if (principal !== 'propia' && principal !== 'oficial') return json({ error: 'Elige «propia» u «oficial».' }, 400);
  const pieza = await env.DB.prepare(`select p.foto_primero, p.actualizado_en, ${TIENE_OFICIAL} as tiene_oficial from productos p
    where p.id = ? and p.propietario = 'dolaron' and p.estado_analisis <> 'descartado'`).bind(id).first<{ foto_primero: string | null; actualizado_en: string; tiene_oficial: number }>();
  if (!pieza) return json({ error: 'Pieza no encontrada.' }, 404);
  if (!pieza.tiene_oficial) return json({ error: 'Esta pieza no tiene una imagen oficial aparte de su foto.' }, 409);
  const nuevo = principal === 'propia' ? 'propia' : null;
  let ahora = pieza.actualizado_en;
  if (pieza.foto_primero !== nuevo) {
    ahora = new Date().toISOString();
    // La bitácora (#485) solo anota si el UPDATE cambió la fila: dos toques seguidos dejan un renglón.
    await env.DB.batch([
      env.DB.prepare('update productos set foto_primero = ?, actualizado_en = ? where id = ? and foto_primero is not ?').bind(nuevo, ahora, id, nuevo),
      env.DB.prepare(`insert into productos_cambios (producto_id, campo, antes, despues, por, en) select ?, 'foto_primero', ?, ?, ?, ? where changes() = 1`)
        .bind(id, pieza.foto_primero ?? 'oficial', nuevo ?? 'oficial', usuario!.correo, ahora),
    ]);
  }
  return json({ id, principal, actualizado_en: ahora });
}
