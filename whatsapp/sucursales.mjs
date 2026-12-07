// Las 3 sucursales para el asistente (Issue #1025). Un solo lugar dentro del Worker: respuestas fijas,
// PROMPT y herramienta horario_y_ubicacion salen de aquí. La fuente es el sitio público:
// site/public/enlaces.js (STORES: dirección, referencia, horario, mapa y grupo) e index.html.
// `whatsapp/sucursales.test.mjs` falla si algún dato deja de coincidir con esa fuente.
export const GRUPO_ROPA = 'https://eldolaron.com/ropa'; // site/public/index.html, #grupos
export const ENLACES = 'https://eldolaron.com/enlaces'; // site/public/enlaces.js (SHARE_URL)

export const SUCURSALES = {
  soledad: {
    nombre: 'Soledad', zona: 'Centro de Soledad',
    direccion: 'Jardín Hidalgo 129',
    referencia: 'Frente al jardín, entre Farmacia Salumax y Coppel.',
    horario: 'Todos los días · 11:00 a. m. a 8:00 p. m.', horarioExtra: '',
    // Enlace corto aprobado en #583; apunta a la misma dirección que el `maps` del sitio.
    mapa: 'https://maps.app.goo.gl/RgWXq1AUvyXsV9ts6',
    grupo: 'https://eldolaron.com/general',
    palabras: ['soledad', 'jardin', 'hidalgo'],
  },
  romero: {
    nombre: 'Coronel Romero', zona: 'Col. Independencia',
    direccion: 'Prol. Coronel Romero 515-A',
    referencia: 'Frente a Ciudad Judicial, a una cuadra del Mercado San Luis 400.',
    horario: 'Lunes a sábado · 9:00 a. m. a 7:00 p. m.', horarioExtra: 'Domingos cerrado',
    mapa: 'https://www.google.com/maps/dir/?api=1&destination=Prol.+Coronel+Romero+515-A%2C+Col.+Independencia%2C+San+Luis+Potos%C3%AD%2C+S.L.P.',
    grupo: 'https://chat.whatsapp.com/JL3BmCeiTG605owdTL2IHQ',
    // «Himno Nacional»: así ubica mucha gente esta tienda (dicho por Isaac, Issue #1025).
    palabras: ['romero', 'coronel', 'cnel', 'himno', 'independencia', 'judicial'],
  },
  salk: {
    nombre: 'Av. Salk', zona: 'Col. Progreso',
    direccion: 'Av. Salk 1010',
    referencia: 'Esquina con La Place, junto a la Primaria Carlos A. Carrillo y frente a la Parroquia Ntra. Sra. de la Paz.',
    horario: 'Lunes a sábado · 10:00 a. m. a 8:00 p. m.', horarioExtra: 'Domingos · 10:00 a. m. a 3:00 p. m.',
    mapa: 'https://www.google.com/maps/dir/?api=1&destination=Av.+Salk+1010%2C+Col.+Progreso%2C+San+Luis+Potos%C3%AD%2C+S.L.P.',
    grupo: 'https://chat.whatsapp.com/JhnVd8oEChs99rUptOUdLJ',
    palabras: ['salk', 'progreso', 'place'],
  },
};

const TODAS = Object.values(SUCURSALES);
export const horarioDe = (s) => [s.horario, s.horarioExtra].filter(Boolean).join('; ');

/** Claves de las sucursales que menciona el texto (ya sin acentos y en minúsculas). */
export const sucursalesEn = (limpio) => Object.entries(SUCURSALES)
  .filter(([, s]) => s.palabras.some((p) => new RegExp(`\\b${p}\\b`).test(limpio))).map(([clave]) => clave);

/** Dirección, cómo llegar, horario y grupo de UNA sucursal. */
export function fichaDe(clave) {
  const s = SUCURSALES[clave];
  return `*${s.nombre}*: ${s.direccion}, ${s.zona}. ${s.referencia}\nHorario: ${horarioDe(s)}\nCómo llegar: ${s.mapa}\nGrupo de WhatsApp de esta tienda: ${s.grupo}`
    + (clave === 'soledad' ? `\nGrupo de ropa americana: ${GRUPO_ROPA}` : '');
}

/** Las 3 tiendas, una línea cada una, con dirección y horario propios. */
export const LISTA_TIENDAS = TODAS.map((s) => `• ${s.nombre} (${s.direccion}): ${horarioDe(s)}`).join('\n');
export const LISTA_HORARIOS = TODAS.map((s) => `• ${s.nombre}: ${horarioDe(s)}`).join('\n');
export const PREGUNTA_TIENDA = 'Dime cuál te queda más cerca y te mando cómo llegar y el grupo de WhatsApp de esa tienda.';

/** Un grupo de WhatsApp por tienda, más el de ropa americana de Soledad. */
export const LISTA_GRUPOS = `• Soledad: ${SUCURSALES.soledad.grupo}\n• Ropa americana (Soledad): ${GRUPO_ROPA}\n• Coronel Romero: ${SUCURSALES.romero.grupo}\n• Av. Salk: ${SUCURSALES.salk.grupo}`;

/** Primer mensaje (saludo o llegada desde un anuncio): las 3 tiendas y a cuál le queda cerca. */
export const BIENVENIDA = `¡Hola! Gracias por escribir a El Dolarón. Mercancía y ropa americana. Calidad americana, precio mexicano.\nTenemos 3 tiendas en San Luis Potosí:\n${LISTA_TIENDAS}\n${PREGUNTA_TIENDA}`;
