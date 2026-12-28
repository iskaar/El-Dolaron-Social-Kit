# Operación y entregas de la tienda

Runbook objetivo del [plan](PLAN-REESTRUCTURACION.md). Los controles futuros deben implementarse en sus Issues; este documento no demuestra que ya existan ni autoriza comandos remotos. Se mantienen las restricciones de [AGENTS.md](../AGENTS.md) y [CLAUDE.md](../CLAUDE.md).

## Entornos y datos

| Entorno | Configuración versionada | Contrato que debe verificarse |
| --- | --- | --- |
| Local | app/wrangler.jsonc con ejecución local explícita | Datos sintéticos; `npm run db:local` arma schema + todas las migraciones. |
| Sandbox | app/wrangler.sandbox.jsonc | D1/R2 y sesiones aislados; datos mínimos/sanitizados; integraciones externas de prueba o desactivadas. Confirmar destino antes de refrescar. |
| Prestado | app/wrangler.prestado.jsonc | Dormida desde 8/10: escaner2 ya no se usa; D1/R2 conservados para una posible segunda sucursal. No desplegar sin completar la lista del encabezado del archivo. |
| Producción | app/wrangler.jsonc | Hosts, políticas, bindings y versión comprobados contra despliegue real; no inferirlos solo del archivo. |

No guardar secretos ni exportaciones de clientes en git. Para revisar configuración bastan nombres de bindings, destinos no sensibles, presencia del secreto y versión; nunca su valor. Una copia de sandbox no debe reutilizar sesiones/PINs/tokens OAuth de producción. Aplicar mínimos datos y retención explícita de cualquier exportación temporal.

## Checks por cambio

Desde la raíz, todo PR ejecuta `python tools/validate_assets.py`. Si cambia site/public o sus validadores, también `python tools/validate_site.py`. Un PR solo de Markdown verifica además enlaces locales y consistencia con los archivos reales; no necesita inventar pruebas de lógica que no cambió.

Para cambios ejecutables de app, desde app/ con Node 24 y dependencias del lockfile:

`npm test` y `npm run typecheck`.

En un checkout limpio, `npm ci` prepara dependencias. La CI existente ejecuta ambos validadores Python y ambos checks de app. No confundir esos checks con aprobación de negocio, compatibilidad física o validación de infraestructura.

| Cambio | Evidencia adicional necesaria |
| --- | --- |
| Stock, dinero, permisos o reintentos | Regresión del fallo; dos operaciones intercaladas, repetición y fallo parcial cuando aplique; integración D1 local/sandbox si el doble SQLite no representa la conducta relevante. |
| Esquema/provisionamiento | Base vacía (`npm run db:local` / pruebas) + actualización desde versión anterior, migración nueva con su instrucción de ejecución, claves foráneas activas, datos antes/después y compatibilidad del Worker anterior. |
| Wrangler, hosts, Access o assets | Dry run de cada configuración afectada y smoke HTTP: ruta pública permitida, API protegida, identidad/rol/host incorrecto denegados. Usar recursos de prueba; no debilitar Access para conseguir verde. |
| Caja, service worker o IndexedDB | Primera instalación, recarga offline, actualización con venta pendiente y reintento tras pérdida de respuesta; sin borrar datos del navegador. |
| Impresión, lector, efectivo o terminal | Prueba física del flujo afectado y calibraciones preservadas. Si falta dispositivo, registrarlo como pendiente; no declarar validado hardware con una captura. |
| IA / Mercado Libre / cron | Timeout, duplicado, desorden, error de proveedor y recuperación tras caída; no usar una venta real para probar. |

## Secuencia de entrega

1. Issue y PR describen cambio observable, riesgo, pruebas y alcance. Con CI verde, el agente mergea su propio PR; Isaac es el único revisor y el despliegue lo corre él. F0.3 hace exigibles en GitHub el PR y los checks (0 aprobaciones requeridas).
2. Antes de una entrega remota, confirmar autorización vigente para esa acción y destino. No volver a pedirla si ya existe. Documentar commit, versión actual, recursos destino, compatibilidad de datos y forma de recuperación.
3. Ensayar con datos sintéticos/sanitizados en sandbox. Para migraciones, probar avance y compatibilidad anterior; separar ampliación de esquema, transición de código y eliminación posterior cuando sea necesario. No ejecutar automáticamente todos los SQL históricos sobre una base viva.
4. Verificar respaldo/recuperación disponible y su alcance. Si hay cambio incompatible o pérdida de datos posible, resolver el plan antes de ejecutar. Programar la ventana fuera de cobro si el Issue identifica interrupción.
5. Aplicar únicamente los pasos autorizados; comprobar login, captura, lectura de stock, operación de prueba apropiada al entorno y jobs. La validación en producción debe evitar cobros o cambios de inventario reales no autorizados.
6. Observar errores, latencia y pendientes durante la ventana definida en el Issue. Registrar versión entregada, migraciones, pruebas y anomalías. Si aparece discrepancia de dinero/stock, detener ampliación del despliegue y activar recuperación del flujo afectado.

### Script de despliegue de la app

