// node --test src/mayoreo.test.ts
// Cajas de mayoreo (#1134): gerencia ofrece un bulto cerrado; el sitio enseña su manifiesto y deja de enseñarlo en cuanto no está completo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { catalogoPublico } from './catalogo.ts';
import { precioDeCaja } from './mayoreo.ts';

const CAPTURISTA = 'cap@prueba.mx';
const PIEZA2 = 'b2222222-2222-4222-8222-222222222222';

async function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'Cap', 'capturista', 1, '', '', '')`).run(CAPTURISTA);
  t.db.prepare(`insert into productos (id, codigo, nombre, marca, precio, precio_lista, estado_fisico, estado_analisis, foto_key, stock, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000002', 'Lámpara', 'Threshold', 15001, 40000, 'danado', 'listo', 'fotos/2.jpg', 3, 'S40', '', '')`).run(PIEZA2);
  t.db.prepare('update productos set precio = 10000, precio_lista = 0 where id = ?').run(PRODUCTO);
  const como = (correo: string) => (ruta: string, cuerpo?: unknown, metodo = 'POST') => {
    (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo;
    return t.pedir(ruta, cuerpo, metodo);
  };
  const dueno = como(DUENO), cap = como(CAPTURISTA);
  const folio = (await cap('/api/bultos', { id: crypto.randomUUID(), destino: 'salk' })).cuerpo.folio as string;
  for (const codigo of ['ED-000001', 'ED-000001', 'ED-000002']) assert.equal((await cap(`/api/bultos/${folio}/piezas`, { id: crypto.randomUUID(), codigo })).status, 201);
  const publico = async (ruta: string) => (await catalogoPublico(new Request(`https://dolarones.eldolaron.com${ruta}`), t.env, new URL(`https://dolarones.eldolaron.com${ruta}`)))!;
  const cajas = async () => ((await (await publico('/api/catalogo/cajas')).json()) as { cajas: any[] }).cajas;
  const cerrar = () => cap(`/api/bultos/${folio}/cerrar`, {});
  return { ...t, dueno, cap, folio, publico, cajas, cerrar };
}

test('precioDeCaja redondea como el descuento de la caja registradora: el descuento se trunca al centavo', () => {
  assert.equal(precioDeCaja(35001, 25), 35001 - 8750);
  assert.equal(precioDeCaja(1, 1), 1, 'un descuento menor a un centavo no baja el precio');
});

test('ofrecer: solo gerencia, solo un bulto cerrado y solo de 1 a 50 %', async () => {
  const m = await montar();
  assert.equal((await m.dueno(`/api/bultos/${m.folio}/ofrecer`, { descuento: 25 })).status, 409, 'abierto: el manifiesto todavía cambia');
  await m.cerrar();
  assert.equal((await m.cap(`/api/bultos/${m.folio}/ofrecer`, { descuento: 25 })).status, 403);
  for (const descuento of [0, 51, 12.5, '25', null, undefined]) assert.equal((await m.dueno(`/api/bultos/${m.folio}/ofrecer`, { descuento })).status, 400, String(descuento));
  assert.deepEqual(await m.cajas(), []);
  const r = await m.dueno(`/api/bultos/${m.folio}/ofrecer`, { descuento: 25 });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(r.cuerpo.oferta, { descuento: 25, precio: 26251, completa: true });
});

test('no se ofrece una caja con piezas caducadas, sin nombre o sin precio, y el rechazo dice cuáles', async () => {
  for (const cambio of ["estado_fisico = 'caducado'", 'precio = 0', "nombre = ' '"]) {
    const m = await montar();
    await m.cerrar();
    m.db.prepare(`update productos set ${cambio} where id = ?`).run(PIEZA2);
    const r = await m.dueno(`/api/bultos/${m.folio}/ofrecer`, { descuento: 25 });
    assert.equal(r.status, 409, cambio);
    assert.match(r.cuerpo.error, /ED-000002/);
    assert.deepEqual(await m.cajas(), []);
  }
});

test('el público ve el manifiesto completo, con el daño declarado y sin datos internos', async () => {
  const m = await montar();
  await m.cerrar();
  await m.dueno(`/api/bultos/${m.folio}/ofrecer`, { descuento: 25 });
  const [caja, ...mas] = await m.cajas();
  assert.equal(mas.length, 0);
  const { manifiesto, ...resumen } = caja;
  assert.deepEqual(resumen, { folio: m.folio, tienda: 'Avenida Salk', piezas: 3, descuento: 25, precio_lista: 60000, precio_tienda: 35001, precio: 26251 });
  assert.deepEqual(manifiesto.map((p: any) => [p.codigo, p.cantidad, p.precio, p.precio_lista, p.condicion]),
    [['ED-000002', 1, 15001, 40000, 'Con daño'], ['ED-000001', 2, 10000, 0, null]]);
  assert.equal(manifiesto[0].foto, 'https://dolarones.eldolaron.com/api/catalogo/foto/ED-000002');
  const texto = JSON.stringify(caja);
  for (const privado of [DUENO, CAPTURISTA, PRODUCTO, PIEZA2, 'stock', 'fotos/2.jpg']) assert.ok(!texto.includes(privado), privado);
});

test('la foto de una pieza en una caja ofrecida se sirve aunque no quede existencia suelta; al quitar la oferta, ya no', async () => {
  const m = await montar();
  await m.cerrar();
  m.db.prepare('update productos set stock = 0 where id = ?').run(PIEZA2);
  (m.env as any).FOTOS = { get: async (llave: string) => llave === 'fotos/2.jpg' ? { body: 'x', httpMetadata: {} } : null };
  const foto = async () => (await m.publico('/api/catalogo/foto/ED-000002')).status;
  assert.equal(await foto(), 404);
  await m.dueno(`/api/bultos/${m.folio}/ofrecer`, { descuento: 25 });
  assert.equal(await foto(), 200);
  await m.dueno(`/api/bultos/${m.folio}/retirar-oferta`, {});
  assert.equal(await foto(), 404);
});

test('cambiar, quitar y volver a ofrecer deja una sola oferta', async () => {
  const m = await montar();
  await m.cerrar();
  const ofrecer = (descuento: number) => m.dueno(`/api/bultos/${m.folio}/ofrecer`, { descuento });
  await ofrecer(25); await ofrecer(30);
  assert.deepEqual((await m.cajas()).map((c) => c.descuento), [30]);
  const quitada = await m.dueno(`/api/bultos/${m.folio}/retirar-oferta`, {});
  assert.equal(quitada.cuerpo.oferta, null);
  assert.deepEqual(await m.cajas(), []);
  await ofrecer(20);
  assert.deepEqual((await m.cajas()).map((c) => c.descuento), [20]);
});

test('en cuanto se recibe una pieza, o el bulto completo, la caja se oculta sola', async () => {
  const m = await montar();
  await m.cerrar();
  await m.dueno(`/api/bultos/${m.folio}/ofrecer`, { descuento: 25 });
  m.db.prepare("update usuarios set tienda = 'salk' where correo = ?").run(DUENO);
  const r = await m.dueno('/api/bultos/recibir-pieza', { id: crypto.randomUUID(), codigo: 'ED-000002', folio: m.folio });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual(await m.cajas(), []);
  assert.equal(r.cuerpo.oferta.completa, false, 'la pantalla del personal dice por qué ya no sale');
  const completo = await m.dueno('/api/bultos/recibir', { folio: m.folio });
  assert.equal(completo.cuerpo.estado, 'recibido', JSON.stringify(completo.cuerpo));
  assert.equal(completo.cuerpo.oferta, null);
  assert.deepEqual(await m.cajas(), []);
  assert.equal((await m.dueno(`/api/bultos/${m.folio}/ofrecer`, { descuento: 25 })).status, 409);
});
