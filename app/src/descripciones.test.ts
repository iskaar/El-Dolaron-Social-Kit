// node --test src/descripciones.test.ts
// Descripción por pieza (#723): las 20 muestras de /cm, con Claude simulado (ninguna llamada de pago).
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO } from './prueba-d1.ts';
import { conClaude, tipoDeFoto } from './analisis.ts';
import { MAXIMO_MUESTRAS, procesarDescripciones, revisarCaracteristicas, revisarDescripcion } from './descripciones.ts';
import { descripcionPorDefecto } from './mercadolibre.ts';

const RUTA = '/api/cm/descripciones';
const TEXTO = 'Figura de Bluey que habla cuando se le aprieta la panza. Sirve para que los niños jueguen a conversar con ella.';
const respuestaDe = (descripcion: string, extra: Record<string, unknown> = {}) => Response.json({
  stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ descripcion }) }], usage: { input_tokens: 1000, output_tokens: 200 }, ...extra,
});

type Tienda = ReturnType<typeof tienda>;
interface Alta { nombre?: string; categoria?: string; estado_fisico?: string; stock?: number; foto?: boolean; upc?: string; extra?: string }
async function alta(t: Tienda, n: number, a: Alta = {}): Promise<string> {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const llave = a.foto === false ? '' : `fotos/${id}.jpg`;
  if (llave) await t.env.FOTOS.put(llave, new Uint8Array([255, 216, 255, 224, n]));
  t.db.prepare(`insert into productos (id, codigo, nombre, marca, categoria, precio, stock, estado_fisico, estado_analisis, destino, foto_key, upc, semana_ingreso, creado_en, actualizado_en)
    values (?, ?, ?, 'Marca', ?, 34567, ?, ?, 'listo', 'etiqueta', ?, ?, 'S50', '', 'sin-tocar')`)
    .run(id, `ED-9${String(n).padStart(5, '0')}`, a.nombre ?? `Pieza ${n}`, a.categoria ?? 'juguetes', a.stock ?? 1, a.estado_fisico ?? 'nuevo', llave, a.upc ?? null);
  if (a.extra) t.db.exec(`update productos set ${a.extra} where id = '${id}'`);
  return id;
}

/** Sustituye a api.anthropic.com; cualquier otra salida a internet rompe la prueba. */
function claude(ctx: TestContext, t: Tienda, contestar: (texto: string, cuerpo: any) => Response | Promise<Response> = () => respuestaDe(TEXTO)) {
  t.env.ANTHROPIC_API_KEY = 'llave-de-prueba';
  const cuerpos: any[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    assert.match(String(url), /api\.anthropic\.com/);
    const cuerpo = JSON.parse(String(init!.body));
    cuerpos.push(cuerpo);
    return contestar(cuerpo.messages[0].content.at(-1).text, cuerpo);
  });
  return cuerpos;
}
const generar = (t: Tienda, corrida: string = crypto.randomUUID()) => t.pedir(RUTA, { corrida });
const fila = (t: Tienda, id: string) => ({ ...t.db.prepare('select descripcion, descripcion_estado, actualizado_en, modificado_por from productos where id = ?').get(id) }) as Record<string, unknown>;

