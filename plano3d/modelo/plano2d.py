"""Plano 2D corregido, dibujado desde layout.py (la misma fuente que el modelo 3D).
Uso: python3 plano3d/modelo/plano2d.py  ->  <datos>/salida/El-Dolaron-Soledad-plano2D-corregido-v1.png y .pdf (necesita matplotlib)"""
import os, sys, math
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Polygon, Rectangle, Circle, FancyArrowPatch, Wedge
AQUI = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, AQUI)
import layout as L
import rutas
SAL = rutas.SALIDA; os.makedirs(SAL, exist_ok=True)
XI, XD, T, F = L.X_IZQ, L.x_der, L.MURO, L.FONDO_Y; FT = F + T + L.TRASTIENDA_FONDO
COL = {'medido': '#1b7f3b', 'plano': '#1f5fa8', 'estimado': '#d9730d'}
MURO = '#2b2b2b'


conf = L.confianza


fig, ax = plt.subplots(figsize=(10.5, 21)); ax.set_aspect('equal'); ax.axis('off')
ax.set_xlim(-3.6, 11.4); ax.set_ylim(-3.6, FT + 3.1)


def pol(pts, **k): ax.add_patch(Polygon(pts, closed=True, **k))
def muro(pts): pol(pts, fc=MURO, ec=MURO, lw=0.3, zorder=5)
def rect(x0, y0, x1, y1, **k): ax.add_patch(Rectangle((x0, y0), x1 - x0, y1 - y0, **k))
def txt(x, y, s, **k): ax.text(x, y, s, ha=k.pop('ha', 'center'), va=k.pop('va', 'center'), fontsize=k.pop('fs', 7), zorder=20, **k)


def cota(p0, p1, s, off=(0, 0), color='#444', fs=7, **k):
    ax.add_patch(FancyArrowPatch(p0, p1, arrowstyle='<|-|>', mutation_scale=7, lw=0.7, color=color, zorder=15, shrinkA=0, shrinkB=0))
    ax.text((p0[0] + p1[0]) / 2 + off[0], (p0[1] + p1[1]) / 2 + off[1], s, fontsize=fs, color=color, ha='center', va='center', zorder=21,
            bbox=dict(fc='white', ec='none', pad=0.6, alpha=0.9), **k)


# pisos
C, A = L.CUARTO, L.ACCESO
rect(C['x0'], 0, C['x1'], C['y1'], fc='#f3efe6', ec='none')
rect(C['x0'], C['y1'], C['x1'], L.Y_SALON0, fc='#e3ddd0', ec='#999', lw=0.4, hatch='|||')
pol([(A['x0'], 0), (XD(0), 0), (XD(A['y1']), A['y1']), (A['x0'], A['y1'])], fc='#f3efe6', ec='none')
pol([(A['x0'], A['y1']), (XD(A['y1']), A['y1']), (XD(L.Y_SALON0), L.Y_SALON0), (A['x0'], L.Y_SALON0)], fc='#e3ddd0', ec='#999', lw=0.4, hatch='///')
pol([(XI, L.Y_SALON0), (XD(L.Y_SALON0), L.Y_SALON0), (XD(L.FRANJA[0]), L.FRANJA[0]), (XI, L.FRANJA[0])], fc='#f6f3ec', ec='none')
pol([(XI, L.FRANJA[0]), (XD(L.FRANJA[0]), L.FRANJA[0]), (XD(L.FRANJA[1]), L.FRANJA[1]), (XI, L.FRANJA[1])], fc='#a67c52', ec='none', zorder=3)
_fl = L.FRANJA_LARGA; pol([(XI + _fl['xs0'], L.Y_C), (XI + _fl['xs1'], L.Y_C), (XI + _fl['xs1'], L.Y_C + _fl['ys1']), (XI + _fl['xs0'], L.Y_C + _fl['ys1'])], fc='#a67c5288', ec='none', zorder=3)
pol([(XI, L.Y_C), (XD(L.Y_C), L.Y_C), (XD(F), F), (XI, F)], fc='#fbfbf8', ec='none')
pol([(XI, F + T), (XD(F + T), F + T), (XD(FT), FT), (XI, FT)], fc='#f1e6ea', ec='none')
# rejilla de losetas del salón (cada 3 losetas, tenue)
k = 0
while L.REJ_Y0 + k * L.LOSETA < F:
    y = L.REJ_Y0 + k * L.LOSETA
    if y > L.Y_C and k % 3 == 0: ax.plot([XI, XD(y)], [y, y], color='#e6e6e0', lw=0.4, zorder=1)
    k += 1
