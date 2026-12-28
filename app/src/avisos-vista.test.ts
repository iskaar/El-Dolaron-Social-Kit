// node --test src/avisos-vista.test.ts
// Lógica de la pantalla /avisos (#1291).
import test from 'node:test';
import assert from 'node:assert/strict';
import { agrupar, apartadosDe, enTandas, hace, leerRuta, leerVer, pasoDePieza, queSigue, rutasDeTraslado, sincronizar } from '../public/avisos-vista.js';

const linea = (tienda: string, extra: Record<string, unknown> = {}) => ({ tienda, tienda_nombre: tienda, separada: false, en_camino: false, desde_nombre: null as string | null, ...extra });
const pedido = (folio: number, extra: Record<string, unknown> = {}) => ({ folio, vendedora: 'portal', estado: 'apartado', entrega: 'tienda', guia: '', vence_en: '2027-01-05',
  anticipo: 0, saldo: 0, liquidado_en: null, recoge_en: 'romero', recoge_en_nombre: 'romero', reporte: null, en_linea: null, lineas: [linea('salk')], ...extra });

test('?ver= y la ruta de la notificación: solo un folio o una pestaña, y solo de /avisos', () => {
  assert.deepEqual(leerVer('P-35'), { folio: 35 });
  for (const tab of ['pagos', 'sinexistencia', 'faltantes', 'sinetiqueta']) assert.deepEqual(leerVer(tab), { tab });
  for (const malo of [null, '', 'P-', 'otra', 'P-35x']) assert.equal(leerVer(malo), null, String(malo));
  assert.deepEqual(leerRuta('/avisos?ver=P-7'), { folio: 7 });
  for (const malo of [undefined, '/avisos', '/pedidos?ver=P-7', 'https://otro.mx/avisos?ver=P-7', '/avisos?ver=P-7&x=1']) assert.equal(leerRuta(malo), null, String(malo));
});

test('paso de cada pieza y «Qué sigue»', () => {
  const paso = (extra: Record<string, unknown>, l: ReturnType<typeof linea>) => pasoDePieza(pedido(1, extra), l);
  assert.equal(paso({}, linea('salk')), 'por_separar');
  assert.equal(paso({}, linea('salk', { separada: true })), 'espera_pago');
  assert.equal(paso({ saldo: 100 }, linea('salk', { separada: true })), 'por_mandar');
  assert.equal(paso({ saldo: 100 }, linea('romero', { separada: true, en_camino: true })), 'en_camino');
  assert.equal(paso({}, linea('romero', { separada: true })), 'lista');
  // Compra en línea sin pago a la vista: el servidor no deja separarla.
  assert.equal(paso({ vendedora: 'en-linea' }, linea('salk')), 'espera_pago');
  assert.equal(paso({ vendedora: 'en-linea', en_linea: { estado: 'por_confirmar' } }, linea('salk')), 'por_separar');

  const sigue = (extra: Record<string, unknown>) => queSigue(pedido(1, extra));
  assert.equal(sigue({ reporte: { id: 1 } }), 'Revisar su pago');
  assert.equal(sigue({}), 'Separar en salk');
  assert.equal(sigue({ saldo: 100, lineas: [linea('salk', { separada: true })] }), 'Mandar de salk a romero');
  assert.equal(sigue({ saldo: 100, lineas: [linea('romero', { separada: true, en_camino: true, desde_nombre: 'salk' })] }), 'En camino de salk');
  assert.equal(sigue({ lineas: [linea('romero', { separada: true })] }), 'Espera su pago');
  assert.equal(sigue({ saldo: 100, lineas: [linea('romero', { separada: true })] }), 'Listo para entregar');
});

test('apartados: en línea arriba del que vence primero; fuera lo entregado y lo cancelado', () => {
  const { enLinea, otros } = apartadosDe([
    pedido(1, { vence_en: '2027-01-09' }), pedido(2, { vence_en: '2027-01-02', vendedora: 'whatsapp' }), pedido(3, { vendedora: 'ana@prueba.mx' }),
    pedido(4, { estado: 'cancelado' }), pedido(5, { estado: 'vendido' }), pedido(6, { estado: 'vendido', entrega: 'envio', vendedora: 'en-linea' }),
  ]);
  assert.deepEqual(enLinea.map((p) => p.folio), [2, 1, 6]);
  assert.deepEqual(otros.map((p) => p.folio), [3]);
});

