# Pago con tarjeta en línea (Mercado Pago) — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que cualquier persona, sin cuenta, pague el total de su pedido con tarjeta en Mercado Pago, que la tienda confirme en piso antes de darlo por cobrado, y que lo que falte se reembolse solo.

**Architecture:** la compra es un pedido más de `pedidos.ts` con dueño `'en-linea'`; el estado del pago vive en una tabla nueva (`pagos_en_linea`) y el dinero entra al libro que ya existe (`pedido_movimientos`) como abono de una caja virtual `'en-linea'` solo cuando todas las piezas están separadas. Mercado Pago se llama con `fetch` desde un módulo delgado; todo queda apagado si faltan los secretos.

**Tech Stack:** Cloudflare Worker (TypeScript), D1, HTML/JS sin framework, `node --test` con SQLite real (`src/prueba-d1.ts`), binding `CORREO` (send_email). Sin dependencias nuevas.

**Spec:** [PAGO-EN-LINEA-MERCADO-PAGO.md](PAGO-EN-LINEA-MERCADO-PAGO.md) (R1–R20). Quien ejecute lee los dos.

## Global Constraints

- Dinero en centavos MXN enteros. A Mercado Pago se le manda `centavos / 100`; de regreso, `Math.round(monto * 100)`.
- El monto lo decide el servidor (R1). Del cuerpo de una notificación no se cree nada (R2).
- D1 es el único maestro de existencias; las precondiciones van **dentro** del batch (un `WHERE` que no cambia filas no lo aborta: se usa el patrón `saldo = case when … then saldo else -1 end`, que tumba el batch por el CHECK `saldo >= 0`).
- Ante un efecto externo se guarda primero la intención (R13). Nunca se espera HTTP dentro de un batch.
- Sin `MP_ACCESS_TOKEN`, `MP_FIRMA_SECRETA` y `MP_RUTA_NOTIFICACIONES`: rutas 404 y botón oculto (R18).
- Migración nueva y aditiva, con su instrucción en el encabezado; la corre Isaac antes del deploy. No se despliega ni se migra en remoto.
- Secretos: nunca en el repositorio, en Issues ni en logs. No leer `app/.dev.vars` ni `app/.env*`. El repositorio es público.
- Constantes: dueño `VENDEDORA_EN_LINEA = 'en-linea'`; caja virtual `CAJA_EN_LINEA = 'en-linea'`; forma de pago `'tarjeta'`; plazo sin pago `MINUTOS_EN_LINEA = 30`; topes `PIEZAS_PORTAL` (10), 2 pedidos sin pagar por teléfono o correo, 20 en toda la tienda; aviso de no recogido a los 7 días.
- Cada PR: rama `agent/claude/1118-<slug>` desde `main`, `npm test` y `npm run typecheck` en `app/`, `python tools/validate_assets.py` en la raíz, comentario de entrega en #1118 con el formato de `AGENTS.md`. Quien cambie Avisos o Pedidos actualiza `app/public/ayuda-contenido.js` en el mismo PR.
- Llamadas a Mercado Pago marcadas [SIN VERIFICAR] en el diseño: se confirman en la Tarea 12 con credenciales de prueba; si alguna difiere, se corrige `mercadopago.ts` y su prueba, nada más.

## Review Focus

1. **El cliente paga dos veces la misma preferencia** (dos pagos aprobados para un pedido): el segundo debe reembolsarse completo y solo. → prueba en Tarea 5.
2. **Doble toque en «Ir a pagar» o reintento con el mismo `id`**: un solo pedido, la misma URL de pago, existencia bajada una vez. → Tarea 4.
3. **Mercado Pago no responde al crear la preferencia**: las piezas vuelven al catálogo en ese momento, no en 30 minutos. → Tarea 4.
4. **«Separar» y «No la encuentro» sobre el mismo renglón a la vez**: gana uno; nunca hay reembolso de una pieza separada. → Tarea 8.
5. **El reembolso falla (sin saldo en Mercado Pago)**: el neto aplicado al pedido sigue siendo correcto, se reintenta sin duplicar y al tercer fallo avisa. → Tarea 6.

## Archivos

| Archivo | Responsabilidad |
| --- | --- |
| `app/migracion-099-pagos-en-linea.sql` (nuevo) | Tablas `pagos_en_linea` y `reembolsos_en_linea`. |
| `app/src/mercadopago.ts` (nuevo) | Las cuatro llamadas a Mercado Pago y la firma. Nada de D1. |
| `app/src/en-linea.ts` (nuevo) | Comprar, procesar pago, reembolsos, aplicar al confirmar, faltante, ticket, validar entrega, correos. |
| `app/src/correo-cliente.ts` (nuevo) | `correoACliente`. |
| `app/src/pedidos.ts` | Modo `'en-linea'`, precio pactado (R19), cron (R9), exclusiones de «Mis apartados». |
| `app/src/avisos-pedidos.ts` | «Por separar» solo con pago aprobado; acción `faltante`. |
| `app/src/pagos-reportados.ts`, `reportes.ts`, `portal.ts`, `worker.ts`, `env.d.ts` | Exclusión, etiqueta «En línea», `pago_tarjeta` en config, rutas, secretos. |
| `app/public/ticket.html`, `ticket.js` (nuevos) | La página del ticket. |
| `app/public/apartar.js`, `portal.js`, `portal.html`, `portal.css` | Botón de tarjeta y formulario del invitado. |
| `app/public/avisos.html`, `pedidos.html`, `ayuda-contenido.js` | «Pagado en línea», «No la encuentro», validar entrega. |
| `docs/CONTRATO-PORTAL.md`, `docs/UX-COMPRA.md` | Rutas nuevas; D4 reabierta. |

