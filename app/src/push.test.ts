// node --test src/push.test.ts
// Issue #600: botón «Ayuda» de la caja -> notificación push al dueño (Web Push con VAPID).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO } from './prueba-d1.ts';
import { cifrar, clavePublica, pushADuenos } from './push.ts';
import { AVISOS_WHATSAPP } from './asistente.ts';

const b64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64url'));

test('cifrado aes128gcm: reproduce el ejemplo del RFC 8291 (apéndice A)', async () => {
  const asPublica = b64('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    x: Buffer.from(asPublica.slice(1, 33)).toString('base64url'), y: Buffer.from(asPublica.slice(33)).toString('base64url') };
  const efimera = {
    privateKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', asPublica, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
  };
  const cuerpo = await cifrar('When I grow up, I want to be a watermelon',
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    'BTBZMqHH6r4Tts7J_aSIgg', b64('DGv6ra1nlYgDCS1FRnbzlw'), efimera);
  assert.equal(Buffer.from(cuerpo).toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

async function conPush() {
  const t = tienda();
  const llaves = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', llaves.privateKey) as JsonWebKey;
  t.env.VAPID_JWK = JSON.stringify(jwk);
  const correos: any[] = [];
  t.env.CORREO = { async send(m: any) { correos.push(m); return { messageId: 'x' }; } } as never;
  // El dispositivo: sus llaves como las da PushSubscription.toJSON().
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const keys = {
    p256dh: Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey) as ArrayBuffer).toString('base64url'),
    auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url'),
  };
  const llegadas: { url: string; headers: Headers; largo: number }[] = [];
  let respuesta = 201, textoRespuesta = '';
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    llegadas.push({ url, headers: new Headers(init.headers), largo: (init.body as Uint8Array).length });
    return new Response(textoRespuesta, { status: respuesta });
  }) as typeof fetch;
  test.after(() => { globalThis.fetch = original; });
  return { ...t, jwk, llaves, keys, llegadas, correos, responder: (s: number, texto = '') => { respuesta = s; textoRespuesta = texto; } };
}

test('gerencia activa push: se guarda, recibe una prueba con VAPID válido; la ayuda de caja le llega por push', async () => {
  const t = await conPush();
  const clave = await t.pedir('/api/push/clave', undefined);
  assert.equal(clave.cuerpo.clave, clavePublica(t.jwk));

  const endpoint = 'https://web.push.apple.com/QGuQyavXutnMH';
  const alta = await t.pedir('/api/push/suscripcion', { endpoint, keys: t.keys });
  assert.equal(alta.status, 200);
  assert.equal(alta.cuerpo.prueba, true);
  const prueba = t.llegadas[0];
  assert.equal(prueba.url, endpoint);
  assert.equal(prueba.headers.get('content-encoding'), 'aes128gcm');
  // VAPID: JWT ES256 firmado con la llave del secreto, para el origen del servicio de push.
  const [, jwt, k] = prueba.headers.get('authorization')!.match(/^vapid t=([^,]+), k=(.+)$/)!;
  assert.equal(k, clave.cuerpo.clave);
  const [cab, carga, firma] = jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(carga, 'base64url').toString()).aud, 'https://web.push.apple.com');
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, t.llaves.publicKey, b64(firma), new TextEncoder().encode(`${cab}.${carga}`)));

  // Un cajero pide ayuda: push al dueño, sin correo.
  t.db.prepare("insert into usuarios(correo, nombre, roles, activo, creado_en, actualizado_en) values ('ana@prueba.mx', 'Ana', 'cajero', 1, '', '')").run();
  t.env.DEV_USUARIO = 'ana@prueba.mx';
  const ayuda = await t.pedir('/api/ayuda', { caja: 'Caja 2' });
  assert.deepEqual(ayuda.cuerpo, { ok: true, push: 1, correos: 0, tienda: 'soledad' });
  assert.equal(t.llegadas.length, 2);
  assert.equal(t.correos.length, 0);

  // #800: las cuentas de caja también activan notificaciones (avisos de apartados de su tienda); sin sesión de caja sigue cerrado.
  assert.equal((await t.pedir('/api/push/clave', undefined)).status, 200);
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: 'https://web.push.apple.com/otro', keys: t.keys })).status, 200);
});

