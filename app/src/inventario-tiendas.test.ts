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

test('INV-01: una pieza que está toda en una sucursal tras un cambio de precio pasa a la lista de su sucursal, y se puede reimprimir a propósito', async () => {
  const m = montar();
  const cap = m.yo(CAPTURISTA);
  const id = m.pieza(0, { salk: 2 });
  // Su etiqueta ya salió (con el precio de entonces) y luego gerencia la rebajó.
  m.db.prepare(`insert into etiquetas_enviadas (producto_id, etiqueta_en, etiqueta_precio, etiqueta_precio_lista, etiqueta_nombre, etiqueta_talla, etiqueta_origen)
    values (?, '2026-12-01T00:00:00.000Z', 30000, 0, 'Chamarra', '', 'pc')`).run(id);
  m.db.prepare('update productos set precio = 25000 where id = ?').run(id);

  const pendientes = await cap('/api/etiquetas/pendientes', undefined, 'GET');
  assert.equal(pendientes.status, 200);
  // #1260: ya no es de la cola de Soledad; quien la imprime es Salk.
  assert.equal((pendientes.cuerpo as unknown as Array<Record<string, any>>).find((p) => p.id === id), undefined);
  assert.equal(m.db.prepare("select count(*) as n from etiquetas_deuda where producto_id = ? and tienda = 'salk'").get(id)!.n, 1);

  const lista = await cap('/api/borradores?estado=listo', undefined, 'GET');
  const fila = (lista.cuerpo as unknown as Array<Record<string, any>>).find((p) => p.id === id)!;
  assert.deepEqual([fila.stock, fila.existencia.total, fila.existencia_donde], [0, 2, 'Avenida Salk 2']);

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

/** Una pieza de alto valor ($500) con `soledad` en Soledad y `salk` en Avenida Salk. */
const altoValor = (m: ReturnType<typeof montar>, soledad: number, salk: number) => m.pieza(soledad, { salk }, 50000);

test('INV-04: la computadora de Salk cuenta con el PIN de la cajera, solo la existencia de Salk; sin PIN no entra', async () => {
  const m = montar();
  const PC_SALK = 'pcsalk@prueba.mx', ANA = 'ana@prueba.mx', PIN = '482913';
  m.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    (?, 'PC Salk', 'computadora', 1, 'salk', '', ''), (?, 'Ana', 'cajero', 1, 'salk', '', '')`).run(PC_SALK, ANA);
  const id = altoValor(m, 5, 2);
  m.como(DUENO); assert.equal((await m.pedir('/api/cuentas/pin', { correo: ANA, pin: PIN }, 'PUT')).status, 200);
  m.como(PC_SALK);
  const sinPin = await m.pedir('/api/conteo', undefined, 'GET');
  assert.equal(sinPin.status, 401); assert.equal(sinPin.cuerpo.pin, true);
  const token = (await m.pedir('/api/cajeros/entrar', { correo: ANA, pin: PIN })).cuerpo.token as string;
  const lista = await m.pedir('/api/conteo', undefined, 'GET', { 'x-cajero': token });
  assert.equal(lista.status, 200, JSON.stringify(lista.cuerpo));
  assert.deepEqual((lista.cuerpo as unknown as { id: string; stock: number }[]).map((p) => [p.id, p.stock]), [[id, 2]], 'Salk 2, no Soledad 5');
  // ?tienda= no le sirve a quien no es gerencia: sigue contando su tienda.
  const otra = await m.pedir('/api/conteo?tienda=soledad', undefined, 'GET', { 'x-cajero': token });
  assert.equal((otra.cuerpo as unknown as { stock: number }[])[0].stock, 2);
  // Ajustar sigue siendo de gerencia.
  assert.equal((await m.pedir('/api/conteo/ajustes', { id: crypto.randomUUID(), producto_id: id, cantidad: 1, motivo: 'robo', esperado: 2 }, 'POST', { 'x-cajero': token })).status, 403);
});

test('INV-04: gerencia (cuenta de Soledad) cuenta y ajusta los faltantes de una sucursal con ?tienda=; el rastro guarda la tienda', async () => {
  const m = montar();
  const id = altoValor(m, 5, 2);
  const gerencia = m.yo(DUENO);
  assert.equal((await gerencia('/api/conteo?tienda=salk', undefined, 'GET')).cuerpo[0].stock, 2);
  const revision = await gerencia('/api/conteo?tienda=salk', { conteos: [{ producto_id: id, contado: 1 }] });
  assert.deepEqual(revision.cuerpo.faltantes.map((f: { sistema: number; faltan: number }) => [f.sistema, f.faltan]), [[2, 1]]);
  const ajuste = await gerencia('/api/conteo/ajustes?tienda=salk', { id: crypto.randomUUID(), producto_id: id, cantidad: 1, motivo: 'robo', esperado: 2 });
  assert.equal(ajuste.status, 201, JSON.stringify(ajuste.cuerpo));
  assert.equal((m.db.prepare("select unidades from existencia_tienda where producto_id = ? and tienda = 'salk'").get(id) as { unidades: number }).unidades, 1);
  assert.equal((m.db.prepare('select stock from productos where id = ?').get(id) as { stock: number }).stock, 5, 'Soledad no se tocó');
  const rastro = await gerencia('/api/conteo/ajustes', undefined, 'GET');
  assert.equal((rastro.cuerpo as unknown as { tienda: string }[])[0].tienda, 'salk');
  assert.equal((await gerencia('/api/conteo?tienda=narnia', undefined, 'GET')).cuerpo[0].stock, 5, 'una clave que no es tienda: la de la cuenta');
});

test('INV-04: /conteo está en el menú y en «Más» de la caja; la pantalla dice la tienda y no ofrece /admin a la caja', async () => {
  const { readFileSync } = await import('node:fs');
  const { permiso, puede } = await import('./cuentas.ts');
  assert.match(readFileSync('public/index.html', 'utf8'), /href="\/conteo" data-roles="cajero capturista computadora"/);
  assert.match(readFileSync('public/caja.html', 'utf8'), /<a href="\/conteo">Conteo de alto valor<\/a>/);
  const html = readFileSync('public/conteo.html', 'utf8');
  assert.match(html, /<script src="\/cajero.js"><\/script>/);
  assert.match(html, /id="tienda-conteo"/);
  assert.match(html, /<a href="\/admin" id="admin" hidden>/);
  const computadora = { correo: 'pc@x.mx', nombre: '', roles: ['computadora'] as never, activo: true, caja: '' };
  assert.equal(puede(computadora, permiso('/conteo', 'GET')), true);
  assert.equal(puede(computadora, permiso('/api/conteo', 'GET')), true);
  assert.equal(puede(computadora, permiso('/api/conteo/ajustes', 'POST')), false);
});

test('INV-05: «Avisar a gerencia» manda el aviso solo con faltantes y solo cuando se pide', async () => {
  const m = montar();
  const id = altoValor(m, 3, 0);
  m.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('ana@prueba.mx', 'Ana', 'cajero', 1, '', '')`).run();
  const ana = m.yo('ana@prueba.mx');
  // Sin llaves de push en la prueba, `avisados` es 0: la pantalla dice que se avise en persona.
  const conAviso = await ana('/api/conteo', { conteos: [{ producto_id: id, contado: 1 }], avisar: true });
  assert.equal(conAviso.status, 200);
  assert.equal(conAviso.cuerpo.avisados, 0);
  assert.equal(conAviso.cuerpo.faltantes[0].faltan, 2);
  assert.equal((await ana('/api/conteo', { conteos: [{ producto_id: id, contado: 1 }] })).cuerpo.avisados, undefined, 'revisar no avisa');
  assert.equal((await ana('/api/conteo', { conteos: [{ producto_id: id, contado: 3 }], avisar: true })).cuerpo.avisados, undefined, 'sin faltantes no hay aviso');
});

test('INV-05: lo contado se guarda por tienda y día de tienda, y se recupera solo para piezas de la lista', async () => {
  const { llaveConteo, guardarAvance, leerAvance, diaTienda } = await import('../public/conteo-lectura.js');
  const datos = new Map<string, string>();
  const almacen = { get length() { return datos.size; }, key: (i: number) => [...datos.keys()][i] ?? null, getItem: (k: string) => datos.get(k) ?? null,
    setItem: (k: string, v: string) => { datos.set(k, v); }, removeItem: (k: string) => { datos.delete(k); } };
  // 23:30 del 17/12 en la tienda (05:30 UTC del 18) sigue siendo el 17.
  assert.equal(diaTienda(new Date('2026-12-18T05:30:00Z')), '2026-12-17');
  const hoy = new Date('2026-12-18T05:30:00Z');
  const llave = llaveConteo('salk', hoy);
  guardarAvance(almacen, llave, { a: '2', b: '', c: 'x' });
  assert.deepEqual(JSON.parse(datos.get(llave)!), { a: 2 });
  datos.set(llaveConteo('salk', new Date('2026-12-16T12:00:00Z')), '{"a":9}');
  assert.deepEqual(leerAvance(almacen, llave, [{ id: 'a' }, { id: 'b' }]), { a: 2 });
  assert.equal(datos.size, 1, 'el avance de otro día se borra');
  assert.deepEqual(leerAvance(almacen, llaveConteo('soledad', hoy), [{ id: 'a' }]), {}, 'otra tienda no hereda el conteo');
});

test('INV-08: escanear una etiqueta suma 1 a su renglón; un código fuera de la lista no suma', async () => {
  const { sumarLectura, codigoLeido } = await import('../public/conteo-lectura.js');
  const piezas = [{ id: 'a', codigo: 'ED-000006' }, { id: 'b', codigo: 'ED-000123' }];
  assert.equal(codigoLeido('0006'), 'ED-000006');
  assert.equal(codigoLeido(' ed-000123 '), 'ED-000123');
  assert.deepEqual(sumarLectura(piezas, {}, '6'), { id: 'a', contado: 1 });
  assert.deepEqual(sumarLectura(piezas, { b: '2' }, 'ED-000123'), { id: 'b', contado: 3 });
  assert.equal(sumarLectura(piezas, {}, 'ED-999999'), null);
});

test('INV-09: la revisión acepta más de 200 renglones en una sola consulta y explica el tope', async () => {
  const m = montar();
  const ids = Array.from({ length: 201 }, () => altoValor(m, 1, 0));
  const ana = m.yo(DUENO);
  const r = await ana('/api/conteo', { conteos: ids.map((id, i) => ({ producto_id: id, contado: i === 200 ? 0 : 1 })) });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(r.cuerpo.faltantes.map((f: { producto_id: string }) => f.producto_id), [ids[200]]);
  const { MAX_CONTEO } = await import('./conteo.ts');
  const demas = await ana('/api/conteo', { conteos: Array.from({ length: MAX_CONTEO + 1 }, () => ({ producto_id: ids[0], contado: 1 })) });
  assert.equal(demas.status, 400);
  assert.match(demas.cuerpo.error, /más de 1000 piezas/);
});
