# WhatsApp — callback de El Dolarón

Callback público: **https://whatsapp.eldolaron.com/webhook**. Worker `el-dolaron-whatsapp`, cuenta `3722419129a69768442e7dd737102387`. Está aislado de caja, inventario y portal; no tiene bindings de esos datos.

## Meta Developers

1. En WhatsApp → Configuration → Webhook, ingresar la URL anterior y el valor de `WHATSAPP_VERIFY_TOKEN` entregado al propietario fuera de git. Pulsar **Verify and save**.
2. En Cloudflare → Workers & Pages → `el-dolaron-whatsapp` → Settings → Variables and Secrets, agregar **META_APP_SECRET** como secreto cifrado. Su valor es el App Secret de la misma aplicación Meta (App settings → Basic); no es el access token ni el verify token. No enviarlo por chat ni guardarlo en git.
3. Suscribir el campo **messages** en Meta (y **smb_message_echoes** cuando el número esté en coexistencia con la app WhatsApp Business, Issue #507: los mensajes que el equipo manda desde la app pausan al asistente en ese chat) y enviar un mensaje de prueba. La suscripción de la aplicación al WhatsApp Business Account también debe estar activa en Meta.

### Alta de coexistencia (Issue #507)

`WHATSAPP_PHONE_NUMBER_ID` acepta varios IDs separados por coma; el Worker contesta desde el número que recibió el mensaje y solo si está en la lista (el primero es el de siempre).

1. App Dashboard → Facebook Login for Business: crear una configuración con la plantilla «WhatsApp Embedded Signup»; en Settings activar «Login with the JavaScript SDK» y poner `https://whatsapp.eldolaron.com` en Allowed domains y Valid OAuth redirect URIs.
2. Poner el ID de la configuración en `vars.ALTA_CONFIG_ID` de `wrangler.jsonc` y desplegar. Sin esa variable `/alta` responde 404.
3. Fuera de horario, con el teléfono del 444 y WhatsApp Business ≥ 2.24.17: abrir `https://whatsapp.eldolaron.com/alta`, escoger el portafolio 171469850461227 y «conectar la cuenta existente de la app». La página muestra la cuenta nueva y el ID del número; el Worker ya suscribió la app a esa cuenta.
4. Business Settings → usuarios del sistema: dar al usuario del token del Worker control sobre la cuenta nueva. Suscribir `smb_message_echoes` y `account_update`.
5. Añadir el ID del 444 a `WHATSAPP_PHONE_NUMBER_ID`, quitar `ALTA_CONFIG_ID` y desplegar.

No se sincronizan contactos ni historial: el asistente no los usa, y la sincronización solo se puede pedir en las 24 h siguientes al alta. Al conectar se desvinculan los dispositivos enlazados; WhatsApp para Windows deja de funcionar con ese número, WhatsApp Web sí se puede volver a vincular.

La verificación GET funciona con `WHATSAPP_VERIFY_TOKEN`. POST exige la firma `x-hub-signature-256`, comprobada con `META_APP_SECRET`. Sin App Secret responde 503; no acepta ni confirma mensajes sin autenticar.

## Alcance y retención

Guarda cada evento firmado en el namespace KV privado `el-dolaron-whatsapp-events` durante **7 días** antes de responder 200. Ese mismo KV guarda lo que usa el asistente (`historial:`, `pausado:`, `respondido:`, `cuota:`, `rafaga:`, todo con vencimiento) y lo que contesta (`saliente:`); la app lo lee en `/mensajes` (detrás de Cloudflare Access). No publica números ni mensajes en logs y no tiene API pública para leerlos. Reintentos pueden dejar copias. Las conversaciones no están en D1 y, pasados 7 días, no existen.

Desde #285/#499 **sí contesta**: FAQ fijo (`respuestas.mjs`), modelo con herramientas (`asistente.mjs`), límites (`limites.mjs`) y pausa de 30 minutos cuando escala a una persona. Qué hace con cada mensaje: texto → FAQ o modelo; imagen, audio, video, documento, ubicación o contacto → una invitación a escribir; reacciones y stickers → nada. El texto prellenado de los anuncios de Clic a WhatsApp debe empezar con «Hola»: así el saludo da la bienvenida con las 3 tiendas (#1025). Una pregunta concreta, venga o no de un anuncio, se contesta sin bienvenida (FAQ o modelo). Si el primer mensaje trae `referral`, el log solo anota `whatsapp_anuncio` para contarlos, sin datos del anuncio.

Aviso al equipo (#1029): cuando el asistente escala (pausa de 30 minutos) o llega una imagen que no puede leer, el Worker llama una vez por pausa a `POST /api/asistente/aviso` de la app (mismo service binding `TIENDA` y `ASISTENTE_TOKEN`; marca KV `avisado:<número>` de 30 minutos). La app manda un push a todo dispositivo con notificaciones activas (gerencia abre `/mensajes`, el equipo `/avisos`) o, sin dispositivos, un correo a gerencia. El aviso lleva solo un texto fijo: nunca el teléfono ni lo que escribió el cliente. Si falla o tarda, la respuesta al cliente ya salió. Primero se despliega la app y luego este Worker.

Las tres sucursales (dirección, horario, mapa, grupo) viven en `sucursales.mjs`, copiadas de `site/public/enlaces.js`. `sucursales.test.mjs` falla si el sitio cambia y el bot no. Si cambia una sucursal, un horario o un grupo: edita el sitio, `sucursales.mjs` y despliega este Worker. Cada tienda tiene un solo grupo (Soledad: `eldolaron.com/general`); el asistente no ofrece el de ropa (#1028).

Límite de cuerpo: 1 MiB, comprobado también durante lectura de streams. Solo sirve el host indicado y `/webhook` con GET/POST. No desactivar Cloudflare Access en los hosts de empleados.

## Resumen anónimo (#1030)

Las conversaciones se borran a los 7 días; para saber qué pregunta la gente sin guardar a nadie, cada mensaje atendido deja un conteo anónimo. El Worker lo manda por el mismo `TIENDA` y `ASISTENTE_TOKEN` a `POST /api/asistente/resumen` y la app lo escribe en el dataset de Analytics Engine que ya existe (`el_dolaron_eventos`, binding `EVENTOS` de la app; el sandbox usa `el_dolaron_eventos_sandbox`). Este Worker no gana bindings, secretos ni servicios.

Cada punto: `blob1` = `whatsapp_resumen`; `blob2` tipo (`text`, `image`, `audio`, `video`, `document`, `location`, `contacts`); `blob3` cómo se resolvió (`fija:<clave>` con `promo`, `apartado`, `envio`, `sucursal:<soledad|romero|salk>`, `grupos`, `ubicacion` (también cuando nombran dos tiendas), `horario`, `telefono`, `saludo`; o `modelo`, `respaldo`, `sin_cuota`, `fin_conversacion`, `imagen`, `solo_texto`); `blob4` primer mensaje del historial (`1`/`0`); `blob5` llegó de un anuncio, es decir, traía `referral` (`1`/`0`); `blob6` se escaló (`1`/`0`); `blob7` herramienta (`buscar_productos`, `horario_y_ubicacion`, `ambas` o vacío); `double1` = 1; la hora la pone Analytics Engine. **Nunca** teléfono, nombre, texto, ni id de mensaje o de conversación, ni hash de ninguno: la app rechaza (400) cualquier campo o valor fuera de las listas de `app/public/resumen-whatsapp.js`. «Primer mensaje» y «anuncio» se cuentan por mensaje, no por persona. Si el registro falla, el cliente recibe su respuesta igual. La clave de una respuesta fija la da `respuestaFijaConClave` en `respuestas.mjs` (cada entrada del FAQ lleva su `clave`); `resumen.test.mjs` comprueba que toda respuesta fija trae una clave de la lista cerrada.

Consulta (SQL API de Analytics Engine, como en `docs/UX-COMPRA.md` §6; token con permiso Account Analytics: Read, que crea Isaac; la hora de `timestamp` es UTC):

```sql
-- Mensajes por día, cómo se resolvieron, origen (anuncio) y escalación, últimos 30 días
SELECT toDate(timestamp) AS dia, blob3 AS resolucion, blob5 AS anuncio, blob6 AS escalo, count() AS mensajes
FROM el_dolaron_eventos
WHERE blob1 = 'whatsapp_resumen' AND timestamp > NOW() - INTERVAL '30' DAY
GROUP BY dia, resolucion, anuncio, escalo
ORDER BY dia DESC, mensajes DESC

-- Qué mandan (tipo) y cuántos de cada origen son el primer mensaje
SELECT blob2 AS tipo, blob5 AS anuncio, blob4 AS primero, count() AS mensajes
FROM el_dolaron_eventos
WHERE blob1 = 'whatsapp_resumen' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY tipo, anuncio, primero
ORDER BY mensajes DESC
```

## Validar y desplegar

Desde la raíz, con Node 24 y el Wrangler existente de `app/` (sin nuevas dependencias):

```powershell
node --test whatsapp/*.test.mjs
python tools/validate_assets.py
$wranglerWhatsApp = 'C:\Users\isaac\Claude\Projects\El-Dolaron\app\node_modules\.bin\wrangler.cmd'
& $wranglerWhatsApp deploy --dry-run --config whatsapp/wrangler.jsonc
& $wranglerWhatsApp deploy --config whatsapp/wrangler.jsonc
```

Para cargar secretos, usar la interfaz de Cloudflare o `wrangler secret put WHATSAPP_VERIFY_TOKEN --config whatsapp/wrangler.jsonc` y `wrangler secret put META_APP_SECRET --config whatsapp/wrangler.jsonc` con entrada interactiva. El archivo local `.secrets.json` está ignorado y puede usarse con `deploy --secrets-file`; jamás incluir su contenido en PRs o logs. No declarar obligatorios ambos secretos en config: se permite desplegar la verificación mientras el propietario agrega el App Secret; POST falla cerrado.

Fuentes: [verificación y firmas de Meta](https://whatsapp.github.io/WhatsApp-Nodejs-SDK/api-reference/webhooks/start/), [secretos de Cloudflare](https://developers.cloudflare.com/workers/configuration/secrets/), [retención de KV](https://developers.cloudflare.com/kv/api/write-key-value-pairs/).
