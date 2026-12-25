"""Plano base 3D de El Dolarón Soledad (Jardín Hidalgo 125-129) — datos del modelo, v1 (25/12/2026).

Solo biblioteca estándar: lo importan Blender (construir.py), el plano 2D, el comando de tomas y las pruebas.

Marco: origen en la esquina izquierda de la fachada (vista desde la calle), a nivel de banqueta.
X hacia la derecha, Y hacia el fondo, Z hacia arriba. Metros. (+X ≈ norte-noroeste; la fachada mira al este-noreste.)

Cada dato lleva su fuente:
  CINTA  = medida del dueño (registro del 23-24/09/2026: «plano preliminar» y «área nueva»)
  FOTO   = medido en la foto del 23/10/2026 (iPhone 16 Pro Max, 14 mm eq.) con la rejilla de losetas
  CLIP   = visto en los clips (diciembre 2026) o en el video de fachada, sin medida precisa
  CLIP REEL = medido en un clip del recorrido de diciembre (cámara calibrada con puntos de fuga y la loseta); ±0.6 m
  FOTO FACHADA = medido en la foto frontal de la fachada publicada en el sitio (escala: vano 129)
  PLANO  = tomado del plano 2D del sistema (app/public/plano.js, del 6/11/2026)
  EST    = estimación razonada; pendiente de confirmar con los videos de recorrido

Este archivo es la única fuente de posiciones: de aquí salen el modelo 3D (construir.py) y el plano 2D (plano2d.py).
"""

# ---------- reglas calibradas ----------
LOSETA = 0.306          # FOTO: paso loseta+junta del salón (30 cm nominal). Validado contra 4 cotas de cinta (<=2 %)
LOSETA_FRENTE = 0.335   # FOTO: loseta de la zona previa a la franja de madera (33 cm nominal)
RANURA = 0.0762         # panel ranurado, 3" entre centros (FOTO: 7.5-7.6 cm; catálogos Lozier/Uline)
H_GONDOLA = 1.36        # FOTO: postes de góndola 1.36-1.37 (modelo estándar de 135 cm / 54")

# ---------- envolvente ----------
FACHADA_ANCHO = 6.86    # CINTA: 4.64 + 0.52 + 1.70 (≈6.90 reportado)
FACHADA_ALTO = 5.30     # CINTA
MURO = 0.20             # EST: espesor de muros perimetrales
CUARTO = dict(x0=0.0, x1=4.64, y0=0.0, y1=3.21, alto=4.47)       # CINTA: ex-óptica (núm. 125)
PLAFON_CUARTO = 2.90    # CLIP dic. + FOTO FACHADA: por la entrada se ven paneles LED en un techo a ~2.9 m; la cinta da 4.47 (¿hasta la losa?). EST
MURO_MEDIO = dict(x0=4.64, x1=5.16)                              # CINTA: 0.52
ACCESO = dict(x0=5.16, x1=6.86, y0=0.0, y1=2.57)                 # CINTA: entrada 1.70 (núm. 129), 2.57 hasta la rampa
RAMPA = dict(y0=2.57, y1=3.882)                                  # CINTA: 1.312 de recorrido horizontal
Y_SALON0 = 3.88         # PLANO/CINTA: fin de la rampa y del escalón; aquí empieza el piso del salón
SALON_LARGO = 13.098    # CINTA: de la línea de C1-C2 al muro del fondo (el encadenado de columnas da 13.07-13.17)
# Línea de C1-C2 y franja de madera, medida desde la cortina. Dos lecturas (ver LEEME):
#   A = 5.50   CLIP REEL: en el clip del pasillo derecho la cortina del 129 queda 5.0-6.2 m más allá de la franja. Vigente.
#   B = 7.411  CINTA: «cortina a fondo antes de cuarto» 20.509 − largo 13.098. Para probarla basta poner aquí 7.411.
Y_C = 5.50
FONDO_Y = Y_C + SALON_LARGO      # 18.60. La cinta «cortina a fondo antes de cuarto» dice 20.509: quedan 1.9 m sin explicar
SALON_ANCHO_FRENTE = 6.42        # CINTA
SALON_ANCHO_FONDO = 6.83         # CINTA
ALTURA_SALON = 2.57              # CINTA (FOTO: 2.54-2.58)
TRASTIENDA_FONDO = 3.2           # EST: cuartos detrás del arco

