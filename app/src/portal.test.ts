import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.ts';
import { tienda, codigoPrueba, PRODUCTO, DUENO } from './prueba-d1.ts';
import { readFileSync } from 'node:fs';
import { BASES } from './legal.ts';
import { vencerPedidos } from './pedidos.ts';
import { viernesDeEnvio } from '../public/venta.js';

const codificar = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url');
const token = (uid: string, phone: string, extra: Record<string, unknown> = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return `${codificar({ alg: 'RS256' })}.${codificar({
    aud: 'prueba-firebase', iss: 'https://securetoken.google.com/prueba-firebase', sub: uid,
    exp: now + 3600, iat: now, auth_time: now, phone_number: phone,
    firebase: { sign_in_provider: 'phone' }, ...extra,
  })}.firma`;
};

function portalDePrueba() {
  const { db, env, pedir } = tienda();
  env.HOST_PORTAL = 'portal.prueba';
  env.FIREBASE_PROJECT_ID = 'prueba-firebase';
  env.FIREBASE_WEB_API_KEY = 'clave-de-prueba';
  const fetchOriginal = globalThis.fetch;
  // Como Google: una cuenta nunca revocada no trae validSince.
  let validSince: number | undefined;
  globalThis.fetch = async (_url, options) => {
    const t = JSON.parse(String(options?.body ?? '{}')).idToken as string;
    const claims = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()) as { sub: string; phone_number: string };
    return Response.json({ users: [{ localId: claims.sub, phoneNumber: claims.phone_number, ...(validSince === undefined ? {} : { validSince: String(validSince) }) }] });
  };
  // Lo que la app deja para despues de responder (avisos): `esperar()` lo termina.
  const pendientes: Promise<unknown>[] = [];
  const llamar = async (ruta: string, auth: string, body?: unknown, method = 'GET') => {
    const response = await worker.fetch!(new Request(`https://portal.prueba${ruta}`, {
      method, headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }) as never, env, { waitUntil: (x: Promise<unknown>) => { pendientes.push(x); } } as never);
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const registrar = (uid: string, phone: string) => llamar('/api/portal/registro', token(uid, phone), {
    nombre: 'Cliente', acepta_bases: true, declara_mayor_edad:true, bases_version: 'prueba-1',
  }, 'POST');
  const esperar = async () => { await Promise.allSettled(pendientes.splice(0)); };
  return { db, env, pedir, llamar, registrar, esperar, setValidSince: (v: number | undefined) => { validSince = v; },
    cerrar: () => { globalThis.fetch = fetchOriginal; db.close(); } };
}

test('portal cerrado por defecto, host público aislado, token/proyecto/revocación y teléfono canónico', async () => {
  const p = portalDePrueba();
  try {
    assert.equal((await p.llamar('/api/socios', token('a', '+524441112222'))).status, 404);
    assert.equal((await p.llamar('/admin', token('a', '+524441112222'))).status, 404);
    assert.equal((await p.llamar('/api/portal/llegada', token('a', '+524441112222'))).status, 404);
    assert.equal((await p.llamar('/api/portal/yo', token('a', '+524441112222', { aud: 'otro' }))).status, 401);
    assert.equal((await p.llamar('/api/portal/yo', token('a', '+14441112222'))).status, 401);
    p.setValidSince(Math.floor(Date.now() / 1000) + 1);
    assert.equal((await p.llamar('/api/portal/yo', token('a', '+524441112222'))).status, 401);
    p.setValidSince(0);
    p.env.PORTAL_REGISTRO_ABIERTO = '';
    assert.equal((await p.registrar('a', '+524441112222')).status, 503);
    p.env.PORTAL_REGISTRO_ABIERTO = 'si';
    p.env.BASES_APROBADAS_VERSION = 'borrador-2026';
    assert.equal((await p.registrar('a', '+524441112222')).status, 503);
  } finally { p.cerrar(); }
});

test('sólo el UID titular consulta saldo y recibos; teléfono duplicado no enlaza al socio', async () => {
  const p = portalDePrueba();
  try {
    const a = await p.registrar('uid-a', '+524441112222');
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal((await p.registrar('uid-a', '+524441112222')).body.numero, a.body.numero);
    assert.equal((await p.registrar('uid-b', '+524441112222')).status, 409);
    const b = await p.registrar('uid-b', '+524443334444');
    assert.equal(b.status, 200);
    assert.equal((await p.llamar('/api/portal/saldo', token('uid-a', '+524441112222'))).body.regalo_sujeto_minimo, 300_00);
    const venta = await p.pedir('/api/ventas', {
      id: crypto.randomUUID(), cliente_id: a.body.id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }],
      forma_pago: 'efectivo', efectivo: 25000,
    });
    assert.equal(venta.status, 201);
    p.db.prepare('update productos set precio = 30000 where id = ?').run(PRODUCTO);
    const segunda = await p.pedir('/api/ventas', { id: crypto.randomUUID(), cliente_id: a.body.id,
      lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'tarjeta', efectivo: 0 });
    assert.equal(segunda.status, 201);
    assert.equal((await p.pedir(`/api/ventas/${segunda.cuerpo.id}/cancelar`, { motivo: 'prueba' })).status, 200);
    const historialA = await p.llamar('/api/portal/recibos?limit=1', token('uid-a', '+524441112222'));
    const historialB = await p.llamar('/api/portal/recibos', token('uid-b', '+524443334444'));
    assert.equal(historialA.body.recibos.length, 1);
    assert.ok(historialA.body.siguiente);
    const pagina2 = await p.llamar(`/api/portal/recibos?limit=1&cursor=${historialA.body.siguiente}`, token('uid-a', '+524441112222'));
    assert.equal(pagina2.body.recibos.length, 1);
    assert.notEqual(historialA.body.recibos[0].id, pagina2.body.recibos[0].id);
    assert.equal(historialB.body.recibos.length, 0);
    assert.equal((await p.llamar(`/api/portal/recibos/${venta.cuerpo.id}`, token('uid-b', '+524443334444'))).status, 404);
    const detalle = await p.llamar(`/api/portal/recibos/${venta.cuerpo.id}`, token('uid-a', '+524441112222'));
    assert.equal(detalle.body.lineas[0].precio, 25000);
    assert.equal(detalle.body.pago_monetario, 25000);
    assert.equal(detalle.body.d_ganados, 2000);
    assert.equal(detalle.body.tipo, 'recibo_de_compra_no_factura');
    assert.equal((await p.llamar(`/api/portal/recibos/${segunda.cuerpo.id}`, token('uid-a', '+524441112222'))).body.cancelada, true);
  } finally { p.cerrar(); }
});

test('registro web requiere declaración adulta y conserva versión y hora del consentimiento', async () => {
  const p = portalDePrueba();
  try {
    const auth = token('uid-adulto', '+524441234567');
    const body = { nombre:'Cliente', acepta_bases:true, bases_version:'prueba-1' };
    assert.equal((await p.llamar('/api/portal/registro', auth, body, 'POST')).status, 400);
    assert.equal((await p.llamar('/api/portal/registro', auth,
      { ...body, declara_mayor_edad:false }, 'POST')).status, 400);
    assert.equal((await p.llamar('/api/portal/registro', auth,
      { ...body, declara_mayor_edad:true }, 'POST')).status, 200);
    const primera = p.db.prepare('select bases_version, bases_aceptadas_en from clientes where auth_uid=?').get('uid-adulto')!;
    assert.equal(primera.bases_version, 'prueba-1');
    assert.ok(Date.parse(String(primera.bases_aceptadas_en)) > 0);
    assert.equal((await p.llamar('/api/portal/registro', auth,
      { ...body, declara_mayor_edad:true }, 'POST')).status, 200);
    assert.equal(p.db.prepare('select bases_aceptadas_en from clientes where auth_uid=?').get('uid-adulto')!.bases_aceptadas_en,
      primera.bases_aceptadas_en);
  } finally { p.cerrar(); }
});

test('cupos 50/50, reemplazo atómico, cupo online recuperado y presupuesto', async () => {
  const p = portalDePrueba();
  try {
    const online = await p.registrar('uid-0', '+524440000000');
    assert.equal(online.body.premio.importe, 300_00);
    const first = await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, online.body.id) });
    assert.equal(first.cuerpo.premio.importe, 500_00);
    assert.equal((await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, online.body.id) })).cuerpo.premio.importe, 500_00);
    const next = await p.registrar('uid-1', '+524440000001');
    assert.equal(next.body.premio.importe, 300_00); // cupo online devuelto
    for (let n = 2; n <= 50; n++) await p.registrar(`uid-${n}`, `+52444${String(n).padStart(7, '0')}`);
    assert.equal((await p.registrar('uid-51', '+524440000051')).body.premio, null);
    p.db.prepare("update dolarones_lotes set vence_en = '2020-01-01T00:00:00.000Z' where id = (select lote_id from premios_apertura where canal = 'online' and orden = 2)").run();
    assert.equal((await p.registrar('uid-52', '+524440000052')).body.premio, null);
    for (let n = 1; n <= 50; n++) {
      const staff = await p.pedir('/api/socios', { id: crypto.randomUUID(), nombre: 'Cliente',
        telefono: `555${String(n).padStart(7, '0')}`, pin: '1234', acepta_bases: true, declara_mayor_edad:true });
      assert.equal(staff.status, 201);
      const arrival = await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, staff.cuerpo.id) });
      assert.equal(arrival.cuerpo.premio === null, n === 50);
    }
    const sums = p.db.prepare('select canal, count(cliente_id) as n, sum(importe) as total from premios_apertura group by canal order by canal').all() as { canal: string; n: number; total: number }[];
    assert.deepEqual(sums.map((s) => ({ ...s })), [{ canal: 'online', n: 50, total: 730000 }, { canal: 'tienda', n: 50, total: 770000 }]);
    assert.equal(p.db.prepare("select sum(importe) as n from dolarones_lotes where origen='regalo'").get()!.n, 15_000_00 + 300_00);
    assert.equal(p.db.prepare("select sum(importe) as n from dolarones_movimientos where tipo in ('regalo','reemplazo')").get()!.n, 15_000_00);
  } finally { p.cerrar(); }
});

test('la llegada física se acredita con el código que el cliente genera, no con un número (#839)', async () => {
  const p = portalDePrueba();
  try {
    const a = await p.registrar('uid-a', '+524441110001');
    const c = await p.pedir('/api/socios', { id: crypto.randomUUID(), nombre: 'Cliente', telefono: '5551110002',
      acepta_bases: true, declara_mayor_edad: true });
    const codigoA = (await p.llamar('/api/portal/codigo', token('uid-a', '+524441110001'), undefined, 'POST')).body.codigo as string;
    const codigoC = await codigoPrueba(p.db, c.cuerpo.id);
    const tienda = (id: string) => p.db.prepare("select count(*) as n from premios_apertura where canal = 'tienda' and cliente_id = ?").get(id)!.n;
    // Un número o un id tecleado ya no bastan; ni un código con forma pero inventado.
    for (const cuerpo of [{ cliente_id: a.body.id }, { codigo: String(a.body.numero) }, { codigo: '' }, {}]) {
      const r = await p.pedir('/api/portal/llegada', cuerpo);
      assert.equal(r.status, 400, JSON.stringify(cuerpo));
      assert.match(r.cuerpo.error, /código en su celular/);
    }
    assert.equal((await p.pedir('/api/portal/llegada', { codigo: 'DC-AAAAAAAAAAAAAAAA' })).status, 403);
    assert.equal(p.db.prepare('select count(*) as n from primera_llegada').get()!.n, 0);
    // La caja, al escanearlo, sabe que la llegada está pendiente.
    assert.equal((await p.pedir('/api/socios/codigo', { codigo: codigoA })).cuerpo.llegada_pendiente, true);
    // El código de A no acredita a C aunque la caja mande el id de C: el servidor decide el socio por el código.
    const cruzado = await p.pedir('/api/portal/llegada', { cliente_id: c.cuerpo.id, codigo: codigoA });
    assert.equal(cruzado.status, 200);
    assert.equal(tienda(c.cuerpo.id), 0);
    assert.equal(tienda(a.body.id), 1);
    // Con su código C sí; el reintento da lo mismo y no acredita dos veces.
    assert.equal((await p.pedir('/api/socios/codigo', { codigo: codigoC })).cuerpo.llegada_pendiente, true);
    const primera = await p.pedir('/api/portal/llegada', { codigo: codigoC });
    assert.equal(primera.status, 200);
    assert.equal(primera.cuerpo.premio.canal, 'tienda');
    const reintento = await p.pedir('/api/portal/llegada', { codigo: codigoC });
    assert.equal(reintento.cuerpo.premio.lote_id, primera.cuerpo.premio.lote_id);
    assert.equal(tienda(c.cuerpo.id), 1);
    assert.equal(p.db.prepare("select count(*) as n from dolarones_movimientos where cliente_id = ? and tipo = 'regalo'").get(c.cuerpo.id)!.n, 1);
    // Acreditar no consume el código: sigue sirviendo para identificar y pagar, y ya no hay llegada pendiente.
    assert.equal(p.db.prepare('select venta_id from codigos_cliente where cliente_id = ?').get(c.cuerpo.id)!.venta_id, '');
    assert.equal((await p.pedir('/api/socios/codigo', { codigo: codigoC })).cuerpo.llegada_pendiente, false);
  } finally { p.cerrar(); }
});

test('la llegada rechaza el código vencido, usado o cerrado desde la cuenta (#839)', async () => {
  const p = portalDePrueba();
  try {
    const a = await p.registrar('uid-a', '+524441110003');
    const nuevo = async () => (await p.llamar('/api/portal/codigo', token('uid-a', '+524441110003'), undefined, 'POST')).body.codigo as string;
    const tope = (campo: string, valor: string) => p.db.prepare(`update codigos_cliente set ${campo} = ? where cliente_id = ?`).run(valor, a.body.id);
    const rechazado = async (codigo: string) => {
      const r = await p.pedir('/api/portal/llegada', { codigo });
      assert.equal(r.status, 403);
      assert.equal(p.db.prepare('select count(*) as n from primera_llegada').get()!.n, 0);
    };
    let codigo = await nuevo();
    tope('expira_en', '2020-01-01T00:00:00.000Z');
    await rechazado(codigo);
    p.db.prepare('update codigos_cliente set creado_en = ? where cliente_id = ?').run('2020-01-01T00:00:00.000Z', a.body.id);
    codigo = await nuevo();
    tope('venta_id', crypto.randomUUID());
    await rechazado(codigo);
    p.db.prepare('update codigos_cliente set creado_en = ? where cliente_id = ?').run('2020-01-01T00:00:00.000Z', a.body.id);
    codigo = await nuevo();
    await p.llamar('/api/portal/codigo', token('uid-a', '+524441110003'), undefined, 'DELETE');
    await rechazado(codigo);
    p.db.prepare('update codigos_cliente set creado_en = ? where cliente_id = ?').run('2020-01-01T00:00:00.000Z', a.body.id);
    // El mismo código vigente sí acredita, aunque antes lo hayan rechazado otra vez.
    assert.equal((await p.pedir('/api/portal/llegada', { codigo: await nuevo() })).status, 200);
  } finally { p.cerrar(); }
});

