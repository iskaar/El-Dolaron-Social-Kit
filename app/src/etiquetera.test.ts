// node --test src/etiquetera.test.ts
// Solo el trabajo TSPL: el envio por BLE necesita la impresora enfrente y no se
// puede probar aqui. Lo que si se puede es que el texto salga dentro de la
// etiqueta, que es donde se rompio todo lo anterior.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tsplEtiqueta, tsplBanda, tsplMarco, tsplPruebaCodigo, tsplPruebaLargos, partirNombre, NOMBRE_MAX, NOMBRE_MAX_PIEZA, TSPL_REGLA, TSPL_CALIBRAR, tsplCodigo, tsplBulto, tsplCajaMayoreo, qrDeCaja, leerCodigos, tsplPrecio,
  reconectarEtiquetera, etiqueteraLista, reclamarEtiquetas, soltarEtiquetas, adoptarMarca, adoptarMarcas, olvidarMarca, marcarImpresa, impresas, desmarcarDesde } from '../public/etiquetera.js';
import qrcode from '../public/vendor/qrcode-generator.js';

// El letrero (#737) es la unica linea que cambia con la categoria: TEXT x,y,"3",0,2,2,"11".
const LETRERO = /^TEXT \d+,\d+,"3",0,2,2,"\d{1,2}"$/;

const PIEZA = {
  nombre: 'Taza de ceramica azul',
  precio: 12000,
  precio_lista: 19900,
  codigo: 'ED-000123',
  semana_ingreso: '2026-S38',
};

test('el trabajo abre con el tamano de la etiqueta y cierra imprimiendo', () => {
  const tspl = tsplEtiqueta(PIEZA);
  assert.ok(tspl.startsWith('SIZE 50.8 mm,25.4 mm\r\n'));
  assert.ok(tspl.includes('\r\nCLS\r\n'));
  assert.ok(tspl.trimEnd().endsWith('PRINT 1,1'));
});

test('las existencias se imprimen como copias, no como trabajos repetidos', () => {
  const tspl = tsplEtiqueta(PIEZA, 5);
  assert.ok(tspl.trimEnd().endsWith('PRINT 5,1'));
  assert.equal(tspl.match(/^PRINT /gm)?.length, 1);
});

test('el precio va en pesos redondeados, no en centavos', () => {
  assert.ok(tsplEtiqueta(PIEZA).includes('"$120"'));
});

test('el precio de lista se tacha con una barra encima', () => {
  const tspl = tsplEtiqueta(PIEZA);
  assert.ok(tspl.includes('"$199"'));
  assert.ok(/^BAR \d+,\d+,\d+,3$/m.test(tspl));
});

test('el precio de lista va a la derecha, mas chico que el de venta, sin encimarse', () => {
  for (const [precio, lista] of [[12000, 19900], [150000, 300000], [25000, 999900]]) {
    const lineas = tsplEtiqueta({ ...PIEZA, precio, precio_lista: lista }).split('\r\n');
    // TEXT x,y,"fuente",0,ampliacion,ampliacion,"texto"; ancho de letra: fuente 2 = 12, fuente 3 = 16
    const texto = (t: string) => {
      const [, x, fuente, amp] = lineas.find((l) => l.endsWith(`,"${t}"`))!.match(/^TEXT (\d+),\d+,"(\d)",0,(\d),/)!;
      return { x: Number(x), fuente: Number(fuente), amp: Number(amp), ancho: t.length * (Number(fuente) === 3 ? 16 : 12) * Number(amp) };
    };
    const venta = texto(`$${precio / 100}`);
    const antes = texto(`$${lista / 100}`);
    assert.ok(antes.fuente < venta.fuente && antes.amp <= venta.amp, 'debe ser mas chico');
    assert.ok(antes.x + antes.ancho <= 406, 'se sale de la etiqueta');
    assert.ok(venta.x + venta.ancho < antes.x, 'se encima con el precio de venta');
  }
});

test('sin precio de lista mayor no hay tachado', () => {
  const tspl = tsplEtiqueta({ ...PIEZA, precio_lista: 12000 });
  assert.ok(!tspl.includes('BAR '));
});

test('la barra codifica el numero sin "ED-" ni todos los ceros, como lo espera la caja', () => {
  assert.ok(tsplEtiqueta(PIEZA).includes(',"128",56,0,0,4,8,"0123"'));
  assert.ok(tsplEtiqueta(PIEZA).includes('"ED-000123 - 2026-S38"'));
});

test('un codigo bajo no imprime un codigo128 de un digito', () => {
  // ED-000006 sin relleno seria "6": un Code128 de un solo caracter que el
  // lector de la caja no engancha (confirmado en hardware el 2026-09-22).
  const tspl = tsplEtiqueta({ ...PIEZA, codigo: 'ED-000006' });
  assert.ok(tspl.includes(',"128",56,0,0,4,8,"0006"'));
  assert.ok(!tspl.includes('"6"'));
});

test('un codigo de mas de 4 digitos no se recorta', () => {
  const tspl = tsplEtiqueta({ ...PIEZA, codigo: 'ED-012345' });
  assert.ok(tspl.includes(',"128",56,0,0,4,8,"12345"'));
});

test('el ancho de barra por omision es C (4 pts), no el mas angosto que paso', () => {
  // A, B y C sonaron con el lector el 2026-09-22; se deja en C por margen, no
  // porque A o B fallen.
  assert.ok(!tsplEtiqueta(PIEZA).includes(',0,0,2,4,'));
  assert.ok(tsplEtiqueta(PIEZA, 1, 0, 3).includes(',0,0,3,6,'));
});

test('la prueba de codigo saca las cuatro variantes letradas de /prueba-codigo', () => {
  const tspl = tsplPruebaCodigo();
  assert.equal(tspl.match(/^PRINT 1,1$/gm)?.length, 4);
  for (const [letra, barra, numero] of [
    ['A', 2, 'ED-000019'], ['B', 3, '000019'], ['C', 4, '019'], ['D', 5, '0019'],
  ] as const) {
    assert.ok(tspl.includes(`"${letra}: ${barra} pts = ${barra / 8} mm"`));
    assert.ok(tspl.includes(`,0,0,${barra},${barra * 2},"${numero}"`));
  }
});

test('el corrimiento de calibracion baja todo el contenido igual', () => {
  const sin = tsplEtiqueta(PIEZA, 1, 0);
  const con = tsplEtiqueta(PIEZA, 1, 40);
  const ys = (tspl: string) =>
    [...tspl.matchAll(/^(?:TEXT|BAR|BARCODE) \d+,(\d+),/gm)].map(([, y]) => Number(y));
  assert.deepEqual(ys(con), ys(sin).map((y) => y + 40));
});

test('un corrimiento negativo sube el diseno entero sin encimar renglones', () => {
  // Topar cada coordenada por separado aplastaba el nombre contra el precio.
  const tspl = tsplEtiqueta(PIEZA, 1, -500);
  const ys = [...tspl.matchAll(/^(?:TEXT|BAR|BARCODE) \d+,(-?\d+),/gm)].map(([, y]) => Number(y));
  assert.ok(Math.min(...ys) >= 0, `coordenada y negativa: ${Math.min(...ys)}`);
  const sin = [...tsplEtiqueta(PIEZA, 1, 0).matchAll(/^(?:TEXT|BAR|BARCODE) \d+,(\d+),/gm)]
    .map(([, y]) => Number(y));
  assert.deepEqual(ys, sin.map((y) => y - 8), 'el diseno tiene que subir completo');
});

test('sin calibrar, el corrimiento es cero: no hay numero inventado', () => {
  assert.equal(tsplEtiqueta(PIEZA), tsplEtiqueta(PIEZA, 1, 0));
});

