/**
 * Catalogo publico (Issue #204): lo que el sitio eldolaron.com muestra de la tienda.
 * Solo vive en el host publico (HOST_PORTAL); en los hosts del personal estas
 * rutas no existen (caen en el control de Access de siempre). Solo lectura y sin
 * campos internos: ni id, ni costo, ni existencias, ni llave de R2.
 * Sin Cache API: el max-age de 300 s ya protege a D1 y una pieza vendida no debe
 * seguir en el escaparate mas de eso. Lo mismo vale para `bot_grupos_activo` (#1159): apagar el bot
 * en /cm surte efecto en el bot en 5 minutos como maximo. ponytail: caches.default si el trafico lo pide.
 */

import { CLAVES_CATEGORIA } from '../public/categorias.js';
import { TALLAS } from '../public/tallas.js';
import { PUBLICABLE_SIN_EXISTENCIA } from './mercadolibre.ts';
import { TIENDAS, TIENDA_CENTRAL, esTienda } from './cuentas.ts';
import { EN_CAJA_PUBLICADA, cajasPublicas } from './mayoreo.ts';
import { promocionPublica } from './anuncios.ts';
import { COLUMNAS_FOTO, OFICIAL_PRIMERO, abrirFoto, type FotosDePieza } from './foto-oficial.ts';
import { sinAcentosSql, coincidenPalabras, registrarBusqueda } from './busqueda.ts';

const POR_PAGINA = 24;
const DESTACADOS = 6;
const SUGERENCIAS = 5;
const DIAS_DESTACADOS = 14;
export const ORIGEN_SITIO = 'https://eldolaron.com';
const CODIGO = /^ED-\d{1,10}$/;
// Presentable (Issue #220): precio, foto y nombre que se pueda leer. Nombres
// internos = los que parecen codigo de banda ("DAMA 150 12") o llevan precio
// ("Juguetes $49"). Sin campo que lo diga: es un patron de texto.
// Dos formas: todo en mayusculas con numeros, o una palabra seguida solo de numeros/$
// en cualquier caja ("dama 50", "Juguetes $49"; Issue #241: "dama 50" se colaba).
// ponytail: falsos positivos si una pieza real trae mayusculas y numeros ("TV 55 PULGADAS") o es
// marca + modelo ("Xbox 360"); la revision en /admin la deja corregir. Subir a columna `interna` si pasa seguido.
const RESTO_NOMBRE = `ltrim(substr(trim(p.nombre), instr(trim(p.nombre), ' ')))`;
export const NOMBRE_INTERNO = `((p.nombre glob '*[0-9]*' and upper(p.nombre) = p.nombre)
  or (instr(trim(p.nombre), ' ') > 0 and ${RESTO_NOMBRE} glob '[0-9$]*' and not ${RESTO_NOMBRE} glob '*[A-Za-zÁÉÍÓÚÑáéíóúñ]*'))`;
const PRESENTABLE = `p.precio > 0 and p.foto_key <> '' and trim(p.nombre) <> '' and not ${NOMBRE_INTERNO}`;
// Lo mismo que se publica en Mercado Libre, mas presentable: el sitio nunca muestra $0, sin foto ni nombre interno.
// #800: en línea se vende la mercancía de cualquier tienda: hay unidades en Soledad (`p.stock`) o en alguna sucursal (`existencia_tienda`).
// Lo que va dentro de un bulto abierto o cerrado no está en ninguna de las dos: nadie puede separarlo. Mercado Libre NO cambia: su
// PUBLICABLE conserva `p.stock > 0`. Escrito aquí y no con existencias.ts: ese módulo y este se importan en cadena y los dos son constantes.
export const HAY_EN_SUCURSAL = `exists (select 1 from existencia_tienda e where e.producto_id = p.id and e.unidades > 0)`;
export const VENDIBLE = `${PUBLICABLE_SIN_EXISTENCIA} and (p.stock > 0 or ${HAY_EN_SUCURSAL}) and ${PRESENTABLE}`;
// Unidades a la venta en línea (Soledad + sucursales; sin lo que viaja en bultos) y en qué sucursales hay: solo para la marca `ultima` y la ficha.
/** #723: la descripción solo sale de la app si gerencia la aprobó o la escribió; un borrador nunca. */
const DESCRIPCION_APROBADA = `case when p.descripcion_estado in ('ia', 'persona') then p.descripcion else '' end`;
/** #1289: lo aprobado también se busca (`textos` de coincidenPalabras). Los datos cuentan aunque la pieza aún no tenga portada para su tarjeta. */
export const TEXTOS_APROBADOS = [DESCRIPCION_APROBADA, `case when p.caracteristicas_estado in ('ia', 'persona') then p.caracteristicas else '' end`];
const TEXTO_PUBLICO = `${DESCRIPCION_APROBADA} as descripcion,
  case when p.caracteristicas_estado in ('ia', 'persona') and p.portada_estado = 'lista' then p.caracteristicas else '' end as caracteristicas`;
