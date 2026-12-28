// node --test src/etiquetas-tienda.test.ts
// #1260: cada sucursal reimprime sus etiquetas cuando cambia un precio, con su propia lista y su propia calibración.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { imprimirUna } from '../public/etiquetas-tienda.js';

const SALK = 'salk@prueba.mx', ROMERO = 'romero@prueba.mx', CAJERA = 'soledad@prueba.mx';

function montar() {
  const t = tienda();
  const cuenta = (correo: string, suc: string) => t.db.prepare(
    `insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, ?, 'cajero', 1, ?, '', '')`).run(correo, correo, suc);
  cuenta(SALK, 'salk'); cuenta(ROMERO, 'romero'); cuenta(CAJERA, 'soledad');
  t.db.prepare(`update productos set estado_analisis = 'listo', destino = 'etiqueta' where id = ?`).run(PRODUCTO);
  const en = (suc: string, n: number) => t.db.prepare(
    `insert or replace into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, ?, ?, '')`).run(PRODUCTO, suc, n);
  const precio = (centavos: number) => t.db.prepare('update productos set precio = ? where id = ?').run(centavos, PRODUCTO);
  const como = async (correo: string, ruta: string, cuerpo?: unknown, metodo = 'POST') => {
    t.env.DEV_USUARIO = correo;
    const r = await t.pedir(ruta, cuerpo, metodo);
    t.env.DEV_USUARIO = DUENO;
    return r;
  };
  const lista = async (correo: string) => (await como(correo, '/api/etiquetas-tienda')).cuerpo.piezas as { id: string; stock: number; precio: number }[];
  return { t, en, precio, como, lista };
}

test('cambiar el precio deja un pendiente por sucursal con existencia; cada una ve solo el suyo y Soledad ninguno', async () => {
  const { t, en, precio, como, lista } = montar();
  try {
    en('salk', 3); en('romero', 1);
    precio(20000);
    precio(19000);   // otro cambio antes de imprimir: sigue siendo un solo pendiente
    assert.deepEqual((await lista(SALK)).map((p) => [p.stock, p.precio]), [[3, 19000]]);
    assert.deepEqual((await lista(ROMERO)).map((p) => p.stock), [1]);
    assert.equal((await como(CAJERA, '/api/etiquetas-tienda')).status, 409);
    const automatica = await como(DUENO, `/api/etiquetas/deudas?desde=${new Date(0).toISOString()}`);
    assert.deepEqual(automatica.cuerpo, []);
    // Una sucursal no alcanza la fila de otra, ni crea deudas.
    const [{ id }] = await lista(ROMERO);
    assert.deepEqual((await como(SALK, '/api/etiquetas-tienda', { ids: [id] })).cuerpo.reclamadas, []);
    assert.deepEqual((await como(DUENO, '/api/etiquetas/deudas', { ids: [id] })).cuerpo.reclamadas, []);
    assert.equal((await como(SALK, '/api/etiquetas-tienda', { crear: [{ id: crypto.randomUUID(), producto_id: PRODUCTO, copias: 1 }] })).status, 400);
    assert.equal((await lista(ROMERO)).length, 1);
  } finally { t.db.close(); }
});

test('una etiqueta se marca impresa una sola vez y «no salió» la regresa', async () => {
  const { t, en, precio, como, lista } = montar();
  try {
    en('salk', 2); precio(20000);
    const [{ id }] = await lista(SALK);
    const api = async (metodo: string, cuerpo: unknown) => {
      const r = await como(SALK, '/api/etiquetas-tienda', cuerpo, metodo);
      assert.equal(r.status, 200);
      return r.cuerpo;
    };
    const recordados: unknown[] = [];
    const deps = { api, recordar: (x: unknown) => recordados.push(x), imprimir: async () => false };
    assert.equal(await imprimirUna(id, deps), 'pendiente');
    assert.equal((await lista(SALK)).length, 1);
    assert.equal(recordados.at(-1), null);
    await assert.rejects(imprimirUna(id, { ...deps, imprimir: async () => { throw new Error('sin papel'); } }), /sin papel/);
    assert.equal((await lista(SALK)).length, 1);
    let salidas = 0;
    const imprime = { ...deps, imprimir: async () => { salidas += 1; return true; } };
    assert.deepEqual([await imprimirUna(id, imprime), await imprimirUna(id, imprime), salidas], ['impresa', 'otra', 1]);
    assert.deepEqual(await lista(SALK), []);
  } finally { t.db.close(); }
});

test('en camino a la sucursal también queda pendiente; aparece al llegar', async () => {
  const { t, en, precio, lista } = montar();
  try {
    t.db.prepare(`insert into bultos (id, folio, origen, destino, estado, creado_por, creado_en) values ('b', 'BU-AAAAA', 'soledad', 'salk', 'abierto', 'x', '')`).run();
    t.db.prepare(`insert into bulto_lineas (id, bulto_id, producto_id, cantidad, creado_por, creado_en) values ('l', 'b', ?, 1, 'x', '')`).run(PRODUCTO);
    t.db.prepare(`update bultos set estado = 'cerrado' where id = 'b'`).run();
    precio(20000);
    assert.deepEqual(await lista(SALK), []);
    en('salk', 1);
    assert.equal((await lista(SALK)).length, 1);
  } finally { t.db.close(); }
});

test('la cola de Soledad no pide reimprimir por precio lo que ya solo está en sucursales', async () => {
  const { t, en, precio, como } = montar();
  try {
    t.db.prepare(`update productos set codigo = 'ED-000001' where id = ?`).run(PRODUCTO);
    assert.deepEqual((await como(DUENO, '/api/etiquetas/enviadas', { ids: [PRODUCTO] })).cuerpo.reclamadas, [PRODUCTO]);
    en('salk', 2); precio(20000);
    const soledad = async () => ((await como(DUENO, '/api/etiquetas/pendientes')).cuerpo as unknown as unknown[]).length;
    assert.equal(await soledad(), 1);   // queda en Soledad: la reimprime
    t.db.prepare('update productos set stock = 0 where id = ?').run(PRODUCTO);
    assert.equal(await soledad(), 0);
  } finally { t.db.close(); }
});

test('cada sucursal guarda su calibración sin mover la de Soledad; la cajera de Soledad no calibra', async () => {
  const { t, como } = montar();
  try {
    await como(DUENO, '/api/calibracion', { corrimiento: 8, modulo: 4 }, 'PUT');
    const leer = async (correo: string) => (await como(correo, '/api/calibracion')).cuerpo;
    assert.deepEqual(await leer(SALK), { etiqueta_corrimiento: '8', etiqueta_modulo: '4' });   // parte de la de Soledad
    assert.deepEqual((await como(SALK, '/api/calibracion', { corrimiento: -16 }, 'PUT')).cuerpo, { corrimiento: -16, modulo: 4 });
    assert.equal((await leer(SALK)).etiqueta_corrimiento, '-16');
    assert.equal((await leer(ROMERO)).etiqueta_corrimiento, '8');
    assert.equal((await leer(DUENO)).etiqueta_corrimiento, '8');
    assert.equal((await como(CAJERA, '/api/calibracion', { corrimiento: 1 }, 'PUT')).status, 403);
    assert.equal((await como(CAJERA, '/calibrar-etiqueta')).status, 302);   // tampoco abre la pantalla
  } finally { t.db.close(); }
});