# niveles de piso (sobre banqueta)
Z_CUARTO = 0.15                  # CLIP: un peralte en la entrada 125. EST
Z_PELDANO = 0.315                # PLANO «piso · peldaño · piso»: dos peraltes de 16.5 cm. EST
Z_ACCESO = 0.20                  # CLIP: plataforma de la entrada 129, un peralte. EST
Z_SALON = 0.48                   # CINTA «inclinación 12» leída como 12°: 0.20 + 1.312·tan(12°) = 0.48. EST
Z_TECHO = Z_SALON + ALTURA_SALON # 3.05

# La pared derecha (P1) es la inclinada (FOTO: diverge ~2.3° de la rejilla de losetas); se dibuja recta desde la fachada.
PEND_DER = (SALON_ANCHO_FONDO - SALON_ANCHO_FRENTE) / SALON_LARGO


def x_der(y):
    """X de la cara interior de la pared derecha (P1) a la profundidad y."""
    return FACHADA_ANCHO + PEND_DER * y


X_IZQ = x_der(Y_C) - SALON_ANCHO_FRENTE     # 0.672: pared izquierda del salón (P2), paralela a Y. EST (quiebre respecto al cuarto)


def S(xs, ys):
    """Coordenadas de salón (xs desde P2, ys desde la línea de C1-C2) -> globales."""
    return (X_IZQ + xs, Y_C + ys)


# rejilla de losetas del salón (para alinear la textura con la foto): líneas de junta en x = REJ_X0 + k·LOSETA
REJ_X0 = X_IZQ + SALON_ANCHO_FRENTE - 2.99 * LOSETA
REJ_Y0 = Y_C - 3.93 * LOSETA
FRANJA = (Y_C - 0.18, Y_C)       # FOTO: una hilada de duela cerámica de 18 x 55 cm en la línea de columnas (junta medida a xs 4.158)
DUELA = (0.5425, 0.18, X_IZQ + 4.158)   # largo y ancho de la pieza, y X de una junta
# FOTO: otra hilada de la misma duela corre a lo largo de la fila de columnas (xs 2.27-2.44); visible de ys 1.03 a 1.57. El resto, hasta C5, EST
FRANJA_LARGA = dict(xs0=2.27, xs1=2.44, ys0=0.0, ys1=11.14)

# ---------- columnas: (nombre, xs0, xs1, ys0, ys1, fuente) ----------
COLUMNAS = [
    ('C1', 3.535, 3.765, -0.30, 0.0, 'CINTA 22.5x25, a 2.67 de P1 · FOTO: a 2.64 de P1 y costado de al menos 28 cm de fondo'),
    ('C2', 2.18, 2.615, -0.396, 0.0, 'CINTA 39.6x43.5, a 0.91 de C1'),
    ('C3', 2.08, 2.52, 3.52, 3.96, 'CINTA a 2.08 de P2 y 4.01 de P1 · FOTO 4.06; fondo 0.44 por FOTO (la nota dice 13.5 cm)'),
    ('C4', 2.10, 2.545, 8.07, 8.45, 'CINTA 38x44.5, a 2.10 de P2 y 4.13 de P1 · FOTO 4.12 y 8.14 desde la franja'),
    ('C5', 2.164, 2.354, 11.14, 11.32, 'CINTA 19x18, a 1.75 del fondo y 2.164 de P2 · FOTO: coincide a menos de 6 cm'),
    ('C6', 2.81, 2.99, 12.82, 13.0, 'CINTA 18x18, a 2.81 de P2 y 1.50 de C5; posición en Y por confirmar'),
]
TRABE = None                                          # FOTO: el techo es liso, sin trabe en la línea C1-C2

# ---------- vanos ----------
# FOTO FACHADA = foto frontal del sitio (site/public/assets/fachada-soledad.jpg), escalada con el vano 129 (1.68 m = 155 px); +-0.15 m
VANO_125 = dict(x0=1.23, x1=3.26, alto=2.80)         # FOTO FACHADA: una sola abertura de 2.03 m; jamba izq. a 3.93 m de la jamba izq. del 129
VANO_129 = dict(x0=5.18, x1=6.84, alto=2.71)         # CINTA: 1.66 con rieles · FOTO FACHADA: dintel a 2.71 del piso
ARCO_FONDO = dict(xs0=4.90, xs1=5.92, alto=2.20)     # FOTO: vano de 1.02 m a 0.9 m de P1; arco de ladrillo aparente
PUERTA_PROBADOR = dict(ys0=5.60, ys1=6.645, alto=2.25, fondo=1.2)   # CINTA 1.045 de ancho; posición FOTO/PLANO
LETRERO = dict(x0=0.93, x1=6.96, z0=3.30, z1=4.53)   # FOTO FACHADA: 6.03 x 1.23 m, azul marino, 4 lámparas de brazo; de la jamba izq. del 125 a la jamba der. del 129

