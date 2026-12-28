/** Vender por WhatsApp (#431): lecturas acotadas e interesados sin reservar existencias. */
import { VENDIBLE, A_LA_VENTA, COLUMNAS_UBICACION, TEXTOS_APROBADOS, tiendasDe } from './catalogo.ts';
import { OFICIAL_PRIMERO } from './foto-oficial.ts';
import { registrarBusqueda, coincidenPalabras, palabras } from './busqueda.ts';
import { CATEGORIAS, CLAVES_CATEGORIA } from '../public/categorias.js';
import { TIENDA_CENTRAL, esTienda, type Tienda } from './cuentas.ts';
import { hayLlegadaSucursal } from './existencias.ts';   // T3-08 (#1161)
import { telefonoInteresado, pesos } from '../public/vender.js';
import { apartarRevendedora, pedidosDeRevendedora, cancelarDeRevendedora } from './pedidos.ts';
import { modeloPorDefecto, conClaude, conGemini, base64, sinLlave } from './analisis.ts';
import { reportarPagoDeRevendedora, subirFotoDeRevendedora } from './pagos-reportados.ts';

const PAGINA = 24;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const desdeInteresados = () => new Date(Date.now() - 7 * 86_400_000).toISOString();
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

interface Cursor { fecha: string; fila: number }
function leerCursor(valor: string | null): Cursor | null {
  if (valor === null) return null;
  const m = /^([^~]{0,40})~([1-9]\d{0,15})$/.exec(valor);
  if (!m || (m[1] && !Number.isFinite(Date.parse(m[1]))) || !Number.isSafeInteger(Number(m[2]))) return null;
  return { fecha: m[1], fila: Number(m[2]) };
}
const cursorDe = (p: { creado_en: string; fila: number }) => `${p.creado_en}~${p.fila}`;

/** #891: los datos aprobados de una pieza con portada aprobada: con eso /vender manda la tarjeta de características como segunda imagen. */
const DATOS_TARJETA = `case when p.caracteristicas_estado in ('ia', 'persona') and p.portada_estado = 'lista' then p.caracteristicas else '' end as caracteristicas`;
interface Pieza {
  fila: number; id: string; codigo: string; nombre: string; descripcion_venta: string; marca: string; talla: string | null;
  categoria: string; precio: number; precio_lista: number; estado_fisico: string; creado_en: string;
  recorte_estado: string | null; recorte_revision: string | null; oficial_primero: number; elegible: number; llegada?: string;
  en_soledad: number; sucursales: string | null; a_la_venta: number;
  caracteristicas?: string;
}
interface Interesado {
  id: string; producto_id: string; cliente: string; telefono: string; nota: string;
  vendedora: string; estado: string; creado_en: string; actualizado_en: string;
}

/** Lo que se pide a la lista: `tienda` nula = todas las tiendas, como antes de #882. `compartida` (#924) exige `tienda` y unidades también en otra. */
interface Filtros { q: string; codigo: string | null; categoria: string | null; hoy: boolean; cursor: Cursor | null; tienda: Tienda | null; compartida?: boolean }

/** #924: SQL (sobre `productos p`) de «hay unidades en `tienda` y en al menos otra». Soledad = `p.stock`; una sucursal, su fila en `existencia_tienda`. */
function compartidaEn(tienda: Tienda): { sql: string; args: string[] } {
  const fila = (extra: string) => `exists (select 1 from existencia_tienda x where x.producto_id = p.id and x.unidades > 0${extra})`;
  return tienda === TIENDA_CENTRAL ? { sql: `(p.stock > 0 and ${fila('')})`, args: [] }
    : { sql: `(${fila(' and x.tienda = ?')} and (p.stock > 0 or ${fila(' and x.tienda <> ?')}))`, args: [tienda, tienda] };
}

/**
 * Recorre candidatas en tramos de 24, hasta 240 por petición, y devuelve las elegibles con el cursor para seguir.
 * - Sin tienda: `productos` por `creado_en` (índice productos_propietario_creado).
 * - Soledad: lo mismo con `p.stock > 0`; su llegada es el alta (todo se captura ahí).
 * - Sucursal: `existencia_tienda` por `actualizado_en` (índice existencia_tienda_cambios); `tienda` siempre va ligada.
 * - `compartida` (#924): en una sucursal, el mismo recorrido con un filtro más (la otra tienda). En Soledad parte de las piezas con fila en
 *   `existencia_tienda` (unos cientos) en vez de recorrer `productos`, y como ahí ya filtra todo lo vendible no gasta tramos en descartes.
 * T3-08 (#1161): la llegada a una sucursal es `llegada_en` (migración 121: cuándo pasó de 0 a tener unidades ahí; vender no la mueve).
 * Sin la migración, `actualizado_en` como antes (también sube cuando se vende o se ajusta una pieza con varias unidades).
 */
