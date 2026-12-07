// node --test src/push.test.ts
// Issue #600: botón «Ayuda» de la caja -> notificación push al dueño (Web Push con VAPID).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO } from './prueba-d1.ts';
import { cifrar, clavePublica } from './push.ts';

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
  let respuesta = 201;
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    llegadas.push({ url, headers: new Headers(init.headers), largo: (init.body as Uint8Array).length });
    return new Response('', { status: respuesta });
  }) as typeof fetch;
  test.after(() => { globalThis.fetch = original; });
  return { ...t, jwk, llaves, keys, llegadas, correos, responder: (s: number) => { respuesta = s; } };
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

test('aviso de WhatsApp (#1029): push a equipo y gerencia, gerencia con ruta /mensajes; sin dispositivo, correo; sin datos del cliente', async () => {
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

  // Llega a los dos dispositivos; el de gerencia lleva además la ruta (carga 19 bytes mayor: `,"ruta":"/mensajes"`).
  const r = await avisar({ motivo: 'escalada', telefono: '5214421234567', texto: 'quiero comprar' });
  assert.deepEqual(r.cuerpo, { ok: true, push: 2, correos: 0 });
  const nuevas = t.llegadas.slice(antes);
  const gerencia = nuevas.find((l) => l.url.endsWith('/gerencia'))!, equipo = nuevas.find((l) => l.url.endsWith('/equipo'))!;
  assert.equal(gerencia.largo - equipo.largo, ',"ruta":"/mensajes"'.length);
  assert.equal(t.correos.length, 0);

  // Sin dispositivo que acepte el push: correo a gerencia, con el texto fijo y sin teléfono ni texto del cliente.
  t.responder(410);
  const sin = await avisar({ motivo: 'imagen', telefono: '5214421234567', texto: 'quiero comprar' });
  assert.deepEqual(sin.cuerpo, { ok: true, push: 0, correos: 1 });
  assert.equal(t.correos[0].subject, 'WhatsApp: una persona espera respuesta');
  assert.match(t.correos[0].text, /imagen/);
  assert.doesNotMatch(t.correos[0].text, /5214421234567|quiero comprar/);
  // Sin push ni correo que lleguen, honesto: 503 para que el bot reintente.
  t.env.CORREO = undefined;
  assert.equal((await avisar({ motivo: 'escalada' })).status, 503);
});
