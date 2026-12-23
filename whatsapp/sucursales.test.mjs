// Issue #1025: el guion del asistente repite datos del sitio público (tiendas, horarios, grupos, apartado y
// envío). Como src/ayuda.test.ts con la guía de la caja, esta prueba falla si un dato del bot deja de
// coincidir con su fuente; así un cambio en el sitio obliga a actualizar el asistente en el mismo PR.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { UBICACION, contextoHora, promptDe } from './asistente.mjs';
import { BOTONES_TIENDA, ENLACES, SUCURSALES, SITIO, fichaDe, tiendasAbiertas } from './sucursales.mjs';
import { respuestaPara } from './respuestas.mjs';
import { GRUPOS, ORIGENES, enlaceMedible } from '../site/src/grupos.mjs';

const PROMPT = promptDe(Date.parse('2026-12-21T18:00:00Z')); // #1125: fecha sin bono; el guion de siempre
const leer = (ruta) => readFileSync(new URL(`../site/public/${ruta}`, import.meta.url), 'utf8');
const enlacesJs = leer('enlaces.js');
const indexHtml = leer('index.html');

const enlacesHtml = leer('enlaces.html');

/** La tienda tal como la enseña enlaces.html: su renglón `<li class="tienda">`. */
function tienda(clave) {
  const bloque = enlacesHtml.match(/<li class="tienda">[^]*?<\/li>/g)?.find((li) => li.includes(`data-estado="${clave}"`));
  assert.ok(bloque, `${clave} no está en enlaces.html`);
  const href = (ev) => bloque.match(new RegExp(`href="([^"]*)"[^>]*data-ev="${ev}_${clave}"`))?.[1].replaceAll('&amp;', '&');
  const horario = bloque.match(/<p class="horario">([^]*?)<\/p>/)[1].replaceAll('\u00a0', ' ').split('<br>');
  return { bloque, horario: horario[0], horarioExtra: horario[1] ?? '', maps: href('llegar'), group: href('grupo') };
}

test('las 3 sucursales del asistente coinciden con las de site/public/enlaces.html y enlaces.js', () => {
  assert.deepEqual(Object.keys(SUCURSALES), ['soledad', 'romero', 'salk']);
  const abre = new Function(`${enlacesJs.match(/const HORARIOS = \{[^]*?\n  \};/)[0]} return HORARIOS;`)();
  assert.deepEqual(Object.keys(abre), Object.keys(SUCURSALES));
  for (const [clave, bot] of Object.entries(SUCURSALES)) {
    const sitio = tienda(clave);
    assert.ok(sitio.bloque.includes(bot.direccion), `${clave}: dirección`);
    assert.equal(bot.horario, sitio.horario, `${clave}: horario`);
    assert.equal(bot.horarioExtra, sitio.horarioExtra, `${clave}: horario extra`);
    assert.deepEqual(abre[clave], [bot.abre.domingo, ...Array(6).fill(bot.abre.semana)], `${clave}: abierto o cerrado`);
    assert.equal(bot.grupo, sitio.group, `${clave}: grupo de WhatsApp`);
    // Soledad usa el enlace corto aprobado (#583); debe apuntar a la misma dirección que el mapa del sitio.
    if (clave === 'soledad') assert.ok(decodeURIComponent(sitio.maps).includes('Jardín Hidalgo 129'));
    else assert.equal(bot.mapa, sitio.maps, `${clave}: cómo llegar`);
  }
});

test('el sitio de inicio (index.html) tiene las mismas tiendas, grupos y datos de apartado, envío y pago', () => {
  for (const bot of Object.values(SUCURSALES)) {
    assert.ok(indexHtml.includes(bot.grupo), `index.html no enlaza ${bot.grupo}`);
    assert.ok(indexHtml.includes(bot.referencia), `index.html no trae «${bot.referencia}»`);
    assert.ok(indexHtml.includes(bot.direccion), `index.html no trae ${bot.direccion}`);
  }
  assert.ok(enlacesJs.includes(`SHARE_URL = "${ENLACES}"`), 'enlaces.js ya no se llama eldolaron.com/enlaces');
  assert.ok(indexHtml.includes('<dd>$100 · te la guardamos 7 días y puedes recoger en cualquiera de las 3 tiendas</dd>'));
  assert.ok(indexHtml.includes('<dd>Los viernes · gratis desde $1,000, si no $99 · pedidos hasta el jueves 8 p. m.</dd>'));
  assert.ok(indexHtml.includes('<dd>Efectivo, transferencia y tarjeta</dd>'));
  assert.ok(indexHtml.includes('WhatsApp: 444 543 7754'));
  // Lo mismo, dicho por el asistente.
  // #1161 (WA-08): «en cualquiera de las 3 tiendas» es la regla del mostrador; por el chat se recoge en la tienda donde está la pieza.
  assert.match(respuestaPara('apartar'), /\$100.*7 días en la tienda donde está/);
  assert.match(respuestaPara('envios'), /viernes.*jueves a las 8 p\. m\..*\$99.*gratis desde \$1,000/s);
  assert.match(PROMPT, /efectivo, transferencia y tarjeta/);
  assert.match(PROMPT, /cuestan \$99 y son gratis desde \$1,000/);
  assert.match(PROMPT, /los pedidos entran hasta el jueves a las 8 p\. m\./);
});

