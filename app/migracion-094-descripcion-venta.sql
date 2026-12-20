-- Frase de venta de cada pieza (Issue #987): la que abre el texto de WhatsApp en /vender («Lindo peluche para abrazar»).
-- Aditiva: una columna nueva con valor por defecto vacío. La escribe el modelo de análisis la primera vez que alguien
-- comparte la pieza (POST /api/vender/descripcion) y se guarda; vacía = todavía no tiene y el texto usa el nombre.
--
-- Isaac ejecuta UNA vez, ANTES del deploy (sandbox primero, luego producción):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-094-descripcion-venta.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-094-descripcion-venta.sql
-- No repetir (SQLite no tiene `add column if not exists`). Sin la migración /api/vender falla al leer la columna.

alter table productos add column descripcion_venta text not null default '';
