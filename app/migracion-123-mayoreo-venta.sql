-- Cajas de mayoreo, parte 2 (Issue #1134): cobrar una caja completa por su folio en la caja registradora. Aditiva. Requiere la 122 (antes 102). Número 123: #1134 la numeró 103, pero main llegó a la 121; mismo SQL, el sandbox ya la tiene aplicada con el número viejo.
-- Cada caja vendida queda ligada a su venta. La venta lleva un renglón por pieza (venta_lineas), así que reportes, cancelaciones y
-- devoluciones son los de siempre; aquí solo se guarda qué caja fue, a qué precio y con cuántas piezas.
-- Isaac ejecuta ANTES del deploy (el cobro escribe en esta tabla), primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-123-mayoreo-venta.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-123-mayoreo-venta.sql

create table if not exists mayoreo_ventas (
  bulto_id text primary key references bultos(id),   -- una caja se vende una sola vez
  venta_id text not null references ventas(id),
  -- NOT NULL es el candado del cobro (src/mayoreo.ts): el precio se lee de la caja SOLO si esta misma venta la sacó de la venta en el
  -- mismo batch; si otra caja registradora la ganó o ya no está publicada llega nulo y el batch completo se deshace: no se cobra.
  precio integer not null check (precio > 0),        -- centavos: el precio fijo guardado al publicar
  piezas integer not null check (piezas > 0)
);
create index if not exists mayoreo_ventas_venta on mayoreo_ventas (venta_id);
