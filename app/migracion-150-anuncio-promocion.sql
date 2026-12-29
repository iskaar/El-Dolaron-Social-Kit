-- El anuncio de una promoción que gerencia escribe en /cm (Issue #777): de aquí salen el aviso del sitio y el del portal. Aditiva: una tabla nueva, vacía.
-- Es solo el texto que ve el cliente: ninguna regla de precio, descuento, cupón, apartado o Dolarones lee esta tabla.
-- desde / hasta: días de la tienda AAAA-MM-DD, los dos incluidos. enlace: '' (ninguno), 'catalogo' o una clave de public/categorias.js.
-- version sube con cada cambio (dos pantallas abiertas no se pisan). Quitarlo no borra la fila: retirado_por y retirado_en dicen quién y cuándo.
--
-- Isaac la ejecuta UNA vez ANTES del deploy, primero en sandbox y luego en producción:
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-150-anuncio-promocion.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-150-anuncio-promocion.sql
create table if not exists anuncios_promocion (
  id text primary key,
  titulo text not null,
  oferta text not null,
  condiciones text not null,
  desde text not null,
  hasta text not null,
  enlace text not null default '',
  version integer not null default 1,
  creado_por text not null,
  creado_en text not null,
  actualizado_por text not null,
  actualizado_en text not null,
  retirado_por text,
  retirado_en text,
  check (desde <= hasta)
);