`npm run desplegar -- <sandbox|prod>` (en `app/`, Issue #1181) hace los pasos 2, 5 y 6 de la secuencia en un comando e imprime un renglón por paso; la salida completa queda en `app/.wrangler/desplegar/*.log`. No sustituye la autorización: en producción, una migración o un despliegue crítico necesitan la instrucción vigente de Isaac; el sandbox y lo no crítico siguen [app/AGENTS.md](../app/AGENTS.md). No corre solo.

| Paso | Qué hace | Cuándo se detiene |
| --- | --- | --- |
| Destino | Lee el commit y la rama. | Hay archivos sin confirmar; para `prod`, el commit no es el de `origin/main`. |
| Validación | Toma el CI de GitHub si está verde para ese commit exacto; si no, corre `npm test` y `npm run typecheck`. | Falla una prueba o el typecheck. |
| Migraciones | Aplica solo las pedidas con `--migracion NNN`, sin sus renglones de comentario. | El commit agrega migraciones que no se pidieron (las nombra); en `prod`, no se sabe de qué commit salió el despliegue anterior. |
| App | `wrangler deploy` con un mensaje `rama commit: asunto` y luego el humo HTTP: catálogo público 200, API del asistente 404 en el host público, host del equipo redirige a Access. | Falla el despliegue o el humo. No regresa la versión por su cuenta: imprime el comando de regreso. |
| Asistente | Con `--asistente` (solo `prod`), lo mismo para el Worker de WhatsApp. | Igual que App. |

Opciones: `--ensayo` hace todo menos migrar y desplegar (`wrangler deploy --dry-run`); `--migraciones-aplicadas` declara que las migraciones nuevas ya están en el D1 del destino; `--desde <commit>` da el commit del despliegue anterior cuando su mensaje no lo trae (los despliegues hechos con `npm run deploy` no lo traen); `--pruebas-locales` ignora el CI; `--sin-pruebas` solo existe para sandbox. `npm run desplegar -- --ayuda` las lista.

El script no sabe si una migración ya se aplicó (no hay tabla de registro): por eso nunca aplica una por su cuenta y exige que se le diga qué hacer con cada archivo nuevo. El orden sigue siendo sandbox primero y luego producción.

### El mismo script desde GitHub

`.github/workflows/deploy-app.yml` (Issue #1190) corre ese script en GitHub: Actions → «Deploy de la app» → «Run workflow». Solo se dispara a mano; no corre en push ni con horario. Usa el secreto `CLOUDFLARE_API_TOKEN` del repo y no necesita una máquina con Wrangler.

| Campo del botón | Equivale a |
| --- | --- |
| Destino | `sandbox` o `prod`. Para `prod`, el flujo debe lanzarse desde `main`. |
| Ensayo (marcado por omisión) | `--ensayo`. Hay que desmarcarlo para desplegar de verdad. |
| Migraciones | `--migracion`, separadas por comas. |
| Las migraciones nuevas ya están en el D1 | `--migraciones-aplicadas` |
| Commit del despliegue anterior | `--desde` |
| Desplegar también el asistente | `--asistente` |

El resultado sale en el resumen de la corrida, con los mismos renglones que en la máquina y el comando de regreso. El repo es público: el flujo no sube la bitácora completa y el script quita las direcciones de correo de lo que imprime. Las reglas no cambian por usar el botón: nadie lo dispara, tampoco un agente, sin la instrucción vigente de Isaac para ese destino y esas migraciones.

## Recuperación

Un [rollback de Worker](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) no restaura D1 ni R2. Por ello, la reversión preferida de código requiere esquema compatible; para datos, decidir reparación hacia adelante o restauración ensayada con conciliación de operaciones posteriores. Nunca prometer recuperar ventas recientes a partir de un respaldo anterior sin reconciliarlas.

Restauración de datos: [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) restaura la base a un minuto anterior (`npx wrangler d1 time-travel restore el-dolaron --timestamp=<ISO>`). Restaura en sitio: todo lo escrito después se pierde, así que antes se exportan las ventas posteriores para reconciliarlas. Solo Isaac la ejecuta, y nunca como ejercicio en producción. Las fotos en R2 no tienen esa red: no se borran objetos de R2 que alguna fila referencie.

### Copia semanal de la base (Issue #1275)

Hay dos copias independientes. Las dos llevan **datos de clientes**: no van a GitHub, a un runner ni a un artefacto, y la carpeta del Drive no se comparte.

| Copia | Quién la hace | Dónde queda | Cuántas |
| --- | --- | --- | --- |
| Cloudflare | El Worker (`app/src/respaldo.ts`): revisa a diario a las 04:00 de la tienda y exporta si la última tiene más de 6½ días | Almacén R2 `el-dolaron-respaldos`, `d1/el-dolaron-<fecha UTC>.sql` | 8 |
| Drive | `tools/respaldo_drive.py`, tarea semanal de Windows en la PC de gerencia | `G:\My Drive\Claude\El-Dolaron\respaldos\el-dolaron-d1-<fecha>.sql.gz` | 8 |

- Mientras dura el export, la base no atiende consultas (segundos con el tamaño actual).
- Si la copia de Cloudflare falla, gerencia recibe un aviso (push; sin dispositivo, correo), una sola vez hasta que salga una buena. Se reintenta cada día. El motivo queda en los logs del Worker («respaldo fallido»).
- Sin el almacén o sin los dos secretos, el log dice «respaldo no configurado» y no pasa nada más (así está el sandbox).
- La copia del Drive no la vigila el Worker: con `--aviso` abre una ventana si falla. Si la PC estuvo apagada, la tarea corre al encenderla.
- Límites: la subida a R2 de una pieza admite ~5 GiB y el código espera el export hasta ~10 minutos. Más allá falla y avisa.

**Configuración (una vez, la hace Isaac; en `app/`):**

1. `npx wrangler r2 bucket create el-dolaron-respaldos` — antes del primer despliegue: sin el almacén, `wrangler deploy` falla. No activarle dominio público ni `r2.dev`.
2. En Cloudflare, My Profile → API Tokens → Create Token → Custom token: permiso Account · D1 · Edit, solo la cuenta de la tienda. La API de export exige ese permiso, que alcanza **todas** las bases D1 de la cuenta: el token solo se guarda como secreto.
3. Después de desplegar: `npx wrangler secret put RESPALDO_TOKEN` (pegar el token) y `npx wrangler secret put RESPALDO_CUENTA` (pegar el Account ID que muestra `npx wrangler whoami`). La primera copia sale a las 04:00 siguientes.
4. Tarea semanal del Drive, en PowerShell, con el repo al día en `main` y `npm ci` hecho en `app/`:

```powershell
Register-ScheduledTask -TaskName 'El Dolaron respaldo al Drive' `
  -Action (New-ScheduledTaskAction -Execute (Get-Command python).Source -Argument '"C:\Users\isaac\Claude\Projects\El-Dolaron\tools\respaldo_drive.py" --aviso') `
  -Trigger (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At 8am) `
  -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable)
```

#### Restaurar desde una copia

Para un error reciente (menos de 30 días) usar Time Travel. La copia sirve cuando eso no alcanza. Se restaura en una base **nueva**, nunca encima de la de producción; lo escrito después de la copia se reconcilia a mano. Solo Isaac, en `app/`:

1. Traer la copia: la `.sql.gz` del Drive, o desde Cloudflare (el nombre se ve en el panel de R2): `npx wrangler r2 object get el-dolaron-respaldos/d1/<nombre>.sql --remote --file=copia.sql`.
2. Prepararla: `python ../tools/respaldo_drive.py --preparar copia.sql preparada.sql` (acepta `.sql.gz`). **Sin este paso la importación falla** con `no such table: main.pedidos`: el export trae filas antes de crear tablas a las que apuntan.
3. `npx wrangler d1 create el-dolaron-restaurada` y `npx wrangler d1 execute el-dolaron-restaurada --remote --file=preparada.sql`.
4. Comparar conteos de `productos`, `ventas`, `venta_lineas`, `clientes`, `dolarones_movimientos` y `existencia_tienda` contra lo esperado.
5. En `app/wrangler.jsonc`, poner el nombre y el `database_id` nuevos (y el mismo id en `RESPALDO_D1_ID`), PR y despliegue.
6. Borrar `copia.sql` y `preparada.sql`.

Para ensayar sin tocar nada remoto, en el paso 3 usar `npx wrangler d1 execute DB --local --persist-to <carpeta vacía> --file=preparada.sql`. D1 no importa sentencias de más de 100 KB: si una fila las rebasa, el script de Drive lo avisa; esa copia se abre con `sqlite3` y la fila se carga aparte.

## Medición y capacidad

Escala actual: una tienda, dos cajas, una cuenta dueño. No se mide por medir: se mide cuando hay un síntoma (caja lenta, errores, pendientes que no bajan) o antes de una segunda tienda, empezando con los logs y métricas de Cloudflare que ya existen, sin comprar observabilidad. En logs, nunca payloads de clientes, fotos, PINs ni tokens.

Integridad sí es objetivo permanente: cero cobros o abonos duplicados, stock negativo o acceso cruzado. Cualquier caso abre un Issue prioritario con la medición, el flujo causante y la opción mínima. Los umbrales del [diseño objetivo](ARQUITECTURA-OBJETIVO.md) activan evaluación; no activan servicios automáticamente.

## Continuidad entre agentes y límite de sesión

GitHub conserva el estado. Antes de agotar tiempo/contexto/presupuesto, terminar una unidad verificable o dejar borrador de PR con cambios revisables. Registrar archivo y punto de continuación, commit base, pruebas ejecutadas, resultados, pendiente y riesgos. No empezar una migración o despliegue sin margen para observar y cerrar; no informar una cantidad exacta de tokens si la herramienta no la proporciona.

Usar en el Issue o PR:

```text
Estado: listo para revisión | bloqueado
Hecho: ...
Validación: comando, resultado y entorno; lo no probado queda explícito
Pendiente: siguiente paso concreto, riesgo y decisión requerida si existe
```

Un plan, mock, dry run o suite local no acredita despliegue ni corrección en producción.
