/**
 * Aritmetica de la caja, en centavos enteros.
 * Es la unica parte del sistema donde un error se paga en efectivo, delante del
 * cliente y sin poder corregirlo despues. Vive en public/ porque la caja la usa
 * en el navegador; las pruebas la importan desde aqui.
 */

/** Tope de un descuento, en % del ticket (decision de Isaac del 28/09, Issue #119). */
export const TOPE_DESCUENTO = 50;
/** Lo que puede pedir un cajero (Issue #845, decision de Isaac del 16/11); mas, hasta el tope, solo el dueño. */
export const TOPE_DESCUENTO_CAJERO = 10;
/** Un descuento aprobado, o uno pendiente, vale 30 minutos (Issue #845). */
export const VIGENCIA_DESCUENTO_MS = 30 * 60_000;
/** Cuanto vive un ticket en curso en la caja; tambien lo mas atras que el servidor acepta la hora de una venta con descuento (Issue #845). */
export const TICKET_VIGENTE_MS = 4 * 3600_000;

/**
 * Cuanto se descuenta, en centavos, para un descuento pedido ({ tipo, valor }:
 * 'porcentaje' con valor en % entero, o 'monto' con valor en centavos) sobre un
 * ticket de `subtotal` centavos. La usan la caja (para mostrar) y el servidor
 * (para cobrar): ninguno acepta lo que el otro rechazaria. `tope` es el % maximo que aplica a quien pide.
 */
export function descuentoDe({ tipo, valor }, subtotal, tope = TOPE_DESCUENTO) {
  if (!Number.isInteger(subtotal) || subtotal <= 0) return { error: 'El ticket esta vacio.' };
  if (tipo !== 'porcentaje' && tipo !== 'monto') return { error: 'Tipo de descuento invalido.' };
  if (!Number.isInteger(valor) || valor < 1) {
    return { error: tipo === 'porcentaje' ? 'El porcentaje debe ser un entero.' : 'El monto debe ser mayor a cero.' };
  }
  const monto = tipo === 'porcentaje' ? Math.floor((subtotal * valor) / 100) : valor;
  if (monto < 1) return { error: 'El descuento es menor a un centavo.' };
  if (monto * 100 > subtotal * tope) return { error: `El descuento no puede pasar de ${tope}% del ticket.` };
  return { monto };
}

/**
 * La huella de un ticket (Issue #845): piezas y cantidades mas el subtotal. Un descuento se pide para una
 * huella y solo vale para esa; la calculan la caja (al pedirlo) y el servidor (al pedirlo y al cobrar).
 */
export function huellaTicket(lineas, subtotal) {
  const piezas = new Map();
  for (const l of lineas) piezas.set(String(l.producto_id), (piezas.get(String(l.producto_id)) ?? 0) + Number(l.cantidad));
  return `${[...piezas].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, n]) => `${id}:${n}`).join(',')}|${subtotal}`;
}

/**
 * Promo de gran inauguracion (Isaac, 23/10, Issue #487; mecanica de #250): $100 de
 * descuento si el subtotal es de $300 o mas, una vez por ticket. Las fechas vienen del servidor
 * (PROMO_DESDE/PROMO_HASTA): sin ellas no hay promo. Se suma a un descuento
 * aprobado y se siguen ganando y usando Dolarones y vales. La usan la caja (para
 * mostrar) y el servidor (para cobrar), con la hora de la venta.
 * @param {{ desde: string, hasta: string } | null} promo
 */
export const PROMO_DESCUENTO = 10000;
export const PROMO_MINIMO = 30000;

export function promoInauguracion(subtotal, momento, promo) {
  if (!promo) return 0;
  const desde = Date.parse(promo.desde), hasta = Date.parse(promo.hasta);
  return momento >= desde && momento < hasta && subtotal >= PROMO_MINIMO ? PROMO_DESCUENTO : 0;
}

/**
 * Buen Fin (Isaac, 13/11, Issue #772): del 14 al 17/11 la mercancia general va a 30 % y la ropa a 20 %. Se aplica al
 * PRECIO de cada pieza (no al ticket), asi una devolucion regresa lo que se pago por esa pieza. La ventana
 * viene del servidor (BUENFIN_DESDE/BUENFIN_HASTA): sin ella no hay descuento. El precio baja a peso entero
 * (nunca se da menos del % anunciado); un precio de 0 se queda en 0 y nunca baja de $1. La usan la caja
 * (para mostrar) y el servidor (para cobrar), con la hora de la venta.
 * @param {{ desde: string, hasta: string } | null} ventana
 */
export const BUENFIN_PORCENTAJE = 30;
export const BUENFIN_PORCENTAJE_ROPA = 20;
// Producto del envio: nunca lleva descuento.
export const ENVIO_ID = '00000000-0000-4000-8000-000000000099';

/**
 * «Sin etiqueta» (Issue #880): producto fijo (migracion 086) para cobrar una pieza que no tiene etiqueta ni banda. Es la UNICA
 * linea cuyo precio y descripcion escribe la caja y el servidor acepta (prepararLineas): de $1 a $20,000, centavos enteros.
 */