test('nada se sale del ancho de la etiqueta', () => {
  const largo = tsplEtiqueta({ ...PIEZA, nombre: 'Palabra '.repeat(20), precio: 999900 });
  for (const [, x] of largo.matchAll(/^(?:TEXT|BAR|BARCODE) (\d+),/gm)) {
    assert.ok(Number(x) < 406, `coordenada x fuera de la etiqueta: ${x}`);
  }
});

test('las comillas del nombre no parten el comando TEXT en dos', () => {
  const tspl = tsplEtiqueta({ ...PIEZA, nombre: 'Playera 24" azul' });
  for (const linea of tspl.split('\r\n').filter((l) => l.startsWith('TEXT'))) {
    assert.equal(linea.match(/"/g)?.length, 4, `comillas desbalanceadas: ${linea}`);
  }
});

test('los acentos se quitan: la fuente de la impresora no los tiene', () => {
  assert.ok(tsplEtiqueta({ ...PIEZA, nombre: 'Muñeca de peluche' }).includes('Muneca'));
});

test('partirNombre usa dos renglones y no rebasa el ancho', () => {
  const renglones = partirNombre('Cobija matrimonial de invierno color gris jaspeado');
  assert.equal(renglones.length, 2);
  for (const r of renglones) assert.ok(r.length <= NOMBRE_MAX);
});

test('partirNombre corta con ".." lo que no cabe en dos renglones', () => {
  const renglones = partirNombre('palabra '.repeat(30));
  assert.equal(renglones.length, 2);
  assert.ok(renglones[1].endsWith('..'));
});

test('partirNombre parte una sola palabra larguisima en vez de dejarla salirse', () => {
  const [primero] = partirNombre('x'.repeat(NOMBRE_MAX + 20));
  assert.equal(primero.length, NOMBRE_MAX);
});

test('partirNombre nunca devuelve vacio: una etiqueta sin nombre sigue siendo imprimible', () => {
  assert.deepEqual(partirNombre('   '), ['El Dolaron']);
});

test('la calibracion le pide a la impresora que mida el rollo', () => {
  assert.ok(TSPL_CALIBRAR.includes('GAPDETECT'));
  assert.ok(TSPL_CALIBRAR.startsWith('SIZE 50.8 mm,25.4 mm'));
});

test('la regla marca cada 2 mm hasta cubrir la etiqueta', () => {
  const rayas = [...TSPL_REGLA.matchAll(/^BAR 0,(\d+),120,2$/gm)].map(([, y]) => Number(y));
  assert.deepEqual(rayas, Array.from({ length: 13 }, (_, i) => i * 16));
  assert.ok(TSPL_REGLA.includes('"24 mm"'));
  // El marco es la referencia: sin el no se sabe donde cree la impresora que
  // esta la etiqueta, que es justo lo que se esta midiendo.
  assert.ok(TSPL_REGLA.includes('BOX 0,0,405,202,2'));
});

test('el marco de prueba lleva su OFFSET y saca dos etiquetas', () => {
  const tspl = tsplMarco(-5);
  assert.ok(tspl.includes('\r\nOFFSET -5 mm\r\n'));
  assert.ok(tspl.includes('"OFFSET -5 mm"'));
  // Dos: la primera todavia sale con la parada anterior, la segunda es la buena.
  assert.ok(tspl.trimEnd().endsWith('PRINT 2,1'));
});

/* ---------- bandas (docs/PLAN-ETIQUETAS-POR-BANDA.md) ---------- */

const BANDA = { familia: 'General', precioPesos: 49, codigo: 'G49', semana: 'S38' };

test('el trabajo de banda abre con el tamano de la etiqueta y cierra imprimiendo el lote', () => {
  const tspl = tsplBanda(BANDA, 20);
  assert.ok(tspl.startsWith('SIZE 50.8 mm,25.4 mm\r\n'));
  assert.ok(tspl.includes('\r\nCLS\r\n'));
  assert.ok(tspl.trimEnd().endsWith('PRINT 1,20'));
  assert.equal(tspl.match(/^PRINT /gm)?.length, 1);
});

test('la familia va en mayusculas y el precio en pesos, sin nombre de pieza', () => {
  const tspl = tsplBanda(BANDA);
  assert.ok(tspl.includes('"GENERAL"'));
  assert.ok(tspl.includes('"$49"'));
  assert.ok(!tspl.includes('BAR ')); // sin precio de lista que tachar
});

test('el codigo de banda se dibuja completo, no se recorta como el de una pieza', () => {
  const tspl = tsplBanda(BANDA);
  assert.ok(tspl.includes(',"128",48,0,0,4,8,"G49"'));
  assert.ok(tspl.includes('"G49 - S38"'));
});

test('el ancho de barra de banda respeta el mismo parametro que las piezas', () => {
  assert.ok(tsplBanda(BANDA, 1, 0, 3).includes(',0,0,3,6,'));
});

test('el corrimiento de calibracion tambien mueve la banda entera', () => {
  const sin = tsplBanda(BANDA, 1, 0);
  const con = tsplBanda(BANDA, 1, 40);
  const ys = (tspl: string) =>
    [...tspl.matchAll(/^(?:TEXT|BARCODE) \d+,(\d+),/gm)].map(([, y]) => Number(y));
  assert.deepEqual(ys(con), ys(sin).map((y) => y + 40));
});

test('nada de la banda se sale del ancho de la etiqueta', () => {
  const tspl = tsplBanda({ ...BANDA, familia: 'Ropa', precioPesos: 199, codigo: 'R199' });
  for (const [, x] of tspl.matchAll(/^(?:TEXT|BARCODE) (\d+),/gm)) {
    assert.ok(Number(x) < 406, `coordenada x fuera de la etiqueta: ${x}`);
  }
});

test('el historial anota lo que se envio, y un corte se ve como corte', async () => {
  const guardado = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => guardado.set(k, v) };
  const { mandarCopias, historialTexto } = await import('../public/etiquetera.js');
  assert.match(historialTexto(), /Todavia no se ha enviado nada/);
  // Sin impresora conectada mandarTspl devuelve false: nada sale, y asi debe quedar anotado.
  assert.equal(await mandarCopias('x', 3, undefined, 'Taza azul'), false);
  assert.match(historialTexto(), /Taza azul: SE CORTO \(0 de 3\)/);
  delete (globalThis as any).localStorage;
});

test('una banda de familia larga y codigo de 5 caracteres cabe en la etiqueta', () => {
  const tspl = tsplBanda({ familia: 'Cuidado personal y bebé con un nombre larguísimo de más', precioPesos: 199, codigo: 'CU199', semana: 'S38' }, 1, 0, 4);
  const nombre = tspl.split('\r\n').find((l) => l.startsWith('TEXT 16,8,'))!;
  assert.ok(nombre.match(/"([^"]*)"$/)![1].length <= NOMBRE_MAX);
  // El codigo de barras a modulo 4: (11 x (caracteres + 2) + 13) x 4 puntos, centrado con 16 de margen.
  const barra = tspl.split('\r\n').find((l) => l.startsWith('BARCODE'))!;
  const x = Number(barra.match(/^BARCODE (\d+),/)![1]);
  assert.ok(x >= 16 && x + (11 * (5 + 2) + 13) * 4 <= 406 - 16);
});

test('el historial dice POR QUE se corto, no solo que se corto', async () => {
  const guardado = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => guardado.set(k, v) };
  const { mandarCopias, historialTexto, errorEnvio } = await import('../public/etiquetera.js');
  await mandarCopias('x', 2, undefined, 'Aceite');
  assert.match(errorEnvio(), /no esta conectada/);
  assert.match(historialTexto(), /Aceite: SE CORTO \(0 de 2\)  \[la impresora no esta conectada\]/);
  delete (globalThis as any).localStorage;
});

