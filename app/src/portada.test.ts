// node --test src/portada.test.ts
// Portada, barra común y navegación de las pantallas de administración (#1161, ADM-05, 10, 12 y 17).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { permiso, puede, type Usuario, type Rol } from './cuentas.ts';
import { contarAvisos } from '../public/avisos-conteo.js';
import { armarBarra, veEnlace } from '../public/barra.js';

const usuario = (roles: Rol[]): Usuario => ({ correo: 'a@b.mx', nombre: 'A', roles, activo: true, caja: '', tienda: '', editar_inventario: false });
const portada = readFileSync('public/index.html', 'utf8');
const tarjetas = [...portada.matchAll(/<a class="tool" href="([^"]+)"[^>]*data-roles="([^"]*)"/g)].map((m) => ({ ruta: m[1].split('#')[0], roles: m[2].split(' ').filter(Boolean) as Rol[] }));

test('ADM-12: cada tarjeta de la portada la abre el rol al que se enseña, y las pantallas que solo se tecleaban ya tienen tarjeta', () => {
  for (const { ruta, roles } of tarjetas) {
    assert.equal(puede(usuario(['dueno']), permiso(ruta, 'GET')), true, `gerencia ${ruta}`);
    for (const rol of roles) assert.equal(puede(usuario([rol]), permiso(ruta, 'GET')), true, `${rol} ${ruta}`);
  }
  const rutas = new Set(tarjetas.map((t) => t.ruta));
  for (const ruta of ['/mensajes', '/contactos', '/conteo', '/ayuda', '/tablero', '/dinero', '/gastos', '/nomina']) assert.ok(rutas.has(ruta), ruta);
  assert.ok(!rutas.has('/pieza'), '«Buscar pieza» va directo a /inventario#buscar (el Worker redirigía)');
});

test('ADM-10: la tarjeta «Avisos» cuenta todo lo de /api/avisos, también en una sucursal sin ventas de ML', () => {
  const sucursal = { ventas_ml: [], transferencias: [], por_separar: [{}], por_mandar: [], por_llegar: [{}, {}], por_regresar: [],
    traspasos: [{ acciones: ['mandar'] }, { acciones: [] }, { acciones: ['llego'] }], recolecciones: [{}], whatsapp: 3, chat: 812 };
  assert.equal(contarAvisos(sucursal), 1 + 2 + 2 + 1 + 3, 'el id del chat no es un conteo; el traspaso sin acción no cuenta');
  assert.equal(contarAvisos({ ventas_ml: [{}, {}] }), 2, 'servidor viejo: solo ML');
  assert.equal(contarAvisos({ ventas_ml: [{}], preguntas_ml: [{}, {}] }), 3, '#566: también las preguntas de ML por contestar');
  assert.equal(contarAvisos({}), 0);
  assert.equal(contarAvisos(), 0);
  assert.match(portada, /import\('\/avisos-conteo\.js'\)/);
  assert.doesNotMatch(portada, /\.ventas_ml\.length/);
});

test('ADM-05: «Más» de la caja no lleva a la cola de revisión sin el rol y sí a Retos, Plano y Vender', () => {
  const caja = readFileSync('public/caja.html', 'utf8');
  const mas = caja.slice(caja.indexOf('<div class="flota" id="panel-mas"'), caja.indexOf('</div>', caja.indexOf('id="panel-mas"')));
  assert.match(mas, /<a href="\/admin" id="cola-revision" hidden>/);
  assert.match(caja, /\$\('cola-revision'\)\.hidden = !\['capturista', 'dueno'\]/);
  for (const ruta of ['/retos', '/plano', '/vender']) {
    assert.match(mas, new RegExp(`<a href="${ruta}">`), ruta);
    assert.equal(puede(usuario(['computadora']), permiso(ruta, 'GET')), true, `la computadora abre ${ruta}`);
  }
  // «Caja» en /retos y /plano solo para quien la abre.
  for (const p of ['retos', 'plano']) assert.match(readFileSync(`public/${p}.html`, 'utf8'), /<a href="\/caja" data-roles="cajero computadora">Caja<\/a>/, p);
});

