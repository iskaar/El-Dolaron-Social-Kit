"""Construye el modelo 3D de El Dolarón Soledad a partir de layout.py. Blender 4.0 o posterior, sin pantalla.

Uso:  blender -b --python plano3d/modelo/construir.py -- [--render=todo|nada|cam1,cam2] [--modos=arcilla,color]
          [--muestras=64] [--escala=100] [--exposicion=-0.3] [--glb=si|no]
Sale (en la carpeta de datos, ver rutas.py): salida/El-Dolaron-Soledad-plano3D-v1.blend y .glb, salida/medidas.json,
      salida/vistas.json (qué se ve desde cada cámara) y salida/renders/*.png
"""
import bpy, bmesh, sys, os, math, random, json
from mathutils import Vector, Matrix
from bpy_extras.object_utils import world_to_camera_view

AQUI = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, AQUI)
import layout as L
import rutas

TEX = rutas.TEXTURAS; SAL = rutas.SALIDA
RDIR = rutas.RENDERS; os.makedirs(RDIR, exist_ok=True)
NOMBRE = rutas.NOMBRE; HUELLA = rutas.huella()
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []


def arg(n, d=None):
    for a in ARGS:
        if a.startswith('--' + n + '='): return a.split('=', 1)[1]
    return d


random.seed(11)
bpy.ops.wm.read_factory_settings(use_empty=True)
esc = bpy.context.scene
XI, XD, T, ZS, ZT = L.X_IZQ, L.x_der, L.MURO, L.Z_SALON, L.Z_TECHO
F = L.FONDO_Y; FT = F + T + L.TRASTIENDA_FONDO


# ---------- materiales ----------
def lin(c): return ((c + 0.055) / 1.055) ** 2.4 if c > 0.04045 else c / 12.92
def hexa(h): h = h.lstrip('#'); return tuple(lin(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4))


MATS = {}


def mat(nombre, color, rug=0.6, metal=0.0, tex=None, esc_uv=None, off=(0, 0), emi=None, alfa=1.0):
    color = hexa(color) if isinstance(color, str) else color
    m = bpy.data.materials.new(nombre); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1); b.inputs['Roughness'].default_value = rug
    b.inputs['Metallic'].default_value = metal
    if tex:
        n = m.node_tree.nodes.new('ShaderNodeTexImage'); n.image = bpy.data.images.load(os.path.join(TEX, tex))
        m.node_tree.links.new(n.outputs['Color'], b.inputs['Base Color'])
    if emi:
        b.inputs['Emission Color'].default_value = (*hexa(emi[0]), 1); b.inputs['Emission Strength'].default_value = emi[1]
    if alfa < 1:
        b.inputs['Alpha'].default_value = alfa; m.blend_method = 'BLEND'; m.shadow_method = 'NONE'
    m.diffuse_color = (*color, alfa)
    MATS[nombre] = (m, esc_uv, off); return m


mat('muro', '#F3F1EA', 0.9); mat('muro_ext', '#EDE8DC', 0.9); mat('techo', '#F6F6F2', 0.9, emi=('#FFFFFF', 0.22)); mat('columna', '#F5F4EF', 0.8)
mat('piso30', '#EEEEE9', 0.22, tex='loseta30.png', esc_uv=(L.LOSETA, L.LOSETA), off=(L.REJ_X0, L.REJ_Y0))
mat('piso33', '#E7E5DE', 0.28, tex='loseta33.png', esc_uv=(L.LOSETA_FRENTE, L.LOSETA_FRENTE))
mat('duela', '#926C4C', 0.5, tex='duela.png', esc_uv=(L.DUELA[0], L.DUELA[1]), off=(L.DUELA[2], L.FRANJA[0]))
mat('duela_y', '#926C4C', 0.5, tex='duela_y.png', esc_uv=(L.DUELA[1], L.DUELA[0]), off=(L.X_IZQ + L.FRANJA_LARGA['xs0'], L.Y_C))
mat('banqueta', '#96948E', 0.95, tex='banqueta.png', esc_uv=(1.0, 1.0)); mat('asfalto', '#3A3A3D', 0.95)
mat('vecino', '#D9D7D2', 0.95)
mat('acero', '#ECECE7', 0.42, 0.15); mat('marco_blanco', '#F8F8F6', 0.3)
mat('respaldo', '#A8AAAC', 0.6, tex='ranurado_gris.png', esc_uv=(0.3, L.RANURA))
mat('ranurado', '#E2E2DE', 0.6, tex='ranurado.png', esc_uv=(0.3, L.RANURA))
mat('perfocel', '#ECECE7', 0.6, tex='perfocel.png', esc_uv=(0.0254, 0.0254))
mat('madera', '#C89F6E', 0.55); mat('negro', '#1D1D1F', 0.5, 0.3); mat('mueble_cafe', '#7B5A44', 0.8); mat('colchon', '#E9E6DF', 0.9)
mat('vidrio', '#DCEBF0', 0.03, alfa=0.16); mat('plastico_cubo', '#F4F4F4', 0.2, alfa=0.42); mat('rejilla', '#FFFFFF', 0.4, 0.2, alfa=0.55)
mat('ladrillo', '#96503A', 0.9, tex='ladrillo.png', esc_uv=(0.50, 0.15))
mat('cortina', '#B2B4B6', 0.45, 0.7, tex='cortina.png', esc_uv=(0.2, 0.067))
mat('azul_marca', '#16366B', 0.5); mat('amarillo_marca', '#FFD447', 0.5); mat('blanco_letra', '#FFFFFF', 0.4)
mat('led', '#FFFFFF', 0.4, emi=('#FFF6E6', 7.0))
PALETA = ['#E4572E', '#17BEBB', '#FFC914', '#76B041', '#9B5DE5', '#F15BB5', '#00BBF9', '#F4F1DE', '#3D405B', '#E07A5F',
          '#81B29A', '#F2CC8F', '#D62828', '#F7F7F2']
MERC = []
for i, c in enumerate(PALETA): mat('merc_%02d' % i, c, 0.6); MERC.append('merc_%02d' % i)
ROPA = []
for i, c in enumerate(['#2B2D42', '#8D99AE', '#EDF2F4', '#B56576', '#6D597A', '#355070', '#E5989B', '#3A5A40', '#111111', '#DDA15E']):
    mat('ropa_%02d' % i, c, 0.9); ROPA.append('ropa_%02d' % i)

_cols = {}


def colec(n):
    if n not in _cols:
        c = bpy.data.collections.new(n); esc.collection.children.link(c); _cols[n] = c
    return _cols[n]


