# Contrato de agentes

Este archivo es la instrucción común para cualquier agente que trabaje en el repositorio.

## Fuente de verdad

- GitHub Issues describen el trabajo.
- Pull requests contienen el cambio y su revisión.
- `main` debe permanecer publicable.
- Los archivos existentes pertenecen al proyecto: no los reemplaces masivamente ni cambies formatos sin una razón visible en el Issue.

## Flujo obligatorio

1. Lee `README.md`, este archivo y el archivo que vas a modificar.
2. Reclama el Issue con un comentario y crea `agent/<nombre>/<issue>-<slug>`.
3. Haz el cambio mínimo que cumpla los criterios de aceptación.
4. Ejecuta `python tools/validate_assets.py`.
5. Abre un PR con el Issue enlazado.

## Reglas de contenido

- Conserva acentos, nombre y colores de la marca.
- No conviertas plantillas con corchetes en afirmaciones publicables sin datos confirmados.
- Si agregas, quitas o renombras un asset, actualiza `05-Guia-y-textos/Inventario-de-archivos.json` y revisa `EMPIEZA-AQUI.html`.
- No agregues dependencias, servicios, automatizaciones de publicación ni credenciales para resolver un cambio de este kit.
  Excepción autorizada por Isaac el 25/10/2026 (Issue #531): el sitio se publica solo desde `deploy-sitio.yml` con el secreto `CLOUDFLARE_API_TOKEN`, (que también regenera la pila de la portada cada semana). No ampliarlo sin nueva autorización.
  Excepción autorizada por Isaac el 18/12/2026 (Issue #1190): la app (`app/`, y el asistente de `whatsapp/` si se pide) se puede desplegar desde `deploy-app.yml`, solo a mano con el botón «Run workflow» y con el mismo secreto; no corre en push ni con horario, y llama a `app/desplegar.mjs`. El botón no cambia quién autoriza: en producción, cada migración y cada despliegue crítico necesitan la instrucción de Isaac; el sandbox y los despliegues no críticos siguen `app/AGENTS.md` («Criticidad de un despliegue de producción», Issue #1295). No ampliarlo sin nueva autorización.
  Excepción autorizada por Isaac el 27/12/2026 (Issue #1275): copia semanal de la base de datos. El Worker la exporta con la API de D1 (secreto `RESPALDO_TOKEN`) a un almacén R2 aparte que ninguna ruta HTTP lee, guarda las últimas ocho y avisa a gerencia si falla; además, `tools/respaldo_drive.py` corre cada semana en la PC de Isaac, con su sesión, y deja otra copia en su Drive. No ampliarlo sin nueva autorización.
  Excepción autorizada por Isaac el 11/12/2026: el bot de grupos de WhatsApp (`whatsapp-grupos/`) publica piezas del catálogo en grupos de WhatsApp desde la VM, con una sesión vinculada y una librería no oficial (Baileys). Corre con systemd y está deshabilitado hasta vincular un número dedicado. Solo envía; no guarda ni responde mensajes. No ampliarlo sin nueva autorización.
  Excepción autorizada por Isaac el 25/12/2026 (Issue #1222): la vista 3D de `/plano` usa three.js 0.185.1 (MIT), copiada en `app/public/vendor/` sin CDN ni paquete de npm; solo la carga esa pantalla, al pedir la vista 3D. No ampliarlo sin nueva autorización.
  Excepción autorizada por Isaac el 30/12/2026 (Issue #1318): eldolaron.com carga el script de Mercado Pago (`https://sdk.mercadopago.com/js/v2`) solo al abrir el formulario de tarjeta. No ampliarlo sin nueva autorización.

## Dónde van los archivos

- **Código, sitio, kit de marca y documentación técnica:** este repositorio. No lo clones ni lo edites dentro de Google Drive; la sincronización puede dañar git.
- **Todo lo demás** (videos, crudos, campañas, investigación, informes, Excel y material de apoyo): Google Drive, `G:\My Drive\Claude\El-Dolaron\`. Su `LEEME.txt` explica cada carpeta. Los entregables nuevos van ahí, no en Documentos, Descargas ni el repositorio.
- Si `G:` no está montada, detente y avisa a Isaac; no recrees esas carpetas en `C:`.
- El repositorio es público: no copies aquí documentos privados de Drive. Las contraseñas y llaves tampoco van a Drive.

## Entrega del agente

El comentario final del Issue o PR debe incluir:

```text
Estado: listo para revisión | bloqueado
Hecho: ...
Validación: ...
Pendiente: ...
```

Si otro agente debe continuar, deja el contexto en el Issue o PR; no dependas de memoria privada ni de mensajes fuera de GitHub.

## Aplicación de tienda y evolución

Para cambios en `app/`, scripts que operan la tienda o su infraestructura, lee también [app/AGENTS.md](app/AGENTS.md). El [plan de reestructuración](docs/PLAN-REESTRUCTURACION.md) ordena el trabajo futuro; sus fases no autorizan despliegues ni servicios nuevos. El estado y las decisiones se registran en Issues y PRs.
