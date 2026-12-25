"""Ficha fija de apariencia de El Dolarón Soledad: lo que la IA no debe inventar.

El modelo 3D da la geometría; esta ficha da los materiales. Cada entrada describe un tipo de elemento con lo que se
ve en las fotos reales (la del 23/10/2026 desde la entrada y la de fachada del sitio). `toma.py` mete en la
indicación solo las entradas de lo que aparece en esa toma.

Si la tienda cambia (pintura, piso, muebles), se corrige aquí y vale para todas las tomas siguientes.
Solo biblioteca estándar.
"""

# tipo -> texto. El orden de este diccionario es el orden en la indicación: primero la arquitectura.
APARIENCIA = {
    'piso_salon': 'Piso del salón: loseta cerámica blanca brillante de 30 cm con junta gris clara; refleja las luces del techo.',
    'franja': 'En el piso, a la altura de las primeras columnas: una franja de duela cerámica color café, de una sola hilada (piezas de 18 × 55 cm), que cruza de pared a pared.',
    'piso_frente': 'Piso del frente (entradas y zona antes de las columnas): loseta blanca de 33 cm.',
    'techo': 'Techo liso y blanco, sin trabes ni plafón de retícula, con paneles LED redondos empotrados (22 cm) en hileras regulares. Luz blanca, fría y pareja.',
    'muros': 'Muros lisos pintados de blanco.',
    'columna': 'Columnas cuadradas blancas, de piso a techo, sin recubrimiento.',
    'arco': 'En la pared del fondo, a la derecha: un vano con arco de medio punto de ladrillo rojo aparente (1 m de ancho, 2.2 m de alto). El ladrillo queda a la vista: no va pintado de blanco.',
    'probador': 'En la pared izquierda: puerta del probador con marco blanco y vidrio.',
    'pared_derecha': 'Pared derecha: panel ranurado blanco con ranuras horizontales oscuras cada 7.5 cm, de 0.7 a 2.4 m de altura, sobre un zócalo blanco liso. La mercancía cuelga de ganchos y hay repisas de madera clara en la parte alta.',
    'cubos': 'Junto a la pared derecha, al frente: organizador de cubos de plástico translúcido con uniones negras (5 × 5 cubos, 1.85 m de alto), con peluches.',
    'riel_ropa': 'Pared izquierda: rieles metálicos con ropa colgada en ganchos, en dos niveles.',
    'gondola': 'Góndolas: metálicas blancas de 1.36 m de alto, con respaldo perforado, tres entrepaños por lado y una cabecera con repisas del lado de la entrada.',
    'botadero': 'Botaderos: mesas bajas blancas (0.9 m) con mercancía a granel.',
    'rack_ropa': 'Racks de ropa blancos de 1.5 m de alto, con prendas colgadas.',
    'caja': 'Mostrador de caja blanco y sencillo, con una pantalla.',
    'vitrina_mural': 'Vitrina mural con marco blanco y entrepaños de vidrio.',
    'vitrina_acceso': 'En las entradas: vitrinas murales con marco blanco y vidrio, sobre un zócalo blanco.',
    'exhibidor_bajo': 'Al fondo del salón: exhibición baja de muebles y colchones.',
    'estante_negro': 'Estante metálico negro de cinco niveles y 1.3 m de alto.',
    'fachada': 'Fachada: muro pintado de blanco con dos entradas rectangulares; adentro se ve la tienda iluminada.',
    'letrero': 'Letrero de la fachada: rectángulo horizontal azul marino de 6 × 1.2 m, con cuatro lámparas negras de brazo arriba. Déjalo liso, sin letras ni logotipo: el logo real se monta después en edición.',
    'cortinas': 'Arriba de cada entrada: cortina metálica enrollada, de color claro.',
    'banqueta': 'Banqueta de concreto y calle. Cada entrada tiene escalones de loseta blanca.',
    'vecinos': 'Los locales vecinos son volúmenes neutros en el modelo: píntalos como fachadas sencillas de una calle del centro, sin letreros legibles.',
}

# Tipos cuyo aspecto NO está confirmado con una foto: el texto de arriba es un relleno razonable y `toma.py` lo avisa.
SIN_CONFIRMAR = {'caja', 'vitrina_mural', 'exhibidor_bajo', 'botadero'}

# Cómo se nombra cada tipo en la lista «lo que se ve en esta toma».
NOMBRE = {
    'gondola': 'góndola', 'botadero': 'botadero', 'rack_ropa': 'rack de ropa', 'riel_ropa': 'rieles de la pared izquierda',
    'caja': 'mostrador de caja', 'vitrina_mural': 'vitrina mural', 'vitrina_acceso': 'vitrina de la entrada',
    'exhibidor_bajo': 'exhibición baja', 'estante_negro': 'estante metálico negro', 'pared_derecha': 'pared derecha de panel ranurado',
    'cubos': 'organizador de cubos', 'columna': 'columna', 'arco': 'arco de ladrillo', 'probador': 'puerta del probador',
    'letrero': 'letrero azul marino', 'cortinas': 'cortinas metálicas enrolladas',
}

ESTILOS = {
    'celular': 'Foto tomada con celular en gran angular, a la altura de los ojos. Luz interior fría y pareja. Natural y un poco imperfecta, sin aspecto de render ni de ilustración.',
    'seguridad': 'Cuadro de una cámara de seguridad fija instalada en una esquina alta: gran angular, vista en picada, imagen algo plana, con ruido de sensor y colores apagados. Sin fecha, hora ni otros textos sobre la imagen: se agregan después en edición.',
    'maqueta': 'Vista desde arriba de la tienda sin techo, como una maqueta fotorrealista iluminada desde arriba. Todo nítido, sin deformación de lente.',
    'calle': 'Foto de calle tomada con celular, de día, con luz natural. Natural y un poco imperfecta, sin aspecto de render.',
}


def estilo_de(camara):
    """El estilo que le toca a una cámara por su nombre; se puede cambiar con --estilo."""
    if camara.startswith('seguridad'): return 'seguridad'
    if camara.startswith(('cenital', 'planta', 'maqueta')): return 'maqueta'
    if camara == 'fachada': return 'calle'
    return 'celular'


# Reglas de toda imagen. Son la propuesta de trabajo mientras Isaac no fije otras (Issue #1224): la IA pone ambiente,
# no producto ni precios ni personas reconocibles.
REGLAS = [
    'No muevas, agregues ni quites muros, columnas, muebles ni luces.',
    'Sin texto legible inventado, sin precios y sin logotipos ni marcas reconocibles en la mercancía.',
    'Sin marcas de agua.',
]
REGLA_SIN_PERSONAS = 'Sin personas.'
REGLA_CON_PERSONAS = 'Personas solo como las pide la escena. Ninguna persona real reconocible.'
