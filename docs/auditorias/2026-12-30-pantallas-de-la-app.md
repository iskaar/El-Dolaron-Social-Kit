# Inventario de pantallas de la app: qué estorba al operar

Issue #1319, paso 1. 30/12/2026, sobre `8ef65085`. Reglas de diseño: [`app/DESIGN.md`](../../app/DESIGN.md).

**Cómo se midió.** Vista local con datos inventados (`tools/app-local.mjs`), Chromium a 390 y 1280 px. Los toques, los colores y lo que se mueve salen de leer el código.
**Límites.** Son las pantallas al abrir, con pocos datos: una lista larga, un diálogo abierto o un estado de error pueden sumar casos. No se midió con lector, impresora ni teléfono real.
Una lista repite su botón en cada renglón, así que el número cuenta apariciones y no tipos de botón.

- **Chicos:** controles de menos de 44 px. **Letra:** textos de menos de 13 px. **Contraste:** textos por debajo de AA. **Encimados:** controles que se enciman.
- **Toques:** desde que la pantalla ya abrió hasta terminar la tarea. Los escaneos y los campos escritos se cuentan aparte.

## Paso 2: lo que ve el cliente

| Pantalla | Chicos | Letra | Contraste | Encimados | Tarea principal | Toques hoy | Qué estorba |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Portal (sin sesión) | 27 | 37 (mín. 11 px) | 0 | 0 | Entrar · mostrar el código en caja | 2 + 2 campos · 1 con sesión | Rojo para comprar, para cancelar, para el filtro activo y para errores |
| `/vender` | 0 | 0 | 0 | 0 | Compartir una pieza | 2 + elegir chat | Al personal le salen cinco bloques antes de la primera pieza. Medida solo la entrada |
| Ticket del cliente | 1 | 0 | 0 | 0 | Ver el estado o enseñar el QR | 0 | «Volver a Mercado Pago» baja según el número de piezas. Medido sin un pedido |
| `/manual` | 0 | 0 | 0 | 0 | Practicar una tarea | 1 para abrirla | — |
| `/enlaces`, `/mayoreo`, `/devoluciones`, «Qué es un saldo» | 1 cada una | 0 | 0 | 0 | Leer y llegar a WhatsApp o al catálogo | 1 | Estilo anterior a la V7 |
| `/grupos` | 0 | 0 | 0 | 0 | Entrar a un grupo | 1 | Estilo anterior a la V7 |

## Paso 3: caja

| Pantalla | Chicos | Letra | Contraste | Encimados | Qué estorba |
| --- | --- | --- | --- | --- | --- |
| `/caja` | 16 | 7 | 0 | 3 a 390 px | En celular, los botones de cobro van después del ticket, el socio y las opciones, y bajan con cada pieza. Rojo para «Ayuda», para cancelar, para faltantes y para promo agotada. Los avisos de diálogo salen siempre en rojo, aunque digan que algo salió bien. Verde para cobrar en efectivo y para «todo bien». Cuatro colores para las formas de pago |
| `/ayuda` | 1 | 0 | 0 | 0 | — (encontrar una respuesta: 1 campo + 1 toque) |

| Tarea en la caja | Toques hoy | Camino |
| --- | --- | --- |
| Efectivo exacto | 3 + 1 escaneo | «Exacto» → «Efectivo» → ventana de socio |
| Tarjeta | 2 + 1 escaneo | «Tarjeta» → ventana de socio |
| Transferencia de menos de $300 | 2 + 1 escaneo | «Transferencia» → ventana de socio |
| Transferencia de $300 o más | 3 + 1 escaneo + foto o 3 campos | «Transferencia» → comprobante → «Transferencia» → ventana de socio |
| Mixto | 2 + 1 campo + 1 escaneo | «Efectivo recibido» → «Mixto» → ventana de socio |
| Venta en espera | 1; retomarla, 1 | «En espera»; «Retomar venta» |
| Cancelar | 1; 2 con tres piezas o más | «Cancelar venta» |
| Abrir el cajón | 1 | «Abrir cajón» |
| Corte | 4 + total de la terminal + conteo | «Corte» → «Registrar conteo» → «Registrar $X» → «Cerrar» |

