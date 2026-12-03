/** Compartir desde caja (#431). Los precios siempre llegan en centavos enteros. */
export const pesos = (centavos) => `$${(centavos / 100).toLocaleString('es-MX', {
  minimumFractionDigits: centavos % 100 ? 2 : 0, maximumFractionDigits: 2,
})}`;

/** Vacío es opcional; null es inválido. Acepta formato mexicano con +52. */
export function telefonoInteresado(valor) {
  if (typeof valor !== 'string' || valor.length > 24 || !/^[\d\s()+.\-]*$/.test(valor)) return null;
  let digitos = valor.replace(/\D/g, '');
  if (!valor.trim()) return '';
  if (digitos.length === 12 && digitos.startsWith('52')) digitos = digitos.slice(2);
  return /^\d{10}$/.test(digitos) ? digitos : null;
}

/** Permite pegar «quiero la ED-000123» o leer los números de la etiqueta. */
export function codigoDeRespuesta(texto) {
  // Los clientes escriben «ED-2335» sin ceros; la etiqueta dice ED-002335 (mismo relleno que caja y pedidos).
  const digitos = /\bED-(\d{1,10})\b/i.exec(texto)?.[1] ?? /^\s*(\d{1,10})\s*$/.exec(texto)?.[1];
  return digitos ? `ED-${digitos.padStart(6, '0')}` : null;
}

/**
 * #882: lo que dice el título sobre las tarjetas (solo personal). `tienda` y `categoria` son nombres; vacío = todas.
 * #924: «Llamativos» y `compartida` (solo lo que también hay en otra tienda) al final.
 * Ejemplos: «Lo nuevo en Avenida Salk», «Recomendados para Avenida Salk», «Llamativos en Soledad · también en otra tienda».
 */
export function tituloLista({ orden = 'nuevo', tienda = '', categoria = '', q = '', hoy = false, compartida = false } = {}) {
  const donde = tienda || 'todas las tiendas';
  const resto = (categoria && (orden !== 'nuevo' || q || hoy) ? ` · ${categoria}` : '') + (compartida ? ' · también en otra tienda' : '');
  if (orden === 'llamativo') return `Llamativos en ${donde}${resto}`;
  if (orden === 'recomendado') return `Recomendados para ${donde}${resto}`;
  if (q) return `Resultados de «${q}» en ${donde}${resto}`;
  if (hoy) return `Ingresadas hoy en ${donde}${resto}`;
  return `${categoria || 'Lo nuevo'} en ${donde}${resto}`;
}

const NL = '\n';
const unaLinea = (texto) => String(texto ?? '').replace(/\s+/g, ' ').trim();

const REMATES = ['🤩🤩🤩', '😍😍😍', '🔥🔥🔥', '✨✨✨'];
// Rota por pieza: dígitos del código módulo 4 (sin dígitos, el primero). Así un grupo no ve siempre el mismo y es comprobable.
const remate = (codigo) => REMATES[Number(/\d+/.exec(String(codigo))?.[0] ?? 0) % REMATES.length];

/**
 * #985: el texto que acompaña a la foto. Una pieza: frase de venta (#987; el nombre si no la tiene) con un remate de emojis, talla (si existe), precio y código;
 * quien vende lo usa para contestar por las características. Varias (1 a 10): un renglón por pieza, sin cierre.
 */
export function textoWhatsApp(piezas) {
  if (!piezas.length || piezas.length > 10) throw new Error('Selecciona de 1 a 10 piezas.');
  const frase = (p) => unaLinea(p.descripcion_venta) || unaLinea(p.nombre);   // #987: la frase de venta, o el nombre si aún no la tiene
  const talla = (p) => unaLinea(p.talla) && `Talla ${unaLinea(p.talla)}`;   // la marca no va: Isaac, 2/12
  if (piezas.length > 1) return piezas.map((p) => [p.codigo, frase(p), talla(p), pesos(p.precio)].filter(Boolean).join(' · ')).join(NL);
  const p = piezas[0];
  return [`${frase(p)} ${remate(p.codigo)}`, talla(p),
    `${pesos(p.precio)}${p.precio_lista > p.precio ? ` (antes ${pesos(p.precio_lista)})` : ''}`, p.codigo].filter(Boolean).join(NL);
}

