-- Pago con tarjeta en línea (Issue #1118), después de 099: «Cancelar y reembolsar» de gerencia y el aviso de pago que no cuadra una vez por pago.
-- 1. reembolsos_en_linea.motivo admite 'cancelado' (gerencia canceló un pedido pagado en línea y se le reembolsa al cliente lo que quedaba).
--    SQLite no cambia un CHECK en su lugar: se rehace la tabla (nueva, copia, borrar, renombrar, índice) conservando cada renglón. Nadie la
--    referencia con llave foránea; ella apunta a pedidos, que no se toca.
-- 2. pagos_en_linea.avisos_monto: los pagos de Mercado Pago por los que ya se avisó a gerencia «Pago en línea que no cuadra» (monto o moneda
--    distintos), como lista «,<id>,<id>,»; null = ninguno. El aviso sale una vez por pago aunque la notificación, el barrido del cron y el
--    ticket lo vuelvan a presentar.
-- Aditiva: no cambia ningún pago, reembolso ni pedido.
--
-- Isaac la ejecuta UNA vez, después de 099 y ANTES del deploy (sandbox primero, luego producción). Sin comentarios al final de línea.
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-100-cancelar-en-linea.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-100-cancelar-en-linea.sql
-- Un segundo intento rehace la tabla igual (los mismos renglones y el mismo índice) y se detiene en la última sentencia con
-- «duplicate column name: avisos_monto» (`alter table ... add column` no admite «if not exists»): ese error significa «ya estaba aplicada».

drop table if exists reembolsos_en_linea_nueva;
create table reembolsos_en_linea_nueva (
  id text primary key,
  pedido_id text not null references pedidos(id),
  pago_id text not null,
  producto_id text,
  nombre text not null default '',
  importe integer not null check (importe > 0),
  motivo text not null check (motivo in ('faltante', 'tardio', 'duplicado', 'cancelado')),
  estado text not null check (estado in ('pendiente', 'hecho', 'fallido')),
  intentos integer not null default 0,
  pedido_por text not null,
  creado_en text not null, actualizado_en text not null
);
insert into reembolsos_en_linea_nueva (id, pedido_id, pago_id, producto_id, nombre, importe, motivo, estado, intentos, pedido_por, creado_en, actualizado_en)
  select id, pedido_id, pago_id, producto_id, nombre, importe, motivo, estado, intentos, pedido_por, creado_en, actualizado_en from reembolsos_en_linea;
drop table reembolsos_en_linea;
alter table reembolsos_en_linea_nueva rename to reembolsos_en_linea;
create index if not exists reembolsos_en_linea_estado on reembolsos_en_linea (estado);

alter table pagos_en_linea add column avisos_monto text;
