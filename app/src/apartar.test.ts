// node --test src/apartar.test.ts
// «Apartar aquí» del portal (Issue #668): textos y cuentas copiados de venta.js, la hoja contra un DOM de mentira y portal.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as apartar from '../public/apartar.js';
import { envioDe, anticipoMinimoDe } from '../public/venta.js';

// apartar.js no puede importar venta.js (el host del portal no lo sirve): esta prueba la ata a su fuente.
test('envioDe y lo que se paga al apartar coinciden con venta.js en los bordes', () => {
  for (const precio of [1, 5000, 9999, 10000, 25000, 99999, 100000, 150000])
    assert.equal(apartar.envioDe(precio), envioDe(precio), String(precio));
  for (const precio of [1, 5000, 9999, 10000, 10001, 25000])
    assert.equal(apartar.aPagarDe(precio), anticipoMinimoDe(precio), String(precio));
});

test('explicaEntrega: recoger o envío, con $100, pieza barata completa y envío gratis desde $1,000', () => {
  const ahora = Date.parse('2026-10-31T18:00:00Z');   // sábado → viernes 6 de noviembre
  assert.equal(apartar.explicaEntrega(25000, 'tienda', ahora), 'Pagas $100 por transferencia y el resto al recogerla. Con tu pago te la guardamos 7 días.');
  assert.equal(apartar.explicaEntrega(6000, 'tienda', ahora), 'Pagas $60 por transferencia y pasas por ella a Soledad.');
  assert.equal(apartar.explicaEntrega(25000, 'envio', ahora),
    'Pagas $100 ahora y abonas el resto ($249, con envío de $99); cada abono te da 7 días más. Cuando el pago esté completo sale el viernes (si fuera hoy, el 6 de noviembre).');
  assert.match(apartar.explicaEntrega(150000, 'envio', ahora), /el resto \(\$1,400, el envío es gratis\)/);
  assert.match(apartar.explicaEntrega(6000, 'envio', ahora), /^Pagas \$60 ahora y abonas el resto \(\$99, con envío de \$99\)/);
});

test('WhatsApp: «Pagué el apartado P-folio» y la petición de datos; clabeDe encuentra 18 dígitos sueltos o separados', () => {
  assert.equal(apartar.enlaceWhatsApp(apartar.mensajePague(12)), 'https://wa.me/524445437754?text=Pagu%C3%A9%20el%20apartado%20P-12');
  assert.match(decodeURIComponent(apartar.enlaceWhatsApp(apartar.mensajeDatos(12))), /P-12.*datos para transferir/);
  const clabe = '9'.repeat(18);   // sintética: el repositorio es público y no lleva cuentas reales
  assert.equal(apartar.clabeDe(`Banco de prueba\nCLABE ${clabe}\nTitular de prueba`), clabe);
  assert.equal(apartar.clabeDe(`CLABE: ${'9'.repeat(3)} ${'9'.repeat(14)} ${'9'}`), clabe);
  assert.equal(apartar.clabeDe(`CLABE ${'9'.repeat(3)}-${'9'.repeat(14)}-9`), clabe);
  assert.equal(apartar.clabeDe('9'.repeat(17)), '');
  assert.equal(apartar.clabeDe('9'.repeat(19)), '');
  assert.equal(apartar.clabeDe(null), '');
  assert.equal(apartar.horasHasta('2026-11-01T12:00:00Z', Date.parse('2026-10-31T12:30:00Z')), 24);
  assert.equal(apartar.horasHasta('2026-11-01T12:00:00Z', Date.parse('2026-11-01T11:59:00Z')), 1);
});

test('portal.html trae todo lo que apartar.js busca, y ni el HTML ni el JS llevan una CLABE', () => {
  const html = readFileSync('public/portal.html', 'utf8');
  const js = readFileSync('public/apartar.js', 'utf8');
  const clases = new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(' ')));
  const selectores = [...js.matchAll(/\bq\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(selectores.length > 20);
  // La vista de cobro (#1318) es opcional y solo del sitio (check_site_monedero.cjs la pide ahí): el portal sigue yendo a Mercado Pago.
  for (const sel of new Set(selectores)) assert.ok(clases.has(sel.slice(1)) || sel.startsWith('.cobro-') || sel === '.apartar-cobro', sel);
  assert.match(html, /id="apartar-dialogo"/);
  // «Recoger en tienda» llega preseleccionada y la otra opción es el envío a domicilio.
  assert.match(html, /<input type="radio" name="apartar-entrega" value="tienda" checked>\s*<span><b>Recoger en tienda<\/b>/);
  assert.match(html, /<input type="radio" name="apartar-entrega" value="envio">\s*<span><b>Envío a domicilio<\/b>/);
  assert.match(html, /<legend>¿Cómo la recibes\?<\/legend>/);
  assert.match(html, /Regístrate en un minuto para apartar aquí, o escríbenos por WhatsApp\./);
  for (const texto of [html, js, readFileSync('public/portal.js', 'utf8'), readFileSync('public/carrito.js', 'utf8')]) assert.ok(!/\d{18}/.test(texto.replace(/[\s-]/g, '')), 'hay 18 dígitos seguidos');
  // La ficha (#681): «Comprar ya» primario, «Agregar al carrito» secundario y «¿Dudas?» como enlace a WhatsApp; «Lo quiero» ya no es botón.
  assert.match(html, /<button class="ficha-comprar" type="button" hidden>Comprar ya<\/button>/);
  assert.match(html, /<button class="ficha-carrito" type="button" hidden>Agregar al carrito<\/button>/);
  assert.match(html, /<a class="ficha-sec ficha-dudas" href="https:\/\/wa\.me\/524445437754" target="_blank" rel="noopener">¿Dudas\? Pregunta por WhatsApp<\/a>/);
  assert.doesNotMatch(html, /ficha-quiero|ficha-apartar|>Lo quiero</);
});

/** Un DOM mínimo: cada selector es un nodo con lo que apartar.js toca. */
/** `faltan`: los nodos que la página no trae (la hoja de eldolaron.com, #1316). */
function dominio(faltan: string[] = []) {
  const nodos = new Map<string, any>();
  const nodo = (sel: string) => {
    if (!nodos.has(sel)) nodos.set(sel, { sel, hidden: false, textContent: '', href: '', disabled: false, dataset: {} as Record<string, string>, hijos: [] as any[],
      oyentes: {} as Record<string, (e: any) => any>, addEventListener(tipo: string, f: (e: any) => any) { this.oyentes[tipo] = f; }, focus() {},
      replaceChildren(...hijos: any[]) { this.hijos = hijos; }, attrs: {} as Record<string, string>,
      setAttribute(k: string, v: string) { this.attrs[k] = v; }, removeAttribute(k: string) { delete this.attrs[k]; } });
    return nodos.get(sel);
  };
  const radios = [{ value: 'tienda', checked: true, ...{ oyentes: {} as any, addEventListener(t: string, f: any) { this.oyentes[t] = f; } } },
    { value: 'envio', checked: false, ...{ oyentes: {} as any, addEventListener(t: string, f: any) { this.oyentes[t] = f; } } }];
  const cerrar = nodo('.apartar-cerrar');
  const dialogo: any = { abierto: false, oyentes: {} as Record<string, () => void>,
    querySelector: (sel: string) => (faltan.includes(sel) ? null : nodo(sel)), querySelectorAll: (sel: string) => (sel.startsWith('input') ? radios : [cerrar]),
    addEventListener(tipo: string, f: () => void) { this.oyentes[tipo] = f; }, showModal() { this.abierto = true; }, close() { this.abierto = false; this.oyentes.close?.(); } };
  const eventos: string[] = [];
  // navigator es un getter en Node reciente: se redefine en vez de asignar.
  const poner = (nombre: string, valor: unknown) => Object.defineProperty(globalThis, nombre, { value: valor, configurable: true, writable: true });
  const elemento = (tag: string) => ({ tag, className: '', textContent: '', hijos: [] as any[], append(...h: any[]) { this.hijos.push(...h); } });
  poner('document', { getElementById: (id: string) => (id === 'apartar-dialogo' ? dialogo : null), createElement: elemento });
  poner('navigator', { sendBeacon: (_ruta: string, cuerpo: string) => { eventos.push(JSON.parse(cuerpo)); return true; } });
  const enviar = async () => { await nodo('.apartar-form').oyentes.submit({ preventDefault() {} }); };
  const vista = () => ['invitado', 'form', 'listo', 'vacio'].filter((v) => !nodo(`.apartar-${v}`).hidden);
  // Los renglones del resumen: «nombre · precio».
  const renglones = () => nodo('.apartar-piezas').hijos.map((li: any) => `${li.hijos[0].textContent} · ${li.hijos[1].textContent}`);
  return { dialogo, nodo, radios, eventos, enviar, vista, renglones };
}

