import { saldo, progresoDePromo, codigoAleatorio, hashCodigo, basesListas, promocionAbierta, clientePorCodigo, socioDePrueba, consumirPrueba } from './dolarones.ts';
import { reclamarVale } from './vales.ts';
import { programaActivo, revisarCodigo, resumenReferidos, sentenciasDeAlta, D_ALTA } from './referidos.ts';
import { apartarPortal, apartadosDeSocio, cancelarDeSocio, telefonoDe } from './pedidos.ts';
import { reportarPago, subirFoto } from './pagos-reportados.ts';
import { mpActivo } from './mercadopago.ts';
import { compraEnSitio } from './en-linea.ts';
import { TIENDAS } from './cuentas.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIA = 86_400_000;
// Bases 2026-10-v3: cada premio de apertura vence 24 h después de otorgarse.
const VIGENCIA_PREMIO = DIA;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

type Identidad = { uid: string; telefono: string };
type Cliente = { id: string; numero: number; nombre: string; telefono: string; bases_version: string };

// Sólo el motivo (nunca token ni teléfono): para saber por qué alguien ve «Sesión inválida».
const rechazo = (motivo: string) => { console.warn(`portal: sesión rechazada (${motivo})`); return null; };

// accounts:lookup valida el ID token contra Firebase y devuelve el registro
// vigente; validSince permite rechazar una sesión revocada en cada petición.
export async function identidad(request: Request, env: Env): Promise<Identidad | null> {
  const authorization = request.headers.get('authorization') ?? '';
  const match = /^Bearer ([A-Za-z0-9._-]{1,8192})$/.exec(authorization);
  if (!match || !env.FIREBASE_PROJECT_ID || !env.FIREBASE_WEB_API_KEY) return rechazo(match ? 'sin config' : 'sin token');
  const token = match[1];
  let claims: Record<string, unknown>;
  try {
    const partes = token.split('.');
    if (partes.length !== 3) return null;
    const header = JSON.parse(atob(partes[0].replace(/-/g, '+').replace(/_/g, '/'))) as { alg?: string };
    claims = JSON.parse(atob(partes[1].replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
    const now = Math.floor(Date.now() / 1000);
    const motivo = header.alg !== 'RS256' ? 'alg' : claims.aud !== env.FIREBASE_PROJECT_ID ? 'aud' :
      claims.iss !== `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}` ? 'iss' :
      typeof claims.sub !== 'string' || !claims.sub ? 'sub' :
      typeof claims.exp !== 'number' || claims.exp <= now ? `exp ${Number(claims.exp) - now}s` :
      typeof claims.iat !== 'number' || claims.iat > now ? `iat ${Number(claims.iat) - now}s` :
      typeof claims.auth_time !== 'number' || claims.auth_time > now ? `auth_time ${Number(claims.auth_time) - now}s` :
      (claims.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider !== 'phone' ? 'proveedor' : '';
    if (motivo) return rechazo(motivo);
  } catch { return rechazo('token ilegible'); }
  let response: Response;
  try {
    response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_WEB_API_KEY)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken: token }),
    });
  } catch { return rechazo('lookup sin red'); }
  if (!response.ok) return rechazo(`lookup ${response.status}`);
  const data = await response.json() as { users?: { localId?: string; phoneNumber?: string; validSince?: string; disabled?: boolean }[] };
  const user = data.users?.[0];
  // Google sólo manda validSince si la sesión se revocó alguna vez; sin él no hay revocación.
  const revocada = user?.validSince === undefined ? 0 : Number(user.validSince);
  const motivo = !user ? 'sin usuario' : user.disabled ? 'deshabilitado' : user.localId !== claims.sub ? 'uid' :
    !/^\+52\d{10}$/.test(user.phoneNumber ?? '') ? 'no +52' : user.phoneNumber !== claims.phone_number ? 'telefono' :
    !Number.isFinite(revocada) ? 'validSince ilegible' : revocada > Number(claims.auth_time) ? `revocada ${revocada - Number(claims.auth_time)}s` : '';
  if (motivo) return rechazo(motivo);
  return { uid: user!.localId!, telefono: user!.phoneNumber!.slice(3) };
}

