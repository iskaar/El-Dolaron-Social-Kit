// node --test src/mercadolibre.test.ts
// Mercado Libre (Issue #170) contra una ML simulada: ninguna prueba toca la red.
// Se reemplaza globalThis.fetch y se restaura al terminar cada una.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.ts';
import { procesarOrden, PUBLICABLE, PUBLICABLE_SIN_EXISTENCIA } from './mercadolibre.ts';
import { tienda, DUENO } from './prueba-d1.ts';
import { llaveOficial } from './foto-oficial.ts';
import { guardarTokens, mlFetch, rellenarPrecios, parsearVisitas, actualizarVisitas, conciliarPublicaciones, centavos, precioML, tituloML, dimensionesJpeg, idProductoML, gtinDe, modeloDe, descripcionPorDefecto, precioDesdeReferencia, paraQuien, consultaCategoria } from './mercadolibre.ts';

const LLAVE = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
const RUTA = 'ruta-secreta-de-prueba';
const fetchReal = globalThis.fetch;

interface Llamada { metodo: string; ruta: string; cuerpo: any; auth: string | null }

const ATRIBUTOS = [
  { id: 'BRAND', name: 'Marca', value_type: 'string', tags: { required: true } },
  { id: 'MODEL', name: 'Modelo', value_type: 'string', tags: { required: true, catalog_required: true } },
  { id: 'GENDER', name: 'Género', value_type: 'list', tags: { required: true, grid_template_required: true },
    values: [{ id: '339666', name: 'Hombre' }, { id: '339665', name: 'Mujer' }] },
  { id: 'SIZE', name: 'Talla', value_type: 'string', tags: { required: true, allow_variations: true } },
  { id: 'COLOR', name: 'Color', value_type: 'string', tags: { required: true } },
  { id: 'GTIN', name: 'Código de barras', value_type: 'string', tags: { conditional_required: true } },
  { id: 'EMPTY_GTIN_REASON', name: 'Razón de GTIN vacío', value_type: 'list', tags: { conditional_required: true, hidden: true },
    values: [{ id: '17055160', name: 'El producto no tiene código registrado' }, { id: '17055161', name: 'Otra razón' }] },
  { id: 'PANT_TYPE', name: 'Tipo', value_type: 'string', tags: { required: true, read_only: true } },
  { id: 'UNITS_PER_PACK', name: 'Unidades por paquete', value_type: 'number', tags: { conditional_required: true } },
  { id: 'GRADING', name: 'Estado', value_type: 'list', tags: { conditional_required: true, new_hidden: true },
    values: [{ id: '1', name: 'Excelente' }] },
  { id: 'ITEM_CONDITION', name: 'Condición', value_type: 'list', tags: {} },
  { id: 'SIZE_GRID_ID', name: 'Guía', value_type: 'string', tags: { required: true } },
  { id: 'NOTAS', name: 'Notas', value_type: 'string', tags: {} },
];

/** La API de ML en memoria: responde lo justo y anota cada llamada. */
class SimML {
  paquetes = new Map<string, unknown>();   // #1262
  llamadas: Llamada[] = [];
  tags: string[] = [];
  refrescos = 0;
  refreshVigente = 'RT-0';
  fallar401 = 0;
  /** Se corre antes de contestar cada peticion (para simular que pasa algo en medio). */
  antesDe: ((l: Llamada) => Promise<void>) | null = null;
  rechazarItem: unknown = null;
  items = new Map<string, { id: string; status: string; available_quantity: number; sub_status?: string[]; tags?: string[] }>();
  ordenes = new Map<string, unknown>();
  /** Lo que contesta GET /orders/{id} si difiere de lo que trae la busqueda (#621). */
  detalle = new Map<string, unknown>();
  /** #637/#901: lo que contesta GET /items/{id}/visits/time_window segun el id pedido; null = ML no lo contesta (404). */
  visitas: ((id: string, consulta: URLSearchParams) => { status?: number; cuerpo: unknown }) | null = null;
  bulk: ((ids: string[]) => { status?: number; cuerpo: unknown }) | null = null;   // #1116: respuesta de /items/bulk a la medida
  /** Costos de envio por shipment (GET /shipments/{id}/costs); `fallarEnvios` los hace responder 500; `fallarOrdenes` hace lo mismo con GET /orders/{id}. */
  envios = new Map<string, unknown>();
  fallarEnvios = false;
  fallarOrdenes = false;
  /** Guias de Mercado Envios (#691): bytes por shipment y formato (`pdf`/`zpl2`); sin entrada = ML contesta 400 (envio no listo). */
  guias = new Map<string, Uint8Array>();
  productoActivo = true;
  /** #871: precio (pesos) del ganador de la buy box de cualquier producto de catalogo; null = sin ganador. */
  buyBox: number | null = null;
  /** #871: GET /products/{id}/items; null = ML no lo contesta (404). */
  itemsProducto: unknown = null;
  /** #871: GET /suggestions/items/{id}/details por articulo; sin entrada = 404. */
  sugerencias = new Map<string, { status?: number; cuerpo: unknown }>();
  /** Lo que contesta la IA (Gemini) a la propuesta de atributos (por omisión, nada); null = no responde. Cada cuerpo pedido se anota en `pedidosIA`. */
  ia: ((cuerpo: any) => Record<string, string>) | null = () => ({});
  pedidosIA: any[] = [];
  catalogo: { status?: number; cuerpo: unknown } = { cuerpo: { results: [{
    id: 'MLM2001', name: 'Lanzador SplatRball 800 Pyro', settings: { listing_strategy: 'catalog_required' },
    pictures: [{ url: 'http://http2.mlstatic.com/a.jpg', secure_url: 'https://http2.mlstatic.com/a.jpg' }],
    attributes: [{ id: 'BRAND', value_name: 'Splat R Ball' }],
  }] } };
  /** Lo que contesta el diagnostico de fotos (#564): por omision, foto valida. */
  diagnostico: { status?: number; cuerpo: unknown } = { cuerpo: { pictures: [{ id: 'pieza', results: { thumbnail: { action: 'empty', detections: [] } } }] } };
  /** Guias de tallas por genero (#629): lo que contesta POST /catalog/charts/search; `guiaCompleta`, GET /catalog/charts/{id}. */
  guiasDeTallas: Record<string, any[]> = {
    Hombre: [{ id: '26008', names: { MLM: 'Jeans hombre' }, rows: [{ id: '26008:1', attributes: [{ id: 'SIZE', values: [{ name: '32' }] }] }] }],
  };
  guiaCompleta = new Map<string, unknown>();
  /** Respuesta forzada de la busqueda de guias (dominio sin guias, ML caido...). */
  guiasForzadas: { status: number; cuerpo: unknown } | null = null;
  /** #556: atributos de la ficha tecnica de guias (POST /domains/:id/technical_specs?section=grids); null = no se deja leer. */
  fichaGuia: any[] | null = null;
  rechazarGuia: unknown = null;
  /** Categorias que con el token de la app responden 403 y sin token si (#186). 'todo' = tambien sin token. */
  publicasSoloSinToken: false | true | 'todo' = false;

  de(metodo: string, patron: RegExp) { return this.llamadas.filter((l) => l.metodo === metodo && patron.test(l.ruta)); }

  responder(l: Llamada): { status?: number; cuerpo: unknown } {
    const { metodo, ruta } = l;
    if (metodo === 'POST' && ruta === '/oauth/token') {
      if (l.cuerpo.grant_type === 'authorization_code') {
        return { cuerpo: { access_token: 'AT-0', refresh_token: 'RT-0', expires_in: 10800, user_id: 555 } };
      }
      if (l.cuerpo.refresh_token !== this.refreshVigente) {
        return { status: 400, cuerpo: { error: 'invalid_grant', message: 'Error validating grant.' } };
      }
      this.refrescos++;
      this.refreshVigente = `RT-${this.refrescos}`;
      return { cuerpo: { access_token: `AT-${this.refrescos}`, refresh_token: this.refreshVigente, expires_in: 10800, user_id: 555 } };
    }
    if (this.fallar401 > 0 && ruta === '/users/me') { this.fallar401--; return { status: 401, cuerpo: { message: 'invalid access token', error: 'not_found', status: 401 } }; }
    if (metodo === 'GET' && ruta === '/users/me') return { cuerpo: { id: 555, nickname: 'TIENDA', tags: this.tags } };
    const publica = ruta.startsWith('/sites/MLM/domain_discovery/search') || /^\/categories\//.test(ruta);
    if (metodo === 'GET' && publica && this.publicasSoloSinToken && (l.auth || this.publicasSoloSinToken === 'todo')) {
      return { status: 403, cuerpo: { message: 'forbidden', error: 'forbidden', status: 403, cause: [] } };
    }
    if (metodo === 'GET' && ruta.startsWith('/sites/MLM/domain_discovery/search')) {
      if (ruta.includes('sin-resultados')) return { cuerpo: [] };
      return { cuerpo: [
        { domain_id: 'MLM-PANTS', domain_name: 'Pantalones', category_id: 'MLM194175', category_name: 'Pantalones' },
        { domain_id: 'MLM-SHORTS', domain_name: 'Shorts', category_id: 'MLM1234', category_name: 'Shorts' },
      ] };
    }
    if (metodo === 'GET' && ruta.startsWith('/products/search?')) return this.catalogo;
    const producto = /^\/products\/(MLM\d+)$/.exec(ruta);
    if (metodo === 'GET' && producto) {
      return { cuerpo: { id: producto[1], status: this.productoActivo ? 'active' : 'inactive', domain_id: 'MLM-SHORTS', name: 'Lanzador SplatRball 800',
        buy_box_winner: this.buyBox == null ? null : { item_id: 'MLM999', price: this.buyBox, currency_id: 'MXN' } } };
    }
    if (metodo === 'GET' && /^\/products\/MLM\d+\/items$/.test(ruta)) {
      return this.itemsProducto ? { cuerpo: this.itemsProducto } : { status: 404, cuerpo: { message: 'not found', error: 'not_found', status: 404 } };
    }
    const sugerido = /^\/suggestions\/items\/(MLM\d+)\/details$/.exec(ruta);
    if (metodo === 'GET' && sugerido) return this.sugerencias.get(sugerido[1]) ?? { status: 404, cuerpo: { message: 'no suggestion', error: 'not_found', status: 404 } };
    const cat = /^\/categories\/(MLM\d+)$/.exec(ruta);
    if (metodo === 'GET' && cat) return { cuerpo: { id: cat[1], settings: { catalog_domain: cat[1] === 'MLM1234' ? 'MLM-SHORTS' : 'MLM-PANTS' } } };
    if (metodo === 'GET' && ruta === '/categories/MLM194175/attributes') return { cuerpo: ATRIBUTOS };
    if (metodo === 'GET' && /^\/categories\/MLM\d+\/attributes$/.test(ruta)) return { cuerpo: [{ id: 'BRAND', name: 'Marca', value_type: 'string', tags: { required: true } }] };
    if (metodo === 'POST' && ruta === '/catalog/charts/search') {
      if (this.guiasForzadas) return this.guiasForzadas;
      // Como ML: sitio, vendedor, dominio y los atributos `grid_template_required` son obligatorios.
      const genero = l.cuerpo.attributes?.find((a: any) => a.id === 'GENDER')?.values?.[0]?.name;
      if (!l.cuerpo.domain_id || !l.cuerpo.seller_id || l.cuerpo.site_id !== 'MLM' || !genero) {
        return { status: 400, cuerpo: { error: 'filters_validation_error', message: 'Filters validation errors found', status: 400,
          errors: [{ code: 'missing_filter', message: 'GENDER filter is missing' }] } };
      }
      const charts = this.guiasDeTallas[genero] ?? [];
      return { cuerpo: { paging: { total: charts.length, offset: 0, limit: 50 }, charts } };
    }
    if (metodo === 'POST' && ruta === '/domains/MLM-PANTS/technical_specs?section=grids') {
      // Como en la doc: los atributos vienen anidados en componentes.
      return this.fichaGuia ? { cuerpo: { input: { groups: [{ id: 'SIZE_CHART', components: [{ component: 'GRID', components: this.fichaGuia.map((a) => ({ attributes: [a] })) }] }] } } }
        : { status: 403, cuerpo: { message: 'forbidden', error: 'forbidden', status: 403 } };
    }
    if (metodo === 'POST' && ruta === '/catalog/charts') {
      if (this.rechazarGuia) return { status: 400, cuerpo: this.rechazarGuia };
      const genero = l.cuerpo.attributes.find((a: any) => a.id === 'GENDER').values[0].name;
      const principal = l.cuerpo.main_attribute.attributes[0].id;
      const guia = { id: '900', names: l.cuerpo.names, type: 'SPECIFIC', rows: l.cuerpo.rows.map((f: any, i: number) => ({ id: `900:${i + 1}`,
        attributes: [{ id: 'SIZE', values: f.attributes.find((a: any) => a.id === principal).values }, ...f.attributes] })) };
      this.guiasDeTallas[genero] = [guia];
      return { status: 201, cuerpo: guia };
    }
    const guiaTallas = /^\/catalog\/charts\/(\d+)$/.exec(ruta);
    if (metodo === 'GET' && guiaTallas && this.guiaCompleta.has(guiaTallas[1])) return { cuerpo: this.guiaCompleta.get(guiaTallas[1]) };
    if (metodo === 'POST' && ruta === '/pictures/items/upload') return { cuerpo: { id: 'PIC-1' } };
    if (metodo === 'POST' && ruta === '/moderations/pictures/diagnostic') return this.diagnostico;
    if (metodo === 'POST' && ruta === '/items') {
      if (this.rechazarItem) return { status: 400, cuerpo: this.rechazarItem };
      const id = `MLM${100 + this.items.size}`;
      this.items.set(id, { id, status: 'active', available_quantity: l.cuerpo.available_quantity });
      return { status: 201, cuerpo: { id, status: 'active', permalink: `https://articulo.mercadolibre.com.mx/${id}` } };
    }
    if (metodo === 'POST' && /^\/items\/MLM\d+\/description$/.test(ruta)) return { cuerpo: {} };
    const put = /^\/items\/(MLM\d+)$/.exec(ruta);
    if (metodo === 'PUT' && put) {
      const item = this.items.get(put[1]);
      if (item) Object.assign(item, l.cuerpo);
      return { cuerpo: { id: put[1] } };
    }
    // ML retiró el multiget viejo: quien lo use truena aquí igual que en producción.
    if (metodo === 'GET' && ruta.startsWith('/items?ids=')) return { status: 403, cuerpo: { message: 'Resource deprecated - client no longer allowed to consume this resource', error: 'ResourceDeprecated', status: 403 } };
    if (metodo === 'GET' && ruta.startsWith('/items/bulk?ids=')) {
      const ids = new URL(`https://x${ruta}`).searchParams.get('ids')!.split(',');
      return this.bulk ? this.bulk(ids) : { cuerpo: ids.map((id) => this.items.has(id) ? { body: this.items.get(id) } : {}) };
    }
    const uno = /^\/items\/(MLM\d+)\?attributes=/.exec(ruta);
    if (metodo === 'GET' && uno) return this.items.has(uno[1]) ? { cuerpo: this.items.get(uno[1]) } : { status: 404, cuerpo: { message: 'Item not found', error: 'not_found', status: 404 } };
    const visitas = /^\/items\/([^/]+)\/visits\/time_window\?/.exec(ruta);
    if (metodo === 'GET' && visitas && this.visitas) return this.visitas(visitas[1], new URL(`https://x${ruta}`).searchParams);
    if (metodo === 'GET' && ruta.startsWith('/questions/search?')) return { cuerpo: { total: 0, limit: 50, questions: [] } };   // #566
    if (metodo === 'GET' && ruta.startsWith('/orders/search')) return { cuerpo: { results: [...this.ordenes.values()] } };
    // #1262: el estado del envío; si la prueba no dice otra cosa, el paquete no ha salido.
    const paquete = /^\/shipments\/([^/]+)$/.exec(ruta);
    if (metodo === 'GET' && paquete) return { cuerpo: this.paquetes.get(paquete[1]) ?? { status: 'ready_to_ship', substatus: 'printed' } };
    const envio = /^\/shipments\/([^/]+)\/costs$/.exec(ruta);
    if (metodo === 'GET' && envio) {
      if (this.fallarEnvios) return { status: 500, cuerpo: { message: 'internal', error: 'internal_error', status: 500 } };
      return this.envios.has(envio[1]) ? { cuerpo: this.envios.get(envio[1]) } : { status: 404, cuerpo: { message: 'no shipment', error: 'not_found', status: 404 } };
    }
    const etiqueta = /^\/shipment_labels\?shipment_ids=([^&]+)&response_type=(pdf|zpl2)$/.exec(ruta);
    if (metodo === 'GET' && etiqueta) {
      return this.guias.has(`${etiqueta[1]}:${etiqueta[2]}`) ? { cuerpo: this.guias.get(`${etiqueta[1]}:${etiqueta[2]}`) }
        : { status: 400, cuerpo: { message: 'shipment not ready to print', error: 'bad_request', status: 400 } };
    }
    const orden = /^\/orders\/(\d+)$/.exec(ruta);
    if (metodo === 'GET' && orden && this.fallarOrdenes) return { status: 500, cuerpo: { message: 'internal', error: 'internal_error', status: 500 } };
    if (metodo === 'GET' && orden && this.detalle.has(orden[1])) return { cuerpo: this.detalle.get(orden[1]) };
    if (metodo === 'GET' && orden) {
      return this.ordenes.has(orden[1]) ? { cuerpo: this.ordenes.get(orden[1]) } : { status: 404, cuerpo: { message: 'Order not found', error: 'not_found', status: 404 } };
    }
    return { status: 404, cuerpo: { message: `no simulado: ${metodo} ${ruta}`, error: 'not_found', status: 404 } };
  }
}

function instalar(sim: SimML) {
  globalThis.fetch = (async (entrada: unknown, init: RequestInit = {}) => {
    const u = new URL(String(entrada));
    if (u.origin === 'https://generativelanguage.googleapis.com') {
      const pedido = JSON.parse(String(init.body));
      sim.pedidosIA.push(pedido);
      if (!sim.ia) throw new Error('la IA simulada no responde');
      const texto = JSON.stringify(sim.ia(pedido));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: texto }] } }] }), { status: 200 });
    }
    assert.equal(u.origin, 'https://api.mercadolibre.com', 'solo se habla con la API de ML');
    const cuerpo = init.body instanceof URLSearchParams ? Object.fromEntries(init.body)
      : init.body instanceof FormData ? { archivo: (init.body.get('file') as File).size, tipo: (init.body.get('file') as File).type }
      : init.body ? JSON.parse(String(init.body)) : undefined;
    const llamada = { metodo: init.method ?? 'GET', ruta: u.pathname + u.search, cuerpo, auth: new Headers(init.headers).get('authorization') };
    sim.llamadas.push(llamada);
    await sim.antesDe?.(llamada);
    const { status = 200, cuerpo: respuesta } = sim.responder(llamada);
    if (respuesta instanceof Uint8Array) return new Response(respuesta, { status, headers: { 'content-type': 'application/octet-stream' } });
    return new Response(JSON.stringify(respuesta), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

type Tienda = ReturnType<typeof tienda> & { sim: SimML };

/** Una tienda con ML configurada (y conectada, salvo que se diga lo contrario) y su simulacion. */
async function conML(prueba: (t: Tienda) => Promise<void>, conectada = true) {
  const t = Object.assign(tienda(), { sim: new SimML() });
  Object.assign(t.env, {
    ML_CLIENT_ID: '123', ML_CLIENT_SECRET: 'secreto-de-la-app', ML_LLAVE_TOKENS: LLAVE,
    ML_RUTA_NOTIFICACIONES: RUTA, ML_REDIRECT_URI: 'https://escaner.prueba/ml/callback',
    MODELO_ANALISIS: 'gemini', GEMINI_API_KEY: 'prueba',
  });
  instalar(t.sim);
  try {
    if (conectada) {
      await guardarTokens(t.env, { access_token: 'AT-0', refresh_token: 'RT-0', expires_in: 10800, user_id: 555 });
      t.db.prepare(`update ml_cuenta set nickname = 'TIENDA' where id = 1`).run();
    }
    await prueba(t);
  } finally {
    globalThis.fetch = fetchReal;
  }
}

const jpeg = (ancho: number, alto: number) => Uint8Array.from([
  0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, alto >> 8, alto & 255, ancho >> 8, ancho & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
]);

let consecutivo = 100;
/** Una pieza publicable (revisada, con foto, etiqueta ED-, existencias) salvo lo que se cambie. */
function pieza(t: Tienda, extra: Record<string, unknown> = {}): string {
  const n = ++consecutivo;
  const fila = {
    id: `b${String(n).padStart(7, '0')}-1111-4111-8111-111111111111`, codigo: `ED-${String(n).padStart(6, '0')}`,
    nombre: "Jeans Levi's 501 Hombre", marca: "Levi's", categoria: 'ropa', precio: 25000, estado_fisico: 'nuevo',
    estado_analisis: 'listo', destino: 'etiqueta', sin_inventario: 0, stock: 3, ...extra,
  } as Record<string, any>;
  fila.foto_key = extra.foto_key ?? `fotos/${fila.id}.jpg`;
  t.db.prepare(
    `insert into productos (id, codigo, nombre, marca, categoria, precio, estado_fisico, estado_analisis, destino, sin_inventario,
                            stock, foto_key, talla, upc, semana_ingreso, creado_en, actualizado_en)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'S40', ?, '')`,
  ).run(fila.id, fila.codigo, fila.nombre, fila.marca, fila.categoria, fila.precio, fila.estado_fisico, fila.estado_analisis,
    fila.destino, fila.sin_inventario, fila.stock, fila.foto_key, fila.talla ?? null, fila.upc ?? null, new Date(2026, 9, 1, 0, 0, n).toISOString());
  if (fila.foto_key) (t.env.FOTOS as any).objetos.set(fila.foto_key, jpeg(1200, 1200).buffer);
  return fila.id;
}

const cuerpoPublicar = (extra: Record<string, unknown> = {}) => ({
  titulo: 'Jeans Levis 501 Hombre', categoria_id: 'MLM194175', precio_ml: 29900,
  atributos: [{ id: 'BRAND', value_name: "Levi's" }, { id: 'SIZE', value_name: '32' }, { id: 'COLOR', value_name: 'Azul' }],
  guia_fila_id: '26008:1', descripcion: 'Jeans nuevos', ...extra,
});

/** #724: lo que hace la ruta cuando alguien escanea la etiqueta en piso; los demás tests parten de piezas ya confirmadas. */
const confirmarEnPiso = (t: Tienda, id: string) =>
  t.db.prepare(`update productos set existencia_confirmada_en = '2026-11-04T12:00:00.000Z', existencia_confirmada_por = ? where id = ?`).run(DUENO, id);
const publicarPieza = async (t: Tienda, id = pieza(t)) => {
  confirmarEnPiso(t, id);
  const r = await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar());
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  return { id, itemId: r.cuerpo.publicacion.ml_item_id as string };
};

const stockDe = (t: Tienda, id: string) => (t.db.prepare('select stock from productos where id = ?').get(id) as { stock: number }).stock;
const estadoDe = (t: Tienda, id: string) => (t.db.prepare('select estado from ml_publicaciones where producto_id = ?').get(id) as { estado: string }).estado;
const orden = (id: number, estado: string, items: [string, number][], vendedor = 555) =>
  ({ id, status: estado, seller: { id: vendedor }, shipping: { id: `E${id}` }, order_items: items.map(([item, quantity]) => ({ item: { id: item }, quantity })) });
const avisar = (t: Tienda, recurso: string, extra: Record<string, unknown> = {}) =>
  t.pedir(`/api/ml/notificaciones/${RUTA}`, { topic: 'orders_v2', resource: recurso, user_id: 555, application_id: 123, ...extra });

/* ---------- precio y utilidades ---------- */

test('precio ML: precio de tienda + %, al peso y sin X9, nunca menos de $35', () => {
  assert.equal(precioML(25000, 20), 30000);
  assert.equal(precioML(25000, 30), 32500);
  assert.equal(precioML(24900, 20), 29900);   // $298.80 -> $299, sin quebrar a X9
  assert.equal(precioML(24800, 20), 29800);   // $297.60 -> $298 (al peso, no a X9)
  assert.equal(precioML(4900, 20), 5900);
  assert.equal(precioML(900, 20), 3500);
  assert.equal(precioML(1900, 0), 3500);
});

test('precio desde la referencia de ML: referencia - descuento, al peso, nunca menos de $35 (#871)', () => {
  assert.equal(precioDesdeReferencia(50000, 20), 40000);
  assert.equal(precioDesdeReferencia(49900, 20), 39900);    // $399.20 -> $399, sin X9
  assert.equal(precioDesdeReferencia(34567, 25), 25900);    // $259.2525 -> $259
  assert.equal(precioDesdeReferencia(4000, 20), 3500);       // $32 -> mínimo $35
  assert.equal(precioDesdeReferencia(10000, 90), 3500);
});

test('título: sin puntuación, con la marca, máximo 60 sin cortar palabras; JPEG: lee sus medidas', () => {
  assert.equal(tituloML("Jeans Levi's 501 Hombre", "Levi's"), 'Jeans Levis 501 Hombre');
  assert.equal(tituloML('Playera estampada', 'Nike'), 'Nike Playera estampada');
  const largo = tituloML('Chamarra impermeable ligera para correr en montaña con capucha ajustable y bolsillos', '');
  assert.ok(largo.length <= 60 && !largo.endsWith(' '), largo);
  assert.deepEqual(dimensionesJpeg(jpeg(640, 480)), { ancho: 640, alto: 480 });
  assert.equal(dimensionesJpeg(new Uint8Array([1, 2, 3])), null);
});

/* ---------- conexión y tokens ---------- */

test('estado: sin conectar muestra qué falta (nombres, nunca valores); conectada, el vendedor y la config', async () => {
  const sin = tienda();
  const r = await sin.pedir('/api/ml/estado');
  assert.equal(r.status, 200);
  assert.equal(r.cuerpo.conectado, false);
  assert.equal(r.cuerpo.usuario, null);
  assert.deepEqual(r.cuerpo.config, { ml_pct: 20, ml_tipo_publicacion: 'gold_special', ml_descuento_referencia: 20 });
  assert.deepEqual(r.cuerpo.faltan, ['ML_CLIENT_ID', 'ML_CLIENT_SECRET', 'ML_LLAVE_TOKENS', 'ML_RUTA_NOTIFICACIONES', 'ML_REDIRECT_URI']);

  await conML(async (t) => {
    t.sim.tags = ['user_product_seller'];
    await mlFetch(t.env, '/users/me');   // aprende los tags
    const e = (await t.pedir('/api/ml/estado')).cuerpo;
    assert.equal(e.conectado, true);
    assert.deepEqual(e.usuario, { id: '555', nickname: 'TIENDA' });
    assert.equal(e.user_product_seller, false);   // lo aprende preparar/publicar
    assert.deepEqual(e.faltan, []);
  });
});

