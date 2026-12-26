// node --test src/caja-que-hago.test.ts: «¿Qué hago?» junto a los errores de la caja (#821).
// El mapa (MENSAJES) se compara con los archivos de donde salen los mensajes: si alguien cambia un error y no el mapa, falla.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { ESCENARIOS, FUENTES_DE_MENSAJES, MENSAJES } from '../public/ayuda-contenido.js';
import { queHago } from '../public/ayuda.js';

const leer = (ruta: string) => readFileSync(ruta, 'utf8').replace(/\r\n/g, '\n');
const html = leer('public/caja.html');
const fuentes = FUENTES_DE_MENSAJES as Record<string, string>;
const mapa = MENSAJES as unknown as [string, string, ...string[]][];

test('cada error del mapa existe tal cual en su archivo y manda a un escenario de la guía', () => {
  const ids = new Set(ESCENARIOS.map((e) => e.id));
  const vistos = new Map<string, string>();
  for (const [id, clave, ...pedazos] of mapa) {
    assert.ok(ids.has(id), `no hay escenario ${id}`);
    assert.ok(fuentes[clave], `fuente desconocida: ${clave}`);
    assert.ok(pedazos.length > 0, `${id} (${clave}) no trae mensajes`);
    if (!vistos.has(clave)) vistos.set(clave, leer(fuentes[clave]));
    for (const p of pedazos) assert.ok(vistos.get(clave)!.includes(p), `${id}: «${p}» ya no está en ${fuentes[clave]}`);
  }
});

test('ningún error queda tapado por otro de más arriba', () => {
  for (const [id, , ...pedazos] of mapa) for (const p of pedazos) assert.equal(queHago(p), id, `«${p}»`);
});

test('mensajes completos, como los ve la cajera', () => {
  const casos: [string, string][] = [
    ['Código no encontrado: ABC123', 'codigo-no-encontrado'],
    ['Faltan $50.00', 'cobrar-efectivo'],
    ['La caja M-3 ya está en este ticket.', 'cobrar-caja-mayoreo'],
    ['Ventilador ya está en este ticket.', 'ya-se-vendio'],
    ['No hay existencia suficiente para completar la venta. Quita Ventilador: ya no está disponible.', 'dos-cajas-misma-pieza'],
    ['Sin red: no se puede cargar un pedido. Intenta otra vez cuando haya conexión.', 'entregar-pedido'],
    ['Sin red: para cancelar una venta hace falta conexión.', 'sin-red'],
    ['Impresora: NetworkError: x. Otra pestaña o programa la tiene abierta: ciérralos y apaga y prende la impresora.', 'impresora-no-conectada'],
    ['Impresora: sin papel', 'impresora-no-imprime'],
    ['No se supo si se cobró. Toca otra vez «Tarjeta»: con el mismo folio no se cobra dos veces.', 'cobro-en-duda'],
    ['PIN incorrecto. Se bloqueo 15 minutos.', 'entrar-con-pin'],
  ];
  for (const [mensaje, id] of casos) assert.equal(queHago(mensaje), id, mensaje);
});

test('si el dinero ya se pudo cobrar, esa respuesta gana al error que la acompaña', () => {
  const cola = html.match(/`( ?[^`]*Si la terminal ya cobró [^`]*)`/);
  assert.ok(cola, 'cambió el aviso de «Si la terminal ya cobró»');
  assert.equal(queHago('No hay existencia suficiente para completar la venta.' + cola[1]), 'caja-rechaza-tras-terminal');
});

test('lo que salió bien, lo neutro y lo que la guía no contesta no llevan botón', () => {
  for (const mensaje of ['', 'en línea', 'Cobrado.', 'Ticket reimpreso.', 'Sin ventas por sincronizar', 'Impresora conectada', 'Entrada marcada.', 'Buscando…', 'Mandando el código…',
    'Solicitud retirada: no se devolvió nada.', 'Venta cancelada', 'No se pudo cancelar.',
    // Con el PIN de quien aprueba, «Entrar con mi PIN» sería la respuesta equivocada.
    'PIN incorrecto.', 'PIN bloqueado por intentos fallidos en esta caja. Espera 15 minutos o pide la aprobación a distancia.', 'PIN incorrecto. Se bloqueo 15 minutos en esta caja.'])
    assert.equal(queHago(mensaje), '', mensaje);
});

