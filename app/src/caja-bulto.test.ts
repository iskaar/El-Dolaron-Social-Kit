// node --test src/caja-bulto.test.ts
// Issue #1082: en la caja, una pieza con existencia 0 que el servidor dice que viene en un bulto sellado hacia esta tienda entra sola al ticket (con red).
// Trozos reales de public/caja.html en un contexto simulado (como caja-catalogo-reintento.test.ts).
import test from 'node:test';
import { folioDeCajaQr } from '../public/venta.js';   // #1134: agregarCodigo lo usa
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { PUERTA } from './prueba-caja.ts';
import { agregarYMarcar, leerMultiplicador, avisoExistencia, avisoDondeHay, puedeVenderEnMano, esGenerico, MOTIVOS_EN_MANO, SIN_RED_EN_MANO } from '../public/venta.js';
import { codigoDeDigitos } from '../public/code128.js';

const fuente = readFileSync('public/caja.html', 'utf8').replace(/\r\n/g, '\n');
const entre = (desde: string, hasta: string) => {
  const i = fuente.indexOf(desde);
  assert.ok(i >= 0, `no está: ${desde}`);
  const j = fuente.indexOf(hasta, i + desde.length);
  assert.ok(j > i, `no está: ${hasta}`);
  return fuente.slice(i, j);
};
const pieza = (codigo: string, stock: number) => ({ codigo, nombre: `Pieza ${codigo}`, precio: 5000, stock, id: `id-${codigo}`, sin_inventario: 0 });
const cola = () => new Promise((r) => setImmediate(r));
const elemento = () => { const e: any = { hidden: false, hijos: [] as any[], textContent: '', style: {}, value: '', addEventListener() {}, replaceChildren(...h: any[]) { e.hijos = h; }, focus() {} }; return e; };

function montar(piezas: any[], { existencia = null as any, enLinea = true } = {}) {
  const els = new Map<string, any>();
  const $ = (id: string) => { if (!els.has(id)) els.set(id, elemento()); return els.get(id); };
  const catalogo = new Map(piezas.map((p) => [p.codigo, p]));
  const sonidos: string[] = [];
  const peticiones: string[] = [];
  let ocultadas = 0;
  const contexto: Record<string, unknown> = {
    $, cerrarPaneles() {}, catalogo, agregarYMarcar, leerMultiplicador, codigoDeDigitos, folioDeCajaQr, avisoExistencia, avisoDondeHay, puedeVenderEnMano, esGenerico, MOTIVOS_EN_MANO, SIN_RED_EN_MANO, Map, Date, Math, ...PUERTA,
    fetch: (url: string) => { peticiones.push(url); return Promise.resolve({ ok: true, json: async () => existencia }); },
    precioHoy: (p: any) => p.precio, navigator: { onLine: enLinea }, cargarPedido() {}, buscarSocio() {}, cargarCatalogo: () => new Promise(() => {}), pintar() {},
    sonar: (t: string) => sonidos.push(t), TONO_RECHAZO: 'rechazo', TONO_PIEZA: 'pieza', ofrecerEnMano() {}, ocultarEnMano: () => { ocultadas += 1; },
  };
  const rutina = runInNewContext(`let cobrando = false, idVenta = null, lineas = [], cobroIncierto = null;
    ${entre('/** Con el folio en duda el ticket no se toca', '// Pedido por WhatsApp cargado')}
    ${entre('function buscarPieza(', '/* ---------- busqueda a mano')}
    ${entre('/** Agrega con sonido', '// Sugerencia resaltada')}
    ({ agregarCodigo, escanear, lineas: () => lineas, cancelado: () => cambiarTicket(() => { lineas = []; }) })`, contexto);
  return { ...rutina, $, aviso: $('aviso'), catalogo, sonidos, peticiones, ocultadas: () => ocultadas };
}

const DEL_BULTO = { tiendas: [], bulto: { folio: 'BU-K7Q2M', destino: 'Avenida Salk', aqui: true }, apartada: null, del_bulto: { folio: 'BU-K7Q2M', unidades: 2 } };

