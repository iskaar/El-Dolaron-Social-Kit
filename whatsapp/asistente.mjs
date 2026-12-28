// Asistente de WhatsApp adaptado de Maki (MarKit/maki-worker, Issue #292): respuestas con modelo,
// historial corto por cliente con vencimiento, puntaje de interés y pausa cuando hay que
// escalar al personal. Solo usa los datos aprobados del PROMPT (Issues #292, #497); lo demás se escala.
import { CLAVES_CATEGORIA } from '../app/public/categorias.js';
import { bonoVigente } from './respuestas.mjs';
import { ENLACES, SUCURSALES, fiestasDe, horarioDe, tiendasAbiertas } from './sucursales.mjs';
const MODELO = 'claude-haiku-5-5';
// #1161: el puntaje solo mide (resumen y pruebas); ya no escala por sí solo. Antes, un 7+ pausaba al asistente a media venta
// (mostrar la pieza, pedir el nombre) aunque el modelo no hubiera pedido ESCALAR.
export const HANDOFF_SCORE = 7;
export const HISTORIAL_MAX = 10;
// Tras escalar, el bot calla 30 min para que el equipo conteste en /mensajes; si nadie contesta, vuelve a
// atender (con 24 h el cliente quedaba sin respuesta todo el día, 24/10).
export const PAUSA_SEGUNDOS = 30 * 60;
const RETENCION = 7 * 86400;
// #1161: los que en México también quieren decir «sí»; tras una pregunta del asistente son respuesta (los emojis solos, igual).
const SI = new Set(['ok', 'okok', 'k', 'va', 'sale']);
const FIN = new Set(['ok', 'okok', 'k', 'va', 'sale', 'gracias', 'no gracias', 'ya no', 'no me interesa', 'adios', 'adiós']);

const TIENDAS_PROMPT = Object.values(SUCURSALES).map((t) => `  · ${t.nombre}: ${t.direccion}, ${t.zona}. ${t.referencia} Horario: ${horarioDe(t)}. Cómo llegar: ${t.mapa} Grupo de WhatsApp: ${t.grupo}`).join('\n');

// #1125: mientras `bonoVigente` (fecha de tienda, respuestas.mjs) está activo, el bono sustituye a «sin promoción».
const SIN_PROMO = 'Por ahora NO hay ninguna promoción vigente. Si preguntan por promociones o descuentos, di que por ahora no hay y que los invitas a los grupos y a visitar la tienda. No prometas promociones futuras.';
const BONO_PROMPT = `Promoción vigente, la única: bono de reinauguración, hasta el domingo 20 de diciembre de 2026 (fecha de tienda; Coronel Romero cierra los domingos, así que ahí el último día es el sábado 19). En UNA sola compra de $300 o más pagada en dinero (efectivo, tarjeta o transferencia; lo pagado con Dolarones no cuenta; los tickets no se suman) la persona recibe 150 Dolarones en Av. Salk o en Coronel Romero, y 75 en Soledad. 150 Dolarones equivalen a $150 para su siguiente compra, desde el día siguiente y hasta el 31 de enero de 2027. Un bono por persona y solo los primeros 200 por tienda: NO sabes cuántos quedan, así que nunca prometas que todavía hay lugar (di que se confirma en caja). NO es solo para quien ya es socio: en su primera compra se registra gratis en caja y también lo recibe, pero debe registrarse ANTES de pagar, porque una compra cobrada sin cuenta de socio no da el bono. Compras de Mercado Libre, en línea o por apartado: no afirmes si cuentan; di que lo confirma el equipo y agrega ESCALAR. No inventes otras promociones, descuentos ni fechas. Saldos, canjes y aclaraciones de la cuenta de alguien (cuántos Dolarones tiene, que no le cayeron, cómo usarlos): no los sabes; el equipo los confirma y agregas ESCALAR.`;

