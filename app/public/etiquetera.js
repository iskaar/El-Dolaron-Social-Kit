/**
 * Etiquetas TSPL por Bluetooth, para la AIYIN AE240 BT. Sin driver ni dialogo
 * de impresion: el controlador de Windows de esta unidad no respeta el tamano
 * de pagina y saca la etiqueta corrida y recortada, se ajuste lo que se ajuste.
 *
 * Confirmado con /sonda-impresora el 2026-09-22, con la impresora enfrente: de
 * las cinco caracteristicas escribibles que expone la AE240 por BLE, la unica
 * que imprimio fue fff2 del servicio fff0, y el unico idioma que entendio fue
 * TSPL (ESC/POS y CPCL no sacaron nada). No adivinar otra combinacion: esta se
 * probo en hardware real.
 *
 * Misma filosofia que impresora.js, que le habla a la Epson de tickets por
 * WebUSB: nada por CDN, protocolo escrito a mano.
 */

import { sinAcentos, enPractica, MENSAJE_PRACTICA } from './impresora.js';
import { nombreEstado } from './estados.js';
import { esRopa } from './ropa.js';
import { letrero } from './letreros.js';

const SERVICIO = '0000fff0-0000-1000-8000-00805f9b34fb';
const CARACTERISTICA = '0000fff2-0000-1000-8000-00805f9b34fb';

// 203 dpi = 8 puntos por mm, asi que la etiqueta de 2 x 1 in son 406 x 203
// puntos. Las fuentes internas de TSPL miden: "1" 8x12, "2" 12x20, "3" 16x24,
// todo multiplicado por el factor de ampliacion. De ahi salen las coordenadas.
const ANCHO = 406;
const MARGEN = 16;
const ANCHO_NOMBRE = 12;   // fuente "2" sin ampliar
const ANCHO_PIE = 8;       // fuente "1" sin ampliar
const ANCHO_PRECIO = 32;   // fuente "3" ampliada x2
const ANCHO_PRECIO_LISTA = 24; // fuente "2" ampliada x2
// Recuadro del grado (A/B/C, Issue #453): a la altura del precio, con la letra en fuente "4" (24 x 32).
const GRADO_ANCHO = 44;
const GRADO_ALTO = 44;
const GRADO_Y = 58;   // 4 puntos mas abajo que el precio (y=54) para ceder la esquina de arriba al letrero (#737); termina en 102, como el precio
const PRIMER_RENGLON = 8;  // lo mas alto del diseno, y el tope del corrimiento
// Numero de letrero del plano (#737): esquina superior derecha, fuente "3" ampliada x2 (32 x 48 por digito, el mismo
// tamano que el precio, que ya se probo en la AE240). Ocupa y=8..56, a la altura del nombre, justo encima del recuadro
// del grado (y=58) y del precio de lista (y=62). Se reservan 2 digitos para que el largo del nombre no dependa de cuantos lleve.
const LETRERO_Y = PRIMER_RENGLON;
const LETRERO_DIGITO = 32;
const LETRERO_RESERVA = 2 * LETRERO_DIGITO + 10;   // los dos digitos y 10 puntos de aire contra el nombre

// Ancho de la barra angosta, en puntos (8 = 1 mm a 203 dpi).
//
// Isaac probo A (2 pts), B (3) y C (4) por BLE con /prueba-codigo el
// 2026-09-22 y las tres sonaron con el lector de la caja. Se deja en C, no en
// la mas angosta que paso: da mas margen contra variaciones de darkness o
// velocidad de un lote a otro sin gastar mas ancho del que hace falta.
//
// Se puede pisar desde /calibrar-etiqueta si otra unidad necesita otro ancho.
const MODULO_POR_OMISION = 4;
const CLAVE_MODULO = 'etiqueta-modulo';

export function modulo() {
  const guardado = Number(globalThis.localStorage?.getItem(CLAVE_MODULO));
  return Number.isFinite(guardado) && guardado > 0 ? guardado : MODULO_POR_OMISION;
}

/** Guarda en la base (para todos) y en este navegador. true si la base lo guardo. */
export function guardarModulo(puntos) {
  const valor = Math.round(puntos);
  globalThis.localStorage?.setItem(CLAVE_MODULO, String(valor));
  return subirCalibracion({ modulo: valor });
}

/** Lo que cabe en un renglon de nombre, en caracteres. */
export const NOMBRE_MAX = Math.floor((ANCHO - MARGEN * 2) / ANCHO_NOMBRE);
/** Lo que cabe en un renglon de la etiqueta de pieza, que cede la esquina de arriba a la derecha al letrero (#737). */
export const NOMBRE_MAX_PIEZA = Math.floor((ANCHO - MARGEN * 2 - LETRERO_RESERVA) / ANCHO_NOMBRE);

const CLAVE_CORRIMIENTO = 'etiqueta-corrimiento';

/**
 * La AE240 no empieza a imprimir donde empieza la etiqueta: sin corregir, el
 * primer renglon cae en la etiqueta anterior. Es el mismo descuadre que daba el
 * controlador de Windows por su lado, asi que viene de la impresora y no del
 * camino que le manda el trabajo.
 *
 * Se mide con /calibrar-etiqueta y se guarda por navegador. El valor por omision
 * es 0 a proposito: mientras nadie lo mida con la impresora enfrente, no hay un
 * numero honesto que poner aqui.
 */
export function corrimiento() {
  const guardado = Number(globalThis.localStorage?.getItem(CLAVE_CORRIMIENTO));
  return Number.isFinite(guardado) ? guardado : 0;
}

/** Guarda en la base (para todos) y en este navegador. true si la base lo guardo. */
export function guardarCorrimiento(puntos) {
  const valor = Math.round(puntos);
  globalThis.localStorage?.setItem(CLAVE_CORRIMIENTO, String(valor));
  return subirCalibracion({ corrimiento: valor });
}

/*
 * La calibracion vive en la base (`config`, Issue #89): la comparten todos los
 * navegadores y el sandbox. localStorage queda solo como copia para imprimir
 * sin red, y por eso corrimiento()/modulo() siguen siendo sincronos.
 */
async function subirCalibracion(cambios) {
  try {
    const respuesta = await fetch('/api/calibracion', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cambios),
    });
    return respuesta.ok;
  } catch {
    return false;
  }
}

const EN_BASE = [
  ['etiqueta_corrimiento', CLAVE_CORRIMIENTO, 'corrimiento'],
  ['etiqueta_modulo', CLAVE_MODULO, 'modulo'],
];

/**
 * Trae la calibracion de la base a este navegador. Si la base todavia no la
 * tiene y este navegador si, la sube una vez: asi se migro la que ya existia.
 */
export async function cargarCalibracion() {
  if (!globalThis.location || !globalThis.localStorage) return;   // node --test
  let config;
  try {
    const respuesta = await fetch('/api/calibracion', { signal: AbortSignal.timeout(4000) });
    if (!respuesta.ok) return;
    config = await respuesta.json();
  } catch {
    return;   // sin red: se imprime con la copia local
  }
  const faltan = {};
  for (const [clave, local, campo] of EN_BASE) {
    if (config[clave] !== undefined) localStorage.setItem(local, config[clave]);
    else if (localStorage.getItem(local) !== null) faltan[campo] = Number(localStorage.getItem(local));
  }
  if (Object.keys(faltan).length > 0) await subirCalibracion(faltan);
}

/**
 * TEXT de TSPL va entre comillas dobles y no tiene escape confiable entre
 * firmwares: la comilla y la diagonal invertida se quitan en vez de arriesgar
 * una etiqueta partida a la mitad.
 */
