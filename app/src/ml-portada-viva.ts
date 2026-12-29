/**
 * Portada aprobada como foto principal de una publicación viva de Mercado Libre (#894) y «en revisión» aparte de «activa».
 *
 * Apagado por omisión (config `ml_portada_viva_activo`, en /cm): sin él, el cron no llama a Mercado Libre. Reglas:
 * - Solo cambia `pictures`, en una petición por publicación. Nunca precio, existencias, título, estado ni atributos.
 * - Un id que no se manda se borra: la lista se lee justo antes de escribir y se manda [portada, ...todas las que ya tenía]. Sin esa lista completa
 *   no se escribe. Lo único que se quita es una portada anterior que subió la app (`nuestras`). La foto de la tienda queda después de la portada, como
 *   la deja `publicar` ([...extras, foto de la tienda]).
 * - La fila de `ml_portadas_vivas` guarda la intención antes de cada paso: tras un corte se vuelve a leer la publicación y se compara, no se repite a ciegas.
 * - Si la portada se rechaza después, nada se quita solo: /mercadolibre lo avisa y gerencia la quita con «Regresar la foto anterior».
 * NO CONFIRMADO con la cuenta real: que la posición 0 sea la principal (`publicar` ya cuenta con eso) y cuánto tarda en irse `poor_quality_thumbnail`.
 */
import { ErrorML, mlFetch, respuestaError, subirFoto } from './mercadolibre.ts';   // import circular: ambos solo se usan dentro de funciones

const LOTE = 3;                     // publicaciones con llamadas a ML por corrida (15 min)
const CANDIDATAS = 30;              // se leen más: comprobar que ya la lleva no llama a ML y no gasta lugar
const MAX_INTENTOS = 4;
const MAX_FOTOS = 12;               // ponytail: `max_pictures_per_item` de las categorías revisadas; si una admite menos, ML lo rechaza y se ve el motivo
const PLAZO_MS = 30_000;            // por llamada; todas juntas caben de sobra en TURNO_MS
const TURNO_MS = 10 * 60_000;
const HORA_MS = 3_600_000;
const NUNCA = '9999-12-31T00:00:00.000Z';
/** Donde vive la portada aprobada (portadas.ts); `publicar` la sube primero. */
export const llavePortada = (productoId: string) => `extras/${productoId}/01.jpg`;
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const lista = (texto: unknown): string[] => {
  try { const t = JSON.parse(String(texto ?? '[]')); return Array.isArray(t) ? t.map(String) : []; } catch { return []; }
};

/* ---------- lo que Mercado Libre dice de la publicación ---------- */

/** Subestados con los que ML esconde la publicación aunque la app la tenga «activa». `warning` no: sigue a la venta. */
const EN_REVISION = ['waiting_for_patch', 'under_review', 'held', 'pending_documentation', 'forbidden'];
const conSub = (s: string) => `instr(',' || coalesce(m.sub_status, '') || ',', ',${s},') > 0`;
const FOTO_MALA_SQL = `instr(coalesce(m.tags, ''), '"poor_quality_thumbnail"') > 0`;
const EN_REVISION_SQL = `(${EN_REVISION.map(conSub).join(' or ')})`;
/** Publicación (`m`) que ML marcó por la foto o que espera una corrección: va primero en la cola de portadas (#888) y en el cambio de foto. */
export const MARCADA_POR_ML = `(${FOTO_MALA_SQL} or ${conSub('waiting_for_patch')})`;

export interface Revision { en_revision: boolean; por_foto: boolean; texto: string }

/** El interruptor alcanza a esta pieza: encendido y, si está en prueba con una sola, es esa. */
const leToca = (cfg: ConfigPortadaViva, codigo: string) => cfg.activo && (!cfg.solo || cfg.solo === codigo);

