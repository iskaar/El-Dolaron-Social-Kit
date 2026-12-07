import { BAJA, esBaja, esSimple, respuestaFijaConClave, RESPALDO } from './respuestas.mjs';
import { registrarContacto } from './contacto.mjs';
import { cargaDe, comoMensaje, esInteractivo, legibleDe, respaldoDe } from './interactivos.mjs';
import { SUCURSALES, tiendasAbiertas } from './sucursales.mjs';
import { enRafaga, MAX_TARJETAS, recortar, reservarModelo, SIN_CUOTA } from './limites.mjs';
import { atenderAlta } from './alta.mjs';
import { herramientaUsada, registrarResumen } from './resumen.mjs';
import { destino, esFinDeConversacion, estaPausado, generarRespuesta, guardarTurno, interpretar, leerHistorial, leerTienda, PAUSA_SEGUNDOS, pausar, recordarTienda, resolverRemitente, RETENCION_SEGUNDOS } from './asistente.mjs';

const encoder = new TextEncoder();
// Issue #673: si el texto ya trae el enlace ?pieza=<codigo> de una pieza, no se repite su tarjeta.
const enlaceDePieza = (texto, codigo) => new RegExp(`\\?pieza=${codigo}(?![\\w-])`).test(texto);
const maxBytes = 1024 * 1024;
const reply = (text, status = 200) => new Response(text, {
  status,
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Issue #507: página de alta de coexistencia; responde 404 mientras ALTA_CONFIG_ID no exista.
    if (url.hostname === 'whatsapp.eldolaron.com' && url.pathname === '/alta') return atenderAlta(request, env);
    if (url.hostname !== 'whatsapp.eldolaron.com' || url.pathname !== '/webhook') {
      return reply('Not found', 404);
    }
    if (request.method === 'GET') {
      if (!env.WHATSAPP_VERIFY_TOKEN) return reply('Not configured', 503);
      const token = url.searchParams.get('hub.verify_token');
      const challenge = url.searchParams.get('hub.challenge');
      if (url.searchParams.get('hub.mode') !== 'subscribe' || !token || !challenge) {
        return reply('Invalid verification request', 400);
      }
      // HMAC verification avoids timing-dependent secret string comparisons.
      const key = await crypto.subtle.importKey('raw', encoder.encode(env.WHATSAPP_VERIFY_TOKEN),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
      const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(env.WHATSAPP_VERIFY_TOKEN));
      if (!await crypto.subtle.verify('HMAC', key, signature, encoder.encode(token))) {
        return reply('Forbidden', 403);
      }
      return reply(challenge);
    }
    if (request.method !== 'POST') {
      const response = reply('Method not allowed', 405);
      response.headers.set('Allow', 'GET, POST');
      return response;
    }
    // Do not acknowledge events until authenticating and persisting them.
    if (!env.META_APP_SECRET || !env.EVENTS) return reply('Not configured', 503);
    const signature = request.headers.get('x-hub-signature-256');
    if (!signature || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return reply('Forbidden', 403);
    if (Number(request.headers.get('content-length')) > maxBytes) return reply('Payload too large', 413);
    const reader = request.body?.getReader();
    if (!reader) return reply('Missing payload', 400);
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          return reply('Payload too large', 413);
        }
        chunks.push(value);
      }
    } catch {
      return reply('Incomplete payload', 400);
    } finally {
      reader.releaseLock();
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const key = await crypto.subtle.importKey('raw', encoder.encode(env.META_APP_SECRET),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const bytes = Uint8Array.from(signature.slice(7).match(/../g), hex => parseInt(hex, 16));
    if (!await crypto.subtle.verify('HMAC', key, bytes, body)) return reply('Forbidden', 403);
    let event;
    try {
      event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    } catch {
      return reply('Invalid JSON', 400);
    }
    if (event?.object !== 'whatsapp_business_account' || !Array.isArray(event.entry)) {
      return reply('Invalid WhatsApp event', 400);
    }
    try {
      // shortcut: seven-day private inbox only; add processing before automated replies.
      await env.EVENTS.put(`event:${crypto.randomUUID()}`, body, { expirationTtl: 7 * 86400 });
    } catch {
      console.error(JSON.stringify({ event: 'whatsapp_storage_failed' }));
      return reply('Storage unavailable', 503);
    }
    console.log(JSON.stringify({ event: 'whatsapp_event_saved' }));
    // Issue #285: la respuesta va despues de guardar; un fallo de envio no cambia el acuse a Meta.
    const respuestas = responderMensajes(event, env, ctx).catch(() => console.error(JSON.stringify({ event: 'whatsapp_reply_error' })));
    if (ctx) ctx.waitUntil(respuestas);
    else await respuestas;
    return reply('EVENT_RECEIVED');
  },
};

