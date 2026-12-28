/**
 * Analisis de la foto. Corre en segundo plano con ctx.waitUntil(): la captura
 * nunca lo espera y un fallo aqui no detiene al vendedor.
 *
 * Durante la prueba del paso 3 conviven dos implementaciones. Al terminar el
 * conteo de correcciones se borra la perdedora; no se construye una capa de
 * proveedores (docs/ARQUITECTURA-ESCANER.md).
 */
import Anthropic from '@anthropic-ai/sdk';
import { decodificarNombre } from './nombre.ts';
import { calcularPrecio, precioDesdeSugerencia } from './precio.ts';
import { CATEGORIAS as LISTA_CATEGORIAS, CLAVES_CATEGORIA } from '../public/categorias.js';
import { PARA_QUIEN, PRENDAS_ROPA } from '../public/ropa.js';
import { crearSolicitud } from './solicitudes-precio.ts';

export type Modelo = 'claude' | 'gemini';

/**
 * Punto de partida; la prueba de 20 fotos decide cual se queda.
 * Cada instancia elige el suyo con la variable MODELO_ANALISIS: la tienda corre
 * con Claude y la instancia prestada con Gemini, sobre la llave de su dueño.
 */
export function modeloPorDefecto(env: Env): Modelo {
  return env.MODELO_ANALISIS === 'gemini' ? 'gemini' : 'claude';
}

export const MODELO_CLAUDE = 'claude-haiku-5-5';
const MODELO_GEMINI = 'gemini-flash-latest';
// Vertex no publica alias `-latest`: version fija (GA 2026-09-02, retiro >= 2027-09).
const MODELO_VERTEX = 'gemini-3.8-flash';

/**
 * El analisis corre en ctx.waitUntil(), que el runtime corta a los 30 s: si lo
 * matan, la fila se queda en `pendiente` para siempre. Una sola llamada al
 * modelo por analisis; el peor caso con Claude es 2 intentos x 11 s + espera
 * del reintento (~1 s) = 23 s, y Gemini (con busqueda) un intento de 22 s;
 * debajo de ~27 s queda lo demas (R2, D1). Mutable solo para las pruebas.
 */
export const LIMITES_MS = { claude: 11_000, gemini: 22_000 };

const CATEGORIAS = CLAVES_CATEGORIA;

const INSTRUCCION = [
  'Eres el inspector de una tienda de mercancia americana de liquidacion en San Luis Potosi, Mexico.',
  'Identifica el articulo de la foto y estima **cuanto costaria nuevo en Mexico**, en pesos mexicanos,',
  'no su precio en dolares ni su precio original de tienda americana.',
  'Responde solo con el JSON pedido. Si no reconoces el articulo, deja el nombre vacio y el precio en 0:',
  'inventar un precio cuesta mas que dejarlo para revision manual.',
  '\n\nCOMO SE ESCRIBE EL NOMBRE. La misma pieza fotografiada dos veces tiene que dar el mismo',
  'nombre, o el inventario se llena de duplicados que nadie puede juntar.',
  '\n- Formato: articulo + marca + detalle que lo distinga (capacidad, medida, modelo), en ese orden.',
  '\n- En espanol, maximo seis palabras, singular, sin articulos ni adjetivos de venta.',
  '\n- Nada de color, estado, cantidad ni empaque, salvo que sea lo unico que distinga la pieza.',
  '\n- Ejemplos: "Licuadora Oster 10 velocidades", "Sarten Tramontina 24 cm", "Cafetera Mr. Coffee 12 tazas".',
  '\n\nMARCA: la del fabricante tal como se escribe ("Room Essentials", "e.l.f.", "Fiskars"); vacia si no se ve.',
  '\n\nCATEGORIA: la que usaria una tienda en linea para encontrarlo. "otros" solo si no cabe en ninguna:',
  ...LISTA_CATEGORIAS.map(([clave, nombre]) => `\n- ${clave}: ${nombre}`),
].join(' ');

/** Debajo de esto, los ejemplos son ruido y manda el porcentaje de la configuracion. */
const EJEMPLOS_MINIMOS = 5;
// Debajo de esto la sugerencia por ejemplos adivina: el Gigglescape salió en $49 con 0.55 y Isaac
// lo da en $79, justo lo que da el % de la categoría (#393).
const CONFIANZA_SUGERENCIA = 0.7;
const EJEMPLOS_MAXIMOS = 30;

export interface Ficha {
  nombre: string;
  marca: string;
  categoria: string;
  precio_lista_mxn: number;
  precio_venta_mxn: number;
  confianza: number;
}

export interface Ejemplo {
  nombre: string;
  categoria: string;
  precio_lista: number;
  precio: number;
}

/**
 * Las piezas donde Isaac corrigio el precio propuesto. No es una regla por
 * categoria — dos articulos de `hogar` pueden ir a 57 % y a 29 % — sino el
 * criterio con el que cobra, que ningun porcentaje alcanza a describir.
 * Con categoria o marca, prioriza ejemplos parecidos (#1067).
 */
export async function ejemplosDeIsaac(env: Env, categoria?: string, marca?: string): Promise<Ejemplo[]> {
  const marcaLimpia = marca?.trim().toLowerCase() || '';
  const catLimpia = categoria?.trim() || '';
  if (!catLimpia && !marcaLimpia) {
    const { results } = await env.DB.prepare(
      `select nombre, categoria, precio_lista, precio from productos
       where precio > 0 and precio_lista > 0 and precio_sugerido > 0 and precio <> precio_sugerido and nombre <> ''
       order by actualizado_en desc limit ?`,
    )
      .bind(EJEMPLOS_MAXIMOS)
      .all<Ejemplo>();
    return results;
  }
  const { results } = await env.DB.prepare(
    `select nombre, categoria, precio_lista, precio from productos
     where precio > 0 and precio_lista > 0 and precio_sugerido > 0 and precio <> precio_sugerido and nombre <> ''
     order by (case when ? <> '' and lower(marca) = ? then 2 when ? <> '' and categoria = ? then 1 else 0 end) desc,
              actualizado_en desc
     limit ?`,
  )
    .bind(marcaLimpia, marcaLimpia, catLimpia, catLimpia, EJEMPLOS_MAXIMOS)
    .all<Ejemplo>();
  return results;
}