const PIEZA = { codigo: 'ED-000123', nombre: 'Chamarra Levis', precio: 25000, foto: '/api/catalogo/foto/ED-000123' };
const OTRA = { codigo: 'ED-000124', nombre: 'Blusa floral', precio: 4000, foto: '/api/catalogo/foto/ED-000124' };
const TERCERA = { codigo: 'ED-000125', nombre: 'Tenis Nike', precio: 60000, foto: '/api/catalogo/foto/ED-000125' };
const RESPUESTA = (extra: Record<string, unknown> = {}) => ({
  pedido: { folio: 7, vence_en: new Date(Date.now() + 24 * 3_600_000).toISOString(), entrega: 'tienda', envio: 0, subtotal: 25000, lineas: [{ codigo: 'ED-000123', nombre: 'Chamarra Levis', precio: 25000, cantidad: 1 }] },
  a_pagar: 10000, concepto: 'P-7', datos_pago: null, ...extra });

test('resumenDe: $100 por todo el pedido, el envío sale del subtotal completo y una compra de menos de $100 se paga completa', () => {
  assert.deepEqual(apartar.resumenDe(25000, 'tienda'), { subtotal: 25000, envio: 0, total: 25000, apartas: 10000, falta: 15000 });
  assert.deepEqual(apartar.resumenDe(25000, 'envio'), { subtotal: 25000, envio: 9900, total: 34900, apartas: 10000, falta: 24900 });
  // Tres piezas baratas: $100 por todo; dos de $30: se pagan completas.
  assert.deepEqual(apartar.resumenDe(12000, 'tienda'), { subtotal: 12000, envio: 0, total: 12000, apartas: 10000, falta: 2000 });
  assert.deepEqual(apartar.resumenDe(6000, 'tienda'), { subtotal: 6000, envio: 0, total: 6000, apartas: 6000, falta: 0 });
  // Dos de $600 = $1,200: el carrito junto ya tiene envío gratis aunque cada una costara menos de $1,000.
  assert.deepEqual(apartar.resumenDe(120000, 'envio'), { subtotal: 120000, envio: 0, total: 120000, apartas: 10000, falta: 110000 });
  for (const subtotal of [1, 6000, 25000, 99999, 100000, 120000])
    for (const entrega of ['tienda', 'envio'] as const) {
      const r = apartar.resumenDe(subtotal, entrega);
      assert.equal(r.apartas, anticipoMinimoDe(subtotal));
      assert.equal(r.envio, entrega === 'envio' ? envioDe(subtotal) : 0);
    }
  assert.equal(apartar.textoEnvio(25000, Date.parse('2026-10-31T18:00:00Z')), '$99 (gratis desde $1,000) · sale el viernes 6 de noviembre');
  assert.equal(apartar.textoEnvio(120000, Date.parse('2026-10-31T18:00:00Z')), 'Gratis · sale el viernes 6 de noviembre');
  // Plural: las mismas frases hablan de «ellas» cuando son varias.
  assert.equal(apartar.explicaEntrega(6000, 'tienda', Date.now(), 2), 'Pagas $60 por transferencia y pasas por ellas a Soledad.');
  assert.match(apartar.explicaEntrega(25000, 'tienda', Date.now(), 3), /el resto al recogerlas\. Con tu pago te las guardamos 7 días\.$/);
});

test('hoja sin sesión: avisa que registrarse toma un minuto, ofrece WhatsApp con las piezas y el registro las recuerda', async () => {
  const d = dominio();
  const registros: string[][] = [];
  const hoja = apartar.iniciarApartar({ api: async () => { throw new Error('no debe llamarse'); }, estaListo: () => false, irAAcceso: (c: string[]) => registros.push(c) });
  hoja.abrir([PIEZA]);
  assert.deepEqual(d.vista(), ['invitado']);
  assert.equal(d.dialogo.abierto, true);
  assert.equal(d.nodo('.apartar-titulo').textContent, 'Apartar');
  assert.deepEqual(d.renglones(), ['Chamarra Levis · $250']);
  assert.equal(d.nodo('.apartar-whatsapp').href, 'https://wa.me/524445437754?text=Quiero%20producto%20ED-000123');
  d.nodo('.apartar-registrar').oyentes.click();
  assert.deepEqual(registros, [['ED-000123']]);
  assert.equal(d.dialogo.abierto, false);
  // Varias piezas: un solo mensaje con todos los códigos y el registro las guarda todas.
  hoja.abrir([PIEZA, OTRA]);
  assert.equal(decodeURIComponent(d.nodo('.apartar-whatsapp').href), 'https://wa.me/524445437754?text=Quiero estos productos: ED-000123, ED-000124');
  d.nodo('.apartar-registrar').oyentes.click();
  assert.deepEqual(registros[1], ['ED-000123', 'ED-000124']);
});

test('«Comprar ya»: resumen con recoger preseleccionado, $100 y lo que falta; el envío cambia el total; el reintento conserva el UUID', async () => {
  const d = dominio();
  const llamadas: any[] = [];
  let fallar: any = new TypeError('Failed to fetch');
  let terminado = 0;
  const apartadas: string[][] = [];
  const pagos: unknown[] = [];
  const hoja = apartar.iniciarApartar({
    api: async (ruta: string, cuerpo: any) => { llamadas.push({ ruta, ...cuerpo }); if (fallar) throw fallar; return RESPUESTA({ datos_pago: `Banco de prueba\nCLABE ${'9'.repeat(18)}\nTitular de prueba` }); },
    estaListo: () => true, irAAcceso: () => {}, alTerminar: () => { terminado++; }, alApartar: (c: string[]) => apartadas.push(c), alPagar: (info: unknown) => { pagos.push(info); } });
  hoja.abrir([PIEZA]);
  assert.deepEqual(d.vista(), ['form']);
  assert.equal(d.radios[0].checked, true);   // «Recoger en tienda» preseleccionada
  assert.deepEqual(d.renglones(), ['Chamarra Levis · $250']);
  assert.equal(d.nodo('.apartar-total').textContent, 'Total $250');
  assert.equal(d.nodo('.apartar-apartas').textContent, 'Apartas con $100');
  assert.equal(d.nodo('.apartar-falta').textContent, 'Falta por pagar $150 al recoger.');
  assert.equal(d.nodo('.apartar-enviar').textContent, 'Apartar por $100');
  assert.match(d.nodo('.apartar-explica').textContent, /^Pagas \$100 por transferencia y el resto al recogerla/);
  assert.match(d.nodo('.apartar-envio-costo').textContent, /^\$99 \(gratis desde \$1,000\) · sale el viernes /);
  d.radios[0].checked = false; d.radios[1].checked = true;
  d.radios[1].oyentes.change();
  assert.equal(d.nodo('.apartar-total').textContent, 'Total $349');
  assert.equal(d.nodo('.apartar-desglose').textContent, 'Piezas $250 + envío $99');
  assert.equal(d.nodo('.apartar-falta').textContent, 'Falta por pagar $249 antes del envío.');
  assert.match(d.nodo('.apartar-explica').textContent, /^Pagas \$100 ahora y abonas el resto/);

  await d.enviar();   // se cae la red
  assert.match(d.nodo('.apartar-error').textContent, /No pudimos conectar.*no se aparta dos veces/);
  assert.equal(d.nodo('.apartar-enviar').disabled, false);
  fallar = null;
  await d.enviar();   // reintento: mismo UUID
  assert.equal(llamadas.length, 2);
  assert.equal(llamadas[0].id, llamadas[1].id);
  assert.match(llamadas[0].id, /^[0-9a-f-]{36}$/);
  assert.deepEqual([llamadas[1].ruta, llamadas[1].codigos, llamadas[1].entrega], ['apartar', ['ED-000123'], 'envio']);
  assert.deepEqual(Object.keys(llamadas[1]).sort(), ['codigos', 'entrega', 'id', 'ruta']);   // nada de precio, teléfono ni nombre
  assert.deepEqual(d.vista(), ['listo']);
  assert.equal(d.nodo('.apartar-titulo').textContent, '¡Apartada!');
  assert.equal(d.nodo('.apartar-folio').textContent, 'Folio P-7');
  assert.equal(d.nodo('.apartar-monto').textContent, '$100');
  assert.equal(d.nodo('.apartar-concepto').textContent, 'P-7');
  assert.match(d.nodo('.apartar-vence').textContent, /para pagar\. Si no, la pieza vuelve a la venta\.$/);
  assert.equal(d.nodo('.apartar-con-datos').hidden, false);
  assert.equal(d.nodo('.apartar-sin-datos').hidden, true);
  assert.equal(d.nodo('.apartar-copiar-clabe').hidden, false);
  assert.equal(d.nodo('.apartar-copiar-clabe').dataset.clabe, '9'.repeat(18));
  assert.equal(d.nodo('.apartar-pague-wa').href, 'https://wa.me/524445437754?text=Pagu%C3%A9%20el%20apartado%20P-7');
  assert.deepEqual(apartadas, [['ED-000123']]);   // el carrito la saca
  // «Ya pagué» abre la hoja de pago con lo que respondió el servidor (#670).
  d.nodo('.apartar-pague').oyentes.click();
  assert.deepEqual(pagos, [{ folio: 7, nombre: 'Chamarra Levis', monto: 10000, concepto: 'P-7', datos_pago: `Banco de prueba
CLABE ${'9'.repeat(18)}
Titular de prueba` }]);
  // «Comprar ya» mide apartado_portal y no carrito_apartar.
  assert.deepEqual(d.eventos, [{ evento: 'apartado_portal', codigo: 'ED-000123', origen: 'portal' }]);
  d.nodo('.apartar-cerrar').oyentes.click();
  assert.equal(terminado, 1);

  // Otra pieza: UUID nuevo.
  hoja.abrir([{ ...PIEZA, codigo: 'ED-000124' }]);
  await d.enviar();
  assert.notEqual(llamadas[2].id, llamadas[1].id);
});

