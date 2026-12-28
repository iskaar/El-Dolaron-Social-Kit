-- Avisos de WhatsApp al cliente de un apartado (Issue #1253): uno por pedido, tipo y referencia. La fila se escribe ANTES de llamar a
-- Meta, así un reintento no manda dos veces. estado: enviando | enviado | sin_ventana (pasaron 24 h) | fallo. `texto` es lo que la tienda
-- le puede mandar desde /pedidos cuando no salió solo. No guarda teléfono ni nombre de perfil.
--
-- Aditiva (`if not exists`): se puede repetir sin daño. Se ejecuta ANTES del deploy (sandbox primero; producción solo con la instrucción
-- de Isaac):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-131-avisos-cliente.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-131-avisos-cliente.sql
-- Sin la migración no sale ningún aviso al cliente (tampoco el de pago confirmado o rechazado); /pedidos sigue funcionando.

create table if not exists avisos_cliente (
  pedido_id      text not null,
  tipo           text not null check (tipo in ('recordatorio', 'listo', 'pago_confirmado', 'pago_rechazado', 'pago_revision')),
  ref            text not null default '',
  estado         text not null check (estado in ('enviando', 'enviado', 'sin_ventana', 'fallo')),
  texto          text not null,
  creado_en      text not null,
  actualizado_en text not null,
  primary key (pedido_id, tipo, ref)
);
create index if not exists avisos_cliente_creado on avisos_cliente (creado_en);
