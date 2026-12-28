// Worker + SQLite y el script real de /etiquetas, con BLE simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { tienda, DUENO } from './prueba-d1.ts';
import worker from './worker.ts';
import { tsplEtiqueta, etiquetaVigente, partirNombre, NOMBRE_MAX, precioImpreso, textoImpreso, gradoImpreso, impresas as marcasReales, marcarImpresa as marcarReal,
  desmarcarDesde as desmarcarReal, olvidarMarca as olvidarReal, adoptarMarca as adoptarReal, adoptarMarcas as adoptarVarias, esPropia, noImprime as noImprimeReal, conectarEtiquetera as conectarReal, existenciaDe, precioCambiado } from '../public/etiquetera.js';
import { esRopa } from '../public/ropa.js';
import { nombreEstado } from '../public/estados.js';
import { reclamarDeudas, soltarDeudas } from '../public/envio-etiquetas.js';

const modulo = readFileSync('public/imprimir-lote.js', 'utf8');
const fuente = readFileSync('public/envio-etiquetas.js', 'utf8').replace(/^import .*;$/gm, '').replace(/^export /gm, '') + '\n'
  + modulo.slice(modulo.indexOf('const lista ='), modulo.lastIndexOf('return { imprimir, pintar, cargar'));
const DESDE = '2026-10-11T15:00:00.000Z';
const ANTES = '2026-10-11T14:00:00.000Z';
const DESPUES = '2026-10-11T16:00:00.000Z';

test('/api/etiquetas conserva categoría al imprimir y reimprimir: Ropa sin grado y MG con grado', async t0 => {
  const t = tienda(); t0.after(() => t.db.close());
  const ropa = agregar(t), mg = agregar(t);
  t.db.prepare("update productos set categoria='hogar',estado_fisico='danado' where id=?").run(mg);
  assert.equal(t.db.prepare('select estado_fisico from productos where id=?').get(ropa)!.estado_fisico, 'nuevo');
  let codigos: string[] | undefined;
  for (let intento = 0; intento < 2; intento++) {
    const r = await t.pedir('/api/etiquetas', { ids: [ropa, mg] });
    assert.equal(r.status, 200);
    const prendas = r.cuerpo.filter((p: any) => p.categoria === 'ropa');
    const generales = r.cuerpo.filter((p: any) => p.categoria === 'hogar');
    assert.equal(prendas.length, 1); assert.equal(generales.length, 1);
    // El letrero (#737) se calcula con categoría, nombre, marca y talla: la respuesta que alimenta la etiqueta trae las cuatro.
    for (const p of r.cuerpo) for (const campo of ['categoria', 'nombre', 'marca', 'talla']) assert.ok(campo in p, `falta ${campo}`);
    assert.doesNotMatch(tsplEtiqueta(prendas[0]), /^BOX |,"4",0,1,1,"[ABC]"/m);
    assert.match(tsplEtiqueta(generales[0]), /,"4",0,1,1,"B"/);
    const actuales = r.cuerpo.map((p: any) => p.codigo);
    if (codigos) assert.deepEqual(actuales, codigos);
    codigos = actuales;
  }
});

function agregar(t: ReturnType<typeof tienda>, creado = DESPUES, estado = 'listo', stock = 1) {
  const id = crypto.randomUUID();
  t.db.prepare(`insert into productos (id, nombre, categoria, estado_analisis, precio, stock, semana_ingreso, creado_en, actualizado_en)
                values (?, 'Camisa', 'ropa', ?, 7900, ?, '2026-S41', ?, ?)`).run(id, estado, stock, creado, new Date().toISOString());   // como la app: actualizado_en es ahora
  return id;
}

test('desde filtra en servidor antes del tope de 2000 y combina el estado sin cambiar la API anterior', async () => {
  const t = tienda();
  try {
    for (let i = 0; i < 2001; i++) agregar(t, ANTES);
    const listo = agregar(t), pendiente = agregar(t, DESPUES, 'pendiente');
    assert.equal((await t.pedir('/api/borradores')).cuerpo.length, 2003);   // DAT-05 (#1161): las que siguen sin código no caen por el tope (aquí ninguna tiene código)
    const nuevas = await t.pedir(`/api/borradores?desde=${DESDE}`);
    assert.equal(nuevas.status, 200);
    assert.deepEqual(nuevas.cuerpo.map((p: any) => p.id), [listo, pendiente]);
    assert.deepEqual((await t.pedir(`/api/borradores?estado=listo&desde=${DESDE}`)).cuerpo.map((p: any) => p.id), [listo]);
    for (const fecha of ['', 'ayer', '2026-13-01', "' or 1=1 --", '2026-10-11']) {
      assert.equal((await t.pedir(`/api/borradores?desde=${encodeURIComponent(fecha)}`)).status, 400);
    }
  } finally { t.db.close(); }
});

test('salud identifica sandbox y da la hora del servidor sin credenciales', async () => {
  const t = tienda();
  try {
    assert.equal((await t.pedir('/api/salud')).cuerpo.ambiente, 'produccion');
    t.env.AMBIENTE = 'sandbox';
    const salud = (await t.pedir('/api/salud')).cuerpo;
    assert.equal(salud.estado, 'ok');
    assert.equal(salud.ambiente, 'sandbox');
    assert.equal(new Date(salud.ahora).toISOString(), salud.ahora);
    assert.deepEqual(Object.keys(salud).sort(), ['ahora', 'ambiente', 'estado']);
  } finally { t.db.close(); }
});

test('la cámara recibe precios en producción y sandbox; solo sandbox lleva franja', async () => {
  const t = tienda(), anterior = (globalThis as any).HTMLRewriter;
  t.env.ASSETS = { fetch: async () => new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } }) } as Fetcher;
  (globalThis as any).HTMLRewriter = class {
    handler: any;
    on(_selector: string, handler: any) { this.handler = handler; return this; }
    transform() {
      const datos = { precios: '', franja: '' };
      this.handler.element({ setAttribute: (nombre: string, valor: string) => { assert.equal(nombre, 'data-precios-ropa'); datos.precios = valor; },
        prepend: (html: string) => { datos.franja = html; } });
      return new Response(JSON.stringify(datos));
    }
  };
  try {
    for (const ambiente of [undefined, 'sandbox']) {
      t.env.AMBIENTE = ambiente;
      const r = await worker.fetch!(new Request('https://caja.prueba/captura') as never, t.env, t.ctx as never);
      assert.equal(r.status, 200);
      const datos = await r.json() as any;
      assert.deepEqual(JSON.parse(datos.precios), [30000, 20000, 15000, 12000, 10000, 8000, 5000]);
      assert.equal(datos.franja.includes('SANDBOX'), ambiente === 'sandbox');
    }
  } finally { (globalThis as any).HTMLRewriter = anterior; t.db.close(); }
});

/** Una peticion al Worker por el host de la PC (`caja.prueba`) o por el del celular (`captura.prueba`, el HOST_VENDEDOR). */
function pedirPor(t: ReturnType<typeof tienda>, host: string) {
  return async (ruta: string, cuerpo?: unknown, metodo = 'POST') => {
    if (host === CELULAR) t.env.HOST_VENDEDOR = CELULAR;
    const r = await worker.fetch!(new Request(`https://${host}${ruta}`, cuerpo === undefined ? {} : {
      method: metodo, headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) }) as never, t.env, t.ctx as never);
    return { status: r.status, cuerpo: (await r.json().catch(() => ({}))) as Record<string, any> };
  };
}
const CELULAR = 'captura.prueba';

/**
 * El script real de /etiquetas (motor + envio-etiquetas.js) con BLE simulado y la base de verdad detras. Las marcas locales
 * usan las funciones reales de etiquetera.js sobre el almacenamiento de ESTA pagina; solo el reclamo y la liberacion
 * (que son fetch) pasan por el Worker real, por el host de la PC o por el del celular.
 */
async function pagina(t: ReturnType<typeof tienda>, ambiente = 'sandbox', almacen = new Map<string, string>(), host = 'caja.prueba', vista: unknown = null, inicial: Record<string, unknown> = {}) {
  const elementos = new Map<string, any>();
  const $ = (id: string) => {
    if (!elementos.has(id)) elementos.set(id, { textContent: '', hidden: false, disabled: false, innerHTML: '', style: {},
      eventos: new Map(), addEventListener(evento: string, fn: any) { this.eventos.set(evento, fn); }, querySelectorAll: () => [] });
    return elementos.get(id);
  };
  const estado = { conectada: true, falloBle: false, falloRed: false, falloMarca: false, permiso: 0, exigirDudosa: true,
    enviadas: [] as { id: string; copias: number }[], detenido: false, antesDePreparar: null as null | (() => Promise<void>),
    reclamos: [] as { ids: string[]; reimprimir?: boolean; preparar?: boolean }[], liberadas: [] as string[][], antesDeReclamar: null as null | (() => void | Promise<void>),
    sinRedParaReclamar: false, tiempoAgotado: false, liberadasEn: [] as (Record<string, string> | null)[], rutas: [] as string[],
    reconectable: true, reconexiones: 0, perderRespuesta: false, perderExistencia: false, cortaEn: 1 };
  Object.assign(estado, inicial);   // el estado de la impresora al ABRIR la página (#784)
  const pedir = pedirPor(t, host);
  const almacenWeb = { getItem: (k: string) => almacen.get(k) ?? null, setItem: (k: string, v: string) => almacen.set(k, v), removeItem: (k: string) => almacen.delete(k) };
  /** Las funciones de etiquetera.js leen globalThis.localStorage: aqui apunta al almacenamiento de esta pagina mientras corren. */
  const conAlmacen = <A extends unknown[], R>(fn: (...a: A) => R) => (...a: A): R => {
    const previo = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { value: almacenWeb, configurable: true, writable: true });
    try { return fn(...a); } finally { if (previo) Object.defineProperty(globalThis, 'localStorage', previo); else delete (globalThis as any).localStorage; }
  };
  const marcas = conAlmacen(marcasReales);
  const contexto: Record<string, any> = {
    vista, document: { getElementById: $ }, navigator: { bluetooth: {}, locks: { request: async (_nombre: string, _opciones: any, fn: any) => fn({}) } },
    localStorage: almacenWeb,
    fetch: async (ruta: string, opciones?: any) => {
      if (estado.falloRed) throw new Error('sin red');
      estado.rutas.push(ruta);
      if (ruta === '/api/salud') return { ok: true, json: async () => ({ estado: 'ok', ambiente, ahora: DESDE }) };
      const r = await pedir(ruta, opciones?.body ? JSON.parse(opciones.body) : undefined, opciones?.method);
      if (estado.perderRespuesta && ruta === '/api/etiquetas/deudas' && opciones?.method === 'POST') { estado.perderRespuesta = false; throw new Error('se cortó la red'); }   // la base la recibió, el aparato no lo supo
      if (estado.perderExistencia && /\/existencia$/.test(ruta)) { estado.perderExistencia = false; throw new Error('se cortó la red'); }   // #825: la base aplicó la suma, el aparato no lo supo
      return { ok: r.status < 300, status: r.status, json: async () => r.cuerpo };
    },
    // «Este aparato no imprime» (#781): con el interruptor en el almacenamiento de esta pagina, lo decide la guarda REAL de etiquetera.js.
    conectarEtiquetera: async () => { if (conAlmacen(noImprimeReal)()) await conAlmacen(conectarReal)(); estado.permiso++; estado.conectada = true; },
    etiqueteraLista: () => estado.conectada && !conAlmacen(noImprimeReal)(),
    noImprime: conAlmacen(noImprimeReal),
    // Sin clic (getDevices): solo lo logra si la AE240 recordada está prendida; nunca abre el selector.
    reconectarEtiquetera: async () => { estado.reconexiones++; if (conAlmacen(noImprimeReal)()) return false; if (estado.reconectable) estado.conectada = true; return estado.conectada; },
    imprimirEtiquetas: async (p: any, copias: number, avanzar: any) => {
      if (estado.exigirDudosa) assert.equal(almacen.get('etiqueta-automatica-dudosa'), p.id);
      estado.enviadas.push({ id: p.id, copias });
      // Como el real: falla (false) solo si salieron menos de las pedidas, y la primera etiqueta ya pudo haber salido.
      if (estado.falloBle) { if (copias > 1) avanzar(Math.min(estado.cortaEn, copias - 1)); return false; }
      avanzar(1);
      return true;
    },
    impresas: marcas, marcarImpresa: (...a: Parameters<typeof marcarReal>) => { if (!estado.falloMarca) conAlmacen(marcarReal)(...a); },
    etiquetaVigente, precioImpreso, textoImpreso, gradoImpreso, esPropia, esRopa, nombreEstado, historialTexto: () => '', existenciaDe, precioCambiado,
    desmarcarDesde: conAlmacen(desmarcarReal), olvidarMarca: conAlmacen(olvidarReal), adoptarMarca: conAlmacen(adoptarReal), adoptarMarcas: conAlmacen(adoptarVarias),
    // El reclamo y la liberacion de etiquetera.js, contra el Worker real; sin red lanzan / devuelven false como los reales.
    reclamarEtiquetas: async (ids: string[], { preparar, ...opciones }: { reimprimir?: boolean; version?: string; preparar?: boolean } = {}) => {
      estado.reclamos.push({ ids, reimprimir: opciones.reimprimir, preparar });
      if (preparar) await estado.antesDePreparar?.();
      await estado.antesDeReclamar?.();
      if (estado.tiempoAgotado) throw new Error('La base no respondió a tiempo. No se imprimió: revisa la red e intenta otra vez.');   // sin `sinRed`, como el real
      if (estado.falloRed || estado.sinRedParaReclamar) throw Object.assign(new Error('Sin red: sin red'), { sinRed: true });
      const r = await pedir(preparar ? '/api/etiquetas' : '/api/etiquetas/enviadas', { ids, origen: host === CELULAR ? 'celular' : 'pc', ...opciones, ...(preparar && { reclamar: true }) });
      if (r.status >= 300) throw new Error(r.cuerpo.error);
      return r.cuerpo;
    },
    // Igual que el real: con `en` solo se sueltan las piezas con hora de reclamo, y la hora viaja en `etiquetas_en`.
    soltarEtiquetas: async (ids: string[], en: Record<string, string> | null = null) => {
      estado.liberadas.push(ids); estado.liberadasEn.push(en);
      if (estado.falloRed) return false;
      const sueltas = en ? ids.filter((id) => en[id]) : ids;
      if (!sueltas.length) return true;
      return (await pedir('/api/etiquetas/enviadas', en ? { ids: sueltas, etiquetas_en: Object.fromEntries(sueltas.map((id) => [id, en[id]])) } : { ids: sueltas }, 'DELETE')).status === 200;
    },
    detenerEnvio: (valor = true) => { estado.detenido = valor; }, envioDetenido: () => estado.detenido, errorEnvio: () => 'BLE falló',
    setInterval() {}, AbortSignal, encodeURIComponent, Date, Map, Set, console, crypto,
  };
  const api = await runInNewContext(`(async () => { ${fuente}
    return { iniciarAutomatica, imprimirNuevas, imprimir, pausarAutomatica, cargar, noSalio, reanudacion, activa: () => automaticaActiva, avisoPC };
  })()`, contexto);
  /** Reclama como lo hace imprimir() y deja lo reclamado en el almacenamiento, como si la página se hubiera cerrado antes de mandarlo. */
  const reclamarComoOtraPagina = async (ids: string[]) => {
    const r = await pedir('/api/etiquetas', { ids, reclamar: true, origen: host === CELULAR ? 'celular' : 'pc' });
    almacen.set('etiqueta-reclamadas-sin-enviar', JSON.stringify(Object.fromEntries(r.cuerpo.reclamadas.map((id: string) => [id, r.cuerpo.ahora]))));
    return r.cuerpo;
  };
  return { ...api, estado, $, almacen, marcas, reclamarComoOtraPagina };
}

