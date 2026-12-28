-- Pedidos de Mercado Libre con problema (Issue #1262): lo cancelado o devuelto con el paquete fuera vuelve a la existencia solo cuando
-- alguien confirma que regresó.
-- 1. ml_ventas.regreso: '' (nada que esperar), 'pendiente' (cancelada con el paquete posiblemente fuera: la existencia no ha vuelto) o
--    'confirmado' (alguien recibió el paquete), con quién y cuándo. El grado no se guarda aquí: se corrige en Inventario.
-- 2. La vista movimientos_existencia se recrea igual que en 120 salvo Mercado Libre: la salida sigue a la vista mientras la venta espera el
--    paquete y después de confirmarlo (la entrada es el renglón 'regreso_ml' de conteo_ajustes).
--
-- Isaac la ejecuta UNA vez ANTES del deploy, primero en sandbox y luego en producción. NO es re-ejecutable: la segunda vez falla con
-- «duplicate column name: regreso», que significa que ya está aplicada. Sin comentarios al final de línea.
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-141-ml-regreso.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-141-ml-regreso.sql

alter table ml_ventas add column regreso text not null default '';
alter table ml_ventas add column regreso_en text not null default '';
alter table ml_ventas add column regreso_por text not null default '';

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
     where m.descontado > 0 and (m.estado = 'descontada' or m.regreso <> '')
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
