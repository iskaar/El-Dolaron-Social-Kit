// Lógica de la pantalla /avisos (Issue #1291), sin red ni DOM propio para poder probarla: a qué lleva `?ver=`, en qué paso va cada pieza
// de un apartado, qué sigue, las rutas de los traslados, los grupos de lo informativo y el repintado que no estorba.

export const PESTANAS = ['hacer', 'apartados', 'traslados', 'pagos', 'sinexistencia', 'faltantes', 'sinetiqueta'];

/** `?ver=` → { tab } o { folio }; null si no es ninguna de las dos. */
export function leerVer(valor) {
  const folio = /^P-(\d{1,9})$/i.exec(valor ?? '');
  if (folio) return { folio: Number(folio[1]) };
  return PESTANAS.includes(valor) ? { tab: valor } : null;
}

/** La ruta que manda el service worker al tocar una notificación: solo `/avisos?ver=…`. */
export function leerRuta(ruta) {
  const m = typeof ruta === 'string' ? /^\/avisos\?ver=([\w-]+)$/.exec(ruta) : null;
  return m ? leerVer(m[1]) : null;
}

const CANALES = { portal: 'Portal', whatsapp: 'WhatsApp', 'en-linea': 'En línea' };
export const esEnLinea = (p) => Object.hasOwn(CANALES, p.vendedora);
export const canalDe = (p) => CANALES[p.vendedora] ?? (p.vendedora_nombre || String(p.vendedora ?? '').split('@')[0]);

/** Apartado con piezas por entregar, o envío liquidado sin guía. */
export const vigente = (p) => p.estado === 'apartado' || (p.estado === 'vendido' && p.entrega === 'envio' && !p.guia);

// Las mismas condiciones que el servidor (avisos-pedidos.ts): sin pago a la vista una compra en línea no se separa, y sin dinero no viaja.
const esperaEnLinea = (p) => p.vendedora === 'en-linea' && !['por_confirmar', 'aplicado'].includes(p.en_linea?.estado);
const hayDinero = (p) => p.anticipo > 0 || p.saldo > 0 || !!p.liquidado_en;

export const PASOS_PIEZA = { por_separar: 'Por separar', espera_pago: 'Espera pago para viajar', por_mandar: 'Por mandar', en_camino: 'En camino', lista: 'Lista' };

export function pasoDePieza(p, l) {
  if (l.en_camino) return 'en_camino';
  if (!l.separada) return esperaEnLinea(p) ? 'espera_pago' : 'por_separar';
  if (l.tienda !== p.recoge_en) return hayDinero(p) ? 'por_mandar' : 'espera_pago';
  return 'lista';
}

/** La línea «Qué sigue» de un apartado. */
export function queSigue(p) {
  if (p.reporte) return 'Revisar su pago';
  if (esperaEnLinea(p)) return 'Espera su pago';
  const de = (paso) => p.lineas.filter((l) => pasoDePieza(p, l) === paso);
  const tiendas = (lineas, campo) => [...new Set(lineas.map((l) => l[campo]))].join(' y ');
  let piezas = de('por_separar');
  if (piezas.length) return `Separar en ${tiendas(piezas, 'tienda_nombre')}`;
  piezas = de('por_mandar');
  if (piezas.length) return `Mandar de ${tiendas(piezas, 'tienda_nombre')} a ${p.recoge_en_nombre}`;
  piezas = de('en_camino');
  if (piezas.length) return `En camino de ${tiendas(piezas, 'desde_nombre')}`;
  if (de('espera_pago').length || !hayDinero(p)) return 'Espera su pago';
  return p.entrega === 'envio' ? 'Mandar por paquetería y anotar la guía' : 'Listo para entregar';
}

/** Vigentes: los hechos en línea (del que vence primero al último) y los demás. Un envío ya pagado no vence: va al final. */
export function apartadosDe(pedidos) {
  const orden = (p) => (p.estado === 'apartado' ? p.vence_en : '9999');
  const lista = pedidos.filter(vigente).sort((a, b) => orden(a).localeCompare(orden(b)) || a.folio - b.folio);
  return { enLinea: lista.filter(esEnLinea), otros: lista.filter((p) => !esEnLinea(p)) };
}

const ORDEN_PASO = ['por_separar', 'por_mandar', 'en_camino', 'espera_pago'];