test('suscripción vencida (410) se borra y la ayuda cae al correo; datos inválidos se rechazan', async () => {
  const t = await conPush();
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: 'http://x.mx/a', keys: t.keys })).status, 400);
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: 'https://x.mx/a', keys: { ...t.keys, auth: 'corto' } })).status, 400);
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: t.keys })).status, 200);

  t.responder(410);
  const ayuda = await t.pedir('/api/ayuda', { caja: 'no existe' });
  assert.deepEqual(ayuda.cuerpo, { ok: true, push: 0, correos: 1, tienda: 'soledad' });
  assert.equal((t.db.prepare('select count(*) n from push_suscripciones').get() as { n: number }).n, 0);
  assert.equal(t.correos.length, 1);
  assert.equal(t.correos[0].to, DUENO);
  assert.equal(t.correos[0].text, 'Isaac pide ayuda en Soledad.');
});

test('#1104: si el servicio rechaza la prueba (403), la alta dice qué contestó y la fila se conserva', async () => {
  const t = await conPush();
  const endpoint = 'https://web.push.apple.com/rechazada';
  t.responder(403, 'x'.repeat(300));
  const alta = await t.pedir('/api/push/suscripcion', { endpoint, keys: t.keys });
  assert.equal(alta.status, 200);
  assert.equal(alta.cuerpo.ok, true);
  assert.equal(alta.cuerpo.prueba, false);
  assert.equal(alta.cuerpo.estado, 403);
  assert.equal(alta.cuerpo.detalle, 'x'.repeat(200));
  assert.equal((t.db.prepare('select count(*) n from push_suscripciones where endpoint = ?').get(endpoint) as { n: number }).n, 1);
});

test('#1104: `reemplaza` borra la suscripción vieja de la misma cuenta, nunca la de otra', async () => {
  const t = await conPush();
  const hay = (e: string) => (t.db.prepare('select count(*) n from push_suscripciones where endpoint = ?').get(e) as { n: number }).n;
  t.db.prepare("insert into usuarios(correo, nombre, roles, activo, creado_en, actualizado_en) values ('otra@prueba.mx', 'Otra', 'cajero', 1, '', '')").run();
  const vieja = 'https://web.push.apple.com/vieja', ajena = 'https://web.push.apple.com/ajena';
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: vieja, keys: t.keys })).status, 200);
  t.db.prepare("insert into push_suscripciones (endpoint, correo, p256dh, auth, creado_en) values (?, 'otra@prueba.mx', ?, ?, '')").run(ajena, t.keys.p256dh, t.keys.auth);

  // El endpoint de otra cuenta no se toca.
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: 'https://web.push.apple.com/nueva1', reemplaza: ajena, keys: t.keys })).status, 200);
  assert.equal(hay(ajena), 1);
  assert.equal(hay(vieja), 1);

  // El de la misma cuenta sí se reemplaza, y la nueva queda guardada.
  const alta = await t.pedir('/api/push/suscripcion', { endpoint: 'https://web.push.apple.com/nueva2', reemplaza: vieja, keys: t.keys });
  assert.equal(alta.cuerpo.prueba, true);
  assert.equal(hay(vieja), 0);
  assert.equal(hay('https://web.push.apple.com/nueva2'), 1);
});