test('un toque hace 20 borradores como máximo, de piezas variadas con foto y existencia, y suma tokens y costo', async (ctx) => {
  const t = tienda();
  const cuerpos = claude(ctx, t);
  t.db.exec("insert into manifiesto (upc, descripcion, departamento, precio_usd, actualizado_en) values ('630509999', 'BLUEY CHAT MATES FIG', 'TOYS', 98765, '')");
  const conUpc = await alta(t, 1, { categoria: 'mascotas', upc: '0630509999' });
  for (let n = 2; n <= 30; n += 1) await alta(t, n, { categoria: n % 2 ? 'juguetes' : 'hogar' });
  const danada = await alta(t, 31, { estado_fisico: 'danado' });
  const liquidacion = await alta(t, 32, { estado_fisico: 'liquidacion' });
  // Las que no tocan: sin foto, sin existencia, grado D, ajena, por aprobar y sin analizar.
  const fuera = [await alta(t, 40, { categoria: 'ropa', foto: false }), await alta(t, 41, { categoria: 'electronica', stock: 0 }), await alta(t, 42, { estado_fisico: 'caducado' }),
    await alta(t, 43, { categoria: 'belleza', extra: "propietario = 'fep'" }), await alta(t, 44, { categoria: 'deportes', extra: 'por_aprobar = 1' }),
    await alta(t, 45, { categoria: 'otros', extra: "estado_analisis = 'error'" })];

  const { status, cuerpo } = await generar(t);
  assert.equal(status, 200, JSON.stringify(cuerpo));
  assert.equal(MAXIMO_MUESTRAS, 20);
  assert.equal(cuerpos.length, 20);
  assert.equal(cuerpo.piezas.length, 20);
  assert.equal(cuerpo.en_curso, false);
  assert.ok(cuerpo.fin);
  const ids = cuerpo.piezas.map((p: any) => p.id);
  assert.equal(new Set(ids).size, 20);
  for (const id of [conUpc, danada, liquidacion]) assert.ok(ids.includes(id), 'cada categoría y cada grado que se ofrece sale al menos una vez');
  for (const id of fuera) assert.ok(!ids.includes(id));

  // 20 × (1000 × US$0.10 + 200 × US$0.50) / 1,000,000
  assert.deepEqual(cuerpo.total, { con_texto: 20, tokens_entrada: 20_000, tokens_salida: 4_000, costo_usd: 0.004 });
  assert.equal(cuerpo.piezas[0].costo_usd, 0.0002);
  assert.equal(cuerpo.modelo, 'claude-haiku-5-5');
  assert.deepEqual(fila(t, danada), { descripcion: TEXTO, descripcion_estado: 'borrador', actualizado_en: 'sin-tocar', modificado_por: '' });
  assert.equal((t.db.prepare("select count(*) as n from productos where descripcion <> ''").get() as { n: number }).n, 20);

  // Lo que se le manda al modelo: Haiku, la foto, el texto del proveedor sin importar los ceros del UPC, el grado, y nunca el precio.
  assert.ok(cuerpos.every((c) => c.model === 'claude-haiku-5-5' && c.messages[0].content[0].type === 'image'));
  const textos = cuerpos.map((c) => c.messages[0].content.at(-1).text as string);
  assert.match(textos.find((x) => /Pieza 1\./.test(x))!, /Texto del proveedor: BLUEY CHAT MATES FIG\.\nDepartamento del proveedor: TOYS/);
  assert.match(textos.find((x) => /Pieza 31\./.test(x))!, /Grado B · Dañado: no es nueva/);
  assert.match(textos.find((x) => /Pieza 32\./.test(x))!, /Grado C · Liquidación: no es nueva/);
  assert.equal(textos.filter((x) => /no es nueva/.test(x)).length, 2);
  assert.doesNotMatch(JSON.stringify(textos), /345|987/, 'ni el precio de la tienda ni el del proveedor');

  // La pantalla los vuelve a leer sin generar nada.
  const leido = await t.pedir(RUTA, undefined, 'GET');
  assert.deepEqual(leido.cuerpo, cuerpo);
  assert.equal(cuerpos.length, 20);
});

