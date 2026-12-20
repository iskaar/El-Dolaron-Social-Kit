// Respuestas fijas del FAQ aprobado por Isaac (Issues #285, #497, #583, #1025 y #1034). Datos de las 3 sucursales
// (dirección, horario, mapa y grupo) de sucursales.mjs, que una prueba compara con el sitio. Apartado, envío y pagos salen de
// site/public/index.html (#visitanos y «Cómo comprar»); «qué es un saldo» de site/public/que-es-un-saldo.html. No hay promoción
// vigente (la inauguración terminó, #583) salvo el bono de reinauguración, que `bonoVigente` activa por fecha de tienda (#1125). Precios y existencias no están aquí: caen en el respaldo o en el modelo.
// #1034: la gente no lee. Cada respuesta son dos líneas como máximo (~200 caracteres), uno o dos emojis y una sola pregunta;
// donde antes se listaban las 3 tiendas ahora van los botones de tienda y el toque trae la ficha corta.
import { BOTONES_TIENDA, fichaDe, sucursalesEn, SUCURSALES } from './sucursales.mjs';
import { legibleDe } from './interactivos.mjs';

export const normalizar = (texto) => texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^\p{L}\p{N}\s]/gu, ' ');

// Issue #1045: el aviso de privacidad promete que quien escriba «BAJA DE REGISTRO» es atendido por una persona.
export const esBaja = (texto) => /\bbaja\s+de\s+registro\b/.test(normalizar(String(texto ?? '')));
export const BAJA = 'Recibimos tu solicitud de baja de registro 🙌 Gerencia la atenderá y te confirma por este mismo chat.';

const TIENDAS = (cuerpo) => [{ cuerpo, botones: BOTONES_TIENDA }];
// #1161 (WA-08): la regla del apartado por chat (24 h para transferir, se guarda 7 días en la tienda donde está la pieza); «en cualquiera de las
// 3 tiendas» es la del mostrador (index.html) y aquí engañaba a quien aparta por el chat.
const APARTADO = ['Sí apartamos 🙌 Por aquí: transfieres $100 (o el total si cuesta menos) en 24 h y te la guardamos 7 días en la tienda donde está.\n¿Qué pieza te interesa? Pásame su código (ED-…).'];
const ENVIO = ['Sí enviamos a todo el país 📦 Salen los viernes (pedidos hasta el jueves a las 8 p. m.): $99, gratis desde $1,000.\n¿Qué pieza te interesa? El equipo te confirma el pedido.'];
const PAGOS = ['Aceptamos efectivo, transferencia y tarjeta 💳\n¿Qué estás buscando?'];
// Texto aprobado de que-es-un-saldo.html: «Un saldo es mercancía que se vende por debajo de su precio original» y «Casi todas son únicas».
const QUE_ES = TIENDAS('Un saldo es mercancía que se vende por debajo de su precio original: ropa y artículos de Estados Unidos 🇺🇸 Casi todas las piezas son únicas.\n¿Cuál tienda te queda más cerca?');
const UBICACION = TIENDAS('Tenemos 3 tiendas en San Luis Potosí 📍\n¿Cuál te queda más cerca?');