/**
 * Nombres que ya existen en el inventario. Si la pieza nueva es la misma que una
 * de estas, el modelo reutiliza el nombre exacto en lugar de inventar una
 * variante ("Licuadora Oster" vs "Licuadora Oster negra"), que es como se
 * generan los duplicados que luego nadie junta.
 */
async function nombresExistentes(env: Env): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `select distinct nombre from productos
     where nombre <> '' and sin_inventario = 0
     order by actualizado_en desc limit 80`,
  ).all<{ nombre: string }>();
  return results.map((fila) => fila.nombre);
}

function bloqueNombres(nombres: string[]): string {
  if (nombres.length === 0) {
    return '';
  }
  return [
    '\n\nNombres que ya existen en el inventario:',
    nombres.map((n) => `- ${n}`).join('\n'),
    'Si la pieza de la foto es la misma que una de esas, responde con **ese nombre exacto**,',
    'letra por letra. Solo inventa un nombre nuevo si de verdad es otro articulo.',
  ].join('\n');
}

export function bloqueEjemplos(ejemplos: Ejemplo[]): string {
  if (ejemplos.length < EJEMPLOS_MINIMOS) {
    return '';
  }
  const lineas = ejemplos
    .map((e) => `${e.nombre} (${e.categoria}): nuevo en Mexico $${Math.round(e.precio_lista / 100)}, Isaac cobra $${Math.round(e.precio / 100)}`)
    .join('\n');
  return [
    '\n\nAsi cobra Isaac en su tienda. Son sus precios reales, no un porcentaje fijo:',
    lineas,
    'Propon `precio_venta_mxn` siguiendo ese criterio, no una regla por categoria.',
    'Si la pieza no se parece a ninguno de los ejemplos, deja `precio_venta_mxn` en 0.',
  ].join('\n');
}

const ESQUEMA = {
  type: 'object',
  properties: {
    nombre: { type: 'string', description: 'Nombre corto del articulo, en espanol.' },
    marca: { type: 'string', description: 'Marca del fabricante; vacia si no se ve.' },
    categoria: { type: 'string', enum: [...CATEGORIAS] },
    precio_lista_mxn: { type: 'number', description: 'Precio nuevo en Mexico, en pesos. 0 si no lo reconoces.' },
    precio_venta_mxn: { type: 'number', description: 'Lo que cobraria Isaac segun sus ejemplos. 0 si no hay ejemplos parecidos.' },
    confianza: { type: 'number', description: 'De 0 a 1.' },
    // #1204: 'no_se' y no '': Gemini rechaza una cadena vacía dentro de un enum.
    para: { type: 'string', enum: [...PARA_QUIEN, 'no_se'] },
    calzado: { type: 'string', enum: ['si', 'no', 'no_se'] },
  },
  required: ['nombre', 'marca', 'categoria', 'precio_lista_mxn', 'precio_venta_mxn', 'confianza', 'para', 'calzado'],
  additionalProperties: false,
} as const;

// Gemini acepta un subconjunto de JSON Schema y rechaza `additionalProperties`
// con un 400; Claude lo necesita para el modo estricto. Mismo esquema, esa llave
// de menos.
const { additionalProperties: _noEnGemini, ...ESQUEMA_GEMINI } = ESQUEMA;

export function base64(datos: ArrayBuffer): string {
  const bytes = new Uint8Array(datos);
  let binario = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binario += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binario);
}

/**
 * La busqueda de Google no convive con `responseSchema`: la API rechaza las dos
 * juntas. Con busqueda se pide el JSON en el prompt y se extrae del texto.
 */
function extraerJson(texto: string): Partial<Ficha> {
  const limpio = texto.replace(/```json|```/g, '');
  const inicio = limpio.indexOf('{');
  const fin = limpio.lastIndexOf('}');
  if (inicio < 0 || fin <= inicio) {
    throw new Error(`Respuesta sin JSON: ${texto.slice(0, 200)}`);
  }
  return JSON.parse(limpio.slice(inicio, fin + 1)) as Partial<Ficha>;
}

const PIDE_JSON = [
  '\n\nAntes de responder, busca el precio REAL DE VENTA ACTUAL de este articulo nuevo en tiendas mexicanas',
  '(Amazon Mexico, Mercado Libre, Walmart Mexico, Liverpool, Coppel). Usa el precio vigente al que hoy se vende',
  '(no el precio de lista inflado ni el precio tachado/MSRP, ni una estimacion de memoria).',
  'Si no se vende en Mexico, busca su precio actual en tiendas de Estados Unidos (Target, Walmart, Amazon) y ponlo en `precio_usd`',
  'dejando `precio_lista_mxn` en 0 (no conviertas monedas). Si no encuentras precio, deja ambos en 0.',
  '\nResponde SOLO con este JSON, sin texto alrededor:',
  `{"nombre":"","marca":"","categoria":"${CATEGORIAS.join('|')}","precio_lista_mxn":0,"precio_usd":0,"precio_venta_mxn":0,"confianza":0,"para":"","calzado":""}`,
].join(' ');

const INSTRUCCION_PARA = [
  '\n\nPARA QUIEN (solo ropa y calzado; en otra categoria responde "no_se" en los dos):',
  `\n- \`para\`: ${PARA_QUIEN.join(', ')} o no_se, segun el corte, la etiqueta y la talla. "adulto" = de adulto sin genero claro:`,
  'una camiseta estampada, sudadera, pants o gorra de tamano de adulto que no distingue dama de caballero es adulto, no no_se;',
  '"infantil" = de nino o nina sin genero claro. Una talla que empieza con "Niño" es de nino o nina (infantil si la prenda no',
  'muestra cual; la palabra no implica masculino); una talla en meses es bebe. Una talla de calzado de 22.5 o mas sin "Niño" es de adulto. Un personaje infantil no hace infantil una',
  'prenda de tamano de adulto. no_se solo si tampoco se distingue si es de adulto o de nino, o si no es una prenda.',
  '\n- `calzado`: "si" para zapato, tenis, bota, sandalia o pantufla; "no" para lo demas; "no_se" si no se distingue.',
  'Cuenta el articulo que nombra la pieza, no lo que ademas trae puesto el modelo: unos shorts en una persona con sandalias no son calzado.',
].join(' ');

