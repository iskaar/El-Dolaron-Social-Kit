import { TIENDAS } from './cuentas.ts';
// #1161 (WA-09): la misma ficha de tiendas que el asistente (dirección y horario confirmados, probada contra el sitio).
import { SUCURSALES, horarioDe } from '../../whatsapp/sucursales.mjs';
import { conversaciones, type Conversacion } from './mensajes.ts';
import { telefonoWa } from './contactos.ts';
import { nombreTienda } from './avisos-pedidos.ts';
import { anticipoMinimoDe } from '../public/venta.js';
/**
 * Mensajes del sistema al cliente de un apartado (#1154, #1253): pago confirmado o rechazado, recordatorio antes de vencer y «ya está listo».
 * Gratis (texto libre) solo si la persona escribió en las últimas 24 h; fuera de esa ventana no se manda nada y queda anotado para que la
 * tienda le escriba desde /pedidos. Única excepción: pago confirmado o rechazado puede salir con una plantilla de Meta (con costo), y solo
 * con el interruptor `wa_pago_plantilla_activo` de /cm (apagado por omisión). Cada aviso se anota en `avisos_cliente` (migración 131) ANTES
 * de llamar a Meta: un reintento no manda dos veces. Sale con el token de mensajes.ts, queda en `saliente:*` para /mensajes y se anota en
 * el historial del asistente. No pausa al asistente. Nunca lanza ni registra teléfono o texto en logs.
 */
const RETENCION = 7 * 86400;   // la misma de whatsapp/asistente.mjs y de mensajes.ts
const HISTORIAL_MAX = 10;      // el tope del historial del asistente (whatsapp/asistente.mjs)
const esBsuid = (clave: string) => /^[A-Z]{2}\.(ENT\.)?[A-Za-z0-9]{1,128}$/.test(clave);

