// node --test src/reportes-dia.test.ts
// Vista «Día» de /reportes (Issue #1139): el dia contra los mismos dias de semanas pasadas, «a esta hora», por sucursal y las metas,
// contra el doble de D1. El reloj se fija pasando `ahora` a reporteDia; el permiso y la ruta se prueban por el Worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda, DUENO, PRODUCTO } from './prueba-d1.ts';
import { reporteDia, consultaDia, MIN_FRACCION_PROYECCION } from './reportes-dia.ts';
import { semanasBono, escalonesBono, configBono } from './equipo.ts';
import { avanceTienda } from './retos.ts';
import { porDelante, ritmoPct } from '../public/retos.js';
import { claveMetaTienda } from '../public/reportes-resumen.js';

type T = ReturnType<typeof tienda>;
const PIEZA = 25000;
/** Martes 17 nov 2026, 13:37:30 de la tienda (19:37:30 UTC). Lunes de su semana: 16 nov. */
const F = '2026-11-17';
const LUNES = '2026-11-16';
const AHORA = Date.parse('2026-11-17T19:37:30.000Z');
const utc = (dia: string, hora: string) => new Date(Date.parse(`${dia}T${hora.length === 5 ? `${hora}:00` : hora}Z`) + 6 * 3_600_000).toISOString();

function escenario() {
  const t = tienda();
  t.db.prepare('update productos set stock = 5000 where id = ?').run(PRODUCTO);
  /** Una venta de `piezas` en `tienda` a las `hora` (de la tienda) del dia `dia`. */
  const vender = async (dia: string, hora: string, piezas = 1, sucursal = 'soledad', antes?: (id: string) => Promise<void>) => {
    const id = crypto.randomUUID();
    const r = await t.pedir('/api/ventas', { id, lineas: [{ producto_id: PRODUCTO, cantidad: piezas }], forma_pago: 'efectivo', efectivo: PIEZA * piezas, caja: 'Caja 1' });
    assert.equal(r.status, 201);
    if (antes) await antes(id);
    t.db.prepare('update ventas set creado_en = ?, registrado_en = ?, tienda = ? where id = ?').run(utc(dia, hora), utc(dia, hora), sucursal, id);
    return id;
  };
  const config = (c: Record<string, number | string>) => {
    for (const [k, v] of Object.entries(c)) t.db.prepare('insert or replace into config (clave, valor) values (?, ?)').run(k, String(v));
  };
  const revendedora = () => t.db.prepare(`insert or ignore into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('rev@prueba.mx', 'Rev', 'revendedora', 1, '', '')`).run();
  /** La venta pasa a ser el cobro de un apartado levantado por `vendedora`. */
  let folio = 0;
  const deApartado = (venta: string, vendedora: string) => {
    const id = `p${++folio}`;
    t.db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, envio, vendedora, estado, vence_en, anticipo, forma_pago, saldo, saldo_vence_en, venta_id, creado_en, actualizado_en)
      values (?, ?, 'c', '4440000000', 'tienda', 0, ?, 'vendido', '', 0, 'efectivo', 0, '', ?, '', '')`).run(id, folio, vendedora, venta);
    t.db.prepare('update ventas set pedido_id = ? where id = ?').run(id, venta);
  };
  const fep = (venta: string) => t.db.prepare(`update venta_lineas set propietario = 'fep' where venta_id = ?`).run(venta);
  const dia = async (consulta: string, ahora = AHORA) => {
    const r = await reporteDia(new URL(`https://caja.prueba/api/reportes/dia?${consulta}`), t.env, ahora);
    return { status: r.status, cuerpo: await r.json() as any };
  };
  const resumen = async (consulta: string) => (await t.pedir(`/api/reportes/resumen?${consulta}`, undefined, 'GET')).cuerpo;
  return { t, vender, config, revendedora, deApartado, fep, dia, resumen };
}
const sumar = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

