// node --test src/caja-whatsapp.test.ts
// #1137: en la caja, «Mandar código por WhatsApp» y «Validar» con el código real de caja.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { guiaVale } from '../public/venta.js';
import { PUERTA } from './prueba-caja.ts';

const fuente = readFileSync('public/caja.html', 'utf8').replace(/\r\n/g, '\n');
const entre = (desde: string, hasta: string) => {
  const i = fuente.indexOf(desde), j = fuente.indexOf(hasta, i + desde.length);
  assert.ok(i >= 0 && j > i, `no está ${desde}`);
  return fuente.slice(i, j);
};

const SOCIO = { id: 'c1', numero: 7, nombre: 'Ana', telefono: '4441234567', disponible: 50000, por_liberar: 0, regalo_disponible: 0 };

type Respuesta = { ok: boolean; cuerpo: Record<string, unknown> } | 'sin-red';
function montar({ configurado = true, socio = SOCIO as Record<string, unknown> | null, codigoSocio = '' } = {}) {
  const elementos = new Map<string, any>();
  const oyentes = new Map<string, (e?: any) => unknown>();
  const orden: string[] = [];
  const $ = (id: string) => {
    if (!elementos.has(id)) elementos.set(id, { id, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, style: {},
      focus() { orden.push(`foco:${id}`); }, select() { orden.push(`seleccion:${id}`); },
      addEventListener(tipo: string, f: (e?: any) => unknown) { oyentes.set(`${id}:${tipo}`, f); } });
    return elementos.get(id);
  };
  const peticiones: { ruta: string; cuerpo: any }[] = [];
  const respuestas: Respuesta[] = [];
  const contexto = {
    $, ...PUERTA, guiaVale, dolares: String, escapar: String, Promise, Date, Math, JSON, Object, pintar() {},
    preguntarDolarones() { orden.push('ventana-dolarones'); },
    fetch: async (ruta: string, init?: { body?: string }) => {
      peticiones.push({ ruta, cuerpo: init?.body ? JSON.parse(init.body) : null });
      const r = respuestas.shift() ?? 'sin-red';
      if (r === 'sin-red') throw new TypeError('sin red');
      return { ok: r.ok, json: async () => r.cuerpo };
    },
  };
  const caja = runInNewContext(`let socio = ${JSON.stringify(socio)}, valesCargados = [], busquedaSocio = 0, cobrando = false, valesPrueba = false,
    codigoSocio = ${JSON.stringify(codigoSocio)}, codigoLlegada = '', usarTodos = false, whatsappCodigo = ${configurado}, whatsappEnviado = null,
    idVenta = 'folio-1', lineas = [], cobroIncierto = null;
    const ticketEnDuda = () => false;
    ${entre('function cambiarTicket(', '// Pedido por WhatsApp cargado')}
    ${entre('function pintarSocio()', "$('buscar-socio').addEventListener")}
    ${entre('/* #1137: el cliente no puede entrar', "$('whatsapp-digitos').addEventListener")}
    ({ pintarSocio, validarWhatsapp, estado: () => ({ socio, codigoSocio, whatsappEnviado, idVenta }) })`, contexto);
  const tocar = (id: string) => oyentes.get(`${id}:click`)!();
  return { ...caja, $, orden, peticiones, respuestas, tocar };
}

test('#1137 el botón sale solo con WhatsApp configurado, socio buscado por teléfono o número y saldo', () => {
  const visible = (op: Parameters<typeof montar>[0]) => { const c = montar(op); c.pintarSocio(); return !c.$('whatsapp-codigo').hidden; };
  assert.equal(visible({}), true);
  assert.equal(visible({ configurado: false }), false);
  assert.equal(visible({ socio: null }), false);
  assert.equal(visible({ codigoSocio: 'DC-x' }), false, 'con el código de su cuenta ya puede gastar');
  assert.equal(visible({ socio: { ...SOCIO, vale: true } }), false);
  assert.equal(visible({ socio: { ...SOCIO, disponible: 0 } }), false);
  const c = montar();
  c.pintarSocio();
  assert.equal(c.$('whatsapp-entrada').hidden, true, 'la casilla de los 6 números sale después de mandar');
});