test('traslados: por ruta, con las piezas fuera de su tienda o en camino y los traspasos abiertos', () => {
  const rutas = rutasDeTraslado([
    pedido(1, { lineas: [linea('salk'), linea('romero')] }),
    pedido(2, { saldo: 100, lineas: [linea('romero', { separada: true, en_camino: true, desde_nombre: 'salk' })] }),
  ], [
    { situacion: 'pedida', origen_nombre: 'soledad', destino_nombre: 'salk' },
    { situacion: 'rechazada', origen_nombre: 'soledad', destino_nombre: 'salk' },
  ]);
  assert.deepEqual(rutas.map((r) => [r.de, r.a, r.piezas.map((x) => x.paso)]),
    [['salk', 'romero', ['por_separar', 'en_camino']], ['soledad', 'salk', ['por_mandar']]]);
});

test('informativos: por pieza (o descripción) y tienda, con la fecha más reciente', () => {
  const grupos = agrupar([
    { codigo: 'ED-1', tienda_nombre: 'Salk', ajustado_en: '2026-12-01', clave: 'x:1' },
    { codigo: 'ED-1', tienda_nombre: 'Salk', ajustado_en: '2026-12-03', clave: 'x:2' },
    { codigo: 'ED-1', tienda_nombre: 'Soledad', ajustado_en: '2026-12-02', clave: 'x:3' },
    { nombre: 'Juguete ', tienda_nombre: 'Salk', creado_en: '2026-12-01', clave: 'e:1' },
    { nombre: 'juguete', tienda_nombre: 'Salk', creado_en: '2026-12-04', clave: 'e:2' },
  ]);
  assert.deepEqual(grupos.map((g) => [g.ultima, g.claves]), [['2026-12-04', ['e:2', 'e:1']], ['2026-12-03', ['x:2', 'x:1']], ['2026-12-02', ['x:3']]]);
  assert.deepEqual(enTandas(Array.from({ length: 450 }, (_, i) => i)).map((t) => t.length), [200, 200, 50]);
  const ahora = Date.parse('2026-12-28T12:00:00Z');
  assert.deepEqual(['2026-12-28T11:59:40Z', '2026-12-28T11:55:00Z', '2026-12-28T09:00:00Z', '2026-12-26T12:00:00Z'].map((i) => hace(i, ahora)),
    ['ahora', 'hace 5 min', 'hace 3 h', 'hace 2 días']);
});

/** Un contenedor de mentira con lo que usa `sincronizar`. */
function contenedor() {
  const children: any[] = [];
  const nodo = (texto: string) => {
    const n: any = { texto, dataset: {}, contains: (x: unknown) => x === n.campo, querySelectorAll: () => [],
      remove: () => children.splice(children.indexOf(n), 1), replaceWith: (otro: unknown) => children.splice(children.indexOf(n), 1, otro) };
    return n;
  };
  const cont = { children, insertBefore: (n: any, ref: any) => {
    if (children.includes(n)) children.splice(children.indexOf(n), 1);
    children.splice(ref ? children.indexOf(ref) : children.length, 0, n);
  } };
  const pintar = (lista: [string, string][], activo: unknown = null) => sincronizar(cont, lista.map(([k, t]) => ({ k, firma: t, crear: () => nodo(t) })), activo);
  return { children, pintar, textos: () => children.map((n) => n.texto) };
}

test('repintado: lo que no cambió es el mismo nodo, lo que se está escribiendo espera y lo que ya no está se quita', () => {
  const c = contenedor();
  c.pintar([['a', '1'], ['b', '1']]);
  const [a, b] = c.children;
  c.pintar([['n', '1'], ['a', '1'], ['b', '1']]);
  assert.deepEqual(c.children.slice(1), [a, b]);
  const campo = { value: 'Sí, es' };
  b.campo = campo;
  c.pintar([['a', '2'], ['b', '2']], campo);
  assert.deepEqual(c.textos(), ['2', '1']);
  assert.equal(c.children[1], b, 'la tarjeta donde se escribe no se toca');
  c.pintar([['a', '2'], ['b', '2']]);
  assert.deepEqual(c.textos(), ['2', '2']);
  c.pintar([['b', '2']]);
  assert.equal(c.children.length, 1);
});