// Bono de reinauguración (#1125; punto 7 ter de app/src/legal.ts, v9): por fecha de tienda, activo del 11 al 20/12/2026 inclusive
// (America/Mexico_City). Pasada esa fecha, el FAQ, la bienvenida y el PROMPT vuelven solos al texto de «sin promoción».
// Para cambiar la vigencia, edita BONO.hasta (y los textos si cambia el bono). Se evalúa por mensaje, no al arrancar el Worker.
const BONO = { desde: '2026-12-11', hasta: '2026-12-20' };
const fechaDeTienda = (ahora) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(ahora);
export const bonoVigente = (ahora = Date.now()) => { const fecha = fechaDeTienda(ahora); return fecha >= BONO.desde && fecha <= BONO.hasta; };
const BONO_LINEA = '🎁 Compra $300 o más y llévate 150 Dolarones en Av. Salk o Coronel Romero (75 en Soledad). ¿Primera vez? Te registras gratis en caja.';
const PROMO_BONO = TIENDAS('Sí 🎉 Hasta el domingo 20 de diciembre, en tu compra de $300 o más te llevas 150 Dolarones ($150 para tu siguiente compra) en Av. Salk o Coronel Romero; en Soledad, 75.\n¿Es tu primera compra? Te registras gratis en caja antes de pagar y también te tocan. ¿Cuál tienda te queda más cerca?');
const PROMO_NO = TIENDAS('Por ahora no tenemos ninguna promoción vigente 🙌 En los grupos de WhatsApp te enteras primero de lo que llega.\n¿Cuál tienda te queda más cerca?');
// Con el bono vigente también caen aquí las preguntas cortas sobre el bono y el registro; las de una cuenta concreta («¿cuántos dolarones
// tengo?», «no me cayeron mis dolarones», «quiero usar mis dolarones», «ya me registré») o de compras fuera de caja siguen al modelo.
const PALABRAS_BONO = ['reinauguracion', 'bono', 'bonos', 'dolarones', 'registro', 'registrarme', 'registrarse', 'registrar', 'socio', 'socia', 'socios'];
const CUENTA_CONCRETA = ['ya', 'mi', 'mis', 'cuantos', 'cuantas', 'usar', 'gastar', 'canjear', 'canje', 'cayo', 'cayeron', 'llego', 'llegaron', 'aparece', 'aparecen',
  'falta', 'faltan', 'abonaron', 'acreditaron', 'mercado', 'libre', 'linea'];

const RESPUESTAS = [
  // Issue #583: sin promo vigente. Sigue primero para que «¿a qué hora es la inauguración?» no caiga en horario.
  { clave: 'promo', palabras: ['inauguracion', 'inaguracion', 'promocion', 'promociones', 'promo', 'promos', 'descuento', 'descuentos', 'ofertas', 'cupon', 'cien pesos', '100 pesos', 'oferta', 'primeras'],
    mensajes: PROMO_NO },
  // #1161 (WA-12): «ya transferí el apartado» o «ya pagué mi apartado» no es la pregunta general: va al modelo (lo pasa al equipo), como en `pagos`.
  { clave: 'apartado', palabras: ['apartar', 'aparto', 'apartado', 'apartan', 'separar', 'separan', 'reservar'], mensajes: APARTADO,
    excepto: ['ya', 'hice', 'hicimos', 'pague', 'pagamos', 'pagado', 'transferi', 'deposite', 'comprobante', 'cayo', 'cayeron', 'abone'] },
  { clave: 'envio', palabras: ['envio', 'envios', 'enviar', 'envian', 'domicilio', 'entregan', 'mandan'], mensajes: ENVIO },
  // Issue #1034: formas de pago (index.html: «Efectivo, transferencia y tarjeta»).
  // Solo la PREGUNTA por formas de pago. Quien AVISA de un pago o pregunta por uno hecho («ya hice la transferencia», «¿ya les cayó mi pago?»)
  // va al modelo, que lo pasa al equipo (no se confirma ningún pago).
  { clave: 'pagos', palabras: ['pago', 'pagos', 'pagar', 'efectivo', 'tarjeta', 'tarjetas', 'transferencia', 'transferencias'], mensajes: PAGOS,
    excepto: ['ya', 'hice', 'hicimos', 'pague', 'pagamos', 'pagado', 'transferi', 'deposite', 'comprobante', 'cayo', 'cayeron', 'abone'] },
  { clave: 'que_es', palabras: ['paca', 'pacas', 'saldo', 'saldos', 'usada', 'usadas', 'usado', 'usados', 'segunda mano', 'es ropa americana', 'es americana', 'es de paca'], mensajes: QUE_ES },
  // Con una sucursal nombrada (o dos), la ficha va antes que las respuestas generales de grupo, ubicación y horario.
  { sucursal: true },
  { clave: 'grupos', tienda: true, palabras: ['grupo', 'grupos', 'unirme', 'unirse', 'unirnos', 'enlaces', 'link', 'links'],
    mensajes: TIENDAS('Cada tienda tiene su grupo de WhatsApp: ahí te enteras primero de lo que llega 📲\n¿De cuál tienda quieres unirte?') },
  { clave: 'ubicacion', tienda: true, palabras: ['ubicacion', 'ubicaciones', 'direccion', 'direcciones', 'donde', 'llegar', 'ubicados', 'calle', 'mapa', 'sucursal', 'sucursales', 'tiendas'], mensajes: UBICACION },
  { clave: 'horario', tienda: true, palabras: ['horario', 'horarios', 'abren', 'abre', 'abierto', 'cierran', 'cierra', 'hora'],
    mensajes: TIENDAS('Cada tienda tiene su propio horario 🕒\n¿De cuál tienda quieres saberlo?') },
  // «número» solo no es el teléfono («¿qué número de zapato manejan?», #1034): hace falta teléfono, WhatsApp o celular.
  { clave: 'telefono', palabras: ['telefono', 'celular', 'llamar', 'marcar', 'whatsapp'],
    mensajes: ['Puedes escribirnos por aquí o llamar al 444 543 7754 📞\nEl teléfono fijo, 444 854 5980, no es WhatsApp.'] },
];
const SALUDO = ['hola', 'buenas', 'buenos', 'buen'];
export const RESPALDO = 'Gracias por escribirnos. Eso lo confirma el equipo y te responde por este mismo chat durante el horario de las tiendas.';

