// node --test src/sistema.test.ts
// Hoja compartida de la app (#1319): tokens iguales a los del sitio, contraste AA y que llegue a cada pantalla que la usa. Reglas: DESIGN.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { permitidaParaVendedor } from './worker.ts';

const css = readFileSync('public/sistema.css', 'utf8');
const sitio = readFileSync('../site/public/styles.css', 'utf8');
const raiz = (hoja: string) => Object.fromEntries([...hoja.slice(hoja.indexOf(':root {')).matchAll(/(--[a-z-]+\d?):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]).reverse());
const app = raiz(css), web = raiz(sitio);
const hex = (nombre: string): string => { const v = app[nombre]; return v?.startsWith('var(') ? hex(v.slice(4, -1)) : v; };
const luz = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contraste = (a: string, b: string) => { const [x, y] = [luz(hex(a)), luz(hex(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('los colores que la app hereda valen lo mismo que en eldolaron.com', () => {
  for (const t of ['--navy', '--navy-deep', '--navy-hover', '--yellow', '--red', '--red-text', '--green', '--wa', '--wa-ink', '--mist', '--ink-muted', '--line-control'])
    assert.equal(app[t]?.toUpperCase(), web[t]?.toUpperCase(), t);
  assert.deepEqual(readFileSync('public/fuentes/schibsted-grotesk.woff2'), readFileSync('../site/public/assets/fonts/schibsted-grotesk.woff2'), 'la misma letra');
});

test('contraste AA: 4.5 en texto y 3 en bordes de controles', () => {
  for (const [texto, fondo] of [['--navy-deep', '--white'], ['--navy-deep', '--mist'], ['--ink-muted', '--white'], ['--ink-muted', '--mist'], ['--white', '--navy'], ['--white', '--navy-deep'],
    ['--white', '--navy-hover'], ['--yellow', '--navy-deep'], ['--navy-deep', '--yellow'], ['--red-text', '--white'], ['--white', '--red'], ['--wa-ink', '--wa'], ['--ok-ink', '--ok-bg'],
    ['--ojo-ink', '--ojo-bg'], ['--mal-ink', '--mal-bg'], ['--info-ink', '--info-bg'], ['--off-ink', '--off-bg']])
    assert.ok(contraste(texto, fondo) >= 4.5, `${texto} sobre ${fondo}: ${contraste(texto, fondo).toFixed(2)}`);
  assert.ok(contraste('--line-control', '--white') >= 3);
});

test('lo impreso no cambia: fuera de los tokens y la letra, todo va en @media screen', () => {
  const sinComentarios = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const antes = sinComentarios.slice(0, sinComentarios.indexOf('@media screen {'));
  assert.deepEqual([...antes.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()), ['@font-face', ':root']);
  let nivel = 0, cierre = -1;
  for (let i = antes.length; i < sinComentarios.length; i++) {
    if (sinComentarios[i] === '{') nivel++;
    if (sinComentarios[i] === '}' && --nivel === 0) { cierre = i; break; }
  }
  assert.equal(sinComentarios.slice(cierre + 1).trim(), '', 'nada después del bloque de pantalla');
});

test('la pantalla que usa la hoja la carga antes de su propio estilo y no repite los tokens', () => {
  const pantallas = readdirSync('public').filter((f) => f.endsWith('.html')).map((f) => [f, readFileSync(`public/${f}`, 'utf8')]).filter(([, h]) => h.includes('/sistema.css'));
  assert.ok(pantallas.length >= 2);
  for (const [f, h] of pantallas) {
    if (h.includes('<style')) assert.ok(h.indexOf('/sistema.css') < h.indexOf('<style'), f);
    assert.doesNotMatch(h, /--(?:azul|navy|rojo|amarillo|verde|linea):\s*#/, `${f} redefine un color`);
  }
});

test('la hoja y su letra se sirven en el host del celular (los demás hosts: portal.test, vender-sms.test y sw-caja.test)', () => {
  for (const r of ['/sistema.css', '/fuentes/schibsted-grotesk.woff2']) assert.equal(permitidaParaVendedor(r, 'GET'), true, r);
});
