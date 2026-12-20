// node --test src/caja-point.test.ts
// Issue #1179: con terminal Mercado Pago Point, «Tarjeta» y «Mixto» mandan el monto a la terminal y la venta se registra solo si la terminal aprobó.
// Corre el cobrar() REAL de public/caja.html (las tres rutas de cobro) con la terminal y el servidor de mentira; la ventana y las pausas son de mentira también.
import test from 'node:test';
import assert from 'node:assert/strict';
import { montar, type Ruta, RUTAS } from './prueba-cobro.ts';

const res = (status: number, cuerpo: Record<string, unknown>) => ({ ok: status < 400, status, json: async () => cuerpo });
const RECHAZO = 'No hay existencia suficiente para completar la venta. Quita Ventilador: ya no está disponible.';
const A_PAGAR: Record<Ruta, number> = { normal: 30000, dolarones: 29000, pedido: 20000 };   // lo que queda por cobrar en dinero (sin Dolarones ni anticipo)
const EFECTIVO_MIXTO: Record<Ruta, string> = { normal: '100', dolarones: '100', pedido: '50' };

interface Llamada { ruta: string; metodo: string; cuerpo: any }
/** Servidor y terminal de mentira. `estados`: lo que va contestando GET /api/point/:folio (el último se repite). */
function servidor(estados: string[], opciones: { cobrar?: (cuerpo: any) => ReturnType<typeof res> | Promise<never>; ventas?: (cuerpo: any) => ReturnType<typeof res> } = {}) {
  const llamadas: Llamada[] = [];
  let sondeos = 0;
  const fetch = async (ruta: string, o: any) => {
    const cuerpo = o?.body ? JSON.parse(o.body) : null;
    llamadas.push({ ruta, metodo: o?.method ?? 'GET', cuerpo });
    if (ruta === '/api/point/cobrar') return opciones.cobrar ? opciones.cobrar(cuerpo) : res(200, { venta_id: cuerpo.venta_id, intento: 1, orden: 'ORD-1', estado: 'creado', monto: cuerpo.monto });
    if (ruta.endsWith('/cancelar')) return res(200, { estado: 'en_terminal' });
    if (ruta.startsWith('/api/point/')) return res(200, { estado: estados[Math.min(sondeos++, estados.length - 1)], orden: 'ORD-1' });
    return opciones.ventas ? opciones.ventas(cuerpo) : res(201, { id: cuerpo.id, ganados: 0, vale_emitido: null, saldo_pedido: null });
  };
  const ventas = () => llamadas.filter((l) => l.ruta === '/api/ventas');
  const cobros = () => llamadas.filter((l) => l.ruta === '/api/point/cobrar');
  return { fetch, llamadas, ventas, cobros };
}