test('el dia cuadra al centavo con Resumen (todas y cada tienda) y las filas por tienda suman el total', async () => {
  const { t, vender, revendedora, deApartado, fep, dia, resumen } = escenario();
  try {
    revendedora();
    await vender(F, '09:15', 2, 'soledad');
    await vender(F, '11:40', 1, 'salk');
    await vender(F, '13:05', 3, 'romero');
    const conDescuento = await vender(F, '10:00', 2, 'soledad');
    t.db.prepare('update ventas set descuento = 3000, promo = 1000, total = total - 3000 where id = ?').run(conDescuento);
    // Una cancelada y una con una pieza devuelta.
    await vender(F, '12:00', 1, 'salk', async (id) => {
      assert.equal((await t.pedir(`/api/ventas/${id}/cancelar`, { motivo: 'prueba', caja: 'Caja 1' })).status, 200);
    });
    await vender(F, '12:30', 2, 'romero', async (id) => {
      const linea = (await t.pedir(`/api/ventas/${id}`)).cuerpo.lineas[0].id;
      assert.equal((await t.pedir(`/api/ventas/${id}/lineas/${linea}/cancelar`, { id: crypto.randomUUID(), cantidad: 1, motivo: 'talla', caja: 'Caja 1' })).status, 201);
    });
    deApartado(await vender(F, '12:45', 1, 'soledad'), 'rev@prueba.mx');   // revendedora: SI esta en el neto de Resumen
    fep(await vender(F, '12:50', 4, 'salk'));                               // FEP: no es de El Dolaron, no esta en Resumen
    await vender('2026-11-16', '23:59', 1, 'soledad');                     // el dia anterior, de noche (ya es 17 en UTC): no entra
    await vender('2026-11-18', '00:01', 1, 'soledad');                     // el siguiente: no entra (y la fecha es pasada para este reloj)

    const ahoraDespues = Date.parse('2026-11-25T18:00:00.000Z');
    const todas = (await dia(`fecha=${F}`, ahoraDespues)).cuerpo;
    const r = await resumen(`desde=${F}&hasta=${F}`);
    assert.equal(todas.dia.ventas, r.totales.ventas);
    assert.equal(todas.dia.tickets, r.totales.tickets);
    assert.equal(todas.dia.piezas, r.totales.piezas);
    assert.equal(todas.dia.ventas, PIEZA * (2 + 1 + 3 + 2 + 1 + 1) - 3000, 'sin la cancelada, la devuelta ni la FEP');
    assert.equal(sumar(todas.dia.por_hora), todas.dia.ventas, 'las horas suman el dia');
    assert.equal(sumar(todas.dia.tickets_por_hora), todas.dia.tickets);
    assert.equal(todas.dia.por_hora[9], 2 * PIEZA);
    assert.deepEqual(todas.tiendas.map((x: any) => x.tienda), ['soledad', 'salk', 'romero']);
    assert.equal(sumar(todas.tiendas.map((x: any) => x.ventas)), todas.dia.ventas, 'las sucursales suman el total al centavo');
    assert.equal(sumar(todas.tiendas.map((x: any) => x.tickets)), todas.dia.tickets);
    for (const x of todas.tiendas) {
      const sola = (await dia(`fecha=${F}&tienda=${x.tienda}`, ahoraDespues)).cuerpo;
      const rs = await resumen(`desde=${F}&hasta=${F}&tienda=${x.tienda}`);
      assert.equal(sola.dia.ventas, rs.totales.ventas, x.tienda);
      assert.equal(sola.dia.tickets, rs.totales.tickets, x.tienda);
      assert.equal(sola.dia.piezas, rs.totales.piezas, x.tienda);
      assert.equal(sola.dia.ventas, x.ventas, `${x.tienda}: su fila`);
      assert.equal(sola.tienda, x.tienda);
      assert.equal(sola.tiendas, null, 'con tienda elegida no van las filas por tienda');
      assert.equal(sola.metas.semana.tiendas.length, 1);
      assert.equal(sola.metas.mes.tiendas.length, 1);
    }
  } finally { t.db.close(); }
});

