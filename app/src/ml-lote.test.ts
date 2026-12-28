// node --test src/ml-lote.test.ts
// Publicador en lote de Mercado Libre (Issue #1064, parte de #886 Proyecto 3).
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { permitidaParaVendedor } from './worker.ts';
import { tienda, DUENO } from './prueba-d1.ts';
import { esquivarBandaMuerta, estimarNetoML, evaluarPrecioLoteML, guardarTokens, motivoExclusionPolitica, precioTradicionalReal } from './mercadolibre.ts';

const CAPTURISTA = 'capturista@prueba.mx';

const LLAVE = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
const fetchReal = globalThis.fetch;

/** PNG mínimo válido (cabecera IHDR) de ancho × alto. */
function png(ancho: number, alto: number): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
  const v = new DataView(b.buffer);
  v.setUint32(16, ancho); v.setUint32(20, alto);
  return b;
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface OpcionesSim {
  catalogoPorUpc?: Record<string, { id: string; name: string; domain_id: string; gtin?: string; buy_box?: number | null }>;
  atributosPorCat?: Record<string, any[]>;
  validarRechazo?: { status: number; cuerpo: unknown } | null;
  limitar429En?: number | null;
  tags?: string[];
}

function crearSim(opt: OpcionesSim = {}) {
  const llamadas: Array<{ metodo: string; ruta: string; cuerpo: any }> = [];
  const items = new Map<string, any>();
  let creados = 0;

  globalThis.fetch = (async (entrada: unknown, init: RequestInit = {}) => {
    const u = new URL(String(entrada));
    if (u.origin === 'https://generativelanguage.googleapis.com') {
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ COLOR: 'Negro' }) }] } }] }), { status: 200 });
    }
    if (u.origin === 'https://target.scene7.com') {
      return new Response('bloqueado', { status: 403 });
    }
    assert.equal(u.origin, 'https://api.mercadolibre.com');
    const metodo = init.method ?? 'GET';
    const ruta = u.pathname + u.search;
    const cuerpo = init.body instanceof FormData ? { archivo: true } : init.body ? JSON.parse(String(init.body)) : undefined;
    llamadas.push({ metodo, ruta, cuerpo });

    if (metodo === 'GET' && ruta === '/users/me') {
      return Response.json({ id: 555, nickname: 'ISKAAR', tags: opt.tags ?? ['user_product_seller'] });
    }
    if (metodo === 'GET' && ruta.startsWith('/products/search?')) {
      const iden = u.searchParams.get('product_identifier') ?? '';
      const hit = opt.catalogoPorUpc?.[iden];
      return Response.json({ results: hit ? [{ id: hit.id, status: 'active', name: hit.name }] : [] });
    }
    const prod = /^\/products\/(MLM\d+)$/.exec(u.pathname);
    if (metodo === 'GET' && prod) {
      const hit = Object.values(opt.catalogoPorUpc ?? {}).find((x) => x.id === prod[1]);
      if (!hit) return Response.json({ message: 'not found' }, { status: 404 });
      return Response.json({
        id: hit.id, status: 'active', name: hit.name, domain_id: hit.domain_id,
        attributes: hit.gtin ? [{ id: 'GTIN', value_name: hit.gtin }] : [],
        buy_box_winner: hit.buy_box != null ? { item_id: 'MLM999', price: hit.buy_box, currency_id: 'MXN' } : null,
      });
    }
    if (metodo === 'GET' && ruta.startsWith('/sites/MLM/domain_discovery/search')) {
      return Response.json([{ domain_id: 'MLM-TOYS', category_id: 'MLM3000', category_name: 'Juguetes' }]);
    }
    const catAttrs = /^\/categories\/(MLM\d+)\/attributes$/.exec(u.pathname);
    if (metodo === 'GET' && catAttrs) {
      const custom = opt.atributosPorCat?.[catAttrs[1]];
      return Response.json(custom ?? [
        { id: 'BRAND', name: 'Marca', value_type: 'string', tags: { required: true } },
        { id: 'MODEL', name: 'Modelo', value_type: 'string', tags: { required: true } },
        { id: 'COLOR', name: 'Color', value_type: 'string', tags: { required: true } },
        { id: 'EMPTY_GTIN_REASON', name: 'Motivo sin código', value_type: 'list', tags: { conditional_required: true, hidden: true },
          values: [{ id: '17055160', name: 'El producto no tiene código registrado' }] },
        { id: 'ITEM_CONDITION', name: 'Condición', value_type: 'list', tags: {} },
      ]);
    }
    if (metodo === 'POST' && ruta === '/pictures/items/upload') {
      return Response.json({ id: `PIC-${llamadas.length}` });
    }
    if (metodo === 'POST' && ruta === '/items/validate') {
      if (opt.limitar429En != null && creados >= opt.limitar429En) {
        return Response.json({ message: 'too many requests', error: 'local_rate_limited', status: 429 }, { status: 429 });
      }
      if (opt.validarRechazo) return Response.json(opt.validarRechazo.cuerpo, { status: opt.validarRechazo.status });
      return new Response(null, { status: 204 });
    }
    if (metodo === 'POST' && ruta === '/items') {
      creados++;
      const id = `MLM${9000 + creados}`;
      items.set(id, { id, status: 'active', available_quantity: cuerpo.available_quantity });
      return Response.json({ id, status: 'active', permalink: `https://articulo.mercadolibre.com.mx/${id}` }, { status: 201 });
    }
    if (metodo === 'POST' && /^\/items\/MLM\d+\/description$/.test(u.pathname)) {
      return Response.json({ plain_text: cuerpo.plain_text });
    }
    if (metodo === 'GET' && ruta.startsWith('/items/bulk?ids=')) {
      const ids = u.searchParams.get('ids')!.split(',');
      return Response.json(ids.map((id) => items.has(id) ? { body: items.get(id) } : {}));
    }
    return Response.json({ message: `no simulado: ${metodo} ${ruta}` }, { status: 404 });
  }) as typeof fetch;

  return { llamadas, items };
}

