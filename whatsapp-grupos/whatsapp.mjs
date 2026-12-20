// Conexión a WhatsApp como «dispositivo vinculado» de un número DEDICADO, con Baileys (librería no oficial).
// La API oficial de Meta no publica en grupos que ya existen; por eso este camino, con sus riesgos (ver README).
// El bot solo ENVÍA: no guarda, no registra ni contesta lo que otros escriben.
import { mkdir, rm } from 'node:fs/promises';
import makeWASocket, { Browsers, DisconnectReason, jidNormalizedUser, useMultiFileAuthState } from 'baileys';

/** Baileys escribe en este registro. Solo avisos y errores, y solo el texto: sus objetos traen números y contenido. */
function registro() {
  const callar = () => {};
  const decir = (nivel) => (obj, msg) => console.error(`[whatsapp:${nivel}] ${msg ?? (typeof obj === 'string' ? obj : obj?.err?.message ?? '')}`);
  const r = { level: 'warn', trace: callar, debug: callar, info: callar, warn: decir('aviso'), error: decir('error'), child: () => r };
  return r;
}

export async function abrirSesion(carpeta) {
  await mkdir(carpeta, { recursive: true, mode: 0o700 });
  const { state, saveCreds } = await useMultiFileAuthState(carpeta);
  // `account` solo existe después de un emparejamiento completo (QR o código).
  return { state, saveCreds, vinculada: Boolean(state.creds.account && state.creds.me?.id) };
}

/** `grupos`: los únicos grupos cuyos eventos se procesan (hace falta para los reintentos de entrega); el resto se ignora. */
export function crearSocket({ state, saveCreds }, grupos = null) {
  const propios = grupos && new Set(grupos);
  const sock = makeWASocket({
    auth: state, logger: registro(), browser: Browsers.ubuntu('Chrome'),
    autoConnect: false, // el socket se reconecta solo (defaultReconnectPolicy) y se detiene si la sesión ya no sirve
    // La sincronización inicial se deja como viene en Baileys: de ahí saca los identificadores (LID) que necesita para
    // cifrar hacia el grupo, y apagarla toda vuelve inestable la sesión. No se pide el historial completo y nada se guarda aquí.
    markOnlineOnConnect: false, syncFullHistory: false,
    shouldIgnoreJid: (jid) => typeof jid === 'string'
      && (jid.endsWith('@newsletter') || jid.endsWith('@broadcast') || (propios !== null && jid.endsWith('@g.us') && !propios.has(jid))),
  });
  sock.ev.on('creds.update', saveCreds);
  return sock;
}

export const codigoDeCierre = (error) => error?.output?.statusCode;
/** Cierres tras los que reconectar no sirve: hay que volver a vincular o revisar a mano. */
export const cierreDefinitivo = (codigo) => [DisconnectReason.loggedOut, DisconnectReason.forbidden, DisconnectReason.connectionReplaced, DisconnectReason.multideviceMismatch].includes(codigo);

/**
 * Vincula el número. Con `telefono` (solo dígitos, con lada de país) pide un código de 8 caracteres para teclear en el
 * teléfono; sin él, entrega el texto del QR cada vez que cambia. Resuelve cuando la sesión queda abierta.
 */
export async function vincular({ carpeta, telefono, alCodigo, alQr }) {
  const sesion = await abrirSesion(carpeta);
  if (sesion.vinculada) throw new Error('Ya hay una sesión vinculada. Usa «desvincular» antes de vincular otro número.');
  const sock = crearSocket(sesion);
  let pedido = false;
  sock.ev.on('connection.update', (u) => {
    if (!u.qr) return;
    if (!telefono) { alQr(u.qr); return; }
    if (pedido) return;
    pedido = true;
    sock.requestPairingCode(telefono).then(alCodigo, (e) => { void sock.destroy(new Error(`WhatsApp rechazó el código: ${e.message}`)); });
  });
  try {
    await sock.connect();
    await new Promise((r) => setTimeout(r, 5000)); // deja que terminen de guardarse las llaves
    return { yo: jidNormalizedUser(sock.user?.id) };
  } catch (e) {
    await rm(carpeta, { recursive: true, force: true }); // un intento a medias no debe quedar como sesión
    throw e;
  } finally {
    await sock.destroy().catch(() => {});
  }
}

/** Cierra la sesión en WhatsApp (desaparece de «Dispositivos vinculados») y borra las llaves locales. */
export async function desvincular(carpeta) {
  const sesion = await abrirSesion(carpeta);
  if (sesion.vinculada) {
    const sock = crearSocket(sesion);
    try { await sock.connect(); await sock.logout(); } catch { /* si ya no conecta, basta con borrar lo local */ } finally { await sock.destroy().catch(() => {}); }
  }
  await rm(carpeta, { recursive: true, force: true });
}

const mismo = (a, b) => Boolean(a && b) && jidNormalizedUser(a) === jidNormalizedUser(b);
/** Datos de un grupo que le importan al bot: si está dentro, si es admin y si solo los admins pueden escribir. */
export function resumirGrupo(meta, yo) {
  const mio = (meta.participants ?? []).find((p) => [p.id, p.lid, p.phoneNumber].some((x) => mismo(x, yo?.id) || mismo(x, yo?.lid)));
  const admin = Boolean(mio && (mio.admin || mio.isAdmin || mio.isSuperAdmin));
  return { jid: meta.id, nombre: meta.subject, integrantes: meta.size ?? meta.participants?.length ?? 0, dentro: Boolean(mio), admin,
    soloAdmins: Boolean(meta.announce), puedePublicar: Boolean(mio) && (!meta.announce || admin) };
}

export async function gruposDelNumero(sock) {
  const todos = await sock.groupFetchAllParticipating();
  return Object.values(todos).map((m) => resumirGrupo(m, sock.user)).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

/** Manda una foto con su texto. Resuelve con el id del mensaje; lanza si WhatsApp no lo aceptó a tiempo. */
export async function enviarFoto(sock, jid, foto, texto) {
  const enviado = await Promise.race([
    sock.sendMessage(jid, { image: foto, caption: texto }),
    new Promise((_, rechazar) => setTimeout(() => rechazar(new Error('El envío tardó más de 90 s.')), 90_000).unref()),
  ]);
  if (!enviado?.key?.id) throw new Error('WhatsApp no confirmó el envío.');
  return enviado.key.id;
}