test('carrito: varias piezas en un resumen, un solo pedido con todos los códigos, mide cada una y el servidor manda lo que se cobra', async () => {
  const d = dominio();
  const llamadas: any[] = [];
  const hoja = apartar.iniciarApartar({
    api: async (ruta: string, cuerpo: any) => { llamadas.push({ ruta, ...cuerpo });
      return RESPUESTA({ pedido: { folio: 8, vence_en: new Date(Date.now() + 24 * 3_600_000).toISOString(), entrega: 'tienda', envio: 0, subtotal: 89000,
        lineas: [PIEZA, OTRA, TERCERA].map(({ codigo, nombre, precio }) => ({ codigo, nombre, precio, cantidad: 1 })) }, concepto: 'P-8' }); },
    estaListo: () => true, irAAcceso: () => {} });
  hoja.abrir([PIEZA, OTRA, TERCERA], 'carrito');
  assert.deepEqual(d.renglones(), ['Chamarra Levis · $250', 'Blusa floral · $40', 'Tenis Nike · $600']);
  assert.equal(d.nodo('.apartar-total').textContent, 'Total $890');
  assert.equal(d.nodo('.apartar-apartas').textContent, 'Apartas con $100');
  assert.equal(d.nodo('.apartar-falta').textContent, 'Falta por pagar $790 al recoger.');
  await d.enviar();
  assert.deepEqual(llamadas.map((l) => l.codigos), [['ED-000123', 'ED-000124', 'ED-000125']]);
  assert.equal(d.nodo('.apartar-titulo').textContent, '¡Apartadas!');
  assert.match(d.nodo('.apartar-vence').textContent, /Si no, las piezas vuelven a la venta\.$/);
  assert.deepEqual(d.eventos.map((e: any) => [e.evento, e.codigo]), [
    ['apartado_portal', 'ED-000123'], ['carrito_apartar', 'ED-000123'], ['apartado_portal', 'ED-000124'], ['carrito_apartar', 'ED-000124'],
    ['apartado_portal', 'ED-000125'], ['carrito_apartar', 'ED-000125']]);
});

test('carrito: si el servidor dice que una ya no está, se quita del resumen y del carrito, se avisa cuál y se reintenta con las demás', async () => {
  const d = dominio();
  const llamadas: any[] = [];
  const agotadas: string[][] = [];
  let respuesta: any = Object.assign(new Error('Una pieza ya no está disponible.'), { status: 409, datos: { no_disponibles: ['ED-000124'] } });
  const hoja = apartar.iniciarApartar({ api: async (_r: string, cuerpo: any) => { llamadas.push(cuerpo); if (respuesta instanceof Error) throw respuesta; return respuesta; },
    estaListo: () => true, irAAcceso: () => {}, alAgotarse: (c: string[]) => agotadas.push(c) });
  hoja.abrir([PIEZA, OTRA], 'carrito');
  await d.enviar();
  assert.deepEqual(agotadas, [['ED-000124']]);
  assert.deepEqual(d.renglones(), ['Chamarra Levis · $250']);
  assert.match(d.nodo('.apartar-error').textContent, /^Se vendió Blusa floral y la quitamos de tu pedido\. Revisa el total y vuelve a apartar\.$/);
  assert.equal(d.nodo('.apartar-total').textContent, 'Total $250');
  assert.deepEqual(d.vista(), ['form']);
  assert.deepEqual(d.eventos, []);
  respuesta = RESPUESTA();
  await d.enviar();
  // Otro conjunto de piezas = otro UUID, y ya sin la agotada.
  assert.notEqual(llamadas[0].id, llamadas[1].id);
  assert.deepEqual(llamadas[1].codigos, ['ED-000123']);
  assert.deepEqual(d.vista(), ['listo']);
  // Si ya no queda ninguna, la hoja lo dice y no ofrece apartar.
  const d2 = dominio();
  respuesta = Object.assign(new Error('x'), { status: 409, datos: { no_disponibles: ['ED-000123'] } });
  const sola = apartar.iniciarApartar({ api: async () => { throw respuesta; }, estaListo: () => true, irAAcceso: () => {} });
  sola.abrir([PIEZA]);
  await d2.enviar();
  assert.deepEqual(d2.vista(), ['vacio']);
  assert.equal(d2.nodo('.apartar-titulo').textContent, 'Ya no están disponibles');
});

test('hoja con sesión: sin datos de pago ofrece pedirlos; un 409 del servidor (el tope) se muestra y deja volver a intentar', async () => {
  const d = dominio();
  let respuesta: any = Object.assign(new Error('Ya tienes 3 apartados sin pago. Paga o cancela alguno para apartar otra pieza.'), { status: 409, datos: { error: 'x' } });
  const hoja = apartar.iniciarApartar({ api: async () => { if (respuesta instanceof Error) throw respuesta; return respuesta; }, estaListo: () => true, irAAcceso: () => {} });
  hoja.abrir([PIEZA]);
  await d.enviar();
  assert.equal(d.nodo('.apartar-error').textContent, 'Ya tienes 3 apartados sin pago. Paga o cancela alguno para apartar otra pieza.');
  assert.deepEqual(d.vista(), ['form']);
  assert.deepEqual(d.renglones(), ['Chamarra Levis · $250']);   // un 409 sin no_disponibles no quita nada
  assert.deepEqual(d.eventos, []);
  respuesta = RESPUESTA();
  await d.enviar();
  assert.equal(d.nodo('.apartar-con-datos').hidden, true);
  assert.equal(d.nodo('.apartar-sin-datos').hidden, false);
  assert.match(decodeURIComponent(d.nodo('.apartar-pedir-datos').href), /P-7.*datos para transferir/);
});

test('¿Dónde recoges? (#800): manda recoge_en, el resumen nombra la tienda, el envío esconde el selector y la ubicación dice dónde está la pieza', async () => {
  const d = dominio();
  const llamadas: any[] = [];
  const hoja = apartar.iniciarApartar({ api: async (ruta: string, cuerpo: any) => { llamadas.push({ ruta, ...cuerpo }); return RESPUESTA(); },
    estaListo: () => true, irAAcceso: () => {}, alTerminar: () => {}, alApartar: () => {}, alPagar: () => {} });
  const recoge = d.nodo('.apartar-recoge');
  recoge.value = 'salk'; recoge.selectedOptions = [{ textContent: 'Avenida Salk' }];
  hoja.abrir([OTRA]);
  assert.match(d.nodo('.apartar-explica').textContent, /pasas por ella a Avenida Salk\.$/);
  assert.equal(d.nodo('.apartar-recoge-bloque').hidden, false);
  await d.enviar();
  assert.equal(llamadas[0].recoge_en, 'salk');
  assert.equal(llamadas[0].entrega, 'tienda');
  d.radios[0].checked = false; d.radios[1].checked = true;
  d.radios[1].oyentes.change();
  assert.equal(d.nodo('.apartar-recoge-bloque').hidden, true, 'un envío sale de Soledad: no se elige tienda');
  // Sin el campo `lista` (servidor anterior) no se dice nada; con él, solo nombres de tienda.
  assert.equal(apartar.textoUbicacion({ entrega: 'tienda', lineas: [{ nombre: 'X' }] }), '');
  const base = { entrega: 'tienda', recoge_en_nombre: 'Coronel Romero' };
  assert.equal(apartar.textoUbicacion({ ...base, lineas: [{ lista: true, tienda_nombre: 'Coronel Romero' }] }), 'Tu pieza ya está en Coronel Romero.');
  assert.equal(apartar.textoUbicacion({ ...base, lineas: [{ lista: false, tienda_nombre: 'Avenida Salk' }] }),
    'Tu pieza está en Avenida Salk: llega a Coronel Romero en 24 horas desde tu pago y te avisamos.');
});

test('los textos de apartados usan la tienda del pedido (las opciones de «¿Dónde recoges?» salen de /api/portal/config: portal.test.ts)', async () => {
  const { estadoApartado, detalleApartado } = await import('../public/apartados.js');
  const ahora = Date.parse('2026-11-14T18:00:00Z');
  const pedido = { estado: 'apartado', entrega: 'tienda', saldo: 10000, subtotal: 25000, envio: 0, faltante: 15000, vence_en: '2026-11-20T18:00:00Z',
    recoge_en_nombre: 'Coronel Romero', lista_para_entregar: false, lineas: [{ lista: false, tienda_nombre: 'Avenida Salk' }] };
  assert.match(estadoApartado(pedido, ahora).texto, /Pago recibido · tu pieza llega a Coronel Romero en 24 horas desde tu pago; te avisamos/);
  assert.match(estadoApartado({ ...pedido, lista_para_entregar: true }, ahora).texto, /Listo para recoger/);
  assert.match(estadoApartado({ ...pedido, lista_para_entregar: undefined }, ahora).texto, /Listo para recoger/, 'un servidor anterior no manda el campo');
  assert.match(detalleApartado(pedido, ahora).join(' '), /Recógela en Coronel Romero antes del/);
  assert.match(detalleApartado({ ...pedido, recoge_en_nombre: undefined }, ahora).join(' '), /Recógela en Soledad antes del/);
});

