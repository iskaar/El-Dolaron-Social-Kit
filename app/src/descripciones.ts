/**
 * Descripción de cada pieza: qué es y para qué sirve (Issue #723). Decisión de Isaac (26/12/2026): con el modelo que ya lee las fotos
 * (Claude Haiku 5.5). Aprobó las muestras el 27/12/2026.
 * La IA siempre guarda 'borrador'. Lo ven el cliente y Mercado Libre solo cuando gerencia lo aprueba ('ia') o lo escribe ('persona').
 * Gasta en la API: una vez por pieza nueva (cron) y, en lo que ya existía, solo cuando gerencia toca «Llenar» en /cm.
 */
import { base64, conClaude, fallaDelProveedor, MODELO_CLAUDE } from './analisis.ts';
import { HAY_EN_SUCURSAL } from './catalogo.ts';
import { CATEGORIAS } from '../public/categorias.js';
import { nombreEstado } from '../public/estados.js';

const json = (cuerpo: unknown, status = 200) => Response.json(cuerpo, { status, headers: { 'cache-control': 'no-store' } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const MAXIMO_MUESTRAS = 20;
/** Precio de MODELO_CLAUDE, en dólares por millón de tokens. Si cambia el modelo, cambia esto. */
export const PRECIO_MILLON_USD = { entrada: 0.10, salida: 0.50 };
// Cloudflare deja 6 conexiones abiertas por petición; 5 piezas a la vez no se estorban.
const A_LA_VEZ = 5;
/** Lo más que puede durar una corrida (4 tandas de 23 s y margen). Pasado esto sin terminar, se da por interrumpida y se puede empezar otra. */
const LIMITE_CORRIDA_MS = 3 * 60_000;
const MAX_LETRAS = 500;
/** #891: los datos de la tarjeta de características. */
const MAX_DATOS = 5;
const MAX_LETRAS_DATO = 60;
/** Lo que se estima por pieza mientras no haya una corrida medida en esta instancia (cuenta del plan de #891). */
const COSTO_ESTIMADO_USD = 0.0003;
const BORRADORES_POR_PAGINA = 20;
// ponytail: 20 por corrida de 15 min (≈ 1,900 piezas nuevas al día); subirlo si la captura se atrasa.
const LOTE_CRON = 20;

/* ---------- Un texto ---------- */

const INSTRUCCION = [
  'Escribes la descripción de las piezas de una tienda de mercancía americana en San Luis Potosí, México.',
  'Di qué es la pieza y para qué sirve, para alguien que nunca la ha visto. El texto sirve para dos cosas: contestar lo que pregunta un cliente',
  '(de qué material es, cuánto mide, para qué sirve, qué incluye, con qué es compatible) y que la encuentre quien la busca, así que nómbrala con las',
  'palabras comunes que un cliente escribiría. De esas preguntas contesta solo las que respondan los datos o la foto. En español de México, claro y directo:',
  'de 2 a 4 oraciones cortas, entre 120 y 350 letras en total, en un solo párrafo.',
  '\n\nUsa SOLO lo que digan los datos que recibes o lo que se vea en la foto. No inventes medidas, materiales, funciones, piezas incluidas,',
  'compatibilidad ni edad recomendada: lo que no consta no se menciona. El texto del proveedor viene en inglés y abreviado: tradúcelo;',
  'si no corresponde a lo que se ve en la foto, manda la foto.',
  '\n\nNo escribas nunca: precios, ofertas ni descuentos; teléfonos, redes sociales, correos, direcciones ni enlaces; existencias, envíos ni garantía.',
  'No hables de la condición de la pieza (si es nueva, usada, abierta o en buen estado): eso va aparte.',
  'Sin afirmaciones médicas ni de salud, aunque el empaque las traiga: di solo qué es y cómo se usa.',
  'El texto lo lee el cliente: escribe directo de la pieza, sin mencionar la foto, la imagen ni los datos que recibes.',
  'Sin frases de venta, emojis, signos de exclamación, listas ni comillas.',
  '\n\nAparte, en "caracteristicas", da de 0 a 5 datos concretos de la pieza, cada uno de 40 letras o menos y sin punto final,',
  'primero lo que un cliente preguntaría: material, medidas, qué incluye y compatibilidad.',
  'Valen las mismas reglas: lo que no conste en los datos o no se vea en la foto no se escribe. Si no hay ninguno, lista vacía.',
  '\n\nSi no reconoces la pieza, responde con la descripción vacía y la lista vacía.',
].join(' ');
const ESQUEMA = { type: 'object', properties: { descripcion: { type: 'string' }, caracteristicas: { type: 'array', items: { type: 'string' } } },
  required: ['descripcion', 'caracteristicas'], additionalProperties: false } as const;

/** Lo que el texto nunca lleva (Issue #723). El modelo ya tiene la instrucción; esto lo asegura, y un texto que cae aquí no se guarda. */
// La condición se revisa en todos los grados, también en A: el grado puede bajar después y el texto ya estaría escrito.
const PROHIBIDO: [RegExp, string][] = [
  [/\$|\b(?:pesos|mxn|usd|precios?|ofertas?|descuentos?|rebajas?)\b/i, 'habla de precio u ofertas'],
  [/https?:|www\.|\.(?:com|mx|net)\b|@|\b(?:whatsapp|instagram|facebook|tiktok)\b|(?:\d[\s.-]?){10}/i, 'trae un contacto o un enlace'],
  [/(?<!año )\bnuev[oa]s?\b|\b(?:sin (?:usar|abrir)|por estrenar|(?:buen|perfecto|excelente) estado)\b/i, 'habla de la condición de la pieza'],
  [/\b(?:cura[rn]?|curativ[oa]s?|alivia[rn]?|medicinal(?:es)?|terap[eé]utic[oa]s?|enfermedad(?:es)?|cl[ií]nicamente)\b/i, 'hace una afirmación médica'],
  // «marco para poner la foto» sí pasa: solo cae el texto que habla de la foto o de los datos que recibió el modelo.
  [/\b(?:en (?:la|esta) (?:foto(?:graf[ií]a)?|imagen)|(?:la|esta) (?:foto(?:graf[ií]a)?|imagen) (?:es|est[aá]|no|se|muestra)|seg[uú]n (?:los|sus) datos|los datos (?:dicen|indican|no))(?![\p{L}])/iu, 'habla de la foto o de los datos'],
];

/** El texto listo para guardar. Lanza con el motivo si está vacío, es muy largo o rompe una regla. A una persona solo se le exige no poner precio ni contacto. */
export function revisarDescripcion(bruta: unknown, persona = false): string {
  const texto = String(bruta ?? '').replace(/[<>\p{Extended_Pictographic}\p{Regional_Indicator}\u{200d}\u{fe0f}]/gu, '').replace(/\s+/g, ' ').trim();
  if (!texto) throw new Error('El modelo no reconoció la pieza.');
  if (texto.length > MAX_LETRAS) throw new Error(`Se descartó: pasa de ${MAX_LETRAS} letras.`);
  const falla = PROHIBIDO.slice(0, persona ? 2 : PROHIBIDO.length).find(([regla]) => regla.test(texto));
  if (falla) throw new Error(`Se descartó: ${falla[1]}.`);
  return texto;
}

/**
 * Los datos como se guardan: lista JSON de hasta 5, o '' si no hay. De la IA se descarta el dato que rompa una regla y se queda lo demás;
 * a una persona se le dice cuál no pasa.
 */
export function revisarCaracteristicas(bruta: unknown, persona = false): string {
  const datos: string[] = [];
  for (const uno of Array.isArray(bruta) ? bruta : []) {
    if (!String(uno ?? '').trim()) continue;
    try {
      const texto = revisarDescripcion(uno, persona).replace(/\.+$/, '');
      if (texto.length > MAX_LETRAS_DATO) throw new Error(`Cada dato lleva hasta ${MAX_LETRAS_DATO} letras.`);
      datos.push(texto);
    } catch (e) {
      if (persona) throw e;
    }
  }
  if (persona && datos.length > MAX_DATOS) throw new Error(`Son ${MAX_DATOS} datos como máximo.`);
  return datos.length ? JSON.stringify(datos.slice(0, MAX_DATOS)) : '';
}
/** Lo guardado, como lista. */
export const listaDeDatos = (guardado: unknown): string[] => (guardado ? JSON.parse(String(guardado)) as string[] : []);

interface Pieza {
  id: string; nombre: string; marca: string; categoria: string; talla: string | null; estado_fisico: string; foto_key: string;
  proveedor: string | null; departamento: string | null;
}
interface Uso { entrada: number; salida: number }

/** Los datos de la pieza que lee el modelo. Sin precio ni código, para que no puedan aparecer en el texto. */
function datosDePieza(p: Pieza): string {
  return [
    `Pieza: ${p.nombre}.`,
    p.marca && `Marca: ${p.marca}.`,
    `Categoría: ${CATEGORIAS.find(([clave]) => clave === p.categoria)?.[1] ?? p.categoria}.`,
    p.talla && `Talla: ${p.talla}.`,
    p.proveedor && `Texto del proveedor: ${p.proveedor}.`,
    p.departamento && `Departamento del proveedor: ${p.departamento}.`,
    p.estado_fisico !== 'nuevo' && `Grado ${nombreEstado(p.estado_fisico)}: no es nueva. No afirmes que está completa, que funciona ni qué incluye.`,
  ].filter(Boolean).join('\n');
}

/** Una llamada al modelo con la foto propia de la pieza. `uso` se llena aunque el texto no sirva: esos tokens también se cobran. */
async function escribirDescripcion(env: Env, p: Pieza, uso: Uso): Promise<{ texto: string; datos: string }> {
  const foto = await env.FOTOS.get(p.foto_key);
  if (!foto) throw new Error('No se encontró la foto.');
  const bruto = await conClaude(base64(await foto.arrayBuffer()), env, INSTRUCCION, ESQUEMA, datosDePieza(p), (u) => {
    uso.entrada = u.input_tokens;
    uso.salida = u.output_tokens;
  });
  const r = bruto as { descripcion?: unknown; caracteristicas?: unknown } | null;
  return { texto: revisarDescripcion(r?.descripcion), datos: revisarCaracteristicas(r?.caracteristicas) };
}

/* ---------- Las muestras ---------- */

/**
 * La última corrida, en una fila de `config`: {corrida, por, modelo, inicio, fin, piezas: [{id, entrada, salida, error}]}. Es a la vez el candado
 * (una corrida a la vez) y el recibo de los tokens; el texto vive en `productos`.
 */
// ponytail: solo la última. Al generar en la captura, el consumo va en una tabla con fecha si se quiere el histórico.
const CLAVE = 'descripciones_muestra';
interface Corrida {
  corrida: string; por: string; modelo: string; inicio: string; fin: string | null;
  piezas: { id: string; entrada: number; salida: number; error: string | null }[];
}

const costoUsd = (uso: Uso) => Math.round((uso.entrada * PRECIO_MILLON_USD.entrada + uso.salida * PRECIO_MILLON_USD.salida) * 10) / 1e7;

async function leerMuestras(env: Env) {
  const fila = await env.DB.prepare('select valor from config where clave = ?').bind(CLAVE).first<{ valor: string }>();
  const pendientes = (await env.DB.prepare(`select count(*) as n from productos p where ${PENDIENTE}`).first<{ n: number }>())?.n ?? 0;
  const base = { maximo: MAXIMO_MUESTRAS, precio_millon_usd: PRECIO_MILLON_USD, pendientes, costo_pieza_usd: COSTO_ESTIMADO_USD };
  if (!fila) return { ...base, corrida: null, en_curso: false, piezas: [], total: { con_texto: 0, tokens_entrada: 0, tokens_salida: 0, costo_usd: 0 } };
  const c = JSON.parse(fila.valor) as Corrida;
  const { results } = await env.DB.prepare(`select id, codigo, nombre, estado_fisico, descripcion, caracteristicas from productos
    where id in (select json_extract(value, '$.id') from json_each(?))`).bind(JSON.stringify(c.piezas))
    .all<{ id: string; codigo: string | null; nombre: string; estado_fisico: string; descripcion: string; caracteristicas: string }>();
  const porId = new Map(results.map((p) => [p.id, p]));
  const suma = c.piezas.reduce((t, p) => ({ entrada: t.entrada + p.entrada, salida: t.salida + p.salida }), { entrada: 0, salida: 0 });
  const piezas = c.piezas.map((p) => {
    const pieza = porId.get(p.id);
    return { id: p.id, codigo: pieza?.codigo ?? '', nombre: pieza?.nombre ?? 'Pieza eliminada', grado: nombreEstado(pieza?.estado_fisico ?? 'nuevo'),
      descripcion: p.error ? '' : pieza?.descripcion ?? '', caracteristicas: p.error ? [] : listaDeDatos(pieza?.caracteristicas), error: p.error, tokens_entrada: p.entrada, tokens_salida: p.salida, costo_usd: costoUsd(p) };
  });
  const cobradas = c.piezas.filter((p) => p.entrada > 0).length;
  if (cobradas) base.costo_pieza_usd = costoUsd({ entrada: suma.entrada / cobradas, salida: suma.salida / cobradas });
  return {
    ...base, corrida: c.corrida, por: c.por, modelo: c.modelo, inicio: c.inicio, fin: c.fin,
    en_curso: !c.fin && Date.parse(c.inicio) > Date.now() - LIMITE_CORRIDA_MS,
    piezas,
    total: { con_texto: piezas.filter((p) => p.descripcion).length, tokens_entrada: suma.entrada, tokens_salida: suma.salida, costo_usd: costoUsd(suma) },
  };
}

/** Una pieza a la que todavía se le puede pedir descripción. Grado D fuera: es merma, nunca se ofrece. */
const PENDIENTE = `p.descripcion = '' and p.descripcion_intentos = 0 and p.foto_key <> '' and trim(p.nombre) <> '' and p.estado_analisis = 'listo'
  and p.estado_fisico <> 'caducado' and p.propietario = 'dolaron' and p.sin_inventario = 0 and p.por_aprobar = 0 and (p.stock > 0 or ${HAY_EN_SUCURSAL})`;
const COLUMNAS_PIEZA = 'p.id, p.nombre, p.marca, p.categoria, p.talla, p.estado_fisico, p.foto_key, m.descripcion as proveedor, m.departamento';
const DE_PIEZAS = "from productos p left join manifiesto m on m.upc = ltrim(p.upc, '0')";

/** Hasta 20 muestras: una de cada categoría en grado A y una de B y otra de C, y así hasta completar. */
async function elegirMuestras(env: Env): Promise<Pieza[]> {
  return (await env.DB.prepare(`select id, nombre, marca, categoria, talla, estado_fisico, foto_key, proveedor, departamento from (
      select ${COLUMNAS_PIEZA},
        row_number() over (partition by case when p.estado_fisico = 'nuevo' then p.categoria else p.estado_fisico end order by random()) as turno
      ${DE_PIEZAS} where ${PENDIENTE})
    order by turno, random() limit ?`).bind(MAXIMO_MUESTRAS).all<Pieza>()).results;
}

/** Lo pendiente, lo más nuevo primero. `desde` = solo lo capturado a partir de ese momento. */
async function elegirPendientes(env: Env, limite: number, desde = ''): Promise<Pieza[]> {
  return (await env.DB.prepare(`select ${COLUMNAS_PIEZA} ${DE_PIEZAS} where ${PENDIENTE} and p.creado_en >= ? order by p.creado_en desc limit ?`)
    .bind(desde, limite).all<Pieza>()).results;
}

interface Resultado { uso: Uso; texto: string; datos: string; error: string | null; proveedor: boolean }

/**
 * Pide el texto de una pieza. Antes de llamar la marca como pedida: el cron, el botón y un doble toque no la cobran dos veces.
 * Si el que falla es el proveedor (saturado, sin red) se le quita la marca para otra corrida. Devuelve null si otro ya la tomó.
 */
async function pedirDescripcion(env: Env, p: Pieza): Promise<Resultado | null> {
  const { meta } = await env.DB.prepare("update productos set descripcion_intentos = 1 where id = ? and descripcion_intentos = 0 and descripcion = ''").bind(p.id).run();
  if (!meta.changes) return null;
  const r: Resultado = { uso: { entrada: 0, salida: 0 }, texto: '', datos: '', error: null, proveedor: false };
  try {
    Object.assign(r, await escribirDescripcion(env, p, r.uso));
  } catch (e) {
    r.error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    r.proveedor = fallaDelProveedor(e);
    console.warn(JSON.stringify({ mensaje: 'descripción fallida', id: p.id, error: r.error }));
  }
  return r;
}

/** Lo que se guarda del resultado. Lo que ya tenga texto (de una persona o de otra corrida) no se pisa, ni cuenta como edición de inventario. */
function guardado(env: Env, id: string, r: Resultado) {
  if (r.texto) return [
    env.DB.prepare("update productos set descripcion = ?, descripcion_estado = 'borrador' where id = ? and descripcion = ''").bind(r.texto, id),
    ...(r.datos ? [env.DB.prepare("update productos set caracteristicas = ?, caracteristicas_estado = 'borrador' where id = ? and caracteristicas = ''").bind(r.datos, id)] : []),
  ];
  return r.proveedor ? [env.DB.prepare('update productos set descripcion_intentos = 0 where id = ?').bind(id)] : [];
}

/** Genera y guarda una pieza de una corrida de /cm. Nunca lanza: el fallo queda anotado en su renglón y las demás siguen. */
async function hacerEnCorrida(env: Env, corrida: string, p: Pieza): Promise<void> {
  try {
    const r = await pedirDescripcion(env, p);
    if (!r) return;
    // Juntos: un borrador nunca queda sin su consumo.
    await env.DB.batch([
      ...guardado(env, p.id, r),
      env.DB.prepare("update config set valor = json_insert(valor, '$.piezas[#]', json(?)) where clave = ? and json_extract(valor, '$.corrida') = ?")
        .bind(JSON.stringify({ id: p.id, ...r.uso, error: r.error }), CLAVE, corrida),
    ]);
  } catch (e) {
    console.error(JSON.stringify({ mensaje: 'descripción sin guardar', id: p.id, error: String(e).slice(0, 200) }));
  }
}

/** Hasta `A_LA_VEZ` piezas a la vez. */
async function enParalelo(cola: Pieza[], hacer: (p: Pieza) => Promise<void>): Promise<void> {
  await Promise.all(Array.from({ length: A_LA_VEZ }, async () => {
    for (let p = cola.shift(); p; p = cola.shift()) await hacer(p);
  }));
}

/**
 * Cron de cada 15 min: borrador para las piezas capturadas desde la migración 135, una llamada por pieza. Va después de la captura,
 * así que no la frena y un fallo solo deja la pieza sin descripción.
 */
export async function procesarDescripciones(env: Env): Promise<void> {
  if (!env.ANTHROPIC_API_KEY) return;
  const desde = await env.DB.prepare("select valor from config where clave = 'descripciones_desde'").first<{ valor: string }>();
  if (!desde) return;
  const cola = await elegirPendientes(env, LOTE_CRON, desde.valor);
  await enParalelo(cola, async (p) => {
    const r = await pedirDescripcion(env, p);
    if (!r) return;
    const cambios = guardado(env, p.id, r);
    if (cambios.length) await env.DB.batch(cambios);
    if (r.proveedor) cola.length = 0;   // proveedor caído: el resto espera a la siguiente corrida
  });
}

async function generarMuestras(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = await request.json().catch(() => null) as { corrida?: unknown; llenar?: unknown } | null;
  const corrida = cuerpo?.corrida;
  const llenar = cuerpo?.llenar;   // cuántas piezas de lo que ya existe; sin él, son las muestras
  if (llenar !== undefined && !(Number.isInteger(llenar) && (llenar as number) >= 1 && (llenar as number) <= MAXIMO_MUESTRAS)) {
    return json({ error: `Cada tanda es de 1 a ${MAXIMO_MUESTRAS} piezas.` }, 400);
  }
  if (typeof corrida !== 'string' || !UUID.test(corrida)) return json({ error: 'Falta el identificador de la corrida.' }, 400);
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'Esta instancia no tiene llave de Claude: no se pueden generar descripciones.' }, 409);

  // El candado: gana un solo toque. El mismo id repetido (doble toque, reintento sin red) no vuelve a generar: recibe lo que ya hay.
  const nueva: Corrida = { corrida, por: correo, modelo: MODELO_CLAUDE, inicio: new Date().toISOString(), fin: null, piezas: [] };
  const tomada = await env.DB.prepare(`insert into config (clave, valor) values (?, ?) on conflict (clave) do update set valor = excluded.valor
      where json_extract(config.valor, '$.corrida') <> ? and (json_extract(config.valor, '$.fin') is not null or json_extract(config.valor, '$.inicio') < ?)`)
    .bind(CLAVE, JSON.stringify(nueva), corrida, new Date(Date.now() - LIMITE_CORRIDA_MS).toISOString()).run();
  if (!tomada.meta.changes) {
    const actual = await leerMuestras(env);
    return actual.corrida === corrida ? json(actual) : json({ error: 'Ya se están generando descripciones. Espera a que terminen.' }, 409);
  }

  try {
    const cola = llenar === undefined ? await elegirMuestras(env) : await elegirPendientes(env, llenar as number);
    await enParalelo(cola, (p) => hacerEnCorrida(env, corrida, p));
  } finally {
    await env.DB.prepare("update config set valor = json_set(valor, '$.fin', ?) where clave = ? and json_extract(valor, '$.corrida') = ?")
      .bind(new Date().toISOString(), CLAVE, corrida).run();
  }
  return json(await leerMuestras(env));
}

