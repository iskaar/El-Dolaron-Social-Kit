"""Conversión entre el marco de salón (xs desde P2, ys desde la línea C1-C2, z sobre el piso) y pixeles de la foto de entrada.
   px(xs,ys,z) -> (x,y) pixel;  en_plano_x(x,y,xs) -> (ys,z) del rayo al cortar el plano vertical xs=cte;
   en_plano_y(x,y,ys) -> (xs,z)."""
import json, numpy as np, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'modelo'))
import rutas
B = rutas.FOTO   # <datos>/trabajo/foto: la foto real y su calibración, fuera del repo
f=json.load(open(B+'/calib.json'))['f']; R=np.load(B+'/R.npy'); g=json.load(open(B+'/rejilla.json'))
W0,H0=3024,4032; LOSETA=0.306; I_P1=2.99; J_C=3.93; ANCHO=6.42
h=LOSETA/((g['X']['paso']+g['Y']['paso'])/2)
sx=h*g['X']['paso']; sy=h*g['Y']['paso']
ic=-g['X']['off']/g['X']['paso']; jc=-g['Y']['off']/g['Y']['paso']
K=np.array([[f,0,W0/2],[0,f,H0/2],[0,0,1.0]]); Ki=np.linalg.inv(K)
CAM_XS=ANCHO+(ic-I_P1)*LOSETA; CAM_YS=(jc-J_C)*LOSETA
def mundo(xs,ys,z):
    i=I_P1+(xs-ANCHO)/LOSETA; j=J_C+ys/LOSETA
    return np.array([(i-ic)*sx,(j-jc)*sy,z-h])
def px(xs,ys,z):
    c=R.T@mundo(xs,ys,z)
    if c[2]<=0: return None
    p=K@(c/c[2]); return float(p[0]),float(p[1])
def rayo(x,y): return R@(Ki@np.array([x,y,1.0]))
def salon(P):
    i=P[0]/sx+ic; j=P[1]/sy+jc
    return ANCHO+(i-I_P1)*LOSETA,(j-J_C)*LOSETA,P[2]+h
def en_plano_x(x,y,xs):
    r=rayo(x,y); X=mundo(xs,0,0)[0]; t=X/r[0]; return salon(t*r)
def en_plano_y(x,y,ys):
    r=rayo(x,y); Y=mundo(0,ys,0)[1]; t=Y/r[1]; return salon(t*r)
if __name__=='__main__':
    print('cámara xs %.2f ys %.2f h %.3f'%(CAM_XS,CAM_YS,h))
    print('ida y vuelta (831,2690):',px(*en_plano_x(831,2690,3.63)))
