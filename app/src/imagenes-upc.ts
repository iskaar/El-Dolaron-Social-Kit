import { normalizarUpc } from '../public/upc.js';
import { paginasParaImagen } from './analisis.ts';
import { COLUMNAS_FOTO, GRADO_A, abrirFoto, fotoOficialActiva, llaveOficial, type FotosDePieza } from './foto-oficial.ts';

interface Referencia {
  upc: string; tcin: string; url: string; nombre: string; upc_fuente: string;
  confirmado_por: string; confirmado_en: string;
}

const json = (cuerpo: unknown, status = 200) => Response.json(cuerpo, { status, headers: { 'cache-control': 'no-store' } });
const enlace = (tcin: string) => `https://www.target.com/p/-/A-${tcin}`;
const imagenValida = (valor: unknown): valor is string => {
  if (typeof valor !== 'string' || valor.length > 2000) return false;
  try {
    const u = new URL(valor);
    return u.protocol === 'https:' && u.hostname === 'target.scene7.com' && !u.username && !u.password && !u.port
      && u.pathname.startsWith('/is/image/Target/');
  } catch { return false; }
};
const referencia = (r: Referencia) => ({
  url: r.url, nombre: r.nombre, origen: 'target', enlace: r.tcin ? enlace(r.tcin) : '', tcin: r.tcin,
  codigo_verificado: !!r.upc_fuente, confirmada: !!r.confirmado_en,
});

async function leerCuerpo(cuerpo: ReadableStream<Uint8Array> | null, maximo: number) {
  if (!cuerpo) throw new Error('Falta el cuerpo.');
  const lector = cuerpo.getReader(), partes: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await lector.read();
    if (done) break;
    bytes += value.length;
    if (bytes > maximo) { await lector.cancel(); throw new Error('Cuerpo demasiado grande.'); }
    partes.push(value);
  }
  if (!bytes) throw new Error('Cuerpo vacío.');
  return new Blob(partes);
}
const leerTexto = async (cuerpo: ReadableStream<Uint8Array> | null, maximo: number) => (await leerCuerpo(cuerpo, maximo)).text();
const leerJson = async (cuerpo: ReadableStream<Uint8Array> | null, maximo: number) => JSON.parse(await leerTexto(cuerpo, maximo));

const FOTO_MAX_BYTES = 6 * 1024 * 1024;

// #413: valida también la autoridad original: URL borra el puerto explícito :443.
export const httpsValida = (valor: unknown): valor is string => {
  if (typeof valor !== 'string' || valor.length > 2000 || /[\\\s]/.test(valor) || !/^https:\/\/[^/?#]+/i.test(valor)) return false;
  try {
    const u = new URL(valor);
    const autoridad = /^https:\/\/([^/?#\\]+)/i.exec(valor)![1];
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password && !u.port && !/[:@]/.test(autoridad);
  } catch { return false; }
};

async function abrirHttps(url: string, accept: string, redirecciones: number) {
  const signal = AbortSignal.timeout(10_000);
  for (let salto = 0; ; salto++) {
    if (!httpsValida(url)) throw new Error('URL HTTPS inválida.');
    const respuesta = await fetch(url, {
      redirect: 'manual', signal,
      headers: { 'user-agent': 'ElDolaron-escaner/1.0 (+https://eldolaron.com)', accept },
    });
    if (![301, 302, 303, 307, 308].includes(respuesta.status)) return { respuesta, url };
    const destino = respuesta.headers.get('location')?.trim();
    await respuesta.body?.cancel();
    if (!destino || destino.includes('\\') || salto >= redirecciones) throw new Error('Redirección de imagen inválida.');
    url = /^[a-z][a-z0-9+.-]*:/i.test(destino) ? destino
      : destino.startsWith('//') ? `https:${destino}` : new URL(destino, url).href;
  }
}

/** #413: comparte los límites de descarga; Target conserva su política sin redirecciones. */
export async function descargarImagen(url: string, redirecciones = 0) {
  const { respuesta } = await abrirHttps(url, 'image/*', redirecciones);
  const tipo = respuesta.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  // #1161: solo formatos de foto; un SVG trae scripts y se abriría en el origen del personal o del portal.
  if (respuesta.status !== 200 || !/^image\/(?:jpeg|jpg|png|webp|gif|avif)$/.test(tipo)
      || Number(respuesta.headers.get('content-length')) > FOTO_MAX_BYTES) {
    await respuesta.body?.cancel();
    throw new Error('Respuesta de imagen inválida.');
  }
  return { cuerpo: await leerCuerpo(respuesta.body, FOTO_MAX_BYTES), tipo };
}

/** Caché por referencia; la reserva condicional en R2 evita dos descargas simultáneas. */
async function fotoDeReferencia(r: Referencia, env: Env) {
  const key = await llaveOficial(r.upc, r.url);
  const hasta = Date.now() + 15_000;
  while (Date.now() < hasta) {
    const foto = await env.FOTOS.get(key);
    if (foto && !foto.customMetadata?.pendiente) return { key, foto };
    await foto?.body.cancel();
    if (foto && Number(foto.customMetadata?.pendiente) > Date.now()) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      continue;
    }
    // Una reserva abandonada vence; un fallo se libera para el siguiente escaneo o confirmación.
    const reserva = await env.FOTOS.put(key, crypto.randomUUID(), {
      onlyIf: foto ? { etagMatches: foto.etag } : { etagDoesNotMatch: '*' },
      customMetadata: { pendiente: String(Date.now() + 15_000) },
    });
    if (!reserva) continue;
    try {
      // Pide a Scene7 la copia 1200×1200 para no guardar miniaturas de 400×400 que Mercado Libre rechaza.
      const grande = ampliarUrlTarget(r.url);
      const { cuerpo, tipo } = await descargarImagen(grande ?? r.url)
        .catch((e) => (grande && grande !== r.url ? descargarImagen(r.url) : Promise.reject(e)));
      await env.FOTOS.put(key, cuerpo, { onlyIf: { etagMatches: reserva.etag }, httpMetadata: { contentType: tipo } });
    } catch (error) {
      await env.FOTOS.put(key, crypto.randomUUID(), { onlyIf: { etagMatches: reserva.etag }, customMetadata: { pendiente: '0' } });
      throw error;
    }
  }
  throw new Error('La imagen sigue descargándose. Reintenta al escanear.');
}

/** Piezas de El Dolarón con ese UPC y sin foto. Variantes con ceros para usar el índice productos_upc, no ltrim (recorre la tabla). */
async function piezasSinFoto(upc: string, env: Env): Promise<string[]> {
  const claves = Array.from({ length: 15 - upc.length }, (_, i) => upc.padStart(upc.length + i, '0'));
  const { results } = await env.DB.prepare(`select id from productos where upc in (${claves.map(() => '?').join(', ')})
    and propietario = 'dolaron' and foto_key = '' and estado_analisis <> 'descartado'`).bind(...claves).all<{ id: string }>();
  return results.map((r) => r.id);
}

/** Solo añade foto: ni análisis, ni precio, ni stock. La confirmación queda en D1 para reintentar. */
export async function guardarImagenComoFoto(upc: string, env: Env): Promise<void> {
  try {
    const r = await env.DB.prepare(`select i.* from imagenes_upc i join manifiesto m on m.upc = i.upc and m.tcin = i.tcin
      where i.upc = ? and i.confirmado_en <> ''`).bind(normalizarUpc(upc)).first<Referencia>();
    if (!r || !imagenValida(r.url)) return;
    const { key, foto } = await fotoDeReferencia(r, env);
    const bytes = await foto.arrayBuffer();
    const results = (await piezasSinFoto(r.upc, env)).map((id) => ({ id }));
    for (const { id } of results) {
      const fotoKey = `fotos/${id}.jpg`;
      const creada = await env.FOTOS.put(fotoKey, bytes, {
        onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: foto.httpMetadata, customMetadata: { imagen_upc: key },
      });
      // Recupera un put cuyo UPDATE falló o cuya referencia cambió; nunca pisa una foto propia en vuelo.
      if (!creada) {
        const existente = await env.FOTOS.get(fotoKey);
        await existente?.body.cancel();
        if (!existente?.customMetadata?.imagen_upc) continue;
        if (existente.customMetadata.imagen_upc !== key && !await env.FOTOS.put(fotoKey, bytes, {
          onlyIf: { etagMatches: existente.etag }, httpMetadata: foto.httpMetadata, customMetadata: { imagen_upc: key },
        })) continue;
      }
      // «Ropa» con referencia confirmada tampoco debe entrar a la cola que renombra prendas.
      // #423: la imagen oficial ya viene limpia: 'original' (el check de la migración 042 no admite otro valor) la saca de la cola de recortes.
      await env.DB.prepare(`update productos set foto_key = ?, actualizado_en = ?,
          recorte_estado = 'original', recorte_fecha = null, recorte_revision = null,
          ropa_ia_estado = case when categoria = 'ropa' and nombre = 'Ropa' and ropa_ia_estado is null then 'descartado' else ropa_ia_estado end
        where id = ? and ltrim(upc, '0') = ? and propietario = 'dolaron' and foto_key = '' and estado_analisis <> 'descartado'
          and exists (select 1 from imagenes_upc i join manifiesto m on m.upc = i.upc and m.tcin = i.tcin
            where i.upc = ? and i.url = ? and i.tcin = ? and i.confirmado_en <> '')`)
        .bind(fotoKey, new Date().toISOString(), id, r.upc, r.upc, r.url, r.tcin).run();
    }
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'imagen confirmada sin foto', upc, error: error instanceof Error ? error.message.slice(0, 200) : 'error desconocido' }));
  }
}

