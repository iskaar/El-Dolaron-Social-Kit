-- Rastro de existencia por tienda (T3-11 de la auditoría #1161): la vista movimientos_existencia (077) ponía 'soledad' fijo a todo apartado,
-- a su liberación y a su paso a venta, aunque la unidad saliera de una sucursal. Se recrea igual que en 077 salvo esas tres tiendas:
--   apartado: la tienda de donde salió la unidad (enviada_desde si se mandó a otra tienda; si no, pedido_lineas.tienda; migración 078).
--   apartado_liberado: pedido_lineas.tienda, adonde la regresa cancelar o vencer (pedidos.ts).
--   apartado_a_venta: la tienda de la venta, para compensar exactamente su renglón 'venta' (que ya usa ventas.tienda).
-- Solo cambia una vista: no toca ninguna fila. Mercado Libre sigue en 'soledad' (solo vende existencia de Soledad).
--
-- Isaac la ejecuta UNA vez ANTES del deploy, primero en sandbox y luego en producción (sin comentarios al final de línea):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-120-rastro-apartados-por-tienda.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-120-rastro-apartados-por-tienda.sql


drop view if exists movimientos_existencia;
create view movimientos_existencia as
  select * from (
    select a.producto_id, a.motivo as tipo, a.despues - a.antes as cantidad, a.antes as antes, a.despues as despues,
           a.ajustado_por as por, a.ajustado_en as en, a.id as referencia, a.tienda as tienda
      from conteo_ajustes a
    union all
    select l.producto_id, 'venta', -l.cantidad, null, null, v.cajero, v.registrado_en, v.id, v.tienda
      from venta_lineas l join ventas v on v.id = l.venta_id join productos p on p.id = l.producto_id
     where p.sin_inventario = 0
    union all
    select l.producto_id, 'cancelacion_venta', l.cantidad - l.cancelada_cantidad, null, null, v.cancelada_por, v.cancelada_en, v.id, v.cancelada_tienda
      from venta_lineas l join ventas v on v.id = l.venta_id join productos p on p.id = l.producto_id
     where p.sin_inventario = 0 and v.cancelada = 1 and l.cantidad > l.cancelada_cantidad
    union all
    select l.producto_id, 'devolucion', d.cantidad, null, null, d.autor, d.creado_en, d.venta_id, d.tienda
      from devoluciones d join venta_lineas l on l.id = d.linea_id join productos p on p.id = l.producto_id
     where p.sin_inventario = 0
    union all
    select m.producto_id, 'mercadolibre', -m.descontado, null, null, 'mercadolibre', m.recibido_en, m.order_id, 'soledad'
      from ml_ventas m
     where m.estado = 'descontada' and m.descontado > 0
  )
  union all
  select * from (
    select pl.producto_id, 'apartado', -pl.cantidad, null, null, pe.vendedora, pe.creado_en, 'P-' || pe.folio, coalesce(pl.enviada_desde, pl.tienda)
      from pedido_lineas pl join pedidos pe on pe.id = pl.pedido_id
    union all
    select pl.producto_id, 'apartado_liberado', pl.cantidad, null, null, '', pe.actualizado_en, 'P-' || pe.folio, pl.tienda
      from pedido_lineas pl join pedidos pe on pe.id = pl.pedido_id
     where pe.estado in ('cancelado', 'vencido')
    union all
    select pl.producto_id, 'apartado_a_venta', pl.cantidad, null, null, v.cajero, v.registrado_en, v.id, v.tienda
      from pedido_lineas pl join pedidos pe on pe.id = pl.pedido_id join ventas v on v.id = pe.venta_id
     where pe.estado = 'vendido'
  )
  union all
  select * from (
    select l.producto_id, 'bulto_salida', -l.cantidad, null, null, l.creado_por, l.creado_en, b.folio, b.origen
      from bulto_lineas l join bultos b on b.id = l.bulto_id
    union all
    select l.producto_id, 'bulto_regreso', l.cantidad, null, null, l.quitada_por, l.quitada_en, b.folio, b.origen
      from bulto_lineas l join bultos b on b.id = l.bulto_id
     where l.quitada_en is not null
    union all
    select l.producto_id, 'bulto_cancelado', l.cantidad, null, null, b.cancelado_por, b.cancelado_en, b.folio, b.origen
      from bulto_lineas l join bultos b on b.id = l.bulto_id
     where b.estado = 'cancelado' and l.quitada_en is null
    union all
    select l.producto_id, 'bulto_entrada', l.cantidad, null, null, b.recibido_por, b.recibido_en, b.folio, b.destino
      from bulto_lineas l join bultos b on b.id = l.bulto_id
     where b.estado = 'recibido' and l.quitada_en is null
  );
