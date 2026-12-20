import { normalizarUpc } from '../public/upc.js';

// Coincide con el índice parcial 053: también cubre pendientes, FEP y piezas sin foto.
// #709: la identidad es propietario + UPC + grado + talla. Sin talla ('' o null) es su propio grupo; la talla se compara tal
// como se guarda (la validan tallas.js y el servidor), sin índice nuevo: el filtro de talla se aplica sobre el índice 053.
export const UPC_VISIBLE = "sin_inventario = 0 and estado_analisis <> 'descartado' and upc is not null and upc <> ''";
export const MISMO_UPC = `${UPC_VISIBLE} and propietario = ? and ltrim(upc, '0') = ? and estado_fisico = ? and coalesce(talla, '') = ?`;
/** Talla como clave de identidad: texto recortado, '' si no hay. */
export const claveTalla = (talla: unknown): string => typeof talla === 'string' ? talla.trim() : '';
export const CAPTURA_SUMADA = "exists (select 1 from conteo_ajustes where producto_id = productos.id and motivo = 'entrada' and tienda = 'soledad')";

export async function conflictoCapturaSumada(env: Env, id: string, correo: string) {
  const sumada = await env.DB.prepare(`select id from productos where id = ? and capturado_por = ? and ${CAPTURA_SUMADA}`)
    .bind(id, correo).first();
  return sumada ? Response.json({ error:'La pieza recibió existencias sumadas. Cambia el stock mediante un ajuste auditado de + o −; no se puede cancelar la captura.' }, { status:409 }) : null;
}
export interface PiezaUpc {
  id: string; codigo: string | null; upc: string | null; nombre: string; precio: number; stock: number;
  estado_analisis: string; estado_fisico: string; propietario: string; capturado_por: string;
  creado_en: string; actualizado_en: string; tiene_foto: number; marca:string; talla:string | null;
  categoria:string; precio_lista:number; destino:string; por_revisar:number;
}
export const PIEZA_UPC = `id, codigo, upc, nombre, precio, stock, estado_analisis, estado_fisico, propietario,
  capturado_por, creado_en, actualizado_en, marca, talla, categoria, precio_lista, destino, por_revisar, foto_key <> '' as tiene_foto`;

export async function repetidaUpc(env: Env, upc: string, grado: string, talla: string, propietario: string, excluir = '') {
  return env.DB.prepare(`select ${PIEZA_UPC} from productos where id = coalesce(
    (select id from productos where ${MISMO_UPC} and id <> ? and coalesce(codigo, '') > ''
      order by coalesce(codigo, ''), rowid limit 1),
    (select id from productos where ${MISMO_UPC} and id <> ? order by coalesce(codigo, ''), rowid limit 1))`)
    .bind(propietario, normalizarUpc(upc), grado, claveTalla(talla), excluir, propietario, normalizarUpc(upc), grado, claveTalla(talla), excluir).first<PiezaUpc>();
}

export const upcValido = (valor: unknown): valor is string => typeof valor === 'string'
  && (valor.trim() === '' || !!normalizarUpc(valor));

export async function conflictoUpc(env: Env, upc: string, grado: string, talla: string, propietario: string, excluir: string) {
  const pieza = upc ? await repetidaUpc(env, upc, grado, talla, propietario, excluir) : null;
  return pieza ? new Response(JSON.stringify({ error:`Ese UPC ya existe con este grado${claveTalla(talla) ? ' y esta talla' : ''}.`, existente:{
    id:pieza.id, codigo:pieza.codigo, nombre:pieza.nombre, stock:pieza.stock, tiene_etiqueta:!!pieza.codigo,
    estado_fisico:pieza.estado_fisico, upc:pieza.upc, ...(pieza.talla ? { talla:pieza.talla } : {}),
  } }), { status:409, headers:{'content-type':'application/json; charset=utf-8'} }) : null;
}