for (const ruta of RUTAS) {
  test(`#1179 ruta ${ruta}: «Tarjeta» manda el monto a la terminal, espera la aprobación y registra la venta con la orden y el mismo folio`, async () => {
    const s = servidor(['en_terminal', 'en_terminal', 'aprobado']);
    const c = montar({ ruta, forma: 'tarjeta', point: true, fetch: s.fetch });
    await c.cobrar();
    assert.equal(s.cobros().length, 1);
    assert.equal(s.cobros()[0].cuerpo.monto, A_PAGAR[ruta]);
    assert.equal(s.cobros()[0].cuerpo.caja, 'Caja 1');
    assert.equal(s.llamadas.filter((l) => /^\/api\/point\/[^/]+$/.test(l.ruta) && l.ruta !== '/api/point/cobrar').length, 3, 'sondeó hasta la aprobación');
    assert.equal(s.ventas().length, 1);
    const venta = s.ventas()[0].cuerpo;
    assert.equal(venta.point_orden, 'ORD-1');
    assert.equal(venta.id, s.cobros()[0].cuerpo.venta_id, 'la venta lleva el folio con el que se cobró');
    assert.equal(venta.forma_pago, 'tarjeta');
    assert.match(c.$('aviso').textContent, /^Cobrado\./);
    assert.equal(c.impresos.length, 1);
  });

  test(`#1179 ruta ${ruta}: «Mixto» manda a la terminal solo la parte en tarjeta`, async () => {
    const s = servidor(['aprobado']);
    const c = montar({ ruta, forma: 'mixto', point: true, fetch: s.fetch });
    c.$('efectivo').value = EFECTIVO_MIXTO[ruta];
    await c.cobrar();
    assert.equal(s.cobros()[0].cuerpo.monto, A_PAGAR[ruta] - Number(EFECTIVO_MIXTO[ruta]) * 100);
    const venta = s.ventas()[0].cuerpo;
    assert.equal(venta.forma_pago, 'mixto');
    assert.equal(venta.efectivo, Number(EFECTIVO_MIXTO[ruta]) * 100);
    assert.equal(venta.point_orden, 'ORD-1');
  });

  test(`#1179 ruta ${ruta}: la terminal rechaza, vence o se cancela: mensaje claro, el ticket queda abierto y no se registra nada`, async () => {
    for (const [estado, mensaje] of [['rechazado', /no aprobó el cobro/], ['vencido', /venció sin que se pasara la tarjeta/], ['cancelado', /Cobro cancelado/]] as const) {
      const s = servidor(['en_terminal', estado]);
      const c = montar({ ruta, forma: 'tarjeta', point: true, fetch: s.fetch });
      await c.cobrar();
      assert.match(c.$('aviso').textContent, mensaje, estado);
      assert.match(c.$('aviso').textContent, /No se registró nada y el ticket sigue abierto/);
      assert.equal(c.$('aviso').style.color, '#D72B32');
      assert.equal(s.ventas().length, 0, estado);
      assert.equal(c.impresos.length, 0);
      assert.equal(c.guardadas.length, 0, 'tampoco se encola');
    }
  });

  test(`#1179 ruta ${ruta}: venta rechazada por el servidor con el cobro ya aprobado dice que NO se cobre otra vez; no reintenta sola`, async () => {
    const s = servidor(['aprobado'], { ventas: () => res(409, { error: RECHAZO }) });
    const c = montar({ ruta, forma: 'tarjeta', point: true, fetch: s.fetch });
    await c.cobrar();
    const aviso = c.$('aviso').textContent as string;
    assert.ok(aviso.startsWith(RECHAZO), aviso);
    assert.ok(aviso.includes(`El cobro de $${A_PAGAR[ruta] / 100} ya está aprobado en la terminal y queda ligado a este folio: no vuelvas a cobrar en la terminal.`), aviso);
    assert.match(aviso, /Corrige el ticket y toca otra vez el mismo botón de cobro/);
    assert.equal(s.ventas().length, 1);
    assert.equal(c.impresos.length, 0);
  });
}

test('#1179 «Cancelar cobro»: se pide la cancelación al servidor y se sigue sondeando hasta que la terminal lo confirma', async () => {
  const s = servidor(['en_terminal', 'cancelado']);
  let pedido = true;
  const c = montar({ point: true, fetch: s.fetch, contexto: { pointCancelaPedida: () => { const p = pedido; pedido = false; return p; } } });
  await c.cobrar();
  const cancelar = s.llamadas.filter((l) => l.ruta.endsWith('/cancelar'));
  assert.equal(cancelar.length, 1);
  assert.equal(cancelar[0].metodo, 'POST');
  assert.match(c.$('aviso').textContent, /Cobro cancelado\. No se registró nada/);
  assert.equal(s.ventas().length, 0);
});

test('#1179 el cliente alcanzó a pagar mientras se cancelaba: la terminal aprobó y la venta se registra', async () => {
  const s = servidor(['aprobado']);
  let pedido = true;
  const c = montar({ point: true, fetch: s.fetch, contexto: { pointCancelaPedida: () => { const p = pedido; pedido = false; return p; } } });
  await c.cobrar();
  assert.equal(s.ventas()[0].cuerpo.point_orden, 'ORD-1');
});

