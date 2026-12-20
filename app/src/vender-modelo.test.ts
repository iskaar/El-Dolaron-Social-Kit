import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda } from './prueba-d1.ts';

// SEG-13 (#1161): el modelo de IA elegido en /cm también llega a «Frase de venta» de /vender.
test('la frase de venta usa MODELO_ANALISIS de /cm y no el de la configuración', async (t) => {
  const m = tienda();
  const id = crypto.randomUUID();
  m.db.prepare(`insert into productos (id, codigo, nombre, categoria, talla, marca, precio, precio_lista, estado_analisis, estado_fisico, stock,
    sin_inventario, destino, foto_key, propietario, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000099', 'Blusa', 'ropa', 'M', 'Target', 20000, 30000, 'listo', 'nuevo', 1, 0, 'etiqueta', ?, 'dolaron', 'S43', ?, ?)`)
    .run(id, `fotos/${id}.jpg`, new Date().toISOString(), new Date().toISOString());
  Object.assign(m.env, { MODELO_ANALISIS: 'claude', ANTHROPIC_API_KEY: 'prueba', GEMINI_API_KEY: 'prueba' });
  m.db.prepare("insert into config (clave, valor) values ('env_MODELO_ANALISIS', 'gemini')").run();
  const errores: string[] = [];
  t.mock.method(console, 'error', (texto: string) => { errores.push(String(texto)); });
  t.mock.method(globalThis, 'fetch', async () => new Response('{"error":{"message":"x"}}', { status: 500 }));
  const r = await m.pedir('/api/vender/descripcion', { id });
  assert.equal(r.status, 200);
  const log = errores.map((e) => { try { return JSON.parse(e); } catch { return {}; } }).find((e) => e.mensaje === 'frase de venta fallida');
  assert.equal(log?.modelo, 'gemini', JSON.stringify(errores));
});
