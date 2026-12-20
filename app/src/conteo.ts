/**
 * Conteo nocturno de piezas de alto valor (Issue #219, tras un robo). La lista
 * sale de D1: productos con stock y precio >= CONTEO_UMBRAL. El conteo no se
 * guarda; solo los faltantes que se ajustan, y cada ajuste deja rastro: quien,
 * cuando, antes, despues y motivo (tabla conteo_ajustes, migracion-028).
 * Permisos en cuentas.ts: contar lo puede cualquier cuenta de piso; ajustar y
 * ver el rastro, solo el dueno.
 */

import { ajusteGuardado, escribirExistencia, ajustarSucursal } from './piezas.ts';
import { TIENDA_CENTRAL, TIENDAS, esTienda, type Usuario } from './cuentas.ts';
import { unidadesEn } from './existencias.ts';
import { pushADuenos } from './push.ts';

/** $300 en centavos, si la configuracion no trae CONTEO_UMBRAL. */
const UMBRAL_POR_OMISION = 30000;
export const MOTIVOS = ['robo', 'merma', 'error de captura'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIA_MS = 86_400_000;
/** Renglones que acepta una revisión (#1161): antes 200, menos que la lista misma si se baja el umbral. Se revisan en una sola consulta. */
export const MAX_CONTEO = 1000;

const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

export function umbralConteo(env: Env): number {
  const umbral = Number(env.CONTEO_UMBRAL);
  return Number.isInteger(umbral) && umbral > 0 ? umbral : UMBRAL_POR_OMISION;
}

/**
 * La existencia que se cuenta en una tienda, como expresión SQL sobre `productos` (#798): Soledad es `productos.stock`; una sucursal
 * cuenta SU existencia (`existencia_tienda`). `tienda` sale de la cuenta (nunca del navegador) y se pasa como parámetro enlazado.
 */
const existenciaDe = (tienda: string) => tienda === TIENDA_CENTRAL ? 'stock'
  : 'coalesce((select e.unidades from existencia_tienda e where e.producto_id = productos.id and e.tienda = ?), 0)';
const enlazar = (tienda: string) => tienda === TIENDA_CENTRAL ? [] : [tienda];

/**
 * Las piezas que se cuentan cada noche: en existencia y de precio alto. FEP es otro inquilino: cada cuenta ve solo las suyas (#480).
 * Una cuenta de sucursal cuenta las de SU existencia; `stock` de cada renglón es lo que el sistema dice que hay ahí.
 */
export async function listarAltoValor(env: Env, propietario: string, tienda = TIENDA_CENTRAL as string): Promise<Response> {
  const existencia = existenciaDe(tienda);
  const { results } = await env.DB.prepare(
    `select id, codigo, nombre, precio, ${existencia} as stock from productos
     where sin_inventario = 0 and ${existencia} >= 1 and precio >= ? and propietario = ? order by precio desc, codigo`,
  )
    .bind(...enlazar(tienda), ...enlazar(tienda), umbralConteo(env), propietario)
    .all();
  return json(results);
}

/**
 * Compara lo contado con lo que dice el sistema. No cambia existencia: solo devuelve los faltantes.
 * #1161: todo en una sola consulta (antes una por renglón) y hasta MAX_CONTEO renglones. Con `avisar: true` y faltantes, gerencia recibe
 * un push (quien contó, la tienda y cuántas faltan): es el botón «Avisar a gerencia» de /conteo. `avisados` = dispositivos que lo aceptaron.
 */
export async function revisarConteo(request: Request, env: Env, propietario: string, tienda = TIENDA_CENTRAL as string, correo = ''): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as { conteos?: unknown; avisar?: unknown };
  if (!Array.isArray(cuerpo.conteos)) return json({ error: 'Falta el conteo.' }, 400);
  if (cuerpo.conteos.length > MAX_CONTEO) return json({ error: `El conteo trae más de ${MAX_CONTEO} piezas. Pide a gerencia que suba el precio mínimo del conteo.` }, 400);

  const lineas: { id: string; contado: number }[] = [];
  for (const linea of cuerpo.conteos as { producto_id?: unknown; contado?: unknown }[]) {
    const id = String(linea?.producto_id ?? '');
    const contado = Number(linea?.contado);
    if (!UUID.test(id) || !Number.isInteger(contado) || contado < 0 || contado > 9999) {
      return json({ error: 'Conteo invalido.' }, 400);
    }
    lineas.push({ id, contado });
  }
  // Lo que no esta en la lista de alto valor no se cuenta aqui.
  const { results } = lineas.length ? await env.DB.prepare(
    `select id, codigo, nombre, ${existenciaDe(tienda)} as stock from productos
     where id in (select value from json_each(?)) and sin_inventario = 0 and precio >= ? and propietario = ?`,
  )
    .bind(...enlazar(tienda), JSON.stringify(lineas.map((l) => l.id)), umbralConteo(env), propietario)
    .all<{ id: string; codigo: string; nombre: string; stock: number }>() : { results: [] };
  const porId = new Map(results.map((p) => [p.id, p]));
  const faltantes = [];
  for (const { id, contado } of lineas) {
    const pieza = porId.get(id);
    if (pieza && pieza.stock > contado) {
      faltantes.push({
        producto_id: id, codigo: pieza.codigo, nombre: pieza.nombre,
        sistema: pieza.stock, contado, faltan: pieza.stock - contado,
      });
    }
  }
  if (cuerpo.avisar !== true || !faltantes.length) return json({ faltantes });
  const piezas = faltantes.reduce((n, f) => n + f.faltan, 0);
  const nombre = esTienda(tienda) ? TIENDAS[tienda].nombre : tienda;
  const avisados = await pushADuenos(env, `Conteo con faltantes en ${nombre}`,
    `${correo.split('@')[0] || 'Alguien'} contó y faltan ${piezas} ${piezas === 1 ? 'pieza' : 'piezas'} (${faltantes.length} ${faltantes.length === 1 ? 'código' : 'códigos'}). Revisa y ajusta en Conteo.`,
    `/conteo${tienda === TIENDA_CENTRAL ? '' : `?tienda=${tienda}`}`).catch(() => 0);
  return json({ faltantes, avisados });
}

