// Las 3 sucursales para el asistente (Issue #1025). Un solo lugar dentro del Worker: respuestas fijas,
// PROMPT y herramienta horario_y_ubicacion salen de aquí. La fuente es el sitio público:
// site/public/enlaces.html (dirección, horario, mapa y grupo), enlaces.js (HORARIOS) e index.html.
// Un solo grupo por tienda (Soledad: el general, #1028); el bot no ofrece el de ropa.
// `whatsapp/sucursales.test.mjs` falla si algún dato deja de coincidir con esa fuente.
import { GRUPOS, enlaceMedible } from '../site/src/grupos.mjs'; // fuente única de los enlaces de grupo (Issue #1044)

export const ENLACES = 'https://eldolaron.com/enlaces'; // site/public/enlaces.js (SHARE_URL)

export const SUCURSALES = {
  soledad: {
    nombre: 'Soledad', zona: 'Centro de Soledad',
    direccion: 'Jardín Hidalgo 129',
    referencia: 'Frente al jardín, entre Farmacia Salumax y Coppel.',
    horario: 'Todos los días · 11:00 a. m. a 8:00 p. m.', horarioExtra: '',
    abre: { semana: [11, 20], domingo: [11, 20] },
    // Enlace corto aprobado en #583; apunta a la misma dirección que el `maps` del sitio.
    mapa: 'https://maps.app.goo.gl/RgWXq1AUvyXsV9ts6',
    grupo: GRUPOS.soledad,
    palabras: ['soledad', 'jardin', 'hidalgo'],
  },
  romero: {
    nombre: 'Coronel Romero', zona: 'Col. Independencia',
    direccion: 'Prol. Coronel Romero 515-A',
    referencia: 'Frente a Ciudad Judicial, a una cuadra del Mercado San Luis 400.',
    horario: 'Lunes a sábado · 9:00 a. m. a 7:00 p. m.', horarioExtra: 'Domingos cerrado',
    abre: { semana: [9, 19], domingo: null },
    mapa: 'https://www.google.com/maps/dir/?api=1&destination=Prol.+Coronel+Romero+515-A%2C+Col.+Independencia%2C+San+Luis+Potos%C3%AD%2C+S.L.P.',
    grupo: GRUPOS.romero,
    // «Himno Nacional»: así ubica mucha gente esta tienda (dicho por Isaac, Issue #1025).
    palabras: ['romero', 'coronel', 'cnel', 'himno', 'independencia', 'judicial'],
  },
  salk: {
    nombre: 'Av. Salk', zona: 'Col. Progreso',
    direccion: 'Av. Salk 1010',
    referencia: 'Esquina con La Place, junto a la Primaria Carlos A. Carrillo y frente a la Parroquia Ntra. Sra. de la Paz.',
    horario: 'Lunes a sábado · 10:00 a. m. a 8:00 p. m.', horarioExtra: 'Domingos · 10:00 a. m. a 3:00 p. m.',
    abre: { semana: [10, 20], domingo: [10, 15] },
    mapa: 'https://www.google.com/maps/dir/?api=1&destination=Av.+Salk+1010%2C+Col.+Progreso%2C+San+Luis+Potos%C3%AD%2C+S.L.P.',
    grupo: GRUPOS.salk,
    palabras: ['salk', 'progreso', 'place'],
  },
};

const TODAS = Object.values(SUCURSALES);
export const horarioDe = (s) => [s.horario, s.horarioExtra].filter(Boolean).join('; ');

/** Claves de las sucursales que menciona el texto (ya sin acentos y en minúsculas). */
export const sucursalesEn = (limpio) => Object.entries(SUCURSALES)
  .filter(([, s]) => s.palabras.some((p) => new RegExp(`\\b${p}\\b`).test(limpio))).map(([clave]) => clave);

