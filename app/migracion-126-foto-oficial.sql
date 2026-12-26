-- Imagen oficial primero, foto de la tienda después (Issue #513): dos datos por pieza. Aditiva; no toca ninguna foto.
-- `foto_key` no cambia: sigue siendo la foto propia y es la que usa Mercado Libre. Esto solo dice qué se enseña primero en lo demás.
-- `foto_oficial`: null = por evaluar; '' = la foto de la pieza ya es la oficial o se eligió en la web (no hay foto de la tienda aparte);
--   'https://…' = URL de la imagen oficial confirmada, ya guardada en R2; 'error:AAAA-MM-DD' = no se pudo preparar ese día, se reintenta después.
-- `foto_primero`: 'propia' = una persona pidió enseñar primero la foto de la tienda; null = manda la regla.
-- Lo llena el cron (src/imagenes-upc.ts, procesarFotosOficiales), que se enciende en /cm con `foto_oficial_activo` y viene apagado.
-- Isaac ejecuta ANTES del deploy (el catálogo lee estas columnas), primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-126-foto-oficial.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-126-foto-oficial.sql

alter table productos add column foto_oficial text;
alter table productos add column foto_primero text check (foto_primero is null or foto_primero = 'propia');
