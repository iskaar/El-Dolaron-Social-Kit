// node --test src/vender.test.ts: API real, SQLite con migraciones y lógica del navegador.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';
import { tienda, DUENO, datosTransferencia } from './prueba-d1.ts';
import { olvidarVentasRecomendadas, olvidarLlamativas, limpiarFrase } from './vender.ts';
import { permiso, puede, esDeCaja, type Rol } from './cuentas.ts';
import * as venta from '../public/venta.js';
import { textoWhatsApp, telefonoInteresado, codigoDeRespuesta, enlaceApartar, textoSeguimiento, compartirTarjetas, crearTarjeta, partirNombre,
  fechaLegible, horaLegible, tituloLista, textoAvisoCliente, textoBienvenidaSocio, enlaceCliente, estadoMia, agruparMias,
  GRUPOS_MIAS, grupoMia, tableroMias, urgeMia, pasoMia, historiaMia, avanceEscalon, textoFaltaEscalon, escalonDe, comisionMes, gananciasDe, mesesDe,
  diaLegible, semanaLegible, nombreMes, tiendaSugerida, notaRecoge, otraLaQuiere } from '../public/vender.js';

function pieza(db: DatabaseSync, cambios: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  const fila = { id, codigo: `ED-${String((db.prepare('select count(*) as n from productos').get()!.n as number) + 1).padStart(6, '0')}`,
    nombre: 'Blusa de algodón', categoria: 'ropa', talla: 'M', marca: 'Target', precio: 20000, precio_lista: 30000,
    estado_analisis: 'listo', estado_fisico: 'nuevo', stock: 1, sin_inventario: 0, destino: 'etiqueta',
    foto_key: `fotos/${id}.jpg`, propietario: 'dolaron', semana_ingreso: 'S43',
    creado_en: new Date().toISOString(), actualizado_en: new Date().toISOString(), ...cambios };
  db.prepare(`insert into productos (${Object.keys(fila).join(',')}) values (${Object.keys(fila).map(() => '?').join(',')})`).run(...Object.values(fila) as never[]);
  return fila;
}
const registro = (producto_id: string, extra: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(), producto_id, cliente: 'Ana', telefono: '4441234567', nota: '', ...extra,
});
function usuario(db: DatabaseSync, correo: string, rol: Rol, nombre = 'Marta') {
  db.prepare("insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, ?, ?, 1, ?, '', '')")
    .run(correo, nombre, rol, rol === 'computadora' ? 'soledad' : '');   // R2 de #793: la computadora cobra solo con tienda
}

test('#985 texto de una pieza: nombre, talla (sin marca), remate de emojis, precio con «antes», código; sin enlace ni cierre', () => {
  assert.equal(textoWhatsApp([{ nombre: 'Blusa de algodón', marca: 'Ejemplo', talla: 'M', precio: 20050, precio_lista: 30000, codigo: 'ED-001234' }]),
    'Blusa de algodón 🔥🔥🔥\nTalla M\n$200.50 (antes $300)\nED-001234');   // 1234 % 4 = 2
  // La marca no se comparte (aunque la pieza la tenga). El renglón de la talla solo sale si hay talla; precio de lista igual o menor no lleva «antes».
  const base = { nombre: 'Jarrón\n azul', precio: 10000, precio_lista: 10000, codigo: 'ED-1' };
  assert.equal(textoWhatsApp([{ ...base, marca: ' Target ', talla: null }]), 'Jarrón azul 😍😍😍\n$100\nED-1');
  assert.equal(textoWhatsApp([{ ...base, marca: '', talla: ' 28 ' }]), 'Jarrón azul 😍😍😍\nTalla 28\n$100\nED-1');
  assert.equal(textoWhatsApp([{ ...base, marca: 'Target', talla: '28' }]), textoWhatsApp([{ ...base, marca: '', talla: '28' }]), 'con o sin marca, el mismo texto');
  assert.ok(!textoWhatsApp([{ ...base, marca: 'Target', talla: 'M' }]).includes('Target'));
  assert.equal(textoWhatsApp([{ ...base, marca: '', talla: null }]), 'Jarrón azul 😍😍😍\n$100\nED-1');
  assert.equal(textoWhatsApp([{ ...base }]), 'Jarrón azul 😍😍😍\n$100\nED-1');
  assert.equal(textoWhatsApp([{ ...base, precio_lista: 5000 }]), 'Jarrón azul 😍😍😍\n$100\nED-1');
  // Lo retirado a propósito: ni enlace, ni apartado, envíos o dirección (también para la revendedora). Los emojis son solo el remate del nombre.
  const texto = textoWhatsApp([{ ...base, marca: 'Target', talla: 'M', precio_lista: 30000, tiendas: ['Avenida Salk'] }]);
  assert.ok(!/https?:|Apártala|Envíos|Hidalgo|7 días|\$100 por/u.test(texto), texto);
  assert.throws(() => textoWhatsApp([]), /de 1 a 10 piezas/);
  assert.throws(() => textoWhatsApp(Array(11).fill({})), /de 1 a 10 piezas/);
});

test('#985 el remate del nombre rota con los dígitos del código (módulo 4) y sin dígitos es el primero', () => {
  const con = (codigo: string) => textoWhatsApp([{ codigo, nombre: 'Blusa de algodón', precio: 20000, precio_lista: 20000 }]).split('\n')[0];
  assert.equal(con('ED-001236'), 'Blusa de algodón 🤩🤩🤩');   // 1236 % 4 = 0
  assert.equal(con('ED-001237'), 'Blusa de algodón 😍😍😍');   // 1
  assert.equal(con('ED-001234'), 'Blusa de algodón 🔥🔥🔥');   // 2
  assert.equal(con('ED-001235'), 'Blusa de algodón ✨✨✨');   // 3
  assert.equal(con('ED-4'), 'Blusa de algodón 🤩🤩🤩');
  assert.equal(con('SK'), 'Blusa de algodón 🤩🤩🤩');   // sin dígitos
  assert.equal(con('ED-001234'), con('ED-001234'), 'la misma pieza siempre lleva el mismo remate');
});

test('#985 varias piezas: un renglón por pieza con la talla si existe y sin marca, sin cierre, hasta diez', () => {
  assert.equal(textoWhatsApp([
    { codigo: 'ED-001234', nombre: 'Blusa de algodón', marca: 'Ejemplo', talla: 'M', precio: 20000, precio_lista: 30000 },
    { codigo: 'ED-001235', nombre: 'Bolsa  tejida', marca: '', talla: null, precio: 15050, precio_lista: 15050 },
    { codigo: 'ED-001236', nombre: 'Playera', marca: '', talla: 'L', precio: 12000, precio_lista: 12000 },
  ]), 'ED-001234 · Blusa de algodón · Talla M · $200\nED-001235 · Bolsa tejida · $150.50\nED-001236 · Playera · Talla L · $120');
  const diez = textoWhatsApp(Array.from({ length: 10 }, (_, n) => ({ codigo: `ED-${n}`, nombre: 'Blusa', precio: 10001, precio_lista: 20000 })));
  assert.equal(diez.split('\n').length, 10);
  assert.ok(diez.startsWith('ED-0 · Blusa · $100.01\nED-1'));
  assert.ok(!/antes|https?:|Apártala|[\u{1F300}-\u{1FAFF}✨]/u.test(diez), 'varias: renglones sin emojis');
});

test('el seguimiento a un interesado de la revendedora no promete el anticipo (#575)', () => {
  const i = { cliente: 'Ana', nombre: 'Blusa', codigo: 'ED-1', disponibilidad: 'Disponible' };
  assert.ok(!/\$100|7 días/.test(textoSeguimiento(i, true)));
  assert.match(textoSeguimiento(i), /\$100 por 7 días/);
});

test('#875: /vender da Compartir en un toque al personal y «La quiere» termina en «Ya pagó: apartar» o «Solo anotar»', () => {
  const html = readFileSync('public/vender.html', 'utf8').replace(/\r\n/g, '\n');
  // El botón Compartir de cada tarjeta ya no nace oculto ni se muestra solo en modo revendedora.
  assert.match(html, /<button type="button" class="principal compartir-uno">Compartir<\/button>/);
  assert.ok(!/compartir-uno'\)\.hidden/.test(html));
  // Dos salidas; «Ya pagó» solo navega con enlaceApartar y no llama a /api/interesados.
  assert.match(html, /<button id="apartar-ya" class="principal" type="button">Ya pagó: apartar<\/button><button id="guardar" type="submit">Solo anotar<\/button>/);
  const apartar = html.match(/\$\('apartar-ya'\)\.addEventListener\('click'[\s\S]*?\n\}\);\n/)![0];
  assert.match(apartar, /location\.href = enlaceApartar\(\{ codigo: piezaInteresado\.codigo, cliente, telefono \}\)/);
  assert.ok(!apartar.includes('/api/interesados'));
  assert.match(apartar, /if \(!telefono\)/);   // /pedidos exige el WhatsApp: vacío o inválido no navega
  assert.match(html, /\$\('apartar-ya'\)\.hidden = true;/);   // la revendedora no aparta: la tienda registra el pago
  // El tamaño táctil es de todos: ya no cuelga de body.rev.
  const reglas = html.match(/<style>([\s\S]*?)<\/style>/)![1];
  assert.match(reglas, /\n {2}body \{[^}]*font-size: 18px/);
  assert.match(reglas, /\n {2}button, \.boton \{[^}]*min-height: 56px/);
  assert.deepEqual([...reglas.matchAll(/body\.rev [^{]+/g)].map((m) => m[0].trim()), ['body.rev .solo-caja', 'body.rev #ver-mias', 'body.rev #ver-interesados']);
});

test('teléfono opcional: valida, normaliza +52 y rechaza tipos y letras; código pegado o escaneado', () => {
  for (const valor of ['', '  ']) assert.equal(telefonoInteresado(valor), '');
  for (const valor of ['4441234567', '+52 (444) 123-4567', '52 444 123 4567']) assert.equal(telefonoInteresado(valor), '4441234567');
  for (const valor of ['123', '1 4441234567', 'abc4441234567', '++++++++', 4441234567, {}, null, ' '.repeat(25)]) assert.equal(telefonoInteresado(valor), null);
  assert.equal(codigoDeRespuesta('quiero la ed-000123, por favor'), 'ED-000123');
  assert.equal(codigoDeRespuesta('123\n'), 'ED-000123');
  assert.equal(codigoDeRespuesta('me apartas la ED-2335?'), 'ED-002335');
  assert.equal(codigoDeRespuesta('quiero dos'), null);
  const params = new URL('https://prueba' + enlaceApartar({ codigo: 'ED-123', cliente: 'Ana & Luis <b>', telefono: '' })).searchParams;
  assert.equal(params.get('cliente'), 'Ana & Luis <b>');
  assert.equal(params.get('codigo'), 'ED-123');
  assert.match(textoSeguimiento({ cliente: 'Ana', nombre: 'Blusa', codigo: 'ED-1', disponibilidad: 'Disponible' }), /sigue disponible/);
  assert.ok(!textoSeguimiento({ disponibilidad: 'Vendida' }).includes('sigue disponible'));
});

test('base vacía y actualización: 057 es aditiva, repetible y conserva productos/stock', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync('schema.sql', 'utf8'));
  for (const f of readdirSync('.').filter((f) => /^migracion-\d+/.test(f) && !f.startsWith('migracion-057')).sort()) db.exec(readFileSync(f, 'utf8'));
  const p = pieza(db);
  const antes = db.prepare('select * from productos').all();
  const sql = readFileSync('migracion-057-interesados.sql', 'utf8');
  db.exec(sql); db.exec(sql);
  assert.deepEqual(db.prepare('select * from productos').all(), antes);
  assert.equal(db.prepare('pragma foreign_keys').get()!.foreign_keys, 1);
  db.prepare("insert into interesados values (?, ?, 'Ana', '', '', 'marta', 'abierto', '', '')").run(crypto.randomUUID(), p.id);
  assert.throws(() => db.prepare("insert into interesados values (?, ?, 'Ana', '', '', 'marta', 'abierto', '', '')").run(crypto.randomUUID(), crypto.randomUUID()), /FOREIGN KEY/);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
});

test('/api/vender excluye FEP, stock cero y toda pieza no VENDIBLE; usa recorte solo aprobado', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  const original = pieza(db);
  const recorte = pieza(db, { recorte_estado: 'listo', recorte_revision: 'ok' });
  const pendiente = pieza(db, { recorte_estado: 'listo', recorte_revision: null });
  for (const cambios of [
    { propietario: 'fep' }, { stock: 0 }, { precio: 0 }, { foto_key: '' }, { nombre: 'DAMA 150' },
    { nombre: '' }, { estado_analisis: 'pendiente' }, { estado_analisis: 'descartado' },
    { estado_fisico: 'danado' }, { estado_fisico: 'liquidacion' }, { codigo: null }, { destino: 'banda_r19' }, { sin_inventario: 1 },
  ]) pieza(db, cambios);
  const r = await pedir('/api/vender');
  assert.equal(r.status, 200);
  assert.deepEqual(new Set(r.cuerpo.piezas.map((p: any) => p.id)), new Set([original.id, recorte.id, pendiente.id]));
  assert.equal(r.cuerpo.piezas.find((p: any) => p.id === original.id).foto, `/api/foto/${original.id}`);
  assert.equal(r.cuerpo.piezas.find((p: any) => p.id === recorte.id).foto, `/api/recortes/${recorte.id}/imagen`);
  assert.equal(r.cuerpo.piezas.find((p: any) => p.id === pendiente.id).foto, `/api/foto/${pendiente.id}`);
  assert.equal(r.cuerpo.piezas[0].precio, 20000);
});

test('24 por página con empates, sin duplicar ni saltar al vender o insertar entre páginas', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  const todas = Array.from({ length: 50 }, () => pieza(db, { creado_en: '2026-10-01T00:00:00.000Z' }));
  const primera = (await pedir('/api/vender')).cuerpo;
  assert.equal(primera.piezas.length, 24);
  assert.ok(primera.siguiente);
  db.prepare('update productos set stock = 0 where id = ?').run(primera.piezas[0].id);
  pieza(db, { creado_en: '2026-10-22T00:00:00.000Z' });
  const segunda = (await pedir('/api/vender?' + new URLSearchParams({ cursor: primera.siguiente }))).cuerpo;
  const tercera = (await pedir('/api/vender?' + new URLSearchParams({ cursor: segunda.siguiente }))).cuerpo;
  assert.equal(segunda.piezas.length, 24);
  assert.equal(tercera.piezas.length, 2);
  assert.equal(tercera.siguiente, null);
  assert.deepEqual(new Set([...primera.piezas, ...segunda.piezas, ...tercera.piezas].map((p) => p.id)), new Set(todas.map((p) => p.id)));
});

test('filtros, hoy en UTC-6 y consultas con tope aun cuando el nombre no existe', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  const hoy = new Date(Date.now() - 6 * 3_600_000).toISOString().slice(0, 10);
  const apertura = `${hoy}T06:00:00.000Z`;
  const p = pieza(db, { nombre: 'Blusa %_azul', creado_en: apertura });
  pieza(db, { creado_en: new Date(Date.parse(apertura) - 1).toISOString() });
  assert.equal((await pedir('/api/vender?hoy=1')).cuerpo.piezas.length, 1);
  assert.equal((await pedir(`/api/vender?q=${p.codigo}`)).cuerpo.piezas[0].id, p.id);
  assert.equal((await pedir('/api/vender?q=%25_azul&categoria=ropa')).cuerpo.piezas[0].id, p.id);
  assert.equal((await pedir('/api/vender?categoria=hogar')).cuerpo.piezas.length, 0);
  for (const q of ['cursor=foo', 'cursor=2026-10-01~0', 'categoria=foo', 'hoy=ayer', `q=${'x'.repeat(81)}`]) assert.equal((await pedir(`/api/vender?${q}`)).status, 400);
  for (let n = 0; n < 270; n++) pieza(db);
  const consultas: string[] = [];
  const preparar = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => { if (sql.includes('from productos p')) consultas.push(sql); return preparar(sql); };
  const vacia = await pedir('/api/vender?q=NoExiste');
  assert.equal(vacia.cuerpo.piezas.length, 0);
  assert.ok(vacia.cuerpo.siguiente);
  assert.equal(consultas.length, 10);
  for (const sql of consultas) {
    assert.match(sql, /limit \?/);
    assert.ok(!/count\(|offset /i.test(sql));
    const plan = db.prepare('explain query plan ' + sql).all(...(sql.includes('p.rowid) <') ? ['NoExiste', '9999', 999999, 24] : ['NoExiste', 24]));
    assert.ok(plan.some((p) => String(p.detail).includes('productos_propietario_creado')));
    assert.ok(!plan.some((p) => /SCAN p|TEMP B-TREE/.test(String(p.detail))));
  }
});

test('alta idempotente, identidad del servidor y dos vendedoras: orden visible, stock intacto', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  const p = pieza(db);
  usuario(db, 'marta@prueba.mx', 'cajero');
  const uno = registro(p.id, { cliente: 'Ana <img src=x>', telefono: '+52 (444) 123-4567', vendedora: 'falsa@prueba.mx' });
  env.DEV_USUARIO = 'marta@prueba.mx';
  const primero = await pedir('/api/interesados', uno);
  assert.equal(primero.status, 201, JSON.stringify(primero.cuerpo));
  assert.equal(primero.cuerpo.interesado.vendedora, 'marta@prueba.mx');
  assert.equal(primero.cuerpo.interesado.telefono, '4441234567');
  assert.equal((await pedir('/api/interesados', uno)).status, 200);
  assert.equal((await pedir('/api/interesados', { ...uno, cliente: 'Otra' })).status, 409);
  env.DEV_USUARIO = DUENO;
  assert.equal((await pedir('/api/interesados', uno)).status, 409);
  const dos = registro(p.id, { cliente: 'Luis', telefono: '' });
  assert.equal((await pedir('/api/interesados', dos)).status, 201);
  const lista = (await pedir('/api/vender')).cuerpo.piezas[0];
  assert.equal(lista.interesados, 2);
  assert.deepEqual(lista.cola.map((i: any) => i.cliente), ['Ana <img src=x>', 'Luis']);
  assert.equal(lista.cola[0].vendedora_nombre, 'Marta');
  assert.equal((await pedir('/api/interesados?mios=1')).cuerpo.interesados.length, 1);
  assert.equal(db.prepare('select stock from productos where id = ?').get(p.id)!.stock, 1);
  assert.equal(db.prepare('select count(*) as n from pedidos').get()!.n, 0);
  assert.equal((await pedir(`/api/interesados/${uno.id}`, { estado: 'descartado' }, 'PATCH')).status, 200);
  assert.equal((await pedir(`/api/interesados/${uno.id}`, { estado: 'descartado' }, 'PATCH')).status, 200);
  assert.equal((await pedir('/api/interesados', uno)).status, 409); // sigue perteneciendo a Marta
  env.DEV_USUARIO = 'marta@prueba.mx';
  assert.equal((await pedir('/api/interesados', uno)).cuerpo.interesado.estado, 'descartado');
  assert.equal((await pedir('/api/vender')).cuerpo.piezas[0].interesados, 1);
});

