/**
 * Correo a una persona de fuera (clientes del pago en línea, #1118). Mismo remitente y binding CORREO que los avisos
 * al dueño. Nunca lanza: devuelve false sin binding, con un correo inválido o si el envío falla (el log no lleva el correo).
 */
import { REMITENTE } from './avisos.ts';

export const CORREO_VALIDO = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

export async function correoACliente(env: Env, para: string, asunto: string, texto: string): Promise<boolean> {
  if (!env.CORREO || para.length > 254 || !CORREO_VALIDO.test(para)) return false;
  const prueba = env.AMBIENTE === 'sandbox' ? '[Sandbox] ' : '';
  try {
    await env.CORREO.send({ from: { email: REMITENTE, name: 'El Dolarón' }, to: para, subject: `${prueba}${asunto}`, text: texto });
    return true;
  } catch (error) {
    // Sin String(error): el mensaje del proveedor puede repetir la dirección.
    console.error(JSON.stringify({ mensaje: 'correo a cliente fallido', asunto, codigo: (error as { code?: string })?.code ?? '' }));
    return false;
  }
}
