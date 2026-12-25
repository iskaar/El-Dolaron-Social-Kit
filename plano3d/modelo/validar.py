"""Valida el modelo contra la foto real del 23/10/2026.
1) Proyecta la geometría de layout.py (alámbrico) sobre la foto con la cámara calibrada.
2) Compara el render de Blender desde esa misma cámara.
Uso: python3 plano3d/modelo/validar.py   (necesita opencv y numpy, y la foto y su calibración en <datos>/trabajo/foto/)"""
import os, sys, cv2, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import layout as L
import rutas
sys.path.insert(0, rutas.CALIBRACION)
from proyecta import px
ESC = 0.5
foto = cv2.imread(os.path.join(rutas.FOTO, 'foto_full.jpg')); H0, W0 = foto.shape[:2]
out = os.path.join(rutas.SALIDA, 'validacion') + os.sep; os.makedirs(out, exist_ok=True)


def P(x, y, z):
    """global -> pixel (a escala ESC)"""
    p = px(x - L.X_IZQ, y - L.Y_C, z - L.Z_SALON)
    return None if p is None else (p[0] * ESC, p[1] * ESC)


def linea(im, a, b, col, g=1, n=24):
    pts = [P(*(np.array(a) + (np.array(b) - np.array(a)) * t)) for t in np.linspace(0, 1, n)]
    for p, q in zip(pts[:-1], pts[1:]):
        if p is None or q is None: continue
        if max(abs(p[0]), abs(p[1]), abs(q[0]), abs(q[1])) > 20000: continue
        cv2.line(im, (int(p[0]), int(p[1])), (int(q[0]), int(q[1])), col, g, cv2.LINE_AA)


def caja(im, x0, y0, z0, x1, y1, z1, col, g=1):
    for a, b in (((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0))):
        linea(im, (*a, z0), (*b, z0), col, g); linea(im, (*a, z1), (*b, z1), col, g)
    for a in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)): linea(im, (*a, z0), (*a, z1), col, g)