test('HTML viejo en caché con el script nuevo (#800): sin los nodos de «¿Dónde recoges?» se aparta como antes, sin recoge_en y con Soledad', async () => {
  const d = dominio();
  const consulta = d.dialogo.querySelector;
  d.dialogo.querySelector = (sel: string) => (sel === '.apartar-recoge' || sel === '.apartar-recoge-bloque' ? null : consulta(sel));
  const llamadas: any[] = [];
  const hoja = apartar.iniciarApartar({ api: async (ruta: string, cuerpo: any) => { llamadas.push({ ruta, ...cuerpo }); return RESPUESTA(); },
    estaListo: () => true, irAAcceso: () => {}, alTerminar: () => {}, alApartar: () => {}, alPagar: () => {} });
  hoja.abrir([OTRA]);
  assert.match(d.nodo('.apartar-explica').textContent, /pasas por ella a Soledad\.$/);
  d.radios[0].checked = false; d.radios[1].checked = true;
  d.radios[1].oyentes.change();
  d.radios[0].checked = true; d.radios[1].checked = false;
  await d.enviar();
  assert.deepEqual(Object.keys(llamadas[0]).sort(), ['codigos', 'entrega', 'id', 'ruta']);
});

/* ---------- pago con tarjeta (#1118, Tarea 11) ---------- */

const CONTACTO = { nombre: 'Ana Prueba', correo: 'ana@ejemplo.com', telefono: '4445550123', direccion: '', entrega: 'tienda' as const };

test('validarContacto: nombre vacío, correo sin @, teléfono de 9 dígitos y envío sin dirección devuelven su campo; todo bien → null', () => {
  assert.equal(apartar.validarContacto(CONTACTO), null);
  assert.equal(apartar.validarContacto({ ...CONTACTO, nombre: '   ' })?.campo, 'nombre');
  assert.equal(apartar.validarContacto({ ...CONTACTO, nombre: 'x'.repeat(81) })?.campo, 'nombre');
  assert.equal(apartar.validarContacto({ ...CONTACTO, correo: 'ana.ejemplo.com' })?.campo, 'correo');
  assert.equal(apartar.validarContacto({ ...CONTACTO, correo: 'a@b' })?.campo, 'correo');
  assert.equal(apartar.validarContacto({ ...CONTACTO, correo: `${'x'.repeat(250)}@ej.com` })?.campo, 'correo');
  assert.equal(apartar.validarContacto({ ...CONTACTO, telefono: '444555012' })?.campo, 'telefono');
  assert.equal(apartar.validarContacto({ ...CONTACTO, entrega: 'envio' })?.campo, 'direccion');
  assert.equal(apartar.validarContacto({ ...CONTACTO, entrega: 'envio', direccion: 'Calle corta 1' })?.campo, 'direccion');
  assert.equal(apartar.validarContacto({ ...CONTACTO, entrega: 'envio', direccion: 'x'.repeat(301) })?.campo, 'direccion');
  assert.equal(apartar.validarContacto({ ...CONTACTO, entrega: 'envio', direccion: 'Calle Hidalgo 129, Centro, Soledad, SLP, 78430' }), null);
  // Cada falla trae el mismo texto que el servidor, para que el cliente lea lo mismo con red o sin ella.
  assert.equal(apartar.validarContacto({ ...CONTACTO, telefono: '1' })?.error, 'Tu WhatsApp debe tener 10 dígitos.');
  assert.equal(apartar.validarContacto({ ...CONTACTO, correo: '' })?.error, 'Revisa tu correo: ahí te mandamos tu ticket.');
  // Con recoger en tienda la dirección no se pide ni se valida.
  assert.equal(apartar.validarContacto({ ...CONTACTO, direccion: 'lo que sea' }), null);
});

test('telefonoDe y CORREO_VALIDO de apartar.js siguen las mismas reglas que el servidor (pedidos.ts y correo-cliente.ts)', async () => {
  const { telefonoDe } = await import('./pedidos.ts');
  const { CORREO_VALIDO } = await import('./correo-cliente.ts');
  for (const valor of ['4445550123', '444 555 0123', '+52 444 555 0123', '524445550123', '44455501', '44455501234', '', null, undefined, 4445550123])
    assert.equal(apartar.telefonoDe(valor), telefonoDe(valor), String(valor));
  for (const correo of ['ana@ejemplo.com', 'a@b.co', 'a@b', 'sin-arroba.com', 'a b@c.com', '@c.com', 'a@@c.com', `${'x'.repeat(65)}@c.com`, 'a@c.c'])
    assert.equal(apartar.CORREO_VALIDO.test(correo), CORREO_VALIDO.test(correo), correo);
});

test('cuerpoCompra arma { id, codigos, entrega, recoge_en, nombre, telefono, correo, direccion } y textoTarjeta dice el total', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(apartar.cuerpoCompra(id, ['ED-000123'], 'tienda', 'salk', { ...CONTACTO, nombre: '  Ana   Prueba ', correo: ' ANA@Ejemplo.com ', telefono: '444 555 0123' }),
    { id, codigos: ['ED-000123'], entrega: 'tienda', recoge_en: 'salk', nombre: 'Ana Prueba', telefono: '4445550123', correo: 'ana@ejemplo.com', direccion: '' });
  // Envío: sin recoge_en (sale de Soledad) y con la dirección; recoger: la dirección no viaja aunque el campo la traiga.
  const dir = 'Calle Hidalgo 129, Centro, Soledad, SLP, 78430';
  assert.deepEqual(apartar.cuerpoCompra(id, ['ED-000123', 'ED-000124'], 'envio', 'salk', { ...CONTACTO, entrega: 'envio', direccion: ` ${dir} ` }),
    { id, codigos: ['ED-000123', 'ED-000124'], entrega: 'envio', recoge_en: '', nombre: 'Ana Prueba', telefono: '4445550123', correo: 'ana@ejemplo.com', direccion: dir });
  assert.equal(apartar.cuerpoCompra(id, ['ED-000123'], 'tienda', '', { ...CONTACTO, direccion: dir }).direccion, '');
  assert.equal(apartar.textoTarjeta(45000), 'Pagar $450 con tarjeta');
  assert.equal(apartar.textoTarjeta(34900), 'Pagar $349 con tarjeta');
});

test('portal.html: el formulario del invitado usa los tipos nativos, labels reales y los topes del servidor', () => {
  const html = readFileSync('public/portal.html', 'utf8');
  const form = html.match(/<form class="apartar-contacto"[\s\S]*?<\/form>/)![0];
  const campo = (id: string) => form.match(new RegExp(`<(?:input|textarea)[^>]*id="${id}"[^>]*>`))![0];
  for (const id of ['contacto-nombre', 'contacto-correo', 'contacto-telefono', 'contacto-direccion'])
    assert.match(form, new RegExp(`<label for="${id}">`), `${id} lleva su label`);
  assert.match(campo('contacto-nombre'), /autocomplete="name"/);
  assert.match(campo('contacto-nombre'), /maxlength="80"/);
  assert.match(campo('contacto-correo'), /type="email"/);
  assert.match(campo('contacto-correo'), /inputmode="email"/);
  assert.match(campo('contacto-correo'), /autocomplete="email"/);
  assert.match(campo('contacto-correo'), /maxlength="254"/);
  assert.match(campo('contacto-telefono'), /type="tel"/);
  assert.match(campo('contacto-telefono'), /inputmode="numeric"/);
  assert.match(campo('contacto-telefono'), /autocomplete="tel-national"/);
  // Un autollenado con lada y formato («+52 (444) 555-0123», 18 caracteres) cabe entero: el servidor se queda con los dígitos.
  assert.ok(Number(/maxlength="(\d+)"/.exec(campo('contacto-telefono'))![1]) >= '+52 (444) 555-0123'.length);
  assert.match(form, /<textarea[^>]*id="contacto-direccion"[^>]*autocomplete="street-address"[^>]*maxlength="300"/);
  assert.match(form, /Mercado Pago/);
  assert.match(form, /30 minutos/);
  // Antes de «Ir a pagar» dice qué pasa si falta una pieza y enlaza la política de privacidad, en una sección que sí existe en el sitio.
  const antes = form.slice(0, form.indexOf('contacto-enviar'));
  assert.match(antes, /Si alguna no aparece, te reembolsamos su precio/);
  const ancla = /href="https:\/\/eldolaron\.com\/politica-de-privacidad#([\w-]+)"/.exec(antes);
  assert.ok(ancla, 'enlaza la política de privacidad');
  assert.ok(readFileSync('../site/public/politica-de-privacidad.html', 'utf8').includes(`<section id="${ancla[1]}">`), ancla[1]);
  // El botón de tarjeta vive en el resumen, oculto hasta que la config diga que hay pago en línea.
  assert.match(html, /<button class="apartar-tarjeta" type="button" hidden>/);
  assert.match(html, /<form class="apartar-contacto" hidden novalidate>/);
});

