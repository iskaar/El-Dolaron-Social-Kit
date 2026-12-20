// node --test src/entrenamiento.test.ts
// #1075: perfil «Entrenamiento». Una cuenta capturista + entrenamiento solo abre /inventario → Capturar; lo que captura nace por aprobar y
// ninguna etiqueta sale (reclamo manual ni cola automática) hasta que gerencia lo apruebe; la suma (+N) aplica la existencia con su rastro y
// su etiqueta queda retenida; solo gerencia lista, aprueba y deshace.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import worker from './worker.ts';
import { tienda, DUENO } from './prueba-d1.ts';
import { permitidaParaEntrenamiento, esEntrenamiento, type Usuario } from './cuentas.ts';
import { formularioPendiente, registroFoto } from '../public/foto-pendiente.js';
import { noImprime, forzarNoImprime } from '../public/etiquetera.js';

const ENT = 'ent@prueba.mx', CAP = 'cap@prueba.mx';
const UPC = '0191907910414';
type Tienda = ReturnType<typeof tienda>;
const como = (t: Tienda, correo: string) => { t.env.DEV_USUARIO = correo; };
function montar() {
  const t = tienda();
  t.db.prepare("insert into manifiesto(upc,descripcion,nombre,precio_usd,tcin,actualizado_en) values('191907910414','Lámpara','Lámpara',1000,'','')").run();
  t.db.prepare("insert or replace into config(clave,valor) values('tipo_cambio','2000'),('pct_otros','50')").run();
  t.db.prepare("insert into usuarios(correo,nombre,roles,activo,editar_inventario,creado_en,actualizado_en) values(?, 'Entrena', 'capturista,entrenamiento', 1, 0, '', '')").run(ENT);
  t.db.prepare("insert into usuarios(correo,nombre,roles,activo,editar_inventario,creado_en,actualizado_en) values(?, 'Cap', 'capturista', 1, 1, '', '')").run(CAP);
  Object.assign(t.env, { BUSQUEDAS: { send: async () => {} }, ASSETS: { fetch: async () => new Response('pantalla') } });
  const fila = (id: string) => t.db.prepare('select id, codigo, stock, por_revisar, por_aprobar, estado_analisis, capturado_por, foto_key from productos where id = ?').get(id) as any;
  const deudas = () => t.db.prepare('select id, producto_id, copias, por_aprobar, reclamada_en, reimpresion from etiquetas_deuda order by creado_en, id').all() as any[];
  const ajustes = () => t.db.prepare('select id, producto_id, motivo, cantidad, antes, despues, ajustado_por from conteo_ajustes order by ajustado_en, id').all() as any[];
  const foto = (id = crypto.randomUUID(), extra: Record<string, unknown> = {}) => {
    const f = formularioPendiente(registroFoto(new Blob(['foto'], { type: 'image/jpeg' }), { id, cantidad: 2, estado_fisico: 'nuevo', ...extra }));
    return worker.fetch!(new Request('https://caja.prueba/api/borradores', { method: 'POST', body: f }) as never, t.env, t.ctx as never)
      .then(async (r) => ({ id, status: r.status, cuerpo: await r.json() as any }));
  };
  /** Pieza lista con etiqueta (código ED-); `impresa` deja su marca en etiquetas_enviadas como si ya hubiera salido. */
  const pieza = (o: { aprobar?: number; revisar?: number; impresa?: boolean; stock?: number; capturo?: string; upc?: string | null } = {}) => {
    const id = crypto.randomUUID(), ahora = new Date().toISOString();
    const n = (t.db.prepare('select count(*) as n from productos').get() as { n: number }).n + 1;
    t.db.prepare(`insert into productos (id, codigo, nombre, precio, precio_lista, stock, estado_analisis, estado_fisico, destino, capturado_por, semana_ingreso, por_revisar, por_aprobar, creado_en, actualizado_en, upc)
      values (?, ?, 'Pieza', 5000, 10000, ?, 'listo', 'nuevo', 'etiqueta', ?, 'S40', ?, ?, ?, ?, ?)`)
      .run(id, `ED-9${String(n).padStart(5, '0')}`, o.stock ?? 3, o.capturo ?? ENT, o.revisar ?? 0, o.aprobar ?? 0, ahora, ahora, o.upc ?? null);
    if (o.impresa) t.db.prepare(`insert into etiquetas_enviadas (producto_id, etiqueta_en, etiqueta_precio, etiqueta_precio_lista, etiqueta_nombre, etiqueta_talla, etiqueta_origen)
      values (?, ?, 5000, 10000, 'Pieza', '', 'pc')`).run(id, '2020-01-01T00:00:00.000Z');
    return id;
  };
  return { ...t, fila, deudas, ajustes, foto, pieza };
}
const uuid = () => crypto.randomUUID();
const reclamar = async (t: Tienda, ids: string[]) => (await t.pedir('/api/etiquetas/enviadas', { ids })).cuerpo.reclamadas as string[];
const DESDE = '2020-01-01T00:00:00.000Z';

