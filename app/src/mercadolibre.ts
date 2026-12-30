/**
 * Mercado Libre Mexico (MLM), Issue #170: publicar piezas con foto y mantener
 * las existencias de acuerdo con D1. Referencia de la API: docs/MERCADOLIBRE-API.md.
 *
 * Reglas que mandan en este archivo:
 * - D1 es el unico maestro de existencias. Una venta en ML descuenta en D1
 *   (ml_ventas, idempotente); una venta en tienda pausa el articulo en ML.
 * - Una venta de ML NO entra a `ventas` ni a los cortes: no hay cajon de por
 *   medio, y meterla descuadraria el efectivo. Vive solo en `ml_ventas`.
 * - Del cuerpo de una notificacion no se cree nada: se vuelve a pedir el recurso
 *   a ML con nuestro token.
 * - Los tokens viven cifrados (AES-GCM) en D1; el refresh token es de un solo
 *   uso y se gasta bajo un candado en la misma fila.
 * - Dinero en centavos MXN; a ML se manda en pesos.
 */

import { nombreTienda } from './avisos-pedidos.ts';
import { correoADuenos } from './avisos.ts';
import { pushADuenos, pushATienda } from './push.ts';
import { TIENDA_CENTRAL, puedeEditarInventario, type Usuario } from './cuentas.ts';
import { sugerirAtributos, base64 } from './analisis.ts';
import { tallaUs, TALLAS_ADULTO, TALLAS_CALZADO_ADULTO, TALLAS_CALZADO_NINO } from '../public/tallas.js';
import { delDia, hoyTienda } from './reportes.ts';
import { dimensionesImagen, mejorarFotoOficial } from './imagenes-upc.ts';
import { coincidenPalabras } from './busqueda.ts';
import {
  anotarPortadaDeOrigen, avisoPortada, cambiarPortadasVivas, COLUMNAS_PORTADA_VIVA, configPortadaViva, contarRevision, llavePortada, regresarFoto,
  reintentarPortada, revisionML, UNION_PORTADA_VIVA,
} from './ml-portada-viva.ts';

const API = 'https://api.mercadolibre.com';
const AUTORIZACION = 'https://auth.mercadolibre.com.mx/authorization';
const PRECIO_MINIMO = 3500;               // ML no acepta publicaciones de menos de $35
const MARGEN_TOKEN_MS = 5 * 60_000;       // se renueva con 5 min de sobra
const CANDADO_MS = 30_000;                // lo que dura el candado de refresh
const OAUTH_VIGENCIA_MS = 15 * 60_000;
const TIPOS_PUBLICACION = ['gold_special', 'gold_pro', 'free'];
// Marcas de publicacion restringida en Mexico (docs/MERCADOLIBRE-API.md, riesgo 3).
// ponytail: lista corta de las documentadas; ML puede restringir mas, y ahi manda su error.
const MARCAS_RESTRINGIDAS = ['nike', 'adidas', 'reebok'];
const ID_PIEZA = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FALTANTES = ['ML_CLIENT_ID', 'ML_CLIENT_SECRET', 'ML_LLAVE_TOKENS', 'ML_RUTA_NOTIFICACIONES', 'ML_REDIRECT_URI'] as const;

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

const dormir = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

/* ---------- errores de ML ---------- */

/** `mensaje` es el de ML; `texto` ya viene en espanol (para mostrarlo al dueno). */
interface Causa { codigo: string; mensaje: string; texto: string }

/** Un fallo de ML (o de nuestra configuracion) con texto que el dueno entiende. */
export class ErrorML extends Error {
  status: number;
  codigo: string;
  detalle: string;
  causas: Causa[];
  /** true = lo decidimos nosotros (sin conexion, sin foto...), no vino de ML. */
  local: boolean;
  constructor(status: number, codigo: string, detalle: string, causas: Causa[] = [], local = false) {
    super(detalle);
    this.status = status;
    this.codigo = codigo;
    this.detalle = detalle;
    this.causas = causas;
    this.local = local;
  }
}

const errorLocal = (status: number, codigo: string, detalle: string) => new ErrorML(status, codigo, detalle, [], true);

const TRADUCCIONES: [RegExp, string][] = [
  [/moderations\.seller\.not_authorized|not authorized for this brand/i, 'Tu cuenta no está autorizada para vender esta marca en esta categoría.'],
  [/fashion_grid|size_grid/i, 'Falta la guía de tallas, o la talla no coincide con la fila elegida.'],
  [/me2_adoption_mandatory/i, 'Tu cuenta debe activar Mercado Envíos antes de publicar.'],
  [/seller\.unable_to_list/i, 'Tu cuenta aún no puede publicar: haz una primera publicación a mano desde la web de Mercado Libre.'],
  [/description\.type\.invalid/i, 'La descripción trae caracteres que Mercado Libre no permite.'],
  [/package\.dimensions|SELLER_PACKAGE/i, 'Las medidas del paquete deben ser números sin unidades.'],
  [/value_is_not_in_the_list/i, 'Un atributo debe escogerse de la lista de Mercado Libre.'],
  [/minimum_size|below the minimum allowed size|picture.*size/i, 'La foto es muy chica: Mercado Libre pide mínimo 500 x 500 píxeles.'],
  [/title/i, 'El título no es válido para Mercado Libre.'],
  [/missing.*attribute|attribute.*missing|required/i, 'Falta un dato obligatorio de la categoría.'],
  [/invalid_grant/i, 'La autorización de Mercado Libre venció o ya se usó; vuelve a conectarla.'],
];

function traducir(c: { codigo: string; mensaje: string }): string {
  const hallada = TRADUCCIONES.find(([patron]) => patron.test(`${c.codigo} ${c.mensaje}`));
  const original = c.mensaje || c.codigo;
  return hallada ? (original ? `${hallada[1]} (${original})` : hallada[1]) : original;
}

function errorDe(status: number, cuerpo: any, texto: string): ErrorML {
  // Las guias de tallas (/catalog/charts) traen el detalle en `errors`, no en `cause` (#629).
  const crudas = Array.isArray(cuerpo?.cause) && cuerpo.cause.length ? cuerpo.cause : cuerpo?.errors;
  const causas: Causa[] = (Array.isArray(crudas) ? crudas : [])
    .filter((c: any) => c && c.type !== 'warning')
    .map((c: any) => {
      const causa = { codigo: String(c.code ?? c.cause_id ?? ''), mensaje: String(c.message ?? '') };
      return { ...causa, texto: traducir(causa) };
    });
  const codigo = String(cuerpo?.error ?? '');
  const base = String(cuerpo?.message ?? cuerpo?.error_description ?? texto.slice(0, 200));
  const partes = causas.length ? causas.map((c) => c.texto) : [traducir({ codigo, mensaje: base })];
  return new ErrorML(status, codigo, [...new Set(partes)].join(' '), causas);
}

/** La respuesta HTTP para un ErrorML (o cualquier otro fallo) dentro de una ruta. */
export function respuestaError(error: unknown, titulo: string): Response {
  if (error instanceof ErrorML) {
    if (error.local) return json({ error: error.detalle, codigo: error.codigo }, error.status);
    if (error.status >= 400 && error.status < 500 && error.status !== 429) {
      return json({ error: titulo, detalle: error.detalle, causas: error.causas }, 422);
    }
    return json({ error: 'Mercado Libre no respondió bien. Intenta de nuevo en un rato.', detalle: error.detalle }, 502);
  }
  console.error(JSON.stringify({ mensaje: 'fallo con Mercado Libre', error: String(error) }));
  return json({ error: 'No se pudo hablar con Mercado Libre. Intenta de nuevo.', detalle: String(error) }, 502);
}

/* ---------- tokens cifrados ---------- */

const aBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const deBase64 = (texto: string) => Uint8Array.from(atob(texto), (c) => c.charCodeAt(0));
const aBase64Url = (bytes: Uint8Array) => aBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function llaveTokens(env: Env): Promise<CryptoKey> {
  let crudo = new Uint8Array(0);
  try { crudo = deBase64(env.ML_LLAVE_TOKENS ?? ''); } catch { /* queda vacia: abajo se rechaza */ }
  if (crudo.length !== 32) {
    throw errorLocal(409, 'falta_configuracion', 'Falta ML_LLAVE_TOKENS (base64 de 32 bytes) en los secretos del Worker.');
  }
  return crypto.subtle.importKey('raw', crudo, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function cifrar(env: Env, texto: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await llaveTokens(env), new TextEncoder().encode(texto)));
  return aBase64(new Uint8Array([...iv, ...cifrado]));
}

async function descifrar(env: Env, dato: string): Promise<string> {
  const bytes = deBase64(dato);
  const claro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await llaveTokens(env), bytes.slice(12));
  return new TextDecoder().decode(claro);
}

/** Comparacion en tiempo constante (via SHA-256: ambos del mismo largo). */
export async function iguales(a: string, b: string): Promise<boolean> {
  const huella = async (t: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
  const [x, y] = [await huella(a), await huella(b)];
  let diferencia = 0;
  for (let i = 0; i < x.length; i++) diferencia |= x[i] ^ y[i];
  return diferencia === 0;
}

/* ---------- cuenta y OAuth ---------- */

interface FilaCuenta {
  ml_user_id: string; nickname: string; tags: string;
  access_token_cifrado: string; refresh_token_cifrado: string;
  expira_en: string; actualizado_en: string; refrescando_hasta: string;
}

const leerCuenta = (env: Env) => env.DB.prepare('select * from ml_cuenta where id = 1').first<FilaCuenta>();
const conectada = (c: FilaCuenta | null): c is FilaCuenta => !!c?.refresh_token_cifrado;
const faltantes = (env: Env) => FALTANTES.filter((nombre) => !env[nombre]);

const DESCUENTO_MINIMO = 20;              // #871: bajo la referencia de ML siempre se baja al menos 20 %
const DESCUENTO_MAXIMO = 90;

async function config(env: Env): Promise<{ ml_pct: number; ml_tipo_publicacion: string; ml_descuento_referencia: number }> {
  const { results } = await env.DB.prepare(`select clave, valor from config where clave in ('ml_pct', 'ml_tipo_publicacion', 'ml_descuento_referencia')`)
    .all<{ clave: string; valor: string }>();
  const mapa = Object.fromEntries(results.map((f) => [f.clave, f.valor]));
  const pct = Number.parseInt(mapa.ml_pct ?? '', 10);
  const descuento = Number.parseInt(mapa.ml_descuento_referencia ?? '', 10);
  return {
    ml_pct: Number.isFinite(pct) && pct >= 0 ? pct : 20,
    ml_descuento_referencia: Number.isInteger(descuento) && descuento >= DESCUENTO_MINIMO && descuento <= DESCUENTO_MAXIMO ? descuento : DESCUENTO_MINIMO,
    ml_tipo_publicacion: TIPOS_PUBLICACION.includes(mapa.ml_tipo_publicacion) ? mapa.ml_tipo_publicacion : 'gold_special',
  };
}

interface TokenML { access_token: string; refresh_token: string; expires_in: number; user_id?: number | string }

/** Guarda tokens (cifrados) y suelta el candado de refresh, en una sola sentencia. */
export async function guardarTokens(env: Env, t: TokenML): Promise<void> {
  const ahora = new Date();
  const expira = new Date(ahora.getTime() + (Number(t.expires_in) || 10800) * 1000).toISOString();
  await env.DB.prepare(
    `insert into ml_cuenta (id, ml_user_id, access_token_cifrado, refresh_token_cifrado, expira_en, actualizado_en, refrescando_hasta)
     values (1, ?, ?, ?, ?, ?, '')
     on conflict (id) do update set
       ml_user_id = case when excluded.ml_user_id <> '' then excluded.ml_user_id else ml_cuenta.ml_user_id end,
       access_token_cifrado = excluded.access_token_cifrado, refresh_token_cifrado = excluded.refresh_token_cifrado,
       expira_en = excluded.expira_en, actualizado_en = excluded.actualizado_en, refrescando_hasta = ''`,
  )
    .bind(String(t.user_id ?? ''), await cifrar(env, t.access_token), await cifrar(env, t.refresh_token), expira, ahora.toISOString())
    .run();
}

const desconectar = (env: Env) => env.DB.prepare(
  `update ml_cuenta set access_token_cifrado = '', refresh_token_cifrado = '', expira_en = '', refrescando_hasta = '' where id = 1`,
).run();

async function pedirToken(env: Env, parametros: Record<string, string>): Promise<TokenML> {
  if (!env.ML_CLIENT_ID || !env.ML_CLIENT_SECRET) {
    throw errorLocal(409, 'falta_configuracion', 'Faltan ML_CLIENT_ID y ML_CLIENT_SECRET en los secretos del Worker.');
  }
  const respuesta = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ ...parametros, client_id: env.ML_CLIENT_ID, client_secret: env.ML_CLIENT_SECRET }),
  });
  const texto = await respuesta.text();
  let cuerpo: any = null;
  try { cuerpo = JSON.parse(texto); } catch { /* el error se arma con el texto */ }
  if (!respuesta.ok || !cuerpo?.access_token || !cuerpo?.refresh_token) throw errorDe(respuesta.status || 502, cuerpo, texto);
  return cuerpo as TokenML;
}

/**
 * Un access token vigente. El refresh token se gasta una sola vez: quien gana el
 * candado (`refrescando_hasta`) refresca; los demas esperan a que el suyo
 * aparezca. `descartar` es el token (cifrado) que ML acaba de rechazar con 401.
 */
async function tokenValido(env: Env, descartar?: string): Promise<{ token: string; cifrado: string }> {
  for (let intento = 0; intento < 20; intento++) {
    const cuenta = await leerCuenta(env);
    if (!conectada(cuenta)) throw errorLocal(409, 'no_conectado', 'Mercado Libre no está conectado. Conéctalo desde la pantalla de Mercado Libre.');
    const ahora = Date.now();
    if (cuenta.expira_en && Date.parse(cuenta.expira_en) - ahora > MARGEN_TOKEN_MS && cuenta.access_token_cifrado !== descartar) {
      return { token: await descifrar(env, cuenta.access_token_cifrado), cifrado: cuenta.access_token_cifrado };
    }
    const { meta } = await env.DB.prepare(
      `update ml_cuenta set refrescando_hasta = ?
       where id = 1 and refresh_token_cifrado = ? and (refrescando_hasta = '' or refrescando_hasta < ?)`,
    )
      .bind(new Date(ahora + CANDADO_MS).toISOString(), cuenta.refresh_token_cifrado, new Date(ahora).toISOString())
      .run();
    if (meta.changes) {
      try {
        const nuevo = await pedirToken(env, { grant_type: 'refresh_token', refresh_token: await descifrar(env, cuenta.refresh_token_cifrado) });
        await guardarTokens(env, nuevo);
        return { token: nuevo.access_token, cifrado: (await leerCuenta(env))!.access_token_cifrado };
      } catch (error) {
        if (error instanceof ErrorML && error.codigo === 'invalid_grant') {
          await desconectar(env);
          throw errorLocal(409, 'no_conectado', 'La sesión de Mercado Libre venció. Vuelve a conectarla.');
        }
        await env.DB.prepare(`update ml_cuenta set refrescando_hasta = '' where id = 1`).run();
        throw error;
      }
    }
    await dormir(250);   // otra peticion esta refrescando: se espera su token
  }
  throw errorLocal(503, 'refresco_ocupado', 'Mercado Libre está renovando la sesión. Intenta de nuevo.');
}

/**
 * La peticion autenticada a ML (renueva el token si esta por vencer, y una vez mas si ML lo
 * rechaza con 401) y su Response sin leer: sirve igual para JSON que para bytes (la guia, #691).
 */
async function mlCrudo(env: Env, ruta: string, init: RequestInit & { json?: unknown } = {}, accept = 'application/json'): Promise<Response> {
  let descartar: string | undefined;
  for (let vez = 0; vez < 2; vez++) {
    const { token, cifrado } = await tokenValido(env, descartar);
    const cabeceras = new Headers(init.headers);
    cabeceras.set('authorization', `Bearer ${token}`);
    cabeceras.set('accept', accept);
    let cuerpoPedido = init.body;
    if (init.json !== undefined) {
      cuerpoPedido = JSON.stringify(init.json);
      cabeceras.set('content-type', 'application/json');
    }
    const { json: _json, ...resto } = init;
    const respuesta = await fetch(`${API}${ruta}`, { ...resto, body: cuerpoPedido, headers: cabeceras });
    if (respuesta.status === 401 && vez === 0) {
      descartar = cifrado;
      await respuesta.body?.cancel();
      continue;
    }
    return respuesta;
  }
  throw errorLocal(401, 'no_autorizado', 'Mercado Libre rechazó la sesión.');
}

/**
 * Llama a la API de ML con el token de la cuenta conectada (lo renueva si esta
 * por vencer, y una vez mas si ML lo rechaza). Devuelve el JSON, o lanza ErrorML.
 */
export async function mlFetch(env: Env, ruta: string, init: RequestInit & { json?: unknown } = {}): Promise<any> {
  const respuesta = await mlCrudo(env, ruta, init);
  const texto = await respuesta.text();
  let cuerpo: any = null;
  try { cuerpo = texto ? JSON.parse(texto) : null; } catch { /* no era JSON */ }
  if (!respuesta.ok) throw errorDe(respuesta.status, cuerpo, texto);
  return cuerpo;
}

/**
 * Para consultas que ML tambien atiende sin sesion (categorias y sus atributos).
 * Con el token de esta app algunas responden 403 aunque sin token si contesten
 * (#186): en ese caso se reintenta sin token. Cualquier otro error se lanza.
 */
async function mlPublico(env: Env, ruta: string): Promise<any> {
  try {
    return await mlFetch(env, ruta);
  } catch (error) {
    if (!(error instanceof ErrorML) || error.local || error.status !== 403) throw error;
    const respuesta = await fetch(`${API}${ruta}`, { headers: { accept: 'application/json' } });
    const texto = await respuesta.text();
    let cuerpo: any = null;
    try { cuerpo = texto ? JSON.parse(texto) : null; } catch { /* no era JSON */ }
    if (!respuesta.ok) throw errorDe(respuesta.status, cuerpo, texto);
    return cuerpo;
  }
}

/** Quien es el vendedor y si publica con el modelo de User Products (family_name). */
async function perfilML(env: Env): Promise<{ id: string; nickname: string; usaFamilyName: boolean }> {
  const yo = await mlFetch(env, '/users/me');
  const tags: string[] = Array.isArray(yo?.tags) ? yo.tags.map(String) : [];
  const id = String(yo?.id ?? '');
  await env.DB.prepare(
    `update ml_cuenta set nickname = ?, tags = ?, ml_user_id = case when ? <> '' then ? else ml_user_id end where id = 1`,
  ).bind(String(yo?.nickname ?? ''), JSON.stringify(tags), id, id).run();
  return { id, nickname: String(yo?.nickname ?? ''), usaFamilyName: tags.includes('user_product_seller') };
}

/* ---------- piezas ---------- */

interface Pieza {
  id: string; codigo: string | null; nombre: string; categoria: string; marca: string; precio: number; precio_lista: number;
  estado_fisico: string; stock: number; destino: string; sin_inventario: number; estado_analisis: string; foto_key: string;
  descripcion?: string; descripcion_estado?: string | null;
  talla: string | null; upc: string | null; existencia_confirmada_en: string | null; portada_estado: string | null;
  para?: string | null;   // para quien es la prenda (#1204); el lote no lo lee: no publica ropa
}

const productoDe = (p: Pieza) => ({
  id: p.id, codigo: p.codigo, nombre: p.nombre, categoria: p.categoria, marca: p.marca,
  precio: p.precio, estado_fisico: p.estado_fisico, stock: p.stock, talla: p.talla?.trim() || null,
});

// Lo que se puede publicar: pieza individual, revisada, con foto y existencias; nunca bandas, dañadas (B)
// ni liquidación (C, solo en tienda, #371) ni caducidad (D, merma que nunca se vende, #733). `<> 'danado'` se queda literal: lo exige el índice parcial de recortes.
// #800: la existencia va aparte para que el catálogo en línea (VENDIBLE) cuente también las sucursales; Mercado Libre sigue publicando
// y descontando solo `p.stock` (lo que hay en Soledad), así que PUBLICABLE conserva `p.stock > 0`.
const REVISADA_SIN_C_NI_D = `p.destino = 'etiqueta' and p.sin_inventario = 0 and p.estado_analisis = 'listo'
  and p.foto_key <> '' and p.codigo like 'ED-%' and p.estado_fisico <> 'liquidacion'
  and p.estado_fisico <> 'caducado' and p.propietario = 'dolaron'`;
export const PUBLICABLE_SIN_EXISTENCIA = `${REVISADA_SIN_C_NI_D} and p.estado_fisico <> 'danado'`;
export const PUBLICABLE = `${PUBLICABLE_SIN_EXISTENCIA} and p.stock > 0`;
// #561: la lista de /mercadolibre también trae el grado B, que se publica de una en una como «Usado» y con su defecto descrito.
// No se usa en el lote (nadie describe el defecto ahí) ni en el catálogo en línea, donde la B sigue fuera.
const PUBLICABLE_UNA_A_UNA = `${REVISADA_SIN_C_NI_D} and p.stock > 0`;
/** Existencias que se ofrecen: de una pieza usada, siempre 1 (ML lo exige en moda y deportes, y al venderse cierra el artículo, #561). */
const cantidadML = (estadoFisico: string, stock: number) => (estadoFisico === 'danado' ? Math.min(stock, 1) : stock);

// Menos de este stock exige confirmacion fisica en piso (#724); la migracion 068 la borra si el stock cambia.
export const PISO_MINIMO = 3;
const faltaPiso = (stock: number, confirmada: string | null | undefined, verbo: string) => stock < PISO_MINIMO && !confirmada
  ? `Tiene ${stock} existencias: confirma la pieza en piso escaneando su etiqueta en Inventario antes de ${verbo}.` : null;

async function piezaPublicable(env: Env, id: string): Promise<{ ok: true; pieza: Pieza } | { ok: false; status: number; error: string }> {
  if (!ID_PIEZA.test(id)) return { ok: false, status: 404, error: 'La pieza no existe.' };
  const p = await env.DB.prepare(
    `select id, codigo, nombre, categoria, marca, precio, coalesce(precio_lista, 0) as precio_lista, estado_fisico, stock, destino, sin_inventario, estado_analisis, foto_key, talla, upc, existencia_confirmada_en, portada_estado, para, descripcion, descripcion_estado
     from productos where id = ?`,
  ).bind(id).first<Pieza>();
  if (!p) return { ok: false, status: 404, error: 'La pieza no existe.' };
  const no = (error: string) => ({ ok: false as const, status: 409, error });
  if (p.sin_inventario || p.destino !== 'etiqueta' || !/^ED-/.test(p.codigo ?? '')) {
    return no('Solo se publican piezas individuales con etiqueta ED-; las bandas no.');
  }
  if (!CONDICION_ML[p.estado_fisico]) return no('El grado C (liquidación) y el D (caducidad) no se publican en Mercado Libre.');
  if (p.estado_analisis !== 'listo') return no('Primero revisa la pieza en el admin.');
  if (!p.foto_key) return no('La pieza no tiene foto.');
  if (p.stock <= 0) return no('La pieza no tiene existencias.');
  const piso = faltaPiso(p.stock, p.existencia_confirmada_en, 'publicarla');
  if (piso) return no(piso);
  return { ok: true, pieza: p };
}

/** Al peso (100 centavos), sin X9 (#871), nunca menos de $35. */
const alPeso = (c: number) => Math.max(PRECIO_MINIMO, Math.round(c / 100) * 100);

/** Respaldo sin referencia de ML: precio de tienda + ml_pct %, al peso. */
export function precioML(precio: number, pct: number): number {
  return alPeso((precio * (100 + pct)) / 100);
}

/** Referencia de ML menos `descuentoPct` %, al peso, nunca menos de $35 (#871). */
export function precioDesdeReferencia(referencia: number, descuentoPct: number): number {
  return alPeso((referencia * (100 - descuentoPct)) / 100);
}

/** Evita bandas muertas de envío 2026 ($299–$318 → $320, $499–$508 → $510; #1067). */
export function esquivarBandaMuerta(centavos: number): number {
  if (centavos >= 29_900 && centavos <= 31_800) return 32_000;
  if (centavos >= 49_900 && centavos <= 50_800) return 51_000;
  return centavos;
}

/** Peso estimado conservador (kg) por categoría para calcular envío Mercado Envíos (#1067). */
export function pesoPorCategoria(categoria: string): number {
  if (categoria === 'accesorios' || categoria === 'belleza' || categoria === 'papeleria') return 0.4;
  if (categoria === 'mascotas' || categoria === 'despensa' || categoria === 'jardin') return 1.0;
  if (categoria === 'electronica' || categoria === 'hogar' || categoria === 'deportes') return 0.8;
  return 0.6;
}

const TABLA_ENVIO_40545: Array<[maxKg: number, tramos: [number, number, number, number, number]]> = [
  [0.3, [3000, 3840, 4200, 6290, 7860]],
  [0.5, [3420, 4080, 4560, 6720, 8400]],
  [1.0, [3960, 4560, 4680, 7150, 8940]],
  [2.0, [4200, 4800, 4920, 8110, 10140]],
  [3.0, [4440, 5520, 5760, 9120, 11400]],
  [4.0, [4680, 6000, 6480, 9890, 12360]],
  [Number.POSITIVE_INFINITY, [4800, 6360, 7080, 10560, 13200]],
];

// Producto usado, sin descuento por reputación (tabla oficial ML-ayuda-49978, docs/MERCADOLIBRE-ESTRATEGIA.md 3.2): $0–98.99, $99–198.99, $199–298.99.
const TABLA_ENVIO_49978: Array<[maxKg: number, tramos: [number, number, number]]> = [
  [0.3, [5000, 6400, 7000]],
  [0.5, [5700, 6800, 7600]],
  [1.0, [6600, 7600, 7800]],
  [2.0, [7000, 8000, 8200]],
  [3.0, [7400, 9200, 9600]],
  [4.0, [7800, 10000, 10800]],
  [Number.POSITIVE_INFINITY, [8000, 10600, 11800]],
];

/** Envío de un usado por tramo de precio (#561). La tabla no dice cuánto cuesta desde $299 (sin confirmar): se usa el último tramo. */
export const envioUsadoML = (pesoKg: number): [number, number, number] =>
  (TABLA_ENVIO_49978.find(([maxKg]) => pesoKg <= maxKg) ?? TABLA_ENVIO_49978[TABLA_ENVIO_49978.length - 1])[1];

/** Costo estimado de los Envíos en MLM 2026 (tabla oficial ML-ayuda-40545, producto nuevo sin reputación verde; #1067). */
export function costoEnvioML(precioCentavos: number, pesoKg = 0.6): number {
  const col = precioCentavos < 9_900 ? 0 : precioCentavos < 19_900 ? 1 : precioCentavos < 29_900 ? 2 : precioCentavos < 49_900 ? 3 : 4;
  const fila = TABLA_ENVIO_40545.find(([maxKg]) => pesoKg <= maxKg) ?? TABLA_ENVIO_40545[TABLA_ENVIO_40545.length - 1];
  return fila[1][col];
}

export interface EstimacionNetoML {
  bruto: number;
  comision: number;
  envio: number;
  retenciones: number;
  neto: number;
}

/**
 * Estima neto real en Mercado Libre México tras comisión, costo de los envíos y retenciones (2.5 % ISR + 8 % IVA sobre base / 1.16; #1067).
 * `usado` (#561): ML no retiene a persona física con RFC y el envío sale de su propia tabla.
 */
export function estimarNetoML(
  precioCentavos: number,
  opts: { categoria?: string; tipoPublicacion?: string; pesoKg?: number; usado?: boolean } = {},
): EstimacionNetoML {
  const pctComision = opts.tipoPublicacion === 'gold_pro' ? 0.195 : opts.tipoPublicacion === 'free' ? 0 : 0.15;
  const comision = Math.round(precioCentavos * pctComision);
  const peso = opts.pesoKg ?? pesoPorCategoria(opts.categoria ?? '');
  const envio = opts.tipoPublicacion === 'free' ? 0
    : opts.usado ? envioUsadoML(peso)[precioCentavos < 9_900 ? 0 : precioCentavos < 19_900 ? 1 : 2] : costoEnvioML(precioCentavos, peso);
  const retenciones = opts.usado ? 0 : Math.round((precioCentavos * 0.105) / 1.16);
  return {
    bruto: precioCentavos,
    comision,
    envio,
    retenciones,
    neto: precioCentavos - comision - envio - retenciones,
  };
}

export const ML_PRECIO_OBJETIVO_MINIMO = 10_000;   // $100 MXN
export const ML_TOLERANCIA_SUBIDA_MINIMO = 2_000;  // $20 MXN ($80-$99 -> $100)

