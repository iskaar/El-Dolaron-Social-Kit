/**
 * Cajas de mayoreo (Issue #1134): cajas de tamaño y precio fijos que se arman en Soledad y se venden completas. No son cajas sorpresa:
 * se publica lo que trae cada una.
 *
 * Una caja es un bulto con `destino = 'mayoreo'` que se queda ABIERTO: al escanear cada pieza sale de la existencia de Soledad (queda
 * retenida: no se vende suelta ni se publica en Mercado Libre) y «regresar a piso» es la cancelación de siempre. Nunca se cierra ni se
 * recibe (trigger de la migración 122 y rechazos en bultos.ts), así que no cuenta para el reto de bultos ni llega a una sucursal.
 * Aquí viven las reglas propias: tope por tamaño, publicar (queda congelada y sale en el sitio) y despublicar. El manifiesto es
 * `bulto_lineas`; nada se copia.
 */
import { TIENDAS, TIENDA_CENTRAL, esTienda } from './cuentas.ts';
import { TAMANOS, MAX_IGUALES, TOPE_POR_TAMANO, DIAS_AVISO, CATEGORIA_FUERA, PALABRAS_SIN_MARCA, CONFIRMA_CADUCIDAD, esTamano as esClaveDeTamano, ahorroDe, faltasDe, dicePoco } from '../public/mayoreo-tamanos.js';
import { NOMBRE_INTERNO } from './catalogo.ts';
import { hoyTienda } from './reportes.ts';

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export const DESTINO_MAYOREO = 'mayoreo';
export type Tamano = keyof typeof TAMANOS;
export const esTamano = (valor: unknown): valor is Tamano => esClaveDeTamano(valor);
/** El destino de un bulto como se le dice a la gente: el nombre de la tienda o «Mayoreo». */
export const nombreDestino = (clave: string) => clave === DESTINO_MAYOREO ? 'Mayoreo' : esTienda(clave) ? TIENDAS[clave].nombre : clave;

/** `m` es bulto_mayoreo y `b` es bultos: la caja está en el sitio. */
const PUBLICADA = `m.publicada_en is not null and b.estado = 'abierto' and b.destino = '${DESTINO_MAYOREO}'`;
/** La pieza `p` va en una caja publicada: su foto se sirve aunque no haya existencia suelta (catalogo.ts). */
export const EN_CAJA_PUBLICADA = `exists (select 1 from bulto_lineas l join bultos b on b.id = l.bulto_id join bulto_mayoreo m on m.bulto_id = b.id
  where l.producto_id = p.id and l.quitada_en is null and ${PUBLICADA})`;

/**
 * Lo que el catálogo del sitio pide para enseñar una pieza (foto y nombre que no sea interno) y, además, que el nombre diga algo: con marca
 * o con al menos PALABRAS_SIN_MARCA palabras. Son funciones porque catalogo.ts importa de aquí: NOMBRE_INTERNO se lee al llamar, no al cargar.
 */
const PALABRAS = `(length(trim(p.nombre)) - length(replace(trim(p.nombre), ' ', '')) + 1)`;
const nombreInterno = () => `(${NOMBRE_INTERNO})`;
const noPresentable = () => `(p.foto_key = '' or ${nombreInterno()} or (trim(p.marca) = '' and ${PALABRAS} < ${PALABRAS_SIN_MARCA}))`;

interface LineaCaja {
  producto_id: string; codigo: string; nombre: string; marca: string; cantidad: number; precio: number; categoria: string; estado_fisico: string;
  sin_foto: number; nombre_interno: number;
}
const lineasDeCaja = async (env: Env, bultoId: string) => (await env.DB.prepare(
  `select l.producto_id, p.codigo, p.nombre, p.marca, l.cantidad, p.precio, p.categoria, p.estado_fisico, (p.foto_key = '') as sin_foto, ${nombreInterno()} as nombre_interno
   from bulto_lineas l join productos p on p.id = l.producto_id where l.bulto_id = ? and l.quitada_en is null order by l.creado_en, l.id`)
  .bind(bultoId).all<LineaCaja>()).results;