export const enlaceApartar = (i) => '/pedidos?' + new URLSearchParams({
  codigo: i.codigo, cliente: i.cliente, telefono: i.telefono,
});

/** No promete disponibilidad si la pieza ya quedó apartada o vendida. */
export const textoSeguimiento = (i, revendedora = false) => `Hola ${i.cliente}, la ${i.nombre} ${i.codigo} `
  + (i.disponibilidad === 'Disponible' ? `sigue disponible. ${revendedora ? 'Dime y te la aparto, o' : 'Apártala con $100 por 7 días o'} te la enviamos el viernes.`
    : i.disponibilidad === 'Apartada' ? 'está apartada. Te avisamos si vuelve a estar disponible.' : 'ya se vendió. Podemos ayudarte a buscar otra pieza.');

/* ---------- Revendedoras (#579): textos y estados que no dependen del DOM ---------- */

const ZONA = 'America/Mexico_City';
const partes = (valor, opciones) => Object.fromEntries(new Intl.DateTimeFormat('es-MX', { timeZone: ZONA, hourCycle: 'h23', ...opciones })
  .formatToParts(new Date(valor)).map((p) => [p.type, p.value]));

/** «2:35 p. m.» en la hora de la tienda; a mano porque cada motor escribe distinto «p.m.». */
export function horaLegible(valor) {
  const { hour, minute } = partes(valor, { hour: 'numeric', minute: '2-digit' });
  const h = Number(hour) % 24;
  return `${h % 12 || 12}:${minute} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

/** «jueves 30 oct, 2:00 p. m.» */
export function fechaLegible(valor) {
  const { weekday, day, month } = partes(valor, { weekday: 'long', day: 'numeric', month: 'short' });
  return `${weekday} ${day} ${month.replace('.', '')}, ${horaLegible(valor)}`;
}

export const enlaceCliente = (telefono, texto) => `https://wa.me/52${telefono}?text=${encodeURIComponent(texto)}`;

/** Mensaje prellenado para el cliente al que se le apartó una pieza. `pieza`: { nombre, codigo, precio, talla? } en centavos. */
export const textoAvisoCliente = (pieza, cliente, venceEn) => `Hola ${unaLinea(cliente)}, ya te aparté ${unaLinea(pieza.nombre)}`
  + `${pieza.talla ? ` talla ${unaLinea(pieza.talla)}` : ''} (${pieza.codigo}) por ${pesos(pieza.precio)}. `
  + `La tengo apartada hasta el ${fechaLegible(venceEn)} Para pagar, escríbeme y te paso los datos de la tienda.`;

/** Bienvenida al socio recién dado de alta (#739). El mínimo de $1,000 solo se menciona si el alta trae regalo de apertura (regalo > 0 centavos). */
export const textoBienvenidaSocio = (socio) => `Hola ${unaLinea(socio.nombre)}, te damos la bienvenida a Dolarones de El Dolarón. `
  + `Tu número de socio es el ${socio.numero}. Para ver tu saldo de Dolarones, entra con tu celular a https://dolarones.eldolaron.com`
  + (socio.regalo > 0 ? ' Tu regalo de apertura se usa en compras de $1,000 MXN o más antes de descontar Dolarones.' : '');

const HORA = 3_600_000;
/** Chip de «Mis ventas»: { clase, texto }. Umbrales: más de 6 h ámbar, 6 h o menos rojo, menos de 1 h «menos de 1 h». */
export function estadoMia(pedido, ahoraMs) {
  if (pedido.estado === 'vendido') return { clase: 'ok', texto: '✓ Cobrada: la tienda ya cobró' };
  if (pedido.estado === 'vencido') return { clase: 'cerrada', texto: '✕ Se venció · la pieza volvió a la venta' };
  if (pedido.estado === 'cancelado') return { clase: 'cerrada', texto: '✕ Cancelada' };
  if (pedido.estado !== 'apartado') return { clase: 'cerrada', texto: String(pedido.estado) };
  if (pedido.saldo > 0) return { clase: 'ok', texto: `✓ La tienda ya registró su pago · Recoger antes del ${fechaLegible(pedido.vence_en)}` };
  // #609: el comprobante que ella mandó. Pendiente no se vence; rechazado trae el motivo de la tienda y puede mandar otro.
  const reporte = pedido.pago_reportado;
  if (reporte?.estado === 'pendiente') return { clase: 'aviso', texto: 'Pago enviado · la tienda lo revisa' };
  if (reporte?.estado === 'rechazado') return { clase: 'alerta', texto: `⚠ La tienda no encontró el pago${reporte.motivo ? `: ${reporte.motivo}` : ''}` };
  const resta = Date.parse(pedido.vence_en) - ahoraMs;
  if (!(resta > 0)) return { clase: 'alerta', texto: '⚠ Ya venció. En unos minutos la pieza vuelve a la venta.' };
  const horas = Math.floor(resta / HORA);
  if (horas < 1) return { clase: 'alerta', texto: '⚠ Se vence pronto · te queda menos de 1 h' };
  return resta <= 6 * HORA ? { clase: 'alerta', texto: `⚠ Se vence pronto · te quedan ${horas} h` }
    : { clase: 'aviso', texto: `⏳ Esperando pago · te quedan ${horas} h` };
}

/** Esperando pago (lo más urgente arriba), Ya pagadas y Anteriores (folio descendente). */
export function agruparMias(pedidos) {
  const porVence = (a, b) => Date.parse(a.vence_en) - Date.parse(b.vence_en);
  const porFolio = (a, b) => b.folio - a.folio;
  const apartados = pedidos.filter((p) => p.estado === 'apartado');
  return {
    esperando: apartados.filter((p) => !(p.saldo > 0)).sort(porVence),
    pagadas: [...apartados.filter((p) => p.saldo > 0).sort(porVence), ...pedidos.filter((p) => p.estado === 'vendido').sort(porFolio)],
    anteriores: pedidos.filter((p) => p.estado !== 'apartado' && p.estado !== 'vendido').sort(porFolio),
  };
}

/**
 * Ganancia de la revendedora (#997, Isaac 3/12/2026): escalones sobre lo que la tienda le cobró en el mes calendario, sin envío.
 * Cada porcentaje aplica solo a la parte que cae en su tramo. `hasta` en centavos. Única definición: /vender, el manual y el tablero.
 */
export const ESCALONES = [{ hasta: 5_000_000, pct: 7 }, { hasta: 15_000_000, pct: 9 }, { hasta: 30_000_000, pct: 11 }, { hasta: Infinity, pct: 13 }];

/** Los tramos que alcanza un acumulado mensual (centavos): [{ pct, base }], `base` = lo vendido dentro de ese escalón. */
export function tramosMes(acumulado) {
  const tramos = [];
  let desde = 0;
  for (const { hasta, pct } of ESCALONES) {
    if (!(acumulado > desde)) break;
    tramos.push({ pct, base: Math.min(acumulado, hasta) - desde });
    desde = hasta;
  }
  return tramos;
}

/** Ganancia (centavos) de un acumulado mensual. Se redondea una sola vez: la ganancia de cada venta es la diferencia entre dos acumulados y todas suman el total. */
export const comisionMes = (acumulado) => Math.round(tramosMes(acumulado).reduce((suma, t) => suma + t.base * t.pct, 0) / 100);

/** En qué escalón va: `pct` es lo que gana la siguiente venta; `falta` (centavos) para el escalón `siguiente` (null en el más alto). */
export function escalonDe(acumulado) {
  const i = ESCALONES.findIndex((e) => acumulado < e.hasta);
  const siguiente = ESCALONES[i + 1];
  return { pct: ESCALONES[i].pct, siguiente: siguiente?.pct ?? null, falta: siguiente ? ESCALONES[i].hasta - acumulado : 0 };
}

/** Renglón de «Mis ventas»: en qué escalón va y cuánto le falta para el siguiente. */
export function textoEscalon(cobradoMes) {
  const e = escalonDe(cobradoMes);
  return e.siguiente ? `Ahora ganas ${e.pct} % de cada venta. Te faltan ${pesos(e.falta)} para ganar ${e.siguiente} %.`
    : `Ahora ganas ${e.pct} % de cada venta: el escalón más alto.`;
}

// La hora de la tienda es UTC-6 fijo, como en el servidor (tablero-comun.ts).
const MX = -6 * 3_600_000, DIA = 86_400_000;
const mesTienda = (ms) => new Date(ms + MX).toISOString().slice(0, 7);
/** Las 00:00 del día 1 (hora de la tienda) del mes de `ms`, en ISO. */
export const inicioMesTienda = (ms) => new Date(Date.parse(`${mesTienda(ms)}-01T00:00:00Z`) - MX).toISOString();

/**
 * `cobros`: lo que la tienda ya le cobró, [{ folio, cobrado_en (ISO), subtotal (centavos, sin envío) }]. Deben venir todos los de cada mes que toque.
 * Cada venta cuenta en el mes de su cobro y gana comisionMes(acumulado con ella) − comisionMes(acumulado antes).
 * Devuelve { mes, semana, porFolio }: lo cobrado en el mes en curso, la ganancia de la semana (lunes 00:00 a domingo 23:59; se paga
 * el lunes siguiente; si cruza de mes suma los dos tramos) y la ganancia de cada venta por folio.
 */
export function gananciasDe(cobros, ahoraMs) {
  const local = ahoraMs + MX;
  const lunes = local - (local % DIA) - ((new Date(local).getUTCDay() + 6) % 7) * DIA - MX;
  const acumulado = new Map(), porFolio = new Map();
  let semana = 0;
  const enOrden = cobros.map((c) => ({ ...c, t: Date.parse(c.cobrado_en) })).filter((c) => Number.isFinite(c.t)).sort((a, b) => a.t - b.t || a.folio - b.folio);
  for (const c of enOrden) {
    const mes = mesTienda(c.t), antes = acumulado.get(mes) ?? 0;
    acumulado.set(mes, antes + c.subtotal);
    const gana = comisionMes(antes + c.subtotal) - comisionMes(antes);
    porFolio.set(c.folio, gana);
    if (c.t >= lunes && c.t < lunes + 7 * DIA) semana += gana;
  }
  return { mes: acumulado.get(mesTienda(ahoraMs)) ?? 0, semana, porFolio };
}

/** Parte el nombre en hasta `lineasMax` líneas que caben en `anchoMax`; recorta con «…». `ctx`: cualquier objeto con measureText. */
export function partirNombre(ctx, texto, anchoMax, lineasMax) {
  const cabe = (t) => ctx.measureText(t).width <= anchoMax;
  const recortar = (t) => {
    if (cabe(t)) return t;
    let corto = t;
    while (corto && !cabe(`${corto}…`)) corto = corto.slice(0, -1);
    return `${corto.trimEnd()}…`;
  };
  let resto = unaLinea(texto);
  const lineas = [];
  while (resto && lineas.length < lineasMax) {
    if (lineas.length === lineasMax - 1 || cabe(resto)) { lineas.push(recortar(resto)); break; }
    let corte = resto.length;
    while (corte > 1 && !cabe(resto.slice(0, corte))) corte--;
    const espacio = resto.lastIndexOf(' ', corte);
    const fin = espacio > 0 ? espacio : corte;
    lineas.push(resto.slice(0, fin).trimEnd());
    resto = resto.slice(fin).trimStart();
  }
  return lineas;
}

function cargarImagen(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No cargó una foto. Toca «Actualizar» y vuelve a intentar.'));
    img.src = src;
  });
}

