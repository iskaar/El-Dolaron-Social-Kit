/**
 * Código para gastar Dolarones mandado por WhatsApp (Issue #1137).
 *
 * Cuando al socio no le llega el SMS del portal (o nunca ha entrado), la caja lo busca por teléfono o número y pide
 * «Mandar código por WhatsApp»: el servidor manda 6 dígitos al teléfono registrado del socio con la plantilla de
 * autenticación de Meta (`WHATSAPP_PLANTILLA_CODIGO`). El cliente se los dice a la cajera, que los teclea en «Validar».
 * Desde ahí es la misma autorización que el código del portal: 5 minutos, un solo canje y hasta el saldo disponible al
 * mandarlo; vive en la misma fila de `codigos_cliente` (auth_uid = 'whatsapp'), así que mandar uno anula el anterior.
 *
 * La caja nunca ve el código: solo su huella queda en D1. 5 tecleos equivocados lo anulan; a un socio se le mandan a lo
 * más 3 códigos cada 15 minutos y uno cada 30 segundos. Cada envío deja fila en `codigos_whatsapp_envios` con quién lo
 * pidió y en qué tienda (migración 104), nunca el código ni el teléfono. Sin plantilla configurada la caja no ofrece el botón.
 */
import {
  AUTH_WHATSAPP, INTENTOS_WHATSAPP, WHATSAPP_SIN_AGOTAR, contarFalloWhatsapp, hashCodigoWhatsapp, saldo, socioConSaldo,
  type FilaCliente,
} from './dolarones.ts';

export const VIGENCIA_WHATSAPP_MS = 5 * 60_000;
export const ENVIOS_WHATSAPP = 3;
export const VENTANA_ENVIOS_MS = 15 * 60_000;
export const ESPERA_REENVIO_MS = 30_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** El número de la tienda que manda (el primero de la lista, como el Worker de WhatsApp). */
const numeroDeEnvio = (env: Env) => String(env.WHATSAPP_PHONE_NUMBER_ID ?? '').split(',')[0].trim();

/** La caja ofrece el botón solo si hay token, número y plantilla. */
export function codigoWhatsappListo(env: Env): boolean {
  return !!(env.WHATSAPP_ACCESS_TOKEN && numeroDeEnvio(env) && String(env.WHATSAPP_PLANTILLA_CODIGO ?? '').trim());
}

/** 6 dígitos al azar, sin sesgo: se descartan los valores arriba del último múltiplo de 1,000,000 que cabe en 32 bits. */
export function seisDigitos(): string {
  const a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= 4_294_000_000);
  return String(a[0] % 1_000_000).padStart(6, '0');
}

/** Cuerpo de la plantilla de autenticación de Meta con botón «Copiar código»: el código va en el cuerpo y en el botón. */
export function mensajePlantilla(env: Env, telefono: string, digitos: string) {
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: '52' + telefono, type: 'template',
    template: {
      name: String(env.WHATSAPP_PLANTILLA_CODIGO).trim(),
      language: { code: String(env.WHATSAPP_PLANTILLA_IDIOMA ?? '').trim() || 'es_MX' },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: digitos }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: digitos }] },
      ],
    },
  };
}

const leerCuerpo = (request: Request) =>
  request.json().then((c) => (c && typeof c === 'object' ? c : {}) as Record<string, unknown>, () => ({} as Record<string, unknown>));

