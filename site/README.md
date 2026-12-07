# Sitio público de El Dolarón

HTML y assets estáticos en `public/`, servidos por el Worker `el-dolaron-web` mediante [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/get-started/). Desde el Issue #671 el Worker es «assets + script»: `src/worker.mjs` solo se ejecuta primero para `/` y `/g/*` (`run_worker_first`) y el resto lo siguen sirviendo los assets. Reutiliza Wrangler de `app/`; no requiere instalar dependencias ni compilar.

Para datos de contacto y condiciones vigentes, prioriza `app/src/legal.ts` sobre el plan histórico de marketing. WhatsApp: **444 543 7754**; teléfono fijo: **444 854 5980**. El monedero existente está en https://dolarones.eldolaron.com/.

## Secciones

- **Cabecera e-shop, portada dinámica y pasillos** (Issue #1008, `aparador.js` + `catalogo.js`): franja de confianza arriba, cabecera fija con buscador global con sugerencias en vivo y botón de carrito (con barra de progreso hacia envío gratis de $1,000 en el modal). La portada incluye atajos directos por presupuesto (`Hasta $50` a `$200 o más`) y un aparador de 2 carriles (`aparador.js`, cinta horizontal en celular, pausable y con `assets/pila.webp` como respaldo sin JS) que abre la ficha vía `dolaron:ver-pieza`. Debajo, pasillos visuales de los 12 departamentos conectados al filtro del catálogo. Prueba del aparador: `node tools/check_site_aparador.cjs`.
- **Lo nuevo en tienda** (`#catalogo`, `catalogo.js`): consume `GET https://dolarones.eldolaron.com/api/catalogo?categoria=<clave>&q=<texto>&despues=<cursor>` (precios en centavos; CORS permite https://eldolaron.com), permite buscar en todo el catálogo vendible y abrir cada pieza en una ficha accesible (Issue #645): foto 4:5 con zoom por gestos (doble toque, pellizco, arrastre), precio y ahorro, «Disponible hoy», línea de apartado/envío y barra fija con «Comprar ya» (enlace al portal con la pieza en la URL), «Agregar al carrito» y el enlace «¿Dudas? Pregunta por WhatsApp» (`Quiero producto ED-…`); desde #681 «Lo quiero» ya no es botón de la ficha (las tarjetas conservan su botón, que abre la ficha). **Carrito (#681):** botón «Carrito (n)» fijo arriba a la derecha del catálogo y hoja con las piezas. El carrito es una lista de códigos en el `localStorage` de eldolaron.com (clave `carrito-dolaron`, tope 10, una unidad por código), sin cuenta ni sincronía con el del portal ni entre dispositivos; al abrirlo se revisa cada pieza con `GET /api/catalogo?codigo=` (las vendidas salen como «Se vendió», no suman y se quitan al cerrar). «Comprar ya» y «Apartar todo» abren `https://dolarones.eldolaron.com/?carrito=ED-1,ED-2`: el portal suma esas piezas a su carrito y abre el resumen (con el registro de #647 si no hay sesión). Ahí se apartan: el sitio nunca crea pedidos ni decide precio o existencia. Mide `carrito_agregar`, `comprar_ya` y `carrito_apartar` (origen `sitio`, una por pieza al tocar «Apartar todo»). El carrito de `catalogo.js` es copia deliberada de `app/public/carrito.js` y `tools/check_site_catalogo.cjs` falla si se separan (reglas, tope, clave y `?carrito=`). `APARTADO`, `ENVIO_COSTO`, `ENVIO_GRATIS_DESDE` y `viernesDeEnvio` son copias de `app/public/venta.js`; si allá cambian, cámbialas en `catalogo.js`. Las categorías son una copia de `app/public/categorias.js`; si cambian allá, actualiza la constante en `catalogo.js`. Si la API falla o aún no está desplegada, la sección muestra un aviso con enlaces a los grupos y al WhatsApp. Para probar en local con otra API: `?api=http://127.0.0.1:8787` (solo acepta http(s) hacia localhost, 127.0.0.1 o [::1]). Prueba de la lógica: `node tools/check_site_catalogo.cjs`.
- **Los más buscados** (`#buscados`, `catalogo.js`): tarjetas grandes (`.wanted-item`) con lo de mayor precio que sigue a la venta (`GET /api/catalogo/destacados?orden=precio`). Se oculta si la API falla o trae menos de 3 piezas con foto; `¡Última pieza!` lo decide el servidor. En celular es una fila deslizable.
- **Ropa americana** (`#ropa`): escalera de precios en Anton ($50, $80, $100, $150 y $200 «y mucho más»). Si cambian, edita `index.html`.
- **Grupos de WhatsApp** (`#grupos`): un grupo por tienda, igual que `/enlaces`: Soledad (`https://eldolaron.com/general`, redirección existente), Coronel Romero y Av. Salk (invitaciones directas). Desde #1028 la portada y el asistente ya no ofrecen el grupo de ropa; la redirección `/ropa` sigue existiendo.
- **Hub de enlaces para redes** (`enlaces.html`, `enlaces.css`, `enlaces.js`, Issue #1006): URL canónica `https://eldolaron.com/enlaces`. Mosaico Bento con vitrina 3D de novedades conectada al catálogo público (`GET https://dolarones.eldolaron.com/api/catalogo?recorte=1&dias=1`, cascada a `dias=7`, `recorte=1` y respaldo local `pila.webp`/`pila.json`), tarjeta interactiva de las 3 tiendas (Soledad, Coronel Romero y Av. Salk) con capturas de mapa real (`assets/mapa-*.webp`), capturas de fachada (`assets/fachada-*.webp`), mapa interactivo bajo demanda y enlace a Street View, bloque de los 3 grupos de WhatsApp por sucursal, Mis Dolarones, redes y código QR escaneable. **Medición (Issue #1024):** cada botón lleva `data-ev` con un id fijo; al hacer clic `enlaces.js` manda `enlace_clic` con ese id y los `utm_source`, `utm_campaign` y `utm_content` de la URL (saneados) a `POST /api/catalogo/evento` con `sendBeacon`, sin cookies ni almacenamiento. Si el Worker de `app/` aún no lo acepta o no hay red, el botón funciona igual. Ids y consulta en `docs/UX-COMPRA.md` §6.1.
- **Página `/grupos` y enlace medible al grupo** (Issue #1044): `grupos.html` + `grupos.js` (URL `https://eldolaron.com/grupos`, para anuncios y el asistente). Logo, una línea y tres botones, uno por tienda (Soledad, Coronel Romero y Av. Salk), sin menú, horarios ni precios, con CSS en línea y las fuentes que el sitio ya carga; `noindex` y fuera del sitemap. Cada botón apunta a `/g/<tienda>/pagina` y `grupos.js` le reenvía los `utm_source`, `utm_campaign` y `utm_content` con los que llegó la persona. `src/worker.mjs` atiende `/g/<tienda>/<origen>` (`run_worker_first` incluye `/g/*`): registra el clic y responde 302 al grupo de `src/grupos.mjs` (la lista única de grupos; también la importa `whatsapp/sucursales.mjs`). Origen `pagina` (esta página) o `bot` (botón «Unirme al grupo» del asistente); lo desconocido redirige a `/grupos`, nunca a un sitio externo. No cuenta vistas previas ni rastreadores, y si el registro falla redirige igual. El Worker no tiene el dataset de eventos: manda `grupo_clic` a `POST https://dolarones.eldolaron.com/api/catalogo/evento`, así que **la app se despliega antes** (si no, el clic redirige bien pero no se cuenta). Se mide el clic, no la entrada al grupo. Eventos, campos y consulta en `docs/UX-COMPRA.md` §6.1. Pruebas: `node --test site/grupos.test.mjs`.
- **Vista previa al compartir**: etiquetas Open Graph y Twitter en `index.html`; imagen 1200×630 en `assets/el-dolaron-compartir-v2.jpg`, hecha con `site/compartir-fuente.html` (captura de Chrome a 1200×630; lleva su propia cinta y la fuente Rye, y por eso se conservan `assets/cartel-se-busca.webp` y `assets/fonts/rye-400.woff2` aunque el sitio ya no los use). Si cambia la imagen, cambia también el nombre del archivo: WhatsApp y Facebook guardan la vista previa por URL. Tras publicar, refresca la caché con el depurador de enlaces de Facebook. También incluye `assets/apple-touch-icon.png`.
- **Vista previa por pieza** (`src/worker.mjs`, Issue #671): `https://eldolaron.com/?pieza=ED-000123` pide la pieza a `GET https://dolarones.eldolaron.com/api/catalogo?codigo=ED-000123` (máximo 1.5 s) y, con `HTMLRewriter`, reescribe `<title>`, `og:title`, `og:description`, `og:image` (siempre la `foto` JPEG, nunca el recorte WebP transparente), `og:image:alt`, `og:url` y las etiquetas `twitter:*` de la portada; quita `og:image:width/height` y responde con `cache-control: public, max-age=300`. Si la API falla, tarda o no tiene la pieza, sirve el HTML original sin tocar. Sin cookies ni registros. La descripción repite la línea de apartado y envío de la ficha sin la fecha del viernes (la vista previa se guarda en WhatsApp). Prueba: `node --test site/worker.test.mjs` (usa un doble de `HTMLRewriter` sobre el `index.html` real). Para ver las etiquetas reales: `npx wrangler dev --config ../site/wrangler.jsonc` desde `app/` y `curl "http://localhost:8787/?pieza=ED-…"`. Tras el deploy, probar compartir el enlace por WhatsApp desde un celular.
- **Privacidad del agente de WhatsApp**: `politica-de-privacidad.html`, URL canónica `https://eldolaron.com/politica-de-privacidad`. Todo el texto está en HTML sin JavaScript ni sesión. La sección `#eliminacion-de-datos` explica solicitudes manuales por correo o WhatsApp; no es un callback de borrado automático. Conserva el aviso aprobado de Dolarones en `app/src/legal.ts` como documento separado. Antes de publicar, confirmar el proveedor de IA y las prácticas de conservación del agente. Después del deploy, comprobar que Meta puede leer la URL pública sin login ni challenge y registrar la URL en su panel; este cambio no verifica el dominio ni el negocio.

## Revisar y publicar

Desde la raíz del checkout que contiene `site/`, usa el Wrangler instalado en `app/node_modules/`. Si trabajas en un worktree sin dependencias, apunta al ejecutable del checkout original:

```powershell
$wranglerSitio = 'C:\Users\isaac\Claude\Projects\El-Dolaron\app\node_modules\.bin\wrangler.cmd'
python tools/validate_assets.py
& $wranglerSitio deploy --dry-run --config site/wrangler.jsonc
```

Revisa el sitio en escritorio y móvil, sus enlaces y navegación por teclado. Antes de publicar, el PR del Issue #178 debe tener revisión y CI verde.

El propietario confirmó **eldolaron.com** para producción. `wrangler.jsonc` fija ese dominio con `custom_domain: true` y la cuenta Cloudflare verificada `3722419129a69768442e7dd737102387`. La zona está activa y no tenía otra asignación de Workers en la revisión previa. `workers_dev` y las URLs de preview están desactivados.

Con la revisión completada, CI verde y autorización de publicación, repite el dry-run y despliega únicamente este sitio:

```powershell
& $wranglerSitio deploy --config site/wrangler.jsonc
```

Verifica HTTPS, portada, assets y enlaces al WhatsApp y al monedero en el dominio publicado. La configuración del sitio no comparte rutas, bases ni permisos con la aplicación de caja.

### Deploy automático

Desde el Issue #531, cada push a `main` que toque `site/**` (y cada lunes, para rotar la pila) publica el sitio solo con `.github/workflows/deploy-sitio.yml` (`wrangler deploy --config site/wrangler.jsonc`, con el Wrangler del lockfile de `app/`). También se lanza a mano con `gh workflow run deploy-sitio.yml`. El comando manual de arriba queda como respaldo. Si falta el secreto, el workflow falla con un mensaje claro.

## Pila semanal

`tools/pila_stickers.py` genera la pila de stickers de la portada (`public/assets/pila.webp`, `pila-640.webp` y `pila.json`) a partir de los recortes del catálogo público; la misma semana ISO produce la misma pila. `deploy-sitio.yml` la regenera en el runner en cada deploy: **cada lunes a las 06:00 UTC**, en cada push a `main` bajo `site/**` y en cada ejecución manual. Luego valida (`validate_assets.py` y `validate_site.py`) y despliega. Los archivos generados no se commitean ni abren PRs: la pila que está en el repo es solo la base y el respaldo (si el script falla, el workflow avisa con un `::warning::` y publica esa), y el sitio en vivo siempre lleva la pila de la semana ISO actual. Como el script es determinista por semana, un deploy a mitad de semana reproduce la pila del lunes.

Para refrescar la pila a mano:

```powershell
gh workflow run deploy-sitio.yml
```

Para actualizar la base commiteada, corre `python tools/pila_stickers.py` en local y abre un PR normal.

### Token de Cloudflare (lo hace Isaac, una sola vez)

1. Cloudflare dashboard → My Profile → API Tokens → Create Token → plantilla **Edit Cloudflare Workers**, limitada a la cuenta de El Dolarón (Cloudflare no permite limitarlo a un solo Worker).
2. GitHub → repo → Settings → Secrets and variables → Actions → New repository secret: nombre `CLOUDFLARE_API_TOKEN`, valor el token.
El repo nunca guarda el token: vive solo como secreto de GitHub. `deploy-sitio.yml` es la única automatización de publicación autorizada; ampliarla requiere permiso nuevo de Isaac.
