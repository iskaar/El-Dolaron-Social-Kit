-- Pago con tarjeta en línea (Issue #1118), después de 100: «Marcar como resuelto» un reembolso que Mercado Pago no aceptó. Gerencia lo devuelve por
-- su cuenta y la app deja de intentarlo.
-- Un renglón por reembolso resuelto: `id` es el de reembolsos_en_linea (que queda en estado 'hecho'), con cuándo y quién (correo de gerencia).
-- Tabla aparte y no columnas: la migración 100 rehace reembolsos_en_linea, y correrla otra vez borraría columnas nuevas.
-- Aditiva y repetible: no cambia ningún pago, reembolso ni pedido.
--
-- Isaac la ejecuta después de 100 y ANTES del deploy (sandbox primero, luego producción): el ticket del cliente lee la tabla.
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-101-reembolso-resuelto.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-101-reembolso-resuelto.sql

create table if not exists reembolsos_resueltos (
  id text primary key,
  resuelto_en text not null,
  resuelto_por text not null
);
