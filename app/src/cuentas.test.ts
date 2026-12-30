// node --test src/cuentas.test.ts
// Quien entra y a que. El JWT se firma aqui con una llave generada en la prueba:
// lo que se prueba es que solo pase uno firmado, vigente, para esta aplicacion.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { permiso, puede, verificarJwt, leerRoles, leerUsuario, puedeEditarInventario, type Usuario } from './cuentas.ts';
import { tienda, DUENO } from './prueba-d1.ts';

const usuario = (roles: Usuario['roles'], activo = true): Usuario => ({ correo: 'a@b.mx', nombre: 'A', roles, activo, caja:'', editar_inventario:false });

test('cada rol entra a lo suyo y gerencia a todo', () => {
  const cajero = usuario(['cajero']);
  const capturista = usuario(['capturista']);
  const dueno = usuario(['dueno']);
  const ambos = usuario(['cajero', 'capturista']);

  assert.equal(puede(cajero, permiso('/caja', 'GET')), true);
  assert.equal(puede(cajero, permiso('/api/ventas', 'POST')), true);
  assert.equal(puede(cajero, permiso('/admin', 'GET')), false);
  assert.equal(puede(cajero, permiso('/api/borradores', 'GET')), false);
  assert.equal(puede(cajero, permiso('/api/foto/x', 'GET')), true);   // miniatura en la caja (#358)

  assert.equal(puede(capturista, permiso('/captura', 'GET')), true);
  assert.equal(puede(capturista, permiso('/admin.html', 'GET')), true);
  assert.equal(puede(capturista, permiso('/api/borradores/x', 'PATCH')), true);
  assert.equal(puede(capturista, permiso('/api/config', 'GET')), true);
  assert.equal(puede(capturista, permiso('/api/config', 'PUT')), false);
  assert.equal(puede(capturista, permiso('/caja', 'GET')), false);

  for (const ruta of ['/reportes', '/cuentas', '/api/reportes', '/api/cuentas', '/api/solicitudes/x/resolver']) {
    assert.equal(puede(cajero, permiso(ruta, 'GET')), false, ruta);
    assert.equal(puede(capturista, permiso(ruta, 'GET')), false, ruta);
    assert.equal(puede(dueno, permiso(ruta, 'GET')), true, ruta);
  }
  assert.equal(puede(ambos, permiso('/caja', 'GET')) && puede(ambos, permiso('/captura', 'GET')), true);
});

test('una pantalla o API que nadie listo es solo dgerencia', () => {
  assert.deepEqual(permiso('/pantalla-nueva', 'GET'), []);
  assert.deepEqual(permiso('/api/algo-nuevo', 'POST'), []);
  assert.deepEqual(permiso('/api/ropa-ia', 'GET'), ['capturista']);
  assert.deepEqual(permiso('/api/ropa-ia/abc/aceptar', 'POST'), ['capturista']);
  assert.deepEqual(permiso('/api/recortes', 'GET'), ['capturista']);
  assert.deepEqual(permiso('/api/recortes/abc/original', 'POST'), ['capturista']);
  assert.deepEqual(permiso('/api/portadas', 'GET'), ['capturista']);   // #890: sin FEP, sin vendedor
  assert.deepEqual(permiso('/api/portadas/abc/imagen', 'GET'), ['capturista']);
  assert.deepEqual(permiso('/api/portadas/abc/aprobar', 'POST'), ['capturista']);
  assert.equal(puede(usuario(['cajero', 'capturista']), permiso('/pantalla-nueva', 'GET')), false);
});

test('sin cuenta activa solo se ve lo de pedir acceso', () => {
  assert.equal(permiso('/sin-acceso', 'GET'), 'cuenta');
  assert.equal(permiso('/api/yo', 'GET'), 'cuenta');
  assert.equal(permiso('/api/solicitudes/acceso', 'POST'), 'cuenta');
  assert.equal(permiso('/api/salud', 'GET'), 'libre');
  assert.equal(puede(null, permiso('/', 'GET')), false);
  assert.equal(puede(usuario(['dueno'], false), permiso('/caja', 'GET')), false);   // desactivado
  // Un .js dentro de /api no se cuela como archivo de pantalla.
  assert.deepEqual(permiso('/api/reportes.js', 'GET'), []);
});

