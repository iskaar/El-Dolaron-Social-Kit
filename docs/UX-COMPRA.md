# Experiencia de compra en eldolaron.com y dolarones.eldolaron.com (Issue #643)

31/10/2026 · Investigación y plan; **no cambia código**. Auditoría hecha sobre `main` 173091a. Un stakeholder le dijo a Isaac que el sitio y el portal son difíciles de navegar; el caso concreto es que en «Lo nuevo en tienda» del portal tocar la foto abre WhatsApp en vez de agrandar la foto, y que la gente busca un botón que diga **«Lo quiero»**. El objetivo del plan es uno: **que sea fácil pagarnos.**

Etiquetas de las fuentes: **[LEÍDO]** = abrí la página; **[RESUMEN]** = lo dijo un resumen de búsqueda o un proveedor y no lo verifiqué; **[OBSERVADO]** = patrón visible en la app o sitio del competidor, de conocimiento general, sin captura de hoy; **[CÓDIGO]** = leído en este repositorio, con archivo y función; **[CRITERIO]** = decisión de este documento, para probar con gente real.

Documentos hermanos: [REVENDEDORAS-UX.md](REVENDEDORAS-UX.md) (principios P1–P10 para usuarias sin práctica; aquí se reutilizan), [CONTRATO-PORTAL.md](CONTRATO-PORTAL.md) (qué puede y no puede hacer el portal), [CEP-BANXICO.md](CEP-BANXICO.md) (transferencias), [MERCADOLIBRE-VENTAS.md](MERCADOLIBRE-VENTAS.md) (lo que ML nos cobra y nos exige).

---

## Resumen ejecutivo

1. **Hoy no se puede comprar en línea: solo se puede preguntar.** Los 7 botones de acción del sitio y los 6 enlaces del portal abren WhatsApp con «¿Sigue disponible?». El cliente paga siempre en tienda o tras una conversación humana. Cada paso de la compra depende de que alguien conteste.
2. **El portal rompe la expectativa básica:** tocar la foto manda a WhatsApp sin agrandar nada y sin botón (`app/public/portal.js`, `novedades()`). El sitio sí agranda la foto, pero el visor no dice cómo comprar ni tiene un «Lo quiero».
3. **El sitio habla con duda.** «Confirma disponibilidad por WhatsApp», «pregunta si sigue disponible», «¿Sigue disponible?» aparecen cinco veces. El catálogo ya sale de D1 con caché de 5 minutos: podemos hablar con certeza («Disponible hoy · 1 pieza») y lo hacemos sonar inseguro.
4. **Lo que hacen los grandes se resume en cinco cosas:** la foto se agranda con el dedo; el precio va con el costo de entrega y la fecha; la disponibilidad está junto al botón; el botón de compra siempre está a la vista (barra fija abajo); y el camino al pago no pide hablar con nadie. Mercado Libre, Amazon y TikTok Shop coinciden en las cinco [OBSERVADO]; Baymard y NN/g lo respaldan [LEÍDO].
5. **Lo que no aplica:** carrito de varias unidades (nuestras piezas son únicas), reseñas por producto, meses sin intereses en tickets de $50–$300, «llega mañana» (enviamos los viernes) y contadores falsos de urgencia.
6. **Fase «Ahora» (una semana, sin API nueva ni migración):** una sola **ficha de pieza** compartida por sitio y portal: foto con zoom (doble toque y pellizco), precio con ahorro, «Disponible hoy», cómo se compra en una línea (apartado con $100, recoger o envío del viernes) y un botón rojo **«Lo quiero»** de 56 px que abre WhatsApp con el mensaje ya escrito y la intención elegida (recoger / envío / solo preguntar). El portal muestra el catálogo completo sin salir y, debajo del inicio de sesión, lo nuevo sin pedir SMS.
7. **Fase «Después» (2–4 semanas):** «Apartar» de verdad desde el celular con lo que ya existe: pedidos de #269 (apartado $100 / 7 días, decisión D8), identidad del portal (SMS), transferencia con clave de rastreo (#593) y comprobante (#609). El link de Mercado Pago queda fuera por ahora (D4, 31/10): el pago es transferencia + comprobante. *(D4 se reabrió el 13/12/2026: ver `PAGO-EN-LINEA-MERCADO-PAGO.md`.)*
8. **Medir desde el día uno.** Hoy no sabemos cuántas personas abren una foto ni cuántas tocan WhatsApp. Decisión D1 (31/10): Workers Analytics Engine, sin cookies ni datos personales.
9. **Probar con tres clientes reales** las cinco tareas de la sección 7 antes y después de la fase «Ahora». Una captura en el navegador no sustituye a una persona con su teléfono.
10. **Decisiones de negocio pendientes** (sección 8): texto «Lo quiero» vs «Apartar», compromiso de «lo que ves está en tienda», Mercado Pago, apartar sin ser socio, mostrar condición A/B/C, catálogo sin sesión en el portal, y cómo medir.

---

## 1. Qué tenemos hoy

### 1.1 El recorrido real de un cliente

| Paso | Qué hace | Dónde se atora |
| --- | --- | --- |
| 1. Llega | Desde un anuncio de Meta (clic a WhatsApp), un grupo de WhatsApp, un sticker compartido, el sitio o el QR de un vale. | El anuncio va al asistente de WhatsApp, no al catálogo; el asistente **no aparta ni cobra** y escala al equipo (`whatsapp/asistente.mjs`: «Nunca apartes, canceles ni cobres») [CÓDIGO]. |
| 2. Mira | Baja por «Lo nuevo en tienda» en el sitio o por 6 miniaturas en el portal. | Portal: 6 piezas, letra 14 px, dos columnas, sin filtros; «Ver todo el catálogo» lo saca a otro dominio [CÓDIGO: `portal.html` L89–94, `portal.css` L57–63]. |
| 3. Quiere ver mejor | Toca la foto. | **Portal: abre WhatsApp** [CÓDIGO: `portal.js`, `novedades()`, `a.href = 'https://wa.me/...'`]. Sitio: abre el visor, pero sin zoom con el dedo [CÓDIGO: `styles.css` L215–222, `catalogo.js` `abrirVisor`]. |
| 4. Decide | Busca el botón de comprar. | Sitio: «Preguntar por WhatsApp». Portal: ninguno. Nada dice «apartar», «recoger» ni «envío» junto al precio. |
| 5. Pregunta | Escribe por WhatsApp «¿Sigue disponible?». | Espera a una persona. Fuera de las 11–20 h, nadie contesta. El asistente responde, pero para apartar escala. |
| 6. Aparta | Si el equipo contesta, deja el 15 % (en tienda o transferencia) y el personal registra el pedido en `/pedidos`. | Todo manual; el cliente no ve su apartado en ningún lado; el portal solo muestra compras cerradas (`recibos`). |
| 7. Paga | En tienda, o transferencia antes del jueves 8 p. m. para el envío del viernes. | Sin link de pago; el comprobante va por chat. |

Conclusión: el único «botón de pagar» de El Dolarón es una persona con el teléfono en la mano. Funciona cuando hay alguien; no escala, no mide y hace esperar.

### 1.2 Hallazgos

