// node --test src/foto-oficial.test.ts: imagen oficial primero y foto de la tienda después (Issue #513). Mercado Libre se prueba en mercadolibre.test.ts.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import worker, { permitidaParaVendedor } from './worker.ts';
import { procesarFotosOficiales, guardarImagenComoFoto } from './imagenes-upc.ts';
import { llaveOficial } from './foto-oficial.ts';

const UPC = '8438051051054', TCIN = '94882460';
const URL_OFICIAL = 'https://target.scene7.com/is/image/Target/GUEST_ejemplo?wid=626';
const PROPIA = Uint8Array.of(0xff, 0xd8, 1), OFICIAL = Uint8Array.of(0xff, 0xd8, 2), NUEVA = Uint8Array.of(0xff, 0xd8, 3);
const jpeg = (lado: number) => Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, lado >> 8, lado & 255, lado >> 8, lado & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const imagen = (bytes: Uint8Array, tipo = 'image/jpeg') => new Response(bytes as BodyInit, { headers: { 'content-type': tipo } });

/** Tienda con una pieza a la venta, su foto propia en R2 y la imagen oficial de su UPC ya confirmada. */
function preparar({ activo = true, conFoto = true } = {}) {
  const t = tienda();
  t.env.HOST_PORTAL = 'portal.prueba';
  const oficial = (upc: string, url = URL_OFICIAL, tcin = TCIN) => {
    t.db.prepare(`insert into manifiesto (upc, descripcion, precio_usd, tcin, nombre, actualizado_en) values (?, 'Estuche', 999, ?, 'Estuche', '')
      on conflict (upc) do update set tcin = excluded.tcin`).run(upc, tcin);
    t.db.prepare(`insert into imagenes_upc (upc, tcin, url, nombre, confirmado_por, confirmado_en) values (?, ?, ?, 'Estuche', 'sistema', '2026-12-01')
      on conflict (upc) do update set tcin = excluded.tcin, url = excluded.url`).run(upc, tcin, url);
  };
  oficial(UPC);
  t.db.prepare("insert into config (clave, valor) values ('tipo_cambio', '1850')").run();
  const interruptor = (v: string) => t.db.prepare(`insert into config (clave, valor) values ('foto_oficial_activo', ?) on conflict (clave) do update set valor = excluded.valor`).run(v);
  if (activo) interruptor('1');
  t.db.prepare(`update productos set upc = ?, estado_analisis = 'listo', destino = 'etiqueta', estado_fisico = 'nuevo', marca = 'Yoobi', recorte_estado = 'listo', recorte_revision = 'ok' where id = ?`)
    .run('0' + UPC, PRODUCTO);
  const ponerFoto = async (id: string, bytes = PROPIA, customMetadata?: Record<string, string>) => {
    await t.env.FOTOS.put(`fotos/${id}.jpg`, bytes, { httpMetadata: { contentType: 'image/jpeg' }, customMetadata });
    t.db.prepare("update productos set foto_key = 'fotos/' || id || '.jpg' where id = ?").run(id);
  };
  const listo = conFoto ? ponerFoto(PRODUCTO) : Promise.resolve();
  const fila = (id = PRODUCTO) => t.db.prepare('select foto_key, foto_oficial, foto_primero, actualizado_en from productos where id = ?').get(id) as Record<string, string | null>;
  const bytes = async (r: Response) => { assert.equal(r.status, 200); return new Uint8Array(await r.arrayBuffer()); };
  const personal = (ruta: string) => t.enviar(ruta, undefined, 'GET').then(bytes);
  const publico = (ruta: string) => worker.fetch!(new Request(`https://portal.prueba${ruta}`) as never, t.env, t.ctx as never);
  const enR2 = async (llave: string) => new Uint8Array(await (await t.env.FOTOS.get(llave))!.arrayBuffer());
  const correr = async () => { await procesarFotosOficiales(t.env); };
  const subir = async (id: string, bytesFoto: Uint8Array, extra: Record<string, string> = {}) => {
    const f = new FormData(); f.append('id', id); f.append('estado_fisico', 'nuevo'); f.append('foto', new File([bytesFoto as BlobPart], 'f.jpg', { type: 'image/jpeg' }));
    for (const [k, v] of Object.entries(extra)) f.append(k, v);
    return worker.fetch!(new Request('https://caja.prueba/api/borradores', { method: 'POST', body: f }) as never, t.env, t.ctx as never);
  };
  return { ...t, listo, oficial, interruptor, ponerFoto, fila, personal, publico, enR2, correr, subir, bytes };
}
const descarga = (t: TestContext, responder: (url: string) => Response | Promise<Response> = () => imagen(OFICIAL)) =>
  t.mock.method(globalThis, 'fetch', async (url: unknown) => responder(String(url)));