const poner = (nombre: string, valor: unknown) => Object.defineProperty(globalThis, nombre, { value: valor, configurable: true, writable: true });
const SOCIO = { nombre: 'Ana Socia', telefono: '+524445550123' };

/** El navegador de mentira de la compra con tarjeta: fetch, localStorage (`guardado`), sessionStorage (`sesion`) y location. `responder` encola lo que contesta el servidor. */
function navegador() {
  const llamadas: any[] = [], guardado: Record<string, string> = {}, sesion: Record<string, string> = {}, destino = { href: '' };
  const cola: any[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: any) => {
    llamadas.push(init?.body ? { url, ...JSON.parse(init.body) } : { url, consulta: true });   // sin cuerpo = GET del ticket guardado
    const r = cola.shift();
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.cuerpo), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  poner('localStorage', { setItem: (k: string, v: string) => { guardado[k] = v; }, getItem: (k: string) => guardado[k] ?? null, removeItem: (k: string) => { delete guardado[k]; } });
  poner('sessionStorage', { setItem: (k: string, v: string) => { sesion[k] = v; }, getItem: (k: string) => sesion[k] ?? null, removeItem: (k: string) => { delete sesion[k]; } });
  poner('location', destino);
  return { llamadas, guardado, sesion, destino, responder: (...r: any[]) => cola.push(...r), restaurar: () => { globalThis.fetch = original; } };
}
const EXITO = { status: 201, cuerpo: { folio: 9, url_pago: 'https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=prueba', ticket: `/pedido/${'a'.repeat(43)}` } };
const llenar = (d: any, v: Partial<typeof CONTACTO>) => {
  d.nodo('.contacto-nombre').value = v.nombre ?? CONTACTO.nombre; d.nodo('.contacto-correo').value = v.correo ?? CONTACTO.correo;
  d.nodo('.contacto-telefono').value = v.telefono ?? CONTACTO.telefono; d.nodo('.contacto-direccion').value = v.direccion ?? '';
};
const enviarContacto = (d: any) => d.nodo('.apartar-contacto').oyentes.submit({ preventDefault() {} });
const vistaCon = (d: any) => ['invitado', 'form', 'contacto', 'cobro', 'listo', 'vacio'].filter((v) => !d.nodo(`.apartar-${v}`).hidden);

test('pago_tarjeta false: el resumen es el de hoy; el botón de tarjeta y el formulario quedan ocultos y el invitado ve su hoja de siempre', () => {
  const d = dominio();
  const hoja = apartar.iniciarApartar({ api: async () => { throw new Error('no debe llamarse'); }, estaListo: () => true, irAAcceso: () => {}, conTarjeta: () => false, datosSocio: () => SOCIO });
  hoja.abrir([PIEZA]);
  assert.deepEqual(vistaCon(d), ['form']);
  assert.equal(d.nodo('.apartar-tarjeta').hidden, true);
  assert.equal(d.nodo('.apartar-tarjeta-nota').hidden, true);
  assert.equal(d.nodo('.apartar-contacto').hidden, true);
  assert.equal(d.nodo('.apartar-otras').hidden, true);
  assert.equal(d.nodo('.apartar-transferencia').hidden, false);
  assert.equal(d.nodo('.apartar-enviar').hidden, false);
  assert.equal(d.nodo('.apartar-enviar').textContent, 'Apartar por $100');
  assert.equal(d.nodo('.apartar-form').dataset.tarjeta, undefined);
  // Sin sesión: la hoja de invitado (registro o WhatsApp), sin camino de tarjeta.
  const e = dominio();
  const invitada = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => false });
  invitada.abrir([PIEZA]);
  assert.deepEqual(vistaCon(e), ['invitado']);
  assert.equal(e.nodo('.apartar-form').hidden, true, 'el resumen, y con él la tarjeta, ni se muestra');
  // Sin la opción (portal anterior) pasa lo mismo.
  const f = dominio();
  apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {} }).abrir([PIEZA]);
  assert.deepEqual(vistaCon(f), ['invitado']);
});

test('con sesión y pago_tarjeta: «Pagar $total con tarjeta» es el botón principal, la transferencia queda debajo y el formulario trae nombre y teléfono del socio', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const hoja = apartar.iniciarApartar({ api: async () => { throw new Error('la tarjeta no usa /api/portal'); }, estaListo: () => true, irAAcceso: () => {},
      conTarjeta: () => true, datosSocio: () => SOCIO });
    hoja.abrir([PIEZA]);
    assert.deepEqual(vistaCon(d), ['form']);
    assert.equal(d.nodo('.apartar-tarjeta').hidden, false);
    assert.equal(d.nodo('.apartar-tarjeta').textContent, 'Pagar $250 con tarjeta');
    assert.equal(d.nodo('.apartar-tarjeta-nota').hidden, false);
    assert.equal(d.nodo('.apartar-enviar').hidden, false);
    assert.equal(d.nodo('.apartar-enviar').textContent, 'Apartar con $100 (transferencia)');
    assert.equal(d.nodo('.apartar-transferencia').hidden, false);
    assert.equal(d.nodo('.apartar-otras').hidden, true);
    assert.equal(typeof d.nodo('.apartar-form').dataset.tarjeta, 'string');   // el CSS la baja a botón secundario
    // El envío cambia el total del botón.
    d.radios[0].checked = false; d.radios[1].checked = true; d.radios[1].oyentes.change();
    assert.equal(d.nodo('.apartar-tarjeta').textContent, 'Pagar $349 con tarjeta');
    // Toca la tarjeta: formulario con nombre y teléfono del socio; pide correo y, por el envío, la dirección.
    d.nodo('.apartar-tarjeta').oyentes.click();
    assert.deepEqual(vistaCon(d), ['contacto']);
    assert.equal(d.nodo('.apartar-titulo').textContent, 'Pagar con tarjeta');
    assert.equal(d.nodo('.contacto-nombre').value, 'Ana Socia');
    assert.equal(d.nodo('.contacto-telefono').value, '4445550123');
    assert.equal(d.nodo('.contacto-total').textContent, 'Total $349');
    assert.equal(d.nodo('.contacto-direccion-bloque').hidden, false);
    assert.equal(d.nodo('.contacto-enviar').textContent, 'Ir a pagar $349');
    // Volver conserva el resumen; recoger en tienda esconde la dirección.
    d.nodo('.contacto-volver').oyentes.click();
    assert.deepEqual(vistaCon(d), ['form']);
    d.radios[0].checked = true; d.radios[1].checked = false; d.radios[0].oyentes.change();
    d.nodo('.apartar-tarjeta').oyentes.click();
    assert.equal(d.nodo('.contacto-direccion-bloque').hidden, true);
    assert.equal(d.nodo('.contacto-enviar').textContent, 'Ir a pagar $250');
    assert.equal(nav.llamadas.length, 0);
  } finally { nav.restaurar(); }
});

test('sin sesión y pago_tarjeta: el invitado ve el resumen con «Pagar con tarjeta», sin la transferencia, y «otras formas» lleva a registro o WhatsApp', () => {
  const d = dominio(); const nav = navegador();
  try {
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true, datosSocio: () => null });
    hoja.abrir([PIEZA, OTRA]);
    assert.deepEqual(vistaCon(d), ['form']);
    assert.deepEqual(d.renglones(), ['Chamarra Levis · $250', 'Blusa floral · $40']);
    assert.equal(d.nodo('.apartar-tarjeta').textContent, 'Pagar $290 con tarjeta');
    assert.equal(d.nodo('.apartar-transferencia').hidden, true);
    assert.equal(d.nodo('.apartar-enviar').hidden, true);
    assert.equal(d.nodo('.apartar-otras').hidden, false);
    d.nodo('.apartar-otras').oyentes.click();
    assert.deepEqual(vistaCon(d), ['invitado']);
    assert.equal(decodeURIComponent(d.nodo('.apartar-whatsapp').href), 'https://wa.me/524445437754?text=Quiero estos productos: ED-000123, ED-000124');
    // Sin socio no hay nada que prellenar: el formulario sale vacío.
    hoja.abrir([PIEZA]);
    d.nodo('.apartar-tarjeta').oyentes.click();
    assert.equal(d.nodo('.contacto-nombre').value ?? '', '');
  } finally { nav.restaurar(); }
});

