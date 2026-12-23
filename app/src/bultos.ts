/**
 * Bultos (Issue #795, R4 de #793): la mercancía se captura y etiqueta en Soledad, se arma un bulto escaneando cada etiqueta, se cierra y
 * se sella con su folio impreso; al llegar, la sucursal escribe o escanea el folio y sus piezas entran a su existencia.
 *
 * Estados: abierto → cerrado (en camino) → recibido; un bulto abierto se puede cancelar (todo vuelve al origen). Un traspaso (#1141, traspasos.ts)
 * es un bulto de una pieza: gerencia lo cierra «no llegó» y por eso su trigger (migración 101) deja pasar cerrado → cancelado solo a esos bultos.
 * Una caja de mayoreo (#1134, mayoreo.ts) es un bulto con destino 'mayoreo' que se queda abierto: aquí solo se arma, se publica y se cancela.
 * Cada escritura de existencia va en el mismo batch que su renglón del bulto. Lo que no se puede garantizar con filas modificadas
 * (D1 no aborta con cero filas) lo garantizan los triggers de la migración 077 y las sentencias que comparan el token de la
 * transición (`bultos.transicion`): un reintento no mueve existencia dos veces.
 */
import { TIENDAS, TIENDA_CENTRAL, esTienda, leerUsuario, type Usuario } from './cuentas.ts';
import { folioEnCaminoSql, sentenciasMover, unidadesEn } from './existencias.ts';
import { avisarDueno } from './avisos.ts';
import { conciliarSeguro } from './mercadolibre.ts';
import { COMPROMISOS_SQL, libreSql } from './venta-en-mano.ts';
import { DESTINO_MAYOREO, MENSAJE_CONGELADA, esCongelada, esDeTamano, esTamano, estadoDeCaja, despublicar, nombreDestino, publicar, rechazoAlAgregar, rechazoPorTope, sentenciasAbrir } from './mayoreo.ts';
import { esGenerico } from '../public/venta.js';
import { ORIGEN_SITIO } from './catalogo.ts';
import { DIAS_BULTO_ATRASADO, diasDesde } from '../public/bultos-lista.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

// Sin 0, O, 1, I: el folio se escribe a mano. Empieza con BU- para que no se confunda con un código de pieza (ED-000123, o solo dígitos),
// con un pedido (P-17) ni con un socio (DC-/DP-); si se escanea en la venta, la caja avisa que es un bulto.
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PATRON_FOLIO = /^BU-[A-HJ-NP-Z2-9]{5}$/;
export const nuevoFolio = () => `BU-${[...crypto.getRandomValues(new Uint8Array(5))].map((b) => ALFABETO[b & 31]).join('')}`;
/** Lo que se escribió o escaneó, como folio: mayúsculas, con o sin guion. null si no tiene la forma. */
export function leerFolio(texto: unknown): string | null {
  const limpio = String(texto ?? '').trim().toUpperCase().replace(/\s+/g, '');
  const folio = /^BU[A-Z0-9]{5}$/.test(limpio) ? `BU-${limpio.slice(2)}` : limpio;
  return PATRON_FOLIO.test(folio) ? folio : null;
}

interface Bulto {
  id: string; folio: string; origen: string; destino: string; estado: string; creado_por: string; creado_en: string;
  cerrado_por: string | null; cerrado_en: string | null; recibido_por: string | null; recibido_en: string | null;
  cancelado_por: string | null; cancelado_en: string | null; transicion: string;
}
const COLUMNAS = 'id, folio, origen, destino, estado, creado_por, creado_en, cerrado_por, cerrado_en, recibido_por, recibido_en, cancelado_por, cancelado_en, transicion';
const nombreTienda = nombreDestino;   // una tienda o «Mayoreo» (#1134)
const esMayoreo = (b: { destino: string }) => b.destino === DESTINO_MAYOREO;
const NO_SE_RECIBE = 'Ese folio es de una caja de mayoreo: no se recibe en una tienda. Se vende completa en Soledad.';
const porFolio = (env: Env, folio: string) => env.DB.prepare(`select ${COLUMNAS} from bultos where folio = ?`).bind(folio).first<Bulto>();

interface Linea { id: string; producto_id: string; codigo: string; nombre: string; precio: number; cantidad: number; creado_en: string; vendida?: number }
const lineasDe = async (env: Env, bultoId: string) => (await env.DB.prepare(
  `select l.id, l.producto_id, p.codigo, p.nombre, p.precio, l.cantidad, l.creado_en from bulto_lineas l join productos p on p.id = l.producto_id
   where l.bulto_id = ? and l.quitada_en is null order by l.creado_en, l.id`).bind(bultoId).all<Linea>()).results;

/**
 * Sobrantes y faltantes (#978): cada diferencia es un bulto de una pieza, ya recibido, que la pasa entre las dos tiendas del bulto original.
 * El vínculo con ese bulto es su `transicion` (`diferencia:<folio>`): así el historial, los triggers y las sumas son los de siempre.
 */
const DIFERENCIA = 'diferencia:';
interface Diferencia { id: string; tipo: 'sobro' | 'falto'; producto_id: string; codigo: string; nombre: string; por: string; en: string }
const diferenciasDe = async (env: Env, b: Bulto) => (await env.DB.prepare(
  `select d.id, case when d.destino = ? then 'sobro' else 'falto' end as tipo, l.producto_id, p.codigo, p.nombre, d.recibido_por as por, d.recibido_en as en
   from bultos d join bulto_lineas l on l.bulto_id = d.id join productos p on p.id = l.producto_id
   where d.transicion = ? and d.estado = 'recibido' order by d.recibido_en, d.id`).bind(b.destino, DIFERENCIA + b.folio).all<Diferencia>()).results;

/**
 * Recibir pieza por pieza (#982): cada escaneo pasa UN renglón del bulto a una «parte», un bulto de una pieza ya recibido con folio
 * `<folio>/<8 letras>` (leerFolio no lo acepta: no se abre, recibe ni cancela). Al moverse el renglón, «en camino», existencias e historial
 * salen de las mismas sumas de siempre, y recibir el resto por folio solo suma lo que quedó. El rango por folio usa su índice único.
 * #1082: una parte también la crea una venta en caja (`transicion = 'venta:<id>'`, `vendida`): la unidad entró a la tienda y salió en ese mismo cobro.
 */
const partesDe = async (env: Env, b: Bulto) => (await env.DB.prepare(
  `select l.id, l.producto_id, p.codigo, p.nombre, p.precio, l.cantidad, l.creado_en, d.transicion like 'venta:%' as vendida
   from bultos d join bulto_lineas l on l.bulto_id = d.id join productos p on p.id = l.producto_id
   where d.folio > ? and d.folio < ? and d.estado = 'recibido' order by d.recibido_en desc, d.id`)
  .bind(`${b.folio}/`, `${b.folio}0`).all<Linea>()).results;   // '0' es el carácter que sigue a '/'

/**
 * Bulto contado (#1217): gerencia lo manda cerrado con solo el número de piezas, sin escanearlas; nace `cerrado` y sin renglones. La cuenta vive en
 * `transicion` (`sinlista:<n>`), como la marca de las diferencias. Cada pieza sale de la existencia del origen al escanearla en la sucursal.
 */
