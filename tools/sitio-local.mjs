// Servidor de desarrollo del sitio con el monedero (#1201). Sin dependencias (Node 24; necesita `npm ci` en app/).
//
//   node tools/sitio-local.mjs [site/public] [--port 8790]
//   node tools/sitio-local.mjs --prueba
//
// - Sirve la carpeta del sitio en 0.0.0.0 (para abrirlo desde el celular en la misma red).
// - Catálogo real de SOLO LECTURA (GET /api/catalogo*); los eventos de medición se contestan aquí.
// - /api/portal/*: el Worker REAL de app/ con SQLite en memoria, en el puerto siguiente para ejercer CORS.
// - Firebase falso: no sale ningún SMS, el código siempre es 123456. Nada se guarda al apagar.
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOGO = 'https://dolarones.eldolaron.com';
const SITIO = 'https://eldolaron.com';
const HOST_PORTAL = 'portal.prueba';
const PROYECTO = 'prueba-local';
const SOCIA = '4445550001';
const SOCIO_BASES_VIEJAS = '4445550002';
const TIPOS = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain',
};

/* ---------- Firebase falso (lo que usa app/public/portal.js) ---------- */

// Ojo: por http://192.168… no hay contexto seguro; nada de crypto.subtle ni crypto.randomUUID aquí.
const FALSO_APP = `export const initializeApp = (config) => ({ config });`;
const FALSO_AUTH = `
const LLAVE = 'firebase-falso-telefono';
const PROYECTO = '${PROYECTO}';
const b64 = (x) => btoa(JSON.stringify(x)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
const fallo = (code, message) => Object.assign(new Error(message), { code });
const usuario = (telefono) => {
  const uid = 'local-' + telefono.slice(3);
  return { uid, phoneNumber: telefono, async getIdToken() {
    const ya = Math.floor(Date.now() / 1000) - 300; // margen si el reloj del celular va adelantado
    return b64({ alg: 'RS256' }) + '.' + b64({ aud: PROYECTO, iss: 'https://securetoken.google.com/' + PROYECTO, sub: uid,
      exp: ya + 3900, iat: ya, auth_time: ya, phone_number: telefono, firebase: { sign_in_provider: 'phone' } }) + '.firma';
  } };
};
let auth;
const avisar = () => auth.oyentes.forEach((f) => f(auth.currentUser));
const entrar = (telefono) => {
  telefono ? localStorage.setItem(LLAVE, telefono) : localStorage.removeItem(LLAVE);
  auth.currentUser = telefono ? usuario(telefono) : null;
  avisar();
};
export function getAuth() {
  if (!auth) {
    const telefono = localStorage.getItem(LLAVE);
    auth = { currentUser: telefono ? usuario(telefono) : null, oyentes: new Set() };
  }
  return auth;
}
// ponytail: la sesión siempre queda en localStorage; «no recordarme» no se simula.
export const browserLocalPersistence = 'local';
export const browserSessionPersistence = 'session';
export async function setPersistence() {}
export class RecaptchaVerifier { async render() { return 0; } async verify() { return 'ok'; } clear() {} }
export async function signInWithPhoneNumber(_auth, telefono) {
  if (!/^\\+52\\d{10}$/.test(telefono)) throw fallo('auth/invalid-phone-number', 'Número inválido.');
  return { async confirm(codigo) {
    if (codigo !== '123456') throw fallo('auth/invalid-verification-code', 'Código incorrecto.');
    entrar(telefono);
    return { user: auth.currentUser };
  } };
}
export function onAuthStateChanged(a, f) {
  a.oyentes.add(f);
  queueMicrotask(() => f(a.currentUser));
  return () => a.oyentes.delete(f);
}
export async function signOut() { entrar(null); }
`;
const FALSOS = { '/__falso/firebase-app.js': FALSO_APP, '/__falso/firebase-auth.js': FALSO_AUTH };

/* ---------- reescritura de los .js del sitio ---------- */