/** Qué dice ML de una publicación activa y qué puede hacer la persona; null si no hay nada que atender. `f` = renglón de la lista. */
export function revisionML(f: Record<string, any>, sub: string[], tags: string[], cfg: ConfigPortadaViva): Revision | null {
  if (f.estado !== 'activa') return null;
  const en_revision = sub.some((s) => EN_REVISION.includes(s));
  const por_foto = tags.includes('poor_quality_thumbnail');
  const aviso = sub.includes('warning');
  if (!en_revision && !por_foto && !aviso) return null;
  const que = en_revision ? 'Mercado Libre no se la enseña a los compradores'
    : aviso ? 'Mercado Libre pide una corrección y, si no se hace en 2 días, deja de enseñarla'
    : 'Mercado Libre la enseña menos';
  if (!por_foto) return { en_revision, por_foto, texto: `${que}. Entra a tu cuenta de Mercado Libre, en Publicaciones, para ver qué pide corregir.` };
  const porMandar = f.portada_estado === 'lista' && f.estado_fisico === 'nuevo' && !f.usada && (!f.pv_estado || f.pv_estado === 'pendiente');
  const hacer = f.pv_estado === 'puesta' ? 'La portada ya se mandó: falta que Mercado Libre la vuelva a revisar.'
    : !porMandar ? 'Cámbiala en Mercado Libre por una con fondo blanco, sin texto ni logos encima y de 500 × 500 o más.'
    : leToca(cfg, f.codigo) ? 'No tienes que hacer nada: su portada aprobada se manda sola.'
    : 'Ya tiene portada aprobada: enciende el cambio automático (Centro de mando › IA y Automatización) o cambia la foto en Mercado Libre.';
  return { en_revision, por_foto, texto: `${que}: dice que la foto principal es de mala calidad. ${hacer}` };
}

/** Cuántas publicaciones están de verdad a la venta y cuántas en revisión de ML (las dos son `activa` en la app). */
export async function contarRevision(env: Env): Promise<{ activas: number; en_revision: number; por_foto: number }> {
  const f = await env.DB.prepare(`select coalesce(sum(not ${EN_REVISION_SQL}), 0) as activas, coalesce(sum(${EN_REVISION_SQL}), 0) as en_revision,
    coalesce(sum(${EN_REVISION_SQL} and ${FOTO_MALA_SQL}), 0) as por_foto from ml_publicaciones m where m.ml_item_id is not null and m.estado = 'activa'`)
    .first<{ activas: number; en_revision: number; por_foto: number }>();
  return f ?? { activas: 0, en_revision: 0, por_foto: 0 };
}

/* ---------- interruptor y candidatas ---------- */

export interface ConfigPortadaViva { activo: boolean; solo: string }

/** `solo`: código ED- de la única pieza que se cambia mientras se prueba; vacío = todas. */
export async function configPortadaViva(env: Env): Promise<ConfigPortadaViva> {
  const { results } = await env.DB.prepare(`select clave, valor from config where clave in ('ml_portada_viva_activo', 'ml_portada_viva_solo')`)
    .all<{ clave: string; valor: string }>();
  const c = Object.fromEntries(results.map((f) => [f.clave, f.valor]));
  return { activo: c.ml_portada_viva_activo === '1', solo: (c.ml_portada_viva_solo ?? '').trim().toUpperCase() };
}

// Activa en la app, publicada como nueva, con existencia y con la portada aprobada. El grado B conserva su foto real: la portada se hizo cuando era nueva.
const APTA = `m.estado = 'activa' and m.usada = 0 and p.portada_estado = 'lista' and p.estado_fisico = 'nuevo' and p.estado_analisis = 'listo'
  and p.propietario = 'dolaron' and p.stock > 0`;

interface Candidata { ml_item_id: string; producto_id: string; publicado_en: string; portada_fecha: string }
interface Fila {
  ml_item_id: string; producto_id: string; estado: string; portada_fecha: string; huella: string; picture_id: string; nuestras: string; fotos_antes: string;
  enviada_en: string; puesta_en: string; intentos: number; error: string; turno: string; no_antes_de: string;
}

