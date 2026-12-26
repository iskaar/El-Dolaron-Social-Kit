"""Altura (m sobre piso) de un pixel que está sobre la vertical de un punto de piso conocido.
Uso: altura.py xbase,ybase xtop,ytop [...]   (pares base/tope en px full-res)"""
import sys, json, numpy as np
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'modelo'))
import rutas
out = rutas.FOTO   # <datos>/trabajo/foto: la foto real y su calibración, fuera del repo
f=json.load(open(out+'/calib.json'))['f']; R=np.load(out+'/R.npy'); g=json.load(open(out+'/rejilla.json'))
W0,H0=3024,4032; LOSETA=0.306
h=LOSETA/((g['X']['paso']+g['Y']['paso'])/2)
Ki=np.linalg.inv(np.array([[f,0,W0/2],[0,f,H0/2],[0,0,1.0]]))
ray=lambda x,y: R@(Ki@np.array([x,y,1.0]))
a=sys.argv[1:]
for k in range(0,len(a),2):
    xb,yb=map(float,a[k].split(',')); xt,yt=map(float,a[k+1].split(','))
    rb=ray(xb,yb); pb=rb/(-rb[2])*h          # punto de piso (m, cámara en origen, z=-h)
    rt=ray(xt,yt)
    # punto sobre el rayo superior más cercano a la vertical por pb: igualar distancia horizontal
    t=np.dot(pb[:2],rt[:2])/np.dot(rt[:2],rt[:2])
    z=h+t*rt[2]
    print(a[k],a[k+1],'-> altura %.2f m (dist horiz %.2f m)'%(z,np.linalg.norm(pb[:2])))
