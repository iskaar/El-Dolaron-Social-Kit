/**
 * Mercado Pago (Checkout Pro #1118 y el cobro con tarjeta dentro del sitio, #1318): las llamadas que necesita el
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
/** Cobrar tarda más (antifraude, banco): con 10 s se cortaría un cobro que sí va a pasar. */
const TIEMPO_COBRO_MS = 25_000;

export interface PagoMP { id: string; estado: string; referencia: string; monto: number; moneda: string; detalle: string }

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
        detalle: codigoMP(j.status_detail),
      };
    }
  } catch { /* cuerpo ilegible: igual que sin monto */ }
  console.error('Mercado Pago: leer pago respondió sin monto válido');
  return null;
}

/**
 * Todos los pagos de un pedido: `GET /v1/payments/search?external_reference=<pedido>` (ids solo de dígitos), con el `metadata.intento` que puso
 * `crearPago`; `null` = no se pudo leer. [SIN VERIFICAR] la forma `{ results: [{ id, status, metadata }] }` sale de la documentación: se
 * confirma en sandbox. Sin paginar: `en-linea.ts` topa en 6 los intentos de un pedido.
 */
export async function pagosDe(env: Env, pedidoId: string): Promise<{ id: string; estado: string; intento: string }[] | null> {
  const r = await llamar(env, 'buscar pagos', `/v1/payments/search?external_reference=${encodeURIComponent(pedidoId)}`);
  if (!r) return null;
  try {
    const j = await r.json() as { results?: unknown };
    if (Array.isArray(j.results)) j.results.forEach(anotarNoAprobado);
    if (Array.isArray(j.results)) return j.results
      .map((p: { id?: unknown; status?: unknown; metadata?: { intento?: unknown } } | null) =>
        ({ id: String(p?.id ?? ''), estado: String(p?.status ?? ''), intento: String(p?.metadata?.intento ?? '') }))
      .filter((p) => /^\d{1,20}$/.test(p.id));
  } catch { /* cuerpo ilegible: igual que sin resultados */ }
  console.error('Mercado Pago: buscar pagos respondió sin resultados');
  return null;
}

/** Los pagos aprobados de un pedido, para el barrido del cron (R3); `null` = no se pudo leer. */
export async function pagosAprobados(env: Env, pedidoId: string): Promise<string[] | null> {
  return (await pagosDe(env, pedidoId))?.filter((p) => p.estado === 'approved').map((p) => p.id) ?? null;
}

export interface PagoNuevo { id: string; estado: string; detalle: string; reto: { url: string; creq: string } | null }

/**
 * Cobra con el token de la tarjeta (#1318, `POST /v1/payments`). La llave de idempotencia es `intento`: repetir con el mismo token no cobra dos
 * veces. `binary_mode: false` lo exige 3DS; el «todo o nada» lo hace quien llama (cierra lo que queda en revisión). Devuelve el pago;
 * `'sin_cobro'` = Mercado Pago no nos deja cobrar (seguro no se cobró); `null` = no se sabe (red, tiempo, 5xx). El log lleva solo el status y
 * los códigos numéricos de `cause`: nunca el cuerpo, el token, el correo ni el id.
 */
export async function crearPago(env: Env, p: {
  pedidoId: string; folio: number; total: number; correo: string; token: string; medio: string; emisor: string; dispositivo: string;
  intento: string; urlAviso: string;
}): Promise<PagoNuevo | 'sin_cobro' | null> {
  if (!mpActivo(env)) return 'sin_cobro';
  try {
    const r = await globalThis.fetch(`${API}/v1/payments`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MP_ACCESS_TOKEN}`, 'content-type': 'application/json', 'x-idempotency-key': p.intento,
        ...(p.dispositivo ? { 'X-meli-session-id': p.dispositivo } : {}),
      },
      body: JSON.stringify({
        transaction_amount: p.total / 100, token: p.token, installments: 1, payment_method_id: p.medio,
        ...(p.emisor ? { issuer_id: p.emisor } : {}),
        description: `Pedido P-${p.folio} · El Dolarón`, external_reference: p.pedidoId, payer: { email: p.correo },
        notification_url: p.urlAviso, capture: true, binary_mode: false, three_d_secure_mode: 'optional', metadata: { intento: p.intento },
      }),
      signal: AbortSignal.timeout(TIEMPO_COBRO_MS),
    });
    if (r.ok) {
      const j = await r.json() as Record<string, any>;
      if (j.id && typeof j.status === 'string') {
        anotarNoAprobado(j);
        const url = j.three_ds_info?.external_resource_url, creq = j.three_ds_info?.creq;
        return { id: String(j.id), estado: j.status, detalle: codigoMP(j.status_detail),
          reto: typeof url === 'string' && url.startsWith('https://') && typeof creq === 'string' && creq ? { url, creq } : null };
      }
      console.error(`Mercado Pago: crear pago respondió ${r.status} sin pago`);
      return null;
    }
    const causas = ((await r.json().catch(() => null)) as { cause?: unknown } | null)?.cause;
    const codigos = Array.isArray(causas) ? causas.map((c) => Number(c?.code)).filter(Number.isFinite) : [];
    console.error(`Mercado Pago: crear pago respondió ${r.status} ${codigos.join(',')}`.trim());
    if (r.status === 400 || r.status === 422) return { id: '', estado: 'rejected', detalle: '', reto: null };
    return r.status >= 400 && r.status < 500 && ![408, 409, 423, 425].includes(r.status) ? 'sin_cobro' : null;
  } catch {
    console.error('Mercado Pago: crear pago sin respuesta');
    return null;
  }
}

/** Cancela un pago que aún no se cobra (un reto a medias, uno en revisión) y dice cómo quedó; `null` = no se sabe. */
export async function cerrarPago(env: Env, pagoId: string): Promise<string | null> {
  if (await llamar(env, 'cerrar pago', `/v1/payments/${encodeURIComponent(pagoId)}`, { metodo: 'PUT', cuerpo: { status: 'cancelled' } }))
    return 'cancelled';
  // No se dejó: pudo cobrarse o cancelarse mientras tanto.
  const pago = await leerPago(env, pagoId);
  return pago && pago !== 'no_existe' ? pago.estado : null;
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

/** `x-signature: ts=<ts>,v1=<hex>`: HMAC-SHA256 de `id:<dataId>;request-id:<x-request-id>;ts:<ts>;` con la firma secreta. */
export async function firmaValida(env: Env, request: Request, dataId: string): Promise<boolean> {
  const secreto = env.MP_FIRMA_SECRETA;
  const idPeticion = request.headers.get('x-request-id');
  const cabecera = request.headers.get('x-signature');
  if (!secreto || !idPeticion || !cabecera) return false;
  let ts = '', v1 = '';
  for (const parte of cabecera.split(',')) {
    const i = parte.indexOf('=');
    const clave = parte.slice(0, i).trim(), valor = parte.slice(i + 1).trim();
    if (i > 0 && clave === 'ts') ts = valor;
    else if (i > 0 && clave === 'v1') v1 = valor.toLowerCase();
  }
  if (!/^\d+$/.test(ts) || !v1) return false;
  try {
    const llave = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = await crypto.subtle.sign('HMAC', llave, new TextEncoder().encode(`id:${dataId};request-id:${idPeticion};ts:${ts};`));
    return iguales(hex(mac), v1);
  } catch { return false; }
}