const huellaDe = async (bytes: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Escribe en la fila solo si seguimos teniendo el turno; `soltar` lo entrega. */
async function guardar(env: Env, itemId: string, turno: string, cambios: Partial<Fila>, soltar = true): Promise<boolean> {
  const todos = Object.entries({ ...cambios, ...(soltar ? { turno: '' } : {}), actualizado_en: iso() });
  const { meta } = await env.DB.prepare(`update ml_portadas_vivas set ${todos.map(([c]) => `${c} = ?`).join(', ')} where ml_item_id = ? and turno = ?`)
    .bind(...todos.map(([, v]) => v), itemId, turno).run();
  return meta.changes > 0;
}

/* ---------- leer y escribir en Mercado Libre ---------- */

/** Los ids de `pictures`, en orden. Lanza si la lista no viene, viene vacía o alguna no trae id: escribir con ella borraría fotos. */
function fotosDe(ml: any): string[] {
  const fotos: any[] = Array.isArray(ml?.pictures) ? ml.pictures : [];
  if (!fotos.length || fotos.some((x) => !x?.id)) throw new Error('Mercado Libre no devolvió completas las fotos de la publicación; sin esa lista no se cambia nada.');
  return fotos.map((x) => String(x.id));
}

async function leerPublicacionML(env: Env, itemId: string): Promise<any> {
  const ml = await mlFetch(env, `/items/${itemId}?attributes=id,status,sub_status,catalog_listing,pictures`, { signal: AbortSignal.timeout(PLAZO_MS) });
  if (String(ml?.id ?? '') !== itemId || typeof ml.status !== 'string') throw new Error('Mercado Libre no devolvió la publicación completa.');
  return ml;
}

const ponerFotos = (env: Env, itemId: string, ids: string[]) =>
  mlFetch(env, `/items/${itemId}`, { method: 'PUT', json: { pictures: ids.map((id) => ({ id })) }, signal: AbortSignal.timeout(PLAZO_MS) });

type Paso = { tipo: 'cambiar'; antes: string[]; conservar: string[] } | { tipo: 'ya'; nota: string } | { tipo: 'esperar' } | { tipo: 'omitir'; motivo: string; hasta: string };

/** Qué toca hacer con lo que ML tiene ahora mismo. */
function decidir(ml: any, v: { picture: string; enviada: boolean; antes: string[]; nuestras: string[] }): Paso {
  if (ml.catalog_listing === true) return { tipo: 'omitir', hasta: NUNCA, motivo: 'Es una publicación de catálogo: usa las fotos de Mercado Libre y no se cambian desde aquí.' };
  const sub: string[] = Array.isArray(ml.sub_status) ? ml.sub_status.map(String) : [];
  if (ml.status === 'paused' || ml.status === 'closed') return { tipo: 'esperar' };   // la conciliación lo refleja y sale de la lista
  if (ml.status !== 'active' && !(ml.status === 'under_review' && sub.includes('waiting_for_patch'))) {
    return { tipo: 'omitir', hasta: iso(Date.now() + 24 * HORA_MS), motivo: `Mercado Libre la tiene en «${[ml.status, ...sub].join(', ')}» y así no se cambia la foto. Se vuelve a revisar en un día.` };
  }
  const antes = fotosDe(ml);
  if (v.picture && antes[0] === v.picture) return { tipo: 'ya', nota: '' };
  // Se mandó el cambio, no llegó la respuesta y la principal ya es otra: no se repite. No se anota como nuestra (pudo ponerla una persona).
  if (v.enviada && !v.antes.includes(antes[0])) return { tipo: 'ya', nota: 'Mercado Libre no contestó al cambio, pero la foto principal ya es otra: revísala en Mercado Libre.' };
  const conservar = antes.filter((id) => !v.nuestras.includes(id));
  if (conservar.length >= MAX_FOTOS) {
    return { tipo: 'omitir', hasta: iso(Date.now() + 24 * HORA_MS), motivo: `Ya tiene ${conservar.length} fotos, el máximo de Mercado Libre: quita una allá para que quepa la portada.` };
  }
  return { tipo: 'cambiar', antes, conservar };
}

/** pausa = no es culpa de la publicación (límite, sesión): no cuenta como intento. definitivo = ML la rechazó: repetir no sirve. */
function clasificar(error: unknown): { clase: 'pausa' | 'definitivo' | 'pasajero'; texto: string } {
  if (!(error instanceof ErrorML)) {
    const e = error as Error;
    return { clase: 'pasajero', texto: (/^(Timeout|Abort)Error$/.test(e?.name ?? '') ? 'Mercado Libre no contestó a tiempo.' : e?.message || String(error)).slice(0, 300) };
  }
  const texto = error.detalle.slice(0, 300);
  // El límite de subidas de fotos llega como 400 («Superaste tu cuota asignada», docs/MERCADOLIBRE-API.md §4).
  if (error.local || error.status === 401 || error.status === 429 || /cuota|quota/i.test(texto)) return { clase: 'pausa', texto };
  return { clase: error.status >= 400 && error.status < 500 && ![408, 409, 423].includes(error.status) ? 'definitivo' : 'pasajero', texto };
}

/** Una publicación de principio a fin. `llamo`: gastó lugar del lote. `alto`: no seguir con las demás en esta corrida. */
async function atender(env: Env, f: Candidata): Promise<{ llamo: boolean; alto: boolean }> {
  const id = f.ml_item_id, turno = crypto.randomUUID();
  const fin = (llamo: boolean, alto = false) => ({ llamo, alto });
  // El intento se cuenta al tomar el turno: una corrida que muere a medias también suma. La condición repite la de la lista (otra corrida pudo terminarla).
  const v = await env.DB.prepare(
    `insert into ml_portadas_vivas (ml_item_id, producto_id, intentos, turno, no_antes_de, actualizado_en) values (?1, ?2, 1, ?3, ?4, ?5)
     on conflict (ml_item_id) do update set intentos = ml_portadas_vivas.intentos + 1, turno = excluded.turno, no_antes_de = excluded.no_antes_de, actualizado_en = excluded.actualizado_en
     where ml_portadas_vivas.no_antes_de <= ?5 and (ml_portadas_vivas.estado in ('pendiente', 'omitida') or ml_portadas_vivas.portada_fecha <> ?6)
     returning *`,
  ).bind(id, f.producto_id, turno, iso(Date.now() + TURNO_MS), iso(), f.portada_fecha).first<Fila>();
  if (!v) return fin(false);
  const poner = (cambios: Partial<Fila>, soltar = true) => guardar(env, id, turno, cambios, soltar);
  const detener = (error: string) => poner({ estado: 'detenida', portada_fecha: f.portada_fecha, error, no_antes_de: '' });
  let intentos = v.intentos, llamo = false, cambiando = false;
  try {
    const objeto = await env.FOTOS.get(llavePortada(f.producto_id));
    if (!objeto) { await detener('La portada aprobada no está en el almacén de fotos.'); return fin(false); }
    const bytes = await objeto.arrayBuffer();
    const huella = await huellaDe(bytes);
    // La misma imagen aprobada otra vez: ya se atendió, no se manda dos veces.
    if (v.huella === huella && v.estado !== 'pendiente' && v.estado !== 'omitida') {
      await poner({ portada_fecha: f.portada_fecha, intentos: 0, no_antes_de: '' });
      return fin(false);
    }
    // Primera vez que se ve: si la portada ya estaba en el almacén al publicar, `publicar` la subió y mandarla la duplicaría.
    if (!v.huella && objeto.uploaded && f.publicado_en && objeto.uploaded.toISOString() <= f.publicado_en) {
      await poner({ estado: 'de_origen', huella, portada_fecha: f.portada_fecha, intentos: 0, no_antes_de: '' });
      return fin(false);
    }
    let picture = v.picture_id, enviada = v.enviada_en !== '';
    const nuestras = lista(v.nuestras);
    if (v.huella !== huella) {
      picture = ''; enviada = false; intentos = 1;
      if (!await poner({ estado: 'pendiente', huella, picture_id: '', enviada_en: '', intentos, error: '' }, false)) return fin(false);
    }
    if (intentos > MAX_INTENTOS) { await detener(`Se intentó ${MAX_INTENTOS} veces sin terminar. ${v.error}`.trim()); return fin(false); }

    llamo = true;
    const mirar = async () => decidir(await leerPublicacionML(env, id), { picture, enviada, antes: lista(v.fotos_antes), nuestras });
    let paso = await mirar();
    if (paso.tipo === 'cambiar' && !picture) {
      picture = await subirFoto(env, bytes, objeto.httpMetadata?.contentType || 'image/jpeg', AbortSignal.timeout(PLAZO_MS));
      nuestras.push(picture);
      if (!await poner({ picture_id: picture, nuestras: JSON.stringify(nuestras) }, false)) return fin(true, true);
      paso = await mirar();   // subir tarda: alguien pudo cambiar las fotos en Mercado Libre mientras tanto
    }
    if (paso.tipo === 'esperar') { await poner({ estado: 'pendiente', error: '', intentos: intentos - 1, no_antes_de: iso(Date.now() + HORA_MS) }); return fin(true); }
    if (paso.tipo === 'omitir') { await poner({ estado: 'omitida', error: paso.motivo, intentos: 0, no_antes_de: paso.hasta }); return fin(true); }
    const puesta = { estado: 'puesta', portada_fecha: f.portada_fecha, puesta_en: iso(), enviada_en: '', intentos: 0, no_antes_de: '' };
    if (paso.tipo === 'ya') { await poner({ ...puesta, error: paso.nota }); return fin(true); }

    // Última comprobación, en la misma sentencia que deja escrita la intención: turno vigente, interruptor encendido y la misma portada todavía aprobada.
    const { meta } = await env.DB.prepare(
      `update ml_portadas_vivas set enviada_en = ?1, fotos_antes = ?2, actualizado_en = ?1 where ml_item_id = ?3 and turno = ?4
         and exists (select 1 from config where clave = 'ml_portada_viva_activo' and valor = '1')
         and exists (select 1 from ml_publicaciones m join productos p on p.id = m.producto_id
           where m.ml_item_id = ?3 and ${APTA} and coalesce(p.portada_fecha, '') = ?5)`,
    ).bind(iso(), JSON.stringify(paso.antes), id, turno, f.portada_fecha).run();
    if (!meta.changes) { await poner({ estado: 'pendiente', intentos: intentos - 1, no_antes_de: '' }); return fin(true); }

    const fotos = [picture, ...paso.conservar];
    cambiando = true;
    const respuesta = await ponerFotos(env, id, fotos);
    cambiando = false;
    const quedo: string[] = (Array.isArray(respuesta?.pictures) ? respuesta.pictures : []).map((x: any) => String(x?.id ?? ''));
    let nota = '';
    if (quedo.length && quedo[0] !== picture) {
      if (fotos.includes(quedo[0])) nota = 'Mercado Libre aceptó la portada pero no la dejó como foto principal: revísala en Mercado Libre.';
      else if (quedo[0]) { picture = quedo[0]; nuestras.push(picture); }   // ML le dio otro id a lo que se acaba de mandar
    }
    if (quedo.length && quedo.length < fotos.length) nota = `Mercado Libre dejó ${quedo.length} de ${fotos.length} fotos: revísala en Mercado Libre.`;
    await poner({ ...puesta, picture_id: picture, nuestras: JSON.stringify(nuestras), error: nota });
    return fin(true);
  } catch (error) {
    const { clase, texto } = clasificar(error);
    console.error(JSON.stringify({ mensaje: 'portada en publicación viva', item: id, clase, error: texto.slice(0, 200) }));
    // ML contestó que no (no fue un silencio): el cambio no se hizo, y la próxima foto principal distinta la habrá puesto una persona.
    const negado = cambiando && error instanceof ErrorML && error.status < 500 ? { enviada_en: '' } : {};
    if (clase === 'pausa') await poner({ ...negado, estado: 'pendiente', intentos: intentos - 1, error: texto, no_antes_de: iso(Date.now() + HORA_MS) });
    else if (clase === 'definitivo' || intentos >= MAX_INTENTOS) await detener(texto);
    else await poner({ ...negado, estado: 'pendiente', error: texto, no_antes_de: iso(Date.now() + HORA_MS * 2 ** (intentos - 1)) });
    // Un 403 puede ser de la cuenta y no de la publicación: no se detiene una tras otra en la misma corrida.
    return fin(llamo, clase !== 'definitivo' || (error as ErrorML).status === 403);
  }
}

/** Cron de Mercado Libre: pone la portada aprobada en pocas publicaciones vivas por corrida, las marcadas por ML primero. Nunca lanza. */
export async function cambiarPortadasVivas(env: Env): Promise<void> {
  try {
    const { activo, solo } = await configPortadaViva(env);
    if (!activo) return;
    const { results } = await env.DB.prepare(
      `select m.ml_item_id, m.producto_id, m.publicado_en, coalesce(p.portada_fecha, '') as portada_fecha
       from ml_publicaciones m join productos p on p.id = m.producto_id left join ml_portadas_vivas v on v.ml_item_id = m.ml_item_id
       where m.ml_item_id is not null and ${APTA} and (?1 = '' or p.codigo = ?1)
         and (v.ml_item_id is null or (v.no_antes_de <= ?2 and (v.estado in ('pendiente', 'omitida') or v.portada_fecha <> coalesce(p.portada_fecha, ''))))
       order by case when ${MARCADA_POR_ML} then 0 else 1 end, p.precio desc, m.ml_item_id limit ${CANDIDATAS}`,
    ).bind(solo, iso()).all<Candidata>();
    let hechas = 0;
    for (const f of results) {
      if (hechas >= LOTE) return;
      const { llamo, alto } = await atender(env, f);
      if (alto) return;
      if (llamo) hechas++;
    }
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'portadas en publicaciones vivas', error: String(error).slice(0, 200) }));
  }
}

