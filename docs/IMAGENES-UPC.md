# Imagen de referencia al escanear

Issue #367. Extiende la captura del manifiesto de #365. No necesita volver a descargar
la hoja de Google: `manifiesto.tcin` ya identifica el enlace
`https://www.target.com/p/-/A-<TCIN>`.

## Flujo

1. `/escanear` conserva el texto leído, incluidos ceros iniciales. Solo la clave para
   buscar en el manifiesto ignora esos ceros, porque así se importó la hoja. La nueva
   captura guarda el texto original en `productos.upc`; no se reescriben filas antiguas.
2. Busca primero una pieza con foto en el catálogo de El Dolarón, aunque su stock sea cero (#513: enseña la que va primero).
   No consulta fotos de FEP ni modifica existencias.
   Si un UPC ya identificado y listo no está en la hoja, su identidad y precio de lista
   salen del catálogo del servidor. Una pieza con precio manual sin precio de lista
   conserva ese precio manual. El cliente nunca autoriza su propio precio.
3. Después busca una referencia del mismo UPC y TCIN en `imagenes_upc`. Un cambio de
   TCIN en la hoja invalida la referencia anterior sin tocar la foto propia.
4. Sin imagen guardada, el Worker abre el enlace Target del TCIN y lee `og:image`,
   `og:title` y `primary_barcode` de la página. El precio
   y el nombre de etiqueta siguen saliendo del manifiesto; el nombre original del
   proveedor se muestra junto a la imagen para revisarla.
5. «Confirmar imagen» registra usuario y fecha. Antes de ese toque no se reutiliza como
   confirmada. Si la página no declara UPC, lo indica para revisión manual. Un UPC
   declarado distinto se rechaza. La confirmación no crea inventario ni cambia stock.
6. «Continuar sin imagen», «Tomar otra foto» y «Subir foto» permiten seguir. La foto
   propia se guarda primero en IndexedDB, en la cola compartida con Fotos, con el mismo
   UUID en los reintentos. El código y la cantidad acompañan la foto. Un producto ya
   identificado en el catálogo o manifiesto conserva su identidad y precio sin otro análisis; uno desconocido sigue
   el análisis habitual de Fotos. Las fotos pendientes también aparecen en `/captura`.

El contador, el lector USB/Bluetooth y los formatos de cámara de #365 se conservan.
La imagen no detiene el guardado automático (#383): se confirma mientras la pieza sigue abierta.
Guardar explícitamente o escanear otra pieza puede guardar el inventario sin confirmar
una imagen. El escáner sigue abierto durante la búsqueda; una respuesta tardía no cambia
la ficha de otra pieza.

## Almacenamiento y permisos

La referencia URL queda en D1 con su TCIN, nombre original, UPC declarado y confirmación.
Desde la Fase 1 del Issue #413 (pedido de Isaac, 2026-10-21), confirmar o guardar un escaneo
con referencia confirmada copia la imagen a R2 en segundo plano (`waitUntil`). Solo acepta
el filtro existente de `target.scene7.com/is/image/Target/`, HTTPS, sin redirecciones,
con timeout de 10 s, máximo 6 MiB y content-type `image/*`.

La caché `imagenes-upc/<upc>/<hash-url>` evita descargar de nuevo, incluso al confirmar
antes de capturar; una reserva condicional en R2 evita descargas simultáneas y vence en
15 s si el Worker se interrumpe. Cada pieza de El Dolarón con ese UPC y sin foto recibe
`fotos/<id>.jpg` y su `foto_key`. Se conserva el content-type original. Catálogo público,
Mercado Libre y recortes usan esa foto por sus rutas habituales. Las fotos propias,
FEP y piezas descartadas se excluyen; no cambia nombre, precio, stock ni `estado_analisis`.
Una pieza llamada «Ropa» queda excluida de la cola que renombra prendas (`ropa_ia_estado = 'descartado'`).

No necesita migración adicional a la 045. Si falla la descarga o la copia, la confirmación
permanece y otro escaneo, reenvío o confirmación reintenta. El relleno de #413 usa el cron
existente cada 15 minutos: procesa hasta 20 referencias confirmadas por `confirmado_en`,
una descarga a la vez, y guarda el último valor procesado en `config.imagenes_relleno_hasta`.
Un fallo se registra y también avanza el cursor; esa pieza reintenta al escanear o confirmar.
Al ponerse al día solo consulta `imagenes_upc` y el cursor, sin recorrer productos.
La búsqueda de candidatas fuera del manifiesto (Fase 2) está en /admin («Buscar imagen»).
Isaac decide usar estas imágenes de otras tiendas o marcas para vender en línea.

Las rutas `/api/manifiesto/:upc/imagen` (GET/POST/PUT) y
`/api/manifiesto/:upc/imagen/catalogo` (GET) pasan por Access y el rol de captura existente.
El portal público no las sirve.
Los enlaces salen del TCIN guardado en servidor; no se aceptan URLs arbitrarias del cliente.

## Imagen oficial primero, foto de la tienda después (#513)

Decisión de Isaac del 26/12/2026: cuando la pieza tiene foto propia y además una imagen oficial confirmada, la oficial se enseña
primero y la de la tienda de segunda en todos lados, **menos en Mercado Libre**, donde sigue primero la propia (una publicación
tradicional con la imagen del fabricante se expone a denuncias de propiedad intelectual).

- **Nada se borra ni se mueve.** `productos.foto_key` y `fotos/<id>.jpg` siguen siendo la foto propia, y todo lo que ya la usaba
  (Mercado Libre, portadas, recortes, ropa con IA, frase de venta, cámara remota) queda igual. La oficial se elige al leer, con
  `OFICIAL_PRIMERO` de `app/src/foto-oficial.ts`.
- **Solo grado A**: una pieza con grado B, C o D enseña siempre la foto de la tienda, porque la oficial no muestra el defecto. Si cambia de
  grado, la foto cambia en ese momento, sin otra corrida.
- **Interruptor**: `/cm` › IA y Automatización › «Imagen oficial primero» (`config.foto_oficial_activo`, apagado por omisión). Apagado
  no evalúa piezas ni enseña la oficial; apagarlo después regresa todo a la foto propia sin otra corrida.
- **Cron**: `procesarFotosOficiales` revisa hasta 20 piezas cada 15 minutos y solo escribe `productos.foto_oficial` (migración 126): la URL de la
  imagen oficial si hay dos fotos; vacío si la foto de la pieza ya es la copia de la oficial o una imagen elegida en la web;
  `error:<fecha>` si no se pudo preparar, y se reintenta otro día. Lo confirmado después entra solo en la siguiente corrida. Si la
  imagen guardada es una miniatura (menos de 500 px) o no es JPEG ni PNG, la pide otra vez en JPEG de 1200 px; sin JPEG ni PNG, sigue
  primero la propia (WhatsApp y las vistas previas no aceptan WebP).
- **Cambios de referencia**: si el UPC, el TCIN, la URL o la confirmación cambian, la oficial deja de enseñarse en ese momento y la
  pieza se evalúa de nuevo. Retomar la foto cambia la segunda y no la primera.
- **Regresar a la propia**: en la ficha de la pieza, «Poner primero la foto de la tienda» (y de vuelta). Lo guarda `productos.foto_primero`, el cron
  no lo deshace y queda en el historial. Pide permiso de editar inventario.
- **Direcciones**: `/api/foto/<id>`, `/api/catalogo/foto/<código>` y `/api/marketplace/foto/<id>` dan la que va primero; con `?propia=1`,
  siempre la de la tienda. El catálogo agrega `foto_tienda` solo cuando hay dos y no manda el recorte (es de la foto propia).
- **Comparar con la pieza en la mano**: en la caja y en el conteo, tocar la foto cambia entre la oficial y la de la tienda; `/piso`,
  `/mercadolibre` y las secciones de recortes, portadas y ropa de `/admin` enseñan siempre la propia.
- **Caché**: el navegador guarda las fotos públicas un día y las del personal una hora. El catálogo usa otra dirección para la oficial y
  cambia luego; donde la dirección se arma a mano (carrito, apartados, mayoreo, WhatsApp) el cambio puede tardar ese tiempo.
- **Fuera de alcance**: buscar imágenes para más UPC (fase 2) y las piezas sin UPC.

## Buscar imagen en /admin (Fase 2, #413)

Cada tarjeta de El Dolarón sin foto (`foto_key = ''`), incluidas las de «Capturar sin foto»
y «Revisión del catálogo público», ofrece **Buscar imagen**. Primero guarda las correcciones
de nombre y marca: la consulta usa los datos guardados, junto al UPC si existe.
Es manual: una llamada a Gemini con `googleSearch` por clic, sin cron ni búsquedas
automáticas. Reutiliza el cliente de `analisis.ts`. Con `VERTEX_API_KEY` va por Vertex (con
pensamiento `LOW`); sin ella va por AI Studio con `GEMINI_API_KEY` o `GEMINI2_API_KEY` (modelo
`gemini-flash-latest`, sin ajuste de pensamiento). Sin ninguna de las tres llaves responde **503**
con un mensaje claro. La regla original de #413 de no usar AI Studio era por la cuota gratuita
agotada; ya no aplica desde que AI Studio corre con saldo prepagado (#904). Si la llamada falla,
la razón queda en `config.gemini_ultimo_aviso` (`{en, que: "buscar_imagen", status, mensaje}`,
una sola fila sobrescrita, sin URL ni llave; la misma fila avisa los fallos del precio por nombre
y de la búsqueda por UPC).

`POST /api/borradores/:id/imagen/buscar` toma hasta seis páginas únicas de
`groundingMetadata.groundingChunks[].web.uri`. El Worker sigue la redirección de Vertex
y lee `og:image` o `image` del JSON-LD `Product`, junto al título de la página.
**Nunca usa URLs escritas en el texto del modelo.** Devuelve hasta tres candidatas únicas
`{imagen, pagina, titulo, sitio}`; no las guarda en D1 ni descarga sus imágenes a R2.
Cada página tiene un plazo de 10 s y un máximo de 3 MB; se omiten páginas bloqueadas,
inválidas o sin imagen. Si no hay candidatas, sigue disponible tomar o subir foto.

La persona revisa la imagen y el enlace de origen y toca **Usar esta**.
`PUT /api/borradores/:id/imagen {imagen}` valida la URL elegida por el cliente y reutiliza
la descarga acotada de la Fase 1: HTTPS, sin usuario, contraseña ni puerto explícito,
10 s para toda la descarga, 6 MiB como máximo (cabecera y lectura real), respuesta 200 y
content-type `image/*`. Esta búsqueda permite hasta **tres redirecciones manuales**, siempre
con las mismas restricciones de URL; la referencia Target de Fase 1 sigue sin redirecciones.

Guarda `fotos/<id>.jpg` con su content-type original mediante put condicional en R2 y
`UPDATE ... WHERE foto_key = ''` en D1, solo para El Dolarón y sin piezas descartadas.
Una foto propia, incluso en vuelo, no se reemplaza; una pieza ya con foto responde **409**.
Si R2 se guardó pero falló el UPDATE, reenviar la misma URL permite completar D1 sin
reemplazar el objeto. No modifica nombre, marca, precio, stock ni `estado_analisis`.
Reinicia el recorte como al retomar foto y excluye «Ropa» genérica de la cola de renombrado.
La pieza entra a catálogo, Mercado Libre y recortes cuando cumple sus filtros habituales;
el siguiente escaneo del mismo UPC recibe esa foto desde `imagenGuardada`, origen `catalogo`.

Las dos rutas requieren Access y rol dueño o capturista, igual que corregir piezas en
`/admin`, con alcance de El Dolarón. FEP queda fuera (403 por rol o 404 por pieza ajena),
y los hosts vendedor y portal las deniegan por omisión (404). Sin dependencias ni migración.

Prueba con Vertex real (pendiente): buscar «BARK Flapper Lantern» y una pieza con UPC,
abrir sus fuentes, revisar que la imagen coincide y confirmarla. Verificar la foto en
catálogo/ML/recortes y en el siguiente escaneo, además de un resultado sin imagen o bloqueado.

## Consulta a Target y verificación humana

El Worker abre `https://www.target.com/p/-/A-<TCIN>` directamente, sin navegador ni servicio
aparte (se probó desde Cloudflare: 200 con imagen y título). Se identifica con su propio
user-agent, no envía cookies ni sesiones del personal y no sigue redirecciones. Solo consulta
un UPC cuando alguien lo escanea sin imagen guardada; después queda en caché en D1.

Muestreo del 2026-10-21: 17 de 28 TCIN al azar tenían página con imagen; los demás dan 404
porque Target ya no los lista. Para esos queda tomar o subir foto.

Target usa HUMAN («mantén presionado»). **No se resuelve automáticamente**: es una barrera
deliberada del sitio. Si la respuesta es 403/429 o trae el reto, el Worker deja de consultar
Target 30 minutos (por isolate) y la pantalla pide hacerlo a mano: «Ver producto original»
abre la página en el teléfono, la persona pasa la verificación, guarda la imagen y la sube con
«Subir foto». Si el bloqueo se vuelve frecuente, guardar la pausa en D1 y revisar el volumen.

## UPCitemdb (#718)

Segunda fuente de imagen por UPC, sin raspar Target: `GET https://api.upcitemdb.com/prod/trial/lookup?upc=<upc>`
(JSON, plan gratuito sin llave: 100 consultas al día y 429 en ráfagas). Se acepta solo si `items[0].upc` o
`items[0].ean` coincide con el UPC pedido (ignorando ceros iniciales). Toma la primera imagen
`target.scene7.com`. Solo entran solas las imágenes de target.scene7.com; otras fuentes quedan para «Buscar imagen» en /admin (decisión pendiente en #718). Timeout de 10 s, una consulta a la vez.

- **Cron de 15 min** (después del relleno de referencias): hasta 5 UPC únicos por corrida, con 10 s entre
  consultas, de piezas de El Dolarón `listo` sin foto y con UPC, `stock > 0` primero y luego las más recientes.
  Las que ya tienen referencia confirmada de Target las atiende el relleno de #413.
  - UPC **en el manifiesto** con imagen scene7: `imagenes_upc` con el TCIN de la hoja (`confirmado_por = 'sistema'`)
    y copia por `guardarImagenComoFoto`. Si `model` difiere del TCIN, se usa el de la hoja y queda un aviso en consola.
  - UPC **fuera del manifiesto**: descarga acotada de Fase 2 (3 redirecciones, 6 MiB,
    `image/*`) y `fotos/<id>.jpg` con put condicional en R2 y `UPDATE ... WHERE foto_key = ''` para todas las piezas
    de El Dolarón con ese UPC sin foto. No pasa por `imagenes_upc`.
  - Nunca toca fotos propias, FEP, descartadas, nombre, precio, stock ni `estado_analisis`.
- **Al escanear**: si Target falla (reto, 403/429, pausa, 404, sin imagen), prueba UPCitemdb antes del mensaje de
  verificación manual. Solo una imagen scene7 con UPC coincidente se responde, con la misma forma que la de Target.
  Aplica a UPC del manifiesto; los de fuera los cubre el cron.
- **Presupuesto**: un contador en `config.upcitemdb_consultas_<AAAA-MM-DD>` (atómico; escaneo y cron
  lo comparten; el contador de días anteriores se borra), con tope de 50 para el cron y de 95 para el escaneo (#965). Un 429 o un error detiene la corrida sin marcar nada y no gasta consulta.
- **Sin resultado**: UPC sin coincidencia ni imagen, o cuya copia falló, queda en `config.upcitemdb_sin_<upc>`
  (fecha) y no se vuelve a consultar durante 30 días. No necesita migración.
- **Subir al plan DEV** ($99/mes, 20,000 al día, llave en `/prod/v1/`): cambiar el endpoint, enviar la llave desde una
  variable de entorno (nombre propuesto `UPCITEMDB_KEY`, secreto de Worker; no existe ni está en `wrangler`) y subir
  los presupuestos y el lote en `app/src/imagenes-upc.ts`. Requiere decisión de Isaac.
- **Prueba en producción pendiente**: que `api.upcitemdb.com` responda desde Workers y un escaneo real con Target
  bloqueado. Si bloquea a Workers, la alternativa es el mismo relleno como script local en la PC de la caja.

## Consulta de UPC fuera del manifiesto (#965)

Cuando `GET /api/piezas/resolver?q=<upc>` no encuentra pieza propia ni renglón en `manifiesto` ni pieza ya identificada
en el catálogo, el Worker pregunta a UPCitemdb (mismo endpoint de prueba, sin llave) y, si el resultado es confiable,
inserta el UPC en `manifiesto` con `origen = 'upcitemdb'` (migración **093**, columna `origen`, por defecto `'hoja'`).
Desde ahí todo es el camino de manifiesto: traducción del nombre, precio con `calcularPrecio` sobre el precio en dólares
por `tipo_cambio`, candado de precio, revisión antes de imprimir, sin foto a mano. Solo consultan las cuentas de El Dolarón
(FEP no cambia). No se consulta desde otras rutas: guardar una captura ya encuentra el renglón.

- **Confiable** = `code` OK, `upc`/`ean` igual al escaneado (ignorando ceros iniciales), una imagen `target.scene7.com`
  que pase `imagenValida`, título y una oferta cuyo comerciante sea Target con precio mayor a cero.
- **Precio de lista en dólares** (`precioListaUsd`, un solo lugar): el `price` de la oferta de Target, su precio vigente
  (decisión de gerencia del 27/11, Issue #965); no se usa `list_price`.
- **TCIN**: `model` si son de 1 a 12 dígitos; si no, queda vacío (la imagen se guarda igual y no se muestra enlace a Target).
- **Imagen**: la que devolvió la misma consulta se guarda en `imagenes_upc` como referencia de sistema; no hay segunda
  petición externa y la pieza recibe la foto al guardarse, como las de manifiesto.
- **Falla = flujo de hoy**: sin resultado, UPC distinto, sin imagen scene7, sin oferta de Target, sin presupuesto, 429, otro
  estado que no sea 200, tiempo agotado (4 s) o error al guardar devuelven 404 «sin registro» (foto o «Buscar en internet»).
  Un resultado no confiable deja la marca de 30 días `upcitemdb_sin_<upc>`, que el escaneo también respeta.
- **Presupuesto**: un solo contador por día (UTC) pero dos topes, para que el escaneo tenga prioridad: el relleno del cron
  se detiene en 50 y el escaneo (UPC nuevo y respaldo de imagen) llega a 95, de las 100 del plan de prueba. Un 429, una
  respuesta que no es 200 o `EXCEED_LIMIT` devuelven la consulta al contador (también en el cron). Estas constantes
  (`PRESUPUESTO_RELLENO_UPCITEMDB`, `PRESUPUESTO_ESCANEO_UPCITEMDB`, `TIEMPO_ESCANEO_UPCITEMDB_MS`) son un límite real del
  proveedor y hay que ajustarlas con el uso: `/cm` muestra el consumo del día.
- **Hoja manda**: `tools/importar_manifiesto.py` reemplaza el renglón `upcitemdb` cuando el UPC aparece en la hoja, aunque
  los campos coincidan, y lo marca `hoja`; la inserción del escáner nunca pisa un renglón de la hoja
  (`on conflict do nothing`). El importador no borra renglones.
- **Activación**: correr la migración 093 antes del deploy (comandos en su encabezado). Sin ella el escáner sigue como hoy
  (la consulta no puede guardar el renglón) y el importador falla al leer `origen`.
- Requiere prueba física en tienda: escanear con celular y con lector en la PC un UPC fuera de la hoja que UPCitemdb conozca
  (tarjeta con nombre, precio e imagen, sin pedir foto) y uno que no conozca (tarjeta «sin registro»).

## Activación (Isaac)

1. La migración 044 y el manifiesto de #365 deben estar presentes.
2. Ejecutar la migración **045** antes del Worker, primero en sandbox y luego en producción.
   Los comandos exactos están en `app/migracion-045-imagenes-upc.sql`. Es aditiva y
   compatible con el Worker anterior.
3. Desplegar el Worker correspondiente. No hay secretos ni servicios que configurar.
4. Probar el ejemplo de Isaac, otro UPC con cero inicial y un TCIN que ya no exista. Validar
   confirmación, segundo escaneo sin llamada externa, cambio de TCIN, fallback de foto y
   recuperación sin conexión. Lector/cámara/impresora físicos siguen pendientes de prueba.

## Comprobaciones locales

Desde raíz: `python tools/validate_assets.py`.
Desde `app/`: `npm test`, `npm run typecheck`, `npm run db:local` sobre una base nueva.
Los tests HTTP/SQLite con fetch simulado verifican grounding → página → imagen (incluido
JSON-LD), exclusión del texto del modelo, 503 sin Vertex, límites y redirecciones,
confirmación con R2 condicional y carreras con fotos propias, además de fuente cambiada,
roles/host, datos inválidos, código original y reintento sin reponer stock; los tests de la pantalla
verifican conservación del código, confirmación explícita y foto retenida ante fallo.