/**
 * Regla de precio mínimo para lote ML (#1076): suma `mlPct` % al precio de tienda y valida contra `pisoML` ($100).
 * Si queda debajo de `pisoML` por más de $20 (< $80), no aplica; si queda hasta $20 abajo ($80–$99), se ajusta a `pisoML`.
 */
export function evaluarPrecioLoteML(
  precioTienda: number,
  mlPct: number,
  pisoML = ML_PRECIO_OBJETIVO_MINIMO,
): { aplica: boolean; conComision: number; precioBase: number; ajustadoAMinimo: boolean } {
  const conComision = precioML(precioTienda, mlPct);
  const umbral = Math.max(PRECIO_MINIMO, pisoML - ML_TOLERANCIA_SUBIDA_MINIMO);
  if (conComision < umbral) return { aplica: false, conComision, precioBase: conComision, ajustadoAMinimo: false };
  if (conComision < pisoML) return { aplica: true, conComision, precioBase: pisoML, ajustadoAMinimo: true };
  return { aplica: true, conComision, precioBase: conComision, ajustadoAMinimo: false };
}

/** $80–$99 sube a $100 (#1076). */
const subirAlObjetivo = (precio: number) =>
  (precio >= ML_PRECIO_OBJETIVO_MINIMO - ML_TOLERANCIA_SUBIDA_MINIMO && precio < ML_PRECIO_OBJETIVO_MINIMO ? ML_PRECIO_OBJETIVO_MINIMO : precio);

/**
 * Precio ML para publicación tradicional (#1067, #1076): usa precio real de mercado (`precio_lista - descuento`)
 * o respaldo (`precio + ml_pct`), ajusta a $100 si queda a ≤ $20 del mínimo, evita bandas muertas y asegura neto ≥ 60 %.
 */
export function precioTradicionalReal(
  params: { precioTienda: number; precioLista: number; categoria: string },
  cfg: { ml_pct: number; ml_tipo_publicacion: string; ml_descuento_referencia: number },
): { precio: number; neto: number; origen: 'mercado' | 'respaldo' } {
  const origen: 'mercado' | 'respaldo' = params.precioLista > 0 ? 'mercado' : 'respaldo';
  if (params.precioLista <= 0) {
    const ev = evaluarPrecioLoteML(params.precioTienda, cfg.ml_pct);
    if (ev.ajustadoAMinimo) {
      return {
        precio: ev.precioBase,
        neto: estimarNetoML(ev.precioBase, { categoria: params.categoria, tipoPublicacion: cfg.ml_tipo_publicacion }).neto,
        origen,
      };
    }
  }
  let precio = esquivarBandaMuerta(
    params.precioLista > 0
      ? precioDesdeReferencia(params.precioLista, cfg.ml_descuento_referencia)
      : precioML(params.precioTienda, cfg.ml_pct),
  );
  if (params.precioLista > 0) precio = subirAlObjetivo(precio);
  let neto = estimarNetoML(precio, { categoria: params.categoria, tipoPublicacion: cfg.ml_tipo_publicacion }).neto;
  const pisoNeto = params.precioTienda > 0 ? Math.round(params.precioTienda * 0.6) : 0;
  let pasos = 0;
  while (pasos < 40 && pisoNeto > 0 && neto < pisoNeto && precio < Math.max(params.precioTienda * 4, 1_000_000)) {
    precio = esquivarBandaMuerta(precio + 1_000);
    neto = estimarNetoML(precio, { categoria: params.categoria, tipoPublicacion: cfg.ml_tipo_publicacion }).neto;
    pasos++;
  }
  return { precio, neto, origen };
}

type PiezaConPrecio = { precio: number; precio_lista: number; categoria: string; estado_fisico: string };
type ConfigPrecio = { ml_pct: number; ml_tipo_publicacion: string; ml_descuento_referencia: number };

/**
 * El precio que se propone al publicar, el mismo para una pieza y para el lote (#1254). Con referencia de catálogo (#871) manda ella;
 * sin referencia, `precioTradicionalReal`: lista − %, y tienda + % solo si no hay precio de lista.
 * El de lista es de una pieza nueva: una usada (#561) sale de tienda + %.
 */
export function precioPropuesto(p: PiezaConPrecio, cfg: ConfigPrecio, referencia?: number | null): number {
  if (p.estado_fisico === 'danado') return precioML(p.precio, cfg.ml_pct);
  if (referencia) return subirAlObjetivo(precioDesdeReferencia(referencia, cfg.ml_descuento_referencia));
  return precioTradicionalReal({ precioTienda: p.precio, precioLista: p.precio_lista, categoria: p.categoria }, cfg).precio;
}

/** De dónde sale el precio propuesto cuando no hay referencia de catálogo, para decírselo a gerencia. */
function origenSinReferencia(p: PiezaConPrecio, cfg: ConfigPrecio): string {
  const deLista = p.precio_lista > 0 && p.estado_fisico !== 'danado';
  const simple = deLista ? precioDesdeReferencia(p.precio_lista, cfg.ml_descuento_referencia) : precioML(p.precio, cfg.ml_pct);
  return (deLista ? `del de lista − ${cfg.ml_descuento_referencia} %` : `del de tienda + ${cfg.ml_pct} %`)
    + (precioPropuesto(p, cfg) !== simple ? ', ajustado por el mínimo de $100, la banda de envío o el neto mínimo' : '');
}

/**
 * Lo que ML da como precio de un producto de catalogo (#871): el de quien gana la buy box
 * (GET /products/{id} -> buy_box_winner.price) o, si no hay ganador, el menor de sus
 * publicaciones (GET /products/{id}/items -> results[].price). Null si ML no da ninguno o lo niega.
 */
export async function referenciaCatalogo(env: Env, productoId: string): Promise<{ centavos: number; origen: 'buy_box' | 'publicaciones' } | null> {
  const ganador = await mlPublico(env, `/products/${productoId}`).catch(() => null);
  const enBuyBox = centavos(ganador?.buy_box_winner?.price);
  if (enBuyBox && (ganador.buy_box_winner.currency_id ?? 'MXN') === 'MXN') return { centavos: enBuyBox, origen: 'buy_box' };
  // ponytail: este segundo recurso no pudo confirmarse en la documentacion; se lee con tolerancia y cualquier falla cuenta como "sin referencia".
  const r = await mlPublico(env, `/products/${productoId}/items`).catch(() => null);
  const lista: any[] = Array.isArray(r?.results) ? r.results : Array.isArray(r) ? r : [];
  const precios = lista.filter((x) => (x?.currency_id ?? 'MXN') === 'MXN').map((x) => centavos(x?.price)).filter((c): c is number => !!c);
  return precios.length ? { centavos: Math.min(...precios), origen: 'publicaciones' } : null;
}

const pesosTexto = (c: number) => `$${(c / 100).toLocaleString('es-MX', { minimumFractionDigits: c % 100 ? 2 : 0 })}`;

/** Titulo para ML: sin signos de puntuacion, con la marca, de 60 caracteres como mucho. */
export function tituloML(nombre: string, marca: string): string {
  const base = marca && !nombre.toLowerCase().includes(marca.toLowerCase()) ? `${marca} ${nombre}` : nombre;
  const limpio = base.replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
  if (limpio.length <= 60) return limpio;
  const corte = limpio.slice(0, 60);
  return (corte.includes(' ') && limpio[60] !== ' ' ? corte.slice(0, corte.lastIndexOf(' ')) : corte).trim();
}

/** Ancho y alto de un JPEG, o null si no se alcanza a leer. */
export function dimensionesJpeg(b: Uint8Array): { ancho: number; alto: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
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
  return null;
}

interface FilaPublicacion {
  producto_id: string; ml_item_id: string | null; estado: string; precio_ml: number; categoria_id: string;
  permalink: string; ultimo_error: string; publicado_en: string; actualizado_en: string;
}

// #1266: la pieza pasó a grado B pero su publicación salió como «nuevo» (usada = 0).
const AVISO_POR_PAUSAR = 'La pieza pasó a grado B y sigue publicada como nueva: se pausa sola. Si no cambia, páusala en Mercado Libre.';
const AVISO_PAUSADA_B = 'Pausada: la pieza pasó a grado B y estaba publicada como nueva. Para venderla como «Usado», finaliza esta publicación en Mercado Libre y usa «Volver a publicar».';
const nuevaDeGradoB = (f: { estado_fisico?: string; usada?: number | null }) => f.estado_fisico === 'danado' && !f.usada;

const leerPublicacion = (env: Env, productoId: string) => env.DB.prepare(
  `select producto_id, ml_item_id, estado, precio_ml, categoria_id, permalink, ultimo_error, publicado_en, actualizado_en
   from ml_publicaciones where producto_id = ?`,
).bind(productoId).first<FilaPublicacion>();

/* ---------- estado, config y conexion ---------- */

async function estado(env: Env): Promise<Response> {
  const cuenta = await leerCuenta(env);
  const tags: string[] = (() => { try { return JSON.parse(cuenta?.tags ?? '[]'); } catch { return []; } })();
  const sesion = conectada(cuenta);
  return json({
    conectado: sesion,
    usuario: sesion ? { id: cuenta.ml_user_id, nickname: cuenta.nickname } : null,
    user_product_seller: tags.includes('user_product_seller'),
    config: await config(env),
    faltan: faltantes(env),
    // Para avisar al dueno: que empacar y que cancelar en ML. #1161: sin las ya marcadas en /avisos ni las de conflicto (esas se cancelan).
    ventas_sin_despachar: (await env.DB.prepare(
      `select count(*) as n from ml_ventas where estado = 'descontada' and conflicto = 0 and atendida_en = '' and recibido_en >= ?`,
    ).bind(new Date(Date.now() - 7 * 86_400_000).toISOString()).first<{ n: number }>())?.n ?? 0,
    conflictos: await contarConflictos(env),
  });
}

const contarConflictos = async (env: Env) => (await env.DB.prepare(
  // #1161: la que alguien ya atendió en /avisos (canceló en ML o encontró la pieza) deja de contar.
  `select count(*) as n from ml_ventas where conflicto = 1 and estado <> 'cancelada' and atendida_en = ''`,
).first<{ n: number }>())?.n ?? 0;

/** Las ventas hechas en ML, las mas nuevas primero. `conflicto` = se vendio algo que en tienda ya no habia. */
async function listarVentas(env: Env, url: URL): Promise<Response> {
  const pagina = Math.max(1, Math.floor(Number(url.searchParams.get('pagina') ?? 1)) || 1);
  const { results } = await env.DB.prepare(
    `select v.order_id, v.ml_item_id, v.cantidad, v.descontado, v.estado, v.conflicto, v.recibido_en, v.atendida_en, v.regreso,
            v.producto_id, p.codigo, p.nombre, p.marca, p.precio, m.permalink
     from ml_ventas v left join productos p on p.id = v.producto_id left join ml_publicaciones m on m.producto_id = v.producto_id
     order by v.recibido_en desc, v.order_id desc, v.ml_item_id
     limit 51 offset ?`,
  ).bind((pagina - 1) * 50).all<Record<string, any>>();
  return json({
    ventas: results.slice(0, 50).map((f) => ({
      order_id: f.order_id, ml_item_id: f.ml_item_id,
      producto: { id: f.producto_id, codigo: f.codigo ?? null, nombre: f.nombre ?? '', marca: f.marca ?? '', precio: f.precio ?? 0 },
      cantidad: f.cantidad, descontado: f.descontado, estado: f.estado, conflicto: f.conflicto,
      recibido_en: f.recibido_en, permalink: f.permalink ?? '',
      atendida_en: f.atendida_en ?? '',   // #1161: ya marcada en /avisos
      regreso: f.regreso,   // #1262
    })),
    pendientes_conflicto: await contarConflictos(env),
    hay_mas: results.length > 50,
  });
}

/* ---------- guia de Mercado Envios (#691) ---------- */

/**
 * La primera entrada de un ZIP, sin libreria. ML manda el ZPL como un ZIP con un .txt. Java
 * (y casi todos) escriben el tamano comprimido DESPUES de los datos (bit 3) y dejan 0 en el
 * encabezado local: en ese caso el tamano sale del directorio central (al final del archivo).
 */
