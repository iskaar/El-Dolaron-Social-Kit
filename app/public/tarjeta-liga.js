/**
 * Generador de tarjetas compartibles (PNG 1080x1350, formato 4:5 para WhatsApp) (#1038, #1040, #1057):
 *  - vista 'sucursales': liga exclusiva de las 3 sucursales (escudos, base sin bono con llenado de BONO, metas con bono y bolsa acumulada/objetivo; sin cifras de venta ni revendedoras).
 *  - vista 'revendedoras': tarjeta aparte para el grupo de revendedoras (podio, escalones mensuales y porcentajes; cero pesos).
 * Las funciones de formato (`rangoCorto`, `resumenSucursal`, `mensajeWhatsApp`) son puras (sin DOM) y se prueban en `src/tarjeta-liga.test.ts`.
 */
import { TEMAS_TIENDA, escudoDataUrl } from './escudos-sucursales.js';

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const ESCALONES_PCT = [7, 9, 11, 13];
const pesosBolsa = (centavos) => `$${Math.floor((Number(centavos) || 0) / 100).toLocaleString('es-MX')}`;
export const ANCHO_TARJETA = 1080;
export const ALTO_TARJETA = 1350;

/** «2026-12-07», «2026-12-13» -> «Del 7 al 13 dic» (o «Del 30 nov al 6 dic» si cambia el mes). */
export function rangoCorto(lunes, domingo) {
  const [, m1, d1] = String(lunes).split('-').map(Number);
  const [, m2, d2] = String(domingo).split('-').map(Number);
  if (!m1 || !m2) return `${lunes} – ${domingo}`;
  return m1 === m2
    ? `Del ${d1} al ${d2} ${MESES[m2 - 1]}`
    : `Del ${d1} ${MESES[m1 - 1]} al ${d2} ${MESES[m2 - 1]}`;
}

/** Etiqueta corta de la meta activa de una sucursal. */
export function etiquetaMetaVisible(s) {
  if (!s.tiene_meta) return 'sin meta';
  const totalBono = s.total_bono ?? Math.max(0, (s.total_metas ?? 0) - 1);
  if (s.en_base || s.actual?.es_base || s.actual?.n === 0) return 'de la base';
  if (!s.actual) return totalBono === 0 ? 'de la base' : 'de La grande';
  if (totalBono > 1 && s.actual.n === totalBono) return 'de La grande';
  return `de Meta ${s.actual.n}`;
}

/** Textos e insignia de estado para una sucursal. */
export function resumenSucursal(s, modo) {
  if (!s.tiene_meta) {
    return { titularPct: '—', subEtiqueta: 'Sin meta semanal', insignia: 'Sin meta configurada', tono: 'apagado' };
  }
  const subEtiqueta = etiquetaMetaVisible(s);
  const totalBono = s.total_bono ?? Math.max(0, (s.total_metas ?? 0) - 1);
  const logradasBono = s.logradas_bono ?? Math.max(0, (s.logradas ?? 0) - 1);
  const bolsa = Number(s.bolsa) || 0;
  const enBase = s.en_base ?? Boolean(s.actual?.es_base || s.actual?.n === 0 || (s.logradas ?? 0) === 0);

  if (s.logradas >= s.total_metas && s.total_metas > 0) {
    return {
      titularPct: totalBono === 0 && bolsa > 0 ? pesosBolsa(bolsa) : `${s.pct_visible} %`,
      subEtiqueta: totalBono === 0 && bolsa > 0 ? 'bolsa acum.' : subEtiqueta,
      insignia: totalBono === 0
        ? (bolsa > 0 ? `★ BONO activo · ${pesosBolsa(bolsa)}` : '★ ¡Base cubierta!')
        : (bolsa > 0 ? `★ ¡Todas! Bolsa ${pesosBolsa(bolsa)}` : `★ ¡${totalBono} de ${totalBono} metas!`),
      tono: 'oro',
    };
  }
  if (!enBase && s.actual) {
    return {
      titularPct: `${s.actual.pct} %`,
      subEtiqueta,
      insignia: bolsa > 0
        ? `★ Bolsa ${pesosBolsa(bolsa)} · ${logradasBono}/${totalBono} metas`
        : `★ Bono activo · ${logradasBono}/${totalBono} metas`,
      tono: 'verde',
    };
  }
  if (s.record) {
    return { titularPct: `${s.pct_meta1} %`, subEtiqueta, insignia: '★ Semana récord', tono: 'oro' };
  }
  if (modo === 'en_vivo') {
    if (s.por_delante) return { titularPct: `${s.pct_meta1} %`, subEtiqueta, insignia: 'Sin bono aún · ▲ En ritmo', tono: 'azul' };
    return {
      titularPct: `${s.pct_meta1} %`,
      subEtiqueta,
      insignia: s.tuvo_ventas ? 'Sin bono aún · faltan días' : 'Arrancando la base',
      tono: 'neutro',
    };
  }
  return { titularPct: `${s.pct_meta1} %`, subEtiqueta, insignia: `Sin bono · cerró al ${s.pct_meta1} %`, tono: 'neutro' };
}

/** Iniciales de un nombre para el medallón de revendedoras (hasta 2 letras). */
function inicialesDe(nombre) {
  const partes = String(nombre ?? '').trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return '★';
  return (partes.length === 1 ? partes[0].slice(0, 2) : `${partes[0][0]}${partes[1][0]}`).toUpperCase();
}