test('con red: la pieza que viene en un bulto sellado hacia esta tienda entra sola al ticket, con su nota y sin ofrecer «La tengo en la mano»', async () => {
  const c = montar([pieza('ED-000001', 0)], { existencia: DEL_BULTO });
  assert.equal(c.escanear('ED-000001'), false, 'primero el rechazo de siempre, sin esperar a la red');
  await cola();
  assert.equal(JSON.stringify(c.lineas().map((l: any) => [l.codigo, l.cantidad, l.producto_id, l.en_mano ?? null, l.del_bulto])), JSON.stringify([['ED-000001', 1, 'id-ED-000001', null, { folio: 'BU-K7Q2M', unidades: 2 }]]));
  assert.equal(c.aviso.textContent, 'Pieza ED-000001 venía en el bulto BU-K7Q2M sin recibir: se cobra y entra a la tienda. Recibe el bulto en «Bultos».');
  assert.equal(c.aviso.style.color, '#5b6478');
  assert.deepEqual(c.sonidos, ['rechazo', 'pieza']);
  assert.equal(c.ocultadas() >= 2, true, 'la oferta de «La tengo en la mano» se quita');
});

test('un segundo escaneo del mismo código cuenta contra las unidades que dijo el servidor, sin volver a preguntar', async () => {
  const c = montar([pieza('ED-000001', 0)], { existencia: DEL_BULTO });
  c.escanear('ED-000001');
  await cola();
  assert.equal(c.escanear('ED-000001'), true);
  assert.equal(c.lineas()[0].cantidad, 2);
  assert.equal(c.peticiones.length, 1);
  assert.equal(c.escanear('ED-000001'), false, 'solo venían 2');
  assert.equal(c.lineas()[0].cantidad, 2);
  assert.match(c.aviso.textContent, /ya está en este ticket|solo hay/);
});

test('«3*» con solo 2 en el bulto: no entra y el aviso dice cuántas vienen; «2*» entra las dos', async () => {
  const tres = montar([pieza('ED-000001', 0)], { existencia: DEL_BULTO });
  tres.escanear('3*ED-000001');
  await cola();
  assert.equal(tres.lineas().length, 0);
  assert.equal(tres.aviso.textContent, 'Pieza ED-000001: del bulto BU-K7Q2M sin recibir solo vienen 2, no alcanzan para 3.');
  const dos = montar([pieza('ED-000001', 0)], { existencia: DEL_BULTO });
  dos.escanear('2*ED-000001');
  await cola();
  assert.equal(dos.lineas()[0].cantidad, 2);
});

test('sin red no cambia nada: no se pregunta, no entra y queda el mensaje de siempre; con existencia en la tienda tampoco se pregunta', async () => {
  const sin = montar([pieza('ED-000001', 0)], { existencia: DEL_BULTO, enLinea: false });
  assert.equal(sin.escanear('ED-000001'), false);
  await cola();
  assert.deepEqual([sin.lineas().length, sin.peticiones.length, sin.sonidos], [0, 0, ['rechazo']]);
  assert.match(sin.aviso.textContent, /ya se vendió, está apartada o no está en esta tienda/);
  const con = montar([pieza('ED-000001', 1)], { existencia: DEL_BULTO });
  assert.equal(con.escanear('ED-000001'), true);
  await cola();
  assert.deepEqual([con.lineas()[0].del_bulto, con.peticiones.length], [undefined, 0]);
});

test('sin del_bulto (bulto abierto, otra tienda o apartada) el aviso es el de siempre y nada entra', async () => {
  const c = montar([pieza('ED-000001', 0)], { existencia: { tiendas: [], bulto: { folio: 'BU-K7Q2M', destino: 'Avenida Salk', aqui: true }, apartada: null } });
  c.escanear('ED-000001');
  await cola();
  assert.equal(c.lineas().length, 0);
  assert.equal(c.aviso.textContent, 'Pieza ED-000001 viene en el bulto BU-K7Q2M. Recíbelo en «Bultos» y escanéala otra vez.');
  assert.deepEqual(c.sonidos, ['rechazo']);
});

test('si el ticket cambió o el aviso ya no es el de ese escaneo antes de que llegue la respuesta, no entra nada', async () => {
  const otroTicket = montar([pieza('ED-000001', 0)], { existencia: DEL_BULTO });
  otroTicket.escanear('ED-000001');
  otroTicket.cancelado();
  otroTicket.aviso.textContent = '';
  await cola();
  assert.deepEqual([otroTicket.lineas().length, otroTicket.sonidos], [0, ['rechazo']]);
  const otroAviso = montar([pieza('ED-000001', 0)], { existencia: DEL_BULTO });
  otroAviso.escanear('ED-000001');
  otroAviso.aviso.textContent = 'Otro aviso';
  await cola();
  assert.equal(otroAviso.lineas().length, 0);
});
