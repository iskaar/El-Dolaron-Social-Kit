// node --test src/manual.test.ts: el manual interactivo de la revendedora (#594) no se desfasa de /vender.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { permiso, puede, esDeCaja, type Rol } from './cuentas.ts';
import { pesos, estadoMia, tableroMias, ESCALONES, tramosMes, comisionMes, escalonDe, textoEscalon, gananciasDe, inicioMesTienda } from '../public/vender.js';

const leer = (ruta: string) => readFileSync(ruta, 'utf8').replace(/\r\n/g, '\n');
const html = leer('public/manual.html');
const script = leer('public/manual.js');
// El texto y la práctica viven en dos archivos (#623): las revisiones de abajo miran los dos juntos.
const manual = html + script;
const app = leer('public/vender.html') + leer('public/vender.js');
const cuenta = (...roles: Rol[]) => ({ correo: 'x@prueba.mx', nombre: '', caja: '', activo: true, editar_inventario: false, roles });

test('/manual abre para quien abre /vender (revendedora, cajero, computadora) y gerencia; cierra para el resto', () => {
  for (const ruta of ['/manual', '/manual.html']) {
    const regla = permiso(ruta, 'GET');
    assert.deepEqual(regla, permiso('/vender', 'GET'), ruta);
    for (const rol of ['revendedora', 'cajero', 'computadora', 'dueno'] as Rol[]) assert.equal(puede(cuenta(rol), regla), true, `${ruta} ${rol}`);
    for (const rol of ['capturista', 'finanzas', 'auxiliar'] as Rol[]) assert.equal(puede(cuenta(rol), regla), false, `${ruta} ${rol}`);
    assert.equal(puede(null, regla), false);
    assert.equal(puede({ ...cuenta('revendedora'), activo: false }, regla), false);
  }
  // Como /vender: la computadora de caja sigue necesitando el PIN.
  assert.equal(esDeCaja(permiso('/manual', 'GET')), true);
  // El modulo que importa el manual sigue siendo de quien vende.
  assert.equal(puede(cuenta('revendedora'), permiso('/vender.js', 'GET')), true);
});

test('cada data-etiqueta del manual existe literalmente en vender.html o vender.js, y el texto visible la empieza igual', () => {
  // Las que llevan ${...} se arman en el código: sus textos se revisan más abajo (avisos, etiqueta('...') y grupos).
  const etiquetas = [...manual.matchAll(/data-etiqueta="([^"$]+)"/g)].map((m) => m[1]);
  assert.ok(etiquetas.length > 50, 'el manual debe usar las etiquetas reales de la app');
  for (const etiqueta of etiquetas) assert.ok(app.includes(etiqueta), `«${etiqueta}» no está en vender.html ni vender.js`);
  // El texto que se ve es el de la etiqueta: nadie reescribe a mano lo que dice la app.
  for (const [, etiqueta, texto] of manual.matchAll(/data-etiqueta="([^"]+)"[^>]*>([^<]*)</g)) {
    if (texto.trim() && !texto.includes('${')) assert.ok(texto.trim().startsWith(etiqueta), `«${texto}» no empieza con «${etiqueta}»`);
  }
  // Los avisos y errores de la réplica se asignan en el código: también tienen que ser los de la app.
  const mensajes = [...manual.matchAll(/(?:est\.(?:err|aviso) = |etiqueta\()'([^']+)'/g), ...manual.matchAll(/\['([^']+)', g\.\w+\]/g)].map((m) => m[1]);
  assert.ok(mensajes.length >= 6, String(mensajes.length));
  for (const mensaje of mensajes) assert.ok(app.includes(mensaje), `«${mensaje}» no está en vender.html ni vender.js`);
});

test('el script del manual es un archivo aparte: la CSP del portal público no permite scripts en línea (#623)', () => {
  assert.match(html, /<script type="module" src="\/manual\.js"><\/script>/);
  assert.deepEqual([...html.matchAll(/<script[^>]*>/g)].map((m) => m[0]), ['<script type="module" src="/manual.js">']);
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'hay un manejador en línea (onclick, etc.)');
  assert.match(script, /await import\('\/vender\.js'\)/);
});

