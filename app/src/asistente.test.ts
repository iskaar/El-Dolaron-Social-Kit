// node --test src/asistente.test.ts: enlace privado del asistente de WhatsApp (Issues #296 y #499).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda } from './prueba-d1.ts';
import { cuposPromocion } from './asistente.ts';
import { catalogoPublico } from './catalogo.ts';

const TOKEN = 'token-de-prueba-largo-0123456789';

type Datos = { nombre: string; precio: number; estado?: string; analisis?: string; stock?: number; sinInventario?: number;
  codigo?: string; categoria?: string; talla?: string; fotoKey?: string };
function producto(t: ReturnType<typeof tienda>, datos: Datos) {
  const id = crypto.randomUUID();
  t.db.prepare(`insert into productos (id, codigo, nombre, precio_lista, precio, estado_fisico, estado_analisis, stock, sin_inventario,
      categoria, talla, foto_key, semana_ingreso, creado_en, actualizado_en)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'S41', '2026-10-12T10:00:00Z', '2026-10-12T10:00:00Z')`)
    .run(id, datos.codigo ?? `ED-${crypto.randomUUID().slice(0, 8)}`, datos.nombre, datos.precio, datos.precio,
      datos.estado ?? 'nuevo', datos.analisis ?? 'listo', datos.stock ?? 1, datos.sinInventario ?? 0,
      datos.categoria ?? 'otros', datos.talla ?? null, datos.fotoKey ?? '');
  return id;
}

function abrir() {
  const t = tienda();
  t.env.ASISTENTE_TOKEN = TOKEN;
  producto(t, { nombre: 'Camisa polo caballero', precio: 25000 });
  producto(t, { nombre: 'Camisa dañada', precio: 9000, estado: 'danado' });
  producto(t, { nombre: 'Camisa sin revisar', precio: 9000, analisis: 'pendiente' });
  producto(t, { nombre: 'Camisa agotada', precio: 9000, stock: 0 });
  producto(t, { nombre: 'Bin de camisas', precio: 45000, stock: 0, sinInventario: 1 });
  producto(t, { nombre: 'Pantalón de mezclilla', precio: 30000 });
  return t;
}
const cabecera = (token: string | null) => (token === null ? {} : { 'x-asistente-token': token });

test('solo lista piezas nuevas, revisadas y con existencia; el bin sin inventario sí aparece', async () => {
  const t = abrir();
  try {
    const r = await t.pedir('/api/asistente/productos?q=camisa', undefined, 'GET', cabecera(TOKEN));
    assert.equal(r.status, 200);
    const nombres = r.cuerpo.productos.map((p: { nombre: string }) => p.nombre).sort();
    assert.deepEqual(nombres, ['Bin de camisas', 'Camisa polo caballero']);
    const polo = r.cuerpo.productos.find((p: { nombre: string }) => p.nombre === 'Camisa polo caballero');
    assert.match(polo.precio, /250/);
    // Sin existencias exactas ni campos internos; sin foto la pieza no sale en el catálogo público: ni código ni foto.
    assert.equal(Object.keys(polo).sort().join(','), 'codigo,disponibilidad,foto,nombre,precio,talla,tiendas,url');
    assert.deepEqual([polo.codigo, polo.foto, polo.url], [null, null, null]);
  } finally { t.db.close(); }
});