# ---------- malla ----------
class Malla:
    def __init__(s, nombre): s.nombre = nombre; s.bm = bmesh.new(); s.mats = []

    def _mi(s, m):
        if m not in s.mats: s.mats.append(m)
        return s.mats.index(m)

    def cara(s, pts, m):
        f = s.bm.faces.new([s.bm.verts.new(p) for p in pts]); f.material_index = s._mi(m)

    def hexaedro(s, P, m):
        for idx in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
            s.cara([P[i] for i in idx], m)

    def caja(s, x0, y0, z0, x1, y1, z1, m):
        x0, x1 = sorted((x0, x1)); y0, y1 = sorted((y0, y1)); z0, z1 = sorted((z0, z1))
        if x1 - x0 < 1e-5 or y1 - y0 < 1e-5 or z1 - z0 < 1e-5: return
        s.hexaedro([(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], m)

    @staticmethod
    def _ccw(pol):
        a = sum(pol[i][0] * pol[(i + 1) % len(pol)][1] - pol[(i + 1) % len(pol)][0] * pol[i][1] for i in range(len(pol)))
        return pol if a > 0 else pol[::-1]

    def prisma(s, pol, z0, z1, m):
        """polígono en planta (x,y) extruido en Z"""
        pol = s._ccw(list(pol)); n = len(pol)
        s.cara([(x, y, z1) for x, y in pol], m); s.cara([(x, y, z0) for x, y in reversed(pol)], m)
        for i in range(n):
            a, b = pol[i], pol[(i + 1) % n]
            s.cara([(a[0], a[1], z0), (b[0], b[1], z0), (b[0], b[1], z1), (a[0], a[1], z1)], m)

    def prisma_xz(s, pol, y0, y1, m):
        """polígono en alzado (x,z) extruido en Y"""
        pol = s._ccw(list(pol)); n = len(pol)
        s.cara([(x, y0, z) for x, z in pol], m); s.cara([(x, y1, z) for x, z in reversed(pol)], m)
        for i in range(n):
            a, b = pol[i], pol[(i + 1) % n]
            s.cara([(a[0], y0, a[1]), (a[0], y1, a[1]), (b[0], y1, b[1]), (b[0], y0, b[1])], m)

    def cilindro(s, cx, cy, z0, z1, r, m, n=20):
        s.prisma([(cx + r * math.cos(2 * math.pi * k / n), cy + r * math.sin(2 * math.pi * k / n)) for k in range(n)], z0, z1, m)

    def crear(s, col, **props):
        if not s.bm.faces: s.bm.free(); return None
        s.bm.normal_update(); uv = s.bm.loops.layers.uv.new('UVMap')
        for f in s.bm.faces:
            _, e, o = MATS[s.mats[f.material_index]]
            if not e: continue
            n = f.normal; ax = max(range(3), key=lambda i: abs(n[i]))
            for l in f.loops:
                c = l.vert.co
                u, v = (c.x, c.y) if ax == 2 else ((c.y, c.z) if ax == 0 else (c.x, c.z))
                if ax == 2: u -= o[0]; v -= o[1]
                l[uv].uv = (u / e[0], v / e[1])
        me = bpy.data.meshes.new(s.nombre); s.bm.to_mesh(me); s.bm.free()
        for m in s.mats: me.materials.append(MATS[m][0])
        ob = bpy.data.objects.new(s.nombre, me); colec(col).objects.link(ob)
        for k, v in props.items(): ob[k] = v
        return ob


def franja(m, ya, yb, d0, d1, z0, z1, mn):
    """pieza pegada a la pared derecha (inclinada): de d0 a d1 metros hacia adentro"""
    m.prisma([(XD(ya) - d1, ya), (XD(ya) - d0, ya), (XD(yb) - d0, yb), (XD(yb) - d1, yb)], z0, z1, mn)


def merc_y(m, x_frente, x_fondo, y0, y1, z, hmax, dens=0.88, mats=None):
    y = y0 + 0.03; sg = 1 if x_fondo > x_frente else -1; prof = abs(x_fondo - x_frente)
    while y < y1 - 0.07:
        w = min(random.uniform(0.08, 0.26), y1 - 0.03 - y)
        if random.random() < dens and w > 0.04:
            d = random.uniform(0.5, 0.95) * prof; hh = random.uniform(0.4, 0.95) * hmax
            m.caja(x_frente + sg * 0.015, y, z, x_frente + sg * (0.015 + d), y + w - 0.012, z + hh, random.choice(mats or MERC))
        y += w


def merc_x(m, y_frente, y_fondo, x0, x1, z, hmax, dens=0.88, mats=None):
    x = x0 + 0.03; sg = 1 if y_fondo > y_frente else -1; prof = abs(y_fondo - y_frente)
    while x < x1 - 0.07:
        w = min(random.uniform(0.08, 0.26), x1 - 0.03 - x)
        if random.random() < dens and w > 0.04:
            d = random.uniform(0.5, 0.95) * prof; hh = random.uniform(0.4, 0.95) * hmax
            m.caja(x, y_frente + sg * 0.015, z, x + w - 0.012, y_frente + sg * (0.015 + d), z + hh, random.choice(mats or MERC))
        x += w


# ---------- arquitectura ----------
def arquitectura():
    C, A = L.CUARTO, L.ACCESO; H = L.FACHADA_ALTO; ZL = ZT + 0.20
    v5, v9 = L.VANO_125, L.VANO_129
    p = Malla('Piso')
    p.caja(C['x0'], 0, 0, C['x1'], C['y1'], L.Z_CUARTO, 'piso33')
    p.caja(v5['x0'], -T, 0, v5['x1'], 0, L.Z_CUARTO, 'piso33')
    p.caja(C['x0'], C['y1'], 0, C['x1'], L.Y_SALON0, L.Z_PELDANO, 'piso33')                       # peldaño
    ya, yb = A['y1'], L.Y_SALON0
    p.hexaedro([(A['x0'], 0, 0), (XD(0), 0, 0), (XD(ya), ya, 0), (A['x0'], ya, 0),
                (A['x0'], 0, L.Z_ACCESO), (XD(0), 0, L.Z_ACCESO), (XD(ya), ya, L.Z_ACCESO), (A['x0'], ya, L.Z_ACCESO)], 'piso33')
    p.caja(v9['x0'], -T, 0, v9['x1'], 0, L.Z_ACCESO, 'piso33')
    p.hexaedro([(A['x0'], ya, 0), (XD(ya), ya, 0), (XD(yb), yb, 0), (A['x0'], yb, 0),
                (A['x0'], ya, L.Z_ACCESO), (XD(ya), ya, L.Z_ACCESO), (XD(yb), yb, ZS), (A['x0'], yb, ZS)], 'piso33')   # rampa
    def losa(y0, y1, mn): p.prisma([(XI, y0), (XD(y0), y0), (XD(y1), y1), (XI, y1)], 0, ZS, mn)
    losa(L.Y_SALON0, L.FRANJA[0], 'piso33'); losa(*L.FRANJA, 'duela'); losa(L.FRANJA[1], F, 'piso30'); losa(F, FT, 'piso33')
    fl = L.FRANJA_LARGA; p.caja(XI + fl['xs0'], L.Y_C + fl['ys0'], ZS, XI + fl['xs1'], L.Y_C + fl['ys1'], ZS + 0.003, 'duela_y')   # hilada a lo largo de la fila de columnas
    p.crear('Arquitectura', fuente='CINTA (anchos y largo del salón) · FOTO (losetas y franjas de duela) · EST: niveles de piso, fondo de la zona frontal y largo de la franja de la fila de columnas')

    w = Malla('Muros')
    # fachada con dos vanos
    z5, z9 = L.Z_CUARTO + v5['alto'], L.Z_ACCESO + v9['alto']
    for x0, x1 in ((-T, v5['x0']), (v5['x1'], v9['x0']), (v9['x1'], XD(0) + T)): w.caja(x0, -T, 0, x1, 0, H, 'muro_ext')
    w.caja(v5['x0'], -T, z5, v5['x1'], 0, H, 'muro_ext'); w.caja(v9['x0'], -T, z9, v9['x1'], 0, H, 'muro_ext')
    w.caja(-T, 0, 0, 0, L.Y_SALON0 + T, H, 'muro')                                   # pared izquierda del cuarto
    w.caja(0, L.Y_SALON0, 0, XI - T, L.Y_SALON0 + T, H, 'muro')                      # quiebre hacia P2
    w.caja(C['x0'], C['y1'], ZT, C['x1'], C['y1'] + T, H, 'muro')                    # muro alto entre cuarto (4.47) y salón (2.57)
    w.caja(L.MURO_MEDIO['x0'], 0, 0, L.MURO_MEDIO['x1'], L.Y_SALON0, H, 'muro')      # muro medio de 0.52
    pp = L.PUERTA_PROBADOR; yd0, yd1 = L.Y_C + pp['ys0'], L.Y_C + pp['ys1']
    w.caja(XI - T, L.Y_SALON0, 0, XI, yd0, ZL, 'muro'); w.caja(XI - T, yd1, 0, XI, FT + T, ZL, 'muro')
    w.caja(XI - T, yd0, ZS + pp['alto'], XI, yd1, ZL, 'muro')
    w.prisma([(XD(0), 0), (XD(0) + T, 0), (XD(FT + T) + T, FT + T), (XD(FT + T), FT + T)], 0, ZL, 'muro')   # P1
    w.caja(XI, FT, 0, XD(FT), FT + T, ZL, 'muro')                                    # fondo de la trastienda
    # muro del fondo con arco
    a0, a1 = XI + L.ARCO_FONDO['xs0'], XI + L.ARCO_FONDO['xs1']; r = (a1 - a0) / 2; cx = (a0 + a1) / 2
    zs = ZS + L.ARCO_FONDO['alto'] - r
    arco = [(cx + r * math.cos(math.radians(a)), zs + r * math.sin(math.radians(a))) for a in range(180, -1, -12)]
    w.prisma_xz([(XI, 0), (a0, 0)] + arco + [(a1, 0), (XD(F), 0), (XD(F), ZL), (XI, ZL)], F, F + T, 'muro')
    w.crear('Arquitectura', fuente='CINTA (anchos, largos, alturas) · FOTO (pared derecha inclinada) · EST: quiebre de la pared izquierda, fondo de la zona frontal, unión con el cuarto 125 y trastienda')
    g = 0.14; ext = [(cx + (r + g) * math.cos(math.radians(a)), zs + (r + g) * math.sin(math.radians(a))) for a in range(0, 181, 12)]
    lad = Malla('Arco_ladrillo')
    lad.prisma_xz([(a1 + g, ZS)] + ext + [(a0 - g, ZS), (a0, ZS)] + arco + [(a1, ZS)], F - 0.03, F, 'ladrillo')
    lad.crear('Arquitectura', fuente='FOTO (posición y ancho) · CLIP (ladrillo aparente)')

    for n, xs0, xs1, ys0, ys1, fu in L.COLUMNAS:
        c = Malla('Columna_' + n); c.caja(XI + xs0, L.Y_C + ys0, ZS, XI + xs1, L.Y_C + ys1, ZT, 'columna'); c.crear('Arquitectura', fuente=fu)

    # probador y su puerta
    pr = Malla('Probador'); x0 = XI - T - pp['fondo']
    pr.caja(x0, yd0 - 0.1, 0, XI - T, yd1 + 0.2, ZS, 'piso33')
    pr.caja(x0 - 0.1, yd0 - 0.2, 0, x0, yd1 + 0.3, ZL, 'muro'); pr.caja(x0, yd0 - 0.2, 0, XI - T, yd0 - 0.1, ZL, 'muro')
    pr.caja(x0, yd1 + 0.2, 0, XI - T, yd1 + 0.3, ZL, 'muro')
    pr.crear('Arquitectura', fuente='PLANO (existe y sobresale ~1.2 m) · medidas EST')
    pu = Malla('Puerta_probador'); zt = ZS + pp['alto']; zh = ZS + 2.02
    for y in (yd0, yd1 - 0.06): pu.caja(XI - 0.10, y, ZS, XI + 0.02, y + 0.06, zt, 'marco_blanco')
    pu.caja(XI - 0.10, yd0, zt - 0.06, XI + 0.02, yd1, zt, 'marco_blanco'); pu.caja(XI - 0.10, yd0, zh, XI + 0.02, yd1, zh + 0.05, 'marco_blanco')
    pu.caja(XI - 0.05, yd0 + 0.06, ZS + 0.10, XI - 0.04, yd1 - 0.06, zh, 'vidrio'); pu.caja(XI - 0.05, yd0 + 0.06, zh + 0.05, XI - 0.04, yd1 - 0.06, zt - 0.06, 'vidrio')
    pu.caja(XI - 0.06, yd0 + 0.06, ZS, XI - 0.03, yd1 - 0.06, ZS + 0.10, 'marco_blanco')
    pu.crear('Arquitectura', fuente='CINTA 1.045 de ancho · FOTO (marco blanco con vidrio y montante)')

    t = Malla('Techo_salon')
    t.prisma([(-T, C['y1']), (XD(C['y1']) + T, C['y1']), (XD(FT + T) + T, FT + T), (-T, FT + T)], ZT, ZL, 'techo')
    t.prisma([(L.MURO_MEDIO['x0'], 0), (XD(0) + T, 0), (XD(C['y1']) + T, C['y1']), (L.MURO_MEDIO['x0'], C['y1'])], ZT, ZL, 'techo')
    t.caja(x0 - 0.1, yd0 - 0.2, ZT, XI - T, yd1 + 0.3, ZL, 'techo')
    t.crear('Techo', fuente='CINTA 2.57 · FOTO 2.54-2.58 (liso, sin trabes)')
    t = Malla('Techo_cuarto'); zc = L.Z_CUARTO + L.PLAFON_CUARTO
    t.caja(-T, -T, zc, L.MURO_MEDIO['x0'], C['y1'] + T, zc + 0.2, 'techo')
    t.crear('Techo', fuente='CLIP dic. y foto de fachada: plafón con paneles LED a ~2.9 m del piso · la cinta reporta 4.47 · EST')


# ---------- luces ----------
LUCES = []


def luces():
    m = Malla('Paneles_LED'); r = L.LUZ_D / 2
    def panel(x, y, z, pot=20, col=(1.0, 0.96, 0.9)):
        m.cilindro(x, y, z - 0.012, z, r, 'led')
        ld = bpy.data.lights.new('Luz', 'AREA'); ld.shape = 'DISK'; ld.size = L.LUZ_D; ld.energy = pot; ld.color = col
        ob = bpy.data.objects.new('Luz_%02d' % len(LUCES), ld); ob.location = (x, y, z - 0.02); colec('Luces').objects.link(ob); LUCES.append(ob)
    for ys in L.LUCES_YS:
        for xs in L.LUCES_XS:
            if ys < 0 and xs < 1.5 and L.Y_C + ys < L.Y_SALON0 + 0.3: continue
            panel(XI + xs, L.Y_C + ys, ZT)
    for x, y in ((6.0, 0.7), (6.03, 2.5)): panel(x, y, ZT, 16)                                  # acceso: EST
    zc = L.Z_CUARTO + L.PLAFON_CUARTO
    for x in (1.3, 3.3):
        for y in (0.9, 2.4): panel(x, y, zc, 20)                                                # cuarto: CLIP (hay paneles), posición EST
    panel(XI + 5.4, F + T + 1.5, ZT, 24, (1.0, 0.55, 0.7))                                       # trastienda con luz rosada (CLIP)
    m.crear('Techo', fuente='FOTO (rejilla de paneles Ø 0.22 en el salón) · cuarto y acceso EST')
    sol = bpy.data.lights.new('Sol', 'SUN'); sol.energy = 2.5; sol.angle = math.radians(2)
    ob = bpy.data.objects.new('Sol_manana', sol); colec('Luces').objects.link(ob)
    d = Vector((-0.669, -0.743, 0.0)) * math.cos(math.radians(32)) + Vector((0, 0, math.sin(math.radians(32))))   # hacia el sol (ESE, 32°)
    ob.rotation_euler = d.to_track_quat('Z', 'Y').to_euler()
    mu = bpy.data.worlds.new('Mundo'); mu.use_nodes = True; esc.world = mu
    bg = mu.node_tree.nodes['Background']; bg.inputs[0].default_value = (0.62, 0.74, 1.0, 1); bg.inputs[1].default_value = 0.6


# ---------- fachada y contexto ----------
def fachada():
    v5, v9 = L.VANO_125, L.VANO_129; le = L.LETRERO
    f = Malla('Letrero'); f.caja(le['x0'], -T - 0.08, le['z0'], le['x1'], -T, le['z1'], 'azul_marca')
    for k in range(4):
        x = le['x0'] + (k + 0.5) * (le['x1'] - le['x0']) / 4
        f.caja(x - 0.015, -T - 0.50, le['z1'] + 0.26, x + 0.015, -T, le['z1'] + 0.29, 'negro')
        f.caja(x - 0.09, -T - 0.58, le['z1'] + 0.12, x + 0.09, -T - 0.40, le['z1'] + 0.27, 'negro')
    f.crear('Fachada', fuente='FOTO FACHADA: letrero azul marino de 6.03 x 1.23 m con 4 lámparas de brazo (±0.15 m)')
    cu = bpy.data.curves.new('txt', 'FONT'); cu.body = 'El Dolarón'; cu.size = 0.66; cu.extrude = 0.012
    cu.align_x = 'CENTER'; cu.align_y = 'CENTER'
    ob = bpy.data.objects.new('tmp', cu); colec('Fachada').objects.link(ob)
    ob.location = ((le['x0'] + le['x1']) / 2, -T - 0.095, (le['z0'] + le['z1']) / 2); ob.rotation_euler = (math.pi / 2, 0, 0)
    bpy.context.view_layer.update(); dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg)); me.materials.append(MATS['blanco_letra'][0])
    o2 = bpy.data.objects.new('Letrero_texto', me); o2.matrix_world = ob.matrix_world.copy(); colec('Fachada').objects.link(o2)
    o2['fuente'] = 'Rótulo de referencia (tipografía genérica; sustituir por el logo oficial)'
    bpy.data.objects.remove(ob); bpy.data.curves.remove(cu)
    c = Malla('Cortinas_enrolladas')
    # FOTO FACHADA: el rollo cuelga bajo el dintel y deja 2.54 m libres en las dos entradas
    c.caja(v5['x0'], -0.12, L.Z_CUARTO + 2.54, v5['x1'], 0.16, L.Z_CUARTO + v5['alto'], 'cortina')
    c.caja(v9['x0'], -0.12, L.Z_ACCESO + 2.54, v9['x1'], 0.16, L.Z_ACCESO + v9['alto'], 'cortina')
    for v, z in ((v5, L.Z_CUARTO), (v9, L.Z_ACCESO)):
        for x in (v['x0'], v['x1'] - 0.05): c.caja(x, -0.02, z, x + 0.05, 0.05, z + v['alto'], 'cortina')
    c.crear('Fachada', fuente='CINTA (1.70 sin riel / 1.66 con rieles) · FOTO FACHADA (rollo bajo el dintel, 2.54 m libres)')
    s = Malla('Banqueta_y_calle')
    s.caja(-4.5, -3.4, -0.15, 11.5, -T, 0, 'banqueta'); s.caja(-4.5, -3.4, -0.15, -T, 0, 0, 'banqueta'); s.caja(XD(0) + T, -3.4, -0.15, 11.5, 0, 0, 'banqueta')
    s.caja(-4.5, -13, -0.32, 11.5, -3.4, -0.15, 'asfalto')
    s.crear('Contexto', fuente='Genérico (banqueta y calle frente a la plaza)')
    n = Malla('Vecinos_volumen_neutro')
    n.caja(-4.5, -T, 0, -T, 5.0, 5.0, 'vecino'); n.caja(XD(0) + T, -T, 0, 11.5, 5.0, 4.6, 'vecino')
    n.crear('Contexto', fuente='Volumen neutro: a la izquierda (sur) quedan el 121 y Coppel; a la derecha (norte), taquería y farmacia (DENUE)')