---

## PR 1 — Correo a clientes (prueba antes de construir encima)

### Task 1: `correoACliente` y la ruta de prueba

**Files:** Create `app/src/correo-cliente.ts`, `app/src/correo-cliente.test.ts` · Modify `app/src/worker.ts`, `app/src/cuentas.ts` (permiso de la ruta: solo dueño)

**Interfaces:**
- Produces: `correoACliente(env: Env, para: string, asunto: string, texto: string): Promise<boolean>` — `false` sin binding `CORREO`, con correo inválido o si el envío falla (se registra sin el correo en el log). Remitente `REMITENTE` de `avisos.ts`, nombre «El Dolarón», prefijo `[Sandbox] ` si `env.AMBIENTE === 'sandbox'`.
- Produces: `CORREO_VALIDO: RegExp` = `/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/` (máx. 254 caracteres).
- Produces: `POST /api/correo/prueba {para}` en el host del personal, solo rol `dueno` → `{enviado: boolean}`.

- [ ] **Step 1: prueba que falla**

```ts
test('correoACliente: manda con remitente de avisos; false sin binding o con correo inválido', async () => {
  const enviados: any[] = [];
  const env = { CORREO: { send: async (m: any) => { enviados.push(m); } } } as unknown as Env;
  assert.equal(await correoACliente(env, 'ana@ejemplo.mx', 'Hola', 'Texto'), true);
  assert.deepEqual(enviados[0], { from: { email: 'avisos@eldolaron.com', name: 'El Dolarón' }, to: 'ana@ejemplo.mx', subject: 'Hola', text: 'Texto' });
  assert.equal(await correoACliente({} as Env, 'ana@ejemplo.mx', 'Hola', 'Texto'), false);
  assert.equal(await correoACliente(env, 'no-es-correo', 'Hola', 'Texto'), false);
  assert.equal(enviados.length, 1);
});
test('POST /api/correo/prueba: 403 para quien no es dueño', …);
```

- [ ] **Step 2:** `node --test src/correo-cliente.test.ts` → falla («correoACliente is not defined»).
- [ ] **Step 3:** implementar `correoACliente` y la ruta.
- [ ] **Step 4:** `npm test && npm run typecheck` → verde.
- [ ] **Step 5:** commit, PR, merge con CI verde. **Alto aquí:** Isaac despliega el sandbox y prueba `POST /api/correo/prueba` hacia una dirección de Gmail y una de Outlook. Si no llegan (o caen en spam), se detiene el plan y se le pregunta (otro proveedor es un servicio nuevo). El resultado se anota en #1118.

---

## PR 2 — Cimientos: tablas, Mercado Pago, comprar y notificación (apagado sin secretos)

### Task 2: migración 099

**Files:** Create `app/migracion-099-pagos-en-linea.sql` · Test `app/src/en-linea.test.ts` (nuevo)

- [ ] **Step 1: prueba que falla** — `tienda()` aplica todas las migraciones:

```ts
test('migración 099: las dos tablas existen y rechazan estados desconocidos', () => {
  const { db } = tienda();
  assert.throws(() => db.prepare(`insert into pagos_en_linea (pedido_id, clave, clave_corta, correo, esperado, estado, creado_en, actualizado_en)
    values ('x', 'k', '123456', 'a@b.mx', 100, 'inventado', '', '')`).run(), /CHECK|FOREIGN/);
});
```

- [ ] **Step 2:** correr → falla («no such table»).
- [ ] **Step 3:** escribir la migración, con el encabezado de ejecución copiado de `migracion-098-chat.sql`:

```sql
create table pagos_en_linea (
  pedido_id text primary key references pedidos(id),
  clave text not null unique,
  clave_corta text not null,
  correo text not null,
  direccion text not null default '',
  preferencia_id text not null default '',
  url_pago text not null default '',
  pago_id text unique,
  esperado integer not null check (esperado > 0),
  pagado integer not null default 0 check (pagado >= 0),
  reembolsado integer not null default 0 check (reembolsado >= 0 and reembolsado <= pagado),
  estado text not null check (estado in ('creado', 'por_confirmar', 'aplicado', 'reembolsado')),
  aprobado_en text, aplicado_en text, listo_avisado_en text, aviso_7d_en text,
  validado_en text, validado_por text, validado_con text check (validado_con in ('qr', 'clave', 'telefono')),
  creado_en text not null, actualizado_en text not null
);
create index pagos_en_linea_estado on pagos_en_linea (estado);
create table reembolsos_en_linea (
  id text primary key,
  pedido_id text not null references pedidos(id),
  pago_id text not null,
  producto_id text,
  nombre text not null default '',
  importe integer not null check (importe > 0),
  motivo text not null check (motivo in ('faltante', 'tardio', 'duplicado')),
  estado text not null check (estado in ('pendiente', 'hecho', 'fallido')),
  intentos integer not null default 0,
  pedido_por text not null,
  creado_en text not null, actualizado_en text not null
);
create index reembolsos_en_linea_estado on reembolsos_en_linea (estado);
```

`clave` es la del enlace del ticket (32 bytes aleatorios en base64url). Se guarda tal cual porque los correos posteriores necesitan armar el enlace; no da acceso a nada que la base no tenga ya. `reembolsos_en_linea.id` es la llave de idempotencia que se manda a Mercado Pago. `pago_id` va en el reembolso y no solo en el pago, porque un pago duplicado se reembolsa contra **su** id.

- [ ] **Step 4:** correr → pasa. **Step 5:** commit.