interface FilaCaja { tamano: Tamano; precio: number | null; piezas: number | null; publicada_en: string | null; transicion: string }
const filaDe = (env: Env, bultoId: string) => env.DB.prepare('select tamano, precio, piezas, publicada_en, transicion from bulto_mayoreo where bulto_id = ?')
  .bind(bultoId).first<FilaCaja>();

/**
 * La caja como la ve la pantalla del personal: su tamaño con las medidas, si está publicada y hace cuántos días, y lo que le falta o le
 * sobra para publicarse (`faltas`, vacío = lista). null si el bulto no es una caja de mayoreo.
 */
export async function estadoDeCaja(env: Env, bulto: { id: string; estado: string }) {
  const m = await filaDe(env, bulto.id);
  if (!m) return null;
  const t = TAMANOS[m.tamano];
  const publicada = !!m.publicada_en && bulto.estado === 'abierto';
  const dias = publicada ? Math.max(0, Math.floor((Date.now() - Date.parse(m.publicada_en!)) / 86_400_000)) : 0;
  return {
    tamano: m.tamano, nombre: t.nombre, piezas_meta: t.piezas, valor_min: t.valor_min, valor_max: t.valor_max,
    precio: publicada ? m.precio! : t.precio, publicada, publicada_en: publicada ? m.publicada_en : null, dias, avisar: publicada && dias >= DIAS_AVISO,
    faltas: publicada || bulto.estado !== 'abierto' ? [] : faltasDe(m.tamano, await lineasDeCaja(env, bulto.id)),
  };
}

/**
 * Las dos sentencias que abren una caja, para un solo batch. El tope por tamaño va en la misma sentencia que crea el bulto: dos personas
 * a la vez no pasan las dos. Si el tope ya se alcanzó no se inserta nada (cero filas no aborta): quien llama revisa que el bulto exista.
 */
export const sentenciasAbrir = (env: Env, a: { id: string; folio: string; tamano: Tamano; correo: string; ahora: string }): D1PreparedStatement[] => [
  env.DB.prepare(`insert into bultos (id, folio, origen, destino, creado_por, creado_en)
    select ?1, ?2, '${TIENDA_CENTRAL}', '${DESTINO_MAYOREO}', ?3, ?4
    where (select count(*) from bulto_mayoreo m join bultos b on b.id = m.bulto_id where m.tamano = ?5 and b.estado = 'abierto') < ?6`)
    .bind(a.id, a.folio, a.correo, a.ahora, a.tamano, TOPE_POR_TAMANO),
  env.DB.prepare(`insert into bulto_mayoreo (bulto_id, tamano) select ?1, ?2 where exists (select 1 from bultos where id = ?1 and destino = '${DESTINO_MAYOREO}')`)
    .bind(a.id, a.tamano),
];

/** El rechazo cuando ya están abiertas todas las cajas que se permiten de ese tamaño: dice cuáles son. */
export async function rechazoPorTope(env: Env, tamano: Tamano): Promise<Response> {
  const { results } = await env.DB.prepare(`select b.folio from bulto_mayoreo m join bultos b on b.id = m.bulto_id
    where m.tamano = ? and b.estado = 'abierto' order by b.creado_en, b.folio`).bind(tamano).all<{ folio: string }>();
  return json({ error: `Ya hay ${results.length} ${TAMANOS[tamano].plural} sin vender (${results.map((r) => r.folio).join(', ')}) y el máximo es ${TOPE_POR_TAMANO}. Vende una o regrésala a piso antes de abrir otra.` }, 409);
}

/** ¿Es del mismo tamaño la caja que ya existe con ese id? Para contestar igual al reintento de «abrir». */
export const esDeTamano = async (env: Env, bultoId: string, tamano: Tamano) => (await filaDe(env, bultoId))?.tamano === tamano;

/**
 * Antes de meter una pieza a una caja en armado: lo que ya se sabe que no podría publicarse se rechaza al escanear, con la pieza en la mano.
 * Es una lectura (no protege contra dos escaneos a la vez); quien decide es `publicar`. null = puede entrar.
 */
