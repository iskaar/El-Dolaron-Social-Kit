// node --test src/bultos-espera.test.ts
// Auditoría #1161, área tiendas. T3-05: quien recibe en la sucursal ve que tiene bultos por recibir (en /bultos y en la franja de avisos de la caja)
// y gerencia ve cuánto lleva cada uno «en camino». T3-09: lo mismo para traspasos. Nada vence solo ni se manda mensaje: solo se muestra.
// T3-10: gerencia con su PIN en la computadora de una sucursal ve «Recibir completo».
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda, DUENO } from './prueba-d1.ts';
import { diasDesde, textoDias, recibeCompleto, DIAS_BULTO_ATRASADO, DIAS_TRASPASO_SIN_RESPUESTA, DIAS_TRASPASO_EN_CAMINO } from '../public/bultos-lista.js';

const CAPTURISTA = 'cap@prueba.mx';
const CAJERO_SALK = 'cajerosalk@prueba.mx';
const CAJERO_ROMERO = 'cajeroromero@prueba.mx';
const PC_SALK = 'pcsalk@prueba.mx';
const PIN = '482913';
// ED-000001 (la pieza de prueba-d1, en Soledad) viaja en los bultos.
const LAMPARA = 'b2222222-2222-4222-8222-222222222222';   // pieza única que solo está en Salk
const DIA = 86_400_000;
const haceDias = (n: number) => new Date(Date.now() - n * DIA - 60_000).toISOString();

function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
    (?, 'Cap', 'capturista', 1, '', '', ''), (?, 'Cajero Salk', 'cajero', 1, 'salk', '', ''), (?, 'Cajero Romero', 'cajero', 1, 'romero', '', ''),
    (?, 'PC Salk', 'computadora', 1, 'salk', '', '')`).run(CAPTURISTA, CAJERO_SALK, CAJERO_ROMERO, PC_SALK);
  t.db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000002', 'Lámpara', 15000, 0, 'S40', '', '')`).run(LAMPARA);
  t.db.prepare("insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 1, '')").run(LAMPARA);
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const yo = (correo: string, cabeceras: Record<string, string> = {}) => (ruta: string, cuerpo?: unknown, metodo = 'POST') => { como(correo); return t.pedir(ruta, cuerpo, metodo, cabeceras); };
  /** Un bulto de Soledad hacia `destino` con una pieza, cerrado hace `dias` días. */
  const bultoCerrado = async (destino: string, dias: number) => {
    const cap = yo(CAPTURISTA);
    const folio = (await cap('/api/bultos', { id: crypto.randomUUID(), destino })).cuerpo.folio as string;
    assert.equal((await cap(`/api/bultos/${folio}/piezas`, { id: crypto.randomUUID(), codigo: 'ED-000001' })).status, 201);
    assert.equal((await cap(`/api/bultos/${folio}/cerrar`, {})).status, 200);
    t.db.prepare('update bultos set cerrado_en = ? where folio = ?').run(haceDias(dias), folio);
    return folio;
  };
  return { ...t, como, yo, bultoCerrado };
}

test('plazos y días: días completos desde una fecha; sin fecha o en el futuro, 0; texto corto', () => {
  const ahora = Date.parse('2026-12-10T12:00:00Z');
  assert.equal(diasDesde('2026-12-10T01:00:00Z', ahora), 0);
  assert.equal(diasDesde('2026-12-09T11:59:00Z', ahora), 1);
  assert.equal(diasDesde('2026-12-06T12:00:00Z', ahora), 4);
  assert.equal(diasDesde(null, ahora), 0);
  assert.equal(diasDesde('2026-12-11T00:00:00Z', ahora), 0);
  assert.deepEqual([textoDias(0), textoDias(1), textoDias(5)], ['menos de un día', '1 día', '5 días']);
  assert.deepEqual([DIAS_BULTO_ATRASADO, DIAS_TRASPASO_SIN_RESPUESTA, DIAS_TRASPASO_EN_CAMINO], [3, 2, 3]);
});