test('solicitud de acceso (#607): llega por push sin correo; si el dispositivo ya no sirve, correo con el enlace a /avisos', async () => {
  const t = await conPush();
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: 'https://web.push.apple.com/abc', keys: t.keys })).status, 200);
  const antes = t.llegadas.length;   // la prueba de la alta
  t.env.DEV_USUARIO = 'nueva@prueba.mx';
  assert.equal((await t.pedir('/api/solicitudes/acceso', { nombre: 'Rosa', justificacion: 'capturar ropa' })).status, 201);
  await t.esperar();
  assert.equal(t.llegadas.length, antes + 1);
  assert.equal(t.correos.length, 0);

  t.responder(410);
  t.env.DEV_USUARIO = 'otra@prueba.mx';
  assert.equal((await t.pedir('/api/solicitudes/acceso', { nombre: 'Luis', justificacion: 'caja' })).status, 201);
  await t.esperar();
  assert.equal(t.correos.length, 1);
  assert.match(t.correos[0].text, /caja[\s\S]*https:\/\/caja\.prueba\/avisos/);
});

test('aviso de WhatsApp (#1029, #1041): sin tienda, push solo a gerencia con ruta /mensajes; sin dispositivo, correo; sin datos del cliente', async () => {
  const t = await conPush();
  t.env.ASISTENTE_TOKEN = 'token-de-prueba-largo-0123456789';
  const cab = { 'x-asistente-token': t.env.ASISTENTE_TOKEN };
  const avisar = (cuerpo: unknown, h: Record<string, string> = cab) => t.pedir('/api/asistente/aviso', cuerpo, 'POST', h);
  // Una cuenta de gerencia y una de equipo, cada una con un dispositivo.
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: 'https://web.push.apple.com/gerencia', keys: t.keys })).status, 200);
  t.db.prepare("insert into usuarios(correo, nombre, roles, activo, creado_en, actualizado_en) values ('caja@prueba.mx', 'Caja', 'cajero', 1, '', '')").run();
  t.db.prepare("insert into push_suscripciones (endpoint, correo, p256dh, auth, creado_en) values ('https://web.push.apple.com/equipo', 'caja@prueba.mx', ?, ?, '')")
    .run(t.keys.p256dh, t.keys.auth);
  const antes = t.llegadas.length;

  // Sin token o con motivo desconocido, nada sale.
  assert.equal((await avisar({ motivo: 'escalada' }, {})).status, 401);
  assert.equal((await avisar({ motivo: 'otro' })).status, 400);
  assert.equal((await avisar('basura')).status, 400);
  assert.equal(t.llegadas.length, antes);

  // #1041: sin tienda el push es solo para gerencia (el equipo ya no lo recibe) y al tocarlo abre /mensajes (carga 19 bytes mayor: `,"ruta":"/mensajes"`).
  const r = await avisar({ motivo: 'escalada' });
  assert.deepEqual(r.cuerpo, { ok: true, push: 1, correos: 0, caja: false });
  assert.deepEqual(t.llegadas.slice(antes).map((l) => l.url), ['https://web.push.apple.com/gerencia']);
  const conRuta = t.llegadas.at(-1)!.largo, enviadas = t.llegadas.length;
  assert.equal(await pushADuenos(t.env, 'WhatsApp: una persona espera respuesta', AVISOS_WHATSAPP.escalada), 1);
  assert.equal(conRuta - t.llegadas[enviadas].largo, ',"ruta":"/mensajes"'.length);
  assert.equal(t.correos.length, 0);

  // Sin dispositivo que acepte el push: correo a gerencia, con el texto fijo y sin teléfono ni texto del cliente.
  t.responder(410);
  const sin = await avisar({ motivo: 'imagen' });
  assert.deepEqual(sin.cuerpo, { ok: true, push: 0, correos: 1, caja: false });
  assert.equal(t.correos[0].subject, 'WhatsApp: una persona espera respuesta');
  assert.match(t.correos[0].text, /imagen/);
  assert.doesNotMatch(t.correos[0].text, /\d{10}|quiero comprar/);
  // Sin push ni correo que lleguen, honesto: 503 para que el bot reintente.
  t.env.CORREO = undefined;
  assert.equal((await avisar({ motivo: 'escalada' })).status, 503);
});

