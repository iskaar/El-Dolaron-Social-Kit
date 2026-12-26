# Plano 3D de El Dolarón Soledad

Modelo a escala real, en metros, de la tienda de Jardín Hidalgo 125–129, y un comando que arma cada toma para
generar imágenes con IA. El modelo fija muros, columnas, entradas, góndolas y cámaras para que cada imagen
generada sea de la misma tienda.

Es la versión 1 (25/12/2026). El salón está medido; el frente (cuarto de entrada y zona antes de las columnas)
está en buena parte estimado. «Qué falta confirmar» dice exactamente qué.

Nada de lo que sale de aquí se publica solo: lo que ve el cliente lo aprueba Isaac.

## Armar una toma

```bash
python3 plano3d/toma.py --lista
python3 plano3d/toma.py pasillo_derecho "La tienda de noche, con la mitad de las luces apagadas"
python3 plano3d/toma.py seguridad_frente "Madrugada, tienda vacía" --nombre reyes --generar
```

Con una cámara y una frase de la escena queda una carpeta en `<datos>/tomas/<fecha>-<cámara>-<nombre>/`:

| Archivo | Qué es |
| --- | --- |
| `estructura.png` | Guía de geometría: render gris del modelo desde esa cámara |
| `referencia-N.jpg` | Fotos reales de la tienda, para la apariencia |
| `indicacion.txt` | El texto para la herramienta de imagen |
| `toma.json` | Qué se usó, la confianza de la toma y sus avisos |

La indicación se arma sola con tres cosas:

1. **Lo que se ve desde esa cámara.** Sale del modelo: qué mueble queda a la izquierda, cuál al fondo.
2. **Las categorías de cada mueble.** Salen del Plano de la app (`app/public/plano.js`): cara derecha de la
   góndola 1D, electrónico. Los nombres que se editan en la pantalla `/plano` se guardan en la base de datos y
   aquí no se leen.
3. **La ficha de apariencia** (`ficha.py`): piso, techo, pared ranurada, arco de ladrillo, letrero. Solo entran
   las partes que se ven en esa toma. Si la tienda cambia, se corrige ahí y vale para todas las tomas.

Opciones: `--generar` pide la imagen a Codex (gasta una generación del plan); `--guia profundidad` usa el mapa
de profundidad en lugar del render gris; `--color` agrega el render a color si ya existe; `--referencia foto.jpg`
usa esa foto en lugar de las de la carpeta; `--estilo` cambia el estilo; `--con-personas` permite las personas
que pida la escena; `--reconstruir` rehace el render aunque esté al día.

La carpeta sirve para cualquier herramienta de imagen: las imágenes van en el orden de `toma.json` y el texto es
`indicacion.txt`. Para video, la imagen aprobada se usa como primer cuadro.

### Avisos

El comando avisa cuando una toma no es de fiar:

- **Zonas sin medir.** Dice qué parte del cuadro está medida y avisa si más de 35 % no lo está. Esas tomas
  sirven para pruebas; conviene no publicarlas hasta medir.
- **Sin foto que confirme el aspecto.** La caja, los botaderos, la vitrina mural y las exhibiciones del fondo no
  tienen foto: la IA los va a inventar.
- **Sin foto de referencia** para esa cámara.

### Reglas de toda imagen

Están en `ficha.py` y son la propuesta de trabajo mientras Isaac no fije otras: sin personas (salvo con
`--con-personas`, y nunca una persona real reconocible), sin texto legible inventado, sin precios, sin logotipos
y sin mover muebles. En la fachada el letrero se deja azul liso: el logo real se monta después.

La mercancía que pone la IA es de relleno. Lo que se anuncia (producto, precio, existencia) sale de metraje real.

## Carpeta de datos

El repo es público, así que aquí solo vive el código. Las salidas y el material real van en una carpeta aparte:

```text
PLANO3D_DATOS=/ruta/a/la/carpeta      (si no se define: ~/plano3d-soledad)

<datos>/salida/        .blend, .glb, medidas.json, vistas.json, plano 2D, validación
<datos>/salida/renders/<cámara>_arcilla.png, _profundidad.png y _color.png
<datos>/referencias/   fotos reales de la tienda
<datos>/tomas/         una carpeta por toma armada
<datos>/trabajo/       calibración de la foto y renders sin limpiar
```

### Fotos de referencia

El modelo da la geometría; la apariencia sale de fotos reales. Se dejan en `<datos>/referencias/` y el nombre
decide para qué cámara sirven:

- `<cámara>-lo-que-sea.jpg` (por ejemplo `pasillo_derecho-2027-01.jpg`): foto tomada desde ese punto. Es la
  primera que se usa para esa cámara.
- `general-lo-que-sea.jpg`: sirve para cualquier cámara del interior.

Se usan hasta dos por toma. La fachada usa la foto publicada en el sitio (`site/public/assets/fachada-soledad.jpg`)
mientras no tenga una propia. Al 25/12/2026 solo hay una foto general: la del 23/10 desde la entrada.