function capturarRopa(t: ReturnType<typeof tienda>, id: string, precio: string, datos: { prenda?: string; marca?: string } = {}) {
  const cuerpo = new FormData();
  cuerpo.append('id', id);
  cuerpo.append('estado_fisico', 'nuevo');
  cuerpo.append('cantidad', '2');
  cuerpo.append('talla', 'M');
  cuerpo.append('precio_ropa', precio);
  if (datos.prenda !== undefined) cuerpo.append('prenda', datos.prenda);
  if (datos.marca !== undefined) cuerpo.append('marca', datos.marca);
  cuerpo.append('foto', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], `${id}.jpg`, { type: 'image/jpeg' }));
  return worker.fetch!(new Request('https://caja.prueba/api/borradores', { method: 'POST', body: cuerpo }) as never,
    t.env, { waitUntil() { assert.fail('La ropa con precio asignado no necesita IA'); } } as never);
}

test('las siete categorías se guardan con foto, talla y precio exacto, sin IA, redondeo ni precio de lista inventado', async () => {
  const t = tienda();
  try {
    t.env.AMBIENTE = 'sandbox';
    for (const precio of [30000, 20000, 15000, 12000, 10000, 8000, 5000]) {
      const id = crypto.randomUUID();
      const captura = await capturarRopa(t, id, String(precio));
      assert.equal(captura.status, 201);
      assert.equal((await captura.json() as any).estado_analisis, 'listo');
      t.db.prepare('update productos set creado_en=? where id=?').run(DESPUES, id);
      const fila = t.db.prepare('select nombre, categoria, precio, precio_lista, talla, stock from productos where id=?').get(id)!;
      assert.deepEqual({ ...fila }, { nombre: 'Ropa', categoria: 'ropa', precio, precio_lista: 0, talla: 'M', stock: 2 });
      assert.ok(await t.env.FOTOS.get(`fotos/${id}.jpg`));
      const lista = (await t.pedir('/api/etiquetas', { ids: [id] })).cuerpo;
      const etiqueta = tsplEtiqueta(lista[0]);
      assert.ok(etiqueta.includes(`$${precio / 100}`));
      assert.ok(etiqueta.includes('M'));
    }
    const p = await pagina(t);
    await p.iniciarAutomatica();
    assert.equal(p.estado.enviadas.length, 0, '#573: una prenda con foto espera su tarjeta de revisión; la automática no la imprime sola');
    t.db.prepare('update productos set por_revisar=0').run();   // lo que hace «Guardar e imprimir» en la tarjeta (PATCH revision {confirmar})
    await p.imprimirNuevas();
    assert.equal(p.estado.enviadas.length, 7);
    assert.ok(p.estado.enviadas.every((p: any) => p.copias === 2));
  } finally { t.db.close(); }
});

test('ropa guarda nombre y marca con prenda+marca, solo prenda, solo marca o ninguna; rechaza datos invalidos', async () => {
  const t = tienda();
  try {
    t.env.AMBIENTE = 'sandbox';
    const casos = [
      [{ prenda: '  Sudadera ', marca: ' All in Motion  ' }, 'Sudadera All in Motion', 'All in Motion'],
      [{ prenda: 'Vestido' }, 'Vestido', ''],
      [{ marca: 'Universal Thread' }, 'Ropa Universal Thread', 'Universal Thread'],
      [{}, 'Ropa', ''],
    ] as const;
    for (const [datos, nombre, marca] of casos) {
      const id = crypto.randomUUID();
      assert.equal((await capturarRopa(t, id, '15000', datos)).status, 201);
      assert.deepEqual({ ...t.db.prepare('select nombre, marca from productos where id=?').get(id)! }, { nombre, marca });
    }
    for (const datos of [{ prenda: 'Abrigo' }, { prenda: 'Sudadera\n' }, { marca: 'x'.repeat(41) }, { marca: 'Marca\nX' }]) {
      const id = crypto.randomUUID();
      assert.equal((await capturarRopa(t, id, '15000', datos)).status, 400);
      assert.equal(t.db.prepare('select count(*) n from productos where id=?').get(id)!.n, 0);
    }
  } finally { t.db.close(); }
});

test('nombre largo de ropa cabe en los dos renglones actuales de AE240', () => {
  const [primero, segundo] = partirNombre('Traje de baño Universal Thread');
  assert.equal(primero, 'Traje de bano Universal Thread');
  assert.equal(segundo, undefined);
  assert.ok(primero.length <= NOMBRE_MAX);
  // En la etiqueta de pieza el renglon cede la esquina al letrero (#737): ya no cabe en uno, pero las dos mitades salen enteras.
  const tspl = tsplEtiqueta({ codigo: 'ED-000001', nombre: 'Traje de baño Universal Thread', precio: 15000, precio_lista: 0, semana_ingreso: '2026-S41' });
  assert.ok(tspl.includes('"Traje de bano Universal"') && tspl.includes('"Thread"'));
});