/** Lo que ya se sabe de la pieza y ayuda a decidir para quién es (#1204). */
function pistasRopa(talla?: string | null, departamento?: string | null): string {
  const pistas = [talla && `Talla capturada: ${talla}.`, departamento && `Departamento en el manifiesto: ${departamento}.`].filter(Boolean).join(' ');
  // Van en el mensaje de cualquier categoría: que no muevan nombre ni precio.
  return pistas && `Pistas SOLO para \`para\` y \`calzado\` (no cambian nombre, marca, categoria ni precio): ${pistas}`;
}

/**
 * #1204: fallo del proveedor (tope, saturación, llave, saldo, modelo o red), no de la pieza: el relleno corta la corrida sin contarlo.
 */
export function fallaDelProveedor(error: unknown): boolean {
  const mensaje = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (error instanceof Anthropic.APIConnectionError) return true;
  const status = error instanceof Anthropic.APIError ? error.status : Number(/Gemini (\d{3})\b/.exec(mensaje)?.[1]);
  if (status && ([401, 403, 404, 429].includes(status) || status >= 500)) return true;
  return /api.?key|llave|authentication|credit balance|network|fetch failed|failed to fetch|TimeoutError|AbortError/i.test(mensaje);
}

/** Lo contestado por el modelo, como se guarda: `para` '' = no pudo decidir; null = no contestó. */
export function leerParaCalzado(cruda: unknown): { para: string | null; calzado: 0 | 1 | null } {
  const { para, calzado } = (cruda ?? {}) as { para?: unknown; calzado?: unknown };
  return {
    para: para === 'no_se' ? '' : PARA_QUIEN.includes(String(para)) ? String(para) : null,
    calzado: calzado === 'si' ? 1 : calzado === 'no' ? 0 : null,
  };
}

const ESQUEMA_PARA = {
  type: 'object', properties: { para: ESQUEMA.properties.para, calzado: ESQUEMA.properties.calzado },
  required: ['para', 'calzado'], additionalProperties: false,
} as const;

/** #1204: solo los dos datos, para la ropa que ya existe (src/ropa-ia.ts). */
export async function analizarParaQuien(datos: ArrayBuffer, env: Env, pieza: { nombre: string; talla?: string | null; departamento?: string | null }) {
  const instruccion = `Eres el inspector de una tienda de mercancia americana en San Luis Potosi, Mexico. La pieza de la foto es de la categoria ropa (incluye calzado). Responde solo con el JSON pedido.${INSTRUCCION_PARA}`;
  const texto = `Pieza: ${pieza.nombre}. ${pistasRopa(pieza.talla, pieza.departamento)}`.trim();
  const foto = base64(datos);
  const { additionalProperties: _omit, ...esquemaGemini } = ESQUEMA_PARA;
  return leerParaCalzado(modeloPorDefecto(env) === 'gemini'
    ? await conGemini(foto, env, instruccion, false, esquemaGemini, texto)
    : await conClaude(foto, env, instruccion, ESQUEMA_PARA, texto));
}

export function tieneLlaveGemini(env: Env): boolean {
  return !!(env.VERTEX_API_KEY || env.GEMINI_API_KEY || env.GEMINI2_API_KEY);
}

function normalizar(cruda: Partial<Ficha>): Ficha {
  const categoria = String(cruda.categoria ?? '');
  return {
    nombre: decodificarNombre(String(cruda.nombre ?? '')).slice(0, 120),
    marca: String(cruda.marca ?? '').trim().slice(0, 60),
    categoria: CATEGORIAS.includes(categoria) ? categoria : 'otros',
    precio_lista_mxn: Math.max(0, Math.round(Number(cruda.precio_lista_mxn ?? 0))),
    precio_venta_mxn: Math.max(0, Math.round(Number(cruda.precio_venta_mxn ?? 0))),
    confianza: Math.min(1, Math.max(0, Number(cruda.confianza ?? 0))),
  };
}

/** El formato real de la foto, por sus primeros bytes: las que vienen de la web (#413) pueden ser WebP o PNG y Claude rechaza un tipo que no coincide. */
export const tipoDeFoto = (data: string) =>
  data.startsWith('iVBOR') ? 'image/png' as const : data.startsWith('UklGR') ? 'image/webp' as const : data.startsWith('R0lGOD') ? 'image/gif' as const : 'image/jpeg' as const;

/** `alUsar` recibe los tokens cobrados, tambien si la respuesta despues no sirve (#723). */
export async function conClaude(foto: string | string[], env: Env, instruccion: string, esquema: any = ESQUEMA, textoUsuario = 'Identifica este articulo.',
  alUsar?: (uso: Anthropic.Usage) => void): Promise<unknown> {
  // Un reintento (no los 2 de fabrica) cubre un 429/529 en la captura por lotes.
  const cliente = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: LIMITES_MS.claude, maxRetries: 1 });
  const respuesta = await cliente.messages.create({
    model: MODELO_CLAUDE,
    // Haiku 5.5 piensa por omision y lo pensado cuenta aqui: con 512 una foto
    // dificil se quedaba sin JSON. `low` piensa poco o nada en una foto clara.
    max_tokens: 2048,
    system: instruccion,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: esquema } },
    messages: [
      {
        role: 'user',
        content: [
          ...(Array.isArray(foto) ? foto : [foto]).map((data) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: tipoDeFoto(data), data } })),
          { type: 'text', text: textoUsuario },
        ],
      },
    ],
  });
  alUsar?.(respuesta.usage);
  const texto = respuesta.content.map((bloque) => (bloque.type === 'text' ? bloque.text : '')).join('');
  // Un rechazo (filtros de seguridad) o el tope de tokens llegan sin JSON: que
  // el error en la fila lo diga en vez de un "Unexpected end of JSON input".
  if (respuesta.stop_reason === 'refusal' || respuesta.stop_reason === 'max_tokens') {
    throw new Error(`Claude no respondio la ficha (${respuesta.stop_reason}).`);
  }
  return JSON.parse(texto);
}

export interface RespuestaGemini {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; inlineData?: { mimeType?: string; data?: string } }> };
    groundingMetadata?: { groundingChunks?: Array<{ web?: { title?: string; uri?: string } }> };
  }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