export async function rechazoAlAgregar(env: Env, bulto: { id: string }, productoId: string, cantidad: number): Promise<string | null> {
  const m = await filaDe(env, bulto.id);
  if (!m) return null;
  if (m.publicada_en) return MENSAJE_CONGELADA;
  const p = await env.DB.prepare(`select p.codigo, p.nombre, p.marca, p.precio, p.categoria, p.estado_fisico, (p.foto_key = '') as sin_foto, ${nombreInterno()} as nombre_interno
    from productos p where p.id = ?`).bind(productoId)
    .first<{ codigo: string; nombre: string; marca: string; precio: number; categoria: string; estado_fisico: string; sin_foto: number; nombre_interno: number }>();
  if (!p) return null;
  const nombre = p.nombre.trim() || p.codigo;
  if (p.categoria === CATEGORIA_FUERA) return `${nombre} es despensa: no entra a una caja de mayoreo.`;
  if (p.estado_fisico === 'caducado') return `${nombre} está caducada: no entra a una caja de mayoreo.`;
  if (!p.nombre.trim()) return `${p.codigo} no tiene nombre: el manifiesto no diría qué es. Corrígela antes de meterla.`;
  if (!(p.precio > 0)) return `${nombre} no tiene precio: corrígela antes de meterla.`;
  if (p.sin_foto) return `${nombre} no tiene foto: la lista de la caja se publica con fotos. Tómale foto antes de meterla.`;
  if (p.nombre_interno || dicePoco(p)) return `«${nombre}» no le dice al cliente qué es: ponle marca o un nombre más completo antes de meterla.`;
  const lineas = await lineasDeCaja(env, bulto.id);
  const t = TAMANOS[m.tamano], lleva = lineas.reduce((n, l) => n + l.cantidad, 0);
  if (lleva + cantidad > t.piezas) return `La ${t.nombre.toLowerCase()} ya lleva ${lleva} de ${t.piezas} piezas: para cambiar una, quita otra primero.`;
  const iguales = lineas.filter((l) => l.producto_id === productoId).reduce((n, l) => n + l.cantidad, 0);
  if (iguales + cantidad > MAX_IGUALES) return `La caja ya lleva ${iguales} de ${nombre} y el máximo es ${MAX_IGUALES} iguales.`;
  return null;
}

export const MENSAJE_CONGELADA = 'La caja ya está publicada: lo anunciado es lo que trae. Despublícala para cambiarle piezas.';
export const esCongelada = (error: unknown) => String(error).includes('caja de mayoreo publicada');

const UNIDADES = '(select coalesce(sum(l.cantidad), 0) from bulto_lineas l where l.bulto_id = ?1 and l.quitada_en is null)';
const VALOR = '(select coalesce(sum(l.cantidad * p.precio), 0) from bulto_lineas l join productos p on p.id = l.producto_id where l.bulto_id = ?1 and l.quitada_en is null)';

/**
 * Publicar: la caja queda congelada, con su precio guardado, y sale en el sitio. Las reglas (piezas exactas, valor en el rango, máximo de
 * iguales, sin despensa, caducadas, sin nombre, sin precio, sin foto o con un nombre que no dice qué es) van DENTRO de la sentencia que publica: una pieza que entre o cambie de precio
 * entre la lectura y la escritura no deja publicada una caja que no cumple. Cero filas no aborta, así que el resultado se lee después.
 * Repetirlo deja lo mismo (`ya_estaba`). `rechazo` lleva `faltas`, con exactamente qué falta o sobra.
 * `sinCaducidad`: quien publica confirma que revisó la caja y ninguna pieza trae fecha de caducidad. El sistema no guarda esas fechas, así
 * que no puede comprobarlo: sin la confirmación no publica, y `publicada_por` dice quién la dio.
 */