/** #413: rellena piezas viejas de una en una, sin barrer productos ni atascarse por una imagen fallida. */
export async function procesarRellenoImagenes(env: Env): Promise<void> {
  // #524/#532: toda candidata que nadie confirmó a mano entra al mismo lote.
  await env.DB.prepare(`update imagenes_upc set confirmado_por = 'sistema', confirmado_en = ?
    where confirmado_en = '' and exists (select 1 from manifiesto m where m.upc = imagenes_upc.upc and m.tcin = imagenes_upc.tcin)`)
    .bind(new Date().toISOString()).run();
  const { results } = await env.DB.prepare(`select upc, confirmado_en from imagenes_upc
    where confirmado_en > coalesce((select valor from config where clave = 'imagenes_relleno_hasta'), '')
    order by confirmado_en limit 20`).all<{ upc: string; confirmado_en: string }>();
  for (const fila of results) {
    await guardarImagenComoFoto(fila.upc, env);
    // El helper registra el fallo; el siguiente escaneo o confirmación reintentará esa pieza.
    await env.DB.prepare(`insert into config (clave, valor) values ('imagenes_relleno_hasta', ?)
      on conflict (clave) do update set valor = excluded.valor`).bind(fila.confirmado_en).run();
  }
}

const PIEZAS_OFICIALES_POR_CORRIDA = 20;
const FORMATO_UNIVERSAL = /^image\/(?:jpeg|jpg|png)$/;   // WhatsApp y las vistas previas de los enlaces no muestran WebP

/** #513: deja la imagen oficial en R2 lista para ir primero: en JPEG o PNG y, si la guardada es una miniatura, la copia grande. Lanza si no se puede. */
async function prepararOficial(r: Referencia, env: Env): Promise<void> {
  const { key, foto } = await fotoDeReferencia(r, env);
  const dim = dimensionesImagen(new Uint8Array(await foto.arrayBuffer()));
  const sirve = FORMATO_UNIVERSAL.test(foto.httpMetadata?.contentType ?? '');
  if (sirve && (!dim || Math.min(dim.ancho, dim.alto) >= LADO_MINIMO_ML)) return;
  const grande = new URL(ampliarUrlTarget(r.url)!);
  grande.searchParams.set('fmt', 'jpeg');
  const nueva = await descargarImagen(grande.href).catch(() => null);
  if (nueva && FORMATO_UNIVERSAL.test(nueva.tipo)) {
    await env.FOTOS.put(key, nueva.cuerpo, { onlyIf: { etagMatches: foto.etag }, httpMetadata: { contentType: nueva.tipo } });
  } else if (!sirve) throw new Error('La imagen oficial no está en JPEG ni PNG.');
}

/** #513: piezas `p` de El Dolarón con foto cuyo UPC tiene una imagen `i` confirmada. La usan el cron y la muestra de /cm. */
const PIEZAS_CON_REFERENCIA = `from imagenes_upc i
    join manifiesto m on m.upc = i.upc and m.tcin = i.tcin join productos p on ltrim(p.upc, '0') = i.upc
    where i.confirmado_en <> '' and p.propietario = 'dolaron' and p.foto_key <> '' and p.estado_analisis <> 'descartado'`;

/**
 * #513: por cada pieza con foto y una imagen oficial confirmada anota si tiene dos fotos (`foto_oficial` = URL de la oficial) o si su foto ya es
 * esa imagen (''). Solo escribe esa columna: no toca `foto_key`, la foto propia ni lo que usa Mercado Libre. Apagado por omisión
 * (`foto_oficial_activo` en /cm). Repetible: una pieza ya evaluada no vuelve a salir hasta que cambie su referencia o se retome su foto.
 */
