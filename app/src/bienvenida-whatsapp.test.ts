// node --test src/bienvenida-whatsapp.test.ts
// Bienvenida automática por WhatsApp tras el alta en caja (Issue #1150). Teléfonos y nombres inventados; Meta simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda, DUENO } from './prueba-d1.ts';
import { permiso } from './cuentas.ts';
import { INTENTOS_BIENVENIDA } from './bienvenida-whatsapp.ts';

let telefonos = 4447770000;
const fetchOriginal = globalThis.fetch;

/** Tienda de prueba con Meta simulado: `respuestas` decide qué contesta cada llamada a graph.facebook.com. */
function abrir(config: Record<string, string> = { WHATSAPP_ACCESS_TOKEN: 'token-prueba', WHATSAPP_PHONE_NUMBER_ID: '123,456', WHATSAPP_PLANTILLA_BIENVENIDA: 'bienvenida_socio' }) {
  const t = tienda();
  Object.assign(t.env as any, config);
  const llamadas: { url: string; cuerpo: any; senal: boolean }[] = [];
  let respuesta = (): Response => Response.json({ messages: [{ id: 'wamid.PRUEBA' }] });
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    llamadas.push({ url: String(url), cuerpo: JSON.parse(String(init?.body ?? '{}')), senal: !!init?.signal });
    return respuesta();
  }) as typeof fetch;
  const alta = (extra: Record<string, unknown> = {}) => t.pedir('/api/socios', { id: crypto.randomUUID(), nombre: ' Ana\n María ',
    telefono: String(telefonos++), acepta_bases: true, declara_mayor_edad: true, ...extra });
  const mandar = (id: string) => t.pedir('/api/socios/bienvenida', { id });
  const fila = (id: string) => t.db.prepare('select * from bienvenidas_whatsapp where cliente_id = ?').get(id) as Record<string, any> | undefined;
  return { ...t, llamadas, alta, mandar, fila, contestar: (f: () => Response) => { respuesta = f; } };
}
test.afterEach(() => { globalThis.fetch = fetchOriginal; });

test('sin token, número o plantilla no se ofrece: la casilla no aparece, el alta no guarda consentimiento y el envío responde 503', async () => {
  for (const config of [{}, { WHATSAPP_ACCESS_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1' }, { WHATSAPP_PHONE_NUMBER_ID: '1', WHATSAPP_PLANTILLA_BIENVENIDA: 'p' }]) {
    const t = abrir(config);
    assert.deepEqual((await t.pedir('/api/socios/bienvenida')).cuerpo, { activa: false, simulada: false });
    const alta = await t.alta({ acepta_whatsapp: true });
    assert.equal(alta.status, 201);
    assert.equal(alta.cuerpo.bienvenida, null);
    assert.equal(t.fila(alta.cuerpo.id), undefined);
    assert.equal((await t.mandar(alta.cuerpo.id)).status, 503);
    assert.equal(t.llamadas.length, 0);
    t.db.close();
  }
});

test('con consentimiento sale la plantilla al teléfono registrado con nombre, número, sucursal y botón al grupo; repetir no manda otra', async () => {
  const t = abrir();
  assert.deepEqual((await t.pedir('/api/socios/bienvenida')).cuerpo, { activa: true, simulada: false });
  t.db.prepare(`update usuarios set tienda = 'salk' where correo = ?`).run(DUENO);
  const alta = await t.alta({ acepta_whatsapp: true });
  assert.equal(alta.cuerpo.bienvenida, 'pendiente');
  const r = await t.mandar(alta.cuerpo.id);
  assert.equal(r.status, 201);
  assert.deepEqual(r.cuerpo, { estado: 'enviada' });
  assert.equal(t.llamadas.length, 1);
  const [llamada] = t.llamadas;
  assert.equal(llamada.url, 'https://graph.facebook.com/v26.0/123/messages');   // el primer número de la lista
  assert.ok(llamada.senal, 'con plazo: no se queda esperando a Meta');
  assert.deepEqual(llamada.cuerpo, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: '52' + alta.cuerpo.telefono, type: 'template',
    template: { name: 'bienvenida_socio', language: { code: 'es_MX' }, components: [
      { type: 'body', parameters: [{ type: 'text', text: 'Ana María' }, { type: 'text', text: String(alta.cuerpo.numero) }, { type: 'text', text: 'Avenida Salk' }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'salk/alta' }] },
    ] },
  });
  const guardada = t.fila(alta.cuerpo.id)!;
  assert.equal(guardada.estado, 'enviada');
  assert.equal(guardada.mensaje_id, 'wamid.PRUEBA');
  assert.equal(guardada.tienda, 'salk');
  assert.equal(guardada.autor, DUENO);
  assert.ok(!Object.keys(guardada).some((c) => /telefono|texto|nombre/.test(c)), 'la fila no guarda teléfono, nombre ni texto');
  // Otro clic, una pestaña repetida o el reintento del alta: no sale otro WhatsApp.
  assert.deepEqual((await t.mandar(alta.cuerpo.id)).cuerpo, { estado: 'enviada' });
  const reintentoAlta = await t.pedir('/api/socios', { id: alta.cuerpo.id, nombre: 'Ana', telefono: alta.cuerpo.telefono, acepta_bases: true,
    declara_mayor_edad: true, acepta_whatsapp: true });
  assert.equal(reintentoAlta.cuerpo.bienvenida, 'enviada');
  assert.equal(t.llamadas.length, 1);
  t.db.close();
});

