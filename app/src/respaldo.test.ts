import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import worker from './worker.ts';
import { tienda, PRODUCTO } from './prueba-d1.ts';
import { respaldar, esHoraDeRespaldo, COPIAS } from './respaldo.ts';

const DIA = 86_400_000;
const AHORA = Date.parse('2026-12-28T10:00:00Z');
const DUMP = 'PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE secreto_de_clientes (x);\n';

function almacen() {
  const objetos = new Map<string, string>();
  return {
    objetos,
    async list({ prefix = '' }: { prefix?: string } = {}) {
      return { objects: [...objetos.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })), truncated: false };
    },
    async put(llave: string, cuerpo: ReadableStream) {
      const texto = await new Response(cuerpo).text();
      objetos.set(llave, texto);
      return { size: texto.length };
    },
    async delete(llaves: string | string[]) { for (const k of [llaves].flat()) objetos.delete(k); },
  };
}

function preparar() {
  const t = tienda();
  const respaldos = almacen();
  const correos: string[] = [];
  Object.assign(t.env, {
    RESPALDOS: respaldos, RESPALDO_TOKEN: 'prueba', RESPALDO_CUENTA: 'cuenta', RESPALDO_D1_ID: 'base',
    CORREO: { async send(m: { subject: string }) { correos.push(m.subject); } },
  });
  return { ...t, respaldos, correos };
}

/** La API de export: una respuesta «en curso», luego la liga firmada y luego el archivo. */
function api(t: test.TestContext, dump = DUMP, error?: string) {
  const pedidos: { url: string; cuerpo: any }[] = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.startsWith('https://firmada.prueba')) return new Response(dump);
    pedidos.push({ url, cuerpo: JSON.parse(String(init!.body)) });
    if (error) return Response.json({ success: true, result: { status: 'error', error } });
    return Response.json({ success: true, result: pedidos.length % 2
      ? { at_bookmark: 'b1', status: 'active' }
      : { status: 'complete', result: { signed_url: 'https://firmada.prueba/x.sql' } } });
  });
  return pedidos;
}

const sinEspera = async () => {};
const avisoPuesto = (db: ReturnType<typeof tienda>['db']) => !!db.prepare("select 1 from config where clave = 'respaldo_aviso'").get();

test('guarda el export completo y consulta la marca', async (t) => {
  const { env, respaldos } = preparar();
  const pedidos = api(t);
  assert.equal(await respaldar(env, AHORA, sinEspera), 'hecha');
  assert.deepEqual([...respaldos.objetos], [['d1/el-dolaron-2026-12-28T10-00-00Z.sql', DUMP]]);
  assert.match(pedidos[0].url, /accounts\/cuenta\/d1\/database\/base\/export$/);
  assert.deepEqual(pedidos.map((p) => p.cuerpo.current_bookmark), [undefined, 'b1']);
});

test('es semanal: con una copia reciente no exporta; a la semana sí', async (t) => {
  const { env, respaldos } = preparar();
  const pedidos = api(t);
  await respaldar(env, AHORA, sinEspera);
  assert.equal(await respaldar(env, AHORA + 6 * DIA, sinEspera), 'al-dia');
  assert.equal(pedidos.length, 2);
  assert.equal(await respaldar(env, AHORA + 7 * DIA - 60_000, sinEspera), 'hecha');
  assert.equal(respaldos.objetos.size, 2);
});

test('retención: quedan las 8 más nuevas y lo ajeno no se toca', async (t) => {
  const { env, respaldos } = preparar();
  api(t);
  respaldos.objetos.set('d1/nota.txt', 'ajeno');
  for (let s = 0; s < 11; s++) assert.equal(await respaldar(env, AHORA + s * 7 * DIA, sinEspera), 'hecha');
  const copias = [...respaldos.objetos.keys()].filter((k) => k.endsWith('.sql')).sort();
  assert.equal(copias.length, COPIAS);
  assert.match(copias[0], /2027-01-18/);   // la cuarta semana
  assert.ok(respaldos.objetos.has('d1/nota.txt'));
});

test('un fallo avisa a gerencia una sola vez, no borra copias y la siguiente buena lo limpia', async (t) => {
  const { env, db, respaldos, correos } = preparar();
  for (let s = 1; s <= COPIAS; s++) respaldos.objetos.set(`d1/el-dolaron-2026-10-0${s}T10-00-00Z.sql`, 'x');
  api(t, DUMP, 'fallo del proveedor');
  assert.equal(await respaldar(env, AHORA, sinEspera), 'fallo');
  assert.equal(await respaldar(env, AHORA + DIA, sinEspera), 'fallo');
  assert.equal(correos.length, 1);
  assert.equal(respaldos.objetos.size, COPIAS);
  assert.ok(avisoPuesto(db));
  api(t);
  assert.equal(await respaldar(env, AHORA + 2 * DIA, sinEspera), 'hecha');
  assert.ok(!avisoPuesto(db));
});

