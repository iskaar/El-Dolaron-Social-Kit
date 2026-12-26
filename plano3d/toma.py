#!/usr/bin/env python3
"""Arma una toma para generar una imagen de la tienda de Soledad con IA.

    python3 plano3d/toma.py --lista
    python3 plano3d/toma.py pasillo_derecho "La tienda de noche, con la mitad de las luces apagadas"
    python3 plano3d/toma.py seguridad_frente "Madrugada, tienda vacía" --nombre reyes --generar

Deja en <datos>/tomas/<fecha>-<cámara>-<nombre>/ (la carpeta de datos está fuera del repo, ver modelo/rutas.py):

    estructura.png     guía de geometría: render gris del modelo desde esa cámara
    referencia-N.jpg   fotos reales de la tienda, para la apariencia
    indicacion.txt     el texto para la herramienta de imagen
    toma.json          qué se usó y qué tanta parte de la toma está medida

La indicación lleva lo que se ve desde la cámara (sale del modelo), las categorías de cada mueble (salen del Plano
de la app, app/public/plano.js) y la ficha fija de apariencia (ficha.py).

Solo biblioteca estándar. Blender hace falta cuando el render de esa cámara no existe o quedó viejo; Node, para
leer las categorías; Codex, solo con --generar.
"""
import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(AQUI, 'modelo'))
sys.path.insert(0, AQUI)
import layout as L   # noqa: E402
import rutas         # noqa: E402
import ficha         # noqa: E402

AVISO_BAJA = 0.35      # si más de esta parte de la toma es zona sin medir, se avisa
MIN_PARTE = 0.005      # un elemento entra a la lista si ocupa al menos esto del cuadro
MAX_LINEAS = 12
ESCALA_GUIA = 150      # 720×1280 -> 1080×1920
FOTOS = ('.jpg', '.jpeg', '.png', '.webp')

# ---------- el Plano de la app ----------
_LEER_PLANO = """
import fs from 'node:fs';
const src = fs.readFileSync(process.argv[1], 'utf8');
const m = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const s = m.SALON;
process.stdout.write(JSON.stringify({ FX: m.FX, COLS: m.COLS, PUERTAS: m.PUERTAS,
  SALON: { x0: s.x0, y0: s.y0, columnas: s.columnas, y1: s.y1, der0: s.der(0), der1: s.der(s.y1) } }));
"""
# mueble del modelo -> mueble del Plano de la app, cuando no se llaman igual
EN_PLANO = {'rack-dama': 'r-dama', 'rack-caballero': 'r-cab', 'vitrina-mural': 'vit-izq', 'muebles': 'mueb', 'colchones': 'colch'}
PARED_IZQ = ('w1', 'w2', 'w3')     # tramos de la pared izquierda en el Plano de la app; los de la derecha llevan `right`


def leer_plano_app(ruta=rutas.PLANO_APP):
    """Muebles, columnas, puertas y salón de app/public/plano.js. None si no hay Node o el archivo no se puede leer."""
    node = shutil.which('node')
    if not node or not os.path.exists(ruta): return None
    try:
        r = subprocess.run([node, '--input-type=module', '-e', _LEER_PLANO, ruta], capture_output=True, text=True, timeout=60)
        return json.loads(r.stdout) if r.returncode == 0 else None
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None