test('sin la casilla no hay consentimiento: el envío responde 404 y no llama a Meta', async () => {
  const t = abrir();
  for (const extra of [{}, { acepta_whatsapp: 'true' }, { acepta_whatsapp: 1 }]) {
    const alta = await t.alta(extra);
    assert.equal(alta.cuerpo.bienvenida, null, JSON.stringify(extra));
    assert.equal((await t.mandar(alta.cuerpo.id)).status, 404);
  }
  assert.equal((await t.mandar('no-es-uuid')).status, 400);
  assert.equal(t.llamadas.length, 0);
  t.db.close();
});

test('el reintento del alta que no traía la casilla la registra si ahora sí la trae', async () => {
  const t = abrir();
  const alta = await t.alta();
  const reintento = await t.pedir('/api/socios', { id: alta.cuerpo.id, nombre: 'Ana', telefono: alta.cuerpo.telefono, acepta_bases: true,
    declara_mayor_edad: true, acepta_whatsapp: true });
  assert.equal(reintento.cuerpo.bienvenida, 'pendiente');
  t.db.close();
});

test('Meta rechaza: queda «fallida» con su código, sin teléfono en el log; a los 3 intentos ya no se intenta', async () => {
  const t = abrir();
  const alta = await t.alta({ acepta_whatsapp: true });
  t.contestar(() => Response.json({ error: { code: 131026, message: 'Message undeliverable' } }, { status: 400 }));
  const errores: string[] = [];
  const consola = console.error;
  console.error = (m: string) => { errores.push(String(m)); };
  try {
    for (let i = 1; i <= INTENTOS_BIENVENIDA; i++) {
      const r = await t.mandar(alta.cuerpo.id);
      assert.equal(r.status, 502);
      assert.equal(r.cuerpo.intentos, i);
      assert.equal(t.fila(alta.cuerpo.id)!.estado, 'fallida');
      assert.equal(t.fila(alta.cuerpo.id)!.error, '131026');
    }
  } finally { console.error = consola; }
  assert.equal((await t.mandar(alta.cuerpo.id)).status, 429);
  assert.equal(t.llamadas.length, INTENTOS_BIENVENIDA);
  assert.ok(errores.every((e) => !e.includes(alta.cuerpo.telefono) && !e.includes('Ana')));
  assert.deepEqual(JSON.parse(errores[0]), { event: 'whatsapp_bienvenida_fallo', status: 400, error: 131026 });
  t.db.close();
});

