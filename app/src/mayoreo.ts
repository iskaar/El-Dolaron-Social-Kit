/**
 * Cajas de mayoreo (Issue #1134): cajas de tamaño y precio fijos que se arman en Soledad y se venden completas. No son cajas sorpresa:
 * se publica lo que trae cada una.
 *
 * Una caja es un bulto con `destino = 'mayoreo'` que se queda ABIERTO: al escanear cada pieza sale de la existencia de Soledad (queda
 * retenida: no se vende suelta ni se publica en Mercado Libre) y «regresar a piso» es la cancelación de siempre. Nunca se cierra ni se
 * recibe (trigger de la migración 102 y rechazos en bultos.ts), así que no cuenta para el reto de bultos ni llega a una sucursal.
 * Aquí viven las reglas propias: tope por tamaño, publicar (queda congelada y sale en el sitio) y despublicar. El manifiesto es
 * `bulto_lineas`; nada se copia.
 */
import { TIENDAS, TIENDA_CENTRAL, esTienda } from './cuentas.ts';
import { TAMANOS, MAX_IGUALES, TOPE_POR_TAMANO, DIAS_AVISO, CATEGORIA_FUERA, PALABRAS_SIN_MARCA, CONFIRMA_CADUCIDAD, esTamano as esClaveDeTamano, ahorroDe, faltasDe, dicePoco } from '../public/mayoreo-tamanos.js';
import { NOMBRE_INTERNO } from './catalogo.ts';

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