// #413: mismo transporte para análisis y búsqueda; las imágenes solo usan grounding.
// #888: con `modelo` (otro modelo de Vertex, p. ej. el de imagen) exige VERTEX_API_KEY y lanza si falta: nunca cae a AI Studio, que no lo tiene.
// #900: con `modelo` y `aiStudio` (solo lo pide quien ya eligió ese transporte: las portadas) va a AI Studio con GEMINI_API_KEY o GEMINI2_API_KEY,
// aunque haya VERTEX_API_KEY. Sin `aiStudio` nada cambia para nadie.
export async function consultarGemini(env: Env, cuerpo: Record<string, unknown>, limiteMs: number, modelo?: string, aiStudio = false): Promise<RespuestaGemini> {
  // Con VERTEX_API_KEY se cobra al proyecto de Google Cloud (Issue #363), no a
  // la cuota de AI Studio que se acabo en #91. Mismo cuerpo para las dos.
  // Las dos instancias tienen secretos independientes, pero no siempre con el
  // mismo nombre: se acepta cualquiera de los dos en lugar de obligar a
  // recapturar la llave.
  const llave = env.GEMINI_API_KEY || env.GEMINI2_API_KEY;
  if (aiStudio && modelo && !llave) throw new Error(`Falta GEMINI_API_KEY o GEMINI2_API_KEY para el modelo ${modelo}.`);
  if (modelo && !aiStudio && !env.VERTEX_API_KEY) throw new Error(`Falta VERTEX_API_KEY para el modelo ${modelo}.`);
  if (!env.VERTEX_API_KEY && !llave) {
    throw new Error('Falta la llave de Gemini (VERTEX_API_KEY, GEMINI_API_KEY o GEMINI2_API_KEY).');
  }
  const url = aiStudio && modelo
    ? `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${llave}`
    : env.VERTEX_API_KEY
    ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${modelo ?? MODELO_VERTEX}:generateContent?key=${env.VERTEX_API_KEY}`
    : `https://generativelanguage.googleapis.com/v1beta/models/${MODELO_GEMINI}:generateContent?key=${llave}`;
  const respuesta = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(limiteMs),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });
  if (!respuesta.ok) {
    throw new Error(`Gemini ${respuesta.status}: ${(await respuesta.text()).slice(0, 200)}`);
  }
  return await respuesta.json() as RespuestaGemini;
}

/** Respuesta de la API Interactions de AI Studio (#906): los bloques salen en `steps[].content[]`; los tokens, en `usage`. */
export interface RespuestaInteraccion {
  status?: string;
  steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string; data?: string; mime_type?: string }> }>;
  usage?: { total_input_tokens?: number; total_output_tokens?: number };
}

// #906: `gemini-nano-banana-2.1` solo documenta esta API (aistudio.google.com/docs/image-generation, 22/11/2026), no generateContent.
// Mismo convenio de error que consultarGemini («Gemini <status>: <inicio del cuerpo>»), así la clasificación de portadas no cambia.
// A diferencia de aquella, la llave viaja en el encabezado `x-goog-api-key` (como en la documentación), no en la URL.
// `Api-Revision` es el que llevan los ejemplos de la guía; sin él la API usa su revisión por omisión, que no se probó.
const REVISION_INTERACTIONS = '2026-05-20';
export async function consultarInteraccion(env: Env, cuerpo: Record<string, unknown>, limiteMs: number): Promise<RespuestaInteraccion> {
  const llave = env.GEMINI_API_KEY || env.GEMINI2_API_KEY;
  if (!llave) throw new Error('Falta GEMINI_API_KEY o GEMINI2_API_KEY para la API Interactions.');
  const respuesta = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    signal: AbortSignal.timeout(limiteMs),
    headers: { 'content-type': 'application/json', 'x-goog-api-key': llave, 'api-revision': REVISION_INTERACTIONS },
    body: JSON.stringify(cuerpo),
  });
  if (!respuesta.ok) {
    throw new Error(`Gemini ${respuesta.status}: ${(await respuesta.text()).slice(0, 200)}`);
  }
  return await respuesta.json() as RespuestaInteraccion;
}

export async function conGemini(foto: string | null, env: Env, instruccion: string, buscar = false, esquema: any = ESQUEMA_GEMINI,
  textoUsuario = 'Identifica este articulo.', limiteMs = LIMITES_MS.gemini, pideJson = PIDE_JSON): Promise<unknown> {
  const cuerpo = await consultarGemini(env, {
    systemInstruction: { parts: [{ text: buscar ? instruccion + pideJson : instruccion }] },
    contents: [
      {
        // Vertex exige el rol; AI Studio lo acepta.
        role: 'user',
        // Sin foto: solo texto, como la búsqueda por código de barras (#373).
        parts: [
          ...(foto ? [{ inlineData: { mimeType: 'image/jpeg', data: foto } }] : []),
          { text: textoUsuario },
        ],
      },
    ],
    // Con busqueda, el esquema estructurado no esta permitido: van excluyentes.
    ...(buscar ? { tools: [{ googleSearch: {} }] } : {}),
    generationConfig: {
      // gemini-3.8-flash piensa en MEDIUM por omision y, con busqueda, paso
      // de los 22 s en sandbox (#363). LOW basta para leer una foto.
      // #904: en AI Studio no se manda: la documentación no dice a qué modelo apunta `gemini-flash-latest` y thinkingLevel
      // da error en modelos anteriores a Gemini 3. Medir con el aviso `gemini_ultimo_aviso` antes de cambiarlo.
      ...(env.VERTEX_API_KEY ? { thinkingConfig: { thinkingLevel: 'LOW' } } : {}),
      ...(buscar ? {} : { responseMimeType: 'application/json', responseSchema: esquema }),
    },
  }, limiteMs);
  const texto = (cuerpo.candidates?.[0]?.content?.parts ?? [])
    .map((parte) => parte.text ?? '')
    .join('');
  if (!buscar) {
    return JSON.parse(texto || '{}');
  }
  // De donde salio el precio (el dominio de cada pagina), para el log del analisis.
  const fuentes = (cuerpo.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [])
    .map((pedazo) => pedazo.web?.title ?? '')
    .filter(Boolean)
    .slice(0, 5);
  return { ...extraerJson(texto), fuentes };
}