test('sin red hacia Meta cuenta como fallo y el siguiente intento sí sale', async () => {
  const t = abrir();
  const alta = await t.alta({ acepta_whatsapp: true });
  t.contestar(() => { throw new TypeError('fetch failed'); });
  const consola = console.error;
  console.error = () => {};
  try { assert.equal((await t.mandar(alta.cuerpo.id)).status, 502); } finally { console.error = consola; }
  t.contestar(() => Response.json({ messages: [{ id: 'wamid.2' }] }));
  assert.equal((await t.mandar(alta.cuerpo.id)).status, 201);
  assert.equal(t.fila(alta.cuerpo.id)!.intentos, 2);
  t.db.close();
});

test('solo quien hizo el alta, dentro de 24 h y sin un envío en curso; un envío colgado de más de 2 minutos se puede reintentar', async () => {
  const t = abrir();
  const alta = await t.alta({ acepta_whatsapp: true });
  const id = alta.cuerpo.id;
  t.db.prepare(`update bienvenidas_whatsapp set autor = 'otra@prueba.mx' where cliente_id = ?`).run(id);
  assert.equal((await t.mandar(id)).status, 404);
  t.db.prepare(`update bienvenidas_whatsapp set autor = ? where cliente_id = ?`).run(DUENO, id);

  const hace = (ms: number) => new Date(Date.now() - ms).toISOString();
  t.db.prepare(`update bienvenidas_whatsapp set estado = 'enviando', actualizado_en = ? where cliente_id = ?`).run(hace(30_000), id);
  assert.equal((await t.mandar(id)).status, 409);
  t.db.prepare(`update bienvenidas_whatsapp set actualizado_en = ? where cliente_id = ?`).run(hace(3 * 60_000), id);
  assert.equal((await t.mandar(id)).status, 201);

  const vieja = await t.alta({ acepta_whatsapp: true });
  t.db.prepare(`update bienvenidas_whatsapp set acepta_en = ? where cliente_id = ?`).run(hace(25 * 3_600_000), vieja.cuerpo.id);
  assert.equal((await t.mandar(vieja.cuerpo.id)).status, 409);
  assert.equal(t.llamadas.length, 1);
  t.db.close();
});

test('dos envíos a la vez: solo uno llama a Meta', async () => {
  const t = abrir();
  const alta = await t.alta({ acepta_whatsapp: true });
  const r = await Promise.all([t.mandar(alta.cuerpo.id), t.mandar(alta.cuerpo.id)]);
  const estados = r.map((x) => x.status).sort().join(',');
  assert.ok(['200,201', '201,409'].includes(estados), estados);   // el segundo ve el envío en curso (409) o ya terminado (200)
  assert.equal(t.llamadas.length, 1);
  t.db.close();
});

test('sandbox (simulada): recorre el flujo sin llamar a Meta y devuelve el texto que le llegaría', async () => {
  const t = abrir({ WHATSAPP_BIENVENIDA_SIMULAR: 'si' });
  assert.deepEqual((await t.pedir('/api/socios/bienvenida')).cuerpo, { activa: true, simulada: true });
  t.db.prepare(`update usuarios set tienda = 'romero' where correo = ?`).run(DUENO);
  const alta = await t.alta({ acepta_whatsapp: true });
  const r = await t.mandar(alta.cuerpo.id);
  assert.equal(r.cuerpo.estado, 'simulada');
  assert.match(r.cuerpo.vista, new RegExp(`^Hola Ana María, ya eres socio de Dolarones de El Dolarón\\. Tu número de socio es el ${alta.cuerpo.numero}\\.`));
  assert.match(r.cuerpo.vista, /Nuestro grupo de Coronel Romero 👇\n\[Grupo de WhatsApp\] https:\/\/eldolaron\.com\/g\/romero\/alta$/);
  assert.equal(t.fila(alta.cuerpo.id)!.estado, 'simulada');
  assert.deepEqual((await t.mandar(alta.cuerpo.id)).cuerpo, { estado: 'simulada' });
  assert.equal(t.llamadas.length, 0);
  t.db.close();
});

