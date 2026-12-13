-- Gastos y nómina por tienda (Issue #1110, parte de #802; alcance elegido por Isaac el 12/12/2026). Aditiva: dos columnas con valor por omisión;
-- no cambia importes, fechas ni totales: sin tienda, Finanzas, Resumen y /tablero suman lo mismo que antes.
-- gastos.tienda y nomina_movimientos.tienda: la clave de una tienda ('soledad', 'salk', 'romero'), 'negocio' (gasto general, de todas) o '' (sin asignar).
-- Relleno de lo anterior (la misma regla que usa el servidor desde ahora):
--  - gasto pagado de caja (con su retiro): la tienda de esa caja; una caja desconocida cuenta como Soledad (`tiendaDeCaja`). Un retiro tipo gasto sin fila en
--    `gastos` no se rellena: su tienda se calcula al leer, por su caja. El gasto pagado fuera de caja queda ''.
--  - pago y adelanto de nómina: la tienda de la cuenta ligada a la persona (`usuarios.tienda`, vacía = Soledad, como el bono por tienda). Sin cuenta ligada, ''.
--    Es la tienda de HOY de la cuenta, no la de la fecha del pago (no hay historial); lo que se registre desde este cambio la congela al pagar.
--    Devengos, ajustes, bonos y abonos no cuentan como gasto: quedan ''.
--
-- Isaac ejecuta ANTES del deploy, primero en sandbox y luego en producción (una sola vez: `alter table ... add column` falla si la columna ya existe; sin comentarios al final de línea):
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-098-gastos-por-tienda.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-098-gastos-por-tienda.sql

alter table gastos add column tienda text not null default '';
alter table nomina_movimientos add column tienda text not null default '';

update gastos set tienda = case
    when (select r.caja from retiros r where r.id = gastos.retiro_id) in ('Salk 1', 'Salk 2') then 'salk'
    when (select r.caja from retiros r where r.id = gastos.retiro_id) in ('Romero 1', 'Romero 2') then 'romero'
    else 'soledad' end
  where origen = 'caja' and retiro_id is not null;

update nomina_movimientos set tienda = coalesce((
    select coalesce(nullif(u.tienda, ''), 'soledad') from empleados e join usuarios u on u.correo = e.correo
     where e.id = nomina_movimientos.empleado_id and e.correo <> ''), '')
  where tipo in ('pago', 'adelanto');
