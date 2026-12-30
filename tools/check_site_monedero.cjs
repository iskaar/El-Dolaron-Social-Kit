// Run: node tools/check_site_monedero.cjs
// El monedero de la portada (#1201) dibuja el código para caja con copias de app/public/ (el sitio no importa de app/).
// Falla si las copias o la forma de dibujar se separan del portal: la caja dejaría de leer uno de los dos.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const leer = (ruta) => readFileSync(join(__dirname, "..", ruta), "utf8").replace(/\r\n/g, "\n");

// Los de la compra con tarjeta (#1316) van igual: lo único propio del sitio es origen-compra.js.
for (const archivo of ["code128.js", "vendor/qrcode-generator.js", "vendor/qrcode-generator.LICENSE",
  "apartar.js", "pedidos-por-pagar.js", "ticket-cliente.js", "vender.js", "catalogo-ficha.js"])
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
assert.match(leer("site/public/origen-compra.js"), /^export const API_PORTAL = "https:\/\/dolarones\.eldolaron\.com";\nexport const ORIGEN = "sitio";$/m);

// Los nodos que iniciarApartar usa sin `?.` ni `mostrar()`: si falta uno, la hoja «Tu pedido» truena al abrirse.
const hoja = /<dialog[^>]*id="apartar-dialogo"[\s\S]*?<\/dialog>/.exec(leer("site/public/index.html"))?.[0] ?? "";
const clases = new Set([...hoja.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(" ")));
const contacto = ["nombre", "correo", "telefono", "direccion"].flatMap((c) => [`contacto-${c}`, `contacto-${c}-error`]);
for (const clase of ["titulo", "piezas", "form", "enviar", "error", "explica", "invitado", "vacio", "total", "desglose", "apartas", "falta", "envio-costo",
  "whatsapp", "registrar", "recoge", "contacto", "tarjeta", "cerrar"].map((c) => `apartar-${c}`).concat(contacto, "contacto-error", "contacto-enviar", "contacto-total", "contacto-volver"))
  assert.ok(clases.has(clase), "Falta ." + clase + " en #apartar-dialogo de index.html");
assert.equal((hoja.match(/name="apartar-entrega"/g) ?? []).length, 2);
assert.ok(!clases.has("apartar-listo"), "El sitio no aparta con transferencia: sin .apartar-listo");
// La vista de cobro dentro de la hoja (#1318): pago-tarjeta.js la llena sin preguntar si existe cada nodo.
for (const clase of ["apartar-cobro", ...["tarjeta", "total", "carga", "falla", "mp", "volver", "resultado", "titulo", "monto", "texto", "accion", "otra"].map((c) => `cobro-${c}`)])
  assert.ok(clases.has(clase), "Falta ." + clase + " en #apartar-dialogo de index.html");
assert.ok(hoja.includes('id="cobro-formulario"') && hoja.includes('id="cobro-reto"'), "Faltan los contenedores de Mercado Pago");
console.log("Validated site wallet and checkout: shared copies match the portal and the order sheet has its nodes");
