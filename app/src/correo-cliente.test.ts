// node --test src/correo-cliente.test.ts
// Correo a clientes (#1118): mismo remitente que los avisos al dueño; un fallo nunca deja el correo en el log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda } from './prueba-d1.ts';
import { correoACliente } from './correo-cliente.ts';

test('correoACliente: manda con remitente de avisos; false sin binding o con correo inválido', async () => {
  const enviados: any[] = [];
  const env = { CORREO: { send: async (m: any) => { enviados.push(m); } } } as unknown as Env;
  assert.equal(await correoACliente(env, 'ana@ejemplo.mx', 'Hola', 'Texto'), true);
  assert.deepEqual(enviados[0], { from: { email: 'avisos@eldolaron.com', name: 'El Dolarón' }, to: 'ana@ejemplo.mx', subject: 'Hola', text: 'Texto' });
  assert.equal(await correoACliente({} as Env, 'ana@ejemplo.mx', 'Hola', 'Texto'), false);
  assert.equal(await correoACliente(env, 'no-es-correo', 'Hola', 'Texto'), false);
  assert.equal(await correoACliente(env, `${'a'.repeat(250)}@ejemplo.mx`, 'Hola', 'Texto'), false);   // más de 254
  assert.equal(enviados.length, 1);
});

test('correoACliente: [Sandbox] en el asunto; si el envío falla da false y el log no lleva el correo', async () => {
  const enviados: any[] = [];
  const sandbox = { AMBIENTE: 'sandbox', CORREO: { send: async (m: any) => { enviados.push(m); } } } as unknown as Env;
  assert.equal(await correoACliente(sandbox, 'ana@ejemplo.mx', 'Hola', 'Texto'), true);
  assert.equal(enviados[0].subject, '[Sandbox] Hola');

  const roto = { CORREO: { send: async () => { throw Object.assign(new Error('rechazado ana@ejemplo.mx'), { code: 'E_X' }); } } } as unknown as Env;
  const registros: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { registros.push(args.join(' ')); };
  try { assert.equal(await correoACliente(roto, 'ana@ejemplo.mx', 'Hola', 'Texto'), false); } finally { console.error = original; }
  assert.equal(registros.length, 1);
  assert.match(registros[0], /correo a cliente fallido/);
  assert.doesNotMatch(registros[0], /ana@ejemplo\.mx/);
});

test('POST /api/correo/prueba: 403 para quien no es dueño; el dueño manda y recibe {enviado}', async () => {
  const t = tienda();
  const enviados: any[] = [];
  (t.env as any).CORREO = { send: async (m: any) => { enviados.push(m); } };
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('ana@prueba.mx', 'Ana', 'cajero', 1, '', '')`).run();
  const como = (correo: string) => { (t.env as any).DEV_USUARIO = correo; };

  como('ana@prueba.mx');
  assert.equal((await t.pedir('/api/correo/prueba', { para: 'cliente@ejemplo.mx' })).status, 403);
  assert.equal(enviados.length, 0);

  como('dueno@prueba.mx');
  const ok = await t.pedir('/api/correo/prueba', { para: 'cliente@ejemplo.mx' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.cuerpo, { enviado: true });
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].to, 'cliente@ejemplo.mx');

  assert.deepEqual((await t.pedir('/api/correo/prueba', { para: 'no-es-correo' })).cuerpo, { enviado: false });
  assert.equal(enviados.length, 1);
});
