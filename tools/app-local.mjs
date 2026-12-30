// Vista local de la app con datos inventados (#1319). Sin dependencias (Node 24; necesita `npm ci` en app/).
//
//   node tools/app-local.mjs [--port 8795] [--rol dueno|cajero|computadora|capturista|supervisor] [--host app|portal|revendedora]
//
// - El Worker REAL de app/ con SQLite en memoria (la tienda de src/prueba-d1.ts) y fotos del propio repositorio. Nada se guarda al apagar.
// - Entra sin Access como la cuenta de `--rol`. `/__rol/<rol>` cambia de cuenta sin reiniciar.
// - `--host portal` sirve el portal del cliente y `--host revendedora`, /vender por SMS, con sus listas cerradas de archivos.
// - Ninguna petición sale a internet: `fetch` hacia afuera responde 503. No lee `.dev.vars`.
// - Escucha en todas las interfaces, para abrirla desde el celular en la misma red.
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLICO = path.join(RAIZ, 'app/public');
const opcion = (nombre, omision) => { const i = process.argv.indexOf(`--${nombre}`); return i > 0 ? process.argv[i + 1] : omision; };
const PUERTO = Number(opcion('port', 8795));
const TIPOS = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

globalThis.fetch = async () => new Response('{"error":"Vista local: sin internet."}', { status: 503, headers: { 'content-type': 'application/json' } });
process.chdir(path.join(RAIZ, 'app'));   // prueba-d1.ts lee schema.sql y las migraciones de la carpeta actual
const { tienda, DUENO } = await import('../app/src/prueba-d1.ts');
const { db, env, pedir, enviar, esperar } = tienda();

/* ---------- archivos: lo que en Cloudflare hace el binding ASSETS ---------- */
env.ASSETS = { async fetch(peticion) {
  const { pathname } = new URL(peticion.url ?? peticion);
  const ruta = pathname === '/' ? '/index.html' : path.extname(pathname) ? pathname : `${pathname}.html`;
  const archivo = path.join(PUBLICO, path.normalize(ruta));
  if (!archivo.startsWith(PUBLICO)) return new Response('', { status: 404 });
  try { return new Response(await readFile(archivo), { headers: { 'content-type': TIPOS[path.extname(archivo)] ?? 'application/octet-stream' } }); }
  catch { return new Response('No existe', { status: 404 }); }
} };

// Cloudflare trae HTMLRewriter; aquí basta con agregar atributos a <html> y <body> y texto al inicio de una etiqueta (lo que usa worker.ts).
globalThis.HTMLRewriter = class {
  reglas = [];
  on(selector, { element }) { this.reglas.push([selector.split(' ').at(-1), element]); return this; }
  transform(respuesta) {
    const { reglas } = this;
    return new Response(new ReadableStream({ async start(control) {
      let html = await respuesta.text();
      for (const [etiqueta, cambiar] of reglas) html = html.replace(new RegExp(`<${etiqueta}([^>]*)>`), (_, atributos) => {
        let dentro = '';
        cambiar({ setAttribute: (k, v) => { atributos += ` ${k}="${String(v).replaceAll('"', '&quot;')}"`; }, prepend: (t) => { dentro = t + dentro; } });
        return `<${etiqueta}${atributos}>${dentro}`;
      });
      control.enqueue(new TextEncoder().encode(html)); control.close();
    } }), { status: respuesta.status, headers: respuesta.headers });
  }
};