### Task 3: cliente de Mercado Pago

**Files:** Create `app/src/mercadopago.ts`, `app/src/mercadopago.test.ts` · Modify `app/src/env.d.ts` (`MP_ACCESS_TOKEN?`, `MP_FIRMA_SECRETA?`, `MP_RUTA_NOTIFICACIONES?: string`, con el comentario «Secreto: wrangler secret put»)

**Interfaces (Produces):**
- `mpActivo(env: Env): boolean`
- `interface PagoMP { id: string; estado: string; referencia: string; monto: number /* centavos */; moneda: string }`
- `crearPreferencia(env, p: { pedidoId: string; folio: number; total: number; correo: string; vence: string; urlTicket: string; urlAviso: string }): Promise<{ id: string; url: string } | null>` — `POST https://api.mercadopago.com/checkout/preferences` con `items: [{ title: 'Pedido P-<folio> · El Dolarón', quantity: 1, unit_price: total / 100, currency_id: 'MXN' }]`, `external_reference: pedidoId`, `payer: { email }`, `back_urls` (las tres = `urlTicket`), `auto_return: 'approved'`, `notification_url: urlAviso`, `binary_mode: true`, `expires: true`, `expiration_date_to: vence`, `payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }, { id: 'bank_transfer' }], installments: 1 }`. Cabeceras `Authorization: Bearer` y `X-Idempotency-Key: pedidoId`. Devuelve `{ id, url: init_point }`; `null` si la respuesta no es 2xx.
- `leerPago(env, pagoId: string): Promise<PagoMP | null>` — `GET /v1/payments/<id>`; mapea `status`, `external_reference`, `transaction_amount`, `currency_id`.
- `reembolsar(env, pagoId: string, importe: number, llave: string): Promise<boolean>` — `POST /v1/payments/<id>/refunds` con `{ amount: importe / 100 }` y `X-Idempotency-Key: llave`.
- `firmaValida(env, request: Request, dataId: string): Promise<boolean>` — cabecera `x-signature` = `ts=<ts>,v1=<hex>`; HMAC-SHA256 con `MP_FIRMA_SECRETA` de `id:<dataId>;request-id:<x-request-id>;ts:<ts>;`; comparación en tiempo constante.
- Todas usan `globalThis.fetch` con `AbortSignal.timeout(10_000)`; las pruebas lo reemplazan y restauran como en `mercadolibre.test.ts`.

- [ ] **Step 1: pruebas que fallan**

```ts
test('crearPreferencia: pesos con decimales, referencia = pedido, solo medios inmediatos', async () => {
  // fetch de mentira captura url, cabeceras y cuerpo; responde { id: 'pref-1', init_point: 'https://mp/pagar' }
  const r = await crearPreferencia(env, { pedidoId: 'p1', folio: 12, total: 45050, correo: 'a@b.mx', vence: '2026-12-13T20:00:00.000Z', urlTicket: 'https://x/pedido/k', urlAviso: 'https://x/api/mp/notificaciones/s' });
  assert.deepEqual(r, { id: 'pref-1', url: 'https://mp/pagar' });
  assert.equal(cuerpo.items[0].unit_price, 450.5);
  assert.equal(cuerpo.external_reference, 'p1');
  assert.deepEqual(cuerpo.payment_methods.excluded_payment_types.map((t: any) => t.id), ['ticket', 'atm', 'bank_transfer']);
  assert.equal(cabeceras.authorization, 'Bearer token-de-prueba');
});
test('leerPago: 450.5 → 45050 centavos; 404 → null', …);
test('reembolsar: amount en pesos y llave de idempotencia; 400 → false', …);
test('firmaValida: acepta la firma calculada con el secreto y rechaza otra, sin cabecera o sin secreto', …);
test('mpActivo: false si falta cualquiera de los tres secretos', …);
```

- [ ] **Step 2:** falla. **Step 3:** implementar. **Step 4:** pasa. **Step 5:** commit.

### Task 4: comprar (`POST /api/en-linea/comprar`)

**Files:** Modify `app/src/pedidos.ts`, `app/src/avisos-pedidos.ts`, `app/src/pagos-reportados.ts`, `app/src/worker.ts` · Create `app/src/en-linea.ts` · Test `app/src/en-linea.test.ts`

**Interfaces:**
- Consumes: Task 2 (tablas), Task 3 (`mpActivo`, `crearPreferencia`).
- Produces en `pedidos.ts`: `VENDEDORA_EN_LINEA`, `MINUTOS_EN_LINEA`; `Modo` gana `'en-linea'` (sin dinero, `vence = ahora + 30 min`, sin tope de portal, **sin** `avisarTiendas`); `crearPedidoEnLinea(env, ctx, p: { id: string; codigos: unknown; cliente: string; telefono: string; entrega: unknown; recoge_en: unknown }): Promise<Response>` — misma resolución de códigos y mismos 404/409 con `no_disponibles` que `apartarPortal` (extraer lo común a una función privada; `apartarPortal` no cambia de comportamiento); `cancelarEnLinea(env, ctx, pedidoId: string): Promise<boolean>` — devuelve piezas y pasa a `cancelado` solo si sigue `apartado`, `saldo = 0` y su pago está `creado`.
- Produces en `en-linea.ts`: `rutaEnLinea(request, env, url, ctx): Promise<Response | null>` (null = no es suya; 404 si `!mpActivo(env)`), llamada desde `rutaPortalPublico` antes de `portal()`.
- `POST /api/en-linea/comprar` cuerpo `{ id, codigos, entrega, recoge_en, nombre, telefono, correo, direccion }` → 201/200 `{ folio, url_pago, ticket: '/pedido/<clave>' }`. Validación: `nombre` 1–80; `telefonoDe` (10 dígitos); `CORREO_VALIDO`; `direccion` 15–300 caracteres si `entrega === 'envio'`, vacía si no. Error 400 con `{ error, campo }`.
- Exclusiones: `pedidosDe` y `pedidoSuyo` ignoran `vendedora = 'en-linea'`. `LISTAS.por_separar` y la condición `separar` de `marcarRenglon` añaden `PAGO_VISTO` = `(p.vendedora <> 'en-linea' or exists (select 1 from pagos_en_linea g where g.pedido_id = p.id and g.estado in ('por_confirmar', 'aplicado')))`.

