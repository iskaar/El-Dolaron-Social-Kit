# Pago con tarjeta en línea con Mercado Pago (Issue #1118)

13/12/2026 · **Diseño aprobado por Isaac el 13/12/2026** («me gusta»), con sus respuestas a P1 y P6 ya incorporadas; no cambia código. Revisado por un lector independiente el mismo día (sus correcciones al código citado ya están incorporadas). Reabre la decisión D4 de [UX-COMPRA.md](UX-COMPRA.md) («Mercado Pago: no por ahora», 31/10). Leído sobre `main` 59a07d7.

Marcas: **[ISAAC]** = lo decidió Isaac en la conversación del 13/12; **[PROPUESTA]** = lo propone este documento y Isaac lo puede corregir; **[CÓDIGO]** = leído en el repositorio; **[MP-LEÍDO]** = leído en la documentación o ayuda de Mercado Pago México el 13/12 (la herramienta devuelve un resumen de la página, no el HTML); **[SIN VERIFICAR]** = memoria o inferencia: se confirma con una llamada real en sandbox antes de depender de ello.

Documentos hermanos: [UX-COMPRA.md](UX-COMPRA.md) (la ficha, el carrito y el resumen), [CONTRATO-PORTAL.md](CONTRATO-PORTAL.md) (qué puede hacer el host público), [OPERACION-Y-ENTREGAS.md](OPERACION-Y-ENTREGAS.md), [app/AGENTS.md](../app/AGENTS.md).

---

## 1. Para qué

Hoy nadie puede pagarle a El Dolarón sin que una persona revise un comprobante. El objetivo es que un cliente, **sin registrarse**, pague su pedido completo con tarjeta desde el celular y reciba un ticket con el que le entregan, y que la tienda no se quede con dinero de una pieza que ya no existe (a veces una pieza publicada fue robada).

## 2. Lo decidido

| # | Decisión | Marca |
| --- | --- | --- |
| 1 | Los **apartados no cambian**: $100, solo transferencia + comprobante, solo socios. | [ISAAC] |
| 2 | Con tarjeta se paga **solo el total** del pedido (piezas + envío). No hay apartado con tarjeta. | [ISAAC] |
| 3 | Se puede pagar **como invitado**: nombre, correo y teléfono, sin SMS ni cuenta. | [ISAAC] (los tres datos: [PROPUESTA]) |
| 4 | Se manda un **ticket por correo**, con un **QR** que el cliente presenta para que le entreguen. | [ISAAC] |
| 5 | El dinero **no se da por cobrado hasta que piso confirme** que cada pieza está. | [ISAAC] |
| 6 | Camino B: **se cobra al momento y se reembolsa** lo que falte (parte o todo). No se usa la «reserva de fondos» de Mercado Pago. | [ISAAC] |
| 7 | Para entregar basta el QR o la clave del ticket; **sin ticket, los últimos 4 dígitos del teléfono** con que se hizo el pedido. Lo más fácil y seguro, a criterio de este documento (R16). | [ISAAC] |
| 8 | La cuenta de Mercado Pago que recibe **cambiará más adelante**; lo contable no detiene esto. | [ISAAC] |

## 3. Metas, lo que no se hace y lo que sería un fracaso

**Metas.** (a) Pagar el total con tarjeta de crédito, débito o saldo de Mercado Pago, sin cuenta. (b) Que el pago se registre solo, sin que nadie acepte un comprobante. (c) Que el cliente tenga un ticket con QR y que la tienda lo pueda validar. (d) Que una pieza faltante se reembolse sola y quede registrada.

**No se hace (v1).** Apartado con tarjeta. Efectivo en OXXO, SPEI o meses sin intereses por Mercado Pago. Tarjetas guardadas. Gastar Dolarones en línea. Reembolsos por otros motivos desde la app (cambio de opinión, devolución) de un pedido ya entregado o enviado: los hace gerencia en el panel de Mercado Pago y la app solo se entera y avisa (antes de entregarlo, R21). Historial de compras del invitado.

El formulario de tarjeta dentro de nuestras páginas quedaba fuera de la v1; #1318 lo abrió con autorización de Isaac del 30/12/2026, solo en eldolaron.com. La app sigue sin ver el número, el vencimiento ni el código: el formulario es de Mercado Pago y a la app solo le llega un token de un solo uso.

**Sería un fracaso aunque «funcione».**

- Cobrar un monto distinto al que calcula el servidor con los precios de D1.
- Aplicar dos veces el mismo pago, o reembolsar dos veces la misma pieza.
- Regresar a la venta una pieza de un pedido ya pagado.
- Que el dinero de Mercado Pago aparezca en el corte de una caja física.
- Un QR que otra persona pueda adivinar o fabricar para llevarse el pedido.
- Un secreto en el repositorio, en un Issue o en un log (el repositorio es público).

## 4. Restricciones

