// node --test src/inventario-tiendas.test.ts
// Auditoría de inventario (#1161): etiquetas, captura y conteo con piezas y cuentas fuera de Soledad.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO } from './prueba-d1.ts';

const CAPTURISTA = 'cap@prueba.mx';

function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'Cap', 'capturista', 1, '', '', '')`).run(CAPTURISTA);
  let n = 500;
  /** Una pieza de etiqueta, lista, con `soledad` unidades en Soledad y las de `sucursales` en cada sucursal. */
  const pieza = (soledad: number, sucursales: Record<string, number> = {}, precio = 30000) => {
    const id = crypto.randomUUID();
    t.db.prepare(`insert into productos (id, codigo, nombre, categoria, precio, stock, semana_ingreso, capturado_por, creado_en, actualizado_en, estado_analisis, destino)
      values (?, ?, 'Chamarra', 'ropa', ?, ?, 'S42', ?, ?, ?, 'listo', 'etiqueta')`)
      .run(id, `ED-${String(++n).padStart(6, '0')}`, precio, soledad, CAPTURISTA, new Date().toISOString(), new Date().toISOString());
    for (const [clave, unidades] of Object.entries(sucursales)) {
      t.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, ?, ?, '')").run(id, clave, unidades);
    }
    return id;
  };
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const yo = (correo: string) => (ruta: string, cuerpo?: unknown, metodo = 'POST') => { como(correo); return t.pedir(ruta, cuerpo, metodo); };
  return { ...t, pieza, como, yo };
}

test('INV-01: una pieza que está toda en una sucursal regresa a Imprimir tras un cambio de precio, dice dónde está y se puede reimprimir', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const id = m.pieza(0, { salk: 2 });
  // Su etiqueta ya salió (con el precio de entonces) y luego gerencia la rebajó.
  m.db.prepare(`insert into etiquetas_enviadas (producto_id, etiqueta_en, etiqueta_precio, etiqueta_precio_lista, etiqueta_nombre, etiqueta_talla, etiqueta_origen)
    values (?, '2026-12-01T00:00:00.000Z', 30000, 0, 'Chamarra', '', 'pc')`).run(id);
  m.db.prepare('update productos set precio = 25000 where id = ?').run(id);

  const pendientes = await cap('/api/etiquetas/pendientes', undefined, 'GET');
  assert.equal(pendientes.status, 200);
  const fila = (pendientes.cuerpo as unknown as Array<Record<string, any>>).find((p) => p.id === id);
  assert.ok(fila, 'la pieza con Soledad en 0 y unidades en Salk sale en la lista de reimpresión');
  assert.equal(fila.stock, 0, '`stock` sigue siendo Soledad');
  assert.equal(fila.existencia.total, 2);
  assert.equal(fila.existencia_donde, 'Avenida Salk 2');

  const lista = await cap('/api/borradores?estado=listo', undefined, 'GET');
  assert.equal((lista.cuerpo as unknown as Array<Record<string, any>>).find((p) => p.id === id)?.existencia?.total, 2, '/etiquetas también la ve');

  const preparada = await cap('/api/etiquetas', { ids: [id] });
  assert.equal(preparada.status, 200);
  assert.equal((preparada.cuerpo as unknown as Array<Record<string, any>>)[0].existencia.total, 2, 'la etiquetera topa las copias con el total');

  const reclamo = await cap('/api/etiquetas/enviadas', { ids: [id], reimprimir: true });
  assert.equal(reclamo.status, 200);
  assert.deepEqual(reclamo.cuerpo.reclamadas, [id]);
  assert.equal(reclamo.cuerpo.marcas[id].etiqueta_precio, 25000);

  // Mandada a la PC desde un aparato que no imprime: sale con las copias de la sucursal, no con 0.
  const deuda = await cap('/api/etiquetas/deudas', { crear: [{ id: crypto.randomUUID(), producto_id: id, copias: 5 }] });
  assert.equal(deuda.status, 200);
  assert.equal(deuda.cuerpo.resultados[0].estado, 'creada');
  assert.equal(deuda.cuerpo.resultados[0].copias, 2);
  const debidas = await cap(`/api/etiquetas/deudas?desde=${encodeURIComponent('2000-01-01T00:00:00.000Z')}`, undefined, 'GET');
  assert.equal((debidas.cuerpo as unknown as Array<Record<string, any>>).find((d) => d.producto_id === id)?.copias, 2);

  // Vendida en todas partes: ya no hay etiqueta que reimprimir.
  m.db.prepare('update existencia_tienda set unidades = 0 where producto_id = ?').run(id);
  assert.deepEqual((await cap('/api/etiquetas/enviadas', { ids: [id], reimprimir: true })).cuerpo.reclamadas, []);
  assert.ok(!(await cap('/api/etiquetas/pendientes', undefined, 'GET')).cuerpo.find?.((p: { id: string }) => p.id === id));
});

test('INV-01: una pieza solo en Soledad no cambia: sin texto de dónde está', async () => {
  const m = montar();
  const id = m.pieza(3);
  const pendientes = await m.yo(CAPTURISTA)('/api/etiquetas/pendientes', undefined, 'GET');
  const fila = (pendientes.cuerpo as unknown as Array<Record<string, any>>).find((p) => p.id === id);
  assert.equal(fila?.existencia.total, 3);
  assert.equal(fila?.existencia_donde, '');
  void DUENO;
});

test('INV-01: la etiquetera cuenta la existencia de todas las tiendas: una pieza con Soledad en 0 y un cambio de precio ya no se da por vigente', async () => {
  const { existenciaDe, etiquetaVigente } = await import('../public/etiquetera.js');
  const enSalk = { stock: 0, precio: 25000, precio_lista: 0, nombre: 'Chamarra', talla: '', categoria: 'ropa', existencia: { soledad: 0, sucursales: { salk: 2 }, en_camino: 0, total: 2 } };
  assert.equal(existenciaDe(enSalk), 2);
  assert.equal(existenciaDe({ stock: 4 }), 4, 'sin desglose (respuesta vieja) es `stock`, como antes');
  assert.equal(etiquetaVigente({ precio: 30000, precio_lista: 0, nombre: 'Chamarra', talla: '' }, enSalk), false, 'la etiqueta pegada en Salk dice el precio viejo');
  assert.equal(etiquetaVigente({ precio: 30000, precio_lista: 0, nombre: 'Chamarra', talla: '' }, { ...enSalk, existencia: { ...enSalk.existencia, sucursales: { salk: 0 }, total: 0 } }), true, 'vendida en todas partes: nada que cambiar');
});

test('INV-02: un capturista de sucursal no ve Capturar ni Revisar, y el alta por foto responde 409 con el motivo (no un 403 de sesión)', async () => {
  const m = montar();
  m.db.prepare("update usuarios set tienda = 'salk', editar_inventario = 1 where correo = ?").run(CAPTURISTA);
  const cap = m.yo(CAPTURISTA);
  const yo = await cap('/api/yo', undefined, 'GET');
  assert.deepEqual(yo.cuerpo.modos_inventario, ['buscar', 'imprimir']);
  assert.equal(yo.cuerpo.usuario.editar_inventario, false, 'sin botones de editar existencia que el servidor rechaza');
  const forma = new FormData();
  forma.set('id', crypto.randomUUID()); forma.set('estado_fisico', 'nuevo'); forma.set('foto', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), 'x.jpg');
  m.como(CAPTURISTA);
  const r = await (await import('./worker.ts')).default.fetch!(new Request('https://caja.prueba/api/borradores', { method: 'POST', body: forma }) as never, m.env, m.ctx as never);
  assert.equal(r.status, 409);
  assert.match(((await r.json()) as { error: string }).error, /sucursal no captura/);
  // Una cuenta de Soledad conserva sus cuatro modos.
  m.db.prepare("update usuarios set tienda = '' where correo = ?").run(CAPTURISTA);
  assert.deepEqual((await cap('/api/yo', undefined, 'GET')).cuerpo.modos_inventario, ['capturar', 'buscar', 'revisar', 'imprimir']);
});

test('INV-02: la cola de fotos muestra el 409 de sucursal como rechazo con motivo y sigue con la siguiente foto (no «sesión vencida»)', async () => {
  const { crearSubida } = await import('../public/foto-pendiente.js');
  const cola = new Map([1, 2].map((n) => [`f${n}`, { id: `f${n}`, foto: new Blob([new Uint8Array([n])]), estado_fisico: 'nuevo', creado: n }]));
  const estados: string[] = [];
  let enviadas = 0;
  await crearSubida({ pendientes: async () => [...cola.values()], leer: async (id: string) => cola.get(id), borrar: async (id: string) => { cola.delete(id); },
    enviar: async () => { enviadas += 1; return Response.json({ error: 'Una cuenta de sucursal no captura.' }, { status: 409 }); },
    alEstado: (estado: string, _r: unknown, motivo?: string) => estados.push(`${estado}:${motivo ?? ''}`) }).subir();
  assert.equal(enviadas, 2, 'sigue con la siguiente foto');
  assert.deepEqual(estados.filter((e) => !e.startsWith('subiendo')), ['error:Una cuenta de sucursal no captura.', 'error:Una cuenta de sucursal no captura.']);
});

test('INV-06: gerencia con tienda de sucursal ajusta la existencia de una sucursal, pero no la de Soledad', async () => {
  const m = montar();
  m.db.prepare("update usuarios set tienda = 'salk' where correo = ?").run(DUENO);
  const id = m.pieza(1, { salk: 3 });
  const gerencia = m.yo(DUENO);
  const salk = await gerencia(`/api/piezas/${id}/existencia`, { id: crypto.randomUUID(), fijar_a: 2, esperado: 3, motivo: 'correccion', tienda: 'salk' });
  assert.equal(salk.status, 200, JSON.stringify(salk.cuerpo));
  assert.equal((m.db.prepare("select unidades from existencia_tienda where producto_id = ? and tienda = 'salk'").get(id) as { unidades: number }).unidades, 2);
  const soledad = await gerencia(`/api/piezas/${id}/existencia`, { id: crypto.randomUUID(), fijar_a: 5, esperado: 1, motivo: 'correccion' });
  assert.equal(soledad.status, 403, 'Soledad sigue cerrada a una cuenta de sucursal');
  assert.equal((await gerencia(`/api/piezas/${id}/existencia`, { id: crypto.randomUUID(), fijar_a: 5, esperado: 1, motivo: 'correccion', tienda: 'soledad' })).status, 403);
  // Un capturista de sucursal tampoco ajusta la sucursal (piezas.ts lo reserva a gerencia).
  m.db.prepare("update usuarios set tienda = 'salk' where correo = ?").run(CAPTURISTA);
  assert.equal((await m.yo(CAPTURISTA)(`/api/piezas/${id}/existencia`, { id: crypto.randomUUID(), fijar_a: 1, esperado: 2, motivo: 'correccion', tienda: 'salk' })).status, 403);
});