test('cuentas: entrenamiento se guarda sobre capturista, FEP no entra y /api/yo solo ofrece Capturar', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  como(t, DUENO);
  const g = await t.pedir('/api/cuentas', { correo: 'nuevo@prueba.mx', nombre: 'Nuevo', roles: ['entrenamiento'] }, 'PUT');
  assert.equal(g.status, 200); assert.deepEqual(g.cuerpo.roles, ['entrenamiento', 'capturista']);
  const fep = await t.pedir('/api/cuentas', { correo: 'fep@prueba.mx', nombre: 'Fep', roles: ['entrenamiento', 'finanzas'] }, 'PUT');
  assert.equal(fep.status, 400);
  como(t, ENT);
  const yo = (await t.pedir('/api/yo')).cuerpo;
  assert.deepEqual(yo.modos_inventario, ['capturar']); assert.equal(yo.entrenamiento, true);
  como(t, CAP);
  const normal = (await t.pedir('/api/yo')).cuerpo;
  assert.deepEqual(normal.modos_inventario, ['capturar', 'buscar', 'revisar', 'imprimir']); assert.equal(normal.entrenamiento, false);
  // Con gerencia no tiene efecto: gerencia gana.
  t.db.prepare("update usuarios set roles = 'dueno,entrenamiento' where correo = ?").run(CAP);
  como(t, CAP);
  const dueno = (await t.pedir('/api/yo')).cuerpo;
  assert.equal(dueno.entrenamiento, false); assert.equal(dueno.modos_inventario.length, 4);
  assert.equal((await t.pedir('/api/reportes')).status !== 403, true);
});

test('lista cerrada (unidad): lo de Capturar sí; Buscar, Revisar, Imprimir, caja, reportes y cuentas no', () => {
  const id = uuid();
  const si: [string, string][] = [
    ['GET', '/inventario'], ['GET', '/inventario.html'], ['GET', '/camara-remota'], ['GET', '/inventario.js'], ['GET', '/camara-remota.js'], ['GET', '/sin-acceso'], ['GET', '/api/yo'],
    ['POST', '/api/errores'], ['GET', '/api/piezas/resolver'], ['GET', '/api/piezas'], ['GET', `/api/piezas/${id}`], ['POST', `/api/piezas/${id}/existencia`],
    ['POST', '/api/borradores'], ['POST', '/api/borradores/upc'], ['POST', '/api/borradores/upc/buscar'], ['GET', `/api/borradores/upc/${id}`], ['GET', '/api/borradores'],
    ['PATCH', `/api/borradores/${id}/existencia`], ['PATCH', `/api/borradores/${id}/talla`], ['PATCH', `/api/borradores/${id}/revision`], ['GET', `/api/borradores/${id}/revision`], ['DELETE', `/api/borradores/${id}/revision`],
    ['GET', '/api/manifiesto/0191907910414'], ['GET', '/api/manifiesto/0191907910414/imagen'], ['POST', '/api/manifiesto/0191907910414/imagen'], ['GET', `/api/foto/${id}`],
    ['GET', '/api/captura/espejo'], ['PUT', '/api/captura/espejo'], ['GET', '/api/camara/solicitud'], ['PUT', '/api/camara/solicitud'], ['POST', `/api/camara/solicitud/${id}/tomar`],
  ];
  const no: [string, string][] = [
    ['GET', '/'], ['GET', '/index'], ['GET', '/caja'], ['GET', '/captura'], ['GET', '/admin'], ['GET', '/etiquetas'], ['GET', '/pieza'], ['GET', '/reportes'], ['GET', '/cuentas'], ['GET', '/conteo'], ['GET', '/bultos'], ['GET', '/retos'],
    ['GET', '/api/etiquetas/pendientes'], ['POST', '/api/etiquetas'], ['POST', '/api/etiquetas/enviadas'], ['DELETE', '/api/etiquetas/enviadas'], ['GET', '/api/etiquetas/deudas'], ['POST', '/api/etiquetas/deudas'], ['DELETE', '/api/etiquetas/deudas'],
    ['GET', '/api/piezas/repetidas'], ['POST', `/api/piezas/${id}/solicitud-precio`], ['POST', `/api/piezas/${id}/juntar`], ['POST', `/api/piezas/${id}/confirmar-existencia`],
    ['PATCH', `/api/borradores/${id}`], ['DELETE', `/api/borradores/${id}`], ['POST', `/api/borradores/${id}/fusionar`], ['POST', `/api/borradores/${id}/analizar`], ['PUT', `/api/borradores/${id}/imagen`],
    ['POST', '/api/borradores/manual'], ['POST', '/api/borradores/upc/manual'], ['PUT', '/api/manifiesto/0191907910414/imagen'], ['GET', '/api/config'], ['GET', '/api/familias'], ['GET', '/api/calibracion'],
    ['GET', '/api/solicitudes-precio'], ['GET', '/api/conteo'], ['POST', '/api/conteo/ajustes'], ['GET', '/api/reportes'], ['GET', '/api/aprobaciones'], ['POST', `/api/aprobaciones/piezas/${id}/aprobar`],
    ['GET', '/api/cuentas'], ['POST', '/api/ventas'], ['GET', '/api/bultos'], ['GET', '/api/catalogo'], ['GET', '/api/retos/mios'], ['POST', '/api/cajeros/salir'],
  ];
  for (const [m, r] of si) assert.equal(permitidaParaEntrenamiento(r, m), true, `${m} ${r}`);
  for (const [m, r] of no) assert.equal(permitidaParaEntrenamiento(r, m), false, `${m} ${r}`);
  const u = (roles: string[], activo = true) => ({ activo, roles }) as unknown as Usuario;
  assert.equal(esEntrenamiento(u(['capturista', 'entrenamiento'])), true);
  assert.equal(esEntrenamiento(u(['capturista', 'entrenamiento'], false)), false);
  assert.equal(esEntrenamiento(u(['dueno', 'entrenamiento'])), false);
  assert.equal(esEntrenamiento(u(['capturista'])), false);
});