test('«a esta hora»: hoy corta al minuto del reloj dentro de la misma hora; otro dia es el dia completo', async () => {
  const { t, vender, dia } = escenario();
  try {
    const hace1 = '2026-11-10', hace2 = '2026-11-03';
    await vender(hace1, '09:00', 1);
    await vender(hace1, '13:20', 2);                 // antes del corte (13:37)
    await vender(hace1, '13:50', 3);                 // misma hora, despues del corte
    await vender(hace1, '18:30', 4);                 // de noche: ya es otro dia en UTC, sigue siendo el 10 en la tienda
    await vender(hace2, '13:37:10', 1);              // segundos antes del reloj (13:37:30): cuenta
    await vender(hace2, '13:37:50', 1);              // segundos despues: no
    await vender(F, '10:00', 2);
    await vender(F, '13:30', 1);

    const d = (await dia(`fecha=${F}`)).cuerpo;
    assert.equal(d.es_hoy, true);
    assert.equal(d.corte, '13:37');
    assert.equal(d.dia_semana, 2);
    assert.deepEqual(d.pasados.map((p: any) => p.fecha), [hace1, hace2, '2026-10-27', '2026-10-20']);
    const [p1, p2] = d.pasados;
    assert.equal(p1.ventas, PIEZA * 10);
    assert.equal(p1.a_esta_hora, PIEZA * 3);
    assert.equal(p1.tickets, 4);
    assert.equal(p1.tickets_a_esta_hora, 2);
    assert.equal(p1.por_hora[13], PIEZA * 5, 'la hora 13 completa');
    assert.equal(p1.por_hora[18], PIEZA * 4);
    assert.equal(p1.por_hora.length, 24);
    assert.equal(p2.a_esta_hora, PIEZA);
    assert.equal(p2.tickets_a_esta_hora, 1);
    assert.equal(p2.ventas, 2 * PIEZA);
    assert.deepEqual(d.promedio, {
      dias_validos: 2, ventas: Math.round(12 * PIEZA / 2), tickets: 3, piezas: 6, a_esta_hora: Math.round(4 * PIEZA / 2),
      tickets_a_esta_hora: Math.round(3 / 2), por_hora: d.promedio.por_hora,
    });
    assert.equal(d.promedio.por_hora[13], Math.round((5 * PIEZA + 2 * PIEZA) / 2));
    assert.equal(d.dia.ventas, 3 * PIEZA);
    assert.equal(d.proyeccion_dia, Math.round(d.dia.ventas * d.promedio.ventas / d.promedio.a_esta_hora));
    const soledad = d.tiendas[0];
    assert.equal(soledad.hace_una_semana, PIEZA * 3);
    assert.equal(soledad.a_esta_hora_prom, d.promedio.a_esta_hora);
    assert.equal(soledad.proyeccion_dia, d.proyeccion_dia);

    // La misma fecha vista despues: dia completo, sin proyeccion.
    const despues = (await dia(`fecha=${F}`, Date.parse('2026-11-18T19:37:30.000Z'))).cuerpo;
    assert.equal(despues.es_hoy, false);
    assert.equal(despues.corte, '24:00');
    assert.equal(despues.pasados[0].a_esta_hora, despues.pasados[0].ventas);
    assert.equal(despues.pasados[0].tickets_a_esta_hora, 4);
    assert.equal(despues.promedio.a_esta_hora, despues.promedio.ventas);
    assert.equal(despues.proyeccion_dia, null);
    assert.ok(despues.tiendas.every((x: any) => x.proyeccion_dia === null));
  } finally { t.db.close(); }
});

test('el promedio salta un dia sin tickets y lo marca; sin ninguno, todo en 0 y sin proyeccion', async () => {
  const { t, vender, dia } = escenario();
  try {
    const vacio = (await dia(`fecha=${F}`)).cuerpo;
    assert.equal(vacio.promedio.dias_validos, 0);
    assert.ok(Object.values(vacio.promedio).every((v: any) => (Array.isArray(v) ? v.every((x: number) => x === 0) : v === 0)));
    assert.equal(vacio.proyeccion_dia, null, 'sin historia no se proyecta');
    assert.ok(vacio.pasados.every((p: any) => p.cuenta === false));

    await vender('2026-11-10', '10:00', 2);
    // 3 nov cerrado.
    await vender('2026-10-27', '11:00', 4);
    await vender('2026-10-20', '12:00', 6);
    await vender(F, '09:00', 1);
    const d = (await dia(`fecha=${F}`)).cuerpo;
    assert.deepEqual(d.pasados.map((p: any) => p.cuenta), [true, false, true, true]);
    assert.equal(d.pasados[1].ventas, 0);
    assert.equal(d.promedio.dias_validos, 3);
    assert.equal(d.promedio.ventas, Math.round(12 * PIEZA / 3), 'el dia cerrado no baja el promedio');
    assert.equal(d.promedio.a_esta_hora, Math.round(12 * PIEZA / 3));
    assert.equal(d.proyeccion_dia, d.dia.ventas, 'a esta hora llevaban todo el dia: la proyeccion es lo que hay');
    // Con 8 semanas, las que no tienen nada tampoco cuentan.
    const ocho = (await dia(`fecha=${F}&semanas=8`)).cuerpo;
    assert.equal(ocho.pasados.length, 8);
    assert.equal(ocho.pasados.at(-1).fecha, '2026-09-22');
    assert.equal(ocho.promedio.dias_validos, 3);
  } finally { t.db.close(); }
});

