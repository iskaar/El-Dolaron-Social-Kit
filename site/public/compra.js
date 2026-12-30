// Compra con tarjeta sin salir de eldolaron.com (#1316). catalogo.js lo carga con import() al abrir la ficha o el carrito, no en la carga inicial.
// La hoja «Tu pedido» es la del portal (apartar.js, copia idéntica de app/public/) sin sesión de socio: apartar con $100 se queda en el portal.
import { iniciarApartar } from "./apartar.js";
import { API_PORTAL } from "./origen-compra.js";

/** Cierra todas las hojas y sigue cuando hojas.js ya movió el historial: un ancla o una navegación antes de eso se estorban. */
function salir(hacer) {
  const conHistorial = history.state?.hoja;
  if (conHistorial) addEventListener("popstate", () => setTimeout(hacer), { once: true });
  for (const d of document.querySelectorAll("dialog[open]")) d.close();
  if (!conHistorial) hacer();
}

/** La hoja `{ abrir(piezas, origen) }`, o null si aquí no se compra (interruptor apagado). Lanza si no se pudo saber. */
export async function preparar({ quitar, portal, porPagar }) {
  const r = await fetch(`${API_PORTAL}/api/portal/config`, { cache: "no-store", headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error("config");
  const config = await r.json();
  if (config.pago_tarjeta !== true || config.compra_en_sitio !== true) return null;
  document.querySelector(".apartar-recoge").replaceChildren(...(config.tiendas ?? []).map((t) => new Option(t.nombre, t.clave)));
  porPagar();
  // Con la llave pública de Mercado Pago la tarjeta se escribe en esta misma hoja (#1318); vacía o ausente, todo va a su página como antes.
  const llave = typeof config.tarjeta_en_sitio === "string" ? config.tarjeta_en_sitio : "";
  const alSalir = async () => { await (await porPagar())?.cargar(); };
  const hoja = iniciarApartar({
    ...(llave && { pagarAqui: async (datos) => (await import("./pago-tarjeta.js")).cobrar({ llave, alSalir, ...datos }) }),
    estaListo: () => false, conTarjeta: () => true, alAgotarse: quitar, alComprar: quitar,
    irAAcceso: (codigos) => salir(() => { location.href = portal(codigos); }),
  });
  // «Ver pedidos por pagar» (#por-pagar): la sección está en la portada, debajo de las hojas.
  for (const enlace of document.querySelectorAll(".apartar-pendiente, .contacto-pendiente")) enlace.addEventListener("click", (e) => {
    e.preventDefault();
    salir(async () => {
      await (await porPagar())?.cargar();
      const titulo = document.getElementById("titulo-por-pagar");
      titulo.closest("section").scrollIntoView();
      titulo.focus({ preventScroll: true });
    });
  });
  return hoja;
}