/** POST /api/socios/whatsapp { cliente_id }: manda el código. Responde los últimos 4 dígitos del teléfono y la hora en que vence. */
export async function mandarCodigoWhatsapp(request: Request, env: Env, autor: string, tienda: string): Promise<Response> {
  if (!codigoWhatsappListo(env)) return json({ error: 'El código por WhatsApp no está configurado.' }, 503);
  const clienteId = String((await leerCuerpo(request)).cliente_id ?? '');
  if (!UUID.test(clienteId)) return json({ error: 'Busca primero al socio.' }, 400);
  const cliente = await env.DB.prepare('select id, telefono from clientes where id = ?')
    .bind(clienteId).first<{ id: string; telefono: string }>();
  if (!cliente) return json({ error: 'El socio no existe.' }, 404);
  const telefono = String(cliente.telefono ?? '').replace(/\D/g, '');
  if (telefono.length !== 10) return json({ error: 'El teléfono del socio necesita revisión: no se puede mandar el código.' }, 409);

  const ahora = new Date(), ahoraIso = ahora.toISOString();
  const { disponible } = await saldo(env, cliente.id, ahoraIso);
  if (disponible <= 0) return json({ error: 'El socio no tiene Dolarones disponibles hoy.' }, 409);

  // Tope de envíos en una sola sentencia: dos clics o dos cajas a la vez no mandan dos.
  const envio = await env.DB.prepare(`insert into codigos_whatsapp_envios (cliente_id, autor, tienda, creado_en)
    select ?1, ?2, ?3, ?4
    where (select count(*) from codigos_whatsapp_envios where cliente_id = ?1 and creado_en > ?5) < ?6
      and not exists (select 1 from codigos_whatsapp_envios where cliente_id = ?1 and creado_en > ?7)
    returning id`)
    .bind(cliente.id, autor, tienda || '', ahoraIso, new Date(ahora.getTime() - VENTANA_ENVIOS_MS).toISOString(), ENVIOS_WHATSAPP,
      new Date(ahora.getTime() - ESPERA_REENVIO_MS).toISOString())
    .first<{ id: number }>();
  if (!envio) {
    const recientes = await env.DB.prepare('select count(*) as n from codigos_whatsapp_envios where cliente_id = ? and creado_en > ?')
      .bind(cliente.id, new Date(ahora.getTime() - VENTANA_ENVIOS_MS).toISOString()).first<{ n: number }>();
    return json({ error: (recientes?.n ?? 0) >= ENVIOS_WHATSAPP
      ? `Ya se mandaron ${ENVIOS_WHATSAPP} códigos a este socio en 15 minutos. Espera o cobra sin Dolarones.`
      : 'Espera 30 segundos antes de mandar otro código.' }, 429);
  }

  const digitos = seisDigitos();
  const tokenHash = (await hashCodigoWhatsapp(cliente.id, 'DW-' + digitos))!;
  // Sin transacción abierta mientras Meta contesta: el envío ya quedó como «pendiente» y el código se guarda al confirmarse.
  let respuesta: Response | null = null;
  try {
    respuesta = await fetch(`https://graph.facebook.com/v26.0/${numeroDeEnvio(env)}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(mensajePlantilla(env, telefono, digitos)),
    });
  } catch { /* sin red hacia Meta: igual que un rechazo */ }
  if (!respuesta?.ok) {
    // Solo el código de error de Meta: nunca teléfono ni código.
    const error = await respuesta?.json().then((c: any) => c?.error?.code ?? null, () => null) ?? null;
    console.error(JSON.stringify({ event: 'whatsapp_codigo_fallo', status: respuesta?.status ?? 0, error }));
    await env.DB.prepare("update codigos_whatsapp_envios set resultado = 'fallo' where id = ?").bind(envio.id).run();
    return json({ error: 'No se pudo mandar el WhatsApp. Revisa que el socio tenga WhatsApp en su número registrado o cobra sin Dolarones.' }, 502);
  }
  const mensajeId = await respuesta.json().then((c: any) => String(c?.messages?.[0]?.id ?? ''), () => '');
  const expira = new Date(Date.now() + VIGENCIA_WHATSAPP_MS).toISOString();
  // El máximo es el saldo disponible al mandarlo, como el código del portal sin máximo: en caja se pregunta cuántos usa.
  await env.DB.batch([
    env.DB.prepare(`insert into codigos_cliente (cliente_id, token_hash, auth_uid, maximo, creado_en, expira_en, venta_id)
      values (?, ?, '${AUTH_WHATSAPP}', ?, ?, ?, '')
      on conflict (cliente_id) do update set token_hash = excluded.token_hash, auth_uid = excluded.auth_uid,
      maximo = excluded.maximo, creado_en = excluded.creado_en, expira_en = excluded.expira_en, venta_id = ''`)
      .bind(cliente.id, tokenHash, disponible, ahoraIso, expira),
    env.DB.prepare("update codigos_whatsapp_envios set resultado = 'enviado', mensaje_id = ? where id = ?").bind(mensajeId || null, envio.id),
  ]);
  return json({ termina: telefono.slice(-4), expira_en: expira, maximo: disponible }, 201);
}

/**
 * POST /api/socios/whatsapp/verificar { cliente_id, codigo }: comprueba los 6 dígitos sin consumirlos. Responde lo mismo
 * que /api/socios/codigo (socio, saldo, máximo y vencimiento) más `codigo` (DW-######), que la caja manda con la venta.
 */
export async function verificarCodigoWhatsapp(request: Request, env: Env): Promise<Response> {
  const cuerpo = await leerCuerpo(request);
  const clienteId = String(cuerpo.cliente_id ?? '');
  const digitos = String(cuerpo.codigo ?? '').replace(/\D/g, '');
  if (!UUID.test(clienteId)) return json({ error: 'Busca primero al socio.' }, 400);
  if (digitos.length !== 6) return json({ error: 'Escribe los 6 números que le llegaron por WhatsApp.' }, 400);
  const codigo = 'DW-' + digitos;
  const tokenHash = await hashCodigoWhatsapp(clienteId, codigo);
  const fila = await env.DB.prepare(`select c.id, c.numero, c.nombre, c.telefono, k.token_hash, k.maximo, k.expira_en
    from codigos_cliente k join clientes c on c.id = k.cliente_id
    where k.cliente_id = ? and k.auth_uid = '${AUTH_WHATSAPP}' and k.venta_id = '' and k.expira_en > ? and ${WHATSAPP_SIN_AGOTAR}`)
    .bind(clienteId, new Date().toISOString())
    .first<FilaCliente & { token_hash: string; maximo: number; expira_en: string }>();
  if (!fila) return json({ error: 'No hay un código de WhatsApp vigente para este socio: venció, ya se usó o se anuló. Manda otro.' }, 403);
  if (fila.token_hash !== tokenHash) {
    const quedan = await contarFalloWhatsapp(env, clienteId, tokenHash);
    return json({ error: quedan ? `Código equivocado. ${quedan === 1 ? 'Queda 1 intento' : `Quedan ${quedan} intentos`}.`
      : `Código equivocado ${INTENTOS_WHATSAPP} veces: se anuló. Manda otro.` }, 403);
  }
  const { token_hash: _huella, maximo, expira_en, ...cliente } = fila;
  return json({ ...await socioConSaldo(env, cliente), maximo, expira_en, codigo, llegada_pendiente: false });
}