export async function primeraEntradaZip(zip: Uint8Array): Promise<Uint8Array> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const malo = () => errorLocal(502, 'zip_invalido', 'Mercado Libre mandó la guía en un formato que no se pudo leer.');
  if (zip.length < 30 || v.getUint32(0, true) !== 0x04034b50) throw malo();
  const metodo = v.getUint16(8, true);
  let comprimido = v.getUint32(18, true);
  if ((v.getUint16(6, true) & 8) && comprimido === 0) {
    let fin = zip.length - 22;   // fin del directorio central: firma 0x06054b50
    while (fin >= 0 && v.getUint32(fin, true) !== 0x06054b50) fin--;
    if (fin < 0) throw malo();
    const entrada = v.getUint32(fin + 16, true);
    if (entrada + 24 > zip.length || v.getUint32(entrada, true) !== 0x02014b50) throw malo();
    comprimido = v.getUint32(entrada + 20, true);
  }
  const inicio = 30 + v.getUint16(26, true) + v.getUint16(28, true);
  if (inicio + comprimido > zip.length) throw malo();
  const datos = zip.subarray(inicio, inicio + comprimido);
  if (metodo === 0) return datos;
  if (metodo !== 8) throw malo();
  return new Uint8Array(await new Response(new Response(datos).body!.pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
}

const SIN_GUIA = 'Esta venta no lleva guía de Mercado Envíos.';
const GUIA_NO_LISTA = 'La guía todavía no está lista en Mercado Libre: el envío debe estar listo para imprimir (y no ser Flex ni retiro en persona).';

/**
 * GET /api/ml/guia/{orden}?formato=pdf|zpl. No guarda nada: pide la guia a ML y la entrega.
 * ASUNCION a verificar en prod: GET /shipment_labels?shipment_ids=ID&response_type=pdf|zpl2
 * contesta 200 con los bytes solo si el envio esta ready_to_ship; si no, 4xx con JSON.
 */
async function guia(env: Env, orden: string, url: URL): Promise<Response> {
  const formato = url.searchParams.get('formato') ?? 'pdf';
  if (formato !== 'pdf' && formato !== 'zpl') return json({ error: 'El formato debe ser pdf o zpl.' }, 400);
  if (!/^\d{1,20}$/.test(orden)) return json({ error: 'Número de orden inválido.' }, 400);
  try {
    const envio = (await mlFetch(env, `/orders/${orden}`))?.shipping?.id;
    if (!envio) return json({ error: SIN_GUIA, mensaje: SIN_GUIA }, 409);
    const r = await mlCrudo(env, `/shipment_labels?shipment_ids=${encodeURIComponent(String(envio))}&response_type=${formato === 'zpl' ? 'zpl2' : 'pdf'}`, {}, '*/*');
    if (!r.ok) {
      const texto = await r.text();
      let cuerpo: any = null;
      try { cuerpo = JSON.parse(texto); } catch { /* no era JSON */ }
      const falla = errorDe(r.status, cuerpo, texto);
      // 400/404: ML no tiene guia para ese envio (aun). Lo demas (401, 429, 5xx) sigue el camino comun.
      if (r.status === 400 || r.status === 404) return json({ error: GUIA_NO_LISTA, mensaje: GUIA_NO_LISTA, detalle: falla.detalle }, 409);
      throw falla;
    }
    const bytes = new Uint8Array(await r.arrayBuffer());
    const sin_cache = { 'cache-control': 'no-store' };
    if (formato === 'pdf') {
      if (String.fromCharCode(...bytes.subarray(0, 4)) !== '%PDF') throw errorLocal(502, 'pdf_invalido', 'Mercado Libre no mandó un PDF. Intenta de nuevo en un rato.');
      return new Response(bytes, { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="guia-${orden}.pdf"`, ...sin_cache } });
    }
    const zpl = new TextDecoder().decode(await primeraEntradaZip(bytes));
    if (!zpl.includes('^XA')) throw errorLocal(502, 'zpl_invalido', 'Mercado Libre no mandó la guía en ZPL. Intenta de nuevo en un rato.');
    return new Response(zpl, { headers: { 'content-type': 'text/plain; charset=utf-8', ...sin_cache } });
  } catch (error) {
    return respuestaError(error, 'No se pudo traer la guía.');
  }
}

async function guardarConfig(request: Request, env: Env): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as { ml_pct?: unknown; ml_tipo_publicacion?: unknown; ml_descuento_referencia?: unknown };
  const cambios: [string, string][] = [];
  if (cuerpo.ml_descuento_referencia !== undefined) {
    const d = Number(cuerpo.ml_descuento_referencia);
    if (!Number.isInteger(d) || d < DESCUENTO_MINIMO || d > DESCUENTO_MAXIMO) {
      return json({ error: `El descuento sobre la referencia debe ser un entero entre ${DESCUENTO_MINIMO} y ${DESCUENTO_MAXIMO}.` }, 400);
    }
    cambios.push(['ml_descuento_referencia', String(d)]);
  }
  if (cuerpo.ml_pct !== undefined) {
    const pct = Number(cuerpo.ml_pct);
    if (!Number.isInteger(pct) || pct < 0 || pct > 300) return json({ error: 'El porcentaje debe ser un entero entre 0 y 300.' }, 400);
    cambios.push(['ml_pct', String(pct)]);
  }
  if (cuerpo.ml_tipo_publicacion !== undefined) {
    if (!TIPOS_PUBLICACION.includes(String(cuerpo.ml_tipo_publicacion))) {
      return json({ error: `Tipo de publicación inválido (${TIPOS_PUBLICACION.join(', ')}).` }, 400);
    }
    cambios.push(['ml_tipo_publicacion', String(cuerpo.ml_tipo_publicacion)]);
  }
  if (cambios.length === 0) return json({ error: 'Nada que guardar.' }, 400);
  await env.DB.batch(cambios.map(([clave, valor]) => env.DB.prepare(
    `insert into config (clave, valor) values (?, ?) on conflict (clave) do update set valor = excluded.valor`,
  ).bind(clave, valor)));
  return json(await config(env));
}

/** Manda al dueno a autorizar la app en Mercado Libre. State de un solo uso + PKCE (ML_PKCE=no lo apaga). */
async function conectar(env: Env, url: URL): Promise<Response> {
  const volver = (motivo: string) => Response.redirect(`${url.origin}/mercadolibre?error=${motivo}`, 302);
  if (faltantes(env).length) return volver('falta_configuracion');
  const state = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const usaPkce = env.ML_PKCE !== 'no';
  const verificador = usaPkce ? aBase64Url(crypto.getRandomValues(new Uint8Array(32))) : '';
  await env.DB.batch([
    env.DB.prepare('delete from ml_oauth_estados where creado_en < ?').bind(new Date(Date.now() - OAUTH_VIGENCIA_MS).toISOString()),
    env.DB.prepare('insert into ml_oauth_estados (state, verificador, creado_en) values (?, ?, ?)').bind(state, verificador, new Date().toISOString()),
  ]);
  const destino = new URL(AUTORIZACION);
  destino.searchParams.set('response_type', 'code');
  destino.searchParams.set('client_id', env.ML_CLIENT_ID!);
  destino.searchParams.set('redirect_uri', env.ML_REDIRECT_URI!);
  destino.searchParams.set('state', state);
  if (usaPkce) {
    const reto = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verificador)));
    destino.searchParams.set('code_challenge', aBase64Url(reto));
    destino.searchParams.set('code_challenge_method', 'S256');
  }
  return Response.redirect(destino.toString(), 302);
}

/** ML devuelve al dueno aqui con ?code&state. Siempre termina en /mercadolibre?conectado=1 o ?error=... */
async function retorno(env: Env, url: URL): Promise<Response> {
  const volver = (consulta: string) => Response.redirect(`${url.origin}/mercadolibre?${consulta}`, 302);
  const rechazo = url.searchParams.get('error');
  if (rechazo) return volver(`error=${encodeURIComponent(rechazo)}`);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) return volver('error=sin_codigo');
  const fila = await env.DB.prepare('delete from ml_oauth_estados where state = ? and creado_en > ? returning verificador')
    .bind(state, new Date(Date.now() - OAUTH_VIGENCIA_MS).toISOString())
    .first<{ verificador: string }>();
  if (!fila) return volver('error=estado_invalido');
  try {
    const token = await pedirToken(env, {
      grant_type: 'authorization_code', code, redirect_uri: env.ML_REDIRECT_URI ?? '',
      ...(fila.verificador ? { code_verifier: fila.verificador } : {}),
    });
    await guardarTokens(env, token);
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'intercambio de codigo con ML', error: String(error) }));
    return volver(`error=${encodeURIComponent(error instanceof ErrorML && error.codigo ? error.codigo : 'intercambio_fallido')}`);
  }
  await perfilML(env).catch(() => undefined);   // apodo y tags: si falla, se piden en la siguiente publicacion
  return volver('conectado=1');
}

/* ---------- lista de piezas ---------- */

// Orden de la lista; la clave viene del navegador, el SQL solo de aqui.
const ORDENES: Record<string, string> = {
  recientes: 'coalesce(m.actualizado_en, p.creado_en) desc',
  mas_existencias: 'p.stock desc',
  menos_existencias: 'p.stock asc',
  codigo: 'p.codigo asc',
  nombre: 'lower(p.nombre) asc',
  mas_visitas: 'coalesce(m.visitas_7d, -1) desc',   // #637: sin dato (null) al final
};

const subDe = (texto: unknown): string[] => (texto ? String(texto).split(',') : []);

async function listarPiezas(env: Env, url: URL): Promise<Response> {
  const filtro = url.searchParams.get('filtro') ?? 'pendientes';
  const pagina = Math.max(1, Math.floor(Number(url.searchParams.get('pagina') ?? 1)) || 1);
  const donde = filtro === 'publicadas'
    ? 'm.ml_item_id is not null'
    : filtro === 'todas'
      ? `(${PUBLICABLE_UNA_A_UNA} or m.producto_id is not null)`
      // Pendientes: publicables sin publicacion (o con una que fallo/cerro, para reintentar).
      : `${PUBLICABLE_UNA_A_UNA} and (m.producto_id is null or (m.estado = 'error' and m.ml_item_id is null) or m.estado = 'cerrada')`;
  // Cada palabra debe aparecer en nombre, codigo, marca o categoria, sin acentos ni apostrofos (#1095; instr: sin comodines que escapar).
  const busca = coincidenPalabras([`coalesce(p.nombre, '') || ' ' || coalesce(p.codigo, '') || ' ' || coalesce(p.marca, '') || ' ' || coalesce(p.categoria, '')`],
    (url.searchParams.get('q') ?? '').trim().slice(0, 80));
  const min = Math.max(0, Math.floor(Number(url.searchParams.get('min') ?? 0)) || 0);
  const pisoFiltro = url.searchParams.get('piso') ?? '';
  const condicionPiso = pisoFiltro === 'pendiente'
    ? ' and p.existencia_confirmada_en is null'
    : pisoFiltro === 'confirmada'
      ? ' and p.existencia_confirmada_en is not null'
      : '';
  const orden = ORDENES[url.searchParams.get('orden') ?? ''] ?? ORDENES.recientes;
  const cfgPortada = await configPortadaViva(env);
  const { results } = await env.DB.prepare(
    `select p.id, p.codigo, p.nombre, p.categoria, p.marca, p.precio, p.estado_fisico, p.stock, p.existencia_confirmada_en,
            m.producto_id as m_id, m.ml_item_id, m.estado, m.precio_ml, m.permalink, m.ultimo_error, m.actualizado_en,
            m.visitas_7d, m.visitas_actualizado_en, m.sub_status, m.tags, m.usada,
            p.portada_estado, p.portada_fecha, ${COLUMNAS_PORTADA_VIVA},
            (select coalesce(sum(v.cantidad), 0) from ml_ventas v
              where v.ml_item_id = m.ml_item_id and v.estado <> 'cancelada' and v.recibido_en >= ?) as ventas_7d
     from productos p left join ml_publicaciones m on m.producto_id = p.id ${UNION_PORTADA_VIVA}
     where (${donde})${busca.sql ? ` and ${busca.sql}` : ''}${min ? ' and p.stock >= ?' : ''}${condicionPiso}
     order by ${orden}, p.id
     limit 51 offset ?`,
  ).bind(new Date(Date.now() - DIAS_VISITAS * 86_400_000).toISOString(), ...busca.args, ...(min ? [min] : []), (pagina - 1) * 50).all<Record<string, any>>();
  return json({
    piezas: results.slice(0, 50).map((f) => ({
      producto: {
        id: f.id, codigo: f.codigo, nombre: f.nombre, categoria: f.categoria, marca: f.marca,
        precio: f.precio, estado_fisico: f.estado_fisico, stock: f.stock,
      },
      // #724: con menos de PISO_MINIMO existencias hace falta esta confirmacion fisica (nula = falta).
      existencia_confirmada_en: f.existencia_confirmada_en,
      publicacion: f.m_id === null ? null : {
        ml_item_id: f.ml_item_id, estado: f.estado, precio_ml: f.precio_ml, permalink: f.permalink,
        ultimo_error: f.ultimo_error || (f.estado === 'activa' && nuevaDeGradoB(f) ? AVISO_POR_PAUSAR : ''), actualizado_en: f.actualizado_en,
        // #637: null = aun sin lectura de ML (distinto de 0 visitas).
        visitas_7d: f.visitas_7d, visitas_actualizado_en: f.visitas_actualizado_en, ventas_7d: f.ventas_7d,
        sub_status: subDe(f.sub_status), tags: tagsDe(f.tags),
        // #894: `estado` no cambia (lo usan filtros, totales y el cron); lo que ML esconde o marcó y cómo va el cambio de foto van aparte.
        revision: revisionML(f, subDe(f.sub_status), tagsDe(f.tags), cfgPortada), portada: avisoPortada(f, cfgPortada),
      },
    })),
    hay_mas: results.length > 50,
    ...(filtro === 'publicadas' ? { conteo: await contarRevision(env) } : {}),
  });
}

/* ---------- preparar la publicacion ---------- */

/** `ruta`: donde cuelga la categoria («Bebés › Ropa y Calzado para Bebés»), si hace falta para distinguirla. */
interface Sugerencia { categoria_id: string; categoria_nombre: string; dominio: string; ruta?: string }

const DE_MENOR = ['nina', 'nino', 'bebe', 'infantil'];
/**
 * Para quien es la prenda (#558). Manda la talla que capturo la tienda: «Niño …» nunca es de adulto y en meses es de bebe; luego,
 * la clasificacion de #1204. 'menor' = de niño o niña y no se sabe cual («Niño» en la talla no implica masculino).
 */
export function paraQuien(talla: string | null, para: string | null | undefined): string {
  const t = (talla ?? '').trim();
  if (/^Niño .*meses/.test(t)) return 'bebe';
  return t.startsWith('Niño ') && !DE_MENOR.includes(para ?? '') ? 'menor' : para ?? '';
}

// Con «bebé» el predictor de ML sugiere primero la rama Bebés; con «niño», la general, donde el género distingue Niñas y Niños
// (comprobado sin sesion en domain_discovery, 26/12/2026). La ropa de adulto no cambia de categoria: no se toca su consulta.
const PALABRA_CATEGORIA: Record<string, string> = { bebe: 'bebé', nina: 'niña', nino: 'niño', infantil: 'niño', menor: 'niño' };
const GENERO_ML: Record<string, string> = {
  mujer: 'Mujer', hombre: 'Hombre', adulto: 'Sin género', nina: 'Niñas', nino: 'Niños', bebe: 'Bebés', infantil: 'Sin género infantil',
};
const GENEROS_ADULTO = ['Mujer', 'Hombre', 'Sin género'];

/** El texto para pedir categorias: el titulo, con «bebé», «niña» o «niño» si la prenda es de menor y el titulo no lo dice. */
export function consultaCategoria(titulo: string, quien: string): string {
  const palabra = PALABRA_CATEGORIA[quien];
  if (!palabra) return titulo;
  const dicho = quien === 'bebe' ? /beb[eé]/i : /(^|\s)ni[ñn][oa]s?(\s|$)|infantil|beb[eé]/i;
  return dicho.test(titulo) ? titulo : `${titulo} ${palabra}`;
}

// Los pone el sistema (o la guia de tallas), no el dueno.
const ATRIBUTOS_PROPIOS = new Set(['ITEM_CONDITION', 'SIZE_GRID_ID', 'SIZE_GRID_ROW_ID']);
// ITEM_CONDITION de ML por estado fisico: «Nuevo» (A) y «Usado» (B, #561). Lo que no esta aqui no se publica (piezaPublicable).
const CONDICION_ML: Record<string, string> = { nuevo: '2230284', danado: '2230581' };
// Datos que la pieza ya trae o que una regla fija resuelve: no se le piden a la IA.
const SIN_IA = new Set(['BRAND', 'SIZE', 'GTIN', 'EMPTY_GTIN_REASON', 'UNITS_PER_PACK']);
const RAZON_SIN_CODIGO = '17055160';   // EMPTY_GTIN_REASON: «El producto no tiene código registrado»

/** GTIN valido (8, 12, 13 o 14 digitos, con digito verificador) a partir del UPC de la pieza; '' si no lo hay. */
export function gtinDe(upc: string | null): string {
  const d = (upc ?? '').trim();
  if (!/^\d{6,14}$/.test(d)) return '';
  for (const largo of [8, 12, 13, 14]) {
    if (largo < d.length) continue;
    const c = d.padStart(largo, '0');
    const suma = [...c.slice(0, -1)].reverse().reduce((total, x, i) => total + Number(x) * (i % 2 ? 1 : 3), 0);
    if ((10 - (suma % 10)) % 10 === Number(c.at(-1))) return c;
  }
  return '';
}

/** MODEL para ML: el nombre de la pieza sin la marca ('' si no queda nada). */
export function modeloDe(nombre: string, marca: string): string {
  const i = marca ? nombre.toLowerCase().indexOf(marca.toLowerCase()) : -1;
  const sin = i < 0 ? nombre : `${nombre.slice(0, i)} ${nombre.slice(i + marca.length)}`;
  return sin.replace(/\s+/g, ' ').trim().slice(0, 255);
}

/** `quien`: lo que dice `paraQuien`; sin el, el genero lo propone la IA. */
export interface DatosPieza { nombre: string; marca: string; talla: string; upc: string | null; quien?: string }
type Origen = 'pieza' | 'ia' | 'defecto';

/**
 * Los atributos de la categoria que el dueno ve, cada uno con su valor propuesto y de donde sale
 * (`pieza`: dato de la pieza; `defecto`: regla fija; `ia`: lo propuso el analisis, #555). Sin valor,
 * `motivo` dice por que. `ia` es lo que el modelo contesto por id; `iaFallo`, por que no hubo respuesta.
 */
export function atributosPedidos(attrs: any[], d: DatosPieza, ia: Record<string, string> = {}, iaFallo = '') {
  const ids = new Set(attrs.map((a) => a.id));
  const gtin = gtinDe(d.upc);
  const modelo = modeloDe(d.nombre, d.marca);
  const clave = (a: any) => a.tags?.required || a.tags?.catalog_required || a.tags?.conditional_required;
  // EMPTY_GTIN_REASON viene `hidden` en la API real y aun asi hay que mandarlo; GRADING (`new_hidden`) no aplica a lo nuevo.
  const oculto = (a: any) => (a.tags?.hidden && a.id !== 'EMPTY_GTIN_REASON') || a.tags?.new_hidden;
  return attrs
    .filter((a) => !ATRIBUTOS_PROPIOS.has(a.id) && !a.tags?.read_only && !oculto(a) && !a.tags?.fixed
      && (clave(a) || (a.id === 'GTIN' && gtin)))
    // Con GTIN no hace falta la razon de GTIN vacio.
    .filter((a) => !(a.id === 'EMPTY_GTIN_REASON' && gtin && ids.has('GTIN')))
    .map((a) => {
      const valores = (Array.isArray(a.values) ? a.values : []).map((v: any) => ({ id: String(v.id), nombre: String(v.name) }));
      const delTexto = (texto: string) => {
        const igual = valores.find((v: { nombre: string }) => v.nombre.toLowerCase() === texto.toLowerCase());
        return { id: igual?.id ?? null, nombre: igual?.nombre ?? texto };
      };
      // Con razon de GTIN vacio, el GTIN deja de ser obligatorio.
      const requerido = !(a.id === 'GTIN' && ids.has('EMPTY_GTIN_REASON'));
      let sugerido: { id: string | null; nombre: string } | null = null;
      let origen: Origen | null = null;
      if (a.id === 'BRAND' && d.marca) {
        [sugerido, origen] = [delTexto(d.marca), 'pieza'];
      } else if (a.id === 'GTIN' && gtin) {
        [sugerido, origen] = [{ id: null, nombre: gtin }, 'pieza'];
      } else if (a.id === 'EMPTY_GTIN_REASON') {
        const sinCodigo = valores.find((v: { id: string }) => v.id === RAZON_SIN_CODIGO);
        if (sinCodigo) [sugerido, origen] = [sinCodigo, 'defecto'];
      } else if (a.id === 'SIZE' && d.talla) {
        // Talla de niño «Niño 6 años / S» -> «6 años»; la de adulto va tal cual.
        [sugerido, origen] = [delTexto(d.talla.replace(/^Niño /, '').split(' / ')[0]), 'pieza'];
      } else if (a.id === 'GENDER' && delTexto(GENERO_ML[d.quien ?? ''] ?? '').id) {
        [sugerido, origen] = [delTexto(GENERO_ML[d.quien ?? '']), 'pieza'];   // solo si la categoria tiene ese valor
      } else if (a.id === 'MODEL' && modelo) {
        [sugerido, origen] = [{ id: null, nombre: modelo }, 'pieza'];
      } else if (a.id === 'UNITS_PER_PACK') {
        [sugerido, origen] = [{ id: null, nombre: '1' }, 'defecto'];   // pieza individual
      } else if (ia[a.id]) {
        const dicho = delTexto(ia[a.id]);
        // Una lista cerrada no acepta lo que no esta en ella.
        if (dicho.id || a.value_type !== 'list') [sugerido, origen] = [dicho, 'ia'];
      }
      const motivo = sugerido || !requerido ? undefined
        : a.id === 'BRAND' ? 'La pieza no tiene marca capturada.'
        : a.id === 'SIZE' ? 'La pieza no tiene talla capturada.'
        : a.id === 'GTIN' ? 'La pieza no tiene un código de barras válido.'
        : iaFallo && puedeIA(a.id, String(a.value_type ?? 'string')) ? `No se pudo proponer con IA (${iaFallo}); escríbelo o elígelo.`
        : puedeIA(a.id, String(a.value_type ?? 'string')) ? 'La IA no lo distinguió en la foto ni en el nombre; escríbelo o elígelo.'
        : 'Mercado Libre lo pide y la pieza no lo guarda; escríbelo.';
      return {
        id: String(a.id), nombre: String(a.name ?? a.id), tipo: String(a.value_type ?? 'string'),
        requerido, valores, valor_sugerido: sugerido, origen, motivo,
      };
    })
    .sort((a, b) => Number(b.requerido) - Number(a.requerido));
}

const puedeIA = (id: string, tipo: string) => !SIN_IA.has(id) && ['string', 'list', 'boolean'].includes(tipo);
/** Obligatorios sin valor que el analisis de la foto puede intentar (color, genero, material...). */
const paraIA = (a: ReturnType<typeof atributosPedidos>[number]) => a.requerido && !a.valor_sugerido && puedeIA(a.id, a.tipo);

/** Lo que el formulario necesita de la guia de tallas. `filtros`: atributos que, al cambiar, obligan a buscar otra vez. */
interface GuiaTallas {
  requerida: true; filtros: string[]; aviso?: string;
  guias: { id: string; nombre: string; filas: { id: string; talla: string }[] }[];
  /** #556: sin ninguna guia, la tabla que la app puede crear; se muestra antes de crearla. */
  nueva?: { nombre: string; columnas: string[]; filas: string[][] };
}

/**
 * Lo que ML exige para buscar guias (#629): los atributos de la categoria con el tag `grid_template_required` (en moda, GENDER).
 * El valor sale de lo elegido en el formulario, si no de lo propuesto, si no del unico valor posible (la categoria de bebes lo trae fijo).
 */
function filtrosDeGuia(attrs: any[], elegidos: unknown, propuestos: ReturnType<typeof atributosPedidos> = []) {
  const dichos: any[] = Array.isArray(elegidos) ? elegidos : [];
  return attrs.filter((a) => a.tags?.grid_template_required).map((a) => {
    const valores: any[] = Array.isArray(a.values) ? a.values : [];
    const dicho = dichos.find((x) => x?.id === a.id);
    const elegido = valores.find((v) => dicho?.value_id && String(v.id) === String(dicho.value_id))?.name
      ?? (a.value_type === 'list' ? '' : dicho?.value_name);
    const valor = elegido || propuestos.find((x) => x.id === a.id)?.valor_sugerido?.nombre || (valores.length === 1 ? valores[0].name : '');
    return { id: String(a.id), nombre: String(a.name ?? a.id), valor: String(valor ?? '').trim().slice(0, 255) };
  });
}

const exigeGuia = (attrs: any[]) => attrs.some((a) => (a.id === 'SIZE_GRID_ID' && a.tags?.required) || a.tags?.grid_template_required);

const LECTURAS_GUIA = 10;   // ponytail: tope de guias que se leen una por una; si hay mas de 10 por genero y dominio, leer sus tallas al elegirla
/** La marca para la guia nueva: la elegida en el formulario o la propuesta. */
function marcaDeGuia(elegidos: unknown, propuestos: ReturnType<typeof atributosPedidos> = []) {
  const dicha = (Array.isArray(elegidos) ? elegidos : []).find((x: any) => x?.id === 'BRAND')?.value_name;
  return String(dicha || propuestos.find((x) => x.id === 'BRAND')?.valor_sugerido?.nombre || '').trim().slice(0, 255);
}

// #556: medidas corporales aproximadas en cm, de la XXS a la 3XL. NO son de Mercado Libre ni de cada marca: son una tabla generica
// que gerencia ve antes de crear la guia (en ML ya no se pueden editar). Cambiar aqui solo afecta a las guias que se creen despues.
const TALLAS_LETRA: string[] = TALLAS_ADULTO.filter((t: string) => t !== 'Unitalla');
const MEDIDAS: Record<string, Record<string, number[]>> = {
  Mujer: {
    CHEST: [76, 82, 88, 94, 100, 108, 116, 124],
    WAIST: [58, 64, 70, 76, 82, 90, 98, 106],
    HIP: [84, 90, 96, 102, 108, 116, 124, 132],
  },
  Hombre: {
    CHEST: [82, 88, 94, 100, 106, 114, 122, 130],
    WAIST: [66, 72, 78, 84, 90, 98, 106, 114],
    HIP: [86, 92, 98, 104, 110, 116, 122, 128],
  },
};
const MEDIDA_CUERPO = /^(CHEST|WAIST|HIP)_CIRCUMFERENCE(_FROM)?$/;
const enCm = (id: string) => id === 'FOOT_LENGTH' || MEDIDA_CUERPO.test(id);

/** Los atributos de la ficha tecnica de guias, vengan en el nivel de componentes que vengan. */
function atributosDeFicha(nodo: any): any[] {
  if (Array.isArray(nodo)) return nodo.flatMap(atributosDeFicha);
  if (!nodo || typeof nodo !== 'object') return [];
  return [...(Array.isArray(nodo.attributes) ? nodo.attributes : []), ...atributosDeFicha(nodo.input), ...atributosDeFicha(nodo.groups), ...atributosDeFicha(nodo.components)];
}

/**
 * La guia que la app puede crear (#556): pide la ficha tecnica del dominio (POST /domains/:id/technical_specs?section=grids) y llena
 * solo lo que Mercado Libre marca obligatorio, con la tabla fija. `falta`: por que no se puede.
 */
async function planGuia(env: Env, dominio: string, filtros: ReturnType<typeof filtrosDeGuia>, marca: string) {
  const generales = [...filtros.map((f) => ({ id: f.id, valor: f.valor })), ...(marca ? [{ id: 'BRAND', valor: marca }] : [])];
  const ficha = await mlFetch(env, `/domains/MLM-${encodeURIComponent(dominio)}/technical_specs?section=grids`, {
    method: 'POST', json: { attributes: generales.map((g) => ({ id: g.id, value_name: g.valor, values: [{ name: g.valor }] })) },
  });
  const todos = atributosDeFicha(ficha).map((a) => ({ ...a, id: String(a.id), tags: (Array.isArray(a.tags) ? a.tags : Object.keys(a.tags ?? {})) as string[] }));
  const principal = ['SIZE', 'MANUFACTURER_SIZE'].find((id) => todos.some((a) => a.id === id && a.tags.includes('main_attribute_candidate')));
  if (!principal) return { falta: 'no dice cuál es la talla principal de este tipo de producto' };
  // Sin `measure_type` la guia es de medidas corporales: las de prenda no se mandan.
  const obligatorios = todos.filter((a) => a.tags.includes('required') && !a.tags.includes('CLOTHING_MEASURE'));
  const pideMarca = obligatorios.some((a) => a.id === 'BRAND');
  if (pideMarca && !marca) return { falta: 'pide la marca (escríbela en los atributos y toca «Volver a buscar guías»)' };
  const enFila = obligatorios.filter((a) => a.id !== 'BRAND' && a.id !== principal && !filtros.some((f) => f.id === a.id));

  const genero = filtros.find((f) => f.id === 'GENDER')?.valor ?? '';
  const calzado = enFila.some((a) => a.id === 'FOOT_LENGTH');
  const tallas: string[] = calzado
    ? (GENEROS_ADULTO.includes(genero) ? TALLAS_CALZADO_ADULTO : TALLAS_CALZADO_NINO).filter((t: string) => Number(t) > 0)
    : MEDIDAS[genero] ? TALLAS_LETRA : [];
  if (!tallas.length) return { falta: `pide medidas que la app no tiene para «${genero}»` };

  const celda = (a: any, talla: string, i: number) => {
    if (a.id === 'SIZE' || a.id === 'MANUFACTURER_SIZE') return { name: talla };
    if (a.value_type === 'list' && /FILTRABLE_SIZE/.test(a.id)) {
      const v = (a.values ?? []).find((x: any) => String(x.name) === talla);
      return v ? { id: String(v.id), name: talla } : null;
    }
    const cm = a.id === 'FOOT_LENGTH' ? Number(talla) : MEDIDAS[genero]?.[MEDIDA_CUERPO.exec(a.id)?.[1] ?? '']?.[i];
    return cm ? { name: `${cm} cm`, struct: { number: cm, unit: 'cm' } } : null;
  };
  const columnas: any[] = [{ id: principal, name: 'Talla' }, ...enFila];
  const filas: any[][] = tallas.map((t, i) => columnas.map((a) => celda(a, t, i)));
  const sinDato = columnas.filter((_, c) => filas.some((f) => !f[c]));
  if (sinDato.length) return { falta: `pide ${sinDato.map((a) => `«${a.name ?? a.id}»`).join(' y ')} y la app no tiene ese dato` };

  // El nombre admite 60 caracteres, solo letras, numeros y espacios.
  const nombre = ['Dolaron', dominio, genero, marca].join(' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 60).trim();
  return {
    vista: {
      nombre,
      columnas: columnas.map((a) => `${a.name ?? a.id}${enCm(a.id) ? ' (cm)' : ''}`),
      filas: filas.map((f) => f.map((x) => String(x.struct?.number ?? x.name))),
    },
    cuerpo: {
      names: { MLM: nombre }, domain_id: dominio, site_id: 'MLM',
      main_attribute: { attributes: [{ site_id: 'MLM', id: principal }] },
      attributes: generales.filter((g) => g.id !== 'BRAND' || pideMarca).map((g) => ({ id: g.id, values: [{ name: g.valor }] })),
      rows: filas.map((f) => ({ attributes: columnas.map((a, c) => ({ id: a.id, values: [f[c]] })) })),
    },
  };
}

/** Una guia de ML como la usa el formulario: su id, nombre y la talla de cada fila. */
function guiaDe(g: any, conFilas: any = g): GuiaTallas['guias'][number] {
  const talla = (fila: any) => String(
    fila.attributes?.find((a: any) => a.id === 'SIZE')?.values?.[0]?.name ?? fila.attributes?.[0]?.values?.[0]?.name ?? '',
  );
  return {
    id: String(g.id), nombre: `${g.names?.MLM ?? g.name ?? g.id}${TIPO_GUIA[g.type] ?? ''}`,
    filas: (conFilas?.rows ?? []).map((f: any) => ({ id: String(f.id), talla: talla(f) })),
  };
}

const ORDEN_GUIA = ['SPECIFIC', 'STANDARD', 'BRAND'];
const TIPO_GUIA: Record<string, string> = { STANDARD: ' (estándar de Mercado Libre)', BRAND: ' (de marca)' };

/**
 * Las guias que ML ofrece al vendedor para la categoria (POST /catalog/charts/search). Son obligatorios sitio, vendedor, dominio y los
 * atributos de `filtrosDeGuia`: sin GENDER contestaba 400 «Filters validation errors found» (#629). Sin `type` trae las propias, las
 * estandar y las de marca. Null = el dominio no usa guias. Nunca lanza: `aviso` dice que falta y que hacer.
 */
async function guiasDelVendedor(env: Env, vendedor: string, categoria: Pick<Sugerencia, 'categoria_id' | 'dominio'>, filtros: ReturnType<typeof filtrosDeGuia>, marca: string): Promise<GuiaTallas | null> {
  const con = (guias: GuiaTallas['guias'], aviso?: string): GuiaTallas => ({ requerida: true, filtros: filtros.map((f) => f.id), guias, ...(aviso ? { aviso } : {}) });
  const vacios = filtros.filter((f) => !f.valor).map((f) => `«${f.nombre}»`);
  if (vacios.length) return con([], `Elige ${vacios.join(' y ')} en los atributos: Mercado Libre lo pide para buscar tus guías de tallas.`);
  // Una categoria elegida fuera de las sugerencias llega sin dominio.
  const dominio = (categoria.dominio || await dominioDe(env, categoria.categoria_id)).replace(/^MLM-/, '');
  if (!dominio) return con([], 'Mercado Libre no dijo a qué tipo de producto pertenece esta categoría y sin eso no se pueden buscar tus guías de tallas. Toca «Volver a buscar guías» o elige otra categoría.');
  const paraQue = filtros.length ? ` con ${filtros.map((f) => `${f.nombre} «${f.valor}»`).join(' y ')}` : '';
  const crear = `créala una sola vez en Mercado Libre (Mi cuenta → Guía de tallas)${paraQue} y toca «Volver a buscar guías».`;
  try {
    const r = await mlFetch(env, '/catalog/charts/search', {
      method: 'POST',
      json: {
        site_id: 'MLM', seller_id: Number(vendedor), domain_id: dominio,
        ...(filtros.length ? { attributes: filtros.map((f) => ({ id: f.id, values: [{ name: f.valor }] })) } : {}),
      },
    });
    const lugar = (g: any) => (ORDEN_GUIA.indexOf(g.type) + 1) || 1;
    const halladas: any[] = (Array.isArray(r?.charts) ? r.charts : []).filter((g: any) => g?.id).sort((a: any, b: any) => lugar(a) - lugar(b));
    if (!halladas.length) {
      const sinGuia = `No tienes guía de tallas para esta categoría: ${crear}`;
      try {
        const plan = await planGuia(env, dominio, filtros, marca);
        return plan.vista ? { ...con([], sinGuia), nueva: plan.vista } : con([], `${sinGuia} La app no la puede crear porque Mercado Libre ${plan.falta}.`);
      } catch (error) {
        console.warn(JSON.stringify({ mensaje: 'ficha de guia de tallas no leida', dominio, error: String(error).slice(0, 200) }));
        return con([], sinGuia);
      }
    }
    // La busqueda puede traer las guias sin filas (asi vienen en la doc): esas se leen por separado.
    const sinFilas = halladas.filter((g) => !g.rows?.length).slice(0, LECTURAS_GUIA);
    const leidas = new Map(await Promise.all(sinFilas.map(async (g) =>
      [g.id, await mlFetch(env, `/catalog/charts/${encodeURIComponent(String(g.id))}`).catch(() => null)] as const)));
    const guias = halladas.map((g) => guiaDe(g, g.rows?.length ? g : leidas.get(g.id))).filter((g) => g.filas.length);
    return guias.length ? con(guias) : con([], 'Mercado Libre encontró tus guías de tallas pero no entregó sus tallas. Toca «Volver a buscar guías» en un momento.');
  } catch (error) {
    if (error instanceof ErrorML && error.codigo === 'domain_not_active') return null;
    if (error instanceof ErrorML && error.local) return con([], error.detalle);
    if (error instanceof ErrorML && error.status >= 400 && error.status < 500 && error.status !== 429) {
      return con([], `Mercado Libre no aceptó la búsqueda de guías${paraQue} en esta categoría (${error.detalle}). Revisa esos datos y la categoría; si están bien y no tienes la guía, ${crear}`);
    }
    return con([], 'Mercado Libre no contestó al buscar tus guías de tallas. Toca «Volver a buscar guías» en un momento.');
  }
}

/** POST /api/ml/guias {categoria_id, atributos}: busca otra vez las guias con lo que el dueno lleva elegido, sin rehacer la propuesta (#629). */
async function buscarGuias(env: Env, request: Request): Promise<Response> {
  const cuerpo = (await request.json().catch(() => null)) as { categoria_id?: unknown; atributos?: unknown } | null;
  const id = String(cuerpo?.categoria_id ?? '');
  if (!/^MLM\d+$/.test(id)) return json({ error: 'Categoría inválida.' }, 400);
  try {
    const attrs: any[] = await mlPublico(env, `/categories/${id}/attributes`);
    const guia = exigeGuia(attrs)
      ? await guiasDelVendedor(env, (await perfilML(env)).id, { categoria_id: id, dominio: '' }, filtrosDeGuia(attrs, cuerpo?.atributos), marcaDeGuia(cuerpo?.atributos)) : null;
    return json({ guia_tallas: guia });
  } catch (error) {
    return respuestaError(error, 'No se pudieron buscar tus guías de tallas.');
  }
}

/**
 * POST /api/ml/guias/crear {categoria_id, atributos} (#556): crea en ML la guia de la tabla fija. Antes vuelve a buscar:
 * si ya hay alguna, la devuelve y no crea otra. ponytail: dos pestañas a la vez podrian crear dos; no estorban al publicar.
 */
async function crearGuia(env: Env, request: Request): Promise<Response> {
  const cuerpo = (await request.json().catch(() => null)) as { categoria_id?: unknown; atributos?: unknown } | null;
  const id = String(cuerpo?.categoria_id ?? '');
  if (!/^MLM\d+$/.test(id)) return json({ error: 'Categoría inválida.' }, 400);
  try {
    const attrs: any[] = await mlPublico(env, `/categories/${id}/attributes`);
    if (!exigeGuia(attrs)) return json({ error: 'Esta categoría no usa guía de tallas.' }, 409);
    const filtros = filtrosDeGuia(attrs, cuerpo?.atributos);
    const marca = marcaDeGuia(cuerpo?.atributos);
    const dominio = (await dominioDe(env, id)).replace(/^MLM-/, '');
    const guia = await guiasDelVendedor(env, (await perfilML(env)).id, { categoria_id: id, dominio }, filtros, marca);
    if (guia?.guias.length) return json({ guia_tallas: guia });
    // Sin tabla que ofrecer (falta el genero, la busqueda fallo, ML pide un dato que no hay): no se crea nada.
    if (!guia?.nueva) return json({ error: guia?.aviso ?? 'Esta categoría no usa guía de tallas.' }, 409);
    const plan = await planGuia(env, dominio, filtros, marca);
    if (!plan.cuerpo) return json({ error: `La app no puede crear la guía porque Mercado Libre ${plan.falta}.` }, 409);
    const creada = guiaDe(await mlFetch(env, '/catalog/charts', { method: 'POST', json: plan.cuerpo }));
    return json({ guia_tallas: {
      requerida: true, filtros: guia.filtros, guias: creada.filas.length ? [creada] : [],
      ...(creada.filas.length ? {} : { aviso: 'La guía se creó pero Mercado Libre no entregó sus tallas. Toca «Volver a buscar guías» en un momento.' }),
    } }, 201);
  } catch (error) {
    return respuestaError(error, 'Mercado Libre no aceptó la guía de tallas.');
  }
}

/* ---------- catalogo (Issue #192) ---------- */

interface CandidatoCatalogo { id: string; nombre: string; foto: string; marca: string; catalogo_obligatorio: boolean }

/**
 * Productos del catalogo de ML que se parecen a la pieza: traen fotos y datos
 * oficiales. Solo lectura. Si ML lo niega, el motivo va en `error`.
 */
const candidatoDe = (x: any): CandidatoCatalogo => ({
  id: String(x.id), nombre: String(x.name ?? x.id),
  foto: String(x.pictures?.[0]?.secure_url ?? x.pictures?.[0]?.url ?? ''),
  marca: String((Array.isArray(x.attributes) ? x.attributes : []).find((a: any) => a.id === 'BRAND')?.value_name ?? ''),
  catalogo_obligatorio: x.settings?.listing_strategy === 'catalog_required',
});

/** Id de producto de catalogo en un texto: `MLM123` solo, o un enlace con `/p/MLM123`. */
export function idProductoML(texto: string): string {
  const t = texto.trim();
  const id = /^MLM\d+$/i.test(t) ? t : /\/p\/(MLM\d+)(?:[/?#]|$)/i.exec(t)?.[1] ?? '';
  return id.toUpperCase();
}

/**
 * Productos del catalogo de ML para la pieza: por texto, o uno solo si el texto
 * es su id o el enlace de su pagina (/p/MLM...). Solo lectura. Si ML lo niega,
 * el motivo va en `error`.
 */
async function candidatosCatalogo(env: Env, texto: string): Promise<{ candidatos: CandidatoCatalogo[]; consulta: string; error?: string }> {
  const id = idProductoML(texto);
  try {
    if (id) {
      const producto = await mlPublico(env, `/products/${id}`);
      if (producto?.status !== 'active') return { candidatos: [], consulta: texto, error: `El producto ${id} no está activo en el catálogo de Mercado Libre.` };
      return { candidatos: [candidatoDe(producto)], consulta: texto };
    }
    if (/mercadolibre\.com\.mx\/MLM-?\d+/i.test(texto)) {
      return { candidatos: [], consulta: texto, error: 'Ese enlace es de una publicación, no de un producto del catálogo: abre el producto y copia el enlace que tiene /p/MLM…' };
    }
    const r = await mlPublico(env, `/products/search?status=active&site_id=MLM&q=${encodeURIComponent(texto)}&limit=5`);
    const lista: any[] = Array.isArray(r?.results) ? r.results : [];
    return { candidatos: lista.slice(0, 5).map(candidatoDe), consulta: texto };
  } catch (error) {
    return { candidatos: [], consulta: texto, error: `Mercado Libre no dejó buscar en su catálogo (${error instanceof ErrorML ? `${error.status} ${error.detalle}` : String(error)}).` };
  }
}

/** El dominio de una categoria, con prefijo de sitio (`MLM-PANTS`); '' si ML no lo dice (GET /categories/:id es publico). */
async function dominioDe(env: Env, categoriaId: string): Promise<string> {
  const c = await mlPublico(env, `/categories/${categoriaId}`).catch(() => null);
  return String(c?.settings?.catalog_domain ?? '');
}

/** Si la categoria pertenece al dominio de catalogo del producto. */
async function categoriaEnDominio(env: Env, categoriaId: string, dominio: string): Promise<boolean> {
  const enCategoria = await dominioDe(env, categoriaId);
  return !!enCategoria && enCategoria === dominio;
}

/**
 * Si ML todavia puede vender la pieza: tiene articulo (activa, pausada o con error,
 * que se reactivan) o se esta publicando ahora. `cerrada`, `vendida` (sin existencia en
 * ML; solo la conciliacion la reactivaria, y ya no veria la pieza) y el error sin
 * articulo no cuentan. Borrar o fusionar la pieza antes la dejaria huerfana: la
 * conciliacion une con `productos` y ya no la veria.
 */
export async function publicacionViva(env: Env, productoId: string): Promise<boolean> {
  const fila = await env.DB.prepare(
    `select 1 as x from ml_publicaciones where producto_id = ? and estado not in ('cerrada', 'vendida')
       and (ml_item_id is not null or (estado = 'publicando' and actualizado_en >= ?))`,
  ).bind(productoId, new Date(Date.now() - 120_000).toISOString()).first();
  return !!fila;
}

async function yaPublicada(env: Env, id: string): Promise<boolean> {
  const previa = await leerPublicacion(env, id);
  return !!previa && !(previa.estado === 'cerrada' || (previa.estado === 'error' && !previa.ml_item_id));
}

const FALLAS_FOTO: Record<string, string> = {
  white_background: 'fondo no blanco', minimum_size: 'tamaño menor al mínimo',
  text_logo: 'texto o logo visible', watermark: 'marca de agua',
};

/**
 * Lo que falla la foto segun el diagnostico de ML (#564): [] si pasa (`action: 'empty'`), null si la
 * respuesta no se entiende. ponytail: la forma exacta de la respuesta no esta confirmada contra la
 * cuenta real (la doc agrupa por tipo de foto), por eso se busca cada `action` donde este anidado.
 */
export function fallasDeFoto(respuesta: unknown): string[] | null {
  const fallas = new Set<string>();
  let vistas = 0;
  const recorrer = (nodo: any): void => {
    if (!nodo || typeof nodo !== 'object') return;
    if (Array.isArray(nodo)) return nodo.forEach(recorrer);
    if (typeof nodo.action === 'string') {
      vistas++;
      if (nodo.action !== 'empty') {
        const detecciones: any[] = Array.isArray(nodo.detections) ? nodo.detections : [];
        for (const d of detecciones) fallas.add(FALLAS_FOTO[String(d?.name)] ?? String(d?.name ?? 'no cumple los requisitos'));
        if (!detecciones.length) fallas.add('no cumple los requisitos');
      }
      return;
    }
    Object.values(nodo).forEach(recorrer);
  };
  recorrer(respuesta);
  return vistas ? [...fallas] : null;
}

/** Aviso (o nada) sobre la foto que se va a subir. Nunca lanza ni bloquea: ML pide no detener el flujo si el diagnostico falla. */
async function avisoDiagnosticoFoto(env: Env, categoriaId: string, foto: ArrayBuffer): Promise<string | null> {
  try {
    const r = await mlFetch(env, '/moderations/pictures/diagnostic', {
      method: 'POST',
      json: { pictures: [{ id: 'pieza', base64: base64(foto) }], context: { category_id: categoriaId, picture_type: 'thumbnail' } },
    });
    const fallas = fallasDeFoto(r);
    if (fallas === null) return 'Mercado Libre contestó el diagnóstico de la foto en un formato que no se entendió; revísala a mano. Puedes publicar igual.';
    return fallas.length
      ? `La foto principal no pasa el diagnóstico de Mercado Libre (${fallas.join(', ')}) y la publicación puede perder exposición. Puedes publicar igual.`
      : null;
  } catch (error) {
    return `No se pudo revisar la foto con el diagnóstico de Mercado Libre (${error instanceof ErrorML ? error.detalle : String(error)}). Puedes publicar igual.`;
  }
}

/**
 * Avisos de duplicado (#568): ML da de baja la misma publicacion dos veces. Busca otras piezas con el mismo
 * nombre y marca que ya tengan articulo vivo en ML. Solo avisa; el dueno decide.
 * ponytail: coincidencia exacta (sin mayusculas ni espacios de mas); nombres parecidos no se detectan.
 */
async function avisosDuplicado(env: Env, p: Pieza): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `select m.ml_item_id, m.permalink, p.talla
     from ml_publicaciones m join productos p on p.id = m.producto_id
     where p.id <> ? and m.ml_item_id is not null and m.estado in ('activa', 'pausada', 'pausada_por_venta')
       and lower(trim(p.nombre)) = lower(trim(?)) and lower(trim(p.marca)) = lower(trim(?))
     order by m.publicado_en desc limit 3`,
  ).bind(p.id, p.nombre, p.marca).all<{ ml_item_id: string; permalink: string; talla: string | null }>();
  const talla = (p.talla ?? '').trim();
  return results.map((f) => {
    const otra = (f.talla ?? '').trim();
    const aviso = `Ya publicaste "${p.nombre}" (${f.ml_item_id}): súmale existencias ahí en vez de duplicar.${f.permalink ? ` ${f.permalink}` : ''}`;
    return p.categoria === 'ropa' && talla && otra && talla.toLowerCase() !== otra.toLowerCase()
      ? `${aviso} Si prefieres publicarla aparte (esta es talla ${talla}, la otra ${otra}), incluye la talla en el título para que no cuente como duplicado.`
      : aviso;
  });
}

/**
 * Fotos adicionales de la pieza (#589): R2 `extras/{id}/NN.jpg`, en orden de llave. Si hay, van primero en la
 * publicacion (la primera es la miniatura) y la foto propia al final. ML admite 12 por articulo.
 * ponytail: sin pantalla para administrarlas; se suben con wrangler. Interfaz cuando se usen seguido (#562).
 */
async function fotosExtra(env: Env, id: string): Promise<string[]> {
  const { objects } = await env.FOTOS.list({ prefix: `extras/${id}/`, limit: 11 });
  return objects.map((o) => o.key).sort();
}

/** Sube una imagen a Mercado Libre y devuelve su id. */
export async function subirFoto(env: Env, bytes: ArrayBuffer, tipo: string, signal?: AbortSignal): Promise<string> {
  const formulario = new FormData();
  formulario.append('file', new Blob([bytes], { type: tipo }), tipo === 'image/jpeg' ? 'pieza.jpg' : 'pieza');
  const subida = await mlFetch(env, '/pictures/items/upload', { method: 'POST', body: formulario, signal });
  if (!subida?.id) throw new ErrorML(502, 'sin_id', 'Mercado Libre no devolvió el identificador de la foto.');
  return String(subida.id);
}

async function preparar(env: Env, id: string, request: Request): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as { categoria_id?: unknown; consulta?: unknown; consulta_catalogo?: unknown; sin_ia?: unknown; atributos?: unknown } | null;
  const elegida = cuerpo?.categoria_id === undefined || cuerpo.categoria_id === '' ? '' : String(cuerpo.categoria_id);
  // Texto para pedir categorias; sin el, el nombre de la pieza.
  const buscada = typeof cuerpo?.consulta === 'string' ? cuerpo.consulta.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
  // Texto (o enlace/id del producto) para el catalogo; sin el, el mismo de categorias.
  const enCatalogo = typeof cuerpo?.consulta_catalogo === 'string' ? cuerpo.consulta_catalogo.trim().replace(/\s+/g, ' ').slice(0, 300) : '';
  if (elegida && !/^MLM\d+$/.test(elegida)) return json({ error: 'Categoría inválida.' }, 400);

  const hallada = await piezaPublicable(env, id);
  if (!hallada.ok) return json({ error: hallada.error }, hallada.status);
  const p = hallada.pieza;
  const usado = p.estado_fisico === 'danado';   // grado B: va como «Usado» (#561)
  if (await yaPublicada(env, id)) return json({ error: 'Esta pieza ya está publicada en Mercado Libre.' }, 409);

  try {
    const perfil = await perfilML(env);
    const { ml_pct, ml_tipo_publicacion, ml_descuento_referencia } = await config(env);
    const avisos: string[] = await avisosDuplicado(env, p);

    const quien = p.categoria === 'ropa' ? paraQuien(p.talla, p.para) : '';
    const titulo = tituloML(p.nombre, p.marca) || p.nombre;
    const automatica = consultaCategoria(titulo, quien);
    const consulta = buscada || automatica;
    // #558: si la busqueda llevo «niño» o «bebé», tambien se ofrecen las del titulo solo: la de antes no desaparece.
    const consultas = consulta === automatica && automatica !== titulo ? [automatica, titulo] : [consulta];
    const respuestas = await Promise.allSettled(consultas.map((q) => mlPublico(env, `/sites/MLM/domain_discovery/search?q=${encodeURIComponent(q)}&limit=4`)));
    const encontradas: any[] = respuestas.flatMap((r) => r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : []);
    const fallida = respuestas.find((r) => r.status === 'rejected');
    if (fallida && !encontradas.length) avisos.push(`No se pudieron pedir categorías a Mercado Libre (${fallida.reason instanceof ErrorML ? fallida.reason.detalle : String(fallida.reason)}).`);
    const sugerencias: Sugerencia[] = encontradas
      .filter((s, i) => encontradas.findIndex((x) => x.category_id === s.category_id) === i)
      .map((s) => ({ categoria_id: String(s.category_id), categoria_nombre: String(s.category_name ?? ''), dominio: String(s.domain_id ?? '') }));
    // «Pantalones» de adulto y de bebe se llaman igual y son del mismo dominio: se distinguen por su ruta.
    if (PALABRA_CATEGORIA[quien] || new Set(sugerencias.map((s) => s.categoria_nombre)).size < sugerencias.length) {
      await Promise.all(sugerencias.map(async (s) => {
        const c = await mlPublico(env, `/categories/${s.categoria_id}`).catch(() => null);
        const ruta = (Array.isArray(c?.path_from_root) ? c.path_from_root : []).slice(0, -1).map((x: any) => String(x?.name ?? '')).filter(Boolean).join(' › ');
        if (ruta) s.ruta = ruta;
      }));
    }
    const categoria = elegida
      ? sugerencias.find((s) => s.categoria_id === elegida) ?? { categoria_id: elegida, categoria_nombre: '', dominio: '' }
      : sugerencias[0];
    if (!categoria) avisos.push('Mercado Libre no sugirió ninguna categoría; búscala con otras palabras en «Buscar categoría».');

    const attrs: any[] = categoria ? await mlPublico(env, `/categories/${categoria.categoria_id}/attributes`) : [];

    // La foto se lee una vez: sirve para las medidas y para que la IA proponga atributos.
    const fotoR2 = await env.FOTOS.get(p.foto_key);
    const bytesFoto = fotoR2 ? await fotoR2.arrayBuffer() : null;
    // Medidas y diagnostico van sobre la miniatura: la primera adicional si la hay.
    let extras = await fotosExtra(env, p.id);
    if (extras.length === 0 && p.portada_estado === 'oficial' && bytesFoto) {
      const dim = dimensionesImagen(new Uint8Array(bytesFoto));
      if (dim && (dim.ancho < 500 || dim.alto < 500) && await mejorarFotoOficial(env, p.id, p.upc)) {
        extras = await fotosExtra(env, p.id);
      }
    }
    const miniaturaR2 = extras.length ? await env.FOTOS.get(extras[0]) : null;
    const bytesMiniatura = miniaturaR2 ? await miniaturaR2.arrayBuffer() : bytesFoto;

    // Atributos: lo que la pieza trae, y lo que falta lo propone el analisis de la foto (#555).
    // `sin_ia`: buscar en el catalogo no cambia la categoria; el formulario conserva lo propuesto.
    const datos: DatosPieza = { nombre: p.nombre, marca: p.marca.trim(), talla: p.talla?.trim() ?? '', upc: p.upc, quien };
    let atributos = atributosPedidos(attrs, datos);
    const porProponer = cuerpo?.sin_ia === true ? [] : atributos.filter(paraIA);
    if (porProponer.length) {
      let propuestos: Record<string, string> = {};
      let fallo = '';
      if (!bytesFoto) fallo = 'la foto no está en el almacén';
      else {
        try {
          // La IA solo ve la foto: a una prenda de menor no se le ofrecen los generos de adulto (#558).
          const cabe = (atributo: string, valor: string) => atributo !== 'GENDER' || !PALABRA_CATEGORIA[quien] || !GENEROS_ADULTO.includes(valor);
          propuestos = await sugerirAtributos(bytesFoto, env, { nombre: p.nombre, marca: datos.marca },
            porProponer.map((a) => ({ id: a.id, nombre: a.nombre, valores: a.valores.map((v: { nombre: string }) => v.nombre).filter((v: string) => cabe(a.id, v)) })));
        } catch (error) {
          fallo = 'la IA no respondió';
          console.warn(JSON.stringify({ mensaje: 'atributos con IA fallidos', id, error: String(error).slice(0, 200) }));
        }
      }
      atributos = atributosPedidos(attrs, datos, propuestos, fallo);
    }
    // La guia va despues de los atributos: ML la busca por genero (#629).
    const guia = categoria && exigeGuia(attrs)
      ? await guiasDelVendedor(env, perfil.id, categoria, filtrosDeGuia(attrs, cuerpo?.atributos, atributos), marcaDeGuia(cuerpo?.atributos, atributos)) : null;

    // Lo que no es ropa puede ir al catalogo con fotos oficiales; la ropa, con fotos propias. ML no admite usados en catalogo.
    const catalogo = p.categoria !== 'ropa' && !usado ? await candidatosCatalogo(env, enCatalogo || consulta) : null;

    // #871: con un producto de catalogo seguro (el unico candidato) el precio sale de la referencia de ML;
    // con varios, el cliente la pide al elegir uno (GET /api/ml/referencia). Sin referencia: la regla de `precioPropuesto` (#1254).
    const cfg = { ml_pct, ml_tipo_publicacion, ml_descuento_referencia };
    const respaldo = precioPropuesto(p, cfg);
    const unico = catalogo?.candidatos.length === 1 ? catalogo.candidatos[0].id : '';
    const referencia = unico ? await referenciaCatalogo(env, unico) : null;
    const precio = referencia ? precioPropuesto(p, cfg, referencia.centavos) : respaldo;
    if (!referencia) {
      avisos.push(catalogo && catalogo.candidatos.length > 1
        ? `Elige el producto del catálogo para tomar su precio de referencia; mientras, el precio sale ${origenSinReferencia(p, cfg)}.`
        : `Mercado Libre no dio precio de referencia; el precio sale ${origenSinReferencia(p, cfg)}. Revísalo con «Ver precios».`);
    }
    const conDescuento = referencia?.centavos ?? (usado ? 0 : p.precio_lista);
    if (p.precio > 0 && precio === PRECIO_MINIMO
        && Math.round(conDescuento ? (conDescuento * (100 - ml_descuento_referencia)) / 100 : (p.precio * (100 + ml_pct)) / 100) < PRECIO_MINIMO) {
      avisos.push('El precio queda por debajo del mínimo de Mercado Libre ($35); se subió a $35.');
    }
    if (p.precio > 0 && precio < p.precio) avisos.push(`El precio propuesto (${pesosTexto(precio)}) queda por debajo del de tienda (${pesosTexto(p.precio)}).`);
    if (usado) {
      avisos.push('Grado B: se publica como «Usado», una sola pieza, sin catálogo y con su defecto al inicio de la descripción. En la tienda no cambia nada.');
      avisos.push('En usados el neto cambia: Mercado Libre no retiene impuestos (con tu RFC registrado), pero el envío te cuesta más. Desde $299 no publica ese costo: el neto de abajo usa el de $199 a $298.99, sin confirmar.');
    }
    const netoEstimado = estimarNetoML(precio, { categoria: p.categoria, tipoPublicacion: ml_tipo_publicacion, usado });
    const alertasPrecio: string[] = [];
    const precioSinBanda = usado ? precio : esquivarBandaMuerta(precio);   // la banda muerta sale de la tabla de envío de nuevos
    if (precioSinBanda !== precio) {
      alertasPrecio.push(`El precio ${pesosTexto(precio)} cae en banda muerta de envío ($299–$318 o $499–$508); conviene subir a ${pesosTexto(precioSinBanda)}.`);
    }
    if (p.precio > 0 && netoEstimado.neto < Math.round(p.precio * 0.6)) {
      alertasPrecio.push(`Con este precio el neto estimado sería ${pesosTexto(netoEstimado.neto)}, menor al 60 % de tienda (${pesosTexto(Math.round(p.precio * 0.6))}).`);
    }
    const precioMercadoLista = p.precio_lista > 0 && !usado   // el de lista es de una pieza nueva
      ? precioTradicionalReal(
          { precioTienda: p.precio, precioLista: p.precio_lista, categoria: p.categoria },
          { ml_pct, ml_tipo_publicacion, ml_descuento_referencia },
        ).precio
      : null;
    if (!p.marca.trim()) avisos.push('La pieza no tiene marca: casi todas las categorías de ropa la piden.');
    else if (MARCAS_RESTRINGIDAS.includes(p.marca.trim().toLowerCase())) {
      avisos.push(`${p.marca} es una marca restringida en México: solo la venden tiendas oficiales o vendedores acreditados; Mercado Libre puede rechazar o dar de baja la publicación.`);
    }
    const medidas = bytesMiniatura ? dimensionesJpeg(new Uint8Array(bytesMiniatura)) : null;
    if (medidas && (medidas.ancho < 500 || medidas.alto < 500)) {
      avisos.push(`La foto mide ${medidas.ancho} x ${medidas.alto} px; Mercado Libre pide mínimo 500 x 500.`);
    }
    // El diagnostico pide la categoria y la foto que publicar() sube; solo avisa.
    if (categoria && bytesMiniatura) {
      const aviso = await avisoDiagnosticoFoto(env, categoria.categoria_id, bytesMiniatura);
      if (aviso) avisos.push(aviso);
    }

    return json({
      producto: productoDe(p),
      propuesta: {
        titulo: tituloML(p.nombre, p.marca),
        usa_family_name: perfil.usaFamilyName,
        categoria_id: categoria?.categoria_id ?? null,
        categoria_nombre: categoria?.categoria_nombre ?? null,
        dominio: categoria?.dominio ?? null,
        sugerencias,
        consulta,
        catalogo,
        precio_ml: precio,
        precio_respaldo: respaldo,
        precio_referencia: referencia?.centavos ?? null,
        producto_referencia: referencia ? unico : null,
        origen_referencia: referencia?.origen ?? null,
        descuento_referencia: ml_descuento_referencia,
        tipo_publicacion: ml_tipo_publicacion,
        neto_estimado: netoEstimado,
        precio_mercado_lista: precioMercadoLista,
        alertas_precio: alertasPrecio,
        // La categoria dice que no aplica a usados (`used_hidden`, p. ej. el GTIN).
        atributos: usado ? atributos.filter((a) => !attrs.find((x) => x.id === a.id)?.tags?.used_hidden) : atributos,
        // Lo que la pantalla necesita para pedir el defecto y recalcular el neto mientras se escribe el precio.
        usado: usado ? { envio: envioUsadoML(pesoPorCategoria(p.categoria)) } : null,
        guia_tallas: guia,
        avisos,
        fotos_extra: extras.length,
      },
    });
  } catch (error) {
    return respuestaError(error, 'No se pudo preparar la publicación.');
  }
}

/* ---------- precio de referencia (#871) ---------- */

/**
 * GET /api/ml/referencia?producto=MLM...&pieza=<id>: la referencia de ML para el producto de catalogo que
 * eligio el dueno y el precio que saldria. Sin referencia: respaldo y `aviso`.
 */
async function referenciaDeProducto(env: Env, url: URL): Promise<Response> {
  const producto = url.searchParams.get('producto') ?? '';
  const id = url.searchParams.get('pieza') ?? '';
  if (!/^MLM\d+$/.test(producto)) return json({ error: 'Producto de catálogo inválido.' }, 400);
  if (!ID_PIEZA.test(id)) return json({ error: 'La pieza no existe.' }, 404);
  const fila = await env.DB.prepare('select precio, coalesce(precio_lista, 0) as precio_lista, categoria, estado_fisico from productos where id = ?')
    .bind(id).first<PiezaConPrecio>();
  if (!fila) return json({ error: 'La pieza no existe.' }, 404);
  const cfg = await config(env);
  const respaldo = precioPropuesto(fila, cfg);
  const ref = await referenciaCatalogo(env, producto);
  const propuesto = ref ? precioPropuesto(fila, cfg, ref.centavos) : respaldo;
  return json({
    producto, referencia: ref?.centavos ?? null, origen: ref?.origen ?? null, descuento: cfg.ml_descuento_referencia,
    precio_propuesto: propuesto, precio_respaldo: respaldo,
    aviso: ref ? (fila.precio > 0 && propuesto < fila.precio ? `El precio propuesto (${pesosTexto(propuesto)}) queda por debajo del de tienda (${pesosTexto(fila.precio)}).` : null)
      : `Mercado Libre no dio precio de referencia de ese producto; el precio sale ${origenSinReferencia(fila, cfg)}. Revísalo con «Ver precios».`,
  });
}

const ESTADOS_PRECIO = ['activa', 'pausada'];

/**
 * GET /api/ml/precio-referencia/:pieza: lo que ML recomienda para una publicacion
 * (GET /suggestions/items/{id}/details -> suggested_price.amount, lowest_price.amount, current_price.amount, applicable_suggestion).
 * Solo lectura: aplicar el precio es otra accion.
 */
async function precioReferenciaPublicacion(env: Env, id: string): Promise<Response> {
  if (!ID_PIEZA.test(id)) return json({ error: 'La pieza no existe.' }, 404);
  const pub = await leerPublicacion(env, id);
  if (!pub?.ml_item_id) return json({ error: 'Esta pieza no está publicada en Mercado Libre.' }, 404);
  const { ml_descuento_referencia } = await config(env);
  const sin = (mensaje: string) => json({ item_id: pub.ml_item_id, referencia: null, propuesto: null, precio_actual: pub.precio_ml, descuento: ml_descuento_referencia, mensaje });
  try {
    const d = await mlFetch(env, `/suggestions/items/${pub.ml_item_id}/details`);
    const referencia = centavos(d?.suggested_price?.amount);
    if (!referencia) return sin('Mercado Libre no tiene precio de referencia para esta publicación.');
    return json({
      item_id: pub.ml_item_id, referencia, minimo: centavos(d?.lowest_price?.amount),
      aplicable: d?.applicable_suggestion !== false, estado_ml: String(d?.status ?? ''),
      precio_actual: centavos(d?.current_price?.amount) ?? pub.precio_ml,
      descuento: ml_descuento_referencia, propuesto: precioDesdeReferencia(referencia, ml_descuento_referencia), mensaje: null,
    });
  } catch (error) {
    if (error instanceof ErrorML && !error.local && (error.status === 404 || error.status === 403)) {
      return sin(error.status === 404
        ? 'Mercado Libre no tiene precio de referencia para esta publicación.'
        : 'Mercado Libre no dejó consultar la referencia de esta publicación (403). Compara con «Ver precios».');
    }
    return respuestaError(error, 'No se pudo consultar el precio de referencia.');
  }
}

/** POST /api/ml/precio/:pieza {precio_ml}: cambia el precio de la publicacion en ML (PUT /items/{id}). Una publicacion, a peticion. */
async function aplicarPrecio(env: Env, id: string, request: Request): Promise<Response> {
  if (!ID_PIEZA.test(id)) return json({ error: 'La pieza no existe.' }, 404);
  const cuerpo = (await request.json().catch(() => ({}))) as { precio_ml?: unknown } | null;
  const precio = Number(cuerpo?.precio_ml);
  if (!Number.isInteger(precio) || precio < PRECIO_MINIMO || precio > 10_000_000) {
    return json({ error: 'El precio debe ser de al menos $35 (en centavos, entero).' }, 400);
  }
  const pub = await leerPublicacion(env, id);
  if (!pub?.ml_item_id) return json({ error: 'Esta pieza no está publicada en Mercado Libre.' }, 404);
  if (!ESTADOS_PRECIO.includes(pub.estado)) return json({ error: `No se puede cambiar el precio de una publicación en estado «${pub.estado}».` }, 409);
  try {
    await mlFetch(env, `/items/${pub.ml_item_id}`, { method: 'PUT', json: { price: precio / 100 } });
  } catch (error) {
    return respuestaError(error, 'Mercado Libre no dejó cambiar el precio.');
  }
  await env.DB.prepare(`update ml_publicaciones set precio_ml = ?, ultimo_error = '', actualizado_en = ? where producto_id = ?`)
    .bind(precio, new Date().toISOString(), id).run();
  return json({ publicacion: await leerPublicacion(env, id) });
}

/* ---------- publicar, pausar, reactivar ---------- */

const sinEmojis = (texto: string) => texto.replace(/[<>]/g, '').replace(/[\p{Extended_Pictographic}️]/gu, '');

// Letra de ropa de adulto -> como se dice en Mexico (la letra US es la misma).
const TALLA_MX: Record<string, string> = {
  XXS: 'extra extra chica', XS: 'extra chica', S: 'chica', M: 'mediana', L: 'grande', XL: 'extra grande', XXL: 'doble extra grande', '3XL': 'triple extra grande',
};

/**
 * Descripcion por defecto (#565): solo lo que la ficha tecnica no dice y evita reclamos (talla US y MX,
 * estado, origen, que incluye). Texto plano con \n, sin contacto, enlaces ni precios. Solo usa lo que la pieza
 * trae: sin talla no hay lineas de talla. ponytail: no hay medidas ni descripcion de la ficha IA guardadas en
 * D1; cuando existan, se agregan aqui.
 */
export function descripcionPorDefecto(p: { nombre: string; marca: string; categoria: string; talla: string | null; estado_fisico?: string;
  descripcion?: string; descripcion_estado?: string | null }): string {
  const talla = p.talla?.trim() ?? '';
  const us = talla && p.categoria === 'ropa' ? tallaUs(talla) : '';   // '' si no es calzado
  const lineasTalla = !talla || p.categoria !== 'ropa' ? []
    : us ? [`Talla MX: ${talla.replace(/^Niño /, '')} cm`, `Talla US: ${us.replace(/US /g, '').replace(/ H\b/g, ' hombre').replace(/ M\b/g, ' mujer').replace(/ · /g, ' / ')}`]
    : TALLA_MX[talla] ? [`Talla US: ${talla}`, `Talla MX: ${talla} (${TALLA_MX[talla]})`]
    : [`Talla: ${talla.replace(' / ', ' (talla ')}${talla.includes(' / ') ? ')' : ''}`];   // niño: «Niño 6 años (talla S)»
  return sinEmojis([
    // #723: la descripción aprobada va primero; un borrador no llega a Mercado Libre.
    (p.descripcion_estado === 'ia' || p.descripcion_estado === 'persona') && p.descripcion,
    p.nombre, p.marca && `Marca: ${p.marca}`, ...lineasTalla,
    p.estado_fisico !== 'danado' && 'Condición: nuevo.', 'Mercancía americana, pieza única.', 'Incluye solo lo que se ve en las fotos.',
  ].filter(Boolean).join('\n'))
    .replace(/\S*(?:https?:\/\/|www\.|@)\S*/gi, '')   // un enlace o correo en el nombre no llega a ML
    .replace(/[ \t]+\n/g, '\n').trim();
}

async function publicar(env: Env, id: string, request: Request): Promise<Response> {
  const cuerpo = (await request.json().catch(() => null)) as Record<string, any> | null;
  const titulo = String(cuerpo?.titulo ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const categoriaId = String(cuerpo?.categoria_id ?? '');
  const precio = Number(cuerpo?.precio_ml);
  if (!titulo) return json({ error: 'Falta el título.' }, 400);
  if (!/^MLM\d+$/.test(categoriaId)) return json({ error: 'Categoría inválida.' }, 400);
  if (!Number.isInteger(precio) || precio < PRECIO_MINIMO || precio > 10_000_000) {
    return json({ error: 'El precio debe ser de al menos $35 (en centavos, entero).' }, 400);
  }
  const pedidos: any[] = Array.isArray(cuerpo?.atributos) ? cuerpo!.atributos : [];
  const atributos = pedidos
    .filter((a) => a && /^[A-Z0-9_]{2,40}$/.test(String(a.id)) && !ATRIBUTOS_PROPIOS.has(String(a.id)))
    .map((a) => ({
      id: String(a.id),
      ...(a.value_id ? { value_id: String(a.value_id) } : {}),
      ...(a.value_name !== undefined && a.value_name !== null ? { value_name: String(a.value_name).slice(0, 255) } : {}),
    }))
    .filter((a) => a.value_id || a.value_name)
    .slice(0, 60);
  const fila = cuerpo?.guia_fila_id === undefined || cuerpo.guia_fila_id === null ? '' : String(cuerpo.guia_fila_id);
  if (fila && !/^[\w-]+:[\w-]+$/.test(fila)) return json({ error: 'Fila de la guía de tallas inválida.' }, 400);
  // #192: con producto de catalogo, ML pone fotos y ficha tecnica oficiales.
  const catalogoId = cuerpo?.catalogo_id ? String(cuerpo.catalogo_id) : '';
  if (catalogoId && !/^MLM\d+$/.test(catalogoId)) return json({ error: 'Producto de catálogo inválido.' }, 400);

  const hallada = await piezaPublicable(env, id);
  if (!hallada.ok) return json({ error: hallada.error }, hallada.status);
  const p = hallada.pieza;
  // #561: el grado B va como «Usado», fuera del catalogo y con su defecto escrito por una persona (D1 no lo guarda).
  const usado = p.estado_fisico === 'danado';
  const defecto = sinEmojis(String(cuerpo?.defecto ?? '')).replace(/\s+/g, ' ').trim().slice(0, 500);
  if (usado && defecto.length < 5) return json({ error: 'Describe el estado real de la pieza (qué uso o defecto tiene): se publica como «Usado».' }, 400);
  if (usado && catalogoId) return json({ error: 'Una pieza usada no entra al catálogo de Mercado Libre: publícala con sus propias fotos.' }, 400);
  if (usado && /(^|\s)(usad|dañad|nuev|seminuev)[oa]s?(\s|$)/i.test(titulo)) {
    return json({ error: 'Quita del título la condición («usado», «nuevo», «dañado»): va en la ficha y Mercado Libre modera los títulos que la mencionan.' }, 400);
  }

  // Reclamar la pieza: dos clics no publican dos veces. Un intento que se quedo a
  // medias (publicando hace mas de 2 min) y uno sin articulo en ML pueden repetirse.
  const ahora = new Date().toISOString();
  const { meta } = await env.DB.prepare(
    `insert into ml_publicaciones (producto_id, estado, actualizado_en, usada) values (?, 'publicando', ?, ?)
     on conflict (producto_id) do update set estado = 'publicando', ml_item_id = null, ultimo_error = '', actualizado_en = excluded.actualizado_en, usada = excluded.usada
     where (ml_publicaciones.estado = 'error' and ml_publicaciones.ml_item_id is null)
        or ml_publicaciones.estado = 'cerrada'
        or (ml_publicaciones.estado = 'publicando' and ml_publicaciones.actualizado_en < ?)`,
  ).bind(id, ahora, usado ? 1 : 0, new Date(Date.now() - 120_000).toISOString()).run();
  if (!meta.changes) return json({ error: 'Esta pieza ya está publicada (o se está publicando).' }, 409);

  let itemId = '';
  try {
    const perfil = await perfilML(env);
    const { ml_tipo_publicacion } = await config(env);
    let categoria = categoriaId;
    let pictures: { id: string }[] = [];
    let portada: { bytes: ArrayBuffer; id: string } | null = null;
    if (catalogoId) {
      // La busqueda ya lo mostro; aqui se confirma que sigue activo y se toma una
      // categoria de su dominio (ML rechaza con 417 si no coinciden).
      const producto = await mlPublico(env, `/products/${catalogoId}`);
      if (producto?.status !== 'active') throw errorLocal(409, 'catalogo_inactivo', 'Ese producto del catálogo ya no está activo en Mercado Libre.');
      const dominio = String(producto?.domain_id ?? '');
      if (dominio && !(await categoriaEnDominio(env, categoria, dominio))) {
        const halladas: any[] = await mlPublico(env, `/sites/MLM/domain_discovery/search?q=${encodeURIComponent(String(producto?.name ?? titulo))}&limit=8`).catch(() => []);
        const delDominio = (Array.isArray(halladas) ? halladas : []).find((s) => s.domain_id === dominio);
        if (delDominio) categoria = String(delDominio.category_id);
      }
    } else {
      const extras = await fotosExtra(env, p.id);
      const origFoto = extras.length ? await env.FOTOS.get(p.foto_key) : null;
      const origBuf = origFoto ? await origFoto.arrayBuffer() : null;
      const origDim = origBuf ? dimensionesImagen(new Uint8Array(origBuf)) : null;
      const origChica = Boolean(origDim && (origDim.ancho < 500 || origDim.alto < 500));
      const llaves = extras.length && origChica ? extras : [...extras, p.foto_key];
      for (const llave of llaves) {
        let bytes: ArrayBuffer;
        let tipo: string;
        if (llave === p.foto_key && origFoto && origBuf) {
          bytes = origBuf;
          tipo = origFoto.httpMetadata?.contentType || 'image/jpeg';
        } else {
          const foto = await env.FOTOS.get(llave);
          if (!foto) throw errorLocal(409, 'sin_foto', 'La foto de la pieza no está en el almacén.');
          bytes = await foto.arrayBuffer();
          tipo = foto.httpMetadata?.contentType || 'image/jpeg';
        }
        const subida = await subirFoto(env, bytes, tipo);
        pictures.push({ id: subida });
        if (llave === llavePortada(p.id)) portada = { bytes, id: subida };
      }
    }

    const attrsCategoria: any[] = await mlPublico(env, `/categories/${categoria}/attributes`).catch(() => []);
    const propios = [
      // `condition` esta por desaparecer a favor de este atributo; se mandan los dos.
      ...(attrsCategoria.some((a) => a.id === 'ITEM_CONDITION') && CONDICION_ML[p.estado_fisico]
        ? [{ id: 'ITEM_CONDITION', value_id: CONDICION_ML[p.estado_fisico] }] : []),
      ...(fila ? [{ id: 'SIZE_GRID_ID', value_name: fila.split(':')[0] }, { id: 'SIZE_GRID_ROW_ID', value_name: fila }] : []),
    ];
    const creado = await mlFetch(env, '/items', {
      method: 'POST',
      json: {
        ...(perfil.usaFamilyName ? { family_name: titulo } : { title: titulo }),
        category_id: categoria,
        price: precio / 100,
        currency_id: 'MXN',
        available_quantity: cantidadML(p.estado_fisico, p.stock),
        buying_mode: 'buy_it_now',
        condition: usado ? 'used' : 'new',
        listing_type_id: ml_tipo_publicacion,
        pictures,
        // En catalogo la ficha tecnica es la del producto: solo va la condicion.
        attributes: catalogoId ? propios : [...atributos, ...propios],
        shipping: { mode: 'me2', local_pick_up: false, free_shipping: false },
        ...(catalogoId ? { catalog_product_id: catalogoId, catalog_listing: true } : {}),
      },
    });
    itemId = String(creado?.id ?? '');
    if (!itemId) throw errorLocal(502, 'sin_id', 'Mercado Libre no devolvió el identificador del artículo.');

    // La descripcion va despues de crear el articulo; si falla, el articulo ya existe y se avisa.
    // En catalogo la pone ML.
    let ultimoError = '';
    let estadoML = String(creado?.status ?? 'active');
    if (!catalogoId) {
      const descripcion = (usado ? `Condición: usado. ${defecto}\n\n` : '')
        + (sinEmojis(String(cuerpo?.descripcion ?? '')).trim() || descripcionPorDefecto(p));
      try {
        await mlFetch(env, `/items/${itemId}/description`, { method: 'POST', json: { plain_text: descripcion.slice(0, 50_000) } });
      } catch (error) {
        ultimoError = `Descripción: ${error instanceof ErrorML ? error.detalle : String(error)}`;
        // Una usada no se queda a la venta sin su defecto a la vista: se pausa hasta que alguien lo escriba en ML.
        if (usado && estadoML === 'active') {
          await mlFetch(env, `/items/${itemId}`, { method: 'PUT', json: { status: 'paused' } }).then(() => {
            estadoML = 'paused';
            ultimoError = `Quedó pausada porque no se guardó la descripción con su defecto; escríbela en Mercado Libre y reactívala. ${ultimoError}`;
          }).catch(() => undefined);
        }
      }
    }

    const estado = estadoML === 'active' ? 'activa' : estadoML === 'paused' ? 'pausada' : estadoML === 'closed' ? 'cerrada' : 'error';
    if (estado === 'error') ultimoError = `Mercado Libre dejó el artículo en «${estadoML}» (${creado?.sub_status ?? ''}). Revísalo en su sitio.`;
    try {
      await env.DB.prepare(
        `update ml_publicaciones set ml_item_id = ?, estado = ?, precio_ml = ?, categoria_id = ?, permalink = ?,
                ultimo_error = ?, publicado_en = ?, actualizado_en = ? where producto_id = ?`,
      ).bind(itemId, estado, precio, categoria, String(creado?.permalink ?? ''), ultimoError, ahora, new Date().toISOString(), id).run();
    } catch (error) {
      // Sin su fila el articulo quedaria vivo y sin dueno: se cierra antes de fallar.
      await mlFetch(env, `/items/${itemId}`, { method: 'PUT', json: { status: 'closed' } }).catch(() => undefined);
      itemId = '';
      throw error;
    }
    if (portada) await anotarPortadaDeOrigen(env, id, itemId, portada, ahora);
    // Si la tienda vendio la pieza mientras ML la creaba, la venta no la vio (aun no tenia
    // articulo que pausar): se concilia aqui para no dejarla activa con existencias de mas.
    await conciliarSeguro(env, { productoIds: [id] });
    return json({ publicacion: await leerPublicacion(env, id) }, 201);
  } catch (error) {
    if (!itemId) {
      const texto = error instanceof ErrorML ? error.detalle : String(error);
      await env.DB.prepare(`update ml_publicaciones set estado = 'error', ml_item_id = null, ultimo_error = ?, actualizado_en = ? where producto_id = ?`)
        .bind(texto.slice(0, 500), new Date().toISOString(), id).run();
    }
    return respuestaError(error, 'Mercado Libre rechazó la publicación.');
  }
}

async function cambiarEstado(env: Env, id: string, accion: 'pausar' | 'reactivar'): Promise<Response> {
  if (!ID_PIEZA.test(id)) return json({ error: 'La pieza no existe.' }, 404);
  const pub = await leerPublicacion(env, id);
  if (!pub?.ml_item_id) return json({ error: 'Esta pieza no está publicada en Mercado Libre.' }, 404);
  const pieza = await env.DB.prepare(`select stock, existencia_confirmada_en, estado_fisico,
    (select usada from ml_publicaciones where producto_id = productos.id) as usada from productos where id = ?`)
    .bind(id).first<{ stock: number; existencia_confirmada_en: string | null; estado_fisico: string; usada: number | null }>();
  const validos = accion === 'pausar' ? ['activa'] : ['pausada', 'pausada_por_venta', 'vendida'];
  if (!validos.includes(pub.estado)) return json({ error: `No se puede ${accion} una publicación en estado «${pub.estado}».` }, 409);
  // #733: la caducada (D) nunca se vuelve a ofrecer.
  if (accion === 'reactivar' && pieza?.estado_fisico === 'caducado') return json({ error: 'La pieza está caducada (grado D): no se reactiva en Mercado Libre.' }, 409);
  if (accion === 'reactivar' && pieza && nuevaDeGradoB(pieza)) return json({ error: AVISO_PAUSADA_B }, 409);
  if (accion === 'reactivar' && !((pieza?.stock ?? 0) > 0)) return json({ error: 'La pieza no tiene existencias.' }, 409);
  const piso = accion === 'reactivar' ? faltaPiso(pieza!.stock, pieza!.existencia_confirmada_en, 'reactivarla') : null;
  if (piso) return json({ error: piso }, 409);
  try {
    await mlFetch(env, `/items/${pub.ml_item_id}`, {
      method: 'PUT',
      json: accion === 'pausar' ? { status: 'paused' } : { status: 'active', available_quantity: cantidadML(pieza!.estado_fisico, pieza!.stock) },
    });
  } catch (error) {
    return respuestaError(error, `Mercado Libre no dejó ${accion} la publicación.`);
  }
  await env.DB.prepare(`update ml_publicaciones set estado = ?, ultimo_error = '', actualizado_en = ? where producto_id = ?`)
    .bind(accion === 'pausar' ? 'pausada' : 'activa', new Date().toISOString(), id).run();
  return json({ publicacion: await leerPublicacion(env, id) });
}

/* ---------- existencias: D1 manda ---------- */

interface Filtro { productoIds?: string[]; itemIds?: string[] }

interface ArticuloML { id: string; status: string; available_quantity?: number; sub_status?: unknown; tags?: unknown }
const CAMPOS_ARTICULO = ['id', 'status', 'available_quantity', 'sub_status', 'tags'];

/** El articulo solo si vino completo: sin `id` o `status` no se puede decidir nada con el (conciliar lo salta). */
const articuloDe = (cuerpo: any): ArticuloML | null => cuerpo?.id && typeof cuerpo.status === 'string' ? cuerpo : null;

/**
 * Lee hasta 20 articulos de la cuenta (#1116). ML retiro `/items?ids=` (403 «Resource deprecated») y lo cambio por `/items/bulk?ids=`,
 * con los campos pedidos como `body.<campo>`. Su respuesta se conoce por terceros: `[{ body }]` o `[{ id, status_code, body }]`, y `{}` o
 * `{ id, status_code: 404, error }` si no lo halla. Lo que no venga completo se lee uno por uno con `/items/{id}`; un articulo
 * que ML no deja leer se salta sin frenar a los demas. La falta de sesion, el limite de peticiones (429) y los 5xx si se lanzan.
 */
async function leerArticulos(env: Env, ids: string[]): Promise<Map<string, ArticuloML>> {
  const leidos = new Map<string, ArticuloML>();
  const seLanza = (error: unknown) => !(error instanceof ErrorML) || error.local || error.status === 401 || error.status === 429 || error.status >= 500;
  try {
    const respuesta = await mlFetch(env, `/items/bulk?ids=${ids.join(',')}&attributes=${CAMPOS_ARTICULO.map((c) => `body.${c}`).join(',')}`);
    for (const r of Array.isArray(respuesta) ? respuesta : []) {
      const articulo = (r?.status_code ?? 200) === 200 ? articuloDe(r?.body) : null;
      if (articulo) leidos.set(String(articulo.id), articulo);
    }
  } catch (error) {
    if (seLanza(error)) throw error;
    console.error(JSON.stringify({ mensaje: 'lectura por lote de ML fallida; se lee uno por uno', error: String(error).slice(0, 200) }));
  }
  let ilegibles = 0;
  for (const id of ids) {
    if (leidos.has(id)) continue;
    try {
      const articulo = articuloDe(await mlFetch(env, `/items/${id}?attributes=${CAMPOS_ARTICULO.join(',')}`));
      if (articulo) leidos.set(id, articulo); else ilegibles++;
    } catch (error) {
      if (seLanza(error)) throw error;
      ilegibles++;
    }
  }
  if (ilegibles) console.warn(JSON.stringify({ mensaje: 'articulos de ML que no se pudieron leer', cuantos: ilegibles }));
  return leidos;
}

/**
 * Deja cada articulo de ML como D1 dice (D1 es el maestro): sin existencias se
 * pausa, con existencias se reactiva, y la cantidad se iguala. Tambien copia
 * hacia aqui lo que el dueno hizo a mano en ML (pausar, reactivar) y lo que ML
 * decidio (cerrar). Una pausa manual NO se reactiva sola.
 */
export async function conciliarPublicaciones(env: Env, filtro: Filtro = {}): Promise<void> {
  await surtirVentasML(env);   // #1262: antes de leer existencias, lo que ya se vendió y llegó no se ofrece otra vez
  const unidos = (ids: string[]) => ids.map(() => '?').join(',');
  const condiciones = [`m.ml_item_id is not null`, `m.estado in ('activa', 'pausada', 'pausada_por_venta', 'vendida', 'error')`];
  const valores: string[] = [];
  if (filtro.productoIds) { condiciones.push(`m.producto_id in (${unidos(filtro.productoIds)})`); valores.push(...filtro.productoIds); }
  if (filtro.itemIds) { condiciones.push(`m.ml_item_id in (${unidos(filtro.itemIds)})`); valores.push(...filtro.itemIds); }
  if ((filtro.productoIds && !filtro.productoIds.length) || (filtro.itemIds && !filtro.itemIds.length)) return;
  const { results: filas } = await env.DB.prepare(
    `select m.producto_id, m.ml_item_id, m.estado, m.sub_status, m.tags, m.usada, m.ultimo_error, p.stock, p.existencia_confirmada_en, p.estado_fisico
     from ml_publicaciones m join productos p on p.id = m.producto_id where ${condiciones.join(' and ')}`,
  ).bind(...valores).all<{ producto_id: string; ml_item_id: string; estado: string; sub_status: string | null; tags: string | null; usada: number; ultimo_error: string; stock: number; existencia_confirmada_en: string | null; estado_fisico: string }>();
  if (filas.length === 0) return;   // nada publicado: ni siquiera se pide token

  const poner = (productoId: string, estado: string, error = '') => env.DB.prepare(
    `update ml_publicaciones set estado = ?, ultimo_error = ?, actualizado_en = ? where producto_id = ?`,
  ).bind(estado, error, new Date().toISOString(), productoId).run();

  for (let desde = 0; desde < filas.length; desde += 20) {
    const lote = filas.slice(desde, desde + 20);
    const enML = await leerArticulos(env, lote.map((f) => f.ml_item_id));
    for (const f of lote) {
      const ml = enML.get(f.ml_item_id);
      if (!ml) continue;
      const poner_ml = (cambios: Record<string, unknown>) => mlFetch(env, `/items/${f.ml_item_id}`, { method: 'PUT', json: cambios });
      const piso = faltaPiso(f.stock, f.existencia_confirmada_en, 'reactivarla');
      try {
        // #637: lo que ML dice del articulo (en revision, miniatura mala...) explica las visitas bajas. Solo si ML lo trae: nunca se borra.
        const sub = Array.isArray(ml.sub_status) ? ml.sub_status.map(String).join(',') : null;
        const etiquetas = Array.isArray(ml.tags) ? JSON.stringify(ml.tags.map(String)) : null;
        if ((sub !== null && sub !== (f.sub_status ?? '')) || (etiquetas !== null && etiquetas !== (f.tags ?? ''))) {
          await env.DB.prepare('update ml_publicaciones set sub_status = coalesce(?, sub_status), tags = coalesce(?, tags) where producto_id = ?')
            .bind(sub, etiquetas, f.producto_id).run();
        }
        if (ml.status === 'closed') {
          // Con existencias ya no esta vendida (la orden se cancelo): una usada se cierra al venderse y no revive, asi que se vuelve a publicar (#561).
          if (f.estado !== 'vendida' || f.stock > 0) await poner(f.producto_id, 'cerrada');
        } else if (f.estado_fisico === 'caducado') {
          // #733: la D nunca se ofrece ni se reactiva sola; si ML la tenía activa (o el dueño la reactivó allá), se pausa.
          if (ml.status === 'active') await poner_ml({ status: 'paused' });
          if (f.estado !== 'pausada' && f.estado !== 'vendida') await poner(f.producto_id, 'pausada', 'Pieza caducada (grado D): no se reactiva.');
        } else if (nuevaDeGradoB(f)) {
          // #1266: publicada como «nuevo» y ya es grado B: se pausa (también si alguien la reactiva allá). No se vuelve a publicar sola.
          // D1 guarda la intención (grado y `usada`): si ML falla, la siguiente corrida reintenta.
          if (ml.status === 'active') await poner_ml({ status: 'paused' });
          if (!(f.estado === 'vendida' && f.stock <= 0) && !(f.estado === 'pausada' && f.ultimo_error === AVISO_PAUSADA_B)) {
            await poner(f.producto_id, 'pausada', AVISO_PAUSADA_B);
          }
        } else if (f.stock <= 0) {
          if (f.estado === 'activa' || f.estado === 'error') {
            if (ml.status === 'active') await poner_ml({ status: 'paused' });
            await poner(f.producto_id, 'pausada_por_venta');
          } else if (ml.status === 'active') {
            // #1161: pausada, pausada_por_venta o vendida, sin pieza, y alguien la reactivo en ML: se pausa allá
            // (si no, se vende sin pieza). Queda pausada_por_venta para que vuelva sola con existencias; vendida se queda.
            await poner_ml({ status: 'paused' });
            if (f.estado === 'pausada') await poner(f.producto_id, 'pausada_por_venta');
          }
        } else if ((f.estado === 'pausada_por_venta' || f.estado === 'vendida') && piso) {
          // #727: con menos de 3 y sin confirmacion en piso no se reactiva sola (p. ej. al cancelarse la orden); queda pausada y avisa.
          if (ml.status === 'active') await poner_ml({ status: 'paused' });
          await poner(f.producto_id, 'pausada', piso);
        } else if (f.estado === 'pausada_por_venta' || f.estado === 'vendida') {
          await poner_ml({ status: 'active', available_quantity: cantidadML(f.estado_fisico, f.stock) });
          await poner(f.producto_id, 'activa');
        } else if (f.estado === 'activa') {
          if (ml.status === 'paused') await poner(f.producto_id, 'pausada');   // la pauso gerencia en ML
          // Solo baja: ML descuenta al crear la orden y D1 hasta que se paga, subirla ofreceria otra vez la pieza vendida.
          // Subir la cantidad tras un resurtido de varias piezas se hace a mano en ML.
          else if ((ml.available_quantity ?? 0) > f.stock) await poner_ml({ available_quantity: f.stock });
        } else if ((f.estado === 'pausada' || f.estado === 'error') && ml.status === 'active') {
          await poner(f.producto_id, 'activa');                                // la reactivo gerencia en ML
        }
      } catch (error) {
        await env.DB.prepare('update ml_publicaciones set ultimo_error = ? where producto_id = ?')
          .bind(((nuevaDeGradoB(f) ? 'Pasó a grado B y no se pudo pausar; se reintenta sola. ' : '')
            + (error instanceof ErrorML ? error.detalle : String(error))).slice(0, 500), f.producto_id).run();
      }
    }
  }
}

/** Para colgarla de ctx.waitUntil: nunca lanza. */
export async function conciliarSeguro(env: Env, filtro: Filtro = {}): Promise<void> {
  try { await conciliarPublicaciones(env, filtro); }
  catch (error) { console.error(JSON.stringify({ mensaje: 'conciliacion con ML', error: String(error) })); }
}

/** Subestados de `ready_to_ship` en los que el paquete sigue en la tienda. Lista cerrada: uno desconocido cuenta como que ya salió. */
const SIN_SALIR = new Set(['', 'ready_to_print', 'printed', 'invoice_pending', 'regenerating', 'waiting_for_label_generation']);

/**
 * #1262: ¿Mercado Libre dice claro que el paquete de esta orden no ha salido? Ante cualquier duda (sin envío, falla la consulta, estado
 * desconocido, cancelado sin historial) responde que no, y la existencia espera a que alguien confirme.
 */
async function paqueteNoHaSalido(env: Env, orden: any): Promise<boolean> {
  const envio = String(orden?.shipping?.id ?? '');
  if (!envio) return false;
  try {
    const e = await mlFetch(env, `/shipments/${encodeURIComponent(envio)}`);
    const historia = e?.status_history;
    if (historia?.date_shipped || historia?.date_delivered) return false;
    if (e?.status === 'pending' || e?.status === 'handling') return true;
    if (e?.status === 'ready_to_ship') return SIN_SALIR.has(String(e?.substatus ?? ''));
    return e?.status === 'cancelled' && !!historia;
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'envio de ML sin leer', error: String(error).slice(0, 200) }));
    return false;
  }
}

/**
 * Una orden de ML. `paid` descuenta en D1 (una sola vez por orden y articulo);
 * `cancelled` devuelve lo que se habia descontado solo si el paquete no ha salido y nadie lo aparto; si no, queda
 * `regreso = 'pendiente'` hasta que alguien confirme que volvio (#1262). Lo demas no mueve existencias.
 * Devuelve los productos tocados.
 */
export async function procesarOrden(env: Env, orden: any): Promise<string[]> {
  const cuenta = await leerCuenta(env);
  if (!conectada(cuenta)) return [];
  const vendedor = String(orden?.seller?.id ?? '');
  if (vendedor && vendedor !== cuenta.ml_user_id) return [];
  const pagada = orden?.status === 'paid';
  if (!pagada && orden?.status !== 'cancelled') return [];
  const ordenId = String(orden?.id ?? '');
  if (!ordenId) return [];

  const tocados: string[] = [];
  let enTienda: boolean | undefined;   // #1262: se pregunta una vez por orden, y solo si hay algo descontado que cancelar
  for (const linea of Array.isArray(orden.order_items) ? orden.order_items : []) {
    const itemId = String(linea?.item?.id ?? '');
    const cantidad = Math.max(1, Math.floor(Number(linea?.quantity)) || 1);
    const pub = await env.DB.prepare('select producto_id from ml_publicaciones where ml_item_id = ?').bind(itemId).first<{ producto_id: string }>();
    if (!pub) continue;
    tocados.push(pub.producto_id);
    const ahora = new Date().toISOString();
    const llave = [ordenId, itemId];
    if (pagada) {
      await env.DB.prepare(
        `insert or ignore into ml_ventas (order_id, ml_item_id, producto_id, cantidad, estado, recibido_en) values (?, ?, ?, ?, 'recibida', ?)`,
      ).bind(ordenId, itemId, pub.producto_id, cantidad, ahora).run();
      // Todo en un batch y con la guarda `estado = 'recibida'`: reprocesar la misma
      // orden (notificacion repetida, conciliacion) no descuenta dos veces, y un
      // proceso que murio a medias se termina solo al volver a verla.
      const hechos = await env.DB.batch([
        env.DB.prepare(
          `update ml_ventas set
             conflicto = (select stock < ml_ventas.cantidad from productos where id = ml_ventas.producto_id),
             descontado = (select max(0, min(stock, ml_ventas.cantidad)) from productos where id = ml_ventas.producto_id)
           where order_id = ? and ml_item_id = ? and estado = 'recibida'`,
        ).bind(...llave),
        env.DB.prepare(
          `update productos set stock = stock - (select descontado from ml_ventas where order_id = ? and ml_item_id = ?),
                  actualizado_en = ?
           where id = ? and exists (select 1 from ml_ventas where order_id = ? and ml_item_id = ? and estado = 'recibida')`,
        ).bind(...llave, ahora, pub.producto_id, ...llave),
        env.DB.prepare(`update ml_ventas set estado = 'descontada' where order_id = ? and ml_item_id = ? and estado = 'recibida'`).bind(...llave),
        env.DB.prepare(
          `update ml_publicaciones set estado = 'vendida', actualizado_en = ?
           where producto_id = ? and estado in ('activa', 'pausada', 'pausada_por_venta')
             and (select stock from productos where id = ml_publicaciones.producto_id) <= 0`,
        ).bind(ahora, pub.producto_id),
      ]);
      // La orden pasa de 'recibida' a 'descontada' una sola vez: un solo correo por venta.
      if (hechos[2].meta.changes) await avisarVenta(env, ordenId, itemId, Number(linea?.unit_price));
    } else {
      const descontada = await env.DB.prepare(
        `select 1 as x from ml_ventas where order_id = ? and ml_item_id = ? and estado = 'descontada' and descontado > 0`,
      ).bind(...llave).first();
      if (descontada) enTienda ??= await paqueteNoHaSalido(env, orden);   // antes del batch: sin transaccion abierta sobre HTTP
      await env.DB.batch([
        // #1262: con el paquete posiblemente fuera (o ya apartado) la existencia no vuelve sola. Va primero: lo que quede
        // 'descontada' despues de esto es lo que si regresa de inmediato.
        env.DB.prepare(
          `update ml_ventas set estado = 'cancelada', regreso = 'pendiente', atendida_en = ''
           where order_id = ? and ml_item_id = ? and estado = 'descontada' and descontado > 0 and (? = 0 or (conflicto = 0 and atendida_por <> ''))`,
        ).bind(...llave, enTienda ? 1 : 0),
        env.DB.prepare(
          `update productos set stock = stock + (select descontado from ml_ventas where order_id = ? and ml_item_id = ? and estado = 'descontada'),
                  actualizado_en = ?
           where id = ? and exists (select 1 from ml_ventas where order_id = ? and ml_item_id = ? and estado = 'descontada')`,
        ).bind(...llave, ahora, pub.producto_id, ...llave),
        // Issue #429: si ya la habian sacado del piso, vuelve a /avisos para regresarla. En conflicto
        // se pidio cancelar en ML, no sacarla: esa cancelacion es la esperada y no vuelve.
        // 'recibida' (murio antes del batch de pago) nunca desconto: solo se cierra, para que
        // /avisos no la siga pidiendo empacar.
        // #1161: atendida_por se conserva: dice si alguien la habia apartado (hay que regresarla) o no (no hay nada que hacer).
        env.DB.prepare(
          `update ml_ventas set estado = 'cancelada',
             atendida_en = case when conflicto then atendida_en else '' end
           where order_id = ? and ml_item_id = ? and estado in ('recibida', 'descontada')`,
        ).bind(...llave),
      ]);
    }
  }
  // Precio real, comision y envio (#621): despues del batch y sin transaccion abierta. Si falla, la venta ya quedo igual.
  if (pagada && tocados.length) await guardarPrecios(env, orden);
  return tocados;
}

/* ---------- precio real, comision y envio de cada venta (Issue #621) ---------- */

/** Pesos de ML a centavos enteros; null si no es un monto valido (negativo, texto, NaN). */
export function centavos(pesos: unknown): number | null {
  const n = typeof pesos === 'number' ? pesos : typeof pesos === 'string' && pesos.trim() !== '' ? Number(pesos) : NaN;
  return Number.isFinite(n) && n >= 0 && n < 1e7 ? Math.round(n * 100) : null;
}

/**
 * Lo que la tienda paga de envio por un shipment: la suma de senders[].cost de GET /shipments/{id}/costs.
 * Lanza si ML no contesta o no trae `senders` (no se supone 0: 0 solo es 0 si ML lo dice).
 */
async function envioDelVendedor(env: Env, envioId: string): Promise<number> {
  const costos = await mlFetch(env, `/shipments/${encodeURIComponent(envioId)}/costs`);
  const senders = costos?.senders;
  if (!Array.isArray(senders) || senders.length === 0) throw errorLocal(502, 'sin_costo_envio', 'ML no trajo el costo de envio.');
  let total = 0;
  for (const s of senders) {
    const c = centavos(s?.cost);
    if (c === null) throw errorLocal(502, 'sin_costo_envio', 'ML trajo un costo de envio invalido.');
    total += c;
  }
  return total;
}

/**
 * Llena precio_unitario, comision_unitaria y envio_vendedor de las filas de ml_ventas de una orden pagada, con lo
 * que dice la propia orden (unit_price, sale_fee) y el shipment. Solo llena lo que esta en NULL, asi que repetirla no
 * cambia nada. Nunca lanza ni toca existencias: si ML falla, queda NULL y el relleno del cron lo reintenta.
 * Devuelve true si la orden quedo completa.
 */
export async function guardarPrecios(env: Env, orden: any): Promise<boolean> {
  try {
    const ordenId = String(orden?.id ?? '');
    const { results: filas } = await env.DB.prepare(
      'select ml_item_id, precio_unitario, envio_vendedor from ml_ventas where order_id = ?',
    ).bind(ordenId).all<{ ml_item_id: string; precio_unitario: number | null; envio_vendedor: number | null }>();
    if (!ordenId || orden?.status !== 'paid' || filas.length === 0) return false;
    const ahora = new Date().toISOString();

    // Precio y comision por pieza, tal cual vienen en la orden.
    const lineas = new Map<string, { precio: number; comision: number | null }>();
    for (const l of Array.isArray(orden.order_items) ? orden.order_items : []) {
      const precio = centavos(l?.unit_price);
      if (precio === null || precio === 0 || (l?.currency_id && l.currency_id !== 'MXN')) continue;
      lineas.set(String(l?.item?.id ?? ''), { precio, comision: centavos(l?.sale_fee) });
    }
    const propias = filas.filter((f) => lineas.has(f.ml_item_id));
    if (propias.length === 0) return false;
    if (propias.every((f) => f.precio_unitario !== null && f.envio_vendedor !== null)) return true;   // ya completa: no escribe ni llama a ML
    await env.DB.batch(propias.map((f) => env.DB.prepare(
      `update ml_ventas set precio_unitario = coalesce(precio_unitario, ?), comision_unitaria = coalesce(comision_unitaria, ?),
         precio_leido_en = coalesce(precio_leido_en, ?)
       where order_id = ? and ml_item_id = ?`,
    ).bind(lineas.get(f.ml_item_id)!.precio, lineas.get(f.ml_item_id)!.comision, ahora, ordenId, f.ml_item_id)));

    // Envio: del shipment, completo en la primera fila de la orden y 0 en las demas. Sin shipment no hay envio que pagar.
    const pendientes = propias.filter((f) => f.envio_vendedor === null);
    if (pendientes.length === 0) return true;
    const envioId = String(orden?.shipping?.id ?? '');
    const envio = envioId ? await envioDelVendedor(env, envioId) : 0;
    const primera = String(orden.order_items.find((l: any) => pendientes.some((f) => f.ml_item_id === String(l?.item?.id ?? '')))?.item?.id ?? '');
    await env.DB.batch(pendientes.map((f) => env.DB.prepare(
      'update ml_ventas set envio_vendedor = ? where order_id = ? and ml_item_id = ? and envio_vendedor is null',
    ).bind(f.ml_item_id === primera ? envio : 0, ordenId, f.ml_item_id)));
    return true;
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'precio real de la orden ML', orden: String(orden?.id ?? ''), error: String(error) }));
    return false;
  }
}

const LOTE_PRECIOS = 10;       // ordenes por corrida del cron
const MAX_INTENTOS_PRECIO = 8; // lecturas fallidas antes de dejar de insistir

/**
 * Relleno acotado (Issue #621): ordenes pagadas sin precio o sin envio, las mas recientes primero y las menos
 * intentadas antes. Cada una se vuelve a pedir a ML (/orders/{id}); si sigue incompleta, suma un intento.
 */
export async function rellenarPrecios(env: Env): Promise<number> {
  const { results } = await env.DB.prepare(
    `select order_id from ml_ventas where estado != 'cancelada' and precio_intentos < ?
       and (precio_unitario is null or envio_vendedor is null)
     group by order_id order by min(precio_intentos), max(recibido_en) desc limit ?`,
  ).bind(MAX_INTENTOS_PRECIO, LOTE_PRECIOS).all<{ order_id: string }>();
  let completas = 0;
  for (const { order_id } of results) {
    let completa = false;
    try { completa = await guardarPrecios(env, await mlFetch(env, `/orders/${encodeURIComponent(order_id)}`)); }
    catch (error) { console.error(JSON.stringify({ mensaje: 'relleno de precio ML', orden: order_id, error: String(error) })); }
    if (completa) completas++;
    else await env.DB.prepare('update ml_ventas set precio_intentos = precio_intentos + 1 where order_id = ? and (precio_unitario is null or envio_vendedor is null)').bind(order_id).run();
  }
  return completas;
}

/* ---------- visitas (#637) ---------- */

// Solo lee de ML: guarda las visitas de los ultimos 7 dias de cada publicacion, una vez al dia, para fijar reglas de precio con datos.
// ML rechazaba `/items/visits?date_from=...` (400 «unknown date format», #901): se lee la ventana de tiempo, que no lleva fechas.
const DIAS_VISITAS = 7;
const LLAMADAS_VISITAS = 20;      // tope por corrida del cron (una publicacion por llamada): ~95 publicaciones terminan en 5 corridas (~1 h) con ~1,3 llamadas/min, muy lejos de cualquier limite de ML
const REINTENTO_VISITAS_MS = 3_600_000;   // una publicacion sin lectura buena hoy se reintenta como pronto 1 h despues de su ultimo intento

/** Las etiquetas (`tags`) de una publicacion como arreglo; vacio si no hay o no se leen. */
const tagsDe = (texto: unknown): string[] => {
  try { const t = JSON.parse(String(texto ?? '[]')); return Array.isArray(t) ? t.map(String) : []; } catch { return []; }
};

/**
 * Visitas de una publicacion en la respuesta de `/items/{id}/visits/time_window?last=${DIAS_VISITAS}&unit=day`: `{item_id, total_visits, results: [...]}`.
 * Contrato NO CONFIRMADO con la doc oficial de ML (no se pudo leer, 403). Lo que no se reconoce devuelve null (nunca se inventa un 0);
 * si trae `item_id` y no es el pedido, tambien.
 */
export function parsearVisitas(cuerpo: unknown, id: string): number | null {
  const c = cuerpo as { item_id?: unknown; total_visits?: unknown } | null;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  if (c.item_id !== undefined && String(c.item_id) !== id) return null;
  return Number.isInteger(c.total_visits) && (c.total_visits as number) >= 0 ? (c.total_visits as number) : null;
}

const llavesDe = (cuerpo: unknown) => cuerpo && typeof cuerpo === 'object' ? Object.keys(cuerpo).slice(0, 12) : typeof cuerpo;

/**
 * Cron (dentro de `sincronizar`): una lectura buena por publicacion y dia de tienda. Se piden (una por llamada) las publicaciones
 * sin lectura buena hoy cuyo ultimo intento tiene mas de 1 h, las de intento mas viejo primero: asi una que ML no contesta se
 * reintenta cada hora como maximo y, al quedar al final de la fila, no tapa a las demas (ni se repite cada 15 min). Las marcadas
 * como intentadas hoy sin lectura (el 400 de fechas, #901) se retoman en cuanto se despliega. `visitas_7d` y `visitas_actualizado_en`
 * solo cambian con una lectura buena. Un fallo de una publicacion no toca las demas ni lo ya guardado y deja su fila en
 * `config.ml_visitas_ultimo_aviso` (#895). 429, 5xx o un fallo de red detienen la corrida sin marcar nada: se reintenta en la
 * siguiente. Nunca lanza. Devuelve cuantas se guardaron.
 */
export async function actualizarVisitas(env: Env, ahora = Date.now()): Promise<number> {
  // Además del log (que los agentes no pueden leer), deja la última anomalía en `config` (#895): una sola fila, sin cabeceras ni URL.
  // Escribirla nunca lanza ni detiene la corrida.
  const avisar = async (mensaje: string, datos: Record<string, unknown>, texto?: string) => {
    console.warn(JSON.stringify({ mensaje: `visitas ML: ${mensaje}`, ...datos }));
    try {
      await env.DB.prepare("insert into config (clave, valor) values ('ml_visitas_ultimo_aviso', ?) on conflict (clave) do update set valor = excluded.valor")
        .bind(JSON.stringify({ en: new Date().toISOString(), mensaje, status: datos.status ?? null, id: datos.id ?? null,
          llaves: datos.llaves ?? null, cuerpo: texto?.slice(0, 300) ?? null })).run();
    } catch (error) { console.error(JSON.stringify({ mensaje: 'visitas ML: no se pudo guardar el último aviso', error: String(error).slice(0, 200) })); }
  };
  try {
    // ponytail: la tienda vive en UTC-6 todo el año (como hoyTienda); si cambiara el huso, ajustar aqui tambien.
    const inicioHoy = `${hoyTienda(ahora)}T06:00:00.000Z`;
    const { results } = await env.DB.prepare(
      `select ml_item_id from ml_publicaciones
       where ml_item_id is not null and estado in ('activa', 'pausada', 'pausada_por_venta')
         and (visitas_actualizado_en is null or visitas_actualizado_en < ?) and visitas_intento_en < ?
       order by visitas_intento_en, ml_item_id limit ?`,
    ).bind(inicioHoy, new Date(ahora - REINTENTO_VISITAS_MS).toISOString(), LLAMADAS_VISITAS).all<{ ml_item_id: string }>();

    const marca = new Date(ahora).toISOString();
    let guardadas = 0;
    for (const { ml_item_id: id } of results) {
      let respuesta: Response;
      try { respuesta = await mlCrudo(env, `/items/${encodeURIComponent(id)}/visits/time_window?last=${DIAS_VISITAS}&unit=day`); }
      catch (error) { await avisar('sin conexión con ML, se detiene la corrida', { error: String(error).slice(0, 200) }); break; }
      const texto = await respuesta.text();
      let cuerpo: unknown = null;
      try { cuerpo = texto ? JSON.parse(texto) : null; } catch { /* no era JSON */ }
      if (respuesta.status === 429 || respuesta.status >= 500) { await avisar('ML pide esperar, se detiene la corrida', { status: respuesta.status, id, llaves: llavesDe(cuerpo) }, texto); break; }
      const visitas = respuesta.ok ? parsearVisitas(cuerpo, id) : null;
      if (visitas === null) {
        await avisar(respuesta.ok ? 'respuesta no reconocida' : 'ML rechazó la consulta', { status: respuesta.status, id, llaves: llavesDe(cuerpo) }, texto);
        await env.DB.prepare('update ml_publicaciones set visitas_intento_en = ? where ml_item_id = ?').bind(marca, id).run();
      } else {
        await env.DB.prepare('update ml_publicaciones set visitas_7d = ?, visitas_actualizado_en = ?, visitas_intento_en = ? where ml_item_id = ?').bind(visitas, marca, marca, id).run();
        guardadas++;
      }
    }
    return guardadas;
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'visitas ML fallidas', error: String(error).slice(0, 200) }));
    return 0;
  }
}

/**
 * Correo a los duenos por cada articulo vendido en ML (Issue #427). Sin existencias
 * en D1 (se vendio en tienda en la misma ventana) el asunto lo dice: hay que cancelar en ML.
 * Las existencias ya se descontaron: un correo que falla solo queda en el log.
 */
async function avisarVenta(env: Env, ordenId: string, itemId: string, precio: number): Promise<void> {
  try {
    const v = await env.DB.prepare(
      `select p.nombre, p.codigo, v.cantidad, v.conflicto, v.producto_id from ml_ventas v join productos p on p.id = v.producto_id
       where v.order_id = ? and v.ml_item_id = ?`,
    ).bind(ordenId, itemId).first<{ nombre: string; codigo: string; cantidad: number; conflicto: number; producto_id: string }>();
    if (!v) return;
    const otras = v.conflicto ? (await otrasTiendas(env, v.producto_id)).map((o) => o.nombre).join(', ') : '';   // #1262
    // #1161: quien empaca es la caja de Soledad; push a sus dispositivos con avisos activos (los dueños ya tienen el correo).
    await pushATienda(env, TIENDA_CENTRAL,
      `${v.conflicto ? '¡Sin existencias! ' : ''}Vendido en Mercado Libre: ${v.codigo}`,
      otras ? `${v.nombre}: no hay en Soledad, hay en ${otras}. Pídela en Avisos.`
        : v.conflicto ? `${v.nombre}: ya no había en tienda. Cancela la venta en Mercado Libre.` : `${v.nombre}: sácala del piso y empácala.`,
      { ruta: '/avisos?ver=hacer', gerencia: false })
      .catch((error) => console.error(JSON.stringify({ mensaje: 'push de venta ML fallido', orden: ordenId, error: String(error) })));
    await correoADuenos(env,
      `${v.conflicto ? '¡Sin existencias! ' : ''}Vendido en Mercado Libre: ${v.codigo} ${v.nombre}`,
      [
        `${v.cantidad} × ${v.nombre} (${v.codigo})${precio > 0 ? ` a $${precio.toFixed(2)}` : ''}.`,
        otras ? `Soledad ya no la tiene, pero hay en ${otras}: pídela en Avisos antes de cancelar la venta.`
          : v.conflicto
          ? 'D1 ya no tenía existencias: probablemente se vendió en tienda. Cancela la venta en Mercado Libre.'
          : 'Sácala del piso y empácala para el envío.',
        `Venta en ML: https://www.mercadolibre.com.mx/ventas/${ordenId}/detalle`,
        ...(env.ML_REDIRECT_URI ? [`Márcala atendida en ${new URL(env.ML_REDIRECT_URI).origin}/avisos`] : []),
      ].join('\n'));
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso de venta ML fallido', orden: ordenId, error: String(error) }));
  }
}

/* ---------- centro de avisos (Issue #429) ---------- */

/* ---------- pedidos con problema (Issue #1262) ---------- */

/** Las sucursales que tienen la pieza. */
async function otrasTiendas(env: Env, productoId: string) {
  const { results } = await env.DB.prepare('select tienda, unidades from existencia_tienda where producto_id = ? and unidades > 0 order by tienda')
    .bind(productoId).all<{ tienda: string; unidades: number }>();
  return results.map((f) => ({ tienda: f.tienda, nombre: nombreTienda(f.tienda), unidades: f.unidades }));
}

/** El traspaso hacia Soledad que sigue abierto (pedido o en camino) de una pieza. */
async function traspasoAbierto(env: Env, productoId: string) {
  const t = await env.DB.prepare(`select t.origen from traspasos t left join bultos b on b.id = t.bulto_id
    where t.producto_id = ? and t.destino = ? and (t.estado = 'pedida' or (t.estado = 'mandada' and b.estado = 'cerrado')) limit 1`)
    .bind(productoId, TIENDA_CENTRAL).first<{ origen: string }>();
  return t ? { origen_nombre: nombreTienda(t.origen) } : null;
}

/**
 * La pieza que llego por traspaso despues de una venta sin existencia queda para ese envio: sale de Soledad y el conflicto se quita.
 * Corre antes de conciliar con ML, para que la publicacion no la vuelva a ofrecer. Solo ventas que nadie ha atendido (quien ya cancelo en
 * ML marco «Ya la cancelé»). Repetirla no descuenta dos veces.
 */
async function surtirVentasML(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    `select v.order_id, v.ml_item_id, v.producto_id from ml_ventas v
     where v.conflicto = 1 and v.estado = 'descontada' and v.atendida_en = ''
       and exists (select 1 from traspasos t join bultos b on b.id = t.bulto_id
         where t.producto_id = v.producto_id and t.destino = ? and t.estado = 'mandada' and b.estado = 'recibido' and b.recibido_en >= v.recibido_en)
     order by v.recibido_en`,
  ).bind(TIENDA_CENTRAL).all<{ order_id: string; ml_item_id: string; producto_id: string }>();
  for (const v of results) {
    await env.DB.batch([
      env.DB.prepare(
        `update productos set stock = stock - (select cantidad - descontado from ml_ventas where order_id = ?1 and ml_item_id = ?2), actualizado_en = ?3
         where id = ?4 and stock >= (select cantidad - descontado from ml_ventas
           where order_id = ?1 and ml_item_id = ?2 and conflicto = 1 and estado = 'descontada' and atendida_en = '')`,
      ).bind(v.order_id, v.ml_item_id, new Date().toISOString(), v.producto_id),
      env.DB.prepare('update ml_ventas set descontado = cantidad, conflicto = 0 where order_id = ? and ml_item_id = ? and changes() = 1')
        .bind(v.order_id, v.ml_item_id),
    ]);
  }
}

/**
 * El paquete volvió: la unidad regresa a Soledad, queda el renglón 'regreso_ml' en `conteo_ajustes` y la venta, cancelada y confirmada.
 * Lo pendiente lo confirma quien atiende Soledad; una venta que sigue pagada (devolución que ML no canceló) solo la registra gerencia.
 * Las tres sentencias van encadenadas y con la venta como condición: repetirla no suma otra vez.
 */
export async function regresarVentaML(env: Env, ctx: ExecutionContext, orden: string, item: string, correo: string, gerencia: boolean): Promise<Response> {
  const v = await env.DB.prepare('select estado, regreso, descontado, producto_id from ml_ventas where order_id = ? and ml_item_id = ?')
    .bind(orden, item).first<{ estado: string; regreso: string; descontado: number; producto_id: string }>();
  if (!v) return json({ error: 'Esa venta no existe.' }, 404);
  const pendiente = v.regreso === 'pendiente';
  if (!pendiente && !(v.estado === 'descontada' && v.descontado > 0)) return json({ error: 'Esa venta ya no espera ningún paquete. Recarga la lista.' }, 409);
  if (!pendiente && !gerencia) return json({ error: 'Solo gerencia registra la devolución de una venta que sigue pagada.' }, 403);
  const ahora = new Date().toISOString();
  try {
    const hechos = await env.DB.batch([
      env.DB.prepare(
        `insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en, tienda)
         select 'ml:' || m.order_id || ':' || m.ml_item_id, p.id, coalesce(p.codigo, ''), p.nombre, 'regreso_ml', m.descontado, p.stock, p.stock + m.descontado, ?, ?, ?
         from ml_ventas m join productos p on p.id = m.producto_id
         where m.order_id = ? and m.ml_item_id = ? and m.descontado > 0 and ${gerencia ? "(m.regreso = 'pendiente' or m.estado = 'descontada')" : "m.regreso = 'pendiente'"}`,
      ).bind(correo, ahora, TIENDA_CENTRAL, orden, item),
      env.DB.prepare(`update productos set stock = stock + (select descontado from ml_ventas where order_id = ? and ml_item_id = ?), actualizado_en = ?
        where id = ? and changes() = 1`).bind(orden, item, ahora, v.producto_id),
      env.DB.prepare(`update ml_ventas set estado = 'cancelada', regreso = 'confirmado', regreso_en = ?, regreso_por = ?, atendida_en = ?
        where order_id = ? and ml_item_id = ? and changes() = 1`).bind(ahora, correo, ahora, orden, item),
    ]);
    if (!hechos[2].meta.changes) return json({ error: 'No se registró: recarga la lista. Si la pieza ya no está en Inventario, avisa a gerencia.' }, 409);
  } catch (error) {
    if (!/pieza sin existencia contable/.test(String(error))) throw error;
    return json({ error: 'Esa pieza se descartó y ya no cuenta existencia. Avisa a gerencia.' }, 409);
  }
  ctx.waitUntil(conciliarSeguro(env, { productoIds: [v.producto_id] }));
  return json({ ok: true });
}

/** Las ventas de ML que nadie ha atendido, la mas vieja primero. Lo ve la caja. */
export async function avisosPendientes(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `select v.order_id, v.ml_item_id, v.producto_id, v.cantidad, v.estado, v.conflicto, v.recibido_en, v.atendida_por, v.regreso, p.codigo, p.nombre
     from ml_ventas v left join productos p on p.id = v.producto_id
     where v.atendida_en = '' order by v.recibido_en, v.order_id, v.ml_item_id`,
  ).all<Record<string, any>>();
  // #1262: sin pieza en Soledad, de qué tienda se puede pedir o si ya se pidió.
  const surtir = new Map<string, { otras: Awaited<ReturnType<typeof otrasTiendas>>; pedida: Awaited<ReturnType<typeof traspasoAbierto>> }>();
  for (const f of results) if (f.conflicto && f.estado === 'descontada')
    surtir.set(f.producto_id, { otras: await otrasTiendas(env, f.producto_id), pedida: await traspasoAbierto(env, f.producto_id) });
  return json({
    ventas_ml: results.map((f) => ({
      regreso: f.regreso, ...(f.conflicto && f.estado === 'descontada' ? surtir.get(f.producto_id) : {}),
      order_id: f.order_id, ml_item_id: f.ml_item_id, producto_id: f.producto_id,
      codigo: f.codigo ?? '', nombre: f.nombre ?? '', cantidad: f.cantidad,
      estado: f.estado, conflicto: !!f.conflicto, recibido_en: f.recibido_en,
      // #1161: cancelada despues de que alguien la marco «Ya la aparté»: hay que regresarla al piso.
      apartada: f.estado === 'cancelada' && !!f.atendida_por,
    })),
  });
}