/** Texto listo para pegar en WhatsApp junto con la imagen (cero pesos). `vista`: 'sucursales' | 'revendedoras'. */
export function mensajeWhatsApp(d, vista = 'sucursales') {
  const medallas = { 1: '🥇', 2: '🥈', 3: '🥉' };
  const rango = rangoCorto(d.lunes, d.domingo);
  const enVivo = d.modo === 'en_vivo';

  if (vista === 'revendedoras') {
    const lista = d.revendedoras ?? (d.revendedora ? [d.revendedora] : []);
    const lideres = d.lideres_revendedoras ?? (lista.length ? [lista[0].nombre] : []);
    const encabezados = enVivo
      ? [`⭐ *LIGA DE REVENDEDORAS — CORTE EN VIVO* (Día ${d.dia} de 7)`, `📅 ${rango} · Escalones y porcentajes`]
      : [`🏆 *REVENDEDORAS DESTACADAS — EL DOLARÓN*`, `📅 ${rango}`];
    const felicitacion = !lideres.length
      ? (enVivo ? '🚀 Arranca la semana: ¡a estrenar el marcador de revendedoras!' : '💪 Semana cerrada: ¡vamos con todo por la siguiente!')
      : lideres.length > 1
        ? (enVivo ? `🤝 ¡Empate en el 1.er lugar entre *${lideres.join(' y ')}*!` : `🎉 ¡Empate en la cima! Felicidades a *${lideres.join(' y ')}*`)
        : (enVivo ? `👑 *${lideres[0]}* va a la cabeza esta semana.` : `🎉 ¡Felicidades a *${lideres[0]}*, revendedora destacada de la semana!`);
    const filas = lista.map((r) => {
      const icono = medallas[r.posicion] ?? '▪️';
      const avance = r.siguiente_pct
        ? `escalón ${r.escalon_pct} % (${r.avance_pct} % rumbo al ${r.siguiente_pct} %)`
        : `¡escalón máximo ${r.escalon_pct} %!`;
      const parte = r.participacion_pct !== null ? ` · ${r.participacion_pct} % de la semana` : '';
      return `${icono} *${r.nombre}*: ${avance}${parte}`;
    });
    return [...encabezados, '', felicitacion, ...(filas.length ? ['', ...filas] : [])].join('\n');
  }

  // Vista sucursales (por omisión): exclusiva de las 3 tiendas, sin revendedoras.
  const encabezados = enVivo
    ? [`🔥 *LIGA DE SUCURSALES — CORTE EN VIVO* (Día ${d.dia} de 7)`, `📅 ${rango} · Ritmo esperado hoy: ${d.ritmo_pct} %`]
    : [`🏆 *RESULTADOS DE LA SEMANA — EL DOLARÓN*`, `📅 ${rango}`];

  const lideresNombres = (d.lideres ?? []).map((t) => d.sucursales.find((s) => s.tienda === t)?.nombre).filter(Boolean);
  const felicitacion = !lideresNombres.length
    ? (enVivo ? '🚀 Arranca la semana: ¡vamos con todo por las metas!' : '💪 Semana cerrada: ¡a darle con todo la que sigue!')
    : lideresNombres.length > 1
      ? (enVivo ? `🤝 ¡Empate en la cima entre *${lideresNombres.join(' y ')}*!` : `🎉 ¡Empate en el 1.er lugar! Felicidades a *${lideresNombres.join(' y ')}*`)
      : (enVivo ? `👑 *${lideresNombres[0]}* va a la cabeza. ¡Todavía hay días para remontar!` : `🎉 ¡Felicidades a *${lideresNombres[0]}*, 1.er lugar de la semana!`);

  let hayBolsa = false;
  const filas = d.sucursales.map((s) => {
    const r = resumenSucursal(s, d.modo);
    const icono = s.tiene_meta && s.tuvo_ventas ? (medallas[s.posicion] ?? '▪️') : '▪️';
    if (!s.tiene_meta) return `${icono} *${s.nombre}*: sin meta semanal`;
    const enBase = s.en_base ?? Boolean(s.actual?.es_base || s.actual?.n === 0 || (s.logradas ?? 0) === 0);
    const bolsa = Number(s.bolsa) || 0;
    const totalBono = s.total_bono ?? Math.max(0, (s.total_metas ?? 0) - 1);
    const logradasBono = s.logradas_bono ?? Math.max(0, (s.logradas ?? 0) - 1);
    if (enBase) {
      const prox = Number(s.bono_siguiente) || 0;
      if (prox > 0) hayBolsa = true;
      const detalleProx = prox > 0 ? ` · al llenar BONO arranca Meta 1 (bolsa total ${pesosBolsa(prox)})` : '';
      return `${icono} *${s.nombre}*: ${s.pct_meta1} % de la base (sin bono aún${detalleProx})`;
    }
    if (!s.actual) {
      if (bolsa > 0) hayBolsa = true;
      const acum = bolsa > 0 ? ` · bolsa acumulada ${pesosBolsa(bolsa)}` : '';
      return `${icono} *${s.nombre}*: ${totalBono > 0 ? '¡todas las metas logradas!' : '¡BONO activado!'}${acum}`;
    }
    const obj = Number(s.actual.bono) || 0;
    if (bolsa > 0 || obj > 0) hayBolsa = true;
    const acum = obj > 0
      ? ` · bolsa acumulada ${pesosBolsa(bolsa)} de ${pesosBolsa(obj)}`
      : bolsa > 0 ? ` · bolsa acumulada ${pesosBolsa(bolsa)}` : '';
    const detalleMetas = totalBono > 0 ? ` (${logradasBono}/${totalBono} metas con bono)` : '';
    return `${icono} *${s.nombre}*: ${r.titularPct} ${r.subEtiqueta}${acum}${detalleMetas}`;
  });

  const pie = hayBolsa
    ? ['', '_La meta base no genera bono. Las cantidades son la bolsa total acumulada al llegar a cada meta (no se suman entre metas) y se reparten por días trabajados._']
    : [];
  return [...encabezados, '', felicitacion, '', ...filas, ...pie].join('\n');
}

/* ---------- renderizado en Canvas (solo navegador) ---------- */

