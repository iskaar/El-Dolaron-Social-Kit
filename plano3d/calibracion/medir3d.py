"""px (full-res) -> coordenadas en losetas sobre un plano horizontal a altura z (m sobre el piso).
Uso: medir3d.py z x,y x,y ...   (z=0 piso, z=2.57 techo)"""
import sys, json, numpy as np
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'modelo'))
import rutas
out = rutas.FOTO   # <datos>/trabajo/foto: la foto real y su calibración, fuera del repo
f=json.load(open(out+'/calib.json'))['f']; R=np.load(out+'/R.npy'); g=json.load(open(out+'/rejilla.json'))
W0,H0=3024,4032; LOSETA=0.306
h_cam=LOSETA/((g['X']['paso']+g['Y']['paso'])/2)
Ki=np.linalg.inv(np.array([[f,0,W0/2],[0,f,H0/2],[0,0,1.0]]))
def plano(x,y,z=0.0):
    r=R@(Ki@np.array([x,y,1.0])); dz=z-h_cam
    xy=r[:2]/r[2]*dz          # en metros
    xy_h=xy/h_cam             # en unidades h
    return np.array([(xy_h[0]-g['X']['off'])/g['X']['paso'], (xy_h[1]-g['Y']['off'])/g['Y']['paso']])
if __name__=='__main__':
    z=float(sys.argv[1]); print('h_cam =',round(h_cam,3),'m')
    pts=[plano(*map(float,a.split(',')),z) for a in sys.argv[2:]]
    for a,p in zip(sys.argv[2:],pts): print(a,'-> losetas', p.round(2), ' m:', (p*LOSETA).round(2))
    for i in range(len(pts)-1): print('dist',i,i+1,'=',(np.linalg.norm(pts[i+1]-pts[i])*LOSETA).round(3),'m')
