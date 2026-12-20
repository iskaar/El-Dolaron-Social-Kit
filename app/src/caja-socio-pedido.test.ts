// node --test src/caja-socio-pedido.test.ts
// #1009: al cargar P-N en la caja se busca al socio por el teléfono del pedido, sin avisos rojos si no existe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { agregarYMarcar, guiaVale, conflictoSocioVale, pedidoPideSocio } from '../public/venta.js';
import { PUERTA } from './prueba-caja.ts';

const fuente = readFileSync('public/caja.html', 'utf8').replace(/\r\n/g, '\n');
const entre = (desde: string, hasta: string) => fuente.slice(fuente.indexOf(desde), fuente.indexOf(hasta, fuente.indexOf(desde) + desde.length));

const DE_CAJA = { caja: 'Caja 1', vendedora: 'cajera@prueba.mx' };
const REVENDEDORA = { caja: '', vendedora: 'revende@prueba.mx' };
const DEL_PORTAL = { caja: '', vendedora: 'portal' };

test('#1009 pedidoPideSocio: solo con teléfono, ticket sin socio, sin vales y sin nada escrito; la revendedora queda fuera y el portal no', () => {
  const base = { socio: null, valesCargados: [] as unknown[], escrito: '' };
  const pide = (pedido: object, resto: object = {}) => pedidoPideSocio({ ...base, ...resto, pedido: { telefono: '4441234567', ...pedido } } as never);
  assert.equal(pide(DE_CAJA), true);
  assert.equal(pide(DEL_PORTAL), true, 'el portal es del socio: su teléfono es el del socio');
  assert.equal(pide(REVENDEDORA), false, 'el teléfono de un apartado de revendedora es de su cliente: gerencia decide');
  assert.equal(pide({}), false, 'sin `caja` no hay dato confiable');
  assert.equal(pide({ ...DE_CAJA, telefono: '' }), false, 'el saldo a favor de otra tienda llega sin teléfono');
  assert.equal(pide({ ...DE_CAJA, telefono: '44412' }), false);
  assert.equal(pide(DE_CAJA, { socio: { numero: 7 } }), false, 'no reemplaza a un socio');
  assert.equal(pide(DE_CAJA, { valesCargados: [{ codigo: 'DP-1' }] }), false, 'no reemplaza a un vale');
  assert.equal(pide(DE_CAJA, { escrito: '#9' }), false, 'no pisa lo que la cajera escribió');
});

function montar(pedido: object, socioRespuesta: { ok: boolean; cuerpo: object } | 'sin-red', inicial: { socio?: object; vales?: object[]; tienda?: string | null } = {}) {
  const elementos = new Map<string, any>();
  const $ = (id: string) => {
    if (!elementos.has(id)) elementos.set(id, { value: '', textContent: '', innerHTML: '', hidden: false, style: {}, focus() {} });
    return elementos.get(id);
  };
  const peticiones: string[] = [];
  const contexto = {
    $, ...PUERTA, agregarYMarcar, guiaVale, conflictoSocioVale, dolares: String, escapar: String, pesos: String, Promise, Date, Math, Number, JSON, Object,
    pintar() {}, preguntarDolarones() {}, catalogo: new Map(), codigoDeDigitos: () => null, confirmarReemplazo: async () => true,
    avisoRojo: (t: string) => { $('aviso').textContent = t; $('aviso').style.color = '#D72B32'; },
    fetch: async (ruta: string) => {
      peticiones.push(ruta);
      if (ruta.startsWith('/api/pedidos/')) return { ok: true, json: async () => ({ pedido }) };
      if (socioRespuesta === 'sin-red') throw new TypeError('sin red');
      return { ok: socioRespuesta.ok, json: async () => socioRespuesta.cuerpo };
    },
  };
  const caja = runInNewContext(`let socio = ${JSON.stringify(inicial.socio ?? null)}, valesCargados = ${JSON.stringify(inicial.vales ?? [])}, busquedaSocio = 0,
    cobrando = false, valesPrueba = false, codigoSocio = '', codigoLlegada = '', usarTodos = false, whatsappCodigo = false, whatsappEnviado = null, idVenta = null, lineas = [], pedidoCargado = null, cobroIncierto = null,
    tiendaCaja = ${JSON.stringify(inicial.tienda === undefined ? 'soledad' : inicial.tienda)};
    const ticketEnDuda = () => false;
    ${entre('function cambiarTicket(', '// Pedido por WhatsApp cargado')}
    ${entre('function pintarSocio()', "$('buscar-socio').addEventListener")}
    ${entre('async function cargarPedido(', '/** Quita el pedido')}
    ({ cargarPedido, estado: () => ({ socio, pedidoCargado, valesCargados, lineas }) })`, contexto);
  return { ...caja, $, peticiones };
}
const PEDIDO = { id: 'ped-1', folio: 17, cliente: 'Ana', telefono: '4441234567', estado: 'apartado', entrega: 'tienda', anticipo: 10000, saldo: 10000, envio: 0,
  saldo_vence_en: '2099-01-01T00:00:00Z', vence_en: '2099-01-01T00:00:00Z', liquidado_en: null, lineas: [{ codigo: 'ED-000001', nombre: 'Pieza', precio: 25000, cantidad: 1, producto_id: 'p1' }], ...DE_CAJA };
