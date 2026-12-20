-- Código para gastar Dolarones mandado por WhatsApp (Issue #1137).
-- Correr una vez, ANTES de desplegar el código que la usa:
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-104-codigo-whatsapp.sql
--   (sandbox: npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-104-codigo-whatsapp.sql)
--
-- La autorización vive en `codigos_cliente`, en la misma fila que el código del
-- portal (una por socio), con auth_uid = 'whatsapp': mandar un código por
-- WhatsApp anula el del portal y al revés. Esa tabla no cambia, así que el
-- canje con el código del portal no depende de esta migración.
--
-- Aquí va cada envío pedido desde la caja: quién, en qué tienda, si Meta lo
-- aceptó y cuántas veces se tecleó mal. Sirve para el tope de envíos por socio,
-- para anular el código tras 5 tecleos equivocados y para revisar quién manda
-- códigos. Nunca guarda el código ni el teléfono.
create table if not exists codigos_whatsapp_envios (
  id         integer primary key autoincrement,
  cliente_id text not null references clientes(id),
  autor      text not null,
  tienda     text not null,
  creado_en  text not null,
  resultado  text not null default 'pendiente' check (resultado in ('pendiente', 'enviado', 'fallo')),
  mensaje_id text,
  intentos   integer not null default 0
);
create index if not exists codigos_whatsapp_envios_cliente on codigos_whatsapp_envios (cliente_id, creado_en);
