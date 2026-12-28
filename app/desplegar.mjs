#!/usr/bin/env node
// Despliegue de la app en un comando (#1181):
//   npm run desplegar -- <sandbox|prod> [opciones]
// Hace la receta completa (precondiciones, validación, migraciones pedidas, wrangler deploy, humo HTTP)
// e imprime un renglón por paso. La salida completa de cada comando queda en .wrangler/desplegar/*.log.
//
// No es automatización de publicación: no corre solo. En producción, cada migración y cada despliegue
// crítico necesitan la instrucción explícita de Isaac (app/AGENTS.md). No lee ni guarda credenciales:
// usa la sesión de Wrangler y de gh de la máquina.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ACCESS = /\.cloudflareaccess\.com\//;

// Qué se despliega en cada destino y qué debe contestar después. `config: null` = wrangler.jsonc.
export const DESTINOS = {
  sandbox: {
    worker: 'el-dolaron-sandbox',
    config: 'wrangler.sandbox.jsonc',
    d1: 'el-dolaron-sandbox',
    humo: [
      { nombre: 'catálogo público', url: 'https://sandbox.eldolaron.com/api/catalogo', estado: 200 },
      { nombre: 'API del asistente no expuesta', url: 'https://sandbox.eldolaron.com/api/asistente/productos', estado: 404 },
      { nombre: 'host del equipo detrás de Access', url: 'https://sandbox.viste.com.mx/', estado: 302, ubicacion: ACCESS },
    ],
  },
  prod: {
    worker: 'el-dolaron',
    config: null,
    d1: 'el-dolaron',
    humo: [
      { nombre: 'catálogo público', url: 'https://dolarones.eldolaron.com/api/catalogo', estado: 200 },
      { nombre: 'API del asistente no expuesta', url: 'https://dolarones.eldolaron.com/api/asistente/productos', estado: 404 },
      { nombre: 'host del equipo detrás de Access', url: 'https://escaner.viste.com.mx/', estado: 302, ubicacion: ACCESS },
    ],
  },
};

// El Worker del asistente de WhatsApp (whatsapp/). Solo existe en producción.
export const ASISTENTE = {
  worker: 'el-dolaron-whatsapp',
  config: '../whatsapp/wrangler.jsonc',
  humo: [
    { nombre: 'webhook sin parámetros', url: 'https://whatsapp.eldolaron.com/webhook', estado: 400 },
    { nombre: 'webhook sin firma', url: 'https://whatsapp.eldolaron.com/webhook', metodo: 'POST', estado: 403 },
  ],
};

export const AYUDA = `Uso: npm run desplegar -- <sandbox|prod> [opciones]

  --ensayo                  Hace todo menos migrar y desplegar (wrangler deploy --dry-run).
  --migracion <NNN>         Aplica app/migracion-NNN-*.sql en el D1 del destino antes de desplegar.
                            Se repite o se separa con comas. Si dos archivos comparten número,
                            pídela por nombre: --migracion 108-cobros-point
  --migraciones-aplicadas   Las migraciones nuevas de este commit ya están en el D1 del destino.
  --desde <commit>          Commit del despliegue anterior, cuando su mensaje no lo dice.
  --asistente               Despliega también el Worker de WhatsApp (solo prod).
  --pruebas-locales         Corre npm test y typecheck aunque el CI de GitHub esté verde.
  --sin-pruebas             No valida (solo sandbox).

prod exige árbol limpio y el commit de origin/main. Nunca aplica una migración que no se pidió;
si el commit trae migraciones nuevas sin pedir, se detiene y las nombra.`;

const ALIAS = { sandbox: 'sandbox', prod: 'prod', produccion: 'prod', 'producción': 'prod' };