const SOCIO = { numero: 7, nombre: 'Ana', disponible: 500, maximo: 500, expira_en: '2099-01-01T00:00:00Z' };

test('#1009 cargar P-N de un cliente que es socio deja al socio en el ticket, buscado por el teléfono del pedido', async () => {
  const c = montar(PEDIDO, { ok: true, cuerpo: SOCIO });
  await c.cargarPedido(17);
  assert.deepEqual(c.peticiones, ['/api/pedidos/17', '/api/socios?q=4441234567']);
  assert.equal(c.estado().socio.numero, 7);
  assert.equal(c.estado().pedidoCargado.folio, 17);
  assert.equal(c.$('socio').value, '#7');
});

test('#1009 si el teléfono no es de ningún socio no hay aviso rojo: el campo queda vacío y el pedido sigue cargado', async () => {
  for (const respuesta of [{ ok: false, cuerpo: { error: 'No se encontró el socio.' } }, 'sin-red'] as const) {
    const c = montar(PEDIDO, respuesta);
    await c.cargarPedido(17);
    assert.equal(c.estado().socio, null);
    assert.equal(c.estado().pedidoCargado.folio, 17);
    assert.equal(c.$('socio').value, '');
    assert.equal(c.$('socio-info').textContent, '');
    assert.equal(c.$('aviso').style.color, '#1f7a4d', 'queda el aviso verde del pedido cargado');
  }
});

test('#1009 no busca con un socio o un vale ya puestos, en un apartado de revendedora ni en un pedido sin teléfono', async () => {
  const conSocio = montar(PEDIDO, { ok: true, cuerpo: { ...SOCIO, numero: 9 } }, { socio: { ...SOCIO } });
  await conSocio.cargarPedido(17);
  assert.deepEqual(conSocio.peticiones, ['/api/pedidos/17']);
  assert.equal(conSocio.estado().socio.numero, 7);
  const conVale = montar(PEDIDO, { ok: true, cuerpo: SOCIO }, { socio: { vale: true, disponible: 1000, maximo: 1000 }, vales: [{ codigo: 'DP-1' }] });
  await conVale.cargarPedido(17);
  assert.deepEqual(conVale.peticiones, ['/api/pedidos/17']);
  assert.equal(conVale.estado().valesCargados.length, 1);
  const revendedora = montar({ ...PEDIDO, ...REVENDEDORA }, { ok: true, cuerpo: SOCIO });
  await revendedora.cargarPedido(17);
  assert.deepEqual(revendedora.peticiones, ['/api/pedidos/17']);
  assert.equal(revendedora.estado().socio, null);
  const sinTelefono = montar({ ...PEDIDO, telefono: '' }, { ok: true, cuerpo: SOCIO });
  await sinTelefono.cargarPedido(17);
  assert.deepEqual(sinTelefono.peticiones, ['/api/pedidos/17']);
});