# ---------- luminarias (FOTO: rejilla regular de paneles redondos Ø 0.22) ----------
LUZ_D = 0.22
LUCES_XS = [1.00, 3.07, 5.14]                         # 3.07 y 5.14 FOTO; 1.00 EST por simetría
LUCES_YS = [-0.95, 1.27, 3.51, 5.74, 7.90, 10.30, 12.20]   # de 1.27 en adelante FOTO; la primera EST

# ---------- muebles ----------
MUEBLES = []


def _m(id, tipo, x0, y0, x1, y1, alto, fuente, **k):
    MUEBLES.append(dict(id=id, tipo=tipo, x0=round(x0, 3), y0=round(y0, 3), x1=round(x1, 3), y1=round(y1, 3),
                        alto=alto, fuente=fuente, **k))


def _ms(id, tipo, xs0, ys0, xs1, ys1, alto, fuente, **k):
    _m(id, tipo, X_IZQ + xs0, Y_C + ys0, X_IZQ + xs1, Y_C + ys1, alto, fuente, **k)


G_L = 2.86                      # CINTA: largo del cuerpo (3 tramos de 91 cm + postes). FOTO: 2.75-2.85
XS_I, XS_C, XS_D = (1.20, 1.89), (2.90, 3.63), (4.59, 5.28)     # C y D FOTO; I PLANO
YS_F = (1.30, 5.00, 8.65)       # fila 1 FOTO; fila 2 FOTO (se ve su cabecera a 5.0-5.1); fila 3 EST

_ms('1I', 'botadero', XS_I[0], YS_F[0], XS_I[1], YS_F[0] + 1.43, 0.90, 'PLANO (botadero corto)', nivel='salon')
_ms('1C', 'gondola', XS_C[0], YS_F[0], XS_C[1], YS_F[0] + G_L, H_GONDOLA, 'FOTO', cab=(0.32, 0.92))
_ms('1D', 'gondola', XS_D[0], YS_F[0], XS_D[1], YS_F[0] + G_L, H_GONDOLA, 'FOTO', cab=(0.16, 0.64, 0.94, 1.24))
_ms('2I', 'gondola', XS_I[0], YS_F[1], XS_I[1], YS_F[1] + G_L, H_GONDOLA, 'PLANO+EST', cab=(0.32, 0.92))
_ms('2C', 'gondola', XS_C[0], YS_F[1], XS_C[1], YS_F[1] + G_L, H_GONDOLA, 'FOTO (inicio) + CINTA (largo)', cab=(0.50, 0.95))
_ms('2D', 'gondola', XS_D[0], YS_F[1], XS_D[1], YS_F[1] + G_L, H_GONDOLA, 'PLANO+EST', cab=(0.32, 0.92))
_ms('3I', 'gondola', XS_I[0], YS_F[2], XS_I[1], YS_F[2] + 2.40, H_GONDOLA, 'PLANO+EST', cab=(0.32, 0.92))
_ms('3C', 'gondola', XS_C[0], YS_F[2], XS_C[1], YS_F[2] + G_L, H_GONDOLA, 'PLANO+EST', cab=(0.32, 0.92))
_ms('3D', 'gondola', XS_D[0], YS_F[2], XS_D[1], YS_F[2] + G_L, H_GONDOLA, 'PLANO+EST', cab=(0.32, 0.92))

# pared izquierda (P2): cremalleras con ropa colgada, a ambos lados de la puerta del probador
_ms('ropa-izq-1', 'riel_ropa', 0.0, 0.5, 0.5, 5.4, 2.2, 'FOTO/CLIP', nivel='salon')
_ms('ropa-izq-2', 'riel_ropa', 0.0, 6.9, 0.5, 11.2, 2.2, 'FOTO/CLIP', nivel='salon')
# pared derecha (P1): panel ranurado sobre zócalo blanco, con repisa alta; va pegado a la pared inclinada
PANEL_DER = dict(y0=Y_C - 1.2, y1=Y_C + 11.8, z0=0.72, z1=2.39, repisa_z=2.02, repisa_fondo=0.25, fuente='FOTO')
CUBOS = dict(y0=Y_C - 1.15, y1=Y_C + 0.70, fondo=0.37, alto=1.85, n=5, fuente='FOTO')   # organizador de cubos con peluches
VITRINA_ACCESO = dict(y0=0.35, y1=2.35, fondo=0.36, z0=0.75, z1=2.15, fuente='CLIP')    # vitrina mural del acceso 129