test('validación rechaza cuerpos, longitudes, teléfono, ajenas y no vendibles sin escribir', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  const p = pieza(db);
  for (const extra of [{ id: 'foo' }, { producto_id: 'foo' }, { cliente: '' }, { cliente: ' '.repeat(10) }, { cliente: 3 },
    { cliente: 'x'.repeat(81) }, { nota: 'x'.repeat(501) }, { nota: {} }, { telefono: '123' }, { telefono: 4441234567 }, { telefono: 'abc4441234567' }]) {
    assert.equal((await pedir('/api/interesados', registro(p.id, extra))).status, 400);
  }
  for (const cuerpo of [null, [], 42, 'foo']) assert.equal((await pedir('/api/interesados', cuerpo)).status, 400);
  assert.equal((await pedir('/api/interesados', registro(crypto.randomUUID()))).status, 404);
  assert.equal((await pedir('/api/interesados', registro(pieza(db, { propietario: 'fep' }).id))).status, 404);
  for (const cambios of [{ stock: 0 }, { precio: 0 }, { estado_fisico: 'danado' }, { foto_key: '' }])
    assert.equal((await pedir('/api/interesados', registro(pieza(db, cambios).id))).status, 409);
  assert.equal(db.prepare('select count(*) as n from interesados').get()!.n, 0);
  assert.equal((await pedir('/api/interesados/foo', { estado: 'descartado' }, 'PATCH')).status, 400);
  assert.equal((await pedir(`/api/interesados/${crypto.randomUUID()}`, { estado: 'descartado' }, 'PATCH')).status, 404);
  for (const cuerpo of [null, {}, { estado: 'abierto' }, { estado: 'descartado', cliente: 'Otra' }])
    assert.equal((await pedir(`/api/interesados/${crypto.randomUUID()}`, cuerpo, 'PATCH')).status, 400);
});

test('reintento concurrente conserva el registro y la venta entre lectura e inserción impide el alta', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  const p = pieza(db);
  const cuerpo = registro(p.id);
  const r = await Promise.all([pedir('/api/interesados', cuerpo), pedir('/api/interesados', cuerpo)]);
  assert.deepEqual(r.map((r) => r.status).sort(), [200, 201]);
  assert.equal(db.prepare('select count(*) as n from interesados').get()!.n, 1);
  const preparar = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => {
    if (sql.startsWith('insert into interesados')) db.prepare('update productos set stock = 0 where id = ?').run(p.id);
    return preparar(sql);
  };
  assert.equal((await pedir('/api/interesados', registro(p.id))).status, 409);
  assert.equal(db.prepare('select count(*) as n from interesados').get()!.n, 1);
});

test('cola paginada compartida: excluye más de siete días y descartados; mios no altera el orden', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  const p = pieza(db);
  const ids = [];
  for (let n = 0; n < 27; n++) {
    const c = registro(p.id, { cliente: `Cliente ${n}` });
    assert.equal((await pedir('/api/interesados', c)).status, 201);
    ids.push(c.id);
  }
  const primera = (await pedir('/api/interesados')).cuerpo;
  assert.equal(primera.interesados.length, 24);
  const segunda = (await pedir('/api/interesados?' + new URLSearchParams({ cursor: primera.siguiente }))).cuerpo;
  assert.equal(segunda.interesados.length, 3);
  assert.deepEqual([...primera.interesados, ...segunda.interesados].map((i) => i.id), ids);
  db.prepare('update interesados set creado_en = ? where id = ?').run(new Date(Date.now() - 8 * 86_400_000).toISOString(), ids[0]);
  await pedir(`/api/interesados/${ids[1]}`, { estado: 'descartado' }, 'PATCH');
  assert.equal((await pedir('/api/vender')).cuerpo.piezas[0].interesados, 25);
  assert.equal((await pedir('/api/interesados')).cuerpo.interesados[0].id, ids[2]);
  for (const query of ['mios=otro', 'cursor=no']) assert.equal((await pedir(`/api/interesados?${query}`)).status, 400);
});

test('disponibilidad sale de stock y pedidos; apartar sigue exigiendo anticipo y su API existente', async (t) => {
  const { db, pedir, esperar } = tienda(); t.after(() => db.close());
  const p = pieza(db);
  // Otra clienta anotada: la de quien aparta se cierra al apartar (#1161 VEN-04); esta sigue y muestra la disponibilidad.
  await pedir('/api/interesados', registro(p.id, { cliente: 'Bea', telefono: '4447654321' }));
  const leer = async () => (await pedir('/api/interesados')).cuerpo.interesados[0];
  assert.equal((await leer()).disponibilidad, 'Disponible');
  const pedido = { id: crypto.randomUUID(), lineas: [{ producto_id: p.id, cantidad: 1 }], cliente: 'Ana', telefono: '4441234567',
    entrega: 'tienda', anticipo: 10000, forma_pago: 'transferencia', caja: 'Caja 1', ...datosTransferencia(10000) };
  assert.equal((await pedir('/api/pedidos', { ...pedido, anticipo: 0 })).status, 400);
  const apartado = await pedir('/api/pedidos', pedido);
  assert.equal(apartado.status, 201);
  assert.equal((await leer()).disponibilidad, 'Apartada');
  assert.equal((await pedir('/api/vender')).cuerpo.piezas.length, 0);
  await pedir(`/api/pedidos/${apartado.cuerpo.pedido.folio}/cancelar`, {});
  assert.equal((await leer()).disponibilidad, 'Disponible');
  assert.equal((await pedir('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: p.id, cantidad: 1 }], forma_pago: 'transferencia' })).status, 201);
  assert.equal((await leer()).disponibilidad, 'Vendida');
  await esperar();
});

test('permisos de caja, métodos, PIN de computadora y aislamiento de hosts', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  for (const ruta of ['/vender', '/vender.html', '/vender.js', '/api/vender', '/api/interesados', '/api/interesados/un-id']) {
    assert.equal(esDeCaja(permiso(ruta, 'GET')), true);
    for (const rol of ['capturista', 'finanzas', 'auxiliar'] as Rol[]) {
      assert.equal(puede({ correo: '', nombre: '', caja: '', activo: true, roles: [rol] }, permiso(ruta, 'GET')), false);
    }
  }
  const foto = `/api/recortes/${crypto.randomUUID()}/imagen`;
  assert.deepEqual(permiso(foto, 'GET'), ['capturista', 'cajero', 'computadora', 'revendedora']);   // #575: la revendedora ve las fotos de /vender
  assert.deepEqual(permiso(foto, 'POST'), ['capturista']);
  usuario(db, 'foto@prueba.mx', 'capturista');
  env.DEV_USUARIO = 'foto@prueba.mx';
  assert.equal((await pedir('/api/vender')).status, 403);
  env.DEV_USUARIO = DUENO;
  assert.equal((await pedir('/api/vender', {})).status, 405);
  assert.equal((await pedir('/api/interesados', {}, 'PUT')).status, 405);
  usuario(db, 'pc@prueba.mx', 'computadora');
  env.DEV_USUARIO = 'pc@prueba.mx';
  assert.equal((await pedir('/api/interesados')).cuerpo.pin, true);
  env.DEV_USUARIO = DUENO;
  env.HOST_PORTAL = 'caja.prueba';
  assert.equal((await pedir('/api/vender')).status, 404);
  env.HOST_PORTAL = 'otro.prueba'; env.HOST_VENDEDOR = 'caja.prueba';
  assert.equal((await pedir('/api/interesados')).status, 404);
});

test('pedidos prellena pieza y cliente por URL, escapa texto y nunca manda un anticipo automáticamente', async () => {
  const nodos = new Map<string, any>();
  const nodo = () => ({ value: '', textContent: '', innerHTML: '', hidden: true, className: '', firstChild: { textContent: '' },
    classList: { contains: () => false }, addEventListener() {}, focus() {}, scrollIntoView() {}, append() {} });
  const $ = (id: string) => { if (!nodos.has(id)) nodos.set(id, nodo()); return nodos.get(id); };
  const llamadas: string[] = [];
  let limpia = '';
  const script = readFileSync('public/pedidos.html', 'utf8').match(/<script type="module">([\s\S]*?)<\/script>/)![1].replace(/^import .+;$/gm, '');
  const params = new URLSearchParams({ codigo: 'ED-000123', cliente: 'Ana <img>', telefono: '4441234567' });
  await runInNewContext(`(async () => { ${script} })()`, {
    document: { getElementById: $, querySelector: () => ({ value: 'tienda', checked: true, addEventListener() {} }), querySelectorAll: () => [] },
    location: { search: `?${params}`, pathname: '/pedidos' }, history: { replaceState: (_a: unknown, _b: unknown, url: string) => { limpia = url; } },
    URLSearchParams, navigator: { onLine: true }, setInterval() {}, localStorage: { getItem: () => null }, Option: class {},
    // Los imports de pedidos.html salen del venta.js real: la regla del anticipo vive ahí (#434).
    ...venta, codigoDeDigitos: () => null,
    fetch: async (url: string, opciones?: unknown) => {
      llamadas.push(`${opciones ? 'POST' : 'GET'} ${url}`);
      return { ok: true, json: async () => url === '/api/catalogo' ? [{ id: 'p', codigo: 'ED-000123', nombre: 'Blusa <azul>', precio: 20000, stock: 1, propietario: 'dolaron' }]
        : url === '/api/pedidos' ? { pedidos: [] } : {} };
    },
  });
  assert.equal($('cliente').value, 'Ana <img>');
  assert.equal($('telefono').value, '4441234567');
  assert.equal($('codigo').value, '');
  assert.match($('piezas').innerHTML, /Blusa &lt;azul&gt;/);
  // Prellena el mínimo de la regla vigente ($100 fijos, #662), nunca lo envía.
  const reglas = venta as Record<string, any>;
  const minimo = reglas.anticipoMinimoDe ? reglas.anticipoMinimoDe(20000) : reglas.ANTICIPO_MINIMO;
  assert.equal($('anticipo').value, String(minimo / 100));
  assert.ok(llamadas.every((r) => r.startsWith('GET')));
  assert.equal(limpia, '/pedidos');
});

test('compartir copia antes de comprobar files y enviar; AbortError es silencioso', async (t) => {
  const previo = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => { if (previo) Object.defineProperty(globalThis, 'navigator', previo); });
  const pasos: string[] = [];
  const files = [new File(['foto'], 'ED-1.jpg', { type: 'image/jpeg' })];
  const navegador = { clipboard: { writeText: async () => { pasos.push('copiar'); } },
    canShare: ({ files: enviados }: { files: File[] }) => { assert.equal(enviados, files); pasos.push('canShare'); return true; },
    share: async (datos: { files: File[]; text: string }) => { assert.equal(datos.files, files); assert.equal(datos.text, 'Texto'); pasos.push('share'); } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navegador });
  assert.equal((await compartirTarjetas(files, 'Texto')).compartida, true);
  assert.deepEqual(pasos, ['copiar', 'canShare', 'share']);
  navegador.share = async () => { throw Object.assign(new Error(), { name: 'AbortError' }); };
  assert.equal((await compartirTarjetas(files, 'Texto')).compartida, false);
  navegador.share = async () => { throw new Error('No permitido'); };
  await assert.rejects(() => compartirTarjetas(files, 'Texto'), /¿No se abrió WhatsApp\?/);
});

test('sin Web Share descarga cada imagen y abre WhatsApp con el texto; copiar puede fallar', async (t) => {
  const globals = ['navigator', 'document', 'window', 'setTimeout'] as const;
  const previos = globals.map((clave) => [clave, Object.getOwnPropertyDescriptor(globalThis, clave)] as const);
  t.after(() => { for (const [clave, previo] of previos) {
    if (previo) Object.defineProperty(globalThis, clave, previo); else Reflect.deleteProperty(globalThis, clave);
  } });
  const descargas: string[] = [], abiertos: string[] = [], orden: string[] = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async () => { orden.push('copiar'); throw new Error('Sin permiso'); } } } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    body: { append() {} }, createElement: () => ({ download: '', href: '', click() { descargas.push(this.download); orden.push('descarga'); }, remove() {} }),
  } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { open: (url: string) => abiertos.push(url) } });
  Object.defineProperty(globalThis, 'setTimeout', { configurable: true, value: (fn: () => void) => fn() });
  const files = [1, 2, 3].map((n) => new File(['foto'], `ED-${n}.jpg`, { type: 'image/jpeg' }));
  const r = await compartirTarjetas(files, 'Texto & acentos: algodón');
  assert.equal(r.compartida, true); assert.equal(r.copiado, false); assert.equal(r.descarga, true);
  assert.deepEqual(descargas, files.map((f) => f.name));
  assert.equal(orden[0], 'copiar');
  assert.equal(new URL(abiertos[0]).searchParams.get('text'), 'Texto & acentos: algodón');
});

// #985: la foto completa con su proporción; solo el precio, el código y el logo se dibujan encima.
async function tarjetaConDobles(t: { after: (fn: () => void) => void }, foto: [number, number], pieza: Record<string, unknown>, medida: (px: number) => number = () => 120) {
  const globals = ['document', 'Image'] as const;
  const previos = globals.map((clave) => [clave, Object.getOwnPropertyDescriptor(globalThis, clave)] as const);
  t.after(() => { for (const [clave, previo] of previos) {
    if (previo) Object.defineProperty(globalThis, clave, previo); else Reflect.deleteProperty(globalThis, clave);
  } });
  const dibujos: number[][] = [], textos: { texto: string; x: number; y: number; font: string; args: number }[] = [], pastillas: { forma: string; args: number[]; relleno: string }[] = [];
  const rects: number[][] = [], sombras: string[] = [], trazos: string[] = [];
  let relleno = '', sombra = 'ninguna';
  const ctx = { font: '', imageSmoothingQuality: '', textBaseline: '', shadowBlur: 0, shadowOffsetY: 0,
    set fillStyle(v: string) { relleno = v; }, get fillStyle() { return relleno; },
    set shadowColor(v: string) { sombra = v; }, get shadowColor() { return sombra; },
    fillRect: (...args: number[]) => rects.push(args), drawImage: (...args: unknown[]) => dibujos.push(args.slice(1) as number[]),
    fillText: (...args: [string, number, number, number?]) => { textos.push({ texto: args[0], x: args[1], y: args[2], font: ctx.font, args: args.length }); sombras.push(`${sombra}|${ctx.shadowBlur}`); },
    strokeStyle: '', lineWidth: 0, stroke() { trazos.push(`${ctx.strokeStyle}|${ctx.lineWidth}|${sombra}|${ctx.shadowBlur}`); },
    measureText: () => ({ width: medida(Number(/(\d+(?:\.\d+)?)px/.exec(ctx.font)?.[1])) }), beginPath() {}, fill() {},
    roundRect(...args: number[]) { pastillas.push({ forma: 'redonda', args, relleno }); }, rect(...args: number[]) { pastillas.push({ forma: 'recta', args, relleno }); } };
  const canvas = { width: 0, height: 0, getContext: () => ctx,
    toBlob: (fn: (b: Blob) => void, tipo: string, calidad: number) => {
      assert.equal(tipo, 'image/jpeg'); assert.equal(calidad, 0.85); fn(new Blob(['foto'], { type: tipo }));
    } };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: class {
    naturalWidth = foto[0]; naturalHeight = foto[1]; onload = () => {};
    set src(valor: string) {
      if (valor.includes('logo')) { this.naturalWidth = 600; this.naturalHeight = 156; }
      queueMicrotask(() => this.onload());
    }
  } });
  const archivo = await crearTarjeta(pieza as never);
  return { archivo, canvas, dibujos, textos, pastillas, rects, sombras, trazos };
}

test('#985 tarjeta JPEG con la proporción de la foto: foto a lienzo completo, precio en pastilla arriba, código y logo abajo', async (t) => {
  const pieza = { foto: '/api/foto/x', nombre: 'Blusa de algodón', codigo: 'ED-123', precio: 20000, precio_lista: 30000, talla: 'M', marca: 'Target' };
  const { archivo, canvas, dibujos, textos, pastillas, rects, sombras, trazos } = await tarjetaConDobles(t, [400, 800], pieza);
  // 400 × 800: el alto manda (1920 / 800 = 2.4) → 960 × 1920, sin recortar ni dejar barras.
  assert.equal(canvas.width, 960); assert.equal(canvas.height, 1920);
  assert.equal(archivo.type, 'image/jpeg'); assert.equal(archivo.name, 'ED-123.jpg');
  assert.deepEqual(rects, [[0, 0, 960, 1920]]);   // fondo blanco antes de la foto: los recortes traen transparencia
  const u = 960 / 1080;
  // Un solo dibujo de foto, a lienzo completo; el segundo es el logo.
  assert.equal(dibujos.length, 2);
  assert.deepEqual(dibujos[0], [0, 0, 960, 1920]);
  const [lx, ly, lw, lh] = dibujos[1];
  assert.ok(Math.abs(lw / lh - 600 / 156) < 1e-9, 'el logo conserva su proporción');
  assert.ok(Math.abs(lw - 200 * u) < 1e-9);
  assert.ok(Math.abs(lx + lw - (960 - 28 * u)) < 1e-9 && Math.abs(ly + lh - (1920 - 28 * u)) < 1e-9, 'pegado abajo a la derecha');
  // Solo se escriben el precio y el código: ni nombre, ni talla, ni precio anterior tachado.
  assert.deepEqual(textos.map((x) => x.texto), ['$200', 'ED-123']);
  assert.ok(textos[0].x < 960 / 2 && textos[0].y < 200, 'el precio va arriba a la izquierda');
  assert.ok(textos[1].x < 960 / 2 && textos[1].y > 1920 - 200, 'el código va abajo a la izquierda');
  // #989: precio 900 de 136 px (sobre 1080), pastilla amarilla de la marca redonda, borde blanco y sombra marcada solo en el relleno.
  assert.equal(textos[0].font, `900 ${136 * u}px system-ui, sans-serif`);
  assert.equal(pastillas.length, 2);
  assert.equal(pastillas[0].forma, 'redonda'); assert.equal(pastillas[0].relleno, '#FFD447');
  const [px, py, pw, ph, pr] = pastillas[0].args;
  assert.ok(Math.abs(px - 36 * u) < 1e-9 && Math.abs(py - 36 * u) < 1e-9 && Math.abs(pw - (120 + 72 * u)) < 1e-9);
  assert.ok(Math.abs(ph - 1.45 * 136 * u) < 1e-9 && Math.abs(pr - 0.3 * ph) < 1e-9);
  assert.ok(Math.abs(textos[0].y - (py + ph / 2)) < 1e-9, 'precio centrado verticalmente en la pastilla');
  assert.equal(textos[0].args, 3, 'sin maxWidth: no se deforma la letra');
  assert.deepEqual(trazos, [`#fff|${8 * u}|transparent|0`], 'borde blanco sin sombra');
  assert.equal(pastillas[1].relleno, 'rgba(255,255,255,.85)');
  assert.ok(sombras.every((s) => s === 'transparent|0'), sombras.join());   // la sombra se apaga antes de escribir
});

