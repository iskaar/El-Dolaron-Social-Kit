// node --test src/avisos-cliente.test.ts
// Mensajes automáticos a clientes de apartados (#1253): recordatorio, «ya está listo» y pago con plantilla. WhatsApp simulado:
// dentro y fuera de la ventana de 24 h, envío fallido y corrida repetida. SQLite real con todas las migraciones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tienda } from './prueba-d1.ts';
import { avisarApartados, avisarChat, plantillaPagoRechazado, textoPagoRechazado } from './whatsapp-cliente.ts';

const MEDIODIA = new Date('2027-01-10T18:00:00Z');   // 12:00 en la tienda
const HOY_VENCE = '2027-01-11T05:59:59.999Z';        // fin del día 10
const MANANA_VENCE = '2027-01-12T05:59:59.999Z';
const AYER = '2027-01-09T18:00:00.000Z';
const TEL = '4421234567';

function mundo(t0: { envio?: 'ok' | 'rechaza' | 'corta' } = {}) {
  const t = tienda();
  const kvDatos = new Map<string, string>();
  const meta: any[] = [];
  Object.assign(t.env as any, { WHATSAPP_ACCESS_TOKEN: 'token-meta', WHATSAPP_PHONE_NUMBER_ID: '1111', WHATSAPP_EVENTOS: {
    get: async (k: string, tipo?: string) => { const v = kvDatos.get(k) ?? null; return v !== null && tipo === 'json' ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { kvDatos.set(k, v); },
    list: async ({ prefix }: { prefix: string }) => ({ keys: [...kvDatos.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
  } });
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, opciones: RequestInit = {}) => {
    meta.push({ url: String(url), ...JSON.parse(String(opciones.body)) });
    if (t0.envio === 'corta') throw new Error('red');
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${meta.length}` }] }), { status: t0.envio === 'rechaza' ? 400 : 200 });
  }) as typeof fetch;
  test.after(() => { globalThis.fetch = original; });
  /** La persona escribió `horas` antes del mediodía de la prueba. */
  const escribio = (horas: number, telefono = TEL) => kvDatos.set(`event:${telefono}`, JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: '3333' },
    messages: [{ id: `in.${telefono}`, from: `521${telefono}`, type: 'text', text: { body: 'hola' }, timestamp: String(MEDIODIA.getTime() / 1000 - horas * 3600) }] } }] }] }));
  let folio = 0;
  /** Un apartado de $280 con $100 pagados, de ayer, que vence hoy, levantado en caja. */
  const pedido = (extra: Record<string, unknown> = {}, linea: Record<string, unknown> = {}) => {
    const fila = { id: crypto.randomUUID(), folio: ++folio, cliente: 'Carla Cliente', telefono: TEL, entrega: 'tienda', vendedora: 'dueno@prueba.mx',
      estado: 'apartado', vence_en: HOY_VENCE, anticipo: 10000, forma_pago: 'efectivo', caja: 'Caja 1', saldo: 10000, saldo_vence_en: HOY_VENCE,
      creado_en: AYER, actualizado_en: AYER, recoge_en: 'soledad', ...extra };
    t.db.prepare(`insert into pedidos (${Object.keys(fila).join(',')}) values (${Object.keys(fila).map(() => '?').join(',')})`).run(...Object.values(fila) as never[]);
    const l = { pedido_id: fila.id, producto_id: (t.db.prepare('select id from productos limit 1').get() as any).id, cantidad: 1, precio: 28000, tienda: 'soledad', ...linea };
    t.db.prepare(`insert into pedido_lineas (${Object.keys(l).join(',')}) values (${Object.keys(l).map(() => '?').join(',')})`).run(...Object.values(l) as never[]);
    return fila;
  };
  const config = (clave: string, valor: string) => t.db.prepare('insert or replace into config (clave, valor) values (?, ?)').run(clave, valor);
  const avisos = () => t.db.prepare('select tipo, estado from avisos_cliente order by rowid').all().map((a: any) => `${a.tipo}:${a.estado}`);
  return { ...t, meta, kvDatos, escribio, pedido, config, avisos, correr: (momento = MEDIODIA) => avisarApartados(t.env, momento) };
}

test('recordatorio: dentro de la ventana sale una sola vez, desde el número al que escribió la persona', async () => {
  const m = mundo();
  m.escribio(2);
  m.pedido();
  await m.correr();
  await m.correr();
  await m.correr(new Date(MEDIODIA.getTime() + 15 * 60_000));
  assert.equal(m.meta.length, 1);
  assert.match(m.meta[0].url, /\/3333\/messages$/);
  assert.equal(m.meta[0].to, `521${TEL}`);
  assert.match(m.meta[0].text.body, /^Hola Carla, te recordamos que tu apartado P-1 vence el 10 de enero\. Llevas pagado \$100\.00; al recoger pagas \$180\.00\. Recógelo en la tienda Soledad\. ¡Te esperamos!\n📍 /);
  assert.deepEqual(m.avisos(), ['recordatorio:enviado']);
});

test('recordatorio: fuera de la ventana no se manda nada, queda anotado y /pedidos dice a quién escribirle', async () => {
  const m = mundo();
  m.escribio(30);
  m.pedido();
  m.pedido({ telefono: '4449999999' });   // nunca escribió
  await m.correr();
  await m.correr();
  assert.equal(m.meta.length, 0);
  assert.deepEqual(m.avisos(), ['recordatorio:sin_ventana', 'recordatorio:sin_ventana']);
  const lista = (await m.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos;
  assert.equal(lista.length, 2);
  for (const p of lista) assert.match(p.avisos[0].texto, /te recordamos que tu apartado P-\d vence el 10 de enero/);
});

test('envío fallido (rechazo de Meta o red cortada): queda como fallo y no se reintenta solo', async () => {
  for (const envio of ['rechaza', 'corta'] as const) {
    const m = mundo({ envio });
    m.escribio(2);
    m.pedido();
    await m.correr();
    await m.correr();
    assert.equal(m.meta.length, 1, envio);
    assert.deepEqual(m.avisos(), ['recordatorio:fallo'], envio);
    assert.equal([...m.kvDatos.keys()].some((k) => k.startsWith('saliente:')), false);
  }
});

test('recordatorio: ni de noche, ni el mismo día del apartado, ni antes de tiempo, ni apagado, ni en línea ni de revendedora', async () => {
  const m = mundo();
  m.escribio(2);
  m.pedido({ creado_en: MEDIODIA.toISOString() });
  m.pedido({ vence_en: '2027-01-13T05:59:59.999Z' });
  m.pedido({ vendedora: 'en-linea', caja: '' });
  m.pedido({ vendedora: 'revendedora@prueba.mx', caja: '' });
  m.pedido({ vence_en: '2027-01-10T17:00:00.000Z' });   // ya venció
  await m.correr();
  m.pedido();
  await m.correr(new Date('2027-01-10T15:00:00Z'));   // 09:00
  await m.correr(new Date('2027-01-11T02:30:00Z'));   // 20:30
  m.config('recordatorio_dias_antes', '0');
  await m.correr();
  assert.equal(m.meta.length, 0);
  assert.deepEqual(m.avisos(), []);
});

test('recordatorio sin pago: pide el comprobante; con un pago por revisar no se manda', async () => {
  const m = mundo();
  m.escribio(2);
  m.pedido({ vendedora: 'whatsapp', caja: '', saldo: 0, anticipo: 0, vence_en: MANANA_VENCE });
  const revisando = m.pedido({ vendedora: 'whatsapp', caja: '', saldo: 0, anticipo: 0 });
  m.db.prepare("insert into pagos_reportados (pedido_id, solicitud_id, comprobante_key, reportado_por, reportado_en) values (?, 'uno', 'comprobantes/x.jpg', 'whatsapp', '')").run(revisando.id);
  await m.correr();
  assert.equal(m.meta.length, 1);
  assert.match(m.meta[0].text.body, /vence el 11 de enero\. Todavía no registramos tu pago de \$100\.00\. Si ya transferiste, mándanos por aquí la foto del comprobante\.$/);
});

test('ya está listo: cuando la pieza llega de otra tienda o ya separaron lo apartado por WhatsApp; no a quien la vio apartar en caja', async () => {
  const m = mundo();
  m.escribio(2);
  m.pedido({ vence_en: MANANA_VENCE }, { separada_en: AYER });                                       // mostrador, a la mano
  m.pedido({ vence_en: MANANA_VENCE }, { separada_en: AYER, enviada_en: AYER });                     // va en camino
  m.pedido({ vendedora: 'whatsapp', caja: '', saldo: 0, anticipo: 0, creado_en: MEDIODIA.toISOString() }, { separada_en: AYER });   // sin pago
  m.config('recordatorio_dias_antes', '0');
  await m.correr();
  assert.equal(m.meta.length, 0);
  m.config('recordatorio_dias_antes', '1');
  m.pedido({}, { separada_en: AYER, enviada_en: AYER, llego_en: AYER });
  m.pedido({ vendedora: 'whatsapp', caja: '', vence_en: MANANA_VENCE }, { separada_en: AYER });
  await m.correr();
  await m.correr();
  const listos = m.meta.filter((e) => e.text.body.includes('ya está listo'));
  assert.equal(listos.length, 2);   // uno por pedido; los de mostrador solo reciben su recordatorio
  assert.equal(m.meta.length, 4);
  for (const e of listos) assert.match(e.text.body, /^Hola Carla, tu pedido P-\d ya está listo en la tienda Soledad\. Recógelo a más tardar el 1[01] de enero; menciona P-\d en caja\. Al recoger pagas \$180\.00\.\n📍 /);
  // A quien se le avisó «listo» hoy no se le manda además el recordatorio.
  assert.equal(m.db.prepare("select count(*) as n from avisos_cliente group by pedido_id order by n desc").get()!.n, 1);
});

test('pago fuera de la ventana: con el interruptor apagado no se cobra nada; encendido sale la plantilla una sola vez', async () => {
  const m = mundo();
  const p = m.pedido({ vendedora: 'whatsapp', caja: '' });
  m.db.prepare("insert into pedidos_whatsapp (pedido_id, chat, numero_id, creado_en) values (?, ?, '2222', '')").run(p.id, `521${TEL}`);
  const rechazar = (ref: string) => avisarChat(m.env, p.id, 'pago_rechazado', ref, textoPagoRechazado(1, 'no llegó.'), plantillaPagoRechazado(1, 'no llegó.'));
  assert.equal(await rechazar('a'), false);
  assert.equal(m.meta.length, 0);
  assert.deepEqual(m.avisos(), ['pago_rechazado:sin_ventana']);
  m.config('wa_pago_plantilla_activo', '1');
  assert.equal(await rechazar('b'), true);
  assert.equal(await rechazar('b'), false);   // reintento: no sale dos veces
  assert.equal(m.meta.length, 1);
  assert.match(m.meta[0].url, /\/2222\/messages$/);
  assert.deepEqual(m.meta[0].template, { name: 'pago_rechazado', language: { code: 'es_MX' },
    components: [{ type: 'body', parameters: [{ type: 'text', text: 'P-1' }, { type: 'text', text: 'no llegó' }] }] });
  // El interruptor no abre los mensajes gratis: el recordatorio fuera de ventana sigue sin salir.
  await m.correr();
  assert.equal(m.meta.length, 1);
  assert.deepEqual(m.avisos().slice(1), ['pago_rechazado:enviado', 'recordatorio:sin_ventana']);
  // Lo último del pago sí salió: el rechazo viejo sin ventana ya no se le pide a la tienda.
  const [fila] = (await m.pedir('/api/pedidos', undefined, 'GET')).cuerpo.pedidos;
  assert.deepEqual(fila.avisos.map((a: any) => a.tipo), ['recordatorio']);
});
