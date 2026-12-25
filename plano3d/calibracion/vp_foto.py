"""Puntos de fuga de la foto de entrada -> rotación de cámara y verificación de focal.
Uso: python vp_foto.py <imagen> <salida_dir>"""
import sys, json, numpy as np, cv2
from PIL import Image, ImageOps
src, out = sys.argv[1], sys.argv[2]
im = ImageOps.exif_transpose(Image.open(src)).convert('RGB')
W0, H0 = im.size
S = 0.5
img = cv2.cvtColor(np.array(im), cv2.COLOR_RGB2BGR)
img = cv2.resize(img, None, fx=S, fy=S, interpolation=cv2.INTER_AREA)
H, W = img.shape[:2]
gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
lsd = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
segs = lsd.detect(gray)[0].reshape(-1, 4)
L = np.hypot(segs[:, 2]-segs[:, 0], segs[:, 3]-segs[:, 1])
segs = segs[L > 40]; L = L[L > 40]
print('segmentos', len(segs))
# rectas homogéneas
p1 = np.c_[segs[:, :2], np.ones(len(segs))]; p2 = np.c_[segs[:, 2:], np.ones(len(segs))]
lines = np.cross(p1, p2); lines /= np.linalg.norm(lines[:, :2], axis=1, keepdims=True)
mid = (p1+p2)/2
def dist_ang(vp, idx=None):
    """ángulo entre el segmento y la dirección de su punto medio al vp"""
    m = mid if idx is None else mid[idx]; s = segs if idx is None else segs[idx]
    d = s[:, 2:]-s[:, :2]; d /= np.linalg.norm(d, axis=1, keepdims=True)
    if abs(vp[2]) < 1e-9: v = np.tile(vp[:2], (len(m), 1))
    else: v = vp[:2]/vp[2]-m[:, :2]
    v = v/np.linalg.norm(v, axis=1, keepdims=True)
    c = np.abs((d*v).sum(1)).clip(0, 1)
    return np.degrees(np.arccos(c))
rng = np.random.default_rng(0)
def ransac(mask, iters=4000, thr=1.5):
    idx = np.flatnonzero(mask); best = (0, None, None)
    w = L[idx]/L[idx].sum()
    for _ in range(iters):
        a, b = rng.choice(idx, 2, replace=False, p=w)
        vp = np.cross(lines[a], lines[b])
        if np.linalg.norm(vp) < 1e-9: continue
        vp = vp/np.linalg.norm(vp)
        ang = dist_ang(vp, idx)
        inl = ang < thr
        score = L[idx][inl].sum()
        if score > best[0]: best = (score, vp, idx[inl])
    # refinar por mínimos cuadrados (SVD ponderado)
    _, vp, inl = best
    for _ in range(3):
        A = lines[inl]*L[inl][:, None]
        vp = np.linalg.svd(A)[2][-1]
        ang = dist_ang(vp); inl = np.flatnonzero((ang < thr) & mask)
    return vp, inl
mask = np.ones(len(segs), bool)
vps = []
for k in range(3):
    vp, inl = ransac(mask)
    vps.append((vp, inl)); mask[inl] = False
    v = vp[:2]/vp[2] if abs(vp[2]) > 1e-9 else vp[:2]*1e9
    print('VP', k, 'px(full-res)=', (v/S).round(1), 'inliers', len(inl), 'long', round(L[inl].sum()))
vis = img.copy(); cols = [(0, 0, 255), (0, 200, 0), (255, 0, 0)]
for k, (vp, inl) in enumerate(vps):
    for i in inl:
        x1, y1, x2, y2 = segs[i].astype(int); cv2.line(vis, (x1, y1), (x2, y2), cols[k], 2)
cv2.imwrite(out+'/vp_segmentos.jpg', vis, [cv2.IMWRITE_JPEG_QUALITY, 80])
# focal a partir de pares ortogonales (pp en el centro)
c = np.array([W/2, H/2])
P = [vp[:2]/vp[2] for vp, _ in vps]
for i in range(3):
    for j in range(i+1, 3):
        f2 = -np.dot(P[i]-c, P[j]-c)
        print('f de VP', i, j, '=', (np.sqrt(f2)/S).round(1) if f2 > 0 else 'n/a', 'px full-res')
f_exif = 14/43.2666*np.hypot(W0, H0)
print('f EXIF (14mm eq) =', round(f_exif, 1), 'px full-res; imagen', W0, H0)
json.dump({'S': S, 'W0': W0, 'H0': H0, 'vps_fullres': [(p/S).tolist() for p in P], 'f_exif': f_exif}, open(out+'/vp.json', 'w'), indent=1)