test('aviso de WhatsApp «baja» (#1045): siempre a gerencia, aunque traiga tienda, con texto fijo y sin datos de la persona', async () => {
  const t = await conPush();
  t.env.ASISTENTE_TOKEN = 'token-de-prueba-largo-0123456789';
  const cab = { 'x-asistente-token': t.env.ASISTENTE_TOKEN };
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: 'https://web.push.apple.com/gerencia', keys: t.keys })).status, 200);
  const antes = t.llegadas.length;
  for (const cuerpo of [{ motivo: 'baja' }, { motivo: 'baja', tienda: 'salk' }]) {
    assert.deepEqual((await t.pedir('/api/asistente/aviso', cuerpo, 'POST', cab)).cuerpo, { ok: true, push: 1, correos: 0, caja: false });
  }
  assert.deepEqual(t.llegadas.slice(antes).map((l) => l.url), ['https://web.push.apple.com/gerencia', 'https://web.push.apple.com/gerencia']);
  assert.doesNotMatch(AVISOS_WHATSAPP.baja, /\d{10}/);
  assert.equal((await t.pedir('/api/asistente/aviso', { motivo: 'baja', telefono: '5215550000001' }, 'POST', cab)).status, 400);
});

/* ---------- #1041: el aviso de WhatsApp sale en /caja y por push de la tienda que la persona eligió ---------- */

/** KV de WhatsApp en memoria: solo lo que usa el aviso (get y put con vencimiento). Sin `list`: el sondeo de la caja no debe listar. */
function kvEnMemoria() {
  const datos = new Map<string, { valor: string; ttl?: number }>();
  return {
    datos,
    async get(k: string) { return datos.get(k)?.valor ?? null; },
    async put(k: string, valor: string, o?: { expirationTtl?: number }) { datos.set(k, { valor, ttl: o?.expirationTtl }); },
  };
}

/** Gerencia y una caja con su dispositivo por tienda; cada dispositivo es un endpoint propio para saber a cuál llegó el push. */
async function conTiendas({ dispositivos = true } = {}) {
  const t = await conPush();
  t.env.ASISTENTE_TOKEN = 'token-de-prueba-largo-0123456789';
  const kv = kvEnMemoria();
  t.env.WHATSAPP_EVENTOS = kv as never;
  assert.equal((await t.pedir('/api/push/suscripcion', { endpoint: 'https://web.push.apple.com/gerencia', keys: t.keys })).status, 200);
  const cajeros: Record<string, string> = {};
  for (const [clave, tienda] of [['soledad', ''], ['romero', 'romero'], ['salk', 'salk']]) {
    cajeros[clave] = `cajero-${clave}@prueba.mx`;
    t.db.prepare("insert into usuarios(correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'Caja', 'cajero', 1, ?, '', '')").run(cajeros[clave], tienda);
    if (dispositivos) t.db.prepare("insert into push_suscripciones (endpoint, correo, p256dh, auth, creado_en) values (?, ?, ?, ?, '')")
      .run(`https://web.push.apple.com/${clave}`, cajeros[clave], t.keys.p256dh, t.keys.auth);
  }
  const cab = { 'x-asistente-token': t.env.ASISTENTE_TOKEN };
  const avisar = (cuerpo: unknown) => t.pedir('/api/asistente/aviso', cuerpo, 'POST', cab);
  const destinos = (desde: number) => t.llegadas.slice(desde).map((l) => l.url.split('/').pop()).sort();
  /** Lo que ve /caja (el número «whatsapp» de /api/avisos) con la sesión de cada cuenta. */
  const veEn = async (correo: string) => {
    t.env.DEV_USUARIO = correo;
    const r = await t.pedir('/api/avisos');
    assert.equal(r.status, 200, correo);
    return r.cuerpo.whatsapp as number;
  };
  return { ...t, kv, cajeros, avisar, destinos, veEn };
}