async function recorrer(env: Env, f: Filtros): Promise<{ piezas: Pieza[]; siguiente: string | null }> {
  const { q, codigo, categoria, hoy } = f;
  let cursor = f.cursor;
  const sucursal = f.tienda !== null && f.tienda !== TIENDA_CENTRAL;
  const enSoledadCompartida = !!f.compartida && f.tienda === TIENDA_CENTRAL;
  const llegada = sucursal && await hayLlegadaSucursal(env);   // T3-08 (#1161)
  const colSuc = llegada ? 'e.llegada_en' : 'e.actualizado_en';
  const fecha = sucursal ? colSuc : 'p.creado_en';
  // #1095: cada palabra de la búsqueda (hasta 8) en el nombre o la marca, sin acentos ni apóstrofos, en cualquier orden.
  // #1289: o en la descripción y los datos aprobados: aquí se busca lo que pide un cliente («algo para freír»).
  const busca = q && !codigo ? coincidenPalabras(['p.nombre', 'p.marca'], q, TEXTOS_APROBADOS) : { sql: '', args: [] as string[] };
  const filtroElegible = `${VENDIBLE} ${categoria ? 'and p.categoria = ?' : ''} ${busca.sql ? `and ${busca.sql}` : ''}`;
  const dia = new Date(Date.now() - 6 * 3_600_000).toISOString().slice(0, 10);
  const apertura = `${dia}T06:00:00.000Z`;
  const cierre = new Date(Date.parse(apertura) + 86_400_000).toISOString();
  const piezas: Pieza[] = [];
  let hayMas = false;
  // #869: las bandas (sin_inventario, destino banda_*) nunca son elegibles; filtrarlas aqui evita que ~400 de ellas gasten las 240 candidatas.
  // Un nombre inexistente tampoco recorre toda productos: máximo 240 candidatas por petición.
  // El cursor avanza aun en un tramo sin coincidencias; la pantalla permite seguir buscando.
  for (let tramo = 0; tramo < 10 && piezas.length < PAGINA; tramo++) {
    const { results } = await env.DB.prepare(`select p.rowid as fila, p.id, p.codigo, p.nombre, p.descripcion_venta, p.marca,
        p.talla, p.categoria, p.precio, p.precio_lista, p.estado_fisico, p.creado_en,
        p.recorte_estado, p.recorte_revision, ${OFICIAL_PRIMERO} as oficial_primero, ${DATOS_TARJETA}, ${COLUMNAS_UBICACION}, ${sucursal ? `${colSuc} as llegada,` : ''}
        ${enSoledadCompartida ? '1' : `(${filtroElegible})`} as elegible
      ${sucursal ? `from existencia_tienda e indexed by ${llegada ? 'existencia_tienda_llegada' : 'existencia_tienda_cambios'} join productos p on p.id = e.producto_id
      where e.tienda = ? and e.unidades > 0 and p.propietario = 'dolaron' and p.sin_inventario = 0 and p.destino = 'etiqueta'
        ${f.compartida ? 'and (p.stock > 0 or exists (select 1 from existencia_tienda x where x.producto_id = p.id and x.tienda <> e.tienda and x.unidades > 0))' : ''}`
      : enSoledadCompartida ? `from (select e.producto_id from existencia_tienda e where e.unidades > 0 group by e.producto_id) c
      cross join productos p on p.id = c.producto_id
      where p.stock > 0 and p.propietario = 'dolaron' and p.sin_inventario = 0 and p.destino = 'etiqueta' and ${filtroElegible}`
      : `from productos p ${codigo ? '' : 'indexed by productos_propietario_creado'}
      where p.propietario = 'dolaron' and p.sin_inventario = 0 and p.destino = 'etiqueta' ${codigo ? 'and p.codigo = ?' : ''}
        ${f.tienda ? 'and p.stock > 0' : ''}`}
        ${hoy ? `and ${fecha} >= ? and ${fecha} < ?` : ''}
        ${cursor ? `${sucursal ? `and ${colSuc} <= ?` : ''} and (${fecha}, p.rowid) < (?, ?)` : ''}
      order by ${fecha} desc, p.rowid desc limit ?`)
      .bind(...(enSoledadCompartida ? [] : [...(categoria ? [categoria] : []), ...busca.args]), ...(sucursal ? [f.tienda] : codigo ? [codigo] : []),
        ...(enSoledadCompartida ? [...(categoria ? [categoria] : []), ...busca.args] : []),
        ...(hoy ? [apertura, cierre] : []), ...(cursor ? [...(sucursal ? [cursor.fecha] : []), cursor.fecha, cursor.fila] : []), PAGINA)
      .all<Pieza>();
    hayMas = results.length === PAGINA;
    for (let i = 0; i < results.length; i++) {
      const p = results[i];
      cursor = { fecha: p.llegada ?? p.creado_en, fila: p.fila };
      if (p.elegible) piezas.push(p);
      if (piezas.length === PAGINA) { hayMas ||= i < results.length - 1; break; }
    }
    if (!hayMas) break;
  }
  return { piezas, siguiente: hayMas && cursor ? `${cursor.fecha}~${cursor.fila}` : null };
}

