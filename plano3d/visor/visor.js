// Visor del plano 3D base de El Dolarón Soledad. Carga modelo.glb (exportado desde Blender) y ofrece vistas, capas y selección.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const lienzo = document.getElementById('c');
const estado = document.getElementById('estado');
const seleccion = document.getElementById('seleccion');
const sinAnimacion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const renderer = new THREE.WebGLRenderer({ canvas: lienzo, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const escena = new THREE.Scene();
escena.background = new THREE.Color(0xe9eef7);
const camara = new THREE.PerspectiveCamera(45, 1, 0.05, 400);
const control = new OrbitControls(camara, lienzo);
control.enableDamping = !sinAnimacion;
control.dampingFactor = 0.12;
control.minDistance = 0.3;
control.maxDistance = 90;

escena.add(new THREE.HemisphereLight(0xffffff, 0xaab4c6, 1.5));
escena.add(new THREE.AmbientLight(0xffffff, 0.55));
const sol = new THREE.DirectionalLight(0xffffff, 1.6);
sol.position.set(-12, 30, 18);
escena.add(sol);

// Vistas: nombre visible -> cámara del modelo (Cam_<clave>) o vista calculada.
const VISTAS = [
  ['Maqueta', 'maqueta_frente', false],
  ['Maqueta lateral', 'maqueta_lateral', false],
  ['Planta', 'planta', false],
  ['Entrada 129', 'entrada_129', true],
  ['Pasillo central', 'pasillo_central', true],
  ['Pasillo derecho', 'pasillo_derecho', true],
  ['Desde el fondo', 'desde_fondo', true],
  ['Hacia la calle', 'hacia_la_calle', true],
  ['Cuarto 125', 'cuarto_125', true],
  ['Fachada', 'fachada', false],
  ['Foto del 23 de octubre', 'foto_entrada_2026-10-23', true],
];
const camaras = {};          // clave -> { pos, dir, fov }
const capas = { techo: [], mercancia: [], contexto: [] };
const mallas = [];           // todas las mallas, para seleccionar
let centro = new THREE.Vector3(), tam = new THREE.Vector3();
let vuelo = null;

function capaDe(nombre) {
  if (nombre.startsWith('Techo_') || nombre.startsWith('Paneles_LED')) return 'techo';
  if (nombre.startsWith('Mercancia_')) return 'mercancia';
  if (nombre.startsWith('Banqueta_') || nombre.startsWith('Vecinos_')) return 'contexto';
  return null;
}

function confianza(fuente) {
  if (!fuente) return null;
  const medido = /^(FOTO|CINTA)/.test(fuente);
  const dudoso = /EST|por confirmar|Genérico|Volumen neutro|referencia/.test(fuente);
  if (medido && (dudoso || /PLANO|CLIP/.test(fuente))) return 'mixto';
  if (medido) return 'medido';
  if (dudoso) return 'estimado';
  return 'plano';
}
const ETIQUETA = { medido: 'Medido', mixto: 'Parte medida, parte estimada', plano: 'Del plano o video', estimado: 'Estimado' };
const COLOR = { medido: 0x1b7f3b, mixto: 0x7b55b8, plano: 0x1f5fa8, estimado: 0xd9730d };
const matConf = Object.fromEntries(Object.entries(COLOR).map(([k, c]) => [k, new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 })]));
const matNeutro = new THREE.MeshStandardMaterial({ color: 0xdfe4ec, roughness: 0.9 });

let raizModelo = null;
function objetoRaiz(o) {           // sube hasta el objeto exportado desde Blender (hijo directo de la escena del modelo)
  let n = o;
  while (n.parent && n.parent !== raizModelo) n = n.parent;
  return n;
}

new GLTFLoader().load('modelo.glb', (gltf) => {
  const raiz = gltf.scene;
  raizModelo = raiz;
  escena.add(raiz);
  raiz.updateMatrixWorld(true);
  for (const cam of gltf.cameras) {
    const nodo = cam.parent && cam.parent.name.startsWith('Cam_') ? cam.parent : cam;
    const clave = nodo.name.replace(/^Cam_/, '').replace(/_Orientation$/, '');
    camaras[clave] = { pos: cam.getWorldPosition(new THREE.Vector3()), dir: cam.getWorldDirection(new THREE.Vector3()), fov: cam.isPerspectiveCamera ? cam.fov : 40 };
  }
  raiz.traverse((o) => {
    if (!o.isMesh) return;
    const dueno = objetoRaiz(o);
    o.userData.dueno = dueno;
    o.userData.matOriginal = o.material;
    for (const m of [].concat(o.material)) if (m.transparent) m.depthWrite = false;
    const capa = capaDe(dueno.name) || capaDe(o.name);
    if (capa) capas[capa].push(o);
    o.userData.capa = capa;
    mallas.push(o);
  });
  const caja = new THREE.Box3();
  for (const o of mallas) if (o.userData.capa !== 'contexto') caja.expandByObject(o);
  caja.getCenter(centro); caja.getSize(tam);
  aplicarCapas();
  crearBotones();
  irA('maqueta_frente', true);
  estado.hidden = true;
}, undefined, () => { estado.textContent = 'No se pudo cargar el modelo. Vuelve a abrir la página.'; });

