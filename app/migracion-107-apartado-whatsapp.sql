-- Apartar desde el chat de WhatsApp (#1154). Aditiva; no toca ventas, pedidos ni existencias.
-- pedidos_whatsapp: a que chat se le avisa de un apartado que hizo el asistente de WhatsApp (pago confirmado o rechazado).
-- chat = el identificador de la conversacion en Meta (telefono con lada de pais, o BSUID); numero_id = el numero de la tienda que recibio el chat ('' = el de siempre).
-- El pedido vive en `pedidos` con vendedora = 'whatsapp'; esta tabla no guarda mensajes ni nombres.
-- Isaac ejecuta ANTES del deploy, primero en sandbox y luego en produccion (sin comentarios al final de linea):
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --command "$(grep -v '^\s*--' migracion-107-apartado-whatsapp.sql | tr '\n' ' ')"
-- npx wrangler d1 execute el-dolaron --remote --command "$(grep -v '^\s*--' migracion-107-apartado-whatsapp.sql | tr '\n' ' ')"
create table pedidos_whatsapp (
  pedido_id text primary key references pedidos(id),
  chat text not null check (length(chat) between 8 and 140),
  numero_id text not null default '' check (numero_id = '' or numero_id glob '[0-9]*'),
  creado_en text not null
);