test('un export vacío no cuenta como copia', async (t) => {
  const { env, respaldos, correos } = preparar();
  api(t, '');
  assert.equal(await respaldar(env, AHORA, sinEspera), 'fallo');
  assert.equal(respaldos.objetos.size, 0);
  assert.equal(correos.length, 1);
});

test('si el aviso no le llega a nadie, se vuelve a intentar', async (t) => {
  const { env, db } = preparar();
  delete (env as { CORREO?: unknown }).CORREO;
  api(t, DUMP, 'x');
  await respaldar(env, AHORA, sinEspera);
  assert.ok(!avisoPuesto(db));
});

test('sin almacén o sin secretos dice «no configurado» y no llama a nadie', async (t) => {
  const { env, correos } = preparar();
  const pedidos = api(t);
  delete (env as { RESPALDO_TOKEN?: string }).RESPALDO_TOKEN;
  assert.equal(await respaldar(env, AHORA, sinEspera), 'sin-configurar');
  delete (env as { RESPALDOS?: unknown }).RESPALDOS;
  assert.equal(await respaldar(env, AHORA, sinEspera), 'sin-configurar');
  assert.equal(pedidos.length + correos.length, 0);
});

test('si se quita un secreto cuando ya había copias, se avisa', async (t) => {
  const { env, respaldos, correos } = preparar();
  api(t);
  respaldos.objetos.set('d1/el-dolaron-2026-12-01T10-00-00Z.sql', 'x');
  delete (env as { RESPALDO_TOKEN?: string }).RESPALDO_TOKEN;
  assert.equal(await respaldar(env, AHORA, sinEspera), 'fallo');
  assert.equal(correos.length, 1);
});

test('el cron la hace a las 04:00 de la tienda y a ninguna otra hora', async (t) => {
  const { env, ctx, esperar, respaldos } = preparar();
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  // Contesta la liga en la primera consulta: sin la espera real de 5 s.
  t.mock.method(globalThis, 'fetch', async (url: string) => url.startsWith('https://firmada.prueba') ? new Response(DUMP)
    : url.endsWith('/export') ? Response.json({ success: true, result: { signed_url: 'https://firmada.prueba/x' } }) : new Response('', { status: 500 }));
  assert.ok(!esHoraDeRespaldo(AHORA + 15 * 60_000) && !esHoraDeRespaldo(AHORA - 60_000));
  await worker.scheduled!({ scheduledTime: AHORA + 3_600_000 } as never, env, ctx as never);
  await esperar();
  assert.equal(respaldos.objetos.size, 0);
  await worker.scheduled!({ scheduledTime: AHORA } as never, env, ctx as never);
  await esperar();
  assert.equal(respaldos.objetos.size, 1);
});

test('ninguna ruta HTTP lee ni lista el almacén de copias', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { env, enviar, respaldos } = preparar();
  const llave = 'd1/el-dolaron-2026-12-28T10-00-00Z.sql';
  respaldos.objetos.set(llave, DUMP);
  const usos: PropertyKey[] = [];
  Object.assign(env, { HOST_PORTAL: 'portal.prueba', RESPALDOS: new Proxy(respaldos, { get(o, p) { usos.push(p); return Reflect.get(o, p); } }) });
  const cod = encodeURIComponent(llave);
  const rutas = [`/${llave}`, `/respaldos/${llave}`, `/api/respaldos`, `/api/fotos/${cod}`, `/api/fotos/..%2F${cod}`,
    `/foto/${cod}`, `/api/foto/${PRODUCTO}?key=${cod}`, `/api/portal/foto/${cod}`, `/api/gastos/${cod}/comprobante`, `/api/recortes/${cod}`];
  const sinCtx = { waitUntil() {}, passThroughOnException() {} };
  // Como gerencia (el rol con más alcance) y en el host público del portal.
  for (const ruta of rutas) {
    const respuestas = [await enviar(ruta), await worker.fetch!(new Request(`https://portal.prueba${ruta}`) as never, env, sinCtx as never)];
    for (const r of respuestas) assert.ok(!(await r.text()).includes('secreto_de_clientes'), ruta);
  }
  assert.deepEqual(usos, []);
});

test('solo respaldo.ts usa el almacén, y es otro que el de las fotos', () => {
  const fuentes = readdirSync('src').filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  assert.deepEqual(fuentes.filter((f) => /\bRESPALDOS\b/.test(readFileSync(`src/${f}`, 'utf8'))).sort(), ['env.d.ts', 'respaldo.ts']);
  const config = readFileSync('wrangler.jsonc', 'utf8');
  const cubetas = [...config.matchAll(/"bucket_name":\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(cubetas).size, 2);
  assert.equal(config.match(/"RESPALDO_D1_ID":\s*"([^"]+)"/)![1], config.match(/"database_id":\s*"([^"]+)"/)![1]);
});