/**
 * Responde a cada mensaje del cliente una sola vez. Un mensaje corto que cae en el FAQ (saludo,
 * horario, ubicación, promo) se contesta fijo, sin modelo (Issue #499); el resto va al asistente
 * si hay clave y el modelo contesta, y si no, al FAQ fijo. Si el asistente escala o el equipo
 * contesta desde la app (eco de coexistencia, #507), la conversacion queda pausada.
 */
async function responderMensajes(event, env, ctx) {
  if (!env.WHATSAPP_ACCESS_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) return;
  // Issue #507: el 442 y el 444 (coexistencia) comparten Worker; se contesta desde el número que
  // recibió el mensaje, solo si está en la lista. El primero es el de siempre (eventos sin metadata).
  const numeros = String(env.WHATSAPP_PHONE_NUMBER_ID).split(',').map((n) => n.trim()).filter(Boolean);
  for (const entrada of event.entry) {
    for (const cambio of entrada.changes ?? []) {
      // Issue #507 (coexistencia): el equipo contestó desde la app WhatsApp Business; el bot se calla
      // en ese chat la misma pausa que al escalar, para no contestar encima de una persona.
      if (cambio.field === 'smb_message_echoes') {
        for (const eco of cambio.value?.message_echoes ?? []) {
          // Issue #1047: sin teléfono visible el eco trae solo `to_user_id`.
          const quien = await resolverRemitente(env.EVENTS, eco?.to, eco?.to_user_id);
          if (quien) await pausar(env.EVENTS, quien);
        }
        continue;
      }
      if (cambio.field !== 'messages') continue;
      // Aviso de estado `failed` de Meta (una ficha o respuesta que no se entregó): solo el código del error, sin teléfono ni texto.
      for (const estado of cambio.value?.statuses ?? []) {
        if (estado?.status === 'failed') console.error(JSON.stringify({ event: 'whatsapp_entrega_fallida', codigo: Number(estado.errors?.[0]?.code) || null }));
      }
      const desde = cambio.value?.metadata?.phone_number_id ?? numeros[0];
      if (!numeros.includes(desde)) continue;
      for (const mensaje of cambio.value?.messages ?? []) {
        if (!SE_CONTESTA.has(mensaje.type) || !mensaje.id) continue;
        // Issue #1047: a quién se contesta y con qué clave se guarda (teléfono o, si no llega, el BSUID).
        const de = await resolverRemitente(env.EVENTS, mensaje.from, mensaje.from_user_id);
        if (!de) continue;
        // Meta reintenta los eventos; la marca evita contestar dos veces el mismo mensaje.
        const marca = `respondido:${mensaje.id}`;
        if (await env.EVENTS.get(marca)) continue;
        await env.EVENTS.put(marca, '1', { expirationTtl: 7 * 86400 });
        if (await estaPausado(env.EVENTS, de)) continue;
        // Issue #503: un número que manda demasiado por minuto no recibe nada (ni FAQ): corta bucles y floods.
        if (await enRafaga(env.EVENTS, de)) { console.log(JSON.stringify({ event: 'whatsapp_limite', motivo: 'rafaga' })); continue; }

        // Issue #1030: resumen anónimo (solo categorías; nunca teléfono, texto ni ids). No retrasa ni rompe la respuesta.
        const historial = await leerHistorial(env.EVENTS, de);
        let tiendaElegida = null;
        const resumir = async (resolucion, extra = {}) => {
          await registrarResumen(env, ctx, { tipo: mensaje.type, resolucion, primero: historial.length === 0,
            anuncio: Boolean(mensaje.referral), escalo: false, herramienta: '', ...extra });
          // Issue #1045: registro del contacto en la app (teléfono o BSUID, hora, tienda, anuncio, escaló). Una vez por mensaje atendido; la imagen siempre avisa al equipo.
          await registrarContacto(env, ctx, { de, mensaje, elegida: tiendaElegida, escalo: Boolean(extra.escalo) || resolucion === 'imagen' });
        };

        if (mensaje.type === 'image') {
          await enviarYGuardar(env, desde, de, IMAGEN);
          await avisarSinEsperar(env, ctx, de, 'imagen');
          await resumir('imagen');
          continue;
        }
        // Issue #1034: el toque de un botón de tienda se atiende como si hubiera escrito su nombre.
        const toque = mensaje.type === 'interactive' ? textoDeToque(mensaje.interactive) : null;
        // Issue #1025: un audio, una ubicación o un video antes se quedaban sin respuesta.
        if (mensaje.type !== 'text' && !toque) {
          await enviarYGuardar(env, desde, de, SOLO_TEXTO);
          await resumir('solo_texto');
          continue;
        }
        const texto = toque ?? String(mensaje.text?.body ?? '');
        // Issue #1045: «BAJA DE REGISTRO» lo atiende una persona. Respuesta fija y aviso a gerencia; este mensaje no se registra ni va al modelo.
        if (mensaje.type === 'text' && esBaja(texto)) {
          await enviarYGuardar(env, desde, de, BAJA);
          await pausar(env.EVENTS, de);
          await avisarSinEsperar(env, ctx, de, 'baja');
          continue;
        }
        if (esFinDeConversacion(texto, historial.length > 0)) { await resumir('fin_conversacion'); continue; }
        // Issue #1025: Meta manda `referral` en el primer mensaje de quien llega de un anuncio de Clic a WhatsApp.
        // Solo se cuenta (sin datos del anuncio en el log); la respuesta no cambia por eso.
        if (mensaje.referral && historial.length === 0) console.log(JSON.stringify({ event: 'whatsapp_anuncio' }));

        let respuesta;
        let tarjetas = [];
        let resolucion = 'modelo';
        const herramientas = [];
        const fija = esSimple(texto) ? respuestaFijaConClave(texto) : null;
        // Issue #1041: la tienda elegida (botón o ficha de UNA sucursal) se recuerda para avisar a esa caja si hay que escalar. La última gana.
        const elegida = (mensaje.type === 'interactive' ? claveDeToque(mensaje.interactive) : null) ?? /^sucursal:(\w+)$/.exec(fija?.clave ?? '')?.[1];
        if (elegida) { tiendaElegida = elegida; await recordarTienda(env.EVENTS, de, elegida).catch(() => {}); }
        if (fija) {
          respuesta = { mensajes: fija.mensajes, texto: fija.texto, puntaje: 0, escalar: false };
          resolucion = `fija:${fija.clave}`;
        } else {
          // Issue #503: cuota del modelo por número y por día para toda la tienda; el FAQ fijo no la gasta.
          const limite = env.ANTHROPIC_API_KEY ? await reservarModelo(env.EVENTS, de) : null;
          if (limite) console.log(JSON.stringify({ event: 'whatsapp_limite', motivo: limite }));
          try {
            if (!env.ANTHROPIC_API_KEY) throw new Error('sin clave');
            if (limite === 'global') throw new Error('cuota global');
            if (limite === 'numero') { respuesta = { mensajes: [SIN_CUOTA], texto: SIN_CUOTA, puntaje: 0, escalar: false }; resolucion = 'sin_cuota'; }
            else {
              // Issue #499 (B.4): las piezas con foto pública de la última búsqueda van como tarjetas.
              const consultar = env.TIENDA && env.ASISTENTE_TOKEN ? async (nombre, entrada) => {
                const resultado = await consultarTienda(env, nombre, entrada);
                if (nombre === 'buscar_productos') tarjetas = (resultado.productos ?? []).filter((p) => p.foto && p.codigo);
                return resultado;
              } : null;
              const pedir = () => generarRespuesta(historial, recortar(texto), env.ANTHROPIC_API_KEY, consultar, herramientas);
              // Issue #1034: un reintento antes de rendirse; las tarjetas de un intento fallido no se mandan.
              const crudo = await pedir().catch(() => { tarjetas = []; return pedir(); });
              respuesta = interpretar(crudo);
              respuesta.mensajes = [respuesta.texto];
            }
          } catch (error) {
            // Issue #499: sin esto el fallo del modelo era invisible y el cliente solo veía el respaldo.
            // Solo el motivo corto (p. ej. «modelo 401»), nunca la clave ni el texto del cliente.
            console.error(JSON.stringify({ event: 'whatsapp_modelo_fallo', motivo: String(error?.message ?? error).slice(0, 120) }));
            // Issue #1034: sin respuesta del modelo (tras el reintento) sale el respaldo, que no cita ningún horario, y se escala a una
            // persona con su aviso (#1029). Con la cuota agotada no se escala: es un freno de costo, no una falla.
            respuesta = { mensajes: [RESPALDO], texto: RESPALDO, puntaje: 0, escalar: !limite };
            tarjetas = [];
            resolucion = limite ? 'sin_cuota' : 'respaldo';
          }
        }
        const herramienta = herramientaUsada(herramientas);
        if (!respuesta.texto) { await resumir(resolucion, { herramienta }); continue; }
        const [primero, ...siguientes] = respuesta.mensajes;
        if (!await enviarYGuardar(env, desde, de, primero)) { await resumir(resolucion, { herramienta }); continue; }
        await guardarTurno(env.EVENTS, de, texto, respuesta.texto);
        for (const m of siguientes) await enviarYGuardar(env, desde, de, m);
        for (const p of tarjetas.filter((t) => !enlaceDePieza(respuesta.texto, t.codigo)).slice(0, MAX_TARJETAS)) await enviarYGuardar(env, desde, de, `${p.nombre} · ${p.precio} · ${p.codigo}\n${p.url}`, p.foto);
        if (respuesta.escalar) {
          await pausar(env.EVENTS, de);
          await avisarSinEsperar(env, ctx, de, 'escalada');
        }
        await resumir(resolucion, { escalo: Boolean(respuesta.escalar), herramienta });
      }
    }
  }
}

