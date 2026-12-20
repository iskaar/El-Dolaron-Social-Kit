// node --test src/precio-solo-gerencia.test.ts
// #1061: solo gerencia (rol `dueno`) CAMBIA el precio de una pieza que ya lo tiene, tenga etiqueta o no; el resto lo sugiere con la
// solicitud de precio (#451/#479). Se conserva el precio inicial que pone el sistema al capturar y pasar a D ($0, #733).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO } from './prueba-d1.ts';
import { autorizarPrecio } from './piezas.ts';
import type { Usuario } from './cuentas.ts';

type Tienda = ReturnType<typeof tienda>;
const CAP = 'casilla@prueba.mx';
const como = (t: Tienda, correo: string) => { t.env.DEV_USUARIO = correo; };
function equipo(t: Tienda) {
  t.env.AMBIENTE = 'sandbox';
  t.db.prepare("insert into usuarios (correo, nombre, roles, activo, editar_inventario, creado_en, actualizado_en) values (?, ?, 'capturista', 1, 1, '', '')").run(CAP, CAP);
}
interface Datos { categoria?: string; precio?: number; lista?: number; estado?: string; analisis?: string; revisar?: number; codigo?: string | null; fisico?: string }
/** Pieza sin etiqueta (`codigo` null salvo que se pida) capturada por la cuenta de prueba. */
function pieza(t: Tienda, { categoria = 'hogar', precio = 20000, lista = 40000, analisis = 'listo', revisar = 0, codigo = null, fisico = 'nuevo' }: Datos = {}) {
  const id = crypto.randomUUID(), ahora = new Date().toISOString();
  t.db.prepare(`insert into productos (id, codigo, nombre, marca, categoria, precio, precio_lista, stock, estado_analisis, estado_fisico, destino, capturado_por, semana_ingreso, por_revisar, creado_en, actualizado_en)
    values (?, ?, 'Pieza', '', ?, ?, ?, 1, ?, ?, 'etiqueta', ?, 'S40', ?, ?, ?)`).run(id, codigo, categoria, precio, lista, analisis, fisico, CAP, revisar, ahora, ahora);
  return id;
}
const fila = (t: Tienda, id: string) => t.db.prepare('select precio, estado_fisico, destino, nombre from productos where id = ?').get(id) as { precio: number; estado_fisico: string; destino: string; nombre: string };
const pendientes = (t: Tienda) => t.db.prepare("select producto_id, sentido, precio_actual, precio_sugerido, nota, pedido_por from solicitudes_precio where estado = 'pendiente'").all() as
  { producto_id: string; sentido: string; precio_actual: number; precio_sugerido: number; nota: string; pedido_por: string }[];
const ruta = (id: string) => `/api/borradores/${id}`;
const AVISO = /El precio nuevo se pidió a gerencia/;

test('autorizarPrecio: una pieza lista con precio es de gerencia; pendiente, sin precio o por revisar sigue siendo de captura', () => {
  const u = (roles: string[]) => ({ activo: true, roles } as unknown as Usuario);
  const lista = { codigo: null, estado_analisis: 'listo', precio: 20000 };
  assert.equal(autorizarPrecio(u(['capturista']), lista), false);
  assert.equal(autorizarPrecio(u(['dueno']), lista), true);
  assert.equal(autorizarPrecio(u(['capturista']), { ...lista, precio: 0 }), true);
  assert.equal(autorizarPrecio(u(['capturista']), { ...lista, estado_analisis: 'pendiente' }), true);
  assert.equal(autorizarPrecio(u(['capturista']), { ...lista, por_revisar: 1 }), true);
});

test('capturista cambia el grado de una pieza lista sin etiqueta: el grado se guarda, el precio no se mueve y queda la solicitud', async (t0) => {
  const t = tienda(); t0.after(() => t.db.close()); equipo(t);
  const id = pieza(t);
  como(t, CAP);
  const r = await t.pedir(ruta(id), { estado_fisico: 'danado', nombre: 'Pieza nueva' }, 'PATCH');
  assert.equal(r.status, 200);
  assert.equal(r.cuerpo.solicitud_precio, true); assert.match(r.cuerpo.aviso, AVISO); assert.equal(r.cuerpo.precio, 20000);
  assert.deepEqual({ ...fila(t, id) }, { precio: 20000, estado_fisico: 'danado', destino: 'etiqueta', nombre: 'Pieza nueva' });
  const [s, ...resto] = pendientes(t);
  assert.equal(resto.length, 0);
  assert.equal(s.producto_id, id); assert.equal(s.sentido, 'bajar'); assert.equal(s.precio_actual, 20000);
  assert.ok(s.precio_sugerido > 0 && s.precio_sugerido < 20000); assert.equal(s.pedido_por, CAP);
});

