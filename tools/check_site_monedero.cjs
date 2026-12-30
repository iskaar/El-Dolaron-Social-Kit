// Run: node tools/check_site_monedero.cjs
// El monedero de la portada (#1201) dibuja el código para caja con copias de app/public/ (el sitio no importa de app/).
// Falla si las copias o la forma de dibujar se separan del portal: la caja dejaría de leer uno de los dos.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const leer = (ruta) => readFileSync(join(__dirname, "..", ruta), "utf8").replace(/\r\n/g, "\n");

// Los de la compra con tarjeta (#1316) van igual: lo único propio del sitio es origen-compra.js.
for (const archivo of ["code128.js", "vendor/qrcode-generator.js", "vendor/qrcode-generator.LICENSE",
  "apartar.js", "apartados.js", "pedidos-por-pagar.js", "ticket-cliente.js", "vender.js", "catalogo-ficha.js"])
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

// El monedero por dentro (#1306): cada tipo de movimiento que la app inserta tiene su texto, y la página trae los nodos que llena.
(async () => {
  const { MOVIMIENTOS, textoMovimiento, importeMovimiento, cuentasRecibo, sinSigno } = await import("../site/public/monedero.js");
  const tipos = [...leer("app/src/reversos.ts").matchAll(/tiposD: \[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]));
  assert.ok(tipos.length > 10, "No se leyeron los tipos de reversos.ts");
  for (const tipo of [...tipos, "vencido"]) assert.ok(MOVIMIENTOS[tipo], `Falta el texto del movimiento «${tipo}» en site/public/monedero.js`);
  assert.equal(textoMovimiento({ tipo: "nuevo", importe: -100 }), "Se descontaron de tu saldo");
  assert.deepEqual([importeMovimiento({ importe: 20_00 }), importeMovimiento({ importe: -4_50 })], ["+20 D", "−4.5 D"]);
  const recibo = { total: 200_00, d_usados: 0, pago_monetario: 200_00, forma_pago: "efectivo", d_ganados: 20_00, d_bonos: 0, cancelada: false };
  assert.deepEqual(cuentasRecibo(recibo).map(([que]) => que), ["Total", "Forma de pago", "Dolarones ganados"]);
  assert.deepEqual(cuentasRecibo({ ...recibo, d_usados: 50_00, pago_monetario: 150_00, d_bonos: 10_00, cancelada: true }).map(([que, v]) => `${que}: ${v}`),
    ["Total: $200", "Dolarones usados: −50 D", "Pagado en dinero: $150", "Forma de pago: Efectivo", "Dolarones ganados: 20 D (cancelados)", "Bonos de esta compra: 10 D"]);
  assert.deepEqual(["✓ Pago recibido", "⏳ Vence en 8 h", "⚠ Ya venció", "Listo"].map(sinSigno), ["Pago recibido", "Vence en 8 h", "Ya venció", "Listo"]);
  const pagina = leer("site/public/index.html");
  for (const id of ["mono-tabs", "mono-saldo", "mono-movimientos", "mono-compras", "mono-apartados", "mono-portal", "saldo-proximo", "sheet-compra", "compra-cuerpo"])
    assert.equal(pagina.split(`id="${id}"`).length, 2, `Falta #${id} en index.html`);
  console.log("Validated site wallet and checkout: shared copies match the portal, the order sheet has its nodes and every movement has its text");
})();
