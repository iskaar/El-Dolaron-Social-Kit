// node --test src/vender-sms.test.ts
// Issue #991: las revendedoras entran a /vender por vender.eldolaron.com, sin Access, con su celular (SMS de Firebase).
// Host de lista cerrada: sin token 401, teléfono sin cuenta de revendedora 403 y nada del personal (404). Datos de ejemplo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.ts';
import { tienda, DUENO } from './prueba-d1.ts';

const HOST = 'vender.prueba';
const TEL_ANA = '4440001111';
const ANA = 'ana@revende.mx';
const codificar = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url');
// Cada token es distinto (jti): la caché de identidades del Worker vive en la isleta y no debe cruzar pruebas.
const token = (telefono: string, uid = `uid-${telefono}`) => {
  const now = Math.floor(Date.now() / 1000);
  return `${codificar({ alg: 'RS256' })}.${codificar({
    aud: 'prueba-firebase', iss: 'https://securetoken.google.com/prueba-firebase', sub: uid, jti: crypto.randomUUID(),
    exp: now + 3600, iat: now, auth_time: now, phone_number: `+52${telefono}`, firebase: { sign_in_provider: 'phone' },
  })}.firma`;
};
const cuenta = (db: DatabaseSync, correo: string, roles: string, telefono = '', activo = 1) =>
  db.prepare("insert into usuarios (correo, nombre, roles, activo, telefono, creado_en, actualizado_en) values (?, 'Ana R.', ?, ?, ?, '', '')")
    .run(correo, roles, activo, telefono);
let consecutivo = 7000;
function pieza(db: DatabaseSync, cambios: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  const fila = { id, codigo: `ED-${String(++consecutivo).padStart(6, '0')}`, nombre: 'Blusa de algodón', categoria: 'ropa', talla: 'M',
    marca: 'Ejemplo', precio: 20000, precio_lista: 30000, estado_analisis: 'listo', estado_fisico: 'nuevo', stock: 1, sin_inventario: 0,
    destino: 'etiqueta', foto_key: `fotos/${id}.jpg`, propietario: 'dolaron', semana_ingreso: 'S43',
    creado_en: new Date().toISOString(), actualizado_en: new Date().toISOString(), ...cambios };
  db.prepare(`insert into productos (${Object.keys(fila).join(',')}) values (${Object.keys(fila).map(() => '?').join(',')})`).run(...Object.values(fila) as never[]);
  return fila;
}
const publico = (ruta: string) => readFileSync(new URL(`../public/${ruta}`, import.meta.url), 'utf8');

function mundo(t: import('node:test').TestContext) {
  const m = tienda();
  const env = m.env as unknown as Record<string, unknown>;
  env.HOST_REVENDEDORA = HOST;
  env.FIREBASE_PROJECT_ID = 'prueba-firebase';
  env.FIREBASE_WEB_API_KEY = 'clave-de-prueba';
  const leidos: string[] = [];
  env.ASSETS = { async fetch(request: Request) {
    const ruta = new URL(request.url).pathname;
    leidos.push(ruta);
    const archivo = ruta === '/vender' ? 'vender.html' : ruta.slice(1);
    return new Response(readFileSync(new URL(`../public/${archivo}`, import.meta.url)), { headers: { 'content-type': archivo.endsWith('.html') ? 'text/html' : 'text/javascript', 'content-length': '1' } });
  } };
  // Firebase como Google: devuelve el registro del token (accounts:lookup).
  let consultasFirebase = 0;
  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
    consultasFirebase++;
    const claims = JSON.parse(Buffer.from(JSON.parse(String(options?.body)).idToken.split('.')[1], 'base64url').toString());
    return Response.json({ users: [{ localId: claims.sub, phoneNumber: claims.phone_number }] });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = fetchOriginal; m.db.close(); });
  const llamar = async (ruta: string, tel: string | null, cuerpo?: unknown, metodo = cuerpo === undefined ? 'GET' : 'POST', host = HOST) => {
    const r = await worker.fetch!(new Request(`https://${host}${ruta}`, {
      method: metodo, headers: { ...(tel ? { authorization: `Bearer ${token(tel)}` } : {}), 'content-type': 'application/json' },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    }) as never, m.env, m.ctx as never);
    const texto = await r.text();
    return { status: r.status, headers: r.headers, texto, cuerpo: (() => { try { return JSON.parse(texto) as Record<string, any>; } catch { return {} as Record<string, any>; } })() };
  };
  return { ...m, env, leidos, llamar, consultas: () => consultasFirebase };
}

