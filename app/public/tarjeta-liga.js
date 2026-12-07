/**
 * Generador de tarjeta compartible (PNG 1080x1350, formato 4:5 para WhatsApp) de la liga de sucursales y revendedora destacada (#1038).
 * Regla de negocio: CERO cifras en pesos o centavos — solo metas, posiciones y porcentajes.
 * Las funciones de formato (`rangoCorto`, `resumenSucursal`, `mensajeWhatsApp`) son puras (sin DOM) y se prueban en `src/tarjeta-liga.test.ts`.
 */
import { TEMAS_TIENDA, escudoDataUrl } from './escudos-sucursales.js';

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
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

/** Etiqueta corta de la meta activa de una sucursal (sin pesos). */
export function etiquetaMetaVisible(s) {
  if (!s.tiene_meta) return 'sin meta';
  if (!s.actual) return s.total_metas === 1 ? 'de la meta' : 'de La grande';
  if (s.actual.n === 1) return 'de Meta 1';
  if (s.actual.n === s.total_metas) return 'de La grande';
  return `de Meta ${s.actual.n}`;
}

/** Textos e insignia de estado para una sucursal (solo porcentajes y metas). */
export function resumenSucursal(s, modo) {
  if (!s.tiene_meta) {
    return { titularPct: '—', subEtiqueta: 'Sin meta semanal', insignia: 'Sin meta configurada', tono: 'apagado' };
  }
  const subEtiqueta = etiquetaMetaVisible(s);
  if (s.logradas >= s.total_metas && s.total_metas > 0) {
    return {
      titularPct: `${s.pct_visible} %`,
      subEtiqueta,
      insignia: s.total_metas === 1 ? '★ ¡Meta lograda!' : `★ ¡${s.total_metas} de ${s.total_metas} metas!`,
      tono: 'oro',
    };
  }
  if (s.logradas > 0 && s.actual) {
    return {
      titularPct: `${s.actual.pct} %`,
      subEtiqueta,
      insignia: `★ Bono activo · ${s.logradas}/${s.total_metas} metas`,
      tono: 'verde',
    };
  }
  if (s.record) {
    return { titularPct: `${s.pct_meta1} %`, subEtiqueta, insignia: '★ Semana récord', tono: 'oro' };
  }
  if (modo === 'en_vivo') {
    if (s.por_delante) return { titularPct: `${s.pct_meta1} %`, subEtiqueta, insignia: '▲ Adelante del ritmo', tono: 'azul' };
    return {
      titularPct: `${s.pct_meta1} %`,
      subEtiqueta,
      insignia: s.tuvo_ventas ? 'En carrera · faltan días' : 'Arrancando la semana',
      tono: 'neutro',
    };
  }
  return { titularPct: `${s.pct_meta1} %`, subEtiqueta, insignia: `Cerró al ${s.pct_meta1} %`, tono: 'neutro' };
}

