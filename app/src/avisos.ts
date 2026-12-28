/**
 * Aviso por correo al dueno cuando llega una solicitud (Issue #75, fase 3). Los
 * destinatarios son los duenos activos de D1: el correo no va en el repositorio.
 * Sin el binding CORREO (pruebas, `wrangler dev`) no hace nada. Un correo que
 * falla no tumba la solicitud: queda en el log y la solicitud sigue en /cuentas.
 * Un envio por dueno: sin el plan Workers Paid solo se puede mandar a direcciones
 * verificadas en Email Routing, y un destinatario sin verificar tumbaria el de todos.
 * El push del navegador (VAPID) vive en push.ts (Issue #600).
 */
import { leerRoles } from './cuentas.ts';
import { pushADuenos } from './push.ts';   // import circular con push.ts: ambos solo se usan dentro de funciones

export const REMITENTE = 'avisos@eldolaron.com';

/**
 * Push al dueño (como CEP y Ayuda); sin dispositivo que lo reciba, correo. Los dos llevan a `pie.ruta` (#1291), por omisión a lo que
 * está por aprobar en /avisos (Issue #607). Un fallo se registra y no tumba la solicitud.
 */
export async function enviarAviso(env: Env, request: Request, asunto: string, texto: string,
  pie = { frase: 'Apruébala o recházala en', ruta: '/avisos?ver=hacer' }): Promise<void> {
  try {
    if (!await pushADuenos(env, asunto, texto, pie.ruta)) {
      await correoADuenos(env, asunto, `${texto}

${pie.frase} ${new URL(request.url).origin}${pie.ruta}`);
    }
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso al dueño fallido', asunto, error: String(error) }));
  }
}

/** Un correo a cada dueño activo, tal cual. Lo usa también la venta en Mercado Libre (Issue #427). Devuelve cuántos salieron (#819). */
export async function correoADuenos(env: Env, asunto: string, texto: string): Promise<number> {
  const correo = env.CORREO;
  if (!correo) return 0;
  const { results } = await env.DB.prepare('select correo, roles from usuarios where activo = 1')
    .all<{ correo: string; roles: string }>();
  const prueba = env.AMBIENTE === 'sandbox' ? '[Sandbox] ' : '';
  const enviados = await Promise.all(results.filter((u) => leerRoles(u.roles).includes('dueno')).map((u) =>
    correo.send({
      from: { email: REMITENTE, name: 'El Dolarón' },
      to: u.correo,
      subject: `${prueba}${asunto}`,
      text: texto,
    }).then(() => true, (error) => {
      console.error(JSON.stringify({
        mensaje: 'aviso por correo fallido', para: u.correo, asunto, codigo: error?.code ?? '', error: String(error),
      }));
      return false;
    })));
  return enviados.filter(Boolean).length;
}

/** Sin ctx (pruebas que llaman al handler directo) el aviso no se manda. */
export function avisarDueno(env: Env, ctx: ExecutionContext | undefined, request: Request, asunto: string, texto: string, pie?: { frase: string; ruta: string }) {
  ctx?.waitUntil(enviarAviso(env, request, asunto, texto, pie));
}

/**
 * #1291: «Visto» de lo informativo de /avisos (vendido sin existencia, faltantes, cobrado sin etiqueta): deja de salir en todos los dispositivos.
 * La clave es la que trae cada renglón. Una sola sentencia, así que entra completa o no entra; repetirla no cambia nada.
 */
export async function marcarVistos(request: Request, env: Env, correo: string): Promise<Response> {
  const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  const { claves } = (await request.json().catch(() => null) ?? {}) as { claves?: unknown };
  if (!Array.isArray(claves) || !claves.length || claves.length > 200
    || !claves.every((c) => typeof c === 'string' && /^(en-mano|sin-etiqueta|faltante):[\w:-]{1,80}$/.test(c))) return json({ error: 'Lista de avisos inválida.' }, 400);
  await env.DB.prepare('insert or ignore into avisos_vistos (clave, visto_por, visto_en) select value, ?, ? from json_each(?)')
    .bind(correo, new Date().toISOString(), JSON.stringify(claves)).run();
  return json({ ok: true });
}