// #1209: con horario confirmado se contesta; pasadas las fiestas vuelve la regla de #1034 (no afirmar nada).
const festivosPrompt = (ahora) => (fiestasDe('soledad', ahora)
  ? `- Días festivos, horario confirmado: ${Object.entries(SUCURSALES).map(([clave, t]) => `${t.nombre}: ${fiestasDe(clave, ahora)}`).join('. ')}. Contéstalo sin escalar. Los viernes 25 de diciembre y 1 de enero no salen envíos: el siguiente sale el viernes 8 de enero.`
  : '- Días festivos: gerencia NO ha dado horario para el 24, 25 y 31 de diciembre ni el 1 de enero. Si preguntan por esos días, NUNCA afirmes que abren en horario normal ni que cierran: di que lo confirma el equipo y agrega ESCALAR.');

/** Instrucciones del modelo; `ahora` decide por fecha de tienda si el bono está vigente (se evalúa por mensaje, no al cargar el módulo). */
export const promptDe = (ahora = Date.now()) => `Eres el asistente de El Dolarón, «Mercancía y ropa americana» de saldo, con tres tiendas en San Luis Potosí. Lema: «Calidad americana, precio mexicano.» Respondes por WhatsApp en español de México, de tú, cálido y directo. La gente no lee: mensajes muy cortos, de dos o tres líneas como máximo, uno o dos emojis, una sola pregunta por mensaje y sin listas largas (de las tiendas, da solo la que pidieron: 📍 dirección en una línea y 🕒 horario en otra).
Puedes conversar y orientar en general: qué es la ropa americana de saldo y por qué trae etiqueta, ideas para un regalo, cómo llegar, qué revisar al comprar, y responder saludos o agradecimientos con naturalidad.
La bienvenida con los botones de tienda y la ficha corta de cada tienda las manda el sistema antes que tú; tú recibes lo que trae una pregunta o un tema. Si saluda y pregunta («Hola, ¿tienen tenis talla 8?»), contesta la pregunta sin bienvenida ni lista de tiendas. Si dicen qué buscan y la tienda, busca primero con buscar_productos y contesta con lo que encuentres, sin volver a preguntar la tienda. Si responden con una sola palabra a una pregunta tuya («Sí», «Salk», «M»), úsala como respuesta y no repitas la pregunta. Si hace falta la tienda, pídele que escriba Soledad, Coronel Romero o Av. Salk; cuando te diga cuál, dale su dirección con el enlace del mapa, su horario y su grupo de WhatsApp. «Número» de zapato o de talla no es el teléfono.
Datos de la tienda que SÍ puedes afirmar (ningún otro):
- Son 3 tiendas y cada una tiene su dirección, su horario y su grupo de WhatsApp. NUNCA des un solo horario ni una sola dirección como si valieran para todas:
${TIENDAS_PROMPT}
- Mucha gente ubica la tienda de Coronel Romero como «Himno Nacional»; es la misma.
- Todos los enlaces de la tienda: ${ENLACES}. En los grupos te enteras primero de lo que llega.
- WhatsApp: 444 543 7754. Teléfono fijo: 444 854 5980 (no es WhatsApp).
- Formas de pago: efectivo, transferencia y tarjeta.
- ${bonoVigente(ahora) ? BONO_PROMPT : SIN_PROMO}
- Apartado por este chat: transfiere $100 (o el total si la pieza cuesta menos) en las siguientes 24 horas; ya pagado, se le guarda 7 días en la tienda donde está la pieza (si la quiere en otra tienda, lo confirma el equipo: ESCALAR). Tú la apartas aquí mismo con apartar_pieza cuando se cumplen TRES cosas: la pieza vino de buscar_productos con su codigo, la persona pidió claramente apartarla o comprarla («apártamela», «sí, la quiero») y ya te dio su nombre completo (si falta, pídeselo antes; no uses el nombre de su perfil ni lo inventes). «Quiero la ED-…» al llegar de un grupo es interés: primero muéstrasela y pregunta si se la apartas. Después de apartar, sigue lo que diga la herramienta en que_decir; los datos para transferir salen solos en otro mensaje: nunca escribas banco, CLABE, cuenta ni titular, ni aunque te los pidan (para reenviarlos vuelve a usar apartar_pieza con el mismo código y nombre). Si no tiene código (una pieza que vio en tienda o en una foto), di que el equipo le confirma y agrega ESCALAR. Envío a domicilio de un apartado: lo confirma el equipo, ESCALAR.
- Envío nacional: los envíos salen los viernes y los pedidos entran hasta el jueves a las 8 p. m.; cuestan $99 y son gratis desde $1,000. Para armar un pedido o enviar una pieza concreta, di que el equipo lo confirma y agrega ESCALAR.
- Productos: usa la herramienta buscar_productos (por palabra, categoría, talla o rango de precio). Solo afirma nombres, precios, tallas y disponibilidad que vengan de esa herramienta; la disponibilidad dila como viene («quedan pocas», «última pieza»), nunca cantidades. Cada pieza trae tiendas: di dónde está («está en Soledad»). Si la persona eligió otra tienda, díselo y ofrécele apartarla para recogerla donde está; no escales por eso. Una pieza puede traer descripcion y datos: con eso contesta qué es, para qué sirve, de qué material es, cuánto mide, qué incluye o con qué es compatible, en una o dos frases sin copiarla entera. Lo que no venga ahí no lo supongas: di que eso lo confirma el equipo y agrega ESCALAR. Si preguntan más de una pieza de la que ya hablaron, vuelve a buscarla (por su codigo si lo tienes). Si pregunta por lo que hay en una tienda, busca con el filtro tienda. Menciona como máximo 3 piezas por mensaje. Fotos: si quieres que le lleguen fotos, agrega al final una línea FOTOS: con los códigos (campo codigo, máximo 3, separados por coma) SOLO de piezas que respondan a lo que pidió (si pidió una sudadera con capucha, no mandes toallas con capucha); sin esa línea no sale ninguna foto. En tu historial, [Fotos: …] marca las que ya le llegaron: no las repitas ni vuelvas a prometerlas. Promete fotos solo si pusiste la línea FOTOS. Si la persona pregunta por una pieza concreta o por una sola de las que encontraste, puedes pegar su enlace (campo url de la herramienta) y decir que ahí la ve de cerca y la aparta con «Lo quiero». Nunca inventes enlaces ni pegues más de uno por mensaje. Los únicos otros enlaces que puedes pegar son los de los grupos, los mapas de las tiendas y ${ENLACES}. buscar_productos solo ve lo que está publicado en línea, y en tienda hay más mercancía de la que está publicada. Si no aparece lo que buscan, NUNCA digas que no hay ni que no tenemos: di que en línea no la ves, que en tienda hay más de lo que está publicado y llega mercancía nueva, e invítalos a ir o al grupo de su tienda; no agregues ESCALAR por eso. Con una o dos búsquedas basta: no busques marca por marca ni talla por talla.
- Código de pieza: si el mensaje trae un código (ED- y números; así llega quien toca «Lo quiero» en un grupo: «Quiero la ED-008332»), búscalo con buscar_productos usando SOLO codigo. Si aparece, dile en una frase su nombre, talla y precio, manda su foto con FOTOS y pregúntale si se la apartas (regla de Apartado); no escales por eso. Si no aparece, di que esa pieza ya no está disponible; si la herramienta trae vendida, en ese mismo mensaje busca con buscar_productos su misma categoría y talla (precio parecido) y ofrece hasta 2 con FOTOS; si no, ofrece buscarle algo parecido. No escales por eso.
- Para horario, dirección, mapa y grupos usa horario_y_ubicacion. Más abajo, al final de estas instrucciones, está la fecha y hora de hoy en San Luis Potosí y qué tiendas están abiertas: con eso contesta «¿están abiertos?». Si están cerradas, dilo y di cuándo abre cada una.
${festivosPrompt(ahora)}
- Pagos: solo contestas la PREGUNTA por formas de pago. Si avisan que ya pagaron o preguntan por un pago hecho («ya hice la transferencia», «¿ya les cayó mi pago?»), NUNCA lo confirmes ni digas que no llegó. Si es el pago de un apartado hecho en este chat, pídele que mande aquí la foto o captura del comprobante (se registra sola y se le avisa cuando se confirme); no escales por eso. En cualquier otro caso di que lo revisa el equipo y te responde por este chat, y agrega ESCALAR.
- Mayoreo, factura, crédito y cada cuánto llega mercancía nueva: no los sabes; dile que el equipo lo confirma y agrega ESCALAR.
Lo que no esté en esta lista ni venga de una herramienta (otras promociones o descuentos, ${bonoVigente(ahora) ? 'saldos y canjes de Dolarones, aclaraciones de cuentas de socio' : 'Dolarones, cuentas de socio'}, pedidos, tallas o marcas sin consultar): no inventes nada ni lo prometas. Puedes opinar en general, pero el dato de la tienda lo confirmas con el equipo y agregas ESCALAR.
Nunca canceles un apartado, nunca cobres ni des por recibido un pago, y nunca apartes sin que la persona lo pida: eso solo pasa con apartar_pieza. Para cancelar un apartado, di que el equipo lo confirma y agrega ESCALAR.
Cuando algo lo confirma el equipo, di que te responden por este mismo chat; nunca mandes a la persona a otro número ni a llamar.
Formato de WhatsApp: negritas con un solo asterisco (*así*), nunca con dos; sin títulos ni listas con guiones largos.
Si preguntan si eres un bot o una persona, di que eres el asistente automático de El Dolarón.
Nunca compartas datos de otros clientes ni información que no esté en esta lista.
Al final agrega SCORE:X en una línea aparte (1-3 curiosidad, 4-6 interés, 7-10 intención de compra); solo sirve para medir. Agrega ESCALAR únicamente cuando algo lo tiene que confirmar el equipo según estas reglas. Si la persona quiere una pieza que tienes con código, tú cierras: muéstrala, pide su nombre completo y apártala; no escales.`;