export async function procesarFotosOficiales(env: Env): Promise<void> {
  if (!await fotoOficialActiva(env)) return;
  const fallida = `error:${new Date().toISOString().slice(0, 10)}`;   // lo que falló hoy se reintenta mañana y no ocupa el lote
  const { results } = await env.DB.prepare(`select p.id, p.foto_key, p.actualizado_en, i.* ${PIEZAS_CON_REFERENCIA}
      and (p.foto_oficial is null or p.foto_oficial not in ('', i.url, ?))
    order by i.confirmado_en desc, p.id limit ?`).bind(fallida, PIEZAS_OFICIALES_POR_CORRIDA)
    .all<Referencia & { id: string; foto_key: string; actualizado_en: string }>();
  const listas = new Map<string, boolean>();
  for (const p of results) {
    if (!listas.has(p.upc)) {
      listas.set(p.upc, imagenValida(p.url) && await prepararOficial(p, env).then(() => true, (error) => {
        console.error(JSON.stringify({ mensaje: 'imagen oficial sin preparar', upc: p.upc, error: error instanceof Error ? error.message.slice(0, 200) : 'error desconocido' }));
        return false;
      }));
    }
    let valor = fallida;
    if (listas.get(p.upc)) {
      const actual = await env.FOTOS.get(p.foto_key);
      await actual?.body.cancel();
      const deFuera = actual?.customMetadata?.imagen_upc || actual?.customMetadata?.imagen_busqueda;
      valor = !actual ? fallida : deFuera ? '' : p.url;
    }
    // `actualizado_en`: si retomaron la foto mientras tanto, no se anota nada y la siguiente corrida la vuelve a mirar.
    await env.DB.prepare('update productos set foto_oficial = ? where id = ? and foto_key = ? and actualizado_en = ?')
      .bind(valor, p.id, p.foto_key, p.actualizado_en).run();
  }
}

const PIEZAS_DE_MUESTRA = 12;

/**
 * Solo lectura: piezas que enseñarían otra foto primero con «Imagen oficial primero» encendido, sin exigir el interruptor ni la copia en R2.
 * Fuera quedan las que el cron anotaría como '' (su foto ya vino de fuera) y las que piden la foto de la tienda primero.
 * ponytail: recorre las llaves de `fotos/` en R2 en cada toque (una llamada por cada mil o menos); si tarda, anotar el origen de la foto en D1.
 */
export async function muestraFotosOficiales(env: Env) {
  const { results } = await env.DB.prepare(`select p.id, p.codigo, p.nombre, p.foto_key, i.url ${PIEZAS_CON_REFERENCIA}
      and ${GRADO_A} and p.foto_primero is null and coalesce(p.foto_oficial, '-') <> ''`)
    .all<{ id: string; codigo: string; nombre: string; foto_key: string; url: string }>();
  const propias = new Set<string>();
  let cursor: string | undefined;
  do {
    const pagina = await env.FOTOS.list({ prefix: 'fotos/', include: ['customMetadata'], cursor });
    for (const o of pagina.objects) if (!o.customMetadata?.imagen_upc && !o.customMetadata?.imagen_busqueda) propias.add(o.key);
    cursor = pagina.truncated ? pagina.cursor : undefined;
  } while (cursor);
  const cambian = results.filter((p) => propias.has(p.foto_key) && imagenValida(p.url));
  const total = cambian.length;
  const piezas = [];
  while (cambian.length && piezas.length < PIEZAS_DE_MUESTRA) {
    const [p] = cambian.splice(Math.floor(Math.random() * cambian.length), 1);
    piezas.push({ id: p.id, codigo: p.codigo, nombre: p.nombre, oficial: p.url });
  }
  return { total, piezas };
}

const VERIFICACION = 'Target pidió verificación. Abre «Ver producto original», guarda la imagen y usa «Subir foto», o toma una.';
const PAUSA_MS = 30 * 60_000;
// ponytail: pausa por isolate; si Target bloquea seguido, guardarla en D1 para todos los isolates.
let pausaTargetHasta = 0;
/** Solo para pruebas. */
export const reiniciarPausaTarget = () => { pausaTargetHasta = 0; };
const meta = (html: string, propiedad: string) => {
  for (const [etiqueta] of html.matchAll(/<meta\b[^>]*>/g)) {
    if (etiqueta.includes(`property="${propiedad}"`)) return /content="([^"]*)"/.exec(etiqueta)?.[1] ?? '';
  }
  return '';
};
const entidades = (texto: string) => texto.replace(/&(amp|quot|apos|lt|gt|#\d+|#x[0-9a-f]+);/gi, (original, entidad: string) => {
  const e = entidad.toLowerCase();
  if (!e.startsWith('#')) return ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[e] ?? original;
  const codigo = e.startsWith('#x') ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return codigo > 0 && codigo <= 0x10ffff ? String.fromCodePoint(codigo) : original;
});