test('T3-05: un bulto cerrado hacia Salk dice cuántos días lleva en camino y se marca atrasado pasado el plazo; la franja de Salk lo cuenta, la de Romero no', async () => {
  const m = montar();
  const viejo = await m.bultoCerrado('salk', DIAS_BULTO_ATRASADO + 1);
  const nuevo = await m.bultoCerrado('salk', 0);
  const salk = m.yo(CAJERO_SALK), romero = m.yo(CAJERO_ROMERO);
  const entrantes = (await salk('/api/bultos/entrantes', undefined, 'GET')).cuerpo as any[];
  assert.deepEqual(entrantes.map((b) => [b.folio, b.dias_en_camino, b.atrasado]), [[viejo, DIAS_BULTO_ATRASADO + 1, true], [nuevo, 0, false]]);
  // Gerencia en «En camino» ve lo mismo; un bulto abierto no trae días (todavía no sale).
  const cap = m.yo(CAPTURISTA);
  await cap('/api/bultos', { id: crypto.randomUUID(), destino: 'romero' });
  const lista = (await m.yo(DUENO)('/api/bultos', undefined, 'GET')).cuerpo as any[];
  assert.deepEqual(lista.filter((b) => b.estado === 'cerrado').map((b) => [b.folio, b.atrasado]).sort(), [[nuevo, false], [viejo, true]].sort());
  assert.equal(lista.find((b) => b.estado === 'abierto').dias_en_camino, undefined);
  assert.deepEqual((await salk('/api/avisos', undefined, 'GET')).cuerpo.bultos, { por_recibir: 2, atrasados: 1 });
  assert.deepEqual((await romero('/api/avisos', undefined, 'GET')).cuerpo.bultos, { por_recibir: 0, atrasados: 0 });
  // Recibido ya no cuenta; nada se vence ni cambia de estado solo.
  assert.equal((await m.yo(DUENO)('/api/bultos/recibir', { folio: viejo })).status, 200);
  assert.deepEqual((await salk('/api/avisos', undefined, 'GET')).cuerpo.bultos, { por_recibir: 1, atrasados: 0 });
  assert.equal((m.db.prepare("select estado from bultos where folio = ?").get(nuevo) as any).estado, 'cerrado');
});

test('T3-05: un traspaso en camino no se cuenta dos veces en la franja (ya sale como traspaso)', async () => {
  const m = montar();
  const romero = m.yo(CAJERO_ROMERO), salk = m.yo(CAJERO_SALK);
  const { cuerpo: { id } } = await romero('/api/traspasos', { id: crypto.randomUUID(), producto_id: LAMPARA, origen: 'salk' });
  assert.equal((await salk(`/api/traspasos/${id}/mandar`, {})).status, 200);
  const avisos = (await romero('/api/avisos', undefined, 'GET')).cuerpo;
  assert.deepEqual(avisos.bultos, { por_recibir: 0, atrasados: 0 });
  assert.equal(avisos.traspasos.length, 1);
});

test('T3-09: un traspaso pedido sin respuesta y uno en camino dicen sus días y se marcan atrasados pasado su plazo; nada vence solo', async () => {
  const m = montar();
  const romero = m.yo(CAJERO_ROMERO), salk = m.yo(CAJERO_SALK);
  const pedido = await romero('/api/traspasos', { id: crypto.randomUUID(), producto_id: LAMPARA, origen: 'salk' });
  assert.deepEqual([pedido.status, pedido.cuerpo.dias, pedido.cuerpo.atrasado], [201, 0, false]);
  const id = pedido.cuerpo.id as string;
  m.db.prepare('update traspasos set pedido_en = ? where id = ?').run(haceDias(DIAS_TRASPASO_SIN_RESPUESTA), id);
  let t = (await salk('/api/avisos', undefined, 'GET')).cuerpo.traspasos[0];
  assert.deepEqual([t.situacion, t.dias, t.atrasado], ['pedida', DIAS_TRASPASO_SIN_RESPUESTA, true]);
  assert.equal((await salk(`/api/traspasos/${id}/mandar`, {})).status, 200);
  t = (await m.yo(DUENO)('/api/avisos', undefined, 'GET')).cuerpo.traspasos[0];
  assert.deepEqual([t.situacion, t.dias, t.atrasado], ['en_camino', 0, false], 'en camino cuenta desde que se mandó, no desde que se pidió');
  m.db.prepare('update traspasos set respondida_en = ? where id = ?').run(haceDias(DIAS_TRASPASO_EN_CAMINO), id);
  t = (await m.yo(DUENO)('/api/avisos', undefined, 'GET')).cuerpo.traspasos[0];
  assert.deepEqual([t.situacion, t.dias, t.atrasado], ['en_camino', DIAS_TRASPASO_EN_CAMINO, true]);
  assert.equal((m.db.prepare('select estado from traspasos where id = ?').get(id) as any).estado, 'mandada');
});