test('el fallo de una pieza no tira el resto; lo rechazado no se guarda pero sus tokens sí se cobran', async (ctx) => {
  const t = tienda();
  const errores = ctx.mock.method(console, 'warn', () => {});
  claude(ctx, t, (texto) => {
    if (texto.includes('Pieza 1.')) return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'imagen ilegible' } }, { status: 400 });
    if (texto.includes('Pieza 2.')) return respuestaDe('Figura de juguete a solo $99.');
    if (texto.includes('Pieza 3.')) return respuestaDe('', { stop_reason: 'refusal', content: [] });
    return respuestaDe(TEXTO);
  });
  const [error, precio, rechazo, buena, sinFoto] = [await alta(t, 1), await alta(t, 2), await alta(t, 3), await alta(t, 4), await alta(t, 5)];
  await t.env.FOTOS.delete(`fotos/${sinFoto}.jpg`);
  const { status, cuerpo } = await generar(t);
  assert.equal(status, 200);
  const de = (id: string) => cuerpo.piezas.find((p: any) => p.id === id);
  assert.match(de(error).error, /imagen ilegible/);
  assert.equal(de(error).costo_usd, 0);
  assert.equal(de(precio).error, 'Se descartó: habla de precio u ofertas.');
  assert.equal(de(precio).tokens_entrada, 1000);
  assert.match(de(rechazo).error, /refusal/);
  assert.equal(de(rechazo).tokens_salida, 200);
  assert.equal(de(sinFoto).error, 'No se encontró la foto.');
  assert.equal(de(buena).descripcion, TEXTO);
  assert.deepEqual(cuerpo.total, { con_texto: 1, tokens_entrada: 3000, tokens_salida: 600, costo_usd: 0.0006 });
  for (const id of [error, precio, rechazo, sinFoto]) assert.deepEqual([fila(t, id).descripcion, fila(t, id).descripcion_estado], ['', null]);
  assert.equal(errores.mock.callCount(), 4);
});

test('doble toque: el mismo id no genera dos veces y otro id espera a que termine', async (ctx) => {
  const t = tienda();
  let soltar!: () => void;
  const espera = new Promise<void>((ok) => { soltar = ok; });
  const cuerpos = claude(ctx, t, async () => { await espera; return respuestaDe(TEXTO); });
  for (let n = 1; n <= 45; n += 1) await alta(t, n);
  const corrida = crypto.randomUUID();
  const primero = generar(t, corrida);
  while (cuerpos.length < 5) await new Promise((ok) => setTimeout(ok, 5));

  const mismo = await generar(t, corrida);
  assert.deepEqual([mismo.status, mismo.cuerpo.en_curso, mismo.cuerpo.piezas.length], [200, true, 0]);
  const otro = await generar(t);
  assert.equal(otro.status, 409);
  assert.match(otro.cuerpo.error, /Ya se están generando/);
  soltar();
  const listo = await primero;
  assert.equal(cuerpos.length, 20);

  // El reintento después de terminar devuelve lo mismo; un toque nuevo hace otras 20 y el siguiente, las 5 que faltan.
  assert.deepEqual((await generar(t, corrida)).cuerpo, listo.cuerpo);
  assert.equal(cuerpos.length, 20);
  const segundo = await generar(t);
  const antes = new Set(listo.cuerpo.piezas.map((p: any) => p.id));
  assert.equal(segundo.cuerpo.piezas.length, 20);
  assert.ok(segundo.cuerpo.piezas.every((p: any) => !antes.has(p.id)));
  assert.equal((await generar(t)).cuerpo.piezas.length, 5);
  const vacia = await generar(t);
  assert.deepEqual([vacia.status, vacia.cuerpo.piezas.length, vacia.cuerpo.total.costo_usd], [200, 0, 0]);
  assert.equal(cuerpos.length, 45);
});

test('una corrida que se cortó no bloquea para siempre, y lo escrito por una persona no se pisa', async (ctx) => {
  const t = tienda();
  const id = await alta(t, 1);
  const escrita = await alta(t, 2, { extra: "descripcion = 'La escribió Isaac.', descripcion_estado = 'persona'" });
  claude(ctx, t, async () => {
    // Una persona la escribe mientras el modelo contesta.
    t.db.prepare("update productos set descripcion = 'A mano.', descripcion_estado = 'persona' where id = ?").run(id);
    return respuestaDe(TEXTO);
  });
  const cortada = (minutos: number) => t.db.prepare("insert or replace into config (clave, valor) values ('descripciones_muestra', ?)")
    .run(JSON.stringify({ corrida: crypto.randomUUID(), por: DUENO, modelo: 'x', inicio: new Date(Date.now() - minutos * 60_000).toISOString(), fin: null, piezas: [] }));
  cortada(1);
  assert.equal((await generar(t)).status, 409);
  cortada(4);
  assert.equal((await t.pedir(RUTA, undefined, 'GET')).cuerpo.en_curso, false);
  const { status, cuerpo } = await generar(t);
  assert.equal(status, 200);
  assert.deepEqual(cuerpo.piezas.map((p: any) => p.id), [id]);
  assert.deepEqual([fila(t, id).descripcion, fila(t, id).descripcion_estado], ['A mano.', 'persona']);
  assert.equal(fila(t, escrita).descripcion, 'La escribió Isaac.');
});

