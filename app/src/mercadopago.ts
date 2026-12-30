/**
 * Mercado Pago (Checkout Pro), Issue #1118: las llamadas que necesita el
 * pago con tarjeta en línea y la firma de sus notificaciones. Solo HTTP y
 * criptografía: nada de D1 ni de rutas (las usa en-linea.ts).
 *
 * Reglas que mandan en este archivo:
 * - Dinero en centavos MXN; a Mercado Pago se le manda en pesos y de regreso se redondea.
 * - Ninguna función lanza: sin secretos, sin red o con respuesta que no es 2xx
 *   devuelven `null` / `false`. El log lleva un texto fijo y el status, nunca el
 *   token, la firma secreta, el correo del cliente ni el cuerpo de la respuesta.
 * - Es otra aplicación de Mercado Pago que la de Mercado Libre: no comparte tokens ni OAuth.
 */

const API = 'https://api.mercadopago.com';
const TIEMPO_MS = 10_000;

export interface PagoMP { id: string; estado: string; referencia: string; monto: number; moneda: string }

/** Sin los tres secretos todo el pago en línea queda apagado (R18). */
export function mpActivo(env: Env): boolean {
  return !!(env.MP_ACCESS_TOKEN && env.MP_FIRMA_SECRETA && env.MP_RUTA_NOTIFICACIONES);
}

/** Una llamada a la API: la respuesta si fue 2xx (o 404 con `con404`); `null` si no (red, tiempo agotado o error de MP). */
async function llamar(env: Env, nombre: string, ruta: string,
  init: { metodo?: string; cuerpo?: unknown; llave?: string; con404?: boolean } = {}): Promise<Response | null> {
  if (!mpActivo(env)) return null;
  try {
    const r = await globalThis.fetch(API + ruta, {
      method: init.metodo ?? 'GET',
      headers: {
        authorization: `Bearer ${env.MP_ACCESS_TOKEN}`,
        ...(init.cuerpo === undefined ? {} : { 'content-type': 'application/json' }),
        ...(init.llave ? { 'x-idempotency-key': init.llave } : {}),
      },
      body: init.cuerpo === undefined ? undefined : JSON.stringify(init.cuerpo),
      signal: AbortSignal.timeout(TIEMPO_MS),
    });
    if (r.ok || (init.con404 && r.status === 404)) return r;
    console.error(`Mercado Pago: ${nombre} respondió ${r.status}`);
  } catch {
    console.error(`Mercado Pago: ${nombre} sin respuesta`);
  }
  return null;
}

/** Crea la preferencia de pago del pedido. Medios inmediatos y una sola exhibición. */
export async function crearPreferencia(env: Env, p: {
  pedidoId: string; folio: number; total: number; correo: string; vence: string; urlTicket: string; urlAviso: string;
}): Promise<{ id: string; url: string } | null> {
  const r = await llamar(env, 'crear preferencia', '/checkout/preferences', {
    metodo: 'POST',
    llave: p.pedidoId,
    cuerpo: {
      items: [{ title: `Pedido P-${p.folio} · El Dolarón`, quantity: 1, unit_price: p.total / 100, currency_id: 'MXN' }],
      external_reference: p.pedidoId,
      payer: { email: p.correo },
      back_urls: { success: p.urlTicket, failure: p.urlTicket, pending: p.urlTicket },
      auto_return: 'approved',
      notification_url: p.urlAviso,
      binary_mode: true,
      expires: true,
      expiration_date_to: p.vence,
      payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }, { id: 'bank_transfer' }], installments: 1 },
    },
  });
  if (!r) return null;
  try {
    const j = await r.json() as { id?: unknown; init_point?: unknown };
    if (j.id && typeof j.init_point === 'string' && j.init_point) return { id: String(j.id), url: j.init_point };
  } catch { /* cuerpo ilegible: igual que sin enlace */ }
  console.error('Mercado Pago: crear preferencia respondió sin enlace de pago');
  return null;
}

/** Solo códigos de Mercado Pago (letras, números y guion bajo): un texto libre podría traer un dato del cliente. */
const codigoMP = (v: unknown) => (typeof v === 'string' && /^[a-z0-9_]{1,60}$/i.test(v) ? v : '');
/**
 * Por qué no pasó un pago (`status_detail`), al log: la página de Mercado Pago solo dice «No pudimos procesar tu pago» y sin este código no hay cómo
 * saber qué corregir. Nunca el correo, la tarjeta, el monto ni el id.
 */
function anotarNoAprobado(p: Record<string, unknown> | null): void {
  if (!p || (p.status !== 'rejected' && p.status !== 'cancelled')) return;
  console.warn(JSON.stringify({
    mensaje: 'Mercado Pago: pago no aprobado', estado: p.status, motivo: codigoMP(p.status_detail), medio: codigoMP(p.payment_method_id), real: p.live_mode === true,
  }));
}

