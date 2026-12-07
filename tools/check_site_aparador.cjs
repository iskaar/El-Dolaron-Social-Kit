// Run: node tools/check_site_aparador.cjs
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");
const script = readFileSync(join(__dirname, "../site/public/aparador.js"), "utf8");

class Nodo {
  constructor(tag) {
    this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {};
    this.hidden = false; this.textContent = ""; this.tabIndex = 0; this.classes = new Set();
    this.classList = {
      add: (v) => this.classes.add(v),
      remove: (v) => this.classes.delete(v),
      toggle: (v) => (this.classes.has(v) ? (this.classes.delete(v), false) : (this.classes.add(v), true)),
    };
  }
  append(...xs) { this.children.push(...xs); }
  replaceChildren(...xs) { this.children = xs; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(k, fn) { this.listeners[k] = fn; }
  querySelector(sel) { return sel === ".showcase-fallback" ? this.fallback : null; }
}

const pieza = (n, extra = {}) => ({
  nombre: `Pieza ${n}`, marca: "Nike", categoria: "ropa", codigo: `ED-${n}`,
  precio: 15000, precio_lista: 30000,
  foto: `https://x.test/foto/${n}.jpg`, recorte: `https://x.test/recorte/${n}.webp`, ...extra,
});

function correr({ paginas, reduced = false }) {
  const urls = [];
  const eventos = [];
  const stage = new Nodo("div");
  stage.fallback = new Nodo("img");
  const track1 = new Nodo("div");
  const track2 = new Nodo("div");
  const pauseBtn = new Nodo("button");
  const modulo = { exports: {} };
  runInNewContext(script, {
    module: modulo, location: { search: "" }, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    Intl, Promise, JSON, Math, Number, Array, Set,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    Image: class extends Nodo { constructor() { super("img"); } },
    matchMedia: () => ({ matches: reduced }),
    document: {
      getElementById: (id) => ({ "showcase-stage": stage, "lane-track-1": track1, "lane-track-2": track2, "toggle-motion": pauseBtn })[id] || null,
      createElement: (t) => new Nodo(t),
      dispatchEvent: (ev) => eventos.push(ev),
    },
    fetch: async (url) => {
      urls.push(String(url));
      const data = paginas[urls.length - 1] || { piezas: [], hay_mas: false, siguiente: null };
      return { ok: true, json: async () => data };
    },
  });
  return modulo.exports.hecho.then((res) => ({ res, urls, eventos, stage, track1, track2, pauseBtn, exports: modulo.exports }));
}

(async () => {
  const p1 = Array.from({ length: 6 }, (_, i) => pieza(i + 1));
  const p2 = Array.from({ length: 4 }, (_, i) => pieza(i + 7));
  const ok = await correr({ paginas: [{ piezas: p1, hay_mas: true, siguiente: "c1" }, { piezas: p2, hay_mas: false, siguiente: null }] });
  assert.equal(ok.exports.precio(15000), "$150");
  assert.equal(ok.exports.porcentajeAhorro({ precio: 15000, precio_lista: 30000 }), 50);
  assert.equal(ok.urls.length, 2);
  assert.equal(new URL(ok.urls[0]).searchParams.get("recorte"), "1");
  assert.equal(new URL(ok.urls[1]).searchParams.get("despues"), "c1");
  assert.equal(ok.res.carril1.length, 5);
  assert.equal(ok.res.carril2.length, 5);
  // Duplica para bucle continuo CSS, con clones marcados aria-hidden
  assert.equal(ok.track1.children.length, 10);
  assert.equal(ok.track1.children[0].attrs["aria-hidden"], undefined);
  assert.equal(ok.track1.children[5].attrs["aria-hidden"], "true");
  assert.equal(ok.track1.children[5].tabIndex, -1);
  assert.ok(ok.stage.classes.has("listo"));
  assert.equal(ok.stage.fallback.hidden, true);
  // Clic en tarjeta dispara dolaron:ver-pieza
  ok.track1.children[0].listeners.click();
  const ver = ok.eventos.find((e) => e.type === "dolaron:ver-pieza");
  assert.equal(ver.detail.pieza.codigo, "ED-1");
  // Botón de pausa alterna .paused y aria-pressed
  ok.pauseBtn.listeners.click();
  assert.ok(ok.stage.classes.has("paused"));
  assert.equal(ok.pauseBtn.attrs["aria-pressed"], "true");
  ok.pauseBtn.listeners.click();
  assert.ok(!ok.stage.classes.has("paused"));
  assert.equal(ok.pauseBtn.attrs["aria-pressed"], "false");

  // Con prefers-reduced-motion no duplica y oculta el botón de pausa
  const red = await correr({ paginas: [{ piezas: p1, hay_mas: false, siguiente: null }], reduced: true });
  assert.equal(red.track1.children.length, 3);
  assert.equal(red.pauseBtn.hidden, true);

  // Con pocas piezas (< 6) mantiene el respaldo intacto
  const pocas = await correr({ paginas: [{ piezas: [pieza(1), pieza(2)], hay_mas: false, siguiente: null }, { piezas: [pieza(1), pieza(2)] }] });
  assert.equal(pocas.res, null);
  assert.equal(pocas.stage.fallback.hidden, false);
  assert.ok(!pocas.stage.classes.has("listo"));

  console.log("Validated aparador: recorte=1 pagination, 2 lanes with aria-hidden clones, pause control, reduced-motion and fallback");
})().catch((err) => { console.error(err); process.exitCode = 1; });