/** Por este host solo pasa el catálogo público. */
const pieza = async (p: ReturnType<typeof preparar>, consulta = '?codigo=ED-000001') => ((await (await p.publico('/api/catalogo' + consulta)).json()) as { piezas: any[] }).piezas[0];

test('apagado (como viene) no cambia nada: ni descarga, ni escribe, ni enseña la oficial aunque la pieza ya esté evaluada', async (t) => {
  const p = preparar({ activo: false }); await p.listo;
  const red = descarga(t);
  const antes = p.fila(), lista = await pieza(p);
  const r2 = t.mock.method(p.env.FOTOS, 'get');
  await p.correr();
  assert.deepEqual([red.mock.callCount(), r2.mock.callCount()], [0, 0]);
  assert.deepEqual(p.fila(), antes);
  assert.equal(antes.foto_oficial, null);
  assert.equal(lista.foto, 'https://portal.prueba/api/catalogo/foto/ED-000001');
  assert.equal(lista.recorte, 'https://portal.prueba/api/catalogo/recorte/ED-000001');
  assert.ok(!('foto_tienda' in lista));
  // Encendido, evaluada y vuelto a apagar: el interruptor regresa la foto propia al momento, sin otra corrida.
  p.interruptor('1'); await p.correr();
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), OFICIAL);
  p.interruptor('0');
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), PROPIA);
  assert.deepEqual(await pieza(p), lista);
});