test('#989 tarjeta: un precio largo reduce la letra para caber en vez de comprimirla con maxWidth', async (t) => {
  // Con 10 px de ancho por px de letra, $1,250.50 mediría 1360 a 136 px: no cabe en 1080 - 2 × 72.
  const { textos, pastillas, canvas } = await tarjetaConDobles(t, [1000, 1000], { foto: '/x', nombre: 'Abrigo', codigo: 'ED-3', precio: 125050 }, (px) => px * 10);
  assert.equal(canvas.width, 1080);
  assert.equal(textos[0].texto, '$1,250.50');
  const letra = Number(/(\d+(?:\.\d+)?)px/.exec(textos[0].font)![1]);
  assert.ok(letra < 136, `la letra bajó: ${letra}`);
  assert.ok(Math.abs(letra * 10 - (1080 - 144)) < 1e-6, 'ocupa justo el espacio disponible');
  assert.equal(textos[0].args, 3);
  const [px, , pw] = pastillas[0].args;
  assert.ok(px + pw <= 1080 - 36 + 1e-9, 'la pastilla respeta el margen derecho');
});

test('#985 tarjeta: el lienzo se ajusta a la foto, horizontal o cuadrada, y nunca pasa de 1080 × 1920', async (t) => {
  const horizontal = await tarjetaConDobles(t, [1600, 900], { foto: '/x', nombre: 'Lámpara', codigo: 'ED-1', precio: 9900 });
  assert.equal(horizontal.canvas.width, 1080); assert.equal(horizontal.canvas.height, 608);   // 900 × 1080 / 1600 = 607.5
  assert.deepEqual(horizontal.dibujos[0], [0, 0, 1080, 608]);
  assert.deepEqual(horizontal.textos.map((x) => x.texto), ['$99', 'ED-1']);
  const cuadrada = await tarjetaConDobles(t, [500, 500], { foto: '/x', nombre: 'Taza', codigo: 'ED-2', precio: 5000 });
  assert.equal(cuadrada.canvas.width, 1080); assert.equal(cuadrada.canvas.height, 1080);
});

test('partirNombre: cabe en una línea, parte por palabras, recorta con «…» y limpia espacios', () => {
  const medidor = { measureText: (t: string) => ({ width: t.length * 10 }) }; // 10 px por carácter
  assert.deepEqual(partirNombre(medidor, '  Blusa \n de   algodón ', 200, 2), ['Blusa de algodón']);
  assert.deepEqual(partirNombre(medidor, 'Tenis Nike Air Max originales nuevos', 150, 2), ['Tenis Nike Air', 'Max originales…']);
  assert.deepEqual(partirNombre(medidor, 'Tenis Nike Air Max 270', 150, 2), ['Tenis Nike Air', 'Max 270']);
  assert.deepEqual(partirNombre(medidor, 'Pantalón corte recto', 100, 1), ['Pantalón…']);
  assert.deepEqual(partirNombre(medidor, 'Supercalifragilisticoespialidoso piña', 100, 2), ['Supercalif', 'ragilisti…']);
  assert.deepEqual(partirNombre(medidor, '', 100, 2), []);
  assert.deepEqual(partirNombre(medidor, undefined as unknown as string, 100, 2), []);
  for (const t of ['a'.repeat(200), 'Camisa ñandú '.repeat(8)]) for (const l of partirNombre(medidor, t, 300, 2)) assert.ok(l.length * 10 <= 300);
});

test('una computadora registra al interesado con el cajero del PIN, nunca la cuenta compartida', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  const p = pieza(db);
  usuario(db, 'pc@prueba.mx', 'computadora'); usuario(db, 'marta@prueba.mx', 'cajero');
  await pedir('/api/cuentas/pin', { correo: 'marta@prueba.mx', pin: '482913' }, 'PUT');
  env.DEV_USUARIO = 'pc@prueba.mx';
  const sesion = (await pedir('/api/cajeros/entrar', { correo: 'marta@prueba.mx', pin: '482913' })).cuerpo;
  const r = await pedir('/api/interesados', registro(p.id), 'POST', { 'x-cajero': sesion.token });
  assert.equal(r.status, 201);
  assert.equal(r.cuerpo.interesado.vendedora, 'marta@prueba.mx');
});

/* ---------- Revendedoras (#579): funciones puras de /vender ---------- */

test('fecha y hora legibles: zona de la tienda, 12 horas con «a. m.» y «p. m.», medianoche y mediodía', () => {
  assert.equal(fechaLegible('2026-10-30T20:00:00.000Z'), 'viernes 30 oct, 2:00 p. m.');
  assert.equal(fechaLegible('2026-10-31T03:30:00.000Z'), 'viernes 30 oct, 9:30 p. m.');   // UTC ya es 31, en la tienda sigue siendo 30
  assert.equal(horaLegible('2026-10-30T06:05:00.000Z'), '12:05 a. m.');
  assert.equal(horaLegible('2026-10-30T18:00:00.000Z'), '12:00 p. m.');
  assert.equal(horaLegible(Date.parse('2026-10-30T20:35:00.000Z')), '2:35 p. m.');
});

test('aviso al cliente: nombre, talla solo si existe, código, precio en pesos, fecha de vencimiento y enlace wa.me/52', () => {
  const vence = '2026-10-30T20:00:00.000Z';
  const sin = textoAvisoCliente({ nombre: 'Blusa de algodón', codigo: 'ED-002335', precio: 20050 }, 'Ana', vence);
  assert.equal(sin, 'Hola Ana, ya te aparté Blusa de algodón (ED-002335) por $200.50. La tengo apartada hasta el viernes 30 oct, 2:00 p. m. '
    + 'Para pagar, escríbeme y te paso los datos de la tienda.');
  const con = textoAvisoCliente({ nombre: 'Blusa\n azul', codigo: 'ED-1', precio: 30000, talla: 'M' }, ' Ana  María ', vence);
  assert.match(con, /^Hola Ana María, ya te aparté Blusa azul talla M \(ED-1\) por \$300\. /);
  const url = new URL(enlaceCliente('4441234567', 'Hola & más'));
  assert.equal(url.origin + url.pathname, 'https://wa.me/524441234567');
  assert.equal(url.searchParams.get('text'), 'Hola & más');
});

test('bienvenida al socio (#739): nombre, número y portal; el mínimo de $1,000 solo con regalo de apertura', () => {
  const sin = textoBienvenidaSocio({ numero: 42, nombre: ' Ana\n María ', regalo: 0 });
  assert.equal(sin, 'Hola Ana María, te damos la bienvenida a Dolarones de El Dolarón. Tu número de socio es el 42. '
    + 'Para ver tu saldo de Dolarones, entra con tu celular a https://dolarones.eldolaron.com');
  assert.ok(!sin.includes('1,000'));
  assert.match(textoBienvenidaSocio({ numero: 42, nombre: 'Ana', regalo: 5000 }), /compras de \$1,000 MXN o más antes de descontar Dolarones.$/);
  const url = new URL(enlaceCliente('4441234567', sin));
  assert.equal(url.searchParams.get('text'), sin);
});

test('bienvenida al socio (#1147): cierra con el grupo de WhatsApp de la sucursal del alta; sin grupo sale igual que antes', () => {
  const grupo = { tienda: 'salk', nombre: 'Avenida Salk', url: 'https://eldolaron.com/g/salk/alta' };
  const con = textoBienvenidaSocio({ numero: 42, nombre: 'Ana', regalo: 0, grupo });
  assert.equal(con, textoBienvenidaSocio({ numero: 42, nombre: 'Ana', regalo: 0 })
    + '\n\nNuestro grupo de Avenida Salk: https://eldolaron.com/g/salk/alta');   // neutro, sin invitación (Isaac, 17/12/2026)
  assert.match(textoBienvenidaSocio({ numero: 42, nombre: 'Ana', regalo: 5000, grupo }), /antes de descontar Dolarones\.\n\nNuestro grupo de Avenida Salk: /);
  assert.equal(textoBienvenidaSocio({ numero: 42, nombre: 'Ana', regalo: 0, grupo: null }), textoBienvenidaSocio({ numero: 42, nombre: 'Ana', regalo: 0 }));
  assert.equal(new URL(enlaceCliente('4441234567', con)).searchParams.get('text'), con);   // el salto de línea viaja en el enlace
});

test('bienvenida al socio (#1265): dice su código para invitar, antes del grupo; con referidos cerrados no lo menciona', () => {
  const invitacion = { codigo: 'DOL42K', alta: 5000, premio: 2500, minimo_compra: 15000 };
  const grupo = { tienda: 'salk', nombre: 'Avenida Salk', url: 'https://eldolaron.com/g/salk/alta' };
  const base = textoBienvenidaSocio({ numero: 42, nombre: 'Ana', regalo: 0 });
  assert.equal(textoBienvenidaSocio({ numero: 42, nombre: 'Ana', regalo: 0, invitacion, grupo }), base
    + '\n\nTu código para invitar es DOL42K. Quien se una con él recibe 50 Dolarones, y con su primera compra de $150 o más en dinero ustedes dos reciben 25 Dolarones cada uno.'
    + '\n\nNuestro grupo de Avenida Salk: https://eldolaron.com/g/salk/alta');
  assert.equal(textoBienvenidaSocio({ numero: 42, nombre: 'Ana', regalo: 0, invitacion: null }), base);
});

test('chip de Mis ventas: umbrales de 6 h y 1 h, vencido por reloj, pago registrado y estados cerrados', () => {
  const ahora = Date.parse('2026-10-29T12:00:00.000Z');
  const vence = (ms: number) => new Date(ahora + ms).toISOString();
  const H = 3_600_000, M = 60_000;
  const apartado = (ms: number, extra: Record<string, unknown> = {}) => ({ estado: 'apartado', saldo: 0, vence_en: vence(ms), ...extra });
  assert.deepEqual(estadoMia(apartado(30 * H), ahora), { clase: 'aviso', texto: '⏳ Esperando pago · te quedan 30 h' });
  assert.deepEqual(estadoMia(apartado(6 * H + M), ahora), { clase: 'aviso', texto: '⏳ Esperando pago · te quedan 6 h' });
  assert.deepEqual(estadoMia(apartado(6 * H), ahora), { clase: 'alerta', texto: '⚠ Se vence pronto · te quedan 6 h' });
  assert.deepEqual(estadoMia(apartado(5 * H + 59 * M), ahora), { clase: 'alerta', texto: '⚠ Se vence pronto · te quedan 5 h' });
  assert.deepEqual(estadoMia(apartado(H), ahora), { clase: 'alerta', texto: '⚠ Se vence pronto · te quedan 1 h' });
  assert.deepEqual(estadoMia(apartado(59 * M), ahora), { clase: 'alerta', texto: '⚠ Se vence pronto · te queda menos de 1 h' });
  for (const ms of [0, -M, -5 * H]) assert.deepEqual(estadoMia(apartado(ms), ahora), { clase: 'alerta', texto: '⚠ Ya venció. En unos minutos la pieza vuelve a la venta.' });
  const pagado = estadoMia(apartado(-H, { saldo: 10000 }), ahora);   // con pago, la tienda ya extendió el plazo: no es «venció»
  assert.equal(pagado.clase, 'ok');
  assert.match(pagado.texto, /^✓ La tienda ya registró su pago · Recoger antes del /);
  assert.deepEqual(estadoMia({ estado: 'vendido' }, ahora), { clase: 'ok', texto: '✓ Cobrada: la tienda ya cobró' });
  assert.deepEqual(estadoMia({ estado: 'vencido' }, ahora), { clase: 'cerrada', texto: '✕ Se venció · la pieza volvió a la venta' });
  assert.deepEqual(estadoMia({ estado: 'cancelado' }, ahora), { clase: 'cerrada', texto: '✕ Cancelada' });
});

test('Mis ventas: grupos por urgencia y cerradas por folio descendente', () => {
  const ahora = Date.parse('2026-10-29T12:00:00.000Z');
  const en = (h: number) => new Date(ahora + h * 3_600_000).toISOString();
  const pedidos = [
    { folio: 5, estado: 'apartado', saldo: 0, vence_en: en(30), subtotal: 10000 },
    { folio: 9, estado: 'apartado', saldo: 0, vence_en: en(4), subtotal: 20000 },
    { folio: 7, estado: 'apartado', saldo: 5000, vence_en: en(20), subtotal: 30000 },
    { folio: 3, estado: 'vendido', saldo: 0, vence_en: en(-50), subtotal: 40000 },
    { folio: 6, estado: 'vendido', saldo: 0, vence_en: en(-10), subtotal: 15050 },
    { folio: 8, estado: 'cancelado', saldo: 0, vence_en: en(-5), subtotal: 99900 },
    { folio: 4, estado: 'vencido', saldo: 0, vence_en: en(-9), subtotal: 99900 },
  ];
  const g = agruparMias(pedidos);
  assert.deepEqual(g.esperando.map((p) => p.folio), [9, 5]);
  assert.deepEqual(g.pagadas.map((p) => p.folio), [7, 6, 3]);
  assert.deepEqual(g.anteriores.map((p) => p.folio), [8, 4]);
  assert.equal(pedidos[0].folio, 5);   // no reordena la lista original
  // #997: lo cobrado ya no se suma de esta lista (60 días, 100 pedidos); llega del servidor por mes: ver revendedoras.test.ts y manual.test.ts.
});

/* ---------- #1001 «Mis ventas» como tablero: grupos por urgencia, historia de la venta y «Mi mes» ---------- */

const AHORA_1001 = Date.parse('2026-12-03T18:00:00.000Z');   // jueves 3 dic 2026, 12:00 en la tienda
const en1001 = (h: number) => new Date(AHORA_1001 + h * 3_600_000).toISOString();
/** Una venta de cada estado que distingue la pantalla, con lo que manda /api/vender/mios. */
const VENTAS_1001: Record<string, any>[] = [
  { folio: 1, estado: 'vendido', entrega: 'tienda', guia: '', saldo: 0, vence_en: en1001(-90), cobrado_en: en1001(-30), ganancia: 1400, recoge_en_nombre: 'Soledad' },
  { folio: 2, estado: 'apartado', saldo: 0, vence_en: en1001(30), recoge_en_nombre: 'Soledad', lista_para_entregar: true },
  { folio: 3, estado: 'apartado', saldo: 0, vence_en: en1001(40), pago_reportado: { estado: 'pendiente', motivo: '', reportado_en: en1001(-1) } },
  { folio: 4, estado: 'cancelado', saldo: 0, vence_en: en1001(-5), actualizado_en: en1001(-6) },
  { folio: 5, estado: 'apartado', saldo: 20000, faltante: 0, vence_en: en1001(100), recoge_en_nombre: 'Avenida Salk', lista_para_entregar: false },
  { folio: 6, estado: 'apartado', saldo: 0, vence_en: en1001(3) },
  { folio: 7, estado: 'apartado', saldo: 0, vence_en: en1001(2), pago_reportado: { estado: 'rechazado', motivo: 'La clave no existe', reportado_en: en1001(-2) } },
  { folio: 8, estado: 'vendido', entrega: 'envio', guia: '', saldo: 0, vence_en: en1001(-20), cobrado_en: en1001(-20), viernes_envio: '2026-12-04', ganancia: 2100 },
  { folio: 9, estado: 'vendido', entrega: 'envio', guia: 'DHL 123', saldo: 0, vence_en: en1001(-200), cobrado_en: en1001(-50), ganancia: 700 },
  { folio: 10, estado: 'vendido', entrega: 'tienda', guia: '', saldo: 0, vence_en: en1001(-60), cobrado_en: en1001(-40), ganancia: null, devuelto: { importe: 20000, piezas: 1, fecha: en1001(-10), completa: true } },
  { folio: 11, estado: 'vencido', saldo: 0, vence_en: en1001(-48), actualizado_en: en1001(-48) },
  { folio: 12, estado: 'apartado', saldo: 0, vence_en: en1001(6) },      // 6 h exactas: ya es urgente
  { folio: 13, estado: 'apartado', saldo: 0, vence_en: en1001(-1) },     // ya pasó el plazo y el cron aún no corre: lo más urgente
];

test('#1001 Mis ventas: los grupos salen de lo más urgente a lo menos, luego las concretadas y las anteriores; solo los que tienen ventas', () => {
  const t = tableroMias(VENTAS_1001, AHORA_1001);
  // Se vence pronto → la tienda no encontró el pago → esperando pago → pago enviado → pagada, falta recoger o enviar → concretadas → anteriores.
  assert.deepEqual(t.grupos.map((g: any) => [g.clave, g.pedidos.map((p: any) => p.folio)]), [['urgente', [13, 6, 12]], ['rechazado', [7]], ['esperando', [2]],
    ['revision', [3]], ['pagada', [5, 8]], ['cobrada', [1, 9]], ['anterior', [11, 10, 4]]]);   // concretadas: la cobrada más reciente arriba; anteriores: por folio
  assert.equal(t.cuantosPendientes, 8);
  // Cada grupo trae su color, su ícono y su palabra para el encabezado plegable.
  assert.ok(t.grupos.every((g: any) => g.clase && g.icono && g.titulo));
  assert.equal(VENTAS_1001[0].folio, 1);                                   // no reordena la lista original
  // Un grupo sin ventas no sale; el primero de la lista es el más urgente que tiene ventas (el que nace abierto).
  assert.deepEqual(tableroMias([VENTAS_1001[1], VENTAS_1001[0]], AHORA_1001).grupos.map((g: any) => g.clave), ['esperando', 'cobrada']);
  assert.deepEqual(tableroMias([VENTAS_1001[0]], AHORA_1001), { grupos: [{ ...GRUPOS_MIAS[5], pedidos: [VENTAS_1001[0]] }], cuantosPendientes: 0 });
  assert.deepEqual(tableroMias([], AHORA_1001), { grupos: [], cuantosPendientes: 0 });
});