test('una tienda que abrio hace dos semanas, con semanas=4: su promedio y su proyeccion de la semana usan solo lo que vendio', async () => {
  const { t, vender, config, dia } = escenario();
  try {
    config({ bono_tienda_desde: 20261102, bono_tienda_linea_salk: 50000, bono_tienda_meta_tope: 250000, bono_tienda_pb: 1000 });
    // Soledad vende todos los martes; Salk abre la semana del 2 de noviembre.
    for (const d of ['2026-11-10', '2026-11-03', '2026-10-27', '2026-10-20']) await vender(d, '10:00', 1, 'soledad');
    await vender('2026-11-09', '10:00', 1, 'salk');    // lunes
    await vender('2026-11-10', '12:00', 1, 'salk');    // martes antes del corte
    await vender('2026-11-10', '15:00', 2, 'salk');    // martes despues
    await vender('2026-11-13', '11:00', 4, 'salk');    // viernes
    await vender('2026-11-03', '13:00', 2, 'salk');
    await vender('2026-11-07', '16:00', 6, 'salk');    // sabado
    await vender(LUNES, '10:00', 2, 'salk');
    await vender(F, '09:00', 1, 'salk');

    const d = (await dia(`fecha=${F}`)).cuerpo;
    const salk = d.tiendas.find((x: any) => x.tienda === 'salk');
    assert.equal(salk.dias_validos, 2);
    assert.equal(d.tiendas[0].dias_validos, 4);
    assert.equal(salk.ventas_prom, Math.round((3 * PIEZA + 2 * PIEZA) / 2));
    assert.equal(salk.a_esta_hora_prom, Math.round((PIEZA + 2 * PIEZA) / 2));
    assert.equal(salk.hace_una_semana, PIEZA);
    assert.equal(salk.proyeccion_dia, Math.round(PIEZA * salk.ventas_prom / salk.a_esta_hora_prom));

    const sola = (await dia(`fecha=${F}&tienda=salk`)).cuerpo;
    assert.deepEqual(sola.pasados.map((p: any) => p.cuenta), [true, true, false, false]);
    assert.equal(sola.promedio.dias_validos, 2);
    assert.equal(sola.promedio.ventas, salk.ventas_prom);
    assert.equal(sola.proyeccion_dia, salk.proyeccion_dia);

    // Semana: de lunes al martes a esta hora, dos semanas con ventas: (2 + 2) de (8 + 8) piezas = 1/4. Lleva 3 piezas: proyecta 12.
    const semana = sola.metas.semana.tiendas[0];
    assert.equal(semana.ventas, 3 * PIEZA);
    assert.equal(semana.proyeccion, 12 * PIEZA);
    assert.equal(d.metas.semana.tiendas.find((x: any) => x.tienda === 'salk').proyeccion, 12 * PIEZA);
    assert.equal(semana.semanas_historia, 2);
    assert.equal(d.metas.semana.tiendas[0].semanas_historia, 4);
    // Romero no tiene historia: sin proyeccion.
    const romero = d.metas.semana.tiendas.find((x: any) => x.tienda === 'romero');
    assert.equal(romero.proyeccion, null);
    assert.equal(romero.semanas_historia, 0);
  } finally { t.db.close(); }
});

test('semanas_historia: una tienda que abrio un jueves, el martes siguiente temprano, tiene 1 semana de historia y 0 martes', async () => {
  const { t, vender, dia } = escenario();
  try {
    await vender('2026-11-12', '12:00', 2, 'salk');    // abre el jueves
    await vender('2026-11-14', '16:00', 3, 'salk');    // sabado
    await vender(LUNES, '12:00', 1, 'salk');
    const temprano = Date.parse('2026-11-17T14:30:00.000Z');   // martes 17, 08:30
    const d = (await dia(`fecha=${F}`, temprano)).cuerpo;
    assert.equal(d.corte, '08:30');
    const salk = d.tiendas.find((x: any) => x.tienda === 'salk');
    assert.equal(salk.dias_validos, 0, 'ningun martes anterior con ventas');
    const semana = d.metas.semana.tiendas.find((x: any) => x.tienda === 'salk');
    assert.equal(semana.semanas_historia, 1, 'pero si una semana');
    assert.equal(semana.proyeccion, null, 'a esta hora esa semana no llevaba nada: no llega al 15 %');
    assert.equal(d.metas.semana.tiendas.find((x: any) => x.tienda === 'romero').semanas_historia, 0);
    // La semana cerrada sigue diciendo cuanta historia tenia; la proyeccion es null por estar cerrada.
    const cerrada = (await dia(`fecha=${F}&tienda=salk`, Date.parse('2026-11-24T18:00:00.000Z'))).cuerpo.metas.semana.tiendas[0];
    assert.equal(cerrada.semanas_historia, 1);
    assert.equal(cerrada.proyeccion, null);
  } finally { t.db.close(); }
});