export const LIBRE_ID = '00000000-0000-4000-8000-000000000098';
export const LIBRE_PRECIO_MIN = 100;
export const LIBRE_PRECIO_MAX = 2_000_000;
export const LIBRE_DESCRIPCION_MAX = 40;
/** Lo que es la pieza, en una linea de 1 a 40 letras sin saltos ni comillas raras; null si no sirve. La usan la caja y el servidor. */
export function descripcionLibre(texto) {
  if (typeof texto !== 'string') return null;
  const t = texto.replace(/[\u0000-\u001f\u007f<>"`]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length >= 1 && t.length <= LIBRE_DESCRIPCION_MAX ? t : null;
}

export function precioBuenFin(precio, categoria, momento, ventana) {
  if (!ventana || !Number.isInteger(precio) || precio <= 0) return precio;
  if (!(momento >= Date.parse(ventana.desde) && momento < Date.parse(ventana.hasta))) return precio;
  const pagado = 100 - (categoria === 'ropa' ? BUENFIN_PORCENTAJE_ROPA : BUENFIN_PORCENTAJE);
  return Math.min(precio, Math.max(100, Math.floor((precio * pagado) / 10000) * 100));
}

/** Letrero de la caja mientras corre el Buen Fin; '' fuera de la ventana. */
export const letreroBuenFin = (ventana, momento) =>
  precioBuenFin(10000, '', momento, ventana) < 10000
    ? `Descuento: ${BUENFIN_PORCENTAJE} % · ropa ${BUENFIN_PORCENTAJE_ROPA} %` : '';

/** Letrero de la caja (Isaac, 24/10): cuántas promos quedan mientras la ventana está abierta; '' fuera de ella. */
export function letreroPromo(promo, momento) {
  if (!promoInauguracion(PROMO_MINIMO, momento, promo)) return '';
  const monto = `$${PROMO_DESCUENTO / 100}`;
  if (promo.restantes == null) return `Promo ${monto} activa`;
  return promo.restantes > 0 ? `Promos de ${monto}: quedan ${promo.restantes}` : `Promo de ${monto} agotada`;
}

/**
 * Minutos de desfase del reloj de la caja contra el del servidor (cabecera Date):
 * positivo adelantado, negativo atrasado, 0 si dentro de 10 min o ilegible.
 */
export function desfaseReloj(ahora, fechaServidor) {
  const servidor = Date.parse(fechaServidor);
  if (!Number.isFinite(servidor) || Math.abs(ahora - servidor) <= 10 * 60_000) return 0;
  return Math.round((ahora - servidor) / 60_000);
}

/**
 * `dolarones` es la parte del total pagada con Dolarones: el efectivo se compara
 * contra el resto. `descuento` ya viene aprobado y en centavos: `total` es lo
 * que vale el ticket despues de restarlo. `anticipo` es la parte pagada con el
 * saldo de un pedido (Issue #269): tambien sale de lo que se cobra ahora.
 */
export function totales(lineas, efectivo = 0, dolarones = 0, descuento = 0, anticipo = 0) {
  const piezas = lineas.reduce((suma, l) => suma + l.cantidad, 0);
  const subtotal = lineas.reduce((suma, l) => suma + l.precio * l.cantidad, 0);
  const total = subtotal - descuento;
  const aPagar = total - dolarones - anticipo;
  const diferencia = efectivo - aPagar;
  return {
    piezas,
    subtotal,
    descuento,
    total,
    aPagar,
    cambio: Math.max(0, diferencia),
    falta: Math.max(0, -diferencia),
  };
}

/**
 * Cuanto del saldo de un pedido se aplica a este ticket (Issue #269): todo el saldo
 * o lo que falte tras los Dolarones, lo que sea menos. El servidor exige lo mismo
 * (anticipo <= total - dolarones).
 */
export function anticipoDePedido(saldo, total, dolarones = 0) {
  return Math.max(0, Math.min(saldo, total - dolarones));
}

/** Apartados (#662): $100 fijos, se recoja o se envíe; si las piezas cuestan menos, se paga el total. */
export const ANTICIPO = 100_00;
export const ANTICIPO_ENVIO = ANTICIPO;   // alias para importadores existentes
export const anticipoMinimoDe = (subtotal) => Math.min(subtotal, ANTICIPO);   // la entrega ya no cambia el mínimo
export const ENVIO_COSTO = 99_00;
export const ENVIO_GRATIS_DESDE = 1000_00;
export const envioDe = (subtotal) => (subtotal > 0 && subtotal < ENVIO_GRATIS_DESDE ? ENVIO_COSTO : 0);

/**
 * Clave de rastreo SPEI (#593, paso 1). El cajero la copia del comprobante del cliente. En caja se pide
 * desde $300 de transferencia; en apartados, envios y pagos de revendedora, siempre.
 * Banxico acepta hasta 30 caracteres alfanumericos; el minimo de 6 solo frena capturas como «ok» o «123».
 */
export const CLAVE_DESDE = 300_00;
export const CLAVE_RASTREO = /^[A-Z0-9]{6,30}$/;
/** Mayusculas y sin espacios (los comprobantes la parten en renglones). */
export const claveRastreoDe = (texto) => String(texto ?? '').replace(/\s+/g, '').toUpperCase();
const dinero = (centavos) => `$${(centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Valida lo que el cajero capturo de una transferencia (centavos enteros) contra lo que se cobra por
 * ese medio. Menos que lo debido se rechaza; mas se acepta y el excedente se resuelve a mano.
 * La usan la pantalla y el servidor: ninguno acepta lo que el otro rechazaria.
 * @param {{ clave: unknown, transferido: number, debido: number }} datos
 * @returns {{ ok: false, campo: 'clave' | 'monto', error: string }
 *   | { ok: true, clave: string, transferido: number, aplicado: number, excedente: number }}
 */
export function transferenciaDe({ clave, transferido, debido }) {
  const normalizada = claveRastreoDe(clave);
  if (!normalizada) return { ok: false, campo: 'clave', error: 'Escribe la clave de rastreo que viene en el comprobante del cliente.' };
  if (!CLAVE_RASTREO.test(normalizada))
    return { ok: false, campo: 'clave', error: 'La clave de rastreo lleva de 6 a 30 letras y números, sin acentos, guiones ni símbolos.' };
  if (!Number.isSafeInteger(transferido) || transferido <= 0)
    return { ok: false, campo: 'monto', error: 'Escribe el monto que dice el comprobante del cliente.' };
  if (transferido < debido)
    return { ok: false, campo: 'monto', error: `El comprobante dice ${dinero(transferido)} y se cobran ${dinero(debido)}. Pídele al cliente que transfiera lo que falta (${dinero(debido - transferido)}).` };
  return { ok: true, clave: normalizada, transferido, aplicado: debido, excedente: transferido - debido };
}

/**
 * Con transferencia el comprobante es la unica fuente del importe (#875): se recibe lo que dice, hasta `maximo` (el total del
 * apartado o lo que falta del pedido) y nunca menos que `minimo`; si el comprobante dice menos que el minimo, `transferenciaDe`
 * lo rechaza con su aviso de siempre. En envio `maximo` es el minimo: el paquete abre con el minimo. Centavos enteros.
 */
export const importeDeComprobante = (transferido, maximo = Infinity, minimo = 0) =>
  Math.max(minimo, Math.min(maximo, Number.isSafeInteger(transferido) && transferido > 0 ? transferido : 0));

/**
 * Banco de donde sale la transferencia (#603): el CEP de Banxico lo pide. Codigo SPEI de 5 digitos = 40 (banco) o 90
 * (fintech) + el codigo de 3 digitos de la CLABE. La PC de la caja revisa cada codigo contra el catalogo de Banxico
 * (tools/cep_verificar.py --catalogo); uno que Banxico no conozca nunca se consulta. «otro» = no se verifica sola.
 */
export const BANCOS = [
  ['40012', 'BBVA México'], ['40014', 'Santander'], ['40072', 'Banorte'], ['40002', 'Citibanamex'], ['40021', 'HSBC'],
  ['40044', 'Scotiabank'], ['40036', 'Inbursa'], ['40058', 'Banregio'], ['40062', 'Afirme'], ['40030', 'BanBajío'],
  ['40127', 'Azteca'], ['40137', 'BanCoppel'], ['40167', 'Hey Banco'], ['40042', 'Mifel'],
  ['90638', 'Nu México'], ['90722', 'Mercado Pago'], ['90646', 'STP'], ['90661', 'Klar'], ['90728', 'Spin by OXXO'],
];
/** Codigo del banco de lo capturado: '' u «otro» = null (no se verifica sola); un codigo que no esta en la lista = undefined. */
export const bancoDe = (valor) => {
  const texto = String(valor ?? '').trim();
  if (texto === '' || texto === 'otro') return null;
  return BANCOS.some(([codigo]) => codigo === texto) ? texto : undefined;
};

// Viernes que la tienda cierra (Isaac, 22/12/2026, #1209): no hay salida y se pasa al siguiente.
const SIN_SALIDA = ['2026-12-25', '2027-01-01'];
/** Viernes en fecha de tienda (YYYY-MM-DD); el jueves a las 20:00 ya pasó el corte. UTC-6 fijo. */
export function viernesDeEnvio(instante) {
  const local = new Date(new Date(instante).getTime() - 6 * 3_600_000);
  const dia = local.getUTCDay();
  let dias = (5 - dia + 7) % 7;
  if (dia === 5 || (dia === 4 && local.getUTCHours() >= 20)) dias += 7;
  local.setUTCDate(local.getUTCDate() + dias);
  while (SIN_SALIDA.includes(local.toISOString().slice(0, 10))) local.setUTCDate(local.getUTCDate() + 7);
  return local.toISOString().slice(0, 10);
}

/**
 * 10 D por cada bloque completo de $100 pagado en dinero (decision de Isaac del
 * 26/09): $99 no gana, $250 gana 20. Lo pagado con Dolarones no cuenta. En
 * centavos, igual que todo: 1 D = 100. Con `cuando` (la hora de la venta), el 31/12/2026 manda la tasa de fin de año.
 * @param {number} pagado @param {number} [tasa] @param {Date | number | string | null} [cuando]
 */
export function dolaronesGanados(pagado, tasa = 10, cuando = null) {
  return Math.floor(Math.max(0, pagado) / 10000) * (enFinDeAnio(cuando) ? FIN_DE_ANIO.tasa : tasa) * 100;
}

/**
 * Fin de año (#1335, Isaac 30/12/2026): solo el 31/12/2026, hora de la tienda, 50 D por cada $100 completos en dinero, en cuenta
 * o en vale; se usan del 1 al 31/01/2027. Periodo [inicio, fin). Lo ganado con esta tasa se reconoce por su vencimiento.
 */
export const FIN_DE_ANIO = { inicio: '2026-12-31T06:00:00.000Z', fin: '2027-01-01T06:00:00.000Z', vence: '2027-02-01T05:59:59.000Z', tasa: 50 };
/** @param {Date | number | string | null} [cuando] */
export function enFinDeAnio(cuando) {
  const t = cuando == null ? NaN : new Date(cuando).getTime();
  return t >= Date.parse(FIN_DE_ANIO.inicio) && t < Date.parse(FIN_DE_ANIO.fin);
}
/**
 * Tasa con que se dio un lote o un vale ya emitido, para recalcularlo al devolver o pasarlo a una cuenta.
 * @param {string} vence @param {number} tasa
 */
export const tasaDada = (vence, tasa) => vence === FIN_DE_ANIO.vence ? FIN_DE_ANIO.tasa : tasa;

/**
 * Regalo al personal (#1337, Isaac 31/12/2026): solo ese día, cupones de 200 D sin PIN; cuántos por tienda y turno. El de la tarde abre a las 14:00.
 * Lo usan la caja (qué botones pinta) y el servidor (el tope).
 */
export const REGALO_PERSONAL = { importe: 200_00, tarde: '2026-12-31T20:00:00.000Z', tiendas: {
  soledad: [{ turno: 'dia', nombre: 'todo el equipo', cupones: 4 }],
  salk: [{ turno: 'manana', nombre: 'turno de la mañana', cupones: 2 }, { turno: 'tarde', nombre: 'turno de la tarde', cupones: 2 }],
  romero: [{ turno: 'manana', nombre: 'turno de la mañana', cupones: 2 }, { turno: 'tarde', nombre: 'turno de la tarde', cupones: 2 }],
} };
/**
 * Los turnos de una tienda con regalo a esa hora; [] fuera del 31/12/2026 o sin tienda.
 * @param {string | null | undefined} tienda @param {Date | number | string} cuando
 * @returns {{ turno: string, nombre: string, cupones: number, abierto: boolean }[]}
 */
export function regaloPersonal(tienda, cuando) {
  if (!enFinDeAnio(cuando) || !tienda || !Object.hasOwn(REGALO_PERSONAL.tiendas, tienda)) return [];
  const tarde = new Date(cuando).getTime() >= Date.parse(REGALO_PERSONAL.tarde);
  return REGALO_PERSONAL.tiendas[/** @type {keyof typeof REGALO_PERSONAL.tiendas} */ (tienda)].map((t) => ({ ...t, abierto: t.turno !== 'tarde' || tarde }));
}

/** Ticket minimo ANTES de descontar Dolarones para usar regalos de apertura. */
export const MINIMO_REGALO = 1000_00;

/** El saldo ganado por compras no tiene este minimo. Todo en centavos. */
export function saldoCanjeable(socio, total) {
  if (!socio) return 0;
  return total >= MINIMO_REGALO ? socio.disponible : Math.max(0, socio.disponible - socio.regalo_disponible);
}

/** «Usar máximo»: respeta ticket, saldo elegible, autorización y vencimiento. */
export function maximoCanje(socio, total, ahora = Date.now()) {
  if (!socio || !Number.isSafeInteger(socio.maximo) || !(Date.parse(socio.expira_en) > ahora)) return 0;
  return Math.max(0, Math.min(total, saldoCanjeable(socio, total), socio.maximo));
}

/* ---------- Vales o cupones impresos junto con la cuenta de un socio (#927) ---------- */

/**
 * El `socio` de la caja es una cuenta de socio o, mientras no hay socio, la suma de los vales (`vale: true`).
 * Solo la primera tiene Dolarones de cuenta; el papel se lee de la lista de vales (`valesCargados`).
 */
export const cuentaDe = (socio) => (socio && !socio.vale ? socio : null);

/** Saldo de los vales o cupones impresos vigentes del ticket (`{ disponible, expira_en }` cada uno), en centavos. */
export const saldoPapel = (vales, ahora = Date.now()) =>
  (vales ?? []).reduce((suma, v) => suma + (Date.parse(v.expira_en) > ahora ? v.disponible : 0), 0);

/**
 * Cómo se reparte lo que se paga con Dolarones: primero el papel y la cuenta paga el resto, igual que el servidor
 * (sentenciasVale). Solo sirve para mostrar y revisar: el servidor es quien reparte y no confía en esta cuenta.
 */
export function repartoDeCanje(usados, papel) {
  const delPapel = Math.max(0, Math.min(usados, papel));
  return { papel: delPapel, cuenta: Math.max(0, usados - delPapel) };
}

/** Cupón = vale sin compra (`origen` devolucion o manual). Sin `origen` (un servidor viejo) se trata como vale de compra: lo prudente. */
export const esCupon = (vale) => !!vale?.origen && vale.origen !== 'compra';

/**
 * ¿Hay que preguntar antes de juntar un socio y vales? Solo los cupones se juntan con un socio (#927); un vale de compra no.
 * - Se escanea un vale (`esVale`, de `origen`) con un socio de verdad en el ticket: 'quitar-socio' si es de compra; '' si es cupón (se suma).
 * - Se busca un socio (`!esVale`) con vales cargados: 'quitar-vales' si alguno es de compra; solo cupones, ''.
 * `quitar` son los vales que salen del ticket y `quedan` los que se quedan (los cupones, al buscar al socio).
 */
export function conflictoSocioVale({ socio, vales, esVale, origen }) {
  const cargados = vales ?? [];
  if (esVale) return { pregunta: cuentaDe(socio) && !esCupon({ origen }) ? 'quitar-socio' : '', quitar: [], quedan: cargados };
  const quitar = cargados.filter((v) => !esCupon(v));
  return { pregunta: quitar.length ? 'quitar-vales' : '', quitar, quedan: cargados.filter(esCupon) };
}

/**
 * Lo que el ticket puede pagar con Dolarones entre papel y cuenta, y si lo pedido (`usados`) está autorizado. Una sola cuenta para la
 * pantalla y el cobro; el servidor repite su propio reparto y no confía en esta.
 * - `maximo`: «Usar máximo». El papel más lo que la cuenta puede gastar con su código (`maximoCanje`), sin pasar del ticket.
 * - `canjeable`: lo más que puede pedirse, sin mirar la autorización: el papel más el saldo elegible de la cuenta (`saldoCanjeable`).
 * - `reparto`: de `usados`, cuánto sale del papel y cuánto de la cuenta.
 * - `autorizado`: el papel no pide código, pero todo vale del ticket debe seguir vigente (si uno ya no sirve el servidor rechaza el ticket
 *   completo); la parte de la cuenta exige el código del portal, dentro de su máximo y de su vigencia.
 * - `enTicket` y `vence`: saldo de todos los vales cargados y el vencimiento más próximo (ISO), para decírselo a quien cobra.
 * `ahora` en 0 ignora los vencimientos: así se reintenta un cobro cuya respuesta se perdió (el servidor contesta `duplicada`).
 */
export function pagoConDolarones({ socio, vales, codigoSocio, total, usados = 0, ahora = Date.now() }) {
  const cuenta = cuentaDe(socio);
  const papel = saldoPapel(vales, ahora);
  const reparto = repartoDeCanje(usados, papel);
  const vencidos = (vales ?? []).some((v) => !(Date.parse(v.expira_en) > ahora));
  const autorizado = !usados || (!vencidos && (!reparto.cuenta
    || (!!cuenta && !!codigoSocio && reparto.cuenta <= cuenta.maximo && Date.parse(cuenta.expira_en) > ahora)));
  const vence = (vales ?? []).map((v) => v.expira_en).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? '';
  return {
    papel, reparto, autorizado, enTicket: saldoPapel(vales, 0), vence,
    maximo: Math.max(0, Math.min(total, papel + maximoCanje(cuenta, total, ahora))),
    canjeable: papel + saldoCanjeable(cuenta, total),
  };
}

/**
 * ¿Preguntar por el socio antes de cobrar? (#730) Sí si la venta no tiene socio real (ninguno, o solo vale de papel)
 * y hay red: sin red no se pueden buscar socios.
 */
export const debePreguntarSocio = (socio, enLinea) => !!enLinea && (!socio || !!socio.vale);

/**
 * Mensaje que `/socios?incrustado=1` manda a la caja (#820). Solo viaja el número de socio: ningún dato personal.
 * Devuelve `{ tipo: 'alta', numero }`, `{ tipo: 'cerrar' }` o null si no es de la forma esperada.
 */
export function leerMensajeAlta(datos) {
  if (datos?.tipo === 'alta-socio' && Number.isSafeInteger(datos.numero) && datos.numero > 0) return { tipo: 'alta', numero: datos.numero };
  if (datos?.tipo === 'alta-llegada') return { tipo: 'llegada' };
  if (datos?.tipo === 'alta-cerrar') return { tipo: 'cerrar' };
  return null;
}

/**
 * Guía para la cajera cuando hay vale(s) en el ticket y el cliente quiere ser socio (#758). Los vales de compra no se
 * juntan con una membresía (los cupones sí, #927); solo uno de compra, completo, sin usar y vigente (`completo`, lo dice el servidor)
 * puede pasar a una cuenta (bases, punto 6 ter). '' si no hay vales.
 */
export function guiaVale(vales, ahora = Date.now()) {
  if (!vales?.length) return '';
  const pasa = (v) => !!v.completo && Date.parse(v.expira_en) > ahora;
  const plural = vales.length > 1;
  const alPasar = vales.some((v) => v.expira_en === FIN_DE_ANIO.vence) ? '(hasta 2 vales por semana; los del 31 de diciembre pasan con los mismos Dolarones)'
    : 'al doble (10 D por cada $100 en vez de 5; hasta 2 vales por semana)';
  if (vales.every(pasa))
    return `${plural ? 'Son vales' : 'Es un vale'} de compra completo${plural ? 's' : ''} y sin usar: el cliente puede escanear su QR con su celular,`
      + ` entrar o registrarse, y el vale pasa a su cuenta ${alPasar}.`
      + ' Después se le busca como socio con su código y paga con los Dolarones de su cuenta.';
  if (!vales.some(pasa))
    return `${plural ? 'Son cupones o vales usados' : 'Es un cupón o un vale usado'} en parte: no se pueden pasar a una cuenta.`
      + ' El cliente puede usarlo hoy sin ser socio (esta compra no acumula Dolarones) o registrarse y guardarlo para otra compra antes de que venza.';
  return 'Un vale de compra completo y sin usar puede pasarse a la cuenta del cliente desde su celular (QR); un cupón o un vale usado en parte, no.'
    + ' Esos se usan hoy sin socio o se guardan para otra compra antes de que venzan.';
}

/** Agrega una pieza al ticket, juntando lineas repetidas del mismo codigo. */
export function agregar(lineas, pieza, cantidad = 1) {
  // «Sin etiqueta» (#880): cada una es su propio renglon aunque coincidan codigo y precio (la descripcion distingue la pieza).
  const existente = pieza.libre ? undefined : lineas.find((l) => l.codigo === pieza.codigo && l.precio === pieza.precio);
  if (existente) {
    return lineas.map((l) => (l === existente ? { ...l, ...(pieza.en_mano ? { en_mano: pieza.en_mano } : {}), cantidad: l.cantidad + cantidad } : l));
  }
  return [...lineas, { ...pieza, cantidad }];
}

/**
 * #931: agrega como `agregar` y sella el renglón tocado con `tocada` (ms; siempre mayor que la de los demás) para mostrarlo primero en pantalla.
 * Es solo un dato de pantalla: lo que se manda al servidor y se imprime se arma campo por campo en la caja y no lo lleva.
 */
export function agregarYMarcar(lineas, pieza, cantidad = 1, ahora = Date.now()) {
  const nuevas = agregar(lineas, pieza, cantidad);
  const tocado = nuevas.findIndex((l, i) => l !== lineas[i]);   // `agregar` conserva los renglones que no toca: el distinto es el nuevo o el que sumó
  const sello = Math.max(ahora, ...lineas.map((l) => (l.tocada ?? 0) + 1));
  return nuevas.map((l, i) => (i === tocado ? { ...l, tocada: sello } : l));
}

/**
 * #931: qué muestra «Avisos» y qué cuenta su número rojo. Lo que pide atención (`rojos`, más una falla de impresión del ticket y las ventas
 * rechazadas, que se dibujan aparte) suma; las promos (`informativos`) se listan pero no suman. `s` es el estado de las señales de la
 * caja y `t` lo que dice la pantalla (textos de promo, impresora, ventas por subir y reloj).
 */
export function resumenAvisos(s, t) {
  const rojos = [
    ...(s.servidor ?? []).map((texto) => ({ texto, enlace: '/avisos' })),
    ...(s.recolecciones ?? []).map(({ id, texto }) => ({ texto, entrega: id })),   // #1018: su botón «Confirmar entrega» firma esa recolección
    ...(s.whatsapp ? [{ texto: s.whatsapp }] : []),   // #1041: sin enlace ni botón; vence solo cuando el bot vuelve a contestar
    ...(s.impresora === 'rojo' ? [{ texto: t.impresora }] : []),
    ...(s.subir === 'rojo' ? [{ texto: t.subir }] : []),
    ...(s.reloj ? [{ texto: t.reloj }] : []),
  ];
  const informativos = [
    ...(t.promo ? [{ texto: t.promo, dorado: true }] : []),
    ...(t.buenfin ? [{ texto: t.buenfin }] : []),
  ];
  const total = rojos.length + (t.fallaImpresion ? 1 : 0) + (s.rechazadas ?? 0);
  return { rojos, informativos, total };
}

/**
 * #931: en qué orden se DIBUJA el ticket en pantalla: lo último escaneado arriba. Devuelve índices de `lineas`, que no se reordena:
 * el orden de lo que se envía y se imprime es el de siempre (el de captura).
 */
export function ordenEnPantalla(lineas) {
  return lineas.map((_, i) => i).sort((a, b) => ((lineas[b].tocada ?? 0) - (lineas[a].tocada ?? 0)) || b - a);
}

/**
 * «3*» antes de escanear agrega 3 piezas (Issue #358): "3*ED-000123", "3*123".
 * Sin prefijo la cantidad es 1. null = prefijo que no es 1 a 99.
 */
export function leerMultiplicador(texto) {
  const m = /^\s*(\d+)\s*\*\s*(.*)$/.exec(texto);
  if (!m) return { cantidad: 1, codigo: texto };
  const cantidad = Number(m[1]);
  return cantidad >= 1 && cantidad <= 99 ? { cantidad, codigo: m[2] } : null;
}

/**
 * Efectivo vacio (sin escribir nada) llega como 0, igual que efectivo puesto a
 * proposito en cero: sin esta funcion la caja los trataba distinto y dejaba
 * cobrar en efectivo sin dinero de por medio. La usan la caja y el servidor,
 * para que ninguno acepte lo que el otro rechazaria.
 */
export function efectivoAlcanza({ formaPago, total, efectivo }) {
  return formaPago !== 'efectivo' || efectivo >= total;
}

/**
 * Pago mixto (#956): `total` es lo que se cobra (sin Dolarones ni anticipo) y `efectivo` la parte en efectivo; el resto va con tarjeta.
 * Las dos partes llevan algo: más de $0 y menos de lo que se cobra. Sin cambio: quien cobra escribe la parte exacta.
 */
export const mixtoValido = ({ total, efectivo }) => Number.isInteger(efectivo) && efectivo > 0 && efectivo < total;

/** Billetes de MXN en centavos: $20, $50, $100, $200, $500 y $1,000. */
export const BILLETES = [2000, 5000, 10000, 20000, 50000, 100000];

/**
 * Botones rápidos del «Efectivo recibido» (#830): «Exacto» (lo que se debe) y hasta 3 billetes mayores, en centavos.
 * Caben en una sola fila del panel de la caja.
 * Solo llenan el campo; quien cobra es el botón de cobro. Sin nada que pagar no hay botones.
 * @returns {{ centavos: number, exacto: boolean }[]}
 */
export function montosRapidos(aPagar) {
  if (!Number.isInteger(aPagar) || aPagar <= 0) return [];
  return [{ centavos: aPagar, exacto: true },
    ...BILLETES.filter((b) => b > aPagar).slice(0, 3).map((centavos) => ({ centavos, exacto: false }))];
}

/** Lo que un comprobante puede pasar de lo que se debe antes de que la caja pida revisarlo (#830): $5,000. Solo la pantalla; el servidor acepta el excedente. */
export const EXCEDENTE_MAXIMO = 5000_00;
export const montoTransferidoRazonable = (transferido, debido) => transferido <= debido + EXCEDENTE_MAXIMO;

/**
 * Billetes y monedas del corte (Issue #100), en centavos. El de $20 cuenta
 * igual si es billete o moneda.
 */
export const DENOMINACIONES = [100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50];

/**
 * Lo contado en el corte a partir de cuantas piezas hay de cada denominacion.
 * null si algo no es valido: la caja no deja enviarlo y el servidor lo rechaza.
 * @param {Record<string, number>} conteo piezas por denominacion, con la denominacion en centavos como llave
 */
export function contadoDe(conteo) {
  let suma = 0;
  for (const [denominacion, piezas] of Object.entries(conteo ?? {})) {
    if (!DENOMINACIONES.includes(Number(denominacion))) return null;
    if (!Number.isInteger(piezas) || piezas < 0 || piezas > 10000) return null;
    suma += Number(denominacion) * piezas;
  }
  return suma;
}

/* ---------- Avisos y teclado de la caja (#817): lógica pura, para probarla sin pantalla ---------- */

/**
 * ¿Lo escrito en el campo de escaneo es texto para buscar por nombre («bufanda», «juguetes 50») y no algo que pueda ser un código?
 * Un código es solo dígitos (etiqueta, lector), ED-…, P-17, DC-/DP-… , BU-…, una banda (una o dos letras y el monto: JU50, R20)
 * o el QR de un vale (una URL); un «3*» antes no cambia lo que es.
 */
export function esBusquedaPorTexto(texto) {
  const t = (leerMultiplicador(texto)?.codigo ?? texto).trim();
  return /\p{L}/u.test(t) && !/^(ED-|P-?\d+$|D[CP]-|BU-|[a-z]{1,2}\d+$|https?:\/\/)/i.test(t);
}

/**
 * #1134: el folio de una caja de mayoreo leído de su QR (`https://eldolaron.com/mayoreo?caja=BU-XXXXX`, etiqueta de /bultos); null si el
 * texto no es esa URL. El lector de la caja es 2D y puede tomar el QR en vez de las barras: con esto entra igual que el folio. Estricto en
 * sitio, ruta y alfabeto del folio; tolera http, www., mayúsculas (un lector con Bloq Mayús) y otros parámetros. El servidor decide lo demás.
 */
export function folioDeCajaQr(texto) {
  const m = String(texto ?? '').trim()
    .match(/^(?:https?:\/\/)?(?:www\.)?eldolaron\.com\/mayoreo\/?\?(?:[^#]*&)?caja=(BU-[A-HJ-NP-Z2-9]{5})(?:[&#].*)?$/i);
  return m ? m[1].toUpperCase() : null;
}

/**
 * Genérico por precio de una sucursal (#980): SK<N> o CR<N>. Muchas piezas llevan la misma etiqueta y su existencia viene de un conteo a
 * mano, así que escanearlo dos veces son dos piezas, no la misma: «La tengo en la mano» acepta varias y también con existencia parcial.
 */
export const esGenerico = (codigo) => /^(SK|CR)\d+$/.test(codigo ?? '');

/**
 * Por qué no entra la pieza al ticket; '' si sí entra. `stock` es la existencia de esta tienda, `enTicket` lo que ya
 * hay de ella en el ticket y `cantidad` lo que se quiere agregar.
 */
export function avisoExistencia(nombre, stock, enTicket, cantidad, generico = false) {
  if (stock - enTicket >= cantidad) return '';
  if (enTicket > 0 && stock <= 1 && !generico) return `${nombre} ya está en este ticket.`;
  if (enTicket > 0 || (cantidad > 1 && stock > 0)) return `${nombre}: solo hay ${stock} en existencia.`;
  return `${nombre} ya se vendió, está apartada o no está en esta tienda. Si es de un pedido, escanea su folio (P-…).`;
}

/**
 * #884: el aviso de «sin existencia aquí» con lo que contesta el servidor (GET /api/existencia): `{ tiendas, bulto, apartada, del_bulto }`, solo nombres de
 * tienda. El primero que aplique; sin nada, ya no hay en ninguna. Reemplaza el aviso inmediato de `avisoExistencia` cuando llega la respuesta.
 * Una pieza con varias unidades puede estar apartada o en un bulto y además tener otras en una tienda: se dice también.
 * #1082: `del_bulto` `{ folio, unidades }` = viene en un bulto sellado hacia ESTA tienda y la venta la recibe sola: la caja la agrega al ticket
 * (`cantidad` ≤ `unidades`) y este es el aviso que se queda; si se piden más de las que vienen, dice cuántas son.
 */
export function avisoDondeHay(nombre, { tiendas = [], bulto = null, apartada = null, del_bulto = null } = {}, cantidad = 1) {
  const hay = tiendas.join(' y ');
  const tambien = hay ? ` También hay en ${hay}.` : '';
  if (apartada) return `${nombre} está apartada en ${apartada}. Si el cliente viene por ella, escanea ese folio.${tambien}`;
  if (del_bulto) return cantidad <= del_bulto.unidades
    ? `${nombre} venía en el bulto ${del_bulto.folio} sin recibir: se cobra y entra a la tienda. Recibe el bulto en «Bultos».`
    : `${nombre}: del bulto ${del_bulto.folio} sin recibir solo ${del_bulto.unidades === 1 ? 'viene 1' : `vienen ${del_bulto.unidades}`}, no alcanzan para ${cantidad}.`;
  if (bulto?.aqui) return `${nombre} viene en el bulto ${bulto.folio}. Recíbelo en «Bultos» y escanéala otra vez.${tambien}`;
  if (bulto) return `${nombre} va en el bulto ${bulto.folio} a ${bulto.destino}. No está en esta tienda.${tambien}`;
  if (hay) return `${nombre} no está en esta tienda. Hay en ${hay}. Si el cliente la quiere, apártala en «Apartados».`;
  return `${nombre}: ya no hay en ninguna tienda.`;
}

/**
 * «La tengo en la mano» (#832): la pieza que el cliente trae y la caja da por vendida. Los tres motivos de un toque (el servidor los
 * guarda tal cual en el rastro) y la regla de cuándo se ofrece: pieza con etiqueta y precio, de inventario, no caducada, sin existencia
 * en esta tienda y que aún no está en el ticket. Es la misma situación del último mensaje de `avisoExistencia`.
 * Un genérico (#980) se ofrece siempre que falte existencia para lo que se quiere agregar.
 */
export const MOTIVOS_EN_MANO = {
  otra_etiqueta: 'Tiene otra etiqueta igual',
  devuelta_o_apartada: 'Estaba devuelta o apartada',
  no_se: 'No sé',
};
export const SIN_RED_EN_MANO = 'Sin red: no se puede vender una pieza sin existencia.';

/* ---------- cajas de mayoreo (#1134) ---------- */
// Una caja de mayoreo publicada se cobra completa escaneando su folio (BU-XXXXX): entra como UN renglón al precio fijo y el servidor pone sus
// piezas. Su ticket lleva solo cajas de mayoreo (sin piezas sueltas, descuento, promo ni pedido) y siempre se cobra con red.
export const hayCajaMayoreo = (lineas) => lineas.some((l) => !!l.caja_mayoreo);
/** Hay una caja en el ticket y se quiso agregar otra cosa. */
export const CAJA_MAYOREO_SOLA = 'Este ticket lleva una caja de mayoreo y se cobra solo. Cóbralo o quita la caja antes de agregar otra cosa.';
/** Hay otra cosa en el ticket y se escaneó una caja. */
export const CAJA_MAYOREO_APARTE = 'La caja de mayoreo se cobra sola, en su propio ticket. Cobra o cancela este ticket y escanéala otra vez.';
export const SIN_RED_CAJA_MAYOREO = 'Sin red: una caja de mayoreo no se cobra sin conexión.';
/** Regla de Isaac (20/12/2026): por ahora la caja de mayoreo no da Dolarones y no se paga con Dolarones; su ticket va sin socio, código ni vale. */
export const CAJA_MAYOREO_SIN_DOLARONES = 'La caja de mayoreo no da Dolarones y no se paga con Dolarones: cóbrala sin socio y sin vale.';
/** Lo que dice el ticket impreso de una caja de mayoreo (reglas de Isaac del 20/12/2026), sin prometer más. */
export const REGLAS_CAJA_TICKET = 'Se vende como dice su lista. No da Dolarones y no se paga con Dolarones. Se recoge en Soledad. No se devuelven piezas sueltas: si no coincide con su lista, se cambia o se reembolsa la caja completa dentro de 7 días.';
/** Política de cambios de Isaac (23/12/2026, #1215), en negritas al pie del ticket de venta; completa en site/public/devoluciones.html. */
export const POLITICA_CAMBIOS_TICKET = [
  'No contamos con cambios ni devoluciones.',
  'Ropa: sin devoluciones.',
  'Mercancía: nos reservamos el derecho. Tienes hasta 7 días para presentar tu reclamación.',
  'Consulta las bases y condiciones en eldolaron.com/devoluciones',
];
/** El renglón de una caja con lo que contestó GET /api/mayoreo/caja. El precio es para mostrarlo: al cobrar, el servidor pone el suyo. */
export const renglonDeCaja = (c) => ({ codigo: c.folio, nombre: `${c.nombre} de mayoreo · ${c.piezas} piezas`, precio: c.precio, caja_mayoreo: c.folio });
export const puedeVenderEnMano = (pieza, enTicket, cantidad = 1) =>
  !pieza.sin_inventario && pieza.estado_fisico !== 'caducado' && !!pieza.codigo && pieza.precio > 0
  && (esGenerico(pieza.codigo) ? pieza.stock < enTicket + cantidad : pieza.stock <= 0 && enTicket === 0);

/** Sugerencia resaltada tras una flecha (-1 = ninguna). Arriba desde la primera vuelve a «ninguna»: Enter entonces es el del lector. */
export const moverSugerencia = (actual, total, tecla) =>
  total <= 0 ? -1 : tecla === 'ArrowDown' ? Math.min(actual + 1, total - 1) : Math.max(actual - 1, -1);

/**
 * #1009: al cargar un pedido, ¿se busca solo al socio por el teléfono del pedido? Solo si el ticket no tiene socio, vales ni nada escrito en el
 * campo de socio, y el pedido trae su teléfono. Un apartado de revendedora (sin dinero de por medio: no lo levantó una caja ni el portal) queda
 * fuera hasta que gerencia decida: ahí el teléfono es del cliente de la revendedora. Sin `caja` en el pedido no hay dato confiable: no se busca.
 */
export const pedidoPideSocio = ({ pedido, socio, valesCargados, escrito = '' }) =>
  !socio && !valesCargados.length && !escrito.trim() && /^\d{10}$/.test(pedido.telefono ?? '') && (!!pedido.caja || pedido.vendedora === 'portal');

/* ---------- cobro en duda (#933) ---------- */

/** Con la respuesta de un cobro sin saber, el ticket es ESE cobro: solo se puede repetir (mismo folio, misma forma, mismo importe). */
export const cobroEnDuda = ({ idVenta, cobroIncierto }) => !!idVenta && cobroIncierto?.id === idVenta;

/** Un cobro en duda de una versión anterior de la caja: se guardó sin con qué se mandó, así que no se puede repetir idéntico (la única salida es cancelarlo). */
export const cobroSinCuerpo = ({ idVenta, cobroIncierto }) => cobroEnDuda({ idVenta, cobroIncierto }) && !cobroIncierto.cuerpo;

/** El botón que hay que volver a tocar, tal como lo nombra la caja. */
export const botonDeCobro = (cobroIncierto) =>
  ({ efectivo: 'el botón «Efectivo»', tarjeta: 'el botón «Tarjeta»', transferencia: 'el botón «Transferencia»', mixto: 'el botón «Mixto»', 'sin-dinero': 'el botón «Cobrar: ya está pagado»' })[cobroIncierto?.boton] ?? 'el mismo botón';

/**
 * Los códigos con que se cobra con Dolarones: los de los vales o cupones cargados y, con un socio de verdad, el suyo (#927: un socio puede
 * llevar cupones, y entonces viajan los dos). Van aparte: nunca a la cola ni al ticket impreso. En el orden de `codigosDeCuerpo`: así el
 * reintento de un cobro en duda sale byte a byte como el primer intento (#933).
 */
export const codigosDeVenta = (socio, valesCargados, codigoSocio) => ({
  ...(!socio.vale ? { codigo_socio: codigoSocio } : {}),
  ...(valesCargados.length ? { codigo_vale: valesCargados.length > 1 ? valesCargados.map((v) => v.codigo) : valesCargados[0].codigo } : {}),
});

/** Los códigos de socio o de vale de un cuerpo ya enviado (van aparte del resto: no se encolan ni se imprimen). */
export const codigosDeCuerpo = (cuerpo) =>
  Object.fromEntries(['codigo_socio', 'codigo_vale'].filter((k) => k in (cuerpo ?? {})).map((k) => [k, cuerpo[k]]));
export const cuerpoSinCodigos = (cuerpo) =>
  Object.fromEntries(Object.entries(cuerpo ?? {}).filter(([k]) => k !== 'codigo_socio' && k !== 'codigo_vale'));

/**
 * Lo que, además de las piezas, define la venta que se mandó: socio y su código, vales, Dolarones pedidos y «sin promo» (todo va dentro del
 * pedidoHash del servidor). Se guarda con el ticket SOLO mientras el cobro está en duda: así, tras recargar, el reintento sale idéntico.
 * Un ticket sin duda sigue guardándose como siempre (el código de socio es de un solo uso y se vuelve a pedir).
 */
export const fotoDeVenta = ({ socio, codigoSocio, valesCargados, dolarones, sinPromo }) =>
  JSON.parse(JSON.stringify({ socio: socio ?? null, codigoSocio: codigoSocio ?? '', valesCargados: valesCargados ?? [], dolarones: String(dolarones ?? ''), sinPromo: !!sinPromo }));

/** Lo guardado de la venta en duda, ya validado; null si el ticket no trae foto (versión anterior) o no es de ese cobro. */
export function ventaRecuperada(guardado) {
  const foto = guardado?.venta;
  if (!guardado?.idVenta || guardado.cobroIncierto?.id !== guardado.idVenta || !foto || typeof foto !== 'object') return null;
  const objeto = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : null);
  return {
    socio: objeto(foto.socio),
    codigoSocio: typeof foto.codigoSocio === 'string' ? foto.codigoSocio : '',
    valesCargados: Array.isArray(foto.valesCargados) ? foto.valesCargados.filter(objeto) : [],
    dolarones: typeof foto.dolarones === 'string' ? foto.dolarones : '',
    sinPromo: foto.sinPromo === true,
  };
}

/** «Cancelar venta» (y doble Esc) pide un segundo toque si se perdería trabajo: descuento aprobado, pedido cargado o 3 piezas o más. */
export const cancelarPideConfirmar = ({ piezas, descuentoAprobado, pedido }) =>
  piezas > 0 && (!!descuentoAprobado || !!pedido || piezas >= 3);

/** «1 venta» / «2 ventas». */
export const nVentas = (n) => `${n} ${n === 1 ? 'venta' : 'ventas'}`;

/** Por qué el corte no puede seguir si algo no llegó al servidor; '' si puede. Sin red y sin cola no hay «0 ventas»: es la red. */
export function avisoCorteSinEnviar(pendientes, enLinea) {
  if (pendientes) return `Hay ${nVentas(pendientes)} sin sincronizar. Espera a tener red antes del corte.`;
  return enLinea ? '' : 'Sin red: el corte necesita conexión.';
}

/** Gasto que un cajero puede pagar del cajón sin el dueño, en centavos: el mismo tope del servidor (corte.ts). */
export const GASTO_MAXIMO_CAJERO = 10000;
/** Aviso previo en pantalla; el servidor es quien decide. */
export const gastoRequiereDueno = (tipo, importe) => tipo === 'gasto' && importe > GASTO_MAXIMO_CAJERO;

/** Dinero con sus dos decimales: «$1,234.50». */
export const pesosExactos = (centavos) => dinero(centavos);

/** Total de efectivo escrito en pesos con centavos → centavos enteros; null si está vacío, no es número o pasa de $1,000,000 (tope del servidor). */
export function centavosDeTexto(texto) {
  const t = String(texto ?? '').trim();
  if (!/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(t)) return null;
  const centavos = Math.round(Number(t) * 100);
  return centavos <= 100_000_000 ? centavos : null;
}

/** Piezas de una sola denominación a partir de las cuales se pide confirmar al contar (no bloquea). */
export const PIEZAS_IMPROBABLES = 200;
/** «¿Seguro? 250 × $5.00 = $1,250.00» para una cantidad improbable de una denominación; '' si es normal. */
export function alertaConteo(denominacion, piezas) {
  return Number.isInteger(piezas) && piezas > PIEZAS_IMPROBABLES
    ? `¿Seguro? ${piezas} × ${dinero(denominacion)} = ${dinero(piezas * denominacion)}` : '';
}

/* ---------- venta en espera (#821) ---------- */
export const CLAVE_ESPERA = 'caja-ticket-espera';

/**
 * Lo único que se guarda de un ticket que se pone en espera: qué piezas son y cuántas. No se guarda nada que solo valga ahora o que sea de una persona: ni
 * folio, ni socio, ni códigos, ni vales, ni Dolarones, ni descuento, ni efectivo, ni datos de transferencia. Del pedido solo su folio: al retomarla se vuelve a
 * pedir al servidor. `precio` sirve para avisar si cambió (se cobra el de hoy), salvo en «Sin etiqueta», donde lo escribió quien cobra.
 * No vende ni aparta existencias: es una nota de esta computadora.
 */
export function ventaEnEspera({ lineas, pedidoCargado = null, sinPromo = false, conSocio = false }, ahora = Date.now()) {
  return {
    guardado: ahora,
    piezas: totales(lineas).piezas,
    pedido: pedidoCargado?.folio ?? null,
    sinPromo: !!sinPromo,   // «ya usó la promo» es de este cliente: al retomarla no se le vuelve a dar
    conSocio: !!conSocio,   // solo para recordar que hay que buscarlo otra vez
    lineas: lineas.filter((l) => !l.dePedido).map((l) => ({
      codigo: l.codigo, nombre: l.nombre, cantidad: l.cantidad, precio: l.precio,
      ...(l.libre ? { descripcion: l.descripcion } : {}),
      ...(l.en_mano || l.del_bulto ? { confirmar: true } : {}),   // entraron con un permiso de ese momento («en la mano», bulto por recibir): se escanean otra vez
    })),
  };
}

/** La venta en espera guardada, o null si no hay o no se entiende. */
export function leerEspera(texto) {
  try {
    const e = JSON.parse(texto);
    return e && Number.isFinite(e.guardado) && Array.isArray(e.lineas) && (e.lineas.length || Number.isInteger(e.pedido)) ? e : null;
  } catch { return null; }
}

/**
 * Qué regresa al ticket, revisado contra el catálogo de AHORA: `entran` ({ pieza, cantidad }, listas para agregarYMarcar, al precio de hoy), `fuera` (nombres de
 * lo que hay que escanear otra vez: se vendió, caducó, no alcanza la existencia, ya no está en el catálogo o entró con un permiso de ese momento) y
 * `cambiaron` ({ nombre, precio } de lo que hoy cuesta distinto). `enTicket`: lo que ya hay en el ticket (las piezas del pedido).
 */
export function revisarEspera(espera, catalogo, precioHoy, enTicket = []) {
  const entran = [], fuera = [], cambiaron = [];
  const van = new Map();
  for (const l of enTicket) van.set(l.codigo, (van.get(l.codigo) ?? 0) + l.cantidad);
  for (const l of espera.lineas) {
    const cantidad = Number.isInteger(l.cantidad) && l.cantidad > 0 ? l.cantidad : 0;
    if (l.codigo === 'LIBRE') {
      const descripcion = descripcionLibre(l.descripcion);
      if (!descripcion || !cantidad || !Number.isInteger(l.precio) || l.precio < LIBRE_PRECIO_MIN || l.precio > LIBRE_PRECIO_MAX) { fuera.push(l.nombre || 'Sin etiqueta'); continue; }
      entran.push({ cantidad, pieza: { codigo: 'LIBRE', nombre: `Sin etiqueta: ${descripcion}`, precio: l.precio, producto_id: LIBRE_ID, descripcion, libre: true } });
      continue;
    }
    const pieza = catalogo.get(l.codigo);
    const antes = van.get(l.codigo) ?? 0;
    if (!pieza || !cantidad || l.confirmar || pieza.estado_fisico === 'caducado'
      || (!pieza.sin_inventario && avisoExistencia(pieza.nombre, pieza.stock, antes, cantidad, esGenerico(pieza.codigo)))) {
      fuera.push(pieza?.nombre || l.nombre || l.codigo);
      continue;
    }
    van.set(l.codigo, antes + cantidad);
    const precio = precioHoy(pieza);
    if (precio !== l.precio && !cambiaron.some((c) => c.codigo === pieza.codigo)) cambiaron.push({ codigo: pieza.codigo, nombre: pieza.nombre, precio });
    entran.push({ cantidad, pieza: { codigo: pieza.codigo, nombre: pieza.nombre, precio, precio_lista: pieza.precio, producto_id: pieza.id } });
  }
  return { entran, fuera, cambiaron };
}