test('OAuth: conectar manda a ML con state y PKCE; el retorno guarda tokens cifrados', async () => {
  await conML(async (t) => {
    const salto = await t.pedir('/api/ml/conectar');
    assert.equal(salto.status, 302);
    const ml = new URL(salto.ubicacion!);
    assert.equal(ml.origin + ml.pathname, 'https://auth.mercadolibre.com.mx/authorization');
    assert.equal(ml.searchParams.get('client_id'), '123');
    assert.equal(ml.searchParams.get('redirect_uri'), 'https://escaner.prueba/ml/callback');
    assert.equal(ml.searchParams.get('code_challenge_method'), 'S256');
    const state = ml.searchParams.get('state')!;

    const vuelta = await t.pedir(`/ml/callback?code=TG-1&state=${state}`);
    assert.equal(vuelta.status, 302);
    assert.equal(new URL(vuelta.ubicacion!).pathname + new URL(vuelta.ubicacion!).search, '/mercadolibre?conectado=1');
    const canje = t.sim.de('POST', /^\/oauth\/token$/)[0].cuerpo;
    assert.equal(canje.grant_type, 'authorization_code');
    assert.equal(canje.code, 'TG-1');
    assert.equal(canje.redirect_uri, 'https://escaner.prueba/ml/callback');
    assert.ok(canje.code_verifier && canje.client_secret);

    const fila = t.db.prepare('select * from ml_cuenta where id = 1').get() as Record<string, string>;
    assert.equal(fila.ml_user_id, '555');
    assert.equal(fila.nickname, 'TIENDA');
    for (const valor of Object.values(fila)) assert.ok(!String(valor).includes('AT-0') && !String(valor).includes('RT-0'), 'token en claro en D1');
    assert.notEqual(fila.access_token_cifrado, '');
    // Se descifra al usarlo: ML recibe el token de verdad.
    await mlFetch(t.env, '/users/me');
    assert.equal(t.sim.de('GET', /^\/users\/me$/).at(-1)!.auth, 'Bearer AT-0');

    // El state es de un solo uso, y uno inventado no sirve.
    assert.match((await t.pedir(`/ml/callback?code=TG-1&state=${state}`)).ubicacion!, /error=estado_invalido/);
    assert.match((await t.pedir('/ml/callback?code=TG-1&state=inventado')).ubicacion!, /error=estado_invalido/);
    assert.match((await t.pedir('/ml/callback?error=access_denied')).ubicacion!, /error=access_denied/);
  }, false);
});

test('refresh: dos peticiones con el token vencido gastan UN solo refresh token', async () => {
  await conML(async (t) => {
    t.db.prepare(`update ml_cuenta set expira_en = '2020-01-01T00:00:00.000Z'`).run();
    await Promise.all([mlFetch(t.env, '/users/me'), mlFetch(t.env, '/users/me')]);
    assert.equal(t.sim.refrescos, 1);
    assert.equal(t.sim.de('POST', /^\/oauth\/token$/).length, 1);
    assert.deepEqual(t.sim.de('GET', /^\/users\/me$/).map((l) => l.auth), ['Bearer AT-1', 'Bearer AT-1']);
    // El refresh token nuevo quedo guardado: el siguiente refresh usa RT-1.
    t.db.prepare(`update ml_cuenta set expira_en = '2020-01-01T00:00:00.000Z'`).run();
    await mlFetch(t.env, '/users/me');
    assert.equal(t.sim.refreshVigente, 'RT-2');
  });
});

test('refresh con invalid_grant: la cuenta queda desconectada y se pide reconectar', async () => {
  await conML(async (t) => {
    t.sim.refreshVigente = 'otro';
    t.db.prepare(`update ml_cuenta set expira_en = '2020-01-01T00:00:00.000Z'`).run();
    await assert.rejects(mlFetch(t.env, '/users/me'), /venció/);
    assert.equal((await t.pedir('/api/ml/estado')).cuerpo.conectado, false);
    const r = await t.pedir(`/api/ml/preparar/${pieza(t)}`, {});
    assert.equal(r.status, 409);
    assert.match(r.cuerpo.error, /no está conectado/);
  });
});

test('un 401 de ML renueva el token una vez y reintenta', async () => {
  await conML(async (t) => {
    t.sim.fallar401 = 1;
    const yo = await mlFetch(t.env, '/users/me');
    assert.equal(yo.id, 555);
    assert.equal(t.sim.refrescos, 1);
    assert.equal(t.sim.de('GET', /^\/users\/me$/).at(-1)!.auth, 'Bearer AT-1');
  });
});

/* ---------- preparar ---------- */

test('preparar: categoría, atributos pedidos, precio con ml_pct, guía de tallas', async () => {
  await conML(async (t) => {
    t.sim.ia = () => ({ GENDER: 'Hombre' });   // #629: sin género ML no deja buscar guías
    const id = pieza(t);
    const r = await t.pedir(`/api/ml/preparar/${id}`, {});
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    const { producto, propuesta: p } = r.cuerpo;
    assert.deepEqual(producto, { id, codigo: producto.codigo, nombre: "Jeans Levi's 501 Hombre", categoria: 'ropa', marca: "Levi's", precio: 25000, estado_fisico: 'nuevo', stock: 3, talla: null });
    assert.equal(p.titulo, 'Jeans Levis 501 Hombre');
    assert.equal(p.usa_family_name, false);
    assert.deepEqual([p.categoria_id, p.categoria_nombre, p.dominio], ['MLM194175', 'Pantalones', 'MLM-PANTS']);
    assert.equal(p.sugerencias.length, 2);
    assert.equal(p.precio_ml, 32000);   // #1254: $300 cae en banda muerta y sube a $320, como ya hacía el lote
    assert.equal(p.precio_referencia, null);
    assert.equal(p.tipo_publicacion, 'gold_special');
    const ids = p.atributos.map((a: any) => a.id);
    // Lo obligatorio, sin lo que ML llena o el sistema pone; el GTIN deja de ser obligatorio con razon de vacio.
    assert.deepEqual([...ids].sort(), ['BRAND', 'COLOR', 'EMPTY_GTIN_REASON', 'GENDER', 'GTIN', 'MODEL', 'SIZE', 'UNITS_PER_PACK']);
    assert.equal(p.atributos.find((a: any) => a.id === 'GTIN').requerido, false);
    assert.deepEqual(p.atributos.find((a: any) => a.id === 'BRAND').valor_sugerido, { id: null, nombre: "Levi's" });
    assert.equal(p.atributos.find((a: any) => a.id === 'EMPTY_GTIN_REASON').valor_sugerido.id, '17055160');
    assert.deepEqual(p.atributos.find((a: any) => a.id === 'GENDER').valores[0], { id: '339666', nombre: 'Hombre' });
    assert.deepEqual(p.guia_tallas, { requerida: true, filtros: ['GENDER'], guias: [{ id: '26008', nombre: 'Jeans hombre', filas: [{ id: '26008:1', talla: '32' }] }] });
    // La ropa no va al catálogo: sin referencia de ML, solo el aviso del respaldo (#871).
    assert.deepEqual(p.avisos, [AVISO_SIN_REF]);
    assert.equal(t.sim.de('POST', /^\/catalog\/charts\/search$/)[0].cuerpo.domain_id, 'PANTS');
    assert.equal(t.sim.de('POST', /^\/items$/).length, 0, 'preparar no publica nada');

    // Con ml_pct 30 y user_product_seller: otro precio y family_name.
    assert.equal((await t.pedir('/api/ml/config', { ml_pct: 30 }, 'PUT')).status, 200);
    t.sim.tags = ['user_product_seller'];
    const q = (await t.pedir(`/api/ml/preparar/${id}`, {})).cuerpo.propuesta;
    assert.equal(q.precio_ml, 32500);
    assert.equal(q.usa_family_name, true);
  });
});

test('preparar: la talla de la pieza va en producto y llena SIZE (adulto y de niño)', () => conML(async (t) => {
  const adulto = (await t.pedir(`/api/ml/preparar/${pieza(t, { talla: 'M' })}`, {})).cuerpo;
  assert.equal(adulto.producto.talla, 'M');
  assert.deepEqual(adulto.propuesta.atributos.find((a: any) => a.id === 'SIZE').valor_sugerido, { id: null, nombre: 'M' });
  const nino = (await t.pedir(`/api/ml/preparar/${pieza(t, { talla: 'Niño 6 años / S' })}`, {})).cuerpo;
  assert.equal(nino.producto.talla, 'Niño 6 años / S');
  assert.deepEqual(nino.propuesta.atributos.find((a: any) => a.id === 'SIZE').valor_sugerido, { id: null, nombre: '6 años' });
  assert.equal((await t.pedir(`/api/ml/preparar/${pieza(t)}`, {})).cuerpo.producto.talla, null);
}));

/* ---------- guias de tallas (#629) ---------- */

const buscarGuias = (t: Tienda, cuerpo: unknown) => t.pedir('/api/ml/guias', cuerpo as any);
const busquedas = (t: Tienda) => t.sim.de('POST', /^\/catalog\/charts\/search$/);

test('guías (#629): la búsqueda lleva sitio, vendedor, dominio sin prefijo y el género; sin eso ML la rechaza', () => conML(async (t) => {
  t.sim.ia = () => ({ GENDER: 'Hombre' });
  const g = (await t.pedir(`/api/ml/preparar/${pieza(t)}`, {})).cuerpo.propuesta.guia_tallas;
  assert.equal(g.aviso, undefined);
  assert.equal(g.guias.length, 1);
  assert.deepEqual(busquedas(t)[0].cuerpo, { site_id: 'MLM', seller_id: 555, domain_id: 'PANTS', attributes: [{ id: 'GENDER', values: [{ name: 'Hombre' }] }] });
}));

test('guías (#629): sin género no se pregunta a ML; se pide elegirlo, y al elegirlo aparecen sin rehacer la propuesta', () => conML(async (t) => {
  const p = (await t.pedir(`/api/ml/preparar/${pieza(t)}`, {})).cuerpo.propuesta;
  assert.deepEqual(p.guia_tallas.guias, []);
  assert.match(p.guia_tallas.aviso, /Elige «Género»/);
  assert.equal(busquedas(t).length, 0);

  // El formulario manda el valor como lo publica: value_id para una lista.
  const r = await buscarGuias(t, { categoria_id: 'MLM194175', atributos: [{ id: 'GENDER', value_id: '339666' }] });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(r.cuerpo.guia_tallas.guias, [{ id: '26008', nombre: 'Jeans hombre', filas: [{ id: '26008:1', talla: '32' }] }]);
  assert.equal(busquedas(t)[0].cuerpo.domain_id, 'PANTS', 'el dominio sale de la categoría');
}));

test('guías (#629): al cambiar de categoría manda el género elegido en el formulario, no el que propuso la IA; y el dominio sale de la categoría', () => conML(async (t) => {
  t.sim.ia = () => ({ GENDER: 'Mujer' });
  // Categoría elegida fuera de las sugerencias: antes se buscaba sin domain_id.
  const responder = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => l.ruta === '/categories/MLM777/attributes' ? { cuerpo: ATRIBUTOS } : responder(l);
  const r = await t.pedir(`/api/ml/preparar/${pieza(t)}`, { categoria_id: 'MLM777', atributos: [{ id: 'GENDER', value_id: '339666' }] });
  assert.equal(r.cuerpo.propuesta.guia_tallas.guias.length, 1, JSON.stringify(r.cuerpo.propuesta.guia_tallas));
  assert.deepEqual([busquedas(t)[0].cuerpo.domain_id, busquedas(t)[0].cuerpo.attributes[0].values[0].name], ['PANTS', 'Hombre']);
}));

test('guías (#629): las que llegan sin filas se leen una por una; las propias van primero y se dice de qué tipo son', () => conML(async (t) => {
  const filas = (id: string) => [{ id: `${id}:1`, attributes: [{ id: 'FOOT_LENGTH', values: [{ name: '24 cm' }] }, { id: 'SIZE', values: [{ name: '24' }] }] }];
  t.sim.guiasDeTallas.Mujer = [
    { id: '1', names: { MLM: 'Marca X' }, type: 'BRAND', rows: [] }, {},
    { id: '2', names: { MLM: 'Calzado mujer' }, type: 'STANDARD', rows: [] },
    { id: '3', names: { MLM: 'Mis sandalias' }, type: 'SPECIFIC', rows: [] },
  ];
  for (const id of ['2', '3']) t.sim.guiaCompleta.set(id, { id, rows: filas(id) });   // la 1 no se deja leer: no se ofrece vacía
  const { guias } = (await buscarGuias(t, { categoria_id: 'MLM194175', atributos: [{ id: 'GENDER', value_id: '339665' }] })).cuerpo.guia_tallas;
  assert.deepEqual(guias, [
    { id: '3', nombre: 'Mis sandalias', filas: [{ id: '3:1', talla: '24' }] },
    { id: '2', nombre: 'Calzado mujer (estándar de Mercado Libre)', filas: [{ id: '2:1', talla: '24' }] },
  ]);
}));

test('guías (#629): cada falla dice qué hacer; si el dominio no usa guías, no se exige', () => conML(async (t) => {
  const pedir = async () => (await buscarGuias(t, { categoria_id: 'MLM194175', atributos: [{ id: 'GENDER', value_id: '339665' }] })).cuerpo.guia_tallas;
  assert.match((await pedir()).aviso, /No tienes guía de tallas.*Mi cuenta → Guía de tallas\) con Género «Mujer».*Volver a buscar guías/);

  t.sim.guiasForzadas = { status: 400, cuerpo: { error: 'x', message: 'Filters validation errors found', status: 400, errors: [{ code: 'invalid', message: 'GENDER filter has an invalid value' }] } };
  const rechazo = await pedir();
  assert.equal(rechazo.requerida, true);
  assert.match(rechazo.aviso, /no aceptó la búsqueda de guías con Género «Mujer».*GENDER filter has an invalid value.*Revisa esos datos/);

  t.sim.guiasForzadas = { status: 500, cuerpo: { message: 'internal' } };
  assert.match((await pedir()).aviso, /no contestó.*Volver a buscar guías/);

  t.sim.guiasForzadas = { status: 400, cuerpo: { error: 'domain_not_active', message: 'Domain MLM-PANTS is not active to be used in charts.', status: 400 } };
  assert.equal(await pedir(), null);
  assert.equal((await buscarGuias(t, { categoria_id: '../x' })).status, 400);
}));

/* ---------- crear la guia de tallas desde la app (#556) ---------- */

const FICHA_PANTALON = [
  { id: 'GENDER', name: 'Género', value_type: 'string', tags: ['fixed', 'required'] },
  { id: 'BRAND', name: 'Marca', value_type: 'string', tags: ['required'] },
  { id: 'SIZE', name: 'Talla', value_type: 'string', tags: ['main_attribute_candidate'] },
  { id: 'FILTRABLE_SIZE', name: 'Talla estándar', value_type: 'list', tags: ['hidden', 'read_only', 'required'],
    values: ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'].map((name, i) => ({ id: `F${i}`, name })) },
  { id: 'WAIST_CIRCUMFERENCE_FROM', name: 'Cintura desde', value_type: 'number_unit', tags: ['BODY_MEASURE', 'required'] },
  { id: 'HIP_CIRCUMFERENCE_FROM', name: 'Cadera desde', value_type: 'number_unit', tags: ['BODY_MEASURE', 'required'] },
  { id: 'GARMENT_LENGTH_FROM', name: 'Largo de la prenda', value_type: 'number_unit', tags: ['CLOTHING_MEASURE', 'required'] },
];
const DE_HOMBRE = { categoria_id: 'MLM194175', atributos: [{ id: 'GENDER', value_id: '339666' }, { id: 'BRAND', value_name: "Levi's" }] };
const crearGuia = (t: Tienda, cuerpo: unknown = DE_HOMBRE) => t.pedir('/api/ml/guias/crear', cuerpo as any);
const creadas = (t: Tienda) => t.sim.de('POST', /^\/catalog\/charts$/);
const sinGuias = (t: Tienda, ficha: any[] | null = FICHA_PANTALON) => { t.sim.guiasDeTallas = {}; t.sim.fichaGuia = ficha; };

test('guías (#556): sin guía se enseña la tabla y no se crea nada hasta pedirlo; al pedirlo se crea y queda lista para publicar', () => conML(async (t) => {
  sinGuias(t);
  const antes = (await buscarGuias(t, DE_HOMBRE)).cuerpo.guia_tallas;
  assert.deepEqual(antes.nueva.columnas, ['Talla', 'Talla estándar', 'Cintura desde (cm)', 'Cadera desde (cm)']);
  assert.deepEqual(antes.nueva.filas[2], ['S', 'S', '78', '98']);
  assert.equal(creadas(t).length, 0);

  const r = await crearGuia(t);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.guia_tallas.guias[0].id, '900');
  assert.deepEqual(r.cuerpo.guia_tallas.guias[0].filas[2], { id: '900:3', talla: 'S' });
  const enviado = creadas(t)[0].cuerpo;
  assert.deepEqual([enviado.domain_id, enviado.site_id, enviado.main_attribute], ['PANTS', 'MLM', { attributes: [{ site_id: 'MLM', id: 'SIZE' }] }]);
  assert.match(enviado.names.MLM, /^[\p{L}\p{N} ]{1,60}$/u);
  assert.deepEqual(enviado.attributes, [{ id: 'GENDER', values: [{ name: 'Hombre' }] }, { id: 'BRAND', values: [{ name: "Levi's" }] }]);
  assert.deepEqual(enviado.rows[2].attributes, [
    { id: 'SIZE', values: [{ name: 'S' }] }, { id: 'FILTRABLE_SIZE', values: [{ id: 'F2', name: 'S' }] },
    { id: 'WAIST_CIRCUMFERENCE_FROM', values: [{ name: '78 cm', struct: { number: 78, unit: 'cm' } }] },
    { id: 'HIP_CIRCUMFERENCE_FROM', values: [{ name: '98 cm', struct: { number: 98, unit: 'cm' } }] },
  ]);
}));

test('guías (#556): si ya hay una guía no se crea otra', () => conML(async (t) => {
  t.sim.fichaGuia = FICHA_PANTALON;
  const r = await crearGuia(t);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.guia_tallas.guias[0].id, '26008');
  assert.equal(creadas(t).length, 0);
}));

test('guías (#556): si ML rechaza la guía se dice el motivo', () => conML(async (t) => {
  sinGuias(t);
  t.sim.rechazarGuia = { error: 'chart_validation_error', message: 'Chart validation errors found', status: 400,
    errors: [{ code: 'value_out_of_range', message: 'The value 500 cm is out of range' }] };
  const r = await crearGuia(t);
  assert.equal(r.status, 422, JSON.stringify(r.cuerpo));
  assert.match(r.cuerpo.error, /no aceptó la guía/);
  assert.match(r.cuerpo.detalle, /out of range/);
}));

test('guías (#556): sin tabla para ese género, con un dato que la app no tiene, sin marca o sin ficha, no se ofrece ni se crea', () => conML(async (t) => {
  const revisar = async (motivo: RegExp, cuerpo: unknown = DE_HOMBRE) => {
    const g = (await buscarGuias(t, cuerpo)).cuerpo.guia_tallas;
    assert.equal(g.nueva, undefined);
    assert.match(g.aviso, motivo);
    assert.match(g.aviso, /Mi cuenta → Guía de tallas/, 'queda el camino de siempre');
    assert.equal((await crearGuia(t, cuerpo)).status, 409);
  };
  sinGuias(t, [...FICHA_PANTALON, { id: 'INSEAM', name: 'Entrepierna', value_type: 'number_unit', tags: ['required'] }]);
  await revisar(/«Entrepierna» y la app no tiene ese dato/);
  sinGuias(t);
  await revisar(/pide la marca/, { ...DE_HOMBRE, atributos: [{ id: 'GENDER', value_id: '339666' }] });
  const ninos = [...ATRIBUTOS.filter((a) => a.id !== 'GENDER'), { ...ATRIBUTOS.find((a) => a.id === 'GENDER'), values: [{ id: '339667', name: 'Niños' }] }];
  const responder = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => l.ruta === '/categories/MLM194175/attributes' ? { cuerpo: ninos } : responder(l);
  await revisar(/no tiene para «Niños»/, { ...DE_HOMBRE, atributos: [{ id: 'BRAND', value_name: "Levi's" }] });
  t.sim.responder = responder;
  sinGuias(t, null);
  await revisar(/No tienes guía/);
  assert.equal(creadas(t).length, 0);
}));

test('guías (#556): en calzado el largo del pie es la talla en cm de la pieza', () => conML(async (t) => {
  sinGuias(t, [
    { id: 'MANUFACTURER_SIZE', name: 'Talla de marca', value_type: 'string', tags: ['main_attribute_candidate'] },
    { id: 'FOOT_LENGTH', name: 'Largo del pie', value_type: 'number_unit', tags: ['required'] },
  ]);
  const r = await crearGuia(t);
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const fila = creadas(t)[0].cuerpo.rows.find((f: any) => f.attributes[0].values[0].name === '26.5');
  assert.deepEqual(fila.attributes[1], { id: 'FOOT_LENGTH', values: [{ name: '26.5 cm', struct: { number: 26.5, unit: 'cm' } }] });
}));

/* ---------- atributos propuestos (#555) ---------- */

const atributo = (r: any, id: string) => r.cuerpo.propuesta.atributos.find((a: any) => a.id === id);

/* ---------- categoria segun la talla de niño (#558) ---------- */

test('para quién (#558): manda la talla «Niño»; en meses es bebé; sin talla de niño, la clasificación', () => {
  assert.equal(paraQuien('Niño 12-18 meses / S', null), 'bebe');
  assert.equal(paraQuien('Niño 6 años / S', null), 'menor');
  assert.equal(paraQuien('Niño 6 años', 'nina'), 'nina');
  assert.equal(paraQuien('Niño 19', 'mujer'), 'menor', 'una talla de niño nunca es de adulto');
  assert.equal(paraQuien('Niño Unitalla', ''), 'menor');
  assert.equal(paraQuien('M', 'hombre'), 'hombre');
  assert.equal(paraQuien(null, 'bebe'), 'bebe');
  assert.equal(paraQuien('M', null), '');
});

test('consulta de categoría (#558): agrega la palabra solo a lo de menores y solo si el título no la dice', () => {
  assert.equal(consultaCategoria('Pantalon Carters', 'bebe'), 'Pantalon Carters bebé');
  assert.equal(consultaCategoria('Pantalon Carters', 'menor'), 'Pantalon Carters niño');
  assert.equal(consultaCategoria('Vestido flores', 'nina'), 'Vestido flores niña');
  assert.equal(consultaCategoria('Vestido para Niña flores', 'nina'), 'Vestido para Niña flores');
  assert.equal(consultaCategoria('Pantalon femenino', 'menor'), 'Pantalon femenino niño', '«femenino» no es «niño»');
  assert.equal(consultaCategoria('Jeans Levis 501', 'hombre'), 'Jeans Levis 501');
  assert.equal(consultaCategoria('Jeans Levis 501', ''), 'Jeans Levis 501');
});

/** El predictor y las categorias como contesta la API publica de ML (leidas sin sesion el 26/12/2026). */
const conRamaBebes = (t: Tienda) => {
  const PANTALON = { domain_id: 'MLM-PANTS', category_id: 'MLM194175', category_name: 'Pantalones' };
  const BEBE = { domain_id: 'MLM-PANTS', category_id: 'MLM82390', category_name: 'Pantalones' };
  const DEPORTE = { domain_id: 'MLM-SPORT_PANTS', category_id: 'MLM194184', category_name: 'Pants' };
  const rutas: Record<string, string[]> = { MLM194175: ['Ropa, Bolsas y Calzado', 'Pantalones'], MLM82390: ['Bebés', 'Ropa y Calzado para Bebés', 'Pantalones'], MLM194184: ['Ropa, Bolsas y Calzado', 'Ropa Deportiva', 'Pants'] };
  const genero = ATRIBUTOS.map((a) => a.id !== 'GENDER' ? a : { ...a, values: [['339665', 'Mujer'], ['339666', 'Hombre'], ['339668', 'Niñas'], ['339667', 'Niños'], ['371795', 'Bebés'], ['19159491', 'Sin género infantil'], ['110461', 'Sin género']].map(([id, name]) => ({ id, name })) });
  const responder = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => {
    if (l.ruta.startsWith('/sites/MLM/domain_discovery/search')) {
      const q = new URL(`https://x${l.ruta}`).searchParams.get('q')!;
      return { cuerpo: /bebé/.test(q) ? [BEBE] : /niñ[oa]/.test(q) ? [PANTALON, BEBE] : [PANTALON, DEPORTE] };
    }
    const c = /^\/categories\/(MLM\d+)(\/attributes)?$/.exec(l.ruta);
    if (c) return { cuerpo: c[2] ? genero : { id: c[1], path_from_root: rutas[c[1]].map((name) => ({ id: name, name })), settings: { catalog_domain: 'MLM-PANTS' } } };
    return responder(l);
  };
};
const ninio = (t: Tienda, talla: string | null, para: string | null = null) => {
  const id = pieza(t, { nombre: 'Pantalon Carters', marca: 'Carters', talla });
  t.db.prepare('update productos set para = ? where id = ?').run(para, id);
  return id;
};
const buscadas = (t: Tienda) => t.sim.de('GET', /domain_discovery/).map((l) => new URL(`https://x${l.ruta}`).searchParams.get('q'));

test('preparar (#558): talla en meses -> la categoría de Bebés va primero y las del título siguen a la vista, con su ruta', () => conML(async (t) => {
  conRamaBebes(t);
  const { propuesta: p } = (await t.pedir(`/api/ml/preparar/${ninio(t, 'Niño 12-18 meses')}`, {})).cuerpo;
  assert.deepEqual(buscadas(t).sort(), ['Pantalon Carters', 'Pantalon Carters bebé']);
  assert.equal(p.consulta, 'Pantalon Carters bebé');
  assert.equal(p.categoria_id, 'MLM82390');
  assert.deepEqual(p.sugerencias.map((s: any) => [s.categoria_id, s.ruta]), [
    ['MLM82390', 'Bebés › Ropa y Calzado para Bebés'], ['MLM194175', 'Ropa, Bolsas y Calzado'], ['MLM194184', 'Ropa, Bolsas y Calzado › Ropa Deportiva']]);
}));

test('preparar (#558): talla de niño en años -> la categoría general, y la IA no puede elegir un género de adulto', () => conML(async (t) => {
  conRamaBebes(t);
  t.sim.ia = () => ({ GENDER: 'Niñas' });
  const id = ninio(t, 'Niño 6 años / S');
  const r = await t.pedir(`/api/ml/preparar/${id}`, {});
  assert.equal(r.cuerpo.propuesta.categoria_id, 'MLM194175');
  assert.equal(r.cuerpo.propuesta.consulta, 'Pantalon Carters niño');
  assert.deepEqual(t.sim.pedidosIA[0].generationConfig.responseSchema.properties.GENDER.enum, ['Niñas', 'Niños', 'Bebés', 'Sin género infantil', '']);
  assert.equal(atributo(r, 'GENDER').valor_sugerido.nombre, 'Niñas');

  // Cambiar a otra sugerencia (la pantalla devuelve la misma consulta) no pierde las demás.
  const otra = (await t.pedir(`/api/ml/preparar/${id}`, { categoria_id: 'MLM82390', consulta: 'Pantalon Carters niño' })).cuerpo.propuesta;
  assert.equal(otra.categoria_id, 'MLM82390');
  assert.deepEqual(otra.sugerencias.map((s: any) => s.categoria_id), ['MLM194175', 'MLM82390', 'MLM194184']);

  // Lo que gerencia escribe se busca tal cual.
  t.sim.llamadas = [];
  await t.pedir(`/api/ml/preparar/${id}`, { consulta: 'overol' });
  assert.deepEqual(buscadas(t), ['overol']);
}));

test('preparar (#558): el «para quién» de la pieza llena el género; la ropa de adulto se busca igual que antes', () => conML(async (t) => {
  conRamaBebes(t);
  for (const [para, genero] of [['nina', 'Niñas'], ['nino', 'Niños'], ['infantil', 'Sin género infantil'], ['mujer', 'Mujer'], ['adulto', 'Sin género']]) {
    const g = atributo(await t.pedir(`/api/ml/preparar/${ninio(t, null, para)}`, {}), 'GENDER');
    assert.deepEqual([g.valor_sugerido.nombre, g.origen], [genero, 'pieza']);
  }
  t.sim.llamadas = [];
  const { propuesta: p } = (await t.pedir(`/api/ml/preparar/${ninio(t, 'M', 'hombre')}`, {})).cuerpo;
  assert.deepEqual(buscadas(t), ['Pantalon Carters']);
  assert.equal(p.sugerencias[0].ruta, undefined, 'sin nombres repetidos no se piden rutas');
}));

test('GTIN desde el UPC: solo con dígito verificador; se completa el cero perdido', () => {
  assert.equal(gtinDe('012345678905'), '012345678905');   // UPC-A
  assert.equal(gtinDe('12345678905'), '012345678905');    // sin el cero inicial
  assert.equal(gtinDe('4006381333931'), '4006381333931');  // EAN-13
  assert.equal(gtinDe('012345678900'), '');                // dígito verificador malo
  assert.equal(gtinDe(''), '');
  assert.equal(gtinDe(null), '');
  assert.equal(gtinDe('ABC123456789'), '');
});

