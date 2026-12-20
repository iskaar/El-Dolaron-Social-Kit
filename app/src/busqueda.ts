/**
 * Búsqueda (Issue #1094): lo común de los buscadores del servidor y el registro de lo que se busca.
 * El registro va al mismo Analytics Engine de `ficha_abierta` (binding EVENTOS) y nunca rompe la búsqueda.
 * docs/UX-COMPRA.md §6.1 tiene el evento y el SQL para leerlo.
 */

const ACENTOS: readonly [string, string][] = [
  ['á', 'a'], ['é', 'e'], ['í', 'i'], ['ó', 'o'], ['ú', 'u'], ['ü', 'u'], ['ñ', 'n'],
  ['Á', 'a'], ['É', 'e'], ['Í', 'i'], ['Ó', 'o'], ['Ú', 'u'], ['Ü', 'u'], ['Ñ', 'n'],
];
/** `expr` en minúsculas y sin acentos, para comparar con lo que sale de `normalizarBusqueda`. */
export const sinAcentosSql = (expr: string) =>
  ACENTOS.reduce((sql, [de, a]) => `replace(${sql}, '${de}', '${a}')`, `lower(${expr})`);
/** Minúsculas y sin acentos, como `sinAcentosSql` del lado SQL. */
export const normalizarBusqueda = (q: string) => q.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Superficies que registran (lista cerrada). `sitio` y `portal` salen de /api/catalogo; las demás, de su ruta o de POST /api/busqueda. */
export const SUPERFICIES = ['sitio', 'portal', 'vender', 'inventario', 'pieza', 'mercadolibre', 'asistente'] as const;
export type Superficie = (typeof SUPERFICIES)[number];
/** Las que el navegador avisa con POST /api/busqueda: consultan mientras se escribe y la ruta de datos no sabe cuál fue la intención. */
export const SUPERFICIES_AVISADAS = ['inventario', 'pieza', 'mercadolibre'] as const;

const MAX_TERMINO = 40;
const SEPARADORES = /[\s.()+-]/g;

/**
 * ¿La consulta es un código y no un nombre? ED-, solo dígitos (UPC, teléfono) o una corrida de 7 o más dígitos
 * (un teléfono dentro de un nombre), sin contar espacios ni `. - ( ) +`. De un código se guarda el tipo, nunca el valor.
 */
export function esCodigo(q: string): boolean {
  const t = q.trim();
  return /^ed-|^ed\d/i.test(t) || /^\d+$/.test(t.replace(SEPARADORES, '')) || /\d(?:[\s.()+-]*\d){6}/.test(t);
}

/**
 * Una búsqueda de producto, ya resuelta: qué se escribió (normalizado y recortado, o solo el tipo si es un código), en qué superficie y
 * cuántas piezas dio. `agotada` = se revisó todo el catálogo; falso si quedaban piezas por revisar (tope por petición).
 * Con `@` o vacía no registra nada. Un punto por intención (quien llama decide cuándo), no por tecla.
 */
export function registrarBusqueda(env: Pick<Env, 'EVENTOS'>, superficie: Superficie, q: string, encontrados: number, agotada: boolean): void {
  try {
    const texto = q.trim();
    if (!texto || texto.includes('@')) return;
    const codigo = esCodigo(texto);
    const termino = codigo ? '' : normalizarBusqueda(texto).replace(/\s+/g, ' ').trim().slice(0, MAX_TERMINO);
    const cubeta = encontrados <= 0 ? (agotada ? '0' : '0_parcial') : encontrados <= 5 ? '1-5' : '6+';
    env.EVENTOS?.writeDataPoint({ blobs: ['busqueda', superficie, codigo ? 'codigo' : 'texto', termino, cubeta], doubles: [Math.max(0, encontrados)], indexes: ['busqueda'] });
  } catch { /* medir nunca rompe la búsqueda */ }
}

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

/**
 * POST /api/busqueda {superficie, q, encontrados, agotada}: el aviso de las pantallas que consultan mientras se escribe. El permiso por
 * ruta (cuentas.ts) deja entrar a quien usa inventario y pieza; `puedeMercadoLibre` (gerencia) es el de /mercadolibre. 204 siempre que el cuerpo sea válido.
 */
export async function avisoBusqueda(request: Request, env: Env, puedeMercadoLibre: boolean): Promise<Response> {
  const texto = await request.text();
  let c: Record<string, unknown> | null = null;
  try { if (texto.length <= 400) c = JSON.parse(texto); } catch { /* c = null */ }
  if (!c || typeof c !== 'object' || Array.isArray(c)) return json({ error: 'Búsqueda no válida.' }, 400);
  const { superficie, q, encontrados, agotada } = c;
  if (typeof superficie !== 'string' || !(SUPERFICIES_AVISADAS as readonly string[]).includes(superficie)
      || typeof q !== 'string' || q.length > 80 || !Number.isSafeInteger(encontrados) || (encontrados as number) < 0 || (encontrados as number) > 100_000
      || typeof agotada !== 'boolean') return json({ error: 'Búsqueda no válida.' }, 400);
  if (superficie === 'mercadolibre' && !puedeMercadoLibre) return json({ error: 'Tu cuenta no tiene permiso para esto.' }, 403);
  registrarBusqueda(env, superficie as Superficie, q, encontrados as number, agotada);
  return new Response(null, { status: 204 });
}