test('un alta en la caja acredita su llegada con la prueba de un solo uso, sin código del portal (#844)', async () => {
  const p = portalDePrueba();
  try {
    const OTRA = 'otra-caja@prueba.mx';
    p.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, 'Otra', 'dueno', 1, '', '')`).run(OTRA);
    const como = (correo: string) => { p.env.DEV_USUARIO = correo; };
    const alta = async (telefono: string, id = crypto.randomUUID()) => ({ id, ...await p.pedir('/api/socios', { id, nombre: 'Cliente', telefono, acepta_bases: true, declara_mayor_edad: true }) });
    const tienda = (id: string) => p.db.prepare("select count(*) as n from premios_apertura where canal = 'tienda' and cliente_id = ?").get(id)!.n;
    const a = await alta('5551110041'), b = await alta('5551110042');
    assert.equal(a.status, 201);
    assert.match(a.cuerpo.prueba_llegada, /^DA-[A-Za-z0-9_-]{16}$/);
    assert.equal(a.cuerpo.llegada_pendiente, true);
    // Solo se guarda el hash, y la prueba no deja la tienda por ningún otro lado.
    assert.ok(!JSON.stringify(p.db.prepare('select * from pruebas_alta').all()).includes(a.cuerpo.prueba_llegada));
    // Un número, un id suelto o la prueba de otro socio no acreditan a este; sin prueba ni código, 400.
    for (const cuerpo of [{ cliente_id: a.cuerpo.id }, { codigo: String(a.cuerpo.numero) }, { prueba: String(a.cuerpo.numero) }, { prueba: 'DC-AAAAAAAAAAAAAAAA' }, { prueba: 'DA-corta' }]) {
      assert.equal((await p.pedir('/api/portal/llegada', cuerpo)).status, 400, JSON.stringify(cuerpo));
    }
    assert.equal((await p.pedir('/api/portal/llegada', { prueba: 'DA-AAAAAAAAAAAAAAAA' })).status, 403);
    assert.equal(p.db.prepare('select count(*) as n from primera_llegada').get()!.n, 0);
    // Otra sesión de caja (otro cajero) no puede usarla.
    como(OTRA);
    assert.equal((await p.pedir('/api/portal/llegada', { prueba: a.cuerpo.prueba_llegada })).status, 403);
    como(DUENO);
    assert.equal(tienda(a.cuerpo.id), 0);
    // Vencida: no.
    p.db.prepare("update pruebas_alta set expira_en = '2020-01-01T00:00:00.000Z' where cliente_id = ?").run(a.cuerpo.id);
    assert.equal((await p.pedir('/api/portal/llegada', { prueba: a.cuerpo.prueba_llegada })).status, 403);
    p.db.prepare("update pruebas_alta set expira_en = '2999-01-01T00:00:00.000Z' where cliente_id = ?").run(a.cuerpo.id);
    // La prueba de A acredita a A (el cliente_id que mande la caja se ignora) y no a B.
    const primera = await p.pedir('/api/portal/llegada', { cliente_id: b.cuerpo.id, prueba: a.cuerpo.prueba_llegada });
    assert.equal(primera.status, 200);
    assert.equal(primera.cuerpo.premio.canal, 'tienda');
    assert.equal(tienda(a.cuerpo.id), 1);
    assert.equal(tienda(b.cuerpo.id), 0);
    assert.notEqual(p.db.prepare('select usada_en from pruebas_alta where cliente_id = ?').get(a.cuerpo.id)!.usada_en, '');
    // Usada: la misma sesión que reintenta tras una respuesta perdida recibe lo ya acreditado, sin acreditar otra vez; otra sesión, 403.
    const repetida = await p.pedir('/api/portal/llegada', { prueba: a.cuerpo.prueba_llegada });
    assert.equal(repetida.status, 200);
    assert.equal(repetida.cuerpo.premio.lote_id, primera.cuerpo.premio.lote_id);
    como(OTRA);
    assert.equal((await p.pedir('/api/portal/llegada', { prueba: a.cuerpo.prueba_llegada })).status, 403);
    como(DUENO);
    assert.equal(p.db.prepare("select count(*) as n from dolarones_movimientos where cliente_id = ? and tipo = 'regalo'").get(a.cuerpo.id)!.n, 1);
    // Reintento antes de gastarla (se perdió la respuesta): mismo premio, un solo regalo.
    p.db.prepare("update pruebas_alta set usada_en = '' where cliente_id = ?").run(a.cuerpo.id);
    const reintento = await p.pedir('/api/portal/llegada', { prueba: a.cuerpo.prueba_llegada });
    assert.equal(reintento.cuerpo.premio.lote_id, primera.cuerpo.premio.lote_id);
    assert.equal(p.db.prepare("select count(*) as n from dolarones_movimientos where cliente_id = ? and tipo = 'regalo'").get(a.cuerpo.id)!.n, 1);
    // Gastar Dolarones sigue pidiendo el código del portal: la prueba no autoriza ventas ni lecturas de socio.
    assert.equal((await p.pedir('/api/socios/codigo', { codigo: b.cuerpo.prueba_llegada })).status, 400);
    // El código del portal sigue funcionando para cualquier socio, también para uno dado de alta en la caja.
    assert.equal((await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, b.cuerpo.id) })).status, 200);
    assert.equal(tienda(b.cuerpo.id), 1);
  } finally { p.cerrar(); }
});

test('reintentar el alta con el mismo id devuelve una prueba nueva solo a quien lo registró y mientras siga vigente (#844)', async () => {
  const p = portalDePrueba();
  try {
    const OTRA = 'otra-caja@prueba.mx';
    p.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, 'Otra', 'dueno', 1, '', '')`).run(OTRA);
    const id = crypto.randomUUID();
    const cuerpo = { id, nombre: 'Cliente', telefono: '5551110051', acepta_bases: true, declara_mayor_edad: true };
    const primera = await p.pedir('/api/socios', cuerpo);
    const segunda = await p.pedir('/api/socios', cuerpo);
    assert.equal(segunda.status, 200);
    assert.notEqual(segunda.cuerpo.prueba_llegada, primera.cuerpo.prueba_llegada);
    // La primera quedó invalidada por la reemisión; la nueva sirve.
    assert.equal((await p.pedir('/api/portal/llegada', { prueba: primera.cuerpo.prueba_llegada })).status, 403);
    // Otra sesión que conozca el id no recibe prueba.
    p.env.DEV_USUARIO = OTRA;
    assert.equal((await p.pedir('/api/socios', cuerpo)).cuerpo.prueba_llegada, null);
    p.env.DEV_USUARIO = DUENO;
    // Un reintento en el minuto 29 no alarga la prueba: vence 30 minutos después del alta, no de la reemisión.
    const alta0 = new Date(Date.now() - 29 * 60_000).toISOString();
    p.db.prepare('update clientes set creado_en = ? where id = ?').run(alta0, id);
    const tercera = await p.pedir('/api/socios', cuerpo);
    assert.match(tercera.cuerpo.prueba_llegada, /^DA-/);
    assert.equal(p.db.prepare('select expira_en from pruebas_alta where cliente_id = ?').get(id)!.expira_en, new Date(Date.parse(alta0) + 30 * 60_000).toISOString());
    // Vencido el alta (30 min) tampoco se reemite.
    p.db.prepare("update clientes set creado_en = '2020-01-01T00:00:00.000Z' where id = ?").run(id);
    assert.equal((await p.pedir('/api/socios', cuerpo)).cuerpo.prueba_llegada, null);
    assert.equal((await p.pedir('/api/portal/llegada', { prueba: tercera.cuerpo.prueba_llegada })).status, 200);
  } finally { p.cerrar(); }
});