# ---------- de un rayo a un elemento ----------
FIJOS = {   # objeto del modelo -> tipo de la ficha
    'Piso': 'piso', 'Muros': 'muros', 'Techo_salon': 'techo', 'Techo_cuarto': 'techo', 'Paneles_LED': 'techo',
    'Arco_ladrillo': 'arco', 'Probador': 'probador', 'Puerta_probador': 'probador',
    'Pared_derecha_panel_ranurado': 'pared_derecha', 'Mercancia_pared_derecha': 'pared_derecha',
    'Organizador_cubos': 'cubos', 'Mercancia_cubos': 'cubos', 'Vitrina_acceso': 'vitrina_acceso', 'Mercancia_vitrina_acceso': 'vitrina_acceso',
    'Letrero': 'letrero', 'Letrero_texto': 'letrero', 'Cortinas_enrolladas': 'cortinas', 'Banqueta_y_calle': 'banqueta',
    'Vecinos_volumen_neutro': 'vecinos',
}
MUEBLES = {d['id']: d for d in L.MUEBLES}
DISTINTIVOS = ('arco', 'probador', 'estante_negro', 'caja', 'cubos', 'letrero', 'cortinas', 'vitrina_acceso')   # entran a la indicación aunque se vean muy chicos
SUPERFICIES = ('piso_salon', 'piso_frente', 'franja', 'techo', 'muros', 'fachada', 'banqueta', 'vecinos')   # están en todas partes: van a la ficha, no a la lista
FUENTE_FIJA = {'pared_derecha': L.PANEL_DER['fuente'], 'cubos': L.CUBOS['fuente'], 'vitrina_acceso': L.VITRINA_ACCESO['fuente']}


def tipo_e_id(nombre):
    """(tipo de la ficha, id del mueble o de la columna) de un objeto del modelo; ('otro', None) si no se reconoce."""
    if nombre in FIJOS: return FIJOS[nombre], None
    if nombre.startswith('Columna_'): return 'columna', nombre[len('Columna_'):]
    mid = nombre.rsplit('_', 1)[-1]
    if mid in MUEBLES: return MUEBLES[mid]['tipo'], mid
    return 'otro', None


def _tramo(muebles, y):
    """El tramo de pared cuyo largo queda más cerca de la profundidad y."""
    def lejos(f): return 0 if f['y'] <= y <= f['y'] + f['h'] else min(abs(y - f['y']), abs(y - f['y'] - f['h']))
    return min(muebles, key=lejos) if muebles else None


CON_CATEGORIAS = ('gondola', 'botadero', 'rack_ropa', 'riel_ropa', 'pared_derecha', 'cubos', 'exhibidor_bajo')   # muebles cuyo letrero nombra mercancía
NO_ES_MERCANCIA = ('botadero', 'varios')     # letreros del Plano que nombran el mueble, no lo que lleva


def en_plano(tipo, mid, x, y, plano):
    """(clave de la parte del mueble, [categorías]) según el Plano de la app. La clave separa caras y tramos."""
    fx = {f['id']: f for f in plano['FX']} if plano else {}
    def cats(lista):
        if tipo not in CON_CATEGORIAS: return []
        return [c['t'] for c in lista or [] if not c['t'].lower().startswith(NO_ES_MERCANCIA)]
    if tipo == 'gondola':
        d = MUEBLES[mid]
        cara = 'cabecera' if y < d['y0'] - 0.015 else ('izq' if x < (d['x0'] + d['x1']) / 2 else 'der')
        f = fx.get(mid)
        if not f or cara == 'cabecera': return (mid, cara), []
        return (mid, cara), cats(f['faces'][cara] if f.get('faces') else f.get('cats'))
    if tipo == 'pared_derecha' or tipo == 'cubos':
        f = _tramo([f for f in fx.values() if f.get('right')], y)
        return ((f['id'],), cats(f.get('cats'))) if f else ((None,), [])
    if tipo == 'riel_ropa':
        f = _tramo([fx[i] for i in PARED_IZQ if i in fx], y)
        return ((f['id'],), cats(f.get('cats'))) if f else ((None,), [])
    if tipo == 'columna': return (mid,), []
    f = fx.get(EN_PLANO.get(mid, mid)) if mid else None
    return (mid,), cats(f.get('cats')) if f else []


def nivel_de(tipo, mid, obj, y):
    """'alta', 'media' o 'baja': qué tan medido está lo que tocó un rayo."""
    if tipo in SUPERFICIES or tipo in ('letrero', 'cortinas'): return L.zona(y)[0]
    fuente = MUEBLES[mid]['fuente'] if mid in MUEBLES else FUENTE_FIJA.get(tipo, obj.get('fuente', ''))
    return 'alta' if L.confianza(fuente) == 'medido' else 'baja'