Orden dentro de `comprar` (R13): topes → `crearPedidoEnLinea` → `insert or ignore` en `pagos_en_linea` (clave aleatoria de 32 bytes en base64url, `clave_corta` de 6 dígitos con `crypto.getRandomValues`, `esperado = subtotal + envio`) → `crearPreferencia` → guardar `preferencia_id` y `url_pago`. Si `crearPreferencia` da `null`: `cancelarEnLinea` y 502 «No pudimos abrir el pago. Intenta de nuevo.» Reintento con el mismo `id` y el mismo teléfono: si ya hay `url_pago`, se devuelve la misma respuesta sin tocar nada.

- [ ] **Step 1: pruebas que fallan** (host público: `new Request('https://dolarones.prueba/api/en-linea/comprar', …)` con `env.HOST_PORTAL = 'dolarones.prueba'` y los tres secretos; `fetch` de Mercado Pago de mentira)

```ts
test('comprar: crea el pedido en-linea, baja existencia, guarda el pago y devuelve la URL de Mercado Pago', async () => {
  const r = await comprar({ id: ID, codigos: ['ED-000001'], entrega: 'tienda', nombre: 'Ana', telefono: '4441112222', correo: 'ana@ejemplo.mx' });
  assert.equal(r.status, 201);
  assert.equal(r.cuerpo.url_pago, 'https://mp/pagar');
  assert.match(r.cuerpo.ticket, /^\/pedido\/[\w-]{43}$/);
  const p = db.prepare('select vendedora, estado, saldo, vence_en from pedidos where id = ?').get(ID);
  assert.equal(p.vendedora, 'en-linea');
  assert.ok(Date.parse(p.vence_en) - Date.now() <= 30 * 60_000);
  assert.equal(db.prepare('select stock from productos where id = ?').get(PRODUCTO).stock, 49);
  assert.equal(db.prepare('select estado, esperado from pagos_en_linea where pedido_id = ?').get(ID).esperado, 25000);
  assert.equal(preferencia.total, 25000);   // el monto sale de D1, no del cuerpo
});
test('comprar dos veces con el mismo id: un pedido, misma url_pago, existencia 49', …);                       // Review Focus 2
test('Mercado Pago no responde: 502, pedido cancelado y existencia de vuelta en 50', …);                       // Review Focus 3
test('envío sin dirección → 400 campo "direccion"; correo inválido → 400 campo "correo"; teléfono de 9 dígitos → 400 campo "telefono"', …);
test('topes: tercer pedido sin pagar del mismo teléfono o correo → 409; con 20 sin pagar en la tienda → 409 «Intenta en unos minutos o regístrate»', …);
test('sin secretos de Mercado Pago: 404', …);                                                                   // R18
test('un pedido en-linea sin pagar no sale en por_separar, no acepta «separar» y no manda push', …);
test('un pedido en-linea con el teléfono de una socia no aparece en apartadosDeSocio ni acepta reportarPago', …);
test('apartarPortal sigue igual: 201, 409 con no_disponibles, tope de 3', …);                                   // regresión del refactor
```

- [ ] **Step 2:** fallan. **Step 3:** implementar. **Step 4:** `npm test` completo (el refactor toca `apartarPortal`). **Step 5:** commit.

### Task 5: notificación y `procesarPago`

**Files:** Modify `app/src/en-linea.ts`, `app/src/worker.ts`, `app/src/pedidos.ts` (`vencerPedidos`) · Test `app/src/en-linea.test.ts`

**Interfaces:**
- Consumes: `leerPago`, `firmaValida`, `correoACliente`, `avisarTiendas`, `pushADuenos`.
- Produces: `recibirAvisoMP(ruta: string, request: Request, env: Env, ctx: ExecutionContext): Promise<Response>` en `POST /api/mp/notificaciones/<ruta>`, registrada en `worker.ts` junto a la de Mercado Libre (antes del filtro de host). 404 si la ruta no coincide (tiempo constante) o `!mpActivo`; 401 si la firma no vale; si el tipo no es `payment`, 200 sin hacer nada; si lo es, `ctx.waitUntil(procesarPago(...))` y 200.
- Produces: `procesarPago(env: Env, ctx: ExecutionContext, pagoId: string): Promise<'por_confirmar' | 'reembolsado' | 'ignorado'>` — idempotente.
- Produces: `textoCorreo(tipo: 'pago' | 'confirmado' | 'listo' | 'faltante' | 'tardio', d: { folio: number; total: number; enlace: string; recoge?: string; viernes?: string; pieza?: string; importe?: number }): { asunto: string; texto: string }` — texto plano, voz de `docs/marca/VOZ.md`; `enlace` = `https://<HOST_PORTAL>/pedido/<clave>`. El de `'listo'` dice «Enseña el QR de tu ticket en caja»; los de reembolso dicen «Tu banco puede tardar varios días en reflejarlo». Se definen los cinco aquí; las tareas 8 y 9 solo los usan.
- Produces: `crearReembolso(env, r: { id: string; pedidoId: string; pagoId: string; productoId: string | null; nombre: string; importe: number; motivo: 'faltante' | 'tardio' | 'duplicado'; quien: string }): D1PreparedStatement[]` (para meter en un batch).
- `vencerPedidos`: el `select` y las dos sentencias del batch añaden `and not exists (select 1 from pagos_en_linea g where g.pedido_id = pedidos.id and g.estado in ('por_confirmar', 'aplicado'))` (R9, R12).