/** Texto listo para pegar en WhatsApp junto con la imagen (cero pesos). */
export function mensajeWhatsApp(d) {
  const medallas = { 1: '🥇', 2: '🥈', 3: '🥉' };
  const rango = rangoCorto(d.lunes, d.domingo);
  const enVivo = d.modo === 'en_vivo';
  const encabezados = enVivo
    ? [`🔥 *LIGA DE SUCURSALES — CORTE EN VIVO* (Día ${d.dia} de 7)`, `📅 ${rango} · Ritmo esperado hoy: ${d.ritmo_pct} %`]
    : [`🏆 *RESULTADOS DE LA SEMANA — EL DOLARÓN*`, `📅 ${rango}`];

  const lideresNombres = (d.lideres ?? []).map((t) => d.sucursales.find((s) => s.tienda === t)?.nombre).filter(Boolean);
  const felicitacion = !lideresNombres.length
    ? (enVivo ? '🚀 Arranca la semana: ¡vamos con todo por las metas!' : '💪 Semana cerrada: ¡a darle con todo la que sigue!')
    : lideresNombres.length > 1
      ? (enVivo ? `🤝 ¡Empate en la cima entre *${lideresNombres.join(' y ')}*!` : `🎉 ¡Empate en el 1.er lugar! Felicidades a *${lideresNombres.join(' y ')}*`)
      : (enVivo ? `👑 *${lideresNombres[0]}* va a la cabeza. ¡Todavía hay días para remontar!` : `🎉 ¡Felicidades a *${lideresNombres[0]}*, 1.er lugar de la semana!`);

  const filas = d.sucursales.map((s) => {
    const r = resumenSucursal(s, d.modo);
    const icono = s.tiene_meta && s.tuvo_ventas ? (medallas[s.posicion] ?? '▪️') : '▪️';
    if (!s.tiene_meta) return `${icono} *${s.nombre}*: sin meta semanal`;
    const detalleMetas = s.logradas > 0 ? ` (${s.logradas}/${s.total_metas} metas · bono activo)` : '';
    return `${icono} *${s.nombre}*: ${r.titularPct} ${r.subEtiqueta}${detalleMetas}`;
  });

  const bloqueRev = d.revendedora ? [
    '',
    enVivo
      ? `⭐ *Revendedora al frente:* ${d.revendedora.nombre}`
      : `⭐ *Revendedora destacada:* ¡Felicidades, ${d.revendedora.nombre}!`,
    d.revendedora.siguiente_pct
      ? `   Escalón mensual ${d.revendedora.escalon_pct} % · ${d.revendedora.avance_pct} % rumbo al ${d.revendedora.siguiente_pct} %`
      : `   ¡Escalón máximo de ${d.revendedora.escalon_pct} % alcanzado!`,
  ] : [];

  return [...encabezados, '', felicitacion, '', ...filas, ...bloqueRev].join('\n');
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

/**
 * Dibuja la tarjeta 1080x1350 completa en `canvas` usando `datos` de `/api/reportes/equipo/tarjeta`.
 * Devuelve una promesa que resuelve al terminar el pintado.
 */
export async function renderizarTarjetaLiga(canvas, datos) {
  await asegurarFuentes();
  const [logoImg, solImg, salkImg, romImg] = await Promise.all([
    cargarImagen('/el-dolaron-logo.png'),
    cargarImagen(escudoDataUrl('soledad')),
    cargarImagen(escudoDataUrl('salk')),
    cargarImagen(escudoDataUrl('romero')),
  ]);
  const escudos = { soledad: solImg, salk: salkImg, romero: romImg };

  canvas.width = ANCHO_TARJETA;
  canvas.height = ALTO_TARJETA;
  const ctx = canvas.getContext('2d');
  const enVivo = datos.modo === 'en_vivo';
  const rango = rangoCorto(datos.lunes, datos.domingo);

  // 1. Fondo general suave de marca (mist) con textura sutil de puntos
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

  // 2. Cabecera azul marino estilo liga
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

  // Cintillo inferior de marca (rojo + amarillo)
  ctx.fillStyle = '#D72B32';
  ctx.fillRect(0, 220, ANCHO_TARJETA, 9);
  ctx.fillStyle = '#FFD447';
  ctx.fillRect(0, 229, ANCHO_TARJETA, 5);

  // Logo El Dolarón (o texto respaldo)
  if (logoImg) {
    const lh = 56;
    const lw = Math.round((logoImg.naturalWidth / logoImg.naturalHeight) * lh);
    ctx.drawImage(logoImg, 52, 28, lw, lh);
  } else {
    ctx.fillStyle = '#FFD447';
    ctx.font = '900 32px Fraunces, Georgia, serif';
    ctx.fillText('EL DOLARÓN', 52, 66);
  }

  // Pill de modo (arriba a la derecha)
  dibujarPastilla(
    ctx,
    ANCHO_TARJETA - 52,
    36,
    enVivo ? `● CORTE EN VIVO · DÍA ${datos.dia} DE 7` : '★ CIERRE SEMANAL',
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

  // Título y subtítulo
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '900 50px Fraunces, Georgia, serif';
  ctx.fillText(enVivo ? 'LIGA DE SUCURSALES' : 'RESULTADOS DE LA SEMANA', 52, 148);

  ctx.fillStyle = '#FFD447';
  ctx.font = '700 22px Archivo, sans-serif';
  const subCab = enVivo
    ? `${rango}  ·  Ritmo esperado hoy: ${datos.ritmo_pct} %  ·  Solo porcentajes`
    : `${rango}  ·  Metas semanales en porcentaje`;
  ctx.fillText(subCab, 52, 192);

  // 3. Banner principal de felicitación / líder (y = 254..422)
  const lideres = (datos.lideres ?? []).map((t) => datos.sucursales.find((s) => s.tienda === t)).filter(Boolean);
  tarjetaConSombra(ctx, 52, 254, 976, 166, 20, {
    relleno: '#FFD447',
    borde: '#16366B',
    grosor: 3.5,
    sombra: '#16366B',
    dx: 6,
    dy: 6,
  });

  // Izquierda del banner: escudo(s) del líder o estrella
  let textoBannerX = 216;
  if (lideres.length === 1) {
    const img = escudos[lideres[0].tienda];
    if (img) ctx.drawImage(img, 78, 270, 118, 131);
  } else if (lideres.length > 1) {
    textoBannerX = 270;
    lideres.slice(0, 2).forEach((l, idx) => {
      const img = escudos[l.tienda];
      if (img) ctx.drawImage(img, 74 + idx * 72, 276, 108, 120);
    });
  } else {
    textoBannerX = 192;
    ctx.beginPath();
    ctx.arc(124, 337, 46, 0, Math.PI * 2);
    ctx.fillStyle = '#16366B';
    ctx.fill();
    dibujarEstrella(ctx, 124, 337, 26, 12, '#FFD447');
  }

  const kickerBanner = !lideres.length
    ? (enVivo ? '🚀 ARRANCA LA SEMANA' : '💪 SEMANA CERRADA')
    : lideres.length > 1
      ? (enVivo ? '🔥 EMPATE EN LA CIMA' : '🏆 ¡EMPATE EN EL 1.ER LUGAR!')
      : (enVivo ? '🔥 VA AL FRENTE ESTA SEMANA' : '🏆 ¡CAMPEÓN DE LA SEMANA!');

  dibujarPastilla(ctx, textoBannerX, 274, kickerBanner, {
    fondo: '#16366B',
    color: '#FFD447',
    fuente: '800 15px Archivo, sans-serif',
    padX: 14,
    alto: 30,
  });

  const titularBanner = !lideres.length
    ? (enVivo ? '¡A estrenar el marcador!' : '¡Nueva semana, nuevas metas!')
    : lideres.length > 1
      ? (enVivo ? `${lideres.map((l) => l.nombre).join(' y ')} empatan` : `¡Felicidades, ${lideres.map((l) => l.nombre).join(' y ')}!`)
      : (enVivo ? `${lideres[0].nombre} lidera la tabla` : `¡Felicidades, ${lideres[0].nombre}!`);

  ctx.fillStyle = '#16366B';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '900 38px Fraunces, Georgia, serif';
  ctx.fillText(truncarTexto(ctx, titularBanner, 996 - textoBannerX), textoBannerX, 354);

  let apoyoBanner = 'Cada venta suma para alcanzar la meta semanal de tu tienda.';
  if (lideres.length === 1) {
    const l = lideres[0];
    const r = resumenSucursal(l, datos.modo);
    apoyoBanner = l.logradas > 0
      ? `${l.logradas} de ${l.total_metas} metas logradas  ·  ${r.titularPct} ${r.subEtiqueta}  ·  ¡Ya hay bono!`
      : enVivo
        ? `${r.titularPct} ${r.subEtiqueta}  ·  ¡Todavía hay días para pelear el 1.er lugar!`
        : `1.er lugar de la semana con ${r.titularPct} ${r.subEtiqueta}`;
  } else if (lideres.length > 1) {
    const l = lideres[0];
    const r = resumenSucursal(l, datos.modo);
    apoyoBanner = `Ambas con ${r.titularPct} ${r.subEtiqueta}${l.logradas > 0 ? ` · ${l.logradas}/${l.total_metas} metas` : ''}`;
  }
  ctx.fillStyle = '#102952';
  ctx.font = '700 20px Archivo, sans-serif';
  ctx.fillText(truncarTexto(ctx, apoyoBanner, 996 - textoBannerX), textoBannerX, 392);

  // 4. Tarjetas de las 3 sucursales (y = 446..1020)
  const tarjetaAlto = 178;
  const tarjetaGap = 20;
  datos.sucursales.forEach((s, idx) => {
    const y0 = 446 + idx * (tarjetaAlto + tarjetaGap);
    const tema = TEMAS_TIENDA[s.tienda] ?? TEMAS_TIENDA.soledad;
    const res = resumenSucursal(s, datos.modo);
    const esLider = datos.lideres?.includes(s.tienda);

    tarjetaConSombra(ctx, 52, y0, 976, tarjetaAlto, 18, {
      relleno: '#FFFFFF',
      borde: esLider ? '#16366B' : '#264478',
      grosor: esLider ? 3.5 : 2.5,
      sombra: esLider ? '#16366B' : '#B9C7DE',
      dx: 5,
      dy: 5,
    });

    // Barra vertical de identidad de la sucursal
    ctx.save();
    rectRedondeado(ctx, 52, y0, 976, tarjetaAlto, 18);
    ctx.clip();
    ctx.fillStyle = tema.acento;
    ctx.fillRect(52, y0, 12, tarjetaAlto);
    ctx.restore();

    // Medalla de posición
    const med = s.tiene_meta && s.tuvo_ventas ? (MEDALLA_COLOR[s.posicion] ?? MEDALLA_COLOR[3]) : { fondo: '#EEF2F8', borde: '#B9C7DE', texto: '#64748B' };
    ctx.beginPath();
    ctx.arc(96, y0 + tarjetaAlto / 2, 24, 0, Math.PI * 2);
    ctx.fillStyle = med.fondo;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = med.borde;
    ctx.stroke();
    ctx.fillStyle = med.texto;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 22px Archivo, sans-serif';
    ctx.fillText(s.tiene_meta && s.tuvo_ventas ? `${s.posicion}°` : '—', 96, y0 + tarjetaAlto / 2 + 1);

    // Escudo deportivo SVG de la sucursal
    const imgEscudo = escudos[s.tienda];
    if (imgEscudo) ctx.drawImage(imgEscudo, 132, y0 + 25, 114, 127);

    // Bloque central: nombre + estado + 5 hitos de meta + barra de avance
    const cx = 264;
    const cw = 508;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#16366B';
    ctx.font = '900 29px Archivo, sans-serif';
    ctx.fillText(s.nombre, cx, y0 + 44);
    const anchoNombre = ctx.measureText(s.nombre).width;

    const estiloTono = ESTILO_TONO[res.tono] ?? ESTILO_TONO.neutro;
    dibujarPastilla(ctx, Math.min(cx + anchoNombre + 14, cx + cw - 190), y0 + 20, res.insignia, {
      ...estiloTono,
      fuente: '800 14px Archivo, sans-serif',
      padX: 11,
      alto: 28,
    });

    // Hitos de metas (M1 .. M4, ★)
    const metas = s.metas ?? [];
    if (metas.length > 0) {
      const gapP = 8;
      const anchoP = Math.floor((cw - gapP * (metas.length - 1)) / metas.length);
      metas.forEach((m, mi) => {
        const px = cx + mi * (anchoP + gapP);
        const py = y0 + 62;
        const ph = 32;
        const esUltima = mi === metas.length - 1 && metas.length > 1;
        const esActual = s.actual && s.actual.n === m.n;
        const etq = esUltima ? (m.lograda ? '★ Grande' : '★ Grande') : `M${m.n}`;
        let bg = '#EEF2F8'; let bd = '#CBD5E1'; let tc = '#64748B';
        if (m.lograda) {
          bg = esUltima ? '#FFD447' : '#158A60';
          bd = esUltima ? '#B58100' : '#0E5A26';
          tc = esUltima ? '#16366B' : '#FFFFFF';
        } else if (esActual) {
          bg = '#FFF8DB'; bd = '#16366B'; tc = '#16366B';
        }
        rectRedondeado(ctx, px, py, anchoP, ph, 8);
        ctx.fillStyle = bg; ctx.fill();
        ctx.lineWidth = esActual ? 2.4 : 1.5; ctx.strokeStyle = bd; ctx.stroke();
        ctx.fillStyle = tc;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = m.lograda || esActual ? '800 14px Archivo, sans-serif' : '700 13.5px Archivo, sans-serif';
        ctx.fillText(m.lograda ? `✓ ${etq}` : etq, px + anchoP / 2, py + ph / 2 + 1);
      });
    } else {
      ctx.fillStyle = '#64748B';
      ctx.font = '600 15px Archivo, sans-serif';
      ctx.fillText('Configura su línea semanal en Equipo para activar sus metas.', cx, y0 + 84);
    }

    // Barra de progreso de la meta visible
    const by = y0 + 112;
    const bh = 22;
    rectRedondeado(ctx, cx, by, cw, bh, 11);
    ctx.fillStyle = '#E4EAF4';
    ctx.fill();

    if (s.tiene_meta) {
      const pctBarra = Math.max(0, Math.min(100, s.pct_visible));
      if (pctBarra > 0) {
        const bw = Math.max(22, Math.round((cw * pctBarra) / 100));
        rectRedondeado(ctx, cx, by, bw, bh, 11);
        ctx.fillStyle = s.logradas >= s.total_metas ? '#F2B81B' : s.logradas > 0 ? '#158A60' : '#2A78D6';
        ctx.fill();
      }
      // Marca de ritmo esperado en modo en vivo
      if (enVivo && datos.ritmo_pct > 0 && datos.ritmo_pct < 100) {
        const rx = cx + Math.round((cw * datos.ritmo_pct) / 100);
        ctx.save();
        ctx.strokeStyle = '#16366B';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(rx, by - 5);
        ctx.lineTo(rx, by + bh + 5);
        ctx.stroke();
        ctx.restore();
      }

      // Pie descriptivo de la barra (solo porcentajes)
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#3D5382';
      ctx.font = '700 15px Archivo, sans-serif';
      const pieBarra = s.logradas > 0
        ? `Meta 1: ${s.pct_meta1} %  ·  ${s.logradas} de ${s.total_metas} metas alcanzadas`
        : enVivo
          ? `Avance a Meta 1  ·  Marca vertical = ritmo esperado (${datos.ritmo_pct} %)`
          : `Avance final respecto a Meta 1`;
      ctx.fillText(pieBarra, cx, y0 + 158);
    }

    // Separador vertical y porcentaje gigante a la derecha
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(796, y0 + 26);
    ctx.lineTo(796, y0 + tarjetaAlto - 26);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = s.logradas > 0 ? '#0E5A26' : '#16366B';
    ctx.font = '400 66px Anton, Impact, sans-serif';
    ctx.fillText(res.titularPct, 906, y0 + 106);

    ctx.fillStyle = '#3D5382';
    ctx.font = '800 17px Archivo, sans-serif';
    ctx.fillText(res.subEtiqueta, 906, y0 + 140);
  });

  // 5. Bloque inferior: Revendedora destacada (y = 1052..1250)
  const rev = datos.revendedora;
  tarjetaConSombra(ctx, 52, 1052, 976, 198, 20, {
    relleno: '#16366B',
    borde: '#FFD447',
    grosor: 3.5,
    sombra: '#D72B32',
    dx: 6,
    dy: 6,
  });

  // Medallón estrella a la izquierda
  ctx.beginPath();
  ctx.arc(136, 1151, 50, 0, Math.PI * 2);
  ctx.fillStyle = '#FFD447';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();
  dibujarEstrella(ctx, 136, 1151, 30, 13, '#16366B');

  if (rev) {
    const rx = 212;
    dibujarPastilla(ctx, rx, 1074, enVivo ? '★ REVENDEDORA AL FRENTE ESTA SEMANA' : '★ REVENDEDORA DESTACADA DE LA SEMANA', {
      fondo: '#D72B32',
      color: '#FFFFFF',
      fuente: '800 14.5px Archivo, sans-serif',
      padX: 13,
      alto: 28,
    });

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '900 36px Fraunces, Georgia, serif';
    const saludoRev = enVivo ? rev.nombre : `¡Felicidades, ${rev.nombre}!`;
    ctx.fillText(truncarTexto(ctx, saludoRev, 576), rx, 1148);

    // Barra de avance hacia el siguiente escalón mensual
    const rbw = 540;
    const rby = 1168;
    const rbh = 18;
    rectRedondeado(ctx, rx, rby, rbw, rbh, 9);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.fill();
    const fillW = Math.max(18, Math.round((rbw * Math.max(0, Math.min(100, rev.avance_pct))) / 100));
    rectRedondeado(ctx, rx, rby, fillW, rbh, 9);
    ctx.fillStyle = '#FFD447';
    ctx.fill();

    ctx.fillStyle = '#DCE8FF';
    ctx.font = '700 17px Archivo, sans-serif';
    const textoEscalon = rev.siguiente_pct
      ? `${rev.avance_pct} % rumbo al escalón del ${rev.siguiente_pct} %`
      : `¡Escalón máximo de ${rev.escalon_pct} % alcanzado!`;
    const textoPart = rev.participacion_pct !== null ? `  ·  ${rev.participacion_pct} % de ventas de revendedoras` : '';
    ctx.fillText(truncarTexto(ctx, `${textoEscalon}${textoPart}`, 576), rx, 1218);

    // Caja derecha: escalón mensual actual en %
    ctx.strokeStyle = 'rgba(255, 212, 71, 0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(812, 1082);
    ctx.lineTo(812, 1220);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#FFD447';
    ctx.font = '400 62px Anton, Impact, sans-serif';
    ctx.fillText(`${rev.escalon_pct} %`, 912, 1162);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 16px Archivo, sans-serif';
    ctx.fillText('escalón mensual', 912, 1196);
  } else {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#FFD447';
    ctx.font = '800 15px Archivo, sans-serif';
    ctx.fillText('★ COMPETENCIA DE EQUIPO EL DOLARÓN', 216, 1112);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '900 32px Fraunces, Georgia, serif';
    ctx.fillText('¡Cada venta acerca a tu tienda al bono!', 216, 1158);

    ctx.fillStyle = '#DCE8FF';
    ctx.font = '700 18px Archivo, sans-serif';
    ctx.fillText('Al superar la Meta 1 se activa el bono semanal y se reparten Dolarones.', 216, 1198);
  }

  // 6. Pie de página
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#3D5382';
  ctx.font = '800 17px Archivo, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('EL DOLARÓN  ·  Soledad  ·  Avenida Salk  ·  Coronel Romero', 52, 1308);
  ctx.textAlign = 'right';
  ctx.font = '700 16px Archivo, sans-serif';
  ctx.fillText('Metas y porcentajes · Sin cifras fijas', ANCHO_TARJETA - 52, 1308);
}

/** Convierte el canvas actual a Blob PNG. */
export function canvasAPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No se pudo generar el PNG.'))), 'image/png');
  });
}
