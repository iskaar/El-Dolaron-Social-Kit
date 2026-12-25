"""Ajusta la rejilla de losetas en el plano del piso (unidades h) a partir de segmentos LSD."""
import json, numpy as np, cv2
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'modelo'))
import rutas
out = rutas.FOTO   # <datos>/trabajo/foto: la foto real y su calibración, fuera del repo
img = cv2.imread(out+'/foto_full.jpg'); H0, W0 = img.shape[:2]
f = json.load(open(out+'/calib.json'))['f']; R = np.load(out+'/R.npy')
K = np.array([[f, 0, W0/2], [0, f, H0/2], [0, 0, 1.0]]); Ki = np.linalg.inv(K)
gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
segs = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD).detect(gray)[0].reshape(-1, 4)
def piso(uv):
    r = (R @ (Ki @ np.c_[uv, np.ones(len(uv))].T)).T
    ok = r[:, 2] < -1e-3
    xy = r[:, :2]/(-r[:, 2:3])
    return xy, ok
a, oka = piso(segs[:, :2]); b, okb = piso(segs[:, 2:])
d = b-a; L = np.linalg.norm(d, axis=1); ang = np.degrees(np.arctan2(d[:, 1], d[:, 0])) % 180
mid = (a+b)/2
def en_piso(m):
    x, y = m[:, 0], m[:, 1]
    pasillo = (x > 0.05) & (x < 0.78) & (y > 0.8) & (y < 6.5)
    frente = (x > -1.7) & (x < 0.6) & (y > 0.72) & (y < 1.55)
    return pasillo | frente
ok = oka & okb & en_piso(mid) & (L > 0.12)
selY = ok & (np.abs(ang-90) < 2.5)     # juntas a lo largo de Y -> posición X
selX = ok & ((ang < 2.5) | (ang > 177.5))   # juntas a lo largo de X -> posición Y
def lattice(vals, w, pmin=0.15, pmax=0.40):
    best = None
    for p in np.arange(pmin, pmax, 0.0005):
        ph = (vals % p)/p*2*np.pi
        c = (w*np.exp(1j*ph)).sum()/w.sum()
        sc = abs(c)
        if best is None or sc > best[0]: best = (sc, p, (np.angle(c) % (2*np.pi))/(2*np.pi)*p)
    return best
res = {}
for name, sel, col in [('X', selY, 0), ('Y', selX, 1)]:
    vals = mid[sel][:, col]; w = L[sel]
    sc, p, off = lattice(vals, w)
    # top-3 alternativos para ver armónicos
    alts = sorted([(abs((w*np.exp(2j*np.pi*vals/pp)).sum()/w.sum()), pp) for pp in np.arange(0.15, 0.40, 0.0005)], reverse=True)[:1]
    print(name, 'n', sel.sum(), 'paso', round(p, 4), 'h; coherencia', round(sc, 3), 'offset', round(off, 4))
    res[name] = {'paso': p, 'off': off, 'coh': sc}
    print('   posiciones (ordenadas, en pasos):', np.sort(np.round((vals-off)/p, 2))[:60])
json.dump(res, open(out+'/rejilla.json', 'w'), indent=1)