Reglas de `procesarPago`: `leerPago`; sin fila en `pagos_en_linea` para `referencia` → `ignorado`. `estado !== 'approved'` → `ignorado`, salvo `refunded` o `charged_back` sobre un `pago_id` conocido que la app no pidió → aviso a gerencia (R14). Aprobado con `moneda !== 'MXN'` o `monto !== esperado` → aviso a gerencia, `ignorado` (R2). Aprobado y correcto:

1. `update pagos_en_linea set estado = 'por_confirmar', pago_id = ?, pagado = ?, aprobado_en = ? where pedido_id = ? and estado = 'creado' and exists (select 1 from pedidos where id = ? and estado = 'apartado')`.
2. Si cambió una fila: push «Pieza por separar · Pagado en línea» a cada tienda con piezas (`avisarTiendas`, con el teléfono del cliente en el cuerpo), correo «Recibimos tu pago» → `por_confirmar`.
3. Si no cambió y `pago_id` de la fila es este mismo → ya procesado, devuelve el estado actual.
4. Si no cambió y la fila sigue `creado` (el pedido venció o se canceló): batch con `crearReembolso` (id `tardio:<pagoId>`, importe = monto) y `update … set estado = 'reembolsado', pago_id, pagado, reembolsado = pagado`; push a gerencia, correo al cliente → `reembolsado` (R10).
5. Si no cambió y la fila tiene **otro** `pago_id` (pago duplicado): `crearReembolso` con id `duplicado:<pagoId>` contra este `pagoId`, sin tocar la fila; push a gerencia → `reembolsado`.

- [ ] **Step 1: pruebas que fallan**

```ts
test('pago aprobado: por_confirmar, saldo del pedido sigue en 0, la tienda recibe el aviso y el cliente el correo', …);   // R4
test('la misma notificación dos veces: un solo aviso, un solo correo, pagado = esperado', …);                            // R3
test('monto distinto al esperado: no se aplica y avisa a gerencia', …);                                                  // R2
test('firma inválida → 401; ruta secreta equivocada → 404; tipo que no es payment → 200 sin leer el pago', …);
test('pago aprobado después de vencer: reembolso tardio por el total y el pedido sigue vencido', …);                     // R10
test('segundo pago aprobado para el mismo pedido: reembolso duplicado contra ese pago_id; el primero sigue por_confirmar', …);   // Review Focus 1
test('vencerPedidos no vence un pedido por_confirmar ni uno aplicado, aunque vence_en ya pasó', …);                      // R9
test('notificación de refunded que la app no pidió: no mueve saldo ni existencia y avisa a gerencia', …);                // R14
test('textoCorreo: cada tipo trae folio, importe en pesos y el enlace del ticket', …);
```

- [ ] **Step 2–5:** fallan, implementar, pasan, commit.

### Task 6: ejecutar reembolsos

**Files:** Modify `app/src/en-linea.ts`, `app/src/worker.ts` (`scheduled`) · Test `app/src/en-linea.test.ts`

**Interfaces:**
- Produces: `ejecutarReembolsos(env: Env): Promise<number>` — hasta 20 filas `pendiente`, más viejas primero. Por fila: `reembolsar(pago_id, importe, id)`; éxito → `hecho`; fallo → `intentos + 1`, y al llegar a 3 → `fallido` + push a gerencia «No se pudo reembolsar $X del pedido P-n. Revisa el saldo de Mercado Pago.» Se llama con `ctx.waitUntil` justo después de crear un reembolso y en cada corrida del cron (`if (mpActivo(env))`).
- `pagos_en_linea.reembolsado` se suma **al crear** la intención (dentro de `crearReembolso`, salvo `duplicado`), no al ejecutarla: así el neto de R5 es correcto aunque el reembolso siga pendiente.

- [ ] **Step 1: pruebas que fallan**

```ts
test('reembolso pendiente: una llamada a Mercado Pago con importe en pesos y la llave = id; queda hecho', …);
test('Mercado Pago rechaza: intentos 1, 2 y al tercero fallido con aviso a gerencia; reembolsado no cambia', …);   // Review Focus 5
test('ejecutarReembolsos dos veces seguidas: la fila hecha no se vuelve a mandar', …);
```

- [ ] **Step 2–5:** fallan, implementar, pasan, commit. PR 2 se mergea con CI verde: sin secretos no cambia nada visible.

---

## PR 3 — Confirmación en piso

### Task 7: aplicar el pago cuando todo está separado, y precio pactado

**Files:** Modify `app/src/en-linea.ts`, `app/src/pedidos.ts` (`leerPedidos`, exportar `ventaDePaquete`), `app/src/worker.ts` (`registrarVenta`, ruta de `separar`), `app/src/reportes.ts` · Test `app/src/en-linea.test.ts`