export const A_LA_VENTA = `(p.stock + coalesce((select sum(e.unidades) from existencia_tienda e where e.producto_id = p.id), 0))`;
const SUCURSALES_CON_UNIDADES = `(select group_concat(e.tienda) from existencia_tienda e where e.producto_id = p.id and e.unidades > 0)`;
/** Las columnas que `aPieza` necesita para decir dónde está la pieza y si queda una sola. */
export const COLUMNAS_UBICACION = `${A_LA_VENTA} as a_la_venta, p.stock > 0 as en_soledad, ${SUCURSALES_CON_UNIDADES} as sucursales`;
/** Nombres de las tiendas donde hay unidades a la venta (nunca cuántas): Soledad primero, luego el orden de TIENDAS. */
export function tiendasDe(p: { en_soledad?: unknown; sucursales?: unknown }): string[] {
  const con = new Set(String(p.sucursales ?? '').split(',').filter(esTienda));
  return (Object.keys(TIENDAS) as (keyof typeof TIENDAS)[]).filter((t) => t === TIENDA_CENTRAL ? !!p.en_soledad : con.has(t)).map((t) => TIENDAS[t].nombre);
}

/**
 * Interruptor del bot de grupos (#1159, /cm). Dato público e inocuo. Misma regla que aplicarOverridesEnv (cm.ts, que aquí
 * no se importa: cm.ts importa módulos que dependen de este): el override `env_BOT_GRUPOS_ACTIVO` manda ('' = apagado) y,
 * sin él, la variable de wrangler. Sin ninguno, o con un fallo de D1, queda apagado.
 */
async function botGruposActivo(env: Env): Promise<boolean> {
  try {
    const fila = await env.DB.prepare(`select valor from config where clave = 'env_BOT_GRUPOS_ACTIVO'`).first<{ valor: string }>();
    return (fila ? fila.valor : env.BOT_GRUPOS_ACTIVO) === 'si';
  } catch { return false; }
}

const CORS = {
  'access-control-allow-origin': ORIGEN_SITIO,
  'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};

function json(cuerpo: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': ORIGEN_SITIO, ...extra },
  });
}

function aPieza(p: Record<string, any>, url: URL) {
  const foto = `${url.origin}/api/catalogo/foto/${p.codigo}`;
  return {
    codigo: p.codigo, nombre: p.nombre, marca: p.marca, categoria: p.categoria, talla: p.talla ?? null,
    // #1204: solo en ropa; '' (la IA no pudo decidir) sale como sin clasificar.
    para: (p.categoria === 'ropa' && p.para) || null,
    calzado: p.categoria === 'ropa' && p.calzado !== null ? p.calzado === 1 : null,
    precio: p.precio, precio_lista: p.precio_lista > p.precio ? p.precio_lista : 0,
    // #513: la oficial va primero y la de la tienda después (`foto_tienda`). Con otra URL, porque el navegador guarda cada foto un día. El recorte es
    // de la foto propia: no sale.
    foto: p.oficial_primero ? `${foto}?v=oficial` : foto, ...(p.oficial_primero ? { foto_tienda: `${foto}?propia=1` } : {}),
    recorte: !p.oficial_primero && p.recorte_estado === 'listo' && p.recorte_revision === 'ok' ? `${url.origin}/api/catalogo/recorte/${p.codigo}` : null,
    ...(p.descripcion ? { descripcion: p.descripcion } : {}),
    // #891: la tarjeta la dibuja el navegador con la portada aprobada y estos datos; sin portada no hay tarjeta.
    ...(p.caracteristicas ? { caracteristicas: JSON.parse(p.caracteristicas), tarjeta_foto: `${url.origin}/api/catalogo/portada/${p.codigo}` } : {}),
    llegado_en: String(p.creado_en).slice(0, 10), // solo el dia (Issue #646): "Llego esta semana", sin hora
    tiendas: tiendasDe(p), // #800: en qué tienda está (nombre), nunca cuántas hay
  };
}