test('#825: imprimirEtiquetas nunca manda más etiquetas que la existencia de la pieza', async () => {
  const guardado = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => guardado.set(k, v) };
  const { imprimirEtiquetas, historialTexto } = await import('../public/etiquetera.js');
  // Sin impresora el envío se anota como corte: el historial dice cuántas se iban a mandar.
  assert.equal(await imprimirEtiquetas({ ...PIEZA, stock: 1 }, 3), false);
  assert.match(historialTexto(), /Taza de ceramica azul: SE CORTO \(0 de 1\)/);
  assert.doesNotMatch(historialTexto(), /0 de 3/);
  // Sin existencia no hay nada que mandar: no se anota un envío y NO devuelve false (eso significaría «se cayó el enlace»), avisa por qué.
  const antes = historialTexto();
  await assert.rejects(imprimirEtiquetas({ ...PIEZA, stock: 0 }, 2), /^Error: No hay piezas contadas de Taza de ceramica azul/);
  assert.equal(historialTexto(), antes);
  // Lo que no cuenta existencia conserva lo que se pida: bandas (sin_inventario, stock 0), y piezas sin `stock` numérico (calibración, pruebas).
  assert.equal(await imprimirEtiquetas({ ...PIEZA, stock: 0, sin_inventario: 1 }, 3), false);
  assert.match(historialTexto(), /Taza de ceramica azul: SE CORTO \(0 de 3\)/);
  await imprimirEtiquetas({ ...PIEZA, stock: undefined }, 4);
  assert.match(historialTexto(), /\(0 de 4\)/);
  await imprimirEtiquetas(PIEZA, 5);
  assert.match(historialTexto(), /\(0 de 5\)/);
  delete (globalThis as any).localStorage;
});

test('"no salio desde aqui" regresa esa pieza y las que se mandaron despues, no las de antes', async () => {
  const guardado = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => guardado.set(k, v) };
  const { marcarImpresa, desmarcarDesde, impresas } = await import('../public/etiquetera.js');
  marcarImpresa('a', '2026-09-25T18:28:00.000Z');
  marcarImpresa('b', '2026-09-25T18:28:25.000Z');
  marcarImpresa('c', '2026-09-25T18:29:00.000Z');
  desmarcarDesde('b');
  assert.deepEqual(Object.keys(impresas()), ['a']);
  desmarcarDesde('zzz');   // una que no esta marcada no borra nada
  assert.deepEqual(Object.keys(impresas()), ['a']);
  delete (globalThis as any).localStorage;
});

test('un cambio de precio despues de imprimir regresa la pieza a la lista; uno invisible en la etiqueta no', async () => {
  const guardado = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => guardado.set(k, v) };
  const { marcarImpresa, impresas, etiquetaVigente } = await import('../public/etiquetera.js');
  marcarImpresa('a', '2026-09-25T18:00:00.000Z', { precio: 19900, precio_lista: 39000 });
  const marca = impresas().a;
  assert.equal(etiquetaVigente(marca, { precio: 19900, precio_lista: 39000, stock: 3 }), true);
  assert.equal(etiquetaVigente(marca, { precio: 14900, precio_lista: 39000, stock: 3 }), false);
  assert.equal(etiquetaVigente(marca, { precio: 19900, precio_lista: 45000, stock: 3 }), false);   // el tachado cambio
  assert.equal(etiquetaVigente(marca, { precio: 14900, precio_lista: 39000, stock: 0 }), true);    // ya no queda ninguna
  assert.equal(etiquetaVigente(undefined, { precio: 19900, precio_lista: 0, stock: 1 }), false);   // nunca se imprimio

  // Sin precio de lista mayor, el tachado no sale: cambiarlo por debajo no toca la etiqueta.
  marcarImpresa('b', '2026-09-25T18:00:01.000Z', { precio: 9900, precio_lista: 0 });
  assert.equal(etiquetaVigente(impresas().b, { precio: 9900, precio_lista: 5000, stock: 1 }), true);

  // Las marcas viejas eran solo la hora: se leen como impresas.
  guardado.set('etiqueta-impresas', JSON.stringify({ c: '2026-09-25T17:00:00.000Z' }));
  assert.deepEqual(impresas().c, { hora: '2026-09-25T17:00:00.000Z' });
  assert.equal(etiquetaVigente(impresas().c, { precio: 1, precio_lista: 0, stock: 1 }), true);
  delete (globalThis as any).localStorage;
});

test('corregir nombre o talla despues de imprimir regresa la pieza para reimprimir (#361)', async () => {
  const guardado = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => guardado.set(k, v) };
  const { marcarImpresa, impresas, etiquetaVigente } = await import('../public/etiquetera.js');
  const pieza = { precio: 10000, precio_lista: 0, nombre: 'Playera Cat & Jack', talla: 'M', stock: 1 };
  marcarImpresa('a', '2026-10-18T18:00:00.000Z', pieza);
  const marca = impresas().a;
  assert.equal(etiquetaVigente(marca, pieza), true);
  assert.equal(etiquetaVigente(marca, { ...pieza, nombre: 'Sudadera All in Motion' }), false);
  assert.equal(etiquetaVigente(marca, { ...pieza, talla: 'L' }), false);
  assert.equal(etiquetaVigente(marca, { ...pieza, nombre: ' Playera Cat & Jack ' }), true);   // espacios no se imprimen
  // Marca de antes de guardar el nombre: solo el precio decide.
  guardado.set('etiqueta-impresas', JSON.stringify({ b: { hora: '2026-10-18T17:00:00.000Z', precio: 10000, precio_lista: 0 } }));
  assert.equal(etiquetaVigente(impresas().b, { ...pieza, nombre: 'Otra cosa' }), true);
  delete (globalThis as any).localStorage;
});

test('el grado A, B o C se imprime en un recuadro, sin tocar el resto de la etiqueta (#453)', () => {
  const sin = tsplEtiqueta(PIEZA);
  for (const [estado, letra, palabra] of [['nuevo', 'A', 'Nuevo'], ['danado', 'B', 'Danado'], ['liquidacion', 'C', 'Liquidacion']] as const) {
    const tspl = tsplEtiqueta({ ...PIEZA, estado_fisico: estado });
    const caja = tspl.match(/^BOX (\d+),(\d+),(\d+),(\d+),3$/m)!;
    assert.ok(caja, 'falta el recuadro');
    assert.ok(tspl.includes(`,"4",0,1,1,"${letra}"`), `falta la letra ${letra}`);
    // La palabra va al pie solo si no es A (A es lo de siempre) y la A deja el pie como estaba.
    assert.equal(tspl.includes(` - ${palabra}"`), letra !== 'A');
    if (letra === 'A') assert.ok(tspl.includes('"ED-000123 - 2026-S38"'));
    const [x0, y0, x1, y1] = caja.slice(1).map(Number);
    // Dentro de la etiqueta, a la derecha del precio de venta ($120 = 16..144), a la izquierda del precio de lista ($199) y arriba de las barras (y=108).
    assert.ok(x0 >= 16 + 4 * 32 && x1 <= 406 - 16 - 4 * 24, `recuadro fuera de su zona: ${caja[0]}`);
    assert.ok(y0 >= 54 && y1 <= 108);
    // Las barras, el precio y el nombre se quedan donde estaban.
    for (const linea of sin.split('\r\n').filter((l) => /^(TEXT|BAR|BARCODE) /.test(l) && !l.includes(`,"4",0`) && !l.endsWith(`"${pie(sin)}"`))) {
      assert.ok(tspl.includes(linea), `cambio: ${linea}`);
    }
  }
});

