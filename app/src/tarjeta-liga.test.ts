// node --test src/tarjeta-liga.test.ts
// Tarjeta compartible de competencia entre sucursales y revendedoras (#1038): solo porcentajes, cero pesos, escudos y permisos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda, PRODUCTO } from './prueba-d1.ts';
import { lunesDe, sumarDias } from './equipo.ts';
import { hoyTienda } from './reportes.ts';
import { TIENDAS, type Tienda } from './cuentas.ts';
import { ordenarSucursales } from './tarjeta-liga.ts';
import { ESCUDOS_SVG, TEMAS_TIENDA, escudoDataUrl } from '../public/escudos-sucursales.js';
import { rangoCorto, resumenSucursal, mensajeWhatsApp, ESCALONES_PCT } from '../public/tarjeta-liga.js';
import { ESCALONES } from '../public/vender.js';

const HOY = hoyTienda();
const LUNES_ACTUAL = lunesDe(HOY);
const LUNES_PASADO = sumarDias(LUNES_ACTUAL, -7);
const DESDE = Number(sumarDias(LUNES_PASADO, -28).replaceAll('-', ''));

const LLAVES_PROHIBIDAS = new Set(['ventas', 'linea', 'tope', 'subtotal', 'importe', 'falta', 'correo', 'total', 'precio']);

function revisarSinCifrasDeVenta(obj: unknown, ruta = '$') {
  if (Array.isArray(obj)) { obj.forEach((v, i) => revisarSinCifrasDeVenta(v, `${ruta}[${i}]`)); return; }
  if (!obj || typeof obj !== 'object') return;
  for (const [k, v] of Object.entries(obj)) {
    assert.equal(LLAVES_PROHIBIDAS.has(k), false, `No debe salir la llave sensible «${k}» en ${ruta}`);
    revisarSinCifrasDeVenta(v, `${ruta}.${k}`);
  }
}

function escenario() {
  const t = tienda();
  t.db.prepare(`insert into config (clave, valor) values ('bono_tienda_desde', ?)`).run(String(DESDE));
  const usuario = (correo: string, nombre: string, roles: string, tiendaCuenta = '') => t.db.prepare(
    `insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, ?, ?, 1, ?, '', '')`,
  ).run(correo, nombre, roles, tiendaCuenta);
  usuario('cajera@prueba.mx', 'Ana', 'cajero', 'soledad');
  usuario('captura@prueba.mx', 'Beto', 'capturista', 'soledad');
  usuario('rev1@prueba.mx', 'Lupita', 'revendedora', '');
  usuario('rev2@prueba.mx', 'Karla', 'revendedora', '');
  usuario('aux@prueba.mx', 'Luis', 'auxiliar', '');

  const venderEn = async (deTienda: Tienda, n: number, cuando: string) => {
    let suma = 0;
    for (let i = 0; i < n; i++) {
      const id = crypto.randomUUID();
      assert.equal((await t.pedir('/api/ventas', {
        id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000,
      })).status, 201);
      t.db.prepare('update ventas set creado_en = ?, tienda = ? where id = ?').run(cuando, deTienda, id);
      suma += (t.db.prepare('select total - devuelto - dolarones_devueltos as n from ventas where id = ?').get(id) as { n: number }).n;
    }
    return suma;
  };

  const ventaRevendedora = async (correoRev: string, n: number, cuando: string) => {
    let suma = 0;
    for (let i = 0; i < n; i++) {
      const id = crypto.randomUUID();
      assert.equal((await t.pedir('/api/ventas', {
        id, lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 25000,
      })).status, 201);
      const pedidoId = crypto.randomUUID();
      const folio = (t.db.prepare('select coalesce(max(folio), 0) + 1 as n from pedidos').get() as { n: number }).n;
      t.db.prepare(
        `insert into pedidos (id, folio, cliente, telefono, entrega, envio, vendedora, estado, vence_en, anticipo, forma_pago,
            saldo, saldo_vence_en, venta_id, creado_en, actualizado_en)
         values (?, ?, 'Clienta', '4441112222', 'tienda', 0, ?, 'vendido', '', 0, 'efectivo', 0, '', ?, ?, ?)`,
      ).run(pedidoId, folio, correoRev, id, cuando, cuando);
      t.db.prepare('update ventas set creado_en = ?, tienda = ?, pedido_id = ? where id = ?').run(cuando, 'soledad', pedidoId, id);
      suma += (t.db.prepare('select total - devuelto - dolarones_devueltos as n from ventas where id = ?').get(id) as { n: number }).n;
    }
    return suma;
  };

  return { t, venderEn, ventaRevendedora };
}