// Issue #1034: la bienvenida y la ficha solo salen si, quitando saludo, nombre de tienda y relleno, no queda nada. Si queda
// algo («Hola, ¿tienen tenis talla 8?», «¿Tienen chamarras en Salk?») la pregunta va al modelo o a su respuesta fija.
const palabras = (t) => new Set(t.split(' '));
const RELLENO = palabras('a al algo ayuda buen buena buenas buenos dar de del dia dias el en es esta favor gracias hola info informacion informes la las los me mas mi noches o para pueden por que queda cerca quiero quisiera saber tal tarde tardes te un una y');
// Textos por defecto de los anuncios de Clic a WhatsApp (no se pueden fijar por API): «¿puedo obtener más información sobre esto?», «vi su anuncio en Facebook», «me interesa».
// #1063: también «¡Hola! Me gustaría conseguir más información sobre esto.» (otra variante de Meta, llegó en la campaña de diciembre).
const RELLENO_ANUNCIO = palabras('anuncio facebook instagram interesa obtener puedo sobre su esto vi gustaria conseguir');
const TEMAS_TIENDA = palabras('abre abren av avenida cierra cierran col colonia como cual cuales direccion donde grupo hora horario horarios llegar mapa nacional prol prolongacion sucursal sucursales tiene tienda tiendas ubicacion');
const NOMBRES_TIENDA = new Set(Object.values(SUCURSALES).flatMap((s) => s.palabras));
const sobra = (limpio, ...ignorar) => limpio.split(/\s+/).filter((p) => p && !ignorar.some((c) => c.has(p)));