export async function publicar(env: Env, bulto: { id: string; estado: string }, correo: string, sinCaducidad: boolean): Promise<{ rechazo?: Response; ya_estaba: boolean }> {
  const m = await filaDe(env, bulto.id);
  if (!m) return { rechazo: json({ error: 'Ese bulto no es una caja de mayoreo.' }, 409), ya_estaba: false };
  if (bulto.estado !== 'abierto') return { rechazo: json({ error: 'Esa caja ya se canceló: sus piezas volvieron a piso.' }, 409), ya_estaba: false };
  if (m.publicada_en) return { ya_estaba: true };
  if (!sinCaducidad) {
    const faltas = faltasDe(m.tamano, await lineasDeCaja(env, bulto.id));   // primero lo que se arregla en la caja
    return { ya_estaba: false, rechazo: json(faltas.length ? { error: `Todavía no se puede publicar. ${faltas.join(' ')}`, faltas }
      : { error: `Falta confirmar antes de publicar: «${CONFIRMA_CADUCIDAD}»`, falta_confirmar: 'caducidad' }, 409) };
  }
  const t = TAMANOS[m.tamano], token = crypto.randomUUID();
  await env.DB.prepare(`update bulto_mayoreo set precio = ?2, piezas = ?3, publicada_por = ?4, publicada_en = ?5, transicion = ?6, retirada_por = null, retirada_en = null
    where bulto_id = ?1 and publicada_en is null
      and exists (select 1 from bultos where id = ?1 and estado = 'abierto' and destino = '${DESTINO_MAYOREO}')
      and ${UNIDADES} = ?3 and ${VALOR} between ?7 and ?8
      and not exists (select 1 from bulto_lineas l join productos p on p.id = l.producto_id where l.bulto_id = ?1 and l.quitada_en is null
        and (p.categoria = '${CATEGORIA_FUERA}' or p.estado_fisico = 'caducado' or p.precio <= 0 or trim(p.nombre) = '' or ${noPresentable()}))
      and not exists (select 1 from bulto_lineas l where l.bulto_id = ?1 and l.quitada_en is null group by l.producto_id having sum(l.cantidad) > ?9)`)
    .bind(bulto.id, t.precio, t.piezas, correo, new Date().toISOString(), token, t.valor_min, t.valor_max, MAX_IGUALES).run();
  const despues = await filaDe(env, bulto.id);
  if (despues?.publicada_en) return { ya_estaba: despues.transicion !== token };
  const faltas = faltasDe(m.tamano, await lineasDeCaja(env, bulto.id));
  return { ya_estaba: false, rechazo: json(faltas.length
    ? { error: `Todavía no se puede publicar. ${faltas.join(' ')}`, faltas }
    : { error: 'La caja cambió mientras se publicaba. Intenta otra vez.' }, 409) };
}

/** Despublicar: sale del sitio y vuelve a ser editable. Sus piezas siguen retenidas en la caja. Repetirlo deja lo mismo. */
export async function despublicar(env: Env, bulto: { id: string }, correo: string): Promise<{ rechazo?: Response; ya_estaba: boolean }> {
  const m = await filaDe(env, bulto.id);
  if (!m) return { rechazo: json({ error: 'Ese bulto no es una caja de mayoreo.' }, 409), ya_estaba: false };
  if (!m.publicada_en) return { ya_estaba: true };
  const r = await env.DB.prepare(`update bulto_mayoreo set precio = null, piezas = null, publicada_por = null, publicada_en = null, retirada_por = ?2, retirada_en = ?3
    where bulto_id = ?1 and publicada_en is not null`).bind(bulto.id, correo, new Date().toISOString()).run();
  return { ya_estaba: r.meta.changes === 0 };
}

/** Lo que el manifiesto declara de la condición. Lo demás va sin nota: A es el valor por omisión al capturar, no una promesa de «nuevo». */
const CONDICION: Record<string, string> = { danado: 'Con daño', liquidacion: 'Liquidación' };

interface Fila {
  folio: string; origen: string; tamano: Tamano; precio_caja: number; codigo: string; nombre: string; marca: string; talla: string | null; categoria: string;
  precio: number; precio_lista: number; estado_fisico: string; foto_key: string; cantidad: number;
}
/**
 * Las cajas publicadas para el sitio (GET /api/catalogo/cajas): sin ids, correos, fechas internas ni existencias. Importes en centavos.
 * `precio` es el que se guardó al publicar; `valor` es lo que cuestan hoy sus piezas en tienda y `ahorro` el % entero entre los dos.
 */