# ---------- muebles ----------
def gondola(d):
    z = ZS; x0, x1, y0, y1, alto = d['x0'], d['x1'], d['y0'], d['y1'], d['alto']; xc = (x0 + x1) / 2
    m = Malla('Gondola_' + d['id']); p = Malla('Mercancia_' + d['id'])
    m.caja(x0 + 0.02, y0, z, x1 - 0.02, y1, z + 0.13, 'acero'); m.caja(x0, y0, z + 0.13, x1, y1, z + 0.16, 'acero')
    m.caja(xc - 0.012, y0, z + 0.16, xc + 0.012, y1, z + alto - 0.02, 'respaldo')
    n = max(1, round((y1 - y0) / 0.914)); paso = (y1 - y0) / n
    for k in range(n + 1):
        yy = y0 + k * paso; m.caja(xc - 0.03, yy - 0.02, z, xc + 0.03, yy + 0.02, z + alto + 0.004, 'acero')
    niv = (0.48, 0.80, 1.10)
    for zz in niv:
        m.caja(x0 + 0.03, y0 + 0.01, z + zz, xc - 0.012, y1 - 0.01, z + zz + 0.03, 'acero')
        m.caja(xc + 0.012, y0 + 0.01, z + zz, x1 - 0.03, y1 - 0.01, z + zz + 0.03, 'acero')
    m.caja(x0 + 0.05, y0, z + alto - 0.02, x1 - 0.05, y1, z + alto, 'acero')
    tops = [0.16] + [q + 0.03 for q in niv]; sig = list(niv) + [alto - 0.02]
    for zt_, zn in zip(tops, sig):
        hm = zn - zt_ - 0.04
        merc_y(p, x0 + 0.01, xc - 0.02, y0, y1, z + zt_, hm); merc_y(p, x1 - 0.01, xc + 0.02, y0, y1, z + zt_, hm)
    merc_y(p, x0 + 0.05, x1 - 0.06, y0, y1, z + alto, 0.30, 0.6)
    # cabecera hacia la entrada: panel perforado con repisas que vuelan 30 cm
    cab = d.get('cab')
    if cab:
        m.caja(x0, y0 - 0.02, z + 0.04, x1, y0 - 0.002, z + alto, 'perfocel')
        for xx in (x0, x1 - 0.04): m.caja(xx, y0 - 0.05, z, xx + 0.04, y0, z + alto + 0.004, 'acero')
        lv = list(cab) + [alto]
        for i, zz in enumerate(cab):
            m.caja(x0, y0 - 0.30, z + zz - 0.03, x1, y0 - 0.02, z + zz, 'acero')
            merc_x(p, y0 - 0.29, y0 - 0.04, x0, x1, z + zz, min(0.30, lv[i + 1] - zz - 0.05), 0.92)
    m.crear('Mobiliario', fuente=d['fuente'], tipo='góndola isla 135 cm'); p.crear('Mercancia_proxy')


