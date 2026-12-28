-- Descripción de cada pieza: qué es y para qué sirve, en 2 a 4 líneas (Issue #723). Aditiva: dos columnas nuevas, no toca ninguna fila.
-- No es `descripcion_venta` (migración 094): esa es la frase corta que abre el texto de WhatsApp de /vender.
-- `descripcion`: '' = todavía no tiene.
-- `descripcion_estado`: null = sin descripción; 'borrador' = la escribió la IA y nadie la ha aprobado; 'ia' = la escribió la IA y se aprobó;
--   'persona' = la escribió o corrigió una persona, y la IA no la vuelve a tocar.
-- Por ahora solo la llena el botón de muestras de /cm (src/descripciones.ts), siempre como 'borrador'. Nada la enseña al cliente ni a Mercado Libre.
-- Isaac ejecuta UNA vez, ANTES del deploy (/cm lee estas columnas), primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-127-descripcion.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-127-descripcion.sql
-- No repetir (SQLite no tiene `add column if not exists`).

alter table productos add column descripcion text not null default '';
alter table productos add column descripcion_estado text check (descripcion_estado is null or descripcion_estado in ('borrador', 'ia', 'persona'));