test('MODEL desde el nombre sin la marca', () => {
  assert.equal(modeloDe("Jeans Levi's 501 Hombre", "Levi's"), 'Jeans 501 Hombre');
  assert.equal(modeloDe('Sartén Tramontina 24 cm', 'tramontina'), 'Sartén 24 cm');
  assert.equal(modeloDe('Licuadora 10 velocidades', ''), 'Licuadora 10 velocidades');
  assert.equal(modeloDe("Levi's", "Levi's"), '');
});

test('preparar: lo que trae la pieza llega propuesto y marcado de dónde sale (marca, talla, modelo, GTIN)', () => conML(async (t) => {
  const r = await t.pedir(`/api/ml/preparar/${pieza(t, { talla: 'M', upc: '012345678905' })}`, {});
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  const ids = r.cuerpo.propuesta.atributos.map((a: any) => a.id);
  // Con GTIN no hace falta la razón de GTIN vacío; GRADING (new_hidden) no aplica a lo nuevo.
  assert.ok(!ids.includes('EMPTY_GTIN_REASON'));
  assert.ok(!ids.includes('GRADING'));
  assert.deepEqual(atributo(r, 'GTIN').valor_sugerido, { id: null, nombre: '012345678905' });
  assert.equal(atributo(r, 'GTIN').origen, 'pieza');
  assert.deepEqual(atributo(r, 'MODEL').valor_sugerido, { id: null, nombre: 'Jeans 501 Hombre' });
  assert.equal(atributo(r, 'MODEL').origen, 'pieza');
  assert.equal(atributo(r, 'BRAND').origen, 'pieza');
  assert.equal(atributo(r, 'SIZE').origen, 'pieza');
  assert.deepEqual(atributo(r, 'UNITS_PER_PACK').valor_sugerido, { id: null, nombre: '1' });
  assert.equal(atributo(r, 'UNITS_PER_PACK').origen, 'defecto');
  // El GTIN con UPC no es obligatorio (la categoría lo acepta vacío con razón) pero sí viaja.
  assert.equal(atributo(r, 'GTIN').requerido, false);
}));

test('preparar: sin UPC válido se propone la razón de GTIN vacío aunque ML la marque hidden', () => conML(async (t) => {
  for (const upc of [null, '', '012345678900']) {
    const r = await t.pedir(`/api/ml/preparar/${pieza(t, { upc })}`, {});
    assert.equal(atributo(r, 'EMPTY_GTIN_REASON').valor_sugerido.id, '17055160', String(upc));
    assert.equal(atributo(r, 'EMPTY_GTIN_REASON').origen, 'defecto');
    assert.equal(atributo(r, 'GTIN').valor_sugerido, null);
  }
}));

test('preparar: GTIN va aunque la categoría no lo marque obligatorio, si la pieza tiene UPC', () => conML(async (t) => {
  const sinGtin = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => l.ruta === '/categories/MLM194175/attributes'
    ? { cuerpo: [{ id: 'BRAND', name: 'Marca', value_type: 'string', tags: { required: true } },
      { id: 'GTIN', name: 'Código de barras', value_type: 'string', tags: {} }] }
    : sinGtin(l);
  const con = await t.pedir(`/api/ml/preparar/${pieza(t, { upc: '012345678905' })}`, {});
  assert.deepEqual(atributo(con, 'GTIN').valor_sugerido, { id: null, nombre: '012345678905' });
  const sin = await t.pedir(`/api/ml/preparar/${pieza(t)}`, {});
  assert.equal(atributo(sin, 'GTIN'), undefined);
}));

test('preparar: lo que la pieza no trae (color, género) lo propone la IA eligiendo de la lista de ML', () => conML(async (t) => {
  t.sim.ia = () => ({ COLOR: 'Azul', GENDER: 'Hombre' });
  const r = await t.pedir(`/api/ml/preparar/${pieza(t, { talla: 'M', upc: '012345678905' })}`, {});
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(t.sim.pedidosIA.length, 1);
  const pedido = t.sim.pedidosIA[0];
  const esquema = pedido.generationConfig.responseSchema;
  // Solo lo que falta: la marca, la talla, el GTIN y el modelo ya los trae la pieza.
  assert.deepEqual(Object.keys(esquema.properties).sort(), ['COLOR', 'GENDER']);
  assert.deepEqual(esquema.properties.GENDER.enum, ['Hombre', 'Mujer', '']);
  assert.equal(esquema.properties.GENDER.type, 'string');
  assert.ok(pedido.contents[0].parts.some((p: any) => p.inlineData), 'la foto va al modelo');
  assert.deepEqual(atributo(r, 'GENDER').valor_sugerido, { id: '339666', nombre: 'Hombre' });
  assert.equal(atributo(r, 'GENDER').origen, 'ia');
  assert.deepEqual(atributo(r, 'COLOR').valor_sugerido, { id: null, nombre: 'Azul' });
  assert.equal(atributo(r, 'COLOR').origen, 'ia');
  assert.equal(atributo(r, 'COLOR').motivo, undefined);
}));

test('preparar: una lista cerrada no acepta lo que la IA invente, y queda con su motivo', () => conML(async (t) => {
  t.sim.ia = () => ({ GENDER: 'Alienígena', COLOR: '' });
  const r = await t.pedir(`/api/ml/preparar/${pieza(t, { talla: 'M' })}`, {});
  assert.equal(atributo(r, 'GENDER').valor_sugerido, null);
  assert.match(atributo(r, 'GENDER').motivo, /IA no lo distinguió/);
  assert.match(atributo(r, 'COLOR').motivo, /IA no lo distinguió/);
}));

test('preparar: la categoría exige MODEL y la pieza no lo tiene -> la IA lo intenta; sin respuesta queda con motivo, sin bloquear en silencio', () => conML(async (t) => {
  // El nombre es solo la marca: no queda modelo.
  const id = pieza(t, { nombre: "Levi's", talla: 'M' });
  t.sim.ia = () => ({ MODEL: '501', COLOR: 'Azul', GENDER: 'Hombre' });
  const conIA = await t.pedir(`/api/ml/preparar/${id}`, {});
  assert.deepEqual(atributo(conIA, 'MODEL').valor_sugerido, { id: null, nombre: '501' });
  assert.equal(atributo(conIA, 'MODEL').origen, 'ia');

  t.sim.ia = null;   // la IA no responde
  const sinIA = await t.pedir(`/api/ml/preparar/${id}`, {});
  assert.equal(sinIA.status, 200, 'la IA caída no rompe preparar');
  const modelo = atributo(sinIA, 'MODEL');
  assert.equal(modelo.valor_sugerido, null);
  assert.equal(modelo.requerido, true);
  assert.match(modelo.motivo, /No se pudo proponer con IA \(la IA no respondió\)/);
  assert.match(atributo(sinIA, 'COLOR').motivo, /No se pudo proponer con IA/);
  // Lo que la pieza sí trae sigue propuesto.
  assert.equal(atributo(sinIA, 'BRAND').origen, 'pieza');
  // Cada obligatorio vacío trae su motivo.
  for (const a of sinIA.cuerpo.propuesta.atributos.filter((x: any) => x.requerido && !x.valor_sugerido)) assert.ok(a.motivo, a.id);
}));

test('preparar: sin marca ni talla el motivo lo dice; sin_ia no llama al modelo', () => conML(async (t) => {
  t.sim.ia = () => ({});
  const r = await t.pedir(`/api/ml/preparar/${pieza(t, { marca: '' })}`, { sin_ia: true });
  assert.equal(t.sim.pedidosIA.length, 0);
  assert.match(atributo(r, 'BRAND').motivo, /no tiene marca/);
  assert.match(atributo(r, 'SIZE').motivo, /no tiene talla/);
}));

test('publicar manda tal cual lo propuesto (GTIN, razón de GTIN vacío, unidades) junto con ITEM_CONDITION', () => conML(async (t) => {
  const id = pieza(t, { upc: '012345678905' });
  const r = await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar({ atributos: [
    { id: 'GTIN', value_name: '012345678905' }, { id: 'MODEL', value_name: 'Jeans 501 Hombre' },
    { id: 'UNITS_PER_PACK', value_name: '1' }, { id: 'GENDER', value_id: '339666' },
  ] }));
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const enviado = t.sim.de('POST', /^\/items$/)[0].cuerpo.attributes;
  assert.deepEqual(enviado.map((a: any) => a.id), ['GTIN', 'MODEL', 'UNITS_PER_PACK', 'GENDER', 'ITEM_CONDITION', 'SIZE_GRID_ID', 'SIZE_GRID_ROW_ID']);
  assert.equal(enviado.find((a: any) => a.id === 'ITEM_CONDITION').value_id, '2230284');
}));

test('preparar: avisos de marca restringida, sin marca, precio mínimo y foto chica', async () => {
  await conML(async (t) => {
    const nike = pieza(t, { marca: 'Nike', nombre: 'Playera Nike', precio: 900, foto_key: 'fotos/chica.jpg' });
    (t.env.FOTOS as any).objetos.set('fotos/chica.jpg', jpeg(400, 300).buffer);
    const avisos: string[] = (await t.pedir(`/api/ml/preparar/${nike}`, {})).cuerpo.propuesta.avisos;
    assert.ok(avisos.some((a) => /Nike.*restringida/.test(a)), avisos.join('|'));
    assert.ok(avisos.some((a) => /ajustado por el mínimo/.test(a)), avisos.join('|'));
    assert.ok(avisos.some((a) => /400 x 300/.test(a)));
    const sinMarca = pieza(t, { marca: '' });
    assert.ok((await t.pedir(`/api/ml/preparar/${sinMarca}`, {})).cuerpo.propuesta.avisos.some((a: string) => /no tiene marca/.test(a)));
  });
});

const detectado = (...nombres: string[]) => ({ cuerpo: { pictures: [{ id: 'pieza', results: { thumbnail: {
  action: 'diagnostic', detections: nombres.map((name) => ({ name, wordings: [{ kind: 'REMEDY_SHORT', value: 'x' }] })),
} } }] } });
const avisoFoto = (r: any) => r.cuerpo.propuesta.avisos.find((a: string) => /diagnóstico/.test(a));

test('preparar: el diagnóstico de la foto (#564) avisa lo que falla, y con foto válida no avisa', () => conML(async (t) => {
  const valida = await t.pedir(`/api/ml/preparar/${pieza(t)}`, {});
  assert.equal(avisoFoto(valida), undefined, valida.cuerpo.propuesta.avisos.join('|'));
  const [llamada] = t.sim.de('POST', /^\/moderations\/pictures\/diagnostic$/);
  assert.deepEqual(llamada.cuerpo.context, { category_id: 'MLM194175', picture_type: 'thumbnail' });
  assert.ok(llamada.cuerpo.pictures[0].base64.length > 10);

  t.sim.diagnostico = detectado('white_background', 'text_logo');
  const mala = await t.pedir(`/api/ml/preparar/${pieza(t)}`, {});
  assert.equal(mala.status, 200);
  assert.match(avisoFoto(mala), /fondo no blanco, texto o logo visible.*publicar igual/);
}));

test('preparar: si el diagnóstico de la foto falla (red o cuota), Preparar sigue y lo dice', () => conML(async (t) => {
  t.sim.diagnostico = { status: 429, cuerpo: { message: 'quota exceeded', error: 'too_many_requests', status: 429 } };
  const cuota = await t.pedir(`/api/ml/preparar/${pieza(t)}`, {});
  assert.equal(cuota.status, 200);
  assert.match(avisoFoto(cuota), /No se pudo revisar la foto.*publicar igual/);
  assert.equal(cuota.cuerpo.propuesta.categoria_id, 'MLM194175');

  t.sim.antesDe = async (l) => { if (l.ruta.includes('/moderations/')) throw new Error('sin red'); };
  const red = await t.pedir(`/api/ml/preparar/${pieza(t)}`, {});
  assert.equal(red.status, 200);
  assert.match(avisoFoto(red), /No se pudo revisar la foto.*sin red/);
  assert.equal(red.cuerpo.propuesta.categoria_id, 'MLM194175');

  t.sim.antesDe = null;
  t.sim.diagnostico = { cuerpo: { algo: 'raro' } };
  assert.match(avisoFoto(await t.pedir(`/api/ml/preparar/${pieza(t)}`, {})), /formato que no se entendió/);
}));

const avisoDuplicado = (r: any) => r.cuerpo.propuesta.avisos.find((a: string) => /Ya publicaste/.test(a));

test('preparar: avisa si ya hay una publicación activa del mismo nombre y marca (#568), sin bloquear', () => conML(async (t) => {
  const nueva = pieza(t, { talla: '32' });
  assert.equal(avisoDuplicado(await t.pedir(`/api/ml/preparar/${nueva}`, {})), undefined);   // aún no hay nada publicado

  const { itemId } = await publicarPieza(t, pieza(t, { talla: '32' }));
  const r = await t.pedir(`/api/ml/preparar/${nueva}`, {});
  assert.equal(r.status, 200);
  const aviso = avisoDuplicado(r);
  assert.ok(aviso.includes(`Ya publicaste "Jeans Levi's 501 Hombre" (${itemId}): súmale existencias ahí en vez de duplicar.`), aviso);
  assert.ok(aviso.includes(`https://articulo.mercadolibre.com.mx/${itemId}`));
  assert.ok(!/talla/.test(aviso), 'misma talla: no sugiere incluirla en el título');

  // Ropa en otra talla: además sugiere la talla en el título.
  assert.match(avisoDuplicado(await t.pedir(`/api/ml/preparar/${pieza(t, { talla: 'M' })}`, {})), /esta es talla M, la otra 32.*incluye la talla en el título/);

  // Otro nombre o marca, o la publicación ya cerrada: sin aviso.
  assert.equal(avisoDuplicado(await t.pedir(`/api/ml/preparar/${pieza(t, { nombre: 'Jeans Levi\'s 505 Hombre' })}`, {})), undefined);
  assert.equal(avisoDuplicado(await t.pedir(`/api/ml/preparar/${pieza(t, { marca: 'Wrangler' })}`, {})), undefined);
  t.db.prepare(`update ml_publicaciones set estado = 'cerrada'`).run();
  assert.equal(avisoDuplicado(await t.pedir(`/api/ml/preparar/${nueva}`, {})), undefined);
}));

test('preparar con categoria_id: usa esa categoría y sigue ofreciendo las sugerencias', async () => {
  await conML(async (t) => {
    const r = await t.pedir(`/api/ml/preparar/${pieza(t)}`, { categoria_id: 'MLM1234' });
    const p = r.cuerpo.propuesta;
    assert.equal(p.categoria_id, 'MLM1234');
    assert.equal(p.dominio, 'MLM-SHORTS');
    assert.equal(p.sugerencias.length, 2);
    assert.ok(t.sim.de('GET', /^\/categories\/MLM1234\/attributes$/).length === 1);
    assert.equal(p.guia_tallas, null);
    assert.deepEqual(p.atributos.map((a: any) => a.id), ['BRAND']);
    // Una categoria fuera de las sugerencias tambien vale; un id raro no.
    assert.equal((await t.pedir(`/api/ml/preparar/${pieza(t)}`, { categoria_id: 'MLM999' })).cuerpo.propuesta.categoria_id, 'MLM999');
    assert.equal((await t.pedir(`/api/ml/preparar/${pieza(t)}`, { categoria_id: '../x' })).status, 400);
  });
});

/* ---------- publicar ---------- */

test('publicar conserva el tipo de la imagen guardada en R2 (#413)', () => conML(async (t) => {
  const id = pieza(t);
  await t.env.FOTOS.put(`fotos/${id}.jpg`, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/png' } });
  await publicarPieza(t, id);
  const [subida] = t.sim.de('POST', /^\/pictures\/items\/upload$/);
  assert.equal(subida.cuerpo.tipo, 'image/png');
  assert.equal(subida.cuerpo.archivo, 3);
}));

test('fotos adicionales (#589): van primero en orden y la foto propia al final; preparar las cuenta', () => conML(async (t) => {
  const id = pieza(t);
  const otra = pieza(t);
  await t.env.FOTOS.put(`extras/${id}/02.jpg`, new Uint8Array(5), { httpMetadata: { contentType: 'image/jpeg' } });
  await t.env.FOTOS.put(`extras/${id}/01.jpg`, new Uint8Array(3), { httpMetadata: { contentType: 'image/jpeg' } });
  await t.env.FOTOS.put(`extras/${otra}/01.jpg`, new Uint8Array(7), { httpMetadata: { contentType: 'image/jpeg' } });
  assert.equal((await t.pedir(`/api/ml/preparar/${id}`, {})).cuerpo.propuesta.fotos_extra, 2);
  await publicarPieza(t, id);
  assert.deepEqual(t.sim.de('POST', /^\/pictures\/items\/upload$/).map((l) => l.cuerpo.archivo), [3, 5, jpeg(1200, 1200).length]);
  assert.equal(t.sim.de('POST', /^\/items$/)[0].cuerpo.pictures.length, 3);
}));

test('con la imagen oficial primero en lo demás, Mercado Libre sigue publicando y mostrando la foto de la tienda (#513)', () => conML(async (t) => {
  const url = 'https://target.scene7.com/is/image/Target/GUEST_x', upc = '8438051051054';
  const id = pieza(t, { upc });
  t.db.prepare(`insert into manifiesto (upc, descripcion, precio_usd, tcin, nombre, actualizado_en) values (?, 'Jeans', 999, '1', 'Jeans', '')`).run(upc);
  t.db.prepare(`insert into imagenes_upc (upc, tcin, url, nombre, confirmado_en) values (?, '1', ?, 'Jeans', '2026-12-01')`).run(upc, url);
  t.db.prepare(`insert into config (clave, valor) values ('foto_oficial_activo', '1')`).run();
  t.db.prepare('update productos set foto_oficial = ? where id = ?').run(url, id);
  await t.env.FOTOS.put(await llaveOficial(upc, url), new Uint8Array(9), { httpMetadata: { contentType: 'image/jpeg' } });
  const servida = async (ruta: string) => (await (await t.enviar(ruta, undefined, 'GET')).arrayBuffer()).byteLength;
  assert.equal(await servida(`/api/foto/${id}`), 9, 'en las demás pantallas va primero la oficial');
  assert.equal(await servida(`/api/foto/${id}?propia=1`), jpeg(1200, 1200).length, 'la que pide /mercadolibre');
  await publicarPieza(t, id);
  assert.deepEqual(t.sim.de('POST', /^\/pictures\/items\/upload$/).map((l) => l.cuerpo.archivo), [jpeg(1200, 1200).length], 'solo sube la de la tienda');
}));

test('publicar (modelo clásico): foto de R2, título, precio en pesos, guía y descripción', async () => {
  await conML(async (t) => {
    const id = pieza(t);
    const r = await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar());
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    assert.deepEqual({ ...r.cuerpo.publicacion, publicado_en: 'x', actualizado_en: 'x' }, {
      producto_id: id, ml_item_id: 'MLM100', estado: 'activa', precio_ml: 29900, categoria_id: 'MLM194175',
      permalink: 'https://articulo.mercadolibre.com.mx/MLM100', ultimo_error: '', publicado_en: 'x', actualizado_en: 'x',
    });
    const subida = t.sim.de('POST', /^\/pictures\/items\/upload$/);
    assert.equal(subida.length, 1);
    assert.equal(subida[0].cuerpo.archivo, jpeg(1200, 1200).length);   // los bytes salieron de R2

    const item = t.sim.de('POST', /^\/items$/)[0].cuerpo;
    assert.equal(item.title, 'Jeans Levis 501 Hombre');
    assert.equal('family_name' in item, false);
    assert.deepEqual({ ...item, attributes: undefined }, {
      title: 'Jeans Levis 501 Hombre', category_id: 'MLM194175', price: 299, currency_id: 'MXN', available_quantity: 3,
      buying_mode: 'buy_it_now', condition: 'new', listing_type_id: 'gold_special', pictures: [{ id: 'PIC-1' }],
      attributes: undefined, shipping: { mode: 'me2', local_pick_up: false, free_shipping: false },
    });
    const attrs = Object.fromEntries(item.attributes.map((a: any) => [a.id, a.value_id ?? a.value_name]));
    assert.deepEqual(attrs, { BRAND: "Levi's", SIZE: '32', COLOR: 'Azul', ITEM_CONDITION: '2230284', SIZE_GRID_ID: '26008', SIZE_GRID_ROW_ID: '26008:1' });
    assert.deepEqual(t.sim.de('POST', /\/description$/)[0].cuerpo, { plain_text: 'Jeans nuevos' });
    assert.equal(stockDe(t, id), 3);   // publicar no mueve existencias

    // Ya publicada: 409.
    assert.equal((await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar())).status, 409);
  });
});

test('descripción por defecto (#565): ropa con talla -> US y MX, estado y origen; sin talla no inventa nada', () => {
  const base = { nombre: "Jeans Levi's 501 Hombre", marca: "Levi's", categoria: 'ropa' };
  const cierre = ['Condición: nuevo.', 'Mercancía americana, pieza única.', 'Incluye solo lo que se ve en las fotos.'];
  assert.equal(descripcionPorDefecto({ ...base, talla: 'M' }),
    ["Jeans Levi's 501 Hombre", "Marca: Levi's", 'Talla US: M', 'Talla MX: M (mediana)', ...cierre].join('\n'));
  // Sin talla: solo nombre, marca y lo fijo; nada de tallas ni medidas inventadas.
  assert.equal(descripcionPorDefecto({ ...base, talla: null }), ["Jeans Levi's 501 Hombre", "Marca: Levi's", ...cierre].join('\n'));
  // Calzado: la talla guardada son los cm de MX; la US sale de la tabla.
  assert.match(descripcionPorDefecto({ ...base, talla: '26' }), /Talla MX: 26 cm\nTalla US: 8 hombre \/ 9 mujer\n/);
  assert.match(descripcionPorDefecto({ ...base, talla: 'Niño 19.5' }), /Talla MX: 19.5 cm\nTalla US: 13.5C\n/);
  assert.match(descripcionPorDefecto({ ...base, talla: 'Niño 6 años / S' }), /\nTalla: Niño 6 años \(talla S\)\n/);
  // Fuera de ropa no hay talla; sin emojis ni signos; sin enlaces ni correos.
  assert.equal(descripcionPorDefecto({ nombre: 'Lego 🚀 Set <b>', marca: '', categoria: 'juguetes', talla: 'M' }),
    ['Lego  Set b', ...cierre].join('\n'));
  assert.ok(!/https?:|www\.|@/.test(descripcionPorDefecto({ ...base, nombre: 'Playera www.tienda.com ventas@x.mx', talla: 'M' })));
});

test('publicar: sin descripción de gerencia va la plantilla; con ella, la de gerencia', () => conML(async (t) => {
  const id = pieza(t, { talla: 'L' });
  assert.equal((await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar({ descripcion: '' }))).status, 201);
  const texto = t.sim.de('POST', /\/description$/)[0].cuerpo.plain_text as string;
  assert.match(texto, /Talla US: L\nTalla MX: L \(grande\)\n/);
  assert.match(texto, /Mercancía americana, pieza única\./);
  await publicarPieza(t);   // cuerpoPublicar trae «Jeans nuevos»
  assert.deepEqual(t.sim.de('POST', /\/description$/)[1].cuerpo, { plain_text: 'Jeans nuevos' });
}));

test('publicar: dos clics a la vez crean un solo artículo', async () => {
  await conML(async (t) => {
    const id = pieza(t);
    const [a, b] = await Promise.all([t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar()), t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar())]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    assert.equal(t.sim.de('POST', /^\/items$/).length, 1);
  });
});

test('publicar (User Products): family_name y no title', async () => {
  await conML(async (t) => {
    t.sim.tags = ['user_product_seller'];
    const r = await t.pedir(`/api/ml/publicar/${pieza(t)}`, cuerpoPublicar({ guia_fila_id: undefined }));
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    const item = t.sim.de('POST', /^\/items$/)[0].cuerpo;
    assert.equal(item.family_name, 'Jeans Levis 501 Hombre');
    assert.equal('title' in item, false);
    assert.ok(!item.attributes.some((a: any) => a.id === 'SIZE_GRID_ID'));
    assert.equal(JSON.parse((t.db.prepare('select tags from ml_cuenta').get() as any).tags)[0], 'user_product_seller');
  });
});

test('publicar: error de validación de ML -> 422 en español, estado error, y se puede reintentar', async () => {
  await conML(async (t) => {
    const id = pieza(t);
    t.sim.rechazarItem = { message: 'Validation error', error: 'validation_error', status: 400,
      cause: [{ code: 'moderations.seller.not_authorized', message: 'Seller is not authorized for this brand and category', type: 'error' },
        { code: 'x', message: 'solo un aviso', type: 'warning' }] };
    const r = await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar());
    assert.equal(r.status, 422);
    assert.match(r.cuerpo.detalle, /no está autorizada para vender esta marca/);
    assert.ok(!r.cuerpo.detalle.includes('solo un aviso'));
    assert.equal(r.cuerpo.causas.length, 1);
    assert.match(r.cuerpo.causas[0].texto, /no está autorizada/);
    assert.equal(r.cuerpo.causas[0].mensaje, 'Seller is not authorized for this brand and category');
    const fila = t.db.prepare('select estado, ml_item_id, ultimo_error from ml_publicaciones where producto_id = ?').get(id) as any;
    assert.equal(fila.estado, 'error');
    assert.equal(fila.ml_item_id, null);
    assert.match(fila.ultimo_error, /no está autorizada/);
    // Sigue en pendientes, con el error a la vista, para reintentar.
    const lista = (await t.pedir('/api/ml/piezas')).cuerpo.piezas;
    assert.equal(lista[0].publicacion.estado, 'error');

    t.sim.rechazarItem = null;
    assert.equal((await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar())).status, 201);
    assert.equal(estadoDe(t, id), 'activa');
  });
});

test('publicar: grados C y D, bandas, sin revisar, sin existencias o inexistentes no se publican (409/404)', async () => {
  await conML(async (t) => {
    const casos: [string, string, number][] = [
      [pieza(t, { estado_fisico: 'liquidacion' }), 'liquidación', 409],
      [pieza(t, { estado_fisico: 'caducado' }), 'caducidad', 409],
      [pieza(t, { destino: 'banda_ju49', sin_inventario: 1, codigo: 'XX49', stock: 0 }), 'bandas', 409],
      [pieza(t, { estado_analisis: 'pendiente' }), 'revisa', 409],
      [pieza(t, { stock: 0 }), 'existencias', 409],
      [pieza(t, { foto_key: '' }), 'foto', 409],
      ['a9999999-1111-4111-8111-111111111111', 'no existe', 404],
    ];
    for (const [id, texto, status] of casos) {
      for (const ruta of ['preparar', 'publicar']) {
        const r = await t.pedir(`/api/ml/${ruta}/${id}`, ruta === 'publicar' ? cuerpoPublicar() : {});
        assert.equal(r.status, status, `${ruta} ${texto}`);
        assert.match(r.cuerpo.error, new RegExp(texto, 'i'));
      }
    }
    assert.equal(t.sim.de('POST', /^\/items$/).length, 0);
    // Cuerpo malo: 400 antes de tocar ML.
    const buena = pieza(t);
    assert.equal((await t.pedir(`/api/ml/publicar/${buena}`, cuerpoPublicar({ precio_ml: 3000 }))).status, 400);
    assert.equal((await t.pedir(`/api/ml/publicar/${buena}`, cuerpoPublicar({ titulo: '' }))).status, 400);
    assert.equal((await t.pedir(`/api/ml/publicar/${buena}`, cuerpoPublicar({ categoria_id: 'x' }))).status, 400);
  });
});

/* ---------- grado B como «Usado» (#561) ---------- */

const DEFECTO = 'Devolución con uso: suela marcada y caja rota.';
/** Publica una pieza B (ya confirmada en piso) y devuelve lo que se mandó a ML. */
const publicarUsada = async (t: Tienda, extra: Record<string, unknown> = {}, cuerpo: Record<string, unknown> = {}) => {
  const id = pieza(t, { estado_fisico: 'danado', ...extra });
  confirmarEnPiso(t, id);
  const r = await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar({ defecto: DEFECTO, ...cuerpo }));
  return { id, r, itemId: r.cuerpo.publicacion?.ml_item_id as string, item: t.sim.de('POST', /^\/items$/).at(-1)?.cuerpo };
};
const condicion = (item: any) => item.attributes.find((a: any) => a.id === 'ITEM_CONDITION')?.value_id;