**Interfaces:**
- Produces: `CAJA_EN_LINEA = 'en-linea'`; `aplicarSiCompleto(env: Env, ctx: ExecutionContext, pedidoId: string): Promise<boolean>` — `true` si aplicó. La ruta `POST /api/avisos/pedidos/:folio/:producto/separar` lo llama tras un `'ok'`.
- Un solo batch, en este orden: (1) guarda: `update pedidos set saldo = case when revision = ?rev and estado = 'apartado' and exists (pago por_confirmar con pagado - reembolsado = ?neto) and exists (algún renglón) and not exists (renglón con separada_en null) then saldo else -1 end where id = ?`; (2) `insert into pedido_movimientos` (`tipo 'abono'`, `importe = neto`, `forma_pago 'tarjeta'`, `caja 'en-linea'`, `autor 'en-linea'`, `solicitud` y `respuesta` en JSON como los demás abonos); (3) `update pedidos set saldo = saldo + ?neto, vence_en = '9999-12-31T00:00:00.000Z', saldo_vence_en = '9999-12-31T00:00:00.000Z', revision = revision + 1` (R12: ni el apartado ni su saldo caducan; `sentenciasDePedido` rechaza un saldo con `saldo_vence_en` pasado); (4) `update pagos_en_linea set estado = 'aplicado', aplicado_en = ?`; (5) si `entrega = 'envio'`: `ventaDePaquete(env, pedidoId, <uuid>, total, ahora, 'en-linea', 'en-linea', 'tarjeta')`. `neto` debe ser igual a `subtotal + envio` del pedido leído; si no, no se intenta y se avisa a gerencia.
- R19: en `leerPedidos` el precio es `case when pe.entrega = 'envio' or pe.vendedora = 'en-linea' then l.precio else p.precio end`; en `registrarVenta` la consulta de `pactadas` acepta `(p.entrega = 'envio' or p.vendedora = 'en-linea')` (la línea `ENVIO` sigue solo para envío).
- R6: `reportes.ts` (suma de abonos por forma) muestra los de `caja = 'en-linea'` como forma `'en línea'`, aparte de `'tarjeta'`. Antes de tocarlo, leer todos los consumidores de `pedido_movimientos` y de `ventas.caja` (`corte.ts`, `cep.ts`, `reportes.ts`, tablero) y anotar en el PR que ninguno asigna la caja `'en-linea'` a un corte.

- [ ] **Step 1: pruebas que fallan**

```ts
test('separar la última pieza aplica el pago: saldo = total, abono tarjeta en caja en-linea, pago aplicado', …);        // R4, R5
test('con una pieza sin separar no aplica nada', …);
test('aplicarSiCompleto dos veces: un solo abono', …);
test('envío: al aplicar queda vendido y liquidado con su ticket, al precio pagado', …);
test('recoger: el precio de catálogo sube después del pago y la caja cobra lo pagado; el saldo cubre el total', …);   // R19
test('el abono en-linea no entra al corte de ninguna caja y en Reportes sale como «en línea»', …);                     // R6
test('pieza en otra sucursal: tras aplicar aparece en por_mandar (ya tiene dinero registrado)', …);
test('un pedido aplicado se cobra en caja 40 días después: el saldo no venció', …);                                     // R12
```

- [ ] **Step 2–5:** fallan, implementar, pasan (`npm test` completo: toca el cobro de la caja), commit.

### Task 8: «No la encuentro»

**Files:** Modify `app/src/en-linea.ts`, `app/src/avisos-pedidos.ts` (lista), `app/src/worker.ts` (ruta), `app/public/avisos.html`, `app/public/ayuda-contenido.js` · Test `app/src/en-linea.test.ts`

**Interfaces:**
- Produces: `POST /api/avisos/pedidos/:folio/:producto/faltante` (mismo permiso y misma regla de tienda que `separar`) → `marcarFaltante(env, ctx, folio: number, productoId: string, quien: string, tienda: string): Promise<'ok' | 'no_existe' | 'ya'>`.
- Condición única, evaluada en SQL en cada sentencia del batch: pedido `apartado` con `vendedora = 'en-linea'`, pago `por_confirmar`, renglón con `separada_en is null`, y tienda del renglón = la de la terminal (o dueño).
- Batch: `crearReembolso` (id UUID, `motivo 'faltante'`, `importe` = precio × cantidad del renglón; si es el **último** renglón, `importe = pagado - reembolsado`, que incluye el envío) · `insert into conteo_ajustes` (motivo `'no encontrada'`, `cantidad`, `antes = existencia + cantidad`, `despues = existencia`, `ajustado_por = quien`, con `tienda` si no es Soledad) · `delete from pedido_lineas` · `update pedidos set revision = revision + 1` · si era el último renglón: `update pedidos set estado = 'cancelado'` y `update pagos_en_linea set estado = 'reembolsado'`. La existencia **no** se devuelve: la pieza ya estaba descontada y no vuelve a la venta (R11). El envío del pedido no se recalcula (R7).
- Después del batch: `ejecutarReembolsos`, push a gerencia («P-n: <pieza> no se encontró. La reportó <quien>.»), correo al cliente («Pieza faltante»), `aplicarSiCompleto` (las que quedan pueden estar ya todas separadas), `conciliarSeguro`.
- `avisosDePedidos`: cada fila de `por_separar` gana `en_linea: boolean` y `telefono` (solo si `en_linea`).
- `avisos.html`: etiqueta «Pagado en línea» y botón secundario «No la encuentro» solo si `en_linea`; pide confirmar con el texto «¿Segura que no está? Se le reembolsará al cliente y se avisará a gerencia.»

- [ ] **Step 1: pruebas que fallan**

