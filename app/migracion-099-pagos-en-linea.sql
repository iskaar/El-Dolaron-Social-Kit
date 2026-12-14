-- Pago con tarjeta en línea (Issue #1118): estado del pago de cada pedido en Mercado Pago y reembolsos pendientes.
-- Solo tablas nuevas; no cambia nada de pedidos ni de las demás. `pagos_en_linea` guarda el monto que decide el servidor (`esperado`), lo pagado y lo reembolsado en centavos MXN.
-- `reembolsos_en_linea.id` es la llave de idempotencia que se manda a Mercado Pago; `pago_id` es el pago que se reembolsa.
--
-- Aditiva (`if not exists`): se puede repetir sin daño. Isaac la ejecuta UNA vez, ANTES del deploy (sandbox primero, luego producción):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-099-pagos-en-linea.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-099-pagos-en-linea.sql
-- Mientras no existan los secretos de Mercado Pago (MP_ACCESS_TOKEN, MP_FIRMA_SECRETA, MP_RUTA_NOTIFICACIONES), todo el pago en línea queda apagado.

create table if not exists pagos_en_linea (
  pedido_id text primary key references pedidos(id),
  clave text not null unique,
  clave_corta text not null,
  correo text not null,
  direccion text not null default '',
  preferencia_id text not null default '',
  url_pago text not null default '',
  pago_id text unique,
  esperado integer not null check (esperado > 0),
  pagado integer not null default 0 check (pagado >= 0),
  reembolsado integer not null default 0 check (reembolsado >= 0 and reembolsado <= pagado),
  estado text not null check (estado in ('creado', 'por_confirmar', 'aplicado', 'reembolsado')),
  aprobado_en text, aplicado_en text, listo_avisado_en text, aviso_7d_en text,
  validado_en text, validado_por text, validado_con text check (validado_con in ('qr', 'clave', 'telefono')),
  creado_en text not null, actualizado_en text not null
);
create index if not exists pagos_en_linea_estado on pagos_en_linea (estado);
create table if not exists reembolsos_en_linea (
  id text primary key,
  pedido_id text not null references pedidos(id),
  pago_id text not null,
  producto_id text,
  nombre text not null default '',
  importe integer not null check (importe > 0),
  motivo text not null check (motivo in ('faltante', 'tardio', 'duplicado')),
  estado text not null check (estado in ('pendiente', 'hecho', 'fallido')),
  intentos integer not null default 0,
  pedido_por text not null,
  creado_en text not null, actualizado_en text not null
);
create index if not exists reembolsos_en_linea_estado on reembolsos_en_linea (estado);