test('la oficial va primero y la de la tienda después en el catálogo, las pantallas, Revendedoras y Marketplace; la foto propia no se toca', async (t) => {
  const p = preparar(); await p.listo;
  const red = descarga(t);
  const recortadas = async () => ((await (await p.publico('/api/catalogo?recorte=1')).json()) as { piezas: unknown[] }).piezas.length;
  assert.equal(await recortadas(), 1);
  await worker.scheduled!({} as never, p.env, p.ctx as never); await p.esperar();   // por el cron de verdad
  assert.equal(red.mock.callCount(), 1);
  const { foto_key, foto_oficial } = p.fila();
  assert.deepEqual([foto_key, foto_oficial], [`fotos/${PRODUCTO}.jpg`, URL_OFICIAL]);
  assert.deepEqual(await p.enR2(`fotos/${PRODUCTO}.jpg`), PROPIA);
  assert.deepEqual(await p.enR2(await llaveOficial(UPC, URL_OFICIAL)), OFICIAL);

  // Catálogo público: por código, en la lista, en las sugerencias y en destacados. El recorte es de la foto propia: no sale.
  const base = 'https://portal.prueba/api/catalogo/foto/ED-000001';
  for (const consulta of ['?codigo=ED-000001', '', '?q=ventilador&sugerencias=1', '/destacados', '/destacados?orden=precio']) {
    const x = await pieza(p, consulta);
    assert.deepEqual([x.foto, x.foto_tienda, x.recorte], [`${base}?v=oficial`, `${base}?propia=1`, null], consulta);
    assert.ok(!('foto_oficial' in x) && !('oficial_primero' in x), 'sin columnas internas');
  }
  assert.equal(await recortadas(), 0);
  assert.deepEqual(await p.bytes(await p.publico('/api/catalogo/foto/ED-000001?v=oficial')), OFICIAL);
  assert.deepEqual(await p.bytes(await p.publico('/api/catalogo/foto/ED-000001')), OFICIAL);   // las direcciones armadas a mano (carrito, WhatsApp, mayoreo)
  assert.deepEqual(await p.bytes(await p.publico('/api/catalogo/foto/ED-000001?propia=1')), PROPIA);

  // Pantallas de la tienda, escáner y Marketplace de Facebook.
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), OFICIAL);
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}?propia=1`), PROPIA);
  assert.deepEqual(await p.personal(`/api/manifiesto/${UPC}/imagen/catalogo`), OFICIAL);
  const ficha = (await p.pedir(`/api/piezas/${PRODUCTO}`, undefined, 'GET')).cuerpo.pieza;
  assert.deepEqual([ficha.tiene_oficial, ficha.oficial_primero], [1, 1]);
  assert.equal((await p.pedir('/api/marketplace', undefined, 'GET')).cuerpo.products[0].foto_tienda, 1);
  assert.deepEqual(await p.personal(`/api/marketplace/foto/${PRODUCTO}`), OFICIAL);
  assert.deepEqual(await p.personal(`/api/marketplace/foto/${PRODUCTO}?propia=1`), PROPIA);
  const [vender] = (await p.pedir('/api/vender', undefined, 'GET')).cuerpo.piezas;
  assert.equal(vender.foto, `/api/foto/${PRODUCTO}`);   // y no el recorte
  assert.ok(!('oficial_primero' in vender));
});

test('una pieza dañada, de liquidación o caducada conserva la foto de la tienda; al volver a grado A enseña la oficial sin otra corrida', async (t) => {
  const p = preparar(); await p.listo;
  descarga(t);
  await p.correr();
  const grado = (g: string) => p.db.prepare('update productos set estado_fisico = ? where id = ?').run(g, PRODUCTO);
  for (const g of ['danado', 'liquidacion', 'caducado']) {
    grado(g);
    assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), PROPIA, g);
    const ficha = await (await p.enviar(`/api/piezas/${PRODUCTO}`, undefined, 'GET')).json() as { pieza?: any } & Record<string, any>;
    const x = ficha.pieza ?? ficha;
    assert.deepEqual([x.tiene_oficial, x.oficial_primero], [0, 0], g);
    assert.equal((await p.enviar(`/api/piezas/${PRODUCTO}/foto-principal`, { principal: 'oficial' })).status, 409, g);
  }
  grado('nuevo');
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), OFICIAL);
});

test('una pieza cuya foto ya es la copia de la oficial, o una imagen elegida en la web, sigue con una sola foto', async (t) => {
  const p = preparar({ conFoto: false });
  descarga(t);
  await guardarImagenComoFoto(UPC, p.env);
  assert.equal(p.fila().foto_key, `fotos/${PRODUCTO}.jpg`);
  await p.correr();
  assert.equal(p.fila().foto_oficial, '');
  const x = await pieza(p);
  assert.ok(!('foto_tienda' in x) && !/\?/.test(x.foto));
  assert.equal((await p.pedir(`/api/piezas/${PRODUCTO}`, undefined, 'GET')).cuerpo.pieza.tiene_oficial, 0);
  p.db.prepare('update productos set foto_oficial = null').run();
  await p.ponerFoto(PRODUCTO, PROPIA, { imagen_busqueda: 'https://otra.ejemplo/x.jpg' });
  await p.correr();
  assert.equal(p.fila().foto_oficial, '');
});

test('regresar a la foto de la tienda: manda la persona, el cron no lo deshace, se puede volver y queda en la bitácora', async (t) => {
  const p = preparar(); await p.listo;
  descarga(t);
  const ruta = `/api/piezas/${PRODUCTO}/foto-principal`;
  assert.equal((await p.pedir(ruta, { principal: 'propia' })).status, 409, 'sin evaluar todavía no hay dos fotos');
  await p.correr();
  assert.equal((await p.pedir(ruta, { principal: 'otra' })).status, 400);
  assert.equal((await p.pedir(`/api/piezas/${crypto.randomUUID()}/foto-principal`, { principal: 'propia' })).status, 404);
  for (let i = 0; i < 2; i++) assert.equal((await p.pedir(ruta, { principal: 'propia' })).cuerpo.principal, 'propia');
  await p.correr();
  assert.deepEqual([p.fila().foto_primero, p.fila().foto_oficial], ['propia', URL_OFICIAL]);
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), PROPIA);
  const x = await pieza(p);
  assert.ok(!('foto_tienda' in x) && x.recorte, 'el catálogo queda igual que antes');
  const ficha = (await p.pedir(`/api/piezas/${PRODUCTO}`, undefined, 'GET')).cuerpo;
  assert.deepEqual([ficha.pieza.tiene_oficial, ficha.pieza.oficial_primero], [1, 0]);
  assert.deepEqual(ficha.historial.filter((h: any) => h.campo === 'foto_primero').map((h: any) => [h.antes, h.despues, h.por]), [['oficial', 'propia', DUENO]], 'dos toques, un renglón');
  assert.equal((await p.pedir(ruta, { principal: 'oficial' })).status, 200);
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), OFICIAL);
  assert.deepEqual(await p.enR2(`fotos/${PRODUCTO}.jpg`), PROPIA);
});

test('solo cambia la foto principal quien puede editar inventario de El Dolarón', async (t) => {
  const p = preparar(); await p.listo;
  descarga(t); await p.correr();
  p.db.exec('drop trigger siempre_un_dueno');
  const ruta = `/api/piezas/${PRODUCTO}/foto-principal`;
  for (const [roles, editar, esperado] of [['cajero', 0, 403], ['finanzas', 1, 403], ['capturista', 0, 403], ['capturista', 1, 200]] as const) {
    p.db.prepare('update usuarios set roles = ?, editar_inventario = ?').run(roles, editar);
    assert.equal((await p.pedir(ruta, { principal: 'propia' })).status, esperado, `${roles} ${editar}`);
  }
  assert.equal(permitidaParaVendedor(ruta, 'POST'), true);
  assert.equal(permitidaParaVendedor(ruta, 'GET'), false);
});

test('retomar la foto: la oficial sigue primero y la nueva queda de segunda; donde solo había copia, vuelve a evaluarse', async (t) => {
  const p = preparar(); await p.listo;
  descarga(t); await p.correr();
  assert.equal((await p.subir(PRODUCTO, NUEVA, { solo_foto: '1' })).status, 200);
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), OFICIAL);
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}?propia=1`), NUEVA);

  const q = preparar({ conFoto: false });
  await guardarImagenComoFoto(UPC, q.env); await procesarFotosOficiales(q.env);
  assert.equal(q.fila().foto_oficial, '');
  assert.equal((await q.subir(PRODUCTO, NUEVA, { solo_foto: '1' })).status, 200);
  assert.equal(q.fila().foto_oficial, null);
  await q.correr();
  assert.equal(q.fila().foto_oficial, URL_OFICIAL);
  assert.deepEqual(await q.personal(`/api/foto/${PRODUCTO}`), OFICIAL);
  assert.deepEqual(await q.personal(`/api/foto/${PRODUCTO}?propia=1`), NUEVA);
});