test('el guion y la herramienta del asistente traen los datos de cada tienda y nunca un solo horario', () => {
  for (const bot of Object.values(SUCURSALES)) {
    for (const dato of [bot.direccion, bot.referencia, bot.horario, bot.mapa, bot.grupo]) assert.ok(PROMPT.includes(dato), `PROMPT sin «${dato}»`);
  }
  assert.equal(UBICACION.tiendas.length, 3);
  assert.match(PROMPT, /NUNCA des un solo horario/);
  assert.doesNotMatch(PROMPT, /Horario: todos los días de 11:00 a 20:00/);
  assert.match(PROMPT, /«Himno Nacional»/);
});

test('#1034: la foto de fachada de cada ficha existe en el sitio publicado y los botones de tienda salen de las sucursales', () => {
  assert.equal(SITIO, 'https://eldolaron.com');
  for (const clave of Object.keys(SUCURSALES)) {
    const [ficha] = fichaDe(clave);
    assert.equal(ficha.imagen, `${SITIO}/assets/fachada-${clave}.jpg`);
    assert.ok(existsSync(new URL(`../site/public/assets/fachada-${clave}.jpg`, import.meta.url)), `falta fachada-${clave}.jpg`);
    assert.equal(ficha.enlace.url, SUCURSALES[clave].mapa);
  }
  assert.deepEqual(BOTONES_TIENDA.map((b) => b.id), Object.keys(SUCURSALES).map((c) => `tienda:${c}`));
  assert.deepEqual(BOTONES_TIENDA.map((b) => b.title), Object.values(SUCURSALES).map((s) => s.nombre));
});

// El horario con el que el bot sabe qué tiendas abren (`abre`) es el mismo que dice el texto que viene del sitio.
test('#1034: las horas de apertura estructuradas coinciden con el horario publicado', () => {
  const hora = (h) => `${h % 12 || 12}:00 ${h < 12 ? 'a. m.' : 'p. m.'}`;
  for (const [clave, s] of Object.entries(SUCURSALES)) {
    assert.ok(s.horario.includes(`${hora(s.abre.semana[0])} a ${hora(s.abre.semana[1])}`), `${clave}: semana`);
    if (s.abre.domingo) assert.ok(`${s.horario}; ${s.horarioExtra}`.includes(`${hora(s.abre.domingo[0])} a ${hora(s.abre.domingo[1])}`), `${clave}: domingo`);
    else assert.match(s.horarioExtra, /cerrado/);
  }
});

test('#1034: «¿está abierto?» usa la hora de tienda; sin horario confirmado de 24, 25 y 31 de diciembre ni 1 de enero no se afirma nada', () => {
  const a = (iso) => tiendasAbiertas(Date.parse(iso));
  // UTC-6: 18:00Z = 12:00 en San Luis Potosí. 7/12/2026 es lunes; 13/12 domingo.
  assert.deepEqual(a('2026-12-07T18:00:00Z'), ['Soledad', 'Coronel Romero', 'Av. Salk']);
  assert.deepEqual(a('2026-12-08T01:30:00Z'), ['Soledad', 'Av. Salk']);   // lunes 19:30: Romero cerró a las 19:00
  assert.deepEqual(a('2026-12-08T02:00:00Z'), []);                        // lunes 20:00: todas cerradas
  assert.deepEqual(a('2026-12-07T16:59:00Z'), ['Coronel Romero', 'Av. Salk']); // 10:59: Soledad abre a las 11:00
  assert.deepEqual(a('2026-12-13T18:00:00Z'), ['Soledad', 'Av. Salk']);   // domingo 12:00: Romero cerrada
  assert.deepEqual(a('2026-12-13T22:00:00Z'), ['Soledad']);               // domingo 16:00: Salk cerró a las 15:00
  for (const fecha of ['2027-12-24T18:00:00Z', '2027-12-25T18:00:00Z', '2027-12-31T18:00:00Z', '2028-01-01T18:00:00Z']) {
    assert.equal(a(fecha), null, fecha);
    assert.match(contextoHora(Date.parse(fecha)), /día festivo sin horario confirmado.*ESCALAR/);
  }
  assert.notEqual(a('2026-12-26T18:00:00Z'), null);
  assert.match(contextoHora(Date.parse('2026-12-07T18:00:00Z')), /lunes.*7 de diciembre de 2026.*12:00 p.s?m..*Abiertas ahora: Soledad, Coronel Romero, Av. Salk/s);
  assert.match(contextoHora(Date.parse('2026-12-08T02:00:00Z')), /Todas las tiendas están cerradas/);
});

