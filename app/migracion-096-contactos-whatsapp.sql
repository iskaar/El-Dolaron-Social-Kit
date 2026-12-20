-- Registro de contactos de WhatsApp (Issue #1045, PR B). Un renglón por persona que escribió al número de El Dolarón:
-- teléfono (10 dígitos normalizados) o BSUID, primer y último mensaje, tienda elegida, anuncio de origen, si tocó «Unirme al grupo»
-- y si pidió hablar con una persona. NO guarda texto de mensajes, nombre de perfil ni ctwa_clid.
-- `contactos_wa_grupo` («en el grupo», carga manual de gerencia) y `token_grupo` (clic por persona) quedan reservados:
-- nada los escribe todavía, pero así no hace falta otra migración. Conservación: 12 meses desde `ultimo_mensaje` (cron diario).
-- `no_registrar = 1`: la persona pidió no ser registrada; solo se conserva el teléfono y el servidor ya no lo actualiza.
--
-- Aditiva (`if not exists`): se puede repetir sin daño. Isaac la ejecuta UNA vez, ANTES del deploy (sandbox primero, luego producción):
--   npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file=migracion-096-contactos-whatsapp.sql
--   npx wrangler d1 execute el-dolaron --remote --file=migracion-096-contactos-whatsapp.sql
-- Sin la migración, POST /api/asistente/contacto falla (503); el asistente sigue contestando, solo que no registra a nadie.

create table if not exists contactos_wa (
  id                integer primary key autoincrement,
  telefono          text not null default '',   -- 10 dígitos normalizados; '' si Meta no lo dio (solo BSUID)
  bsuid             text not null default '',   -- user_id de Meta; '' si no llegó
  primer_mensaje    text not null,              -- ISO UTC, hora del mensaje de Meta
  ultimo_mensaje    text not null,
  tienda            text not null default '' check (tienda in ('', 'soledad', 'romero', 'salk')),
  anuncio_id        text not null default '',   -- source_id del referral del PRIMER contacto (solo dígitos)
  anuncio_tipo      text not null default '' check (anuncio_tipo in ('', 'ad', 'post')),
  clic_grupo_en     text not null default '',   -- ISO del último toque en «Unirme al grupo»
  clic_grupo_tienda text not null default '' check (clic_grupo_tienda in ('', 'soledad', 'romero', 'salk')),
  escalo_en         text not null default '',   -- ISO del último aviso al equipo
  no_registrar      integer not null default 0 check (no_registrar in (0, 1)),
  token_grupo       text not null default '',   -- reservado (enlace por persona); vacío hasta que gerencia lo apruebe
  check (telefono <> '' or bsuid <> '')
);
create unique index if not exists contactos_wa_telefono on contactos_wa (telefono) where telefono <> '';
create unique index if not exists contactos_wa_bsuid on contactos_wa (bsuid) where bsuid <> '';
create unique index if not exists contactos_wa_token on contactos_wa (token_grupo) where token_grupo <> '';
create index if not exists contactos_wa_ultimo on contactos_wa (ultimo_mensaje);

create table if not exists contactos_wa_grupo (
  contacto_id   integer not null references contactos_wa(id),
  tienda        text not null check (tienda in ('soledad', 'romero', 'salk')),
  verificado_en text not null,                  -- fecha de la carga de la lista que lo incluyó
  salio_en      text not null default '',       -- fecha de la primera carga posterior donde ya no aparece
  primary key (contacto_id, tienda)
);
