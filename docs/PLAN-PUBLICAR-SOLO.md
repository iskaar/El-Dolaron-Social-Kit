# Publicar solo: fotos profesionales, feed de productos y piloto automático de Mercado Libre

Issue #886 · 22/11/2026 · Estado: **diseño del Proyecto 1 aprobado por Isaac el 22/11/2026**; la implementación va en
sus Issues hijos. Este documento no demuestra que algo ya esté implementado.
Este documento detalla el Proyecto 1 (fotos). Los Proyectos 2 a 5 tienen aquí solo su alcance; cada uno
tendrá su propio diseño antes de construirse.

## Qué pidió Isaac y por qué

«What I need is to have a tool that lets us automatically publish our products» (22/11/2026). Quiere que las
piezas salgan a Mercado Libre y a otros canales sin que alguien arme cada publicación, con fotos que se vean
profesionales: la IA **no genera el producto**, cambia el fondo y lo deja nítido; una segunda imagen muestra
sus características principales. Aparte pidió un precio más exacto.

El porqué: hoy publicar es un trabajo a mano por pieza y la foto de anaquel no vende en línea. El 30/10 (#628)
Isaac rechazó los recortes crudos («hideous») y aprobó las portadas hechas con IA imagen-a-imagen («love it»);
aquello se hizo a mano con agentes y créditos de Higgsfield.

## Línea base (producción, solo lectura, 22/11/2026)

| Paso | Piezas |
|---|---|
| Vendibles en línea (`VENDIBLE`: Soledad o sucursal) | 2,794 |
| …con imagen oficial ya limpia (`recorte_estado = 'original'`, todas con UPC) | 790 |
| …con foto propia de anaquel | 2,004 |
| Publicables en Mercado Libre (`PUBLICABLE`: existencia en Soledad) | 2,662 |
| …precio de tienda ≥ $275 (umbral de `MERCADOLIBRE-ESTRATEGIA.md`) | 121 |
| …de esas, ya vivas en Mercado Libre | 30 |
| …de esas, con código de barras | 41 |
| …de esas, con confirmación en piso (#724: stock ≥ 3 o escaneada) | 7 |

- Mercado Libre: 61 activas, 33 pausadas, 20 en error (14 «GTIN obligatorio», 5 foto < 500 px), 4 ventas en total.
- Solo 23 piezas con existencia no tienen foto: falta calidad, no fotos.
- La app ya propone categoría, ficha, precio y diagnóstico de foto (`preparar` en `mercadolibre.ts`); una persona
  revisa y toca publicar. Volver automático ese toque publicaría entre 4 y 7 piezas con las reglas de hoy.

## Metas

1. Toda pieza vendible con foto de anaquel tiene una portada de estudio (fondo blanco, cuadrada, 1200×1200)
   sin que nadie la edite.
2. La portada es **la misma pieza**: mismo texto, logos, color y forma. Lo que no pasa la comprobación no se publica solo.
3. El costo por imagen se mide con datos reales y tiene un tope diario que Isaac controla.
4. El personal ve una lista corta de lo que necesita foto nueva, en vez de descubrirlo al publicar.

## No-metas (de este proyecto)

- Cambiar lo que muestran el sitio y el portal. Siguen con su foto o recorte; el feed (Proyecto 2) decidirá.
- Publicar en algún canal. Este proyecto solo deja la foto lista.
- Traer imágenes oficiales de otras tiendas (#513 sigue aparte) o pasar por IA las 790 que ya son oficiales.
- Subir de resolución o «mejorar» fotos que no muestran bien la pieza: esas se retoman.

## Anti-metas (sería un fracaso aunque funcione)

- Una portada que muestre algo que la pieza no es: texto inventado, partes agregadas, otro color.
- Gasto sin tope o sin registro, o una imagen ya pagada que se pierde.
- Reemplazar o borrar la foto original, o borrar sin que una persona lo decida las portadas hechas a mano en #628.
- Que una falla del proveedor de imágenes frene la captura, la caja o el inventario.

## Restricciones

- `app/AGENTS.md`: sin dependencias ni servicios nuevos; migración nueva y aditiva; D1 es el maestro; no tocar
  stock, precio ni `estado_analisis`.
- La app ya tiene `VERTEX_API_KEY`, un cliente de Gemini (`consultarGemini` en `analisis.ts`), el binding
  `IMAGES`, R2 `FOTOS` y el cron de 15 minutos. Se reutilizan.
- Un Worker no tiene canvas: no puede dibujar texto sobre una imagen sin una dependencia o un servicio nuevo.
- Mercado Libre castiga texto, precio o logos en la **portada** (`poor_quality_thumbnail`). Si admite texto en
  fotos secundarias en México no está confirmado.
- En Mercado Libre la portada solo cuenta en publicaciones tradicionales: con un producto de catálogo elegido,
  `publicar` no sube fotos propias. En #628 ninguna de las 8 piezas con UPC tuvo coincidencia real de catálogo,
  así que casi todo sale tradicional. La portada sirve además al feed.
- El deploy y las migraciones remotas las corre Isaac. El sandbox sí lo puede desplegar el agente.

## Caminos considerados

| Camino | Qué es | Alcance hoy | Por qué sí o no |
|---|---|---|---|
| A. Piloto automático de ML | La pieza se publica sola al cumplir foto, código y piso | ~90 piezas | Poco trabajo, reutiliza todo; no alcanza al 95 % barato |
| B. Feed de productos | Lista al día que leen Meta, WhatsApp y Google | ~2,800 piezas | Sin comisión ni piso de precio; pide conectar un catálogo de Meta |
| **C. Los dos** | Comparten la foto y la comprobación de «lista» | Todo | **Elegido por Isaac el 22/11** |

Orden acordado: 1 fotos, 2 feed, 3 piloto automático de ML, 4 precio. El 22/11 Isaac añadió las reglas de precio
con datos (Proyecto 5); su primer ladrillo (#637, guardar visitas) puede avanzar en paralelo porque solo lee.

## Proyecto 1: fotos profesionales

### Qué produce

- **Portada publicada**: `extras/{id}/01.jpg` en R2, JPEG 1200×1200, fondo blanco. Es la convención de #589:
  Mercado Libre ya sube `extras/` antes de la foto propia y usa la primera como miniatura, sin leer ningún estado.
  Por eso **solo una portada aprobada llega a `extras/`**.
- **Portada en espera**: lo que el modelo generó y todavía no está aprobado vive en otra llave
  (`portadas/{id}.jpg`), fuera de `extras/`.
- **Estado en D1** (migración aditiva, siguiente número libre), con un índice parcial para la cola como el de recortes:
  - `portada_estado`: `null` pendiente, `lista`, `revisar`, `retomar`, `oficial`, `error`.
  - `portada_origen`: `ia` o `manual`.
  - `portada_fecha` y `portada_revision` (JSON con `problemas`).
- La foto original (`foto_key`) no se toca nunca.

### Flujo (cron de 15 minutos, apagado por omisión)

1. Si `config.portadas_activo` no es `'1'` o el tope del día se agotó, salir.
2. Tomar pocas piezas `VENDIBLE` con `portada_estado is null`, **las más caras primero**. Es el mismo universo
   del feed; incluye piezas que solo están en una sucursal.
3. Sin generar ni gastar:
   - `recorte_estado = 'original'` **y** referencia confirmada en `imagenes_upc` para su UPC → `oficial`. Ya es una imagen de estudio; no se pasa por IA.
     `original` solo no basta: el botón «original» de `/admin` también lo pone sobre una foto de anaquel (#888, revisión del 22/11/2026).
   - Ya existe `extras/{id}/01.jpg` (las portadas hechas a mano en #628, unas 48) → `lista`, origen `manual`.
4. Generar: una llamada al modelo de imagen de Gemini por Vertex con la foto original y una instrucción fija:
   foto de estudio sobre blanco puro, cuadrada, mismo producto, sin cambiar texto, logos, color ni forma, sin
   inventar partes, sin manos, ganchos ni etiquetas de precio de la tienda. El resultado se guarda de inmediato
   en `portadas/{id}.jpg`: una imagen pagada no se pierde por un fallo posterior.
5. Comprobar fidelidad: una llamada a Claude con la original y la portada **a resolución completa** (no la
   miniatura de 512 px que usa la revisión de recortes: aquí hay que leer letras). Responde `ok`, `problemas`
   y si el defecto viene de la foto original (pieza tapada, etiqueta de precio pegada sobre el producto, foto
   equivocada o muy borrosa).
6. Resultado:
   - `ok` → `lista`, origen `ia`, y la imagen pasa a `extras/{id}/01.jpg` con put condicional. Mientras
     `config.portadas_aprobacion` sea `'1'` (así arranca), en vez de eso queda en `revisar` con veredicto `ok`
     para que una persona la apruebe con un toque.
   - No `ok` por la generación → un solo reintento con los problemas en la instrucción; si vuelve a fallar, `revisar`.
   - No `ok` por la foto original → `retomar`.
   - Falla del proveedor o de cuota (incluida la 9422 de `IMAGES`) → salir sin marcar; la siguiente corrida
     retoma desde lo que ya está en `portadas/`. Otro error → `error`.
7. Si la pieza recibe foto nueva: con origen `ia`, la portada se borra y `portada_estado` vuelve a `null`
   (como `reiniciarRecorte`); con origen `manual`, la portada se conserva y la pieza pasa a `revisar`.

### Por qué arranca con aprobación humana

Diez piezas de piloto no dicen cada cuánto la comprobación deja pasar una portada mala. Con
`portadas_aprobacion = '1'` cada portada que la comprobación da por buena espera un toque humano; las que la
persona rechace miden ese error. Isaac lo apaga cuando el dato le dé confianza. Es condición para el Proyecto 3,
que publicará sin que nadie mire. Si el error es alto, se cambia a un modelo más fuerte para comprobar.

### Costo y control

- Cada llamada registra en el log los tokens que devuelve el proveedor (`usageMetadata`); el costo sale de esos
  tokens por la tarifa pública. Hoy la app no registra tokens en ningún lado: es nuevo.
- Tope diario de imágenes generadas en `config` (propuesta: 100 al día), con contador atómico como el de
  UPCitemdb (`gastarConsultaUpcitemdb`).
- Encender, apagar, cambiar el tope y quitar la aprobación son filas de `config` que Isaac cambia con una línea
  de SQL documentada en la migración, igual que `recortes_activo`. Sin pantalla por ahora.
- Modelo y tamaño de la generación (#906), con la llave de AI Studio; ausentes = `gemini-3.1-flash-image` a 1K. Un valor
  fuera de lista cae a lo de siempre y deja el motivo en `config.portadas_ultimo_aviso`. Cada portada guarda cuál usó en
  `portada_revision` (`modelo`, `tamano`). `gemini-nano-banana-2.1` va por la API Interactions.
  - modelo: `insert into config (clave, valor) values ('portadas_modelo', 'gemini-nano-banana-2.1') on conflict (clave) do update set valor = excluded.valor;`
  - tamaño (`1K` o `2K`, con mayúscula): `insert into config (clave, valor) values ('portadas_tamano', '2K') on conflict (clave) do update set valor = excluded.valor;`
  - volver a lo de siempre: `delete from config where clave in ('portadas_modelo', 'portadas_tamano');`
- Estimación (fuentes de terceros, sin verificar en la página de Google): US$0.03 a US$0.10 por imagen según
  modelo y tamaño; con comprobación y ~25 % de reintentos, US$0.07 a US$0.15 por portada. Las piezas caras:
  menos de US$20. Las 2,004 con foto propia: US$140 a US$300, una vez. Con tope de 100 al día, a lo más ~US$15 diarios.

### Revisión humana

En `/admin`, junto a la revisión de recortes y con el mismo patrón (`rutaRecortesAdmin`):

- **Portadas por revisar** (`revisar`): original y portada lado a lado, con el veredicto y los problemas.
  Botones: Aprobar, Generar otra, Retomar foto.
- **Fotos por retomar** (`retomar`): lista con código y motivo, para que alguien tome la foto de nuevo.
- **Portadas listas recientes** (`lista`): para quitar una que salió mal. Botones: Rechazar (sale de `extras/`
  y vuelve a `revisar`), Generar otra, Retomar foto.

Roles y host: los de la revisión de recortes (Access, dueño o capturista, solo El Dolarón).

Implementada en #890 (`portadas-admin.ts`, rutas `/api/portadas`). Reglas que fija:

- **Con imagen oficial** (`oficial`): lista corta con «Generar portada», porque la marca puede estar mal (referencia de Target confirmada pero foto
  propia de anaquel). Las listas muestran las 30 más recientes de cada estado; no hay búsqueda.
- **Generar otra / Generar portada** no llama al modelo desde la petición: deja la pieza en la cola del cron (estado `null`), así el tope diario y las
  comprobaciones aplican. Con origen `ia` se borran la portada publicada y las de espera; con `manual` se niega.
- **Portada a mano** (origen `manual`): ninguna acción la borra. Rechazarla o retomar la foto la pasa de `extras/` a `portadas/{id}.jpg` (espera), de
  donde Aprobar la devuelve a `extras/` conservando el origen; una foto nueva tampoco la borra de la espera.
- Cada cambio es condicional al estado y a la `portada_fecha` que mostraba la pantalla: nadie aprueba una portada que no vio ni aplica dos veces lo
  mismo (409 y la pantalla se actualiza). Lo que sale de `extras/` se quita antes de tocar D1.

### Segunda imagen: tarjeta de características

Pedido explícito de Isaac. Tiene dos partes y va **después** del piloto de portadas:

1. **Características**: hasta cinco datos cortos y comprobables por pieza (qué es, cantidad o medida, talla,
   edad, material), guardados en D1. Fuente: la descripción del manifiesto si hay UPC; si no, lo legible en la
   foto y el nombre. Regla de #723: la IA no escribe nada que no conste en la fuente. Es el mismo dato que #723
   quiere para la descripción; se construye una vez y sirve a la tarjeta, al feed y a Mercado Libre.
2. **Tarjeta**: `extras/{id}/02.jpg`, la portada con esos datos al lado. Como el Worker no dibuja texto, la
   genera el mismo modelo de imagen con el texto exacto, y una segunda lectura comprueba que el texto de la
   imagen es idéntico al de D1; si no coincide, la pieza se queda sin tarjeta (sigue lista con su portada).
   Nunca es la primera foto.

Condición para mandarla a Mercado Libre: leer la regla oficial vigente de moderación de imágenes y observar una
publicación real con tarjeta como foto secundaria, en una pieza de bajo riesgo que Isaac elija. El diagnóstico
de #564 no sirve para esto: solo se llama como miniatura y su respuesta nunca se confirmó con la cuenta real.
Si Mercado Libre la modera, la tarjeta queda para los canales que la acepten.

### Piloto y criterio de salida

1. Implementar el flujo de portadas apagado y desplegarlo en **sandbox**. El sandbox ya tiene los secretos
   `VERTEX_API_KEY` y `ANTHROPIC_API_KEY` (nombres verificados el 22/11) pero no las fotos: su R2 no se copia.
   El agente copia a mano 10 fotos de producto de producción al R2 del sandbox (son fotos de mercancía, sin
   datos de personas) y crea o reutiliza sus piezas ahí.
2. Diez piezas variadas: caja, juguete suelto, prenda, cosmético, una con etiqueta de precio encima del
   producto y una con texto pequeño.
3. Entregar a Isaac una hoja de contacto (original, portada, veredicto de la comprobación) y el costo real por
   imagen calculado con los tokens registrados.
4. Isaac aprueba encenderlo en producción, ajusta la instrucción o lo detiene.

Sale bien si: Isaac aprueba al menos 8 de 10 portadas que la comprobación dio por buenas, ninguna de esas
cambia texto o logos, y el costo medido cabe en la estimación.

### Medición después de encender

Por semana: portadas `lista` / `revisar` / `retomar` / `error`, costo real, y cuántas que la comprobación dio
por buenas rechazó una persona.

### Issues hijos del Proyecto 1

| # | Qué | Depende de |
|---|---|---|
| 1a | Portada con IA: migración, cron, comprobación, tope y registro de costo (apagado) | — |
| 1b | Piloto en sandbox: 10 piezas, hoja de contacto y costo real | 1a |
| 1c | `/admin`: portadas por revisar, fotos por retomar y listas recientes | 1a |
| 1d | Características por pieza (parte de #723) y tarjeta | 1b aprobado |

### Queda al constructor

- Identificador exacto del modelo de imagen en Vertex y forma de la llamada (verificar en la documentación
  vigente y en sandbox que `VERTEX_API_KEY` puede usarlo). Si no puede, detenerse y escalarlo en el Issue.
- `consultarGemini` no sirve tal cual: no se exporta, fija el modelo de texto, corta a 22 s, agrega
  `thinkingConfig` y su tipo de respuesta no trae imagen ni tokens. Hay que parametrizarlo (modelo, plazo,
  respuesta) sin cambiar el comportamiento de quienes ya lo usan.
- `conClaude` manda siempre `image/jpeg`: si el modelo devuelve PNG hay que convertirlo antes de comprobar.
- Pedir la imagen ya cuadrada para depender lo menos posible de `IMAGES`.
- Tamaño de lote por corrida y si conviene la cola existente en vez del cron.
- Texto exacto de las instrucciones de generación y de comprobación; se afinan en el piloto.
- Nombres de columnas, índice, llaves y rutas, siguiendo los de recortes.

### Decisiones de Claude (Isaac puede corregirlas)

- La portada vive en `extras/{id}/01.jpg`; las de #628 se conservan como `manual`.
- Las 790 piezas con imagen oficial no pasan por IA.
- Universo `VENDIBLE`, orden por precio, tope de 100 al día, apagado hasta que Isaac apruebe el piloto.
- Arranca con aprobación humana de cada portada; Isaac la quita cuando confíe en la comprobación.
- Un reintento automático; después decide una persona.
- Encendido y tope por SQL, sin pantalla.
- Copiar 10 fotos de producto de producción al sandbox para el piloto.
- La comprobación de «lista para publicar» de este proyecto es solo la de la foto. La lista de «qué le falta a
  cada pieza» (código, piso, precio mínimo) se construye con el piloto automático de ML, que es quien la usa.
- La tarjeta la dibuja el modelo de imagen con lectura de comprobación; cuesta más o menos lo mismo que una portada.
- Sitio y portal no cambian en este proyecto.

## Proyecto 2: feed de productos (alcance; diseño propio después)

Una ruta pública de solo lectura en el host del portal que lista lo `VENDIBLE` con título, precio, existencia,
enlace a la ficha (`?pieza=`, #590), portada y características. Los catálogos de Meta (Facebook, Instagram,
WhatsApp, anuncios de catálogo) y Google la leen por su cuenta. Antes del diseño hay que verificar los requisitos
vigentes de cada uno en México. **Conectar un catálogo de Meta o de Google requiere autorización explícita de Isaac.**

## Proyecto 3: piloto automático de Mercado Libre (alcance; diseño propio después)

Sustituye al agente que publica desde el navegador (funciona, pero no se sostiene: es lento, depende de una
sesión abierta y Mercado Libre le pone CAPTCHA). `preparar` y `publicar` corren sin el toque humano para piezas
que cumplen todo; lo que no cumple sale en una lista de «qué le falta».

- **Confirmación en piso (regla de Isaac, #724): se conserva sin cambios.** Con menos de 3 existencias la pieza
  no se publica ni se reactiva hasta que alguien escanee su etiqueta en piso. Ese escaneo se vuelve el
  disparador: escanear publica.
- **Fotos de productos que ya están en Mercado Libre.** La API solo deja reutilizar fotos de un *producto de
  catálogo* (`catalog_product_id`); la app ya lo hace, pero una persona busca y elige. El piloto buscará el
  producto por código de barras exacto y publicará en catálogo solo: fotos y ficha oficiales, sin portada
  propia. Límite conocido: el 24/10 solo 27 de 337 UPC del inventario estaban en el catálogo de ML. Las fotos
  de publicaciones de otros vendedores no se copian: la API no las da y copiarlas arriesga una denuncia.
- **20 % debajo del mejor precio.** Con producto de catálogo ya existe (#871): precio de quien gana la buy box
  menos `ml_descuento_referencia`. Sin catálogo la API no deja buscar publicaciones ajenas (`/sites/MLM/search`
  responde 403 y no se usan scrapers, decisión del 6/10). El camino es publicar con el precio de respaldo y,
  ya viva, leer lo que ML da de esa publicación (`/suggestions/items/{id}/details`: precio sugerido y precio
  más bajo comparable) para ajustarla en el Proyecto 5. Falta comprobar con la cuenta real que ML responde.
- Validar antes con `POST /items/validate` (#557), tope de publicaciones por día y portada `lista` (o producto
  de catálogo) como requisito. La cuenta tiene pocas ventas y cada cancelación pesa en la reputación.
- **Avance implementado (#1064, 08/12/2026):**
  - **Portadas híbridas (Ruta 3)** en `app/src/portadas.ts`: revisor de Claude calibrado (no rechaza fondo blanco/sombra/encuadre), cola priorizada hacia mercancía general `stock ≥ 3` sin publicar en ML, búsqueda vía Google Search (`paginasParaImagen`) + validación con Claude para marcas propias/genéricas (respaldo con Gemini IA para marcas con licencia o cuando Google falla) y mejora/reencolado automático de fotos `oficial` `< 500 px`.
  - **Portada en publicaciones vivas (#894)** en `app/src/ml-portada-viva.ts`: apagada por omisión; las marcadas por la foto van primero, también en la cola que genera portadas.
  - **Publicador en lote** en `/mercadolibre` (`POST /api/ml/lote/vista` y `POST /api/ml/lote/publicar`): vista previa y publicación controlada por gerencia (precio mínimo editable, default $100; tope 1–15), sin despausar pausadas, con catálogo exacto por UPC (`product_identifier` + `buy_box − 20 %`), validación previa `POST /items/validate` (#557), y rechazo limpio sin inventar atributos.

## Proyecto 4: precio más exacto (implementado, #1067)

Línea base de 30 días (08/12/2026, 3,004 capturas): del manifiesto, 28 % corregidas (`0.84×`). De UPC fuera del
manifiesto: 171 de 910 sin precio de lista (19 %) y 50 % corregidas (`0.70×`). Solo foto: 120 de 304 sin precio
de lista (39 %) y 31 % corregidas (`0.72×`). Razón real medida (`precio / precio_lista`) entre 36.4 % (`accesorios`)
y 46.0 % (`despensa`), con toda la configuración todavía en `50 %`.

- **Precio vigente real desde la captura (`analisis.ts`, `worker.ts`):** las instrucciones piden precio real
  de venta actual en México (y EE.UU. vigente como respaldo en USD, sin usar MSRP ni precios tachados).
  Con Claude en modo `solo_foto` y web activa, se encola `tipo: 'precio'` en `BUSQUEDAS` (sin tope de 30 s) o se
  busca por nombre inline; en UPC fuera de manifiesto con nombre seguro (`≥ 0.7`) y sin precio, corre un segundo
  intento por marca + nombre. En ambos casos los ejemplos de Isaac se filtran priorizando marca y categoría.
- **Calibración en `/cm` (`cm.ts`, `cm.js`):** cada porcentaje `pct_<categoria>` muestra el % real promedio de
  los últimos 30 días, cuántas piezas se capturaron y cuántas se corrigieron.
- **Neto real y bandas muertas en Mercado Libre (`mercadolibre.ts`, `mercadolibre.html`):** en lote tradicional,
  usa `precio_lista − ml_descuento_referencia` (o respaldo por nombre si falta `precio_lista`), esquiva bandas
  muertas de envío 2026 (`$299–$318` → `$320`, `$499–$508` → `$510`) y respeta el piso de neto estimado `≥ 60 %`
  del precio de tienda; en `/mercadolibre` muestra neto estimado y avisos de banda muerta. Meta: que las piezas
  fuera del manifiesto necesiten a una persona en mucho menos del ~60 % de los casos.

## Proyecto 5: reglas de precio con datos (alcance; diseño propio después)

Pedido de Isaac (22/11): usar los datos de nuestras publicaciones para bajar precios con reglas, por ejemplo
«200 visitas y ninguna compra → descuento» o «tantos días en el portal → baja el precio».

- **Qué se puede leer de ML:** visitas por publicación (`/items/visits`), ventas (ya están en `ml_ventas`),
  calidad y competencia en catálogo (#563), precio sugerido y más bajo comparable (`/suggestions`). Hoy la app
  no guarda visitas: es el Issue #637, abierto.
- **Qué se puede hacer por API:** descuento individual por `seller-promotions` (5 % a menos de 80 %, hasta 14
  días). Es la vía que ML acepta; bajar el precio editándolo puede pausar la publicación por «cambio inusual».
- **Tamaño real de los números:** el 30/10 toda la cuenta tuvo 30 visitas únicas en 7 días con 35 publicaciones,
  y la más vista tuvo 7. Con ese tráfico «200 visitas» tarda meses: los umbrales deben salir de los datos, y
  una publicación sin visitas necesita mejor foto y ficha, no descuento.
- **Antigüedad en tienda y portal:** de 2,665 piezas publicables con existencia, 1,333 tienen más de 30 días
  desde su primera captura (unos $363 mil a precio de etiqueta). La fecha es la de la primera captura, así que
  exagera en productos que se resurten. Bajar el precio por antigüedad toca la etiqueta impresa: decidir si la
  rebaja es solo en línea o también en tienda es de Isaac y va en el diseño de este proyecto.
- **Primer ladrillo, independiente del resto:** #637 (guardar visitas a diario) y una comprobación de solo
  lectura con la cuenta real de qué devuelven `/items/visits` y `/suggestions` para las 61 publicaciones activas.
  Sin ese dato no se pueden fijar umbrales.
- Toda rebaja automática lleva piso (no bajar de un porcentaje del precio de tienda sin aprobación en `/avisos`)
  y registro.
- **Decisiones de Isaac (22/11) para este proyecto:**
  - En tienda, la rebaja se muestra con una **segunda etiqueta** pegada a la pieza; la etiqueta original no se reimprime.
  - Lo viejo que no se mueve tiene prioridad de venta, pero **antes que liquidarlo** se ofrecen «recompensas»:
    Dolarones extra a quien lo compre. Queda por definir en el diseño si la recompensa es solo para el socio que
    compra o también para quien lo vende, y revisar que las bases vigentes de Dolarones lo permitan.

## Fuera del programa

- Facebook Marketplace desde un perfil personal: no tiene API (#726).
- Scrapling: se probó y se retiró en #367; no corre dentro del Worker.