/**
 * Al publicar con portada: se anota cuál es, para no mandarla otra vez y para saber cuál quitar si después cambia. `desde` = cuándo empezó a publicarse:
 * si la aprobaron después, la fecha queda vacía y el cron compara la imagen. Nunca lanza: la publicación ya existe.
 */
export async function anotarPortadaDeOrigen(env: Env, productoId: string, itemId: string, portada: { bytes: ArrayBuffer; id: string }, desde: string): Promise<void> {
  try {
    await env.DB.prepare(
      `insert into ml_portadas_vivas (ml_item_id, producto_id, estado, portada_fecha, huella, picture_id, nuestras, puesta_en, actualizado_en)
       values (?1, ?2, 'de_origen', coalesce((select portada_fecha from productos where id = ?2 and portada_estado = 'lista' and portada_fecha <= ?7), ''), ?3, ?4, ?5, ?6, ?6)
       on conflict (ml_item_id) do nothing`,
    ).bind(itemId, productoId, await huellaDe(portada.bytes), portada.id, JSON.stringify([portada.id]), iso(), desde).run();
  } catch (error) { console.error(JSON.stringify({ mensaje: 'portada de origen sin anotar', item: itemId, error: String(error).slice(0, 200) })); }
}

/* ---------- lo que ve y hace gerencia en /mercadolibre ---------- */