export async function cajasPublicas(env: Env, origen: string) {
  // Sin límite propio: las vivas están acotadas por el tope por tamaño.
  const { results } = await env.DB.prepare(`select b.folio, b.origen, m.tamano, m.precio as precio_caja, p.codigo, p.nombre, p.marca, p.talla, p.categoria, p.precio,
      p.precio_lista, p.estado_fisico, p.foto_key, sum(l.cantidad) as cantidad
    from bulto_mayoreo m join bultos b on b.id = m.bulto_id
    join bulto_lineas l on l.bulto_id = b.id and l.quitada_en is null join productos p on p.id = l.producto_id
    where ${PUBLICADA}
    group by b.id, p.id order by m.publicada_en desc, b.id, p.precio desc, p.codigo`).all<Fila>();
  const cajas = new Map<string, Fila[]>();
  for (const f of results) cajas.set(f.folio, [...(cajas.get(f.folio) ?? []), f]);
  return [...cajas].map(([folio, filas]) => {
    const suma = (de: (f: Fila) => number) => filas.reduce((n, f) => n + de(f) * f.cantidad, 0);
    const valor = suma((f) => f.precio), { tamano, precio_caja: precio } = filas[0];
    return {
      folio, tamano, nombre: TAMANOS[tamano].nombre, tienda: esTienda(filas[0].origen) ? TIENDAS[filas[0].origen].nombre : '', piezas: suma(() => 1),
      // Una pieza sin precio de lista conocido cuenta a precio de tienda: la suma nunca infla el ahorro.
      precio_lista: suma((f) => Math.max(f.precio_lista, f.precio)), valor, precio, ahorro: ahorroDe(valor, precio),
      manifiesto: filas.map((f) => ({
        codigo: f.codigo, nombre: f.nombre, marca: f.marca, talla: f.talla ?? null, categoria: f.categoria, condicion: CONDICION[f.estado_fisico] ?? null,
        cantidad: f.cantidad, precio: f.precio, precio_lista: f.precio_lista > f.precio ? f.precio_lista : 0,
        foto: f.foto_key && /^ED-\d{1,10}$/.test(f.codigo) ? `${origen}/api/catalogo/foto/${f.codigo}` : null,
      })),
    };
  });
}

// ---- Cobro por folio en la caja registradora (parte 2 de #1134) ----

/** Un ticket con una caja de mayoreo solo lleva cajas de mayoreo: su precio fijo no se junta con piezas sueltas, descuentos, promos ni pedidos. */
export const MENSAJE_CAJA_SOLA = 'La caja de mayoreo se cobra sola, en su propio ticket: sin piezas sueltas, descuento ni pedido.';

export interface CajaCobrable { bulto_id: string; folio: string; tamano: Tamano; nombre: string; precio: number; piezas: number; publicacion: string }
type RechazoDeCaja = { ok: false; error: string; status: number; es_bulto?: true };

/**
 * La caja de un folio ya normalizado (BU-XXXXX), si se puede cobrar en `tienda`: publicada, sin vender y en la tienda donde se armó. Si no,
 * el rechazo dice por qué; `es_bulto` = el folio es de un bulto a sucursal (la caja registradora conserva su aviso de siempre).
 * Es una lectura: quien decide es el batch de la venta (`ventaDeCajas`).
 */
export async function cajaParaCobrar(env: Env, folio: string, tienda: string): Promise<{ ok: true; caja: CajaCobrable } | RechazoDeCaja> {
  const f = await env.DB.prepare(`select b.id as bulto_id, b.folio, b.origen, b.destino, b.estado, m.tamano, m.precio, m.piezas, m.publicada_en, m.transicion as publicacion,
      exists (select 1 from mayoreo_ventas v where v.bulto_id = b.id) as vendida
    from bultos b left join bulto_mayoreo m on m.bulto_id = b.id where b.folio = ?`).bind(folio)
    .first<{ bulto_id: string; folio: string; origen: string; destino: string; estado: string; tamano: Tamano | null; precio: number | null; piezas: number | null;
      publicada_en: string | null; publicacion: string | null; vendida: number }>();
  const no = (error: string, status = 409): RechazoDeCaja => ({ ok: false, error, status });
  if (!f) return no(`No existe la caja ${folio}. Revisa el folio.`, 404);
  if (f.destino !== DESTINO_MAYOREO || !f.tamano) return { ...no(`${folio} es un bulto, no una caja de mayoreo: se recibe en «Bultos».`), es_bulto: true };
  if (f.vendida) return no(`La caja ${folio} ya se vendió.`);
  if (f.estado !== 'abierto') return no(`La caja ${folio} se regresó a piso: ya no se vende completa. Sus piezas se cobran sueltas.`);
  if (!f.publicada_en || !f.precio || !f.piezas) return no(`La caja ${folio} todavía no está publicada. Publícala en «Bultos» antes de cobrarla.`);
  if (f.origen !== tienda) return no(`Las cajas de mayoreo se cobran en ${nombreDestino(f.origen)}, donde están.`);
  return { ok: true, caja: { bulto_id: f.bulto_id, folio: f.folio, tamano: f.tamano, nombre: TAMANOS[f.tamano].nombre, precio: f.precio, piezas: f.piezas, publicacion: f.publicacion ?? '' } };
}

