-- Cajas de mayoreo (Issue #1134): un bulto CERRADO que gerencia ofrece completo a clientes, con su manifiesto y un descuento. Aditiva.
-- No guarda piezas ni existencias: el manifiesto es `bulto_lineas` y el precio sale de `productos.precio` al leerlo.
-- Número 102: la 101 la usa el PR #1132.
-- Isaac ejecuta ANTES del deploy (la pantalla de bultos y el catálogo público leen esta tabla), primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-102-mayoreo.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-102-mayoreo.sql

create table if not exists bulto_ofertas (
  bulto_id text primary key references bultos(id),
  descuento integer not null check (descuento between 1 and 50),   -- % entero sobre el precio de tienda; el tope es TOPE_DESCUENTO (venta.js)
  piezas integer not null check (piezas > 0),                      -- unidades al ofrecerla: con una menos ya no es la caja anunciada y se oculta
  ofrecida_por text not null,
  ofrecida_en text not null,
  retirada_por text,
  retirada_en text
);