test('#499: filtra por categoría, talla y rango de precio en pesos; disponibilidad sin cifras', async () => {
  const t = abrir();
  try {
    producto(t, { nombre: 'Blusa M', precio: 15000, categoria: 'ropa', talla: 'M', stock: 10 });
    producto(t, { nombre: 'Blusa L', precio: 15000, categoria: 'ropa', talla: 'L', stock: 2 });
    producto(t, { nombre: 'Playera niño', precio: 9000, categoria: 'ropa', talla: 'Niño 6 años / M', stock: 1 });
    producto(t, { nombre: 'Blusa cara M', precio: 60000, categoria: 'ropa', talla: 'M' });
    producto(t, { nombre: 'Licuadora', precio: 40000, categoria: 'hogar' });
    const buscar = async (consulta: string) => {
      const r = await t.pedir(`/api/asistente/productos?${consulta}`, undefined, 'GET', cabecera(TOKEN));
      assert.equal(r.status, 200, consulta);
      return r.cuerpo.productos as { nombre: string; disponibilidad: string }[];
    };
    const nombres = (lista: { nombre: string }[]) => lista.map((p) => p.nombre).sort();
    assert.deepEqual(nombres(await buscar('categoria=hogar')), ['Licuadora']);
    // «M» de adulto no trae la de niño; «m» en minúscula también sirve.
    assert.deepEqual(nombres(await buscar('categoria=ropa&talla=m')), ['Blusa M', 'Blusa cara M']);
    assert.deepEqual(nombres(await buscar('talla=Ni%C3%B1o%206%20a%C3%B1os')), ['Playera niño']);
    assert.deepEqual(nombres(await buscar('categoria=ropa&talla=M&max=200')), ['Blusa M']);
    // #934: las bandas de precio («Ropa $300») no salen; antes tapaban las piezas de verdad.
    assert.deepEqual(nombres(await buscar('min=300&max=500')), ['Bin de camisas', 'Licuadora', 'Pantalón de mezclilla']);
    const ropa = await buscar('categoria=ropa');
    const de = (n: string) => ropa.find((p) => p.nombre === n)!.disponibilidad;
    assert.equal(de('Blusa M'), 'disponible');
    assert.equal(de('Blusa L'), 'quedan pocas');
    assert.equal(de('Playera niño'), 'última pieza');
    assert.equal(JSON.stringify(ropa).includes('stock'), false);
  } finally { t.db.close(); }
});

test('#1152: busca por código exacto (sin distinguir mayúsculas) y solo si la pieza sigue a la venta', async () => {
  const t = abrir();
  try {
    t.env.HOST_PORTAL = 'dolarones.eldolaron.com';
    const id = producto(t, { nombre: 'Sudadera gris', precio: 20000, codigo: 'ED-000777', fotoKey: 'fotos/sudadera.jpg' });
    producto(t, { nombre: 'Sudadera azul', precio: 21000, codigo: 'ED-0007770', fotoKey: 'fotos/azul.jpg' });
    const porCodigo = async (codigo: string) => {
      const r = await t.pedir(`/api/asistente/productos?codigo=${encodeURIComponent(codigo)}`, undefined, 'GET', cabecera(TOKEN));
      assert.equal(r.status, 200, codigo);
      return r.cuerpo.productos as { nombre: string; codigo: string | null; disponibilidad: string; foto: string | null }[];
    };
    for (const codigo of ['ED-000777', 'ed-000777', ' ED-000777 ']) {
      const lista = await porCodigo(codigo);
      assert.deepEqual(lista.map((p) => [p.nombre, p.codigo, p.disponibilidad]), [['Sudadera gris', 'ED-000777', 'última pieza']], codigo);
      assert.equal(lista[0].foto, 'https://dolarones.eldolaron.com/api/catalogo/foto/ED-000777');
    }
    // Ni un pedazo del código ni un comodín traen otra pieza.
    assert.deepEqual(await porCodigo('ED-00077'), []);
    assert.deepEqual(await porCodigo('ED-%'), []);
    assert.deepEqual(await porCodigo('ED-999999'), []);
    // Vendida o apartada (sin existencia a la venta): lista vacía, igual que en la búsqueda por nombre.
    t.db.prepare('update productos set stock = 0 where id = ?').run(id);
    assert.deepEqual(await porCodigo('ED-000777'), []);
  } finally { t.db.close(); }
});