/**
 * El pago tal como lo ve Mercado Pago (del cuerpo de una notificación no se cree nada: R2). `'no_existe'` = 404, definitivo (lo que manda
 * el simulador del panel); `null` = no se pudo leer (red, tiempo, error de MP, cuerpo sin monto): quien llama pide que se reintente.
 */
export async function leerPago(env: Env, pagoId: string): Promise<PagoMP | null | 'no_existe'> {
  const r = await llamar(env, 'leer pago', `/v1/payments/${encodeURIComponent(pagoId)}`, { con404: true });
  if (!r) return null;
  if (r.status === 404) return 'no_existe';
  try {
    const j = await r.json() as Record<string, unknown>;
    anotarNoAprobado(j);
    // Sin monto numérico no hay pago que comparar: un NaN dejaría pasar `monto < total`.
    if (typeof j.transaction_amount === 'number' && Number.isFinite(j.transaction_amount)) {
      return {
        id: String(j.id ?? ''),
        estado: String(j.status ?? ''),
        referencia: String(j.external_reference ?? ''),
        monto: Math.round(j.transaction_amount * 100),
        moneda: String(j.currency_id ?? ''),
      };
    }
  } catch { /* cuerpo ilegible: igual que sin monto */ }
  console.error('Mercado Pago: leer pago respondió sin monto válido');
  return null;
}

/**
 * Los pagos aprobados de un pedido, para el barrido del cron (R3): `GET /v1/payments/search?external_reference=<pedido>` → los ids (solo
 * dígitos) con `status` `approved`; `null` = no se pudo leer. [SIN VERIFICAR] la forma `{ results: [{ id, status }] }` sale de la
 * documentación: se confirma en sandbox. Sin paginar: un pedido tiene uno o dos pagos, no decenas.
 */
export async function pagosAprobados(env: Env, pedidoId: string): Promise<string[] | null> {
  const r = await llamar(env, 'buscar pagos', `/v1/payments/search?external_reference=${encodeURIComponent(pedidoId)}`);
  if (!r) return null;
  try {
    const j = await r.json() as { results?: unknown };
    if (Array.isArray(j.results)) j.results.forEach(anotarNoAprobado);
    if (Array.isArray(j.results)) return j.results
      .filter((p: { id?: unknown; status?: unknown } | null) => p?.status === 'approved')
      .map((p: { id?: unknown }) => String(p.id ?? ''))
      .filter((id) => /^\d{1,20}$/.test(id));
  } catch { /* cuerpo ilegible: igual que sin resultados */ }
  console.error('Mercado Pago: buscar pagos respondió sin resultados');
  return null;
}

/** Reembolsa `importe` centavos del pago. La misma `llave` no reembolsa dos veces. */
export async function reembolsar(env: Env, pagoId: string, importe: number, llave: string): Promise<boolean> {
  const r = await llamar(env, 'reembolsar', `/v1/payments/${encodeURIComponent(pagoId)}/refunds`, {
    metodo: 'POST', llave, cuerpo: { amount: importe / 100 },
  });
  return r !== null;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Comparación en tiempo constante de dos cadenas hexadecimales. */
function iguales(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Qué parte de la firma de un aviso falló. Es lo único que se escribe en el log (#1118). */
export type CausaFirma = 'falta_x_signature' | 'falta_x_request_id' | 'falta_id' | 'no_coincide';

/**
 * `x-signature: ts=<ts>,v1=<hex>`: HMAC-SHA256 de `id:<dataId>;request-id:<x-request-id>;ts:<ts>;` con la firma secreta. `null` si la firma
 * es buena. `falta_id` solo explica una firma que ya no coincidió: sin id no se rechaza nada que antes pasara.
 */
export async function causaFirma(env: Env, request: Request, dataId: string): Promise<CausaFirma | null> {
  const secreto = env.MP_FIRMA_SECRETA;
  const idPeticion = request.headers.get('x-request-id');
  const cabecera = request.headers.get('x-signature');
  // Primero la firma: sin ella el aviso ni parece de Mercado Pago, así que `falta_x_request_id` siempre quiere decir «firmado, pero sin ese id».
  if (!cabecera) return 'falta_x_signature';
  if (!idPeticion) return 'falta_x_request_id';
  const mala: CausaFirma = dataId ? 'no_coincide' : 'falta_id';
  if (!secreto) return mala;
  let ts = '', v1 = '';
  for (const parte of cabecera.split(',')) {
    const i = parte.indexOf('=');
    const clave = parte.slice(0, i).trim(), valor = parte.slice(i + 1).trim();
    if (i > 0 && clave === 'ts') ts = valor;
    else if (i > 0 && clave === 'v1') v1 = valor.toLowerCase();
  }
  if (!/^\d+$/.test(ts) || !v1) return mala;
  try {
    const llave = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = await crypto.subtle.sign('HMAC', llave, new TextEncoder().encode(`id:${dataId};request-id:${idPeticion};ts:${ts};`));
    return iguales(hex(mac), v1) ? null : mala;
  } catch { return mala; }
}
