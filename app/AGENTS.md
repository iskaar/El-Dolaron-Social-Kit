# Guardrails de la aplicación de tienda

Complementa [AGENTS.md raíz](../AGENTS.md). Aplica a app/ y, por referencia desde el contrato raíz, a scripts y configuración que operan la tienda. No cambia las reglas del kit de marca.

## Antes de cambiar

1. Leer README, contrato raíz, Issue y archivos afectados completos; consultar [plan](../docs/PLAN-REESTRUCTURACION.md), [arquitectura objetivo](../docs/ARQUITECTURA-OBJETIVO.md) y [operación](../docs/OPERACION-Y-ENTREGAS.md) para la unidad en curso.
2. Leer el contrato funcional del flujo: [escáner](../docs/CONTRATO-ESCANER.md), [portal](../docs/CONTRATO-PORTAL.md) o documento enlazado por su Issue. Conservar las decisiones y calibraciones de [arquitectura del escáner](../docs/ARQUITECTURA-ESCANER.md).
3. Revisar git status y rama base sin pisar cambios ajenos. Si hay trabajo concurrente, coordinar en el Issue. Reclamar Issue y usar agent/<nombre>/<issue>-<slug>.
4. Buscar todas las rutas y consumidores: frontend, tests, fixtures, SQL, bindings, exports y docs. Escribir ese alcance en el Issue/PR; no crear capas para consumidores hipotéticos.

Las instrucciones explícitas vigentes del usuario prevalecen. El plan describe un destino: no sustituye contratos confirmados ni demuestra que una fase esté implementada. Resolver contradicciones materiales en el Issue antes de cambiar comportamiento; actualizar documentos en el mismo PR cuando se apruebe una nueva regla.

## Límites obligatorios

- Mantener centavos MXN enteros, redondeo y fecha de tienda existentes. El servidor autoriza precio, descuento y rol.
- D1 es el maestro de inventario. No reescribir stock desde una prelectura, reintento de foto o snapshot de proveedor. Fusión, código, último dueño y venta deben conservar invariantes bajo concurrencia.
- No asumir que batch protege lecturas anteriores o que cero filas modificadas aborta una transacción. Probar precondiciones y efectos conjuntos contra el comportamiento real necesario.
- Preservar UUID/pedidoHash y el resultado de reintentos. Ante efectos externos, persistir intención/estado y permitir recuperación; no mantener una transacción abierta mientras se espera HTTP.
- Denegar acceso por defecto; verificar host, identidad, rol y alcance en servidor. Mantener separados usuarios, terminales, portal público y entornos.
- No leer, mostrar ni confirmar .dev.vars, .env*, credenciales o exportaciones privadas. No copiar sesiones, PINs o tokens de producción al sandbox.
- Mantener rutas, respuestas API, almacenamiento de navegador y ventas pendientes compatibles. No borrar IndexedDB/caché para ocultar una falla. Respetar instalación/actualización del service worker y uso sin red.
- Migraciones: archivo nuevo `app/migracion-NNN-*.sql`, aditivo, con la instrucción de ejecución en su encabezado; se corre primero en sandbox (el agente puede hacerlo solo) y luego en prod (solo con instrucción de Isaac), siempre ANTES del deploy. `npm run desplegar -- <destino> --migracion NNN` hace migración, deploy y humo en ese orden ([operación](../docs/OPERACION-Y-ENTREGAS.md)); no cambia quién lo autoriza. No hay tabla de registro. No editar SQL ya ejecutado ni renumerar. Las pruebas (`src/prueba-d1.ts`) y `npm run db:local` aplican schema + todas las migraciones: una base vacía debe quedar completa.
- Conservar manejo de errores, validación, accesibilidad y calibración de hardware al mover código. Reutilizar venta.js y módulos existentes.
- Quien cambie un flujo, botón o mensaje de la caja actualiza `app/public/ayuda-contenido.js` (guía «¿Cómo se hace?») en el mismo PR; `src/ayuda.test.ts` falla si un texto citado ya no existe en su pantalla.
- Un PR por arreglo o extracción coherente. No añadir dependencias, servicios, automatización de publicación ni credenciales para implementar este plan; una propuesta de capacidad no es autorización.

## Validación y decisiones

Ejecutar siempre python tools/validate_assets.py desde raíz. Para código/configuración de app, ejecutar npm test y npm run typecheck desde app/; añadir la evidencia específica de la tabla del runbook. Una regresión significativa necesita prueba del fallo; no basta probar el nuevo helper aislado. No debilitar assertions, permisos o fixtures para conseguir verde. El doble SQLite no sustituye toda la semántica de D1.