test('sin la migración 106 el alta sigue y responde sin bienvenida', async () => {
  const t = abrir();
  t.db.exec('drop table bienvenidas_whatsapp');
  const alta = await t.alta({ acepta_whatsapp: true });
  assert.equal(alta.status, 201);
  assert.equal(alta.cuerpo.bienvenida, null);
  t.db.close();
});

test('permisos y configuración: la ruta es de caja; la simulación solo en sandbox', () => {
  assert.deepEqual(permiso('/api/socios/bienvenida', 'POST'), ['cajero', 'computadora']);
  assert.deepEqual(permiso('/api/socios/bienvenida', 'GET'), ['cajero', 'computadora']);
  assert.doesNotMatch(readFileSync('wrangler.jsonc', 'utf8'), /WHATSAPP_BIENVENIDA_SIMULAR/);
  assert.match(readFileSync('wrangler.sandbox.jsonc', 'utf8'), /"WHATSAPP_BIENVENIDA_SIMULAR": "si"/);
});

test('producción: con su wrangler.jsonc y el token (secreto) solo se enciende si ahí se define la plantilla', async () => {
  const prod = readFileSync('wrangler.jsonc', 'utf8');
  const valor = (nombre: string) => prod.match(new RegExp(`"${nombre}"\\s*:\\s*"([^"]*)"`))?.[1];
  const numero = valor('WHATSAPP_PHONE_NUMBER_ID');
  assert.ok(numero, 'producción tiene número de WhatsApp: la plantilla es lo único que apaga la bienvenida');
  const plantillaProd = valor('WHATSAPP_PLANTILLA_BIENVENIDA');
  const config: Record<string, string> = { WHATSAPP_ACCESS_TOKEN: 'token-prueba', WHATSAPP_PHONE_NUMBER_ID: numero };
  if (plantillaProd !== undefined) config.WHATSAPP_PLANTILLA_BIENVENIDA = plantillaProd;
  const t = abrir(config);
  const encendida = !!plantillaProd?.trim();
  assert.deepEqual((await t.pedir('/api/socios/bienvenida')).cuerpo, { activa: encendida, simulada: false });
  if (!encendida) {
    const alta = await t.alta({ acepta_whatsapp: true });
    assert.equal(alta.status, 201);
    assert.equal(alta.cuerpo.bienvenida, null);
    assert.equal(t.fila(alta.cuerpo.id), undefined);
    assert.equal((await t.mandar(alta.cuerpo.id)).status, 503);
    assert.equal(t.llamadas.length, 0);
  }
  t.db.close();
});

test('pantalla del alta: casilla oculta hasta que el servidor la ofrece, consentimiento en el alta y envío automático con respaldo', () => {
  const socios = readFileSync(new URL('../public/socios.html', import.meta.url), 'utf8');
  assert.match(socios, /<label class="opcion" id="fila-whatsapp" hidden>/);
  assert.match(socios, /<link rel="stylesheet" href="\/sistema\.css">/);   // la hoja común es la que oculta [hidden]
  assert.match(readFileSync(new URL('../public/sistema.css', import.meta.url), 'utf8'), /\[hidden\] \{ display: none !important; \}/);
  assert.match(socios, /acepta_whatsapp: !\$\('fila-whatsapp'\)\.hidden && \$\('acepta-whatsapp'\)\.checked/);
  assert.match(socios, /else if \(socio\.bienvenida\) mandarBienvenida\(\);/);
  assert.match(socios, /<a id="listo-wa" class="btn btn-wa-solid"[^>]*>Mandar por WhatsApp<\/a>/);   // el respaldo manual sigue
  assert.doesNotMatch(socios, /cliente_id/);
});