test('permisos y validación: solo dueño entra y rechaza semanas inválidas o futuras', async () => {
  const { t } = escenario();
  const original = t.env.DEV_USUARIO;
  try {
    for (const correo of ['cajera@prueba.mx', 'captura@prueba.mx', 'rev1@prueba.mx', 'aux@prueba.mx']) {
      t.env.DEV_USUARIO = correo;
      const r = await t.pedir('/api/reportes/equipo/tarjeta');
      assert.equal(r.status, 403, `${correo} no debe entrar a la tarjeta`);
    }
    t.env.DEV_USUARIO = original;
    assert.equal((await t.pedir('/api/reportes/equipo/tarjeta?semana=invalida')).status, 400);
    assert.equal((await t.pedir(`/api/reportes/equipo/tarjeta?semana=${sumarDias(LUNES_PASADO, 1)}`)).status, 400);
    assert.equal((await t.pedir(`/api/reportes/equipo/tarjeta?semana=${sumarDias(LUNES_ACTUAL, 7)}`)).status, 400);
  } finally { t.env.DEV_USUARIO = original; t.db.close(); }
});

test('cierre semanal: ordena por metas y porcentajes sin exponer pesos, y destaca a la mejor revendedora', async () => {
  const { t, venderEn, ventaRevendedora } = escenario();
  try {
    const miercoles = `${sumarDias(LUNES_PASADO, 2)}T18:00:00.000Z`;
    // Tope = 10 unidades.
    // Salk vende 4 piezas con venta minima de 2 -> Meta 1 = 4 (alcanzada, bolsa = bono de Meta 1, avanza en Meta 2 al 66 % -> 1er lugar).
    // Soledad vende 4 piezas con venta minima de 5 -> Meta 1 = 6.25 (64 % de Meta 1, sin bono -> 2do lugar).
    // Romero vende 3 piezas con venta minima de 2 -> paso la venta minima, pero Meta 1 = 4 (75 % de Meta 1, sin bono -> ojo: 75 % > 64 % -> 2do lugar; Romero 2do, Soledad 3ro).
    const salk = await venderEn('salk', 4, miercoles);
    const sol = await venderEn('soledad', 4, miercoles);
    const rom = await venderEn('romero', 3, miercoles);
    const unidad = Math.round(rom / 3);

    await t.pedir('/api/config', {
      bono_tienda_linea_salk: unidad * 2,
      bono_tienda_linea_soledad: unidad * 5,
      bono_tienda_linea_romero: unidad * 2,
      bono_tienda_meta_tope: unidad * 10,
      bono_tienda_pb: 100,
    }, 'PUT');

    // Revendedoras: Lupita vende 3, Karla vende 1 (no mueven el porcentaje de Soledad).
    await ventaRevendedora('rev1@prueba.mx', 3, miercoles);
    await ventaRevendedora('rev2@prueba.mx', 1, miercoles);

    const r = await t.pedir(`/api/reportes/equipo/tarjeta?semana=${LUNES_PASADO}`);
    assert.equal(r.status, 200);
    revisarSinCifrasDeVenta(r.cuerpo);
    const textoJson = JSON.stringify(r.cuerpo);
    assert.equal(textoJson.includes(String(salk)), false, 'no debe filtrar centavos de venta de Salk');
    assert.equal(textoJson.includes(String(sol)), false, 'no debe filtrar centavos de venta de Soledad');

    assert.equal(r.cuerpo.modo, 'cierre');
    assert.equal(r.cuerpo.dia, 7);
    assert.equal(r.cuerpo.ritmo_pct, 100);
    assert.deepEqual(r.cuerpo.lideres, ['salk']);
    assert.deepEqual(r.cuerpo.sucursales.map((s: { tienda: string; posicion: number }) => [s.tienda, s.posicion]), [
      ['salk', 1],
      ['romero', 2],
      ['soledad', 3],
    ]);

    const salkResp = r.cuerpo.sucursales[0];
    assert.equal(salkResp.logradas, 1);
    assert.equal(salkResp.total_metas, 4);
    assert.equal(salkResp.alcanzada, true);
    assert.equal(salkResp.pct_meta1, 100);
    assert.equal(salkResp.pct_visible, 66, '4 unidades de Meta 2 (6 unidades) = 66 %');
    assert.equal(salkResp.bolsa, Math.floor((unidad * 2) * 100 / 10_000));
    assert.equal(salkResp.actual.etiqueta, 'Meta 2');
    assert.equal(salkResp.metas[0].minima_pct, 50, 'venta minima (2) a la mitad de Meta 1 (4)');

    // Romero supero su venta minima (3 > 2), pero NO alcanzo Meta 1 (4) -> bolsa 0 (no es comision).
    const romResp = r.cuerpo.sucursales[1];
    assert.equal(romResp.logradas, 0);
    assert.equal(romResp.alcanzada, false);
    assert.equal(romResp.bolsa, 0);
    assert.equal(romResp.pct_meta1, 75);
    assert.equal(romResp.actual.etiqueta, 'Meta 1');
    assert.equal(romResp.actual.minima_pct, 50);

    const solResp = r.cuerpo.sucursales[2];
    assert.equal(solResp.bolsa, 0);
    assert.equal(solResp.pct_meta1, 64, 'las ventas de revendedoras no inflan a Soledad (4 de 6.25 = 64 %)');

    // Podio de revendedoras aparte: Lupita 1° (75 %) y Karla 2° (25 %), sin pesos
    assert.equal(r.cuerpo.revendedora.nombre, 'Lupita');
    assert.equal(r.cuerpo.revendedora.participacion_pct, 75);
    assert.equal(r.cuerpo.revendedora.escalon_pct, 7);
    assert.equal(r.cuerpo.revendedora.siguiente_pct, 9);
    assert.equal(r.cuerpo.revendedora.total_activas, 2);
    assert.deepEqual(r.cuerpo.lideres_revendedoras, ['Lupita']);
    assert.deepEqual(
      r.cuerpo.revendedoras.map((x: { nombre: string; posicion: number; participacion_pct: number }) => [x.nombre, x.posicion, x.participacion_pct]),
      [['Lupita', 1, 75], ['Karla', 2, 25]],
    );

    // Mensaje de Sucursales (#1040): muestra bono ganado por meta alcanzada, aclara que si no se llega no se paga y NO mezcla revendedoras ni ventas
    const msgSuc = mensajeWhatsApp(r.cuerpo);
    assert.match(msgSuc, /Avenida Salk/);
    assert.match(msgSuc, /bono ganado \$/);
    assert.match(msgSuc, /sin bono aún/);
    assert.match(msgSuc, /si no se llega no se paga/);
    assert.equal(msgSuc.includes('Lupita'), false, 'la tarjeta/mensaje de sucursales no debe mezclar revendedoras');
    assert.equal(/revendedora/i.test(msgSuc), false, 'la tarjeta/mensaje de sucursales no debe mencionar revendedoras');

    // Mensaje de Revendedoras (aparte): cero pesos, incluye podio de revendedoras y no mezcla sucursales
    const msgRev = mensajeWhatsApp(r.cuerpo, 'revendedoras');
    assert.equal(msgRev.includes('$'), false);
    assert.match(msgRev, /Lupita/);
    assert.match(msgRev, /Karla/);
    assert.match(msgRev, /%/);
    assert.equal(msgRev.includes('Avenida Salk'), false, 'el mensaje de revendedoras va aparte de las sucursales');
  } finally { t.db.close(); }
});