test('metas de la semana: las mismas cifras que el bono y la caja (sin revendedoras, con FEP), siguiente meta y lo que falta por dia', async () => {
  const { t, vender, config, revendedora, deApartado, fep, dia } = escenario();
  try {
    revendedora();
    config({ bono_tienda_desde: 20261102, bono_tienda_linea_soledad: 40000, bono_tienda_linea_salk: 50000, bono_tienda_meta_tope: 250000, bono_tienda_pb: 1000 });
    await vender(LUNES, '11:00', 2, 'soledad');
    deApartado(await vender(F, '10:00', 1, 'soledad'), 'rev@prueba.mx');   // de revendedora: no cuenta para el bono
    fep(await vender(F, '11:00', 2, 'soledad'));                           // FEP: si cuenta para el bono
    deApartado(await vender(F, '11:30', 1, 'salk'), DUENO);                // apartado de una cuenta que no es revendedora: cuenta
    await vender('2026-11-15', '12:00', 9, 'soledad');                     // domingo de la semana anterior: no es de esta semana

    const d = (await dia(`fecha=${F}`)).cuerpo;
    const s = d.metas.semana;
    assert.equal(s.lunes, LUNES);
    assert.equal(s.dia, 2);
    assert.equal(s.dias_restantes, 6);
    assert.equal(s.ritmo_pct, ritmoPct(2));
    assert.equal(s.configurada, true);
    const bono = await configBono(t.env);
    const [plan] = await semanasBono(t.env, [LUNES], bono, true);
    for (const fila of s.tiendas) {
      const b = plan.tiendas.find((x) => x.tienda === fila.tienda)!;
      assert.equal(fila.ventas, b.ventas, fila.tienda);
      assert.equal(fila.linea, b.linea, fila.tienda);
      assert.equal(fila.meta_lograda, b.meta_lograda, fila.tienda);
      assert.equal(fila.bolsa, b.bolsa, fila.tienda);
      assert.deepEqual(fila.metas.map((m: any) => [m.n, m.valor, m.bono]), escalonesBono(b.linea, bono.tope, bono.pb).map((e) => [e.n, e.valor, e.bono]));
      const caja = await avanceTienda(t.env, fila.tienda, LUNES, 2, bono);
      assert.deepEqual(fila.metas.map((m: any) => m.lograda), caja.metas.map((m) => m.lograda), `${fila.tienda}: lo logrado, como la caja`);
      assert.equal(fila.por_delante, porDelante(caja.metas, 2), `${fila.tienda}: por delante, como la caja`);
    }
    const [soledad, salk, romero] = s.tiendas;
    assert.equal(soledad.ventas, 4 * PIEZA, 'dos del lunes y dos FEP; la de revendedora no');
    assert.equal(d.tiendas[0].ventas, PIEZA, 'el dia (neto de Resumen) si trae la de revendedora y no la FEP');
    // Soledad: metas 92,500 / 145,000 / 197,500 / 250,000; lleva 100,000: Meta 1 con bolsa de 5,250.
    assert.deepEqual(soledad.metas.map((m: any) => m.valor), [92500, 145000, 197500, 250000]);
    assert.deepEqual(soledad.metas.map((m: any) => m.lograda), [true, false, false, false]);
    assert.equal(soledad.meta_lograda, 1);
    assert.equal(soledad.bolsa, 5250);
    assert.deepEqual(soledad.siguiente, { n: 2, falta: 45000, por_dia: Math.ceil(45000 / 6) });
    assert.equal(soledad.por_delante, true);
    // Salk: 25,000 de 100,000 para Meta 1; al 25 % y el ritmo del martes es 29 %: va atras.
    assert.equal(salk.ventas, PIEZA);
    assert.deepEqual(salk.siguiente, { n: 1, falta: 75000, por_dia: 12500 });
    assert.equal(salk.por_delante, false);
    // Romero sin linea: sin metas ni siguiente.
    assert.deepEqual(romero.metas, []);
    assert.equal(romero.siguiente, null);
    assert.equal(romero.por_delante, false);

    // La grande lograda: no hay siguiente.
    await vender(F, '12:00', 6, 'soledad');
    const lleno = (await dia(`fecha=${F}&tienda=soledad`)).cuerpo.metas.semana.tiendas[0];
    assert.equal(lleno.ventas, 10 * PIEZA);
    assert.equal(lleno.meta_lograda, 4);
    assert.equal(lleno.bolsa, 21000);
    assert.equal(lleno.siguiente, null);
    assert.equal(lleno.por_delante, true);

    // El domingo queda un dia; vista despues, la semana esta cerrada: 0 dias, sin por dia ni proyeccion.
    const domingo = (await dia('fecha=2026-11-22&tienda=salk', Date.parse('2026-11-22T20:00:00.000Z'))).cuerpo.metas.semana;
    assert.equal(domingo.dia, 7);
    assert.equal(domingo.dias_restantes, 1);
    assert.equal(domingo.tiendas[0].siguiente.por_dia, 75000);
    const cerrada = (await dia(`fecha=${F}&tienda=salk`, Date.parse('2026-11-24T18:00:00.000Z'))).cuerpo.metas.semana;
    assert.equal(cerrada.dias_restantes, 0);
    assert.equal(cerrada.ritmo_pct, 100, 'semana cerrada: el ritmo es el de la semana completa');
    assert.deepEqual(cerrada.tiendas[0].siguiente, { n: 1, falta: 75000, por_dia: null });
    assert.equal(cerrada.tiendas[0].proyeccion, null);
    assert.equal(cerrada.tiendas[0].por_delante, false);

    // Sin fecha de inicio (o sin tope, o antes de la fecha de inicio) no esta configurada: filas sin metas.
    t.db.prepare(`delete from config where clave = 'bono_tienda_desde'`).run();
    const apagado = (await dia(`fecha=${F}`)).cuerpo.metas.semana;
    assert.equal(apagado.configurada, false);
    assert.ok(apagado.tiendas.every((x: any) => x.metas.length === 0 && x.siguiente === null && x.bolsa === 0));
    config({ bono_tienda_desde: 20261123 });
    assert.equal((await dia(`fecha=${F}`)).cuerpo.metas.semana.configurada, false);
    config({ bono_tienda_desde: 20261102, bono_tienda_meta_tope: 0 });
    assert.equal((await dia(`fecha=${F}`)).cuerpo.metas.semana.configurada, false);
  } finally { t.db.close(); }
});