test('#1316 en eldolaron.com la hoja no trae la confirmación de transferencia: compra igual, avisa qué piezas salen del carrito y Enter en el resumen va a la tarjeta', async () => {
  const d = dominio(['.apartar-listo', '.apartar-copiar-clabe', '.apartar-copiado', '.apartar-pague', '.apartar-ver']); const nav = navegador();
  const compradas: string[][] = [];
  try {
    const hoja = apartar.iniciarApartar({ estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true, alComprar: (c: string[]) => compradas.push(c) } as never);
    hoja.abrir([PIEZA]);
    d.nodo('.apartar-tarjeta').click = () => d.nodo('.apartar-tarjeta').oyentes.click();
    await d.enviar();
    assert.deepEqual(['invitado', 'form', 'contacto', 'vacio'].filter((v) => !d.nodo(`.apartar-${v}`).hidden), ['contacto']);
    nav.responder({ status: 409, cuerpo: { error: 'Ya tienes 2 pedidos esperando pago.' } });
    llenar(d, {});
    await enviarContacto(d);
    assert.deepEqual(compradas, []);   // sin pedido, el carrito se queda como está
    nav.responder(EXITO);
    await enviarContacto(d);
    assert.deepEqual([compradas, nav.destino.href], [[['ED-000123']], EXITO.cuerpo.url_pago]);
  } finally { nav.restaurar(); }
});

test('enviar el formulario: valida antes de llamar, manda el cuerpo, guarda solo la ruta del ticket, mide y va a Mercado Pago', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true });
    d.nodo('.apartar-recoge').value = 'salk';
    hoja.abrir([PIEZA]);
    d.nodo('.apartar-tarjeta').oyentes.click();
    // Correo sin arroba: error en su campo, sin red.
    llenar(d, { correo: 'ana.ejemplo.com' });
    await enviarContacto(d);
    assert.equal(nav.llamadas.length, 0);
    assert.equal(d.nodo('.contacto-correo-error').textContent, 'Revisa tu correo: ahí te mandamos tu ticket.');
    assert.equal(d.nodo('.contacto-correo').attrs['aria-invalid'], 'true');
    assert.equal(d.nodo('.contacto-nombre-error').textContent, '');
    // Bien: un solo POST con el cuerpo de la Tarea 4, y al terminar la persona está en Mercado Pago.
    nav.responder(EXITO);
    llenar(d, {});
    await enviarContacto(d);
    assert.equal(nav.llamadas.length, 1);
    assert.match(nav.llamadas[0].id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(nav.llamadas[0], { url: '/api/en-linea/comprar', id: nav.llamadas[0].id, codigos: ['ED-000123'], entrega: 'tienda', recoge_en: 'salk',
      nombre: 'Ana Prueba', telefono: '4445550123', correo: 'ana@ejemplo.com', direccion: '' });
    assert.equal(nav.destino.href, EXITO.cuerpo.url_pago);
    assert.deepEqual(nav.guardado, { 'pedidos-por-pagar': JSON.stringify([EXITO.cuerpo.ticket]) });   // solo la ruta: ni nombre, ni teléfono, ni correo
    assert.deepEqual(d.eventos, [{ evento: 'pagar_tarjeta', codigo: 'ED-000123', origen: 'portal' }]);
    assert.equal(d.nodo('.contacto-enviar').disabled, false);   // volver con «atrás» no deja el botón muerto
    assert.equal(d.nodo('.contacto-correo').attrs['aria-invalid'], undefined, 'se limpia al reintentar');
  } finally { nav.restaurar(); }
});

test('el doble toque no manda dos pedidos y un reintento sin respuesta usa el mismo id; tras 502, 503 o 409 el siguiente intento usa otro', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true });
    hoja.abrir([PIEZA]);
    d.nodo('.apartar-tarjeta').oyentes.click();
    llenar(d, {});
    // Doble toque: el botón queda deshabilitado mientras la petición vuela.
    const delServidor = globalThis.fetch;
    let soltar!: (r: unknown) => void;
    globalThis.fetch = (async (...a: [any, any]) => { await new Promise((r) => { soltar = r; }); return delServidor(...a); }) as typeof fetch;
    nav.responder(EXITO);
    const primero = enviarContacto(d);
    assert.equal(d.nodo('.contacto-enviar').disabled, true);
    soltar(null); await primero;
    globalThis.fetch = delServidor;
    assert.equal(nav.llamadas.length, 1);
    assert.equal(d.nodo('.contacto-enviar').disabled, false);

    // Se cae la red (dos veces): mismo id. Un 502: id nuevo. Un 503: id nuevo. Un 409 de tope: id nuevo.
    nav.llamadas.length = 0; nav.destino.href = '';
    nav.responder(new TypeError('Failed to fetch'), new TypeError('Failed to fetch'),
      { status: 502, cuerpo: { error: 'No pudimos abrir el pago. Intenta de nuevo.' } },
      { status: 503, cuerpo: { error: 'Servicio no disponible.' } },
      { status: 409, cuerpo: { error: 'Ya tienes 2 pedidos esperando pago. Págalos o espera 30 minutos a que se liberen.' } }, EXITO);
    await enviarContacto(d);
    assert.match(d.nodo('.contacto-error').textContent, /No pudimos conectar.*no se hace el pedido dos veces/);
    await enviarContacto(d);
    await enviarContacto(d);
    assert.equal(d.nodo('.contacto-error').textContent, 'No pudimos abrir el pago. Intenta de nuevo.');
    await enviarContacto(d);
    assert.equal(d.nodo('.contacto-error').textContent, 'Servicio no disponible.');
    await enviarContacto(d);
    assert.match(d.nodo('.contacto-error').textContent, /^Ya tienes 2 pedidos esperando pago/);
    assert.deepEqual(vistaCon(d), ['contacto']);   // el formulario sigue ahí con lo escrito
    await enviarContacto(d);
    const ids = nav.llamadas.map((l) => l.id);
    assert.equal(ids.length, 6);
    assert.deepEqual([ids[0] === ids[1], ids[1] === ids[2]], [true, true], 'sin respuesta (y el 502 que sigue) usan el mismo id');
    assert.equal(new Set(ids).size, 4, 'cada respuesta del servidor gasta el id: 502, 503 y 409 cambian el siguiente');
    assert.equal(nav.destino.href, EXITO.cuerpo.url_pago);
    assert.equal(d.nodo('.contacto-error').textContent, '');
  } finally { nav.restaurar(); }
});

test('un 400 con campo pone el error en ese campo; otro 400 usa el espacio general; una url_pago que no es https no se visita', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true });
    hoja.abrir([PIEZA]);
    d.nodo('.apartar-tarjeta').oyentes.click();
    llenar(d, {});
    nav.responder({ status: 400, cuerpo: { error: 'Escribe tu nombre (hasta 80 letras).', campo: 'nombre' } },
      { status: 400, cuerpo: { error: 'Pedido inválido.' } },
      { status: 201, cuerpo: { folio: 9, url_pago: 'javascript:alert(1)', ticket: '/pedido/x' } });
    await enviarContacto(d);
    assert.equal(d.nodo('.contacto-nombre-error').textContent, 'Escribe tu nombre (hasta 80 letras).');
    assert.equal(d.nodo('.contacto-error').textContent, '');
    await enviarContacto(d);
    assert.equal(d.nodo('.contacto-error').textContent, 'Pedido inválido.');
    assert.equal(d.nodo('.contacto-nombre-error').textContent, '', 'se limpia al reintentar');
    await enviarContacto(d);
    assert.equal(nav.destino.href, '');
    assert.equal(d.nodo('.contacto-error').textContent, 'No pudimos abrir el pago. Intenta de nuevo.');
    assert.deepEqual(nav.guardado, {});
  } finally { nav.restaurar(); }
});

test('el servidor responde sin url_pago (ese pedido ya se pagó): abre su ticket en vez de pagar otra vez; un ticket mal formado no se abre', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true });
    hoja.abrir([PIEZA]);
    d.nodo('.apartar-tarjeta').oyentes.click();
    llenar(d, {});
    nav.responder({ status: 200, cuerpo: { folio: 9, ticket: EXITO.cuerpo.ticket } });
    await enviarContacto(d);
    assert.equal(nav.destino.href, EXITO.cuerpo.ticket);
    assert.deepEqual(d.eventos, [], 'no se mide un pago que no se hizo');
    assert.equal(d.nodo('.contacto-error').textContent, '');
    // Sin url_pago y con algo que no tiene la forma de un ticket: ni se abre ni se va a pagar.
    nav.destino.href = '';
    nav.responder({ status: 200, cuerpo: { folio: 9, ticket: 'https://malo.example/pedido/x' } });
    await enviarContacto(d);
    assert.equal(nav.destino.href, '');
    assert.equal(d.nodo('.contacto-error').textContent, 'No pudimos abrir el pago. Intenta de nuevo.');
  } finally { nav.restaurar(); }
});