test('semana en vivo sin ventas no corona líder falso y omite revendedora cuando no hay', async () => {
  const { t } = escenario();
  try {
    await t.pedir('/api/config', {
      bono_tienda_linea_soledad: 100_000,
      bono_tienda_linea_salk: 100_000,
      bono_tienda_linea_romero: 100_000,
    }, 'PUT');
    const r = await t.pedir('/api/reportes/equipo/tarjeta?semana=actual');
    assert.equal(r.status, 200);
    assert.equal(r.cuerpo.modo, 'en_vivo');
    assert.deepEqual(r.cuerpo.lideres, []);
    assert.equal(r.cuerpo.revendedora, null);
    assert.deepEqual(r.cuerpo.revendedoras, []);
    assert.deepEqual(r.cuerpo.lideres_revendedoras, []);
    assert.ok(r.cuerpo.semanas_disponibles.length >= 2);
    assert.equal(r.cuerpo.semanas_disponibles[0].clave, 'actual');
  } finally { t.db.close(); }
});

test('ordenarSucursales: empates comparten posición', () => {
  const base = {
    tiene_meta: true, tuvo_ventas: true, alcanzada: false, bolsa: 0, bono_siguiente: 50000, record: false,
    logradas: 0, total_metas: 4, metas: [],
    actual: { n: 1, pct: 75, bono: 50000, minima_pct: 67, etiqueta: 'Meta 1' }, por_delante: true,
  };
  const res = ordenarSucursales([
    { ...base, tienda: 'soledad', nombre: 'Soledad', pct_meta1: 75, pct_visible: 75 },
    { ...base, tienda: 'salk', nombre: 'Avenida Salk', pct_meta1: 75, pct_visible: 75 },
    { ...base, tienda: 'romero', nombre: 'Coronel Romero', pct_meta1: 40, pct_visible: 40 },
  ]);
  assert.deepEqual(res.map((x) => [x.tienda, x.posicion]), [['soledad', 1], ['salk', 1], ['romero', 3]]);
});