/* ---------- Revisar y aprobar ---------- */

/** Una página de borradores, lo más nuevo primero. `despues` = `fila` de la última que ya se vio. */
async function leerBorradores(env: Env, url: URL): Promise<Response> {
  const despues = Number(url.searchParams.get('despues')) || Number.MAX_SAFE_INTEGER;
  const porAprobar = "(descripcion_estado = 'borrador' or caracteristicas_estado = 'borrador') and estado_analisis <> 'descartado'";
  const [cuenta, pagina] = await Promise.all([
    env.DB.prepare(`select count(*) as n from productos where ${porAprobar}`).first<{ n: number }>(),
    env.DB.prepare(`select rowid as fila, id, codigo, nombre, descripcion, caracteristicas from productos
      where ${porAprobar} and rowid < ? order by rowid desc limit ?`).bind(despues, BORRADORES_POR_PAGINA).all<Record<string, unknown>>(),
  ]);
  return json({ total: cuenta?.n ?? 0, piezas: pagina.results.map((p) => ({ ...p, caracteristicas: listaDeDatos(p.caracteristicas) })) });
}

interface Decision { id: string; visto: string; texto: string; datos_visto?: string[]; datos?: string[] }

/** El estado de una columna según su valor nuevo (`?n`): sin cambios sigue siendo de la IA ('ia'); corregido, de la persona. */
const estadoDe = (columna: string, n: string) => `case when ${n} is null then ${columna}_estado when ${n} = '' then null when ${columna} <> ${n} then 'persona'
  when ${columna}_estado = 'borrador' then 'ia' else ${columna}_estado end`;