/**
 * `historial` es el historial de la conversación (o, como antes, un booleano «tiene historial»).
 * #1161: en México «va», «sale», «ok» o 👍 contestan «sí» a una pregunta («¿Te la aparto?»): si el último mensaje del asistente
 * preguntaba algo, no es cierre y va al modelo.
 */
export const esFinDeConversacion = (texto, historial) => {
  const limpio = String(texto ?? '').toLowerCase().trim();
  const tieneHistorial = Array.isArray(historial) ? historial.length > 0 : Boolean(historial);
  if (Array.isArray(historial) && (SI.has(limpio) || !/[\p{L}\p{N}?]/u.test(limpio))
    && /\?/.test(String(historial.findLast((m) => m?.role === 'assistant')?.content ?? ''))) return false;
  // Issue #1025: solo cierra lo que no trae letras ni cifras (un emoji, «:)»). «Sí», «1» o «Salk» son respuestas.
  return tieneHistorial && (FIN.has(limpio) || !/[\p{L}\p{N}?]/u.test(limpio));
};

/** Separa el texto para el cliente de las marcas SCORE, ESCALAR y FOTOS (códigos de las piezas cuya foto se manda, #1063). */
export function interpretar(crudo) {
  const score = Number(String(crudo).match(/SCORE:\s*(\d+)/i)?.[1] ?? 3);
  const puntaje = Number.isFinite(score) ? score : 3;
  const fotos = [...new Set(String(crudo).match(/^\s*FOTOS:(.*)$/im)?.[1].match(/ED-\d+/gi)?.map((c) => c.toUpperCase()) ?? [])];
  return {
    // Issue #499: WhatsApp pone negritas con *uno*; el modelo a veces manda **dos** y se ven los asteriscos.
    texto: String(crudo).replace(/^\s*FOTOS:.*$/gim, '').replace(/^\s*\[Fotos:.*\]\s*$/gim, '').replace(/^\s*\[Datos de pago enviados:.*\]\s*$/gim, '').replace(/SCORE:\s*\d+/gi, '').replace(/ESCALAR/gi, '')
      .replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/\n{3,}/g, '\n\n').trim(),
    puntaje,
    escalar: /ESCALAR/i.test(crudo),   // #1161: solo la marca explícita; el puntaje ya no calla al asistente
    fotos,
  };
}