/**
 * Reparte el precio fijo de una caja entre sus renglones, en proporción a su precio de tienda y en centavos enteros: la suma de
 * `precio × cantidad` da EXACTAMENTE `total`. Los centavos que sobran del redondeo hacia abajo (menos de uno por unidad) se suben a los
 * primeros renglones; si ninguno los absorbe completos (todos llevan 2 o 3 unidades), se aparta una unidad en un renglón propio. Por eso una
 * devolución o cancelación por pieza regresa lo que esa pieza costó dentro de la caja.
 */
export function repartir<T extends { precio: number; cantidad: number }>(lineas: T[], total: number): T[] {
  const valor = lineas.reduce((n, l) => n + l.precio * l.cantidad, 0);
  const unidades = lineas.reduce((n, l) => n + l.cantidad, 0);
  // Sin valor de tienda (no pasa en una caja publicada: se publicó con su valor en el rango) se reparte parejo por unidad.
  const partes = lineas.map((l) => ({ ...l, precio: valor > 0 ? Math.floor((l.precio * total) / valor) : Math.floor(total / Math.max(1, unidades)) }));
  let resto = total - partes.reduce((n, l) => n + l.precio * l.cantidad, 0);
  for (const l of partes) {
    const sube = Math.floor(resto / l.cantidad);
    l.precio += sube;
    resto -= sube * l.cantidad;
  }
  if (resto > 0) {
    const i = partes.findIndex((l) => l.cantidad > 1);   // con un renglón de una unidad el resto ya habría quedado en 0
    if (i < 0) return partes;   // sin renglones: nada que repartir
    partes[i] = { ...partes[i], cantidad: partes[i].cantidad - 1 };
    partes.splice(i + 1, 0, { ...partes[i], cantidad: 1, precio: partes[i].precio + resto });
  }
  return partes;
}

export interface LineaDeCaja { producto_id: string; codigo: string; nombre: string; precio: number; cantidad: number; sinInventario: false; propietario: string }
export interface VentaDeCajas {
  cajas: CajaCobrable[];
  /** Un renglón por pieza, con el precio fijo de su caja ya repartido: su suma es lo que se cobra. */
  lineas: LineaDeCaja[];
  sentencias(a: { ventaId: string; correo: string; ahora: string }): D1PreparedStatement[];
}

/**
 * Lo que una venta de cajas de mayoreo escribe, para el MISMO batch que inserta la venta. `folios` ya normalizados.
 *
 * Por caja van dos sentencias. La primera la saca de la venta: el bulto pasa a `cancelado` con `transicion = 'venta:<id>'`, solo si sigue
 * abierto y publicado con la MISMA publicación, precio y piezas que se leyeron (cero filas no aborta). La segunda la liga a la venta y es el
 * candado: lee el precio de la caja solo si ESTA venta fue la que la sacó; si no, llega nulo, `mayoreo_ventas.precio` es NOT NULL y el batch
 * completo se deshace. Dos cajas registradoras con la misma caja: una cobra y la otra no escribe nada.
 *
 * Existencia: las piezas ya salieron de `productos.stock` al armar la caja y ahí se quedan. No se suman y restan en este batch porque daría
 * lo mismo: en `movimientos_existencia` el bulto cancelado cuenta como regreso (+) y la venta como salida (−), y la suma sigue siendo el stock.
 * Los renglones de la venta entran en una sola sentencia (json_each): una caja grande son 100 piezas y el batch no crece con ellas.
 */
