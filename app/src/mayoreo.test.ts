// node --test src/mayoreo.test.ts
// Cajas de mayoreo (#1134): un bulto con destino 'mayoreo' que se queda abierto, con tamaño y precio fijos. Se arma, se publica (queda
// congelada y sale en el sitio con su manifiesto) y regresa a piso despublicándola o cancelándola. Nunca se cierra ni se recibe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { catalogoPublico } from './catalogo.ts';
import { validarEnMano } from './venta-en-mano.ts';
import { bultosDelReto, configRetos } from './retos.ts';
import { TOPE_DESCUENTO } from '../public/venta.js';
import { TAMANOS, MAX_IGUALES, TOPE_POR_TAMANO, DIAS_AVISO, CONFIRMA_CADUCIDAD, ahorroDe, faltasDe, dicePoco } from '../public/mayoreo-tamanos.js';

const CAPTURISTA = 'cap@prueba.mx';
const uuid = () => crypto.randomUUID();
type Tamano = keyof typeof TAMANOS;

/** Una tienda con capturista y `n` productos surtidos ED-0001xx de $105, con marca, foto y nombre legible (3 unidades de cada uno llenan una caja al centro de su rango). */
function montar(n = 40) {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'Cap', 'capturista', 1, '', '', '')`).run(CAPTURISTA);
  const ids: string[] = [];
  for (let i = 0; i < n; i += 1) {
    ids.push(uuid());
    t.db.prepare(`insert into productos (id, codigo, nombre, marca, categoria, precio, precio_lista, estado_fisico, estado_analisis, foto_key, stock, semana_ingreso, creado_en, actualizado_en)
      values (?, ?, ?, 'Threshold', 'hogar', 10500, ?, ?, 'listo', ?, 9, 'S40', '', '')`)
      .run(ids[i], `ED-0001${String(i).padStart(2, '0')}`, `Pieza tipo ${i}`, i === 0 ? 40000 : 0, i === 0 ? 'danado' : 'A', `fotos/${i}.jpg`);
  }
  const como = (correo: string) => (ruta: string, cuerpo?: unknown, metodo = 'POST') => {
    (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo;
    return t.pedir(ruta, cuerpo, metodo);
  };
  const dueno = como(DUENO), cap = como(CAPTURISTA);
  const codigo = (i: number) => `ED-0001${String(i).padStart(2, '0')}`;
  const abrir = (tamano: unknown, quien = cap, extra: Record<string, unknown> = {}) => quien('/api/bultos', { id: uuid(), destino: 'mayoreo', tamano, ...extra });
  const meter = (folio: string, cod: string, cantidad = 1, quien = cap) => quien(`/api/bultos/${folio}/piezas`, { id: uuid(), codigo: cod, cantidad });
  /** Una caja con `piezas` unidades (3 de cada producto, desde el producto `desde`), sin publicar. */
  const armar = async (tamano: Tamano = 'chica', { piezas = TAMANOS[tamano].piezas, desde = 0 } = {}) => {
    const r = await abrir(tamano);
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    const folio = r.cuerpo.folio as string;
    for (let i = 0, quedan = piezas; quedan > 0; i += 1, quedan -= MAX_IGUALES) {
      const p = await meter(folio, codigo(desde + i), Math.min(MAX_IGUALES, quedan));
      assert.equal(p.status, 201, JSON.stringify(p.cuerpo));
    }
    return folio;
  };
  const publicar = (folio: string, quien = cap, cuerpo: unknown = { sin_caducidad: true }) => quien(`/api/bultos/${folio}/publicar`, cuerpo);
  const ver = async (folio: string) => (await cap(`/api/bultos/${folio}`, undefined, 'GET')).cuerpo;
  const publico = async (ruta: string) => (await catalogoPublico(new Request(`https://dolarones.eldolaron.com${ruta}`), t.env, new URL(`https://dolarones.eldolaron.com${ruta}`)))!;
  const cajas = async () => ((await (await publico('/api/catalogo/cajas')).json()) as { cajas: any[] }).cajas;
  const stock = (i: number) => (t.db.prepare('select stock from productos where id = ?').get(ids[i]) as { stock: number }).stock;
  return { ...t, ids, dueno, cap, codigo, abrir, meter, armar, publicar, ver, publico, cajas, stock };
}

test('tamaños: centavos enteros, entre más grande más barata la pieza, y ninguno pasa del tope de descuento en todo su rango de valor', () => {
  const lista = Object.values(TAMANOS);
  assert.deepEqual(Object.keys(TAMANOS), ['chica', 'mediana', 'grande']);
  for (const t of lista) {
    assert.match(t.nombre, /^Caja /); assert.match(t.plural, /^cajas /);
    for (const n of [t.piezas, t.valor_min, t.valor_max, t.precio]) assert.ok(Number.isInteger(n) && n > 0, `${t.nombre}: ${n}`);
    assert.ok(t.valor_min < t.valor_max && t.precio < t.valor_min, t.nombre);
    // El ahorro más chico es en el fondo del rango y el más grande en el tope: ahí es donde podría pasarse.
    assert.ok(ahorroDe(t.valor_min, t.precio) >= 1, t.nombre);
    assert.ok(ahorroDe(t.valor_min, t.precio) <= TOPE_DESCUENTO, `${t.nombre} en el fondo: ${ahorroDe(t.valor_min, t.precio)} %`);
    assert.ok((t.valor_max - t.precio) * 100 <= TOPE_DESCUENTO * t.valor_max, `${t.nombre} en el tope: ${((t.valor_max - t.precio) * 100) / t.valor_max} %`);
  }
  assert.deepEqual(lista.map((t) => ahorroDe(t.valor_min, t.precio)), [35, 40, 45]);
  const porPieza = lista.map((t) => t.precio / t.piezas);
  assert.ok(porPieza[0] > porPieza[1] && porPieza[1] > porPieza[2], porPieza.join(' > '));
  assert.ok(lista[0].piezas < lista[1].piezas && lista[1].piezas < lista[2].piezas);
});

