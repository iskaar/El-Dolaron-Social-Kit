// node --test src/venta-sin-red-cajero.test.ts
// Quién firma una venta cobrada sin red (#942): el cajero que la cobró y su caja, aunque la sincronice otra sesión. Contra SQLite real, con la
// computadora de la tienda y los cajeros entrando con PIN.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';

const TIENDA = 'tienda@prueba.mx', ANA = 'ana@prueba.mx', BEA = 'bea@prueba.mx', SALK = 'salk@prueba.mx', BAJA = 'baja@prueba.mx', CAP = 'cap@prueba.mx';
const PIN: Record<string, string> = { [ANA]: '482913', [BEA]: '264810' };

/** Ana cobra en la Caja 1; Bea (Caja 2 asignada) tiene la sesión cuando vuelve la red. */
async function montar() {
  const t = tienda();
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, caja, tienda, creado_en, actualizado_en) values
    ('${TIENDA}', 'Computadora', 'computadora', 1, '', 'soledad', '', ''), ('${ANA}', 'Ana', 'cajero', 1, '', '', '', ''),
    ('${BEA}', 'Bea', 'cajero', 1, 'Caja 2', '', '', ''), ('${SALK}', 'De Salk', 'cajero', 1, '', 'salk', '', ''),
    ('${BAJA}', 'Dada de baja', 'cajero', 0, '', '', '', ''), ('${CAP}', 'Captura', 'capturista', 1, '', '', '', '')`).run();
  for (const correo of [ANA, BEA]) await t.pedir('/api/cuentas/pin', { correo, pin: PIN[correo] }, 'PUT');
  (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = TIENDA;
  const turno = async (correo: string) => ({ 'x-cajero': (await t.pedir('/api/cajeros/entrar', { correo, pin: PIN[correo] })).cuerpo.token as string });
  const deBea = await turno(BEA), deAna = await turno(ANA);
  const venta = (extra: object = {}, encabezados = deBea) => t.pedir('/api/ventas', {
    id: crypto.randomUUID(), lineas: [{ producto_id: PRODUCTO, cantidad: 1 }], forma_pago: 'efectivo', efectivo: 50000, caja: 'Caja 1', ...extra }, 'POST', encabezados);
  const firma = (id: string) => ({ ...t.db.prepare('select cajero, caja from ventas where id = ?').get(id) });
  return { ...t, venta, firma, deAna, deBea };
}

test('#942 la venta sin red de Ana que sincroniza Bea conserva a Ana y la caja donde se cobró', async () => {
  const { venta, firma } = await montar();
  const r = await venta({ sin_red: true, cajero: ANA });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual(firma(r.cuerpo.id), { cajero: ANA, caja: 'Caja 1' });
});

test('#942 una caja de otra tienda no se acepta aunque el cajero sea válido', async () => {
  const { venta, db } = await montar();
  const r = await venta({ sin_red: true, cajero: ANA, caja: 'Caja inventada' });
  assert.equal(r.status, 400);
  assert.equal(db.prepare('select count(*) n from ventas').get()!.n, 0);
});

test('#942 el servidor sigue decidiendo: otra tienda, baja, sin permiso de cobrar o inventado no firman; la venta ya cobrada entra con la sesión', async () => {
  const { venta, firma } = await montar();
  for (const cajero of [SALK, BAJA, CAP, TIENDA, 'nadie@prueba.mx', '', 7, { correo: ANA }]) {
    const r = await venta({ sin_red: true, cajero });
    assert.equal(r.status, 201, JSON.stringify(cajero));
    assert.deepEqual(firma(r.cuerpo.id), { cajero: BEA, caja: 'Caja 2' }, JSON.stringify(cajero));
  }
});

test('#942 una venta ya encolada, sin el dato, se sincroniza como antes; y con red nadie firma por otro', async () => {
  const { venta, firma } = await montar();
  const vieja = await venta({ sin_red: true });
  assert.deepEqual(firma(vieja.cuerpo.id), { cajero: BEA, caja: 'Caja 2' });
  const enLinea = await venta({ cajero: ANA });
  assert.equal(enLinea.status, 201);
  assert.deepEqual(firma(enLinea.cuerpo.id), { cajero: BEA, caja: 'Caja 2' });
});

test('#942 el primer envío sí llegó pero sin respuesta: al sincronizar con el nombre es el mismo folio, no un rechazo', async () => {
  const { venta, firma, deAna, db } = await montar();
  const id = crypto.randomUUID();
  assert.equal((await venta({ id }, deAna)).status, 201);
  const otra = await venta({ id, sin_red: true, cajero: ANA });
  assert.equal(otra.status, 200, JSON.stringify(otra.cuerpo));
  assert.equal(otra.cuerpo.duplicada, true);
  assert.equal(firma(id).cajero, ANA);
  assert.equal(db.prepare('select count(*) n from ventas').get()!.n, 1);
});

test('#942 el aviso de una venta rechazada también nombra a quien la cobró', async () => {
  const { pedir, db, deBea } = await montar();
  const cuerpo = { motivo: 'No hay existencia.', forma_pago: 'efectivo', efectivo: 50000, creado_en: new Date().toISOString(), caja: 'Caja 1',
    lineas: [{ codigo: 'ED-000001', nombre: 'Pieza', precio: 25000, cantidad: 1 }] };
  const [uno, dos] = [crypto.randomUUID(), crypto.randomUUID()];
  assert.equal((await pedir(`/api/ventas/${uno}/rechazo`, { ...cuerpo, cajero: ANA }, 'POST', deBea)).status, 201);
  assert.equal((await pedir(`/api/ventas/${dos}/rechazo`, cuerpo, 'POST', deBea)).status, 201);
  const de = (id: string) => ({ ...db.prepare('select cajero, caja from ventas_rechazadas where id = ?').get(id) });
  assert.deepEqual(de(uno), { cajero: ANA, caja: 'Caja 1' });
  assert.deepEqual(de(dos), { cajero: BEA, caja: 'Caja 2' });
});

test('#942 la caja guarda quién cobró solo en la venta que se queda en la cola', () => {
  const html = readFileSync(new URL('../public/caja.html', import.meta.url), 'utf8');
  assert.match(html, /venta\.sin_red = true;\s+if \(quienCobra\(\)\) venta\.cajero = quienCobra\(\);/);
  assert.match(html, /cuentaQueCobra = \(cajero \?\? usuario\)\?\.correo \?\? '';/);
  const quienCobra = (guardado: string | null, cuenta: string | null) => new Function('localStorage', 'cuenta',
    `${html.match(/let cuentaQueCobra = null;\nconst quienCobra = [\s\S]*?\n};\n/)![0]} cuentaQueCobra = cuenta; return quienCobra();`)({ getItem: () => guardado }, cuenta);
  assert.equal(quienCobra(JSON.stringify({ correo: ANA }), BEA), BEA);     // manda lo que dijo el servidor
  assert.equal(quienCobra(JSON.stringify({ correo: ANA }), null), ANA);    // abrió sin red: el turno guardado
  for (const raro of [null, '{', '{}', 'null']) assert.equal(quienCobra(raro, null), '');
});