/** Marca una venta como atendida, con quien y cuando. Solo una vez: dos cajas a la vez, gana una. */
export async function atenderVentaML(env: Env, orden: string, item: string, correo: string): Promise<Response> {
  const r = await env.DB.prepare(
    // #1262: la que espera el paquete solo se cierra confirmando que volvió (regresarVentaML).
    `update ml_ventas set atendida_en = ?, atendida_por = ? where order_id = ? and ml_item_id = ? and atendida_en = '' and regreso <> 'pendiente'`,
  ).bind(new Date().toISOString(), correo, orden, item).run();
  return r.meta.changes ? json({ ok: true }) : json({ error: 'Alguien más ya la atendió. Recarga la lista.' }, 409);
}

/* ---------- preguntas de compradores (Issue #566) ---------- */

const MAX_RESPUESTA = 2000;   // tope de ML para una respuesta

/**
 * Guarda lo que ML dice de una pregunta. Idempotente: la notificacion repetida o el cron solo actualizan el estado, y el aviso sale una vez.
 * De quien pregunta no se guarda nada (ML puede mandar nombre, telefono o correo). Una que llega ya contestada no se guarda.
 */
async function guardarPregunta(env: Env, vendedor: string, q: any): Promise<void> {
  const id = String(q?.id ?? '');
  const estado = String(q?.status ?? '').slice(0, 40);
  if (!/^\d+$/.test(id) || !estado || String(q?.seller_id ?? '') !== vendedor) return;
  const fecha = (v: unknown) => { const d = new Date(String(v ?? '')); return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString(); };
  if (estado === 'UNANSWERED') {
    const item = String(q.item_id ?? '').slice(0, 40), preguntada = fecha(q.date_created);
    const { meta } = await env.DB.prepare(
      `insert or ignore into ml_preguntas (pregunta_id, ml_item_id, producto_id, texto, estado, preguntada_en, recibida_en)
       values (?, ?, (select producto_id from ml_publicaciones where ml_item_id = ?), ?, 'UNANSWERED', ?, ?)`,
    ).bind(id, item, item, String(q.text ?? '').slice(0, 4000), preguntada, new Date().toISOString()).run();
    // Las viejas que el cron encuentra la primera vez se ven en /avisos sin mandar un correo por cada una.
    if (meta.changes && preguntada > new Date(Date.now() - 24 * 3_600_000).toISOString()) await avisarPregunta(env, id);
    // Salio de revision: vuelve a la lista. Con respuesta guardada no: seria una lectura vieja de ML.
    if (!meta.changes) await env.DB.prepare(`update ml_preguntas set estado = 'UNANSWERED' where pregunta_id = ? and respuesta = '' and estado <> 'ANSWERED'`).bind(id).run();
    return;
  }
  // La respuesta que ya guardo la app no se pisa: ahi consta quien la escribio.
  const contestada = estado === 'ANSWERED' && !!q.answer;
  await env.DB.prepare(
    `update ml_preguntas set estado = ?1, respuesta = case when respuesta = '' then ?2 else respuesta end,
            respondida_en = case when respondida_en = '' then ?3 else respondida_en end where pregunta_id = ?4`,
  ).bind(estado, contestada ? String(q.answer.text ?? '').slice(0, 4000) : '', contestada ? fecha(q.answer.date_created) : '', id).run();
}