test('el manual no hace red: sin fetch, sin API, sin wa.me, sin compartir del teléfono', () => {
  for (const prohibido of ['fetch(', '/api/', 'wa.me', 'navigator.share', 'navigator.canShare', 'XMLHttpRequest', 'sendBeacon', 'WebSocket']) {
    assert.ok(!manual.includes(prohibido), `manual.html no debe contener ${prohibido}`);
  }
  // Ninguna página, imagen ni fuente de otro dominio. Solo se importa el código de la propia app.
  assert.ok(!/(?:src|href)="https?:/.test(manual) && !/url\(\s*['"]?https?:/.test(manual));
  assert.deepEqual([...manual.matchAll(/import\(\s*'([^']+)'/g)].map((m) => m[1]), ['/vender.js']);
  assert.ok(manual.includes('Esta práctica no cargó. Pídele ayuda a la tienda.'));
});

test('el repositorio es público: ningún número de 18 dígitos (CLABE) ni teléfono personal en el manual ni en el kit de bienvenida', () => {
  const textos = [manual, leer('../docs/manual-revendedora/entrar.html'), leer('../docs/manual-revendedora/bienvenida.txt')];
  for (const texto of textos) {
    assert.ok(!/\d{18}/.test(texto.replace(/[\s-]/g, '')), 'hay una secuencia de 18 dígitos');
    // El único teléfono es el WhatsApp oficial de la tienda; el ejemplo de la app (444 123 4567) es ficticio.
    const telefonos = [...texto.matchAll(/(?<!\d)(?:\d[ -]?){9}\d(?!\d)/g)].map((m) => m[0].replace(/\D/g, ''));
    for (const tel of telefonos) assert.ok(['4445437754', '4441234567'].includes(tel), `teléfono inesperado: ${tel}`);
  }
  assert.match(manual, /444 543 7754/);
  assert.match(manual, /Los datos para que tu cliente transfiera te los mandamos por WhatsApp\. Guárdalos y reenvíaselos\./);
  assert.ok(!/CLABE|titular/i.test(manual.replace(/Los datos para que tu cliente transfiera[^<]*/, '')), 'el manual no nombra cuentas bancarias');
});

test('los chips de «Mis ventas» salen de estadoMia() con las ventas de ejemplo del manual', () => {
  const ventas = new Function(`return ${manual.split('/*ventas*/')[1].split('/*fin-ventas*/')[0]}`)() as
    { folio: number; estado: string; horas: number }[];
  assert.equal(ventas.length, 4);
  const ahora = Date.now();
  const pedidos = ventas.map((v) => ({ folio: v.folio, estado: v.estado, saldo: 0, subtotal: 10000, vence_en: new Date(ahora + v.horas * 3_600_000).toISOString() }));
  assert.deepEqual(pedidos.map((p) => estadoMia(p, ahora)), [
    { clase: 'aviso', texto: '⏳ Esperando pago · te quedan 30 h' },
    { clase: 'alerta', texto: '⚠ Se vence pronto · te quedan 3 h' },
    { clase: 'ok', texto: '✓ Cobrada: la tienda ya cobró' },
    { clase: 'cerrada', texto: '✕ Cancelada' },
  ]);
  // #1001: el tablero las ordena por urgencia (la que se vence pronto arriba), luego la concretada y la anterior; el primero es el que nace abierto.
  const tablero = tableroMias(pedidos, ahora);
  assert.deepEqual(tablero.grupos.map((g) => [g.clave, g.pedidos.map((p) => p.folio)]), [['urgente', [9002]], ['esperando', [9001]], ['cobrada', [9003]], ['anterior', [9004]]]);
  assert.equal(tablero.cuantosPendientes, 2);
  // El manual los pinta con las funciones de la app y no los copia a mano. La ganancia y el escalón también (#997),
  // y los grupos plegados, lo que urge de cada renglón, su único botón, la tarjeta «Mi mes» y la historia de la venta (#1001).
  assert.match(manual, /V\.estadoMia\(/);
  assert.match(manual, /V\.tableroMias\(/);
  assert.match(manual, /V\.gananciasDe\(/);
  assert.match(manual, /V\.textoEscalon\(gana\.mes\)/);
  assert.match(manual, /V\.pesos\(gana\.mes\)/);
  assert.match(manual, /V\.pesos\(gana\.semana\)/);
  assert.match(manual, /gana\.porFolio\.get\(p\.folio\)/);
  for (const uso of ['V.urgeMia(p, Date.now())', 'V.pasoMia(p, Date.now())', 'V.avanceEscalon(gana.mes).avance', 'V.textoFaltaEscalon(gana.mes)', 'V.mesesDe(cobros, ahora)',
    'V.comisionMes(gana.mes)', 'V.historiaMia(p, Date.now())', 'V.semanaLegible(sem.desde, sem.hasta)']) assert.ok(script.includes(uso), uso);
  // Los títulos, íconos y colores de los grupos salen de tableroMias (GRUPOS_MIAS): el manual no los escribe.
  for (const titulo of ['Se vencen pronto', 'Pagadas: falta recoger o enviar', 'Pago enviado: la tienda lo revisa']) assert.ok(!script.includes(`>${titulo}<`), titulo);
  // Los encabezados plegables de la réplica dicen si están abiertos, como en la app.
  assert.match(script, /class="cab-grupo tono-\$\{g\.clase\}" aria-expanded="\$\{g\.clave === cual\}"/);
  // Las tres prácticas recorren la pantalla nueva: el renglón urgente y su venta, un grupo plegado y el mes; «Ya me pagó» en el renglón;
  // y cancelar dentro de la venta completa.
  const pasosDe = (id: string) => [...script.split(`  ${id}: {`)[1].split('fin:')[0].matchAll(/acc: '([\w-]+)'/g)].map((m) => m[1]);
  assert.deepEqual(pasosDe("'mis-ventas'"), ['mias', 'ver', 'cerrar', 'grupo', 'mes', 'cerrar']);
  assert.deepEqual(pasosDe('pago'), ['pago', 'foto', 'mandar', 'entendido']);
  assert.deepEqual(pasosDe('cancelar'), ['ver', 'cancelar', 'si', 'entendido']);
  for (const chip of ['⏳', '⚠ Se vence', '✓ Cobrada', '✕ Cancelada', '✕ Se venció']) assert.ok(!manual.includes(chip), `el chip «${chip}» no se escribe a mano`);
});

test('las reglas confirmadas por Isaac están en el manual y el tamaño cabe en el presupuesto', () => {
  for (const frase of ['Mientras más vendes en el mes, más ganas', 'cada lunes por transferencia', 'Cada porcentaje es solo para lo que vendes dentro de su escalón',
    'El envío no cuenta para tu ganancia', 'Cada mes empiezas otra vez en el primer escalón',
    'Jardín Hidalgo 129, Soledad', 'de 11 a. m. a 8 p. m.', 'sábado y domingo de 12 a 7 p. m.', 'Avenida Salk 1010', 'de 10 a. m. a 8 p. m.', 'Prolongación Coronel Romero 515A', 'de 9 a. m. a 7 p. m.', '48 horas', '$99', '$1,000', 'los viernes', 'Máximo 10 piezas apartadas sin pago a la vez',
    'PRÁCTICA: no se manda nada de verdad', 'En «Mis ventas» la app te muestra']) {
    assert.ok(manual.includes(frase), frase);
  }
  for (const id of ['entrar', 'compartir', 'varias', 'buscar', 'vendi', 'avisar', 'mis-ventas', 'cancelar', 'ganancia', 'ayuda']) assert.ok(manual.includes(`id="${id}"`), id);
  assert.ok(Buffer.byteLength(manual) <= 120 * 1024, 'manual.html pasa de 120 KB');
  // 18 px de letra y 56 px de toque, como body.rev
  assert.match(manual, /font: 18px\/1\.5/);
  assert.match(manual, /min-height: 56px/);
  assert.match(manual, /@media print/);
  // #997: la comisión ya no es un porcentaje parejo.
  assert.ok(!/10 %/.test(manual), 'el manual todavía habla de 10 %');
});

test('#997 la escalera del manual dice los mismos escalones que vender.js y la calculadora usa sus funciones', () => {
  assert.deepEqual(ESCALONES.map((e) => [e.hasta, e.pct]), [[5_000_000, 7], [15_000_000, 9], [30_000_000, 11], [Infinity, 13]]);
  // Lo que se ve sin JavaScript (y al imprimir) sale de la única definición: un peldaño por escalón, en orden.
  const escalera = html.split('id="escalera"')[1].split('</div>\n      <div class="calc"')[0];
  const gradas = ESCALONES.map((e, i) => `<div><b>${e.pct} %</b><span>${Number.isFinite(e.hasta) ? `hasta ${pesos(e.hasta)}` : `más de ${pesos(ESCALONES[i - 1].hasta)}`}</span></div>`);
  assert.deepEqual([...escalera.matchAll(/<div><b>.*?<\/div>/g)].map((m) => m[0]), gradas);
  assert.match(escalera, /aria-label="Cuatro escalones según lo que vendes en el mes: 7 % hasta \$50,000, 9 % hasta \$150,000, 11 % hasta \$300,000 y 13 % con más de \$300,000"/);
  // La calculadora no repite porcentajes: los toma de la app.
  for (const uso of ['V.tramosMes(mes)', 'V.comisionMes(mes)', 'V.comisionMes(mes + 20000) - V.comisionMes(mes)']) assert.ok(script.includes(uso), uso);
  // Cada botón de la calculadora es un monto del mes; el ejemplo impreso cuadra con la función.
  const montos = [...html.matchAll(/data-mes="(\d+)"[^>]*>([^<]+)</g)].map((m) => [Number(m[1]), m[2]]);
  assert.equal(montos.length, 6);
  for (const [centavos, texto] of montos) assert.equal(pesos(centavos as number), texto);
  assert.ok(html.includes('vendes $100,000 en el mes. Ganas $8,000: 7 % de los primeros $50,000 ($3,500) más 9 % de los siguientes $50,000 ($4,500)'));
  assert.equal(comisionMes(10_000_000), 800_000);
});

test('#997 comisionMes: los seis ejemplos de Isaac salen exactos y cada porcentaje aplica solo a su tramo', () => {
  for (const [vendido, comision] of [[50_000, 3_500], [100_000, 8_000], [200_000, 18_000], [300_000, 29_000], [500_000, 55_000], [1_000_000, 120_000]])
    assert.equal(comisionMes(vendido * 100), comision * 100, `$${vendido}`);
  assert.equal(comisionMes(0), 0);
  assert.equal(comisionMes(-500), 0);
  assert.deepEqual(tramosMes(0), []);
  assert.deepEqual(tramosMes(20_000_000), [{ pct: 7, base: 5_000_000 }, { pct: 9, base: 10_000_000 }, { pct: 11, base: 5_000_000 }]);
  assert.deepEqual(tramosMes(5_000_000), [{ pct: 7, base: 5_000_000 }]);   // $50,000 exactos: todo al 7 %
  // Justo al cruzar: el primer centavo arriba de $50,000 ya gana 9 %.
  assert.equal(comisionMes(5_000_100) - comisionMes(5_000_000), 9);
  assert.equal(comisionMes(15_000_100) - comisionMes(15_000_000), 11);
  assert.equal(comisionMes(30_000_100) - comisionMes(30_000_000), 13);
  // Centavos enteros, un solo redondeo (medio centavo hacia arriba).
  assert.equal(comisionMes(12_345), 864);    // 864.15
  assert.equal(comisionMes(50), 4);          // 3.5
  assert.equal(comisionMes(5_000_050), 350_005);   // 350,000 + 4.5
  for (const acumulado of [1, 99, 12_345, 4_999_999, 5_000_001, 29_999_999, 123_456_789]) assert.ok(Number.isInteger(comisionMes(acumulado)), String(acumulado));
});

test('#997 escalonDe y el renglón de «Mis ventas»: en cuál va y cuánto falta para el siguiente', () => {
  assert.deepEqual(escalonDe(0), { pct: 7, siguiente: 9, falta: 5_000_000 });
  assert.deepEqual(escalonDe(4_999_999), { pct: 7, siguiente: 9, falta: 1 });
  assert.deepEqual(escalonDe(5_000_000), { pct: 9, siguiente: 11, falta: 10_000_000 });   // la siguiente venta ya gana 9 %
  assert.deepEqual(escalonDe(20_000_000), { pct: 11, siguiente: 13, falta: 10_000_000 });
  assert.deepEqual(escalonDe(30_000_000), { pct: 13, siguiente: null, falta: 0 });
  assert.deepEqual(escalonDe(99_000_000), { pct: 13, siguiente: null, falta: 0 });
  assert.equal(textoEscalon(1_240_000), 'Ahora ganas 7 % de cada venta. Te faltan $37,600 para ganar 9 %.');
  assert.equal(textoEscalon(8_800_050), 'Ahora ganas 9 % de cada venta. Te faltan $61,999.50 para ganar 11 %.');
  assert.equal(textoEscalon(30_000_000), 'Ahora ganas 13 % de cada venta: el escalón más alto.');
});

const cobro = (folio: number, cobrado_en: string | null, pesosVendidos: number) => ({ folio, cobrado_en: cobrado_en as string, subtotal: Math.round(pesosVendidos * 100) });

test('#997 gananciasDe: la semana va de lunes 00:00 a domingo 23:59 de la tienda (UTC-6) y solo cuenta lo que tiene fecha de cobro', () => {
  // Miércoles 28/10/2026 12:00 en la tienda; su semana va del lunes 26/10 06:00Z al lunes 02/11 06:00Z.
  const ahora = Date.parse('2026-10-28T18:00:00Z');
  const cobros = [
    cobro(1, '2026-10-26T05:59:59Z', 100), // domingo 23:59:59 de la semana anterior: fuera
    cobro(2, '2026-10-26T06:00:00Z', 100), // lunes 00:00: dentro
    cobro(3, '2026-11-02T05:59:59Z', 100), // domingo 23:59:59: dentro
    cobro(4, '2026-11-02T06:00:00Z', 100), // lunes siguiente: fuera
    cobro(5, null, 100),                   // sin fecha de cobro: no cuenta
  ];
  assert.equal(gananciasDe(cobros, ahora).semana, 1400);
  assert.equal(gananciasDe(cobros, ahora).mes, 20000);   // octubre: folios 1 y 2
  assert.equal(gananciasDe(cobros, ahora).porFolio.has(5), false);
  // El domingo 23:59 de la tienda todavía es la misma semana; el lunes 00:00 ya empieza otra.
  assert.equal(gananciasDe(cobros, Date.parse('2026-11-02T05:59:59Z')).semana, 1400);
  assert.equal(gananciasDe(cobros, Date.parse('2026-11-02T06:00:00Z')).semana, 700); // solo el cobrado el lunes 00:00
  assert.deepEqual(gananciasDe([], ahora), { mes: 0, semana: 0, porFolio: new Map() });
});

test('#997 gananciasDe: una semana que cruza de escalón paga la diferencia del acumulado del mes', () => {
  // Miércoles 14/10/2026 en la tienda; la semana empieza el lunes 12/10 06:00Z. Antes de la semana ya llevaba $49,000.
  const ahora = Date.parse('2026-10-14T18:00:00Z');
  const cobros = [
    cobro(12, '2026-10-15T17:00:00Z', 1_000),   // jueves, ya en 9 %: $90 (va desordenado a propósito)
    cobro(10, '2026-10-05T17:00:00Z', 49_000),  // semana anterior: $3,430
    cobro(11, '2026-10-13T17:00:00Z', 2_000),   // martes: cruza los $50,000. $1,000 al 7 % + $1,000 al 9 % = $160
  ];
  const g = gananciasDe(cobros, ahora);
  assert.equal(g.mes, 5_200_000);
  assert.deepEqual([...g.porFolio].sort((a, b) => a[0] - b[0]), [[10, 343_000], [11, 16_000], [12, 9_000]]);
  assert.equal(g.semana, 25_000);
  // Lo mismo que la orden de Isaac: comisión(acumulado al cierre de la semana) − comisión(acumulado al inicio).
  assert.equal(g.semana, comisionMes(5_200_000) - comisionMes(4_900_000));
  // Con 10 % parejo esa semana pagaba $300.
  assert.notEqual(g.semana, 30_000);
});

test('#997 gananciasDe: una semana que cruza de mes cuenta cada venta en el mes de su cobro y suma los dos tramos', () => {
  // Jueves 3/12/2026 en la tienda; su semana va del lunes 30/11 06:00Z al lunes 7/12 06:00Z.
  const ahora = Date.parse('2026-12-03T18:00:00Z');
  const cobros = [
    cobro(20, '2026-11-10T18:00:00Z', 149_000),  // noviembre, antes de la semana
    cobro(21, '2026-11-30T20:00:00Z', 2_000),    // lunes 30/11: cruza los $150,000 de noviembre. $1,000 al 9 % + $1,000 al 11 % = $200
    cobro(22, '2026-12-01T05:30:00Z', 1_000),    // 30/11 23:30 en la tienda (ya es 1/12 en UTC): sigue siendo noviembre, 11 % = $110
    cobro(23, '2026-12-01T18:00:00Z', 1_000),    // 1/12: diciembre empieza otra vez en 7 % = $70
  ];
  const g = gananciasDe(cobros, ahora);
  assert.equal(g.mes, 100_000);   // diciembre: solo el folio 23
  assert.deepEqual([...g.porFolio].sort((a, b) => a[0] - b[0]).map(([, gana]) => gana), [comisionMes(14_900_000), 20_000, 11_000, 7_000]);
  assert.equal(g.semana, 38_000);
  assert.equal(g.semana, (comisionMes(15_200_000) - comisionMes(14_900_000)) + comisionMes(100_000));
  // El mes de la tienda empieza a las 06:00Z del día 1.
  assert.equal(inicioMesTienda(ahora), '2026-12-01T06:00:00.000Z');
  assert.equal(inicioMesTienda(Date.parse('2026-12-01T05:59:59Z')), '2026-11-01T06:00:00.000Z');
});

test('#997 la suma de las ganancias de cada venta del mes es exactamente la comisión del total, con centavos sueltos y cruzando los cuatro escalones', () => {
  let semilla = 997, total = 0;
  const azar = () => (semilla = (semilla * 48271) % 2147483647) / 2147483647;
  const cobros = [];
  for (let n = 0; n < 400; n++) {
    const subtotal = 1 + Math.floor(azar() * 250_000);   // de 1 centavo a $2,500, con centavos
    total += subtotal;
    cobros.push({ folio: n + 1, cobrado_en: new Date(Date.parse('2026-10-01T06:00:00Z') + n * 6_000_000).toISOString(), subtotal });
  }
  assert.ok(total > 30_000_000, 'la muestra debe pasar de $300,000');
  const g = gananciasDe(cobros, Date.parse('2026-10-31T18:00:00Z'));
  assert.equal(g.mes, total);
  assert.equal([...g.porFolio.values()].reduce((suma, gana) => suma + gana, 0), comisionMes(total));
  assert.ok([...g.porFolio.values()].every((gana) => Number.isInteger(gana) && gana >= 0));
});

test('#997 y #1001 «Mis ventas» muestra lo cobrado en el mes, la barra al siguiente escalón, el pago del lunes y la ganancia de cada venta con las funciones de vender.js', () => {
  const vender = leer('public/vender.html');
  assert.match(vender, /<span>La tienda ya cobró<\/span><span id="mes-cobrado" class="cifra"><\/span>/);
  assert.match(vender, /\$\('mes-cobrado'\)\.textContent = pesos\(ganancia\.mes\)/);
  assert.match(vender, /\$\('mes-barra'\)\.style\.width = `\$\{avanceEscalon\(ganancia\.mes\)\.avance\}%`/);
  assert.match(vender, /\$\('mes-escalon'\)\.textContent = textoFaltaEscalon\(ganancia\.mes\)/);
  assert.match(vender, /\$\('mes-lunes'\)\.textContent = `Te pagamos el lunes: \$\{pesos\(ganancia\.semana\)\}`/);
  // La ganancia de cada venta va en su renglón (urgeMia, en vender.js) y en su historia; la pantalla no la calcula.
  assert.match(vender, /const urge = urgeMia\(p, ahora\);/);
  assert.match(leer('public/vender.js'), /`Tu ganancia: \$\{pesos\(pedido\.ganancia\)\}`/);
  // El detalle del mes tampoco hace cuentas propias: lo ganado, la escalera y el escalón en que va salen del módulo.
  assert.match(vender, /`Tú ganas: \$\{pesos\(comisionMes\(ganancia\.mes\)\)\}`/);
  assert.match(vender, /ESCALONES\.forEach\(/);
  assert.match(vender, /escalonDe\(ganancia\.mes\)\.pct/);
  assert.match(vender, /textoEn\(cuerpo, 'p', textoEscalon\(ganancia\.mes\)\)/);
  // Ni la pantalla ni el módulo conservan la comisión pareja, y la pantalla no escribe porcentajes ni topes de escalón.
  assert.ok(!/COMISION|gananciaDe|gananciaSemana|0\.10?\b|10 %/.test(leer('public/vender.js')));
  assert.ok(!/gananciaDe|gananciaSemana|cobradoMias/.test(vender));
  assert.ok(!/\d %|0\.0[79]\b|0\.1[13]\b|[51]5?_?000_?000|30_?000_?000/.test(vender), 'vender.html no repite los escalones');
});