/** La llave de Gemini viaja en la URL (`?key=…`): ningún mensaje que se guarde o se muestre la lleva. */
export const sinLlave = (texto: string) => texto.replace(/key=[^&\s"']*/gi, 'key=…');

/**
 * #904: deja en D1 el último fallo de Gemini en el análisis (los logs del Worker no los leen los agentes). Una sola fila,
 * `config.gemini_ultimo_aviso`, sobrescrita: `{en, que, status, mensaje}`; status = el HTTP de «Gemini 429: …» o null (red, plazo).
 * Nunca lanza ni cambia lo que recibe quien llamó.
 */
// ponytail: solo el último fallo; si hace falta frecuencia o historial, una tabla con fecha y contador.
async function avisarGemini(env: Env, que: string, error: unknown): Promise<void> {
  try {
    const mensaje = sinLlave(error instanceof Error ? error.message : String(error)).slice(0, 300);
    const status = Number(/^Gemini (\d{3})\b/.exec(mensaje)?.[1]) || null;
    await env.DB.prepare("insert into config (clave, valor) values ('gemini_ultimo_aviso', ?) on conflict (clave) do update set valor = excluded.valor")
      .bind(JSON.stringify({ en: new Date().toISOString(), que, status, mensaje })).run();
  } catch (e) { console.error(JSON.stringify({ mensaje: 'no se pudo guardar gemini_ultimo_aviso', error: sinLlave(String(e)).slice(0, 200) })); }
}

async function conAviso<T>(env: Env, que: string, llamada: () => Promise<T>): Promise<T> {
  try { return await llamada(); } catch (error) { await avisarGemini(env, que, error); throw error; }
}

/** #413: una llamada por clic; nunca se leen URLs escritas en el texto del modelo. */
// #904: con VERTEX_API_KEY igual que siempre; sin ella, AI Studio (consultarGemini elige) y sin ajuste de pensamiento,
// como conGemini. Sin ninguna llave consultarGemini lanza.
export async function paginasParaImagen(consulta: string, env: Env): Promise<string[]> {
  const cuerpo = await conAviso(env, 'buscar_imagen', () => consultarGemini(env, {
    systemInstruction: { parts: [{ text: 'Busca páginas de producto de tiendas o del fabricante para este artículo. Usa Google con la marca, el nombre y el código si lo hay.' }] },
    contents: [{ role: 'user', parts: [{ text: consulta }] }],
    tools: [{ googleSearch: {} }],
    ...(env.VERTEX_API_KEY ? { generationConfig: { thinkingConfig: { thinkingLevel: 'LOW' } } } : {}),
  }, LIMITES_MS.gemini));
  return [...new Set((cuerpo.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [])
    .map((pedazo) => pedazo.web?.uri).filter((uri): uri is string => typeof uri === 'string'))].slice(0, 6);
}

const INSTRUCCION_UPC = [
  'Eres el inspector de una tienda de mercancia americana de liquidacion en San Luis Potosi, Mexico.',
  'Te dan solo un codigo de barras (UPC o EAN). Buscalo en Google como "upc <codigo>".',
  'Responde con un producto SOLO si una pagina muestra ese mismo codigo; si no, deja el nombre vacio',
  'y la confianza en 0. Un producto equivocado cuesta mas que pedir una foto.',
  'Prefiere tiendas de Mexico (Amazon Mexico, Mercado Libre, Walmart Mexico, Liverpool) si muestran el mismo articulo;',
  'si no, sirve cualquier tienda o anuncio que muestre ese codigo: Target, Walmart, Amazon, eBay, tiendas de',
  'Estados Unidos o de Mexico (Issue #397). Usa el precio REAL DE VENTA ACTUAL al que se vende nuevo hoy',
  '(no uses MSRP, precio original inflado ni precio tachado; #1067). En pesos va en',
  '`precio_lista_mxn`; en dolares va en `precio_usd` y deja `precio_lista_mxn` en 0. No conviertas monedas.',
  // Mismas reglas de nombre, marca y categoría que la foto: el mismo producto da el mismo nombre.
  INSTRUCCION.slice(INSTRUCCION.indexOf('COMO SE ESCRIBE')),
].join(' ');

/**
 * Identifica un UPC que no está en la hoja del proveedor, sin foto (Issue #373):
 * Gemini con búsqueda de Google. Corre en segundo plano; el capturista ya siguió.
 */
const PIDE_JSON_UPC = [
  '\n\nResponde SOLO con este JSON, sin texto alrededor:',
  `{"nombre":"","marca":"","categoria":"${CATEGORIAS.join('|')}","precio_lista_mxn":0,"precio_usd":0,"precio_venta_mxn":0,"fuente":"","confianza":0}`,
].join(' ');

export type HallazgoUpc = Ficha & { precio_usd: number; fuente: string; fuentes?: string[] };

export async function identificarUpc(
  upc: string,
  env: Env,
  limiteMs = LIMITES_MS.gemini,
  ejemplos: Ejemplo[] = [],
): Promise<HallazgoUpc> {
  const instruccion = INSTRUCCION_UPC + bloqueEjemplos(ejemplos);
  const cruda = await conAviso(env, 'busqueda_upc', () => conGemini(null, env, instruccion, true, ESQUEMA_GEMINI, `upc ${upc}`, limiteMs, PIDE_JSON_UPC)) as
    Partial<Ficha> & { precio_usd?: unknown; fuente?: unknown; fuentes?: string[] };
  const usd = Number(cruda.precio_usd);
  return { ...normalizar(cruda), precio_usd: Number.isFinite(usd) && usd > 0 ? Math.round(usd * 100) / 100 : 0,
    fuente: String(cruda.fuente ?? '').slice(0, 80), fuentes: cruda.fuentes };
}

/** Pesos de lista de un hallazgo: los pesos tal cual, o los dólares por el tipo de cambio, como la hoja (#397). */
export function pesosDeLista(hallazgo: { precio_lista_mxn: number; precio_usd?: number }, config: Record<string, string>): number {
  if (hallazgo.precio_lista_mxn > 0) return hallazgo.precio_lista_mxn;
  const tipoCambio = Number.parseInt(config.tipo_cambio ?? '', 10);   // centavos MXN por dólar
  return hallazgo.precio_usd && tipoCambio > 0 ? Math.round((hallazgo.precio_usd * tipoCambio) / 100) : 0;
}

const INSTRUCCION_PRECIO = [
  'Eres el inspector de una tienda de mercancia americana de liquidacion en San Luis Potosi, Mexico.',
  'Te dan el nombre y marca de un articulo que ya se identifico. Busca cuanto cuesta comprarlo nuevo HOY en tiendas de Mexico',
  '(Amazon Mexico, Mercado Libre, Walmart Mexico, Liverpool, Coppel); si no existe en Mexico, busca su precio actual en EE.UU. (Target, Walmart, Amazon) en dolares.',
  'Usa el precio vigente real de venta, nunca MSRP ni precios inflados o tachados; si no hallas ese mismo articulo, deja confianza baja y precios en 0.',
  'Copia el nombre, la marca y la categoria tal como te los dan.',
].join(' ');
// El análisis corre en waitUntil (30 s): la búsqueda del precio usa lo que dejó Haiku, con margen
// para escribir la fila. 15 s fijos no le alcanzaron a Vertex en producción (#389).
const PRESUPUESTO_ANALISIS_MS = 27_000;
const MINIMO_PRECIO_MS = 8_000;

/**
 * Busca el precio actual de venta por nombre y marca usando Gemini con Google Search (#387, #1067).
 * Devuelve pesos en México o dólares vigentes (convertidos luego con `pesosDeLista`), además de sugerencia si hay ejemplos.
 */
export async function precioPorNombre(
  ficha: Pick<Ficha, 'nombre' | 'marca' | 'categoria'>,
  env: Env,
  limiteMs = LIMITES_MS.gemini,
  ejemplos: Ejemplo[] = [],
): Promise<{ precio_lista_mxn: number; precio_usd: number; precio_venta_mxn: number; confianza: number; fuentes?: string[] }> {
  const instruccion = INSTRUCCION_PRECIO + bloqueEjemplos(ejemplos);
  const cruda = await conAviso(env, 'precio_por_nombre', () => conGemini(null, env, instruccion, true, ESQUEMA_GEMINI,
    `Articulo: ${ficha.nombre}${ficha.marca ? `, marca ${ficha.marca}` : ''}. Categoria: ${ficha.categoria}.`, limiteMs,
  )) as Partial<Ficha> & { precio_usd?: unknown; fuentes?: string[] };
  const { precio_lista_mxn, precio_venta_mxn, confianza } = normalizar(cruda);
  const usd = Number(cruda.precio_usd);
  return {
    precio_lista_mxn,
    precio_usd: Number.isFinite(usd) && usd > 0 ? Math.round(usd * 100) / 100 : 0,
    precio_venta_mxn,
    confianza,
    fuentes: cruda.fuentes,
  };
}

/** Calcula el precio de venta respetando ejemplos de Isaac cuando hay suficiente respaldo (#393, #1067). */
export function resolverPrecioConEjemplos(params: {
  precioLista: number;
  categoria: string;
  precioVentaMxn: number;
  confianza: number;
  estadoFisico: string;
  config: Record<string, string>;
  ejemplos: Ejemplo[];
}) {
  const { precioLista, categoria, precioVentaMxn, confianza, estadoFisico, config, ejemplos } = params;
  const segunEjemplos = ejemplos.length >= EJEMPLOS_MINIMOS && precioVentaMxn > 0
    && estadoFisico !== 'liquidacion' && estadoFisico !== 'caducado'
    && confianza >= CONFIANZA_SUGERENCIA;
  const resultado = segunEjemplos
    ? precioDesdeSugerencia({ precioLista, sugerido: precioVentaMxn * 100 })
    : calcularPrecio({ precioLista, categoria, estadoFisico, config });
  return { ...resultado, segunEjemplos };
}

const ESQUEMA_ROPA = {
  type: 'object', properties: {
    prenda: { type: 'string', enum: [...PRENDAS_ROPA, ''] },
    prenda_confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
    marca: { type: 'string' },
    marca_confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
    motivo: { type: 'string' },
  }, required: ['prenda', 'prenda_confianza', 'marca', 'marca_confianza', 'motivo'], additionalProperties: false,
} as const;
const ESQUEMA_ROPA_GEMINI = (({ additionalProperties: _omit, ...esquema }) => esquema)(ESQUEMA_ROPA);

export interface SugerenciaRopa { prenda: string; prenda_confianza: 'alta'|'media'|'baja'; marca: string; marca_confianza: 'alta'|'media'|'baja'; motivo: string }
export async function analizarFotoRopa(datos: ArrayBuffer, env: Env): Promise<SugerenciaRopa> {
  const instruccion = `Identifica la prenda visible y la marca solo si una etiqueta legible aparece en la foto. Devuelve JSON. Prenda debe ser exactamente una de: ${PRENDAS_ROPA.join(', ')}; si no se distingue, vacía y confianza baja. Usa confianza alta, media o baja por campo. Motivo breve y objetivo. No infieras marca por estilo ni modelo.`;
  const foto = base64(datos);
  const bruto = modeloPorDefecto(env) === 'gemini'
    ? await conGemini(foto, env, instruccion, false, ESQUEMA_ROPA_GEMINI)
    : await conClaude(foto, env, instruccion, ESQUEMA_ROPA);
  const dato = bruto as Partial<SugerenciaRopa>;
  const confianza = (x: unknown) => ['alta', 'media', 'baja'].includes(String(x)) ? x as SugerenciaRopa['prenda_confianza'] : 'baja';
  const prenda = String(dato.prenda ?? '');
  return { prenda: PRENDAS_ROPA.includes(prenda) ? prenda : '', prenda_confianza: confianza(dato.prenda_confianza),
    marca: String(dato.marca ?? '').trim().slice(0, 60), marca_confianza: confianza(dato.marca_confianza), motivo: String(dato.motivo ?? '').slice(0, 160) };
}

const INSTRUCCION_ATRIBUTOS = [
  'Eres el inspector de una tienda de mercancia americana en San Luis Potosi, Mexico.',
  'Llena la ficha de Mercado Libre de la pieza de la foto. Responde solo con el JSON pedido.',
  'Cada atributo con valores permitidos se contesta con exactamente uno de ellos.',
  'Si no se distingue en la foto o en el nombre, responde "": un dato equivocado genera reclamos y uno vacio lo completa el dueno.',
  'Color: el que predomina. Genero: para quien es la prenda segun su corte o su etiqueta, no por la marca.',
  'No des materiales que no se vean ni esten en la etiqueta.',
].join(' ');

export interface PedidoAtributo { id: string; nombre: string; valores: string[] }

/**
 * Atributos de una categoria de Mercado Libre que la pieza no trae (color, genero, material...), segun la foto
 * y el nombre (#555). Con valores permitidos elige uno de ellos (el esquema lo obliga); sin ellos escribe texto.
 * Devuelve solo los que contesto. Lanza si el modelo no responde: quien llama muestra el motivo.
 */
export async function sugerirAtributos(
  datos: ArrayBuffer, env: Env, pieza: { nombre: string; marca: string }, pedidos: PedidoAtributo[],
): Promise<Record<string, string>> {
  const esquema = {
    type: 'object',
    properties: Object.fromEntries(pedidos.map((a) => [a.id, {
      type: 'string', description: a.nombre, ...(a.valores.length ? { enum: [...a.valores, ''] } : {}),
    }])),
    required: pedidos.map((a) => a.id),
    additionalProperties: false,
  };
  const texto = `Pieza: ${pieza.nombre}${pieza.marca ? `, marca ${pieza.marca}` : ''}. Atributos: ${pedidos.map((a) => `${a.id} (${a.nombre})`).join(', ')}.`;
  const foto = base64(datos);
  const bruto = modeloPorDefecto(env) === 'gemini'
    ? await conGemini(foto, env, INSTRUCCION_ATRIBUTOS, false, (({ additionalProperties: _omit, ...e }) => e)(esquema), texto)
    : await conClaude(foto, env, INSTRUCCION_ATRIBUTOS, esquema, texto);
  const dicho = (bruto ?? {}) as Record<string, unknown>;
  return Object.fromEntries(pedidos.map((a) => [a.id, String(dicho[a.id] ?? '').trim().slice(0, 255)]).filter(([, valor]) => valor));
}

/**
 * El análisis llegó a una pieza que ya está `listo` (reanálisis explícito, o resultado tardío tras una corrección
 * humana): no escribe nada de la pieza (#479). Deja `precio_sugerido` y, si el precio sugerido difiere del actual,
 * una solicitud de precio (#451) que el dueño ve en «Precios por revisar». `pedidoPor`: quien reanalizó, o 'ia'.
 */
export async function sugerirSobreListo(env: Env, id: string, nuevo: { nombre: string; precio: number; destino: string; completa: boolean }, pedidoPor: string): Promise<void> {
  if (!nuevo.completa) return;   // un análisis incompleto no sugiere nada
  const pieza = await env.DB.prepare("select nombre, precio, destino, propietario from productos where id = ? and estado_analisis = 'listo'")
    .bind(id).first<{ nombre: string; precio: number; destino: string; propietario: string }>();
  if (!pieza) return;
  await env.DB.prepare("update productos set precio_sugerido = ? where id = ? and estado_analisis = 'listo'").bind(nuevo.precio, id).run();
  if (pieza.destino !== 'etiqueta' || nuevo.destino !== 'etiqueta' || nuevo.precio === pieza.precio) return;
  // ponytail: el nombre sugerido solo viaja en la nota de la solicitud; no hay columna para él (sin migración).
  const nota = `Reanálisis${nuevo.nombre.trim() !== pieza.nombre.trim() ? `: «${nuevo.nombre.trim()}»` : ''}`.slice(0, 140);
  const respuesta = await crearSolicitud(env, id, pieza.propietario, pedidoPor,
    { id: crypto.randomUUID(), sentido: nuevo.precio > pieza.precio ? 'subir' : 'bajar', sugerido: nuevo.precio, nota });
  if (!respuesta.ok) console.warn(JSON.stringify({ mensaje: 'sugerencia de precio sin solicitud', id, status: respuesta.status }));
}

/**
 * Analiza la foto de un borrador y escribe el resultado. Nunca lanza: un fallo
 * deja la fila en `error` con su foto intacta, lista para reintentar desde el admin.
 */
export async function analizarBorrador(
  id: string,
  env: Env,
  modeloPedido?: Modelo,
  buscarPedido?: boolean,
  pedidoPor = 'ia',   // quien pidió reanalizar: figura como autor de la solicitud de precio si la pieza ya estaba `listo` (#479)
): Promise<void> {
  const modelo = modeloPedido ?? modeloPorDefecto(env);
  // Buscar el precio en la web en lugar de estimarlo de memoria. Solo Gemini por
  // ahora; el analisis corre en segundo plano, asi que la demora no la ve nadie.
  const buscar = (buscarPedido ?? env.BUSQUEDA_WEB === 'si') && modelo === 'gemini';
  const inicio = Date.now();
  try {
    const objeto = await env.FOTOS.get(`fotos/${id}.jpg`);
    if (!objeto) {
      throw new Error('La foto no esta en R2.');
    }
    const foto = base64(await objeto.arrayBuffer());

    const fila = await env.DB.prepare(`select estado_fisico, upc, talla,
        (select departamento from manifiesto m where m.upc = productos.upc) as departamento from productos where id = ?`)
      .bind(id)
      .first<{ estado_fisico: string; upc: string | null; talla: string | null; departamento: string | null }>();
    if (!fila) {
      throw new Error('El borrador no existe.');
    }

    const quiereWeb = (buscarPedido ?? env.BUSQUEDA_WEB === 'si') && buscarPedido !== false;
    const [ejemplos, nombres] = await Promise.all([ejemplosDeIsaac(env), nombresExistentes(env)]);
    const instruccion = INSTRUCCION + INSTRUCCION_PARA + bloqueNombres(nombres) + bloqueEjemplos(ejemplos);
    const pedido = `Identifica este articulo. ${pistasRopa(fila.talla, fila.departamento)}`.trim();

    const fichaCruda = modelo === 'gemini'
      ? await conGemini(foto, env, instruccion, buscar, ESQUEMA_GEMINI, pedido)
      : await conClaude(foto, env, instruccion, ESQUEMA, pedido);
    const ficha = normalizar(fichaCruda as Partial<Ficha>);
    let fuentes = (fichaCruda as { fuentes?: string[] }).fuentes;
    const { results } = await env.DB.prepare('select clave, valor from config').all<{ clave: string; valor: string }>();
    const config = Object.fromEntries(results.map((c) => [c.clave, c.valor]));

    if (buscar && ficha.precio_lista_mxn <= 0) {
      const usd = Number((fichaCruda as { precio_usd?: unknown }).precio_usd);
      if (Number.isFinite(usd) && usd > 0) {
        ficha.precio_lista_mxn = pesosDeLista({ precio_lista_mxn: 0, precio_usd: usd }, config);
      }
    }

    let busquedaPrecio: { precio_lista_mxn: number; precio_usd?: number; confianza: number; fuente?: string } | undefined;
    const necesitaWebSoloFoto = !buscar && !fila.upc && ficha.nombre.trim() !== '' && fila.estado_fisico !== 'caducado';
    const busquedaPorCola = modelo === 'claude' && tieneLlaveGemini(env) && quiereWeb && necesitaWebSoloFoto;
    let usarColaPrecio = false;
    let ejemplosParaPrecio = ejemplos;

    // Sin código: con Claude y web activa, se busca el precio actual en Google vía cola (sin tope de 30 s)
    // o inline si no hay cola; la estimación de memoria de Claude no reemplaza a la web (#1067).
    if (busquedaPorCola && env.BUSQUEDAS) {
      usarColaPrecio = true;
      ficha.precio_lista_mxn = 0;
      ficha.precio_venta_mxn = 0;
    } else if ((busquedaPorCola && !env.BUSQUEDAS) || (necesitaWebSoloFoto && ficha.precio_lista_mxn <= 0)) {
      const limite = Math.max(MINIMO_PRECIO_MS, PRESUPUESTO_ANALISIS_MS - (Date.now() - inicio));
      ejemplosParaPrecio = ficha.categoria || ficha.marca ? await ejemplosDeIsaac(env, ficha.categoria, ficha.marca) : ejemplos;
      if (busquedaPorCola) {
        ficha.precio_lista_mxn = 0;
        ficha.precio_venta_mxn = 0;
      }
      try {
        const hallado = busquedaPrecio = await precioPorNombre(ficha, env, limite, ejemplosParaPrecio);
        const pesos = pesosDeLista(hallado, config);
        if (pesos > 0 && hallado.confianza >= 0.5) {
          ficha.precio_lista_mxn = pesos;
          fuentes = hallado.fuentes;
          if (hallado.precio_venta_mxn > 0) {
            ficha.precio_venta_mxn = hallado.precio_venta_mxn;
            ficha.confianza = hallado.confianza;
          }
        }
      } catch (error) {
        console.warn(JSON.stringify({ mensaje: 'busqueda de precio fallida', id, upc: fila.upc, error: String(error).slice(0, 200) }));
      }
    }

    const precioLista = ficha.precio_lista_mxn * 100; // pesos -> centavos
    const { precio, destino, segunEjemplos: conEjemplos } = resolverPrecioConEjemplos({
      precioLista,
      categoria: ficha.categoria,
      precioVentaMxn: ficha.precio_venta_mxn,
      confianza: ficha.confianza,
      estadoFisico: fila.estado_fisico,
      config,
      ejemplos: ejemplosParaPrecio,
    });

    const completa = ficha.nombre.trim() !== '' && (precio > 0 || fila.estado_fisico === 'caducado');
    // Sin precio y con código o con búsqueda de precio en cola: sigue `pendiente` hasta que la cola termine (#406, #1067).
    const aLaColaUpc = !completa && !buscar && !usarColaPrecio && !!fila.upc && !!env.BUSQUEDAS;
    const aLaCola = usarColaPrecio || aLaColaUpc;
    // #1204: solo en ropa; lo que ya tenga valor (p. ej. puesto por una persona) no se pisa.
    const quien = ficha.categoria === 'ropa' ? leerParaCalzado(fichaCruda) : { para: null, calzado: null };
    const escrita = await env.DB.prepare(
      `update productos set nombre = ?, marca = ?, categoria = ?, precio_lista = ?, precio = ?,
                            para = coalesce(para, ?), calzado = coalesce(calzado, ?),
                            precio_sugerido = ?, destino = ?, estado_analisis = ?, actualizado_en = ?, modificado_por = 'ia'
       -- Una pieza revisada (listo) manda sobre un análisis tardío o repetido (#399, #479).
       where id = ? and estado_analisis not in ('descartado', 'listo')`,
    )
      .bind(ficha.nombre, ficha.marca, ficha.categoria, precioLista, precio, quien.para, quien.calzado, precio, destino,
        completa ? 'listo' : aLaCola ? 'pendiente' : 'error', new Date().toISOString(), id)
      .run();
    if (!escrita.meta.changes) {
      if (usarColaPrecio) {
        const actual = await env.DB.prepare('select estado_analisis from productos where id = ?').bind(id).first<{ estado_analisis: string }>();
        if (actual?.estado_analisis === 'listo') {
          await env.BUSQUEDAS!.send({ id, tipo: 'precio', nombre: ficha.nombre, marca: ficha.marca, categoria: ficha.categoria, pedidoPor });
        }
      } else {
        await sugerirSobreListo(env, id, { nombre: ficha.nombre, precio, destino, completa }, pedidoPor);
      }
    } else if (usarColaPrecio) {
      await env.BUSQUEDAS!.send({ id, tipo: 'precio', nombre: ficha.nombre, marca: ficha.marca, categoria: ficha.categoria, pedidoPor });
    } else if (aLaColaUpc) {
      await env.BUSQUEDAS!.send({ id, upc: fila.upc! });
    }

    console.log(JSON.stringify({
      mensaje: completa ? 'analisis listo' : 'analisis incompleto', id, modelo, buscar, ms: Date.now() - inicio, a_la_cola: aLaCola,
      ejemplos: ejemplos.length, nombres: nombres.length, segun_ejemplos: conEjemplos, ficha,
      fuentes, busqueda_precio: busquedaPrecio && { mxn: busquedaPrecio.precio_lista_mxn, usd: busquedaPrecio.precio_usd, confianza: busquedaPrecio.confianza, fuente: busquedaPrecio.fuente },
    }));
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'analisis fallido', id, modelo, error: String(error) }));
    await env.DB.prepare(
      `update productos set estado_analisis = 'error', actualizado_en = ?, modificado_por = 'ia' where id = ? and estado_analisis <> 'descartado'
        and estado_analisis <> 'listo'`,
    )
      .bind(new Date().toISOString(), id)
      .run();
  }
}