test('#1001 un renglón por venta: lo que urge en pocas palabras, con color e ícono, y a lo más un botón', () => {
  const de = (folio: number) => VENTAS_1001.find((p) => p.folio === folio)!;
  const urge = (p: Record<string, unknown>) => { const u = urgeMia(p, AHORA_1001); return `${u.clase} ${u.icono} ${u.texto}`; };
  assert.equal(urge(de(6)), 'alerta ⚠ Te quedan 3 h');
  assert.equal(urge(de(13)), 'alerta ⚠ Ya venció');
  assert.equal(urge({ estado: 'apartado', saldo: 0, vence_en: en1001(0.5) }), 'alerta ⚠ Te queda menos de 1 h');
  assert.equal(urge(de(7)), 'alerta ⚠ Te quedan 2 h');                  // rechazado: lo que le queda para mandar otro
  assert.equal(urge(de(2)), 'aviso ⏳ Te quedan 30 h');
  assert.equal(urge(de(3)), 'aviso 🔎 La tienda lo revisa');
  assert.equal(urge(de(5)), 'ok 🚚 Viene de otra tienda');
  assert.equal(urge({ ...de(5), faltante: 40000 }), 'ok 💰 Falta pagar $400');
  assert.equal(urge({ ...de(5), lista_para_entregar: true }), 'ok 📍 Falta recogerla');
  assert.equal(urge(de(8)), 'ok 📦 Sale el viernes 4 dic');
  assert.equal(urge({ ...de(8), viernes_envio: null }), 'ok 📦 Falta enviarla');
  assert.equal(urge(de(1)), 'ok 💚 Tu ganancia: $14');
  assert.equal(urge({ ...de(1), ganancia: null }), 'ok 💚 Cobrada');
  assert.deepEqual([urge(de(11)), urge(de(4)), urge(de(10))], ['cerrada ✕ Se venció', 'cerrada ✕ Cancelada', 'cerrada ✕ Devuelta']);
  // Las horas son las mismas que dice el chip de la venta completa: una sola cuenta del plazo.
  assert.equal(estadoMia(de(6), AHORA_1001).texto, '⚠ Se vence pronto · te quedan 3 h');
  assert.equal(estadoMia(de(2), AHORA_1001).texto, '⏳ Esperando pago · te quedan 30 h');
  for (const p of VENTAS_1001) {
    const u = urgeMia(p, AHORA_1001), grupo = GRUPOS_MIAS.find((g) => g.clave === grupoMia(p, AHORA_1001))!;
    assert.equal(u.clase, grupo.clase, `folio ${p.folio}: el renglón lleva el color de su grupo`);
    assert.ok(u.icono && u.texto.split(' ').length <= 6, `folio ${p.folio}: ${u.texto}`);
  }
  // Un solo botón, y solo con un siguiente paso obvio: avisarle, mandar otro comprobante o «ya me pagó». En los demás grupos, ninguno.
  const paso = (p: Record<string, unknown>) => pasoMia(p, AHORA_1001);
  assert.deepEqual(paso({ ...de(6), telefono: '4441234567' }), { clave: 'avisar', texto: 'Avisarle' });
  assert.equal(paso(de(6)), null);                                         // sin WhatsApp no hay a quién avisarle
  assert.equal(paso({ ...de(13), telefono: '4441234567' }), null);         // ya venció: «te la tengo apartada hasta…» sería falso
  assert.deepEqual(paso(de(7)), { clave: 'pago', texto: 'Mandar otro' });
  assert.deepEqual(paso(de(2)), { clave: 'pago', texto: 'Ya me pagó' });
  for (const folio of [3, 5, 8, 1, 9, 10, 11, 4]) assert.equal(paso({ ...de(folio), telefono: '4441234567' }), null, `folio ${folio}`);
  // La tarjeta «Mi mes»: solo cuánto falta, con los escalones del módulo.
  assert.equal(textoFaltaEscalon(388_000), 'Te faltan $46,120 para ganar 9 %');
  assert.equal(textoFaltaEscalon(8_800_050), 'Te faltan $61,999.50 para ganar 11 %');
  assert.equal(textoFaltaEscalon(30_000_000), 'Ya ganas 13 %: el escalón más alto');
  assert.equal(textoFaltaEscalon(0), `Te faltan $50,000 para ganar ${escalonDe(0).siguiente} %`);
});

test('#1001 Mis ventas: cada grupo se distingue por color, ícono y palabra, y dice lo mismo que el chip de su venta', () => {
  assert.deepEqual(GRUPOS_MIAS.map((g) => g.clave), ['urgente', 'rechazado', 'esperando', 'revision', 'pagada', 'cobrada', 'anterior']);
  for (const g of GRUPOS_MIAS) {
    assert.ok(['alerta', 'aviso', 'ok', 'cerrada'].includes(g.clase), g.clave);
    assert.ok(g.icono.trim() && g.titulo.trim().split(' ').length <= 8, `${g.clave}: ícono y hasta 8 palabras`);
  }
  assert.equal(new Set(GRUPOS_MIAS.map((g) => g.titulo)).size, GRUPOS_MIAS.length);
  // El color del grupo es el del chip de cada una de sus ventas: nunca un grupo rojo con un chip verde.
  for (const p of VENTAS_1001) {
    const grupo = GRUPOS_MIAS.find((g) => g.clave === grupoMia(p, AHORA_1001))!;
    assert.equal(estadoMia(p, AHORA_1001).clase, grupo.clase, `folio ${p.folio} en ${grupo.clave}`);
  }
  // El ticket cancelado o con todo devuelto ya no dice «Cobrada»; una devolución parcial sigue cobrada.
  assert.deepEqual(estadoMia(VENTAS_1001[9], AHORA_1001), { clase: 'cerrada', texto: '✕ Devuelta' });
  assert.equal(estadoMia({ estado: 'vendido', devuelto: { importe: 100, piezas: 1, fecha: null, completa: false } }, AHORA_1001).texto, '✓ Cobrada: la tienda ya cobró');
  assert.equal(grupoMia({ estado: 'vendido', entrega: 'tienda', devuelto: { completa: false } }, AHORA_1001), 'cobrada');
});

test('#1001 las fechas de «Mis ventas»: días, semanas y meses como se dicen', () => {
  // Días y meses como se dicen; el año solo cuando no es el de hoy.
  assert.equal(diaLegible('2026-12-04'), 'viernes 4 dic');
  assert.equal(diaLegible('2026-12-04T05:59:59Z'), 'jueves 3 dic');   // todavía es jueves en la tienda
  assert.equal(diaLegible('2025-12-04', AHORA_1001), 'jueves 4 dic 2025');
  assert.equal(diaLegible('2026-01-05', AHORA_1001), 'lunes 5 ene');
  assert.equal(fechaLegible('2025-10-30T20:00:00Z', AHORA_1001), 'jueves 30 oct 2025, 2:00 p. m.');
  assert.equal(fechaLegible('2026-10-30T20:00:00Z'), 'viernes 30 oct, 2:00 p. m.');
  assert.equal(semanaLegible('2026-11-30', '2026-12-06'), '30 nov al 6 dic');
  assert.equal(semanaLegible('2026-12-07', '2026-12-13'), '7 al 13 dic');
  assert.deepEqual([nombreMes('2026-12'), nombreMes('2027-01')], ['diciembre 2026', 'enero 2027']);
});

test('#1001 la venta completa: lo que ha pasado, en orden y con fechas, sin datos de caja', () => {
  const textos = (p: Record<string, unknown>) => historiaMia(p, AHORA_1001).map((x: any) => (x.cuando ? `${x.texto} | ${x.cuando}` : x.texto));
  // Apartado para recoger, con comprobante rechazado, otro abono registrado y saldo pendiente.
  assert.deepEqual(textos({ estado: 'apartado', entrega: 'tienda', creado_en: en1001(-20), vence_en: en1001(100), saldo: 15000, faltante: 25000,
    recoge_en_nombre: 'Soledad', lista_para_entregar: true,
    pago_reportado: { estado: 'rechazado', motivo: 'La clave no existe', reportado_en: en1001(-10) },
    abonos: [{ importe: 15000, forma_pago: 'transferencia', creado_en: en1001(-4) }] }), [
    'La apartaste | miércoles 2 dic, 4:00 p. m.',
    'Mandaste el comprobante | jueves 3 dic, 2:00 a. m.',
    'La tienda no encontró el pago: La clave no existe',
    'La tienda registró $150 por transferencia | jueves 3 dic, 8:00 a. m.',
    'Falta pagar $250',
    'Lista para recoger en Soledad | Recoger antes del lunes 7 dic, 4:00 p. m.',
  ]);
  // Sin pago todavía: cuánto falta y hasta cuándo; la pieza viene de otra tienda.
  assert.deepEqual(textos({ estado: 'apartado', entrega: 'tienda', creado_en: en1001(-18), vence_en: en1001(30), saldo: 0, faltante: 20000,
    recoge_en_nombre: 'Avenida Salk', lista_para_entregar: false, pago_reportado: { estado: 'pendiente', motivo: '', reportado_en: en1001(-1) }, abonos: [] }), [
    'La apartaste | miércoles 2 dic, 6:00 p. m.',
    'Mandaste el comprobante | jueves 3 dic, 11:00 a. m.',
    'La tienda lo está revisando',
    'Falta pagar $200 | Tiene hasta el viernes 4 dic, 6:00 p. m.',
    'La pieza viene de otra tienda | Avisan cuando llegue a Avenida Salk',
  ]);
  // Envío pagado con dos abonos: cobrada, sale el viernes y aún sin guía; luego con guía.
  const envio = { estado: 'vendido', entrega: 'envio', creado_en: en1001(-60), vence_en: en1001(100), saldo: 0, faltante: 0, guia: '', viernes_envio: '2026-12-04',
    cobrado_en: en1001(-20), ganancia: 2100, abonos: [{ importe: 10000, forma_pago: 'efectivo', creado_en: en1001(-40) }, { importe: 29900, forma_pago: 'tarjeta', creado_en: en1001(-20) }] };
  assert.deepEqual(textos(envio), [
    'La apartaste | martes 1 dic, 12:00 a. m.',
    'La tienda registró $100 en efectivo | martes 1 dic, 8:00 p. m.',
    'La tienda registró $299 con tarjeta | miércoles 2 dic, 4:00 p. m.',
    'La tienda ya cobró | miércoles 2 dic, 4:00 p. m.',
    'Sale el viernes 4 dic | Aquí verás su guía',
    'Tu ganancia: $21 | Se paga el lunes siguiente al cobro',
  ]);
  assert.ok(textos({ ...envio, guia: 'DHL 123' }).includes('Enviada. Guía: DHL 123'));
  // Devolución parcial: se dice cuánto y cuándo, y la ganancia ya viene sin eso. Devuelta completa: ya no hay ganancia.
  const cobrada = { estado: 'vendido', entrega: 'tienda', creado_en: en1001(-60), cobrado_en: en1001(-30), ganancia: 1400, abonos: [] };
  assert.deepEqual(textos({ ...cobrada, devuelto: { importe: 30000, piezas: 1, fecha: en1001(-5), completa: false } }).slice(1), [
    'La tienda ya cobró | miércoles 2 dic, 6:00 a. m.', 'Devolvieron 1 pieza: $300 | jueves 3 dic, 7:00 a. m.', 'Tu ganancia: $14 | Se paga el lunes siguiente al cobro']);
  assert.deepEqual(textos({ ...cobrada, ganancia: null, devuelto: { importe: 50000, piezas: 2, fecha: en1001(-5), completa: true } }).slice(1), [
    'La tienda ya cobró | miércoles 2 dic, 6:00 a. m.', 'Se devolvió la venta | jueves 3 dic, 7:00 a. m. · Ya no cuenta para tu ganancia']);
  // Vencida y cancelada: cuándo. Una fecha de otro año lleva el año.
  assert.deepEqual(textos({ estado: 'vencido', creado_en: '2025-11-28T18:00:00Z', actualizado_en: '2025-11-30T18:00:00Z' }),
    ['La apartaste | viernes 28 nov 2025, 12:00 p. m.', 'Se venció. La pieza volvió a la venta | domingo 30 nov 2025, 12:00 p. m.']);
  assert.deepEqual(textos({ estado: 'cancelado', creado_en: en1001(-30), actualizado_en: en1001(-29) }).at(-1), 'Se canceló. La pieza volvió a la venta | miércoles 2 dic, 7:00 a. m.');
  // Cada paso lleva ícono y palabra, en frases cortas; y la historia no nombra caja, corte ni personal aunque el pedido los trajera.
  const todo = historiaMia({ ...envio, caja: 'Caja 1', corte_id: 'c-1', autor: 'marta@prueba.mx', abonos: [{ importe: 100, forma_pago: 'efectivo', creado_en: en1001(-40), caja: 'Caja 1', autor: 'marta@prueba.mx' }] }, AHORA_1001);
  assert.ok(todo.every((x: any) => x.icono && x.texto && x.texto.split(' ').length <= 8));
  assert.ok(!/Caja 1|c-1|marta/.test(JSON.stringify(todo)));
});

test('#1001 «Mi mes»: la barra al siguiente escalón y las semanas salen de las mismas funciones de escalones', () => {
  // La barra: cuánto del escalón en que va ya recorrió; lo demás es escalonDe tal cual.
  assert.deepEqual(avanceEscalon(0), { ...escalonDe(0), avance: 0 });
  assert.deepEqual(avanceEscalon(1_250_000), { pct: 7, siguiente: 9, falta: 3_750_000, avance: 25 });
  assert.deepEqual(avanceEscalon(5_000_000), { pct: 9, siguiente: 11, falta: 10_000_000, avance: 0 });   // recién cruzó: la barra empieza otra vez
  assert.deepEqual(avanceEscalon(10_000_000), { pct: 9, siguiente: 11, falta: 5_000_000, avance: 50 });
  assert.deepEqual(avanceEscalon(22_500_000), { pct: 11, siguiente: 13, falta: 7_500_000, avance: 50 });
  assert.deepEqual(avanceEscalon(99_000_000), { pct: 13, siguiente: null, falta: 0, avance: 100 });       // el más alto: llena
  for (const acumulado of [-5, 1, 4_999_999, 123_456_789]) assert.ok(avanceEscalon(acumulado).avance >= 0 && avanceEscalon(acumulado).avance <= 100);

  // Jueves 3 dic 2026 en la tienda. Noviembre: $149,000 y, el lunes 30, $2,000 que cruzan a 11 %. Diciembre: $1,000 el martes 1.
  const cobro = (folio: number, cobrado_en: string, pesosVendidos: number) => ({ folio, cobrado_en, subtotal: pesosVendidos * 100 });
  const cobros = [cobro(20, '2026-11-10T18:00:00Z', 149_000), cobro(21, '2026-11-30T20:00:00Z', 2_000), cobro(23, '2026-12-01T18:00:00Z', 1_000),
    cobro(19, '2026-10-05T18:00:00Z', 500), cobro(24, '2026-10-06T18:00:00Z', 0)];
  const m = mesesDe(cobros, AHORA_1001), g = gananciasDe(cobros, AHORA_1001);
  // Lo cobrado y lo ganado del mes en curso son los mismos números que usa la franja.
  assert.deepEqual([m.actual.mes, m.actual.cobrado, m.actual.ganado, m.actual.ventas], ['2026-12', g.mes, comisionMes(g.mes), 1]);
  // La semana va de lunes a domingo aunque empiece en el mes pasado: es lo que se paga el lunes, igual que `semana`.
  assert.deepEqual(m.actual.semanas, [{ desde: '2026-11-30', hasta: '2026-12-06', pago: '2026-12-07', cobrado: 300_000, ganado: 20_000 + 7_000, actual: true }]);
  assert.equal(m.actual.semanas[0].ganado, g.semana);
  // Meses anteriores: el más reciente primero, cada uno con la comisión de su propio acumulado. Uno sin cobros no sale.
  assert.deepEqual(m.anteriores, [{ mes: '2026-11', cobrado: 15_100_000, ganado: comisionMes(15_100_000), ventas: 2 }, { mes: '2026-10', cobrado: 50_000, ganado: 3_500, ventas: 1 }]);
  // A media semana siguiente hay dos semanas, sin semanas futuras; la pasada conserva lo suyo.
  const despues = mesesDe(cobros, Date.parse('2026-12-09T18:00:00Z')).actual.semanas;
  assert.deepEqual(despues.map((s: any) => [s.desde, s.hasta, s.pago, s.ganado, s.actual]), [['2026-11-30', '2026-12-06', '2026-12-07', 27_000, false], ['2026-12-07', '2026-12-13', '2026-12-14', 0, true]]);
  // Sin ventas: el mes en ceros con su semana, y ningún mes anterior.
  assert.deepEqual(mesesDe([], AHORA_1001), { actual: { mes: '2026-12', cobrado: 0, ganado: 0, ventas: 0,
    semanas: [{ desde: '2026-11-30', hasta: '2026-12-06', pago: '2026-12-07', cobrado: 0, ganado: 0, actual: true }] }, anteriores: [] });
  // Un mes que empieza en lunes no arrastra semana del mes anterior (junio de 2026 empieza en lunes).
  assert.deepEqual(mesesDe([], Date.parse('2026-06-10T18:00:00Z')).actual.semanas.map((s: any) => s.desde), ['2026-06-01', '2026-06-08']);
});

