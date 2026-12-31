// Tienda de prueba para node --test: SQLite real (node:sqlite) con schema.sql
// y TODAS las migraciones, detras del fetch del Worker. El shim de D1 es lo
// minimo que usa la app: prepare/bind/first/all/run y batch transaccional.
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.ts';

export const DUENO = 'dueno@prueba.mx';
export const PRODUCTO = 'a1111111-1111-4111-8111-111111111111';

/** Clave de rastreo y monto del comprobante, sinteticos y unicos, para una transferencia de `debido` centavos (#593). */
let consecutivoClave = 0;
export const datosTransferencia = (debido: number) =>
  ({ clave_rastreo: `PRUEBA${String(++consecutivoClave).padStart(10, '0')}`, monto_transferido: debido });

/** Autorización sintética; las pruebas de portal ejercitan la emisión real. */
export async function codigoPrueba(db: DatabaseSync, clienteId: string, maximo = 1_000_000): Promise<string> {
  const codigo = 'DC-' + Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString('base64url');
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codigo))).toString('hex');
  db.prepare('update clientes set auth_uid = coalesce(auth_uid, ?) where id = ?').run('prueba-' + clienteId, clienteId);
  const uid = db.prepare('select auth_uid from clientes where id = ?').get(clienteId)!.auth_uid;
  // El canje compara el vencimiento también con el reloj de SQLite, que `mock.timers` no mueve: el código vive 5 minutos desde el más tarde de los dos.
  const relojSqlite = Date.parse(db.prepare(`select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as t`).get()!.t as string);
  db.prepare(`insert into codigos_cliente (cliente_id, token_hash, auth_uid, maximo, creado_en, expira_en, venta_id)
    values (?, ?, ?, ?, ?, ?, '') on conflict(cliente_id) do update set token_hash=excluded.token_hash,
    maximo=excluded.maximo, creado_en=excluded.creado_en, expira_en=excluded.expira_en, venta_id=''`)
    .run(clienteId, hash, uid, maximo, new Date().toISOString(), new Date(Math.max(Date.now(), relojSqlite) + 300_000).toISOString());
  return codigo;
}

function d1(db: DatabaseSync) {
  const preparar = (sql: string) => {
    let args: unknown[] = [];
    const s = {
      bind(...a: unknown[]) { args = a.map((x) => (x === undefined ? null : x)); return s; },
      async first() { return db.prepare(sql).get(...(args as never[])) ?? null; },
      async all() { return { results: db.prepare(sql).all(...(args as never[])) }; },
      async run() { return { meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }; },
      // Una sentencia con returning devuelve sus filas, como D1 dentro de un batch.
      ejecutar() {
        if (/returning/i.test(sql)) { const results = db.prepare(sql).all(...(args as never[])); return { changes: results.length, results }; }
        return db.prepare(sql).run(...(args as never[]));
      },
    };
    return s;
  };
  return {
    prepare: preparar,
    // D1: el batch entero se confirma o se deshace.
    async batch(sentencias: ReturnType<typeof preparar>[]) {
      db.exec('begin');
      try {
        const salida = sentencias.map((s) => { const r = s.ejecutar() as { changes: number | bigint; results?: unknown[] }; return { meta: { changes: Number(r.changes) }, results: r.results }; });
        db.exec('commit');
        return salida;
      } catch (error) {
        db.exec('rollback');
        throw error;
      }
    },
  };
}

