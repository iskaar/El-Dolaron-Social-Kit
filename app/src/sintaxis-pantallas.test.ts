// #1161: una pantalla con un error de sintaxis en su <script> se queda en «Cargando…» para siempre y ninguna prueba lo veía
// (le pasó a /mercadolibre con un paréntesis de menos). Aquí se revisa la sintaxis de cada script incrustado en public/*.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PUBLICO = new URL('../public/', import.meta.url);
const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

test('#1161: ningún <script> incrustado en public/*.html tiene errores de sintaxis', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sintaxis-'));
  const fallas: string[] = [];
  let revisados = 0;
  try {
    for (const archivo of readdirSync(PUBLICO).filter((n) => n.endsWith('.html')).sort()) {
      const html = readFileSync(new URL(archivo, PUBLICO), 'utf8');
      let n = 0;
      for (const m of html.matchAll(SCRIPT)) {
        const atributos = m[1];
        const codigo = m[2];
        if (/\bsrc\s*=/.test(atributos) || !codigo.trim()) continue;
        const tipo = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(atributos)?.[1]?.toLowerCase() ?? '';
        if (tipo && tipo !== 'module' && !tipo.includes('javascript')) continue;   // JSON, plantillas
        const linea = html.slice(0, m.index).split('\n').length;
        const ruta = join(dir, `${archivo}-${n++}.${tipo === 'module' ? 'mjs' : 'cjs'}`);
        writeFileSync(ruta, codigo);
        const r = spawnSync(process.execPath, ['--check', ruta], { encoding: 'utf8' });
        revisados++;
        if (r.status !== 0) {
          const detalle = r.stderr.split('\n').find((l) => l.startsWith('SyntaxError')) ?? r.stderr.trim();
          const dentro = Number(/:(\d+)\n/.exec(r.stderr)?.[1] ?? 0);
          fallas.push(`${archivo}:${linea + Math.max(dentro - 1, 0)} ${detalle}`);
        }
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(revisados > 20, `se revisaron ${revisados} scripts: ¿cambió la forma de incrustarlos?`);
  assert.deepEqual(fallas, []);
});