/** Una consulta con las colas de las piezas de la página (el índice empieza por producto y estado) y la forma que ve el navegador. */
async function aTarjetas(env: Env, piezas: Pieza[], correo: string, revendedora: boolean, motivos?: Map<string, string>) {
  const interesados = piezas.length ? (await env.DB.prepare(`select i.producto_id, i.cliente, i.vendedora,
      coalesce(nullif(u.nombre, ''), i.vendedora) as vendedora_nombre, i.creado_en
    from interesados i indexed by interesados_producto_estado left join usuarios u on u.correo = i.vendedora
    where i.producto_id in (${piezas.map(() => '?').join(',')}) and i.estado = 'abierto' and i.creado_en >= ?
    order by i.creado_en, i.rowid`).bind(...piezas.map((p) => p.id), desdeInteresados())
    .all<{ producto_id: string; cliente: string; vendedora: string; vendedora_nombre: string; creado_en: string }>()).results : [];
  return piezas.map(({ fila, elegible, recorte_estado, recorte_revision, oficial_primero, en_soledad, sucursales, a_la_venta, llegada, caracteristicas, ...p }) => {
    // #575: una revendedora ve la posicion en la cola, no los clientes ni las vendedoras ajenas.
    const cola = interesados.filter((i) => i.producto_id === p.id).map(({ producto_id, ...i }) =>
      revendedora && i.vendedora !== correo ? { ...i, cliente: '', vendedora: '', vendedora_nombre: 'Otra vendedora' } : i);
    return { ...p, tiendas: tiendasDe({ en_soledad, sucursales }), foto: !oficial_primero && recorte_estado === 'listo' && recorte_revision === 'ok'
      ? `/api/recortes/${p.id}/imagen` : `/api/foto/${p.id}`, interesados: cola.length, cola,
      ...(caracteristicas ? { caracteristicas: JSON.parse(caracteristicas) } : {}), ...(motivos ? { motivo: motivos.get(p.id) } : {}) };
  });
}

/* ---------- Frase de venta (#987) ---------- */

const INSTRUCCION_FRASE = [
  'Eres quien escribe los mensajes de WhatsApp de una tienda de mercancía americana en San Luis Potosí, México.',
  'Escribe UNA frase de 4 a 10 palabras, en español de México, cálida y antojable (cariñosa, como la escribiría una vendedora a sus clientas),',
  'que diga para qué sirve la pieza o de qué está hecha.',
  'El material solo si se ve en la foto o lo dice el empaque; no inventes medidas, piezas incluidas ni funciones.',
  'Sin la marca del fabricante (un personaje o franquicia visible, como el de una caricatura o videojuego, sí puede ir).',
  'Sin precio, talla, emojis, signos de exclamación ni comillas. Sin promesas ni condición: nada de «original», «nuevo», «oferta», «último», «garantía».',
  'Ejemplos de tono: «Lindo peluche para abrazar», «Juego divertido para los niños», «Adorno de piedra para tu mesa», «Kit para pintar figuras de Minecraft».',
  'Si no reconoces la pieza, responde con la descripción vacía.',
].join(' ');
const ESQUEMA_FRASE = { type: 'object', properties: { descripcion: { type: 'string' } }, required: ['descripcion'], additionalProperties: false } as const;
const { additionalProperties: _noEnGemini, ...ESQUEMA_FRASE_GEMINI } = ESQUEMA_FRASE;
const MAX_FRASE = 80;

/** Una sola línea, sin comillas envolventes, sin punto final y sin emojis; '' si queda vacía o pasa de MAX_FRASE. */
export function limpiarFrase(bruta: unknown): string {
  const frase = String(bruta ?? '').replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Regional_Indicator}\u{200d}\u{fe0f}]/gu, '')
    .replace(/\s+/g, ' ').trim().replace(/^["'“”‘’«»\s]+|["'“”‘’«»\s]+$/g, '').replace(/[.。…\s]+$/, '').trim();
  return frase.length > MAX_FRASE ? '' : frase;
}

/** Una llamada al modelo de la instancia, con la foto si la hay. Lanza si falla o la frase no sirve: quien llama la trata como «sin frase». */
async function escribirFrase(env: Env, p: { nombre: string; categoria: string; foto_key: string }): Promise<string> {
  const objeto = p.foto_key ? await env.FOTOS.get(p.foto_key) : null;
  const foto = objeto ? base64(await objeto.arrayBuffer()) : null;
  const texto = `Pieza: ${p.nombre}. Categoría: ${nombreCategoria(p.categoria)}.`;
  const bruto = modeloPorDefecto(env) === 'gemini'
    ? await conGemini(foto, env, INSTRUCCION_FRASE, false, ESQUEMA_FRASE_GEMINI, texto)
    : await conClaude(foto ?? [], env, INSTRUCCION_FRASE, ESQUEMA_FRASE, texto);
  const frase = limpiarFrase((bruto as { descripcion?: unknown } | null)?.descripcion);
  if (!frase) throw new Error('frase vacía o de más de 80 caracteres');
  return frase;
}

/**
 * La frase que abre el texto de WhatsApp: la guardada, o la primera vez una llamada al modelo. Sin transacción ni batch alrededor de la
 * llamada HTTP. Dos peticiones a la vez terminan con la misma frase (gana el primer update; las dos releen). Un fallo responde '' y no guarda.
 * No toca actualizado_en ni modificado_por: no es una edición de inventario (el trigger de bitácora no escucha esta columna).
 */
async function frasePieza(request: Request, env: Env): Promise<Response> {
  const c = await request.json().catch(() => null) as { id?: unknown } | null;
  if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !UUID.test(c.id)) return json({ error: 'Identificador inválido.' }, 400);
  const p = await env.DB.prepare(`select p.id, p.nombre, p.categoria, p.foto_key, p.descripcion_venta from productos p where p.id = ? and ${VENDIBLE}`)
    .bind(c.id).first<{ id: string; nombre: string; categoria: string; foto_key: string; descripcion_venta: string }>();
  if (!p) return json({ error: 'Pieza no encontrada.' }, 404);
  if (p.descripcion_venta) return json({ descripcion: p.descripcion_venta });
  try {
    const frase = await escribirFrase(env, p);
    await env.DB.prepare("update productos set descripcion_venta = ? where id = ? and descripcion_venta = ''").bind(frase, p.id).run();
    const guardada = await env.DB.prepare('select descripcion_venta from productos where id = ?').bind(p.id).first<{ descripcion_venta: string }>();
    return json({ descripcion: guardada?.descripcion_venta ?? '' });
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'frase de venta fallida', id: p.id, modelo: modeloPorDefecto(env), error: sinLlave(String(error)).slice(0, 200) }));
    return json({ descripcion: '' });
  }
}

