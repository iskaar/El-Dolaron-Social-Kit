-- Traspasos entre tiendas (Issue #1141, parte 1 de 2): el personal de una tienda pide una pieza que está en otra, sin apartado y sin dinero.
-- 1. traspasos: la solicitud (quién pide qué a quién, su nota y su respuesta). La pieza que viaja es un bulto de una pieza (`bulto_id`): salida,
--    «en camino» y entrada salen de `bultos` y `movimientos_existencia`, no hay otra contabilidad. Estados guardados: pedida, mandada,
--    rechazada (motivo ya_no_hay, no_encuentro o no_mando) y cancelada; lo que pasa con una mandada (en camino, recibida, no llegó) se lee del bulto.
-- 2. Una sola solicitud abierta (pedida) por pieza y tienda destino.
-- 3. El trigger bulto_estado_valido (077) se recrea para que gerencia pueda cerrar «no llegó»: un bulto de un traspaso puede pasar de cerrado a
--    cancelado (la pieza regresa al origen). Cualquier otro bulto sigue igual: abierto→cerrado|cancelado y cerrado→recibido.
-- Aditiva: no cambia ninguna fila existente. La 102 es de la parte 2 (Issue #1142), independiente de esta.
--
-- Isaac la ejecuta UNA vez, después de 100 y ANTES del deploy (sandbox primero, luego producción). Sin comentarios al final de línea.
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-101-traspasos.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-101-traspasos.sql

create table if not exists traspasos (
  id text primary key,
  producto_id text not null references productos(id),
  origen text not null,
  destino text not null check (destino <> origen),
  cantidad integer not null check (cantidad between 1 and 99),
  nota text not null default '',
  estado text not null default 'pedida' check (estado in ('pedida', 'mandada', 'rechazada', 'cancelada')),
  motivo text not null default '' check (motivo in ('', 'ya_no_hay', 'no_encuentro', 'no_mando')),
  pedido_por text not null,
  pedido_en text not null,
  respondida_por text,
  respondida_en text,
  bulto_id text,
  cancelada_por text,
  cancelada_en text
);
create unique index if not exists traspasos_abierta on traspasos (producto_id, destino) where estado = 'pedida';
create index if not exists traspasos_origen on traspasos (origen, estado);
create index if not exists traspasos_destino on traspasos (destino, estado);
create index if not exists traspasos_bulto on traspasos (bulto_id) where bulto_id is not null;

drop trigger if exists bulto_estado_valido;
create trigger bulto_estado_valido
before update of estado on bultos
for each row when not ((old.estado = 'abierto' and new.estado in ('cerrado', 'cancelado'))
  or (old.estado = 'cerrado' and new.estado = 'recibido')
  or (old.estado = 'cerrado' and new.estado = 'cancelado' and old.transicion like 'traspaso:%'))
begin
  select raise(abort, 'transicion de bulto invalida');
end;