# zona frontal del salón (entre el escalón/rampa y la línea de columnas)
_m('caja', 'caja', X_IZQ, 3.95, X_IZQ + 0.5, 5.0, 1.05, 'PLANO', nivel='salon')
_m('bot2', 'botadero', 2.3, 3.98, 5.16, 4.67, 0.90, 'PLANO', nivel='salon')
# cuarto de entrada (ex-óptica)
_m('bot1', 'botadero', 2.45, 0.25, 3.14, 3.11, 0.90, 'CINTA 2.86x0.69 · CLIP dic.: junto a la jamba derecha de la entrada · posición EST', nivel='cuarto')
_m('rack-dama', 'rack_ropa', 3.32, 0.5, 3.92, 3.0, 1.5, 'PLANO (existe) · CLIP dic.: rack blanco con ropa a la derecha del botadero · posición EST', nivel='cuarto')
_m('rack-caballero', 'rack_ropa', 4.0, 0.5, 4.6, 3.0, 1.5, 'PLANO (existe) · posición EST', nivel='cuarto')
_m('vitrina-mural', 'vitrina_mural', 0.0, 0.6, 0.35, 2.2, 2.0, 'CINTA 1.60x0.35 · posición PLANO', nivel='cuarto')
# fondo del salón
_ms('muebles', 'exhibidor_bajo', 0.5, 12.50, 2.6, 13.05, 0.75, 'PLANO (zona) · EST (medidas)', nivel='salon')
_ms('colchones', 'exhibidor_bajo', 3.0, 12.55, 4.6, 13.05, 1.40, 'PLANO (zona) · EST (medidas)', nivel='salon')
_ms('estante-negro', 'estante_negro', 5.78, 12.55, 6.62, 12.95, 1.30, 'FOTO oct. (mueble móvil)', nivel='salon')