/* ---------- Recomendados (#882) ---------- */

const DIAS_RECOMENDADOS = 30;
const MINIMO_UNIDADES = 10;      // menos que esto vendidas en la tienda: se mira lo de todas
const CODIGOS_POR_CONSULTA = 80; // D1 acepta 100 parámetros por sentencia
const CONSULTAS_MAX = 5;
interface VentaDe { tienda: string; codigo: string; categoria: string; n: number }
// Lo vendido por tienda y pieza en 30 días: una sola lectura para las tres tiendas, guardada hasta 1 hora en la memoria del Worker porque la cuota
// de filas de D1 no aguanta recalcularla en cada carga. La disponibilidad no se guarda: se consulta cada vez. Se guarda la promesa para que dos
// cargas simultáneas no lean dos veces.
// ponytail: memoria por instancia (cada una calcula la suya); si hace falta compartirla, una tabla de resumen o la Cache API.
let ventasGuardadas: { hasta: number; filas: Promise<VentaDe[]> } | null = null;
/** Para las pruebas: olvida lo guardado. */
export const olvidarVentasRecomendadas = () => { ventasGuardadas = null; };
function ventasRecientes(env: Env): Promise<VentaDe[]> {
  if (!ventasGuardadas || ventasGuardadas.hasta <= Date.now()) {
    const desde = new Date(Date.now() - DIAS_RECOMENDADOS * 86_400_000).toISOString();
    const filas = env.DB.prepare(`select v.tienda, p.codigo, p.categoria, sum(l.cantidad) as n
      from ventas v indexed by ventas_creado join venta_lineas l on l.venta_id = v.id join productos p on p.id = l.producto_id
      where v.creado_en >= ? and v.cancelada = 0 and p.codigo like 'ED-%' and p.propietario = 'dolaron' and p.sin_inventario = 0 and p.destino = 'etiqueta'
      group by v.tienda, p.id`).bind(desde).all<VentaDe>().then((r) => r.results);
    ventasGuardadas = { hasta: Date.now() + 3_600_000, filas };
    filas.catch(() => { if (ventasGuardadas?.filas === filas) ventasGuardadas = null; });
  }
  return ventasGuardadas.filas;
}
const nombreCategoria = (clave: string) => CATEGORIAS.find(([c]) => c === clave)?.[1] ?? clave;

/**
 * De estos códigos (hasta CODIGOS_POR_CONSULTA), los que HOY se pueden ofrecer en `tienda`: VENDIBLE, con unidades ahí y, si se pide, también en otra.
 * Recomendados y Llamativos guardan listas en memoria; esta es la comprobación que impide que salga una pieza ya vendida o movida.
 */
async function disponibles(env: Env, codigos: string[], tienda: Tienda, compartida: boolean): Promise<Pieza[]> {
  const hay = tienda === TIENDA_CENTRAL ? 'p.stock > 0'
    : 'exists (select 1 from existencia_tienda e where e.producto_id = p.id and e.tienda = ? and e.unidades > 0)';
  const otra = compartida ? compartidaEn(tienda) : null;
  return (await env.DB.prepare(`select p.rowid as fila, p.id, p.codigo, p.nombre, p.descripcion_venta, p.marca, p.talla, p.categoria, p.precio, p.precio_lista,
      p.estado_fisico, p.creado_en, p.recorte_estado, p.recorte_revision, ${OFICIAL_PRIMERO} as oficial_primero, ${DATOS_TARJETA}, ${COLUMNAS_UBICACION}, 1 as elegible
    from productos p where p.codigo in (${codigos.map(() => '?').join(',')}) and ${VENDIBLE} and ${hay}${otra ? ` and ${otra.sql}` : ''}`)
    .bind(...codigos, ...(tienda === TIENDA_CENTRAL ? [] : [tienda]), ...(otra?.args ?? [])).all<Pieza>()).results;
}