test('usado (#561): la pieza B sale como «Usado», con cantidad 1 y su defecto al inicio; la A sigue como nuevo con todas sus existencias', () => conML(async (t) => {
  const { r, item } = await publicarUsada(t, { stock: 4 }, { descripcion: '' });
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  assert.deepEqual([item.condition, condicion(item), item.available_quantity, item.catalog_product_id], ['used', '2230581', 1, undefined]);
  const texto = t.sim.de('POST', /\/description$/)[0].cuerpo.plain_text as string;
  assert.ok(texto.startsWith(`Condición: usado. ${DEFECTO}\n\n`), texto);
  assert.doesNotMatch(texto, /nuevo/i);

  // Con descripción propia, el defecto también va primero.
  await publicarUsada(t, { nombre: 'Falda' }, { descripcion: 'Falda de mezclilla.' });
  assert.equal(t.sim.de('POST', /\/description$/)[1].cuerpo.plain_text, `Condición: usado. ${DEFECTO}\n\nFalda de mezclilla.`);

  await publicarPieza(t, pieza(t, { stock: 4 }));
  const nueva = t.sim.de('POST', /^\/items$/).at(-1)!.cuerpo;
  assert.deepEqual([nueva.condition, condicion(nueva), nueva.available_quantity], ['new', '2230284', 4]);
  assert.equal(t.sim.de('POST', /\/description$/)[2].cuerpo.plain_text, 'Jeans nuevos');
}));

test('usado (#561): sin defecto descrito, con catálogo o con la condición en el título no se publica', () => conML(async (t) => {
  for (const [cuerpo, texto] of [[{ defecto: '' }, /Describe el estado real/], [{ defecto: ' x ' }, /Describe el estado real/], [{ catalogo_id: 'MLM2001' }, /catálogo/],
    [{ titulo: 'Jeans Levis 501 usado' }, /título/], [{ titulo: 'Jeans dañados Levis' }, /título/]] as const) {
    const { r } = await publicarUsada(t, {}, cuerpo);
    assert.equal(r.status, 400, JSON.stringify(cuerpo));
    assert.match(r.cuerpo.error, texto);
  }
  assert.equal(t.sim.de('POST', /^\/items$/).length, 0);
  assert.equal((t.db.prepare('select count(*) n from ml_publicaciones').get() as { n: number }).n, 0, 'no queda reclamada');
}));

test('usado (#561): si ML no guarda la descripción con el defecto, la publicación queda pausada', () => conML(async (t) => {
  const responder = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => /\/description$/.test(l.ruta) ? { status: 500, cuerpo: { message: 'internal', error: 'internal_error', status: 500 } } : responder(l);
  const { r, itemId } = await publicarUsada(t);
  assert.equal(r.status, 201);
  assert.equal(r.cuerpo.publicacion.estado, 'pausada');
  assert.match(r.cuerpo.publicacion.ultimo_error, /Quedó pausada porque no se guardó la descripción con su defecto/);
  assert.equal(t.sim.items.get(itemId)!.status, 'paused');
}));

test('usado (#561): preparar avisa del neto y del catálogo, no busca en catálogo y calcula sin retención', () => conML(async (t) => {
  const id = pieza(t, { estado_fisico: 'danado', categoria: 'juguetes', nombre: 'Lanzador de agua', marca: 'Splat', precio: 15000, upc: '012345678905' });
  confirmarEnPiso(t, id);
  const responder = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => /^\/categories\/MLM194175\/attributes$/.test(l.ruta)
    ? { cuerpo: [...ATRIBUTOS.filter((a) => a.id !== 'GTIN'), { id: 'GTIN', name: 'Código universal de producto', value_type: 'string', tags: { used_hidden: true, conditional_required: true } }] } : responder(l);
  const { propuesta: p } = (await t.pedir(`/api/ml/preparar/${id}`, {})).cuerpo;
  assert.equal(p.catalogo, null);
  assert.equal(t.sim.de('GET', /^\/products/).length, 0);
  assert.ok(p.avisos.some((x: string) => /«Usado», una sola pieza, sin catálogo/.test(x)));
  assert.ok(p.avisos.some((x: string) => /no retiene impuestos.*el envío te cuesta más/.test(x)));
  assert.deepEqual(p.usado, { envio: [6600, 7600, 7800] });
  // $180: comisión 15 % ($27) y envío de usado de 0.5 a 1 kg ($76), sin retención.
  assert.deepEqual(p.neto_estimado, { bruto: 18000, comision: 2700, envio: 7600, retenciones: 0, neto: 7700 });
  assert.ok(!p.atributos.some((a: any) => a.id === 'GTIN'), 'la categoría dice que el GTIN no aplica a usados');

  const nueva = pieza(t, { categoria: 'juguetes', nombre: 'Lanzador de agua', marca: 'Splat', precio: 15000, upc: '012345678905' });
  const n = (await t.pedir(`/api/ml/preparar/${nueva}`, {})).cuerpo.propuesta;
  assert.equal(n.usado, null);
  assert.ok(n.catalogo && n.neto_estimado.retenciones > 0 && n.atributos.some((a: any) => a.id === 'GTIN'));
}));

test('usado (#561): la venta cierra el artículo en ML y D1 lo refleja; si la orden se cancela, la pieza se puede volver a publicar', () => conML(async (t) => {
  const { id, itemId } = await publicarUsada(t, { stock: 1 });
  t.sim.items.get(itemId)!.status = 'closed';   // ML cierra solo el usado que se vende
  t.sim.ordenes.set('7001', orden(7001, 'paid', [[itemId, 1]]));
  assert.equal((await avisar(t, '/orders/7001')).status, 200);
  await t.esperar();
  assert.deepEqual([stockDe(t, id), estadoDe(t, id)], [0, 'vendida']);
  await conciliarPublicaciones(t.env);
  assert.equal(estadoDe(t, id), 'vendida');

  await procesarOrden(t.env, orden(7001, 'cancelled', [[itemId, 1]]));
  await conciliarPublicaciones(t.env);
  assert.deepEqual([stockDe(t, id), estadoDe(t, id)], [1, 'cerrada'], 'un artículo cerrado no revive: se publica otra vez');
  confirmarEnPiso(t, id);
  assert.equal((await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar({ defecto: DEFECTO }))).status, 201);
}));

test('usado (#561): al reactivarla se ofrece 1 aunque haya más; la lista de /mercadolibre trae la B y el catálogo en línea no', () => conML(async (t) => {
  const { id, itemId } = await publicarUsada(t, { stock: 5 });
  await t.pedir(`/api/ml/pausar/${id}`, {});
  assert.equal((await t.pedir(`/api/ml/reactivar/${id}`, {})).status, 200);
  assert.equal(t.sim.items.get(itemId)!.available_quantity, 1);
  t.db.prepare("update ml_publicaciones set estado = 'pausada_por_venta' where producto_id = ?").run(id);
  t.sim.items.get(itemId)!.available_quantity = 0;
  await conciliarPublicaciones(t.env);
  assert.deepEqual([estadoDe(t, id), t.sim.items.get(itemId)!.available_quantity], ['activa', 1]);

  const otra = pieza(t, { estado_fisico: 'danado' });
  assert.deepEqual((await t.pedir('/api/ml/piezas?filtro=pendientes')).cuerpo.piezas.map((x: any) => x.producto.id), [otra]);
  const cuantas = (criterio: string) => (t.db.prepare(`select count(*) n from productos p where p.id = ? and ${criterio}`).get(otra) as { n: number }).n;
  assert.deepEqual([cuantas(PUBLICABLE), cuantas(PUBLICABLE_SIN_EXISTENCIA)], [0, 0]);
}));

test('pausar y reactivar: cambian ML y la fila; sin existencias no se reactiva', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    const p = await t.pedir(`/api/ml/pausar/${id}`, {});
    assert.equal(p.status, 200);
    assert.equal(p.cuerpo.publicacion.estado, 'pausada');
    assert.equal(t.sim.items.get(itemId)!.status, 'paused');
    assert.equal((await t.pedir(`/api/ml/pausar/${id}`, {})).status, 409);   // ya esta pausada
    const r = await t.pedir(`/api/ml/reactivar/${id}`, {});
    assert.equal(r.cuerpo.publicacion.estado, 'activa');
    assert.deepEqual(t.sim.items.get(itemId), { id: itemId, status: 'active', available_quantity: 3 });
    t.db.prepare('update productos set stock = 0 where id = ?').run(id);
    await t.pedir(`/api/ml/pausar/${id}`, {});
    assert.equal((await t.pedir(`/api/ml/reactivar/${id}`, {})).status, 409);
    assert.equal((await t.pedir(`/api/ml/pausar/${pieza(t)}`, {})).status, 404);   // sin publicar
  });
});

test('piso (#724): con menos de 3 existencias no se publica sin confirmar en piso; confirmar lo permite y un cambio de stock lo invalida', () => conML(async (t) => {
  const id = pieza(t, { stock: 2 });
  const codigo = (t.db.prepare('select codigo from productos where id = ?').get(id) as { codigo: string }).codigo;
  const texto = 'Tiene 2 existencias: confirma la pieza en piso escaneando su etiqueta en Inventario antes de publicarla.';
  for (const ruta of ['publicar', 'preparar']) {
    const r = await t.pedir(`/api/ml/${ruta}/${id}`, ruta === 'publicar' ? cuerpoPublicar() : {});
    assert.equal(r.status, 409);
    assert.equal(r.cuerpo.error, texto);
  }
  assert.equal(t.sim.llamadas.some((l) => l.metodo === 'POST' && l.ruta === '/items'), false);
  let lista = (await t.pedir('/api/ml/piezas?filtro=pendientes')).cuerpo.piezas;
  assert.equal(lista[0].existencia_confirmada_en, null);

  // La etiqueta debe ser de la pieza y la existencia la que se vio.
  const ruta = `/api/piezas/${id}/confirmar-existencia`;
  assert.equal((await t.pedir(ruta, { codigo: 'ED-999999', esperado: 2 })).status, 409);
  assert.equal((await t.pedir(ruta, { codigo, esperado: 5 })).status, 409);
  assert.equal((await t.pedir(ruta, { codigo })).status, 400);
  assert.equal((await t.pedir('/api/ml/publicar/' + id, cuerpoPublicar())).status, 409);
  const ok = await t.pedir(ruta, { codigo: codigo.toLowerCase(), esperado: 2 });
  assert.equal(ok.status, 200, JSON.stringify(ok.cuerpo));
  assert.equal(ok.cuerpo.existencia_confirmada_por, DUENO);
  lista = (await t.pedir('/api/ml/piezas?filtro=pendientes')).cuerpo.piezas;
  assert.equal(lista[0].existencia_confirmada_en, ok.cuerpo.existencia_confirmada_en);
  assert.equal((await t.pedir(`/api/piezas/${id}`)).cuerpo.pieza.existencia_confirmada_en, ok.cuerpo.existencia_confirmada_en);

  // Un cambio de stock posterior (aquí, un ajuste real) borra la confirmación; dejar el mismo stock no.
  t.db.prepare('update productos set stock = 2 where id = ?').run(id);
  assert.equal((t.db.prepare('select existencia_confirmada_en as e from productos where id = ?').get(id) as { e: string | null }).e, ok.cuerpo.existencia_confirmada_en);
  const ajuste = await t.pedir(`/api/piezas/${id}/existencia`, { id: crypto.randomUUID(), delta: -1, motivo: 'merma' });
  assert.equal(ajuste.status, 200, JSON.stringify(ajuste.cuerpo));
  assert.equal((t.db.prepare('select existencia_confirmada_en as e from productos where id = ?').get(id) as { e: string | null }).e, null);
  const otra = await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar());
  assert.equal(otra.status, 409);
  assert.equal(otra.cuerpo.error, 'Tiene 1 existencias: confirma la pieza en piso escaneando su etiqueta en Inventario antes de publicarla.');

  // Confirmada de nuevo, se publica; con 3 o más nunca se pidió nada.
  assert.equal((await t.pedir(ruta, { codigo, esperado: 1 })).status, 200);
  assert.equal((await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar())).status, 201);
  const normal = pieza(t, { stock: 3 });
  assert.equal((await t.pedir(`/api/ml/publicar/${normal}`, cuerpoPublicar())).status, 201);
}));

test('piso (#724): reactivar con menos de 3 existencias exige confirmación vigente', () => conML(async (t) => {
  const { id } = await publicarPieza(t, pieza(t, { stock: 2 }));
  const codigo = (t.db.prepare('select codigo from productos where id = ?').get(id) as { codigo: string }).codigo;
  assert.equal((await t.pedir(`/api/ml/pausar/${id}`, {})).status, 200);
  assert.equal((await t.pedir(`/api/ml/reactivar/${id}`, {})).status, 200);   // sigue confirmada
  await t.pedir(`/api/ml/pausar/${id}`, {});
  t.db.prepare('update productos set stock = 1 where id = ?').run(id);        // se vendió una: la confirmación ya no vale
  const r = await t.pedir(`/api/ml/reactivar/${id}`, {});
  assert.equal(r.status, 409);
  assert.equal(r.cuerpo.error, 'Tiene 1 existencias: confirma la pieza en piso escaneando su etiqueta en Inventario antes de reactivarla.');
  assert.equal((await t.pedir(`/api/piezas/${id}/confirmar-existencia`, { codigo, esperado: 1 })).status, 200);
  assert.equal((await t.pedir(`/api/ml/reactivar/${id}`, {})).status, 200);
}));

test('publicar con portada la anota; si se cambia y el interruptor está encendido, el cron pone la nueva y quita solo la vieja (#894)', () => conML(async (t) => {
  let subidas = 0;
  const responder = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => {
    if (l.ruta === '/pictures/items/upload') return { cuerpo: { id: `PIC-${++subidas}` } };
    const r = responder(l);
    if (l.metodo === 'POST' && l.ruta === '/items') Object.assign(t.sim.items.get((r.cuerpo as any).id)!, { pictures: l.cuerpo.pictures });
    return r;
  };
  const cron = async () => { await worker.scheduled!({ cron: '*/15 * * * *' } as never, t.env, t.ctx as never); await t.esperar(); };
  const cambios = () => t.sim.llamadas.filter((l) => l.metodo === 'PUT' && l.cuerpo.pictures).map((l) => l.cuerpo);
  const id = pieza(t);
  const portada = (contenido: string) => t.env.FOTOS.put(`extras/${id}/01.jpg`, contenido, { httpMetadata: { contentType: 'image/jpeg' } });
  await portada('una');
  t.db.prepare("update productos set portada_estado = 'lista', portada_fecha = '2026-11-01T00:00:00.000Z' where id = ?").run(id);
  const { itemId } = await publicarPieza(t, id);
  const fila = () => t.db.prepare('select estado, picture_id, nuestras, portada_fecha from ml_portadas_vivas where ml_item_id = ?').get(itemId) as Record<string, any>;
  assert.deepEqual({ ...fila() }, { estado: 'de_origen', picture_id: 'PIC-1', nuestras: '["PIC-1"]', portada_fecha: '2026-11-01T00:00:00.000Z' });

  await portada('otra');
  t.db.prepare("update productos set portada_fecha = '2026-11-20T00:00:00.000Z' where id = ?").run(id);
  await cron();
  assert.deepEqual([cambios(), subidas], [[], 2], 'apagado: el cron no toca fotos');
  t.db.prepare("insert into config (clave, valor) values ('ml_portada_viva_activo', '1')").run();
  await cron();
  assert.deepEqual(cambios(), [{ pictures: [{ id: 'PIC-3' }, { id: 'PIC-2' }] }]);
  assert.equal(fila().estado, 'puesta');
  await cron();
  assert.equal(cambios().length, 1);
}));

test('piezas: pendientes, publicadas y todas; 50 por página', async () => {
  await conML(async (t) => {
    const a = pieza(t);
    const deLiquidacion = pieza(t, { estado_fisico: 'liquidacion' });
    pieza(t, { destino: 'banda_ju49', sin_inventario: 1, codigo: 'XX49' });
    let r = (await t.pedir('/api/ml/piezas?filtro=pendientes')).cuerpo;
    assert.deepEqual(r.piezas.map((x: any) => x.producto.id), [a]);
    assert.equal(r.piezas[0].publicacion, null);
    assert.equal(r.hay_mas, false);
    assert.deepEqual(Object.keys(r.piezas[0].producto).sort(), ['categoria', 'codigo', 'estado_fisico', 'id', 'marca', 'nombre', 'precio', 'stock']);

    await publicarPieza(t, a);
    assert.equal((await t.pedir('/api/ml/piezas?filtro=pendientes')).cuerpo.piezas.length, 0);
    r = (await t.pedir('/api/ml/piezas?filtro=publicadas')).cuerpo;
    assert.equal(r.piezas.length, 1);
    assert.deepEqual(Object.keys(r.piezas[0].publicacion).sort(), ['actualizado_en', 'estado', 'ml_item_id', 'permalink', 'portada', 'precio_ml', 'revision', 'sub_status', 'tags', 'ultimo_error', 'ventas_7d', 'visitas_7d', 'visitas_actualizado_en']);   // #637: visitas, ventas de 7 dias y estado de ML; #894: revision y portada
    assert.equal(r.piezas[0].publicacion.estado, 'activa');
    assert.deepEqual((await t.pedir('/api/ml/piezas?filtro=todas')).cuerpo.piezas.map((x: any) => x.producto.id), [a]);
    assert.ok(!(await t.pedir('/api/ml/piezas?filtro=todas')).cuerpo.piezas.some((x: any) => x.producto.id === deLiquidacion));

    // Busqueda: cada palabra en nombre, codigo, marca o categoria, sin importar mayusculas.
    const nike = pieza(t, { nombre: 'Tenis Air Max', marca: 'Nike', categoria: 'calzado' });
    const ids = async (q: string) => (await t.pedir(`/api/ml/piezas?filtro=todas&q=${encodeURIComponent(q)}`)).cuerpo.piezas.map((x: any) => x.producto.id);
    assert.deepEqual(await ids('nike'), [nike]);
    assert.deepEqual(await ids('CALZADO air'), [nike]);
    assert.deepEqual(await ids('nike levi'), []);
    assert.deepEqual(await ids(`levi's 501`), [a]);
    assert.deepEqual(await ids('100%'), []);

    // Orden y existencias minimas (#587).
    const zapato = pieza(t, { nombre: 'Zapato bota', stock: 9 });
    const abrigo = pieza(t, { nombre: 'abrigo lana', stock: 1 });
    const lista = async (qs: string) => (await t.pedir(`/api/ml/piezas?filtro=pendientes&${qs}`)).cuerpo.piezas.map((x: any) => x.producto.id);
    assert.deepEqual(await lista('orden=mas_existencias'), [zapato, nike, abrigo]);
    assert.deepEqual(await lista('orden=menos_existencias'), [abrigo, nike, zapato]);
    assert.deepEqual(await lista('orden=nombre'), [abrigo, nike, zapato]);
    assert.deepEqual(await lista('orden=codigo'), [nike, zapato, abrigo]);
    assert.deepEqual(await lista('min=3'), [zapato, nike]);
    assert.deepEqual(await lista('min=10'), []);
    assert.deepEqual(await lista('orden=p.id;drop'), [abrigo, zapato, nike]);   // desconocido: recientes

    for (let i = 0; i < 48; i++) pieza(t);   // + Nike, zapato y abrigo = 51 pendientes
    const p1 = (await t.pedir('/api/ml/piezas')).cuerpo;
    assert.equal(p1.piezas.length, 50);
    assert.equal(p1.hay_mas, true);
    const p2 = (await t.pedir('/api/ml/piezas?pagina=2')).cuerpo;
    assert.equal(p2.piezas.length, 1);
    assert.equal(p2.hay_mas, false);
  });
});

/* ---------- notificaciones y existencias ---------- */

test('notificaciones: ruta equivocada 404; ruta correcta 200 sin sesión de Access', async () => {
  await conML(async (t) => {
    // Con Access "real" y sin JWT, todo lo demas da 401; el aviso de ML pasa.
    (t.env as any).ACCESS_EQUIPO = 'equipo.cloudflareaccess.com';
    assert.equal((await t.pedir('/api/ml/estado')).status, 401);
    assert.equal((await t.pedir('/api/ml/notificaciones/otra-ruta', { topic: 'orders_v2', user_id: 555 })).status, 404);
    assert.equal((await t.pedir(`/api/ml/notificaciones/${RUTA}x`, { topic: 'orders_v2', user_id: 555 })).status, 404);
    const ok = await avisar(t, '/orders/1');
    assert.equal(ok.status, 200);
    assert.equal(ok.cuerpo.ok, true);
    await t.esperar();
    assert.equal((t.db.prepare('select count(*) n from ml_notificaciones').get() as any).n, 1);
    // Solo POST.
    const get = await worker.fetch!(new Request(`https://caja.prueba/api/ml/notificaciones/${RUTA}`) as never, t.env, t.ctx as never);
    assert.equal(get.status, 401);
    // Sin ML_RUTA_NOTIFICACIONES configurada, ninguna ruta sirve.
    delete (t.env as any).ML_RUTA_NOTIFICACIONES;
    assert.equal((await t.pedir('/api/ml/notificaciones/', { user_id: 555 })).status, 401);
    assert.equal((await avisar(t, '/orders/1')).status, 404);
  });
});