test('Ropa omite recuadro, letra y palabra del grado, incluso con estados anteriores; MG los conserva', () => {
  for (const estado_fisico of ['nuevo', 'danado', 'liquidacion']) {
    const mg = tsplEtiqueta({ ...PIEZA, categoria: 'hogar', estado_fisico });
    for (const ropa of [{ categoria: 'ropa' }, { precio_ropa: 12000 }]) {
      const tspl = tsplEtiqueta({ ...PIEZA, ...ropa, estado_fisico });
      assert.doesNotMatch(tspl, /^BOX |,"4",0,1,1,"[ABC]"| - (Nuevo|Danado|Liquidacion)"/m);
      assert.match(tspl, /"ED-000123 - 2026-S38"/);
      for (const linea of tspl.split('\r\n').filter(l => l && !l.includes(',170,') && !LETRERO.test(l)))
        assert.ok(mg.includes(linea), `Se conserva la calibración y el contenido: ${linea}`);
    }
    assert.match(mg, /^BOX /m);
    assert.match(mg, /,"4",0,1,1,"[ABC]"/);
  }
});

test('el grado interno de Ropa no pide reimpresión; nombre, talla y precio sí', async () => {
  const { etiquetaVigente } = await import('../public/etiquetera.js');
  const { avisoReimpresion } = await import('../public/ficha.js');
  const pieza = { ...PIEZA, categoria: 'ropa', talla: 'M', destino: 'etiqueta', stock: 2, estado_fisico: 'nuevo' };
  const marca = { ...pieza, estado_fisico: 'danado' };
  assert.equal(etiquetaVigente(marca, pieza), true);
  assert.equal(avisoReimpresion(marca, marca, pieza), null);
  for (const cambio of [{ nombre: 'Camisa' }, { talla: 'L' }, { precio: 10000 }]) {
    assert.equal(etiquetaVigente(marca, { ...pieza, ...cambio }), false);
    assert.doesNotMatch(avisoReimpresion(marca, marca, { ...pieza, ...cambio })!, /grado|A ·|B ·|C ·/);
  }
});

const pie = (tspl: string) => tspl.match(/^TEXT \d+,170,"1",0,1,1,"(.*)"$/m)![1];

test('sin precio de lista el recuadro del grado va al borde derecho; con precios largos no se encima (#453)', () => {
  const borde = tsplEtiqueta({ ...PIEZA, precio_lista: 0, estado_fisico: 'danado' }).match(/^BOX (\d+),/m)!;
  assert.equal(Number(borde[1]) + 44, 406 - 16);
  const largo = tsplEtiqueta({ ...PIEZA, precio: 150000, precio_lista: 999900, estado_fisico: 'liquidacion' });
  const [, x0, , x1] = largo.match(/^BOX (\d+),\d+,(\d+),/m)!.map(Number) as number[];
  assert.ok(x0 >= 16 + 5 * 32, 'se encima con el precio de venta');
  assert.ok(Number(largo.match(/^BAR (\d+),/m)![1]) > Number(largo.match(/^BOX \d+,\d+,(\d+),/m)![1]), 'se encima con el precio de lista');
});

test('la palabra del grado no se pasa del ancho del pie (#453)', () => {
  const tspl = tsplEtiqueta({ ...PIEZA, talla: 'XXL-TALLA-MUY-LARGA-QUE-NO-CABE', estado_fisico: 'liquidacion' });
  assert.ok(!tspl.includes('Liquidacion"'), 'la palabra no cabe y debe quedarse solo la letra');
  assert.ok(/^TEXT \d+,\d+,"4",0,1,1,"C"$/m.test(tspl));
});

test('cambiar el grado de una pieza etiquetada la regresa para reimprimir; marcas sin grado se leen como A (#453)', async () => {
  const guardado = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => guardado.set(k, v) };
  const { marcarImpresa, impresas, etiquetaVigente } = await import('../public/etiquetera.js');
  const pieza = { precio: 10000, precio_lista: 0, nombre: 'Playera', talla: 'M', stock: 1, estado_fisico: 'danado' };
  marcarImpresa('a', '2026-10-22T18:00:00.000Z', pieza);
  assert.equal(impresas().a.estado_fisico, 'danado');
  assert.equal(etiquetaVigente(impresas().a, pieza), true);
  assert.equal(etiquetaVigente(impresas().a, { ...pieza, estado_fisico: 'nuevo' }), false);
  assert.equal(etiquetaVigente(impresas().a, { ...pieza, estado_fisico: 'liquidacion' }), false);
  assert.equal(etiquetaVigente(impresas().a, { ...pieza, estado_fisico: 'liquidacion', stock: 0 }), true);   // sin existencia no hay etiqueta que cambiar

  // Marca guardada antes del grado: compatible con A, desactualizada si hoy es B o C.
  guardado.set('etiqueta-impresas', JSON.stringify({ v: { hora: '2026-10-22T17:00:00.000Z', precio: 10000, precio_lista: 0, nombre: 'Playera', talla: 'M' } }));
  assert.equal(etiquetaVigente(impresas().v, { ...pieza, estado_fisico: 'nuevo' }), true);
  assert.equal(etiquetaVigente(impresas().v, { ...pieza, estado_fisico: undefined }), true);
  assert.equal(etiquetaVigente(impresas().v, pieza), false);
  delete (globalThis as any).localStorage;
});

test('la prueba de codigos largos usa la etiqueta real y el mismo ancho de barra', () => {
  const tspl = tsplPruebaLargos();
  const barras = [...tspl.matchAll(/BARCODE (\d+),\d+,"128",56,0,0,(\d+),\d+,"(\d+)"/g)];
  assert.deepEqual(barras.map((b) => b[3]), ['9999', '10000', '99999', '100000', '999999']);
  assert.ok(barras.every((b) => b[2] === '4'), 'mismo modulo que la etiqueta real');
  assert.equal(tspl.match(/PRINT 1,1/g)?.length, 5);
});

test('la banda acepta SPEED solo si se pide, y PRINT 1,n para un lote en un solo trabajo', () => {
  assert.ok(!tsplBanda(BANDA, 80).includes('SPEED'));
  const rapido = tsplBanda(BANDA, 80, 0, 4, 3);
  assert.ok(rapido.includes('\r\nSPEED 3\r\n'));
  assert.ok(rapido.trimEnd().endsWith('PRINT 1,80'));
});

test('codigos ajenos (#321): solo la barra y el texto, y la barra se angosta para caber', () => {
  const ean = tsplCodigo('7501234567890', 0, 4);
  assert.match(ean, /BARCODE \d+,24,"128",112,0,0,2,4,"7501234567890"/);   // 13 caracteres: de 4 baja a 2
  assert.match(ean, /TEXT \d+,152,"3",0,1,1,"7501234567890"/);
  assert.ok(!/El Dolaron|\$/.test(ean));
  assert.match(tsplCodigo('SAL4', 0, 4), /"128",112,0,0,4,8,"SAL4"/);   // corto: se queda el calibrado
  assert.match(tsplCodigo('SAL-42', 0, 4), /"128",112,0,0,3,6,"SAL-42"/);
  assert.ok(tsplCodigo('SAL-42', 0, 4).endsWith('PRINT 1,1\r\n'));
});

