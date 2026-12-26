"""px (full-res) -> coordenadas de piso en losetas. Uso: medir.py x,y x,y ..."""
import sys, json, numpy as np
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'modelo'))
import rutas
out = rutas.FOTO   # <datos>/trabajo/foto: la foto real y su calibración, fuera del repo
f=json.load(open(out+'/calib.json'))['f']; R=np.load(out+'/R.npy'); g=json.load(open(out+'/rejilla.json'))
W0,H0=3024,4032
Ki=np.linalg.inv(np.array([[f,0,W0/2],[0,f,H0/2],[0,0,1.0]]))
def piso(x,y):
    r=R@(Ki@np.array([x,y,1.0])); xy=r[:2]/(-r[2])
    return np.array([(xy[0]-g['X']['off'])/g['X']['paso'], (xy[1]-g['Y']['off'])/g['Y']['paso']])
if __name__=='__main__':
    pts=[piso(*map(float,a.split(','))) for a in sys.argv[1:]]
    for a,p in zip(sys.argv[1:],pts): print(a,'-> losetas', p.round(2))
    for i in range(len(pts)-1): print('dist',i,i+1,'=',np.linalg.norm(pts[i+1]-pts[i]).round(2),'losetas')
