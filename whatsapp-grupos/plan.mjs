// Decide QUÉ publicar y CUÁNDO. Funciones puras (sin red, sin reloj propio): todo se prueba en plan.test.mjs.
const ZONA = 'America/Mexico_City';
const FORMATO = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Fecha (AAAA-MM-DD) y minuto del día en la hora de la tienda. */
export function horaTienda(instante) {
  const p = Object.fromEntries(FORMATO.formatToParts(instante).map((x) => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, minuto: Number(p.hour) * 60 + Number(p.minute) };
}

const publicadasDe = (estado, tienda) => estado.publicadas?.[tienda] ?? {};

/** Cuántas piezas salieron hoy (día de la tienda) en esa tienda y cuándo fue la última. */
export function resumenTienda(estado, tienda, ahora) {
  const hoy = horaTienda(ahora).fecha;
  let hoyPublicadas = 0, ultima = null;
  for (const cuando of Object.values(publicadasDe(estado, tienda))) {
    const d = new Date(cuando);
    if (horaTienda(d).fecha === hoy) hoyPublicadas++;
    if (!ultima || d > ultima) ultima = d;
  }
  return { hoyPublicadas, ultima };
}

/**
 * ¿Le toca publicar a esta tienda ahora? Dentro del horario, sin pasar el tope del día y con la pausa mínima desde la
 * última. `extraMs` es el desfase al azar que agrega el bot para no publicar como reloj.
 */
export function leToca(estado, tienda, config, ahora, extraMs = 0) {
  const { minuto } = horaTienda(ahora);
  if (minuto < config.desde || minuto >= config.hasta) return false;
  const { hoyPublicadas, ultima } = resumenTienda(estado, tienda, ahora);
  if (hoyPublicadas >= config.maxPorDia) return false;
  return !ultima || ahora.getTime() - ultima.getTime() >= config.minutosEntre * 60_000 + extraMs;
}

/** Tope del desfase al azar: 10 minutos, pero nunca más que la pausa (#1157: con pausa de 5 minutos sale una cada 5 a 10). */
export const desfaseMaxMs = (config) => Math.min(10, config.minutosEntre) * 60_000;

/** Candidatas de una tienda, en el orden en que saldrían: están en esa tienda, no han salido ahí y no están descartadas. */
export function candidatas(piezas, estado, tienda, config, descartadas = new Set()) {
  const ya = publicadasDe(estado, tienda);
  const lista = piezas.filter((p) => p.tiendas.includes(tienda) && !Object.hasOwn(ya, p.codigo) && !descartadas.has(p.codigo));
  // «reciente» respeta el orden del catálogo (lo más nuevo primero); «precio» pone primero lo de mayor precio.
  return config.orden === 'precio' ? lista.toSorted((a, b) => b.precio - a.precio || a.codigo.localeCompare(b.codigo)) : lista;
}

/** Qué anotar en el registro cuando el interruptor de /cm cambia (`anterior` undefined = primera lectura); null si no cambió. */
export function avisoInterruptor(anterior, activo) {
  if (anterior === activo) return null;
  return activo ? 'Encendido desde /cm; publico.' : 'Apagado desde /cm; no publico.';
}