const SIN_LISTA = 'sinlista:';
const MAX_CONTADAS = 999;
const contadasDe = (b: { transicion: string }) => Number(/^sinlista:(\d+)/.exec(b.transicion)?.[1] ?? 0);

/** El bulto como lo ve la pantalla: sin tokens, con nombres de tienda, piezas y valor (centavos, a precio de hoy). */
async function vista(env: Env, b: Bulto, conLineas: boolean, paraGerencia = false) {
  const pendientes = await lineasDe(env, b.id);
  const partes = await partesDe(env, b);
  const lineas = [...pendientes.map((l) => ({ ...l, recibida: b.estado === 'recibido', vendida: false })), ...partes.map((l) => ({ ...l, recibida: true, vendida: l.vendida === 1 }))];
  // #798: en un bulto recibido, lo que hay AHORA de cada pieza en la tienda destino: es la `esperado` del ajuste de faltante o sobrante.
  const ajustable = conLineas && b.estado === 'recibido'
    ? await Promise.all(lineas.map(async (l) => ({ ...l, existencia_destino: await unidadesEn(env, b.destino, l.producto_id) }))) : lineas;
  const contadas = contadasDe(b);   // #1217: las que se contaron al salir; los renglones son solo las ya escaneadas
  const piezas = contadas || lineas.reduce((n, l) => n + l.cantidad, 0);
  const valor = lineas.reduce((n, l) => n + l.cantidad * l.precio, 0);
  const { transicion: _t, ...publico } = b;
  const mayoreo = esMayoreo(b) ? await estadoDeCaja(env, b) : null;
  return {
    ...publico, origen_nombre: nombreTienda(b.origen), destino_nombre: nombreTienda(b.destino), piezas, valor: contadas ? null : valor,
    ...(contadas && paraGerencia ? { contado: true } : {}),
    recibidas: lineas.reduce((n, l) => n + (l.recibida ? l.cantidad : 0), 0),
    vendidas: lineas.reduce((n, l) => n + (l.vendida ? l.cantidad : 0), 0),
    ...(mayoreo ? { mayoreo } : {}),   // #1134: solo en una caja de mayoreo
    // T3-05 (#1161): cuánto lleva en camino un bulto cerrado; pasado DIAS_BULTO_ATRASADO, la pantalla lo resalta (no vence solo).
    ...(b.estado === 'cerrado' ? { dias_en_camino: diasDesde(b.cerrado_en), atrasado: diasDesde(b.cerrado_en) >= DIAS_BULTO_ATRASADO } : {}),
    ...(conLineas ? { lineas: ajustable } : {}),
    ...(conLineas && b.estado === 'recibido' ? { diferencias: await diferenciasDe(env, b) } : {}),
    etiqueta: { folio: b.folio, destino: nombreTienda(b.destino), origen: nombreTienda(b.origen), piezas,
      fecha: new Date(mayoreo?.publicada_en ?? b.cerrado_en ?? b.creado_en).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', day: '2-digit', month: '2-digit', year: 'numeric' }),
      // #1134: la caja de mayoreo lleva además un QR a su página del sitio (siempre el de producción, también desde el sandbox).
      ...(mayoreo ? { tamano: mayoreo.nombre, qr: `${ORIGEN_SITIO}/mayoreo?caja=${b.folio}` } : {}) },
  };
}

/** Lo que impide a esta tienda abrir o recibir el bulto (otra tienda, abierto, cancelado); null si es suyo y está cerrado o recibido. */
function noEsDeAqui(b: Bulto, tienda: string, esDueno: boolean): Response | null {
  if (esMayoreo(b)) return json({ error: NO_SE_RECIBE }, 409);
  // Solo la tienda destino o gerencia; una tienda equivocada recibe un rechazo que dice a dónde va.
  if (b.destino !== tienda && !esDueno) return json({ error: `Ese bulto va a ${nombreTienda(b.destino)}, no a esta tienda.`, destino: b.destino }, 409);
  if (b.estado === 'abierto') return json({ error: 'Ese bulto todavía no está cerrado: en Soledad aún lo están armando.' }, 409);
  if (b.estado === 'cancelado') return json({ error: 'Ese bulto se canceló: sus piezas volvieron a la tienda de origen.' }, 409);
  return null;
}
/** El bulto de un folio escrito o escaneado, si esta tienda puede abrirlo; si no, el rechazo que dice por qué. */
async function bultoDeAqui(env: Env, texto: unknown, tienda: string, esDueno: boolean): Promise<Bulto | Response> {
  const folio = leerFolio(texto);
  if (!folio) return json({ error: 'Escribe el folio del bulto (BU- y cinco caracteres).' }, 400);
  const b = await porFolio(env, folio);
  if (!b) return json({ error: `No existe el bulto ${folio}. Revisa el folio.` }, 404);
  return noEsDeAqui(b, tienda, esDueno) ?? b;
}

/**
 * «Terminé de revisar» (#1081): un solo aviso a gerencia con lo que falta por recibir (un renglón por pieza) y lo escaneado que no venía en el
 * bulto. No escribe nada: el bulto no guarda que se revisó (pediría una columna).
 */
const CORTE_AVISO = 40;
const recortar = (items: string[]) => items.length > CORTE_AVISO ? [...items.slice(0, CORTE_AVISO), `y ${items.length - CORTE_AVISO} más`] : items;
async function revisado(env: Env, ctx: ExecutionContext, request: Request, c: Record<string, unknown>, tienda: string, esDueno: boolean): Promise<Response> {
  const crudas = c.rechazadas ?? [];
  const invalida = json({ error: 'Lista de códigos rechazados inválida.' }, 400);
  if (!Array.isArray(crudas) || crudas.length > 100 || crudas.some((x) => typeof x !== 'string')) return invalida;
  const rechazadas = [...new Set((crudas as string[]).map((x) => x.toUpperCase().replace(/\s+/g, '')))];
  if (!rechazadas.every((x) => /^[A-Z0-9-]{1,24}$/.test(x))) return invalida;
  const b = await bultoDeAqui(env, c.folio, tienda, esDueno);
  if (b instanceof Response) return b;
  const faltan = new Map<string, { codigo: string; nombre: string; n: number }>();
  if (b.estado === 'cerrado') {
    for (const l of await lineasDe(env, b.id)) faltan.set(l.producto_id, { codigo: l.codigo, nombre: l.nombre, n: (faltan.get(l.producto_id)?.n ?? 0) + l.cantidad });
  }
  const contadas = b.estado === 'cerrado' ? contadasDe(b) : 0;
  const piezas = contadas ? contadas - (await partesDe(env, b)).length : [...faltan.values()].reduce((n, l) => n + l.n, 0);
  if (!piezas && !rechazadas.length) return json({ avisado: false });
  const texto = [`Bulto ${b.folio}, de ${nombreTienda(b.origen)} a ${nombreTienda(b.destino)}: la tienda terminó de revisarlo.`];
  // Por código: dos renglones armados en el mismo milisegundo no tienen un orden propio.
  if (piezas && contadas) texto.push(`Faltan ${piezas} de las ${contadas} piezas contadas al salir (no se escanearon al armar: no se sabe cuáles).`);
  else if (piezas) texto.push(`Faltan (${piezas}): ${recortar([...faltan.values()].sort((a, b) => a.codigo.localeCompare(b.codigo)).map((l) => `${l.codigo} ${l.nombre} ×${l.n}`)).join('; ')}.`);
  if (rechazadas.length) texto.push(`No venían (${rechazadas.length}): ${recortar(rechazadas).join(', ')}.`);
  avisarDueno(env, ctx, request, `Bulto revisado con diferencias: ${nombreTienda(b.destino)}`, texto.join('\n'), { frase: 'Revísalo en', ruta: '/bultos' });
  return json({ avisado: true, faltan: piezas, rechazadas: rechazadas.length });
}