def botadero(d, z):
    x0, x1, y0, y1, alto = d['x0'], d['x1'], d['y0'], d['y1'], d['alto']
    m = Malla('Botadero_' + d['id']); p = Malla('Mercancia_' + d['id'])
    for x in (x0, x1 - 0.03):
        for y in (y0, y1 - 0.03): m.caja(x, y, z, x + 0.03, y + 0.03, z + alto, 'acero')
    m.caja(x0, y0, z + 0.55, x1, y1, z + 0.57, 'acero'); m.caja(x0, y0, z + 0.14, x1, y1, z + 0.16, 'acero')
    m.caja(x0, y0, z + 0.57, x1, y0 + 0.012, z + alto, 'rejilla'); m.caja(x0, y1 - 0.012, z + 0.57, x1, y1, z + alto, 'rejilla')
    m.caja(x0, y0, z + 0.57, x0 + 0.012, y1, z + alto, 'rejilla'); m.caja(x1 - 0.012, y0, z + 0.57, x1, y1, z + alto, 'rejilla')
    largo_y = (y1 - y0) > (x1 - x0)
    if largo_y:
        merc_y(p, x0 + 0.02, xc := (x0 + x1) / 2, y0, y1, z + 0.57, 0.36, 0.95); merc_y(p, x1 - 0.02, xc, y0, y1, z + 0.57, 0.36, 0.95)
    else:
        merc_x(p, y0 + 0.02, yc := (y0 + y1) / 2, x0, x1, z + 0.57, 0.36, 0.95); merc_x(p, y1 - 0.02, yc, x0, x1, z + 0.57, 0.36, 0.95)
    m.crear('Mobiliario', fuente=d['fuente'], tipo='botadero de rejilla blanca'); p.crear('Mercancia_proxy')


