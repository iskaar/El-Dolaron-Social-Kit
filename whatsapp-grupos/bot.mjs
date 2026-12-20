#!/usr/bin/env node
// Bot de grupos de El Dolarón: publica las piezas nuevas del catálogo público en el grupo de WhatsApp de cada tienda.
// Uso: node bot.mjs <simular | vincular [telefono] | grupos [--guardar] [--prueba "<nombre>"] | probar | iniciar | desvincular>   (ver README.md)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { bajarFoto, piezasNuevas, piezaVigente } from './catalogo.mjs';
import { carpetaDatos, destinos, leerConfig, TIENDAS, validarConfig } from './config.mjs';
import { anotar, guardarEstado, leerEstado, podar, rutaEstado } from './estado.mjs';
import { avisoInterruptor, candidatas, desfaseMaxMs, horaTienda, leToca, resumenTienda } from './plan.mjs';
import { textoPieza } from './texto.mjs';

const CADA_MS = 60_000;             // cada cuánto revisa si a algún grupo le toca
const LECTURA_MIN_MS = 5 * 60_000;  // el catálogo se lee como mucho cada 5 minutos (es lo que dura su caché)
const FALLOS_MAX = 3;               // tras 3 fallos seguidos una pieza se deja hasta el siguiente arranque
const NECESITA_PERSONA = 2;         // código de salida: systemd NO reinicia (falta vincular, config mal o sesión cerrada)

const hora = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Mexico_City' });
const decir = (...a) => console.log(`[${hora()}]`, ...a);
class Detener extends Error {}
const carpetaSesion = (carpeta) => join(carpeta, 'sesion');
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

async function configParaSimular(carpeta) {
  try { return await leerConfig(carpeta); } catch (e) {
    const ejemplo = JSON.parse(await readFile(new URL('./config.ejemplo.json', import.meta.url), 'utf8'));
    decir(`Sin config utilizable (${e.message.split('\n')[0]}); simulo con config.ejemplo.json.`);
    return validarConfig({ ...ejemplo, grupo_prueba: '000000000000@g.us' });
  }
}

/** Sin WhatsApp: qué saldría y cuándo, con el catálogo real y lo ya publicado. */
async function simular() {
  const carpeta = carpetaDatos();
  const config = await configParaSimular(carpeta);
  const estado = await leerEstado(rutaEstado(carpeta, config.modo));
  const ahora = new Date();
  const { piezas, activo } = await piezasNuevas(config);
  decir(`Interruptor de /cm: ${activo ? 'ENCENDIDO (el bot publicaría)' : 'APAGADO (el bot no publica; abajo, lo que saldría si se enciende)'}.`);
  decir(`Modo ${config.modo}. ${piezas.length} piezas llegadas en ${config.dias} día(s). Horario ${hhmm(config.desde)}–${hhmm(config.hasta)}, hasta ${config.maxPorDia} al día por grupo, ${config.minutosEntre} min entre una y otra, orden por ${config.orden}.`);
  for (const tienda of TIENDAS) {
    const lista = candidatas(piezas, estado, tienda, config);
    const { hoyPublicadas } = resumenTienda(estado, tienda, ahora);
    console.log(`\n== ${tienda}: ${lista.length} por publicar · hoy van ${hoyPublicadas}/${config.maxPorDia} · ${leToca(estado, tienda, config, ahora) ? 'le toca ahora' : 'ahora no le toca'}`);
    for (const p of lista.slice(0, 3)) console.log(`\n${textoPieza(p, { modo: config.modo, tienda, asistente: config.asistente })}\n(foto: ${p.foto})`);
  }
}

async function cmdVincular(telefono) {
  if (telefono !== undefined && !/^\d{11,15}$/.test(telefono)) throw new Detener('El teléfono va solo con dígitos y lada de país, por ejemplo 5214441234567.');
  const { vincular } = await import('./whatsapp.mjs');
  const carpeta = carpetaDatos();
  await mkdir(carpeta, { recursive: true, mode: 0o700 });
  decir('En el teléfono del bot: WhatsApp → Dispositivos vinculados → Vincular un dispositivo.');
  const { yo } = await vincular({
    carpeta: carpetaSesion(carpeta), telefono,
    alCodigo: (codigo) => decir(`Elige «Vincular con el número de teléfono» y escribe este código: ${codigo.slice(0, 4)}-${codigo.slice(4)}`),
    alQr: async (qr) => { const { default: q } = await import('qrcode-terminal'); decir('Escanea este código (se renueva solo):'); q.generate(qr, { small: true }); },
  });
  decir(`Vinculado: ${yo.split('@')[0]}. Sigue «node bot.mjs grupos».`);
}