test('capturista pulsa «Recalcular» (PATCH sin precio) en una pieza lista sin etiqueta: precio intacto y solicitud', async (t0) => {
  const t = tienda(); t0.after(() => t.db.close()); equipo(t);
  const id = pieza(t, { precio: 9990 });   // la fórmula da otro precio con la lista de 400
  como(t, CAP);
  const r = await t.pedir(ruta(id), { nombre: 'Pieza', precio_lista: 40000 }, 'PATCH');
  assert.equal(r.status, 200); assert.equal(r.cuerpo.solicitud_precio, true); assert.match(r.cuerpo.aviso, AVISO);
  assert.equal(fila(t, id).precio, 9990);
  assert.equal(pendientes(t).length, 1); assert.equal(pendientes(t)[0].nota, 'Por recálculo');
  // Gerencia sí recalcula directo.
  como(t, DUENO);
  const g = await t.pedir(ruta(id), { nombre: 'Pieza', precio_lista: 40000 }, 'PATCH');
  assert.equal(g.status, 200); assert.equal(g.cuerpo.solicitud_precio, undefined); assert.notEqual(fila(t, id).precio, 9990);
});

test('capturista mueve una pieza lista sin etiqueta a una banda (mismo precio, otro destino): sigue en etiqueta y se pide pasar a banda', async (t0) => {
  const t = tienda(); t0.after(() => t.db.close()); equipo(t);
  const id = pieza(t, { precio: 20000, lista: 0 });
  como(t, CAP);
  const r = await t.pedir(ruta(id), { precio: 20000, destino: 'banda_g119' }, 'PATCH');
  assert.equal(r.status, 200); assert.equal(r.cuerpo.solicitud_precio, true); assert.match(r.cuerpo.aviso, AVISO);
  assert.deepEqual([fila(t, id).precio, fila(t, id).destino], [20000, 'etiqueta']);
  const [s] = pendientes(t);
  assert.deepEqual([s.sentido, s.precio_sugerido, s.nota], ['bajar', 11900, 'Pasar a banda $119']);
  // Gerencia la mueve directo y la solicitud pendiente se cierra.
  como(t, DUENO);
  const g = await t.pedir(ruta(id), { precio: 20000, destino: 'banda_g119' }, 'PATCH');
  assert.equal(g.status, 200); assert.deepEqual([fila(t, id).precio, fila(t, id).destino], [11900, 'banda_g119']);
  assert.equal(pendientes(t).length, 0);
});

test('capturista no mueve una pieza de banda a otra con precio distinto ni escribe precio libre: 403, nada cambia', async (t0) => {
  const t = tienda(); t0.after(() => t.db.close()); equipo(t);
  const id = pieza(t, { precio: 11900, lista: 0 });
  t.db.prepare("update productos set destino = 'banda_g119' where id = ?").run(id);
  como(t, CAP);
  const r = await t.pedir(ruta(id), { precio: 11900, destino: 'banda_g149' }, 'PATCH');
  assert.equal(r.status, 403); assert.match(r.cuerpo.error, /gerencia/);
  assert.deepEqual([fila(t, id).precio, fila(t, id).destino], [11900, 'banda_g119']);
  assert.equal((await t.pedir(ruta(id), { precio: 12345 }, 'PATCH')).status, 403);
  assert.equal(pendientes(t).length, 0);
});

test('capturista cambia el escalón de una prenda lista sin etiqueta: precio intacto y solicitud; gerencia lo cambia directo', async (t0) => {
  const t = tienda(); t0.after(() => t.db.close()); equipo(t);
  const id = pieza(t, { categoria: 'ropa', precio: 15000, lista: 0 });
  como(t, CAP);
  const r = await t.pedir(ruta(id), { precio: 10000 }, 'PATCH');
  assert.equal(r.status, 200); assert.equal(r.cuerpo.solicitud_precio, true); assert.match(r.cuerpo.aviso, AVISO);
  assert.equal(fila(t, id).precio, 15000);
  assert.deepEqual(pendientes(t).map((s) => [s.sentido, s.precio_sugerido]), [['bajar', 10000]]);
  como(t, DUENO);
  const g = await t.pedir(ruta(id), { precio: 10000 }, 'PATCH');
  assert.equal(g.status, 200); assert.equal(fila(t, id).precio, 10000);
});

test('miniatura 24 h: el capturista cambia el grado o el escalón de una pieza lista sin etiqueta y queda solicitud; la D baja a $0 sin pedir', async (t0) => {
  const t = tienda(); t0.after(() => t.db.close()); equipo(t);
  como(t, CAP);
  const prenda = pieza(t, { categoria: 'ropa', precio: 15000, lista: 0 });
  const e = await t.pedir(`/api/borradores/${prenda}/revision`, { precio: 8000 }, 'PATCH');
  assert.equal(e.status, 200); assert.equal(e.cuerpo.solicitud_precio, true); assert.equal(fila(t, prenda).precio, 15000);
  const hogar = pieza(t);
  const g = await t.pedir(`/api/borradores/${hogar}/revision`, { estado_fisico: 'danado' }, 'PATCH');
  assert.equal(g.status, 200); assert.equal(g.cuerpo.solicitud_precio, true);
  assert.deepEqual([fila(t, hogar).precio, fila(t, hogar).estado_fisico], [20000, 'danado']);
  assert.equal(pendientes(t).length, 2);
  const d = pieza(t);
  const caducada = await t.pedir(`/api/borradores/${d}/revision`, { estado_fisico: 'caducado' }, 'PATCH');
  assert.equal(caducada.status, 200); assert.equal(caducada.cuerpo.solicitud_precio, undefined);
  assert.deepEqual([fila(t, d).precio, fila(t, d).estado_fisico], [0, 'caducado']);
  assert.equal(pendientes(t).length, 2);
});

