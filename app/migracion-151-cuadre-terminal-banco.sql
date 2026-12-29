-- Fase 3 de #908. Aditiva.
-- `arqueos.leido`: hasta qué fila de cada tabla vio el arqueo (JSON { tabla: último rowid }). Con solo la hora, lo registrado en el mismo milisegundo que el
-- arqueo, o que venía en camino mientras se guardaba, no contaba en ningún saldo. '' = arqueo anterior a esta migración: se sigue comparando por hora.
alter table arqueos add column leido text not null default '';