test('notificaciones: también por el host público del portal; el resto del portal sigue cerrado', async () => {
  await conML(async (t) => {
    (t.env as any).HOST_PORTAL = 'dolarones.prueba';
    const aviso = (ruta: string) => worker.fetch!(new Request(`https://dolarones.prueba/api/ml/notificaciones/${ruta}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topic: 'items', resource: '/items/MLM1', user_id: 555 }),
    }) as never, t.env, t.ctx as never);
    assert.equal((await aviso(RUTA)).status, 200);
    assert.equal((await aviso('mal')).status, 404);
    const otra = await worker.fetch!(new Request('https://dolarones.prueba/api/ml/estado') as never, t.env, t.ctx as never);
    assert.equal(otra.status, 404);
    await t.esperar();
  });
});

test('aviso de otra cuenta, o sin cuenta conectada: se ignora; el cuerpo nunca se cree', async () => {
  await conML(async (t) => {
    const { id } = await publicarPieza(t);
    const ajeno = await avisar(t, '/orders/1', { user_id: 999 });
    assert.equal(ajeno.status, 200);
    assert.equal(ajeno.cuerpo.ignorada, true);
    assert.equal((t.db.prepare('select count(*) n from ml_notificaciones').get() as any).n, 0);
    // Una orden que ML no conoce (aviso falso): se pide a ML, da 404, no se mueve nada.
    assert.equal((await avisar(t, '/orders/777', { order_items: [{ item: { id: 'MLM100' }, quantity: 3 }] })).status, 200);
    await t.esperar();
    assert.equal(stockDe(t, id), 3);
    assert.match((t.db.prepare('select error from ml_notificaciones').get() as any).error, /Order not found/);
    assert.equal(t.sim.de('GET', /^\/orders\/777$/).length, 1);
  });
  await conML(async (t) => {
    assert.equal((await avisar(t, '/orders/1')).cuerpo.ignorada, true);
  }, false);
});

test('venta en ML: descuenta una sola vez por orden, aunque el aviso llegue repetido', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    t.sim.ordenes.set('9001', orden(9001, 'paid', [[itemId, 1]]));
    await avisar(t, '/orders/9001');
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
    await avisar(t, '/orders/9001');
    await avisar(t, '/orders/9001', { topic: 'orders_v2', attempts: 2 });
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
    const venta = t.db.prepare('select * from ml_ventas').get() as any;
    assert.deepEqual([venta.order_id, venta.ml_item_id, venta.cantidad, venta.estado, venta.descontado, venta.conflicto], ['9001', itemId, 1, 'descontada', 1, 0]);
    assert.equal((t.db.prepare('select count(*) n from ml_ventas').get() as any).n, 1);
    assert.equal(estadoDe(t, id), 'activa');   // quedan 2
    // No toca ventas ni cortes: no hay cajon de por medio.
    assert.equal((t.db.prepare('select count(*) n from ventas').get() as any).n, 0);
    // Una orden aun no pagada no descuenta.
    t.sim.ordenes.set('9002', orden(9002, 'confirmed', [[itemId, 1]]));
    await avisar(t, '/orders/9002');
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
    // Otro articulo que no es nuestro, u otro vendedor: nada.
    t.sim.ordenes.set('9003', orden(9003, 'paid', [['MLM999999', 1]]));
    t.sim.ordenes.set('9004', orden(9004, 'paid', [[itemId, 1]], 777));
    await avisar(t, '/orders/9003');
    await avisar(t, '/orders/9004');
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
  });
});

/** Una orden pagada con precio, comision (por pieza, en pesos) y shipment, como la entrega ML. */
const ordenConPrecio = (id: number, items: [string, number, number, number][], envio: string | null = null, estado = 'paid') => ({
  id, status: estado, seller: { id: 555 }, shipping: { id: envio },
  order_items: items.map(([item, quantity, unit_price, sale_fee]) => ({ item: { id: item }, quantity, unit_price, sale_fee, currency_id: 'MXN' })),
});
const ventasML = (t: Tienda) => t.db.prepare('select * from ml_ventas order by order_id, ml_item_id').all() as any[];
const costoEnvio = (cost: number, ...mas: number[]) => ({ gross_amount: cost, receiver: { cost: 0 }, senders: [cost, ...mas].map((c) => ({ cost: c })) });

test('precio real (#621): pesos de ML a centavos enteros, sin montos inválidos', () => {
  assert.deepEqual([centavos(129.95), centavos(299.9), centavos('84.5'), centavos(0), centavos(1.005 + 0.0001)], [12995, 29990, 8450, 0, 101]);
  assert.deepEqual([centavos(-1), centavos(null), centavos('x'), centavos(NaN), centavos('')], [null, null, null, null, null]);
});

test('precio real (#621): la orden pagada guarda precio, comisión y envío en centavos, sin tocar el stock, y repetirla no cambia nada', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    t.sim.ordenes.set('9301', ordenConPrecio(9301, [[itemId, 1, 299.9, 44.99]], 'SHP-1'));
    t.sim.envios.set('SHP-1', costoEnvio(84.5));
    await avisar(t, '/orders/9301');
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
    let v = ventasML(t)[0];
    assert.deepEqual([v.precio_unitario, v.comision_unitaria, v.envio_vendedor, v.estado, v.descontado], [29990, 4499, 8450, 'descontada', 1]);
    assert.ok(Date.parse(v.precio_leido_en) > 0);
    assert.equal(t.sim.de('GET', /^\/shipments\/SHP-1\/costs$/).length, 1);
    // Aviso repetido: ni baja el stock otra vez ni vuelve a pedir el envío.
    await avisar(t, '/orders/9301');
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
    assert.equal(t.sim.de('GET', /^\/shipments\//).length, 1);
    v = ventasML(t)[0];
    assert.deepEqual([v.precio_unitario, v.comision_unitaria, v.envio_vendedor], [29990, 4499, 8450]);
  });
});

test('precio real (#621): dos artículos en una orden llevan el envío completo en la primera fila y 0 en la otra; sin shipment el envío es 0; varios remitentes se suman', async () => {
  await conML(async (t) => {
    const a = await publicarPieza(t);
    const b = await publicarPieza(t);
    t.sim.ordenes.set('9302', ordenConPrecio(9302, [[a.itemId, 1, 200, 30], [b.itemId, 2, 150, 22.5]], 'SHP-2'));
    t.sim.envios.set('SHP-2', costoEnvio(60, 15.25));
    t.sim.ordenes.set('9303', ordenConPrecio(9303, [[a.itemId, 1, 200, 30]], null));
    await avisar(t, '/orders/9302');
    await avisar(t, '/orders/9303');
    await t.esperar();
    const v = ventasML(t);
    const de = (orden: string, item: string) => v.find((f) => f.order_id === orden && f.ml_item_id === item);
    assert.deepEqual([de('9302', a.itemId).envio_vendedor, de('9302', b.itemId).envio_vendedor], [7525, 0]);
    assert.deepEqual([de('9302', b.itemId).precio_unitario, de('9302', b.itemId).comision_unitaria, de('9302', b.itemId).cantidad], [15000, 2250, 2]);
    assert.equal(de('9303', a.itemId).envio_vendedor, 0);
    assert.equal(t.sim.de('GET', /^\/shipments\//).length, 1);
  });
});

test('precio real (#621): si ML no da el envío, la venta y el stock quedan igual; el precio se guarda y el envío se completa después', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    t.sim.fallarEnvios = true;
    t.sim.ordenes.set('9304', ordenConPrecio(9304, [[itemId, 1, 299, 40]], 'SHP-3'));
    t.sim.envios.set('SHP-3', costoEnvio(70));
    await avisar(t, '/orders/9304');
    await t.esperar();
    assert.equal(stockDe(t, id), 2);                                         // igual que sin esta función
    let v = ventasML(t)[0];
    assert.deepEqual([v.estado, v.descontado, v.precio_unitario, v.envio_vendedor], ['descontada', 1, 29900, null]);
    assert.equal((t.db.prepare('select procesado_en, error from ml_notificaciones').get() as any).error, '');
    // ML se recupera: el cron lo completa sin volver a descontar.
    t.sim.fallarEnvios = false;
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    v = ventasML(t)[0];
    assert.deepEqual([v.precio_unitario, v.comision_unitaria, v.envio_vendedor], [29900, 4000, 7000]);
    assert.equal(stockDe(t, id), 2);
  });
});

test('precio real (#621): si ML falla al traer la orden, el precio queda nulo, el stock descuenta igual y el relleno lo reintenta', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    // La búsqueda de órdenes recientes no trae precios; el detalle sí, pero ML falla.
    t.sim.ordenes.set('9305', orden(9305, 'paid', [[itemId, 1]]));
    t.sim.detalle.set('9305', ordenConPrecio(9305, [[itemId, 1, 199.5, 27]], 'SHP-4'));
    t.sim.envios.set('SHP-4', costoEnvio(55));
    t.sim.fallarOrdenes = true;
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
    let v = ventasML(t)[0];
    assert.deepEqual([v.estado, v.precio_unitario, v.comision_unitaria, v.envio_vendedor, v.precio_intentos], ['descontada', null, null, null, 1]);
    t.sim.fallarOrdenes = false;
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    v = ventasML(t)[0];
    assert.deepEqual([v.precio_unitario, v.comision_unitaria, v.envio_vendedor, v.precio_intentos], [19950, 2700, 5500, 1]);
    assert.equal(stockDe(t, id), 2);
    // Ya completa: otra corrida no la vuelve a pedir.
    const antes = t.sim.llamadas.length;
    assert.equal(await rellenarPrecios(t.env), 0);
    assert.equal(t.sim.llamadas.length, antes);
  });
});

test('relleno de precios (#621): acotado a 10 órdenes por corrida, las más recientes primero, y deja de insistir con la que nunca trae precio', async () => {
  await conML(async (t) => {
    const { id } = await publicarPieza(t);
    const inserta = t.db.prepare(`insert into ml_ventas (order_id, ml_item_id, producto_id, cantidad, estado, descontado, recibido_en) values (?, 'MLM-X', ?, 1, 'descontada', 1, ?)`);
    for (let n = 1; n <= 25; n++) {
      const orden = String(9400 + n);
      inserta.run(orden, id, new Date(Date.UTC(2026, 9, 1, 0, n)).toISOString());
      t.sim.detalle.set(orden, ordenConPrecio(9400 + n, [['MLM-X', 1, 100 + n, 10]], null));
    }
    // La 26 nunca trae precio: el detalle no tiene unit_price.
    inserta.run('9426', id, new Date(Date.UTC(2026, 9, 1, 1, 0)).toISOString());
    t.sim.detalle.set('9426', orden(9426, 'paid', [['MLM-X', 1]]));

    const pedidas = () => t.sim.de('GET', /^\/orders\/\d+$/).map((l) => l.ruta);
    assert.equal(await rellenarPrecios(t.env), 9);                       // 10 pedidas: la 26 (la más reciente) no completa
    assert.equal(pedidas().length, 10);
    assert.equal(pedidas()[0], '/orders/9426');
    assert.equal((t.db.prepare('select count(*) n from ml_ventas where precio_unitario is not null').get() as any).n, 9);
    assert.equal((t.db.prepare("select precio_intentos n from ml_ventas where order_id = '9426'").get() as any).n, 1);
    await rellenarPrecios(t.env);
    assert.equal(pedidas().length, 20);
    await rellenarPrecios(t.env);
    assert.equal((t.db.prepare('select count(*) n from ml_ventas where precio_unitario is not null').get() as any).n, 25);
    // La 26 se intenta 8 veces y luego no se vuelve a pedir.
    for (let i = 0; i < 12; i++) await rellenarPrecios(t.env);
    assert.equal((t.db.prepare("select precio_intentos n from ml_ventas where order_id = '9426'").get() as any).n, 8);
    assert.equal(pedidas().filter((r) => r === '/orders/9426').length, 8);
    // Una orden cancelada nunca se pide.
    t.db.prepare("update ml_ventas set precio_unitario = null, envio_vendedor = null, precio_intentos = 0, estado = 'cancelada' where order_id = '9401'").run();
    const antes = pedidas().length;
    await rellenarPrecios(t.env);
    assert.equal(pedidas().length, antes);
    assert.equal(stockDe(t, id), 3);                                     // ni una vez se tocó el stock
  });
});

test('venta en ML: un correo a los dueños por venta; sin existencias en D1, el asunto pide cancelar (#427)', async () => {
  await conML(async (t) => {
    const enviados: any[] = [];
    t.env.CORREO = { async send(m: any) { enviados.push(m); return { messageId: 'x' }; } } as never;
    const { id, itemId } = await publicarPieza(t);
    const codigo = (t.db.prepare('select codigo from productos where id = ?').get(id) as { codigo: string }).codigo;
    t.sim.ordenes.set('9101', { ...orden(9101, 'paid', [[itemId, 1]]), order_items: [{ item: { id: itemId }, quantity: 1, unit_price: 299 }] });
    await avisar(t, '/orders/9101');
    await avisar(t, '/orders/9101');
    await t.esperar();
    assert.equal(enviados.length, 1);
    assert.equal(enviados[0].to, DUENO);
    assert.match(enviados[0].subject, new RegExp(`^Vendido en Mercado Libre: ${codigo}`));
    assert.match(enviados[0].text, /a \$299\.00[\s\S]*ventas\/9101\/detalle/);
    assert.match(enviados[0].text, /Márcala atendida en https:\/\/escaner\.prueba\/avisos/);   // #429
    // Se vendió todo en tienda y luego llega otra venta de ML.
    t.db.prepare('update productos set stock = 0 where id = ?').run(id);
    t.sim.ordenes.set('9102', orden(9102, 'paid', [[itemId, 1]]));
    await avisar(t, '/orders/9102');
    await t.esperar();
    assert.equal(enviados.length, 2);
    assert.match(enviados[1].subject, /^¡Sin existencias!/);
    assert.match(enviados[1].text, /Cancela la venta en Mercado Libre/);
  });
});

test('venta en ML (#1161): push a la caja de Soledad una vez por orden y artículo; ni a Salk ni a los dueños (ya tienen el correo)', async () => {
  await conML(async (t) => {
    const llaves = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    t.env.VAPID_JWK = JSON.stringify(await crypto.subtle.exportKey('jwk', llaves.privateKey));
    const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
    const p256dh = Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey) as ArrayBuffer).toString('base64url');
    const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values
      ('cajera@prueba.mx', 'Cajera', 'cajero', 1, 'soledad', '', ''), ('salk@prueba.mx', 'Salk', 'cajero', 1, 'salk', '', '')`).run();
    for (const [endpoint, correo] of [['https://push.prueba/soledad', 'cajera@prueba.mx'], ['https://push.prueba/salk', 'salk@prueba.mx'], ['https://push.prueba/dueno', DUENO]]) {
      t.db.prepare('insert into push_suscripciones (endpoint, correo, p256dh, auth, creado_en) values (?, ?, ?, ?, \'\')').run(endpoint, correo, p256dh, auth);
    }
    const llegadas: string[] = [];
    const delSim = globalThis.fetch;
    globalThis.fetch = (async (entrada: unknown, init?: RequestInit) => {
      if (String(entrada).startsWith('https://push.prueba/')) { llegadas.push(String(entrada)); return new Response('', { status: 201 }); }
      return delSim(entrada as never, init);
    }) as typeof fetch;
    const { itemId } = await publicarPieza(t);
    t.sim.ordenes.set('9151', orden(9151, 'paid', [[itemId, 1]]));
    await avisar(t, '/orders/9151');
    await avisar(t, '/orders/9151');
    await t.esperar();
    assert.deepEqual(llegadas, ['https://push.prueba/soledad']);
  });
});

test('centro de avisos: la venta espera en /avisos hasta que un cajero la marca; si ML la cancela, vuelve (#429)', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values
      ('cajera@prueba.mx', 'Cajera', 'cajero', 1, '', ''), ('captura@prueba.mx', 'Captura', 'capturista', 1, '', '')`).run();
    t.sim.ordenes.set('9201', orden(9201, 'paid', [[itemId, 1]]));
    await avisar(t, '/orders/9201');
    await t.esperar();

    t.env.DEV_USUARIO = 'captura@prueba.mx';
    assert.equal((await t.pedir('/api/avisos')).status, 403);
    t.env.DEV_USUARIO = 'cajera@prueba.mx';
    const lista = (await t.pedir('/api/avisos')).cuerpo.ventas_ml;
    assert.equal(lista.length, 1);
    assert.deepEqual([lista[0].order_id, lista[0].ml_item_id, lista[0].producto_id, lista[0].estado, lista[0].conflicto], ['9201', itemId, id, 'descontada', false]);

    const marcar = () => t.pedir(`/api/avisos/ml/9201/${itemId}`, {});
    assert.equal((await marcar()).status, 200);
    assert.equal((await marcar()).status, 409);
    assert.equal((await t.pedir('/api/avisos')).cuerpo.ventas_ml.length, 0);
    assert.equal((t.db.prepare('select atendida_por from ml_ventas').get() as any).atendida_por, 'cajera@prueba.mx');

    // ML la cancela despues de empacarla: vuelve a la lista para regresar la pieza al piso.
    t.sim.ordenes.set('9201', orden(9201, 'cancelled', [[itemId, 1]]));
    await avisar(t, '/orders/9201');
    await t.esperar();
    const otra = (await t.pedir('/api/avisos')).cuerpo.ventas_ml;
    assert.deepEqual(otra.map((v: any) => v.estado), ['cancelada']);
    assert.equal(otra[0].regreso, 'pendiente', '#1262: la habían apartado; vuelve a la existencia al confirmar que está aquí');
    assert.equal(stockDe(t, id), 2);
    assert.equal((await t.pedir(`/api/avisos/ml/9201/${itemId}/regreso`, {})).status, 200);
    assert.equal(stockDe(t, id), 3);
  });
});

/* ---------- preguntas de compradores (#566) ---------- */

/** ML con preguntas: GET /questions/{id}, GET /questions/search y POST /answers. Los correos y el push a gerencia se anotan. */
const conPreguntas = async (t: Tienda) => {
  const preguntas = new Map<string, any>();
  const correos: { to: string; subject: string; text: string }[] = [];
  const estado: { fallarRespuesta: { status: number; cuerpo: unknown; guardar?: boolean } | null } = { fallarRespuesta: null };
  t.env.CORREO = { async send(m: any) { correos.push(m); return { messageId: 'x' }; } } as never;
  const responder = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => {
    const una = /^\/questions\/(\d+)\?api_version=4$/.exec(l.ruta);
    if (l.metodo === 'GET' && una) return preguntas.has(una[1]) ? { cuerpo: preguntas.get(una[1]) } : { status: 404, cuerpo: { message: 'not found', error: 'not_found', status: 404 } };
    if (l.metodo === 'GET' && l.ruta.startsWith('/questions/search?')) {
      const q = new URL(`https://x${l.ruta}`).searchParams;
      assert.deepEqual([q.get('seller_id'), q.get('status'), q.get('api_version')], ['555', 'UNANSWERED', '4']);
      return { cuerpo: { total: preguntas.size, limit: 50, questions: [...preguntas.values()].filter((x) => x.status === 'UNANSWERED') } };
    }
    if (l.metodo === 'POST' && l.ruta === '/answers') {
      const q = preguntas.get(String(l.cuerpo.question_id));
      const contestar = () => Object.assign(q, { status: 'ANSWERED', answer: { text: l.cuerpo.text, status: 'ACTIVE', date_created: '2026-12-26T12:00:00.000-06:00' } });
      if (estado.fallarRespuesta) { if (estado.fallarRespuesta.guardar) contestar(); return estado.fallarRespuesta; }
      if (q?.status !== 'UNANSWERED') return { status: 400, cuerpo: { message: 'Question already answered', error: 'invalid_question', status: 400 } };
      return { cuerpo: contestar() };
    }
    return responder(l);
  };
  const preguntar = (id: number, itemId: string, extra: Record<string, unknown> = {}) => {
    preguntas.set(String(id), { id, seller_id: 555, item_id: itemId, status: 'UNANSWERED', text: '¿Es talla 32 americana?', date_created: new Date().toISOString(), answer: null,
      from: { id: 77, first_name: 'Persona', phone: { number: '5550001' }, email: 'persona@ejemplo.mx' }, ...extra });
    return id;
  };
  const enAvisos = async () => (await t.pedir('/api/avisos')).cuerpo.preguntas_ml.map((q: any) => q.pregunta_id);
  const fila = (id: number) => t.db.prepare('select * from ml_preguntas where pregunta_id = ?').get(String(id)) as Record<string, string>;
  const notificar = async (id: number) => { const r = await avisar(t, `/questions/${id}`, { topic: 'questions', text: 'texto falso del aviso', status: 'ANSWERED' }); await t.esperar(); return r; };
  return { preguntas, correos, estado, preguntar, enAvisos, fila, notificar };
};

test('preguntas (#566): la notificación la deja en /avisos con lo que dice ML; repetida no duplica ni manda otro correo; contestarla la marca en ML y en D1', () => conML(async (t) => {
  const m = await conPreguntas(t);
  const { id, itemId } = await publicarPieza(t);
  m.preguntar(8001, itemId);
  assert.equal((await m.notificar(8001)).status, 200);
  await m.notificar(8001);
  const [q] = (await t.pedir('/api/avisos')).cuerpo.preguntas_ml;
  assert.deepEqual([q.pregunta_id, q.producto_id, q.texto, q.stock], ['8001', id, '¿Es talla 32 americana?', 3]);
  assert.deepEqual(await m.enAvisos(), ['8001']);
  assert.equal(m.correos.length, 1, 'un correo por pregunta');
  assert.match(m.correos[0].subject, /^Pregunta en Mercado Libre: ED-/);
  assert.ok(m.correos[0].text.includes('¿Es talla 32 americana?') && m.correos[0].text.includes('https://escaner.prueba/avisos'));
  assert.doesNotMatch(JSON.stringify(m.fila(8001)), /Persona|5550001|persona@/, 'nada del comprador');
  assert.equal(t.sim.de('POST', /^\/answers$/).length, 0, 'nadie contesta en automático');

  const r = await t.pedir('/api/avisos/preguntas/8001', { texto: '  Sí, es 32 de Estados Unidos.  ' });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(t.sim.de('POST', /^\/answers$/).map((l) => l.cuerpo), [{ question_id: 8001, text: 'Sí, es 32 de Estados Unidos.' }]);
  assert.deepEqual([m.fila(8001).estado, m.fila(8001).respuesta, m.fila(8001).respondida_por], ['ANSWERED', 'Sí, es 32 de Estados Unidos.', DUENO]);
  assert.deepEqual(await m.enAvisos(), []);
  // El aviso que ML manda al contestarla no la reabre ni borra quién contestó; una segunda respuesta no llega a ML.
  await m.notificar(8001);
  assert.deepEqual([m.fila(8001).estado, m.fila(8001).respondida_por], ['ANSWERED', DUENO]);
  assert.equal((await t.pedir('/api/avisos/preguntas/8001', { texto: 'Otra' })).status, 409);
  assert.equal(t.sim.de('POST', /^\/answers$/).length, 1);
}));

test('preguntas (#566): ajena, inexistente o ya contestada no entra; solo gerencia las ve y las contesta', () => conML(async (t) => {
  const m = await conPreguntas(t);
  const { itemId } = await publicarPieza(t);
  m.preguntar(8101, itemId, { seller_id: 999 });
  m.preguntar(8102, itemId, { status: 'ANSWERED', answer: { text: 'Sí', status: 'ACTIVE' } });
  for (const id of [8101, 8102, 8103]) await m.notificar(id);
  assert.equal((t.db.prepare('select count(*) n from ml_preguntas').get() as { n: number }).n, 0);
  assert.equal(m.correos.length, 0);

  m.preguntar(8104, itemId);
  await m.notificar(8104);
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cajera@prueba.mx', 'Cajera', 'cajero', 1, '', '')`).run();
  t.env.DEV_USUARIO = 'cajera@prueba.mx';
  assert.deepEqual(await m.enAvisos(), []);
  assert.equal((await t.pedir('/api/avisos/preguntas/8104', { texto: 'Sí' })).status, 403);
  t.env.DEV_USUARIO = DUENO;
  assert.deepEqual(await m.enAvisos(), ['8104']);
  assert.equal((await t.pedir('/api/avisos/preguntas/8104', { texto: '   ' })).status, 400);
  assert.equal((await t.pedir('/api/avisos/preguntas/8104', { texto: 'a'.repeat(2001) })).status, 400);
  assert.equal((await t.pedir('/api/avisos/preguntas/8199', { texto: 'Sí' })).status, 404);
  assert.equal(t.sim.de('POST', /^\/answers$/).length, 0);
}));

test('preguntas (#566): dos a la vez mandan una sola respuesta; un rechazo la deja pendiente con el motivo; una respuesta sin confirmación no se repite', () => conML(async (t) => {
  const m = await conPreguntas(t);
  const { itemId } = await publicarPieza(t);
  for (const id of [8201, 8202, 8203, 8204]) { m.preguntar(id, itemId); await m.notificar(id); }

  const dos = await Promise.all([t.pedir('/api/avisos/preguntas/8201', { texto: 'Uno' }), t.pedir('/api/avisos/preguntas/8201', { texto: 'Dos' })]);
  assert.deepEqual(dos.map((r) => r.status).sort(), [200, 409]);
  assert.equal(t.sim.de('POST', /^\/answers$/).length, 1);

  m.estado.fallarRespuesta = { status: 400, cuerpo: { message: 'text contains forbidden words', error: 'bad_request', status: 400 } };
  const no = await t.pedir('/api/avisos/preguntas/8202', { texto: 'Llámame' });
  assert.equal(no.status, 422);
  assert.match(no.cuerpo.error, /no aceptó la respuesta: .*forbidden words/);
  assert.equal(m.fila(8202).estado, 'UNANSWERED');
  m.estado.fallarRespuesta = null;
  assert.equal((await t.pedir('/api/avisos/preguntas/8202', { texto: 'Sí, es 32.' })).status, 200, 'se puede corregir y volver a mandar enseguida');

  // ML la guardó pero contestó 500: se le pregunta cómo quedó y consta quién la escribió.
  m.estado.fallarRespuesta = { status: 500, cuerpo: { message: 'internal', error: 'internal_error', status: 500 }, guardar: true };
  assert.equal((await t.pedir('/api/avisos/preguntas/8203', { texto: 'Sí hay.' })).status, 200);
  assert.deepEqual([m.fila(8203).estado, m.fila(8203).respondida_por], ['ANSWERED', DUENO]);

  // La contestaron en ML mientras alguien escribía aquí: no se encima ni se la apropia.
  m.estado.fallarRespuesta = null;
  Object.assign(m.preguntas.get('8204'), { status: 'ANSWERED', answer: { text: 'Desde ML', status: 'ACTIVE', date_created: '2026-12-26T12:00:00.000-06:00' } });
  const tarde = await t.pedir('/api/avisos/preguntas/8204', { texto: 'Desde aquí' });
  assert.equal(tarde.status, 409);
  assert.deepEqual([m.fila(8204).estado, m.fila(8204).respuesta, m.fila(8204).respondida_por], ['ANSWERED', 'Desde ML', '']);
}));

test('preguntas (#566): el cron recoge las perdidas, quita las que ya se cerraron en ML y no manda correo por las viejas; si ML falla, lo demás sigue', () => conML(async (t) => {
  const m = await conPreguntas(t);
  const { itemId } = await publicarPieza(t);
  const cron = async () => { await worker.scheduled!({ cron: '*/15 * * * *' } as never, t.env, t.ctx as never); await t.esperar(); };
  m.preguntar(8301, itemId);
  m.preguntar(8302, 'MLM555', { date_created: '2026-12-01T10:00:00.000-06:00' });   // vieja y de una publicación que no salió de la app
  await cron();
  await cron();
  assert.deepEqual(await m.enAvisos(), ['8302', '8301'], 'la más vieja primero');
  assert.equal(m.fila(8302).producto_id, null);
  assert.equal(m.correos.length, 1, 'solo la de las últimas 24 h');

  Object.assign(m.preguntas.get('8301'), { status: 'ANSWERED', answer: { text: 'Contestada en ML', status: 'ACTIVE', date_created: '2026-12-26T12:00:00.000-06:00' } });
  m.preguntas.delete('8302');
  await cron();
  assert.deepEqual(await m.enAvisos(), []);
  assert.deepEqual([m.fila(8301).estado, m.fila(8301).respuesta, m.fila(8301).respondida_por, m.fila(8302).estado], ['ANSWERED', 'Contestada en ML', '', 'DELETED']);

  // En revisión y luego abierta otra vez: vuelve a la lista sin otro correo.
  m.preguntar(8303, itemId);
  await m.notificar(8303);
  m.preguntas.get('8303').status = 'UNDER_REVIEW';
  await m.notificar(8303);
  assert.deepEqual(await m.enAvisos(), []);
  m.preguntas.get('8303').status = 'UNANSWERED';
  await m.notificar(8303);
  assert.deepEqual(await m.enAvisos(), ['8303']);
  assert.equal(m.correos.length, 2);

  // Sin permiso de comunicación en la app (403) el cron sigue con las órdenes y la conciliación.
  const responder = t.sim.responder;
  t.sim.responder = (l) => l.ruta.startsWith('/questions') ? { status: 403, cuerpo: { code: 'PA_UNAUTHORIZED_RESULT_FROM_POLICIES', message: 'At least one policy returned UNAUTHORIZED.', status: 403 } } : responder(l);
  t.db.prepare('update productos set stock = 0').run();
  await cron();
  assert.equal(t.sim.items.get(itemId)!.status, 'paused');
}));

test('centro de avisos: la cancelación de un conflicto no vuelve; una venta a medias que ML cancela deja de pedir empacarla (#429)', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cajera@prueba.mx', 'Cajera', 'cajero', 1, '', '')`).run();
    t.env.DEV_USUARIO = 'cajera@prueba.mx';
    const pendientes = async () => (await t.pedir('/api/avisos')).cuerpo.ventas_ml.map((v: any) => [v.order_id, v.estado]);

    // Sin existencias: la cajera cancela en ML como se le pidio; el aviso de ML no la regresa.
    t.db.prepare('update productos set stock = 0 where id = ?').run(id);
    t.sim.ordenes.set('9301', orden(9301, 'paid', [[itemId, 1]]));
    await avisar(t, '/orders/9301');
    await t.esperar();
    assert.equal((await t.pedir(`/api/avisos/ml/9301/${itemId}`, {})).status, 200);
    t.sim.ordenes.set('9301', orden(9301, 'cancelled', [[itemId, 1]]));
    await avisar(t, '/orders/9301');
    await t.esperar();
    assert.deepEqual(await pendientes(), []);
    assert.equal(stockDe(t, id), 0);

    // El proceso murio entre el insert y el batch de pago (estado 'recibida', sin descontar) y ML la cancela.
    t.db.prepare('update productos set stock = 3 where id = ?').run(id);
    t.db.prepare(`insert into ml_ventas (order_id, ml_item_id, producto_id, cantidad, estado, recibido_en) values ('9302', ?, ?, 1, 'recibida', ?)`)
      .run(itemId, id, new Date().toISOString());
    t.sim.ordenes.set('9302', orden(9302, 'cancelled', [[itemId, 1]]));
    await avisar(t, '/orders/9302');
    await t.esperar();
    assert.deepEqual(await pendientes(), [['9302', 'cancelada']]);
    assert.equal((await t.pedir('/api/avisos')).cuerpo.ventas_ml[0].apartada, false, '#1161: nadie la aparto: no hay que regresar nada');
    assert.equal(stockDe(t, id), 3);
  });
});

test('publicar: si la pieza se vende en tienda mientras ML la crea, queda pausada en ML (no se vende de mas)', async () => {
  await conML(async (t) => {
    const id = pieza(t, { stock: 1 });
    let vendida = false;
    t.sim.antesDe = async (l) => {
      if (l.metodo === 'POST' && l.ruta === '/items' && !vendida) {
        vendida = true;
        const r = await t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas: [{ producto_id: id, cantidad: 1 }], forma_pago: 'tarjeta' });
        assert.equal(r.status, 201);
        await t.esperar();
      }
    };
    const { itemId } = await publicarPieza(t, id);
    await t.esperar();
    assert.equal(stockDe(t, id), 0);
    assert.equal(estadoDe(t, id), 'pausada_por_venta');
    assert.equal(t.sim.items.get(itemId)!.status, 'paused');
  });
});

test('venta en ML de la última pieza: stock 0 y publicación vendida; si D1 ya no tenía, queda en conflicto', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t, pieza(t, { stock: 1 }));
    t.sim.ordenes.set('9101', orden(9101, 'paid', [[itemId, 1]]));
    await avisar(t, '/orders/9101');
    await t.esperar();
    assert.equal(stockDe(t, id), 0);
    assert.equal(estadoDe(t, id), 'vendida');
    // Otra orden por la misma pieza que ya no existe: no baja de 0 y se marca conflicto.
    t.sim.ordenes.set('9102', orden(9102, 'paid', [[itemId, 1]]));
    await avisar(t, '/orders/9102');
    await t.esperar();
    assert.equal(stockDe(t, id), 0);
    const venta = t.db.prepare(`select estado, descontado, conflicto from ml_ventas where order_id = '9102'`).get() as any;
    assert.deepEqual({ ...venta }, { estado: 'descontada', descontado: 0, conflicto: 1 });
    // Si ML cancela la que si descontaba, vuelve la pieza; la del conflicto no suma nada.
    t.sim.ordenes.set('9102', orden(9102, 'cancelled', [[itemId, 1]]));
    await avisar(t, '/orders/9102');
    await t.esperar();
    assert.equal(stockDe(t, id), 0);
    t.sim.ordenes.set('9101', orden(9101, 'cancelled', [[itemId, 1]]));
    await avisar(t, '/orders/9101');
    await t.esperar();
    assert.equal(stockDe(t, id), 1);
    // Con 1 existencia y sin confirmacion en piso no se reactiva sola (#727); confirmada, se reactiva con el boton.
    assert.equal(estadoDe(t, id), 'pausada');
    confirmarEnPiso(t, id);
    assert.equal((await t.pedir(`/api/ml/reactivar/${id}`, {})).status, 200);
    assert.equal(estadoDe(t, id), 'activa');
    assert.equal(t.sim.items.get(itemId)!.status, 'active');
  });
});

