// node --test src/en-linea.test.ts
// Pago con tarjeta en línea (#1118): tablas de la migración 099 contra SQLite real con todas las migraciones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda } from './prueba-d1.ts';

// Pedido mínimo, como en bultos-venta.test.ts: la FK de pagos_en_linea y reembolsos_en_linea necesita uno real.
const pedido = (db: ReturnType<typeof tienda>['db'], id: string, folio: number) =>
  db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, saldo, forma_pago, saldo_vence_en, creado_en, actualizado_en)
    values (?, ?, 'X', '4441234567', 'tienda', 'portal', 'apartado', 'z', 0, 0, 'transferencia', 'z', '', '')`).run(id, folio);

test('migración 099: las dos tablas existen y rechazan estados desconocidos', () => {
  const { db } = tienda();
  const tablas = db.prepare(`select name from sqlite_master where type = 'table' and name in ('pagos_en_linea', 'reembolsos_en_linea') order by name`)
    .all().map((r) => String(r.name));
  assert.deepEqual(tablas, ['pagos_en_linea', 'reembolsos_en_linea']);

  pedido(db, 'pa', 901);
  pedido(db, 'pb', 902);
  // Un renglón válido primero: así el fallo que se ve es el CHECK de estado y nada más.
  db.prepare(`insert into pagos_en_linea (pedido_id, clave, clave_corta, correo, esperado, estado, creado_en, actualizado_en)
    values ('pa', 'k1', '123456', 'a@b.mx', 100, 'creado', '', '')`).run();
  assert.throws(() => db.prepare(`insert into pagos_en_linea (pedido_id, clave, clave_corta, correo, esperado, estado, creado_en, actualizado_en)
    values ('pb', 'k2', '123457', 'a@b.mx', 100, 'inventado', '', '')`).run(), /CHECK constraint failed/);

  db.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
    values ('r1', 'pa', 'p1', 100, 'faltante', 'pendiente', 'a@b.mx', '', '')`).run();
  assert.throws(() => db.prepare(`insert into reembolsos_en_linea (id, pedido_id, pago_id, importe, motivo, estado, pedido_por, creado_en, actualizado_en)
    values ('r2', 'pa', 'p2', 100, 'faltante', 'inventado', 'a@b.mx', '', '')`).run(), /CHECK constraint failed/);
});