/** Argumentos de la línea de comandos. Lanza Error con un mensaje para la persona. */
export function leerArgumentos(argv) {
  const o = {
    destino: null, ensayo: false, asistente: false, migraciones: [],
    migracionesAplicadas: false, desde: null, pruebas: 'auto', ayuda: false,
  };
  const conValor = (a, v) => {
    if (!v || v.startsWith('--')) throw new Error(`${a} necesita un valor.`);
    if (a === '--desde') o.desde = v;
    else o.migraciones.push(...v.split(',').map((x) => x.trim()).filter(Boolean));
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const igual = /^(--migracion|--desde)=(.*)$/.exec(a);
    if (a === '--ayuda' || a === '--help' || a === '-h') o.ayuda = true;
    else if (a === '--ensayo') o.ensayo = true;
    else if (a === '--asistente') o.asistente = true;
    else if (a === '--migraciones-aplicadas') o.migracionesAplicadas = true;
    else if (a === '--pruebas-locales') o.pruebas = 'local';
    else if (a === '--sin-pruebas') o.pruebas = 'no';
    else if (igual) conValor(igual[1], igual[2]);
    else if (a === '--migracion' || a === '--desde') conValor(a, argv[++i]);
    else if (a.startsWith('-')) throw new Error(`No conozco la opción ${a}.`);
    else if (o.destino) throw new Error(`Solo un destino por corrida (llegaron «${o.destino}» y «${a}»).`);
    else if (!ALIAS[a.toLowerCase()]) throw new Error(`Destino desconocido «${a}». Usa sandbox o prod.`);
    else o.destino = ALIAS[a.toLowerCase()];
  }
  if (o.ayuda) return o;
  if (!o.destino) throw new Error('Falta el destino: sandbox o prod.');
  if (o.asistente && o.destino !== 'prod') throw new Error('--asistente solo aplica a prod: el asistente no tiene sandbox.');
  if (o.pruebas === 'no' && o.destino !== 'sandbox') throw new Error('--sin-pruebas solo aplica a sandbox.');
  if (o.migraciones.length && o.migracionesAplicadas) throw new Error('Usa --migracion o --migraciones-aplicadas, no las dos.');
  return o;
}

/** El archivo que corresponde a `--migracion <pedido>`: por número (108) o por nombre (108-cobros-point). */
export function elegirMigracion(pedido, archivos) {
  const limpio = String(pedido).replace(/^migracion-/, '').replace(/\.sql$/, '');
  const candidatos = archivos.filter((f) => {
    const m = /^migracion-(\d+)-(.+)\.sql$/.exec(f);
    if (!m) return false;
    return /^\d+$/.test(limpio) ? Number(m[1]) === Number(limpio) : `${m[1]}-${m[2]}` === limpio;
  });
  if (candidatos.length === 1) return candidatos[0];
  if (!candidatos.length) throw new Error(`No existe app/migracion-${limpio}-*.sql.`);
  throw new Error(`Hay ${candidatos.length} migraciones con el número ${limpio}: ${candidatos.join(', ')}. Pide una por nombre, por ejemplo --migracion ${candidatos[0].replace(/^migracion-|\.sql$/g, '')}.`);
}

/** Migraciones que el commit agrega respecto al despliegue anterior y que nadie pidió aplicar. */
export function migracionesPendientes(agregados, elegidas) {
  const pedidas = new Set(elegidas);
  return agregados
    .map((ruta) => ruta.split('/').pop())
    .filter((f) => /^migracion-\d+.*\.sql$/.test(f) && !pedidas.has(f))
    .sort();
}

/** El commit que anotó un despliegue hecho con este script («main ec7f604: asunto»). */
export function commitDeMensaje(mensaje) {
  return /^\S+ ([0-9a-f]{7,40}):/.exec(mensaje ?? '')?.[1] ?? null;
}

export function mensajeDeDespliegue(etiqueta, sha, asunto) {
  return `${etiqueta} ${sha.slice(0, 7)}: ${asunto}`.slice(0, 140);
}

