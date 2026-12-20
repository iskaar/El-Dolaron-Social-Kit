// Apartar y pagar en el chat (#1154). El asistente aparta una pieza a nombre de quien escribe y recibe la foto de su comprobante.
// Todo lo que decide dinero o existencia lo decide la tienda (app/src/pedidos.ts y pagos-reportados.ts): de aquí solo salen el código de
// la pieza, el nombre, el teléfono del chat y la imagen. Los datos para transferir van en un mensaje FIJO que arma este módulo con lo que
// devuelve la tienda; el modelo nunca los escribe. Nada de aquí afirma que un pago llegó. Ni teléfono, ni texto, ni imagen van a logs.

import { leerTienda } from './asistente.mjs';
import { normalizar } from './respuestas.mjs';
import { SUCURSALES, sucursalesEn } from './sucursales.mjs';

const GRAPH = 'https://graph.facebook.com/v26.0';
/** Hasta cuándo una imagen de ese chat se trata como comprobante: el plazo para pagar (24 h) más margen para reenviar uno rechazado. */
export const POR_PAGAR_SEGUNDOS = 3 * 86400;
const MAX_IMAGEN = 4 * 1024 * 1024;   // el mismo tope de la tienda (app/src/comprobante.ts)
// La URL del archivo la da Meta; el token solo viaja a sus dominios.
const DOMINIOS_META = ['fbsbx.com', 'facebook.com', 'fbcdn.net', 'whatsapp.net', 'whatsapp.com'];

export const clavePorPagar = (de) => `porpagar:${de}`;
const pesos = (centavos) => `$${(centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cuando = (iso) => new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', weekday: 'long', day: 'numeric', month: 'long',
  hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));

/** Los 10 dígitos de un chat de México (52 o 521 + número); null si es de otro país o llega sin teléfono (BSUID). */
export const telefonoDeChat = (de) => /^521?(\d{10})$/.exec(String(de ?? ''))?.[1] ?? null;

/** UUID estable a partir de un texto: el mismo mensaje reintentado da la misma solicitud en la tienda. */
export async function uuidDe(texto) {
  const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const aTienda = (env, ruta, opciones) => env.TIENDA.fetch(new Request(`https://tienda.interno${ruta}`,
  { ...opciones, headers: { ...opciones.headers, 'x-asistente-token': env.ASISTENTE_TOKEN } }));

/** #1161 (WA-06, WA-09): clave de la tienda de recoger a partir del nombre que devuelve la tienda («Avenida Salk» → salk); null si no es una sola. */
export const claveDeTienda = (nombre) => { const c = sucursalesEn(normalizar(String(nombre ?? ''))); return c.length === 1 ? c[0] : null; };

/** Lo que la herramienta le dice al modelo cuando la tienda no apartó (`motivo` de la tienda → frase). */
const NO_APARTO = {
  telefono: 'Por este chat solo se aparta con un número de México. Dile que el equipo le ayuda y agrega ESCALAR.',
  nombre: 'Falta el nombre completo de quien recoge. Pídeselo y vuelve a usar la herramienta.',
  codigo: 'Falta el código de la pieza (ED- y números). Búscala primero con buscar_productos.',
  no_disponible: 'Esa pieza ya no está disponible: alguien más la apartó o se vendió. Díselo y ofrece buscar algo parecido.',
  tope: 'Ya tiene 3 apartados sin pagar. Dile que pague alguno (mandando su comprobante por aquí) antes de apartar otra pieza.',
};
const NO_APARTO_OTRO = 'No se pudo apartar en este momento. Dile que el equipo le confirma por este chat y agrega ESCALAR.';

/**
 * El mensaje fijo de pago: folio, pieza, cuánto y hasta cuándo, los datos para transferir tal como los tiene la tienda y qué mandar después.
 * Sin datos de pago configurados no se inventa nada: se dice que el equipo los manda.
 */
export function mensajeDePago(r) {
  const { pedido, a_pagar: aPagar, concepto, datos_pago: datos } = r;
  const pieza = pedido.lineas?.[0];
  const falta = pedido.subtotal - aPagar;
  return [`*Apartado ${concepto}* 📌`,
    pieza ? `${pieza.nombre} · ${pesos(pieza.precio)} · ${pieza.codigo}` : null,
    `Para confirmarlo transfiere *${pesos(aPagar)}* antes del ${cuando(pedido.vence_en)}:`,
    '',
    datos || 'El equipo te manda los datos para transferir por este chat.',
    datos ? `Concepto: ${concepto}` : null,
    '',
    'Cuando transfieras, mándame aquí la *foto o captura del comprobante*.',
    `Se recoge en la tienda ${pedido.recoge_en_nombre}${falta > 0 ? `; al recoger pagas ${pesos(falta)}.` : '.'}`,
  ].filter((linea) => linea !== null).join('\n');
}

