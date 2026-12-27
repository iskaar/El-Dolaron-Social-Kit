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

test('/mercadolibre (#561): una pieza usada pide su defecto antes de publicar y calcula el neto con su envío y sin retención', () => {
  const html = fuente('mercadolibre.html');
  const ctx: Record<string, any> = {};
  const tabla = html.slice(html.indexOf('const TABLA_ENVIO_40545'), html.indexOf('];', html.indexOf('const TABLA_ENVIO_40545')) + 2);
  runInNewContext(`${tabla} let prop, f; const aCentavos = Number, valorAtributo = () => true; ${funcion(html, 'estimarNetoCliente')} ${funcion(html, 'faltante')}
    this.neto = estimarNetoCliente; this.falta = (usado, defecto) => { prop = { usado, atributos: [] }; f = { titulo: 'x', precio: '30000', categoria_id: 'MLM1', attr: {}, defecto }; return faltante(); };`, ctx);
  const envio = [6600, 7600, 7800];
  for (const [centavos, tramo] of [[9_800, 0], [18_000, 1], [29_800, 2], [60_000, 2]]) {
    assert.equal(ctx.neto(centavos, 'gold_special', 'ropa', envio), centavos - Math.round(centavos * 0.15) - envio[tramo]);
  }
  assert.equal(ctx.neto(18_000, 'gold_special', 'ropa', envio), 7_700, 'el mismo neto que da el servidor (mercadolibre.test.ts)');
  assert.equal(ctx.neto(18_000, 'gold_special', 'ropa'), 18_000 - 2_700 - 4_560 - 1_629, 'la pieza nueva no cambia');
  assert.ok(ctx.falta({ envio }, '').includes('estado real de la pieza'));
  assert.ok(!ctx.falta({ envio }, 'Caja rota').includes('estado real de la pieza'));
  assert.ok(!ctx.falta(null, '').includes('estado real de la pieza'), 'la pieza A no lo pide');
  assert.match(html, /if \(prop\.usado\) cuerpo\.defecto = f\.defecto\.trim\(\);/);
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

test('/mercadolibre (#629): cambiar el género vuelve a buscar las guías sin perder el formulario; una respuesta tardía no pisa a la nueva', async () => {
  const html = fuente('mercadolibre.html');
  assert.match(html, /if \(prop\.guia_tallas\?\.filtros\?\.includes\(a\.id\)\) buscarGuias\(\)/);
  const pendientes: ((r: unknown) => void)[] = [];
  const ctx: Record<string, any> = {
    dialogo: { open: true }, ref: { guia: { replaceChildren() {} } }, pintarGuia: () => null, revisar() {}, textoError: (_r: unknown, t: string) => t, elegidos: () => [],
    api: () => new Promise((ok) => { pendientes.push(ok); }),
    f: { categoria_id: 'MLM1', titulo: 'Lo que ya escribí', guia: '7', fila: '7:1' }, prop: { guia_tallas: { requerida: true, filtros: ['GENDER'], guias: [{ id: '7' }] } },
  };
  runInNewContext(`let turnoGuias = 0; async ${funcion(html, 'buscarGuias')}; ${funcion(html, 'ponerGuia')}; this.buscarGuias = buscarGuias;`, ctx);
  const primera = ctx.buscarGuias(), segunda = ctx.buscarGuias();
  assert.deepEqual([ctx.f.guia, ctx.f.fila, ctx.f.titulo], ['', '', 'Lo que ya escribí'], 'la guía del género anterior ya no vale');
  pendientes[1]({ ok: true, datos: { guia_tallas: { requerida: true, filtros: ['GENDER'], guias: [{ id: 'nueva' }] } } });
  await segunda;
  pendientes[0]({ ok: true, datos: { guia_tallas: { requerida: true, filtros: ['GENDER'], guias: [{ id: 'vieja' }] } } });
  await primera;
  assert.equal(ctx.prop.guia_tallas.guias[0].id, 'nueva');
});