| # | Dónde | Hallazgo | Evidencia | Rompe |
| --- | --- | --- | --- | --- |
| H1 | Portal | Tocar la foto de una novedad abre WhatsApp. No hay zoom, no hay botón, no hay nombre de la acción. | `portal.js` `novedades()`: todo el `<li>` es un `<a href="https://wa.me/...">` | P1, P4 |
| H2 | Portal | Solo 6 piezas y «Ver todo el catálogo» lleva a `eldolaron.com/#catalogo`: cambio de dominio y de diseño a mitad del recorrido. `/api/catalogo` vive en el **mismo origen** del portal: el catálogo completo podría estar ahí sin salir. | `portal.js` `fetch('/api/catalogo?pagina=1')`; `catalogo.ts` solo responde en `HOST_PORTAL` | P1, P9 |
| H3 | Portal | Sin sesión no se ve nada de la tienda: solo el formulario de SMS. Quien llega del QR de un vale (`/v#…`) o de un referido (`/?r=…`) no ve una sola pieza. | `portal.html` `#acceso`; `novedades()` solo corre dentro de `cargarCuenta()` | P1 |
| H4 | Portal | La nota dice «Pregunta por WhatsApp si sigue disponible»: traslada el trabajo al cliente. | `portal.html` L91 | P3 |
| H5 | Sitio | El visor muestra foto, precio y «Preguntar por WhatsApp». No dice cómo comprar, cuánto es el apartado, ni si hay envío. | `index.html` L113 `.piece-dialog`; `catalogo.js` `abrirVisor` | P2 |
| H6 | Sitio | Sin zoom con gestos: la foto grande cabe en 62 vh y no responde a pellizco ni doble toque (el `<dialog>` modal bloquea el zoom de página). Baymard: cuando nada pasa al pellizcar, la gente se va a buscar el producto a otro lado [LEÍDO]. | `styles.css` L221–222 | P1 |
| H7 | Sitio | Lenguaje de duda en 5 lugares: «confirma disponibilidad por WhatsApp» (L99), «¿Sigue disponible?» (`consulta()`), «pregunta por WhatsApp» (L118), «Lo que hay cambia todos los días» (L118), «Cuéntanos qué buscas… Consulta disponibilidad» (L140). | `index.html`, `catalogo.js` | P3 |
| H8 | Sitio | El costo de envío ($99; gratis desde $1,000), el apartado (15 %, 7 días) y el día de envío (viernes) **no aparecen en ninguna parte del sitio** aunque están confirmados desde el 22/10 (`app/src/legal.ts`, `venta.js` L97–103). NN/g: esconder cargos hasta el final es el error clásico [LEÍDO]. | `index.html` solo dice «envío» como nombre de grupo | P2 |
| H9 | Sitio | La tarjeta tiene dos acciones (foto → visor; botón → WhatsApp) con dos verbos distintos («Ver foto» 11 px, «Preguntar»). La barra fija de celular manda un mensaje genérico («quiero preguntar por una pieza»). | `styles.css` L201, L364; `index.html` L155 | P4, P5 |
| H10 | Sitio | «Ropa americana» como nombre de todas las prendas sin marca: tarjetas idénticas salvo la foto; no hay filtro por talla ni por precio. | `catalogo.js` `tarjeta()` (ponytail del nombre); chips solo de categoría | P1 |
| H11 | Sitio | «¡Última pieza!» solo existe en «Los más buscados»; en el catálogo general ni «Disponible» ni «última». La API lo sabe (`stock === 1`) pero solo lo manda en `destacados`. | `catalogo.ts` L63 vs L141 | P3 |
| H12 | Sitio | La condición A/B/C (#371) se cobra pero no se enseña al cliente en línea. | `aPieza()` no la incluye | P2 |
| H13 | Ambos | **No hay medición.** Ningún evento de «abrió la ficha», «tocó Lo quiero», «abrió WhatsApp». No existe `beacon`, `gtag` ni similar en `site/` ni en el portal. Las únicas cifras reales son los pedidos y ventas en D1. | búsqueda de `beacon`, `gtag`, `plausible` en `site/public` y `app/public`: nada | P6 |
| H14 | Sitio | El enlace por pieza (`?pieza=ED-…`, #590) abre el visor, pero la vista previa al compartir en WhatsApp es siempre la genérica: no se ve la pieza. El sitio es solo assets (`site/wrangler.jsonc` sin script), así que un OG por pieza necesita un Worker. | `index.html` L12–17 | P5 |
| H15 | Portal | El portal es un monedero: «Mostrar mi código para caja» es la acción principal. Está bien para socios; para alguien que quiere comprar no hay nada que hacer salvo mirar 6 fotos. | `portal.html` `#monedero` | P1 |

### 1.3 Lo que ya existe y se reutiliza (no construir dos veces)

| Pieza | Dónde | Para qué sirve en este plan |
| --- | --- | --- |
| Catálogo público con cursor, categoría, búsqueda, foto y recorte; CORS a eldolaron.com; caché 300 s | `app/src/catalogo.ts` | Misma fuente para sitio y portal. Falta exponer `ultima` en la lista (hoy solo en `destacados`) y, si se decide, `grado`. |
| Visor con morph (View Transitions), `<dialog>` accesible, enlace `?pieza=` | `site/public/catalogo.js`, `styles.css` | Base de la ficha. Se extiende, no se reemplaza. |
| Apartado de $100 fijos (`ANTICIPO`, `anticipoMinimoDe`; #662); $99 / gratis desde $1,000 | `app/public/venta.js` `anticipoMinimoDe`, `envioDe`, `viernesDeEnvio` | Isaac fijó el 31/10 el apartado en **$100 para cualquier pieza** (D8): `venta.js` ya cobra así (#662, sin `ANTICIPO_PORCENTAJE`). El sitio no importa código de `app/` (regla de `site/README.md`): se copia la constante de envío, como ya se hace con `CATEGORIAS`. |
| Pedidos: apartar, saldo, vencimiento por cron, envío, cierre en caja | `app/src/pedidos.ts` (#269) | Fase «Después»: el apartado en línea es un pedido más, con `vendedora` = portal. |
| Identidad del cliente por SMS (Firebase), `clientes.auth_uid`, bases aceptadas | `app/src/portal.ts` | Quien aparta en línea ya está identificado; no hay que inventar otra cuenta. |
| Clave de rastreo única por transferencia; CLABE de la tienda (Mercado Pago 722…) | `app/src/transferencias.ts`, `docs/CEP-BANXICO.md` | Pagar el apartado de $100 por SPEI sin servicio nuevo. |
| Reporte de pago con foto del comprobante, revisado por la tienda | `app/src/pagos-reportados.ts` (#609) | Hoy solo para revendedoras; el cliente del portal puede usar el mismo flujo. |
| Avisos al dueño + Web Push | `app/src/avisos.ts` (#600, #607) | «Apartado nuevo por pagar» llega al teléfono del equipo. |
| Asistente de WhatsApp con `buscar_productos` y `SCORE` de intención | `whatsapp/asistente.mjs` | Puede mandar el enlace `?pieza=` de la ficha (hoy tiene prohibido pegar enlaces de piezas: habría que cambiar esa regla). |
| Referidos con enlace `/?r=` y «Enviar por WhatsApp» | `portal.js` `referidos()` | Modelo para «Compartir esta pieza». |

---

## 2. Lo que hacen los grandes y qué nos sirve

Lo que sigue describe patrones visibles en las apps y sitios públicos de cada uno [OBSERVADO], más lo que dicen Baymard, NN/g y la documentación sobre TikTok Shop [LEÍDO]. No se copió ningún diseño; se extrae la **regla** y se dice si aplica a una tienda de saldos con piezas únicas que vende por WhatsApp en Soledad.

### 2.1 Mercado Libre (México)

| Patrón | Cómo lo hace ML | ¿Aplica? |
| --- | --- | --- |
| Galería primero, a pantalla completa, deslizar entre fotos y pellizcar para acercar | La foto ocupa el primer pantallazo; un toque la abre a pantalla completa con zoom. | **Sí.** Es exactamente lo que el stakeholder pidió. |
| Precio grande + condiciones de entrega en la misma vista | «$150» y debajo «Llega gratis mañana» o «Envío gratis», antes del botón. | **Sí, adaptado:** «Recoge hoy en Soledad» o «Envío el viernes · $99 (gratis desde $1,000)». No prometer «mañana». |
| Disponibilidad junto al botón | «¡Último disponible!» o «+10 disponibles» encima de «Comprar ahora». | **Sí.** La API ya sabe si queda una. Nunca enseñar la cantidad exacta (regla de `catalogo.ts`); «Disponible» / «¡Última pieza!». |
| Dos botones apilados: «Comprar ahora» (va directo al pago) y «Agregar al carrito» | El principal es azul lleno; el secundario es azul claro. | **Sí, con otros verbos:** «Lo quiero» (principal) y «Preguntar» (secundario). El carrito no aplica (pieza única); «apartar» hace su papel. |
| Compra Protegida, vendedor y reputación | Sello verde, termómetro, «Vendido por». | **Parcial.** Somos tienda física con dirección y horario: eso es nuestra «compra protegida». Ponerlo en la ficha: «Tienda en Jardín Hidalgo 129 · 11 a 8 todos los días». |
| Preguntas y respuestas públicas | Hilo de preguntas por producto. | **No.** Pieza única, se vende antes de que haya preguntas. WhatsApp es nuestra pregunta. |
| Meses sin intereses | Debajo del precio. | **No.** Tickets de $50–$500 y pago mayormente en efectivo/transferencia. |

### 2.2 Amazon (app móvil)

| Patrón | Cómo lo hace Amazon | ¿Aplica? |
| --- | --- | --- |
| «Comprar ahora» con un toque y datos guardados | Un botón salta carrito y formulario. | **A medias.** No tenemos pago en línea; el equivalente honesto es que «Lo quiero» mande a WhatsApp **con todo ya escrito** (pieza, código, precio, qué quiere hacer). Fase «Después»: apartar con un toque desde el portal, donde el cliente ya está identificado. |
| Fecha de entrega junto al botón («Recíbelo el martes») | Calculada, no genérica. | **Sí.** «Envío el viernes 7» calculado con `viernesDeEnvio` de `venta.js`; «Recoge hoy hasta las 8 p. m.» si es horario de tienda. |
| «Solo quedan 3» | Escasez real. | **Sí**, solo «¡Última pieza!» y solo si el servidor lo dice. |
| Barra fija inferior con precio y botón en la app | Siempre a la vista al bajar. | **Sí** en la ficha (visor) del celular: el botón no debe salir de pantalla al hacer zoom o leer. |
| Reseñas con resumen | Estrellas y resumen. | **No por producto.** Sí reseñas de la **tienda** (Google / Facebook) en «Más adelante». |
| «Comprados juntos» | Recomendaciones. | **No ahora.** NN/g advierte que las recomendaciones amontonadas tapan lo importante [LEÍDO]. |

### 2.3 TikTok Shop

| Patrón | Cómo lo hace TikTok Shop | ¿Aplica? |
| --- | --- | --- |
| Video corto primero (10–30 s), la misma pieza que te detuvo en el feed | La ficha abre con el video; la guía de Racklify lo pone como primer elemento [LEÍDO]. | **Más adelante.** Hoy hay una foto y un recorte por pieza. Para piezas de más de $300 un clip de 10 s desde la caja podría valer; decisión de costo. |
| Barra fija: Tienda · Chat · Agregar · **Comprar ahora** | Cuatro acciones, la de pago en rojo. | **Sí, reducido:** «Preguntar» (chat) y «Lo quiero» (rojo). Dos, no cuatro. |
| «X vendidos», cupón visible, cuenta regresiva de oferta | Urgencia constante. | **Solo lo honesto.** «Llegó esta semana» (la fecha es real), «¡Última pieza!». Sin contadores falsos ni cupones inventados. El precio tachado con «Ahorras $300» ya existe y es real (precio de lista). |
| Pago dentro de la app con tarjeta guardada | Cero fricción. | **Decisión de negocio** (C1). Requiere pasarela; comisión de ~3.5 % + $4 + IVA por operación en el link de pago de Mercado Pago [RESUMEN, calculadora de terceros; verificar en el panel]. En un ticket de $100 eso es ≈ $8. |
| Inventario sincronizado para no cancelar | La guía insiste: lo que se promete se debe poder cumplir. | **Ya lo tenemos:** D1 es el maestro y la caja pausa ML al vender. Es la razón para poder decir «Disponible hoy» sin miedo. |

### 2.4 Lo que dice la investigación de usabilidad

- **Zoom con gestos.** Baymard: ~40 % de los 50 sitios móviles más grandes de EE. UU. no soportan pellizco ni doble toque sobre la foto; en pruebas, la gente lo intenta igual y, cuando no pasa nada, **abandona para buscar el producto en otro sitio**. Recomiendan soportar **ambos** gestos, cargar una imagen de más resolución al acercar y mostrar una pista breve («Toca dos veces para acercar») que desaparece sola [LEÍDO](https://baymard.com/blog/mobile-image-gestures).
- **Elementos mínimos de una ficha.** NN/g: nombre descriptivo, fotos con vista ampliada, **precio con todos los cargos** (incluido envío), opciones claras, **disponibilidad antes del carrito**, acción de compra clara con confirmación, descripción breve. Errores típicos: esconder el envío hasta el final, revelar «agotado» después de agregar, llenar la página de recomendaciones [LEÍDO](https://www.nngroup.com/articles/ecommerce-product-pages/).
- **Barra fija de compra en celular.** Varios proveedores reportan mejoras de 3 % a 25 % en conversión móvil; los números no coinciden entre sí y vienen de quien vende la función [RESUMEN]. La regla que sí se sostiene: en celular la página es larga y el botón desaparece al bajar; la barra debe ser delgada, con nombre, precio y un botón, sin animaciones.
- **Lectoras con poca práctica.** Los principios P1–P10 de [REVENDEDORAS-UX.md](REVENDEDORAS-UX.md) (una acción por tarjeta, 18 px, toques de 56 px, verbos concretos, estado = color + ícono + palabra, resultado visible hasta que se toca) aplican a los clientes igual que a las revendedoras.

### 2.5 WhatsApp como canal de cierre

- En México, el carrito y el catálogo de WhatsApp Business existen desde 2019–2020: el cliente arma el carrito y lo manda como un solo mensaje; **no hay pago dentro de WhatsApp en México** (sí en Brasil e India) [LEÍDO, prensa de Meta 2020; estado 2026 sin verificar en la documentación de Meta].
- Un proveedor reporta que en México 71 % de los negocios venden por WhatsApp y que los clientes prefieren link de pago con tarjeta (31 %), SPEI (28 %) y efectivo contra entrega (15 %) [RESUMEN, Aurora Inbox, cifras de proveedor con errores de formato; no usar como dato duro]. Lo útil: **SPEI + link de pago cubren el 59 %**; ya tenemos SPEI con clave de rastreo.
- Las prácticas que se repiten en todas las guías: contestar en menos de 5 minutos en horario, mensajes con la pieza ya identificada, y seguimiento a quien preguntó y no compró [RESUMEN]. Nuestro asistente ya contesta al instante y ya marca `SCORE` de intención; lo que falta es que el cliente llegue con la pieza y la intención ya escritas (P5).

---

## 3. Principios

| # | Principio | De dónde sale |
| --- | --- | --- |
| P1 | **La foto es la puerta; el botón es la salida.** Tocar la foto siempre la agranda (nunca manda a otro lado). Un solo botón principal, rojo, 56 px, con un verbo: «Lo quiero». | Baymard, NN/g, REVENDEDORAS-UX P1/P3 |
| P2 | **Cómo se compra va junto al precio**, en una línea: apartado, dónde se recoge, cuánto y cuándo el envío. No en otra sección ni en «Cómo comprar». | NN/g (cargos ocultos); ML y Amazon ponen la entrega junto al precio |
| P3 | **Certeza, no duda.** «Disponible hoy» / «¡Última pieza!» / «Se vendió». Nada de «pregunta si sigue disponible». La caché de 5 minutos se declara una vez, chiquito: «Actualizado hace N min». | D1 es el maestro; `catalogo.ts` max-age 300 |
| P4 | **Un verbo por pantalla y palabras de todos los días.** «Lo quiero», «Preguntar», «Compartir». Nada de «consultar disponibilidad». | REVENDEDORAS-UX P4 |
| P5 | **Lo que el cliente ya decidió no se vuelve a preguntar.** El mensaje a WhatsApp lleva pieza, código, precio, talla y lo que quiere hacer (recoger / envío / solo preguntar). El equipo contesta «listo», no «¿cuál?». | Amazon un toque; guías WhatsApp |
| P6 | **Medir antes de cambiar y después.** Sin número de base, no hay forma de saber si «Lo quiero» vendió más. | H13 |
| P7 | **Nada nuevo que pague renta.** Primero lo que ya hay (pedidos, SMS, SPEI, comprobante, avisos). Pasarela, analítica de terceros o catálogo de Meta solo con decisión de Isaac. | `AGENTS.md`, `app/AGENTS.md` |
| P8 | **Urgencia honesta.** Solo lo que el servidor sabe: última pieza, fecha de llegada, ahorro real contra precio de lista. Sin relojes ni «23 personas viendo esto». | Contraste con TikTok/Temu; marca «Calidad americana, precio mexicano» |
| P9 | **El mismo diseño en sitio y portal.** Una ficha, un visor, un botón. El cliente no debe notar que cambió de dominio. | H2 |

---

## 4. Diseño objetivo: la ficha de pieza

Una sola ficha, usada en cuatro lugares: el visor del sitio, el catálogo del portal, el enlace `?pieza=` y, más adelante, la vista previa que manda el asistente de WhatsApp. En celular (360 px):

```
┌──────────────────────────────────┐
│ ◂ Cerrar                         │
│ ┌──────────────────────────────┐ │
│ │                              │ │  Foto 4:5, deslizar entre foto y recorte,
│ │        [ FOTO GRANDE ]       │ │  doble toque y pellizco para acercar.
│ │                              │ │  Pista 3 s: «Toca dos veces para acercar».
│ │ ¡Última pieza!  (si aplica)  │ │  Sello rojo, solo si el servidor lo dice.
│ └──────────────────────────────┘ │
│ NIKE · Talla M · ED-001850        │  Marca o categoría · talla · código (14 px, gris)
│ Sudadera con gorro                │  Nombre 20 px
│ $150  ~~$450~~  Ahorras $300      │  Precio Anton 36 px rojo; lista tachada; ahorro en negritas
│ ● Disponible hoy en tienda        │  Verde + punto + palabra (P5 de REVENDEDORAS)
│ Apártala con $100 por 7 días.     │  D8 (31/10): $100 fijos; una pieza de menos de $100 se paga completa
│ Recoge en Soledad (11 a 8) o      │
│ te la enviamos el viernes 7.      │  viernesDeEnvio()
│ Envío nacional gratis desde       │  D8 (31/10); el «$99» bajo $1,000 sale de envioDe() y se dice
│ $1,000 (antes, $99).              │  para no esconder cargos (NN/g)
│ Condición A · Llegó esta semana   │  D6 aprobado 31/10 (hoy solo se publican piezas A) · fecha de captura
├──────────────────────────────────┤
│ ┌──────────────────────────────┐ │  Barra fija abajo mientras la ficha está abierta
│ │ $150   [    Lo quiero     ]  │ │  Botón rojo 56 px; precio a la izquierda
│ └──────────────────────────────┘ │
│            Compartir              │  Secundario, texto 16 px, 44 px de alto
└──────────────────────────────────┘
```

**Qué pasa al tocar «Lo quiero».** *(Reemplazado el 1/11 por 4.2: «Comprar ya» y «Agregar al carrito»; lo que sigue describe el estado hasta #672.)* Abre WhatsApp con `Quiero producto ED-…` (enlace `wa.me/524445437754?text=Quiero%20producto%20ED-001850`, con el código de la pieza abierta). Decisión de Isaac 1/11: una sola acción, sin opciones; el equipo pregunta recoger o envío en el chat. No hay hoja de opciones ni «Preguntar por WhatsApp» en la ficha (el botón rojo ya es WhatsApp). Las menciones a la hoja en 4.1 (S3, S4) y en T6 quedan sin efecto hasta que la fase «Después» rediseñe ese paso.

**Zoom.** Doble toque alterna 1× / 2.5×; pellizco escala entre 1× y 4×; arrastrar mueve la foto acercada; al cerrar vuelve a 1×. Sin librería: `pointer events` + `transform`, unas 60 líneas. Al pasar de 1×, la `<img>` cambia a la foto original (`/api/catalogo/foto/`, que ya se sirve a tamaño completo) si estaba mostrando el recorte. `touch-action: none` dentro de la foto para que el gesto no se lo quede el navegador (mismo truco que los stickers de la portada, #537).

### 4.2 «Comprar ya», «Agregar al carrito» y el resumen de un paso (#681, C2)

Pedido de Isaac (1/11, tras probar #668 en su celular): un carrito «como Mercado Libre y Amazon», con «comprar ya» o «agregar al carrito», y menos fricción en la hoja de apartar (le preguntaba dónde recoger y le pedía todo el total). Cambia la barra de la ficha del portal y del sitio:

```
┌──────────────────────────────────┐
│ $250  [       Comprar ya       ]  │  primario rojo 56 px: apartar ahora, directo al resumen
│ [      Agregar al carrito      ]  │  secundario 52 px; con la pieza dentro: «En tu carrito (n) · Ver carrito»
│ ¿Dudas? Pregunta por WhatsApp   Compartir │  enlace discreto (`Quiero producto ED-…`)
└──────────────────────────────────┘
```

- **Carrito:** botón «Carrito (n)» fijo en la cabecera del catálogo; hoja con foto, nombre, precio, «Quitar», total y «Apartar todo». Lista de códigos en `localStorage` (tope 10, una unidad por código: son piezas únicas); sin cuenta ni sincronía entre dispositivos (`ponytail:` en el código). Al abrirlo se revalida cada pieza contra `GET /api/catalogo?codigo=`: las vendidas salen como «Se vendió» y no suman.
- **Resumen de un paso**, el mismo para «Comprar ya» y «Apartar todo»: piezas, total, «¿Cómo la recibes?» con **«Recoger en tienda» preseleccionada** (o «Envío a domicilio: $99, gratis desde $1,000 sobre el total, sale el viernes X»), **«Apartas con $100»** (o el total si todo cuesta menos), «Falta por pagar $Y al recoger / antes del envío» y «Apartar por $100». Un toque si no cambia nada; el botón queda a la vista aunque el pedido sea largo.
- **Servidor:** `POST /api/portal/apartar {id, codigos, entrega}` crea **un** pedido con todas las líneas y baja la existencia de todas en el mismo batch; si alguna ya no está, 409 con `no_disponibles` y no se aparta nada (contrato en `CONTRATO-PORTAL.md`). El tope de 3 sin pago cuenta pedidos.
- **Sitio:** la misma ficha y el mismo carrito (copia deliberada, otro `localStorage`); «Comprar ya» y «Comprar o apartar» (antes «Apartar todo») abren el mismo resumen ahí mismo, con la tarjeta como acción principal (#1316); «Prefiero apartar con $100» lleva a `https://dolarones.eldolaron.com/?carrito=ED-1,ED-2`, y el portal abre el resumen de esas piezas (registro de #647 si no hay sesión). Con `COMPRA_EN_SITIO` apagada, los dos botones llevan directo a ese enlace.
- **Medición:** `carrito_agregar`, `comprar_ya` y `carrito_apartar`.

**Tarjeta en el catálogo (lista).** Foto 4:5 con sello «¡Última pieza!» cuando aplica; nombre; talla; precio con lista tachada; una línea «● Disponible»; **un solo botón «Lo quiero»** que abre la ficha (no WhatsApp directo: la ficha es donde se decide). El chip «Ver foto» desaparece: toda la tarjeta abre la ficha.

**Catálogo en el portal.** La misma lista, con los chips de categoría, dentro del portal (`/api/catalogo` es del mismo origen). Visible **debajo del formulario de SMS** cuando no hay sesión (D7 aprobado 31/10) y dentro del monedero cuando sí la hay. «Ver todo el catálogo» deja de sacar a otro dominio.

### 4.1 Entrar y registrarse sin fricción (pregunta de Isaac, 31/10)

Hoy registrarse cuesta **tres pantallas, tres casillas obligatorias y un reCAPTCHA visible** («No soy un robot»): teléfono + casilla de consentimiento SMS + casilla «mantener sesión» + captcha + botón → código de 6 dígitos → nombre + código de referido + casilla «acepto las bases» + casilla «mayor de 18» → «Crear mi membresía». La portada dice «Tus Dolarones, contigo» a alguien que todavía no sabe qué es un Dolarón. [CÓDIGO: `app/public/portal.html`, `portal.js` L165–215]

Lo que hacen Mercado Libre, Amazon y las apps de transporte [OBSERVADO]: piden el teléfono, mandan el código, lo autollenan, y el consentimiento va como texto bajo el botón («Al continuar aceptas…»). El captcha no se ve. El nombre se pide después, cuando hace falta. Y se registra a la persona **en el momento en que lo necesita** (al apartar), no antes de dejarla ver la tienda.

Propuesta (Issue hijo A7), de más a menos valor por línea de código:

| # | Cambio | Decisión |
| --- | --- | --- |
| S1 | **reCAPTCHA invisible:** `size:'invisible'` ligado al botón «Recibir código». El desafío solo aparece si Google sospecha. Es cambiar una palabra en `portal.js`. | Ninguna |
| S2 | **El código SMS se envía solo** al teclear el sexto dígito (`autocomplete="one-time-code"` ya lo autollena en iOS y Android). | Ninguna |
| S3 | **Decir qué gana antes de pedir el teléfono:** «Entra con tu celular. Acumulas Dolarones en cada compra (1 D = $1 en tienda), ves tus compras y tus apartados.» La misma frase, en una línea, en la hoja de «Lo quiero» del invitado: «Registrarme (1 min)» o «Seguir como invitado». | D11: la cifra exacta («10 D por cada $100») depende de #635 |
| S4 | **Recordar la pieza:** si llegó desde «Lo quiero», al terminar el SMS vuelve a la ficha con la hoja abierta (`?pieza=` sobrevive al inicio de sesión). | Ninguna |
| S5 | **Una casilla en vez de dos** en el registro: «Tengo 18 años o más y acepto las bases de Dolarones y el aviso de privacidad». El servidor sigue recibiendo `acepta_bases` y `declara_mayor_edad` en `true`; el contrato de la API no cambia. | **D10** (texto legal; el abogado aprobó las bases, no el formulario) |
| S6 | **Consentimiento SMS como texto, no casilla:** «Al continuar aceptas recibir un SMS de verificación · Aviso de privacidad». `CONTRATO-PORTAL.md` dice que los textos legales se muestran antes del consentimiento y envío de SMS: se cumple si el aviso está enlazado y visible antes del botón. | **D9** (cambia una línea del contrato del portal) |
| S7 | «Mantener mi sesión» marcado por omisión y en una sola línea; hoy ocupa dos párrafos. | Ninguna |

Lo que **no** se hace y por qué: entrar con Google o Facebook (otro proveedor y no da teléfono, que es la identidad del socio en caja); código por WhatsApp en vez de SMS (necesita tokens personalizados de Firebase y el Worker de WhatsApp: candidato C7 para «Más adelante», no ahora); registro sin teléfono (la caja identifica al socio por teléfono y código).

Medida: una persona nueva entra desde «Lo quiero» y termina su registro en **menos de 60 segundos** (tarea T6 de la sección 7).

---

## 5. Plan por fases

Cada letra es un Issue hijo y un PR. Modelo: el hilo principal escribe el brief; un agente implementa; prueba en celular real antes de mergear; Isaac despliega. Issues abiertos el 31/10: A1 #645, A2 #648, A3 #649, A4 #646, A5 #650, A6 #651, A7 #647.

### Fase «Ahora» — una semana, sin migración, un campo nuevo en una respuesta existente

| # | Qué | Archivos | Tamaño |
| --- | --- | --- | --- |
| A1 | **Ficha de pieza en el sitio:** zoom con gestos, precio + ahorro, disponibilidad, línea «cómo se compra», barra fija con «Lo quiero», hoja de tres opciones, mensajes prellenados nuevos. Copiar constantes de apartado/envío de `venta.js` como ya se copia `CATEGORIAS`. | `site/public/catalogo.js`, `styles.css`, `index.html` (dialog) | M |
| A2 | **Tarjetas del sitio:** «Lo quiero» abre la ficha; quitar «Ver foto»; sello «¡Última pieza!» en el catálogo general; línea «● Disponible». Requiere A4. | `catalogo.js` `tarjeta()`, `styles.css` | S |
| A3 | **Portal:** novedades → ficha (misma de A1, movida a un módulo compartible o copiada: decidir en el PR respetando que el sitio no importa de `app/`); catálogo completo con chips y «Ver más» dentro del portal; «Lo quiero» con las mismas tres opciones. Novedades visibles sin sesión (D7). | `app/public/portal.html`, `portal.js`, `portal.css`; permitir `/categorias.js` en el host del portal si se reutiliza | M |
| A4 | **API:** `ultima: true` cuando `stock = 1` en la lista de `/api/catalogo` (hoy solo en `destacados`); `llegado_en` (fecha de captura, solo día) para «Llegó esta semana». Sin exponer cantidades. Prueba en `catalogo.test.ts`. | `app/src/catalogo.ts` | S |
| A5 | **Textos de certeza en el sitio:** reemplazar las cinco frases de duda (H7) y poner apartado/envío en «Cómo comprar» y en la sección Ropa. Revisar con `docs/marca/VOZ.md`. | `site/public/index.html` | S |
| A6 | **Medición mínima:** eventos `ficha_abierta`, `lo_quiero`, `whatsapp_abierto`, `compartir` con código de pieza y origen (sitio/portal), sin cookies ni datos personales. D1 (31/10): Workers Analytics Engine: binding `analytics_engine_datasets` en `wrangler.jsonc` y `POST /api/catalogo/evento` con el tope por IP que ya existe (`LIMITE_PORTAL`). | `app/src/catalogo.ts`, `wrangler.jsonc`, `catalogo.js`, `portal.js` | S–M |
| A7 | **Entrar y registrarse con menos pasos** (sección 4.1): reCAPTCHA invisible, autoenvío del código, beneficios antes del teléfono, volver a la pieza, una casilla (si D10) y consentimiento como texto (si D9). | `app/public/portal.html`, `portal.js`, `portal.css`; `docs/CONTRATO-PORTAL.md` si D9 | S |

Validación de la fase: `npm test`, `npm run typecheck`, `python tools/validate_assets.py`, `python tools/validate_site.py`, `node tools/check_site_catalogo.cjs`; capturas a 360 px y 390 px; **las cinco tareas de la sección 7 con tres personas**.

### Fase «Después» — 2 a 4 semanas: apartar y pagar sin hablar con nadie

| # | Qué | Reutiliza | Decisión previa |
| --- | --- | --- | --- |
| B1 | **HECHO (#668, `POST /api/portal/apartar` + «Apartar aquí» en la ficha; 24 h sin pago, tope 3, `PORTAL_DATOS_PAGO`; contrato en `CONTRATO-PORTAL.md`).** **Apartar desde el portal.** `POST /api/portal/apartar {codigo, entrega}` crea un pedido de #269 (apartado $100 por D8, 7 días, `vendedora` = «portal», `cliente_id` del socio) y baja la existencia en el mismo batch. Responde el importe a pagar, la CLABE y la clave que debe traer la transferencia. | `pedidos.ts`, `portal.ts`, `transferencias.ts`, `venta.js` (`anticipoMinimoDe` → $100) | D5 resuelta: el socio aparta en línea; el invitado va a WhatsApp con el aviso de beneficios |
| B2 | **HECHO (#670: comprobante y reporte desde el portal; la tienda lo acepta con el abono).** **Pagar el apartado:** el cliente transfiere y sube el comprobante o la clave de rastreo desde el portal; la tienda lo acepta en `/pedidos` como hoy con las revendedoras. Aviso push al equipo. | `pagos-reportados.ts` (#609), `avisos.ts` | Ninguna |
| B3 | **HECHO (#669: `GET /api/portal/apartados`, cancelar, sección en el monedero).** **«Mis apartados» en el portal:** vence en N días (cuenta regresiva, P9 de REVENDEDORAS), cuánto falta por pagar, «listo para recoger», envío del viernes con guía. | `pedidos.ts` lectura filtrada por `cliente_id` | Ninguna |
| B4 | **Link de pago de Mercado Pago por pedido** (tarjeta, SPEI, efectivo en OXXO): el Worker crea el link y la notificación de pago cierra el anticipo solo. | Credenciales nuevas en el Worker, webhook | **D4 (31/10): no por ahora; reabierta el 13/12/2026 (#1118).** **EN CURSO, no hecho:** el servidor (pedido en línea, notificación, reembolsos, ticket) y el botón «Pagar con tarjeta» con el formulario del invitado ya están en la rama; faltan la prueba de las llamadas a Mercado Pago con credenciales de prueba (Tarea 12), la migración 099 y el despliegue, y la prueba en un celular. Ojo: no es «link por pedido» con SPEI/OXXO; solo tarjeta y saldo de Mercado Pago, por el total |
| B5 | **Vista previa por pieza al compartir** (`og:image` con la foto, título con nombre y precio): requiere que `eldolaron.com/?pieza=` pase por un Worker que sirva el HTML con las etiquetas correctas. «Compartir» en la ficha con `navigator.share`. | `site/wrangler.jsonc` + script nuevo | Cambio estructural del sitio: anotar en Issue |
| B6 | **Filtros que sirven:** talla (ropa y calzado) y bandas de precio ($50 / $80 / $100 / $150 / $200+); «Llegó esta semana». **Hecho en el PR de #672 (sin desplegar):** `GET /api/catalogo` acepta `talla` (igualdad normalizada), `precio_min`/`precio_max` (centavos, inclusivos), `dias` (1–30) y `tallas=1` (devuelve `tallas`, las distintas de la categoría y búsqueda actuales con los demás filtros, en el orden de `tallas.js`); el sitio y el portal muestran chips de precio, «Llegó esta semana» y un menú de talla, y guardan los filtros en la URL (`?categoria=&talla=&precio_max=&dias=`). Los filtros solo aparecen si la API responde `tallas`: desplegar el Worker antes que el sitio. «Llegó hoy» quedó como «esta semana» (7 días) por decisión del Issue. | `catalogo.ts` ya filtraba por `q` y categoría | Ninguna |
| B7 | **El asistente manda la ficha:** permitirle pegar `https://eldolaron.com/?pieza=ED-…` cuando el cliente pregunta por una pieza concreta, y ofrecer «Lo quiero» desde ahí. | `whatsapp/asistente.mjs` (regla de enlaces) | Revisar con #499 |

### Fase «Más adelante» — decisiones de negocio, no de diseño

| # | Qué | Por qué espera |
| --- | --- | --- |
| C1 | Pago con tarjeta directo en la ficha (Checkout Pro o similar). **EN CURSO (#1118, reabierta el 13/12/2026):** «Comprar ya» abre el resumen y de ahí «Pagar $TOTAL con tarjeta» lleva a Mercado Pago (Checkout Pro, no un formulario dentro de la ficha). Queda lo mismo que en B4: Tarea 12, migración, despliegue y prueba en celular. | Comisión ≈ 3.5 % + $4 + IVA por operación en tickets de $50–$300; el dinero entra a una caja virtual `en-linea`, fuera del corte de las cajas físicas. |
| C2 | **HECHO (#681: portal en el PR #682, sitio en el siguiente).** Apartar varias piezas en un pedido (los pedidos ya tienen líneas): carrito, «Comprar ya» y resumen de un paso, ver 4.2. | Isaac lo pidió el 1/11, sin esperar la medición. |
| C3 | Reseñas de la tienda (Google) y foto del local en la ficha | Necesita reseñas reales acumuladas. |
| C4 | Entrega local el mismo día en Soledad («Llega hoy») | Costo y logística; hoy envíos solo los viernes. |
| C5 | Catálogo oficial de WhatsApp (Commerce Manager) sincronizado desde D1 | Integración nueva con Meta; duplicaría la fuente visible de stock. |
| C6 | Video de 10 s por pieza de más de $300 | Costo de captura por pieza; probar con 10 piezas. |

---

## 6. Qué medir

| Paso del embudo | Cómo se cuenta | Base hoy | Meta a 30 días [CRITERIO] |
| --- | --- | --- | --- |
| Catálogo visto (sitio o portal) | evento `catalogo` (A6) | Desconocida | — |
| Ficha abierta | `ficha_abierta` + código | Desconocida | ≥ 25 % de quienes ven el catálogo |
| «Lo quiero» tocado (abre WhatsApp) | `lo_quiero` | Desconocida | ≥ 10 % de las fichas abiertas |
| Apartado registrado | `pedidos` en D1 (ya existe) | Se puede sacar hoy de `/pedidos` | ≥ 30 % de los «Lo quiero» con apartar |
| Venta cerrada con pedido | `ventas.pedido_id` (ya existe) | Se puede sacar hoy | ≥ 70 % de los apartados (el resto vence) |

Las dos últimas filas ya se pueden medir **hoy**, antes de tocar nada: cuántos pedidos por semana nacen de WhatsApp y cuántos se cierran. Ese es el número de base del plan. Lo demás requiere A6.

### 6.1 Cómo consultar los eventos (A6, Issue #651)

Los eventos de la ficha se guardan en Workers Analytics Engine, dataset `el_dolaron_eventos` (el sandbox usa `el_dolaron_eventos_sandbox`), con el binding `EVENTOS`. El dataset se crea solo con la primera escritura tras el deploy. Cada punto lleva `blob1` = evento, `blob2` = código de pieza, `blob3` = origen (`sitio` o `portal`); nada de IP, agente de usuario, cookies ni datos de personas. Eventos que manda el cliente desde el 1/11: `ficha_abierta`, `lo_quiero` (abre WhatsApp: desde #681 es el enlace «¿Dudas? Pregunta por WhatsApp»), `compartir`, `apartado_portal` (por pieza apartada) y, de #681, `carrito_agregar`, `comprar_ya` y `carrito_apartar` (por pieza, cuando el pedido salió del carrito). El servidor sigue aceptando también `apartar_recoger`, `apartar_envio`, `preguntar` y `whatsapp_abierto` por compatibilidad; ya no se mandan. El evento `catalogo` de la tabla de arriba no se mide todavía.

Se consulta con la [SQL API de Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/) (`POST https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/analytics_engine/sql`, el SQL va en el cuerpo). Necesita un token de API con permiso **Account Analytics: Read**, que crea Isaac en el panel de Cloudflare; no se guarda en el repositorio.

```sql
-- Embudo de los últimos 7 días
SELECT blob1 AS evento, count() AS n
FROM el_dolaron_eventos
WHERE timestamp > NOW() - INTERVAL '7' DAY
GROUP BY evento
ORDER BY n DESC

-- Piezas con más "Lo quiero"
SELECT blob2 AS codigo, count() AS n
FROM el_dolaron_eventos
WHERE blob1 = 'lo_quiero' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY codigo ORDER BY n DESC LIMIT 20
```

Las cifras son conteos de eventos, no de personas (no hay identificador). Un panel dentro de la app queda para después.

**Clics de `/enlaces` (Issue #1024).** Mismo endpoint y dataset. El sitio manda `{"evento":"enlace_clic","boton":"<id>","utm_source":"…","utm_campaign":"…","utm_content":"…"}` y el servidor guarda `blob1` = `enlace_clic`, `blob2` = id del botón, `blob3` = `utm_source`, `blob4` = `utm_campaign`, `blob5` = `utm_content` (vacío si la URL no los trae). El id sale de una lista blanca (`BOTONES_ENLACES` en `catalogo.ts`; un id desconocido responde 400) y cada utm se pasa a minúsculas, solo `[a-z0-9_-]`, máximo 40 caracteres. Ids: `vitrina_pieza`, `vitrina_catalogo`, `dolarones`, `whatsapp`, `instagram`, `facebook`, `saldo`, `compartir`, `qr` y, por tienda (`soledad`, `romero`, `salk`), `grupo_<tienda>` (lista de grupos), `llegar_<tienda>`, `calle_<tienda>` y `tienda_grupo_<tienda>` (tarjeta de la tienda). Solo cuenta clics con botón principal, no personas.

```sql
-- Clics por botón y por anuncio (utm_content), últimos 7 días
SELECT blob2 AS boton, blob5 AS utm_content, count() AS clics
FROM el_dolaron_eventos
WHERE blob1 = 'enlace_clic' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY boton, utm_content
ORDER BY clics DESC
```

**Clics al grupo de WhatsApp (Issue #1044).** Ruta medible `https://eldolaron.com/g/<tienda>/<origen>` en el Worker del sitio (`site/src/worker.mjs`): registra el clic y responde 302 al grupo de esa tienda. `tienda` ∈ `soledad`, `romero`, `salk`; `origen` ∈ `pagina` (los tres botones de `https://eldolaron.com/grupos`) o `bot` (el botón «Unirme al grupo» del asistente de WhatsApp) o `alta` (el mensaje de bienvenida que la caja manda al socio recién registrado, con el grupo de la tienda de la cuenta que lo registró; Issue #1147). El destino sale de la lista `site/src/grupos.mjs`, nunca de un parámetro; una tienda u origen desconocidos redirigen a `https://eldolaron.com/grupos` y no registran nada. Acepta `utm_source`, `utm_campaign` y `utm_content` (por ejemplo `https://eldolaron.com/grupos?utm_source=facebook&utm_campaign=dic-26&utm_content=video1`; la página los reenvía a los botones). El Worker del sitio no tiene el dataset: manda `{"evento":"grupo_clic","tienda":"…","origen":"…","utm_source":"…","utm_campaign":"…","utm_content":"…"}` a `POST /api/catalogo/evento` (sin esperarlo; si falla, la persona llega al grupo igual) y la app guarda `blob1` = `grupo_clic`, `blob2` = tienda, `blob3` = origen, `blob4` = `utm_source`, `blob5` = `utm_campaign`, `blob6` = `utm_content` (mismo saneo que `enlace_clic`). No se cuentan las vistas previas ni los rastreadores (User-Agent de WhatsApp, `facebookexternalhit` y bots comunes, peticiones sin User-Agent, `HEAD` y `Sec-Purpose: prefetch`): se redirigen sin registrar. Nada de IP, teléfono, cookies ni identificadores. **Límite:** se mide el clic, no la entrada al grupo (WhatsApp no informa quién se unió; la entrada real solo se ve en el número de integrantes de cada grupo) y un robot desconocido o una persona que toca dos veces suman clics. El evento pasa por el tope por IP del host público (100 por minuto): el Worker del sitio comparte esa llave, así que un pico enorme puede dejar clics sin contar, pero nunca sin redirigir.

```sql
-- Clics por día, tienda, origen y variante del anuncio (utm_content), últimos 14 días
SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS dia, blob2 AS tienda, blob3 AS origen, blob6 AS variante, count() AS clics
FROM el_dolaron_eventos
WHERE blob1 = 'grupo_clic' AND timestamp > NOW() - INTERVAL '14' DAY
GROUP BY dia, tienda, origen, variante
ORDER BY dia DESC, clics DESC
```

**Registros del portal por red (Issue #748).** Cada membresía nueva creada desde el portal deja un punto en el mismo dataset: `blob1` = `registro_portal`, `blob2` = red de origen, `index1` = `registro_portal`. Nada más: ni teléfono, ni cuenta, ni campaña. La red sale del `utm_source` con que se abrió el portal (se recuerda en la pestaña con `sessionStorage`) y el servidor la reduce a una lista cerrada: `meta` (también `facebook`, `instagram`, `fb`, `ig`), `tiktok`, `whatsapp`, `otro` (cualquier otro valor) y `directo` (sin `utm_source`). No cuentan el reintento, quien ya era socio ni el alta hecha en la caja. Un anuncio que no lleva directo al portal, o cuyo enlace no trae `utm_source`, sale como `directo`.

```sql
-- Registros por día y red, últimos 30 días
SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS dia, blob2 AS red, SUM(_sample_interval) AS registros
FROM el_dolaron_eventos
WHERE blob1 = 'registro_portal' AND timestamp > NOW() - INTERVAL '30' DAY
GROUP BY dia, red
ORDER BY dia DESC, registros DESC
```

**Búsquedas (Issue #1094).** Cada búsqueda de producto deja un punto en el mismo dataset: `blob1` = `busqueda`, `blob2` = superficie, `blob3` = tipo (`texto` o `codigo`), `blob4` = término, `blob5` = cubeta de resultados, `double1` = cuántos resultados, `index1` = `busqueda`. Nada de IP, agente, cuenta, cajero ni identificador de sesión.

- **Superficie** (lista cerrada): `sitio` y `portal` (`/api/catalogo`, según el `Origin` de la petición: `https://eldolaron.com` es `sitio`, lo demás `portal`), `vender`, `inventario` (modo Buscar), `pieza`, `mercadolibre` y `asistente` (`buscarProductos`: el `q` que recibe la herramienta, no el mensaje de la persona). La caja busca en el navegador sobre su copia local y no registra.
- **Término**: minúsculas, sin acentos, espacios colapsados, 40 caracteres como máximo. Una consulta que es código (`ED-…`, solo dígitos con o sin espacios y `. - ( ) +`, o con una corrida de 7 o más dígitos dentro del texto, p. ej. un teléfono dentro de un nombre) se guarda con `blob3` = `codigo` y `blob4` vacío: el valor nunca se guarda. Una consulta con `@` o vacía no deja nada.
- **Cubeta** (`blob5`): `0` (cero de verdad: se revisó todo el catálogo), `0_parcial` (cero, pero quedaban piezas por revisar: `/api/vender` e inventario leen el catálogo por tramos), `1-5` y `6+`. En `0_parcial` el término **no** se puede dar por «no lo tenemos». El asistente nunca pasa de 5 (devuelve 5 como máximo), así que su cubeta más alta es `1-5`.
- **Una por intención, no por tecla.** `sitio`, `portal` y `vender` registran en el servidor solo cuando la petición trae `registrar=1`, que el navegador añade a la petición que nace de **enviar** el formulario (no al cambiar un filtro, paginar, recargar, volver atrás ni pedir sugerencias), y solo en la primera página (en `vender`, la pantalla encadena hasta 5 tramos vacíos (#1095): los intermedios llevan `encadenar=1` y no cuentan; se registra una vez, con el último); en `/api/catalogo` el número es el `total` real. `inventario`, `pieza` y `mercadolibre` consultan mientras se escribe, así que el navegador avisa con `POST /api/busqueda {superficie, q, encontrados, agotada}` (204; `registro-busqueda.js`): cuando la consulta lleva 1.5 s sin cambiar tras pintar resultados, o antes si se pulsa Enter, se escanea o se abre un resultado, y nunca dos veces seguidas por la misma consulta. En `inventario` y `mercadolibre` solo cuenta la primera página de resultados (`encontrados` = lo que trajo, no el total). Lo que sigue sin registrarse: el buscador de «Mis ventas» y los canjes por código de `/vender`, que no buscan producto.
- **Antes de desplegar**, revisar con Isaac si la política de privacidad del sitio debe decir que se guardan los términos de búsqueda de forma anónima.

Se cuenta con `SUM(_sample_interval)`, no con `count()`: con mucho tráfico Analytics Engine guarda una muestra y `_sample_interval` dice a cuántos puntos reales representa cada fila guardada. Analytics Engine no tiene funciones de ventana, así que «los 50 de cada superficie en cada semana» son estas consultas, una por superficie y semana (cambia la superficie y las dos fechas, que van explícitas para que la semana empiece donde se quiera); la última las junta para ver cuántas búsquedas hubo.

```sql
-- Las 50 búsquedas más frecuentes de una superficie en una semana (texto; los códigos no tienen término)
SELECT blob4 AS termino, SUM(_sample_interval) AS busquedas
FROM el_dolaron_eventos
WHERE blob1 = 'busqueda' AND blob2 = 'sitio' AND blob3 = 'texto'
  AND timestamp >= toDateTime('2026-12-14 00:00:00') AND timestamp < toDateTime('2026-12-21 00:00:00')
GROUP BY termino
ORDER BY busquedas DESC
LIMIT 50

-- Las 50 que dieron cero de verdad (para sinónimos, errores frecuentes y mercancía que se pide y no hay);
-- con blob5 = '0_parcial' salen las que dieron cero pero quedaban piezas por revisar
SELECT blob4 AS termino, SUM(_sample_interval) AS busquedas
FROM el_dolaron_eventos
WHERE blob1 = 'busqueda' AND blob2 = 'sitio' AND blob3 = 'texto' AND blob5 = '0'
  AND timestamp >= toDateTime('2026-12-14 00:00:00') AND timestamp < toDateTime('2026-12-21 00:00:00')
GROUP BY termino
ORDER BY busquedas DESC
LIMIT 50

-- Resumen por semana (bloques de 7 días, no lunes a domingo) y superficie: búsquedas, con cero y cuántas fueron códigos (sin valor)
SELECT toStartOfInterval(timestamp, INTERVAL '7' DAY) AS semana, blob2 AS superficie,
  SUM(_sample_interval) AS busquedas,
  SUM(IF(blob5 = '0', _sample_interval, 0)) AS con_cero,
  SUM(IF(blob3 = 'codigo', _sample_interval, 0)) AS codigos
FROM el_dolaron_eventos
WHERE blob1 = 'busqueda' AND timestamp > NOW() - INTERVAL '28' DAY
GROUP BY semana, superficie
ORDER BY semana DESC, busquedas DESC
```

---

## 7. Prueba con personas reales (antes y después de «Ahora»)

Tres clientes (no personal, no familia que ya conoce la app), cada una con su propio teléfono, en la tienda o por videollamada. Se cronometra y se anota dónde dudan. Cinco tareas:

| # | Tarea | Éxito |
| --- | --- | --- |
| T1 | «Encuentra una prenda de tu talla que cueste menos de $150.» | La encuentra en menos de 2 minutos sin ayuda. |
| T2 | «Mira la foto de cerca para ver si tiene detalles.» | Usa doble toque o pellizco y lo logra al primer intento. |
| T3 | «Apártala.» | Llega al mensaje de WhatsApp con la pieza y el importe del apartado sin escribir nada. |
| T4 | «¿Cuánto te costaría que te la mandaran y cuándo llegaría?» | Lo dice sin salir de la ficha. |
| T5 | «Mándasela a una amiga.» | Comparte un enlace que abre esa pieza (B5 para que la vista previa muestre la foto). |
| T6 | «Regístrate para ver tu apartado aquí.» (desde la hoja de «Lo quiero») | Termina en menos de 60 segundos y vuelve a la pieza. |

Resultado esperado tras «Ahora»: T1–T4 y T6 en 3 de 3; T5 depende de B5.

---

## 8. Decisiones (Isaac, 31/10/2026, en respuesta al Issue #643)

| # | Decisión | Respuesta de Isaac | Efecto en el plan |
| --- | --- | --- | --- |
| D1 | Cómo medir | **Workers Analytics Engine autorizado** («let's set it up») | A6: binding nuevo en `wrangler.jsonc` + `POST /api/catalogo/evento` |
| D2 | Verbo del botón | **«Lo quiero»** | Tarjeta y ficha; «Apartarla» dentro de la hoja |
| D3 | «Disponible hoy» con caché de 5 min | **Sí** | Con «Actualizado hace N min» chiquito |
| D4 | Mercado Pago | **No por ahora; sin servicios nuevos.** **REABIERTA el 13/12/2026 (#1118):** Isaac autorizó el pago con tarjeta por Mercado Pago, diseño en [PAGO-EN-LINEA-MERCADO-PAGO.md](PAGO-EN-LINEA-MERCADO-PAGO.md). Los apartados de $100 siguen siendo solo transferencia + comprobante. | B4 vuelve al plan y C1 se adelanta; la tarjeta paga el total del pedido (no hay apartado con tarjeta) |
| D5 | Apartar sin registrarse | **Se puede «continuar como invitado», avisando lo que gana al registrarse** | Invitado → WhatsApp prellenado; socio → apartado en línea (B1); sección 4.1 S3 |
| D6 | Condición A/B/C pública | **Sí** | Hoy el catálogo público solo incluye piezas A (`PUBLICABLE` en `mercadolibre.ts` excluye `danado` y `liquidacion`): la ficha dice «Condición A · Como nueva». Publicar B/C sería otra decisión |
| D7 | Catálogo sin sesión en el portal | **Sí** | A3 |
| D8 | Qué publicar | **«Envío nacional gratis a partir de $1,000» y «Aparta con $100»** | A1 y A5; supuestos abajo |

**Supuestos derivados de D8** (si alguno está mal, corregir en el Issue #643 antes de A5):

1. **Confirmado por Isaac el 1/11/2026 (Issue #662).** El apartado pasa de 15 % a **$100 fijos** para cualquier pieza, se recoja o se envíe; una pieza de menos de $100 se paga completa (`anticipoMinimoDe = min(subtotal, ANTICIPO)`). La app (`venta.js`, `/pedidos`, `/vender`, tablero) y el bot de WhatsApp ya lo dicen; el Worker de WhatsApp se despliega aparte.
2. Debajo de $1,000 el envío sigue costando **$99** (`ENVIO_COSTO`) y se dice en la ficha para no esconder cargos. En la tarjeta basta «Envío gratis desde $1,000».
3. Los datos oficiales del 22/10 hablaban de 15 %. `app/src/legal.ts` no contiene la regla de apartado (verificado en #662): no hay texto legal que cambiar por esto.

**Pendientes nuevos (de la sección 4.1):**

| # | Decisión | Recomendación |
| --- | --- | --- |
| D9 | Consentimiento SMS como texto bajo el botón en vez de casilla (S6). Cambia una línea de `docs/CONTRATO-PORTAL.md`. | **Decidida: sí** (31/10/2026, #656). Es el patrón de ML, Amazon y Uber, y el aviso sigue visible antes de enviar. |
| D10 | Una sola casilla «18 años + bases + aviso» (S5). El servidor no cambia. | **Decidida: sí** (31/10/2026, #656). |
| D11 | Cifra de beneficio en la portada del portal (S3): «10 D por cada $100». | **Decidida: publicar «10 D por cada $100»** (31/10/2026, #656); si #635 la cambia, se actualiza el texto. |

---

## 9. Fuentes

- Baymard Institute, *Mobile image gestures* [LEÍDO]: https://baymard.com/blog/mobile-image-gestures
- Baymard, guideline #779 *Zoomed image quality* (solo título, de pago) [RESUMEN]: https://baymard.com/guidelines/779-zoomed-image-quality-in-product-page-image-gallery
- Nielsen Norman Group, *E-commerce product pages* [LEÍDO]: https://www.nngroup.com/articles/ecommerce-product-pages/
- Racklify, *What is a TikTok Shop product detail page* [LEÍDO, glosario de tercero]: https://racklify.com/encyclopedia/what-is-a-tiktok-shop-product-detail-page/
- Meta, carritos en WhatsApp (2020) [LEÍDO, prensa]: https://about.fb.com/es/news/2020/12/facilitamos-la-experiencia-de-compra-en-whatsapp-con-la-implementacion-de-carritos
- Expansión, catálogo de WhatsApp Business en México (2019) [RESUMEN]: https://expansion.mx/tecnologia/2019/11/08/whatsapp-ahora-te-permitira-vender-por-catalogo
- Mercado Pago, link de pago y Checkout Pro [LEÍDO parcial, oficial]: https://www.mercadopago.com.mx/blog/hot-sale-integra-mercado-pago · comisión 3.49 % + $4 + IVA [RESUMEN, calculadora de terceros, verificar en el panel]: https://calcforlife.com/es/calculadora-mercado-pago-comisiones/
- Aurora Inbox, estadísticas de e-commerce por WhatsApp en Latinoamérica 2026 [LEÍDO, proveedor, cifras con errores]: https://www.aurorainbox.com/en/2026/03/04/estadisticas-ecommerce-whatsapp-latam/
- Guías de barra fija de compra (proveedores, cifras dispares) [RESUMEN]: https://gempages.net/blogs/shopify/sticky-add-to-cart · https://cartylabs.com/blog/shopify-sticky-add-to-cart-bar
- Patrones de Mercado Libre, Amazon y TikTok Shop [OBSERVADO]: apps y sitios públicos; sin captura de esta fecha. Si hace falta evidencia, un agente con navegador puede documentarlos con capturas en el Issue.
- Repositorio [CÓDIGO]: `app/public/portal.js`, `portal.html`, `portal.css`; `site/public/catalogo.js`, `index.html`, `styles.css`; `app/src/catalogo.ts`, `pedidos.ts`, `pagos-reportados.ts`, `portal.ts`; `app/public/venta.js`; `whatsapp/asistente.mjs`; `docs/REVENDEDORAS-UX.md`, `CONTRATO-PORTAL.md`, `CEP-BANXICO.md`.
