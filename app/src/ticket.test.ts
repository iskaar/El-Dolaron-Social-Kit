// node --test src/ticket.test.ts
// Ticket del cliente de la compra en línea (#1118, Tarea 9): GET /api/en-linea/ticket/<clave>, el correo «listo» (avisarListo),
// la página que lo dibuja (ticket.html + ticket-cliente.js, vistaDe) y su ruta en el host público. SQLite real con todas las migraciones;
// Mercado Pago es un fetch de mentira que se restaura al terminar cada prueba.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tienda, PRODUCTO, DUENO } from './prueba-d1.ts';
import worker from './worker.ts';
import { procesarPago, avisarListo, textoCorreo } from './en-linea.ts';
import { vencerPedidos } from './pedidos.ts';
import { vistaDe } from '../public/ticket-cliente.js';

const ID = 'd4444444-4444-4444-8444-444444444444';
const ED2 = 'b2222222-2222-4222-8222-222222222222';
const SECRETOS = { MP_ACCESS_TOKEN: 'token-de-prueba', MP_FIRMA_SECRETA: 'secreto-de-prueba', MP_RUTA_NOTIFICACIONES: 'ruta-de-prueba' };
const ANA = { id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' };

const fetchReal = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetchReal; });

let correos: { to: string; subject: string; text: string }[] = [];
let pagosMP: Record<string, Record<string, unknown>> = {};
let lecturasDePago: string[] = [];
let db: ReturnType<typeof tienda>['db'];

type T = ReturnType<typeof montar>;
/** Tienda con host público, los tres secretos, correo de mentira y dos piezas a la venta (ED-000001 $250 y ED-000002 $100). */
function montar() {
  const t = tienda();
  db = t.db;
  db.prepare("update productos set estado_analisis = 'listo', foto_key = 'fotos/x.jpg' where id = ?").run(PRODUCTO);
  db.prepare(`insert into productos (id, codigo, nombre, precio, stock, estado_analisis, foto_key, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000002', 'Lámpara', 10000, 5, 'listo', 'fotos/x.jpg', 'S40', '', '')`).run(ED2);
  // Solo los correos al cliente: los avisos a gerencia (al dueño) son de en-linea.test.ts.
  Object.assign(t.env, { HOST_PORTAL: 'dolarones.prueba', ...SECRETOS, CORREO: { send: async (m: { to: string; subject: string; text: string }) => { if (m.to !== DUENO) correos.push(m); } } });
  correos = []; pagosMP = {}; lecturasDePago = [];
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    const pago = /\/v1\/payments\/([^/]+)$/.exec(u);
    if (pago) { lecturasDePago.push(pago[1]); return pagosMP[pago[1]] ? Response.json(pagosMP[pago[1]]) : new Response('{}', { status: 404 }); }
    if (u.endsWith('/checkout/preferences')) return Response.json({ id: 'pref-1', init_point: 'https://mp/pagar' }, { status: 201 });
    return new Response('{}', { status: 201 });   // reembolsos
  }) as typeof fetch;
  return t;
}

