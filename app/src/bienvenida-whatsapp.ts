/**
 * Bienvenida automática por WhatsApp al dar de alta un socio en caja (Issue #1150).
 *
 * Antes la cajera tocaba «Mandar por WhatsApp» y la bienvenida salía del WhatsApp de la computadora. Ahora, si el cliente
 * acepta en el alta, el servidor la manda desde el número de la tienda con una plantilla de Meta
 * (`WHATSAPP_PLANTILLA_BIENVENIDA`): nombre, número de socio y el grupo de la sucursal donde se registró (botón con el
 * enlace medible `/g/<tienda>/alta` de #1044/#1147). «Mandar por WhatsApp» queda como respaldo.
 *
 * - El consentimiento se guarda con el alta (`bienvenidas_whatsapp`, migración 106): tienda, quién registró y cuándo.
 *   Nunca el teléfono (vive en `clientes`) ni el texto.
 * - La pantalla del alta pide el envío con `POST /api/socios/bienvenida`. Un envío por socio: solo quien hizo el alta,
 *   dentro de las 24 h siguientes y como máximo 3 intentos. Se reclama la fila antes de llamar a Meta, sin transacción
 *   abierta mientras contesta; un `enviando` de más de 2 minutos (Worker caído a medio envío) se puede reintentar.
 * - Sin token, número o plantilla no se ofrece. `WHATSAPP_BIENVENIDA_SIMULAR = 'si'` (solo sandbox, que no tiene token
 *   de WhatsApp) recorre el flujo sin llamar a Meta y devuelve el texto que saldría.
 */
import { TIENDAS, esTienda } from './cuentas.ts';

export const INTENTOS_BIENVENIDA = 3;
const VIGENCIA_MS = 24 * 3_600_000;
const ENVIO_COLGADO_MS = 2 * 60_000;
const ESPERA_META_MS = 8_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Lo que ya no se vuelve a mandar. */
const TERMINADOS = ['enviada', 'simulada'];

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** El número de la tienda que manda (el primero de la lista, como el Worker de WhatsApp y #1137). */
const numeroDeEnvio = (env: Env) => String(env.WHATSAPP_PHONE_NUMBER_ID ?? '').split(',')[0].trim();
const plantilla = (env: Env) => String(env.WHATSAPP_PLANTILLA_BIENVENIDA ?? '').trim();

/** 'real' con token, número y plantilla; 'simulada' en sandbox; null = la caja no ofrece la bienvenida automática. */
export function modoBienvenida(env: Env): 'real' | 'simulada' | null {
  if (env.WHATSAPP_BIENVENIDA_SIMULAR === 'si') return 'simulada';
  return env.WHATSAPP_ACCESS_TOKEN && numeroDeEnvio(env) && plantilla(env) ? 'real' : null;
}

/** Meta rechaza parámetros con saltos de línea, tabuladores o más de 4 espacios seguidos. */
const parametro = (texto: unknown, maximo = 60) => String(texto ?? '').replace(/\s+/g, ' ').trim().slice(0, maximo);

interface DatosBienvenida { telefono: string; nombre: string; numero: number; tienda: string }

/** Lo que va en la plantilla: {{1}} nombre, {{2}} número de socio, {{3}} sucursal; el botón completa `https://eldolaron.com/g/{{1}}`. */
export function parametrosBienvenida(d: DatosBienvenida) {
  return { nombre: parametro(d.nombre), numero: String(d.numero), sucursal: esTienda(d.tienda) ? TIENDAS[d.tienda].nombre : '',
    boton: `${d.tienda}/alta` };
}

/** Cuerpo de la plantilla para la API de Meta. */
export function mensajeBienvenida(env: Env, d: DatosBienvenida) {
  const p = parametrosBienvenida(d);
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: '52' + d.telefono, type: 'template',
    template: {
      name: plantilla(env),
      language: { code: String(env.WHATSAPP_PLANTILLA_BIENVENIDA_IDIOMA ?? '').trim() || 'es_MX' },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: p.nombre }, { type: 'text', text: p.numero }, { type: 'text', text: p.sucursal }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: p.boton }] },
      ],
    },
  };
}

/** El texto que vería el cliente con la plantilla propuesta (modo simulado y PR); la plantilla real vive en WhatsApp Manager. */
export function vistaBienvenida(d: DatosBienvenida): string {
  const p = parametrosBienvenida(d);
  return `Hola ${p.nombre}, ya eres socio de Dolarones de El Dolarón. Tu número de socio es el ${p.numero}. `
    + `Consulta tu saldo en https://dolarones.eldolaron.com\n\nNuestro grupo de ${p.sucursal} 👇\n[Grupo de WhatsApp] https://eldolaron.com/g/${p.boton}`;
}

/**
 * Lo llama el alta cuando el cliente aceptó: deja el consentimiento como `pendiente`. Reintentar el alta no lo duplica.
 * Sin la migración 106 (tabla ausente) o ante cualquier fallo, el alta sigue y responde sin bienvenida (null).
 */