Para tomar las que faltan: una por cámara, desde el punto que marca `--lista`, con el lente 0.5x, en vertical, con
las luces encendidas y sin gente.

## Cámaras

| Cámara | Formato | Qué muestra |
| --- | --- | --- |
| `pasillo_central` | 9:16 | Pasillo entre las góndolas del centro y de la derecha, hacia el fondo |
| `pasillo_derecho` | 9:16 | Pasillo de la pared ranurada, hacia el arco del fondo |
| `desde_fondo` | 9:16 | Desde el fondo del salón hacia la calle |
| `hacia_la_calle` | 9:16 | Pasillo izquierdo, hacia la entrada del 125 |
| `entrada_129` | 9:16 | Desde la entrada del 129 hacia el salón |
| `cuarto_125` | 9:16 | Desde la banqueta hacia adentro por la entrada del 125 |
| `fachada` | 4:5 | Fachada completa desde la calle |
| `seguridad_frente` | 9:16 | Esquina alta del frente derecho: todo el salón en picada |
| `seguridad_fondo` | 9:16 | Esquina alta del fondo derecho: el salón hacia la calle |
| `caja` | 9:16 | El mostrador de caja (hoy es un bloque de relleno) |
| `foto_entrada_2026-10-23` | 3:4 | La misma posición y lente que la foto real |
| `cenital_salon` | 9:16 | El salón completo desde arriba, sin techo |
| `cenital_frente` | 4:5 | Entradas y frente del salón desde arriba, sin techo |
| `cenital_fila1`, `2`, `3` | 16:9 | Cada fila de góndolas desde arriba, sin techo |
| `planta`, `maqueta_frente`, `maqueta_lateral` | varios | Todo el local sin techo |

Para agregar una: una línea en `CAMARAS` (o en `CAMARAS_AEREAS` si va sin techo) y su texto en `DESCRIPCION`,
las dos en `modelo/layout.py`. La siguiente toma con esa cámara corre Blender sola.

## De dónde sale cada medida

1. **Cinta.** Levantamiento del 23–24/09/2026 («plano preliminar» y «área nueva»).
2. **Foto calibrada.** Foto del 23/10/2026 desde la entrada (iPhone 16 Pro Max, 14 mm equivalentes). Con los
   puntos de fuga se obtuvo la orientación de la cámara y la rejilla de losetas (30.6 cm) sirvió de regla.
   Coincide con cuatro cotas de cinta a 2 % o menos: C1–pared 2.66 contra 2.67; C3–pared 4.06 contra 4.01;
   C4–pared 4.12 contra 4.13; profundidad de C4 8.14 contra 8.16.
3. **Foto de fachada.** La foto frontal publicada en el sitio, escalada con la entrada del 129 (1.68 m).
   Precisión aproximada: ±0.15 m.
4. **Clips.** Los clips cortos de diciembre y el video de fachada: solo para ver qué hay, sin medir. La
   excepción es un clip del recorrido de diciembre (pasillo derecho, mirando hacia la calle), que se calibró
   con sus puntos de fuga y la loseta para medir dónde queda la cortina del 129. Precisión: ±0.6 m.
5. **Plano 2D del sistema** (`app/public/plano.js`, 6/11/2026): posiciones no medidas.
6. **Estándares de mobiliario.** Góndola de 135 cm con tramos de 91 cm, panel ranurado de 3 pulgadas, duela
   cerámica de 18×55 cm, paneles LED de Ø 22 cm.

Comprobación independiente: el modelo proyectado sobre la foto del 23/10 coincide a pocos centímetros en las
góndolas 1C y 1D, las columnas C3, C4 y C5, las luminarias, el arco del fondo, el estante negro y la pared
derecha (`modelo/validar.py` deja la comparación en `<datos>/salida/validacion/`).

Cada dato de `modelo/layout.py` lleva su fuente escrita al lado, y cada objeto del `.blend` la lleva en la
propiedad `fuente`.

## Confianza por zona

| Zona | Confianza | Base |
| --- | --- | --- |
| Salón: de la línea de columnas C1–C2 al muro del arco (13.10 × 6.42→6.83 × 2.57) | Alta | Cinta y foto |
| Columnas C1 a C5 | Alta | Cinta, verificadas en foto |
| Góndolas 1C y 1D; inicio de la 2C | Alta | Foto |
| Pared derecha (panel ranurado, cubos), luminarias, arco del fondo | Alta a media | Foto |
| Fachada: entradas y letrero | Media | Foto de fachada, ±0.15 m |
| Filas 2 y 3, columna izquierda de góndolas, muebles del fondo, columna C6 | Baja | Plano 2D y estimación |
| Zona frontal entre el final de la rampa y las columnas (1.6 m de fondo) | Baja a media | Medida en un clip, ±0.6 m |
| Cuarto de entrada 125: interior, unión con el salón, muebles | Baja | Plano 2D y un clip |
| Niveles de piso (+0.15, +0.20, +0.48) y rampa | Baja | Estimación |
| Trastienda | Sin medir | — |