/** Lo que conviene ofrecer en `tienda`: lo que ya se vendió ahí y sigue en existencia, luego lo de las categorías que más se venden. */
async function recomendar(env: Env, tienda: Tienda, categoria: string | null, compartida: boolean, correo: string, revendedora: boolean): Promise<Response> {
  const todas = await ventasRecientes(env);
  const propias = todas.filter((v) => v.tienda === tienda);
  const base = propias.reduce((suma, v) => suma + v.n, 0) >= MINIMO_UNIDADES ? 'tienda' : 'todas';
  // Con base «todas» se suma por pieza lo de las tres tiendas.
  const porCodigo = new Map<string, VentaDe>();
  for (const v of base === 'tienda' ? propias : todas) {
    const previa = porCodigo.get(v.codigo);
    porCodigo.set(v.codigo, previa ? { ...previa, n: previa.n + v.n } : { ...v });
  }
  const vendidas = [...porCodigo.values()].filter((v) => !categoria || v.categoria === categoria)
    .sort((a, b) => b.n - a.n || (a.codigo < b.codigo ? -1 : 1));
  const aqui = base === 'tienda' ? 'Aquí ' : '';
  const motivos = new Map<string, string>();
  const elegidas: Pieza[] = [];
  // 1. Piezas que hoy hay en la tienda y ya se vendieron (en la tienda o, sin base propia, en todas), de más a menos unidades.
  // ponytail: se revisan hasta 400 códigos vendidos por petición; la mayoría de lo vendido ya no tiene existencia. Si se queda corto, un índice por venta.
  for (let desde = 0; desde < vendidas.length && desde < CODIGOS_POR_CONSULTA * CONSULTAS_MAX && elegidas.length < PAGINA; desde += CODIGOS_POR_CONSULTA) {
    const lote = vendidas.slice(desde, desde + CODIGOS_POR_CONSULTA);
    const results = await disponibles(env, lote.map((v) => v.codigo), tienda, compartida);
    for (const v of lote) {
      const p = results.find((r) => r.codigo === v.codigo);
      if (!p || elegidas.length >= PAGINA) continue;
      elegidas.push(p);
      motivos.set(p.id, `${aqui}${v.n === 1 ? 'se vendió 1' : `se vendieron ${v.n}`} en ${DIAS_RECOMENDADOS} días`.replace(/^./, (c) => c.toUpperCase()));
    }
  }
  // 2. Piezas de las 3 categorías que más unidades vendieron, alternando categorías (la más vendida primero) y la más reciente de cada una.
  const porCategoria = new Map<string, number>();
  for (const v of porCodigo.values()) porCategoria.set(v.categoria, (porCategoria.get(v.categoria) ?? 0) + v.n);
  const mejores = [...porCategoria].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([c]) => c)
    .filter((c) => !categoria || c === categoria);
  if (elegidas.length < PAGINA && mejores.length) {
    const usadas = new Set(elegidas.map((p) => p.id));
    const listas = await Promise.all(mejores.map(async (c) =>
      (await recorrer(env, { q: '', codigo: null, categoria: c, hoy: false, cursor: null, tienda, compartida })).piezas.filter((p) => !usadas.has(p.id))));
    for (let ronda = 0; elegidas.length < PAGINA && listas.some((l) => ronda < l.length); ronda++) {
      listas.forEach((l, i) => {
        if (ronda >= l.length || elegidas.length >= PAGINA) return;
        elegidas.push(l[ronda]);
        motivos.set(l[ronda].id, `${nombreCategoria(mejores[i])} se vende bien${base === 'tienda' ? ' aquí' : ''}`);
      });
    }
  }
  return json({ piezas: await aTarjetas(env, elegidas, correo, revendedora, motivos), siguiente: null, base });
}

/* ---------- Llamativos (#924) ---------- */

/** Una candidata: lo que hace falta para filtrar sin volver a D1; `donde` son las tiendas donde había unidades al guardarla. */
interface Llamativa { codigo: string; nombre: string; categoria: string; donde: string[] }
// Las piezas con precio de lista mayor al precio, de más a menos ahorro (empate: recorte limpio aprobado, luego la más nueva): una sola lectura
// de `productos` por hora y por instancia, no una por carga. Se guarda la promesa, como las ventas de Recomendados. Lo que se ofrece se comprueba
// en D1 cada vez (`disponibles`); lo que llega nuevo tarda hasta una hora en entrar a Llamativos.
// ponytail: memoria por instancia; si pesa, tope de candidatas en SQL o una tabla de resumen.
let llamativasGuardadas: { hasta: number; filas: Promise<Llamativa[]> } | null = null;
/** Para las pruebas: olvida lo guardado. */
export const olvidarLlamativas = () => { llamativasGuardadas = null; };
function llamativas(env: Env): Promise<Llamativa[]> {
  if (!llamativasGuardadas || llamativasGuardadas.hasta <= Date.now()) {
    const filas = env.DB.prepare(`select p.codigo, p.nombre, p.categoria, p.stock > 0 as en_soledad,
        (select group_concat(e.tienda) from existencia_tienda e where e.producto_id = p.id and e.unidades > 0) as sucursales
      from productos p where ${VENDIBLE} and p.precio_lista > p.precio
      order by p.precio_lista - p.precio desc, (p.recorte_estado = 'listo' and p.recorte_revision = 'ok') desc, p.creado_en desc, p.codigo desc`)
      .all<{ codigo: string; nombre: string; categoria: string; en_soledad: number; sucursales: string | null }>()
      .then((r) => r.results.map(({ en_soledad, sucursales, ...p }) => ({ ...p, donde: [...(en_soledad ? [TIENDA_CENTRAL] : []), ...String(sucursales ?? '').split(',').filter(esTienda)] })));
    llamativasGuardadas = { hasta: Date.now() + 3_600_000, filas };
    filas.catch(() => { if (llamativasGuardadas?.filas === filas) llamativasGuardadas = null; });
  }
  return llamativasGuardadas.filas;
}