test('lista cerrada (servidor): la API responde 403 y las pantallas redirigen a /inventario; el capturista normal no cambia', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const id = uuid();
  como(t, ENT);
  for (const [m, r, cuerpo] of [['GET', '/api/reportes'], ['GET', '/api/etiquetas/pendientes'], ['POST', '/api/etiquetas/enviadas', { ids: [id] }], ['GET', '/api/config'], ['GET', '/api/familias'],
    ['GET', '/api/conteo'], ['PATCH', `/api/borradores/${id}`, { nombre: 'x' }], ['DELETE', `/api/borradores/${id}`], ['POST', '/api/borradores/manual', { id }], ['GET', '/api/piezas/repetidas'],
    ['GET', '/api/aprobaciones'], ['POST', `/api/aprobaciones/piezas/${id}/aprobar`, {}], ['GET', '/api/cuentas'], ['GET', '/api/solicitudes-precio']] as [string, string, unknown?][]) {
    const x = await t.pedir(r, cuerpo, m);
    assert.equal(x.status, 403, `${m} ${r}`);
  }
  for (const pantalla of ['/', '/caja', '/captura', '/admin', '/reportes', '/cuentas', '/etiquetas', '/pieza']) {
    const x = await t.enviar(pantalla, undefined, 'GET');
    assert.equal(x.status, 302, pantalla);
    assert.equal(new URL(x.headers.get('location')!).pathname, '/inventario', pantalla);
  }
  assert.equal((await t.enviar('/inventario')).status, 200);
  assert.equal((await t.pedir('/api/yo')).status, 200);
  // Regresión: la misma ruta con un capturista normal sigue como antes.
  como(t, CAP);
  assert.equal((await t.pedir('/api/etiquetas/pendientes')).status, 200);
  assert.equal((await t.pedir('/api/config')).status, 200);
  assert.equal((await t.enviar('/captura')).status, 200);
});

test('lo que captura una cuenta en entrenamiento nace por aprobar y por revisar: UPC con registro, UPC desconocido, foto de mercancía y ropa; el resto de las cuentas no', async (t0) => {
  const t = montar(); t0.after(async () => { await t.esperar(); t.db.close(); });
  como(t, ENT);
  const conRegistro = await t.pedir('/api/borradores/upc', { id: uuid(), upc: UPC, stock: 2, estado_fisico: 'nuevo' });
  assert.equal(conRegistro.status, 201);
  assert.deepEqual([t.fila(conRegistro.cuerpo.id).por_aprobar, t.fila(conRegistro.cuerpo.id).por_revisar], [1, 1]);
  const desconocida = await t.pedir('/api/borradores/upc/buscar', { id: uuid(), upc: '0099999999991', stock: 1, estado_fisico: 'nuevo' });
  assert.equal(desconocida.status, 202);
  assert.deepEqual([t.fila(desconocida.cuerpo.id).por_aprobar, t.fila(desconocida.cuerpo.id).por_revisar], [1, 1]);
  const mercancia = await t.foto();
  assert.equal(mercancia.status, 201);
  assert.deepEqual([t.fila(mercancia.id).por_aprobar, t.fila(mercancia.id).por_revisar], [1, 1]);
  const ropa = await t.foto(uuid(), { precio_ropa: 15000, talla: 'M' });
  assert.equal(ropa.status, 201);
  assert.deepEqual([t.fila(ropa.id).por_aprobar, t.fila(ropa.id).por_revisar], [1, 1]);
  const conFoto = await t.foto(uuid(), { upc: '0191907910415' });   // UPC fuera de la hoja y con foto: nace igual
  assert.equal(conFoto.status, 201); assert.equal(t.fila(conFoto.id).por_aprobar, 1);

  // Regresión: capturista normal (0/0 en la tarjeta UPC, 0/1 en foto) y gerencia no quedan por aprobar.
  t.db.prepare('delete from productos where upc is not null').run();
  for (const quien of [CAP, DUENO]) {
    como(t, quien);
    t.db.prepare('delete from productos where upc is not null').run();
    const a = await t.pedir('/api/borradores/upc', { id: uuid(), upc: UPC, stock: 2, estado_fisico: 'nuevo' });
    assert.deepEqual([t.fila(a.cuerpo.id).por_aprobar, t.fila(a.cuerpo.id).por_revisar], [0, 0], quien);
    const f = await t.foto();
    assert.deepEqual([t.fila(f.id).por_aprobar, t.fila(f.id).por_revisar], [0, 1], quien);
  }
});