test('#1001 vender.html: «Mis ventas» va en orden (mi mes, buscar, lista plegada), con encabezados que dicen si están abiertos, diálogos nativos y sin reglas nuevas en body.rev', () => {
  const html = readFileSync('public/vender.html', 'utf8').replace(/\r\n/g, '\n');
  const mias = html.split('<section id="mias"')[1].split('<section id="interesados"')[0];
  // «Mi mes», luego buscar y el cambio de mes, luego qué se está viendo y la lista: el buscador queda en la primera pantalla.
  const orden = ['id="mi-mes"', 'id="buscar-mias"', 'id="mes-antes"', 'id="viendo-mias"', 'id="lista-mias"'].map((x) => mias.indexOf(x));
  assert.ok(orden.every((n, i) => n >= 0 && (i === 0 || n > orden[i - 1])), String(orden));
  assert.match(mias, /<label for="q-mias">Busca por cliente, pieza o código<\/label>\s*<div class="fila"><input id="q-mias" type="search" maxlength="80"/);
  assert.match(mias, /<button id="mi-mes" class="mes" type="button" hidden>/);   // la tarjeta «Mi mes» se toca completa
  for (const [id, titulo] of [['dlg-venta', 'titulo-venta'], ['dlg-mes', 'titulo-mes']])
    assert.match(html, new RegExp(`<dialog id="${id}" aria-labelledby="${titulo}">\\s*<h2 id="${titulo}" tabindex="-1">`));
  // Cada grupo es un botón dentro de un encabezado, con aria-expanded y la región que controla; uno abierto a la vez y se recuerda.
  const pintar = html.match(/function pintarMias\(datos, enfocar = ''\) \{[\s\S]*?\n\}\n/)![0];
  assert.match(pintar, /tableroMias\(pedidos, ahora\), abierto = grupoAbierto\(tablero\.grupos\)/);
  assert.match(pintar, /textoEn\(textoEn\(seccion, 'h3', ''\), 'button', '', `cab-grupo tono-\$\{g\.clase\}`\)/);
  assert.match(pintar, /cab\.setAttribute\('aria-expanded', String\(esta\)\)/);
  assert.match(pintar, /cab\.setAttribute\('aria-controls', `grupo-\$\{g\.clave\}`\)/);
  assert.match(pintar, /cuerpo\.hidden = !esta/);
  assert.match(pintar, /recordarAbierto\(esta \? '' : g\.clave\)/);
  assert.match(html, /sessionStorage\.setItem\(llaveAbierto\(\), clave\)/);
  assert.match(html, /api\('\/api\/vender\/mios' \+ \(consulta \? `\?\$\{consulta\}` : ''\)\)/);
  // Un renglón por venta con a lo más un botón (pasoMia); cancelar y lo demás viven en la venta completa.
  const renglon = html.match(/function renglonMia\(p, ahora\) \{[\s\S]*?\n\}\n/)![0];
  assert.match(renglon, /const paso = pasoMia\(p, ahora\);/);
  assert.equal(renglon.match(/class(?:Name)? ?=|'boton principal paso'|'principal paso'/g)!.filter((x) => x.includes('paso')).length, 2);   // el enlace de avisar o el botón de pago
  assert.ok(!/Cancelar venta|pedirCancelar/.test(renglon));
  // La venta completa: estado y botones antes que la pieza y la historia; las fotos pasan por ponerFoto (el acceso por SMS no puede usar <img src>).
  const venta = html.match(/function abrirVenta\(p\) \{[\s\S]*?\n\}\n/)![0];
  const partes = ['estadoMia(p, ahora)', 'accionesMia(cuerpo, p, ahora', "'pieza-venta'", 'historiaMia(p, ahora)'].map((x) => venta.indexOf(x));
  assert.ok(partes.every((n, i) => n >= 0 && (i === 0 || n > partes[i - 1])), String(partes));
  const acciones = html.match(/function accionesMia\([\s\S]*?\n\}\n/)![0];
  for (const texto of ['Avisarle a ${p.cliente}', 'Escribirle a ${p.cliente}', 'Ya me pagó: mandar comprobante', 'Mandar otra vez el comprobante', 'Cancelar venta']) assert.ok(acciones.includes(texto), texto);
  const foto = html.match(/function fotoDeVenta\([\s\S]*?\n\}\n/)![0];
  assert.match(foto, /ponerFoto\(/);
  // Nada de <img src> directo ni de innerHTML con datos de las ventas: todo se arma con textContent.
  const bloque = html.split('/* ---------- Mis ventas (#1001)')[1].split('/* ---------- Mandar el pago de un cliente')[0];
  assert.ok(!/\bimg\.src\s*=/.test(bloque));
  assert.ok(!/innerHTML|insertAdjacentHTML/.test(bloque));
});

test('regresión U6: ninguna recarga escribe en la franja #resultado, que solo cambia por una acción de la usuaria', () => {
  const html = readFileSync('public/vender.html', 'utf8').replace(/\r\n/g, '\n');
  for (const nombre of ['cargarPiezas', 'cargarInteresados', 'cargarMias', 'recargar', 'refrescar']) {
    const cuerpo = html.match(new RegExp(String.raw`(?:async )?function ${nombre}\(\) \{[\s\S]*?\n\}\n`))?.[0];
    assert.ok(cuerpo, nombre);
    assert.ok(!/\bresultado\(/.test(cuerpo), `${nombre} no debe escribir en #resultado`);
  }
  assert.match(html, /id="resultado-ok"[^>]*>Entendido</);   // se quita solo con «Entendido»
});

/* ---------- #882: por tienda y recomendados ---------- */

type Tiendas = ReturnType<typeof tienda>;
/** Unidades de una pieza en una sucursal, con su fecha de llegada (existencia_tienda.actualizado_en). */
const enSucursal = (db: DatabaseSync, id: string, sucursal: string, unidades: number, actualizado_en = new Date().toISOString()) =>
  db.prepare('insert or replace into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, ?, ?, ?)').run(id, sucursal, unidades, actualizado_en);
/** Una venta de `cantidad` unidades de la pieza, cobrada en `donde`. */
function vendido(db: DatabaseSync, p: { id: string; codigo: unknown; nombre: unknown }, donde: string, cantidad: number, extra: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  const fila = { id, total: 1000, forma_pago: 'efectivo', creado_en: new Date().toISOString(), registrado_en: '', tienda: donde, ...extra };
  db.prepare(`insert into ventas (${Object.keys(fila).join(',')}) values (${Object.keys(fila).map(() => '?').join(',')})`).run(...Object.values(fila) as never[]);
  db.prepare('insert into venta_lineas (venta_id, producto_id, codigo, nombre, precio, cantidad) values (?, ?, ?, ?, 1000, ?)').run(id, p.id, p.codigo as string, p.nombre as string, cantidad);
}
const ids = (r: { cuerpo: Record<string, any> }) => r.cuerpo.piezas.map((p: any) => p.id);
const comoRevendedora = (t: Tiendas) => { usuario(t.db, 'rev@prueba.mx', 'revendedora', 'Rita'); (t.env as unknown as Record<string, string>).DEV_USUARIO = 'rev@prueba.mx'; };

test('#882: tienda=soledad pide stock en Soledad; tienda=sucursal pide unidades ahí; sin tienda sigue mezclado', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  const soloSoledad = pieza(db);
  const soloSalk = pieza(db, { stock: 0 }); enSucursal(db, soloSalk.id, 'salk', 2);
  const ambas = pieza(db); enSucursal(db, ambas.id, 'salk', 1);
  const vacia = pieza(db, { stock: 0 }); enSucursal(db, vacia.id, 'salk', 0);   // la sucursal la agotó: no está en ninguna
  const lista = async (q: string) => new Set(ids(await pedir(`/api/vender${q}`)));
  assert.deepEqual(await lista(''), new Set([soloSoledad.id, soloSalk.id, ambas.id]));
  assert.deepEqual(await lista('?tienda=soledad'), new Set([soloSoledad.id, ambas.id]));
  assert.deepEqual(await lista('?tienda=salk'), new Set([soloSalk.id, ambas.id]));
  assert.deepEqual(await lista('?tienda=romero'), new Set());
  // Las tarjetas siguen diciendo dónde está (nombres, nunca unidades) con el filtro puesto.
  const salk = (await pedir('/api/vender?tienda=salk')).cuerpo.piezas;
  assert.deepEqual(salk.find((p: any) => p.id === ambas.id).tiendas, ['Soledad', 'Avenida Salk']);
  assert.deepEqual(salk.find((p: any) => p.id === soloSalk.id).tiendas, ['Avenida Salk']);
  assert.ok(!JSON.stringify(salk).includes('unidades'));
  // Una categoría y un nombre se combinan con la tienda.
  const hogar = pieza(db, { stock: 0, categoria: 'hogar', nombre: 'Jarrón azul' }); enSucursal(db, hogar.id, 'romero', 1);
  assert.deepEqual(await lista('?tienda=romero&categoria=hogar'), new Set([hogar.id]));
  assert.deepEqual(await lista('?tienda=romero&q=jarr'), new Set([hogar.id]));
  assert.deepEqual(await lista('?tienda=salk&categoria=hogar'), new Set());
});

test('#882: en una sucursal lo último en llegar va primero, 24 por página con empates y sin duplicar ni saltar al agotarse una pieza', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  const base = Date.parse('2026-11-01T12:00:00.000Z');
  // Tres llegadas: 6 en el día 50, 24 empatadas en el día 40 (el corte de la página cae en medio del empate) y 6 en el día 30.
  // Se capturaron al revés (creado_en baja con n): el orden es el de llegada a la tienda, no el de alta.
  const todas = Array.from({ length: 36 }, (_, n) => {
    const p = pieza(db, { stock: 0, creado_en: new Date(base - n * 1000).toISOString() });
    enSucursal(db, p.id, 'salk', 1, new Date(base + 86_400_000 * (n < 6 ? 50 : n < 30 ? 40 : 30)).toISOString());
    return p;
  });
  const llegada = (id: string) => (db.prepare("select actualizado_en from existencia_tienda where producto_id = ? and tienda = 'salk'").get(id) as { actualizado_en: string }).actualizado_en;
  const primera = (await pedir('/api/vender?tienda=salk')).cuerpo;
  assert.equal(primera.piezas.length, 24);
  assert.ok(primera.siguiente);
  const fechas = primera.piezas.map((p: any) => llegada(p.id));
  assert.deepEqual(fechas, [...fechas].sort().reverse());
  assert.deepEqual(new Set(primera.piezas.slice(0, 6).map((p: any) => p.id)), new Set(todas.slice(0, 6).map((p) => p.id)));
  db.prepare('update existencia_tienda set unidades = 0 where producto_id = ?').run(primera.piezas[0].id);   // se agota entre páginas
  const segunda = (await pedir('/api/vender?' + new URLSearchParams({ tienda: 'salk', cursor: primera.siguiente }))).cuerpo;
  assert.equal(segunda.siguiente, null);
  assert.equal(segunda.piezas.length, 12);
  const vistas = [...primera.piezas, ...segunda.piezas].map((p: any) => p.id);
  assert.equal(new Set(vistas).size, vistas.length, 'sin duplicados');
  assert.deepEqual(new Set(vistas), new Set(todas.map((p) => p.id)), 'sin saltos');
  assert.ok(llegada(segunda.piezas[0].id) <= fechas.at(-1));
  // El cursor es la llegada a la tienda y la fila de la pieza; uno sin fila sigue siendo 400.
  assert.match(primera.siguiente, /^2026-.*~\d+$/);
  assert.equal((await pedir('/api/vender?tienda=salk&cursor=2026-10-01~0')).status, 400);
  // Con tope y por índice: ninguna consulta recorre existencia_tienda completa ni usa count/offset, y la tienda va ligada.
  const consultas: string[] = [];
  const preparar = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => { if (sql.includes('from existencia_tienda e')) consultas.push(sql); return preparar(sql); };
  await pedir('/api/vender?tienda=salk');
  await pedir('/api/vender?' + new URLSearchParams({ tienda: 'salk', cursor: primera.siguiente }));
  assert.equal(consultas.length, 2);
  for (const sql of consultas) {
    assert.match(sql, /limit \?/);
    assert.ok(!/count\(|offset /i.test(sql));
    assert.ok(!sql.includes("'salk'"), 'la tienda va ligada, no escrita en el SQL');
    const plan = db.prepare('explain query plan ' + sql).all(...(sql.includes('<= ?') ? ['salk', '2026-11-30', '2026-11-30', 999999, 24] : ['salk', 24]));
    assert.ok(plan.some((p) => String(p.detail).includes('existencia_tienda_llegada')), JSON.stringify(plan));   // T3-08 (#1161): la llegada (migración 121)
    assert.ok(!plan.some((p) => /SCAN e/.test(String(p.detail))), JSON.stringify(plan));
  }
});

test('#882: hoy con tienda es «llegó hoy a esa tienda»', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  const hoy = new Date(Date.now() - 6 * 3_600_000).toISOString().slice(0, 10);
  const apertura = `${hoy}T06:00:00.000Z`;
  const llegoHoy = pieza(db, { stock: 0, creado_en: '2026-01-01T00:00:00.000Z' }); enSucursal(db, llegoHoy.id, 'salk', 1, apertura);
  const llegoAyer = pieza(db, { stock: 0 }); enSucursal(db, llegoAyer.id, 'salk', 1, new Date(Date.parse(apertura) - 1).toISOString());
  const nuevaEnSoledad = pieza(db, { creado_en: apertura });
  const vieja = pieza(db, { creado_en: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(ids(await pedir('/api/vender?tienda=salk&hoy=1')), [llegoHoy.id]);
  assert.deepEqual(ids(await pedir('/api/vender?tienda=soledad&hoy=1')), [nuevaEnSoledad.id]);
  assert.ok(!ids(await pedir('/api/vender?hoy=1')).includes(vieja.id));
});

test('#882: tienda y orden inválidos dan 400 y el código exacto ignora la tienda', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  const enSoledad = pieza(db, { nombre: 'Lámpara' });
  for (const q of ['tienda=foo', 'tienda=', 'tienda=SALK', 'tienda=salk%20', "tienda=salk'%20or%201=1",
    'orden=recomendado', 'orden=recomendado&tienda=foo', 'orden=nuevo&tienda=salk', 'orden=&tienda=salk',
    'orden=recomendado&tienda=salk&q=mpara', 'orden=recomendado&tienda=salk&hoy=1', 'orden=recomendado&tienda=salk&cursor=2026-11-01~3'])
    assert.equal((await pedir(`/api/vender?${q}`)).status, 400, q);
  // Un código exacto se encuentra aunque se pida otra tienda: la tarjeta dice dónde está.
  for (const quien of ['soledad', 'salk', 'romero']) assert.deepEqual(ids(await pedir(`/api/vender?q=${enSoledad.codigo}&tienda=${quien}`)), [enSoledad.id], quien);
  // Por nombre, en cambio, la tienda sí filtra.
  assert.deepEqual(ids(await pedir('/api/vender?q=mpara&tienda=salk')), []);
  assert.deepEqual(ids(await pedir('/api/vender?q=mpara&tienda=soledad')), [enSoledad.id]);
});

/** Salk vende 6 blusas (A) y 5 muñecos (B): 11 unidades. Quedan en Salk A, B, C, C2, D, D2 y una de hogar sin ventas. */
function mundoRecomendado() {
  olvidarVentasRecomendadas();
  const t = tienda();
  const { db } = t;
  const nueva = (n: number, cambios: Record<string, unknown>, unidades = 3) => {
    const p = pieza(db, { stock: 0, creado_en: new Date(Date.parse('2026-11-10T00:00:00.000Z') + n * 60_000).toISOString(), ...cambios });
    enSucursal(db, p.id, 'salk', unidades, p.creado_en as string);   // llegan en el orden de n
    return p;
  };
  const A = nueva(9, { nombre: 'Blusa A', categoria: 'ropa' });          // la más reciente de ropa y la más vendida: no se repite en el paso 2
  const B = nueva(1, { nombre: 'Muñeco B', categoria: 'juguetes' });
  const C = nueva(7, { nombre: 'Blusa C', categoria: 'ropa' });
  const C2 = nueva(2, { nombre: 'Blusa C2', categoria: 'ropa' });
  const D = nueva(3, { nombre: 'Carro D', categoria: 'juguetes' });
  const D2 = nueva(4, { nombre: 'Carro D2', categoria: 'juguetes' });
  const H = nueva(8, { nombre: 'Jarrón H', categoria: 'hogar' });
  vendido(db, A, 'salk', 4); vendido(db, A, 'salk', 2);
  vendido(db, B, 'salk', 5);
  return { ...t, A, B, C, C2, D, D2, H, nueva };
}

test('#882: recomendados de una tienda: lo vendido ahí que sigue en existencia y luego categorías que se venden, alternadas y sin repetir', async (t) => {
  const m = mundoRecomendado(); t.after(() => m.db.close());
  const { db, pedir, A, B, C, C2, D, D2, H } = m;
  // Ruido que no cuenta: otra tienda, cancelada, fuera de los 30 días, sin etiqueta ED- y una pieza agotada en Salk.
  const agotada = m.nueva(5, { nombre: 'Agotada', categoria: 'ropa' }, 0);
  vendido(db, agotada, 'salk', 9);
  vendido(db, H, 'soledad', 40);
  vendido(db, H, 'salk', 40, { cancelada: 1 });
  vendido(db, H, 'salk', 40, { creado_en: new Date(Date.now() - 31 * 86_400_000).toISOString() });
  const banda = pieza(db, { stock: 0, codigo: 'ZZ49', nombre: 'Juguetes $49', categoria: 'otros', sin_inventario: 1 }); enSucursal(db, banda.id, 'salk', 9);
  vendido(db, banda, 'salk', 40);
  const r = await pedir('/api/vender?tienda=salk&orden=recomendado');
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.base, 'tienda');
  assert.equal(r.cuerpo.siguiente, null);
  // 1) A (6) y B (5); 2) ropa y juguetes alternando, de la más reciente: C, D2, C2, D. Hogar no entra.
  assert.deepEqual(ids(r), [A.id, B.id, C.id, D2.id, C2.id, D.id]);
  assert.deepEqual(r.cuerpo.piezas.map((p: any) => p.motivo), ['Aquí se vendieron 6 en 30 días', 'Aquí se vendieron 5 en 30 días',
    'Ropa y calzado se vende bien aquí', 'Juguetes se vende bien aquí', 'Ropa y calzado se vende bien aquí', 'Juguetes se vende bien aquí']);
  assert.ok(!ids(r).includes(H.id) && !ids(r).includes(agotada.id) && !ids(r).includes(banda.id));
  // Misma forma de tarjeta que la lista: tiendas, foto, cola.
  assert.deepEqual(r.cuerpo.piezas[0].tiendas, ['Avenida Salk']);
  assert.equal(r.cuerpo.piezas[0].foto, `/api/foto/${A.id}`);
  assert.deepEqual(r.cuerpo.piezas[0].cola, []);
  // Con categoría: solo esa.
  assert.deepEqual(ids(await pedir('/api/vender?tienda=salk&orden=recomendado&categoria=juguetes')), [B.id, D2.id, D.id]);
  assert.equal((await pedir('/api/vender?tienda=salk&orden=recomendado&categoria=hogar')).cuerpo.piezas.length, 0);
});

test('#882: con menos de 10 unidades vendidas en la tienda, los recomendados caen a todas las tiendas y no dicen «aquí»', async (t) => {
  const m = mundoRecomendado(); t.after(() => m.db.close());
  const { db, pedir, A, B } = m;
  // Romero casi no ha vendido (3 unidades) pero tiene la pieza A, una de ropa y una de hogar; Salk sí ha vendido.
  enSucursal(db, A.id, 'romero', 1);
  const ropaEnRomero = pieza(db, { stock: 0, categoria: 'ropa', nombre: 'Blusa R' }); enSucursal(db, ropaEnRomero.id, 'romero', 1);
  const hogarEnRomero = pieza(db, { stock: 0, categoria: 'hogar', nombre: 'Jarrón R' }); enSucursal(db, hogarEnRomero.id, 'romero', 1);
  vendido(db, hogarEnRomero, 'romero', 3);
  const r = await pedir('/api/vender?tienda=romero&orden=recomendado');
  assert.equal(r.cuerpo.base, 'todas');
  // Entre todas se vendieron A (6), B (5) y la de hogar (3); en Romero solo hay A, la de hogar y la de ropa.
  assert.deepEqual(ids(r), [A.id, hogarEnRomero.id, ropaEnRomero.id]);
  assert.deepEqual(r.cuerpo.piezas.map((p: any) => p.motivo), ['Se vendieron 6 en 30 días', 'Se vendieron 3 en 30 días', 'Ropa y calzado se vende bien']);
  assert.ok(!ids(r).includes(B.id), 'B no está en Romero');
  for (const p of r.cuerpo.piezas) assert.ok(!/aquí/i.test(p.motivo), p.motivo);
  // Sin nada vendido en ninguna tienda: lista vacía, sin rellenar con otras piezas.
  olvidarVentasRecomendadas();
  db.prepare('delete from venta_lineas').run(); db.prepare('delete from ventas').run();
  assert.deepEqual((await pedir('/api/vender?tienda=romero&orden=recomendado')).cuerpo, { piezas: [], siguiente: null, base: 'todas' });
});