async function prepararTienda(opt: OpcionesSim = {}) {
  const t = tienda();
  Object.assign(t.env, {
    ML_CLIENT_ID: '123', ML_CLIENT_SECRET: 'sec', ML_LLAVE_TOKENS: LLAVE,
    ML_RUTA_NOTIFICACIONES: 'ruta-secreta', ML_REDIRECT_URI: 'https://escaner.prueba/ml/callback',
    MODELO_ANALISIS: 'gemini', GEMINI_API_KEY: 'prueba',
  });
  await guardarTokens(t.env, { access_token: 'AT-1', refresh_token: 'RT-1', expires_in: 10800, user_id: 555 });
  const sim = crearSim(opt);
  const pedir = (ruta: string, cuerpo?: unknown, usuario = DUENO) => {
    t.env.DEV_USUARIO = usuario;
    return worker.fetch!(new Request(`https://escaner.prueba${ruta}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cuerpo ?? {}),
    }) as never, t.env, t.ctx as never);
  };
  const leer = (ruta: string, usuario = DUENO) => {
    t.env.DEV_USUARIO = usuario;
    return worker.fetch!(new Request(`https://escaner.prueba${ruta}`) as never, t.env, t.ctx as never);
  };

  async function alta(n: number, p: Partial<{
    codigo: string; nombre: string; marca: string; categoria: string; precio: number; stock: number;
    estado_fisico: string; upc: string | null; portada_estado: string | null; confirmada: string | null;
    foto: Uint8Array; extra: Uint8Array | null;
  }> = {}) {
    const id = uuid(n);
    const fotoKey = `fotos/${id}.jpg`;
    t.db.prepare(`insert into productos (id, codigo, nombre, marca, categoria, precio, estado_fisico, estado_analisis, destino, stock,
        foto_key, upc, portada_estado, existencia_confirmada_en, semana_ingreso, creado_en, actualizado_en, propietario)
      values (?, ?, ?, ?, ?, ?, ?, 'listo', 'etiqueta', ?, ?, ?, ?, ?, 'S40', '', '', 'dolaron')`).run(
      id, p.codigo ?? `ED-${String(900000 + n)}`, p.nombre ?? `Producto ${n}`, p.marca ?? 'Threshold',
      p.categoria ?? 'hogar', p.precio ?? 15000, p.estado_fisico ?? 'nuevo', p.stock ?? 4,
      fotoKey, p.upc ?? null, p.portada_estado ?? null, p.confirmada ?? null,
    );
    await (t.env.FOTOS as any).put(fotoKey, p.foto ?? png(800, 800), { httpMetadata: { contentType: 'image/png' } });
    if (p.extra) await (t.env.FOTOS as any).put(`extras/${id}/01.jpg`, p.extra, { httpMetadata: { contentType: 'image/png' } });
    return id;
  }

  return { t, sim, pedir, leer, alta };
}

test('motivoExclusionPolitica: excluye marcas restringidas, prohibidos y nombres genéricos; permite productos válidos', () => {
  assert.match(motivoExclusionPolitica({ nombre: 'Tenis deportivos', marca: 'Nike' })!, /restringida/i);
  assert.match(motivoExclusionPolitica({ nombre: 'Encendedor Duraflame 12 pzas', marca: 'Duraflame' })!, /Combustible/i);
  assert.match(motivoExclusionPolitica({ nombre: 'Insecticida Arber 8 oz', marca: 'Arber' })!, /Pesticida/i);
  assert.match(motivoExclusionPolitica({ nombre: 'Trayenta Duo 30 tabletas', marca: '' })!, /Medicamento/i);
  assert.match(motivoExclusionPolitica({ nombre: 'Tarjeta de regalo PlayStation', marca: 'Sony' })!, /Tarjeta de regalo/i);
  assert.match(motivoExclusionPolitica({ nombre: 'Pañales de adulto Nocturno', marca: 'Depend' })!, /Higiene/i);
  assert.match(motivoExclusionPolitica({ nombre: 'Bolsa verde', marca: '' })!, /genérico/i);
  assert.equal(motivoExclusionPolitica({ nombre: 'Vela aromática 200 g', marca: 'Threshold' }), null);
  assert.equal(motivoExclusionPolitica({ nombre: 'Muñeco Stitch burbujas', marca: 'Disney' }), null);
});

test('lote vista: aplica piso (#724), precio mínimo, solo mercancía general, exclusiones y duplicados sin tocar ML ni D1', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, sim, pedir, alta } = await prepararTienda();
  try {
    await alta(1, { nombre: 'Vela Threshold Vainilla', precio: 18000, stock: 5, portada_estado: 'lista', extra: png(1200, 1200) });
    await alta(2, { nombre: 'Vela Threshold Vainilla', precio: 15000, stock: 5, portada_estado: 'lista', extra: png(1200, 1200) }); // duplicado en lote
    await alta(3, { nombre: 'Lámpara Mainstays', precio: 20000, stock: 2, portada_estado: 'lista' }); // stock < 3 sin confirmar (#724)
    await alta(4, { nombre: 'Lámpara Confirmada', precio: 20000, stock: 1, portada_estado: 'oficial', confirmada: '2026-12-08T10:00:00Z' }); // confirmada en piso!
    await alta(5, { nombre: 'Playera algodón', categoria: 'ropa', precio: 25000, stock: 5, portada_estado: 'lista' }); // ropa excluida
    await alta(6, { nombre: 'Tenis Air Max', marca: 'Nike', precio: 50000, stock: 5, portada_estado: 'lista' }); // marca restringida
    await alta(7, { nombre: 'Insecticida Arber 8 oz', marca: 'Arber', precio: 15000, stock: 9, portada_estado: 'lista' }); // prohibido
    await alta(8, { nombre: 'Taza barata', precio: 6000, stock: 5, portada_estado: 'lista' }); // < $100
    await alta(9, { nombre: 'Set vasos sin portada', precio: 12000, stock: 4, portada_estado: null }); // sin portada ni UPC

    // Publicación pausada con stock >= 3: NUNCA aparece en lote (no se despausa).
    const pausadaId = await alta(10, { nombre: 'Pelotas Srixon Pausadas', precio: 79900, stock: 4, portada_estado: 'lista' });
    t.db.prepare("insert into ml_publicaciones (producto_id, ml_item_id, estado, precio_ml, categoria_id, permalink, ultimo_error, publicado_en, actualizado_en) values (?, 'MLM555', 'pausada', 89900, 'MLM1', '', '', '', '')").run(pausadaId);

    // #1161: el mínimo se compara con el precio en ML ($100), no con el de tienda; el error lo dice.
    for (const ruta of ['/api/ml/lote/vista', '/api/ml/lote/piso']) {
      const malo = await pedir(ruta, { precio_minimo: 100 });
      assert.equal(malo.status, 400, ruta);
      assert.match(((await malo.json()) as any).error, /mínimo en Mercado Libre/, ruta);
    }
    const r = await pedir('/api/ml/lote/vista', { precio_minimo: 10000, limite: 10, solo_con_portada: true });
    assert.equal(r.status, 200);
    const d = await r.json() as any;
    assert.equal(sim.llamadas.length, 0, 'vista previa no llama a Mercado Libre');
    assert.deepEqual(d.piezas.map((x: any) => x.nombre), ['Lámpara Confirmada', 'Vela Threshold Vainilla']);
    assert.equal(d.resumen.elegibles_total, 2);
    assert.equal(d.resumen.sin_portada, 1);
    assert.equal(d.resumen.excluidas_politica, 2);
    assert.equal(d.resumen.excluidas_duplicado, 1);

    // Permiso: un capturista no puede acceder al publicador en lote (solo gerencia).
    t.db.prepare("insert into usuarios (correo, nombre, roles, activo, editar_inventario, creado_en, actualizado_en) values (?, 'Cap', 'capturista', 1, 1, '', '')").run(CAPTURISTA);
    const denegado = await pedir('/api/ml/lote/vista', {}, CAPTURISTA);
    assert.equal(denegado.status, 403);
  } finally { t.db.close(); }
});

