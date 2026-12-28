// node --test src/venta-sin-etiqueta.test.ts
// Aviso a gerencia por cada venta con «Sin etiqueta» (#947).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { permiso } from './cuentas.ts';
import { LIBRE_ID } from '../public/venta.js';

const libre = (precio: number, descripcion: string) => ({ producto_id: LIBRE_ID, cantidad: 1, precio, descripcion });
function montar() {
  const correos: { to: string; subject: string; text: string }[] = [];
  const t = tienda();
  (t.env as unknown as { CORREO: unknown }).CORREO = { send: async (m: any) => { correos.push(m); } };
  const vender = (lineas: object[], extra: object = {}) => t.pedir('/api/ventas', { id: crypto.randomUUID(), caja: 'Caja 1', forma_pago: 'efectivo', efectivo: 200000,
    creado_en: new Date().toISOString(), lineas, ...extra });
  const avisos = async () => { await new Promise((r) => setTimeout(r, 20)); return correos.filter((c) => c.subject === 'Venta sin etiqueta'); };
  return { ...t, vender, avisos };
}

test('#947 cada venta con «Sin etiqueta» avisa una vez, sin monto mínimo, con lo que se cobró, su precio y la caja', async () => {
  const t = montar();
  assert.equal((await t.vender([libre(100, 'Llavero')])).status, 201);
  const [uno] = await t.avisos();
  assert.equal(uno.to, DUENO);
  assert.match(uno.text, /\(Caja 1, Soledad\): Llavero \$1\.00\. El precio lo escribió quien cobró\./);
  assert.match(uno.text, /\/avisos\?ver=sinetiqueta$/);
  // Dos renglones en el mismo ticket: un solo aviso con los dos; la pieza normal no aparece.
  assert.equal((await t.vender([libre(60000, 'Bocina'), libre(35050, 'Cable'), { producto_id: PRODUCTO, cantidad: 1 }])).status, 201);
  const todos = await t.avisos();
  assert.equal(todos.length, 2);
  assert.match(todos[1].text, /: Bocina \$600\.00; Cable \$350\.50\./);
  assert.doesNotMatch(todos[1].text, /Ventilador/);
});

test('#947 una venta normal, una rechazada y un reintento no avisan; una cobrada sin red avisa al sincronizar', async () => {
  const t = montar();
  assert.equal((await t.vender([{ producto_id: PRODUCTO, cantidad: 1 }])).status, 201);
  assert.equal((await t.vender([libre(50, 'Muy barata')])).status, 400);
  assert.equal((await t.avisos()).length, 0);
  const id = crypto.randomUUID(), creado_en = new Date().toISOString();
  assert.equal((await t.vender([libre(60000, 'Bocina')], { id, creado_en, sin_red: true })).status, 201);
  assert.equal((await t.vender([libre(60000, 'Bocina')], { id, creado_en, sin_red: true })).status, 200);
  assert.equal((await t.avisos()).length, 1);
});

test('#947 si el aviso falla, la venta queda registrada igual', async () => {
  const t = montar();
  (t.env as unknown as { CORREO: unknown }).CORREO = { send: async () => { throw new Error('correo caído'); } };
  assert.equal((await t.vender([libre(60000, 'Bocina')])).status, 201);
  await t.avisos();
  assert.equal(t.db.prepare('select count(*) n from ventas').get()!.n, 1);
});

test('#947 la lista de /avisos es solo de gerencia, de los últimos 7 días, y dice si se canceló', async () => {
  const t = montar();
  assert.deepEqual(permiso('/api/ventas-sin-etiqueta', 'GET'), []);
  const v = (await t.vender([libre(60000, 'Bocina')])).cuerpo.id;
  await t.vender([libre(20000, 'Vieja')], { creado_en: new Date(Date.now() - 60_000).toISOString() });
  t.db.prepare(`update ventas set creado_en = ? where id <> ?`).run(new Date(Date.now() - 8 * 86_400_000).toISOString(), v);
  const lista = async () => (await t.pedir('/api/ventas-sin-etiqueta', undefined, 'GET')).cuerpo as unknown as Record<string, unknown>[];
  const [f, ...resto] = await lista();
  assert.equal(resto.length, 0);
  assert.deepEqual([f.venta_id, f.nombre, f.precio, f.cantidad, f.caja, f.tienda_nombre, f.cajero, f.cancelada], [v, 'Bocina', 60000, 1, 'Caja 1', 'Soledad', DUENO, false]);
  assert.equal((await t.pedir(`/api/ventas/${v}/cancelar`, { motivo: 'prueba', caja: 'Caja 1' })).status, 200);
  assert.equal((await lista())[0].cancelada, true);
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('ana@prueba.mx', 'Ana', 'cajero', 1, '', '')`).run();
  (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = 'ana@prueba.mx';
  assert.equal((await t.pedir('/api/ventas-sin-etiqueta', undefined, 'GET')).status, 403);
});

test('#947 /avisos trae la sección, informativa: no suma al número de pendientes', () => {
  const html = readFileSync(new URL('../public/avisos.html', import.meta.url), 'utf8');
  for (const id of ['id="sinetiqueta"', 'id="t-sinetiqueta"', 'id="l-sinetiqueta"']) assert.ok(html.includes(id), id);
  assert.match(html, /sinetiqueta: \{ url: '\/api\/ventas-sin-etiqueta',[^}]*detalle: detalleSinEtiqueta \}/);
});