def rack_ropa(d, z):
    x0, x1, y0, y1, alto = d['x0'], d['x1'], d['y0'], d['y1'], d['alto']; xc = (x0 + x1) / 2
    m = Malla('Rack_' + d['id']); p = Malla('Mercancia_' + d['id'])
    for y in (y0, y1 - 0.03):
        m.caja(xc - 0.015, y, z, xc + 0.015, y + 0.03, z + alto, 'marco_blanco'); m.caja(x0, y, z, x1, y + 0.03, z + 0.04, 'marco_blanco')
    m.caja(xc - 0.015, y0, z + alto - 0.03, xc + 0.015, y1, z + alto, 'marco_blanco')
    y = y0 + 0.08
    while y < y1 - 0.08:
        if random.random() < 0.9: p.caja(x0 + 0.04, y, z + alto - 0.04 - random.uniform(0.6, 0.85), x1 - 0.04, y + 0.03, z + alto - 0.04, random.choice(ROPA))
        y += 0.065
    m.crear('Mobiliario', fuente=d['fuente'], tipo='rack de ropa blanco'); p.crear('Mercancia_proxy')


def riel_ropa(d, z):
    y0, y1 = d['y0'], d['y1']; m = Malla('Pared_ropa_' + d['id']); p = Malla('Mercancia_' + d['id'])
    n = max(1, round((y1 - y0) / 0.61)); paso = (y1 - y0) / n
    for k in range(n + 1):
        yy = y0 + k * paso; m.caja(XI, yy - 0.012, z + 0.35, XI + 0.02, yy + 0.012, z + 2.25, 'acero')
        for zr in (1.05, 1.95): m.caja(XI, yy - 0.01, z + zr - 0.01, XI + 0.32, yy + 0.01, z + zr + 0.01, 'acero')
    for zr in (1.05, 1.95):
        m.caja(XI + 0.29, y0, z + zr - 0.012, XI + 0.315, y1, z + zr + 0.012, 'acero')
        y = y0 + 0.05
        while y < y1 - 0.05:
            if random.random() < 0.88: p.caja(XI + 0.05, y, z + zr - 0.03 - random.uniform(0.55, 0.78), XI + 0.50, y + 0.03, z + zr - 0.03, random.choice(ROPA))
            y += 0.06
    m.crear('Mobiliario', fuente=d['fuente'], tipo='cremalleras de pared con dos rieles'); p.crear('Mercancia_proxy')


def simples(d, z):
    x0, x1, y0, y1, alto, t = d['x0'], d['x1'], d['y0'], d['y1'], d['alto'], d['tipo']
    m = Malla(t.capitalize() + '_' + d['id']); p = Malla('Mercancia_' + d['id'])
    if t == 'caja':
        m.caja(x0, y0, z, x1, y1, z + alto - 0.04, 'marco_blanco'); m.caja(x0 - 0.02, y0 - 0.02, z + alto - 0.04, x1 + 0.03, y1 + 0.02, z + alto, 'madera')
        m.caja(x0 + 0.10, y0 + 0.35, z + alto, x0 + 0.14, y0 + 0.75, z + alto + 0.32, 'negro')        # pantalla
    elif t == 'vitrina_mural':
        m.caja(x0, y0, z, x1, y1, z + 0.75, 'marco_blanco'); m.caja(x0, y0, z + alto - 0.05, x1, y1, z + alto, 'marco_blanco')
        for y in (y0, y1 - 0.04): m.caja(x0, y, z + 0.75, x1, y + 0.04, z + alto - 0.05, 'marco_blanco')
        m.caja(x1 - 0.008, y0 + 0.04, z + 0.75, x1, y1 - 0.04, z + alto - 0.05, 'vidrio')
        for zz in (1.15, 1.55):
            m.caja(x0, y0 + 0.04, z + zz, x1 - 0.02, y1 - 0.04, z + zz + 0.008, 'vidrio'); merc_y(p, x1 - 0.03, x0 + 0.02, y0 + 0.04, y1 - 0.04, z + zz + 0.008, 0.25, 0.8)
        merc_y(p, x1 - 0.03, x0 + 0.02, y0 + 0.04, y1 - 0.04, z + 0.75, 0.3, 0.8)
    elif t == 'exhibidor_bajo':
        m.caja(x0, y0, z, x1, y1, z + alto, 'colchon' if 'colch' in d['id'] else 'mueble_cafe')
    elif t == 'estante_negro':
        for x in (x0, x1 - 0.03): m.caja(x, y0, z, x + 0.03, y1, z + alto, 'negro')
        for k in range(5):
            zz = z + 0.08 + k * (alto - 0.11) / 4; m.caja(x0, y0, zz, x1, y1, zz + 0.03, 'negro')
            if k < 4: merc_x(p, y0 + 0.01, y1 - 0.02, x0 + 0.03, x1 - 0.03, zz + 0.03, 0.22, 0.7)
    m.crear('Mobiliario', fuente=d['fuente'], tipo=t); p.crear('Mercancia_proxy')


