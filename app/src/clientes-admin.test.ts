// node --test src/clientes-admin.test.ts: directorio de socios, validacion temporal por PIN y bitacora completa (/clientes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tienda, DUENO, PRODUCTO } from './prueba-d1.ts';
import { permiso } from './cuentas.ts';
import { ENCABEZADO_IDENTIDAD, clasificarBusqueda, cuadreDeSocio } from './clientes-admin.ts';
import { codigoReferido } from './referidos.ts';
import worker from './worker.ts';

function crearBase() {
  const t = tienda();
  const como = (correo: string) => { (t.env as unknown as { DEV_USUARIO: string }).DEV_USUARIO = correo; };
  const pedirId = (ruta: string, token = '', cuerpo?: unknown, metodo = 'GET') =>
    t.pedir(ruta, cuerpo, metodo, token ? { [ENCABEZADO_IDENTIDAD]: token } : {});
  return { ...t, como, pedirId };
}

function sembrarSocioBase(db: ReturnType<typeof tienda>['db'], opts: {
  id: string; numero: number; nombre: string; telefono: string; correo?: string;
  registradoPor?: string; authUid?: string | null; creadoEn?: string;
}) {
  db.prepare(
    `insert into clientes (id, numero, nombre, telefono, correo, bases_version, bases_aceptadas_en, auth_uid, registrado_por, creado_en)
     values (?, ?, ?, ?, ?, '2026-12-v10', ?, ?, ?, ?)`,
  ).run(
    opts.id, opts.numero, opts.nombre, opts.telefono, opts.correo ?? '',
    opts.creadoEn ?? '2026-11-01T18:00:00.000Z',
    opts.authUid === undefined ? null : opts.authUid,
    opts.registradoPor ?? 'portal',
    opts.creadoEn ?? '2026-11-01T18:00:00.000Z',
  );
}

test('permisos y aislamiento: /clientes y /api/clientes* son solo para gerencia', async (t) => {
  const { db, env, enviar, pedirId, como, ctx } = crearBase();
  t.after(() => db.close());

  for (const [ruta, metodo] of [
    ['/clientes', 'GET'],
    ['/api/clientes', 'GET'],
    ['/api/clientes/identidad', 'GET'],
    ['/api/clientes/identidad', 'POST'],
    ['/api/clientes/identidad', 'DELETE'],
    ['/api/clientes/1', 'GET'],
    ['/api/clientes/1/ticket/00000000-0000-4000-8000-000000000001', 'GET'],
  ] as const) {
    assert.deepEqual(permiso(ruta, metodo), [], `${metodo} ${ruta}`);
  }

  for (const [correo, rol] of [
    ['cajero@prueba.mx', 'cajero'],
    ['captura@prueba.mx', 'capturista'],
    ['fep@prueba.mx', 'finanzas'],
    ['aux@prueba.mx', 'auxiliar'],
    ['rev@prueba.mx', 'revendedora'],
    ['inv@prueba.mx', 'inversionista'],
    ['ent@prueba.mx', 'entrenamiento'],
  ]) {
    db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values (?, ?, ?, 1, '', '')`)
      .run(correo, rol, rol);
    como(correo);
    const pag = await enviar('/clientes');
    assert.equal(pag.status, 302, `/clientes ${rol}`);
    assert.match(pag.headers.get('location') ?? '', /sin-acceso|inventario/);
    for (const [ruta, metodo] of [
      ['/api/clientes', 'GET'],
      ['/api/clientes/identidad', 'GET'],
      ['/api/clientes/identidad', 'POST'],
      ['/api/clientes/1', 'GET'],
    ] as const) {
      const r = await pedirId(ruta, '', metodo === 'POST' ? { pin: '123456' } : undefined, metodo);
      assert.equal(r.status, 403, `${rol} ${metodo} ${ruta}`);
    }
  }

  // Hosts publicos o de vendedor nunca sirven /clientes ni /api/clientes.
  env.HOST_PORTAL = 'portal.prueba';
  env.HOST_REVENDEDORA = 'vender.prueba';
  env.HOST_VENDEDOR = 'captura.prueba';
  for (const host of ['portal.prueba', 'vender.prueba', 'captura.prueba']) {
    for (const ruta of ['/clientes', '/api/clientes', '/api/clientes/identidad']) {
      const r = await worker.fetch!(new Request(`https://${host}${ruta}`) as never, env, ctx as never);
      assert.equal(r.status, 404, `${host}${ruta}`);
    }
  }
});

