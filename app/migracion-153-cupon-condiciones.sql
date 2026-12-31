-- Cupones que valen en una sola tienda y se usan completos en una sola compra (Issue #1339).
--   solo_tienda: clave de la tienda donde vale (soledad, salk, romero); null = en todas, como hasta ahora.
--   una_compra:  1 = se gasta completo en un ticket o no se gasta; 0 = se puede usar en partes, como hasta ahora.
-- Aditiva: los vales y cupones que ya existen quedan igual.
--
-- Se corre UNA vez ANTES del deploy, primero en sandbox y luego en producción (producción, solo con instrucción de Isaac):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-153-cupon-condiciones.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-153-cupon-condiciones.sql
-- Falla si se corre de nuevo (las columnas ya existen): no pasa nada.

alter table vales_dolarones add column solo_tienda text;
alter table vales_dolarones add column una_compra integer not null default 0;