/**
 * Se prepara antes del toque final: iPhone necesita el gesto para navigator.share.
 * #985: la foto completa con su propia proporción (hasta 1080 × 1920), el precio (#989: grande, en pastilla amarilla) arriba a la izquierda,
 * el código chico abajo a la izquierda y el logo chico abajo a la derecha. El nombre, la talla y el precio anterior van en el texto.
 */
export async function crearTarjeta(pieza) {
  // #991: con el acceso por SMS (vender-sms.js) la foto pide token y se baja como blob local; con Access, la ruta tal cual.
  const [foto, logo] = await Promise.all([cargarImagen(globalThis.fotoSms ? await globalThis.fotoSms(pieza.foto) : pieza.foto), cargarImagen('/el-dolaron-logo.png')]);
  const escala = Math.min(1080 / foto.naturalWidth, 1920 / foto.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(foto.naturalWidth * escala);
  canvas.height = Math.round(foto.naturalHeight * escala);
  const { width: W, height: H } = canvas;
  const u = W / 1080;   // las medidas de abajo son para 1080 de ancho
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';   // los recortes traen transparencia y el JPEG no
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(foto, 0, 0, W, H);
  const pastilla = (x, y, ancho, alto, radio, relleno, borde = 0) => {
    ctx.fillStyle = relleno;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, ancho, alto, radio); else ctx.rect(x, y, ancho, alto);
    ctx.fill();
    ctx.shadowColor = 'transparent';   // la sombra es solo del relleno: ni borde ni texto la heredan
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    if (borde) { ctx.strokeStyle = '#fff'; ctx.lineWidth = borde; ctx.stroke(); }
  };
  ctx.textBaseline = 'middle';
  // #989: precio grande en pastilla amarilla de la marca con borde blanco y sombra marcada, legible de lejos sobre fotos claras y oscuras.
  const precio = pesos(pieza.precio);
  const margen = 36 * u, relleno = 36 * u;
  const medir = (letra) => { ctx.font = `900 ${letra}px system-ui, sans-serif`; return ctx.measureText(precio).width; };
  let letra = 136 * u, anchoPrecio = medir(letra);
  const disponible = W - 2 * (margen + relleno);
  if (anchoPrecio > disponible) { letra *= disponible / anchoPrecio; anchoPrecio = medir(letra); }   // se achica la letra, no se comprime
  const alto = 1.45 * letra;
  ctx.shadowColor = 'rgba(0,0,0,.35)';
  ctx.shadowBlur = 24 * u;
  ctx.shadowOffsetY = 6 * u;
  pastilla(margen, margen, anchoPrecio + 2 * relleno, alto, 0.3 * alto, '#FFD447', 8 * u);
  ctx.fillStyle = '#16366B';
  ctx.fillText(precio, margen + relleno, margen + alto / 2);
  // Código: lo que el cliente contesta.
  ctx.font = `700 ${30 * u}px system-ui, sans-serif`;
  const anchoCodigo = Math.min(ctx.measureText(pieza.codigo).width, 330 * u);
  pastilla(36 * u, H - 36 * u - 50 * u, anchoCodigo + 28 * u, 50 * u, 14 * u, 'rgba(255,255,255,.85)');
  ctx.fillStyle = '#000';
  ctx.fillText(pieza.codigo, 50 * u, H - 36 * u - 25 * u, anchoCodigo);
  // El logo ya trae su contorno blanco: va directo sobre la foto, sin cuadro.
  const anchoLogo = 200 * u, altoLogo = anchoLogo * logo.naturalHeight / logo.naturalWidth;
  ctx.drawImage(logo, W - 28 * u - anchoLogo, H - 28 * u - altoLogo, anchoLogo, altoLogo);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('No se pudo preparar la tarjeta. Intenta otra vez.');
  return new File([blob], `${pieza.codigo}.jpg`, { type: 'image/jpeg' });
}

/** Copia ANTES del envío: WhatsApp en iPhone a veces omite el texto junto a archivos. */
export async function compartirTarjetas(files, texto) {
  if (!files.length || files.length > 10) throw new Error('Comparte de 1 a 10 tarjetas.');
  let copiado = false;
  try { await navigator.clipboard.writeText(texto); copiado = true; } catch { /* el texto queda visible para copiar a mano */ }
  if (navigator.canShare?.({ files }) && navigator.share) {
    try {
      await navigator.share({ files, text: texto });
      return { compartida: true, copiado };
    } catch (error) {
      if (error.name === 'AbortError') return { compartida: false, copiado };
      throw new Error('No se pudo abrir WhatsApp. Abre “¿No se abrió WhatsApp?” abajo.');
    }
  }
  descargarTarjetas(files, texto);
  return { compartida: true, copiado, descarga: true };
}

export function descargarTarjetas(files, texto) {
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
}
