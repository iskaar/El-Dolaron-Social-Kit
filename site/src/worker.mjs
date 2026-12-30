// Vista previa por pieza (Issue #671): https://eldolaron.com/?pieza=ED-000123 reescribe las etiquetas
// Open Graph de la portada con la foto, el nombre y el precio de esa pieza. Todo lo demás lo sirven los
// assets tal cual. Autocontenido: el sitio no importa código de app/ (las constantes son copias de
// site/public/catalogo.js y app/public/venta.js). Cualquier fallo sirve el HTML original; sin cookies ni logs.
// Además (Issue #1044): /g/<tienda>/<origen> mide el clic al grupo de WhatsApp y redirige (ver `grupo`).
import { GRUPOS, ORIGENES } from './grupos.mjs';

const API = 'https://dolarones.eldolaron.com/api/catalogo';
const FOTOS = 'https://dolarones.eldolaron.com/api/catalogo/';
const CODIGO = /^ED-\d{1,10}$/i;
const ESPERA_MS = 1500;
const APARTADO = 100_00;
const ENVIO_COSTO = 99_00;
const ENVIO_GRATIS_DESDE = 1000_00;

const precio = (centavos) => new Intl.NumberFormat('es-MX', {
  style: 'currency', currency: 'MXN',
  minimumFractionDigits: centavos % 100 === 0 ? 0 : 2, maximumFractionDigits: 2,
}).format(centavos / 100);

// ponytail: sin la fecha del viernes de envío (la ficha la calcula); la vista previa se guarda en WhatsApp y se vencería.
function descripcion(p) {
  const paga = p.precio < APARTADO ? 'Se paga completa al apartar.' : `Apártala con ${precio(APARTADO)} por 7 días.`;
  return `${p.ultima === true ? '¡Última pieza! ' : ''}${paga} Recógela en cualquiera de las 3 tiendas o te la enviamos el viernes (envío nacional gratis desde ${precio(ENVIO_GRATIS_DESDE)}; si no, ${precio(ENVIO_COSTO)}).`;
}

/** La pieza o null; nunca lanza. Solo acepta lo que la API promete (código igual, precio entero, foto de la API). */
async function buscar(codigo) {
  try {
    const r = await fetch(`${API}?codigo=${codigo}`, { signal: AbortSignal.timeout(ESPERA_MS) });
    if (!r.ok) return null;
    const p = (await r.json())?.piezas?.[0];
    // ponytail: siempre la foto (JPEG), nunca el recorte: es un WebP transparente y WhatsApp/Facebook lo pintan sobre fondo oscuro; el soporte de WebP en vistas previas es irregular.
    const imagen = p?.foto;
    if (!p || p.codigo !== codigo || typeof p.nombre !== 'string' || !p.nombre.trim()
      || !Number.isInteger(p.precio) || p.precio <= 0 || typeof imagen !== 'string' || !imagen.startsWith(FOTOS)) return null;
    return { nombre: p.nombre.trim(), precio: p.precio, ultima: p.ultima, imagen };
  } catch { return null; }
}

function reescribir(respuesta, p, url) {
  const titulo = `${p.nombre} · ${precio(p.precio)} | El Dolarón`;
  const texto = descripcion(p);
  const meta = (atributo, nombre, contenido) => [`meta[${atributo}="${nombre}"]`, {
    element: (el) => { if (contenido === null) el.remove(); else el.setAttribute('content', contenido); },
  }];
  const reglas = [
    ['title', { element: (el) => el.setInnerContent(titulo) }],
    meta('property', 'og:title', titulo), meta('name', 'twitter:title', titulo),
    meta('property', 'og:description', texto), meta('name', 'twitter:description', texto),
    meta('property', 'og:image', p.imagen), meta('name', 'twitter:image', p.imagen),
    meta('property', 'og:image:alt', p.nombre), meta('name', 'twitter:image:alt', p.nombre),
    meta('property', 'og:image:width', null), meta('property', 'og:image:height', null), // las de la portada no son las de la foto
    meta('property', 'og:url', url),
    meta('name', 'twitter:card', 'summary_large_image'),
  ];
  const rewriter = new HTMLRewriter();
  for (const [selector, manejador] of reglas) rewriter.on(selector, manejador);
  return rewriter.transform(respuesta);
}

