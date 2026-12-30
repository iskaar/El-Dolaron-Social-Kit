// Servidor de desarrollo del sitio con el monedero (#1201). Sin dependencias (Node 24; necesita `npm ci` en app/).
//
//   node tools/sitio-local.mjs [site/public] [--port 8790] [--sin-tarjeta]
//   node tools/sitio-local.mjs --prueba
//
// - Sirve la carpeta del sitio en 0.0.0.0 (para abrirlo desde el celular en la misma red).
// - Catálogo real de SOLO LECTURA (GET /api/catalogo*); los eventos de medición se contestan aquí.
// - /api/portal/*: el Worker REAL de app/ con SQLite en memoria, en el puerto siguiente para ejercer CORS.
// - Firebase falso: no sale ningún SMS, el código siempre es 123456. Nada se guarda al apagar.
// - Compra con tarjeta (#1316) sin cobrar nada: Mercado Pago falso en /__falso/mercadopago, /pedido/<clave> sirve pedido.html y las piezas del
//   catálogo real se siembran (1 en existencia) en la base en memoria. `/__falso/agotar?codigo=ED-…` la vende por fuera. Fuera de la lectura
//   del catálogo, ninguna petición sale a internet.
// - Tarjeta dentro del sitio (#1318): el SDK de Mercado Pago es falso (/__falso/mp-sdk.js) y el nombre del titular decide qué pasa: APRO aprobado,
//   FUND sin saldo, SECU código mal, CONT en revisión, RETO el banco confirma, RETONO el banco niega, CAIDO Mercado Pago responde 500, LENTO
//   tarda 6 s y aprueba. Con --sin-tarjeta no hay llave pública y se ve el flujo de hoy (la página de Mercado Pago).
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
/** Marcador del host en el enlace de pago falso: al responder se cambia por el host desde el que se abrió el sitio. */
const AQUI = 'http://aqui.invalid';
/** Por http en la red local no hay `crypto.randomUUID` (contexto no seguro): respaldo que SOLO pone esta herramienta al servir apartar.js. */
const UUID_SIN_HTTPS = `crypto.randomUUID ??= () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));\n`;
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
/* ---------- Mercado Pago falso en el navegador (#1318): los dos bricks que usa site/public/pago-tarjeta.js ---------- */

const FALSO_MP = `
const el = (tag, props = {}, ...hijos) => { const n = Object.assign(document.createElement(tag), props); n.append(...hijos); return n; };
const campo = (texto, name, value) => el('label', {}, texto, el('input', { name, value, autocomplete: 'off', style: 'display:block;box-sizing:border-box;width:100%;min-height:48px;padding:12px;font-size:16px;border:1px solid #7C8BA8;border-radius:8px' }));
window.MP_DEVICE_SESSION_ID = 'armor.falso';
window.MercadoPago = class {
  constructor(llave, opciones) { this.llave = llave; this.opciones = opciones; }
  bricks() {
    return { create: async (tipo, id, ajustes) => {
      const caja = document.getElementById(id);
      if (!caja) throw new Error('container_not_found');
      (window.__bricks ??= []).push({ tipo, ajustes, llave: this.llave });
      if (tipo === 'cardPayment') {
        const boton = el('button', { type: 'submit', className: 'mp-falso-pagar', textContent: ajustes.customization.visual.texts.formSubmit,
          style: 'min-height:48px;border:0;border-radius:30px;background:#16366B;color:#fff;font-weight:700' });
        const form = el('form', { className: 'mp-falso', style: 'display:grid;gap:10px' }, campo('Número de tarjeta', 'numero', '4242 4242 4242 4242'),
          campo('Vencimiento', 'vence', '11/30'), campo('Código', 'codigo', '123'), campo('Titular', 'titular', ''), boton);
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          boton.disabled = true;
          const titular = form.elements.titular.value.trim().toUpperCase().replace(/[^A-Z]/g, '') || 'APRO';
          try { await ajustes.callbacks.onSubmit({ token: 'TOK-' + titular + '-' + Date.now() + Math.floor(Math.random() * 1e6), payment_method_id: 'visa', issuer_id: '25',
            installments: 1, transaction_amount: ajustes.initialization.amount, payer: ajustes.initialization.payer }); }
          finally { boton.disabled = false; }
        });
        caja.append(form);
      } else {
        const pago = ajustes.initialization.paymentId;
        const boton = el('button', { type: 'button', className: 'mp-falso-banco', textContent: 'Confirmar con el banco (falso)',
          style: 'min-height:48px;width:100%;border:1px solid #16366B;border-radius:8px;background:#fff;color:#16366B' });
        boton.addEventListener('click', async () => { await fetch('/__falso/reto?pago=' + pago); postMessage({ status: 'COMPLETE' }, location.origin); });
        caja.append(el('p', { textContent: 'Página de tu banco (de mentira).' }), boton);
      }
      setTimeout(() => ajustes.callbacks.onReady(), 150);
      return { unmount: () => caja.replaceChildren() };
    } };
  }
};
`;
const FALSOS = { '/__falso/firebase-app.js': FALSO_APP, '/__falso/firebase-auth.js': FALSO_AUTH, '/__falso/mp-sdk.js': FALSO_MP };

