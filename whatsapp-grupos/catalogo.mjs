// Lectura del catálogo PÚBLICO de la tienda (GET /api/catalogo, app/src/catalogo.ts). Solo lectura y sin credenciales:
// el bot no toca D1 ni rutas de empleados. El catálogo ya filtra lo vendible y nunca dice cuántas piezas hay.
const CODIGO = /^ED-\d{4,9}$/;
const NOMBRE_A_TIENDA = { 'Soledad': 'soledad', 'Coronel Romero': 'romero', 'Avenida Salk': 'salk' }; // TIENDAS de app/src/cuentas.ts
const MAX_PAGINAS = 60; // 24 por página: hasta 1,440 piezas por lectura
const MAX_FOTO = 8 * 1024 * 1024;
const AGENTE = { 'user-agent': 'el-dolaron-grupos/1' };

/**
 * Interruptor del bot en /cm (#1159): solo un `true` explícito enciende. Campo ausente (app sin desplegar), `false`,
 * texto, número o una respuesta rara = apagado. El bot falla cerrado.
 */
export const interruptorEncendido = (cuerpo) => cuerpo?.bot_grupos_activo === true;

/** Pieza del catálogo → lo que usa el bot, o null si algo no cuadra (no se publica lo que no se entiende). */
export function normalizarPieza(p, origenCatalogo) {
  if (!p || typeof p.codigo !== 'string' || !CODIGO.test(p.codigo)) return null;
  if (typeof p.nombre !== 'string' || !p.nombre.trim()) return null;
  if (!Number.isSafeInteger(p.precio) || p.precio <= 0) return null;
  let foto;
  try { foto = new URL(p.foto); } catch { return null; }
  if (foto.origin !== origenCatalogo) return null; // la foto solo se baja del mismo host del catálogo
  const tiendas = (Array.isArray(p.tiendas) ? p.tiendas : []).map((n) => NOMBRE_A_TIENDA[n]).filter(Boolean);
  if (!tiendas.length) return null;
  return {
    codigo: p.codigo, nombre: p.nombre, talla: typeof p.talla === 'string' ? p.talla : null, precio: p.precio,
    precio_lista: Number.isSafeInteger(p.precio_lista) ? p.precio_lista : 0, foto: foto.href,
    llegado_en: typeof p.llegado_en === 'string' ? p.llegado_en : '', tiendas,
  };
}

/** Las piezas llegadas en los últimos `dias` días (de la más nueva a la más vieja) y si /cm tiene encendido el bot (en TODAS las páginas leídas). */
export async function piezasNuevas({ catalogo, dias, fetch = globalThis.fetch }) {
  const base = new URL(catalogo);
  const piezas = [];
  let activo = true, despues = null;
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const url = new URL(base);
    url.searchParams.set('dias', String(dias));
    if (despues) url.searchParams.set('despues', despues);
    const r = await fetch(url, { headers: AGENTE, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`El catálogo respondió ${r.status}.`);
    const cuerpo = await r.json();
    if (!Array.isArray(cuerpo?.piezas)) throw new Error('El catálogo respondió algo inesperado.');
    activo = activo && interruptorEncendido(cuerpo);
    for (const p of cuerpo.piezas) { const n = normalizarPieza(p, base.origin); if (n) piezas.push(n); }
    if (!cuerpo.hay_mas || typeof cuerpo.siguiente !== 'string') break;
    despues = cuerpo.siguiente;
  }
  return { piezas, activo };
}

/** La pieza tal como está AHORA (`pieza` null si ya no está a la venta) y el interruptor de /cm: se consulta justo antes de publicar. */
export async function piezaVigente({ catalogo, codigo, fetch = globalThis.fetch }) {
  const url = new URL(catalogo);
  url.searchParams.set('codigo', codigo);
  const r = await fetch(url, { headers: AGENTE, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`El catálogo respondió ${r.status}.`);
  const cuerpo = await r.json();
  return { pieza: normalizarPieza(cuerpo?.piezas?.[0], url.origin), activo: interruptorEncendido(cuerpo) };
}

export async function bajarFoto(url, fetch = globalThis.fetch) {
  const r = await fetch(url, { headers: AGENTE, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`La foto respondió ${r.status}.`);
  if (!/^image\/(jpeg|png|webp)\b/.test(r.headers.get('content-type') ?? '')) throw new Error('La foto no es una imagen.');
  const datos = Buffer.from(await r.arrayBuffer());
  if (!datos.length || datos.length > MAX_FOTO) throw new Error('La foto está vacía o pesa demasiado.');
  return datos;
}