test('#1041: con tienda elegida el aviso se ve en /caja de esa tienda y solo ahí, y el push va a sus dispositivos, no a gerencia ni a las otras', async () => {
  const t = await conTiendas();
  const antes = t.llegadas.length;
  const r = await t.avisar({ motivo: 'escalada', tienda: 'salk' });
  assert.deepEqual(r.cuerpo, { ok: true, push: 1, correos: 0, caja: true });
  assert.deepEqual(t.destinos(antes), ['salk']);
  // En «Avisos» de /caja: la de Salk lo ve; Soledad y Romero no; gerencia (en su terminal de Soledad) tampoco.
  assert.equal(await t.veEn(t.cajeros.salk), 1);
  assert.equal(await t.veEn(t.cajeros.soledad), 0);
  assert.equal(await t.veEn(t.cajeros.romero), 0);
  assert.equal(await t.veEn(DUENO), 0);
  assert.equal(t.correos.length, 0);
  // Un segundo aviso de la misma tienda suma; una sola clave por tienda con las horas de vencimiento (+30 min, la pausa del bot), sin nada de la persona.
  await t.avisar({ motivo: 'imagen', tienda: 'salk' });
  assert.equal(await t.veEn(t.cajeros.salk), 2);
  assert.deepEqual([...t.kv.datos.keys()], ['aviso-caja:salk']);
  const { valor, ttl } = t.kv.datos.get('aviso-caja:salk')!;
  assert.equal(ttl, 1800);
  const marcas = JSON.parse(valor) as number[];
  assert.equal(marcas.length, 2);
  assert.ok(marcas.every((m) => m > Date.now() + 29 * 60_000 && m <= Date.now() + 30 * 60_000));
});

test('#1041: un aviso vencido ya no cuenta aunque la clave siga existiendo, y al avisar de nuevo se descartan las vencidas', async () => {
  const t = await conTiendas();
  const ahora = Date.now();
  t.kv.datos.set('aviso-caja:salk', { valor: JSON.stringify([ahora - 1000, ahora + 60_000]), ttl: 1800 });
  assert.equal(await t.veEn(t.cajeros.salk), 1);
  t.kv.datos.set('aviso-caja:salk', { valor: JSON.stringify([ahora - 1000]), ttl: 1800 });
  assert.equal(await t.veEn(t.cajeros.salk), 0);
  t.kv.datos.set('aviso-caja:salk', { valor: 'basura' });
  assert.equal(await t.veEn(t.cajeros.salk), 0, 'lo ilegible cuenta como nada');
  t.kv.datos.set('aviso-caja:salk', { valor: JSON.stringify([ahora - 1000, ahora - 5]) });
  await t.avisar({ motivo: 'escalada', tienda: 'salk' });
  assert.equal(JSON.parse(t.kv.datos.get('aviso-caja:salk')!.valor).length, 1);
  assert.equal(await t.veEn(t.cajeros.salk), 1);
});

test('#1041: cada tienda recibe solo lo suyo', async () => {
  const t = await conTiendas();
  for (const tienda of ['soledad', 'romero', 'salk']) {
    t.kv.datos.clear();
    const antes = t.llegadas.length;
    assert.equal((await t.avisar({ motivo: 'escalada', tienda })).status, 200);
    assert.deepEqual(t.destinos(antes), [tienda]);
    for (const otra of ['soledad', 'romero', 'salk']) assert.equal(await t.veEn(t.cajeros[otra]), otra === tienda ? 1 : 0, `${tienda} -> ${otra}`);
  }
});

test('#1041: sin tienda el aviso es solo de gerencia: ningún renglón en /caja ni push a las tiendas', async () => {
  const t = await conTiendas();
  const antes = t.llegadas.length;
  const r = await t.avisar({ motivo: 'escalada' });
  assert.deepEqual(r.cuerpo, { ok: true, push: 1, correos: 0, caja: false });
  assert.deepEqual(t.destinos(antes), ['gerencia']);
  assert.equal(t.kv.datos.size, 0);
  for (const correo of Object.values(t.cajeros)) assert.equal(await t.veEn(correo), 0);
});