test('vista base sin validar identidad: oculta PII, bloquea busqueda por PII y nunca filtra secretos', async (t) => {
  const { db, pedirId } = crearBase();
  t.after(() => db.close());

  sembrarSocioBase(db, {
    id: 'c1', numero: 1, nombre: 'María Guadalupe Pérez', telefono: '4441234567',
    correo: 'maria.secreto@ejemplo.mx', registradoPor: 'cajero.tienda@prueba.mx', authUid: 'firebase-uid-privado-99',
  });
  sembrarSocioBase(db, {
    id: 'c2', numero: 2, nombre: 'Carlos Referente', telefono: '4447654321',
    correo: 'carlos@ejemplo.mx', registradoPor: 'portal', authUid: 'firebase-uid-privado-88',
  });
  db.prepare(`insert into referidos (nuevo_id, referente_id, estado, creado_en) values ('c1', 'c2', 'pendiente', '2026-11-02T10:00:00Z')`).run();
  db.prepare(`insert into codigos_cliente (cliente_id, token_hash, auth_uid, maximo, creado_en, expira_en, venta_id)
    values ('c1', 'hash-super-secreto-codigo', 'firebase-uid-privado-99', 5000, '2026-11-02T10:00:00Z', '2099-01-01T00:00:00Z', '')`).run();

  const ventaId = '11111111-1111-4111-8111-111111111111';
  db.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, cliente_id, dolarones, caja, cajero, tienda)
    values (?, 30000, 'efectivo', 30000, 0, '2026-11-05T18:00:00Z', '2026-11-05T18:00:00Z', 'c1', 0, 'Caja 1', 'cajera@prueba.mx', 'soledad')`).run(ventaId);
  db.prepare(`insert into venta_lineas (venta_id, producto_id, codigo, nombre, precio, cantidad)
    values (?, ?, 'ED-000001', 'Ventilador', 30000, 1)`).run(ventaId, PRODUCTO);
  db.prepare(`insert into vales_dolarones (id, venta_id, codigo, importe, restante, disponible_desde, vence_en, creado_en, reclamado_por, reclamado_en, origen)
    values ('v1', ?, 'DP-SECRETOVALE1234', 1500, 0, '2026-11-05T18:00:00Z', '2026-12-05T18:00:00Z', '2026-11-05T18:00:00Z', 'c1', '2026-11-06T12:00:00Z', 'compra')`).run(ventaId);
  db.prepare(`insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
    values ('l1', 'c1', 'compra', ?, 3000, 3000, '2026-11-06T06:00:00Z', '2027-11-05T18:00:00Z', '2026-11-06T12:00:00Z')`).run(ventaId);
  db.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
    values ('c1', 'l1', ?, 'compra', 3000, 'portal-vale', '2026-11-06T12:00:00Z')`).run(ventaId);
  db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, envio, vendedora, estado, vence_en, anticipo, forma_pago, caja, saldo, saldo_vence_en, venta_id, creado_en, actualizado_en, liquidado_en)
    values ('ped1', 77, 'María Guadalupe Pérez', '4441234567', 'tienda', 0, 'rev@prueba.mx', 'vendido', '2026-11-12T00:00:00Z', 10000, 'efectivo', 'Caja 1', 0, '2026-12-12T00:00:00Z', ?, '2026-11-04T18:00:00Z', '2026-11-05T18:00:00Z', '2026-11-05T18:00:00Z')`).run(ventaId);

  const dir = await pedirId('/api/clientes');
  assert.equal(dir.status, 200);
  assert.equal(dir.cuerpo.verificado, false);
  assert.equal(dir.cuerpo.total, 2);
  const det = await pedirId('/api/clientes/1');
  assert.equal(det.status, 200);
  assert.equal(det.cuerpo.verificado, false);
  const tic = await pedirId(`/api/clientes/1/ticket/${ventaId}`);
  assert.equal(tic.status, 200);
  assert.equal(tic.cuerpo.verificado, false);

  for (const res of [dir.cuerpo, det.cuerpo, tic.cuerpo]) {
    const crudo = JSON.stringify(res);
    for (const secreto of [
      'María Guadalupe Pérez', 'Carlos Referente', '4441234567', '4447654321',
      'maria.secreto@ejemplo.mx', 'cajero.tienda@prueba.mx', 'cajera@prueba.mx', 'rev@prueba.mx',
      'DP-SECRETOVALE1234', 'firebase-uid-privado-99', 'hash-super-secreto-codigo',
    ]) {
      assert.equal(crudo.includes(secreto), false, `no debe filtrar «${secreto}»`);
    }
  }
  assert.equal(det.cuerpo.socio.nombre, null);
  assert.equal(det.cuerpo.socio.telefono, null);
  assert.equal(det.cuerpo.socio.correo, null);
  assert.equal(det.cuerpo.referidos.invitado_por.nombre, null);
  assert.equal(det.cuerpo.pedidos[0].cliente, null);

  // Busqueda sin verificar: bloquea nombre, telefono y correo; permite #numero, codigo DOL y UUID de ticket.
  for (const qPii of ['María', '4441234567', 'maria.secreto']) {
    const r = await pedirId(`/api/clientes?q=${encodeURIComponent(qPii)}`);
    assert.equal(r.cuerpo.busqueda_restringida, true, qPii);
    assert.equal(r.cuerpo.clientes.length, 0, qPii);
  }
  assert.equal((await pedirId('/api/clientes?q=%231')).cuerpo.clientes[0].numero, 1);
  assert.equal((await pedirId(`/api/clientes?q=${codigoReferido(2)}`)).cuerpo.clientes[0].numero, 2);
  assert.equal((await pedirId(`/api/clientes?q=${ventaId}`)).cuerpo.clientes[0].numero, 1);
});

test('validacion de identidad con PIN: desbloqueo, hash en D1, aislamiento por correo, expiracion, revocacion y degradacion sin 109', async (t) => {
  const { db, pedir, pedirId, como } = crearBase();
  t.after(() => db.close());

  sembrarSocioBase(db, {
    id: 'c1', numero: 1, nombre: 'Sofía Mendoza', telefono: '4449998877',
    correo: 'sofia@ejemplo.mx', registradoPor: 'caja1@prueba.mx', authUid: 'uid-sofia',
  });
  db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('otro.dueno@prueba.mx', 'Otro', 'dueno', 1, '', '')`).run();

  // Sin PIN configurado -> tiene_pin: false, POST devuelve 404.
  assert.equal((await pedirId('/api/clientes/identidad')).cuerpo.tiene_pin, false);
  assert.equal((await pedir('/api/clientes/identidad', { pin: '123456' }, 'POST')).status, 404);

  // Configurar PIN y probar errores y bloqueo por 5 intentos.
  assert.equal((await pedir('/api/cuentas/pin', { correo: DUENO, pin: '654321' }, 'PUT')).status, 200);
  assert.equal((await pedirId('/api/clientes/identidad')).cuerpo.tiene_pin, true);
  for (let i = 0; i < 4; i++) assert.equal((await pedir('/api/clientes/identidad', { pin: '000000' }, 'POST')).status, 403);
  const quinto = await pedir('/api/clientes/identidad', { pin: '000000' }, 'POST');
  assert.equal(quinto.status, 403);
  assert.match(quinto.cuerpo.error, /bloqueo/);
  assert.equal((await pedir('/api/clientes/identidad', { pin: '654321' }, 'POST')).status, 423);

  // Limpiar bloqueo en BD para probar el flujo exitoso.
  db.prepare(`update usuarios set pin_bloqueo = '', pin_fallos = 0 where correo = ?`).run(DUENO);
  const unlock = await pedir('/api/clientes/identidad', { pin: '654321' }, 'POST');
  assert.equal(unlock.status, 201);
  assert.equal(unlock.cuerpo.verificado, true);
  const token = unlock.cuerpo.token as string;
  assert.ok(token.length >= 64);

  // En D1 solo vive el hash SHA-256.
  const filasSes = db.prepare('select * from sesiones_confidenciales').all();
  assert.equal(filasSes.length, 1);
  assert.equal(JSON.stringify(filasSes).includes(token), false);

  // Con token valido: datos completos y busqueda por nombre/telefono/correo; aun asi no filtra auth_uid.
  const dir = await pedirId('/api/clientes?q=Sof%C3%ADa', token);
  assert.equal(dir.cuerpo.verificado, true);
  assert.equal(dir.cuerpo.busqueda_restringida, false);
  assert.equal(dir.cuerpo.clientes.length, 1);
  assert.equal(dir.cuerpo.clientes[0].nombre, 'Sofía Mendoza');
  assert.equal(dir.cuerpo.clientes[0].telefono, '4449998877');
  assert.equal((await pedirId('/api/clientes?q=4449998877', token)).cuerpo.clientes.length, 1);
  const det = await pedirId('/api/clientes/1', token);
  assert.equal(det.cuerpo.verificado, true);
  assert.equal(det.cuerpo.socio.nombre, 'Sofía Mendoza');
  assert.equal(det.cuerpo.socio.correo, 'sofia@ejemplo.mx');
  assert.equal(det.cuerpo.socio.registrado_por, 'caja1@prueba.mx');
  assert.equal(JSON.stringify(det.cuerpo).includes('uid-sofia'), false);

  // Otro dueno NO puede reutilizar el token del primer dueno.
  como('otro.dueno@prueba.mx');
  assert.equal((await pedirId('/api/clientes/1', token)).cuerpo.verificado, false);
  assert.equal((await pedirId('/api/clientes/1', token)).cuerpo.socio.nombre, null);

  // Cambiar PIN revoca sesiones confidenciales de ese correo.
  como(DUENO);
  assert.equal((await pedirId('/api/clientes/1', token)).cuerpo.verificado, true);
  await pedir('/api/cuentas/pin', { correo: DUENO, pin: '112233' }, 'PUT');
  assert.equal((await pedirId('/api/clientes/1', token)).cuerpo.verificado, false);

  // Re-desbloquear, probar DELETE y expiracion.
  const unlock2 = await pedir('/api/clientes/identidad', { pin: '112233' }, 'POST');
  const token2 = unlock2.cuerpo.token as string;
  assert.equal((await pedirId('/api/clientes/1', token2)).cuerpo.verificado, true);
  await pedirId('/api/clientes/identidad', token2, {}, 'DELETE');
  assert.equal((await pedirId('/api/clientes/1', token2)).cuerpo.verificado, false);

  const unlock3 = await pedir('/api/clientes/identidad', { pin: '112233' }, 'POST');
  const token3 = unlock3.cuerpo.token as string;
  db.prepare(`update sesiones_confidenciales set expira_en = '2020-01-01T00:00:00Z'`).run();
  assert.equal((await pedirId('/api/clientes/1', token3)).cuerpo.verificado, false);

  // Sin la tabla sesiones_confidenciales (antes de correr migracion 109): lectura responde 200 cerrada y unlock 503.
  db.exec('drop table sesiones_confidenciales');
  const sinTabla = await pedirId('/api/clientes', token3);
  assert.equal(sinTabla.status, 200);
  assert.equal(sinTabla.cuerpo.verificado, false);
  assert.equal(sinTabla.cuerpo.migracion_pendiente, true);
  const sinUnlock = await pedir('/api/clientes/identidad', { pin: '112233' }, 'POST');
  assert.equal(sinUnlock.status, 503);
  assert.match(sinUnlock.cuerpo.error, /migración 109/);
});