export async function ventaDeCajas(env: Env, folios: string[], tienda: string): Promise<({ ok: true } & VentaDeCajas) | RechazoDeCaja> {
  if (new Set(folios).size !== folios.length) return { ok: false, status: 400, error: 'La misma caja de mayoreo está dos veces en el ticket.' };
  const cajas: CajaCobrable[] = [];
  const lineas: LineaDeCaja[] = [];
  for (const folio of folios) {
    const r = await cajaParaCobrar(env, folio, tienda);
    if (!r.ok) return r;
    const { results } = await env.DB.prepare(`select l.producto_id, p.codigo, p.nombre, p.precio, p.propietario, sum(l.cantidad) as cantidad
      from bulto_lineas l join productos p on p.id = l.producto_id where l.bulto_id = ? and l.quitada_en is null
      group by p.id order by p.precio desc, p.codigo`).bind(r.caja.bulto_id)
      .all<{ producto_id: string; codigo: string; nombre: string; precio: number; propietario: string; cantidad: number }>();
    // Publicada = congelada (triggers de la migración 122): las piezas de hoy son las que se anunciaron. Si no cuadran, no se cobra a ciegas.
    if (results.reduce((n, l) => n + l.cantidad, 0) !== r.caja.piezas)
      return { ok: false, status: 409, error: `La caja ${folio} no trae las ${r.caja.piezas} piezas con que se publicó. Despublícala y revísala en «Bultos».` };
    cajas.push(r.caja);
    lineas.push(...repartir(results, r.caja.precio).map((l) => ({ ...l, sinInventario: false as const })));
  }
  return {
    ok: true, cajas, lineas,
    sentencias: ({ ventaId, correo, ahora }) => [
      env.DB.prepare(`insert into venta_lineas (venta_id, producto_id, codigo, nombre, precio, cantidad, propietario)
        select ?1, json_extract(value, '$.producto_id'), json_extract(value, '$.codigo'), json_extract(value, '$.nombre'),
          json_extract(value, '$.precio'), json_extract(value, '$.cantidad'), json_extract(value, '$.propietario') from json_each(?2)`)
        .bind(ventaId, JSON.stringify(lineas.map(({ producto_id, codigo, nombre, precio, cantidad, propietario }) => ({ producto_id, codigo, nombre, precio, cantidad, propietario })))),
      ...cajas.flatMap((c) => [
        env.DB.prepare(`update bultos set estado = 'cancelado', cancelado_por = ?2, cancelado_en = ?3, transicion = ?4
          where id = ?1 and estado = 'abierto' and destino = '${DESTINO_MAYOREO}'
            and exists (select 1 from bulto_mayoreo m where m.bulto_id = bultos.id and m.publicada_en is not null and m.transicion = ?5 and m.precio = ?6 and m.piezas = ?7)`)
          .bind(c.bulto_id, correo, ahora, `venta:${ventaId}`, c.publicacion, c.precio, c.piezas),
        env.DB.prepare(`insert into mayoreo_ventas (bulto_id, venta_id, precio, piezas)
          values (?1, ?2, (select m.precio from bulto_mayoreo m join bultos b on b.id = m.bulto_id
            where b.id = ?1 and b.estado = 'cancelado' and b.transicion = ?3), ?4)`)
          .bind(c.bulto_id, ventaId, `venta:${ventaId}`, c.piezas),
      ]),
    ],
  };
}

/** El aborto del candado de `ventaDeCajas`: la caja ya no estaba a la venta cuando el batch llegó. */
export const esCajaNoDisponible = (error: unknown) => String(error).includes('mayoreo_ventas');

// ---- Reglas de Isaac del 20/12/2026 para la venta de cajas de mayoreo ----