export async function registrarConsentimiento(env: Env, clienteId: string, tienda: string, autor: string): Promise<string | null> {
  if (!modoBienvenida(env) || !esTienda(tienda)) return null;
  try {
    const ahora = new Date().toISOString();
    await env.DB.prepare(`insert into bienvenidas_whatsapp (cliente_id, tienda, autor, acepta_en, actualizado_en)
      values (?, ?, ?, ?, ?) on conflict (cliente_id) do nothing`).bind(clienteId, tienda, autor, ahora, ahora).run();
    return (await env.DB.prepare('select estado from bienvenidas_whatsapp where cliente_id = ?').bind(clienteId)
      .first<{ estado: string }>())?.estado ?? null;
  } catch { return null; }
}

/** GET /api/socios/bienvenida: si la caja ofrece la casilla y si es simulada. */
export function configBienvenida(env: Env): Response {
  const modo = modoBienvenida(env);
  return json({ activa: !!modo, simulada: modo === 'simulada' });
}

/** POST /api/socios/bienvenida { id }: manda la bienvenida del socio que esta sesión acaba de registrar. */
export async function mandarBienvenida(request: Request, env: Env, autor: string): Promise<Response> {
  const modo = modoBienvenida(env);
  if (!modo) return json({ error: 'La bienvenida por WhatsApp no está configurada.' }, 503);
  const cuerpo = await request.json().then((c) => (c && typeof c === 'object' ? c : {}) as Record<string, unknown>, () => ({} as Record<string, unknown>));
  const id = String(cuerpo.id ?? '');
  if (!UUID.test(id)) return json({ error: 'Socio inválido.' }, 400);

  const fila = await env.DB.prepare(`select b.estado, b.autor, b.acepta_en, b.intentos, b.tienda, c.numero, c.nombre, c.telefono
    from bienvenidas_whatsapp b join clientes c on c.id = b.cliente_id where b.cliente_id = ?`).bind(id)
    .first<{ estado: string; autor: string; acepta_en: string; intentos: number; tienda: string; numero: number; nombre: string; telefono: string }>();
  // Mismo mensaje si no aceptó o si lo registró otra sesión: no se revela nada del socio.
  if (!fila || fila.autor !== autor) return json({ error: 'Este socio no aceptó la bienvenida por WhatsApp en esta caja.' }, 404);
  if (TERMINADOS.includes(fila.estado)) return json({ estado: fila.estado });
  const ahora = new Date();
  if (ahora.getTime() - Date.parse(fila.acepta_en) > VIGENCIA_MS)
    return json({ error: 'Pasaron más de 24 horas desde el alta. Usa «Mandar por WhatsApp».' }, 409);
  const telefono = String(fila.telefono ?? '').replace(/\D/g, '');
  if (telefono.length !== 10) return json({ error: 'El teléfono del socio necesita revisión.' }, 409);

  // Reclamar antes de llamar a Meta: dos clics o una pestaña duplicada no mandan dos.
  const reclamo = await env.DB.prepare(`update bienvenidas_whatsapp set estado = 'enviando', intentos = intentos + 1, actualizado_en = ?1
    where cliente_id = ?2 and autor = ?3 and intentos < ?4
      and (estado in ('pendiente', 'fallida') or (estado = 'enviando' and actualizado_en < ?5))
    returning intentos`)
    .bind(ahora.toISOString(), id, autor, INTENTOS_BIENVENIDA, new Date(ahora.getTime() - ENVIO_COLGADO_MS).toISOString())
    .first<{ intentos: number }>();
  if (!reclamo) return fila.intentos >= INTENTOS_BIENVENIDA
    ? json({ error: `Ya se intentó ${INTENTOS_BIENVENIDA} veces. Usa «Mandar por WhatsApp».` }, 429)
    : json({ error: 'La bienvenida ya se está enviando.' }, 409);

  const datos = { telefono, nombre: fila.nombre, numero: fila.numero, tienda: fila.tienda };
  const terminar = (estado: string, mensajeId: string | null, error: string | null) =>
    env.DB.prepare('update bienvenidas_whatsapp set estado = ?, mensaje_id = ?, error = ?, actualizado_en = ? where cliente_id = ?')
      .bind(estado, mensajeId, error, new Date().toISOString(), id).run();

  if (modo === 'simulada') {
    await terminar('simulada', null, null);
    return json({ estado: 'simulada', vista: vistaBienvenida(datos) });
  }

  let respuesta: Response | null = null;
  try {
    respuesta = await fetch(`https://graph.facebook.com/v26.0/${numeroDeEnvio(env)}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(mensajeBienvenida(env, datos)),
      signal: AbortSignal.timeout(ESPERA_META_MS),
    });
  } catch { /* sin red o sin respuesta a tiempo: igual que un rechazo */ }
  if (!respuesta?.ok) {
    // Solo el código de error de Meta: nunca teléfono, nombre ni texto.
    const error = await respuesta?.json().then((c: any) => c?.error?.code ?? null, () => null) ?? null;
    console.error(JSON.stringify({ event: 'whatsapp_bienvenida_fallo', status: respuesta?.status ?? 0, error }));
    await terminar('fallida', null, error === null ? String(respuesta?.status ?? 0) : String(error));
    return json({ error: 'No se pudo mandar la bienvenida por WhatsApp.', intentos: reclamo.intentos }, 502);
  }
  const mensajeId = await respuesta.json().then((c: any) => String(c?.messages?.[0]?.id ?? ''), () => '');
  await terminar('enviada', mensajeId || null, null);
  return json({ estado: 'enviada' }, 201);
}
