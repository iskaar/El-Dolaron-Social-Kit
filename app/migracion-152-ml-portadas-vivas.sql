-- Portada aprobada como foto principal de una publicación viva de Mercado Libre (Issue #894). Aditiva: una tabla nueva y vacía; no toca existencias, precios
-- ni publicaciones. NO enciende nada: el cambio de fotos está apagado mientras `config.ml_portada_viva_activo` no sea '1' (se pone en /cm).
--
-- Isaac la ejecuta UNA vez ANTES del deploy, primero en sandbox y luego en producción:
--   npm run desplegar -- <destino> --migracion 152
-- o a mano:
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-152-ml-portadas-vivas.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-152-ml-portadas-vivas.sql
--
-- Una fila por publicación (la pieza que se vuelve a publicar trae otro ml_item_id y otra fila). Guarda la intención y el resultado, para no repetir el envío.
-- estado: pendiente (por hacer o a medias) | puesta | de_origen (se publicó ya con su portada) | regresada (gerencia volvió a la foto anterior)
--         | detenida (falló y ya no se intenta sola) | omitida (no aplica; `error` dice por qué).
-- portada_fecha y huella (SHA-256): qué portada es. picture_id: la que ya está subida. nuestras: ids que subió la app, lo único que la app quita al cambiar.
-- fotos_antes: ids que tenía la publicación, en su orden, justo antes del cambio (para regresarla a mano).
-- turno y no_antes_de: quién la está trabajando y desde cuándo se puede volver a tomar.
create table if not exists ml_portadas_vivas (
  ml_item_id     text primary key,
  producto_id    text not null,
  estado         text not null default 'pendiente' check (estado in ('pendiente', 'puesta', 'de_origen', 'regresada', 'detenida', 'omitida')),
  portada_fecha  text not null default '',
  huella         text not null default '',
  picture_id     text not null default '',
  nuestras       text not null default '[]',
  fotos_antes    text not null default '[]',
  enviada_en     text not null default '',
  puesta_en      text not null default '',
  intentos       integer not null default 0,
  error          text not null default '',
  turno          text not null default '',
  no_antes_de    text not null default '',
  actualizado_en text not null
);