test('#991 sin token o con token inválido la API responde 401; el teléfono sin cuenta de revendedora activa, 403', async (t) => {
  const m = mundo(t);
  cuenta(m.db, ANA, 'revendedora', TEL_ANA);
  cuenta(m.db, 'inactiva@revende.mx', 'revendedora', '4440002222', 0);
  cuenta(m.db, 'caja@prueba.mx', 'cajero', '4440003333');
  cuenta(m.db, 'doble@prueba.mx', 'revendedora,cajero', '4440004444');   // quien además cobra conserva el flujo de la tienda: no entra por aquí
  cuenta(m.db, 'otra@revende.mx', 'revendedora', '');   // sin teléfono capturado
  for (const ruta of ['/api/yo', '/api/vender', '/api/vender/mios', '/api/interesados']) {
    const r = await m.llamar(ruta, null);
    assert.equal(r.status, 401, ruta);
    assert.equal(r.cuerpo.error, 'Sin sesion. Vuelve a entrar.');
  }
  const malo = await worker.fetch!(new Request(`https://${HOST}/api/yo`, { headers: { authorization: 'Bearer algo.que.no-es-un-token' } }) as never, m.env, m.ctx as never);
  assert.equal(malo.status, 401);
  for (const tel of ['4449999999', '4440002222', '4440003333', '4440004444']) {
    const r = await m.llamar('/api/vender', tel);
    assert.equal(r.status, 403, tel);
    assert.equal(r.cuerpo.error, 'Este teléfono no tiene cuenta de revendedora. Pídela a la tienda.');
    assert.equal((await m.llamar('/api/yo', tel)).status, 403, tel);
  }
  const ok = await m.llamar('/api/yo', TEL_ANA);
  assert.equal(ok.status, 200);
  assert.equal(ok.cuerpo.revendedora, true);
  assert.equal(ok.cuerpo.correo, ANA);
});

test('#991 el host no sirve nada del personal: ni pantallas, ni assets, ni API, aunque la sesión sea válida', async (t) => {
  const m = mundo(t);
  cuenta(m.db, ANA, 'revendedora', TEL_ANA);
  const rutas = ['/caja', '/caja.html', '/inventario', '/cuentas', '/admin', '/pedidos', '/captura', '/reportes', '/portal', '/manual', '/index.html', '/venta.js', '/cajero.js',
    '/inventario.js', '/ayuda', '/sw-caja.js', '/vender/', '/vender.html.bak',
    '/api/piezas', '/api/cuentas', '/api/ventas', '/api/socios', '/api/pedidos', '/api/borradores', '/api/reportes', '/api/cajeros', '/api/catalogo',
    '/api/salud', '/api/cep/pendientes', '/api/asistente/buscar', '/api/portal/config', '/api/portal/yo', '/api/portal/llegada', '/api/ml/notificaciones/x',
    '/api/vender/otra', '/api/vender/apartados/1', '/api/vender/apartados/1/otra', '/api/foto', '/api/recortes', '/api/recortes/x/aprobar'];
  for (const ruta of rutas) for (const tel of [null, TEL_ANA]) for (const metodo of ['GET', 'POST']) {
    const r = await m.llamar(ruta, tel, metodo === 'POST' ? {} : undefined, metodo);
    assert.equal(r.status, 404, `${metodo} ${ruta} ${tel ? 'con sesión' : 'sin sesión'}`);
  }
  // Lo que sí existe solo se lee por GET/HEAD: un POST a una pantalla o asset es 404.
  for (const ruta of ['/vender', '/vender.js', '/vender-sms.js', '/categorias.js', '/comprobante.js', '/el-dolaron-logo.png', '/favicon.svg', '/favicon.png', '/apple-touch-icon.png', '/']) assert.equal((await m.llamar(ruta, TEL_ANA, {})).status, 404, `POST ${ruta}`);
  assert.deepEqual(m.leidos, [], 'ningún asset del personal se leyó');
});

