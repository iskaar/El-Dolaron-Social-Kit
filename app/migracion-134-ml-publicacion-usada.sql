-- #1266: saber si cada publicación de Mercado Libre salió como «Usado» (grado B, #561) o como «nuevo».
-- La «nuevo» de una pieza que pasa a grado B se pausa sola.
-- Correr ANTES del deploy, primero en sandbox y luego en prod (solo con instrucción de Isaac):
--   npm run desplegar -- <destino> --migracion 134
alter table ml_publicaciones add column usada integer not null default 0;

-- Antes del 27/12/2026 (UTC, cuando salió #561) todo se publicaba como nuevo. Después, la publicación de una pieza
-- que hoy es grado B salió como «Usado» desde su formulario: sin esto se pausaría una publicación correcta.
update ml_publicaciones set usada = 1
where ml_item_id is not null and publicado_en >= '2026-12-27T03:00:00'
  and producto_id in (select id from productos where estado_fisico = 'danado');