# muros
v5, v9 = L.VANO_125, L.VANO_129
for x0, x1 in ((-T, v5['x0']), (v5['x1'], v9['x0']), (v9['x1'], XD(0) + T)): muro([(x0, -T), (x1, -T), (x1, 0), (x0, 0)])
muro([(-T, 0), (0, 0), (0, L.Y_SALON0 + T), (-T, L.Y_SALON0 + T)]); muro([(0, L.Y_SALON0), (XI, L.Y_SALON0), (XI, L.Y_SALON0 + T), (0, L.Y_SALON0 + T)])
muro([(L.MURO_MEDIO['x0'], 0), (L.MURO_MEDIO['x1'], 0), (L.MURO_MEDIO['x1'], L.Y_SALON0), (L.MURO_MEDIO['x0'], L.Y_SALON0)])
pp = L.PUERTA_PROBADOR; yd0, yd1 = L.Y_C + pp['ys0'], L.Y_C + pp['ys1']
muro([(XI - T, L.Y_SALON0), (XI, L.Y_SALON0), (XI, yd0), (XI - T, yd0)]); muro([(XI - T, yd1), (XI, yd1), (XI, FT + T), (XI - T, FT + T)])
muro([(XD(0), 0), (XD(0) + T, 0), (XD(FT + T) + T, FT + T), (XD(FT + T), FT + T)])
a0, a1 = XI + L.ARCO_FONDO['xs0'], XI + L.ARCO_FONDO['xs1']
muro([(XI, F), (a0, F), (a0, F + T), (XI, F + T)]); muro([(a1, F), (XD(F), F), (XD(F + T), F + T), (a1, F + T)])
pol([(XI, FT), (XD(FT), FT), (XD(FT + T), FT + T), (XI, FT + T)], fc='none', ec=COL['estimado'], lw=1, ls='--', zorder=5)
x0 = XI - T - pp['fondo']; pol([(x0, yd0 - 0.1), (XI - T, yd0 - 0.1), (XI - T, yd1 + 0.2), (x0, yd1 + 0.2)], fc='#f6f3ec', ec=COL['plano'], lw=1, ls='--')
ax.plot([XI - 0.05, XI - 0.05], [yd0, yd1], color='#3a8', lw=2, zorder=6)
ax.plot([C['x0'], C['x1']], [C['y1'], C['y1']], color=MURO, lw=0.8, ls=':', zorder=6)
# columnas
for n, xs0, xs1, ys0, ys1, fu in L.COLUMNAS:
    rect(XI + xs0, L.Y_C + ys0, XI + xs1, L.Y_C + ys1, fc='#111', ec='#111', zorder=8)
    txt(XI + xs1 + 0.22, L.Y_C + (ys0 + ys1) / 2, n, fs=7.5, weight='bold')
# luminarias
for ys in L.LUCES_YS:
    for xs in L.LUCES_XS:
        if L.Y_C + ys > L.Y_SALON0 + 0.3 or xs > 1.5: ax.add_patch(Circle((XI + xs, L.Y_C + ys), L.LUZ_D / 2, fc='#ffe9a8', ec='#c9a227', lw=0.4, zorder=4))
# muebles
NOM = {'gondola': 'Góndola', 'botadero': 'Botadero', 'caja': 'Caja', 'rack_ropa': 'Rack', 'riel_ropa': 'Ropa en pared', 'vitrina_mural': 'Vitrina',
       'exhibidor_bajo': '', 'estante_negro': 'Estante'}
for d in L.MUEBLES:
    c = COL[conf(d['fuente'])]; est = conf(d['fuente']) != 'medido'
    rect(d['x0'], d['y0'], d['x1'], d['y1'], fc=c + '22', ec=c, lw=1.1, ls='--' if est else '-', zorder=9)
    if d['tipo'] == 'gondola' and d.get('cab'):
        rect(d['x0'], d['y0'] - 0.30, d['x1'], d['y0'], fc=c + '11', ec=c, lw=0.6, ls=':', zorder=9)
    et = d['id'] if d['tipo'] in ('gondola', 'botadero') else (d['id'].replace('-', ' '))
    vert = (d['y1'] - d['y0']) > 1.6 * (d['x1'] - d['x0'])
    txt((d['x0'] + d['x1']) / 2, (d['y0'] + d['y1']) / 2, et, fs=6.5, color=c, rotation=90 if vert else 0, weight='bold')