test('lote publicar: publica catálogo por UPC (buy_box - 20 %) y tradicional con portada lista, valida con /items/validate y nunca despausa', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, sim, pedir, alta } = await prepararTienda({
    catalogoPorUpc: {
      '093539020564': { id: 'MLM777111', name: 'Muñeco Stitch Burbujas', domain_id: 'MLM-TOYS', gtin: '093539020564', buy_box: 500 },
    },
  });
  try {
    // Pieza 1: con UPC que coincide en catálogo ML (sin portada propia -> ML pone sus fotos oficiales; precio = 500 - 20% = 400).
    const idCat = await alta(1, { nombre: 'Muñeco Stitch burbujas', marca: 'Disney', precio: 27900, stock: 5, upc: '093539020564', portada_estado: null });
    // Pieza 2: tradicional con portada aprobada en extras/ (se sube extras/01.jpg + foto original).
    const idTrad = await alta(2, { nombre: 'Vela Threshold Canela', marca: 'Threshold', precio: 15000, stock: 4, portada_estado: 'lista', extra: png(1200, 1200) });
    // Pieza 3: pausada con stock 5 -> debe quedar pausada sin tocarse.
    const idPausada = await alta(3, { nombre: 'Pelotas Srixon', marca: 'Srixon', precio: 79900, stock: 5, portada_estado: 'lista' });
    t.db.prepare("insert into ml_publicaciones (producto_id, ml_item_id, estado, precio_ml, categoria_id, permalink, ultimo_error, publicado_en, actualizado_en) values (?, 'MLM555', 'pausada', 89900, 'MLM1', '', '', '', '')").run(idPausada);

    const r = await pedir('/api/ml/lote/publicar', { precio_minimo: 10000, limite: 10, solo_con_portada: true });
    assert.equal(r.status, 200);
    const d = await r.json() as any;
    assert.equal(d.publicadas.length, 2);
    assert.equal(d.errores.length, 0);

    const pubCat = d.publicadas.find((x: any) => x.id === idCat);
    const pubTrad = d.publicadas.find((x: any) => x.id === idTrad);
    assert.equal(pubCat.via, 'catalogo');
    assert.equal(pubCat.precio_ml, 40000, '500 MXN buy_box - 20% = $400');
    assert.equal(pubTrad.via, 'tradicional');
    assert.equal(pubTrad.precio_ml, 18000, '150 MXN + 20% = $180');

    // Verificar que se llamó a POST /items/validate antes de cada POST /items (#557).
    const validaciones = sim.llamadas.filter((l) => l.metodo === 'POST' && l.ruta === '/items/validate');
    const altas = sim.llamadas.filter((l) => l.metodo === 'POST' && l.ruta === '/items');
    assert.equal(validaciones.length, 2);
    assert.equal(altas.length, 2);
    assert.equal(altas.find((a) => a.cuerpo.catalog_listing)?.cuerpo.catalog_product_id, 'MLM777111');
    assert.equal(altas.find((a) => a.cuerpo.catalog_listing)?.cuerpo.pictures.length, 0);
    assert.equal(altas.find((a) => !a.cuerpo.catalog_listing)?.cuerpo.pictures.length, 2);

    // La pausada sigue pausada.
    const filaPausada = t.db.prepare('select estado from ml_publicaciones where producto_id=?').get(idPausada) as any;
    assert.equal(filaPausada.estado, 'pausada');
  } finally { t.db.close(); }
});

