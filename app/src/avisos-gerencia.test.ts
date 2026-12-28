// node --test src/avisos-gerencia.test.ts
// Issue #1291: cada push abre lo suyo, lo informativo se marca «Visto» y gerencia ve los pagos que llegan desde el sitio.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { tienda, DUENO, PRODUCTO, datosTransferencia } from './prueba-d1.ts';
import { LIBRE_ID } from '../public/venta.js';

const ANA = 'ana@revende.mx';
const CAJERO = 'caja@prueba.mx';

/** Gerencia con un dispositivo suscrito; `rutas()` = la ruta que trae cada push que le llegó (RFC 8291 al revés). */
async function montar() {
  const t = tienda();
  t.db.prepare("insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, 'Ana R.', 'revendedora', 1, '', ''), (?, 'Marta', 'cajero', 1, '', '')").run(ANA, CAJERO);
  const llaves = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  t.env.VAPID_JWK = JSON.stringify(await crypto.subtle.exportKey('jwk', llaves.privateKey));
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const uaPublica = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey) as ArrayBuffer);
  t.db.prepare("insert into push_suscripciones (endpoint, correo, p256dh, auth, creado_en) values ('https://push.prueba/dueno', ?, ?, ?, '')")
    .run(DUENO, Buffer.from(uaPublica).toString('base64url'), Buffer.from(auth).toString('base64url'));
  const cifrados: Uint8Array[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => { cifrados.push(init.body as Uint8Array); return new Response('', { status: 201 }); }) as typeof fetch;
  test.after(() => { globalThis.fetch = original; });
  const hkdf = async (sal: Uint8Array, ikm: Uint8Array, info: Uint8Array | string, bits: number) => new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: sal, info: typeof info === 'string' ? new TextEncoder().encode(info) : info },
    await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bits));
  const leer = async (c: Uint8Array) => {
    const asPublica = c.slice(21, 86), sal = c.slice(0, 16);
    const as = await crypto.subtle.importKey('raw', asPublica, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const compartido = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: as } as never, ua.privateKey, 256));
    const ikm = await hkdf(auth, compartido, new Uint8Array(Buffer.concat([Buffer.from('WebPush: info\0'), uaPublica, asPublica])), 256);
    const cek = await crypto.subtle.importKey('raw', await hkdf(sal, ikm, 'Content-Encoding: aes128gcm\0', 128), 'AES-GCM', false, ['decrypt']);
    const plano = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(sal, ikm, 'Content-Encoding: nonce\0', 96) }, cek, c.slice(86)));
    return JSON.parse(new TextDecoder().decode(plano.slice(0, -1))) as { titulo: string; cuerpo: string; ruta?: string };
  };
  const rutas = async () => {
    await new Promise((r) => setTimeout(r, 30));
    await t.esperar();
    return Object.fromEntries((await Promise.all(cifrados.splice(0).map(leer))).map((p) => [p.titulo, p.ruta]));
  };
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  return { ...t, rutas, como };
}
type Mundo = Awaited<ReturnType<typeof montar>>;

