// node --test src/practica.test.ts: caja de práctica (#821). En el sandbox nada alcanza la impresora, el cajón ni la etiquetera y la caja dice
// «PRÁCTICA»; en la tienda no cambia nada. Cada cosa se prueba en los dos sentidos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from './worker.ts';
import { tienda } from './prueba-d1.ts';
import {
  enPractica, MENSAJE_PRACTICA, reconectarImpresora, conectarImpresora, impresoraLista, abrirCajon, imprimirTicket, imprimirVale, imprimirCorte,
  imprimirRetiro, imprimirDevolucion, imprimirApartado, errorImpresora, explicarErrorUsb, soltarImpresora,
} from '../public/impresora.js';
import { conectarEtiquetera, reconectarEtiquetera, etiqueteraLista, mandarTspl, errorEnvio, noImprime, ponerNoImprime } from '../public/etiquetera.js';

const g = globalThis as any;
/** El navegador de la caja con la impresora de tickets y la AE240 ya autorizadas de antes; cuenta cada cosa que se les pide. */
async function conAparatos(ambiente: string | undefined, fn: (uso: Record<string, number>) => Promise<void>) {
  const uso = { usbRecordados: 0, usbPermiso: 0, usbAbrir: 0, usbEscrito: 0, bleRecordados: 0, blePermiso: 0, bleConectar: 0, bleEscrito: 0 };
  const usb = { vendorId: 0x04b8, opened: false, configuration: {},
    configurations: [{ interfaces: [{ interfaceNumber: 0, alternates: [{ endpoints: [{ direction: 'out', endpointNumber: 1 }] }] }] }],
    async open() { uso.usbAbrir++; usb.opened = true; }, async close() { usb.opened = false; }, async claimInterface() {},
    async transferOut() { uso.usbEscrito++; return { status: 'ok' }; } };
  const ae240 = { name: 'AE240-bt', addEventListener() {}, gatt: { connected: false, disconnect() {}, connect: async () => { uso.bleConectar++; return { getPrimaryService: async () => ({
    getCharacteristic: async () => ({ properties: { writeWithoutResponse: true }, writeValueWithoutResponse: async () => { uso.bleEscrito++; } }) }) }; } } };
  const previoDoc = Object.getOwnPropertyDescriptor(g, 'document');
  g.document = { documentElement: { dataset: ambiente ? { ambiente } : {} } };
  Object.defineProperty(g.navigator, 'usb', { configurable: true, value: { getDevices: async () => { uso.usbRecordados++; return [usb]; }, requestDevice: async () => { uso.usbPermiso++; return usb; } } });
  Object.defineProperty(g.navigator, 'bluetooth', { configurable: true, value: { getDevices: async () => { uso.bleRecordados++; return [ae240]; }, requestDevice: async () => { uso.blePermiso++; return ae240; } } });
  try { await fn(uso); } finally {
    await soltarImpresora();
    if (previoDoc) Object.defineProperty(g, 'document', previoDoc); else delete g.document;
    delete g.navigator.usb; delete g.navigator.bluetooth;
  }
}

const AHORA = '2026-12-26T18:00:00Z';
const venta = { id: 'v1', total: 15000, forma_pago: 'efectivo', efectivo: 20000, cambio: 5000, creado_en: AHORA };
const vale = { codigo: 'DP-AAAAAAAAAAAAAAAA', origen: 'devolucion', importe: 500, restante: 500, creado_en: AHORA, disponible_desde: AHORA, vence_en: AHORA };
const corte = { caja: 'Caja 1', cajero: 'Prueba', hasta: AHORA, diferencia: 0 };
const pedido = { folio: 17, cliente: 'Prueba', entrega: 'tienda', estado: 'apartado', subtotal: 1000, envio: 0, saldo: 500, faltante: 500, recoge_en_nombre: 'Prueba', vence_en: AHORA, lineas: [] };
const envios: [string, () => Promise<boolean>][] = [
  ['cajón', () => abrirCajon()],
  ['ticket', () => imprimirTicket(venta as any, [{ nombre: 'Pieza', precio: 15000, cantidad: 1 }] as any)],
  ['vale', () => imprimirVale(vale)],
  ['corte', () => imprimirCorte(corte)],
  ['retiro', () => imprimirRetiro({ tipo: 'gasto', caja: 'Caja 1', cajero: 'Prueba', creado_en: AHORA, importe: 1000, motivo: 'Prueba' })],
  ['devolución', () => imprimirDevolucion({ titulo: 'DEVOLUCION', caja: 'Caja 1', cajero: 'Prueba', creado_en: AHORA, ticket_creado_en: AHORA, forma_pago: 'efectivo', piezas: [], dinero: 1000, dolarones: 0, motivo: 'Prueba' } as any)],
  ['apartado', () => imprimirApartado(pedido)],
];