def pared_derecha():
    P = L.PANEL_DER; m = Malla('Pared_derecha_panel_ranurado'); p = Malla('Mercancia_pared_derecha')
    franja(m, P['y0'], P['y1'], 0, 0.018, ZS + P['z0'], ZS + P['z1'], 'ranurado')
    y = P['y0'] + 2.2
    while y + 1.0 < P['y1']:
        zz = ZS + P['repisa_z'] + random.choice((-0.12, 0, 0.1))
        franja(m, y, y + 1.0, 0.018, 0.018 + P['repisa_fondo'], zz, zz + 0.025, 'madera')
        k = y + 0.05
        while k < y + 0.9:
            w = random.uniform(0.12, 0.3)
            if random.random() < 0.8: franja(p, k, min(k + w, y + 0.98), 0.03, 0.03 + random.uniform(0.1, 0.2), zz + 0.025, min(zz + 0.025 + random.uniform(0.12, 0.38), ZT - 0.03), random.choice(MERC))
            k += w + 0.02
        y += 1.55
    for zr in (0.80, 1.12, 1.45, 1.75):                 # ganchos con mercancía sobre el panel
        y = P['y0'] + 2.1
        while y < P['y1'] - 0.3:
            w = random.uniform(0.10, 0.24)
            if random.random() < 0.78: franja(p, y, y + w, 0.02, 0.02 + random.uniform(0.05, 0.14), ZS + zr, ZS + zr + random.uniform(0.14, 0.27), random.choice(MERC))
            y += w + random.uniform(0.02, 0.10)
    m.crear('Mobiliario', fuente='FOTO: panel ranurado de 3" de z 0.72 a 2.39 sobre zócalo blanco; repisas de madera altas'); p.crear('Mercancia_proxy')
    # organizador de cubos
    Cb = L.CUBOS; c = Malla('Organizador_cubos'); q = Malla('Mercancia_cubos'); n = Cb['n']; s = (Cb['y1'] - Cb['y0']) / n; nz = round(Cb['alto'] / s)
    for k in range(n + 1): franja(c, Cb['y0'] + k * s - 0.003, Cb['y0'] + k * s + 0.003, 0.02, Cb['fondo'], ZS, ZS + nz * s, 'plastico_cubo')
    for k in range(nz + 1): franja(c, Cb['y0'], Cb['y1'], 0.02, Cb['fondo'], ZS + k * s - 0.003 + (0.003 if k == 0 else 0), ZS + k * s + 0.003, 'plastico_cubo')
    for i in range(n + 1):
        for k in range(nz + 1): franja(c, Cb['y0'] + i * s - 0.02, Cb['y0'] + i * s + 0.02, Cb['fondo'] - 0.02, Cb['fondo'] + 0.012, ZS + max(0, k * s - 0.02), ZS + k * s + 0.02, 'negro')
    for i in range(n):
        for k in range(nz):
            if random.random() < 0.8:
                a = random.uniform(0.18, 0.3); franja(q, Cb['y0'] + i * s + 0.03, Cb['y0'] + i * s + 0.03 + a, 0.05, 0.05 + random.uniform(0.18, 0.28), ZS + k * s + 0.004, ZS + k * s + 0.004 + random.uniform(0.15, 0.3), random.choice(MERC))
    c.crear('Mobiliario', fuente='FOTO: 5 x 5 cubos de ~37 cm junto a la pared derecha, con peluches'); q.crear('Mercancia_proxy')
    # vitrina mural del acceso
    V = L.VITRINA_ACCESO; v = Malla('Vitrina_acceso'); q = Malla('Mercancia_vitrina_acceso'); z = L.Z_ACCESO
    franja(v, V['y0'], V['y1'], 0, V['fondo'], z, z + V['z0'], 'marco_blanco'); franja(v, V['y0'], V['y1'], 0, 0.018, z + V['z0'], z + V['z1'], 'ranurado')
    franja(v, V['y0'], V['y1'], 0, V['fondo'], z + V['z1'], z + V['z1'] + 0.06, 'marco_blanco')
    for y in (V['y0'], V['y1'] - 0.04): franja(v, y, y + 0.04, 0, V['fondo'], z + V['z0'], z + V['z1'], 'marco_blanco')
    franja(v, V['y0'] + 0.04, V['y1'] - 0.04, V['fondo'] - 0.008, V['fondo'], z + V['z0'], z + V['z1'], 'vidrio')
    for zz in (0.75, 1.2, 1.65):
        y = V['y0'] + 0.08
        while y < V['y1'] - 0.2:
            w = random.uniform(0.12, 0.26)
            if random.random() < 0.8: franja(q, y, y + w, 0.03, 0.03 + random.uniform(0.08, 0.2), z + zz + 0.01, z + zz + random.uniform(0.15, 0.33), random.choice(MERC))
            y += w + 0.03
    v.crear('Mobiliario', fuente='CLIP fachada: vitrina con panel ranurado sobre zócalo blanco · medidas EST'); q.crear('Mercancia_proxy')


def mobiliario():
    niv = {'salon': ZS, 'cuarto': L.Z_CUARTO}
    for d in L.MUEBLES:
        z = niv.get(d.get('nivel', 'salon'), ZS); t = d['tipo']
        if t == 'gondola': gondola(d)
        elif t == 'botadero': botadero(d, z)
        elif t == 'rack_ropa': rack_ropa(d, z)
        elif t == 'riel_ropa': riel_ropa(d, z)
        else: simples(d, z)
    pared_derecha()


# ---------- cámaras ----------
CAMS = {}