let consecutivo = 7000;
function pieza(db: DatabaseSync) {
  const id = crypto.randomUUID();
  db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, estado_analisis, creado_en, actualizado_en)
    values (?, ?, 'Blusa', 20000, 1, 'S40', 'listo', '', '')`).run(id, `ED-${String(++consecutivo).padStart(6, '0')}`);
  return id;
}
/** Apartado de la revendedora, con la sesión de vuelta en gerencia. */
async function apartado(t: Mundo) {
  t.como(ANA);
  const r = await t.pedir('/api/vender/apartar', { id: crypto.randomUUID(), lineas: [{ producto_id: pieza(t.db), cantidad: 1 }], cliente: 'Carla Cliente', telefono: '4441234567', entrega: 'tienda' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  t.como(DUENO);
  return { folio: r.cuerpo.pedido.folio as number, id: r.cuerpo.pedido.id as string };
}
async function reportar(t: Mundo, folio: number, extra: Record<string, unknown> = {}) {
  t.como(ANA);
  const r = await t.pedir(`/api/vender/apartados/${folio}/pago`, { id: crypto.randomUUID(), clave_rastreo: datosTransferencia(0).clave_rastreo, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  t.como(DUENO);
  return r.cuerpo.reporte.id as number;
}
const vender = (t: Mundo, lineas: object[]) => t.pedir('/api/ventas', { id: crypto.randomUUID(), caja: 'Caja 1', forma_pago: 'efectivo', efectivo: 200000, creado_en: new Date().toISOString(), lineas });
const libre = { producto_id: LIBRE_ID, cantidad: 1, precio: 100, descripcion: 'Llavero' };
const leerPagos = async (t: Mundo) => (await t.pedir('/api/avisos/pagos')).cuerpo.pagos as Record<string, any>[];
const porRevisar = async (t: Mundo) => (await t.pedir('/api/avisos')).cuerpo.pagos_por_revisar as Record<string, any>[];

test('cada push abre lo suyo dentro de /avisos', async () => {
  const t = await montar();
  const a = await apartado(t);
  await t.rutas();
  await reportar(t, a.folio);
  assert.deepEqual(await t.rutas(), { 'Pago reportado': `/avisos?ver=P-${a.folio}` });
  assert.equal((await vender(t, [libre])).status, 201);
  assert.deepEqual(await t.rutas(), { 'Venta sin etiqueta': '/avisos?ver=sinetiqueta' });
  t.como('nueva@prueba.mx');
  assert.equal((await t.pedir('/api/solicitudes/acceso', { nombre: 'Rosa', justificacion: 'capturar ropa' })).status, 201);
  assert.deepEqual(await t.rutas(), { 'Solicitud de acceso: Rosa': '/avisos?ver=hacer' });
});

test('«Visto»: el renglón trae su clave, se quita para todos, repetirlo no cambia nada y solo gerencia puede', async () => {
  const t = await montar();
  assert.equal((await vender(t, [libre])).status, 201);
  const enMano = `${crypto.randomUUID()}:${PRODUCTO}`;
  t.db.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en, tienda)
    values (?, ?, 'ED-000001', 'Ventilador', 'hallada_en_caja', 1, 0, 1, ?, ?, 'soledad')`).run(enMano, PRODUCTO, CAJERO, new Date().toISOString());
  const lista = async (ruta: string) => (await t.pedir(ruta)).cuerpo as { clave: string }[];
  const claves = [(await lista('/api/ventas-sin-existencia'))[0].clave, (await lista('/api/ventas-sin-etiqueta'))[0].clave];
  assert.equal(claves[0], `en-mano:${enMano}`);
  assert.match(claves[1], /^sin-etiqueta:\d+$/);

  t.como(CAJERO);
  assert.equal((await t.pedir('/api/avisos/vistos', { claves })).status, 403);
  t.como(DUENO);
  for (const malas of [undefined, [], 'x', ['otra:1'], ['en-mano:'], ['en-mano:a b'], [`en-mano:${'a'.repeat(81)}`], [1], Array(201).fill(claves[0])])
    assert.equal((await t.pedir('/api/avisos/vistos', { claves: malas })).status, 400, String(JSON.stringify(malas)).slice(0, 60));
  assert.equal((await lista('/api/ventas-sin-existencia')).length, 1, 'nada se marcó');
  for (let i = 0; i < 2; i++) assert.deepEqual((await t.pedir('/api/avisos/vistos', { claves })).cuerpo, { ok: true });
  assert.deepEqual(await lista('/api/ventas-sin-existencia'), []);
  assert.deepEqual(await lista('/api/ventas-sin-etiqueta'), []);
  assert.equal((t.db.prepare('select count(*) n from avisos_vistos where visto_por = ?').get(DUENO) as { n: number }).n, 2);
});

