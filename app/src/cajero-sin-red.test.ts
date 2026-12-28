// node --test src/cajero-sin-red.test.ts
// #1255: sin internet la caja no se queda bloqueada. Se corre el cajero.js real con un DOM, un reloj y un servidor de mentira.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const codigo = readFileSync(new URL('../public/cajero.js', import.meta.url), 'utf8');
const ANA = { token: 't-ana', correo: 'ana@prueba.mx', nombre: 'Ana' };
const HORA = 3_600_000;
const pausa = () => new Promise((r) => setTimeout(r, 5));

const elemento = () => {
  const oyentes: Record<string, () => unknown> = {};
  const hijos: Record<string, any> = {};
  const e: any = { hidden: false, textContent: '', value: '', innerHTML: '', open: false, oyentes,
    addEventListener: (n: string, f: () => unknown) => { oyentes[n] = f; },
    querySelector: (s: string) => (hijos[s] ??= elemento()),
    append() {}, focus() {}, showModal() { e.open = true; }, close() { e.open = false; } };
  return e;
};

/** `red`: 'bien' contesta; 'caida' no hay conexión; 'error' el servidor contesta 502. */
async function abrir({ red = 'bien', turno = ANA as typeof ANA | null, guardado = {} as Record<string, string> } = {}) {
  const estado = { red, ahora: 1_000_000 };
  const memoria = new Map(Object.entries(guardado));
  if (turno) memoria.set('cajero-en-turno', JSON.stringify(turno));
  const oyentes: Record<string, (() => unknown)[]> = {};
  let reloj = () => {}, dialogo: any;
  const fetch = async (ruta: string) => {
    if (estado.red === 'caida') throw new TypeError('Failed to fetch');
    if (estado.red === 'error') return new Response('<h1>502</h1>', { status: 502 });
    if (ruta === '/api/yo') return Response.json({ usuario: { roles: ['computadora'] }, cajero: memoria.has('cajero-en-turno') ? { correo: ANA.correo, nombre: ANA.nombre } : null });
    return Response.json([{ correo: ANA.correo, nombre: ANA.nombre }]);
  };
  const window: any = { fetch }; window.top = window;
  runInNewContext(codigo, {
    window, fetch, Headers, AbortSignal, location: { reload() {} },
    Date: { now: () => estado.ahora },
    localStorage: { getItem: (k: string) => memoria.get(k) ?? null, setItem: (k: string, v: string) => memoria.set(k, v), removeItem: (k: string) => memoria.delete(k) },
    document: { readyState: 'complete', head: elemento(), body: elemento(), querySelector: () => elemento(), getElementById: () => elemento(),
      createElement: (tipo: string) => (tipo === 'dialog' ? (dialogo = elemento()) : elemento()) },
    addEventListener: (n: string, f: () => unknown) => { (oyentes[n] ??= []).push(f); },
    setInterval: (f: () => void) => { reloj = f; },
  });
  await pausa();
  return {
    estado, memoria,
    turnoActual: () => JSON.parse(memoria.get('cajero-en-turno') ?? 'null')?.correo ?? null,
    bloqueada: () => !!dialogo?.open,
    boton: () => dialogo.querySelector('#cajero-sin-red'),
    pasa: async (ms: number) => { estado.ahora += ms; reloj(); await pausa(); },
    toca: async () => { for (const f of oyentes.keydown ?? []) f(); await pausa(); },
  };
}

test('#1255 con red, una hora sin uso bloquea como siempre', async () => {
  const caja = await abrir();
  await caja.pasa(HORA - 1000);
  assert.equal(caja.bloqueada(), false);
  await caja.pasa(2000);
  assert.equal(caja.bloqueada(), true);
  assert.equal(caja.turnoActual(), null);
  assert.equal(caja.boton().hidden, true);
});

for (const red of ['caida', 'error']) {
  test(`#1255 sin servidor (${red}) la hora sin uso no bloquea: la venta sigue a nombre de quien firmó`, async () => {
    const caja = await abrir();
    caja.estado.red = red;
    await caja.pasa(HORA + 1000);
    assert.equal(caja.bloqueada(), false);
    assert.equal(caja.turnoActual(), ANA.correo);
  });
}

test('#1255 al volver la red se bloquea antes de la siguiente venta, aunque ya la estén usando', async () => {
  const caja = await abrir();
  caja.estado.red = 'caida';
  await caja.pasa(HORA + 1000);
  await caja.toca();   // sin red se sigue vendiendo
  assert.equal(caja.bloqueada(), false);
  caja.estado.red = 'bien';
  await caja.toca();
  assert.equal(caja.bloqueada(), true);
});

test('#1255 el bloqueo pendiente sobrevive a recargar la pantalla', async () => {
  const caja = await abrir();
  caja.estado.red = 'caida';
  await caja.pasa(HORA + 1000);
  const recargada = await abrir({ turno: null, guardado: Object.fromEntries(caja.memoria) });
  assert.equal(recargada.bloqueada(), true);
});

test('#1255 bloqueada antes de irse la red: se puede seguir a nombre del último cajero, y vuelve a bloquear al volver', async () => {
  const caja = await abrir();
  await caja.pasa(HORA + 1000);
  caja.estado.red = 'caida';
  await caja.boton().oyentes.click();
  assert.equal(caja.bloqueada(), false);
  assert.equal(caja.turnoActual(), ANA.correo);
  caja.estado.red = 'bien';
  await caja.pasa(1000);
  assert.equal(caja.bloqueada(), true);
});

test('#1255 el botón de sin internet no abre la caja si el servidor contesta', async () => {
  const caja = await abrir();
  await caja.pasa(HORA + 1000);
  await caja.boton().oyentes.click();
  assert.equal(caja.bloqueada(), true);
  assert.equal(caja.turnoActual(), null);
});

test('#1255 pantalla abierta sin red después de un bloqueo: recupera al último cajero', async () => {
  const caja = await abrir({ red: 'caida', turno: null, guardado: { 'cajero-anterior': JSON.stringify(ANA) } });
  assert.equal(caja.bloqueada(), false);
  assert.equal(caja.turnoActual(), ANA.correo);
});

test('#1255 con la computadora de caja sin cajero en /api/yo, la venta sin red toma el turno guardado y no la cuenta de la computadora', () => {
  const html = readFileSync(new URL('../public/caja.html', import.meta.url), 'utf8');
  assert.match(html, /if \(cajero \|\| !usuario\?\.roles\?\.includes\('computadora'\)\) cuentaQueCobra = \(cajero \?\? usuario\)\?\.correo \?\? '';/);
});