// Issue #1034: la gente no lee. Un botón de respuesta por tienda (WhatsApp: máx. 3 botones, título de hasta 20 caracteres, id de hasta
// 256). El toque llega como mensaje `interactive` con este id y se atiende como si hubiera escrito el nombre de la tienda.
export const BOTONES_TIENDA = Object.entries(SUCURSALES).map(([clave, s]) => ({ id: `tienda:${clave}`, title: s.nombre }));

// Foto de la fachada: la misma que publica el sitio (site/public/assets/fachada-<clave>.jpg, copia en JPEG de la .webp del sitio: Meta acepta JPEG y PNG sin dudas como encabezado).
export const SITIO = 'https://eldolaron.com';

/**
 * Ficha corta de UNA sucursal: dos mensajes con un botón de enlace cada uno (WhatsApp admite un solo botón por mensaje),
 * sin pegar URLs. El botón «Unirme al grupo» va por el enlace medible (origen `bot`, Issue #1044); `directo` es el del grupo, que usan el
 * respaldo de texto y el historial (interactivos.mjs) para que nadie se quede sin entrar si la ruta medible falla. El primero lleva la foto de la fachada, 📍 dirección y referencia, 🕒 horario y «Cómo llegar».
 */
export const fichaDe = (clave, ahora = Date.now()) => {
  const s = SUCURSALES[clave], fiestas = fiestasDe(clave, ahora);
  return [
    { cuerpo: `📍 ${s.direccion}. ${s.referencia}\n🕒 ${horarioDe(s)}${fiestas && `; ${fiestas}`}`, enlace: { titulo: 'Cómo llegar', url: s.mapa }, imagen: `${SITIO}/assets/fachada-${clave}.jpg` },
    { cuerpo: 'Entérate primero de lo que llega 👇', enlace: { titulo: 'Unirme al grupo', url: enlaceMedible(clave, 'bot'), directo: s.grupo } },
  ];
};

// Navidad y Año Nuevo 2026 (Isaac, 22/12/2026, #1209): null = las 3 cerradas; la tienda que no aparece abre en su horario normal.
const HORARIO_ESPECIAL = { '2026-12-24': { soledad: [12, 21], salk: [11, 19] }, '2026-12-25': null, '2026-12-31': { soledad: [12, 21], salk: [11, 19] }, '2027-01-01': null };
const horaTexto = (h) => `${h % 12 || 12}:00 ${h < 12 ? 'a. m.' : 'p. m.'}`;
/** Horario de fiestas de una tienda, en una línea; '' cuando ya pasaron. */
export function fiestasDe(clave, ahora = Date.now()) {
  if (horaDeTienda(ahora).fecha > '2027-01-01') return '';
  const [abre, cierra] = HORARIO_ESPECIAL['2026-12-24'][clave] ?? SUCURSALES[clave].abre.semana;
  return `24 y 31 de diciembre: ${horaTexto(abre)} a ${horaTexto(cierra)}; 25 de diciembre y 1 de enero: cerrado`;
}

// Hora de tienda (México) para contestar «¿está abierto?». Otros años no hay horario confirmado de esos cuatro días (Issue #1034):
// no se afirma si abren (null).
const FESTIVOS_SIN_HORARIO = ['12-24', '12-25', '12-31', '01-01'];
export function horaDeTienda(ahora = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(ahora).map((x) => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, domingo: p.weekday === 'Sun', minutos: Number(p.hour) * 60 + Number(p.minute) };
}
/** Nombres de las tiendas abiertas ahora ([] = todas cerradas), o null si hoy no hay horario confirmado. */
export function tiendasAbiertas(ahora = Date.now()) {
  const { fecha, domingo, minutos } = horaDeTienda(ahora);
  const especial = HORARIO_ESPECIAL[fecha];
  if (especial === undefined && FESTIVOS_SIN_HORARIO.includes(fecha.slice(5))) return null;
  return Object.entries(SUCURSALES).filter(([clave, s]) => { const h = especial === null ? null : especial?.[clave] ?? (domingo ? s.abre.domingo : s.abre.semana); return h && minutos >= h[0] * 60 && minutos < h[1] * 60; }).map(([, s]) => s.nombre);
}