const limpiar = (texto) => sinAcentos(texto).replace(/["\\]/g, ' ');

/**
 * Parte el nombre en los dos renglones que caben. TEXT no acomoda el texto
 * solo: si no se parte aqui, el nombre largo se sale de la etiqueta en vez de
 * bajar de renglon. Lo que no cabe se corta con "..".
 */
export function partirNombre(nombre, maximo = NOMBRE_MAX) {
  const palabras = limpiar(nombre).split(/\s+/).filter(Boolean);
  const renglones = [];
  for (const palabra of palabras) {
    const ultimo = renglones[renglones.length - 1];
    if (ultimo !== undefined && `${ultimo} ${palabra}`.length <= maximo) {
      renglones[renglones.length - 1] = `${ultimo} ${palabra}`;
    } else {
      renglones.push(palabra);
    }
  }
  const cabe = renglones.slice(0, 2).map((r) => r.slice(0, maximo));
  if (renglones.length > 2) cabe[1] = `${cabe[1].slice(0, maximo - 2)}..`;
  return cabe.length > 0 ? cabe : ['El Dolaron'];
}

/** Centra un texto de fuente fija en el ancho de la etiqueta. */
const centrar = (texto, anchoLetra) =>
  Math.max(MARGEN, Math.round((ANCHO - texto.length * anchoLetra) / 2));

/**
 * TSPL no dice cuanto va a medir el codigo de barras, asi que se estima: cada
 * caracter son 11 modulos, mas arranque, verificacion y paro. Descuadrarse unos
 * milimetros no afecta la lectura; que se salga de la etiqueta si.
 */
const centrarBarras = (contenido, ancho) =>
  Math.max(MARGEN, Math.round((ANCHO - (11 * (contenido.length + 2) + 13) * ancho) / 2));

/**
 * El trabajo TSPL de una pieza. Exportada para probarla sin impresora enfrente.
 *
 * @param pieza {{ nombre: string, precio: number, precio_lista: number, codigo: string, semana_ingreso: string, estado_fisico?: string, categoria?: string, marca?: string, talla?: string }}
 * @param copias cuantas etiquetas iguales — una por pieza en existencia
 * @param y0 corrimiento vertical en puntos, de la calibracion
 */
export function tsplEtiqueta(pieza, copias = 1, y0 = corrimiento(), barra = modulo()) {
  // Topar cada coordenada por separado aplastaria el diseno contra el borde de
  // arriba: los renglones se encimarian en vez de subir juntos. Se topa el
  // corrimiento entero, una sola vez, contra el elemento mas alto.
  const desplazamiento = Math.max(y0, -PRIMER_RENGLON);
  const y = (base) => base + desplazamiento;
  const pesos = (centavos) => `$${Math.round(centavos / 100)}`;
  const [primero, segundo] = partirNombre(pieza.nombre || 'El Dolaron', NOMBRE_MAX_PIEZA);
  const precio = pesos(pieza.precio);
  // La barra codifica solo el numero, sin "ED-" ni todos los ceros: el codigo
  // completo no cabe legible en 50.8 mm. buscarPieza() en caja.html reconstruye
  // "ED-000123" rellenando con padStart(6, '0'), y eso funciona sin importar
  // cuantos ceros traiga ya el numero -- por eso es seguro rellenarlo aqui a un
  // minimo de 4 digitos.
  //
  // Sin ese minimo, un codigo bajo como ED-000006 imprime solo "6": un Code128
  // de un digito, que el lector de la caja no engancha (confirmado en hardware
  // el 2026-09-22 -- el ancho de barra no tenia nada que ver, ya estaba bien).
  const numero = String(Number(pieza.codigo.slice(3))).padStart(4, '0');
  // Grado solo en MG (#453): letra en un recuadro y, si no es A, su palabra al final del pie
  // cuando cabe. Sin estado_fisico se toma como A, igual que el servidor.
  const [letra, nombreGrado] = nombreEstado(pieza.estado_fisico).split(' · ');
  const mostrarGrado = !esRopa(pieza);
  const palabra = limpiar(nombreGrado);
  const base = limpiar(`${pieza.codigo}${pieza.talla ? ` / ${pieza.talla}` : ''} - ${pieza.semana_ingreso}`);
  const conPalabra = `${base} - ${palabra}`;
  const pie = mostrarGrado && letra !== 'A' && conPalabra.length * ANCHO_PIE <= ANCHO - MARGEN * 2 ? conPalabra : base;

  const ordenes = [
    'SIZE 50.8 mm,25.4 mm',
    'GAP 2 mm,0 mm',
    'DIRECTION 1',
    'CLS',
    `TEXT ${MARGEN},${y(PRIMER_RENGLON)},"2",0,1,1,"${primero}"`,
  ];
  if (segundo) ordenes.push(`TEXT ${MARGEN},${y(30)},"2",0,1,1,"${segundo}"`);

  // Letrero del plano (#737): a que mueble va la pieza. Pegado al borde derecho, arriba de todo lo demas (sube y baja con
  // el corrimiento como el resto del diseno).
  const cifras = String(letrero(pieza));
  ordenes.push(`TEXT ${ANCHO - MARGEN - cifras.length * LETRERO_DIGITO},${y(LETRERO_Y)},"3",0,2,2,"${cifras}"`);

  // El precio es lo que se lee de lejos: se lleva la fuente mas grande que cabe.
  ordenes.push(`TEXT ${MARGEN},${y(54)},"3",0,2,2,"${precio}"`);

  // El recuadro del grado va al borde derecho; si hay precio de lista tachado,
  // se recorre a su izquierda. Nunca invade el precio de venta ni el codigo de
  // barras (esta debajo de y=102 y el recuadro termina en 102).
  let xGrado = ANCHO - MARGEN - GRADO_ANCHO;

  if (pieza.precio_lista > pieza.precio) {
    // Precio de lista a la derecha, un paso mas chico que el de venta (fuente
    // "2" x2 contra "3" x2) y con la base a la altura de la del precio.
    const antes = pesos(pieza.precio_lista);
    const ancho = antes.length * ANCHO_PRECIO_LISTA;
    const x = ANCHO - MARGEN - ancho;
    xGrado = Math.max(x - 12 - GRADO_ANCHO, MARGEN + precio.length * ANCHO_PRECIO + 8);
    ordenes.push(`TEXT ${x},${y(62)},"2",0,2,2,"${antes}"`);
    // TSPL no sabe tachar texto: la linea encima se dibuja a mano, a media altura.
    ordenes.push(`BAR ${x},${y(81)},${ancho},3`);
  }

  if (mostrarGrado) {
    ordenes.push(`BOX ${xGrado},${y(GRADO_Y)},${xGrado + GRADO_ANCHO},${y(GRADO_Y + GRADO_ALTO)},3`);
    ordenes.push(`TEXT ${xGrado + 10},${y(GRADO_Y + 6)},"4",0,1,1,"${letra}"`);
  }

  // El codigo de barras lo dibuja la impresora, no code128.js: asi las barras
  // caen en puntos enteros del cabezal y no las deforma ningun escalado.
  // Alto 56 puntos (7 mm): el espacio estaba libre abajo y darle mas altura a
  // las barras le da mas margen al lector para engancharlas de lado.
  ordenes.push(`BARCODE ${centrarBarras(numero, barra)},${y(108)},"128",56,0,0,${barra},${barra * 2},"${numero}"`);
  ordenes.push(`TEXT ${centrar(pie, ANCHO_PIE)},${y(170)},"1",0,1,1,"${pie}"`);
  ordenes.push(`PRINT ${copias},1`);

  return `${ordenes.join('\r\n')}\r\n`;
}

const ANCHO_PRECIO_BANDA = 48; // fuente "3" ampliada x3 (16 x 3), sin nombre que le dispute el espacio

/**
 * El trabajo TSPL de un lote de una banda de precio (ver
 * docs/PLAN-ETIQUETAS-POR-BANDA.md). Sin nombre de pieza ni precio de lista
 * tachado: el precio se lleva el espacio libre. Imprime `copias` etiquetas
 * iguales en un solo trabajo -- una banda no es una pieza, es un lote.
 *
 * @param banda {{ familia: string, precioPesos: number, codigo: string, semana: string }}
 * familia va en texto ("Ropa"/"General"); codigo es lo que dibuja el codigo de
 * barras y lo que despues escanea la caja (p.ej. "R49"), ya corto de por si.
 */
export function tsplBanda(banda, copias = 1, y0 = corrimiento(), barra = modulo(), velocidad = 0) {
  const desplazamiento = Math.max(y0, -PRIMER_RENGLON);
  const y = (base) => base + desplazamiento;
  const precio = `$${Math.round(banda.precioPesos)}`;
  const pie = limpiar(banda.semana ? `${banda.codigo} - ${banda.semana}` : banda.codigo);

  const ordenes = [
    'SIZE 50.8 mm,25.4 mm',
    'GAP 2 mm,0 mm',
    'DIRECTION 1',
    ...(velocidad > 0 ? [`SPEED ${velocidad}`] : []),
    'CLS',
    // Sin familia (/codigos con precio) no hay renglón de arriba: el precio se queda donde mismo.
    ...(banda.familia ? [`TEXT ${MARGEN},${y(PRIMER_RENGLON)},"2",0,1,1,"${limpiar(banda.familia).toUpperCase().slice(0, NOMBRE_MAX)}"`] : []),
    `TEXT ${centrar(precio, ANCHO_PRECIO_BANDA)},${y(30)},"3",0,3,3,"${precio}"`,
    `BARCODE ${centrarBarras(banda.codigo, barra)},${y(110)},"128",48,0,0,${barra},${barra * 2},"${banda.codigo}"`,
    `TEXT ${centrar(pie, ANCHO_PIE)},${y(164)},"1",0,1,1,"${pie}"`,
    // PRINT m,n = m juegos de n copias. La AE240 respeta n y no m (probado el
    // 2026-09-29: PRINT 80,1 saco una, PRINT 1,80 saco las 80).
    `PRINT 1,${copias}`,
  ];

  return `${ordenes.join('\r\n')}\r\n`;
}

/**
 * Imprime un lote de una banda en UN solo trabajo (`PRINT 1,n`): la impresora
 * lleva su cuenta, sin tandas ni pausas, y su memoria no se llena porque el
 * trabajo son ~300 bytes. Devuelve false si se cayo el enlace.
 *
 * `una` = el modo viejo, un trabajo por etiqueta con pausas (/bandas?envio=una),
 * por si algun dia un lote largo se atora. `lote` y `pausa` (segundos) cambian
 * sus tandas. `velocidad` agrega SPEED de TSPL (pulgadas por segundo).
 */
export async function imprimirBanda(banda, copias = 1, alAvanzar, alEsperar, { una = false, velocidad = 0, lote, pausa } = {}) {
  const nombre = `${banda.familia} ${banda.codigo}`;
  if (una) {
    return mandarCopias(tsplBanda(banda, 1, corrimiento(), modulo(), velocidad), copias, alAvanzar, nombre, alEsperar, { lote, pausa });
  }
  ultimoError = '';
  reconectada = false;
  const salio = await mandarTspl(tsplBanda(banda, copias, corrimiento(), modulo(), velocidad));
  const envio = { hora: new Date().toISOString(), nombre, copias, enviadas: salio ? copias : 0, ritmo: 'un solo trabajo' };
  if (!salio) envio.error = ultimoError;
  anotarEnvio(envio);
  if (salio) alAvanzar?.(copias, copias);
  return salio;
}

const MEDIDA = ['SIZE 50.8 mm,25.4 mm', 'GAP 2 mm,0 mm', 'DIRECTION 1'];

/* ---------- Codigos ajenos (/codigos, Issue #321) ---------- */

// Barras de 1 punto (0.125 mm) no las engancha el lector: 2 es lo minimo.
const BARRA_MINIMA = 2;

/**
 * El ancho de barra mas grande que cabe en la etiqueta, sin pasar del calibrado.
 * Estima con el subset B de Code 128 (11 modulos por caracter), como centrarBarras:
 * con digitos la impresora usa el subset C y sale mas angosto, nunca mas ancho.
 * ponytail: por eso un codigo numerico largo sale con barras mas finas de lo que cabria.
 */
export const barraQueCabe = (codigo, barra = modulo()) =>
  Math.min(barra, Math.floor((ANCHO - MARGEN * 2) / (11 * (codigo.length + 2) + 13)));

/**
 * Lo que se puede imprimir tal cual: ASCII visible (Code 128) sin la comilla ni
 * la diagonal invertida, que TSPL no escapa (ver limpiar), y que quepa legible.
 */
export const codigoImprimible = (codigo) =>
  /^[\x21-\x7E]+$/.test(codigo) && !/["\\]/.test(codigo) && barraQueCabe(codigo, 99) >= BARRA_MINIMA;

/**
 * Una etiqueta con solo un codigo de barras ajeno (el que ya usa otra tienda) y
 * el mismo codigo en texto abajo. No sale de la base ni entra a ella.
 */
export function tsplCodigo(codigo, y0 = corrimiento(), barra = modulo()) {
  const desplazamiento = Math.max(y0, -PRIMER_RENGLON);
  const y = (base) => base + desplazamiento;
  const ancho = Math.max(BARRA_MINIMA, barraQueCabe(codigo, barra));
  const [fuente, letra] = codigo.length * 16 <= ANCHO - MARGEN * 2 ? ['3', 16] : ['2', 12];
  return `${[
    ...MEDIDA,
    'CLS',
    `BARCODE ${centrarBarras(codigo, ancho)},${y(PRIMER_RENGLON + 16)},"128",112,0,0,${ancho},${ancho * 2},"${codigo}"`,
    `TEXT ${centrar(codigo, letra)},${y(152)},"${fuente}",0,1,1,"${codigo}"`,
    'PRINT 1,1',
  ].join('\r\n')}\r\n`;
}

/**
 * La etiqueta del bulto (#795): destino arriba, el folio en Code 128 y en letras grandes, y origen, piezas y fecha abajo. El folio empieza con
 * BU- (nunca digitos ni ED-): si se escanea en la venta, la caja avisa que es un bulto. Misma geometria y mismo calibrado que tsplCodigo.
 *
 * @param bulto {{ folio: string, destino: string, origen: string, piezas: number, fecha: string }}
 */
export function tsplBulto(bulto, y0 = corrimiento(), barra = modulo()) {
  const { folio } = bulto;
  if (!codigoImprimible(folio)) throw new Error('El folio del bulto no se puede imprimir.');
  const desplazamiento = Math.max(y0, -PRIMER_RENGLON);
  const y = (base) => base + desplazamiento;
  const ancho = Math.max(BARRA_MINIMA, barraQueCabe(folio, barra));
  const tope = Math.floor((ANCHO - MARGEN * 2) / 16);   // fuente "3" sin ampliar: 16 puntos por letra
  const destino = limpiar(`A: ${bulto.destino}`).toUpperCase().slice(0, tope);
  const pie = limpiar(`${bulto.origen} ${bulto.piezas} pzas ${bulto.fecha}`).slice(0, Math.floor((ANCHO - MARGEN * 2) / ANCHO_NOMBRE));
  return `${[
    ...MEDIDA,
    'CLS',
    `TEXT ${centrar(destino, 16)},${y(PRIMER_RENGLON)},"3",0,1,1,"${destino}"`,
    `BARCODE ${centrarBarras(folio, ancho)},${y(PRIMER_RENGLON + 36)},"128",72,0,0,${ancho},${ancho * 2},"${folio}"`,
    `TEXT ${centrar(folio, 32)},${y(124)},"3",0,2,2,"${folio}"`,
    `TEXT ${centrar(pie, ANCHO_NOMBRE)},${y(176)},"2",0,1,1,"${pie}"`,
    'PRINT 1,1',
  ].join('\r\n')}\r\n`;
}

/*
 * La etiqueta de la caja de mayoreo publicada (#1134): el folio en Code 128 arriba (lo que cobra la caja) y abajo, a la derecha, un QR
 * que abre la página de esa caja en el sitio para que el cliente vea lo que trae. A la izquierda, el folio en letras grandes, el tamaño,
 * las piezas y la invitación a escanear. No lleva precio: el precio lo dice la página.
 *
 * El QR va como BITMAP y no con el comando QRCODE de TSPL: BITMAP ya salió en esta AE240 (la guía de ML, guia-tspl.js) y QRCODE no se
 * ha probado aquí. La URL de una caja son 43 bytes: en modo byte pide versión 4 (33 módulos, 132 puntos), que no cabe a 4 puntos por
 * módulo. Con el folio en modo alfanumérico (BU- y mayúsculas, 5.5 bits por letra en vez de 8) cabe en versión 3 con corrección M:
 * 29 módulos × 4 puntos (0.5 mm) = 116. El celular lee los dos tramos como una sola URL.
 * El QR necesita 4 módulos en blanco alrededor; por eso las barras miden 40 de alto (no 72 como en el bulto) y el diseño no baja de 180.
 */
const CAJA_BARRAS_ALTO = 40;
const CAJA_QR_X = 272;         // múltiplo de 8 (un byte del BITMAP); a 4 puntos/módulo deja 18 puntos al borde derecho
const CAJA_QR_Y = 64;          // 16 puntos (4 módulos) debajo de las barras, que terminan en 48
const CAJA_QR_LADO = ANCHO - MARGEN - CAJA_QR_X;   // 118: lo más que puede medir el QR
const CAJA_TEXTO = CAJA_QR_X - MARGEN - MARGEN;   // 240: la columna de texto termina 16 puntos (4 módulos) antes del QR
const CAJA_ABAJO = 203 - 16 - (CAJA_QR_Y + 116);   // 7: lo más que se baja el diseño sin comerse el blanco de abajo del QR

/**
 * El QR de una URL, con corrección M. Si termina en el folio, el folio va en modo alfanumérico (ver arriba).
 * `qrcode` es la función de vendor/qrcode-generator.js: la pasa la pantalla porque este módulo también lo carga el celular del
 * capturista, que no sirve esa librería (RUTAS_VENDEDOR de worker.ts).
 */
export function qrDeCaja(qrcode, url, folio) {
  const qr = qrcode(0, 'M');
  if (/^[A-Z0-9-]+$/.test(folio) && url.endsWith(folio)) {
    qr.addData(url.slice(0, -folio.length));
    qr.addData(folio, 'Alphanumeric');
  } else {
    qr.addData(url);
  }
  qr.make();
  return qr;
}

/**
 * El trabajo TSPL de la caja de mayoreo, en bytes (el BITMAP del QR no es texto).
 *
 * @param caja {{ folio: string, tamano: string, piezas: number, qr: string }} la `etiqueta` que manda el servidor
 * @param qrcode la función de vendor/qrcode-generator.js
 */
export function tsplCajaMayoreo(caja, qrcode, y0 = corrimiento(), barra = modulo()) {
  const { folio } = caja;
  if (!codigoImprimible(folio)) throw new Error('El folio de la caja no se puede imprimir.');
  const qr = qrDeCaja(qrcode, caja.qr, folio);
  const n = qr.getModuleCount();
  const punto = [4, 3].find((p) => n * p <= CAJA_QR_LADO);
  if (!punto) throw new Error('El QR de la caja no cabe en la etiqueta.');
  // Topado arriba como las demás etiquetas, y abajo para que el QR no pierda su blanco contra el borde de la etiqueta.
  const desplazamiento = Math.min(Math.max(y0, -PRIMER_RENGLON), CAJA_ABAJO);
  const y = (base) => base + desplazamiento;
  const ancho = Math.max(BARRA_MINIMA, barraQueCabe(folio, barra));
  const renglon = Math.floor(CAJA_TEXTO / ANCHO_NOMBRE);   // 20 letras de fuente "2"
  const tamano = limpiar(`${caja.tamano} ${caja.piezas} pzas`).toUpperCase().slice(0, renglon);
  const texto = [
    ...MEDIDA,
    'CLS',
    `BARCODE ${centrarBarras(folio, ancho)},${y(PRIMER_RENGLON)},"128",${CAJA_BARRAS_ALTO},0,0,${ancho},${ancho * 2},"${folio}"`,
    `TEXT ${MARGEN},${y(CAJA_QR_Y)},"4",0,1,1,"${folio}"`,   // fuente "4": 24 x 32, la del grado
    `TEXT ${MARGEN},${y(106)},"2",0,1,1,"${tamano}"`,
    `TEXT ${MARGEN},${y(140)},"2",0,1,1,"ESCANEA EL QR"`,
    `TEXT ${MARGEN},${y(162)},"2",0,1,1,"Y VE LO QUE TRAE"`,
  ].join('\r\n');
  // BITMAP: un bit por punto, 1 = blanco y 0 = negro (guia-tspl.js); cada fila se completa a bytes enteros con blanco.
  const lado = n * punto;
  const bytesFila = Math.ceil(lado / 8);
  const datos = new Uint8Array(bytesFila * lado).fill(0xff);
  for (let fila = 0; fila < lado; fila++) {
    for (let x = 0; x < lado; x++) {
      if (qr.isDark(Math.floor(fila / punto), Math.floor(x / punto))) datos[fila * bytesFila + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  }
  const codificar = (t) => new TextEncoder().encode(t);
  const partes = [codificar(`${texto}\r\nBITMAP ${CAJA_QR_X},${y(CAJA_QR_Y)},${bytesFila},${lado},0,`), datos, codificar('\r\nPRINT 1,1\r\n')];
  const total = new Uint8Array(partes.reduce((suma, p) => suma + p.length, 0));
  let o = 0;
  for (const p of partes) { total.set(p, o); o += p.length; }
  return total;
}

/**
 * La etiqueta de /codigos con precio: el diseño de la banda sin familia ni semana (precio grande, barras y el código abajo).
 * Para genéricos por precio de una sucursal (SK100 = $100 en Avenida Salk). `copias` en un solo trabajo (PRINT 1,n), como la banda.
 */
export const tsplPrecio = (codigo, precioPesos, copias = 1, y0 = corrimiento(), barra = modulo()) =>
  tsplBanda({ familia: '', precioPesos, codigo, semana: '' }, copias, y0, barra);

/** Etiquetas con precio por trabajo: PRINT 1,n como las bandas, en tandas para que «Detener» corte entre una y otra. */
export const TANDA_PRECIO = 100;

/**
 * Imprime `copias` etiquetas con precio en tandas de TANDA_PRECIO, y anota CADA tanda en el historial de envíos (con hora), para
 * saber hasta dónde llegó aunque se cierre la página. Devuelve cuántas se enviaron; menos de `copias` = se detuvo o se cortó
 * (errorEnvio() dice por qué). «Enviada» es que la impresora recibió el trabajo, no que haya salido el papel.
 */
export async function imprimirPrecio(codigo, precioPesos, copias, alAvanzar) {
  let enviadas = 0;
  ultimoError = '';
  while (enviadas < copias && !detenido) {
    const n = Math.min(TANDA_PRECIO, copias - enviadas);
    reconectada = false;
    const salio = await mandarTspl(tsplPrecio(codigo, precioPesos, n));
    const envio = { hora: new Date().toISOString(), nombre: `${codigo} $${precioPesos} (${enviadas + 1}-${enviadas + n} de ${copias})`,
      copias: n, enviadas: salio ? n : 0, ritmo: reconectada ? 'se cayo el enlace y se reconecto solo' : undefined };
    if (!salio) envio.error = ultimoError;
    anotarEnvio(envio);
    if (!salio) break;
    enviadas += n;
    alAvanzar?.(enviadas, copias);
  }
  if (detenido && enviadas < copias) anotarEnvio({ hora: new Date().toISOString(), nombre: `${codigo} $${precioPesos}`, copias: copias - enviadas, enviadas: 0, error: 'detenido a mano' });
  return enviadas;
}

/**
 * Lo pegado de Excel: un renglon por codigo, y la cantidad en la columna de al
 * lado (tabulador, coma, punto y coma o espacios -- copiado de un chat los tabuladores llegan
 * como espacios; un codigo con espacio no se imprime de todos modos; sin cantidad = 1). Una tercera columna
 * opcional es el precio en pesos (entero de 1 a 99999, con o sin $): la etiqueta lo lleva en grande.
 * Lo que no se puede imprimir (encabezados, codigos con acentos o muy largos) regresa en `malas`.
 */
export function leerCodigos(texto) {
  const filas = [];
  const malas = [];
  for (const renglon of String(texto).split(/\r?\n/)) {
    if (!renglon.trim()) continue;
    const [codigo = '', cantidad = '1', precio = ''] = renglon.trim().split(/\s*[\t;,]\s*|\s+/);
    const n = Number(cantidad || 1);
    const p = precio === '' ? null : Number(precio.replace(/^\$/, ''));
    const precioMalo = p !== null && (!Number.isInteger(p) || p < 1 || p > 99999);
    if (!codigoImprimible(codigo) || !Number.isInteger(n) || n < 1 || n > 999 || precioMalo) malas.push(renglon.trim());
    else filas.push(p === null ? { codigo, cantidad: n } : { codigo, cantidad: n, precio: p });
  }
  return { filas, malas };
}

/**
 * Le pide a la impresora que mida el rollo ella misma. GAPDETECT avanza un par
 * de etiquetas leyendo el sensor y se queda con la altura y la separacion
 * reales, en vez de creerle al SIZE que le mandamos. Es la version por software
 * de apagarla y prenderla con el boton de avance apretado.
 */
export const TSPL_CALIBRAR = `${[...MEDIDA, 'GAPDETECT'].join('\r\n')}\r\n`;

/**
 * Un marco del tamano declarado de la etiqueta, con un OFFSET dado.
 *
 * El sensor de separacion esta bien: el boton de avance para clavado en cada
 * etiqueta. Lo que esta mal es donde ARRANCA el trabajo — la impresora deja el
 * papel en la posicion de corte al terminar y empieza el siguiente sin
 * regresarlo. OFFSET es justamente el comando que corre esa parada.
 *
 * El marco es el instrumento: si sus cuatro lados caen sobre el borde del
 * papel, ese OFFSET es el bueno y no hay nada mas que medir. Imprime dos
 * etiquetas a proposito — la primera todavia sale con la parada anterior, asi
 * que la que cuenta es la SEGUNDA.
 */
export function tsplMarco(offsetMm) {
  return `${[
    'SIZE 50.8 mm,25.4 mm', 'GAP 2 mm,0 mm',
    `OFFSET ${offsetMm} mm`,
    'DIRECTION 1', 'CLS',
    `BOX 0,0,${ANCHO - 1},202,3`,
    `TEXT ${MARGEN},24,"2",0,1,1,"OFFSET ${offsetMm} mm"`,
    `TEXT ${MARGEN},150,"2",0,1,1,"abajo"`,
    'PRINT 2,1', '',
  ].join('\r\n')}`;
}

/**
 * Cuatro etiquetas, cada una con un ancho de barra distinto y el codigo mas
 * largo que le cabe a ese ancho en 50.8 mm: a mas ancho, menos digitos, la
 * misma decision que la etiqueta real tiene que tomar con un codigo largo.
 * Usado tanto por /prueba-codigo como por el paso 4 de /calibrar-etiqueta,
 * asi que solo vive una vez.
 *
 * /prueba-codigo ya dijo que la variante C (0.5 mm) es la que suena, pero eso
 * salio por el dialogo de impresion del navegador — el mismo que deformaba
 * todo. Esto lo vuelve a preguntar por el camino que de verdad se usa.
 */
// D solia probar "9", un solo digito: eso confundia dos cosas a la vez (barra
// ancha Y codigo cortisimo) y un codigo de un digito ya se sabe que no suena,
// aparte del ancho de barra (ver tsplEtiqueta). "0019" prueba solo el ancho.
const VARIANTES_CODIGO = [
  ['A', 2, 'ED-000019'],
  ['B', 3, '000019'],
  ['C', 4, '019'],
  ['D', 5, '0019'],
];

export const tsplPruebaCodigo = () => `${VARIANTES_CODIGO.map(([letra, barra, numero]) => [
  ...MEDIDA, 'CLS',
  `TEXT ${MARGEN},8,"2",0,1,1,"${letra}: ${barra} pts = ${barra / 8} mm"`,
  `BARCODE ${centrarBarras(numero, barra)},40,"128",96,0,0,${barra},${barra * 2},"${numero}"`,
  `TEXT ${MARGEN},${8 + 156},"1",0,1,1,"codigo ${numero}"`,
  'PRINT 1,1',
].join('\r\n')).join('\r\n')}\r\n`;

/**
 * Que pasa despues de ED-009999 (Issue #85): etiquetas REALES (tsplEtiqueta,
 * con el modulo y corrimiento guardados, sin cambiar tamano) para codigos de 4,
 * 5 y 6 digitos. La primera es el control que ya se sabe que lee. El numero
 * impreso abajo es contra lo que se compara lo que escribe el lector.
 */
const CODIGOS_LARGOS = ['ED-009999', 'ED-010000', 'ED-099999', 'ED-100000', 'ED-999999'];

export const tsplPruebaLargos = () => CODIGOS_LARGOS.map((codigo) => {
  const digitos = String(Number(codigo.slice(3))).padStart(4, '0').length;
  return tsplEtiqueta({ codigo, nombre: `Prueba ${digitos} digitos`, precio: 9900, precio_lista: 0, semana_ingreso: 'S40' });
}).join('');

/**
 * Una regla impresa, para medir el descuadre en vez de adivinarlo: el marco es
 * donde la impresora CREE que esta la etiqueta y las rayas van cada 2 mm desde
 * ese borde. Comparando el marco contra el borde real del papel se lee cuanto
 * hay que correr el contenido, y de paso si la altura declarada es la de verdad.
 */
export const TSPL_REGLA = `${[
  ...MEDIDA, 'CLS',
  `BOX 0,0,${ANCHO - 1},202,2`,
  ...Array.from({ length: 13 }, (_, i) => {
    const y = i * 16;   // cada 16 puntos son 2 mm
    return [`BAR 0,${y},120,2`, `TEXT 128,${Math.min(y, 190)},"1",0,1,1,"${i * 2} mm"`];
  }).flat(),
  'PRINT 1,1', '',
].join('\r\n')}`;

/* ---------- Transporte ---------- */

let caracteristica = null;
let ultimoError = '';   // lo que dijo el navegador la ultima vez que fallo el envio

/**
 * «Este aparato no imprime» (#781): el interruptor de cada navegador. Con el celular recordando la AE240 que en realidad
 * saca la PC, el envio parecia correcto pero no salia papel, y la etiqueta quedaba apartada en la base. Encendido, ESTE
 * aparato no se conecta ni imprime ni aparta etiquetas: lo que captura espera a la automatica de la PC o a otro aparato.
 * Es la unica guarda: etiqueteraLista/conectarEtiquetera/reconectarEtiquetera/mandarTspl pasan por aqui, y todo boton
 * que reclama una etiqueta (prepararYReclamar) solo lo hace despues de comprobar que la impresora esta lista.
 */
const CLAVE_NO_IMPRIME = 'etiqueta-no-imprime';
export const MENSAJE_NO_IMPRIME = enPractica() ? MENSAJE_PRACTICA : 'Este aparato no imprime: la etiqueta sale en la PC.';

let forzado = false;
/** Entrenamiento (#1075): la identidad, no el interruptor del aparato, decide que no se imprime; no se guarda ni se puede apagar. */
export function forzarNoImprime() { forzado = true; }

export function noImprime() {
  if (forzado || enPractica()) return true;   // #821: en el sandbox tampoco salen etiquetas, y el interruptor no lo cambia
  try { return globalThis.localStorage?.getItem(CLAVE_NO_IMPRIME) === '1'; } catch { return false; }
}

/** Enciende o apaga el interruptor; al encender suelta la conexion actual. Devuelve como quedo. */
export function ponerNoImprime(valor) {
  try { if (valor) globalThis.localStorage?.setItem(CLAVE_NO_IMPRIME, '1'); else globalThis.localStorage?.removeItem(CLAVE_NO_IMPRIME); } catch { /* sin almacenamiento no se puede recordar */ }
  if (valor) {
    caracteristica = null;
    try { impresora?.gatt?.disconnect(); } catch { /* ya estaba suelta */ }
  }
  return noImprime();
}

export function etiqueteraLista() {
  return caracteristica !== null && !noImprime();
}

/**
 * Pide el permiso de Web Bluetooth. Solo funciona disparado por un clic real
 * del usuario, y hay que llamarla antes de cualquier otra espera del mismo
 * clic: el permiso para abrir la ventana se vence en cuanto el navegador ve
 * que el clic ya se fue en otra cosa.
 *
 * El filtro va por NOMBRE, no por servicio. La AE240 no anuncia fff0 en su
 * publicidad BLE -- ese servicio solo aparece despues de conectarse -- asi que
 * filtrar por servicio deja la ventana del navegador vacia aunque la impresora
 * este prendida y a un palmo. El nombre si viene en la publicidad: la sonda lo
 * leyo como "AE240-bt_1DDE-LE". Con `cualquiera` se cae a la lista completa,
 * que es exactamente lo que uso la sonda y funciono: es la salida si algun dia
 * la unidad se llama de otro modo.
 *
 * Escoger la impresora pide clic una vez por pagina abierta; si despues se cae
 * el enlace, mandarTspl() la reconecta sola (gatt.connect() de un aparato ya
 * escogido no pide clic).
 *
 * reconectarEtiquetera() recupera el aparato recordado cuando el navegador lo permite.
 */
export async function conectarEtiquetera({ cualquiera = false } = {}) {
  if (noImprime()) throw Object.assign(new Error(MENSAJE_NO_IMPRIME), { noImprime: true });   // antes de pedir permiso Bluetooth
  const aparato = await navigator.bluetooth.requestDevice(cualquiera
    ? { acceptAllDevices: true, optionalServices: [SERVICIO] }
    : { filters: [{ namePrefix: 'AE240' }], optionalServices: [SERVICIO] });
  aparato.addEventListener('gattserverdisconnected', () => { caracteristica = null; });
  impresora = aparato;
  await enlazar(aparato);
}

let impresora = null;   // el aparato escogido, para reconectar sin clic

/**
 * Reconecta sin clic: primero al aparato ya escogido en esta pagina; si no hay, a uno que el
 * navegador recuerde de otra visita (getDevices, que solo existe en Chrome reciente). Con la
 * impresora apagada gatt.connect() se queda colgado, asi que se espera `espera` ms y se da por
 * perdida. Devuelve si quedo lista; nunca lanza. Quien la llama decide cuando intentarlo: abrir
 * la misma impresora desde dos pestanas a la vez mezcla los trabajos.
 */
export async function reconectarEtiquetera(espera = 8000) {
  if (noImprime()) return false;   // sin tocar Bluetooth (#781)
  if (caracteristica) return true;
  try {
    let aparato = impresora;
    if (!aparato) {
      aparato = (await navigator.bluetooth?.getDevices?.())?.find((a) => a.name?.startsWith('AE240'));
      if (!aparato) return false;
      aparato.addEventListener('gattserverdisconnected', () => { caracteristica = null; });
      impresora = aparato;
    }
    await Promise.race([enlazar(aparato), esperar(espera).then(() => { throw new Error('tiempo agotado'); })]);
    return true;
  } catch {
    return false;
  }
}

async function enlazar(aparato) {
  // La AE240 a veces suelta el enlace justo despues de conectar ("GATT Server is
  // disconnected", sobre todo si otra sesion la tenia agarrada o acaba de
  // desconectarse). Casi siempre el segundo o tercer intento entra: se reintenta
  // antes de mandarle el error al usuario.
  for (let intento = 1; ; intento += 1) {
    try {
      const servidor = await aparato.gatt.connect();
      const servicio = await servidor.getPrimaryService(SERVICIO);
      caracteristica = await servicio.getCharacteristic(CARACTERISTICA);
      return;
    } catch (error) {
      if (intento >= 3) throw error;
      if (aparato.gatt.connected) aparato.gatt.disconnect();
      await esperar(700 * intento);
    }
  }
}

/**
 * El MTU de BLE son 20 bytes: el trabajo completo de un golpe se pierde. Esta
 * cadencia es la que saco la etiqueta de prueba en la sonda — no cambiarla sin
 * volver a probar con la impresora enfrente.
 */
async function enviar(texto) {
  // Texto TSPL, o bytes ya armados (BITMAP de la guía de ML, #691: TextEncoder rompería los bytes > 127).
  const datos = typeof texto === 'string' ? new TextEncoder().encode(texto) : texto;
  const sinRespuesta = caracteristica.properties.writeWithoutResponse;
  for (let i = 0; i < datos.length; i += 20) {
    const trozo = datos.slice(i, i + 20);
    if (sinRespuesta) await caracteristica.writeValueWithoutResponse(trozo);
    else await caracteristica.writeValue(trozo);
    await new Promise((r) => setTimeout(r, 20));
  }
}

let reconectada = false;   // si mandarCopias tuvo que reconectar a media pieza

/**
 * Manda un trabajo TSPL ya armado. Si el enlace se cayo, reconecta una vez al
 * aparato ya escogido y lo vuelve a mandar. Devuelve false si ni asi salio.
 */
export async function mandarTspl(tspl) {
  if (noImprime()) { ultimoError = MENSAJE_NO_IMPRIME; return false; }
  for (let intento = 1; intento <= 2; intento += 1) {
    if (!caracteristica && impresora) {
      try {
        await enlazar(impresora);
        reconectada = true;
      } catch (error) {
        ultimoError = `se cayo el enlace y no se pudo reconectar (${error.message})`;
        return false;
      }
    }
    if (!caracteristica) {
      ultimoError ||= 'la impresora no esta conectada';
      return false;
    }
    try {
      await enviar(tspl);
      return true;
    } catch (error) {
      console.error('Etiquetera: fallo el envio', error);
      ultimoError = `${error.name}: ${error.message}`;
      caracteristica = null;   // se reconecta en la vuelta siguiente
    }
  }
  return false;
}

// 2026-09-25: se probo preguntarle el estado con <ESC>!? de TSPL entre tandas.
// La AE240 no contesto, y justo en esa pausa se cayo el enlace: no se le vuelve
// a mandar. La pagina sigue ciega a lo que pasa dentro de la impresora (papel,
// pausa); para eso esta el historial y "No salio desde aqui" en /etiquetas.

// Ritmo de envio. La impresora no avisa cuando se le llena la memoria: 22
// etiquetas a 300 ms seguidas salieron bien, pero con 58 se atasco y hubo que
// apagarla (2026-09-24). Se manda en tandas de LOTE etiquetas a 300 ms (el
// tamano que ya se vio salir) y entre tandas se espera a que la impresora vacie
// lo que tiene. La tanda cuenta etiquetas de TODO el clic de imprimir, no por
// pieza: con muchas piezas de una etiqueta cada una, una pausa por pieza eran
// 10 s entre etiquetas y parecia que se habia parado. Los tres numeros son lo
// que hay que ajustar: si un lote largo se atora, bajar LOTE o subir
// PAUSA_ENTRE_LOTES; si sobra tiempo, al reves.
//
// 2026-09-25: con pausas de 10 s la impresora se paro cerca de la etiqueta 60
// de una tanda de ~110: imprime mas lento de lo que se le manda y la pausa no
// alcanzaba a vaciarla. Subio a 30 s: 20 etiquetas a ~1.5 s cada una, con holgura.
export const LOTE = 20;
export const PAUSA_ENTRE_ETIQUETAS = 300;
export const PAUSA_ENTRE_LOTES = 30000;

let detenido = false;
let enTanda = 0;   // etiquetas enviadas desde el ultimo clic de imprimir

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Manda el mismo trabajo de UNA etiqueta `copias` veces, en vez de un solo
 * trabajo con `PRINT n,1`. Con la AE240 enfrente, una pieza con existencia 22
 * saco una sola etiqueta: el conteo del PRINT no se respeta por este camino.
 * Un trabajo por etiqueta es lo unico que se ha visto salir bien, y cada uno
 * arranca donde la calibracion midio el corrimiento.
 *
 * ponytail: mas lento que un PRINT n (~1 s por etiqueta por BLE). Si algun dia
 * se confirma que la impresora respeta el conteo, vuelve a ser un solo trabajo.
 *
 * @param alAvanzar llamada con (hechas, total) despues de cada etiqueta
 * @param nombre lo que se anota en el historial de envios
 * @param alEsperar llamada con los segundos de la pausa larga entre tandas
 * @param ritmo { lote, pausa } para probar otro ritmo que LOTE / PAUSA_ENTRE_LOTES (pausa en segundos)
 */
export async function mandarCopias(tspl, copias, alAvanzar, nombre = '', alEsperar, ritmo = {}) {
  const lote = ritmo.lote > 0 ? ritmo.lote : LOTE;
  const pausaLote = ritmo.pausa >= 0 ? ritmo.pausa * 1000 : PAUSA_ENTRE_LOTES;
  let enviadas = 0;
  ultimoError = '';
  reconectada = false;
  while (enviadas < copias && !detenido) {
    if (enTanda > 0) {
      const larga = enTanda % lote === 0;
      if (larga && pausaLote > 0) alEsperar?.(pausaLote / 1000);
      await esperar(larga ? pausaLote : PAUSA_ENTRE_ETIQUETAS);
      if (detenido) break;
    }
    if (!await mandarTspl(tspl)) break;
    enviadas += 1;
    enTanda += 1;
    alAvanzar?.(enviadas, copias);
  }
  const envio = { hora: new Date().toISOString(), nombre, copias, enviadas };
  if (reconectada) envio.ritmo = 'se cayo el enlace y se reconecto solo';
  if (enviadas < copias) envio.error = detenido ? 'detenido a mano' : ultimoError;
  anotarEnvio(envio);
  return enviadas === copias;
}

/** Por que fallo el ultimo envio, en palabras. */
export const errorEnvio = () => ultimoError;

/**
 * Corta el envio en curso despues de la etiqueta que va, y los que le sigan
 * (un lote de varias piezas). Cada clic de imprimir lo rearma con `detenerEnvio(false)`,
 * que ademas reinicia la cuenta de la tanda.
 */
export function detenerEnvio(valor = true) {
  detenido = valor === true;
  if (!detenido) enTanda = 0;
}

/** Si el ultimo envio se corto porque se pulso Detener (y no porque se cayo la impresora). */
export const envioDetenido = () => detenido;

/**
 * #1161: la existencia que cuenta para las etiquetas: la de todas las tiendas y en camino (`existencia.total`, que el servidor manda en las
 * listas de etiquetas y en Buscar), no solo Soledad (`stock`). Una pieza que está toda en una sucursal sigue llevando etiqueta.
 * Sin desglose (pantalla o respuesta vieja) es `stock`, como antes.
 */
export const existenciaDe = (pieza) => Number.isInteger(pieza?.existencia?.total) ? pieza.existencia.total : pieza?.stock;

/**
 * Imprime las etiquetas de una pieza. Devuelve false si se cayo el enlace.
 * #825: nunca salen mas etiquetas que la existencia que la pieza trae (cada etiqueta es una unidad contada). Las pantallas lo preguntan
 * antes (imprimir-lote.js); esto es el tope de ultima instancia para quien llame directo (/escanear). No se topa lo que no cuenta
 * existencia (`sin_inventario`, las bandas) ni una pieza sin `stock` numerico (calibracion, pruebas). Sin existencia NO devuelve false
 * (eso es «se cayo el enlace» y llevaria a reconectar): lanza «No hay piezas contadas», que los llamadores ya muestran.
 */
export async function imprimirEtiquetas(pieza, copias = 1, alAvanzar, alEsperar) {
  const existencia = existenciaDe(pieza);
  const n = Number.isInteger(existencia) && !pieza.sin_inventario ? Math.min(copias, existencia) : copias;
  if (n < 1) throw new Error(`No hay piezas contadas de ${pieza.nombre || pieza.codigo || 'esta pieza'}: no se imprimió ninguna etiqueta.`);
  return mandarCopias(tsplEtiqueta(pieza, 1), n, alAvanzar, pieza.nombre || pieza.codigo, alEsperar);
}

/* ---------- Historial de envios ---------- */

// No hay cola en el software: cada etiqueta se le manda a la impresora por
// Bluetooth en cuanto se pide. Lo unico que se puede saber es que salio DE AQUI,
// asi que eso es lo que se anota: si el historial dice que se enviaron y no
// salio nada, el problema esta en la impresora (papel, sensor, luz de error),
// no en la pagina. Por navegador, las ultimas 200: una tanda de 100 piezas
// tiene que caber entera para leer donde se paro.
const CLAVE_HISTORIAL = 'etiqueta-historial';

function historial() {
  try { return JSON.parse(globalThis.localStorage?.getItem(CLAVE_HISTORIAL)) ?? []; } catch { return []; }
}

function anotarEnvio(envio) {
  try {
    globalThis.localStorage?.setItem(CLAVE_HISTORIAL, JSON.stringify([envio, ...historial()].slice(0, 200)));
  } catch { /* sin localStorage no hay historial, y no es motivo para fallar */ }
}

/* ---------- Piezas ya impresas ---------- */

// Para sacarlas de la lista de /etiquetas sin deseleccionarlas una por una:
// id -> { hora, precio, precio_lista } de la etiqueta que se mando. El precio
// se guarda porque la etiqueta pegada no se actualiza sola: si en la cola de
// revision cambia el precio, la pieza tiene que volver a la lista para
// reimprimirla. Por navegador, como el historial.
//
// D1 (etiquetas_enviadas, Issue #440) coordina PC y celular; esta copia permite consultar las marcas sin
// red. Una marca con `base: true` ya esta en la base; sin ella es de antes del registro o se hizo sin red.
// La impresora no confirma el papel: "No salio" libera el reclamo de la base explicitamente.
const CLAVE_IMPRESAS = 'etiqueta-impresas';

export function impresas() {
  let crudo;
  try { crudo = JSON.parse(globalThis.localStorage?.getItem(CLAVE_IMPRESAS)) ?? {}; } catch { crudo = {}; }
  // Las primeras marcas eran solo la hora, sin precio.
  return Object.fromEntries(Object.entries(crudo).map(([id, v]) => [id, typeof v === 'string' ? { hora: v } : v]));
}

function guardarImpresas(mapa) {
  try { globalThis.localStorage?.setItem(CLAVE_IMPRESAS, JSON.stringify(mapa)); } catch { /* sin localStorage no se recuerda, nada mas */ }
}

/** @param pieza lo que dice la etiqueta: { precio, precio_lista, nombre, talla } */
export function marcarImpresa(id, hora = new Date().toISOString(), pieza = {}, base = false, en) {
  guardarImpresas({ ...impresas(), [id]: entradaMarca(hora, pieza, base, true, en) });
}

// `propia: true`: la mando ESTE navegador (`en` = la hora del reclamo en la base, para soltar solo su propio reclamo).
// `propia: false`: se adopto de lo que saco otro dispositivo. Una marca sin la senal es de antes de adoptar: es propia.
const entradaMarca = (hora, pieza, base, propia = true, en) => ({
  hora, precio: pieza.precio, precio_lista: pieza.precio_lista, nombre: pieza.nombre ?? '', talla: pieza.talla ?? '',
  estado_fisico: pieza.estado_fisico ?? 'nuevo', ...(base ? { base: true } : {}), propia, ...(en ? { en } : {}),
});
export const esPropia = (marca) => marca?.propia !== false;

/** Quita la marca de esta pieza en este navegador (la soltaron en otro dispositivo). */
export function olvidarMarca(id) {
  const { [id]: _, ...resto } = impresas();
  guardarImpresas(resto);
}

/** Los precios que se ven en la etiqueta: el de lista solo sale si es mayor (tachado). */
export const precioImpreso = (p) => `${p.precio}/${p.precio_lista > p.precio ? p.precio_lista : 0}`;
/** Nombre y talla como salen en la etiqueta (Issue #361). */
export const textoImpreso = (p) => `${(p.nombre ?? '').trim()}/${(p.talla ?? '').trim()}`;

/**
 * El grado (A/B/C, Issue #453) que dice la etiqueta. Las marcas de antes del
 * grado no lo traen y esas etiquetas no lo imprimieron: se leen como A, asi que
 * solo una pieza que hoy no es A las marca como desactualizadas.
 */
export const gradoImpreso = (p) => p.estado_fisico ?? 'nuevo';

/** #1260: el precio de hoy ya no es el de la etiqueta que Soledad mandó (campos etiqueta_* de la lista). En Soledad solo se reimprime lo que está en Soledad. */
export const precioCambiado = (p) => !!p.etiqueta_en && precioImpreso(p) !== `${p.etiqueta_precio}/${p.etiqueta_precio_lista}`;

/**
 * Si la etiqueta pegada sigue diciendo el precio, el nombre, la talla y el
 * grado de hoy. Una marca sin precio o sin nombre (de antes de guardarlos) se
 * da por buena en eso; una pieza sin existencia no tiene etiqueta que cambiar.
 */
export function etiquetaVigente(marca, pieza) {
  if (!marca) return false;
  if (marca.precio === undefined || (existenciaDe(pieza) ?? 1) <= 0) return true;
  return precioImpreso(marca) === precioImpreso(pieza)
    && (marca.nombre === undefined || textoImpreso(marca) === textoImpreso(pieza))
    && (esRopa(pieza) || gradoImpreso(marca) === gradoImpreso(pieza));
}

/**
 * "No salio desde aqui": la impresora se paro sin avisar en esta pieza, asi que
 * esta y todas las que se mandaron despues DESDE ESTE NAVEGADOR vuelven a la lista. Lo que saco otro
 * dispositivo (marca adoptada) no se toca: aqui no se sabe si salio bien. Devuelve los ids soltados.
 */
export function desmarcarDesde(id) {
  const mapa = impresas();
  const desde = mapa[id]?.hora;
  if (!desde || !esPropia(mapa[id])) return [];
  const sueltas = Object.keys(mapa).filter((otra) => esPropia(mapa[otra]) && mapa[otra].hora >= desde);
  guardarImpresas(Object.fromEntries(Object.entries(mapa).filter(([otra]) => !sueltas.includes(otra))));
  return sueltas;
}

/* ---------- Registro compartido en la base (Issue #440) ---------- */

// La marca de arriba es de ESTE navegador. Para que la PC y el celular no saquen la misma etiqueta
// dos veces, cada envio se reclama antes en la base (`etiquetas_enviadas`): gana el primero que
// llega. Los campos etiqueta_* de una pieza (o de `marcas`) son lo que dice la etiqueta enviada.

/**
 * Hace local la marca de la base (`marca` trae los campos etiqueta_*; `pieza` el grado de hoy, que la base
 * no guarda), para que la pieza salga de la lista y no se vuelva a mandar. Si ya hay una marca local que
 * dice lo mismo se respeta (su hora y su grado son los de este navegador) y solo se anota que esta en la base.
 */
export const adoptarMarca = (id, marca, pieza) => adoptarMarcas([[id, marca, pieza]]);

/** Lo mismo para muchas a la vez: una sola lectura y una sola escritura del almacenamiento. */
export function adoptarMarcas(filas) {
  const mapa = impresas();
  let cambio = false;
  for (const [id, marca, pieza = {}] of filas) {
    const dice = {
      precio: marca.etiqueta_precio, precio_lista: marca.etiqueta_precio_lista,
      nombre: marca.etiqueta_nombre, talla: marca.etiqueta_talla, estado_fisico: pieza.estado_fisico,
    };
    const local = mapa[id];
    if (local?.precio !== undefined && precioImpreso(local) === precioImpreso(dice) && textoImpreso(local) === textoImpreso(dice)) {
      if (!local.base) { mapa[id] = { ...local, base: true }; cambio = true; }
      continue;
    }
    mapa[id] = entradaMarca(marca.etiqueta_en, dice, true, false);
    cambio = true;
  }
  if (cambio) guardarImpresas(mapa);
}

/**
 * Pide quedarse con la etiqueta de esas piezas antes de mandarla. Devuelve { reclamadas, marcas }:
 * las que gano esta llamada y, de las demas, la marca que ya tienen en la base. Con `reimprimir` se queda
 * con ella aunque ya haya salido (reimpresion explicita). Con `preparar` pide tambien el codigo en la misma llamada
 * (POST /api/etiquetas) y devuelve ademas `piezas`, lo que esa llamada prepara (#492). Lanza si falla; si fue por falta de red
 * el error trae `sinRed` para que quien llama decida: no se manda a ciegas.
 */
export async function reclamarEtiquetas(ids, { reimprimir = false, version, preparar = false, origen = globalThis.matchMedia?.('(min-width:1000px)').matches ? 'pc' : 'celular' } = {}) {
  let respuesta;
  try {
    respuesta = await fetch(preparar ? '/api/etiquetas' : '/api/etiquetas/enviadas', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids, reimprimir, version, origen, ...(preparar && { reclamar: true }) }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    // Solo una red caida permite seguir sin la base. Un tiempo agotado (AbortError/TimeoutError) puede haber
    // llegado al servidor: no se imprime a ciegas, que la otra pantalla podria sacar la misma etiqueta.
    if (globalThis.navigator?.onLine === false || error instanceof TypeError) {
      throw Object.assign(new Error(`Sin red: ${error.message}`), { sinRed: true });
    }
    throw new Error('La base no respondió a tiempo. No se imprimió: revisa la red e intenta otra vez.');
  }
  const cuerpo = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) throw new Error(cuerpo.error ?? `Error HTTP ${respuesta.status}. Revisa la red y la sesion.`);
  return cuerpo;
}

/**
 * Borra la marca de la base ("no salio", o se corto la impresion). true si quedo; nunca lanza. `en` ({ id: hora del
 * reclamo propio, la `ahora` del reclamo }) es obligatorio: solo se suelta lo que reclamo ESTE dispositivo y no cambio
 * despues. Una pieza sin hora conocida no se suelta.
 */
export async function soltarEtiquetas(ids, en) {
  ids = ids.filter((id) => en?.[id]);
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const lote = ids.slice(i, i + 100);
      const respuesta = await fetch('/api/etiquetas/enviadas', {
        method: 'DELETE', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: lote, etiquetas_en: Object.fromEntries(lote.map((id) => [id, en[id]])) }),
        signal: AbortSignal.timeout(15000),
      });
      if (!respuesta.ok) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** El historial en lineas de texto, lo mas nuevo primero. */
export function historialTexto() {
  const lineas = historial().map((e) => {
    const hora = new Date(e.hora).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const resultado = e.enviadas === e.copias ? `${e.copias} enviadas` : `SE CORTO (${e.enviadas} de ${e.copias})`;
    const detalle = [e.error, e.ritmo].filter(Boolean).join(' · ');
    return `${hora}  ${e.nombre || '(sin nombre)'}: ${resultado}${detalle ? `  [${detalle}]` : ''}`;
  });
  return lineas.length ? lineas.join('\n') : 'Todavia no se ha enviado nada desde este navegador.';
}

// Toda pantalla que imprime importa este modulo: al abrirla ya trae la
// calibracion de la base, antes de que se arme la primera etiqueta.
await cargarCalibracion();