def camara(nombre, pos, obj, focal, res, orto=None):
    cd = bpy.data.cameras.new(nombre); cd.clip_start = 0.05; cd.clip_end = 300
    if orto: cd.type = 'ORTHO'; cd.ortho_scale = orto
    elif res[1] >= res[0]: cd.sensor_fit = 'VERTICAL'; cd.sensor_height = 36
    else: cd.sensor_fit = 'HORIZONTAL'; cd.sensor_width = 36
    cd.lens = focal
    ob = bpy.data.objects.new('Cam_' + nombre, cd); colec('Camaras').objects.link(ob); ob.location = pos
    if obj is not None: ob.rotation_euler = (Vector(obj) - Vector(pos)).to_track_quat('-Z', 'Y').to_euler()
    ob['res'] = list(res); CAMS[nombre] = ob; return ob


def camaras():
    for n, pos, obj, f, res in L.CAMARAS: camara(n, pos, obj, f, res)
    cf = L.CAM_FOTO; cal = json.load(open(os.path.join(AQUI, 'camara_foto.json')))
    ob = camara('foto_entrada_2026-10-23', (XI + cf['xs'], L.Y_C + cf['ys'], ZS + cf['h']), None, cf['f_px'] * 36 / cf['res'][1], (756, 1008))
    M = Matrix(cal['R']) @ Matrix.Diagonal((1, -1, -1))
    ob.matrix_world = Matrix.Translation(ob.location) @ M.to_4x4()
    for n, pos, obj, f, res, orto in L.CAMARAS_AEREAS: camara(n, pos, obj, f, res, orto=orto)


AEREAS = {c[0] for c in L.CAMARAS_AEREAS}      # se renderizan sin techo ni contexto
SIN_AEREA = ('Techo', 'Contexto')


