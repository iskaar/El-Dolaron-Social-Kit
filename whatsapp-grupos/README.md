# WhatsApp — bot de grupos

Publica solo las piezas nuevas del catálogo en el grupo de WhatsApp de cada tienda: foto + el mismo texto que arma `/vender` (nombre, talla, precio con «antes» y código) y, si está configurado, el enlace «Lo quiero» al asistente (#1152). Corre en la VM, no en Cloudflare. Es independiente del asistente de `whatsapp/` (ese es la API oficial de Meta y atiende chats uno a uno).

Estado al 17/12/2026: **número vinculado y publicando en el grupo de prueba.** Sigue la prueba en el grupo real de Soledad (#1157); falta que el número del bot entre a ese grupo. Nada se ha publicado todavía en un grupo de tienda.

## Decisiones (Isaac, 11/12/2026)

- **Número nuevo dedicado**, no el de la tienda. El bot entra como «dispositivo vinculado» con [Baileys](https://github.com/WhiskeySockets/Baileys), una librería **no oficial**: va contra los términos de WhatsApp y el número puede ser suspendido. Con un número aparte, una suspensión no tumba el 444 ni el asistente.
- **Contenido**: las piezas nuevas del catálogo público, en automático.
- **Destino**: los tres grupos (Soledad, Coronel Romero, Av. Salk); cada grupo recibe solo lo que está en su tienda. Primero, todo a un grupo de prueba.
- **Enlace «Lo quiero» (Isaac, 17/12/2026, #1152)**: cada publicación puede terminar con un enlace que abre el chat con el asistente oficial (`whatsapp/`) con «Quiero la <código>» ya escrito. La persona escribe primero, así que la conversación sigue en la API oficial. El bot no manda mensajes privados ni lee respuestas: se descartó por riesgo de suspensión y para no mezclar este número con la cuenta oficial.
- **Prueba en Soledad (Isaac, 17/12/2026, #1157)**: en el grupo real de Soledad salen **todas** las piezas nuevas de esa tienda, espaciadas durante el día (una cada 5 a 10 minutos); lo capturado antes de arrancar no se publica. Los otros dos grupos esperan el resultado. Antes de arrancar se respaldan los integrantes del grupo, a petición de Isaac; ese respaldo no vive en el repositorio ni en la VM.
- Es una excepción a «sin dependencias ni automatizaciones de publicación» de `AGENTS.md`, autorizada por Isaac en esa fecha. Falta abrir su Issue y anotarla en `AGENTS.md` (la VM no tiene credenciales de GitHub).

Por qué no la API oficial: la [Groups API](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/) de Meta solo escribe en grupos creados por la propia API (según [reportes de desarrolladores](https://developers.facebook.com/community/threads/1084199161066371/), de hasta 8 integrantes) y no puede adoptar los grupos que ya tenemos.

## Interruptor en /cm (#1159)

Gerencia enciende y apaga el bot desde el Centro de Mando (`/cm` → «Promociones, Conteo e Interruptores» → **«Bot de grupos de WhatsApp»**), sin entrar a la VM. Es un solo interruptor para todos los grupos y **está apagado por omisión**. Vive como la variable `BOT_GRUPOS_ACTIVO` (`si` = encendido, vacía o ausente = apagado), con el mismo mecanismo, validación e historial que las demás variables de `/cm`; solo gerencia puede cambiarla.

- El catálogo público (`GET /api/catalogo`, el listado y la consulta por `codigo`) lleva el campo booleano `bot_grupos_activo`. Es lo único que el bot necesita: sigue sin credenciales.
- El bot publica **solo** si recibe `bot_grupos_activo: true` explícito. Campo ausente, `false`, un valor raro, una página sin el campo o el catálogo caído = no publica (falla cerrado). Lo comprueba al leer el listado y otra vez justo antes de cada envío.
- **Cuánto tarda:** como mucho 5 minutos. El bot lee el listado cada 5 minutos como máximo (y la respuesta del catálogo lleva `max-age=300`); la comprobación previa a cada envío vuelve a preguntar. Un cambio hecho en `/cm` puede dejar pasar a lo sumo lo que ya estaba por salir en esa ventana.
- **Apagado no es detenido:** el servicio sigue corriendo y conectado a WhatsApp; solo no envía. Lo anota una vez en `journalctl` por cada cambio («Apagado desde /cm; no publico.» / «Encendido desde /cm; publico.»), no cada minuto. Al encenderlo retoma sin reiniciar nada.
- `node bot.mjs simular` dice en qué estado está el interruptor. `node bot.mjs probar` es manual y explícito: manda de todos modos, pero avisa si el interruptor está apagado.
- **Hasta que se despliegue la app con este cambio, el bot no publica:** el catálogo en producción todavía no trae `bot_grupos_activo`, y un campo ausente cuenta como apagado. Después del despliegue, además hay que encenderlo en `/cm`.
- Fuera de alcance: interruptor por tienda, horario o tope desde `/cm` (siguen en `config.json`) y saber desde `/cm` si el bot está vivo (el bot no escribe en la app).

## Qué hace y qué no

- Lee **solo** `GET https://dolarones.eldolaron.com/api/catalogo` (público, sin credenciales). No toca D1, la app ni rutas de empleados; el catálogo ya filtra lo vendible y no dice existencias.
- Cada minuto revisa si a algún grupo le toca (y si `/cm` lo tiene encendido): dentro del horario, sin pasar el tope del día y con la pausa mínima (más un desfase al azar de hasta 10 minutos, nunca mayor que la pausa). Si le toca, lee lo llegado en los últimos `dias` días, toma la primera pieza que no ha salido en ese grupo, **vuelve a preguntar al catálogo si sigue a la venta en esa tienda**, baja la foto y la manda.
- Anota lo publicado en `estado-<modo>.json` (por tienda y código, 45 días). Una pieza no sale dos veces en el mismo grupo. Lo enviado en modo prueba no cuenta como publicado en producción.
- **Solo envía.** No guarda, no registra ni contesta mensajes. Ignora los demás grupos, estados y canales del número. Los logs dicen código de pieza y tienda; nunca teléfonos ni mensajes.
- Límite conocido: una pieza que llega a una sucursal más de `dias` días después de capturada no se anuncia ahí (el catálogo solo dice el día de captura).
- No retira del grupo una pieza que luego se vende.

## Archivos

| Archivo | Qué es |
| --- | --- |
| `bot.mjs` | Comandos y ciclo principal |
| `plan.mjs` | Cuándo le toca a cada grupo y qué pieza sigue (puro, probado) |
| `catalogo.mjs` | Lectura y validación del catálogo y de la foto |
| `texto.mjs` | Texto de la publicación: `textoWhatsApp` de `app/public/vender.js` |
| `config.mjs`, `estado.mjs` | Configuración validada y lo ya publicado |
| `whatsapp.mjs` | Conexión con Baileys: vincular, listar grupos, enviar foto |
| `el-dolaron-grupos.service` | Servicio systemd de la VM |

Fuera del repo, en `~/.local/state/el-dolaron-grupos/` (o `GRUPOS_DATOS`): `config.json`, `sesion/` (llaves de la sesión de WhatsApp: **son la cuenta; no copiarlas, mostrarlas ni subirlas**) y `estado-*.json`.

## Puesta en marcha (VM)

Node 24 está en `~/.local/lib/nodejs`. Desde `whatsapp-grupos/`:

1. `npm ci` (el `.npmrc` desactiva los scripts de instalación; versiones exactas en `package.json`).
2. `node bot.mjs simular`: sin WhatsApp, muestra qué saldría con el catálogo real.
3. Poner el chip nuevo en un teléfono con WhatsApp (o WhatsApp Business), usarlo unos días como una cuenta normal, y agregarlo a un grupo de prueba con el equipo y a los tres grupos de tienda. Si en el grupo solo escriben los admins, hacerlo admin.
4. Vincular, con ese teléfono en la mano: `node bot.mjs vincular` (muestra un QR) o `node bot.mjs vincular 521XXXXXXXXXX` (da un código de 8 caracteres para «Vincular con el número de teléfono»; si no lo acepta con `521`, probar con `52`).
5. `node bot.mjs grupos --prueba "Nombre del grupo de prueba"`: lista los grupos, dice en cuáles puede publicar y guarda el de prueba en `config.json`.
6. `node bot.mjs probar`: manda **ya** una pieza al grupo de prueba.
7. `sudo systemctl enable --now el-dolaron-grupos` y dejarlo unos días en `"modo": "prueba"`. Ver: `journalctl -u el-dolaron-grupos -f`.
8. Para pasar a los grupos reales: `node bot.mjs grupos --guardar`, cambiar `"modo"` a `"produccion"` y `sudo systemctl restart el-dolaron-grupos`.

El servicio corre el código de esta carpeta de la VM: si el repositorio cambia de rama, cambia lo que corre al reiniciar.

## Configuración (`config.json`)

| Campo | Ejemplo | Significado |
| --- | --- | --- |
| `modo` | `prueba` | `prueba`: todas las tiendas van a `grupo_prueba` con «[Prueba · tienda]». `produccion`: cada tienda a su grupo |
| `grupo_prueba`, `grupos` | `…@g.us` | Identificadores de grupo; los escribe `node bot.mjs grupos` |
| `dias` | `3` | Solo piezas capturadas en los últimos N días (1 a 30) |
| `max_por_dia` | `8` | Tope de publicaciones por grupo y día (hora de México), de 1 a 150 |
| `horario` | `11:00`–`19:30` | Ventana en la que publica |
| `minutos_entre_publicaciones` | `45` | Pausa mínima entre dos publicaciones del mismo grupo, de 5 a 720. Con `5` sale una pieza cada 5 a 10 minutos: unas 80 en una ventana de 10 horas |
| `orden` | `precio` | `precio`: primero lo de mayor precio; `reciente`: primero lo más nuevo |
| `whatsapp_asistente` | vacío | Número del asistente oficial (`whatsapp/`), solo dígitos con lada de país. Con valor, cada publicación termina con «Lo quiero 👉 https://wa.me/<número>?text=Quiero%20la%20<código>» (#1152). Vacío: sin enlace |

Hoy llegan unas 85 piezas al día: con 8 al día por grupo sale una selección, no todo. Para que salga todo lo de una tienda (#1157): `"max_por_dia": 120`, `"minutos_entre_publicaciones": 5`, `"orden": "reciente"` y `"dias": 2`, para que lo capturado al final del día salga a la mañana siguiente. Subir el tope es decisión de gerencia; mientras más mensajes automáticos, más riesgo para el número y más gente que silencia el grupo.

## Cuando algo falla

- El bot termina con código 2 y systemd **no** lo reinicia si falta vincular, `config.json` está mal, no puede escribir en un grupo o WhatsApp cerró la sesión. El motivo queda en `journalctl`. Cualquier otro fallo se reintenta a los 30 s (máximo 5 veces en 10 minutos).
- Si WhatsApp cierra la sesión o suspende el número: no insistir. `node bot.mjs desvincular`, revisar el teléfono y decidir con Isaac.
- Una pieza que falla 3 veces se deja hasta el siguiente arranque. Si el catálogo no responde, no se publica nada.
- Pausar sin tocar la VM: apagar el interruptor en `/cm`. Detener todo: `sudo systemctl disable --now el-dolaron-grupos`. Quitar el acceso: `node bot.mjs desvincular` (o desde el teléfono, en «Dispositivos vinculados»).

## Validar

```bash
node --test whatsapp-grupos/*.test.mjs   # 30 pruebas, sin red ni dependencias; también corre en CI
python3 tools/validate_assets.py
```

Lo que las pruebas no cubren y requiere prueba real: vincular, listar grupos y enviar (`whatsapp.mjs`). El 11/12/2026 solo se comprobó que la VM llega a WhatsApp y obtiene el QR.

Baileys saca versiones casi a diario y corrige fallos de seguridad: actualizar con una versión exacta (`npm install baileys@x.y.z`), revisar `npm audit signatures` y repetir `probar` antes de dejarlo en producción.
