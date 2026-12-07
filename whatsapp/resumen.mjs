// Resumen anónimo del asistente (Issue #1030): por cada mensaje atendido, solo categorías. Nunca teléfono, nombre, texto,
// ni id de mensaje o de conversación (ni hash de ninguno). La app lo valida contra listas cerradas y lo guarda en
// Analytics Engine (`el_dolaron_eventos`, blob1 `whatsapp_resumen`); consulta en README.md.
import { blobsDeResumen } from '../app/public/resumen-whatsapp.js';
import { BIENVENIDA, SUCURSALES, fichaDe } from './sucursales.mjs';

// Clave de una respuesta fija a partir de su texto, sin tocar respuestas.mjs. Una prueba comprueba cada clave: si cambia
// un texto del FAQ y esto deja de reconocerlo, falla ahí y no en silencio. null = no es una respuesta fija conocida.
const PREFIJOS = [['Por ahora no tenemos ninguna promoción', 'promo'], ['Sí apartamos', 'apartado'], ['Sí enviamos', 'envio'],
  ['Tenemos un grupo de WhatsApp por tienda', 'grupos'], ['Tenemos 3 tiendas', 'ubicacion'], ['Cada tienda tiene su horario', 'horario'],
  ['Puedes escribirnos por este WhatsApp', 'telefono']];
export function claveDeFija(texto) {
  const t = String(texto ?? '');
  if (t === BIENVENIDA) return 'saludo';
  for (const k of Object.keys(SUCURSALES)) if (t === fichaDe(k)) return `sucursal:${k}`;
  return PREFIJOS.find(([prefijo]) => t.startsWith(prefijo))?.[1] ?? null;
}

/** 'ambas' | nombre | '' a partir de los nombres de herramienta que usó el modelo. */
export const herramientaUsada = (usadas) => {
  const unicas = new Set(usadas.filter((n) => n === 'buscar_productos' || n === 'horario_y_ubicacion'));   // un nombre inventado por el modelo no se registra
  return unicas.size > 1 ? 'ambas' : ([...unicas][0] ?? '');
};

/**
 * Manda el resumen a la app (mismo enlace y token que el aviso, #1029) sin hacer esperar a nadie: va en waitUntil, con
 * tope de 5 s, sin reintentos. Solo viajan los seis campos de la lista cerrada; si algo no encaja, no se manda.
 * Nunca lanza: un resumen perdido no afecta al cliente.
 */
export async function registrarResumen(env, ctx, { tipo, resolucion, primero, anuncio, escalo, herramienta }) {
  if (!env.TIENDA || !env.ASISTENTE_TOKEN) return;
  const cuerpo = { tipo, resolucion, primero: Boolean(primero), anuncio: Boolean(anuncio), escalo: Boolean(escalo), herramienta: herramienta ?? '' };
  if (!blobsDeResumen(cuerpo)) return;
  const envio = (async () => {
    try {
      const r = await env.TIENDA.fetch(new Request('https://tienda.interno/api/asistente/resumen', {
        method: 'POST',
        headers: { 'x-asistente-token': env.ASISTENTE_TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(5000),
      }));
      if (!r.ok) throw new Error(`resumen ${r.status}`);
    } catch (error) {
      console.error(JSON.stringify({ event: 'whatsapp_resumen_fallo', error: String(error?.message ?? error).slice(0, 80) }));
    }
  })();
  if (ctx) ctx.waitUntil(envio);
  else await envio;
}
