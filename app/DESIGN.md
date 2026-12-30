# App de tienda — Dirección visual

**Paso 1 de #1319** (30/12/2026). Hereda la V7 de [`site/DESIGN.md`](../site/DESIGN.md) y la adapta a pantallas de trabajo.
La hoja compartida es [`public/sistema.css`](public/sistema.css). Rige para las pantallas que ya la cargan; las demás se ven igual que antes hasta su paso.

## Idea

La misma familia con otro oficio. En el sitio la mercancía invita a comprar. Aquí alguien cobra con fila, cuenta piezas de pie o revisa números con prisa.
Primero va operar: la acción principal a la vista, los datos legibles a un brazo de distancia y ningún toque de más.

## Qué se hereda y qué no

| Se hereda | No se hereda | Por qué |
| --- | --- | --- |
| Colores y sus nombres (`--navy`, `--yellow`…) | Los tonos pastel detrás de las fotos | En una lista de trabajo, el color de fondo se lee como un estado |
| Schibsted Grotesk | Titulares muy grandes y letras apretadas | El espacio es para los datos |
| Botones, campos, hojas y avisos | Carrusel, carteles, trazos y animaciones de vitrina | Distraen y retrasan |
| El tono: corto, claro, de tú | Los textos de venta | El personal necesita saber qué pasó y qué sigue |
| Logo oficial, sin cambios | — | — |

## Color: cada uno tiene un solo trabajo

| Token | Valor | Trabajo en la app |
| --- | --- | --- |
| `--navy` | `#16366B` | Actuar: el botón principal de la vista y lo que está elegido |
| `--navy-deep` | `#0D2247` | Leer: el texto. También la franja de arriba |
| `--yellow` | `#FFD447` | Sobre azul, los enlaces y lo que pide atención. Sobre blanco, solo Dolarones |
| `--red` / `--red-text` | `#D72B32` / `#B3141B` | Cancelar, quitar y errores; el contador de pendientes. Nunca para pedir ayuda |
| `--green` | `#146C37` | Hecho, pagado, en línea |
| `--wa` | `#25D366` | Solo escribir por WhatsApp |
| `--ojo-bg` / `--ojo-ink` | `#FFF3CC` / `#6B4E00` | Falta algo o hay que revisar |
| `--ink-muted` | `#4A5B7A` | Texto que ayuda. Nunca el dato que se vino a buscar |

- Un estado siempre lleva palabras. El color solo ayuda.
- Las formas de pago no son estados: no llevan un color cada una. Se distinguen por su nombre y por su lugar, que no cambia.
- `--azul`, `--rojo`, `--amarillo`, `--verde` y `--linea` son otros nombres de los mismos tokens, para que las pantallas anteriores pasen a la hoja sin reescribirse.

## Letra

Schibsted Grotesk variable, la misma del sitio (`public/fuentes/schibsted-grotesk.woff2`, 47 KB).

| Uso | Tamaño |
| --- | --- |
| Total por cobrar | 2.75rem o más |
| Título de la pantalla | 1.375rem |
| Sección | 1.125rem |
| Datos, botones y campos | 1rem |
| Ayuda y encabezados de tabla | .875rem |
| Mínimo | 13 px, solo en contadores e insignias |

- Los campos nunca bajan de 1rem: con menos, el iPhone acerca la página al tocarlos.
- Códigos `ED-` y folios, en `.codigo` (monoespaciada): se comparan carácter por carácter con la etiqueta.
- No usar `tabular-nums`: en esta letra ensancha comas y puntos. Los importes se alinean a la derecha.

## Reglas para operar

1. **Una acción principal por vista**, en azul lleno y a la vista sin deslizar. En una pantalla larga de celular, `.accion-fija`.
2. **Tocar:** 44 px como mínimo y 48 px en botones y campos normales. En la caja, 56 px para cobrar.
3. **El mismo número de toques o menos** que antes. Cada PR anota el conteo.
4. **El lector de códigos manda.** El foco inicial, el regreso del foco después de cada acción y los atajos no cambian. Ninguna animación mueve el foco.
5. **Nada salta.** Lo que aparece después (avisos, totales, fotos) tiene su lugar reservado o sale donde no empuja un botón.
6. **Estados claros:** cargando, sin red, vacío, error y hecho. Un error dice qué pasó y qué hacer, junto a lo que falló.
7. **Lo que no se puede deshacer** pide confirmación y queda separado de la acción principal.
8. **Movimiento:** solo para explicar de dónde sale una hoja, 160 ms, y nada con `prefers-reduced-motion`.