test('409 con no_disponibles al pagar: quita la pieza del resumen y del carrito, vuelve al resumen y el siguiente intento usa otro id; si no queda ninguna, lo dice', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const agotadas: string[][] = [];
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true, alAgotarse: (c: string[]) => agotadas.push(c) });
    hoja.abrir([PIEZA, OTRA], 'carrito');
    d.nodo('.apartar-tarjeta').oyentes.click();
    llenar(d, {});
    nav.responder({ status: 409, cuerpo: { error: 'Una pieza ya no está disponible.', no_disponibles: ['ED-000124'] } }, EXITO);
    await enviarContacto(d);
    assert.deepEqual(agotadas, [['ED-000124']]);
    assert.deepEqual(vistaCon(d), ['form']);
    assert.deepEqual(d.renglones(), ['Chamarra Levis · $250']);
    assert.match(d.nodo('.apartar-error').textContent, /^Se vendió Blusa floral y la quitamos de tu pedido\. Revisa el total y vuelve a pagar\.$/);
    assert.equal(d.nodo('.apartar-tarjeta').textContent, 'Pagar $250 con tarjeta');
    d.nodo('.apartar-tarjeta').oyentes.click();
    await enviarContacto(d);
    assert.deepEqual(nav.llamadas.map((l) => l.codigos), [['ED-000123', 'ED-000124'], ['ED-000123']]);
    assert.notEqual(nav.llamadas[0].id, nav.llamadas[1].id);
    // Ninguna queda (otra hoja, sin el ticket del éxito anterior).
    delete nav.guardado['pedidos-por-pagar'];
    const e = dominio();
    nav.responder({ status: 404, cuerpo: { error: 'x', no_disponibles: ['ED-000123'] } });
    const sola = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true });
    sola.abrir([PIEZA]);
    e.nodo('.apartar-tarjeta').oyentes.click();
    llenar(e, {});
    await enviarContacto(e);
    assert.deepEqual(vistaCon(e), ['vacio']);
  } finally { nav.restaurar(); }
});

test('envío con tarjeta: manda la dirección y no manda recoge_en; sin dirección el error cae en su campo y no hay red', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => true, irAAcceso: () => {}, conTarjeta: () => true, datosSocio: () => SOCIO });
    d.nodo('.apartar-recoge').value = 'salk';
    hoja.abrir([TERCERA]);
    d.radios[0].checked = false; d.radios[1].checked = true; d.radios[1].oyentes.change();
    d.nodo('.apartar-tarjeta').oyentes.click();
    llenar(d, { nombre: 'Ana Socia', telefono: '4445550123', direccion: 'Calle Hidalgo 129, Centro, Soledad, SLP, 78430' });
    nav.responder(EXITO);
    await enviarContacto(d);
    const { id: _id, ...resto } = nav.llamadas[0];
    assert.deepEqual(resto, { url: '/api/en-linea/comprar', codigos: ['ED-000125'], entrega: 'envio', recoge_en: '', nombre: 'Ana Socia', telefono: '4445550123',
      correo: 'ana@ejemplo.com', direccion: 'Calle Hidalgo 129, Centro, Soledad, SLP, 78430' });
    nav.llamadas.length = 0;
    llenar(d, { direccion: '' });
    await enviarContacto(d);
    assert.equal(nav.llamadas.length, 0);
    assert.match(d.nodo('.contacto-direccion-error').textContent, /^Escribe la dirección completa del envío/);
  } finally { nav.restaurar(); }
});

/* ---------- volver de Mercado Pago sin pagar (fix de la revisión de la Tarea 11) ---------- */

const RUTA = `/pedido/${'a'.repeat(43)}`;

const GUARDADAS = 'pedidos-por-pagar';

test('con un pedido por pagar de las mismas piezas en este navegador no se crea otro: avisa, lleva a «Pedidos por pagar» y no toca el carrito (ni cambiando la entrega)', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const agotadas: string[][] = [], apartadas: string[][] = [];
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true,
      alAgotarse: (c: string[]) => agotadas.push(c), alApartar: (c: string[]) => apartadas.push(c) });
    hoja.abrir([PIEZA]);
    d.nodo('.apartar-tarjeta').oyentes.click();
    llenar(d, {});
    nav.responder(EXITO);
    await enviarContacto(d);
    assert.equal(nav.guardado[GUARDADAS], JSON.stringify([EXITO.cuerpo.ticket]));
    // Regresa con «atrás», vuelve al resumen, cambia a envío y toca la tarjeta otra vez: el pedido anterior sigue reteniendo las piezas.
    d.nodo('.contacto-volver').oyentes.click();
    d.radios[0].checked = false; d.radios[1].checked = true; d.radios[1].oyentes.change();
    nav.llamadas.length = 0;
    nav.responder({ status: 200, cuerpo: { estado: 'por_pagar', folio: 9, codigos: ['ED-000123'] } });
    await d.nodo('.apartar-tarjeta').oyentes.click();
    assert.deepEqual(nav.llamadas, [{ url: `/api/en-linea/ticket/${'a'.repeat(43)}`, consulta: true }]);   // ni un POST a /comprar
    assert.deepEqual(vistaCon(d), ['form']);
    // No dice «se vendió»: dice que ya hay un pedido con estas piezas y adónde ir.
    assert.equal(d.nodo('.apartar-error').textContent, 'Ya tienes un pedido esperando pago con estas piezas. Págalo o cancélalo en «Pedidos por pagar»; si no, se libera solo en unos minutos.');
    assert.equal(d.nodo('.apartar-pendiente').hidden, false);
    assert.equal(d.nodo('.apartar-pendiente').href, '#por-pagar');
    assert.equal(d.nodo('.apartar-tarjeta').disabled, false);
    assert.deepEqual([agotadas, apartadas], [[], []], 'el carrito no se toca');
    assert.equal(nav.guardado[GUARDADAS], JSON.stringify([EXITO.cuerpo.ticket]), 'sigue guardado mientras espere pago');
    // Tocar el enlace cierra la hoja (la navegación a #por-pagar sigue sola).
    d.nodo('.apartar-pendiente').oyentes.click();
    assert.equal(d.dialogo.abierto, false);
    // Reabrir la hoja esconde el aviso.
    hoja.abrir([PIEZA]);
    assert.equal(d.nodo('.apartar-pendiente').hidden, true);
  } finally { nav.restaurar(); }
});

const OTRA_RUTA = `/pedido/${'b'.repeat(43)}`;
test('un pedido por pagar con OTRAS piezas no impide comprar: el servidor decide', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true });
    nav.guardado[GUARDADAS] = JSON.stringify([OTRA_RUTA]);
    hoja.abrir([PIEZA]);
    nav.responder({ status: 200, cuerpo: { estado: 'por_pagar', folio: 9, codigos: ['ED-000999'] } });
    await d.nodo('.apartar-tarjeta').oyentes.click();
    assert.equal(nav.llamadas.length, 1, 'sí consulta el pedido pendiente');
    assert.deepEqual(vistaCon(d), ['contacto']);
    assert.equal(d.nodo('.apartar-pendiente').hidden, true);
    assert.equal(d.nodo('.apartar-error').textContent, '');
    assert.equal(nav.guardado[GUARDADAS], JSON.stringify([OTRA_RUTA]), 'ese pedido sigue por pagar: su ruta se queda');
    llenar(d, {});
    nav.responder(EXITO);
    await enviarContacto(d);
    assert.equal(nav.llamadas.at(-1).url, '/api/en-linea/comprar');
    assert.equal(nav.destino.href, EXITO.cuerpo.url_pago);
    // La ruta nueva se suma a la anterior (las dos esperan pago).
    assert.deepEqual(JSON.parse(nav.guardado[GUARDADAS]), [OTRA_RUTA, EXITO.cuerpo.ticket]);
  } finally { nav.restaurar(); }
});

test('un ticket guardado que ya no espera pago (cancelado, confirmando, 404) se olvida; sin red o con 5xx se queda; uno mal formado ni se consulta; la compra sigue', async () => {
  const casos: [string, any, boolean, boolean][] = [   // [nombre, respuesta, se consulta, la ruta se queda]
    ['cancelado', { status: 200, cuerpo: { estado: 'cancelado' } }, true, false],
    ['confirmando', { status: 200, cuerpo: { estado: 'confirmando' } }, true, false],
    ['404', { status: 404, cuerpo: { error: 'Ticket no encontrado.' } }, true, false],
    ['sin red', new TypeError('Failed to fetch'), true, true],
    ['503', { status: 503, cuerpo: { error: 'Servicio no disponible.' } }, true, true],
    ['mal formado', null, false, false],
  ];
  for (const [nombre, respuesta, consulta, seQueda] of casos) {
    const d = dominio(); const nav = navegador();
    try {
      const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true });
      nav.guardado[GUARDADAS] = JSON.stringify([respuesta ? RUTA : 'https://malo.example/pedido/x']);
      hoja.abrir([PIEZA]);
      if (respuesta) nav.responder(respuesta);
      await d.nodo('.apartar-tarjeta').oyentes.click();
      assert.equal(nav.llamadas.length, consulta ? 1 : 0, nombre);
      assert.equal(nav.guardado[GUARDADAS]?.includes(RUTA) ?? false, seQueda, `${nombre}: ${seQueda ? 'se queda' : 'se olvida'}`);
      assert.deepEqual(vistaCon(d), ['contacto'], nombre);
      assert.equal(d.nodo('.apartar-pendiente').hidden, true, nombre);
      llenar(d, {});
      nav.responder(EXITO);
      await enviarContacto(d);   // y la compra se manda
      assert.equal(nav.llamadas.at(-1).url, '/api/en-linea/comprar', nombre);
      assert.equal(nav.destino.href, EXITO.cuerpo.url_pago, nombre);
    } finally { nav.restaurar(); }
  }
});