test('semana en curso vista desde un dia pasado: avance y dias restantes de hoy; la proyeccion corta en hoy a esta hora', async () => {
  const { t, vender, dia } = escenario();
  try {
    // Hoy es jueves 19 a las 10:00; se pide el martes 17.
    const jueves = Date.parse('2026-11-19T16:00:00.000Z');
    await vender('2026-11-09', '12:00', 1);     // semana pasada: lunes
    await vender('2026-11-12', '09:00', 1);     // jueves antes de las 10
    await vender('2026-11-12', '11:00', 2);     // jueves despues
    await vender(LUNES, '12:00', 1);
    await vender('2026-11-19', '09:30', 1);
    const d = (await dia(`fecha=${F}&tienda=soledad&semanas=4`, jueves)).cuerpo;
    assert.equal(d.es_hoy, false);
    assert.equal(d.corte, '24:00');
    const s = d.metas.semana;
    assert.equal(s.dia, 2);
    assert.equal(s.dias_restantes, 4);
    assert.equal(s.ritmo_pct, ritmoPct(4));
    assert.equal(s.tiendas[0].ventas, 2 * PIEZA, 'lo de la semana hasta hoy, como la caja');
    // Historia: hasta el jueves a las 10:00 llevaban 2 de 4 piezas.
    assert.equal(s.tiendas[0].proyeccion, 4 * PIEZA);
  } finally { t.db.close(); }
});

