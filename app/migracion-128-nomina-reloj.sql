-- Reloj de nómina (Issue #816, entrega 1). Aditiva: tres columnas con valor por omisión, dos tablas nuevas y cuatro llaves de `config` vacías.
-- No cambia ningún movimiento, asistencia, empleado ni saldo existente, y NO enciende nada: el reloj está apagado mientras `nomina_reloj_desde` esté vacía.
-- (El Issue decía 079; ese número ya estaba ocupado.)
--
-- `empleados.fecha_ingreso` (AAAA-MM-DD, '' = falta), `empleados.tienda` (clave de TIENDAS, '' = la de su cuenta ligada) y `empleados.puesto`.
-- `nomina_dias`: lo que una persona anotó en el calendario; anotarlo es aprobarlo (`anotado_por`, `anotado_en`). Sin fila, el día es el normal.
--   `marca` es una clave de MARCAS (public/nomina-reglas.js). Sin CHECK con la lista a propósito: una marca nueva no obliga a rehacer la tabla.
-- `nomina_cierres`: los días que el reloj ya cerró, uno por persona y fecha (la llave primaria impide cerrar dos veces). Guarda la marca aplicada, si el día
--   le tocaba y su pago por día de entonces: corregir después usa ese pago, no el de hoy. `version` cambia en cada escritura: dos a la vez no se enciman.
--   El dinero no está aquí: sigue en `nomina_movimientos` (`creado_por = 'reloj'` en lo que escribió el cierre) y los días trabajados en `asistencias`.
-- `config`, todas vacías:
--   `nomina_reloj_desde` (AAAA-MM-DD): primer día que cierra el reloj; vacía = apagado.
--   `nomina_festivo_factor` (cuántas veces se paga el día de un festivo trabajado, p. ej. con decimales), `nomina_prima_dominical_pb` (puntos base) y
--   `salario_minimo_dia` (centavos): dependen de la contadora; vacía = no se aplica y se ve «falta confirmar».
--
-- Isaac ejecuta ANTES del deploy, primero en sandbox y luego en producción (una sola vez: `alter table ... add column` falla si la columna ya existe):
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-128-nomina-reloj.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-128-nomina-reloj.sql

alter table empleados add column fecha_ingreso text not null default '' check (fecha_ingreso = '' or length(fecha_ingreso) = 10);
alter table empleados add column tienda text not null default '';
alter table empleados add column puesto text not null default '';

create table if not exists nomina_dias (
  empleado_id text not null references empleados(id),
  fecha       text not null check (length(fecha) = 10),
  marca       text not null check (marca <> ''),
  nota        text not null default '',
  anotado_por text not null,
  anotado_en  text not null,
  primary key (empleado_id, fecha)
);

create table if not exists nomina_cierres (
  empleado_id text not null references empleados(id),
  fecha       text not null check (length(fecha) = 10),
  marca       text not null check (marca <> ''),
  asignado    integer not null check (asignado in (0, 1)),
  pago_dia    integer not null check (pago_dia > 0),
  version     text not null,
  cerrado_en  text not null,
  primary key (empleado_id, fecha)
);

insert into config (clave, valor) values
  ('nomina_reloj_desde', ''), ('nomina_festivo_factor', ''), ('nomina_prima_dominical_pb', ''), ('salario_minimo_dia', '')
  on conflict (clave) do nothing;