test('#1161 (WA-07): cada pieza dice en qué tienda está (sin cantidades) y se puede filtrar por tienda', async () => {
  const t = abrir();
  try {
    const salk = producto(t, { nombre: 'Chamarra Salk', precio: 50000, stock: 0, categoria: 'ropa' });
    t.db.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 2, '2026-12-01T00:00:00Z')`).run(salk);
    const ambas = producto(t, { nombre: 'Chamarra ambas', precio: 50000, stock: 1, categoria: 'ropa' });
    t.db.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'romero', 1, '2026-12-01T00:00:00Z')`).run(ambas);
    producto(t, { nombre: 'Chamarra Soledad', precio: 50000, stock: 3, categoria: 'ropa' });
    const buscar = async (consulta: string) => {
      const r = await t.pedir(`/api/asistente/productos?${consulta}`, undefined, 'GET', cabecera(TOKEN));
      assert.equal(r.status, 200, consulta);
      return Object.fromEntries((r.cuerpo.productos as { nombre: string; tiendas: string[] }[]).map((p) => [p.nombre, p.tiendas]));
    };
    assert.deepEqual(await buscar('q=chamarra'), { 'Chamarra Salk': ['Avenida Salk'], 'Chamarra ambas': ['Soledad', 'Coronel Romero'], 'Chamarra Soledad': ['Soledad'] });
    assert.deepEqual(Object.keys(await buscar('q=chamarra&tienda=salk')), ['Chamarra Salk']);
    assert.deepEqual(Object.keys(await buscar('q=chamarra&tienda=soledad')).sort(), ['Chamarra Soledad', 'Chamarra ambas']);
    assert.deepEqual(Object.keys(await buscar('q=chamarra&tienda=romero')), ['Chamarra ambas']);
    assert.equal((await t.pedir('/api/asistente/productos?tienda=centro', undefined, 'GET', cabecera(TOKEN))).status, 400);
    assert.doesNotMatch(JSON.stringify(await buscar('q=chamarra')), /unidades|"2"|stock/);
  } finally { t.db.close(); }
});

test('#1161 (WA-13): el código de una pieza ya vendida devuelve qué era (categoría, talla y precio), sin datos de nadie', async () => {
  const t = abrir();
  try {
    producto(t, { nombre: 'Sudadera gris', precio: 20000, codigo: 'ED-000888', stock: 0, categoria: 'ropa', talla: 'M' });
    const r = await t.pedir('/api/asistente/productos?codigo=ed-000888', undefined, 'GET', cabecera(TOKEN));
    assert.deepEqual(r.cuerpo.productos, []);
    assert.equal(r.cuerpo.vendida.categoria, 'ropa');
    assert.equal(r.cuerpo.vendida.talla, 'M');
    assert.match(r.cuerpo.vendida.precio, /200/);
    assert.deepEqual(Object.keys(r.cuerpo.vendida).sort(), ['categoria', 'precio', 'talla']);
    // Un código que no existe: solo la lista vacía.
    assert.deepEqual((await t.pedir('/api/asistente/productos?codigo=ED-999999', undefined, 'GET', cabecera(TOKEN))).cuerpo, { productos: [] });
  } finally { t.db.close(); }
});

test('#499: categoría o precio inválidos se rechazan en vez de buscar todo', async () => {
  const t = abrir();
  try {
    const r = await t.pedir('/api/asistente/productos?categoria=armas', undefined, 'GET', cabecera(TOKEN));
    assert.equal(r.status, 400);
    assert.ok(r.cuerpo.categorias.includes('ropa'));
    assert.equal((await t.pedir('/api/asistente/productos?max=-5', undefined, 'GET', cabecera(TOKEN))).status, 400);
    assert.equal((await t.pedir('/api/asistente/productos?min=abc', undefined, 'GET', cabecera(TOKEN))).status, 400);
  } finally { t.db.close(); }
});

test('#499 B.4: código, foto y enlace solo de piezas del catálogo público, y la foto sí se sirve', async () => {
  const t = abrir();
  try {
    t.env.HOST_PORTAL = 'dolarones.eldolaron.com';
    const id = producto(t, { nombre: 'Sudadera gris', precio: 20000, codigo: 'ED-000777', fotoKey: 'fotos/sudadera.jpg' });
    await t.env.FOTOS.put('fotos/sudadera.jpg', new Uint8Array([0xff, 0xd8, 0xff]), { httpMetadata: { contentType: 'image/jpeg' } });
    const r = await t.pedir('/api/asistente/productos?q=sudadera', undefined, 'GET', cabecera(TOKEN));
    const [pieza] = r.cuerpo.productos;
    assert.equal(pieza.codigo, 'ED-000777');
    assert.equal(pieza.foto, 'https://dolarones.eldolaron.com/api/catalogo/foto/ED-000777');
    assert.equal(pieza.url, 'https://eldolaron.com/?pieza=ED-000777#catalogo');
    const foto = await catalogoPublico(new Request(pieza.foto), t.env, new URL(pieza.foto));
    assert.equal(foto?.status, 200);
    assert.equal(foto?.headers.get('content-type'), 'image/jpeg');
    // La misma pieza de un tercero (no VENDIBLE) no expone código ni foto.
    t.db.prepare(`update productos set propietario = 'fep' where id = ?`).run(id);
    const ajena = (await t.pedir('/api/asistente/productos?q=sudadera', undefined, 'GET', cabecera(TOKEN))).cuerpo.productos[0];
    assert.deepEqual([ajena.codigo, ajena.foto, ajena.url], [null, null, null]);
  } finally { t.db.close(); }
});