# ---------- cámaras de referencia: (nombre, posición, objetivo, focal eq. mm, (ancho, alto) px) ----------
CAM_FOTO = dict(xs=5.28, ys=-1.25, h=1.65, f_px=1630.8, res=(3024, 4032))   # cámara calibrada de la foto del 23/10
CAMARAS = [
    ('pasillo_central', (*S(4.11, -1.3), Z_SALON + 1.55), (*S(4.11, 9.0), Z_SALON + 1.1), 24, (720, 1280)),
    ('hacia_la_calle', (*S(1.05, 3.6), Z_SALON + 1.55), (2.0, 0.3, Z_CUARTO + 1.3), 24, (720, 1280)),   # pasillo izquierdo hacia la entrada 125, como el clip 6A388995
    ('entrada_129', (6.0, 0.5, Z_ACCESO + 1.55), (*S(5.2, 3.0), Z_SALON + 1.2), 24, (720, 1280)),
    ('desde_fondo', (*S(4.11, 12.4), Z_SALON + 1.55), (*S(4.4, 2.0), Z_SALON + 1.2), 24, (720, 1280)),
    ('pasillo_derecho', (*S(5.85, 0.6), Z_SALON + 1.55), (*S(5.9, 12.5), Z_SALON + 1.2), 24, (720, 1280)),
    ('cuarto_125', (1.85, -2.0, 1.6), (2.05, 3.6, Z_CUARTO + 1.2), 24, (720, 1280)),
    ('fachada', (3.45, -7.5, 1.6), (3.45, 0.0, 3.0), 26, (1080, 1350)),
    # esquinas altas, como cámara de seguridad (16 mm: abarca casi todo el salón)
    ('seguridad_frente', (*S(6.25, -1.0), Z_TECHO - 0.18), (*S(1.8, 9.0), Z_SALON + 0.6), 16, (720, 1280)),
    ('seguridad_fondo', (*S(6.45, 12.85), Z_TECHO - 0.18), (*S(1.8, 2.0), Z_SALON + 0.6), 16, (720, 1280)),
    ('caja', (*S(1.7, 1.2), Z_SALON + 1.5), (X_IZQ + 0.25, 4.47, Z_SALON + 0.9), 24, (720, 1280)),   # la caja es un bloque de relleno: falta modelarla con fotos
]
# Vistas sin techo: (nombre, posición, objetivo o None = hacia abajo, focal, (ancho, alto) px, escala ortográfica en m o None).
# En las cenitales el fondo de la tienda queda arriba de la imagen y la calle abajo.
CAMARAS_AEREAS = [
    ('planta', (3.6, 9.3, 40), None, 50, (930, 2600), 28.5),
    ('maqueta_frente', (3.6, -11.0, 21.0), (3.6, 8.7, 0.6), 35, (1100, 1500), None),
    ('maqueta_lateral', (14.5, 9.0, 21.0), (3.6, 9.0, 0.6), 35, (1700, 1000), None),
    ('cenital_salon', (X_IZQ + 3.34, (Y_SALON0 + FONDO_Y) / 2, 40), None, 50, (720, 1280), 15.6),
    ('cenital_frente', (3.45, 2.75, 40), None, 50, (1080, 1350), 9.5),
    ('cenital_fila1', (X_IZQ + 3.34, Y_C + YS_F[0] + 1.30, 40), None, 50, (1280, 720), 7.4),
    ('cenital_fila2', (X_IZQ + 3.34, Y_C + YS_F[1] + 1.30, 40), None, 50, (1280, 720), 7.4),
    ('cenital_fila3', (X_IZQ + 3.34, Y_C + YS_F[2] + 1.30, 40), None, 50, (1280, 720), 7.4),
]
# Qué muestra cada cámara, en una línea (lo usa `toma.py --lista`). Toda cámara nueva lleva la suya.
DESCRIPCION = {
    'pasillo_central': 'Pasillo entre las góndolas del centro y de la derecha, desde las columnas hacia el fondo',
    'pasillo_derecho': 'Pasillo de la pared ranurada, desde la fila 1 hacia el arco del fondo',
    'desde_fondo': 'Desde el fondo del salón hacia la calle',
    'hacia_la_calle': 'Pasillo izquierdo, desde la fila 1 hacia la entrada del 125',
    'entrada_129': 'Desde la entrada del 129 hacia el salón',
    'cuarto_125': 'Desde la banqueta hacia adentro por la entrada del 125',
    'fachada': 'Fachada completa desde la calle',
    'seguridad_frente': 'Esquina alta del frente derecho: todo el salón en picada, como cámara de seguridad',
    'seguridad_fondo': 'Esquina alta del fondo derecho, junto al arco: el salón hacia la calle, como cámara de seguridad',
    'caja': 'El mostrador de caja visto desde el salón',
    'foto_entrada_2026-10-23': 'La misma posición y lente que la foto real del 23/10/2026',
    'planta': 'Planta de todo el local, sin techo',
    'maqueta_frente': 'Maqueta sin techo vista desde la calle',
    'maqueta_lateral': 'Maqueta sin techo vista desde el costado derecho',
    'cenital_salon': 'El salón completo desde arriba, sin techo',
    'cenital_frente': 'Entradas, cuarto del 125 y frente del salón desde arriba, sin techo',
    'cenital_fila1': 'La fila 1 de góndolas desde arriba, sin techo',
    'cenital_fila2': 'La fila 2 de góndolas desde arriba, sin techo',
    'cenital_fila3': 'La fila 3 de góndolas desde arriba, sin techo',
}

# ---------- confianza ----------
# Muros, pisos y techos por franja de profundidad (y0, y1, nivel, nombre). Coincide con la tabla «Confianza por zona» del README.
ZONAS = [
    (-99.0, 0.0, 'media', 'calle y fachada'),                         # foto de fachada, ±0.15 m
    (0.0, Y_C - 0.20, 'baja', 'frente del local, antes de las columnas'),  # cuarto del 125, acceso del 129, escalón y rampa
    (Y_C - 0.20, FONDO_Y + MURO, 'alta', 'salón'),                      # cinta y foto
    (FONDO_Y + MURO, 99.0, 'baja', 'trastienda'),
]


def confianza(fuente):
    """'medido', 'plano' o 'estimado' según el texto de `fuente` de un mueble o una columna."""
    if 'EST' in fuente or 'por confirmar' in fuente: return 'estimado'     # la posición manda: una pieza medida en un lugar supuesto es «estimado»
    if 'PLANO' in fuente: return 'plano'
    if fuente.startswith(('FOTO', 'CINTA')): return 'medido'
    return 'plano'


def zona(y):
    """(nivel, nombre) de la franja de profundidad en la que cae y."""
    for y0, y1, nivel, nombre in ZONAS:
        if y0 <= y < y1: return nivel, nombre
    return 'baja', 'fuera del local'