/** Columnas y unión para la lista de /mercadolibre (`m` = ml_publicaciones). */
export const COLUMNAS_PORTADA_VIVA = `v.estado as pv_estado, v.portada_fecha as pv_fecha, v.nuestras as pv_nuestras, v.puesta_en as pv_puesta_en,
  v.intentos as pv_intentos, v.error as pv_error, v.actualizado_en as pv_en`;
export const UNION_PORTADA_VIVA = 'left join ml_portadas_vivas v on v.ml_item_id = m.ml_item_id';

export interface AvisoPortada { texto: string; en: string; mal: boolean; regresar: boolean; reintentar: boolean }

/** Cómo va el cambio de foto de una publicación, en palabras de la persona; null si no hay nada que decir. */
export function avisoPortada(f: Record<string, any>, cfg: ConfigPortadaViva): AvisoPortada | null {
  const di = (texto: string, mas: Partial<AvisoPortada> = {}): AvisoPortada => ({ texto, en: '', mal: false, regresar: false, reintentar: false, ...mas });
  const viva = f.estado === 'activa' || f.estado === 'pausada';
  const aprobada = f.portada_estado === 'lista';
  const turno = leToca(cfg, f.codigo);
  const PRONTO = 'se manda sola a Mercado Libre en una de las próximas revisiones (cada 15 minutos).';
  if (!f.pv_estado) {
    if (!turno || !aprobada || f.estado !== 'activa') return null;
    return f.estado_fisico !== 'nuevo' ? di('Ya no es grado A: conserva sus fotos y la portada no se manda.') : di(`Su portada aprobada ${PRONTO}`);
  }
  if (!viva) return null;
  const regresar = f.pv_puesta_en !== '' && lista(f.pv_nuestras).length > 0;
  if (!aprobada && regresar && (f.pv_estado !== 'de_origen' || f.pv_fecha)) {
    return di('La portada que lleva ya no está aprobada, pero sigue en Mercado Libre: quítala con «Regresar la foto anterior».', { mal: true, regresar });
  }
  if (!aprobada && f.pv_estado === 'de_origen' && f.pv_fecha) return di('Se publicó con una portada que ya no está aprobada: quítala en Mercado Libre.', { mal: true });
  const nueva = aprobada && f.pv_fecha !== (f.portada_fecha ?? '') && turno ? ` La portada cambió: la nueva ${PRONTO}` : '';
  switch (f.pv_estado) {
    case 'puesta': return di(`Foto principal cambiada por la portada.${f.pv_error ? ` ${f.pv_error}` : ''}${nueva}`, { en: f.pv_puesta_en, mal: !!f.pv_error, regresar });
    case 'regresada': return di(`Se quitó la portada y volvió la foto anterior.${nueva}`, { en: f.pv_en, reintentar: aprobada && !nueva });
    case 'detenida': return di(`No se cambió la foto principal: ${f.pv_error}${nueva}`, { mal: true, regresar, reintentar: aprobada && !nueva });
    case 'omitida': return di(f.pv_error);
    case 'pendiente': {
      if (!aprobada) return null;
      if (!turno) return di('Falta mandar su portada: el cambio automático no está encendido para esta pieza.', { regresar });
      return f.pv_error ? di(`Todavía no se cambia la foto principal (${f.pv_error}). Se vuelve a intentar sola.`, { regresar }) : di(`Su portada aprobada ${PRONTO}`, { regresar });
    }
    default: return nueva ? di(nueva.trim()) : null;
  }
}

