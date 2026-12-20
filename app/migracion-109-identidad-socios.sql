-- Sesiones confidenciales y bitacora de socios (gerencia, /clientes). Aditiva: tabla e indices nuevos.
-- Guarda solo el hash SHA-256 de la sesion temporal de identidad para ver datos personales de socios.
--
-- Isaac ejecuta UNA vez, ANTES del deploy (sandbox primero, luego produccion):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-109-identidad-socios.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-109-identidad-socios.sql

create table if not exists sesiones_confidenciales (
  token_hash text primary key,
  correo     text not null,
  creado_en  text not null,
  expira_en  text not null
);

create index if not exists sesiones_confidenciales_correo on sesiones_confidenciales (correo, expira_en);
create index if not exists movimientos_cliente on dolarones_movimientos (cliente_id, creado_en desc, id desc);
create index if not exists pedidos_telefono on pedidos (telefono, creado_en desc);