test('escudos SVG: coinciden con 01-Logos/escudo-*.svg y cubren todas las tiendas', () => {
  for (const clave of Object.keys(TIENDAS) as Tienda[]) {
    assert.ok(TEMAS_TIENDA[clave], `falta tema para ${clave}`);
    assert.ok(ESCUDOS_SVG[clave], `falta SVG para ${clave}`);
    const archivo = readFileSync(new URL(`../../01-Logos/escudo-${clave}.svg`, import.meta.url), 'utf8').trim();
    assert.equal(ESCUDOS_SVG[clave].trim(), archivo, `escudo-${clave}.svg debe coincidir con escudos-sucursales.js`);
    assert.match(escudoDataUrl(clave), /^data:image\/svg\+xml/);
  }
});

test('formato puro: rangoCorto y resumenSucursal cubren meses distintos y metas completas', () => {
  assert.equal(rangoCorto('2026-12-07', '2026-12-13'), 'Del 7 al 13 dic');
  assert.equal(rangoCorto('2026-11-30', '2026-12-06'), 'Del 30 nov al 6 dic');
  const completa = resumenSucursal({
    tiene_meta: true, tuvo_ventas: true, logradas: 4, total_metas: 4, pct_visible: 112, pct_meta1: 210, actual: null, record: false, por_delante: true,
  }, 'cierre');
  assert.equal(completa.titularPct, '112 %');
  assert.equal(completa.tono, 'oro');
  assert.equal(completa.subEtiqueta, 'de La grande');
});

test('#1161 VEN-14: los porcentajes de la tarjeta de revendedoras son los de ESCALONES y el pie nombra las tiendas de la liga', () => {
  assert.deepEqual(ESCALONES_PCT, ESCALONES.map((e) => e.pct));
  const js = readFileSync('public/tarjeta-liga.js', 'utf8');
  assert.doesNotMatch(js, /Soledad  ·  Avenida Salk/, 'sin nombres de tienda escritos a mano en el pie');
  assert.match(js, /datos\.sucursales\.map\(\(s\) => s\.nombre\)/);
});