test('un socio dado de alta por otra cuenta no recibe prueba de quien solo reintenta el id, aunque no haya fila previa (#844)', async () => {
  const p = portalDePrueba();
  try {
    const OTRA = 'otra-caja@prueba.mx';
    p.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, 'Otra', 'dueno', 1, '', '')`).run(OTRA);
    const id = crypto.randomUUID();
    const cuerpo = { id, nombre: 'Cliente', telefono: '5551110061', acepta_bases: true, declara_mayor_edad: true };
    p.env.DEV_USUARIO = OTRA;
    assert.equal((await p.pedir('/api/socios', cuerpo)).status, 201);
    p.db.prepare('delete from pruebas_alta where cliente_id = ?').run(id);
    p.env.DEV_USUARIO = DUENO;
    assert.equal((await p.pedir('/api/socios', cuerpo)).cuerpo.prueba_llegada, null);
    assert.equal(p.db.prepare('select count(*) as n from pruebas_alta').get()!.n, 0);
  } finally { p.cerrar(); }
});

test('sin la migración 083 el alta sigue funcionando, sin prueba, y la llegada va por el código del portal (#844)', async () => {
  const p = portalDePrueba();
  try {
    p.db.exec('drop table pruebas_alta');
    const id = crypto.randomUUID();
    const cuerpo = { id, nombre: 'Cliente', telefono: '5551110071', acepta_bases: true, declara_mayor_edad: true };
    const alta = await p.pedir('/api/socios', cuerpo);
    assert.equal(alta.status, 201);
    assert.equal(alta.cuerpo.prueba_llegada, null);
    assert.equal(alta.cuerpo.llegada_pendiente, true);
    assert.equal((await p.pedir('/api/socios', cuerpo)).status, 200);
    assert.equal((await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, id) })).status, 200);
  } finally { p.cerrar(); }
});

test('tres cajas acreditando la misma llegada a la vez, con todas las lecturas antes de cualquier escritura, dan un solo premio (#839)', async () => {
  const p = portalDePrueba();
  try {
    const alta = async (telefono: string) => {
      const r = await p.pedir('/api/socios', { id: crypto.randomUUID(), nombre: 'Cliente', telefono, acepta_bases: true, declara_mayor_edad: true });
      return { id: r.cuerpo.id as string, codigo: await codigoPrueba(p.db, r.cuerpo.id) };
    };
    // Cada acreditación llega a su batch con lo que leyó antes de que otra escriba: el batch espera a que lleguen todas.
    const entrelazadas = async (codigo: string, n = 3) => {
      const batch = p.env.DB.batch.bind(p.env.DB);
      let llegadas = 0;
      let soltar!: () => void;
      const todas = new Promise<void>((ok) => { soltar = ok; });
      const reloj = setTimeout(soltar, 2000);
      p.env.DB.batch = async (sentencias) => { if (++llegadas === n) soltar(); await todas; return batch(sentencias); };
      try {
        const respuestas = await Promise.all(Array.from({ length: n }, () => p.pedir('/api/portal/llegada', { codigo })));
        assert.equal(llegadas, n, 'las tres leyeron antes de que cualquiera escribiera');
        return respuestas;
      } finally { clearTimeout(reloj); p.env.DB.batch = batch; }
    };
    const cuenta = (sql: string, id: string) => p.db.prepare(sql).get(id)!.n;
    for (const [orden, socio] of [['primera llegada', await alta('5551110011')], ['llegada que no es la primera', await alta('5551110012')]] as const) {
      const respuestas = await entrelazadas(socio.codigo);
      for (const r of respuestas) assert.ok([200, 409].includes(r.status), `${orden}: ${r.status}`);
      assert.ok(respuestas.some((r) => r.status === 200), orden);
      assert.equal(cuenta('select count(*) as n from premios_apertura where cliente_id = ?', socio.id), 1, orden);
      assert.equal(cuenta("select count(*) as n from dolarones_lotes where origen = 'regalo' and cliente_id = ?", socio.id), 1, orden);
      assert.equal(cuenta("select count(*) as n from dolarones_movimientos where tipo = 'regalo' and cliente_id = ?", socio.id), 1, orden);
      assert.equal(p.db.prepare('select count(*) as n from primera_llegada').get()!.n, 1, orden);
    }
  } finally { p.cerrar(); }
});

test('el premio recién acreditado no se gasta con el mismo código: su tope se fijó al generarlo (#839)', async () => {
  const p = portalDePrueba();
  try {
    const socio = await p.registrar('uid-tope', '+524441110020');   // premio online de 300 D
    p.db.prepare('update productos set precio = 100000 where id = ?').run(PRODUCTO);
    const codigo = (await p.llamar('/api/portal/codigo', token('uid-tope', '+524441110020'), undefined, 'POST')).body.codigo as string;
    assert.equal(p.db.prepare('select maximo from codigos_cliente where cliente_id = ?').get(socio.body.id)!.maximo, 300_00);
    // Llega: el premio pasa a 500 D, pero el código sigue autorizando solo los 300 D con que se generó, y sigue vivo.
    assert.equal((await p.pedir('/api/portal/llegada', { codigo })).cuerpo.premio.importe, 500_00);
    const pagar = (dolarones: number) => p.pedir('/api/ventas', { id: crypto.randomUUID(), cliente_id: socio.body.id,
      lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 100000 - dolarones, dolarones, codigo_socio: codigo });
    assert.equal((await pagar(300_01)).status, 403);
    assert.equal((await pagar(300_00)).status, 201);
  } finally { p.cerrar(); }
});

test('la primera llegada con premio parcialmente usado queda reservada para resolución', async () => {
  const p = portalDePrueba();
  try {
    const online = await p.registrar('primera', '+524441234567');
    p.db.prepare('update productos set precio = 100000 where id = ?').run(PRODUCTO);
    const codigo = await p.llamar('/api/portal/codigo', token('primera', '+524441234567'), { maximo:10000 }, 'POST');
    const venta = await p.pedir('/api/ventas', { id: crypto.randomUUID(), cliente_id: online.body.id,
      lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 90000,
      dolarones: 10000, codigo_socio:codigo.body.codigo });
    assert.equal(venta.status, 201);
    assert.equal((await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, online.body.id) })).status, 409);
    const segundo = await p.pedir('/api/socios', { id: crypto.randomUUID(), nombre: 'Otro',
      telefono: '5552223333', pin: '1234', acepta_bases: true, declara_mayor_edad:true });
    assert.equal((await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, segundo.cuerpo.id) })).cuerpo.premio.importe, 300_00);
    assert.equal(p.db.prepare("select count(*) as n from premios_apertura where canal='tienda' and orden=1 and cliente_id is not null").get()!.n, 0);
  } finally { p.cerrar(); }
});

test('altas online simultáneas no duplican cupo ni superan 7,300 D', async () => {
  const p = portalDePrueba();
  try {
    const altas = await Promise.all(Array.from({ length: 60 }, (_, n) =>
      p.registrar(`sim-${n}`, `+52666${String(n).padStart(7, '0')}`)));
    assert.equal(altas.filter((r) => r.status === 200).length, 60);
    assert.equal(altas.filter((r) => r.body.premio).length, 50);
    assert.equal(p.db.prepare("select count(*) as n from premios_apertura where canal='online' and cliente_id is not null").get()!.n, 50);
    assert.equal(p.db.prepare("select sum(importe) as n from dolarones_lotes where origen='regalo'").get()!.n, 7_300_00);
  } finally { p.cerrar(); }
});

test('un regalo del esquema anterior cierra el alta antes de crear socio o cupo', async () => {
  const p = portalDePrueba();
  try {
    const anterior = await p.pedir('/api/socios', { id: crypto.randomUUID(), nombre: 'Anterior',
      telefono: '5551112222', pin: '1234', acepta_bases: true, declara_mayor_edad:true });
    assert.equal(anterior.status, 201);
    p.db.prepare(`insert into dolarones_lotes
      (id, cliente_id, origen, importe, restante, disponible_desde, vence_en, creado_en)
      values (?, ?, 'regalo', 50000, 50000, ?, ?, ?)`).run(crypto.randomUUID(), anterior.cuerpo.id,
        '2026-09-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z');
    const registro = await p.registrar('nuevo', '+524449998888');
    assert.equal(registro.status, 409);
    assert.match(registro.body.error, /conciliación/);
    assert.equal(p.db.prepare("select count(*) as n from clientes where auth_uid = 'nuevo'").get()!.n, 0);
    assert.equal((await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, anterior.cuerpo.id) })).status, 409);
    assert.equal(p.db.prepare('select count(cliente_id) as n from premios_apertura').get()!.n, 0);
  } finally { p.cerrar(); }
});

test('allowlist pública sirve sólo portal y assets necesarios; no abre caja, archivos ni APIs de personal', async () => {
  const p = portalDePrueba();
  try {
    const leidos: string[] = [];
    p.env.ASSETS = { async fetch(request: Request) {
      const ruta = new URL(request.url).pathname;
      leidos.push(ruta);
      return new Response(readFileSync('public/' + (ruta === '/portal' ? 'portal.html' : ruta === '/manual' ? 'manual.html' : ruta.slice(1))),
        { headers:{ 'content-type':ruta === '/portal' || ruta === '/manual' ? 'text/html' : 'text/javascript' } });
    } } as unknown as Fetcher;
    for (const ruta of ['/', '/portal', '/portal.html', '/portal.js', '/catalogo-ficha.js', '/apartar.js', '/apartados.js', '/pedidos-por-pagar.js', '/carrito.js', '/pagos.js', '/comprobante.js', '/portal.css', '/code128.js', '/vendor/qrcode-generator.js', '/el-dolaron-logo.png',
      '/favicon.svg', '/favicon.png', '/apple-touch-icon.png',
      '/fuentes/anton-400.woff2', '/fuentes/archivo-variable.woff2', '/fuentes/fraunces-normal.woff2', '/fuentes/fraunces-italic.woff2',
      '/manual', '/manual.js', '/vender.js']) {
      const r = await worker.fetch!(new Request('https://portal.prueba' + ruta) as never, p.env, {} as never);
      assert.equal(r.status, 200, ruta);
      assert.equal(r.headers.get('cache-control'), ruta.startsWith('/fuentes/') ? 'public, max-age=31536000, immutable' : 'no-store');
      assert.match(r.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
      const cuerpo = await r.text();
      assert.ok(cuerpo.length);
    }
    for (const ruta of ['/caja', '/caja.html', '/admin', '/cuentas', '/socios', '/captura',
      '/cajero.js', '/venta.js', '/vender', '/vender.html', '/manual.html', '/manual/', '/api/vender', '/api/ventas', '/api/socios/codigo', '/api/socios/vincular',
      '/api/foto/123', '/api/portal/llegada', '/foo/portal.html'])
      assert.equal((await p.llamar(ruta, '')).status, 404, ruta);
    assert.equal(leidos.length, 25);
    // El manual (#623) sale solo por GET/HEAD.
    assert.equal((await p.llamar('/manual', '', {}, 'POST')).status, 404);
    assert.equal((await p.llamar('/portal.js', '', {}, 'POST')).status, 404);
    assert.equal((await p.pedir('/api/portal/config')).status, 404);
    const config = await p.llamar('/api/portal/config', '');
    assert.equal(config.status, 200);
    assert.ok(config.body.firebase);
    assert.equal(config.body.bases, 'Bases sintéticas de prueba.');
    p.env.PORTAL_AVISO_TEXTO = 'Responsable, RFC {{RFC}}.';
    assert.equal((await p.llamar('/api/portal/config', '')).body.firebase, null);
    p.env.PORTAL_AVISO_TEXTO = 'Aviso sintético de prueba.';
    delete p.env.BASES_APROBADAS_VERSION;
    assert.equal((await p.llamar('/api/portal/config', '')).body.firebase, null);
    assert.equal((await p.registrar('nuevo', '+524448887777')).status, 503);
  } finally { p.cerrar(); }
});

test('config: pago_tarjeta es false sin secretos de Mercado Pago y true con los tres (#1118)', async () => {
  const p = portalDePrueba();
  try {
    const pago = async () => (await p.llamar('/api/portal/config', '')).body.pago_tarjeta;
    assert.equal(await pago(), false);
    Object.assign(p.env, { MP_ACCESS_TOKEN: 'token-de-prueba', MP_FIRMA_SECRETA: 'secreto-de-prueba' });
    assert.equal(await pago(), false, 'con dos de tres sigue apagado');
    p.env.MP_RUTA_NOTIFICACIONES = 'ruta-de-prueba';
    assert.equal(await pago(), true);
    p.env.MP_ACCESS_TOKEN = '';
    assert.equal(await pago(), false);
  } finally { p.cerrar(); }
});

test('barcode privado: monto limitado, caducidad, un solo uso e idempotencia de la compra', async () => {
  const p = portalDePrueba();
  try {
    const a = await p.registrar('a', '+524440001111'), b = await p.registrar('b', '+524440002222');
    const auth = token('a', '+524440001111');
    assert.equal((await p.llamar('/api/portal/codigo', '', { maximo:100 }, 'POST')).status, 401);
    for (const maximo of [-1, 0.5, '100', null, 9007199254740992])
      assert.equal((await p.llamar('/api/portal/codigo', auth, { maximo }, 'POST')).status, 400);
    assert.equal((await p.llamar('/api/portal/codigo', auth, { maximo:30001 }, 'POST')).status, 409);
    const emitido = await p.llamar('/api/portal/codigo', auth, { maximo:10000 }, 'POST');
    assert.equal(emitido.status, 201);
    assert.match(emitido.body.codigo, /^DC-[A-Za-z0-9_-]{16}$/);
    assert.equal((await p.llamar('/api/portal/codigo', auth, { maximo:10000 }, 'POST')).status, 429);
    const fila = p.db.prepare('select token_hash from codigos_cliente').get()!;
    assert.equal(String(fila.token_hash).length, 64);
    assert.notEqual(fila.token_hash, emitido.body.codigo);
    const socio = await p.pedir('/api/socios/codigo', { codigo:emitido.body.codigo });
    assert.equal(socio.status, 200);
    assert.equal(socio.cuerpo.id, a.body.id);
    assert.equal(socio.cuerpo.maximo, 10000);
    const v = { id:crypto.randomUUID(), cliente_id:a.body.id, dolarones:10000,
      codigo_socio:emitido.body.codigo, lineas:[{ producto_id:PRODUCTO, cantidad:4 }], forma_pago:'tarjeta' };
    assert.equal((await p.pedir('/api/ventas', { ...v, dolarones:10001 })).status, 403);
    assert.equal((await p.pedir('/api/ventas', { ...v, cliente_id:b.body.id })).status, 403);
    assert.equal((await p.pedir('/api/ventas', v)).status, 201);
    assert.equal((await p.pedir('/api/ventas', v)).cuerpo.duplicada, true);
    assert.equal((await p.pedir('/api/ventas', { ...v, id:crypto.randomUUID() })).status, 403);
    assert.equal((await p.pedir('/api/socios/codigo', { codigo:emitido.body.codigo })).status, 403);
    p.db.prepare("update codigos_cliente set creado_en='2020-01-01'").run();
    const acumular = await p.llamar('/api/portal/codigo', auth, { maximo:0 }, 'POST');
    assert.equal(acumular.status, 201);
    assert.equal((await p.pedir('/api/ventas', { ...v, id:crypto.randomUUID(), codigo_socio:acumular.body.codigo })).status, 403);
    p.db.prepare("update codigos_cliente set expira_en='2020-01-01'").run();
    assert.equal((await p.pedir('/api/socios/codigo', { codigo:acumular.body.codigo })).status, 403);
    // Bases v3: sin máximo, el código autoriza todo el saldo (en caja se pregunta si se usa).
    p.db.prepare("update codigos_cliente set creado_en='2020-01-01'").run();
    const todo = await p.llamar('/api/portal/codigo', auth, {}, 'POST');
    assert.equal(todo.status, 201);
    assert.equal(todo.body.maximo, (await p.llamar('/api/portal/saldo', auth)).body.disponible_total);
    // Bases v3: el premio de apertura vence 24 h después de otorgarse.
    const premio = p.db.prepare("select creado_en, vence_en from dolarones_lotes where cliente_id = ? and origen = 'regalo'").get(a.body.id)!;
    assert.equal(Date.parse(String(premio.vence_en)) - Date.parse(String(premio.creado_en)), 86_400_000);
  } finally { p.cerrar(); }
});

test('logout revoca el código de la sesión', async () => {
  const p = portalDePrueba();
  try {
    await p.registrar('a', '+524440001111');
    const auth = token('a', '+524440001111');
    const k = await p.llamar('/api/portal/codigo', auth, { maximo:0 }, 'POST');
    assert.equal((await p.llamar('/api/portal/codigo', auth, undefined, 'DELETE')).status, 200);
    assert.equal((await p.pedir('/api/socios/codigo', { codigo:k.body.codigo })).status, 403);
  } finally { p.cerrar(); }
});

test('el alta de tienda entra al portal con el SMS de su teléfono: misma membresía, mismo historial (#807)', async () => {
  const p = portalDePrueba();
  try {
    const previo = await p.pedir('/api/socios', { id:crypto.randomUUID(), nombre:'Socio previo', telefono:'4445556666', acepta_bases:true, declara_mayor_edad:true });
    assert.equal(previo.status, 201);
    // Acumula desde el primer día: compra en caja antes de entrar al portal.
    const venta = await p.pedir('/api/ventas', { id:crypto.randomUUID(), cliente_id:previo.cuerpo.id,
      lineas:[{ producto_id:PRODUCTO, cantidad:1 }], forma_pago:'efectivo', efectivo:25000 });
    assert.equal(venta.status, 201);
    const clientes = () => p.db.prepare('select count(*) as n from clientes').get()!.n;
    const antes = clientes();
    const nuevo = token('nuevo', '+524445556666');

    const yo = await p.llamar('/api/portal/yo', nuevo);
    assert.equal(yo.status, 200, JSON.stringify(yo.body));
    assert.equal(yo.body.id, previo.cuerpo.id);
    assert.equal(yo.body.numero, previo.cuerpo.numero);
    assert.equal(clientes(), antes);
    assert.equal(p.db.prepare('select auth_uid from clientes where id = ?').get(previo.cuerpo.id)!.auth_uid, 'nuevo');
    assert.equal((await p.llamar('/api/portal/saldo', nuevo)).body.por_liberar, 2000);
    assert.deepEqual((await p.llamar('/api/portal/recibos', nuevo)).body.recibos.map((r: any) => r.id), [venta.cuerpo.id]);

    // Registrarse después es idempotente: ni segunda fila ni otro número.
    const registro = await p.registrar('nuevo', '+524445556666');
    assert.equal(registro.status, 200, JSON.stringify(registro.body));
    assert.equal(registro.body.id, previo.cuerpo.id);
    assert.equal(clientes(), antes);

    // Quien ya tiene acceso no se reasigna: otro UID con ese teléfono sigue en 409 y sin membresía.
    const intruso = token('intruso', '+524445556666');
    assert.equal((await p.registrar('intruso', '+524445556666')).status, 409);
    assert.equal((await p.llamar('/api/portal/yo', intruso)).status, 404);
    assert.equal(p.db.prepare('select auth_uid from clientes where id = ?').get(previo.cuerpo.id)!.auth_uid, 'nuevo');
    assert.equal(clientes(), antes);

    // Un teléfono sin alta no recibe ninguna membresía.
    const ajeno = await p.llamar('/api/portal/yo', token('ajeno', '+524449990000'));
    assert.equal(ajeno.status, 404);
    assert.equal(ajeno.body.error, 'Registro requerido.');
    assert.equal(clientes(), antes);
  } finally { p.cerrar(); }
});

test('una membresía que ya tiene acceso no pasa a otro UID aunque coincida el teléfono (#807)', async () => {
  const p = portalDePrueba();
  try {
    const a = await p.registrar('uid-a', '+524440001111');
    assert.equal(a.status, 200);
    assert.equal((await p.registrar('uid-b', '+524440001111')).status, 409);
    assert.equal((await p.llamar('/api/portal/yo', token('uid-b', '+524440001111'))).status, 404);
    assert.equal((await p.llamar('/api/portal/yo', token('uid-a', '+524440001111'))).body.id, a.body.id);
  } finally { p.cerrar(); }
});

test('la caja busca por teléfono o número de socio; unas letras no son un número de socio (#807)', async () => {
  const p = portalDePrueba();
  try {
    const previo = await p.pedir('/api/socios', { id:crypto.randomUUID(), nombre:'Socio previo', telefono:'4445556666', acepta_bases:true, declara_mayor_edad:true });
    assert.equal(previo.status, 201);
    const otro = await p.pedir('/api/socios', { id:crypto.randomUUID(), nombre:'Otro', telefono:'4447778888', acepta_bases:true, declara_mayor_edad:true });
    const buscar = (q: string) => p.pedir(`/api/socios?q=${encodeURIComponent(q)}`);
    for (const q of [`#${previo.cuerpo.numero}`, String(previo.cuerpo.numero), '4445556666', '444 555 6666', '444-555-6666'])
      assert.equal((await buscar(q)).cuerpo.id, previo.cuerpo.id, q);
    // El DV-… de un vínculo viejo traía dígitos y cargaba al socio equivocado.
    for (const q of ['DV-a1B2c3D4e5F6g7H8', `DV-${otro.cuerpo.numero}`, 'abc', `${otro.cuerpo.numero}x`]) {
      const r = await buscar(q);
      assert.equal(r.status, 400, q);
      assert.equal(r.cuerpo.error, 'Escribe el telefono o el numero de socio.');
      assert.equal(r.cuerpo.id, undefined, q);
    }
    assert.equal((await buscar('')).status, 400);
    assert.equal((await buscar('99')).status, 404);
  } finally { p.cerrar(); }
});

