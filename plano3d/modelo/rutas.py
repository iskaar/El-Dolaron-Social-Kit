"""Dónde vive cada cosa del plano 3D. Solo biblioteca estándar: lo usan Blender y los scripts normales.

El código está en el repo. Las salidas (.blend, .glb, renders) y el material real (fotos, videos, tomas) van en
una carpeta de datos FUERA del repo, porque el repo es público:

    PLANO3D_DATOS=/ruta/a/la/carpeta      (si no se define: ~/plano3d-soledad)
"""
import hashlib
import os

MODELO = os.path.dirname(os.path.abspath(__file__))
RAIZ = os.path.dirname(MODELO)                      # plano3d/
REPO = os.path.dirname(RAIZ)
TEXTURAS = os.path.join(MODELO, 'texturas')
CALIBRACION = os.path.join(RAIZ, 'calibracion')
PLANO_APP = os.path.join(REPO, 'app', 'public', 'plano.js')

DATOS = os.path.abspath(os.path.expanduser(os.environ.get('PLANO3D_DATOS') or os.path.join('~', 'plano3d-soledad')))
SALIDA = os.path.join(DATOS, 'salida')
RENDERS = os.path.join(SALIDA, 'renders')
REFERENCIAS = os.path.join(DATOS, 'referencias')    # fotos reales de la tienda, una o más por cámara
TOMAS = os.path.join(DATOS, 'tomas')                # una carpeta por toma armada
TRABAJO = os.path.join(DATOS, 'trabajo')
FOTO = os.path.join(TRABAJO, 'foto')                # calibración de la foto del 23/10/2026

NOMBRE = 'El-Dolaron-Soledad-plano3D-v1'
MEDIDAS = os.path.join(SALIDA, 'medidas.json')
VISTAS = os.path.join(SALIDA, 'vistas.json')

_HUELLA = ('layout.py', 'construir.py', 'camara_foto.json')


def huella():
    """Cambia cuando cambia algo que mueve la geometría o las cámaras: sirve para saber si un render quedó viejo."""
    h = hashlib.sha1()
    for n in _HUELLA:
        with open(os.path.join(MODELO, n), 'rb') as f:
            h.update(f.read().replace(b'\r\n', b'\n'))
    return h.hexdigest()[:12]