// Venta dentro de las ventanas de promo de estas pruebas: el cupo solo cuenta las de la ventana vigente.
const venta = (t: ReturnType<typeof tienda>, promo: number, cancelada = 0) =>
  t.db.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, promo, cancelada)
    values (?, 30000, 'efectivo', 30000, 0, '2026-10-24T18:00:00.000Z', '', ?, ?)`).run(crypto.randomUUID(), promo, cancelada);

test('#499: cupos de la promo con el mismo cupo y ventana que la caja', async () => {
  const t = abrir();
  try {
    const ahora = Date.parse('2026-10-24T20:00:00Z');
    assert.deepEqual(await cuposPromocion(t.env, ahora), { estado: 'sin_promo', restantes: 0, mensaje: 'No hay promoción vigente.' });
    Object.assign(t.env, { PROMO_DESDE: '2026-10-24T17:00:00Z', PROMO_HASTA: '2026-10-26T02:00:00Z', PROMO_CUPO: '3' });
    venta(t, 10000); venta(t, 0); venta(t, 10000, 1);
    const vigente = await cuposPromocion(t.env, ahora);
    assert.equal(vigente.estado, 'vigente');
    assert.equal(vigente.restantes, 2, 'una con promo cuenta; sin promo y cancelada no');
    assert.match(String(vigente.descuento), /100/);
    assert.match(String(vigente.compra_minima), /300/);
    assert.match(String(vigente.desde), /24 de octubre/);
    assert.equal((await cuposPromocion(t.env, Date.parse('2026-10-24T16:00:00Z'))).estado, 'proxima');
    const fin = await cuposPromocion(t.env, Date.parse('2026-10-26T02:00:00Z'));
    assert.deepEqual([fin.estado, fin.restantes], ['terminada', 0]);
  } finally { t.db.close(); }
});

test('#499: promo agotada devuelve 0 y «ya se acabaron» por la ruta del asistente', async () => {
  const t = abrir();
  try {
    // Ventana que cubre «ahora» para probar la ruta real, sin reloj inyectado.
    Object.assign(t.env, { PROMO_DESDE: '2020-01-01T00:00:00Z', PROMO_HASTA: '2099-01-01T00:00:00Z', PROMO_CUPO: '2' });
    venta(t, 10000);
    const una = await t.pedir('/api/asistente/promocion', undefined, 'GET', cabecera(TOKEN));
    assert.equal(una.status, 200);
    assert.deepEqual([una.cuerpo.estado, una.cuerpo.restantes], ['vigente', 1]);
    venta(t, 10000);
    const agotada = (await t.pedir('/api/asistente/promocion', undefined, 'GET', cabecera(TOKEN))).cuerpo;
    assert.deepEqual([agotada.estado, agotada.restantes], ['agotada', 0]);
    assert.match(agotada.mensaje, /Ya se acabaron/);
    assert.equal((await t.pedir('/api/asistente/promocion', undefined, 'GET', cabecera(null))).status, 401);
  } finally { t.db.close(); }
});

test('los comodines de la búsqueda no devuelven todo el catálogo', async () => {
  const t = abrir();
  try {
    const r = await t.pedir('/api/asistente/productos?q=%25', undefined, 'GET', cabecera(TOKEN));
    assert.deepEqual(r.cuerpo.productos.map((p: { nombre: string }) => p.nombre), []);
  } finally { t.db.close(); }
});

test('sin token correcto o sin configurar, la tienda no responde datos', async () => {
  const t = abrir();
  try {
    assert.equal((await t.pedir('/api/asistente/productos?q=camisa', undefined, 'GET', cabecera(null))).status, 401);
    assert.equal((await t.pedir('/api/asistente/productos?q=camisa', undefined, 'GET', cabecera('otro'))).status, 401);
    t.env.ASISTENTE_TOKEN = undefined;
    assert.equal((await t.pedir('/api/asistente/productos?q=camisa', undefined, 'GET', cabecera(TOKEN))).status, 503);
  } finally { t.db.close(); }
});

test('otras rutas del asistente responden 404 aun con token', async () => {
  const t = abrir();
  try {
    // #1154: apartar y comprobante ya existen; cancelar, cobrar o abonar desde el asistente, no.
    for (const ruta of ['cancelar', 'cobrar', 'abonos', 'pedidos']) assert.equal((await t.pedir(`/api/asistente/${ruta}`, {}, 'POST', cabecera(TOKEN))).status, 404, ruta);
  } finally { t.db.close(); }
});

test('resumen anónimo (#1030): guarda solo la lista cerrada en Analytics Engine y rechaza todo lo demás', async () => {
  const t = abrir();
  try {
    const puntos: { blobs: string[]; doubles: number[]; indexes: string[] }[] = [];
    t.env.EVENTOS = { writeDataPoint: (p: never) => { puntos.push(p); } } as never;
    const bueno = { tipo: 'text', resolucion: 'fija:sucursal:salk', primero: true, anuncio: true, escalo: false, herramienta: 'buscar_productos' };
    const enviar = (cuerpo: unknown, token: string | null = TOKEN) => t.pedir('/api/asistente/resumen', cuerpo, 'POST', cabecera(token));

    assert.equal((await enviar(bueno)).status, 204);
    assert.deepEqual(puntos, [{ blobs: ['whatsapp_resumen', 'text', 'fija:sucursal:salk', '1', '1', '0', 'buscar_productos'], doubles: [1], indexes: ['whatsapp_resumen'] }]);

    // Sin token, o con cualquier dato fuera de la lista (teléfono, texto, ids, campos extra), no se guarda nada.
    assert.equal((await enviar(bueno, null)).status, 401);
    for (const malo of [{ ...bueno, telefono: '5214421234567' }, { ...bueno, tipo: '5214421234567' }, { ...bueno, resolucion: 'fija:quiero una camisa' },
      { ...bueno, herramienta: 'camisa roja' }, { ...bueno, escalo: 'no' }, { ...bueno, texto: 'hola' }, { tipo: 'text' }, 'hola', [bueno]]) {
      assert.equal((await enviar(malo)).status, 400, JSON.stringify(malo));
    }
    assert.equal(puntos.length, 1);

    // Sin dataset (local, pruebas) responde igual y no falla; si escribir lanza, tampoco rompe.
    t.env.EVENTOS = undefined;
    assert.equal((await enviar(bueno)).status, 204);
    t.env.EVENTOS = { writeDataPoint: () => { throw new Error('sin cuota'); } } as never;
    assert.equal((await enviar(bueno)).status, 204);
    // Solo por POST: no se puede leer nada de vuelta.
    assert.equal((await t.pedir('/api/asistente/resumen', undefined, 'GET', cabecera(TOKEN))).status, 404);
  } finally { t.db.close(); }
});

test('#1161 (WA-09): el «pago confirmado» trae dirección y horario de la tienda de recoger, de la ficha del asistente', async () => {
  const { textoPagoConfirmado, ubicacionDe } = await import('./whatsapp-cliente.ts');
  const { TIENDAS } = await import('./cuentas.ts');
  const { SUCURSALES, horarioDe } = await import('../../whatsapp/sucursales.mjs');
  for (const [clave, t] of Object.entries(TIENDAS)) {
    const s = SUCURSALES[clave as keyof typeof SUCURSALES];
    assert.equal(ubicacionDe(t.nombre), `📍 ${s.direccion}\n🕒 ${horarioDe(s)}`, clave);
  }
  assert.equal(ubicacionDe('Tienda nueva'), '');   // sin ficha confirmada no se inventa nada
  const texto = textoPagoConfirmado({ folio: 7, pagado: 10000, falta: 0, vence_en: '2026-12-24T18:00:00Z', recoge: 'Coronel Romero' });
  assert.match(texto, /en la tienda Coronel Romero\. Ya quedó pagado: solo pasa a recogerlo\.\n📍 Prol\. Coronel Romero 515-A\n🕒 Lunes a sábado.*Domingos cerrado$/);
});