/**
 * Herramienta `apartar_pieza`. Devuelve `{ modelo, pago?, folio?, sinDatos? }`: `modelo` es lo que ve el modelo (nunca los datos de pago);
 * `pago` es el mensaje fijo que el Worker manda después de la respuesta. Apartar otra vez la misma pieza devuelve el mismo apartado
 * (la tienda no crea otro), así que sirve también para reenviar los datos de pago.
 */
export async function apartarPieza(env, { de, desde, mensajeId, entrada }) {
  const telefono = telefonoDeChat(de);
  if (!telefono) return { modelo: { apartada: false, que_decir: NO_APARTO.telefono } };
  const codigo = String(entrada?.codigo ?? '').trim().toUpperCase();
  const nombre = String(entrada?.nombre ?? '').replace(/\s+/g, ' ').trim();
  if (!/^ED-\d{1,10}$/.test(codigo)) return { modelo: { apartada: false, que_decir: NO_APARTO.codigo } };
  if (nombre.length < 2 || nombre.length > 80) return { modelo: { apartada: false, que_decir: NO_APARTO.nombre } };
  // #1161 (WA-05): la tienda que eligió la persona, para que la app desempate a su favor si la pieza está en varias (la app decide).
  const elegida = await leerTienda(env.EVENTS, de).catch(() => null);
  const respuesta = await aTienda(env, '/api/asistente/apartar', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: await uuidDe(`apartar:${mensajeId}:${codigo}`), codigo, nombre, telefono, chat: de, numero_id: /^\d{1,20}$/.test(String(desde)) ? String(desde) : '',
      ...(Object.hasOwn(SUCURSALES, elegida ?? '') ? { tienda: elegida } : {}) }) });
  const r = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) return { modelo: { apartada: false, que_decir: NO_APARTO[r?.motivo] ?? NO_APARTO_OTRO } };
  const folio = r.concepto;
  if (r.pagado > 0) return { folio, modelo: { apartada: true, folio, ya_pagada: true, que_decir: `Esa pieza ya está apartada a su nombre (${folio}) y con su pago registrado. No hace falta pagar otra vez.` } };
  await env.EVENTS.put(clavePorPagar(de), folio, { expirationTtl: POR_PAGAR_SEGUNDOS });
  return { folio, pago: mensajeDePago(r), sinDatos: !r.datos_pago, recoge: claveDeTienda(r.pedido.recoge_en_nombre),
    modelo: { apartada: true, folio, pieza: r.pedido.lineas?.[0]?.nombre ?? codigo, para_confirmar: pesos(r.a_pagar), vence: cuando(r.pedido.vence_en),
      recoge_en: r.pedido.recoge_en_nombre,
      que_decir: 'Confírmale en una frase que quedó apartada y que en el siguiente mensaje van los datos para transferir. Ese mensaje sale solo: NO escribas banco, CLABE, cuenta ni titular. No agregues ESCALAR.' } };
}