Resolver decisiones rutinarias dentro del Issue sin pedir aprobación repetida. Escalar cuando falte una decisión de negocio, se contradiga un contrato, se requiera infraestructura/costo fuera del alcance o haya una operación remota sin autorización vigente. Preparar primero diagnóstico y propuesta revisables; explicar la regla concreta que exige la decisión. No migrar en producción, publicar ahí un despliegue crítico, cambiar Access ni hacer force push sin instrucción explícita vigente de Isaac; el sandbox y los despliegues no críticos siguen «Qué hace el agente sin preguntar».

Si se acerca el límite de sesión, cerrar la unidad y dejar continuidad en GitHub siguiendo el runbook. Informar por separado lo implementado, lo probado y lo pendiente. Abrir PR enlazado al Issue; con CI verde el agente lo mergea (Isaac es el único revisor), salvo lo que la tabla de «Qué hace el agente sin preguntar» reserva a Isaac, y deja a Isaac las migraciones y los despliegues críticos de producción. main queda publicable. No marcar realizado un paso del plan porque solo se escribió documentación.

## Qué hace el agente sin preguntar

Aprobado por Isaac el 20/12/2026 (Issue #1195). La criticidad de los despliegues, el 28/12/2026 (Issue #1295).

| El agente lo hace solo | Siempre necesita a Isaac |
| --- | --- |
| Mergear con CI verde | Migraciones de producción y despliegues críticos |
| Desplegar y migrar en sandbox, siempre | Cloudflare Access y secretos |
| Lecturas de producción (lista de despliegues, lecturas de D1) | Reglas de dinero, precios, permisos o bonos |
| Actualizar PRs con `main` y resolver conflictos | Lo que ve el cliente: anuncios, publicaciones, plantillas de WhatsApp, texto legal |
| Cerrar PRs sin movimiento en 30 días, con nota y rama conservada | Gasto: presupuesto de anuncios, generaciones de pago |
| Desplegar en producción lo no crítico (ver «Criticidad») | |

**Manda la columna derecha.** Un PR que toca reglas de dinero, precios, permisos o bonos, lo que ve el cliente o secretos no lo mergea el agente aunque el CI esté verde: lo deja listo, en sandbox si aplica, y espera a Isaac. Lo mismo si hay duda de en qué columna cae.

- Antes de mergear, actualizar el PR con `main` y esperar su CI.
- Las lecturas de producción son solo lectura (nada de `INSERT`, `UPDATE` ni `DELETE`) y lo leído no se copia a Issues, PRs ni commits: el repo es público.
- El sandbox no recibe sesiones, PINs, tokens ni datos de clientes de producción.

### Criticidad de un despliegue de producción

Aprobado por Isaac el 28/12/2026 (Issue #1295): no puede probar cada cambio y pide publicar más rápido.

- **Sandbox:** siempre permitido, con sus migraciones. Después de cada merge a `main` que toque `app/`, el agente deja el sandbox al día y revisa ahí el cambio. No espera a que Isaac lo pruebe.
- **Producción:** antes de publicar, el agente califica todo lo que hay entre el commit desplegado y el que va a publicar, y anota la calificación con su motivo en el Issue de la actualización.

Es **crítico**, y sigue el camino de siempre (instrucción de Isaac para ese despliegue), si incluye cualquiera de estos:

1. Una migración o cualquier otra escritura a la base de datos de producción.
2. Vender y cobrar: caja, venta, corte, devoluciones, apartados y pedidos, pagos, cupones, Dolarones, precios y descuentos.
3. Existencias: captura, inventario, fusión, traspasos, bultos y lo que Mercado Libre publica o descuenta.
4. Nómina, bonos y comisiones.
5. Quién entra y qué puede hacer: identidad, roles, PIN, Access, secretos, bindings y configuración de Wrangler.
6. Uso sin red: service worker, almacenamiento del navegador y ventas pendientes.
7. Algo que al publicarse empieza a mandar mensajes al cliente, a gastar o a escribir en un servicio externo.
8. Lo que la columna derecha reserva a Isaac.

Lo demás es **no crítico** (reportes y pantallas de consulta, ayuda, textos internos, arreglos de presentación, herramientas que no mueven dinero ni existencias) y el agente lo publica solo con estas condiciones: CI verde en ese commit; el mismo commit ya publicado y revisado en sandbox; `npm run desplegar -- prod` sin migraciones; humo en verde; y en el Issue quedan el commit, la versión anterior y el comando de regreso. Si el humo falla, regresa a la versión anterior y avisa.

**Ante la duda, crítico.** Un despliegue lleva todo lo que hay en `main`: si un solo cambio del conjunto es crítico, el despliegue completo lo es. La calificación no cambia quién fusiona ni el resto de la columna derecha.
