/**
 * Terminal Mercado Pago Point (Issue #1179), Orders API: las tres llamadas que necesita el cobro desde la caja (crear, leer y cancelar la
 * orden que la terminal muestra). Solo HTTP: nada de D1 ni de rutas (las usa point-rutas.ts). Sin webhook: la caja pregunta y el servidor lee la orden.
 *
 * Reglas que mandan en este archivo (las de mercadopago.ts):
 * - Dinero en centavos MXN; a Mercado Pago se le manda en pesos con 2 decimales (texto) y de regreso se redondea.
 * - Ninguna función lanza: sin secretos, sin red o con respuesta que no es 2xx devuelven `null` / `false`. El log lleva un texto fijo y el
 *   status, nunca el token, el id de la terminal ni el cuerpo de la respuesta.
 * - Secreto aparte de MP_ACCESS_TOKEN: la cuenta dueña de la Point puede ser otra.
 */

const API = 'https://api.mercadopago.com';
const TIEMPO_MS = 10_000;

export type EstadoPoint = 'creado' | 'en_terminal' | 'aprobado' | 'rechazado' | 'vencido' | 'cancelado';
/** `monto` en centavos; null si Mercado Pago no lo dijo. */
export interface OrdenPoint { id: string; estado: EstadoPoint; pagoId: string; monto: number | null }

// created → creado; at_terminal y action_required (la terminal pide algo al cliente) → en_terminal; processed = aprobado.
const ESTADOS: Record<string, EstadoPoint> = {
  created: 'creado', at_terminal: 'en_terminal', action_required: 'en_terminal',
  processed: 'aprobado', failed: 'rechazado', expired: 'vencido', canceled: 'cancelado',
};

/** `POINT_TERMINALES`: JSON `{ "<caja>": "<terminal_id>" }`. Ilegible o sin ninguna = vacío (apagado). */
function terminales(env: Env): Record<string, string> {
  try {
    const t = JSON.parse(env.POINT_TERMINALES ?? '{}') as unknown;
    return t && typeof t === 'object' && !Array.isArray(t) ? t as Record<string, string> : {};
  } catch { return {}; }
}

/** La terminal de esa caja, o null: sin token, sin terminales o sin la caja = el cobro con terminal no existe para ella. */
export function terminalDe(env: Env, caja: string): string | null {
  const id = env.POINT_ACCESS_TOKEN ? terminales(env)[caja] : undefined;
  return typeof id === 'string' && id ? id : null;
}

/** Una llamada a la API: status y cuerpo; `null` si no hubo respuesta (sin secreto, red o tiempo agotado). */
async function llamar(env: Env, nombre: string, ruta: string,
  init: { metodo?: string; cuerpo?: unknown; llave?: string; cabeceras?: Record<string, string> } = {}): Promise<{ status: number; cuerpo: Record<string, unknown> } | null> {
  if (!env.POINT_ACCESS_TOKEN) return null;
  try {
    const r = await globalThis.fetch(API + ruta, {
      method: init.metodo ?? 'GET',
      headers: {
        authorization: `Bearer ${env.POINT_ACCESS_TOKEN}`,
        ...(init.cuerpo === undefined ? {} : { 'content-type': 'application/json' }),
        ...(init.llave ? { 'x-idempotency-key': init.llave } : {}),
        ...init.cabeceras,
      },
      body: init.cuerpo === undefined ? undefined : JSON.stringify(init.cuerpo),
      signal: AbortSignal.timeout(TIEMPO_MS),
    });
    if (!r.ok) console.error(`Point: ${nombre} respondió ${r.status}`);
    return { status: r.status, cuerpo: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  } catch {
    console.error(`Point: ${nombre} sin respuesta`);
    return null;
  }
}

function ordenDe(j: Record<string, unknown>): OrdenPoint | null {
  const estado = ESTADOS[String(j.status ?? '')];
  if (!j.id || !estado) return null;
  const pago = (j.transactions as { payments?: { id?: unknown; amount?: unknown }[] } | undefined)?.payments?.[0];
  const bruto = j.total_amount ?? pago?.amount;
  const pesos = bruto === undefined || bruto === null ? NaN : Number(bruto);
  return { id: String(j.id), estado, pagoId: String(pago?.id ?? ''), monto: Number.isFinite(pesos) ? Math.round(pesos * 100) : null };
}

/**
 * Crea la orden en la terminal. La misma `llave` (folio-intento) no crea dos órdenes: un reintento tras un tiempo agotado devuelve la que ya existe.
 * `{ orden }` = creada; `{ definitivo: true }` = Mercado Pago la rechazó (4xx: no reintentar igual); `{ definitivo: false }` = sin respuesta o 5xx (puede existir).
 */
export async function crearOrden(env: Env, p: { llave: string; monto: number; terminalId: string }): Promise<{ orden: OrdenPoint } | { definitivo: boolean }> {
  const r = await llamar(env, 'crear orden', '/v1/orders', {
    metodo: 'POST', llave: p.llave,
    cuerpo: {
      type: 'point',
      external_reference: p.llave,
      transactions: { payments: [{ amount: (p.monto / 100).toFixed(2) }] },
      config: { point: { terminal_id: p.terminalId, print_on_terminal: 'seller_ticket' } },
      expiration_time: 'PT3M',
    },
  });
  if (!r || r.status >= 500) return { definitivo: false };
  const orden = r.status < 300 ? ordenDe(r.cuerpo) : null;
  return orden ? { orden } : { definitivo: true };
}

/** La orden tal como la ve Mercado Pago; `null` si no se pudo leer (red, error de MP o un estado que no conocemos). */
export async function leerOrden(env: Env, id: string): Promise<OrdenPoint | null> {
  const r = await llamar(env, 'leer orden', `/v1/orders/${encodeURIComponent(id)}`);
  return r && r.status < 300 ? ordenDe(r.cuerpo) : null;
}

/** Pide cancelar la orden (en la terminal, Mercado Pago confirma después: 202). `true` = Mercado Pago aceptó la petición; no que ya esté cancelada. */
export async function cancelarOrden(env: Env, id: string, enTerminal: boolean): Promise<boolean> {
  const r = await llamar(env, 'cancelar orden', `/v1/orders/${encodeURIComponent(id)}/cancel`, {
    metodo: 'POST', llave: `cancelar-${id}`, cuerpo: {}, cabeceras: enTerminal ? { 'x-allow-cancelable-status': 'at_terminal' } : {},
  });
  return !!r && r.status < 300;
}