/**
 * Issue #1029, #1041: avisa a la tienda que la persona eligió (si está abierta) o, si no, a gerencia (push de la app, #600) que una persona espera respuesta. Va con waitUntil: ni la
 * respuesta al cliente ni los mensajes siguientes esperan a la app. Sin ctx (pruebas) se espera aquí.
 */
async function avisarSinEsperar(env, ctx, de, motivo) {
  const aviso = avisarEquipo(env, de, motivo);
  if (ctx) ctx.waitUntil(aviso);
  else await aviso;
}

/**
 * Una sola vez por pausa por conversación (marca `avisado:` con la misma duración). El cuerpo solo lleva el motivo:
 * ni teléfono ni texto del cliente. Si la app no lo acepta, se quita la marca para reintentar con el siguiente mensaje.
 * Nunca lanza: un fallo se registra sin datos y la respuesta al cliente ya salió.
 */
async function avisarEquipo(env, de, motivo) {
  if (!env.TIENDA || !env.ASISTENTE_TOKEN) return;
  // Issue #1045: la baja de registro no comparte marca con la escalada: un aviso reciente de esta persona no debe tragársela.
  const marca = motivo === 'baja' ? `avisado-baja:${de}` : `avisado:${de}`;
  try {
    if (await env.EVENTS.get(marca)) return;
    await env.EVENTS.put(marca, '1', { expirationTtl: PAUSA_SEGUNDOS });
    try {
      // Issue #1041: solo la clave de la tienda elegida, y solo si está abierta ahora; cerrada, sin elegir o festivo sin horario, va a gerencia.
      const guardada = await leerTienda(env.EVENTS, de).catch(() => null);
      // La baja siempre va a gerencia, nunca a una caja.
      const tienda = motivo !== 'baja' && Object.hasOwn(SUCURSALES, guardada ?? '') && tiendasAbiertas()?.includes(SUCURSALES[guardada].nombre) ? guardada : null;
      const r = await env.TIENDA.fetch(new Request('https://tienda.interno/api/asistente/aviso', {
        method: 'POST',
        headers: { 'x-asistente-token': env.ASISTENTE_TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify(tienda ? { motivo, tienda } : { motivo }),
        signal: AbortSignal.timeout(5000),
      }));
      if (!r.ok) throw new Error(`aviso ${r.status}`);
    } catch (error) {
      await env.EVENTS.delete(marca).catch(() => {});
      throw error;
    }
  } catch (error) {
    console.error(JSON.stringify({ event: 'whatsapp_aviso_fallo', motivo, error: String(error?.message ?? error).slice(0, 80) }));
  }
}

/** Clave de la tienda de un toque de botón de tienda (id `tienda:<clave>`), o null. */
const claveDeToque = (interactivo) => {
  const clave = /^tienda:(\w+)$/.exec(String(interactivo?.button_reply?.id ?? ''))?.[1];
  return Object.hasOwn(SUCURSALES, clave) ? clave : null;
};
/** Texto de un toque de botón de tienda, o el título de cualquier otro botón de respuesta. */
function textoDeToque(interactivo) {
  const clave = claveDeToque(interactivo);
  return (clave ? SUCURSALES[clave].nombre : String(interactivo?.button_reply?.title ?? '')) || null;
}

const IMAGEN = 'Recibimos tu imagen. Escríbenos tu pregunta por texto y te ayudamos.';
const SOLO_TEXTO = 'Por aquí solo puedo leer mensajes de texto. Escríbenos tu pregunta o dinos cuál de nuestras 3 tiendas (Soledad, Coronel Romero o Av. Salk) te queda más cerca y te ayudamos.';
// Texto e imagen ya se contestaban; el resto de lo que una persona puede mandar recibe SOLO_TEXTO. Reacciones, stickers,
// mensajes de sistema y tipos sin contenido no se contestan.
const SE_CONTESTA = new Set(['text', 'interactive', 'image', 'audio', 'video', 'document', 'location', 'contacts']);

// Herramientas que atiende la tienda (Issue #296, #499): nombre → ruta de solo lectura y sus parámetros.
const RUTAS = {
  buscar_productos: ['productos', { q: 'q', categoria: 'categoria', talla: 'talla', precio_min: 'min', precio_max: 'max' }],
};

/** Consulta de solo lectura en la app principal. Otra herramienta, error; el token nunca sale a logs. */
async function consultarTienda(env, nombre, entrada) {
  const ruta = Object.hasOwn(RUTAS, nombre) ? RUTAS[nombre] : null;
  if (!ruta) throw new Error('herramienta desconocida');
  const params = new URLSearchParams();
  for (const [de, a] of Object.entries(ruta[1])) {
    const valor = entrada?.[de];
    if (valor !== undefined && valor !== null && valor !== '') params.set(a, String(valor));
  }
  const consulta = String(params) ? `?${params}` : '';
  const respuesta = await env.TIENDA.fetch(new Request(`https://tienda.interno/api/asistente/${ruta[0]}${consulta}`, {
    headers: { 'x-asistente-token': env.ASISTENTE_TOKEN },
  }));
  if (!respuesta.ok) throw new Error(`tienda ${respuesta.status}`);
  return respuesta.json();
}

/**
 * Envia un mensaje por Meta y lo registra para la vista de mensajes. Nunca registra el texto en logs.
 * `mensaje` es un texto o un mensaje con botones (interactivos.mjs, #1034): si Meta lo rechaza se reenvía el texto corto
 * equivalente con los enlaces en claro, y lo que queda en /mensajes es lo que de verdad salió.
 * Con `foto` manda una imagen por enlace y el texto como pie (tarjeta de producto, #499).
 */
async function enviarYGuardar(env, desde, para, mensaje, foto = null) {
  const m = comoMensaje(mensaje);
  const mandar = (carga) => fetch(`https://graph.facebook.com/v26.0/${desde}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...destino(para), ...carga }),
  });
  let texto = esInteractivo(m) ? legibleDe(m) : m.cuerpo;
  let envio = await mandar(foto ? { type: 'image', image: { link: foto, caption: m.cuerpo } } : cargaDe(m));
  // Si la foto es lo que Meta rechaza, el mismo botón sale sin foto antes de caer a texto (la foto no quita el botón).
  if (!envio.ok && m.imagen && !foto) {
    console.error(JSON.stringify({ event: 'whatsapp_imagen_fallo', status: envio.status }));
    const sinFoto = { ...m, imagen: undefined };
    texto = legibleDe(sinFoto);
    envio = await mandar(cargaDe(sinFoto));
  }
  if (!envio.ok && esInteractivo(m)) {
    console.error(JSON.stringify({ event: 'whatsapp_interactivo_fallo', status: envio.status }));
    texto = respaldoDe(m);
    envio = await mandar({ type: 'text', text: { body: texto } });
  }
  if (!envio.ok) {
    console.error(JSON.stringify({ event: 'whatsapp_reply_failed', status: envio.status }));
    return false;
  }
  const id = String((await envio.json().catch(() => ({})))?.messages?.[0]?.id ?? crypto.randomUUID());
  await env.EVENTS.put(`saliente:${id}`, JSON.stringify({ id, para, texto, enviado_por: 'asistente automático',
    creado: new Date().toISOString() }), { expirationTtl: RETENCION_SEGUNDOS });
  return true;
}