/** Piezas que salen de la existencia del origen o vuelven a ella al quitar una línea: lo que dice la línea marcada por este intento. */
const devolverLinea = (env: Env, origen: string, lineaId: string, token: string, ahora: string) => {
  const marcada = '(select cantidad from bulto_lineas where id = ?1 and quitada_intento = ?2)';
  return origen === TIENDA_CENTRAL
    ? env.DB.prepare(`update productos set stock = stock + ${marcada}, actualizado_en = ?3
        where id = (select producto_id from bulto_lineas where id = ?1 and quitada_intento = ?2)`).bind(lineaId, token, ahora)
    : env.DB.prepare(`update existencia_tienda set unidades = unidades + ${marcada}, actualizado_en = ?3
        where tienda = ?4 and producto_id = (select producto_id from bulto_lineas where id = ?1 and quitada_intento = ?2)`).bind(lineaId, token, ahora, origen);
};

/**
 * Todas las unidades activas del bulto entran a `tienda` en un solo batch, solo si ESTE intento fue el que cambió el estado del bulto
 * (token de `transicion` y estado esperado). Recibir suma al destino; cancelar regresa al origen.
 */
export function entrarAlBulto(env: Env, b: Pick<Bulto, 'id'>, tienda: string, token: string, estado: 'recibido' | 'cancelado', ahora: string): D1PreparedStatement[] {
  const propio = `exists (select 1 from bultos where id = ?1 and transicion = ?2 and estado = '${estado}')`;
  const activas = '(select coalesce(sum(l.cantidad), 0) from bulto_lineas l where l.bulto_id = ?1 and l.producto_id = ##.producto_id and l.quitada_en is null)';
  if (tienda === TIENDA_CENTRAL) {
    return [env.DB.prepare(`update productos set stock = stock + ${activas.replace('##.producto_id', 'productos.id')}, actualizado_en = ?3
      where id in (select producto_id from bulto_lineas where bulto_id = ?1 and quitada_en is null) and ${propio}`).bind(b.id, token, ahora)];
  }
  return [
    env.DB.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en)
      select distinct l.producto_id, ?4, 0, ?3 from bulto_lineas l where l.bulto_id = ?1 and l.quitada_en is null and ${propio}
      on conflict (producto_id, tienda) do nothing`).bind(b.id, token, ahora, tienda),
    env.DB.prepare(`update existencia_tienda set unidades = unidades + ${activas.replace('##.producto_id', 'existencia_tienda.producto_id')}, actualizado_en = ?3
      where tienda = ?4 and producto_id in (select producto_id from bulto_lineas where bulto_id = ?1 and quitada_en is null) and ${propio}`)
      .bind(b.id, token, ahora, tienda),
  ];
}

export const conciliar = (env: Env, ctx: ExecutionContext, productoIds: string[], tiendas: string[]) => {
  // Solo Soledad publica en Mercado Libre: meter la última unidad a un bulto la pausa por la conciliación que ya existe.
  if (tiendas.includes(TIENDA_CENTRAL) && productoIds.length) ctx.waitUntil(conciliarSeguro(env, { productoIds: [...new Set(productoIds)] }));
};

const normalizarCodigo = (texto: unknown) => {
  const limpio = String(texto ?? '').trim().toUpperCase();
  return /^\d+$/.test(limpio) ? `ED-${limpio.padStart(6, '0')}` : limpio;
};

export interface PiezaBulto { id: string; codigo: string; nombre: string }
/** La pieza de un código escaneado, si puede viajar en un bulto; si no, el rechazo que dice por qué. La usan armar y las diferencias. */
export async function piezaQueViaja(env: Env, texto: unknown): Promise<PiezaBulto | Response> {
  const codigo = normalizarCodigo(texto);
  if (leerFolio(codigo)) return json({ error: 'Eso es el folio de un bulto, no una pieza.' }, 400);
  const pieza = await env.DB.prepare(`select id, codigo, nombre, sin_inventario, propietario, estado_analisis from productos where codigo = ?`)
    .bind(codigo).first<PiezaBulto & { sin_inventario: number; propietario: string; estado_analisis: string }>();
  if (!pieza || pieza.estado_analisis === 'descartado') return json({ error: `Código no encontrado: ${codigo}` }, 404);
  if (pieza.sin_inventario === 1) return json({ error: `${pieza.nombre || pieza.codigo} es de banda o bote: no cuenta existencia y viaja en el bulto sin escanear.` }, 409);
  // Isaac, 14/11 (#793): la mercancía de FEP se vende solo en Soledad.
  if (pieza.propietario !== 'dolaron') return json({ error: 'La mercancía de FEP se vende solo en Soledad: no viaja a sucursales.' }, 409);
  return pieza;
}

/**
 * Sobró o faltó una pieza en un bulto recibido (#978, solo gerencia). Sobró: pasa de la tienda de origen a la de destino. Faltó porque se
 * quedó en el origen: regresa. Todo en un batch, así que la suma de las tiendas se conserva; el UUID es el id del bulto de una pieza y un
 * reintento choca con su llave. Si la tienda que entrega no la tiene, el trigger aborta y no queda renglón.
 */
async function registrarDiferencia(env: Env, ctx: ExecutionContext, b: Bulto, c: Record<string, unknown>, correo: string): Promise<Response> {
  const id = String(c.id ?? '');
  const { tipo } = c;
  if (!UUID.test(id) || (tipo !== 'sobro' && tipo !== 'falto')) return json({ error: 'Diferencia inválida.' }, 400);
  if (esMayoreo(b)) return json({ error: 'Una caja de mayoreo no tiene sobrantes ni faltantes: no se recibe en una tienda.' }, 409);
  if (b.estado !== 'recibido' || b.transicion.startsWith(DIFERENCIA)) return json({ error: 'Solo un bulto recibido tiene sobrantes o faltantes.' }, 409);
  const pieza = await piezaQueViaja(env, c.codigo);
  if (pieza instanceof Response) return pieza;
  const [de, a] = tipo === 'sobro' ? [b.origen, b.destino] : [b.destino, b.origen];
  const marca = DIFERENCIA + b.folio;
  const previa = () => env.DB.prepare('select b.transicion, b.origen, l.producto_id from bultos b left join bulto_lineas l on l.bulto_id = b.id where b.id = ?')
    .bind(id).first<{ transicion: string; origen: string; producto_id: string | null }>();
  const repetida = async (p: { transicion: string; origen: string; producto_id: string | null }) =>
    p.transicion === marca && p.origen === de && p.producto_id === pieza.id
      ? json({ ...(await vista(env, b, true)), repetido: true }) : json({ error: 'Ese identificador ya es de otro movimiento.' }, 409);
  const antes = await previa();
  if (antes) return repetida(antes);

  for (let intento = 0; intento < 6; intento += 1) {
    const ahora = new Date().toISOString();
    try {
      await env.DB.batch([
        env.DB.prepare('insert into bultos (id, folio, origen, destino, creado_por, creado_en) values (?, ?, ?, ?, ?, ?)').bind(id, nuevoFolio(), de, a, correo, ahora),
        env.DB.prepare('insert into bulto_lineas (id, bulto_id, producto_id, cantidad, creado_por, creado_en) values (?, ?, ?, 1, ?, ?)')
          .bind(crypto.randomUUID(), id, pieza.id, correo, ahora),
        ...sentenciasMover(env, de, pieza.id, -1, ahora),
        env.DB.prepare(`update bultos set estado = 'cerrado', cerrado_por = ?, cerrado_en = ? where id = ?`).bind(correo, ahora, id),
        env.DB.prepare(`update bultos set estado = 'recibido', recibido_por = ?, recibido_en = ?, transicion = ? where id = ?`).bind(correo, ahora, marca, id),
        ...sentenciasMover(env, a, pieza.id, 1, ahora),
      ]);
    } catch (error) {
      const texto = String(error);
      if (/stock insuficiente|existencia insuficiente/.test(texto)) return sinExistencia(env, b, tipo, pieza, de);
      if (texto.includes('pieza sin existencia contable')) return json({ error: 'Esa pieza se acaba de descartar o ya no cuenta existencia.' }, 409);
      if (!/UNIQUE|PRIMARY/i.test(texto)) throw error;
      const ganada = await previa();   // el mismo id en paralelo; si no, chocó el folio y se sortea otro
      if (ganada) return repetida(ganada);
      continue;
    }
    conciliar(env, ctx, [pieza.id], [de, a]);
    return json({ ...(await vista(env, b, true)), movida: { codigo: pieza.codigo, nombre: pieza.nombre } }, 201);
  }
  return json({ error: 'No se pudo asignar un folio. Intenta otra vez.' }, 503);
}

/** La tienda que entrega no la tiene. Un sobrante que nada compromete se puede agregar aparte, con corrección: `agregable` trae lo que la pantalla necesita. */
async function sinExistencia(env: Env, b: Bulto, tipo: 'sobro' | 'falto', pieza: PiezaBulto, de: string): Promise<Response> {
  const nombre = pieza.nombre || pieza.codigo;
  if (tipo === 'falto') return json({ error: `${nombre} ya no tiene existencia en ${nombreTienda(de)}: se vendió o ya se corrigió.` }, 409);
  // La misma regla de «La tengo en la mano»; aquí no hay folio de venta, así que su primer bind (un id de ajuste) nunca coincide.
  const estado = await env.DB.prepare(`select ${folioEnCaminoSql('?1')} as folio, case when ${libreSql(pieza.codigo).replaceAll('?', '?1')} then 1 else 0 end as libre`)
    .bind(pieza.id).first<{ folio: string | null; libre: number }>();
  if (estado?.folio) return json({ error: `${nombre} va en el bulto ${estado.folio}: recíbelo o corrígelo ahí; no es un sobrante de este.` }, 409);
  if (!estado?.libre) return json({ error: `${nombre} está en un apartado, en una venta de Mercado Libre por atender o en una cancelación pendiente: resuélvelo primero.` }, 409);
  return json({ error: `En el sistema no hay ${nombre} en ${nombreTienda(de)}.`,
    agregable: { producto_id: pieza.id, codigo: pieza.codigo, nombre, tienda: b.destino, esperado: await unidadesEn(env, b.destino, pieza.id) } }, 409);
}

/** Un renglón de una sola unidad de un bulto cerrado, listo para pasar a una «parte». */
interface TomaBulto { id: string; bulto_id: string; folio: string; origen: string }

/**
 * Las sentencias que pasan UN renglón (`linea`) de su bulto cerrado a una «parte» recibida (#982) y suman la unidad a la existencia de `tienda`.
 * `a.id` es el id de la parte (el UUID del escaneo, o uno nuevo por unidad en una venta, #1082) y `a.transicion` dice quién la hizo: 'parte' al
 * escanear o `venta:<id>` al cobrar. Si el renglón ya no está (otra computadora, el folio completo u otra caja lo ganó) no se mueve nada y cerrar
 * la parte vacía aborta TODO el batch de quien llama (trigger bulto_no_vacio). La última unidad deja el bulto recibido.
 */
function sentenciasParte(
  env: Env, linea: TomaBulto, a: { id: string; tienda: string; productoId: string; correo: string; ahora: string; transicion: string },
): D1PreparedStatement[] {
  return [
    env.DB.prepare('insert into bultos (id, folio, origen, destino, creado_por, creado_en) values (?, ?, ?, ?, ?, ?)')
      .bind(a.id, `${linea.folio}/${a.id.slice(0, 8)}`, linea.origen, a.tienda, a.correo, a.ahora),
    env.DB.prepare(`update bulto_lineas set bulto_id = ? where id = ? and bulto_id = ? and quitada_en is null
      and exists (select 1 from bultos where id = ? and estado = 'cerrado')`).bind(a.id, linea.id, linea.bulto_id, linea.bulto_id),
    env.DB.prepare(`update bultos set estado = 'cerrado', cerrado_por = ?, cerrado_en = ? where id = ?`).bind(a.correo, a.ahora, a.id),
    env.DB.prepare(`update bultos set estado = 'recibido', recibido_por = ?, recibido_en = ?, transicion = ? where id = ?`).bind(a.correo, a.ahora, a.transicion, a.id),
    ...sentenciasMover(env, a.tienda, a.productoId, 1, a.ahora),
    // La última pieza recibe el bulto.
    env.DB.prepare(`update bultos set estado = 'recibido', recibido_por = ?, recibido_en = ?, transicion = ? where id = ? and estado = 'cerrado'
      and not exists (select 1 from bulto_lineas where bulto_id = ? and quitada_en is null)`).bind(a.correo, a.ahora, a.id, linea.bulto_id, linea.bulto_id),
  ];
}

/**
 * Una pieza escaneada a cuenta de un bulto contado (#1217): sale del origen y entra a la tienda en el mismo batch, en una parte como las de #982.
 * Si el bulto ya no está cerrado (otra computadora escaneó la última) la parte no nace y el renglón aborta todo; sin existencia en el origen aborta el trigger.
 */
function sentenciasContada(
  env: Env, b: Bulto, a: { id: string; tienda: string; productoId: string; correo: string; ahora: string },
): D1PreparedStatement[] {
  return [
    env.DB.prepare(`insert into bultos (id, folio, origen, destino, creado_por, creado_en)
      select ?, ?, ?, ?, ?, ? where exists (select 1 from bultos where id = ? and estado = 'cerrado')`)
      .bind(a.id, `${b.folio}/${a.id.slice(0, 8)}`, b.origen, a.tienda, a.correo, a.ahora, b.id),
    env.DB.prepare('insert into bulto_lineas (id, bulto_id, producto_id, cantidad, creado_por, creado_en) values (?, ?, ?, 1, ?, ?)')
      .bind(crypto.randomUUID(), a.id, a.productoId, a.correo, a.ahora),
    ...sentenciasMover(env, b.origen, a.productoId, -1, a.ahora),
    env.DB.prepare(`update bultos set estado = 'cerrado', cerrado_por = ?, cerrado_en = ? where id = ?`).bind(a.correo, a.ahora, a.id),
    env.DB.prepare(`update bultos set estado = 'recibido', recibido_por = ?, recibido_en = ?, transicion = 'parte' where id = ?`).bind(a.correo, a.ahora, a.id),
    ...sentenciasMover(env, a.tienda, a.productoId, 1, a.ahora),
    // La última de las contadas recibe el bulto; su marca se queda para que siga diciendo cuántas salieron.
    env.DB.prepare(`update bultos set estado = 'recibido', recibido_por = ?, recibido_en = ? where id = ? and estado = 'cerrado'
      and (select count(*) from bultos where folio > ? and folio < ? and estado = 'recibido') >= ?`)
      .bind(a.correo, a.ahora, b.id, `${b.folio}/`, `${b.folio}0`, contadasDe(b)),
  ];
}

/** Escanear una pieza al recibir (#982): entra a `tienda` si viene en un bulto en camino hacia ella. El UUID del escaneo es el id de su parte. */
async function recibirPieza(
  request: Request, env: Env, ctx: ExecutionContext, c: Record<string, unknown>, correo: string, tienda: string,
): Promise<Response> {
  const id = String(c.id ?? '');
  if (!UUID.test(id)) return json({ error: 'Escaneo inválido.' }, 400);
  const pieza = await piezaQueViaja(env, c.codigo);
  if (pieza instanceof Response) return pieza;
  const preferido = leerFolio(c.folio) ?? '';   // el bulto de la pieza anterior: si la pieza viene en varios, se sigue con ese
  const respuesta = async (folio: string, repetido: boolean) => json({
    ...(await vista(env, (await porFolio(env, folio))!, true)), repetido, entro: { codigo: pieza.codigo, nombre: pieza.nombre } }, repetido ? 200 : 201);

  for (let intento = 0; intento < 6; intento += 1) {
    const previa = await env.DB.prepare('select b.folio, b.destino, l.producto_id from bultos b left join bulto_lineas l on l.bulto_id = b.id where b.id = ?')
      .bind(id).first<{ folio: string; destino: string; producto_id: string | null }>();
    if (previa) return previa.folio.includes('/') && previa.destino === tienda && previa.producto_id === pieza.id
      ? respuesta(previa.folio.split('/')[0], true) : json({ error: 'Ese identificador ya es de otro movimiento.' }, 409);

    // #1217: con un bulto contado abierto en la pantalla, la pieza entra a cuenta de él si el origen la tiene; si no, se busca en los bultos con lista.
    const abierto = preferido ? await porFolio(env, preferido) : null;
    if (c.avisar !== true && abierto && contadasDe(abierto) && abierto.estado === 'cerrado' && abierto.destino === tienda
      && await unidadesEn(env, abierto.origen, pieza.id) > 0) {
      try {
        await env.DB.batch(sentenciasContada(env, abierto, { id, tienda, productoId: pieza.id, correo, ahora: new Date().toISOString() }));
      } catch (error) {
        if (!/bulto no abierto|FOREIGN KEY|stock insuficiente|existencia insuficiente|UNIQUE|PRIMARY/i.test(String(error))) throw error;
        continue;
      }
      conciliar(env, ctx, [pieza.id], [abierto.origen, tienda]);
      return respuesta(abierto.folio, false);
    }

    // La pantalla arma de una en una; un renglón de varias unidades (API) no se parte: se recibe por folio.
    const linea = await env.DB.prepare(`select l.id, b.id as bulto_id, b.folio, b.origen from bulto_lineas l join bultos b on b.id = l.bulto_id
      where l.producto_id = ? and l.quitada_en is null and l.cantidad = 1 and b.estado = 'cerrado' and b.destino = ?
      order by b.folio = ? desc, b.cerrado_en, l.creado_en, l.id limit 1`)
      .bind(pieza.id, tienda, preferido).first<{ id: string; bulto_id: string; folio: string; origen: string }>();
    if (!linea) {
      const nombre = pieza.nombre || pieza.codigo;
      const error = `${nombre} (${pieza.codigo}) no viene en lo que falta por recibir en esta tienda. Compara la etiqueta y apártala para gerencia.`;
      if (c.avisar === true) {
        avisarDueno(env, ctx, request, `Pieza que no viene en bulto: ${nombreTienda(tienda)}`,
          `${pieza.codigo} · ${nombre}: se escaneó al recibir y no viene en ningún bulto en camino. No se movió existencia.`, { frase: 'Revísalo en', ruta: '/bultos' });
        return json({ error, avisado: true }, 409);
      }
      return json({ error, sobra: { codigo: pieza.codigo, nombre } }, 409);
    }
    if (c.avisar === true) return json({ error: 'Esa pieza ya viene en un bulto en camino: escanéala otra vez.' }, 409);
    const ahora = new Date().toISOString();
    try {
      await env.DB.batch(sentenciasParte(env, linea, { id, tienda, productoId: pieza.id, correo, ahora, transicion: 'parte' }));
    } catch (error) {
      if (!/bulto vacio|UNIQUE|PRIMARY/i.test(String(error))) throw error;
      continue;
    }
    conciliar(env, ctx, [pieza.id], [tienda]);
    return respuesta(linea.folio, false);
  }
  return json({ error: 'Otra computadora está recibiendo lo mismo. Escanéala otra vez.' }, 409);
}

/**
 * Vender sin recibir (#1082): en el cobro de una tienda, una pieza con existencia 0 ahí que viene en bultos SELLADOS hacia esa misma tienda se
 * recibe y se vende en el mismo batch (cada unidad pasa a una parte con `transicion = 'venta:<id>'`, luego la baja normal de la venta la descuenta).
 * Solo con existencia exactamente 0 (decisión de Isaac, «por ahora»); con más, la venta no toca el bulto. Un bulto abierto o de otra tienda no cuenta.
 * Una pieza única comprometida (apartado, orden de Mercado Libre, cancelación pendiente) tampoco: es la misma regla de «La tengo en la mano»; un
 * genérico SK/CR no lleva esos candados (#993). Lecturas, sin decidir nada: lo que protege es el batch (sentenciasParte).
 */
type PlanDeBulto = Map<string, TomaBulto[]>;

/** Los renglones de una unidad en bultos cerrados hacia `tienda`, por pieza, los más viejos primero (como recibirPieza). */
async function renglonesSellados(env: Env, tienda: string, ids: string[]): Promise<Map<string, TomaBulto[]>> {
  const porPieza = new Map<string, TomaBulto[]>();
  if (!ids.length) return porPieza;
  const { results } = await env.DB.prepare(`select l.id, l.producto_id, b.id as bulto_id, b.folio, b.origen from bulto_lineas l join bultos b on b.id = l.bulto_id
    where l.producto_id in (${ids.map(() => '?').join(',')}) and l.quitada_en is null and l.cantidad = 1 and b.estado = 'cerrado' and b.destino = ?
    order by b.cerrado_en, l.creado_en, l.id`).bind(...ids, tienda).all<TomaBulto & { producto_id: string }>();
  for (const r of results) porPieza.set(r.producto_id, [...(porPieza.get(r.producto_id) ?? []), r]);
  return porPieza;
}

/** ¿Aplica la regla a esta pieza? Existencia 0 en la tienda, de inventario y sin compromisos fuera del bulto. */
async function aplicaVenderDeBulto(env: Env, tienda: string, productoId: string): Promise<boolean> {
  if (await unidadesEn(env, tienda, productoId) !== 0) return false;
  const p = await env.DB.prepare('select codigo, sin_inventario from productos where id = ?').bind(productoId).first<{ codigo: string | null; sin_inventario: number }>();
  if (!p || p.sin_inventario === 1) return false;
  return esGenerico(p.codigo) || !!(await env.DB.prepare(`select 1 as x where ${COMPROMISOS_SQL}`).bind(productoId, productoId, productoId).first());
}

/** Para /api/existencia: de qué bulto sellado hacia esta tienda se cobraría la pieza y cuántas unidades vienen (null si la regla no aplica). */
export async function delBulto(env: Env, tienda: string, productoId: string): Promise<{ folio: string; unidades: number } | null> {
  const tomas = (await renglonesSellados(env, tienda, [productoId])).get(productoId);
  return tomas?.length && await aplicaVenderDeBulto(env, tienda, productoId) ? { folio: tomas[0].folio, unidades: tomas.length } : null;
}

/** Por pieza del ticket (se suma lo pedido en todos los renglones), las unidades que la venta recibiría; solo si alcanzan para todo lo pedido. */
export async function planDeBulto(
  env: Env, tienda: string, lineas: { producto_id: string; cantidad: number; sinInventario: boolean }[],
): Promise<PlanDeBulto> {
  const pedidas = new Map<string, number>();
  for (const l of lineas) if (!l.sinInventario) pedidas.set(l.producto_id, (pedidas.get(l.producto_id) ?? 0) + l.cantidad);
  const plan: PlanDeBulto = new Map();
  for (const [id, tomas] of await renglonesSellados(env, tienda, [...pedidas.keys()]))
    if (tomas.length >= pedidas.get(id)! && await aplicaVenderDeBulto(env, tienda, id)) plan.set(id, tomas.slice(0, pedidas.get(id)));
  return plan;
}

/**
 * T3-05 (#1161): cuántos bultos cerrados vienen hacia esta tienda y cuántos llevan DIAS_BULTO_ATRASADO o más, para la franja de avisos de la caja.
 * Sin los traspasos: esos ya salen en la franja como «traspaso en camino» (traspasos.ts). Las partes (`folio/…`) nunca están cerradas.
 */
export async function bultosPorRecibir(env: Env, tienda: string): Promise<{ por_recibir: number; atrasados: number }> {
  if (!esTienda(tienda)) return { por_recibir: 0, atrasados: 0 };
  const limite = new Date(Date.now() - DIAS_BULTO_ATRASADO * 86_400_000).toISOString();
  const r = await env.DB.prepare(`select count(*) as por_recibir, coalesce(sum(cerrado_en <= ?), 0) as atrasados from bultos
    where estado = 'cerrado' and destino = ? and transicion not like 'traspaso:%'`).bind(limite, tienda).first<{ por_recibir: number; atrasados: number }>();
  return { por_recibir: r?.por_recibir ?? 0, atrasados: r?.atrasados ?? 0 };
}

/** Las sentencias del plan, para el batch de la venta ANTES de su baja normal: cada unidad es una parte nueva ligada a la venta y a quien cobra. */
export const sentenciasDeBulto = (env: Env, plan: PlanDeBulto, a: { ventaId: string; correo: string; tienda: string; ahora: string }): D1PreparedStatement[] =>
  [...plan].flatMap(([productoId, tomas]) => tomas.flatMap((t) =>
    sentenciasParte(env, t, { id: crypto.randomUUID(), tienda: a.tienda, productoId, correo: a.correo, ahora: a.ahora, transicion: `venta:${a.ventaId}` })));

/**
 * Abrir una caja de mayoreo (#1134): siempre sale de Soledad y lleva su tamaño. El UUID es su id, así que un reintento devuelve la misma;
 * el tope por tamaño se decide en la sentencia que la crea (mayoreo.ts).
 */
async function abrirCaja(env: Env, id: string, tamano: unknown, correo: string): Promise<Response> {
  if (!esTamano(tamano)) return json({ error: 'Escoge el tamaño de la caja: chica, mediana o grande.' }, 400);
  const porId = () => env.DB.prepare(`select ${COLUMNAS} from bultos where id = ?`).bind(id).first<Bulto>();
  const repetida = async (p: Bulto) => esMayoreo(p) && p.creado_por === correo && await esDeTamano(env, p.id, tamano)
    ? json(await vista(env, p, true)) : json({ error: 'Ese identificador ya es de otro bulto.' }, 409);
  const previo = await porId();
  if (previo) return repetida(previo);
  for (let intento = 0; intento < 6; intento += 1) {
    try {
      await env.DB.batch(sentenciasAbrir(env, { id, folio: nuevoFolio(), tamano, correo, ahora: new Date().toISOString() }));
    } catch (error) {
      if (!/UNIQUE|PRIMARY/i.test(String(error))) throw error;
      const ganado = await porId();   // el mismo id en paralelo; si no, chocó el folio y se sortea otro
      if (ganado) return repetida(ganado);
      continue;
    }
    const creado = await porId();
    return creado ? json(await vista(env, creado, true), 201) : rechazoPorTope(env, tamano);
  }
  return json({ error: 'No se pudo asignar un folio. Intenta otra vez.' }, 503);
}

export async function rutaBultos(
  request: Request, env: Env, ctx: ExecutionContext, url: URL, usuario: Usuario | null, correo: string, tienda: string,
): Promise<Response> {
  const ruta = url.pathname.replace(/\/$/, '');
  const metodo = request.method;
  const cuerpo = async () => (metodo === 'GET' ? {} : await request.json().catch(() => ({}))) as Record<string, unknown>;
  const persona = await leerUsuario(env, correo);
  const esDueno = !!persona?.activo && persona.roles.includes('dueno');

  // ---- Recibir: dueño y cajero con PIN en la computadora de la sucursal (permiso CAJA) ----
  if (ruta === '/api/bultos/entrantes' && metodo === 'GET') {
    // #1081: abrir un bulto por su folio (solo lectura: se recibe pieza por pieza) y ver lo que esta tienda recibió esta semana.
    if (url.searchParams.has('folio')) {
      const b = await bultoDeAqui(env, url.searchParams.get('folio'), tienda, esDueno);
      return b instanceof Response ? b : json(await vista(env, b, true));
    }
    if (url.searchParams.get('recibidos') === '1') {
      const desde = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
      const { results } = await env.DB.prepare(`select ${COLUMNAS} from bultos where estado = 'recibido' and destino = ? and recibido_en >= ?
        and folio not like '%/%' and transicion not like '${DIFERENCIA}%' order by recibido_en desc limit 50`).bind(tienda, desde).all<Bulto>();
      return json(await Promise.all(results.map((b) => vista(env, b, false))));
    }
    const { results } = await env.DB.prepare(`select ${COLUMNAS} from bultos where estado = 'cerrado' and destino = ? order by cerrado_en`).bind(tienda).all<Bulto>();
    return json(await Promise.all(results.map((b) => vista(env, b, false, esDueno))));
  }
  if (ruta === '/api/bultos/recibir-pieza' && metodo === 'POST') return recibirPieza(request, env, ctx, await cuerpo(), correo, tienda);
  if (ruta === '/api/bultos/revisado' && metodo === 'POST') return revisado(env, ctx, request, await cuerpo(), tienda, esDueno);
  if (ruta === '/api/bultos/recibir' && metodo === 'POST') {
    const b = await bultoDeAqui(env, (await cuerpo()).folio, tienda, esDueno);
    if (b instanceof Response) return b;
    const folio = b.folio;
    if (b.estado === 'cerrado') {
      // #1081: dar por buena toda la caja sin escanear es de gerencia; la caja abre el bulto y escanea sus piezas. Lo que no aparezca es un faltante (#978).
      if (!esDueno) return json({ error: 'Solo gerencia recibe un bulto completo sin escanear: escanea sus piezas. Si no puedes, avisa a gerencia.' }, 403);
      // #1217: un bulto contado no tiene renglones pendientes: esto lo cierra con lo ya escaneado y no suma nada. Conserva su cuenta.
      const contadas = contadasDe(b);
      const token = `${contadas ? `${SIN_LISTA}${contadas}:` : ''}${crypto.randomUUID()}`, ahora = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare(`update bultos set estado = 'recibido', recibido_por = ?, recibido_en = ?, transicion = ? where id = ? and estado = 'cerrado'`)
          .bind(correo, ahora, token, b.id),
        ...entrarAlBulto(env, b, b.destino, token, 'recibido', ahora),
      ]);
      const despues = (await porFolio(env, folio))!;
      conciliar(env, ctx, (await lineasDe(env, b.id)).map((l) => l.producto_id), [b.destino]);
      return json({ ...(await vista(env, despues, true)), ya_estaba: despues.transicion !== token });
    }
    return json({ ...(await vista(env, b, true)), ya_estaba: true });   // recibido: mismo resultado, sin sumar otra vez
  }

  // ---- Armar: dueño y capturista (permiso CAPTURA). Sale de Soledad; el dueño puede armar desde cualquier tienda. ----
  if (!esDueno && tienda !== TIENDA_CENTRAL) return json({ error: 'Los bultos se arman en Soledad.' }, 403);

  if (ruta === '/api/bultos' && metodo === 'GET') {
    // #1134: las cajas de mayoreo tienen su propia lista (?mayoreo=1, solo las vivas); nunca se mezclan con los bultos a sucursal.
    const cajas = url.searchParams.get('mayoreo') === '1';
    const estados = cajas ? ['abierto'] : url.searchParams.get('estado') === 'recibido' ? ['recibido'] : url.searchParams.get('estado') === 'abierto' ? ['abierto'] : ['abierto', 'cerrado'];
    const { results } = await env.DB.prepare(`select ${COLUMNAS} from bultos where estado in (${estados.map(() => '?').join(',')}) and transicion not like '${DIFERENCIA}%' and folio not like '%/%'
      and destino ${cajas ? '=' : '<>'} '${DESTINO_MAYOREO}' order by creado_en desc limit 100`)
      .bind(...estados).all<Bulto>();
    return json(await Promise.all(results.map((b) => vista(env, b, false))));
  }

  if (ruta === '/api/bultos' && metodo === 'POST') {
    const c = await cuerpo();
    const id = String(c.id ?? '');
    if (!UUID.test(id)) return json({ error: 'Identificador inválido.' }, 400);
    if (c.destino === DESTINO_MAYOREO) return abrirCaja(env, id, c.tamano, correo);
    const origen = c.origen === undefined ? TIENDA_CENTRAL : String(c.origen);
    const destino = String(c.destino ?? '');
    if (!esTienda(origen) || !esTienda(destino) || origen === destino) return json({ error: 'Escoge un destino distinto del origen.' }, 400);
    if (origen !== TIENDA_CENTRAL && !esDueno) return json({ error: 'Solo gerencia arma bultos desde una sucursal.' }, 403);
    // #1217: con `piezas_contadas` el bulto nace cerrado, sin escanear nada, y solo de gerencia.
    const contadas = c.piezas_contadas === undefined ? 0 : Number(c.piezas_contadas);
    if (c.piezas_contadas !== undefined) {
      if (!esDueno) return json({ error: 'Solo gerencia manda un bulto sin escanear sus piezas.' }, 403);
      if (!Number.isInteger(contadas) || contadas < 1 || contadas > MAX_CONTADAS) return json({ error: `Escribe cuántas piezas contaste (1 a ${MAX_CONTADAS}).` }, 400);
    }
    const previo = await env.DB.prepare(`select ${COLUMNAS} from bultos where id = ?`).bind(id).first<Bulto>();
    if (previo) return previo.origen === origen && previo.destino === destino && previo.creado_por === correo && contadasDe(previo) === contadas
      ? json(await vista(env, previo, true)) : json({ error: 'Ese identificador ya es de otro bulto.' }, 409);
    for (let intento = 0; intento < 6; intento += 1) {
      const folio = nuevoFolio();
      try {
        const ahora = new Date().toISOString();
        await (contadas
          ? env.DB.prepare(`insert into bultos (id, folio, origen, destino, estado, creado_por, creado_en, cerrado_por, cerrado_en, transicion)
              values (?, ?, ?, ?, 'cerrado', ?, ?, ?, ?, ?)`).bind(id, folio, origen, destino, correo, ahora, correo, ahora, SIN_LISTA + contadas)
          : env.DB.prepare('insert into bultos (id, folio, origen, destino, creado_por, creado_en) values (?, ?, ?, ?, ?, ?)')
            .bind(id, folio, origen, destino, correo, ahora)).run();
        return json(await vista(env, (await porFolio(env, folio))!, true), 201);
      } catch (error) {
        if (!/UNIQUE/i.test(String(error))) throw error;
        const ganado = await env.DB.prepare(`select ${COLUMNAS} from bultos where id = ?`).bind(id).first<Bulto>();   // dos intentos con el mismo id
        if (ganado) return json(await vista(env, ganado, true));
      }
    }
    return json({ error: 'No se pudo asignar un folio. Intenta otra vez.' }, 503);
  }

  const dentro = /^\/api\/bultos\/([^/]+)(?:\/(piezas|quitar|cerrar|cancelar|diferencia|publicar|despublicar))?$/.exec(ruta);
  if (!dentro) return json({ error: 'No encontrado.' }, 404);
  const folio = leerFolio(decodeURIComponent(dentro[1]));
  if (!folio) return json({ error: 'Folio inválido.' }, 400);
  const b = await porFolio(env, folio);
  if (!b) return json({ error: 'El bulto no existe.' }, 404);
  const accion = dentro[2];

  if (!accion) return metodo === 'GET' ? json(await vista(env, b, true)) : json({ error: 'Método no permitido.' }, 405);
  if (metodo !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  const c = await cuerpo();
  const cerradoOCancelado = () => json({ error: b.estado === 'abierto' ? 'El bulto no está abierto.' : `El bulto ya está ${b.estado}: no se puede modificar.` }, 409);

  if (accion === 'diferencia') {
    if (!esDueno) return json({ error: 'Solo gerencia registra sobrantes y faltantes.' }, 403);
    return registrarDiferencia(env, ctx, b, c, correo);
  }

  // Cajas de mayoreo (#1134): publica quien arma (el precio es fijo por tamaño, no hay nada que autorizar). No mueve existencia.
  if (accion === 'publicar' || accion === 'despublicar') {
    const r = accion === 'publicar' ? await publicar(env, b, correo, c.sin_caducidad === true) : await despublicar(env, b, correo);
    return r.rechazo ?? json({ ...(await vista(env, (await porFolio(env, folio))!, true)), ya_estaba: r.ya_estaba });
  }

  if (accion === 'piezas') {
    // Cada escaneo lleva su UUID: reintentar no mete dos veces. La línea y la salida de la existencia van en el mismo batch.
    const id = String(c.id ?? '');
    const cantidad = c.cantidad === undefined ? 1 : Number(c.cantidad);
    if (!UUID.test(id) || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > 99) return json({ error: 'Escaneo inválido.' }, 400);
    const previa = await env.DB.prepare('select bulto_id, producto_id, cantidad from bulto_lineas where id = ?').bind(id)
      .first<{ bulto_id: string; producto_id: string; cantidad: number }>();
    if (previa) return previa.bulto_id === b.id ? json({ ...(await vista(env, b, true)), repetido: true }) : json({ error: 'Ese escaneo ya es de otro bulto.' }, 409);
    if (b.estado !== 'abierto') return cerradoOCancelado();
    const pieza = await piezaQueViaja(env, c.codigo);
    if (pieza instanceof Response) return pieza;
    const noEntra = esMayoreo(b) ? await rechazoAlAgregar(env, b, pieza.id, cantidad) : null;
    if (noEntra) return json({ error: noEntra }, 409);
    const ahora = new Date().toISOString();
    try {
      await env.DB.batch([
        env.DB.prepare('insert into bulto_lineas (id, bulto_id, producto_id, cantidad, creado_por, creado_en) values (?, ?, ?, ?, ?, ?)')
          .bind(id, b.id, pieza.id, cantidad, correo, ahora),
        // Sale de la existencia del origen. Si no alcanza, el trigger aborta el batch completo: ni renglón ni descuento.
        ...sentenciasMover(env, b.origen, pieza.id, -cantidad, ahora),
      ]);
    } catch (error) {
      const texto = String(error);
      if (/UNIQUE|PRIMARY/i.test(texto)) {
        const ganada = await env.DB.prepare('select bulto_id from bulto_lineas where id = ?').bind(id).first<{ bulto_id: string }>();
        if (ganada?.bulto_id === b.id) return json({ ...(await vista(env, b, true)), repetido: true });
      }
      if (/stock insuficiente|existencia insuficiente/.test(texto)) return json({ error: `No hay ${cantidad > 1 ? `${cantidad} piezas` : 'existencia'} de ${pieza.nombre || pieza.codigo} en ${nombreTienda(b.origen)}.` }, 409);
      if (texto.includes('bulto no abierto')) return cerradoOCancelado();
      if (esCongelada(error)) return json({ error: MENSAJE_CONGELADA }, 409);
      throw error;
    }
    conciliar(env, ctx, [pieza.id], [b.origen]);
    return json({ ...(await vista(env, b, true)), agregada: { id, codigo: pieza.codigo, nombre: pieza.nombre, cantidad } }, 201);
  }

  if (accion === 'quitar') {
    // Quitar una línea la marca y la regresa al origen; el token compara qué intento la quitó, así que un reintento no regresa dos veces.
    const lineaId = String(c.linea ?? '');
    if (!UUID.test(lineaId)) return json({ error: 'Pieza inválida.' }, 400);
    const linea = await env.DB.prepare('select bulto_id, producto_id, quitada_en from bulto_lineas where id = ?').bind(lineaId)
      .first<{ bulto_id: string; producto_id: string; quitada_en: string | null }>();
    if (!linea || linea.bulto_id !== b.id) return json({ error: 'Esa pieza no es de este bulto.' }, 404);
    if (linea.quitada_en) return json({ ...(await vista(env, b, true)), repetido: true });
    if (b.estado !== 'abierto') return cerradoOCancelado();
    const token = crypto.randomUUID(), ahora = new Date().toISOString();
    try {
      await env.DB.batch([
        env.DB.prepare('update bulto_lineas set quitada_en = ?, quitada_por = ?, quitada_intento = ? where id = ? and quitada_en is null')
          .bind(ahora, correo, token, lineaId),
        devolverLinea(env, b.origen, lineaId, token, ahora),
      ]);
    } catch (error) {
      if (String(error).includes('bulto no abierto')) return cerradoOCancelado();
      if (esCongelada(error)) return json({ error: MENSAJE_CONGELADA }, 409);
      throw error;
    }
    conciliar(env, ctx, [linea.producto_id], [b.origen]);
    return json(await vista(env, (await porFolio(env, folio))!, true));
  }

  if (accion === 'cerrar') {
    if (esMayoreo(b)) return json({ error: 'Una caja de mayoreo no se cierra ni viaja: se publica.' }, 409);
    if (b.estado === 'cerrado') return json({ ...(await vista(env, b, true)), ya_estaba: true });
    if (b.estado !== 'abierto') return cerradoOCancelado();
    const token = crypto.randomUUID();
    try {
      await env.DB.prepare(`update bultos set estado = 'cerrado', cerrado_por = ?, cerrado_en = ?, transicion = ? where id = ? and estado = 'abierto'`)
        .bind(correo, new Date().toISOString(), token, b.id).run();
    } catch (error) {
      if (String(error).includes('bulto vacio')) return json({ error: 'El bulto está vacío: escanea al menos una pieza.' }, 409);
      throw error;
    }
    const despues = (await porFolio(env, folio))!;
    return despues.estado === 'cerrado' ? json({ ...(await vista(env, despues, true)), ya_estaba: despues.transicion !== token }) : cerradoOCancelado();
  }

  // cancelar: solo un bulto abierto; todo vuelve al origen
  if (b.estado === 'cancelado') return json({ ...(await vista(env, b, true)), ya_estaba: true });
  if (b.estado !== 'abierto') return cerradoOCancelado();
  const token = crypto.randomUUID(), ahora = new Date().toISOString();
  const piezas = (await lineasDe(env, b.id)).map((l) => l.producto_id);
  await env.DB.batch([
    env.DB.prepare(`update bultos set estado = 'cancelado', cancelado_por = ?, cancelado_en = ?, transicion = ? where id = ? and estado = 'abierto'`)
      .bind(correo, ahora, token, b.id),
    ...entrarAlBulto(env, b, b.origen, token, 'cancelado', ahora),
  ]);
  conciliar(env, ctx, piezas, [b.origen]);
  const despues = (await porFolio(env, folio))!;
  return despues.estado === 'cancelado' ? json({ ...(await vista(env, despues, true)), ya_estaba: despues.transicion !== token }) : cerradoOCancelado();
}