test('en la tienda (sin la marca) la impresora recordada se reabre sola y todo sale; la AE240 también', () => conAparatos(undefined, async (uso) => {
  assert.equal(enPractica(), false);
  assert.equal(await reconectarImpresora(), true);
  assert.equal(impresoraLista(), true);
  for (const [nombre, mandar] of envios) {
    const antes = uso.usbEscrito;
    assert.equal(await mandar(), true, nombre);
    assert.ok(uso.usbEscrito > antes, nombre);
  }
  assert.equal(noImprime(), false);
  assert.equal(await reconectarEtiquetera(), true);
  assert.equal(await mandarTspl('CLS\r\n'), true);
  assert.ok(uso.bleEscrito > 0);
}));

test('en el sandbox, con las mismas impresoras recordadas, no se les pide ni se les manda nada y el mensaje lo dice', () => conAparatos('sandbox', async (uso) => {
  assert.equal(enPractica(), true);
  assert.equal(await reconectarImpresora(), false);
  await assert.rejects(conectarImpresora(), (e: any) => explicarErrorUsb(e) === MENSAJE_PRACTICA);
  assert.equal(impresoraLista(), false);
  for (const [nombre, mandar] of envios) {
    assert.equal(await mandar(), false, nombre);
    assert.equal(errorImpresora(), MENSAJE_PRACTICA, nombre);
  }
  // La etiquetera quedó conectada en la prueba anterior: ni así sale nada, y el interruptor «Este aparato no imprime» no la destraba.
  assert.equal(ponerNoImprime(false), true);
  assert.equal(etiqueteraLista(), false);
  assert.equal(await reconectarEtiquetera(), false);
  await assert.rejects(conectarEtiquetera());
  await assert.rejects(conectarEtiquetera({ cualquiera: true }));
  assert.equal(await mandarTspl('CLS\r\n'), false);
  assert.ok(errorEnvio());
  assert.deepEqual(Object.values(uso), [0, 0, 0, 0, 0, 0, 0, 0], JSON.stringify(uso));
}));

test('ninguna pantalla habla con USB, Bluetooth o serial por fuera de los módulos con candado (la sonda lleva el suyo)', async () => {
  const { readdirSync } = await import('node:fs');
  const directas = readdirSync('public').filter((f) => /\.(js|html)$/.test(f)
    && /\b(usb|bluetooth|serial|hid)\??\.(requestDevice|getDevices|requestPort|getPorts)\b/.test(readFileSync(`public/${f}`, 'utf8')));
  assert.deepEqual(directas.sort(), ['etiquetera.js', 'impresora.js', 'inventario.js', 'sonda-impresora.html']);
  assert.match(readFileSync('public/inventario.js', 'utf8'), /navigator\.bluetooth\?\.getDevices && await m\.reconectarEtiquetera\(\)/, 'solo pregunta si existe; conecta etiquetera.js');
  const sonda = readFileSync('public/sonda-impresora.html', 'utf8');
  for (const id of ['buscar-bt', 'buscar-usb'])
    assert.match(sonda, new RegExp(`getElementById\\('${id}'\\)\\.addEventListener\\('click', async \\(\\) => \\{\\n  if \\(enPractica\\(\\)\\) \\{ anotar\\(MENSAJE_PRACTICA\\); return; \\}`));
});