/** Baja la imagen de Meta (dos pasos: datos del archivo y archivo). `{ bytes }` o `{ formato: true }` si no es JPEG o pesa de más. */
async function bajarImagen(env, mediaId) {
  const cabeceras = { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}` };
  const ficha = await fetch(`${GRAPH}/${encodeURIComponent(mediaId)}`, { headers: cabeceras });
  if (!ficha.ok) throw new Error(`media ${ficha.status}`);
  const { url, mime_type: tipo, file_size: peso } = await ficha.json();
  if (!/^image\/jpeg\b/i.test(String(tipo ?? '')) || Number(peso) > MAX_IMAGEN) return { formato: true };
  const destino = new URL(String(url));
  if (destino.protocol !== 'https:' || !DOMINIOS_META.some((d) => destino.hostname === d || destino.hostname.endsWith(`.${d}`))) throw new Error('media url');
  const archivo = await fetch(destino, { headers: cabeceras });
  if (!archivo.ok) throw new Error(`archivo ${archivo.status}`);
  const bytes = await archivo.arrayBuffer();
  return bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGEN ? { formato: true } : { bytes };
}

export const COMPROBANTE = {
  formato: 'Mándame el comprobante como *foto o captura de pantalla*, por favor. Por ahora no puedo leer PDF ni otros archivos.',
  recibido: (folio, monto) => `Recibí tu comprobante de *${folio}*${monto ? ` por ${pesos(monto)}` : ''} ✅\nEn cuanto se confirme el pago te aviso por este chat.`,
  // Parte 2: la tienda lo puso en la cola de Banxico; la confirmación llega sola en unos minutos.
  verificando: (folio, monto) => `Recibí tu comprobante de *${folio}*${monto ? ` por ${pesos(monto)}` : ''} ✅\nLo estoy verificando con el banco; en unos minutos te confirmo por este chat.`,
  ilegible: (folio) => `Recibí tu comprobante de *${folio}*. No lo pude leer bien, así que el equipo lo revisa y te confirma por este chat.`,
  en_revision: (folio) => `Ya tengo un comprobante de *${folio}* en revisión. En cuanto se confirme el pago te aviso por este chat.`,
  clave_usada: (folio) => `Ese comprobante ya se usó en otro pago. Mándame el de la transferencia de *${folio}*, por favor.`,
  muchas_fotos: (folio) => `Ya recibí varias fotos de *${folio}*. El equipo revisa tu pago y te responde por este chat.`,
  fallo: 'Recibí tu imagen, pero no la pude registrar. El equipo la revisa y te responde por este chat.',
};

/**
 * Una imagen (o un archivo) de quien tiene un apartado por pagar: se entrega a la tienda como comprobante.
 * Devuelve null si no aplica (sin apartado por pagar de este chat: el mensaje sigue su camino de siempre) o
 * `{ texto, avisar }`: lo que se le contesta y si hay que avisar al equipo. Nunca lanza.
 */
export async function atenderComprobante(env, { de, mensaje }) {
  if (mensaje.type !== 'image' && mensaje.type !== 'document') return null;
  const folioGuardado = await env.EVENTS.get(clavePorPagar(de)).catch(() => null);
  const telefono = telefonoDeChat(de);
  if (!folioGuardado || !telefono || !env.TIENDA || !env.ASISTENTE_TOKEN) return null;
  if (mensaje.type === 'document') return { texto: COMPROBANTE.formato, avisar: false };
  try {
    const imagen = await bajarImagen(env, mensaje.image?.id);
    if (imagen.formato) return { texto: COMPROBANTE.formato, avisar: false };
    // #1161 (WA-04): `folio` es el apartado por pagar más reciente de este chat, para que la tienda lo prefiera si la persona tiene varios
    // (hoy la tienda toma el más antiguo; usarlo es un cambio de app/src/pagos-reportados.ts, pendiente).
    const folioNum = /^P-(\d{1,10})$/.exec(folioGuardado)?.[1];
    const respuesta = await aTienda(env, `/api/asistente/comprobante?telefono=${telefono}&id=${await uuidDe(`comprobante:${mensaje.id}`)}${folioNum ? `&folio=${folioNum}` : ''}`,
      { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: imagen.bytes });
    const r = await respuesta.json().catch(() => ({}));
    const folio = Number.isInteger(r?.folio) ? `P-${r.folio}` : folioGuardado;
    if (respuesta.ok) return { texto: r.verificando ? COMPROBANTE.verificando(folio, r.monto) : r.legible ? COMPROBANTE.recibido(folio, r.monto) : COMPROBANTE.ilegible(folio), avisar: false };
    if (r?.motivo === 'sin_apartado') { await env.EVENTS.delete(clavePorPagar(de)).catch(() => {}); return null; }
    if (r?.motivo === 'en_revision' || r?.motivo === 'clave_usada') return { texto: COMPROBANTE[r.motivo](folio), avisar: false };
    if (r?.motivo === 'imagen') return { texto: COMPROBANTE.formato, avisar: false };
    if (r?.motivo === 'muchas_fotos') return { texto: COMPROBANTE.muchas_fotos(folio), avisar: true };
    console.error(JSON.stringify({ event: 'whatsapp_comprobante_fallo', status: respuesta.status }));
    return { texto: COMPROBANTE.fallo, avisar: true };
  } catch (error) {
    console.error(JSON.stringify({ event: 'whatsapp_comprobante_fallo', motivo: String(error?.message ?? error).slice(0, 60) }));
    return { texto: COMPROBANTE.fallo, avisar: true };
  }
}