/** Lo que más ahorra contra su precio de lista en `tienda`: hasta 24, sin repetir nombre. */
async function llamativos(env: Env, tienda: Tienda, categoria: string | null, compartida: boolean, correo: string, revendedora: boolean): Promise<Response> {
  // Del mismo nombre se guardan 3 como máximo (la primera y dos de reserva por si se vendió): no hay que revisar 80 etiquetas de una misma pieza.
  const porNombre = new Map<string, number>();
  const candidatas = (await llamativas(env)).filter((c) => c.donde.includes(tienda) && (!compartida || c.donde.length > 1) && (!categoria || c.categoria === categoria))
    .filter((c) => { const n = (porNombre.get(c.nombre.trim().toLowerCase()) ?? 0) + 1; porNombre.set(c.nombre.trim().toLowerCase(), n); return n <= 3; });
  const motivos = new Map<string, string>();
  const nombres = new Set<string>();
  const elegidas: Pieza[] = [];
  // ponytail: se revisan hasta 400 candidatas por petición, como en Recomendados; si la lista guardada se llena de piezas ya vendidas, se queda corta hasta la siguiente hora.
  for (let desde = 0; desde < candidatas.length && desde < CODIGOS_POR_CONSULTA * CONSULTAS_MAX && elegidas.length < PAGINA; desde += CODIGOS_POR_CONSULTA) {
    const lote = candidatas.slice(desde, desde + CODIGOS_POR_CONSULTA);
    const vigentes = new Map((await disponibles(env, lote.map((c) => c.codigo), tienda, compartida)).map((p) => [p.codigo, p]));
    for (const c of lote) {
      const p = vigentes.get(c.codigo);
      const nombre = c.nombre.trim().toLowerCase();
      if (!p || p.precio_lista <= p.precio || nombres.has(nombre) || elegidas.length >= PAGINA) continue;
      nombres.add(nombre);
      elegidas.push(p);
      motivos.set(p.id, `Ahorra ${pesos(Math.round((p.precio_lista - p.precio) / 100) * 100)}`);
    }
  }
  return json({ piezas: await aTarjetas(env, elegidas, correo, revendedora, motivos), siguiente: null });
}

async function listarPiezas(env: Env, url: URL, correo: string, revendedora: boolean): Promise<Response> {
  const q = (url.searchParams.get('q') ?? '').trim();
  const categoria = url.searchParams.get('categoria');
  const hoy = url.searchParams.get('hoy');
  const claveTienda = url.searchParams.get('tienda');
  const orden = url.searchParams.get('orden');
  const marca = url.searchParams.get('compartida');
  const cursor = leerCursor(url.searchParams.get('cursor'));
  // Recomendados, Llamativos y «también en otra tienda» son de la tienda y de quien la atiende: la revendedora no los ve (403 antes que cualquier otra validación).
  if ((orden !== null || marca !== null) && revendedora) return json({ error: 'Esa vista es solo para la tienda.' }, 403);
  const tienda = claveTienda === null ? null : esTienda(claveTienda) ? claveTienda : false;
  if (q.length > 80 || (categoria !== null && !CLAVES_CATEGORIA.includes(categoria)) || tienda === false
      || (hoy !== null && hoy !== '1') || (url.searchParams.has('cursor') && !cursor)
      || (marca !== null && (marca !== '1' || tienda === null))
      || (orden !== null && (!['recomendado', 'llamativo'].includes(orden) || tienda === null || q || hoy !== null || cursor))) {
    return json({ error: 'Filtros o cursor inválidos.' }, 400);
  }
  const compartida = marca === '1';
  if (orden !== null && tienda) return (orden === 'llamativo' ? llamativos : recomendar)(env, tienda, categoria, compartida, correo, revendedora);
  const codigo = /^ED-\d{1,10}$/i.test(q) ? q.toUpperCase() : null;
  if (q && !codigo && !palabras(q).length) return json({ piezas: [], siguiente: null });   // #1095: solo apóstrofos = cero, no «todo»
  // Un código exacto ignora la tienda: la tarjeta dice dónde está, y prepararEnvio y «Me escribieron con un código» dependen de encontrarla.
  const { piezas, siguiente } = await recorrer(env, { q, codigo, categoria, hoy: hoy !== null, cursor, tienda: codigo ? null : tienda, compartida: compartida && !codigo });
  // Issue #1094: solo la búsqueda que nace de enviar el formulario (`registrar=1`; «Ver más» y «Anterior» no lo mandan). Con piezas por revisar y ninguna encontrada es «0_parcial».
  // Issue #1095: la pantalla encadena tramos vacíos (hasta 5 peticiones, todas con `registrar=1`) y marca con `encadenar=1` las que seguirá pidiendo si vienen vacías:
  // esas no cuentan, y la búsqueda se registra una sola vez, con el resultado de la última.
  const seguira = url.searchParams.get('encadenar') === '1' && !piezas.length && siguiente !== null;
  if (url.searchParams.get('registrar') === '1' && !seguira) registrarBusqueda(env, 'vender', q, piezas.length, siguiente === null);
  return json({ piezas: await aTarjetas(env, piezas, correo, revendedora), siguiente });
}