test('un canje entre lectura y reemplazo aborta regalo, cupo y presupuesto juntos', async () => {
  const p = portalDePrueba();
  try {
    const a = await p.registrar('primera', '+524440009999');
    const lote = a.body.premio.lote_id;
    const batch = p.env.DB.batch.bind(p.env.DB);
    p.env.DB.batch = async (sentencias) => {
      p.db.prepare('update dolarones_lotes set restante=restante-100 where id=?').run(lote);
      return batch(sentencias);
    };
    const r = await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, a.body.id) });
    assert.equal(r.status, 409);
    assert.equal(p.db.prepare('select restante from dolarones_lotes where id=?').get(lote)!.restante, 29900);
    assert.equal(p.db.prepare("select count(*) as n from premios_apertura where canal='tienda' and cliente_id is not null").get()!.n, 0);
    assert.equal(p.db.prepare("select count(*) as n from dolarones_movimientos where tipo='reemplazo'").get()!.n, 0);
    assert.equal(p.db.prepare("select count(*) as n from premios_apertura where canal='online' and cliente_id=?").get(a.body.id)!.n, 1);
  } finally { p.cerrar(); }
});

test('vale de papel a la cuenta (Issue #258): doble, una vez, tope semanal y reglas de socio', async () => {
  const p = portalDePrueba();
  p.env.VALES_ABIERTOS = 'si';
  try {
    const venta = (extra: Record<string, unknown> = {}) => p.pedir('/api/ventas', { id: crypto.randomUUID(),
      lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, caja: 'Caja 1', ...extra });
    const emitir = async () => { const r = await venta(); assert.equal(r.status, 201); return { id: r.cuerpo.id as string, vale: r.cuerpo.vale_emitido }; };
    const ta = token('uid-a', '+524441112222'), tb = token('uid-b', '+524443334444');
    const a = (await p.registrar('uid-a', '+524441112222')).body;
    await p.registrar('uid-b', '+524443334444');
    const pasar = (t: string, codigo: string) => p.llamar('/api/portal/vale', t, { codigo }, 'POST');

    // $250 sin socio: vale de 10 D. En la cuenta: 20 D, con las reglas de compra de socio.
    const uno = await emitir();
    assert.equal(uno.vale.importe, 1000);
    const r = await pasar(ta, uno.vale.codigo);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.importe, 2000);
    const k = p.db.prepare('select restante, reclamado_por from vales_dolarones where id = ?').get(uno.vale.id) as any;
    assert.deepEqual([k.restante, k.reclamado_por], [0, a.id]);
    assert.equal((p.db.prepare('select cliente_id from ventas where id = ?').get(uno.id) as any).cliente_id, a.id);
    const lote = p.db.prepare(`select origen, importe, vence_en from dolarones_lotes where venta_id = ?`).get(uno.id) as any;
    assert.equal(lote.origen, 'compra');
    assert.ok(lote.vence_en > new Date(Date.now() + 360 * 86_400_000).toISOString());
    assert.equal((await p.llamar('/api/portal/saldo', ta)).body.por_liberar, 2000);
    assert.deepEqual((await p.llamar('/api/portal/recibos', ta)).body.recibos.map((x: any) => x.id), [uno.id]);
    // Repetir (otra pestaña, recargar) no abona dos veces; otra cuenta no se lo lleva; el papel ya no sirve.
    assert.equal((await pasar(ta, uno.vale.codigo)).body.ya_estaba, true);
    assert.equal((await pasar(tb, uno.vale.codigo)).status, 409);
    assert.equal((await p.pedir('/api/vales/buscar', { codigo: uno.vale.codigo })).status, 403);
    assert.equal((p.db.prepare('select count(*) n from dolarones_lotes where venta_id = ?').get(uno.id) as any).n, 1);

    // Vale usado en parte: no se pasa.
    const usado = await emitir();
    p.db.prepare(`update vales_dolarones set disponible_desde = '2020-01-01T00:00:00Z' where id = ?`).run(usado.vale.id);
    assert.equal((await venta({ codigo_vale: usado.vale.codigo, dolarones: 500, efectivo: 24500 })).status, 201);
    assert.equal((await pasar(ta, usado.vale.codigo)).status, 409);
    // Vencido: no se pasa.
    const viejo = await emitir();
    p.db.prepare(`update vales_dolarones set vence_en = '2020-01-01T00:00:00Z' where id = ?`).run(viejo.vale.id);
    assert.equal((await pasar(ta, viejo.vale.codigo)).status, 409);

    // Tope: 2 por semana por cuenta.
    const dos = await emitir();
    assert.equal((await pasar(ta, dos.vale.codigo)).status, 201);
    const tres = await emitir();
    const tope = await pasar(ta, tres.vale.codigo);
    assert.equal(tope.status, 429);
    assert.equal((p.db.prepare('select restante from vales_dolarones where id = ?').get(tres.vale.id) as any).restante, 1000);
    assert.equal((await pasar(tb, tres.vale.codigo)).status, 201);   // otra cuenta sí puede

    // Cancelar la compra ya pasada: se retira lo abonado de la cuenta, sin tropezar con el vale.
    const cancelada = await p.pedir(`/api/ventas/${dos.id}/cancelar`, { motivo: 'prueba', caja: 'Caja 1' });
    assert.equal(cancelada.status, 200, JSON.stringify(cancelada.cuerpo));
    assert.equal((p.db.prepare('select restante from dolarones_lotes where venta_id = ?').get(dos.id) as any).restante, 0);
    // Y su vale no revive.
    assert.equal((p.db.prepare('select restante from vales_dolarones where id = ?').get(dos.vale.id) as any).restante, 0);
  } finally { p.cerrar(); }
});

test('#731 vale de una compra pagada en parte con Dolarones: se pasa y abona solo por lo pagado en dinero; cancelar regresa cada parte', async () => {
  const p = portalDePrueba();
  p.env.VALES_ABIERTOS = 'si';
  try {
    const vender = async (extra: Record<string, unknown> = {}) => { const r = await p.pedir('/api/ventas', { id: crypto.randomUUID(),
      lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, caja: 'Caja 1', ...extra });
      assert.equal(r.status, 201, JSON.stringify(r.cuerpo)); return { id: r.cuerpo.id as string, vale: r.cuerpo.vale_emitido }; };
    const ta = token('uid-a', '+524441112222');
    await p.registrar('uid-a', '+524441112222');
    const restante = (id: string) => (p.db.prepare('select restante from vales_dolarones where id = ?').get(id) as any).restante;
    // $250: 10 D salen de un vale anterior y $240 en dinero. El vale nuevo es de 10 D; en la cuenta, 20 D por esos $240.
    const viejo = await vender();
    const mixta = await vender({ codigo_vale: viejo.vale.codigo, dolarones: 1000, efectivo: 24000 });
    assert.equal(mixta.vale.importe, 1000);
    assert.equal((await p.pedir('/api/vales/buscar', { codigo: mixta.vale.codigo })).cuerpo.completo, true);   // la caja ya lo sugiere
    const r = await p.llamar('/api/portal/vale', ta, { codigo: mixta.vale.codigo }, 'POST');
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.importe, 2000);
    // El vale con que se pagó quedó gastado: no se puede pasar.
    assert.equal(restante(viejo.vale.id), 0);
    assert.equal((await p.llamar('/api/portal/vale', ta, { codigo: viejo.vale.codigo }, 'POST')).status, 409);
    // Cancelar: lo abonado sale de la cuenta, el vale viejo recupera lo suyo y el vale pasado no revive.
    assert.equal((await p.pedir(`/api/ventas/${mixta.id}/cancelar`, { motivo: 'prueba', caja: 'Caja 1' })).status, 200);
    assert.equal((p.db.prepare('select restante from dolarones_lotes where venta_id = ?').get(mixta.id) as any).restante, 0);
    assert.deepEqual([restante(viejo.vale.id), restante(mixta.vale.id)], [1000, 0]);
    assert.equal((await p.llamar('/api/portal/saldo', ta)).body.por_liberar, 0);
  } finally { p.cerrar(); }
});

test('#731 lo abonado cuenta solo el dinero: con más Dolarones en el pago, menos centenas completas', async () => {
  const p = portalDePrueba();
  p.env.VALES_ABIERTOS = 'si';
  try {
    const vender = async (extra: Record<string, unknown> = {}) => { const r = await p.pedir('/api/ventas', { id: crypto.randomUUID(),
      lineas: [{ producto_id: PRODUCTO, cantidad: 4 }], forma_pago: 'efectivo', efectivo: 100000, caja: 'Caja 1', ...extra });
      assert.equal(r.status, 201, JSON.stringify(r.cuerpo)); return r.cuerpo.vale_emitido; };
    const ta = token('uid-a', '+524441112222');
    await p.registrar('uid-a', '+524441112222');
    const grande = await vender();   // $1,000: vale de 50 D
    assert.equal(grande.importe, 5000);
    // El ejemplo de las bases: $500 pagados con 50 D y $450 en dinero abonan 40 D, no 50.
    const chico = await vender({ lineas: [{ producto_id: PRODUCTO, cantidad: 2 }], codigo_vale: grande.codigo, dolarones: 5000, efectivo: 45000 });
    assert.equal((await p.llamar('/api/portal/vale', ta, { codigo: chico.codigo }, 'POST')).body.importe, 4000);
    // $1,000 pagados con 30 D y $970: 90 D, no 100.
    const otro = await vender();
    const mil = await vender({ codigo_vale: otro.codigo, dolarones: 3000, efectivo: 97000 });
    assert.equal((await p.llamar('/api/portal/vale', ta, { codigo: mil.codigo }, 'POST')).body.importe, 9000);
  } finally { p.cerrar(); }
});

test('bases 2026-12-v13 (#731): el vale de una compra pagada en parte con Dolarones sí se pasa', () => {
  assert.ok(!BASES.includes('de una compra que no se haya pagado en parte con Dolarones'));
  assert.ok(BASES.includes('Si la compra se pagó en parte con Dolarones, solo cuenta la parte pagada en dinero.'));
});

test('host público: tope por IP en la API, fotos del catálogo fuera, y HSTS en toda respuesta', async () => {
  const p = portalDePrueba();
  try {
    const llaves: string[] = [];
    p.env.LIMITE_PORTAL = { limit: async ({ key }: { key: string }) => { llaves.push(key); return { success: false }; } } as never;
    const pedir = (ruta: string) => worker.fetch!(new Request(`https://portal.prueba${ruta}`, { headers: { 'cf-connecting-ip': '203.0.113.9' } }) as never, p.env, { waitUntil() {} } as never);
    const limitada = await pedir('/api/portal/config');
    assert.equal(limitada.status, 429);
    assert.equal(limitada.headers.get('retry-after'), '60');
    assert.deepEqual(llaves, ['203.0.113.9']);
    assert.notEqual((await pedir('/api/catalogo/foto/ED-000001')).status, 429);
    assert.equal(limitada.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
    delete (p.env as Record<string, unknown>).LIMITE_PORTAL;
    const libre = await pedir('/api/portal/config');
    assert.equal(libre.status, 200);
    assert.equal(libre.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
  } finally { p.cerrar(); }
});

test('sin PREMIOS_APERTURA no se otorgan premios nuevos ni primera llegada (Issue #611)', async () => {
  const p = portalDePrueba();
  delete p.env.PREMIOS_APERTURA;
  try {
    const a = await p.registrar('uid-sin-promo', '+524440000611');
    assert.equal(a.status, 200);
    assert.equal(a.body.premio, null);
    assert.equal(p.db.prepare("select count(*) as n from dolarones_lotes where origen = 'regalo'").get()!.n, 0);
    assert.equal(p.db.prepare("select count(*) as n from dolarones_movimientos where tipo = 'regalo'").get()!.n, 0);
    assert.equal(p.db.prepare('select count(cliente_id) as n from premios_apertura').get()!.n, 0);
    const r = await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, a.body.id) });
    assert.equal(r.status, 200);
    assert.equal(r.cuerpo.premio, null);
    assert.equal(p.db.prepare('select count(*) as n from primera_llegada').get()!.n, 0);
    assert.equal(p.db.prepare("select count(*) as n from dolarones_lotes where origen = 'regalo'").get()!.n, 0);
  } finally { p.cerrar(); }
});

test('apagar la promoción respeta el premio ya otorgado (Issue #611)', async () => {
  const p = portalDePrueba();
  try {
    const a = await p.registrar('uid-previo', '+524440000612');
    assert.equal(a.body.premio.importe, 300_00);
    delete p.env.PREMIOS_APERTURA;
    const r = await p.pedir('/api/portal/llegada', { codigo: await codigoPrueba(p.db, a.body.id) });
    assert.equal(r.cuerpo.premio.importe, 300_00);
    assert.equal(r.cuerpo.premio.lote_id, a.body.premio.lote_id);
    assert.equal(p.db.prepare('select count(*) as n from primera_llegada').get()!.n, 0);
    assert.equal((await p.registrar('uid-previo', '+524440000612')).body.premio.importe, 300_00);
  } finally { p.cerrar(); }
});