test('#991 sirve /vender con el acceso por SMS en lugar del PIN de caja, y solo los assets que /vender necesita', async (t) => {
  const m = mundo(t);
  const raiz = await worker.fetch!(new Request(`https://${HOST}/`) as never, m.env, m.ctx as never);
  assert.equal(raiz.status, 302);
  assert.equal(raiz.headers.get('location'), `https://${HOST}/vender`);
  for (const ruta of ['/vender', '/vender.html', '/vender.js', '/vender-sms.js', '/categorias.js', '/comprobante.js', '/el-dolaron-logo.png', '/favicon.svg', '/favicon.png', '/apple-touch-icon.png', '/sistema.css', '/fuentes/schibsted-grotesk.woff2']) {
    const r = await m.llamar(ruta, null);
    assert.equal(r.status, 200, ruta);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(r.headers.get('strict-transport-security')!, /max-age=31536000/);
    assert.match(r.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    assert.match(r.headers.get('content-security-policy')!, /connect-src 'self' https:\/\/identitytoolkit\.googleapis\.com/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  }
  const pantalla = await m.llamar('/vender', null);
  assert.ok(pantalla.texto.includes('<script src="/vender-sms.js"></script>'));
  assert.ok(!pantalla.texto.includes('cajero.js'));
  assert.notEqual(pantalla.headers.get('content-length'), '1', 'el largo viejo no sobrevive al reemplazo');
  // El script en línea de la pantalla se permite por su hash y nada más: sin 'unsafe-inline' en scripts.
  const csp = pantalla.headers.get('content-security-policy')!;
  const enLinea = [...publico('vender.html').matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((x) => x[1].replace(/\r\n?/g, '\n'));
  assert.equal(enLinea.length, 1);
  assert.ok(csp.includes(`'sha256-${createHash('sha256').update(enLinea[0]).digest('base64')}'`), csp);
  assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp));
  assert.match(csp, /img-src 'self' data: https:\/\/www\.gstatic\.com blob:/);
  // Cada script que /vender trae (módulos, import dinámico, <script src>) sale de este host, salvo cajero.js, que aquí no se usa.
  const html = publico('vender.html');
  const scripts = new Set([...html.matchAll(/(?:from |import\(|src=)['"](\/[\w.-]+\.js)['"]/g)].map((x) => x[1]));
  assert.ok(scripts.has('/vender.js') && scripts.has('/categorias.js') && scripts.has('/comprobante.js'));
  for (const s of [...scripts, ...[...publico('vender.js').matchAll(/(?:from |import\(|fetch\()['"](\/[\w.-]+)['"]/g)].map((x) => x[1])]) {
    if (s === '/cajero.js') continue;
    assert.equal((await m.llamar(s, null)).status, 200, s);
  }
  assert.ok(!publico('vender-sms.js').includes('/cajero.js'));
  assert.match(publico('vender.html'), /<script src="\/cajero\.js"><\/script>/, 'con Access la pantalla sigue trayendo el PIN de caja');
});

test('#991 la configuración de Firebase es pública y no trae nada más', async (t) => {
  const m = mundo(t);
  const r = await m.llamar('/api/revendedora/config', null);
  assert.equal(r.status, 200);
  assert.deepEqual(r.cuerpo, { firebase: { projectId: 'prueba-firebase', apiKey: 'clave-de-prueba', authDomain: 'prueba-firebase.firebaseapp.com' } });
  delete m.env.FIREBASE_WEB_API_KEY;
  assert.deepEqual((await m.llamar('/api/revendedora/config', null)).cuerpo, { firebase: null });
});

test('#991 toda la API que /vender llama existe en el host y atiende a la revendedora', async (t) => {
  const m = mundo(t);
  cuenta(m.db, ANA, 'revendedora', TEL_ANA);
  const html = publico('vender.html') + publico('comprobante.js');
  const rutas = new Set([...html.matchAll(/['"`](\/api\/[\w/${}.]+)/g)].map((x) => x[1].replace(/\$\{[^}]*\}/g, '1').replace(/\/$/, '')));
  // /api/yo, /api/vender, /api/interesados(/id), /api/vender/{apartar,mios,descripcion,apartados/N/{pago,comprobante,cancelar}}, y las rutas de fotos que manda el servidor.
  for (const esperada of ['/api/yo', '/api/vender', '/api/interesados', '/api/interesados/1', '/api/vender/apartar', '/api/vender/mios', '/api/vender/descripcion',
    '/api/vender/apartados/1/pago', '/api/vender/apartados/1/comprobante', '/api/vender/apartados/1/cancelar']) assert.ok(rutas.has(esperada), `vender.html ya no llama ${esperada}`);
  for (const ruta of rutas) {
    if (ruta === '/api/cajeros/entrar' || ruta.startsWith('/api/cajeros') || ruta === '/api/transferencias/comprobante') continue;   // de cajero.js y del cobro: no se cargan aquí
    // #1141: «Pedir a otra tienda» es solo de la caja y las cuentas de tienda; este host no la sirve y la revendedora nunca llega a ella (se comprueba abajo).
    if (ruta === '/api/traspasos') continue;
    for (const metodo of ['GET', 'POST', 'PATCH']) {
      const r = await m.llamar(ruta, TEL_ANA, metodo === 'GET' ? undefined : {}, metodo);
      assert.notEqual(r.cuerpo.error, 'Ruta no encontrada.', `${metodo} ${ruta}`);
    }
  }
  for (const metodo of ['POST', 'GET']) assert.equal((await m.llamar('/api/traspasos', TEL_ANA, metodo === 'GET' ? undefined : {}, metodo)).status, 404, `${metodo} /api/traspasos no existe para una revendedora`);
  // Las fotos que arma el servidor (vender.ts) también.
  const p = pieza(m.db);
  await m.env.FOTOS.put(`fotos/${p.id}.jpg`, new Uint8Array([255, 216, 255]), { httpMetadata: { contentType: 'image/jpeg' } });
  await m.env.FOTOS.put(`recortes/${p.id}.webp`, new Uint8Array([82, 73, 70, 70]));
  const foto = await m.llamar(`/api/foto/${p.id}`, TEL_ANA);
  assert.equal(foto.status, 200);
  assert.equal(foto.headers.get('content-type'), 'image/jpeg');
  assert.equal(foto.headers.get('cache-control'), 'no-store');
  assert.equal((await m.llamar(`/api/recortes/${p.id}/imagen`, TEL_ANA)).status, 200);
  assert.equal((await m.llamar(`/api/foto/${crypto.randomUUID()}`, TEL_ANA)).status, 404);
  assert.equal((await m.llamar(`/api/foto/${p.id}`, null)).status, 401, 'las fotos también piden sesión');
  const ajena = pieza(m.db, { propietario: 'fep' });   // lo de FEP no es para vender
  assert.equal((await m.llamar(`/api/foto/${ajena.id}`, TEL_ANA)).status, 404);
});

test('#991 la revendedora lista piezas, anota interesados, aparta y ve sus ventas a su nombre; otra cuenta no ve lo suyo', async (t) => {
  const m = mundo(t);
  cuenta(m.db, ANA, 'revendedora', TEL_ANA);
  cuenta(m.db, 'bety@revende.mx', 'revendedora', '4440005555');
  const p = pieza(m.db);
  const lista = await m.llamar('/api/vender', TEL_ANA);
  assert.equal(lista.status, 200);
  assert.deepEqual(lista.cuerpo.piezas.map((x: any) => x.id), [p.id]);
  assert.equal(lista.cuerpo.piezas[0].foto, `/api/foto/${p.id}`);
  const interesado = await m.llamar('/api/interesados', TEL_ANA, { id: crypto.randomUUID(), producto_id: p.id, cliente: 'Carla', telefono: '', nota: '' });
  assert.equal(interesado.status, 201);
  assert.equal(interesado.cuerpo.interesado.vendedora, ANA, 'a nombre de la cuenta, no de lo que mande el navegador');
  const apartado = await m.llamar('/api/vender/apartar', TEL_ANA, { id: crypto.randomUUID(), lineas: [{ producto_id: p.id, cantidad: 1 }], cliente: 'Carla', telefono: '4441234567', entrega: 'tienda', vendedora: 'otra@x.mx' });
  assert.equal(apartado.status, 201, apartado.texto);
  assert.equal((m.db.prepare('select vendedora from pedidos').get() as { vendedora: string }).vendedora, ANA);
  const mios = await m.llamar('/api/vender/mios', TEL_ANA);
  assert.equal(mios.status, 200);
  assert.equal(mios.cuerpo.pedidos.length, 1);
  assert.equal((await m.llamar('/api/vender/mios', '4440005555')).cuerpo.pedidos.length, 0);
  // Cancela lo suyo; lo de otra, no.
  const folio = mios.cuerpo.pedidos[0].folio;
  assert.equal((await m.llamar(`/api/vender/apartados/${folio}/cancelar`, '4440005555', {})).status, 404);
  assert.equal((await m.llamar(`/api/vender/apartados/${folio}/cancelar`, TEL_ANA, {})).status, 200);
});

test('#991 la cuenta sale del teléfono verificado cada vez: si gerencia la desactiva o le quita el teléfono, la sesión deja de servir', async (t) => {
  const m = mundo(t);
  cuenta(m.db, ANA, 'revendedora', TEL_ANA);
  const sesion = `Bearer ${token(TEL_ANA)}`;
  const pedir = () => worker.fetch!(new Request(`https://${HOST}/api/vender`, { headers: { authorization: sesion } }) as never, m.env, m.ctx as never);
  assert.equal((await pedir()).status, 200);
  assert.equal(m.consultas(), 1);
  assert.equal((await pedir()).status, 200);
  assert.equal(m.consultas(), 1, 'el mismo token no vuelve a preguntarle a Firebase en 30 s');
  m.db.prepare("update usuarios set activo = 0 where correo = ?").run(ANA);
  assert.equal((await pedir()).status, 403);
  m.db.prepare("update usuarios set activo = 1, telefono = '' where correo = ?").run(ANA);
  assert.equal((await pedir()).status, 403);
  // Con el teléfono de otra persona en su cuenta, el SMS de Ana ya no es de nadie.
  m.db.prepare("update usuarios set telefono = '4440009999' where correo = ?").run(ANA);
  assert.equal((await pedir()).status, 403);
});

test('#991 tope por IP a la API del host; las fotos de un token ya verificado no cuentan y la config sí', async (t) => {
  const m = mundo(t);
  cuenta(m.db, ANA, 'revendedora', TEL_ANA);
  const p = pieza(m.db);
  await m.env.FOTOS.put(`fotos/${p.id}.jpg`, new Uint8Array([255, 216, 255]));
  const claves: string[] = [];
  let libre = true;
  (m.env as any).LIMITE_PORTAL = { async limit({ key }: { key: string }) { claves.push(key); return { success: libre }; } };
  const sesion = `Bearer ${token(TEL_ANA)}`;
  const ver = (ruta: string) => worker.fetch!(new Request(`https://${HOST}${ruta}`, { headers: { authorization: sesion, 'cf-connecting-ip': '203.0.113.9' } }) as never, m.env, m.ctx as never);
  assert.equal((await ver('/api/vender')).status, 200);
  assert.deepEqual(claves, ['203.0.113.9']);
  assert.equal((await ver(`/api/foto/${p.id}`)).status, 200);
  assert.equal(claves.length, 1, 'foto con token ya verificado: sin tope');
  libre = false;
  const bloqueada = await ver('/api/vender');
  assert.equal(bloqueada.status, 429);
  assert.equal(bloqueada.headers.get('retry-after'), '60');
  assert.equal((await ver('/api/revendedora/config')).status, 429);
  assert.equal((await ver('/api/piezas')).status, 429, 'ni lo que no existe escapa del tope');
  assert.equal((await ver('/vender')).status, 200, 'las pantallas no cuentan');
  // Una foto con un token que nunca verificamos sí cuenta (cada uno cuesta una llamada a Firebase).
  const otra = await worker.fetch!(new Request(`https://${HOST}/api/foto/${p.id}`, { headers: { authorization: `Bearer ${token('4448887777')}` } }) as never, m.env, m.ctx as never);
  assert.equal(otra.status, 429);
});

test('#991 el host del personal no cambia: Access sigue mandando y el Bearer de Firebase no abre nada', async (t) => {
  const m = mundo(t);
  cuenta(m.db, ANA, 'revendedora', TEL_ANA);
  const personal = await m.llamar('/api/cuentas', TEL_ANA, undefined, 'GET', 'caja.prueba');   // DEV_USUARIO = gerencia: entra por Access, no por el Bearer
  assert.equal(personal.status, 200);
  assert.ok(personal.cuerpo.usuarios.some((u: any) => u.correo === ANA));
  (m.env as any).DEV_USUARIO = ANA;
  assert.equal((await m.llamar('/api/cuentas', TEL_ANA, undefined, 'GET', 'caja.prueba')).status, 403, 'una revendedora por Access sigue sin Cuentas');
  assert.equal((await m.llamar('/api/vender', null, undefined, 'GET', 'caja.prueba')).status, 200, 'y /vender por Access sigue como siempre');
  // Sin HOST_REVENDEDORA no hay puerta.
  delete m.env.HOST_REVENDEDORA;
  (m.env as any).DEV_USUARIO = DUENO;
  assert.equal((await m.llamar('/api/yo', TEL_ANA)).cuerpo.correo, DUENO, 'sin la variable, el host es uno más del personal');
});

test('#991 gerencia captura el teléfono de la revendedora: 10 dígitos, único, y vacío lo quita; sin el campo no se toca', async (t) => {
  const m = mundo(t);
  cuenta(m.db, ANA, 'revendedora');
  cuenta(m.db, 'bety@revende.mx', 'revendedora');
  const guardar = (correo: string, extra: Record<string, unknown>) => m.llamar('/api/cuentas', null, { correo, nombre: 'Ana R.', roles: ['revendedora'], ...extra }, 'PUT', 'caja.prueba');
  const tel = (correo: string) => (m.db.prepare('select telefono from usuarios where correo = ?').get(correo) as { telefono: string }).telefono;
  for (const malo of ['123', '44400011112', 'abcdefghij', '+14440001111', '4440001111 ext 5']) {
    const r = await guardar(ANA, { telefono: malo });
    assert.equal(r.status, 400, malo);
    assert.equal(r.cuerpo.error, 'El teléfono debe tener 10 dígitos.');
  }
  assert.equal(tel(ANA), '');
  const ok = await guardar(ANA, { telefono: ' (444) 000-1111 ' });
  assert.equal(ok.status, 200);
  assert.equal(ok.cuerpo.telefono, TEL_ANA);
  assert.equal(tel(ANA), TEL_ANA);
  assert.equal((await guardar(ANA, { telefono: '+52 4440001111' })).status, 200);
  // Otra cuenta con el mismo teléfono: error claro y nada cambia.
  const repetido = await guardar('bety@revende.mx', { telefono: TEL_ANA });
  assert.equal(repetido.status, 409);
  assert.equal(repetido.cuerpo.error, 'Ese teléfono ya es de otra cuenta.');
  assert.equal(tel('bety@revende.mx'), '');
  // Guardar la cuenta sin `telefono` (versión vieja de la pantalla, alta, PIN) no lo borra; '' sí.
  assert.equal((await guardar(ANA, { nombre: 'Ana Rivera' })).status, 200);
  assert.equal(tel(ANA), TEL_ANA);
  assert.equal((await guardar(ANA, { telefono: '' })).status, 200);
  assert.equal(tel(ANA), '');
  assert.equal((await guardar('bety@revende.mx', { telefono: TEL_ANA })).status, 200, 'liberado, otra cuenta lo puede tomar');
  // Se lista en /cuentas y la pantalla lo manda al guardar.
  const lista = await m.llamar('/api/cuentas', null, undefined, 'GET', 'caja.prueba');
  assert.equal(lista.cuerpo.usuarios.find((u: any) => u.correo === 'bety@revende.mx').telefono, TEL_ANA);
  const pantalla = publico('cuentas.html');
  assert.match(pantalla, /data-campo="telefono"/);
  assert.match(pantalla, /telefono: nodo\.querySelector\('\[data-campo="telefono"\]'\)\.value/);
  // La migración deja a una base nueva con la columna y el índice único parcial.
  assert.ok(m.db.prepare("select 1 from sqlite_master where type = 'index' and name = 'usuarios_telefono'").get());
  m.db.prepare("update usuarios set telefono = '' where correo = 'bety@revende.mx'").run();
  assert.doesNotThrow(() => { cuenta(m.db, 'c1@x.mx', 'revendedora'); cuenta(m.db, 'c2@x.mx', 'revendedora'); }, 'varias cuentas sin teléfono');
});
