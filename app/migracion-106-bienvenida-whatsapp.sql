-- Bienvenida automatica por WhatsApp al dar de alta un socio en caja (#1150).
-- Una fila por socio que acepto recibirla: la tienda del alta (decide el grupo), quien lo registro, cuando acepto y el estado del envio.
-- Nunca el telefono (vive en clientes) ni el texto del mensaje. Aditiva: no toca filas existentes.
-- estado: pendiente | enviando | enviada | fallida | simulada (sandbox sin token). error: solo el codigo de error de Meta.
-- Isaac ejecuta ANTES del deploy, primero en sandbox y luego en produccion (sin comentarios al final de linea).
-- Sin esta tabla el alta sigue igual y la bienvenida automatica no se ofrece.
-- PowerShell, desde app/ (sandbox):
-- Get-Content migracion-106-bienvenida-whatsapp.sql | Where-Object { $_ -notmatch '^\s*--' } | Set-Content -Encoding ascii "$env:TEMP\mig.sql"; npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --file "$env:TEMP\mig.sql"
-- PowerShell, desde app/ (produccion):
-- Get-Content migracion-106-bienvenida-whatsapp.sql | Where-Object { $_ -notmatch '^\s*--' } | Set-Content -Encoding ascii "$env:TEMP\mig.sql"; npx wrangler d1 execute el-dolaron --remote --file "$env:TEMP\mig.sql"
-- Re-ejecutable (if not exists).

create table if not exists bienvenidas_whatsapp (
  cliente_id text primary key references clientes(id),
  tienda text not null,
  autor text not null,
  acepta_en text not null,
  estado text not null default 'pendiente',
  intentos integer not null default 0,
  mensaje_id text,
  error text,
  actualizado_en text not null
);