test('#1209: Navidad y Año Nuevo 2026 con el horario confirmado; pasadas las fiestas deja de decirse', () => {
  const a = (iso) => tiendasAbiertas(Date.parse(iso));
  for (const dia of ['2026-12-24', '2026-12-31']) {
    assert.deepEqual(a(`${dia}T17:30:00Z`), ['Coronel Romero', 'Av. Salk']);   // 11:30: Soledad abre a las 12:00
    assert.deepEqual(a(`${dia}T18:00:00Z`), ['Soledad', 'Coronel Romero', 'Av. Salk']);
  }
  assert.deepEqual(a('2026-12-25T02:30:00Z'), ['Soledad']);                    // 24 a las 20:30: Salk cerró a las 19:00
  assert.deepEqual(a('2026-12-25T18:00:00Z'), []);
  assert.deepEqual(a('2027-01-01T18:00:00Z'), []);
  const antes = Date.parse('2026-12-22T18:00:00Z'), despues = Date.parse('2027-01-02T18:00:00Z');
  assert.match(fichaDe('salk', antes)[0].cuerpo, /24 y 31 de diciembre: 11:00 a\. m\. a 7:00 p\. m\.; 25 de diciembre y 1 de enero: cerrado$/);
  assert.doesNotMatch(fichaDe('salk', despues)[0].cuerpo, /diciembre/);
  assert.match(promptDe(antes), /Soledad: 24 y 31 de diciembre: 12:00 p\. m\. a 9:00 p\. m\..*Coronel Romero: 24 y 31 de diciembre: 9:00 a\. m\. a 7:00 p\. m\..*viernes 8 de enero/);
});

test('#1034: el guion pide mensajes cortos, no inventa festivos y escala lo que gerencia no ha dicho', () => {
  assert.match(PROMPT, /dos o tres líneas como máximo, uno o dos emojis, una sola pregunta por mensaje y sin listas largas/);
  assert.match(promptDe(Date.parse('2027-01-02T18:00:00Z')), /24, 25 y 31 de diciembre ni el 1 de enero.*NUNCA afirmes que abren en horario normal.*ESCALAR/s);
  assert.match(PROMPT, /Mayoreo, factura, crédito y cada cuánto llega mercancía nueva.*ESCALAR/);
  assert.match(PROMPT, /Si saluda y pregunta.*contesta la pregunta sin bienvenida/);
  assert.match(PROMPT, /busca primero con buscar_productos/);
  assert.match(PROMPT, /Si responden con una sola palabra.*no repitas la pregunta/);
  // #1063: las fotos salen solo si el modelo las pide (FOTOS:) y no se repiten.
  assert.match(PROMPT, /línea FOTOS: con los códigos.*SOLO de piezas que respondan a lo que pidió.*sin esa línea no sale ninguna foto/);
  assert.match(PROMPT, /\[Fotos: …\] marca las que ya le llegaron: no las repitas/);
  assert.match(PROMPT, /«Número» de zapato o de talla no es el teléfono/);
});

test('el guion no confirma pagos hechos: los avisos y comprobantes los revisa el equipo', () => {
  assert.match(PROMPT, /Pagos: solo contestas la PREGUNTA por formas de pago.*NUNCA lo confirmes.*lo revisa el equipo.*ESCALAR/s);
});

// Issue #1044: una sola lista de grupos (site/src/grupos.mjs) para la ruta medible del sitio y para el asistente; las copias en HTML la vigila esta prueba.
test('#1044: GRUPOS coincide con enlaces.html e index.html, y la página /grupos tiene exactamente tres botones de tienda por la ruta medible', () => {
  assert.deepEqual(Object.keys(GRUPOS), Object.keys(SUCURSALES));
  for (const [clave, grupo] of Object.entries(GRUPOS)) {
    assert.equal(tienda(clave).group, grupo, `${clave}: enlaces.html`);
    assert.ok(indexHtml.includes(grupo), `${clave}: index.html`);
    assert.equal(SUCURSALES[clave].grupo, grupo);
  }
  assert.deepEqual(ORIGENES, ['bot', 'pagina', 'alta']);   // alta: bienvenida al socio desde la caja (#1147)
  const pagina = leer('grupos.html');
  assert.deepEqual([...pagina.matchAll(/<a class="tienda" data-tienda="(\w+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]),
    Object.keys(GRUPOS).map((c) => [c, new URL(enlaceMedible(c, 'pagina')).pathname]));
  assert.equal(pagina.match(/<a class="tienda"/g).length, 3);
});

test('#1044: «Unirme al grupo» de la ficha va por la ruta medible con origen bot y conserva el enlace directo para el respaldo', () => {
  for (const [clave, s] of Object.entries(SUCURSALES)) {
    const grupo = fichaDe(clave)[1].enlace;
    assert.equal(grupo.titulo, 'Unirme al grupo');
    assert.equal(grupo.url, `https://eldolaron.com/g/${clave}/bot`);
    assert.equal(grupo.directo, s.grupo);
    assert.equal(fichaDe(clave)[0].enlace.directo, undefined); // «Cómo llegar» no se mide
  }
});
