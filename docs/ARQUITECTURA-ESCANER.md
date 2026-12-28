# Arquitectura del escáner

> Arquitectura: Claude (2026-09-11, a petición de Isaac). Implementa: Codex.
> Issue: #2. Rama: `agent/codex/2-operations-scanner-rebaseline`.
> Alcance funcional: `docs/CONTRATO-ESCANER.md`. Este archivo decide **con qué** se construye.

> Evolución desde 2026-10-08: consultar el [plan de reestructuración](PLAN-REESTRUCTURACION.md) y la [arquitectura objetivo](ARQUITECTURA-OBJETIVO.md). Conservan las decisiones funcionales y calibraciones de este documento; los módulos propuestos no se presumen implementados.

## Decisiones de Isaac (2026-09-11)

| Decisión | Elegido |
| --- | --- |
| Quién implementa | Codex |
| Dónde viven productos y fotos | Cloudflare Workers + D1 + R2 |
| Con qué se fotografía | Teléfono, aplicación web en el navegador |

Cloudflare porque viste.com.mx ya vive ahí: una sola cuenta, un solo `wrangler deploy`, sin servidor que administrar. El teléfono como cámara obliga a que exista backend: la foto tiene que llegar a la Dell donde se revisa y se imprime.

## Forma del sistema

```text
Teléfono (captura)  ─┐
                     ├─►  un Worker  ─►  D1 (productos, config)
Dell (admin, caja)  ─┘        │       └─►  R2 (fotos)
                              └─────────►  API de Claude (análisis de la foto)
```

Un solo Worker sirve los tres HTML estáticos y la API. Sin segundo servicio, sin Durable Objects, sin colas, sin framework de frontend.

## Estructura en el repositorio

```text
app/
  wrangler.jsonc
  src/worker.ts          enrutador + handlers
  src/analisis.ts        llamada a la API de Claude
  src/precio.ts          fórmula de precio, función pura, con prueba
  public/captura.html    teléfono
  public/admin.html      cola de revisión, configuración, etiquetas
  schema.sql             D1
```

HTML y JS planos servidos como assets estáticos, sin paso de build. La captura es una cámara, una cola en IndexedDB y un `fetch`; React aquí es puro andamio. Si el admin crece hasta pedirlo, se agrega después y solo ahí.

El kit social existente no se toca: sigue en la raíz con su validador.

## `wrangler.jsonc`

- `compatibility_date`: `"2026-09-11"` (la fecha en que se crea; se actualiza a propósito, nunca sola).
- `compatibility_flags`: `["nodejs_compat"]`.
- Bindings: `assets` (directorio `public/`), `d1_databases` (`DB`), `r2_buckets` (`FOTOS`).
- `observability` habilitado con `head_sampling_rate`.
- La llave de la API va por `wrangler secret put ANTHROPIC_API_KEY`. **Ninguna credencial en el repositorio**, ni en `wrangler.jsonc`, ni en un `.dev.vars` versionado.
- `Env` se genera con `wrangler types`. No se escribe a mano.

## D1

```sql
create table productos (
  id             text primary key,          -- crypto.randomUUID() del cliente
  codigo         text unique,               -- código de barras real o MK-000123
  nombre         text not null default '',
  categoria      text not null default '',  -- ropa|hogar|electronica|juguetes|otros
  precio_lista   integer not null default 0,-- centavos MXN
  precio         integer not null default 0,-- centavos MXN
  estado_fisico  text not null default 'nuevo',   -- nuevo|danado
  estado_analisis text not null default 'pendiente', -- pendiente|listo|error
  destino        text not null default 'etiqueta',  -- etiqueta|banda_r19..banda_g199
  stock          integer not null default 1,
  sin_inventario integer not null default 0, -- 1 = las bandas, no descuentan
  semana_ingreso text not null,              -- 'S37'
  foto_key       text not null default '',   -- llave en R2
  creado_en      text not null,
  actualizado_en text not null
);

create table config (clave text primary key, valor text not null);
```

**Dinero en centavos, enteros.** Nada de flotantes en precios.

`config` guarda los porcentajes del contrato (`pct_ropa`, `pct_hogar`, …, `pct_danado`, `limite_banda`, `banda_19`…`banda_199`), con los valores confirmados: 50 % por categoría, 60 % para dañado, límite de banda en $200 (ver `docs/PLAN-ETIQUETAS-POR-BANDA.md`). Se editan desde el admin. Ninguno vive en el código.

Las tablas de ventas llegan con el issue #5, en la misma base. No habrá un segundo maestro de existencias.

## R2