/**
 * Baja las existencias por un faltante y lo anota, por escribirExistencia (#480): el folio lo manda el cliente (`id`), así que
 * reintentar no descuenta dos veces; `esperado` es la existencia que vio quien cuenta, y solo se escribe si sigue igual.
 */
export async function ajustarExistencia(request: Request, env: Env, correo: string, ctx: ExecutionContext, propietario: string,
  tienda = TIENDA_CENTRAL as string, usuario: Usuario | null = null): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.producto_id ?? '');
  const folio = String(cuerpo.id ?? '');
  const cantidad = Number(cuerpo.cantidad);
  const esperado = cuerpo.esperado;
  const motivo = String(cuerpo.motivo ?? '');
  if (!UUID.test(id) || !UUID.test(folio)) return json({ error: 'Identificador invalido.' }, 400);
  if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 999) return json({ error: 'Cantidad invalida.' }, 400);
  if (typeof esperado !== 'number' || !Number.isInteger(esperado) || esperado < 0 || esperado > 999) return json({ error: 'Falta la existencia que viste (esperado).' }, 400);
  if (!(MOTIVOS as readonly string[]).includes(motivo)) {
    return json({ error: 'Escoge un motivo: robo, merma o error de captura.' }, 400);
  }

  // Un reintento con el mismo folio devuelve lo ya aplicado; el mismo folio con otra cosa es de otro ajuste.
  const responder = (a: NonNullable<Awaited<ReturnType<typeof ajusteGuardado>>>, status: number) =>
    a.producto_id === id && a.ajustado_por === correo && a.motivo === motivo && a.cantidad === cantidad && a.antes === esperado
      ? json({ producto_id: id, antes: a.antes, despues: a.despues }, status)
      : json({ error: 'El folio ya pertenece a otro ajuste.' }, 409);
  const previo = await ajusteGuardado(env, folio);
  if (previo) return responder(previo, 200);

  const pieza = await env.DB.prepare('select stock, sin_inventario from productos where id = ? and propietario = ?')
    .bind(id, propietario)
    .first<{ stock: number; sin_inventario: number }>();
  if (!pieza) return json({ error: 'La pieza no existe.' }, 404);
  if (pieza.sin_inventario) return json({ error: 'Esa pieza no lleva inventario.' }, 400);
  // #798: en una sucursal el faltante baja SU existencia (existencia_tienda) con renglón en conteo_ajustes con su tienda; nunca toca
  // productos.stock. Es el mismo ajuste auditado de /api/piezas/:id/existencia (condicional a `esperado`, folio idempotente).
  if (tienda !== TIENDA_CENTRAL) {
    if (!usuario) return json({ error: 'Cuenta no encontrada.' }, 403);
    const aqui = await unidadesEn(env, tienda, id);
    if (aqui < cantidad) return json({ error: 'No hay tantas piezas en existencia.', stock: aqui }, 409);
    const respuesta = await ajustarSucursal(env, id, tienda, { id: folio }, usuario, -cantidad, motivo, esperado);
    if (!respuesta.ok) return respuesta;
    const guardado = await respuesta.json() as { antes: number; despues: number };
    return json({ producto_id: id, antes: guardado.antes, despues: guardado.despues, tienda }, 201);
  }
  if (pieza.stock < cantidad) return json({ error: 'No hay tantas piezas en existencia.', stock: pieza.stock }, 409);

  const ajuste = await escribirExistencia(env, ctx, { id, propietario, folio, delta: -cantidad, motivo, correo, esperado });
  if (ajuste) return responder(ajuste, 201);
  // Otro intento con el mismo folio pudo ganar entre la lectura y la escritura.
  const ganador = await ajusteGuardado(env, folio);
  if (ganador) return responder(ganador, 200);
  const actual = await env.DB.prepare('select stock from productos where id = ? and propietario = ?').bind(id, propietario).first<{ stock: number }>();
  return json({ error: 'La existencia cambió desde que la viste. Revisa el conteo y vuelve a intentar.', stock: actual?.stock }, 409);
}

/** El rastro de los ultimos 30 dias, para el dueno. */
export async function listarAjustes(env: Env, propietario: string): Promise<Response> {
  const desde = new Date(Date.now() - 30 * DIA_MS).toISOString();
  const { results } = await env.DB.prepare(
    `select producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en, tienda
     from conteo_ajustes where ajustado_en >= ?
       and not exists (select 1 from productos p where p.id = conteo_ajustes.producto_id and p.propietario <> ?)
     order by ajustado_en desc`,
  )
    .bind(desde, propietario)
    .all();
  return json(results);
}