/**
 * Lo que mas se vendio en 14 dias y sigue a la venta; si faltan, lo mas nuevo.
 * Con ?orden=precio (Issue #339, «Los más buscados» del sitio): lo de mayor precio, con `ultima` si queda una sola
 * pieza. Solo esa marca, nunca la existencia: el sitio no debe enseñar cuánto inventario hay.
 */
async function destacados(env: Env, url: URL): Promise<Response> {
  if (url.searchParams.get('orden') === 'precio') {
    const filas = await env.DB.prepare(`select p.codigo, p.nombre, p.marca, p.categoria, p.talla, p.para, p.calzado, p.precio, p.precio_lista, ${COLUMNAS_UBICACION}, p.creado_en, p.recorte_estado, p.recorte_revision, ${OFICIAL_PRIMERO} as oficial_primero, ${TEXTO_PUBLICO} from productos p
      where ${VENDIBLE} order by p.precio desc, p.creado_en desc, p.codigo limit ?`).bind(DESTACADOS).all<Record<string, any>>();
    return json({ piezas: filas.results.map((p) => ({ ...aPieza(p, url), ultima: p.a_la_venta === 1 })) }, 200, { 'cache-control': 'public, max-age=300' });
  }
  const desde = new Date(Date.now() - DIAS_DESTACADOS * 86_400_000).toISOString();
  const filas = await env.DB.prepare(`select p.codigo, p.nombre, p.marca, p.categoria, p.talla, p.para, p.calzado, p.precio, p.precio_lista, ${COLUMNAS_UBICACION}, p.creado_en, p.recorte_estado, p.recorte_revision, ${OFICIAL_PRIMERO} as oficial_primero, ${TEXTO_PUBLICO} from productos p
    left join (select l.codigo, sum(l.cantidad) as n from venta_lineas l join ventas v on v.id = l.venta_id
      where v.cancelada = 0 and v.creado_en >= ? group by l.codigo) s on s.codigo = p.codigo
    where ${VENDIBLE} order by coalesce(s.n, 0) desc, p.creado_en desc, p.codigo limit ?`)
    .bind(desde, DESTACADOS).all<Record<string, any>>();
  return json({ piezas: filas.results.map((p) => aPieza(p, url)) }, 200, { 'cache-control': 'public, max-age=300' });
}

