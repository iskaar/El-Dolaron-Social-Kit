-- Fecha de llegada de una pieza a una sucursal (T3-08 de la auditoría #1161). Aditiva: una columna, un índice y dos triggers.
-- Hasta hoy «Lo nuevo» de una sucursal (/vender) ordenaba por existencia_tienda.actualizado_en, que también sube al vender o ajustar.
-- llegada_en es el momento en que la pieza pasó de 0 unidades a tener alguna en esa sucursal (recibir un bulto o un traspaso, o que
-- regrese una unidad a una pieza agotada ahí). Vender o ajustar a la baja no la mueve. La ponen los triggers: ningún código escribe la columna.
-- Las filas que ya existen toman actualizado_en como llegada (la mejor aproximación que hay).
-- El código funciona igual antes de correrla: mientras la columna no exista, /vender sigue ordenando por actualizado_en.
--
-- Isaac la ejecuta UNA vez, primero en sandbox y luego en producción (sin comentarios al final de línea):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-121-llegada-sucursal.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-121-llegada-sucursal.sql

alter table existencia_tienda add column llegada_en text;
update existencia_tienda set llegada_en = actualizado_en where llegada_en is null;
create index if not exists existencia_tienda_llegada on existencia_tienda (tienda, llegada_en);

create trigger if not exists existencia_tienda_llega_insert
after insert on existencia_tienda
for each row when new.unidades > 0 and new.llegada_en is null
begin
  update existencia_tienda set llegada_en = new.actualizado_en where producto_id = new.producto_id and tienda = new.tienda;
end;

create trigger if not exists existencia_tienda_llega_update
after update of unidades on existencia_tienda
for each row when old.unidades <= 0 and new.unidades > 0
begin
  update existencia_tienda set llegada_en = new.actualizado_en where producto_id = new.producto_id and tienda = new.tienda;
end;
