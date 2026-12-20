// node --test src/caja-mayoreo.test.ts
// Cajas de mayoreo, parte 2 (#1134): en la caja registradora, escanear el folio de una caja publicada la mete al ticket como UN renglón al
// precio fijo; su ticket no se mezcla con nada más y solo se cobra con red. Trozos reales de public/caja.html en un contexto simulado
// (como caja-bulto.test.ts) y el cobro real con el arnés de prueba-cobro.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { PUERTA } from './prueba-caja.ts';
import { montar as montarCobro, tick } from './prueba-cobro.ts';
import { agregarYMarcar, leerMultiplicador, avisoExistencia, avisoDondeHay, puedeVenderEnMano, esGenerico, MOTIVOS_EN_MANO, SIN_RED_EN_MANO, totales,
  hayCajaMayoreo, renglonDeCaja, folioDeCajaQr, CAJA_MAYOREO_SOLA, CAJA_MAYOREO_APARTE, SIN_RED_CAJA_MAYOREO, CAJA_MAYOREO_SIN_DOLARONES } from '../public/venta.js';
import { codigoDeDigitos } from '../public/code128.js';
import { MENSAJE_CAJA_SOLA } from './mayoreo.ts';

const fuente = readFileSync('public/caja.html', 'utf8').replace(/\r\n/g, '\n');
const entre = (desde: string, hasta: string) => {
  const i = fuente.indexOf(desde);
  assert.ok(i >= 0, `no está: ${desde}`);
  const j = fuente.indexOf(hasta, i + desde.length);
  assert.ok(j > i, `no está: ${hasta}`);
  return fuente.slice(i, j);
};
const FOLIO = 'BU-T382X';
const CAJA = { folio: FOLIO, tamano: 'mediana', nombre: 'Caja mediana', precio: 360_000, piezas: 60 };
const pieza = (codigo: string, stock = 1) => ({ codigo, nombre: `Pieza ${codigo}`, precio: 5000, stock, id: `id-${codigo}`, sin_inventario: 0 });
const cola = () => new Promise((r) => setImmediate(r));
const elemento = () => { const e: any = { hidden: false, hijos: [] as any[], textContent: '', style: {}, value: '', addEventListener() {}, replaceChildren(...h: any[]) { e.hijos = h; }, focus() {} }; return e; };

/** `respuesta`: lo que contesta GET /api/mayoreo/caja ({ status, cuerpo }), o 'falla' si no hay respuesta. */
function montar({ respuesta = { status: 200, cuerpo: CAJA } as { status: number; cuerpo: unknown } | 'falla', enLinea = true, piezas = [pieza('ED-000001')], pedido = null as unknown,
  socio = null as unknown, vales = [] as unknown[] } = {}) {
  const els = new Map<string, any>();
  const $ = (id: string) => { if (!els.has(id)) els.set(id, elemento()); return els.get(id); };
  const sonidos: string[] = [];
  const peticiones: string[] = [];
  const llamadas: string[] = [];
  const contexto: Record<string, unknown> = {
    $, cerrarPaneles() {}, catalogo: new Map(piezas.map((p) => [p.codigo, p])), agregarYMarcar, leerMultiplicador, codigoDeDigitos, folioDeCajaQr, avisoExistencia, avisoDondeHay, puedeVenderEnMano, esGenerico,
    MOTIVOS_EN_MANO, SIN_RED_EN_MANO, Map, Date, Math, encodeURIComponent, ...PUERTA,
    fetch: (url: string) => {
      peticiones.push(url);
      if (respuesta === 'falla') return Promise.reject(new Error('sin red'));
      return Promise.resolve({ ok: respuesta.status < 400, status: respuesta.status, json: async () => respuesta.cuerpo });
    },
    precioHoy: (p: any) => p.precio, pesos: (c: number) => `$${(c / 100).toLocaleString('en-US')}`, navigator: { onLine: enLinea }, pedidoCargado: pedido, socio, valesCargados: vales,
    cargarPedido: () => llamadas.push('pedido'), buscarSocio: () => llamadas.push('socio'), cargarCatalogo: () => new Promise(() => {}), pintar() {},
    sonar: (t: string) => sonidos.push(t), TONO_RECHAZO: 'rechazo', TONO_PIEZA: 'pieza', ofrecerEnMano() {}, ocultarEnMano() {},
  };
  const rutina = runInNewContext(`let cobrando = false, idVenta = null, lineas = [], cobroIncierto = null;
    ${entre('/** Con el folio en duda el ticket no se toca', '// Pedido por WhatsApp cargado')}
    ${entre('function buscarPieza(', '/* ---------- busqueda a mano')}
    ${entre('/** Agrega con sonido', '// Sugerencia resaltada')}
    ({ escanear, lineas: () => lineas, idVenta: () => idVenta, cancelado: () => cambiarTicket(() => { lineas = []; }) })`, contexto);
  return { ...rutina, $, aviso: $('aviso'), sonidos, peticiones, llamadas };
}
const resumen = (c: ReturnType<typeof montar>) => c.lineas().map((l: any) => [l.codigo, l.cantidad, l.precio, l.caja_mayoreo ?? null]);