function cargarImagen(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

let fuentesCargadas = null;
async function asegurarFuentes() {
  if (typeof FontFace === 'undefined' || !document?.fonts) return;
  if (!fuentesCargadas) {
    fuentesCargadas = Promise.all([
      new FontFace('Anton', 'url("/fuentes/anton-400.woff2") format("woff2")', { weight: '400' }).load().then((f) => document.fonts.add(f)),
      new FontFace('Fraunces', 'url("/fuentes/fraunces-normal.woff2") format("woff2")', { weight: '700 900' }).load().then((f) => document.fonts.add(f)),
      new FontFace('Archivo', 'url("/fuentes/archivo-variable.woff2") format("woff2")', { weight: '400 900' }).load().then((f) => document.fonts.add(f)),
    ]).catch(() => { /* si alguna falla, usa fallback del sistema */ });
  }
  await fuentesCargadas;
}

function rectRedondeado(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function tarjetaConSombra(ctx, x, y, w, h, r, { relleno = '#FFFFFF', borde = '#16366B', grosor = 3, sombra = '#16366B', dx = 5, dy = 5 } = {}) {
  if (sombra) {
    rectRedondeado(ctx, x + dx, y + dy, w, h, r);
    ctx.fillStyle = sombra;
    ctx.fill();
  }
  rectRedondeado(ctx, x, y, w, h, r);
  ctx.fillStyle = relleno;
  ctx.fill();
  if (grosor > 0) {
    ctx.lineWidth = grosor;
    ctx.strokeStyle = borde;
    ctx.stroke();
  }
}

function truncarTexto(ctx, texto, maxAncho) {
  if (ctx.measureText(texto).width <= maxAncho) return texto;
  let t = texto;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxAncho) t = t.slice(0, -1);
  return `${t}…`;
}

function dibujarPastilla(ctx, x, y, texto, { fondo, color, borde, fuente = '800 16px Archivo, sans-serif', padX = 14, alto = 30, alineacion = 'left' }) {
  ctx.save();
  ctx.font = fuente;
  const ancho = Math.ceil(ctx.measureText(texto).width) + padX * 2;
  const x0 = alineacion === 'right' ? x - ancho : x;
  rectRedondeado(ctx, x0, y, ancho, alto, alto / 2);
  ctx.fillStyle = fondo;
  ctx.fill();
  if (borde) { ctx.lineWidth = 2; ctx.strokeStyle = borde; ctx.stroke(); }
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(texto, x0 + ancho / 2, y + alto / 2 + 1);
  ctx.restore();
  return ancho;
}

const ESTILO_TONO = {
  oro: { fondo: '#FFF3C2', color: '#7A4D00', borde: '#E6AE00' },
  verde: { fondo: '#DCFCE7', color: '#0E5A26', borde: '#158A60' },
  azul: { fondo: '#DCEAFE', color: '#16366B', borde: '#2A78D6' },
  neutro: { fondo: '#EEF2F8', color: '#3D5382', borde: '#B9C7DE' },
  apagado: { fondo: '#F1F4F8', color: '#64748B', borde: '#CBD5E1' },
};

const MEDALLA_COLOR = {
  1: { fondo: '#FFD447', borde: '#B58100', texto: '#16366B' },
  2: { fondo: '#E2E8F0', borde: '#64748B', texto: '#1E293B' },
  3: { fondo: '#F2B880', borde: '#9A5114', texto: '#4A2506' },
};

function dibujarEstrella(ctx, cx, cy, radioExt, radioInt, relleno, borde) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? radioExt : radioInt;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = relleno;
  ctx.fill();
  if (borde) { ctx.lineWidth = 2; ctx.strokeStyle = borde; ctx.stroke(); }
}

