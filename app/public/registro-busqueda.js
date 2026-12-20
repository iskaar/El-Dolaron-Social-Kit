// Issue #1094: avisa al servidor qué se buscó, una vez por intención y no por tecla (POST /api/busqueda; src/busqueda.ts).
// `anotar` guarda el resultado ya pintado y espera `espera` ms sin cambios; con `ya` (Enter, escaneo) lo manda de una vez.
// `enviar` lo manda antes si hay algo anotado (se abrió un resultado); `cancelar` lo suelta (la consulta cambió).
// Nunca bloquea ni muestra errores, y la misma consulta no se manda dos veces seguidas.
export function crearRegistroBusqueda(superficie, espera = 1500) {
  let pendiente = null, reloj = 0, ultima = '';
  const cancelar = () => { clearTimeout(reloj); pendiente = null; };
  const enviar = () => {
    const p = pendiente; cancelar();
    if (!p || p.q.toLowerCase() === ultima) return;
    ultima = p.q.toLowerCase();
    try {
      fetch('/api/busqueda', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ superficie, ...p }), keepalive: true }).catch(() => {});
    } catch { /* medir nunca rompe la búsqueda */ }
  };
  const anotar = (q, encontrados, agotada, ya = false) => {
    cancelar();
    q = String(q ?? '').trim();
    if (!q) return;
    pendiente = { q, encontrados, agotada };
    if (ya) enviar(); else reloj = setTimeout(enviar, espera);
  };
  return { anotar, enviar, cancelar };
}