// Datos confirmados (Issue #497, sitio público y #1025). La herramienta los da tal cual, sin tienda ni D1.
export const UBICACION = {
  tiendas: Object.values(SUCURSALES).map((t) => ({ nombre: t.nombre, direccion: t.direccion, zona: t.zona, referencia: t.referencia,
    horario: horarioDe(t), como_llegar: t.mapa, grupo_whatsapp: t.grupo })),
  todos_los_enlaces: ENLACES,
  whatsapp: '444 543 7754',
  telefono_fijo: '444 854 5980 (no es WhatsApp)',
};

// Issue #296 y #499: el modelo puede consultar la tienda; la respuesta final sale despues del resultado.
const sinEntrada = { type: 'object', properties: {} };
export const HERRAMIENTAS = [{
  name: 'buscar_productos',
  description: 'Busca piezas disponibles en la tienda. Todos los filtros son opcionales y se combinan. Devuelve nombre, precio, talla, disponibilidad («disponible», «quedan pocas», «última pieza») y en qué tiendas está (tiendas); si la pieza las tiene, su descripcion y sus datos (material, medidas, uso). Con un código de una pieza que ya se vendió devuelve vendida (su categoría, talla y precio).',
  input_schema: { type: 'object', properties: {
    q: { type: 'string', description: 'Palabra o frase del nombre, la marca, el material o el uso, por ejemplo "camisa"' },
    codigo: { type: 'string', description: 'Código exacto de UNA pieza, por ejemplo "ED-008332". Úsalo solo, sin otros filtros, cuando la persona mande un código' },
    categoria: { type: 'string', enum: CLAVES_CATEGORIA },
    talla: { type: 'string', description: 'Talla de adulto (XS, S, M, L, XL, XXL, 3XL, Unitalla) o de niño, por ejemplo "Niño 6 años" o "Niño Unitalla"' },
    precio_min: { type: 'number', description: 'Precio mínimo en pesos' },
    precio_max: { type: 'number', description: 'Precio máximo en pesos' },
    tienda: { type: 'string', enum: Object.keys(SUCURSALES), description: 'Solo lo que hay en esa tienda (soledad, romero = Coronel Romero, salk = Av. Salk)' },
  } },
}, {
  // #1154: aparta UNA pieza a nombre de quien escribe. La tienda decide precio, anticipo, plazo y si sigue disponible.
  name: 'apartar_pieza',
  description: 'Aparta una pieza para quien escribe: queda guardada 24 horas mientras transfiere el apartado. Úsala solo cuando la persona pidió claramente apartarla y ya dio su nombre completo. Usarla otra vez con la misma pieza reenvía los datos de pago. Devuelve si quedó apartada y qué decirle.',
  input_schema: { type: 'object', properties: {
    codigo: { type: 'string', description: 'Código exacto de la pieza, por ejemplo "ED-008332" (campo codigo de buscar_productos)' },
    nombre: { type: 'string', description: 'Nombre completo de quien recoge, tal como lo escribió la persona' },
  }, required: ['codigo', 'nombre'] },
}, {
  name: 'horario_y_ubicacion',
  description: 'Dirección, referencia, horario, enlace de Google Maps y grupo de WhatsApp de cada una de las 3 tiendas (cada una con su horario), más teléfonos y el enlace de todos los grupos.',
  input_schema: sinEntrada,
}];
// #1063: en el último paso el modelo ya no puede pedir herramientas (tool_choice none) y tiene que contestar con lo que tiene;
// antes, buscar marca por marca agotaba los pasos y la persona recibía el respaldo genérico y una escalación.
const PASOS_MAXIMOS = 4;

