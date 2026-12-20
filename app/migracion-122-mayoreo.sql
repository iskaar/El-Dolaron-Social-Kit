-- Cajas de mayoreo (Issue #1134): una caja con tamaño y precio fijos que se arma en Soledad, se publica con su manifiesto y se vende completa. Aditiva.
-- Es un bulto con `destino = 'mayoreo'` que se queda ABIERTO: sus piezas ya salieron de la existencia de Soledad (quedan retenidas) y nunca se
-- cierra ni se recibe. El manifiesto es `bulto_lineas`; esta tabla solo guarda el tamaño y, al publicar, el precio y las piezas anunciadas.
-- Número 122 (#1134 la numeró 102; main ocupó la 102 y llega a la 121, y la 106 la usa el PR #1151). Mismo SQL que la antigua 102: el sandbox ya la tiene aplicada con ese número.
-- Isaac ejecuta ANTES del deploy (la pantalla de bultos y el catálogo público leen esta tabla), primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-122-mayoreo.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-122-mayoreo.sql

create table if not exists bulto_mayoreo (
  bulto_id text primary key references bultos(id),
  tamano text not null check (tamano in ('chica', 'mediana', 'grande')),   -- las medidas y el precio de cada uno viven en public/mayoreo-tamanos.js
  precio integer check (precio is null or precio > 0),                    -- centavos; se guarda al publicar: cambiar la tabla de tamaños no mueve una caja ya anunciada
  piezas integer check (piezas is null or piezas > 0),                    -- unidades al publicar
  publicada_por text,
  publicada_en text,                                                      -- null = en armado (editable); con fecha = congelada y en el sitio
  transicion text not null default '',                                    -- token del intento que la publicó: un reintento no cuenta como otra publicación
  retirada_por text,                                                      -- quién la despublicó la última vez (rastro)
  retirada_en text
);

-- Una caja de mayoreo no viaja: nunca pasa a «cerrado» (y sin cerrado no hay recibido). Lo rechaza también el código (bultos.ts).
create trigger if not exists bulto_mayoreo_no_cierra
before update of estado on bultos
for each row when new.estado = 'cerrado' and new.destino = 'mayoreo'
begin
  select raise(abort, 'caja de mayoreo no se cierra');
end;

-- Publicada = congelada: lo anunciado es lo que trae. No entra ni sale una pieza hasta despublicarla (cancelarla no toca renglones).
create trigger if not exists bulto_mayoreo_congelada_agregar
before insert on bulto_lineas
for each row when exists (select 1 from bulto_mayoreo where bulto_id = new.bulto_id and publicada_en is not null)
begin
  select raise(abort, 'caja de mayoreo publicada');
end;

create trigger if not exists bulto_mayoreo_congelada_quitar
before update of quitada_en on bulto_lineas
for each row when old.quitada_en is null and new.quitada_en is not null
  and exists (select 1 from bulto_mayoreo where bulto_id = new.bulto_id and publicada_en is not null)
begin
  select raise(abort, 'caja de mayoreo publicada');
end;
