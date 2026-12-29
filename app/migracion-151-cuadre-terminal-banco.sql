-- Tarjeta y transferencias de cada corte contra la terminal y el banco (Issue #908, fase 3). Aditiva: tres tablas nuevas y vacías, una columna en `arqueos`, un
-- índice en `ventas` y una clave de `config`. No cambia ventas, cortes, retiros ni transferencias: es una capa de revisión encima. Todo en centavos enteros.
-- `banco_revisiones`: lo que gerencia dejó revisado en /dinero. tipo: terminal = explicó por qué la terminal no da lo mismo que el sistema (esperado = sistema,
--   recibido = terminal); deposito = dinero de tarjeta que llegó al banco; transferencia = transferencias que vio en el banco.
--   etiqueta de la diferencia (recibido - esperado): '' = ninguna; comision; pendiente = falta y se sigue esperando; perdido = ya no va a llegar; de_mas.
--   No se borran: se retiran, con quién, cuándo y por qué, y lo que cubrían vuelve a quedar pendiente.
-- `banco_partidas`: qué cubre cada revisión. ref = id del corte, o venta:<id>, pedido:<id> (anticipo) o abono:<id> de una transferencia. Un corte puede cubrirse
--   con varios depósitos; la explicación de la terminal y cada transferencia, una sola vez (lo impide el índice único, no solo el código).
-- `tarjeta_destinos`: a dónde llega lo cobrado con tarjeta en una caja desde una fecha: titular (lo entrega en efectivo el titular de la terminal, #515) o banco.
--   Sin fila = titular, como hasta hoy. Para corregir se agrega otra fila; gana la fecha más reciente y, en la misma fecha, la última registrada.
-- `banco_desde` (ISO UTC, en `config`): los cortes y transferencias anteriores no se revisan. Queda en el momento de correr esto; gerencia la cambia en /dinero.
-- `arqueos.leido`: hasta qué fila de cada tabla vio el arqueo (JSON { tabla: último rowid }). Con solo la hora, lo registrado en el mismo milisegundo que el
--   arqueo, o que venía en camino mientras se guardaba, no contaba en ningún saldo. '' = arqueo anterior a esta migración: se sigue comparando por hora.
--
-- Isaac ejecuta ANTES del deploy, primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-151-cuadre-terminal-banco.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-151-cuadre-terminal-banco.sql
-- Correrla UNA sola vez: el `alter table ... add column` falla si la columna ya existe (lo demás sí admite repetirse).

create table if not exists banco_revisiones (
  id            text primary key,                -- UUID de la pantalla: reenviar no duplica
  tipo          text not null check (tipo in ('terminal', 'deposito', 'transferencia')),
  tienda        text not null check (tienda <> ''),
  fecha         text not null check (length(fecha) = 10),   -- YYYY-MM-DD, hora de México: el día en que llegó (terminal: el día en que se explicó)
  esperado      integer not null,
  recibido      integer not null check (recibido >= 0),
  diferencia    integer not null,                -- recibido - esperado
  etiqueta      text not null default '' check (etiqueta in ('', 'comision', 'pendiente', 'perdido', 'de_mas')),
  nota          text not null default '',
  creado_por    text not null,
  creado_en     text not null,
  retirada_por  text not null default '',
  retirada_en   text,
  retirada_nota text not null default '',
  check (diferencia = recibido - esperado),
  -- Una diferencia sin nombre no se guarda; la que no es comisión ni sigue pendiente, tampoco sin nota.
  check (tipo = 'terminal' or (diferencia = 0 and etiqueta = '') or (diferencia > 0 and etiqueta = 'de_mas')
      or (diferencia < 0 and (etiqueta = 'perdido' or (tipo = 'deposito' and etiqueta in ('comision', 'pendiente'))))),
  check (nota <> '' or (tipo <> 'terminal' and etiqueta not in ('perdido', 'de_mas'))),
  check (retirada_en is null or (retirada_por <> '' and retirada_nota <> ''))
);
create index if not exists banco_revisiones_creado on banco_revisiones (creado_en);

create table if not exists banco_partidas (
  revision_id text not null references banco_revisiones(id),
  tipo        text not null check (tipo in ('terminal', 'deposito', 'transferencia')),
  ref         text not null,
  importe     integer not null,                  -- lo que cubre de esa partida; negativo = un corte que solo devolvió a tarjeta
  vigente     integer not null default 1 check (vigente in (0, 1)),   -- 0 = su revisión se retiró
  primary key (revision_id, ref)
);
create unique index if not exists banco_partidas_una on banco_partidas (tipo, ref) where vigente = 1 and tipo in ('terminal', 'transferencia');
create index if not exists banco_partidas_ref on banco_partidas (ref) where vigente = 1;

create table if not exists tarjeta_destinos (
  id         text not null,                      -- UUID de la pantalla: reenviar no duplica (una fila por caja)
  caja       text not null check (caja <> ''),
  destino    text not null check (destino in ('titular', 'banco')),
  desde      text not null,                      -- ISO UTC: vale para los cortes hechos desde este momento
  creado_por text not null,
  creado_en  text not null,
  primary key (id, caja)
);
create index if not exists tarjeta_destinos_caja on tarjeta_destinos (caja, desde);

-- Las ventas por transferencia son pocas entre todas: sin esto, abrir /dinero leería todas las ventas desde `banco_desde`.
create index if not exists ventas_transferencia on ventas (creado_en) where forma_pago = 'transferencia';

insert into config (clave, valor) values ('banco_desde', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  on conflict (clave) do nothing;

alter table arqueos add column leido text not null default '';
