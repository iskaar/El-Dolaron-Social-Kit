-- Descripción de cada pieza: generarla al capturar y llenar lo que ya existe (Issue #723). Aditiva: una columna y una fila en config.
-- `descripcion_intentos`: 1 = ya se le pidió a la IA (o una persona quitó la descripción): no se vuelve a pedir ni a cobrar.
-- `config.descripciones_desde`: el momento en que se corre esta migración. El cron solo escribe borradores de piezas capturadas desde entonces;
--   lo que ya existía se llena únicamente con el botón de gerencia en /cm.
-- Isaac ejecuta UNA vez, ANTES del deploy y después de la 127, primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-135-descripcion-captura.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-135-descripcion-captura.sql
-- No repetir (SQLite no tiene `add column if not exists`).

alter table productos add column descripcion_intentos integer not null default 0;
insert into config (clave, valor) values ('descripciones_desde', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) on conflict (clave) do nothing;