// ---------- capas ----------
const botones = { techo: document.getElementById('capa-techo'), mercancia: document.getElementById('capa-mercancia'), contexto: document.getElementById('capa-contexto'), confianza: document.getElementById('capa-confianza') };
const encendida = (k) => botones[k].getAttribute('aria-pressed') === 'true';
function fijar(k, v) { botones[k].setAttribute('aria-pressed', String(v)); }
function aplicarCapas() {
  for (const k of ['techo', 'mercancia', 'contexto']) for (const o of capas[k]) o.visible = encendida(k);
  const porConfianza = encendida('confianza');
  for (const o of mallas) {
    if (!porConfianza) { o.material = o.userData.matOriginal; continue; }
    const c = confianza(o.userData.dueno.userData.fuente);
    o.material = o.userData.capa === 'mercancia' ? matNeutro : (c ? matConf[c] : matNeutro);
  }
}
for (const k of Object.keys(botones)) botones[k].addEventListener('click', () => { fijar(k, !encendida(k)); aplicarCapas(); });

// ---------- vistas ----------
function crearBotones() {
  const cont = document.getElementById('vistas');
  for (const [texto, clave] of VISTAS) {
    if (clave !== 'planta' && !camaras[clave]) continue;
    const b = document.createElement('button');
    b.className = 'ficha'; b.textContent = texto; b.dataset.vista = clave; b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => irA(clave));
    cont.appendChild(b);
  }
}
function irA(clave, inmediato) {
  const interior = (VISTAS.find((v) => v[1] === clave) || [])[2];
  fijar('techo', !!interior); fijar('contexto', clave === 'fachada'); aplicarCapas();
  const aspecto = camara.aspect;
  let pos, obj, fov;
  if (clave === 'planta') {
    fov = 30;
    const alto = Math.max(tam.z / 2 / Math.tan(THREE.MathUtils.degToRad(fov / 2)), tam.x / 2 / Math.tan(THREE.MathUtils.degToRad(fov / 2)) / aspecto) * 1.08;
    obj = new THREE.Vector3(centro.x, 0, centro.z); pos = new THREE.Vector3(centro.x, alto, centro.z + 0.02);
  } else {
    const c = camaras[clave];
    pos = c.pos.clone();
    const lejos = clave.startsWith('maqueta') ? pos.distanceTo(centro) : (clave === 'fachada' ? 9 : 4);
    obj = pos.clone().addScaledVector(c.dir, lejos);
    fov = clave.startsWith('maqueta') ? (aspecto < 0.8 ? 62 : 40) : (aspecto < 1 ? Math.min(c.fov, 88) : 58);
    if (clave.startsWith('maqueta') && aspecto < 0.8) pos.addScaledVector(c.dir, -6);
  }
  for (const b of document.querySelectorAll('#vistas .ficha')) b.setAttribute('aria-pressed', String(b.dataset.vista === clave));
  if (inmediato || sinAnimacion) { camara.position.copy(pos); control.target.copy(obj); camara.fov = fov; camara.updateProjectionMatrix(); control.update(); vuelo = null; return; }
  vuelo = { t0: performance.now(), dur: 700, p0: camara.position.clone(), o0: control.target.clone(), f0: camara.fov, p1: pos, o1: obj, f1: fov };
}

// ---------- selección ----------
const rayo = new THREE.Raycaster();
let abajo = null;
lienzo.addEventListener('pointerdown', (e) => { abajo = [e.clientX, e.clientY]; vuelo = null; });
lienzo.addEventListener('pointerup', (e) => {
  if (!abajo || Math.hypot(e.clientX - abajo[0], e.clientY - abajo[1]) > 5) return;
  const r = lienzo.getBoundingClientRect();
  rayo.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camara);
  const toque = rayo.intersectObjects(mallas.filter((o) => o.visible), false).find((h) => h.object.userData.capa !== 'mercancia') ;
  if (!toque) return;
  const d = toque.object.userData.dueno, fuente = d.userData.fuente || '', c = confianza(fuente);
  seleccion.replaceChildren();
  const titulo = document.createElement('strong'); titulo.textContent = d.name.replace(/_/g, ' ');
  seleccion.appendChild(titulo);
  if (c) { const p = document.createElement('span'); p.className = 'pastilla ' + c; p.textContent = ETIQUETA[c]; seleccion.appendChild(p); }
  const s = document.createElement('span'); s.textContent = fuente ? 'Fuente: ' + fuente : 'Sin fuente registrada.'; seleccion.appendChild(s);
});

// ---------- ciclo ----------
function ajustar() {
  const w = lienzo.clientWidth, h = lienzo.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false); camara.aspect = w / h; camara.updateProjectionMatrix();
}
new ResizeObserver(ajustar).observe(lienzo.parentElement);
ajustar();
renderer.setAnimationLoop((t) => {
  if (vuelo) {
    const k = Math.min(1, (t - vuelo.t0) / vuelo.dur), s = k * k * (3 - 2 * k);
    camara.position.lerpVectors(vuelo.p0, vuelo.p1, s); control.target.lerpVectors(vuelo.o0, vuelo.o1, s);
    camara.fov = vuelo.f0 + (vuelo.f1 - vuelo.f0) * s; camara.updateProjectionMatrix();
    if (k >= 1) vuelo = null;
  }
  control.update();
  renderer.render(escena, camara);
});
