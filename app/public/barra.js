/**
 * Barra común de las pantallas internas (#1161, ADM-17): «← Menú», quién es la cuenta, su tienda y «Cerrar sesión».
 * Sin dependencias. Se carga sin que una falla tumbe la pantalla:
 *   import('/barra.js').then((m) => m.montarBarra()).catch(() => {});
 * Solo agrega una fila al inicio del <header>; no reemplaza el encabezado de cada pantalla. Si /api/yo falla, pone solo «← Menú».
 * No da permisos: el servidor los cobra en cada pantalla y cada llamada (src/cuentas.ts).
 */

/** Lo que la barra enseña para una respuesta de /api/yo (null = sin respuesta). Pura: la prueba la usa sin DOM. */
export function armarBarra(yo) {
  const roles = yo?.usuario?.activo ? yo.usuario.roles ?? [] : [];
  // La computadora de caja no abre la portada (cuentas.ts): su menú es la caja. Tampoco cierra sesión salvo gerencia con su PIN (#856).
  const computadora = roles.includes('computadora') && !roles.includes('cajero') && !roles.includes('dueno');
  return {
    menu: computadora ? '/caja' : '/',
    menuTexto: computadora ? '← Caja' : '← Menú',
    nombre: yo ? (yo.cajero?.nombre || yo.usuario?.nombre || yo.correo || '') : '',
    tienda: yo?.tienda_nombre || '',
    salir: !!yo && (!computadora || yo.cajero?.es_dueno === true),
    roles,
  };
}

/** ¿La cuenta ve un enlace con data-roles="a b"? Gerencia ve todo; sin respuesta de /api/yo no se esconde nada. */
export const veEnlace = (piden, roles, conRespuesta = true) =>
  !conRespuesta || roles.includes('dueno') || String(piden).split(' ').filter(Boolean).some((r) => roles.includes(r));

const ESTILO = `
  .barra-comun { display: flex; flex: 1 0 100%; order: -1; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-size: 14px; margin: -6px 0 4px; }
  .barra-comun a, .barra-comun button { min-height: 44px; display: inline-flex; align-items: center; color: #FFD447; font: inherit; font-weight: 650;
    text-decoration: none; background: none; border: 0; padding: 0 4px; cursor: pointer; }
  .barra-comun a:hover, .barra-comun button:hover { text-decoration: underline; }
  .barra-comun .quien { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .9; }
  .barra-comun .tienda { background: rgba(255,255,255,.16); border-radius: 999px; padding: 2px 10px; white-space: nowrap; }
  .con-barra { flex-wrap: wrap; }
  .con-barra a[hidden] { display: none !important; }
`;

function pintar(contenedor, datos) {
  const fila = document.createElement('nav');
  fila.className = 'barra-comun';
  fila.setAttribute('aria-label', 'Menú y cuenta');
  const menu = Object.assign(document.createElement('a'), { href: datos.menu, textContent: datos.menuTexto });
  fila.append(menu);
  if (datos.nombre) fila.append(Object.assign(document.createElement('span'), { className: 'quien', textContent: datos.nombre }));
  if (datos.tienda) fila.append(Object.assign(document.createElement('span'), { className: 'tienda', textContent: datos.tienda, title: 'Tienda de esta cuenta' }));
  // Si la pantalla ya tiene su «Cerrar sesión» (#salir), no se repite.
  if (datos.salir && !document.getElementById('salir')) {
    const salir = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Cerrar sesión' });
    salir.addEventListener('click', async () => (await import('/cerrar-sesion.js')).cerrarSesion());
    fila.append(salir);
  }
  contenedor.prepend(fila);
}

/**
 * Monta la barra en el <header> de la pantalla (o en `selector`). Esconde el enlace del encabezado al mismo destino que «← Menú»
 * y los que tienen data-roles que esta cuenta no abre (p. ej. «Caja» para una capturista).
 */
export async function montarBarra({ selector = 'header' } = {}) {
  const encabezado = document.querySelector(selector);
  if (!encabezado || encabezado.querySelector('.barra-comun')) return;
  const contenedor = encabezado.querySelector(':scope > .dentro') ?? encabezado;   // /cm envuelve su encabezado en .dentro
  if (!document.getElementById('estilo-barra-comun')) {
    document.head.append(Object.assign(document.createElement('style'), { id: 'estilo-barra-comun', textContent: ESTILO }));
  }
  const yo = await fetch('/api/yo', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const datos = armarBarra(yo);
  contenedor.classList.add('con-barra');
  pintar(contenedor, datos);
  for (const a of contenedor.querySelectorAll('a[data-roles]')) a.hidden = !veEnlace(a.dataset.roles, datos.roles, !!yo);
  // El enlace de la pantalla que ya pone «← Menú» (o «← Caja» en la computadora) no se repite.
  for (const a of contenedor.querySelectorAll(':scope > a, :scope > .cab-fila > a')) if (a.getAttribute('href') === datos.menu) a.hidden = true;
}
