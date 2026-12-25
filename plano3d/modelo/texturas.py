"""Genera las texturas del modelo (imágenes pequeñas y repetibles). Ya están en modelo/texturas/; solo hace falta
correrlo si se cambia una. Uso: python3 plano3d/modelo/texturas.py (necesita numpy y Pillow)"""
import os, numpy as np
from PIL import Image, ImageDraw
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'texturas'); os.makedirs(D, exist_ok=True)
rng = np.random.default_rng(7)


def ruido(a, s):
    return np.clip(a + rng.normal(0, s, a.shape), 0, 255).astype(np.uint8)


def loseta(nombre, color, junta, n=256, g=5):
    a = np.zeros((n, n, 3), float) + color
    yy, xx = np.mgrid[0:n, 0:n]
    a *= (0.985 + 0.03 * ((xx + yy) / (2 * n)))[..., None]      # ligero degradado
    a[:g, :] = junta; a[:, :g] = junta
    Image.fromarray(ruido(a, 1.5)).save(os.path.join(D, nombre))


loseta('loseta30.png', (238, 238, 233), (176, 174, 168))
loseta('loseta33.png', (231, 229, 222), (170, 167, 160), g=4)

# duela cerámica 50 x 15 cm
a = np.zeros((154, 512, 3), float) + (146, 108, 76)
for k in range(60):
    y = rng.integers(0, 154); a[y:y + rng.integers(1, 3), :] *= rng.uniform(0.86, 1.08)
a[:, :4] = (84, 62, 46); a[:3, :] = (96, 72, 54)
Image.fromarray(ruido(a, 3)).save(os.path.join(D, 'duela.png'))
Image.open(os.path.join(D, 'duela.png')).rotate(90, expand=True).save(os.path.join(D, 'duela_y.png'))   # misma duela, tendida a lo largo

# panel ranurado: una ranura cada 7.62 cm
a = np.zeros((128, 32, 3), float) + (226, 226, 222)
a[:14, :] = (96, 96, 96); a[14:18, :] = (170, 170, 168)
Image.fromarray(ruido(a, 1)).save(os.path.join(D, 'ranurado.png'))
a = np.zeros((128, 32, 3), float) + (168, 170, 172)
a[:14, :] = (70, 70, 72); a[14:18, :] = (120, 120, 122)
Image.fromarray(ruido(a, 1)).save(os.path.join(D, 'ranurado_gris.png'))

# perfocel: agujero cada 2.54 cm
im = Image.new('RGB', (64, 64), (236, 236, 231)); d = ImageDraw.Draw(im); d.ellipse((23, 23, 41, 41), fill=(96, 96, 92))
im.save(os.path.join(D, 'perfocel.png'))

# banqueta: concreto con juntas cada metro
a = np.zeros((256, 256, 3), float) + (150, 148, 142); a[:3, :] = (110, 108, 104); a[:, :3] = (110, 108, 104)
Image.fromarray(ruido(a, 6)).save(os.path.join(D, 'banqueta.png'))

# ladrillo aparente: 2 hiladas, pieza de 24 x 6.5 cm con junta
a = np.zeros((128, 256, 3), float) + (196, 188, 176)
for r, off in ((0, 0), (1, 128)):
    for c in (-1, 0, 1):
        x0 = c * 256 + off + 6; y0 = r * 64 + 5
        col = np.array((150, 74, 52)) * rng.uniform(0.9, 1.1)
        a[y0:y0 + 54, max(0, x0):max(0, min(256, x0 + 244))] = col
Image.fromarray(ruido(a, 5)).save(os.path.join(D, 'ladrillo.png'))

# lámina de cortina metálica: duela de 6.7 cm
a = np.zeros((64, 16, 3), float) + (178, 180, 182); a[:8, :] = (120, 122, 124); a[8:14, :] = (205, 206, 208)
Image.fromarray(ruido(a, 1)).save(os.path.join(D, 'cortina.png'))
print(sorted(os.listdir(D)))