test('solo gerencia; sin llave no arranca; el cliente y quien captura no ven nada', async (ctx) => {
  const t = tienda();
  const id = await alta(t, 1, { nombre: 'Figura Bluey' });
  assert.equal((await generar(t)).status, 409, 'sin llave de Claude');
  const cuerpos = claude(ctx, t);
  for (const malo of [undefined, 'x', 5, null]) assert.equal((await t.pedir(RUTA, { corrida: malo })).status, 400);
  assert.equal((await t.pedir(RUTA, {}, 'PUT')).status, 405);
  assert.deepEqual((await t.pedir(RUTA, undefined, 'GET')).cuerpo.corrida, null);
  assert.equal((await generar(t)).status, 200);
  assert.equal(cuerpos.length, 1);

  for (const rol of ['cajero', 'capturista', 'finanzas', 'auxiliar', 'supervisor', 'revendedora', 'inversionista']) {
    t.db.prepare("insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, ?, ?, 1, 'soledad', '', '')").run(`${rol}@prueba.mx`, rol, rol);
    t.env.DEV_USUARIO = `${rol}@prueba.mx`;
    assert.equal((await generar(t)).status, 403, rol);
    assert.equal((await t.pedir(RUTA, undefined, 'GET')).status, 403, rol);
  }
  t.env.DEV_USUARIO = 'capturista@prueba.mx';
  const config = await t.pedir('/api/config', undefined, 'GET');
  assert.equal(config.status, 200);
  assert.equal(config.cuerpo.descripciones_muestra, undefined);
  t.env.DEV_USUARIO = DUENO;
  assert.equal(cuerpos.length, 1);

  // Ni el catálogo público ni las listas del personal la traen todavía.
  t.env.HOST_PORTAL = 'caja.prueba';
  const publico = await t.pedir('/api/catalogo', undefined, 'GET');
  assert.equal(publico.status, 200);
  assert.ok(publico.cuerpo.piezas.some((p: any) => p.nombre === 'Figura Bluey'), JSON.stringify(publico.cuerpo).slice(0, 300));
  const ficha = await t.pedir('/api/catalogo?codigo=ED-900001', undefined, 'GET');
  assert.equal(ficha.status, 200);
  assert.ok(!JSON.stringify([publico.cuerpo, ficha.cuerpo]).includes(TEXTO));
  assert.equal(fila(t, id).descripcion, TEXTO);
});

test('revisarDescripcion: limpia y descarta precio, contacto, condición, afirmaciones médicas y lo que habla de la foto', () => {
  assert.equal(revisarDescripcion('  Sartén de hierro 🍳\n para   freír. '), 'Sartén de hierro para freír.');
  // Frases normales que no deben caer.
  for (const bien of ['Funda para teléfono con soporte.', 'Es usada para medir harina; pesa 2 kg.', 'Bote con cierre sellado de 1.5 L y 24 x 30 cm.', 'Adorno de Año Nuevo para la mesa.', 'Marco de madera para poner la foto de la familia.', 'Impresora: la imagen sale en papel adhesivo.']) {
    assert.equal(revisarDescripcion(bien), bien);
  }
  const malos: [string, RegExp][] = [
    ['', /no reconoció/], ['a'.repeat(501), /500 letras/],
    ['Cuesta $99.', /precio/], ['Vale 99 pesos.', /precio/], ['Está en oferta.', /precio/],
    ['Más en https://ejemplo.mx', /contacto/], ['Visita ejemplo.com', /contacto/], ['Llama al 444 123 4567.', /contacto/], ['Síguenos: @tienda', /contacto/],
    ['Licuadora nueva.', /condición/], ['Está sin usar.', /condición/], ['En excelente estado.', /condición/],
    ['Crema que alivia el dolor.', /médica/], ['Té con efecto terapéutico.', /médica/],
    // Los dos borradores que salieron así en el sandbox.
    ['La foto está muy borrosa y no permite distinguir la prenda.', /de la foto/], ['La pieza que se ve en la foto es un frasco de sal de mesa.', /de la foto/],
    ['Según los datos, es una playera talla M.', /de la foto/],
  ];
  for (const [texto, motivo] of malos) assert.throws(() => revisarDescripcion(texto), motivo, texto);
});