test('precio de ropa en producción y sandbox con rol de captura; valores alterados no guardan foto ni producto', async () => {
  const t = tienda();
  try {
    const antes = t.db.prepare('select count(*) n from productos').get()!.n;
    const prod = crypto.randomUUID();
    assert.equal((await capturarRopa(t, prod, '20000')).status, 201);
    assert.equal(t.db.prepare('select precio from productos where id=?').get(prod)!.precio, 20000);
    t.env.AMBIENTE = 'sandbox';
    // #714: un precio fuera de los escalones ya no es inválido para el dueño (ver ropa-prendas.test.ts); sí lo es el que no es entero positivo.
    for (const precio of ['', 'NaN', '-5000', '0', '8000.5']) {
      const id = crypto.randomUUID();
      assert.equal((await capturarRopa(t, id, precio)).status, 400);
      assert.equal(await t.env.FOTOS.get(`fotos/${id}.jpg`), null);
    }
    assert.equal(t.db.prepare('select count(*) n from productos').get()!.n, antes + 1);
    t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en)
                  values ('caja@prueba.mx', 'Caja', 'cajero', 1, '', '')`).run();
    t.env.DEV_USUARIO = 'caja@prueba.mx';
    assert.equal((await capturarRopa(t, crypto.randomUUID(), '5000')).status, 403);
  } finally { t.db.close(); }
});

test('reintentar la foto de ropa no repone ventas ni pisa nombre, precio, talla o código ya revisados', async () => {
  const t = tienda();
  try {
    t.env.AMBIENTE = 'sandbox';
    const id = crypto.randomUUID();
    assert.equal((await capturarRopa(t, id, '20000')).status, 201);
    const codigo = (await t.pedir('/api/etiquetas', { ids: [id] })).cuerpo[0].codigo;
    t.db.prepare("update productos set stock=1, nombre='Camisa All in Motion', marca='All in Motion', precio=15000, talla='L' where id=?").run(id);
    assert.equal((await capturarRopa(t, id, '20000', { prenda: 'Playera', marca: 'Cat & Jack' })).status, 201);
    const fila = t.db.prepare('select nombre, marca, precio, stock, talla, codigo, estado_analisis from productos where id=?').get(id)!;
    assert.deepEqual({ ...fila }, { nombre: 'Camisa All in Motion', marca: 'All in Motion', precio: 15000, stock: 1, talla: 'L', codigo, estado_analisis: 'listo' });
  } finally { t.db.close(); }
});

const camara = readFileSync('public/captura.html', 'utf8');

test('cámara exige precio y talla y guarda la categoría junto a la foto antes de subir', async () => {
  const llamadas: string[] = [], guardadas: any[] = [];
  const contexto = {
    modoRopa: true, preciosRopa: [30000, 20000, 15000, 12000, 10000, 8000, 5000], precioRopa: null as number | null,
    panelPrecio: { classList: { add() { llamadas.push('falta precio'); } } }, document: { getElementById: () => ({ textContent: '' }) },
    selector: { valor: () => 'M', faltante() { assert.fail('talla ya elegida'); } },
    capturar: async () => { llamadas.push('foto'); contexto.precioRopa = 5000; return new Blob(['foto']); },
    guardar: async (p: any) => { llamadas.push('guardar'); guardadas.push(p); },
    pintarMiniatura() {}, actualizarContador() {}, procesarCola() { llamadas.push('subir'); },
    crypto, Date, estadoFisico: 'nuevo', cantidad: 2, tomadas: 0, piezasTotales: 0, prendaRopa: 'Sudadera', marcaRopa: 'All in Motion',
  };
  const disparar = runInNewContext(`${camara.slice(camara.indexOf('async function disparar()'), camara.indexOf('/* ---------- subida:'))}; disparar`, contexto);
  await disparar();
  assert.deepEqual(llamadas, ['falta precio']);
  contexto.precioRopa = 10000;
  await disparar();
  assert.deepEqual(llamadas.slice(1), ['foto', 'guardar', 'subir']);
  assert.equal(guardadas[0].precio_ropa, 10000);
  assert.equal(guardadas[0].talla, 'M');
  assert.equal(guardadas[0].cantidad, 2);
  assert.equal(guardadas[0].prenda, 'Sudadera');
  assert.equal(guardadas[0].marca, 'All in Motion');
});

test('una foto sin red o con sesión vencida conserva su precio local y lo reenvía al volver la conexión', async () => {
  const registro = { id: crypto.randomUUID(), foto: new Blob(['foto']), estado_fisico: 'nuevo', talla: 'M', cantidad: 1, precio_ropa: 5000 };
  const cola = new Map([[registro.id, registro]]), sesion = new Map([[registro.id, { ...registro, subida: false }]]);
  let sinRed = true, sesionVencida = false, precioEnviado: unknown;
  const procesar = runInNewContext(`${camara.slice(camara.indexOf('async function procesarCola()'), camara.indexOf('function actualizarContador()'))}; procesarCola`, {
    subiendo: false, idSubiendo: null, subidas: 0, idActual: null, sesion, FormData, preciosRopa: [5000],
    pendientes: async () => [...cola.values()], leer: async (id: string) => cola.get(id), borrar: async (id: string) => cola.delete(id),
    fetch: async (_ruta: string, opciones: any) => {
      if (sinRed) throw new Error('sin red');
      if (sesionVencida) return { ok: false, status: 403 };
      precioEnviado = opciones.body.get('precio_ropa');
      return { ok: true, status: 201, json: async () => ({ stock: 1, talla: 'M', precio: 5000 }) };
    }, repintarMiniatura() {}, actualizarContador() {}, abrirRevision() {}, setTimeout() {},
    piezasTotales: 1,
    document: { getElementById: () => ({ textContent: '' }) },
  });
  await procesar();
  assert.equal(cola.size, 1);
  assert.equal(cola.get(registro.id)!.precio_ropa, 5000);
  sinRed = false;
  sesionVencida = true;
  await procesar();
  assert.equal(cola.size, 1);
  sesionVencida = false;
  await procesar();
  assert.equal(precioEnviado, '5000');
  assert.equal(cola.size, 0);
});

test('automática imprime lo nuevo una sola vez, con código estable y una copia por existencia', async () => {
  const t = tienda();
  try {
    const vieja = agregar(t, ANTES), nueva = agregar(t, DESPUES, 'listo', 120);
    const p = await pagina(t);
    await p.iniciarAutomatica();
    await Promise.all([p.imprimirNuevas(), p.imprimirNuevas()]);
    assert.deepEqual(p.estado.enviadas, [{ id: nueva, copias: 120 }]);
    assert.equal(t.db.prepare('select stock from productos where id=?').get(nueva)!.stock, 120);
    assert.equal(t.db.prepare('select codigo from productos where id=?').get(vieja)!.codigo, null);
    const codigo = t.db.prepare('select codigo from productos where id=?').get(nueva)!.codigo;
    assert.match(String(codigo), /^ED-\d+$/);
    assert.equal(p.almacen.has('etiqueta-automatica-dudosa'), false);
    const recarga = await pagina(t, 'sandbox', p.almacen);
    await recarga.iniciarAutomatica();
    assert.deepEqual(recarga.estado.enviadas, []);
    assert.equal(t.db.prepare('select codigo from productos where id=?').get(nueva)!.codigo, codigo);
  } finally { t.db.close(); }
});

test('corregir un precio reimprime una vez con el mismo código; solo el grado de MG reimprime; capturas eliminadas no imprimen', async () => {
  const t = tienda();
  try {
    t.env.AMBIENTE = 'sandbox';
    const id = crypto.randomUUID();
    await capturarRopa(t, id, '15000');
    t.db.prepare('update productos set por_revisar=0 where id=?').run(id);   // ya confirmada en su tarjeta (#573)
    const p = await pagina(t);
    await p.iniciarAutomatica();
    const codigo = t.db.prepare('select codigo from productos where id=?').get(id)!.codigo;
    assert.equal(p.estado.enviadas.length, 1);
    assert.equal((await t.pedir(`/api/borradores/${id}/revision`, { prenda: 'Sudadera', marca: 'All in Motion' }, 'PATCH')).status, 200);
    assert.deepEqual({ ...t.db.prepare('select nombre, marca from productos where id=?').get(id)! }, { nombre: 'Sudadera All in Motion', marca: 'All in Motion' });
    assert.equal((await t.pedir(`/api/borradores/${id}/revision`, { prenda: 'Abrigo' }, 'PATCH')).status, 400);
    await t.pedir(`/api/borradores/${id}/revision`, { precio: 8000, estado_fisico: 'danado' }, 'PATCH');
    await p.imprimirNuevas(); await p.imprimirNuevas();
    assert.equal(p.estado.enviadas.length, 2);
    assert.equal(JSON.parse(p.almacen.get('etiqueta-impresas')!)[id].precio, 8000);
    assert.equal(t.db.prepare('select codigo from productos where id=?').get(id)!.codigo, codigo);
    // Ropa no lleva grado: B a A no vuelve a imprimir ni altera la marca guardada.
    await t.pedir(`/api/borradores/${id}/revision`, { estado_fisico: 'nuevo' }, 'PATCH');
    await p.imprimirNuevas(); await p.imprimirNuevas(); assert.equal(p.estado.enviadas.length, 2);
    assert.equal(JSON.parse(p.almacen.get('etiqueta-impresas')!)[id].estado_fisico, 'danado');
    // MG escaneada sí conserva la reimpresión por grado y el mismo código.
    t.db.prepare("update productos set categoria='hogar',upc='012345678905' where id=?").run(id);
    await p.imprimirNuevas(); await p.imprimirNuevas(); assert.equal(p.estado.enviadas.length, 3);
    assert.equal(JSON.parse(p.almacen.get('etiqueta-impresas')!)[id].estado_fisico, 'nuevo');
    assert.equal(t.db.prepare('select codigo from productos where id=?').get(id)!.codigo, codigo);
    await t.pedir(`/api/borradores/${id}/revision`, {}, 'DELETE');
    await p.imprimirNuevas(); assert.equal(p.estado.enviadas.length, 3);
    const otra = crypto.randomUUID();
    await capturarRopa(t, otra, '5000');
    t.db.prepare('update productos set por_revisar=0 where id=?').run(otra);
    p.estado.antesDePreparar = async () => { await t.pedir(`/api/borradores/${otra}/revision`, {}, 'DELETE'); };
    await p.imprimirNuevas(); assert.equal(p.estado.enviadas.length, 3);
  } finally { t.db.close(); }
});

test('espera el nombre y precio en orden; sin precio, con error o stock cero no manda etiqueta', async () => {
  const t = tienda();
  try {
    const primera = agregar(t, DESPUES, 'pendiente'), segunda = agregar(t);
    const p = await pagina(t);
    await p.iniciarAutomatica();
    assert.deepEqual(p.estado.enviadas, []);
    t.db.prepare("update productos set estado_analisis=?, precio=0, actualizado_en=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?").run('listo', primera);
    await p.imprimirNuevas();
    assert.deepEqual(p.estado.enviadas, []);
    t.db.prepare("update productos set estado_analisis=?, actualizado_en=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?").run('error', primera);
    await p.imprimirNuevas();
    assert.match(p.$('resumen').textContent, /revisión/);
    t.db.prepare("update productos set estado_analisis=?, precio=7900, actualizado_en=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?").run('listo', primera);
    await p.imprimirNuevas();
    assert.deepEqual(p.estado.enviadas.map((p: any) => p.id), [primera, segunda]);
    agregar(t, DESPUES, 'listo', 0);
    await p.imprimirNuevas();
    assert.equal(p.estado.enviadas.length, 2);
  } finally { t.db.close(); }
});

test('la automática solo imprime ropa: mercancía general sin precio o nombre no detiene la cola (#335)', async () => {
  const t = tienda();
  try {
    const sinPrecio = agregar(t, DESPUES), sinNombre = agregar(t, DESPUES), error = agregar(t, DESPUES, 'error'), conPrecio = agregar(t, DESPUES);
    t.db.prepare("update productos set categoria='hogar', precio=0 where id=?").run(sinPrecio);
    t.db.prepare("update productos set categoria='hogar', nombre='' where id=?").run(sinNombre);
    t.db.prepare("update productos set categoria='hogar' where id in (?, ?)").run(error, conPrecio);
    const ropa = agregar(t, '2026-10-11T17:00:00.000Z');
    const p = await pagina(t);
    await p.iniciarAutomatica();
    // Ni siquiera la general lista con precio sale sola: se imprime a mano.
    assert.deepEqual(p.estado.enviadas, [{ id: ropa, copias: 1 }]);
    assert.equal(t.db.prepare('select codigo from productos where id=?').get(conPrecio)!.codigo, null);
    assert.equal(p.activa(), true);
  } finally { t.db.close(); }
});

test('lo escaneado sale en cuanto se guarda, sin detener lo demás; se corrige o cancela solo mientras se identifica (#375, #377, #381)', async () => {
  const t = tienda();
  try {
    const ahora = new Date().toISOString();
    const sinFoto = agregar(t, ahora, 'error'), escaneada = agregar(t, ahora, 'listo', 2), ropa = agregar(t, ahora);
    t.db.prepare("update productos set nombre='', precio=0, upc='7501055320639', capturado_por=? where id=?").run(DUENO, sinFoto);
    t.db.prepare("update productos set categoria='hogar', nombre='Estuche Yoobi', upc='0191907910414', capturado_por=? where id=?")
      .run(DUENO, escaneada);
    const p = await pagina(t);
    await p.iniciarAutomatica();
    // La escaneada lista sale de inmediato con su cantidad; la que espera foto no detiene la ropa de atrás.
    assert.deepEqual(p.estado.enviadas, [{ id: escaneada, copias: 2 }, { id: ropa, copias: 1 }]);
    assert.equal(p.activa(), true);
    // Ya con etiqueta no se corrige ni se cancela desde el escáner.
    assert.equal((await t.pedir(`/api/borradores/${escaneada}/existencia`, { stock: 3 }, 'PATCH')).status, 404);
    assert.equal((await t.pedir(`/api/borradores/${escaneada}/existencia`, { stock: 0 }, 'PATCH')).status, 404);
    // La que aún espera foto sí: cambia su cantidad y en 0 sale de la cola.
    assert.equal((await t.pedir(`/api/borradores/${sinFoto}/existencia`, { stock: 3 }, 'PATCH')).status, 200);
    assert.equal((await t.pedir(`/api/borradores/${sinFoto}/existencia`, { stock: 0 }, 'PATCH')).cuerpo.descartado, true);
    assert.deepEqual({ ...t.db.prepare('select stock, estado_analisis from productos where id=?').get(sinFoto)! }, { stock: 0, estado_analisis: 'descartado' });
    // La foto sin UPC conserva sus 24 horas.
    t.db.prepare("update productos set capturado_por=? where id=?").run(DUENO, ropa);
    assert.equal((await t.pedir(`/api/borradores/${ropa}/existencia`, { stock: 2, esperado: 1 }, 'PATCH')).status, 200);   // listo: con la existencia vista (#468)
  } finally { t.db.close(); }
});

test('alta solo con foto desde el escáner: se guarda sin código y se imprime sola como lo escaneado (#379)', async (prueba) => {
  prueba.mock.method(globalThis, 'fetch', async () => { throw new Error('sin red en pruebas'); });
  const t = tienda();
  try {
    const id = crypto.randomUUID(), cuerpo = new FormData();
    cuerpo.set('id', id); cuerpo.set('upc', ''); cuerpo.set('cantidad', '2'); cuerpo.set('estado_fisico', 'nuevo');
    cuerpo.set('foto', new File([new Uint8Array([255, 216, 255])], 'foto.jpg', { type: 'image/jpeg' }));
    const r = await worker.fetch!(new Request('https://caja.prueba/api/borradores', { method: 'POST', body: cuerpo }) as never, t.env, t.ctx as never);
    assert.equal(r.status, 201);
    await t.esperar();   // el análisis falla sin llave; que termine antes de cerrar la base
    assert.equal(t.db.prepare('select upc from productos where id=?').get(id)!.upc, '');
    const malo = new FormData();
    for (const [k, v] of cuerpo) malo.set(k, v);
    malo.set('id', crypto.randomUUID()); malo.set('upc', 'abc');
    assert.equal((await worker.fetch!(new Request('https://caja.prueba/api/borradores', { method: 'POST', body: malo }) as never, t.env, { waitUntil() {} } as never)).status, 400);
    // Ya analizada sale sola; una foto general de /captura (upc nulo) no.
    const vieja = new Date(Date.now() - 60_000).toISOString();
    t.db.prepare("update productos set nombre='Lámpara de mesa', categoria='hogar', precio=19900, estado_analisis='listo', creado_en=? where id=?").run(vieja, id);
    const general = agregar(t, vieja);
    t.db.prepare("update productos set categoria='hogar' where id=?").run(general);
    const p = await pagina(t);
    await p.iniciarAutomatica();
    assert.deepEqual(p.estado.enviadas, [], '#573: lista pero sin confirmar en la tarjeta de revisión, no sale');
    assert.match(p.$('resumen').textContent, /Por revisar en la tarjeta/);
    t.db.prepare('update productos set por_revisar=0 where id=?').run(id);
    await p.imprimirNuevas();
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 2 }]);
  } finally { t.db.close(); }
});

test('si una prenda espera su precio, el aviso dice cuál es y a qué hora se capturó', async () => {
  const t = tienda();
  try {
    const pieza = agregar(t, DESPUES, 'pendiente');
    t.db.prepare("update productos set nombre='Chamarra azul', precio=0 where id=?").run(pieza);
    const p = await pagina(t);
    await p.iniciarAutomatica();
    const hora = new Date(DESPUES).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
    assert.equal(p.$('resumen').textContent, `Esperando precio de: Chamarra azul (capturada ${hora}).`);
    t.db.prepare("update productos set nombre='', estado_analisis='error', actualizado_en=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?").run(pieza);
    await p.imprimirNuevas();
    assert.ok(p.$('resumen').textContent.includes(`revisión: pieza sin nombre (capturada ${hora})`));
    assert.deepEqual(p.estado.enviadas, []);
  } finally { t.db.close(); }
});

test('#779: una pieza que espera detiene solo a su capturista; la cola de los demás sigue y el aviso dice de quién es', async () => {
  const t = tienda();
  try {
    const sinPrecio = agregar(t, '2026-10-11T16:00:00.000Z', 'pendiente'), deAna = agregar(t, '2026-10-11T16:01:00.000Z'), deBeto = agregar(t, '2026-10-11T16:02:00.000Z');
    t.db.prepare("update productos set nombre='Chamarra azul', precio=0, capturado_por='ana@prueba.mx' where id=?").run(sinPrecio);
    t.db.prepare("update productos set capturado_por='ana@prueba.mx' where id=?").run(deAna);
    t.db.prepare("update productos set capturado_por='beto@prueba.mx' where id=?").run(deBeto);
    const p = await pagina(t);
    await p.iniciarAutomatica();
    assert.deepEqual(p.estado.enviadas.map((e: any) => e.id), [deBeto], 'lo de Beto sale; lo de Ana (detrás de su pieza sin precio) espera');
    t.db.prepare("update productos set estado_analisis='listo', precio=7900, actualizado_en=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?").run(sinPrecio);
    await p.imprimirNuevas();
    assert.deepEqual(p.estado.enviadas.map((e: any) => e.id), [deBeto, sinPrecio, deAna], 'al llegar el precio, lo de Ana sale en el orden de su mesa');
  } finally { t.db.close(); }
});

test('#779: el aviso de espera nombra al capturista', async () => {
  const t = tienda();
  try {
    const pieza = agregar(t, DESPUES, 'pendiente');
    t.db.prepare("update productos set nombre='Chamarra azul', precio=0, capturado_por='ana@prueba.mx' where id=?").run(pieza);
    const p = await pagina(t);
    await p.iniciarAutomatica();
    assert.match(p.$('resumen').textContent, /^Esperando precio de: Chamarra azul \(capturada .*\)\. Es de ana;/);
  } finally { t.db.close(); }
});

test('fallo de BLE pausa y una recarga no reenvía una pieza incierta', async () => {
  const t = tienda();
  try {
    const id = agregar(t);
    const p = await pagina(t);
    p.estado.falloBle = true;
    await p.iniciarAutomatica();
    assert.equal(p.activa(), false);
    assert.equal(p.almacen.get('etiqueta-automatica-dudosa'), id);
    assert.equal(p.almacen.has('etiqueta-impresas'), false);
    const recarga = await pagina(t, 'sandbox', p.almacen);
    await recarga.iniciarAutomatica();
    assert.deepEqual(recarga.estado.enviadas, []);
    assert.match(recarga.$('resumen').textContent, /incierto/);
    await recarga.imprimir([id]);
    assert.equal(p.almacen.has('etiqueta-automatica-dudosa'), false);
    await recarga.iniciarAutomatica();
    assert.equal(recarga.estado.enviadas.length, 1);
  } finally { t.db.close(); }
});

test('la automática no se pausa si la única pieza se descartó entre listar y preparar, pero a mano esa pieza sigue sin salir (#468)', async () => {
  const t = tienda();
  try {
    const id = agregar(t);
    const p = await pagina(t);
    p.estado.antesDePreparar = async () => { t.db.prepare("update productos set estado_analisis='descartado' where id=?").run(id); };
    await p.iniciarAutomatica();
    assert.deepEqual(p.estado.enviadas, []);
    assert.equal(p.activa(), true, 'sin falla de impresión no hay motivo para pausar');
    // A mano no cambia: nada salió, y quien llama no debe anunciar «Etiqueta enviada».
    assert.equal(await p.imprimir([id]), false);
    // Una falla real de la impresora sí pausa.
    p.estado.antesDePreparar = null;
    const otra = agregar(t);
    p.estado.falloBle = true;
    await p.imprimirNuevas();
    assert.deepEqual(p.estado.enviadas, [{ id: otra, copias: 1 }]);
    assert.equal(p.activa(), false);
  } finally { t.db.close(); }
});

test('sin red pausa sin perder la sesión; al retomar imprime la pendiente', async () => {
  const t = tienda();
  try {
    const p = await pagina(t);
    await p.iniciarAutomatica();
    const id = agregar(t);
    p.estado.falloRed = true;
    await p.imprimirNuevas();
    assert.equal(p.activa(), false);
    assert.deepEqual(p.estado.enviadas, []);
    p.estado.falloRed = false;
    await p.iniciarAutomatica();
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 1 }]);
  } finally { t.db.close(); }
});

test('producción ofrece automática sin imprimir inventario anterior; desconexión no abre un selector desde el timer', async () => {
  const t = tienda(), sandbox = tienda();
  try {
    agregar(t, ANTES);
    const prod = await pagina(t, 'produccion');
    await prod.iniciarAutomatica();
    assert.equal(prod.$('automatica').hidden, false);
    assert.equal(prod.activa(), true);
    assert.equal(prod.estado.permiso, 0);
    assert.deepEqual(prod.estado.enviadas, []);
    const nueva = agregar(t);
    await prod.imprimirNuevas();
    assert.deepEqual(prod.estado.enviadas, [{ id: nueva, copias: 1 }]);
    const p = await pagina(sandbox);
    await p.iniciarAutomatica();
    agregar(sandbox);
    p.estado.conectada = false;
    await p.imprimirNuevas();
    assert.equal(p.activa(), false);
    assert.equal(p.estado.permiso, 0);
    assert.deepEqual(p.estado.enviadas, []);
  } finally { t.db.close(); sandbox.db.close(); }
});

test('Detener durante la preparación evita el envío y una marca fallida conserva la recuperación', async () => {
  const t = tienda();
  try {
    const id = agregar(t);
    const p = await pagina(t);
    p.estado.antesDePreparar = async () => p.$('detener').eventos.get('click')();
    await p.iniciarAutomatica();
    assert.deepEqual(p.estado.enviadas, []);
    assert.equal(p.activa(), false);
    p.estado.antesDePreparar = null;
    p.estado.falloMarca = true;
    await p.iniciarAutomatica();
    assert.equal(p.almacen.get('etiqueta-automatica-dudosa'), id);
    assert.equal(p.activa(), false);
  } finally { t.db.close(); }
});

test('cambios trae solo lo modificado de la sesión, incluidas las descartadas (cuota de D1, 15/10)', async () => {
  const t = tienda();
  try {
    const vieja = agregar(t), cambiada = agregar(t), quitada = agregar(t);
    t.db.prepare("update productos set actualizado_en='2026-10-11T16:00:00.000Z' where id in (?, ?, ?)").run(vieja, cambiada, quitada);
    t.db.prepare("update productos set precio=9900, actualizado_en='2026-10-11T17:00:00.000Z' where id=?").run(cambiada);
    t.db.prepare("update productos set estado_analisis='descartado', actualizado_en='2026-10-11T17:00:00.000Z' where id=?").run(quitada);
    const r = await t.pedir(`/api/borradores?desde=${DESDE}&cambios=2026-10-11T16:30:00.000Z`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.cuerpo.map((p: any) => [p.id, p.estado_analisis]).sort(), [[cambiada, 'listo'], [quitada, 'descartado']].sort());
    assert.equal((await t.pedir(`/api/borradores?desde=${DESDE}&cambios=ayer`)).status, 400);
    // Sin `cambios`, la lista de siempre: sin descartadas.
    assert.equal((await t.pedir(`/api/borradores?desde=${DESDE}`)).cuerpo.some((p: any) => p.id === quitada), false);
  } finally { t.db.close(); }
});

test('#779: con 2 o más capturistas la lista ofrece un filtro; solo lo elegido se pinta y llega a la vista, «Todos» deja todo', async () => {
  const t = tienda();
  try {
    const deAna = agregar(t), deBeto = agregar(t), otraAna = agregar(t);
    t.db.prepare("update productos set nombre='Pieza de Ana', capturado_por='ana@prueba.mx' where id in (?, ?)").run(deAna, otraAna);
    t.db.prepare("update productos set nombre='Pieza de Beto', capturado_por='beto@prueba.mx' where id=?").run(deBeto);
    const p = await pagina(t, 'sandbox', new Map(), 'caja.prueba');
    await p.cargar();
    const chips = () => p.$('capturistas');
    assert.equal(chips().hidden, false);
    assert.match(chips().innerHTML, /Todos.*ana.*beto/s);
    assert.match(p.$('lista').innerHTML, /Pieza de Ana.*Pieza de Beto|Pieza de Beto.*Pieza de Ana/s);
    const elegir = (clave: string | null) => chips().eventos.get('click')({ target: { closest: () => ({ dataset: { capturista: clave ?? '', todos: String(clave === null) } }) } });
    await elegir('beto@prueba.mx');
    assert.doesNotMatch(p.$('lista').innerHTML, /Pieza de Ana/);
    assert.match(p.$('lista').innerHTML, /Pieza de Beto/);
    assert.match(p.$('resumen').textContent, /^1 piezas por etiquetar/);
    await elegir(null);
    assert.match(p.$('lista').innerHTML, /Pieza de Ana/);
    // Con un solo capturista no hay filtro.
    t.db.prepare("update productos set capturado_por='ana@prueba.mx' where id=?").run(deBeto);
    await p.cargar();
    assert.equal(chips().hidden, true);
  } finally { t.db.close(); }
});

test('#779: en /inventario la vista recibe solo lo del capturista elegido', async () => {
  const t = tienda();
  try {
    const deAna = agregar(t), deBeto = agregar(t);
    t.db.prepare("update productos set capturado_por='ana@prueba.mx' where id=?").run(deAna);
    t.db.prepare("update productos set capturado_por='beto@prueba.mx' where id=?").run(deBeto);
    const vistos: string[][] = [];
    const vista = { pintar: ({ visibles }: { visibles: { id: string }[] }) => vistos.push(Array.from(visibles, (p) => p.id)), controles() {} };
    const p = await pagina(t, 'sandbox', new Map(), 'caja.prueba', vista);
    await p.cargar();
    assert.deepEqual(vistos.at(-1)!.sort(), [deAna, deBeto].sort());
    await p.$('capturistas').eventos.get('click')({ target: { closest: () => ({ dataset: { capturista: 'ana@prueba.mx', todos: 'false' } }) } });
    assert.deepEqual(vistos.at(-1), [deAna]);
  } finally { t.db.close(); }
});

test('#493: en /inventario la lista de Imprimir baja solo lo pendiente; «Mostrar impresas» y /etiquetas bajan la completa', async () => {
  const t = tienda();
  try {
    const nueva = agregar(t, DESPUES, 'listo', 2), impresa = agregar(t, DESPUES, 'listo', 1);
    const pintadas: string[][] = [];
    const vista = { pintar: ({ piezas }: { piezas: { id: string }[] }) => pintadas.push(piezas.map((p) => p.id)), controles() {} };
    const p = await pagina(t, 'sandbox', new Map(), 'caja.prueba', vista);
    p.estado.exigirDudosa = false;
    assert.equal(await p.imprimir([impresa], new Map([[impresa, 1]])), true);
    p.estado.rutas.length = 0;
    await p.cargar();
    assert.deepEqual(p.estado.rutas, ['/api/etiquetas/pendientes']);
    assert.equal(pintadas.at(-1)!.includes(impresa), false);
    assert.equal(pintadas.at(-1)!.includes(nueva), true);
    await p.$('ver-impresas').eventos.get('click')();
    assert.deepEqual(p.estado.rutas.at(-1), '/api/borradores?estado=listo');
    assert.equal(pintadas.at(-1)!.includes(impresa), true);
    // La pantalla /etiquetas (sin vista) sigue pidiendo la lista completa.
    const vieja = await pagina(t);
    vieja.estado.rutas.length = 0;
    await vieja.cargar();
    assert.deepEqual(vieja.estado.rutas, ['/api/borradores?estado=listo']);
  } finally { t.db.close(); }
});

/* ---------- la PC y el celular se reparten las etiquetas (#440) ---------- */

const CELULAR_HOST = 'captura.prueba';
const espera = (ms = 20) => new Promise((r) => setTimeout(r, ms));
/** Dos dispositivos con su propio almacenamiento: la PC y el celular del capturista (mismo usuario de prueba). */
async function dosDispositivos(t: ReturnType<typeof tienda>) {
  const pc = await pagina(t), celular = await pagina(t, 'produccion', new Map(), CELULAR_HOST);
  pc.estado.exigirDudosa = celular.estado.exigirDudosa = false;   // a mano no hay sesión automática
  return { pc, celular };
}

test('PC y celular nunca sacan la misma etiqueta: el segundo la omite, también si piden a la vez', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const uno = agregar(t, DESPUES, 'listo', 2);
    assert.equal(await celular.imprimir([uno], new Map([[uno, 2]])), true);
    assert.deepEqual(celular.estado.enviadas, [{ id: uno, copias: 2 }]);
    assert.equal(await pc.imprimir([uno], new Map([[uno, 2]])), true);
    assert.deepEqual(pc.estado.enviadas, []);   // ya la sacó el celular
    assert.match(pc.$('resumen').textContent, /0 piezas enviadas; 1 ya las había enviado otro dispositivo/);
    // La PC adoptó la marca: la pieza sale de su lista y ya no es candidata.
    assert.equal(pc.marcas()[uno].base, true);
    assert.equal(t.db.prepare('select etiqueta_origen o from etiquetas_enviadas where producto_id=?').get(uno)!.o, 'celular');
    for (let i = 0; i < 10; i++) {
      const id = agregar(t, DESPUES, 'listo', 1);
      await Promise.all([pc.imprimir([id]), celular.imprimir([id])]);
      assert.equal(pc.estado.enviadas.filter((e) => e.id === id).length + celular.estado.enviadas.filter((e) => e.id === id).length, 1, `ronda ${i}`);
    }
  } finally { t.db.close(); }
});

test('si la etiqueta no salió («No salió») se libera el reclamo y la PC o el celular pueden sacarla', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 1);
    celular.estado.falloBle = true;
    assert.equal(await celular.imprimir([id]), false);
    assert.deepEqual(celular.estado.liberadas.map((l) => [...l]), [[id]]);
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas').get()!.n, 0);
    assert.equal(celular.marcas()[id], undefined);
    assert.equal(await pc.imprimir([id]), true);
    assert.deepEqual(pc.estado.enviadas, [{ id, copias: 1 }]);
    // Si además la base no responde al liberar, el aviso lo dice en vez de callar.
    const otra = agregar(t, DESPUES, 'listo', 1);
    celular.estado.antesDeReclamar = () => { celular.estado.falloRed = true; };
    celular.estado.sinRedParaReclamar = true;
    assert.equal(await celular.imprimir([otra]), false);   // la impresora sigue fallando; sin base no hay nada que liberar
    celular.estado.antesDeReclamar = null; celular.estado.falloRed = false; celular.estado.sinRedParaReclamar = false;
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(otra)!.n, 0);
  } finally { t.db.close(); }
});

test('una reimpresión explícita sí sale y actualiza el reclamo; la marca vigente de esta pantalla también la fuerza', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 3);
    await pc.imprimir([id]);
    assert.equal(pc.estado.enviadas.length, 1);
    // Reimprimir (Buscar, ficha): el celular no tiene marca, pero lo pide a conciencia.
    await espera(5);
    assert.equal(await celular.imprimir([id], new Map([[id, 1]]), false, { reimprimir: true }), true);
    assert.deepEqual(celular.estado.enviadas, [{ id, copias: 1 }]);
    assert.equal(celular.estado.reclamos.at(-1)!.reimprimir, true);
    assert.equal(t.db.prepare('select etiqueta_origen o from etiquetas_enviadas where producto_id=?').get(id)!.o, 'celular');
    // La PC tiene su marca vigente: elegir esa fila en la lista es reimprimirla a propósito; un envío programático no.
    await pc.imprimir([id], new Map([[id, 1]]));
    assert.equal(pc.estado.enviadas.length, 1);
    await pc.imprimir([id], new Map([[id, 1]]), false, { deLista: true });
    assert.equal(pc.estado.enviadas.length, 2);
    assert.equal(pc.estado.reclamos.at(-1)!.reimprimir, true);
    // Una pantalla sin marca y sin pedirlo no repite lo ya enviado.
    const tercera = await pagina(t, 'produccion', new Map(), CELULAR_HOST);
    tercera.estado.exigirDudosa = false;
    await tercera.imprimir([id]);
    assert.deepEqual(tercera.estado.enviadas, []);
  } finally { t.db.close(); }
});

test('+1 a una pieza ya reclamada imprime 1 etiqueta de la unidad nueva; sin pedirlo, no se repite', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 4);
    await pc.imprimir([id], new Map([[id, 4]]));
    t.db.prepare('update productos set stock = 5 where id = ?').run(id);   // el +1 que hizo el servidor
    assert.equal(await celular.imprimir([id], new Map([[id, 1]]), false, { reimprimir: true }), true);
    assert.deepEqual(celular.estado.enviadas, [{ id, copias: 1 }]);
    // Reescanear la misma pieza sin sumar nada (mismo papel) no vuelve a sacar la etiqueta.
    const otro = await pagina(t, 'produccion', new Map(), CELULAR_HOST);
    otro.estado.exigirDudosa = false;
    await otro.imprimir([id], new Map([[id, 1]]));
    assert.deepEqual(otro.estado.enviadas, []);
  } finally { t.db.close(); }
});

test('una pieza que cambió de precio se reimprime una sola vez entre PC y celular, sin forzar', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 1);
    await pc.imprimir([id]); await celular.cargar();
    t.db.prepare('update productos set precio = 9900 where id = ?').run(id);
    await Promise.all([pc.imprimir([id]), celular.imprimir([id])]);
    assert.equal(pc.estado.enviadas.length + celular.estado.enviadas.length, 2);   // la original y UNA con el precio nuevo
    assert.equal(t.db.prepare('select etiqueta_precio p from etiquetas_enviadas where producto_id=?').get(id)!.p, 9900);
  } finally { t.db.close(); }
});

test('la carga adopta y suelta lo de otros, y sube las marcas de antes del registro', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 1);
    assert.equal(await celular.imprimir([id]), true);
    assert.equal(celular.marcas()[id].base, true);
    // La PC la suelta («No salió»): al cargar, el celular olvida su marca de la base.
    await espera(5);
    t.db.prepare('delete from etiquetas_enviadas where producto_id=?').run(id);
    await celular.cargar();
    assert.equal(celular.marcas()[id], undefined);
    // Una marca de antes del registro (sin base) se sube sola; no se suelta por no estar en la base.
    const vieja = agregar(t, DESPUES, 'listo', 1);
    await pc.imprimir([vieja]);
    t.db.prepare('delete from etiquetas_enviadas where producto_id=?').run(vieja);
    const marcas = JSON.parse(pc.almacen.get('etiqueta-impresas')!);
    delete marcas[vieja].base;
    pc.almacen.set('etiqueta-impresas', JSON.stringify(marcas));
    await pc.cargar(); await espera();
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(vieja)!.n, 1);
    assert.equal(pc.marcas()[vieja].base, true);
  } finally { t.db.close(); }
});

test('si la pieza cambió justo antes de preparar se imprime lo de ahora, con el precio nuevo registrado', async () => {
  const t = tienda();
  try {
    const { pc } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 1);
    pc.estado.antesDeReclamar = () => { t.db.prepare('update productos set precio = 9900 where id = ?').run(id); };
    assert.equal(await pc.imprimir([id]), true);
    assert.deepEqual(pc.estado.enviadas, [{ id, copias: 1 }]);
    assert.equal(t.db.prepare('select etiqueta_precio p from etiquetas_enviadas where producto_id=?').get(id)!.p, 9900);
  } finally { t.db.close(); }
});

test('«No salió desde aquí» no suelta lo que otro dispositivo sacó (marca adoptada), ni la base ni la marca (#464)', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const propia = agregar(t, DESPUES, 'listo', 1), ajena = agregar(t, DESPUES, 'listo', 1);
    await celular.imprimir([propia]); await espera(5);
    await pc.imprimir([ajena]);
    await celular.cargar();   // el celular adopta la de la PC, con una hora posterior a la suya
    assert.equal(celular.marcas()[ajena].propia, false);
    assert.equal(await celular.noSalio(ajena), true);
    assert.ok(celular.marcas()[ajena], 'la marca adoptada se queda');
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(ajena)!.n, 1, 'el reclamo de la PC se queda');
    assert.deepEqual(celular.estado.liberadas, []);
    // Lo suyo sí se suelta, y solo lo suyo: la adoptada posterior sigue puesta.
    assert.equal(await celular.noSalio(propia), true);
    assert.equal(celular.marcas()[propia], undefined);
    assert.ok(celular.marcas()[ajena]);
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas').get()!.n, 1);
    assert.deepEqual(celular.estado.liberadas.map((l) => [...l]), [[propia]]);
  } finally { t.db.close(); }
});

test('«No salió desde aquí» no borra el reclamo que otro dispositivo hizo después del suyo (#464)', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 2);
    await celular.imprimir([id]); await espera(5);
    await pc.imprimir([id], new Map(), false, { reimprimir: true });   // la PC reimprime: el reclamo vigente es el suyo
    const reclamoPc = t.db.prepare('select etiqueta_en e, etiqueta_origen o from etiquetas_enviadas where producto_id=?').get(id)!;
    assert.equal(reclamoPc.o, 'pc');
    assert.equal(await celular.noSalio(id), true);
    assert.equal(celular.marcas()[id], undefined, 'aquí sí regresa a la lista');
    assert.equal(t.db.prepare('select etiqueta_en e from etiquetas_enviadas where producto_id=?').get(id)!.e, reclamoPc.e, 'el reclamo de la PC sigue');
  } finally { t.db.close(); }
});

test('una pieza vendida no estorba: sale de la lista y el lote sigue sin ella (#464)', async () => {
  const t = tienda();
  try {
    const { celular } = await dosDispositivos(t);
    const vendida = agregar(t, DESPUES, 'listo', 0), buena = agregar(t, DESPUES, 'listo', 2);
    await celular.cargar();
    const lista = celular.$('lista').innerHTML;
    assert.ok(lista.includes(buena)); assert.ok(!lista.includes(vendida), 'lo vendido no se lista');
    // Aun si llega al lote (lista vieja), se salta y se cuenta; no aborta.
    assert.equal(await celular.imprimir([vendida, buena], new Map([[buena, 2]])), true);
    assert.deepEqual(celular.estado.enviadas, [{ id: buena, copias: 2 }]);
    assert.equal(celular.estado.reclamos.length, 1, 'una sola llamada');
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas').get()!.n, 1, 'la base solo reclama la buena');
    assert.match(celular.$('resumen').textContent, /1 pieza ya no se puede imprimir \(vendidas o cambiaron\)/);
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(vendida)!.n, 0);
  } finally { t.db.close(); }
});

test('una reimpresión forzada que falla conserva el registro de las etiquetas ya pegadas (#464)', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 3);
    await pc.imprimir([id], new Map([[id, 2]]));
    t.db.prepare('update productos set stock = 4 where id = ?').run(id);   // el +1
    celular.estado.falloBle = true;
    assert.equal(await celular.imprimir([id], new Map([[id, 1]]), false, { reimprimir: true }), false);
    assert.deepEqual(celular.estado.liberadas, [], 'no se suelta');
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(id)!.n, 1);
    assert.match(celular.$('resumen').textContent, /siguen registradas/);
    // Sin forzar, un fallo sí libera, pero solo el reclamo propio (con su hora).
    const nueva = agregar(t, DESPUES, 'listo', 1);
    assert.equal(await celular.imprimir([nueva]), false);
    const hora = (celular.estado.liberadasEn.at(-1) as Record<string, string>)[nueva];
    assert.match(hora, /^\d{4}-\d\d-\d\dT/);
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(nueva)!.n, 0);
  } finally { t.db.close(); }
});

test('un tiempo agotado o una red caída al preparar y reclamar no imprime nada ni deja reclamos (#464, #492)', async () => {
  const t = tienda();
  try {
    const { celular } = await dosDispositivos(t);
    const [a, b] = [1, 2].map(() => agregar(t, DESPUES, 'listo', 1));
    celular.estado.tiempoAgotado = true;
    assert.equal(await celular.imprimir([a, b]), false);
    assert.deepEqual(celular.estado.enviadas, []);
    assert.match(celular.$('resumen').textContent, /Se detuvo.*no respondió a tiempo/);
    celular.estado.tiempoAgotado = false;
    celular.estado.sinRedParaReclamar = true;
    assert.equal(await celular.imprimir([a]), false);   // preparar necesita la base: ni una pieza suelta sale a ciegas
    assert.deepEqual(celular.estado.enviadas, []);
    celular.estado.sinRedParaReclamar = false;
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas').get()!.n, 0);
    assert.equal(await celular.imprimir([a, b]), true);
  } finally { t.db.close(); }
});

test('un envío parcial conserva el reclamo y continúa lo que falta como reimpresión, sin llamarlo de otro dispositivo (#464)', async () => {
  const t = tienda();
  try {
    const { celular } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 3);
    celular.estado.falloBle = true;
    assert.equal(await celular.imprimir([id], new Map([[id, 3]])), false);   // salió 1 de 3
    assert.deepEqual(celular.estado.liberadas, [], 'con etiquetas ya pegadas no se suelta: otra pantalla podría reclamar antes de continuar');
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(id)!.n, 1);
    celular.estado.falloBle = false;
    assert.equal(await celular.imprimir([id], new Map([[id, 2]])), true);   // «Reconectar y seguir (2)»
    assert.deepEqual(celular.estado.enviadas, [{ id, copias: 3 }, { id, copias: 2 }]);
    assert.equal(celular.estado.reclamos.at(-1)!.reimprimir, true);
    assert.doesNotMatch(celular.$('resumen').textContent, /otro dispositivo/);
    assert.ok(celular.marcas()[id], 'al terminar queda marcada');
  } finally { t.db.close(); }
});

test('«No salió desde aquí» sí suelta lo marcado con «Marcar como impresas»: la marca lleva la hora de su reclamo (#464)', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 1);
    await celular.cargar();
    celular.$('lista').querySelectorAll = () => [{ value: id }];
    await celular.$('marcar').eventos.get('click')();
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(id)!.n, 1);
    assert.equal(celular.marcas()[id].propia, true);
    assert.match(celular.marcas()[id].en, /^\d{4}-\d\d-\d\dT/, 'guarda la hora del reclamo');
    assert.equal(await celular.noSalio(id), true);
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(id)!.n, 0, 'la base la soltó');
    assert.equal(celular.marcas()[id], undefined);
    assert.equal(await pc.imprimir([id]), true);   // otra pantalla ya puede sacarla
  } finally { t.db.close(); }
});

test('un lote de 100 se prepara y reclama en UNA llamada, sin reclamos por pieza (#492)', async () => {
  const t = tienda();
  try {
    const { celular } = await dosDispositivos(t);
    const ids = Array.from({ length: 100 }, () => agregar(t, DESPUES, 'listo', 1));
    assert.equal(await celular.imprimir(ids), true);
    assert.equal(celular.estado.enviadas.length, 100);
    assert.deepEqual(celular.estado.reclamos.map((r) => [r.ids.length, r.preparar]), [[100, true]]);
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas').get()!.n, 100);
  } finally { t.db.close(); }
});

test('dos dispositivos que lanzan el mismo lote a la vez: cada etiqueta sale una sola vez (#492)', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const ids = Array.from({ length: 30 }, () => agregar(t, DESPUES, 'listo', 1));
    await Promise.all([pc.imprimir(ids), celular.imprimir(ids)]);
    const salidas = [...pc.estado.enviadas, ...celular.estado.enviadas].map((e) => e.id).sort();
    assert.deepEqual(salidas, [...ids].sort());
  } finally { t.db.close(); }
});

test('si el lote se corta, lo reclamado que no salió se libera y otro dispositivo lo imprime; «No salió» sigue igual (#492)', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const [a, b, c] = [1, 2, 3].map(() => agregar(t, DESPUES, 'listo', 1));
    celular.estado.falloBle = true;
    assert.equal(await celular.imprimir([a, b, c]), false);
    assert.deepEqual(celular.estado.enviadas, [{ id: a, copias: 1 }], 'se detiene en la primera');
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas').get()!.n, 0, 'ni la que falló ni las que esperaban quedan reclamadas');
    assert.deepEqual(Object.keys(celular.marcas()), []);
    assert.equal(celular.almacen.has('etiqueta-reclamadas-sin-enviar'), false);
    assert.equal(await pc.imprimir([a, b, c]), true);
    assert.deepEqual(pc.estado.enviadas.map((e) => e.id), [a, b, c]);
    // Detener antes de la primera: todo lo reclamado vuelve.
    const [d, e] = [1, 2].map(() => agregar(t, DESPUES, 'listo', 1));
    celular.estado.falloBle = false;
    celular.estado.antesDePreparar = async () => { celular.$('detener').eventos.get('click')(); };
    assert.equal(await celular.imprimir([d, e]), false);
    celular.estado.antesDePreparar = null;
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id in (?, ?)').get(d, e)!.n, 0);
  } finally { t.db.close(); }
});

test('si la página se cerró a media tanda, al abrir se sueltan las reclamadas que nunca salieron (#492)', async () => {
  const t = tienda();
  try {
    const { pc, celular } = await dosDispositivos(t);
    const [a, b] = [1, 2].map(() => agregar(t, DESPUES, 'listo', 1));
    await celular.reclamarComoOtraPagina([a, b]);   // lo que quedó reclamado cuando se cerró
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas').get()!.n, 2);
    const reabierta = await pagina(t, 'produccion', celular.almacen, CELULAR_HOST);
    reabierta.estado.exigirDudosa = false;
    assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas').get()!.n, 0);
    assert.equal(reabierta.almacen.has('etiqueta-reclamadas-sin-enviar'), false);
    assert.equal(await pc.imprimir([a, b]), true);
  } finally { t.db.close(); }
});

test('D1 (#464): la corrección de captura NO escribe existencia absoluta en una pieza lista con UPC; el ajuste auditado detecta la venta o el apartado intermedio', async () => {
  const t = tienda();
  try {
    const ahora = new Date().toISOString();
    const id = agregar(t, ahora, 'listo', 3);
    t.db.prepare("update productos set categoria='hogar', nombre='Estuche', upc='0191907910414', foto_key='fotos/x.jpg', capturado_por=?, codigo='ED-000777' where id=?").run(DUENO, id);
    // 10:00 capturada y etiquetada con 3; 13:00 un apartado de WhatsApp la deja en 2.
    t.db.prepare('update productos set stock = 2 where id = ?').run(id);
    // La vía de captura (pre-PR, sin cambios) sigue rechazando una pieza lista con UPC: nunca pisa el 2 con un 4.
    const captura = await t.pedir(`/api/borradores/${id}/existencia`, { stock: 4 }, 'PATCH');
    assert.equal(captura.status, 404);
    assert.match(captura.cuerpo.error, /ajuste auditado en Buscar/);
    assert.equal(t.db.prepare('select stock from productos where id=?').get(id)!.stock, 2);
    // 15:00 el capturista corrige "3 → 4" con lo que veía (esperado 3): 409, y la existencia sigue en 2.
    const folio = crypto.randomUUID();
    const viejo = await t.pedir(`/api/piezas/${id}/existencia`, { id: folio, fijar_a: 4, esperado: 3, motivo: 'correccion' });
    assert.equal(viejo.status, 409);
    assert.equal(t.db.prepare('select stock from productos where id=?').get(id)!.stock, 2);
    assert.equal(t.db.prepare('select count(*) n from conteo_ajustes where producto_id=?').get(id)!.n, 0);
    // Con la existencia vigente sí se ajusta, y deja renglón de auditoría.
    const bueno = await t.pedir(`/api/piezas/${id}/existencia`, { id: crypto.randomUUID(), fijar_a: 4, esperado: 2, motivo: 'correccion' });
    assert.equal(bueno.status, 200);
    assert.deepEqual({ ...t.db.prepare('select motivo, antes, despues from conteo_ajustes where producto_id=?').get(id)! }, { motivo: 'correccion', antes: 2, despues: 4 });
  } finally { t.db.close(); }
});

test('D1 (#468): la corrección de captura de una foto lista sin UPC es condicional a la existencia vista y deja auditoría; la vencida no pisa la venta', async () => {
  const t = tienda();
  try {
    const id = agregar(t, new Date().toISOString(), 'listo', 3);
    t.db.prepare("update productos set capturado_por=?, codigo='ED-000779' where id=?").run(DUENO, id);
    const stock = () => t.db.prepare('select stock from productos where id=?').get(id)!.stock;
    const rastros = () => t.db.prepare('select count(*) n from conteo_ajustes where producto_id=?').get(id)!.n;
    const corregir = (cuerpo: object) => t.pedir(`/api/borradores/${id}/existencia`, cuerpo, 'PATCH');
    // Sin la existencia vista no hay escritura a ciegas.
    const sin = await corregir({ stock: 4 });
    assert.equal(sin.status, 409); assert.equal(sin.cuerpo.stock, 3); assert.equal(stock(), 3); assert.equal(rastros(), 0);
    // 13:00 un apartado la deja en 2; la corrección "3 → 4" con lo que veía no la pisa.
    t.db.prepare('update productos set stock = 2 where id = ?').run(id);
    const vieja = await corregir({ stock: 4, esperado: 3 });
    assert.equal(vieja.status, 409); assert.equal(vieja.cuerpo.stock, 2); assert.equal(stock(), 2); assert.equal(rastros(), 0);
    // Con la existencia vigente sí se escribe, con su renglón de auditoría.
    assert.equal((await corregir({ stock: 4, esperado: 2 })).status, 200);
    assert.equal(stock(), 4);
    assert.deepEqual({ ...t.db.prepare('select motivo, antes, despues, ajustado_por from conteo_ajustes where producto_id=?').get(id)! }, { motivo: 'correccion', antes: 2, despues: 4, ajustado_por: DUENO });
    // Repetir la misma petición ya no coincide con la existencia: 409, sin segundo rastro.
    assert.equal((await corregir({ stock: 4, esperado: 2 })).status, 409);
    assert.equal(rastros(), 1);
    // Sigue siendo solo de quien la capturó.
    t.db.prepare("update productos set capturado_por='otro@x.com' where id=?").run(id);
    assert.equal((await corregir({ stock: 1, esperado: 4 })).status, 404);
    assert.equal(stock(), 4);
  } finally { t.db.close(); }
});

test('D1 (#464): dos correcciones simultáneas con la misma existencia vista: solo una gana', async () => {
  const t = tienda();
  try {
    const id = agregar(t, new Date().toISOString(), 'listo', 3);
    t.db.prepare("update productos set categoria='hogar', upc='0191907910414', foto_key='fotos/x.jpg', capturado_por=?, codigo='ED-000778' where id=?").run(DUENO, id);
    const intento = (n: number) => t.pedir(`/api/piezas/${id}/existencia`, { id: crypto.randomUUID(), fijar_a: n, esperado: 3, motivo: 'correccion' });
    const [a, b] = await Promise.all([intento(4), intento(5)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    assert.equal(t.db.prepare('select count(*) n from conteo_ajustes where producto_id=?').get(id)!.n, 1);
  } finally { t.db.close(); }
});

test('D2 (#464): FEP sigue el análisis de su captura por la revisión propia (el estado por UPC es solo de la tienda)', async () => {
  const t = tienda();
  try {
    const id = agregar(t, new Date().toISOString(), 'pendiente', 1);
    t.db.prepare("update productos set propietario='fep', upc='0191907910414', capturado_por=? where id=?").run(DUENO, id);
    t.db.prepare("insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en) values ('fep@prueba.mx', 'FEP', 'finanzas', 1, '', '')").run();
    const dueno = await t.pedir(`/api/borradores/upc/${id}`, undefined, 'GET');
    assert.equal(dueno.status, 404, 'gerencia de la tienda no ve piezas de FEP');
    t.env.DEV_USUARIO = 'fep@prueba.mx';
    t.db.prepare('update productos set capturado_por=? where id=?').run('fep@prueba.mx', id);
    // El estado por UPC es solo de la tienda (FEP no tiene manifiesto): el seguimiento usa la revisión de su propia captura.
    assert.equal((await t.pedir(`/api/borradores/upc/${id}`, undefined, 'GET')).status, 403);
    const fep = await t.pedir(`/api/borradores/${id}/revision`, undefined, 'GET');
    assert.equal(fep.status, 200);
    assert.equal(fep.cuerpo.estado_analisis, 'pendiente');
  } finally { t.db.close(); }
});

test('D3 (#464): si todo se rechazó (vendida o cambió) imprimir no dice que salió; con una buena sí', async () => {
  const t = tienda();
  try {
    const { celular } = await dosDispositivos(t);
    const vendida = agregar(t, DESPUES, 'listo', 0), buena = agregar(t, DESPUES, 'listo', 1);
    assert.equal(await celular.imprimir([vendida]), false);
    assert.deepEqual(celular.estado.enviadas, []);
    assert.match(celular.$('resumen').textContent, /ya no se puede imprimir \(vendidas o cambiaron\)/);
    assert.equal(await celular.imprimir([vendida, buena]), true);
  } finally { t.db.close(); }
});

test('Imprimir en el celular no pide /api/foto de las piezas sin foto (#464)', async () => {
  const t = tienda();
  try {
    const { celular } = await dosDispositivos(t);
    const con = agregar(t, DESPUES, 'listo', 1), sin = agregar(t, DESPUES, 'listo', 1);
    t.db.prepare("update productos set foto_key='fotos/a.jpg' where id=?").run(con);
    await celular.cargar();
    const lista = celular.$('lista').innerHTML;
    assert.ok(lista.includes(`/api/foto/${con}`));
    assert.ok(lista.includes(`value="${sin}"`) && !lista.includes(`/api/foto/${sin}`), 'sin foto no hay petición');
    const vista = readFileSync('public/inventario-imprimir.js', 'utf8');
    assert.match(vista, /if\(p\.foto_key\)imagen\.src=`\/api\/foto\/\$\{p\.id\}`;else imagen\.hidden=true/);
  } finally { t.db.close(); }
});

test('#713: reimprimir una pieza vendida no sale y el aviso dice por qué, sin anunciar un envío', async () => {
  const t = tienda();
  try {
    const { pc } = await dosDispositivos(t);
    const id = agregar(t, DESPUES, 'listo', 0);   // vendida: sin existencia, no hay etiqueta que sacar
    assert.equal(await pc.imprimir([id], new Map([[id, 1]]), false, { reimprimir: true }), false);
    assert.deepEqual(pc.estado.enviadas, []);
    assert.match(pc.$('resumen').textContent, /^No se imprimió: la pieza ya no se puede imprimir/);
    assert.doesNotMatch(pc.$('resumen').textContent, /enviad/i);
  } finally { t.db.close(); }
});

test('#781: «Este aparato no imprime» — ningún camino de impresión aparta ni marca etiquetas, y el aviso lo dice', async () => {
  const t = tienda();
  try {
    const interruptor = () => new Map([['etiqueta-no-imprime', '1']]);
    const celular = await pagina(t, 'produccion', interruptor(), CELULAR_HOST), pc = await pagina(t);
    celular.estado.exigirDudosa = pc.estado.exigirDudosa = false;
    // El celular sigue «conectado» a la AE240 que recuerda (BLE que escribe sin sacar papel): justo el caso de la prueba del 13/11.
    assert.equal(celular.estado.conectada, true);
    const id = agregar(t, DESPUES, 'listo', 2), otra = agregar(t, DESPUES, 'listo', 1);
    const sinApartar = () => assert.equal(t.db.prepare('select count(*) n from etiquetas_enviadas').get()!.n, 0);
    // Manual (lista Imprimir, Reimprimir de Buscar/ficha, +N, correccion, precio: todos entran por imprimir()), con y sin reimprimir.
    for (const opciones of [{}, { deLista: true }]) {
      assert.equal(await celular.imprimir([id, otra], new Map([[id, 2]]), false, opciones), false);
      assert.match(celular.$('resumen').textContent, /no imprime.*PC/);
      assert.doesNotMatch(celular.$('resumen').textContent, /enviad/i);
    }
    assert.deepEqual(celular.estado.reclamos, [], 'ni preparar ni reclamar en la base');
    assert.deepEqual(celular.estado.enviadas, []);
    assert.equal(celular.estado.permiso, 0);
    assert.equal(celular.estado.rutas.some((r: string) => r.startsWith('/api/etiquetas')), false);
    // Reimprimir explícito (#787): no reclama ni toca Bluetooth; solo deja una deuda para la PC (aquí, de piezas nunca impresas: no hay deuda).
    assert.equal(await celular.imprimir([id, otra], new Map([[id, 2]]), false, { reimprimir: true }), true);
    assert.deepEqual(celular.estado.reclamos, []);
    assert.deepEqual(celular.estado.rutas.filter((r: string) => r.startsWith('/api/etiquetas')), ['/api/etiquetas/deudas']);
    sinApartar();
    assert.deepEqual(celular.marcas(), {}, 'tampoco marca nada como impreso en el navegador');
    // La automatica tampoco arranca en un aparato que no imprime.
    await celular.iniciarAutomatica();
    assert.equal(celular.activa(), false);
    assert.equal(celular.estado.permiso, 0);
    sinApartar();
    // La PC (sin interruptor) saca las dos: no las dio por impresas nadie.
    assert.equal(await pc.imprimir([id, otra], new Map([[id, 2]])), true);
    assert.deepEqual(pc.estado.enviadas, [{ id, copias: 2 }, { id: otra, copias: 1 }]);
    assert.equal(t.db.prepare("select count(*) n from etiquetas_enviadas where etiqueta_origen='pc'").get()!.n, 2);
    // Apagado el interruptor, el celular vuelve a imprimir como siempre.
    const nueva = agregar(t, DESPUES, 'listo', 1), normal = await pagina(t, 'produccion', new Map(), CELULAR_HOST);
    normal.estado.exigirDudosa = false;
    assert.equal(await normal.imprimir([nueva], new Map()), true);
    assert.equal(t.db.prepare("select etiqueta_origen o from etiquetas_enviadas where producto_id=?").get(nueva)!.o, 'celular');
  } finally { t.db.close(); }
});

test('#784: la automática encendida se reanuda sola al recargar, con la misma sesión y sin abrir el selector Bluetooth', async () => {
  const t = tienda();
  try {
    const p = await pagina(t);
    await p.iniciarAutomatica();
    assert.equal(p.almacen.get('etiqueta-automatica-encendida'), '1');
    const id = agregar(t);   // llegó mientras la PC estaba recargando
    const recarga = await pagina(t, 'sandbox', p.almacen, 'caja.prueba', null, { conectada: false });
    await recarga.reanudacion;
    assert.equal(recarga.activa(), true);
    assert.equal(recarga.estado.reconexiones, 1);
    assert.equal(recarga.estado.permiso, 0, 'sin clic no hay conectarEtiquetera');
    assert.equal(recarga.almacen.get('etiqueta-automatica-desde'), DESDE);
    assert.deepEqual(recarga.estado.enviadas, [{ id, copias: 1 }]);
    assert.equal(recarga.$('automatica').textContent, 'Pausar impresión automática');
  } finally { t.db.close(); }
});

test('#784: pausar a mano (botón, Detener o pausa de /inventario) olvida la automática: la recarga no la reanuda', async () => {
  const t = tienda();
  try {
    for (const pausar of [(p: any) => p.iniciarAutomatica(), (p: any) => p.$('detener').eventos.get('click')(), (p: any) => p.pausarAutomatica()]) {
      const p = await pagina(t);
      await p.iniciarAutomatica();
      await pausar(p);
      assert.equal(p.activa(), false);
      assert.equal(p.almacen.has('etiqueta-automatica-encendida'), false);
      const recarga = await pagina(t, 'sandbox', p.almacen, 'caja.prueba', null, { conectada: false });
      await recarga.reanudacion;
      assert.equal(recarga.activa(), false);
      assert.equal(recarga.estado.reconexiones, 0);
      assert.doesNotMatch(recarga.$('automatica').textContent, /estaba encendida/);
    }
    // Una falla de la impresora no la olvida: la recarga lo vuelve a intentar.
    const falla = await pagina(t);
    await falla.iniciarAutomatica();
    agregar(t);
    falla.estado.falloBle = true;
    await falla.imprimirNuevas();
    assert.equal(falla.activa(), false);
    assert.equal(falla.almacen.get('etiqueta-automatica-encendida'), '1');
  } finally { t.db.close(); }
});

test('#784: con un envío incierto la recarga no reanuda y el botón lo dice; «Nueva sesión» lo olvida', async () => {
  const t = tienda();
  try {
    const id = agregar(t);
    const almacen = new Map([['etiqueta-automatica-encendida', '1'], ['etiqueta-automatica-desde', DESDE], ['etiqueta-automatica-dudosa', id]]);
    const recarga = await pagina(t, 'sandbox', almacen, 'caja.prueba', null, { conectada: false });
    await recarga.reanudacion;
    assert.equal(recarga.activa(), false);
    assert.deepEqual(recarga.estado.enviadas, []);
    assert.match(recarga.$('resumen').textContent, /incierto/);
    assert.match(recarga.$('automatica').textContent, /estaba encendida.*incierto/);
    recarga.$('nueva-sesion').eventos.get('click')();
    assert.equal(almacen.has('etiqueta-automatica-encendida'), false);
    assert.equal(recarga.$('automatica').textContent, 'Retomar / iniciar impresión automática');
  } finally { t.db.close(); }
});

test('#784: si la recarga no puede reconectar la impresora avisa, y un toque la reconecta y reanuda', async () => {
  const t = tienda();
  try {
    const id = agregar(t);
    const almacen = new Map([['etiqueta-automatica-encendida', '1'], ['etiqueta-automatica-desde', DESDE]]);
    const avisos: any[] = [];
    const vista = { controles: (c: any) => avisos.push(c.avisoAutomatica) };
    const recarga = await pagina(t, 'sandbox', almacen, 'caja.prueba', vista, { conectada: false, reconectable: false });
    await recarga.reanudacion;
    const AVISO = 'La automática estaba encendida: toca para reconectar la impresora';
    assert.equal(recarga.activa(), false);
    assert.equal(recarga.estado.permiso, 0, 'sin clic no se abre el selector');
    assert.deepEqual(recarga.estado.enviadas, []);
    assert.equal(recarga.$('automatica').textContent, AVISO);
    assert.equal(recarga.$('resumen').textContent, AVISO);
    assert.equal(avisos.at(-1), AVISO, 'la vista de /inventario recibe el aviso');
    assert.equal(almacen.get('etiqueta-automatica-encendida'), '1', 'sigue encendida hasta que alguien la apague');
    // El toque es un clic real: conecta (aquí sí hay permiso) y sigue con la misma sesión.
    await recarga.$('automatica').eventos.get('click')();
    assert.equal(recarga.estado.permiso, 1);
    assert.equal(recarga.activa(), true);
    assert.deepEqual(recarga.estado.enviadas, [{ id, copias: 1 }]);
    assert.equal(recarga.$('automatica').textContent, 'Pausar impresión automática');
    assert.equal(avisos.at(-1), '');
  } finally { t.db.close(); }
});

test('#784: «Este aparato no imprime» olvida la automática y la recarga no la reanuda ni avisa de reconectar', async () => {
  const t = tienda();
  try {
    const p = await pagina(t);
    await p.iniciarAutomatica();
    assert.equal(p.almacen.get('etiqueta-automatica-encendida'), '1');
    p.almacen.set('etiqueta-no-imprime', '1');   // el interruptor (#781) enciende y /inventario pausa el motor
    p.pausarAutomatica();
    assert.equal(p.almacen.has('etiqueta-automatica-encendida'), false);
    // Aunque la bandera hubiera quedado de antes, la recarga la borra sin tocar Bluetooth.
    p.almacen.set('etiqueta-automatica-encendida', '1');
    const recarga = await pagina(t, 'sandbox', p.almacen, 'caja.prueba', null, { conectada: false });
    await recarga.reanudacion;
    assert.equal(recarga.activa(), false);
    assert.equal(recarga.almacen.has('etiqueta-automatica-encendida'), false);
    assert.equal(recarga.estado.reconexiones, 0);
    assert.doesNotMatch(recarga.$('automatica').textContent, /estaba encendida/);
  } finally { t.db.close(); }
});

// ---------- #783: las etiquetas de un «+N» capturado en otro aparato ----------

const UPC_SUMA = '0012345678905', ANTES_DE_SUMAR = '2026-10-11T14:30:00.000Z';

/** Una pieza lista y con su etiqueta ya enviada (antes de la suma), de las que el escáner reconoce por UPC; con `stock` en existencia. */
function sembrarSumable(t: ReturnType<typeof tienda>, stock = 3) {
  t.db.prepare(`insert or ignore into manifiesto (upc, descripcion, precio_usd, tcin, nombre, actualizado_en) values ('12345678905', 'Termo', 10, '', 'Termo', '')`).run();
  Object.assign(t.env, { BUSQUEDAS: { send: async () => {} }, AMBIENTE: 'sandbox' });
  const id = crypto.randomUUID();
  t.db.prepare(`insert into productos (id, codigo, upc, nombre, categoria, estado_analisis, estado_fisico, destino, precio, stock, semana_ingreso, creado_en, actualizado_en)
    values (?, 'ED-000777', ?, 'Termo', 'ropa', 'listo', 'nuevo', 'etiqueta', 7900, ?, '2026-S41', ?, ?)`).run(id, UPC_SUMA, stock, ANTES, ANTES);
  t.db.prepare(`insert into etiquetas_enviadas values (?, ?, 7900, 0, 'Termo', '', 'pc')`).run(id, ANTES_DE_SUMAR);
  return id;
}
/** El «+N» de la captura (escanear lo que ya existe): el celular sin impresora no hace más que sumar. */
const sumarPorUpc = (t: ReturnType<typeof tienda>, n: number, folio = crypto.randomUUID()) =>
  t.pedir('/api/borradores/upc', { id: folio, upc: UPC_SUMA, stock: n, estado_fisico: 'nuevo' }).then((r) => ({ ...r, folio }));
const deudas = (t: ReturnType<typeof tienda>) => t.db.prepare('select id, producto_id, copias, reclamada_en from etiquetas_deuda order by creado_en, rowid').all() as any[];

test('#783: un +N sumado desde un aparato sin impresora sale solo en la automática de la PC, una vez, con N copias', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t, 3);
    const suma = await sumarPorUpc(t, 2);
    assert.equal(suma.status, 201);
    assert.equal(t.db.prepare('select stock from productos where id=?').get(id)!.stock, 5);
    assert.deepEqual(deudas(t).map((d) => [d.id, d.producto_id, d.copias, d.reclamada_en]), [[suma.folio, id, 2, '']], 'una deuda por suma, con el folio del ajuste');
    const pc = await pagina(t);
    await pc.iniciarAutomatica();
    assert.deepEqual(pc.estado.enviadas, [{ id, copias: 2 }], 'las N de la suma, no las 5 de la existencia');
    assert.notEqual(deudas(t)[0].reclamada_en, '');
    await pc.imprimirNuevas(); await pc.imprimirNuevas();
    assert.equal(pc.estado.enviadas.length, 1, 'no se repite en las vueltas siguientes');
    // Otra PC abierta (o la misma tras recargar con la sesión guardada) tampoco la repite.
    const otra = await pagina(t);
    await otra.iniciarAutomatica();
    assert.deepEqual(otra.estado.enviadas, []);
    assert.equal(t.db.prepare('select etiqueta_en e from etiquetas_enviadas where producto_id=?').get(id)!.e, ANTES_DE_SUMAR, 'la marca de la etiqueta original no se toca');
  } finally { t.db.close(); }
});

test('#783: dos PC a la vez con la misma deuda: solo una imprime; dos reclamos simultáneos en el servidor: solo uno gana', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t);
    const { folio } = await sumarPorUpc(t, 2);
    const [a, b] = await Promise.all([pagina(t), pagina(t)]);
    await Promise.all([a.iniciarAutomatica(), b.iniciarAutomatica()]);
    assert.deepEqual([...a.estado.enviadas, ...b.estado.enviadas], [{ id, copias: 2 }]);
    // El reclamo en sí: dos peticiones simultáneas al servidor por la misma deuda.
    const otra = (await sumarPorUpc(t, 1)).folio;
    const [r1, r2] = await Promise.all([t.pedir('/api/etiquetas/deudas', { ids: [otra] }), t.pedir('/api/etiquetas/deudas', { ids: [otra] })]);
    assert.equal(r1.cuerpo.reclamadas.length + r2.cuerpo.reclamadas.length, 1, 'solo una gana');
    assert.deepEqual([r1.cuerpo.existen, r2.cuerpo.existen], [[otra], [otra]], 'la que pierde sabe que existe y que la tiene otra pantalla');
    assert.equal((await t.pedir('/api/etiquetas/deudas', { ids: [folio] })).cuerpo.reclamadas.length, 0, 'tampoco la ya impresa');
  } finally { t.db.close(); }
});

test('#783: si el aparato que sumó imprimió las etiquetas en el momento, la PC no las repite; si no salieron, se sueltan y la PC las saca', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t, 3);
    const hechas = await sumarPorUpc(t, 2), falla = await sumarPorUpc(t, 1);
    const fuente = readFileSync('public/inventario-capturar.js', 'utf8');
    const trozo = fuente.slice(fuente.indexOf('async function conDeuda'), fuente.indexOf('async function imprimir(id,n,opciones)'));
    const anterior = globalThis.fetch;
    globalThis.fetch = (async (ruta: string, opciones?: any) => {
      const r = await t.pedir(ruta, opciones?.body ? JSON.parse(opciones.body) : undefined, opciones?.method);
      return { ok: r.status < 300, status: r.status, json: async () => r.cuerpo };
    }) as never;
    try {
      let salidas = 0;
      const celular: any = runInNewContext(`${trozo};conDeuda`, { reclamarDeudas, soltarDeudas });
      // El celular con impresora: reclama antes de imprimir, imprime, y la deuda queda saldada.
      assert.equal(await celular(hechas.folio, async () => { salidas++; assert.notEqual(deudas(t).find((d) => d.id === hechas.folio)!.reclamada_en, ''); return true; }), true);
      assert.equal(salidas, 1);
      // La que no salió se suelta, para que la PC la saque.
      assert.equal(await celular(falla.folio, async () => { salidas++; return false; }), false);
      assert.equal(deudas(t).find((d) => d.id === falla.folio)!.reclamada_en, '');
      // Si otra pantalla ya la tiene, no imprime: no repite lo de la PC.
      assert.equal((await t.pedir('/api/etiquetas/deudas', { ids: [falla.folio] })).cuerpo.reclamadas.length, 1);
      assert.equal(await celular(falla.folio, async () => { salidas++; return true; }), true);
      assert.equal(salidas, 2, 'no volvió a imprimir');
      // Sin folio, o con un folio que no existe en la base, imprime como siempre.
      assert.equal(await celular(undefined, async () => { salidas++; return true; }), true);
      assert.equal(await celular(crypto.randomUUID(), async () => { salidas++; return true; }), true);
      assert.equal(salidas, 4);
    } finally { globalThis.fetch = anterior; }
    // La PC solo saca lo que nadie tiene: la del celular que imprimió y la reclamada arriba no se repiten.
    t.db.prepare("update etiquetas_deuda set reclamada_en='' where id=?").run(falla.folio);
    const pc = await pagina(t);
    await pc.iniciarAutomatica();
    assert.deepEqual(pc.estado.enviadas, [{ id, copias: 1 }]);
  } finally { t.db.close(); }
});

test('#783: reintentar la misma suma (UPC o ajuste «Sumar») no duplica la deuda ni las etiquetas', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t, 3);
    const a = await sumarPorUpc(t, 2);
    assert.equal((await sumarPorUpc(t, 2, a.folio)).cuerpo.stock, 5, 'el reintento no suma otra vez');
    const folio = crypto.randomUUID();
    for (let i = 0; i < 2; i++) assert.equal((await t.pedir(`/api/piezas/${id}/existencia`, { id: folio, delta: 1, motivo: 'entrada', etiquetas: true })).status, 200);
    assert.deepEqual(deudas(t).map((d) => [d.id, d.copias]), [[a.folio, 2], [folio, 1]]);
    // Un ajuste que no es de captura (sin `etiquetas`, o de otro motivo: conteo, ficha, devolución) no deja deuda.
    assert.equal((await t.pedir(`/api/piezas/${id}/existencia`, { id: crypto.randomUUID(), delta: 1, motivo: 'entrada' })).status, 200);
    assert.equal((await t.pedir(`/api/piezas/${id}/existencia`, { id: crypto.randomUUID(), delta: 1, motivo: 'correccion', etiquetas: true })).status, 200);
    assert.equal(deudas(t).length, 2);
    const pc = await pagina(t);
    await pc.iniciarAutomatica(); await pc.imprimirNuevas();
    assert.deepEqual(pc.estado.enviadas.map((e: any) => e.copias).sort(), [1, 2]);
  } finally { t.db.close(); }
});

test('#783: lo vendido o sin existencia no se imprime; el tope es la existencia de ahora', async () => {
  const t = tienda();
  try {
    const vendida = sembrarSumable(t, 1);
    await sumarPorUpc(t, 2);
    t.db.prepare('update productos set stock=0 where id=?').run(vendida);
    const pc = await pagina(t);
    await pc.iniciarAutomatica();
    assert.deepEqual(pc.estado.enviadas, [], 'sin existencia no hay nada que etiquetar');
    t.db.prepare('update productos set stock=1 where id=?').run(vendida);
    await pc.imprimirNuevas();
    assert.deepEqual(pc.estado.enviadas, [{ id: vendida, copias: 1 }], 'debía 2 pero solo queda 1');
  } finally { t.db.close(); }
  // Dejó de estar de etiqueta: tampoco sale.
  const u = tienda();
  try {
    const id = sembrarSumable(u, 3);
    await sumarPorUpc(u, 2);
    u.db.prepare("update productos set destino='caja' where id=?").run(id);
    const p2 = await pagina(u); await p2.iniciarAutomatica();
    assert.deepEqual(p2.estado.enviadas, []);
  } finally { u.db.close(); }
});

test('#783: si la etiqueta original aún no sale, el +N va con ella y no queda una deuda aparte; una suma de antes de la sesión no se imprime', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t, 3);
    t.db.prepare('delete from etiquetas_enviadas where producto_id=?').run(id);   // la etiqueta normal sacará toda la existencia, con el +N
    await sumarPorUpc(t, 2);
    const pc = await pagina(t);
    await pc.iniciarAutomatica();
    assert.deepEqual(pc.estado.enviadas, []);
    assert.deepEqual((await t.pedir(`/api/etiquetas/deudas?desde=${DESDE}`)).cuerpo, []);
    // Con la etiqueta original ya enviada antes de la suma, la deuda se ofrece, pero solo a las sesiones que empezaron antes de ella.
    t.db.prepare(`insert into etiquetas_enviadas values (?, ?, 7900, 0, 'Termo', '', 'pc')`).run(id, ANTES_DE_SUMAR);
    assert.equal((await t.pedir(`/api/etiquetas/deudas?desde=${DESDE}`)).cuerpo.length, 1);
    assert.deepEqual((await t.pedir('/api/etiquetas/deudas?desde=2999-01-01T00:00:00.000Z')).cuerpo, []);
    assert.equal((await t.pedir('/api/etiquetas/deudas?desde=ayer')).status, 400);
  } finally { t.db.close(); }
});

test('#783: la automática no se frena por una deuda; una impresión que falla suelta la deuda para que otra pantalla la saque', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t, 3);
    await sumarPorUpc(t, 2);
    // Una pieza nueva de la sesión sale en la misma vuelta, antes que la deuda.
    const nueva = agregar(t, DESPUES, 'listo', 1);
    const pc = await pagina(t);
    await pc.iniciarAutomatica();
    assert.deepEqual(pc.estado.enviadas, [{ id: nueva, copias: 1 }, { id, copias: 2 }]);
    // Si falla el envío (BLE) sin salir nada: se suelta (reclamada_en vacío), la automática se pausa, y otra pantalla la imprime.
    const falla = await sumarPorUpc(t, 1);
    const mala = await pagina(t);
    mala.estado.falloBle = true;
    await mala.iniciarAutomatica();
    assert.equal(mala.activa(), false, 'se pausa como cuando falla la cola');
    assert.equal(deudas(t).find((d) => d.id === falla.folio)!.reclamada_en, '', 'quedó suelta');
    const buena = await pagina(t);
    await buena.iniciarAutomatica();
    assert.deepEqual(buena.estado.enviadas, [{ id, copias: 1 }]);
    // Una falla al CONSULTAR las deudas (p. ej. sin migración) no pausa ni frena la cola normal.
    const sinDeudas = await pagina(t);
    t.db.exec('alter table etiquetas_deuda rename to etiquetas_deuda_x');
    const otra = agregar(t, DESPUES, 'listo', 1);
    await sinDeudas.iniciarAutomatica();
    assert.equal(sinDeudas.activa(), true);
    assert.ok(sinDeudas.estado.enviadas.some((e: any) => e.id === otra));
  } finally { t.db.close(); }
});

// ---------- #787: cada botón de impresión de un aparato que no imprime manda sus etiquetas a la PC ----------

const sinImprimir = () => new Map([['etiqueta-no-imprime', '1']]);
const deudasPC = (t: ReturnType<typeof tienda>) => t.db.prepare('select id, producto_id, copias, reimpresion, reclamada_en from etiquetas_deuda order by creado_en, rowid').all() as any[];

test('#787: Reimprimir / Varias copias desde un aparato que no imprime deja una deuda que la PC imprime una vez, topada a la existencia', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t, 5);
    t.db.prepare('update etiquetas_enviadas set etiqueta_en=? where producto_id=?').run('2999-01-01T00:00:00.000Z', id);   // la marca no es anterior a la deuda: una reimpresión pedida no depende de eso
    const celular = await pagina(t, 'produccion', sinImprimir(), CELULAR_HOST);
    celular.estado.exigirDudosa = false;
    assert.equal(await celular.imprimir([id], new Map([[id, 3]]), false, { reimprimir: true }), true);
    assert.equal(celular.avisoPC(), 'Mandadas 3 a la PC');
    assert.deepEqual(celular.estado.enviadas, [], 'el celular no imprime');
    assert.deepEqual(celular.estado.reclamos, [], 'ni reclama');
    assert.deepEqual(deudasPC(t).map((d) => [d.producto_id, d.copias, d.reimpresion, d.reclamada_en]), [[id, 3, 1, '']]);
    // Más de lo que hay: el aviso dice lo que sí saldrá, la PC imprime hasta la existencia de ese momento.
    assert.equal(await celular.imprimir([id], new Map([[id, 10]]), false, { reimprimir: true }), true);
    assert.equal(celular.avisoPC(), 'Mandadas 5 a la PC');
    const pc = await pagina(t);
    await pc.iniciarAutomatica();
    assert.deepEqual(pc.estado.enviadas, [{ id, copias: 3 }, { id, copias: 5 }]);
    await pc.imprimirNuevas(); await pc.imprimirNuevas();
    assert.equal(pc.estado.enviadas.length, 2, 'cada deuda sale una sola vez');
    assert.ok(deudasPC(t).every((d) => d.reclamada_en !== ''));
    // Otra PC no las repite.
    const otra = await pagina(t);
    await otra.iniciarAutomatica();
    assert.deepEqual(otra.estado.enviadas, []);
  } finally { t.db.close(); }
});

test('#787: un reintento (se perdió la respuesta, o el mismo folio) no duplica la deuda ni las etiquetas', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t, 5);
    const celular = await pagina(t, 'produccion', sinImprimir(), CELULAR_HOST);
    celular.estado.perderRespuesta = true;
    assert.equal(await celular.imprimir([id], new Map([[id, 2]]), false, { reimprimir: true }), false, 'sin respuesta no se da por mandada');
    assert.match(celular.avisoPC(), /^No se mandó a la PC/);
    assert.equal(deudasPC(t).length, 1, 'la base sí la recibió');
    assert.equal(await celular.imprimir([id], new Map([[id, 2]]), false, { reimprimir: true }), true);
    assert.equal(celular.avisoPC(), 'Mandadas 2 a la PC');
    assert.equal(deudasPC(t).length, 1, 'el reintento reusa el folio');
    // Ya confirmada, un toque nuevo es OTRA reimpresión pedida a propósito.
    assert.equal(await celular.imprimir([id], new Map([[id, 2]]), false, { reimprimir: true }), true);
    assert.equal(deudasPC(t).length, 2);
    // En el servidor: el mismo folio no crea otra.
    const folio = deudasPC(t)[0].id, cuerpo = { crear: [{ id: folio, producto_id: id, copias: 2 }] };
    assert.equal((await t.pedir('/api/etiquetas/deudas', cuerpo)).cuerpo.resultados[0].estado, 'ya');
    const pc = await pagina(t);
    await pc.iniciarAutomatica();
    assert.deepEqual(pc.estado.enviadas, [{ id, copias: 2 }, { id, copias: 2 }]);
    assert.equal((await t.pedir('/api/etiquetas/deudas', cuerpo)).cuerpo.resultados[0].estado, 'ya', 'ni después de impresa');
    assert.equal(deudasPC(t).length, 2);
  } finally { t.db.close(); }
});

test('#787: una pieza que nunca se ha impreso no deja deuda: la cola normal de la PC la saca completa, una sola vez', async () => {
  const t = tienda();
  try {
    const nueva = agregar(t, DESPUES, 'listo', 2);
    const celular = await pagina(t, 'produccion', sinImprimir(), CELULAR_HOST);
    assert.equal(await celular.imprimir([nueva], new Map([[nueva, 1]]), false, { reimprimir: true }), true);
    assert.match(celular.avisoPC(), /aún sin imprimir.*cola normal/);
    assert.doesNotMatch(celular.avisoPC(), /Mandadas/);
    assert.deepEqual(deudasPC(t), []);
    const pc = await pagina(t);
    await pc.iniciarAutomatica(); await pc.imprimirNuevas();
    assert.deepEqual(pc.estado.enviadas, [{ id: nueva, copias: 2 }]);
    // Ya impresa, una reimpresión sí deja deuda.
    assert.equal(await celular.imprimir([nueva], new Map([[nueva, 1]]), false, { reimprimir: true }), true);
    assert.equal(celular.avisoPC(), 'Mandadas 1 a la PC');
    await pc.imprimirNuevas();
    assert.deepEqual(pc.estado.enviadas, [{ id: nueva, copias: 2 }, { id: nueva, copias: 1 }]);
  } finally { t.db.close(); }
});

test('#787: lo vendido, de otro propietario o fuera de rango no deja deuda; un aparato que sí imprime sigue como siempre', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t, 3);
    const vendida = crypto.randomUUID(), ajena = crypto.randomUUID();
    for (const [otra, propietario, stock] of [[vendida, 'dolaron', 0], [ajena, 'fep', 2]] as const) {
      t.db.prepare(`insert into productos (id, codigo, nombre, categoria, estado_analisis, estado_fisico, destino, precio, stock, semana_ingreso, creado_en, actualizado_en, propietario)
        values (?, ?, 'Termo', 'ropa', 'listo', 'nuevo', 'etiqueta', 7900, ?, '2026-S41', ?, ?, ?)`).run(otra, `ED-${otra.slice(0, 6)}`, stock, ANTES, ANTES, propietario);
      t.db.prepare(`insert into etiquetas_enviadas values (?, ?, 7900, 0, 'Termo', '', 'pc')`).run(otra, ANTES_DE_SUMAR);
    }
    const crear = (d: any) => t.pedir('/api/etiquetas/deudas', { crear: [d] });
    const base = { id: crypto.randomUUID(), producto_id: id, copias: 1 };
    assert.equal((await crear({ ...base, producto_id: vendida })).cuerpo.resultados[0].estado, 'rechazada');
    assert.equal((await crear({ ...base, producto_id: ajena })).cuerpo.resultados[0].estado, 'rechazada');
    for (const malo of [{ copias: 0 }, { copias: 100 }, { copias: 1.5 }, { copias: '2' }, { id: 'x' }, { producto_id: 'x' }]) assert.equal((await crear({ ...base, ...malo })).status, 400);
    for (const mala of [[], 'x', Array.from({ length: 51 }, () => ({ ...base, id: crypto.randomUUID() })), [base, base]]) assert.equal((await t.pedir('/api/etiquetas/deudas', { crear: mala })).status, 400);
    assert.deepEqual(deudasPC(t), []);
    assert.equal((await crear(base)).cuerpo.resultados[0].estado, 'creada');
    // Un aparato que imprime: imprime él mismo, sin deuda.
    const normal = await pagina(t, 'produccion', new Map(), CELULAR_HOST);
    normal.estado.exigirDudosa = false;
    assert.equal(await normal.imprimir([id], new Map([[id, 2]]), false, { reimprimir: true }), true);
    assert.deepEqual(normal.estado.enviadas, [{ id, copias: 2 }]);
    assert.equal(normal.avisoPC(), '');
    assert.equal(deudasPC(t).length, 1, 'solo la de arriba');
  } finally { t.db.close(); }
});

test('#787: la corrección de cantidad en un aparato que no imprime manda las que faltan a la PC, y solo con `aPC`', async () => {
  const t = tienda();
  try {
    const id = sembrarSumable(t, 5);
    const celular = await pagina(t, 'produccion', sinImprimir(), CELULAR_HOST);
    const fuenteCapturar = readFileSync('public/inventario-capturar.js', 'utf8');
    const trozo = fuenteCapturar.slice(fuenteCapturar.indexOf('let impresionPedida=false;'), fuenteCapturar.indexOf('const flujo=crearCaptura'));
    const ctx: any = { problemas: {}, imprimir: (ids: string[], copias: Map<string, number>, opciones: unknown) => celular.imprimir(ids, copias, false, opciones) };
    const imprimirPieza = runInNewContext(`${trozo};imprimir`, { ctx, etiqueteraLista: () => true, noImprime: () => true, Map });
    // Los caminos de siempre (+N, guardar) no mandan nada desde aquí: el +N ya tiene su deuda por folio.
    assert.equal(await imprimirPieza(id, 3, { reimprimir: true }), false);
    assert.deepEqual(deudasPC(t), []);
    assert.equal(await imprimirPieza(id, 3, { reimprimir: true, aPC: true }), true);
    assert.equal(celular.avisoPC(), 'Mandadas 3 a la PC');
    const pc = await pagina(t);
    await pc.iniciarAutomatica();
    assert.deepEqual(pc.estado.enviadas, [{ id, copias: 3 }]);
  } finally { t.db.close(); }
});

/* ---------- #825: cada etiqueta es una unidad contada ---------- */

const stockDe = (t: ReturnType<typeof tienda>, id: string) => t.db.prepare('select stock from productos where id=?').get(id)!.stock as number;
const ajustesDe = (t: ReturnType<typeof tienda>, id: string) =>
  t.db.prepare('select motivo, cantidad, antes, despues, ajustado_por from conteo_ajustes where producto_id=? order by rowid').all(id).map((a) => ({ ...a }));
const enviadasDe = (t: ReturnType<typeof tienda>, id: string) => t.db.prepare('select count(*) n from etiquetas_enviadas where producto_id=?').get(id)!.n as number;
/** Una página con la hoja de «¿Cuántas piezas hay?»: `respuestas` es lo que va tocando la persona; `antes` corre mientras la hoja está abierta. */
async function conPregunta(t: ReturnType<typeof tienda>, respuestas: (string | null)[], host = 'caja.prueba', antes?: (caso: any) => void) {
  const preguntas: any[] = [];
  const vista = { pintar() {}, controles() {}, preguntarExistencia: async (caso: any) => { preguntas.push(caso); antes?.(caso); return respuestas.shift() ?? null; } };
  const p = await pagina(t, host === CELULAR ? 'produccion' : 'sandbox', new Map(), host, vista);
  p.estado.exigirDudosa = false;
  return { p, preguntas };
}

test('#825: 3 etiquetas de una pieza con 1 contada desde la lista pregunta; «Hay 1» saca 1 y no toca la existencia', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 1);
    const { p, preguntas } = await conPregunta(t, ['contadas']);
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { deLista: true }), true);
    assert.equal(preguntas.length, 1);
    assert.equal(preguntas[0].texto, 'Vas a imprimir 3 etiquetas y el sistema tiene 1 pieza de Camisa. ¿Cuántas piezas hay?');
    assert.equal(preguntas[0].sumar, 'Hay 3: sumar 2 a la existencia e imprimir');
    assert.equal(preguntas[0].imprimir, 'Hay 1: imprimir 1');
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 1 }]);
    assert.equal(stockDe(t, id), 1);
    assert.deepEqual(ajustesDe(t, id), []);
  } finally { t.db.close(); }
});

test('#825: «Hay 3» suma 2 por el ajuste auditado (quién y cuándo), imprime 3 y no deja una deuda que las repita', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 1);
    const { p } = await conPregunta(t, ['sumar']);
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { deLista: true }), true);
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 3 }]);
    assert.equal(stockDe(t, id), 3);
    assert.deepEqual(ajustesDe(t, id), [{ motivo: 'entrada', cantidad: 2, antes: 1, despues: 3, ajustado_por: DUENO }]);
    assert.equal(t.db.prepare('select count(*) n from etiquetas_deuda').get()!.n, 0, 'la suma no deja deuda: las 3 salieron aquí, no se repiten en la PC');
    assert.ok(p.marcas()[id], 'queda marcada como impresa');
  } finally { t.db.close(); }
});

test('#825: cerrar la hoja o cancelar no imprime, no suma y suelta lo reclamado', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 1), otra = agregar(t, DESPUES, 'listo', 1);
    const { p } = await conPregunta(t, [null]);
    assert.equal(await p.imprimir([otra, id], new Map([[id, 3]]), false, { deLista: true }), false);
    assert.deepEqual(p.estado.enviadas, [], 'tampoco sale la otra pieza: la pregunta va antes de mandar nada');
    assert.equal(stockDe(t, id), 1);
    assert.deepEqual(ajustesDe(t, id), []);
    assert.equal(enviadasDe(t, id) + enviadasDe(t, otra), 0, 'lo reclamado se soltó');
    assert.match(p.$('resumen').textContent, /^No se imprimió: no se confirmó cuántas piezas hay\. La existencia no cambió\./);
  } finally { t.db.close(); }
});

test('#825: si la existencia cambió mientras la hoja estaba abierta, «Hay N» no suma y no sale nada', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 1);
    const { p } = await conPregunta(t, ['sumar'], 'caja.prueba', () => { t.db.prepare('update productos set stock = 2 where id = ?').run(id); });   // una venta o ajuste ajeno
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { deLista: true }), false);
    assert.deepEqual(p.estado.enviadas, []);
    assert.equal(stockDe(t, id), 2, 'solo cambió lo ajeno');
    assert.deepEqual(ajustesDe(t, id), []);
    assert.equal(enviadasDe(t, id), 0);
    assert.match(p.$('resumen').textContent, /^No se imprimió: no se pudo sumar a la existencia \(La existencia cambió/);
  } finally { t.db.close(); }
});

test('#825: una cuenta sin permiso de editar inventario no puede sumar: el servidor lo rechaza y no sale nada', async () => {
  const t = tienda();
  try {
    t.db.prepare("insert into usuarios (correo, nombre, roles, activo, editar_inventario, creado_en, actualizado_en) values ('capt@prueba.mx', 'Capt', 'capturista', 1, 0, '', '')").run();
    t.env.DEV_USUARIO = 'capt@prueba.mx';
    const id = agregar(t, DESPUES, 'listo', 1);
    const { p } = await conPregunta(t, ['sumar']);
    assert.equal(await p.imprimir([id], new Map([[id, 2]]), false, { deLista: true }), false);
    assert.deepEqual(p.estado.enviadas, []);
    assert.equal(stockDe(t, id), 1);
    assert.match(p.$('resumen').textContent, /no tiene permiso/);
  } finally { t.db.close(); }
});

test('#825: Reimprimir / «Varias copias…» de la ficha (reimprimir) pasa por la misma pregunta; 1 copia de una pieza con existencia no pregunta', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 2);
    const { p, preguntas } = await conPregunta(t, ['contadas']);
    assert.equal(await p.imprimir([id], new Map([[id, 1]]), false, { reimprimir: true }), true);
    assert.equal(preguntas.length, 0, 'una etiqueta dañada de una pieza con existencia es un clic');
    assert.equal(await p.imprimir([id], new Map([[id, 5]]), false, { reimprimir: true }), true);
    assert.equal(preguntas.length, 1);
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 1 }, { id, copias: 2 }]);
    assert.equal(stockDe(t, id), 2);
  } finally { t.db.close(); }
});

test('#825: el celular (host de captura) se comporta igual que la PC: pregunta, suma con rastro y saca las 3', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 1);
    const { p, preguntas } = await conPregunta(t, ['sumar'], CELULAR);
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { reimprimir: true }), true);
    assert.equal(preguntas.length, 1);
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 3 }]);
    assert.deepEqual(ajustesDe(t, id), [{ motivo: 'entrada', cantidad: 2, antes: 1, despues: 3, ajustado_por: DUENO }]);
  } finally { t.db.close(); }
});

test('#825: sin preguntar cuando lo pedido cabe en lo contado (la columna de la lista empieza en la existencia)', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 4);
    const { p, preguntas } = await conPregunta(t, []);
    assert.equal(await p.imprimir([id], new Map([[id, 4]]), false, { deLista: true }), true);
    assert.equal(await p.imprimir([id], new Map(), false, { reimprimir: true }), true);   // sin cantidad: una por pieza en existencia
    assert.equal(preguntas.length, 0);
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 4 }, { id, copias: 4 }]);
  } finally { t.db.close(); }
});

test('#825: reintento tras una impresión parcial — lo que ya salió cuenta contra la existencia', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 3);
    const { p, preguntas } = await conPregunta(t, ['contadas']);
    p.estado.falloBle = true;
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { deLista: true }), false);   // salió 1 de 3
    p.estado.falloBle = false;
    // La pantalla de la PC vuelve a pedir 3 (su casilla empieza en la existencia): ya salió 1.
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { deLista: true }), true);
    assert.equal(preguntas.length, 1, 'no se vuelven a sacar las 3');
    assert.match(preguntas[0].texto, /^Vas a imprimir 3 etiquetas \(ya salieron 1\) y el sistema tiene 3 piezas de Camisa\./);
    assert.equal(preguntas[0].imprimir, 'Hay 3: imprimir 2');
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 3 }, { id, copias: 2 }], 'en total 1 + 2 = 3 etiquetas para 3 piezas');
    assert.equal(stockDe(t, id), 3);
  } finally { t.db.close(); }
});

test('#825: reintento parcial tras «Hay N»: continuar con lo que falta no vuelve a preguntar ni a sumar', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 1);
    const { p, preguntas } = await conPregunta(t, ['sumar']);
    p.estado.falloBle = true;
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { deLista: true }), false);   // «Hay 3»: suma 2, sale 1 de 3
    assert.equal(stockDe(t, id), 3);
    p.estado.falloBle = false;
    assert.equal(await p.imprimir([id], new Map([[id, 2]]), false, { deLista: true }), true);   // «Reconectar y seguir (2)»: 1 + 2 = 3 piezas
    assert.equal(preguntas.length, 1);
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 3 }, { id, copias: 2 }]);
    assert.equal(ajustesDe(t, id).length, 1, 'una sola suma');
  } finally { t.db.close(); }
});

test('#825: si lo ya impreso agota lo contado (una venta bajó la existencia), «Hay M» no saca nada y no se presenta como envío', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 3);
    const { p } = await conPregunta(t, ['contadas']);
    p.estado.falloBle = true; p.estado.cortaEn = 2;
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { deLista: true }), false);   // salieron 2 de 3
    p.estado.falloBle = false;
    t.db.prepare('update productos set stock = 2 where id = ?').run(id);   // se vendió una: las 2 que salieron ya son todas las contadas
    assert.equal(await p.imprimir([id], new Map([[id, 1]]), false, { deLista: true }), false);
    assert.equal(p.estado.enviadas.length, 1, 'no sale ninguna más');
    assert.match(p.$('resumen').textContent, /1 sin etiquetas nuevas: ya salieron todas las piezas contadas/);
  } finally { t.db.close(); }
});

test('#825: una respuesta perdida de la suma no la duplica al reintentar', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 1);
    const { p, preguntas } = await conPregunta(t, ['sumar', 'sumar']);
    p.estado.perderExistencia = true;   // la base suma 2, la respuesta no llega
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { deLista: true }), false);
    assert.deepEqual(p.estado.enviadas, []);
    assert.equal(stockDe(t, id), 3);
    assert.match(p.$('resumen').textContent, /^No se imprimió: no se pudo sumar/);
    // Reintentar: ya hay 3 contadas, no pregunta de nuevo, no vuelve a sumar e imprime.
    assert.equal(await p.imprimir([id], new Map([[id, 3]]), false, { deLista: true }), true);
    assert.equal(preguntas.length, 1);
    assert.equal(ajustesDe(t, id).length, 1);
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 3 }]);
  } finally { t.db.close(); }
});

test('#825: la pantalla /etiquetas (sin vista) pregunta con su recuadro y respeta cada respuesta', async () => {
  const t = tienda();
  try {
    const id = agregar(t, DESPUES, 'listo', 1), otra = agregar(t, DESPUES, 'listo', 1);
    const p = await pagina(t);
    p.estado.exigirDudosa = false;
    const caja = p.$('existencia-pregunta');
    caja.hidden = true;   // como en la página: oculto hasta que se pregunta
    const pulsar = async (boton: string) => {
      for (let i = 0; i < 100 && caja.hidden !== false; i++) await espera(5);
      assert.equal(caja.hidden, false, 'el recuadro se muestra');
      p.$(boton).onclick();
    };
    let lote = p.imprimir([id], new Map([[id, 3]]), false, { deLista: true });
    await pulsar('existencia-imprimir');
    assert.equal(await lote, true);
    assert.equal(p.$('existencia-texto').textContent, 'Vas a imprimir 3 etiquetas y el sistema tiene 1 pieza de Camisa. ¿Cuántas piezas hay?');
    assert.equal(p.$('existencia-sumar').textContent, 'Hay 3: sumar 2 a la existencia e imprimir');
    assert.equal(caja.hidden, true);
    lote = p.imprimir([otra], new Map([[otra, 2]]), false, { deLista: true });
    await pulsar('existencia-sumar');
    assert.equal(await lote, true);
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 1 }, { id: otra, copias: 2 }]);
    assert.equal(stockDe(t, otra), 2);
    lote = p.imprimir([id], new Map([[id, 4]]), false, { reimprimir: true });
    await pulsar('existencia-cancelar');
    assert.equal(await lote, false);
    assert.equal(p.estado.enviadas.length, 2);
  } finally { t.db.close(); }
});

test('#825: la automática sigue igual: saca la existencia sin preguntar', async () => {
  const t = tienda();
  try {
    t.env.AMBIENTE = 'sandbox';
    const id = agregar(t, DESPUES, 'listo', 3);
    const { p, preguntas } = await conPregunta(t, []);
    await p.iniciarAutomatica();
    assert.deepEqual(p.estado.enviadas, [{ id, copias: 3 }]);
    assert.equal(preguntas.length, 0);
  } finally { t.db.close(); }
});

test('#825: las pantallas usan la hoja y la página, no confirm()/prompt() nativos, que bloquean la sesión Bluetooth', () => {
  for (const archivo of ['public/imprimir-lote.js', 'public/inventario-imprimir.js']) {
    assert.doesNotMatch(readFileSync(archivo, 'utf8'), /(^|[^.\w])(confirm|prompt|alert)\(/m, archivo);
  }
  const vista = readFileSync('public/inventario-imprimir.js', 'utf8');
  assert.match(vista, /preguntarExistencia\(\{texto,sumar,imprimir,pedida,contadas\}\)/);
  assert.match(vista, /hoja\('¿Cuántas piezas hay\?',c\)/);
  assert.match(vista, /if\(puedeSumar\)c\.append\(boton\(sumar/);
  // La opción segura es la principal y la de sumar no.
  assert.match(vista, /boton\(imprimir,\(\)=>\{totalLote-=pedida-contadas;resolve\('contadas'\);cerrarHoja\(\);\},'primario'\)/);
  const pagina = readFileSync('public/etiquetas.html', 'utf8');
  for (const id of ['existencia-pregunta', 'existencia-texto', 'existencia-imprimir', 'existencia-sumar', 'existencia-cancelar']) assert.ok(pagina.includes(`id="${id}"`), id);
  // /escanear llama imprimirEtiquetas sin motor: topa a la existencia de ahora y avisa «No hay piezas contadas» en vez de un falso corte.
  const escanear = readFileSync('public/escanear.html', 'utf8');
  assert.match(escanear, /const n = Math\.min\(guardada\.sumadas, datos\[0\]\.stock\);/);
  assert.match(escanear, /if \(n < 1\) throw new Error\(`No hay piezas contadas de \$\{guardada\.codigo\}/);
  assert.match(escanear, /imprimirEtiquetas\(datos\[0\], n\)\) avisarEtiqueta\(guardada\.codigo, n\)/);
});