test('leerCodigos: lo pegado de Excel, con cantidad o sin ella, y lo que no se puede imprimir', () => {
  const { filas, malas } = leerCodigos('Código\tCantidad\r\n7501234567890\t3\nSAL-0042\n\nABC;2\nDEF,0\ncon espacio\t1\n12345678901234\t1\nA"B\t1');
  assert.deepEqual(filas, [{ codigo: '7501234567890', cantidad: 3 }, { codigo: 'SAL-0042', cantidad: 1 }, { codigo: 'ABC', cantidad: 2 }]);
  assert.deepEqual(malas, ['Código\tCantidad', 'DEF,0', 'con espacio\t1', '12345678901234\t1', 'A"B\t1']);
});

test('reconectar sin clic (#440): sin getDevices o sin una AE240 recordada no hay nada que hacer; con una, queda lista', async () => {
  const navegador = globalThis.navigator as unknown as { bluetooth?: unknown };
  const aparato = (name: string) => ({
    name, addEventListener() {},
    gatt: { connected: false, disconnect() {}, connect: async () => ({ getPrimaryService: async () => ({
      getCharacteristic: async () => ({ properties: { writeWithoutResponse: true }, writeValueWithoutResponse: async () => {} }) }) }) },
  });
  try {
    navegador.bluetooth = {};   // Chrome sin getDevices
    assert.equal(await reconectarEtiquetera(), false);
    navegador.bluetooth = { getDevices: async () => [aparato('Otra cosa')] };
    assert.equal(await reconectarEtiquetera(), false);
    navegador.bluetooth = { getDevices: async () => { throw new Error('bloqueado'); } };
    assert.equal(await reconectarEtiquetera(), false);
    assert.equal(etiqueteraLista(), false);
    navegador.bluetooth = { getDevices: async () => [aparato('Otra cosa'), aparato('AE240-bt_1DDE-LE')] };
    assert.equal(await reconectarEtiquetera(), true);
    assert.equal(etiqueteraLista(), true);
  } finally { delete navegador.bluetooth; }
});

/** localStorage y fetch de mentira mientras corre `fn`. */
async function conNavegador<R>(fetchFalso: typeof fetch, fn: (almacen: Map<string, string>) => Promise<R> | R): Promise<R> {
  const almacen = new Map<string, string>(), g = globalThis as any;
  const previos = [Object.getOwnPropertyDescriptor(g, 'localStorage'), g.fetch];
  Object.defineProperty(g, 'localStorage', { configurable: true, writable: true,
    value: { getItem: (k: string) => almacen.get(k) ?? null, setItem: (k: string, v: string) => almacen.set(k, v), removeItem: (k: string) => almacen.delete(k) } });
  g.fetch = fetchFalso;
  try { return await fn(almacen); } finally {
    if (previos[0]) Object.defineProperty(g, 'localStorage', previos[0]); else delete g.localStorage;
    g.fetch = previos[1];
  }
}

test('reclamarEtiquetas (#440): manda ids, origen y versión; sin red lanza con sinRed; un error HTTP lanza sin sinRed', async () => {
  const llamadas: any[] = [];
  await conNavegador((async (ruta: string, op: any) => { llamadas.push({ ruta, ...op, body: JSON.parse(op.body) });
    return { ok: true, json: async () => ({ reclamadas: ['a'], marcas: {} }) }; }) as never, async () => {
    const r = await reclamarEtiquetas(['a'], { reimprimir: true, version: 'v1', origen: 'celular' });
    assert.deepEqual(r.reclamadas, ['a']);
    assert.deepEqual(llamadas[0].body, { ids: ['a'], reimprimir: true, version: 'v1', origen: 'celular' });
    assert.equal(llamadas[0].method, 'POST');
  });
  await conNavegador((async () => { throw new TypeError('Failed to fetch'); }) as never, async () => {
    await assert.rejects(() => reclamarEtiquetas(['a']), (e: any) => e.sinRed === true && /Sin red/.test(e.message));
  });
  await conNavegador((async () => ({ ok: false, status: 403, json: async () => ({ error: 'Tu cuenta no tiene permiso para esto.' }) })) as never, async () => {
    await assert.rejects(() => reclamarEtiquetas(['a']), (e: any) => e.sinRed === undefined && /permiso/.test(e.message));
  });
});

test('soltarEtiquetas (#440): lotes de 100, true si la base quedó sin ellas, false (sin lanzar) si falla', async () => {
  const lotes: number[] = [];
  await conNavegador((async (_r: string, op: any) => { lotes.push(JSON.parse(op.body).ids.length); assert.equal(op.method, 'DELETE'); return { ok: true }; }) as never, async () => {
    const ids = Array.from({ length: 230 }, (_, i) => String(i));
    assert.equal(await soltarEtiquetas(ids, Object.fromEntries(ids.map((i) => [i, 'H']))), true);
  });
  assert.deepEqual(lotes, [100, 100, 30]);
  await conNavegador((async () => { throw new Error('sin red'); }) as never, async () => assert.equal(await soltarEtiquetas(['a'], { a: 'H' }), false));
  await conNavegador((async () => ({ ok: false })) as never, async () => assert.equal(await soltarEtiquetas(['a'], { a: 'H' }), false));
});

test('marcas locales (#440): adoptar la de la base respeta la local igual, reemplaza la distinta y olvidarMarca la quita', async () => {
  await conNavegador((async () => { throw new Error('no se usa'); }) as never, async (almacen) => {
    const dice = (precio: number) => ({ etiqueta_en: '2026-10-23T10:00:00.000Z', etiqueta_precio: precio, etiqueta_precio_lista: 0, etiqueta_nombre: 'Playera', etiqueta_talla: 'M' });
    // Sin marca local: se adopta con la hora de la base, el grado de hoy y la señal de que ya está en la base.
    adoptarMarca('a', dice(9900), { estado_fisico: 'danado' });
    assert.deepEqual(impresas().a, { hora: '2026-10-23T10:00:00.000Z', precio: 9900, precio_lista: 0, nombre: 'Playera', talla: 'M', estado_fisico: 'danado', base: true, propia: false });
    // La local igual se respeta (su hora y su grado) y solo gana la señal de la base.
    marcarImpresa('b', '2026-10-23T09:00:00.000Z', { precio: 9900, precio_lista: 0, nombre: 'Playera', talla: 'M', estado_fisico: 'nuevo' });
    adoptarMarcas([['b', dice(9900), { estado_fisico: 'danado' }]]);
    assert.deepEqual(impresas().b, { hora: '2026-10-23T09:00:00.000Z', precio: 9900, precio_lista: 0, nombre: 'Playera', talla: 'M', estado_fisico: 'nuevo', base: true, propia: true });
    // La local distinta (otro dispositivo reimprimió con otro precio) se reemplaza.
    adoptarMarca('b', dice(8800), { estado_fisico: 'nuevo' });
    assert.equal(impresas().b.precio, 8800);
    assert.equal(impresas().b.hora, '2026-10-23T10:00:00.000Z');
    olvidarMarca('a');
    assert.deepEqual(Object.keys(impresas()), ['b']);
    assert.equal(JSON.parse(almacen.get('etiqueta-impresas')!).a, undefined);
    // «No salió desde aquí» devuelve las que se mandaron desde esa y las que siguen.
    marcarImpresa('c', '2026-10-23T11:00:00.000Z', { precio: 1 }); marcarImpresa('d', '2026-10-23T12:00:00.000Z', { precio: 1 });
    assert.deepEqual(desmarcarDesde('c').sort(), ['c', 'd']);
    assert.deepEqual(Object.keys(impresas()), ['b']);
    assert.deepEqual(desmarcarDesde('zzz'), []);
  });
});

