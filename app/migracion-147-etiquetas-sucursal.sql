-- Cada sucursal reimprime sus etiquetas cuando cambia un precio (Issue #1260). Aditiva: una columna con valor por omisión, un índice y un disparador; no toca existencias ni precios.
-- etiquetas_deuda.tienda: quién debe imprimir la etiqueta. 'soledad' (todas las filas anteriores) = la cola de siempre; una sucursal = su lista en /etiquetas-tienda.
-- El disparador deja un pendiente por sucursal que tiene (o tuvo) la pieza o la tiene en un bulto en camino, y reemplaza el anterior de esa pieza. Cuántas etiquetas salen se lee de la existencia al imprimir, no de `copias`.
-- El último insert deja pendientes los cambios de precio que ya estaban sin reimprimir en piezas con existencia en una sucursal.
--
-- Isaac la ejecuta UNA vez ANTES del deploy, primero en sandbox y luego en producción (sin comentarios al final de línea):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-147-etiquetas-sucursal.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-147-etiquetas-sucursal.sql
alter table etiquetas_deuda add column tienda text not null default 'soledad';
create index if not exists etiquetas_deuda_sucursal on etiquetas_deuda (producto_id) where tienda <> 'soledad';

create trigger if not exists etiquetas_sucursal_al_cambiar_precio
after update of precio, precio_lista on productos
for each row when new.precio > 0 and (new.precio <> old.precio
  or (case when new.precio_lista > new.precio then new.precio_lista else 0 end) <> (case when old.precio_lista > old.precio then old.precio_lista else 0 end))
begin
  delete from etiquetas_deuda where producto_id = new.id and tienda <> 'soledad';
  insert into etiquetas_deuda (id, producto_id, copias, creado_en, reimpresion, tienda)
  select lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(6))),
    new.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1, t.tienda
  from (select tienda from existencia_tienda where producto_id = new.id and tienda <> 'soledad'
    union select b.destino from bultos b join bulto_lineas l on l.bulto_id = b.id
      where l.producto_id = new.id and l.quitada_en is null and b.estado in ('abierto', 'cerrado') and b.destino <> 'soledad') t;
end;

insert into etiquetas_deuda (id, producto_id, copias, creado_en, reimpresion, tienda)
select lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(6))),
  p.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1, x.tienda
from productos p join etiquetas_enviadas e on e.producto_id = p.id
  join existencia_tienda x on x.producto_id = p.id and x.tienda <> 'soledad' and x.unidades > 0
where p.precio > 0 and (e.etiqueta_precio <> p.precio
  or e.etiqueta_precio_lista <> case when p.precio_lista > p.precio then p.precio_lista else 0 end);
