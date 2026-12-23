# eldolaron.com — Dirección visual

**«El anaquel»** (22/12/2026, Issue #1200). Isaac dejó libre todo menos el logo y los colores. Sustituye a la dirección del
6 y 15/10/2026 (Fraunces, Anton, sombras duras). Está en propuesta: rige cuando se publique la rama del rediseño.
Todas las páginas de `site/public` ya usan esta dirección.

## Idea

La página es un anaquel de tienda: fondo blanco, la mercancía al frente y una etiqueta amarilla con el precio.
Todo lo demás se hace a un lado. Si algo compite con la foto o con el precio, sobra.

## Color: cada uno tiene un solo trabajo

| Token | Valor | Trabajo |
| --- | --- | --- |
| `--navy` | `#16366B` | Leer y actuar: texto, botón principal, canto del anaquel |
| `--navy-deep` | `#0D2247` | Franja superior y texto sobre amarillo |
| `--yellow` | `#FFD447` | Dinero: etiqueta de precio y todo lo de Dolarones (acceso de la cabecera, franja, monedero). Nunca otro botón ni un fondo decorativo |
| `--red-text` | `#B3141B` | Ahorro y avisos, en texto. Nunca sobre azul (contraste 2.4:1) |
| `--red` | `#D72B32` | Corazón de una pieza guardada. Los contadores van en azul |
| `--white` / `--mist` | `#FFFFFF` / `#F2F5FA` | Página / fondo de foto y paneles |
| `--line` / `--line-control` | — | Separadores / borde de campos y controles (≥ 3:1) |

## Tipografía

**Schibsted Grotesk** variable (SIL OFL, `assets/fonts/schibsted-grotesk.woff2`, 47 KB, 400–900). Una familia para todo:
titulares 800 con `letter-spacing` de −.035em, precios 800, nombres 600, texto 400. Mínimo 13 px.
No usar `font-variant-numeric: tabular-nums`: en esta letra ensancha comas y puntos.

## Logo

Sistema oficial en coexistencia:
- **Logo completo vigente (Isaac, 7/10/2026):** `assets/el-dolaron-logo.png` / `.webp` (horizontal, transparente con contorno blanco) y `assets/el-dolaron-logo-vertical.png` / `.webp` para espacios amplios.
- **Logo reducido oficial (Isaac, 10/12/2026, Issue #983):** **La Caja del Hallazgo** (caja abierta con estrella roja de 4 puntas y la «D» nivelada del logo oficial) en `assets/favicon.svg`, `assets/favicon.png` (64 px) y `assets/apple-touch-icon.png` (180 px sobre `#16366B`), con maestros SVG/PNG en `01-Logos/el-dolaron-icono-caja*`. Sustituye al ícono «EL» aislado para pestañas, íconos de app, bordados de pecho y medios pequeños.
El logo anterior (símbolo D con franjas), la insignia circular y el ícono «EL» aislado están retirados.
Variantes de una tinta (negro, blanco, azul), tamaños mínimos, protección y usos incorrectos: ver el [manual de marca](../05-Guia-y-textos/Manual-de-marca.html).

## Piezas

- **Etiqueta de precio** (`.etiqueta`): amarilla, radio de 4 px, cifra en `--navy-deep`. Es la firma del sitio: anaquel, tarjeta, ficha y sugerencias.
- **Tarjeta** (`.piece`): sin borde, sombra ni botón. Foto cuadrada, etiqueta, precio de lista tachado, `−%` en rojo, nombre y tienda.
  La marca sale aparte solo si el nombre no la dice. Toda la tarjeta abre la ficha; el corazón es el único control aparte.
- **Portada** (`.portada` + `#anaquel`): titular de una idea y piezas reales con recorte paradas sobre el canto azul, una por departamento.
  Sin recortes o sin catálogo, el anaquel se oculta y la portada queda completa.
- **Dolarones** (Isaac, 22/12/2026: más presentes): acceso amarillo en la cabecera, franja bajo el anaquel (`.franja-dolarones`), lo que gana cada pieza
  en la ficha y el carrito (`.gana-dolarones`) y el monedero justo después del catálogo. Con sesión, el saldo sustituye al acceso y a la franja; en celular va junto al buscador, en la fila que queda fija al bajar.
- **Buscador**: el botón es solo la lupa, en azul (Isaac, 22/12/2026).
- **Departamentos** (`.depto`): los 12 a la vista, con foto; nada de carrusel.
- **Filtros**: cada uno se ve y se quita en su propio chip (×). «Quitar filtros» va en el renglón del conteo; no se repiten en otra fila.
- **Ficha**: foto entera, precio, apartado y «Entrega estimada» (`entregas()`): ya está en la tienda, 24 horas desde la compra en otra tienda, viernes por envío.
- **Botones**: azul lleno para la acción principal (una por vista), contorno para la segunda, verde solo para escribir por WhatsApp.
- **Condiciones** (`.visit-meta`): pago, apartado, recoger, envío y atención se dicen una sola vez en la página.

## Movimiento

Sin librerías ni bucles. Un solo momento propio: las piezas se asientan en el anaquel al cargar. Lo demás es respuesta a un gesto
(tarjeta → ficha con `pieza-foto`, hojas, chips) en menos de 300 ms. Todo se apaga con `prefers-reduced-motion`.

## Reglas

- Celular primero: sin desplazamiento horizontal de la página de 320 a 1440 px; zonas de toque de 44 px o más.
- Contraste AA en todo texto. Un `h1`; `h2` por sección; `h3` dentro.
- No: antetítulos, sombras duras, degradados, fondos con textura, inclinaciones, íconos de emoji ni tarjetas dentro de tarjetas.
- No inventar precios, horarios ni promociones: solo datos ya publicados en el sitio o en las bases.
- Las fotos son de la mercancía real. La foto de Av. Salk está pendiente: mientras, su placa con el logo.