La ventana de socio sale en toda venta con red y sin socio. Quitarla o cambiarla es comportamiento: iría en su propio Issue.

## Paso 4: pedidos, avisos y bultos

| Pantalla | Chicos | Letra | Contraste | Encimados | Tarea principal | Toques hoy | Qué estorba |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/pedidos` | 14 | 4 | 8 | 0 | Apartar con anticipo en tienda | 2 + 2 campos + 1 escaneo | «Apartar» queda al final de un formulario largo. Rojo para cancelar y también para «Marcar como resuelto». Dos verdes casi iguales: WhatsApp y «Apartar» |
| `/avisos` | 2 | 0 | 0 | 0 | Atender un pendiente | 1; algunos, 2 | La lista se recarga cada 10 o 30 s y puede mover el botón bajo el dedo. Rojo para el contador, para un problema y para errores |
| `/bultos` | 12 | 0 | 0 | 0 | Recibir | 1 + 1 escaneo + 1 por pieza | «Terminé de revisar» baja conforme crece la lista. «No ha llegado nada», que es lo normal al empezar, sale en rojo |

Los traspasos viven dentro de `/avisos` y `/bultos`; no tienen pantalla propia.

## Paso 5: piso

| Pantalla | Chicos | Letra | Contraste | Encimados | Tarea principal | Toques hoy | Qué estorba |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/captura` | 56 | 2 | 0 | 4 (6 a 1280) | Fotografiar piezas nuevas | 1 por foto | Amarillo para lo elegido, para «varias piezas» y para el botón principal. Rojo para «Dañado» y para dato faltante |
| `/escanear` | 5 | 0 | 0 | 0 | Registrar del manifiesto | 2 + 1 escaneo por pieza | El aviso siempre es rojo, también con mensajes neutros |
| `/inventario`, `/pieza` | 0 | 3 (16 en `/pieza`) | 0 | 1 | Ver una pieza · dar entrada | 0 + 1 escaneo · 2 + 1 escaneo | Amarillo para la acción principal, para pendientes y para advertencias |
| `/conteo` | 1 | 5 | 0 | 0 | Contar las piezas de valor | 1 + 1 escaneo por pieza | El aviso de éxito sale en rojo. Cada pieza ausente exige escribir 0 |
| `/piso` | 3 | 5 | 0 | 0 | Confirmar la vitrina | 0 + 1 escaneo con lector; 1 + 1 en celular | La regla llega tarde y empuja el escáner. El mismo rojo para «no aplica» y para falla de red |
| `/plano` | 47 | 1 | 0 | 0 | Ubicar una pieza | 0 + 1 escaneo, o 1 + 1 campo | El resultado empuja el mapa. Rojo para lo seleccionado, para las columnas y para errores |
| `/etiquetas` | 25 | 4 | 20 | 0 | Imprimir pendientes | 1 | Los renglones se cortan a 390 px. La barra de imprimir no es fija |
| `/etiquetas-tienda` | 2 | 0 | 0 | 0 | Reimprimir cambios de precio | 1 | — |
| `/bandas` | 7 | 13 | 0 | 0 | Imprimir una banda | 1 | El resumen puede empujar la cuadrícula |
| `/codigos` | 10 | 0 | 0 | 0 | Etiquetas de otro sistema | 2 + 1 campo | «Conectar e imprimir» baja con cada código |
| `/camara-remota` | 1 | 0 | 0 | 0 | La foto que pide la PC | 2 + cámara | — |

## Paso 6: gerencia