test('faltantes: lo que no apareció en pedidos, conteos y traspasos; «Visto» lo quita y solo gerencia lo ve', async () => {
  const t = await montar();
  const hoy = new Date().toISOString();
  const ajuste = (motivo: string, antes: number, despues: number, en = hoy) => {
    const id = crypto.randomUUID();
    t.db.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en, tienda)
      values (?, ?, 'ED-000001', 'Ventilador', ?, 1, ?, ?, ?, ?, 'salk')`).run(id, PRODUCTO, motivo, antes, despues, CAJERO, en);
    return id;
  };
  const noEncontrada = ajuste('no encontrada', 1, 0), robo = ajuste('robo', 2, 1);
  ajuste('correccion', 3, 2); ajuste('hallada_en_caja', 0, 1); ajuste('robo', 2, 1, '2020-01-01T00:00:00.000Z');   // nada de esto es un faltante de ahora
  const traspaso = (estado: string, motivo: string, bulto: string | null = null) => {
    const id = crypto.randomUUID();
    t.db.prepare(`insert into traspasos (id, producto_id, origen, destino, cantidad, estado, motivo, pedido_por, pedido_en, respondida_por, respondida_en, bulto_id)
      values (?, ?, 'salk', 'romero', 1, ?, ?, ?, ?, ?, ?, ?)`).run(id, PRODUCTO, estado, motivo, CAJERO, hoy, CAJERO, hoy, bulto);
    return id;
  };
  const noEncuentro = traspaso('rechazada', 'no_encuentro');
  traspaso('rechazada', 'ya_no_hay'); traspaso('rechazada', 'no_mando');   // se vendió o no la quisieron mandar: no falta
  const lista = async () => (await t.pedir('/api/avisos/faltantes')).cuerpo as Record<string, any>[];
  const primera = await lista();
  assert.deepEqual(primera.map((f) => [f.clave, f.que, f.tienda_nombre, f.destino_nombre]).sort(), [
    [`faltante:${noEncontrada}`, 'no_encontrada', 'Avenida Salk', null], [`faltante:${robo}`, 'robo', 'Avenida Salk', null],
    [`faltante:${noEncuentro}`, 'no_encuentro', 'Avenida Salk', 'Coronel Romero'],
  ].sort());
  assert.ok(primera.every((f) => f.codigo && f.nombre && f.ajustado_en === hoy && f.quien === CAJERO));

  assert.equal((await t.pedir('/api/avisos/vistos', { claves: [`faltante:${robo}`] })).status, 200);
  assert.deepEqual((await lista()).map((f) => f.que).sort(), ['no_encontrada', 'no_encuentro']);
  t.como(CAJERO);
  assert.equal((await t.pedir('/api/avisos/faltantes')).status, 403);
});

test('pagos: transferencias y tarjetas para gerencia; en cola de Banxico todavía no pide revisión; la tienda no ve nada', async () => {
  const t = await montar();
  const a = await apartado(t), b = await apartado(t), c = await apartado(t), d = await apartado(t);
  const llave = `comprobantes/${crypto.randomUUID()}.jpg`;
  t.db.prepare('insert into comprobantes_subidos (comprobante_key, pedido_id, subido_por, subido_en) values (?, ?, ?, ?)').run(llave, a.id, ANA, '');
  const idA = await reportar(t, a.folio, { comprobante_key: llave, monto: 20000 });
  await reportar(t, b.folio);
  t.db.prepare("update pagos_reportados set cep_estado = 'pendiente' where pedido_id = ?").run(b.id);
  const tarjeta = (pedido: string, estado: string, pago: string | null, pagado: number) => t.db.prepare(`insert into pagos_en_linea (pedido_id, clave, clave_corta, correo, esperado, pagado, pago_id, estado, creado_en, actualizado_en)
    values (?, ?, 'ABC', 'x@y.mx', 20000, ?, ?, ?, ?, '')`).run(pedido, `secreta-${pedido}`, pagado, pago, estado, new Date().toISOString());
  tarjeta(c.id, 'por_confirmar', 'MP1', 20000);   // pagado, falta separar la pieza: ya está en «por separar»
  tarjeta(d.id, 'creado', null, 0);   // sin pago: no sale

  const pagos = await leerPagos(t);
  assert.equal(pagos.length, 3);
  const deA = pagos.find((p) => p.folio === a.folio)!;
  assert.deepEqual({ ...deA, reportado_en: '' }, { id: idA, tipo: 'transferencia', estado: 'pendiente', folio: a.folio, cliente: 'Carla Cliente', telefono: '4441234567',
    canal: 'Ana R.', pedido_estado: 'apartado', recoge_en_nombre: deA.recoge_en_nombre, monto: 20000, total: 20000, faltante: 20000, piezas: deA.piezas, clave: deA.clave, banco_emisor: null,
    foto: true, cep_estado: 'no_aplica', motivo: '', reportado_en: '', revisado_en: null, revisado_por: null });
  assert.ok(deA.recoge_en_nombre && deA.clave);
  assert.deepEqual(deA.piezas.map((l: Record<string, unknown>) => [l.nombre, l.cantidad]), [['Blusa', 1]], 'dice qué pieza se está pagando');
  assert.match(deA.piezas[0].codigo, /^ED-\d{6}$/);
  const deC = pagos.find((p) => p.folio === c.folio)!;
  assert.deepEqual([deC.tipo, deC.estado, deC.monto, deC.clave, deC.foto], ['tarjeta', 'pendiente', 20000, null, false]);
  assert.doesNotMatch(JSON.stringify(pagos), /comprobantes\/|secreta-/);
  assert.deepEqual((await porRevisar(t)).map((p) => p.folio), [a.folio]);

  // Separada y sin aplicarse, o con el reembolso fallido: eso sí lo revisa una persona.
  t.db.prepare("update pedido_lineas set separada_en = '2026-01-01' where pedido_id = ?").run(c.id);
  assert.deepEqual((await porRevisar(t)).map((p) => p.folio).sort(), [a.folio, c.folio]);
  t.db.prepare("update pagos_en_linea set estado = 'reembolsado' where pedido_id = ?").run(c.id);
  assert.equal((await leerPagos(t)).find((p) => p.folio === c.folio)!.estado, 'reembolsado');
  t.db.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
    values ('r1', ?, 'MP1', 20000, 'tardio', 'fallido', 'x', '', '')`).run(c.id);
  assert.equal((await porRevisar(t)).find((p) => p.folio === c.folio)!.estado, 'pendiente');

  // Lo revisado de hace más de 90 días ya no sale; lo pendiente sale siempre.
  t.db.prepare("update pagos_reportados set reportado_en = '2020-01-01T00:00:00.000Z'").run();
  t.db.prepare("update pagos_reportados set estado = 'rechazado' where pedido_id = ?").run(b.id);
  assert.deepEqual((await leerPagos(t)).filter((p) => p.tipo === 'transferencia').map((p) => p.folio), [a.folio]);

  t.como(CAJERO);
  assert.equal((await t.pedir('/api/avisos/pagos')).status, 403);
  assert.deepEqual(await porRevisar(t), []);
});

test('el pago reportado de un pedido cancelado o vencido se ve y se puede cerrar', async () => {
  const t = await montar();
  for (const estado of ['cancelado', 'vencido']) {
    const a = await apartado(t);
    await reportar(t, a.folio);
    t.db.prepare('update pedidos set estado = ? where id = ?').run(estado, a.id);
    assert.deepEqual((await porRevisar(t)).map((p) => [p.folio, p.pedido_estado]), [[a.folio, estado]]);
    const r = await t.pedir(`/api/pedidos/${a.folio}/rechazar-pago`, { motivo: 'El pedido ya no está vigente' });
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    assert.deepEqual(await porRevisar(t), []);
    const [visto] = (await leerPagos(t)).filter((p) => p.folio === a.folio);
    assert.deepEqual([visto.estado, visto.revisado_por], ['rechazado', 'Isaac']);
  }
});