- **Mercado Pago, lo que se leyó.** La reserva de fondos (`capture=false`) existe pero la documentación solo muestra tarjeta de crédito, caduca en 5 o 7 días según la página, y las páginas se contradicen sobre la captura parcial [MP-LEÍDO]: por eso se eligió B. Reembolso total o parcial hasta 180 días después de aprobado [MP-LEÍDO]; hace falta saldo disponible en la cuenta para reembolsar [MP-LEÍDO]; al devolver un pago Mercado Pago no cobra su comisión [MP-LEÍDO, ayuda]; el banco tarda de 2 a 31 días hábiles en regresar el dinero a la tarjeta [MP-LEÍDO, ayuda]. La notificación `payment` no trae el detalle: se consulta `GET /v1/payments/{id}` con el token; hay que responder 200 en 22 s y reintenta cada 15 min [MP-LEÍDO, vía `agent/claude/593-mercado-pago`]. La firma `x-signature` (HMAC) [SIN VERIFICAR]. Checkout Pro (preferencia + redirección), exclusión de medios de pago y vencimiento de la preferencia [SIN VERIFICAR].
- **La cuenta.** La aplicación de Mercado Pago es **otra** que la de Mercado Libre (apps separadas desde el 30/08/2026, `docs/MERCADOLIBRE-API.md`), y el dinero cae en la cuenta dueña de las credenciales. Basta su Access Token de producción como secreto del Worker; no hay OAuth que implementar [MP-LEÍDO, misma rama].
- **Comisión** ≈ 3.5 % + $4 + IVA por cobro, sin verificar en el panel; la absorbe la tienda.
- **Proyecto** ([app/AGENTS.md](../app/AGENTS.md)): centavos enteros; D1 es el único maestro de existencias; el servidor decide precio y monto; ante un efecto externo se guarda la intención y se permite recuperar, sin esperar HTTP dentro de un batch; migración nueva y aditiva que corre Isaac antes del deploy; sin dependencias nuevas (la API de Mercado Pago se llama con `fetch`); el host público niega todo por defecto; un PR por unidad coherente.
- **Autorización de servicio y credenciales:** Isaac la dio el 13/12 («ya tenemos el acceso a su API»); queda registrada en #1118. No se amplía a otros medios o productos de Mercado Pago sin preguntarle.
- **Correo:** la app solo manda correos a dueños (`avisos.ts`, binding `CORREO`, remitente `avisos@eldolaron.com`) [CÓDIGO]. Mandar a direcciones de clientes necesita Workers Paid (la cuenta lo tiene) y **no está probado**.

## 5. Caminos considerados

| | A. Reservar y cobrar al confirmar | **B. Cobrar y reembolsar lo que falte (elegido)** | C. No bajar existencia hasta que el pago se apruebe |
| --- | --- | --- | --- |
| Qué es | Mercado Pago aparta el monto en la tarjeta; se captura cuando piso confirma. | Checkout Pro cobra al momento; piso confirma; lo que falte se reembolsa por API. | Como B, pero la pieza sigue a la venta mientras el cliente paga. |
| A favor | Si falta la pieza nunca hubo cargo. | Crédito, débito y saldo; reembolso parcial; el cliente paga en la página de Mercado Pago; menos código. | Nadie puede dejar piezas trabadas sin pagar. |
| En contra | Débito sin confirmar (la mayoría de los clientes); captura parcial dudosa; formulario de tarjeta en nuestra página; caduca en 5–7 días. | Cuando falta una pieza el cliente ve el cargo y espera el reembolso del banco. | Dos personas pueden pagar la misma pieza única; la segunda recibe un reembolso que tarda días. |
| Veredicto | Descartado por Isaac el 13/12. | **Elegido por Isaac el 13/12.** | Descartado: cambia un abuso improbable por una mala experiencia segura. |

## 6. El recorrido

### 6.1 El cliente