test('ahorroDe: % entero hacia abajo, y 0 si el precio no baja del valor', () => {
  assert.equal(ahorroDe(315_000, 195_000), 38);
  assert.equal(ahorroDe(300_001, 195_000), 35);
  assert.equal(ahorroDe(195_000, 195_000), 0);
  assert.equal(ahorroDe(100, 195_000), 0);
  assert.equal(ahorroDe(0, 0), 0);
});

test('abrir: gerencia y capturista, siempre desde Soledad, con tamaño; reintentar con el mismo id devuelve la misma caja', async () => {
  const m = montar(1);
  for (const tamano of [undefined, '', 'enorme', 30, null]) assert.equal((await m.abrir(tamano)).status, 400, String(tamano));
  const id = uuid();
  const r = await m.cap('/api/bultos', { id, destino: 'mayoreo', tamano: 'chica' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const { folio } = r.cuerpo;
  assert.match(folio, /^BU-[A-HJ-NP-Z2-9]{5}$/);
  assert.equal(r.cuerpo.estado, 'abierto');
  assert.deepEqual([r.cuerpo.origen, r.cuerpo.destino, r.cuerpo.destino_nombre, r.cuerpo.etiqueta.destino], ['soledad', 'mayoreo', 'Mayoreo', 'Mayoreo']);
  // #1134: la etiqueta de la caja trae el tamaño y la URL de su página en el sitio, para el QR.
  assert.deepEqual([r.cuerpo.etiqueta.tamano, r.cuerpo.etiqueta.qr], ['Caja chica', `https://eldolaron.com/mayoreo?caja=${folio}`]);
  assert.deepEqual(r.cuerpo.mayoreo, { tamano: 'chica', nombre: 'Caja chica', piezas_meta: 30, valor_min: 300_000, valor_max: 330_000, precio: 195_000,
    publicada: false, publicada_en: null, dias: 0, avisar: false, faltas: ['Faltan 30 piezas: lleva 0 de 30.', 'Faltan $3,000.00 de valor en tienda: lleva $0.00 y va de $3,000.00 a $3,300.00.'] });
  const otra = await m.cap('/api/bultos', { id, destino: 'mayoreo', tamano: 'chica' });
  assert.deepEqual([otra.status, otra.cuerpo.folio], [200, folio]);
  assert.equal((await m.cap('/api/bultos', { id, destino: 'mayoreo', tamano: 'grande' })).status, 409, 'el mismo id con otro tamaño no es un reintento');
  assert.equal((await m.dueno('/api/bultos', { id, destino: 'mayoreo', tamano: 'chica' })).status, 409, 'ni de otra persona');
  // Gerencia puede armar bultos desde una sucursal, pero una caja de mayoreo sale de Soledad aunque mande otro origen.
  const deGerencia = await m.abrir('mediana', m.dueno, { origen: 'salk' });
  assert.deepEqual([deGerencia.status, deGerencia.cuerpo.origen], [201, 'soledad']);
  assert.equal((m.db.prepare('select count(*) as n from bultos').get() as { n: number }).n, 2);
  assert.equal((m.db.prepare('select count(*) as n from bulto_mayoreo').get() as { n: number }).n, 2);
});

test('las cajas de mayoreo tienen su lista aparte: no salen en bultos abiertos, en camino ni esperados', async () => {
  const m = montar();
  const caja = await m.armar();
  const deSucursal = (await m.cap('/api/bultos', { id: uuid(), destino: 'salk' })).cuerpo;
  const bulto = deSucursal.folio as string;
  // #1134: el bulto de sucursal no lleva QR: su etiqueta sale igual que antes.
  assert.ok(!('qr' in deSucursal.etiqueta) && !('tamano' in deSucursal.etiqueta));
  const folios = async (ruta: string, quien = m.cap) => ((await quien(ruta, undefined, 'GET')).cuerpo as unknown as { folio: string }[]).map((b) => b.folio);
  assert.deepEqual(await folios('/api/bultos'), [bulto]);
  assert.deepEqual(await folios('/api/bultos?estado=abierto'), [bulto]);
  assert.deepEqual(await folios('/api/bultos?mayoreo=1'), [caja]);
  await m.publicar(caja);
  assert.deepEqual(await folios('/api/bultos'), [bulto]);
  assert.deepEqual(await folios('/api/bultos?mayoreo=1'), [caja]);
  assert.deepEqual(await folios('/api/bultos/entrantes', m.dueno), []);
  await m.cap(`/api/bultos/${caja}/cancelar`, {});
  assert.deepEqual(await folios('/api/bultos?mayoreo=1'), [], 'cancelada ya no está viva');
});

test(`tope: máximo ${TOPE_POR_TAMANO} cajas vivas por tamaño, publicadas o no; el rechazo dice cuáles son y cancelar una libera el lugar`, async () => {
  const m = montar();
  const a = await m.armar('chica'), b = (await m.abrir('chica')).cuerpo.folio as string;
  await m.publicar(a);
  const tercera = await m.abrir('chica');
  assert.equal(tercera.status, 409);
  assert.equal(tercera.cuerpo.error, `Ya hay 2 cajas chicas sin vender (${a}, ${b}) y el máximo es 2. Vende una o regrésala a piso antes de abrir otra.`);
  assert.equal((m.db.prepare('select count(*) as n from bultos').get() as { n: number }).n, 2, 'el rechazo no deja un bulto a medias');
  assert.equal((await m.abrir('mediana')).status, 201, 'el tope es por tamaño');
  assert.equal((await m.cap(`/api/bultos/${a}/cancelar`, {})).status, 200);
  // Dos personas a la vez por el único lugar libre: entra una sola.
  const carrera = await Promise.all([m.abrir('chica'), m.abrir('chica', m.dueno)]);
  assert.deepEqual(carrera.map((r) => r.status).sort(), [201, 409]);
  assert.equal((m.db.prepare(`select count(*) as n from bulto_mayoreo x join bultos b on b.id = x.bulto_id where x.tamano = 'chica' and b.estado = 'abierto'`).get() as { n: number }).n, 2);
});

test('una caja de mayoreo nunca se cierra ni se recibe: lo rechaza el código y, por si acaso, la base', async () => {
  const m = montar();
  const folio = await m.armar();
  for (const publicada of [false, true]) {
    if (publicada) assert.equal((await m.publicar(folio)).status, 200);
    const cerrar = await m.cap(`/api/bultos/${folio}/cerrar`, {});
    assert.deepEqual([cerrar.status, cerrar.cuerpo.error], [409, 'Una caja de mayoreo no se cierra ni viaja: se publica.']);
    for (const r of [await m.dueno('/api/bultos/recibir', { folio }), await m.dueno(`/api/bultos/entrantes?folio=${folio}`, undefined, 'GET'), await m.dueno('/api/bultos/revisado', { folio })])
      assert.deepEqual([r.status, r.cuerpo.error], [409, 'Ese folio es de una caja de mayoreo: no se recibe en una tienda. Se vende completa en Soledad.']);
    const pieza = await m.dueno('/api/bultos/recibir-pieza', { id: uuid(), codigo: m.codigo(0), folio });
    assert.equal(pieza.status, 409, JSON.stringify(pieza.cuerpo));
    const diferencia = await m.dueno(`/api/bultos/${folio}/diferencia`, { id: uuid(), tipo: 'sobro', codigo: m.codigo(0) });
    assert.deepEqual([diferencia.status, diferencia.cuerpo.error], [409, 'Una caja de mayoreo no tiene sobrantes ni faltantes: no se recibe en una tienda.']);
    assert.throws(() => m.db.prepare(`update bultos set estado = 'cerrado' where folio = ?`).run(folio), /caja de mayoreo no se cierra/);
    assert.throws(() => m.db.prepare(`update bultos set estado = 'recibido' where folio = ?`).run(folio), /transicion de bulto invalida/);
  }
  assert.equal((await m.ver(folio)).estado, 'abierto');
  assert.equal(m.stock(0), 6, 'sus piezas siguen fuera de la existencia de Soledad');
  assert.equal((m.db.prepare('select count(*) as n from existencia_tienda where unidades > 0').get() as { n: number }).n, 0, 'y no entraron a ninguna tienda');
});

test('al escanear se rechaza, con la pieza en la mano, lo que no podría publicarse', async () => {
  const m = montar();
  const folio = (await m.abrir('chica')).cuerpo.folio as string;
  const rechazo = async (cod: string, cantidad = 1) => { const r = await m.meter(folio, cod, cantidad); assert.equal(r.status, 409, JSON.stringify(r.cuerpo)); return r.cuerpo.error as string; };
  const con = (i: number, cambio: string) => m.db.prepare(`update productos set ${cambio} where id = ?`).run(m.ids[i]);
  con(1, "categoria = 'despensa'"); con(2, "estado_fisico = 'caducado'"); con(3, 'precio = 0'); con(4, "nombre = ' '");
  assert.equal(await rechazo(m.codigo(1)), 'Pieza tipo 1 es despensa: no entra a una caja de mayoreo.');
  assert.equal(await rechazo(m.codigo(2)), 'Pieza tipo 2 está caducada: no entra a una caja de mayoreo.');
  assert.equal(await rechazo(m.codigo(3)), 'Pieza tipo 3 no tiene precio: corrígela antes de meterla.');
  assert.equal(await rechazo(m.codigo(4)), 'ED-000104 no tiene nombre: el manifiesto no diría qué es. Corrígela antes de meterla.');
  assert.equal(await rechazo(m.codigo(5), 4), 'La caja ya lleva 0 de Pieza tipo 5 y el máximo es 3 iguales.');
  assert.equal((await m.meter(folio, m.codigo(5), 3)).status, 201);
  assert.equal(await rechazo(m.codigo(5)), 'La caja ya lleva 3 de Pieza tipo 5 y el máximo es 3 iguales.');
  for (let i = 6; i < 15; i += 1) assert.equal((await m.meter(folio, m.codigo(i), 3)).status, 201);
  assert.equal(await rechazo(m.codigo(20)), 'La caja chica ya lleva 30 de 30 piezas: para cambiar una, quita otra primero.');
  assert.deepEqual([1, 2, 3, 4, 20].map(m.stock), [9, 9, 9, 9, 9], 'un rechazo no saca nada de la existencia');
  assert.equal(m.stock(5), 6);
  // Presentable: con foto y con un nombre que el cliente entienda (marca, o al menos tres palabras; nunca un nombre interno).
  const otra = (await m.abrir('chica')).cuerpo.folio as string;
  const noEntra = async (i: number) => { const r = await m.meter(otra, m.codigo(i)); assert.equal(r.status, 409, JSON.stringify(r.cuerpo)); return r.cuerpo.error as string; };
  con(21, "foto_key = ''"); con(22, "nombre = 'DAMA 150 12'"); con(23, "nombre = 'Juguetes $49'"); con(24, "nombre = 'lata chica', marca = ''"); con(25, "nombre = 'pañales ', marca = ' '");
  con(26, "nombre = 'ventilador de escritorio', marca = ''"); con(27, "nombre = 'Sharpie'");
  assert.equal(await noEntra(21), 'Pieza tipo 21 no tiene foto: la lista de la caja se publica con fotos. Tómale foto antes de meterla.');
  for (const [i, nombre] of [[22, 'DAMA 150 12'], [23, 'Juguetes $49'], [24, 'lata chica'], [25, 'pañales']] as const) {
    assert.equal(await noEntra(i), `«${nombre}» no le dice al cliente qué es: ponle marca o un nombre más completo antes de meterla.`);
  }
  assert.equal((await m.meter(otra, m.codigo(26))).status, 201, 'sin marca pero con tres palabras: entra');
  assert.equal((await m.meter(otra, m.codigo(27))).status, 201, 'una palabra con marca: entra');
  assert.deepEqual([21, 22, 23, 24, 25].map(m.stock), [9, 9, 9, 9, 9]);
  // Un bulto a sucursal no lleva estas reglas.
  const bulto = (await m.cap('/api/bultos', { id: uuid(), destino: 'salk' })).cuerpo.folio as string;
  assert.equal((await m.meter(bulto, m.codigo(1), 5)).status, 201);
});

test('faltasDe dice exactamente qué falta o sobra', () => {
  const linea = (i: number, cantidad: number, extra = {}) => ({ producto_id: `p${i}`, codigo: `ED-${i}`, nombre: `Pieza ${i}`, marca: 'Threshold', cantidad, precio: 10_500, categoria: 'hogar', estado_fisico: 'A', sin_foto: 0, nombre_interno: 0, ...extra });
  const diez = (extra: Record<number, object> = {}) => Array.from({ length: 10 }, (_, i) => linea(i, 3, extra[i]));
  assert.deepEqual(faltasDe('chica', diez()), []);
  assert.deepEqual(faltasDe('enorme', diez()), ['Tamaño de caja desconocido.']);
  assert.deepEqual(faltasDe('chica', diez().slice(1)), ['Faltan 3 piezas: lleva 27 de 30.', 'Faltan $165.00 de valor en tienda: lleva $2,835.00 y va de $3,000.00 a $3,300.00.']);
  assert.deepEqual(faltasDe('chica', [...diez(), linea(10, 1)]), ['Sobra 1 pieza: lleva 31 de 30.']);
  assert.deepEqual(faltasDe('chica', [...diez().slice(1), linea(0, 2)]), ['Falta 1 pieza: lleva 29 de 30.']);
  assert.deepEqual(faltasDe('chica', diez({ 0: { precio: 30_000 } })), ['Sobran $435.00 de valor en tienda: lleva $3,735.00 y va de $3,000.00 a $3,300.00.']);
  assert.deepEqual(faltasDe('chica', diez({ 0: { precio: 1_000 } })), ['Faltan $135.00 de valor en tienda: lleva $2,865.00 y va de $3,000.00 a $3,300.00.']);
  // Dos renglones de la misma pieza se suman para el máximo de iguales.
  assert.deepEqual(faltasDe('chica', [...diez().slice(2), linea(0, 3), linea(0, 3)]), ['Máximo 3 iguales por caja. Quita de: ED-0 (lleva 6).']);
  assert.deepEqual(faltasDe('chica', diez({ 1: { categoria: 'despensa' }, 2: { estado_fisico: 'caducado' }, 3: { nombre: ' ' } })), [
    'La despensa no entra a una caja de mayoreo. Quita: ED-1.', 'Hay piezas caducadas. Quita: ED-2.',
    'Hay piezas sin nombre: el manifiesto no diría qué son. Quita o corrige: ED-3.']);
  assert.deepEqual(faltasDe('chica', diez({ 5: { sin_foto: 1 }, 6: { nombre_interno: 1 }, 7: { nombre: 'lata chica', marca: '' }, 8: { nombre: 'vaso de plastico', marca: '' }, 9: { nombre: ' ', marca: '' } })), [
    'Hay piezas sin nombre: el manifiesto no diría qué son. Quita o corrige: ED-9.', 'Hay piezas sin foto. Quita o tómales foto: ED-5.',
    'Hay piezas con un nombre que el cliente no entendería. Quita o ponles marca o un nombre más completo: ED-6, ED-7.']);
  assert.deepEqual([dicePoco({ nombre: 'pañales', marca: '' }), dicePoco({ nombre: 'lata chica', marca: null }), dicePoco({ nombre: 'vaso de plastico', marca: '' }), dicePoco({ nombre: 'Sharpie', marca: 'Sharpie' })],
    [true, true, false, false]);
  assert.deepEqual(faltasDe('chica', diez({ 4: { precio: 0 } })), ['Faltan $165.00 de valor en tienda: lleva $2,835.00 y va de $3,000.00 a $3,300.00.', 'Hay piezas sin precio. Quita o corrige: ED-4.']);
});

test('publicar valida cada regla en el servidor y el rechazo dice qué corregir; nada queda publicado', async () => {
  const casos: [string, (m: ReturnType<typeof montar>, folio: string) => void | Promise<unknown>, RegExp][] = [
    ['faltan piezas', (m, folio) => m.db.prepare(`update bulto_lineas set cantidad = 1 where bulto_id = (select id from bultos where folio = ?) and producto_id = ?`).run(folio, m.ids[0]), /Faltan 2 piezas: lleva 28 de 30\./],
    ['sobran piezas', (m, folio) => m.db.prepare(`update bulto_lineas set cantidad = 5 where bulto_id = (select id from bultos where folio = ?) and producto_id = ?`).run(folio, m.ids[0]), /Sobran 2 piezas: lleva 32 de 30\..*Máximo 3 iguales por caja\. Quita de: ED-000100 \(lleva 5\)\./],
    ['valor bajo', (m) => m.db.prepare('update productos set precio = 1000 where id = ?').run(m.ids[0]), /Faltan \$135\.00 de valor en tienda/],
    ['valor alto', (m) => m.db.prepare('update productos set precio = 30000 where id = ?').run(m.ids[0]), /Sobran \$435\.00 de valor en tienda/],
    ['despensa', (m) => m.db.prepare(`update productos set categoria = 'despensa' where id = ?`).run(m.ids[1]), /La despensa no entra a una caja de mayoreo\. Quita: ED-000101\./],
    ['caducada', (m) => m.db.prepare(`update productos set estado_fisico = 'caducado' where id = ?`).run(m.ids[1]), /Hay piezas caducadas\. Quita: ED-000101\./],
    ['sin nombre', (m) => m.db.prepare(`update productos set nombre = ' ' where id = ?`).run(m.ids[1]), /Hay piezas sin nombre.*ED-000101\./],
    ['sin precio', (m) => m.db.prepare('update productos set precio = 0 where id = ?').run(m.ids[1]), /Hay piezas sin precio\. Quita o corrige: ED-000101\./],
    ['sin foto', (m) => m.db.prepare(`update productos set foto_key = '' where id = ?`).run(m.ids[1]), /Hay piezas sin foto\. Quita o tómales foto: ED-000101\./],
    ['nombre interno', (m) => m.db.prepare(`update productos set nombre = 'dama 50' where id = ?`).run(m.ids[1]), /un nombre que el cliente no entendería\..*: ED-000101\./],
    ['nombre corto sin marca', (m) => m.db.prepare(`update productos set nombre = 'lata chica', marca = '' where id = ?`).run(m.ids[1]), /un nombre que el cliente no entendería\..*: ED-000101\./],
    // Dos espacios seguidos: la pantalla y la sentencia que publica cuentan igual (por espacios), así que las dos la dejan pasar o ninguna.
    ['sin marca, una palabra y espacios', (m) => m.db.prepare(`update productos set nombre = ' algodon ', marca = '' where id = ?`).run(m.ids[1]), /un nombre que el cliente no entendería\..*: ED-000101\./],
  ];
  for (const [nombre, cambio, esperado] of casos) {
    const m = montar();
    const folio = await m.armar();
    await cambio(m, folio);
    const r = await m.publicar(folio);
    assert.equal(r.status, 409, nombre);
    assert.match(r.cuerpo.error, esperado, nombre);
    assert.ok(r.cuerpo.faltas.length >= 1, nombre);
    assert.deepEqual((await m.ver(folio)).mayoreo.faltas, r.cuerpo.faltas, `${nombre}: la pantalla muestra lo mismo antes de intentar`);
    assert.equal((await m.ver(folio)).mayoreo.publicada, false, nombre);
    assert.deepEqual(await m.cajas(), [], nombre);
  }
  // Lo que sí pasa: sin marca con tres palabras (también con dos espacios seguidos, que cuentan igual en la pantalla y en la base).
  for (const nombre of ['ventilador de escritorio', 'bolsa  verde']) {
    const ok = montar();
    const folio = await ok.armar();
    ok.db.prepare(`update productos set nombre = ?, marca = '' where id = ?`).run(nombre, ok.ids[1]);
    assert.deepEqual((await ok.ver(folio)).mayoreo.faltas, [], nombre);
    assert.equal((await ok.publicar(folio)).status, 200, nombre);
  }
  const m = montar();
  const vacia = (await m.abrir('grande')).cuerpo.folio as string;
  assert.match((await m.publicar(vacia)).cuerpo.error, /Faltan 100 piezas: lleva 0 de 100\./);
  const bulto = (await m.cap('/api/bultos', { id: uuid(), destino: 'salk' })).cuerpo.folio as string;
  assert.deepEqual([(await m.publicar(bulto)).status, (await m.cap(`/api/bultos/${bulto}/despublicar`, {})).status], [409, 409], 'un bulto a sucursal no se publica');
});

test('publicar: lo hace quien arma, guarda el precio del tamaño, es idempotente y dos a la vez dejan una sola publicación', async () => {
  const m = montar();
  const folio = await m.armar('chica');
  assert.deepEqual((await m.ver(folio)).mayoreo.faltas, []);
  const [a, b] = await Promise.all([m.publicar(folio), m.publicar(folio, m.dueno)]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.deepEqual([a.cuerpo.ya_estaba, b.cuerpo.ya_estaba].sort(), [false, true]);
  const otra = await m.publicar(folio);
  assert.deepEqual([otra.status, otra.cuerpo.ya_estaba, otra.cuerpo.estado], [200, true, 'abierto']);
  assert.deepEqual({ ...otra.cuerpo.mayoreo, publicada_en: null }, { tamano: 'chica', nombre: 'Caja chica', piezas_meta: 30, valor_min: 300_000, valor_max: 330_000, precio: 195_000,
    publicada: true, publicada_en: null, dias: 0, avisar: false, faltas: [] });
  const fila = m.db.prepare('select precio, piezas, publicada_por from bulto_mayoreo').get() as Record<string, unknown>;
  assert.deepEqual({ ...fila }, { precio: 195_000, piezas: 30, publicada_por: fila.publicada_por });
  assert.ok([CAPTURISTA, DUENO].includes(String(fila.publicada_por)));
  // El precio anunciado es el guardado: no se recalcula con la tabla de tamaños ni con los precios de hoy.
  m.db.prepare('update bulto_mayoreo set precio = 180000').run();
  m.db.prepare('update productos set precio = 20000 where id = ?').run(m.ids[1]);
  const [caja] = await m.cajas();
  assert.deepEqual([caja.precio, caja.valor, caja.ahorro], [180_000, 343_500, 47]);
  assert.equal((await m.ver(folio)).mayoreo.precio, 180_000);
});

test('publicar pide confirmar que ninguna pieza trae fecha de caducidad: sin eso no publica, y lo que falta en la caja se dice primero', async () => {
  const m = montar();
  const folio = await m.armar();
  for (const cuerpo of [{}, { sin_caducidad: false }, { sin_caducidad: 'true' }, { sin_caducidad: 1 }]) {
    const r = await m.publicar(folio, m.cap, cuerpo);
    assert.deepEqual([r.status, r.cuerpo.falta_confirmar, r.cuerpo.faltas], [409, 'caducidad', undefined], JSON.stringify(cuerpo));
    assert.equal(r.cuerpo.error, `Falta confirmar antes de publicar: «${CONFIRMA_CADUCIDAD}»`);
  }
  assert.equal((await m.ver(folio)).mayoreo.publicada, false);
  assert.deepEqual(await m.cajas(), []);
  // Incompleta y sin confirmar: primero lo que se arregla en la caja.
  const corta = await m.armar('chica', { piezas: 27, desde: 10 });
  const r = await m.publicar(corta, m.cap, {});
  assert.deepEqual([r.status, r.cuerpo.falta_confirmar], [409, undefined]);
  assert.match(r.cuerpo.error, /Faltan 3 piezas: lleva 27 de 30\./);
  // Con la confirmación publica y queda quién la dio; el reintento sin el campo contesta lo mismo que cualquier otro.
  const ok = await m.publicar(folio);
  assert.deepEqual([ok.status, ok.cuerpo.ya_estaba], [200, false]);
  assert.equal((m.db.prepare('select publicada_por from bulto_mayoreo m join bultos b on b.id = m.bulto_id where b.folio = ?').get(folio) as { publicada_por: string }).publicada_por, CAPTURISTA);
  const otra = await m.publicar(folio, m.cap, {});
  assert.deepEqual([otra.status, otra.cuerpo.ya_estaba], [200, true]);
});

test('publicar no confía en la lectura previa: si la caja deja de cumplir entre revisar y escribir, no se publica', async () => {
  const m = montar();
  const folio = await m.armar();
  const prepare = m.env.DB.prepare.bind(m.env.DB);
  // Justo antes de la sentencia que publica, alguien sube el precio de una pieza (la revisión en memoria ya pasó).
  (m.env.DB as unknown as { prepare: typeof prepare }).prepare = (sql: string) => {
    if (/^update bulto_mayoreo set precio/.test(sql)) m.db.prepare('update productos set precio = 30000 where id = ?').run(m.ids[0]);
    return prepare(sql);
  };
  const r = await m.publicar(folio);
  assert.equal(r.status, 409, JSON.stringify(r.cuerpo));
  assert.match(r.cuerpo.error, /Sobran \$435\.00 de valor en tienda/);
  assert.equal((m.db.prepare('select publicada_en from bulto_mayoreo').get() as { publicada_en: string | null }).publicada_en, null);
  assert.deepEqual(await m.cajas(), []);
});

test('publicada queda congelada: no entra ni sale una pieza (ni por la base); despublicar la vuelve editable y es idempotente', async () => {
  const m = montar();
  const folio = await m.armar();
  const linea = (await m.ver(folio)).lineas[0].id as string;
  await m.publicar(folio);
  const congelada = 'La caja ya está publicada: lo anunciado es lo que trae. Despublícala para cambiarle piezas.';
  const agregar = await m.meter(folio, m.codigo(20));
  assert.deepEqual([agregar.status, agregar.cuerpo.error], [409, congelada]);
  const quitar = await m.cap(`/api/bultos/${folio}/quitar`, { linea });
  assert.deepEqual([quitar.status, quitar.cuerpo.error], [409, congelada]);
  const bultoId = (m.db.prepare('select id from bultos where folio = ?').get(folio) as { id: string }).id;
  assert.throws(() => m.db.prepare(`insert into bulto_lineas (id, bulto_id, producto_id, cantidad, creado_por, creado_en) values (?, ?, ?, 1, 'x', '')`).run(uuid(), bultoId, m.ids[20]), /caja de mayoreo publicada/);
  assert.throws(() => m.db.prepare(`update bulto_lineas set quitada_en = 'x' where id = ?`).run(linea), /caja de mayoreo publicada/);
  assert.deepEqual([m.stock(0), m.stock(20)], [6, 9]);
  assert.equal((await m.ver(folio)).piezas, 30);
  assert.equal((await m.cajas()).length, 1);

  const fuera = await m.cap(`/api/bultos/${folio}/despublicar`, {});
  assert.deepEqual([fuera.status, fuera.cuerpo.ya_estaba, fuera.cuerpo.mayoreo.publicada, fuera.cuerpo.estado], [200, false, false, 'abierto']);
  assert.deepEqual(await m.cajas(), []);
  assert.equal((await m.cap(`/api/bultos/${folio}/despublicar`, {})).cuerpo.ya_estaba, true);
  assert.equal(m.stock(0), 6, 'despublicar no regresa nada a piso: sigue retenida');
  assert.equal((m.db.prepare('select retirada_por from bulto_mayoreo').get() as { retirada_por: string }).retirada_por, CAPTURISTA);
  // Editable otra vez: se cambia una pieza y se vuelve a publicar.
  assert.equal((await m.cap(`/api/bultos/${folio}/quitar`, { linea })).status, 200);
  assert.equal(m.stock(0), 9);
  assert.match((await m.publicar(folio)).cuerpo.error, /Faltan 3 piezas: lleva 27 de 30\./);
  assert.equal((await m.meter(folio, m.codigo(20), 3)).status, 201);
  const otraVez = await m.publicar(folio);
  assert.deepEqual([otraVez.status, otraVez.cuerpo.ya_estaba, otraVez.cuerpo.mayoreo.publicada], [200, false, true]);
  assert.equal((await m.cajas()).length, 1);
});

test('regresar a piso: una caja publicada se cancela directo, todo vuelve a Soledad y sale del sitio; repetirlo no suma dos veces', async () => {
  const m = montar();
  const folio = await m.armar();
  await m.publicar(folio);
  assert.deepEqual([m.stock(0), m.stock(9)], [6, 6]);
  const r = await m.cap(`/api/bultos/${folio}/cancelar`, {});
  assert.deepEqual([r.status, r.cuerpo.estado, r.cuerpo.ya_estaba], [200, 'cancelado', false]);
  assert.equal(r.cuerpo.mayoreo.publicada, false);
  const otra = await m.cap(`/api/bultos/${folio}/cancelar`, {});
  assert.deepEqual([otra.status, otra.cuerpo.ya_estaba], [200, true]);
  assert.deepEqual([m.stock(0), m.stock(9)], [9, 9]);
  assert.deepEqual(await m.cajas(), []);
  assert.equal((await m.publicar(folio)).status, 409, 'cancelada ya no se publica');
  assert.equal((await m.meter(folio, m.codigo(0))).status, 409);
});

test(`días publicada: a partir de ${DIAS_AVISO} la pantalla del personal lleva el aviso; nada se mueve solo`, async () => {
  const m = montar();
  const folio = await m.armar();
  await m.publicar(folio);
  const hace = (dias: number) => m.db.prepare('update bulto_mayoreo set publicada_en = ?').run(new Date(Date.now() - dias * 86_400_000 - 60_000).toISOString());
  hace(DIAS_AVISO - 1);
  assert.deepEqual([(await m.ver(folio)).mayoreo.dias, (await m.ver(folio)).mayoreo.avisar], [DIAS_AVISO - 1, false]);
  hace(DIAS_AVISO);
  assert.deepEqual([(await m.ver(folio)).mayoreo.dias, (await m.ver(folio)).mayoreo.avisar], [DIAS_AVISO, true]);
  hace(30);
  const lista = (await m.cap('/api/bultos?mayoreo=1', undefined, 'GET')).cuerpo as unknown as { mayoreo: { dias: number; avisar: boolean } }[];
  assert.deepEqual([lista[0].mayoreo.dias, lista[0].mayoreo.avisar], [30, true]);
  assert.equal((await m.cajas()).length, 1, 'sigue publicada: el aviso no la quita');
  assert.ok(!JSON.stringify(await m.cajas()).includes('dias'));
});

test('el público ve tamaño, piezas, valor en tienda, precio fijo, ahorro y el manifiesto completo, sin datos internos', async () => {
  const m = montar();
  const folio = await m.armar('chica');
  assert.deepEqual(await m.cajas(), [], 'en armado no sale');
  await m.publicar(folio);
  const [caja, ...mas] = await m.cajas();
  assert.equal(mas.length, 0);
  const { manifiesto, ...resumen } = caja;
  assert.deepEqual(resumen, { folio, tamano: 'chica', nombre: 'Caja chica', tienda: 'Soledad', piezas: 30, precio_lista: 403_500, valor: 315_000, precio: 195_000, ahorro: 38 });
  assert.equal(manifiesto.length, 10);
  assert.deepEqual(manifiesto[0], { codigo: 'ED-000100', nombre: 'Pieza tipo 0', marca: 'Threshold', talla: null, categoria: 'hogar', condicion: 'Con daño', cantidad: 3,
    precio: 10_500, precio_lista: 40_000, foto: 'https://dolarones.eldolaron.com/api/catalogo/foto/ED-000100' });
  // Toda pieza publicada lleva foto: sin ella no entra a la caja.
  assert.deepEqual([manifiesto[1].condicion, manifiesto[1].precio_lista, manifiesto[1].foto], [null, 0, 'https://dolarones.eldolaron.com/api/catalogo/foto/ED-000101']);
  assert.equal(manifiesto.reduce((n: number, p: { cantidad: number }) => n + p.cantidad, 0), caja.piezas);
  const texto = JSON.stringify(caja);
  for (const privado of [DUENO, CAPTURISTA, PRODUCTO, m.ids[0], 'stock', 'fotos/0.jpg', 'publicada']) assert.ok(!texto.includes(privado), privado);
  // Dos cajas publicadas: salen las dos, la más reciente primero.
  m.db.prepare(`update bulto_mayoreo set publicada_en = '2026-01-01T00:00:00.000Z'`).run();
  const grande = await m.armar('grande', { desde: 4 });
  assert.equal((await m.publicar(grande)).status, 200);
  assert.deepEqual((await m.cajas()).map((c) => [c.folio, c.nombre, c.piezas, c.valor, c.precio, c.ahorro]),
    [[grande, 'Caja grande', 100, 1_050_000, 550_000, 47], [folio, 'Caja chica', 30, 315_000, 195_000, 38]]);
});

test('la foto de una pieza en una caja publicada se sirve aunque no quede existencia suelta; en armado, despublicada o cancelada, no', async () => {
  const m = montar();
  m.db.prepare('update productos set stock = 3 where id = ?').run(m.ids[0]);
  (m.env as any).FOTOS = { get: async (llave: string) => llave === 'fotos/0.jpg' ? { body: 'x', httpMetadata: {} } : null };
  const foto = async () => (await m.publico('/api/catalogo/foto/ED-000100')).status;
  const folio = await m.armar();
  assert.equal(m.stock(0), 0);
  assert.equal(await foto(), 404);
  await m.publicar(folio);
  assert.equal(await foto(), 200);
  await m.cap(`/api/bultos/${folio}/despublicar`, {});
  assert.equal(await foto(), 404);
  await m.publicar(folio);
  assert.equal(await foto(), 200);
  await m.cap(`/api/bultos/${folio}/cancelar`, {});
  assert.equal(m.stock(0), 3, 'cancelada, la pieza vuelve a piso');
  m.db.prepare('update productos set stock = 0 where id = ?').run(m.ids[0]);
  assert.equal(await foto(), 404, 'y una caja cancelada ya no hace que se sirva su foto');
});

test('consumidores: la caja dice «Mayoreo», la pieza retenida no se vende «en la mano» y la caja de mayoreo no cuenta para el reto de bultos', async () => {
  const m = montar();
  m.db.prepare('update productos set stock = 3 where id = ?').run(m.ids[0]);
  const folio = await m.armar();
  // /api/existencia (#884): la caja registradora ve que va en una caja de Mayoreo, no en un bulto que deba recibir.
  const donde = await m.dueno('/api/existencia?codigo=ED-000100', undefined, 'GET');
  assert.equal(donde.status, 200, JSON.stringify(donde.cuerpo));
  assert.deepEqual(donde.cuerpo.bulto, { folio, destino: 'Mayoreo', aqui: false });
  assert.equal(donde.cuerpo.del_bulto, undefined, 'no se cobra «del bulto sin recibir»');
  // «La tengo en la mano» (#832): está retenida; el rechazo no manda a recibir un bulto que no se recibe.
  const mano = await validarEnMano(m.env, 'soledad', [{ producto_id: m.ids[0], en_mano: { motivo: 'no_se', esperado: 0 } }],
    [{ producto_id: m.ids[0], codigo: 'ED-000100', cantidad: 1, sinInventario: false }]);
  assert.deepEqual(mano, { ok: false, status: 409, error: `Pieza tipo 0: Está en la caja de Mayoreo ${folio} y se vende con ella, no suelta. Avisa al encargado.` });
  // Existencia total (#793): lo retenido se sigue contando una sola vez, como «en camino».
  const desglose = m.db.prepare(`select stock, (select coalesce(sum(l.cantidad), 0) from bulto_lineas l join bultos b on b.id = l.bulto_id
    where l.producto_id = productos.id and l.quitada_en is null and b.estado in ('abierto', 'cerrado')) as en_bulto from productos where id = ?`).get(m.ids[0]);
  assert.deepEqual({ ...desglose }, { stock: 0, en_bulto: 3 });
  // Reto de bultos (#1059): con el reto encendido para todo el periodo, una caja de mayoreo (publicada o no) no aporta piezas válidas ni en camino.
  const cfg = (clave: string, valor: string) => m.db.prepare('insert or replace into config (clave, valor) values (?, ?)').run(clave, valor);
  cfg('reto_bultos_desde', '20200101'); cfg('reto_bultos_hasta', '20991231'); cfg('reto_bultos_piezas', '7'); cfg('reto_d_bultos', '40');
  assert.deepEqual(await bultosDelReto(m.env, await configRetos(m.env)), { validas: 0, en_camino: 0 });
  await m.publicar(folio);
  assert.deepEqual(await bultosDelReto(m.env, await configRetos(m.env)), { validas: 0, en_camino: 0 });
  // Mientras, un bulto a sucursal sí cuenta: el reto está midiendo.
  const bulto = (await m.cap('/api/bultos', { id: uuid(), destino: 'salk' })).cuerpo.folio as string;
  await m.meter(bulto, m.codigo(30), 2);
  await m.cap(`/api/bultos/${bulto}/cerrar`, {});
  assert.deepEqual(await bultosDelReto(m.env, await configRetos(m.env)), { validas: 0, en_camino: 2 });
});