test('lote publicar: no inventa atributos obligatorios faltantes, rechaza fotos < 500 px y no crea ítem si /items/validate falla', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, sim, pedir, alta } = await prepararTienda({
    atributosPorCat: {
      MLM3000: [
        { id: 'BRAND', name: 'Marca', value_type: 'string', tags: { required: true } },
        { id: 'GTIN', name: 'Código universal de producto', value_type: 'string', tags: { required: true } }, // obligatorio sin EMPTY_GTIN_REASON
      ],
    },
  });
  try {
    // 1) Sin UPC en categoría que exige GTIN -> se salta sin inventar ni marcar error.
    const idSinGtin = await alta(1, { nombre: 'Foco LED sin código', marca: 'GE', precio: 18000, stock: 5, portada_estado: 'lista', extra: png(1200, 1200) });
    // 2) Foto oficial 400×400 -> se salta y se reencola para portada IA.
    const idChica = await alta(2, { nombre: 'Marco chico', marca: 'Threshold', precio: 18000, stock: 5, portada_estado: 'oficial', foto: png(400, 400) });

    const r = await pedir('/api/ml/lote/publicar', { precio_minimo: 10000, limite: 10, solo_con_portada: true });
    const d = await r.json() as any;
    assert.equal(d.publicadas.length, 0);
    assert.equal(d.saltadas.length, 2);
    assert.match(d.saltadas.find((x: any) => x.id === idSinGtin).motivo, /Faltan atributos obligatorios.*Código universal/);
    assert.match(d.saltadas.find((x: any) => x.id === idChica).motivo, /400×400 px.*reencolada/);
    assert.equal((t.db.prepare('select portada_estado from productos where id=?').get(idChica) as any).portada_estado, null);
    assert.equal(sim.llamadas.filter((l) => l.metodo === 'POST' && l.ruta === '/items').length, 0);
  } finally { t.db.close(); }

  // 3) Si /items/validate rechaza (400), guarda el error y NO llama a POST /items.
  const casoVal = await prepararTienda({
    validarRechazo: { status: 400, cuerpo: { error: 'validation_error', cause: [{ type: 'error', code: 'item.title.invalid', message: 'title invalid' }] } },
  });
  try {
    const id = await casoVal.alta(3, { nombre: 'Vela rechazada', marca: 'Threshold', precio: 15000, stock: 4, portada_estado: 'lista', extra: png(1200, 1200) });
    const r = await casoVal.pedir('/api/ml/lote/publicar', { precio_minimo: 10000, limite: 5, solo_con_portada: true });
    const d = await r.json() as any;
    assert.equal(d.publicadas.length, 0);
    assert.equal(d.errores.length, 1);
    assert.match(d.errores[0].error, /título no es válido/i);
    assert.equal(casoVal.sim.llamadas.filter((l) => l.metodo === 'POST' && l.ruta === '/items').length, 0);
    const fila = casoVal.t.db.prepare('select estado, ml_item_id from ml_publicaciones where producto_id=?').get(id) as any;
    assert.deepEqual([fila.estado, fila.ml_item_id], ['error', null]);
  } finally { casoVal.t.db.close(); }
});

test('lote publicar: se detiene limpiamente si Mercado Libre responde 429', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, pedir, alta } = await prepararTienda({ limitar429En: 1 });
  try {
    await alta(1, { nombre: 'Vela Uno', marca: 'Threshold', precio: 20000, stock: 4, portada_estado: 'lista', extra: png(1200, 1200) });
    await alta(2, { nombre: 'Vela Dos', marca: 'Threshold', precio: 18000, stock: 4, portada_estado: 'lista', extra: png(1200, 1200) });
    await alta(3, { nombre: 'Vela Tres', marca: 'Threshold', precio: 16000, stock: 4, portada_estado: 'lista', extra: png(1200, 1200) });
    const r = await pedir('/api/ml/lote/publicar', { precio_minimo: 10000, limite: 5, solo_con_portada: true });
    const d = await r.json() as any;
    assert.equal(d.publicadas.length, 1);
    assert.equal(d.errores.length, 1);
    assert.equal(d.detenido_por, 'rate_limit');
  } finally { t.db.close(); }
});

test('#1067 esquivarBandaMuerta, estimarNetoML y precioTradicionalReal evitan bandas muertas y protegen piso del 60 %', () => {
  assert.equal(esquivarBandaMuerta(29_900), 32_000);
  assert.equal(esquivarBandaMuerta(31_800), 32_000);
  assert.equal(esquivarBandaMuerta(49_900), 51_000);
  assert.equal(esquivarBandaMuerta(50_800), 51_000);
  assert.equal(esquivarBandaMuerta(29_500), 29_500);

  const cfg = { ml_pct: 20, ml_tipo_publicacion: 'gold_special', ml_descuento_referencia: 20 };
  const conMercado = precioTradicionalReal({ precioTienda: 25_000, precioLista: 70_000, categoria: 'hogar' }, cfg);
  assert.equal(conMercado.origen, 'mercado');
  assert.equal(conMercado.precio, 56_000);
  assert.ok(conMercado.neto >= 15_000, `neto ${conMercado.neto} >= 60% de $250`);

  const subePiso = precioTradicionalReal({ precioTienda: 25_000, precioLista: 38_000, categoria: 'hogar' }, cfg);
  assert.equal(esquivarBandaMuerta(subePiso.precio), subePiso.precio);
  assert.ok(subePiso.precio >= 32_000);
  assert.ok(subePiso.neto >= 15_000, `neto ${subePiso.neto} >= 15000`);
  assert.equal(estimarNetoML(94_900, { pesoKg: 0.4 }).neto, 63_675);
  assert.equal(estimarNetoML(29_900, { pesoKg: 0.4 }).neto, 15_989);
  assert.equal(estimarNetoML(18_000, { categoria: 'hogar' }).envio, 4_560);
});

test('#1067 lote tradicional usa precio_lista - descuento y reporta neto_estimado en vista', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, pedir, alta } = await prepararTienda();
  try {
    const id = await alta(1, { nombre: 'Cafetera Hamilton Beach', marca: 'Hamilton Beach', precio: 25_000, stock: 4, portada_estado: 'lista', extra: png(1200, 1200) });
    t.db.prepare('update productos set precio_lista = 60000 where id = ?').run(id);

    const vista = await pedir('/api/ml/lote/vista', { precio_minimo: 10000, limite: 5, solo_con_portada: true });
    assert.equal(vista.status, 200);
    const vd = await vista.json() as any;
    assert.equal(vd.piezas[0].precio_ml_estimado, 48_000);
    assert.equal(vd.piezas[0].origen_precio, 'mercado');
    assert.ok(vd.piezas[0].neto_estimado >= 15_000);

    const pub = await pedir('/api/ml/lote/publicar', { precio_minimo: 10000, limite: 5, solo_con_portada: true });
    assert.equal(pub.status, 200);
    const pd = await pub.json() as any;
    assert.equal(pd.publicadas.length, 1);
    assert.equal(pd.publicadas[0].precio_ml, 48_000);
    assert.ok(pd.publicadas[0].neto_estimado >= 15_000);
  } finally { t.db.close(); }
});