test('retención: una pieza por aprobar no se reclama ni sale en las listas de la cola automática, la pida quien la pida; al aprobarla sale por el camino normal', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const retenida = t.pieza({ aprobar: 1, revisar: 1 });
  const sinRevisar = t.pieza({ aprobar: 1, revisar: 0 });   // aunque ya no estuviera «por revisar», sigue retenida
  const normal = t.pieza();
  for (const quien of [DUENO, CAP]) {
    como(t, quien);
    assert.deepEqual(await reclamar(t, [retenida, sinRevisar]), [], `reclamo manual de ${quien}`);
    const lote = (await t.pedir('/api/etiquetas', { ids: [retenida, sinRevisar], reclamar: true })).cuerpo;
    assert.deepEqual(lote.reclamadas, [], `preparar y reclamar de ${quien}`);
    const pendientes = (await t.pedir('/api/etiquetas/pendientes')).cuerpo as { id: string }[];
    assert.deepEqual(pendientes.map((p) => p.id), [normal], `cola automática de ${quien}`);
  }
  assert.equal(t.db.prepare('select count(*) as n from etiquetas_enviadas where producto_id in (?, ?)').get(retenida, sinRevisar)!.n, 0);
  assert.equal(t.fila(retenida).por_revisar, 1, 'reclamar no libera la revisión');
  // Una reimpresión pedida a la PC (deuda explícita) tampoco la saca.
  t.db.prepare("insert into etiquetas_enviadas (producto_id, etiqueta_en, etiqueta_precio, etiqueta_precio_lista, etiqueta_nombre, etiqueta_talla, etiqueta_origen) values (?, ?, 5000, 10000, 'Pieza', '', 'pc')").run(retenida, DESDE);
  como(t, DUENO);
  const crear = await t.pedir('/api/etiquetas/deudas', { crear: [{ id: uuid(), producto_id: retenida, copias: 1 }] });
  assert.equal(crear.cuerpo.resultados[0].estado, 'rechazada'); assert.equal(t.deudas().length, 0);
  t.db.prepare('delete from etiquetas_enviadas where producto_id = ?').run(retenida);

  // Gerencia aprueba y la etiqueta sale como siempre.
  assert.equal((await t.pedir(`/api/aprobaciones/piezas/${retenida}/aprobar`, {})).status, 200);
  assert.deepEqual([t.fila(retenida).por_aprobar, t.fila(retenida).por_revisar], [0, 0]);
  const pendientes = (await t.pedir('/api/etiquetas/pendientes')).cuerpo as { id: string }[];
  assert.ok(pendientes.some((p) => p.id === retenida));
  assert.deepEqual(await reclamar(t, [retenida]), [retenida]);
});

test('suma: el +N de una cuenta en entrenamiento aplica la existencia con su rastro y su etiqueta queda retenida hasta aprobarla', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  como(t, CAP);
  const base = await t.pedir('/api/borradores/upc', { id: uuid(), upc: UPC, stock: 2, estado_fisico: 'nuevo' });
  assert.equal(base.status, 201);
  const id = base.cuerpo.id as string;
  t.db.prepare("insert into etiquetas_enviadas (producto_id, etiqueta_en, etiqueta_precio, etiqueta_precio_lista, etiqueta_nombre, etiqueta_talla, etiqueta_origen) select id, ?, precio, precio_lista, trim(nombre), '', 'pc' from productos where id = ?").run(DESDE, id);

  como(t, ENT);
  const folio = uuid();
  const suma = await t.pedir('/api/borradores/upc', { id: folio, upc: UPC, stock: 3, estado_fisico: 'nuevo' });
  assert.equal(suma.status, 201); assert.equal(suma.cuerpo.existente, true); assert.equal(suma.cuerpo.stock, 5);
  assert.deepEqual(t.ajustes().map((a) => [a.id, a.motivo, a.cantidad, a.antes, a.despues, a.ajustado_por]), [[folio, 'entrada', 3, 2, 5, ENT]]);
  assert.deepEqual(t.deudas().map((d) => [d.id, d.copias, d.por_aprobar]), [[folio, 3, 1]]);
  // Reintento con el mismo folio: ni existencia repuesta ni deuda duplicada.
  assert.equal((await t.pedir('/api/borradores/upc', { id: folio, upc: UPC, stock: 3, estado_fisico: 'nuevo' })).cuerpo.stock, 5);
  assert.equal(t.deudas().length, 1); assert.equal(t.fila(id).stock, 5);

  // Retenida: ni la lee la automática ni la reclama ninguna pantalla.
  for (const quien of [DUENO, CAP]) {
    como(t, quien);
    assert.deepEqual((await t.pedir(`/api/etiquetas/deudas?desde=${encodeURIComponent(DESDE)}`)).cuerpo, [], quien);
    const r = (await t.pedir('/api/etiquetas/deudas', { ids: [folio] })).cuerpo;
    assert.deepEqual(r.reclamadas, [], quien); assert.deepEqual(r.existen, [folio], quien);
  }
  assert.equal(t.deudas()[0].reclamada_en, '');

  // Aprobada: sale por el camino normal de deudas.
  como(t, DUENO);
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${folio}/aprobar`, {})).status, 200);
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${folio}/aprobar`, {})).cuerpo.ya, true, 'reintento');
  const lista = (await t.pedir(`/api/etiquetas/deudas?desde=${encodeURIComponent(DESDE)}`)).cuerpo as { id: string; copias: number }[];
  assert.deepEqual(lista.map((d) => [d.id, d.copias]), [[folio, 3]]);
  assert.deepEqual((await t.pedir('/api/etiquetas/deudas', { ids: [folio] })).cuerpo.reclamadas, [folio]);

  // Regresión: la misma suma de un capturista normal nace sin retención.
  const otro = uuid();
  como(t, CAP);
  assert.equal((await t.pedir('/api/borradores/upc', { id: otro, upc: UPC, stock: 1, estado_fisico: 'nuevo' })).status, 201);
  assert.deepEqual(t.deudas().filter((d) => d.id === otro).map((d) => d.por_aprobar), [0]);
});