test('#1179 sin respuesta de la terminal (red, 5xx o sin terminal): se ofrece cobrar a mano; no registra nada hasta el siguiente toque, que es el flujo de hoy con su aviso de #944', async () => {
  for (const cobrar of [() => Promise.reject(new TypeError('Failed to fetch')) as Promise<never>, () => res(503, { error: 'x', sin_terminal: true }), () => res(500, {})]) {
    const textos: string[] = [];
    const s = servidor([], { cobrar, ventas: () => res(409, { error: RECHAZO }) });
    const c = montar({ point: true, fetch: s.fetch, contexto: { pointOpcionManual: async (t: string) => { textos.push(t); return 'manual'; } } });
    await c.cobrar();
    assert.equal(textos.length, 1);
    assert.match(textos[0], /Revisa la terminal: si ya muestra el cobro aprobado, NO cobres otra vez/);
    assert.equal(s.ventas().length, 0, 'todavía no se registró nada: falta que la terminal apruebe');
    assert.match(c.$('aviso').textContent, /^Cobra a mano: escribe \$300 en la terminal y, cuando apruebe, toca otra vez el botón «Tarjeta»\./);
    assert.equal(c.impresos.length, 0);
    await c.cobrar();   // ya aprobó en la terminal: el mismo botón registra, sin volver a llamar a la terminal
    assert.equal(s.cobros().length, 1);
    assert.equal(s.ventas().length, 1);
    assert.equal(s.ventas()[0].cuerpo.point_orden, undefined);
    assert.match(c.$('aviso').textContent, /Si la terminal ya cobró \$300, no vuelvas a cobrar en la terminal\./);   // el aviso de #944
  }
});

test('#1179 sin respuesta y se elige dejar el ticket abierto: no se cobra ni se registra nada', async () => {
  const s = servidor([], { cobrar: () => Promise.reject(new TypeError('Failed to fetch')) as Promise<never> });
  const c = montar({ point: true, fetch: s.fetch, contexto: { pointOpcionManual: async () => 'cerrar' } });
  await c.cobrar();
  assert.equal(s.ventas().length, 0);
  assert.match(c.$('aviso').textContent, /No se cobró: el ticket sigue abierto\./);
});

test('#1179 la terminal deja de contestar a mitad del cobro: tras tres fallos seguidos se ofrece cobrar a mano', async () => {
  let n = 0;
  const textos: string[] = [];
  const s = servidor(['en_terminal']);
  const fetch = async (ruta: string, o: any) => (/^\/api\/point\/[^/]+$/.test(ruta) && ruta !== '/api/point/cobrar' && ++n > 0 ? Promise.reject(new TypeError('Failed to fetch')) : s.fetch(ruta, o));
  const c = montar({ point: true, fetch, contexto: { pointOpcionManual: async (t: string) => { textos.push(t); return 'cerrar'; } } });
  await c.cobrar();
  assert.equal(n, 3);
  assert.match(textos[0], /Se perdió la conexión con la terminal\./);
  assert.equal(s.ventas().length, 0);
});

test('#1179 un cobro aprobado sin registrar de otro folio: por el mismo monto se reusa su folio; por otro monto no se cobra', async () => {
  const pendiente = { venta_id: '11111111-1111-4111-8111-111111111111', monto: 30000 };
  const s = servidor(['aprobado'], { cobrar: (cuerpo) => (cuerpo.venta_id === pendiente.venta_id
    ? res(200, { venta_id: cuerpo.venta_id, intento: 1, orden: 'ORD-1', estado: 'aprobado', monto: cuerpo.monto })
    : res(409, { error: 'Hay un cobro aprobado en la terminal que no se registró.', cobro_pendiente: pendiente })) });
  const igual = montar({ point: true, fetch: s.fetch });
  await igual.cobrar();
  assert.equal(s.cobros().length, 2);
  assert.equal(s.ventas()[0].cuerpo.id, pendiente.venta_id);
  assert.equal(s.ventas()[0].cuerpo.point_orden, 'ORD-1');

  const otro = servidor(['aprobado'], { cobrar: () => res(409, { error: 'x', cobro_pendiente: { ...pendiente, monto: 12300 } }) });
  const c = montar({ point: true, fetch: otro.fetch });
  await c.cobrar();
  assert.equal(otro.ventas().length, 0);
  assert.match(c.$('aviso').textContent, /Hay un cobro aprobado por \$123 en la terminal que no se registró\. No cobres otra vez en la terminal/);
});

