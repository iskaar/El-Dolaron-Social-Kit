-- Devolver una venta que uso anticipo (#1252): cuanto del anticipo ya regreso como cupon al devolver piezas.
-- Ese importe tambien se suma a `devuelto` y `devuelto_cupon` (el cajon no se mueve); esta columna dice que parte no era dinero del dia.
--
-- Correr una vez, ANTES de desplegar el codigo que la usa (sandbox primero, luego prod):
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-130-anticipo-devuelto.sql
--
-- Aditiva. Falla si se corre de nuevo (la columna ya existe): no pasa nada.

alter table ventas add column anticipo_devuelto integer not null default 0;   -- centavos
