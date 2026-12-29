// Atrás cierra la hoja abierta (#1306). Cada <dialog> que se abre deja una entrada en el historial con su nivel (`hoja`); el botón Atrás del
// teléfono la quita y cierra solo esa hoja. Si la hoja se cierra con la ×, Esc o tocando fuera, la entrada se quita sola.
// Vale para cualquier diálogo de la página (también los de socio.js): se entera por el atributo `open`, nadie tiene que avisarle.
(() => {
  if (typeof MutationObserver !== "function" || !history.pushState) return;
  const nivel = () => (history.state && history.state.hoja) || 0;
  const sinNivel = () => history.replaceState({ ...history.state, hoja: 0 }, "");
  const abiertas = [...document.querySelectorAll("dialog[open]")];   // en el orden en que se abrieron
  let propio = false;   // el próximo popstate lo pedimos nosotros

  // Se revisa cuando ya terminó el toque completo: cerrar una hoja y abrir otra en su lugar no mueve el historial.
  function revisar() {
    if (propio) return;
    const hay = abiertas.length, van = nivel();
    if (hay > van) {
      history.scrollRestoration = "manual";   // al volver, la página se queda donde está
      for (let n = van + 1; n <= hay; n++) history.pushState({ hoja: n }, "");
    } else if (hay < van) { propio = true; history.go(hay - van); }
    else if (!hay) history.scrollRestoration = "auto";   // la entrada de la hoja pasó a ser la del filtro elegido en ella (aplicar, catalogo.js)
  }
  function cerrar(d) {
    // Como Esc: la ficha hace su animación de cierre; las demás cierran directo.
    if (d.dispatchEvent(new Event("cancel", { cancelable: true })) && d.open) d.close();
  }

  new MutationObserver((cambios) => {
    for (const { target } of cambios) {
      const i = abiertas.indexOf(target);
      if (target.open && i < 0) abiertas.push(target);
      else if (!target.open && i >= 0) abiertas.splice(i, 1);
    }
    revisar();
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });

  addEventListener("popstate", () => {
    if (propio) {
      propio = false;
      if (!nivel()) history.scrollRestoration = "auto";
      revisar();   // por si mientras tanto se abrió otra
      return;
    }
    if (nivel() > abiertas.length) { sinNivel(); return; }   // «Adelante» hacia una hoja que ya no existe
    for (const d of abiertas.slice(nivel()).reverse()) cerrar(d);
    if (!nivel()) history.scrollRestoration = "auto";
  });
  if (nivel()) sinNivel();   // se recargó la página con una hoja abierta
})();