/** Todo lo que tiene que viajar, por ruta: piezas de apartados que no están donde se recogen (o van en camino) y traspasos abiertos. */
export function rutasDeTraslado(pedidos, traspasos = []) {
  const rutas = new Map();
  const poner = (de, a, pieza) => {
    const k = `${de}→${a}`;
    if (!rutas.has(k)) rutas.set(k, { k, de, a, piezas: [] });
    rutas.get(k).piezas.push(pieza);
  };
  for (const p of pedidos.filter(vigente)) {
    for (const l of p.lineas) {
      if (!l.en_camino && l.tienda === p.recoge_en) continue;
      poner(l.en_camino ? l.desde_nombre : l.tienda_nombre, p.recoge_en_nombre, { paso: pasoDePieza(p, l), pedido: p, linea: l });
    }
  }
  for (const t of traspasos) {
    if (t.situacion !== 'pedida' && t.situacion !== 'en_camino') continue;
    poner(t.origen_nombre, t.destino_nombre, { paso: t.situacion === 'pedida' ? 'por_mandar' : 'en_camino', traspaso: t });
  }
  for (const r of rutas.values()) r.piezas.sort((a, b) => ORDEN_PASO.indexOf(a.paso) - ORDEN_PASO.indexOf(b.paso));
  return [...rutas.values()].sort((a, b) => a.k.localeCompare(b.k, 'es'));
}

/** Informativos por pieza y tienda (sin etiqueta: por descripción y tienda), lo más reciente primero. */
export function agrupar(filas) {
  const cuando = (f) => f.ajustado_en ?? f.creado_en ?? '';
  const grupos = new Map();
  for (const f of [...filas].sort((a, b) => cuando(b).localeCompare(cuando(a)))) {
    const k = `${f.codigo ?? String(f.nombre ?? '').trim().toLowerCase()}|${f.tienda_nombre ?? ''}`;
    if (!grupos.has(k)) grupos.set(k, { k, ultima: cuando(f), filas: [], claves: [] });
    const g = grupos.get(k);
    g.filas.push(f);
    if (f.clave) g.claves.push(f.clave);
  }
  return [...grupos.values()];
}

export const enTandas = (lista, n = 200) => Array.from({ length: Math.ceil(lista.length / n) }, (_, i) => lista.slice(i * n, (i + 1) * n));

export function hace(iso, ahora = Date.now()) {
  const min = Math.floor((ahora - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(min)) return '';
  if (min < 1) return 'ahora';
  if (min < 60) return `hace ${min} min`;
  if (min < 1440) return `hace ${Math.floor(min / 60)} h`;
  const dias = Math.floor(min / 1440);
  return `hace ${dias} ${dias === 1 ? 'día' : 'días'}`;
}

const ENFOCABLES = 'button, a, summary, input, textarea';

/**
 * Deja en `cont` un nodo por elemento de `items` ({ k, firma, crear }) tocando solo lo que cambió: lo igual no se repinta (no se cierra un
 * <details> ni se pierde el foco), y la tarjeta donde alguien está escribiendo se repinta en otra vuelta.
 */
export function sincronizar(cont, items, activo = globalThis.document?.activeElement) {
  const previos = new Map([...cont.children].map((n) => [n.dataset.k, n]));
  const quedan = new Set(items.map((i) => i.k));
  for (const [k, n] of previos) if (!quedan.has(k)) n.remove();
  items.forEach(({ k, firma, crear }, i) => {
    let nodo = previos.get(k);
    if (!nodo || (nodo.dataset.firma !== firma && !(activo?.value && nodo.contains(activo)))) {
      const nuevo = crear();
      nuevo.dataset.k = k;
      nuevo.dataset.firma = firma;
      if (nodo) {
        const abiertos = [...nodo.querySelectorAll('details')].map((d) => d.open);
        nuevo.querySelectorAll('details').forEach((d, j) => { d.open = !!abiertos[j]; });
        const foco = activo && nodo.contains(activo) ? [...nodo.querySelectorAll(ENFOCABLES)].indexOf(activo) : -1;
        nodo.replaceWith(nuevo);
        if (foco >= 0) nuevo.querySelectorAll(ENFOCABLES)[foco]?.focus({ preventScroll: true });
      }
      nodo = nuevo;
    }
    if (cont.children[i] !== nodo) cont.insertBefore(nodo, cont.children[i] ?? null);
  });
}
