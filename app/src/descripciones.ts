/**
 * Descripción de cada pieza: qué es y para qué sirve (Issue #723). Decisión de Isaac (26/12/2026): con el modelo que ya lee las fotos
 * (Claude Haiku 5.5) y primero 20 muestras, para revisar la redacción y el costo real.
 * Aquí solo están las muestras, en /cm y solo para gerencia. Todo se guarda como 'borrador': ni el sitio, ni el portal, ni Mercado Libre
 * leen `productos.descripcion`, y la captura todavía no la genera.
 */
import { base64, conClaude, MODELO_CLAUDE } from './analisis.ts';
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

/* ---------- Un texto ---------- */

const INSTRUCCION = [
  'Escribes la descripción de las piezas de una tienda de mercancía americana en San Luis Potosí, México.',
  'Di qué es la pieza y para qué sirve, para alguien que nunca la ha visto. En español de México, claro y directo:',
  'de 2 a 4 oraciones cortas, entre 120 y 350 letras en total, en un solo párrafo.',
  '\n\nUsa SOLO lo que digan los datos que recibes o lo que se vea en la foto. No inventes medidas, materiales, funciones, piezas incluidas,',
  'compatibilidad ni edad recomendada: lo que no consta no se menciona. El texto del proveedor viene en inglés y abreviado: tradúcelo;',
  'si no corresponde a lo que se ve en la foto, manda la foto.',
  '\n\nNo escribas nunca: precios, ofertas ni descuentos; teléfonos, redes sociales, correos, direcciones ni enlaces; existencias, envíos ni garantía.',
  'No hables de la condición de la pieza (si es nueva, usada, abierta o en buen estado): eso va aparte.',
  'Sin afirmaciones médicas ni de salud, aunque el empaque las traiga: di solo qué es y cómo se usa.',
  'Sin frases de venta, emojis, signos de exclamación, listas ni comillas.',
  '\n\nSi no reconoces la pieza, responde con la descripción vacía.',
].join(' ');
const ESQUEMA = { type: 'object', properties: { descripcion: { type: 'string' } }, required: ['descripcion'], additionalProperties: false } as const;

/** Lo que el texto nunca lleva (Issue #723). El modelo ya tiene la instrucción; esto lo asegura, y un texto que cae aquí no se guarda. */
// La condición se revisa en todos los grados, también en A: el grado puede bajar después y el texto ya estaría escrito.
const PROHIBIDO: [RegExp, string][] = [
  [/\$|\b(?:pesos|mxn|usd|precios?|ofertas?|descuentos?|rebajas?)\b/i, 'habla de precio u ofertas'],
  [/https?:|www\.|\.(?:com|mx|net)\b|@|\b(?:whatsapp|instagram|facebook|tiktok)\b|(?:\d[\s.-]?){10}/i, 'trae un contacto o un enlace'],
  [/(?<!año )\bnuev[oa]s?\b|\b(?:sin (?:usar|abrir)|por estrenar|(?:buen|perfecto|excelente) estado)\b/i, 'habla de la condición de la pieza'],
  [/\b(?:cura[rn]?|curativ[oa]s?|alivia[rn]?|medicinal(?:es)?|terap[eé]utic[oa]s?|enfermedad(?:es)?|cl[ií]nicamente)\b/i, 'hace una afirmación médica'],
];

/** El texto listo para guardar. Lanza con el motivo si está vacío, es muy largo o rompe una regla. */
export function revisarDescripcion(bruta: unknown): string {
  const texto = String(bruta ?? '').replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u{200d}\u{fe0f}]/gu, '').replace(/\s+/g, ' ').trim();
  if (!texto) throw new Error('El modelo no reconoció la pieza.');
  if (texto.length > MAX_LETRAS) throw new Error(`Se descartó: pasa de ${MAX_LETRAS} letras.`);
  const falla = PROHIBIDO.find(([regla]) => regla.test(texto));
  if (falla) throw new Error(`Se descartó: ${falla[1]}.`);
  return texto;
}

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
async function escribirDescripcion(env: Env, p: Pieza, uso: Uso): Promise<string> {
  const foto = await env.FOTOS.get(p.foto_key);
  if (!foto) throw new Error('No se encontró la foto.');
  const bruto = await conClaude(base64(await foto.arrayBuffer()), env, INSTRUCCION, ESQUEMA, datosDePieza(p), (u) => {
    uso.entrada = u.input_tokens;
    uso.salida = u.output_tokens;
  });
  return revisarDescripcion((bruto as { descripcion?: unknown } | null)?.descripcion);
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
  const base = { maximo: MAXIMO_MUESTRAS, precio_millon_usd: PRECIO_MILLON_USD };
  if (!fila) return { ...base, corrida: null, en_curso: false, piezas: [], total: { con_texto: 0, tokens_entrada: 0, tokens_salida: 0, costo_usd: 0 } };
  const c = JSON.parse(fila.valor) as Corrida;
  const { results } = await env.DB.prepare(`select id, codigo, nombre, estado_fisico, descripcion from productos
    where id in (select json_extract(value, '$.id') from json_each(?))`).bind(JSON.stringify(c.piezas))
    .all<{ id: string; codigo: string | null; nombre: string; estado_fisico: string; descripcion: string }>();
  const porId = new Map(results.map((p) => [p.id, p]));
  const suma = c.piezas.reduce((t, p) => ({ entrada: t.entrada + p.entrada, salida: t.salida + p.salida }), { entrada: 0, salida: 0 });
  const piezas = c.piezas.map((p) => {
    const pieza = porId.get(p.id);
    return { id: p.id, codigo: pieza?.codigo ?? '', nombre: pieza?.nombre ?? 'Pieza eliminada', grado: nombreEstado(pieza?.estado_fisico ?? 'nuevo'),
      descripcion: p.error ? '' : pieza?.descripcion ?? '', error: p.error, tokens_entrada: p.entrada, tokens_salida: p.salida, costo_usd: costoUsd(p) };
  });
  return {
    ...base, corrida: c.corrida, por: c.por, modelo: c.modelo, inicio: c.inicio, fin: c.fin,
    en_curso: !c.fin && Date.parse(c.inicio) > Date.now() - LIMITE_CORRIDA_MS,
    piezas,
    total: { con_texto: piezas.filter((p) => p.descripcion).length, tokens_entrada: suma.entrada, tokens_salida: suma.salida, costo_usd: costoUsd(suma) },
  };
}