/** Solo las constantes que son base de API; los enlaces visibles al portal (PORTAL, href) no se tocan. */
function reescribir(js, apiPortal) {
  return js
    // catalogo.js, stickers.js, aparador.js (API), enlaces.js (API_DEFAULT) y mayoreo.js (ternario): mismo origen.
    .replace(/(\bconst API(?:_DEFAULT)?\s*=\s*[^;\n]*?)"https:\/\/dolarones\.eldolaron\.com"/g, '$1""')
    .replace(/(\bconst API_PORTAL\s*=\s*)"https:\/\/dolarones\.eldolaron\.com"/g, `$1"${apiPortal}"`)
    .replace(/https:\/\/www\.gstatic\.com\/firebasejs\/[^/"'`]+\/(firebase-(?:app|auth)\.js)/g, '/__falso/$1');
}

/* ---------- el Worker real con base en memoria ---------- */

async function monedero() {
  process.chdir(path.join(RAIZ, 'app')); // prueba-d1.ts lee schema.sql y las migraciones desde aquí
  const { tienda } = await import('../app/src/prueba-d1.ts');
  const { default: worker } = await import('../app/src/worker.ts');
  const { codigoReferido } = await import('../app/src/referidos.ts');
  const { db, env, ctx } = tienda();
  const bases = /"BASES_APROBADAS_VERSION":\s*"([^"]+)"/.exec(readFileSync('wrangler.jsonc', 'utf8'))?.[1] ?? 'prueba-local';
  delete env.PORTAL_BASES_TEXTO; // sin los textos sintéticos, el Worker sirve las bases y el aviso de legal.ts
  delete env.PORTAL_AVISO_TEXTO;
  Object.assign(env, {
    HOST_PORTAL, FIREBASE_PROJECT_ID: PROYECTO, FIREBASE_WEB_API_KEY: 'clave-local', BASES_APROBADAS_VERSION: bases,
    PROMOCION_INICIO: '2020-01-01T00:00:00Z', PORTAL_REGISTRO_ABIERTO: 'si', REFERIDOS_ABIERTO: 'si', PREMIOS_APERTURA: '',
  });

  // Solo se intercepta la validación del token contra Google; los demás fetch siguen normales.
  const fetchReal = globalThis.fetch;
  globalThis.fetch = async (url, opciones) => {
    if (!String(url).startsWith('https://identitytoolkit.googleapis.com/v1/accounts:lookup')) return fetchReal(url, opciones);
    const claims = JSON.parse(Buffer.from(JSON.parse(opciones.body).idToken.split('.')[1], 'base64url').toString());
    return Response.json({ users: [{ localId: claims.sub, phoneNumber: claims.phone_number }] });
  };

  const DIA = 86_400_000;
  const fecha = (dias) => new Date(Date.now() + dias * DIA).toISOString();
  const socio = (id, numero, nombre, telefono, version) => db.prepare(`insert into clientes
    (id, numero, nombre, telefono, bases_version, bases_aceptadas_en, registrado_por, creado_en, auth_uid)
    values (?, ?, ?, ?, ?, ?, 'portal', ?, ?)`)
    .run(id, numero, nombre, telefono, version, fecha(-30), fecha(-30), `local-${telefono}`);
  const lote = (cliente, importe, desde) => db.prepare(`insert into dolarones_lotes
    (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
    values (?, ?, 'compra', null, ?, ?, ?, ?, ?)`)
    .run(crypto.randomUUID(), cliente, importe, importe, desde, fecha(360), fecha(-10));
  socio('socia-de-prueba', 1, 'Socia de prueba', SOCIA, bases);
  lote('socia-de-prueba', 145_00, fecha(-9));
  lote('socia-de-prueba', 20_00, fecha(1)); // por liberar
  socio('socio-bases-viejas', 2, 'Socio de prueba', SOCIO_BASES_VIEJAS, 'version-anterior');
  lote('socio-bases-viejas', 30_00, fecha(-9));

  return {
    referido: codigoReferido(1),
    responder: (request) => worker.fetch(request, env, ctx),
  };
}

/* ---------- servidores ---------- */

const cuerpoDe = async (req) => {
  const partes = [];
  let total = 0;
  for await (const parte of req) {
    if ((total += parte.length) > 65_536) throw new Error('cuerpo demasiado grande');
    partes.push(parte);
  }
  return Buffer.concat(partes);
};

const escuchar = (atender, puerto) => new Promise((ok, mal) => {
  const servidor = http.createServer((req, res) => atender(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`Error del servidor local: ${error.message}`);
  }));
  servidor.once('error', mal);
  servidor.listen(puerto, '0.0.0.0', () => ok(servidor));
});