async function cliente(env: Env, uid: string): Promise<Cliente | null> {
  return env.DB.prepare('select id, numero, nombre, telefono, bases_version from clientes where auth_uid = ?')
    .bind(uid).first<Cliente>();
}

/** #807 (decisión de Isaac, 15/11/2026): quien entra por SMS con el teléfono de un alta de tienda sin acceso recibe esa misma membresía. */
async function socioDe(env: Env, auth: Identidad): Promise<Cliente | null> {
  const socio = await cliente(env, auth.uid);
  if (socio) return socio;
  const { meta } = await env.DB.prepare(`update clientes set auth_uid = ? where telefono = ? and auth_uid is null
    and not exists (select 1 from clientes where auth_uid = ?)`).bind(auth.uid, auth.telefono, auth.uid).run();
  return meta.changes ? cliente(env, auth.uid) : null;
}

async function premio(env: Env, canal: 'online' | 'tienda', clienteId: string, ahora: Date, orden?: number): Promise<void> {
  const lote = crypto.randomUUID();
  const iso = ahora.toISOString();
  const vence = new Date(ahora.getTime() + VIGENCIA_PREMIO).toISOString();
  await env.DB.batch([
    env.DB.prepare(`update premios_apertura set cliente_id = ?, lote_id = ? where rowid = (
      select rowid from premios_apertura where canal = ? and cliente_id is null
      and (canal = 'online' or orden > 1 or ? = 1)
      and (? is null or orden = ?) order by orden limit 1
    ) and not exists (select 1 from premios_apertura where cliente_id = ?)`)
      .bind(clienteId, lote, canal, orden ?? null, orden ?? null, orden ?? null, clienteId),
    env.DB.prepare(`insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
      select lote_id, cliente_id, 'regalo', null, importe, importe, ?, ?, ? from premios_apertura where lote_id = ?`)
      .bind(iso, vence, iso, lote),
    env.DB.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
      select cliente_id, id, null, 'regalo', importe, 'portal', ? from dolarones_lotes where id = ?`).bind(iso, lote),
  ]);
}

async function premioActual(env: Env, clienteId: string) {
  return env.DB.prepare(`select p.canal, p.orden, p.importe, p.lote_id, l.restante, l.vence_en,
    exists(select 1 from dolarones_movimientos m where m.lote_id = p.lote_id and m.tipo = 'canje') as usado
    from premios_apertura p join dolarones_lotes l on l.id = p.lote_id where p.cliente_id = ?`)
    .bind(clienteId).first<{ canal: string; orden: number; importe: number; lote_id: string; restante: number; vence_en: string; usado: number }>();
}

async function hayRegalosLegados(env: Env): Promise<boolean> {
  return !!await env.DB.prepare(`select 1 from dolarones_lotes l where l.origen = 'regalo'
    and not exists (select 1 from premios_apertura p where p.lote_id = l.id)
    and not exists (select 1 from dolarones_movimientos m where m.lote_id = l.id and m.tipo = 'reemplazo') limit 1`).first();
}

// Registros por red de origen (#748): el portal manda el utm_source con que llegó la persona. Lista cerrada: solo se guarda evento y red.
const REDES: Record<string, string> = { meta: 'meta', facebook: 'meta', instagram: 'meta', fb: 'meta', ig: 'meta', tiktok: 'tiktok', whatsapp: 'whatsapp' };
export function redDeOrigen(v: unknown): string {
  const limpio = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!limpio) return 'directo';
  return Object.hasOwn(REDES, limpio) ? REDES[limpio] : 'otro';
}

export async function registro(request: Request, env: Env, auth: Identidad): Promise<Response> {
  const ahora = new Date();
  if (!promocionAbierta(env)) return json({ error: 'Registro no disponible.' }, 503);
  if (await hayRegalosLegados(env))
    return json({ error: 'Hay premios anteriores pendientes de conciliación; registro cerrado.' }, 409);
  const body = await request.json().then((c) => c ?? {}, () => ({})) as Record<string, unknown>;
  const nombre = String(body.nombre ?? '').replace(/\s+/g, ' ').trim();
  if (nombre.length < 2 || nombre.length > 80 ||
    body.bases_version !== env.BASES_APROBADAS_VERSION || body.acepta_bases !== true || body.declara_mayor_edad !== true)
    return json({ error: 'Nombre, declaración de mayoría de edad y aceptación vigente requeridos.' }, 400);
  let socio = await socioDe(env, auth);
  // Referido (#489, #1145) o código de familia y amigos (#631): solo cuenta una membresía nueva. Quien ya existe ignora el código (reintento idempotente).
  let alta: { referenteId: string | null } | null = null;
  let nuevo = false;
  if (!socio && body.referido_codigo) {
    const revision = await revisarCodigo(env, body.referido_codigo, auth, ahora);
    if (!revision.ok) return json({ error: revision.error }, revision.status);
    alta = { referenteId: revision.referenteId };
  }
  if (socio) {
    try {
      await env.DB.prepare(`update clientes set telefono = ?, bases_version = ?,
        bases_aceptadas_en = case when bases_version = ? then bases_aceptadas_en else ? end
        where id = ? and auth_uid = ?`)
        .bind(auth.telefono, env.BASES_APROBADAS_VERSION, env.BASES_APROBADAS_VERSION,
          ahora.toISOString(), socio.id, auth.uid).run();
    } catch (error) {
      if (String(error).includes('clientes.telefono')) return json({ error: 'El teléfono requiere revisión presencial.' }, 409);
      throw error;
    }
  } else {
    const id = crypto.randomUUID();
    try {
      // Con código, socio + referido + 50 D van juntos: si el tope se llenó entre tanto, no queda nada a medias.
      await env.DB.batch([env.DB.prepare(`insert into clientes
        (id, numero, nombre, telefono, bases_version, bases_aceptadas_en, registrado_por, creado_en, auth_uid)
        select ?, coalesce(max(numero), 0) + 1, ?, ?, ?, ?, 'portal', ?, ? from clientes`)
        .bind(id, nombre, auth.telefono,
          env.BASES_APROBADAS_VERSION, ahora.toISOString(), ahora.toISOString(), auth.uid),
        ...(alta ? sentenciasDeAlta(env, { nuevoId: id, referenteId: alta.referenteId, ahora }) : [])]);
      nuevo = true;
    } catch (error) {
      socio = await cliente(env, auth.uid);
      if (!socio) {
        if (String(error).includes('clientes.telefono')) return json({ error: 'El teléfono requiere revisión presencial.' }, 409);
        if (/tope de referidos|tope del piloto/.test(String(error)))
          return json({ error: 'Ese código ya llegó a su límite de referidos. Quítalo para registrarte sin él.' }, 409);
        throw error;
      }
      alta = null;
    }
  }
  // #748: una membresía nueva cuenta una vez; un reintento o quien ya era socio, no. Medir nunca rompe el registro.
  if (nuevo) try { env.EVENTOS?.writeDataPoint({ blobs: ['registro_portal', redDeOrigen(body.origen)], indexes: ['registro_portal'] }); } catch { /* sin medición */ }
  socio = (await cliente(env, auth.uid))!;
  // #611: sin PREMIOS_APERTURA=si no se otorgan premios nuevos (los ya otorgados se respetan).
  if (env.PREMIOS_APERTURA === 'si' && !await premioActual(env, socio.id)) await premio(env, 'online', socio.id, ahora);
  return json({ id: socio.id, numero: socio.numero, nombre: socio.nombre,
    ...(await saldo(env, socio.id, new Date().toISOString())), premio: await premioActual(env, socio.id),
    referido_otorgado: alta ? D_ALTA : 0 }, 200);
}

export async function llegada(request: Request, env: Env, autor: string): Promise<Response> {
  if (!promocionAbierta(env)) return json({ error: 'Promoción no disponible.' }, 503);
  // #839: la llegada se acredita con el código DC- que el cliente genera en su cuenta (el mismo que identifica y paga);
  // un número tecleado ya no basta. La lectura no consume el código, pero su `maximo` quedó fijo al generarlo: lo recién acreditado se gasta con un código nuevo.
  // #844: justo después de un alta en la caja, la prueba DA- que devolvió el alta lo reemplaza, solo para ese socio y solo desde esa sesión.
  const body = await request.json().then((c) => c ?? {}, () => ({})) as { codigo?: unknown; prueba?: unknown };
  if (body.prueba !== undefined && body.prueba !== '') {
    const socio = await socioDePrueba(env, body.prueba, autor);
    if (socio === undefined) return json({ error: 'Prueba de alta inválida. Pide al cliente su código en su celular.' }, 400);
    if (!socio) return json({ error: 'La prueba del alta venció o no es de esta sesión. Pide al cliente su código en su celular.' }, 403);
    // Ya usada por esta misma sesión (la respuesta se perdió): solo repite lo ya acreditado, sin acreditar nada.
    if (socio.usada) return json({ premio: await premioActual(env, socio.id) ?? null });
    const respuesta = await acreditarLlegada(env, socio.id, autor);
    if (respuesta.status === 200) await consumirPrueba(env, body.prueba, autor);
    return respuesta;
  }
  const dueno = await clientePorCodigo(env, body.codigo);
  if (dueno === undefined) return json({ error: 'Pide al cliente su código en su celular.' }, 400);
  if (!dueno) return json({ error: 'Código vencido o usado. Pide al cliente que genere otro.' }, 403);
  return acreditarLlegada(env, dueno.id, autor);
}

async function acreditarLlegada(env: Env, id: string, autor: string): Promise<Response> {
  // #611: promoción de apertura apagada; no otorga ni registra primera llegada.
  if (env.PREMIOS_APERTURA !== 'si') return json({ premio: await premioActual(env, id) ?? null });
  if (await hayRegalosLegados(env)) return json({ error: 'Resolver premios anteriores antes de abrir la promoción.' }, 409);
  const ahora = new Date();
  await env.DB.prepare(`insert or ignore into primera_llegada (singleton, cliente_id, acreditado_por, acreditado_en)
    values (1, ?, ?, ?)`).bind(id, autor, ahora.toISOString()).run();
  const primero = await env.DB.prepare('select cliente_id from primera_llegada where singleton = 1').first<{ cliente_id: string }>();
  const actual = await premioActual(env, id);
  if (primero?.cliente_id === id) {
    if (actual?.canal === 'tienda' && actual.orden === 1) return json({ premio: actual });
    if (actual && (actual.canal !== 'online' || actual.restante !== actual.importe || actual.usado || actual.vence_en <= ahora.toISOString()))
      return json({ error: 'Reemplazo pendiente de resolución; premio parcialmente usado o vencido.' }, 409);
    if (actual) {
      const nuevo = crypto.randomUUID();
      const iso = ahora.toISOString();
      await env.DB.batch([
        env.DB.prepare(`update dolarones_lotes set restante = case when restante = importe and vence_en > ?
          and not exists (select 1 from dolarones_movimientos where lote_id = ? and tipo = 'canje')
          then 0 else -1 end where id = ?`).bind(iso, actual.lote_id, actual.lote_id),
        env.DB.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, tipo, importe, autor, creado_en)
          values (?, ?, 'reemplazo', ?, ?, ?)`).bind(id, actual.lote_id, -actual.importe, autor, iso),
        env.DB.prepare('update premios_apertura set cliente_id = null, lote_id = null where lote_id = ?')
          .bind(actual.lote_id),
        env.DB.prepare(`update premios_apertura set cliente_id = ?, lote_id = ? where canal = 'tienda' and orden = 1 and cliente_id is null`)
          .bind(id, nuevo),
        env.DB.prepare(`insert into dolarones_lotes (id, cliente_id, origen, importe, restante, disponible_desde, vence_en, creado_en)
          select lote_id, cliente_id, 'regalo', importe, importe, ?, ?, ? from premios_apertura where lote_id = ?`)
          .bind(iso, new Date(ahora.getTime() + VIGENCIA_PREMIO).toISOString(), iso, nuevo),
        env.DB.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, tipo, importe, autor, creado_en)
          select cliente_id, id, 'regalo', importe, ?, ? from dolarones_lotes where id = ?`).bind(autor, iso, nuevo),
      ]);
    } else await premio(env, 'tienda', id, ahora, 1);
  } else if (!actual) await premio(env, 'tienda', id, ahora);
  return json({ premio: await premioActual(env, id) });
}

/**
 * Historial de Dolarones del socio (#1306), del más nuevo al más viejo. Un canje que gastó varios lotes es un solo renglón y lo que
 * venció sin usarse sale en la fecha en que venció: así la suma del historial es el saldo (disponible + por liberar).
 * Nunca sale el autor ni la venta: un movimiento por referido lleva la venta de otra persona.
 */
async function movimientos(env: Env, clienteId: string, url: URL): Promise<Response> {
  const limite = Number(url.searchParams.get('limit') ?? 20);
  if (!Number.isInteger(limite) || limite < 1) return json({ error: 'Límite inválido.' }, 400);
  const cuantos = Math.min(50, limite);
  const cursor = /^(\d{4}-\d\d-\d\dT[\d:.]{8,12}Z)_([mv][\w-]{1,80})$/.exec(url.searchParams.get('cursor') ?? '');
  if (url.searchParams.has('cursor') && !cursor) return json({ error: 'Cursor inválido.' }, 400);
  const [, fecha, id] = cursor ?? ['', '', ''];
  const { results } = await env.DB.prepare(`with historial as (
      select 'm' || printf('%012d', max(id)) as id, tipo, sum(importe) as importe, creado_en as fecha
        from dolarones_movimientos where cliente_id = ?1 group by creado_en, tipo, coalesce(venta_id, id)
      union all
      select 'v' || id, 'vencido', -restante, vence_en from dolarones_lotes where cliente_id = ?1 and restante > 0 and vence_en <= ?2)
    select id, tipo, importe, fecha from historial
    where importe <> 0 and (?3 = '' or fecha < ?3 or (fecha = ?3 and id < ?4)) order by fecha desc, id desc limit ?5`)
    .bind(clienteId, new Date().toISOString(), fecha, id, cuantos + 1).all<{ id: string; tipo: string; importe: number; fecha: string }>();
  const pagina = results.slice(0, cuantos), ultimo = pagina.at(-1);
  return json({ movimientos: pagina, siguiente: results.length > cuantos && ultimo ? `${ultimo.fecha}_${ultimo.id}` : null });
}

export async function portal(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  if (url.pathname === '/api/portal/config' && request.method === 'GET') {
    const configurado = basesListas(env) && !!env.FIREBASE_PROJECT_ID && !!env.FIREBASE_WEB_API_KEY;
    return json({ firebase: configurado ? {
      projectId: env.FIREBASE_PROJECT_ID, apiKey: env.FIREBASE_WEB_API_KEY,
      authDomain: env.FIREBASE_AUTH_DOMAIN || `${env.FIREBASE_PROJECT_ID}.firebaseapp.com`,
    } : null, registro_abierto: promocionAbierta(env), referidos: programaActivo(env),
      bases_version: env.BASES_APROBADAS_VERSION || '', bases: env.PORTAL_BASES_TEXTO || '',
      aviso: env.PORTAL_AVISO_TEXTO || '',
      pago_tarjeta: mpActivo(env),   // #1118: sin los tres secretos de Mercado Pago el portal no ofrece pagar con tarjeta
      compra_en_sitio: compraEnSitio(env),   // #1316: sin esto eldolaron.com sigue mandando a comprar al portal
      historial_en_sitio: true,   // #1306: eldolaron.com enseña movimientos, compras y apartados solo si esta versión ya contesta esas rutas
      // #1161 (VEN-14): las tiendas donde se recoge, en el orden de TIENDAS (Soledad primero); el portal ya no las escribe a mano.
      tiendas: Object.entries(TIENDAS).map(([clave, t]) => ({ clave, nombre: t.nombre })) });
  }
  const auth = await identidad(request, env);
  if (!auth) return json({ error: 'Sesión inválida.' }, 401);
  if (url.pathname === '/api/portal/registro' && request.method === 'POST') return registro(request, env, auth);
  const socio = await socioDe(env, auth);
  if (!socio) return json({ error: 'Registro requerido.' }, 404);
  if (url.pathname === '/api/portal/codigo' && request.method === 'DELETE') {
    await env.DB.prepare("update codigos_cliente set expira_en = '' where cliente_id = ? and auth_uid = ?")
      .bind(socio.id, auth.uid).run();
    return json({ ok: true });
  }
  if (url.pathname === '/api/portal/codigo' && request.method === 'POST') {
    const body = await request.json().then((c) => c ?? {}, () => ({})) as { maximo?: unknown; acepta_bases?: unknown; bases_version?: unknown };
    // #1195: quien aceptó una versión anterior acepta la vigente con este mismo botón («Mostrar mi código y aceptar las bases»).
    // Lo decide el servidor: solo con acepta_bases y la versión vigente exacta (la que el portal le mostró); si no, 409 como antes.
    const aceptaAhora = socio.bases_version !== env.BASES_APROBADAS_VERSION;
    if (!basesListas(env) || (aceptaAhora && (body.acepta_bases !== true || body.bases_version !== env.BASES_APROBADAS_VERSION)))
      return json({ error: 'Acepta las bases vigentes antes de generar tu código.' }, 409);
    const ahora = new Date();
    const disponible = (await saldo(env, socio.id, ahora.toISOString())).disponible;
    // Sin máximo = todo el saldo: el cliente sólo muestra el código y en caja le preguntan si los usa.
    const maximo = body.maximo === undefined ? disponible : body.maximo;
    if (typeof maximo !== 'number' || !Number.isSafeInteger(maximo) || maximo < 0)
      return json({ error: 'Importe inválido.' }, 400);
    if (maximo > disponible)
      return json({ error: 'El importe supera tu saldo disponible.' }, 409);
    const codigo = codigoAleatorio('DC');
    const huella = await hashCodigo(codigo);
    const expira = new Date(ahora.getTime() + 5 * 60_000).toISOString();
    // Código y aceptación en un solo batch: la versión y la fecha (las mismas columnas que el registro) solo se guardan
    // si este código quedó emitido; con el 429 de abajo no se acepta nada.
    const [{ meta }] = await env.DB.batch([env.DB.prepare(`insert into codigos_cliente
      (cliente_id, token_hash, auth_uid, maximo, creado_en, expira_en, venta_id) values (?, ?, ?, ?, ?, ?, '')
      on conflict (cliente_id) do update set token_hash = excluded.token_hash, auth_uid = excluded.auth_uid,
      maximo = excluded.maximo, creado_en = excluded.creado_en, expira_en = excluded.expira_en, venta_id = ''
      where codigos_cliente.creado_en <= ?`)
      .bind(socio.id, huella, auth.uid, maximo, ahora.toISOString(), expira,
        new Date(ahora.getTime() - 5_000).toISOString()),
    ...(aceptaAhora ? [env.DB.prepare(`update clientes set bases_version = ?, bases_aceptadas_en = ?
      where id = ? and auth_uid = ? and bases_version is not ?
      and exists (select 1 from codigos_cliente where cliente_id = ? and token_hash = ?)`)
      .bind(env.BASES_APROBADAS_VERSION, ahora.toISOString(), socio.id, auth.uid, env.BASES_APROBADAS_VERSION, socio.id, huella)] : [])]);
    if (!meta.changes) return json({ error: 'Espera 5 segundos antes de generar otro código.' }, 429);
    return json({ codigo, maximo, expira_en: expira }, 201);
  }
  // El QR del vale abre el portal; al entrar o registrarse, el portal lo manda aquí (Issue #258).
  if (url.pathname === '/api/portal/vale' && request.method === 'POST') {
    if (!basesListas(env) || socio.bases_version !== env.BASES_APROBADAS_VERSION)
      return json({ error: 'Acepta las bases vigentes antes de pasar tu vale: en tu monedero, toca «Mostrar mi código y aceptar las bases».' }, 409);
    const body = await request.json().then((c) => c ?? {}, () => ({})) as { codigo?: unknown };
    return reclamarVale(env, socio.id, String(body.codigo ?? ''));
  }
  // Apartar una pieza (#668): pedido sin anticipo con 24 h para pagar por transferencia; nombre y teléfono salen de la cuenta.
  if (url.pathname === '/api/portal/apartar') {
    if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
    if (!basesListas(env) || socio.bases_version !== env.BASES_APROBADAS_VERSION)
      return json({ error: 'Acepta las bases vigentes antes de apartar: en tu monedero, toca «Mostrar mi código y aceptar las bases».' }, 409);
    return apartarPortal(request, env, ctx, socio);
  }
  // Mis apartados (#669): por telefono; el socio solo ve y cancela lo suyo.
  const apartado = /^\/api\/portal\/apartados(?:\/(\d{1,9})\/(cancelar|pago|comprobante))?$/.exec(url.pathname);
  if (apartado) {
    const telefono = telefonoDe(socio.telefono);
    if (!telefono) return json({ error: 'Tu teléfono necesita revisión en la tienda.' }, 409);
    const accion = apartado[2];
    if (request.method !== (accion ? 'POST' : 'GET')) return json({ error: 'Método no permitido.' }, 405);
    if (!accion) return apartadosDeSocio(env, telefono);
    const folio = Number(apartado[1]);
    if (accion === 'cancelar') return cancelarDeSocio(folio, env, ctx, telefono);
    // Pago (#670): la foto del comprobante y el reporte, como las revendedoras pero con el socio como dueño (por telefono).
    const dueno = { quien: `portal:${socio.id}`, telefono, nombre: socio.nombre };
    return accion === 'pago' ? reportarPago(folio, request, env, ctx, dueno) : subirFoto(folio, request, env, dueno);
  }
  if (url.pathname === '/api/portal/referidos' && request.method === 'GET') return json(await resumenReferidos(env, socio));
  if (url.pathname === '/api/portal/yo' && request.method === 'GET')
    return json({ id: socio.id, numero: socio.numero, nombre: socio.nombre, telefono: `+52${socio.telefono}`, bases_version: socio.bases_version });
  if (url.pathname === '/api/portal/saldo' && request.method === 'GET') {
    const s = await saldo(env, socio.id, new Date().toISOString());
    const { results: lotes } = await env.DB.prepare(`select origen, restante, disponible_desde, vence_en
      from dolarones_lotes where cliente_id = ? and restante > 0 and vence_en > ? order by vence_en`)
      .bind(socio.id, new Date().toISOString()).all();
    return json({ disponible_compras: s.disponible - s.regalo_disponible,
      regalo_sujeto_minimo: s.regalo_disponible, por_liberar: s.por_liberar, disponible_total: s.disponible, lotes,
      // Promo de noviembre (#684): solo mientras corre; fuera del periodo o apagada, la clave no existe.
      ...(await progresoDePromo(env, socio.id, new Date()).then((p) => p && { promo_meta: p })) });
  }
  if (url.pathname === '/api/portal/movimientos' && request.method === 'GET') return movimientos(env, socio.id, url);
  if (url.pathname === '/api/portal/recibos' && request.method === 'GET') {
    const pedido = Number(url.searchParams.get('limit') ?? 20);
    if (!Number.isInteger(pedido) || pedido < 1) return json({ error: 'Límite inválido.' }, 400);
    const limit = Math.min(50, pedido);
    const cursor = url.searchParams.get('cursor');
    let desde = ''; let desdeId = '';
    if (cursor) {
      if (cursor.length > 256) return json({ error: 'Cursor inválido.' }, 400);
      try { [desde, desdeId] = JSON.parse(atob(cursor.replace(/-/g, '+').replace(/_/g, '/'))) as [string, string]; }
      catch { return json({ error: 'Cursor inválido.' }, 400); }
      if (!/^\d{4}-\d\d-\d\dT/.test(desde) || !UUID.test(desdeId)) return json({ error: 'Cursor inválido.' }, 400);
    }
    const { results } = await env.DB.prepare(`select id, registrado_en, creado_en, total, dolarones, forma_pago, cancelada
      from ventas where cliente_id = ? and (? = '' or registrado_en < ? or (registrado_en = ? and id < ?))
      order by registrado_en desc, id desc limit ?`)
      .bind(socio.id, desde, desde, desde, desdeId, limit + 1).all<{
        id: string; registrado_en: string; creado_en: string; total: number; dolarones: number; forma_pago: string; cancelada: number;
      }>();
    const pagina = results.slice(0, limit);
    const ultimo = pagina.at(-1);
    return json({ recibos: pagina.map((v) => ({ ...v, cancelada: Boolean(v.cancelada), pago_monetario: v.total - v.dolarones })),
      siguiente: results.length > limit && ultimo ? btoa(JSON.stringify([ultimo.registrado_en, ultimo.id])).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : null });
  }
  const match = /^\/api\/portal\/recibos\/([^/]+)$/.exec(url.pathname);
  if (match && request.method === 'GET') {
    if (!UUID.test(match[1])) return json({ error: 'Recibo no encontrado.' }, 404);
    const venta = await env.DB.prepare(`select id, creado_en, registrado_en, total, dolarones, forma_pago, efectivo, cambio,
      cancelada, cancelada_en from ventas where id = ? and cliente_id = ?`).bind(match[1], socio.id).first<{
        id: string; creado_en: string; registrado_en: string; total: number; dolarones: number; forma_pago: string;
        efectivo: number; cambio: number; cancelada: number; cancelada_en: string;
      }>();
    if (!venta) return json({ error: 'Recibo no encontrado.' }, 404);
    const { results: lineas } = await env.DB.prepare('select codigo, nombre, precio, cantidad from venta_lineas where venta_id = ? order by id')
      .bind(venta.id).all();
    // #1161 (VEN-13): lo ganado neto de devoluciones (el lote 'compra' menos sus 'reverso_compra'). Con el ticket cancelado
    // se conserva lo que se había ganado (el recibo lo marca «cancelados»). Los bonos de esa venta (promo, reinauguración, referido) van aparte.
    const ganado = await env.DB.prepare(`select
        coalesce((select sum(importe) from dolarones_lotes where venta_id = ?1 and origen = 'compra'), 0) as bruto,
        coalesce((select sum(m.importe) from dolarones_movimientos m join dolarones_lotes l on l.id = m.lote_id
          where l.venta_id = ?1 and l.origen = 'compra' and m.tipo = 'reverso_compra'), 0) as retirado,
        coalesce((select sum(importe) from dolarones_movimientos where venta_id = ?1 and cliente_id = ?2
          and tipo in ('promo', 'reverso_promo', 'reinauguracion', 'reverso_reinauguracion', 'referido', 'referido_nuevo', 'reverso_referido')), 0) as bonos`)
      .bind(venta.id, socio.id).first<{ bruto: number; retirado: number; bonos: number }>();
    return json({ ...venta, cancelada: Boolean(venta.cancelada), pago_monetario: venta.total - venta.dolarones,
      d_usados: venta.dolarones, d_ganados: venta.cancelada ? ganado?.bruto ?? 0 : Math.max(0, (ganado?.bruto ?? 0) + (ganado?.retirado ?? 0)), d_bonos: venta.cancelada ? 0 : Math.max(0, ganado?.bonos ?? 0),
      lineas, tipo: 'recibo_de_compra_no_factura' });
  }
  return json({ error: 'Ruta no encontrada.' }, 404);
}