test('venta.js: el renglón de una caja lleva su folio y su precio fijo, y el ticket sabe que lleva una caja', () => {
  const r = renglonDeCaja(CAJA);
  assert.deepEqual(r, { codigo: FOLIO, nombre: 'Caja mediana de mayoreo · 60 piezas', precio: 360_000, caja_mayoreo: FOLIO });
  assert.equal(hayCajaMayoreo([]), false);
  assert.equal(hayCajaMayoreo([{ codigo: 'ED-000001', cantidad: 1 }]), false);
  assert.equal(hayCajaMayoreo([{ ...r, cantidad: 1 }]), true);
  assert.equal(totales(agregarYMarcar([], r)).total, 360_000);
});

test('#1134 folioDeCajaQr: la URL del QR de la etiqueta da el folio; cualquier otra cosa, null', () => {
  for (const url of [`https://eldolaron.com/mayoreo?caja=${FOLIO}`, `http://eldolaron.com/mayoreo?caja=${FOLIO}`, `https://www.eldolaron.com/mayoreo/?caja=${FOLIO}`,
    `HTTPS://ELDOLARON.COM/MAYOREO?CAJA=${FOLIO}`, `https://eldolaron.com/mayoreo?caja=${FOLIO.toLowerCase()}`, `  eldolaron.com/mayoreo?caja=${FOLIO}  `,
    `https://eldolaron.com/mayoreo?utm_source=grupo&caja=${FOLIO}&x=1#caja`]) assert.equal(folioDeCajaQr(url), FOLIO, url);
  for (const otro of [FOLIO, '', null, undefined, 'https://eldolaron.com/', `https://eldolaron.com.mx/mayoreo?caja=${FOLIO}`, `https://otro.com/eldolaron.com/mayoreo?caja=${FOLIO}`,
    `https://dolarones.eldolaron.com/mayoreo?caja=${FOLIO}`, `https://eldolaron.com/catalogo?caja=${FOLIO}`, `https://eldolaron.com/mayoreo/x?caja=${FOLIO}`,
    'https://eldolaron.com/mayoreo?caja=BU-T382O', 'https://eldolaron.com/mayoreo?caja=BU-T382XX', 'https://eldolaron.com/mayoreo?caja=BUT382X',
    `https://eldolaron.com/mayoreo?xcaja=${FOLIO}`, `https://eldolaron.com/mayoreo#caja=${FOLIO}`]) assert.equal(folioDeCajaQr(otro), null, String(otro));
});

test('#1134 escanear el QR de la caja (el lector 2D lee la URL): entra igual que el folio, un solo renglón; otra URL sigue como hoy', async () => {
  const c = montar();
  assert.equal(c.escanear(`https://eldolaron.com/mayoreo?caja=${FOLIO}`), 'caja');
  await cola();
  assert.deepEqual(c.peticiones, [`/api/mayoreo/caja?folio=${FOLIO}`]);
  assert.deepEqual(resumen(c), [[FOLIO, 1, 360_000, FOLIO]]);
  assert.deepEqual(c.sonidos, ['pieza']);
  const otra = montar();
  assert.equal(otra.escanear(`https://eldolaron.com/catalogo?caja=${FOLIO}`), false);
  assert.deepEqual([otra.peticiones, otra.lineas().length, otra.sonidos], [[], 0, ['rechazo']]);
  assert.match(otra.aviso.textContent, /^Código no encontrado: /);
});