/** Regla 2: por ahora una caja de mayoreo no da Dolarones ni se paga con Dolarones (cuenta, código del portal o de WhatsApp, vale o cupón impreso). */
export const MENSAJE_CAJA_SIN_DOLARONES = 'La caja de mayoreo no da Dolarones y no se paga con Dolarones: cóbrala sin socio, sin código y sin vale.';
/** Regla 3: se vende como dice su manifiesto; no se devuelven piezas sueltas. */
export const MENSAJE_CAJA_SIN_PIEZAS = 'Una caja de mayoreo no se devuelve por pieza ni en cupón. Si no coincide con su lista, se cambia o se reembolsa la caja completa dentro de 7 días: usa «Devolver la caja completa».';
/** Regla 3: el cambio o reembolso de la caja completa vale dentro de 7 días de tienda. */
export const PLAZO_CAJA_DIAS = 7;
export const MENSAJE_CAJA_FUERA_DE_PLAZO = 'Pasaron más de 7 días: la caja de mayoreo ya no se cambia ni se reembolsa.';   // = PLAZO_CAJA_DIAS (la guía cita el texto)
/** Regla 4: se recoge (y por tanto se regresa) donde se armó y se vendió. */
export const MENSAJE_CAJA_OTRA_TIENDA = 'La caja de mayoreo se cambia o se reembolsa en Soledad, donde se vendió.';

/** Las cajas de mayoreo que se cobraron en la venta `ventaId` (vacío si es una venta normal): para el ticket y la ventana del ticket. */
export async function cajasDeVenta(env: Env, ventaId: string): Promise<{ folio: string; nombre: string; piezas: number }[]> {
  const { results } = await env.DB.prepare(`select b.folio, m.tamano, v.piezas from mayoreo_ventas v join bultos b on b.id = v.bulto_id
    join bulto_mayoreo m on m.bulto_id = b.id where v.venta_id = ? order by b.folio`).bind(ventaId).all<{ folio: string; tamano: string; piezas: number }>();
  return results.map((f) => ({ folio: f.folio, nombre: esTamano(f.tamano) ? TAMANOS[f.tamano].nombre : 'Caja', piezas: f.piezas }));
}

/** ¿La venta fue de cajas de mayoreo? */
export const esVentaDeCajas = async (env: Env, ventaId: string) =>
  !!(await env.DB.prepare('select 1 as x from mayoreo_ventas where venta_id = ? limit 1').bind(ventaId).first());

/**
 * Días de tienda entre la venta y hoy (regla 3). Como el plazo de devoluciones (devoluciones.ts `fueraDePlazo`), la fecha de la venta es la más
 * antigua entre `creado_en` (la manda la caja) y `registrado_en` (la pone el servidor), pero se cuentan días de tienda (`hoyTienda`), no
 * bloques de 24 h: una caja vendida el lunes se cambia hasta el lunes siguiente. Sin fecha legible se trata como fuera de plazo.
 */
export function diasDeTiendaDesde(creadoEn: string, registradoEn: string, ahoraMs: number): number {
  const fechas = [creadoEn, registradoEn].map((f) => Date.parse(f)).filter(Number.isFinite);
  if (!fechas.length) return Infinity;
  return Math.round((Date.parse(hoyTienda(ahoraMs)) - Date.parse(hoyTienda(Math.min(...fechas)))) / 86_400_000);
}

/**
 * Regla 3 para devolver la caja completa (cancelaciones.ts): null si procede; si no, por qué. Solo aplica a ventas de cajas de mayoreo.
 * Fuera de los 7 días de tienda no hay cambio ni reembolso, y se regresa en la tienda donde se vendió (Soledad, regla 4): ahí vuelven sus piezas.
 */
export async function rechazoDevolverCaja(env: Env, ventaId: string, tienda: string, ahoraMs = Date.now()): Promise<string | null> {
  if (!await esVentaDeCajas(env, ventaId)) return null;
  const v = await env.DB.prepare('select creado_en, registrado_en, tienda from ventas where id = ?').bind(ventaId)
    .first<{ creado_en: string; registrado_en: string; tienda: string }>();
  if (!v) return null;
  if (tienda !== (v.tienda || TIENDA_CENTRAL)) return MENSAJE_CAJA_OTRA_TIENDA;
  return diasDeTiendaDesde(v.creado_en, v.registrado_en, ahoraMs) > PLAZO_CAJA_DIAS ? MENSAJE_CAJA_FUERA_DE_PLAZO : null;
}
