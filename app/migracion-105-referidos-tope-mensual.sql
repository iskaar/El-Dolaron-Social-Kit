-- Referidos para todos los socios (#1145): el tope de 10 personas por codigo pasa de «en total» a «por mes».
-- Cambia el trigger referidos_tope (migracion 055) por referidos_tope_mes; no toca filas, socios ni lotes.
-- El mes es el de la tienda (UTC-6, sin horario de verano), el mismo de MISMO_MES en app/src/referidos.ts.
-- Isaac ejecuta ANTES del deploy, primero en sandbox y luego en produccion (sin comentarios al final de linea).
-- Con el codigo anterior no rompe nada: ese codigo sigue negando el alta 11 en total antes de llegar al trigger.
-- PowerShell, desde app/ (sandbox):
-- Get-Content migracion-105-referidos-tope-mensual.sql | Where-Object { $_ -notmatch '^\s*--' } | Set-Content -Encoding ascii "$env:TEMP\mig.sql"; npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file "$env:TEMP\mig.sql"
-- PowerShell, desde app/ (produccion):
-- Get-Content migracion-105-referidos-tope-mensual.sql | Where-Object { $_ -notmatch '^\s*--' } | Set-Content -Encoding ascii "$env:TEMP\mig.sql"; npx wrangler d1 execute el-dolaron --remote --file "$env:TEMP\mig.sql"
-- Re-ejecutable (if exists / if not exists).

drop trigger if exists referidos_tope;

-- Si dos altas se pelean el ultimo lugar del mes, la segunda aborta su batch completo (socio, lote y movimiento).
create trigger if not exists referidos_tope_mes
before insert on referidos
when (select count(*) from referidos where referente_id = new.referente_id
  and strftime('%Y-%m', creado_en, '-6 hours') = strftime('%Y-%m', new.creado_en, '-6 hours')) >= 10
begin
  select raise(abort, 'tope de referidos');
end;
