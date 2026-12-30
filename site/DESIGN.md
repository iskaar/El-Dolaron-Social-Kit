# eldolaron.com — Dirección visual

**V7** (29/12/2026, Issue #1306, parte 1). Es la propuesta que Isaac aprobó en una demo privada; aquí está con el catálogo real.
Sustituye a «El anaquel» (22/12/2026, #1200). Está en propuesta: rige cuando se publique la rama del rediseño.

Dos hojas de estilo: `styles.css` es la base de todas las páginas (tokens, letra, botones, monedero, condiciones) y `tienda.css` es la
tienda, que solo carga la portada. `/enlaces`, `/grupos`, `/mayoreo`, `/devoluciones`, privacidad y «qué es un saldo» se ven igual que antes.

## Idea

Entras y ya estás comprando: un carrusel corto con piezas de hoy, la rejilla enseguida y «Agregar» en cada tarjeta.
El catálogo tiene miles de piezas, así que se llega por «Explorar», por el buscador o por los filtros, sin salir de la página.
La mercancía manda. Si algo compite con la foto o con el precio, sobra.

## Color: cada uno tiene un solo trabajo

| Token | Valor | Trabajo |
| --- | --- | --- |
| `--navy` | `#16366B` | Leer y actuar: texto y botón principal de cada vista («Comprar ya», «Comprar o apartar», «Ver N piezas») |
| `--navy-deep` | `#0D2247` | Franja superior, «Explorar», recibo, cartel de promo y texto sobre amarillo |
| `--yellow` | `#FFD447` | Comprar y Dolarones: «Agregar», presupuestos, cartel de $100, saldo y monedero |
| `--red-text` | `#B3141B` | Ahorro y avisos, en texto. Nunca sobre azul (contraste 2.4:1) |
| `--red` | `#D72B32` | Etiqueta de precio del carrusel, corazón de una pieza guardada, contador del carrito y trazos del logo |
| `--white` / `--mist` | `#FFFFFF` / `#F2F5FA` | Página / fondo de foto y paneles |
| `--line` / `--line-control` | — | Separadores / borde de campos y controles (≥ 3:1) |
| `--tono-1` a `--tono-6` | pasteles | Fondo de las fotos recortadas (`tienda.css`). El tono sale del código de la pieza: no cambia entre visitas |

## Tipografía

**Schibsted Grotesk** variable (SIL OFL, `assets/fonts/schibsted-grotesk.woff2`, 47 KB, 400–900). Una familia para todo:
titulares 800 con `letter-spacing` de −.035em, precios 800, nombres 600, texto 400. Mínimo 13 px.
No usar `font-variant-numeric: tabular-nums`: en esta letra ensancha comas y puntos.

## Logo

Sistema oficial en coexistencia:
- **Logo completo vigente (Isaac, 7/10/2026):** `assets/el-dolaron-logo.png` / `.webp` (horizontal, transparente con contorno blanco) y `assets/el-dolaron-logo-vertical.png` / `.webp` para espacios amplios.
- **Logo reducido oficial (Isaac, 30/12/2026, Issue #983):** **La Ó de la Etiqueta** (la «ó» del logo completo con una etiqueta de precio como acento; bajo 40 px la etiqueta va sin estrella) en `assets/favicon.svg`, `assets/favicon.png` (64 px) y `assets/apple-touch-icon.png` (180 px sobre `#16366B`), con maestros SVG/PNG en `01-Logos/el-dolaron-icono-o*`. Sustituye a La Caja del Hallazgo para pestañas, íconos de app, bordados de pecho y medios pequeños.
El logo anterior (símbolo D con franjas), la insignia circular, el ícono «EL» aislado y La Caja del Hallazgo están retirados.
Variantes de una tinta (negro, blanco, azul), tamaños mínimos, protección y usos incorrectos: ver el [manual de marca](../05-Guia-y-textos/Manual-de-marca.html).

## Piezas

- **Franja** (`.top-strip`): envío y «Cómo comprar». Con una promo vigente, la promo va primero (en celular toma el lugar del envío).
- **Cabecera** (`.masthead`): logo, «Explorar», buscador, Tiendas, Dolarones, Guardados y Carrito. Se queda fija. En celular son dos filas y lo demás
  va en la barra de abajo (`.bottom-bar`): Inicio, Explorar, Guardados, Tiendas y Carrito. Con sesión, el saldo sustituye a «Dolarones».
- **Buscador**: el botón es solo la lupa, en azul (Isaac, 22/12/2026).
- **Carrusel** (`#vitrina`, `vitrina.js`): promo (solo si hay una vigente), «¿Qué te llevas con $100?», el dúo, lo nuevo de la semana y a mitad de precio.
  Se mueve con el dedo, las flechas, las pestañas o el teclado; nunca solo. Todo sale del catálogo de hoy. Un cartel sin buenas piezas no aparece; si no hay
  ninguno (o falla el catálogo) queda el de la marca con la pila de la semana.
  - *El dúo*: dos piezas distintas, disponibles en la misma tienda, que juntas cuestan de $60 a $100. Prefiere las que suman $100 y los juguetes.
  - *A mitad de precio o menos*: el precio de lista es al menos el doble del precio. No es una promoción: es el ahorro que ya trae la etiqueta.
- **Tarjeta** (`.piece`): foto sobre su tono, precio, precio de lista tachado y `−%`, nombre, tienda y «Agregar». La marca sale aparte solo si el nombre
  no la dice. Tocar la tarjeta abre la ficha. Al agregar, el botón pasa a «En carrito».
- **Recibo** (`#recibo`): al agregar, dice cuánto y deja «Deshacer» y el total a la mano unos segundos, sin tapar la rejilla.
- **Explorar** (`#sheet-explorar`): esta semana, promos (si hay), a mitad de precio, últimas piezas, presupuesto, los 12 departamentos con foto, tienda y lo que
  viste. Cada enlace empieza una lista nueva.
- **Filtros** (`#sheet-filtros` y los menús de escritorio): departamento, para quién, talla, precio, tienda, novedades, mitad de precio y última pieza.
  Lo elegido se ve en `#active-filters` y cada uno se quita con su ×.
- **Ficha** (`#piece-dialog`): recorte sobre su tono con «Ver foto completa», precio, «Para apartar pagas…», «Entrega estimada» (`entregas()`) y Dolarones que ganas.
  «Agregar al carrito» a la izquierda y «Comprar ya» a la derecha, siempre a la vista.
- **Hojas** (`.sheet-dialog`): suben desde abajo en celular y salen al centro en escritorio. Atrás cierra la hoja abierta (`hojas.js`).
- **Tu pedido** (`#apartar-dialogo`, #1316): la hoja de compra con tarjeta, encima de la ficha o del carrito. Piezas, total, cómo la recibe y un botón azul fijo
  abajo («Pagar $X con tarjeta»); después los datos, donde el botón va al final para no tapar el campo que se está llenando. Cada error va bajo su campo.
- **Cobro con tarjeta** (`.apartar-cobro`, `pago-tarjeta.js`, #1318): con la llave pública de Mercado Pago, los datos terminan en «Continuar» y la misma
  hoja muestra su formulario con los colores del sitio. Siempre a la vista la salida a la página de Mercado Pago. El resultado lo cuenta la etiqueta de la
  «ó»: se pega y sale la estrella solo con el pago aprobado, se cae si no pasó, y se aparta con tres puntos si el banco lo está revisando.
- **Pedidos por pagar** (`#por-pagar`): entre la cabecera y el carrusel, solo si este navegador tiene un pedido sin pagar: «Pagar» y «Cancelar».
- **Ticket** (`pedido.html`, `/pedido/<clave>`): cabecera y pie de las páginas secundarias, estado, QR grande sobre blanco cuando está listo y las piezas. Sin analítica.
- **Promos** (`#promos-drawer`): lo pinta `pintarPromos()` a partir de las filas `.promo-row` de `.promo-ledger`. Sin una fila vigente no hay franja, cartel ni botón.
- **Dolarones** (Isaac, 22/12/2026: más presentes): acceso amarillo en la cabecera, lo que gana cada pieza en la ficha y el carrito (`.gana-dolarones`) y el
  monedero después del catálogo.
- **Botones**: amarillo para «Agregar», azul lleno para la acción principal de la vista, contorno para la segunda, verde solo para escribir por WhatsApp.
- **Condiciones** (`.visit-meta`): pago, apartado, recoger, envío y atención se dicen una sola vez en la página.

## Movimiento

Sin librerías ni bucles; nada se mueve solo. Todo responde a un gesto en menos de 300 ms, también al cerrar: hojas, tarjeta → ficha (`pieza-foto`),
carrusel, recibo y «Agregar». Los adornos (las piezas y los fuegos de un cartel al entrar, el corazón, el saldo) tardan hasta 630 ms, una sola vez y sin
detener nada. Con `prefers-reduced-motion` no hay animaciones.

Única excepción a «sin bucles» (Isaac, 30/12/2026, #1318): mientras se cobra, la etiqueta da vueltas alrededor de la «ó» hasta que llega la respuesta.

## Reglas

- Celular primero: sin desplazamiento horizontal de la página de 320 a 1440 px; zonas de toque de 44 px o más.
- Contraste AA en todo texto. Un `h1`; `h2` por sección; `h3` dentro.
- No: antetítulos, sombras duras, degradados, íconos de emoji ni tarjetas dentro de tarjetas. La trama de puntos y las piezas inclinadas con contorno blanco son
  solo del carrusel.
- No inventar precios, horarios ni promociones: solo datos ya publicados en el sitio o en las bases.
- Las fotos son de la mercancía real. La foto de Av. Salk está pendiente: mientras, su placa con el logo.

## Cómo regresar

Cada cambio frente a «El anaquel» se quita por separado, sin tocar lo demás:

| Si no convence… | Se cambia |
| --- | --- |
| «Agregar» en amarillo | `--agregar-fondo`, `--agregar-tinta` y `--agregar-hover` en `tienda.css` |
| Fondos pastel de las fotos | `--tono-1` a `--tono-6` en `tienda.css` (todos a `var(--mist)`) |
| Precio sin etiqueta amarilla | `--precio-fondo` y `--precio-aire` en `tienda.css` |
| Etiqueta roja en el carrusel | `--cartel-etiqueta` en `tienda.css` |
| La ficha abre con el recorte | `FICHA_CON_RECORTE` en `catalogo.js` (`false` = foto completa) |
| Carrusel | quitar `#vitrina` de `index.html`: el catálogo sigue igual y se hace una consulta |