test('el mes: la meta de cada tienda con el calculo de Resumen; sin meta, 0 y sin proyeccion', async () => {
  const { t, vender, config, dia, resumen } = escenario();
  try {
    config({ [claveMetaTienda('salk')]: 4_000_000, [claveMetaTienda('romero')]: 0, meta_ventas_mes: 99_000_000 });
    await vender('2026-10-31', '12:00', 5, 'salk');      // el mes pasado: no
    await vender('2026-11-01', '12:00', 2, 'salk');
    await vender('2026-11-12', '12:00', 3, 'salk');
    await vender(F, '09:00', 1, 'salk');
    await vender('2026-11-05', '12:00', 4, 'soledad');
    const ahora = Date.parse('2026-11-25T18:00:00.000Z');
    const d = (await dia(`fecha=${F}`, ahora)).cuerpo;
    assert.equal(d.metas.mes.mes, '2026-11');
    const [soledad, salk, romero] = d.metas.mes.tiendas;
    const r = await resumen(`desde=${F}&hasta=${F}`);
    const metaSalk = r.tiendas.find((x: any) => x.clave === 'salk').meta;
    assert.equal(salk.meta, 4_000_000);
    assert.equal(salk.ventas, 6 * PIEZA);
    assert.equal(salk.avance_pct, metaSalk.avance_pct);
    assert.equal(salk.proyeccion, metaSalk.proyeccion);
    assert.equal(salk.proyeccion, Math.round(6 * PIEZA * 30 / 17));
    assert.equal(soledad.meta, 0);
    assert.equal(soledad.ventas, 4 * PIEZA);
    assert.equal(soledad.avance_pct, 0);
    assert.equal(soledad.proyeccion, null);
    assert.equal(romero.meta, 0, '0 = sin meta');
    for (const x of d.metas.mes.tiendas) {
      assert.equal(x.ventas, (await resumen(`desde=2026-11-01&hasta=${F}&tienda=${x.tienda}`)).totales.ventas, x.tienda);
    }
    // Fin de mes con 12 semanas: la lectura cubre el mes completo y la historia.
    const fin = (await dia('fecha=2026-11-30&semanas=12', Date.parse('2026-12-02T18:00:00.000Z'))).cuerpo;
    assert.equal(fin.metas.mes.tiendas[1].ventas, 6 * PIEZA);
    assert.equal(fin.metas.mes.tiendas[1].proyeccion, 6 * PIEZA, 'mes completo: la proyeccion es lo vendido');
    assert.equal(fin.pasados.at(-1).fecha, '2026-09-07');
  } finally { t.db.close(); }
});

test('umbral de las proyecciones: en el 15 % se proyecta; un centavo abajo, null (el dia, cada tienda y la semana)', async () => {
  const { t, vender, dia } = escenario();
  try {
    assert.equal(MIN_FRACCION_PROYECCION, 15);
    // Dia: hace una semana, a esta hora llevaban 3 de 20 piezas (15 % justo). Hoy lleva 1.
    await vender('2026-11-10', '09:00', 3, 'salk');
    const tarde = await vender('2026-11-10', '15:00', 17, 'salk');
    await vender(F, '10:00', 1, 'salk');
    const justo = (await dia(`fecha=${F}`)).cuerpo;
    assert.equal(justo.promedio.a_esta_hora * 100, 15 * justo.promedio.ventas);
    assert.equal(justo.proyeccion_dia, Math.round(PIEZA * 20 / 3));
    assert.equal(justo.tiendas[1].proyeccion_dia, Math.round(PIEZA * 20 / 3));
    t.db.prepare('update ventas set total = total + 1 where id = ?').run(tarde);   // un centavo mas en el dia completo: 14.99... %
    const abajo = (await dia(`fecha=${F}`)).cuerpo;
    assert.ok(abajo.promedio.a_esta_hora * 100 < 15 * abajo.promedio.ventas);
    assert.equal(abajo.proyeccion_dia, null);
    assert.equal(abajo.tiendas[1].proyeccion_dia, null);
    t.db.prepare('update ventas set total = total - 2 where id = ?').run(tarde);   // un centavo menos que el 15 % justo: arriba
    const arriba = (await dia(`fecha=${F}`)).cuerpo;
    assert.equal(arriba.proyeccion_dia, Math.round(PIEZA * (20 * PIEZA - 1) / (3 * PIEZA)));
    assert.equal(arriba.tiendas[1].proyeccion_dia, arriba.proyeccion_dia);

    // Semana: hace una semana, de lunes al martes a esta hora llevaban 3 de 20 piezas (15 % justo). Esta semana lleva 1 + 1.
    await vender('2026-11-02', '11:00', 3, 'romero');    // lunes
    const viernes = await vender('2026-11-06', '11:00', 17, 'romero');
    await vender(LUNES, '11:00', 1, 'romero');
    const semana = async () => (await dia(`fecha=${F}&tienda=romero`)).cuerpo.metas.semana.tiendas[0];
    assert.equal((await semana()).ventas, PIEZA);
    assert.equal((await semana()).proyeccion, Math.round(PIEZA * 20 / 3));
    t.db.prepare('update ventas set total = total + 1 where id = ?').run(viernes);
    assert.equal((await semana()).proyeccion, null);
    // Y un centavo arriba del 15 % vuelve a proyectar.
    t.db.prepare('update ventas set total = total - 2 where id = ?').run(viernes);
    assert.equal((await semana()).proyeccion, Math.round(PIEZA * (20 * PIEZA - 1) / (3 * PIEZA)));
  } finally { t.db.close(); }
});