const filaDe = (env: Env, productoId: string) => env.DB.prepare(
  `select v.*, m.estado as publicacion, coalesce(p.portada_fecha, '') as fecha_actual
   from ml_publicaciones m join productos p on p.id = m.producto_id join ml_portadas_vivas v on v.ml_item_id = m.ml_item_id where m.producto_id = ?`,
).bind(productoId).first<Fila & { publicacion: string; fecha_actual: string }>();
const OCUPADA = 'Se está cambiando la foto en este momento. Intenta en unos minutos.';

/**
 * POST /api/ml/portada/:pieza/regresar: quita la portada que puso la app y deja las demás fotos en su orden. Lo pide gerencia, una publicación a la vez;
 * funciona con el interruptor apagado (apagarlo y deshacer es justo cuando hace falta). Solo una portada aprobada después de esto se vuelve a mandar sola.
 */
export async function regresarFoto(env: Env, productoId: string): Promise<Response> {
  const f = await filaDe(env, productoId);
  if (!f || !f.puesta_en || !lista(f.nuestras).length) return Response.json({ error: 'Esta publicación no lleva una portada puesta por la app.' }, { status: 404 });
  if (f.publicacion !== 'activa' && f.publicacion !== 'pausada') return Response.json({ error: 'La publicación ya no está viva en Mercado Libre.' }, { status: 409 });
  const id = f.ml_item_id, turno = crypto.randomUUID();
  const { meta } = await env.DB.prepare("update ml_portadas_vivas set turno = ?, no_antes_de = ? where ml_item_id = ? and (turno = '' or no_antes_de <= ?)")
    .bind(turno, iso(Date.now() + TURNO_MS), id, iso()).run();
  if (!meta.changes) return Response.json({ error: OCUPADA }, { status: 409 });
  try {
    const antes = fotosDe(await leerPublicacionML(env, id));
    const quedan = antes.filter((x) => !lista(f.nuestras).includes(x));
    if (!quedan.length) {
      await guardar(env, id, turno, { no_antes_de: f.no_antes_de });
      return Response.json({ error: 'La portada es la única foto de la publicación: sube otra en Mercado Libre antes de quitarla.' }, { status: 409 });
    }
    const estaba = quedan.length < antes.length;
    if (estaba) await ponerFotos(env, id, quedan);
    await guardar(env, id, turno, { estado: 'regresada', portada_fecha: f.fecha_actual, picture_id: '', enviada_en: '', puesta_en: '', intentos: 0, error: '', no_antes_de: '' });
    return Response.json({ mensaje: estaba ? 'Listo: la foto anterior volvió a ser la principal en Mercado Libre.' : 'La portada ya no estaba en Mercado Libre: no se cambió nada.' });
  } catch (error) {
    await guardar(env, id, turno, { no_antes_de: f.no_antes_de });
    return respuestaError(error, 'Mercado Libre no dejó regresar la foto.');
  }
}

/** POST /api/ml/portada/:pieza/reintentar: vuelve a formar una detenida o regresada. No llama a ML: la toma el cron, si el interruptor está encendido. */
export async function reintentarPortada(env: Env, productoId: string): Promise<Response> {
  const { meta } = await env.DB.prepare(
    `update ml_portadas_vivas set estado = 'pendiente', intentos = 0, error = '', picture_id = '', enviada_en = '', no_antes_de = '', actualizado_en = ?1
     where ml_item_id = (select ml_item_id from ml_publicaciones where producto_id = ?2) and estado in ('detenida', 'regresada') and (turno = '' or no_antes_de <= ?1)`,
  ).bind(iso(), productoId).run();
  if (!meta.changes) return Response.json({ error: 'No hay nada que reintentar en esta publicación.' }, { status: 409 });
  return Response.json({ mensaje: (await configPortadaViva(env)).activo ? 'Se intenta en una de las próximas revisiones (cada 15 minutos).'
    : 'Quedó pendiente: se manda cuando enciendas el cambio automático en el Centro de mando.' });
}