export const pesosDe = (centavos: number) => `$${(centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** «24 de diciembre» en fecha de tienda (UTC-6 fijo, como el resto de la app). */
export const diaDe = (iso: string) => new Date(Date.parse(iso) - 6 * 3_600_000).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', timeZone: 'UTC' });

type Plantilla = { nombre: string; parametros: string[]; texto: string };
type Aviso = { pedidoId: string; tipo: string; ref?: string; texto: string; chat?: string; numero?: string; telefono?: string; plantilla?: Plantilla };
type Charlas = () => Promise<Conversacion[]>;

const configurado = (env: Env) => !!(env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_EVENTOS);
/** La ventana de 24 h sale de la misma lectura que usa /mensajes (`puede_responder`); se lee una sola vez por corrida. */
const charlasDe = (env: Env, ahora: number): Charlas => {
  let leidas: Promise<Conversacion[]> | undefined;
  return () => leidas ??= conversaciones(env, ahora).then((c) => c ?? []);
};
const ajuste = async (env: Env, clave: string) =>
  (await env.DB.prepare('select valor from config where clave = ?').bind(clave).first<{ valor: string }>())?.valor;

async function enviar(env: Env, a: Aviso, charlas: Charlas, ahora = new Date()): Promise<boolean> {
  const charla = (await charlas()).find((c) => a.chat ? c.de === a.chat : telefonoWa(c.de) === a.telefono);
  const para = a.chat || charla?.de || `52${a.telefono}`;
  const abierta = !!charla?.puede_responder;
  // Se responde desde el número al que escribió (la ventana es de ese número); si no se sabe, el del apartado o el primero.
  const numero = (abierta && [...charla!.mensajes].reverse().find((m) => m.sentido === 'entrante')?.numero)
    || a.numero || String(env.WHATSAPP_PHONE_NUMBER_ID ?? '').split(',')[0].trim();
  if (!numero) return false;
  const clave = [a.pedidoId, a.tipo, a.ref ?? ''];
  const anotado = await env.DB.prepare(`insert into avisos_cliente (pedido_id, tipo, ref, estado, texto, creado_en, actualizado_en)
    values (?1, ?2, ?3, 'enviando', ?4, ?5, ?5) on conflict (pedido_id, tipo, ref) do nothing`).bind(...clave, a.texto, ahora.toISOString()).run();
  if (!anotado.meta.changes) return false;
  const marcar = (estado: string) => env.DB.prepare('update avisos_cliente set estado = ?4, actualizado_en = ?5 where pedido_id = ?1 and tipo = ?2 and ref = ?3')
    .bind(...clave, estado, new Date().toISOString()).run();
  const plantilla = !abierta && a.plantilla && await ajuste(env, 'wa_pago_plantilla_activo') === '1' ? a.plantilla : null;
  if (!abierta && !plantilla) { await marcar('sin_ventana'); return false; }
  const texto = plantilla?.texto ?? a.texto;
  const contenido = plantilla
    ? { type: 'template', template: { name: plantilla.nombre, language: { code: 'es_MX' },
      // Meta no acepta saltos de línea ni tabuladores dentro de una variable.
      components: [{ type: 'body', parameters: plantilla.parametros.map((v) => ({ type: 'text', text: v.replace(/\s+/g, ' ') })) }] } }
    : { type: 'text', text: { body: texto } };
  let envio: Response;
  try {
    envio = await fetch(`https://graph.facebook.com/v26.0/${numero}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...(esBsuid(para) ? { recipient: para } : { to: para }), ...contenido }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    await marcar('fallo');
    console.error(JSON.stringify({ event: 'whatsapp_aviso_apartado_fallo', tipo: (error as Error)?.name ?? '' }));
    return false;
  }
  if (!envio.ok) {
    await marcar('fallo');
    console.error(JSON.stringify({ event: 'whatsapp_aviso_apartado_fallo', status: envio.status }));
    return false;
  }
  await marcar('enviado');
  const kv = env.WHATSAPP_EVENTOS!;
  const id = String((await envio.json().catch(() => ({})) as { messages?: { id?: string }[] })?.messages?.[0]?.id ?? crypto.randomUUID());
  await kv.put(`saliente:${id}`, JSON.stringify({ id, para, texto, enviado_por: 'sistema', creado: new Date().toISOString() }), { expirationTtl: RETENCION });
  // El historial alterna persona/asistente y empieza con la persona: el aviso se suma al último turno del asistente (o abre uno si el
  // último fue de la persona) para no romper ese orden.
  const historial = (await kv.get(`historial:${para}`, 'json').catch(() => null) as { role: string; content: string }[] | null) ?? [];
  const ultimo = historial.at(-1);
  if (ultimo?.role === 'assistant') ultimo.content = `${ultimo.content}\n${texto}`;
  else if (ultimo) historial.push({ role: 'assistant', content: texto });
  if (ultimo) await kv.put(`historial:${para}`, JSON.stringify(historial.slice(-HISTORIAL_MAX)), { expirationTtl: RETENCION });
  return true;
}

/** Aviso de un pago a quien apartó desde el chat de WhatsApp (solo pedidos con renglón en `pedidos_whatsapp`). Nunca lanza. */
export async function avisarChat(env: Env, pedidoId: string, tipo: 'pago_confirmado' | 'pago_rechazado' | 'pago_revision', ref: string,
  texto: string, plantilla?: Plantilla): Promise<boolean> {
  try {
    if (!configurado(env)) return false;
    const f = await env.DB.prepare('select chat, numero_id from pedidos_whatsapp where pedido_id = ?').bind(pedidoId).first<{ chat: string; numero_id: string }>();
    if (!f) return false;
    return await enviar(env, { pedidoId, tipo, ref, texto, plantilla, chat: f.chat, numero: f.numero_id }, charlasDe(env, Date.now()));
  } catch (error) {
    console.error(JSON.stringify({ event: 'whatsapp_aviso_apartado_fallo', tipo: (error as Error)?.name ?? '' }));
    return false;
  }
}

const HASTA_HORA = 20;          // desde las 20:00 (hora de tienda) no sale nada automático
const HORA_OMISION = 10;        // `avisos_cliente_hora` en /cm
const DIAS_ANTES_OMISION = 1;   // `recordatorio_dias_antes` en /cm; 0 = sin recordatorio
const POR_CORRIDA = 20;

export type Candidato = { id: string; folio: number; cliente: string; telefono: string; entrega: string; envio: number; saldo: number;
  vence_en: string; recoge_en: string; subtotal: number; chat: string | null; numero_id: string | null };

const saludo = (p: Candidato) => `Hola ${p.cliente.trim().split(/\s+/)[0]},`;
const conUbicacion = (texto: string, recoge: string) => ubicacionDe(recoge) ? `${texto}\n${ubicacionDe(recoge)}` : texto;