function pintarFondoYCabecera(ctx, { logoImg, enVivo, dia, titulo, subtitulo }) {
  // Fondo suave mist con textura sutil de puntos
  ctx.fillStyle = '#F2F5FA';
  ctx.fillRect(0, 0, ANCHO_TARJETA, ALTO_TARJETA);
  ctx.fillStyle = 'rgba(22, 54, 107, 0.04)';
  for (let gx = 24; gx < ANCHO_TARJETA; gx += 36) {
    for (let gy = 250; gy < ALTO_TARJETA; gy += 36) {
      ctx.beginPath();
      ctx.arc(gx, gy, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Cabecera azul marino estilo liga
  const gradCab = ctx.createLinearGradient(0, 0, ANCHO_TARJETA, 224);
  gradCab.addColorStop(0, '#102952');
  gradCab.addColorStop(0.55, '#16366B');
  gradCab.addColorStop(1, '#1E488C');
  ctx.fillStyle = gradCab;
  ctx.fillRect(0, 0, ANCHO_TARJETA, 220);

  // Franjas diagonales sutiles de estadio
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, ANCHO_TARJETA, 220);
  ctx.clip();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
  for (let i = -200; i < ANCHO_TARJETA + 200; i += 96) {
    ctx.beginPath();
    ctx.moveTo(i, 0); ctx.lineTo(i + 44, 0); ctx.lineTo(i - 36, 220); ctx.lineTo(i - 80, 220);
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();

  // Cintillo de marca (rojo + amarillo)
  ctx.fillStyle = '#D72B32';
  ctx.fillRect(0, 220, ANCHO_TARJETA, 9);
  ctx.fillStyle = '#FFD447';
  ctx.fillRect(0, 229, ANCHO_TARJETA, 5);

  if (logoImg) {
    const lh = 56;
    const lw = Math.round((logoImg.naturalWidth / logoImg.naturalHeight) * lh);
    ctx.drawImage(logoImg, 52, 28, lw, lh);
  } else {
    ctx.fillStyle = '#FFD447';
    ctx.font = '900 32px Fraunces, Georgia, serif';
    ctx.fillText('EL DOLARÓN', 52, 66);
  }

  dibujarPastilla(
    ctx,
    ANCHO_TARJETA - 52,
    36,
    enVivo ? `● CORTE EN VIVO · DÍA ${dia} DE 7` : '★ CIERRE SEMANAL',
    {
      fondo: enVivo ? '#D72B32' : '#FFD447',
      color: enVivo ? '#FFFFFF' : '#16366B',
      borde: enVivo ? '#FFD447' : '#FFFFFF',
      fuente: '800 17px Archivo, sans-serif',
      padX: 18,
      alto: 38,
      alineacion: 'right',
    },
  );

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '900 50px Fraunces, Georgia, serif';
  ctx.fillText(titulo, 52, 148);

  ctx.fillStyle = '#FFD447';
  ctx.font = '700 22px Archivo, sans-serif';
  ctx.fillText(subtitulo, 52, 192);
}

function pintarPie(ctx, izquierda, derecha) {
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#3D5382';
  ctx.font = '800 17px Archivo, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(izquierda, 52, 1308);
  ctx.textAlign = 'right';
  ctx.font = '700 16px Archivo, sans-serif';
  ctx.fillText(derecha, ANCHO_TARJETA - 52, 1308);
}

function dibujarPalabraBono(ctx, x, y, w, h, pct, activo) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  rectRedondeado(ctx, x, y, w, h, Math.min(12, h / 2));
  ctx.fillStyle = '#102952';
  ctx.fill();
  ctx.lineWidth = activo ? 2.5 : 1.5;
  ctx.strokeStyle = activo ? '#FFD447' : '#3D5382';
  ctx.stroke();

  const fontSize = Math.round(h * 0.72);
  const cx = x + w / 2;
  const cy = y + h / 2 + Math.round(fontSize * 0.06);
  ctx.save();
  ctx.font = `400 ${fontSize}px Anton, Impact, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fillText('BONO', cx, cy);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.strokeText('BONO', cx, cy);

  if (p > 0) {
    const top = y + (h - fontSize) / 2;
    const fillH = (fontSize * p) / 100;
    ctx.beginPath();
    ctx.rect(x, top + (fontSize - fillH), w, fillH + h);
    ctx.clip();
    ctx.fillStyle = '#FFD447';
    ctx.fillText('BONO', cx, cy);
  }
  ctx.restore();
}

/** Tarjeta 4:5 exclusiva de las 3 sucursales (sin sección de revendedoras). */
function dibujarSucursales(ctx, datos, { logoImg, escudos }) {
  const enVivo = datos.modo === 'en_vivo';
  const rango = rangoCorto(datos.lunes, datos.domingo);

  pintarFondoYCabecera(ctx, {
    logoImg,
    enVivo,
    dia: datos.dia,
    titulo: enVivo ? 'LIGA DE SUCURSALES' : 'RESULTADOS DE LA SEMANA',
    subtitulo: enVivo
      ? `${rango}  ·  Ritmo esperado hoy: ${datos.ritmo_pct} %  ·  Metas y bolsa de bono`
      : `${rango}  ·  Metas semanales y bolsa de bono`,
  });

  // Banner principal de felicitación / líder (y = 262..438, h = 176)
  const lideres = (datos.lideres ?? []).map((t) => datos.sucursales.find((s) => s.tienda === t)).filter(Boolean);
  tarjetaConSombra(ctx, 52, 262, 976, 176, 20, {
    relleno: '#FFD447',
    borde: '#16366B',
    grosor: 3.5,
    sombra: '#16366B',
    dx: 6,
    dy: 6,
  });

  let textoBannerX = 224;
  if (lideres.length === 1) {
    const img = escudos[lideres[0].tienda];
    if (img) ctx.drawImage(img, 78, 276, 128, 142);
  } else if (lideres.length > 1) {
    textoBannerX = 278;
    lideres.slice(0, 2).forEach((l, idx) => {
      const img = escudos[l.tienda];
      if (img) ctx.drawImage(img, 74 + idx * 76, 282, 114, 127);
    });
  } else {
    textoBannerX = 198;
    ctx.beginPath();
    ctx.arc(126, 350, 48, 0, Math.PI * 2);
    ctx.fillStyle = '#16366B';
    ctx.fill();
    dibujarEstrella(ctx, 126, 350, 28, 13, '#FFD447');
  }

  const kickerBanner = !lideres.length
    ? (enVivo ? '🚀 ARRANCA LA SEMANA' : '💪 SEMANA CERRADA')
    : lideres.length > 1
      ? (enVivo ? '🔥 EMPATE EN LA CIMA' : '🏆 ¡EMPATE EN EL 1.ER LUGAR!')
      : (enVivo ? '🔥 VA AL FRENTE ESTA SEMANA' : '🏆 ¡CAMPEÓN DE LA SEMANA!');

  dibujarPastilla(ctx, textoBannerX, 284, kickerBanner, {
    fondo: '#16366B',
    color: '#FFD447',
    fuente: '800 15.5px Archivo, sans-serif',
    padX: 15,
    alto: 32,
  });

  const titularBanner = !lideres.length
    ? (enVivo ? '¡A estrenar el marcador!' : '¡Nueva semana, nuevas metas!')
    : lideres.length > 1
      ? (enVivo ? `${lideres.map((l) => l.nombre).join(' y ')} empatan` : `¡Felicidades, ${lideres.map((l) => l.nombre).join(' y ')}!`)
      : (enVivo ? `${lideres[0].nombre} lidera la tabla` : `¡Felicidades, ${lideres[0].nombre}!`);

  ctx.fillStyle = '#16366B';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '900 41px Fraunces, Georgia, serif';
  ctx.fillText(truncarTexto(ctx, titularBanner, 996 - textoBannerX), textoBannerX, 368);

  let apoyoBanner = 'Primero llena BONO (base sin bono); al cruzarlo arranca la bolsa semanal.';
  if (lideres.length === 1) {
    const l = lideres[0];
    const r = resumenSucursal(l, datos.modo);
    const totalBono = l.total_bono ?? Math.max(0, (l.total_metas ?? 0) - 1);
    const logradasBono = l.logradas_bono ?? Math.max(0, (l.logradas ?? 0) - 1);
    apoyoBanner = !l.en_base && l.logradas > 0
      ? `${l.bolsa > 0 ? `Bolsa acumulada: ${pesosBolsa(l.bolsa)}  ·  ` : ''}${totalBono > 0 ? `${logradasBono}/${totalBono} metas con bono` : '¡BONO activo!'}`
      : enVivo
        ? `${r.titularPct} ${r.subEtiqueta} (sin bono aún)  ·  ¡A llenar BONO!`
        : `1.er lugar de la semana con ${r.titularPct} ${r.subEtiqueta}`;
  } else if (lideres.length > 1) {
    const l = lideres[0];
    const r = resumenSucursal(l, datos.modo);
    apoyoBanner = `Ambas con ${r.titularPct} ${r.subEtiqueta}${!l.en_base && l.bolsa > 0 ? ` · bolsa ${pesosBolsa(l.bolsa)}` : ''}`;
  }
  ctx.fillStyle = '#102952';
  ctx.font = '700 21px Archivo, sans-serif';
  ctx.fillText(truncarTexto(ctx, apoyoBanner, 996 - textoBannerX), textoBannerX, 408);

  // 3 tarjetas amplias de sucursal (y = 468..1224; h = 232, gap = 26)
  const tarjetaAlto = 232;
  const tarjetaGap = 26;
  datos.sucursales.forEach((s, idx) => {
    const y0 = 468 + idx * (tarjetaAlto + tarjetaGap);
    const tema = TEMAS_TIENDA[s.tienda] ?? TEMAS_TIENDA.soledad;
    const res = resumenSucursal(s, datos.modo);
    const esLider = datos.lideres?.includes(s.tienda);

    tarjetaConSombra(ctx, 52, y0, 976, tarjetaAlto, 20, {
      relleno: '#FFFFFF',
      borde: esLider ? '#16366B' : '#264478',
      grosor: esLider ? 3.5 : 2.5,
      sombra: esLider ? '#16366B' : '#B9C7DE',
      dx: 6,
      dy: 6,
    });

    // Barra vertical de identidad de la sucursal
    ctx.save();
    rectRedondeado(ctx, 52, y0, 976, tarjetaAlto, 20);
    ctx.clip();
    ctx.fillStyle = tema.acento;
    ctx.fillRect(52, y0, 14, tarjetaAlto);
    ctx.restore();

    // Medalla de posición
    const med = s.tiene_meta && s.tuvo_ventas ? (MEDALLA_COLOR[s.posicion] ?? MEDALLA_COLOR[3]) : { fondo: '#EEF2F8', borde: '#B9C7DE', texto: '#64748B' };
    ctx.beginPath();
    ctx.arc(100, y0 + tarjetaAlto / 2, 27, 0, Math.PI * 2);
    ctx.fillStyle = med.fondo;
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = med.borde;
    ctx.stroke();
    ctx.fillStyle = med.texto;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 24px Archivo, sans-serif';
    ctx.fillText(s.tiene_meta && s.tuvo_ventas ? `${s.posicion}°` : '—', 100, y0 + tarjetaAlto / 2 + 1);

    // Escudo deportivo SVG de la sucursal (grande y nítido)
    const imgEscudo = escudos[s.tienda];
    if (imgEscudo) ctx.drawImage(imgEscudo, 138, y0 + 38, 138, 154);

    // Bloque central: nombre + insignia + 5 hitos de meta + barra de avance
    const cx = 294;
    const cw = 486;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#16366B';
    ctx.font = '900 33px Archivo, sans-serif';
    ctx.fillText(s.nombre, cx, y0 + 56);
    const anchoNombre = ctx.measureText(s.nombre).width;

    const estiloTono = ESTILO_TONO[res.tono] ?? ESTILO_TONO.neutro;
    dibujarPastilla(ctx, Math.min(cx + anchoNombre + 14, cx + cw - 195), y0 + 28, res.insignia, {
      ...estiloTono,
      fuente: '800 14.5px Archivo, sans-serif',
      padX: 12,
      alto: 32,
    });

    // Hitos de metas (Base | M1..M3, ★ Grande)
    const metas = s.metas ?? [];
    const totalBono = s.total_bono ?? Math.max(0, metas.length - 1);
    const enBase = s.en_base ?? Boolean(s.actual?.es_base || s.actual?.n === 0 || (s.logradas ?? 0) === 0);
    if (metas.length > 0) {
      const gapP = 9;
      const anchoP = Math.floor((cw - gapP * (metas.length - 1)) / metas.length);
      metas.forEach((m, mi) => {
        const px = cx + mi * (anchoP + gapP);
        const py = y0 + 80;
        const ph = 38;
        const esBase = typeof m.es_base === 'boolean' ? m.es_base : mi === 0;
        const esUltima = !esBase && totalBono > 1 && m.n === totalBono;
        const esActual = s.actual && s.actual.n === m.n;
        const etq = esBase ? 'Base' : esUltima ? '★ Grande' : `M${m.n}`;
        let bg = '#EEF2F8'; let bd = '#CBD5E1'; let tc = '#64748B';
        if (m.lograda) {
          bg = esBase ? '#16366B' : esUltima ? '#FFD447' : '#158A60';
          bd = esBase ? '#FFD447' : esUltima ? '#B58100' : '#0E5A26';
          tc = esBase ? '#FFD447' : esUltima ? '#16366B' : '#FFFFFF';
        } else if (esActual) {
          bg = esBase ? '#EEF2F8' : '#FFF8DB';
          bd = '#16366B';
          tc = '#16366B';
        }
        rectRedondeado(ctx, px, py, anchoP, ph, 10);
        ctx.fillStyle = bg; ctx.fill();
        ctx.lineWidth = esActual ? 2.6 : 1.6; ctx.strokeStyle = bd; ctx.stroke();
        ctx.fillStyle = tc;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = m.lograda || esActual ? '800 14.5px Archivo, sans-serif' : '700 13.5px Archivo, sans-serif';
        ctx.fillText(m.lograda ? `✓ ${etq}` : etq, px + anchoP / 2, py + ph / 2 + 1);
      });
    } else {
      ctx.fillStyle = '#64748B';
      ctx.font = '600 16px Archivo, sans-serif';
      ctx.fillText('Configura su meta base semanal en Equipo para activar sus metas.', cx, y0 + 108);
    }

    // Fase 1 (base sin bono): palabra BONO llenándose de abajo hacia arriba, SIN barra de progreso.
    // Fase 2 (bono activo): BONO encendido + barra por etapas con bolsa acumulada y objetivo total.
    if (s.tiene_meta && enBase) {
      dibujarPalabraBono(ctx, cx, y0 + 132, 148, 46, s.pct_meta1, false);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#16366B';
      ctx.font = '800 17.5px Archivo, sans-serif';
      ctx.fillText('Meta base sin bono ($0)', cx + 162, y0 + 152);
      ctx.fillStyle = '#3D5382';
      ctx.font = '700 15.5px Archivo, sans-serif';
      const subBase = s.bono_siguiente > 0
        ? `Al llenar BONO → Meta 1 (bolsa total ${pesosBolsa(s.bono_siguiente)})`
        : 'Al llenar BONO arranca la bolsa semanal';
      ctx.fillText(truncarTexto(ctx, subBase, cw - 162), cx + 162, y0 + 174);
      ctx.fillStyle = '#4D586A';
      ctx.font = '700 15px Archivo, sans-serif';
      const pieBase = enVivo
        ? `Sin barra aún  ·  Ritmo esperado de la base: ${datos.ritmo_pct} %`
        : 'Meta base sin bono  ·  No superó la base';
      ctx.fillText(pieBase, cx, y0 + 206);
    } else if (s.tiene_meta) {
      dibujarPalabraBono(ctx, cx, y0 + 138, 86, 34, 100, true);
      const bx = cx + 96;
      const bwTotal = cw - 96;
      const by = y0 + 141;
      const bh = 28;
      if (totalBono > 0) {
        rectRedondeado(ctx, bx, by, bwTotal, bh, 14);
        ctx.fillStyle = '#E4EAF4';
        ctx.fill();
        const pctBarra = !s.actual ? 100 : Math.max(0, Math.min(100, s.pct_visible));
        if (pctBarra > 0) {
          const bw = Math.max(24, Math.round((bwTotal * pctBarra) / 100));
          rectRedondeado(ctx, bx, by, bw, bh, 14);
          ctx.fillStyle = !s.actual ? '#F2B81B' : '#158A60';
          ctx.fill();
        }
        const ritmoBarra = s.actual && Number.isFinite(s.actual.ritmo_pct) ? s.actual.ritmo_pct : datos.ritmo_pct;
        if (enVivo && s.actual && ritmoBarra > 0 && ritmoBarra < 100) {
          const rx = bx + Math.round((bwTotal * ritmoBarra) / 100);
          ctx.save();
          ctx.strokeStyle = '#16366B';
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.moveTo(rx, by - 6);
          ctx.lineTo(rx, by + bh + 6);
          ctx.stroke();
          ctx.restore();
        }
      } else {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#0E5A26';
        ctx.font = '800 19px Archivo, sans-serif';
        ctx.fillText(s.bolsa > 0 ? `Bolsa acumulada: ${pesosBolsa(s.bolsa)}` : '¡Base cubierta! Sumando bono', bx, by + bh / 2);
      }

      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#3D5382';
      ctx.font = '700 15.5px Archivo, sans-serif';
      const pieBarra = s.actual && s.actual.bono > 0
        ? `Bolsa acum.: ${pesosBolsa(s.bolsa)}  ·  ${s.actual.etiqueta}: bolsa total ${pesosBolsa(s.actual.bono)}`
        : s.bolsa > 0
          ? `Bolsa acumulada: ${pesosBolsa(s.bolsa)}  ·  ${s.logradas_bono ?? 0}/${totalBono} metas con bono`
          : 'Base cubierta · bono activo';
      ctx.fillText(truncarTexto(ctx, pieBarra, cw), cx, y0 + 204);
    }

    // Separador vertical y porcentaje gigante a la derecha
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(800, y0 + 30);
    ctx.lineTo(800, y0 + tarjetaAlto - 30);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = !enBase && s.logradas > 0 ? '#0E5A26' : '#16366B';
    ctx.font = '400 72px Anton, Impact, sans-serif';
    ctx.fillText(res.titularPct, 908, y0 + 132);

    ctx.fillStyle = '#3D5382';
    ctx.font = '800 19px Archivo, sans-serif';
    ctx.fillText(res.subEtiqueta, 908, y0 + 170);
  });

  // Cintillo inferior limpio (sin revendedoras)
  ctx.strokeStyle = '#D5DDEB';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(52, 1266);
  ctx.lineTo(ANCHO_TARJETA - 52, 1266);
  ctx.stroke();
  pintarPie(ctx, 'EL DOLARÓN  ·  Soledad  ·  Avenida Salk  ·  Coronel Romero', 'Bolsa total acumulada (no se suman entre metas) · Sin cifras de venta');
}

/** Tarjeta 4:5 dedicada aparte para el grupo de revendedoras (solo escalones y porcentajes, cero pesos). */
function dibujarRevendedoras(ctx, datos, { logoImg }) {
  const enVivo = datos.modo === 'en_vivo';
  const rango = rangoCorto(datos.lunes, datos.domingo);
  const lista = datos.revendedoras ?? (datos.revendedora ? [datos.revendedora] : []);
  const lideres = datos.lideres_revendedoras ?? (lista.length ? [lista[0].nombre] : []);

  pintarFondoYCabecera(ctx, {
    logoImg,
    enVivo,
    dia: datos.dia,
    titulo: enVivo ? 'LIGA DE REVENDEDORAS' : 'REVENDEDORAS DESTACADAS',
    subtitulo: `${rango}  ·  Escalones mensuales y porcentajes`,
  });

  // Banner principal de felicitación (y = 262..438)
  tarjetaConSombra(ctx, 52, 262, 976, 176, 20, {
    relleno: '#FFD447',
    borde: '#16366B',
    grosor: 3.5,
    sombra: '#16366B',
    dx: 6,
    dy: 6,
  });

  ctx.beginPath();
  ctx.arc(134, 350, 52, 0, Math.PI * 2);
  ctx.fillStyle = '#16366B';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();
  dibujarEstrella(ctx, 134, 350, 30, 14, '#FFD447');

  const bx = 216;
  const kicker = !lideres.length
    ? (enVivo ? '🚀 ARRANCA LA SEMANA' : '💪 SEMANA CERRADA')
    : lideres.length > 1
      ? (enVivo ? '🔥 EMPATE EN LA CIMA' : '🏆 ¡EMPATE EN EL 1.ER LUGAR!')
      : (enVivo ? '⭐ VA AL FRENTE ESTA SEMANA' : '🏆 ¡REVENDEDORA DESTACADA!');

  dibujarPastilla(ctx, bx, 284, kicker, {
    fondo: '#16366B',
    color: '#FFD447',
    fuente: '800 15.5px Archivo, sans-serif',
    padX: 15,
    alto: 32,
  });

  const titular = !lideres.length
    ? (enVivo ? '¡A estrenar el marcador!' : 'Sin ventas registradas esta semana')
    : lideres.length > 1
      ? (enVivo ? `${lideres.join(' y ')} empatan` : `¡Felicidades, ${lideres.join(' y ')}!`)
      : (enVivo ? `${lideres[0]} lidera la semana` : `¡Felicidades, ${lideres[0]}!`);

  ctx.fillStyle = '#16366B';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '900 41px Fraunces, Georgia, serif';
  ctx.fillText(truncarTexto(ctx, titular, 996 - bx), bx, 368);

  let apoyo = 'Cada pedido liquidado te acerca al siguiente escalón de ganancia mensual.';
  if (lista.length > 0) {
    const top = lista[0];
    apoyo = top.siguiente_pct
      ? `Escalón mensual actual: ${top.escalon_pct} %  ·  ${top.avance_pct} % rumbo al ${top.siguiente_pct} %`
      : `¡Escalón máximo del ${top.escalon_pct} % alcanzado este mes!`;
  }
  ctx.fillStyle = '#102952';
  ctx.font = '700 21px Archivo, sans-serif';
  ctx.fillText(truncarTexto(ctx, apoyo, 996 - bx), bx, 408);

  // Podio de revendedoras (hasta 3 tarjetas, y = 468..1224)
  if (!lista.length) {
    tarjetaConSombra(ctx, 52, 490, 976, 300, 20, { relleno: '#FFFFFF', borde: '#16366B', grosor: 3, sombra: '#B9C7DE', dx: 6, dy: 6 });
    ctx.textAlign = 'center';
    ctx.fillStyle = '#16366B';
    ctx.font = '900 34px Fraunces, Georgia, serif';
    ctx.fillText('¡Tu nombre puede abrir el podio!', ANCHO_TARJETA / 2, 622);
    ctx.fillStyle = '#3D5382';
    ctx.font = '700 21px Archivo, sans-serif';
    ctx.fillText('Los pedidos cobrados esta semana aparecen aquí con tu escalón y avance.', ANCHO_TARJETA / 2, 670);
  } else {
    const tarjetaAlto = 232;
    const tarjetaGap = 26;
    const coloresBanda = ['#D72B32', '#16366B', '#158A60'];
    lista.slice(0, 3).forEach((r, idx) => {
      const y0 = 468 + idx * (tarjetaAlto + tarjetaGap);
      const esLider = r.posicion === 1;

      tarjetaConSombra(ctx, 52, y0, 976, tarjetaAlto, 20, {
        relleno: '#FFFFFF',
        borde: esLider ? '#16366B' : '#264478',
        grosor: esLider ? 3.5 : 2.5,
        sombra: esLider ? '#16366B' : '#B9C7DE',
        dx: 6,
        dy: 6,
      });

      ctx.save();
      rectRedondeado(ctx, 52, y0, 976, tarjetaAlto, 20);
      ctx.clip();
      ctx.fillStyle = coloresBanda[idx] ?? '#16366B';
      ctx.fillRect(52, y0, 14, tarjetaAlto);
      ctx.restore();

      // Medalla de posición
      const med = MEDALLA_COLOR[r.posicion] ?? MEDALLA_COLOR[3];
      ctx.beginPath();
      ctx.arc(102, y0 + tarjetaAlto / 2, 27, 0, Math.PI * 2);
      ctx.fillStyle = med.fondo;
      ctx.fill();
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = med.borde;
      ctx.stroke();
      ctx.fillStyle = med.texto;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 24px Archivo, sans-serif';
      ctx.fillText(`${r.posicion}°`, 102, y0 + tarjetaAlto / 2 + 1);

      // Medallón con iniciales
      ctx.beginPath();
      ctx.arc(204, y0 + tarjetaAlto / 2, 48, 0, Math.PI * 2);
      ctx.fillStyle = '#16366B';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = esLider ? '#FFD447' : '#B9C7DE';
      ctx.stroke();
      ctx.fillStyle = '#FFD447';
      ctx.font = '900 32px Archivo, sans-serif';
      ctx.fillText(inicialesDe(r.nombre), 204, y0 + tarjetaAlto / 2 + 2);

      // Bloque central: nombre + chip + 4 escalones + barra hacia el siguiente
      const cx = 282;
      const cw = 496;

      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#16366B';
      ctx.font = '900 33px Archivo, sans-serif';
      const nombreCorto = truncarTexto(ctx, r.nombre, 275);
      ctx.fillText(nombreCorto, cx, y0 + 56);
      const anchoNombre = ctx.measureText(nombreCorto).width;

      const chipTexto = !r.siguiente_pct
        ? '★ ¡Escalón máximo!'
        : r.participacion_pct !== null
          ? `${r.participacion_pct} % de la semana`
          : `Rumbo al ${r.siguiente_pct} %`;
      const chipEstilo = !r.siguiente_pct ? ESTILO_TONO.oro : esLider ? ESTILO_TONO.verde : ESTILO_TONO.azul;
      dibujarPastilla(ctx, Math.min(cx + anchoNombre + 14, cx + cw - 190), y0 + 28, chipTexto, {
        ...chipEstilo,
        fuente: '800 14.5px Archivo, sans-serif',
        padX: 12,
        alto: 32,
      });

      // 4 píldoras de escalones (7 %, 9 %, 11 %, 13 %)
      const gapE = 10;
      const anchoE = Math.floor((cw - gapE * (ESCALONES_PCT.length - 1)) / ESCALONES_PCT.length);
      ESCALONES_PCT.forEach((pctVal, ei) => {
        const px = cx + ei * (anchoE + gapE);
        const py = y0 + 82;
        const ph = 40;
        const alcanzado = pctVal <= r.escalon_pct;
        const actual = pctVal === r.escalon_pct;
        const siguiente = pctVal === r.siguiente_pct;
        let bg = '#EEF2F8'; let bd = '#CBD5E1'; let tc = '#64748B';
        if (actual) {
          bg = pctVal === 13 ? '#FFD447' : '#158A60';
          bd = pctVal === 13 ? '#B58100' : '#0E5A26';
          tc = pctVal === 13 ? '#16366B' : '#FFFFFF';
        } else if (alcanzado) {
          bg = '#DCFCE7'; bd = '#158A60'; tc = '#0E5A26';
        } else if (siguiente) {
          bg = '#FFF8DB'; bd = '#16366B'; tc = '#16366B';
        }
        rectRedondeado(ctx, px, py, anchoE, ph, 10);
        ctx.fillStyle = bg; ctx.fill();
        ctx.lineWidth = actual || siguiente ? 2.5 : 1.5; ctx.strokeStyle = bd; ctx.stroke();
        ctx.fillStyle = tc;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = actual || siguiente ? '800 15.5px Archivo, sans-serif' : '700 14.5px Archivo, sans-serif';
        ctx.fillText(alcanzado ? `✓ ${pctVal} %` : `${pctVal} %`, px + anchoE / 2, py + ph / 2 + 1);
      });

      // Barra de avance dentro del escalón actual
      const by = y0 + 144;
      const bh = 28;
      rectRedondeado(ctx, cx, by, cw, bh, 14);
      ctx.fillStyle = '#E4EAF4';
      ctx.fill();
      const fillW = Math.max(28, Math.round((cw * Math.max(0, Math.min(100, r.avance_pct))) / 100));
      rectRedondeado(ctx, cx, by, fillW, bh, 14);
      ctx.fillStyle = !r.siguiente_pct ? '#F2B81B' : esLider ? '#158A60' : '#2A78D6';
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#3D5382';
      ctx.font = '700 16.5px Archivo, sans-serif';
      const pieRev = r.siguiente_pct
        ? `${r.avance_pct} % rumbo al escalón del ${r.siguiente_pct} %`
        : `¡Escalón máximo del ${r.escalon_pct} % completado este mes!`;
      ctx.fillText(pieRev, cx, y0 + 202);

      // Separador vertical y escalón gigante a la derecha
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(800, y0 + 30);
      ctx.lineTo(800, y0 + tarjetaAlto - 30);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = !r.siguiente_pct ? '#B58100' : esLider ? '#0E5A26' : '#16366B';
      ctx.font = '400 76px Anton, Impact, sans-serif';
      ctx.fillText(`${r.escalon_pct} %`, 908, y0 + 132);

      ctx.fillStyle = '#3D5382';
      ctx.font = '800 19px Archivo, sans-serif';
      ctx.fillText('escalón mensual', 908, y0 + 170);
    });
  }

  ctx.strokeStyle = '#D5DDEB';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(52, 1266);
  ctx.lineTo(ANCHO_TARJETA - 52, 1266);
  ctx.stroke();
  pintarPie(ctx, 'EL DOLARÓN  ·  Equipo de Revendedoras', 'Escalones y porcentajes · Sin cifras fijas');
}

/**
 * Dibuja la tarjeta 1080x1350 completa en `canvas` usando `datos` de `/api/reportes/equipo/tarjeta`.
 * `vista`: `'sucursales'` (por omisión, sin revendedoras) o `'revendedoras'` (aparte).
 */
export async function renderizarTarjetaLiga(canvas, datos, vista = 'sucursales') {
  await asegurarFuentes();
  const [logoImg, solImg, salkImg, romImg] = await Promise.all([
    cargarImagen('/el-dolaron-logo.png'),
    vista === 'sucursales' ? cargarImagen(escudoDataUrl('soledad')) : Promise.resolve(null),
    vista === 'sucursales' ? cargarImagen(escudoDataUrl('salk')) : Promise.resolve(null),
    vista === 'sucursales' ? cargarImagen(escudoDataUrl('romero')) : Promise.resolve(null),
  ]);
  const escudos = { soledad: solImg, salk: salkImg, romero: romImg };

  canvas.width = ANCHO_TARJETA;
  canvas.height = ALTO_TARJETA;
  const ctx = canvas.getContext('2d');
  if (vista === 'revendedoras') {
    dibujarRevendedoras(ctx, datos, { logoImg });
  } else {
    dibujarSucursales(ctx, datos, { logoImg, escudos });
  }
}

/** Convierte el canvas actual a Blob PNG. */
export function canvasAPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No se pudo generar el PNG.'))), 'image/png');
  });
}
