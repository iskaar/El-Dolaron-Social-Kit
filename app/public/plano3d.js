/**
 * Vista 3D del plano del local (Issue #1222): la misma tienda de plano.js, levantada con la altura de cada mueble.
 * No trae medidas propias: pisos, muros, columnas, muebles y letreros salen de plano.js, así el 2D y el 3D no se separan.
 * three.js 0.185.1 (MIT) va en public/vendor/ y no por CDN, igual que las otras librerías; /plano la carga solo al pedir
 * esta vista. Excepción de dependencia autorizada por Isaac el 25/12/2026 (AGENTS.md).
 */
import * as THREE from '/vendor/three.module.min.js';
import { OrbitControls } from '/vendor/three-OrbitControls.js';
import { FX, FAM, COLS, PUERTAS, PISOS, MUROS, PROBADOR, ROTULOS, NIVEL, SALON, altoDe, pisoDe, numerosDe, muebleDe } from '/plano.js';

const TECHO = NIVEL.salon + 2.57;   // alto del salón (cinta): hasta ahí suben muros y columnas
const CENTRO = [3.4, 9.3];          // centro del local en el plano, hacia donde mira la cámara
const MIRADA = new THREE.Vector3(0.3, 1.25, 1).normalize();   // desde la calle, arriba y un poco a la derecha
const COLOR_PISO = { cuarto: '#FFFFFF', acceso: '#FFFFFF', escalon: '#D5DDE8', salon: '#FFFFFF', muro: '#E3E8F0', almacen: '#E3E8F0', oficina: '#E3E8F0', probador: '#E3E8F0' };

/** Punto del plano (x hacia la derecha, y hacia el fondo, z hacia arriba) en el espacio de three (Y arriba, fondo hacia −Z). */
const P = (x, y, z = 0) => new THREE.Vector3(x, z, -y);
const dentro = ([px, py], pol) => {
  let d = false;
  for (let i = 0, j = pol.length - 1; i < pol.length; j = i++) {
    const [xi, yi] = pol[i], [xj, yj] = pol[j];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) d = !d;
  }
  return d;
};
/** La zona del local donde cae un punto del plano (null = fuera: calle o vecino). */
const zonaDe = (p) => Object.keys(PISOS).find((z) => dentro(p, PISOS[z])) ?? null;

/** Textura con texto o con la insignia de un letrero; three la vuelve a subir cuando se redibuja. */
function lienzoDe(ancho, alto) {
  const c = document.createElement('canvas');
  c.width = ancho; c.height = alto;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return { c, g: c.getContext('2d'), t };
}

/**
 * Levanta la vista 3D en `lienzo` (dentro de `escenario`, que da el tamaño) con la misma interfaz que crearPlano:
 * { resaltar(nums), colorear(n => color|null), marcar(mueble|null), enfocar(n), ajustar(), rotular() }.
 * `alTocar(mueble, cara)` se llama al tocar un mueble sin arrastrar. Lanza si el dispositivo no tiene WebGL.
 */