test('#1071 lote piso: lista stock>=3 y stock 1-2 pendientes, separa confirmadas, respeta filtros y permisos', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, pedir, alta } = await prepararTienda();
  try {
    await alta(1, { nombre: 'Vela Alta', precio: 25_000, stock: 5, portada_estado: 'lista', extra: png(1200, 1200) });
    await alta(2, { nombre: 'Vela Baja', precio: 35_000, stock: 1, portada_estado: 'oficial' });
    await alta(3, { nombre: 'Vela Confirmada', precio: 20_000, stock: 2, portada_estado: 'lista', confirmada: '2026-12-09T10:00:00Z' });
    await alta(4, { nombre: 'Playera algodón', categoria: 'ropa', precio: 30_000, stock: 4, portada_estado: 'lista' });
    await alta(5, { nombre: 'Tenis Air Max', marca: 'Nike', precio: 50_000, stock: 4, portada_estado: 'lista' });
    await alta(6, { nombre: 'Insecticida Arber', marca: 'Arber', precio: 18_000, stock: 4, portada_estado: 'lista' });
    await alta(7, { nombre: 'Vela Alta', precio: 24_000, stock: 4, portada_estado: 'lista' }); // duplicado de Vela Alta
    const pausadaId = await alta(8, { nombre: 'Srixon Pausadas', precio: 79_900, stock: 4, portada_estado: 'lista' });
    t.db.prepare("insert into ml_publicaciones (producto_id, ml_item_id, estado, precio_ml, categoria_id, permalink, ultimo_error, publicado_en, actualizado_en) values (?, 'MLM555', 'pausada', 89900, 'MLM1', '', '', '', '')").run(pausadaId);

    const r = await pedir('/api/ml/lote/piso', { precio_minimo: 10_000, solo_con_portada: true, incluir_stock_bajo: true });
    assert.equal(r.status, 200);
    const d = await r.json() as any;
    assert.deepEqual(d.resumen, {
      total: 3,
      confirmadas: 1,
      pendientes: 2,
      pendientes_stock_alto: 1,
      pendientes_stock_bajo: 1,
    });
    assert.deepEqual(d.pendientes.map((x: any) => x.nombre), ['Vela Baja', 'Vela Alta']);
    assert.deepEqual(d.confirmadas_recientes.map((x: any) => x.nombre), ['Vela Confirmada']);

    const soloAlto = await pedir('/api/ml/lote/piso', { precio_minimo: 10_000, solo_con_portada: true, incluir_stock_bajo: false });
    const sd = await soloAlto.json() as any;
    assert.deepEqual(sd.pendientes.map((x: any) => x.nombre), ['Vela Alta']);

    t.db.prepare("insert into usuarios (correo, nombre, roles, activo, editar_inventario, creado_en, actualizado_en) values (?, 'Cap', 'capturista', 1, 1, '', '')").run(CAPTURISTA);
    assert.equal((await pedir('/api/ml/lote/piso', {}, CAPTURISTA)).status, 403);
  } finally { t.db.close(); }
});

test('#1071 solo_confirmadas en vista y publicar salta piezas sin confirmar aunque tengan stock >= 3', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, pedir, alta } = await prepararTienda();
  try {
    const idSin = await alta(1, { nombre: 'Vela Sin Piso', precio: 20_000, stock: 5, portada_estado: 'lista', extra: png(1200, 1200) });
    const idCon3 = await alta(2, { nombre: 'Vela Con Piso 3', precio: 18_000, stock: 4, portada_estado: 'lista', extra: png(1200, 1200), confirmada: '2026-12-09T10:00:00Z' });
    const idCon1 = await alta(3, { nombre: 'Vela Con Piso 1', precio: 16_000, stock: 1, portada_estado: 'lista', extra: png(1200, 1200), confirmada: '2026-12-09T10:01:00Z' });

    const vista = await pedir('/api/ml/lote/vista', { precio_minimo: 10_000, limite: 10, solo_con_portada: true, solo_confirmadas: true });
    assert.equal(vista.status, 200);
    const vd = await vista.json() as any;
    assert.equal(vd.solo_confirmadas, true);
    assert.equal(vd.resumen.elegibles_total, 2);
    assert.equal(vd.resumen.confirmadas_en_piso, 2);
    assert.equal(vd.resumen.faltan_confirmar_piso, 1);
    assert.deepEqual(vd.piezas.map((x: any) => x.nombre), ['Vela Con Piso 3', 'Vela Con Piso 1']);

    // Incluso enviando ids explícitos, solo_confirmadas salta la que no tiene confirmación en piso.
    const pub = await pedir('/api/ml/lote/publicar', {
      precio_minimo: 10_000, limite: 10, solo_con_portada: true, solo_confirmadas: true,
      ids: [idSin, idCon3, idCon1],
    });
    assert.equal(pub.status, 200);
    const pd = await pub.json() as any;
    assert.deepEqual(pd.publicadas.map((x: any) => x.id), [idCon3, idCon1]);
    assert.equal(pd.saltadas.length, 1);
    assert.equal(pd.saltadas[0].id, idSin);
    assert.match(pd.saltadas[0].motivo, /Falta confirmar en piso/);
  } finally { t.db.close(); }
});

test('#561 el lote no publica grado B ni pidiéndola por id: saldría como nueva y sin su defecto', async (t0) => {
  const { sim, pedir, alta } = await prepararTienda();
  t0.after(() => { globalThis.fetch = fetchReal; });
  const id = await alta(71, { codigo: 'ED-710071', nombre: 'Lámpara De Mesa', precio: 30_000, stock: 3, estado_fisico: 'danado', portada_estado: 'lista', confirmada: '2026-12-01T12:00:00.000Z', extra: png(1200, 1200) });
  const r = await (await pedir('/api/ml/lote/publicar', { ids: [id], solo_con_portada: false })).json() as any;
  assert.deepEqual([r.publicadas.length, r.saltadas.length], [0, 1], JSON.stringify(r));
  assert.match(r.saltadas[0].motivo, /grado B: se publica de una en una como «Usado»/);
  assert.equal(sim.llamadas.filter((l) => l.metodo === 'POST' && l.ruta.startsWith('/items')).length, 0);
});