async function conSocket(grupos, tarea) {
  const { abrirSesion, crearSocket } = await import('./whatsapp.mjs');
  const sesion = await abrirSesion(carpetaSesion(carpetaDatos()));
  if (!sesion.vinculada) throw new Detener('Aún no hay número vinculado. Corre «node bot.mjs vincular».');
  const sock = crearSocket(sesion, grupos);
  try { await sock.connect(); return await tarea(sock); } finally { await sock.destroy().catch(() => {}); }
}

/**
 * Lista los grupos del número con su identificador. Con --guardar escribe en config.json los de las tres tiendas;
 * con --prueba "<nombre>" escribe como grupo de prueba el grupo del número que se llama así.
 */
async function cmdGrupos(guardar, nombrePrueba) {
  const { GRUPOS } = await import('../site/src/grupos.mjs');
  const { gruposDelNumero } = await import('./whatsapp.mjs');
  const carpeta = carpetaDatos();
  const encontrados = {};
  let prueba = null;
  await conSocket(null, async (sock) => {
    const mios = await gruposDelNumero(sock);
    if (nombrePrueba !== undefined) {
      const iguales = mios.filter((g) => g.nombre.trim().toLowerCase() === nombrePrueba.trim().toLowerCase());
      if (iguales.length !== 1) throw new Detener(`Hay ${iguales.length} grupos llamados «${nombrePrueba}»; debe haber exactamente uno.`);
      if (!iguales[0].puedePublicar) throw new Detener(`El bot no puede publicar en «${nombrePrueba}».`);
      prueba = iguales[0].jid;
    }
    console.log(`\nGrupos donde está el número (${mios.length}):`);
    for (const g of mios) console.log(`- ${g.nombre} · ${g.integrantes} integrantes · ${g.jid}${g.puedePublicar ? '' : ' · NO puede publicar (solo admins escriben y el bot no es admin)'}`);
    console.log('\nGrupos de las tiendas (enlaces de site/src/grupos.mjs):');
    for (const [tienda, enlace] of Object.entries(GRUPOS)) {
      try {
        let url = enlace; // Soledad usa un enlace corto del sitio que redirige al de WhatsApp
        if (!url.startsWith('https://chat.whatsapp.com/')) url = (await fetch(url, { redirect: 'manual' })).headers.get('location') ?? '';
        const codigo = /^https:\/\/chat\.whatsapp\.com\/([A-Za-z0-9]{10,40})/.exec(url)?.[1];
        if (!codigo) throw new Error('el enlace no lleva a un grupo');
        const info = await sock.groupGetInviteInfo(codigo);
        const mio = mios.find((g) => g.jid === info.id);
        console.log(`- ${tienda}: «${info.subject}» · ${info.id} · ${mio ? (mio.puedePublicar ? 'el bot está dentro y puede publicar' : 'el bot está dentro pero NO puede publicar: hazlo admin') : 'el bot NO está en el grupo: agrégalo'}`);
        if (mio?.puedePublicar) encontrados[tienda] = info.id;
      } catch (e) { console.log(`- ${tienda}: no se pudo consultar (${e.message})`); }
    }
  });
  if (!guardar && !prueba) { console.log('\nCon «--guardar» escribo en config.json los grupos de tienda donde el bot ya puede publicar; con «--prueba "<nombre>"», el grupo de prueba.'); return; }
  const ruta = join(carpeta, 'config.json');
  const crudo = JSON.parse(await readFile(ruta, 'utf8'));
  if (guardar) crudo.grupos = { ...crudo.grupos, ...encontrados };
  if (prueba) crudo.grupo_prueba = prueba;
  await writeFile(ruta, `${JSON.stringify(crudo, null, 2)}\n`, { mode: 0o600 });
  if (prueba) decir(`Grupo de prueba guardado en ${ruta}.`);
  if (guardar) decir(`Grupos de tienda guardados en ${ruta}: ${Object.keys(encontrados).join(', ') || 'ninguno (el bot aún no puede publicar en ningún grupo de tienda)'}.`);
}

