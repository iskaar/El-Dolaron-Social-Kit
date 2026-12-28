-- Issue #1263: en qué tienda se trabajó un día, para que cuente en el bono de esa tienda. Aditiva: una tabla nueva y vacía.
-- No cambia asistencias, movimientos ni bonos ya asentados, y NO enciende nada: la regla está apagada mientras no haya `config.bono_dia_tienda_desde` (se pone en /cm).
-- Sin fila, el día cuenta como siempre para la tienda de la cuenta de la persona.
--
-- Isaac ejecuta ANTES del deploy, primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-145-nomina-dia-tienda.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-145-nomina-dia-tienda.sql

create table if not exists nomina_dia_tienda (
  empleado_id text not null references empleados(id),
  fecha       text not null check (length(fecha) = 10),
  tienda      text not null check (tienda <> ''),
  anotado_por text not null,
  anotado_en  text not null,
  primary key (empleado_id, fecha)
);