`ZONAS` y `confianza()` de `modelo/layout.py` llevan esta tabla al comando de tomas: muros, pisos y techos se
califican por su profundidad, y cada mueble por su fuente.

## Qué falta confirmar

1. **De la cortina del 129 a la franja de madera de las columnas C1–C2.** El modelo usa 5.5 m, medidos en un
   clip (entre 5.0 y 6.3). La cinta registra además «cortina a fondo antes de cuarto, 20.509 m»; si esa cota
   fuera de la cortina al muro del arco, las columnas estarían a 7.41 m y el clip no encaja con eso. Una medida
   con cinta lo cierra; se cambia con `Y_C` en `modelo/layout.py`.
2. **Cuarto de entrada 125.** Cómo se une con el salón y con el acceso del 129, y dónde están hoy el botadero,
   los racks y la vitrina.
3. **Niveles.** Cuántos peraltes hay en cada entrada y en el escalón, y si el 129 sube por rampa o por escalones.
4. **Filas 2 y 3.** Cuántas góndolas hay por fila y si la columna izquierda sigue como en el plano 2D.
5. **Columna C6, caja y muebles del fondo.**
6. **Distribución actual.** La foto base es del 23 de octubre; hay que confirmar los cambios de diciembre.

Lo que resolvería todo de una vez: un escaneo con el LiDAR del iPhone 16 Pro Max (Polycam, Scaniverse o
RoomPlan), exportado como `.usdz` o `.glb`. Da medidas reales al centímetro y se puede alinear con este modelo.

## El Plano de la app

El modelo y el Plano de la app (`app/public/plano.js`, pantalla `/plano`) describen el mismo local desde dos
archivos. Una prueba (`PlanoDeLaApp` en `test_plano3d.py`) los compara y falla si una medida cambia en uno y no
en el otro. Las diferencias que hoy se permiten están apuntadas ahí con su motivo; todas son posiciones estimadas
en los dos lados.

Si cambia una medida (por ejemplo `Y_C` después de medir con cinta), se cambia en `modelo/layout.py` y en
`plano.js` (`COL_Y`, `F1`–`F3`, `COLS`) en el mismo PR.

## Archivos

| Archivo | Para qué |
| --- | --- |
| `toma.py` | El comando de tomas |
| `ficha.py` | Ficha de apariencia, estilos y reglas |
| `modelo/layout.py` | Única fuente de medidas del modelo, cámaras y zonas de confianza |
| `modelo/construir.py` | Arma el modelo en Blender y calcula qué ve cada cámara (`vistas.json`) |
| `modelo/rutas.py` | Dónde vive cada cosa: repo y carpeta de datos |
| `modelo/plano2d.py` | Plano 2D coloreado por confianza de cada medida |
| `modelo/validar.py` | Proyecta el modelo sobre la foto real |
| `modelo/postproceso.py` | Limpia los renders a color y arma la hoja de vistas |
| `modelo/texturas.py` | Genera las texturas de `modelo/texturas/` |
| `calibracion/` | Cómo se midió con la foto: puntos de fuga, rejilla de losetas y proyección |
| `visor/` | Visor 3D del `.glb` en el navegador |
| `test_plano3d.py`, `pruebas/` | Pruebas, sin Blender ni dependencias |

Marco de coordenadas: origen en la esquina izquierda de la fachada vista desde la calle, a nivel de banqueta.
X hacia la derecha, Y hacia el fondo, Z hacia arriba. La fachada mira al este-noreste.

## Reconstruir

`toma.py` rehace sola la guía de una cámara cuando hace falta (unos 10 segundos). Rehacer todo tarda unos 5 minutos:

```bash
blender -b --python plano3d/modelo/construir.py -- --render=todo --modos=arcilla --escala=150
blender -b --python plano3d/modelo/construir.py -- --glb=no --modos=color --muestras=48 --render=fachada,cuarto_125
python3 plano3d/modelo/postproceso.py
python3 plano3d/modelo/plano2d.py
```

Un render a color de 720×1280 a 48 muestras tarda de 2 a 4 minutos en 4 núcleos. En Blender sin pantalla, Cycles
solo funciona con el limpiador de ruido apagado; por eso existe `postproceso.py`.

Requisitos: Blender 4.0 o posterior para el modelo; Node para leer `plano.js`; Codex solo para `--generar`.
`plano2d.py`, `validar.py`, `postproceso.py`, `texturas.py` y `calibracion/` usan además numpy, Pillow,
matplotlib y OpenCV, que no se instalan en CI.

## Pruebas

```bash
python3 -m unittest discover -s plano3d -p "test_*.py"
```

Corren en CI. `pruebas/vistas.json` es un recorte real de `vistas.json`; después de cambiar el modelo se rehace
con `python3 plano3d/test_plano3d.py --recorte`.