0. **Dónde ocurre (#1316, Isaac 29/12/2026).** Quien compra en eldolaron.com se queda en eldolaron.com: la hoja, el formulario, «Pedidos por pagar» y el ticket son los de abajo, con los mismos módulos del portal (`apartar.js`, `pedidos-por-pagar.js` y `ticket-cliente.js`, copias idénticas que el CI compara) y la misma API. Para pagar sale a la página de Mercado Pago y regresa a `https://eldolaron.com/pedido/<clave>`, salvo que esté prendido el formulario dentro del sitio (#1318, 6.3). Lo prende `COMPRA_EN_SITIO` en `app/wrangler.jsonc`; sin ella, el sitio manda al portal como antes. Apartar con $100 por transferencia es de socios y sigue en el portal.
1. En la ficha o el carrito toca «Comprar ya» y llega al **resumen** de siempre (piezas, total, recoger o envío). Debajo hay dos formas de cerrar:
   - **«Pagar $TOTAL con tarjeta»**: para cualquiera, con o sin sesión.
   - **«Apartar con $100 (transferencia)»**: solo socios, como hoy. Al invitado se le ofrece registrarse o WhatsApp, como hoy.
2. Sin sesión, «Pagar con tarjeta» pide **nombre, correo y teléfono (10 dígitos)**, con el aviso de privacidad enlazado antes del botón. Con sesión, nombre y teléfono salen del socio y solo se pide el correo; el pedido es igual al de un invitado (ticket por enlace, no aparece en «Mis apartados»: ver sección 8). Si el pedido es con envío se pide además la **dirección** (calle y número, colonia, código postal, ciudad y estado) [PROPUESTA: hoy la dirección se pide por WhatsApp y el pedido no la guarda].
3. Toca «Ir a pagar». Las piezas quedan fuera del catálogo y el navegador va a la página de **Mercado Pago**, que solo ofrece tarjeta de crédito, débito y saldo de Mercado Pago. **En eldolaron.com con la llave pública puesta (#1318)** el botón dice «Continuar»: la misma hoja enseña el formulario de tarjeta de Mercado Pago (Card Payment Brick; solo tarjeta, una exhibición), por el total que dice el servidor; el servidor cobra y la hoja enseña el resultado. Si el banco pide confirmar (3DS), se hace ahí mismo.
4. Paga y regresa (o, en el sitio, pasa) a **su ticket**, una página con enlace propio:

```
┌──────────────────────────────────┐
│ Pedido P-1234                    │
│ ⏳ Recibimos tu pago de $450.     │
│ Estamos confirmando tus piezas.  │
│ Te avisamos por correo.          │
│                                  │
│ Sudadera Nike · M       $250     │
│ Pantalón Levi's · 32    $200     │
│ Recoges en Soledad (11 a 8)      │
└──────────────────────────────────┘
```

5. Le llega el correo **«Recibimos tu pago»** con el enlace a ese ticket.
6. Cuando piso confirma todas las piezas **y todas están ya en la tienda donde recoge**, le llega **«Tu pedido está listo»** y el ticket cambia (si alguna viene de otra sucursal, primero recibe «Pedido confirmado: te avisamos cuando esté listo para recoger» y el ticket lo dice, todavía sin QR):

```
┌──────────────────────────────────┐
│ Pedido P-1234      ✓ Confirmado  │
│        ┌────────────┐            │
│        │   [ QR ]   │            │  Enséñalo en caja para recoger.
│        └────────────┘            │
│ Recoge en Soledad antes del 20/12│
│ Total pagado: $450               │
└──────────────────────────────────┘
```

   Con envío, en lugar del QR: «Sale el viernes 19» y después la guía.
7. Si falta una pieza, el correo dice cuál, cuánto se le reembolsa y que el banco puede tardar en reflejarlo; el ticket muestra la pieza tachada y el nuevo total. Si faltan todas, el pedido se cancela y se reembolsa completo.
8. Si no paga en 30 minutos, las piezas vuelven al catálogo y no pasa nada más.
9. **Pedidos por pagar y cancelar (#1130).** Quien abre el pago y no lo termina no queda trabado: este navegador guarda las rutas de sus tickets (solo la ruta `/pedido/<clave>`; nunca nombre, teléfono, correo ni dirección; en `localStorage`, hasta 5, las más nuevas) y el portal, con o sin sesión, muestra «Pedidos por pagar» antes de «Mis apartados», con folio, piezas, total, «Pagar» (el enlace de pago de Mercado Pago) y «Cancelar». Sin ningún pedido por pagar la sección no se ve. Una ruta se quita cuando el servidor dice que el pedido ya no está por pagar (pagado, cancelado, vencido) o que no existe; un fallo de red o un 5xx no la borra. Con las mismas piezas de un pedido por pagar de este navegador no se crea otro pedido (se dice que ya hay uno y se lleva a «Pedidos por pagar», no «se vendió»); con otras piezas se puede comprar mientras el servidor lo permita (R15). «Cancelar» (también desde la página del ticket, «Cancelar pedido») pide confirmación en un diálogo propio, devuelve las piezas a la venta en ese momento y no reembolsa nada porque no hay pago; ver R8b.

### 6.2 La tienda

1. **Al aprobarse el pago** (no antes), la tienda donde está cada pieza recibe el aviso **«Pieza por separar»** (pantalla Avisos), marcado **«Pagado en línea»**. Hoy ese aviso sale al crear el pedido y la lista «por separar» incluye todo pedido abierto [CÓDIGO: `avisos-pedidos.ts`]: un pedido en línea sin pagar no debe avisar ni aparecer ahí, porque en 30 minutos puede desaparecer.
2. Quien va por la pieza toca **«Separar»** (ya existe) o el botón nuevo **«No la encuentro»**, que pide confirmación.
3. Con todas las piezas separadas, el pago se registra solo. En Pedidos el apartado aparece **«Pagado en línea ✓»**, sin nada por cobrar. El QR y el correo «listo» salen cuando además todas las piezas llegaron a la tienda de entrega (`lista_para_entregar`, que ya existe); el traslado entre sucursales sigue el flujo de Avisos de hoy.
4. **Recoger:** el cliente enseña el QR; en Pedidos se escanea (o se teclea el folio y la clave corta que trae el ticket), el pedido queda marcado **«QR validado»** (quién y cuándo) y se cierra en caja como cualquier apartado ya pagado: sale el ticket de papel y el pedido queda vendido. Se cobra **al precio pagado**, no al de catálogo de ese día (R19).
5. **Envío:** al confirmarse, el paquete queda liquidado y entra a la lista de envíos del viernes como hoy; la dirección se ve en el pedido.
6. **«No la encuentro»** quita la pieza del pedido, reembolsa su precio y avisa a gerencia con quién la reportó. La pieza **no** vuelve a la venta.
7. Gerencia recibe aviso cuando: una pieza no aparece; un reembolso no se pudo hacer (por ejemplo, sin saldo en Mercado Pago); un pago llegó cuando su pedido ya había vencido; Mercado Pago reporta un reembolso hecho desde su panel o un contracargo; un pedido pagado lleva 7 días sin recogerse.

### 6.3 El cobro dentro de eldolaron.com (#1318)

`POST /api/en-linea/ticket/<clave>/pagar`, con la clave del ticket como única credencial. Tres cuerpos: `{token, medio, emisor?, dispositivo?}` cobra; `{pago}` pregunta cómo quedó después del reto del banco; `{pago, cerrar: true}` cierra un reto abandonado y dice cómo quedó. Monto, correo y referencia salen de D1.

| Respuesta | Significa |
| --- | --- |
| 200 `aprobado` | El pago quedó registrado (`por_confirmar`). |
| 200 `rechazado` + `mensaje` | No se cobró. |
| 200 `reto` + `pago`, `reto: {url, creq}` | 3DS: el banco pide confirmar. |
| 200 `pendiente` + `pago` | Al preguntar: el reto sigue abierto. |
| 200 `revision` + `pago` | Cobrado o en revisión y no se pudo confirmar ni cerrar: no pagar otra vez. |
| 200 `reembolsado` | Llegó tarde o duplicado y la app pidió su reembolso. |
| 400 / 404 | Cuerpo inválido / no existe el ticket, el pago o la función. |
| 409 `motivo: vencido` o `tope` | El pedido ya no espera pago, o ya tiene 6 pagos. |
| 502 `motivo: sin_cobro` | Seguro que no se cobró. |
| 504 `motivo: sin_respuesta` | No se sabe. |

**No se sabe → repetir el mismo cuerpo.** Un 4xx o `sin_cobro` es «no se cobró». Cualquier otro 5xx o falla de red se resuelve mandando otra vez lo mismo: la llave de idempotencia es el SHA-256 de pedido y token, así que no cobra dos veces (y ese intento va en `metadata.intento`). Después de un «no se sabe», en las repeticiones solo un 200 es definitivo: un 4xx o `sin_cobro` ya no prueba que el primer envío no cobró.

**Por qué se cierra lo que queda en revisión.** La página de Mercado Pago va con `binary_mode: true` (aprobado o rechazado, nada a medias). 3DS exige `binary_mode: false`, así que el todo o nada lo hace la app: un pago en `in_process`, o pendiente sin reto, se cancela (`PUT /v1/payments/<id>`). También se cierra un reto abierto antes de cobrar con otra tarjeta y antes de cancelar el pedido; si no, podría cobrarse cuando las piezas ya volvieron a la venta, o dos veces.

**Prender y apagar.** Prende con la Public Key de la aplicación «El Dolaron» en `MP_LLAVE_PUBLICA` (`vars` de `app/wrangler.jsonc`; no es secreta), además de `COMPRA_EN_SITIO`. Vacía = apagado: la ruta responde 404 y el sitio vuelve a la página de Mercado Pago. El portal siempre va a la página de Mercado Pago.

## 7. Reglas

**Dinero**

- R1. El monto lo calcula el servidor: precios de D1 al crear el pedido más `envioDe` (`venta.js`). Nada del navegador es de confianza salvo los códigos de pieza, la entrega y los datos de contacto.
- R2. Del cuerpo de una notificación no se cree nada: se pide el pago a Mercado Pago con el token y se comprueba que esté aprobado, que su referencia sea nuestro pedido, que sea MXN y que el monto sea exactamente el esperado. Si algo no coincide: no se aplica y se avisa a gerencia.
- R3. Un pago de Mercado Pago se registra una sola vez; su id es la llave. La notificación repetida, la notificación junto con el regreso del cliente y el reintento del cron dan el mismo resultado.
- R4. **Retención.** Mientras piso no confirme, el pago está «por confirmar»: no suma al saldo del pedido, no liquida el envío, no genera ticket de venta ni QR. Esa es la retención que pidió Isaac: Mercado Pago ya cobró, pero para la tienda todavía no es una venta.
- R5. Al confirmar se aplica al pedido **el neto** (lo pagado menos lo reembolsado), una sola vez.
- R6. El dinero de Mercado Pago no entra al corte de ninguna caja física y en Reportes y el tablero se distingue del cobro con terminal.
- R7. El cliente nunca paga más de lo que pagó: si al quitar una pieza el pedido baja de $1,000 y el envío había salido gratis, el envío sigue gratis.

**Piezas**

- R8. Las piezas se apartan al tocar «Ir a pagar», con el mismo batch de los apartados (existencia −1 por pieza; si alguna ya no está no se aparta nada y la respuesta dice cuáles, como hace `apartarPortal` con `no_disponibles`). Plazo sin pago: 30 minutos; las libera el cron de vencimientos (corre cada 15 min, así que en la práctica son 30 a 45).
- R9. Un pedido con pago aprobado **no vence solo**, ni por confirmar ni ya confirmado: el cron lo salta siempre, como ya salta los que tienen un pago reportado por revisar. (Hoy el cron vence también los apartados para recoger ya pagados y deja el dinero como saldo a favor [CÓDIGO: `vencerPedidos`]; eso no aplica a un pedido pagado en línea.)
- R10. Un pago aprobado para un pedido que ya venció o se canceló se **reembolsa completo y solo**, con aviso a gerencia y correo al cliente. No se intenta volver a apartar las piezas.
- R11. «No la encuentro» solo existe en pedidos pagados en línea y por confirmar. La pieza sale del pedido y queda fuera de la venta hasta que gerencia la resuelva con las herramientas de inventario que ya existen.
- R12. Un pedido pagado y confirmado espera a que lo recojan: a los 7 días avisa a gerencia y no se libera solo [PROPUESTA].
- R19. **Precio pactado.** Un pedido pagado en línea se entrega al precio que se pagó, sea para recoger o con envío. Hoy solo el envío conserva el precio pactado; un apartado para recoger se cobra al precio de catálogo del día, con sus promociones [CÓDIGO: `pedidos.ts` `leerPedidos`, `worker.ts` `registrarVenta`]. Sin esta regla, un cambio de precio después del pago dejaría saldo sobrante o algo por cobrar.
- R20. Una pieza que se pierde **después** de confirmada (por ejemplo, en el traslado entre sucursales) no tiene reembolso automático en v1: gerencia lo resuelve en el panel de Mercado Pago y la app lo registra por R14.
- R21. **Cancelar y reembolsar** [ISAAC 14/12]. Gerencia (y nadie más) cancela desde Pedidos un pedido en línea que sigue apartado con el pago por confirmar o aplicado: en un solo batch con las precondiciones en SQL, las piezas que el pedido aún tiene vuelven a la venta (las de «No la encuentro» no), el pedido queda cancelado con saldo 0 (**sin saldo a favor**) y se guarda el reembolso de lo que queda del pago (`pagado − reembolsado`, motivo `cancelado`, R13); al cliente le llega un correo. Si el pago ya estaba aplicado, su abono se queda en el libro y Reportes lo resta en «en línea» con ese reembolso el día de la cancelación; el corte de ninguna caja cambia (R6). «Cancelar apartado» (saldo a favor) ya no aplica a un pedido en línea. Un pedido ya vendido o enviado no se cancela aquí: su reembolso sigue siendo del panel (R20).

**Reembolsos**

- R13. Antes de llamar a Mercado Pago se guarda la intención de reembolso (pedido, pieza, importe, llave de idempotencia). Si la llamada falla, el cron reintenta; al tercer fallo avisa a gerencia (una vez) y desde ahí reintenta cada 6 horas con la misma llave. La misma llave nunca reembolsa dos veces.
- R13b. **Reembolso que Mercado Pago nunca acepta** [PROPUESTA, por aprobar]. Gerencia ve en Pedidos «Reembolsos que no pasaron» (los `fallido`) y puede «Marcar como resuelto» (`POST /api/pedidos/<folio>/resolver-reembolso`): la app deja de intentarlo, el renglón queda `hecho` con quién y cuándo (tabla `reembolsos_resueltos`, migración 101) y **después** gerencia devuelve el dinero por su cuenta; en ese orden un reintento no lo devuelve dos veces. Si un reintento que ya iba en camino pasa, se avisa a gerencia. El ticket dice que la tienda lo devuelve directamente, no que volvió a la tarjeta. No mueve saldo, libro ni Reportes.
- R13c. **Lista de reembolsos** [ISAAC 27/12]. Gerencia (y nadie más) ve en Pedidos «Reembolsos»: los 200 más recientes que la app ha pedido, en cualquier estado, con pedido, cliente, pieza, importe, motivo, fecha y número de pago de Mercado Pago para comprobarlos allá (`GET /api/pedidos/reembolsos`, solo lectura). Lo que se reembolse a mano en el panel de Mercado Pago no sale (R14).
- R14. Un reembolso o contracargo que llegue por notificación sin que la app lo haya pedido solo se registra y se avisa: la app no mueve existencias ni saldo por su cuenta.

**Acceso y abuso**

- R8b. **Cancelar un pedido sin pagar (#1130).** `POST /api/en-linea/ticket/<clave>/cancelar`; la clave del ticket es la única credencial (misma validación y mismo 404 que leer el ticket; otro método, 405; la clave nunca va al log). Solo un pedido apartado cuyo pago sigue `creado`. Antes de cancelar se pregunta a Mercado Pago si ya hay un pago aprobado (`pagosAprobados`): si lo hay, se procesa como cualquier aviso (`procesarPago`: queda `por_confirmar`, o se avisa a gerencia si no cuadra) y **no se cancela**; si no se pudo preguntar, responde 503 y **no se cancela**. Si no hay pago, el batch devuelve las piezas (`devolverApartado`) y cancela el pedido con las condiciones evaluadas en SQL dentro del mismo batch (pedido apartado, sin dinero, pago `creado`); un pago que se registre entre la lectura y el batch gana y el batch no cambia nada (409 con el ticket como quedó). Es la misma función que cancela cuando Mercado Pago no abrió el pago (`cancelarEnLinea`), que exige además `url_pago` vacía; la cancelación del cliente no la exige. Un pago que llegue después de cancelar cae en el reembolso tardío (R10).
- R15. Comprar como invitado es una escritura pública sin sesión. Topes [PROPUESTA]: 10 piezas por pedido (como el portal), 2 pedidos sin pagar a la vez por teléfono o correo, 20 pedidos de invitado sin pagar en toda la tienda (pasado ese número: «Intenta en unos minutos o regístrate»), más el tope por IP que ya tiene el host público. **Un pedido cuyo plazo (`vence_en`) ya pasó no cuenta para ningún tope** aunque el cron aún no lo haya vencido (#1130; en sandbox no hay cron). El 409 por cliente dice a qué hora de la tienda se libera el primero de sus pedidos y lleva `tope: 'cliente'`, con lo que el portal ofrece abrir «Pedidos por pagar».
- R16. El enlace del ticket lleva una clave aleatoria de al menos 128 bits; quien la tiene ve el pedido y su QR, y nada más. El QR lleva el folio y una clave que el servidor valida; el folio solo no entrega nada. La validación **se registra pero no bloquea** el cierre en caja [ISAAC 13/12, P6]. Dos caminos: (a) QR o clave corta del ticket → «QR validado»; (b) sin ticket, el personal pide el nombre y los **últimos 4 dígitos del teléfono** del pedido, Pedidos los comprueba contra el servidor y queda «Entregado con teléfono» (quién y cuándo). Un pedido cerrado sin (a) ni (b) queda a la vista de gerencia. El QR es el camino seguro (clave aleatoria); los 4 dígitos son el respaldo cómodo: los conoce cualquiera que tenga el número del cliente, por eso quedan registrados aparte. Mandar el código por WhatsApp no entra en v1: un mensaje que inicia el negocio necesita una plantilla aprobada por Meta [SIN VERIFICAR] y otra integración; se reconsidera si la prueba del correo falla.
- R17. La ruta de notificaciones de Mercado Pago vive en el host público con un segmento secreto en la ruta (como la de Mercado Libre) y además valida la firma. Mercado Pago manda cada aviso también en su formato viejo (IPN, `?topic=…&id=…`), cuya firma no se valida con la clave de Webhooks: ese se acusa con 200 y no hace nada.
- R18. Sin el secreto del Access Token la función está **apagada**: el botón «Pagar con tarjeta» no aparece y las rutas responden 404. El sandbox usa credenciales de prueba, nunca las de producción.

## 8. Cómo encaja con lo que ya existe

Lo que sigue es [CÓDIGO] más recomendaciones; lo marcado **[A CRITERIO]** lo decide quien implemente después de leer a los consumidores.

| Pieza existente | Dónde | Uso |
| --- | --- | --- |
| Crear un pedido sin dinero, bajar existencia en el batch, idempotente por UUID | `app/src/pedidos.ts` `crearPedidoDe` (modos `revendedora` y `portal`) | La compra en línea es un pedido más, con un dueño propio (por ejemplo `vendedora = 'en-linea'`) **para todos**, con o sin sesión. Ojo: el dueño distinto no basta para aislarlo. «Mis apartados» (`pedidosDe`) y «Ya pagué» / comprobante (`pedidoSuyo` en `pagos-reportados.ts`) buscan por teléfono con cualquier `vendedora`; un teléfono tecleado sin verificar haría aparecer el pedido en la cuenta de ese socio y le dejaría reportar una transferencia sobre él. Esas lecturas y el tope de 3 apartados deben **excluir** los pedidos en línea. Consecuencia aceptada para v1: el socio que paga con tarjeta sigue su pedido por el enlace del ticket, no en «Mis apartados». |
| Vencimiento por cron cada 15 min | `vencerPedidos` | Libera los pedidos sin pagar (R8) y salta **todo** pedido con pago en línea aprobado, confirmado o no (R9, R12). |
| Abono a un pedido: saldo, plazo, liquidación del envío con su ticket, respuesta idempotente | `moverPaquete`, `ventaDePaquete`, tabla `pedido_movimientos` | Aplicar el neto al confirmar (R5). `moverPaquete` **no sirve tal cual**: rechaza abonos cuando `vence_en` ya pasó (aquí son 30 minutos) y exige una caja de la tienda (`cajaDe`). Hace falta una entrada propia que reutilice el libro (`pedido_movimientos`), la comprobación de `revision` dentro del batch y `ventaDePaquete`. **Recomendación:** registrarlo como un abono más, en una caja virtual que no es de ninguna tienda (por ejemplo `'en-linea'`): el CHECK de la tabla ya lo admite (`caja != ''`, forma `'tarjeta'`), nunca se asigna a un corte porque esa caja no cierra, y «Ver pagos» lo muestra sin trabajo extra. Antes de adoptarla hay que leer a todos los que consumen `caja` y `forma_pago` (`corte.ts`, `cuentas.ts` `tiendaDeCaja`/`cajasDe`, tablero, reportes, `deTienda`) para cumplir R6 **[A CRITERIO]**. Rehacer las tablas para añadir una forma de pago nueva es la alternativa cara. |
| «Pieza por separar» y la acción «Separar» por renglón | `app/src/avisos-pedidos.ts` (`marcarRenglon`, `ACCIONES`), pantalla Avisos | La confirmación en piso **es** «Separar». Se añade la acción «No la encuentro» (R11) y el disparo «todas separadas → aplicar el pago». Un pedido en línea nace sin ninguna pieza separada. |
| Cobrar un apartado ya pagado al recoger | `sentenciasDePedido`, `registrarVenta` (`worker.ts`) + la caja | El saldo cubre el total y la caja no cobra nada, **siempre que se cobre al precio pagado** (R19): hay que extender a estos pedidos la regla de precio pactado que hoy solo tiene el envío. Toca la ruta de cobro de la caja: lleva prueba de regresión y prueba física. |
| Cerrar el envío con guía | `guardarGuia` | No cambia. |
| Host público, lista cerrada de rutas y assets, tope por IP | `worker.ts` `rutaPortalPublico`, `LIMITE_PORTAL` | Rutas nuevas (nombres **[A CRITERIO]**): crear la compra, leer el ticket por su clave, la página del ticket y la notificación de Mercado Pago (esta va junto a la de Mercado Libre, antes del filtro del host). |
| Notificación de un tercero con ruta secreta | `recibirNotificacion` (Mercado Libre) | Mismo patrón: responder rápido y trabajar en `ctx.waitUntil`. |
| Correo | `avisos.ts`, binding `CORREO` | Correos al cliente: pago recibido, pedido confirmado (solo si aún no está listo), pedido listo (con enlace al ticket y el QR), pieza faltante / reembolso. **Primero una prueba** de entrega a direcciones externas en sandbox: si no entrega, se detiene y se le pregunta a Isaac (otro proveedor es un servicio nuevo). Respaldo que no depende del correo: la página del ticket siempre dice el estado, y cada aviso a la tienda sobre un pedido en línea trae el teléfono del cliente para escribirle por WhatsApp. Texto plano o HTML sencillo; el QR vive en la página del ticket (el correo enlaza a ella) **[A CRITERIO]** si además va como imagen. |
| QR en el navegador y lector de QR | `public/vendor/qrcode-generator.js`, `lector.js`, `camara.js` | Dibujar el QR del ticket y leerlo en Pedidos. |
| Avisos y push a tienda y gerencia | `avisos-pedidos.ts`, `avisos.ts`, `push.ts` | Los avisos de 6.2. |
| Resumen de un paso, carrito, `?carrito=` desde el sitio | `app/public/apartar.js`, `carrito.js`, `portal.js`; `site/public/catalogo.js` | El resumen gana el botón de tarjeta y el formulario del invitado. El sitio mandaba al portal; desde #1316 compra ahí mismo (ver 6.1, punto 0). |
| Pausar Mercado Libre al apartar | `conciliarSeguro` | Ya ocurre dentro de `crearPedidoDe`. |

**Datos nuevos (una migración aditiva).** Una tabla para el pago en línea de cada pedido: pedido, clave del ticket (o su hash), correo, dirección de envío, id de la preferencia, id del pago de Mercado Pago (único), importe esperado, importe pagado, importe reembolsado, estado y fechas. Una tabla para los reembolsos: pago, pieza, importe, llave de idempotencia, estado, intentos. Un renglón quitado por «No la encuentro» debe quedar registrado (quién, cuándo, qué pieza) sin romper la lectura de `pedido_lineas` **[A CRITERIO]** cómo.

**Estados del pago en línea.**

```
creado ──(pago aprobado y pedido vigente)──▶ por_confirmar ──(todas separadas)──▶ aplicado ──(todas en la tienda de entrega)──▶ QR y correo «listo»
   │                                              │
   │ (30 min sin pago: el pedido vence)           ├─(falta una, quedan otras)──▶ por_confirmar (reembolso parcial)
   ▼                                              └─(faltan todas)──▶ reembolsado (pedido cancelado)
vencido ──(pago aprobado tarde)──▶ reembolsado
```

**Configuración (la pone Isaac; nada en el repositorio).** Secretos del Worker: el Access Token de Mercado Pago, la clave secreta de la firma de notificaciones y el segmento secreto de la ruta. En el panel de Mercado Pago: la URL de notificaciones y el tópico de pagos. Credenciales de prueba en sandbox y de producción en producción.

**Documentos que cambian con el código.** `CONTRATO-PORTAL.md` (rutas públicas nuevas y la compra sin sesión), `UX-COMPRA.md` (D4 reabierta; fila B4/C1), `app/public/ayuda-contenido.js` (Avisos y Pedidos cambian: «No la encuentro», «Pagado en línea», escanear el QR), `wrangler*.jsonc` solo si hace falta un binding.

## 9. Pruebas

- **Automáticas** (`npm test`, Mercado Pago detrás de una función que las pruebas sustituyen): monto que no coincide; notificación repetida; notificación y regreso del cliente a la vez; pago aprobado tras el vencimiento (R10); el cron no vence un pedido con pago aprobado (R9); «No la encuentro» con una de varias piezas, con la única pieza y dos veces seguidas; reembolso que falla y se reintenta sin duplicarse; envío gratis que no se cobra al bajar de $1,000 (R7); el precio de catálogo cambia después del pago y la caja cobra lo pagado (R19); validar la entrega con QR, con clave corta, con los 4 dígitos correctos y con 4 dígitos equivocados (R16); un pedido en línea con el teléfono de un socio no aparece en «Mis apartados» ni acepta «Ya pagué»; un pedido en línea sin pagar no avisa ni sale en «por separar»; un pedido pagado para recoger no vence a los 7 días (R9); pieza en otra sucursal: confirmado sin QR hasta que llega; topes del invitado (R15); ticket con clave incorrecta; función apagada sin secretos (R18); el abono en línea no aparece en ningún corte (R6).
- **Sandbox con credenciales de prueba:** una compra completa con tarjeta de prueba aprobada y una rechazada; confirmar las llamadas marcadas [SIN VERIFICAR] (firma, exclusión de medios, vencimiento de la preferencia, reembolso parcial, y la búsqueda del barrido del cron `GET /v1/payments/search?external_reference=<pedido>`: que responda `results[]` con `id` y `status`); «Cancelar y reembolsar» (R21) de un pedido por confirmar y de uno aplicado: un solo reembolso por el neto en el panel, sin el aviso «Reembolso hecho en Mercado Pago», y «en línea» en Reportes de vuelta en cero.
- **Con personas y hardware (no lo sustituye el navegador):** que el correo llegue a Gmail y Outlook sin caer en spam; leer el QR del ticket en Pedidos con el lector y con la cámara desde la pantalla de un celular; una compra real de bajo monto en producción con reembolso, autorizada por Isaac.

## 10. Lo que queda a quien implemente

Nombres de rutas, tablas, columnas y archivos; el formato exacto del QR y de la clave corta; el HTML de los correos y de la página del ticket (siguiendo `portal.css` y `docs/marca/VOZ.md`); cómo se registra el renglón faltante; el orden y el corte en PRs (el plan viene después de aprobar este diseño); la decisión de la caja virtual tras leer a sus consumidores.

## 11. Pendiente de Isaac

| # | Qué | Por qué |
| --- | --- | --- |
| P1 | **Resuelto (13/12):** se usa la cuenta a la que ya hay acceso y después se cambiará. Falta solo cargar sus credenciales (de prueba y de producción) como secretos; la aplicación de Mercado Pago es aparte de la de Mercado Libre. | Cambiar de cuenta es cambiar los secretos, pero un pago solo se puede consultar y reembolsar con el token de la cuenta que lo cobró: antes del cambio no debe quedar ningún pedido en línea «por confirmar», y los reembolsos posteriores de pagos viejos se hacen en el panel de la cuenta anterior. |
| P2 | Verificar la **comisión real** en el panel. | La cifra de este documento es de terceros. |
| P3 | Textos legales: el **aviso de privacidad** debe cubrir el correo y la dirección del invitado, y debe existir una **política de reembolso** visible antes de pagar (pieza faltante, plazo del banco). | Son textos publicables; no se inventan. |
| P4 | Mantener **saldo disponible** en la cuenta de Mercado Pago para reembolsos, o aceptar que un reembolso espere a que haya. | Sin saldo el reembolso falla [MP-LEÍDO]. |
| P5 | Corregir, si no está de acuerdo, las [PROPUESTA]: dirección de envío en el formulario (6.1), pedido pagado que no se libera solo (R12), topes del invitado (R15), el socio sigue su compra por el ticket y no en «Mis apartados» (sección 8). | Son reglas de negocio que este documento supuso. |
| P6 | **Resuelto (13/12):** el QR no bloquea; sin ticket valen los últimos 4 dígitos del teléfono (R16). | — |

## 12. Fuentes

- Reserva, captura y cancelación: https://www.mercadopago.com.mx/developers/es/docs/checkout-api-orders/payment-management/reserve-capture-cancel · https://www.mercadopago.com.mx/developers/es/docs/checkout-api/payment-management/capture-authorized-payment · https://www.mercadopago.com.mx/developers/es/docs/checkout-bricks/additional-content/payment-management/make-value-reserve
- Reembolsos y cancelaciones: https://www.mercadopago.com.mx/developers/es/docs/checkout-api/payment-management/cancellations-and-refunds
- Ayuda, devolver un pago: https://www.mercadopago.com.mx/ayuda/devolver-pago_279 · reembolsos con tarjeta: https://www.mercadopago.com.mx/ayuda/32094
- Notificaciones, requisitos de cuenta y separación de aplicaciones: `docs/MERCADO-PAGO-TRANSFERENCIAS.md` en la rama `agent/claude/593-mercado-pago` (investigación del 29/10/2026, sin mergear) y `docs/MERCADOLIBRE-API.md`.
- Repositorio [CÓDIGO]: `app/src/pedidos.ts`, `avisos-pedidos.ts`, `avisos.ts`, `pagos-reportados.ts`, `corte.ts`, `cuentas.ts`, `worker.ts` (`rutaPortalPublico`), `app/public/venta.js`, `app/migracion-056-apartados.sql`, `app/wrangler.jsonc`.