const publico = (t: T, ruta: string, init?: RequestInit) => worker.fetch!(new Request(`https://dolarones.prueba${ruta}`, init) as never, t.env, t.ctx as never);
const comprar = async (t: T, cuerpo: Record<string, unknown>) => {
  const r = await publico(t, '/api/en-linea/comprar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const c = (await r.json()) as Record<string, any>;
  assert.equal(r.status, 201, JSON.stringify(c));
  return c.folio as number;
};
const pagoDe = (id = ID) => db.prepare('select * from pagos_en_linea where pedido_id = ?').get(id) as Record<string, any>;
/** Un pago aprobado en Mercado Pago por lo que esperaba el pedido. */
const aprobar = (pagoId: string, id = ID) => {
  pagosMP[pagoId] = { id: Number(pagoId), status: 'approved', external_reference: id, transaction_amount: pagoDe(id).esperado / 100, currency_id: 'MXN' };
};
const ver = async (t: T, clave: string, query = '') => {
  const r = await publico(t, `/api/en-linea/ticket/${clave}${query}`);
  const texto = await r.text();
  return { status: r.status, headers: r.headers, texto, cuerpo: JSON.parse(texto) as Record<string, any> };
};

/** Compra de Ana ya pagada (`por_confirmar`). `separar` / `mandar` / `llego` son los toques de Avisos por su ruta, como los hace el piso. */
async function pagado(cuerpo: Record<string, unknown> = ANA) {
  const t = montar();
  const folio = await comprar(t, cuerpo);
  aprobar('1001', String(cuerpo.id));
  assert.equal(await procesarPago(t.env, t.ctx as never, '1001'), 'por_confirmar');
  await t.esperar();
  correos = [];   // el de «Recibimos tu pago» no es de esta prueba
  const toque = (accion: string) => async (producto = PRODUCTO) => { const r = await t.pedir(`/api/avisos/pedidos/${folio}/${producto}/${accion}`, {}); await t.esperar(); return r; };
  const clave = () => pagoDe(String(cuerpo.id)).clave as string;
  return { ...t, folio, clave, separar: toque('separar'), mandar: toque('mandar'), llego: toque('llego'), faltante: toque('faltante') };
}

test('ticket: clave equivocada → 404; por_confirmar → «confirmando», sin clave_corta ni qr', async () => {
  const t = montar();
  const folio = await comprar(t, ANA);
  const clave = pagoDe().clave as string;

  // Una clave que no existe, una mal formada y una casi buena: el mismo 404 con el mismo cuerpo (no dice cuál falló).
  const malas = [clave.slice(0, -1) + (clave.endsWith('A') ? 'B' : 'A'), clave.slice(0, 42), `${clave}x`, 'nada', '%41'.repeat(43), `${clave.slice(0, 40)}../..`];
  const respuestas = await Promise.all(malas.map((m) => ver(t, m)));
  for (const r of respuestas) assert.deepEqual([r.status, r.texto], [404, respuestas[0].texto]);
  // El folio solo no entrega nada (R16).
  assert.equal((await ver(t, String(folio))).status, 404);

  // Sin pagar: por pagar, con el regreso a Mercado Pago.
  const sin = await ver(t, clave);
  assert.equal(sin.status, 200);
  assert.equal(sin.headers.get('cache-control'), 'no-store');
  assert.deepEqual([sin.cuerpo.estado, sin.cuerpo.folio, sin.cuerpo.url_pago, sin.cuerpo.total, sin.cuerpo.reembolsado],
    ['por_pagar', folio, 'https://mp/pagar', 25000, 0]);
  assert.deepEqual([sin.cuerpo.cobrado, sin.cuerpo.sin_reembolsar], [false, 0]);
  assert.deepEqual(sin.cuerpo.lineas, [{ nombre: 'Ventilador', precio: 25000 }]);
  assert.deepEqual(sin.cuerpo.faltantes, []);

  // Pagado y por confirmar: «confirmando», sin QR ni clave corta ni enlace de pago.
  aprobar('1001');
  assert.equal(await procesarPago(t.env, t.ctx as never, '1001'), 'por_confirmar');
  await t.esperar();
  const r = await ver(t, clave);
  assert.equal(r.cuerpo.estado, 'confirmando');
  for (const llave of ['clave_corta', 'qr', 'url_pago']) assert.equal(llave in r.cuerpo, false, llave);
  // R16: ni el teléfono, ni el correo, ni la dirección, ni la propia clave salen en el cuerpo.
  for (const secreto of ['4441112222', 'ana@ejemplo.mx', clave, pagoDe().clave_corta]) assert.equal(r.texto.includes(secreto), false, secreto);
  assert.deepEqual(Object.keys(r.cuerpo).sort(),
    ['cobrado', 'entrega', 'estado', 'faltantes', 'folio', 'guia', 'lineas', 'por_reembolsar', 'recoge_en_nombre', 'reembolsado', 'sin_reembolsar', 'total', 'viernes_envio']);
});

test('ticket: sin los secretos de Mercado Pago responde 404; el host público limita por IP; otros métodos 405', async () => {
  const t = montar();
  await comprar(t, ANA);
  const clave = pagoDe().clave as string;
  assert.equal((await publico(t, `/api/en-linea/ticket/${clave}`, { method: 'POST' })).status, 405);
  (t.env as any).LIMITE_PORTAL = { limit: async () => ({ success: false }) };
  assert.equal((await publico(t, `/api/en-linea/ticket/${clave}`)).status, 429);
  delete (t.env as any).LIMITE_PORTAL;
  delete (t.env as any).MP_ACCESS_TOKEN;
  assert.equal((await publico(t, `/api/en-linea/ticket/${clave}`)).status, 404);
});

test('ticket listo: qr = EDL-<folio>-<clave_corta>; con una pieza en camino es «confirmado» y sin qr', async () => {
  // Recoge en la misma tienda donde está la pieza: al separar la última queda lista.
  const t = await pagado();
  assert.equal((await ver(t, t.clave())).cuerpo.estado, 'confirmando');
  assert.deepEqual((await t.separar()).cuerpo, { ok: true });
  const listo = (await ver(t, t.clave())).cuerpo;
  assert.deepEqual([listo.estado, listo.qr, listo.clave_corta, listo.recoge_en_nombre, listo.total, listo.entrega],
    ['listo', `EDL-${t.folio}-${pagoDe().clave_corta}`, pagoDe().clave_corta, 'Soledad', 25000, 'tienda']);
  assert.match(listo.clave_corta, /^\d{6}$/);

  // La pieza está en Soledad y se recoge en Salk: confirmado (sin qr) hasta que llega.
  const otra = await pagado({ ...ANA, recoge_en: 'salk' });
  await otra.separar();
  const camino = (await ver(otra, otra.clave())).cuerpo;
  assert.equal(camino.estado, 'confirmado');
  assert.equal('qr' in camino, false);
  assert.equal('clave_corta' in camino, false);
  await otra.mandar();
  assert.equal((await ver(otra, otra.clave())).cuerpo.estado, 'confirmado');   // en camino: todavía no
  await otra.llego();
  const llegada = (await ver(otra, otra.clave())).cuerpo;
  assert.deepEqual([llegada.estado, llegada.qr, llegada.recoge_en_nombre], ['listo', `EDL-${otra.folio}-${pagoDe().clave_corta}`, 'Avenida Salk']);
});

test('ticket: entregado, envío (confirmado con viernes, enviado con guía) y cancelado', async () => {
  const t = await pagado();
  await t.separar();
  db.prepare("update pedidos set estado = 'vendido' where id = ?").run(ID);
  assert.equal((await ver(t, t.clave())).cuerpo.estado, 'entregado');

  const e = await pagado({ ...ANA, entrega: 'envio', direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000' });
  await e.separar();
  const confirmado = (await ver(e, e.clave())).cuerpo;
  assert.deepEqual([confirmado.estado, confirmado.entrega, confirmado.guia, confirmado.total, 'qr' in confirmado], ['confirmado', 'envio', '', 34900, false]);
  assert.match(confirmado.viernes_envio, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(new Date(`${confirmado.viernes_envio}T12:00:00Z`).getUTCDay(), 5);
  assert.equal(JSON.stringify(confirmado).includes('Calle Uno'), false);   // la dirección no sale
  db.prepare("update pedidos set guia = 'GUIA123' where id = ?").run(ID);
  const enviado = (await ver(e, e.clave())).cuerpo;
  assert.deepEqual([enviado.estado, enviado.guia], ['enviado', 'GUIA123']);

  // Sin pagar y vencido: cancelado, sin reembolso (nunca se cobró).
  const v = montar();
  await comprar(v, ANA);
  db.prepare("update pedidos set vence_en = '2020-01-01T00:00:00.000Z' where id = ?").run(ID);
  assert.equal((await ver(v, pagoDe().clave)).cuerpo.estado, 'cancelado');   // aunque el cron no haya pasado
  assert.equal(await vencerPedidos(v.env), 1);
  const vencido = (await ver(v, pagoDe().clave)).cuerpo;
  assert.deepEqual([vencido.estado, vencido.reembolsado, 'url_pago' in vencido, vencido.cobrado, vencido.sin_reembolsar], ['cancelado', 0, false, false, 0]);
  // La app no sabe si Mercado Pago cobró algo que nunca le avisó: no lo afirma; ofrece el WhatsApp con el folio.
  const vistaVencido = vistaDe(vencido);
  assert.deepEqual(vistaVencido.lineas, [`Este pedido se canceló porque no recibimos tu pago. Si pagaste, escríbenos por WhatsApp con tu folio P-${vencido.folio}.`]);
  assert.equal(vistaVencido.ayuda, `https://wa.me/524445437754?text=${encodeURIComponent(`Hola, mi pedido P-${vencido.folio} se canceló y quiero revisar mi pago.`)}`);

  // Pagó tarde: se reembolsa completo y solo.
  aprobar('2002');
  assert.equal(await procesarPago(v.env, v.ctx as never, '2002'), 'reembolsado');
  await v.esperar();
  const tarde = (await ver(v, pagoDe().clave)).cuerpo;
  assert.deepEqual([tarde.estado, tarde.reembolsado, tarde.cobrado, tarde.sin_reembolsar], ['cancelado', 25000, true, 0]);
  assert.match(vistaDe(tarde).lineas.join('|'), /Te reembolsamos \$250 a tu tarjeta\. Tu banco puede tardar/);
});

test('un pedido aplicado cancelado sin devolver el dinero (como lo dejaba «Cancelar apartado» antes de «Cancelar y reembolsar»): el ticket no dice «No te cobramos nada» ni promete una devolución', async () => {
  const t = await pagado();
  await t.separar();
  // Ya no hay ruta que lo deje así (la de Pedidos responde 409 a un pedido en línea); queda el estado por si existe uno de antes.
  db.prepare("update pedidos set estado = 'cancelado' where folio = ?").run(t.folio);
  const r = await ver(t, t.clave());
  assert.deepEqual([r.cuerpo.estado, r.cuerpo.cobrado, r.cuerpo.reembolsado, r.cuerpo.sin_reembolsar], ['cancelado', true, 0, 25000]);
  for (const secreto of ['4441112222', 'ana@ejemplo.mx', t.clave()]) assert.equal(r.texto.includes(secreto), false, secreto);
  const v = vistaDe(r.cuerpo);
  const texto = v.lineas.join('|');
  assert.equal(/No te cobramos nada|Te reembolsamos|\$250/.test(texto), false, texto);
  assert.match(texto, new RegExp(`WhatsApp con tu folio P-${t.folio}\\b`));
  assert.deepEqual(v.piezas, []);
  assert.equal(v.ayuda, `https://wa.me/524445437754?text=${encodeURIComponent(`Hola, mi pedido P-${t.folio} se canceló y quiero revisar mi pago.`)}`);

  // Con una pieza que faltó antes, el reembolso parcial tampoco se presenta como el reembolso de todo.
  const u = await pagado({ ...ANA, id: 'f6666666-6666-4666-8666-666666666666', telefono: '4441114444', codigos: ['ED-000001', 'ED-000002'] });
  await u.faltante(ED2);
  await u.separar();
  db.prepare("update pedidos set estado = 'cancelado' where folio = ?").run(u.folio);
  const p = (await ver(u, u.clave())).cuerpo;
  assert.deepEqual([p.estado, p.cobrado, p.reembolsado, p.sin_reembolsar], ['cancelado', true, 10000, 25000]);
  assert.equal(/Te reembolsamos|\$100/.test(vistaDe(p).lineas.join('|')), false);
});

test('ticket con ?pago= aplica el pago si la notificación no ha llegado', async () => {
  const t = montar();
  await comprar(t, ANA);
  const clave = pagoDe().clave as string;
  aprobar('1001');
  // Solo dígitos (a lo más 20): lo demás ni se lee en Mercado Pago.
  for (const mal of ['abc', '10 01', '1001;x', '1'.repeat(21), '%31', '']) await ver(t, clave, `?pago=${encodeURIComponent(mal)}`);
  assert.deepEqual([lecturasDePago, pagoDe().estado], [[], 'creado']);
  // El cliente regresó antes que la notificación.
  const r = await ver(t, clave, '?pago=1001');
  assert.deepEqual([r.cuerpo.estado, pagoDe().estado, pagoDe().pago_id], ['confirmando', 'por_confirmar', '1001']);
  // Ya no está `creado`: no se vuelve a preguntar a Mercado Pago.
  await t.esperar();
  assert.deepEqual([(await ver(t, clave, '?pago=1001')).cuerpo.estado, lecturasDePago], ['confirmando', ['1001']]);
  assert.equal(correos.length, 1);   // «Recibimos tu pago», una vez

  // Un pago de otro pedido no cambia de pedido el ticket: se responde el de la clave.
  const otro = montar();
  await comprar(otro, ANA);
  await comprar(otro, { ...ANA, id: 'e5555555-5555-4555-8555-555555555555', codigos: ['ED-000002'], telefono: '4441113333', correo: 'otra@ejemplo.mx' });
  aprobar('3003', 'e5555555-5555-4555-8555-555555555555');
  const suyo = await ver(otro, pagoDe().clave, '?pago=3003');
  assert.deepEqual([suyo.cuerpo.estado, suyo.cuerpo.lineas], ['por_pagar', [{ nombre: 'Ventilador', precio: 25000 }]]);
  assert.equal(pagoDe('e5555555-5555-4555-8555-555555555555').estado, 'por_confirmar');
});

test('avisarListo: un solo correo aunque se llame dos veces; se manda al marcar «llegó» la última pieza', async () => {
  // Recoger en la tienda de la pieza: el correo «listo» sale al aplicar el pago, una vez.
  const t = await pagado();
  await t.separar();
  assert.deepEqual(correos.map((c) => c.subject), [`Tu pedido está listo · P-${t.folio}`]);
  assert.equal(correos[0].to, 'ana@ejemplo.mx');
  assert.ok(correos[0].text.includes('Recógelo en Soledad'), correos[0].text);
  assert.ok(correos[0].text.includes(`https://dolarones.prueba/pedido/${t.clave()}`));
  assert.ok(pagoDe().listo_avisado_en);
  await avisarListo(t.env, t.ctx as never, ID);
  await avisarListo(t.env, t.ctx as never, ID);
  await t.esperar();
  assert.equal(correos.length, 1);

  // Otra sucursal: al aplicar sale «Pedido confirmado» (una vez: aplicar pasa una sola vez); «listo» sale al marcar «llegó» la pieza.
  const o = await pagado({ ...ANA, recoge_en: 'salk' });
  await o.separar();
  await o.mandar();
  assert.deepEqual(correos.map((c) => c.subject), [`Pedido confirmado · P-${o.folio}`]);
  assert.equal(correos[0].to, 'ana@ejemplo.mx');
  assert.ok(correos[0].text.includes('Te avisamos cuando esté listo para recoger en Avenida Salk.'), correos[0].text);
  assert.ok(correos[0].text.includes(`https://dolarones.prueba/pedido/${o.clave()}`));
  assert.equal(pagoDe().listo_avisado_en, null);   // la marca es solo de «listo»
  await avisarListo(o.env, o.ctx as never, ID);   // aún no está lista: nada (ni otro «confirmado»)
  await o.esperar();
  assert.equal(correos.length, 1);
  await o.llego();
  assert.deepEqual(correos.map((c) => c.subject), [`Pedido confirmado · P-${o.folio}`, `Tu pedido está listo · P-${o.folio}`]);
  assert.ok(correos[1].text.includes('Recógelo en Avenida Salk'), correos[1].text);
  await Promise.all([avisarListo(o.env, o.ctx as never, ID), avisarListo(o.env, o.ctx as never, ID)]);
  await o.esperar();
  assert.equal(correos.length, 2);

  // Envío: al aplicarse queda confirmado y sale el correo con el viernes del envío, una vez.
  const e = await pagado({ ...ANA, entrega: 'envio', direccion: 'Calle Uno 123, Centro, San Luis Potosí, 78000' });
  await e.separar();
  assert.deepEqual(correos.map((c) => c.subject), [`Pedido confirmado · P-${e.folio}`]);
  const viernes = (await ver(e, e.clave())).cuerpo.viernes_envio as string;
  assert.match(correos[0].text, /Sale en el envío del viernes \d{1,2} de [a-z]+\./);
  assert.ok(correos[0].text.includes(`viernes ${Number(viernes.slice(8))} de `), correos[0].text);
  await avisarListo(e.env, e.ctx as never, ID);
  await e.esperar();
  assert.equal(correos.length, 1);
});

test('faltante: el ticket trae la pieza con su importe y el nuevo total; si faltan todas, cancelado con reembolso completo', async () => {
  const t = await pagado({ ...ANA, codigos: ['ED-000001', 'ED-000002'] });
  assert.equal((await t.faltante(ED2)).status, 200);
  const r = (await ver(t, t.clave())).cuerpo;
  assert.deepEqual([r.estado, r.lineas, r.faltantes, r.total, r.reembolsado],
    ['confirmando', [{ nombre: 'Ventilador', precio: 25000 }], [{ nombre: 'Lámpara', importe: 10000 }], 25000, 10000]);
  assert.match(correos.at(-1)!.text, /Tu pedido queda en \$250\.00/);
  // «Te reembolsamos» solo con el reembolso hecho; pendiente o fallido, «Vamos a reembolsarte».
  assert.equal(r.por_reembolsar, 0);
  assert.match(vistaDe(r).lineas.join('|'), /Te reembolsamos \$100 a tu tarjeta/);
  for (const estado of ['pendiente', 'fallido']) {
    db.prepare("update reembolsos_en_linea set estado = ? where pedido_id = ? and motivo = 'faltante'").run(estado, ID);
    const espera = (await ver(t, t.clave())).cuerpo;
    assert.deepEqual([espera.reembolsado, espera.por_reembolsar], [10000, 10000], estado);
    const texto = vistaDe(espera).lineas.join('|');
    assert.match(texto, /Vamos a reembolsarte \$100\./, estado);
    assert.doesNotMatch(texto, /Te reembolsamos/, estado);
    assert.doesNotMatch(vistaDe(espera).piezas.map((p: { texto: string }) => p.texto).join('|'), /reembolsado/, estado);
  }
  db.prepare("update reembolsos_en_linea set estado = 'hecho' where pedido_id = ?").run(ID);
  await t.separar();
  assert.equal((await ver(t, t.clave())).cuerpo.estado, 'listo');

  const u = await pagado({ ...ANA, id: 'f6666666-6666-4666-8666-666666666666', telefono: '4441114444' });
  assert.equal((await u.faltante()).status, 200);
  const c = (await ver(u, u.clave())).cuerpo;
  assert.deepEqual([c.estado, c.lineas, c.faltantes, c.total, c.reembolsado], ['cancelado', [], [{ nombre: 'Ventilador', importe: 25000 }], 0, 25000]);
  const mail = correos.at(-1)!;
  assert.match(mail.text, /cancelamos tu pedido/);
  assert.equal(mail.text.includes('queda en'), false);
  assert.equal(mail.text.includes('$0.00'), false);
});

test('textoCorreo: faltante sin nada que quede dice que se canceló y se reembolsó todo; confirmado con viernes dice el día', () => {
  const d = { folio: 12, enlace: 'https://dolarones.prueba/pedido/k', pieza: 'Ventilador', importe: 25000 };
  const queda = textoCorreo('faltante', { ...d, total: 10000 });
  assert.match(queda.texto, /Tu pedido queda en \$100\.00/);
  const cancelado = textoCorreo('faltante', { ...d, total: 0 });
  assert.match(cancelado.asunto, /^Cancelamos tu pedido P-12$/);
  assert.match(cancelado.texto, /cancelamos tu pedido y te devolvemos todo lo que pagaste/);
  assert.ok(cancelado.texto.includes('$250.00') && cancelado.texto.includes('Ventilador') && cancelado.texto.includes(d.enlace));
  assert.equal(cancelado.texto.includes('$0.00'), false);
  assert.match(textoCorreo('confirmado', { ...d, total: 25000, viernes: 'viernes 19 de diciembre' }).texto, /Sale en el envío del viernes 19 de diciembre\./);
  assert.match(textoCorreo('confirmado', { ...d, total: 25000, recoge: 'Salk' }).texto, /listo para recoger en Salk/);
});

/* ---------- la página ---------- */

const base = { folio: 1234, estado: 'confirmando', lineas: [{ nombre: 'Sudadera Nike · M', precio: 25000 }, { nombre: 'Pantalón Levi\'s · 32', precio: 20000 }],
  faltantes: [], total: 45000, reembolsado: 0, entrega: 'tienda', recoge_en_nombre: 'Soledad', viernes_envio: null, guia: '' };

test('vistaDe: faltante tachado con su importe; por_pagar ofrece volver a Mercado Pago', () => {
  const v = vistaDe({ ...base, estado: 'confirmando', lineas: [base.lineas[0]], total: 25000, reembolsado: 20000, faltantes: [{ nombre: 'Pantalón Levi\'s · 32', importe: 20000 }] });
  assert.equal(v.qr, null);
  assert.match(v.titulo, /Pedido P-1234/);
  // La pieza tachada dice «reembolso», sin afirmar que ya salió: eso lo dice la línea de abajo según el estado del reembolso.
  assert.deepEqual(v.piezas, [{ texto: 'Sudadera Nike · M · $250', tachada: false }, { texto: 'Pantalón Levi\'s · 32 · reembolso $200', tachada: true }]);
  assert.ok(v.lineas.some((l: string) => /Recibimos tu pago de \$450/.test(l)), v.lineas.join('|'));   // lo pagado = lo que queda + lo reembolsado
  assert.ok(v.lineas.some((l: string) => /Te reembolsamos \$200/.test(l)));
  assert.equal(v.pagar, null);
  // Con parte del reembolso aún sin salir: lo hecho en pasado y lo pendiente en futuro.
  const parte = vistaDe({ ...base, estado: 'confirmando', total: 15000, reembolsado: 30000, por_reembolsar: 20000 }).lineas.join('|');
  assert.match(parte, /Te reembolsamos \$100 a tu tarjeta/);
  assert.match(parte, /Vamos a reembolsarte \$200\./);
  const todo = vistaDe({ ...base, estado: 'cancelado', lineas: [], total: 0, reembolsado: 45000, por_reembolsar: 45000, cobrado: true, sin_reembolsar: 0 }).lineas.join('|');
  assert.match(todo, /Vamos a reembolsarte \$450\./);
  assert.doesNotMatch(todo, /Te reembolsamos/);

  const p = vistaDe({ ...base, estado: 'por_pagar', url_pago: 'https://mp/pagar', total: 45000 });
  assert.equal(p.pagar, 'https://mp/pagar');
  assert.ok(p.lineas.some((l: string) => /30 minutos/.test(l)), p.lineas.join('|'));
  assert.ok(p.lineas.some((l: string) => /Total \$450/.test(l)), p.lineas.join('|'));
  // Un enlace que no es de https no se ofrece.
  assert.equal(vistaDe({ ...base, estado: 'por_pagar', url_pago: 'javascript:alert(1)' }).pagar, null);

  // Cancelado: dice si hubo reembolso.
  const sin = vistaDe({ ...base, estado: 'cancelado', reembolsado: 0, cobrado: false, sin_reembolsar: 0 });
  assert.deepEqual(sin.lineas, ['Este pedido se canceló porque no recibimos tu pago. Si pagaste, escríbenos por WhatsApp con tu folio P-1234.']);
  assert.match(sin.ayuda, /^https:\/\/wa\.me\/524445437754\?text=/);
  assert.deepEqual(sin.piezas, []);   // un cancelado no lista piezas como si el pedido estuviera vivo
  const con = vistaDe({ ...base, estado: 'cancelado', lineas: [], faltantes: [{ nombre: 'Sudadera Nike · M', importe: 45000 }], total: 0, reembolsado: 45000, cobrado: true, sin_reembolsar: 0 });
  assert.ok(con.lineas.some((l: string) => /Te reembolsamos \$450/.test(l) && /tu banco/i.test(l)), con.lineas.join('|'));
  assert.deepEqual(con.piezas, []);
  assert.equal(con.ayuda, null);
});

test('vistaDe: listo trae el qr y la clave corta; confirmado no; envío dice el viernes y después la guía', () => {
  const listo = vistaDe({ ...base, estado: 'listo', qr: 'EDL-1234-123456', clave_corta: '123456' });
  assert.equal(listo.qr, 'EDL-1234-123456');
  assert.match(listo.titulo, /Listo para recoger/);
  assert.ok(listo.lineas.some((l: string) => /Enséñalo en caja/.test(l)), listo.lineas.join('|'));
  assert.ok(listo.lineas.some((l: string) => l === 'Recoge en Soledad.'));   // sin horario: no hay uno solo para las tres tiendas (#1032)
  assert.equal(/\d a \d|a\. m\./.test(JSON.stringify(vistaDe({ ...base, estado: 'confirmando' }).lineas)), false);
  assert.ok(listo.lineas.some((l: string) => /Clave: 123456/.test(l)));
  assert.ok(listo.lineas.some((l: string) => /Total pagado: \$450/.test(l)));
  // Sin `qr` en el ticket (otro estado) no hay qr aunque la vista lo reciba suelto.
  assert.equal(vistaDe({ ...base, estado: 'confirmado' }).qr, null);
  assert.ok(vistaDe({ ...base, estado: 'confirmado' }).lineas.some((l: string) => /Te avisamos por correo cuando estén listas para recogerse en Soledad/.test(l)));

  const envio = { ...base, entrega: 'envio', viernes_envio: '2026-12-18' };
  assert.ok(vistaDe({ ...envio, estado: 'confirmado' }).lineas.some((l: string) => /Sale el viernes 18 de diciembre/.test(l)));
  assert.ok(vistaDe({ ...envio, estado: 'enviado', guia: 'GUIA123' }).lineas.some((l: string) => /Guía: GUIA123/.test(l)));
  assert.ok(vistaDe({ ...base, estado: 'entregado' }).lineas.some((l: string) => /entregado/i.test(l)));
});

test('vistaDe: el nombre de una pieza es texto, nunca HTML (la vista no escapa: el DOM usa textContent)', () => {
  const v = vistaDe({ ...base, lineas: [{ nombre: '<img src=x onerror=alert(1)>', precio: 100 }] });
  assert.equal(v.piezas[0].texto, '<img src=x onerror=alert(1)> · $1');
  const js = readFileSync('public/ticket-cliente.js', 'utf8');
  assert.equal(/innerHTML\s*=(?!=)/.test(js.replace(/\$\('qr'\)\.innerHTML/g, '')), false);   // solo el SVG del QR (que sale del generador) entra como HTML
});

test('ticket.html: noindex, sin recursos de terceros, sin script en línea, con la hoja del portal', () => {
  const html = readFileSync('public/ticket.html', 'utf8');
  assert.match(html, /<meta name="robots" content="noindex"/);
  assert.match(html, /<link rel="stylesheet" href="\/portal\.css">/);
  assert.match(html, /<script type="module" src="\/ticket-cliente\.js"><\/script>/);
  assert.equal(/<script(?![^>]*\ssrc=)/.test(html), false);
  assert.deepEqual(html.match(/https?:\/\/[^"'\s)]+/g)?.filter((u) => !/^https:\/\/eldolaron\.com\/?$/.test(u)) ?? [], []);
  const js = readFileSync('public/ticket-cliente.js', 'utf8');
  assert.deepEqual(js.match(/https?:\/\//g) ?? [], []);
  // Los datos del pedido no van en el HTML.
  assert.equal(/P-\d|\$\d/.test(html), false);
});

test('la página manda el pago de Mercado Pago en cada sondeo mientras siga «por pagar», y quita su query de la barra', async () => {
  const poner = (nombre: string, valor: unknown) => Object.defineProperty(globalThis, nombre, { value: valor, configurable: true, writable: true });
  const nodo = () => ({ textContent: '', hidden: false, href: '', innerHTML: '', classList: { toggle() {} }, replaceChildren() {} });
  const nodos = new Map<string, ReturnType<typeof nodo>>();
  const pedidas: string[] = [], reemplazos: string[] = [], sondeos: (() => void)[] = [];
  const estados = ['por_pagar', 'por_pagar', 'confirmando', 'confirmando'];
  const originales = { setTimeout: globalThis.setTimeout, fetch: globalThis.fetch };
  const clave = 'A'.repeat(43);
  poner('document', { getElementById: (id: string) => nodos.get(id) ?? nodos.set(id, nodo()).get(id), createElement: nodo });
  poner('location', { pathname: `/pedido/${clave}`, search: '?collection_id=1001&payment_id=1001&status=approved' });
  poner('history', { replaceState: (_: unknown, __: string, ruta: string) => { reemplazos.push(ruta); } });
  globalThis.fetch = (async (url: string) => {
    pedidas.push(url);
    return Response.json({ ...base, estado: estados[pedidas.length - 1] ?? 'confirmando', cobrado: false, sin_reembolsar: 0 });
  }) as typeof fetch;
  globalThis.setTimeout = ((fn: () => void) => { sondeos.push(fn); return 0; }) as unknown as typeof setTimeout;
  const listo = () => new Promise((r) => setImmediate(r));
  try {
    await import(new URL('../public/ticket-cliente.js?sondeo', import.meta.url).href);
    for (let i = 0; i < 3; i++) { await listo(); await listo(); sondeos.shift()!(); }
    await listo(); await listo();
    assert.deepEqual(reemplazos, [`/pedido/${clave}`]);   // sin lo que agregó Mercado Pago
    assert.deepEqual(pedidas, [`/api/en-linea/ticket/${clave}?pago=1001`, `/api/en-linea/ticket/${clave}?pago=1001`, `/api/en-linea/ticket/${clave}?pago=1001`,
      `/api/en-linea/ticket/${clave}`]);   // ya «confirmando»: el pago ya está registrado
  } finally {
    globalThis.setTimeout = originales.setTimeout; globalThis.fetch = originales.fetch;
    for (const n of ['document', 'location', 'history']) delete (globalThis as Record<string, unknown>)[n];
  }
});

/** Lo que sirve Assets: solo lo que existe en public (el pedido `/ticket` es ticket.html, como `/portal` es portal.html). */
const assets = { async fetch(request: Request) {
  const ruta = new URL(request.url).pathname;
  const archivo = ruta === '/ticket' ? 'ticket.html' : ruta.slice(1);
  return archivo && existsSync(`public/${archivo}`) && !archivo.endsWith('/')
    ? new Response(readFileSync(`public/${archivo}`), { headers: { 'content-type': archivo.endsWith('.html') ? 'text/html' : 'text/javascript' } })
    : new Response('no', { status: 404 });
} } as unknown as Fetcher;

test('host público: /pedido/<clave> sirve ticket.html y /ticket-cliente.js; en el host del personal no existen', async () => {
  const t = montar();
  (t.env as any).ASSETS = assets;
  await comprar(t, ANA);
  const clave = pagoDe().clave as string;
  const pagina = await publico(t, `/pedido/${clave}`);
  assert.equal(pagina.status, 200);
  assert.match(await pagina.text(), /<meta name="robots" content="noindex"/);
  assert.equal(pagina.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(pagina.headers.get('cache-control'), 'no-store');
  assert.equal(pagina.headers.get('x-content-type-options'), 'nosniff');
  const csp = pagina.headers.get('content-security-policy')!;
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /default-src 'self'/);
  assert.equal((await publico(t, `/pedido/${clave}`, { method: 'HEAD' })).status, 200);
  const js = await publico(t, '/ticket-cliente.js');
  assert.equal(js.status, 200);
  assert.match(await js.text(), /export function vistaDe/);
  // Cualquier clave bien formada sirve la misma página (ella pregunta a la API); lo demás es 404.
  assert.equal((await publico(t, `/pedido/${'A'.repeat(43)}`)).status, 200);
  for (const ruta of ['/pedido/', '/pedido', `/pedido/${clave.slice(1)}`, `/pedido/${clave}/x`, `/pedido/${clave}x`, '/ticket', '/ticket.html'])
    assert.equal((await publico(t, ruta)).status, 404, ruta);
  assert.equal((await publico(t, `/pedido/${clave}`, { method: 'POST' })).status, 404);

  // El host del personal (caja) no sirve la página ni la API del ticket.
  for (const ruta of [`/pedido/${clave}`, `/api/en-linea/ticket/${clave}`]) {
    const r = await t.enviar(ruta);
    assert.notEqual(r.status, 200, ruta);
    assert.equal((await r.text()).includes('noindex'), false, ruta);
  }
});

test('el log de una falla inesperada no lleva la clave del ticket', async () => {
  const t = montar();
  const clave = 'B'.repeat(43);
  const lineas: string[] = [];
  const errorReal = console.error;
  console.error = (...a: unknown[]) => { lineas.push(a.map(String).join(' ')); };
  try {
    // Assets cae al servir la página del ticket; el tope por IP cae en la API del ticket: los dos llegan al catch general.
    (t.env as any).ASSETS = { fetch: async () => { throw new Error('assets caído'); } };
    (t.env as any).LIMITE_PORTAL = { limit: async () => { throw new Error('tope caído'); } };
    for (const ruta of [`/pedido/${clave}`, `/api/en-linea/ticket/${clave}`]) assert.equal((await publico(t, ruta)).status, 500, ruta);
    const rutas = lineas.map((l) => JSON.parse(l)).filter((l) => l.mensaje === 'fallo en la peticion').map((l) => l.pathname);
    assert.deepEqual(rutas, ['/pedido/<clave>', '/api/en-linea/ticket/<clave>']);
    assert.equal(lineas.some((l) => l.includes(clave)), false);
  } finally { console.error = errorReal; }
});

test('/ticket.js del personal sigue siendo el de la caja (el del cliente es /ticket-cliente.js)', () => {
  assert.match(readFileSync('public/ticket.js', 'utf8'), /Desglose de un ticket ya cobrado/);
  assert.ok(existsSync('public/ticket-cliente.js'));
});
