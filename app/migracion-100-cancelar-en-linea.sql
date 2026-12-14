-- Pago con tarjeta en línea (Issue #1118), después de 099. Aditiva: una columna nueva que nace vacía; no cambia ningún pago, reembolso ni pedido.
-- pagos_en_linea.avisos_monto: los pagos de Mercado Pago por los que ya se avisó a gerencia «Pago en línea que no cuadra» (monto o moneda distintos),
-- como lista «,<id>,<id>,»; null = ninguno. El aviso sale una vez por pago aunque la notificación, el barrido del cron y el ticket lo vuelvan a presentar.
--
-- Isaac la ejecuta UNA vez, después de 099 y ANTES del deploy (sandbox primero, luego producción). `alter table ... add column` falla si la
-- columna ya existe: ese error en un segundo intento significa «ya estaba aplicada». Sin comentarios al final de línea.
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-100-cancelar-en-linea.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-100-cancelar-en-linea.sql

alter table pagos_en_linea add column avisos_monto text;