test('#1075: lo por aprobar (entrenamiento) no sale ni a mano ni en la automática, y el mensaje dice por qué', async () => {
  const t = tienda();
  try {
    const retenida = agregar(t, DESPUES, 'listo', 2);
    t.db.prepare("update productos set por_aprobar = 1, por_revisar = 1, upc = '', capturado_por = 'ent@prueba.mx' where id = ?").run(retenida);
    const sumada = agregar(t, DESPUES, 'listo', 2);
    t.db.prepare("update productos set suma_por_aprobar = 1, upc = '' where id = ?").run(sumada);
    const lista = (await t.pedir(`/api/borradores?desde=${encodeURIComponent(DESPUES)}`)).cuerpo as any[];
    assert.deepEqual(lista.filter((p) => p.id === retenida).map((p) => [p.por_aprobar, p.suma_por_aprobar]), [[1, 0]], 'las listas traen la marca (campo aditivo)');
    const pc = await pagina(t);
    await pc.iniciarAutomatica();
    assert.deepEqual(pc.estado.enviadas, []);
    assert.match(pc.$('resumen').textContent, /Falta que gerencia apruebe en Revisar → «Por aprobar»/);
    assert.doesNotMatch(pc.$('resumen').textContent, /Por revisar en la tarjeta/);
    // A mano (Buscar / Imprimir): no se reclama nada y el aviso no habla de «cambió» ni de «vendidas».
    assert.equal(await pc.imprimir([retenida, sumada]), false);
    assert.deepEqual(pc.estado.enviadas, []);
    assert.match(pc.$('resumen').textContent, /por aprobar: gerencia las aprueba en Revisar → «Por aprobar»/);
    assert.doesNotMatch(pc.$('resumen').textContent, /cambió|vendidas/);
    assert.equal(t.db.prepare('select count(*) as n from etiquetas_enviadas').get()!.n, 0);
  } finally { t.db.close(); }
});