test('los roles guardados se leen sin dejar pasar uno inventado', () => {
  assert.deepEqual(leerRoles('dueno, cajero,admin,'), ['dueno', 'cajero']);
});

/* ---------- JWT ---------- */

const b64url = (datos: Uint8Array | string) =>
  Buffer.from(datos).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const par = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
) as CryptoKeyPair;
const otro = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
) as CryptoKeyPair;

const AUD = 'aud-escaner';
const EMISOR = 'https://equipo.cloudflareaccess.com';
const AHORA = 1_790_000_000;
const llave = async (kid: string) => (kid === 'k1' ? par.publicKey : undefined);

async function firmar(carga: Record<string, unknown>, privada = par.privateKey, kid = 'k1', alg = 'RS256') {
  const cabeza = `${b64url(JSON.stringify({ alg, kid }))}.${b64url(JSON.stringify(carga))}`;
  const firma = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privada, new TextEncoder().encode(cabeza)));
  return `${cabeza}.${b64url(firma)}`;
}

const BUENA = { aud: [AUD], iss: EMISOR, exp: AHORA + 600, nbf: AHORA - 10, email: 'Cajera@Gmail.com' };

test('un JWT de Access valido da el correo, en minusculas', async () => {
  assert.equal(await verificarJwt(await firmar(BUENA), AUD, EMISOR, llave, AHORA), 'cajera@gmail.com');
});

test('se rechaza el JWT de otra aplicacion, otro equipo, vencido, sin correo o mal firmado', async () => {
  const casos: [string, string][] = [
    ['otra aplicacion', await firmar({ ...BUENA, aud: ['aud-captura'] })],
    ['otro equipo', await firmar({ ...BUENA, iss: 'https://otro.cloudflareaccess.com' })],
    ['vencido', await firmar({ ...BUENA, exp: AHORA - 1 })],
    ['sin correo', await firmar({ ...BUENA, email: '' })],
    ['firmado con otra llave', await firmar(BUENA, otro.privateKey)],
    ['kid desconocido', await firmar(BUENA, par.privateKey, 'k2')],
    ['algoritmo none', await firmar(BUENA, par.privateKey, 'k1', 'none')],
    ['basura', 'no.es.jwt'],
  ];
  for (const [nombre, token] of casos) {
    assert.equal(await verificarJwt(token, AUD, EMISOR, llave, AHORA), null, nombre);
  }
  // Cambiar el correo despues de firmar rompe la firma.
  const [cabeza, , firma] = (await firmar(BUENA)).split('.');
  const alterado = `${cabeza}.${b64url(JSON.stringify({ ...BUENA, email: 'dueno@gmail.com' }))}.${firma}`;
  assert.equal(await verificarJwt(alterado, AUD, EMISOR, llave, AHORA), null);
});

