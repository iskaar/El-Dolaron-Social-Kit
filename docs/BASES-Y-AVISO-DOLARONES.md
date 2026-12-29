# Dolarones — bases del programa y aviso de privacidad

**Estado: bases 2026-12-v14 y aviso 2026-10-v3.** La v14 (#1265, 28/12/2026; Isaac informó ese día que el abogado la aprobó) solo cambia el punto 7; ver abajo. `BASES_APROBADAS_VERSION` = `2026-12-v14`. La v13 (#731, 26/12/2026, decisión de Isaac; ese día informó que el abogado la aprobó) solo cambia el punto 6 ter; ver abajo. `BASES_APROBADAS_VERSION` = `2026-12-v13`. La v12 (#1195, 20/12/2026, decisión de Isaac; pendiente del visto bueno del abogado) solo corrige los puntos 8 y 9 para el código por WhatsApp (#1137) y la referencia del punto 6 quater; ver abajo. `BASES_APROBADAS_VERSION` = `2026-12-v12`. La v11 (cupones junto con una membresía, #927) es la regla que el PR #929 presentó como «2026-11-v8»; Isaac informó el 25/11/2026 que el abogado la aprobó (sobre la v7). Se renumeró a v11 al actualizar el PR con `main`, que ya había publicado la v8, la v9 y la v10; los cambios de texto de los puntos 6 quater, 8 y 10 son los mismos. La v10 (#1145) solo cambia el punto 7 (todo socio invita; 10 personas por código por mes) y está pendiente del visto bueno del abogado. La v9 solo alarga el fin del punto 7 ter al 20/12/2026 y está pendiente del visto bueno del abogado. La v8 (punto 7 ter, bono de reinauguración de diciembre) la aprobó el abogado; Isaac lo confirmó el 9/12/2026. La v7 (punto 7 bis, promoción de noviembre) la aprobó el abogado el 2/11/2026 y se encendió ese día (`BASES_APROBADAS_VERSION` = `2026-11-v7`, variables `PROMO_META_*` en `wrangler.jsonc`; PR #686). La v5 (vales y cupones acumulables, cupones, referidos en lugar de la promoción de apertura, cancelaciones) y el aviso v3 los aprobó el abogado el 30/10/2026 (PR #355). La v6 solo cambia el punto 7 por el piloto de familia y amigos (#631); el abogado la aprobó el 30/10/2026. No es asesoría legal.

**2026-11-v7 (Issue #684), aprobada el 2/11/2026.** Agrega el punto 7 bis, promoción de noviembre de 2026: cada $3,000 en dinero pagados del 1 al 30 de noviembre dan 300 Dolarones de bono, además del 10 %, sin tope; el bono se usa desde las 00:00 del día siguiente y vence el 31/12/2026. También aclara, sin cambiar reglas, los puntos 2, 6, 8 y 10 según la [auditoría del 1/11/2026](auditorias/2026-11-01-bases-dolarones.md), que además lista las decisiones pendientes para Isaac. Isaac resolvió el 1/11/2026 las cuatro que tocaban el 7 bis (retiro del bono, bonos anteriores a la publicación, vale pasado a la cuenta y devoluciones después del 30/11); el texto ya las refleja. El aviso sigue en v3: la promoción no usa datos nuevos.

- Al subir `BASES_APROBADAS_VERSION` a `2026-11-v7`, todos los socios aceptaron la v7 en su siguiente entrada al portal.
- El bono vence el 31/12/2026; la promo se apaga sola el 1/12/2026 a las 00:00 hora de la tienda (`PROMO_META_FIN`).
- El PR #661 (niveles VIP, en espera) usó «2026-10-v7» y los puntos 6 quinquies y 6 sexies; si se retoma, va después de esta versión y sube a v8.

**2026-12-v8 (Issues #1069 y #1079).** Agrega el punto 7 ter, bono de reinauguración del 11 al 18/12/2026, con el texto del borrador de #1069 sin cambios. El punto 10 no cambia (sigue nombrando solo el bono de noviembre; las reglas de retiro de este bono están en el 7 ter). El bono no se enciende con este cambio: las variables `REINAUG_*` siguen apagadas.

- Al desplegar con `BASES_APROBADAS_VERSION` = `2026-12-v8`, cada socio acepta la v8 en su siguiente entrada al portal. Mientras no la acepte no puede generar su código (gastar Dolarones), pasar un vale ni apartar; en caja sigue comprando y acumulando.

**2026-12-v9 (Issue #1091).** Cambia solo el fin del punto 7 ter: el bono termina el domingo 20/12/2026 a las 23:59:59 en lugar del viernes 18. El inicio (viernes 11/12/2026 a las 00:00) y las demás reglas quedan igual. Motivo: la campaña se pospuso y se anuncia del 14 al 20/12/2026. Pendiente del visto bueno del abogado.

- Al desplegar con `BASES_APROBADAS_VERSION` = `2026-12-v9`, cada socio vuelve a aceptar las bases en su siguiente entrada al portal.
- En `/cm` hay que mover `REINAUG_FIN` a `2026-12-21T06:00:00Z` (lunes 21/12/2026 a las 00:00 hora de la tienda): la ventana real la da esa clave, no el texto.
- Coronel Romero no abre en domingo: su último día de compra del bono es el sábado 19/12/2026.

**2026-12-v10 (Issue #1145).** Cambia solo el punto 7, por decisión de Isaac del 16/12/2026: todo socio tiene código de invitación (antes solo las cuentas que entraron con el código de familia y amigos) y cada código admite 10 personas por mes calendario (antes 10 en total). Los premios (50 D al unirse; 25 + 25 D con la primera compra de $150 o más en dinero) y el código de familia y amigos quedan igual. Pendiente del visto bueno del abogado.

- Antes del deploy, Isaac corre `app/migracion-105-referidos-tope-mensual.sql` (sandbox y luego producción): el tope en SQL pasa de total a mensual.
- Al desplegar con `BASES_APROBADAS_VERSION` = `2026-12-v10`, cada socio vuelve a aceptar las bases en su siguiente entrada al portal.

**2026-12-v11 (Issue #927, PR #929; antes «2026-11-v8»), aprobación del abogado de la regla informada por Isaac el 25/11/2026.** Un cupón (el vale que la tienda entrega sin una compra: devolución o monto libre) se puede usar en el mismo ticket que una membresía: se gasta primero el cupón y, si hace falta, después los Dolarones de la cuenta, que siguen pidiendo el código del portal. Lo ganado, la promoción de noviembre y el bono de reinauguración cuentan solo el dinero pagado y con socio no sale vale. El vale de compra (`origen = compra`) NO se combina con una membresía. Puntos que cambian: 6 quater, 8 y 10 (cancelación completa: cada parte regresa a su origen; con vale o cupón usado el ticket se cancela completo; una pieza de un ticket con cupón se devuelve como cupón nuevo). El aviso sigue en v3.

- Al desplegar con `BASES_APROBADAS_VERSION` = `2026-12-v11`, cada socio vuelve a aceptar las bases en su siguiente entrada al portal.
- El abogado aprobó el cambio sobre el texto de la v7; la v11 aplica los mismos cambios sobre la v10 (los puntos 6 quater, 8 y 10 no cambiaron entre v7 y v10).

**2026-12-v12 (Issue #1195), decisión de Isaac del 20/12/2026; pendiente del visto bueno del abogado.** Quita los dos choques de la v11 con el código por WhatsApp para gastar Dolarones (#1137, PR #1138). Las demás reglas no cambian y el aviso sigue en v3.

- Punto 8. Antes: «Al pagar, el socio inicia sesión en el portal y muestra su código en caja. Ahí se le pregunta si quiere usar sus Dolarones: todos los que apliquen a la compra, una parte o ninguno. El código dura cinco minutos y permite un solo canje; generar otro invalida el anterior.» Ahora: «Al pagar, el socio gasta los Dolarones de su cuenta con un código de un solo uso: el que muestra en caja desde su portal o, si no puede entrar al portal, un código de seis dígitos que en caja se le manda por WhatsApp al teléfono registrado en su cuenta y que el socio dice a quien le cobra. En caja se le pregunta si quiere usar sus Dolarones: todos los que apliquen a la compra, una parte o ninguno. El código dura cinco minutos y permite un solo canje; generar o mandar otro invalida el anterior, y el de WhatsApp se anula si se escribe mal cinco veces.» En la regla del cupón (segundo párrafo), «solo con el código de su portal» pasa a «solo con su código (el del portal o el de WhatsApp)».
- Punto 6 quater, misma referencia: «para lo cual el socio muestra el código de su portal (punto 8)» pasa a «para lo cual el socio da su código (punto 8)».
- Punto 9. Antes: «No compartas códigos SMS, tu sesión ni el código de barras: quien copie un código vigente podría gastar tu saldo disponible.» Ahora: «Tu código para gastar Dolarones, el de tu portal o el que te llega por WhatsApp, es personal: solo se lo muestras o lo dices a la persona de caja al momento de pagar, y a nadie más. El Dolarón nunca te lo pide por llamada ni por mensaje. No compartas códigos SMS ni tu sesión: quien copie un código vigente podría gastar tu saldo disponible.»
- **Aceptación sin pantalla aparte (desde la v12).** El socio que aceptó una versión anterior ya no se detiene al entrar al portal: ve su monedero, saldo, recibos y referidos, y arriba del botón del código una caja plegada «Actualizamos las bases del programa» con el texto vigente completo (el mismo `config.bases`). El botón dice «Mostrar mi código y aceptar las bases»; al tocarlo, `POST /api/portal/codigo` guarda la versión vigente y la fecha en `clientes.bases_version` y `clientes.bases_aceptadas_en` en el mismo batch que emite el código. Pasar un vale y apartar siguen pidiendo la versión vigente (409) hasta ese momento. El alta nueva sigue con su casilla de aceptación expresa.
- El aviso de privacidad no se toca: no repite el choque. Sigue pendiente (texto 2 del paquete del abogado, P7) mencionar a Meta/WhatsApp como proveedor antes de encender el código por WhatsApp.

**2026-12-v13 (Issue #731), decisión de Isaac del 26/12/2026; ese día informó que el abogado la aprobó.** Cambia solo el punto 6 ter (pasar un vale a la cuenta). El aviso sigue en v3.

- Antes: «Solo se puede pasar un vale completo, sin usar, dentro de sus 30 días de vigencia, y de una compra que no se haya pagado en parte con Dolarones.» Ahora: «Solo se puede pasar un vale completo, sin usar y dentro de sus 30 días de vigencia.» y, en un renglón nuevo, «Si la compra se pagó en parte con Dolarones, solo cuenta la parte pagada en dinero. Ejemplo: una compra de $500 pagada con 50 Dolarones y $450 en dinero abona 40 Dolarones.»
- No cambian la tarifa de socio, el tope de 2 vales cada 7 días ni el ajuste por cancelación o devolución.
- Al desplegar con `BASES_APROBADAS_VERSION` = `2026-12-v13`, cada socio acepta la v13 al tocar el botón de su código, como desde la v12.

**2026-12-v14 (Issue #1265), Isaac informó el 28/12/2026 que el abogado aprobó el texto.** Cambia solo la viñeta «Quién lo puede usar» del punto 7. El aviso sigue en v3.

- Antes: «Solo una persona que crea su membresía nueva en el portal y escribe el código al registrarse.» Ahora: «Solo una persona que crea su membresía nueva, en el portal o en la caja de cualquier tienda, y da el código en ese momento: en el portal lo escribe ella y en la tienda se lo dice a quien la registra. El código no se puede agregar después.» El resto de la viñeta y del punto no cambia.
- Con la v14 se enciende `REFERIDOS_EN_TIENDA=si` en producción: el alta de la tienda pide y dice el código.
- Al desplegar con `BASES_APROBADAS_VERSION` = `2026-12-v14`, cada socio acepta la v14 al tocar el botón de su código, como desde la v12.

El texto que ve el cliente vive solo en estos dos archivos de texto plano, que son la única versión vigente:

- [`app/src/legal.ts`](../app/src/legal.ts), constante `BASES`: Parte 1, bases del programa Dolarones.
- [`app/src/legal.ts`](../app/src/legal.ts), constante `AVISO`: Parte 2, aviso de privacidad integral.

Este documento ya no contiene el cuerpo del texto, para que no haya dos versiones que puedan divergir. Cualquier cambio a las bases o al aviso se hace en esos archivos, con nueva versión y revisión del abogado.

RFC del titular completado el 01/10/2026. Las reglas del sistema están en [RECOMPENSAS-DOLARONES.md](RECOMPENSAS-DOLARONES.md) y el contrato técnico en [CONTRATO-PORTAL.md](CONTRATO-PORTAL.md).