/** La versión que `wrangler deploy` dice haber dejado. */
export function versionDeSalida(salida) {
  return /Current Version ID:\s*([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i.exec(salida ?? '')?.[1] ?? null;
}

/** D1 rechaza algunos comentarios; las migraciones se mandan sin sus renglones de comentario. */
export function sqlSinComentarios(texto) {
  return texto.split(/\r?\n/).filter((l) => !/^\s*--/.test(l)).join('\n').trim() + '\n';
}

/** «3233/3233» a partir del resumen de node --test; null si no lo encuentra. */
export function resumenPruebas(salida) {
  const n = (c) => new RegExp(`^[#ℹ] ${c} (\\d+)`, 'm').exec(salida ?? '')?.[1];
  return n('pass') && n('tests') ? `${n('pass')}/${n('tests')}` : null;
}

/** null si la respuesta es la esperada; si no, qué llegó. */
export function evaluarHumo(esperado, respuesta) {
  if (respuesta.error) return `${esperado.nombre}: sin respuesta (${respuesta.error})`;
  if (respuesta.estado !== esperado.estado) return `${esperado.nombre}: esperaba ${esperado.estado}, llegó ${respuesta.estado}`;
  if (esperado.ubicacion && !esperado.ubicacion.test(respuesta.ubicacion ?? '')) return `${esperado.nombre}: redirige a otro lado (${respuesta.ubicacion || 'sin destino'})`;
  return null;
}

// Los checks de .github/workflows/validate.yml. Los demás (el despliegue del sitio, o el de la app
// cuando este script corre desde deploy-app.yml) no dicen nada sobre si el commit está validado.
const CHECKS_DE_VALIDACION = ['app', 'validate-assets'];

/** El CI de GitHub validó este commit: cada check de validación corrió y todas sus corridas terminaron bien. */
export function ciVerde(checkRuns) {
  if (!Array.isArray(checkRuns)) return false;
  return CHECKS_DE_VALIDACION.every((nombre) => {
    const corridas = checkRuns.filter((r) => r.name === nombre);
    return corridas.length > 0 && corridas.every((r) => r.status === 'completed' && r.conclusion === 'success');
  });
}

/** Lo que se imprime puede acabar en un registro público (Actions): sin direcciones de correo. */
export function sinCorreos(texto) {
  return String(texto ?? '').replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '‹correo›');
}

// ---------------------------------------------------------------------------------------------
// Ejecución. Nada de aquí para abajo corre al importar el archivo desde las pruebas.

const APP = dirname(fileURLToPath(import.meta.url));
const WRANGLER = join(APP, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
let archivoBitacora = null;

class Alto extends Error {
  constructor(paso, texto, detalle = '') { super(texto); this.paso = paso; this.detalle = detalle; }
}

function bitacora(texto) {
  if (archivoBitacora) appendFileSync(archivoBitacora, texto);
}

function correr(cmd, args, { timeout = 300_000 } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: APP, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32' && cmd === 'npm',
  });
  const salida = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  bitacora(`\n$ ${cmd} ${args.join(' ')}\n${salida}${r.error ? `[${r.error.message}]\n` : ''}[salida ${r.status}]\n`);
  return { ok: r.status === 0, salida, stdout: r.stdout ?? '' };
}

const git = (...args) => correr('git', args);
const wrangler = (args, opciones) => correr(process.execPath, [WRANGLER, ...args], opciones);
const cola = (texto, n = 15) => texto.trim().split('\n').slice(-n).join('\n');
const corto = (id) => (id ?? '').slice(0, 8);
const conConfig = (config) => (config ? ['--config', config] : []);
const linea = (marca, etiqueta, texto) => console.log(sinCorreos(`${marca} ${etiqueta}: ${texto}`));

function estadoDespliegue(config) {
  const r = wrangler(['deployments', 'status', '--json', ...conConfig(config)]);
  try {
    const d = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
    return { version: d.versions.find((v) => v.percentage === 100)?.version_id ?? d.versions[0].version_id, mensaje: d.annotations?.['workers/message'] ?? '' };
  } catch {
    return null;
  }
}

async function pedir(c) {
  try {
    const r = await fetch(c.url, { method: c.metodo ?? 'GET', redirect: 'manual', signal: AbortSignal.timeout(20_000), ...(c.metodo === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}) });
    return { estado: r.status, ubicacion: r.headers.get('location') };
  } catch (e) {
    return { error: e?.cause?.code ?? e?.name ?? 'error' };
  }
}

// Un despliegue tarda unos segundos en verse en todos lados: cada comprobación se reintenta.
async function humo(comprobaciones, intentos) {
  const fallos = [];
  for (const c of comprobaciones) {
    let fallo = null;
    for (let i = 0; i < intentos; i++) {
      if (i) await new Promise((ok) => setTimeout(ok, 4000));
      fallo = evaluarHumo(c, await pedir(c));
      if (!fallo) break;
    }
    bitacora(`\nhumo ${c.metodo ?? 'GET'} ${c.url} -> ${fallo ?? 'bien'}\n`);
    if (fallo) fallos.push(fallo);
  }
  return fallos;
}

const regreso = (version, config) => `npx wrangler rollback ${version}${config ? ` --config ${config}` : ''} (en app/)`;

async function desplegarWorker(etiqueta, w, mensaje, o, previo) {
  const r = wrangler(['deploy', ...conConfig(w.config), '--message', mensaje, ...(o.ensayo ? ['--dry-run'] : [])]);
  if (!r.ok) throw new Alto(etiqueta, `wrangler deploy falló; ${w.worker} sigue en ${corto(previo.version)}`, cola(r.salida));
  let nueva = previo.version;
  if (!o.ensayo) {
    nueva = versionDeSalida(r.salida) ?? estadoDespliegue(w.config)?.version;
    if (!nueva) throw new Alto(etiqueta, 'wrangler terminó bien pero no pude leer la versión nueva', cola(r.salida));
  }
  const fallos = await humo(w.humo, o.ensayo ? 1 : 3);
  const versiones = o.ensayo
    ? `${w.worker} sigue en ${corto(previo.version)} (el paquete arma bien)`
    : `${w.worker} ${corto(previo.version)} → ${corto(nueva)}`;
  const vuelta = o.ensayo ? '' : ` · regreso: ${regreso(previo.version, w.config)}`;
  if (fallos.length) throw new Alto(etiqueta, `${versiones} · humo ${w.humo.length - fallos.length}/${w.humo.length}: ${fallos.join('; ')}${vuelta}`);
  linea('✓', etiqueta, `${versiones} · humo ${w.humo.length}/${w.humo.length}${vuelta}`);
}

