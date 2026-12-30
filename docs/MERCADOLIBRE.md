# Guía de Configuración: Vender en Mercado Libre con El Dolarón

> Qué funciona en 2026, costos reales, umbral de precio y cambios priorizados: [MERCADOLIBRE-ESTRATEGIA.md](MERCADOLIBRE-ESTRATEGIA.md) (Issue #554, 28/10/2026). La sección 11 de esta guía quedó corta: el cargo fijo se sustituyó en abril de 2026 por el «costo de los Envíos» por peso y precio.

## 1. Qué necesitas antes de empezar

- Cuenta de Mercado Libre México a tu nombre (persona moral o física) con datos fiscales completos validados.
- Acceso al DevCenter de Mercado Libre como **administrador** de la cuenta.
- Una cámara o dispositivo para fotografiar prendas con luz natural (fotos mínimo 500×500 px, recomendado 1200×1200 px).
- Acceso a la aplicación El Dolarón (página `/mercadolibre`, solo para dueño).
- PowerShell (Windows) para generar dos valores secretos.

**No:** Solicites contraseñas, no compartas tus datos de acceso al DevCenter con nadie, no publiques datos reales en pruebas.

---

## 2. Crear la app en Mercado Libre (DevCenter)

En https://developers.mercadolibre.com.mx, sección "Mis aplicaciones":

1. **Nombre único**: p. ej., "El Dolarón San Luis Potosí"
2. **Descripción** (máx. 150 caracteres, se muestra al pedir autorización): "Aplicación para sincronizar inventario entre tienda física y Mercado Libre"
3. **Logo**: carga el logo de El Dolarón (es opcional; recomendado para confianza)
4. **Redirect URI**: registra exactamente `https://escaner.viste.com.mx/ml/callback` (sin cambios)
5. **Notificaciones callbacks URL**: registra exactamente `https://dolarones.eldolaron.com/api/ml/notificaciones/<RUTA_SECRETA>`  
   Sustituye `<RUTA_SECRETA>` con el valor del paso 3.b. ML solo acepta minúsculas y rechaza la URL si lleva espacios (cuidado con un espacio al pegar).
   Los dos dominios son a propósito: el Redirect URI vive en `escaner.viste.com.mx` porque ahí está tu sesión de dueño; las notificaciones llegan a `dolarones.eldolaron.com` porque es el único host público, sin Access.
6. **Flujos OAuth**: `Authorization Code` y `Refresh Token` (renueva el token, que dura unas horas, sin volver a autorizar). `Client Credentials` no hace falta.
   **Unidad de negocio**: Mercado Libre. **Permisos**: Usuarios (lectura y escritura), Publicación y sincronización (lectura y escritura), Venta y envíos (lectura), Comunicación pre y postventa (lectura y escritura: sin él no se leen ni se contestan las preguntas, #566); los demás, sin acceso.
7. **Tópicos de notificaciones**: marca `orders_v2` (cuando se vende en ML), `items` (cambios en tus publicaciones) y `questions` (preguntas de compradores, #566).
8. **PKCE**: actívalo (la app lo usa por defecto). Si lo dejas apagado y la conexión falla, avísale a Claude para poner `ML_PKCE=no`.

Guarda tu `Client ID` y `Client Secret`. **No** los compartas públicamente.

---

## 3. Generar los secretos de Cloudflare

Abre PowerShell y ejecuta estos comandos desde tu computadora (solo necesitas hacerlo una vez):

### a. Generar `ML_LLAVE_TOKENS` (32 bytes en base64):
```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes)
```
Copia el resultado (una cadena larga con letras y números). Este es tu `ML_LLAVE_TOKENS`.

### b. Generar `ML_RUTA_NOTIFICACIONES` (una ruta secreta aleatoria):
```powershell
-join ((48..57)+(97..122) | Get-Random -Count 32 | % {[char]$_})
```
Solo minúsculas y números: ML rechaza mayúsculas en la URL y otros símbolos se rompen dentro de una ruta.
Copia el resultado. Este es tu `ML_RUTA_NOTIFICACIONES`. Anótalo **en el mismo lugar** donde ya lo registraste en la URL de notificaciones del paso 2.

---

## 4. Cargar los secretos en Cloudflare

Desde tu carpeta `app/` en terminal o PowerShell, ejecuta estos comandos (reemplaza `<valor>` con lo que tengas):

```powershell
npx wrangler secret put ML_CLIENT_ID
# Cuando pida, pega tu Client ID de Mercado Libre (paso 2)

npx wrangler secret put ML_CLIENT_SECRET
# Cuando pida, pega tu Client Secret de Mercado Libre (paso 2)

npx wrangler secret put ML_LLAVE_TOKENS
# Cuando pida, pega el resultado del paso 3.a

npx wrangler secret put ML_RUTA_NOTIFICACIONES
# Cuando pida, pega el resultado del paso 3.b
```

Cloudflare los encripta y los mantiene seguros. No los verás de nuevo.

---

## 5. Ejecutar la migración de base de datos

Antes de que El Dolarón publique, la base de datos D1 necesita una migración. **En sandbox primero**, luego en producción:

```powershell
# Desde app/. Sandbox:
npx wrangler d1 execute el-dolaron-sandbox --remote -c wrangler.sandbox.jsonc --file=migracion-025-mercadolibre.sql
# Produccion:
npx wrangler d1 execute el-dolaron --remote --file=migracion-025-mercadolibre.sql
```

Esto crea las tablas y columnas necesarias para guardar tokens, piezas publicadas y órdenes. Solo se corre una vez.

---

## 6. Conectar tu cuenta desde El Dolarón

En la app, ve a `/mercadolibre` (solo visible para dueño):

1. Haz clic en **«Conectar con Mercado Libre»**.
2. Se abre Mercado Libre; inicia sesión con tu cuenta (la del DevCenter, la principal, no un colaborador).
3. Autoriza los permisos: read, write, offline_access.
4. Vuelves a El Dolarón. El sistema guarda tu token automáticamente.

Desde ahora, El Dolarón puede leer y escribir en tu cuenta de ML. No necesitas autorizar de nuevo (el token se renueva solo).

---

## 7. Crear guías de tallas (obligatorio para moda)

En Mercado Libre, Seller Center > Configuración > **Guías de tallas**:

1. **Por dominio y género**: crea una guía para "Pantalones Mujer", otra para "Playeras Hombre", etc.
2. **Tipo de guía**: elige **«Específica»** (propia tuya; las estándares de ML no sirven para ropa americana).
3. **Medidas**: define tallas (XS, S, M, L, XL, etc.) y las medidas reales en cm (pecho, cintura, largo).
   Ejemplo para una playera mujer:
   - XS: pecho 78 cm, largo 60 cm
   - S: pecho 82 cm, largo 62 cm
   - M: pecho 86 cm, largo 64 cm
   - L: pecho 90 cm, largo 66 cm

Guarda. **Nota**: las guías creadas no se pueden eliminar, solo editar nombres y agregar filas. Hazlo con cuidado.

**NO CONFIRMADO**: la investigación no confirma si se requiere fondo blanco obligatorio en fotos de portada para moda en MLM; blogs lo afirman.

---

## 8. Publicar una pieza

En El Dolarón, `/mercadolibre`:

1. **Fotografía**: saca una foto clara de la prenda con luz natural (fondo blanco si es posible; mínimo 500×500 px, máx. 1200×1200 px). Prohibido logos, textos, marcas de agua.
2. **«Por publicar»**: selecciona las piezas sin vender de tu inventario.
3. **Completa los campos**:
   - **Marca**: p. ej., "Levi's", "Nike" (requiere acreditación si es marca restringida, ver sección 9).
   - **Modelo**: p. ej., "501", "Air Max 90" (o "N/A" si no tiene).
   - **Género**: Mujer, Hombre, Niña, Niño, Bebé. Sale de «Para quién» de la pieza cuando está clasificada; si la talla es de niño, no se propone un género de adulto (#558).
   - **Color**: Azul, Rojo, etc.
   - **Talla**: XS, S, M, L, XL (debe coincidir con una fila de tu guía de tallas).
   - **Material principal**: Algodón, Poliéster, Mezcla, etc.
   - **Tipo de prenda**: Jeans, Playera, Sudadera, Vestido, Pantalón, etc.
4. **Foto**: la app sube sola la portada aprobada, si la pieza tiene, y después la foto que se tomó en la captura (mínimo 500×500 px). Lo ya publicado se cambia aparte: ver «Portada en lo ya publicado».
5. **Descripción** (opcional): texto libre (p. ej., "Jeans Levi's 501 nuevo con etiqueta, talla M"). El grado A sale como nuevo y el B como «Usado» (ver abajo); C y D no se publican.
6. **Precio** (#871): con un producto de catálogo, la app toma el precio de referencia de Mercado Libre (el de la publicación que gana la página del producto, `buy_box_winner.price`; si no hay ganador, la publicación activa más barata del producto) y propone esa referencia menos el descuento configurado en /mercadolibre (`ml_descuento_referencia`, por defecto 20 %, el servidor no acepta menos de 20 %), redondeado al peso, sin terminar en 9 y nunca menos de $35. Si el producto no da referencia, o no usa catálogo (ropa), el respaldo es el precio de tienda + el % de Mercado Libre (por defecto 20 %), redondeado al peso, y la pantalla avisa que no hubo referencia. Avisa también si el precio propuesto queda por debajo del de tienda (no bloquea). Puedes cambiarlo antes de publicar. En una publicación activa, el botón «Precio de referencia» consulta la sugerencia de Mercado Libre (`/suggestions/items/{id}/details`) y «Aplicar» cambia el precio de esa publicación; nada se reprecia solo ni en lote. La comisión la descuenta Mercado Libre al vender.
7. **Publicación**: elige **«Clásica»** (8%-17% comisión) o **«Premium»** (11%-21.5%; incluye meses sin intereses para el comprador). Recomendado: **Clásica**.
8. **Envío**: el sistema usa **Mercado Envíos, modalidad drop-off** (llevas el paquete a una sucursal de paquetería). Costo: ML te cobra por peso y distancia, no es gratis desde cierta cantidad (a confirmar en tu cuenta).
9. Haz clic en **«Publicar»**.

### Grado B: se publica como «Usado» (#561)

Decisión de Isaac del 26/12/2026; en la tienda no cambia nada.

- Aparece en «Piezas» y se publica **de una en una**: el lote y la confirmación en piso siguen siendo solo de grado A.
- El formulario pide **«Estado real de la pieza (uso o defecto)»** y sin eso no publica. Sale al inicio de la descripción («Condición: usado. …»). El sistema no guarda el defecto: si la vuelves a publicar, se escribe otra vez. Si Mercado Libre no acepta la descripción, la publicación queda pausada.
- Se ofrece **una sola pieza** aunque haya más, sin catálogo, y el título no puede decir «usado», «nuevo» ni «dañado». Al venderse, Mercado Libre cierra la publicación; si quedan existencias o la orden se cancela, la pieza regresa a «Por publicar».
- El neto estimado no lleva retención (con RFC registrado) y usa la tabla de envío de usados. Desde $299 esa tabla no da costo: se estima con el tramo anterior, **sin confirmar**.
- Una pieza ya publicada como nueva que pasa a grado B **no cambia sola** en Mercado Libre: ciérrala allá y publícala otra vez.

### Confirmar vitrina y piso (Lote ML, #1071 / #1076)

- **Para todo el equipo (`/piso`):** pantalla dedicada enlazada desde el inicio (`cajero`, `capturista`, `computadora`, `auxiliar`, `supervisor` y `dueno` en Soledad), sin botones para editar/sumar stock ni publicar.
  1. Escanea siempre la etiqueta `ED-` de El Dolarón (con escáner Bluetooth o cámara; rechaza códigos UPC).
  2. Notifica **NO APLICA** al instante (sin confirmar en D1) si la pieza no tiene imagen vinculada en R2 (`foto_key = ''` o archivo ausente), si con el `%` extra de ML (por defecto `+20 %`) queda por debajo de `$100` por más de `$20` (`< $80`), o si queda fuera de política (sin stock, grado B/C/D, ropa, Nike/Adidas/Reebok, prohibidos/genéricos, ya publicada).
  3. Si con `+ml_pct %` queda entre `$80` y `$99` (a ≤ `$20` de `$100`), sí aplica y se publica en Mercado Libre a **`$100`**.
  4. Las piezas confirmadas en piso (`existencia_confirmada_en IS NOT NULL`) pasan **primero** en la cola de generación de portadas (`portadas.ts`).
- **Solo gerencia (`/mercadolibre` → «Confirmar en piso — Lote ML»):** permite además ajustar existencias físicas en D1 o pasar a grado B sobre la marcha.
- Después, en **«Publicar en lote»**, deja marcada la casilla **«Solo confirmadas en piso»** para subir únicamente lo que verificaste físicamente.

### Publicar en lote (#1064 / #1076)

En `/mercadolibre`, la sección **«Publicar en lote»** (solo gerencia) permite subir varias piezas de mercancía general en una sola corrida sin despausar ninguna publicación pausada:

1. Define **Precio mínimo en ML** (por defecto **$100**, editable; admite piezas que con `+20 %` quedan en `$80–$99` y las ajusta a `$100`) y **Piezas por lote** (1–15).
2. Deja marcada **«Solo con portada lista / oficial o catálogo por UPC»** para evitar publicaciones sin foto limpia (`poor_quality_thumbnail`) y **«Solo confirmadas en piso»** si acabas de recorrer el lote.
3. Toca **«Ver candidatas»** para revisar el conteo de elegibles, sin portada y excluidas por política (marcas restringidas, duplicados, prohibidos/genéricos, stock < 3 sin confirmar en piso #724).
4. Toca **«Publicar lote»**: para cada pieza intenta primero coincidencia exacta en **catálogo ML por UPC** (fotos/ficha oficiales y precio `buy_box − ml_descuento_referencia`); si no hay match, publica por vía tradicional solo con portada lista/oficial ≥ 500 px y atributos completos sin inventar datos, validando antes con `POST /items/validate` (#557). Al terminar muestra el resumen de publicadas, saltadas (con motivo) y errores.

### Portada en lo ya publicado (#894)

Pone la portada aprobada como foto principal de las publicaciones que ya están activas. **Está apagado** hasta que un dueño lo encienda en `/cm` › IA y Automatización, «Mercado Libre: poner la portada en lo ya publicado». Requiere la migración 152.

- **Qué hace:** cada 15 minutos, hasta 3 publicaciones, primero las que Mercado Libre marcó por la foto (`poor_quality_thumbnail`) o escondió hasta que se corrijan (`waiting_for_patch`) y luego las más caras. Sube la portada y la pone primero; **conserva todas las demás fotos**, también las que alguien agregó en Mercado Libre. No cambia precio, existencias, título ni estado. No genera portadas ni gasta.
- **Probar con una sola:** escribe su código `ED-…` en «probar la portada con una sola pieza». Vacío = todas.
- **Qué se salta:** grado B, C o D y usadas (conservan su foto real), sin existencias, pausadas o cerradas, de catálogo (usan las fotos de Mercado Libre) y las que ya tienen 12 fotos.
- **Si falla:** lo intenta 4 veces, cada vez más espaciadas; si Mercado Libre la rechaza, se detiene a la primera. `/mercadolibre` › Publicadas dice por qué y tiene «Volver a intentar la portada».
- **Si la portada cambia:** la nueva sustituye a la anterior. **Si se rechaza después**, nada se quita solo: la publicación lo avisa y gerencia toca **«Regresar la foto anterior»**. Ese botón quita solo lo que puso la app y funciona con el interruptor apagado.
- Una publicación hecha antes de este cambio que ya llevaba una portada distinta conserva esa portada vieja como segunda foto: la app no sabe cuál es y no la borra.

### «Activa» o «en revisión de Mercado Libre» (#894)

En `/mercadolibre` › Publicadas, una publicación que Mercado Libre escondió lleva «⏳ En revisión de Mercado Libre» en vez de «✔ Activa», con el motivo cuando es la foto y qué hacer. Arriba de la lista se cuentan aparte. El dato es el que dejó la última revisión automática (cada 15 minutos).

---

## 9. Qué pasa cuando se vende

**Venta en la tienda física (caja)**:  
Cuando alguien compra una pieza en tu tienda, la caja la marca como vendida en D1. El Dolarón **pausa automáticamente** la publicación en ML (la prenda desaparece de búsqueda, pero la publicación queda guardada).

**Venta en Mercado Libre**:  
Un cliente compra en ML. Mercado Libre te notifica por email. El Dolarón **baja automáticamente** el stock en D1 (la pieza pasa a vendida). Además, `avisos@eldolaron.com` manda un correo a cada dueño con la pieza, su código ED-, el precio y el enlace a la venta; si D1 ya no tenía existencias, el asunto empieza con **«¡Sin existencias!»** y hay que cancelar la venta en ML. **Tú debes**:
1. Sacar la prenda de la tienda de inmediato (pasar al almacén o empaque).
2. Empacarla (con las dimensiones y peso que definiste).
3. Llevarla a una sucursal de Mercado Envíos (correos, etc.) con la etiqueta que imprime ML.

**Preguntas de compradores (#566)**:  
Cada pregunta sin contestar aparece en `/avisos` de gerencia, en «Preguntas de Mercado Libre por contestar», y llega por correo y notificación a los dueños. La respuesta se escribe ahí mismo (hasta 2,000 caracteres) y se publica en Mercado Libre; nada se contesta en automático. Si la contestas en Mercado Libre, se quita sola de la lista. El cron recoge cada 15 minutos las que se hayan perdido; de las que ya tenían más de 24 horas no manda correo. No se guardan datos de quien pregunta.

**Riesgo de sobreventa**: si alguien compra en tienda y casi al mismo tiempo en ML, hay una ventana de segundos donde el stock no se sincroniza. Mitígalo pausando publicaciones de piezas únicas si sabes que hay tráfico en tienda.

---

## 10. Marcas restringidas en México

**Nike, Adidas y Reebok** en México solo las pueden vender:
- Tiendas Oficiales de la marca.
- Vendedores acreditados por la marca.

Si publicas sin acreditación, Mercado Libre te rechaza con error `moderations.seller.not_authorized`. **Solución**: no publiques esas marcas en ML, o solicita acreditación directamente a la marca a través del Seller Center (proceso lento, no garantizado).

---

## 11. Costos y comisiones

**Por publicar**: cero. ML no cobra por publicación (a diferencia de otras plataformas).

**Por venta**:
- **Clásica**: 8% a 17% del precio de venta, según la categoría (revisa la de cada pieza en tu cuenta).
- **Premium**: 11% a 21.5% (incluye meses sin intereses para el comprador).

**Costo de los Envíos** (sustituyó al cargo fijo desde abril de 2026): aplica en todos los precios según peso y reputación (tabla oficial `ML-ayuda-40545` en [MERCADOLIBRE-ESTRATEGIA.md](MERCADOLIBRE-ESTRATEGIA.md) §3.2): `$30–$49` bajo `$299`, y `$62.90–$101.40` desde `$299` para `≤ 2 kg`. Evita publicar en las **bandas muertas** `$299–$318` y `$499–$508`: `/mercadolibre` te avisa al editar manualmente y el publicador en lote (#1067) salta directo a `$320` o `$510`, garantizando además un neto estimado ≥ 60 % del precio de tienda. **Consulta en tu cuenta** > Configuración > "Conocer mis costos" para ver el desglose exacto.

**Impuestos**: Mercado Libre retiene ISR e IVA a vendedores en México según su régimen; confirma los porcentajes con tu contador.

**Ejemplo**: vendes un jeans por $900:
- Comisión (ejemplo con 15%; la real depende de la categoría): –$135
- Cargo de envío (estimado): –$30 a –$80 (depende del destino y peso)
- Tu ingreso neto: ~$700-$735 (sin ISR)

---

## 12. Problemas comunes

| Problema | Causa | Solución |
|----------|-------|----------|
| "Seller not authorized for this brand" | Marca restringida sin acreditación | No publicar en ML, o solicitar acreditación a la marca |
| Publicación rechazada por foto | Imagen < 500×500 px, con logo/texto, o fondo no blanco | Retomar foto con luz natural, fondo blanco, sin marcas |
| La publicación dice «En revisión de Mercado Libre» | Mercado Libre la escondió; si es por la foto, lo dice la misma fila | Con portada aprobada, enciende el cambio automático (sección 8) o cambia la foto allá; por otro motivo, entra a Publicaciones en tu cuenta de Mercado Libre |
| No puedo cambiar el `family_name` (nombre genérico de la pieza) | Ya hay ventas de ese grupo de prendas | Crear un nuevo grupo (`family_name` distinto) para prendas futuras |
| Pieza vendida en ML pero stock no bajó en tienda | Sincronización tardía (segundos) | Verificar en D1; si falla, avisar a desarrolladores |
| Me pide guía de tallas y no tengo | Categoría de moda sin guía, o falta elegir **Género** (Mercado Libre busca las guías por género) | Elige Género en el formulario; si no aparece ninguna, créala en Seller Center > Guías de tallas (una por tipo/género) y toca **«Volver a buscar guías»** |
| Token expiró / "unauthorized" | 3 horas sin usar, o cambió Client Secret | Ir a `/mercadolibre` y autorizar de nuevo (botón "Conectar") |
| No llegan preguntas a `/avisos` | Falta el tópico `questions` o el permiso «Comunicación pre y postventa» en el DevCenter | Actívalos (sección 2) y vuelve a conectar la cuenta en `/mercadolibre` |

---

## 13. Qué aún no está confirmado

- **Fondo blanco obligatorio en fotos de portada de moda en MLM**: blogs lo afirman, pero la documentación oficial de ML no lo especifica.
- **Cambio de foto en lo ya publicado (#894)**: falta probar con una publicación real que la primera foto quede como principal, cuánto tarda Mercado Libre en quitar la marca de mala calidad y si vuelve a revisar la publicación.
- **Cobertura exacta de Mercado Envíos en San Luis Potosí**: confirma en tu cuenta > Preferencias de envío qué modalidades te ofrecen (Colecta, Places, Flex).
- **Montos exactos del cargo fijo en 2026**: cambiaron en abril de 2026; consulta tu cuenta, no uses tablas estáticas.
- **Retiro en persona + Mercado Envíos Mode 2**: no está claro si se permite simultáneamente en MLM.
- **Cómo listar tus guías de tallas existentes**: solo se puede consultar una guía por ID; no hay endpoint público para listarlas todas.
- **Si tu cuenta ya tiene el tag `user_product_seller` (modelo de publicación UP)**. Se activa gradualmente desde octubre 2024; si lo tienes, no puedes usar el modelo antiguo (`title` + variaciones). El dueño o desarrollador deben verificar en `GET /users/me` una vez autorizado.

---

## 14. Próximos pasos

1. **Validar en sandbox** (si aplica): publicar una pieza de prueba en sandbox.viste.com.mx antes de producción.
2. **Primera publicación en producción**: fotografiar 5-10 prendas, completar atributos, publicar, verificar que aparecen en Mercado Libre.
3. **Confirmar envío**: hacer una compra de prueba con un usuario de test (Mercado Libre te da credenciales) para validar el flujo de notificaciones y sincronización de stock.
4. **Monitorear**: revisar Seller Center cada semana; responder preguntas de compradores, revisar moderaciones.

---

**Fecha de esta guía**: 2026-10-04  
**Basada en**: Documentación oficial de Mercado Libre México (desarrolladores.mercadolibre.com.mx), consultada el 2026-10-04.