test('POST /api/portal/apartar (#668): pide sesión, socio y bases vigentes; el teléfono sale de la cuenta, la pieza del servidor', async () => {
  const p = portalDePrueba();
  try {
    const id = 'c0000001-1111-4111-8111-111111111111';
    p.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, estado_analisis, foto_key, semana_ingreso, creado_en, actualizado_en)
      values (?, 'ED-000777', 'Chamarra Levis', 25000, 2, 'listo', 'fotos/x.jpg', 'S40', '', '')`).run(id);
    const cuerpo = (extra: Record<string, unknown> = {}) => ({ id: crypto.randomUUID(), codigo: 'ED-000777', entrega: 'tienda', ...extra });
    const auth = token('uid-apartar', '+524441112222');
    // Sin sesión válida, sin registro y con un método que no es POST.
    assert.equal((await p.llamar('/api/portal/apartar', token('uid-apartar', '+524441112222', { aud: 'otro' }), cuerpo(), 'POST')).status, 401);
    assert.equal((await p.llamar('/api/portal/apartar', auth, cuerpo(), 'POST')).status, 404);   // aún no es socio
    assert.equal((await p.registrar('uid-apartar', '+524441112222')).status, 200);
    assert.equal((await p.llamar('/api/portal/apartar', auth)).status, 405);
    assert.equal((await p.pedir('/api/portal/apartar', cuerpo())).status, 404);   // host del personal: ni existe
    assert.equal(p.db.prepare('select stock from productos where id = ?').get(id)!.stock, 2);

    p.env.PORTAL_DATOS_PAGO = 'Banco de prueba';
    const mala = await p.llamar('/api/portal/apartar', auth, cuerpo({ codigo: 'otra cosa' }), 'POST');
    assert.equal(mala.status, 400);
    const r = await p.llamar('/api/portal/apartar', auth, cuerpo({ cliente: 'Intruso', telefono: '4440000000', precio: 1, anticipo: 99999 }), 'POST');
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.concepto, 'P-1');
    assert.equal(r.body.datos_pago, 'Banco de prueba');
    assert.equal(r.body.pedido.subtotal, 25000);
    const fila = p.db.prepare('select vendedora, cliente, telefono, anticipo, saldo from pedidos where folio = 1').get()!;
    assert.deepEqual({ ...fila }, { vendedora: 'portal', cliente: 'Cliente', telefono: '4441112222', anticipo: 0, saldo: 0 });
    assert.equal(p.db.prepare('select stock from productos where id = ?').get(id)!.stock, 1);

    // Bases vigentes: quien no las aceptó no aparta (la pantalla le pide aceptarlas primero).
    p.db.prepare("update clientes set bases_version = 'vieja' where auth_uid = 'uid-apartar'").run();
    const sin = await p.llamar('/api/portal/apartar', auth, cuerpo(), 'POST');
    assert.equal(sin.status, 409);
    assert.match(sin.body.error, /bases vigentes/);
    assert.equal(p.db.prepare('select stock from productos where id = ?').get(id)!.stock, 1);
  } finally { p.cerrar(); }
});

/* ---------- Mis apartados (#669) ---------- */

let consecutivoApartados = 800;
function piezaVendible(p: ReturnType<typeof portalDePrueba>, precio = 25000, stock = 1) {
  const n = ++consecutivoApartados;
  const id = `c${String(n).padStart(7, '0')}-1111-4111-8111-111111111111`, codigo = `ED-000${n}`;
  p.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, estado_analisis, foto_key, semana_ingreso, creado_en, actualizado_en)
    values (?, ?, 'Chamarra Levis', ?, ?, 'listo', ?, 'S40', '', '')`).run(id, codigo, precio, stock, `fotos/${id}.jpg`);
  (p.env.FOTOS as any).objetos.set(`fotos/${id}.jpg`, Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]).buffer);
  return { id, codigo };
}
const stockPieza = (p: ReturnType<typeof portalDePrueba>, id: string) => Number(p.db.prepare('select stock from productos where id = ?').get(id)!.stock);

test('GET /api/portal/apartados (#669): solo los de su teléfono (también los de la tienda), sin datos internos y con cancelable correcto', async () => {
  const p = portalDePrueba();
  try {
    const A = token('uid-a', '+524441112222'), B = token('uid-b', '+524443334444');
    assert.equal((await p.llamar('/api/portal/apartados', token('uid-a', '+524441112222', { aud: 'otro' }))).status, 401);
    assert.equal((await p.llamar('/api/portal/apartados', A)).status, 404);   // aún no es socio
    await p.registrar('uid-a', '+524441112222');
    await p.registrar('uid-b', '+524443334444');
    assert.equal((await p.llamar('/api/portal/apartados', A, {}, 'POST')).status, 405);
    assert.deepEqual((await p.llamar('/api/portal/apartados', A)).body, { datos_pago: null, apartados: [] });

    const sinPago = piezaVendible(p), envio = piezaVendible(p, 25000), revisando = piezaVendible(p), deB = piezaVendible(p), deTienda = piezaVendible(p, 25000, 3);
    const apartar = (auth: string, pieza: { codigo: string }, entrega = 'tienda') =>
      p.llamar('/api/portal/apartar', auth, { id: crypto.randomUUID(), codigo: pieza.codigo, entrega }, 'POST');
    assert.equal((await apartar(A, sinPago)).status, 201);
    assert.equal((await apartar(A, envio, 'envio')).status, 201);
    assert.equal((await apartar(A, revisando)).status, 201);
    assert.equal((await apartar(B, deB)).status, 201);
    // La tienda levantó un apartado por WhatsApp a ese mismo teléfono (con $100 de anticipo): también es suyo.
    const tienda = await p.pedir('/api/pedidos', { id: crypto.randomUUID(), lineas: [{ producto_id: deTienda.id, cantidad: 1 }], cliente: 'Lucía', telefono: '4441112222',
      entrega: 'tienda', anticipo: 10000, forma_pago: 'efectivo', caja: 'Caja 1' });
    assert.equal(tienda.status, 201, JSON.stringify(tienda.cuerpo));
    // Un pago por revisar en el tercero del portal (#609/B2).
    p.db.prepare("insert into pagos_reportados (pedido_id, solicitud_id, clave_rastreo, reportado_por, reportado_en) values ((select id from pedidos where folio = 3), ?, 'ABCDEF12', 'portal:x', ?)")
      .run(crypto.randomUUID(), new Date().toISOString());

    const lista = (await p.llamar('/api/portal/apartados', A)).body.apartados as Record<string, any>[];
    assert.deepEqual(lista.map((a) => a.folio), [5, 3, 2, 1]);   // el 4 es de B; folio descendente
    const por = (folio: number) => lista.find((a) => a.folio === folio)!;
    for (const a of lista) {
      assert.deepEqual(Object.keys(a).sort(), ['cancelable', 'creado_en', 'entrega', 'envio', 'estado', 'faltante', 'folio', 'guia', 'lineas', 'liquidado_en', 'lista_para_entregar', 'pago_reportado', 'recoge_en_nombre', 'saldo', 'subtotal', 'vence_en', 'viernes_envio']);
      assert.deepEqual(Object.keys(a.lineas[0]).sort(), ['cantidad', 'codigo', 'lista', 'nombre', 'precio', 'tienda_nombre']);
    }
    assert.deepEqual([por(1).cancelable, por(1).faltante, por(1).viernes_envio, por(1).pago_reportado], [true, 25000, null, null]);
    assert.equal(por(1).lineas[0].codigo, sinPago.codigo);
    assert.deepEqual([por(2).entrega, por(2).envio, por(2).faltante, por(2).cancelable], ['envio', 9900, 34900, true]);
    assert.equal(por(2).viernes_envio, null);   // el viernes se fija al liquidar
    assert.deepEqual([por(3).cancelable, por(3).pago_reportado.estado], [false, 'pendiente']);
    assert.deepEqual([por(5).cancelable, por(5).saldo, por(5).faltante], [false, 10000, 15000]);   // lo levantó la tienda: solo ella lo cancela
    assert.equal(Date.parse(por(1).vence_en) - Date.parse(por(1).creado_en), 24 * 3_600_000);
    // B solo ve el suyo.
    assert.deepEqual(((await p.llamar('/api/portal/apartados', B)).body.apartados as any[]).map((a) => a.folio), [4]);

    // La tienda registra el abono del paquete de envío: sigue abierto, ya no es cancelable desde el portal.
    const abono = await p.pedir('/api/pedidos/2/abonos', { id: crypto.randomUUID(), importe: 10000, forma_pago: 'efectivo', caja: 'Caja 1' });
    assert.equal(abono.status, 200, JSON.stringify(abono.cuerpo));
    const despues = ((await p.llamar('/api/portal/apartados', A)).body.apartados as any[]).find((a) => a.folio === 2);
    assert.deepEqual([despues.cancelable, despues.saldo, despues.faltante], [false, 10000, 24900]);
    const liquidar = await p.pedir('/api/pedidos/2/abonos', { id: crypto.randomUUID(), importe: 24900, forma_pago: 'efectivo', caja: 'Caja 1' });
    assert.equal(liquidar.status, 200);
    const vendido = ((await p.llamar('/api/portal/apartados', A)).body.apartados as any[]).find((a) => a.folio === 2);
    assert.deepEqual([vendido.estado, vendido.faltante, vendido.guia, vendido.viernes_envio === viernesDeEnvio(vendido.liquidado_en)], ['vendido', 0, '', true]);
    assert.equal((await p.pedir('/api/pedidos/2/guia', { guia: 'DHL 434' }, 'PUT')).status, 200);
    assert.equal(((await p.llamar('/api/portal/apartados', A)).body.apartados as any[]).find((a) => a.folio === 2).guia, 'DHL 434');
  } finally { p.cerrar(); }
});

test('POST /api/portal/apartados/:folio/cancelar (#669): devuelve la existencia una vez; ajeno 404; con pago, de la tienda o por revisar, 409', async () => {
  const p = portalDePrueba();
  try {
    const A = token('uid-a', '+524441112222'), B = token('uid-b', '+524443334444');
    await p.registrar('uid-a', '+524441112222');
    await p.registrar('uid-b', '+524443334444');
    const a = piezaVendible(p), b = piezaVendible(p), c = piezaVendible(p), d = piezaVendible(p, 25000, 3);
    const apartar = (auth: string, pieza: { codigo: string }) => p.llamar('/api/portal/apartar', auth, { id: crypto.randomUUID(), codigo: pieza.codigo, entrega: 'tienda' }, 'POST');
    assert.equal((await apartar(A, a)).status, 201);   // folio 1
    assert.equal((await apartar(A, b)).status, 201);   // folio 2
    assert.equal((await apartar(A, c)).status, 201);   // folio 3
    assert.equal(stockPieza(p, a.id), 0);
    const cancelar = (auth: string, folio: number, metodo = 'POST') => p.llamar(`/api/portal/apartados/${folio}/cancelar`, auth, metodo === 'POST' ? {} : undefined, metodo);

    assert.equal((await cancelar(A, 1, 'GET')).status, 405);
    assert.equal((await cancelar(B, 1)).status, 404);   // folio ajeno: ni se entera
    assert.equal((await cancelar(A, 99)).status, 404);
    assert.equal(stockPieza(p, a.id), 0);
    // Cancelar: la pieza vuelve una sola vez, aunque lleguen dos cancelaciones.
    const [x, y] = await Promise.all([cancelar(A, 1), cancelar(A, 1)]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    assert.equal(stockPieza(p, a.id), 1);
    assert.equal(p.db.prepare('select estado from pedidos where folio = 1').get()!.estado, 'cancelado');
    assert.equal((await cancelar(A, 1)).status, 409);
    assert.equal(stockPieza(p, a.id), 1);
    // Y deja un cupo: el tope cuenta solo los apartados sin pago.
    const lista = (await p.llamar('/api/portal/apartados', A)).body.apartados as any[];
    assert.deepEqual([lista.find((e) => e.folio === 1).estado, lista.find((e) => e.folio === 1).cancelable], ['cancelado', false]);

    // Con un pago por revisar no se cancela (el cliente ya pagó): lo decide la tienda.
    p.db.prepare("insert into pagos_reportados (pedido_id, solicitud_id, clave_rastreo, reportado_por, reportado_en) values ((select id from pedidos where folio = 2), ?, 'ABCDEF12', 'portal:x', ?)")
      .run(crypto.randomUUID(), new Date().toISOString());
    assert.equal((await cancelar(A, 2)).status, 409);
    assert.equal(stockPieza(p, b.id), 0);
    // Con dinero registrado tampoco.
    assert.equal((await p.pedir('/api/pedidos/3/abonos', { id: crypto.randomUUID(), importe: 10000, forma_pago: 'efectivo', caja: 'Caja 1' })).status, 200);
    assert.equal((await cancelar(A, 3)).status, 409);
    assert.equal(stockPieza(p, c.id), 0);
    // Un apartado que levantó la tienda con su número no es del portal: 404 (lo cancela la tienda).
    const tienda = await p.pedir('/api/pedidos', { id: crypto.randomUUID(), lineas: [{ producto_id: d.id, cantidad: 1 }], cliente: 'Lucía', telefono: '4441112222',
      entrega: 'tienda', anticipo: 10000, forma_pago: 'efectivo', caja: 'Caja 1' });
    assert.equal((await cancelar(A, tienda.cuerpo.pedido.folio)).status, 404);
    assert.equal(stockPieza(p, d.id), 2);
  } finally { p.cerrar(); }
});

test('la foto del catálogo sigue saliendo mientras la pieza está apartada (para «Mis apartados») y no la de una agotada sin pedido', async () => {
  const p = portalDePrueba();
  try {
    await p.registrar('uid-a', '+524441112222');
    const a = piezaVendible(p), agotada = piezaVendible(p, 25000, 0);
    const foto = (codigo: string) => worker.fetch!(new Request(`https://portal.prueba/api/catalogo/foto/${codigo}`) as never, p.env, { waitUntil() {} } as never);
    assert.equal((await foto(a.codigo)).status, 200);
    assert.equal((await p.llamar('/api/portal/apartar', token('uid-a', '+524441112222'), { id: crypto.randomUUID(), codigo: a.codigo, entrega: 'tienda' }, 'POST')).status, 201);
    assert.equal(stockPieza(p, a.id), 0);
    assert.equal((await foto(a.codigo)).status, 200);
    assert.equal((await foto(agotada.codigo)).status, 404);
    // Vencida o cancelada vuelve a la venta (stock 1) y sigue sirviéndose por ser vendible.
    assert.equal(await vencerPedidos(p.env, new Date(Date.now() + 25 * 3_600_000)), 1);
    assert.equal((await foto(a.codigo)).status, 200);
    // Ya sin pedido abierto, agotarse la deja sin foto como a cualquier otra.
    p.db.prepare('update productos set stock = 0 where id = ?').run(a.id);
    assert.equal((await foto(a.codigo)).status, 404);
  } finally { p.cerrar(); }
});

/* ---------- Ya pagué: el socio reporta su transferencia (#670) ---------- */

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const claveUnica = (() => { let n = 0; return () => `PORTAL${String(++n).padStart(8, '0')}`; })();

async function socioConApartado(p: ReturnType<typeof portalDePrueba>, uid = 'uid-a', telefono = '+524441112222') {
  await p.registrar(uid, telefono);
  const auth = token(uid, telefono);
  const pieza = piezaVendible(p);
  const r = await p.llamar('/api/portal/apartar', auth, { id: crypto.randomUUID(), codigo: pieza.codigo, entrega: 'tienda' }, 'POST');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { auth, pieza, folio: r.body.pedido.folio as number };
}
const subirComprobante = async (p: ReturnType<typeof portalDePrueba>, auth: string, folio: number, cuerpo: BodyInit = JPEG, tipo = 'image/jpeg') => {
  const r = await worker.fetch!(new Request(`https://portal.prueba/api/portal/apartados/${folio}/comprobante`,
    { method: 'POST', headers: { authorization: `Bearer ${auth}`, 'content-type': tipo }, body: cuerpo }) as never, p.env, { waitUntil() {} } as never);
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> };
};
const reportarPortal = (p: ReturnType<typeof portalDePrueba>, auth: string, folio: number, cuerpo: Record<string, unknown> = {}) =>
  p.llamar(`/api/portal/apartados/${folio}/pago`, auth, { id: crypto.randomUUID(), clave_rastreo: claveUnica(), ...cuerpo }, 'POST');