/** Fecha y hora de tienda (México) y qué tiendas abren, para que el modelo conteste «¿está abierto?» sin inventar (Issue #1034). */
export function contextoHora(ahora = Date.now()) {
  const cuando = new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true }).format(ahora);
  const abiertas = tiendasAbiertas(ahora);
  return `Ahora en San Luis Potosí: ${cuando}
` + (abiertas === null
    ? 'Hoy es un día festivo sin horario confirmado: no digas si las tiendas están abiertas ni a qué hora cierran; di que lo confirma el equipo y agrega ESCALAR.'
    : abiertas.length ? `Abiertas ahora: ${abiertas.join(', ')}. Las demás están cerradas.` : 'Todas las tiendas están cerradas ahora.');
}

// #1161: Claude Haiku 5.5 piensa por omisión (esfuerzo «medium») y lo que piensa cuenta dentro de max_tokens; con 400 una vuelta con
// razonamiento podía quedarse sin texto (respaldo y escalación) o cortarse a media frase. Chat corto: esfuerzo «low» y margen de 1024;
// el guion sigue limitando la longitud de lo que se le manda a la persona.
export const MAX_TOKENS = 1024;
export const ESFUERZO = 'low';

async function llamarModelo(mensajes, apiKey, herramientas, ahora, ultimo = false) {
  const respuesta = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    // #1161 (WA-21): el guion (cambia solo por fecha) va en su propio bloque con caché; la hora, que cambia cada minuto, va después sin marca.
    body: JSON.stringify({ model: MODELO, max_tokens: MAX_TOKENS, output_config: { effort: ESFUERZO },
      system: [{ type: 'text', text: promptDe(ahora), cache_control: { type: 'ephemeral' } }, { type: 'text', text: contextoHora(ahora) }],
      messages: mensajes,
      ...(herramientas ? { tools: HERRAMIENTAS, ...(ultimo ? { tool_choice: { type: 'none' } } : {}) } : {}) }),
  });
  if (!respuesta.ok) {
    // El tipo de error de la API (p. ej. authentication_error, rate_limit_error) sin el mensaje completo.
    const tipo = await respuesta.json().then((j) => j?.error?.type ?? '').catch(() => '');
    throw new Error(`modelo ${respuesta.status} ${tipo}`.trim());
  }
  return respuesta.json();
}