/** R2 en memoria: lo minimo que usa la app (get/put/delete/list). */
function r2() {
  const objetos = new Map<string, ArrayBuffer>();
  const metadatos = new Map<string, { etag: string; httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string> }>();
  return {
    objetos,
    async get(llave: string) {
      const datos = objetos.get(llave);
      return datos ? { ...metadatos.get(llave), body: new Response(datos).body!, arrayBuffer: async () => datos.slice(0) } : null;
    },
    async put(llave: string, valor: BodyInit, opciones?: R2PutOptions) {
      const datos = await new Response(valor).arrayBuffer();
      const condicion = opciones?.onlyIf as R2Conditional | undefined;
      if (condicion?.etagDoesNotMatch === '*' && objetos.has(llave)) return null;
      if (condicion?.etagMatches && metadatos.get(llave)?.etag !== condicion.etagMatches) return null;
      const meta = { etag: crypto.randomUUID(), httpMetadata: opciones?.httpMetadata as R2HTTPMetadata | undefined, customMetadata: opciones?.customMetadata };
      objetos.set(llave, datos); metadatos.set(llave, meta);
      return meta;
    },
    async delete(llave: string) { objetos.delete(llave); metadatos.delete(llave); },
    async list(opciones?: R2ListOptions) {
      const llaves = [...objetos.keys()].filter((k) => k.startsWith(opciones?.prefix ?? '')).sort();
      const desde = opciones?.cursor ? llaves.findIndex((k) => k > opciones.cursor!) : 0;
      const pagina = desde < 0 ? [] : llaves.slice(desde, desde + (opciones?.limit ?? 1000));
      return { objects: pagina.map((key) => ({ key, customMetadata: metadatos.get(key)?.customMetadata })), truncated: desde >= 0 && desde + pagina.length < llaves.length, cursor: pagina.at(-1) };
    },
  };
}

export function tienda() {
  const db = new DatabaseSync(':memory:');
  const archivos = ['schema.sql', ...readdirSync('.').filter((f) => /^migracion-\d+/.test(f)).sort()];
  for (const f of archivos) db.exec(readFileSync(f, 'utf8'));
  db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, 'Isaac', 'dueno', 1, '', '')`).run(DUENO);
  db.prepare(`insert into productos (id, codigo, nombre, precio, stock, semana_ingreso, creado_en, actualizado_en)
              values (?, 'ED-000001', 'Ventilador', 25000, 50, 'S40', '', '')`).run(PRODUCTO);
  const env = { DB: d1(db), FOTOS: r2(), ACCESS_EQUIPO: 'local', DEV_USUARIO: DUENO,
    BASES_APROBADAS_VERSION: 'prueba-1', PORTAL_REGISTRO_ABIERTO: 'si', PREMIOS_APERTURA: 'si', PROMOCION_INICIO: '2020-01-01T00:00:00Z',
    PORTAL_BASES_TEXTO: 'Bases sintéticas de prueba.', PORTAL_AVISO_TEXTO: 'Aviso sintético de prueba.',
  } as unknown as Env;
  // Lo que la app deja para despues de responder (ctx.waitUntil): `esperar()` lo termina.
  const pendientes: Promise<unknown>[] = [];
  const ctx = { waitUntil(p: Promise<unknown>) { pendientes.push(p); }, passThroughOnException() {} };
  const esperar = async () => { await Promise.allSettled(pendientes.splice(0)); };
  const enviar = (ruta: string, cuerpo?: unknown, metodo = 'POST', encabezados: Record<string, string> = {}) =>
    worker.fetch!(
      new Request(`https://caja.prueba${ruta}`, cuerpo === undefined ? { headers: encabezados } : {
        method: metodo, headers: { 'content-type': 'application/json', ...encabezados }, body: JSON.stringify(cuerpo),
      }) as never,
      env,
      ctx as never,
    );
  const pedir = async (ruta: string, cuerpo?: unknown, metodo = 'POST', encabezados: Record<string, string> = {}) => {
    const r = await enviar(ruta, cuerpo, metodo, encabezados);
    // Las redirecciones (OAuth) no traen cuerpo: `ubicacion` es su destino.
    return { status: r.status, cuerpo: (await r.json().catch(() => ({}))) as Record<string, any>, ubicacion: r.headers.get('location') };
  };
  // Para lo que no es JSON (los CSV): el cuerpo en texto y las cabeceras.
  const pedirTexto = async (ruta: string) => {
    const r = await enviar(ruta);
    // ignoreBOM: text() se come el BOM y las pruebas quieren verlo.
    return { status: r.status, texto: new TextDecoder('utf-8', { ignoreBOM: true }).decode(await r.arrayBuffer()), tipo: r.headers.get('content-type') ?? '' };
  };
  return { db, env, pedir, pedirTexto, esperar, ctx, enviar };
}