test('dos dueños quitandose el rol a la vez: uno pasa y el otro no; nunca queda la tienda sin dueño (Issue #253)', async () => {
  const { db, env, pedir } = tienda();
  const OTRO = 'otro@prueba.mx';
  db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, 'Otro', 'dueno', 1, '', '')`).run(OTRO);
  const duenos = () => (db.prepare(`select count(*) n from usuarios where activo = 1 and roles like '%dueno%'`).get() as { n: number }).n;
  const quitar = (correo: string, extra = {}) => pedir('/api/cuentas', { correo, nombre: 'X', roles: ['cajero'], ...extra }, 'PUT');

  const estados = (await Promise.all([quitar(DUENO), quitar(OTRO)])).map((r) => r.status).sort();
  assert.deepEqual(estados, [200, 400]);
  assert.equal(duenos(), 1);
  const queda = (db.prepare(`select correo from usuarios where roles like '%dueno%'`).get() as { correo: string }).correo;
  (env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = queda;
  assert.equal((await pedir('/api/cuentas', { correo: queda, nombre: 'X', roles: ['dueno'], activo: false }, 'PUT')).status, 400);

  // Aprobar una solicitud que le quitaria el rol al ultimo: 400 y la solicitud sigue pendiente (todo el batch se deshace).
  db.prepare(`insert into solicitudes (id, tipo, correo, nombre, justificacion, creado_en) values ('s1', 'acceso', ?, 'X', '', '')`).run(queda);
  assert.equal((await pedir('/api/solicitudes/s1/resolver', { aprobar: true, roles: ['cajero'] })).status, 400);
  assert.equal((db.prepare(`select estado from solicitudes where id = 's1'`).get() as { estado: string }).estado, 'pendiente');
  assert.equal(duenos(), 1);
});

test('#1161 aprobar una solicitud de acceso pone tienda y caja (R2 incluida) y reactivar a alguien de baja no revive su PIN', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  const como = (correo: string) => { (env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const solicitud = (id: string, correo: string, datos = '{}') => db.prepare(
    `insert into solicitudes (id, tipo, correo, nombre, justificacion, datos, creado_en) values (?, 'acceso', ?, 'Nueva', 'cajera', ?, '')`).run(id, correo, datos);
  const cuenta = (correo: string) => db.prepare('select roles, activo, tienda, caja, pin_hash from usuarios where correo = ?').get(correo) as Record<string, unknown> | undefined;

  // La persona dice su tienda al pedir acceso; queda en `datos` para que gerencia la vea.
  como('rosa@prueba.mx');
  assert.equal((await pedir('/api/solicitudes/acceso', { nombre: 'Rosa', justificacion: 'cajera de Romero', tienda: 'romero' })).status, 201);
  assert.equal((await pedir('/api/solicitudes/acceso', { nombre: 'Rosa', justificacion: 'otra vez', tienda: 'narnia' })).status, 200);
  como(DUENO);
  const { id: idRosa, datos } = db.prepare("select id, datos from solicitudes where correo = 'rosa@prueba.mx'").get() as { id: string; datos: string };
  assert.deepEqual(JSON.parse(datos), {}, 'lo que no es tienda no se guarda');

  // Computadora sin tienda: 400 (R2) y la solicitud sigue pendiente; caja de otra tienda: 400.
  solicitud('s-pc', 'pc@prueba.mx');
  assert.equal((await pedir('/api/solicitudes/s-pc/resolver', { aprobar: true, roles: ['computadora'] })).status, 400);
  assert.equal((await pedir('/api/solicitudes/s-pc/resolver', { aprobar: true, roles: ['computadora'], tienda: '' })).status, 400);
  assert.equal(cuenta('pc@prueba.mx'), undefined);
  assert.equal((await pedir(`/api/solicitudes/${idRosa}/resolver`, { aprobar: true, roles: ['cajero'], tienda: 'romero', caja: 'Caja 1' })).status, 400);
  const ok = await pedir(`/api/solicitudes/${idRosa}/resolver`, { aprobar: true, roles: ['cajero'], tienda: 'romero', caja: 'Romero 1' });
  assert.equal(ok.status, 200, JSON.stringify(ok.cuerpo));
  assert.deepEqual({ ...cuenta('rosa@prueba.mx') }, { roles: 'cajero', activo: 1, tienda: 'romero', caja: 'Romero 1', pin_hash: '' });
  assert.equal((await pedir('/api/solicitudes/s-pc/resolver', { aprobar: true, roles: ['computadora'], tienda: 'salk' })).status, 200);
  assert.equal(cuenta('pc@prueba.mx')!.tienda, 'salk');
  // Cliente viejo (sin tienda ni caja): como antes.
  solicitud('s-viejo', 'viejo@prueba.mx');
  assert.equal((await pedir('/api/solicitudes/s-viejo/resolver', { aprobar: true, roles: ['cajero'] })).status, 200);
  assert.equal(cuenta('viejo@prueba.mx')!.tienda, '');

  // SEG-10: Rosa tiene PIN, se le da de baja, pide acceso otra vez y se aprueba: el PIN viejo ya no abre la caja.
  assert.equal((await pedir('/api/cuentas/pin', { correo: 'rosa@prueba.mx', pin: '482913' }, 'PUT')).status, 200);
  assert.notEqual(cuenta('rosa@prueba.mx')!.pin_hash, '');
  assert.equal((await pedir('/api/cuentas', { correo: 'rosa@prueba.mx', nombre: 'Rosa', roles: ['cajero'], activo: false }, 'PUT')).status, 200);
  como('rosa@prueba.mx');
  assert.equal((await pedir('/api/solicitudes/acceso', { nombre: 'Rosa', justificacion: 'regreso' })).status, 201);
  como(DUENO);
  const idOtra = (db.prepare("select id from solicitudes where correo = 'rosa@prueba.mx' and estado = 'pendiente'").get() as { id: string }).id;
  assert.equal((await pedir(`/api/solicitudes/${idOtra}/resolver`, { aprobar: true, roles: ['cajero'] })).status, 200);
  assert.equal(cuenta('rosa@prueba.mx')!.pin_hash, '', 'sin PIN: gerencia le pone uno nuevo');
  assert.equal((await pedir('/api/cuentas')).cuerpo.usuarios.find((u: any) => u.correo === 'rosa@prueba.mx').tiene_pin, false);
  assert.notEqual((await pedir('/api/cajeros/entrar', { correo: 'rosa@prueba.mx', pin: '482913' })).status, 200);
  // Una cuenta activa que se reaprueba (alta por otra vía) conserva su PIN.
  assert.equal((await pedir('/api/cuentas/pin', { correo: 'rosa@prueba.mx', pin: '482913' }, 'PUT')).status, 200);
  solicitud('s-activa', 'rosa@prueba.mx');
  assert.equal((await pedir('/api/solicitudes/s-activa/resolver', { aprobar: true, roles: ['cajero'] })).status, 200);
  assert.notEqual(cuenta('rosa@prueba.mx')!.pin_hash, '');
});

test('#1161 /cuentas: la solicitud de acceso trae tienda y caja, y una primera carga fallida no deja la página en blanco ni sin sondeo', () => {
  const html = readFileSync('public/cuentas.html', 'utf8');
  const guion = html.slice(html.indexOf('<script type="module">'));
  assert.doesNotMatch(guion, /^await cargar\(\);/m, 'un await cargar() suelto rechaza el módulo y el setInterval nunca arranca');
  assert.ok(guion.indexOf('setInterval(') < guion.indexOf('await Promise.all([arrancar()'), 'el sondeo arranca antes de esperar la carga');
  assert.match(guion, /textContent: 'Reintentar'/);
  assert.match(guion, /\$\{selectorTienda\(tiendaPedida\(s\)\)\}/);
  assert.match(guion, /tienda: nodo\.querySelector\('\[data-campo="tienda"\]'\)\.value, caja:/);
  assert.match(readFileSync('public/sin-acceso.html', 'utf8'), /¿En qué tienda trabajas\?/);
});

test('Editar inventario: solo gerencia lo guarda; se lee en cuentas y yo; cliente anterior conserva la casilla', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  const cuenta = { correo:'cap@prueba.mx', nombre:'Captura', roles:['capturista'] };
  const guardar = (extra = {}) => pedir('/api/cuentas', { ...cuenta, ...extra }, 'PUT');
  assert.equal((await guardar()).cuerpo.editar_inventario, false);
  assert.equal((await guardar({ editar_inventario:true })).cuerpo.editar_inventario, true);
  assert.equal((await guardar({ nombre:'Nuevo nombre' })).cuerpo.editar_inventario, true);
  assert.equal((await leerUsuario(env, cuenta.correo))!.editar_inventario, true);
  const lista = await pedir('/api/cuentas');
  assert.equal(lista.cuerpo.usuarios.find((u: any) => u.correo === cuenta.correo).editar_inventario, true);
  for (const crudo of [1, 'true', null]) assert.equal((await guardar({ editar_inventario:crudo })).status, 400);
  env.DEV_USUARIO = cuenta.correo;
  assert.equal((await pedir('/api/yo')).cuerpo.usuario.editar_inventario, true);
  assert.equal((await guardar({ editar_inventario:false })).status, 403);
  env.DEV_USUARIO = DUENO;
  assert.equal((await guardar({ editar_inventario:false })).cuerpo.editar_inventario, false);
  assert.equal((await leerUsuario(env, cuenta.correo))!.editar_inventario, false);
  for (const rol of ['dueno','capturista','finanzas','cajero','computadora','auxiliar'] as const) {
    const u = usuario([rol]);
    assert.equal(puedeEditarInventario(u), rol === 'dueno');
    u.editar_inventario = true;
    assert.equal(puedeEditarInventario(u), ['dueno','capturista','finanzas'].includes(rol));
    assert.equal(puede(u, permiso('/api/piezas/uuid/existencia', 'POST')), ['dueno','capturista','finanzas'].includes(rol));
    u.activo = false; assert.equal(puedeEditarInventario(u), false);
  }
  const html = readFileSync('public/cuentas.html', 'utf8');
  assert.match(html, /data-campo="editar_inventario".*Editar inventario/);
  assert.match(html, /editar_inventario: nodo.querySelector\('\[data-campo="editar_inventario"\]'\).checked/);
});

test('#995 /cuentas: la fila no usa la cuadrícula fija que aplastaba nombre y correo; el alta captura el celular sin borrar uno existente', () => {
  const html = readFileSync('public/cuentas.html', 'utf8');
  const estilo = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  // La regla vieja tenía 8 columnas para 9 hijos y las «auto» se comían el ancho del nombre.
  assert.doesNotMatch(estilo, /\.fila\s*\{[^}]*grid-template-columns:[^;]*auto/);
  assert.match(estilo, /\.controles\s*\{[^}]*grid-column:\s*1\s*\/\s*-1[^}]*flex-wrap:\s*wrap/);
  assert.match(estilo, /input\[type=tel\]/, 'la casilla de celular lleva el mismo estilo que las demás');
  // Cada fila (usuario y alta) son exactamente: quién, permisos y el renglón de controles.
  const fila = html.slice(html.indexOf('datos.usuarios.map((u) => `'), html.indexOf("`).join('');", html.indexOf('datos.usuarios.map((u) => `')));
  for (const parte of ['class="quien"', 'class="permisos"', 'class="controles"']) {
    assert.ok(fila.includes(parte), `fila de usuario: ${parte}`);
    assert.ok(html.slice(html.indexOf('id="alta"'), html.indexOf('id="aviso-alta"')).includes(parte), `alta: ${parte}`);
  }
  const controles = fila.slice(fila.indexOf('class="controles"'));
  for (const parte of ['${selectorTienda(', '${selectorCaja(', 'data-campo="pin"', 'data-campo="telefono"', 'data-campo="activo"', 'data-accion="guardar"'])
    assert.ok(controles.includes(parte), `${parte} va en los controles`);
  assert.match(html.slice(html.indexOf('id="alta"')), /data-campo="telefono"/);
  assert.match(html, /\.\.\.\(telefono \? \{ telefono \} : \{\}\)/, 'el alta solo manda el teléfono si se escribió');
  for (const rol of ['Finanzas', 'Auxiliar', 'Revendedora', 'Inversionista']) assert.match(html, new RegExp(`: '${rol}'`));
});

test('schema + todas las migraciones en prueba-d1 deja el permiso completo y cerrado por omisión', (t) => {
  const { db } = tienda(); t.after(() => db.close());
  const columna = db.prepare('pragma table_info(usuarios)').all().find((c) => c.name === 'editar_inventario')!;
  assert.equal(columna.notnull, 1); assert.equal(columna.dflt_value, '0');
  assert.equal(db.prepare('select editar_inventario from usuarios where correo = ?').get(DUENO)!.editar_inventario, 0);
  assert.throws(() => db.exec('update usuarios set editar_inventario = 2'), /CHECK/);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
});

test('050 sobre la base anterior conserva usuarios, stock e historial y no reconstruye tablas', (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec('pragma foreign_keys = on');
  for (const f of ['schema.sql', ...readdirSync('.').filter((f) => /^migracion-\d+/.test(f) && !f.startsWith('migracion-050-')).sort()])
    db.exec(readFileSync(f, 'utf8'));
  db.exec(`insert into usuarios (correo,nombre,roles,activo,caja,pin_hash,creado_en,actualizado_en)
    values ('cap@prueba.mx','Captura','capturista',1,'Caja 2','hash sintético','','');
    insert into productos (id,nombre,stock,semana_ingreso,creado_en,actualizado_en) values ('pieza','Pieza',8,'S40','','');
    insert into conteo_ajustes (id,producto_id,motivo,cantidad,antes,despues,ajustado_por,ajustado_en)
    values ('rastro','pieza','robo',1,9,8,'cap@prueba.mx','');`);
  const usuarios = db.prepare('select * from usuarios').all(), productos = db.prepare('select * from productos').all(), rastros = db.prepare('select * from conteo_ajustes').all();
  const sql = readFileSync('migracion-050-editar-inventario.sql', 'utf8');
  assert.doesNotMatch(sql, /\b(drop|rename|delete|writable_schema)\b/i);
  assert.ok(sql.split('\n').every((linea) => /^\s*--/.test(linea) || !linea.includes('--')));
  db.exec(sql);
  for (const u of db.prepare('select * from usuarios').all()) {
    const { editar_inventario, ...anterior } = u;
    assert.equal(editar_inventario, 0); assert.deepEqual(anterior, { ...usuarios[0] });
  }
  assert.deepEqual(db.prepare('select * from productos').all(), productos);
  assert.deepEqual(db.prepare('select * from conteo_ajustes').all(), rastros);
  for (const motivo of ['entrada', 'correccion']) db.prepare(`insert into conteo_ajustes
    (id,producto_id,motivo,cantidad,antes,despues,ajustado_por,ajustado_en) values (?,'pieza',?,1,8,9,'prueba','')`).run(motivo, motivo);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
});

test('inversionista (#610): solo GET /tablero y GET /api/tablero; todo lo demas es dgerencia', () => {
  const inversionista = usuario(['inversionista']);
  assert.equal(puede(inversionista, permiso('/tablero', 'GET')), true);
  assert.equal(puede(inversionista, permiso('/tablero.html', 'GET')), true);
  assert.equal(puede(inversionista, permiso('/api/tablero', 'GET')), true);
  assert.equal(puede(inversionista, permiso('/api/tablero', 'POST')), false);
  assert.equal(puede(inversionista, permiso('/api/tablero', 'PUT')), false);
  assert.equal(puede(inversionista, permiso('/api/tablero', 'DELETE')), false);
  assert.equal(puede(inversionista, permiso('/tablero.js', 'GET')), true);   // codigo sin datos, como para cualquier cuenta
  assert.equal(puede(inversionista, permiso('/fuentes/anton-400.woff2', 'GET')), true);   // fuentes del tablero, sin datos
  // Las vistas de detalle (?vista=) viajan por la misma ruta: el query no entra al permiso, asi que la regla es la misma (solo GET).
  // Una ruta con la vista en el camino NO existe: cae en el dueno, y la vista que no existe la corta tablero.ts con 404.
  for (const metodo of ['GET', 'POST', 'PUT', 'DELETE']) {
    assert.equal(puede(inversionista, permiso('/api/tablero/ventas', metodo)), false, `${metodo} /api/tablero/ventas`);
    assert.equal(puede(inversionista, permiso('/api/tablero/ventas/x', metodo)), false);
  }
  assert.equal(puede(inversionista, permiso('/api/tablero/cache-v1', 'GET')), false);
  assert.equal(puede(usuario(['cajero']), permiso('/api/tablero', 'GET')), false);
  for (const [ruta, metodo] of [
    ['/reportes', 'GET'], ['/api/reportes', 'GET'], ['/api/reportes/tickets', 'GET'], ['/api/reportes/tickets.csv', 'GET'],
    ['/api/ventas/abc', 'GET'], ['/api/pedidos', 'GET'], ['/api/gastos', 'GET'], ['/api/cuentas', 'GET'], ['/api/avisos', 'GET'],
    ['/api/mensajes', 'GET'], ['/api/config', 'GET'], ['/api/config', 'PUT'], ['/caja', 'GET'], ['/inventario', 'GET'],
    ['/', 'GET'], ['/index', 'GET'], ['/gastos', 'GET'], ['/nomina', 'GET'], ['/api/nomina', 'GET'],
  ] as const) {
    assert.equal(puede(inversionista, permiso(ruta, metodo)), false, `${metodo} ${ruta}`);
  }
  assert.equal(puede(usuario(['dueno']), permiso('/tablero', 'GET')), true);
  assert.equal(puede(usuario(['cajero']), permiso('/tablero', 'GET')), false);
  assert.equal(puede(usuario(['revendedora']), permiso('/api/tablero', 'GET')), false);
  assert.equal(puede(usuario(['inversionista'], false), permiso('/tablero', 'GET')), false);
  assert.deepEqual(leerRoles('inversionista, socio'), ['inversionista']);   // «socio» no es un rol
});

test('#1161 la portada abre a todo rol interno (auxiliar, FEP, supervisor); revendedora, inversionista y computadora siguen fuera', () => {
  for (const rol of ['cajero', 'capturista', 'auxiliar', 'finanzas', 'supervisor', 'dueno'] as const) {
    assert.equal(puede(usuario([rol]), permiso('/', 'GET')), true, `/ ${rol}`);
    assert.equal(puede(usuario([rol]), permiso('/index.html', 'GET')), true, `/index ${rol}`);
  }
  for (const rol of ['revendedora', 'inversionista', 'computadora', 'entrenamiento'] as const) {
    assert.equal(puede(usuario([rol]), permiso('/', 'GET')), false, `/ ${rol}`);
  }
  assert.equal(puede(usuario(['auxiliar'], false), permiso('/', 'GET')), false, 'cuenta inactiva');
  // La tarjeta «Dinero» se enseña a FEP (#910), que sí abre /dinero.
  const portada = readFileSync('public/index.html', 'utf8');
  assert.match(portada, /href="\/dinero" data-roles="finanzas"/);
  assert.equal(puede(usuario(['finanzas']), permiso('/dinero', 'GET')), true);
});

test('#1076 /piso y confirmar-existencia: roles internos autorizados, externos fuera', () => {
  for (const rol of ['cajero', 'capturista', 'computadora', 'auxiliar', 'supervisor', 'dueno'] as const) {
    const u = usuario([rol]);
    assert.equal(puede(u, permiso('/piso', 'GET')), true, `GET /piso ${rol}`);
    assert.equal(puede(u, permiso('/api/ml/piso/confirmar', 'POST')), true, `POST confirmar ${rol}`);
    assert.equal(puede(u, permiso('/api/ml/piso/resumen', 'GET')), true, `GET resumen ${rol}`);
    assert.equal(puede(u, permiso('/api/foto/abc', 'GET')), true, `GET foto ${rol}`);
  }
  for (const rol of ['finanzas', 'revendedora', 'inversionista'] as const) {
    const u = usuario([rol]);
    assert.equal(puede(u, permiso('/piso', 'GET')), false, `GET /piso ${rol}`);
    assert.equal(puede(u, permiso('/api/ml/piso/confirmar', 'POST')), false, `POST confirmar ${rol}`);
    assert.equal(puede(u, permiso('/api/ml/piso/resumen', 'GET')), false, `GET resumen ${rol}`);
  }
  // confirmar-existencia sigue la misma regla de inventario (capturista/finanzas/dueno) y /api/foto/x requiere estar activo.
  assert.equal(puede(usuario(['capturista']), permiso('/api/piezas/uuid/confirmar-existencia', 'POST')), true);
  assert.equal(puede(usuario(['finanzas']), permiso('/api/piezas/uuid/confirmar-existencia', 'POST')), true);
  assert.equal(puede(usuario(['cajero']), permiso('/api/piezas/uuid/confirmar-existencia', 'POST')), false);
});

test('#1319 /cuentas: una solicitud que llega no vuelve a pintar las demás ni mueve «Aprobar»', () => {
  const html = readFileSync('public/cuentas.html', 'utf8');
  for (const lista of ['cancelaciones', 'cupones', 'descuentos']) {
    assert.ok(html.includes(`pintarSolicitudes('${lista}', lista, `), lista);
    assert.doesNotMatch(html, new RegExp(`getElementById\\('${lista}'\\)\\.innerHTML`), lista);
  }
  const pintar = html.slice(html.indexOf('function pintarSolicitudes'), html.indexOf('// La pestana cuenta'));
  assert.match(pintar, /dataset\.firma === firma\) return ya\.get/, 'la tarjeta que no cambió conserva su nodo');
  assert.match(pintar, /scrollBy\(0, ancla\.getBoundingClientRect\(\)\.top - antes\)/);
});