test('T3-10: gerencia con su PIN en la computadora de Salk ve «Recibir completo» y el servidor la deja; un cajero con PIN, no', async () => {
  const m = montar();
  const dueno = m.yo(DUENO);
  assert.equal((await dueno('/api/cuentas/pin', { correo: DUENO, pin: PIN }, 'PUT')).status, 200);
  m.db.prepare("insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values ('ana@prueba.mx', 'Ana', 'cajero', 1, 'salk', '', '')").run();
  assert.equal((await dueno('/api/cuentas/pin', { correo: 'ana@prueba.mx', pin: PIN }, 'PUT')).status, 200);
  const entrar = async (correo: string) => { m.como(PC_SALK); const r = await m.pedir('/api/cajeros/entrar', { correo, pin: PIN }); assert.equal(r.status, 201, JSON.stringify(r.cuerpo)); return r.cuerpo.token as string; };
  const conPin = async (correo: string) => m.yo(PC_SALK, { 'x-cajero': await entrar(correo) });
  const gerenciaEnSalk = await conPin(DUENO);
  const yoGerencia = (await gerenciaEnSalk('/api/yo', undefined, 'GET')).cuerpo;
  assert.equal(yoGerencia.usuario.roles.includes('dueno'), false, 'la cuenta es la de la computadora');
  assert.equal(recibeCompleto(yoGerencia), true);
  const folio = await m.bultoCerrado('salk', 0);
  assert.equal((await gerenciaEnSalk('/api/bultos/recibir', { folio })).status, 200);
  const ana = await conPin('ana@prueba.mx');
  assert.equal(recibeCompleto((await ana('/api/yo', undefined, 'GET')).cuerpo), false);
  assert.equal(recibeCompleto({ usuario: { activo: true, roles: ['dueno'] }, cajero: null }), true);
  assert.equal(recibeCompleto({ usuario: { activo: false, roles: ['dueno'] } }), false);
  assert.equal(recibeCompleto(), false);
  // La pantalla usa esa regla para el botón (no solo los roles de la cuenta).
  const html = readFileSync('public/bultos.html', 'utf8');
  assert.match(html, /const recibeCompleto = puedeRecibirCompleto\(\{ usuario, cajero \}\)/);
  assert.match(html, /\$\{recibeCompleto \? `<button type="button" class="btn btn-chico btn-ghost" data-recibir=/);
});

test('T3-05: la franja «Avisos» de la caja dice cuántos bultos hay por recibir y cuántos llevan días; sin el dato (servidor viejo), nada', async () => {
  const { runInNewContext } = await import('node:vm');
  const caja = readFileSync('public/caja.html', 'utf8');
  const inicio = caja.indexOf('async function contarAvisos() {');
  const codigo = caja.slice(inicio, caja.indexOf('\n}\n', inicio) + 2);
  const correr = async (respuesta: Record<string, unknown>) => {
    let pintado: any = null;
    const mundo = { fetch: async () => ({ ok: true, json: async () => ({ ventas_ml: [], ...respuesta }) }), chatCaja: { avisar() {} }, pesos: String,
      pintarAvisos: (x: unknown) => { pintado = x; } };
    await runInNewContext(`${codigo}; contarAvisos()`, mundo);
    return [...pintado.servidor] as string[];   // el arreglo es del otro contexto: se copia para compararlo
  };
  assert.deepEqual(await correr({ bultos: { por_recibir: 1, atrasados: 0 } }), ['📦 1 bulto por recibir: ábrelo en Más → Bultos']);
  assert.deepEqual(await correr({ bultos: { por_recibir: 3, atrasados: 2 } }), ['📦 3 bultos por recibir: ábrelos en Más → Bultos (2 llevan días en camino)']);
  assert.deepEqual(await correr({ bultos: { por_recibir: 0, atrasados: 0 } }), []);
  assert.deepEqual(await correr({}), []);
});
