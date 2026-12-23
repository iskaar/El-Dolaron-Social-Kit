// Run: node tools/check_site_monedero.cjs
// El monedero de la portada (#1201) dibuja el código para caja con copias de app/public/ (el sitio no importa de app/).
// Falla si las copias o la forma de dibujar se separan del portal: la caja dejaría de leer uno de los dos.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const leer = (ruta) => readFileSync(join(__dirname, "..", ruta), "utf8").replace(/\r\n/g, "\n");

for (const archivo of ["code128.js", "vendor/qrcode-generator.js", "vendor/qrcode-generator.LICENSE"])
  assert.equal(leer("site/public/" + archivo), leer("app/public/" + archivo), `site/public/${archivo} ya no es copia de app/public/${archivo}`);

const portal = leer("app/public/portal.js"), sitio = leer("site/public/socio.js");
for (const dibujo of [
  'qrcode(0, "M"); qr.addData(digitos, "Numeric"); qr.make();',
  'createSvgTag({ cellSize: 1, margin: 4, scalable: true })',
  'svgCode128(digitos, { alto: 24 })',
]) {
  const sinForma = (t) => t.replace(/\s/g, "").replace(/'/g, '"');
  assert.ok(sinForma(portal).includes(sinForma(dibujo)), "El portal cambió cómo dibuja el código: " + dibujo);
  assert.ok(sinForma(sitio).includes(sinForma(dibujo)), "socio.js no dibuja como el portal: " + dibujo);
}
console.log("Validated site wallet: barcode and QR copies match the portal");