test('bitacora completa y diagnostico de quejas de Dolarones no inscritos', async (t) => {
  const { db, pedirId } = crearBase();
  t.after(() => db.close());

  sembrarSocioBase(db, {
    id: 'c1', numero: 1, nombre: 'Lucía Queja', telefono: '4441112233',
    registradoPor: 'portal', authUid: 'uid-1', creadoEn: '2026-10-01T18:00:00Z',
  });
  sembrarSocioBase(db, {
    id: 'c2', numero: 2, nombre: 'Sana Sin Alertas', telefono: '4442223344',
    registradoPor: 'portal', authUid: 'uid-2', creadoEn: '2026-10-01T18:00:00Z',
  });

  // 1. Compra menor a $100 -> sin_derecho (explica por que no genero).
  const vMenor = '22222222-2222-4222-8222-222222222201';
  db.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, cliente_id, dolarones, caja, cajero, tienda)
    values (?, 8500, 'efectivo', 8500, 0, '2026-10-10T18:00:00Z', '2026-10-10T18:00:00Z', 'c1', 0, 'Caja 1', 'caj@prueba.mx', 'soledad')`).run(vMenor);
  db.prepare(`insert into venta_lineas (venta_id, producto_id, codigo, nombre, precio, cantidad) values (?, ?, 'ED-000001', 'Cargador', 8500, 1)`).run(vMenor, PRODUCTO);

  // 2. Compra >= $100 con abono normal (vencido para verificar evento de vencimiento en bitacora).
  const vVencida = '22222222-2222-4222-8222-222222222202';
  db.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, cliente_id, dolarones, caja, cajero, tienda)
    values (?, 20000, 'efectivo', 20000, 0, '2026-10-11T18:00:00Z', '2026-10-11T18:00:00Z', 'c1', 0, 'Caja 1', 'caj@prueba.mx', 'soledad')`).run(vVencida);
  db.prepare(`insert into dolarones_lotes (id, cliente_id, origen, venta_id, importe, restante, disponible_desde, vence_en, creado_en)
    values ('l-venc', 'c1', 'compra', ?, 2000, 1200, '2026-10-12T06:00:00Z', '2026-10-20T06:00:00Z', '2026-10-11T18:00:00Z')`).run(vVencida);
  db.prepare(`insert into dolarones_movimientos (cliente_id, lote_id, venta_id, tipo, importe, autor, creado_en)
    values ('c1', 'l-venc', ?, 'compra', 2000, 'caj@prueba.mx', '2026-10-11T18:00:00Z'),
           ('c1', 'l-venc', ?, 'canje', -800, 'caj@prueba.mx', '2026-10-13T18:00:00Z')`).run(vVencida, vVencida);

  // 3. Compra elegible >= $100 SIN movimiento de abono (anomalia real: ticket_sin_abono).
  const vSinAbono = '22222222-2222-4222-8222-222222222203';
  db.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, cliente_id, dolarones, caja, cajero, tienda)
    values (?, 35000, 'tarjeta', 0, 0, '2026-11-12T18:00:00Z', '2026-11-12T18:00:00Z', 'c1', 0, 'Caja 1', 'caj@prueba.mx', 'salk')`).run(vSinAbono);
  db.prepare(`insert into venta_lineas (venta_id, producto_id, codigo, nombre, precio, cantidad) values (?, ?, 'ED-000001', 'Licuadora', 35000, 1)`).run(vSinAbono, PRODUCTO);

  // 4. Apartado liquidado con telefono del socio cuya venta final se cobro sin asignar cliente_id.
  const vPedidoSinSocio = '22222222-2222-4222-8222-222222222204';
  db.prepare(`insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, cliente_id, dolarones, caja, cajero, tienda)
    values (?, 40000, 'efectivo', 40000, 0, '2026-11-15T18:00:00Z', '2026-11-15T18:00:00Z', null, 0, 'Caja 1', 'caj@prueba.mx', 'soledad')`).run(vPedidoSinSocio);
  db.prepare(`insert into pedidos (id, folio, cliente, telefono, entrega, envio, vendedora, estado, vence_en, anticipo, forma_pago, caja, saldo, saldo_vence_en, venta_id, creado_en, actualizado_en, liquidado_en)
    values ('ped-sin', 88, 'Lucía Queja', '4441112233', 'tienda', 0, 'portal', 'vendido', '2026-11-16T00:00:00Z', 10000, 'transferencia', 'Caja 1', 0, '2026-12-16T00:00:00Z', ?, '2026-11-14T18:00:00Z', '2026-11-15T18:00:00Z', '2026-11-15T18:00:00Z')`).run(vPedidoSinSocio);

  // El filtro `revisar` encuentra a #1 pero no a #2.
  const revisar = await pedirId('/api/clientes?filtro=revisar');
  assert.equal(revisar.status, 200);
  assert.deepEqual(revisar.cuerpo.clientes.map((c: any) => c.numero), [1]);
  assert.equal(revisar.cuerpo.totales.por_revisar, 1);

  const det = await pedirId('/api/clientes/1');
  assert.equal(det.status, 200);
  assert.equal(det.cuerpo.cuadre.cuadra, true);
  assert.equal(det.cuerpo.cuadre.guardado_vencido, 1200);

  const codigosDiag = det.cuerpo.diagnostico.map((x: any) => x.codigo);
  assert.ok(codigosDiag.includes('ticket_sin_abono'));
  assert.ok(codigosDiag.includes('pedido_sin_socio'));
  assert.ok(codigosDiag.includes('vencidos'));

  const porIdTicket = new Map<string, any>(det.cuerpo.tickets.map((x: any) => [x.id, x]));
  assert.equal(porIdTicket.get(vMenor).estado_dolarones, 'sin_derecho');
  assert.equal(porIdTicket.get(vMenor).d_esperados, 0);
  assert.equal(porIdTicket.get(vSinAbono).estado_dolarones, 'pendiente_revisar');
  assert.equal(porIdTicket.get(vSinAbono).d_esperados, 3000);

  const cats = det.cuerpo.bitacora.map((b: any) => b.categoria);
  assert.ok(cats.includes('abono'));
  assert.ok(cats.includes('canje'));
  assert.ok(cats.includes('vencimiento'));
  assert.ok(cats.includes('sin_abono'));
  assert.ok(cats.includes('sin_derecho'));
  assert.ok(cats.includes('pedido_sin_socio'));
  assert.ok(cats.includes('alta'));

  // Abrir el ticket del apartado sin socio funciona y marca ligado_al_ticket = false.
  const ticSin = await pedirId(`/api/clientes/1/ticket/${vPedidoSinSocio}`);
  assert.equal(ticSin.status, 200);
  assert.equal(ticSin.cuerpo.socio.ligado_al_ticket, false);

  // Prueba unitaria de cuadreDeSocio con descuadre artificial.
  const descuadre = cuadreDeSocio(
    [{ id: 'lx', origen: 'compra', venta_id: null, importe: 1000, restante: 500, disponible_desde: '2026-01-01T00:00:00Z', vence_en: '2099-01-01T00:00:00Z', creado_en: '2026-01-01T00:00:00Z' }],
    [{ id: 1, lote_id: 'lx', venta_id: null, tipo: 'compra', importe: 1000, autor: 'x', creado_en: '2026-01-01T00:00:00Z' }],
    '2026-12-01T00:00:00Z',
  );
  assert.equal(descuadre.cuadra, false);
  assert.equal(descuadre.diferencia, 500);
  assert.deepEqual(clasificarBusqueda('Juan', false), { tipo: 'restringida' });
  assert.deepEqual(clasificarBusqueda('Juan', true), { tipo: 'texto', texto: 'juan', digitos: '' });
});

test('interfaz /clientes: archivos, enlaces en inicio y reportes, sin almacenamiento de tokens ni HTML inseguro', () => {
  for (const ruta of ['public/clientes.html', 'public/clientes.js', 'public/clientes.css']) {
    assert.ok(existsSync(ruta), `falta ${ruta}`);
  }
  assert.match(readFileSync('public/index.html', 'utf8'), /href="\/clientes"/);
  assert.match(readFileSync('public/reportes.html', 'utf8'), /href="\/clientes"/);

  const html = readFileSync('public/clientes.html', 'utf8');
  const js = readFileSync('public/clientes.js', 'utf8');
  const css = readFileSync('public/clientes.css', 'utf8');

  for (const contenido of [html, js, css]) {
    assert.doesNotMatch(contenido, /https?:\/\//i, 'no usar CDNs externos');
  }
  for (const contenido of [html, js]) {
    assert.doesNotMatch(contenido, /dueñ?o/i, 'usar gerencia en textos de pantalla');
    assert.doesNotMatch(contenido, /localStorage|sessionStorage/i, 'token solo en memoria');
    assert.doesNotMatch(contenido, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/i);
  }
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'sin manejadores inline en HTML');
});