test('#882: Soledad también tiene recomendados; las ventas se guardan una hora y la existencia se mira en cada carga', async (t) => {
  const m = mundoRecomendado(); t.after(() => m.db.close());
  const { db, pedir, A, C } = m;
  const enCentral = pieza(db, { nombre: 'Playera S', categoria: 'ropa' });
  for (let n = 0; n < 10; n++) vendido(db, enCentral, 'soledad', 1);
  const primera = await pedir('/api/vender?tienda=soledad&orden=recomendado');
  assert.equal(primera.cuerpo.base, 'tienda');
  assert.deepEqual(ids(primera), [enCentral.id]);
  assert.equal(primera.cuerpo.piezas[0].motivo, 'Aquí se vendieron 10 en 30 días');
  // Ventas nuevas durante la hora no cambian el agregado guardado...
  vendido(db, C, 'salk', 50);
  assert.equal((await pedir('/api/vender?tienda=salk&orden=recomendado')).cuerpo.piezas[0].id, A.id);
  // ...pero una pieza que se agota sale en seguida.
  db.prepare('update existencia_tienda set unidades = 0 where producto_id = ?').run(A.id);
  assert.ok(!ids(await pedir('/api/vender?tienda=salk&orden=recomendado')).includes(A.id));
  // Al olvidar lo guardado (o pasar la hora) se recalcula.
  olvidarVentasRecomendadas();
  assert.equal((await pedir('/api/vender?tienda=salk&orden=recomendado')).cuerpo.piezas[0].id, C.id);
});

test('#882: la revendedora no ve recomendados (403) y sigue viendo la lista de siempre', async (t) => {
  const m = mundoRecomendado(); t.after(() => m.db.close());
  comoRevendedora(m);
  for (const q of ['tienda=salk&orden=recomendado', 'orden=recomendado', 'tienda=foo&orden=recomendado']) assert.equal((await m.pedir(`/api/vender?${q}`)).status, 403, q);
  const lista = await m.pedir('/api/vender');
  assert.equal(lista.status, 200);
  assert.equal(lista.cuerpo.piezas.length, 7);
  assert.ok(!('base' in lista.cuerpo));
  assert.ok(lista.cuerpo.piezas.every((p: any) => !('motivo' in p)));
});

test('#882: el título dice qué se ve, con la tienda y la categoría por nombre', () => {
  assert.equal(tituloLista({ tienda: 'Avenida Salk' }), 'Lo nuevo en Avenida Salk');
  assert.equal(tituloLista({ orden: 'recomendado', tienda: 'Avenida Salk' }), 'Recomendados para Avenida Salk');
  assert.equal(tituloLista({ categoria: 'Juguetes' }), 'Juguetes en todas las tiendas');
  assert.equal(tituloLista({ tienda: 'Soledad', categoria: 'Juguetes' }), 'Juguetes en Soledad');
  assert.equal(tituloLista({ orden: 'recomendado', tienda: 'Coronel Romero', categoria: 'Ropa y calzado' }), 'Recomendados para Coronel Romero · Ropa y calzado');
  assert.equal(tituloLista({ tienda: 'Soledad', q: 'blusa', categoria: 'Ropa y calzado' }), 'Resultados de «blusa» en Soledad · Ropa y calzado');
  assert.equal(tituloLista({ hoy: true }), 'Ingresadas hoy en todas las tiendas');
  assert.equal(tituloLista(), 'Lo nuevo en todas las tiendas');
});

test('#882: la barra de tienda es solo del personal, conserva su estado al volver a la pestaña y no se guarda entre sesiones', () => {
  const html = readFileSync('public/vender.html', 'utf8').replace(/\r\n/g, '\n');
  // Nace oculta: la revendedora (y /manual, que no la usa) no la ven nunca; solo prepararVista la muestra y solo se llama fuera del modo revendedora.
  assert.match(html, /<section id="vista-tienda" class="panel" aria-label="Qué piezas ver" hidden>/);
  assert.equal(html.match(/\$\('vista-tienda'\)\.hidden = false/g)?.length, 1);
  assert.match(html, /if \(revendedora\) modoRevendedora\(\); else \{ \$\('acciones-interesado'\)\.classList\.add\('columna'\); prepararVista\(yo\); \}/);
  assert.equal(html.match(/prepararVista\(/g)?.length, 2);   // la definición y esa llamada
  const modo = html.match(/function modoRevendedora\(\) \{[\s\S]*?\n\}\n/)![0];
  assert.ok(!/vista-tienda|orden-|titulo-lista/.test(modo), 'el modo revendedora no toca la barra');
  // Controles nativos con su etiqueta, y los dos botones con aria-pressed.
  assert.match(html, /<label for="vista-tienda-sel">Tienda<\/label><select id="vista-tienda-sel">/);
  assert.match(html, /<label for="vista-categoria">Categoría<\/label><select id="vista-categoria">/);
  assert.match(html, /<button id="orden-nuevo" type="button" aria-pressed="true">Lo nuevo<\/button><button id="orden-recomendado" type="button" aria-pressed="false">Recomendados<\/button>/);
  // La tienda de la cuenta va primero y marcada; la lista parte de ella.
  assert.match(html, /\$\('vista-tienda-sel'\)\.value = miTienda;/);
  assert.match(html, /`\$\{t\.nombre\} · mi tienda`/);
  // El refresco al volver a la pestaña vuelve a pedir `consulta` y la página, que ya traen tienda, categoría y orden.
  const cargar = html.match(/async function cargarPiezas\(\) \{[\s\S]*?\n\}\n/)![0];
  assert.match(cargar, /new URLSearchParams\(consulta\)/);
  assert.match(cargar, /cursores\.at\(-1\)/);
  assert.match(html, /function refrescar\(\) \{[\s\S]*?recargar\(\);/);
  assert.match(html, /function consultaDePersonal\(\) \{[\s\S]*?'tienda'[\s\S]*?'categoria'[\s\S]*?'orden', 'recomendado'/);
  // Ni la tienda, ni la categoría, ni el orden van a localStorage.
  for (const memoria of html.matchAll(/localStorage\.\w+\([^)]*\)/g)) assert.ok(!/tienda|categoria|orden/.test(memoria[0]), memoria[0]);
  // Una lista vacía con tienda explica por qué y ofrece el botón.
  assert.match(html, /<button id="ver-todas" type="button">Ver todas las tiendas<\/button>/);
  assert.match(html, /solo salen las piezas con foto que llegan en bulto desde Soledad/);
  // La compartición pide cada pieza por código exacto, que ignora la tienda.
  assert.match(html, /api\('\/api\/vender\?' \+ new URLSearchParams\(\{ q: seleccionada\.codigo \}\)\)/);
});

/* ---------- #924: lo que también hay en otra tienda y lo más llamativo ---------- */

/** S solo Soledad · SK Soledad y Salk · K solo Salk · KR Salk y Romero · R solo Romero. */
function mundoCompartido() {
  const t = tienda();
  const { db } = t;
  const sucursal = (cambios: Record<string, unknown>, donde: [string, number][]) => {
    const p = pieza(db, { stock: 0, ...cambios });
    for (const [s, n] of donde) enSucursal(db, p.id, s, n, p.creado_en as string);
    return p;
  };
  const S = pieza(db, { nombre: 'Solo Soledad' });
  const SK = sucursal({ stock: 1, nombre: 'Soledad y Salk' }, [['salk', 2]]);
  const K = sucursal({ nombre: 'Solo Salk' }, [['salk', 1]]);
  const KR = sucursal({ nombre: 'Salk y Romero' }, [['salk', 1], ['romero', 1]]);
  const R = sucursal({ nombre: 'Solo Romero' }, [['romero', 1]]);
  return { ...t, S, SK, K, KR, R, sucursal };
}
const lista = async (pedir: Tiendas['pedir'], q: string) => new Set(ids(await pedir(`/api/vender?${q}`)));

test('#924: compartida pide unidades en la tienda y en al menos otra (Soledad = stock, sucursal = existencia_tienda)', async (t) => {
  const m = mundoCompartido(); t.after(() => m.db.close());
  const { db, pedir, S, SK, K, KR, R } = m;
  assert.deepEqual(await lista(pedir, 'tienda=salk&compartida=1'), new Set([SK.id, KR.id]));
  assert.deepEqual(await lista(pedir, 'tienda=soledad&compartida=1'), new Set([SK.id]));
  assert.deepEqual(await lista(pedir, 'tienda=romero&compartida=1'), new Set([KR.id]));
  // Sin la casilla nada cambia.
  assert.deepEqual(await lista(pedir, 'tienda=salk'), new Set([SK.id, K.id, KR.id]));
  assert.ok(!(await lista(pedir, 'tienda=soledad&compartida=1')).has(S.id) && !(await lista(pedir, 'tienda=romero&compartida=1')).has(R.id));
  // Una fila de la otra tienda en cero no cuenta; vuelve a contar al reponerla.
  enSucursal(db, KR.id, 'romero', 0);
  assert.deepEqual(await lista(pedir, 'tienda=salk&compartida=1'), new Set([SK.id]));
  enSucursal(db, KR.id, 'romero', 1);
  // Una pieza que Soledad agotó deja de ser compartida con Soledad, y la sucursal ya no la ve compartida.
  db.prepare('update productos set stock = 0 where id = ?').run(SK.id);
  assert.deepEqual(await lista(pedir, 'tienda=soledad&compartida=1'), new Set());
  assert.deepEqual(await lista(pedir, 'tienda=salk&compartida=1'), new Set([KR.id]));
  // Las tarjetas dicen en qué tiendas está (nombres, nunca unidades).
  const r = (await pedir('/api/vender?tienda=salk&compartida=1')).cuerpo.piezas;
  assert.deepEqual(r.map((p: any) => p.tiendas), [['Avenida Salk', 'Coronel Romero']]);
  assert.ok(!JSON.stringify(r).includes('unidades'));
});

test('#924: compartida se combina con categoría, nombre y hoy', async (t) => {
  const m = mundoCompartido(); t.after(() => m.db.close());
  const { db, pedir, SK, KR, sucursal } = m;
  const hogar = sucursal({ stock: 1, nombre: 'Jarrón azul', categoria: 'hogar' }, [['salk', 1]]);
  const hogarSalk = sucursal({ nombre: 'Jarrón rojo', categoria: 'hogar' }, [['salk', 1]]);
  for (const quien of ['salk', 'soledad']) {
    const con = quien === 'salk' ? [SK.id, KR.id, hogar.id] : [SK.id, hogar.id];
    assert.deepEqual(await lista(pedir, `tienda=${quien}&compartida=1`), new Set(con), quien);
    assert.deepEqual(await lista(pedir, `tienda=${quien}&compartida=1&categoria=hogar`), new Set([hogar.id]), quien);
    assert.deepEqual(await lista(pedir, `tienda=${quien}&compartida=1&q=jarr`), new Set([hogar.id]), quien);
    assert.deepEqual(await lista(pedir, `tienda=${quien}&compartida=1&q=nada`), new Set(), quien);
  }
  assert.ok(!(await lista(pedir, 'tienda=salk&compartida=1&categoria=hogar')).has(hogarSalk.id));
  // «Hoy»: en una sucursal es la llegada a esa sucursal; en Soledad, el alta.
  const apertura = `${new Date(Date.now() - 6 * 3_600_000).toISOString().slice(0, 10)}T06:00:00.000Z`;
  db.prepare('update productos set creado_en = ? where id = ?').run('2026-01-01T00:00:00.000Z', SK.id);
  db.prepare("update existencia_tienda set actualizado_en = ?1, llegada_en = ?1 where producto_id = ?2 and tienda = 'salk'").run(apertura, SK.id);   // T3-08: la llegada
  db.prepare("update existencia_tienda set actualizado_en = '2026-01-01T00:00:00.000Z', llegada_en = '2026-01-01T00:00:00.000Z' where producto_id <> ?").run(SK.id);
  assert.deepEqual(await lista(pedir, 'tienda=salk&compartida=1&hoy=1'), new Set([SK.id]));
  assert.ok(!(await lista(pedir, 'tienda=soledad&compartida=1&hoy=1')).has(SK.id));
  assert.ok(!(await lista(pedir, 'tienda=salk&compartida=1&hoy=1')).has(KR.id));
});

test('#924: compartida pagina por cursor sin duplicar ni saltar, en una sucursal y en Soledad', async (t) => {
  const { db, pedir, sucursal, SK, KR } = mundoCompartido(); t.after(() => db.close());
  const base = Date.parse('2026-11-01T12:00:00.000Z');
  // 30 compartidas Soledad-Salk; las 24 más recientes empatan en fecha para que el corte caiga en medio del empate.
  const todas = Array.from({ length: 30 }, (_, n) => sucursal({ stock: 1, nombre: `Pieza ${'abcdefghijklmnopqrstuvwxyzñ'[n]}`, creado_en: new Date(base - (n < 24 ? 0 : n) * 1000).toISOString() }, [['salk', 1]]));
  const bajar = async (quien: string, esperadas: { id: string }[]) => {
    const vistas: string[] = [];
    let cursor: string | null = null;
    for (let paginas = 0; paginas < 4; paginas++) {
      const r: { piezas: { id: string }[]; siguiente: string | null } = (await pedir('/api/vender?' + new URLSearchParams({ tienda: quien, compartida: '1', ...(cursor ? { cursor } : {}) }))).cuerpo;
      assert.ok(r.piezas.length <= 24);
      vistas.push(...r.piezas.map((p) => p.id));
      if (!r.siguiente) break;
      cursor = r.siguiente;
    }
    assert.equal(new Set(vistas).size, vistas.length, `${quien}: sin duplicados`);
    assert.deepEqual(new Set(vistas), new Set(esperadas.map((p) => p.id)), `${quien}: sin saltos`);
    return vistas;
  };
  const enSalk = await bajar('salk', [...todas, SK, KR]);
  const enSoledad = await bajar('soledad', [...todas, SK]);
  assert.equal(enSalk.length, 32);
  assert.equal(enSoledad.length, 31);
  // Soledad ordena por alta (más reciente primero), como su lista de siempre.
  const alta = (id: string) => (db.prepare('select creado_en from productos where id = ?').get(id) as { creado_en: string }).creado_en;
  const fechas = enSoledad.map(alta);
  assert.deepEqual(fechas, [...fechas].sort().reverse());
});

test('#924: compartida en Soledad parte de existencia_tienda y no recorre productos', async (t) => {
  const { db, env, pedir } = mundoCompartido(); t.after(() => db.close());
  const consultas: string[] = [];
  const preparar = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => { if (sql.includes('group by e.producto_id')) consultas.push(sql); return preparar(sql); };
  await pedir('/api/vender?tienda=soledad&compartida=1');
  assert.equal(consultas.length, 1);
  assert.match(consultas[0], /limit \?/);
  const plan = db.prepare('explain query plan ' + consultas[0]).all(24).map((p) => String(p.detail));
  // Recorre las filas de existencia_tienda (alias e) y busca cada pieza por su llave; nunca recorre productos (alias p).
  assert.ok(plan.some((d) => /^SCAN e\b/.test(d)), plan.join('\n'));
  assert.ok(plan.some((d) => /^SEARCH p USING INDEX sqlite_autoindex_productos_1 \(id=\?\)/.test(d)), plan.join('\n'));
  assert.ok(!plan.some((d) => /^SCAN p\b/.test(d)), `no debe recorrer productos:\n${plan.join('\n')}`);
});

test('#924: compartida pide tienda; otro valor, 400; un código exacto la ignora', async (t) => {
  const m = mundoCompartido(); t.after(() => m.db.close());
  const { pedir, S, K } = m;
  for (const q of ['compartida=1', 'compartida=0', 'compartida=true', 'compartida=', 'compartida=2&tienda=salk', 'compartida=1&tienda=foo', 'compartida=1&tienda=',
    `compartida=1&q=${S.codigo}`])
    assert.equal((await pedir(`/api/vender?${q}`)).status, 400, q);
  // El código exacto se encuentra aunque la pieza no sea compartida ni esté en esa tienda.
  assert.deepEqual(ids(await pedir(`/api/vender?q=${S.codigo}&tienda=salk&compartida=1`)), [S.id]);
  assert.deepEqual(ids(await pedir(`/api/vender?q=${K.codigo}&tienda=soledad&compartida=1`)), [K.id]);
});

test('#924: recomendados con compartida: solo lo vendido y lo de las categorías que está también en otra tienda', async (t) => {
  const m = mundoRecomendado(); t.after(() => m.db.close());
  const { db, pedir, A, B, C, C2 } = m;
  enSucursal(db, A.id, 'romero', 1);                              // A está en Salk y Romero
  db.prepare('update productos set stock = 1 where id = ?').run(C.id);   // C está en Salk y Soledad
  const r = await pedir('/api/vender?tienda=salk&orden=recomendado&compartida=1');
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  // 1) vendidas y compartidas: A (B solo está en Salk); 2) ropa y juguetes: de ropa, C; C2 y los juguetes no se comparten.
  assert.deepEqual(ids(r), [A.id, C.id]);
  assert.deepEqual(r.cuerpo.piezas.map((p: any) => p.motivo), ['Aquí se vendieron 6 en 30 días', 'Ropa y calzado se vende bien aquí']);
  assert.ok(!ids(r).includes(B.id) && !ids(r).includes(C2.id));
  assert.deepEqual(ids(await pedir('/api/vender?tienda=salk&orden=recomendado&compartida=1&categoria=juguetes')), []);
  // Sin la casilla sigue como antes.
  assert.ok(ids(await pedir('/api/vender?tienda=salk&orden=recomendado')).includes(B.id));
});

/** Piezas con distinto ahorro en Salk, Soledad y Romero. */
function mundoLlamativo() {
  olvidarLlamativas();
  const t = tienda();
  const { db } = t;
  const dia = (n: number) => new Date(Date.parse('2026-11-10T00:00:00.000Z') + n * 60_000).toISOString();
  const limpio = { recorte_estado: 'listo', recorte_revision: 'ok' };
  const nueva = (nombre: string, precio: number, precio_lista: number, donde: ('soledad' | 'salk' | 'romero')[], n: number, extra: Record<string, unknown> = {}) => {
    const p = pieza(db, { nombre, precio, precio_lista, stock: donde.includes('soledad') ? 1 : 0, creado_en: dia(n), ...extra });
    for (const s of donde.filter((d) => d !== 'soledad')) enSucursal(db, p.id, s, 1, dia(n));
    return p;
  };
  const grande = nueva('Chamarra Nike', 10000, 133400, ['salk'], 1);                 // ahorra $1,234
  const gemela = nueva('Chamarra Nike', 20000, 80000, ['salk'], 2);                  // mismo nombre, ahorra $600: no se repite
  const sinRecorte = nueva('Bolsa Guess', 5000, 55000, ['salk', 'soledad'], 9);      // $500, la más nueva pero sin recorte
  const conRecorte = nueva('Reloj Casio', 5000, 55000, ['salk', 'romero'], 3, limpio);   // $500 con recorte, más vieja
  const conRecorteNueva = nueva('Lentes Ray', 5000, 55000, ['salk'], 8, limpio);     // $500 con recorte, más nueva: primero
  const hogar = nueva('Lámpara Ikea', 3000, 23000, ['salk', 'soledad'], 4, { categoria: 'hogar' });   // $200
  nueva('Sin descuento', 10000, 10000, ['salk'], 5);                                 // ahorra 0: no sale
  nueva('Lista menor', 10000, 9000, ['salk'], 6);                                    // ahorro negativo: no sale
  const deRomero = nueva('Tenis Adidas', 10000, 90000, ['romero'], 7);
  const deSoledad = nueva('Mochila Jansport', 10000, 70000, ['soledad'], 10);
  return { ...t, grande, gemela, sinRecorte, conRecorte, conRecorteNueva, hogar, deRomero, deSoledad, nueva };
}

test('#924: llamativos ordena por ahorro en pesos; empata con recorte limpio y luego lo más nuevo; sin repetir nombre ni ahorro ≤ 0', async (t) => {
  const m = mundoLlamativo(); t.after(() => m.db.close());
  const { pedir, grande, gemela, sinRecorte, conRecorte, conRecorteNueva, hogar } = m;
  const r = await pedir('/api/vender?tienda=salk&orden=llamativo');
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.siguiente, null);
  assert.deepEqual(ids(r), [grande.id, conRecorteNueva.id, conRecorte.id, sinRecorte.id, hogar.id]);
  assert.ok(!ids(r).includes(gemela.id));
  assert.deepEqual(r.cuerpo.piezas.map((p: any) => p.motivo), ['Ahorra $1,234', 'Ahorra $500', 'Ahorra $500', 'Ahorra $500', 'Ahorra $200']);
  // Misma forma de tarjeta que la lista: tiendas, foto (recorte solo si está aprobado), cola.
  assert.deepEqual(r.cuerpo.piezas[0].tiendas, ['Avenida Salk']);
  assert.equal(r.cuerpo.piezas[0].foto, `/api/foto/${grande.id}`);
  assert.equal(r.cuerpo.piezas[1].foto, `/api/recortes/${conRecorteNueva.id}/imagen`);
  assert.deepEqual(r.cuerpo.piezas[0].cola, []);
  // Categoría y tienda.
  assert.deepEqual(ids(await pedir('/api/vender?tienda=salk&orden=llamativo&categoria=hogar')), [hogar.id]);
  assert.deepEqual(ids(await pedir('/api/vender?tienda=romero&orden=llamativo')), [m.deRomero.id, conRecorte.id]);
  assert.deepEqual(ids(await pedir('/api/vender?tienda=soledad&orden=llamativo')), [m.deSoledad.id, sinRecorte.id, hogar.id]);
});

test('#924: llamativos con compartida: solo lo que también está en otra tienda', async (t) => {
  const m = mundoLlamativo(); t.after(() => m.db.close());
  const { pedir, sinRecorte, conRecorte, hogar } = m;
  assert.deepEqual(ids(await pedir('/api/vender?tienda=salk&orden=llamativo&compartida=1')), [conRecorte.id, sinRecorte.id, hogar.id]);
  assert.deepEqual(ids(await pedir('/api/vender?tienda=salk&orden=llamativo&compartida=1&categoria=hogar')), [hogar.id]);
  assert.deepEqual(ids(await pedir('/api/vender?tienda=soledad&orden=llamativo&compartida=1')), [sinRecorte.id, hogar.id]);
  assert.deepEqual(ids(await pedir('/api/vender?tienda=romero&orden=llamativo&compartida=1')), [conRecorte.id]);
  assert.deepEqual(ids(await pedir('/api/vender?tienda=romero&orden=llamativo&compartida=1&categoria=hogar')), []);
});

test('#924: llamativos guarda la lista una hora pero comprueba la existencia en cada carga', async (t) => {
  const m = mundoLlamativo(); t.after(() => m.db.close());
  const { db, env, pedir, grande, gemela, sinRecorte, conRecorteNueva, nueva } = m;
  const lecturas: string[] = [];
  const preparar = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => { if (sql.includes('p.precio_lista > p.precio')) lecturas.push(sql); return preparar(sql); };
  assert.deepEqual(ids(await pedir('/api/vender?tienda=salk&orden=llamativo')).slice(0, 2), [grande.id, conRecorteNueva.id]);
  // Se vende la primera (queda sin unidades): sale en seguida y la gemela, de su mismo nombre, ocupa su lugar.
  db.prepare("update existencia_tienda set unidades = 0 where producto_id = ? and tienda = 'salk'").run(grande.id);
  const sin = ids(await pedir('/api/vender?tienda=salk&orden=llamativo'));
  assert.ok(!sin.includes(grande.id));
  assert.equal(sin[0], gemela.id);
  // Se mueve a otra tienda: deja de estar en Salk y de ser compartida con ella.
  db.prepare("update existencia_tienda set unidades = 0 where producto_id = ? and tienda = 'salk'").run(sinRecorte.id);
  assert.ok(!ids(await pedir('/api/vender?tienda=salk&orden=llamativo&compartida=1')).includes(sinRecorte.id));
  assert.ok(!ids(await pedir('/api/vender?tienda=salk&orden=llamativo')).includes(sinRecorte.id));
  assert.ok(!ids(await pedir('/api/vender?tienda=soledad&orden=llamativo&compartida=1')).includes(sinRecorte.id));
  // Se vende en Soledad (ya no hay stock): sale de Soledad. Cambia de precio: el motivo sale del precio de hoy.
  db.prepare('update productos set stock = 0 where id = ?').run(m.deSoledad.id);
  assert.ok(!ids(await pedir('/api/vender?tienda=soledad&orden=llamativo')).includes(m.deSoledad.id));
  db.prepare('update productos set precio = 10000 where id = ?').run(conRecorteNueva.id);   // ahora ahorra $450
  const r = await pedir('/api/vender?tienda=salk&orden=llamativo');
  assert.equal(r.cuerpo.piezas.find((p: any) => p.id === conRecorteNueva.id).motivo, 'Ahorra $450');
  // Una pieza que llega después no entra hasta que se recalcule la lista.
  const llegada = nueva('Reloj Nuevo', 1000, 99000, ['salk'], 20);
  assert.ok(!ids(await pedir('/api/vender?tienda=salk&orden=llamativo')).includes(llegada.id));
  assert.equal(lecturas.length, 1, 'una sola lectura de productos en todas las cargas');
  olvidarLlamativas();
  assert.equal(ids(await pedir('/api/vender?tienda=salk&orden=llamativo'))[0], llegada.id);
  assert.equal(lecturas.length, 2);
});

test('#924: llamativos entrega hasta 24 sin paginar', async (t) => {
  olvidarLlamativas();
  const { db, pedir } = tienda(); t.after(() => db.close());
  for (let n = 0; n < 30; n++) pieza(db, { nombre: `Pieza ${'abcdefghijklmnopqrstuvwxyzñáéíóú'[n]}`, precio: 10000, precio_lista: 20000 + n * 100 });
  const r = (await pedir('/api/vender?tienda=soledad&orden=llamativo')).cuerpo;
  assert.equal(r.piezas.length, 24);
  assert.equal(r.siguiente, null);
  const ahorros = r.piezas.map((p: any) => p.precio_lista - p.precio);
  assert.deepEqual(ahorros, [...ahorros].sort((a, b) => b - a));
});

test('#924: llamativos exige tienda y rechaza q, hoy y cursor; la revendedora no ve ni compartida ni llamativos', async (t) => {
  const m = mundoLlamativo(); t.after(() => m.db.close());
  for (const q of ['orden=llamativo', 'orden=llamativo&tienda=foo', 'orden=llamativo&tienda=salk&q=bolsa', 'orden=llamativo&tienda=salk&hoy=1',
    'orden=llamativo&tienda=salk&cursor=2026-11-01~3', 'orden=Llamativo&tienda=salk', 'orden=llamativos&tienda=salk', 'orden=llamativo&tienda=salk&categoria=nada',
    'orden=llamativo&tienda=salk&compartida=2'])
    assert.equal((await m.pedir(`/api/vender?${q}`)).status, 400, q);
  comoRevendedora(m);
  for (const q of ['tienda=salk&orden=llamativo', 'orden=llamativo', 'tienda=salk&compartida=1', 'compartida=1', 'tienda=foo&orden=llamativo'])
    assert.equal((await m.pedir(`/api/vender?${q}`)).status, 403, q);
  assert.equal((await m.pedir('/api/vender')).status, 200);
});

test('#924: el título dice llamativos y «también en otra tienda»', () => {
  assert.equal(tituloLista({ orden: 'llamativo', tienda: 'Avenida Salk' }), 'Llamativos en Avenida Salk');
  assert.equal(tituloLista({ orden: 'llamativo', tienda: 'Avenida Salk', categoria: 'Juguetes' }), 'Llamativos en Avenida Salk · Juguetes');
  assert.equal(tituloLista({ orden: 'llamativo', tienda: 'Avenida Salk', compartida: true }), 'Llamativos en Avenida Salk · también en otra tienda');
  assert.equal(tituloLista({ tienda: 'Avenida Salk', compartida: true }), 'Lo nuevo en Avenida Salk · también en otra tienda');
  assert.equal(tituloLista({ tienda: 'Soledad', categoria: 'Juguetes', compartida: true }), 'Juguetes en Soledad · también en otra tienda');
  assert.equal(tituloLista({ orden: 'recomendado', tienda: 'Coronel Romero', categoria: 'Ropa y calzado', compartida: true }),
    'Recomendados para Coronel Romero · Ropa y calzado · también en otra tienda');
  assert.equal(tituloLista({ tienda: 'Soledad', q: 'blusa', compartida: true }), 'Resultados de «blusa» en Soledad · también en otra tienda');
  assert.equal(tituloLista({ hoy: true, tienda: 'Soledad', compartida: true }), 'Ingresadas hoy en Soledad · también en otra tienda');
  // Sin la casilla, los títulos de #882 no cambian.
  assert.equal(tituloLista({ orden: 'recomendado', tienda: 'Avenida Salk' }), 'Recomendados para Avenida Salk');
  assert.equal(tituloLista({ compartida: false, tienda: 'Soledad' }), 'Lo nuevo en Soledad');
});

test('#924: tres botones de orden con aria-pressed y la casilla «también en otra tienda», solo del personal y sin guardarse', () => {
  const html = readFileSync('public/vender.html', 'utf8').replace(/\r\n/g, '\n');
  assert.match(html, /<div class="ordenes"><button id="orden-nuevo" type="button" aria-pressed="true">Lo nuevo<\/button><button id="orden-recomendado" type="button" aria-pressed="false">Recomendados<\/button><button id="orden-llamativo" type="button" aria-pressed="false">Llamativos<\/button><\/div>/);
  assert.match(html, /<label class="check"><input id="vista-compartida" type="checkbox"><span>Solo lo que también hay en otra tienda<\/span><\/label>/);
  // La casilla está dentro de la barra del personal (que nace oculta) y la letra de los botones no se achica.
  const barra = html.match(/<section id="vista-tienda"[\s\S]*?<\/section>/)![0];
  assert.ok(barra.includes('id="vista-compartida"') && barra.includes('id="orden-llamativo"'));
  assert.ok(!/\.ordenes[^}]*font-size/.test(html), 'los botones de orden conservan los 18 px de todo botón');
  const modo = html.match(/function modoRevendedora\(\) \{[\s\S]*?\n\}\n/)![0];
  assert.ok(!/vista-compartida|orden-llamativo/.test(modo));
  // La casilla va a la consulta solo con tienda y sin código exacto; con «Todas las tiendas» se desmarca y se deshabilita.
  assert.match(html, /function consultaDePersonal\(\) \{[\s\S]*?!porCodigo && \$\('vista-tienda-sel'\)\.value && \$\('vista-compartida'\)\.checked\) params\.set\('compartida', '1'\)[\s\S]*?params\.set\('orden', 'llamativo'\)/);
  assert.match(html, /\$\('vista-compartida'\)\.disabled = !hayTienda;\s*if \(!hayTienda\) \$\('vista-compartida'\)\.checked = false;/);
  // Buscar por nombre regresa a «Lo nuevo» y vuelve a leer la tienda, la categoría y la casilla de los controles.
  assert.match(html, /orden = 'nuevo';\s*pintarControles\(\);\s*consulta = consultaDePersonal\(\);/);
  // Los vacíos: con la casilla, el texto del Issue y el botón que la desmarca.
  assert.match(html, /`No hay piezas de \$\{tienda\} que también estén en otra tienda\.`/);
  assert.match(html, /textContent = `Ver todo lo de \$\{tienda\}`/);
  assert.match(html, /\$\('ver-todo-tienda'\)\.addEventListener\('click', \(\) => \{ \$\('vista-compartida'\)\.checked = false; cambiarVista\(\); \}\);/);
  assert.match(html, /Todavía no hay llamativos para \$\{tienda\}/);
  // Nada de esto va a localStorage.
  for (const memoria of html.matchAll(/localStorage\.\w+\([^)]*\)/g)) assert.ok(!/vista-compartida|llamativo/.test(memoria[0]), memoria[0]);
});