test('suma con «Sumar» de la tarjeta (POST /api/piezas/:id/existencia): solo +N de entrada, sin casilla; nunca fija, resta ni toca sucursales', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const id = t.pieza({ capturo: CAP, impresa: true, stock: 4 });
  como(t, ENT);
  const ruta = `/api/piezas/${id}/existencia`;
  const folio = uuid();
  const ok = await t.pedir(ruta, { id: folio, delta: 2, motivo: 'entrada', etiquetas: false });
  assert.equal(ok.status, 200); assert.equal(ok.cuerpo.despues, 6);
  assert.deepEqual(t.deudas().map((d) => [d.id, d.copias, d.por_aprobar]), [[folio, 2, 1]], 'la deuda nace retenida aunque el cliente no pida etiquetas');
  assert.equal((await t.pedir(ruta, { id: folio, delta: 2, motivo: 'entrada' })).status, 200);   // reintento del mismo folio
  assert.equal(t.fila(id).stock, 6); assert.equal(t.deudas().length, 1);
  for (const cuerpo of [{ id: uuid(), fijar_a: 9, esperado: 6, motivo: 'correccion' }, { id: uuid(), delta: -1, motivo: 'correccion' }, { id: uuid(), delta: 1, motivo: 'correccion' },
    { id: uuid(), delta: 1, motivo: 'entrada', tienda: 'salk' }, { id: uuid(), delta: 0, motivo: 'entrada' }]) {
    assert.equal((await t.pedir(ruta, cuerpo)).status, 403, JSON.stringify(cuerpo));
  }
  assert.equal(t.fila(id).stock, 6);
  // Regresión: sin casilla un capturista normal sigue sin poder; con ella, no deja retención.
  t.db.prepare("update usuarios set editar_inventario = 0 where correo = ?").run(CAP);
  como(t, CAP);
  assert.equal((await t.pedir(ruta, { id: uuid(), delta: 1, motivo: 'entrada', etiquetas: true })).status, 403);
  t.db.prepare("update usuarios set editar_inventario = 1 where correo = ?").run(CAP);
  const normal = uuid();
  assert.equal((await t.pedir(ruta, { id: normal, delta: 1, motivo: 'entrada', etiquetas: true })).status, 200);
  assert.deepEqual(t.deudas().filter((d) => d.id === normal).map((d) => d.por_aprobar), [0]);
});

test('suma sobre una pieza que nunca se ha etiquetado: su etiqueta normal espera la aprobación de la suma (no sale con las unidades sin aprobar)', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const id = t.pieza({ capturo: CAP, stock: 2 });   // aprobada pero aún sin etiqueta
  como(t, ENT);
  const folio = uuid();
  assert.equal((await t.pedir(`/api/piezas/${id}/existencia`, { id: folio, delta: 2, motivo: 'entrada' })).status, 200);
  como(t, DUENO);
  assert.deepEqual(await reclamar(t, [id]), []);
  assert.deepEqual(((await t.pedir('/api/etiquetas/pendientes')).cuerpo as { id: string }[]).map((p) => p.id), []);
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${folio}/aprobar`, {})).status, 200);
  assert.deepEqual(await reclamar(t, [id]), [id]);
});

test('deshacer la suma de una pieza nunca etiquetada también suelta su etiqueta normal; con dos sumas espera a la última', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const id = t.pieza({ capturo: CAP, stock: 2 });
  const espera = () => (t.db.prepare('select suma_por_aprobar as s from productos where id = ?').get(id) as { s: number }).s;
  como(t, ENT);
  const a = uuid(), b = uuid();
  await t.pedir(`/api/piezas/${id}/existencia`, { id: a, delta: 1, motivo: 'entrada' });
  await t.pedir(`/api/piezas/${id}/existencia`, { id: b, delta: 1, motivo: 'entrada' });
  assert.equal(espera(), 1);
  como(t, DUENO);
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${a}/deshacer`, {})).status, 200);
  assert.equal(espera(), 1, 'queda la otra suma');
  assert.deepEqual(await reclamar(t, [id]), []);
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${b}/deshacer`, {})).status, 200);
  assert.equal(espera(), 0); assert.equal(t.fila(id).stock, 2);
  assert.deepEqual(await reclamar(t, [id]), [id]);
});

test('solo gerencia lista, aprueba y deshace: capturista y entrenamiento reciben 403 y nada cambia', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const porAprobar = t.pieza({ aprobar: 1, revisar: 1 });
  como(t, CAP);
  const base = t.pieza({ capturo: CAP, impresa: true });
  como(t, ENT);
  const folio = uuid();
  await t.pedir(`/api/piezas/${base}/existencia`, { id: folio, delta: 1, motivo: 'entrada' });
  for (const quien of [ENT, CAP]) {
    como(t, quien);
    assert.equal((await t.pedir('/api/aprobaciones')).status, 403, quien);
    for (const ruta of [`/api/aprobaciones/piezas/${porAprobar}/aprobar`, `/api/aprobaciones/sumas/${folio}/aprobar`, `/api/aprobaciones/sumas/${folio}/deshacer`])
      assert.equal((await t.pedir(ruta, {})).status, 403, `${quien} ${ruta}`);
  }
  assert.equal(t.fila(porAprobar).por_aprobar, 1); assert.deepEqual(t.deudas().map((d) => d.por_aprobar), [1]); assert.equal(t.fila(base).stock, 4);
  como(t, DUENO);
  const lista = (await t.pedir('/api/aprobaciones')).cuerpo;
  assert.deepEqual(lista.piezas.map((p: any) => [p.id, p.capturado_por]), [[porAprobar, ENT]]);
  assert.deepEqual(lista.sumas.map((s: any) => [s.id, s.copias, s.capturado_por, s.producto_id]), [[folio, 1, ENT, base]]);
  assert.equal(lista.conteo, 2);
  for (const campo of ['precio', 'precio_lista', 'precio_sugerido', 'destino', 'tiene_foto', 'estado_analisis']) assert.ok(campo in lista.piezas[0], `#1097: la tarjeta de «Por aprobar» necesita ${campo}`);
  assert.equal((await t.pedir(`/api/piezas/${porAprobar}`)).cuerpo.pieza.por_aprobar, 1, '#1097: la ficha dice que espera aprobación');
  assert.equal(lista.sumas[0].upc, t.db.prepare('select upc from productos where id = ?').get(base)!.upc, 'la barra de Revisar busca la suma por UPC (#1093)');
});