async function listarInteresados(env: Env, url: URL, correo: string, revendedora: boolean): Promise<Response> {
  // Las revendedoras compiten entre si: para ellas la lista siempre es la suya.
  const mios = revendedora ? '1' : url.searchParams.get('mios');
  const cursor = leerCursor(url.searchParams.get('cursor'));
  // #1161 (VEN-12): ?tienda=<clave> = solo las piezas con unidades en esa tienda (como `disponibles`). Las revendedoras no filtran por tienda.
  const claveTienda = revendedora ? null : url.searchParams.get('tienda');
  if ((url.searchParams.get('mios') !== null && url.searchParams.get('mios') !== '1') || (url.searchParams.has('cursor') && !cursor)
      || (claveTienda !== null && !esTienda(claveTienda)))
    return json({ error: 'Filtros o cursor inválidos.' }, 400);
  const enTienda = claveTienda === null ? '' : claveTienda === TIENDA_CENTRAL ? 'and p.stock > 0'
    : 'and exists (select 1 from existencia_tienda e where e.producto_id = p.id and e.tienda = ? and e.unidades > 0)';
  const { results } = await env.DB.prepare(`select i.rowid as fila, i.*,
      coalesce(nullif(u.nombre, ''), i.vendedora) as vendedora_nombre,
      p.codigo, p.nombre, p.precio, ${COLUMNAS_UBICACION},
      case when ${A_LA_VENTA} > 0 then 'Disponible'
        when exists (select 1 from pedido_lineas l join pedidos d on d.id = l.pedido_id
          where l.producto_id = p.id and d.estado = 'apartado') then 'Apartada'
        else 'Vendida' end as disponibilidad
    from interesados i indexed by ${mios ? 'interesados_vendedora' : 'interesados_estado'}
    join productos p on p.id = i.producto_id left join usuarios u on u.correo = i.vendedora
    where i.estado = 'abierto' and i.creado_en >= ? and p.propietario = 'dolaron'
      ${mios ? 'and i.vendedora = ?' : ''} ${enTienda} ${cursor ? 'and (i.creado_en, i.rowid) > (?, ?)' : ''}
    order by i.creado_en, i.rowid limit ?`)
    .bind(desdeInteresados(), ...(mios ? [correo] : []), ...(claveTienda && claveTienda !== TIENDA_CENTRAL ? [claveTienda] : []),
      ...(cursor ? [cursor.fecha, cursor.fila] : []), PAGINA + 1)
    .all<Interesado & { fila: number; a_la_venta: number; en_soledad: number; sucursales: string | null }>();
  // #1161 (VEN-12): en qué tiendas está cada pieza (nombres, nunca cuántas), como las tarjetas.
  return json({ interesados: results.slice(0, PAGINA).map(({ fila, a_la_venta, en_soledad, sucursales, ...i }) => ({ ...i, tiendas: tiendasDe({ en_soledad, sucursales }) })),
    siguiente: results.length > PAGINA ? cursorDe(results[PAGINA - 1]) : null });
}

const textoValido = (valor: unknown, max: number): valor is string =>
  typeof valor === 'string' && valor.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(valor);

async function crearInteresado(request: Request, env: Env, correo: string): Promise<Response> {
  const c = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!c || typeof c !== 'object' || Array.isArray(c) || typeof c.id !== 'string' || !UUID.test(c.id)
      || typeof c.producto_id !== 'string' || !UUID.test(c.producto_id)
      || !textoValido(c.cliente, 80) || !c.cliente.trim() || !textoValido(c.nota ?? '', 500))
    return json({ error: 'Escribe cliente (hasta 80 caracteres), pieza e identificador válidos; nota hasta 500.' }, 400);
  const telefono = telefonoInteresado(c.telefono ?? '');
  if (telefono === null) return json({ error: 'El teléfono es opcional; si lo escribes debe tener 10 dígitos.' }, 400);
  const cliente = c.cliente.trim().replace(/\s+/g, ' ');
  const nota = String(c.nota ?? '').trim();
  const leer = () => env.DB.prepare('select * from interesados where id = ?').bind(c.id).first<Interesado>();
  const responder = (i: Interesado, status = 200) =>
    i.vendedora === correo && i.producto_id === c.producto_id && i.cliente === cliente && i.telefono === telefono && i.nota === nota
      ? json({ interesado: i }, status) : json({ error: 'El identificador ya corresponde a otro registro.' }, 409);
  const previo = await leer();
  if (previo) return responder(previo);
  const pieza = await env.DB.prepare("select id from productos where id = ? and propietario = 'dolaron'")
    .bind(c.producto_id).first();
  if (!pieza) return json({ error: 'Pieza no encontrada.' }, 404);
  const ahora = new Date().toISOString();
  const r = await env.DB.prepare(`insert into interesados
      (id, producto_id, cliente, telefono, nota, vendedora, creado_en, actualizado_en)
    select ?, p.id, ?, ?, ?, ?, ?, ? from productos p where p.id = ? and ${VENDIBLE}
    on conflict (id) do nothing`).bind(c.id, cliente, telefono, nota, correo, ahora, ahora, c.producto_id).run();
  const guardado = await leer();
  return guardado ? responder(guardado, r.meta.changes ? 201 : 200)
    : json({ error: 'La pieza ya no está disponible para ofrecer. Actualiza la lista.' }, 409);
}