test('escanear la etiqueta de una caja publicada: entra un solo renglón al precio fijo, con su aviso y el sonido de pieza', async () => {
  const c = montar();
  assert.equal(c.escanear(FOLIO.toLowerCase()), 'caja', 'sale a preguntar: ni pieza ni rechazo todavía');
  assert.equal(c.aviso.textContent, `Buscando la caja ${FOLIO}…`);
  assert.deepEqual([c.sonidos, c.lineas().length], [[], 0]);
  await cola();
  assert.deepEqual(c.peticiones, [`/api/mayoreo/caja?folio=${FOLIO}`]);
  assert.deepEqual(resumen(c), [[FOLIO, 1, 360_000, FOLIO]]);
  assert.equal(c.lineas()[0].nombre, 'Caja mediana de mayoreo · 60 piezas');
  assert.equal(c.lineas()[0].producto_id, undefined, 'no es un producto: el servidor pone sus piezas');
  assert.equal(c.aviso.textContent, `Caja mediana ${FOLIO}: 60 piezas por $3,600. Entrégala cerrada, con su etiqueta.`);
  assert.equal(c.aviso.style.color, '#1f7a4d');
  assert.deepEqual(c.sonidos, ['pieza']);
});

test('un bulto a sucursal conserva su aviso de siempre; lo que el servidor rechaza se dice tal cual; sin respuesta no entra nada', async () => {
  const bulto = montar({ respuesta: { status: 409, cuerpo: { error: 'x', es_bulto: true } } });
  bulto.escanear(FOLIO);
  await cola();
  assert.equal(bulto.aviso.textContent, `${FOLIO} es un bulto, no una pieza. Recíbelo en «Bultos».`);
  assert.deepEqual([bulto.lineas().length, bulto.sonidos, bulto.aviso.style.color], [0, ['rechazo'], '#D72B32']);

  const sinPublicar = montar({ respuesta: { status: 409, cuerpo: { error: `La caja ${FOLIO} todavía no está publicada. Publícala en «Bultos» antes de cobrarla.` } } });
  sinPublicar.escanear(FOLIO);
  await cola();
  assert.match(sinPublicar.aviso.textContent, /todavía no está publicada/);
  assert.deepEqual([sinPublicar.lineas().length, sinPublicar.sonidos], [0, ['rechazo']]);

  const caida = montar({ respuesta: 'falla' });
  caida.escanear(FOLIO);
  await cola();
  assert.equal(caida.aviso.textContent, `Sin respuesta: no se pudo consultar la caja ${FOLIO}. Escanéala otra vez.`);
  assert.deepEqual([caida.lineas().length, caida.sonidos], [0, ['rechazo']]);

  const error500 = montar({ respuesta: { status: 500, cuerpo: {} } });
  error500.escanear(FOLIO);
  await cola();
  assert.equal(error500.aviso.textContent, `No se pudo consultar la caja ${FOLIO}. Escanéala otra vez.`);
  assert.equal(error500.lineas().length, 0);
});

test('sin red no se pregunta ni entra: una caja de mayoreo se cobra con conexión', async () => {
  const c = montar({ enLinea: false });
  assert.equal(c.escanear(FOLIO), false);
  await cola();
  assert.equal(c.aviso.textContent, `${SIN_RED_CAJA_MAYOREO} Si ${FOLIO} es un bulto de sucursal, se recibe en «Bultos».`);
  assert.deepEqual([c.peticiones.length, c.lineas().length, c.sonidos], [0, 0, ['rechazo']]);
});

test('la caja se cobra sola: con piezas o un pedido en el ticket no entra, y con ella en el ticket no entra nada más', async () => {
  const conPieza = montar();
  assert.equal(conPieza.escanear('ED-000001'), true);
  conPieza.escanear(FOLIO);
  await cola();
  assert.equal(conPieza.aviso.textContent, CAJA_MAYOREO_APARTE);
  assert.deepEqual([resumen(conPieza), conPieza.sonidos], [[['ED-000001', 1, 5000, null]], ['pieza', 'rechazo']]);

  const conPedido = montar({ pedido: { id: 'p', folio: 17, saldo: 5000 } });
  conPedido.escanear(FOLIO);
  await cola();
  assert.equal(conPedido.aviso.textContent, CAJA_MAYOREO_APARTE);
  assert.equal(conPedido.lineas().length, 0);

  const c = montar();
  c.escanear(FOLIO);
  await cola();
  for (const leido of ['ED-000001', '1', 'P-17', 'NO-EXISTE']) {
    assert.equal(c.escanear(leido), false, leido);
    assert.equal(c.aviso.textContent, CAJA_MAYOREO_SOLA, leido);
  }
  assert.deepEqual(resumen(c), [[FOLIO, 1, 360_000, FOLIO]]);
  assert.deepEqual(c.llamadas, [], 'el pedido no se carga');
  // El socio sí: sus Dolarones siguen las reglas de cualquier venta.
  assert.equal(c.escanear('DC-ABC123'), 'socio');
  assert.deepEqual(c.llamadas, ['socio']);
  // Otra caja distinta sí entra al mismo ticket; la misma, no.
  assert.equal(c.escanear(FOLIO), false);
  assert.equal(c.aviso.textContent, `La caja ${FOLIO} ya está en este ticket.`);
  assert.equal(c.peticiones.length, 1, 'la repetida ni se pregunta');
});

