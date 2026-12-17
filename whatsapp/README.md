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

## Mensajes simples con botones (#1034)

Gerencia (7/12/2026): la gente no lee. La bienvenida es una línea más una pregunta y **un botón de respuesta por tienda** (Soledad, Coronel Romero, Av. Salk; ids `tienda:<clave>`); sin horarios ni direcciones. El toque llega como mensaje `interactive` (`button_reply`) y se atiende como si hubieran escrito el nombre de la tienda. La **ficha** son dos mensajes con botón de enlace (`cta_url`, Meta admite un botón por mensaje): la foto de la fachada (`https://eldolaron.com/assets/fachada-<clave>.jpg`, copia en JPEG de la fachada del sitio; Meta acepta JPEG y PNG como encabezado. Si rechaza la foto, el mismo botón sale sin foto y, si también falla, como texto) con 📍 dirección y referencia, 🕒 horario y «Cómo llegar»; y «Entérate primero de lo que llega 👇» con «Unirme al grupo». Sin URLs pegadas. **«Unirme al grupo» va por el enlace medible** `https://eldolaron.com/g/<clave>/bot` (#1044: el sitio cuenta el clic y redirige al grupo; ver `docs/UX-COMPRA.md` §6.1). Respaldo: el texto de respaldo (si Meta rechaza el botón), el historial que lee el modelo, `/mensajes` y lo que el modelo puede pegar usan el enlace directo del grupo (`enlace.directo` en `interactivos.mjs`), para que nadie se quede sin entrar si la ruta medible falla. Se mide el clic, no la entrada al grupo. Las respuestas fijas son de dos líneas como máximo (~200 caracteres), uno o dos emojis y una sola pregunta; donde antes se listaban las tres tiendas van los mismos botones. Los datos salen solo de `sucursales.mjs`.

- Mensajes: `interactivos.mjs` (texto, `botones` o `enlace`+`imagen`). Si Meta rechaza uno con botones o imagen, `enviarYGuardar` manda el texto corto equivalente con los enlaces en claro. En el historial y en `/mensajes` queda la versión de texto con los títulos de los botones (`[Botones: …]`, `[Botón: …] url`).
- Temporada: Navidad hasta el 24/12/2026 y Reyes del 26/12/2026 al 6/1/2027 por fecha de tienda (America/Mexico_City), una frase dentro de la bienvenida (`TEMPORADAS` en `respuestas.mjs`); fuera de vigencia desaparece sola. Gerencia no ha dado horario del 24, 25 y 31 de diciembre ni del 1 de enero: el guion no afirma que abren, y dice que lo confirma el equipo (ESCALAR).
- Bono de reinauguración (#1125, punto 7 ter de `app/src/legal.ts`): del 11 al 20/12/2026 inclusive, por fecha de tienda, el FAQ `promo` («bono», «150 dolarones», «cómo me registro»…), la bienvenida y el PROMPT informan el bono; pasada esa fecha vuelve solo el texto de «sin promoción». Se evalúa por mensaje; la vigencia y los textos están en `BONO` y `BONO_LINEA` de `respuestas.mjs` y `BONO_PROMPT` de `asistente.mjs`. Nunca promete que aún hay lugar (200 por tienda); cuentas concretas (saldo, canjes, «no me cayeron») y compras de Mercado Libre, en línea o por apartado van al modelo, que las pasa al equipo.
- Hora de tienda: cada llamada al modelo agrega la fecha y hora de México y qué tiendas están abiertas (`contextoHora`; las horas de apertura estructuradas están en `sucursales.mjs` y una prueba las compara con el horario publicado).
- Ráfagas (#1063): un mensaje que va al modelo espera 3.5 s (`pendiente:<de>`); si en ese tiempo llega otro del mismo número, solo contesta el último, con todos los textos juntos. Antes cada mensaje recibía su propia respuesta, en paralelo y a veces contradictoria.
- Código de pieza (#1152): las publicaciones del bot de grupos (`whatsapp-grupos/`) pueden traer el enlace «Lo quiero», que abre este chat con «Quiero la ED-…». Ese mensaje va al modelo (no cae en respuesta fija), que consulta `buscar_productos` solo con `codigo` (`GET /api/asistente/productos?codigo=`, coincidencia exacta, mismas condiciones de «a la venta»). Si la pieza aparece, la confirma con su foto y sigue la regla de apartado (el equipo confirma, ESCALAR); si no, dice que ya no está disponible y ofrece buscar algo parecido. El asistente sigue sin apartar ni cobrar.
- Fotos de piezas (#1063): solo salen las que el modelo pide con una línea `FOTOS: ED-…` (máx. 3, de piezas que devolvió `buscar_productos` con foto pública) y nunca una que ya salió en la conversación; el historial las anota como `[Fotos: …]`. En el último de 4 pasos de herramienta el modelo ya no puede buscar (`tool_choice: none`) y contesta con lo que tiene.
- `/mensajes` (#1063) lee las claves más recientes por vencimiento (350 entrantes y 350 salientes del mismo periodo), muestra lo que el equipo contesta desde WhatsApp Business y oculta las reacciones.
- Entrega: el Worker registra en el log (`whatsapp_entrega_fallida`, solo el código de error de Meta) los avisos de estado `failed` del webhook, para ver si una ficha no llegó.
- Fallo del modelo: un reintento; si vuelve a fallar sale el respaldo (sin ningún horario) y se escala con el aviso de #1029.
- Pagos: la PREGUNTA por formas de pago es fija; quien avisa de un pago o pregunta por uno hecho va al modelo, que lo pasa al equipo sin confirmar nada. «¿Qué es un saldo?» también es respuesta fija (`pagos`, `que_es`); «número» solo da el teléfono junto a teléfono, WhatsApp o celular.
- Sticker: no hay en el repo un `.webp` 512×512 listo para WhatsApp; no se manda ninguno.
- Límites de Meta (documentación oficial): máx. 3 botones de respuesta, título ≤ 20, id ≤ 256, cuerpo ≤ 1024; `cta_url`: un botón, texto ≤ 20; los interactivos solo dentro de las 24 h de un mensaje del cliente (el bot siempre contesta a uno).
- Despliegue: primero la app (acepta `interactive`, `fija:pagos` y `fija:que_es` en el resumen y muestra el título del botón en `/mensajes`) y luego este Worker.

## Alcance y retención

Guarda cada evento firmado que trae mensajes de clientes o ecos del equipo en el namespace KV privado `el-dolaron-whatsapp-events` durante **7 días** antes de responder 200; los avisos de estado (enviado, entregado, leído) se acusan sin guardarse (#1063: eran la mayoría de los eventos y no se muestran). Ese mismo KV guarda lo que usa el asistente (`historial:`, `pausado:`, `respondido:`, `cuota:`, `rafaga:`, `pendiente:`, todo con vencimiento) y lo que contesta (`saliente:`); la app lo lee en `/mensajes` (detrás de Cloudflare Access). No publica números ni mensajes en logs y no tiene API pública para leerlos. Reintentos pueden dejar copias. Las conversaciones no están en D1 y, pasados 7 días, no existen.

Desde #285/#499 **sí contesta**: FAQ fijo (`respuestas.mjs`), modelo con herramientas (`asistente.mjs`), límites (`limites.mjs`) y pausa de 30 minutos cuando escala a una persona. Qué hace con cada mensaje: texto → FAQ o modelo; toque de un botón de tienda → su ficha; imagen, audio, video, documento, ubicación o contacto → una invitación a escribir; reacciones y stickers → nada. El texto prellenado de los anuncios de Clic a WhatsApp debe empezar con «Hola»: así el saludo da la bienvenida (#1025). Una pregunta concreta, venga o no de un anuncio, se contesta sin bienvenida (FAQ o modelo); «Hola, ¿tienen tenis?» o «¿Tienen chamarras en Salk?» van al modelo: la bienvenida y la ficha solo salen si, quitando saludo, nombre de tienda y relleno, no queda nada (#1034). Si el primer mensaje trae `referral`, el log solo anota `whatsapp_anuncio` para contarlos, sin datos del anuncio.

Aviso al equipo (#1029, #1041): cuando el asistente escala (pausa de 30 minutos) o llega una imagen que no puede leer, el Worker llama una vez por pausa a `POST /api/asistente/aviso` de la app (mismo service binding `TIENDA` y `ASISTENTE_TOKEN`; marca KV `avisado:<número>` de 30 minutos). El cuerpo es `{ motivo }` o `{ motivo, tienda }` (`tienda` ∈ `soledad`, `romero`, `salk`; cualquier otro campo o valor se rechaza con 400). La tienda es la última que la persona eligió en la conversación (toque de un botón `tienda:<clave>` o texto que produjo la ficha de UNA sucursal), guardada en KV como `tienda:<número>` con la misma retención que el historial; solo se manda si esa tienda está abierta ahora (`tiendasAbiertas`, hora de México; en festivo sin horario confirmado, nunca). Con tienda, la app muestra el aviso en «Avisos» de `/caja` de esa tienda (una clave KV por tienda, `aviso-caja:<tienda>`, con las horas de vencimiento de 30 minutos de los avisos pendientes, en el mismo KV `WHATSAPP_EVENTOS`; la caja la lee con un `get`, nunca con `list`) y manda push a los dispositivos de esa tienda, sin gerencia; si no llegó a ninguno de los dos, se trata como sin tienda. Sin tienda, push solo a gerencia (abre `/mensajes`) o, sin dispositivos, un correo a gerencia. El aviso lleva solo un texto fijo: nunca el teléfono ni lo que escribió el cliente. Si falla o tarda, la respuesta al cliente ya salió. Primero se despliega la app y luego este Worker.

Chat de la caja (#1114): además del aviso, cada tienda puede leer y contestar desde `/caja` → «Chat» → «WhatsApp de clientes» las conversaciones de las últimas 24 h de quien eligió esa tienda (`tienda:<número>`) o tiene un apartado vigente que se recoge ahí (`pedidos.recoge_en`, por los 10 dígitos del teléfono). Lo sirve la app (`app/src/chat.ts`, rutas `/api/chat/whatsapp*`, permiso de caja con PIN) leyendo este mismo KV; no guarda nada nuevo y este Worker no cambia. Quien no eligió tienda sigue siendo solo de gerencia en `/mensajes`. La caja no sondea el KV: lo lee al abrir la pestaña o tocar «Actualizar», con una copia de 30 s en memoria. Al contestar desde la caja o desde `/mensajes`, la app escribe `pausado:<número>` (30 minutos): el asistente deja de contestar en ese chat, igual que con un eco de WhatsApp Business.

Las tres sucursales (dirección, horario, mapa, grupo) viven en `sucursales.mjs`, copiadas de `site/public/enlaces.js`; los enlaces de grupo salen de `site/src/grupos.mjs` (una sola lista, compartida con la ruta medible del sitio, #1044; cambia el grupo ahí, en `enlaces.js` e `index.html`). `sucursales.test.mjs` falla si el sitio cambia y el bot no. Si cambia una sucursal, un horario o un grupo: edita el sitio, `sucursales.mjs` y despliega este Worker. Cada tienda tiene un solo grupo (Soledad: `eldolaron.com/general`); el asistente no ofrece el de ropa (#1028).

Límite de cuerpo: 1 MiB, comprobado también durante lectura de streams. Solo sirve el host indicado y `/webhook` con GET/POST. No desactivar Cloudflare Access en los hosts de empleados.

## Personas sin teléfono visible (#1047)

Si alguien usa nombre de usuario de WhatsApp, Meta puede mandar el mensaje sin `from` ni `contacts[].wa_id` y solo con `from_user_id` (BSUID, p. ej. `MX.…`; en `smb_message_echoes` es `to_user_id`). Fuente: [Business-scoped user IDs](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids) y [messages webhook](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages). La clave de la conversación (historial, pausa, aviso, tienda, límites, `/mensajes`) es el teléfono si llega y, si no, el BSUID; cada mensaje que trae ambos guarda `alias:<BSUID>` → teléfono (7 días) para que la misma persona no se parta en dos. Se le contesta con `recipient` (BSUID) en lugar de `to` (teléfono); si van los dos, Meta usa el teléfono. `/mensajes` los muestra como «Sin teléfono visible». El resumen anónimo y el aviso nunca llevan el identificador. Despliegue: primero la app (acepta responder a un BSUID y marca `sin_telefono`) y luego este Worker.

## Resumen anónimo (#1030)

Las conversaciones se borran a los 7 días; para saber qué pregunta la gente sin guardar a nadie, cada mensaje atendido deja un conteo anónimo. El Worker lo manda por el mismo `TIENDA` y `ASISTENTE_TOKEN` a `POST /api/asistente/resumen` y la app lo escribe en el dataset de Analytics Engine que ya existe (`el_dolaron_eventos`, binding `EVENTOS` de la app; el sandbox usa `el_dolaron_eventos_sandbox`). Este Worker no gana bindings, secretos ni servicios.

Cada punto: `blob1` = `whatsapp_resumen`; `blob2` tipo (`text`, `interactive`, `image`, `audio`, `video`, `document`, `location`, `contacts`); `blob3` cómo se resolvió (`fija:<clave>` con `promo`, `apartado`, `envio`, `sucursal:<soledad|romero|salk>`, `grupos`, `ubicacion` (también cuando nombran dos tiendas), `horario`, `telefono`, `pagos`, `que_es`, `saludo`; o `modelo`, `respaldo`, `sin_cuota`, `fin_conversacion`, `imagen`, `solo_texto`); `blob4` primer mensaje del historial (`1`/`0`); `blob5` llegó de un anuncio, es decir, traía `referral` (`1`/`0`); `blob6` se escaló (`1`/`0`); `blob7` herramienta (`buscar_productos`, `horario_y_ubicacion`, `ambas` o vacío); `double1` = 1; la hora la pone Analytics Engine. **Nunca** teléfono, nombre, texto, ni id de mensaje o de conversación, ni hash de ninguno: la app rechaza (400) cualquier campo o valor fuera de las listas de `app/public/resumen-whatsapp.js`. «Primer mensaje» y «anuncio» se cuentan por mensaje, no por persona. Si el registro falla, el cliente recibe su respuesta igual. La clave de una respuesta fija la da `respuestaFijaConClave` en `respuestas.mjs` (cada entrada del FAQ lleva su `clave`); `resumen.test.mjs` comprueba que toda respuesta fija trae una clave de la lista cerrada.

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