test('si retoman la foto mientras el cron la evalúa, la evaluación vieja no se guarda', async (t) => {
  const p = preparar({ conFoto: false });
  descarga(t);
  await guardarImagenComoFoto(UPC, p.env);
  const leer = p.env.FOTOS.get.bind(p.env.FOTOS);
  let retomada = false;
  t.mock.method(p.env.FOTOS, 'get', async (llave: string) => {
    const objeto = await leer(llave);
    if (llave === `fotos/${PRODUCTO}.jpg` && !retomada) { retomada = true; await new Promise((r) => setTimeout(r, 5)); await p.subir(PRODUCTO, NUEVA, { solo_foto: '1' }); }
    return objeto;
  });
  await p.correr();
  assert.equal(retomada, true);
  assert.equal(p.fila().foto_oficial, null, 'no quedó marcada como copia');
  await p.correr();
  assert.equal(p.fila().foto_oficial, URL_OFICIAL);
});

test('repetir el cron no escribe ni descarga de nuevo; una descarga fallida no frena al resto y se reintenta otro día', async (t) => {
  const p = preparar(); await p.listo;
  const otra = crypto.randomUUID(), UPC2 = '8438051051061', URL2 = `${URL_OFICIAL}&pieza=2`;
  p.oficial(UPC2, URL2);
  p.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, upc, estado_analisis, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000002', 'Lámpara', 12000, 1, ?, 'listo', 'S40', '', '')`).run(otra, UPC2);
  await p.ponerFoto(otra);
  t.mock.method(console, 'error', () => {});
  let caida = true;
  const red = descarga(t, (url) => (caida && url.includes('pieza=2') ? new Response('', { status: 503 }) : imagen(OFICIAL)));
  await p.correr();
  assert.equal(p.fila().foto_oficial, URL_OFICIAL);
  assert.equal(p.fila(otra).foto_oficial, `error:${new Date().toISOString().slice(0, 10)}`);
  assert.deepEqual(await p.personal(`/api/foto/${otra}`), PROPIA);
  const llamadas = red.mock.callCount(), sql: string[] = [], preparada = p.env.DB.prepare.bind(p.env.DB);
  const espia = t.mock.method(p.env.DB, 'prepare', (s: string) => { sql.push(s); return preparada(s); });
  await p.correr();
  espia.mock.restore();
  assert.equal(red.mock.callCount(), llamadas);
  assert.ok(!sql.some((s) => /^\s*(update|insert|delete)/i.test(s)), sql.join('\n'));
  // Al día siguiente se reintenta.
  caida = false;
  p.db.prepare("update productos set foto_oficial = 'error:2026-01-01' where id = ?").run(otra);
  await p.correr();
  assert.equal(p.fila(otra).foto_oficial, URL2);
});

