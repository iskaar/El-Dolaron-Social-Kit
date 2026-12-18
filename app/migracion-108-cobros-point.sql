-- Cobro con la terminal Mercado Pago Point (Issue #1179): una fila por intento de cobro de una venta, con la orden de Mercado Pago que la terminal muestra.
-- Solo tabla e índices nuevos; no cambia nada de ventas ni de las demás. `monto` en centavos MXN enteros (a Mercado Pago se le manda en pesos con 2 decimales).
-- `venta_id` es el folio que la caja genera antes de cobrar (todavía no existe en `ventas`); `intento` crece solo si el anterior falló, venció o se canceló.
-- `estado`: creado, en_terminal, aprobado (la terminal aprobó), rechazado, vencido, cancelado y error (Mercado Pago no pudo crear la orden).
--
-- Aditiva (`if not exists`): se puede repetir sin daño. Isaac la ejecuta UNA vez, ANTES del deploy (sandbox primero, luego producción):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-108-cobros-point.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-108-cobros-point.sql
-- Mientras no existan los secretos POINT_ACCESS_TOKEN y POINT_TERMINALES, el cobro con terminal queda apagado y la caja cobra a mano como siempre.

create table if not exists cobros_point (
  venta_id text not null,
  intento integer not null check (intento >= 1),
  orden_id text not null default '',
  pago_id text not null default '',
  monto integer not null check (monto > 0),
  caja text not null,
  tienda text not null,
  terminal_id text not null,
  estado text not null check (estado in ('creado', 'en_terminal', 'aprobado', 'rechazado', 'vencido', 'cancelado', 'error')),
  creado_en text not null,
  actualizado_en text not null,
  primary key (venta_id, intento)
);
create unique index if not exists cobros_point_orden on cobros_point (orden_id) where orden_id != '';
create index if not exists cobros_point_caja on cobros_point (caja, estado);