test('«No salió desde aquí» solo considera marcas propias: una adoptada no se suelta y las viejas sin señal cuentan como propias (#464)', async () => {
  await conNavegador((async () => { throw new Error('no se usa'); }) as never, async (almacen) => {
    const dice = { etiqueta_en: '2026-10-23T12:00:00.000Z', etiqueta_precio: 1, etiqueta_precio_lista: 0, etiqueta_nombre: 'X', etiqueta_talla: '' };
    marcarImpresa('a', '2026-10-23T11:00:00.000Z', { precio: 1 });
    adoptarMarca('b', dice, {});   // de otro dispositivo, y posterior
    marcarImpresa('c', '2026-10-23T13:00:00.000Z', { precio: 1 });
    assert.equal(impresas().a.propia, true); assert.equal(impresas().b.propia, false);
    assert.deepEqual(desmarcarDesde('b'), []);                      // la adoptada no se puede soltar desde aquí
    assert.deepEqual(Object.keys(impresas()), ['a', 'b', 'c']);
    assert.deepEqual(desmarcarDesde('a').sort(), ['a', 'c']);       // las propias desde esa sí; la adoptada en medio se queda
    assert.deepEqual(Object.keys(impresas()), ['b']);
    almacen.set('etiqueta-impresas', JSON.stringify({ v: { hora: '2026-10-01T00:00:00.000Z', precio: 1 } }));   // de antes de adoptar: sin señal
    assert.deepEqual(desmarcarDesde('v'), ['v']);
  });
});

test('marcarImpresa guarda la hora del reclamo propio (en) para soltar solo ese reclamo (#464)', async () => {
  await conNavegador((async () => { throw new Error('no se usa'); }) as never, async () => {
    marcarImpresa('a', '2026-10-23T11:00:00.000Z', { precio: 1 }, true, '2026-10-23T11:00:00.123Z');
    assert.equal(impresas().a.en, '2026-10-23T11:00:00.123Z');
    marcarImpresa('b', '2026-10-23T11:00:00.000Z', { precio: 1 });
    assert.equal('en' in impresas().b, false);
  });
});

test('soltarEtiquetas con `en` (#464): manda la hora de cada reclamo y no suelta lo que no tiene hora', async () => {
  const cuerpos: any[] = [];
  await conNavegador((async (_r: string, op: any) => { cuerpos.push(JSON.parse(op.body)); return { ok: true }; }) as never, async () => {
    assert.equal(await soltarEtiquetas(['a', 'b'], { a: 'H1', b: undefined as never }), true);
    assert.deepEqual(cuerpos, [{ ids: ['a'], etiquetas_en: { a: 'H1' } }]);
    assert.equal(await soltarEtiquetas(['x'], { y: 'H' }), true);   // nada con hora: ni siquiera se llama
    assert.equal(cuerpos.length, 1);
    assert.equal(await soltarEtiquetas(['a']), true);               // sin `en` no hay reclamo propio que soltar: no se llama
    assert.equal(cuerpos.length, 1);
  });
});

test('reclamarEtiquetas (#464): solo una red caída permite seguir sin la base; un tiempo agotado no', async () => {
  const agotado = Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' });
  await conNavegador((async () => { throw agotado; }) as never, async () => {
    await assert.rejects(() => reclamarEtiquetas(['a']), (e: any) => e.sinRed === undefined && /no respondió a tiempo/.test(e.message));
  });
  await conNavegador((async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }) as never, async () => {
    await assert.rejects(() => reclamarEtiquetas(['a']), (e: any) => e.sinRed === undefined);
  });
  await conNavegador((async () => ({ ok: false, status: 503, json: async () => ({}) })) as never, async () => {
    await assert.rejects(() => reclamarEtiquetas(['a']), (e: any) => e.sinRed === undefined && /503/.test(e.message));
  });
  const navegador = globalThis.navigator as unknown as { onLine?: boolean };
  navegador.onLine = false;
  try {
    await conNavegador((async () => { throw agotado; }) as never, async () => {
      await assert.rejects(() => reclamarEtiquetas(['a']), (e: any) => e.sinRed === true);   // sin conexión declarada por el navegador
    });
  } finally { delete navegador.onLine; }
});

/* ---------- Letrero del plano (#737) ---------- */

type Caja = { que: string; x0: number; y0: number; x1: number; y1: number };
const LETRA: Record<number, number[]> = { 1: [8, 12], 2: [12, 20], 3: [16, 24], 4: [24, 32] };

/** El rectangulo de cada elemento de la etiqueta, a partir de las ordenes TSPL (el codigo de barras se estima como centrarBarras). */
function cajas(tspl: string): Caja[] {
  return tspl.split('\r\n').flatMap((l): Caja[] => {
    let m = l.match(/^TEXT (\d+),(\d+),"(\d)",0,(\d),(\d),"(.*)"$/);
    if (m) {
      const [x, y, f, ax, ay] = m.slice(1, 6).map(Number);
      return [{ que: l, x0: x, y0: y, x1: x + m[6].length * LETRA[f][0] * ax, y1: y + LETRA[f][1] * ay }];
    }
    if ((m = l.match(/^BAR (\d+),(\d+),(\d+),(\d+)$/))) return [{ que: l, x0: +m[1], y0: +m[2], x1: +m[1] + +m[3], y1: +m[2] + +m[4] }];
    if ((m = l.match(/^BOX (\d+),(\d+),(\d+),(\d+),\d+$/))) return [{ que: l, x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4] }];
    if ((m = l.match(/^BARCODE (\d+),(\d+),"128",(\d+),0,0,(\d+),\d+,"(.*)"$/))) {
      return [{ que: l, x0: +m[1], y0: +m[2], x1: +m[1] + (11 * (m[5].length + 2) + 13) * +m[4], y1: +m[2] + +m[3] }];
    }
    return [];
  });
}

test('el letrero se imprime arriba a la derecha y no toca nombre, precios, grado, barras ni pie (ropa y MG, con y sin lista)', () => {
  const nombres = ['Taza', 'Cobija matrimonial de invierno color gris jaspeado', 'x'.repeat(60)];
  const casos = [
    { categoria: 'ropa', nombre: 'Brasier Auden', numero: '8' },        // ropa, 1 digito
    { categoria: 'ropa', nombre: 'Playera Hanes', numero: '15' },       // ropa, 2 digitos
    { categoria: 'hogar', nombre: 'Cobija', numero: '33' },             // MG, 2 digitos
    { categoria: 'accesorios', nombre: 'Collar', numero: '7' },         // MG, 1 digito
  ];
  for (const caso of casos) for (const lista of [0, 39900, 999900]) for (const largo of nombres) for (const precio of [5000, 12000, 150000]) {
    const tspl = tsplEtiqueta({ ...PIEZA, categoria: caso.categoria, nombre: `${caso.nombre} ${largo}`,
      precio, precio_lista: lista > precio ? lista : 0, estado_fisico: 'danado' }, 1, 0, 4);
    const todas = cajas(tspl);
    const [letrero] = todas.filter((c) => LETRERO.test(c.que));
    assert.ok(letrero, 'falta el letrero');
    assert.equal(letrero.que.match(/"(\d+)"$/)![1], caso.numero);
    // Dentro de la etiqueta (margen derecho de 16) y por encima de y=58, donde empieza el grado.
    assert.ok(letrero.x0 >= 0 && letrero.x1 === 406 - 16 && letrero.y0 >= 0 && letrero.y1 <= 58, letrero.que);
    for (const otra of todas.filter((c) => c !== letrero)) {
      const separadas = otra.x1 <= letrero.x0 || otra.x0 >= letrero.x1 || otra.y1 <= letrero.y0 || otra.y0 >= letrero.y1;
      assert.ok(separadas, `el letrero (${letrero.que}) se encima con ${otra.que}`);
    }
    // El grado solo existe en MG y sigue ahi.
    assert.equal(/^BOX /m.test(tspl), caso.categoria !== 'ropa');
  }
});

