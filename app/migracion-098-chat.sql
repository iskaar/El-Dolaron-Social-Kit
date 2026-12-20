-- Chat de la caja (Issue #1114): mensajes internos entre las tres tiendas y gerencia. Un renglón por mensaje.
-- `tienda` es la tienda de la cuenta que lo escribió y `para` la tienda a la que va ('' = todas). `gerencia = 1`: lo escribió una cuenta de gerencia.
-- `autor` es el correo del cajero del PIN (o de la cuenta); `nombre`, el suyo al momento de escribir.
-- Conservación: 30 días desde `creado_en` (cron diario). Los WhatsApp de clientes NO se guardan aquí: siguen en el KV de 7 días.
--
-- Aditiva (`if not exists`): se puede repetir sin daño. Isaac la ejecuta UNA vez, ANTES del deploy (sandbox primero, luego producción):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-098-chat.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-098-chat.sql
-- Sin la migración, /api/chat responde 503 y el botón «Chat» de la caja no marca mensajes nuevos; lo demás de la caja sigue igual.

create table if not exists chat_mensajes (
  id        integer primary key autoincrement,
  tienda    text not null check (tienda in ('soledad', 'romero', 'salk')),
  para      text not null default '' check (para in ('', 'soledad', 'romero', 'salk')),
  gerencia  integer not null default 0 check (gerencia in (0, 1)),
  autor     text not null,
  nombre    text not null default '',
  texto     text not null check (length(texto) between 1 and 500),
  creado_en text not null   -- ISO UTC
);
create index if not exists chat_mensajes_creado on chat_mensajes (creado_en);