test('aprobar una pieza: guarda por_aprobar = 1, libera «por revisar», es idempotente y no aprueba una que aún no está lista', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  como(t, DUENO);
  const lista = t.pieza({ aprobar: 1, revisar: 1 });
  const r = await t.pedir(`/api/aprobaciones/piezas/${lista}/aprobar`, {});
  assert.equal(r.status, 200); assert.equal(r.cuerpo.ya, undefined);
  assert.deepEqual([t.fila(lista).por_aprobar, t.fila(lista).por_revisar], [0, 0]);
  const otra = await t.pedir(`/api/aprobaciones/piezas/${lista}/aprobar`, {});
  assert.equal(otra.status, 200); assert.equal(otra.cuerpo.ya, true);
  const pendiente = t.pieza({ aprobar: 1, revisar: 1 });
  t.db.prepare("update productos set estado_analisis = 'pendiente', precio = 0 where id = ?").run(pendiente);
  assert.equal((await t.pedir(`/api/aprobaciones/piezas/${pendiente}/aprobar`, {})).status, 409);
  assert.equal(t.fila(pendiente).por_aprobar, 1);
  const fuera = t.pieza({ aprobar: 1 }); t.db.prepare("update productos set estado_analisis = 'descartado' where id = ?").run(fuera);
  assert.equal((await t.pedir(`/api/aprobaciones/piezas/${fuera}/aprobar`, {})).status, 404);
  assert.equal((await t.pedir(`/api/aprobaciones/piezas/${uuid()}/aprobar`, {})).status, 404);
  // Corregir antes de aprobar usa lo que ya existe en Revisar: PATCH de gerencia no la aprueba por sí solo.
  const porCorregir = t.pieza({ aprobar: 1, revisar: 1 });
  assert.equal((await t.pedir(`/api/borradores/${porCorregir}`, { nombre: 'Nombre corregido' }, 'PATCH')).status, 200);
  assert.equal(t.fila(porCorregir).por_aprobar, 1);
  // Las sumas pendientes de una pieza por aprobar salen con la pieza.
  const sumaId = uuid();
  t.db.prepare("insert into etiquetas_deuda (id, producto_id, copias, creado_en, por_aprobar) values (?, ?, 2, ?, 1)").run(sumaId, porCorregir, DESDE);
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${sumaId}/aprobar`, {})).status, 409, 'una suma sobre una pieza aún por aprobar espera a la pieza');
  assert.equal((await t.pedir(`/api/aprobaciones/piezas/${porCorregir}/aprobar`, {})).status, 200);
  assert.deepEqual(t.deudas().map((d) => d.por_aprobar), [0]);
});

test('deshacer una suma: resta las N con ajuste auditado, borra la deuda y un reintento no resta dos veces', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const id = t.pieza({ capturo: CAP, impresa: true, stock: 4 });
  como(t, ENT);
  const folio = uuid();
  await t.pedir(`/api/piezas/${id}/existencia`, { id: folio, delta: 3, motivo: 'entrada' });
  assert.equal(t.fila(id).stock, 7);
  como(t, DUENO);
  const r = await t.pedir(`/api/aprobaciones/sumas/${folio}/deshacer`, {});
  assert.equal(r.status, 200); assert.equal(r.cuerpo.deshecha, true); assert.equal(r.cuerpo.stock, 4);
  assert.equal(t.fila(id).stock, 4); assert.deepEqual(t.deudas(), []);
  assert.deepEqual(t.ajustes().map((a) => [a.id, a.motivo, a.cantidad, a.antes, a.despues, a.ajustado_por]),
    [[folio, 'entrada', 3, 4, 7, ENT], [`${folio}:deshacer`, 'correccion', 3, 7, 4, DUENO]]);
  const otra = await t.pedir(`/api/aprobaciones/sumas/${folio}/deshacer`, {});
  assert.equal(otra.status, 200); assert.equal(otra.cuerpo.ya, true);
  assert.equal(t.fila(id).stock, 4); assert.equal(t.ajustes().length, 2);
  // Ya no se puede aprobar lo deshecho ni retomar el mismo folio de captura.
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${folio}/aprobar`, {})).status, 409);
  como(t, ENT);
  await t.pedir(`/api/piezas/${id}/existencia`, { id: folio, delta: 3, motivo: 'entrada' });   // reintento tardío del mismo folio: ni repone ni recrea la deuda
  assert.equal(t.fila(id).stock, 4); assert.deepEqual(t.deudas(), []);
});

