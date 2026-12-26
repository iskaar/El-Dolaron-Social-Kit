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

test('/mercadolibre (#558): las otras categorías se ven con su ruta, y al cambiar de categoría no se queda un valor que la nueva no tiene', () => {
  const html = fuente('mercadolibre.html');
  assert.match(html, /otras\.map\(\(s\) =>\s+h\('button'/, 'las otras sugerencias son botones, no solo opciones del menú');
  const nombre = /const nombreCategoria = [^\n]+/.exec(html)![0];
  const ctx: Record<string, any> = {};
  const genero = (valores: [string, string][]) => ({ id: 'GENDER', tipo: 'list', valores: valores.map(([id, nombre]) => ({ id, nombre })), valor_sugerido: null });
  runInNewContext(`let prop, p = {}, f = { attr: { GENDER: { sel: '371795', txt: '', origen: 'editado' } } }; const OTRO = '__otro__', centavosATexto = String, prellenar = () => ({ sel: '', txt: '', origen: null });
    ${nombre} ${funcion(html, 'cargarPropuesta')}
    this.nombreCategoria = nombreCategoria; this.cargar = (r) => { cargarPropuesta(r, true); return f.attr.GENDER.sel; };`, ctx);
  assert.equal(ctx.nombreCategoria({ ruta: 'Bebés › Ropa y Calzado para Bebés', categoria_nombre: 'Pantalones', dominio: 'MLM-PANTS' }), 'Bebés › Ropa y Calzado para Bebés › Pantalones');
  assert.equal(ctx.nombreCategoria({ categoria_nombre: 'Tenis', dominio: 'MLM-SNEAKERS' }), 'Tenis (MLM-SNEAKERS)');
  assert.equal(ctx.cargar({ propuesta: { atributos: [genero([['371795', 'Bebés'], ['339667', 'Niños']])] } }), '371795', 'la nueva categoría lo tiene: se conserva');
  assert.equal(ctx.cargar({ propuesta: { atributos: [genero([['339667', 'Niños'], ['339668', 'Niñas']])] } }), '', 'el calzado no tiene «Bebés»');
});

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
