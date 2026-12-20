// Configuración y carpeta de datos del bot de grupos. Todo lo que cambia entre máquinas o es secreto vive FUERA del repo,
// en la carpeta de datos: config.json, la sesión de WhatsApp (sesion/) y lo ya publicado (estado-<modo>.json).
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const TIENDAS = ['soledad', 'romero', 'salk'];
export const MODOS = ['prueba', 'produccion'];
export const ORDENES = ['precio', 'reciente'];
const JID_GRUPO = /^\d{5,40}@g\.us$/;
const HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;
const TELEFONO = /^\d{11,15}$/;   // solo dígitos, con lada de país: es lo que pide wa.me

export const carpetaDatos = (env = process.env) => env.GRUPOS_DATOS || join(homedir(), '.local', 'state', 'el-dolaron-grupos');
export const esJidGrupo = (valor) => typeof valor === 'string' && JID_GRUPO.test(valor);
const minutos = (hora) => { const m = HORA.exec(hora); return Number(m[1]) * 60 + Number(m[2]); };
const entero = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

/** Devuelve la configuración normalizada o lanza un Error con todo lo que está mal (en español, para quien la edita). */
export function validarConfig(c) {
  const mal = [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('config.json debe ser un objeto.');
  let catalogo = null;
  try { catalogo = new URL(c.catalogo); } catch { /* se reporta abajo */ }
  if (!catalogo || catalogo.protocol !== 'https:') mal.push('"catalogo" debe ser una URL https.');
  if (!MODOS.includes(c.modo)) mal.push(`"modo" debe ser ${MODOS.join(' o ')}.`);
  const grupos = c.grupos && typeof c.grupos === 'object' ? c.grupos : {};
  for (const [t, jid] of Object.entries(grupos)) {
    if (!TIENDAS.includes(t)) mal.push(`"grupos.${t}" no es una tienda (${TIENDAS.join(', ')}).`);
    else if (jid !== '' && !esJidGrupo(jid)) mal.push(`"grupos.${t}" no es un identificador de grupo (…@g.us).`);
  }
  if ((c.grupo_prueba ?? '') !== '' && !esJidGrupo(c.grupo_prueba)) mal.push('"grupo_prueba" no es un identificador de grupo (…@g.us).');
  if (c.modo === 'prueba' && !esJidGrupo(c.grupo_prueba)) mal.push('En modo prueba falta "grupo_prueba".');
  if (c.modo === 'produccion' && !TIENDAS.some((t) => esJidGrupo(grupos[t]))) mal.push('En modo producción falta al menos un grupo en "grupos".');
  if (!entero(c.dias, 1, 30)) mal.push('"dias" debe ser un entero de 1 a 30.');
  if (!entero(c.max_por_dia, 1, 150)) mal.push('"max_por_dia" debe ser un entero de 1 a 150.'); // #1157: Soledad recibe ~80 piezas al día
  if (!entero(c.minutos_entre_publicaciones, 5, 720)) mal.push('"minutos_entre_publicaciones" debe ser un entero de 5 a 720.');
  if (!ORDENES.includes(c.orden)) mal.push(`"orden" debe ser ${ORDENES.join(' o ')}.`);
  const h = c.horario ?? {};
  if (!HORA.test(h.desde ?? '') || !HORA.test(h.hasta ?? '') || minutos(h.desde) >= minutos(h.hasta)) mal.push('"horario" debe ser { "desde": "HH:MM", "hasta": "HH:MM" } con desde < hasta.');
  // #1152: número del asistente oficial para el enlace «Lo quiero»; vacío o ausente, la publicación sale sin enlace.
  const asistente = c.whatsapp_asistente ?? '';
  if (asistente !== '' && !(typeof asistente === 'string' && TELEFONO.test(asistente))) mal.push('"whatsapp_asistente" va solo con dígitos y lada de país, por ejemplo "5214441234567"; vacío para publicar sin enlace.');
  if (mal.length) throw new Error(`config.json no es válido:\n- ${mal.join('\n- ')}`);
  return {
    catalogo: catalogo.href, modo: c.modo, grupoPrueba: c.grupo_prueba || '',
    grupos: Object.fromEntries(TIENDAS.map((t) => [t, grupos[t] || ''])),
    dias: c.dias, maxPorDia: c.max_por_dia, minutosEntre: c.minutos_entre_publicaciones, orden: c.orden,
    desde: minutos(h.desde), hasta: minutos(h.hasta), asistente,
  };
}

/** Tiendas que se publican y a qué grupo va cada una. En prueba, todas van al grupo de prueba. */
export function destinos(config) {
  return TIENDAS.filter((t) => esJidGrupo(config.grupos[t]) || config.modo === 'prueba')
    .map((t) => ({ tienda: t, jid: config.modo === 'prueba' ? config.grupoPrueba : config.grupos[t] }));
}

export async function leerConfig(carpeta = carpetaDatos()) {
  const ruta = join(carpeta, 'config.json');
  let texto;
  try { texto = await readFile(ruta, 'utf8'); } catch { throw new Error(`No existe ${ruta}. Copia config.ejemplo.json ahí y complétalo.`); }
  let crudo;
  try { crudo = JSON.parse(texto); } catch { throw new Error(`${ruta} no es JSON válido.`); }
  return validarConfig(crudo);
}