/* ---------- el botón, corriendo el bloque real de la caja con un documento de mentira ---------- */
const bloque = (() => {
  const desde = html.indexOf('// #821: «¿Qué hago?»'), hasta = html.indexOf('</script>', desde);
  assert.ok(desde > 0 && hasta > desde, 'no encontré el bloque de «¿Qué hago?»');
  return html.slice(desde, hasta);
})();
const vigiladosEnLaCaja = [...bloque.slice(bloque.indexOf('for (const id of ['), bloque.indexOf(']) vigilarError')).matchAll(/'([^']+)'/g)].map((m) => m[1]);
type Nodo = { id: string; textContent: string; hidden: boolean; dataset: Record<string, string>; oyentes: Record<string, (e: { preventDefault(): void }) => void>; siguiente?: Nodo };
function montar(importar: () => Promise<unknown> = async () => ({ queHago })) {
  const nodo = (id = ''): Nodo & Record<string, unknown> => {
    const n = { id, textContent: '', hidden: false, dataset: {}, oyentes: {} } as unknown as Nodo & Record<string, unknown>;
    n.addEventListener = (tipo: string, f: Nodo['oyentes'][string]) => { n.oyentes[tipo] = f; };
    n.after = (otro: Nodo) => { assert.equal(n.siguiente, undefined, `${id} con dos botones`); n.siguiente = otro; };
    return n;
  };
  const nodos = new Map<string, Nodo>([...vigiladosEnLaCaja, 'ticket-contenido'].map((id) => [id, nodo(id)]));
  const observados = new Map<unknown, () => void>();
  const aprobaciones: Nodo[] = [];
  const abiertas: string[] = [];
  const cuerpo = nodo('body');
  vm.runInNewContext(bloque.replaceAll("import('/ayuda.js')", 'importar()'), {
    importar, abrirGuia: (ancla: string) => abiertas.push(ancla), WeakSet,
    MutationObserver: class { f: () => void; constructor(f: () => void) { this.f = f; } observe(el: unknown) { observados.set(el, this.f); } },
    document: { body: cuerpo, createElement: () => nodo(), getElementById: (id: string) => nodos.get(id) ?? null, querySelectorAll: () => aprobaciones },
  });
  const cambio = async (el: Nodo, texto = el.textContent) => { el.textContent = texto; observados.get(el)!(); await new Promise((r) => setTimeout(r, 0)); };
  return { nodo, nodos, observados, aprobaciones, abiertas, cuerpo, cambio, el: (id: string) => nodos.get(id)! };
}

test('todos los avisos vigilados existen en la caja, una sola vez', () => {
  assert.ok(vigiladosEnLaCaja.length > 20);
  for (const id of vigiladosEnLaCaja) assert.equal(html.split(`id="${id}"`).length - 1, 1, id);
});

test('el botón sale con el error, abre la guía en su respuesta, se quita con el aviso y no toca el mensaje ni el foco', async () => {
  const p = montar(), aviso = p.el('aviso'), liga = aviso.siguiente!;
  assert.equal(liga.textContent, '¿Qué hago?');
  assert.equal(liga.hidden, true);
  await p.cambio(aviso, 'Código no encontrado: X1');
  assert.equal(liga.hidden, false);
  assert.equal(aviso.textContent, 'Código no encontrado: X1');
  liga.oyentes.click({ preventDefault() {} });
  assert.deepEqual(p.abiertas, ['codigo-no-encontrado']);
  let retenido = false;
  liga.oyentes.mousedown({ preventDefault() { retenido = true; } });
  assert.ok(retenido, 'el toque no debe quitarle el foco al lector');
  await p.cambio(aviso, 'Cobrado.');
  assert.equal(liga.hidden, true);
  await p.cambio(aviso, 'Faltan $5.00');
  assert.equal(liga.hidden, false);
  await p.cambio(aviso, '');
  assert.equal(liga.hidden, true);
  const alta = p.el('dlg-alta-sinred');   // este se enseña y se esconde con `hidden`, sin cambiar su texto
  alta.hidden = true; await p.cambio(alta, 'Sin red: el alta necesita conexión.');
  assert.equal(alta.siguiente!.hidden, true);
  alta.hidden = false; await p.cambio(alta);
  assert.equal(alta.siguiente!.hidden, false);
});

test('si el mensaje cambia mientras baja la guía, manda el último; si la guía no baja, no hay botón', async () => {
  const pendientes: ((m: unknown) => void)[] = [];
  const p = montar(() => new Promise((r) => { pendientes.push(r); }));
  const aviso = p.el('aviso'), liga = aviso.siguiente!;
  await p.cambio(aviso, 'Código no encontrado: X1');
  await p.cambio(aviso, 'Faltan $5.00');
  pendientes[1]({ queHago }); pendientes[0]({ queHago });   // llegan al revés
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(liga.dataset.ancla, 'cobrar-efectivo');
  await p.cambio(aviso, 'Código no encontrado: X2');
  await p.cambio(aviso, '');
  pendientes[2]({ queHago });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(liga.hidden, true, 'el aviso ya se quitó');

  const sinGuia = montar(async () => { throw new Error('sin red y sin copia'); });
  await sinGuia.cambio(sinGuia.el('aviso'), 'Faltan $5.00');
  assert.equal(sinGuia.el('aviso').siguiente!.hidden, true);
});

test('los avisos que se arman después (aprobación con PIN y «¿Quién cobra?») también se vigilan, sin duplicar el botón', async () => {
  const p = montar();
  const aprobacion = p.nodo('aprobacion'); p.aprobaciones.push(aprobacion);
  p.observados.get(p.el('ticket-contenido'))!(); p.observados.get(p.el('ticket-contenido'))!();
  await p.cambio(aprobacion, 'Sin red: no se pudo confirmar la cancelación.');
  assert.equal(aprobacion.siguiente!.hidden, false);
  const cajero = p.nodo('cajero-aviso'); p.nodos.set('cajero-aviso', cajero);
  p.observados.get(p.cuerpo)!(); p.observados.get(p.cuerpo)!();
  await p.cambio(cajero, 'PIN incorrecto. Se bloqueo 15 minutos.');
  assert.equal(cajero.siguiente!.dataset.ancla, 'entrar-con-pin');
  assert.match(leer('public/cajero.js'), /id="cajero-aviso"/);
  assert.match(html, /class="[^"]*aviso-aprobacion/);
});