test('dos cajas distintas caben en un ticket; «2*» no cobra una caja dos veces', async () => {
  const cajas: Record<string, unknown> = { 'BU-T382X': CAJA, 'BU-QX2FY': { folio: 'BU-QX2FY', tamano: 'chica', nombre: 'Caja chica', precio: 195_000, piezas: 30 } };
  const dos = montar({ respuesta: { status: 200, get cuerpo() { return cajas[decodeURIComponent(dos.peticiones.at(-1)!.split('=')[1])]; } } as never });
  dos.escanear('BU-T382X');
  await cola();
  dos.escanear('BU-QX2FY');
  await cola();
  assert.deepEqual(resumen(dos), [['BU-T382X', 1, 360_000, 'BU-T382X'], ['BU-QX2FY', 1, 195_000, 'BU-QX2FY']]);
  assert.equal(totales(dos.lineas()).total, 555_000);

  const doble = montar();
  doble.escanear(`2*${FOLIO}`);
  await cola();
  assert.equal(doble.aviso.textContent, 'Una caja de mayoreo se cobra de una en una: escanea su etiqueta sin cantidad.');
  assert.deepEqual([doble.lineas().length, doble.sonidos], [0, ['rechazo']]);
});

test('si el ticket cambió o ya hay otro aviso antes de que conteste el servidor, la caja no entra ni suena', async () => {
  const otroTicket = montar();
  otroTicket.escanear(FOLIO);
  otroTicket.cancelado();
  await cola();
  assert.deepEqual([otroTicket.lineas().length, otroTicket.sonidos], [0, []]);
  const otroAviso = montar();
  otroAviso.escanear(FOLIO);
  otroAviso.aviso.textContent = 'Otro aviso';
  await cola();
  assert.deepEqual([otroAviso.lineas().length, otroAviso.sonidos, otroAviso.aviso.textContent], [0, [], 'Otro aviso']);
});

const LINEA_CAJA = { ...renglonDeCaja(CAJA), cantidad: 1, tocada: 5 };

test('cobrar: al servidor va el folio de la caja en su renglón, se imprime un solo renglón y nada se guarda para después', async () => {
  const c = montarCobro({ contexto: { lineas: [LINEA_CAJA] }, respuesta: { total: 360_000, descuento: 0, cambio: 0 } });
  await c.cobrar();
  assert.equal(c.cuerpos.length, 1);
  const enviado = JSON.parse(c.cuerpos[0]);
  assert.deepEqual(enviado.lineas, [{ codigo: FOLIO, nombre: 'Caja mediana de mayoreo · 60 piezas', precio: 360_000, cantidad: 1, caja_mayoreo: FOLIO }]);
  assert.deepEqual([enviado.forma_pago, enviado.promo, enviado.descuento_id, enviado.sin_red], ['tarjeta', 0, null, undefined]);
  assert.match(c.$('aviso').textContent, /^Cobrado\./);
  assert.equal(c.impresos.length, 1);
  assert.equal(c.impresos[0].total, 360_000);
  assert.equal(c.guardadas.length, 0);
});

test('cobrar sin red: no se manda ni se encola; sin respuesta del servidor el cobro queda en duda con el mismo folio, nunca en la cola', async () => {
  const sinRed = montarCobro({ contexto: { lineas: [LINEA_CAJA], navigator: { onLine: false } } });
  await sinRed.cobrar();
  assert.equal(sinRed.$('aviso').textContent, SIN_RED_CAJA_MAYOREO);
  assert.deepEqual([sinRed.cuerpos.length, sinRed.guardadas.length, sinRed.impresos.length], [0, 0, 0]);

  const caida = montarCobro({ contexto: { lineas: [LINEA_CAJA] }, fetch: async () => { throw new Error('se cayó'); } });
  await caida.cobrar();
  await tick();
  assert.match(caida.$('aviso').textContent, /No se supo si se cobró/);
  assert.deepEqual([caida.guardadas.length, caida.impresos.length], [0, 0], 'una venta con caja de mayoreo nunca se cobra «sin red»');
  // El reintento manda exactamente lo mismo: el servidor contesta con la venta ya registrada o la registra una sola vez.
  await caida.cobrar();
  assert.equal(caida.cuerpos.length, 2);
  assert.equal(caida.cuerpos[0], caida.cuerpos[1]);
});