/** Staff (Issue #220): en existencia pero no presentable, con el motivo. Mismo universo que VENDIBLE (#800: Soledad o sucursal), sin el filtro de foto. */
export async function revisionCatalogo(env: Env): Promise<Response> {
  const filas = await env.DB.prepare(`select p.id, p.codigo, p.nombre, p.marca, p.categoria, p.estado_fisico, p.estado_analisis,
      p.precio_lista, p.precio, p.stock, p.destino, p.semana_ingreso, p.creado_en, p.foto_key, p.propietario, p.upc,
      (p.foto_key = '') as sin_foto, (p.precio <= 0) as sin_precio, (trim(p.nombre) = '') as sin_nombre, ${NOMBRE_INTERNO} as nombre_interno
    from productos p
    where p.destino = 'etiqueta' and p.sin_inventario = 0 and p.estado_analisis = 'listo' and (p.stock > 0 or ${HAY_EN_SUCURSAL})
      and p.estado_fisico = 'nuevo' and p.codigo like 'ED-%'
      and (p.precio <= 0 or p.foto_key = '' or trim(p.nombre) = '' or ${NOMBRE_INTERNO})
    order by p.creado_en desc, p.codigo`).all<Record<string, any>>();
  const piezas = filas.results.map(({ sin_foto, sin_precio, sin_nombre, nombre_interno, ...p }) => ({
    ...p,
    motivos: [
      ...(sin_foto ? ['sin_foto'] : []),
      ...(sin_precio ? ['sin_precio'] : []),
      ...(sin_nombre ? ['sin_nombre'] : []),
      ...(nombre_interno ? ['nombre_interno'] : []),
    ],
  }));
  return new Response(JSON.stringify({ piezas }), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

// Cursor = fecha de alta + codigo de la ultima pieza entregada (Issue #241): con `pagina`
// (offset), una venta entre paginas recorria las filas y se saltaba una pieza.
// La fecha va tal cual la guarda D1 (siempre como parametro, nunca en el SQL).
const CURSOR = /^([^~]{1,40})~(ED-\d{1,10})$/;
// Issue #1095: cada palabra de `q` debe estar en nombre, marca, código o talla, en cualquier orden; sin acentos ni apóstrofos (busqueda.ts).
// #1289: o en la descripción y los datos aprobados (TEXTOS_APROBADOS).
const CAMPO_BUSQUEDA = `p.nombre || ' ' || p.marca || ' ' || p.codigo || ' ' || coalesce(p.talla, '')`;

// Talla (Issue #672): igualdad exacta sin acentos ni mayusculas ni espacios de mas (no es LIKE: «M» no debe traer «XM»).
const normalizarTalla = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
const SQL_TALLA = sinAcentosSql(`trim(coalesce(p.talla, ''))`);
const TALLA_MAX = 30; // la talla guardada mas larga mide 21 («Niño 12-18 meses / XL»); el campo admite 30
const DIAS_MAX = 30;
// #1204: lo que acepta ?para= y los valores guardados que cubre cada uno.
const PARA_FILTRO: Record<string, string[]> = {
  mujer: ['mujer', 'adulto'], hombre: ['hombre', 'adulto'], nina: ['nina', 'infantil'], nino: ['nino', 'infantil'], bebe: ['bebe'],
};
// Parametro entero >= 0: undefined si falta, NaN si no es un entero (de hasta 9 digitos).
const entero = (texto: string | null) => (texto === null ? undefined : /^\d{1,9}$/.test(texto) ? Number(texto) : NaN);
// Orden conocido de tallas (tallas.js); lo que no este en la lista va al final, alfabetico.
const ORDEN_TALLA = new Map<string, number>(TALLAS.map((t: string, i: number) => [t, i]));
const porTalla = (a: string, b: string) => (ORDEN_TALLA.get(a) ?? Infinity) - (ORDEN_TALLA.get(b) ?? Infinity) || a.localeCompare(b, 'es');

/** #1204: los filtros se anuncian cuando al menos 9 de cada 10 prendas a la venta ya pasaron por la clasificación; antes, «Mujer» saldría casi vacío. */
async function ropaClasificada(env: Env): Promise<boolean> {
  const f = await env.DB.prepare(`select count(*) as n, coalesce(sum(p.para is null), 0) as faltan from productos p where ${VENDIBLE} and p.categoria = 'ropa'`)
    .first<{ n: number; faltan: number }>();
  return !!f && f.n > 0 && f.faltan * 10 <= f.n;
}

async function listar(env: Env, url: URL, origen: string | null): Promise<Response> {
  // Issue #671: ?codigo=ED-… = exactamente esa pieza (la vista previa del sitio); q= también coincidiría con ED-0001234.
  const codigo = url.searchParams.get('codigo');
  if (codigo !== null) {
    if (!CODIGO.test(codigo)) return json({ error: 'Código no válido.' }, 400);
    const p = await env.DB.prepare(`select p.codigo, p.nombre, p.marca, p.categoria, p.talla, p.para, p.calzado, p.precio, p.precio_lista, ${COLUMNAS_UBICACION}, p.creado_en, p.recorte_estado, p.recorte_revision, ${OFICIAL_PRIMERO} as oficial_primero, ${TEXTO_PUBLICO} from productos p
      where ${VENDIBLE} and p.codigo = ?`).bind(codigo).first<Record<string, any>>();
    return json({ piezas: p ? [{ ...aPieza(p, url), ultima: p.a_la_venta === 1 }] : [], bot_grupos_activo: await botGruposActivo(env) }, 200, { 'cache-control': 'public, max-age=300' });
  }
  const categoria = url.searchParams.get('categoria');
  if (categoria !== null && !CLAVES_CATEGORIA.includes(categoria)) return json({ error: 'Categoría no válida.' }, 400);
  const qCruda = url.searchParams.get('q');
  const q = qCruda === null ? '' : qCruda.trim().replace(/\s+/g, ' ');
  if (q.length > 80) return json({ error: 'Búsqueda no válida.' }, 400);
  const texto = url.searchParams.get('pagina') ?? '1';
  const pagina = Number(texto);
  if (!/^\d+$/.test(texto) || !Number.isSafeInteger(pagina) || pagina < 1) return json({ error: 'Página no válida.' }, 400);
  const despues = url.searchParams.get('despues');
  const cursor = despues === null ? null : CURSOR.exec(despues);
  if (despues !== null && !cursor) return json({ error: 'Cursor no válido.' }, 400);

  // Issue #672: talla, banda de precio, «Llegó esta semana» y lista de tallas; todo opcional y combinable.
  const tallaCruda = url.searchParams.get('talla');
  const talla = tallaCruda === null ? '' : normalizarTalla(tallaCruda);
  if (talla.length > TALLA_MAX) return json({ error: 'Talla no válida.' }, 400);
  const precioMin = entero(url.searchParams.get('precio_min'));
  const precioMax = entero(url.searchParams.get('precio_max'));
  if (Number.isNaN(precioMin) || Number.isNaN(precioMax)) return json({ error: 'Precio no válido.' }, 400);
  if (precioMin !== undefined && precioMax !== undefined && precioMin > precioMax) return json({ error: 'Rango de precio no válido.' }, 400);
  const dias = entero(url.searchParams.get('dias'));
  if (Number.isNaN(dias) || (dias !== undefined && (dias < 1 || dias > DIAS_MAX))) return json({ error: 'Días no válidos.' }, 400);
  const tallasTexto = url.searchParams.get('tallas');
  if (tallasTexto !== null && tallasTexto !== '1') return json({ error: 'Parámetro tallas no válido.' }, 400);
  const sugerencias = url.searchParams.get('sugerencias');
  if (sugerencias !== null && sugerencias !== '1') return json({ error: 'Parámetro sugerencias no válido.' }, 400);

  // Issue #1204: para quién y calzado. `calzado=0` es todo lo que no está marcado como calzado, también lo sin clasificar.
  const para = url.searchParams.get('para');
  if (para !== null && !Object.hasOwn(PARA_FILTRO, para)) return json({ error: 'Parámetro para no válido.' }, 400);
  const calzado = url.searchParams.get('calzado');
  if (calzado !== null && calzado !== '1' && calzado !== '0') return json({ error: 'Parámetro calzado no válido.' }, 400);
  // Los valores de PARA_FILTRO son constantes de este archivo: van escritos en el SQL.
  const conPara = para === null ? '' : ` and p.categoria = 'ropa' and p.para in (${PARA_FILTRO[para].map((v) => `'${v}'`).join(', ')})`;
  const conCalzado = calzado === null ? '' : ` and ${calzado === '1' ? '' : 'not '}(p.categoria = 'ropa' and coalesce(p.calzado, 0) = 1)`;

  // Issue #526: ?recorte=1 = solo piezas con recorte listo y revisado (la misma condicion que arma la URL `recorte`).
  const conRecorte = url.searchParams.get('recorte') === '1' ? ` and p.recorte_estado = 'listo' and p.recorte_revision = 'ok' and not ${OFICIAL_PRIMERO}` : '';
  const busca = coincidenPalabras([CAMPO_BUSQUEDA], q, TEXTOS_APROBADOS);
  // `base` es todo menos la talla: la lista de tallas (`tallas=1`) se calcula con ella para que el menu no se reduzca a la talla elegida.
  const base = `${VENDIBLE}${conRecorte}${conPara}${conCalzado}${categoria === null ? '' : ' and p.categoria = ?'}${busca.sql ? ` and ${busca.sql}` : ''}`
    + `${precioMin === undefined ? '' : ' and p.precio >= ?'}${precioMax === undefined ? '' : ' and p.precio <= ?'}${dias === undefined ? '' : ' and p.creado_en >= ?'}`;
  const argsBase: unknown[] = [...(categoria === null ? [] : [categoria]), ...busca.args,
    ...(precioMin === undefined ? [] : [precioMin]), ...(precioMax === undefined ? [] : [precioMax]),
    ...(dias === undefined ? [] : [new Date(Date.now() - dias * 86_400_000).toISOString()])];
  const filtro = `${base}${talla ? ` and ${SQL_TALLA} = ?` : ''}`;
  const args: unknown[] = [...argsBase, ...(talla ? [talla] : [])];
  // Issue #1095: ?sugerencias=1 (el desplegable del buscador) son las primeras 5, sin total, tallas ni cursor, y nunca cuenta como una búsqueda.
  if (sugerencias) {
    const filas = await env.DB.prepare(`select p.codigo, p.nombre, p.marca, p.categoria, p.talla, p.para, p.calzado, p.precio, p.precio_lista, ${COLUMNAS_UBICACION}, p.creado_en, p.recorte_estado, p.recorte_revision, ${OFICIAL_PRIMERO} as oficial_primero, ${TEXTO_PUBLICO} from productos p
      where ${filtro} order by p.creado_en desc, p.codigo limit ?`).bind(...args, SUGERENCIAS).all<Record<string, any>>();
    return json({ piezas: filas.results.map((p) => ({ ...aPieza(p, url), ultima: p.a_la_venta === 1 })) }, 200, { 'cache-control': 'public, max-age=300' });
  }
  const desde = cursor ? ' and (p.creado_en < ? or (p.creado_en = ? and p.codigo > ?))' : '';
  const [filas, cuenta, tallas, clasificaRopa] = await Promise.all([
    env.DB.prepare(`select p.codigo, p.nombre, p.marca, p.categoria, p.talla, p.para, p.calzado, p.precio, p.precio_lista, ${COLUMNAS_UBICACION}, p.creado_en, p.recorte_estado, p.recorte_revision, ${OFICIAL_PRIMERO} as oficial_primero, ${TEXTO_PUBLICO} from productos p
      where ${filtro}${desde} order by p.creado_en desc, p.codigo limit ? offset ?`)
      .bind(...args, ...(cursor ? [cursor[1], cursor[1], cursor[2]] : []), POR_PAGINA + 1, cursor ? 0 : (pagina - 1) * POR_PAGINA)
      .all<Record<string, any>>(),
    env.DB.prepare(`select count(*) as n from productos p where ${filtro}`).bind(...args).first<{ n: number }>(),
    tallasTexto === null ? null : env.DB.prepare(`select distinct p.talla from productos p where ${base} and trim(coalesce(p.talla, '')) <> ''`)
      .bind(...argsBase).all<{ talla: string }>(),
    ropaClasificada(env),
  ]);
  const hayMas = filas.results.length > POR_PAGINA;
  const ultima = filas.results[POR_PAGINA - 1];
  const piezas = filas.results.slice(0, POR_PAGINA).map((p) => ({ ...aPieza(p, url), ultima: p.a_la_venta === 1 })); // solo la marca, nunca stock
  // Issue #1094: la búsqueda que nace de enviar el formulario (`registrar=1`, solo primera página) deja un punto con el total real.
  // Sin max-age: una repetición idéntica dentro de 5 minutos no llegaría al Worker y no se contaría.
  const registrar = url.searchParams.get('registrar') === '1' && !cursor && pagina === 1;
  if (registrar) registrarBusqueda(env, origen === ORIGEN_SITIO ? 'sitio' : 'portal', q, cuenta?.n ?? 0, true);
  return json({ piezas, clasifica_ropa: clasificaRopa, pagina, hay_mas: hayMas, siguiente: hayMas ? `${ultima.creado_en}~${ultima.codigo}` : null, total: cuenta?.n ?? 0,
    bot_grupos_activo: await botGruposActivo(env),
    ...(tallas ? { tallas: tallas.results.map((r) => r.talla).sort(porTalla) } : {}) }, 200,
    { 'cache-control': registrar ? 'no-store' : 'public, max-age=300' });
}

/** `cual`: null = la que va primero (#513); 'propia' = la de la tienda; 'recorte' = la propia sin fondo; 'portada' = la aprobada (#891). */
async function foto(env: Env, codigo: string, cual: 'propia' | 'recorte' | 'portada' | null = null): Promise<Response> {
  const recorte = cual === 'recorte';
  const no = () => json({ error: 'Foto no encontrada.' }, 404);
  if (!CODIGO.test(codigo)) return no();
  // Una pieza apartada (stock 0) sigue enseñando su foto: «Mis apartados» del portal (#669) la pide aqui. No se sirve ninguna otra sin existencia.
  const p = await env.DB.prepare(`select p.id, ${COLUMNAS_FOTO}, p.recorte_estado, p.recorte_revision, p.portada_estado from productos p
    where (${VENDIBLE} or (p.codigo like 'ED-%' and p.propietario = 'dolaron' and exists (select 1 from pedido_lineas l join pedidos d on d.id = l.pedido_id
      where l.producto_id = p.id and d.estado = 'apartado')) or ${EN_CAJA_PUBLICADA}) and p.codigo = ?`)   // #1134: y la que va en una caja de mayoreo
    .bind(codigo).first<FotosDePieza & { id: string; recorte_estado: string | null; recorte_revision: string | null; portada_estado: string | null }>();
  const objeto = p && (cual === 'portada' ? p.portada_estado === 'lista' && await env.FOTOS.get(`extras/${p.id}/01.jpg`)
    : !recorte ? await abrirFoto(env, p, cual === 'propia')
    : p.recorte_estado === 'listo' && p.recorte_revision === 'ok' && await env.FOTOS.get(`recortes/${p.id}.webp`));
  if (!objeto) return no();
  return new Response(objeto.body, {
    headers: {
      'content-type': objeto.httpMetadata?.contentType || (recorte ? 'image/webp' : 'image/jpeg'),
      'cache-control': 'public, max-age=86400',
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox',   // #1161 (SEG-05): abierta sola en una pestaña, una foto nunca corre como página
      'access-control-allow-origin': ORIGEN_SITIO,
    },
  });
}

// Medicion de la ficha (Issue #651, docs/UX-COMPRA.md §6). Solo evento, pieza y origen: nada de IP, agente ni identificadores.
const EVENTOS = ['ficha_abierta', 'lo_quiero', 'apartar_recoger', 'apartar_envio', 'preguntar', 'whatsapp_abierto', 'compartir', 'apartado_portal',
  'carrito_agregar', 'comprar_ya', 'carrito_apartar', 'pagar_tarjeta'];
const ORIGENES = ['sitio', 'portal'];

// Clics de /enlaces del sitio (Issue #1024): id de boton fijo + utm de llegada saneados. Sin pieza, IP, agente ni identificadores.
// #1161 (VEN-14): los botones por tienda valen para las claves de TIENDAS (esTienda), no para una lista aparte.
const BOTONES_ENLACES = ['vitrina_pieza', 'vitrina_catalogo', 'dolarones', 'whatsapp', 'instagram', 'facebook', 'saldo', 'compartir', 'qr'];
const esBotonEnlace = (b: string) => BOTONES_ENLACES.includes(b) || esTienda(/^(?:grupo|llegar|calle|tienda_grupo)_([a-z]+)$/.exec(b)?.[1] ?? '');
// Clics al grupo de WhatsApp (Issue #1044): del boton del asistente (bot), de la pagina /grupos (pagina) o de la bienvenida al socio que manda la caja (alta, #1147).
const ORIGENES_GRUPO = ['bot', 'pagina', 'alta'];
const utm = (v: unknown) => (typeof v === 'string' ? v.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40) : '');

async function evento(request: Request, env: Env): Promise<Response> {
  const malo = () => json({ error: 'Evento no válido.' }, 400);
  let c: Record<string, unknown> | null = null;
  try {
    const texto = await request.text();
    if (texto.length <= 300) c = JSON.parse(texto); // sendBeacon manda text/plain: se lee el cuerpo, no el content-type
  } catch { return malo(); }
  if (!c || typeof c !== 'object') return malo();
  if (c.evento === 'enlace_clic') {
    const { boton } = c;
    if (typeof boton !== 'string' || !esBotonEnlace(boton)) return malo();
    try { env.EVENTOS?.writeDataPoint({ blobs: ['enlace_clic', boton, utm(c.utm_source), utm(c.utm_campaign), utm(c.utm_content)], indexes: ['enlace_clic'] }); } catch { /* medir nunca rompe la pagina */ }
    return new Response(null, { status: 204, headers: CORS });
  }
  if (c.evento === 'grupo_clic') { // Issue #1044: lo manda el Worker del sitio en /g/<tienda>/<origen>; lista cerrada, sin identificadores
    const { tienda, origen } = c;
    if (typeof tienda !== 'string' || !esTienda(tienda) || typeof origen !== 'string' || !ORIGENES_GRUPO.includes(origen)) return malo();
    try { env.EVENTOS?.writeDataPoint({ blobs: ['grupo_clic', tienda, origen, utm(c.utm_source), utm(c.utm_campaign), utm(c.utm_content)], indexes: ['grupo_clic'] }); } catch { /* medir nunca rompe la pagina */ }
    return new Response(null, { status: 204, headers: CORS });
  }
  const { evento: e, codigo, origen } = c;
  if (typeof e !== 'string' || typeof codigo !== 'string' || typeof origen !== 'string'
    || !EVENTOS.includes(e) || !CODIGO.test(codigo) || !ORIGENES.includes(origen)) return malo();
  try { env.EVENTOS?.writeDataPoint({ blobs: [e, codigo, origen], indexes: [e] }); } catch { /* medir nunca rompe la ficha */ }
  return new Response(null, { status: 204, headers: CORS });
}

/** null = la ruta no es del catalogo. */
export async function catalogoPublico(request: Request, env: Env, url: URL): Promise<Response | null> {
  const { pathname } = url;
  const esFoto = pathname.startsWith('/api/catalogo/foto/');
  const esRecorte = pathname.startsWith('/api/catalogo/recorte/');
  const esPortada = pathname.startsWith('/api/catalogo/portada/');
  const esDestacados = pathname === '/api/catalogo/destacados';
  const esEvento = pathname === '/api/catalogo/evento';
  const esCajas = pathname === '/api/catalogo/cajas';   // #1134: cajas de mayoreo con su manifiesto
  const esPromocion = pathname === '/api/catalogo/promocion';   // #777: el anuncio de la promoción de hoy (solo texto: ningún precio cambia)
  if (pathname !== '/api/catalogo' && !esFoto && !esRecorte && !esPortada && !esDestacados && !esEvento && !esCajas && !esPromocion) return null;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (esEvento) {
    return request.method === 'POST' ? evento(request, env) : json({ error: 'Método no permitido.' }, 405, { allow: 'POST, OPTIONS' });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'Método no permitido.' }, 405, { allow: 'GET, HEAD, OPTIONS' });
  }
  try {
    if (esFoto) return await foto(env, pathname.slice('/api/catalogo/foto/'.length), url.searchParams.get('propia') === '1' ? 'propia' : null);
    if (esPortada) return await foto(env, pathname.slice('/api/catalogo/portada/'.length), 'portada');
    if (esRecorte) return await foto(env, pathname.slice('/api/catalogo/recorte/'.length), 'recorte');
    // 60 s y no 300: una caja se vende entera, así que no debe seguir anunciada cinco minutos.
    if (esCajas) return json({ cajas: await cajasPublicas(env, url.origin) }, 200, { 'cache-control': 'public, max-age=60' });
    // También 60 s: al quitarlo en /cm deja de salir en un minuto.
    if (esPromocion) return json({ promocion: await promocionPublica(env) }, 200, { 'cache-control': 'public, max-age=60' });
    return esDestacados ? await destacados(env, url) : await listar(env, url, request.headers.get('origin'));
  } catch {
    return json({ error: 'Servicio no disponible.' }, 503);
  }
}