/* ---------- cuentas ---------- */
const CUENTAS = { dueno: DUENO, cajero: 'cajero@prueba.mx', computadora: 'caja@prueba.mx', capturista: 'captura@prueba.mx', supervisor: 'supervisor@prueba.mx' };
const cuenta = db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, caja, creado_en, actualizado_en) values (?, ?, ?, 1, 'soledad', ?, '', '')`);
cuenta.run(CUENTAS.cajero, 'Persona Uno', 'cajero', '');
cuenta.run(CUENTAS.computadora, 'Caja Soledad', 'computadora', 'Caja 1');
cuenta.run(CUENTAS.capturista, 'Persona Dos', 'capturista', '');
cuenta.run(CUENTAS.supervisor, 'Persona Tres', 'cajero,supervisor', '');

/* ---------- datos inventados ---------- */
const ahora = Date.now(), hace = (dias, horas = 0) => new Date(ahora - dias * 864e5 - horas * 36e5).toISOString();
const PIEZAS = [
  ['Taladro inalámbrico 20V con dos baterías', 'ferreteria', 89900, 169900, 2, 'electronica', 'Dewalt', ''], ['Set de vasos de vidrio, 6 piezas', 'hogar', 12900, 24900, 5, 'hogar', '', ''],
  ['Chamarra de mezclilla', 'ropa', 24900, 59900, 1, 'ropa', "Levi's", 'M'], ['Rompecabezas de 500 piezas', 'juguetes', 7900, 15900, 8, 'juguetes', '', ''],
  ['Lámpara de escritorio LED', 'hogar', 19900, 39900, 3, 'electronica', '', ''], ['Balón de futbol del número 5', 'deportes', 14900, 29900, 4, 'deportes', '', ''],
  ['Cama para perro, mediana', 'mascotas', 29900, 54900, 2, 'mascotas', '', ''], ['Bolsa de mano café', 'accesorios', 17900, 44900, 1, 'accesorios', '', ''],
  ['Juego de brochas de maquillaje', 'belleza', 9900, 22900, 6, 'belleza', '', ''], ['Manguera de jardín de 15 metros', 'jardin', 21900, 39900, 0, 'jardin', '', ''],
  ['Mochila escolar con porta laptop', 'papeleria', 27900, 49900, 3, 'papeleria', '', ''], ['Freidora de aire de 5 litros', 'hogar', 109900, 219900, 1, 'electronica', '', ''],
];
const alta = db.prepare(`insert into productos (id, codigo, nombre, categoria, precio_lista, precio, estado_analisis, stock, semana_ingreso, foto_key, marca, talla, creado_en, actualizado_en, capturado_por)
  values (?, ?, ?, ?, ?, ?, ?, ?, 'S52', ?, ?, ?, ?, ?, ?)`);
const piezas = [];
for (const [i, [nombre, categoria, precio, lista, stock, foto, marca, talla]] of PIEZAS.entries()) {
  const id = `b${String(i).padStart(7, '0')}-1111-4111-8111-111111111111`, llave = `fotos/${id}.webp`;
  alta.run(id, `ED-${String(2310 + i).padStart(6, '0')}`, nombre, categoria, lista, precio, i === 10 ? 'error' : 'listo', stock, llave, marca, talla, hace(i), hace(i), CUENTAS.capturista);
  await env.FOTOS.put(llave, readFileSync(path.join(RAIZ, `site/public/assets/cat/${foto}.webp`)), { httpMetadata: { contentType: 'image/webp' } });
  piezas.push({ id, precio, stock });
}
/** Cada paso avisa si la app lo rechazó, para que un cambio de la API no deje la vista vacía en silencio. */
const hacer = async (que, ruta, cuerpo, metodo) => {
  const r = await pedir(ruta, cuerpo, metodo);
  if (r.status >= 400) console.warn(`Sin datos de ${que}: ${r.status} ${JSON.stringify(r.cuerpo).slice(0, 160)}`);
  return r.cuerpo;
};
const nuevo = () => crypto.randomUUID();
const socia = await hacer('socios', '/api/socios', { id: nuevo(), nombre: 'Clienta de prueba', telefono: '4445550001', acepta_bases: true, declara_mayor_edad: true });
for (const [i, forma] of ['efectivo', 'tarjeta', 'efectivo', 'efectivo'].entries())
  await hacer('ventas', '/api/ventas', { id: nuevo(), caja: 'Caja 1', forma_pago: forma, efectivo: forma === 'efectivo' ? 100000 : 0,
    ...(i === 2 && socia.id ? { cliente_id: socia.id } : {}), lineas: [{ producto_id: piezas[[1, 3, 5, 8][i]].id, cantidad: 1 + (i % 2) }] });
db.prepare(`update ventas set creado_en = ?, registrado_en = ? where rowid = 1`).run(hace(1), hace(1));
for (const [i, cliente] of ['Persona Ejemplo', 'Otra Persona'].entries())
  await hacer('pedidos', '/api/pedidos', { id: nuevo(), cliente, telefono: `444555000${i + 3}`, entrega: 'tienda', recoge_en: 'soledad', caja: 'Caja 1', anticipo: 10000, forma_pago: 'efectivo',
    lineas: [{ producto_id: piezas[i ? 6 : 4].id, cantidad: 1 }] });
await hacer('gastos', '/api/gastos', { fecha: hace(0).slice(0, 10), categoria: 'limpieza', importe: 8500, nota: 'Jabón y bolsas', origen: 'fuera' });
await hacer('nómina', `/api/nomina/empleados/${nuevo()}`, { nombre: 'Persona Uno', periodo: 'quincenal', pago_dia: 30000, dias: [1, 2, 3, 4, 5, 6], hora_entrada: '10:00', pin: '482165' });
const bulto = await hacer('bultos', '/api/bultos', { id: nuevo(), destino: 'salk', origen: 'soledad' });
if (bulto.folio) for (const i of [1, 3]) await hacer('piezas del bulto', `/api/bultos/${bulto.folio}/piezas`, { id: nuevo(), codigo: `ED-${String(2310 + i).padStart(6, '0')}` });
const pedirPieza = db.prepare(`insert into traspasos (id, producto_id, origen, destino, cantidad, nota, pedido_por, pedido_en) values (?, ?, ?, ?, 1, ?, ?, ?)`);
pedirPieza.run(nuevo(), piezas[0].id, 'soledad', 'salk', 'La quieren ver el sábado', CUENTAS.cajero, hace(0, 3));
pedirPieza.run(nuevo(), piezas[7].id, 'salk', 'soledad', '', CUENTAS.cajero, hace(4));
await esperar();

/* ---------- servidor ---------- */
const rol = opcion('rol', 'dueno');
if (!CUENTAS[rol]) { console.error(`Rol desconocido: ${rol}. Hay: ${Object.keys(CUENTAS).join(', ')}`); process.exit(1); }
env.DEV_USUARIO = CUENTAS[rol];
const HOSTS = { app: 'app.prueba', portal: 'portal.prueba', revendedora: 'revendedora.prueba' }, host = HOSTS[opcion('host', 'app')];
if (!host) { console.error(`Host desconocido. Hay: ${Object.keys(HOSTS).join(', ')}`); process.exit(1); }
Object.assign(env, { HOST_PORTAL: HOSTS.portal, HOST_REVENDEDORA: HOSTS.revendedora, FIREBASE_PROJECT_ID: 'prueba-firebase', FIREBASE_WEB_API_KEY: 'clave-de-prueba' });
http.createServer(async (req, res) => {
  try {
    const cambio = req.url.match(/^\/__rol\/(\w+)$/);
    if (cambio && CUENTAS[cambio[1]]) { env.DEV_USUARIO = CUENTAS[cambio[1]]; res.writeHead(302, { location: '/' }); return res.end(); }
    const trozos = []; for await (const t of req) trozos.push(t);
    const cabeceras = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (!/^(host|connection|origin|sec-fetch-|content-length)/.test(k)) cabeceras.set(k, String(v));
    const { default: worker } = await import('../app/src/worker.ts');
    const r = await worker.fetch(new Request(`http://${host}${req.url}`, { method: req.method, headers: cabeceras, redirect: 'manual',
      ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body: Buffer.concat(trozos) }) }), env, { waitUntil: (p) => p.catch(() => {}), passThroughOnException() {} });
    const salida = Object.fromEntries(r.headers); if (salida.location) salida.location = salida.location.replace(`http://${host}`, '');
    res.writeHead(r.status, salida); res.end(Buffer.from(await r.arrayBuffer()));
  } catch (error) { console.error(req.url, error); res.writeHead(500); res.end('Falla de la vista local'); }
}).listen(PUERTO, () => console.log(`App con datos inventados en http://localhost:${PUERTO} (cuenta: ${rol})`));