test('#1071 confirmar stock >= 3, ajustar existencia (trigger limpia) y reconfirmar; filtro piso en GET /api/ml/piezas', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, pedir, leer, alta } = await prepararTienda();
  try {
    const idA = await alta(1, { codigo: 'ED-700001', nombre: 'Vela Tres', precio: 18_000, stock: 3, portada_estado: 'lista' });
    const idB = await alta(2, { codigo: 'ED-700002', nombre: 'Vela Cuatro', precio: 19_000, stock: 4, portada_estado: 'lista' });

    const conf1 = await pedir(`/api/piezas/${idA}/confirmar-existencia`, { codigo: 'ED-700001', esperado: 3 });
    assert.equal(conf1.status, 200);

    const fPend = await (await leer('/api/ml/piezas?filtro=pendientes&piso=pendiente')).json() as any;
    assert.deepEqual(fPend.piezas.map((x: any) => x.producto.id), [idB]);
    const fConf = await (await leer('/api/ml/piezas?filtro=pendientes&piso=confirmada')).json() as any;
    assert.deepEqual(fConf.piezas.map((x: any) => x.producto.id), [idA]);
    assert.deepEqual(Object.keys(fConf.piezas[0].producto).sort(), ['categoria', 'codigo', 'estado_fisico', 'id', 'marca', 'nombre', 'precio', 'stock']);

    // Ajustar existencia dispara trigger que borra existencia_confirmada_en; reconfirmar con el nuevo stock vuelve a marcarla.
    const ajuste = await pedir(`/api/piezas/${idA}/existencia`, { id: crypto.randomUUID(), fijar_a: 2, esperado: 3, motivo: 'correccion' });
    assert.equal(ajuste.status, 200);
    assert.equal((t.db.prepare('select existencia_confirmada_en as e from productos where id = ?').get(idA) as any).e, null);

    const conf2 = await pedir(`/api/piezas/${idA}/confirmar-existencia`, { codigo: 'ED-700001', esperado: 2 });
    assert.equal(conf2.status, 200);
    assert.ok((t.db.prepare('select existencia_confirmada_en as e from productos where id = ?').get(idA) as any).e);
  } finally { t.db.close(); }
});

test('#1076 regla $100 (+20 % / ≤ $20): evaluarPrecioLoteML y precioTradicionalReal', () => {
  assert.equal(evaluarPrecioLoteML(6_500, 20).aplica, false, '$65 + 20% = $78 (< $80) no aplica');
  assert.deepEqual(evaluarPrecioLoteML(6_700, 20), { aplica: true, conComision: 8_000, precioBase: 10_000, ajustadoAMinimo: true });
  assert.deepEqual(evaluarPrecioLoteML(7_000, 20), { aplica: true, conComision: 8_400, precioBase: 10_000, ajustadoAMinimo: true });
  assert.deepEqual(evaluarPrecioLoteML(8_000, 20), { aplica: true, conComision: 9_600, precioBase: 10_000, ajustadoAMinimo: true });
  assert.deepEqual(evaluarPrecioLoteML(8_500, 20), { aplica: true, conComision: 10_200, precioBase: 10_200, ajustadoAMinimo: false });

  const cfg = { ml_pct: 20, ml_tipo_publicacion: 'gold_special', ml_descuento_referencia: 20 };
  const ajustado = precioTradicionalReal({ precioTienda: 7_000, precioLista: 0, categoria: 'hogar' }, cfg);
  assert.equal(ajustado.precio, 10_000);
  const protegido = precioTradicionalReal({ precioTienda: 8_500, precioLista: 0, categoria: 'hogar' }, cfg);
  assert.ok(protegido.precio >= 10_200 && protegido.neto >= Math.round(8_500 * 0.6));
  const normal = precioTradicionalReal({ precioTienda: 15_000, precioLista: 0, categoria: 'hogar' }, cfg);
  assert.equal(normal.precio, 18_000);
});

