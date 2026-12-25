"""Pruebas del plano 3D. Sin Blender ni dependencias:

    python3 -m unittest discover -s plano3d -p "test_*.py"

`pruebas/vistas.json` es un recorte real de salida/vistas.json (tres cámaras). Después de cambiar el modelo se rehace con:

    python3 plano3d/toma.py pasillo_derecho "prueba" --reconstruir
    python3 plano3d/test_plano3d.py --recorte
"""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, AQUI)
import toma                 # noqa: E402  (deja modelo/ en el camino de importación)
import ficha                # noqa: E402
import layout as L          # noqa: E402
import rutas                # noqa: E402

RECORTE = os.path.join(AQUI, 'pruebas', 'vistas.json')
CAMARAS_RECORTE = ('pasillo_derecho', 'fachada', 'cenital_fila2')
PNG_1X1 = bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082')


def recorte():
    with open(RECORTE, encoding='utf-8') as f: return json.load(f)


def plano_app():
    """El Plano de la app. En CI tiene que poder leerse; en una máquina sin Node, las pruebas que lo usan se saltan."""
    p = toma.leer_plano_app()
    if p is None and not os.environ.get('CI'): raise unittest.SkipTest('sin Node no se puede leer app/public/plano.js')
    return p


class Modelo(unittest.TestCase):
    def test_camaras_con_nombre_unico_y_descripcion(self):
        nombres = [c[0] for c in L.CAMARAS] + [c[0] for c in L.CAMARAS_AEREAS]
        self.assertEqual(len(nombres), len(set(nombres)))
        for n, res in toma.camaras().items():
            self.assertIn(n, L.DESCRIPCION, 'falta la descripción de la cámara ' + n)
            self.assertTrue(res[0] > 0 and res[1] > 0)
            self.assertIn(ficha.estilo_de(n), ficha.ESTILOS)

    def test_zonas_cubren_todo_el_fondo_sin_huecos(self):
        for (_a, fin, _n, _t), (ini, _b, _n2, _t2) in zip(L.ZONAS, L.ZONAS[1:]): self.assertEqual(fin, ini)
        self.assertEqual(L.zona(L.Y_C + 5)[0], 'alta'); self.assertEqual(L.zona(2.0)[0], 'baja'); self.assertEqual(L.zona(-3)[0], 'media')

    def test_confianza_de_una_fuente(self):
        self.assertEqual(L.confianza('FOTO'), 'medido'); self.assertEqual(L.confianza('PLANO+EST'), 'estimado')
        self.assertEqual(L.confianza('PLANO (botadero corto)'), 'plano')
        self.assertEqual(L.confianza('CINTA 18x18, a 2.81 de P2 y 1.50 de C5; posición en Y por confirmar'), 'estimado')

    def test_cada_tipo_de_mueble_tiene_ficha_y_nombre(self):
        tipos = {d['tipo'] for d in L.MUEBLES} | (set(toma.FIJOS.values()) - {'piso', 'muros'}) | {'piso_salon', 'piso_frente', 'franja', 'muros', 'fachada', 'columna'}
        for t in tipos: self.assertIn(t, ficha.APARIENCIA, 'falta la apariencia de ' + t)
        for t in tipos - set(toma.SUPERFICIES): self.assertIn(t, ficha.NOMBRE, 'falta el nombre de ' + t)
        self.assertLessEqual(ficha.SIN_CONFIRMAR, set(ficha.APARIENCIA))

    def test_punto_para_tomar_la_foto_real(self):
        self.assertEqual(toma.punto('pasillo_derecho'), 'A 6.1 m de la fachada, a 0.6 m de la pared derecha, con el lente a 1.55 m del piso; mira hacia el fondo.')
        self.assertEqual(toma.punto('fachada'), 'En la calle, a 7.5 m de la fachada y a 3.5 m de su esquina izquierda, con el lente a 1.6 m de la banqueta; mira hacia la tienda.')
        self.assertIn('pegado al techo', toma.punto('seguridad_frente')); self.assertIn('hacia la calle', toma.punto('desde_fondo'))
        self.assertEqual(toma.punto('cenital_salon'), '')
        for n, *_resto in L.CAMARAS: self.assertTrue(toma.punto(n))

    def test_los_datos_van_fuera_del_repo(self):
        if os.environ.get('PLANO3D_DATOS'): self.skipTest('carpeta de datos definida a mano')
        self.assertFalse(rutas.DATOS.startswith(rutas.REPO + os.sep))
        self.assertRegex(rutas.huella(), r'^[0-9a-f]{12}$')


