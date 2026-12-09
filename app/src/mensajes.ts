// Conversaciones de WhatsApp (Issue #287 y #290). El Worker de WhatsApp guarda cada
// mensaje entrante en KV (`event:*`, 7 días). Las respuestas del personal se guardan
// aqui mismo como `saliente:*` (7 días), con quien las envió.
// Meta solo deja escribir libremente dentro de 24 h del último mensaje del cliente.
const VENTANA_MS = 24 * 60 * 60 * 1000;
const RETENCION = 7 * 86400;
// #1063: por clase de clave (entrantes y salientes), las más recientes. Con el doble de lecturas cabe en las 1,000 operaciones de KV por petición.
const MAXIMO = 350;
const PAGINAS = 20;   // ponytail: hasta 20 mil claves por prefijo; con 7 días de retención y sin avisos de estado sobra
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' },
});

export interface Mensaje {
  id: string; sentido: 'entrante' | 'saliente'; de: string; texto: string; tipo: string;
  hora: string; nombre: string; enviado_por: string;
}
export interface Conversacion {
  de: string; nombre: string; ultimo: string; puede_responder: boolean; sin_telefono: boolean; mensajes: Mensaje[];
}

// Issue #1047: quien usa nombre de usuario de WhatsApp puede llegar sin teléfono, solo con su BSUID (`from_user_id`). La clave de la
// conversación es el teléfono si algún mensaje lo trae y, si no, el BSUID (misma regla que whatsapp/asistente.mjs). Se le responde con `recipient`.
const esBsuid = (clave: string) => /^[A-Z]{2}\.(ENT\.)?[A-Za-z0-9]{1,128}$/.test(clave);

/**
 * Las MAXIMO claves más recientes del prefijo (#1063). Las claves son UUID o wamid al azar: antes se tomaban las 200 primeras en
 * orden alfabético, una muestra al azar de los 7 días. Todas se guardan con 7 días de vida, así que su vencimiento ordena por fecha.
 * `desde` es el vencimiento de la más vieja que quedó si hubo que recortar (0 si cupieron todas).
 */
const claves = async (kv: KVNamespace, prefijo: string) => {
  const lista: { name: string; expiration?: number }[] = [];
  let cursor: string | undefined;
  for (let pagina = 0; pagina < PAGINAS; pagina++) {
    const r = await kv.list({ prefix: prefijo, limit: 1000, cursor });
    lista.push(...r.keys);
    if (r.list_complete) break;
    cursor = r.cursor;
  }
  lista.sort((a, b) => (b.expiration ?? 0) - (a.expiration ?? 0));
  const recientes = lista.slice(0, MAXIMO);
  return { recientes, desde: lista.length > MAXIMO ? recientes.at(-1)?.expiration ?? 0 : 0 };
};

// Un evento sin hora válida no tumba toda la lista (toISOString lanza con una fecha inválida).
const horaDe = (t: unknown) => { const d = new Date(Number(t) * 1000); return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString(); };

const leer = async (kv: KVNamespace, clave: string): Promise<any> => {
  try { const crudo = await kv.get(clave); return crudo ? JSON.parse(crudo) : null; } catch { return null; }
};

