import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.ts';
import { tienda } from './prueba-d1.ts';

// SEG-12 (#1161): en el cron, un paso que falla no se salta los demás y deja su log en JSON con `mensaje`.
test('si procesar recortes falla, la revisión y el ajuste de recortes corren igual', async (t) => {
  const { env, db, ctx, esperar } = tienda();
  db.prepare("insert into config (clave, valor) values ('recortes_activo', '1')").run();
  Object.assign(env, { ANTHROPIC_API_KEY: 'prueba' });
  const base = env.DB;
  const consultas: string[] = [];
  env.DB = { ...base, prepare(sql: string) {
    consultas.push(sql);
    if (sql.includes('productos_recortes_pendientes') || sql.includes('from ml_cuenta')) throw new Error('D1 no disponible');
    return base.prepare(sql);
  } } as D1Database;
  const errores: string[] = [];
  t.mock.method(console, 'error', (texto: string) => { errores.push(String(texto)); });
  await worker.scheduled!({ scheduledTime: Date.now() } as never, env, ctx as never);
  await esperar(); await esperar();
  assert.ok(consultas.some((sql) => sql.includes('productos_recortes_por_revisar')), 'revisarRecortes no corrió');
  assert.ok(consultas.some((sql) => sql.includes('recortes_ajuste_hasta')), 'ajustarRecortesViejos no corrió');
  const mensajes = errores.map((e) => { try { return JSON.parse(e).mensaje; } catch { return null; } });
  assert.ok(mensajes.includes('recortes fallidos'), JSON.stringify(errores));
  assert.ok(mensajes.includes('sincronización de Mercado Libre fallida'), JSON.stringify(errores));
});