class Vista(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.v = recorte()

    def vista(self, camara, plano=None): return toma.clasificar(self.v['camaras'][camara], self.v['objetos'], plano)

    def test_todo_objeto_del_modelo_tiene_tipo(self):
        for o in self.v['objetos']: self.assertNotEqual(toma.tipo_e_id(o['nombre'])[0], 'otro', o['nombre'])
        for c in CAMARAS_RECORTE: self.assertEqual(self.vista(c)['desconocidos'], [])

    def test_la_confianza_suma_uno_y_separa_salon_de_fachada(self):
        for c in CAMARAS_RECORTE: self.assertAlmostEqual(sum(self.vista(c)['confianza'].values()), 1.0)
        self.assertGreater(self.vista('pasillo_derecho')['confianza']['alta'], 0.9)
        self.assertGreater(self.vista('fachada')['confianza']['media'], 0.5)

    def test_el_arco_de_ladrillo_entra_aunque_se_vea_chico(self):
        # La prueba del 25/12 con esta cámara sacó el arco blanco: nadie le dijo a la IA que es de ladrillo.
        vista = self.vista('pasillo_derecho'); arco = [e for e in vista['elementos'] if e['tipo'] == 'arco']
        self.assertTrue(arco and arco[0]['parte'] < toma.MIN_PARTE)
        texto = toma.indicacion('pasillo_derecho', 'Tienda vacía.', self.v['camaras']['pasillo_derecho'], vista)
        self.assertIn('ladrillo rojo aparente', texto); self.assertIn('arco de ladrillo.', texto)

    def test_la_indicacion_lleva_solo_la_apariencia_de_lo_que_se_ve(self):
        texto = toma.indicacion('pasillo_derecho', 'Tienda vacía.', self.v['camaras']['pasillo_derecho'], self.vista('pasillo_derecho'))
        self.assertTrue(texto.startswith('Genera UNA sola imagen fotorrealista vertical 9:16'))
        self.assertIn(ficha.APARIENCIA['pared_derecha'], texto); self.assertIn(ficha.APARIENCIA['piso_salon'], texto)
        self.assertNotIn(ficha.APARIENCIA['letrero'], texto); self.assertNotIn(ficha.APARIENCIA['banqueta'], texto)
        self.assertIn('ESCENA: Tienda vacía.', texto); self.assertIn(ficha.ESTILOS['celular'], texto)
        self.assertIn('No hay foto real de referencia', texto)
        for r in ficha.REGLAS: self.assertIn('- ' + r, texto)

    def test_personas_solo_si_se_piden(self):
        cam, vista = self.v['camaras']['pasillo_derecho'], self.vista('pasillo_derecho')
        self.assertIn(ficha.REGLA_SIN_PERSONAS, toma.indicacion('pasillo_derecho', 'x', cam, vista))
        con = toma.indicacion('pasillo_derecho', 'x', cam, vista, con_personas=True)
        self.assertIn(ficha.REGLA_CON_PERSONAS, con); self.assertNotIn('- ' + ficha.REGLA_SIN_PERSONAS, con)

    def test_las_referencias_se_numeran_despues_de_la_estructura(self):
        cam, vista = self.v['camaras']['pasillo_derecho'], self.vista('pasillo_derecho')
        texto = toma.indicacion('pasillo_derecho', 'x', cam, vista, ['referencia-pasillo_derecho.jpg', 'referencia-2.jpg'], color=True)
        self.assertIn('IMAGEN 2 (color.png)', texto)
        self.assertIn('IMAGEN 3 (referencia-pasillo_derecho.jpg): foto real de esa misma tienda, casi desde el mismo punto', texto)
        self.assertIn('IMAGEN 4 (referencia-2.jpg): foto real de esa misma tienda, desde otro ángulo', texto)

    def test_la_fachada_deja_el_letrero_sin_letras(self):
        vista = self.vista('fachada'); texto = toma.indicacion('fachada', 'x', self.v['camaras']['fachada'], vista)
        self.assertIn('Déjalo liso, sin letras ni logotipo', texto); self.assertIn(ficha.ESTILOS['calle'], texto)
        self.assertIn('- En medio, al centro: letrero azul marino.', texto)    # nada queda cerca: el lugar se dice en dos dimensiones
        self.assertNotIn('al fondo', texto.split('APARIENCIA')[0])

    def test_categorias_del_plano_de_la_app(self):
        p = plano_app(); cam = self.v['camaras']['pasillo_derecho']
        texto = toma.indicacion('pasillo_derecho', 'x', cam, self.vista('pasillo_derecho', p))
        self.assertIn('góndola (1D, cara derecha) con electrónico', texto)
        self.assertIn('pared derecha de panel ranurado con lentes, llaveros, bolsas', texto)
        aerea = toma.indicacion('cenital_fila2', 'x', self.v['camaras']['cenital_fila2'], self.vista('cenital_fila2', p))
        self.assertIn('góndola (2C) con decoración fiesta, blancos', aerea)     # desde arriba, las dos caras en una línea
        self.assertIn(ficha.ESTILOS['maqueta'], aerea)

    def test_avisos(self):
        vista = self.vista('pasillo_derecho')
        a = toma.avisos(vista, [], None)
        self.assertTrue(any('foto de referencia' in x for x in a)); self.assertTrue(any('plano.js' in x for x in a))
        self.assertFalse(any('sin medir' in x for x in a))
        peor = dict(vista, confianza={'alta': 0.4, 'media': 0.0, 'baja': 0.6}, sin_medir=[('frente del local, antes de las columnas', 0.6)])
        self.assertTrue(any(x.startswith('60 % de esta toma son zonas sin medir (frente del local') for x in toma.avisos(peor, ['r.jpg'], {})))


class Archivos(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='plano3d-'); self.addCleanup(shutil.rmtree, self.tmp)
        self._antes = {k: getattr(rutas, k) for k in ('DATOS', 'SALIDA', 'RENDERS', 'REFERENCIAS', 'TOMAS', 'VISTAS')}
        self.addCleanup(lambda: [setattr(rutas, k, v) for k, v in self._antes.items()])
        rutas.DATOS = self.tmp
        for k, sub in (('SALIDA', 'salida'), ('RENDERS', 'salida/renders'), ('REFERENCIAS', 'referencias'), ('TOMAS', 'tomas')):
            setattr(rutas, k, os.path.join(self.tmp, *sub.split('/'))); os.makedirs(getattr(rutas, k))
        rutas.VISTAS = os.path.join(rutas.SALIDA, 'vistas.json')

    def foto(self, nombre):
        with open(os.path.join(rutas.REFERENCIAS, nombre), 'wb') as f: f.write(b'jpg')

    def test_referencias_primero_las_de_la_camara(self):
        for n in ('general-entrada.jpg', 'pasillo_derecho-a.jpg', 'pasillo_derecho-b.jpg', 'notas.txt'): self.foto(n)
        nombres = lambda c, **k: [os.path.basename(r) for r in toma.buscar_referencias(c, **k)]
        self.assertEqual(nombres('pasillo_derecho'), ['pasillo_derecho-a.jpg', 'pasillo_derecho-b.jpg'])
        self.assertEqual(nombres('pasillo_derecho', maximo=3), ['pasillo_derecho-a.jpg', 'pasillo_derecho-b.jpg', 'general-entrada.jpg'])
        self.assertEqual(nombres('pasillo_central'), ['general-entrada.jpg'])
        self.assertEqual(nombres('fachada'), ['fachada-soledad.jpg'])              # la del sitio; nunca una del interior
        self.assertEqual(nombres('cuarto_125'), ['fachada-soledad.jpg', 'general-entrada.jpg'])

    def test_nombre_de_carpeta(self):
        self.assertEqual(toma.slug('¡Día de Reyes en El Dolarón!'), 'dia-de-reyes-en-el-dolaron')
        self.assertEqual(toma.slug('···'), 'toma')
        a = toma.carpeta_nueva('caja', 'Día de Reyes', hoy='2026-12-25'); b = toma.carpeta_nueva('caja', 'Día de Reyes', hoy='2026-12-25')
        self.assertEqual(os.path.basename(a), '2026-12-25-caja-dia-de-reyes'); self.assertEqual(os.path.basename(b), '2026-12-25-caja-dia-de-reyes-2')

    def test_formatos(self):
        self.assertEqual(toma.formato(720, 1280), 'vertical 9:16'); self.assertEqual(toma.formato(1080, 1350), 'vertical 4:5')
        self.assertEqual(toma.formato(1280, 720), 'horizontal 16:9'); self.assertEqual(toma.formato(930, 2600), 'vertical de 930 × 2600 px')

    def test_arma_la_carpeta_completa_sin_blender_cuando_el_render_esta_al_dia(self):
        v = recorte(); v['modelo'] = rutas.huella()
        with open(rutas.VISTAS, 'w', encoding='utf-8') as f: json.dump(v, f)
        with open(os.path.join(rutas.RENDERS, 'huellas.json'), 'w', encoding='utf-8') as f: json.dump({'pasillo_derecho_arcilla': rutas.huella()}, f)
        with open(os.path.join(rutas.RENDERS, 'pasillo_derecho_arcilla.png'), 'wb') as f: f.write(PNG_1X1)
        self.foto('general-entrada.jpg')
        salida = io.StringIO()
        with contextlib.redirect_stdout(salida): self.assertEqual(toma.main(['pasillo_derecho', 'La tienda de noche.', '--nombre', 'noche']), 0)
        (carpeta,) = os.listdir(rutas.TOMAS); ruta = os.path.join(rutas.TOMAS, carpeta)
        self.assertTrue(carpeta.endswith('-pasillo_derecho-noche'))
        self.assertEqual(sorted(os.listdir(ruta)), ['estructura.png', 'indicacion.txt', 'referencia-1.jpg', 'toma.json'])
        with open(os.path.join(ruta, 'toma.json'), encoding='utf-8') as f: datos = json.load(f)
        self.assertEqual(datos['imagenes'], ['estructura.png', 'referencia-1.jpg']); self.assertIsNone(datos['resultado'])
        with open(os.path.join(ruta, 'indicacion.txt'), encoding='utf-8') as f: texto = f.read()
        self.assertIn('IMAGEN 2 (referencia-1.jpg)', texto); self.assertIn('ESCENA: La tienda de noche.', texto)
        self.assertIn('Toma lista:', salida.getvalue())

    def test_un_render_viejo_no_cuenta_como_al_dia(self):
        v = recorte(); v['modelo'] = 'otra-version'
        with open(rutas.VISTAS, 'w', encoding='utf-8') as f: json.dump(v, f)
        self.assertFalse(toma.al_dia('pasillo_derecho', 'arcilla'))

    def test_camara_que_no_existe(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit): toma.main(['pasillo_que_no_existe', 'x'])


class PlanoDeLaApp(unittest.TestCase):
    """El modelo 3D y el Plano de la app (app/public/plano.js) describen el mismo local desde dos archivos.
    Si esta prueba falla, una medida cambió en uno y no en el otro: hay que cambiarla en los dos, o apuntar aquí por qué difieren."""

    # mueble o columna -> por qué se permite que no coincidan (todas son posiciones estimadas en los dos lados)
    DIFIEREN = {
        '3I': 'el modelo la dibuja de 2.40 m de largo y el Plano de 2.86; falta contar sus tramos',
        'rack-dama': 'posición estimada: 10 cm de diferencia a lo largo',
        'rack-caballero': 'posición estimada: 10 cm de diferencia a lo largo',
        'muebles': 'el Plano pone las exhibiciones delante de los tramos de pared del fondo; el modelo, pegadas al muro',
        'colchones': 'igual que «muebles»',
        'C6': 'el Plano la dibuja 0.3 m antes para que no quede dentro del mueble de la pared del fondo (#1220)',
    }
    TOLERANCIA = 0.05

    @classmethod
    def setUpClass(cls): cls.p = plano_app()

    def test_las_categorias_tienen_de_donde_salir(self):
        fx = {f['id']: f for f in self.p['FX']}
        for d in L.MUEBLES:
            if d['tipo'] == 'gondola': self.assertIn('faces', fx[d['id']], 'la góndola %s no tiene caras en plano.js' % d['id'])
        for mio, suyo in toma.EN_PLANO.items(): self.assertIn(mio, toma.MUEBLES); self.assertIn(suyo, fx)
        for i in toma.PARED_IZQ: self.assertIn(i, fx)
        self.assertTrue([f for f in fx.values() if f.get('right')])

    def test_el_salon_y_las_entradas_coinciden(self):
        s = self.p['SALON']
        for nombre, app, modelo in (('pared izquierda', s['x0'], L.X_IZQ), ('inicio del salón', s['y0'], L.Y_SALON0), ('línea de columnas', s['columnas'], L.Y_C),
                                    ('muro del fondo', s['y1'], L.FONDO_Y), ('pared derecha en la fachada', s['der0'], L.x_der(0)),
                                    ('pared derecha en el fondo', s['der1'], L.x_der(L.FONDO_Y))):
            self.assertAlmostEqual(app, modelo, delta=self.TOLERANCIA, msg='%s: plano.js %.3f, layout.py %.3f' % (nombre, app, modelo))
        for (a, b, _rotulo), vano in zip(self.p['PUERTAS'], (L.VANO_125, L.VANO_129)):
            self.assertAlmostEqual(a, vano['x0'], delta=self.TOLERANCIA); self.assertAlmostEqual(b, vano['x1'], delta=self.TOLERANCIA)

    def test_muebles_y_columnas_coinciden_salvo_lo_apuntado(self):
        fx = {f['id']: f for f in self.p['FX']}; cols = {c['n']: c for c in self.p['COLS']}; dif = {}
        for d in L.MUEBLES:
            f = fx.get(toma.EN_PLANO.get(d['id'], d['id']))
            if f: dif[d['id']] = max(abs(a - b) for a, b in zip((d['x0'], d['y0'], d['x1'], d['y1']), (f['x'], f['y'], f['x'] + f['w'], f['y'] + f['h'])))
        for n, xs0, xs1, ys0, ys1, _fuente in L.COLUMNAS:
            c = cols[n]
            dif[n] = max(abs(a - b) for a, b in zip((L.X_IZQ + (xs0 + xs1) / 2, L.Y_C + (ys0 + ys1) / 2, xs1 - xs0, ys1 - ys0), (c['x'], c['y'], c['w'], c['h'])))
        distintos = {k for k, v in dif.items() if v > self.TOLERANCIA}
        self.assertEqual(distintos - set(self.DIFIEREN), set(), 'layout.py y plano.js ya no coinciden en: %s'
                         % ', '.join('%s (%.2f m)' % (k, dif[k]) for k in sorted(distintos - set(self.DIFIEREN))))
        self.assertEqual(set(self.DIFIEREN) - distintos, set(), 'ya coinciden: quitarlos de DIFIEREN')


def guardar_recorte():
    with open(rutas.VISTAS, encoding='utf-8') as f: v = json.load(f)
    usados = sorted({r[0] for c in CAMARAS_RECORTE for r in v['camaras'][c]['rayos'] + v['camaras'][c]['asoma'] if r[0] >= 0})
    nuevo = {viejo: k for k, viejo in enumerate(usados)}
    cams = {}
    for c in CAMARAS_RECORTE:
        cam = dict(v['camaras'][c])
        cam['rayos'] = [[nuevo.get(r[0], -1)] + r[1:] for r in cam['rayos']]; cam['asoma'] = [[nuevo[r[0]]] + r[1:] for r in cam['asoma']]
        cams[c] = cam
    with open(RECORTE, 'w', encoding='utf-8') as f:
        json.dump({'modelo': v['modelo'], 'unidades': v['unidades'], 'objetos': [v['objetos'][i] for i in usados], 'camaras': cams}, f,
                  ensure_ascii=False, separators=(',', ':'))
    print('Recorte guardado: %s (%d KB)' % (RECORTE, os.path.getsize(RECORTE) // 1024))


if __name__ == '__main__':
    if '--recorte' in sys.argv: guardar_recorte()
    else: unittest.main()
