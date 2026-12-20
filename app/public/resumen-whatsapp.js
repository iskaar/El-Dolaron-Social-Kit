// Resumen anónimo del asistente de WhatsApp (Issue #1030). Lo comparten el Worker de WhatsApp (arma el evento) y la
// app (lo valida y lo guarda en Analytics Engine). Solo listas cerradas: ningún texto libre, teléfono, nombre ni id
// puede pasar, porque un valor fuera de estas listas descarta el evento completo.
export const TIPOS = ['text', 'interactive', 'image', 'audio', 'video', 'document', 'location', 'contacts'];
// Claves de las respuestas fijas (respuestas.mjs); `sucursal:<clave>` usa las claves de sucursales.mjs; dos o más tiendas nombradas cuentan como `ubicacion`.
export const CLAVES_FIJAS = ['promo', 'apartado', 'envio', 'sucursal:soledad', 'sucursal:romero', 'sucursal:salk',
  'grupos', 'ubicacion', 'horario', 'telefono', 'pagos', 'que_es', 'saludo'];
export const RESOLUCIONES = [...CLAVES_FIJAS.map((c) => `fija:${c}`),
  'modelo', 'respaldo', 'sin_cuota', 'fin_conversacion', 'imagen', 'solo_texto', 'comprobante'];   // 'comprobante' (#1154): foto de pago de un apartado hecho en el chat
// 'apartar_pieza' (#1154) gana a las demás: el mensaje terminó en un apartado.
export const HERRAMIENTAS = ['', 'buscar_productos', 'horario_y_ubicacion', 'ambas', 'apartar_pieza'];
const CAMPOS = ['tipo', 'resolucion', 'primero', 'anuncio', 'escalo', 'herramienta'];

/**
 * Los blobs de Analytics Engine para un resumen, o null si no es exactamente la forma permitida
 * (campos de más o de menos, valores fuera de lista o banderas que no son booleanos).
 */
export function blobsDeResumen(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const claves = Object.keys(r);
  if (claves.length !== CAMPOS.length || !CAMPOS.every((c) => claves.includes(c))) return null;
  if (!TIPOS.includes(r.tipo) || !RESOLUCIONES.includes(r.resolucion) || !HERRAMIENTAS.includes(r.herramienta)) return null;
  if (![r.primero, r.anuncio, r.escalo].every((b) => typeof b === 'boolean')) return null;
  return ['whatsapp_resumen', r.tipo, r.resolucion, r.primero ? '1' : '0', r.anuncio ? '1' : '0', r.escalo ? '1' : '0', r.herramienta];
}