def alambrico(im):
    ZS, ZT, XI, XD, YC = L.Z_SALON, L.Z_TECHO, L.X_IZQ, L.x_der, L.Y_C
    AZ, VE, RO, AM, MG = (255, 140, 0), (60, 200, 60), (40, 40, 255), (0, 215, 255), (255, 0, 255)
    k = 0                                                     # rejilla de losetas (cada loseta, hasta 9 m)
    while L.REJ_Y0 + k * L.LOSETA < YC + 9:
        y = L.REJ_Y0 + k * L.LOSETA
        if y > YC + 0.05: linea(im, (XI + 2.6, y, ZS), (XD(y), y, ZS), AZ, 1, 6)
        k += 1
    k = 0
    while L.REJ_X0 + k * L.LOSETA < XD(YC) + 0.4:
        x = L.REJ_X0 + k * L.LOSETA
        if x > XI + 2.6: linea(im, (x, YC + 0.02, ZS), (x, min(YC + 9, YC + (x - XD(YC)) / L.PEND_DER if x > XD(YC) else YC + 9), ZS), AZ, 1, 40)
        k -= 1 if False else -1
    for y in L.FRANJA: linea(im, (XI + 3.7, y, ZS), (XD(y), y, ZS), AM, 2)
    for xs in (L.FRANJA_LARGA['xs0'], L.FRANJA_LARGA['xs1']): linea(im, (XI + xs, L.Y_C + 1.0, ZS), (XI + xs, L.Y_C + 1.6, ZS), AM, 2)
    for n, xs0, xs1, ys0, ys1, _ in L.COLUMNAS: caja(im, XI + xs0, YC + ys0, ZS, XI + xs1, YC + ys1, ZT, RO, 2)
    for d in L.MUEBLES:
        z = ZS if d.get('nivel', 'salon') == 'salon' else L.Z_CUARTO
        if d['tipo'] == 'riel_ropa': continue
        caja(im, d['x0'], d['y0'], z, d['x1'], d['y1'], z + d['alto'], VE, 2)
        if d.get('cab'): caja(im, d['x0'], d['y0'] - 0.30, z + d['cab'][0], d['x1'], d['y0'], z + d['cab'][-1], VE, 1)
    Pn = L.PANEL_DER
    for z in (ZS, ZS + Pn['z0'], ZS + Pn['z1'], ZT): linea(im, (XD(YC - 1.2), YC - 1.2, z), (XD(L.FONDO_Y), L.FONDO_Y, z), MG, 2, 60)
    kk = 0
    while Pn['z0'] + kk * L.RANURA < Pn['z1']:
        if kk % 2 == 0: linea(im, (XD(YC - 1.0), YC - 1.0, ZS + Pn['z0'] + kk * L.RANURA), (XD(YC + 4), YC + 4, ZS + Pn['z0'] + kk * L.RANURA), MG, 1, 30)
        kk += 1
    Cb = L.CUBOS
    for y in (Cb['y0'], Cb['y1']):
        for z in (ZS, ZS + Cb['alto']): linea(im, (XD(y), y, z), (XD(y) - Cb['fondo'], y, z), AM, 2)
    for z in (ZS, ZS + Cb['alto']): linea(im, (XD(Cb['y0']) - Cb['fondo'], Cb['y0'], z), (XD(Cb['y1']) - Cb['fondo'], Cb['y1'], z), AM, 2)
    for y in (Cb['y0'], Cb['y1']): linea(im, (XD(y) - Cb['fondo'], y, ZS), (XD(y) - Cb['fondo'], y, ZS + Cb['alto']), AM, 2)
    for ys in L.LUCES_YS:
        for xs in L.LUCES_XS:
            c = [P(XI + xs + L.LUZ_D / 2 * np.cos(t), YC + ys + L.LUZ_D / 2 * np.sin(t), ZT) for t in np.linspace(0, 6.3, 20)]
            if all(q is not None for q in c): cv2.polylines(im, [np.array(c, np.int32)], True, AM, 2, cv2.LINE_AA)
    a0, a1 = XI + L.ARCO_FONDO['xs0'], XI + L.ARCO_FONDO['xs1']
    caja(im, a0, L.FONDO_Y, ZS, a1, L.FONDO_Y, ZS + L.ARCO_FONDO['alto'], RO, 2)
    linea(im, (XI, L.FONDO_Y, ZT), (XD(L.FONDO_Y), L.FONDO_Y, ZT), MG, 2); linea(im, (XI, L.FONDO_Y, ZS), (XD(L.FONDO_Y), L.FONDO_Y, ZS), MG, 2)
    return im


f = cv2.resize(foto, None, fx=ESC, fy=ESC, interpolation=cv2.INTER_AREA)
al = alambrico(f.copy())
cv2.imwrite(out + 'foto-con-modelo-alambrico.jpg', al, [cv2.IMWRITE_JPEG_QUALITY, 86])
R = os.path.join(rutas.RENDERS, 'foto_entrada_2026-10-23_')
if os.path.exists(R + 'color.png'):
    col = cv2.imread(R + 'color.png'); h, w = col.shape[:2]
    col = cv2.fastNlMeansDenoisingColored(col, None, 7, 7, 5, 15)
    fr = cv2.resize(foto, (w, h), interpolation=cv2.INTER_AREA); ESC = w / W0; ar = alambrico(col.copy())
    def rot(im, s):
        im = im.copy(); cv2.rectangle(im, (0, 0), (w, 30), (255, 255, 255), -1); cv2.putText(im, s, (8, 21), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (20, 20, 20), 1, cv2.LINE_AA); return im
    cv2.imwrite(out + 'foto-vs-modelo.jpg', np.hstack([rot(fr, 'Foto real 23/10/2026'), rot(col, 'Modelo 3D, misma camara'), rot(ar, 'Modelo 3D + alambrico de medidas')]), [cv2.IMWRITE_JPEG_QUALITY, 88])
print('ok')
