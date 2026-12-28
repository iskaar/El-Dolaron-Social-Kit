-- Issue #1256 (DIN-02): desde cuándo un retiro de caja se recoge y se firma como un corte.
-- Sin esta fila ningún retiro aparece como pendiente. Con ella solo cuentan los registrados de aquí en adelante:
-- los anteriores ya se manejaron y no deben aparecer de golpe en /dinero.
-- Correr ANTES del deploy (primero sandbox, después prod solo con instrucción de Isaac):
--   npm run desplegar -- <destino> --migracion 140
-- o a mano: npx wrangler d1 execute el-dolaron --remote --file=migracion-140-retiros-custodia.sql
-- Volver a correrla es inofensivo y NO mueve la fecha.

insert into config (clave, valor) values ('retiros_custodia_desde', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  on conflict (clave) do nothing;
