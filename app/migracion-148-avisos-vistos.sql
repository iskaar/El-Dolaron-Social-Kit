-- «Visto» de lo informativo de /avisos (Issue #1291): vendido sin existencia y cobrado sin etiqueta. Aditiva: una tabla nueva; no toca ventas ni existencias.
-- avisos_vistos.clave = la que trae cada renglón (en-mano:<id de conteo_ajustes> o sin-etiqueta:<id de venta_lineas>).
--
-- Isaac la ejecuta UNA vez ANTES del deploy, primero en sandbox y luego en producción:
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-148-avisos-vistos.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-148-avisos-vistos.sql
create table if not exists avisos_vistos (
  clave text primary key,
  visto_por text not null,
  visto_en text not null
);