// Texto de temporada (gerencia, 7/12/2026): Navidad hasta el 24/12/2026 y Reyes del 26/12/2026 al 6/1/2027, por fecha de tienda
// (America/Mexico_City). Fuera de esas fechas desaparece solo. Sin promociones, precios ni existencias.
// ponytail: sin fecha de inicio para Navidad (no se pidió); el Worker se despliega en diciembre.
const TEMPORADAS = [
  { hasta: '2026-12-24', texto: '¡Feliz Navidad!' },
  { desde: '2026-12-26', hasta: '2027-01-06', texto: '¡Feliz Día de Reyes!' },
];
export const temporada = (ahora = Date.now()) => {
  const fecha = fechaDeTienda(ahora);
  return TEMPORADAS.find((t) => fecha <= t.hasta && fecha >= (t.desde ?? ''))?.texto ?? '';
};
/** Saludo (también el prellenado de los anuncios): una línea, la temporada si hay y un botón por tienda. */
export const bienvenida = (ahora = Date.now()) => TIENDAS(
  `${`¡Hola! 👋 Somos El Dolarón: mercancía y ropa americana 🇺🇸 ${temporada(ahora)}`.trim()}\n${bonoVigente(ahora) ? `${BONO_LINEA}\n` : ''}¿Cuál tienda te queda más cerca?`);

const contiene = (lista, texto) => lista.some((p) => new RegExp(`\\b${p}\\b`).test(texto));
const fija = (clave, mensajes) => ({ clave, mensajes, texto: mensajes.map(legibleDe).join('\n') });

/**
 * Respuesta fija si el mensaje cae en el FAQ o es un saludo; null si hace falta el modelo (Issue #499).
 * `mensajes` son los mensajes a mandar (texto o con botones, #1034) y `texto` su versión legible para el historial.
 * `clave` identifica la respuesta para el resumen anónimo (#1030): promo, apartado, envio, pagos, que_es, sucursal:<clave>,
 * grupos, ubicacion (también con dos o más tiendas nombradas), horario, telefono o saludo.
 */
export function respuestaFijaConClave(texto, ahora = Date.now()) {
  const limpio = normalizar(String(texto ?? ''));
  const bono = bonoVigente(ahora);
  for (const r of RESPUESTAS) {
    if (r.sucursal) {
      const claves = sucursalesEn(limpio);
      if (claves.length && !sobra(limpio, RELLENO, TEMAS_TIENDA, NOMBRES_TIENDA).length) {
        return claves.length === 1 ? fija(`sucursal:${claves[0]}`, fichaDe(claves[0])) : fija('ubicacion', UBICACION);
      }
    } else if (r.clave === 'promo' && bono) {
      if (contiene(r.palabras, limpio) || (contiene(PALABRAS_BONO, limpio) && !contiene(CUENTA_CONCRETA, limpio))) return fija('promo', PROMO_BONO);
    } else if (contiene(r.palabras, limpio) && !(r.excepto && contiene(r.excepto, limpio))) {
      // #1063: «Me pasa la dirección exacta en Soledad»: con UNA tienda nombrada sale su ficha, sin volver a preguntar cuál.
      const claves = r.tienda ? sucursalesEn(limpio) : [];
      return claves.length === 1 ? fija(`sucursal:${claves[0]}`, fichaDe(claves[0])) : fija(r.clave, r.mensajes);
    }
  }
  if (contiene(SALUDO, limpio) && !sobra(limpio, RELLENO, RELLENO_ANUNCIO).length) return fija('saludo', bienvenida(ahora));
  return null;
}
export const respuestaFija = (texto, ahora) => respuestaFijaConClave(texto, ahora)?.texto ?? null;

/**
 * Issue #499: un mensaje corto que cae en el FAQ se contesta fijo, sin modelo (gratis, al instante
 * y siempre igual). Uno largo o que no cae va al modelo, aunque traiga una palabra del FAQ:
 * «¿dónde consigo talla M?» no es una pregunta de ubicación.
 */
export const PALABRAS_SIMPLE = 8;
export const esSimple = (texto) => String(texto ?? '').trim().split(/\s+/).filter(Boolean).length <= PALABRAS_SIMPLE;

/** Respuesta para un mensaje de texto del cliente. Nunca usa datos de clientes ni de inventario. */
export function respuestaPara(texto) {
  return respuestaFija(texto) ?? RESPALDO;
}