/** Vuelve a pedir una pregunta a ML y guarda lo que diga; si ya no existe, deja de estar pendiente. */
async function traerPregunta(env: Env, vendedor: string, id: string): Promise<void> {
  try {
    await guardarPregunta(env, vendedor, await mlFetch(env, `/questions/${id}?api_version=4`));
  } catch (error) {
    if (!(error instanceof ErrorML) || error.local || error.status !== 404) throw error;
    await env.DB.prepare(`update ml_preguntas set estado = 'DELETED' where pregunta_id = ? and estado = 'UNANSWERED'`).bind(id).run();
  }
}

/** Correo y push a gerencia, que es quien contesta. Un aviso que falla solo queda en el log: la pregunta ya esta en /avisos. */
async function avisarPregunta(env: Env, id: string): Promise<void> {
  try {
    const q = await env.DB.prepare(
      `select q.texto, q.ml_item_id, p.codigo, p.nombre from ml_preguntas q left join productos p on p.id = q.producto_id where q.pregunta_id = ?`,
    ).bind(id).first<{ texto: string; ml_item_id: string; codigo: string | null; nombre: string | null }>();
    if (!q) return;
    await pushADuenos(env, `Pregunta en Mercado Libre: ${q.codigo ?? q.ml_item_id}`, q.texto.slice(0, 200), '/avisos?ver=hacer')
      .catch((error) => console.error(JSON.stringify({ mensaje: 'push de pregunta ML fallido', pregunta: id, error: String(error) })));
    await correoADuenos(env, `Pregunta en Mercado Libre: ${q.codigo ? `${q.codigo} ${q.nombre}` : q.ml_item_id}`, [
      q.texto,
      `Contéstala en ${env.ML_REDIRECT_URI ? `${new URL(env.ML_REDIRECT_URI).origin}/avisos` : 'Avisos'} o en Mercado Libre. Nadie la contesta en automático.`,
    ].join('\n\n'));
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso de pregunta ML fallido', pregunta: id, error: String(error) }));
  }
}