async function descartarInteresado(request: Request, env: Env, id: string, propio: string | null): Promise<Response> {
  if (!UUID.test(id)) return json({ error: 'Identificador inválido.' }, 400);
  const cuerpo = await request.json().catch(() => null) as { estado?: unknown } | null;
  if (!cuerpo || cuerpo.estado !== 'descartado' || Object.keys(cuerpo).some((k) => k !== 'estado'))
    return json({ error: 'Solo se puede descartar el interesado.' }, 400);
  // Toda la caja ve y puede cerrar la cola compartida; una revendedora (`propio`) solo lo suyo. Nunca reabre ni altera el cliente.
  await env.DB.prepare(`update interesados set estado = 'descartado', actualizado_en = ?
    where id = ? and estado = 'abierto' ${propio ? 'and vendedora = ?' : ''}
      and exists (select 1 from productos p where p.id = interesados.producto_id and p.propietario = 'dolaron')`)
    .bind(new Date().toISOString(), id, ...(propio ? [propio] : [])).run();
  const i = await env.DB.prepare(`select i.* from interesados i join productos p on p.id = i.producto_id
    where i.id = ? and p.propietario = 'dolaron' ${propio ? 'and i.vendedora = ?' : ''}`).bind(id, ...(propio ? [propio] : [])).first<Interesado>();
  return i ? json({ interesado: i }) : json({ error: 'Interesado no encontrado.' }, 404);
}

/**
 * #1161 (VEN-04): la revendedora ya le apartó la pieza a su cliente: sus anotaciones abiertas de esas piezas con ese mismo teléfono se cierran,
 * para que no queden 7 días como «Ya la apartaron». Solo las suyas; idempotente (un reintento con el mismo id las vuelve a buscar y no hay).
 * Si falla, el apartado ya quedó: la anotación se descarta a mano como siempre.
 */
async function cerrarAnotaciones(env: Env, correo: string, respuesta: Response): Promise<Response> {
  if (!respuesta.ok) return respuesta;
  try {
    const { pedido } = await respuesta.clone().json() as { pedido?: { telefono?: string; lineas?: { producto_id?: string }[] } };
    const piezas = (pedido?.lineas ?? []).map((l) => l.producto_id).filter((id): id is string => typeof id === 'string');
    if (pedido?.telefono && piezas.length)
      await env.DB.prepare(`update interesados set estado = 'descartado', actualizado_en = ?
        where vendedora = ? and telefono = ? and estado = 'abierto' and producto_id in (${piezas.map(() => '?').join(',')})`)
        .bind(new Date().toISOString(), correo, pedido.telefono, ...piezas).run();
  } catch (e) { console.error('cerrar anotaciones', (e as Error).name); }
  return respuesta;
}

/**
 * La identidad y el permiso de caja se resuelven antes, en worker.ts/cuentas.ts. `revendedora` (esRevendedora)
 * acota lo que ve y habilita el apartado sin anticipo (#575): ninguna cuenta de la tienda lo usa.
 */
export async function rutaVender(request: Request, env: Env, url: URL, correo: string, ctx: ExecutionContext, revendedora = false): Promise<Response | null> {
  const { pathname } = url;
  const detalle = /^\/api\/interesados\/([^/]+)$/.exec(pathname);
  const cancelar = /^\/api\/vender\/apartados\/(\d{1,9})\/cancelar$/.exec(pathname);
  // #609: el pago de su cliente: la foto del comprobante (se lee) y el reporte con la clave.
  const pago = /^\/api\/vender\/apartados\/(\d{1,9})\/(pago|comprobante)$/.exec(pathname);
  if (pathname === '/api/vender' && request.method === 'GET') return listarPiezas(env, url, correo, revendedora);
  if (pathname === '/api/vender/descripcion') return request.method === 'POST' ? frasePieza(request, env) : json({ error: 'Método no permitido.' }, 405);
  if (pathname === '/api/interesados') {
    if (request.method === 'GET') return listarInteresados(env, url, correo, revendedora);
    if (request.method === 'POST') return crearInteresado(request, env, correo);
  }
  if (detalle && request.method === 'PATCH') return descartarInteresado(request, env, detalle[1], revendedora ? correo : null);
  if (pathname === '/api/vender/apartar' || pathname === '/api/vender/mios' || cancelar || pago) {
    const metodo = pathname === '/api/vender/mios' ? 'GET' : 'POST';
    if (request.method !== metodo) return json({ error: 'Método no permitido.' }, 405);
    if (!revendedora) return json({ error: 'Solo las revendedoras apartan sin anticipo. En la tienda, aparta desde Pedidos.' }, 403);
    if (cancelar) return cancelarDeRevendedora(Number(cancelar[1]), env, ctx, correo);
    if (pago) return pago[2] === 'pago' ? reportarPagoDeRevendedora(Number(pago[1]), request, env, ctx, correo) : subirFotoDeRevendedora(Number(pago[1]), request, env, correo);
    return metodo === 'GET' ? pedidosDeRevendedora(env, correo, url.searchParams) : cerrarAnotaciones(env, correo, await apartarRevendedora(request, env, ctx, correo));
  }
  return pathname === '/api/vender' || pathname === '/api/interesados' || detalle
    ? json({ error: 'Método no permitido.' }, 405) : null;
}
