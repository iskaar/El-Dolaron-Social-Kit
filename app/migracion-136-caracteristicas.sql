-- Datos de cada pieza para la tarjeta de características (Issue #891). Aditiva: dos columnas nuevas, no toca ninguna fila.
-- `caracteristicas`: lista JSON de hasta 5 datos cortos; '' = no tiene. Los escribe la misma llamada que la descripción (#723).
-- `caracteristicas_estado`: igual que `descripcion_estado`: null, 'borrador' (IA, sin aprobar), 'ia' (aprobada) o 'persona'.
-- La tarjeta no se guarda: la dibuja el navegador con la portada aprobada y estos datos, así que nunca llega a Mercado Libre.
-- Isaac ejecuta UNA vez, ANTES del deploy y después de la 135, primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-136-caracteristicas.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-136-caracteristicas.sql
-- No repetir (SQLite no tiene `add column if not exists`).

alter table productos add column caracteristicas text not null default '';
alter table productos add column caracteristicas_estado text check (caracteristicas_estado is null or caracteristicas_estado in ('borrador', 'ia', 'persona'));