test('el socio reporta su pago (#670): queda pendiente a nombre del portal, el aviso no lleva clave ni teléfono y el apartado no vence', async () => {
  const p = portalDePrueba();
  try {
    const enviados: { subject: string; text: string }[] = [];
    (p.env as any).CORREO = { send: async (m: any) => { enviados.push(m); } };
    const { auth, folio } = await socioConApartado(p);
    const clave = claveUnica();
    const id = crypto.randomUUID();
    const r = await p.llamar(`/api/portal/apartados/${folio}/pago`, auth, { id, clave_rastreo: ` ${clave.toLowerCase()} `, monto: 10000, banco_emisor: '40012' }, 'POST');
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.reporte.estado, r.body.reporte.motivo], ['pendiente', '']);
    const fila = p.db.prepare('select * from pagos_reportados').get()!;
    assert.deepEqual([fila.clave_rastreo, fila.monto, fila.banco_emisor, String(fila.reportado_por).startsWith('portal:')], [clave, 10000, '40012', true]);
    assert.equal(fila.reportado_por, `portal:${p.db.prepare("select id from clientes where auth_uid = 'uid-a'").get()!.id}`);
    // No es dinero: ni saldo ni movimientos; el apartado sigue abierto.
    assert.deepEqual({ ...p.db.prepare('select saldo, estado from pedidos where folio = ?').get(folio)! }, { saldo: 0, estado: 'apartado' });
    assert.equal(p.db.prepare('select count(*) as n from pedido_movimientos').get()!.n, 0);
    await p.esperar();
    assert.equal(enviados.length, 1);
    assert.match(enviados[0].text, new RegExp(`Cliente mandó el pago de P-${folio} desde el portal\\.`));
    for (const secreto of [clave, '4441112222', 'uid-a']) assert.ok(!enviados[0].text.includes(secreto) && !enviados[0].subject.includes(secreto), secreto);
    // Reintento con el mismo id: el mismo reporte, sin duplicar ni volver a avisar.
    const otra = await p.llamar(`/api/portal/apartados/${folio}/pago`, auth, { id, clave_rastreo: clave }, 'POST');
    assert.deepEqual([otra.status, otra.body.reporte.id], [200, r.body.reporte.id]);
    assert.equal(p.db.prepare('select count(*) as n from pagos_reportados').get()!.n, 1);
    // Un segundo pendiente en el mismo pedido: 409. Y una clave ya usada en otro: 409.
    assert.equal((await reportarPortal(p, auth, folio)).status, 409);
    // El cron no lo vence mientras la tienda lo revisa; el socio ve «Pago en revisión» y ya no lo puede cancelar.
    assert.equal(await vencerPedidos(p.env, new Date(Date.now() + 48 * 3_600_000)), 0);
    const lista = (await p.llamar('/api/portal/apartados', auth)).body.apartados as any[];
    assert.deepEqual([lista[0].pago_reportado.estado, lista[0].cancelable], ['pendiente', false]);
    assert.equal((await p.llamar(`/api/portal/apartados/${folio}/cancelar`, auth, {}, 'POST')).status, 409);
  } finally { p.cerrar(); }
});

test('el socio solo reporta lo suyo: folio ajeno 404, clave repetida 409, foto de otro pedido o de otro socio rechazada, método y validaciones', async () => {
  const p = portalDePrueba();
  try {
    const a = await socioConApartado(p, 'uid-a', '+524441112222');
    const b = await socioConApartado(p, 'uid-b', '+524443334444');
    assert.equal((await reportarPortal(p, b.auth, a.folio)).status, 404);
    assert.equal((await subirComprobante(p, b.auth, a.folio)).status, 404);
    assert.equal((await reportarPortal(p, a.auth, 999)).status, 404);
    assert.equal((await p.llamar(`/api/portal/apartados/${a.folio}/pago`, a.auth)).status, 405);
    assert.equal((await p.llamar(`/api/portal/apartados/${a.folio}/comprobante`, a.auth)).status, 405);
    assert.equal((await p.llamar(`/api/portal/apartados/${a.folio}/pago`, token('uid-a', '+524441112222', { aud: 'otro' }), {}, 'POST')).status, 401);
    assert.equal(p.db.prepare('select count(*) as n from pagos_reportados').get()!.n, 0);

    const mala = (cuerpo: Record<string, unknown>) => p.llamar(`/api/portal/apartados/${a.folio}/pago`, a.auth, { id: crypto.randomUUID(), ...cuerpo }, 'POST');
    assert.equal((await mala({})).body.campo, 'clave');                                 // ni foto ni clave
    assert.equal((await mala({ clave_rastreo: 'abc' })).body.campo, 'clave');           // 6 a 30
    assert.equal((await mala({ clave_rastreo: claveUnica(), banco_emisor: '99999' })).body.campo, 'banco');
    assert.equal((await mala({ clave_rastreo: claveUnica(), monto: -5 })).body.campo, 'monto');
    assert.equal((await p.llamar(`/api/portal/apartados/${a.folio}/pago`, a.auth, { clave_rastreo: claveUnica() }, 'POST')).status, 400);   // sin id

    // La foto: la sube y se guarda bajo su pedido; no sirve en el de otro ni subida por otro socio.
    const subida = await subirComprobante(p, a.auth, a.folio);
    assert.equal(subida.status, 200, JSON.stringify(subida.body));
    assert.match(subida.body.key, /^comprobantes\/[0-9a-f-]{36}\.jpg$/);
    assert.equal(p.db.prepare('select subido_por from comprobantes_subidos where comprobante_key = ?').get(subida.body.key)!.subido_por.startsWith('portal:'), true);
    assert.equal((await subirComprobante(p, a.auth, a.folio, 'no es imagen', 'text/plain')).status, 415);
    const ajena = await reportarPortal(p, b.auth, b.folio, { comprobante_key: subida.body.key, clave_rastreo: undefined });
    assert.deepEqual([ajena.status, ajena.body.campo], [400, 'foto']);
    const conFoto = await reportarPortal(p, a.auth, a.folio, { comprobante_key: subida.body.key, clave_rastreo: undefined, fecha_comprobante: '2026-11-02' });
    assert.equal(conFoto.status, 201, JSON.stringify(conFoto.body));

    // Una clave sirve para un solo pago: B no puede mandar la que ya espera en el pedido de A.
    const clave = p.db.prepare('select clave_rastreo from pagos_reportados').get()!.clave_rastreo;
    assert.equal(clave, null);
    const usada = claveUnica();
    p.db.prepare("update pagos_reportados set estado = 'rechazado', motivo = 'x'").run();
    assert.equal((await reportarPortal(p, a.auth, a.folio, { clave_rastreo: usada })).status, 201);
    const repetida = await reportarPortal(p, b.auth, b.folio, { clave_rastreo: usada });
    assert.deepEqual([repetida.status, repetida.body.campo], [409, 'clave']);
    assert.equal(p.db.prepare('select count(*) as n from pagos_reportados').get()!.n, 2);
  } finally { p.cerrar(); }
});