/* ---------- reescritura de los .js del sitio ---------- */

/** Solo las constantes que son base de API; los enlaces visibles al portal (PORTAL, href) no se tocan. */
function reescribir(js, apiPortal) {
  return js
    // catalogo.js, stickers.js, aparador.js (API), enlaces.js (API_DEFAULT) y mayoreo.js (ternario): mismo origen.
    .replace(/(\bconst API(?:_DEFAULT)?\s*=\s*[^;\n]*?)"https:\/\/dolarones\.eldolaron\.com"/g, '$1""')
    .replace(/(\bconst API_PORTAL\s*=\s*)"https:\/\/dolarones\.eldolaron\.com"/g, `$1"${apiPortal}"`)
    // El pago falso es http: el filtro «solo https» de apartar.js, pedidos-por-pagar.js y ticket-cliente.js se abre aquí y solo aquí.
    .replaceAll('/^https:\\/\\//', '/^https?:\\/\\//')
    .replaceAll('https://sdk.mercadopago.com/js/v2', '/__falso/mp-sdk.js')
    .replace(/https:\/\/www\.gstatic\.com\/firebasejs\/[^/"'`]+\/(firebase-(?:app|auth)\.js)/g, '/__falso/$1');
}

/* ---------- el Worker real con base en memoria ---------- */

async function monedero({ sinTarjeta = false } = {}) {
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
    MP_LLAVE_PUBLICA: sinTarjeta ? '' : 'TEST-falsa-para-pruebas', MP_ACCESS_TOKEN: 'mentira', MP_FIRMA_SECRETA: 'mentira', MP_RUTA_NOTIFICACIONES: 'mentira', COMPRA_EN_SITIO: 'si',
  });

  // Mercado Pago de mentira: las mismas formas que usa app/src/mercadopago.ts, en memoria.
  const cobros = new Map(), pagos = new Map(), llaves = new Map();

  // Cobro con token (#1318): el titular, que viaja en el token falso, decide. La misma `x-idempotency-key` devuelve el mismo pago.
  const cobrarConToken = async (opciones) => {
    const llave = opciones.headers['x-idempotency-key'], c = JSON.parse(opciones.body), titular = c.token.split('-')[1];
    if (titular === 'CAIDO') return new Response('{}', { status: 500 });
    if (titular === 'LENTO') await new Promise((ok) => setTimeout(ok, 6000));
    if (!llaves.has(llave)) {
      const id = String(1000 + pagos.size);
      const [status, status_detail] = { APRO: ['approved', 'accredited'], LENTO: ['approved', 'accredited'], CONT: ['in_process', 'pending_contingency'],
        RETO: ['pending', 'pending_challenge'], RETONO: ['pending', 'pending_challenge'], FUND: ['rejected', 'cc_rejected_insufficient_amount'],
        SECU: ['rejected', 'cc_rejected_bad_filled_security_code'] }[titular] ?? ['rejected', 'cc_rejected_other_reason'];
      pagos.set(id, { id, status, status_detail, titular, external_reference: c.external_reference, transaction_amount: c.transaction_amount,
        currency_id: 'MXN', metadata: c.metadata, ...(status === 'pending' && { three_ds_info: { external_resource_url: 'https://banco.invalid/3ds', creq: 'creq-falso' } }) });
      llaves.set(llave, id);
    }
    return Response.json(pagos.get(llaves.get(llave)), { status: 201 });
  };
  /** Lo que contesta el banco en el reto: RETO confirma, RETONO niega. */
  const confirmarReto = (id) => {
    const pago = pagos.get(id);
    if (pago?.status !== 'pending') return;
    Object.assign(pago, pago.titular === 'RETO' ? { status: 'approved', status_detail: 'accredited' } : { status: 'rejected', status_detail: 'cc_rejected_3ds_challenge' });
  };

  const mercadoPago = async (url, opciones = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/v1/payments' && opciones.method === 'POST') return cobrarConToken(opciones);
    if (pathname === '/checkout/preferences') {
      const c = JSON.parse(opciones.body), id = `pref-${cobros.size + 1}`;
      cobros.set(id, { pedido: c.external_reference, total: c.items[0].unit_price, ticket: new URL(c.back_urls.success).pathname });
      return Response.json({ id, init_point: `${AQUI}/__falso/mercadopago?p=${id}` }, { status: 201 });
    }
    if (pathname.endsWith('/refunds')) return Response.json({ id: 1 }, { status: 201 });
    if (pathname === '/v1/payments/search')
      return Response.json({ results: [...pagos.values()].filter((p) => p.external_reference === searchParams.get('external_reference')) });
    const pago = pagos.get(pathname.split('/').pop());
    if (pago && opciones.method === 'PUT') {
      // Lo que está en revisión (CONT) no se deja cancelar: así la app responde «revision».
      if (pago.titular === 'CONT') return new Response('{}', { status: 400 });
      pago.status = 'cancelled';
    }
    return pago ? Response.json(pago) : new Response('{}', { status: 404 });
  };

  /** La pantalla de pago: `{ html }`, o `{ ir }` (de vuelta al ticket, en este mismo host) al elegir qué pasa. null = ese cobro no existe. */
  const pagar = (params) => {
    const id = params.get('p'), cobro = cobros.get(id), resultado = params.get('r');
    if (!cobro) return null;
    if (!resultado) return { html: `<!doctype html><html lang="es-MX"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mercado Pago (falso)</title><style>body{font:18px system-ui;max-width:420px;margin:40px auto;padding:0 16px}a{display:block;margin:12px 0;padding:14px;border:1px solid #16366b;border-radius:8px;text-align:center}</style>
<h1>Mercado Pago de mentira</h1><p>No se cobra nada. Total: $${cobro.total.toFixed(2)}</p>
<a href="?p=${id}&r=aprobado">Pagar (aprobado)</a><a href="?p=${id}&r=rechazado">Tarjeta rechazada</a><a href="?p=${id}&r=volver">Volver sin pagar</a></html>` };
    if (resultado === 'volver') return { ir: `${cobro.ticket}?payment_id=null&status=null` };
    const estado = resultado === 'aprobado' ? 'approved' : 'rejected', pago = String(1000 + pagos.size);
    pagos.set(pago, { id: pago, status: estado, status_detail: estado === 'approved' ? 'accredited' : 'cc_rejected_other_reason',
      external_reference: cobro.pedido, transaction_amount: cobro.total, currency_id: 'MXN' });
    return { ir: `${cobro.ticket}?payment_id=${pago}&status=${estado}` };
  };

  db.exec('delete from productos'); // la pieza de ejemplo de las pruebas no está en el catálogo
  const sembrar = ({ codigo, nombre, precio }) => db.prepare(`insert into productos
    (id, codigo, nombre, precio, stock, estado_analisis, foto_key, semana_ingreso, creado_en, actualizado_en)
    select ?, ?, ?, ?, 1, 'listo', 'local', 'S1', '', '' where not exists (select 1 from productos where codigo = ?)`)
    .run(crypto.randomUUID(), codigo, nombre, precio, codigo);
  const agotar = (codigo) => db.prepare('update productos set stock = 0 where codigo = ?').run(codigo);

  // Se simulan Google (el token) y Mercado Pago. Lo demás hacia internet se corta, salvo leer el catálogo real.
  const fetchReal = globalThis.fetch;
  globalThis.fetch = async (url, opciones) => {
    const destino = String(url);
    if (destino.startsWith('https://api.mercadopago.com/')) return mercadoPago(destino, opciones);
    if (!destino.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:lookup')) {
      if (destino.startsWith(`${CATALOGO}/api/catalogo`) || /^(http:\/\/127\.0\.0\.1[:/]|data:)/.test(destino)) return fetchReal(url, opciones);
      return new Response('', { status: 503 });
    }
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
    pagar, sembrar, agotar, confirmarReto, pagos,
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

async function arrancar(carpeta, puerto, opciones) {
  const sitio = path.resolve(carpeta);
  if (!(await stat(sitio).catch(() => null))?.isDirectory()) throw new Error(`No existe la carpeta del sitio: ${sitio}`);
  const { responder, referido, pagar, sembrar, agotar, confirmarReto, pagos } = await monedero(opciones);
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
    delete salida['content-length'];
    res.writeHead(r.status, salida);
    const cuerpo = Buffer.from(await r.arrayBuffer());
    // El enlace de pago falso vive en el host desde el que se abrió el sitio (localhost o la IP de la red).
    res.end(local && r.headers.get('content-type')?.includes('json') ? cuerpo.toString().replaceAll(AQUI, origen) : cuerpo);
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
    if (ruta === '/__falso/reto') { confirmarReto(url.searchParams.get('pago')); res.writeHead(204); return res.end(); }
    if (ruta === '/__falso/agotar') { agotar(url.searchParams.get('codigo')); res.writeHead(204); return res.end(); }
    if (ruta === '/__falso/mercadopago') {
      const paso = pagar(url.searchParams);
      if (!paso) return enviar(404, 'text/plain', 'No existe ese cobro');
      if (paso.html) return enviar(200, 'text/html', paso.html);
      res.writeHead(302, { location: paso.ir });
      return res.end();
    }
    if (ruta === '/api/catalogo' || ruta.startsWith('/api/catalogo/')) {
      const destino = new URL(url.pathname + url.search, CATALOGO);
      destino.searchParams.delete('registrar'); // no contar búsquedas de prueba
      const r = await fetch(destino, { method: req.method, headers: { accept: req.headers.accept ?? '*/*' } });
      const tipo = r.headers.get('content-type') ?? 'application/octet-stream';
      const cuerpo = Buffer.from(await r.arrayBuffer());
      // Lo que se ve se puede comprar: cada pieza que pasa por aquí entra a la base en memoria.
      if (r.ok && tipo.includes('json')) for (const p of JSON.parse(cuerpo).piezas ?? [])
        if (p.codigo && p.nombre && Number.isInteger(p.precio) && p.precio > 0) sembrar(p);
      res.writeHead(r.status, { 'content-type': tipo, 'cache-control': 'no-store' });
      return res.end(cuerpo);
    }
    // Como site/src/worker.mjs: el ticket es pedido.html con la clave en la ruta.
    if (/^\/pedido\/[A-Za-z0-9_-]{43}$/.test(ruta)) ruta = '/pedido.html';

    let archivo = path.join(sitio, ruta === '/' ? 'index.html' : ruta);
    if (!archivo.startsWith(sitio + path.sep)) return enviar(403, 'text/plain', 'Prohibido');
    let datos = await stat(archivo).catch(() => null);
    if (!datos && !path.extname(archivo)) datos = await stat(archivo += '.html').catch(() => null);
    if (!datos?.isFile()) return enviar(404, 'text/plain', 'No encontrado');
    const extension = path.extname(archivo).toLowerCase();
    const tipo = TIPOS[extension] ?? 'application/octet-stream';
    if (extension === '.js') return enviar(200, tipo, (ruta === '/apartar.js' ? UUID_SIN_HTTPS : '') + reescribir(await readFile(archivo, 'utf8'), `http://${url.hostname}:${puertoApi}`));
    enviar(200, tipo, await readFile(archivo));
  }, puerto);
  puertoPagina = pagina.address().port;

  return { puertoPagina, puertoApi, referido, sitio, sembrar, pagos, cerrar: () => { pagina.close(); portal.close(); } };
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

  // Compra con tarjeta (#1316): comprar → Mercado Pago falso → ticket «confirmando»; y otra que se cancela sin pagar.
  assert.ok(config.cuerpo.pago_tarjeta && config.cuerpo.compra_en_sitio && config.cuerpo.tiendas.length);
  s.sembrar({ codigo: 'ED-900001', nombre: 'Taza de prueba', precio: 150_00 });
  s.sembrar({ codigo: 'ED-900002', nombre: 'Vela de prueba', precio: 80_00 });
  const comprar = async (codigo, telefono = '4445550007', correo = 'prueba@ejemplo.mx') => {
    const r = await pedir('/api/en-linea/comprar', null, { method: 'POST', body: { id: crypto.randomUUID(), codigos: [codigo], entrega: 'tienda',
      recoge_en: config.cuerpo.tiendas[0].clave, nombre: 'Compra de prueba', telefono, correo, direccion: '' } });
    assert.ok(r.status < 300, JSON.stringify(r.cuerpo));
    assert.ok(r.cuerpo.url_pago.startsWith(`${pagina}/__falso/mercadopago?p=`), r.cuerpo.url_pago);
    return r.cuerpo;
  };
  const una = await comprar('ED-900001');
  assert.match(await (await fetch(una.url_pago)).text(), /Pagar \(aprobado\)/);
  const vuelta = (await fetch(`${una.url_pago}&r=aprobado`, { redirect: 'manual' })).headers.get('location');
  assert.equal(vuelta.split('?')[0], una.ticket);
  assert.match(await (await fetch(`${pagina}${vuelta}`)).text(), /ticket-cliente\.js/);
  const clave = (compra) => compra.ticket.slice('/pedido/'.length);
  const pagado = await pedir(`/api/en-linea/ticket/${clave(una)}?pago=${new URLSearchParams(vuelta.split('?')[1]).get('payment_id')}`);
  assert.equal(pagado.cuerpo.estado, 'confirmando', JSON.stringify(pagado.cuerpo));
  const otra = await comprar('ED-900002');
  assert.equal((await pedir(`/api/en-linea/ticket/${clave(otra)}`)).cuerpo.estado, 'por_pagar');
  const cancelada = await pedir(`/api/en-linea/ticket/${clave(otra)}/cancelar`, null, { method: 'POST' });
  assert.equal(cancelada.cuerpo.estado, 'cancelado', JSON.stringify(cancelada.cuerpo));

  // Tarjeta dentro del sitio (#1318): aprobado, rechazado y luego aprobado, reto del banco y el mismo token repetido.
  assert.equal(config.cuerpo.tarjeta_en_sitio, 'TEST-falsa-para-pruebas');
  const tarjeta = async (n) => {
    const codigo = `ED-90001${n}`;
    s.sembrar({ codigo, nombre: `Pieza de tarjeta ${n}`, precio: 120_00 });
    const compra = await comprar(codigo, `444555001${n}`, `tarjeta${n}@ejemplo.mx`);
    assert.equal(compra.total, 120_00);
    return (body) => pedir(`/api/en-linea/ticket/${clave(compra)}/pagar`, null, { method: 'POST', body });
  };
  const con = (titular, extra = '1') => ({ token: `TOK-${titular}-${extra}0000000`, medio: 'visa', emisor: '25', dispositivo: 'armor.falso' });
  const cobros = () => s.pagos.size;
  assert.equal((await (await tarjeta(1))(con('APRO'))).cuerpo.resultado, 'aprobado');
  const segunda = await tarjeta(2);
  const sinSaldo = await segunda(con('FUND'));
  assert.deepEqual([sinSaldo.cuerpo.resultado, sinSaldo.cuerpo.mensaje], ['rechazado', 'La tarjeta no tiene saldo suficiente: prueba con otra.']);
  assert.equal((await segunda(con('APRO', '2'))).cuerpo.resultado, 'aprobado');
  for (const [n, titular, final] of [[3, 'RETO', 'aprobado'], [4, 'RETONO', 'rechazado']]) {
    const pagarReto = await tarjeta(n);
    const reto = (await pagarReto(con(titular))).cuerpo;
    assert.equal(reto.resultado, 'reto', JSON.stringify(reto));
    assert.equal((await pagarReto({ pago: reto.pago })).cuerpo.resultado, 'pendiente');
    assert.equal((await fetch(`${pagina}/__falso/reto?pago=${reto.pago}`)).status, 204);
    assert.equal((await pagarReto({ pago: reto.pago })).cuerpo.resultado, final);
  }
  const quinta = await tarjeta(5);
  const antes = cobros();
  assert.equal((await quinta(con('FUND'))).cuerpo.resultado, 'rechazado');
  assert.equal((await quinta(con('FUND'))).cuerpo.resultado, 'rechazado');
  assert.equal(cobros(), antes + 1, 'el mismo token no crea otro pago');
  assert.equal((await (await tarjeta(6))(con('CONT'))).cuerpo.resultado, 'revision');
  const caido = await (await tarjeta(7))(con('CAIDO'));
  assert.deepEqual([caido.status, caido.cuerpo.motivo], [504, 'sin_respuesta']);

  const ajeno = await fetch(`${api}/api/portal/config`, { headers: { origin: 'http://ajeno.ejemplo' } });
  assert.equal(ajeno.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${pagina}/api/catalogo/evento`, { method: 'POST', body: '{}' })).status, 204);
  assert.match(await (await fetch(`${pagina}/__falso/firebase-app.js`)).text(), /initializeApp/);
  assert.equal(reescribir('s.src = "https://sdk.mercadopago.com/js/v2";', ''), 's.src = "/__falso/mp-sdk.js";');
  new Function(FALSO_MP);   // el SDK falso al menos se lee
  assert.equal(reescribir(String.raw`/^https:\/\//.test(u)`, ''), String.raw`/^https?:\/\//.test(u)`);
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
const sinTarjeta = args.includes('--sin-tarjeta');
const carpeta = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(RAIZ, 'site', 'public'));

if (prueba) {
  await probar(carpeta);
  process.exit(0);
}
if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65534) throw new Error('--port debe ser un número de puerto.');
const s = await arrancar(carpeta, puerto, { sinTarjeta });
const redes = Object.values(os.networkInterfaces()).flat().filter((n) => n.family === 'IPv4' && !n.internal);
console.log(`Sitio: ${s.sitio}
Computadora: http://localhost:${s.puertoPagina}
${redes.map((n) => `Celular:     http://${n.address}:${s.puertoPagina}`).join('\n')}
API del portal (CORS): puerto ${s.puertoApi}

Datos de prueba (en memoria; se borran al apagar). El código SMS siempre es 123456.
  ${SOCIA}  Socia de prueba: 145 D disponibles y 20 D por liberar, bases vigentes
  ${SOCIO_BASES_VIEJAS}  Socio que aceptó unas bases anteriores (30 D)
  cualquier otro número de 10 dígitos: alta nueva
  Código de invitación: ${s.referido}
Compra con tarjeta: abre una pieza del catálogo y toca «Comprar ya». El pago es falso; no se cobra nada.
${sinTarjeta ? 'Sin llave pública (--sin-tarjeta): se paga en la página falsa de Mercado Pago.' : 'Titular de la tarjeta: APRO, FUND, SECU, CONT, RETO, RETONO, CAIDO o LENTO.'}`);