test('pasar a D no pide precio: la merma queda en $0 aunque quien la corrige no sea gerencia', async (t0) => {
  const t = tienda(); t0.after(() => t.db.close()); equipo(t);
  const id = pieza(t);
  como(t, CAP);
  const r = await t.pedir(ruta(id), { estado_fisico: 'caducado' }, 'PATCH');
  assert.equal(r.status, 200); assert.equal(r.cuerpo.solicitud_precio, undefined);
  assert.deepEqual([fila(t, id).precio, fila(t, id).estado_fisico], [0, 'caducado']);
  assert.equal(pendientes(t).length, 0);
});

test('la captura inicial no cambia: pieza pendiente o por revisar toma el precio del sistema y el escalón de ropa sin solicitud', async (t0) => {
  const t = tienda(); t0.after(() => t.db.close()); equipo(t);
  como(t, CAP);
  // Prenda recién subida, aún sin precio: el escalón se elige y entra.
  const nueva = pieza(t, { categoria: 'ropa', precio: 0, lista: 0, analisis: 'pendiente' });
  const r = await t.pedir(ruta(nueva), { nombre: 'Playera', precio: 12000, destino: 'etiqueta' }, 'PATCH');
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo)); assert.equal(r.cuerpo.solicitud_precio, undefined);
  assert.equal(fila(t, nueva).precio, 12000);
  // Pieza por revisar (antes de imprimir, #573): cambiar el grado recalcula con la fórmula, sin solicitud.
  const revisar = pieza(t, { revisar: 1 });
  const g = await t.pedir(ruta(revisar), { estado_fisico: 'danado' }, 'PATCH');
  assert.equal(g.status, 200); assert.equal(g.cuerpo.solicitud_precio, undefined);
  assert.ok(fila(t, revisar).precio > 0 && fila(t, revisar).precio < 20000);
  assert.equal(pendientes(t).length, 0);
  // Un precio escrito sigue siendo solo de gerencia (#969).
  const sinFuente = pieza(t, { precio: 0, lista: 0, analisis: 'error' });
  assert.equal((await t.pedir(ruta(sinFuente), { nombre: 'X', precio: 5000, destino: 'etiqueta' }, 'PATCH')).status, 403);
});

test('gerencia cambia el grado de una pieza lista sin etiqueta y el precio se recalcula directo', async (t0) => {
  const t = tienda(); t0.after(() => t.db.close()); equipo(t);
  const id = pieza(t);
  como(t, DUENO);
  const r = await t.pedir(ruta(id), { estado_fisico: 'danado' }, 'PATCH');
  assert.equal(r.status, 200); assert.equal(r.cuerpo.solicitud_precio, undefined);
  assert.ok(fila(t, id).precio > 0 && fila(t, id).precio < 20000);
  assert.equal(pendientes(t).length, 0);
});

test('pantallas (#1061): quien no es gerencia no ve campo de precio, Recalcular ni cambio de banda de una pieza con precio; la hoja dice que es sugerencia', async () => {
  const { readFileSync } = await import('node:fs');
  const { cuerpoRevision } = await import('../public/inventario-revisar.js');
  const p = { nombre: 'Lámpara', marca: '', talla: '', categoria: 'hogar', estado_fisico: 'nuevo', precio: 24900, precio_lista: 50000, destino: 'etiqueta', stock: 1, codigo: null };
  const campos = { ...p, precio: '10', precio_lista: '20', stock: '1' };
  // Sin etiqueta tampoco: Revisar manda siempre el precio vigente y «Recalcular» es de gerencia.
  assert.equal(cuerpoRevision(p, campos, false).cuerpo.precio, 24900);
  assert.ok(cuerpoRevision(p, campos, false, true).error);
  assert.equal(cuerpoRevision(p, campos, true).cuerpo.precio, 1000);
  const admin = readFileSync('public/admin.html', 'utf8');
  assert.match(admin, /class="solo-dueno"><label>Precio de lista/);
  assert.match(admin, /class="solo-dueno"><label>Precio de venta/);
  assert.match(admin, /class="claro solo-dueno" data-accion="recalcular"/);
  assert.match(admin, /class="solo-dueno"' : ''\}><label>Destino/);
  assert.match(readFileSync('public/inventario-precio.js', 'utf8'), /Esto es una sugerencia: gerencia la aprueba/);
  assert.match(readFileSync('public/inventario-revisar.js', 'utf8'), /if\(dueno\)acciones\.append\(boton\('Recalcular precio'/);
});