test('#1041: el cuerpo es una lista cerrada: tienda fuera de la lista, campos extra o forma rara se rechazan enteros y no mandan nada', async () => {
  const t = await conTiendas();
  const antes = t.llegadas.length;
  for (const cuerpo of [
    { motivo: 'escalada', tienda: 'norte' }, { motivo: 'escalada', tienda: 'SALK' }, { motivo: 'escalada', tienda: '' }, { motivo: 'escalada', tienda: null },
    { motivo: 'escalada', tienda: 3 }, { motivo: 'escalada', tienda: ['salk'] }, { motivo: 'escalada', tienda: 'toString' },
    { motivo: 'escalada', tienda: 'salk', texto: 'hola' }, { motivo: 'imagen', telefono: '5210000000000' }, { motivo: 'escalada', nombre: 'x' },
    { tienda: 'salk' }, { motivo: 'otro', tienda: 'salk' }, ['escalada'], null, 'basura',
  ]) assert.equal((await t.avisar(cuerpo)).status, 400, JSON.stringify(cuerpo));
  assert.equal(t.llegadas.length, antes);
  assert.equal(t.kv.datos.size, 0);
  // Sin token, ni con tienda válida.
  assert.equal((await t.pedir('/api/asistente/aviso', { motivo: 'escalada', tienda: 'salk' }, 'POST', {})).status, 401);
  assert.equal(t.kv.datos.size, 0);
});

test('#1041: con tienda pero sin ningún dispositivo suyo, el renglón de /caja basta; sin caja ni dispositivo cae a gerencia; sin nadie, 503', async () => {
  // Solo el renglón en /caja (nadie de Salk activó notificaciones): llegó a su caja, gerencia no se entera.
  let t = await conTiendas({ dispositivos: false });
  let antes = t.llegadas.length;
  assert.deepEqual((await t.avisar({ motivo: 'escalada', tienda: 'salk' })).cuerpo, { ok: true, push: 0, correos: 0, caja: true });
  assert.equal(t.llegadas.length, antes);
  assert.equal(await t.veEn(t.cajeros.salk), 1);
  // Sin el almacén de WhatsApp (sandbox) ni dispositivos de la tienda: va a gerencia, que sí tiene uno.
  t = await conTiendas({ dispositivos: false });
  t.env.WHATSAPP_EVENTOS = undefined;
  antes = t.llegadas.length;
  assert.deepEqual((await t.avisar({ motivo: 'escalada', tienda: 'salk' })).cuerpo, { ok: true, push: 1, correos: 0, caja: false });
  assert.deepEqual(t.destinos(antes), ['gerencia']);
  assert.equal(await t.veEn(t.cajeros.salk), 0, 'sin almacén, /caja no se rompe');
  // Y si tampoco hay dispositivo de gerencia, el correo de siempre; sin eso, 503 para que el bot reintente.
  t.responder(410);
  assert.deepEqual((await t.avisar({ motivo: 'escalada', tienda: 'salk' })).cuerpo, { ok: true, push: 0, correos: 1, caja: false });
  t.env.CORREO = undefined;
  assert.equal((await t.avisar({ motivo: 'escalada', tienda: 'salk' })).status, 503);
});

test('#1041: un almacén que falla al guardar no rompe el aviso: sale por push; si tampoco hay push, gerencia', async () => {
  const t = await conTiendas();
  t.env.WHATSAPP_EVENTOS = { async put() { throw new Error('KV caído'); }, async get() { throw new Error('KV caído'); } } as never;
  const antes = t.llegadas.length;
  assert.deepEqual((await t.avisar({ motivo: 'escalada', tienda: 'romero' })).cuerpo, { ok: true, push: 1, correos: 0, caja: false });
  assert.deepEqual(t.destinos(antes), ['romero']);
  assert.equal(await t.veEn(t.cajeros.romero), 0, 'leer el renglón con el almacén caído tampoco rompe /api/avisos');
});