/** Manda YA una pieza al grupo de prueba, sin horario ni tope y sin anotarla como publicada. */
async function cmdProbar() {
  const config = await leerConfig();
  if (!config.grupoPrueba) throw new Detener('Falta "grupo_prueba" en config.json.');
  const { enviarFoto } = await import('./whatsapp.mjs');
  const { piezas, activo } = await piezasNuevas(config);
  if (!activo) decir('Aviso: el interruptor de /cm está APAGADO (o no se pudo leer); «probar» manda la pieza de todos modos porque es manual.');
  const tienda = TIENDAS.find((t) => piezas.some((p) => p.tiendas.includes(t)));
  if (!tienda) throw new Detener('El catálogo no trae piezas nuevas para probar.');
  const [pieza] = candidatas(piezas, { publicadas: {} }, tienda, config);
  const foto = await bajarFoto(pieza.foto);
  await conSocket([config.grupoPrueba], (sock) => enviarFoto(sock, config.grupoPrueba, foto, textoPieza(pieza, { modo: 'prueba', tienda, asistente: config.asistente })));
  decir(`Enviada ${pieza.codigo} al grupo de prueba.`);
}

async function iniciar() {
  const carpeta = carpetaDatos();
  const config = await leerConfig(carpeta);
  const { abrirSesion, crearSocket, enviarFoto, cierreDefinitivo, codigoDeCierre, resumirGrupo } = await import('./whatsapp.mjs');
  const sesion = await abrirSesion(carpetaSesion(carpeta));
  if (!sesion.vinculada) throw new Detener('Aún no hay número vinculado. Corre «node bot.mjs vincular».');
  const ruta = rutaEstado(carpeta, config.modo);
  let estado = await leerEstado(ruta);
  const dest = destinos(config);
  const sock = crearSocket(sesion, dest.map((d) => d.jid));
  const desfase = {}, fallos = new Map(), descartadas = Object.fromEntries(TIENDAS.map((t) => [t, new Set()]));
  let piezas = [], leidoEn = 0, ultimoCierre, ocupado = false, activoVisto;
  const interruptor = (activo) => { const aviso = avisoInterruptor(activoVisto, activo); activoVisto = activo; if (aviso) decir(aviso); return activo; };

  sock.ev.on('connection.update', (u) => {
    if (u.connection === 'open') decir('Conectado a WhatsApp.');
    if (u.connection === 'close') { ultimoCierre = codigoDeCierre(u.lastDisconnect?.error); decir(`Conexión cerrada (${ultimoCierre ?? 'sin código'}).`); }
  });
  const salir = async (codigo) => { await sock.destroy().catch(() => {}); process.exit(codigo); };
  process.on('SIGTERM', () => { decir('Deteniendo.'); void salir(0); });
  process.on('SIGINT', () => void salir(0));

  try { await sock.connect(); } catch (e) {
    const codigo = codigoDeCierre(e);
    if (cierreDefinitivo(codigo)) throw new Detener(`WhatsApp cerró la sesión (${codigo}). Hay que volver a vincular el número.`);
    throw e;
  }
  for (const jid of new Set(dest.map((d) => d.jid))) { // aviso temprano: un grupo donde no puede escribir fallaría en cada intento
    const g = resumirGrupo(await sock.groupMetadata(jid), sock.user);
    if (!g.puedePublicar) { await sock.destroy().catch(() => {}); throw new Detener(`El bot no puede publicar en «${g.nombre}»: ${g.dentro ? 'solo los admins escriben y no es admin' : 'no está en el grupo'}.`); }
  }
  decir(`Modo ${config.modo}. Publico ${dest.map((d) => d.tienda).join(', ')} de ${hhmm(config.desde)} a ${hhmm(config.hasta)}, hasta ${config.maxPorDia} al día por grupo.`);

  const ciclo = async () => {
    const estadoSocket = sock.getStatus();
    if (estadoSocket === 'closed' || estadoSocket === 'destroyed') { // dejó de reconectar: la sesión ya no sirve
      console.error(`WhatsApp cerró la sesión (${ultimoCierre ?? 'sin código'}) y no se puede reconectar. Hay que revisar el número y volver a vincular.`);
      return salir(NECESITA_PERSONA);
    }
    if (estadoSocket !== 'open') return;
    const ahora = new Date();
    const tocan = dest.filter((d) => leToca(estado, d.tienda, config, ahora, desfase[d.tienda] ?? 0));
    if (!tocan.length || ahora.getTime() - leidoEn < LECTURA_MIN_MS) return;
    leidoEn = ahora.getTime();
    const lectura = await piezasNuevas(config);
    piezas = lectura.piezas;
    if (!interruptor(lectura.activo)) return; // apagado desde /cm: sigue conectado y vivo, solo no publica
    for (const d of tocan) {
      const [candidata] = candidatas(piezas, estado, d.tienda, config, descartadas[d.tienda]);
      if (!candidata) continue;
      const clave = `${d.tienda}:${candidata.codigo}`;
      try {
        // Entre la lectura y este momento pudo venderse o apartarse: se vuelve a preguntar por ESTA pieza.
        const { pieza, activo } = await piezaVigente({ catalogo: config.catalogo, codigo: candidata.codigo });
        if (!interruptor(activo)) return; // se apagó desde /cm entre la lectura y este envío
        if (!pieza || !pieza.tiendas.includes(d.tienda)) { descartadas[d.tienda].add(candidata.codigo); decir(`${candidata.codigo} ya no está a la venta en ${d.tienda}; se omite.`); continue; }
        const foto = await bajarFoto(pieza.foto);
        await enviarFoto(sock, d.jid, foto, textoPieza(pieza, { modo: config.modo, tienda: d.tienda, asistente: config.asistente }));
        estado = podar(anotar(estado, d.tienda, pieza.codigo, new Date()), ahora);
        await guardarEstado(ruta, estado);
        desfase[d.tienda] = Math.floor(Math.random() * desfaseMaxMs(config));
        decir(`Publicada ${pieza.codigo} en ${d.tienda} (${resumenTienda(estado, d.tienda, new Date()).hoyPublicadas}/${config.maxPorDia} hoy).`);
      } catch (e) {
        const n = (fallos.get(clave) ?? 0) + 1;
        fallos.set(clave, n);
        if (n >= FALLOS_MAX) descartadas[d.tienda].add(candidata.codigo);
        console.error(`[${hora()}] No se pudo publicar ${candidata.codigo} en ${d.tienda} (intento ${n}): ${e.message}`);
      }
    }
  };
  setInterval(() => {
    if (ocupado) return;
    ocupado = true;
    ciclo().catch((e) => console.error(`[${hora()}] Ciclo con error: ${e.message}`)).finally(() => { ocupado = false; });
  }, CADA_MS);
}

const [comando, ...args] = process.argv.slice(2);
const COMANDOS = {
  simular, iniciar, probar: cmdProbar,
  vincular: () => cmdVincular(args[0]),
  grupos: () => cmdGrupos(args.includes('--guardar'), args.includes('--prueba') ? args[args.indexOf('--prueba') + 1] ?? '' : undefined),
  desvincular: async () => { const { desvincular } = await import('./whatsapp.mjs'); await desvincular(carpetaSesion(carpetaDatos())); decir('Sesión cerrada y llaves borradas.'); },
};
if (!COMANDOS[comando]) {
  console.error('Uso: node bot.mjs <simular | vincular [telefono] | grupos [--guardar] [--prueba "<nombre>"] | probar | iniciar | desvincular>');
  process.exit(NECESITA_PERSONA);
}
try {
  await COMANDOS[comando]();
  if (comando !== 'iniciar') process.exit(0);
} catch (e) {
  console.error(e instanceof Detener || /config\.json/.test(e.message) ? e.message : e);
  process.exit(e instanceof Detener || /config\.json/.test(e.message) ? NECESITA_PERSONA : 1);
}