## Piezas (`sistema.css`)

- **Cabecera** (`.cabecera`): franja azul de 44 px con menú, cuenta y tienda (`barra.js` o `.franja`) y debajo el título con sus enlaces.
- **Botones** (`.btn` más uno de): `.btn-navy` principal, `.btn-ghost` lo demás, `.btn-rojo` cancelar o quitar, `.btn-yellow` Dolarones, `.btn-wa-solid` WhatsApp. `.btn-chico` mide 44 px.
- **Campo** (`.campo`): etiqueta arriba, ayuda y error debajo. **Opción** (`.opcion`): toda la caja se toca, no solo el círculo.
- **Pestañas** (`.pestanas`): una fila que se desliza.
- **Avisos** (`.aviso` con `.ok`, `.ojo` o `.mal`), **estado** (`.estado`), **insignia** (`.insignia`), **vacío** (`.vacio`), **cargando** (`.cargando`).
- **Datos:** `.tabla`, `.deslizable`, `.monto`, `.codigo`.
- **Hoja** (`.hoja`, sobre `<dialog>`): sube desde abajo en celular y sale al centro en escritorio.

## Cómo pasa una pantalla a la hoja

1. Agregar `<link rel="stylesheet" href="/sistema.css">` antes de su `<style>`.
2. Borrar de su `<style>` el `:root` y las reglas que ya da la hoja. Lo propio de la pantalla se queda y gana: la base usa `:where()`.
3. No cambiar `id`, `data-*`, textos citados en `ayuda-contenido.js` ni el orden del foco sin revisar sus pruebas.
4. Si la pantalla se sirve en un host público o sin red, la hoja y la letra ya están en sus listas (`worker.ts` y `sw-caja.js`).
5. Medir antes y después: `node tools/app-local.mjs` abre la app con datos inventados, sin red ni base real.

## La caja (paso 3)

- **Cobrar:** los cuatro botones son iguales, azules y de 56 px. Una forma de pago no es un estado: se distinguen por su nombre y su lugar, que no cambian. Ninguno viene elegido.
- **Rojo:** en el encabezado solo sale con una venta rechazada o sin red. Por eso «Ayuda» va en blanco.
- **Alto:** en 1366 × 768, y también con las barras del navegador (unos 650 px), el total y los cuatro botones se ven sin deslizar. Lo que crece se desliza en medio. Medirlo antes de agregar algo a esa columna.
- **Avisos del escaneo:** su renglón de 44 px está apartado y «¿Qué hago?» va adentro, así que un aviso de una línea no mueve el ticket.
- **Color de los mensajes:** el script los pone (`#D72B32`, `#1f7a4d`, `#5b6478`) y sus pruebas lo fijan; las últimas reglas del `<style>` los pasan a los tonos de la hoja. Un color nuevo en el script necesita su regla ahí.
- **Celular:** el encabezado ocupa dos filas (la segunda se desliza), el ticket sale completo y el total queda pegado arriba.
- **Caja de práctica:** `worker.ts` pinta su franja y cuenta con `header`, `dialog` y el relleno de 18 × 20 px de las ventanas.

## Lo que no se toca

Etiquetas, comprobantes, tarjetas y calibración: `etiquetas`, `calibrar-etiqueta`, el `ticket` impreso, `tarjeta-bandas` y `sonda-impresora`. La hoja va dentro de
`@media screen` para que imprimir dé lo mismo. Tampoco cambian reglas de dinero, precios, permisos, rutas, respuestas de la API ni almacenamiento del navegador.
Dos pantallas conservan su propio sistema hasta su paso: el portal Dolarones (`portal.css`) y reportes (`reportes-*.css`, con modo oscuro).