test('cobrar: si el servidor la rechaza (ya se vendió), el aviso lo dice y el ticket se queda para quitarla', async () => {
  const c = montarCobro({ contexto: { lineas: [LINEA_CAJA] }, status: 409, respuesta: { error: `La caja ${FOLIO} ya se vendió. Quítala del ticket.` } });
  await c.cobrar();
  assert.match(c.$('aviso').textContent, /ya se vendió\. Quítala del ticket\./);
  assert.deepEqual([c.impresos.length, c.guardadas.length], [0, 0]);
});

test('la pantalla no ofrece descuento ni promo sobre una caja de mayoreo, y el servidor usa el mismo criterio', () => {
  assert.match(fuente, /\$\('pedir-descuento'\)\.hidden = subtotal === 0 \|\| \(!!descuento && !descuentoCerrado\(\)\) \|\| hayCajaMayoreo\(lineas\)/);
  assert.match(fuente, /promoConfig\?\.restantes === 0 \|\| hayCajaMayoreo\(lineas\) \? 0 : promoInauguracion\(/);
  assert.match(fuente, /if \(hayCajaMayoreo\(lineas\)\) \{ \$\('aviso'\)\.textContent = CAJA_MAYOREO_SOLA;[^\n]*\n\s*\$\('libre-descripcion'\)/, '«Sin etiqueta» tampoco entra');
  assert.match(fuente, /ok === 'socio' \|\| ok === 'pedido' \|\| ok === 'caja'/, 'la cámara se cierra para dejar ver el aviso de la caja');
  assert.match(MENSAJE_CAJA_SOLA, /se cobra sola/);
  assert.match(CAJA_MAYOREO_SOLA, /se cobra solo/);
});

test('regla de Isaac (20/12/2026): con socio o vale en el ticket la caja no entra; el ticket de la caja no pregunta socio ni dice «te faltan» Dolarones', async () => {
  for (const [que, op] of [['socio', { socio: { id: 'x', numero: 7 } }], ['vale', { vales: [{ codigo: 'DP-ABC', disponible: 1000 }] }]] as const) {
    const c = montar(op);
    assert.equal(c.escanear(FOLIO), false, que);
    assert.equal(c.peticiones.length, 0, `${que}: ni pregunta al servidor`);
    assert.equal(c.aviso.textContent, `${CAJA_MAYOREO_SIN_DOLARONES} Quita al socio y los vales, y escanéala otra vez.`);
    assert.equal(c.lineas().length, 0);
  }
  // En la pantalla: buscar socio con la caja en el ticket se rechaza; al cobrar no se pregunta socio; CRE-01 no se pinta.
  assert.match(entre('async function buscarSocio(', 'const esVale ='), /if \(hayCajaMayoreo\(lineas\)\) \{[\s\S]*CAJA_MAYOREO_SIN_DOLARONES/);
  assert.match(fuente, /if \(!previo && !hayCajaMayoreo\(lineas\) && debePreguntarSocio\(socio, navigator\.onLine\)\)/);
  assert.match(fuente, /anticipo \|\| hayCajaMayoreo\(lineas\) \? '' : textoFaltaDolarones\(/);
});

test('#1134 en /bultos (Recibir), el QR de una caja de mayoreo escrito por el lector en el campo abre su folio: el servidor dice lo mismo que con el folio', () => {
  const html = readFileSync('public/bultos.html', 'utf8').replace(/\r\n/g, '\n');
  const i = html.indexOf('function entrada(texto) {');
  const codigo = html.slice(i, html.indexOf('\n}\n', i) + 2);
  const abiertos: string[] = [], piezas: string[] = [];
  const campo = { value: 'x' };
  const entrada = runInNewContext(`${codigo}; entrada`, { folioDeCajaQr, $: () => campo, hayAviso: () => false,
    abrirBulto: (f: string) => abiertos.push(f), filaRecibir: { meter: ({ codigo: c }: { codigo: string }) => piezas.push(c) } });
  entrada(`https://eldolaron.com/mayoreo?caja=${FOLIO}`);
  entrada(FOLIO);
  entrada('https://eldolaron.com/catalogo');   // otra URL: como hoy, a la fila de piezas
  assert.deepEqual([abiertos, piezas], [[FOLIO, FOLIO], ['https://eldolaron.com/catalogo']]);
});