async function principal(o) {
  const d = DESTINOS[o.destino];
  const avisos = [];
  // En un ensayo, lo que detendría un despliegue real se avisa y se sigue, para ver el resto.
  const detener = (paso, texto, detalle) => {
    if (!o.ensayo) throw new Alto(paso, texto, detalle);
    avisos.push(texto);
    linea('⚠', paso, `${texto} (un despliegue real se detiene aquí)`);
  };

  if (!existsSync(WRANGLER)) throw new Alto('Destino', 'falta Wrangler: corre npm ci en app/');
  const carpeta = join(APP, '.wrangler', 'desplegar');
  mkdirSync(carpeta, { recursive: true });
  archivoBitacora = join(carpeta, `${new Date().toISOString().replace(/[:.]/g, '-')}-${o.destino}${o.ensayo ? '-ensayo' : ''}.log`);

  // 1. Precondiciones: qué commit sale y de dónde.
  const sha = git('rev-parse', 'HEAD').stdout.trim();
  if (!sha) throw new Alto('Destino', 'no pude leer el commit con git');
  const asunto = git('log', '-1', '--format=%s').stdout.trim();
  const rama = git('rev-parse', '--abbrev-ref', 'HEAD').stdout.trim();
  const sucio = git('status', '--porcelain').stdout.trim();
  const remoto = o.destino === 'prod' && git('fetch', '-q', 'origin', 'main').ok ? git('rev-parse', 'origin/main').stdout.trim() : null;
  const etiqueta = remoto === sha ? 'main' : rama === 'HEAD' ? 'commit' : rama;
  linea('✓', 'Destino', `${o.destino} (${d.worker}) · ${etiqueta} ${sha.slice(0, 7)} «${asunto.slice(0, 70)}»${o.ensayo ? ' · ENSAYO: no migra ni despliega' : ''}`);
  if (sucio) detener('Destino', `hay ${sucio.split('\n').length} archivo(s) sin confirmar; lo desplegado no sería el commit ${sha.slice(0, 7)}`, cola(sucio));
  if (o.destino === 'prod') {
    if (!remoto) detener('Destino', 'no pude actualizar origin/main');
    else if (remoto !== sha) detener('Destino', `prod sale de origin/main (${remoto.slice(0, 7)}) y este commit es ${sha.slice(0, 7)}`);
  }

  // 2. Validación: el CI de GitHub para este commit exacto, o las pruebas aquí.
  if (o.pruebas === 'no') {
    linea('⚠', 'Validación', 'omitida (--sin-pruebas)');
  } else {
    let verde = false;
    if (o.pruebas === 'auto' && !sucio) {
      const r = correr('gh', ['api', `repos/{owner}/{repo}/commits/${sha}/check-runs`]);
      try { verde = r.ok && ciVerde(JSON.parse(r.stdout).check_runs); } catch { verde = false; }
    }
    if (verde) {
      linea('✓', 'Validación', 'CI de GitHub verde para este commit');
    } else {
      const pruebas = correr('npm', ['test'], { timeout: 1_200_000 });
      if (!pruebas.ok) throw new Alto('Validación', `npm test falló (${resumenPruebas(pruebas.salida) ?? 'sin resumen'})`, cola(pruebas.salida, 25));
      const tipos = correr('npm', ['run', 'typecheck'], { timeout: 600_000 });
      if (!tipos.ok) throw new Alto('Validación', 'npm run typecheck falló', cola(tipos.salida, 25));
      linea('✓', 'Validación', `pruebas locales ${resumenPruebas(pruebas.salida) ?? 'bien'} y typecheck`);
    }
  }

  // 3. Migraciones: solo las pedidas; las nuevas sin pedir detienen el despliegue.
  const previo = estadoDespliegue(d.config);
  if (!previo) throw new Alto('Migraciones', `no pude leer el despliegue actual de ${d.worker} (¿sesión de Wrangler?)`);
  const archivos = readdirSync(APP).filter((f) => /^migracion-\d+.*\.sql$/.test(f));
  let elegidas;
  try {
    elegidas = [...new Set(o.migraciones.map((m) => elegirMigracion(m, archivos)))].sort();
  } catch (e) {
    throw new Alto('Migraciones', e.message);
  }
  let comparacion = 'sin comparar (--migraciones-aplicadas)';
  if (!o.migracionesAplicadas) {
    const base = o.desde ?? commitDeMensaje(previo.mensaje);
    const sirve = base && git('cat-file', '-e', `${base}^{commit}`).ok && git('merge-base', '--is-ancestor', base, 'HEAD').ok;
    if (sirve) {
      const agregados = git('diff', '--name-only', '--diff-filter=A', '--relative', base, 'HEAD', '--', 'migracion-*.sql').stdout.split('\n').filter(Boolean);
      const faltan = migracionesPendientes(agregados, elegidas).map((f) => f.replace(/^migracion-|\.sql$/g, ''));
      comparacion = `nuevas desde ${base.slice(0, 7)}: ${agregados.length || 'ninguna'}`;
      if (faltan.length) detener('Migraciones', `este commit trae migraciones que no pediste: ${faltan.join(', ')}. Agrega --migracion ${faltan.join(',')} o, si ya están en el D1 de ${o.destino}, --migraciones-aplicadas`);
    } else {
      const porque = base ? `el commit ${base.slice(0, 7)} del despliegue anterior no es antecesor de este` : 'el despliegue anterior no dice de qué commit salió';
      comparacion = `sin comparar (${porque})`;
      if (o.destino === 'prod') detener('Migraciones', `${porque}, así que no sé qué migraciones son nuevas. Agrega --desde <commit> o --migraciones-aplicadas`);
    }
  }
  const nombres = elegidas.map((f) => f.replace(/^migracion-|\.sql$/g, ''));
  if (!elegidas.length) {
    linea('✓', 'Migraciones', `ninguna pedida · ${comparacion}`);
  } else if (o.ensayo) {
    linea('✓', 'Migraciones', `se aplicaría ${nombres.join(', ')} en ${d.d1} · ${comparacion}`);
  } else {
    const hechas = [];
    for (const f of elegidas) {
      const temporal = join(carpeta, `sin-comentarios-${f}`);
      writeFileSync(temporal, sqlSinComentarios(readFileSync(join(APP, f), 'utf8')));
      const r = wrangler(['d1', 'execute', d.d1, '--remote', '--yes', ...conConfig(d.config), '--file', temporal]);
      if (!r.ok) throw new Alto('Migraciones', `${f} falló en ${d.d1}; no se desplegó nada${hechas.length ? ` (ya aplicadas: ${hechas.join(', ')})` : ''}`, cola(r.salida));
      hechas.push(f.replace(/^migracion-|\.sql$/g, ''));
    }
    linea('✓', 'Migraciones', `${hechas.join(', ')} aplicada(s) en ${d.d1} · ${comparacion}`);
  }

  // 4 y 5. Despliegue y humo de la app; después, si se pidió, el asistente.
  const mensaje = mensajeDeDespliegue(etiqueta, sha, asunto);
  await desplegarWorker('App', d, mensaje, o, previo);
  if (o.asistente) {
    const previoAsistente = estadoDespliegue(ASISTENTE.config);
    if (!previoAsistente) throw new Alto('Asistente', `no pude leer el despliegue actual de ${ASISTENTE.worker}; la app ya quedó desplegada`);
    await desplegarWorker('Asistente', ASISTENTE, mensaje, o, previoAsistente);
  }
  if (avisos.length) linea('⚠', 'Ensayo', `${avisos.length} cosa(s) detendrían un despliegue real`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Si quien lee la salida la corta (| head), el despliegue no debe morir a medias: la bitácora queda completa.
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  let o;
  try {
    o = leerArgumentos(process.argv.slice(2));
  } catch (e) {
    console.error(`✗ ${e.message}\n\n${AYUDA}`);
    process.exit(2);
  }
  if (o.ayuda) {
    console.log(AYUDA);
    process.exit(0);
  }
  try {
    await principal(o);
  } catch (e) {
    if (!(e instanceof Alto)) throw e;
    linea('✗', e.paso, e.message);
    if (e.detalle) console.log(sinCorreos(e.detalle).replace(/^/gm, '    '));
    process.exitCode = 1;
  }
  if (archivoBitacora) console.log(`  Bitácora: ${relative(process.cwd(), archivoBitacora) || archivoBitacora}`);
}