test('ventas en ML: lista (nuevas primero), conflictos y conteos del estado', async () => {
  await conML(async (t) => {
    const vacio = (await t.pedir('/api/ml/ventas')).cuerpo;
    assert.deepEqual(vacio, { ventas: [], pendientes_conflicto: 0, hay_mas: false });
    assert.deepEqual([(await t.pedir('/api/ml/estado')).cuerpo.ventas_sin_despachar, (await t.pedir('/api/ml/estado')).cuerpo.conflictos], [0, 0]);

    const { id, itemId } = await publicarPieza(t, pieza(t, { stock: 1 }));
    const otra = await publicarPieza(t, pieza(t, { stock: 5, nombre: 'Playera azul' }));
    t.sim.ordenes.set('9301', orden(9301, 'paid', [[itemId, 1]]));
    t.sim.ordenes.set('9302', orden(9302, 'paid', [[itemId, 1]]));         // ya no habia: conflicto
    t.sim.ordenes.set('9303', orden(9303, 'paid', [[otra.itemId, 2]]));
    for (const n of [9301, 9302, 9303]) { await avisar(t, `/orders/${n}`); await t.esperar(); }

    const r = (await t.pedir('/api/ml/ventas')).cuerpo;
    assert.equal(r.hay_mas, false);
    assert.equal(r.pendientes_conflicto, 1);
    assert.deepEqual(r.ventas.map((v: any) => v.order_id), ['9303', '9302', '9301']);
    const v = r.ventas[1];
    assert.deepEqual(Object.keys(v).sort(), ['atendida_en', 'cantidad', 'conflicto', 'descontado', 'estado', 'ml_item_id', 'order_id', 'permalink', 'producto', 'recibido_en', 'regreso']);
    assert.deepEqual({ ...v, recibido_en: 'x', producto: { ...v.producto, codigo: 'x' } }, {
      order_id: '9302', ml_item_id: itemId, cantidad: 1, descontado: 0, estado: 'descontada', conflicto: 1, recibido_en: 'x', atendida_en: '', regreso: '',
      permalink: `https://articulo.mercadolibre.com.mx/${itemId}`,
      producto: { id, codigo: 'x', nombre: "Jeans Levi's 501 Hombre", marca: "Levi's", precio: 25000 },
    });
    assert.equal(r.ventas[0].descontado, 2);
    const e = (await t.pedir('/api/ml/estado')).cuerpo;
    assert.equal(e.ventas_sin_despachar, 2);   // #1161: la del conflicto se cancela, no se empaca
    assert.equal(e.conflictos, 1);

    // Las de hace mas de 7 dias ya no estan "sin despachar"; cancelada no es conflicto.
    t.db.prepare(`update ml_ventas set recibido_en = '2020-01-01T00:00:00.000Z' where order_id = '9301'`).run();
    t.sim.ordenes.set('9302', orden(9302, 'cancelled', [[itemId, 1]]));
    await avisar(t, '/orders/9302'); await t.esperar();
    const despues = (await t.pedir('/api/ml/estado')).cuerpo;
    assert.deepEqual([despues.ventas_sin_despachar, despues.conflictos], [1, 0]);
    assert.equal((await t.pedir('/api/ml/ventas')).cuerpo.pendientes_conflicto, 0);

    // 50 por pagina.
    for (let i = 0; i < 50; i++) {
      t.db.prepare(`insert into ml_ventas (order_id, ml_item_id, producto_id, cantidad, estado, recibido_en) values (?, 'MLM1', ?, 1, 'descontada', ?)`)
        .run(`8${String(i).padStart(3, '0')}`, id, new Date(Date.now() + i * 1000).toISOString());
    }
    const p1 = (await t.pedir('/api/ml/ventas')).cuerpo;
    assert.equal(p1.ventas.length, 50);
    assert.equal(p1.hay_mas, true);
    assert.equal((await t.pedir('/api/ml/ventas?pagina=2')).cuerpo.ventas.length, 3);
  });
});

test('estado (#1161): lo marcado en /avisos no cuenta como por empacar ni como conflicto; el conflicto tampoco se empaca', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t, pieza(t, { stock: 1 }));
    const otra = await publicarPieza(t, pieza(t, { stock: 5, nombre: 'Playera azul' }));
    t.sim.ordenes.set('9401', orden(9401, 'paid', [[itemId, 1]]));
    t.sim.ordenes.set('9402', orden(9402, 'paid', [[itemId, 1]]));         // ya no habia: conflicto
    t.sim.ordenes.set('9403', orden(9403, 'paid', [[otra.itemId, 1]]));
    for (const n of [9401, 9402, 9403]) { await avisar(t, `/orders/${n}`); await t.esperar(); }
    const cuentas = async () => { const e = (await t.pedir('/api/ml/estado')).cuerpo; return [e.ventas_sin_despachar, e.conflictos]; };
    assert.deepEqual(await cuentas(), [2, 1]);
    // Empacada la primera y resuelto el conflicto sin que ML lo cancele (la pieza estaba mal contada).
    assert.equal((await t.pedir(`/api/avisos/ml/9401/${itemId}`, {})).status, 200);
    assert.equal((await t.pedir(`/api/avisos/ml/9402/${itemId}`, {})).status, 200);
    assert.deepEqual(await cuentas(), [1, 0]);
    const r = (await t.pedir('/api/ml/ventas')).cuerpo;
    assert.equal(r.pendientes_conflicto, 0);
    assert.deepEqual(r.ventas.map((v: any) => [v.order_id, Boolean(v.atendida_en)]), [['9403', false], ['9402', true], ['9401', true]]);
    assert.equal(stockDe(t, id), 0);
  });
});

test('notificación de items: refleja lo que gerencia hizo en ML', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    t.sim.items.get(itemId)!.status = 'paused';
    await t.pedir(`/api/ml/notificaciones/${RUTA}`, { topic: 'items', resource: `/items/${itemId}`, user_id: 555 });
    await t.esperar();
    assert.equal(estadoDe(t, id), 'pausada');
    assert.equal(t.sim.de('PUT', /./).length, 0);
  });
});

/* ---------- venta en tienda -> ML ---------- */

test('venta en tienda: si se agota una pieza publicada, se pausa en ML', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t, pieza(t, { stock: 1 }));
    const otra = await publicarPieza(t, pieza(t, { stock: 2 }));
    const venta = (lineas: unknown[]) => t.pedir('/api/ventas', { id: crypto.randomUUID(), lineas, forma_pago: 'tarjeta' });
    assert.equal((await venta([{ producto_id: otra.id, cantidad: 1 }])).status, 201);
    await t.esperar();
    assert.equal(t.sim.items.get(otra.itemId)!.status, 'active', 'queda una: no se pausa');
    assert.equal(t.sim.items.get(otra.itemId)!.available_quantity, 1);   // pero la cantidad se iguala (D1 manda)

    assert.equal((await venta([{ producto_id: id, cantidad: 1 }])).status, 201);
    await t.esperar();
    assert.equal(estadoDe(t, id), 'pausada_por_venta');
    assert.equal(t.sim.items.get(itemId)!.status, 'paused');

    // Se cancela la venta: la pieza regresa y el cron la reactiva.
    const ticket = t.db.prepare('select venta_id from venta_lineas where producto_id = ?').get(id) as { venta_id: string };
    assert.equal((await t.pedir(`/api/ventas/${ticket.venta_id}/cancelar`, { motivo: 'prueba' })).status, 200);
    confirmarEnPiso(t, id);   // #727: con 1 existencia el cron solo la reactiva si alguien la confirmo en piso
    await worker.scheduled!({ cron: '*/15 * * * *' } as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(estadoDe(t, id), 'activa');
    assert.deepEqual(t.sim.items.get(itemId), { id: itemId, status: 'active', available_quantity: 1 });
  });
});

const TEXTO_PISO = (n: number) => `Tiene ${n} existencias: confirma la pieza en piso escaneando su etiqueta en Inventario antes de reactivarla.`;

test('conciliar (#727): la orden cancelada devuelve 1 existencia sin confirmar: queda pausada con el aviso; confirmada, se reactiva con el botón', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t, pieza(t, { stock: 1 }));
    t.sim.ordenes.set('9501', orden(9501, 'paid', [[itemId, 1]]));
    await avisar(t, '/orders/9501');
    await t.esperar();
    assert.equal(estadoDe(t, id), 'vendida');
    t.sim.ordenes.set('9501', orden(9501, 'cancelled', [[itemId, 1]]));
    await avisar(t, '/orders/9501');
    await t.esperar();
    assert.equal(stockDe(t, id), 1);
    assert.deepEqual({ ...(t.db.prepare('select estado, ultimo_error from ml_publicaciones where producto_id = ?').get(id) as object) },
      { estado: 'pausada', ultimo_error: TEXTO_PISO(1) });
    assert.equal(t.sim.items.get(itemId)!.status, 'paused');
    // El cron siguiente no la reactiva ni borra el aviso.
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(estadoDe(t, id), 'pausada');
    assert.equal(t.sim.items.get(itemId)!.status, 'paused');
    // Confirmada en piso: el boton Reactivar la reactiva y limpia el aviso.
    confirmarEnPiso(t, id);
    assert.equal((await t.pedir(`/api/ml/reactivar/${id}`, {})).status, 200);
    assert.deepEqual({ ...(t.db.prepare('select estado, ultimo_error from ml_publicaciones where producto_id = ?').get(id) as object) },
      { estado: 'activa', ultimo_error: '' });
    assert.deepEqual(t.sim.items.get(itemId), { id: itemId, status: 'active', available_quantity: 1 });
  });
});

test('conciliar (#727): si ML la dejaba activa, sin confirmar con 2 existencias se pausa en ML; con 3 se reactiva sin confirmar', async () => {
  await conML(async (t) => {
    const a = await publicarPieza(t, pieza(t, { stock: 1 }));
    const b = await publicarPieza(t, pieza(t, { stock: 1 }));
    for (const x of [a, b]) t.db.prepare(`update ml_publicaciones set estado = 'pausada_por_venta' where producto_id = ?`).run(x.id);   // ML sigue activa (aviso perdido)
    t.db.prepare('update productos set stock = 2 where id = ?').run(a.id);
    t.db.prepare('update productos set stock = 3 where id = ?').run(b.id);
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(estadoDe(t, a.id), 'pausada');
    assert.equal(t.sim.items.get(a.itemId)!.status, 'paused');
    assert.equal((t.db.prepare('select ultimo_error as e from ml_publicaciones where producto_id = ?').get(a.id) as { e: string }).e, TEXTO_PISO(2));
    assert.equal(estadoDe(t, b.id), 'activa');
    assert.deepEqual(t.sim.items.get(b.itemId), { id: b.itemId, status: 'active', available_quantity: 3 });
  });
});

test('conciliar (#727): con 1 existencia y confirmación vigente al correr el cron, se reactiva como siempre', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t, pieza(t, { stock: 1 }));
    t.db.prepare(`update ml_publicaciones set estado = 'pausada_por_venta' where producto_id = ?`).run(id);
    t.sim.items.get(itemId)!.status = 'paused';
    t.db.prepare('update productos set stock = 2 where id = ?').run(id);
    t.db.prepare('update productos set stock = 1 where id = ?').run(id);
    confirmarEnPiso(t, id);   // despues del cambio de stock: el trigger la habria borrado antes
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(estadoDe(t, id), 'activa');
    assert.deepEqual(t.sim.items.get(itemId), { id: itemId, status: 'active', available_quantity: 1 });
  });
});

test('conciliar (#1161): fila pausada, pausada_por_venta o vendida sin existencias y reactivada en ML se pausa allá', async () => {
  await conML(async (t) => {
    const casos = [];
    for (const estado of ['pausada', 'pausada_por_venta', 'vendida']) {
      const p = await publicarPieza(t, pieza(t, { stock: 1 }));
      t.db.prepare('update ml_publicaciones set estado = ? where producto_id = ?').run(estado, p.id);
      t.db.prepare('update productos set stock = 0 where id = ?').run(p.id);
      t.sim.items.get(p.itemId)!.status = 'active';   // alguien la reactivo en la web de ML
      casos.push({ ...p, estado });
    }
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    for (const c of casos) {
      assert.equal(t.sim.items.get(c.itemId)!.status, 'paused', c.estado);
      assert.equal(estadoDe(t, c.id), c.estado === 'vendida' ? 'vendida' : 'pausada_por_venta', c.estado);
    }
  });
});

/* ---------- cron ---------- */

test('cron: sin cuenta conectada no llama a ML', async () => {
  await conML(async (t) => {
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(t.sim.llamadas.length, 0);
  }, false);
});

test('cron: pausa lo agotado, iguala cantidades, respeta pausas de gerencia y recoge ordenes perdidas', async () => {
  await conML(async (t) => {
    const a = await publicarPieza(t);
    const b = await publicarPieza(t);
    const c = await publicarPieza(t);
    t.db.prepare('update productos set stock = 0 where id = ?').run(a.id);                         // vendida en tienda sin aviso
    t.sim.items.get(b.itemId)!.available_quantity = 9;                                              // ML desfasado
    await t.pedir(`/api/ml/pausar/${c.id}`, {});                                                    // pausa dgerencia
    t.sim.ordenes.set('9201', orden(9201, 'paid', [[b.itemId, 1]]));                                // aviso perdido

    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(estadoDe(t, a.id), 'pausada_por_venta');
    assert.equal(t.sim.items.get(a.itemId)!.status, 'paused');
    assert.equal(stockDe(t, b.id), 2);                                                              // la orden perdida descuenta
    assert.equal(t.sim.items.get(b.itemId)!.available_quantity, 2);
    assert.equal(estadoDe(t, c.id), 'pausada');                                                     // no se reactiva sola
    assert.equal(t.sim.items.get(c.itemId)!.status, 'paused');

    // Vuelve a haber existencias de la agotada: se reactiva.
    t.db.prepare('update productos set stock = 1 where id = ?').run(a.id);
    confirmarEnPiso(t, a.id);   // #727: con 1 existencia hace falta la confirmacion en piso
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(estadoDe(t, a.id), 'activa');
    assert.equal(t.sim.items.get(a.itemId)!.status, 'active');
    // La orden ya vista no vuelve a descontar.
    assert.equal(stockDe(t, b.id), 2);
    // El dueno la reactivo en ML por su cuenta: se refleja.
    t.sim.items.get(c.itemId)!.status = 'active';
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(estadoDe(t, c.id), 'activa');
  });
});

test('cron: reintenta el aviso que fallo, aunque la orden sea vieja (Issue #253)', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    t.sim.ordenes.set('9301', orden(9301, 'paid', [[itemId, 1]]));
    await avisar(t, '/orders/9301');
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
    // La cancelacion llega dos dias despues y su unico intento falla (ML caido): queda con error.
    t.sim.ordenes.delete('9301');
    await avisar(t, '/orders/9301');
    await t.esperar();
    const vieja = new Date(Date.now() - 3_600_000).toISOString();
    t.db.prepare(`update ml_notificaciones set recibido_en = ?`).run(vieja);
    assert.equal((t.db.prepare(`select count(*) n from ml_notificaciones where error != ''`).get() as any).n, 1);
    // La busqueda de 24 h no la ve; el reintento si.
    t.sim.ordenes.set('9301', orden(9301, 'cancelled', [[itemId, 1]]));
    const buscar = t.sim.responder.bind(t.sim);
    t.sim.responder = (l) => l.ruta.startsWith('/orders/search') ? { cuerpo: { results: [] } } : buscar(l);
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(stockDe(t, id), 3);
    assert.equal((t.db.prepare(`select count(*) n from ml_notificaciones where error != ''`).get() as any).n, 0);
  });
});

test('cron (#1161): una orden creada hace días y pagada hoy, sin aviso, entra por la búsqueda de actualizadas', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    t.sim.ordenes.set('9311', orden(9311, 'paid', [[itemId, 1]]));
    const buscar = t.sim.responder.bind(t.sim);
    // ML solo la devuelve al buscar por fecha de actualización: se creó hace 3 días.
    t.sim.responder = (l) => l.ruta.startsWith('/orders/search') && !l.ruta.includes('order.date_last_updated.from=') ? { cuerpo: { results: [] } } : buscar(l);
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
    // Si ML rechaza esa búsqueda, la de siempre sigue y el cron no truena.
    t.sim.responder = (l) => l.ruta.includes('order.date_last_updated.from=') ? { status: 400, cuerpo: { message: 'bad filter', error: 'bad_request', status: 400 } } : buscar(l);
    t.sim.ordenes.set('9312', orden(9312, 'paid', [[itemId, 1]]));
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(stockDe(t, id), 1);
  });
});

test('cron (#1161): con 25 avisos rotos, uno nuevo que falló se reintenta en la siguiente corrida; lo viejo procesado se borra', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    // 25 avisos de una orden que ML nunca deja leer, reintentados en la corrida anterior (hace 15 min).
    for (let i = 0; i < 25; i++) {
      t.db.prepare(`insert into ml_notificaciones (topic, resource, recibido_en, procesado_en, error) values ('orders_v2', '/orders/1', ?, ?, 'roto')`)
        .run(hace(3 * 24 * 60), hace(15));
    }
    // El nuevo: la venta de hoy, cuyo unico intento fallo hace 20 min.
    t.db.prepare(`insert into ml_notificaciones (topic, resource, recibido_en, procesado_en, error) values ('orders_v2', '/orders/9321', ?, ?, 'ML caido')`)
      .run(hace(25), hace(20));
    // Bitacora vieja: procesada sin error (se borra) y con error (se queda).
    t.db.prepare(`insert into ml_notificaciones (topic, resource, recibido_en, procesado_en, error) values ('items', '/items/MLM1', ?, ?, ''), ('items', '/items/MLM2', ?, ?, 'x')`)
      .run(hace(40 * 24 * 60), hace(40 * 24 * 60), hace(40 * 24 * 60), hace(40 * 24 * 60));
    t.sim.ordenes.set('9321', orden(9321, 'paid', [[itemId, 1]]));
    const buscar = t.sim.responder.bind(t.sim);
    t.sim.responder = (l) => l.ruta.startsWith('/orders/search') ? { cuerpo: { results: [] } } : buscar(l);
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(stockDe(t, id), 2);
    assert.deepEqual(t.db.prepare(`select resource from ml_notificaciones where topic = 'items' order by resource`).all().map((f: any) => f.resource), ['/items/MLM2']);
  });
});

/* ---------- permisos ---------- */

test('permisos: cajero y capturista reciben 403 en /api/ml/*; gerencia entra', async () => {
  await conML(async (t) => {
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cajero@prueba.mx', 'C', 'cajero', 1, '', '')`).run();
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cap@prueba.mx', 'K', 'capturista', 1, '', '')`).run();
    const id = pieza(t);
    for (const correo of ['cajero@prueba.mx', 'cap@prueba.mx']) {
      (t.env as any).DEV_USUARIO = correo;
      for (const [ruta, cuerpo, metodo] of [
        ['/api/ml/estado', undefined, 'GET'], ['/api/ml/piezas', undefined, 'GET'], ['/api/ml/ventas', undefined, 'GET'], ['/api/ml/conectar', undefined, 'GET'],
        [`/api/ml/preparar/${id}`, {}, 'POST'], [`/api/ml/publicar/${id}`, cuerpoPublicar(), 'POST'],
        [`/api/ml/pausar/${id}`, {}, 'POST'], [`/api/ml/reactivar/${id}`, {}, 'POST'], ['/api/ml/config', { ml_pct: 50 }, 'PUT'],
        [`/api/ml/referencia?producto=MLM2001&pieza=${id}`, undefined, 'GET'], [`/api/ml/precio-referencia/${id}`, undefined, 'GET'],
        [`/api/ml/precio/${id}`, { precio_ml: 30000 }, 'POST'],
      ] as [string, unknown, string][]) {
        const r = await t.pedir(ruta, cuerpo, metodo);
        assert.equal(r.status, 403, `${correo} ${metodo} ${ruta}`);
      }
      // El retorno de OAuth tambien es del dueno: un cajero va a "sin acceso".
      assert.match((await t.pedir('/ml/callback?code=x&state=y')).ubicacion!, /sin-acceso/);
      // ...pero el aviso de ML no pide sesion.
      assert.equal((await avisar(t, '/orders/1')).status, 200);
    }
    (t.env as any).DEV_USUARIO = DUENO;
    assert.equal((await t.pedir('/api/ml/estado')).status, 200);
    assert.equal(t.sim.de('POST', /^\/items$/).length, 0);
    await t.esperar();
  });
});

test('config de ML: porcentaje y tipo de publicación, validados', async () => {
  await conML(async (t) => {
    assert.equal((await t.pedir('/api/ml/config', { ml_pct: 25, ml_tipo_publicacion: 'gold_pro' }, 'PUT')).status, 200);
    assert.deepEqual((await t.pedir('/api/ml/estado')).cuerpo.config, { ml_pct: 25, ml_tipo_publicacion: 'gold_pro', ml_descuento_referencia: 20 });
    for (const malo of [{ ml_pct: -1 }, { ml_pct: 1.5 }, { ml_pct: 999 }, { ml_tipo_publicacion: 'gold' }, {},
      { ml_descuento_referencia: 15 }, { ml_descuento_referencia: 19.5 }, { ml_descuento_referencia: 91 }, { ml_descuento_referencia: 'x' }]) {
      assert.equal((await t.pedir('/api/ml/config', malo, 'PUT')).status, 400, JSON.stringify(malo));
    }
    // El descuento sobre la referencia (#871): 20 o más, hasta 90.
    const guardado = await t.pedir('/api/ml/config', { ml_descuento_referencia: 30 }, 'PUT');
    assert.equal(guardado.status, 200);
    assert.equal(guardado.cuerpo.ml_descuento_referencia, 30);
    assert.equal((await t.pedir('/api/ml/config', { ml_descuento_referencia: 20 }, 'PUT')).cuerpo.ml_descuento_referencia, 20);
  });
});

test('tokens: sin ML_LLAVE_TOKENS válida no se guarda nada en claro', async () => {
  const t = tienda();
  (t.env as any).ML_LLAVE_TOKENS = 'corta';
  await assert.rejects(guardarTokens(t.env, { access_token: 'AT-0', refresh_token: 'RT-0', expires_in: 10 }), /ML_LLAVE_TOKENS/);
  assert.equal((t.db.prepare('select count(*) n from ml_cuenta').get() as any).n, 0);
});

/* ---------- categoria (Issue #186) ---------- */

test('preparar: si ML rechaza categorías con el token, las pide sin token', () => conML(async (t) => {
  t.sim.publicasSoloSinToken = true;
  const r = await t.pedir(`/api/ml/preparar/${pieza(t)}`, {});
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.propuesta.categoria_id, 'MLM194175');
  assert.ok(r.cuerpo.propuesta.atributos.length > 0, 'los atributos también llegan sin token');
  const sinToken = t.sim.llamadas.filter((l) => l.auth === null).map((l) => l.ruta.split('?')[0]);
  assert.deepEqual(sinToken, ['/sites/MLM/domain_discovery/search', '/categories/MLM194175/attributes']);
}));

test('preparar: si ML no contesta categorías, lo dice y no inventa una', () => conML(async (t) => {
  t.sim.publicasSoloSinToken = 'todo';
  const r = await t.pedir(`/api/ml/preparar/${pieza(t)}`, {});
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.equal(r.cuerpo.propuesta.categoria_id, null);
  assert.ok(r.cuerpo.propuesta.avisos.some((a: string) => a.startsWith('No se pudieron pedir categorías')));
  assert.ok(r.cuerpo.propuesta.avisos.some((a: string) => a.includes('Buscar categoría')));
}));

test('preparar: busca categorías con otro texto y lo devuelve', () => conML(async (t) => {
  const id = pieza(t);
  const sin = await t.pedir(`/api/ml/preparar/${id}`, { consulta: 'sin-resultados' });
  assert.equal(sin.cuerpo.propuesta.categoria_id, null);
  const r = await t.pedir(`/api/ml/preparar/${id}`, { consulta: '  pantalon   de   mezclilla ' });
  assert.equal(r.cuerpo.propuesta.consulta, 'pantalon de mezclilla');
  assert.equal(r.cuerpo.propuesta.categoria_id, 'MLM194175');
  const ultima = t.sim.de('GET', /^\/sites\/MLM\/domain_discovery/).at(-1)!;
  assert.equal(ultima.ruta, '/sites/MLM/domain_discovery/search?q=pantalon%20de%20mezclilla&limit=4');
  // Categoria vacia = sin elegir, no un error.
  assert.equal((await t.pedir(`/api/ml/preparar/${id}`, { categoria_id: '', consulta: 'jeans' })).status, 200);
}));

/* ---------- catalogo (Issue #192) ---------- */

const juguete = (t: Tienda) => pieza(t, { categoria: 'juguetes', nombre: 'SplatRball 800 Pyro Blaster Kit', marca: 'Splat R Ball' });

test('preparar: lo nuevo de marca trae candidatos del catálogo con foto oficial', () => conML(async (t) => {
  const r = await t.pedir(`/api/ml/preparar/${juguete(t)}`, {});
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(r.cuerpo.propuesta.catalogo.candidatos, [{
    id: 'MLM2001', nombre: 'Lanzador SplatRball 800 Pyro', foto: 'https://http2.mlstatic.com/a.jpg', marca: 'Splat R Ball', catalogo_obligatorio: true,
  }]);
  const [busqueda] = t.sim.de('GET', /^\/products\/search/);
  assert.match(busqueda.ruta, /^\/products\/search\?status=active&site_id=MLM&q=Splat/);
  assert.equal(t.sim.de('POST', /^\/items/).length, 0, 'no publica nada');
}));

test('preparar: la ropa no busca en el catálogo', () => conML(async (t) => {
  const r = await t.pedir(`/api/ml/preparar/${pieza(t)}`, {});
  assert.equal(r.cuerpo.propuesta.catalogo, null);
  assert.equal(t.sim.de('GET', /^\/products\/search/).length, 0);
}));