/* ---------- Frase de venta (#987) ---------- */

/** El modelo simulado (API de mensajes de Anthropic): `salida` es lo que devuelve en `descripcion`, o 'falla'. Cuenta y guarda las llamadas. */
function conModeloDeFrases(t: Tiendas, salida: string | 'falla', alResponder?: () => void) {
  (t.env as unknown as Record<string, string>).ANTHROPIC_API_KEY = 'prueba';
  const visto = { llamadas: 0, cuerpos: [] as any[] };
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    visto.llamadas++; visto.cuerpos.push(JSON.parse(String(init.body)));
    alResponder?.();
    if (salida === 'falla') return new Response('{"error":{"type":"api_error","message":"x"}}', { status: 500 });
    return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify({ descripcion: salida }) }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { visto, restaurar: () => { globalThis.fetch = original; } };
}
const frase = (db: DatabaseSync, id: unknown) => (db.prepare('select descripcion_venta as d from productos where id = ?').get(id as string) as { d: string }).d;
const pedirFrase = (t: Tiendas, id: unknown) => t.pedir('/api/vender/descripcion', { id });

test('#987 la columna existe en una base vacía con todas las migraciones y /api/vender la entrega', async (t) => {
  const m = tienda(); t.after(() => m.db.close());
  const p = pieza(m.db);
  assert.ok((m.db.prepare('pragma table_info(productos)').all() as { name: string }[]).some((c) => c.name === 'descripcion_venta'));
  assert.equal(frase(m.db, p.id), '');
  assert.equal((await m.pedir(`/api/vender?q=${p.codigo}`)).cuerpo.piezas[0].descripcion_venta, '');
  m.db.prepare('update productos set descripcion_venta = ? where id = ?').run('Blusa fresca para el calor', p.id);
  assert.equal((await m.pedir(`/api/vender?q=${p.codigo}`)).cuerpo.piezas[0].descripcion_venta, 'Blusa fresca para el calor');
  assert.equal((await m.pedir('/api/vender')).cuerpo.piezas.find((x: any) => x.id === p.id).descripcion_venta, 'Blusa fresca para el calor');
});

test('#987 la primera petición llama al modelo una vez y guarda; la segunda devuelve lo mismo sin llamarlo', async (t) => {
  const m = tienda(); t.after(() => m.db.close());
  const p = pieza(m.db, { nombre: 'Peluche oso', categoria: 'juguetes' });
  const modelo = conModeloDeFrases(m, 'Lindo peluche para abrazar'); t.after(modelo.restaurar);
  await m.env.FOTOS.put(p.foto_key as string, new Uint8Array([1, 2, 3]));
  const antes = m.db.prepare('select actualizado_en, modificado_por from productos where id = ?').get(p.id as string);
  const r1 = await pedirFrase(m, p.id);
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.cuerpo, { descripcion: 'Lindo peluche para abrazar' });
  assert.equal(modelo.visto.llamadas, 1);
  // La foto viaja como imagen y el texto lleva nombre y categoría; la instrucción prohíbe marca, emojis y promesas.
  const cuerpo = modelo.visto.cuerpos[0];
  assert.equal(cuerpo.messages[0].content[0].type, 'image');
  assert.match(cuerpo.messages[0].content[1].text, /Peluche oso/);
  assert.match(cuerpo.system, /UNA frase de 4 a 10 palabras/);
  assert.match(cuerpo.system, /Sin la marca del fabricante/);
  assert.equal(frase(m.db, p.id), 'Lindo peluche para abrazar');
  // No es una edición de inventario: ni actualizado_en, ni modificado_por, ni bitácora de productos.
  assert.deepEqual(m.db.prepare('select actualizado_en, modificado_por from productos where id = ?').get(p.id as string), antes);
  assert.equal((m.db.prepare('select count(*) as n from productos_cambios where producto_id = ?').get(p.id as string) as { n: number }).n, 0);
  assert.deepEqual((await pedirFrase(m, p.id)).cuerpo, { descripcion: 'Lindo peluche para abrazar' });
  assert.equal(modelo.visto.llamadas, 1, 'la segunda vez no llama al modelo');
});

test('#987 sin foto en R2 el modelo recibe solo texto', async (t) => {
  const m = tienda(); t.after(() => m.db.close());
  const p = pieza(m.db);   // foto_key escrita, pero el objeto no está en R2
  const modelo = conModeloDeFrases(m, 'Blusa ligera para el diario'); t.after(modelo.restaurar);
  assert.equal((await pedirFrase(m, p.id)).cuerpo.descripcion, 'Blusa ligera para el diario');
  assert.deepEqual(modelo.visto.cuerpos[0].messages[0].content.map((c: any) => c.type), ['text']);
});

