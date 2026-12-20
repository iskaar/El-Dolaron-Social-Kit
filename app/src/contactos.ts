// Registro de contactos de WhatsApp (Issue #1045). Teléfono, fechas, tienda elegida, anuncio de origen y dos banderas;
// nunca texto de mensajes, nombre de perfil ni ctwa_clid. Lo escribe solo POST /api/asistente/contacto (detrás del token).
import { telefonoDe } from './pedidos.ts';
import { esTienda, TIENDAS } from './cuentas.ts';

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

/** Borrado a petición de una persona (ARCO): el renglón y sus marcas de grupo. Lo llama POST /api/contactos/borrar (solo gerencia). */
export async function borrarContacto(db: D1Database, id: number): Promise<void> {
  await db.batch([
    db.prepare('delete from contactos_wa_grupo where contacto_id = ?').bind(id),
    db.prepare('delete from contactos_wa where id = ?').bind(id),
  ]);
}

/**
 * «No registrar» (la persona pidió no ser registrada): vacía todo salvo teléfono/bsuid, borra sus marcas de grupo y deja `no_registrar = 1`,
 * que `registrarContacto` respeta (no vuelve a escribir nada) y `limpiarContactos` conserva. Una sola `batch`.
 */
export async function noRegistrarContacto(db: D1Database, id: number): Promise<void> {
  await db.batch([
    db.prepare('delete from contactos_wa_grupo where contacto_id = ?').bind(id),
    db.prepare(`update contactos_wa set primer_mensaje = '', ultimo_mensaje = '', tienda = '', anuncio_id = '', anuncio_tipo = '',
      clic_grupo_en = '', clic_grupo_tienda = '', escalo_en = '', token_grupo = '', no_registrar = 1 where id = ?`).bind(id),
  ]);
}

// ---- Lectura para gerencia (PR D) ----
export const POR_PAGINA = 50;
export const CSV_MAX = 5000;
const SI_NO = ['', 'si', 'no'];
const EN_GRUPO = `exists (select 1 from contactos_wa_grupo g where g.contacto_id = w.id and g.salio_en = '')`;
const ES_SOCIO = `(w.telefono <> '' and exists (select 1 from clientes c where c.telefono = w.telefono))`;   // solo sí/no: nunca datos del socio

export type FiltrosContactos = { tienda: string; anuncio: string; clicGrupo: string; enGrupo: string; q: string; pagina: number };

/** Filtros de la URL; null = alguno no es válido (400). `q` solo cuenta por sus dígitos. */
export function filtrosContactos(url: URL): FiltrosContactos | null {
  const p = (k: string) => url.searchParams.get(k) ?? '';
  const f = { tienda: p('tienda'), anuncio: p('anuncio'), clicGrupo: p('clic_grupo'), enGrupo: p('en_grupo'),
    q: p('q').replace(/\D/g, '').slice(0, 15), pagina: Math.max(1, Math.floor(Number(p('pagina'))) || 1) };
  if ((f.tienda && !esTienda(f.tienda)) || ![f.anuncio, f.clicGrupo, f.enGrupo].every((v) => SI_NO.includes(v))) return null;
  return f;
}

function dondeDe(f: FiltrosContactos): { donde: string; datos: string[] } {
  const c: string[] = ['1 = 1'], datos: string[] = [];
  if (f.tienda) { c.push('w.tienda = ?'); datos.push(f.tienda); }
  if (f.anuncio) c.push(f.anuncio === 'si' ? `w.anuncio_id <> ''` : `w.anuncio_id = ''`);
  if (f.clicGrupo) c.push(f.clicGrupo === 'si' ? `w.clic_grupo_en <> ''` : `w.clic_grupo_en = ''`);
  if (f.enGrupo) c.push(f.enGrupo === 'si' ? EN_GRUPO : `not ${EN_GRUPO}`);
  if (f.q) { c.push('w.telefono like ?'); datos.push(`%${f.q}%`); }   // solo dígitos: sin comodines que escapar
  return { donde: c.join(' and '), datos };
}