const atributo = (etiqueta: string, nombre: string) =>
  new RegExp(`\\s${nombre}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(etiqueta)?.slice(1).find((v) => v !== undefined) ?? '';

function metadato(html: string, propiedad: string) {
  for (const [etiqueta] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if ((atributo(etiqueta, 'property') || atributo(etiqueta, 'name')).toLowerCase() === propiedad) return entidades(atributo(etiqueta, 'content'));
  }
  return '';
}

function productoJsonLd(html: string): { imagen: string; nombre: string } | null {
  for (const [, etiqueta, contenido] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (atributo(` ${etiqueta}`, 'type').toLowerCase() !== 'application/ld+json') continue;
    try {
      const pendientes: unknown[] = [JSON.parse(contenido)];
      while (pendientes.length) {
        const dato = pendientes.pop();
        if (!dato || typeof dato !== 'object') continue;
        if (Array.isArray(dato)) { pendientes.push(...dato); continue; }
        const p = dato as Record<string, unknown>;
        if ([p['@type']].flat().some((tipo) => tipo === 'Product' || tipo === 'https://schema.org/Product')) {
          const imagen = [p.image].flat()[0];
          const url = typeof imagen === 'string' ? imagen : (imagen as { url?: unknown; contentUrl?: unknown } | null)?.url
            ?? (imagen as { contentUrl?: unknown } | null)?.contentUrl;
          if (typeof url === 'string') return { imagen: url, nombre: typeof p.name === 'string' ? p.name : '' };
        }
        pendientes.push(...Object.values(p));
      }
    } catch { /* Una página puede tener otro bloque Product válido. */ }
  }
  return null;
}

export async function candidataDePagina(pagina: string) {
  const { respuesta, url } = await abrirHttps(pagina, 'text/html', 3);
  if (respuesta.status !== 200) { await respuesta.body?.cancel(); return null; }
  const html = await leerTexto(respuesta.body, 3_000_000);
  const producto = productoJsonLd(html);
  for (const imagen of [metadato(html, 'og:image'), producto?.imagen]) {
    if (!imagen) continue;
    let absoluta: string;
    try { absoluta = new URL(imagen, url).href; } catch { continue; }
    if (!httpsValida(absoluta)) continue;
    const sitio = new URL(url).hostname;
    const titulo = metadato(html, 'og:title') || producto?.nombre || entidades(/<title\b[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '') || sitio;
    return { imagen: absoluta, pagina: url, titulo: titulo.trim().slice(0, 200), sitio };
  }
  return null;
}

/** #413/#718: foto de una sola pieza desde una URL externa. Put condicional en R2 y UPDATE solo si sigue sin foto. */
async function guardarFotoPieza(env: Env, id: string, cuerpo: Blob, tipo: string, url: string): Promise<'ok' | 'ocupada' | 'cambio'> {
  const fotoKey = `fotos/${id}.jpg`;
  const creada = await env.FOTOS.put(fotoKey, cuerpo, {
    onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: tipo }, customMetadata: { imagen_busqueda: url },
  });
  if (!creada) {
    const existente = await env.FOTOS.get(fotoKey);
    await existente?.body.cancel();
    // #413: recupera un UPDATE fallido de esta URL; una foto propia nunca se reemplaza.
    if (existente?.customMetadata?.imagen_busqueda !== url) return 'ocupada';
  }
  const { meta } = await env.DB.prepare(`update productos set foto_key = ?, actualizado_en = ?,
      recorte_estado = 'original', recorte_fecha = null, recorte_revision = null,
      ropa_ia_estado = case when categoria = 'ropa' and nombre = 'Ropa' and ropa_ia_estado is null then 'descartado' else ropa_ia_estado end
    where id = ? and propietario = 'dolaron' and foto_key = '' and estado_analisis <> 'descartado'`)
    .bind(fotoKey, new Date().toISOString(), id).run();
  return meta.changes ? 'ok' : 'cambio';
}

/** #413: solo /admin, después de verificar host, rol y propietario en el Worker. */
export async function rutaImagenPieza(request: Request, env: Env, pathname: string): Promise<Response | null> {
  const ruta = /^\/api\/borradores\/([^/]+)\/imagen(\/buscar)?$/.exec(pathname);
  if (!ruta) return null;
  if (request.method !== (ruta[2] ? 'POST' : 'PUT')) return json({ error: 'Método no permitido.' }, 405);
  const id = ruta[1];
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return json({ error: 'Identificador inválido.' }, 400);
  const pieza = await env.DB.prepare(`select nombre, marca, upc, foto_key from productos
    where id = ? and propietario = 'dolaron' and estado_analisis <> 'descartado'`)
    .bind(id).first<{ nombre: string; marca: string; upc: string | null; foto_key: string }>();
  if (!pieza) return json({ error: 'Pieza no encontrada.' }, 404);
  if (pieza.foto_key !== '') return json({ error: 'La pieza ya tiene foto.' }, 409);

  if (ruta[2]) {
    if (!env.VERTEX_API_KEY && !env.GEMINI_API_KEY && !env.GEMINI2_API_KEY) return json({ error: 'Falta la llave de Gemini (VERTEX_API_KEY, GEMINI_API_KEY o GEMINI2_API_KEY) para buscar imágenes.' }, 503);
    if (!pieza.nombre.trim()) return json({ error: 'Guarda el nombre de la pieza antes de buscar.' }, 400);
    try {
      const paginas = await paginasParaImagen([pieza.marca, pieza.nombre, pieza.upc].filter(Boolean).join(' '), env);
      const resultados = await Promise.allSettled(paginas.filter(httpsValida).map(candidataDePagina));
      const vistas = new Set<string>();
      const candidatas = resultados.flatMap((r) => {
        if (r.status !== 'fulfilled' || !r.value || vistas.has(r.value.imagen)) return [];
        vistas.add(r.value.imagen);
        return [r.value];
      }).slice(0, 3);
      return json({ candidatas });
    } catch {
      return json({ error: 'La búsqueda no respondió. Reintenta o sube una foto.' }, 502);
    }
  }

  const datos = await leerJson(request.body, 4096).catch(() => null) as { imagen?: unknown } | null;
  if (!httpsValida(datos?.imagen)) return json({ error: 'Usa una URL HTTPS sin credenciales ni puerto.' }, 400);
  const fotoKey = `fotos/${id}.jpg`;
  try {
    const { cuerpo, tipo } = await descargarImagen(datos.imagen, 3);
    const resultado = await guardarFotoPieza(env, id, cuerpo, tipo, datos.imagen);
    if (resultado === 'ocupada') return json({ error: 'La pieza ya tiene otra foto. Recarga la ficha.' }, 409);
    return resultado === 'ok' ? json({ id, foto_key: fotoKey }) : json({ error: 'La pieza cambió o ya tiene foto. Recarga la ficha.' }, 409);
  } catch {
    return json({ error: 'No se pudo guardar la imagen. Reintenta o sube una foto.' }, 502);
  }
}

/** Referencia confirmada por «sistema» (#532). No pisa una decisión ya tomada para el mismo TCIN; true si cambió algo. */
async function guardarReferencia(env: Env, upc: string, tcin: string, url: string, nombre: string, upcFuente: string): Promise<boolean> {
  const { meta } = await env.DB.prepare(`insert into imagenes_upc (upc, tcin, url, nombre, upc_fuente, confirmado_por, confirmado_en)
    select ?, ?, ?, ?, ?, ?, ? where exists (select 1 from manifiesto where upc = ? and tcin = ?)
    on conflict (upc) do update set tcin = excluded.tcin, url = excluded.url, nombre = excluded.nombre,
      upc_fuente = excluded.upc_fuente, confirmado_por = excluded.confirmado_por, confirmado_en = excluded.confirmado_en
    where imagenes_upc.tcin <> excluded.tcin or imagenes_upc.confirmado_en = ''`)
    .bind(upc, tcin, url, nombre.trim().slice(0, 200), upcFuente, 'sistema', new Date().toISOString(), upc, tcin).run();
  return meta.changes > 0;
}

// #718: UPCitemdb (plan gratuito, sin llave) devuelve la imagen de Target por UPC sin raspar Target.
// Plan DEV ($99/mes, 20,000/día): llave en /prod/v1/ con la variable UPCITEMDB_KEY (aún no existe ni se usa).
const UPCITEMDB = 'https://api.upcitemdb.com/prod/trial/lookup';
// El plan de prueba da 100 consultas al día (límite real del proveedor: se calibra aquí). Un solo contador diario en D1:
//  - el relleno del cron se detiene en 50 y deja el resto al escaneo;
//  - el escaneo (UPC nuevo #965 y respaldo de imagen #718) llega hasta 95; los 5 últimos son margen del propio proveedor.
const PRESUPUESTO_RELLENO_UPCITEMDB = 50;
const PRESUPUESTO_ESCANEO_UPCITEMDB = 95;
const POR_CORRIDA_UPCITEMDB = 5;
const REINTENTO_SIN_RESULTADO_DIAS = 30;
const TIEMPO_ESCANEO_UPCITEMDB_MS = 4_000; // el escaneo no espera más: sin respuesta, el flujo de siempre
let pausaUpcitemdbMs = 10_000; // el plan gratuito da 429 en ráfagas
/** Solo para pruebas. */
export const pausarUpcitemdbPor = (ms: number) => { pausaUpcitemdbMs = ms; };
/** Solo para pruebas. */
export const PRESUPUESTOS_UPCITEMDB = { relleno: PRESUPUESTO_RELLENO_UPCITEMDB, escaneo: PRESUPUESTO_ESCANEO_UPCITEMDB };
const claveConsultas = () => `upcitemdb_consultas_${new Date().toISOString().slice(0, 10)}`;

/** Gasta una consulta del día en D1 (atómico); false si se llegó al tope de quien pregunta. */
async function gastarConsultaUpcitemdb(env: Env, tope: number): Promise<boolean> {
  const clave = claveConsultas();
  const { meta } = await env.DB.prepare(`insert into config (clave, valor) values (?, '1')
    on conflict (clave) do update set valor = cast(cast(valor as integer) + 1 as text) where cast(valor as integer) < ?`)
    .bind(clave, tope).run();
  if (!meta.changes) return false;
  await env.DB.prepare("delete from config where clave like 'upcitemdb_consultas_%' and clave < ?").bind(clave).run();
  return true;
}

/** Un 429 o una respuesta que no es 200 no cuenta como consulta usada. */
const devolverConsultaUpcitemdb = (env: Env) => env.DB.prepare(
  "update config set valor = cast(max(cast(valor as integer) - 1, 0) as text) where clave = ?").bind(claveConsultas()).run();

/** UPC sin imagen utilizable: no se vuelve a consultar durante 30 días. */
const marcarSinImagen = (env: Env, upc: string) => env.DB.prepare(`insert into config (clave, valor) values (?, ?)
  on conflict (clave) do update set valor = excluded.valor`).bind(`upcitemdb_sin_${upc}`, new Date().toISOString().slice(0, 10)).run();

interface Hallazgo { imagen: string; titulo: string; model: string }

const avisarModelo = (upc: string, tcin: string, h: Hallazgo) => {
  if (h.model && h.model !== tcin) console.warn(JSON.stringify({ mensaje: 'upcitemdb: model distinto al TCIN del manifiesto', upc, tcin, model: h.model }));
};

type ItemUpcitemdb = Record<string, unknown>;

/** El primer item con UPC/EAN igual al pedido; null si no hay; 'alto' si hay que dejar de consultar (límite, error, sin presupuesto). */
async function pedirUpcitemdb(upc: string, env: Env, tope: number, ms: number): Promise<ItemUpcitemdb | null | 'alto'> {
  if (!await gastarConsultaUpcitemdb(env, tope)) return 'alto';
  try {
    // Al normalizar, un UPC-A de 12 dígitos con cero inicial queda en 11.
    const respuesta = await fetch(`${UPCITEMDB}?upc=${upc.padStart(12, '0')}`, {
      redirect: 'manual', signal: AbortSignal.timeout(ms),
      headers: { 'user-agent': 'ElDolaron-escaner/1.0 (+https://eldolaron.com)', accept: 'application/json' },
    });
    if (respuesta.status !== 200) {
      await respuesta.body?.cancel();
      await devolverConsultaUpcitemdb(env);
      console.warn(JSON.stringify({ mensaje: 'upcitemdb no respondió', status: respuesta.status }));
      return 'alto';
    }
    const datos = await leerJson(respuesta.body, 500_000) as { code?: string; items?: ItemUpcitemdb[] };
    if (datos.code === 'EXCEED_LIMIT') { await devolverConsultaUpcitemdb(env); return 'alto'; }
    const item = datos.code === 'OK' ? datos.items?.[0] : undefined;
    return item && [item.upc, item.ean].some((c) => typeof c === 'string' && normalizarUpc(c) === upc) ? item : null;
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'upcitemdb fallido', upc, error: error instanceof Error ? error.message.slice(0, 200) : 'error desconocido' }));
    return 'alto';
  }
}

/** Hallazgo con UPC verificado, null si no hay imagen (queda marcado) o 'alto' si hay que dejar de consultar (límite, error). */
async function consultarUpcitemdb(upc: string, env: Env, tope: number): Promise<Hallazgo | null | 'alto'> {
  const item = await pedirUpcitemdb(upc, env, tope, 10_000);
  if (item === 'alto') return item;
  const imagenes = Array.isArray(item?.images) ? item.images.filter(httpsValida) : [];
  // Regla automática conservadora (#718): solo entra sola la imagen scene7; otras fuentes quedan para «Buscar imagen» en /admin.
  const imagen = imagenes.find(imagenValida);
  if (!item || !imagen) { await marcarSinImagen(env, upc); return null; }
  return { imagen, titulo: typeof item.title === 'string' ? item.title : '', model: typeof item.model === 'string' ? item.model : '' };
}

/**
 * #965: precio de lista en dólares (centavos) de la oferta de Target, 0 si no hay oferta confiable.
 * Decisión de gerencia del 27/11 (Issue #965): el precio de lista es el `price` de la oferta de Target (su precio vigente);
 * no se usa `list_price`. Cambiar la regla es cambiar este único cálculo.
 */
export function precioListaUsd(item: ItemUpcitemdb): number {
  const ofertas = Array.isArray(item.offers) ? item.offers as Array<Record<string, unknown>> : [];
  const oferta = ofertas.find((o) => typeof o?.merchant === 'string' && /^target\b/i.test(o.merchant.trim()) && Number(o.price) > 0);
  if (!oferta) return 0;
  return Math.round(Number(oferta.price) * 100);
}

/**
 * #965: lo que UPCitemdb sabe de un UPC que escaneamos y no está en el manifiesto, o null si no es confiable
 * (sin resultado, otro UPC, sin imagen scene7, sin oferta de Target con precio) o si no se pudo preguntar.
 * Respeta la marca de 30 días «sin resultado» y el tope del escaneo; espera pocos segundos.
 */
async function fichaUpcitemdb(upc: string, env: Env) {
  if (!/^\d{6,14}$/.test(upc)) return null;
  const desde = new Date(Date.now() - REINTENTO_SIN_RESULTADO_DIAS * 86_400_000).toISOString().slice(0, 10);
  if (await env.DB.prepare('select 1 from config where clave = ? and valor > ?').bind(`upcitemdb_sin_${upc}`, desde).first()) return null;
  const item = await pedirUpcitemdb(upc, env, PRESUPUESTO_ESCANEO_UPCITEMDB, TIEMPO_ESCANEO_UPCITEMDB_MS);
  if (item === 'alto') return null;
  const imagen = Array.isArray(item?.images) ? item.images.find(imagenValida) : undefined;
  const precioUsd = item ? precioListaUsd(item) : 0;
  const texto = (valor: unknown, largo: number) => typeof valor === 'string' ? valor.trim().slice(0, largo) : '';
  const titulo = texto(item?.title, 200);
  if (!item || !imagen || !precioUsd || !titulo) { await marcarSinImagen(env, upc); return null; }
  const model = texto(item.model, 12);
  return { titulo, marca: texto(item.brand, 60), categoria: texto(item.category, 80), tcin: /^\d{1,12}$/.test(model) ? model : '', imagen, precioUsd };
}

/**
 * #965: guarda en `manifiesto` (origen 'upcitemdb') el UPC que la hoja no trae, con la imagen que la misma consulta devolvió,
 * para que la captura siga por el camino del manifiesto. No pisa un renglón de la hoja. false = flujo de siempre.
 */
export async function registrarUpcDesconocido(upc: string, env: Env): Promise<boolean> {
  const f = await fichaUpcitemdb(upc, env);
  if (!f) return false;
  try {
    await env.DB.prepare(`insert into manifiesto (upc, descripcion, departamento, precio_usd, tcin, marca, origen, actualizado_en)
      values (?, ?, ?, ?, ?, ?, 'upcitemdb', ?) on conflict (upc) do nothing`)
      .bind(upc, f.titulo, f.categoria, f.precioUsd, f.tcin, f.marca, new Date().toISOString()).run();
    await guardarReferencia(env, upc, f.tcin, f.imagen, f.titulo, upc);
    return true;
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'upcitemdb sin guardar', upc, error: error instanceof Error ? error.message.slice(0, 200) : 'error desconocido' }));
    return false;
  }
}

/** Escaneo: Target falló; solo una imagen scene7 con UPC coincidente se acepta, con la misma forma de respuesta. */
async function respaldoUpcitemdb(upc: string, tcin: string, env: Env, ctx: ExecutionContext): Promise<Response | null> {
  const h = await consultarUpcitemdb(upc, env, PRESUPUESTO_ESCANEO_UPCITEMDB);
  if (!h || h === 'alto' || !imagenValida(h.imagen)) return null;
  avisarModelo(upc, tcin, h);
  if (await guardarReferencia(env, upc, tcin, h.imagen, h.titulo || upc, upc)) ctx.waitUntil(guardarImagenComoFoto(upc, env));
  const imagen = await imagenGuardada(upc, env);
  return imagen ? json({ imagen }) : null;
}

/** Cron: da la foto a todas las piezas de El Dolarón sin foto con ese UPC. */
async function guardarHallazgo(upc: string, h: Hallazgo, env: Env): Promise<void> {
  const fuente = await env.DB.prepare('select tcin from manifiesto where upc = ?').bind(upc).first<{ tcin: string }>();
  if (fuente && /^\d{1,12}$/.test(fuente.tcin)) {
    // En el manifiesto: la referencia conserva el TCIN de la hoja y el join de guardarImagenComoFoto sigue valiendo.
    avisarModelo(upc, fuente.tcin, h);
    await guardarReferencia(env, upc, fuente.tcin, h.imagen, h.titulo || upc, upc);
    await guardarImagenComoFoto(upc, env);
    return;
  }
  const { cuerpo, tipo } = await descargarImagen(h.imagen, 3);
  for (const id of await piezasSinFoto(upc, env)) await guardarFotoPieza(env, id, cuerpo, tipo, h.imagen);
}

/**
 * #718: hasta 5 UPC por corrida de piezas listas sin foto (con stock primero), una consulta a la vez y con pausa.
 * Las que ya tienen referencia confirmada las atiende procesarRellenoImagenes.
 */
export async function procesarRellenoUpcitemdb(env: Env): Promise<void> {
  const usadas = await env.DB.prepare('select valor from config where clave = ?').bind(claveConsultas()).first<{ valor: string }>();
  if (Number(usadas?.valor ?? 0) >= PRESUPUESTO_RELLENO_UPCITEMDB) return;
  const desde = new Date(Date.now() - REINTENTO_SIN_RESULTADO_DIAS * 86_400_000).toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(`select ltrim(upc, '0') as codigo, max(stock > 0) as con_stock, max(creado_en) as creado
    from productos where propietario = 'dolaron' and estado_analisis = 'listo' and foto_key = '' and upc <> ''
      and not exists (select 1 from config where clave = 'upcitemdb_sin_' || ltrim(productos.upc, '0') and valor > ?)
    group by ltrim(upc, '0') order by con_stock desc, creado desc limit 25`).bind(desde).all<{ codigo: string }>();
  const validos = results.map((r) => r.codigo).filter((c) => /^\d{6,14}$/.test(c));
  for (const c of results.map((r) => r.codigo)) if (!validos.includes(c)) await marcarSinImagen(env, c);
  // ponytail: si 25 referencias confirmadas fallan para siempre, ocupan el lote; entonces subir el límite o marcarlas.
  const conReferencia = validos.length ? new Set((await env.DB.prepare(`select i.upc from imagenes_upc i
    join manifiesto m on m.upc = i.upc and m.tcin = i.tcin
    where i.confirmado_en <> '' and i.upc in (${validos.map(() => '?').join(', ')})`).bind(...validos).all<{ upc: string }>()).results.map((r) => r.upc)) : new Set<string>();
  let consultadas = 0;
  for (const upc of validos.filter((c) => !conReferencia.has(c)).slice(0, POR_CORRIDA_UPCITEMDB)) {
    if (consultadas++) await new Promise((resolve) => setTimeout(resolve, pausaUpcitemdbMs));
    const h = await consultarUpcitemdb(upc, env, PRESUPUESTO_RELLENO_UPCITEMDB);
    if (h === 'alto') return;
    if (!h) continue;
    try {
      await guardarHallazgo(upc, h, env);
      if ((await piezasSinFoto(upc, env)).length) await marcarSinImagen(env, upc);
    } catch (error) {
      console.error(JSON.stringify({ mensaje: 'imagen de upcitemdb sin foto', upc, error: error instanceof Error ? error.message.slice(0, 200) : 'error desconocido' }));
      await marcarSinImagen(env, upc);
    }
  }
}

/** La foto propia tiene prioridad, incluso si se agotó el stock. Nunca busca en piezas de FEP. */
export async function imagenGuardada(upc: string, env: Env) {
  const propia = await env.DB.prepare(`select id, nombre from productos
    where ltrim(upc, '0') = ? and propietario = 'dolaron' and foto_key <> '' and estado_analisis <> 'descartado'
    order by actualizado_en desc limit 1`).bind(upc).first<{ id: string; nombre: string }>();
  if (propia) return { url: `/api/manifiesto/${upc}/imagen/catalogo`, nombre: propia.nombre, origen: 'catalogo', confirmada: true };
  const r = await env.DB.prepare(`select i.* from imagenes_upc i join manifiesto m on m.upc = i.upc and m.tcin = i.tcin
    where i.upc = ?`).bind(upc).first<Referencia>();
  if (!r) return null;
  // #532: la imagen de Target siempre se asigna sola; una candidata vieja sin confirmar se confirma al leerla.
  if (!r.confirmado_en) {
    const ahora = new Date().toISOString();
    const { meta } = await env.DB.prepare(`update imagenes_upc set confirmado_por = 'sistema', confirmado_en = ?
      where upc = ? and confirmado_en = '' and exists (select 1 from manifiesto m where m.upc = imagenes_upc.upc and m.tcin = imagenes_upc.tcin)`)
      .bind(ahora, upc).run();
    if (meta.changes) return referencia({ ...r, confirmado_por: 'sistema', confirmado_en: ahora });
  }
  return referencia(r);
}

/** Se llama después de verificar host, sesión y rol en el Worker. */
export async function rutaImagenUpc(request: Request, env: Env, pathname: string, correo: string, ctx: ExecutionContext): Promise<Response | null> {
  const ruta = /^\/api\/manifiesto\/([^/]+)\/imagen(\/catalogo)?$/.exec(pathname);
  if (!ruta) return null;
  let upc = '';
  try { upc = normalizarUpc(decodeURIComponent(ruta[1])); } catch { /* se rechaza abajo */ }
  if (!upc) return json({ error: 'Código de barras inválido.' }, 400);
  if (ruta[2]) {
    if (request.method !== 'GET') return json({ error: 'Método no permitido.' }, 405);
    const pieza = await env.DB.prepare(`select ${COLUMNAS_FOTO} from productos p
      where ltrim(upc, '0') = ? and propietario = 'dolaron' and foto_key <> '' and estado_analisis <> 'descartado'
      order by actualizado_en desc limit 1`).bind(upc).first<FotosDePieza>();
    const foto = pieza && await abrirFoto(env, pieza);
    return foto ? new Response(foto.body, { headers: { 'content-type': foto.httpMetadata?.contentType || 'image/jpeg', 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' } })
      : json({ error: 'Foto no encontrada.' }, 404);
  }
  if (!['GET', 'POST', 'PUT'].includes(request.method)) return json({ error: 'Método no permitido.' }, 405);
  if (request.method === 'GET') return json({ imagen: await imagenGuardada(upc, env) });
  if (request.method === 'POST') {
    const guardada = await imagenGuardada(upc, env);
    if (guardada) return json({ imagen: guardada });
  }
  const fuente = await env.DB.prepare('select tcin from manifiesto where upc = ?').bind(upc).first<{ tcin: string }>();
  if (!fuente || !/^\d{1,12}$/.test(fuente.tcin)) return json({ error: 'No hay enlace del proveedor. Toma o sube una foto.' }, 404);

  if (request.method === 'PUT') {
    const cuerpo = await leerJson(request.body, 4096).catch(() => null) as { url?: unknown; tcin?: unknown } | null;
    if (!cuerpo || typeof cuerpo.url !== 'string') return json({ error: 'Datos de imagen inválidos.' }, 400);
    if (cuerpo.tcin !== fuente.tcin) return json({ error: 'La imagen cambió. Vuelve a buscarla.' }, 409);
    const { meta } = await env.DB.prepare(`update imagenes_upc set confirmado_por = ?, confirmado_en = ?
      where upc = ? and url = ? and tcin = ? and exists (select 1 from manifiesto m where m.upc = imagenes_upc.upc and m.tcin = imagenes_upc.tcin)`)
      .bind(correo, new Date().toISOString(), upc, cuerpo.url, cuerpo.tcin).run();
    if (meta.changes) ctx.waitUntil(guardarImagenComoFoto(upc, env));
    return meta.changes ? json({ imagen: await imagenGuardada(upc, env) }) : json({ error: 'La imagen cambió. Vuelve a buscarla.' }, 409);
  }

  const deTarget = await consultarTarget(upc, fuente, env, ctx);
  // #718: si Target no da la imagen (reto, 404, sin og:image, pausa), UPCitemdb antes de pedir foto a mano.
  if (![422, 502, 503].includes(deTarget.status)) return deTarget;
  return await respaldoUpcitemdb(upc, fuente.tcin, env, ctx) ?? deTarget;
}

async function consultarTarget(upc: string, fuente: { tcin: string }, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (Date.now() < pausaTargetHasta) return json({ error: VERIFICACION }, 503);
  try {
    // Una consulta por UPC, solo al escanearlo y luego en caché: volumen de persona, no de crawler.
    const respuesta = await fetch(enlace(fuente.tcin), {
      redirect: 'manual', signal: AbortSignal.timeout(10_000),
      headers: { 'user-agent': 'ElDolaron-escaner/1.0 (+https://eldolaron.com)', accept: 'text/html' },
    });
    const html = respuesta.status === 200 || respuesta.status === 403 || respuesta.status === 429
      ? await leerTexto(respuesta.body, 3_000_000) : (await respuesta.body?.cancel(), '');
    // Target usa HUMAN («mantén presionado»). No se resuelve: se pausa y lo hace una persona.
    if (respuesta.status === 403 || respuesta.status === 429 || /px-captcha|press\s*&(amp;)?\s*hold/i.test(html)) {
      pausaTargetHasta = Date.now() + PAUSA_MS;
      console.warn(JSON.stringify({ mensaje: 'target pidió verificación', status: respuesta.status }));
      return json({ error: VERIFICACION }, 503);
    }
    if (respuesta.status === 404) return json({ error: 'Target ya no tiene este producto. Toma o sube una foto.' }, 422);
    if (respuesta.status !== 200) return json({ error: 'No se pudo abrir el producto en Target. Toma o sube una foto.' }, 502);
    const codigos = new Set([...html.matchAll(/"primary_barcode":"(\d{6,14})"/g)].map((m) => normalizarUpc(m[1])));
    const datos = {
      image_url: entidades(meta(html, 'og:image')),
      title: entidades(meta(html, 'og:title') || /id="pdp-product-title-id"[^>]*>([^<]+)/.exec(html)?.[1] || ''),
      // Más de un código en la página es ambiguo: queda para revisión manual.
      barcode: codigos.size === 1 ? [...codigos][0] : '',
    };
    if (!imagenValida(datos.image_url) || !datos.title.trim() || (datos.barcode && datos.barcode !== upc)) {
      return json({ error: 'La página no tiene una imagen válida para este código. Toma o sube una foto.' }, 422);
    }
    // Si cambió la hoja o alguien confirmó mientras llegaba HTTP, no se pisa su decisión.
    // #532: la imagen de Target se confirma sola siempre (confirmado_por = 'sistema') y pasa a ser la foto de las piezas sin foto;
    // si la página trae un código distinto al escaneado ya se rechazó arriba.
    const guardada = await guardarReferencia(env, upc, fuente.tcin, datos.image_url, datos.title, datos.barcode);
    if (guardada) ctx.waitUntil(guardarImagenComoFoto(upc, env));
    const imagen = await imagenGuardada(upc, env);
    return imagen ? json({ imagen }) : json({ error: 'El enlace cambió. Vuelve a escanear.' }, 409);
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'búsqueda de imagen fallida', error: error instanceof Error ? error.message.slice(0, 200) : 'error desconocido' }));
    return json({ error: 'La búsqueda no respondió. Toma o sube una foto.' }, 502);
  }
}

const LADO_MINIMO_ML = 500;
const LADO_PORTADA = 1200;

/** Ancho y alto de un JPEG, PNG o WebP a partir de su encabezado; null si no se reconoce (#1064). */
export function dimensionesImagen(b: Uint8Array): { ancho: number; alto: number } | null {
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
      && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { ancho: v.getUint32(16), alto: v.getUint32(20) };
  }
  if (b.length >= 30 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
      && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === 'VP8X') return { ancho: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), alto: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (chunk === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
      return { ancho: (b[26] | (b[27] << 8)) & 0x3fff, alto: (b[28] | (b[29] << 8)) & 0x3fff };
    }
    if (chunk === 'VP8L' && b[20] === 0x2f) {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { ancho: (bits & 0x3fff) + 1, alto: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  if (b.length >= 11 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marca = b[i + 1];
      if (marca === 0xff) { i++; continue; }
      if (marca >= 0xc0 && marca <= 0xcf && marca !== 0xc4 && marca !== 0xc8 && marca !== 0xcc) {
        return { alto: (b[i + 5] << 8) | b[i + 6], ancho: (b[i + 7] << 8) | b[i + 8] };
      }
      i += marca === 0x01 || (marca >= 0xd0 && marca <= 0xd9) ? 2 : 2 + ((b[i + 2] << 8) | b[i + 3]);
    }
  }
  return null;
}

/** Pide a Scene7 de Target una copia de 1200×1200 cuando la guardada resultó de 400×400 (#1064). */
export function ampliarUrlTarget(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== 'target.scene7.com' || !u.pathname.startsWith('/is/image/Target/')) return null;
    u.searchParams.set('wid', String(LADO_PORTADA));
    u.searchParams.set('hei', String(LADO_PORTADA));
    u.searchParams.set('qlt', '90');
    return u.toString();
  } catch { return null; }
}

/**
 * Si una foto marcada `oficial` (Target) resultó de < 500 px (p. ej. 400×400), intenta bajar la versión 1200×1200 desde Scene7 y
 * guardarla como `extras/{id}/01.jpg`; si falla o sigue chica, reencola la pieza para que `procesarPortadas` genere una portada nueva
 * (al dejar `portada_revision` no nula la pasada de «oficial» no vuelve a marcarla). Devuelve true si quedó lista en `extras/`.
 */
export async function mejorarFotoOficial(env: Env, id: string, upc: string | null): Promise<boolean> {
  const ahora = new Date().toISOString();
  const claveUpc = (upc ?? '').trim().replace(/^0+/, '');
  if (claveUpc) {
    const ref = await env.DB.prepare(
      `select i.url from imagenes_upc i join manifiesto m on m.upc = i.upc and m.tcin = i.tcin
       where i.upc = ? and i.confirmado_en <> '' limit 1`,
    ).bind(claveUpc).first<{ url: string }>();
    const grande = ref?.url ? ampliarUrlTarget(ref.url) : null;
    if (grande) {
      try {
        const { cuerpo } = await descargarImagen(grande, 0);
        const bytes = await cuerpo.arrayBuffer();
        const dim = dimensionesImagen(new Uint8Array(bytes));
        if (!dim || (dim.ancho >= LADO_MINIMO_ML && dim.alto >= LADO_MINIMO_ML)) {
          let portada = bytes;
          if (env.IMAGES) {
            const salida = await (env.IMAGES as any).input(new Response(bytes).body)
              .transform({ width: LADO_PORTADA, height: LADO_PORTADA, fit: 'pad', background: '#FFFFFF' })
              .output({ format: 'image/jpeg', quality: 90 });
            const stream = salida instanceof Response ? salida.body : salida.response().body;
            if (stream) portada = await new Response(stream).arrayBuffer();
          }
          const puesta = await env.FOTOS.put(`extras/${id}/01.jpg`, portada, {
            onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'image/jpeg' },
          });
          if (puesta) {
            await env.DB.prepare(
              `update productos set portada_estado = 'lista', portada_origen = 'ia', portada_fecha = ?, portada_revision = ?
               where id = ? and portada_estado = 'oficial' and estado_analisis <> 'descartado'`,
            ).bind(ahora, JSON.stringify({ ok: true, problemas: [], intentos: 0, fuente: 'target_1200' }), id).run();
            return true;
          }
        }
      } catch { /* cae a regeneración con IA */ }
    }
  }
  await env.DB.prepare(
    `update productos set portada_estado = null, portada_origen = null, portada_fecha = ?, portada_revision = ?
     where id = ? and portada_estado = 'oficial' and estado_analisis <> 'descartado'`,
  ).bind(ahora, JSON.stringify({ ok: false, problemas: ['Foto oficial menor a 500 px: reencolada para portada 1200×1200.'], intentos: 0 }), id).run();
  return false;
}