test('ADM-17: la barra común lleva al menú (a la caja en la computadora), dice cuenta y tienda, y sin /api/yo solo pone «← Menú»', () => {
  const yo = (roles: Rol[], extra: Record<string, unknown> = {}) => ({ correo: 'x@prueba.mx', usuario: { activo: true, nombre: 'Ana', roles }, tienda_nombre: 'Avenida Salk', ...extra });
  assert.deepEqual(armarBarra(yo(['auxiliar'])), { menu: '/', menuTexto: '← Menú', nombre: 'Ana', tienda: 'Avenida Salk', salir: true, roles: ['auxiliar'] });
  const pc = armarBarra(yo(['computadora'], { cajero: { nombre: 'Rosa', es_dueno: false } }));
  assert.equal(pc.menu, '/caja');
  assert.equal(pc.nombre, 'Rosa', 'en la computadora, quien entró con su PIN');
  assert.equal(pc.salir, false, '#856: la computadora no cierra sesión sin gerencia');
  assert.equal(armarBarra(yo(['computadora'], { cajero: { nombre: 'G', es_dueno: true } })).salir, true);
  assert.deepEqual(armarBarra(null), { menu: '/', menuTexto: '← Menú', nombre: '', tienda: '', salir: false, roles: [] });
  assert.equal(veEnlace('cajero computadora', ['capturista']), false);
  assert.equal(veEnlace('cajero computadora', ['dueno']), true);
  assert.equal(veEnlace('cajero computadora', [], false), true, 'sin respuesta no se esconde nada');
  // Cada pantalla de administración la carga sin que una falla la tumbe; la caja no (queda fuera de esta entrega).
  for (const p of ['cuentas', 'gastos', 'nomina', 'cm', 'retos', 'plano']) {
    assert.match(readFileSync(`public/${p}.html`, 'utf8'), /import\('\/barra\.js'\)\.then\(\(m\) => m\.montarBarra\(\)\)\.catch\(\(\) => \{\}\)/, p);
  }
  assert.doesNotMatch(readFileSync('public/caja.html', 'utf8'), /barra\.js/);
  assert.doesNotMatch(readFileSync('public/sw-caja.js', 'utf8'), /barra\.js/);
});

test('ADM-11: en /gastos, con el filtro de tienda, el total y las categorías son solo de esa tienda', async () => {
  const { resumirGastos } = await import('../public/gastos-resumen.js');
  const gastos = [
    { tienda: 'salk', categoria: 'luz', importe: 1000 }, { tienda: 'salk', categoria: 'renta', importe: 5000 },
    { tienda: 'soledad', categoria: 'luz', importe: 700 }, { tienda: 'negocio', categoria: 'luz', importe: 300 }, { tienda: '', categoria: 'renta', importe: 11 },
  ];
  const salk = resumirGastos(gastos, 'salk');
  assert.equal(salk.total, 6000);
  assert.deepEqual(salk.por_categoria, [{ categoria: 'luz', importe: 1000 }, { categoria: 'renta', importe: 5000 }]);
  assert.equal(salk.gastos.length, 2);
  assert.equal(resumirGastos(gastos, '*').total, 7011, 'todas: lo mismo que el servidor');
  assert.equal(resumirGastos(gastos, '').total, 11);
  const html = readFileSync('public/gastos.html', 'utf8');
  assert.match(html, /const vista = resumirGastos\(gastosMes, filtro\);/);
  assert.doesNotMatch(html, /datos\.por_categoria/, 'el total ya no sale del resumen de todo el negocio');
});

test('#1161: ninguna tarjeta de la portada está repetida (dos ramas agregaron «Conteo de alto valor»)', () => {
  const enlaces = [...portada.matchAll(/<a class="tool" href="([^"]+)"/g)].map((m) => m[1]);
  const repetidas = enlaces.filter((e, i) => enlaces.indexOf(e) !== i);
  assert.deepEqual(repetidas, []);
});

test('#1161 «Del cajón» en /gastos y /nomina arranca con una caja de la tienda de la cuenta; gerencia y sin tienda como antes', async () => {
  const { cajaPorOmision } = await import('../public/gastos-resumen.js');
  const yo = (usuario: Record<string, unknown>, cajas: string[]) => ({ usuario: { activo: true, roles: ['auxiliar'], caja: '', tienda: '', ...usuario }, cajas });
  assert.equal(cajaPorOmision(yo({ tienda: 'salk' }, ['Salk 1', 'Salk 2'])), 'Salk 1', 'la primera de su tienda');
  assert.equal(cajaPorOmision(yo({ tienda: 'salk', roles: ['cajero'], caja: 'Salk 2' }, ['Salk 1', 'Salk 2'])), 'Salk 2', 'su caja asignada');
  assert.equal(cajaPorOmision(yo({ tienda: 'romero', caja: 'Caja 1' }, ['Romero 1', 'Romero 2'])), 'Romero 1', 'una caja asignada de otra tienda no vale');
  assert.equal(cajaPorOmision(yo({ tienda: '' }, ['Caja 1', 'Caja 2', 'Caja 3'])), '', 'sin tienda: como antes');
  assert.equal(cajaPorOmision(yo({ tienda: 'salk', roles: ['dueno'] }, ['Salk 1'])), '', 'gerencia: como antes');
  assert.equal(cajaPorOmision(null), '');
  const gastos = readFileSync('public/gastos.html', 'utf8'), nomina = readFileSync('public/nomina.html', 'utf8');
  // En /gastos la caja propia se pone antes de llenar la tienda con la de la caja.
  assert.ok(gastos.indexOf("if (propia) $('caja').value = propia;") > 0
    && gastos.indexOf("if (propia) $('caja').value = propia;") < gastos.indexOf("if ($('origen').value === 'caja') tiendaDeLaCaja();", gastos.indexOf('const propia')));
  assert.match(nomina, /if \(propia\) \$\('accion-form'\)\.elements\.caja\.value = propia;/);
});