test('la tienda acepta el reporte del socio con el abono, o lo rechaza con motivo y el socio manda otro', async () => {
  const p = portalDePrueba();
  try {
    const { auth, folio } = await socioConApartado(p);
    const primero = await reportarPortal(p, auth, folio);
    assert.equal(primero.status, 201);
    // La tienda lo rechaza: el socio lo ve con el motivo, el plazo sigue y puede mandar otro.
    assert.equal((await p.pedir(`/api/pedidos/${folio}/rechazar-pago`, { motivo: 'No llegó el dinero' })).status, 200);
    const visto = ((await p.llamar('/api/portal/apartados', auth)).body.apartados as any[])[0];
    assert.deepEqual([visto.pago_reportado.estado, visto.pago_reportado.motivo, visto.cancelable], ['rechazado', 'No llegó el dinero', true]);
    const segundo = await reportarPortal(p, auth, folio);
    assert.equal(segundo.status, 201, JSON.stringify(segundo.body));
    // El abono que registra la tienda acepta el reporte en el mismo batch y el apartado pasa a 7 días.
    // #1161: es la transferencia reportada («Registrar pago» llena su clave); un abono en efectivo ya no la da por llegada.
    const claveReporte = p.db.prepare('select clave_rastreo from pagos_reportados order by id desc limit 1').get()!.clave_rastreo;
    const abono = await p.pedir(`/api/pedidos/${folio}/abonos`, { id: crypto.randomUUID(), importe: 10000, forma_pago: 'transferencia', caja: 'Caja 1',
      clave_rastreo: claveReporte, monto_transferido: 10000 });
    assert.equal(abono.status, 200, JSON.stringify(abono.cuerpo));
    const aceptado = p.db.prepare("select estado from pagos_reportados order by id desc limit 1").get()!;
    assert.equal(aceptado.estado, 'aceptado');
    const final = ((await p.llamar('/api/portal/apartados', auth)).body.apartados as any[])[0];
    assert.deepEqual([final.saldo, final.cancelable, final.pago_reportado.estado], [10000, false, 'aceptado']);
    // Con dinero registrado ya no se manda otro pago desde aquí.
    assert.equal((await reportarPortal(p, auth, folio)).status, 409);
    // /pedidos muestra quién mandó el pago por el nombre del socio, no por su id interno.
    const aparte = await socioConApartado(p, 'uid-b', '+524443334444');
    await reportarPortal(p, aparte.auth, aparte.folio);
    const lista = (await p.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos as any[];
    const reporte = lista.find((x) => x.folio === aparte.folio).reporte;
    assert.deepEqual([reporte.revendedora, reporte.desde_portal], ['Cliente', 1]);
  } finally { p.cerrar(); }
});

test('el socio también paga en línea lo que levantó otra cuenta a su teléfono (revendedora), y la revendedora sigue reportando lo suyo', async () => {
  const p = portalDePrueba();
  try {
    const ANA = 'ana@revende.mx';
    p.db.prepare("insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, 'Ana R.', 'revendedora', 1, '', '')").run(ANA);
    await p.registrar('uid-a', '+524441112222');
    const auth = token('uid-a', '+524441112222');
    const pieza = piezaVendible(p);
    (p.env as any).DEV_USUARIO = ANA;
    const ap = await p.pedir('/api/vender/apartar', { id: crypto.randomUUID(), lineas: [{ producto_id: pieza.id, cantidad: 1 }], cliente: 'Lucía', telefono: '4441112222', entrega: 'tienda' });
    assert.equal(ap.status, 201, JSON.stringify(ap.cuerpo));
    const folio = ap.cuerpo.pedido.folio;
    // Lo ve el socio (por teléfono) pero no es cancelable desde el portal; sí puede mandar su pago.
    const vista = ((await p.llamar('/api/portal/apartados', auth)).body.apartados as any[])[0];
    assert.deepEqual([vista.folio, vista.cancelable], [folio, false]);
    assert.equal((await reportarPortal(p, auth, folio)).status, 201);
    // La revendedora ve el reporte pendiente de su venta y no puede mandar otro encima.
    const suyos = (await p.pedir('/api/vender/mios', undefined, 'GET')).cuerpo.pedidos as any[];
    assert.equal(suyos[0].pago_reportado.estado, 'pendiente');
    assert.equal((await p.pedir(`/api/vender/apartados/${folio}/pago`, { id: crypto.randomUUID(), clave_rastreo: claveUnica() })).status, 409);
  } finally { p.cerrar(); }
});

test('POST /api/portal/apartar con carrito (#681): un pedido de varias piezas por la ruta real, 409 con las que ya no están y «Mis apartados» + cancelar con todas', async () => {
  const p = portalDePrueba();
  try {
    const A = token('uid-a', '+524441112222');
    await p.registrar('uid-a', '+524441112222');
    const a = piezaVendible(p, 25000), b = piezaVendible(p, 4000), c = piezaVendible(p, 4000);
    const apartar = (cuerpo: Record<string, unknown>) => p.llamar('/api/portal/apartar', A, { id: crypto.randomUUID(), entrega: 'tienda', ...cuerpo }, 'POST');

    // Una agotada (la ganó otra persona): 409 con su código y nada tocado.
    p.db.prepare('update productos set stock = 0 where id = ?').run(b.id);
    const sin = await apartar({ codigos: [a.codigo, b.codigo, c.codigo] });
    assert.equal(sin.status, 409);
    assert.deepEqual(sin.body.no_disponibles, [b.codigo]);
    assert.deepEqual([stockPieza(p, a.id), stockPieza(p, c.id)], [1, 1]);
    assert.equal(p.db.prepare('select count(*) as n from pedidos').get()!.n, 0);
    p.db.prepare('update productos set stock = 1 where id = ?').run(b.id);

    const id = crypto.randomUUID();
    const r = await apartar({ id, codigos: [a.codigo, b.codigo, c.codigo] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.pedido.lineas.length, r.body.pedido.subtotal, r.body.a_pagar, r.body.concepto], [3, 33000, 10000, 'P-1']);
    assert.deepEqual([stockPieza(p, a.id), stockPieza(p, b.id), stockPieza(p, c.id)], [0, 0, 0]);
    assert.equal((await apartar({ id, codigos: [a.codigo, b.codigo, c.codigo] })).status, 200);   // reintento: el mismo pedido
    assert.equal(p.db.prepare('select count(*) as n from pedidos').get()!.n, 1);

    // «Mis apartados» lo trae como un solo pedido con sus tres líneas, cancelable.
    const lista = (await p.llamar('/api/portal/apartados', A)).body.apartados as any[];
    assert.equal(lista.length, 1);
    assert.deepEqual([lista[0].lineas.length, lista[0].subtotal, lista[0].faltante, lista[0].cancelable], [3, 33000, 33000, true]);
    assert.deepEqual(lista[0].lineas.map((l: any) => l.codigo).sort(), [a.codigo, b.codigo, c.codigo].sort());
    // Cancelar devuelve las tres existencias, una sola vez.
    const [x, y] = await Promise.all([1, 2].map(() => p.llamar('/api/portal/apartados/1/cancelar', A, {}, 'POST')));
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    assert.deepEqual([stockPieza(p, a.id), stockPieza(p, b.id), stockPieza(p, c.id)], [1, 1, 1]);

    // El contrato anterior (`codigo` suelto) sigue valiendo.
    assert.equal((await apartar({ codigo: a.codigo })).status, 201);
    assert.equal(stockPieza(p, a.id), 0);
  } finally { p.cerrar(); }
});

test('portal.js crea un solo RecaptchaVerifier por página: un segundo sobre #enviar falla con «already been rendered» (#865)', () => {
  const js = readFileSync('public/portal.js', 'utf8');
  assert.equal(js.match(/new sdk\.RecaptchaVerifier\(/g)?.length, 1);
  assert.match(js, /verificador \?\?= new sdk\.RecaptchaVerifier\(/);
  assert.doesNotMatch(js, /verificador\??\.clear\(/);
});

test('si Firebase no carga, el portal lo dice en español y ofrece «Reintentar» (#1192)', () => {
  const js = readFileSync('public/portal.js', 'utf8');
  const cuerpo = /function errorDeAuth\(error\) \{[\s\S]*?\n\}/.exec(js)![0];
  const errorDeAuth = new Function('console', `${cuerpo}; return errorDeAuth;`)({ error() {} }) as (e: unknown) => string;
  assert.match(errorDeAuth(new TypeError('Failed to fetch dynamically imported module: https://www.gstatic.com/firebasejs/x.js')), /^No hay conexión\./);
  assert.equal(errorDeAuth(new Error('Vuelve a iniciar sesión.')), 'Vuelve a iniciar sesión.');
  assert.match(errorDeAuth({ code: 'auth/code-expired' }), /venció/);
  assert.match(js.slice(js.lastIndexOf('} catch (e) {')), /\$\('reintentar'\)\.hidden = false/);
  assert.match(readFileSync('public/portal.html', 'utf8'), /<button id="reintentar"[^>]*hidden>Reintentar<\/button>/);
});

test('revamp del portal (#1016): fuentes de marca, viewport accesible, saldo en cabecera, pase en diálogo y barra de envío gratis', () => {
  const html = readFileSync('public/portal.html', 'utf8');
  const css = readFileSync('public/portal.css', 'utf8');
  const js = readFileSync('public/portal.js', 'utf8');
  assert.doesNotMatch(html, /maximum-scale=1/);
  for (const fuente of ['anton-400.woff2', 'archivo-variable.woff2', 'fraunces-normal.woff2', 'fraunces-italic.woff2']) {
    assert.ok(css.includes(`/fuentes/${fuente}`), fuente);
  }
  assert.doesNotMatch(css, /font-family:[^;]*Arial/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)/);
  for (const id of ['hdr-saldo', 'hdr-saldo-valor', 'hdr-carrito', 'hdr-carrito-n', 'codigo-dialogo', 'mobile-dock', 'dock-codigo']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.includes('class="carrito-envio"') && html.includes('class="carrito-envio-barra"'));
  assert.ok(js.includes('transferenciaSaldo') && js.includes('prefers-reduced-motion'));
});

test('recibo del portal (#1161, VEN-13): lo ganado es neto de una devolución parcial; cancelado conserva lo ganado', async () => {
  const p = portalDePrueba();
  try {
    const a = await p.registrar('uid-a', '+524441112222');
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const venta = await p.pedir('/api/ventas', { id: crypto.randomUUID(), cliente_id: a.body.id, lineas: [{ producto_id: PRODUCTO, cantidad: 2 }],
      forma_pago: 'efectivo', efectivo: 50000, caja: 'Caja 1' });
    assert.equal(venta.status, 201, JSON.stringify(venta.cuerpo));
    const recibo = async () => (await p.llamar(`/api/portal/recibos/${venta.cuerpo.id}`, token('uid-a', '+524441112222'))).body;
    const antes = await recibo();
    assert.ok(antes.d_ganados > 0);
    assert.equal(antes.d_bonos, 0);
    const ticket = (await p.pedir(`/api/ventas/${venta.cuerpo.id}`)).cuerpo;
    const r = await p.pedir(`/api/ventas/${venta.cuerpo.id}/lineas/${ticket.lineas[0].id}/cancelar`,
      { id: crypto.randomUUID(), cantidad: 1, motivo: 'no le quedo', caja: 'Caja 1' });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    const lote = p.db.prepare("select restante from dolarones_lotes where venta_id = ? and origen = 'compra'").get(venta.cuerpo.id) as { restante: number };
    const despues = await recibo();
    assert.ok(despues.d_ganados < antes.d_ganados, 'la devolución baja lo ganado');
    assert.equal(despues.d_ganados, lote.restante, 'el recibo dice lo mismo que el saldo');
    assert.equal((await p.pedir(`/api/ventas/${venta.cuerpo.id}/cancelar`, { motivo: 'prueba', caja: 'Caja 1' })).status, 200);
    const cancelado = await recibo();
    assert.equal(cancelado.cancelada, true);
    assert.equal(cancelado.d_ganados, antes.d_ganados, 'cancelado: lo que se había ganado, marcado «cancelados»');
  } finally { p.cerrar(); }
});

test('config del portal (#1161, VEN-14/PED-08): las tiendas de recoger salen de TIENDAS, en su orden', async () => {
  const { TIENDAS } = await import('./cuentas.ts');
  const p = portalDePrueba();
  try {
    const config = await p.llamar('/api/portal/config', '');
    assert.deepEqual(config.body.tiendas, Object.entries(TIENDAS).map(([clave, t]) => ({ clave, nombre: t.nombre })));
    // portal.html ya no escribe las tiendas: el select lo llena portal.js con esa lista.
    const html = readFileSync('public/portal.html', 'utf8');
    assert.match(html, /<select id="apartar-recoge" class="apartar-recoge"><\/select>/);
    assert.match(readFileSync('public/portal.js', 'utf8'), /config\.tiendas\.map\(\(t\) => new Option\(t\.nombre, t\.clave\)\)/);
  } finally { p.cerrar(); }
});

test('bases nuevas (#1195): quien aceptó una versión anterior las acepta al pedir su código, en la misma operación', async () => {
  const p = portalDePrueba();
  try {
    const auth = token('uid-bases', '+524441119500');
    assert.equal((await p.registrar('uid-bases', '+524441119500')).status, 200);
    const fila = () => ({ ...p.db.prepare('select bases_version, bases_aceptadas_en from clientes where auth_uid = ?').get('uid-bases') }) as
      { bases_version: string; bases_aceptadas_en: string };
    const codigos = () => (p.db.prepare("select count(*) n from codigos_cliente k join clientes c on c.id = k.cliente_id where c.auth_uid = 'uid-bases' and k.expira_en <> ''").get() as { n: number }).n;
    p.db.prepare("update clientes set bases_version = '2026-12-v11', bases_aceptadas_en = '2026-12-01T00:00:00.000Z' where auth_uid = 'uid-bases'").run();
    // Saldo, recibos y referidos ya no dependen de aceptar: la aceptación ocurre al pedir el código.
    assert.equal((await p.llamar('/api/portal/yo', auth)).body.bases_version, '2026-12-v11');
    assert.equal((await p.llamar('/api/portal/saldo', auth)).status, 200);
    assert.equal((await p.llamar('/api/portal/recibos', auth)).status, 200);
    // Sin la aceptación expresa del botón, o con otra versión que la vigente, no hay código ni aceptación.
    for (const cuerpo of [{}, { acepta_bases: false, bases_version: 'prueba-1' }, { acepta_bases: true }, { acepta_bases: true, bases_version: '2026-12-v11' }]) {
      const r = await p.llamar('/api/portal/codigo', auth, cuerpo, 'POST');
      assert.equal(r.status, 409, JSON.stringify(cuerpo));
      assert.match(r.body.error, /bases vigentes/);
    }
    assert.deepEqual(fila(), { bases_version: '2026-12-v11', bases_aceptadas_en: '2026-12-01T00:00:00.000Z' });
    assert.equal(codigos(), 0);
    // «Mostrar mi código y aceptar las bases»: código y aceptación de la versión vigente, con fecha, en una sola petición.
    const antes = Date.now();
    const r = await p.llamar('/api/portal/codigo', auth, { acepta_bases: true, bases_version: 'prueba-1' }, 'POST');
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.codigo, /^DC-[A-Za-z0-9_-]{16}$/);
    assert.equal(fila().bases_version, 'prueba-1');
    assert.ok(Date.parse(fila().bases_aceptadas_en) >= antes - 1000);
    assert.equal(codigos(), 1);
    // El código sirve en caja como cualquier otro.
    const caja = await p.pedir('/api/socios/codigo', { codigo: r.body.codigo });
    assert.equal(caja.status, 200, JSON.stringify(caja.cuerpo));
    // Si el código no se emite (429 por pedir otro antes de 5 s), tampoco se guarda la aceptación.
    p.db.prepare("update clientes set bases_version = '2026-12-v11', bases_aceptadas_en = '2026-12-01T00:00:00.000Z' where auth_uid = 'uid-bases'").run();
    assert.equal((await p.llamar('/api/portal/codigo', auth, { acepta_bases: true, bases_version: 'prueba-1' }, 'POST')).status, 429);
    assert.deepEqual(fila(), { bases_version: '2026-12-v11', bases_aceptadas_en: '2026-12-01T00:00:00.000Z' });
  } finally { p.cerrar(); }
});

test('bases nuevas (#1195): el socio al día pide su código como siempre y su aceptación no cambia', async () => {
  const p = portalDePrueba();
  try {
    const auth = token('uid-al-dia', '+524441119501');
    assert.equal((await p.registrar('uid-al-dia', '+524441119501')).status, 200);
    const fila = () => p.db.prepare('select bases_version, bases_aceptadas_en from clientes where auth_uid = ?').get('uid-al-dia');
    const antes = fila();
    const r = await p.llamar('/api/portal/codigo', auth, undefined, 'POST');
    assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.body).sort(), ['codigo', 'expira_en', 'maximo']);
    assert.deepEqual(fila(), antes);
  } finally { p.cerrar(); }
});

test('bases nuevas (#1195): la caja plegada muestra el texto vigente literal (config.bases = BASES) y está cerrada', async () => {
  const p = portalDePrueba();
  try {
    delete p.env.PORTAL_BASES_TEXTO;   // como en producción: el Worker sirve legal.ts
    const config = await p.llamar('/api/portal/config', '');
    assert.equal(config.body.bases, BASES);
  } finally { p.cerrar(); }
  const html = readFileSync('public/portal.html', 'utf8');
  const js = readFileSync('public/portal.js', 'utf8');
  const caja = /<div id="bases-nuevas"[^>]*>[\s\S]*?<\/div>/.exec(html)![0];
  assert.match(caja, /^<div id="bases-nuevas" class="bases-nuevas" hidden>/);
  assert.match(caja, /<details id="bases-nuevas-detalle">\s*<summary>Actualizamos las bases del programa<\/summary>/);   // sin «open»
  assert.match(caja, /<p id="texto-bases-nuevas" class="texto-legal" tabindex="0"[^>]*><\/p>/);   // vacío: el texto no se copia a mano
  assert.ok(html.indexOf('id="bases-nuevas"') < html.indexOf('id="mostrar-codigo"'));
  assert.match(js, /\$\('texto-bases-nuevas'\)\.textContent = config\.bases;/);
  assert.match(js, /BOTON_CODIGO = 'Mostrar mi código para caja', BOTON_CODIGO_Y_BASES = 'Mostrar mi código y aceptar las bases'/);
  assert.match(js, /pintarBasesPendientes\(yo\.bases_version !== config\.bases_version\)/);
  assert.match(js, /api\('codigo', aceptaBases \? \{ acepta_bases:true, bases_version:config\.bases_version \} : \{\}\)/);
  // Ya no se detiene al socio con el formulario de aceptación, y el «Código» del dock no acepta sin decirlo.
  assert.doesNotMatch(js, /Aceptar bases vigentes/);
  assert.match(js, /\} else if \(basesPendientes\) \{[\s\S]{0,200}\$\('mostrar-codigo'\)\.focus/);
});

test('bases desde la v12 (#1195): el código del portal o el de WhatsApp gasta la cuenta y es personal', () => {
  assert.ok(!BASES.includes('solo con el código de su portal'));
  assert.ok(!BASES.includes('No compartas códigos SMS, tu sesión ni el código de barras'));
  assert.ok(BASES.includes('el socio gasta los Dolarones de su cuenta con un código de un solo uso: el que muestra en caja desde su portal o, si no puede entrar al portal, un código de seis dígitos que en caja se le manda por WhatsApp al teléfono registrado en su cuenta'));
  assert.ok(BASES.includes('solo con su código (el del portal o el de WhatsApp)'));
  assert.ok(BASES.includes('solo se lo muestras o lo dices a la persona de caja al momento de pagar, y a nadie más. El Dolarón nunca te lo pide por llamada ni por mensaje.'));
  assert.ok(BASES.includes('Dar solo el teléfono o número de socio no autoriza gasto.'));
});

// #1201: CORS del monedero para eldolaron.com.
const SITIO = 'https://eldolaron.com';
const RUTAS_SITIO = [
  ['/api/portal/config', 'GET'], ['/api/portal/yo', 'GET'], ['/api/portal/saldo', 'GET'],
  ['/api/portal/registro', 'POST'], ['/api/portal/codigo', 'POST'], ['/api/portal/codigo', 'DELETE'],
  // #1306: historial, compras, recibo y apartados, solo lectura.
  ['/api/portal/movimientos', 'GET'], ['/api/portal/recibos', 'GET'], ['/api/portal/apartados', 'GET'],
  ['/api/portal/recibos/11111111-1111-4111-8111-111111111111', 'GET'],
] as const;