# pared derecha: panel, cubos, vitrina
def fr(ya, yb, d0, d1, **k): pol([(XD(ya) - d1, ya), (XD(ya) - d0, ya), (XD(yb) - d0, yb), (XD(yb) - d1, yb)], **k)
P = L.PANEL_DER; fr(P['y0'], P['y1'], 0, 0.06, fc=COL['medido'], ec='none', zorder=9)
Cb = L.CUBOS; fr(Cb['y0'], Cb['y1'], 0.02, Cb['fondo'], fc=COL['medido'] + '33', ec=COL['medido'], lw=1, zorder=10)
V = L.VITRINA_ACCESO; fr(V['y0'], V['y1'], 0, V['fondo'], fc=COL['plano'] + '33', ec=COL['plano'], lw=1, ls='--', zorder=10)
txt(XD(Cb['y0']) + 0.5, (Cb['y0'] + Cb['y1']) / 2, 'cubos\n1.85 × 0.37', fs=6, color=COL['medido'], ha='left')
txt(XD(13) + 0.5, 13.5, 'panel ranurado 3"\nde 0.72 a 2.39 m\nsobre zócalo blanco', fs=6, color=COL['medido'], ha='left')
txt(XD(1.3) + 0.5, 1.35, 'vitrina\nmural', fs=6, color=COL['plano'], ha='left')
# cámara de la foto calibrada
cf = L.CAM_FOTO; cx, cy = XI + cf['xs'], L.Y_C + cf['ys']
ax.add_patch(Wedge((cx, cy), 1.5, 90 + 8.1 - 42.8, 90 + 8.1 + 42.8, fc='#7a3fc1', alpha=0.12, zorder=11)); ax.plot(cx, cy, 'o', ms=4, color='#7a3fc1', zorder=12)
txt(cx + 0.12, cy - 0.3, 'foto 23/10\n(h 1.65)', fs=5.5, color='#7a3fc1', ha='left')
# rótulos de zona
txt(-2.25, 2.3, 'CUARTO DE ENTRADA\n(ex-óptica, núm. 125)\n4.64 × 3.21 · plafón ≈2.90\n(cinta: alto 4.47)\npiso +0.15', fs=6.2, color='#555')
txt((A['x0'] + XD(1.2)) / 2, 1.25, 'ACCESO\nnúm. 129\npiso +0.20', fs=6.2, color='#555')
txt((A['x0'] + XD(3.2)) / 2, 3.22, 'RAMPA 1.31\n(≈12°)', fs=6, color='#555')
txt(2.3, 3.55, 'ESCALÓN (2 peraltes)', fs=6, color='#555')
txt(XI + 2.3, L.Y_C - 0.5, 'ZONA FRONTAL · piso +0.48 · loseta de 33', fs=6, color='#555')
txt(XI + 4.11, L.Y_C + 4.6, 'SALÓN · loseta de 30.6 · alto 2.57', fs=6.5, color='#555', rotation=0)
txt((XI + XD(FT)) / 2, F + T + 1.6, 'TRASTIENDA (sin medir)', fs=7, color=COL['estimado'])
txt(x0 + 0.6, (yd0 + yd1) / 2, 'probador\npuerta 1.045', fs=6, color=COL['plano'], rotation=90)
txt((a0 + a1) / 2, F + 0.1, 'arco 1.02', fs=6, color='white', weight='bold')
txt((v5['x0'] + v5['x1']) / 2, -0.55, '125 · entrada 2.03', fs=7, weight='bold'); txt(6.0, -0.55, '129 · 1.66', fs=7, weight='bold')
# cotas
cota((0, -1.25), (L.FACHADA_ANCHO, -1.25), 'fachada 6.86 (cinta ≈6.90) · alto 5.30')
cota((0, -0.9), (4.64, -0.9), '4.64'); cota((4.64, -0.9), (5.16, -0.9), '0.52', fs=6); cota((5.16, -0.9), (6.86, -0.9), '1.70')
cota((XI, L.Y_C + 0.55), (XD(L.Y_C + 0.55), L.Y_C + 0.55), 'ancho 6.42')
cota((XI, F - 1.05), (XD(F - 1.05), F - 1.05), 'ancho 6.83')
xr = XD(F) + 2.75
cota((xr, 0), (xr, F), 'cortina → muro del fondo: %.2f (la cinta dice 20.51: por confirmar)' % F, rotation=90, off=(0.22, 0), color=COL['estimado'])
cota((xr - 0.7, L.Y_C), (xr - 0.7, F), 'línea de columnas → fondo: 13.10 (cinta) · 13.07–13.17 por columnas', rotation=90, off=(0.22, 0))
cota((xr - 0.7, 0), (xr - 0.7, 2.57), '2.57', rotation=90, off=(0.2, 0)); cota((xr - 0.7, 2.57), (xr - 0.7, 3.88), '1.31', rotation=90, off=(0.2, 0))
cota((xr - 0.7, 3.88), (xr - 0.7, L.Y_C), '%.2f (clip, ±0.6)' % (L.Y_C - 3.88), rotation=90, off=(0.2, 0), color=COL['estimado'])
cota((-0.75, 0), (-0.75, 3.21), '3.21', rotation=90, off=(-0.2, 0))
c3 = L.COLUMNAS[2]; c4 = L.COLUMNAS[3]
cota((XI, L.Y_C + c3[3] + 0.22), (XI + c3[1], L.Y_C + c3[3] + 0.22), '2.08', fs=6); cota((XI + c3[2], L.Y_C + c3[4] + 0.15), (XD(L.Y_C + c3[4]), L.Y_C + c3[4] + 0.15), '4.01', fs=6)
cota((XI + c4[2], L.Y_C + c4[4] + 0.15), (XD(L.Y_C + c4[4]), L.Y_C + c4[4] + 0.15), '4.13', fs=6)
cota((XI + L.COLUMNAS[0][2], L.Y_C - 0.45), (XD(L.Y_C - 0.45), L.Y_C - 0.45), '2.67', fs=6)
# orientación y leyenda
nx, ny = 0.978, -0.208; ox, oy = -2.9, FT + 1.0
ax.add_patch(FancyArrowPatch((ox, oy), (ox + nx * 1.1, oy + ny * 1.1), arrowstyle='-|>', mutation_scale=14, lw=1.4, color='#111')); txt(ox + nx * 1.35, oy + ny * 1.35, 'N', fs=10, weight='bold')
txt(-2.0, -2.2, '← Coppel\n(sur)', fs=8, color='#333'); txt(8.6, -2.2, 'taquería / farmacia →\n(norte)', fs=7, color='#333')
txt(3.4, -2.9, 'JARDÍN HIDALGO (plaza) · la fachada mira al este-noreste', fs=8, color='#333')
ax.plot([7.9, 9.9], [-3.25, -3.25], color='#111', lw=3); txt(8.9, -3.05, '2 m', fs=7)
hy = FT + 2.85
ax.text(-3.3, hy, 'El Dolarón Soledad — plano corregido v1', fontsize=13, weight='bold', va='top')
ax.text(-3.3, hy - 0.5, 'Jardín Hidalgo 125–129 · 25/12/2026 · metros · origen: esquina izquierda de la fachada', fontsize=7.5, va='top', color='#444')
ly = hy - 1.0
for i, (k, s) in enumerate((('medido', 'medido: cinta del 23–24/09, foto calibrada del 23/10 o foto de fachada'), ('plano', 'tomado del plano 2D o visto en video, sin medir'), ('estimado', 'estimado: confirmar con el recorrido en video'))):
    rect(3.9, ly - i * 0.36 - 0.12, 4.3, ly - i * 0.36 + 0.1, fc=COL[k] + '22', ec=COL[k], lw=1.1, ls='-' if k == 'medido' else '--', zorder=30)
    ax.text(4.45, ly - i * 0.36, s, fontsize=7, va='center', color=COL[k])
for e in ('png', 'pdf'): fig.savefig(os.path.join(SAL, 'El-Dolaron-Soledad-plano2D-corregido-v1.' + e), dpi=140, bbox_inches='tight', facecolor='white')
print('ok')