test('el letrero se mueve con el corrimiento como el resto del diseno', () => {
  const y = (tspl: string) => Number(tspl.split('\r\n').find((l) => LETRERO.test(l))!.split(',')[1]);
  assert.equal(y(tsplEtiqueta(PIEZA, 1, 0, 4)), 8);
  assert.equal(y(tsplEtiqueta(PIEZA, 1, 20, 4)), 28);
  assert.equal(y(tsplEtiqueta(PIEZA, 1, -50, 4)), 0);   // el mismo tope que el primer renglon
});

test('el nombre de la etiqueta de pieza cede la esquina del letrero (25 caracteres por renglon)', () => {
  const [primero, segundo] = partirNombre('Cobija matrimonial de invierno color gris jaspeado', NOMBRE_MAX_PIEZA);
  assert.ok(primero.length <= NOMBRE_MAX_PIEZA && segundo.length <= NOMBRE_MAX_PIEZA);
  assert.ok(16 + NOMBRE_MAX_PIEZA * 12 <= 406 - 16 - 2 * 32);
  assert.ok(NOMBRE_MAX_PIEZA < NOMBRE_MAX);
});

test('el letrero sale de la categoria, el nombre, la marca y la talla de la pieza', () => {
  const numero = (pieza: object) => tsplEtiqueta({ ...PIEZA, ...pieza }).split('\r\n').find((l) => LETRERO.test(l))!.match(/"(\d+)"$/)![1];
  assert.equal(numero({ categoria: 'ropa', nombre: 'Blusa', marca: 'Universal Thread' }), '3');
  assert.equal(numero({ categoria: 'ropa', nombre: 'Playera', marca: 'Cat & Jack' }), '23');
  assert.equal(numero({ categoria: 'hogar', nombre: 'Toalla de playa' }), '35');
  assert.equal(numero({}), '25');   // sin categoria, como la pieza de prueba antigua
});

test('etiqueta del bulto (#795): destino, folio en Code 128 y en letras, y pie con origen, piezas y fecha', () => {
  const t = tsplBulto({ folio: 'BU-K7Q2M', destino: 'Coronel Romero', origen: 'Soledad', piezas: 48, fecha: '14/11/2026' }, 0, 4);
  assert.match(t, /TEXT \d+,8,"3",0,1,1,"A: CORONEL ROMERO"/);
  assert.match(t, /BARCODE \d+,44,"128",72,0,0,3,6,"BU-K7Q2M"/);   // 8 caracteres: de 4 baja a 3 para caber
  assert.match(t, /TEXT \d+,124,"3",0,2,2,"BU-K7Q2M"/);
  assert.match(t, /TEXT \d+,176,"2",0,1,1,"Soledad 48 pzas 14\/11\/2026"/);
  assert.ok(t.startsWith('SIZE 50.8 mm,25.4 mm') && t.endsWith('PRINT 1,1\r\n'));
  assert.ok(!/ED-/.test(t));
  assert.match(tsplBulto({ folio: 'BU-K7Q2M', destino: 'Avenida Salk', origen: 'Soledad', piezas: 1, fecha: 'x' }, 0, 4), /"A: AVENIDA SALK"/);
  assert.throws(() => tsplBulto({ folio: 'BU "2', destino: 'x', origen: 'y', piezas: 1, fecha: 'z' }));
});

test('#1134: la etiqueta del bulto de sucursal no cambia con la de la caja de mayoreo (mismos bytes)', () => {
  assert.equal(tsplBulto({ folio: 'BU-K7Q2M', destino: 'Coronel Romero', origen: 'Soledad', piezas: 48, fecha: '14/11/2026' }, 0, 4),
    'SIZE 50.8 mm,25.4 mm\r\nGAP 2 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\nTEXT 67,8,"3",0,1,1,"A: CORONEL ROMERO"\r\nBARCODE 19,44,"128",72,0,0,3,6,"BU-K7Q2M"\r\n'
    + 'TEXT 75,124,"3",0,2,2,"BU-K7Q2M"\r\nTEXT 47,176,"2",0,1,1,"Soledad 48 pzas 14/11/2026"\r\nPRINT 1,1\r\n');
});

/** La parte de texto del trabajo (antes del BITMAP), el encabezado del BITMAP y sus bytes. */
function partirCaja(bytes: Uint8Array) {
  const crudo = new TextDecoder('latin1').decode(bytes);
  const inicio = crudo.indexOf('BITMAP ');
  const encabezado = crudo.slice(inicio).match(/^BITMAP (\d+),(-?\d+),(\d+),(\d+),0,/)!;
  const [x, y, bytesFila, alto] = encabezado.slice(1).map(Number);
  const desde = inicio + encabezado[0].length;
  return { texto: crudo.slice(0, inicio).split('\r\n').filter(Boolean), x, y, bytesFila, alto, datos: bytes.slice(desde, desde + bytesFila * alto), cola: crudo.slice(desde + bytesFila * alto) };
}
const URL_CAJA = 'https://eldolaron.com/mayoreo?caja=BU-K7Q2M';
const CAJA = { folio: 'BU-K7Q2M', destino: 'Mayoreo', origen: 'Soledad', piezas: 30, fecha: '20/12/2026', tamano: 'Caja chica', qr: URL_CAJA };

test('#1134 caja de mayoreo: folio en Code 128 arriba, folio, tamaño y piezas en letras, y el QR como BITMAP a 4 puntos por módulo', () => {
  const { texto, x, y, bytesFila, alto, datos, cola } = partirCaja(tsplCajaMayoreo(CAJA, qrcode, 0, 4));
  assert.deepEqual(texto, ['SIZE 50.8 mm,25.4 mm', 'GAP 2 mm,0 mm', 'DIRECTION 1', 'CLS',
    'BARCODE 19,8,"128",40,0,0,3,6,"BU-K7Q2M"',   // la misma barra (3) y el mismo x que el bulto: la caja lo cobra igual
    'TEXT 16,64,"4",0,1,1,"BU-K7Q2M"', 'TEXT 16,106,"2",0,1,1,"CAJA CHICA 30 PZAS"', 'TEXT 16,140,"2",0,1,1,"ESCANEA EL QR"', 'TEXT 16,162,"2",0,1,1,"Y VE LO QUE TRAE"']);
  assert.deepEqual([x, y, bytesFila, alto], [272, 64, 15, 116]);   // versión 3: 29 módulos × 4 puntos
  assert.equal(datos.length, 15 * 116);
  assert.equal(cola, '\r\nPRINT 1,1\r\n');
  assert.ok(!/\$|precio/i.test(texto.join('\n')), 'la etiqueta no lleva precio');
  // Cada punto del BITMAP es el módulo del QR que le toca (0 = negro), y el relleno de la fila (4 bits) queda en blanco.
  const qr = qrDeCaja(qrcode, URL_CAJA, 'BU-K7Q2M');
  assert.equal(qr.getModuleCount(), 29);   // versión 3 gracias al folio alfanumérico
  const soloBytes = qrcode(0, 'M'); soloBytes.addData(URL_CAJA); soloBytes.make();
  assert.equal(soloBytes.getModuleCount(), 33, 'la URL entera en modo byte pediría versión 4: no cabría a 4 puntos');
  for (let f = 0; f < 116; f++) {
    for (let c = 0; c < 120; c++) {
      const negro = (datos[f * 15 + (c >> 3)] & (0x80 >> (c & 7))) === 0;
      assert.equal(negro, c < 116 && qr.isDark(Math.floor(f / 4), Math.floor(c / 4)), `punto ${c},${f}`);
    }
  }
  // Otra caja, otro QR.
  assert.notDeepEqual(partirCaja(tsplCajaMayoreo({ ...CAJA, folio: 'BU-AAAAA', qr: 'https://eldolaron.com/mayoreo?caja=BU-AAAAA' }, qrcode, 0, 4)).datos, datos);
});

