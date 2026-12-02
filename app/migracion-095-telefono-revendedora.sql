-- Teléfono de la revendedora (Issue #991): entra a vender.eldolaron.com con su celular y un código por SMS (Firebase),
-- sin Cloudflare Access. El teléfono (10 dígitos) enlaza ese SMS con su cuenta de `usuarios`; gerencia lo captura en Cuentas.
-- Aditiva: una columna nueva con valor por defecto vacío (= sin teléfono, no entra por SMS) y un índice único parcial
-- para que un teléfono no sea de dos cuentas.
--
-- Isaac ejecuta UNA vez, ANTES del deploy (sandbox primero, luego producción):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-095-telefono-revendedora.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-095-telefono-revendedora.sql
-- No repetir (SQLite no tiene `add column if not exists`). Sin la migración /cuentas falla al leer la columna.

alter table usuarios add column telefono text not null default '';
create unique index if not exists usuarios_telefono on usuarios (telefono) where telefono <> '';