/** Respaldo del cron: las preguntas sin contestar cuyo aviso nunca llego, y las que aqui siguen pendientes pero en ML ya no. */
async function traerPreguntas(env: Env, vendedor: string): Promise<void> {
  // ponytail: una pagina (50, las mas nuevas); sobra para una tienda de piezas unicas.
  const r = await mlFetch(env, `/questions/search?seller_id=${vendedor}&status=UNANSWERED&sort_fields=date_created&sort_types=DESC&limit=50&api_version=4`);
  const abiertas: any[] = Array.isArray(r?.questions) ? r.questions : [];
  for (const q of abiertas) await guardarPregunta(env, vendedor, q);
  const enML = new Set(abiertas.map((q) => String(q?.id)));
  const { results } = await env.DB.prepare(`select pregunta_id from ml_preguntas where estado = 'UNANSWERED' order by preguntada_en`).all<{ pregunta_id: string }>();
  for (const { pregunta_id } of results.filter((f) => !enML.has(f.pregunta_id)).slice(0, 20)) await traerPregunta(env, vendedor, pregunta_id);
}

/** Las preguntas sin contestar, la mas vieja primero. Solo gerencia. */
export async function preguntasPendientes(env: Env) {
  const { results } = await env.DB.prepare(
    `select q.pregunta_id, q.ml_item_id, q.texto, q.preguntada_en, q.producto_id, p.codigo, p.nombre, p.stock, m.permalink
     from ml_preguntas q left join productos p on p.id = q.producto_id left join ml_publicaciones m on m.ml_item_id = q.ml_item_id
     where q.estado = 'UNANSWERED' order by q.preguntada_en, q.pregunta_id`,
  ).all<{ pregunta_id: string; ml_item_id: string; texto: string; preguntada_en: string; producto_id: string | null; codigo: string | null; nombre: string | null; stock: number | null; permalink: string | null }>();
  return results;
}