// Medición del clic al grupo (Issue #1044, docs/UX-COMPRA.md §6.1). El Worker del sitio no tiene el dataset de eventos: manda el
// evento a la API pública de la app, que lo escribe (sin IP, agente ni cookies). Se mide el clic, no la entrada al grupo.
const EVENTO = 'https://dolarones.eldolaron.com/api/catalogo/evento';
const GRUPO = /^\/g\/([a-z]+)\/([a-z]+)$/;
// Vistas previas y rastreadores no son personas: se redirige igual pero no se cuenta. Sin User-Agent tampoco se cuenta.
const ROBOT = /bot|crawl|spider|preview|facebookexternalhit|facebot|^whatsapp\/|telegram|slurp|curl|wget|python|headless|lighthouse|monitor|uptime/i;
const utm = (v) => (typeof v === 'string' ? v.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40) : ''); // copia de app/src/catalogo.ts

const esRobot = (request) => {
  const agente = request.headers.get('user-agent') || '';
  return request.method === 'HEAD' || !agente || ROBOT.test(agente)
    || /prefetch|prerender|preview/i.test(`${request.headers.get('sec-purpose')} ${request.headers.get('purpose')}`);
};

function grupo(request, url, ctx) {
  const [, tienda, origen] = GRUPO.exec(url.pathname) || [];
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  // Lista cerrada: el destino sale de GRUPOS, nunca de la URL. Lo desconocido va a la página de tres botones, dentro del sitio.
  const valido = Object.hasOwn(GRUPOS, tienda || '') && ORIGENES.includes(origen);
  const destino = valido ? GRUPOS[tienda] : 'https://eldolaron.com/grupos';
  if (valido && !esRobot(request)) {
    try {
      const q = url.searchParams;
      ctx?.waitUntil(fetch(EVENTO, { method: 'POST', body: JSON.stringify({ evento: 'grupo_clic', tienda, origen,
        utm_source: utm(q.get('utm_source')), utm_campaign: utm(q.get('utm_campaign')), utm_content: utm(q.get('utm_content')) }) }).catch(() => {}));
    } catch { /* medir nunca rompe la redirección */ }
  }
  return new Response(null, { status: 302, headers: { location: destino, 'cache-control': 'no-store' } });
}

// Ticket de una compra con tarjeta (#1316): /pedido/<clave> sirve pedido.html. La clave es su única credencial: ni caché, ni índice, ni
// Referer, ni marcos. `_headers` no alcanza para esto porque aquí el asset se pide con otra ruta.
const TICKET = /^\/pedido\/[A-Za-z0-9_-]{43}$/;
const CABECERAS_TICKET = {
  // `no-transform`: Cloudflare no inyecta aquí su analítica, que mandaría la ruta con la clave.
  'cache-control': 'no-store, no-transform',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "frame-ancestors 'none'",
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};

async function ticket(request, url, env) {
  const noExiste = () => new Response('No encontrado', { status: 404 });
  if (!TICKET.test(url.pathname)) return noExiste();
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  // `/pedido` y no `/pedido.html`: Workers Assets redirige la segunda. Sin las cabeceras de la petición (nada de 304) y sin reenviar un 3xx.
  const pagina = await env.ASSETS.fetch(new Request(new URL('/pedido', url), { method: request.method }));
  if (!pagina.ok) return noExiste();
  const headers = new Headers(pagina.headers);
  for (const [nombre, valor] of Object.entries(CABECERAS_TICKET)) headers.set(nombre, valor);
  return new Response(pagina.body, { status: 200, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/g/')) return grupo(request, url, ctx);
    if (url.pathname.startsWith('/pedido/')) return ticket(request, url, env);
    const codigo = (url.searchParams.get('pieza') || '').trim();
    // ponytail: solo GET; los rastreadores de vistas previas piden GET y HEAD pasa sin reescribir.
    if (request.method !== 'GET' || url.pathname !== '/' || !CODIGO.test(codigo)) return env.ASSETS.fetch(request);
    const pieza = await buscar(codigo.toUpperCase());
    const original = await env.ASSETS.fetch(request);
    if (!pieza || !original.ok || !original.headers.get('content-type')?.includes('text/html')) return original;
    try {
      const headers = new Headers(original.headers);
      headers.delete('content-length');
      headers.delete('etag');
      headers.set('cache-control', 'public, max-age=300');
      const nueva = reescribir(original, pieza, `https://eldolaron.com/?pieza=${codigo.toUpperCase()}`);
      return new Response(nueva.body, { status: original.status, headers });
    } catch { return original; }
  },
};