test('#987 modelo caído o sin llave: 200 con descripción vacía, la fila sigue vacía y el aviso no lleva la llave', async (t) => {
  const m = tienda(); t.after(() => m.db.close());
  const p = pieza(m.db);
  const errores: string[] = [];
  const consola = console.error; console.error = (...a: unknown[]) => { errores.push(a.join(' ')); }; t.after(() => { console.error = consola; });
  const modelo = conModeloDeFrases(m, 'falla'); t.after(modelo.restaurar);
  const caido = await pedirFrase(m, p.id);
  assert.equal(caido.status, 200);
  assert.deepEqual(caido.cuerpo, { descripcion: '' });
  assert.equal(frase(m.db, p.id), '');
  assert.ok(errores.some((e) => e.includes('frase de venta fallida')), errores.join('\n'));
  // Sin llave: el SDK igual intenta y la API contesta 401; da lo mismo que un modelo caído.
  delete (m.env as unknown as Record<string, string>).ANTHROPIC_API_KEY;
  assert.deepEqual((await pedirFrase(m, p.id)).cuerpo, { descripcion: '' });
  assert.equal(frase(m.db, p.id), '');
  assert.ok(!errores.join('\n').includes('x-api-key'));
});

test('#987 la respuesta se limpia: una línea, sin comillas, sin punto final y sin emojis; vacía o de más de 80 no se guarda', async () => {
  assert.equal(limpiarFrase('"Lindo peluche para abrazar."'), 'Lindo peluche para abrazar');
  assert.equal(limpiarFrase('Adorno de piedra 🪨 para tu mesa ✨'), 'Adorno de piedra para tu mesa');
  assert.equal(limpiarFrase('Lindo peluche\npara abrazar.\n'), 'Lindo peluche para abrazar');
  assert.equal(limpiarFrase('  “Taza 3D”  '), 'Taza 3D');
  assert.equal(limpiarFrase('Juego de mesa… '), 'Juego de mesa');
  for (const vacia of ['', '   ', null, undefined, '🔥🔥', '""']) assert.equal(limpiarFrase(vacia), '', String(vacia));
  assert.equal(limpiarFrase('a'.repeat(81)), '');
  assert.equal(limpiarFrase('a'.repeat(80)), 'a'.repeat(80));
  // De punta a punta: lo sucio se limpia al guardar; lo inservible responde '' y no guarda nada.
  const casos: Array<[string, string]> = [['"Lindo peluche para abrazar."', 'Lindo peluche para abrazar'], ['Adorno 🪨 de piedra\npara tu mesa.', 'Adorno de piedra para tu mesa'],
    ['', ''], ['   ', ''], ['🔥', ''], ['x'.repeat(81), '']];
  const consola = console.error; console.error = () => {};
  for (const [bruta, esperada] of casos) {
    const m = tienda();
    const p = pieza(m.db);
    const modelo = conModeloDeFrases(m, bruta);
    try {
      const r = await pedirFrase(m, p.id);
      assert.equal(r.status, 200);
      assert.equal(r.cuerpo.descripcion, esperada, JSON.stringify(bruta));
      assert.equal(frase(m.db, p.id), esperada, JSON.stringify(bruta));
    } finally { console.error = consola; modelo.restaurar(); m.db.close(); }
    console.error = () => {};
  }
  console.error = consola;
});

test('#987 pieza no vendible, de otro propietario, inexistente o id inválido: sin llamada al modelo', async (t) => {
  const m = tienda(); t.after(() => m.db.close());
  const modelo = conModeloDeFrases(m, 'Lindo peluche para abrazar'); t.after(modelo.restaurar);
  const noVendibles = [{ propietario: 'fep' }, { stock: 0 }, { precio: 0 }, { foto_key: '' }, { estado_analisis: 'pendiente' }, { destino: 'banda_r19' }, { sin_inventario: 1 }]
    .map((cambios) => pieza(m.db, cambios));
  for (const p of noVendibles) {
    assert.equal((await pedirFrase(m, p.id)).status, 404, JSON.stringify(p));
    assert.equal(frase(m.db, p.id), '');
  }
  assert.equal((await pedirFrase(m, crypto.randomUUID())).status, 404);
  for (const id of ['no-es-uuid', 123, null, undefined, '']) assert.equal((await pedirFrase(m, id)).status, 400, String(id));
  assert.equal((await m.pedir('/api/vender/descripcion', 'no es un objeto')).status, 400);
  assert.equal(modelo.visto.llamadas, 0);
});

test('#987 el personal y la revendedora pueden pedirla; GET es 405; una cuenta sin permiso de caja, 403', async (t) => {
  const m = tienda(); t.after(() => m.db.close());
  const p = pieza(m.db);
  const modelo = conModeloDeFrases(m, 'Blusa ligera para el diario'); t.after(modelo.restaurar);
  assert.equal((await m.pedir('/api/vender/descripcion')).status, 405);   // GET
  assert.equal((await m.pedir('/api/vender/descripcion', {}, 'PUT')).status, 405);
  assert.equal(modelo.visto.llamadas, 0);
  comoRevendedora(m);
  assert.deepEqual((await pedirFrase(m, p.id)).cuerpo, { descripcion: 'Blusa ligera para el diario' });
  const q = pieza(m.db);
  (m.env as unknown as Record<string, string>).DEV_USUARIO = DUENO;
  assert.deepEqual((await pedirFrase(m, q.id)).cuerpo, { descripcion: 'Blusa ligera para el diario' });
  usuario(m.db, 'foto@prueba.mx', 'capturista');
  (m.env as unknown as Record<string, string>).DEV_USUARIO = 'foto@prueba.mx';
  const r = pieza(m.db);
  assert.equal((await pedirFrase(m, r.id)).status, 403);
  assert.equal(frase(m.db, r.id), '');
  assert.equal(modelo.visto.llamadas, 2);
});

test('#987 carrera: si otra petición guardó mientras el modelo contestaba, se devuelve la frase ya guardada', async (t) => {
  const m = tienda(); t.after(() => m.db.close());
  const p = pieza(m.db);
  const modelo = conModeloDeFrases(m, 'Frase de la segunda petición', () =>
    m.db.prepare("update productos set descripcion_venta = 'Frase de la primera petición' where id = ?").run(p.id as string));
  t.after(modelo.restaurar);
  assert.deepEqual((await pedirFrase(m, p.id)).cuerpo, { descripcion: 'Frase de la primera petición' });
  assert.equal(frase(m.db, p.id), 'Frase de la primera petición');
});

test('#987 textoWhatsApp: con descripcion_venta usa la frase (una y varias piezas); sin ella, el nombre', () => {
  const base = { codigo: 'ED-001234', nombre: 'Peluche oso 30 cm', marca: 'Marca', talla: null, precio: 12000, precio_lista: 30000 };
  assert.equal(textoWhatsApp([{ ...base, descripcion_venta: ' Lindo peluche\n para abrazar ' }]), 'Lindo peluche para abrazar 🔥🔥🔥\n$120 (antes $300)\nED-001234');
  assert.equal(textoWhatsApp([{ ...base, descripcion_venta: '' }]), 'Peluche oso 30 cm 🔥🔥🔥\n$120 (antes $300)\nED-001234');
  assert.equal(textoWhatsApp([{ ...base }]), textoWhatsApp([{ ...base, descripcion_venta: '   ' }]));
  assert.equal(textoWhatsApp([{ ...base, descripcion_venta: 'Lindo peluche para abrazar' }, { ...base, codigo: 'ED-001235', talla: 'M', descripcion_venta: '' }]),
    'ED-001234 · Lindo peluche para abrazar · $120\nED-001235 · Peluche oso 30 cm · Talla M · $120');
});

test('#987 vender.html pide la frase en paralelo con la tarjeta, con plazo de 10 s y sin mostrar error', () => {
  const html = readFileSync('public/vender.html', 'utf8').replace(/\r\n/g, '\n');
  assert.match(html, /await Promise\.all\(\[crearTarjeta\(p\), ponerFrase\(p\)\]\)/);
  const funcion = html.match(/async function ponerFrase\(p\) \{[\s\S]*?\n\}\n/)![0];
  assert.match(funcion, /if \(p\.descripcion_venta\) return;/);
  assert.match(funcion, /api\('\/api\/vender\/descripcion', \{ method: 'POST'/);
  assert.match(funcion, /AbortSignal\.timeout\?\.\(10_000\)/);
  assert.match(funcion, /catch \{ \/\* el nombre basta \*\/ \}/);
  assert.ok(!/resultado\(|decir\(/.test(funcion), 'un fallo no muestra aviso');
});

/* ---------- #1161: arreglos de la auditoría (vender) ---------- */

const TRES = [{ clave: 'soledad', nombre: 'Soledad' }, { clave: 'salk', nombre: 'Avenida Salk' }, { clave: 'romero', nombre: 'Coronel Romero' }];

test('#1161 VEN-01: la tienda donde se recoge por omisión es donde ya está la pieza; repartida, la propia o Soledad', () => {
  assert.equal(tiendaSugerida([['Avenida Salk']], TRES, ''), 'salk', 'solo en Salk: Salk, aunque la cuenta no tenga tienda');
  assert.equal(tiendaSugerida([['Avenida Salk']], TRES, 'romero'), 'salk', 'la tienda de la cuenta no gana a donde está la pieza');
  assert.equal(tiendaSugerida([['Soledad', 'Avenida Salk']], TRES, 'salk'), 'salk', 'en varias: la propia si la tiene');
  assert.equal(tiendaSugerida([['Soledad', 'Avenida Salk']], TRES, 'romero'), 'soledad', 'en varias sin la propia: la primera (Soledad)');
  assert.equal(tiendaSugerida([['Soledad'], ['Avenida Salk']], TRES, 'romero'), 'romero', 'repartidas: la propia');
  assert.equal(tiendaSugerida([['Soledad'], ['Avenida Salk']], TRES, ''), 'soledad', 'repartidas y sin propia: Soledad');
  assert.equal(tiendaSugerida([undefined], TRES, 'otra'), 'soledad', 'sin datos de la pieza ni tienda válida: Soledad');
  assert.equal(tiendaSugerida([['Avenida Salk']], [], ''), '', 'sin lista de tiendas no se elige nada');
  assert.equal(notaRecoge([['Avenida Salk']], 'Avenida Salk'), 'La pieza ya está en Avenida Salk.');
  assert.equal(notaRecoge([['Avenida Salk']], 'Soledad'), 'La pieza está en Avenida Salk: llega a Soledad en 24 horas desde la compra y se avisa.');
  assert.equal(notaRecoge([undefined], 'Soledad'), '');
});

test('#1161 VEN-01: «Ya la vendí» parte de la tienda donde está la pieza y lo dice en el diálogo', () => {
  const html = readFileSync('public/vender.html', 'utf8');
  assert.match(html, /<select id="vendida-recoge"><\/select>/, 'sin lista de tiendas escrita a mano: la llena /api/yo');
  assert.match(html, /tiendaSugerida\(\[p\.tiendas\], tiendasRecoge, tiendaCuenta\)/);
  assert.match(html, /abrirVendida\(\{ id: i\.producto_id, codigo: i\.codigo, nombre: i\.nombre, precio: i\.precio, tiendas: i\.tiendas \}, i\)/);
});

test('#1161 VEN-02: el aviso al cliente dice el envío y el total, o la tienda donde la recoge', () => {
  const vence = '2025-10-30T20:00:00Z';
  const pieza = { nombre: 'Blusa de algodón', codigo: 'ED-002335', precio: 20000 };
  assert.match(textoAvisoCliente(pieza, 'Ana', vence, { entrega: 'envio', envio: 9900 }), /por \$200 \+ envío \$99 = \$299\. La tengo apartada/);
  assert.match(textoAvisoCliente({ ...pieza, precio: 120000 }, 'Ana', vence, { entrega: 'envio', envio: 0 }), /por \$1,200, con envío gratis\. /);
  assert.match(textoAvisoCliente(pieza, 'Ana', vence, { entrega: 'tienda', recogeEn: 'Avenida Salk' }), /por \$200\. La recoges en Avenida Salk\. La tengo/);
  assert.equal(textoAvisoCliente(pieza, 'Ana', vence, {}), textoAvisoCliente(pieza, 'Ana', vence), 'sin datos, el texto de siempre');
  const html = readFileSync('public/vender.html', 'utf8');
  assert.match(html, /recogeEn: pedido\.recoge_en_nombre/);
  assert.match(html, /recogeEn: p\.recoge_en_nombre/);
});

test('#1161 VEN-03: «Otra persona también la quiere» solo con anotaciones ajenas', () => {
  const yo = 'rev@prueba.mx';
  assert.equal(otraLaQuiere([], yo), false);
  assert.equal(otraLaQuiere([{ vendedora: yo }], yo), false, 'solo la suya');
  assert.equal(otraLaQuiere([{ vendedora: '' }], yo), true, 'ajena (llega anonimizada)');
  assert.equal(otraLaQuiere([{ vendedora: yo }, { vendedora: '' }], yo), true, 'mixta');
  assert.match(readFileSync('public/vender.html', 'utf8'), /if \(otraLaQuiere\(p\.cola, correo\)\) marcar/);
});

test('#1161 VEN-03 (API): la revendedora recibe su anotación con su correo y las ajenas sin él', async (t) => {
  const tt = tienda(); t.after(() => tt.db.close());
  const p = pieza(tt.db);
  usuario(tt.db, 'marta@prueba.mx', 'cajero');
  tt.env.DEV_USUARIO = 'marta@prueba.mx';
  assert.equal((await tt.pedir('/api/interesados', registro(p.id, { cliente: 'Luis' }))).status, 201);
  comoRevendedora(tt);
  assert.equal((await tt.pedir('/api/interesados', registro(p.id))).status, 201);
  const cola = (await tt.pedir('/api/vender')).cuerpo.piezas[0].cola;
  assert.equal(otraLaQuiere(cola, 'rev@prueba.mx'), true);
  assert.equal(otraLaQuiere(cola.filter((i: any) => i.vendedora === 'rev@prueba.mx'), 'rev@prueba.mx'), false);
});

test('#1161 VEN-12: cada interesado dice en qué tiendas está la pieza y se puede pedir solo lo de una tienda', async (t) => {
  const { db, env, pedir } = tienda(); t.after(() => db.close());
  usuario(db, 'marta@prueba.mx', 'cajero');
  env.DEV_USUARIO = 'marta@prueba.mx';
  const enSoledad = pieza(db);
  const enSalk = pieza(db, { stock: 0 }); enSucursal(db, enSalk.id, 'salk', 1);
  for (const p of [enSoledad, enSalk]) assert.equal((await pedir('/api/interesados', registro(p.id))).status, 201);
  const todos = (await pedir('/api/interesados')).cuerpo.interesados;
  assert.deepEqual(todos.map((i: any) => [i.producto_id, i.tiendas]), [[enSoledad.id, ['Soledad']], [enSalk.id, ['Avenida Salk']]]);
  assert.ok(!('sucursales' in todos[0]) && !('en_soledad' in todos[0]), 'solo nombres, nunca cuántas hay');
  assert.deepEqual((await pedir('/api/interesados?tienda=salk')).cuerpo.interesados.map((i: any) => i.producto_id), [enSalk.id]);
  assert.deepEqual((await pedir('/api/interesados?tienda=soledad')).cuerpo.interesados.map((i: any) => i.producto_id), [enSoledad.id]);
  assert.equal((await pedir('/api/interesados?tienda=otra')).status, 400);
});

test('T3-08 (#1161): «Lo nuevo» de una sucursal va por la llegada (0 → unidades); vender no la sube y sin la migración 121 sigue como antes', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  const dia = (n: number) => new Date(Date.parse('2026-11-01T12:00:00.000Z') + 86_400_000 * n).toISOString();
  const vieja = pieza(db, { stock: 0 }); enSucursal(db, vieja.id, 'salk', 3, dia(1));
  const nueva = pieza(db, { stock: 0 }); enSucursal(db, nueva.id, 'salk', 1, dia(2));
  const orden = async () => ids(await pedir('/api/vender?tienda=salk'));
  assert.deepEqual(await orden(), [nueva.id, vieja.id]);
  // Se vende una unidad de la vieja después: actualizado_en sube, la llegada no.
  db.prepare("update existencia_tienda set unidades = unidades - 1, actualizado_en = ? where producto_id = ? and tienda = 'salk'").run(dia(3), vieja.id);
  assert.deepEqual(await orden(), [nueva.id, vieja.id]);
  // Se agota y vuelve a llegar (bulto o traspaso): ahora sí es lo último en llegar.
  db.prepare("update existencia_tienda set unidades = 0, actualizado_en = ? where producto_id = ? and tienda = 'salk'").run(dia(4), vieja.id);
  db.prepare("update existencia_tienda set unidades = 2, actualizado_en = ? where producto_id = ? and tienda = 'salk'").run(dia(5), vieja.id);
  assert.deepEqual(await orden(), [vieja.id, nueva.id]);
  assert.equal((db.prepare("select llegada_en from existencia_tienda where producto_id = ? and tienda = 'salk'").get(nueva.id) as { llegada_en: string }).llegada_en, dia(2));
});

test('T3-08 (#1161): sin la migración 121 «Lo nuevo» de una sucursal ordena por actualizado_en, como antes', async (t) => {
  const { db, pedir } = tienda(); t.after(() => db.close());
  db.exec('drop trigger existencia_tienda_llega_insert; drop trigger existencia_tienda_llega_update; drop index existencia_tienda_llegada; alter table existencia_tienda drop column llegada_en');
  const dia = (n: number) => new Date(Date.parse('2026-11-01T12:00:00.000Z') + 86_400_000 * n).toISOString();
  const a = pieza(db, { stock: 0 }); enSucursal(db, a.id, 'salk', 3, dia(1));
  const b = pieza(db, { stock: 0 }); enSucursal(db, b.id, 'salk', 1, dia(2));
  assert.deepEqual(ids(await pedir('/api/vender?tienda=salk')), [b.id, a.id]);
  db.prepare("update existencia_tienda set unidades = unidades - 1, actualizado_en = ? where producto_id = ? and tienda = 'salk'").run(dia(3), a.id);
  assert.deepEqual(ids(await pedir('/api/vender?tienda=salk')), [a.id, b.id]);
});

test('#1261: con datos de pago y folio, el mensaje dice dónde pagar y con qué concepto; sin ellos queda igual', () => {
  const pieza = { nombre: 'Blusa', codigo: 'ED-1', precio: 20000 };
  const vence = '2026-12-30T20:00:00.000Z';
  const antes = textoAvisoCliente(pieza, 'Ana', vence);
  const con = textoAvisoCliente(pieza, 'Ana', vence, { folio: 12, datosPago: ' Banco de prueba\nCLABE 000000000000000000\nTitular de prueba ' });
  assert.equal(con, antes.replace('Para pagar, escríbeme y te paso los datos de la tienda.',
    'Para pagar, transfiere con el concepto P-12 a:\nBanco de prueba\nCLABE 000000000000000000\nTitular de prueba\nCuando pagues, mándame tu comprobante.'));
  for (const datos of [{ folio: 12 }, { folio: 12, datosPago: null }, { folio: 12, datosPago: '  ' }, { datosPago: 'Banco de prueba' }])
    assert.equal(textoAvisoCliente(pieza, 'Ana', vence, datos), antes);
});