def vista(nombre, corto=32, por_objeto=40):
    """Qué se ve desde una cámara. De aquí saca `toma.py` la descripción y la confianza de cada toma.

    `rayos`: una rejilla (`corto` por el lado corto del cuadro) con el objeto que toca cada rayo, dónde y a qué distancia.
    `asoma`: los objetos con algún vértice a la vista, aunque sean tan chicos que ningún rayo de la rejilla los toque
             (el arco del fondo visto desde lejos): [objeto, u·1000, v·1000, distancia, x, y]."""
    ob = CAMS[nombre]; cd = ob.data; w, h = ob['res']
    esc.render.resolution_x, esc.render.resolution_y = w, h
    marco = cd.view_frame(scene=esc); xs = [v.x for v in marco]; ys = [v.y for v in marco]; zf = marco[0].z
    nx, ny = (corto, max(1, round(corto * h / w))) if w <= h else (max(1, round(corto * w / h)), corto)
    M = ob.matrix_world; R = M.to_3x3(); o0 = M.translation; dg = bpy.context.evaluated_depsgraph_get()
    sin = SIN_AEREA if nombre in AEREAS else ()
    rayos = []
    for j in range(ny):
        for i in range(nx):
            x = min(xs) + (i + 0.5) / nx * (max(xs) - min(xs)); y = max(ys) - (j + 0.5) / ny * (max(ys) - min(ys))
            if cd.type == 'ORTHO': o = M @ Vector((x, y, 0)); d = (R @ Vector((0, 0, -1))).normalized()
            else: o = o0.copy(); d = (R @ Vector((x, y, zf))).normalized()
            p = o; toca = None
            for _ in range(12):                    # atraviesa lo que esta cámara no renderiza (el techo, en las aéreas)
                ok, loc, _n, _i, obj, _m = esc.ray_cast(dg, p, d, distance=200)
                if not ok: break
                if obj.users_collection[0].name in sin: p = loc + d * 0.002; continue
                toca = (obj.name, loc); break
            if toca is None: rayos.append([-1, 0, 0, 0, 0])
            else:
                n, loc = toca
                rayos.append([NOMBRES.setdefault(n, len(NOMBRES)), round(loc.x * 100), round(loc.y * 100), round(loc.z * 100), round((loc - o).length * 100)])
    adelante = (R @ Vector((0, 0, -1))).normalized(); asoma = []
    for obj in bpy.data.objects:
        if obj.type != 'MESH' or obj.users_collection[0].name in sin: continue
        vs = obj.data.vertices; vistos = []
        for k in range(0, len(vs), max(1, len(vs) // por_objeto)):
            pt = obj.matrix_world @ vs[k].co; c = world_to_camera_view(esc, ob, pt)
            if not (0 < c.x < 1 and 0 < c.y < 1 and c.z > 0): continue
            o = pt - adelante * c.z if cd.type == 'ORTHO' else o0
            d = (pt - o).normalized(); p = o
            for _ in range(12):
                ok, loc, _n, _i, toca, _m = esc.ray_cast(dg, p, d, distance=200)
                if not ok or toca.users_collection[0].name not in sin: break
                p = loc + d * 0.002
            if ok and toca.name == obj.name: vistos.append((c.x, 1 - c.y, (pt - o).length, pt.x, pt.y))
        if vistos:
            m = [sum(v[i] for v in vistos) / len(vistos) for i in range(5)]
            asoma.append([NOMBRES.setdefault(obj.name, len(NOMBRES)), round(m[0] * 1000), round(m[1] * 1000),
                          round(min(v[2] for v in vistos) * 100), round(m[3] * 100), round(m[4] * 100)])
    return {'res': [w, h], 'nx': nx, 'ny': ny, 'tipo': cd.type, 'aerea': nombre in AEREAS,
            'posicion': [round(v, 3) for v in o0], 'rayos': rayos, 'asoma': asoma}


NOMBRES = {}


# ---------- construcción ----------
arquitectura(); luces(); fachada(); mobiliario(); camaras()
bpy.context.view_layer.update()

# medidas de cada objeto
med = {'unidades': 'metros', 'marco': 'origen: esquina izquierda de la fachada a nivel de banqueta; X derecha, Y fondo, Z arriba',
       'constantes': {k: (round(v, 4) if isinstance(v, float) else v) for k, v in vars(L).items() if k.isupper() and isinstance(v, (int, float, dict, list, tuple))},
       'objetos': []}
for ob in bpy.data.objects:
    if ob.type != 'MESH': continue
    bb = [ob.matrix_world @ Vector(c) for c in ob.bound_box]
    med['objetos'].append({'nombre': ob.name, 'coleccion': ob.users_collection[0].name, 'min': [round(min(v[i] for v in bb), 3) for i in range(3)],
                           'max': [round(max(v[i] for v in bb), 3) for i in range(3)], 'fuente': ob.get('fuente', '')})
med['modelo'] = HUELLA
med['camaras'] = [{'nombre': o.name, 'posicion': [round(v, 3) for v in o.matrix_world.translation], 'rotacion_euler_xyz_grados': [round(math.degrees(a), 2) for a in o.matrix_world.to_euler()],
                   'focal_mm': round(o.data.lens, 2), 'sensor_mm': 36, 'res': list(o['res']), 'tipo': o.data.type} for o in CAMS.values()]
json.dump(med, open(rutas.MEDIDAS, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

# qué se ve desde cada cámara: centímetros, [objeto, x, y, z, distancia] por rayo, de izquierda a derecha y de arriba abajo
vis = {n: vista(n) for n in CAMS}
vis_obj = [None] * len(NOMBRES)
for n, i in NOMBRES.items():
    ob = bpy.data.objects[n]; vis_obj[i] = {'nombre': n, 'coleccion': ob.users_collection[0].name, 'fuente': ob.get('fuente', '')}
json.dump({'modelo': HUELLA, 'unidades': 'centímetros', 'objetos': vis_obj, 'camaras': vis}, open(rutas.VISTAS, 'w', encoding='utf-8'),
          ensure_ascii=False, separators=(',', ':'))
print('VISTAS', len(vis), 'cámaras ·', sum(len(v['rayos']) for v in vis.values()), 'rayos', flush=True)

esc.render.engine = 'CYCLES'; esc.cycles.device = 'CPU'; esc.cycles.use_denoising = False
esc.cycles.max_bounces = 5; esc.cycles.diffuse_bounces = 3; esc.cycles.glossy_bounces = 3; esc.cycles.transparent_max_bounces = 8
esc.cycles.use_adaptive_sampling = True; esc.cycles.adaptive_threshold = 0.03; esc.cycles.caustics_reflective = False; esc.cycles.caustics_refractive = False
esc.cycles.sample_clamp_indirect = 6.0
esc.view_settings.view_transform = 'Filmic'; esc.view_settings.look = 'None'
esc.render.image_settings.file_format = 'PNG'; esc.render.resolution_percentage = int(arg('escala', '100'))
esc.camera = CAMS['pasillo_central']; esc.render.resolution_x, esc.render.resolution_y = CAMS['pasillo_central']['res']
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(SAL, NOMBRE + '.blend'))
print('GUARDADO .blend · objetos:', len(bpy.data.objects), '· triángulos:', sum(len(o.data.loop_triangles) or (o.data.calc_loop_triangles() or len(o.data.loop_triangles)) for o in bpy.data.objects if o.type == 'MESH'))
if arg('glb', 'si') == 'si':
    for l in LUCES: l.hide_viewport = True
    bpy.ops.export_scene.gltf(filepath=os.path.join(SAL, NOMBRE + '.glb'), export_format='GLB', export_apply=True, export_cameras=True,
                              export_lights=False, export_yup=True, export_extras=True, export_image_format='AUTO')
    print('EXPORTADO .glb', round(os.path.getsize(os.path.join(SAL, NOMBRE + '.glb')) / 1e6, 2), 'MB')

# ---------- renders ----------
ARCILLA = bpy.data.materials.new('arcilla'); ARCILLA.use_nodes = True
ARCILLA.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.78, 0.78, 0.76, 1)
ARCILLA.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.85


def nodos(base=None, zmax=16.0):
    t = esc.node_tree
    if base is None: esc.use_nodes = False; return
    esc.use_nodes = True; t = esc.node_tree; t.nodes.clear()
    rl = t.nodes.new('CompositorNodeRLayers'); co = t.nodes.new('CompositorNodeComposite'); t.links.new(rl.outputs['Image'], co.inputs['Image'])
    mr = t.nodes.new('CompositorNodeMapRange'); mr.use_clamp = True
    mr.inputs['From Min'].default_value = 0.0; mr.inputs['From Max'].default_value = zmax; mr.inputs['To Min'].default_value = 1.0; mr.inputs['To Max'].default_value = 0.0
    t.links.new(rl.outputs['Depth'], mr.inputs['Value'])
    fo = t.nodes.new('CompositorNodeOutputFile'); fo.base_path = RDIR; fo.format.file_format = 'PNG'; fo.format.color_mode = 'BW'; fo.format.color_depth = '16'
    fo.format.color_management = 'OVERRIDE'; fo.format.view_settings.view_transform = 'Raw'
    fo.file_slots[0].path = base + '_profundidad_'; t.links.new(mr.outputs['Value'], fo.inputs[0])


def render(cam, modo, muestras, exposicion=0.0, sin=(), zmax=16.0):
    ob = CAMS[cam]; esc.camera = ob; esc.render.resolution_x, esc.render.resolution_y = ob['res']
    for c in _cols.values(): c.hide_render = c.name in sin
    vl = esc.view_layers[0]; vl.use_pass_z = modo == 'arcilla'
    if modo == 'arcilla':                    # sin ruido: motor Workbench con cavidades; de aquí sale también la profundidad
        esc.render.engine = 'BLENDER_WORKBENCH'; sh = esc.display.shading
        sh.light = 'STUDIO'; sh.color_type = 'SINGLE'; sh.single_color = (0.82, 0.82, 0.80); sh.show_cavity = True; sh.cavity_type = 'BOTH'
        sh.cavity_ridge_factor = 1.0; sh.cavity_valley_factor = 1.6; sh.curvature_ridge_factor = 1.0; sh.curvature_valley_factor = 1.2
        sh.show_shadows = cam in AEREAS; sh.shadow_intensity = 0.35; sh.show_object_outline = True; sh.object_outline_color = (0.25, 0.25, 0.25); esc.display.render_aa = '8'
        esc.view_settings.view_transform = 'Standard'; esc.view_settings.exposure = 0.0
    else:
        esc.render.engine = 'CYCLES'; esc.cycles.samples = muestras
        esc.view_settings.view_transform = 'Filmic'; esc.view_settings.exposure = exposicion
    base = '%s_%s' % (cam, modo); nodos(cam if (modo == 'arcilla' and zmax) else None, zmax or 16)
    esc.render.filepath = os.path.join(RDIR, base + '.png'); bpy.ops.render.render(write_still=True)
    hechos = [base]
    for f in os.listdir(RDIR):
        if f.startswith(cam + '_profundidad_') and f[-8:-4].isdigit():
            os.replace(os.path.join(RDIR, f), os.path.join(RDIR, cam + '_profundidad.png')); hechos.append(cam + '_profundidad')
    anotar(hechos); print('RENDER', base, flush=True)


def anotar(renders):
    """Apunta de qué versión del modelo salió cada render, para saber después cuáles quedaron viejos."""
    ruta = os.path.join(RDIR, 'huellas.json')
    try: d = json.load(open(ruta, encoding='utf-8'))
    except (OSError, ValueError): d = {}
    d.update({r: HUELLA for r in renders})
    json.dump(d, open(ruta, 'w', encoding='utf-8'), indent=1, sort_keys=True)


que = arg('render', 'nada'); N = int(arg('muestras', '64')); EXP = float(arg('exposicion', '-0.3')); MODOS = arg('modos', 'arcilla,color').split(',')
if que != 'nada':
    lista = list(CAMS) if que == 'todo' else que.split(',')
    falta = [c for c in lista if c not in CAMS]
    if falta: sys.exit('No existe la cámara: %s. Cámaras: %s' % (', '.join(falta), ', '.join(CAMS)))
    for modo in MODOS:
        for cam in lista:
            aereo = cam in AEREAS
            sin = SIN_AEREA if aereo else ()
            if modo == 'arcilla':
                render(cam, 'arcilla', 0, sin=sin, zmax=None if aereo else (30.0 if cam == 'fachada' else 16.0))
            else:
                render(cam, 'color', max(32, N * 3 // 4) if aereo else N, EXP + (-1.3 if aereo else (-0.1 if cam == 'fachada' else 0)), sin=sin, zmax=None)
