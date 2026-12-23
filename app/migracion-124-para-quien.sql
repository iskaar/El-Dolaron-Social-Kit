-- Para quién es la prenda y si es calzado (Issue #1204): dos datos por pieza de ropa para los filtros del catálogo público. Aditiva.
-- Los llenan el análisis de la captura y, para lo que ya existe, el cron (src/ropa-ia.ts; se enciende en /cm con `para_ia_activo`).
-- `para`: null = sin clasificar; '' = la IA no pudo decidir (no se reintenta). `para_intentos` cuenta fallos del relleno (tope 3).
-- Isaac ejecuta ANTES del deploy (el catálogo lee estas columnas), primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-124-para-quien.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-124-para-quien.sql

alter table productos add column para text check (para is null or para in ('', 'mujer', 'hombre', 'nina', 'nino', 'bebe', 'adulto', 'infantil'));
alter table productos add column calzado integer check (calzado is null or calzado in (0, 1));
alter table productos add column para_intentos integer not null default 0;
create index productos_para_pendiente on productos (creado_en) where para is null and categoria='ropa' and estado_analisis='listo' and foto_key<>'';