test('#1076 /api/ml/piso/*: permisos por rol, rechazos sin imagen o < $80, ajuste $80–$99 -> $100 y publicación en lote', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, pedir, leer, alta } = await prepararTienda();
  try {
    assert.equal(permitidaParaVendedor('/piso', 'GET'), true);
    assert.equal(permitidaParaVendedor('/piso.html', 'GET'), true);
    assert.equal(permitidaParaVendedor('/api/ml/piso/confirmar', 'POST'), true);
    assert.equal(permitidaParaVendedor('/api/ml/piso/resumen', 'GET'), true);

    const usuarios = [
      ['cajero@p.mx', 'cajero', 0, 'soledad'],
      ['cap-noedit@p.mx', 'capturista', 0, 'soledad'],
      ['cap-edit@p.mx', 'capturista', 1, 'soledad'],
      ['comp@p.mx', 'computadora', 0, 'soledad'],
      ['aux@p.mx', 'auxiliar', 0, 'soledad'],
      ['sup@p.mx', 'supervisor', 0, 'soledad'],
      ['fep@p.mx', 'finanzas', 1, 'soledad'],
      ['rev@p.mx', 'revendedora', 0, 'soledad'],
      ['inv@p.mx', 'inversionista', 0, 'soledad'],
      ['salk@p.mx', 'cajero', 0, 'salk'],
    ] as const;
    for (const [correo, roles, edit, tiendaCol] of usuarios) {
      t.db.prepare('insert into usuarios (correo, nombre, roles, activo, editar_inventario, caja, tienda, creado_en, actualizado_en) values (?, ?, ?, 1, ?, ?, ?, \'\', \'\')')
        .run(correo, correo, roles, edit, roles === 'computadora' ? 'Caja 1' : '', tiendaCol);
    }

    const id70 = await alta(1, { codigo: 'ED-800001', nombre: 'Florero Vidrio', precio: 7_000, stock: 1, portada_estado: 'lista', extra: png(1200, 1200) });
    const id65 = await alta(2, { codigo: 'ED-800002', nombre: 'Vaso Barato', precio: 6_500, stock: 5, portada_estado: 'lista' });
    const idSinKey = await alta(3, { codigo: 'ED-800003', nombre: 'Sin Foto Key', precio: 15_000, stock: 2 });
    t.db.prepare("update productos set foto_key = '' where id = ?").run(idSinKey);
    const idSinR2 = await alta(4, { codigo: 'ED-800004', nombre: 'Sin Foto R2', precio: 15_000, stock: 2 });
    (t.env.FOTOS as any).objetos.delete(`fotos/${idSinR2}.jpg`);
    const idBanda = await alta(5, { codigo: 'ED-800005', nombre: 'Banda Roja', precio: 15_000, stock: 2 });
    t.db.prepare("update productos set destino = 'banda' where id = ?").run(idBanda);
    const idSinStock = await alta(6, { codigo: 'ED-800006', nombre: 'Agotada', precio: 15_000, stock: 0 });
    const idDanado = await alta(7, { codigo: 'ED-800007', nombre: 'Dañada', precio: 15_000, stock: 2, estado_fisico: 'danado' });
    const idRopa = await alta(8, { codigo: 'ED-800008', nombre: 'Sudadera', categoria: 'ropa', precio: 20_000, stock: 2 });
    const idNike = await alta(9, { codigo: 'ED-800009', nombre: 'Gorra', marca: 'Nike', precio: 25_000, stock: 2 });
    const idPub = await alta(10, { codigo: 'ED-800010', nombre: 'Ya Publicada', precio: 20_000, stock: 2, portada_estado: 'lista' });
    t.db.prepare("insert into ml_publicaciones (producto_id, ml_item_id, estado, precio_ml, categoria_id, permalink, ultimo_error, publicado_en, actualizado_en) values (?, 'MLM777', 'activa', 24000, 'MLM1', '', '', '', '')").run(idPub);
    const idNormal = await alta(11, { codigo: 'ED-800011', nombre: 'Charola Blanca', precio: 12_000, stock: 2, portada_estado: 'lista', extra: png(1200, 1200) });

    // Permisos permitidos (incluye computadora sin PIN y capturista con editar_inventario=0).
    for (const correo of ['cajero@p.mx', 'cap-noedit@p.mx', 'comp@p.mx', 'aux@p.mx', 'sup@p.mx', DUENO]) {
      assert.equal((await leer('/api/ml/piso/resumen', correo)).status, 200, `resumen ${correo}`);
      const r = await pedir('/api/ml/piso/confirmar', { codigo: 'ED-800011' }, correo);
      assert.equal(r.status, 200, `confirmar ${correo}`);
    }
    // Roles excluidos y sucursal reciben 403.
    for (const correo of ['fep@p.mx', 'rev@p.mx', 'inv@p.mx', 'salk@p.mx']) {
      assert.equal((await leer('/api/ml/piso/resumen', correo)).status, 403, `resumen denegado ${correo}`);
      assert.equal((await pedir('/api/ml/piso/confirmar', { codigo: 'ED-800011' }, correo)).status, 403, `confirmar denegado ${correo}`);
    }
    // #1161: a la sucursal se le dice por qué (la pantalla avisa «solo para Soledad», no «revisa la conexión»).
    for (const ruta of ['/api/ml/piso/resumen', '/api/ml/piso/mias']) {
      const r = await leer(ruta, 'salk@p.mx');
      assert.equal(r.status, 403, ruta);
      assert.equal(((await r.json()) as any).motivo_codigo, 'sucursal', ruta);
    }

    // confirmar-existencia también respeta la corrección en cuentas.ts para capturista.
    assert.equal((await pedir(`/api/piezas/${idNormal}/confirmar-existencia`, { codigo: 'ED-800011', esperado: 2 }, 'cap-edit@p.mx')).status, 200);
    assert.equal((await pedir(`/api/piezas/${idNormal}/confirmar-existencia`, { codigo: 'ED-800011', esperado: 2 }, 'cap-noedit@p.mx')).status, 403);

    // Todos los rechazos devuelven no aplica y dejan existencia_confirmada_en = null.
    const rechazos: Array<[string, string, number, string | null]> = [
      ['093539020564', 'upc', 422, null],
      ['NO-VALIDO', 'codigo_invalido', 422, null],
      ['ED-999999', 'no_encontrada', 404, null],
      ['ED-800002', 'precio_bajo', 422, id65],
      ['ED-800003', 'sin_imagen', 422, idSinKey],
      ['ED-800004', 'sin_imagen', 422, idSinR2],
      ['ED-800005', 'banda', 422, idBanda],
      ['ED-800006', 'sin_stock', 422, idSinStock],
      ['ED-800007', 'grado', 422, idDanado],
      ['ED-800008', 'ropa', 422, idRopa],
      ['ED-800009', 'politica', 422, idNike],
      ['ED-800010', 'ya_publicada', 422, idPub],
    ];
    for (const [codigo, motivo, status, id] of rechazos) {
      const res = await pedir('/api/ml/piso/confirmar', { codigo }, 'cajero@p.mx');
      assert.equal(res.status, status, `${codigo} -> status`);
      const d = await res.json() as any;
      assert.equal(d.ok, false);
      assert.equal(d.aplica, false);
      assert.equal(d.motivo_codigo, motivo);
      if (id) {
        assert.equal((t.db.prepare('select existencia_confirmada_en as e from productos where id = ?').get(id) as any).e, null, `${codigo} sin confirmar`);
      }
    }

    // Producto de $70 (+20% = $84, a $16 de $100): sí aplica, se confirma y se ajusta a $100 en vista y publicación.
    const ok70 = await pedir('/api/ml/piso/confirmar', { codigo: '800001' }, 'cajero@p.mx');
    assert.equal(ok70.status, 200);
    const d70 = await ok70.json() as any;
    assert.equal(d70.ok, true);
    assert.equal(d70.aplica, true);
    assert.equal(d70.ajustada_a_100, true);
    assert.equal(d70.precio_ml_base, 10_000);
    assert.equal(d70.precio_con_comision, 8_400);

    const resumen = await (await leer('/api/ml/piso/resumen', 'cajero@p.mx')).json() as any;
    assert.equal(resumen.confirmadas_total, 2);
    assert.equal(resumen.confirmadas_hoy, 2);

    const vista = await (await pedir('/api/ml/lote/vista', { precio_minimo: 10_000, limite: 10, solo_con_portada: true, solo_confirmadas: true })).json() as any;
    const item70 = vista.piezas.find((x: any) => x.id === id70);
    assert.ok(item70, 'pieza de $70 aparece en vista del lote');
    assert.equal(item70.precio_ml_estimado, 10_000);
    assert.equal(item70.ajustada_a_100, true);

    const pub = await (await pedir('/api/ml/lote/publicar', { precio_minimo: 10_000, limite: 10, solo_con_portada: true, solo_confirmadas: true })).json() as any;
    assert.equal(pub.publicadas.find((x: any) => x.id === id70)?.precio_ml, 10_000);
  } finally { t.db.close(); }
});