/** HTMLRewriter solo existe en Workers: este doble hace sobre el texto lo que la pantalla usa (atributo, anteponer). */
class Reescritor {
  cambios: [string, any][] = [];
  on(selector: string, h: any) { this.cambios.push([selector, h]); return this; }
  transform(r: Response) {
    const cuerpo = new ReadableStream({ start: async (control) => {
      let html = await r.text();
      for (const [selector, h] of this.cambios) {
        const etiqueta = selector.split(' ').at(-1);
        h.element({
          setAttribute: (n: string, v: string) => { html = html.replace(`<${etiqueta}`, `<${etiqueta} ${n}='${v}'`); },
          prepend: (t: string) => { html = html.replace(new RegExp(`<${etiqueta}[^>]*>`), (m) => m + t); },
        });
      }
      control.enqueue(new TextEncoder().encode(html)); control.close();
    } });
    return new Response(cuerpo, r);
  }
}
async function pantalla(ruta: string, ambiente: string | undefined) {
  const t = tienda(), previo = g.HTMLRewriter;
  let pedida: Request | undefined;
  t.env.AMBIENTE = ambiente;
  t.env.ASSETS = { fetch: async (r: Request) => { pedida = r; return new Response('<html lang="es"><head><title>Caja</title></head><body>hola</body></html>', { headers: { 'content-type': 'text/html' } }); } } as unknown as Fetcher;
  g.HTMLRewriter = Reescritor;
  try {
    const r = await worker.fetch!(new Request(`https://caja.prueba${ruta}`, { headers: { 'if-none-match': '"viejo"' } }) as never, t.env, t.ctx as never);
    return { html: await r.text(), politica: r.headers.get('permissions-policy'), condicion: pedida!.headers.get('if-none-match') };
  } finally { g.HTMLRewriter = previo; t.db.close(); }
}

test('sandbox: toda pantalla lleva la marca que apaga la impresora y la política que cierra los aparatos, y nunca sale de una copia vieja', async () => {
  for (const ruta of ['/caja', '/pedidos', '/etiquetas', '/sonda-impresora']) {
    const p = await pantalla(ruta, 'sandbox');
    assert.match(p.html, /<html data-ambiente='sandbox'/, ruta);
    for (const aparato of ['usb', 'bluetooth', 'serial', 'hid']) assert.ok(p.politica?.includes(`${aparato}=()`), `${ruta} ${aparato}`);
    assert.equal(p.condicion, null, 'con un 304 el navegador usaría su copia sin la marca');
    assert.match(p.html, /TICKET DE PRÁCTICA/, 'los tickets que se abren en pantalla lo dicen');
  }
});

test('sandbox: la caja dice PRÁCTICA arriba, en el título y en cada ventana; las demás pantallas conservan su franja', async () => {
  const caja = await pantalla('/caja', 'sandbox');
  assert.match(caja.html, /<title>PRÁCTICA · Caja/);
  assert.match(caja.html, /<div id="practica" role="note">.*PRÁCTICA.*SANDBOX/);
  assert.match(caja.html, /dialog::before \{ content: 'PRÁCTICA/, 'un <dialog> modal tapa la franja: lleva su propia marca');
  const otra = await pantalla('/pedidos', 'sandbox');
  assert.match(otra.html, /SANDBOX · solo pruebas/);
  assert.doesNotMatch(otra.html, /id="practica"/);
});

test('tienda: las pantallas salen tal cual, sin marca, sin política y con la copia del navegador como siempre', async () => {
  for (const ambiente of [undefined, 'produccion']) for (const ruta of ['/caja', '/pedidos', '/etiquetas']) {
    const p = await pantalla(ruta, ambiente);
    assert.equal(p.html, '<html lang="es"><head><title>Caja</title></head><body>hola</body></html>');
    assert.equal(p.politica, null);
    assert.equal(p.condicion, '"viejo"');
  }
});