/* ---------- #1161 (CAJA-04): la tienda de recogida y las piezas que faltan se revisan al cargar, antes de cobrar en la terminal ---------- */

const LISTA = { codigo: 'ED-000001', nombre: 'Pieza', precio: 25000, cantidad: 1, producto_id: 'p1', tienda: 'soledad', tienda_nombre: 'Soledad', lista: true, en_camino: false, desde_nombre: null };

test('#1161 CAJA-04 un apartado que se recoge en otra tienda no se carga y dice dónde se recoge', async () => {
  const c = montar({ ...PEDIDO, recoge_en: 'romero', recoge_en_nombre: 'Romero', lineas: [{ ...LISTA, tienda: 'romero', tienda_nombre: 'Romero' }] }, 'sin-red', { tienda: 'salk' });
  await c.cargarPedido(17);
  assert.equal(c.estado().pedidoCargado, null);
  assert.equal(c.estado().lineas.length, 0);
  assert.match(c.$('aviso').textContent, /^El pedido P-17 se recoge en Romero\. Cóbralo en una caja de esa tienda\.$/);
  assert.equal(c.$('aviso').style.color, '#D72B32');
});

test('#1161 CAJA-04 un apartado con una pieza que todavía no llega no se carga y dice cuál y de dónde viene', async () => {
  const enCamino = { ...LISTA, nombre: 'Lámpara', codigo: 'ED-000002', lista: false, en_camino: true, desde_nombre: 'Salk' };
  const c = montar({ ...PEDIDO, recoge_en: 'soledad', recoge_en_nombre: 'Soledad', lista_para_entregar: false, lineas: [LISTA, enCamino] }, 'sin-red');
  await c.cargarPedido(17);
  assert.equal(c.estado().pedidoCargado, null);
  assert.equal(c.estado().lineas.length, 0);
  assert.match(c.$('aviso').textContent, /^Todavía falta Lámpara \(ED-000002\) del pedido P-17: viene de Salk y falta marcar «Ya llegó» en Avisos\.$/);
  const enOtra = montar({ ...PEDIDO, recoge_en: 'soledad', lineas: [{ ...LISTA, lista: false, tienda: 'romero', tienda_nombre: 'Romero' }, { ...LISTA, lista: false }] }, 'sin-red');
  await enOtra.cargarPedido(17);
  assert.match(enOtra.$('aviso').textContent, /: está en Romero\. Y 1 más\.$/);
});

test('#1161 CAJA-04 control: el apartado de esta tienda con todo listo se carga; sin saber la tienda de la caja, o un saldo a favor, lo decide el servidor como hoy', async () => {
  const listo = { ...PEDIDO, recoge_en: 'soledad', recoge_en_nombre: 'Soledad', lista_para_entregar: true, lineas: [LISTA] };
  const c = montar(listo, 'sin-red');
  await c.cargarPedido(17);
  assert.equal(c.estado().pedidoCargado.folio, 17);
  assert.equal(c.estado().lineas.length, 1);
  const sinTienda = montar({ ...listo, recoge_en: 'romero' }, 'sin-red', { tienda: null });
  await sinTienda.cargarPedido(17);
  assert.equal(sinTienda.estado().pedidoCargado.folio, 17);
  const saldo = montar({ ...listo, estado: 'cancelado', recoge_en: 'romero', lineas: [] }, 'sin-red', { tienda: 'salk' });
  await saldo.cargarPedido(17);
  assert.equal(saldo.estado().pedidoCargado.folio, 17, 'el saldo a favor se gasta en cualquier tienda');
});