/** POST /api/avisos/preguntas/:id {texto}: publica en ML la respuesta que escribio gerencia, a su nombre. Dos a la vez: gana una. */
export async function responderPregunta(env: Env, id: string, request: Request, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => null)) as { texto?: unknown } | null;
  const texto = typeof cuerpo?.texto === 'string' ? cuerpo.texto.trim() : '';
  if (!texto) return json({ error: 'Escribe la respuesta.' }, 400);
  if (texto.length > MAX_RESPUESTA) return json({ error: `La respuesta lleva ${texto.length} caracteres; Mercado Libre acepta hasta ${MAX_RESPUESTA}.` }, 400);
  // El reclamo vence a los 2 min por si la peticion murio a medias; ML no acepta dos respuestas a la misma pregunta.
  const { meta } = await env.DB.prepare(
    `update ml_preguntas set respondiendo_en = ? where pregunta_id = ? and estado = 'UNANSWERED' and respondiendo_en < ?`,
  ).bind(new Date().toISOString(), id, new Date(Date.now() - 120_000).toISOString()).run();
  const leer = () => env.DB.prepare('select estado, respuesta from ml_preguntas where pregunta_id = ?').bind(id).first<{ estado: string; respuesta: string }>();
  if (!meta.changes) {
    const q = await leer();
    if (!q) return json({ error: 'Esa pregunta no existe.' }, 404);
    return json({ error: q.estado === 'UNANSWERED' ? 'Alguien más la está contestando. Espera un momento.' : 'Esa pregunta ya se contestó o se cerró en Mercado Libre.' }, 409);
  }
  try {
    await mlFetch(env, '/answers', { method: 'POST', json: { question_id: Number(id), text: texto } });
  } catch (error) {
    // Rechazada, o ML no contesto y no se sabe si la guardo: se le pregunta como quedo antes de permitir otro intento.
    const cuenta = await leerCuenta(env);
    if (conectada(cuenta)) await traerPregunta(env, cuenta.ml_user_id, id).catch(() => undefined);
    await env.DB.prepare(`update ml_preguntas set respondiendo_en = '' where pregunta_id = ?`).bind(id).run();
    const q = await leer();
    if (q?.estado === 'UNANSWERED') return respuestaError(error, `Mercado Libre no aceptó la respuesta${error instanceof ErrorML ? `: ${error.detalle}` : '.'}`);
    if (q?.respuesta !== texto) return json({ error: 'Mercado Libre dice que esa pregunta ya se contestó o se cerró. Revísala allá.' }, 409);
    // La guardo aunque su contestacion se perdio: es esta respuesta.
  }
  await env.DB.prepare(`update ml_preguntas set estado = 'ANSWERED', respuesta = ?, respondida_en = ?, respondida_por = ? where pregunta_id = ?`)
    .bind(texto, new Date().toISOString(), correo, id).run();
  return json({ ok: true });
}

/**
 * Respaldo de las notificaciones perdidas: las ordenes del vendedor creadas en las ultimas 24 h y (#1161) las
 * actualizadas en ese lapso, para el pago de OXXO o la cancelacion de una orden vieja cuyo aviso nunca llego.
 * La segunda busqueda es aparte: si ML la rechaza, la de siempre ya corrio. procesarOrden es idempotente.
 */
async function traerOrdenesRecientes(env: Env, vendedor: string): Promise<string[]> {
  const desde = new Date(Date.now() - 24 * 3_600_000).toISOString().replace('Z', '-00:00');
  // ponytail: una sola pagina (50 ordenes) por busqueda; sobra para una tienda de piezas unicas.
  const buscar = (filtro: string) => mlFetch(env, `/orders/search?seller=${vendedor}&${filtro}=${encodeURIComponent(desde)}&sort=date_desc`);
  const tocados: string[] = [];
  const procesar = async (r: any) => { for (const orden of Array.isArray(r?.results) ? r.results : []) tocados.push(...await procesarOrden(env, orden)); };
  await procesar(await buscar('order.date_created.from'));
  try { await procesar(await buscar('order.date_last_updated.from')); }
  catch (error) { console.error(JSON.stringify({ mensaje: 'ordenes actualizadas de ML', error: String(error) })); }
  return tocados;
}

/**
 * Avisos que fallaron o murieron a medias (Issue #253): la busqueda de 24 h no
 * ve la cancelacion de una orden vieja. procesarOrden es idempotente.
 */
async function reintentarAvisos(env: Env): Promise<void> {
  const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  // ponytail: sin contador de intentos; un aviso roto se repite por 7 dias, 20 por corrida. #1161: primero el que lleva
  // mas tiempo sin intentarse (cada intento pone procesado_en), asi 20 avisos rotos no tapan a uno nuevo que fallo.
  const { results } = await env.DB.prepare(
    `select id from ml_notificaciones where (error != '' or procesado_en = '') and recibido_en between ? and ? order by procesado_en, id limit 20`,
  ).bind(hace(7 * 24 * 60), hace(5)).all<{ id: number }>();
  for (const { id } of results) await procesarNotificacion(env, id);
  // #1161: la bitacora crecia sin fin (un aviso por cada cambio de articulo); lo procesado sin error de mas de 30 dias se borra.
  await env.DB.prepare(`delete from ml_notificaciones where error = '' and procesado_en <> '' and recibido_en < ?`).bind(hace(30 * 24 * 60)).run();
}

/** El cron (cada 15 min): avisos fallidos, ordenes perdidas y luego conciliacion. No hace nada sin cuenta conectada. */
export async function sincronizar(env: Env): Promise<void> {
  const cuenta = await leerCuenta(env);
  if (!conectada(cuenta)) return;
  await reintentarAvisos(env);
  try { await traerOrdenesRecientes(env, cuenta.ml_user_id); }
  catch (error) { console.error(JSON.stringify({ mensaje: 'ordenes recientes de ML', error: String(error) })); }
  await traerPreguntas(env, cuenta.ml_user_id).catch((error) => console.error(JSON.stringify({ mensaje: 'preguntas de ML', error: String(error).slice(0, 200) })));
  await rellenarPrecios(env).catch((error) => console.error(JSON.stringify({ mensaje: 'relleno de precios ML', error: String(error) })));
  await conciliarSeguro(env);
  await actualizarVisitas(env);   // una vez al dia por publicacion; no lanza
  await cambiarPortadasVivas(env);   // #894: apagado por omision; no lanza
}

/* ---------- notificaciones (publicas) ---------- */

async function procesarNotificacion(env: Env, id: number): Promise<void> {
  const aviso = await env.DB.prepare('select topic, resource from ml_notificaciones where id = ?').bind(id).first<{ topic: string; resource: string }>();
  if (!aviso) return;
  let error = '';
  try {
    if (aviso.topic.startsWith('orders')) {
      const m = /^\/orders\/(\d+)/.exec(aviso.resource);
      if (m) {
        const orden = await mlFetch(env, `/orders/${m[1]}`);   // nunca se cree el cuerpo del aviso
        await conciliarSeguro(env, { productoIds: await procesarOrden(env, orden) });
      }
    } else if (aviso.topic === 'items') {
      const m = /^\/items\/(MLM\d+)/.exec(aviso.resource);
      if (m) await conciliarPublicaciones(env, { itemIds: [m[1]] });
    } else if (aviso.topic === 'questions') {
      const m = /^\/questions\/(\d+)/.exec(aviso.resource);
      const cuenta = await leerCuenta(env);
      if (m && conectada(cuenta)) await traerPregunta(env, cuenta.ml_user_id, m[1]);   // #566: ni el texto ni el estado se toman del aviso
    }
  } catch (e) {
    error = (e instanceof ErrorML ? e.detalle : String(e)).slice(0, 300);
  }
  await env.DB.prepare('update ml_notificaciones set procesado_en = ?, error = ? where id = ?').bind(new Date().toISOString(), error, id).run();
}

/**
 * POST /api/ml/notificaciones/:ruta. Sin sesion: lo llama ML. La defensa es la
 * ruta secreta, que el vendedor sea el nuestro y que nada del cuerpo se acepte
 * sin volver a pedirlo a ML. Se responde 200 enseguida (ML da 500 ms).
 */
export async function recibirNotificacion(ruta: string, request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const esperada = env.ML_RUTA_NOTIFICACIONES;
  if (!esperada || !(await iguales(ruta, esperada))) return json({ error: 'Ruta no encontrada.' }, 404);
  const cuerpo = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!cuerpo || typeof cuerpo !== 'object') return json({ error: 'Cuerpo inválido.' }, 400);
  const cuenta = await leerCuenta(env);
  // Aviso de otra cuenta o sin cuenta conectada: 200 para que ML no lo reintente ni apague el topico.
  if (!conectada(cuenta) || String(cuerpo.user_id ?? '') !== cuenta.ml_user_id) return json({ ok: true, ignorada: true });
  const fila = await env.DB.prepare(
    'insert into ml_notificaciones (topic, resource, recibido_en) values (?, ?, ?) returning id',
  ).bind(String(cuerpo.topic ?? '').slice(0, 40), String(cuerpo.resource ?? '').slice(0, 200), new Date().toISOString()).first<{ id: number }>();
  if (fila) ctx.waitUntil(procesarNotificacion(env, fila.id));
  return json({ ok: true });
}

/* ---------- publicador en lote (Issue #1064, parte de #886 Proyecto 3) ---------- */

const EXCLUSIONES_LOTE: [RegExp, string][] = [
  [/\b(duraflame|combustible|encendedor|gas\s+butano|gasolina|queroseno|thinner)\b/i, 'Combustible o inflamable: excluido por política de ML.'],
  [/\b(insecticida|pesticida|herbicida|roundup|veneno|raticida|plaguicida)\b/i, 'Pesticida o químico regulado: excluido por política de ML.'],
  [/\b(medicamento|tabletas|c[aá]psulas|jarabe\s+medicinal|trayenta|insulina|antibi[oó]tico)\b/i, 'Medicamento o producto regulado: excluido por política de ML.'],
  [/\b(tarjeta\s+de\s+regalo|gift\s*card|playstation\s+store|xbox\s+live\s+card|itunes\s+card)\b/i, 'Tarjeta de regalo o código digital: excluido por política de ML.'],
  [/\b(incontinencia|pa[ñn]al(?:es)?\s+(?:de\s+)?adulto|toalla\s+sanitaria|tampon(?:es)?|copa\s+menstrual)\b/i, 'Higiene íntima: excluido por política de ML.'],
  [/\b(caf[eé]\s+(?:molido|en\s+grano|soluble)|cereal|galletas|chocolate(?:s)?\s+comestible|dulces|botana|alimento\s+para)\b/i, 'Alimento perecedero: excluido por política de ML.'],
];
const NOMBRE_GENERICO = /^(ropa|bolsa|pants|pantal[oó]n|playera|camisa|blusa|short|vestido|zapatos|tenis|juguete|art[ií]culo|producto|caja|varios|bolsa\s+\p{L}+)$/iu;
const LOTE_PRECIO_DEFECTO = ML_PRECIO_OBJETIVO_MINIMO;   // $100 MXN objetivo en ML (#628/#1064/#1076)
const LOTE_VISTA_MAX = 25;
const LOTE_PUBLICAR_MAX = 15;

/** Reglas de política de publicación en lote (#628/#1064): marcas restringidas, artículos prohibidos/riesgosos y nombres genéricos. */
export function motivoExclusionPolitica(p: { nombre: string; marca: string }): string | null {
  const marca = (p.marca ?? '').trim();
  const nombre = (p.nombre ?? '').trim();
  if (marca && MARCAS_RESTRINGIDAS.includes(marca.toLowerCase())) {
    return `${marca} es marca restringida en México (Nike/Adidas/Reebok).`;
  }
  const texto = `${marca} ${nombre}`.trim();
  for (const [patron, motivo] of EXCLUSIONES_LOTE) if (patron.test(texto)) return motivo;
  if (nombre.length < 4 || (!marca && NOMBRE_GENERICO.test(nombre))) {
    return 'Nombre demasiado genérico: corrígelo en Inventario antes de publicar.';
  }
  return null;
}

const claveDuplicado = (nombre: string, marca: string) => `${nombre.trim().toLowerCase()}\u0000${marca.trim().toLowerCase()}`;
const sinCeros = (codigo: string) => codigo.replace(/\D/g, '').replace(/^0+/, '');

/**
 * Busca coincidencia exacta en el catálogo de ML por código universal (GTIN/UPC) (#886/#1064).
 * Solo acepta un producto activo cuyo GTIN declarado coincida (o único resultado de `product_identifier` sin GTIN contradictorio).
 */
export async function buscarCatalogoExactoPorUpc(env: Env, gtin: string): Promise<{ id: string; nombre: string; dominio: string } | null> {
  const limpio = sinCeros(gtin);
  if (!limpio) return null;
  const r = await mlPublico(env, `/products/search?status=active&site_id=MLM&product_identifier=${encodeURIComponent(gtin)}&limit=5`).catch(() => null);
  const resultados: any[] = Array.isArray(r?.results) ? r.results : [];
  if (!resultados.length) return null;
  for (const cand of resultados.slice(0, 3)) {
    if (!cand?.id) continue;
    const prod = await mlPublico(env, `/products/${encodeURIComponent(String(cand.id))}`).catch(() => null);
    if (!prod || prod.status !== 'active') continue;
    const attrs: any[] = Array.isArray(prod.attributes) ? prod.attributes : [];
    const gtins = attrs
      .filter((a) => a?.id === 'GTIN')
      .flatMap((a) => [a.value_name, ...(Array.isArray(a.values) ? a.values.map((v: any) => v?.name) : [])])
      .map((v) => sinCeros(String(v ?? '')))
      .filter(Boolean);
    if (gtins.length > 0) {
      if (!gtins.includes(limpio)) continue;
      return { id: String(prod.id), nombre: String(prod.name ?? prod.id), dominio: String(prod.domain_id ?? '') };
    }
    // Si ML no regresó el atributo GTIN en el producto, solo se acepta si fue el único resultado de `product_identifier`.
    if (resultados.length === 1) {
      return { id: String(prod.id), nombre: String(prod.name ?? prod.id), dominio: String(prod.domain_id ?? '') };
    }
  }
  return null;
}

interface FilaLote extends Pieza { portada_estado: string | null }

function leerOpcionesLote(cuerpo: Record<string, unknown> | null, limiteDefecto: number, limiteMax: number) {
  const precioMinimo = cuerpo?.precio_minimo === undefined ? LOTE_PRECIO_DEFECTO : Number(cuerpo.precio_minimo);
  if (!Number.isInteger(precioMinimo) || precioMinimo < PRECIO_MINIMO || precioMinimo > 10_000_000) {
    return { error: 'El precio mínimo en Mercado Libre debe ser un entero en centavos de al menos $35.' as const };
  }
  const limite = cuerpo?.limite === undefined ? limiteDefecto : Number(cuerpo.limite);
  if (!Number.isInteger(limite) || limite < 1 || limite > limiteMax) {
    return { error: `El límite por lote debe ser un entero entre 1 y ${limiteMax}.` as const };
  }
  const soloConPortada = cuerpo?.solo_con_portada !== false;
  const soloConfirmadas = cuerpo?.solo_confirmadas === true;
  return { precioMinimo, limite, soloConPortada, soloConfirmadas };
}

async function duplicadosVivos(env: Env): Promise<Set<string>> {
  const { results } = await env.DB.prepare(
    `select p.nombre, p.marca from ml_publicaciones m join productos p on p.id = m.producto_id
     where m.ml_item_id is not null and m.estado in ('activa', 'pausada', 'pausada_por_venta')`,
  ).all<{ nombre: string; marca: string }>();
  return new Set(results.map((f) => claveDuplicado(f.nombre ?? '', f.marca ?? '')));
}

async function candidatasLote(
  env: Env,
  precioMinimo: number,
  mlPct: number,
  { incluirSinPiso = false, soloConfirmadas = false }: { incluirSinPiso?: boolean; soloConfirmadas?: boolean } = {},
): Promise<FilaLote[]> {
  const filtroPiso = soloConfirmadas
    ? ' and p.existencia_confirmada_en is not null'
    : incluirSinPiso
      ? ''
      : ` and (p.stock >= ${PISO_MINIMO} or p.existencia_confirmada_en is not null)`;
  const umbral = Math.max(PRECIO_MINIMO, precioMinimo - ML_TOLERANCIA_SUBIDA_MINIMO);
  const minimoTiendaSql = Math.max(0, Math.floor((umbral * 100) / (100 + mlPct)) - 100);
  const { results } = await env.DB.prepare(
    `select p.id, p.codigo, p.nombre, p.categoria, p.marca, p.precio, coalesce(p.precio_lista, 0) as precio_lista,
            p.estado_fisico, p.stock, p.destino,
            p.sin_inventario, p.estado_analisis, p.foto_key, p.talla, p.upc, p.existencia_confirmada_en,
            p.portada_estado
     from productos p left join ml_publicaciones m on m.producto_id = p.id
     where (${PUBLICABLE})${filtroPiso}
       and p.categoria <> 'ropa'
       and p.precio >= ?
       and (m.producto_id is null or (m.estado = 'error' and m.ml_item_id is null) or m.estado = 'cerrada')
     order by case when p.portada_estado in ('lista', 'oficial') then 0
                   when p.upc is not null and trim(p.upc) <> '' then 1
                   else 2 end,
              p.precio desc, p.stock desc, p.id`,
  ).bind(minimoTiendaSql).all<FilaLote>();
  return results.filter((p) => evaluarPrecioLoteML(p.precio, mlPct, precioMinimo).aplica);
}

/** POST /api/ml/lote/vista: simulación de solo lectura de qué entraría al lote y qué se excluye por política (#1064). */
async function vistaLote(env: Env, request: Request): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown> | null;
  const opt = leerOpcionesLote(cuerpo, 15, LOTE_VISTA_MAX);
  if ('error' in opt) return json({ error: opt.error }, 400);

  const cfg = await config(env);
  const [filas, existentes] = await Promise.all([
    candidatasLote(env, opt.precioMinimo, cfg.ml_pct, { incluirSinPiso: opt.soloConfirmadas, soloConfirmadas: false }),
    duplicadosVivos(env),
  ]);
  const vistos = new Set(existentes);
  const seleccionadas: Array<Record<string, unknown>> = [];
  const excluidasMuestra: Array<{ codigo: string | null; nombre: string; motivo: string }> = [];
  let elegiblesTotal = 0, conPortadaLista = 0, conFotoOficial = 0, soloCatalogoUpc = 0, sinPortada = 0, excluidasPolitica = 0, excluidasDuplicado = 0;
  let confirmadasEnPiso = 0, faltanConfirmarPiso = 0;

  for (const p of filas) {
    const motivo = motivoExclusionPolitica(p);
    if (motivo) {
      excluidasPolitica++;
      if (excluidasMuestra.length < 10) excluidasMuestra.push({ codigo: p.codigo, nombre: p.nombre, motivo });
      continue;
    }
    const clave = claveDuplicado(p.nombre, p.marca);
    if (vistos.has(clave)) {
      excluidasDuplicado++;
      if (excluidasMuestra.length < 10) excluidasMuestra.push({ codigo: p.codigo, nombre: p.nombre, motivo: 'Posible duplicado de otra pieza ya publicada o en este lote.' });
      continue;
    }
    const tieneUpc = Boolean(gtinDe(p.upc));
    const lista = p.portada_estado === 'lista';
    const oficial = p.portada_estado === 'oficial';
    if (!lista && !oficial && !tieneUpc && opt.soloConPortada) {
      sinPortada++;
      continue;
    }
    const confirmada = Boolean(p.existencia_confirmada_en);
    if (confirmada) confirmadasEnPiso++;
    else faltanConfirmarPiso++;
    if (opt.soloConfirmadas && !confirmada) continue;
    vistos.add(clave);
    elegiblesTotal++;
    if (lista) conPortadaLista++;
    else if (oficial) conFotoOficial++;
    else if (tieneUpc) soloCatalogoUpc++;
    if (seleccionadas.length < opt.limite) {
      const extras = await fotosExtra(env, p.id);
      const trad = precioTradicionalReal({ precioTienda: p.precio, precioLista: p.precio_lista, categoria: p.categoria }, cfg);
      const evPrecio = evaluarPrecioLoteML(p.precio, cfg.ml_pct, opt.precioMinimo);
      seleccionadas.push({
        id: p.id, codigo: p.codigo, nombre: p.nombre, marca: p.marca, categoria: p.categoria,
        precio: p.precio, precio_lista: p.precio_lista, precio_ml_estimado: trad.precio, neto_estimado: trad.neto,
        origen_precio: trad.origen, ajustada_a_100: evPrecio.ajustadoAMinimo,
        stock: p.stock, upc: p.upc, portada_estado: p.portada_estado,
        existencia_confirmada_en: p.existencia_confirmada_en,
        fotos_extra: extras.length,
        via_esperada: lista || extras.length ? 'portada_lista' : oficial ? 'foto_oficial' : tieneUpc && opt.soloConPortada ? 'solo_catalogo_upc' : 'foto_propia',
      });
    }
  }

  return json({
    precio_minimo: opt.precioMinimo,
    limite: opt.limite,
    solo_con_portada: opt.soloConPortada,
    solo_confirmadas: opt.soloConfirmadas,
    resumen: {
      elegibles_total: elegiblesTotal,
      seleccionadas: seleccionadas.length,
      con_portada_lista: conPortadaLista,
      con_foto_oficial: conFotoOficial,
      solo_catalogo_upc: soloCatalogoUpc,
      sin_portada: sinPortada,
      excluidas_politica: excluidasPolitica,
      excluidas_duplicado: excluidasDuplicado,
      confirmadas_en_piso: confirmadasEnPiso,
      faltan_confirmar_piso: faltanConfirmarPiso,
    },
    piezas: seleccionadas,
    excluidas_muestra: excluidasMuestra,
  });
}

/** POST /api/ml/lote/piso: lista de piezas del lote (stock >= 3 y opcionalmente stock 1-2) para confirmar físicamente en piso (#1071). */
async function colaPisoLote(env: Env, request: Request): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown> | null;
  const precioMinimo = cuerpo?.precio_minimo === undefined ? LOTE_PRECIO_DEFECTO : Number(cuerpo.precio_minimo);
  if (!Number.isInteger(precioMinimo) || precioMinimo < PRECIO_MINIMO || precioMinimo > 10_000_000) {
    return json({ error: 'El precio mínimo en Mercado Libre debe ser un entero en centavos de al menos $35.' }, 400);
  }
  const limite = cuerpo?.limite === undefined ? 60 : Number(cuerpo.limite);
  if (!Number.isInteger(limite) || limite < 1 || limite > 200) {
    return json({ error: 'El límite debe ser un entero entre 1 y 200.' }, 400);
  }
  const soloConPortada = cuerpo?.solo_con_portada !== false;
  const incluirStockBajo = cuerpo?.incluir_stock_bajo !== false;

  const cfg = await config(env);
  const [filas, existentes] = await Promise.all([
    candidatasLote(env, precioMinimo, cfg.ml_pct, { incluirSinPiso: incluirStockBajo, soloConfirmadas: false }),
    duplicadosVivos(env),
  ]);
  const vistos = new Set(existentes);
  const pendientes: FilaLote[] = [];
  const confirmadas: FilaLote[] = [];

  for (const p of filas) {
    if (motivoExclusionPolitica(p)) continue;
    const clave = claveDuplicado(p.nombre, p.marca);
    if (vistos.has(clave)) continue;
    const tieneUpc = Boolean(gtinDe(p.upc));
    const lista = p.portada_estado === 'lista';
    const oficial = p.portada_estado === 'oficial';
    if (!lista && !oficial && !tieneUpc && soloConPortada) continue;
    vistos.add(clave);
    if (p.existencia_confirmada_en) confirmadas.push(p);
    else pendientes.push(p);
  }

  pendientes.sort((a, b) => b.precio - a.precio || b.stock - a.stock || String(a.codigo ?? '').localeCompare(String(b.codigo ?? '')));
  confirmadas.sort((a, b) => String(b.existencia_confirmada_en ?? '').localeCompare(String(a.existencia_confirmada_en ?? '')));

  return json({
    precio_minimo: precioMinimo,
    solo_con_portada: soloConPortada,
    incluir_stock_bajo: incluirStockBajo,
    resumen: {
      total: pendientes.length + confirmadas.length,
      confirmadas: confirmadas.length,
      pendientes: pendientes.length,
      pendientes_stock_alto: pendientes.filter((x) => x.stock >= PISO_MINIMO).length,
      pendientes_stock_bajo: pendientes.filter((x) => x.stock < PISO_MINIMO).length,
    },
    pendientes: pendientes.slice(0, limite).map((p) => ({
      id: p.id, codigo: p.codigo, nombre: p.nombre, marca: p.marca, categoria: p.categoria,
      precio: p.precio, stock: p.stock, upc: p.upc, portada_estado: p.portada_estado,
      via_esperada: p.portada_estado === 'lista' ? 'portada_lista'
        : p.portada_estado === 'oficial' ? 'foto_oficial'
        : gtinDe(p.upc) && soloConPortada ? 'solo_catalogo_upc' : 'foto_propia',
      existencia_confirmada_en: null,
    })),
    confirmadas_recientes: confirmadas.slice(0, 20).map((p) => ({
      id: p.id, codigo: p.codigo, nombre: p.nombre, marca: p.marca, categoria: p.categoria,
      precio: p.precio, stock: p.stock, existencia_confirmada_en: p.existencia_confirmada_en,
    })),
  });
}