test('#1179 la terminal ocupada o un monto que no cuadra (4xx del servidor) se muestran tal cual y no se registra nada', async () => {
  const s = servidor([], { cobrar: () => res(409, { error: 'La terminal tiene otro cobro en curso. Espera a que termine o se cancele.', terminal_ocupada: true }) });
  const c = montar({ point: true, fetch: s.fetch });
  await c.cobrar();
  assert.equal(c.$('aviso').textContent, 'La terminal tiene otro cobro en curso. Espera a que termine o se cancele.');
  assert.equal(s.ventas().length, 0);
});

test('#1179 no hay terminal que cobrar: efectivo, transferencia, «ya está pagado», sin terminal configurada o sin red cobran como siempre', async () => {
  for (const [forma, opciones] of [['efectivo', {}], ['transferencia', {}], ['sin-dinero', {}], ['tarjeta', { point: false }], ['tarjeta', { sinRed: true }]] as const) {
    const s = servidor(['aprobado']);
    const c = montar({ forma, point: (opciones as { point?: boolean }).point ?? true, fetch: s.fetch,
      ruta: forma === 'sin-dinero' ? 'pedido' : 'normal',
      contexto: {
        ...('sinRed' in opciones ? { navigator: { onLine: false } } : {}),
        ...(forma === 'transferencia' ? { lineas: [{ producto_id: 'p1', codigo: 'ED-000001', nombre: 'Ventilador', precio: 20000, cantidad: 1 }] } : {}),
        ...(forma === 'sin-dinero' ? { pedidoCargado: { id: 'ped-1', folio: 17, saldo: 30000 } } : {}),
      } });
    await c.cobrar();
    assert.equal(s.cobros().length, 0, `${forma} ${JSON.stringify(opciones)}`);
    assert.equal(s.llamadas.filter((l) => l.ruta.startsWith('/api/point')).length, 0);
    assert.equal(s.ventas().length, 1, `${forma} ${JSON.stringify(opciones)}`);
    assert.equal(s.ventas()[0].cuerpo.point_orden, undefined);
  }
});

test('#1179 un cobro en duda («Sin red…» tras aprobar) se reintenta con lo ya mandado, orden incluida: no vuelve a cobrar en la terminal', async () => {
  let intentos = 0;
  const s = servidor(['aprobado'], { ventas: (cuerpo) => (++intentos === 1 ? Promise.reject(new TypeError('Failed to fetch')) as Promise<never> : res(201, { id: cuerpo.id, ganados: 0, vale_emitido: null, saldo_pedido: null })) });
  const c = montar({ ruta: 'pedido', point: true, fetch: s.fetch });
  await c.cobrar();
  assert.match(c.$('aviso').textContent, /Toca otra vez el botón «Tarjeta»: con el mismo folio no se cobra dos veces/);
  assert.equal(c.impresos.length, 0);
  await c.cobrar();
  assert.equal(s.cobros().length, 1, 'la terminal no se vuelve a llamar');
  assert.equal(s.ventas().length, 2);
  assert.equal(s.ventas()[1].cuerpo.point_orden, 'ORD-1');
  assert.equal(s.ventas()[1].cuerpo.id, s.ventas()[0].cuerpo.id);
  assert.match(c.$('aviso').textContent, /^Cobrado\./);
});