/** Una decisión de gerencia sobre lo que vio: aprobar (igual), corregir (otro texto) o quitar (vacío). Devuelve el motivo si no se pudo. */
async function decidir(env: Env, d: Decision): Promise<string | null> {
  let texto = d.texto.trim();
  // Sin `datos` (una pantalla vieja en caché) los datos se quedan como están.
  const vistos = d.datos_visto?.length ? JSON.stringify(d.datos_visto) : '';
  let datos: string | null = d.datos === undefined ? null : d.datos.length ? JSON.stringify(d.datos) : '';
  try {
    if (texto && texto !== d.visto) texto = revisarDescripcion(texto, true);
    if (datos && datos !== vistos) datos = revisarCaracteristicas(d.datos, true);
  } catch (e) { return (e as Error).message; }
  // `= visto`: nadie aprueba algo que no alcanzó a leer. Las expresiones del `set` ven la fila de antes.
  const { meta } = await env.DB.prepare(`update productos set descripcion_estado = ${estadoDe('descripcion', '?1')}, descripcion = ?1,
      caracteristicas_estado = ${estadoDe('caracteristicas', '?2')}, caracteristicas = coalesce(?2, caracteristicas), descripcion_intentos = 1
    where id = ?3 and descripcion = ?4 and (?2 is null or caracteristicas = ?5)`).bind(texto, datos, d.id, d.visto, vistos).run();
  return meta.changes ? null : 'La descripción cambió mientras la revisabas. Vuelve a abrirla.';
}

