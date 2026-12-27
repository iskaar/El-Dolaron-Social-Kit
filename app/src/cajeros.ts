/**
 * PIN del cajero (Issue #112). La computadora de caja entra a Access una vez
 * con la cuenta de la tienda (rol `computadora`), que sola no cobra: cada
 * cajero elige su nombre y escribe su PIN de 6 digitos, y la pantalla manda el
 * token en `x-cajero`. Desde ahi todo lo de caja queda a su nombre y en su
 * caja. El PIN solo abre lo de caja: reportes y cuentas siguen pidiendo el
 * correo del dueno (ver worker.ts).
 */
import { hashPin, hex, INTENTOS_PIN, BLOQUEO_PIN } from './dolarones.ts';
import { leerUsuario, leerRoles, tiendaDe, TIENDAS, esTienda, type Usuario, type Rol } from './cuentas.ts';

export const ENCABEZADO = 'x-cajero';
// ponytail: la sesion aguanta un turno largo; el bloqueo por 1 hora sin uso lo
// hace la pantalla (cajero.js). Si hiciera falta en el servidor: expira_en
// deslizante, a costa de una escritura por peticion.
const DURACION = 14 * 3600_000;

const puedeCobrar = (roles: Rol[]) => roles.includes('cajero') || roles.includes('dueno');
const sha = async (token: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/**
 * Cajero, supervisor y quien atiende solo valen en la tienda de su cuenta (#850: sin tienda = Soledad, como tiendaDe); el dueño, en cualquiera.
 * `tienda` es la de la terminal (la decide el servidor, nunca el navegador): '' = computadora sin tienda, donde solo vale el dueño.
 */
export const valeEnTienda = (cuenta: { roles: Rol[]; tienda: string }, tienda: string): boolean =>
  cuenta.roles.includes('dueno') || tiendaDe(cuenta as Usuario) === tienda;

/** El cajero en turno segun `x-cajero`, o null. Desactivarlo, quitarle el rol o ser de otra tienda corta su sesion al momento. */
export async function cajeroEnTurno(request: Request, env: Env, tienda: string): Promise<Usuario | null> {
  const token = request.headers.get(ENCABEZADO);
  if (!token) return null;
  const fila = await env.DB.prepare('select correo from sesiones_cajero where token_hash = ? and expira_en > ?')
    .bind(await sha(token), new Date().toISOString())
    .first<{ correo: string }>();
  if (!fila) return null;
  const usuario = await leerUsuario(env, fila.correo);
  return usuario?.activo && puedeCobrar(usuario.roles) && valeEnTienda(usuario, tienda) ? usuario : null;
}

/**
 * Quién firma una venta cobrada sin red (#942, regla de Isaac del 26/12/2026): la cuenta que la cobró, aunque la sincronice otra sesión. Solo vale una
 * cuenta activa que pueda cobrar en esta tienda; si no (o si la venta se encoló antes de este cambio y no trae el dato), null y firma la sesión, como
 * antes: el dinero ya se cobró y la venta no se rechaza por la atribución. Solo atribuye: los permisos siguen siendo los de la sesión.
 */
export async function cajeroQueCobro(env: Env, correo: unknown, tienda: string): Promise<string | null> {
  if (typeof correo !== 'string' || !correo) return null;
  const usuario = await leerUsuario(env, correo);
  return usuario?.activo && puedeCobrar(usuario.roles) && valeEnTienda(usuario, tienda) ? usuario.correo : null;
}

/** Los nombres para la pantalla de bloqueo: quien puede cobrar y ya tiene PIN. */
export async function listarCajeros(env: Env, tienda: string): Promise<Response> {
  const { results } = await env.DB.prepare(
    `select correo, nombre, roles, tienda from usuarios where activo = 1 and pin_hash != '' order by nombre`,
  ).all<{ correo: string; nombre: string; roles: string; tienda: string }>();
  return json(results.filter((u) => puedeCobrar(leerRoles(u.roles)) && valeEnTienda({ roles: leerRoles(u.roles), tienda: u.tienda }, tienda))
    .map(({ correo, nombre }) => ({ correo, nombre })));
}

export const atiende = (roles: Rol[]) => roles.includes('cajero') || roles.includes('capturista');

/**
 * Quien puede figurar como «quien atendio» una venta (#750): cuentas activas con rol cajero o capturista. Con `tienda` (la caja, #850) solo las de
 * esa tienda; sin ella (nomina: ligar un empleado a su cuenta) todas.
 */
export async function vendedoras(env: Env, tienda?: string): Promise<{ correo: string; nombre: string }[]> {
  const { results } = await env.DB.prepare(`select correo, nombre, roles, tienda from usuarios where activo = 1 order by nombre`)
    .all<{ correo: string; nombre: string; roles: string; tienda: string }>();
  return results.filter((u) => atiende(leerRoles(u.roles)) && (tienda === undefined || valeEnTienda({ roles: leerRoles(u.roles), tienda: u.tienda }, tienda)))
    .map(({ correo, nombre }) => ({ correo, nombre }));
}

export async function listarVendedoras(env: Env, tienda: string): Promise<Response> {
  return json(await vendedoras(env, tienda));
}

export async function esVendedora(env: Env, correo: string, tienda?: string): Promise<boolean> {
  const usuario = await leerUsuario(env, correo);
  return !!usuario?.activo && atiende(usuario.roles) && (tienda === undefined || valeEnTienda(usuario, tienda));
}

interface FilaPin { correo: string; nombre: string; roles: string; tienda: string; caja: string; pin_hash: string; pin_sal: string; pin_bloqueo: string }

/**
 * Verifica el PIN de 6 digitos de `correo` (PBKDF2, contador de fallos y bloqueo
 * de 15 minutos). Lo usan el acceso del cajero y la aprobacion del dueno
 * (cancelaciones.ts): mismas reglas en los dos. `admite` filtra los roles validos.
 */
export async function verificarPin(
  env: Env, correo: string, pin: string, admite: (roles: Rol[]) => boolean = puedeCobrar,
): Promise<{ fila: FilaPin } | { error: string; status: number }> {
  if (!/^\d{6}$/.test(pin)) return { error: 'El PIN es de 6 digitos.', status: 400 };
  const fila = await env.DB.prepare(
    `select correo, nombre, roles, tienda, caja, pin_hash, pin_sal, pin_bloqueo from usuarios
     where correo = ? and activo = 1 and pin_hash != ''`,
  )
    .bind(correo)
    .first<FilaPin>();
  if (!fila || !admite(leerRoles(fila.roles))) return { error: 'Sin PIN. Pideselo a gerencia.', status: 404 };

  const ahora = new Date();
  const ahoraIso = ahora.toISOString();
  const bloqueado = { error: 'PIN bloqueado por intentos fallidos. Espera 15 minutos o llama a Isaac.', status: 423 };
  if (fila.pin_bloqueo > ahoraIso) return bloqueado;

  // El intento se cuenta ANTES de comparar: si se contara despues, una rafaga en
  // paralelo (todas leyeron "sin bloqueo") probaria cientos de PIN por ventana y
  // el 423 delataria el correcto. Asi solo INTENTOS_PIN comparan por ventana.
  const reservado = await env.DB.prepare(
    `update usuarios set pin_fallos = pin_fallos + 1
     where correo = ? and pin_hash = ? and pin_bloqueo <= ? and pin_fallos < ? returning pin_fallos`,
  ).bind(correo, fila.pin_hash, ahoraIso, INTENTOS_PIN).first();
  if (!reservado) {
    // Los intentos ya estan repartidos: se cierra la ventana (tambien repara un contador que quedo en el tope).
    await env.DB.prepare(
      `update usuarios set pin_bloqueo = ?, pin_fallos = 0 where correo = ? and pin_hash = ? and pin_fallos >= ? and pin_bloqueo <= ?`,
    ).bind(new Date(ahora.getTime() + BLOQUEO_PIN).toISOString(), correo, fila.pin_hash, INTENTOS_PIN, ahoraIso).run();
    return bloqueado;
  }

  if (await hashPin(pin, fila.pin_sal) !== fila.pin_hash) {
    // El ultimo intento permitido que falla bloquea; sin tocar un PIN recien cambiado.
    const cierre = await env.DB.prepare(
      `update usuarios set pin_bloqueo = ?, pin_fallos = 0
       where correo = ? and pin_hash = ? and pin_fallos >= ? and pin_bloqueo <= ? returning pin_bloqueo`,
    ).bind(new Date(ahora.getTime() + BLOQUEO_PIN).toISOString(), correo, fila.pin_hash, INTENTOS_PIN, ahoraIso).first();
    return { error: cierre ? 'PIN incorrecto. Se bloqueo 15 minutos.' : 'PIN incorrecto.', status: 403 };
  }

  // Confirmar y limpiar fallos juntos: el PIN o el bloqueo pudieron cambiar durante PBKDF2.
  const autorizado = await env.DB.prepare(
    `update usuarios set pin_fallos = 0 where correo = ? and pin_hash = ? and pin_bloqueo <= ? returning correo`,
  ).bind(correo, fila.pin_hash, ahoraIso).first();
  if (!autorizado) return { error: 'PIN bloqueado o recien cambiado. Intenta otra vez.', status: 423 };
  return { fila };
}

/**
 * El PIN de quien APRUEBA en la caja (#837): dueño o supervisor que teclea su PIN en la terminal de otro. Mismas reglas que verificarPin
 * (PBKDF2, el intento se cuenta antes de comparar, 5 intentos y 15 minutos), pero los fallos se cuentan en `intentos_aprobacion`
 * (migración 082), por aprobador y por caja, no en `usuarios.pin_fallos`: un cajero que adivina PIN de aprobador en su caja no puede
 * bloquear a ese supervisor fuera de su propio acceso a la caja, ni en otras cajas. A cambio, el PIN de acceso y el de aprobación son el mismo
 * y el bloqueo de uno no frena al otro: 5 intentos por cada contador, por caja, siguen siendo ~35 intentos por ventana contra 1,000,000 de PIN.
 */
export async function verificarPinAprobacion(
  env: Env, correo: string, pin: string, caja: string, admite: (roles: Rol[]) => boolean, tienda: string,
): Promise<{ fila: FilaPin } | { error: string; status: number }> {
  if (!/^\d{6}$/.test(pin)) return { error: 'El PIN es de 6 digitos.', status: 400 };
  const fila = await env.DB.prepare(
    `select correo, nombre, roles, tienda, caja, pin_hash, pin_sal, pin_bloqueo from usuarios
     where correo = ? and activo = 1 and pin_hash != ''`,
  ).bind(correo).first<FilaPin>();
  if (!fila || !admite(leerRoles(fila.roles))) return { error: 'Sin PIN. Pideselo a gerencia.', status: 404 };
  // #850: un supervisor aprueba solo en su tienda (el dueño, en todas). Antes de contar el intento: no gasta los del aprobador.
  if (!valeEnTienda({ roles: leerRoles(fila.roles), tienda: fila.tienda }, tienda))
    return { error: 'Esa persona es de otra tienda: pide el PIN a un supervisor de esta tienda o a gerencia.', status: 403 };

  const ahora = new Date();
  const ahoraIso = ahora.toISOString();
  const hasta = () => new Date(ahora.getTime() + BLOQUEO_PIN).toISOString();
  const bloqueado = { error: 'PIN bloqueado por intentos fallidos en esta caja. Espera 15 minutos o pide la aprobación a distancia.', status: 423 };
  await env.DB.prepare('insert or ignore into intentos_aprobacion (correo, caja) values (?, ?)').bind(correo, caja).run();
  const intento = await env.DB.prepare('select bloqueo from intentos_aprobacion where correo = ? and caja = ?').bind(correo, caja).first<{ bloqueo: string }>();
  if ((intento?.bloqueo ?? '') > ahoraIso) return bloqueado;

  // Se cuenta antes de comparar, como en verificarPin: una ráfaga en paralelo no prueba más de INTENTOS_PIN por ventana.
  const reservado = await env.DB.prepare(
    `update intentos_aprobacion set fallos = fallos + 1 where correo = ? and caja = ? and bloqueo <= ? and fallos < ? returning fallos`,
  ).bind(correo, caja, ahoraIso, INTENTOS_PIN).first();
  if (!reservado) {
    await env.DB.prepare(
      `update intentos_aprobacion set bloqueo = ?, fallos = 0 where correo = ? and caja = ? and fallos >= ? and bloqueo <= ?`,
    ).bind(hasta(), correo, caja, INTENTOS_PIN, ahoraIso).run();
    return bloqueado;
  }
  if (await hashPin(pin, fila.pin_sal) !== fila.pin_hash) {
    const cierre = await env.DB.prepare(
      `update intentos_aprobacion set bloqueo = ?, fallos = 0 where correo = ? and caja = ? and fallos >= ? and bloqueo <= ? returning bloqueo`,
    ).bind(hasta(), correo, caja, INTENTOS_PIN, ahoraIso).first();
    return { error: cierre ? 'PIN incorrecto. Se bloqueo 15 minutos en esta caja.' : 'PIN incorrecto.', status: 403 };
  }
  await env.DB.prepare('update intentos_aprobacion set fallos = 0 where correo = ? and caja = ?').bind(correo, caja).run();
  return { fila };
}

export async function entrar(request: Request, env: Env, tienda: string): Promise<Response> {
  const cuerpo = (await request.json().then((c) => c ?? {}, () => ({}))) as { correo?: unknown; pin?: unknown };
  const correo = String(cuerpo.correo ?? '').trim().toLowerCase();
  // #850: la tienda se compara ANTES del PIN, sin contar intento. Solo dice que esa cuenta es de otra tienda (ya no sale en la lista de esta caja);
  // despues del PIN habria gastado PBKDF2 y fallos del cajero en una caja que no es suya, y exigido el PIN correcto para dar el mismo aviso.
  const cuenta = await leerUsuario(env, correo);
  if (cuenta?.activo && puedeCobrar(cuenta.roles) && !valeEnTienda(cuenta, tienda)) {
    const de = tiendaDe(cuenta);
    return json({ error: esTienda(tienda)
      ? `Tu cuenta es de ${esTienda(de) ? TIENDAS[de].nombre : de}; esta caja es de ${TIENDAS[tienda].nombre}. Pídele a gerencia que te cambie de tienda.`
      : 'Esta computadora no tiene tienda asignada. Pídele a gerencia que se la asigne en Cuentas.' }, 403);
  }
  const verificado = await verificarPin(env, correo, String(cuerpo.pin ?? ''));
  if ('error' in verificado) return json({ error: verificado.error }, verificado.status);
  const { fila } = verificado;
  const ahora = new Date();
  const ahoraIso = ahora.toISOString();

  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('delete from sesiones_cajero where expira_en <= ?').bind(ahoraIso),
    env.DB.prepare('insert into sesiones_cajero (token_hash, correo, creado_en, expira_en) values (?, ?, ?, ?)')
      .bind(await sha(token), correo, ahoraIso, new Date(ahora.getTime() + DURACION).toISOString()),
  ]);
  return json({ token, correo, nombre: fila.nombre, caja: fila.caja }, 201);
}