/** UPC solo: no recalcula precio, no cierra un análisis ni transporta existencia. */
export async function corregirUpc(env: Env, id: string, valor: unknown, propietario: string, por: string): Promise<Response> {
  const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
    status, headers:{'content-type':'application/json; charset=utf-8'},
  });
  if (!upcValido(valor)) return json({ error:'Código de barras inválido.' }, 400);
  const pieza = await env.DB.prepare(`select ${PIEZA_UPC} from productos where id = ? and propietario = ?
    and sin_inventario = 0 and estado_analisis <> 'descartado'`).bind(id, propietario).first<PiezaUpc>();
  if (!pieza) return json({ error:'Pieza no encontrada.' }, 404);
  const upc = valor.trim();
  const conflicto = await conflictoUpc(env, upc, pieza.estado_fisico, claveTalla(pieza.talla), propietario, id);
  if (conflicto) return conflicto;
  const { meta } = await env.DB.prepare(`update productos set upc = ?, actualizado_en = ?, modificado_por = ? where id = ?
    and propietario = ? and sin_inventario = 0 and estado_analisis <> 'descartado' and estado_fisico = ? and coalesce(talla, '') = ?
    and (? = '' or not exists (select 1 from productos where ${MISMO_UPC} and id <> ?))`)
    .bind(upc, new Date().toISOString(), por, id, propietario, pieza.estado_fisico, claveTalla(pieza.talla),
      upc, propietario, normalizarUpc(upc), pieza.estado_fisico, claveTalla(pieza.talla), id).run();
  return meta.changes ? json({ id, upc }) : await conflictoUpc(env, upc, pieza.estado_fisico, claveTalla(pieza.talla), propietario, id)
    ?? json({ error:'La pieza cambió. Revisa y vuelve a intentar.' }, 409);
}

export async function capturaSumada(env: Env, id: string, correo: string) {
  return env.DB.prepare(`select ${PIEZA_UPC}, (select cantidad from conteo_ajustes where id = ?) as sumadas
    from productos where id = (select producto_id from conteo_ajustes where id = ? and motivo = 'entrada'
      and ajustado_por = ?)`).bind(id, id, correo).first<PiezaUpc & { sumadas: number }>();
}

/**
 * #783: las etiquetas de un «+N» de captura quedan debidas con el folio de su ajuste (migración 074). Va en el mismo batch que el ajuste:
 * si el ajuste no quedó, o es un reintento del mismo folio, no inserta nada.
 */
export const deudaEtiquetas = (env: Env, folio: string, porAprobar = false) => [
  env.DB.prepare(`insert into etiquetas_deuda (id, producto_id, copias, creado_en, por_aprobar)
    select id, producto_id, cantidad, ajustado_en, ? from conteo_ajustes where id = ? and motivo = 'entrada' on conflict (id) do nothing`).bind(porAprobar ? 1 : 0, folio),
  // #1075: la pieza que nunca se ha etiquetado espera con su etiqueta normal mientras tenga una suma por aprobar (se lee en la cola sin tocar etiquetas_deuda).
  ...(porAprobar ? [env.DB.prepare(`update productos set suma_por_aprobar = 1
    where id = (select producto_id from etiquetas_deuda where id = ? and por_aprobar = 1) and not exists (select 1 from etiquetas_enviadas where producto_id = productos.id)`).bind(folio)] : []),
];

/** #1075: apaga la espera de la etiqueta normal cuando ya no quedan sumas por aprobar de esa pieza (aprobadas o deshechas). Depende solo del estado: se puede repetir. */
export const soltarSumaRetenida = (env: Env, productoId: string) => env.DB.prepare(`update productos set suma_por_aprobar = 0
  where id = ? and suma_por_aprobar = 1 and not exists (select 1 from etiquetas_deuda where producto_id = productos.id and por_aprobar = 1)`).bind(productoId);

/** Misma guarda y changes() de cambiarExistencia: cero filas nunca deja rastro ni repone stock. */
export async function sumarCaptura(env: Env, id: string, upc: string, grado: string, talla: string, cantidad: number, correo: string, propietario = 'dolaron', porAprobar = false) {
  const previa = await capturaSumada(env, id, correo);
  if (previa) return previa;
  const pieza = await repetidaUpc(env, upc, grado, talla, propietario, id);
  if (!pieza) return null;
  const ahora = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`update productos set stock = stock + ?, actualizado_en = ? where id = ? and ${MISMO_UPC}
      and stock + ? <= 999 and not exists (select 1 from conteo_ajustes where id = ?)
      and not exists (select 1 from productos where id = ?)`)
      .bind(cantidad, ahora, pieza.id, propietario, normalizarUpc(upc), grado, claveTalla(talla), cantidad, id, id),
    env.DB.prepare(`insert into conteo_ajustes
      (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en)
      select ?, id, coalesce(codigo, ''), nombre, 'entrada', ?, stock - ?, stock, ?, ? from productos
      where id = ? and actualizado_en = ? and changes() = 1`)
      .bind(id, cantidad, cantidad, correo, ahora, pieza.id, ahora),
    ...deudaEtiquetas(env, id, porAprobar),
  ]);
  const guardada = await capturaSumada(env, id, correo);
  if (guardada) return guardada;
  throw new Error('La captura cambió o la suma supera 999 piezas. Revisa y vuelve a intentar.');
}