/** Hasta 20 piezas con foto y existencia, sin descripción: una de cada categoría en grado A y una de B y otra de C, y así hasta completar. */
async function elegirPiezas(env: Env): Promise<Pieza[]> {
  // Grado D fuera: es merma, nunca se ofrece.
  return (await env.DB.prepare(`select id, nombre, marca, categoria, talla, estado_fisico, foto_key, proveedor, departamento from (
      select p.id, p.nombre, p.marca, p.categoria, p.talla, p.estado_fisico, p.foto_key, m.descripcion as proveedor, m.departamento,
        row_number() over (partition by case when p.estado_fisico = 'nuevo' then p.categoria else p.estado_fisico end order by random()) as turno
      from productos p left join manifiesto m on m.upc = ltrim(p.upc, '0')
      where p.descripcion = '' and p.foto_key <> '' and trim(p.nombre) <> '' and p.estado_analisis = 'listo' and p.estado_fisico <> 'caducado'
        and p.propietario = 'dolaron' and p.sin_inventario = 0 and p.por_aprobar = 0 and (p.stock > 0 or ${HAY_EN_SUCURSAL}))
    order by turno, random() limit ?`).bind(MAXIMO_MUESTRAS).all<Pieza>()).results;
}

/** Genera y guarda una muestra. Nunca lanza: el fallo de una pieza queda anotado en su renglón y las demás siguen. */
async function hacerMuestra(env: Env, corrida: string, p: Pieza): Promise<void> {
  const uso: Uso = { entrada: 0, salida: 0 };
  let texto = '';
  let error: string | null = null;
  try {
    texto = await escribirDescripcion(env, p, uso);
  } catch (e) {
    error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    console.warn(JSON.stringify({ mensaje: 'muestra de descripción fallida', id: p.id, error }));
  }
  try {
    // Juntos: un borrador nunca queda sin su consumo. Lo que ya tenga texto (de una persona o de otra corrida) no se pisa.
    // No toca actualizado_en ni modificado_por: no es una edición de inventario.
    await env.DB.batch([
      ...(texto ? [env.DB.prepare("update productos set descripcion = ?, descripcion_estado = 'borrador' where id = ? and descripcion = ''").bind(texto, p.id)] : []),
      env.DB.prepare("update config set valor = json_insert(valor, '$.piezas[#]', json(?)) where clave = ? and json_extract(valor, '$.corrida') = ?")
        .bind(JSON.stringify({ id: p.id, ...uso, error }), CLAVE, corrida),
    ]);
  } catch (e) {
    console.error(JSON.stringify({ mensaje: 'muestra de descripción sin guardar', id: p.id, ...uso, error: String(e).slice(0, 200) }));
  }
}

async function generarMuestras(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = await request.json().catch(() => null) as { corrida?: unknown } | null;
  const corrida = cuerpo?.corrida;
  if (typeof corrida !== 'string' || !UUID.test(corrida)) return json({ error: 'Falta el identificador de la corrida.' }, 400);
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'Esta instancia no tiene llave de Claude: no se pueden generar muestras.' }, 409);

  // El candado: gana un solo toque. El mismo id repetido (doble toque, reintento sin red) no vuelve a generar: recibe lo que ya hay.
  const nueva: Corrida = { corrida, por: correo, modelo: MODELO_CLAUDE, inicio: new Date().toISOString(), fin: null, piezas: [] };
  const tomada = await env.DB.prepare(`insert into config (clave, valor) values (?, ?) on conflict (clave) do update set valor = excluded.valor
      where json_extract(config.valor, '$.corrida') <> ? and (json_extract(config.valor, '$.fin') is not null or json_extract(config.valor, '$.inicio') < ?)`)
    .bind(CLAVE, JSON.stringify(nueva), corrida, new Date(Date.now() - LIMITE_CORRIDA_MS).toISOString()).run();
  if (!tomada.meta.changes) {
    const actual = await leerMuestras(env);
    return actual.corrida === corrida ? json(actual) : json({ error: 'Ya se están generando muestras. Espera a que terminen.' }, 409);
  }

  try {
    const cola = await elegirPiezas(env);
    await Promise.all(Array.from({ length: A_LA_VEZ }, async () => {
      for (let p = cola.shift(); p; p = cola.shift()) await hacerMuestra(env, corrida, p);
    }));
  } finally {
    await env.DB.prepare("update config set valor = json_set(valor, '$.fin', ?) where clave = ? and json_extract(valor, '$.corrida') = ?")
      .bind(new Date().toISOString(), CLAVE, corrida).run();
  }
  return json(await leerMuestras(env));
}

/** /api/cm/descripciones, solo gerencia (rutaCm ya lo revisó). GET: la última corrida. POST {corrida: uuid}: genera hasta 20 muestras. */
export async function rutaDescripciones(request: Request, env: Env, correo: string): Promise<Response> {
  if (request.method === 'GET') return json(await leerMuestras(env));
  if (request.method === 'POST') return generarMuestras(request, env, correo);
  return json({ error: 'Método no permitido.' }, 405);
}
