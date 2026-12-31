// node --test src/caja-tienda.test.ts
// #1161: la caja dice en qué tienda está (CAJA-08) y, sin lista de cajas conocida, no ofrece las de Soledad escritas a mano (CAJA-14).
// Corre el código REAL de public/caja.html (cajas de la tienda, tienda del encabezado y la respuesta de /api/yo) contra una pantalla mínima.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { dolaronesGanados } from '../public/venta.js';

const fuente = readFileSync('public/caja.html', 'utf8').replace(/\r\n/g, '\n');
const entre = (desde: string, hasta: string) => {
  const i = fuente.indexOf(desde);
  assert.ok(i >= 0, `no está: ${desde}`);
  const j = fuente.indexOf(hasta, i + desde.length);
  assert.ok(j > i, `no está: ${hasta}`);
  return fuente.slice(i, j);
};

function abrir(almacen: Record<string, string>, yo: object | 'sin-red') {
  const els = new Map<string, any>();
  const $ = (id: string) => {
    if (!els.has(id)) els.set(id, { id, value: '', textContent: '', innerHTML: '', disabled: false, title: '', style: {}, focus() {}, addEventListener() {},
      closest: () => ({ firstChild: { textContent: '' } }) });
    return els.get(id);
  };
  // Un <select> de verdad: su valor solo puede ser una de sus opciones.
  for (const id of ['caja-nombre', 'imprimir-en']) {
    const s: any = $(id);
    let valor = '';
    Object.defineProperty(s, 'value', { get: () => valor, set: (v: string) => {
      const opciones = [...String(s.innerHTML).matchAll(/<option(?: value="([^"]*)")?>([^<]*)<\/option>/g)].map((m) => m[1] ?? m[2]);
      valor = opciones.includes(v) ? v : '';
    } });
  }
  let alResponder: Promise<unknown> = Promise.resolve();
  const contexto: Record<string, unknown> = {
    $, JSON, Array, escapar: String, pintarImpresora() {}, pintarTopeDescuento() {}, esDuenoEnCaja: false,
    localStorage: { getItem: (k: string) => almacen[k] ?? null, setItem: (k: string, v: string) => { almacen[k] = v; } },
    fetch: () => (alResponder = yo === 'sin-red' ? Promise.reject(new TypeError('sin red')) : Promise.resolve({ json: async () => yo })),
  };
  runInNewContext(`${entre('const CLAVE_CAJA =', '// #856:')}
    const pintarCerrarSesion = () => {};
    ${entre("fetch('/api/yo').then((r) => r.json()).then(({ usuario, cajero, cajas, tienda, tienda_nombre }) => {", '// Issue #750')}`, contexto);
  return { $, almacen, listo: () => alResponder.then(() => new Promise((r) => setTimeout(r, 0)), () => new Promise((r) => setTimeout(r, 0))) };
}
const YO_SALK = { usuario: { correo: 'compu@x', roles: ['computadora'] }, cajero: null, cajas: ['Salk 1', 'Salk 2'], tienda: 'salk', tienda_nombre: 'Avenida Salk' };

test('#1161 CAJA-08 el encabezado dice la tienda que manda /api/yo y la recuerda para abrir sin red', async () => {
  const c = abrir({}, YO_SALK);
  await c.listo();
  assert.equal(c.$('caja-tienda').textContent, ' · Avenida Salk');
  assert.deepEqual(JSON.parse(c.almacen['caja-tienda']), { tienda: 'salk', nombre: 'Avenida Salk' });
  const sinRed = abrir({ ...c.almacen }, 'sin-red');
  await sinRed.listo();
  assert.equal(sinRed.$('caja-tienda').textContent, ' · Avenida Salk', 'sin red, la última conocida');
  // Sin tienda asignada no se muestra ninguna (y el aviso de siempre lo dice).
  const sinTienda = abrir({ ...c.almacen }, { ...YO_SALK, tienda: '', tienda_nombre: '' });
  await sinTienda.listo();
  assert.equal(sinTienda.$('caja-tienda').textContent, '');
  assert.match(sinTienda.$('aviso').textContent, /no tiene tienda asignada/);
});

test('#1161 CAJA-14 sin lista de cajas guardada y sin red, la caja no ofrece «Caja 1» (las de Soledad) ni la fuerza en «Imprimir en»', async () => {
  const c = abrir({}, 'sin-red');
  await c.listo();
  assert.doesNotMatch(c.$('caja-nombre').innerHTML, /Caja 1/);
  assert.match(c.$('caja-nombre').innerHTML, /conecta a internet/);
  assert.equal(c.$('caja-nombre').value, '');
  assert.equal(c.$('imprimir-en').value, '');
  assert.equal(c.$('imprimir-en').innerHTML, '');
  // Control: con la lista guardada (o al llegar /api/yo) ofrece las de su tienda y recupera la elegida.
  const conLista = abrir({ 'cajas-tienda': JSON.stringify(['Salk 1', 'Salk 2']), 'caja-nombre': 'Salk 2' }, 'sin-red');
  await conLista.listo();
  assert.equal(conLista.$('caja-nombre').value, 'Salk 2');
  const red = abrir({ 'caja-nombre': 'Salk 2' }, YO_SALK);
  await red.listo();
  assert.match(red.$('caja-nombre').innerHTML, /Salk 1.*Salk 2/);
  assert.equal(red.$('caja-nombre').value, 'Salk 2');
});

/* ---------- #1161 (CAJA-10): la ventana «¿El cliente es socio?» dice cuánto ganaría ---------- */

/** `ahora`: el reloj de la caja; fijo, porque el 31/12/2026 la tasa es otra (#1335). */
function ventanaSocio(op: { valesHabilitados?: boolean | null; socio?: object | null; ahora?: string } = {}) {
  const els = new Map<string, any>();
  const boton = { textContent: '' };
  const $ = (id: string) => {
    if (!els.has(id)) els.set(id, { textContent: '', returnValue: '', showModal() {}, addEventListener() {}, querySelector: () => boton });
    return els.get(id);
  };
  const f = runInNewContext(`${entre('function preguntarSocio(', '/** El error de la clave')}; preguntarSocio`, {
    $, dolaronesGanados, dolares: (c: number) => `${c / 100} D`, pesos: (c: number) => `$${c / 100}`, guiaVale: () => '', valesCargados: [],
    valesHabilitados: op.valesHabilitados ?? null, socio: op.socio ?? null, Promise,
    Date: { now: () => Date.parse(op.ahora ?? '2026-12-01T18:00:00.000Z') },
  });
  return (aPagar?: number) => { f(aPagar); return $('dlg-socio-texto').textContent as string; };
}

test('#1161 CAJA-10 «¿El cliente es socio?» dice los Dolarones que ganaría y, con vales abiertos, el vale que se lleva sin socio', () => {
  assert.match(ventanaSocio()(35000), /^Esta venta no tiene socio\. Con socio ganaría 30 D \(= \$30 para su próxima compra\)\./);
  assert.doesNotMatch(ventanaSocio()(35000), /vale/);
  assert.match(ventanaSocio({ valesHabilitados: true })(35000), /ganaría 30 D \(= \$30 para su próxima compra\); sin socio se lleva solo un vale de 15 D\./);
  // Fin de año (#1335): 50 D por cada $100, con socio o en vale.
  assert.match(ventanaSocio({ valesHabilitados: true, ahora: '2026-12-31T18:00:00.000Z' })(35000), /ganaría 150 D \(= \$150 para su próxima compra\); sin socio se lleva solo un vale de 150 D\./);
  // Menos de $100: no gana nada, el texto de siempre.
  assert.match(ventanaSocio({ valesHabilitados: true })(9900), /^Esta venta no tiene socio, así que no ganaría Dolarones\./);
  assert.match(ventanaSocio()(), /no ganaría Dolarones/);
  // El cobrar() real le pasa lo que se va a cobrar.
  assert.match(fuente, /const r = await preguntarSocio\(t\.aPagar\);/);
});

test('#1161 UX-02 en pantallas chicas main se desplaza y el pie no se encoge encima de los botones de cobro (solo CSS)', () => {
  const chica = [...fuente.matchAll(/@media \(max-width: 820px\) \{([\s\S]*?)\n  \}/g)].map((m) => m[1]).join('\n');
  assert.match(chica, /main \{ overflow-y: auto; \}/);
  assert.match(chica, /#pie \{ flex: none; \}/);
});