test('preparar: si ML niega el catálogo, lo dice sin romper la propuesta', () => conML(async (t) => {
  t.sim.catalogo = { status: 403, cuerpo: { message: 'forbidden', error: 'forbidden', status: 403, cause: [] } };
  const r = await t.pedir(`/api/ml/preparar/${juguete(t)}`, {});
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual(r.cuerpo.propuesta.catalogo.candidatos, []);
  assert.match(r.cuerpo.propuesta.catalogo.error, /no dejó buscar en su catálogo \(403/);
  assert.equal(t.sim.de('GET', /^\/products\/search/).length, 2, 'con token y luego sin token');
}));

/* ---------- precio de referencia (#871) ---------- */

const AVISO_SIN_REF = 'Mercado Libre no dio precio de referencia; el precio sale del de tienda + 20 %, ajustado por el mínimo de $100, la banda de envío o el neto mínimo. Revísalo con «Ver precios».';

test('preparar: con ganador de la buy box, precio = referencia − 20 % al peso, sin X9', () => conML(async (t) => {
  t.sim.buyBox = 499.5;   // $499.50 -> 399.60 -> $400
  const r = await t.pedir(`/api/ml/preparar/${juguete(t)}`, {});
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  const p = r.cuerpo.propuesta;
  assert.deepEqual([p.precio_referencia, p.origen_referencia, p.producto_referencia, p.descuento_referencia], [49950, 'buy_box', 'MLM2001', 20]);
  assert.equal(p.precio_ml, 40000);
  assert.equal(p.precio_respaldo, 32000);
  assert.deepEqual(p.avisos, []);
  assert.equal(t.sim.de('POST', /^\/items$/).length, 0);
}));

test('preparar: el descuento configurado manda; sin ganador se usa la publicación más barata del producto', () => conML(async (t) => {
  assert.equal((await t.pedir('/api/ml/config', { ml_descuento_referencia: 30 }, 'PUT')).status, 200);
  t.sim.itemsProducto = { results: [{ item_id: 'MLM1', price: 480, currency_id: 'MXN' }, { item_id: 'MLM2', price: 450, currency_id: 'MXN' }, { item_id: 'MLM3', price: 100, currency_id: 'USD' }] };
  const p = (await t.pedir(`/api/ml/preparar/${juguete(t)}`, {})).cuerpo.propuesta;
  assert.deepEqual([p.precio_referencia, p.origen_referencia, p.precio_ml], [45000, 'publicaciones', 31500]);
}));

test('preparar: sin referencia (ML no la da) cae a tienda + ml_pct con aviso; la ropa también', () => conML(async (t) => {
  const p = (await t.pedir(`/api/ml/preparar/${juguete(t)}`, {})).cuerpo.propuesta;   // el simulado no tiene buy box ni /items
  assert.deepEqual([p.precio_referencia, p.precio_ml], [null, 32000]);
  assert.deepEqual(p.avisos, [AVISO_SIN_REF]);
  assert.ok(t.sim.de('GET', /^\/products\/MLM2001\/items$/).length > 0, 'probó la segunda fuente');
  assert.deepEqual((await t.pedir(`/api/ml/preparar/${pieza(t)}`, {})).cuerpo.propuesta.avisos, [AVISO_SIN_REF]);
}));

test('preparar: con varios candidatos no adivina la referencia; avisa si el precio queda bajo el de tienda', () => conML(async (t) => {
  const varios = (t.sim.catalogo.cuerpo as any).results;
  t.sim.catalogo = { cuerpo: { results: [varios[0], { ...varios[0], id: 'MLM2002' }] } };
  t.sim.buyBox = 500;
  const p = (await t.pedir(`/api/ml/preparar/${juguete(t)}`, {})).cuerpo.propuesta;
  assert.equal(p.precio_referencia, null);
  assert.equal(t.sim.de('GET', /^\/products\/MLM\d+$/).length, 0);
  assert.match(p.avisos[0], /^Elige el producto del catálogo/);
  // Con un solo candidato y la tienda más cara que la referencia − 20 %: aviso, no bloqueo.
  t.sim.catalogo = { cuerpo: { results: [varios[0]] } };
  const caro = (await t.pedir(`/api/ml/preparar/${pieza(t, { categoria: 'juguetes', nombre: 'SplatRball 800 Pyro Blaster Kit', marca: 'Splat R Ball', precio: 60000 })}`, {})).cuerpo.propuesta;
  assert.equal(caro.precio_ml, 40000);
  assert.ok(caro.avisos.some((a: string) => a === 'El precio propuesto ($400) queda por debajo del de tienda ($600).'), JSON.stringify(caro.avisos));
}));

test('GET /api/ml/referencia: la referencia del producto que eligió el dueño y el precio que saldría', () => conML(async (t) => {
  const id = juguete(t);
  t.sim.buyBox = 500;
  const r = await t.pedir(`/api/ml/referencia?producto=MLM2002&pieza=${id}`, undefined, 'GET');
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  assert.deepEqual([r.cuerpo.referencia, r.cuerpo.origen, r.cuerpo.precio_propuesto, r.cuerpo.precio_respaldo, r.cuerpo.aviso], [50000, 'buy_box', 40000, 32000, null]);
  t.sim.buyBox = null;
  const sin = await t.pedir(`/api/ml/referencia?producto=MLM2002&pieza=${id}`, undefined, 'GET');
  assert.deepEqual([sin.cuerpo.referencia, sin.cuerpo.precio_propuesto], [null, 32000]);
  assert.match(sin.cuerpo.aviso, /no dio precio de referencia de ese producto/);
  assert.equal((await t.pedir(`/api/ml/referencia?producto=abc&pieza=${id}`, undefined, 'GET')).status, 400);
  assert.equal((await t.pedir('/api/ml/referencia?producto=MLM2002&pieza=no-es-id', undefined, 'GET')).status, 404);
}));

test('publicación activa: lee la referencia de ML, propone con el descuento y aplica el precio solo a petición', () => conML(async (t) => {
  const id = pieza(t);
  assert.equal((await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar())).status, 201);
  // Sin sugerencia de ML (404): mensaje claro, nada que aplicar.
  const vacia = await t.pedir(`/api/ml/precio-referencia/${id}`, undefined, 'GET');
  assert.equal(vacia.status, 200, JSON.stringify(vacia.cuerpo));
  assert.deepEqual([vacia.cuerpo.referencia, vacia.cuerpo.propuesto, vacia.cuerpo.precio_actual], [null, null, 29900]);
  assert.match(vacia.cuerpo.mensaje, /no tiene precio de referencia/);

  t.sim.sugerencias.set('MLM100', { cuerpo: {
    item_id: 'MLM100', status: 'with_benchmark_high', currency_id: 'MXN', applicable_suggestion: true,
    current_price: { amount: 299 }, suggested_price: { amount: 400 }, lowest_price: { amount: 380 },
  } });
  const r = await t.pedir(`/api/ml/precio-referencia/${id}`, undefined, 'GET');
  assert.deepEqual([r.cuerpo.referencia, r.cuerpo.minimo, r.cuerpo.precio_actual, r.cuerpo.propuesto, r.cuerpo.descuento, r.cuerpo.aplicable],
    [40000, 38000, 29900, 32000, 20, true]);
  assert.equal(t.sim.de('PUT', /^\/items\//).length, 0, 'consultar no cambia nada');

  assert.equal((await t.pedir(`/api/ml/precio/${id}`, { precio_ml: 3000 })).status, 400);
  assert.equal((await t.pedir(`/api/ml/precio/${id}`, { precio_ml: 32000.5 })).status, 400);
  assert.equal((await t.pedir(`/api/ml/precio/${pieza(t)}`, { precio_ml: 32000 })).status, 404, 'sin publicación');
  const a = await t.pedir(`/api/ml/precio/${id}`, { precio_ml: r.cuerpo.propuesto });
  assert.equal(a.status, 200, JSON.stringify(a.cuerpo));
  assert.equal(a.cuerpo.publicacion.precio_ml, 32000);
  const put = t.sim.de('PUT', /^\/items\/MLM100$/);
  assert.equal(put.length, 1);
  assert.deepEqual(put[0].cuerpo, { price: 320 });
  assert.equal((t.db.prepare('select precio_ml from ml_publicaciones where producto_id = ?').get(id) as any).precio_ml, 32000);

  // Una publicación cerrada ya no se reprecia.
  t.db.prepare(`update ml_publicaciones set estado = 'cerrada' where producto_id = ?`).run(id);
  assert.equal((await t.pedir(`/api/ml/precio/${id}`, { precio_ml: 30000 })).status, 409);
}));

test('publicación activa: si ML niega la consulta (403) lo dice; un precio rechazado por ML no cambia el guardado', () => conML(async (t) => {
  const id = pieza(t);
  await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar());
  t.sim.sugerencias.set('MLM100', { status: 403, cuerpo: { message: 'forbidden', error: 'forbidden', status: 403, cause: [] } });
  const r = await t.pedir(`/api/ml/precio-referencia/${id}`, undefined, 'GET');
  assert.equal(r.status, 200);
  assert.match(r.cuerpo.mensaje, /no dejó consultar la referencia.*403/);
  const original = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => l.metodo === 'PUT' && l.ruta === '/items/MLM100'
    ? { status: 400, cuerpo: { message: 'price invalid', error: 'validation_error', status: 400, cause: [] } } : original(l);
  const mala = await t.pedir(`/api/ml/precio/${id}`, { precio_ml: 32000 });
  assert.equal(mala.status, 422);
  assert.equal((t.db.prepare('select precio_ml from ml_publicaciones where producto_id = ?').get(id) as any).precio_ml, 29900);
}));

test('publicar en catálogo: sin foto propia, categoría del dominio del producto y ficha oficial', () => conML(async (t) => {
  const id = juguete(t);
  const r = await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar({ catalogo_id: 'MLM2001' }));
  assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
  const [post] = t.sim.de('POST', /^\/items$/);
  assert.equal(post.cuerpo.catalog_product_id, 'MLM2001');
  assert.equal(post.cuerpo.catalog_listing, true);
  assert.deepEqual(post.cuerpo.pictures, []);
  assert.equal(post.cuerpo.category_id, 'MLM1234', 'MLM194175 es de otro dominio: toma la del dominio del producto');
  assert.ok(!post.cuerpo.attributes.some((a: any) => a.id === 'BRAND'), 'no manda atributos propios');
  assert.equal(t.sim.de('POST', /^\/pictures/).length, 0, 'no sube la foto de la tienda');
  assert.equal(t.sim.de('POST', /\/description$/).length, 0, 'la descripción la pone ML');
  assert.equal(r.cuerpo.publicacion.categoria_id, 'MLM1234');
}));

test('publicar en catálogo: producto inactivo o id inválido no publica', () => conML(async (t) => {
  const id = juguete(t);
  assert.equal((await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar({ catalogo_id: 'x; drop' }))).status, 400);
  t.sim.productoActivo = false;
  const r = await t.pedir(`/api/ml/publicar/${id}`, cuerpoPublicar({ catalogo_id: 'MLM2001' }));
  assert.equal(r.status, 409, JSON.stringify(r.cuerpo));
  assert.equal(t.sim.de('POST', /^\/items$/).length, 0);
  assert.equal(estadoDe(t, id), 'error');
}));

/* ---------- buscar en el catalogo (Issue #195) ---------- */

test('idProductoML: id solo o enlace /p/, nunca una publicación', () => {
  assert.equal(idProductoML('MLM15149561'), 'MLM15149561');
  assert.equal(idProductoML(' mlm15149561 '), 'MLM15149561');
  assert.equal(idProductoML('https://www.mercadolibre.com.mx/lanzador-splatrball/p/MLM15149561?pdp_filters=item_id:MLM1'), 'MLM15149561');
  assert.equal(idProductoML('https://www.mercadolibre.com.mx/x/p/MLM42#reviews'), 'MLM42');
  assert.equal(idProductoML('https://articulo.mercadolibre.com.mx/MLM-123456-lanzador-_JM'), '');
  assert.equal(idProductoML('lanzador de hidrogel'), '');
});

test('preparar: busca en el catálogo con otras palabras', () => conML(async (t) => {
  const r = await t.pedir(`/api/ml/preparar/${juguete(t)}`, { consulta_catalogo: '  lanzador   hidrogel ' });
  assert.equal(r.cuerpo.propuesta.catalogo.consulta, 'lanzador hidrogel');
  assert.equal(t.sim.de('GET', /^\/products\/search/).at(-1)!.ruta, '/products/search?status=active&site_id=MLM&q=lanzador%20hidrogel&limit=5');
}));

test('preparar: con el enlace del producto lo trae directo', () => conML(async (t) => {
  const r = await t.pedir(`/api/ml/preparar/${juguete(t)}`, { consulta_catalogo: 'https://www.mercadolibre.com.mx/lanzador/p/MLM2002' });
  assert.deepEqual(r.cuerpo.propuesta.catalogo.candidatos.map((x: any) => x.id), ['MLM2002']);
  assert.equal(t.sim.de('GET', /^\/products\/search/).length, 0);
  t.sim.productoActivo = false;
  const inactivo = await t.pedir(`/api/ml/preparar/${juguete(t)}`, { consulta_catalogo: 'MLM2002' });
  assert.match(inactivo.cuerpo.propuesta.catalogo.error, /no está activo/);
}));

test('preparar: el enlace de una publicación explica qué copiar; sin marca también busca', () => conML(async (t) => {
  const r = await t.pedir(`/api/ml/preparar/${juguete(t)}`, { consulta_catalogo: 'https://articulo.mercadolibre.com.mx/MLM-123456-lanzador-_JM' });
  assert.match(r.cuerpo.propuesta.catalogo.error, /\/p\/MLM/);
  assert.equal(t.sim.de('GET', /^\/products/).length, 0);
  const sinMarca = await t.pedir(`/api/ml/preparar/${pieza(t, { categoria: 'juguetes', nombre: 'Lanzador de hidrogel', marca: '' })}`, {});
  assert.equal(sinMarca.cuerpo.propuesta.catalogo.candidatos.length, 1);
}));

test('conteo: un faltante (robo) que deja la pieza sin existencias la pausa en ML', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t, pieza(t, { stock: 1 }));
    const r = await t.pedir('/api/conteo/ajustes', { id: crypto.randomUUID(), esperado: 1, producto_id: id, cantidad: 1, motivo: 'robo' });
    assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
    await t.esperar();
    assert.equal(stockDe(t, id), 0);
    assert.equal(estadoDe(t, id), 'pausada_por_venta');
    assert.equal(t.sim.items.get(itemId)!.status, 'paused');
  });
});

/* ---------- guia de Mercado Envios (#691) ---------- */

const bytesDe = (texto: string) => new TextEncoder().encode(texto);
const unir = (...partes: Uint8Array[]) => Uint8Array.from(partes.flatMap((p) => [...p]));
const u16 = (n: number) => Uint8Array.of(n & 255, n >> 8);
const u32 = (n: number) => Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
const deflate = async (b: Uint8Array) => new Uint8Array(await new Response(new Response(b).body!.pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

/** Un ZIP de una entrada. `descriptor` = como lo escribe Java: bit 3, tamanos en 0 en el encabezado local y reales en el directorio central. */
async function zip(nombre: string, contenido: string, { metodo = 8, descriptor = true } = {}) {
  const crudo = bytesDe(contenido);
  const datos = metodo === 8 ? await deflate(crudo) : crudo;
  const n = bytesDe(nombre);
  const local = unir(u32(0x04034b50), u16(20), u16(descriptor ? 8 : 0), u16(metodo), u16(0), u16(0), u32(0),
    u32(descriptor ? 0 : datos.length), u32(descriptor ? 0 : crudo.length), u16(n.length), u16(0), n, datos,
    ...(descriptor ? [u32(0x08074b50), u32(0), u32(datos.length), u32(crudo.length)] : []));
  const central = unir(u32(0x02014b50), u16(20), u16(20), u16(descriptor ? 8 : 0), u16(metodo), u16(0), u16(0), u32(0),
    u32(datos.length), u32(crudo.length), u16(n.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(0), n);
  return unir(local, central, u32(0x06054b50), u16(0), u16(0), u16(1), u16(1), u32(central.length), u32(local.length), u16(0));
}

const PDF = bytesDe('%PDF-1.4 guia de prueba \u0000\u00ff\u0080 fin');
const ZPL = '^XA^FO20,20^A0N,40,40^FDGuía ML ñ^FS^XZ';

test('guía (#691): PDF pasa tal cual, sin guardar nada; ZPL sale del ZIP de ML (con y sin descriptor, deflate y stored)', () => conML(async (t) => {
  t.sim.ordenes.set('9701', ordenConPrecio(9701, [['MLM1', 1, 100, 10]], 'SHP-9'));
  t.sim.guias.set('SHP-9:pdf', PDF);
  const tablas = () => JSON.stringify(t.db.prepare('select count(*) n from ml_ventas').get());
  const antes = tablas();

  const pdf = await t.enviar('/api/ml/guia/9701', undefined, 'GET');
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(pdf.headers.get('content-disposition'), 'inline; filename="guia-9701.pdf"');
  assert.deepEqual(new Uint8Array(await pdf.arrayBuffer()), PDF);
  assert.equal(tablas(), antes);
  assert.equal(t.sim.de('GET', /shipment_labels/).at(-1)!.ruta, '/shipment_labels?shipment_ids=SHP-9&response_type=pdf');

  for (const opciones of [{}, { descriptor: false }, { metodo: 0, descriptor: false }]) {
    t.sim.guias.set('SHP-9:zpl2', await zip('guia.txt', ZPL, opciones));
    const r = await t.enviar('/api/ml/guia/9701?formato=zpl', undefined, 'GET');
    assert.equal(r.status, 200, JSON.stringify(opciones));
    assert.match(r.headers.get('content-type')!, /^text\/plain/);
    assert.equal(await r.text(), ZPL, JSON.stringify(opciones));
  }
  assert.equal(t.sim.de('GET', /shipment_labels/).at(-1)!.ruta, '/shipment_labels?shipment_ids=SHP-9&response_type=zpl2');
}));

test('guía (#691): sin envío 409; envío no listo (ML 400/404) con mensaje legible; formato u orden inválidos; respuesta rara de ML no se manda a la impresora', () => conML(async (t) => {
  t.sim.ordenes.set('9702', ordenConPrecio(9702, [['MLM1', 1, 100, 10]], null));
  const sin = await t.pedir('/api/ml/guia/9702', undefined, 'GET');
  assert.equal(sin.status, 409);
  assert.equal(sin.cuerpo.mensaje, 'Esta venta no lleva guía de Mercado Envíos.');
  assert.equal(t.sim.de('GET', /shipment_labels/).length, 0);

  t.sim.ordenes.set('9703', ordenConPrecio(9703, [['MLM1', 1, 100, 10]], 'SHP-10'));
  const noLista = await t.pedir('/api/ml/guia/9703?formato=zpl', undefined, 'GET');
  assert.equal(noLista.status, 409);
  assert.match(noLista.cuerpo.error, /^La guía todavía no está lista en Mercado Libre/);
  assert.match(noLista.cuerpo.detalle, /not ready/);

  assert.equal((await t.pedir('/api/ml/guia/9999', undefined, 'GET')).status, 422);   // orden desconocida: error de ML traducido por el camino común
  assert.equal((await t.pedir('/api/ml/guia/9703?formato=png', undefined, 'GET')).status, 400);
  assert.equal((await t.pedir('/api/ml/guia/abc', undefined, 'GET')).status, 400);

  t.sim.guias.set('SHP-10:pdf', bytesDe('<html>no soy pdf</html>'));
  assert.equal((await t.pedir('/api/ml/guia/9703', undefined, 'GET')).status, 502);
  t.sim.guias.set('SHP-10:zpl2', bytesDe('no soy zip'));
  assert.equal((await t.pedir('/api/ml/guia/9703?formato=zpl', undefined, 'GET')).status, 502);
  t.sim.guias.set('SHP-10:zpl2', await zip('guia.txt', 'texto sin comandos'));
  assert.equal((await t.pedir('/api/ml/guia/9703?formato=zpl', undefined, 'GET')).status, 502);
}));

/* ---------- grado D · Caducidad (#733) ---------- */

const gradoDe = (t: Tienda, id: string) => (t.db.prepare('select estado_fisico from productos where id = ?').get(id) as { estado_fisico: string }).estado_fisico;
const ML_ACTIVA = 'Pausa primero su publicación de Mercado Libre.';

test('#733: pasar a D con la publicación de ML activa se rechaza (409) en PATCH de borrador y en revisión; pausada, sí se puede', async () => {
  await conML(async (t) => {
    const { id } = await publicarPieza(t);
    // La revisión de celular solo toca lo que capturó quien pide, en las últimas 24 h.
    t.db.prepare('update productos set capturado_por = ?, creado_en = ? where id = ?').run(DUENO, new Date().toISOString(), id);
    for (const [ruta, cuerpo] of [[`/api/borradores/${id}`, { nombre: "Jeans Levi's 501 Hombre", estado_fisico: 'caducado' }], [`/api/borradores/${id}/revision`, { estado_fisico: 'caducado' }]] as const) {
      const r = await t.pedir(ruta, cuerpo, 'PATCH');
      assert.equal(r.status, 409, `${ruta}: ${JSON.stringify(r.cuerpo)}`);
      assert.equal(r.cuerpo.error, ML_ACTIVA);
      assert.equal(gradoDe(t, id), 'nuevo', `${ruta}: el grado no cambia`);
    }
    // Otros cambios de la misma pieza siguen funcionando con la publicación activa.
    assert.equal((await t.pedir(`/api/borradores/${id}/revision`, { estado_fisico: 'danado' }, 'PATCH')).status, 200);
    assert.equal(gradoDe(t, id), 'danado');
    // Pausada la publicación, ya se puede pasar a D por cualquiera de los dos caminos.
    assert.equal((await t.pedir(`/api/ml/pausar/${id}`, {})).status, 200);
    assert.equal((await t.pedir(`/api/borradores/${id}/revision`, { estado_fisico: 'caducado' }, 'PATCH')).status, 200);
    assert.equal(gradoDe(t, id), 'caducado');
  });
});

test('#733: la foto reenviada con grado D no pasa a D una pieza con publicación de ML activa', async () => {
  await conML(async (t) => {
    const { id } = await publicarPieza(t);
    t.db.prepare('update productos set capturado_por = ?, upc = null where id = ?').run(DUENO, id);
    const f = new FormData();
    f.set('id', id); f.set('estado_fisico', 'caducado'); f.set('cantidad', '1');
    f.set('foto', new Blob(['foto'], { type: 'image/jpeg' }), 'foto.jpg');
    const r = await worker.fetch!(new Request('https://caja.prueba/api/borradores', { method: 'POST', body: f }) as never, t.env, t.ctx as never);
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { error: string }).error, ML_ACTIVA);
    assert.equal(gradoDe(t, id), 'nuevo');
  });
});

test('#733: «Reactivar» no reactiva la publicación pausada de una pieza D', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    assert.equal((await t.pedir(`/api/ml/pausar/${id}`, {})).status, 200);
    t.db.prepare("update productos set estado_fisico = 'caducado' where id = ?").run(id);
    const r = await t.pedir(`/api/ml/reactivar/${id}`, {});
    assert.equal(r.status, 409);
    assert.match(r.cuerpo.error, /caducada/);
    assert.equal(estadoDe(t, id), 'pausada');
    assert.equal(t.sim.items.get(itemId)!.status, 'paused');
    // Control: con grado A la misma pieza sí se reactiva.
    t.db.prepare("update productos set estado_fisico = 'nuevo' where id = ?").run(id);
    assert.equal((await t.pedir(`/api/ml/reactivar/${id}`, {})).status, 200);
  });
});

test('#733: el cron de conciliación no reactiva una pieza D (pausada por venta o pausada) y pausa en ML la que sigue activa', async () => {
  await conML(async (t) => {
    const a = await publicarPieza(t);   // pausada_por_venta con existencias: sin D el cron la reactiva
    const b = await publicarPieza(t);   // ML activa aunque la pieza ya es D
    for (const x of [a, b]) t.db.prepare("update productos set estado_fisico = 'caducado' where id = ?").run(x.id);
    t.db.prepare("update ml_publicaciones set estado = 'pausada_por_venta' where producto_id = ?").run(a.id);
    t.sim.items.get(a.itemId)!.status = 'paused';
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(estadoDe(t, a.id), 'pausada');
    assert.equal(t.sim.items.get(a.itemId)!.status, 'paused');
    assert.equal(estadoDe(t, b.id), 'pausada');
    assert.equal(t.sim.items.get(b.itemId)!.status, 'paused');
    // El dueño la reactiva a mano en ML: el siguiente cron la vuelve a pausar.
    t.sim.items.get(a.itemId)!.status = 'active';
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(t.sim.items.get(a.itemId)!.status, 'paused');
    // Control: con grado A la misma pausada_por_venta sí se reactiva.
    t.db.prepare("update productos set estado_fisico = 'nuevo' where id = ?").run(a.id);
    t.db.prepare("update ml_publicaciones set estado = 'pausada_por_venta' where producto_id = ?").run(a.id);
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    assert.equal(estadoDe(t, a.id), 'activa');
  });
});

/* ---------- visitas por publicacion (#637, #901) ---------- */

test('visitas: total_visits de la ventana de tiempo; lo que no se reconoce no se lee', () => {
  assert.equal(parsearVisitas({ item_id: 'MLM1', total_visits: 7, last: 7, unit: 'day', results: [] }, 'MLM1'), 7);
  assert.equal(parsearVisitas({ total_visits: 3 }, 'MLM1'), 3);          // sin item_id: es la del id pedido
  assert.equal(parsearVisitas({ item_id: 'MLM1', total_visits: 0 }, 'MLM1'), 0);
  assert.equal(parsearVisitas({ item_id: 'MLM9', total_visits: 8 }, 'MLM1'), null);   // de otra publicacion: no se adivina
  for (const raro of [null, 'x', 5, [], {}, [{ item_id: 'MLM1', total_visits: 4 }], { MLM1: 5 }, { item_id: 'MLM1', total_visits: -1 }, { item_id: 'MLM1', total_visits: '7' },
    { item_id: 'MLM1', total_visits: 1.5 }, { message: 'no', status: 400 }]) {
    assert.equal(parsearVisitas(raro, 'MLM1'), null, JSON.stringify(raro));
  }
});

const AHORA = Date.parse('2026-11-23T15:00:00Z');   // 09:00 del 23/11 en la tienda
const DIA = 86_400_000;
const HORA = 3_600_000;
const CRON = 15 * 60_000;
/** n publicaciones con ids MLM-V1..MLM-Vn. */
const publicadas = (t: Tienda, n: number, estado = 'activa', desde = 1) => Array.from({ length: n }, (_, i) => {
  const id = pieza(t);
  t.db.prepare(`insert into ml_publicaciones (producto_id, ml_item_id, estado, actualizado_en) values (?, ?, ?, '')`).run(id, `MLM-V${desde + i}`, estado);
  return id;
});
const vistas = (t: Tienda) => t.db.prepare(`select ml_item_id i, visitas_7d v, visitas_actualizado_en a, visitas_intento_en x from ml_publicaciones
  order by cast(substr(ml_item_id, 6) as integer)`).all() as { i: string; v: number | null; a: string | null; x: string }[];