test('el lote es de 20 piezas por corrida y va al día en las siguientes', async (t) => {
  const p = preparar(); await p.listo;
  descarga(t);
  for (let i = 0; i < 24; i++) {
    const id = crypto.randomUUID();
    p.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, upc, talla, estado_analisis, semana_ingreso, creado_en, actualizado_en)
      values (?, ?, 'Estuche', 12000, 1, ?, ?, 'listo', 'S40', '', '')`).run(id, `ED-00010${i}`, UPC, `T${i}`);
    await p.ponerFoto(id);
  }
  const hechas = () => (p.db.prepare('select count(*) as n from productos where foto_oficial is not null').get() as { n: number }).n;
  await p.correr(); assert.equal(hechas(), 20);
  await p.correr(); assert.equal(hechas(), 25);
});

test('si la referencia cambia o deja de estar confirmada, vuelve la foto propia hasta evaluar la nueva', async (t) => {
  const p = preparar(); await p.listo;
  const otraUrl = `${URL_OFICIAL}&nueva=1`;
  descarga(t, (url) => imagen(url.includes('nueva=1') ? NUEVA : OFICIAL)); await p.correr();
  p.oficial(UPC, otraUrl, '111');
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), PROPIA, 'nunca la imagen de la referencia anterior');
  await p.correr();
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), NUEVA);
  p.db.prepare("update imagenes_upc set confirmado_en = ''").run();
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), PROPIA);
  p.db.prepare("update imagenes_upc set confirmado_en = '2026-12-02'").run();
  p.db.prepare("update productos set upc = '750100000001' where id = ?").run(PRODUCTO);
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), PROPIA, 'con otro UPC la oficial ya no es suya');
});

test('una miniatura o un WebP guardado se pide otra vez en JPEG grande; si no hay JPEG, sigue primero la propia', async (t) => {
  const p = preparar(); await p.listo;
  const llave = await llaveOficial(UPC, URL_OFICIAL);
  await p.env.FOTOS.put(llave, jpeg(400), { httpMetadata: { contentType: 'image/jpeg' } });
  const pedidas: string[] = [];
  let respuesta = () => imagen(jpeg(1200));
  descarga(t, (url) => { pedidas.push(url); return respuesta(); });
  await p.correr();
  const u = new URL(pedidas[0]);
  assert.deepEqual([pedidas.length, u.searchParams.get('wid'), u.searchParams.get('fmt')], [1, '1200', 'jpeg']);
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), jpeg(1200));

  t.mock.method(console, 'error', () => {});
  p.db.prepare('update productos set foto_oficial = null').run();
  await p.env.FOTOS.put(llave, OFICIAL, { httpMetadata: { contentType: 'image/webp' } });
  respuesta = () => imagen(OFICIAL, 'image/webp');
  await p.correr();
  assert.match(String(p.fila().foto_oficial), /^error:/);
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), PROPIA);
});

test('si falta la oficial en R2 se sirve la propia, y una pieza descartada sigue sin foto', async (t) => {
  const p = preparar(); await p.listo;
  descarga(t); await p.correr();
  await p.env.FOTOS.delete(await llaveOficial(UPC, URL_OFICIAL));
  assert.deepEqual(await p.personal(`/api/foto/${PRODUCTO}`), PROPIA);
  assert.deepEqual(await p.bytes(await p.publico('/api/catalogo/foto/ED-000001')), PROPIA);
  p.db.prepare("update productos set estado_analisis = 'descartado' where id = ?").run(PRODUCTO);
  assert.equal((await p.enviar(`/api/foto/${PRODUCTO}?propia=1`, undefined, 'GET')).status, 404);
});

test('las pantallas donde se compara o se publica la foto de la tienda la piden con ?propia=1', () => {
  const leer = (f: string) => readFileSync(`public/${f}`, 'utf8');
  for (const f of ['mercadolibre.html', 'piso.html']) {
    const fotos = leer(f).match(/`\/api\/foto\/[^`]*`/g) ?? [];
    assert.ok(fotos.length > 0 && fotos.every((s) => s.includes('?propia=1')), f);
  }
  for (const f of ['caja.html', 'conteo.html']) {
    const alternar = /src="\/api\/foto\/[^>]*onclick="([^"]*)"/.exec(leer(f))?.[1];
    assert.ok(alternar, f);
    const img = { src: 'https://caja.prueba/api/foto/a' };
    const tocar = new Function(alternar);
    tocar.call(img); assert.equal(img.src, 'https://caja.prueba/api/foto/a?propia=1');
    tocar.call(img); assert.equal(img.src, 'https://caja.prueba/api/foto/a');
  }
});

test('/cm: la muestra trae lo que cambiaría, con el interruptor apagado, sin escribir nada y solo para gerencia', async (t) => {
  const p = preparar({ activo: false }); await p.listo;
  const red = descarga(t);
  // Fuera: la de grado B, la que ya usa una imagen de fuera como foto propia y la que pide la foto de la tienda primero.
  const otra = async (n: number, cambios: string, customMetadata?: Record<string, string>) => {
    const id = `b${n}111111-1111-4111-8111-111111111111`;
    p.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en, upc, estado_fisico)
      values (?, ?, 'Otra', 100, 1, 'S40', '', '', ?, 'nuevo')`).run(id, `ED-00000${n + 1}`, UPC);
    await p.ponerFoto(id, PROPIA, customMetadata);
    if (cambios) p.db.prepare(`update productos set ${cambios} where id = ?`).run(id);
  };
  await otra(1, "estado_fisico = 'bueno'");
  await otra(2, '', { imagen_upc: 'x' });
  await otra(3, "foto_primero = 'propia'");
  const antes = p.db.prepare('select * from productos order by id').all();
  const escribe = t.mock.method(p.env.FOTOS, 'put');
  const r = await p.pedir('/api/cm/foto-oficial/muestra', undefined, 'GET');
  assert.equal(r.status, 200);
  assert.deepEqual(r.cuerpo, { total: 1, piezas: [{ id: PRODUCTO, codigo: 'ED-000001', nombre: 'Ventilador', oficial: URL_OFICIAL }] });
  assert.deepEqual(p.db.prepare('select * from productos order by id').all(), antes);
  assert.deepEqual([red.mock.callCount(), escribe.mock.callCount()], [0, 0]);
  // Encendido y ya evaluada, sigue saliendo.
  p.interruptor('1'); await p.correr();
  assert.equal((await p.pedir('/api/cm/foto-oficial/muestra', undefined, 'GET')).cuerpo.total, 1);
  p.db.prepare("insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('captura@prueba.mx', 'Captura', 'capturista', 1, '', '')").run();
  p.env.DEV_USUARIO = 'captura@prueba.mx';
  assert.equal((await p.pedir('/api/cm/foto-oficial/muestra', undefined, 'GET')).status, 403);
});