/** Todas las conversaciones, de la más reciente a la más antigua. null = sin almacén (sandbox). */
export async function conversaciones(env: Env, ahora = Date.now()): Promise<Conversacion[] | null> {
  const kv = env.WHATSAPP_EVENTOS;
  if (!kv) return null;
  const mensajes: Mensaje[] = [];
  const telefonos = new Map<string, string>();   // BSUID → teléfono, de los mensajes que traen ambos
  // Entrantes y salientes cubren el mismo periodo: si alguno se recortó, lo anterior a su mensaje más viejo no se muestra
  // (si no, las conversaciones de la orilla salen solo con un lado).
  const [entrantes, salientes] = await Promise.all([claves(kv, 'event:'), claves(kv, 'saliente:')]);
  const desde = Math.max(entrantes.desde, salientes.desde);
  const vigentes = (lista: { name: string; expiration?: number }[]) => lista.filter((c) => (c.expiration ?? Infinity) >= desde);
  const [eventos, registros] = await Promise.all([vigentes(entrantes.recientes), vigentes(salientes.recientes)]
    .map((lista) => Promise.all(lista.map((c) => leer(kv, c.name)))));
  for (const evento of eventos) {
    for (const entrada of evento?.entry ?? []) for (const cambio of entrada?.changes ?? []) {
      // #1063: lo que el equipo contesta desde WhatsApp Business (eco de coexistencia, #507) también se ve aquí.
      if (cambio?.field === 'smb_message_echoes') {
        for (const e of cambio.value?.message_echoes ?? []) {
          const para = String(e?.to ?? '') || String(e?.to_user_id ?? '');
          if (!para || e?.type === 'reaction') continue;
          mensajes.push({ id: String(e.id ?? ''), sentido: 'saliente', de: para, tipo: String(e.type ?? ''),
            texto: e.type === 'text' ? String(e.text?.body ?? '').slice(0, 1000) : `[${e.type}]`,
            hora: horaDe(e.timestamp), nombre: '', enviado_por: 'equipo (WhatsApp Business)' });
        }
        continue;
      }
      if (cambio?.field !== 'messages') continue;
      const nombres = new Map<string, string>((cambio.value?.contacts ?? []).flatMap((c: any) => [c.wa_id, c.user_id]
        .filter(Boolean).map((id: string) => [id, c.profile?.name ?? ''] as [string, string])));
      for (const m of cambio.value?.messages ?? []) {
        const telefono = String(m.from ?? ''), bsuid = String(m.from_user_id ?? '');
        if (telefono && esBsuid(bsuid)) telefonos.set(bsuid, telefono);
        if (!telefono && !esBsuid(bsuid)) continue;
        if (m.type === 'reaction') continue;   // #1063: un 👍 a un mensaje no es un mensaje
        mensajes.push({ id: String(m.id ?? ''), sentido: 'entrante', de: telefono || bsuid, tipo: String(m.type ?? ''),
          texto: m.type === 'text' ? String(m.text?.body ?? '').slice(0, 1000)
            : m.type === 'interactive' ? String(m.interactive?.button_reply?.title ?? '').slice(0, 1000) || '[interactive]' : `[${m.type}]`,
          hora: horaDe(m.timestamp), nombre: nombres.get(telefono) ?? nombres.get(bsuid) ?? '', enviado_por: '' });
      }
    }
  }
  for (const r of registros) {
    if (r?.id && r?.para) mensajes.push({ id: String(r.id), sentido: 'saliente', de: String(r.para), tipo: 'text',
      texto: String(r.texto ?? ''), hora: String(r.creado ?? ''), nombre: '', enviado_por: String(r.enviado_por ?? '') });
  }
  const porCliente = new Map<string, Mensaje[]>();
  for (const m of mensajes) {
    m.de = telefonos.get(m.de) ?? m.de;
    porCliente.set(m.de, [...(porCliente.get(m.de) ?? []), m]);
  }
  return [...porCliente.entries()].map(([de, lista]) => {
    lista.sort((a, b) => a.hora.localeCompare(b.hora));
    const ultimoEntrante = [...lista].reverse().find((m) => m.sentido === 'entrante');
    return {
      de,
      nombre: lista.map((m) => m.nombre).find(Boolean) ?? '',
      ultimo: lista[lista.length - 1].hora,
      sin_telefono: esBsuid(de),
      puede_responder: !!ultimoEntrante && ahora - Date.parse(ultimoEntrante.hora) < VENTANA_MS,
      mensajes: lista,
    };
  }).sort((a, b) => b.ultimo.localeCompare(a.ultimo));
}

export async function mensajesApi(env: Env): Promise<Response> {
  const lista = await conversaciones(env);
  if (!lista) return json({ error: 'Los mensajes de WhatsApp no están conectados en esta instancia.' }, 503);
  return json({ conversaciones: lista });
}

/** Responde a un cliente dentro de la ventana de 24 h. Nunca registra el texto en logs. */
export async function responderApi(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = await request.json().catch(() => ({})) as { de?: unknown; texto?: unknown };
  const de = String(cuerpo.de ?? '');
  const texto = String(cuerpo.texto ?? '').trim();
  if (!/^\d{8,15}$/.test(de) && !esBsuid(de)) return json({ error: 'Número de cliente inválido.' }, 400);
  if (!texto || texto.length > 1000) return json({ error: 'El mensaje debe tener entre 1 y 1000 caracteres.' }, 400);
  if (!env.WHATSAPP_ACCESS_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID || !env.WHATSAPP_EVENTOS)
    return json({ error: 'El envío de WhatsApp no está configurado en esta instancia.' }, 503);

  const lista = await conversaciones(env);
  const conversacion = lista?.find((c) => c.de === de);
  if (!conversacion?.puede_responder)
    return json({ error: 'Fuera de la ventana de 24 h: el cliente tiene que escribir primero.' }, 409);

  const envio = await fetch(`https://graph.facebook.com/v26.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...(esBsuid(de) ? { recipient: de } : { to: de }), type: 'text', text: { body: texto } }),
  });
  if (!envio.ok) {
    console.error(JSON.stringify({ event: 'whatsapp_envio_personal_fallo', status: envio.status }));
    return json({ error: 'No se pudo enviar el mensaje. Intenta de nuevo.' }, 502);
  }
  const id = String((await envio.json().catch(() => ({})) as any)?.messages?.[0]?.id ?? crypto.randomUUID());
  await env.WHATSAPP_EVENTOS.put(`saliente:${id}`,
    JSON.stringify({ id, para: de, texto, enviado_por: correo, creado: new Date().toISOString() }),
    { expirationTtl: RETENCION });
  return json({ id }, 201);
}