test('deshacer sin existencia suficiente, ya reclamada o ya aprobada: 409 y nada cambia', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const id = t.pieza({ capturo: CAP, impresa: true, stock: 1 });
  como(t, ENT);
  const folio = uuid();
  await t.pedir(`/api/piezas/${id}/existencia`, { id: folio, delta: 3, motivo: 'entrada' });
  t.db.prepare('update productos set stock = 2 where id = ?').run(id);   // «se vendieron» 2 desde la suma: quedan menos de las 3 sumadas
  como(t, DUENO);
  const corto = await t.pedir(`/api/aprobaciones/sumas/${folio}/deshacer`, {});
  assert.equal(corto.status, 409); assert.match(corto.cuerpo.error, /existencia suficiente/);
  assert.equal(t.fila(id).stock, 2); assert.equal(t.deudas().length, 1); assert.equal(t.ajustes().length, 1);
  // Una pantalla ya la reclamó (la retención lo impide, pero la sentencia lo exige): no se deshace.
  t.db.prepare("update productos set stock = 5 where id = ?").run(id);
  t.db.prepare("update etiquetas_deuda set reclamada_en = ? where id = ?").run('2026-12-09T10:00:00.000Z', folio);
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${folio}/deshacer`, {})).status, 409);
  assert.equal(t.fila(id).stock, 5); assert.equal(t.deudas().length, 1);
  t.db.prepare("update etiquetas_deuda set reclamada_en = '' where id = ?").run(folio);
  // Aprobada: ya no se deshace desde aquí.
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${folio}/aprobar`, {})).status, 200);
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${folio}/deshacer`, {})).status, 409);
  assert.equal(t.fila(id).stock, 5); assert.equal(t.ajustes().length, 1);
  assert.equal((await t.pedir(`/api/aprobaciones/sumas/${uuid()}/deshacer`, {})).status, 404);
});

test('una cuenta en entrenamiento no libera la revisión, solo ve lo que ella capturó y solo cambia la foto de lo suyo por aprobar', async (t0) => {
  const t = montar(); t0.after(async () => { await t.esperar(); t.db.close(); });
  como(t, ENT);
  const propia = await t.foto();
  como(t, CAP);
  const ajena = await t.foto();
  como(t, ENT);
  const lista = (await t.pedir('/api/borradores?desde=2020-01-01T00:00:00.000Z')).cuerpo as { id: string }[];
  assert.deepEqual(lista.map((p) => p.id), [propia.id]);
  como(t, CAP);
  assert.equal(((await t.pedir('/api/borradores?desde=2020-01-01T00:00:00.000Z')).cuerpo as { id: string }[]).length >= 2, true);
  // «Guardar» de la revisión (#573) es de gerencia en estas piezas.
  t.db.prepare("update productos set estado_analisis = 'listo', nombre = 'Cosa', precio = 5000, categoria = 'hogar' where id = ?").run(propia.id);
  como(t, ENT);
  const confirmar = await t.pedir(`/api/borradores/${propia.id}/revision`, { confirmar: true }, 'PATCH');
  assert.equal(confirmar.status, 403); assert.deepEqual([t.fila(propia.id).por_aprobar, t.fila(propia.id).por_revisar], [1, 1]);
  // Foto nueva: solo de lo propio por aprobar.
  const solo = (id: string) => {
    const f = new FormData(); f.set('id', id); f.set('solo_foto', '1'); f.set('foto', new File(['nueva'], 'f.jpg', { type: 'image/jpeg' }));
    return worker.fetch!(new Request('https://caja.prueba/api/borradores', { method: 'POST', body: f }) as never, t.env, t.ctx as never);
  };
  const antes = t.fila(ajena.id).foto_key;
  t.db.prepare("update productos set foto_key = 'fotos/anterior.jpg' where id = ?").run(ajena.id);
  assert.equal((await solo(ajena.id)).status, 400);
  assert.equal(t.fila(ajena.id).foto_key, 'fotos/anterior.jpg', `la foto ajena (${antes}) no cambia`);
  t.db.prepare("update productos set foto_key = 'fotos/anterior.jpg' where id = ?").run(propia.id);
  assert.equal((await solo(propia.id)).status, 200);
  assert.equal(t.fila(propia.id).foto_key, `fotos/${propia.id}.jpg`);
});

test('migración 097: una base vacía (schema + migraciones) trae las dos columnas y el índice, con valor 0 por omisión', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const columnas = (tabla: string) => (t.db.prepare(`pragma table_info(${tabla})`).all() as { name: string; dflt_value: string }[]).find((c) => c.name === 'por_aprobar');
  assert.equal(columnas('productos')?.dflt_value, '0'); assert.equal(columnas('etiquetas_deuda')?.dflt_value, '0');
  assert.ok(t.db.prepare("select 1 from sqlite_master where type = 'index' and name = 'productos_por_aprobar'").get());
  assert.equal(t.fila(t.pieza()).por_aprobar, 0);
});

test('cliente: la identidad fuerza «no imprime» y la pantalla de Capturar no ofrece precio, foto ni «Guardar e imprimir» a la cuenta en entrenamiento', () => {
  assert.equal(noImprime(), false);
  forzarNoImprime();
  assert.equal(noImprime(), true, 'sin localStorage ni interruptor, la identidad decide');
  const inv = readFileSync('public/inventario.js', 'utf8'), cap = readFileSync('public/inventario-capturar.js', 'utf8'), cel = readFileSync('public/inventario-celular.js', 'utf8');
  assert.match(inv, /if \(entrenamiento\) \(await import\('\.\/etiquetera\.js'\)\)\.forzarNoImprime\(\)/);
  assert.match(inv, /fotoSinCodigo = dueno \|\| entrenamiento/);
  assert.match(cap, /if\(!entrenamiento\)\{const precioPedido/, 'sin «Pedir cambio de precio»');
  assert.match(cap, /\.\.\.\(entrenamiento\?\[\]:\[boton\(p\.tiene_foto\?'Foto nueva'/, 'sin «Foto nueva» sobre una pieza existente');
  assert.match(cap, /opciones\?\.aPC&&!ctx\.entrenamiento/, 'ninguna corrección manda etiquetas a la PC');
  assert.match(cel, /const revisar=!ctx\.entrenamiento&&/, 'nunca la tarjeta «Guardar e imprimir» (confirmar)');
});

test('una cuenta en entrenamiento corrige y descarta lo suyo solo mientras está por aprobar; aprobada, 403 y nada cambia; el capturista normal no cambia', async (t0) => {
  const t = montar(); t0.after(() => t.db.close());
  const estado = (id: string) => t.db.prepare('select stock, talla, nombre, estado_fisico, precio, estado_analisis, por_aprobar from productos where id = ?').get(id);
  const intentos = (id: string) => [
    () => t.pedir(`/api/borradores/${id}/existencia`, { stock: 7, esperado: 3 }, 'PATCH'),
    () => t.pedir(`/api/borradores/${id}/talla`, { talla: 'L' }, 'PATCH'),
    () => t.pedir(`/api/borradores/${id}/revision`, { estado_fisico: 'danado' }, 'PATCH'),
    () => t.pedir(`/api/borradores/${id}/revision`, {}, 'DELETE'),
  ];
  // Aprobada (por gerencia) dentro de las 24 h: 403 con texto claro y ninguna escritura.
  const aprobada = t.pieza({ capturo: ENT, aprobar: 0 });
  const antes = { ...estado(aprobada) as object };
  como(t, ENT);
  for (const intento of intentos(aprobada)) {
    const r = await intento();
    assert.equal(r.status, 403); assert.match(r.cuerpo.error, /Gerencia ya la aprobó/);
  }
  assert.deepEqual({ ...estado(aprobada) as object }, antes);
  assert.equal((await t.pedir(`/api/borradores/${aprobada}/revision`)).status, 200, 'leer la tarjeta sigue permitido');
  // Sin aprobar: sigue funcionando.
  const abierta = t.pieza({ capturo: ENT, aprobar: 1 });
  const [existencia, talla, grado, descarte] = intentos(abierta);
  assert.equal((await existencia()).status, 200); assert.equal((estado(abierta) as any).stock, 7);
  assert.equal((await talla()).status, 200); assert.equal((estado(abierta) as any).talla, 'L');
  assert.equal((await grado()).status, 200); assert.equal((estado(abierta) as any).estado_fisico, 'danado');
  assert.equal((await descarte()).status, 200); assert.equal((estado(abierta) as any).estado_analisis, 'descartado');
  // El UUID que reserva un descarte antes de que llegue la foto (cola sin red) se puede repetir.
  const reservado = uuid();
  assert.equal((await t.pedir(`/api/borradores/${reservado}/revision`, {}, 'DELETE')).status, 200);
  assert.equal((estado(reservado) as any).por_aprobar, 1);
  assert.equal((await t.pedir(`/api/borradores/${reservado}/revision`, {}, 'DELETE')).status, 200, 'reintento igual, no 403');
  // Regresión: el capturista normal edita su captura aprobada o no aprobada, sin cambio.
  como(t, CAP);
  const suya = t.pieza({ capturo: CAP });
  assert.equal((await t.pedir(`/api/borradores/${suya}/existencia`, { stock: 7, esperado: 3 }, 'PATCH')).status, 200);
  assert.equal((await t.pedir(`/api/borradores/${suya}/talla`, { talla: 'L' }, 'PATCH')).status, 200);
  assert.equal((await t.pedir(`/api/borradores/${suya}/revision`, {}, 'DELETE')).status, 200);
});

test('cliente (gerencia): «Aprobar e imprimir» usa el camino normal de impresión y dice lo que pasó; el chip y la insignia avisan de lo por aprobar', () => {
  const rev = readFileSync('public/inventario-revisar.js', 'utf8'), inv = readFileSync('public/inventario.js', 'utf8');
  assert.match(rev, /boton\('Aprobar e imprimir'/);
  assert.match(rev, /ctx\.imprimir\(\[a\.id\],new Map\(\[\[a\.id,Math\.max\(1,a\.stock\)\]\]\),\{reimprimir:false\}\)/, 'el mismo camino que Buscar/Imprimir, con su reclamo');
  for (const texto of ['Aprobada · etiqueta enviada', 'Aprobada · la etiqueta sale en la PC', 'Aprobada · sin impresora conectada', 'Aprobada · falta etiqueta'])
    assert.ok(rev.includes(texto), texto);
  assert.match(rev, /toggle\('con-pendientes',aprobaciones\.conteo>0&&filtro\.estado!=='aprobar'\)/);
  assert.match(inv, /api\('\/api\/aprobaciones'\)\.then\(\(a\) => document\.dispatchEvent\(new CustomEvent\('aprobaciones'/, 'la insignia de Revisar cuenta lo por aprobar sin entrar');
});
