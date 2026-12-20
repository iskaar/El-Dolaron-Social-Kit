-- Perfil «Entrenamiento» de /inventario (Issue #1075). Aditiva: tres columnas con valor por omisión; no toca existencias, precios ni etiquetas ya impresas.
-- productos.por_aprobar = 1: pieza nueva capturada por una cuenta en entrenamiento que gerencia aún no aprueba; ninguna etiqueta se reclama ni entra a la cola automática mientras valga 1.
-- etiquetas_deuda.por_aprobar = 1: etiquetas de un «+N» hecho por una cuenta en entrenamiento; la deuda no se reclama ni la lee la automática hasta que gerencia la apruebe (o la deshaga).
-- productos.suma_por_aprobar = 1: la pieza nunca etiquetada tiene un «+N» de entrenamiento sin aprobar; su etiqueta normal espera (saldría con esas unidades). Se apaga cuando ya no quedan sumas por aprobar.
-- 0 (todas las filas existentes y todo lo capturado por el resto de las cuentas) = sale como siempre.
-- Isaac ejecuta ANTES del deploy, primero en sandbox y luego en producción (una sola vez; sin comentarios al final de línea):
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-097-por-aprobar.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-097-por-aprobar.sql
alter table productos add column por_aprobar integer not null default 0 check (por_aprobar in (0, 1));
alter table productos add column suma_por_aprobar integer not null default 0 check (suma_por_aprobar in (0, 1));
alter table etiquetas_deuda add column por_aprobar integer not null default 0 check (por_aprobar in (0, 1));
-- Lo pendiente de aprobar es poco: el índice parcial deja que /api/aprobaciones lea solo eso.
create index if not exists productos_por_aprobar on productos (creado_en) where por_aprobar = 1;