test('conClaude manda el formato real de la foto', async (ctx) => {
  const t = tienda();
  const cuerpos = claude(ctx, t);
  const b64 = (...bytes: number[]) => Buffer.from([...bytes, 0, 0, 0, 0, 0, 0]).toString('base64');
  const fotos = [b64(0xff, 0xd8, 0xff, 0xe0), b64(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a), b64(0x52, 0x49, 0x46, 0x46), Buffer.from('GIF89a......').toString('base64')];
  const tipos = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  assert.deepEqual(fotos.map(tipoDeFoto), tipos);
  await conClaude(fotos, t.env, 'x');
  assert.deepEqual(cuerpos[0].messages[0].content.slice(0, 4).map((c: any) => c.source.media_type), tipos);
});

/* ---------- Al capturar, llenar lo que existe y aprobar ---------- */

const borradores = async (t: Tienda) => (await t.pedir(`${RUTA}/borradores`, undefined, 'GET')).cuerpo;
const decidir = (t: Tienda, id: string, visto: string, texto: string) => t.pedir(`${RUTA}/revisar`, { piezas: [{ id, visto, texto }] });
const publica = async (t: Tienda, codigo: string) => (await t.pedir(`/api/catalogo?codigo=${codigo}`, undefined, 'GET')).cuerpo.piezas[0];

test('el cron escribe un borrador una sola vez, solo de lo capturado desde la migración', async (ctx) => {
  const t = tienda();
  const cuerpos = claude(ctx, t);
  const vieja = await alta(t, 1);
  const nueva = await alta(t, 2, { extra: "creado_en = '2999-01-01T00:00:00.000Z'" });
  const porAprobar = await alta(t, 3, { extra: "creado_en = '2999-01-01T00:00:00.000Z', por_aprobar = 1" });
  await procesarDescripciones(t.env);
  await procesarDescripciones(t.env);
  assert.equal(cuerpos.length, 1);
  assert.deepEqual([fila(t, nueva).descripcion, fila(t, nueva).descripcion_estado], [TEXTO, 'borrador']);
  for (const id of [vieja, porAprobar]) assert.equal(fila(t, id).descripcion, '');
});

test('si el proveedor está caído se reintenta; un texto descartado no se vuelve a cobrar', async (ctx) => {
  const t = tienda();
  ctx.mock.method(console, 'warn', () => {});
  let caido = true;
  const cuerpos = claude(ctx, t, () => (caido
    ? Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'saturado' } }, { status: 529, headers: { 'retry-after-ms': '1' } })
    : respuestaDe('A solo $99.')));
  await alta(t, 1, { extra: "creado_en = '2999-01-01T00:00:00.000Z'" });
  await procesarDescripciones(t.env);
  caido = false;
  const antes = cuerpos.length;
  await procesarDescripciones(t.env);
  await procesarDescripciones(t.env);
  assert.equal(cuerpos.length, antes + 1);
});

test('llenar lo que existe: por tandas, con tope, sin cobrar dos veces y con el costo medido', async (ctx) => {
  const t = tienda();
  const cuerpos = claude(ctx, t);
  for (let n = 1; n <= 8; n += 1) await alta(t, n);
  const antes = (await t.pedir(RUTA, undefined, 'GET')).cuerpo;
  assert.deepEqual([antes.pendientes, antes.costo_pieza_usd], [8, 0.0003]);
  for (const llenar of [0, 21, 1.5, 'todo']) assert.equal((await t.pedir(RUTA, { corrida: crypto.randomUUID(), llenar })).status, 400);
  const corrida = crypto.randomUUID();
  const tanda = (await t.pedir(RUTA, { corrida, llenar: 5 })).cuerpo;
  assert.deepEqual([tanda.piezas.length, tanda.pendientes, tanda.costo_pieza_usd], [5, 3, 0.0002]);
  assert.equal((await t.pedir(RUTA, { corrida, llenar: 5 })).cuerpo.piezas.length, 5);
  assert.equal(cuerpos.length, 5);
  assert.equal((await borradores(t)).total, 5);
});