Una foto por producto en `fotos/<id>.jpg`, ya reducida a 1024 px por el teléfono. Bucket privado: se sirve por el Worker en `GET /api/foto/:id`, nunca por URL pública. Las fotos del catálogo público, cuando exista, se copian a otro lado; este bucket no se hace público.

## API del Worker

| Ruta | Qué hace |
| --- | --- |
| `POST /api/borradores` | Recibe `id`, `estado_fisico` y la foto. Guarda en R2, inserta la fila como `pendiente`, **responde 201 de inmediato** y lanza el análisis con `ctx.waitUntil()`. |
| `GET /api/borradores` | Cola del admin, filtrable por estado. |
| `PATCH /api/borradores/:id` | Correcciones del admin: nombre, categoría, precios, destino. |
| `POST /api/borradores/:id/analizar` | Reintento manual de un análisis en `error`. |
| `GET /api/foto/:id` | Sirve la foto desde R2. |
| `GET /api/config`, `PUT /api/config` | Porcentajes y límites. |

`POST /api/borradores` es **idempotente por `id`**: el teléfono genera el `id` con `crypto.randomUUID()` antes de subir, así que un reintento tras una red caída no duplica el producto. Ésta es la pieza que hace que la captura sobreviva a la calle.

## Análisis de la foto

Desde el Worker, con `@anthropic-ai/sdk`, salida estructurada (`output_config.format`) contra un esquema JSON: `nombre`, `categoria` (los cinco valores de arriba), `precio_lista_mxn` y `confianza`. El prompt va en español y pide **lo que costaría nuevo en México**, no el MSRP en dólares, y permite responder vacío antes que inventar.

### Qué modelo — se decide con fotos, no con benchmarks

Costo aproximado por foto (≈1.5 k tokens de entrada, ≈300 de salida) y por pallet de mil piezas:

| Modelo | Por foto | Por pallet |
| --- | --- | --- |
| `claude-opus-5` | $0.015 | ~$15 USD |
| `claude-sonnet-5` | $0.006 | ~$6 USD |
| `claude-haiku-4-5` | $0.003 | ~$3 USD |
| `claude-haiku-5-5` | ~$0.0006 | ~$0.60 USD |
| Gemini Flash | ~$0.001 | ~$1 USD |
| GPT económico | ~$0.001 | ~$1 USD |

**El gasto no es el criterio.** Entre el más caro y el más barato hay unos $14 USD por pallet, minutos de sueldo. Lo que sí cuesta es la **tasa de corrección**: cada nombre mal leído o precio absurdo es una edición manual en la cola del admin. Un modelo 10 % peor son cien correcciones por pallet, y eso se come el ahorro entero.

Diferencia técnica real: Gemini puede apoyarse en búsqueda de Google, lo que para "cuánto cuesta esto nuevo en México" es una ventaja sobre un modelo que responde de memoria. Cuesta latencia, y aquí la latencia no importa porque el análisis corre en segundo plano.