test('#1137 mandar pide el código para el socio del ticket y abre la casilla; validar lo deja como el código de su cuenta', async () => {
  const c = montar();
  c.pintarSocio();
  c.respuestas.push({ ok: true, cuerpo: { termina: '4567', expira_en: '2099-01-01T18:05:00Z', maximo: 50000 } });
  await c.tocar('mandar-whatsapp');
  assert.deepEqual(c.peticiones[0], { ruta: '/api/socios/whatsapp', cuerpo: { cliente_id: 'c1' } });
  assert.equal(c.estado().whatsappEnviado, 'c1');
  assert.equal(c.$('whatsapp-entrada').hidden, false);
  assert.equal(c.$('mandar-whatsapp').textContent, 'Mandar otro código');
  assert.match(c.$('whatsapp-estado').textContent, /termina en 4567/);
  assert.equal(c.estado().idVenta, 'folio-1', 'mandar el código no cambia el ticket');
  assert.deepEqual(c.orden, ['foco:whatsapp-digitos']);

  c.$('whatsapp-digitos').value = '12 34 56';
  c.respuestas.push({ ok: true, cuerpo: { ...SOCIO, maximo: 50000, expira_en: '2099-01-01T18:05:00Z', codigo: 'DW-123456', llegada_pendiente: false } });
  await c.validarWhatsapp();
  assert.deepEqual(c.peticiones[1], { ruta: '/api/socios/whatsapp/verificar', cuerpo: { cliente_id: 'c1', codigo: '123456' } });
  assert.equal(c.estado().codigoSocio, 'DW-123456');
  assert.equal(c.estado().socio.maximo, 50000);
  assert.equal(c.estado().whatsappEnviado, null);
  assert.equal(c.estado().idVenta, null, 'con autorización nueva es otra venta: se suelta el folio');
  assert.equal(c.$('whatsapp-codigo').hidden, true);
  assert.deepEqual(c.orden.slice(1), ['foco:codigo', 'ventana-dolarones']);
});

test('#1137 un código equivocado, un rechazo o sin red no autorizan nada y lo dicen en rojo', async () => {
  const c = montar();
  c.pintarSocio();
  c.respuestas.push({ ok: false, cuerpo: { error: 'Ya se mandaron 3 códigos a este socio en 15 minutos.' } });
  await c.tocar('mandar-whatsapp');
  assert.equal(c.estado().whatsappEnviado, null);
  assert.equal(c.$('whatsapp-entrada').hidden, true);
  assert.equal(c.$('whatsapp-estado').style.color, '#D72B32');

  c.respuestas.push({ ok: true, cuerpo: { termina: '4567', expira_en: '2099-01-01T18:05:00Z' } });
  await c.tocar('mandar-whatsapp');
  c.$('whatsapp-digitos').value = '123';
  await c.validarWhatsapp();
  assert.equal(c.peticiones.length, 2, 'menos de 6 números ni se mandan');
  assert.match(c.$('whatsapp-estado').textContent, /6 números/);

  c.$('whatsapp-digitos').value = '000000';
  c.respuestas.push({ ok: false, cuerpo: { error: 'Código equivocado. Quedan 4 intentos.' } });
  await c.validarWhatsapp();
  assert.equal(c.estado().codigoSocio, '');
  assert.equal(c.$('whatsapp-estado').textContent, 'Código equivocado. Quedan 4 intentos.');
  assert.ok(c.orden.includes('seleccion:whatsapp-digitos'));

  c.respuestas.push('sin-red');
  await c.validarWhatsapp();
  assert.equal(c.estado().codigoSocio, '');
  assert.match(c.$('whatsapp-estado').textContent, /Sin red/);
});

test('#1137 si cambian al socio mientras se manda, la respuesta no se aplica al nuevo', async () => {
  const c = montar();
  c.pintarSocio();
  c.respuestas.push({ ok: true, cuerpo: { termina: '4567', expira_en: '2099-01-01T18:05:00Z' } });
  const envio = c.tocar('mandar-whatsapp');
  // quitarSocio no está en el fragmento: basta con que el socio del ticket ya no sea el mismo.
  (c.estado().socio as any).id = 'otro';
  await envio;
  assert.equal(c.estado().whatsappEnviado, null);
});

test('#1137 la casilla de los 6 números se esconde de verdad: .socio-fila (display:flex) le gana a [hidden] sin su regla', () => {
  assert.match(fuente, /<div class="socio-fila" id="whatsapp-entrada" hidden>/);
  assert.match(fuente, /#whatsapp-entrada\[hidden\] \{ display:none; \}/);
});
