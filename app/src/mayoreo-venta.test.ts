// node --test src/mayoreo-venta.test.ts
// Cajas de mayoreo, parte 2 (#1134): cobrar una caja publicada por su folio. La caja registradora manda solo el folio; el servidor pone las
// piezas y el precio fijo, saca la caja de la venta y la liga al ticket en el mismo batch. SQLite real con sus disparadores.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import { catalogoPublico } from './catalogo.ts';
import { cajaParaCobrar, repartir, MENSAJE_CAJA_SOLA } from './mayoreo.ts';
import { TAMANOS, MAX_IGUALES } from '../public/mayoreo-tamanos.js';

const CAPTURISTA = 'cap@prueba.mx';
const uuid = () => crypto.randomUUID();
type Tamano = keyof typeof TAMANOS;

/** Soledad con capturista y 40 productos ED-0001xx con marca, foto y nombre legible; `precios(i)` da el precio de cada uno (por omisión $105). */
function montar(precios: (i: number) => number = () => 10500) {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'Cap', 'capturista', 1, '', '', '')`).run(CAPTURISTA);
  const ids: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    ids.push(uuid());
    t.db.prepare(`insert into productos (id, codigo, nombre, marca, categoria, precio, precio_lista, estado_fisico, estado_analisis, foto_key, stock, semana_ingreso, creado_en, actualizado_en)
      values (?, ?, ?, 'Threshold', 'hogar', ?, 0, 'A', 'listo', ?, 9, 'S40', '', '')`).run(ids[i], `ED-0001${String(i).padStart(2, '0')}`, `Pieza tipo ${i}`, precios(i), `fotos/${i}.jpg`);
  }
  const como = (correo: string) => (ruta: string, cuerpo?: unknown, metodo = 'POST') => {
    (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo;
    return t.pedir(ruta, cuerpo, metodo);
  };
  const dueno = como(DUENO), cap = como(CAPTURISTA);
  const codigo = (i: number) => `ED-0001${String(i).padStart(2, '0')}`;
  /** Una caja publicada: `iguales` unidades de cada producto desde el producto `desde`. */
  const publicada = async (tamano: Tamano = 'chica', { desde = 0, iguales = MAX_IGUALES, publicar = true } = {}) => {
    const r = await cap('/api/bultos', { id: uuid(), destino: 'mayoreo', tamano });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    const folio = r.cuerpo.folio as string;
    for (let i = 0, quedan = TAMANOS[tamano].piezas; quedan > 0; i += 1, quedan -= iguales) {
      const p = await cap(`/api/bultos/${folio}/piezas`, { id: uuid(), codigo: codigo(desde + i), cantidad: Math.min(iguales, quedan) });
      assert.equal(p.status, 201, JSON.stringify(p.cuerpo));
    }
    if (publicar) {
      const p = await cap(`/api/bultos/${folio}/publicar`, { sin_caducidad: true });
      assert.equal(p.status, 200, JSON.stringify(p.cuerpo));
    }
    return folio;
  };
  const venta = (folios: string[], extra: Record<string, unknown> = {}) => ({
    id: uuid(), lineas: folios.map((f) => ({ caja_mayoreo: f, codigo: f, nombre: 'Caja de mayoreo', precio: 1, cantidad: 1 })),
    forma_pago: 'tarjeta', efectivo: 0, caja: 'Caja 1', ...extra,
  });
  const cobrar = (folios: string[], extra: Record<string, unknown> = {}) => dueno('/api/ventas', venta(folios, extra));
  const stock = (i: number) => (t.db.prepare('select stock from productos where id = ?').get(ids[i]) as { stock: number }).stock;
  const bulto = (folio: string) => t.db.prepare('select id, estado, transicion, cancelado_por from bultos where folio = ?').get(folio) as { id: string; estado: string; transicion: string; cancelado_por: string | null };
  const lineasDe = (ventaId: string) => t.db.prepare('select id, producto_id, codigo, nombre, precio, cantidad, propietario from venta_lineas where venta_id = ? order by id').all(ventaId) as
    { id: number; producto_id: string; codigo: string; nombre: string; precio: number; cantidad: number; propietario: string }[];
  const cuenta = (tabla: string) => (t.db.prepare(`select count(*) as n from ${tabla}`).get() as { n: number }).n;
  const enSitio = async () => {
    const ruta = 'https://dolarones.eldolaron.com/api/catalogo/cajas';
    return ((await (await catalogoPublico(new Request(ruta), t.env, new URL(ruta)))!.json()) as { cajas: { folio: string }[] }).cajas.map((c) => c.folio);
  };
  return { ...t, ids, dueno, cap, codigo, publicada, venta, cobrar, stock, bulto, lineasDe, cuenta, enSitio };
}

test('repartir: la suma siempre da el precio fijo exacto, en centavos enteros y en proporción al precio de tienda', () => {
  const suma = (ls: { precio: number; cantidad: number }[]) => ls.reduce((n, l) => n + l.precio * l.cantidad, 0);
  // Sin residuo: 10 piezas iguales de a 3.
  const parejo = repartir(Array.from({ length: 10 }, (_, i) => ({ id: i, precio: 10500, cantidad: 3 })), 195_000);
  assert.deepEqual(parejo.map((l) => [l.precio, l.cantidad]), Array(10).fill([6500, 3]));
  // Con un renglón de una unidad: el residuo completo cae en los primeros renglones y nadie se parte.
  const mixto = repartir([{ precio: 19900, cantidad: 1 }, { precio: 9900, cantidad: 3 }, { precio: 4900, cantidad: 2 }], 30_000);
  assert.equal(suma(mixto), 30_000);
  assert.equal(mixto.length, 3);
  assert.ok(mixto.every((l) => Number.isInteger(l.precio) && l.precio > 0));
  assert.ok(mixto[0].precio > mixto[1].precio && mixto[1].precio > mixto[2].precio, 'la pieza más cara sigue costando más');
  // Todos de a 3 y un residuo que no es múltiplo de 3: se aparta una unidad con los centavos que faltan.
  const terco = repartir([{ precio: 10000, cantidad: 3 }, { precio: 7000, cantidad: 3 }, { precio: 3300, cantidad: 3 }], 35_000);
  assert.equal(suma(terco), 35_000);
  assert.equal(terco.reduce((n, l) => n + l.cantidad, 0), 9, 'no se pierde ni se inventa una unidad');
  assert.equal(terco.length, 4);
  assert.deepEqual([terco[0].cantidad, terco[1].cantidad], [2, 1]);
  assert.ok(terco[1].precio - terco[0].precio > 0 && terco[1].precio - terco[0].precio < 3, 'la unidad apartada solo lleva los centavos del redondeo');
  // Barrido: precios y cantidades variadas contra los tres precios fijos.
  for (const total of Object.values(TAMANOS).map((t) => t.precio)) {
    for (let semilla = 1; semilla <= 40; semilla += 1) {
      const ls = Array.from({ length: 5 + (semilla % 30) }, (_, i) => ({ precio: 900 + ((semilla * 7919 + i * 104729) % 45000), cantidad: 1 + ((semilla + i) % 3) }));
      const r = repartir(ls, total);
      assert.equal(suma(r), total, `semilla ${semilla}`);
      assert.equal(r.reduce((n, l) => n + l.cantidad, 0), ls.reduce((n, l) => n + l.cantidad, 0));
      assert.ok(r.every((l) => Number.isInteger(l.precio) && l.precio >= 0 && l.cantidad >= 1));
    }
  }
  assert.deepEqual(repartir([], 195_000), []);
});

test('escanear el folio: una caja publicada contesta tamaño, piezas y precio fijo; lo demás dice por qué no se cobra', async () => {
  const t = montar();
  const folio = await t.publicada('chica');
  const ok = await t.dueno(`/api/mayoreo/caja?folio=${folio}`, undefined, 'GET');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.cuerpo, { folio, tamano: 'chica', nombre: 'Caja chica', precio: 195_000, piezas: 30 });
  // Sin guion y en minúsculas, como lo escribiría alguien a mano.
  assert.equal((await t.dueno(`/api/mayoreo/caja?folio=${folio.replace('-', '').toLowerCase()}`, undefined, 'GET')).cuerpo.folio, folio);

  const sinPublicar = await t.publicada('mediana', { desde: 12, publicar: false });
  const r1 = await t.dueno(`/api/mayoreo/caja?folio=${sinPublicar}`, undefined, 'GET');
  assert.equal(r1.status, 409);
  assert.match(r1.cuerpo.error, /todavía no está publicada/);

  const aSucursal = (await t.cap('/api/bultos', { id: uuid(), destino: 'salk' })).cuerpo.folio as string;
  const r2 = await t.dueno(`/api/mayoreo/caja?folio=${aSucursal}`, undefined, 'GET');
  assert.deepEqual([r2.status, r2.cuerpo.es_bulto], [409, true]);

  assert.equal((await t.dueno('/api/mayoreo/caja?folio=BU-ZZZZZ', undefined, 'GET')).status, 404);
  assert.equal((await t.dueno('/api/mayoreo/caja?folio=ED-000001', undefined, 'GET')).status, 400);

  assert.equal((await t.cap(`/api/bultos/${sinPublicar}/cancelar`, {})).status, 200);
  assert.match((await t.dueno(`/api/mayoreo/caja?folio=${sinPublicar}`, undefined, 'GET')).cuerpo.error, /se regresó a piso/);

  // Otra tienda: la caja está en Soledad y ahí se cobra.
  const enSalk = await cajaParaCobrar(t.env, folio, 'salk');
  assert.equal(enSalk.ok, false);
  assert.match((enSalk as { error: string }).error, /se cobran en Soledad/);
  // La capturista arma y publica, pero no cobra: la ruta es de la caja registradora.
  assert.equal((await t.cap(`/api/mayoreo/caja?folio=${folio}`, undefined, 'GET')).status, 403);
});

test('cobrar la caja: un ticket al precio fijo, un renglón por pieza, la caja sale de la venta y la existencia no se mueve otra vez', async () => {
  // Precios distintos para que el reparto tenga residuo; 10 productos de a 3 = 30 piezas con valor dentro del rango de la caja chica.
  const precio = (i: number) => [15900, 13900, 12900, 11900, 10900, 9900, 8900, 7900, 6900, 5900][i] ?? 10500;
  const t = montar(precio);
  const folio = await t.publicada('chica');
  assert.deepEqual(await t.enSitio(), [folio]);
  assert.equal(t.stock(0), 6, 'al armar salieron 3 de 9');

  const v = t.venta([folio], { forma_pago: 'efectivo', efectivo: 200_000 });
  const r = await t.dueno('/api/ventas', v);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.total, r.cuerpo.descuento, r.cuerpo.cambio], [195_000, 0, 5_000], 'el precio de $0.01 que mandó la caja registradora no cuenta');

  const lineas = t.lineasDe(v.id);
  assert.equal(lineas.reduce((n, l) => n + l.precio * l.cantidad, 0), 195_000);
  assert.equal(lineas.reduce((n, l) => n + l.cantidad, 0), 30);
  assert.deepEqual([...new Set(lineas.map((l) => l.producto_id))].sort(), t.ids.slice(0, 10).sort());
  assert.ok(lineas.every((l) => l.propietario === 'dolaron' && /^ED-0001\d\d$/.test(l.codigo) && l.nombre.startsWith('Pieza tipo')));
  assert.ok(lineas.every((l) => l.precio < precio(Number(l.codigo.slice(-2)))), 'cada pieza quedó por debajo de su precio de tienda');
  assert.equal(lineas[0].codigo, t.codigo(0), 'la más cara primero');

  const b = t.bulto(folio);
  assert.deepEqual([b.estado, b.transicion, b.cancelado_por], ['cancelado', `venta:${v.id}`, DUENO]);
  assert.deepEqual({ ...t.db.prepare('select venta_id, precio, piezas from mayoreo_ventas where bulto_id = ?').get(b.id) }, { venta_id: v.id, precio: 195_000, piezas: 30 });
  assert.deepEqual(await t.enSitio(), [], 'ya no se anuncia');
  for (let i = 0; i < 10; i += 1) assert.equal(t.stock(i), 6, `la pieza ${i} salió al armar y no vuelve a bajar ni regresa`);
  // El historial de cada pieza cuadra con su existencia: salió al armar (−3), el bulto cancelado cuenta como regreso (+3) y la venta la saca (−3).
  const movimientos = t.db.prepare('select tipo, cantidad from movimientos_existencia where producto_id = ? order by tipo').all(t.ids[0]) as { tipo: string; cantidad: number }[];
  assert.equal(movimientos.reduce((n, m) => n + m.cantidad, 0), -3);
  assert.deepEqual([...new Set(movimientos.map((m) => m.tipo))].sort(), ['bulto_cancelado', 'bulto_salida', 'venta']);

  // Reintento del mismo folio de venta: la misma respuesta, sin cobrar ni escribir dos veces.
  const otraVez = await t.dueno('/api/ventas', v);
  assert.deepEqual([otraVez.status, otraVez.cuerpo.duplicada, otraVez.cuerpo.total], [200, true, 195_000]);
  assert.deepEqual([t.cuenta('ventas'), t.cuenta('mayoreo_ventas'), t.lineasDe(v.id).length], [1, 1, lineas.length]);

  // Otra venta con la misma caja: ya se vendió y no queda nada escrito.
  const segunda = await t.cobrar([folio]);
  assert.equal(segunda.status, 409);
  assert.match(segunda.cuerpo.error, /ya se vendió/);
  assert.equal(t.cuenta('ventas'), 1);
  assert.match((await t.dueno(`/api/mayoreo/caja?folio=${folio}`, undefined, 'GET')).cuerpo.error, /ya se vendió/);

  // Vendida ya no cuenta para el tope: se pueden tener otra vez dos chicas vivas.
  await t.publicada('chica', { desde: 10 });
  await t.publicada('chica', { desde: 20 });
});

test('una caja mediana y una grande en el mismo ticket: se cobran las dos y cada una queda ligada a la venta', async () => {
  const t = montar();
  t.db.prepare('update productos set stock = 30').run();
  const mediana = await t.publicada('mediana');                 // 20 productos de a 3
  const grande = await t.publicada('grande', { desde: 0 });      // 34 productos: comparte piezas con la mediana
  const v = t.venta([mediana, grande], { forma_pago: 'tarjeta' });
  const r = await t.dueno('/api/ventas', v);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.total, 360_000 + 550_000);
  const lineas = t.lineasDe(v.id);
  assert.equal(lineas.reduce((n, l) => n + l.cantidad, 0), 160);
  assert.equal(lineas.reduce((n, l) => n + l.precio * l.cantidad, 0), 910_000);
  assert.deepEqual(t.db.prepare('select precio, piezas from mayoreo_ventas where venta_id = ? order by precio').all(v.id).map((f) => ({ ...f })), [{ precio: 360_000, piezas: 60 }, { precio: 550_000, piezas: 100 }]);
  assert.deepEqual([t.bulto(mediana).estado, t.bulto(grande).estado], ['cancelado', 'cancelado']);
  assert.equal(t.stock(0), 24, '3 en cada caja salieron al armar');
});

test('la caja se cobra sola: con piezas sueltas, descuento, pedido, sin red, cantidad 2 o repetida no se cobra y no se escribe nada', async () => {
  const t = montar();
  const folio = await t.publicada('chica');
  const base = t.venta([folio]);
  const intentos: [Record<string, unknown>, number, RegExp | string][] = [
    [{ ...base, lineas: [...base.lineas, { producto_id: PRODUCTO, cantidad: 1 }] }, 400, MENSAJE_CAJA_SOLA],
    [{ ...base, descuento_id: uuid() }, 400, MENSAJE_CAJA_SOLA],
    [{ ...base, pedido_id: uuid(), anticipo: 0 }, 400, MENSAJE_CAJA_SOLA],
    [{ ...base, sin_red: true }, 409, /no se cobra sin red/],
    [{ ...base, lineas: [{ ...base.lineas[0], cantidad: 2 }] }, 400, /Caja de mayoreo inválida/],
    [{ ...base, lineas: [{ ...base.lineas[0], caja_mayoreo: 'ED-000001' }] }, 400, /Caja de mayoreo inválida/],
    [{ ...base, lineas: [base.lineas[0], base.lineas[0]] }, 400, /dos veces/],
    [{ ...base, forma_pago: 'efectivo', efectivo: 190_000 }, 400, /El efectivo no alcanza/],
  ];
  for (const [cuerpo, status, error] of intentos) {
    const r = await t.dueno('/api/ventas', { ...cuerpo, id: uuid() });
    assert.equal(r.status, status, JSON.stringify(r.cuerpo));
    if (typeof error === 'string') assert.equal(r.cuerpo.error, error); else assert.match(r.cuerpo.error, error);
  }
  assert.deepEqual([t.cuenta('ventas'), t.cuenta('venta_lineas'), t.cuenta('mayoreo_ventas'), t.bulto(folio).estado], [0, 0, 0, 'abierto']);
  assert.deepEqual(await t.enSitio(), [folio]);
  // Sin publicar tampoco: primero se publica.
  const armando = await t.publicada('mediana', { desde: 12, publicar: false });
  const r = await t.cobrar([armando]);
  assert.equal(r.status, 409);
  assert.match(r.cuerpo.error, /todavía no está publicada/);
  // Un ticket normal sigue igual, con o sin cajas publicadas.
  const normal = await t.dueno('/api/ventas', { id: uuid(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000, caja: 'Caja 1' });
  assert.deepEqual([normal.status, normal.cuerpo.total], [201, 25000]);
});

test('si la caja deja de estar a la venta entre la lectura y el cobro, el batch completo se deshace y el aviso dice qué pasó', async () => {
  for (const [que, mensaje] of [['regresar', /se regresó a piso/], ['despublicar', /todavía no está publicada/], ['republicar', /cambió mientras se cobraba/]] as const) {
    const t = montar();
    const folio = await t.publicada('chica');
    const lote = t.env.DB.batch.bind(t.env.DB);
    let intervino = false;
    // Justo antes del batch de la venta, alguien en /bultos la regresa a piso, la despublica o la despublica y vuelve a publicar.
    t.env.DB.batch = (async (sentencias: D1PreparedStatement[]) => {
      if (!intervino) {
        intervino = true;
        t.env.DB.batch = lote;
        if (que === 'regresar') assert.equal((await t.cap(`/api/bultos/${folio}/cancelar`, {})).status, 200);
        else assert.equal((await t.cap(`/api/bultos/${folio}/despublicar`, {})).status, 200);
        if (que === 'republicar') assert.equal((await t.cap(`/api/bultos/${folio}/publicar`, { sin_caducidad: true })).status, 200);
      }
      return lote(sentencias);
    }) as typeof t.env.DB.batch;
    const r = await t.cobrar([folio]);
    assert.equal(intervino, true);
    assert.equal(r.status, 409, `${que}: ${JSON.stringify(r.cuerpo)}`);
    assert.match(r.cuerpo.error, mensaje);
    assert.match(r.cuerpo.error, /Quítala del ticket/);
    assert.deepEqual([t.cuenta('ventas'), t.cuenta('venta_lineas'), t.cuenta('mayoreo_ventas')], [0, 0, 0], que);
    assert.equal(t.bulto(folio).estado, que === 'regresar' ? 'cancelado' : 'abierto');
    assert.equal(t.stock(0), que === 'regresar' ? 9 : 6);
    // La que se volvió a publicar se cobra en el siguiente intento.
    if (que === 'republicar') assert.equal((await t.cobrar([folio])).status, 201);
  }
});

test('después de cobrada: devolver una pieza regresa lo que costó dentro de la caja y la pieza vuelve a piso; cancelar el ticket regresa todo', async () => {
  const t = montar();
  const folio = await t.publicada('chica');
  const v = t.venta([folio], { forma_pago: 'efectivo', efectivo: 195_000 });
  assert.equal((await t.dueno('/api/ventas', v)).status, 201);
  const [primera] = t.lineasDe(v.id);
  assert.deepEqual([primera.precio, primera.cantidad], [6500, 3]);
  const dev = await t.dueno(`/api/ventas/${v.id}/lineas/${primera.id}/cancelar`, { id: uuid(), cantidad: 1, motivo: 'salió rota', caja: 'Caja 1' });
  assert.equal(dev.status, 201, JSON.stringify(dev.cuerpo));
  assert.equal((t.db.prepare('select importe from devoluciones where venta_id = ?').get(v.id) as { importe: number }).importe, 6500);
  assert.equal(t.stock(0), 7, 'la devuelta entra a la existencia de Soledad');
  const todo = await t.dueno(`/api/ventas/${v.id}/cancelar`, { motivo: 'se arrepintió', caja: 'Caja 1' });
  assert.equal(todo.status, 200, JSON.stringify(todo.cuerpo));
  for (let i = 0; i < 10; i += 1) assert.equal(t.stock(i), 9, 'todas las piezas quedan otra vez en piso');
  assert.equal(t.bulto(folio).estado, 'cancelado', 'la caja no revive: sus piezas se venden sueltas');
  assert.match((await t.dueno(`/api/mayoreo/caja?folio=${folio}`, undefined, 'GET')).cuerpo.error, /ya se vendió/);
});

test('un socio gana Dolarones sobre lo que pagó, como en cualquier venta (decisión pendiente de Isaac: hoy no hay regla aparte para mayoreo)', async () => {
  const t = montar();
  const folio = await t.publicada('chica');
  const cliente = uuid();
  t.db.prepare(`insert into clientes (id, numero, nombre, telefono, bases_version, registrado_por, creado_en) values (?, 7, 'Socia', '4441234567', 'v', 'x', '')`).run(cliente);
  const r = await t.cobrar([folio], { cliente_id: cliente });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.total, 195_000);
  assert.ok(r.cuerpo.ganados > 0, 'gana como en cualquier venta');
});