function desdeSitio() {
  const p = portalDePrueba();
  const pedirComo = (ruta: string, method: string, { origen = SITIO, auth = '', body }: { origen?: string | null; auth?: string; body?: unknown } = {}) =>
    worker.fetch!(new Request(`https://portal.prueba${ruta}`, {
      method,
      headers: { ...(origen === null ? {} : { origin: origen }), ...(auth && { authorization: `Bearer ${auth}` }), 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }) as never, p.env, { waitUntil() {} } as never) as Promise<Response>;
  return { ...p, pedirComo };
}

const conCors = (r: Response, donde: string) => {
  assert.equal(r.headers.get('access-control-allow-origin'), SITIO, donde);
  assert.match(r.headers.get('vary') ?? '', /Origin/, donde);
  assert.equal(r.headers.get('access-control-allow-credentials'), null, donde);
};
const sinCors = (r: Response, donde: string) =>
  assert.deepEqual([...r.headers.keys()].filter((k) => k.startsWith('access-control-') || k === 'vary'), [], donde);

test('#1201 el sitio consulta y usa las rutas permitidas con CORS', async () => {
  const p = desdeSitio();
  try {
    // La consulta previa no toca D1, Firebase ni el tope por IP.
    const { DB } = p.env;
    const conFirebase = globalThis.fetch;
    let topes = 0;
    p.env.DB = null as never;
    globalThis.fetch = async () => { throw new Error('la consulta previa no llama fuera'); };
    p.env.LIMITE_PORTAL = { limit: async () => { topes++; return { success: false }; } };
    for (const [ruta, metodo] of RUTAS_SITIO) {
      const r = await p.pedirComo(ruta, 'OPTIONS');
      assert.equal(r.status, 204, ruta);
      conCors(r, ruta);
      assert.ok(r.headers.get('access-control-allow-methods')!.split(', ').includes(metodo), ruta);
      assert.equal(r.headers.get('access-control-allow-headers'), 'authorization, content-type');
      assert.equal(r.headers.get('access-control-max-age'), '600');
    }
    assert.equal(topes, 0);
    // El 429 del tope por IP también se puede leer.
    const tope = await p.pedirComo('/api/portal/saldo', 'GET');
    assert.equal(tope.status, 429);
    conCors(tope, '429');
    assert.equal(tope.headers.get('retry-after'), '60');
    assert.equal(tope.headers.get('access-control-expose-headers'), 'retry-after');
    p.env.DB = DB; globalThis.fetch = conFirebase; delete (p.env as { LIMITE_PORTAL?: unknown }).LIMITE_PORTAL;

    const auth = token('uid-sitio', '+524441112222');
    const ver = async (ruta: string, metodo: string, status: number, opciones: { auth?: string; body?: unknown } = { auth }) => {
      const r = await p.pedirComo(ruta, metodo, opciones);
      assert.equal(r.status, status, `${metodo} ${ruta}`);
      conCors(r, `${metodo} ${ruta} ${status}`);
    };
    const alta = { nombre: 'Cliente', acepta_bases: true, declara_mayor_edad: true, bases_version: 'prueba-1' };
    await ver('/api/portal/config', 'GET', 200, {});
    await ver('/api/portal/yo', 'GET', 401, {});
    await ver('/api/portal/yo', 'GET', 404);
    await ver('/api/portal/registro', 'POST', 400, { auth, body: {} });
    await ver('/api/portal/registro', 'POST', 200, { auth, body: alta });
    await ver('/api/portal/registro', 'POST', 409, { auth: token('otro', '+524441112222'), body: alta });
    await ver('/api/portal/yo', 'GET', 200);
    await ver('/api/portal/saldo', 'GET', 200);
    await ver('/api/portal/codigo', 'POST', 201, { auth, body: {} });
    await ver('/api/portal/codigo', 'POST', 429, { auth, body: {} });
    await ver('/api/portal/codigo', 'DELETE', 200);
    p.env.PORTAL_REGISTRO_ABIERTO = '';
    await ver('/api/portal/registro', 'POST', 503, { auth, body: alta });
  } finally { p.cerrar(); }
});

test('#1201 sin CORS fuera de la lista: otra ruta, método, origen o sin Origin', async () => {
  const p = desdeSitio();
  try {
    const auth = token('uid-sitio', '+524441112222');
    for (const [ruta, metodo] of [['/api/portal/apartar', 'POST'], ['/api/portal/referidos', 'GET'],
      ['/api/portal/vale', 'POST'], ['/api/portal/yo/', 'GET'], ['/api/portal/llegada', 'POST'],
      // #1306: desde el sitio se ve el apartado; cancelarlo o reportar su pago, no. Un recibo sin id de venta tampoco abre.
      ['/api/portal/apartados/1/cancelar', 'POST'], ['/api/portal/apartados/1/pago', 'POST'], ['/api/portal/apartados/1/comprobante', 'POST'],
      ['/api/portal/recibos/otro', 'GET']]) {
      sinCors(await p.pedirComo(ruta, 'OPTIONS'), `OPTIONS ${ruta}`);
      sinCors(await p.pedirComo(ruta, metodo, { auth }), `${metodo} ${ruta}`);
    }
    sinCors(await p.pedirComo('/api/portal/yo', 'DELETE', { auth }), 'método no listado');
    for (const origen of ['https://www.eldolaron.com', 'http://eldolaron.com', 'https://eldolaron.com.ejemplo.mx', 'http://localhost:8790', 'null', null]) {
      for (const [ruta, metodo] of RUTAS_SITIO) {
        const previa = await p.pedirComo(ruta, 'OPTIONS', { origen });
        assert.notEqual(previa.status, 204, `${origen} ${ruta}`);
        sinCors(previa, `OPTIONS ${origen} ${ruta}`);
        if (metodo === 'GET') sinCors(await p.pedirComo(ruta, metodo, { origen, auth }), `${origen} ${ruta}`);
      }
    }
    // El portal en su propio origen sigue funcionando igual.
    assert.equal((await p.pedirComo('/api/portal/config', 'GET', { origen: 'https://portal.prueba' })).status, 200);
  } finally { p.cerrar(); }
});

// #1306: el historial del monedero.
test('#1306 el historial junta un canje de varios lotes, incluye lo vencido y suma el saldo', async () => {
  const p = portalDePrueba();
  try {
    const auth = token('uid-h', '+524441112222'), ajeno = token('uid-o', '+524443334444');
    const socio = (await p.registrar('uid-h', '+524441112222')).body.id;
    assert.equal((await p.registrar('uid-o', '+524443334444')).status, 200);
    const vender = (extra: Record<string, unknown> = {}) => p.pedir('/api/ventas', { id: crypto.randomUUID(), cliente_id: socio,
      lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, ...extra });
    const primera = await vender();
    assert.equal(primera.status, 201);
    p.db.prepare("update dolarones_lotes set disponible_desde = '2020-01-01T00:00:00.000Z' where cliente_id = ? and origen = 'compra'").run(socio);
    // Dos lotes de compra: el canje de abajo gasta de los dos.
    p.db.prepare(`insert into dolarones_lotes (id, cliente_id, origen, importe, restante, disponible_desde, vence_en, creado_en)
      values ('lote-2', ?, 'referido', 1500, 1500, '2020-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`).run(socio);
    p.db.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, tipo, importe, autor, creado_en)
      values (?, 'lote-2', 'alta_referido', 1500, 'portal', '2026-01-02T00:00:00.000Z')`).run(socio);
    const canje = await vender({ dolarones: 3000, codigo_socio: await codigoPrueba(p.db, socio) });
    assert.equal(canje.status, 201, JSON.stringify(canje.cuerpo));
    assert.ok((p.db.prepare("select count(*) n from dolarones_movimientos where tipo = 'canje'").get() as { n: number }).n > 1, 'el canje tocó más de un lote');
    // Un lote que venció con algo sin usar.
    p.db.prepare(`insert into dolarones_lotes (id, cliente_id, origen, importe, restante, disponible_desde, vence_en, creado_en)
      values ('lote-3', ?, 'promo', 700, 400, '2020-01-01T00:00:00.000Z', '2020-02-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')`).run(socio);
    p.db.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, tipo, importe, autor, creado_en) values
      (?1, 'lote-3', 'promo', 700, 'persona@prueba.mx', '2020-01-01T00:00:00.000Z'), (?1, 'lote-3', 'reverso_promo', -300, 'persona@prueba.mx', '2020-01-05T00:00:00.000Z')`).run(socio);

    const { status, body } = await p.llamar('/api/portal/movimientos?limit=50', auth);
    assert.equal(status, 200);
    assert.equal(body.siguiente, null);
    assert.deepEqual(body.movimientos.filter((m: any) => m.tipo === 'canje').map((m: any) => m.importe), [-3000]);
    assert.deepEqual(body.movimientos.filter((m: any) => m.tipo === 'vencido').map((m: any) => [m.importe, m.fecha]), [[-400, '2020-02-01T00:00:00.000Z']]);
    const s = (await p.llamar('/api/portal/saldo', auth)).body;
    assert.equal(body.movimientos.reduce((n: number, m: any) => n + m.importe, 0), s.disponible_total + s.por_liberar);
    // Ni quién lo registró ni a qué venta pertenece.
    for (const m of body.movimientos) assert.deepEqual(Object.keys(m).sort(), ['fecha', 'id', 'importe', 'tipo']);
    assert.ok(!JSON.stringify(body).includes('persona@prueba.mx'));

    // De dos en dos sale lo mismo, en el mismo orden y sin repetir.
    const vistos: string[] = [];
    for (let ruta: string | null = '/api/portal/movimientos?limit=2'; ruta;) {
      const pagina = (await p.llamar(ruta, auth)).body as Record<string, any>;
      vistos.push(...pagina.movimientos.map((m: any) => m.id));
      ruta = pagina.siguiente && `/api/portal/movimientos?limit=2&cursor=${encodeURIComponent(pagina.siguiente)}`;
    }
    assert.deepEqual(vistos, body.movimientos.map((m: any) => m.id));
    for (const mala of ['limit=0', 'limit=x', 'cursor=', 'cursor=otro', "cursor=2020-01-01T00:00:00.000Z_m1'--"])
      assert.equal((await p.llamar(`/api/portal/movimientos?${mala}`, auth)).status, 400, mala);

    // Cada quien ve lo suyo.
    const deOtro = (await p.llamar('/api/portal/movimientos', ajeno)).body.movimientos.map((m: any) => m.id);
    assert.equal(deOtro.filter((id: string) => vistos.includes(id)).length, 0);
    assert.equal((await p.llamar('/api/portal/movimientos', token('x', '+524445556666'))).status, 404);
  } finally { p.cerrar(); }
});

// #748: registros por red de origen. Solo evento y red; una membresía nueva cuenta una vez.
test('#748 un registro nuevo deja un punto con su red; el reintento y quien ya era socio no cuentan', async () => {
  const p = portalDePrueba();
  const puntos: { blobs: string[]; indexes: string[] }[] = [];
  (p.env as any).EVENTOS = { writeDataPoint: (x: never) => { puntos.push(x); } };
  const alta = (n: number, origen?: unknown) => p.llamar('/api/portal/registro', token(`u${n}`, `+52444111${1000 + n}`), {
    nombre: 'Cliente', acepta_bases: true, declara_mayor_edad: true, bases_version: 'prueba-1', ...(origen === undefined ? {} : { origen }) }, 'POST');
  try {
    const casos: [unknown, string][] = [['tiktok', 'tiktok'], ['Meta ', 'meta'], ['facebook', 'meta'], ['ig', 'meta'], ['whatsapp', 'whatsapp'],
      ['google', 'otro'], ['constructor', 'otro'], [undefined, 'directo'], ['', 'directo'], [7, 'directo']];
    for (const [i, [origen]] of casos.entries()) assert.equal((await alta(i, origen)).status, 200, String(origen));
    assert.deepEqual(puntos, casos.map(([, red]) => ({ blobs: ['registro_portal', red], indexes: ['registro_portal'] })));
    // Reintento de la misma cuenta: idempotente y sin otro punto.
    assert.equal((await alta(0, 'tiktok')).status, 200);
    // Un registro rechazado tampoco cuenta.
    assert.equal((await p.llamar('/api/portal/registro', token('x', '+524441119999'), { nombre: 'X', origen: 'tiktok' }, 'POST')).status, 400);
    assert.equal(puntos.length, casos.length);
  } finally { p.cerrar(); }
});

test('#748 si la medición falla o no existe, el registro se completa igual', async () => {
  const p = portalDePrueba();
  try {
    (p.env as any).EVENTOS = { writeDataPoint: () => { throw new Error('sin cuota'); } };
    assert.equal((await p.registrar('a', '+524441112222')).status, 200);
    (p.env as any).EVENTOS = undefined;
    assert.equal((await p.registrar('b', '+524441113333')).status, 200);
    assert.equal(p.db.prepare('select count(*) n from clientes where auth_uid is not null').get()!.n, 2);
  } finally { p.cerrar(); }
});

test('#748 el portal recuerda el utm_source en la pestaña y lo manda al registrarse', () => {
  const js = readFileSync(new URL('../public/portal.js', import.meta.url), 'utf8');
  const trozo = js.slice(js.indexOf("const ORIGEN = 'origen-visita';"), js.indexOf('// Catálogo (#649, D7, #1016)'));
  const abrir = (search: string, almacen: unknown) => new Function('location', 'sessionStorage', `${trozo}; return origenVisita;`)({ search }, almacen);
  const guardado = new Map<string, string>();
  const pestana = { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => { guardado.set(k, v); } };
  assert.equal(abrir('', pestana), '');
  assert.equal(abrir('?utm_source=tiktok&utm_medium=paid', pestana), 'tiktok');
  assert.equal(abrir('', pestana), 'tiktok');   // recargó o volvió sin la etiqueta
  assert.equal(abrir('?utm_source=meta', pestana), 'meta');
  const sinAlmacen = { getItem: () => { throw new Error('bloqueado'); }, setItem: () => { throw new Error('bloqueado'); } };
  assert.equal(abrir('?utm_source=tiktok', sinAlmacen), 'tiktok');
  assert.equal(abrir('', sinAlmacen), '');
  assert.match(js, /\(origenVisita \? \{ origen:origenVisita \} : \{\}\)/);
});
