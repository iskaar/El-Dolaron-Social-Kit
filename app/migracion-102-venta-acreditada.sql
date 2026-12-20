-- Traspasos 2/2 (Issue #1142), después de 100 (la 101 es de la parte 1): la venta de un pedido se acredita a la tienda que atendió al cliente.
-- ventas.tienda sigue siendo la tienda de la caja que cobró (cortes, dinero, existencias, devoluciones). ventas.tienda_acreditada es a quién se le
-- acredita la venta (ventas por tienda, comparativo, meta, bono, retos): la decide el servidor con los datos del pedido al escribir la venta.
-- '' = la tienda de la caja (ventas de mostrador y todas las anteriores; sin relleno hacia atrás). Aditiva: no cambia ninguna venta.
--
-- Isaac la ejecuta UNA vez, después de 100 y ANTES del deploy (sandbox primero, luego producción). Sin comentarios al final de línea.
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-102-venta-acreditada.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-102-venta-acreditada.sql
alter table ventas add column tienda_acreditada text not null default '';