```ts
test('falta 1 de 2: reembolso por su precio, renglón fuera, existencia sigue descontada, ajuste «no encontrada» a nombre de quien la reportó', …);   // R11
test('falta 1 de 2 y la otra ya estaba separada: se aplica el neto y el pedido queda pagado', …);                                                   // R5
test('falta la única pieza de un envío: reembolso de precio + envío, pedido cancelado, pago reembolsado', …);
test('pedido de $1,050 con envío gratis: falta una de $100 y el envío sigue en $0', …);                                                              // R7
test('faltante dos veces sobre el mismo renglón: la segunda responde «ya» y hay un solo reembolso', …);
test('separar y faltante a la vez sobre el mismo renglón: gana una sola; nunca hay reembolso de una pieza separada', …);                           // Review Focus 4
test('faltante en un apartado normal (portal o caja) → «ya», sin tocar nada', …);
test('ayuda-contenido cita «No la encuentro» y src/ayuda.test.ts pasa', …);
```

- [ ] **Step 2–5:** fallan, implementar, pasan, commit. PR 3 lleva en su descripción lo que pide prueba física: cobrar en caja un apartado para recoger pagado en línea (lector, impresora).

---

## PR 4 — Ticket, correos y entrega

### Task 9: ticket del cliente y correos

**Files:** Create `app/public/ticket.html`, `app/public/ticket.js`, `app/src/ticket.test.ts` · Modify `app/src/en-linea.ts`, `app/src/worker.ts` (`rutaPortalPublico`: `/pedido/<clave>` sirve `ticket.html`; `/ticket.js` en la lista de assets; ruta `llego` llama `avisarListo`), `docs/CONTRATO-PORTAL.md`

**Interfaces:**
- Consumes: `textoCorreo` (Task 5).
- Produces: `GET /api/en-linea/ticket/<clave>[?pago=<id>]` → busca por `clave`; 404 si no existe. Con `?pago=` llama antes a `procesarPago` (el cliente regresó antes que la notificación). Respuesta: `{ folio, estado, lineas: [{ nombre, precio }], faltantes: [{ nombre, importe }], total, reembolsado, entrega, recoge_en_nombre, viernes_envio, guia, clave_corta, qr }`. `estado` ∈ `'por_pagar' | 'confirmando' | 'confirmado' | 'listo' | 'enviado' | 'entregado' | 'cancelado'`. `clave_corta` y `qr` (`EDL-<folio>-<clave_corta>`) solo en `'listo'`.
- Estados: pago `creado` + pedido `apartado` → `por_pagar` (incluye `url_pago`); pago `creado` + pedido vencido/cancelado, o pago `reembolsado` → `cancelado`; `por_confirmar` → `confirmando`; `aplicado` + recoger + no `lista_para_entregar` → `confirmado`; `aplicado` + recoger + `lista_para_entregar` → `listo`; envío `vendido` sin guía → `confirmado`, con guía → `enviado`; recoger `vendido` → `entregado`.
- Produces: `avisarListo(env, ctx, pedidoId): Promise<void>` — si el pedido está en `'listo'` (o envío `confirmado`) y `update pagos_en_linea set listo_avisado_en = ? where pedido_id = ? and listo_avisado_en is null` cambió una fila, manda el correo. Lo llaman `aplicarSiCompleto` y la ruta `llego`.
- `ticket.js`: lee la clave de la ruta, pide el ticket cada 20 s mientras el estado sea `por_pagar` o `confirmando`, dibuja el QR con `/vendor/qrcode-generator.js`. Exporta la función pura `vistaDe(ticket): { titulo: string; lineas: string[]; qr: string | null }` para probarla. `ticket.html` lleva `<meta name="robots" content="noindex">` y las mismas cabeceras que el portal.

- [ ] **Step 1: pruebas que fallan**

```ts
test('ticket: clave equivocada → 404; por_confirmar → «confirmando», sin clave_corta ni qr', …);                 // R16
test('ticket listo: qr = EDL-<folio>-<clave_corta>; con una pieza en camino es «confirmado» y sin qr', …);
test('ticket con ?pago= aplica el pago si la notificación no ha llegado', …);
test('avisarListo: un solo correo aunque se llame dos veces; se manda al marcar «llegó» la última pieza', …);
test('vistaDe: faltante tachado con su importe; por_pagar ofrece volver a Mercado Pago', …);
test('host público: /pedido/<clave> sirve ticket.html y /ticket.js; en el host del personal no existen', …);
```

- [ ] **Step 2–5:** fallan, implementar, pasan, commit.

### Task 10: validar la entrega y Pedidos

**Files:** Modify `app/src/en-linea.ts`, `app/src/pedidos.ts` (`listarPedidos`, `GET /api/pedidos/:folio`, ruta nueva en `rutaPedidos`), `app/src/worker.ts` (`scheduled`), `app/public/pedidos.html`, `app/public/ayuda-contenido.js` · Test `app/src/en-linea.test.ts`, `app/src/pedidos-pantalla.test.ts`

**Interfaces:**
- Produces: `POST /api/pedidos/:folio/validar-entrega { clave?: string, via?: 'qr' | 'clave', telefono4?: string }` → 200 `{ ok: true, con: 'qr' | 'clave' | 'telefono' }`; 403 `{ error: 'No coincide.' }`; 409 si el pedido no está pagado en línea y aplicado. `clave` se compara con `clave_corta`; `telefono4` con los últimos 4 dígitos de `pedidos.telefono`. Guarda `validado_en`, `validado_por`, `validado_con`. No bloquea el cierre en caja (R16).
- `listarPedidos` y la lectura por folio añaden a cada pedido en línea `en_linea: { estado, direccion, validado_con, correo }` (una consulta más sobre `pagos_en_linea`, no dentro de `leerPedidos`).
- `pedidos.html`: etiqueta «Pagado en línea ✓» (o «Pago por confirmar») en lugar de la fecha de vencimiento, la dirección en los envíos, botón «Validar entrega» (escanear con `camara.js` / lector: acepta `EDL-<folio>-<clave>`; o teclear la clave; o «Sin ticket: últimos 4 del teléfono»), y «Entregado sin validar» visible para gerencia cuando un pedido en línea se cerró con `validado_con` nulo.
- Cron: `avisarNoRecogidos(env): Promise<number>` — pedidos en línea `aplicado`, `entrega = 'tienda'`, `estado = 'apartado'`, `aplicado_en` de hace 7 días o más y `aviso_7d_en is null` → push a gerencia y marca (R12).

