// Registro de contactos (Issue #1045): por cada mensaje atendido, el Worker le dice a la app quién escribió, cuándo, qué tienda eligió,
// de qué anuncio vino y si hubo que avisar al equipo. Nunca texto, nombre de perfil ni ctwa_clid. La app valida el cuerpo contra la lista
// cerrada de app/src/contactos.ts (`contactoDe`); `app/src/contactos.test.ts` comprueba que lo que arma este archivo la cumple.
import { esBsuid, leerTienda } from './asistente.mjs';
import { SUCURSALES } from './sucursales.mjs';

/**
 * Cuerpo de POST /api/asistente/contacto, o null si no hay identificador que la app acepte. `de` es la clave de la conversación
 * (teléfono o BSUID, #1047); `tienda` solo viaja si es una de las tres; el anuncio, solo con `source_id` de dígitos y `source_type` ad|post.
 * `clic_grupo` no se manda nunca: el bot no se entera del toque en un botón de enlace.
 */
export function cuerpoDeContacto({ de, mensaje, tienda, escalo }) {
  const cuerpo = {};
  if (!esBsuid(de) && /^\d{10,15}$/.test(String(de))) cuerpo.tel = String(de);
  const bsuid = esBsuid(mensaje?.from_user_id) ? mensaje.from_user_id : (esBsuid(de) ? de : null);
  if (bsuid && /^[A-Za-z0-9._-]{1,64}$/.test(bsuid)) cuerpo.bsuid = bsuid;
  if (!cuerpo.tel && !cuerpo.bsuid) return null;
  const hora = Number(mensaje?.timestamp);
  if (Number.isSafeInteger(hora) && hora >= 1) cuerpo.hora = hora;
  if (Object.hasOwn(SUCURSALES, tienda ?? '')) cuerpo.tienda = tienda;
  const { source_id: id, source_type: tipo } = mensaje?.referral ?? {};
  if (typeof id === 'string' && /^\d{1,32}$/.test(id) && (tipo === 'ad' || tipo === 'post')) cuerpo.anuncio = { id, tipo };
  if (escalo) cuerpo.escalo = true;
  return cuerpo;
}

/**
 * Lo manda a la app sin hacer esperar a nadie: todo (incluida la lectura de la tienda recordada) va en waitUntil, con tope de 5 s y sin
 * reintentos; se corrige solo con el siguiente mensaje de la persona. Nunca lanza. Un fallo deja un log corto sin teléfono ni identificador.
 * `elegida` es la tienda que eligió en este mismo mensaje; si no, la que ya estaba recordada.
 */
export async function registrarContacto(env, ctx, { de, mensaje, elegida, escalo }) {
  if (!env.TIENDA || !env.ASISTENTE_TOKEN) return;
  const envio = (async () => {
    try {
      const tienda = elegida ?? await leerTienda(env.EVENTS, de).catch(() => null);
      const cuerpo = cuerpoDeContacto({ de, mensaje, tienda, escalo });
      if (!cuerpo) return;
      const r = await env.TIENDA.fetch(new Request('https://tienda.interno/api/asistente/contacto', {
        method: 'POST',
        headers: { 'x-asistente-token': env.ASISTENTE_TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(5000),
      }));
      if (r.status !== 204) console.error(JSON.stringify({ event: 'whatsapp_contacto_fallo', estado: r.status }));
    } catch (error) {
      // Solo el nombre del error (p. ej. TimeoutError): un mensaje de red podría traer la dirección o el identificador.
      console.error(JSON.stringify({ event: 'whatsapp_contacto_fallo', error: String(error?.name ?? 'Error').slice(0, 30) }));
    }
  })();
  if (ctx) ctx.waitUntil(envio);
  else await envio;
}