async function arrancar(carpeta, puerto) {
  const sitio = path.resolve(carpeta);
  if (!(await stat(sitio).catch(() => null))?.isDirectory()) throw new Error(`No existe la carpeta del sitio: ${sitio}`);
  const { responder, referido } = await monedero();
  let puertoPagina = puerto;
  let puertoApi = 0;

  // El portal: la página local se presenta ante el Worker como https://eldolaron.com, para ejercer su CORS de verdad.
  const portal = await escuchar(async (req, res) => {
    const headers = new Headers(Object.entries(req.headers).filter(([, v]) => typeof v === 'string'));
    const origen = headers.get('origin');
    const nombre = new URL(`http://${req.headers.host}`).hostname;
    const local = origen === `http://${nombre}:${puertoPagina}`;
    if (local) headers.set('origin', SITIO);
    const sinCuerpo = req.method === 'GET' || req.method === 'HEAD';
    const r = await responder(new Request(`https://${HOST_PORTAL}${req.url}`, {
      method: req.method, headers, body: sinCuerpo ? undefined : await cuerpoDe(req),
    }));
    const salida = Object.fromEntries(r.headers);
    delete salida['strict-transport-security'];
    if (local && salida['access-control-allow-origin'] === SITIO) salida['access-control-allow-origin'] = origen;
    res.writeHead(r.status, salida);
    res.end(Buffer.from(await r.arrayBuffer()));
  }, puerto ? puerto + 1 : 0);
  puertoApi = portal.address().port;

  const pagina = await escuchar(async (req, res) => {
    const enviar = (status, tipo, cuerpo) => {
      res.writeHead(status, { 'content-type': `${tipo}; charset=utf-8`, 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : cuerpo);
    };
    const url = new URL(req.url, `http://${req.headers.host}`);
    let ruta;
    try { ruta = decodeURIComponent(url.pathname); } catch { return enviar(400, 'text/plain', 'Ruta inválida'); }

    // La medición nunca sale a internet.
    if (ruta === '/api/catalogo/evento') { res.writeHead(204); return res.end(); }
    if (req.method !== 'GET' && req.method !== 'HEAD') return enviar(405, 'text/plain', 'Método no permitido');
    if (FALSOS[ruta]) return enviar(200, 'text/javascript', FALSOS[ruta]);
    if (ruta === '/api/catalogo' || ruta.startsWith('/api/catalogo/')) {
      const destino = new URL(url.pathname + url.search, CATALOGO);
      destino.searchParams.delete('registrar'); // no contar búsquedas de prueba
      const r = await fetch(destino, { method: req.method, headers: { accept: req.headers.accept ?? '*/*' } });
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }

    let archivo = path.join(sitio, ruta === '/' ? 'index.html' : ruta);
    if (!archivo.startsWith(sitio + path.sep)) return enviar(403, 'text/plain', 'Prohibido');
    let datos = await stat(archivo).catch(() => null);
    if (!datos && !path.extname(archivo)) datos = await stat(archivo += '.html').catch(() => null);
    if (!datos?.isFile()) return enviar(404, 'text/plain', 'No encontrado');
    const extension = path.extname(archivo).toLowerCase();
    const tipo = TIPOS[extension] ?? 'application/octet-stream';
    if (extension === '.js') return enviar(200, tipo, reescribir(await readFile(archivo, 'utf8'), `http://${url.hostname}:${puertoApi}`));
    enviar(200, tipo, await readFile(archivo));
  }, puerto);
  puertoPagina = pagina.address().port;

  return { puertoPagina, puertoApi, referido, sitio, cerrar: () => { pagina.close(); portal.close(); } };
}

/* ---------- autoprueba ---------- */

async function probar(carpeta) {
  const s = await arrancar(carpeta, 0);
  const pagina = `http://127.0.0.1:${s.puertoPagina}`;
  const api = `http://127.0.0.1:${s.puertoApi}`;

  // El mismo Firebase falso que carga el navegador.
  const memoria = new Map();
  globalThis.localStorage = { getItem: (k) => memoria.get(k) ?? null, setItem: (k, v) => memoria.set(k, v), removeItem: (k) => memoria.delete(k) };
  const sdk = await import(`data:text/javascript,${encodeURIComponent(FALSO_AUTH)}`);
  const auth = sdk.getAuth();
  const entrar = async (telefono) => {
    const confirmacion = await sdk.signInWithPhoneNumber(auth, `+52${telefono}`);
    await assert.rejects(confirmacion.confirm('000000'), { code: 'auth/invalid-verification-code' });
    await confirmacion.confirm('123456');
    return auth.currentUser.getIdToken();
  };
  const pedir = async (ruta, token, { method = 'GET', body, origen = pagina } = {}) => {
    const previa = await fetch(`${api}${ruta}`, { method: 'OPTIONS', headers: { origin: origen, 'access-control-request-method': method } });
    assert.equal(previa.status, 204, `preflight ${ruta}`);
    assert.equal(previa.headers.get('access-control-allow-origin'), origen);
    const r = await fetch(`${api}${ruta}`, {
      method, headers: { origin: origen, 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    assert.equal(r.headers.get('access-control-allow-origin'), origen, `CORS ${ruta}`);
    return { status: r.status, cuerpo: await r.json() };
  };

  const config = await pedir('/api/portal/config');
  assert.ok(config.cuerpo.firebase && config.cuerpo.registro_abierto && config.cuerpo.referidos && config.cuerpo.bases);
  const token = await entrar(SOCIA);
  const yo = await pedir('/api/portal/yo', token);
  assert.equal(yo.cuerpo.nombre, 'Socia de prueba');
  assert.equal(yo.cuerpo.bases_version, config.cuerpo.bases_version);
  const saldo = await pedir('/api/portal/saldo', token);
  assert.equal(saldo.cuerpo.disponible_total, 145_00);
  assert.equal(saldo.cuerpo.por_liberar, 20_00);
  const codigo = await pedir('/api/portal/codigo', token, { method: 'POST', body: {} });
  assert.equal(codigo.status, 201);
  assert.match(codigo.cuerpo.codigo, /^DC-/);

  const viejo = await entrar(SOCIO_BASES_VIEJAS);
  assert.equal((await pedir('/api/portal/codigo', viejo, { method: 'POST', body: {} })).status, 409);
  const acepta = { acepta_bases: true, bases_version: config.cuerpo.bases_version };
  assert.equal((await pedir('/api/portal/codigo', viejo, { method: 'POST', body: acepta })).status, 201);

  const nuevo = await entrar('4445550009');
  assert.equal((await pedir('/api/portal/yo', nuevo)).status, 404);
  const alta = await pedir('/api/portal/registro', nuevo, { method: 'POST', body: {
    nombre: 'Alta de prueba', declara_mayor_edad: true, referido_codigo: s.referido, ...acepta } });
  assert.equal(alta.status, 200, JSON.stringify(alta.cuerpo));
  assert.equal(alta.cuerpo.referido_otorgado, 50_00);

  const ajeno = await fetch(`${api}/api/portal/config`, { headers: { origin: 'http://ajeno.ejemplo' } });
  assert.equal(ajeno.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${pagina}/api/catalogo/evento`, { method: 'POST', body: '{}' })).status, 204);
  assert.match(await (await fetch(`${pagina}/__falso/firebase-app.js`)).text(), /initializeApp/);
  assert.equal(
    reescribir('const API = "https://dolarones.eldolaron.com"; const API_PORTAL = "https://dolarones.eldolaron.com"; const PORTAL = "https://dolarones.eldolaron.com"; import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js")', 'http://x:1'),
    'const API = ""; const API_PORTAL = "http://x:1"; const PORTAL = "https://dolarones.eldolaron.com"; import("/__falso/firebase-auth.js")');
  s.cerrar();
  console.log('Autoprueba del servidor local: correcta.');
}

/* ---------- arranque ---------- */

const args = process.argv.slice(2);
const i = args.indexOf('--port');
const puerto = i < 0 ? 8790 : Number(args.splice(i, 2)[1]);
const prueba = args.includes('--prueba');
const carpeta = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(RAIZ, 'site', 'public'));

if (prueba) {
  await probar(carpeta);
  process.exit(0);
}
if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65534) throw new Error('--port debe ser un número de puerto.');
const s = await arrancar(carpeta, puerto);
const redes = Object.values(os.networkInterfaces()).flat().filter((n) => n.family === 'IPv4' && !n.internal);
console.log(`Sitio: ${s.sitio}
Computadora: http://localhost:${s.puertoPagina}
${redes.map((n) => `Celular:     http://${n.address}:${s.puertoPagina}`).join('\n')}
API del portal (CORS): puerto ${s.puertoApi}

Datos de prueba (en memoria; se borran al apagar). El código SMS siempre es 123456.
  ${SOCIA}  Socia de prueba: 145 D disponibles y 20 D por liberar, bases vigentes
  ${SOCIO_BASES_VIEJAS}  Socio que aceptó unas bases anteriores (30 D)
  cualquier otro número de 10 dígitos: alta nueva
  Código de invitación: ${s.referido}`);