- [ ] **Step 1: pruebas que fallan**

```ts
test('validar-entrega: clave correcta por qr → con «qr»; tecleada → «clave»; 4 dígitos correctos → «telefono»', …);
test('validar-entrega: clave o dígitos equivocados → 403 y no guarda nada; pedido sin pago aplicado → 409', …);
test('GET /api/pedidos: el pedido en línea trae en_linea con su estado y dirección; los demás no', …);
test('avisarNoRecogidos: avisa una vez a los 7 días y no libera las piezas', …);                              // R12
test('pedidos.html y ayuda-contenido citan «Validar entrega» y «Pagado en línea»', …);
```

- [ ] **Step 2–5:** fallan, implementar, pasan, commit. Pendiente físico en el PR: leer el QR desde la pantalla de un celular con el lector y con la cámara.

---

## PR 5 — El cliente: resumen con tarjeta

### Task 11: botón «Pagar con tarjeta» y formulario del invitado

**Files:** Modify `app/src/portal.ts` (config), `app/public/apartar.js`, `app/public/portal.js`, `app/public/portal.html`, `app/public/portal.css`, `app/src/apartar.test.ts`, `docs/CONTRATO-PORTAL.md`, `docs/UX-COMPRA.md`

**Interfaces:**
- `GET /api/portal/config` gana `pago_tarjeta: boolean` (= `mpActivo(env)`).
- `apartar.js` exporta: `validarContacto(c: { nombre: string; telefono: string; correo: string; direccion: string; entrega: 'tienda' | 'envio' }): { campo: string; error: string } | null` (mismas reglas que el servidor); `cuerpoCompra(id, codigos, entrega, recogeEn, contacto)`; `textoTarjeta(total: number): string` → «Pagar $450 con tarjeta».
- El resumen de un paso (`iniciarApartar`) muestra, si `pago_tarjeta`: botón principal «Pagar $TOTAL con tarjeta» para todos; debajo «Apartar con $100 (transferencia)» solo con sesión. Sin sesión, la hoja de invitado deja de ser el único camino: «Pagar con tarjeta» abre el formulario (nombre, correo, teléfono; dirección si es envío) con «Al continuar aceptas el aviso de privacidad» enlazado. Con sesión, nombre y teléfono llegan prellenados de `/api/portal/yo`.
- Al enviar: `POST /api/en-linea/comprar`; guarda `ticket` en `sessionStorage`; `location.href = url_pago`. 409 con `no_disponibles`: mismo manejo que el apartado (quitar y reintentar con otro `id`). Evento de medición `pagar_tarjeta` (añadirlo a la lista de eventos válidos de `catalogo.ts`).
- Si `pago_tarjeta` es `false`, la pantalla queda exactamente como hoy.

- [ ] **Step 1: pruebas que fallan**

```ts
test('validarContacto: nombre vacío, correo sin @, teléfono de 9 dígitos y envío sin dirección devuelven su campo; todo bien → null', …);
test('cuerpoCompra arma { id, codigos, entrega, recoge_en, nombre, telefono, correo, direccion }', …);
test('portal.html tiene el formulario del invitado y el enlace al aviso de privacidad', …);
test('config: pago_tarjeta false sin secretos y true con los tres', …);
```

- [ ] **Step 2–5:** fallan, implementar, pasan, capturas a 360 px y 390 px en el PR, commit. `CONTRATO-PORTAL.md` documenta `/api/en-linea/*`, `/pedido/<clave>` y la compra sin sesión; `UX-COMPRA.md` marca D4 reabierta el 13/12 y B4/C1 hechas.

### Task 12: prueba completa en sandbox (con Isaac)

No hay código salvo correcciones. Requiere que Isaac cargue en el sandbox las credenciales **de prueba** (`wrangler secret put` × 3 con `--config wrangler.sandbox.jsonc`), corra la migración 099 en sandbox, despliegue el sandbox y registre la URL de notificaciones en el panel de Mercado Pago.

- [ ] Compra para recoger con tarjeta de prueba aprobada → ticket «confirmando» → «Separar» en Avisos → correo y ticket «listo» con QR → «Validar entrega» → cobro en caja a $0.
- [ ] Compra de dos piezas, «No la encuentro» en una → reembolso parcial visible en el panel de prueba, correo, ticket con la pieza tachada.
- [ ] Compra con envío → liquidada al confirmar, dirección visible en Pedidos, guía.
- [ ] Tarjeta rechazada → el pedido vence solo y las piezas vuelven.
- [ ] Confirmar lo [SIN VERIFICAR]: firma de la notificación, exclusión de medios de pago, vencimiento de la preferencia, `binary_mode`, reembolso parcial. Lo que difiera se corrige en `mercadopago.ts` con su prueba.
- [ ] Comentario final en #1118 con lo probado y lo pendiente. Producción (secretos, migración, deploy y una compra real de bajo monto con reembolso) la corre Isaac.