/** Hora de la tienda (UTC-6), como tickets.csv: «2026-12-01 09:30». */
const fechaTienda = (iso: string) => iso ? new Date(Date.parse(iso) - 6 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ') : '';

export type FilaContacto = {
  id: number; telefono: string; primer_mensaje: string; ultimo_mensaje: string; tienda: string; anuncio_tipo: string; anuncio_id: string;
  clic_grupo: string; clic_grupo_tienda: string; escalo: string; socio: boolean; no_registrar: boolean;
  grupos: { tienda: string; desde: string; salio: string }[];   // fechas de tienda (día); `salio` vacío = sigue en el grupo
};

/** Una página (o hasta `limite` para el CSV) por último mensaje descendente, el total que coincide y los totales de toda la tabla. */
export async function listarContactos(db: D1Database, f: FiltrosContactos, limite = POR_PAGINA, saltar = 0) {
  const { donde, datos } = dondeDe(f);
  const [{ results }, coinciden, totales] = await Promise.all([
    db.prepare(`select w.id, w.telefono, w.primer_mensaje, w.ultimo_mensaje, w.tienda, w.anuncio_tipo, w.anuncio_id, w.clic_grupo_en, w.clic_grupo_tienda,
        w.escalo_en, w.no_registrar, ${ES_SOCIO} as socio,
        (select group_concat(g.tienda || ' ' || g.verificado_en || ' ' || g.salio_en, ',') from contactos_wa_grupo g where g.contacto_id = w.id) as grupos
      from contactos_wa w where ${donde} order by w.ultimo_mensaje desc, w.id desc limit ? offset ?`).bind(...datos, limite, saltar)
      .all<Record<string, string | number | null>>(),
    db.prepare(`select count(*) as n from contactos_wa w where ${donde}`).bind(...datos).first<{ n: number }>(),
    db.prepare(`select count(*) as contactos, coalesce(sum(w.tienda <> ''), 0) as con_tienda, coalesce(sum(w.clic_grupo_en <> ''), 0) as clic_grupo,
        coalesce(sum(${EN_GRUPO}), 0) as en_grupo, coalesce(sum(${ES_SOCIO}), 0) as socios
      from contactos_wa w where w.no_registrar = 0`).first<Record<string, number>>(),
  ]);
  const contactos: FilaContacto[] = results.map((r) => ({
    id: r.id as number, telefono: r.telefono as string,
    primer_mensaje: fechaTienda(r.primer_mensaje as string), ultimo_mensaje: fechaTienda(r.ultimo_mensaje as string),
    tienda: r.tienda as string, anuncio_tipo: r.anuncio_tipo as string, anuncio_id: r.anuncio_id as string,
    clic_grupo: fechaTienda(r.clic_grupo_en as string), clic_grupo_tienda: r.clic_grupo_tienda as string, escalo: fechaTienda(r.escalo_en as string),
    socio: r.socio === 1, no_registrar: r.no_registrar === 1,
    grupos: String(r.grupos ?? '').split(',').filter(Boolean).map((x) => x.split(' '))
      .map(([tienda, desde, salio]) => ({ tienda, desde: fechaTienda(desde).slice(0, 10), salio: fechaTienda(salio ?? '').slice(0, 10) }))
      .sort((a, b) => a.tienda.localeCompare(b.tienda)),
  }));
  return { totales: totales!, total: coinciden!.n, contactos };
}

// ---- «Quién sí entró al grupo» (PR E): carga manual de la lista de integrantes ----
/** Con menos teléfonos reconocibles que esto la lista se toma como parcial o pegada por error: se marca quién está, pero no quién salió. */
export const MIN_PARA_SALIDAS = 5;
export const TEXTO_GRUPO_MAX = 200_000;   // caracteres; un grupo de 1000 personas con nombre ronda los 40 000

/**
 * Teléfonos de un texto libre: cualquier secuencia con forma de teléfono (con +, espacios, guiones, puntos, paréntesis) por línea o
 * separada por comas, normalizada con `telefonoWa` y sin repetidos. Lo demás (nombres, «~», fechas, avisos) se ignora.
 * Si una línea trae varios números separados por espacios, se prueba cada trozo.
 */
export function telefonosDeTexto(texto: string): string[] {
  const vistos = new Set<string>();
  for (const trozo of texto.split(/[\r\n,;|\t]+/)) {
    for (const m of trozo.match(/\+?\(?\d[\d\s().  ‐-―-]{6,}\d/g) ?? []) {
      const entero = telefonoWa(m);
      for (const t of entero ? [entero] : m.split(/\s+/).map((x) => telefonoWa(x))) if (t) vistos.add(t);
    }
  }
  return [...vistos];
}

export type ResumenGrupo = { tienda: string; leidos: number; contactos: number; no_coinciden: number; nuevos: number; ya_estaban: number;
  salieron: number; salidas_aplicadas: boolean; minimo: number };

/**
 * Cruza `telefonos` con `contactos_wa` y actualiza `contactos_wa_grupo` de esa tienda en una `batch` (atómica, idempotente):
 * los contactos presentes quedan con `verificado_en = ahora` y sin `salio_en`; los marcados antes y ausentes ahora reciben `salio_en`
 * (solo si se leyeron al menos MIN_PARA_SALIDAS teléfonos). Los teléfonos que no son contactos se descartan: no se guardan en ninguna parte.
 * Ambas sentencias leen los contactos por teléfono dentro del propio SQL, así un contacto borrado entre la lectura y la escritura no rompe la `batch`.
 */
export async function cargarGrupo(db: D1Database, tienda: string, telefonos: string[], ahora = Date.now()): Promise<ResumenGrupo> {
  const lista = JSON.stringify(telefonos), en = new Date(ahora).toISOString();
  const [{ results: presentes }, { results: marcas }] = await Promise.all([
    db.prepare(`select id from contactos_wa where no_registrar = 0 and telefono in (select value from json_each(?))`).bind(lista).all<{ id: number }>(),
    db.prepare(`select contacto_id, salio_en from contactos_wa_grupo where tienda = ?`).bind(tienda).all<{ contacto_id: number; salio_en: string }>(),
  ]);
  const aqui = new Set(presentes.map((p) => p.id));
  const activos = marcas.filter((m) => m.salio_en === '').map((m) => m.contacto_id);
  const ya = new Set(activos);
  const aplicar = telefonos.length >= MIN_PARA_SALIDAS;
  const salieron = aplicar ? activos.filter((id) => !aqui.has(id)).length : 0;
  const quienes = `select id from contactos_wa where no_registrar = 0 and telefono in (select value from json_each(?3))`;
  const sentencias = [db.prepare(`insert into contactos_wa_grupo (contacto_id, tienda, verificado_en, salio_en)
      select id, ?1, ?2, '' from contactos_wa where no_registrar = 0 and telefono in (select value from json_each(?3)) and true
      on conflict (contacto_id, tienda) do update set verificado_en = excluded.verificado_en, salio_en = ''`).bind(tienda, en, lista)];
  if (aplicar) sentencias.push(db.prepare(`update contactos_wa_grupo set salio_en = ?2 where tienda = ?1 and salio_en = '' and contacto_id not in (${quienes})`).bind(tienda, en, lista));
  await db.batch(sentencias);
  return { tienda, leidos: telefonos.length, contactos: aqui.size, no_coinciden: telefonos.length - aqui.size,
    nuevos: [...aqui].filter((id) => !ya.has(id)).length, ya_estaban: [...aqui].filter((id) => ya.has(id)).length,
    salieron, salidas_aplicadas: aplicar, minimo: MIN_PARA_SALIDAS };
}

// ---- Recuperación de los últimos 7 días (PR F): eventos del webhook que siguen en el KV de WhatsApp ----
// ponytail: tanda de 15 claves por petición = 1 `list` + 15 `get` + hasta 2 consultas D1 por mensaje (≈ 46 con un mensaje por evento),
// porque el techo de subpeticiones de un Worker en el plan gratuito es 50 (en el de pago es 1000). Si la cuenta es de pago, subir TANDA_IMPORTAR
// (hasta ~200) acorta las peticiones: ~2,000 eventos pasan de 134 a 10. Un solo `list` por petición (límite = tanda) y el cursor de KV viaja tal cual.
export const TANDA_IMPORTAR = 15;
const CURSOR_KV = /^[A-Za-z0-9+/=_-]{1,512}$/;
const BSUID_VALIDO = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * De un evento crudo del webhook (el JSON que guarda `whatsapp/worker.mjs` en `event:*`) saca SOLO lo que acepta `registrarContacto`, uno por mensaje
 * entrante de una persona: teléfono y/o BSUID, hora, tienda si fue un toque `tienda:<clave>` y anuncio si trae `referral`. Nunca texto, nombre ni `ctwa_clid`.
 * Ecos (`smb_message_echoes`), estados, mensajes `system` y cualquier forma inesperada se saltan sin error.
 * ponytail: si una persona llegó primero solo con BSUID y luego con teléfono, quedan dos renglones (igual que en el registro en vivo).
 */
export function contactosDeEvento(evento: unknown): Contacto[] {
  const salida: Contacto[] = [];
  const lista = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
  const o = (x: unknown): Record<string, any> => x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, any> : {};
  for (const entrada of lista(o(evento).entry)) for (const cambio of lista(o(entrada).changes)) {
    if (o(cambio).field !== 'messages') continue;
    for (const mensaje of lista(o(o(cambio).value).messages)) {
      const m = o(mensaje);
      if (typeof m.type !== 'string' || m.type === 'system') continue;
      const hora = Number(m.timestamp);
      const tel = typeof m.from === 'string' ? telefonoWa(m.from) : null;
      const bsuid = typeof m.from_user_id === 'string' && BSUID_VALIDO.test(m.from_user_id) ? m.from_user_id : '';
      if (!Number.isSafeInteger(hora) || hora < 1 || (!tel && !bsuid)) continue;
      const cuerpo: Record<string, unknown> = { hora };
      if (tel) cuerpo.tel = tel;
      if (bsuid) cuerpo.bsuid = bsuid;
      const toque = m.type === 'interactive' && o(m.interactive).type === 'button_reply' ? /^tienda:(\w+)$/.exec(String(o(o(m.interactive).button_reply).id ?? '')) : null;
      if (toque && esTienda(toque[1])) cuerpo.tienda = toque[1];
      const ref = o(m.referral);
      if (typeof ref.source_id === 'string' && /^\d{1,32}$/.test(ref.source_id) && TIPOS_ANUNCIO.includes(ref.source_type)) cuerpo.anuncio = { id: ref.source_id, tipo: ref.source_type };
      const c = contactoDe(cuerpo);
      if (c) salida.push(c);
    }
  }
  return salida;
}

export type ResultadoImportar = { cursor: string; terminado: boolean; leidos: number; contactos: number };

/** UNA tanda: lista hasta TANDA_IMPORTAR claves `event:` desde `cursor`, las lee y registra cada mensaje (idempotente, respeta `no_registrar`). */
export async function importarTanda(env: Env, kv: KVNamespace, cursor?: string): Promise<ResultadoImportar> {
  const pagina = await kv.list({ prefix: 'event:', limit: TANDA_IMPORTAR, cursor: cursor || undefined });
  let contactos = 0;
  for (const { name } of pagina.keys) {
    let evento: unknown = null;
    try { const crudo = await kv.get(name); evento = crudo ? JSON.parse(crudo) : null; } catch { /* ilegible: se salta */ }
    for (const c of contactosDeEvento(evento)) { await registrarContacto(env.DB, c); contactos++; }
  }
  return { cursor: pagina.list_complete ? '' : pagina.cursor, terminado: pagina.list_complete, leidos: pagina.keys.length, contactos };
}

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
/** Sin la migración 096 la tabla no existe: error claro en vez de un 500. */
export const falloContactos = (error: unknown): Response => /no such table/i.test(String(error))
  ? json({ error: 'Falta correr la migración 096 (contactos de WhatsApp) en la base de datos.' }, 503)
  : json({ error: 'No se pudieron leer los contactos.' }, 500);

/** /api/contactos y /api/contactos/*: solo gerencia (cuentas.ts → permiso). El CSV vive en worker.ts, junto a `respuestaCsv`. */
export async function rutaContactos(request: Request, env: Env, url: URL): Promise<Response> {
  const accion = url.pathname.replace(/\/$/, '');
  try {
    if (accion === '/api/contactos' && request.method === 'GET') {
      const f = filtrosContactos(url);
      if (!f) return json({ error: 'Filtro no válido.' }, 400);
      const r = await listarContactos(env.DB, f, POR_PAGINA, (f.pagina - 1) * POR_PAGINA);
      // #1161 (WA-20): las tiendas (clave y nombre) de cuentas.ts, para que la pantalla no las escriba a mano.
      const tiendas = Object.entries(TIENDAS).map(([clave, t]) => ({ clave, nombre: t.nombre }));
      return json({ ...r, pagina: f.pagina, por_pagina: POR_PAGINA, tiendas });
    }
    if (request.method === 'POST' && accion === '/api/contactos/grupo') {
      if (Number(request.headers.get('content-length') ?? 0) > TEXTO_GRUPO_MAX * 4) return json({ error: 'El texto es demasiado grande.' }, 413);
      const texto = await request.text();
      let cuerpo: { tienda?: unknown; texto?: unknown } | null = null;
      try { cuerpo = texto.length <= TEXTO_GRUPO_MAX * 4 ? JSON.parse(texto) : null; } catch { /* cuerpo = null */ }
      if (!cuerpo || typeof cuerpo !== 'object' || !esTienda(cuerpo.tienda) || typeof cuerpo.texto !== 'string') return json({ error: 'Elige la tienda y pega la lista.' }, 400);
      if (cuerpo.texto.length > TEXTO_GRUPO_MAX) return json({ error: 'El texto es demasiado grande.' }, 413);
      const telefonos = telefonosDeTexto(cuerpo.texto);
      if (!telefonos.length) return json({ error: 'No encontré ningún teléfono en el texto pegado.' }, 400);
      return json(await cargarGrupo(env.DB, cuerpo.tienda, telefonos));
    }
    if (request.method === 'POST' && accion === '/api/contactos/importar') {
      const texto = await request.text();
      let cursor: unknown = null;
      try { if (texto.length <= 1000) cursor = texto ? (JSON.parse(texto) as { cursor?: unknown })?.cursor ?? '' : ''; } catch { /* cursor = null */ }
      if (typeof cursor !== 'string' || (cursor && !CURSOR_KV.test(cursor))) return json({ error: 'Cursor no válido.' }, 400);
      if (!env.WHATSAPP_EVENTOS) return json({ error: 'Los mensajes de WhatsApp no están conectados en esta instancia.' }, 503);
      return json(await importarTanda(env, env.WHATSAPP_EVENTOS, cursor));
    }
    if (request.method === 'POST' && (accion === '/api/contactos/borrar' || accion === '/api/contactos/no-registrar')) {
      const texto = await request.text();
      let id: unknown = null;
      try { if (texto.length <= 100) id = (JSON.parse(texto) as { id?: unknown })?.id; } catch { /* id = null */ }
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return json({ error: 'Contacto no válido.' }, 400);
      if (!await env.DB.prepare('select 1 as x from contactos_wa where id = ?').bind(id).first()) return json({ error: 'Ese contacto ya no existe.' }, 404);
      if (accion === '/api/contactos/borrar') await borrarContacto(env.DB, id); else await noRegistrarContacto(env.DB, id);
      return json({ ok: true });
    }
    return json({ error: 'Ruta no encontrada.' }, 404);
  } catch (error) { return falloContactos(error); }
}