export function crearPlano3D(escenario, lienzo, alTocar) {
  const css = getComputedStyle(document.documentElement);
  const tono = (v, omision) => css.getPropertyValue(v).trim() || omision;
  const AZUL = tono('--azul', '#16366B'), ROJO = tono('--rojo', '#D72B32'), AMARILLO = tono('--amarillo', '#FFD447'), TINTA = tono('--tinta', '#1B2430'), GRIS = tono('--gris', '#5b6478');

  const renderer = new THREE.WebGLRenderer({ canvas: lienzo, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const escena = new THREE.Scene();
  escena.background = new THREE.Color('#F1F4F8');
  escena.add(new THREE.HemisphereLight('#FFFFFF', '#B9C2CF', 2.1));
  const sol = new THREE.DirectionalLight('#FFFFFF', 1.5);
  sol.position.copy(P(-6, -12, 18));
  escena.add(sol);
  const camara = new THREE.PerspectiveCamera(38, 1, 0.1, 300);
  const control = new OrbitControls(camara, lienzo);
  control.maxPolarAngle = Math.PI / 2 - 0.06;   // no bajar del piso
  control.minDistance = 2.5; control.maxDistance = 90;

  let pendiente = false;
  const pintar = () => {
    if (pendiente) return;
    pendiente = true;
    requestAnimationFrame(() => { pendiente = false; renderer.render(escena, camara); });
  };
  control.addEventListener('change', pintar);

  const mate = (color, extra = {}) => new THREE.MeshLambertMaterial({ color, ...extra });
  const bloque = (x, y, w, h, z0, z1, material) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, z1 - z0, h), material);
    m.position.copy(P(x + w / 2, y + h / 2, (z0 + z1) / 2));
    escena.add(m);
    return m;
  };
  /** Un polígono del plano levantado de z0 a z1. */
  const prisma = (pol, z0, z1, material) => {
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pol.map(([x, y]) => new THREE.Vector2(x, y))), { depth: z1 - z0, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);   // (x, y, z) -> (x, z, -y)
    g.translate(0, z0, 0);
    const m = new THREE.Mesh(g, material);
    escena.add(m);
    return m;
  };
  /** Texto acostado en el piso, legible desde la calle. `alto` es la altura de la letra en metros. */
  const rotuloDePiso = (texto, x, y, z, alto, color = GRIS) => {
    const px = 64, fuente = `700 ${px}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    const medida = document.createElement('canvas').getContext('2d');
    medida.font = fuente;
    const ancho = Math.ceil(medida.measureText(texto).width) + 16;
    const { g, t } = lienzoDe(ancho, px + 24);
    g.font = fuente; g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(texto, ancho / 2, (px + 24) / 2);
    const k = alto / px;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(ancho * k, (px + 24) * k), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.position.copy(P(x, y, z + 0.012));
    escena.add(m);
  };

  /* ---------- la tienda ---------- */
  bloque(-3, -2, 13.5, 2, -0.05, 0, mate('#D9DFE8'));   // banqueta
  rotuloDePiso('BANQUETA · CALLE', 3.4, -1.45, 0, 0.3);
  for (const zona in PISOS) prisma(PISOS[zona], 0, zona === 'muro' ? TECHO : NIVEL[zona], mate(COLOR_PISO[zona]));
  for (const [texto, x, y, letra] of ROTULOS) rotuloDePiso(texto, x, y, NIVEL[zonaDe([x, y])] ?? 0, letra / 20);

  // Muros de una sola cara, mirando hacia adentro: el que queda entre la cámara y la tienda no estorba.
  const pared = mate('#E6EAF1'), paredInterior = mate('#E6EAF1', { side: THREE.DoubleSide });
  const cumbrera = [];
  for (const tramo of MUROS) {
    for (let i = 0; i + 1 < tramo.length; i++) {
      const [ax, ay] = tramo[i], [bx, by] = tramo[i + 1];
      const largo = Math.hypot(bx - ax, by - ay), nx = -(by - ay) / largo, ny = (bx - ax) / largo;   // normal a la izquierda del tramo
      const medio = [(ax + bx) / 2, (ay + by) / 2];
      const izq = zonaDe([medio[0] + nx * 0.05, medio[1] + ny * 0.05]), der = zonaDe([medio[0] - nx * 0.05, medio[1] - ny * 0.05]);
      // Los vértices van en el orden que deja la cara de frente al lado de adentro.
      const [p, q] = izq ? [[ax, ay], [bx, by]] : [[bx, by], [ax, ay]];
      const g = new THREE.BufferGeometry().setFromPoints([P(...q, 0), P(...p, 0), P(...p, TECHO), P(...q, 0), P(...p, TECHO), P(...q, TECHO)]);
      g.computeVertexNormals();
      escena.add(new THREE.Mesh(g, izq && der ? paredInterior : pared));
      cumbrera.push(P(ax, ay, TECHO), P(bx, by, TECHO));
    }
  }
  // El contorno a la altura del techo deja ver la forma del local aunque el muro de enfrente no se pinte.
  escena.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(cumbrera), new THREE.LineBasicMaterial({ color: AZUL })));

  // Entradas y puerta del probador: una franja amarilla en el piso, como la raya del dibujo 2D.
  for (const [a, b, texto] of PUERTAS) {
    const z = NIVEL[zonaDe([(a + b) / 2, 0.1])] ?? 0;
    bloque(a, -0.06, b - a, 0.16, 0, z + 0.02, mate(AMARILLO));
    rotuloDePiso(texto, (a + b) / 2, -0.5, 0, 0.26, AZUL);
  }
  bloque(SALON.x0 - 0.05, PROBADOR[0], 0.14, PROBADOR[1] - PROBADOR[0], NIVEL.salon, NIVEL.salon + 0.03, mate(AMARILLO));

  for (const c of COLS) {
    bloque(c.x - c.w / 2, c.y - c.h / 2, c.w, c.h, NIVEL.salon, TECHO, mate(ROJO));
    const { g, t } = lienzoDe(128, 64);
    g.font = '800 44px system-ui, -apple-system, "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 8; g.strokeStyle = '#FFFFFF'; g.strokeText(c.n, 64, 34);
    g.fillStyle = ROJO; g.fillText(c.n, 64, 34);
    const nombre = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true }));
    nombre.position.copy(P(c.x, c.y, TECHO + 0.28));
    nombre.scale.set(0.8, 0.4, 1);
    escena.add(nombre);
  }

  /* ---------- muebles y letreros ---------- */
  const piezas = [];      // mallas que se pueden tocar: userData = { f, cara }
  const mallas = {};      // id del mueble -> sus mallas
  const insignias = {};   // letrero -> { sprite, lienzo, color, resaltada }
  const dibujarInsignia = (n) => {
    const { lienzo: { g, t }, color, resaltada } = insignias[n];
    g.clearRect(0, 0, 128, 128);
    g.beginPath(); g.arc(64, 64, 54, 0, Math.PI * 2);
    g.fillStyle = color ?? '#FFFFFF'; g.fill();
    g.lineWidth = resaltada ? 14 : 7; g.strokeStyle = resaltada ? ROJO : TINTA; g.stroke();
    g.font = '800 62px system-ui, -apple-system, "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = color ? '#FFFFFF' : TINTA;
    g.fillText(String(n), 64, 68);
    t.needsUpdate = true;
  };
  const insignia = (n, x, y, z) => {
    const lienzoN = lienzoDe(128, 128);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: lienzoN.t, transparent: true, depthTest: false }));   // se ve aunque lo tape una columna
    sprite.renderOrder = 4;
    sprite.position.copy(P(x, y, z));
    sprite.scale.setScalar(0.62);
    escena.add(sprite);
    insignias[n] = { sprite, lienzo: lienzoN, color: null, resaltada: false };
    dibujarInsignia(n);
  };
  for (const f of FX) {
    const base = NIVEL[pisoDe(f)], tope = base + altoDe(f), nums = numerosDe(f);
    if (f.ghost) {   // mueble por definir: solo su silueta
      mallas[f.id] = [bloque(f.x, f.y, f.w, f.h, base, tope, mate('#9AA7B8', { transparent: true, opacity: 0.3, depthWrite: false }))];
    } else if (f.faces) {   // góndola: una mitad por cara, con el color de su primera categoría
      mallas[f.id] = [f.faces.izq, f.faces.der].map((cats, cara) => {
        const m = bloque(f.x + cara * f.w / 2, f.y, f.w / 2, f.h, base, tope, mate(FAM[cats[0].f].c));
        m.userData = { f, cara };
        return m;
      });
    } else {
      mallas[f.id] = [bloque(f.x, f.y, f.w, f.h, base, tope, mate(FAM[f.fam].c))];
      mallas[f.id][0].userData = { f, cara: 0 };
    }
    if (!f.ghost) piezas.push(...mallas[f.id]);
    // Los letreros flotan sobre el frente del mueble; los de una góndola, uno sobre cada cara.
    const largo = f.h > f.w * 1.4;
    if (nums.length === 2) { insignia(nums[0], f.x - 0.06, f.y + 0.3, tope + 0.36); insignia(nums[1], f.x + f.w + 0.06, f.y + 0.3, tope + 0.36); }
    else if (nums.length === 1) insignia(nums[0], largo ? f.x + f.w / 2 : f.x + 0.3, largo ? f.y + 0.3 : f.y + f.h / 2, tope + 0.36);
  }
  const marco = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: ROJO, depthTest: false }));
  marco.renderOrder = 5; marco.visible = false;
  escena.add(marco);

  /* ---------- lo que la pantalla pide ---------- */
  const resaltar = (lista) => {
    const sel = lista && new Set(lista);
    for (const f of FX) {
      if (f.ghost) continue;
      const apagado = !!sel && !numerosDe(f).some((n) => sel.has(n));
      for (const m of mallas[f.id]) {
        m.material.transparent = apagado; m.material.opacity = apagado ? 0.16 : 1; m.material.depthWrite = !apagado; m.material.needsUpdate = true;
      }
    }
    for (const n in insignias) {
      const i = insignias[n], on = !!sel?.has(Number(n));
      i.resaltada = on;
      i.sprite.scale.setScalar(on ? 0.95 : 0.62);
      i.sprite.material.opacity = sel && !on ? 0.3 : 1;
      i.sprite.renderOrder = on ? 6 : 4;   // el buscado, encima de los demás
      dibujarInsignia(n);
    }
    pintar();
  };
  const colorear = (colorDe) => {
    for (const n in insignias) { insignias[n].color = colorDe(Number(n)); dibujarInsignia(n); }
    pintar();
  };
  const marcar = (f) => {
    marco.visible = !!f;
    if (f) {
      marco.geometry.dispose();
      marco.geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(f.w + 0.08, altoDe(f) + 0.08, f.h + 0.08));
      marco.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, NIVEL[pisoDe(f)] + altoDe(f) / 2));
    }
    pintar();
  };
  const medir = () => {
    const r = escenario.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    renderer.setSize(r.width, r.height, false);
    camara.aspect = r.width / r.height;
    camara.updateProjectionMatrix();
    return true;
  };
  /** Pone la cámara mirando a `objetivo` desde `direccion`, a la distancia en que caben todos los `puntos`. */
  const encuadrar = (objetivo, direccion, puntos) => {
    control.target.copy(objetivo);
    let cerca = 2, lejos = 150;
    for (let i = 0; i < 18; i++) {
      const d = (cerca + lejos) / 2;
      camara.position.copy(objetivo).addScaledVector(direccion, d);
      camara.lookAt(objetivo);
      camara.updateMatrixWorld();
      const cabe = puntos.every((p) => { const v = p.clone().project(camara); return Math.abs(v.x) <= 0.92 && Math.abs(v.y) <= 0.92 && v.z < 1; });
      if (cabe) lejos = d; else cerca = d;
    }
    camara.position.copy(objetivo).addScaledVector(direccion, lejos);
    control.update();
    pintar();
  };
  const esquinas = (x0, y0, x1, y1, z0, z1) => [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [z0, z1].map((z) => P(x, y, z))));
  const ajustar = () => {
    if (!medir()) return;
    encuadrar(P(...CENTRO, 1), MIRADA, esquinas(-0.8, -1.2, SALON.der(SALON.y1) + 0.2, SALON.y1 + 2.2, 0, TECHO));
  };
  const enfocar = (n) => {
    const m = muebleDe(n);
    if (!m || !medir()) return;
    const { f } = m, z = NIVEL[pisoDe(f)];
    const direccion = camara.position.clone().sub(control.target).normalize();
    encuadrar(P(f.x + f.w / 2, f.y + f.h / 2, z + altoDe(f) / 2), direccion, esquinas(f.x - 2.2, f.y - 2.2, f.x + f.w + 2.2, f.y + f.h + 2.2, z, z + 2.4));
  };

  const acercar = (k) => {
    camara.position.sub(control.target).multiplyScalar(k).add(control.target);
    control.update();
    pintar();
  };
  escenario.querySelector('[data-zoom="in"]')?.addEventListener('click', () => { if (!lienzo.hidden) acercar(1 / 1.3); });
  escenario.querySelector('[data-zoom="out"]')?.addEventListener('click', () => { if (!lienzo.hidden) acercar(1.3); });

  // Un toque sin arrastre elige el mueble que está debajo; arrastrar gira y pellizcar acerca (OrbitControls).
  const rayo = new THREE.Raycaster();
  let toque = null;
  lienzo.addEventListener('pointerdown', (e) => { toque = e.isPrimary ? { x: e.clientX, y: e.clientY } : null; });
  lienzo.addEventListener('pointerup', (e) => {
    const inicio = toque;
    toque = null;
    if (!inicio || !e.isPrimary || Math.abs(e.clientX - inicio.x) + Math.abs(e.clientY - inicio.y) > 6) return;
    const r = lienzo.getBoundingClientRect();
    rayo.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camara);
    const dato = rayo.intersectObjects(piezas, false)[0]?.object.userData;
    if (dato) alTocar(dato.f, dato.cara);
  });
  lienzo.addEventListener('pointercancel', () => { toque = null; });
  window.addEventListener('resize', () => { if (!lienzo.hidden && medir()) pintar(); });
  // Un teléfono puede quitarle el contexto gráfico a la pestaña al mandarla al fondo; three lo recupera y aquí se vuelve a pintar.
  lienzo.addEventListener('webglcontextrestored', pintar);

  return { resaltar, colorear, marcar, enfocar, ajustar, rotular: () => {} };
}