test('el cliente y Mercado Libre ven solo lo aprobado; una persona no puede poner precio ni contacto', async (ctx) => {
  const t = tienda();
  claude(ctx, t);
  const id = await alta(t, 1, { nombre: 'Figura Bluey' });
  await generar(t);
  t.env.HOST_PORTAL = 'caja.prueba';
  const publico = async () => { const p = await publica(t, 'ED-900001'); t.env.HOST_PORTAL = undefined as never; return p; };
  const ver = async () => { t.env.HOST_PORTAL = 'caja.prueba'; return publico(); };
  const paraMl = () => descripcionPorDefecto(t.db.prepare('select nombre, marca, categoria, talla, estado_fisico, descripcion, descripcion_estado from productos where id = ?').get(id) as never);
  assert.equal((await ver()).descripcion, undefined);
  assert.ok(!paraMl().includes(TEXTO));

  // Nadie aprueba un texto que no leyó.
  assert.equal((await decidir(t, id, 'otro texto', 'otro texto')).cuerpo.fallas.length, 1);
  assert.equal((await decidir(t, id, TEXTO, TEXTO)).cuerpo.hechas, 1);
  assert.equal(fila(t, id).descripcion_estado, 'ia');
  assert.equal((await ver()).descripcion, TEXTO);
  assert.ok(paraMl().startsWith(TEXTO));
  assert.equal((await t.pedir(`/api/piezas/${id}`, undefined, 'GET')).cuerpo.pieza.descripcion_estado, 'ia');

  for (const malo of ['Solo $99.', 'Escribe al 444 123 4567.']) assert.equal((await decidir(t, id, TEXTO, malo)).cuerpo.fallas.length, 1, malo);
  const mia = 'Figura nueva que habla. Alivia el aburrimiento.';
  assert.equal((await decidir(t, id, TEXTO, mia)).cuerpo.hechas, 1);
  assert.deepEqual([fila(t, id).descripcion, fila(t, id).descripcion_estado], [mia, 'persona']);
  assert.equal((await decidir(t, id, mia, '')).cuerpo.hechas, 1);
  assert.deepEqual([fila(t, id).descripcion, fila(t, id).descripcion_estado], ['', null]);
  assert.equal((await borradores(t)).total, 0);
  assert.equal((await t.pedir(`${RUTA}/revisar`, { piezas: [] })).status, 400);

  t.db.prepare("insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values ('c@prueba.mx', 'c', 'capturista', 1, 'soledad', '', '')").run();
  t.env.DEV_USUARIO = 'c@prueba.mx';
  assert.equal((await decidir(t, id, '', 'Texto.')).status, 403);
});

/* ---------- Tarjeta de características (#891) ---------- */

test('revisarCaracteristicas: hasta 5, sin precio ni contacto; de la IA se cae el dato malo, a una persona se le dice', () => {
  assert.equal(revisarCaracteristicas(['Usa 2 pilas AA.', 'Cuesta $99', '', 'x'.repeat(61), 'Figura nueva', 'a', 'b', 'c', 'd', 'e']), JSON.stringify(['Usa 2 pilas AA', 'a', 'b', 'c', 'd']));
  assert.equal(revisarCaracteristicas(undefined), '');
  assert.equal(revisarCaracteristicas(['Figura nueva'], true), '["Figura nueva"]');
  for (const malos of [['Solo $99'], ['x'.repeat(61)], ['a', 'b', 'c', 'd', 'e', 'f']]) assert.throws(() => revisarCaracteristicas(malos, true), undefined, malos[0]);
});