export function textoRecordatorio(p: Candidato): string {
  const inicio = `${saludo(p)} te recordamos que tu ${p.entrega === 'envio' ? 'paquete' : 'apartado'} P-${p.folio} vence el ${diaDe(p.vence_en)}.`;
  const falta = Math.max(0, p.subtotal + p.envio - p.saldo);
  if (p.saldo <= 0) return `${inicio} Todavía no registramos tu pago de ${pesosDe(anticipoMinimoDe(p.subtotal))}. Si ya transferiste, mándanos por aquí la foto del comprobante.`;
  if (p.entrega === 'envio') return `${inicio} Llevas pagado ${pesosDe(p.saldo)}; te faltan ${pesosDe(falta)}. Cada pieza o abono renueva 7 días.`;
  const recoge = nombreTienda(p.recoge_en);
  return conUbicacion(`${inicio} ${falta > 0 ? `Llevas pagado ${pesosDe(p.saldo)}; al recoger pagas ${pesosDe(falta)}.` : 'Ya está pagado.'} Recógelo en la tienda ${recoge}. ¡Te esperamos!`, recoge);
}

export function textoListo(p: Candidato): string {
  const recoge = nombreTienda(p.recoge_en), falta = Math.max(0, p.subtotal + p.envio - p.saldo);
  return conUbicacion(`${saludo(p)} tu pedido P-${p.folio} ya está listo en la tienda ${recoge}. Recógelo a más tardar el ${diaDe(p.vence_en)}; menciona P-${p.folio} en caja.`
    + (falta > 0 ? ` Al recoger pagas ${pesosDe(falta)}.` : ' Ya está pagado.'), recoge);
}

/**
 * Cron (cada 15 min), solo de día (hora de tienda): «ya está listo» y un recordatorio por apartado.
 * Sin pago en línea (avisa por correo y no vence pagado) ni apartados de revendedora (su cliente es de ella).
 * «Listo»: apartado con dinero, para recoger, con todo en la tienda donde se recoge, y que la persona no vio entregar: una pieza llegó de
 * otra tienda, o apartó a distancia (WhatsApp o portal) y ya separaron todo. Recordatorio: desde `recordatorio_dias_antes` días antes de
 * vencer, nunca el mismo día en que se apartó.
 */
export async function avisarApartados(env: Env, momento = new Date()): Promise<void> {
  if (!configurado(env)) return;
  const local = new Date(momento.getTime() - 6 * 3_600_000);
  const numero = async (clave: string, omision: number) => { const v = await ajuste(env, clave); return v === undefined ? omision : Number(v); };
  if (local.getUTCHours() >= HASTA_HORA || local.getUTCHours() < await numero('avisos_cliente_hora', HORA_OMISION)) return;
  const dias = await numero('recordatorio_dias_antes', DIAS_ANTES_OMISION);
  const inicioDe = (mas: number) => new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + mas) + 6 * 3_600_000).toISOString();
  const hoy = inicioDe(0), ahora = momento.toISOString();
  const charlas = charlasDe(env, momento.getTime());
  const avisar = async (tipo: 'listo' | 'recordatorio', texto: (p: Candidato) => string, condicion: string, ...args: string[]) => {
    const { results } = await env.DB.prepare(`select p.id, p.folio, p.cliente, p.telefono, p.entrega, p.envio, p.saldo, p.vence_en, p.recoge_en,
        (select coalesce(sum(precio * cantidad), 0) from pedido_lineas where pedido_id = p.id) as subtotal, w.chat, w.numero_id
      from pedidos p left join pedidos_whatsapp w on w.pedido_id = p.id
      where p.estado = 'apartado' and p.liquidado_en is null and p.vendedora <> 'en-linea' and (p.caja <> '' or p.vendedora in ('portal', 'whatsapp'))
        and p.vence_en > ?1 and not exists (select 1 from avisos_cliente a where a.pedido_id = p.id and a.tipo = '${tipo}') and ${condicion}
      order by p.vence_en limit ${POR_CORRIDA}`).bind(ahora, ...args).all<Candidato>();
    for (const p of results) {
      try {
        await enviar(env, { pedidoId: p.id, tipo, texto: texto(p), chat: p.chat ?? undefined, numero: p.numero_id ?? undefined, telefono: p.telefono }, charlas, momento);
      } catch (error) {
        console.error(JSON.stringify({ event: 'whatsapp_aviso_apartado_fallo', tipo: (error as Error)?.name ?? '' }));
      }
    }
  };
  await avisar('listo', textoListo, `p.entrega = 'tienda' and p.saldo > 0
    and not exists (select 1 from pedido_lineas l where l.pedido_id = p.id and (l.tienda <> p.recoge_en or (l.enviada_en is not null and l.llego_en is null)))
    and (exists (select 1 from pedido_lineas l where l.pedido_id = p.id and l.llego_en is not null)
      or (p.vendedora in ('portal', 'whatsapp') and not exists (select 1 from pedido_lineas l where l.pedido_id = p.id and l.separada_en is null)))`);
  // Con un pago reportado por revisar el apartado no vence: no se le apura. Ni se le recuerda el mismo día en que se le avisó «listo».
  if (dias > 0) await avisar('recordatorio', textoRecordatorio, `p.vence_en < ?2 and p.creado_en < ?3
    and not exists (select 1 from pagos_reportados r where r.pedido_id = p.id and r.estado = 'pendiente')
    and not exists (select 1 from avisos_cliente a where a.pedido_id = p.id and a.tipo = 'listo' and a.creado_en >= ?3)`, inicioDe(dias + 1), hoy);
}

