// node --test src/ux-barra.test.ts
// #1161 (UX-05, UX-10): las pantallas internas del personal montan la barra común («← Menú») y ningún regreso miente.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const leer = (f: string) => readFileSync(new URL(`../public/${f}.html`, import.meta.url), 'utf8');
const CON_BARRA = ['admin', 'ayuda', 'bandas', 'bultos', 'calibrar-etiqueta', 'camara-remota', 'codigos', 'contactos', 'conteo', 'cuentas', 'dinero',
  'etiquetas', 'gastos', 'marketplace', 'mensajes', 'mercadolibre', 'nomina', 'pedidos', 'pieza', 'piso', 'prueba-codigo', 'reportes', 'socios', 'sonda-impresora'];
// La caja y su service worker, el host del capturista (escanear: solo sirve rutas de su lista), la impresión, el portal del cliente y las pantallas con su propio flujo no la cargan.
const SIN_BARRA = ['caja', 'ticket', 'portal', 'vender', 'manual', 'sin-acceso', 'tarjeta-bandas', 'avisos', 'captura', 'escanear'];

test('#1161 UX-05: cada pantalla interna monta la barra común una sola vez', () => {
  for (const f of CON_BARRA) assert.equal(leer(f).match(/import\('\/barra\.js'\)/g)?.length, 1, f);
  for (const f of SIN_BARRA) assert.ok(!leer(f).includes('/barra.js'), `${f} no debe cargarla`);
});

test('#1161 UX-10: el enlace a /admin se llama «Ajustes», como su pantalla, no «Cola de revisión»', () => {
  for (const f of ['reportes', 'bandas', 'etiquetas']) assert.ok(!/<a href="\/admin">← Cola de revisión/.test(leer(f)), f);
});

test('#1161 UX-06: el comprobante de /gastos no usa el texto nativo del navegador', () => {
  const html = leer('gastos');
  assert.match(html, /id="comprobante-nombre"/);
  assert.match(html, /Elegir foto o archivo/);
});

test('#1212: ninguna pantalla con barra busca «el primer <nav>»: la barra agrega otro antes y se queda con los clics', () => {
  for (const f of CON_BARRA) assert.ok(!/querySelector\(\s*['"`]nav['"`]\s*\)/.test(leer(f)), f);
});
