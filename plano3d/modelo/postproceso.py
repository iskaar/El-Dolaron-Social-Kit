"""Limpia el ruido de los renders a color y arma la hoja de vistas. Uso: python3 plano3d/modelo/postproceso.py
(necesita opencv y numpy). Guarda cada render nuevo, sin limpiar, en <datos>/trabajo/renders_crudos/ y siempre
procesa a partir de esa copia."""
import os, sys, glob, shutil
import cv2, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import layout as L
import rutas

R = rutas.RENDERS; C = os.path.join(rutas.TRABAJO, 'renders_crudos'); os.makedirs(C, exist_ok=True)
GAMMA = 1.18   # oscurece un poco los medios tonos: los renders salen lavados

for f in sorted(glob.glob(os.path.join(R, '*_color.png'))):
    crudo = os.path.join(C, os.path.basename(f)); marca = crudo + '.hecho'
    if not os.path.exists(marca) or os.path.getmtime(f) > os.path.getmtime(marca) + 1:
        shutil.copy2(f, crudo)        # el archivo de salida es un render nuevo, todavía sin limpiar
    im = cv2.imread(crudo)
    im = cv2.fastNlMeansDenoisingColored(im, None, 5, 5, 5, 15)
    im = (255 * (im.astype(np.float32) / 255) ** GAMMA).clip(0, 255).astype(np.uint8)
    cv2.imwrite(f, im); open(marca, 'w').close(); os.utime(marca, None)
    print('limpio', os.path.basename(f))

# hoja de vistas: una columna por cámara; filas = color, arcilla, profundidad
cams = [c[0] for c in L.CAMARAS]
H = 520; filas = []
for modo in ('color', 'arcilla', 'profundidad'):
    fila = []
    for c in cams:
        p = os.path.join(R, '%s_%s.png' % (c, modo))
        if os.path.exists(p):
            im = cv2.imread(p); im = cv2.resize(im, (int(im.shape[1] * H / im.shape[0]), H), interpolation=cv2.INTER_AREA)
        else:
            im = np.full((H, int(H * 9 / 16), 3), 235, np.uint8)
        if modo == 'color':
            cv2.rectangle(im, (0, 0), (im.shape[1], 26), (107, 54, 22), -1)
            cv2.putText(im, c, (8, 19), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1, cv2.LINE_AA)
        fila.append(im); fila.append(np.full((H, 6, 3), 255, np.uint8))
    filas.append(np.hstack(fila[:-1])); filas.append(np.full((6, filas[0].shape[1], 3), 255, np.uint8))
cv2.imwrite(os.path.join(rutas.SALIDA, 'hoja-de-vistas.jpg'), np.vstack(filas[:-1]), [cv2.IMWRITE_JPEG_QUALITY, 88])
print('hoja-de-vistas.jpg')