test('una llamada escribe texto y datos; la tarjeta solo sale aprobada y con portada, y nunca va a Mercado Libre', async (ctx) => {
  const t = tienda();
  const datos = ['Usa dos pilas AA', 'Habla al apretarla'];
  const cuerpos = claude(ctx, t, () => Response.json({ stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 250 },
    content: [{ type: 'text', text: JSON.stringify({ descripcion: TEXTO, caracteristicas: datos }) }] }));
  const id = await alta(t, 1, { nombre: 'Figura Bluey' });
  const corrida = (await generar(t)).cuerpo;
  assert.equal(cuerpos.length, 1);
  assert.deepEqual(corrida.piezas[0].caracteristicas, datos);
  assert.deepEqual((await borradores(t)).piezas[0].caracteristicas, datos);
  const guardado = () => t.db.prepare('select caracteristicas, caracteristicas_estado from productos where id = ?').get(id) as { caracteristicas: string; caracteristicas_estado: string };
  assert.equal(guardado().caracteristicas_estado, 'borrador');
  const publico = async (ruta = '/api/catalogo?codigo=ED-900001') => {
    t.env.HOST_PORTAL = 'caja.prueba';
    const r = await t.pedirTexto(ruta);
    t.env.HOST_PORTAL = undefined as never;
    return r;
  };
  const pieza = async () => JSON.parse((await publico()).texto).piezas[0];
  await t.env.FOTOS.put(`extras/${id}/01.jpg`, new Uint8Array([255, 216, 255, 1]));
  t.db.prepare("update productos set portada_estado = 'lista' where id = ?").run(id);
  assert.equal((await pieza()).caracteristicas, undefined, 'un borrador no sale');

  const aprobar = (visto: string[], nuevo: string[]) => t.pedir(`${RUTA}/revisar`, { piezas: [{ id, visto: TEXTO, texto: TEXTO, datos_visto: visto, datos: nuevo }] });
  assert.equal((await aprobar(['otro'], datos)).cuerpo.fallas.length, 1);
  assert.equal((await aprobar(datos, ['Solo $99'])).cuerpo.fallas.length, 1);
  assert.equal((await aprobar(datos, datos)).cuerpo.hechas, 1);
  assert.equal(guardado().caracteristicas_estado, 'ia');
  assert.equal((await borradores(t)).total, 0);
  assert.deepEqual((await pieza()).caracteristicas, datos);
  assert.match((await pieza()).tarjeta_foto, /\/api\/catalogo\/portada\/ED-900001$/);
  assert.equal((await publico('/api/catalogo/portada/ED-900001')).status, 200);
  assert.equal((await t.pedirTexto(`/api/foto/${id}?portada=1`)).status, 200);
  assert.ok(!descripcionPorDefecto(t.db.prepare('select * from productos where id = ?').get(id) as never).includes('pilas'));
  assert.deepEqual([...t.env.FOTOS.objetos.keys()].filter((k) => k.startsWith(`extras/${id}/`)), [`extras/${id}/01.jpg`], 'nada nuevo en extras/');

  // Sin portada aprobada no hay tarjeta ni foto de portada.
  t.db.prepare("update productos set portada_estado = 'revisar' where id = ?").run(id);
  assert.equal((await pieza()).caracteristicas, undefined);
  assert.equal((await publico('/api/catalogo/portada/ED-900001')).status, 404);
  assert.equal((await t.pedirTexto(`/api/foto/${id}?portada=1`)).status, 404);

  // Una persona los corrige; una pantalla vieja que no manda datos no los borra.
  assert.equal((await aprobar(datos, ['Figura nueva'])).cuerpo.hechas, 1);
  assert.deepEqual({ ...guardado() }, { caracteristicas: '["Figura nueva"]', caracteristicas_estado: 'persona' });
  assert.equal((await decidir(t, id, TEXTO, TEXTO)).cuerpo.hechas, 1);
  assert.equal(guardado().caracteristicas, '["Figura nueva"]');
  assert.equal((await aprobar(['Figura nueva'], [])).cuerpo.hechas, 1);
  assert.deepEqual({ ...guardado() }, { caracteristicas: '', caracteristicas_estado: null });
});
