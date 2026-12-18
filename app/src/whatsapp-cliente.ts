import { TIENDAS } from './cuentas.ts';
// #1161 (WA-09): la misma ficha de tiendas que el asistente (dirección y horario confirmados, probada contra el sitio).
import { SUCURSALES, horarioDe } from '../../whatsapp/sucursales.mjs';
/**
 * Avisos del sistema a quien apartó desde el chat de WhatsApp (#1154): «pago confirmado» o «pago rechazado» de SU apartado.
 * Solo a pedidos con renglón en `pedidos_whatsapp` (los que hizo el asistente). Sale por la API de Meta con el mismo token de las
 * respuestas del personal (mensajes.ts), queda en `saliente:*` para /mensajes y se anota en el historial del asistente para que el modelo
 * sepa lo que ya se le dijo. No pausa al asistente: no es una persona contestando. Fuera de la ventana de 24 h Meta lo rechaza y solo se
 * registra el estado (sin plantilla, sin reintento). Nunca lanza ni registra teléfono o texto en logs.
 */
const RETENCION = 7 * 86400;   // la misma de whatsapp/asistente.mjs y de mensajes.ts
const HISTORIAL_MAX = 10;      // el tope del historial del asistente (whatsapp/asistente.mjs)
const esBsuid = (clave: string) => /^[A-Z]{2}\.(ENT\.)?[A-Za-z0-9]{1,128}$/.test(clave);

export const pesosDe = (centavos: number) => `$${(centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** «24 de diciembre» en fecha de tienda (UTC-6 fijo, como el resto de la app). */
export const diaDe = (iso: string) => new Date(Date.parse(iso) - 6 * 3_600_000).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', timeZone: 'UTC' });

export async function avisarChat(env: Env, pedidoId: string, texto: string): Promise<boolean> {
  try {
    const kv = env.WHATSAPP_EVENTOS;
    if (!env.WHATSAPP_ACCESS_TOKEN || !kv) return false;
    const f = await env.DB.prepare('select chat, numero_id from pedidos_whatsapp where pedido_id = ?').bind(pedidoId).first<{ chat: string; numero_id: string }>();
    const numero = f?.numero_id || String(env.WHATSAPP_PHONE_NUMBER_ID ?? '').split(',')[0].trim();
    if (!f || !numero) return false;
    const envio = await fetch(`https://graph.facebook.com/v26.0/${numero}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...(esBsuid(f.chat) ? { recipient: f.chat } : { to: f.chat }), type: 'text', text: { body: texto } }),
    });
    if (!envio.ok) { console.error(JSON.stringify({ event: 'whatsapp_aviso_apartado_fallo', status: envio.status })); return false; }
    const id = String((await envio.json().catch(() => ({})) as { messages?: { id?: string }[] })?.messages?.[0]?.id ?? crypto.randomUUID());
    await kv.put(`saliente:${id}`, JSON.stringify({ id, para: f.chat, texto, enviado_por: 'sistema', creado: new Date().toISOString() }), { expirationTtl: RETENCION });
    // El historial alterna persona/asistente y empieza con la persona: el aviso se suma al último turno del asistente (o abre uno si el
    // último fue de la persona) para no romper ese orden.
    const historial = (await kv.get(`historial:${f.chat}`, 'json').catch(() => null) as { role: string; content: string }[] | null) ?? [];
    const ultimo = historial.at(-1);
    if (ultimo?.role === 'assistant') ultimo.content = `${ultimo.content}\n${texto}`;
    else if (ultimo) historial.push({ role: 'assistant', content: texto });
    if (ultimo) await kv.put(`historial:${f.chat}`, JSON.stringify(historial.slice(-HISTORIAL_MAX)), { expirationTtl: RETENCION });
    return true;
  } catch (error) {
    console.error(JSON.stringify({ event: 'whatsapp_aviso_apartado_fallo', tipo: (error as Error)?.name ?? '' }));
    return false;
  }
}

/**
 * #1161 (WA-09): dirección y horario de la tienda donde se recoge, de la misma fuente que usa el asistente para contestar ubicación
 * (whatsapp/sucursales.mjs, con prueba contra el sitio). `recoge` llega como el nombre de TIENDAS; una tienda sin ficha no agrega nada.
 */
export function ubicacionDe(recoge: string): string {
  const clave = (Object.keys(TIENDAS) as (keyof typeof TIENDAS)[]).find((t) => TIENDAS[t].nombre === recoge);
  const s = clave && Object.hasOwn(SUCURSALES, clave) ? (SUCURSALES as Record<string, { direccion: string; horario: string; horarioExtra: string }>)[clave] : null;
  return s ? `📍 ${s.direccion}\n🕒 ${horarioDe(s)}` : '';
}

/** Texto del «pago confirmado»: cuánto entró, hasta cuándo se guarda, dónde se recoge (con dirección y horario) y cuánto falta. */
export const textoPagoConfirmado = (d: { folio: number; pagado: number; falta: number; vence_en: string; recoge: string }) =>
  `✅ Pago confirmado: recibimos ${pesosDe(d.pagado)} de tu apartado P-${d.folio}.\n`
  + `Te lo guardamos hasta el ${diaDe(d.vence_en)} en la tienda ${d.recoge}.${d.falta > 0 ? ` Al recoger pagas ${pesosDe(d.falta)}.` : ' Ya quedó pagado: solo pasa a recogerlo.'}`
  + (ubicacionDe(d.recoge) ? `\n${ubicacionDe(d.recoge)}` : '');

export const textoPagoRechazado = (folio: number, motivo: string) =>
  `No pudimos confirmar el pago de tu apartado P-${folio}: ${motivo}\nSi ya transferiste, mándame por aquí la foto del comprobante correcto.`;
