"""Rectifica el piso de la foto a vista cenital (unidades = altura de cámara h) y mide el paso de loseta."""
import sys, json, numpy as np, cv2
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'modelo'))
import rutas
out = rutas.FOTO   # <datos>/trabajo/foto: la foto real y su calibración, fuera del repo
img = cv2.imread(out+'/foto_full.jpg'); H0, W0 = img.shape[:2]
vp = json.load(open(out+'/vp.json'))
f = float(sys.argv[1]) if len(sys.argv) > 1 else vp['f_exif']
K = np.array([[f, 0, W0/2], [0, f, H0/2], [0, 0, 1.0]]); Ki = np.linalg.inv(K)
P = [np.array(p) for p in vp['vps_fullres']]
d = [Ki @ np.r_[p, 1] for p in P]; d = [v/np.linalg.norm(v) for v in d]
# d[0]: dirección transversal (VP muy a la izquierda), d[1]: fondo (delante), d[2]: vertical (abajo en imagen)
Y = d[1] if d[1][2] > 0 else -d[1]          # hacia delante
Zdown = d[2] if d[2][1] > 0 else -d[2]      # hacia abajo
Z = -Zdown
# ortonormalizar dando prioridad a Y y Z (los más fiables: profundidad y vertical)
Z = Z - (Z@Y)*Y; Z /= np.linalg.norm(Z)
X = np.cross(Y, Z)
print('ángulo entre X estimado y VP0:', np.degrees(np.arccos(abs(X@d[0]))).round(2), 'grados')
R = np.stack([X, Y, Z])    # mundo = R @ cam
pitch = np.degrees(np.arcsin(-(R @ np.array([0, 0, 1.0]))[2]))
print('cabeceo de la cámara (hacia abajo +):', pitch.round(2), 'grados; rumbo respecto a la cuadrícula:', np.degrees(np.arctan2((R@np.array([0,0,1.0]))[0], (R@np.array([0,0,1.0]))[1])).round(2))
np.save(out+'/R.npy', R); json.dump({'f': f}, open(out+'/calib.json', 'w'))
# mapa cenital: X en [-3.2, 2.2] h, Y en [0.4, 9] h
ppu = 400
x0, x1, y0, y1 = -3.2, 2.2, 0.4, 9.0
Wm, Hm = int((x1-x0)*ppu), int((y1-y0)*ppu)
gx, gy = np.meshgrid(np.linspace(x0, x1, Wm), np.linspace(y1, y0, Hm))
pts = np.stack([gx, gy, -np.ones_like(gx)], -1) @ R        # a cámara: cam = R^T mundo
uv = pts @ K.T
u = (uv[..., 0]/uv[..., 2]).astype(np.float32); v = (uv[..., 1]/uv[..., 2]).astype(np.float32)
top = cv2.remap(img, u, v, cv2.INTER_LINEAR, borderValue=(40, 40, 40))
cv2.imwrite(out+'/piso_cenital.jpg', top, [cv2.IMWRITE_JPEG_QUALITY, 88])
small = cv2.resize(top, None, fx=0.35, fy=0.35, interpolation=cv2.INTER_AREA)
cv2.imwrite(out+'/piso_cenital_chico.jpg', small, [cv2.IMWRITE_JPEG_QUALITY, 80])
print('cenital', top.shape, 'px por h =', ppu)