export async function salir(request: Request, env: Env): Promise<Response> {
  const token = request.headers.get(ENCABEZADO);
  if (token) await env.DB.prepare('delete from sesiones_cajero where token_hash = ?').bind(await sha(token)).run();
  return json({ ok: true });
}

/** El dueno pone o cambia el PIN desde /cuentas. Cambiarlo cierra las sesiones abiertas de esa persona. */
export async function ponerPin(request: Request, env: Env): Promise<Response> {
  const cuerpo = (await request.json().then((c) => c ?? {}, () => ({}))) as { correo?: unknown; pin?: unknown };
  const correo = String(cuerpo.correo ?? '').trim().toLowerCase();
  const pin = String(cuerpo.pin ?? '');
  if (!/^\d{6}$/.test(pin)) return json({ error: 'El PIN debe tener 6 digitos.' }, 400);
  if (!(await leerUsuario(env, correo))) return json({ error: 'No existe esa cuenta.' }, 404);
  const sal = hex(crypto.getRandomValues(new Uint8Array(16)));
  await env.DB.batch([
    env.DB.prepare(`update usuarios set pin_hash = ?, pin_sal = ?, pin_fallos = 0, pin_bloqueo = '' where correo = ?`)
      .bind(await hashPin(pin, sal), sal, correo),
    env.DB.prepare('delete from sesiones_cajero where correo = ?').bind(correo),
  ]);
  try { await env.DB.prepare('delete from sesiones_confidenciales where correo = ?').bind(correo).run(); } catch { /* tabla ausente antes de migracion 109 */ }
  return json({ correo, tiene_pin: true });
}