| Pantalla | Chicos | Letra | Contraste | Encimados | Tarea principal | Toques hoy | Qué estorba |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/reportes` | 63 | 96 (mín. 11 px) | 0 | 0 | Ver cómo van las ventas | 0 | Los colores de las series se repiten entre metas, formas de pago y Dolarones |
| `/tablero` | 5 | 16 | 0 | 0 | Ver cómo va el mes | 0 | Rojo para «abajo del ritmo» y para falla de carga |
| `/dinero` | 1 | 0 (19 a 1280) | 0 | 0 | Recoger efectivo | 2 | «Recoger» queda bajo una tabla y tres botones. Los mensajes salen lejos de «Confirmar recolección» |
| `/nomina` | 1 (38 a 1280) | 42 (102 a 1280, mín. 10.5 px) | 0 | 0 | Pagar · cambiar un día | 3 · 3 | Amarillo para hoy y para festivo |
| `/cuentas` | 0 | 5 | 0 | 0 | Aprobar una solicitud | 1 | Las solicitudes se recargan cada 5 s y pueden mover «Aprobar» |
| `/gastos` | 3 | 0 (6 a 1280) | 0 | 0 | Registrar un gasto | 1 + 1 campo + 2 listas | Éxito y error salen en el mismo gris. «Borrar» no confirma |
| `/cm` | 37 | 283 | 21 | 8 (12 a 1280) | Cambiar un valor | 2 + 1 campo | Dos azules casi iguales: «sin guardar» y «valor propio» |
| `/mensajes` | 1 (3 a 1280) | 0 | 0 | 0 | Contestar | 2 + 1 campo | Dos rojos: «espera respuesta» y error |
| `/mercadolibre` | 41 | 24 | 0 | 0 | Publicar una pieza | 2 + los obligatorios vacíos | «Imprimir guía» está en el último de cinco bloques. El resultado de un renglón sale arriba de la página |
| `/admin` | 0 | 43 | 0 | 0 | Cambiar un ajuste | 1 + 1 campo | 29 campos antes de «Guardar configuración». El aviso de éxito sale en rojo |
| `/clientes` | 15 | 26 | 0 | 0 | Revisar a un socio | 1 + 1 campo | Las cifras llegan tarde y mueven el buscador |
| `/contactos` | 10 | 12 | 0 | 5 | Buscar un contacto | 0 + 1 campo | Los totales llegan tarde y mueven el buscador |
| `/socios` | 4 | 3 | 3 | 1 | Registrar a un socio | 3 + 3 campos | Todos los botones son verdes: «Cancelar» se ve igual que «Sí, acreditar la llegada» |
| `/retos` | 1 | 9 | 0 | 0 | Ver mi avance | 0 | Amarillo para el siguiente paso, el bono y la racha |
| `/marketplace` | 10 | 0 | 2 | 0 | Copiar una pieza | 4 | Seis filtros y la foto antes de los botones. «← Menú» en amarillo sobre fondo claro |
| `/prueba-codigo` | 5 | 0 | 0 | 0 | Imprimir la hoja | 1 | El botón va después de cinco instrucciones |

## Paso 1: las pantallas de ejemplo

| Pantalla | Antes | Después |
| --- | --- | --- |
| Menú (`/`) | 34 tarjetas en el orden en que se fueron agregando; 1 control chico; 3275 px de largo a 390 y 2894 px a 1280 | Cinco grupos; 0 controles chicos; 2824 px a 390 y 1224 px a 1280 |
| Sin acceso | 1 control chico | 0 |

Los toques son los mismos: 1 para abrir cualquier pantalla.

## En casi todas

- **La página salta al abrir.** `barra.js` agrega la fila «← Menú» cuando contesta `/api/yo` y empuja todo hacia abajo. La hoja compartida ya aparta ese lugar.
- **Un aviso rojo para todo.** En la caja, el conteo, escanear y ajustes, el mismo aviso rojo dice errores y éxitos. La hoja trae `.aviso` con `.ok`, `.ojo` y `.mal`.
- **El botón de WhatsApp cambia de color:** verde oscuro en pedidos, verde de WhatsApp en el portal y azul en `/vender`.

## Lo que no es diseño

Estos hallazgos cambian el comportamiento, así que no entran en #1319. Quedan anotados para decidir si se abre un Issue:

- La ventana de socio agrega un toque a cada venta sin socio.
- En el conteo hay que escribir 0 en cada pieza ausente.
- «Borrar» un gasto no pide confirmación.
- En nómina, el importe puede cambiar mientras «Confirmar» ya está activo.