test('parametros: fecha por omision hoy; futura, invalida, semanas fuera de 4/8/12 y tienda invalida son 400', async () => {
  const { t, dia } = escenario();
  try {
    const hoy = (await dia('')).cuerpo;
    assert.equal(hoy.fecha, F);
    assert.equal(hoy.es_hoy, true);
    assert.equal(hoy.semanas, 4);
    assert.equal(hoy.tienda, '');
    assert.equal(hoy.pasados.length, 4);
    assert.equal((await dia('fecha=&semanas=&tienda=')).status, 200);
    for (const c of ['fecha=2026-11-18', 'fecha=2026-02-30', 'fecha=hoy', 'fecha=2026-1-05', 'semanas=5', 'semanas=08', 'semanas=4.0', 'semanas=0', 'tienda=centro']) {
      const r = await dia(c);
      assert.equal(r.status, 400, c);
      assert.equal(typeof r.cuerpo.error, 'string', c);
    }
    assert.deepEqual((await dia('tienda=centro')).cuerpo, { error: 'Tienda invalida.' });
    for (const n of [8, 12]) assert.equal((await dia(`semanas=${n}`)).cuerpo.pasados.length, n);
    const pasada = (await dia('fecha=2026-11-01')).cuerpo;
    assert.equal(pasada.es_hoy, false);
    assert.equal(pasada.corte, '24:00');
    assert.equal(pasada.dia_semana, 7);
    assert.equal(pasada.proyeccion_dia, null);
    // Todas las formas: arreglos de 24 y dinero en enteros.
    assert.ok([hoy.dia.por_hora, hoy.dia.tickets_por_hora, hoy.promedio.por_hora, ...hoy.pasados.map((p: any) => p.por_hora)].every((a: number[]) => a.length === 24 && a.every(Number.isInteger)));
  } finally { t.db.close(); }
});

test('la ruta: solo gerencia, por el Worker', async () => {
  const { t } = escenario();
  try {
    const r = await t.pedir('/api/reportes/dia?semanas=8', undefined, 'GET');
    assert.equal(r.status, 200);
    assert.equal(r.cuerpo.semanas, 8);
    assert.equal((await t.pedir('/api/reportes/dia?semanas=5', undefined, 'GET')).status, 400);
    assert.ok((await t.pedir('/api/reportes/dia', {}, 'POST')).status >= 400);
    t.db.prepare("insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('caja@prueba.mx', 'C', 'cajero', 1, '', '')").run();
    (t.env as unknown as Record<string, string>).DEV_USUARIO = 'caja@prueba.mx';
    assert.equal((await t.pedir('/api/reportes/dia', undefined, 'GET')).status, 403);
  } finally { t.db.close(); }
});

test('consultas: pocas, por rango, sin subconsultas por pieza y sin compound de mas de 5 terminos', async () => {
  const { t, vender, dia } = escenario();
  try {
    await vender(F, '10:00', 1);
    const visto: string[] = [];
    const preparar = t.env.DB.prepare.bind(t.env.DB);
    (t.env.DB as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => { visto.push(sql); return preparar(sql); };
    assert.equal((await dia(`fecha=${F}&semanas=12`)).status, 200);
    // 1 de ventas, 1 de metas del mes, configBono y las 4 de semanasBono.
    assert.equal(visto.length, 7, visto.map((s) => s.slice(0, 60)).join('\n'));
    for (const sql of visto) assert.ok((sql.match(/\bunion\b/gi) ?? []).length + 1 <= 5, sql.slice(0, 80));
    assert.ok(!visto.some((sql) => /exists\s*\(\s*select 1 from venta_lineas/i.test(sql)), 'sin exists por pieza');
    assert.doesNotMatch(consultaDia('1'), /\bunion\b/i);
  } finally { t.db.close(); }
});
