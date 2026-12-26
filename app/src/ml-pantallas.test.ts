// node --test src/ml-pantallas.test.ts
// #1161: lo que las pantallas de Mercado Libre (/mercadolibre, /piso, /avisos, el menú) muestran según lo que manda el servidor.
// Se ejecutan las funciones de la pantalla con un DOM mínimo, sin navegador; el resto se revisa en el código fuente.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const fuente = (archivo: string) => readFileSync(`public/${archivo}`, 'utf8').replace(/\r\n/g, '\n');
/** El texto de una función de nivel superior del <script> (hasta la siguiente línea que cierra con «}»). */
const funcion = (codigo: string, nombre: string) => {
  const i = codigo.indexOf(`function ${nombre}(`);
  assert.ok(i >= 0, `no está: ${nombre}`);
  const j = codigo.indexOf('\n}\n', i);
  return codigo.slice(i, j + 2);
};

test('/avisos (#1161): cancelada que nadie apartó dice que no hay nada que enviar; apartada pide regresarla', () => {
  const ctx: Record<string, any> = {};
  runInNewContext(`${funcion(fuente('avisos.html'), 'queHacer')}; this.queHacer = queHacer;`, ctx);
  const [, apartada, botonA] = ctx.queHacer({ estado: 'cancelada', conflicto: false, apartada: true });
  assert.match(apartada, /regresa la pieza al piso/);
  assert.equal(botonA, 'Ya la regresé');
  const [, sinApartar, botonB] = ctx.queHacer({ estado: 'cancelada', conflicto: false, apartada: false });
  assert.match(sinApartar, /antes de que la apartaran: no hay nada que enviar/);
  assert.equal(botonB, 'Enterado');
});

test('/avisos (#566): mientras se escribe una respuesta la lista no se repinta; al soltar el campo sí, y lo escrito se conserva', () => {
  const html = fuente('avisos.html');
  const pintadas: unknown[][] = [];
  const lista = { contains: (x: unknown) => x === ctx.document.activeElement && ctx.document.activeElement.dentro, replaceChildren: (...f: unknown[]) => { pintadas.push(f); } };
  const ctx: Record<string, any> = { document: { activeElement: { value: '' } }, conteos: {}, firmas: {}, $: (id: string) => id.startsWith('l-') ? lista : {} };
  runInNewContext(`${funcion(html, 'pintarSeccion')}; this.pintar = (filas) => pintarSeccion('preguntas', { titulo: 'Preguntas', fila: (x) => x }, filas);`, ctx);
  ctx.pintar(['a']);
  ctx.document.activeElement = { value: 'Sí, es', dentro: true };
  ctx.pintar(['a', 'b']);
  assert.deepEqual([pintadas.length, ctx.conteos.preguntas], [1, 2], 'cuenta la nueva sin quitar el cursor');
  ctx.document.activeElement = { value: undefined, dentro: false };
  ctx.pintar(['a', 'b']);
  assert.deepEqual(JSON.parse(JSON.stringify(pintadas[1])), ['a', 'b']);
  assert.match(html, /#preguntas\[hidden\] \{ display: none; \}/, 'sin preguntas (o sin ser gerencia) la sección no se ve');
  assert.match(html, /respuesta\.value = borradores\[q\.pregunta_id\] \?\? ''/);
  assert.match(html, /pintarSeccion\('preguntas', .*cuerpo\.preguntas_ml \?\? \[\]\)/);
});

test('/mercadolibre (#1161): una publicación cerrada ofrece «Volver a publicar…»', () => {
  const html = fuente('mercadolibre.html');
  assert.match(html, /const publicable = !pub \|\| pub\.estado === 'cerrada' \|\|/);
  assert.match(html, /pub\.estado === 'cerrada' \? 'Volver a publicar…'/);
});

test('/mercadolibre (#1161): lo atendido en Avisos no pide empacar ni cancelar; el lote muestra el recargo configurado', () => {
  const html = fuente('mercadolibre.html');
  assert.match(html, /const conflicto = v\.conflicto && v\.estado !== 'cancelada' && !v\.atendida_en;/);
  assert.match(html, /Atendida en Avisos/);
  assert.match(html, /Con \+<span id="lote-pct">20<\/span> %/);
  assert.match(html, /\$\('lote-pct'\)\.textContent = String\(estado\.config\?\.ml_pct/);
  assert.doesNotMatch(html, /Precio mínimo de tienda|precio mínimo de tienda/);
  assert.equal(html.match(/Precio mínimo en Mercado Libre \(\$ MXN\)/g)?.length, 2);
});

test('/piso (#1161): en sucursal dice «solo para Soledad» y no escanea; «Editar» solo a quien puede editar', () => {
  const html = fuente('piso.html');
  assert.match(html, /if \(await esDeSucursal\(r\)\) return avisarSoloSoledad\(\);[\s\S]*if \(await esDeSucursal\(r\)\) return avisarSoloSoledad\(\);/);
  assert.match(html, /Esta pantalla es solo para Soledad/);
  assert.match(html, /if \(!codigo \|\| procesando \|\| soloSoledad\) return;/);
  assert.match(html, /puedeEditar \? h\('a', \{ class: 'boton', href: `\/pieza\?q=/);
  const menu = fuente('index.html');
  assert.match(menu, /const \{ correo, usuario, tienda, tienda_nombre \} = await/);
  assert.match(menu, /if \(!dueno && tienda && tienda !== 'soledad'\) piso\.hidden = true;/);
});