def clasificar(cam, objetos, plano):
    """Resume lo que ve una cámara (un registro de vistas.json). Devuelve un dict:

      elementos    [{tipo, clave, cats, parte, u, v, dist, nivel}], de mayor a menor parte del cuadro; los DISTINTIVOS
                   que apenas asoman entran con parte 0 y `chico`
      confianza    {'alta': p, 'media': p, 'baja': p} sobre los rayos que tocaron algo
      tipos        {tipo: parte del cuadro}, con las superficies (piso, techo, muros) incluidas
      sin_medir    [(qué, parte)]: lo que más pesa de la parte «baja», de mayor a menor
      desconocidos objetos del modelo que no tienen tipo en este archivo
    """
    nx = cam['nx']; rayos = cam['rayos']; total = len(rayos)
    grupos, niveles, tipos, bajas, desconocidos = {}, {'alta': 0, 'media': 0, 'baja': 0}, {}, {}, set()
    for k, (i, x, y, z, d) in enumerate(rayos):
        if i < 0: continue
        obj = objetos[i]; x, y, z, d = x / 100, y / 100, z / 100, d / 100
        tipo, mid = tipo_e_id(obj['nombre'])
        if tipo == 'otro': desconocidos.add(obj['nombre'])
        if tipo == 'piso': tipo = 'piso_frente' if y < L.FRANJA[0] else ('franja' if y < L.FRANJA[1] else 'piso_salon')
        if tipo == 'muros' and y <= 0.02: tipo = 'fachada'
        nivel = nivel_de(tipo, mid, obj, y); niveles[nivel] += 1
        tipos[tipo] = tipos.get(tipo, 0) + 1
        if tipo in SUPERFICIES or tipo == 'otro':
            if nivel == 'baja': bajas[L.zona(y)[1]] = bajas.get(L.zona(y)[1], 0) + 1
            continue
        clave, cats = en_plano(tipo, mid, x, y, plano)
        g = grupos.setdefault((tipo, clave), {'tipo': tipo, 'clave': clave, 'cats': cats, 'n': 0, 'u': 0.0, 'v': 0.0, 'ds': [], 'baja': 0})
        g['n'] += 1; g['u'] += (k % nx + 0.5) / nx; g['v'] += (k // nx + 0.5) / cam['ny']; g['ds'].append(d); g['baja'] += nivel == 'baja'
    elementos = []
    for g in grupos.values():
        n = g['n']; ds = sorted(g['ds'])
        e = {'tipo': g['tipo'], 'clave': g['clave'], 'cats': g['cats'], 'parte': n / total, 'u': g['u'] / n, 'v': g['v'] / n,
             'dist': ds[len(ds) // 2], 'nivel': 'baja' if g['baja'] * 2 > n else 'alta'}
        elementos.append(e)
        if g['baja']: bajas[_que(e)] = bajas.get(_que(e), 0) + g['baja']
    partes = {t: n / total for t, n in tipos.items()}
    for i, u, v, d, x, y in cam.get('asoma', ()):       # lo distintivo que se ve tan chico que la rejilla no lo alcanzó
        obj = objetos[i]; tipo, mid = tipo_e_id(obj['nombre'])
        if tipo not in DISTINTIVOS or partes.get(tipo, 0) >= MIN_PARTE: continue
        partes[tipo] = max(partes.get(tipo, 0), MIN_PARTE / 2)
        ya = [e for e in elementos if e['tipo'] == tipo]
        for e in ya: e['chico'] = True
        if ya: continue
        clave, cats = en_plano(tipo, mid, x / 100, y / 100, plano)
        elementos.append({'tipo': tipo, 'clave': clave, 'cats': cats, 'parte': 0.0, 'u': u / 1000, 'v': v / 1000, 'dist': d / 100,
                          'nivel': 'baja' if nivel_de(tipo, mid, obj, y / 100) == 'baja' else 'alta', 'chico': True})
    elementos.sort(key=lambda e: -e['parte'])
    tocan = sum(niveles.values()) or 1
    return {'elementos': elementos, 'confianza': {k: v / tocan for k, v in niveles.items()}, 'tipos': partes,
            'sin_medir': sorted(((q, n / tocan) for q, n in bajas.items()), key=lambda t: -t[1]), 'desconocidos': sorted(desconocidos)}


# ---------- del elemento al texto ----------
def _donde(e, plana):
    lado = 'a la izquierda' if e['u'] < 0.38 else ('a la derecha' if e['u'] > 0.62 else 'al centro')
    if plana:
        alto = 'arriba' if e['v'] < 0.34 else ('abajo' if e['v'] > 0.66 else 'en medio')
        return ('%s, %s' % (alto, lado)).capitalize()
    fondo = 'en primer plano' if e['dist'] < 2.5 else ('a media distancia' if e['dist'] < 7 else 'al fondo')
    return ('%s, %s' % (lado, fondo)).capitalize()


def _que(e):
    t = e['tipo']; nombre = ficha.NOMBRE.get(t, t); clave = e['clave']
    if t == 'gondola':
        mid, cara = clave
        if cara == 'cabecera': return 'cabecera de góndola (%s)' % mid
        nombre = 'góndola (%s)' % mid if cara == 'ambas' else 'góndola (%s, cara %s)' % (mid, 'izquierda' if cara == 'izq' else 'derecha')
    if e['cats']: return '%s con %s' % (nombre, ', '.join(c.lower() for c in e['cats']))
    return nombre + (' con mercancía variada' if t == 'botadero' else '')


def lineas(elementos, aerea=False):
    """Las líneas de «lo que se ve en esta toma»: muebles y elementos sueltos, con su lugar en el cuadro.
    Si nada queda cerca de la cámara (vistas sin techo, fachada), el lugar se dice en dos dimensiones: arriba o abajo."""
    plana = aerea or min((e['dist'] for e in elementos), default=0) > 5
    if aerea: elementos = _gondolas_enteras(elementos)
    cols = [e for e in elementos if e['tipo'] == 'columna' and e['parte'] >= MIN_PARTE / 2]
    resto = [e for e in elementos if e['tipo'] != 'columna' and (e['parte'] >= MIN_PARTE or e.get('chico'))]
    resto = [e for e in resto if not e.get('chico')][:MAX_LINEAS * (2 if aerea else 1)] + [e for e in resto if e.get('chico')]
    sal = ['- %s: %s.' % (_donde(e, plana), _que(e)) for e in resto]
    if cols:
        sal.append('- Columnas blancas: %s.' % '; '.join(dict.fromkeys(_donde(e, plana).lower() for e in cols)))
    return sal


def _gondolas_enteras(elementos):
    """Desde arriba se ven las dos caras de cada góndola: se juntan en una sola línea, con las categorías de ambas."""
    juntas, sal = {}, []
    for e in elementos:
        if e['tipo'] != 'gondola': sal.append(e); continue
        mid, cara = e['clave']; g = juntas.get(mid)
        if g is None:
            g = juntas[mid] = dict(e, clave=(mid, 'ambas'), cats={}, parte=0.0, u=0.0, v=0.0); sal.append(g)
        g['u'] += e['u'] * e['parte']; g['v'] += e['v'] * e['parte']; g['parte'] += e['parte']
        g['cats'][cara] = e['cats']
    for g in juntas.values():
        g['u'] /= g['parte'] or 1; g['v'] /= g['parte'] or 1
        g['cats'] = g['cats'].get('izq', []) + g['cats'].get('der', [])
    return sorted(sal, key=lambda e: -e['parte'])


def formato(w, h):
    r = w / h
    for nombre, v in (('vertical 9:16', 9 / 16), ('vertical 4:5', 4 / 5), ('vertical 3:4', 3 / 4), ('cuadrada 1:1', 1.0), ('horizontal 16:9', 16 / 9)):
        if abs(r - v) < 0.02: return nombre
    return ('vertical' if h > w else 'horizontal') + ' de %d × %d px' % (w, h)


def indicacion(camara, escena, cam, vista, referencias=(), estilo=None, con_personas=False, color=False):
    """El texto completo para la herramienta de imagen. `vista` es lo que devuelve clasificar(); `referencias`, los
    nombres de archivo dentro de la carpeta de la toma."""
    aerea = cam.get('aerea', False); w, h = cam['res']; elementos, tipos = vista['elementos'], vista['tipos']
    p = ['Genera UNA sola imagen fotorrealista %s con tu herramienta de generación de imágenes y guárdala como resultado.png en la carpeta de trabajo actual. No escribas código ni hagas nada más.' % formato(w, h), '']
    p += ['IMAGEN 1 (estructura.png): render gris de un modelo 3D a escala de una tienda de variedades. Define la geometría y la cámara: respeta exactamente la perspectiva, el punto de fuga y el lugar de cada muro, columna, mueble y luz. Las cajas grises sobre los muebles solo marcan dónde hay mercancía: cámbialas por productos del tipo que se indica abajo.', '']
    n = 2
    if color:
        p += ['IMAGEN %d (color.png): el mismo cuadro con los materiales del modelo. Úsala solo para saber de qué material es cada superficie; las cajas de colores no son producto real.' % n, '']; n += 1
    for r in referencias:
        mismo = r.startswith('referencia-' + camara)
        p += ['IMAGEN %d (%s): foto real de esa misma tienda%s. Copia de ella los materiales, la luz, los colores y el aspecto de la mercancía; no copies su encuadre.' % (n, r, ', casi desde el mismo punto' if mismo else ', desde otro ángulo'), '']; n += 1
    if not referencias:
        p += ['No hay foto real de referencia: guíate por la descripción de apariencia de abajo.', '']
    ls = lineas(elementos, aerea)
    if ls:
        p += ['LO QUE SE VE EN ESTA TOMA (lo más grande primero). Las categorías dicen qué tipo de producto va en cada mueble:'] + ls + ['']
    visibles = [t for t in ficha.APARIENCIA if tipos.get(t, 0) >= MIN_PARTE / 2]
    if visibles:
        p += ['APARIENCIA FIJA DE LA TIENDA (no la cambies):'] + ['- ' + ficha.APARIENCIA[t] for t in visibles] + ['']
    p += ['ESCENA: ' + escena.strip(), '']
    p += ['ESTILO: ' + ficha.ESTILOS[estilo or ficha.estilo_de(camara)], '']
    reglas = list(ficha.REGLAS) + [ficha.REGLA_CON_PERSONAS if con_personas else ficha.REGLA_SIN_PERSONAS]
    p += ['REGLAS:'] + ['- ' + r for r in reglas]
    return '\n'.join(p) + '\n'


def avisos(vista, referencias, plano):
    """Lo que la persona que arma la toma debe saber antes de usarla."""
    a = []; baja = vista['confianza']['baja']; tipos = vista['tipos']
    if baja > AVISO_BAJA:
        peores = ['%s, %d %%' % (q, round(p * 100)) for q, p in vista['sin_medir'][:3] if p >= 0.02]
        a.append('%d %% de esta toma son zonas sin medir%s. Sirve para pruebas; conviene no publicarla hasta medir.'
                 % (round(baja * 100), ' (%s)' % '; '.join(peores) if peores else ''))
    sin = sorted(t for t in ficha.SIN_CONFIRMAR if tipos.get(t, 0) >= MIN_PARTE)
    if sin: a.append('Sin foto que confirme su aspecto: %s. La IA lo va a inventar.' % ', '.join(ficha.NOMBRE.get(t, t) for t in sin))
    if not referencias: a.append('No hay foto de referencia para esta cámara: la apariencia saldrá solo del texto.')
    if plano is None: a.append('No se pudo leer app/public/plano.js (¿falta Node?): la indicación va sin categorías de mercancía.')
    if vista['desconocidos']: a.append('Objetos del modelo sin tipo en toma.py (no entran a la indicación): %s.' % ', '.join(vista['desconocidos']))
    return a


# ---------- archivos: modelo, renders y referencias ----------
def camaras():
    """Las cámaras del modelo, en orden: {nombre: (ancho, alto)}."""
    c = {n: res for n, _p, _o, _f, res in L.CAMARAS}
    c['foto_entrada_2026-10-23'] = (756, 1008)
    c.update({n: res for n, _p, _o, _f, res, _e in L.CAMARAS_AEREAS})
    return c


def punto(camara):
    """Dónde pararse para tomar la foto real de esa cámara, en palabras. '' en las vistas sin techo."""
    c = {n: (pos, obj) for n, pos, obj, _f, _r in L.CAMARAS}
    cf = L.CAM_FOTO; c['foto_entrada_2026-10-23'] = ((*L.S(cf['xs'], cf['ys']), L.Z_SALON + cf['h']), (*L.S(cf['xs'], 6.0), L.Z_SALON + 1.0))
    if camara not in c: return ''
    (x, y, z), (ox, oy, _oz) = c[camara]
    if y < 0:
        return 'En la calle, a %.1f m de la fachada y a %.1f m de su esquina izquierda, con el lente a %.1f m de la banqueta; mira hacia la tienda.' % (-y, x, z)
    piso = L.Z_SALON if y >= L.Y_SALON0 else (L.Z_ACCESO if x >= L.ACCESO['x0'] else L.Z_CUARTO)
    izq = x - (L.X_IZQ if y >= L.Y_SALON0 else 0.0); der = L.x_der(y) - x
    pared = 'a %.1f m de la pared %s' % ((izq, 'izquierda') if izq < der else (der, 'derecha'))
    dx, dy = ox - x, oy - y
    mira = 'hacia el fondo' if dy > 0 else 'hacia la calle'
    if abs(dx) > 0.5 * abs(dy): mira += ' y hacia la pared %s' % ('derecha' if dx > 0 else 'izquierda')
    alto = 'pegado al techo' if z > L.Z_TECHO - 0.4 and y >= L.Y_SALON0 else 'con el lente a %.2f m del piso' % (z - piso)
    return 'A %.1f m de la fachada, %s, %s; mira %s.' % (y, pared, alto, mira)


def _json(ruta):
    try:
        with open(ruta, encoding='utf-8') as f: return json.load(f)
    except (OSError, ValueError):
        return None


def construir(cams, modos='arcilla'):
    """Corre Blender para rehacer el modelo, vistas.json y los renders de `cams`."""
    blender = shutil.which('blender')
    if not blender: sys.exit('Hace falta Blender 4.0 o posterior para rehacer el render (no está en el PATH).')
    cmd = [blender, '-b', '--python', os.path.join(rutas.MODELO, 'construir.py'), '--', '--glb=no', '--modos=' + modos,
           '--render=' + (','.join(cams) or 'nada'), '--escala=%d' % ESCALA_GUIA]
    print('Blender: rehaciendo %s…' % (', '.join(cams) or 'el modelo'), flush=True)
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0 or 'VISTAS' not in r.stdout:
        sys.exit('Blender falló:\n' + (r.stdout[-1500:] + r.stderr[-1500:]))


def al_dia(camara, guia):
    """True si el render de esa cámara y vistas.json salieron del modelo actual."""
    h = rutas.huella(); v = _json(rutas.VISTAS); hechos = _json(os.path.join(rutas.RENDERS, 'huellas.json')) or {}
    return bool(v and v.get('modelo') == h and camara in v['camaras'] and hechos.get('%s_%s' % (camara, guia)) == h
                and os.path.exists(os.path.join(rutas.RENDERS, '%s_%s.png' % (camara, guia))))


DESDE_LA_CALLE = {'fachada': False, 'cuarto_125': True}    # cámara que mira desde la calle -> ¿le sirven además las fotos del interior?
FOTO_FACHADA = os.path.join(rutas.REPO, 'site', 'public', 'assets', 'fachada-soledad.jpg')    # la foto de fachada publicada en el sitio


def buscar_referencias(camara, carpeta=None, maximo=2):
    """Fotos reales para una cámara, en orden: las suyas (<cámara>*.jpg), la de fachada del sitio si mira desde la
    calle, y las generales del interior (general*.jpg)."""
    carpeta = carpeta or rutas.REFERENCIAS
    try: fotos = sorted(f for f in os.listdir(carpeta) if f.lower().endswith(FOTOS))
    except OSError: fotos = []
    sal = [os.path.join(carpeta, f) for f in fotos if f.startswith(camara)]
    if camara in DESDE_LA_CALLE and not sal and os.path.exists(FOTO_FACHADA): sal.append(FOTO_FACHADA)
    if DESDE_LA_CALLE.get(camara, True): sal += [os.path.join(carpeta, f) for f in fotos if f.startswith('general')]
    return sal[:maximo]


def slug(texto, largo=32):
    s = unicodedata.normalize('NFKD', texto).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]+', '-', s).strip('-')[:largo].strip('-') or 'toma'


def carpeta_nueva(camara, nombre, hoy=None):
    base = os.path.join(rutas.TOMAS, '%s-%s-%s' % (hoy or datetime.date.today().isoformat(), camara, slug(nombre)))
    ruta, k = base, 2
    while os.path.exists(ruta): ruta, k = '%s-%d' % (base, k), k + 1
    os.makedirs(ruta); return ruta


def generar_con_codex(carpeta, imagenes):
    """Pide la imagen a Codex. Devuelve True si quedó resultado.png. Gasta una generación de imagen del plan de Codex."""
    codex = shutil.which('codex')
    if not codex: print('No está Codex en el PATH: la carpeta quedó lista para usarla con otra herramienta.'); return False
    cmd = [codex, 'exec', '--skip-git-repo-check', '-C', carpeta, '-s', 'workspace-write']
    for i in imagenes: cmd += ['-i', i]
    with open(os.path.join(carpeta, 'indicacion.txt'), encoding='utf-8') as f:     # la indicación va por la entrada estándar: `-i` se traga el texto si va al final
        r = subprocess.run(cmd + ['-'], stdin=f, capture_output=True, text=True, timeout=1200)
    with open(os.path.join(carpeta, 'codex.log'), 'w', encoding='utf-8') as f: f.write(r.stdout + r.stderr)
    return os.path.exists(os.path.join(carpeta, 'resultado.png'))


# ---------- comando ----------
def listar(vistas, plano):
    print('Carpeta de datos: %s\n' % rutas.DATOS)
    for n, (w, h) in camaras().items():
        cam = vistas['camaras'].get(n) if vistas else None
        conf = ''
        if cam:
            c = clasificar(cam, vistas['objetos'], plano)['confianza']
            conf = ' · medido %d %%, sin medir %d %%' % (round((c['alta'] + c['media']) * 100), round(c['baja'] * 100))
        refs = len(buscar_referencias(n))
        print('%-24s %-16s %s' % (n, formato(w, h), L.DESCRIPCION.get(n, '')))
        print('%-24s %s referencia%s%s' % ('', refs or 'sin', '' if refs == 1 else 's', conf))
        if punto(n): print('%-24s Punto de la foto: %s' % ('', punto(n)))
    if not vistas: print('\nFalta salida/vistas.json: se arma sola con la primera toma (hace falta Blender).')


def main(argv=None):
    ap = argparse.ArgumentParser(description='Arma una toma de la tienda de Soledad para generar una imagen con IA.')
    ap.add_argument('camara', nargs='?', help='cámara del modelo (ver --lista)')
    ap.add_argument('escena', nargs='?', help='qué pasa en la imagen, en una o dos frases')
    ap.add_argument('--lista', action='store_true', help='muestra las cámaras, qué ve cada una y qué tan medida está')
    ap.add_argument('--guia', choices=('arcilla', 'profundidad'), default='arcilla', help='guía de estructura (por omisión, arcilla)')
    ap.add_argument('--color', action='store_true', help='agrega el render a color de esa cámara, si ya existe')
    ap.add_argument('--referencia', action='append', default=[], metavar='FOTO', help='foto real a usar en lugar de las de <datos>/referencias (se puede repetir)')
    ap.add_argument('--estilo', choices=sorted(ficha.ESTILOS), help='por omisión sale del nombre de la cámara')
    ap.add_argument('--con-personas', action='store_true', help='permite las personas que pida la escena (ninguna real reconocible)')
    ap.add_argument('--nombre', help='nombre corto para la carpeta (por omisión sale de la escena)')
    ap.add_argument('--reconstruir', action='store_true', help='rehace el render con Blender aunque esté al día')
    ap.add_argument('--generar', action='store_true', help='pide la imagen a Codex (gasta una generación del plan)')
    a = ap.parse_args(argv)

    plano = leer_plano_app()
    if a.lista:
        listar(_json(rutas.VISTAS), plano); return 0
    if not a.camara or not a.escena: ap.error('faltan la cámara y la escena (o usa --lista)')
    if a.camara not in camaras(): ap.error('no existe la cámara «%s». Cámaras: %s' % (a.camara, ', '.join(camaras())))
    for r in a.referencia:
        if not os.path.exists(r): ap.error('no existe la foto de referencia: ' + r)

    if a.reconstruir or not al_dia(a.camara, 'arcilla'): construir([a.camara])      # la profundidad sale en la misma pasada
    vistas = _json(rutas.VISTAS); cam = vistas['camaras'][a.camara]
    vista = clasificar(cam, vistas['objetos'], plano); confianza = vista['confianza']

    guia = os.path.join(rutas.RENDERS, '%s_%s.png' % (a.camara, a.guia))
    if not os.path.exists(guia): sys.exit('La cámara %s no tiene guía de %s (las vistas sin techo solo tienen arcilla).' % (a.camara, a.guia))
    carpeta = carpeta_nueva(a.camara, a.nombre or a.escena)
    shutil.copyfile(guia, os.path.join(carpeta, 'estructura.png'))
    imagenes = ['estructura.png']
    color = os.path.join(rutas.RENDERS, a.camara + '_color.png'); con_color = a.color and os.path.exists(color)
    if a.color and not con_color: print('No hay render a color de %s: la toma va sin él.' % a.camara)
    if con_color: shutil.copyfile(color, os.path.join(carpeta, 'color.png')); imagenes.append('color.png')
    refs = []
    for k, r in enumerate(a.referencia or buscar_referencias(a.camara), 1):
        base = os.path.basename(r)
        nombre = 'referencia-%s%s' % (a.camara if base.startswith(a.camara) else k, os.path.splitext(r)[1].lower())
        if nombre in refs: nombre = 'referencia-%s-%d%s' % (a.camara, k, os.path.splitext(r)[1].lower())
        shutil.copyfile(r, os.path.join(carpeta, nombre)); refs.append(nombre)
    texto = indicacion(a.camara, a.escena, cam, vista, refs, a.estilo, a.con_personas, con_color)
    with open(os.path.join(carpeta, 'indicacion.txt'), 'w', encoding='utf-8') as f: f.write(texto)
    av = avisos(vista, refs, plano)
    datos = {'camara': a.camara, 'escena': a.escena, 'fecha': datetime.datetime.now().isoformat(timespec='seconds'), 'modelo': rutas.huella(),
             'formato': formato(*cam['res']), 'guia': a.guia, 'imagenes': imagenes + refs, 'estilo': a.estilo or ficha.estilo_de(a.camara),
             'con_personas': a.con_personas, 'confianza': {k: round(v, 3) for k, v in confianza.items()}, 'avisos': av,
             'herramienta': None, 'resultado': None}

    print('Toma lista: %s' % carpeta)
    print('  Imágenes: %s' % ', '.join(imagenes + refs))
    print('  Medido: %d %% · fachada (±0.15 m): %d %% · sin medir: %d %%' % tuple(round(confianza[k] * 100) for k in ('alta', 'media', 'baja')))
    for x in av: print('  AVISO: ' + x)
    if a.generar:
        print('Codex: generando la imagen (puede tardar unos minutos)…', flush=True)
        ok = generar_con_codex(carpeta, imagenes + refs)
        datos['herramienta'] = 'codex'; datos['resultado'] = 'resultado.png' if ok else None
        print('  Resultado: %s' % (os.path.join(carpeta, 'resultado.png') if ok else 'no quedó resultado.png; ver codex.log en la carpeta'))
    else:
        print('  Para generarla con Codex: vuelve a correr con --generar, o pasa la carpeta a la herramienta de imagen que prefieras.')
    with open(os.path.join(carpeta, 'toma.json'), 'w', encoding='utf-8') as f: json.dump(datos, f, ensure_ascii=False, indent=1)
    return 0


if __name__ == '__main__':
    sys.exit(main())
