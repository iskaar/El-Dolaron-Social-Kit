// Issue #1025: el guion del asistente repite datos del sitio público (tiendas, horarios, grupos, apartado y
// envío). Como src/ayuda.test.ts con la guía de la caja, esta prueba falla si un dato del bot deja de
// coincidir con su fuente; así un cambio en el sitio obliga a actualizar el asistente en el mismo PR.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PROMPT, UBICACION } from './asistente.mjs';
import { BIENVENIDA, ENLACES, GRUPO_ROPA, SUCURSALES } from './sucursales.mjs';
import { respuestaPara } from './respuestas.mjs';

const leer = (ruta) => readFileSync(new URL(`../site/public/${ruta}`, import.meta.url), 'utf8');
const enlacesJs = leer('enlaces.js');
const indexHtml = leer('index.html');

/** Los campos `clave: "valor"` de una tienda dentro de STORES (enlaces.js). */
function tienda(clave) {
  const inicio = enlacesJs.indexOf(`    ${clave}: {`);
  assert.ok(inicio > 0, `STORES.${clave} no está en enlaces.js`);
  const bloque = enlacesJs.slice(inicio, enlacesJs.indexOf('\n    },', inicio));
  const campo = (nombre) => bloque.match(new RegExp(`\\b${nombre}: "([^"]*)"`))?.[1];
  return { address: campo('address'), ref: campo('ref'), hoursMain: campo('hoursMain'), hoursSub: campo('hoursSub'), maps: campo('maps'), group: campo('group') };
}

test('las 3 sucursales del asistente coinciden con STORES de site/public/enlaces.js', () => {
  assert.deepEqual(Object.keys(SUCURSALES), ['soledad', 'romero', 'salk']);
  for (const [clave, bot] of Object.entries(SUCURSALES)) {
    const sitio = tienda(clave);
    assert.equal(bot.direccion, sitio.address, `${clave}: dirección`);
    assert.equal(bot.referencia, sitio.ref, `${clave}: referencia`);
    assert.equal(bot.horario, sitio.hoursMain, `${clave}: horario`);
    assert.equal(bot.grupo, sitio.group, `${clave}: grupo de WhatsApp`);
    // Soledad usa el enlace corto aprobado (#583); debe apuntar a la misma dirección que el mapa del sitio.
    if (clave === 'soledad') assert.ok(decodeURIComponent(sitio.maps).includes('Jardín Hidalgo 129'));
    else assert.equal(bot.mapa, sitio.maps, `${clave}: cómo llegar`);
    // Soledad abre todos los días: su hoursSub («Lunes a domingo») solo repite el horario.
    if (bot.horarioExtra) assert.equal(bot.horarioExtra, sitio.hoursSub, `${clave}: horario extra`);
    else assert.equal(clave, 'soledad');
  }
});

test('el sitio de inicio (index.html) tiene las mismas tiendas, grupos y datos de apartado, envío y pago', () => {
  for (const bot of Object.values(SUCURSALES)) {
    assert.ok(indexHtml.includes(bot.grupo), `index.html no enlaza ${bot.grupo}`);
    assert.ok(indexHtml.includes(bot.referencia), `index.html no trae «${bot.referencia}»`);
    assert.ok(indexHtml.includes(bot.direccion), `index.html no trae ${bot.direccion}`);
  }
  assert.ok(indexHtml.includes(GRUPO_ROPA), 'index.html ya no enlaza el grupo de ropa');
  assert.ok(enlacesJs.includes(`SHARE_URL = "${ENLACES}"`), 'enlaces.js ya no se llama eldolaron.com/enlaces');
  assert.ok(indexHtml.includes('<dd>$100 · te la guardamos 7 días y puedes recoger en cualquiera de las 3 tiendas</dd>'));
  assert.ok(indexHtml.includes('<dd>Los viernes · gratis desde $1,000, si no $99 · pedidos hasta el jueves 8 p. m.</dd>'));
  assert.ok(indexHtml.includes('<dd>Efectivo, transferencia y tarjeta</dd>'));
  assert.ok(indexHtml.includes('WhatsApp: 444 543 7754'));
  // Lo mismo, dicho por el asistente.
  assert.match(respuestaPara('apartar'), /\$100.*7 días.*cualquiera de las 3 tiendas/);
  assert.match(respuestaPara('envios'), /viernes.*jueves a las 8 p\. m\..*\$99.*gratis desde \$1,000/s);
  assert.match(PROMPT, /efectivo, transferencia y tarjeta/);
  assert.match(PROMPT, /cuestan \$99 y son gratis desde \$1,000/);
  assert.match(PROMPT, /los pedidos entran hasta el jueves a las 8 p\. m\./);
});

test('el guion y la herramienta del asistente traen los datos de cada tienda y nunca un solo horario', () => {
  for (const bot of Object.values(SUCURSALES)) {
    for (const dato of [bot.direccion, bot.referencia, bot.horario, bot.mapa, bot.grupo]) assert.ok(PROMPT.includes(dato), `PROMPT sin «${dato}»`);
    assert.ok(BIENVENIDA.includes(bot.direccion) && BIENVENIDA.includes(bot.horario), `la bienvenida no lista ${bot.nombre}`);
  }
  assert.equal(UBICACION.tiendas.length, 3);
  assert.match(PROMPT, /NUNCA des un solo horario/);
  assert.doesNotMatch(PROMPT, /Horario: todos los días de 11:00 a 20:00/);
  assert.match(PROMPT, /«Himno Nacional»/);
});
