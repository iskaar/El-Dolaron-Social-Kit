// node --test src/tienda-en-insert.test.ts
// DAT-08 (#1161): las columnas de tienda con `default 'soledad'` (ventas.tienda, devoluciones.tienda, pedidos.recoge_en, pedido_lineas.tienda y
// conteo_ajustes.tienda, migraciones 076 a 078) mandan callado a Soledad lo que un INSERT nuevo olvide. Esta guardia recorre el código del Worker
// y falla si un INSERT a esas tablas no nombra su columna de tienda: el día que alguien agregue un camino nuevo (mayoreo, ajuste en sucursal),
// la prueba lo dice antes de que los reportes por tienda se desvíen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

/** Tabla → su columna de tienda (la que tiene `default 'soledad'`). */
const COLUMNA: Record<string, string> = {
  ventas: 'tienda', devoluciones: 'tienda', pedidos: 'recoge_en', pedido_lineas: 'tienda', conteo_ajustes: 'tienda',
};

/**
 * Los INSERT a conteo_ajustes que hoy no nombran la tienda, por archivo: todos ajustan `productos.stock`, que es la existencia de Soledad
 * (auditoría DAT-08, revisados uno por uno), así que el `default 'soledad'` es correcto. Un INSERT nuevo sin tienda en cualquier archivo
 * sube la cuenta y la prueba falla: nómbrala (TIENDA_CENTRAL si de verdad es Soledad) en lugar de subir este número.
 */
const SOLEDAD_POR_OMISION: Record<string, number> = {
  'worker.ts': 5, 'piezas.ts': 3, 'upc-inventario.ts': 1, 'aprobaciones.ts': 1,
};

/** Cada `insert into <tabla> (<columnas>)` del texto (también `insert or ignore`), con sus columnas; sin lista de columnas, `null`. */
export function insertsA(texto: string, tablas: readonly string[]) {
  const salida: { tabla: string; columnas: string[] | null; linea: number }[] = [];
  const patron = /\binsert\s+(?:or\s+\w+\s+)?into\s+([a-z_]+)\b\s*(\(([^)]*)\))?/gi;
  for (const m of texto.matchAll(patron)) {
    const tabla = m[1].toLowerCase();
    if (!tablas.includes(tabla)) continue;
    const columnas = m[3] !== undefined && !/^\s*select\b/i.test(m[3]) ? m[3].split(',').map((c) => c.trim().toLowerCase()) : null;
    salida.push({ tabla, columnas, linea: texto.slice(0, m.index).split('\n').length });
  }
  return salida;
}

// Solo el código que corre en el Worker: fuera las pruebas y sus ayudas (prueba-d1.ts, tablero-prueba.ts), que siembran datos a mano.
const fuentes = readdirSync('src').filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'prueba-d1.ts' && !f.endsWith('-prueba.ts'));

test('DAT-08: todo INSERT a una tabla con tienda por omisión «soledad» nombra su columna de tienda', () => {
  const faltan: string[] = [];
  const sinTienda: Record<string, number> = {};
  for (const archivo of fuentes) {
    for (const i of insertsA(readFileSync(`src/${archivo}`, 'utf8'), Object.keys(COLUMNA))) {
      if (i.columnas?.includes(COLUMNA[i.tabla])) continue;
      if (i.tabla === 'conteo_ajustes' && i.columnas) { sinTienda[archivo] = (sinTienda[archivo] ?? 0) + 1; continue; }
      faltan.push(`src/${archivo}:${i.linea} insert into ${i.tabla} sin «${COLUMNA[i.tabla]}»`);
    }
  }
  assert.deepEqual(faltan, [], 'nombra la tienda: el valor por omisión la manda a Soledad sin avisar');
  for (const [archivo, n] of Object.entries(sinTienda))
    assert.ok(n <= (SOLEDAD_POR_OMISION[archivo] ?? 0), `src/${archivo}: ${n} insert into conteo_ajustes sin «tienda» (se esperaban a lo más ${SOLEDAD_POR_OMISION[archivo] ?? 0}). Nombra la tienda.`);
});

test('DAT-08: la guardia sí reconoce un INSERT que olvida la tienda (y uno sin lista de columnas)', () => {
  const tablas = Object.keys(COLUMNA);
  const malo = insertsA("db.prepare(`insert into ventas (id, total, caja)\n values (?, ?, ?)`)", tablas);
  assert.deepEqual(malo.map((i) => [i.tabla, i.columnas?.includes('tienda')]), [['ventas', false]]);
  assert.deepEqual(insertsA('insert or ignore into pedido_lineas (pedido_id, tienda) values (?, ?)', tablas)[0].columnas, ['pedido_id', 'tienda']);
  assert.equal(insertsA('insert into devoluciones select * from otra', tablas)[0].columnas, null);
  assert.deepEqual(insertsA('insert into ventas_lineas (x) values (1); insert into venta_lineas (x) values (1)', tablas), []);
});

/**
 * T3-11 (#1161): una carga de existencia por SQL a una sucursal (`carga-*.sql`) deja su renglón en conteo_ajustes (motivo 'entrada', con su
 * tienda), o el historial por tienda no cuadra con lo que hay. Las dos cargas de noviembre ya se ejecutaron así y no se tocan (no se editan
 * scripts ya corridos); cualquier carga nueva tiene que traer el renglón.
 */
const CARGAS_ANTERIORES = ['carga-romero-genericos.sql', 'carga-salk-genericos.sql'];
test('T3-11: una carga nueva por SQL que fija existencia de una sucursal también escribe su renglón en conteo_ajustes con la tienda', () => {
  const sinRastro = readdirSync('.').filter((f) => /^carga-.*\.sql$/.test(f) && !CARGAS_ANTERIORES.includes(f)).filter((f) => {
    const sql = readFileSync(f, 'utf8').replace(/--[^\n]*/g, '');
    if (!/\binsert\s+into\s+existencia_tienda\b/i.test(sql)) return false;
    return !insertsA(sql, ['conteo_ajustes']).some((i) => i.columnas?.includes('tienda') && i.columnas.includes('motivo'));
  });
  assert.deepEqual(sinRastro, []);
});