test('#1086 /api/ml/piso/mias y /quitar: cada quien ve y borra lo suyo, gerencia todo; cambiar existencia y reconfirmar', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  const { t, pedir, leer, alta } = await prepararTienda();
  try {
    assert.equal(permitidaParaVendedor('/api/ml/piso/mias', 'GET'), true);
    assert.equal(permitidaParaVendedor('/api/ml/piso/quitar', 'POST'), true);
    for (const [correo, roles, edit] of [['cajero@p.mx', 'cajero', 0], ['cap-edit@p.mx', 'capturista', 1], ['fep@p.mx', 'finanzas', 1]] as const) {
      t.db.prepare('insert into usuarios (correo, nombre, roles, activo, editar_inventario, caja, tienda, creado_en, actualizado_en) values (?, ?, ?, 1, ?, \'\', \'soledad\', \'\', \'\')')
        .run(correo, correo, roles, edit);
    }
    const idA = await alta(1, { codigo: 'ED-810001', precio: 15_000, stock: 3 });
    const idB = await alta(2, { codigo: 'ED-810002', precio: 15_000, stock: 2 });
    assert.equal((await pedir('/api/ml/piso/confirmar', { codigo: 'ED-810001' }, 'cap-edit@p.mx')).status, 200);
    assert.equal((await pedir('/api/ml/piso/confirmar', { codigo: 'ED-810002' }, 'cajero@p.mx')).status, 200);

    const mias = async (correo: string) => await (await leer('/api/ml/piso/mias', correo)).json() as any;
    const cap = await mias('cap-edit@p.mx');
    assert.deepEqual(cap.piezas.map((p: any) => p.id), [idA]);
    assert.equal(cap.puede_editar, true);
    assert.equal((await mias('cajero@p.mx')).puede_editar, false);
    assert.equal((await mias(DUENO)).piezas.length, 2, 'gerencia ve todo');
    assert.equal((await leer('/api/ml/piso/mias', 'fep@p.mx')).status, 403);

    // Cambiar existencia (ruta de siempre, auditada) borra la confirmación por el trigger; /piso la vuelve a confirmar.
    assert.equal((await pedir(`/api/piezas/${idA}/existencia`, { id: crypto.randomUUID(), fijar_a: 5, esperado: 3, motivo: 'correccion' }, 'cap-edit@p.mx')).status, 200);
    assert.equal((await mias('cap-edit@p.mx')).piezas.length, 0);
    assert.equal((await pedir(`/api/piezas/${idA}/confirmar-existencia`, { codigo: 'ED-810001', esperado: 5 }, 'cap-edit@p.mx')).status, 200);
    assert.equal((await mias('cap-edit@p.mx')).piezas[0].stock, 5);
    // El cajero no cambia existencia.
    assert.equal((await pedir(`/api/piezas/${idB}/existencia`, { id: crypto.randomUUID(), fijar_a: 1, esperado: 2, motivo: 'correccion' }, 'cajero@p.mx')).status, 403);

    // Borrar: lo ajeno no, lo propio sí, sin tocar la existencia; gerencia cualquiera.
    assert.equal((await pedir('/api/ml/piso/quitar', { id: idB }, 'cap-edit@p.mx')).status, 404);
    assert.equal((await pedir('/api/ml/piso/quitar', { id: idA }, 'cap-edit@p.mx')).status, 200);
    assert.deepEqual({ ...t.db.prepare('select stock, existencia_confirmada_en as e, existencia_confirmada_por as p from productos where id = ?').get(idA) as object }, { stock: 5, e: null, p: null });
    assert.equal((await pedir('/api/ml/piso/quitar', { id: idB })).status, 200);
    assert.equal((await mias(DUENO)).piezas.length, 0);
  } finally { t.db.close(); }
});

test('#1254 una pieza y el lote proponen el mismo precio: lista − %, y tienda + % solo sin precio de lista', async (t0) => {
  t0.after(() => { globalThis.fetch = fetchReal; });
  // Con producto de catálogo sin precio de referencia: la pieza 3.
  const { t, pedir, alta } = await prepararTienda({
    catalogoPorUpc: { '093539020564': { id: 'MLM777111', name: 'Muñeco Stitch', domain_id: 'MLM-TOYS', gtin: '093539020564', buy_box: null } },
  });
  try {
    const casos = [
      { n: 1, nombre: 'Cafetera Hamilton Beach', lista: 60_000, esperado: 48_000 },
      { n: 2, nombre: 'Lámpara Mainstays', lista: 0, esperado: 32_000 },   // tienda + 20 % = $300: banda muerta, sube a $320
      { n: 3, nombre: 'Muñeco Stitch', lista: 60_000, esperado: 48_000, upc: '093539020564' },
    ];
    for (const c of casos) {
      const id = await alta(c.n, { nombre: c.nombre, precio: 25_000, stock: 4, upc: c.upc, portada_estado: 'lista', extra: png(1200, 1200) });
      t.db.prepare('update productos set precio_lista = ? where id = ?').run(c.lista, id);
      const una = await (await pedir(`/api/ml/preparar/${id}`, { sin_ia: true })).json() as any;
      const lote = await (await pedir('/api/ml/lote/publicar', { ids: [id] })).json() as any;
      assert.equal(lote.publicadas.length, 1, JSON.stringify(lote));
      assert.deepEqual([una.propuesta.precio_ml, lote.publicadas[0].precio_ml], [c.esperado, c.esperado], c.nombre);
    }
  } finally { t.db.close(); }
});