test('el 409 del tope por cliente ofrece ir a «Pedidos por pagar» solo si este navegador tiene alguno; otro 409 no', async () => {
  const TOPE = { status: 409, cuerpo: { error: 'Ya tienes 2 pedidos esperando pago. Págalos, cancela alguno o intenta otra vez a las 2:15 p. m., cuando se libere el primero.', tope: 'cliente' } };
  const OTRO = { status: 409, cuerpo: { error: 'Hay muchos pedidos esperando pago.' } };
  for (const [guardadas, respuesta, ofrece] of [[true, TOPE, true], [false, TOPE, false], [true, OTRO, false]] as const) {
    const d = dominio(); const nav = navegador();
    try {
      const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true });
      hoja.abrir([PIEZA]);
      d.nodo('.apartar-tarjeta').oyentes.click();
      llenar(d, {});
      // Se guarda después de abrir: lo que se consulta al tocar la tarjeta ya pasó; aquí solo importa lo que hay al fallar.
      if (guardadas) nav.guardado[GUARDADAS] = JSON.stringify([RUTA]);
      nav.responder(respuesta);
      await enviarContacto(d);
      assert.equal(d.nodo('.contacto-error').textContent, respuesta.cuerpo.error);
      assert.equal(d.nodo('.contacto-pendiente').hidden, !ofrece);
      // Volver a intentar esconde el enlace.
      nav.responder(EXITO);
      await enviarContacto(d);
      assert.equal(d.nodo('.contacto-pendiente').hidden, true);
    } finally { nav.restaurar(); }
  }
});

test('volver a tocar la tarjeta no pisa el nombre ni el teléfono ya escritos, y un 409 que regresa al resumen lleva el foco al título', async () => {
  const d = dominio(); const nav = navegador();
  try {
    const hoja = apartar.iniciarApartar({ api: async () => ({}), estaListo: () => true, irAAcceso: () => {}, conTarjeta: () => true, datosSocio: () => SOCIO });
    hoja.abrir([PIEZA, OTRA]);
    d.nodo('.apartar-tarjeta').oyentes.click();
    assert.equal(d.nodo('.contacto-nombre').value, 'Ana Socia');
    d.nodo('.contacto-nombre').value = 'Ana M. Socia'; d.nodo('.contacto-telefono').value = '4441112233';
    d.nodo('.contacto-volver').oyentes.click();
    d.nodo('.apartar-tarjeta').oyentes.click();
    assert.equal(d.nodo('.contacto-nombre').value, 'Ana M. Socia');
    assert.equal(d.nodo('.contacto-telefono').value, '4441112233');
    // Foco al volver al resumen por una pieza vendida.
    let foco = 0;
    d.nodo('.apartar-titulo').focus = () => { foco++; };
    llenar(d, {});
    nav.responder({ status: 409, cuerpo: { error: 'x', no_disponibles: ['ED-000124'] } });
    await enviarContacto(d);
    assert.deepEqual(vistaCon(d), ['form']);
    assert.equal(foco, 1);
  } finally { nav.restaurar(); }
});

test('¿Dónde recoges? por omisión (#1161, VEN-01/PED-08): donde ya están todas las piezas; repartidas, la última elegida o Soledad', async () => {
  const { TIENDAS } = await import('./cuentas.ts');
  const d = dominio();
  const guardado = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true,
    value: { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => { guardado.set(k, v); } } });
  try {
    const llamadas: any[] = [];
    const hoja = apartar.iniciarApartar({ api: async (_r: string, cuerpo: any) => { llamadas.push(cuerpo); return RESPUESTA(); },
      estaListo: () => true, irAAcceso: () => {}, alTerminar: () => {}, alApartar: () => {}, alPagar: () => {} });
    const recoge = d.nodo('.apartar-recoge');
    recoge.options = Object.entries(TIENDAS).map(([value, t]) => ({ value, textContent: t.nombre }));
    recoge.value = 'soledad';
    // Solo en Coronel Romero: el pedido nace para recoger ahí (sin traspaso), aunque el selector estuviera en Soledad.
    hoja.abrir([{ ...PIEZA, tiendas: ['Coronel Romero'] }]);
    assert.equal(recoge.value, 'romero');
    await d.enviar();
    assert.equal(llamadas[0].recoge_en, 'romero');
    // Dos piezas que están juntas en Avenida Salk (una también en Soledad): Salk.
    hoja.abrir([{ ...PIEZA, tiendas: ['Soledad', 'Avenida Salk'] }, { ...OTRA, tiendas: ['Avenida Salk'] }], 'carrito');
    assert.equal(recoge.value, 'salk');
    // Repartidas entre tiendas: la última que eligió este navegador (Romero, del apartado anterior).
    hoja.abrir([{ ...PIEZA, tiendas: ['Soledad'] }, { ...OTRA, tiendas: ['Avenida Salk'] }], 'carrito');
    assert.equal(recoge.value, 'romero');
    // Sin nada guardado, Soledad; y una respuesta sin `tiendas` no decide nada.
    guardado.clear();
    hoja.abrir([{ ...PIEZA, tiendas: ['Soledad'] }, { ...OTRA, tiendas: ['Avenida Salk'] }], 'carrito');
    assert.equal(recoge.value, 'soledad');
    hoja.abrir([PIEZA]);
    assert.equal(recoge.value, 'soledad');
  } finally { delete (globalThis as any).localStorage; }
});

/* ---------- tarjeta dentro de la hoja (#1318) ---------- */

/** La hoja del sitio con su vista de cobro, ya en los datos y con ellos escritos. */
function enLosDatos(pagarAqui: (datos: any) => unknown, faltan: string[] = []) {
  const d = dominio(faltan);
  d.nodo('.apartar-recoge').value = 'salk';
  const hoja = apartar.iniciarApartar({ estaListo: () => false, irAAcceso: () => {}, conTarjeta: () => true, pagarAqui } as never);
  hoja.abrir([PIEZA, OTRA]);
  d.nodo('.apartar-tarjeta').oyentes.click();
  llenar(d, {});
  return { d, hoja };
}
const CON_TOTAL = { ...EXITO, cuerpo: { ...EXITO.cuerpo, total: 29000 } };

test('#1318 con pagarAqui: «Continuar», la tarjeta se escribe en la hoja con el total del servidor y no se sale a Mercado Pago', async () => {
  const nav = navegador(); const pedidos: any[] = [];
  try {
    const { d } = enLosDatos((datos) => { pedidos.push(datos); });
    assert.equal(d.nodo('.contacto-enviar').textContent, 'Continuar');
    nav.responder(CON_TOTAL);
    await enviarContacto(d);
    assert.deepEqual(vistaCon(d), ['cobro']);
    assert.equal(d.nodo('.apartar-piezas').hidden, true);
    assert.equal(d.nodo('.apartar-titulo').textContent, 'Pagar con tarjeta');
    assert.deepEqual(pedidos, [{ ticket: CON_TOTAL.cuerpo.ticket, url_pago: CON_TOTAL.cuerpo.url_pago, total: 29000, correo: 'ana@ejemplo.com', piezas: 2 }]);
    assert.equal(nav.destino.href, '');
    assert.deepEqual(nav.guardado, { 'pedidos-por-pagar': JSON.stringify([CON_TOTAL.cuerpo.ticket]) });
    assert.equal(d.eventos.length, 2);
    // «Volver a mis datos» → resumen → tarjeta: es la misma compra de esta hoja, así que ni se consulta el pedido guardado ni choca consigo misma.
    d.nodo('.cobro-volver').oyentes.click();
    assert.deepEqual(vistaCon(d), ['contacto']);
    d.nodo('.contacto-volver').oyentes.click();
    d.nodo('.apartar-tarjeta').oyentes.click();
    assert.deepEqual(vistaCon(d), ['contacto']);
    nav.responder(CON_TOTAL);
    await enviarContacto(d);
    assert.equal(nav.llamadas.length, 2);
    assert.equal(nav.llamadas[1].id, nav.llamadas[0].id, 'el mismo id: el servidor no crea otro pedido');
  } finally { nav.restaurar(); }
});

test('#1318 si el cobro en la hoja no puede arrancar, sin total del servidor o sin la vista en el HTML: se va a la página de Mercado Pago como hoy', async () => {
  const casos: [string, any, () => unknown, string[]][] = [
    ['pagarAqui lanza', CON_TOTAL, () => { throw new Error('no cargó'); }, []],
    ['sin total', EXITO, () => assert.fail('sin total no se cobra aquí'), []],
    ['total en pesos con decimales', { ...EXITO, cuerpo: { ...EXITO.cuerpo, total: 290.5 } }, () => assert.fail('total raro'), []],
    ['HTML viejo sin la vista', CON_TOTAL, () => assert.fail('no hay dónde'), ['.apartar-cobro']],
  ];
  for (const [nombre, respuesta, pagarAqui, faltan] of casos) {
    const nav = navegador();
    try {
      const { d } = enLosDatos(pagarAqui, faltan);
      if (faltan.length) assert.equal(d.nodo('.contacto-enviar').textContent, 'Ir a pagar $290', nombre);
      nav.responder(respuesta);
      await enviarContacto(d);
      assert.equal(nav.destino.href, EXITO.cuerpo.url_pago, nombre);
    } finally { nav.restaurar(); }
  }
});