/**
 * Lo que no se le pudo mandar a cada pedido, para /pedidos: el último aviso de cada tipo (los de pago cuentan juntos), si no salió.
 * 'enviando' de hace más de 5 minutos = la llamada se cortó: tampoco está confirmado.
 */
export async function avisosSinEnviar(env: Env, momento = Date.now()): Promise<Map<string, { tipo: string; texto: string }[]>> {
  const { results } = await env.DB.prepare(`select pedido_id, tipo, estado, texto, actualizado_en from avisos_cliente where creado_en > ? order by creado_en, rowid`)
    .bind(new Date(momento - 45 * 86_400_000).toISOString()).all<{ pedido_id: string; tipo: string; estado: string; texto: string; actualizado_en: string }>();
  const ultimos = new Map<string, (typeof results)[number]>();
  for (const a of results) ultimos.set(`${a.pedido_id}|${a.tipo.startsWith('pago_') ? 'pago' : a.tipo}`, a);
  const salida = new Map<string, { tipo: string; texto: string }[]>();
  for (const a of ultimos.values()) {
    if (a.estado === 'enviado' || (a.estado === 'enviando' && momento - Date.parse(a.actualizado_en) < 5 * 60_000)) continue;
    salida.set(a.pedido_id, [...(salida.get(a.pedido_id) ?? []), { tipo: a.tipo, texto: a.texto }]);
  }
  return salida;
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

/** Plantillas de Meta (categoría «utilidad», es_MX) de los dos mensajes de pago; nombres y textos deben coincidir con WhatsApp Manager. */
export const PLANTILLA_PAGO_CONFIRMADO = 'Pago confirmado: recibimos {{1}} de tu apartado {{2}}. Te lo guardamos hasta el {{3}} en la tienda {{4}}. Falta por pagar al recoger: {{5}}. ¡Te esperamos!';
export const PLANTILLA_PAGO_RECHAZADO = 'No pudimos confirmar el pago de tu apartado {{1}}. Motivo: {{2}}. Si ya transferiste, responde a este mensaje con la foto del comprobante correcto.';
const plantillaDe = (nombre: string, cuerpo: string, parametros: string[]): Plantilla =>
  ({ nombre, parametros, texto: cuerpo.replace(/\{\{(\d)\}\}/g, (_, n) => parametros[Number(n) - 1]) });
export const plantillaPagoConfirmado = (d: { folio: number; pagado: number; falta: number; vence_en: string; recoge: string }) =>
  plantillaDe('pago_confirmado', PLANTILLA_PAGO_CONFIRMADO, [pesosDe(d.pagado), `P-${d.folio}`, diaDe(d.vence_en), d.recoge, pesosDe(d.falta)]);
export const plantillaPagoRechazado = (folio: number, motivo: string) =>
  plantillaDe('pago_rechazado', PLANTILLA_PAGO_RECHAZADO, [`P-${folio}`, motivo.replace(/[.\s]+$/, '')]);