test('#1134 caja de mayoreo: todo cabe en 406 × 203 con cualquier corrimiento, y el QR conserva 4 módulos de blanco', () => {
  for (const y0 of [-50, -16, -8, 0, 7, 24, 80]) {
    const { texto, x, y, alto } = partirCaja(tsplCajaMayoreo(CAJA, qrcode, y0, 4));
    const ys = texto.filter((l) => /^(TEXT|BARCODE)/.test(l)).map((l) => Number(l.split(',')[1]));
    assert.ok(Math.min(...ys) >= 0, `y0=${y0}`);
    assert.ok(y + alto + 16 <= 203, `y0=${y0}: el QR termina en ${y + alto}`);
    assert.ok(x + 116 + 16 <= 406 && x - 16 >= 16 + 20 * 12, 'blanco a la derecha y contra la columna de texto');
    const barras = Number(texto.find((l) => l.startsWith('BARCODE'))!.split(',')[1]);
    assert.ok(y - (barras + 40) >= 16, 'blanco entre las barras y el QR');
  }
  const y = (y0: number) => partirCaja(tsplCajaMayoreo(CAJA, qrcode, y0, 4)).y;
  assert.deepEqual([y(-16), y(0), y(5), y(24)], [56, 64, 69, 71]);   // topado arriba (-8) como las demás, y abajo (+7) por el QR
});

test('#1134 caja de mayoreo: renglón de tamaño dentro de la columna, folio que no se imprime y QR que no cabe', () => {
  for (const [tamano, piezas, renglon] of [['Caja mediana', 60, 'CAJA MEDIANA 60 PZAS'], ['Caja grande', 100, 'CAJA GRANDE 100 PZAS']] as const) {
    const texto = partirCaja(tsplCajaMayoreo({ ...CAJA, tamano, piezas }, qrcode, 0, 4)).texto;
    assert.ok(texto.includes(`TEXT 16,106,"2",0,1,1,"${renglon}"`), renglon);
    for (const l of texto.filter((t) => t.startsWith('TEXT 16,'))) {
      const [, fuente, contenido] = l.match(/"(\d)",0,1,1,"(.*)"$/)!;
      assert.ok(16 + contenido.length * (fuente === '4' ? 24 : 12) <= 272 - 16, l);
    }
  }
  assert.throws(() => tsplCajaMayoreo({ ...CAJA, folio: 'BU "2' }, qrcode, 0, 4));
  assert.throws(() => tsplCajaMayoreo({ ...CAJA, qr: `https://eldolaron.com/${'x'.repeat(200)}` }, qrcode, 0, 4), /no cabe/);
  // Una URL que no termina en el folio va entera en modo byte (no se parte a ciegas).
  assert.equal(qrDeCaja(qrcode, 'https://eldolaron.com/mayoreo', 'BU-K7Q2M').getModuleCount(), 29);
});

test('leerCodigos: una tercera columna opcional es el precio en pesos (con o sin $); un precio inválido manda el renglón a malas', () => {
  const { filas, malas } = leerCodigos('SK100\t544\t100\nSK20;742;$20\nSAL-1\t2\nSK5\t1\t0\nSK6\t1\t12.5\nSK7\t1\tcien');
  assert.deepEqual(filas, [{ codigo: 'SK100', cantidad: 544, precio: 100 }, { codigo: 'SK20', cantidad: 742, precio: 20 }, { codigo: 'SAL-1', cantidad: 2 }]);
  assert.deepEqual(malas, ['SK5\t1\t0', 'SK6\t1\t12.5', 'SK7\t1\tcien']);
});

test('tsplPrecio: el diseño de la banda sin renglón de familia, precio grande, barras del código y el código solo abajo', () => {
  const tspl = tsplPrecio('SK2750', 2750, 100, 0, 4);
  const lineas = tspl.trim().split('\r\n');
  assert.ok(lineas.some((l) => /^TEXT \d+,30,"3",0,3,3,"\$2750"$/.test(l)));
  assert.ok(lineas.some((l) => /^BARCODE \d+,110,"128",48,0,0,4,8,"SK2750"$/.test(l)));
  assert.ok(lineas.some((l) => /^TEXT \d+,164,"1",0,1,1,"SK2750"$/.test(l)));
  assert.equal(lineas.filter((l) => l.startsWith('TEXT')).length, 2);   // sin familia
  assert.equal(lineas.at(-1), 'PRINT 1,100');
  // La banda con familia no cambia: su renglón de arriba y «código - semana» abajo.
  const banda = tsplBanda({ familia: 'General', precioPesos: 49, codigo: 'G49', semana: 'S47' }, 1, 0, 4);
  assert.match(banda, /"GENERAL"/);
  assert.match(banda, /"G49 - S47"/);
});

test('leerCodigos: copiado de un chat los tabuladores llegan como espacios, y también sirven', () => {
  const { filas, malas } = leerCodigos('SK10    6       10\n  SK15 43 15  \nSK20, 742, 20');
  assert.deepEqual(filas, [{ codigo: 'SK10', cantidad: 6, precio: 10 }, { codigo: 'SK15', cantidad: 43, precio: 15 }, { codigo: 'SK20', cantidad: 742, precio: 20 }]);
  assert.deepEqual(malas, []);
});

test('imprimirPrecio: tandas de 100 con PRINT 1,n, cada tanda anotada en el historial; «Detener» corta entre tandas y queda anotado', async () => {
  const guardado = new Map<string, string>();
  const g = globalThis as any;
  g.localStorage = { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => guardado.set(k, v) };
  const navegador = globalThis.navigator as unknown as { bluetooth?: unknown };
  let enviado = '';
  const aparato = { name: 'AE240-bt_1DDE-LE', addEventListener() {},
    gatt: { connected: false, disconnect() {}, connect: async () => ({ getPrimaryService: async () => ({
      getCharacteristic: async () => ({ properties: { writeWithoutResponse: true },
        writeValueWithoutResponse: async (b: Uint8Array) => { enviado += new TextDecoder().decode(b); } }) }) }) } };
  try {
    navegador.bluetooth = { getDevices: async () => [aparato] };
    // Instancia nueva del módulo: la de arriba ya trae enlazada la impresora falsa de otra prueba.
    const ruta: string = '../public/etiquetera.js?imprimir-precio';
    const { reconectarEtiquetera, imprimirPrecio, historialTexto, detenerEnvio } = await import(ruta);
    assert.equal(await reconectarEtiquetera(), true);
    detenerEnvio(false);
    assert.equal(await imprimirPrecio('SK20', 20, 250), 250);
    assert.deepEqual(enviado.match(/PRINT 1,\d+/g), ['PRINT 1,100', 'PRINT 1,100', 'PRINT 1,50']);
    assert.match(historialTexto(), /SK20 \$20 \(201-250 de 250\): 50 enviadas[\s\S]*SK20 \$20 \(1-100 de 250\): 100 enviadas/);
    enviado = '';
    detenerEnvio(false);
    assert.equal(await imprimirPrecio('SK100', 100, 544, (n: number) => { if (n === 100) detenerEnvio(); }), 100);
    assert.deepEqual(enviado.match(/PRINT 1,\d+/g), ['PRINT 1,100']);
    assert.match(historialTexto().split('\n')[0], /SK100 \$100: SE CORTO \(0 de 444\)  \[detenido a mano\]/);
  } finally { delete navegador.bluetooth; delete g.localStorage; }
});