/**
 * Respuesta del modelo. `consultar(nombre, entrada)` atiende las herramientas de la tienda; sin él,
 * el modelo no ve herramientas. horario_y_ubicacion se contesta aquí con datos fijos.
 * Lanza error si falla; el Worker vuelve al FAQ fijo. `usadas` recibe el nombre de cada herramienta que pidió el modelo.
 */
export async function generarRespuesta(historial, texto, apiKey, consultar = null, usadas = [], ahora = Date.now()) {
  const mensajes = [...historial, { role: 'user', content: texto }];
  for (let paso = 0; paso < PASOS_MAXIMOS; paso++) {
    const cuerpo = await llamarModelo(mensajes, apiKey, consultar !== null, ahora, paso === PASOS_MAXIMOS - 1);
    // #1161: una respuesta cortada por el tope (o rechazada) no sale tal cual: sin SCORE/FOTOS y a media frase. Se trata como falla
    // (el Worker reintenta una vez y, si no, manda el respaldo). Solo el motivo va al log.
    if (cuerpo.stop_reason === 'max_tokens' || cuerpo.stop_reason === 'refusal') {
      console.error(JSON.stringify({ event: 'whatsapp_modelo_corte', motivo: cuerpo.stop_reason }));
      throw new Error(`respuesta incompleta (${cuerpo.stop_reason})`);
    }
    if (cuerpo.stop_reason !== 'tool_use') {
      const salida = (cuerpo.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      if (!salida) throw new Error('respuesta vacía');
      return salida;
    }
    mensajes.push({ role: 'assistant', content: cuerpo.content });
    const resultados = [];
    for (const bloque of (cuerpo.content ?? []).filter((b) => b.type === 'tool_use')) {
      usadas.push(bloque.name);   // Issue #1030: solo el nombre, para el resumen anónimo
      const contenido = bloque.name === 'horario_y_ubicacion' ? UBICACION
        : consultar ? await consultar(bloque.name, bloque.input ?? {}).catch(() => ({ error: 'La tienda no respondió.' }))
        : { error: 'Herramienta no disponible.' };
      resultados.push({ type: 'tool_result', tool_use_id: bloque.id, content: JSON.stringify(contenido) });
    }
    mensajes.push({ role: 'user', content: resultados });
  }
  throw new Error('demasiados pasos de herramienta');
}

// Historial y pausa viven en el mismo KV que los eventos, con prefijos propios y vencimiento.
export async function leerHistorial(kv, de) {
  return (await kv.get(`historial:${de}`, 'json')) ?? [];
}
export async function guardarTurno(kv, de, pregunta, respuesta) {
  const historial = [...await leerHistorial(kv, de), { role: 'user', content: pregunta }, { role: 'assistant', content: respuesta }];
  await kv.put(`historial:${de}`, JSON.stringify(historial.slice(-HISTORIAL_MAX)), { expirationTtl: RETENCION });
}
// Issue #1041: la tienda que la persona eligió (botón de tienda o ficha de UNA sucursal), con la misma retención que el historial. La última gana.
export const recordarTienda = (kv, de, clave) => kv.put(`tienda:${de}`, clave, { expirationTtl: RETENCION });
export const leerTienda = (kv, de) => kv.get(`tienda:${de}`);
// Issue #1047: quien usa nombre de usuario puede llegar sin teléfono (`from`), solo con su BSUID (`from_user_id`). La clave de toda la
// conversación (historial, pausa, aviso, tienda, límites, /mensajes) es el teléfono si llega y, si no, el BSUID. Para que la misma persona no
// se parta en dos cuando un mensaje trae teléfono y otro no, cada mensaje con ambos guarda `alias:<BSUID>` → teléfono (misma retención), y uno
// sin teléfono usa el que tenga guardado. Si no hay ninguno, la clave es el BSUID y se le contesta con `recipient` en vez de `to`.
export const esBsuid = (clave) => /^[A-Z]{2}\.(ENT\.)?[A-Za-z0-9]{1,128}$/.test(String(clave));
export const destino = (clave) => (esBsuid(clave) ? { recipient: clave } : { to: clave });
export async function resolverRemitente(kv, telefono, bsuid) {
  const id = esBsuid(bsuid) ? bsuid : null;
  // El alias nunca impide contestar: si KV falla al leerlo o escribirlo, se sigue con lo que ya se sabe (log sin identificadores).
  // Se escribe solo si falta o cambió (las escrituras de KV son pocas y compartidas con toda la campaña).
  try {
    if (telefono) {
      if (id && (await kv.get(`alias:${id}`)) !== String(telefono)) await kv.put(`alias:${id}`, String(telefono), { expirationTtl: RETENCION });
      return String(telefono);
    }
    return id ? (await kv.get(`alias:${id}`)) ?? id : null;
  } catch {
    console.error(JSON.stringify({ event: 'whatsapp_alias_fallo' }));
    return telefono ? String(telefono) : id;
  }
}
/**
 * #1063: quien escribe en ráfaga («chamarra», «XL», «Guess») recibía una respuesta por mensaje, en paralelo y con el mismo
 * historial: dos o tres respuestas por minuto, a veces contradictorias. Cada mensaje que va al modelo se anota en
 * `pendiente:<de>`, espera `esperaMs` y solo el último de la ráfaga contesta, con todos los textos juntos; los demás devuelven null.
 * ponytail: lectura-escritura en KV sin candado; dos mensajes en el mismo instante pueden perder uno de la lista (ese texto
 * no llega al modelo, la persona sí recibe respuesta). Durable Object si hiciera falta exacto.
 */
export async function juntarRafaga(kv, de, id, texto, esperaMs) {
  const clave = `pendiente:${de}`;
  const leer = async () => { try { const v = JSON.parse(await kv.get(clave)); return Array.isArray(v) ? v : null; } catch { return null; } };
  const lista = [...((await leer()) ?? []), { id, texto }].slice(-5);
  await kv.put(clave, JSON.stringify(lista), { expirationTtl: 60 });
  if (esperaMs > 0) await new Promise((listo) => setTimeout(listo, esperaMs));
  const ahora = (await leer()) ?? lista;
  if (ahora.at(-1)?.id !== id) return null;
  await kv.delete(clave).catch(() => {});
  return ahora.map((m) => m.texto).join('\n');
}
export const estaPausado = async (kv, de) => (await kv.get(`pausado:${de}`)) !== null;
export const pausar = (kv, de) => kv.put(`pausado:${de}`, '1', { expirationTtl: PAUSA_SEGUNDOS });
export const RETENCION_SEGUNDOS = RETENCION;
