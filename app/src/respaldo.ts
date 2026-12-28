/**
 * Copia semanal de la base D1 a un almacén R2 aparte (Issue #1275). Lleva datos de clientes: `RESPALDOS`
 * solo se usa en este archivo y ninguna ruta HTTP lo toca (respaldo.test.ts). No usar FOTOS para esto.
 * Se exporta con la API REST de D1 (la base no atiende consultas mientras dura, por eso es de madrugada).
 */
import { pushADuenos } from './push.ts';
import { correoADuenos } from './avisos.ts';

export const COPIAS = 8;
const PREFIJO = 'd1/';
const AVISO = 'respaldo_aviso';
const DIA = 86_400_000;
// 6½ días y no 7: la revisión es diaria a la misma hora y un cron unos segundos adelantado no debe brincar a 8.
const VIGENCIA = 6.5 * DIA;
// ponytail: hasta 120 consultas cada 5 s (~10 min) dentro de los 15 min del cron; si el export llegara a tardar más, Workflows.
const INTENTOS = 120;

/** 10:00 UTC (04:00 de la tienda): el primer cuarto de hora, una vez al día. */
export const esHoraDeRespaldo = (ms: number) => { const f = new Date(ms); return f.getUTCHours() === 10 && f.getUTCMinutes() < 15; };

const llaveDe = (ms: number) => `${PREFIJO}el-dolaron-${new Date(ms).toISOString().slice(0, 19).replace(/:/g, '-')}Z.sql`;
const fechaDe = (llave: string) => {
  const m = llave.match(/^d1\/el-dolaron-(\d{4}-\d\d-\d\dT)(\d\d)-(\d\d)-(\d\d)Z\.sql$/);
  return m ? Date.parse(`${m[1]}${m[2]}:${m[3]}:${m[4]}Z`) : NaN;
};

/** Las copias guardadas, de la más vieja a la más nueva. Lo que no tenga nombre de copia no se toca. */
async function copiasDe(almacen: R2Bucket): Promise<string[]> {
  // ponytail: una página (1000 objetos); la retención deja 8.
  const { objects } = await almacen.list({ prefix: PREFIJO });
  return objects.map((o) => o.key).filter((k) => !Number.isNaN(fechaDe(k))).sort();
}

async function exportar(env: Env, espera: (ms: number) => Promise<unknown>): Promise<Response> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${env.RESPALDO_CUENTA}/d1/database/${env.RESPALDO_D1_ID}/export`;
  let marca: string | undefined;
  for (let i = 0; i < INTENTOS; i++) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESPALDO_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ output_format: 'polling', current_bookmark: marca }),
    });
    const cuerpo = await r.json() as any;
    const res = cuerpo?.result;
    if (!r.ok || !cuerpo.success || res?.status === 'error' || res?.success === false) {
      throw new Error(`export ${r.status}: ${res?.error ?? cuerpo?.errors?.[0]?.message ?? 'sin detalle'}`);
    }
    // La referencia de la API anida `signed_url` en result.result; el ejemplo oficial la lee en result.
    const firmada: string | undefined = res?.signed_url ?? res?.result?.signed_url;
    if (firmada) {
      const archivo = await fetch(firmada);
      if (!archivo.ok || !archivo.body) throw new Error(`descarga del export: ${archivo.status}`);
      return archivo;
    }
    marca = res?.at_bookmark ?? marca;
    await espera(5000);
  }
  throw new Error('el export no terminó a tiempo');
}

/** Un aviso por racha de fallos: la marca en `config` se borra con la siguiente copia buena. */
async function avisarFallo(env: Env): Promise<void> {
  const marca = await env.DB.prepare('insert into config (clave, valor) values (?, ?) on conflict (clave) do nothing')
    .bind(AVISO, new Date().toISOString()).run();
  if (!marca.meta.changes) return;
  const asunto = 'Falló la copia de la base de datos';
  const texto = 'No se guardó la copia semanal de la base de datos. Se vuelve a intentar mañana; avisa a quien cuida la app.';
  let enviados = 0;
  try {
    enviados = await pushADuenos(env, asunto, texto) || await correoADuenos(env, asunto, texto);
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'aviso de respaldo fallido', error: String(error).slice(0, 200) }));
  }
  // Si a nadie le llegó, se quita la marca para volver a avisar en el siguiente intento.
  if (!enviados) await env.DB.prepare('delete from config where clave = ?').bind(AVISO).run();
}

export async function respaldar(env: Env, ahora = Date.now(), espera = (ms: number): Promise<unknown> => new Promise((r) => setTimeout(r, ms))):
  Promise<'sin-configurar' | 'al-dia' | 'hecha' | 'fallo'> {
  const almacen = env.RESPALDOS;
  const sinConfigurar = () => { console.log(JSON.stringify({ mensaje: 'respaldo no configurado' })); return 'sin-configurar' as const; };
  if (!almacen) return sinConfigurar();
  try {
    const previas = await copiasDe(almacen);
    if (previas.length && ahora - fechaDe(previas.at(-1)!) < VIGENCIA) return 'al-dia';
    if (!env.RESPALDO_TOKEN || !env.RESPALDO_CUENTA || !env.RESPALDO_D1_ID) {
      if (!previas.length) return sinConfigurar();
      throw new Error('respaldo no configurado y ya había copias');   // se quitó un secreto: falta la copia
    }
    const archivo = await exportar(env, espera);
    const llave = llaveDe(ahora);
    // R2 guarda el objeto entero o nada; el cuerpo pasa de la descarga a R2 sin juntarse en memoria.
    const copia = await almacen.put(llave, archivo.body, { httpMetadata: { contentType: 'application/sql' } });
    if (!copia?.size) {
      await almacen.delete(llave);
      throw new Error('el export llegó vacío');
    }
    await env.DB.prepare('delete from config where clave = ?').bind(AVISO).run();
    console.log(JSON.stringify({ mensaje: 'respaldo guardado', bytes: copia.size }));
    // Retención: solo después de guardar bien una nueva. Si falla, la copia ya está y no se avisa.
    try {
      const sobran = (await copiasDe(almacen)).slice(0, -COPIAS);
      if (sobran.length) await almacen.delete(sobran);
    } catch (error) {
      console.error(JSON.stringify({ mensaje: 'retención de respaldos fallida', error: String(error).slice(0, 200) }));
    }
    return 'hecha';
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'respaldo fallido', error: String(error).slice(0, 200) }));
    await avisarFallo(env);
    return 'fallo';
  }
}
