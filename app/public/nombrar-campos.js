// Les da nombre accesible a los campos que solo tienen un <label> al lado sin `for` (#1161, UX-12).
// Las fichas de /admin se pintan con plantillas: un lector de pantalla anunciaba «campo de texto» sin más.
// Solo agrega aria-label donde falta; no toca valores ni eventos.
const nombrar = (raiz) => {
  for (const campo of raiz.querySelectorAll('label:not([for]) + :is(input, select, textarea)')) {
    if (campo.hasAttribute('aria-label') || campo.labels?.length) continue;
    const texto = campo.previousElementSibling.textContent.trim();
    if (texto) campo.setAttribute('aria-label', texto);
  }
};
let pendiente = false;
nombrar(document);
new MutationObserver(() => {
  if (pendiente) return;
  pendiente = true;
  requestAnimationFrame(() => { pendiente = false; nombrar(document); });
}).observe(document.body, { childList: true, subtree: true });
