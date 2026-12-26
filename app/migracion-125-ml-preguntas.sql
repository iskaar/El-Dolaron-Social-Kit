-- Preguntas de compradores de Mercado Libre (Issue #566), para verlas y contestarlas en /avisos. Aditiva.
-- `estado` es el de ML (UNANSWERED, ANSWERED, CLOSED_UNANSWERED, DELETED...). No se guarda nada del comprador, solo su pregunta.
-- `producto_id` null = la publicación no salió de la app. `respondida_por` vacío con respuesta = se contestó en Mercado Libre.
-- `respondiendo_en` es el reclamo de quien la está contestando: dos personas a la vez no mandan dos respuestas.
-- Isaac ejecuta ANTES del deploy (/api/avisos lee esta tabla), primero en sandbox y luego en producción:
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-125-ml-preguntas.sql
-- npx wrangler d1 execute el-dolaron --remote --file=migracion-125-ml-preguntas.sql

create table if not exists ml_preguntas (
  pregunta_id     text primary key,
  ml_item_id      text not null,
  producto_id     text,
  texto           text not null default '',
  estado          text not null,
  preguntada_en   text not null,
  recibida_en     text not null,
  respondiendo_en text not null default '',
  respuesta       text not null default '',
  respondida_en   text not null default '',
  respondida_por  text not null default ''
);
create index if not exists ml_preguntas_pendientes on ml_preguntas (preguntada_en) where estado = 'UNANSWERED';