Gemini por Vertex (Issue #363): si la instancia tiene el secreto `VERTEX_API_KEY`, `conGemini()`
llama a Agent Platform (`aiplatform.googleapis.com`, modelo fijo `gemini-3.8-flash`) y se cobra al
proyecto de Google Cloud `gen-lang-client-0344365575`, no a la cuota de AI Studio. Sin ese secreto,
la ruta de AI Studio no cambia. Con búsqueda, el log "analisis listo" trae `fuentes`: los dominios
de donde salió el precio. El grounding se cobra por consulta, aparte del modelo: revisar la tarifa
antes de activarlo en producción.

Punto de partida: `claude-haiku-4-5`, decidido con la prueba del paso 3. Desde el 8/10/2026 corre
`claude-haiku-5-5` (Issue #239): mismo prompt y esquema, ~85 % más barato, con `effort: low`.

Un análisis fallido deja la fila en `error` con su foto intacta. Nunca se borra una foto por un fallo de análisis.

### Descripción de cada pieza (Issue #723)

Decisión de Isaac (26 y 27/12/2026): qué es la pieza y para qué sirve, en 2 a 4 líneas, con el mismo modelo que lee las fotos (siempre
Claude, aunque `/cm` tenga elegido Gemini para el análisis). `app/src/descripciones.ts`.

- **De dónde sale el texto**: nombre, marca, categoría y talla, el texto del `manifiesto` por UPC si lo hay y la foto propia. El precio no se
  manda. Se descarta lo que hable de precio, contacto, condición de la pieza o salud.
- **Estados** (`productos.descripcion_estado`, migración 127): `borrador` (IA, sin aprobar), `ia` (aprobada) o `persona`. **El portal, el sitio
  y Mercado Libre solo leen `ia` y `persona`.** Solo gerencia aprueba, corrige o quita: en la ficha de la pieza o de 20 en 20 en
  `/cm` › Descripciones. A un texto escrito por una persona solo se le exige no traer precio ni contacto.
- **Al capturar**: el cron de 15 min escribe el borrador de las piezas capturadas desde la migración 135. No frena la captura; si falla, la
  pieza se queda sin descripción. Una llamada por pieza (`productos.descripcion_intentos`); si Claude está caído, se reintenta.
- **Lo que ya existía**: solo con «Llenar» en `/cm`, con el costo estimado antes (medido en la última corrida), máximo 500 por vez y de 20 en 20.
- **Mercado Libre**: la descripción aprobada va primero en la descripción de las publicaciones nuevas. Las ya publicadas no se reescriben.
- **Tarjeta de características (#891, migración 136)**: la misma llamada devuelve hasta 5 datos (`productos.caracteristicas`, mismos estados y
  misma aprobación). La tarjeta (portada a un lado, datos al otro) **la dibuja el navegador** (`dibujarTarjetaDatos`, copiada en el sitio); no
  se guarda, así que nunca llega a Mercado Libre. Solo con datos aprobados y `portada_estado = 'lista'`. Se ve en la ficha del portal y del
  sitio debajo de la foto, y en `/vender` se comparte como segunda imagen (hasta 10 imágenes en total).

## La impresora manda en la etiqueta

> Reemplazada el 2026-09-20: **AIYIN AE240 BT**, térmica, Bluetooth, rollo de **2 × 1 in
> = 50.8 × 25.4 mm**. La Zebra TLP 2844 (57 × 32 mm, USB, controlador ZDesigner) ya no
> se usa para etiquetas.

**No se habla con esta impresora por el diálogo de impresión de Windows.** El
controlador ignora la geometría de página (escala, márgenes, tamaño de papel) sin
importar cómo se configure; varias sesiones se fueron ajustando esos números antes de
confirmar que el controlador nunca iba a respetarlos. La sonda (`/sonda-impresora`,
PR #50) interrogó la unidad en persona y encontró el único canal que funciona: la
AE240 **solo** acepta datos por la característica BLE `0000fff2` del servicio
`0000fff0`, y **solo** entiende **TSPL** (ESC/POS y CPCL no imprimen nada; las otras
cuatro características escribibles del servicio `49535343`, el UART transparente
típico, tampoco). Esa combinación ya está confirmada en hardware real — no volver a
probar otra.

`app/public/etiquetera.js` (PR #52) le manda el trabajo directo por BLE: arma el
comando TSPL (`tsplEtiqueta()`, función pura, probada sin hardware en
`app/src/etiquetera.test.ts`) y lo transmite en trozos de 20 bytes, la cadencia que
funcionó en la sonda. El botón de imprimir pide la impresora en el mismo clic —antes de
cualquier `fetch`, o el navegador ya no da el permiso— e imprime pieza por pieza con el
avance visible. El diálogo de impresión del navegador y el CSS `@page`/`@media print`
ya no se usan para esta etiqueta.

El módulo del código de barras ya no es un cálculo en milímetros de CSS: la impresora
lo dibuja con el comando `BARCODE` de TSPL, controlado por `MODULO` (puntos) en
`etiquetera.js`. Punto de partida `MODULO = 2`; si el lector no engancha, subir a 3.

**Grado en la etiqueta (Issue #453).** Solo MG usa grados; Ropa omite recuadro, letra y palabra también al reimprimir (Isaac, 23/10/2026). La etiqueta de MG imprime la letra del grado (A, B o C, de `estado_fisico`) en un recuadro de 44 × 44 puntos a la altura del precio, en el borde derecho o a la izquierda del precio de lista tachado (comandos `BOX` y `TEXT` fuente "4"); si el grado no es A, su palabra («Danado», «Liquidacion») se agrega al pie cuando cabe. No se movió ningún otro elemento ni el corrimiento o el módulo calibrados. Cambiar el grado de una pieza ya etiquetada la marca como desactualizada (`etiquetaVigente`); las marcas guardadas antes del grado se leen como A. Requiere prueba física en la AE240.

Esto se verifica con el lector leyendo papel, no con una captura de pantalla. Si esta
unidad (u otra) hay que volver a interrogarla, `/sonda-impresora` sigue desplegada.

## Reglas de Workers que Codex debe respetar

- Nada de bloquear la respuesta con el análisis: `ctx.waitUntil()`, y **sin desestructurar `ctx`**.
- Ninguna promesa suelta: todo `await`, `return`, o dentro de `waitUntil`.
- Sin estado de petición en variables de módulo.
- `crypto.randomUUID()`, nunca `Math.random()` para identificadores.
- Errores con `try/catch` y respuesta JSON explícita; nada de `passThroughOnException`.
- Bindings (`env.DB`, `env.FOTOS`), nunca la API REST de Cloudflare desde adentro.
- `wrangler types` antes de escribir los handlers; sin `any` en `Env`.

## Acceso

**Cloudflare Access delante del Worker**, gratis hasta 50 usuarios: el vendedor y el admin entran con su correo, sin una línea de código de autenticación en el repositorio. Los precios y el inventario no quedan abiertos en internet.

> Actualizado 2026-09-26 (Issue #75): Access **autentica** (cuenta de Google) y la app
> **autoriza**. `src/cuentas.ts` verifica la firma del JWT de Access
> (`Cf-Access-Jwt-Assertion`, equipo y `aud` en `wrangler.jsonc`) en cada petición y
> busca el correo en la tabla `usuarios` (roles: dueño, cajero, capturista; varios por
> persona). Cada ruta tiene sus roles en `permiso()`; lo que no está listado es solo del
> dueño. Sin cuenta activa, la persona solo ve `/sin-acceso`, donde pide acceso con una
> justificación; el dueño aprueba o rechaza en `/cuentas` (rol por omisión: cajero).
> `workers_dev` y las URLs de vista previa están apagadas: el Worker solo responde
> detrás de Access. Para probar local: `wrangler dev --var ACCESS_EQUIPO:local --var DEV_USUARIO:<correo>`.

## Sandbox (Issue #83)

`https://sandbox.viste.com.mx`: el mismo código con su propia D1 (`el-dolaron-sandbox`) y su propio R2 (`el-dolaron-sandbox-fotos`), configurado en `app/wrangler.sandbox.jsonc`. Cada pantalla lleva una franja roja «SANDBOX»; la caja, una de rayas «PRÁCTICA» (abajo). Se entra con el mismo login de Access que el escáner (el dominio está agregado a esa aplicación) y con los mismos usuarios y roles.

- **Desplegar:** `npx wrangler deploy --config wrangler.sandbox.jsonc`, desde `app/`. Probar ahí primero y luego desplegar producción.
- **Refrescar datos:** `python tools/refrescar_sandbox.py` borra el sandbox y copia desde producción el esquema completo y los datos de catálogo, configuración, familias, usuarios, solicitudes y ventas. **Nunca copia socios ni Dolarones** (datos personales). Producción solo se lee.
- **Migraciones:** una migración nueva se corre primero en el sandbox (`--config wrangler.sandbox.jsonc`), se prueba y después en producción.
- **Caja de práctica (Issue #821):** el sandbox es donde se practica, así que nada alcanza la impresora, el cajón ni la etiquetera. Lo decide `AMBIENTE: "sandbox"` de `wrangler.sandbox.jsonc`, el mismo dato de la franja: el Worker pone `data-ambiente="sandbox"` en cada pantalla, `enPractica()` (`public/impresora.js`) lo lee y corta antes de tocar WebUSB o Web Bluetooth, y la cabecera `Permissions-Policy` cierra USB, serial, Bluetooth y HID en el navegador aunque recuerde un permiso. Producción no recibe ni la marca ni la cabecera. Probar hardware (ticket, cajón, etiqueta, `/sonda-impresora`) ya no es posible en el sandbox.
- **Qué no tiene:** fotos (R2 no se copia) y llaves de IA, así que el análisis de fotos falla ahí sin gastar. Las altas de socios y los números de socio del sandbox no afectan el regalo de producción.

## Foto → etiqueta de ropa (Issues #273 y #302)

1. En la computadora, abrir `/etiquetas` del **mismo entorno** en Chrome/Edge,
   conectar la AE240-bt y pulsar «Iniciar / retomar impresión automática». (En el sandbox no imprime: #821.)
2. En el teléfono, abrir `/captura` del **mismo entorno**. Modo Ropa ofrece
   $300/$200/$150/$120/$100/$80/$50 MXN y las tallas existentes; escoger ambos antes de disparar.
   El precio se conserva entre fotos, no entre recargas. La foto y el precio se
   guardan juntos en IndexedDB antes de subir, también sin red.
3. `POST /api/borradores` acepta `precio_ropa` en centavos en sandbox y producción
   y únicamente para esos cinco importes. Guarda nombre `Ropa`, talla, precio
   final exacto y estado `listo`, sin IA ni precio de lista supuesto. Un reenvío
   por el mismo UUID conserva stock, precio revisado y código.
4. La computadora consulta cada 2 s las capturas desde el inicio de la sesión,
   usando la hora del servidor (`/api/salud`) y `GET /api/borradores?desde=<ISO>`.
   Espera nombre/precio en orden de captura y reutiliza `/api/etiquetas`, TSPL,
   calibración y pausas de la AE240; una etiqueta por unidad en existencia.
5. «Detener» pausa la sesión. Una recarga permite retomarla sin imprimir el
   inventario anterior. «Nueva sesión», estando pausada, deja las anteriores
   para impresión manual; cada sesión admite hasta 2000 fotos.

Antes del envío automático se guarda su UUID en el navegador. Si BLE falla o la
página se cierra a medias, la sesión se pausa: revisar el papel y la foto, imprimir
manualmente esa pieza o marcarla como impresa, y retomar. Un envío completo se
marca con las funciones existentes y desaparece de la cola. Las pestañas del mismo
navegador coordinan el consumidor con Web Locks; entre dispositivos (PC y celular) las
marcas se comparten con el reclamo de `etiquetas_enviadas` (Issue #440, abajo).
La AE240 no confirma que salió el papel: «Mostrar impresas» / «No salió desde aquí»
sigue siendo la recuperación física. No se ha cambiado ni validado de nuevo su
calibración en hardware real.

El árbol de decisiones por prenda se definirá después. Los cinco precios
confirmados permiten usar el flujo completo sin gastar IA en ropa.

### Corrección desde miniatura (Issue #275)

En `/captura`, tocar una miniatura muestra los cinco precios y Nuevo/Dañado;
«Guardar cambios» conserva el precio elegido sin descuento automático por condición.
Antes de subir, se guarda en IndexedDB junto a la foto. La revisión abierta pausa
esa subida; al cerrar, la cola aplica también la corrección explícita al servidor
para cubrir una respuesta de alta perdida. Después de subir, se lee el precio y
condición actuales desde `GET /api/borradores/:id/revision`; PATCH cambia únicamente
esos campos, sin reponer stock ni cambiar código. API y controles disponibles en sandbox y producción.

«Eliminar captura» requiere dos toques y conexión. DELETE de esa misma ruta deja
el UUID con `estado_analisis = descartado`, stock/precio cero; con código conserva su foto (#439). Retiene el
UUID para que un POST retrasado no la reviva. No aparece en revisión ni etiquetas.
Sin código, el archivo de R2 se borra después de quitar su referencia; análisis y correcciones
no reabren un descarte. El handler comprueba identidad y ventana de 24 h en las
mutaciones; rechaza eliminar piezas con venta o publicación. No hay migración nueva.

La computadora detecta cambios de precio contra su marca de impresión y envía una
etiqueta nueva con el mismo código. Reemplazar la anterior. Una eliminación no puede
retirar papel ya enviado a la impresora: descartar esa etiqueta físicamente. Precio
y condición locales sobreviven sin red; una eliminación fallida conserva la foto
para reintentar con conexión.

## Captura por UPC desde el manifiesto (Issue #365)

Lo que viene en el manifiesto del proveedor no pasa por foto ni análisis: `/escanear` lee el
UPC, el servidor saca nombre (traducido una vez por UPC), categoría y precio de Target de la
tabla `manifiesto`, y `precio_lista = precio_usd × config.tipo_cambio`. Guardar usa el mismo
alta que la captura sin foto: pieza `listo`, `ED-`, a `/etiquetas`. El precio nunca lo manda
el cliente. Cada escaneo es una pieza nueva (subirle stock a una pieza ya impresa no imprime
etiquetas nuevas). La tabla se llena con `tools/importar_manifiesto.py`. Detalle y decisiones:
[PLAN-MANIFIESTO-UPC.md](PLAN-MANIFIESTO-UPC.md).

## Etiquetas desde el celular en /inventario (Issue #440)

La AE240 se maneja por Web Bluetooth (Chrome de Android) con la misma `etiquetera.js` (fff0/fff2 + TSPL; no cambia el
protocolo ni la calibración). iPhone queda fuera: Safari no tiene Web Bluetooth. Isaac decidió el 23/10 que los
**capturistas también imprimen desde su celular**, también en el host `captura.viste.com.mx`. Se reconstruyó sobre
/inventario (el PR #443, hecho para /escanear, queda reemplazado): el motor es el mismo de la PC (`imprimir-lote.js`),
la pestaña Imprimir y el chip de impresora funcionan igual, y la impresora se conecta también desde Capturar.

- **Calibración.** Vive en `config` (corrimiento y ancho de barra, Issue #89). `etiquetera.js` la pide a
  `GET /api/calibracion`, que devuelve solo esas dos claves (el host del celular no lee el resto de `config`);
  `localStorage` queda como copia para imprimir sin red. El celular nunca calibra: `PUT /api/calibracion` sigue siendo
  de la computadora.
- **No imprimir doble.** El estado «impresa» era `localStorage` de cada navegador. La migración 049 crea
  `etiquetas_enviadas` (una fila por pieza: precio, precio de lista efectivo, nombre y talla que dice la etiqueta, hora
  y origen `pc`/`celular`; no guarda el grado). Antes de mandar una pieza, el motor (manual o automático, PC o celular)
  la **reclama** con `POST /api/etiquetas/enviadas`: una sola sentencia `insert … on conflict do update where` con todas
  sus condiciones decide, y `changes` dice quién ganó (el batch no protege lecturas anteriores ni aborta con cero filas,
  por eso no hay lectura previa). El primero imprime; el otro la omite, lo dice y adopta la marca. Vuelve a poder
  reclamarse si lo que dice la etiqueta cambió (misma regla que `etiquetaVigente`: precio, tachado, nombre, talla) o si
  la impresión es explícita: `reimprimir` (Reimprimir de Buscar y de la ficha, +1 de existencia, reetiquetar tras juntar),
  la fila ya impresa que se elige en la lista, o el cambio solo de grado en mercancía general. Reescanear una pieza ya
  reclamada con la etiqueta igual no imprime otra vez; +1 imprime 1 etiqueta de la unidad nueva (Sumar N, #474: un ajuste de N y N etiquetas).
  La preparación (`POST /api/etiquetas`) devuelve `etiqueta_version`; el reclamo de una pieza puede exigir que siga igual.
  **Una llamada por lote (#492).** `POST /api/etiquetas` con `reclamar: true` (+ `reimprimir`, `origen`) prepara y reclama
  en la misma petición, exigiendo la `etiqueta_version` que acaba de leer, y responde `{ piezas, reclamadas, ahora, marcas }`
  (sin `reclamar` sigue devolviendo la lista). `imprimir()` reclama así el tramo de hasta 100 antes del bucle BLE; solo las
  de grado distinto o elegidas de la lista, que dependen de la marca local, piden una segunda llamada con `reimprimir`. Lo reclamado que
  no llega a mandarse (corte, alto, pieza cambiada) se libera al terminar, y queda en `localStorage` bajo un candado web para que la
  siguiente apertura de la página lo suelte si ésta se cerró a media tanda. Preparar ya exigía red: sin red no se imprime
  ni una pieza suelta.
- **Si no sale.** Si la impresora falla o se detiene, el motor **libera** su propio reclamo (`DELETE` con
  `etiquetas_en: { id: ahora }`, obligatorio: la fila se borra solo si sigue siendo ESE reclamo, así un dispositivo nunca
  suelta el reclamo posterior de otro; sin `etiquetas_en` el servidor responde 400). `ahora` es la hora de ese reclamo,
  que el servidor devuelve junto a `reclamadas` (no se relee de `marcas`). La pieza vuelve a quedar pendiente. Una
  reimpresión forzada que falla, o un envío parcial (ya salió alguna etiqueta), **no** se liberan: las etiquetas pegadas
  siguen siéndolo y lo que falta se continúa como reimpresión, para que el reclamo lo siga cubriendo.
  «No salió desde aquí» actúa sobre la pieza y las siguientes **que mandó este navegador** (marca `propia`); lo que se
  adoptó de otro dispositivo (`propia: false`) se suelta desde el dispositivo que lo imprimió. Si la base no responde al
  liberar, el aviso lo dice. Si la página se cierra a medias, el reclamo queda y se recupera con «No salió desde aquí».
  Las piezas sin existencia (vendidas) no se listan y, si llegan a un lote, se saltan y se cuentan.
- **Una etiqueta, una unidad contada (#825).** `imprimir()` (el punto por el que pasan Imprimir, Buscar → Reimprimir, la ficha,
  Capturar y `/etiquetas`) compara, con la existencia fresca que devuelve la preparación, lo pedido más lo que ya salió en
  envíos cortados contra `stock`. Si lo pedido cabe, sigue como siempre. Si no, antes de mandar nada pregunta «¿Cuántas piezas
  hay?»: **«Hay N»** suma la diferencia con `POST /api/piezas/:id/existencia` (`fijar_a` + `esperado`, `motivo: 'entrada'`, folio
  idempotente, rastro en `conteo_ajustes`, sin `etiquetas` para no dejar una deuda #783 que las repita) y entonces imprime;
  **«Hay M»** imprime solo `M − ya salieron`; cerrar la hoja cancela sin imprimir ni sumar. Si la suma falla (existencia
  cambiada, sin permiso, sin red) no sale ninguna etiqueta. La automática, las deudas (topadas a `stock`) y las bandas
  (`sin_inventario`, sin existencia) quedan fuera; `imprimirEtiquetas` además nunca manda más copias que `pieza.stock`.
  La pregunta es la hoja de `/inventario` (`vista.preguntarExistencia`) o, en `/etiquetas`, su recuadro `#existencia-pregunta`; no
  usa `confirm()` nativo, que bloquea la sesión Bluetooth.
- **Sin red.** `localStorage` es respaldo: si el navegador reporta que no hay red (o `fetch` falla con `TypeError`) al
  reclamar, se imprime con la marca local y la siguiente carga de la lista la sube (también se suben las marcas de antes
  del registro). Solo para una pieza suelta: en un lote de varias, sin reclamo se detiene en esa pieza (la red pudo caerse justo
  después de preparar).
  Un tiempo agotado o un 5xx no cuentan como «sin red»: no se imprime a ciegas. Es el único caso en que dos dispositivos
  podrían coincidir. Tras el primer deploy, abrir Imprimir en la PC una vez siembra la base con sus marcas.
- **Capturas con foto en el celular.** Como en /escanear, la etiqueta sale sola al guardar (#464): una captura que nace
  `listo` con precio (manifiesto, ropa con precio) imprime al subir; una que se analiza espera con `GET /api/borradores/upc/:id`
  y imprime en cuanto queda `listo`; `error`, `pendiente` agotado o sin precio van aparte («Aparte, sin etiqueta»). Va por el
  mismo reclamo y se recuerda por captura en el teléfono (`inventario-autoimpresas`), así una subida repetida no reimprime.
  Una captura sumada a una pieza existente imprime 1 por unidad sumada (como +1). Sin impresora conectada queda «falta
  etiqueta» y la alerta del modo enfocado, también en el host del capturista. Una captura `listo` con UPC ya es vendible: su
  existencia se corrige por el ajuste auditado `POST /api/piezas/:id/existencia` (`fijar_a` + `esperado` = lo que se vio +
  renglón `correccion`); si cambió (venta, apartado, otro ajuste) responde 409 y se pide revisar en Buscar. La corrección de
  captura heredada (`PATCH /api/borradores/:id/existencia`) no escribe existencia absoluta en una pieza lista con UPC. Si la
  existencia sube y la etiqueta anterior ya salió (marca local, adoptada o de la base), salen las que faltan. El seguimiento
  del análisis usa `GET /api/borradores/:id/revision` (sirve también a FEP) y deja de preguntar ante 403/404.
- **Host del capturista (denegar por omisión).** Se agregan solo: `/inventario-imprimir.js`, `/imprimir-lote.js`,
  `GET /api/calibracion`, `POST /api/etiquetas` y `POST`/`DELETE /api/etiquetas/enviadas`. Siguen cerrados ahí:
  `PUT /api/calibracion`, `GET /api/etiquetas*`, `/etiquetas`, `/bandas`, calibrar y `/api/config`. El servidor exige
  rol de dueño, capturista o FEP y limita todo al propietario de quien pide (FEP solo sus piezas). El cajero y los demás
  roles no imprimen. La automática y las bandas siguen siendo de la PC.
- **Reconexión.** `reconectarEtiquetera()` usa `navigator.bluetooth.getDevices()` (solo Chrome reciente) al abrir
  /inventario en el celular; con la impresora apagada se rinde a los 8 s y queda el chip para conectar. Una sola
  conexión BLE a la vez: con la PC conectada a la misma impresora, el celular no podrá conectar.
- **Migración.** `migracion-049-etiqueta-impresa.sql` ya corrió en sandbox y producción el 23/10 (su número quedó
  salteado frente a 050–053; no se renumera).

## Cámara remota: la PC pide la foto y el celular la toma (Issue #444)

Un buzón por persona (`camara_remota`, llave primaria `correo`; PC y celular entran con la misma
cuenta). La PC crea la solicitud (`PUT /api/camara/solicitud`, UUID propio, reintento idempotente) y el
celular en `/camara-remota` sondea cada ~2 s solo con la pestaña visible (se apaga tras 60 min sin
solicitudes; Wake Lock si existe), la toma (`tomar`), sube la foto por el `POST /api/borradores` de
siempre (`solo_foto` sobre una pieza existente, o alta de pieza nueva) y cierra con `lista`. El
servidor **no cree** el `lista`: comprueba que la pieza del propietario tiene foto escrita desde que
se tomó la solicitud. `vencida` se deriva de `vence_en`, sin cron. `PUT` solo existe en el host de
la PC; `captura.viste.com.mx` solo ve `GET`, `tomar`, `lista` y `cancelar`. `solo_foto` sobre una
pieza inexistente crearía otra, por eso `PUT` y `tomar` verifican que la pieza exista y no esté
descartada.

Excepciones aceptadas por Isaac (22/10): la foto remota vive solo en memoria del celular y no pasa
por `cola-fotos.js` (la cola reprocesaría toda foto como pieza nueva); y repetir sobrescribe la
foto como «Retomar foto». Requiere red y hardware real (prueba física pendiente).

## Espejo de captura: PC y celular trabajan la misma pieza (Issue #775)

Una fila por cuenta (`espejo_captura`, migración 073, llave `correo`) con la tarjeta actual de Capturar (`estado`, JSON de
≤ 8 KB), una `version` entera y el `dispositivo` que la escribió. `GET /api/captura/espejo` la devuelve (versión 0 si no hay fila)
y `PUT` escribe `{version_esperada, estado, dispositivo}` con **una sola sentencia** (`insert … on conflict do update … where
version = ?`): `meta.changes` dice si aplicó; si no, 409 con la vigente. Responde en el host de la PC y en `captura.viste.com.mx`,
solo para la cuenta propia y los roles que abren `/inventario`. **Es solo un puntero**: nunca escribe inventario ni precios;
Guardar, foto, existencia y precio usan las rutas de siempre, que el servidor autoriza.

Cliente (`public/espejo-captura.js`, usado por `inventario-capturar.js`): cada aparato tiene un UUID en localStorage y publica la
tarjeta al cambiar (con 400 ms de retardo; nombre y precio al terminar el campo, no letra por letra). Una pieza por guardar
(`nueva`, `sin-registro`) viaja con su UUID de siempre, así que Guardar o subir foto desde cualquiera de los dos usa la misma
`id` y no duplica (`/api/borradores/upc` y `/api/borradores` son idempotentes por id). Una pieza ya registrada (`existente`,
`guardada`) viaja solo por su `pieza_id` y el otro aparato la recarga de D1. Se consulta cada 2 s solo con Capturar visible. Se
aplica una versión mayor de **otro** dispositivo; lo que uno mismo escribió (eco) nunca se reaplica ni se republica (se compara
contra lo último sincronizado). La primera lectura tras abrir o encender solo aplica si es de hace menos de 10 min. En 409 gana la
vigente. Interruptor por aparato (`espejo-captura-encendido`), encendido por omisión. La etiqueta la imprime el aparato que
guarda; el otro ve «Falta etiqueta» con su botón, y `capturaImpresa` sigue evitando repetir la misma captura en un aparato. La
foto de una pieza nueva subida desde el celular publica la pieza registrada (con `refresco`) para que la PC la vea con foto.
`/camara-remota` y «Pedir foto al celular» siguen como respaldo.

## Orden de entrega

1. Esqueleto: Worker desplegado, D1 creada, R2 creado, `GET /api/config` respondiendo. Probar el despliegue antes de escribir funcionalidad.
2. Captura en el teléfono: cámara continua, cola en IndexedDB, subida con reintento.
3. Análisis con `waitUntil` y la fila pasando de `pendiente` a `listo`. Incluye la prueba comparativa de modelos descrita abajo.
4. Cola del admin: revisión, edición, cálculo de precio y asignación a bin.
5. Etiquetas por lote con Code128 y la semana de ingreso.

Cada paso se prueba desplegado, con teléfono real, antes de pasar al siguiente.

## Prueba comparativa de modelos (parte del paso 3)

Se decide con las fotos de El Dolarón, no con benchmarks ajenos: mercancía americana de liquidación, fotografiada con teléfono, con luz de bodega, y con el precio en pesos como respuesta.

1. Fotografiar **20 piezas reales** variadas: ropa, hogar, electrónica, algo con caja y algo sin marca.
2. Correr las mismas 20 fotos por **`claude-haiku-4-5`** y por **Gemini Flash**, con el mismo prompt y el mismo esquema JSON.
3. Contar, por modelo, cuántas fichas habría que corregir a mano: nombre equivocado, categoría equivocada, o `precio_lista` que no se parece al precio real en México. Una corrección es una ficha, no un campo.
4. Anotar los dos conteos en el Issue #2, con las 20 fotos disponibles para repetir la prueba.

La prueba cuesta centavos. Gana el de menos correcciones; si empatan, gana el más barato. Solo si ambos dejan demasiada limpieza se sube a `claude-sonnet-5` y luego a `claude-opus-5`, repitiendo el conteo.

El modelo vive detrás de una sola función en `app/src/analisis.ts`, con el identificador en una constante. Cambiarlo es un archivo. **No se construye una capa de proveedores**: durante la prueba conviven dos implementaciones, y al terminar se borra la perdedora.

Repetir la prueba cuando cambie el proveedor de modelo o cuando la cola del admin empiece a pedir demasiada corrección.

## Fuera de alcance

Durable Objects, colas, framework de frontend, Vite, autenticación propia, catálogo público, integración de pagos, y cualquier cosa que guarde una segunda cantidad de existencias.
