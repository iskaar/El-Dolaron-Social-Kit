-- Verificacion automatica con Banxico de los pagos reportados por WhatsApp (#1154, parte 2). Aditiva; solo agrega columnas a pagos_reportados.
-- cep_estado: no_aplica (se revisa a mano, como siempre) | pendiente (en cola para consultar el CEP) | banxico_ok | no_encontrada | no_coincide.
-- Solo entra en 'pendiente' un reporte del asistente de WhatsApp con clave, banco y monto leidos, y solo si CEP_REPORTES = 'si'.
-- cep_intentos = consultas a Banxico ya hechas (maximo 3: al minuto, 5 minutos despues y 30 minutos despues con un dia menos); cep_ultimo_intento = cuando fue la ultima.
-- Con banxico_ok la app registra el abono sola (pedidos.ts abonoVerificado) y el reporte queda aceptado; si no puede, o Banxico no lo confirma, el reporte sigue pendiente para la tienda.
-- Isaac ejecuta ANTES del deploy, primero en sandbox y luego en produccion (sin comentarios al final de linea):
-- npx wrangler d1 execute el-dolaron-sandbox --remote --config wrangler.sandbox.jsonc --command "$(grep -v '^\s*--' migracion-108-cep-pagos-reportados.sql | tr '\n' ' ')"
-- npx wrangler d1 execute el-dolaron --remote --command "$(grep -v '^\s*--' migracion-108-cep-pagos-reportados.sql | tr '\n' ' ')"
alter table pagos_reportados add column cep_estado text not null default 'no_aplica' check (cep_estado in ('no_aplica', 'pendiente', 'banxico_ok', 'no_encontrada', 'no_coincide'));
alter table pagos_reportados add column cep_intentos integer not null default 0 check (cep_intentos between 0 and 3);
alter table pagos_reportados add column cep_ultimo_intento text;