async function publicarUnaDelLote(
  env: Env,
  p: FilaLote,
  perfil: { id: string; nickname: string; usaFamilyName: boolean },
  cfg: { ml_pct: number; ml_tipo_publicacion: string; ml_descuento_referencia: number },
  soloConPortada: boolean,
): Promise<{ tipo: 'publicada'; ml_item_id: string; permalink: string; precio_ml: number; neto_estimado: number; via: 'catalogo' | 'tradicional' }
  | { tipo: 'saltada'; motivo: string }
  | { tipo: 'error'; error: string; detener?: 'rate_limit' | 'sesion' }> {
  const hallada = await piezaPublicable(env, p.id);
  if (!hallada.ok) return { tipo: 'saltada', motivo: hallada.error };
  // #561: el lote publica como nuevo y nadie describe el defecto; la B va sola desde su formulario.
  if (hallada.pieza.estado_fisico !== 'nuevo') return { tipo: 'saltada', motivo: 'Es grado B: se publica de una en una como «Usado», con su defecto descrito.' };
  if (p.categoria === 'ropa') return { tipo: 'saltada', motivo: 'Ropa/calzado no se publica en lote (requiere guía de tallas).' };
  if (await yaPublicada(env, p.id)) return { tipo: 'saltada', motivo: 'Esta pieza ya está publicada en Mercado Libre.' };
  const exclusion = motivoExclusionPolitica(p);
  if (exclusion) return { tipo: 'saltada', motivo: exclusion };
  const dups = await avisosDuplicado(env, p);
  if (dups.length) return { tipo: 'saltada', motivo: dups[0] };

  const titulo = tituloML(p.nombre, p.marca);
  if (!titulo) return { tipo: 'saltada', motivo: 'La pieza no tiene título válido para Mercado Libre.' };

  // 1) Coincidencia exacta en catálogo ML por UPC: fotos y ficha oficiales de ML, precio = buy_box - descuento (#871/#886).
  const gtin = gtinDe(p.upc);
  const enCatalogo = gtin ? await buscarCatalogoExactoPorUpc(env, gtin) : null;
  let catalogoId = '';
  let categoria = '';
  let precio = precioPropuesto(p, cfg);   // #1254: la misma regla que al publicar una sola pieza
  let atributosML: Array<{ id: string; value_id?: string; value_name?: string }> = [];
  let llavesFoto: string[] = [];

  if (enCatalogo) {
    catalogoId = enCatalogo.id;
    const halladas: any[] = await mlPublico(env, `/sites/MLM/domain_discovery/search?q=${encodeURIComponent(enCatalogo.nombre || titulo)}&limit=8`).catch(() => []);
    const delDominio = (Array.isArray(halladas) ? halladas : []).find((s) => s.domain_id === enCatalogo.dominio) ?? halladas[0];
    if (!delDominio?.category_id) return { tipo: 'saltada', motivo: 'No se encontró categoría de Mercado Libre para el producto de catálogo.' };
    categoria = String(delDominio.category_id);
    const ref = await referenciaCatalogo(env, catalogoId);
    precio = precioPropuesto(p, cfg, ref?.centavos);
  } else {
    // 2) Publicación tradicional: exigir portada limpia (si soloConPortada), medidas ≥ 500 px, atributos completos sin inventar.
    let extras = await fotosExtra(env, p.id);
    if (extras.length === 0 && p.portada_estado === 'oficial') {
      const obj = await env.FOTOS.get(p.foto_key);
      const buf = obj ? await obj.arrayBuffer() : null;
      const dim = buf ? dimensionesImagen(new Uint8Array(buf)) : null;
      if (dim && (dim.ancho < 500 || dim.alto < 500)) {
        const mejorada = await mejorarFotoOficial(env, p.id, p.upc);
        if (mejorada) extras = await fotosExtra(env, p.id);
        else return { tipo: 'saltada', motivo: `Foto oficial de ${dim.ancho}×${dim.alto} px (< 500 px): reencolada para generar portada 1200×1200.` };
      }
    }
    if (soloConPortada && extras.length === 0 && p.portada_estado !== 'oficial') {
      return { tipo: 'saltada', motivo: 'Falta portada aprobada (sin coincidencia exacta en catálogo ML).' };
    }
    // Si ya hay portada en extras/ y la foto original mide < 500 px (p. ej. oficial 400x400 mejorada), no se sube la original para evitar rechazo de ML.
    const origObj = await env.FOTOS.get(p.foto_key);
    const origBuf = origObj ? await origObj.arrayBuffer() : null;
    const origDim = origBuf ? dimensionesImagen(new Uint8Array(origBuf)) : null;
    const origChica = Boolean(origDim && (origDim.ancho < 500 || origDim.alto < 500));
    llavesFoto = extras.length && origChica ? [...extras] : [...extras, p.foto_key];
    const principalBytes = llavesFoto[0] === p.foto_key ? origBuf
      : await (await env.FOTOS.get(llavesFoto[0]))?.arrayBuffer() ?? null;
    if (!principalBytes) return { tipo: 'saltada', motivo: 'La foto principal no está en el almacén.' };
    const dim = dimensionesImagen(new Uint8Array(principalBytes));
    if (dim && (dim.ancho < 500 || dim.alto < 500)) {
      return { tipo: 'saltada', motivo: `La foto mide ${dim.ancho}×${dim.alto} px (Mercado Libre pide mínimo 500×500).` };
    }

    const encontradas: any[] = await mlPublico(env, `/sites/MLM/domain_discovery/search?q=${encodeURIComponent(titulo)}&limit=4`).catch(() => []);
    const sug = Array.isArray(encontradas) ? encontradas[0] : null;
    if (!sug?.category_id) return { tipo: 'saltada', motivo: 'Mercado Libre no sugirió categoría para esta pieza.' };
    categoria = String(sug.category_id);

    const attrs: any[] = await mlPublico(env, `/categories/${categoria}/attributes`).catch(() => []);
    if (exigeGuia(attrs)) return { tipo: 'saltada', motivo: 'La categoría exige guía de tallas (no se publica en lote).' };

    const datos: DatosPieza = { nombre: p.nombre, marca: p.marca.trim(), talla: p.talla?.trim() ?? '', upc: p.upc };
    let pedidos = atributosPedidos(attrs, datos);
    const porProponer = pedidos.filter(paraIA);
    if (porProponer.length) {
      const bytesFoto = origBuf ?? principalBytes;
      let propuestos: Record<string, string> = {};
      let fallo = '';
      try {
        propuestos = await sugerirAtributos(bytesFoto, env, { nombre: p.nombre, marca: datos.marca },
          porProponer.map((a) => ({ id: a.id, nombre: a.nombre, valores: a.valores.map((v: { nombre: string }) => v.nombre) })));
      } catch { fallo = 'la IA no respondió'; }
      pedidos = atributosPedidos(attrs, datos, propuestos, fallo);
    }
    const faltan = pedidos.filter((a) => a.requerido && !a.valor_sugerido);
    if (faltan.length) {
      return { tipo: 'saltada', motivo: `Faltan atributos obligatorios (no se inventan): ${faltan.map((a) => a.nombre).join(', ')}.` };
    }
    atributosML = pedidos
      .filter((a) => a.valor_sugerido)
      .map((a) => a.valor_sugerido!.id ? { id: a.id, value_id: a.valor_sugerido!.id } : { id: a.id, value_name: a.valor_sugerido!.nombre });
  }

  // Reclamar la pieza atómicamente antes de llamar a ML (misma guarda que `publicar`).
  const ahora = new Date().toISOString();
  const { meta } = await env.DB.prepare(
    `insert into ml_publicaciones (producto_id, estado, actualizado_en) values (?, 'publicando', ?)
     on conflict (producto_id) do update set estado = 'publicando', ml_item_id = null, ultimo_error = '', actualizado_en = excluded.actualizado_en, usada = 0
     where (ml_publicaciones.estado = 'error' and ml_publicaciones.ml_item_id is null)
        or ml_publicaciones.estado = 'cerrada'
        or (ml_publicaciones.estado = 'publicando' and ml_publicaciones.actualizado_en < ?)`,
  ).bind(p.id, ahora, new Date(Date.now() - 120_000).toISOString()).run();
  if (!meta.changes) return { tipo: 'saltada', motivo: 'Esta pieza ya está publicada (o se está publicando).' };

  let itemId = '';
  try {
    const pictures: { id: string }[] = [];
    let portada: { bytes: ArrayBuffer; id: string } | null = null;
    if (!catalogoId) {
      for (const llave of llavesFoto) {
        const foto = await env.FOTOS.get(llave);
        if (!foto) throw errorLocal(409, 'sin_foto', 'La foto de la pieza no está en el almacén.');
        const bytes = await foto.arrayBuffer();
        const subida = await subirFoto(env, bytes, foto.httpMetadata?.contentType || 'image/jpeg');
        pictures.push({ id: subida });
        if (llave === llavePortada(p.id)) portada = { bytes, id: subida };
      }
    }
    const attrsCategoria: any[] = await mlPublico(env, `/categories/${categoria}/attributes`).catch(() => []);
    const propios = attrsCategoria.some((a) => a.id === 'ITEM_CONDITION') && CONDICION_ML[p.estado_fisico]
      ? [{ id: 'ITEM_CONDITION', value_id: CONDICION_ML[p.estado_fisico] }] : [];
    const payload = {
      ...(perfil.usaFamilyName ? { family_name: titulo } : { title: titulo }),
      category_id: categoria,
      price: precio / 100,
      currency_id: 'MXN',
      available_quantity: p.stock,
      buying_mode: 'buy_it_now',
      condition: 'new',
      listing_type_id: cfg.ml_tipo_publicacion,
      pictures,
      attributes: catalogoId ? propios : [...atributosML, ...propios],
      shipping: { mode: 'me2', local_pick_up: false, free_shipping: false },
      ...(catalogoId ? { catalog_product_id: catalogoId, catalog_listing: true } : {}),
    };
    // #557: validar antes de crear el ítem para evitar publicaciones rotas o moderadas.
    await mlFetch(env, '/items/validate', { method: 'POST', json: payload });
    const creado = await mlFetch(env, '/items', { method: 'POST', json: payload });
    itemId = String(creado?.id ?? '');
    if (!itemId) throw errorLocal(502, 'sin_id', 'Mercado Libre no devolvió el identificador del artículo.');

    let ultimoError = '';
    if (!catalogoId) {
      try {
        await mlFetch(env, `/items/${itemId}/description`, { method: 'POST', json: { plain_text: descripcionPorDefecto(p).slice(0, 50_000) } });
      } catch (error) {
        ultimoError = `Descripción: ${error instanceof ErrorML ? error.detalle : String(error)}`;
      }
    }
    const estadoML = String(creado?.status ?? 'active');
    const estadoFila = estadoML === 'active' ? 'activa' : estadoML === 'paused' ? 'pausada' : estadoML === 'closed' ? 'cerrada' : 'error';
    if (estadoFila === 'error') ultimoError = `Mercado Libre dejó el artículo en «${estadoML}» (${creado?.sub_status ?? ''}).`;
    try {
      await env.DB.prepare(
        `update ml_publicaciones set ml_item_id = ?, estado = ?, precio_ml = ?, categoria_id = ?, permalink = ?,
                ultimo_error = ?, publicado_en = ?, actualizado_en = ? where producto_id = ?`,
      ).bind(itemId, estadoFila, precio, categoria, String(creado?.permalink ?? ''), ultimoError, ahora, new Date().toISOString(), p.id).run();
    } catch (error) {
      await mlFetch(env, `/items/${itemId}`, { method: 'PUT', json: { status: 'closed' } }).catch(() => undefined);
      itemId = '';
      throw error;
    }
    if (portada) await anotarPortadaDeOrigen(env, p.id, itemId, portada, ahora);
    await conciliarSeguro(env, { productoIds: [p.id] });
    const neto = estimarNetoML(precio, { categoria: p.categoria, tipoPublicacion: cfg.ml_tipo_publicacion }).neto;
    return { tipo: 'publicada', ml_item_id: itemId, permalink: String(creado?.permalink ?? ''), precio_ml: precio, neto_estimado: neto, via: catalogoId ? 'catalogo' : 'tradicional' };
  } catch (error) {
    const texto = error instanceof ErrorML ? error.detalle : String(error);
    if (!itemId) {
      await env.DB.prepare(`update ml_publicaciones set estado = 'error', ml_item_id = null, ultimo_error = ?, actualizado_en = ? where producto_id = ?`)
        .bind(texto.slice(0, 500), new Date().toISOString(), p.id).run();
    }
    const detener = error instanceof ErrorML && error.status === 429 ? 'rate_limit' as const
      : error instanceof ErrorML && (error.status === 401 || error.codigo === 'no_conectado') ? 'sesion' as const : undefined;
    return { tipo: 'error', error: texto, detener };
  }
}

/** POST /api/ml/lote/publicar: publica hasta `limite` piezas elegibles respetando todas las políticas; nunca despausa nada (#1064). */
async function publicarLote(env: Env, request: Request): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown> | null;
  const opt = leerOpcionesLote(cuerpo, 10, LOTE_PUBLICAR_MAX);
  if ('error' in opt) return json({ error: opt.error }, 400);
  const idsPedidos = Array.isArray(cuerpo?.ids)
    ? [...new Set(cuerpo!.ids.map(String).filter((x) => ID_PIEZA.test(x)))].slice(0, opt.limite)
    : null;

  let perfil: { id: string; nickname: string; usaFamilyName: boolean };
  try { perfil = await perfilML(env); } catch (error) { return respuestaError(error, 'No se pudo conectar con Mercado Libre.'); }
  const cfg = await config(env);
  const [candidatas, existentes] = await Promise.all([
    candidatasLote(env, opt.precioMinimo, cfg.ml_pct, { soloConfirmadas: opt.soloConfirmadas }),
    duplicadosVivos(env),
  ]);

  let objetivo: FilaLote[];
  if (idsPedidos) {
    const mapa = new Map(candidatas.map((c) => [c.id, c]));
    objetivo = [];
    for (const id of idsPedidos) {
      const f = mapa.get(id) ?? await env.DB.prepare(
        `select id, codigo, nombre, categoria, marca, precio, coalesce(precio_lista, 0) as precio_lista, estado_fisico, stock, destino, sin_inventario,
                estado_analisis, foto_key, talla, upc, existencia_confirmada_en, portada_estado
         from productos where id = ?`,
      ).bind(id).first<FilaLote>();
      if (f) objetivo.push(f);
    }
  } else {
    // Escoger hasta `opt.limite` piezas filtrando primero duplicados y exclusiones para aprovechar todo el cupo del lote.
    const vistos = new Set(existentes);
    objetivo = [];
    for (const p of candidatas) {
      if (objetivo.length >= opt.limite) break;
      if (motivoExclusionPolitica(p)) continue;
      const clave = claveDuplicado(p.nombre, p.marca);
      if (vistos.has(clave)) continue;
      const tieneUpc = Boolean(gtinDe(p.upc));
      if (opt.soloConPortada && p.portada_estado !== 'lista' && p.portada_estado !== 'oficial' && !tieneUpc) continue;
      vistos.add(clave);
      objetivo.push(p);
    }
  }

  const publicadas: Array<{ id: string; codigo: string | null; nombre: string; ml_item_id: string; permalink: string; precio_ml: number; neto_estimado: number; via: string }> = [];
  const saltadas: Array<{ id: string; codigo: string | null; nombre: string; motivo: string }> = [];
  const errores: Array<{ id: string; codigo: string | null; nombre: string; error: string }> = [];
  let detenidoPor: 'rate_limit' | 'sesion' | null = null;
  const publicadasClave = new Set<string>();

  for (const p of objetivo) {
    if (opt.soloConfirmadas && !p.existencia_confirmada_en) {
      saltadas.push({ id: p.id, codigo: p.codigo, nombre: p.nombre, motivo: 'Falta confirmar en piso antes de subir en lote.' });
      continue;
    }
    if (!evaluarPrecioLoteML(p.precio, cfg.ml_pct, opt.precioMinimo).aplica) {
      saltadas.push({ id: p.id, codigo: p.codigo, nombre: p.nombre, motivo: `Con +${cfg.ml_pct} % queda en ${pesosTexto(precioML(p.precio, cfg.ml_pct))}, por debajo del mínimo (${pesosTexto(opt.precioMinimo)}).` });
      continue;
    }
    const clave = claveDuplicado(p.nombre, p.marca);
    if (publicadasClave.has(clave)) {
      saltadas.push({ id: p.id, codigo: p.codigo, nombre: p.nombre, motivo: 'Duplicado de otra pieza ya publicada en este mismo lote.' });
      continue;
    }
    const r = await publicarUnaDelLote(env, p, perfil, cfg, opt.soloConPortada);
    if (r.tipo === 'publicada') {
      publicadasClave.add(clave);
      publicadas.push({ id: p.id, codigo: p.codigo, nombre: p.nombre, ml_item_id: r.ml_item_id, permalink: r.permalink, precio_ml: r.precio_ml, neto_estimado: r.neto_estimado, via: r.via });
    } else if (r.tipo === 'saltada') {
      saltadas.push({ id: p.id, codigo: p.codigo, nombre: p.nombre, motivo: r.motivo });
    } else {
      errores.push({ id: p.id, codigo: p.codigo, nombre: p.nombre, error: r.error });
      if (r.detener) { detenidoPor = r.detener; break; }
    }
  }

  return json({ publicadas, saltadas, errores, detenido_por: detenidoPor });
}

/* ---------- confirmacion en piso para equipo (/piso, #1076) ---------- */

async function tieneImagenEnR2(env: Env, fotoKey: string): Promise<boolean> {
  const llave = fotoKey.trim();
  if (!llave) return false;
  if (typeof env.FOTOS.head === 'function') return (await env.FOTOS.head(llave)) !== null;
  const obj = await env.FOTOS.get(llave);
  await obj?.body?.cancel?.();
  return Boolean(obj);
}

/**
 * POST /api/ml/piso/confirmar (#1076): todo el equipo en Soledad escanea la etiqueta `ED-` de vitrina.
 * Rechaza SIN confirmar en D1 si es UPC, no tiene imagen en R2, queda por debajo de $100 (con +ml_pct %)
 * por más de $20, o queda fuera de política de ML. Si queda en $80–$99, confirma e indica subida a $100.
 */
async function confirmarEscaneoPisoML(
  request: Request,
  env: Env,
  usuario: Usuario | null,
  correo: string,
  tienda: string,
): Promise<Response> {
  if (!usuario?.roles.includes('dueno') && tienda && tienda !== TIENDA_CENTRAL) {
    return json({ ok: false, aplica: false, motivo_codigo: 'sucursal', mensaje: 'Solo se confirman existencias de Soledad para Mercado Libre.' }, 403);
  }
  const cuerpo = (await request.json().catch(() => null)) as { codigo?: unknown } | null;
  const limpio = typeof cuerpo?.codigo === 'string' ? cuerpo.codigo.trim() : '';
  if (!limpio) {
    return json({ ok: false, aplica: false, motivo_codigo: 'vacio', mensaje: 'Escanea una etiqueta ED- de El Dolarón.' }, 400);
  }
  if (/^\d{7,14}$/.test(limpio)) {
    return json({
      ok: false, aplica: false, motivo_codigo: 'upc',
      mensaje: `Escaneaste el código de barras del fabricante (${limpio}). Escanea siempre la etiqueta ED- de El Dolarón.`,
    }, 422);
  }
  const ed = /^ed-?(\d{1,10})$/i.exec(limpio);
  const codigo = ed ? `ED-${ed[1].padStart(6, '0')}` : /^\d{1,6}$/.test(limpio) ? `ED-${limpio.padStart(6, '0')}` : limpio.toUpperCase();
  if (!/^ED-\d{1,10}$/.test(codigo)) {
    return json({
      ok: false, aplica: false, motivo_codigo: 'codigo_invalido',
      mensaje: `Código no reconocido (${limpio}). Escanea una etiqueta ED- de El Dolarón.`,
    }, 422);
  }

  const p = await env.DB.prepare(
    `select id, codigo, nombre, categoria, marca, precio, coalesce(precio_lista, 0) as precio_lista,
            estado_fisico, stock, destino, sin_inventario, estado_analisis, foto_key, talla, upc,
            existencia_confirmada_en, portada_estado
     from productos where codigo = ? and propietario = 'dolaron'`,
  ).bind(codigo).first<FilaLote>();

  const noAplica = (motivoCodigo: string, mensaje: string, status = 422, pieza?: FilaLote) => json({
    ok: false, aplica: false, motivo_codigo: motivoCodigo, mensaje,
    ...(pieza ? {
      pieza: { id: pieza.id, codigo: pieza.codigo, nombre: pieza.nombre, marca: pieza.marca, categoria: pieza.categoria, precio: pieza.precio, stock: pieza.stock },
    } : {}),
  }, status);

  if (!p) return noAplica('no_encontrada', `No aplica: ${codigo} no está registrado en El Dolarón.`, 404);
  if (p.sin_inventario || p.destino !== 'etiqueta') return noAplica('banda', `No aplica: ${p.codigo} (${p.nombre}) es banda o sin inventario; no va a Mercado Libre.`, 422, p);
  if (p.estado_analisis === 'descartado') return noAplica('descartada', `No aplica: ${p.codigo} (${p.nombre}) fue descartado.`, 422, p);
  if (p.estado_analisis !== 'listo') return noAplica('sin_revisar', `No aplica: ${p.codigo} (${p.nombre}) aún falta revisarlo en Ajustes.`, 422, p);
  if (!await tieneImagenEnR2(env, p.foto_key)) {
    return noAplica('sin_imagen', `No aplica: ${p.codigo} (${p.nombre}) no tiene imagen vinculada.`, 422, p);
  }
  if (p.stock <= 0) return noAplica('sin_stock', `No aplica: ${p.codigo} (${p.nombre}) tiene 0 existencias en Soledad.`, 422, p);
  if (p.estado_fisico !== 'nuevo') {
    return noAplica('grado', `No aplica: ${p.codigo} (${p.nombre}) es grado «${p.estado_fisico}» (solo entra nuevo).`, 422, p);
  }
  if (p.categoria === 'ropa') {
    return noAplica('ropa', `No aplica: ${p.codigo} (${p.nombre}) es ropa/calzado (requiere guía de tallas y no entra en este lote).`, 422, p);
  }
  const exclusion = motivoExclusionPolitica(p);
  if (exclusion) return noAplica('politica', `No aplica (${p.codigo} · ${p.nombre}): ${exclusion}`, 422, p);
  if (await yaPublicada(env, p.id)) {
    return noAplica('ya_publicada', `No aplica: ${p.codigo} (${p.nombre}) ya está publicada o en curso en Mercado Libre.`, 422, p);
  }

  const cfg = await config(env);
  const ev = evaluarPrecioLoteML(p.precio, cfg.ml_pct, LOTE_PRECIO_DEFECTO);
  if (!ev.aplica) {
    return noAplica(
      'precio_bajo',
      `No aplica: ${p.codigo} (${p.nombre}) vale ${pesosTexto(p.precio)} en tienda y con +${cfg.ml_pct} % sale en ${pesosTexto(ev.conComision)} (por debajo de ${pesosTexto(LOTE_PRECIO_DEFECTO)}).`,
      422, p,
    );
  }

  const ahora = new Date().toISOString();
  const { meta } = await env.DB.prepare(
    `update productos set existencia_confirmada_en = ?, existencia_confirmada_por = ?
     where id = ? and propietario = 'dolaron' and codigo = ? and stock = ? and stock > 0
       and sin_inventario = 0 and estado_analisis = 'listo' and foto_key <> ''`,
  ).bind(ahora, correo || usuario?.correo || '', p.id, p.codigo, p.stock).run();
  if (meta.changes !== 1) {
    return noAplica('cambio_concurrente', `La pieza ${p.codigo} cambió mientras se confirmaba. Escanea otra vez.`, 409, p);
  }

  const portadaLista = p.portada_estado === 'lista' || p.portada_estado === 'oficial' || Boolean(gtinDe(p.upc));
  const mensaje = ev.ajustadoAMinimo
    ? `✔ Confirmada (${p.codigo}). Tienda ${pesosTexto(p.precio)} (+${cfg.ml_pct} % = ${pesosTexto(ev.conComision)}) → sube a $100 en Mercado Libre.`
    : `✔ Confirmada (${p.codigo}) para Mercado Libre.`;

  return json({
    ok: true,
    aplica: true,
    ya_confirmada: Boolean(p.existencia_confirmada_en),
    ajustada_a_100: ev.ajustadoAMinimo,
    precio_ml_base: ev.precioBase,
    precio_con_comision: ev.conComision,
    ml_pct: cfg.ml_pct,
    portada_lista: portadaLista,
    existencia_confirmada_en: ahora,
    mensaje,
    pieza: {
      id: p.id, codigo: p.codigo, nombre: p.nombre, marca: p.marca, categoria: p.categoria,
      precio: p.precio, stock: p.stock, portada_estado: p.portada_estado,
    },
  });
}

/** GET /api/ml/piso/resumen (#1076): conteo de piezas confirmadas en piso (sin publicar) para el equipo. */
async function resumenPisoML(env: Env, usuario: Usuario | null, tienda: string): Promise<Response> {
  if (!usuario?.roles.includes('dueno') && tienda && tienda !== TIENDA_CENTRAL) {
    // #1161: motivo_codigo (como en confirmar) para que /piso diga que es solo de Soledad y no «revisa la conexión».
    return json({ error: 'Solo se consultan existencias de Soledad para Mercado Libre.', motivo_codigo: 'sucursal' }, 403);
  }
  const [inicioDia, finDia] = delDia(hoyTienda());
  const cfg = await config(env);
  const totales = await env.DB.prepare(
    `select count(*) as total,
            sum(case when p.existencia_confirmada_en >= ? and p.existencia_confirmada_en < ? then 1 else 0 end) as hoy
     from productos p left join ml_publicaciones m on m.producto_id = p.id
     where (${PUBLICABLE}) and p.existencia_confirmada_en is not null and p.categoria <> 'ropa'
       and (m.producto_id is null or (m.estado = 'error' and m.ml_item_id is null) or m.estado = 'cerrada')`,
  ).bind(inicioDia, finDia).first<{ total: number; hoy: number | null }>();

  return json({
    confirmadas_total: totales?.total ?? 0,
    confirmadas_hoy: Number(totales?.hoy ?? 0),
    ml_pct: cfg.ml_pct,
    precio_minimo: LOTE_PRECIO_DEFECTO,
    tolerancia_minimo: ML_TOLERANCIA_SUBIDA_MINIMO,
  });
}

/**
 * GET /api/ml/piso/mias (#1086): lo que la cuenta confirmó en piso y sigue confirmado (gerencia ve todo). El rastro vive en
 * `existencia_confirmada_por`, que el trigger de la migración 068 borra cuando cambia el stock: lo vendido sale de la lista.
 * `puede_editar` dice si la pantalla ofrece cambiar la existencia (la ruta de existencia vuelve a cobrar el permiso).
 */
async function misConfirmacionesPiso(env: Env, usuario: Usuario | null, correo: string, tienda: string): Promise<Response> {
  const gerencia = Boolean(usuario?.roles.includes('dueno'));
  if (!gerencia && tienda && tienda !== TIENDA_CENTRAL) return json({ error: 'Solo se consultan existencias de Soledad para Mercado Libre.', motivo_codigo: 'sucursal' }, 403);
  // ponytail: tope de 500, paginar si alguien confirma más.
  const { results } = await env.DB.prepare(
    `select id, codigo, nombre, marca, precio, stock, existencia_confirmada_en as confirmada_en, existencia_confirmada_por as confirmada_por
     from productos where propietario = 'dolaron' and existencia_confirmada_en is not null and (? or existencia_confirmada_por = ?)
     order by existencia_confirmada_en desc limit 500`,
  ).bind(gerencia ? 1 : 0, correo).all();
  return json({ piezas: results, puede_editar: puedeEditarInventario(usuario) });
}

/** POST /api/ml/piso/quitar (#1086): borra la confirmación propia (gerencia, cualquiera). No toca existencia. */
async function quitarConfirmacionPiso(request: Request, env: Env, usuario: Usuario | null, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => null)) as { id?: unknown } | null;
  const id = typeof cuerpo?.id === 'string' ? cuerpo.id : '';
  if (!id) return json({ error: 'Falta la pieza.' }, 400);
  const gerencia = usuario?.roles.includes('dueno') ? 1 : 0;
  const { meta } = await env.DB.prepare(
    `update productos set existencia_confirmada_en = null, existencia_confirmada_por = null
     where id = ? and propietario = 'dolaron' and existencia_confirmada_en is not null and (? or existencia_confirmada_por = ?)`,
  ).bind(id, gerencia, correo).run();
  return meta.changes === 1 ? json({ ok: true }) : json({ error: 'Esa confirmación ya no está o no es tuya.' }, 404);
}

/* ---------- enrutador ---------- */

/**
 * Las rutas de Mercado Libre. El permiso ya lo cobró cuentas.ts + worker.ts
 * (`/api/ml/piso/*` abierto al equipo en piso; el resto solo gerencia). Null = no es de aquí.
 */
export async function rutaML(
  request: Request,
  env: Env,
  url: URL,
  usuario: Usuario | null = null,
  correo = '',
  tienda: string = TIENDA_CENTRAL,
): Promise<Response | null> {
  const { pathname } = url;
  const metodo = request.method;
  if (pathname === '/ml/callback' && metodo === 'GET') return retorno(env, url);
  if (!pathname.startsWith('/api/ml/')) return null;

  if (pathname === '/api/ml/piso/confirmar' && metodo === 'POST') return confirmarEscaneoPisoML(request, env, usuario, correo, tienda);
  if (pathname === '/api/ml/piso/resumen' && metodo === 'GET') return resumenPisoML(env, usuario, tienda);
  if (pathname === '/api/ml/piso/mias' && metodo === 'GET') return misConfirmacionesPiso(env, usuario, correo, tienda);
  if (pathname === '/api/ml/piso/quitar' && metodo === 'POST') return quitarConfirmacionPiso(request, env, usuario, correo);

  if (pathname === '/api/ml/estado' && metodo === 'GET') return estado(env);
  if (pathname === '/api/ml/config' && metodo === 'PUT') return guardarConfig(request, env);
  if (pathname === '/api/ml/conectar' && metodo === 'GET') return conectar(env, url);
  if (pathname === '/api/ml/piezas' && metodo === 'GET') return listarPiezas(env, url);
  if (pathname === '/api/ml/ventas' && metodo === 'GET') return listarVentas(env, url);
  if (pathname === '/api/ml/guias' && metodo === 'POST') return buscarGuias(env, request);
  if (pathname === '/api/ml/guias/crear' && metodo === 'POST') return crearGuia(env, request);
  if (pathname === '/api/ml/referencia' && metodo === 'GET') return referenciaDeProducto(env, url);
  if (pathname === '/api/ml/lote/vista' && metodo === 'POST') return vistaLote(env, request);
  if (pathname === '/api/ml/lote/piso' && metodo === 'POST') return colaPisoLote(env, request);
  if (pathname === '/api/ml/lote/publicar' && metodo === 'POST') return publicarLote(env, request);
  const dePrecio = /^\/api\/ml\/(precio-referencia|precio)\/([^/]+)$/.exec(pathname);
  if (dePrecio && dePrecio[1] === 'precio-referencia' && metodo === 'GET') return precioReferenciaPublicacion(env, dePrecio[2]);
  if (dePrecio && dePrecio[1] === 'precio' && metodo === 'POST') return aplicarPrecio(env, dePrecio[2], request);
  const deGuia = /^\/api\/ml\/guia\/([^/]+)$/.exec(pathname);
  if (deGuia && metodo === 'GET') return guia(env, deGuia[1], url);
  const dePortada = /^\/api\/ml\/portada\/([^/]+)\/(regresar|reintentar)$/.exec(pathname);
  if (dePortada && metodo === 'POST') return dePortada[2] === 'regresar' ? regresarFoto(env, dePortada[1]) : reintentarPortada(env, dePortada[1]);
  const accion = /^\/api\/ml\/(preparar|publicar|pausar|reactivar)\/([^/]+)$/.exec(pathname);
  if (accion && metodo === 'POST') {
    if (accion[1] === 'preparar') return preparar(env, accion[2], request);
    if (accion[1] === 'publicar') return publicar(env, accion[2], request);
    return cambiarEstado(env, accion[2], accion[1] as 'pausar' | 'reactivar');
  }
  return null;
}