async function revisar(request: Request, env: Env): Promise<Response> {
  const cuerpo = await request.json().catch(() => null) as { piezas?: unknown } | null;
  const piezas = Array.isArray(cuerpo?.piezas) ? cuerpo.piezas as Partial<Record<keyof Decision, unknown>>[] : [];
  const lista = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= 20 && v.every((x) => typeof x === 'string'));
  if (!piezas.length || piezas.length > BORRADORES_POR_PAGINA
    || !piezas.every((p) => typeof p?.id === 'string' && UUID.test(p.id) && typeof p.visto === 'string' && typeof p.texto === 'string' && lista(p.datos) && lista(p.datos_visto))) {
    return json({ error: `Manda de 1 a ${BORRADORES_POR_PAGINA} piezas con su texto.` }, 400);
  }
  let hechas = 0;
  const fallas: { id: string; error: string }[] = [];
  for (const p of piezas as Decision[]) {
    const error = await decidir(env, p);
    if (error) fallas.push({ id: p.id, error }); else hechas += 1;
  }
  return json({ hechas, fallas });
}

/**
 * /api/cm/descripciones, solo gerencia (rutaCm ya lo revisó).
 * GET: la última corrida, cuántas piezas faltan y el costo por pieza. POST {corrida: uuid}: 20 muestras; con `llenar: n`, n de lo que ya existe.
 * GET /borradores: lo que falta aprobar. POST /revisar {piezas: [{id, visto, texto, datos_visto, datos}]}: aprobar, corregir o quitar.
 */
export async function rutaDescripciones(request: Request, env: Env, correo: string): Promise<Response> {
  const url = new URL(request.url);
  const sub = url.pathname.slice('/api/cm/descripciones'.length);
  if (sub === '' && request.method === 'GET') return json(await leerMuestras(env));
  if (sub === '' && request.method === 'POST') return generarMuestras(request, env, correo);
  if (sub === '/borradores' && request.method === 'GET') return leerBorradores(env, url);
  if (sub === '/revisar' && request.method === 'POST') return revisar(request, env);
  return json({ error: 'Método no permitido.' }, 405);
}