const llamadasVisitas = (t: Tienda) => t.sim.de('GET', /^\/items\/[^/]+\/visits\//);
/** Captura lo que sale por console.warn mientras corre `f`. */
async function conAvisos<T>(f: () => Promise<T>): Promise<{ r: T; avisos: any[] }> {
  const real = console.warn;
  const avisos: any[] = [];
  console.warn = (x: unknown) => { try { avisos.push(JSON.parse(String(x))); } catch { avisos.push(x); } };
  try { return { r: await f(), avisos }; } finally { console.warn = real; }
}
/** ML contesta bien: total_visits = el numero del id (MLM-V7 -> 7). */
const porId = (id: string) => ({ cuerpo: { item_id: id, total_visits: Number(id.slice(5)), last: 7, unit: 'day', results: [] } });

const ultimoAviso = (t: Tienda) => {
  const f = t.db.prepare("select valor from config where clave = 'ml_visitas_ultimo_aviso'").all() as { valor: string }[];
  assert.ok(f.length <= 1);
  return f.length ? JSON.parse(f[0].valor) : null;
};

test('visitas: una llamada por publicación a la ventana de tiempo, sin fechas, con tope de 20 por corrida y una lectura buena al día', async () => {
  await conML(async (t) => {
    publicadas(t, 25);
    publicadas(t, 1, 'cerrada', 26);       // una cerrada no se pide
    t.sim.visitas = porId;
    assert.equal(await actualizarVisitas(t.env, AHORA), 20);
    const llamadas = llamadasVisitas(t);
    assert.equal(llamadas.length, 20);                                           // el tope
    assert.ok(llamadas.every((l) => /^\/items\/MLM-V\d+\/visits\/time_window\?last=7&unit=day$/.test(l.ruta)), llamadas[0].ruta);
    assert.ok(llamadas.every((l) => !/date_from|date_to/.test(l.ruta)));
    assert.equal(llamadas[0].ruta, '/items/MLM-V1/visits/time_window?last=7&unit=day');
    // La siguiente corrida del cron (15 min) retoma las que faltaron, no las ya leidas.
    assert.equal(await actualizarVisitas(t.env, AHORA + CRON), 5);
    assert.equal(llamadasVisitas(t).length, 25);
    const filas = vistas(t).filter((f) => f.v !== null);
    assert.equal(filas.length, 25);
    assert.ok(filas.every((f) => f.v === Number(f.i.slice(5))));
    // Con todas leidas, el mismo dia no vuelve a preguntar.
    assert.equal(await actualizarVisitas(t.env, AHORA + 2 * CRON), 0);
    assert.equal(await actualizarVisitas(t.env, AHORA + 10 * HORA), 0);   // 19:00 de la tienda, mismo dia
    assert.equal(llamadasVisitas(t).length, 25);
    // Al dia siguiente (despues de medianoche de la tienda) si.
    assert.equal(await actualizarVisitas(t.env, AHORA + DIA), 20);
    assert.equal(await actualizarVisitas(t.env, AHORA + DIA + CRON), 5);
    assert.equal(llamadasVisitas(t).length, 50);
  });
});

test('visitas: sincronizar (el cron) las guarda y un fallo de visitas no frena la conciliación', async () => {
  await conML(async (t) => {
    const { id } = await publicarPieza(t);
    t.sim.visitas = (i) => ({ cuerpo: { item_id: i, total_visits: 9 } });
    await worker.scheduled!({} as never, t.env, t.ctx as never);
    await t.esperar();
    const visitas = () => (t.db.prepare('select visitas_7d v from ml_publicaciones where producto_id = ?').get(id) as any).v;
    assert.equal(visitas(), 9);
    // Al dia siguiente ML rompe visitas: la conciliacion sigue su camino y lo guardado no se borra.
    t.db.prepare("update ml_publicaciones set visitas_intento_en = '', visitas_actualizado_en = null").run();
    t.sim.visitas = () => ({ status: 500, cuerpo: { message: 'boom' } });
    t.db.prepare('update productos set stock = 0 where id = ?').run(id);
    const { avisos } = await conAvisos(async () => { await worker.scheduled!({} as never, t.env, t.ctx as never); await t.esperar(); });
    assert.equal(estadoDe(t, id), 'pausada_por_venta');
    assert.equal(visitas(), 9);
    assert.ok(avisos.some((a) => /visitas ML/.test(a.mensaje) && a.status === 500), JSON.stringify(avisos));
  });
});

test('visitas: un fallo o una respuesta rara no borra lo guardado, se registra con status y llaves y no se repite antes de 1 h', async () => {
  await conML(async (t) => {
    publicadas(t, 3);
    t.db.prepare("update ml_publicaciones set visitas_7d = 42, visitas_actualizado_en = '2026-11-20T00:00:00.000Z' where ml_item_id = 'MLM-V2'").run();
    // 403 a cada una: ninguna se lee.
    t.sim.visitas = () => ({ status: 403, cuerpo: { message: 'forbidden', error: 'forbidden', status: 403 } });
    let r = await conAvisos(() => actualizarVisitas(t.env, AHORA));
    assert.equal(r.r, 0);
    assert.equal(r.avisos.length, 3);
    assert.deepEqual([r.avisos[0].status, r.avisos[0].llaves, r.avisos[0].id], [403, ['message', 'error', 'status'], 'MLM-V1']);
    assert.equal(vistas(t)[1].v, 42);
    assert.equal(vistas(t)[1].a, '2026-11-20T00:00:00.000Z');
    assert.equal(llamadasVisitas(t).length, 3);
    await actualizarVisitas(t.env, AHORA + CRON);
    assert.equal(llamadasVisitas(t).length, 3);                  // se intento hace menos de 1 h
    // Pasada la hora, una forma desconocida (200): se avisa, se queda el 42 y las demas siguen sin dato.
    t.sim.visitas = () => ({ cuerpo: { resultado: { raro: true } } });
    r = await conAvisos(() => actualizarVisitas(t.env, AHORA + HORA + 60_000));
    assert.equal(r.r, 0);
    assert.equal(llamadasVisitas(t).length, 6);
    assert.deepEqual([r.avisos[0].status, r.avisos[0].llaves], [200, ['resultado']]);
    assert.deepEqual(vistas(t).map((f) => f.v), [null, 42, null]);
    // Y cuando ML ya contesta bien, se guarda (el mismo dia).
    t.sim.visitas = porId;
    assert.equal(await actualizarVisitas(t.env, AHORA + 2 * HORA + 120_000), 3);
    assert.deepEqual(vistas(t).map((f) => f.v), [1, 2, 3]);
  });
});

test('visitas: un 404 de una publicación no frena a las demás ni toca lo guardado, y deja su fila de diagnóstico', async () => {
  await conML(async (t) => {
    publicadas(t, 3);
    t.db.prepare("update ml_publicaciones set visitas_7d = 42, visitas_actualizado_en = '2026-11-20T00:00:00.000Z' where ml_item_id = 'MLM-V2'").run();
    t.sim.visitas = (id) => id === 'MLM-V2' ? { status: 404, cuerpo: { message: 'not found', error: 'not_found', status: 404 } } : porId(id);
    const { r, avisos } = await conAvisos(() => actualizarVisitas(t.env, AHORA));
    assert.equal(r, 2);
    assert.deepEqual(vistas(t).map((f) => f.v), [1, 42, 3]);
    assert.equal(vistas(t)[1].a, '2026-11-20T00:00:00.000Z');
    assert.equal(llamadasVisitas(t).length, 3);
    assert.ok(avisos.some((a) => a.status === 404 && a.id === 'MLM-V2'));
    assert.deepEqual([ultimoAviso(t).status, ultimoAviso(t).id], [404, 'MLM-V2']);
    // Hoy no se repite ninguna dentro de la hora, ni la que fallo.
    await actualizarVisitas(t.env, AHORA + CRON);
    assert.equal(llamadasVisitas(t).length, 3);
  });
});

test('visitas: las intentadas hoy sin lectura (el 400 de fechas) se leen en cuanto se despliega, no al día siguiente', async () => {
  await conML(async (t) => {
    publicadas(t, 3);
    // Estado que dejo el codigo anterior: intento hoy (hace 3 h) sin lectura buena. Una intentada hace 5 min espera.
    t.db.prepare('update ml_publicaciones set visitas_intento_en = ?').run(new Date(AHORA - 3 * HORA).toISOString());
    t.db.prepare("update ml_publicaciones set visitas_intento_en = ? where ml_item_id = 'MLM-V3'").run(new Date(AHORA - 5 * 60_000).toISOString());
    t.sim.visitas = porId;
    assert.equal(await actualizarVisitas(t.env, AHORA), 2);
    assert.deepEqual(vistas(t).map((f) => f.v), [1, 2, null]);
    assert.equal(await actualizarVisitas(t.env, AHORA + HORA), 1);   // la tercera ya cumplio su hora
    assert.deepEqual(vistas(t).map((f) => f.v), [1, 2, 3]);
  });
});

test('visitas: una publicación que ML nunca contesta se reintenta como mucho cada hora y no frena a las demás', async () => {
  await conML(async (t) => {
    publicadas(t, 25);
    t.sim.visitas = (id) => id === 'MLM-V1' ? { status: 404, cuerpo: { message: 'not found' } } : porId(id);
    const { r } = await conAvisos(async () => [
      await actualizarVisitas(t.env, AHORA),                 // V1 falla, 19 se leen
      await actualizarVisitas(t.env, AHORA + CRON),          // las 5 que faltaban; V1 espera
      await actualizarVisitas(t.env, AHORA + 2 * CRON),      // nada que hacer: V1 aun no cumple la hora
      await actualizarVisitas(t.env, AHORA + 5 * CRON),      // 75 min: solo V1, otra vez (y falla)
    ]);
    assert.deepEqual(r, [19, 5, 0, 0]);
    assert.equal(llamadasVisitas(t).filter((l) => l.ruta.includes('/MLM-V1/')).length, 2);
    assert.equal(llamadasVisitas(t).length, 20 + 5 + 1);
    assert.equal(vistas(t).filter((f) => f.v !== null).length, 24);
  });
});

test('visitas: cada anomalía deja UNA fila en config (#895) con status, id, llaves y el cuerpo crudo, sin cabeceras ni URL', async () => {
  await conML(async (t) => {
    publicadas(t, 3);
    assert.equal(ultimoAviso(t), null);
    // 403 a cada una: la fila queda con la ultima.
    t.sim.visitas = () => ({ status: 403, cuerpo: { message: 'forbidden', error: 'forbidden', status: 403 } });
    await conAvisos(() => actualizarVisitas(t.env, AHORA));
    let a = ultimoAviso(t);
    assert.deepEqual(Object.keys(a).sort(), ['cuerpo', 'en', 'id', 'llaves', 'mensaje', 'status']);
    assert.deepEqual([a.status, a.id, a.llaves, a.mensaje], [403, 'MLM-V3', ['message', 'error', 'status'], 'ML rechazó la consulta']);
    assert.equal(a.cuerpo, JSON.stringify({ message: 'forbidden', error: 'forbidden', status: 403 }));
    assert.ok(Number.isFinite(Date.parse(a.en)));
    assert.ok(!/Bearer|access_token|time_window|\/items\/|secreto-de-la-app/.test(JSON.stringify(a)), JSON.stringify(a));
    // El 400 de fechas que dio origen a #901 queda tal cual en la fila (se sobreescribe, sigue siendo una).
    t.sim.visitas = () => ({ status: 400, cuerpo: { message: 'Invalid request unknown date format: x', error: 'bad_request', status: 400, cause: [] } });
    await conAvisos(() => actualizarVisitas(t.env, AHORA + DIA));
    a = ultimoAviso(t);
    assert.deepEqual([a.status, a.mensaje], [400, 'ML rechazó la consulta']);
    assert.match(a.cuerpo, /unknown date format/);
    // 200 con una forma que no se reconoce.
    t.sim.visitas = () => ({ cuerpo: { resultado: { raro: true } } });
    await conAvisos(() => actualizarVisitas(t.env, AHORA + 2 * DIA));
    a = ultimoAviso(t);
    assert.deepEqual([a.status, a.llaves, a.mensaje], [200, ['resultado'], 'respuesta no reconocida']);
    assert.equal(a.cuerpo, '{"resultado":{"raro":true}}');
  });
});

test('visitas: el cuerpo guardado en el aviso se corta a 300 caracteres y un cuerpo que no es un objeto también se guarda', async () => {
  await conML(async (t) => {
    publicadas(t, 1);
    t.sim.visitas = () => ({ status: 403, cuerpo: { message: 'x'.repeat(500) } });
    await conAvisos(() => actualizarVisitas(t.env, AHORA));
    const a = ultimoAviso(t);
    assert.equal(a.cuerpo.length, 300);
    assert.equal(a.cuerpo, JSON.stringify({ message: 'x'.repeat(500) }).slice(0, 300));
    t.sim.visitas = () => ({ status: 403, cuerpo: '<html>Forbidden</html>' });
    await conAvisos(() => actualizarVisitas(t.env, AHORA + DIA));
    assert.deepEqual([ultimoAviso(t).status, ultimoAviso(t).llaves], [403, 'string']);
  });
});

test('visitas: si no se puede escribir el aviso en config, se registra por cada fallo y la corrida sigue igual', async () => {
  await conML(async (t) => {
    publicadas(t, 2);
    t.sim.visitas = () => ({ status: 403, cuerpo: { message: 'forbidden' } });
    const base = t.env.DB; const errores: string[] = []; const error = console.error;
    console.error = (l: string) => { errores.push(l); };
    (t.env as any).DB = { ...base, batch: base.batch.bind(base), prepare: (sql: string) => {
      if (/ml_visitas_ultimo_aviso/.test(sql)) throw new Error('D1 caída');
      return base.prepare(sql);
    } };
    try {
      assert.equal((await conAvisos(() => actualizarVisitas(t.env, AHORA))).r, 0);
    } finally { console.error = error; (t.env as any).DB = base; }
    assert.equal(errores.length, 2);                              // una por publicacion fallida
    assert.match(errores[0], /no se pudo guardar el último aviso.*D1 caída/);
    assert.equal(ultimoAviso(t), null);
    assert.ok(vistas(t).every((f) => f.x !== ''), 'las publicaciones se marcaron igual');
  });
});

test('visitas: un 429 o un 5xx detiene la corrida sin marcar nada y la siguiente la retoma; el tope por corrida son 20 llamadas', async () => {
  await conML(async (t) => {
    publicadas(t, 45);
    t.sim.visitas = () => ({ status: 429, cuerpo: { message: 'too many requests', error: 'too_many_requests', status: 429 } });
    const { r, avisos } = await conAvisos(() => actualizarVisitas(t.env, AHORA));
    assert.equal(r, 0);
    assert.equal(llamadasVisitas(t).length, 1);
    assert.equal(avisos[0].status, 429);
    assert.ok(vistas(t).every((f) => f.x === ''));
    t.sim.visitas = () => ({ status: 503, cuerpo: { message: 'unavailable' } });
    assert.equal((await conAvisos(() => actualizarVisitas(t.env, AHORA + CRON))).r, 0);
    assert.equal(llamadasVisitas(t).length, 2);
    assert.ok(vistas(t).every((f) => f.x === ''));
    t.sim.visitas = porId;
    assert.equal(await actualizarVisitas(t.env, AHORA + 2 * CRON), 20);
    assert.equal(llamadasVisitas(t).length, 2 + 20);
    assert.equal(await actualizarVisitas(t.env, AHORA + 3 * CRON), 20);
    assert.equal(await actualizarVisitas(t.env, AHORA + 4 * CRON), 5);
    assert.equal(vistas(t).filter((f) => f.v !== null).length, 45);
  });
});

test('tags y sub_status de ML se guardan al conciliar, solo cuando cambian, y si ML no los trae no se borran', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    const fila = () => ({ ...(t.db.prepare('select sub_status s, tags t from ml_publicaciones where producto_id = ?').get(id) as { s: string | null; t: string | null }) });
    assert.deepEqual(fila(), { s: null, t: null });
    Object.assign(t.sim.items.get(itemId)!, { sub_status: ['waiting_for_patch', 'under_review'], tags: ['poor_quality_thumbnail', 'good_quality_picture'] });
    await conciliarPublicaciones(t.env);
    assert.deepEqual(fila(), { s: 'waiting_for_patch,under_review', t: '["poor_quality_thumbnail","good_quality_picture"]' });
    assert.match(t.sim.de('GET', /^\/items\/bulk\?ids=/).at(-1)!.ruta, /attributes=body\.id,body\.status,body\.available_quantity,body\.sub_status,body\.tags$/);
    // ML deja de mandarlos (campo ausente): se conservan. Mandados vacios: se vacian.
    delete t.sim.items.get(itemId)!.sub_status; delete t.sim.items.get(itemId)!.tags;
    await conciliarPublicaciones(t.env);
    assert.equal(fila().s, 'waiting_for_patch,under_review');
    Object.assign(t.sim.items.get(itemId)!, { sub_status: [], tags: [] });
    await conciliarPublicaciones(t.env);
    assert.deepEqual(fila(), { s: '', t: '[]' });
  });
});

test('/api/ml/piezas: trae visitas, ventas de 7 días (sin canceladas) y estado de ML, y ordena por visitas con las sin dato al final', async () => {
  await conML(async (t) => {
    const [a, b, c] = publicadas(t, 3);
    t.db.prepare(`update ml_publicaciones set visitas_7d = 5, visitas_actualizado_en = '2026-11-22T06:00:00.000Z', sub_status = 'under_review',
                  tags = '["poor_quality_thumbnail"]' where producto_id = ?`).run(a);
    t.db.prepare('update ml_publicaciones set visitas_7d = 12 where producto_id = ?').run(b);
    const venta = t.db.prepare(`insert into ml_ventas (order_id, ml_item_id, producto_id, cantidad, estado, recibido_en) values (?, ?, ?, ?, ?, ?)`);
    const hace = (dias: number) => new Date(Date.now() - dias * DIA).toISOString();
    venta.run('1', 'MLM-V1', a, 2, 'descontada', hace(1));
    venta.run('2', 'MLM-V1', a, 1, 'cancelada', hace(1));
    venta.run('3', 'MLM-V1', a, 4, 'descontada', hace(9));      // fuera de los 7 dias
    const lista = (await t.pedir('/api/ml/piezas?filtro=publicadas&orden=mas_visitas')).cuerpo.piezas;
    assert.deepEqual(lista.map((x: any) => x.producto.id), [b, a, c]);
    const pa = lista[1].publicacion;
    assert.deepEqual([pa.visitas_7d, pa.ventas_7d, pa.sub_status, pa.tags], [5, 2, ['under_review'], ['poor_quality_thumbnail']]);
    assert.deepEqual([lista[2].publicacion.visitas_7d, lista[2].publicacion.ventas_7d, lista[2].publicacion.sub_status], [null, 0, []]);
  });
});

/* ---------- #1116: ML retiró /items?ids= ---------- */

const agotar = (t: any, id: string) => t.db.prepare('update productos set stock = 0 where id = ?').run(id);
const lecturasUnoPorUno = (t: any) => t.sim.de('GET', /^\/items\/MLM\d+\?attributes=/).length;

test('conciliar (#1116): lee por /items/bulk en sus dos formatos y pausa lo agotado, sin leer uno por uno', async () => {
  for (const conEnvoltura of [false, true]) await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    agotar(t, id);
    if (conEnvoltura) t.sim.bulk = (ids: string[]) => ({ cuerpo: ids.map((x) => ({ id: x, status_code: 200, body: t.sim.items.get(x) })) });
    await conciliarPublicaciones(t.env);
    assert.equal(estadoDe(t, id), 'pausada_por_venta');
    assert.equal(t.sim.items.get(itemId)!.status, 'paused');
    assert.equal(lecturasUnoPorUno(t), 0);
    assert.equal(t.sim.de('GET', /^\/items\?ids=/).length, 0, 'el multiget retirado ya no se usa');
  });
});

test('conciliar (#1116): si el lote falla con 4xx, viene vacío o incompleto, lee el artículo por separado', async () => {
  const respuestas: ((ids: string[]) => { status?: number; cuerpo: unknown })[] = [
    () => ({ status: 403, cuerpo: { message: 'Resource deprecated', error: 'ResourceDeprecated', status: 403 } }),
    () => ({ cuerpo: { results: [] } }),
    (ids) => ({ cuerpo: ids.map(() => ({})) }),
    (ids) => ({ cuerpo: ids.map((x) => ({ body: { id: x } })) }),
  ];
  for (const bulk of respuestas) await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    agotar(t, id);
    t.sim.bulk = bulk;
    await conciliarPublicaciones(t.env);
    assert.equal(estadoDe(t, id), 'pausada_por_venta');
    assert.equal(t.sim.items.get(itemId)!.status, 'paused');
    assert.equal(lecturasUnoPorUno(t), 1);
  });
});

test('conciliar (#1116): un artículo que ML no deja leer no cambia nada; con 429 o 500 la corrida se detiene', async () => {
  await conML(async (t) => {
    const { id, itemId } = await publicarPieza(t);
    agotar(t, id);
    t.sim.items.delete(itemId);
    t.sim.bulk = (ids: string[]) => ({ cuerpo: ids.map((x) => ({ id: x, status_code: 404, error: 'not_found' })) });
    await conciliarPublicaciones(t.env);
    assert.equal(estadoDe(t, id), 'activa', 'sin leerlo no se marca pausada: en ML podría seguir a la venta');
    assert.equal(t.sim.de('PUT', /^\/items\//).length, 0);
    for (const status of [429, 500]) {
      t.sim.bulk = () => ({ status, cuerpo: { message: 'x', error: 'x', status } });
      const antes = lecturasUnoPorUno(t);
      await assert.rejects(conciliarPublicaciones(t.env));
      assert.equal(lecturasUnoPorUno(t), antes, 'no multiplica las peticiones');
    }
  });
});

/* ---------- grado B después de publicada como «nuevo» (#1266) ---------- */

const pubDe = (t: Tienda, id: string) => t.db.prepare('select estado, ultimo_error from ml_publicaciones where producto_id = ?').get(id) as { estado: string; ultimo_error: string };
const aGradoB = (t: Tienda, id: string) => t.db.prepare("update productos set estado_fisico = 'danado' where id = ?").run(id);
const enLista = async (t: Tienda) => (await t.pedir('/api/ml/piezas?filtro=publicadas')).cuerpo.piezas[0].publicacion;

test('#1266 «nuevo» que pasa a grado B: se pausa sola, dice por qué y no se reactiva ni se vuelve a publicar sola', () => conML(async (t) => {
  const id = pieza(t);
  await publicarPieza(t, id);
  const item = [...t.sim.items.values()][0];
  aGradoB(t, id);
  assert.match((await enLista(t)).ultimo_error, /grado B.*sigue publicada como nueva/, 'visible antes de conciliar');

  await conciliarPublicaciones(t.env);
  assert.equal(item.status, 'paused');
  assert.equal(pubDe(t, id).estado, 'pausada');
  assert.match(pubDe(t, id).ultimo_error, /grado B y estaba publicada como nueva.*finaliza/);

  assert.equal((await t.pedir(`/api/ml/reactivar/${id}`, {})).status, 409);
  item.status = 'active';   // alguien la reactiva en ML
  await conciliarPublicaciones(t.env);
  assert.equal(item.status, 'paused');
  assert.equal(t.sim.de('POST', /^\/items$/).length, 1, 'no se vuelve a publicar sola');
}));

test('#1266 si la pausa falla se dice en pantalla y se reintenta', () => conML(async (t) => {
  const id = pieza(t);
  await publicarPieza(t, id);
  const item = [...t.sim.items.values()][0];
  aGradoB(t, id);
  const responder = t.sim.responder.bind(t.sim);
  t.sim.responder = (l) => l.metodo === 'PUT' ? { status: 500, cuerpo: { message: 'internal', error: 'internal_error', status: 500 } } : responder(l);
  await conciliarPublicaciones(t.env);
  assert.equal(pubDe(t, id).estado, 'activa');
  assert.match(pubDe(t, id).ultimo_error, /no se pudo pausar.*se reintenta/i);
  t.sim.responder = responder;
  await conciliarPublicaciones(t.env);
  assert.deepEqual([item.status, pubDe(t, id).estado], ['paused', 'pausada']);
}));

test('#1266 la publicada como «Usado» no se toca; la pausada por venta de una «nuevo» ya no vuelve sola con existencias', () => conML(async (t) => {
  const { id: usada } = await publicarUsada(t);
  await conciliarPublicaciones(t.env);
  assert.deepEqual([pubDe(t, usada).estado, pubDe(t, usada).ultimo_error], ['activa', '']);

  const id = pieza(t, { nombre: 'Falda' });
  await publicarPieza(t, id);
  t.db.prepare('update productos set stock = 0 where id = ?').run(id);
  await conciliarPublicaciones(t.env);
  aGradoB(t, id);
  t.db.prepare('update productos set stock = 3 where id = ?').run(id);
  await confirmarEnPiso(t, id);
  await conciliarPublicaciones(t.env);
  assert.equal(pubDe(t, id).estado, 'pausada');
}));

/* ---------- pedidos con problema (#1262): cancelados, devueltos y sin pieza ---------- */

const EN_CAMINO = { status: 'shipped', substatus: null, status_history: { date_shipped: '2026-12-01T10:00:00.000-06:00' } };
const pagar = async (t: Tienda, id: number, itemId: string, estado = 'paid') => {
  t.sim.ordenes.set(String(id), orden(id, estado, [[itemId, 1]]));
  await avisar(t, `/orders/${id}`);
  await t.esperar();
};
const venta = (t: Tienda, id: number) => t.db.prepare('select * from ml_ventas where order_id = ?').get(String(id)) as any;
const regresar = async (t: Tienda, id: number, itemId: string) => {
  const r = await t.pedir(`/api/avisos/ml/${id}/${itemId}/regreso`, {});
  await t.esperar();
  return r;
};
const movimientos = (t: Tienda, id: string) => (t.db.prepare('select coalesce(sum(cantidad), 0) as n from movimientos_existencia where producto_id = ?').get(id) as { n: number }).n;

test('#1262: cancelada con el paquete ya enviado, la existencia espera a que alguien confirme que volvió, y entra una sola vez', () => conML(async (t) => {
  const { id, itemId } = await publicarPieza(t);
  await pagar(t, 9601, itemId);
  t.sim.paquetes.set('E9601', EN_CAMINO);
  await pagar(t, 9601, itemId, 'cancelled');
  await pagar(t, 9601, itemId, 'cancelled');
  assert.equal(stockDe(t, id), 2);
  assert.equal(movimientos(t, id), -1);
  const lista = (await t.pedir('/api/avisos')).cuerpo.ventas_ml;
  assert.deepEqual(lista.map((v: any) => [v.order_id, v.regreso]), [['9601', 'pendiente']]);
  // El botón de «ya la aparté» no la cierra ni mueve nada.
  assert.equal((await t.pedir(`/api/avisos/ml/9601/${itemId}`, {})).status, 409);
  assert.equal((await regresar(t, 9601, itemId)).status, 200);
  assert.equal((await regresar(t, 9601, itemId)).status, 409);
  assert.equal(stockDe(t, id), 3);
  assert.equal(movimientos(t, id), 0);
  const v = venta(t, 9601);
  assert.deepEqual([v.estado, v.regreso, v.regreso_por], ['cancelada', 'confirmado', DUENO]);
  assert.ok(v.regreso_en);
  assert.equal((t.db.prepare("select count(*) as n from conteo_ajustes where motivo = 'regreso_ml'").get() as any).n, 1);
  assert.equal((await t.pedir('/api/avisos')).cuerpo.ventas_ml.length, 0);
}));

test('#1262: antes de salir regresa sola; si ya la apartaron o Mercado Libre no lo dice claro, espera confirmación', () => conML(async (t) => {
  const { id, itemId } = await publicarPieza(t);
  await pagar(t, 9602, itemId);
  await pagar(t, 9602, itemId, 'cancelled');
  assert.deepEqual([stockDe(t, id), venta(t, 9602).regreso], [3, '']);
  const dudas: [number, unknown][] = [
    [9603, { status: 'ready_to_ship', substatus: 'dropped_off' }], [9604, { status: 'delivered' }], [9605, { status: 'cancelled' }],
    [9606, { status: 'not_delivered' }],
  ];
  for (const [n, paquete] of dudas) {
    await pagar(t, n, itemId);
    t.sim.paquetes.set(`E${n}`, paquete);
    await pagar(t, n, itemId, 'cancelled');
    assert.equal(venta(t, n).regreso, 'pendiente', JSON.stringify(paquete));
    await regresar(t, n, itemId);
    assert.equal(stockDe(t, id), 3);
  }
  // Apartada por alguien: puede estar en la caja o ya entregada a la paquetería.
  await pagar(t, 9607, itemId);
  assert.equal((await t.pedir(`/api/avisos/ml/9607/${itemId}`, {})).status, 200);
  await pagar(t, 9607, itemId, 'cancelled');
  assert.deepEqual([stockDe(t, id), venta(t, 9607).regreso], [2, 'pendiente']);
}));

test('#1262: devolución de una venta que sigue pagada: solo gerencia la registra, una vez, y la cancelación posterior no suma otra', () => conML(async (t) => {
  const { id, itemId } = await publicarPieza(t);
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('cajera@prueba.mx', 'Cajera', 'cajero', 1, '', '')`).run();
  await pagar(t, 9608, itemId);
  t.env.DEV_USUARIO = 'cajera@prueba.mx';
  assert.equal((await regresar(t, 9608, itemId)).status, 403);
  t.env.DEV_USUARIO = DUENO;
  assert.equal((await regresar(t, 9608, itemId)).status, 200);
  await pagar(t, 9608, itemId, 'cancelled');
  await pagar(t, 9608, itemId);
  assert.deepEqual([stockDe(t, id), venta(t, 9608).estado, venta(t, 9608).regreso], [3, 'cancelada', 'confirmado']);
}));

test('#1262: sin pieza en Soledad se pide a la tienda que la tiene; al llegar queda para ese envío y no se vuelve a ofrecer', () => conML(async (t) => {
  const { id, itemId } = await publicarPieza(t);
  t.db.prepare('update productos set stock = 0 where id = ?').run(id);
  t.db.prepare(`insert into existencia_tienda (producto_id, tienda, unidades, actualizado_en) values (?, 'salk', 1, '')`).run(id);
  await pagar(t, 9609, itemId);
  const fila = async () => (await t.pedir('/api/avisos')).cuerpo.ventas_ml[0];
  const antes = await fila();
  assert.deepEqual([antes.conflicto, antes.otras, antes.pedida], [true, [{ tienda: 'salk', nombre: 'Avenida Salk', unidades: 1 }], null]);
  const pedido = await t.pedir('/api/traspasos', { id: crypto.randomUUID(), producto_id: id, origen: 'salk', destino: 'soledad' });
  assert.equal(pedido.status, 201, JSON.stringify(pedido.cuerpo));
  assert.equal((await fila()).pedida.origen_nombre, 'Avenida Salk');
  assert.equal((await t.pedir(`/api/traspasos/${pedido.cuerpo.id}/mandar`, {})).status, 200);
  assert.equal((await t.pedir(`/api/traspasos/${pedido.cuerpo.id}/llego`, {})).status, 200);
  await t.esperar();
  assert.deepEqual([stockDe(t, id), venta(t, 9609).conflicto, venta(t, 9609).descontado], [0, 0, 1]);
  const despues = await fila();
  assert.deepEqual([despues.conflicto, despues.estado], [false, 'descontada']);
  assert.notEqual(estadoDe(t, id), 'activa');
}));
