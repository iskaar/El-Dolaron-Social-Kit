-- Devolver una compra cuyos Dolarones ya se gastaron (Issue #1214). Aditiva: columnas nuevas, con valor por omisión; no cambia ninguna devolución anterior.
-- `ventas.devuelto` sigue siendo el valor completo de lo devuelto. Lo que de ese valor NO salió porque cubre Dolarones ya gastados se queda en el
-- cajón (o en la terminal) y va aparte, como ya se hace con `devuelto_cupon`: devuelto = lo que salió en dinero + devuelto_cupon + devuelto_descontado.
-- 1. ventas.devuelto_descontado: lo descontado al devolver piezas. ventas.cancelada_descontado: lo descontado al cancelar completo.
-- 2. devoluciones.descontado: la parte de esta devolución; perdonado: Dolarones gastados que no se descontaron por ser pieza defectuosa;
--    defectuosa: 1 = no regresó a la existencia; lote_id: el abono a la cuenta del socio (dolarones_lotes.id), en lugar de vale_id;
--    aprobado_por: quién lo autorizó ('' = no hizo falta o es anterior a esta migración).
--
-- Isaac la ejecuta UNA vez ANTES del deploy, primero en sandbox y luego en producción. NO es re-ejecutable: la segunda vez falla con
-- «duplicate column name: devuelto_descontado», que significa que ya está aplicada.
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-149-devolucion-dolarones.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-149-devolucion-dolarones.sql
alter table ventas add column devuelto_descontado integer not null default 0;
alter table ventas add column cancelada_descontado integer not null default 0;
alter table devoluciones add column descontado integer not null default 0;
alter table devoluciones add column perdonado integer not null default 0;
alter table devoluciones add column defectuosa integer not null default 0;
alter table devoluciones add column lote_id text;
alter table devoluciones add column aprobado_por text not null default '';
