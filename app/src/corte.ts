/**
 * Corte de caja (Issue #100).
 *
 * Por caja, no por dia ni por cajero: cada cajon tiene su dinero. Un corte
 * junta lo de su caja desde el corte anterior:
 * - lo cobrado en esa caja y todavia vigente al cortar, sin lo ya devuelto de
 *   ella por piezas sueltas: una venta cancelada antes de su corte no aparece
 *   en ningun corte (Isaac, 28/09, Issue #123);
 * - lo devuelto en esa caja, de ticket completo o de piezas sueltas (Issue
 *   #138), solo de ventas que ya se contaron en un corte ANTERIOR a la
 *   devolucion: dinero de otro turno que sale de este cajon;
 * - los retiros y gastos de efectivo de esa caja;
 * - el dinero para cambio que entro y el que regreso (#1256): no es venta ni retiro.
 * El orden de los cortes de cada caja no importa: se compara la hora del
 * corte que conto la venta con la hora de la devolucion.
 * La excepcion es el efectivo que entrega OTRA caja (#1251, regla de Isaac del
 * 27/12): lo resta la caja que lo entrega, haya cortado o no la que cobro, y la
 * que cobro conserva lo que entro a su cajon.
 *
 * Conteo ciego: la caja manda solo lo contado, por billete y moneda (Isaac lo
 * simplifico a un total el 28/09 y el 3/10 pidio volver al conteo; `efectivo_contado`
 * sigue aceptandose para una caja con la pagina vieja). Lo esperado se calcula aqui, en
 * el mismo batch que marca las ventas, y se guarda junto con lo contado: ya no
 * se puede volver a contar para que cuadre.
 */

import { lineasNetas, MIXTO_EFECTIVO, MIXTO_TARJETA } from './netas.ts';
export { MIXTO_EFECTIVO, MIXTO_TARJETA };
import { contadoDe } from '../public/venta.js';
import { leerUsuario, cajasDe, apruebaDinero } from './cuentas.ts';
import { claveFondo } from '../public/fondos.js';
import { aprobadorConPin, aprobadoresDeDinero } from './cancelaciones.ts';
import { CATEGORIAS_GASTO } from '../public/categorias.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FONDO_POR_OMISION = 50000;

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** El nombre de la caja que manda la computadora («Caja 1»). '' si no viene. */
export const nombreCaja = (valor: unknown) => String(valor ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);

/** La caja que se eligio no es de la tienda donde se cobra (R1 de #793); el Worker la responde 400. */
export class CajaAjena extends Error {
  constructor() { super('Esa caja no es de esta tienda.'); }
}

/**
 * La caja de lo que hace esta persona (Issue #105): la suya si el dueno se la
 * asigno en /cuentas y es de la tienda donde cobra, entre en la computadora que
 * entre; si no, la que se eligio en la computadora, que debe ser de esa tienda
 * (la tienda la decide el servidor, tiendaDe en cuentas.ts). '' si no se eligio.
 */
export async function cajaDe(env: Env, correo: string, pedida: unknown, tienda: string): Promise<string> {
  const cajas = cajasDe(tienda);
  const usuario = await leerUsuario(env, correo);
  if (usuario?.caja && cajas.includes(usuario.caja)) return usuario.caja;
  const elegida = nombreCaja(pedida);
  if (elegida && !cajas.includes(elegida)) throw new CajaAjena();
  return elegida;
}

/** La caja de una venta cobrada sin red (#942): la que trae la venta, si es de la tienda, aunque al cajero le hayan asignado otra después; si no, cajaDe. */
export async function cajaDeCobro(env: Env, correo: string, cobrada: unknown, tienda: string): Promise<string> {
  const caja = nombreCaja(cobrada);
  return cajasDe(tienda).includes(caja) ? caja : cajaDe(env, correo, cobrada, tienda);
}

const texto = (valor: unknown, max: number) => String(valor ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Gastos que el cajero paga del cajon sin aprobacion (decision de Isaac del
 * 28/09). Uno mayor lo registra el dueno. ponytail: fijo; si cambia seguido, a
 * `config` como el fondo.
 */
export const LIMITE_GASTO_CAJERO = 10000;

/** Clave de `config` con el tope de un retiro sin aprobacion, en centavos (#846). Solo la lee el servidor y la cambia el dueno en /reportes. */
export const CLAVE_TOPE_RETIRO = 'tope_retiro';

/** Un retiro de este importe necesita aprobacion: arriba del tope, o siempre si el tope no esta fijado (valor seguro por omision). */
async function retiroNecesitaAprobacion(env: Env, importe: number): Promise<boolean> {
  const fila = await env.DB.prepare('select valor from config where clave = ?').bind(CLAVE_TOPE_RETIRO).first<{ valor: string }>();
  return !/^\d+$/.test(fila?.valor ?? '') || importe > Number(fila!.valor);
}

// 'cambio' entra (dinero que se trae para cambio) y 'cambio_sale' es ese mismo dinero que regresa (#1256): ni venta ni retiro.
const TIPOS_MOVIMIENTO = ['retiro', 'gasto', 'terminal', 'recarga', 'cambio', 'cambio_sale'];
const MOTIVO_POR_OMISION: Record<string, string> = { terminal: 'Pago de la terminal', recarga: 'Recarga', cambio: 'Dinero para cambio', cambio_sale: 'Regresa el cambio' };
// Lo que queda en la caja (?3) del cambio que entro y sigue sin cortar: solo eso puede regresar, lo demas que salga es un retiro.
const CAMBIO_EN_CAJA = `(select coalesce(sum(case tipo when 'cambio' then importe else -importe end), 0) from retiros
  where caja = ?3 and corte_id is null and tipo in ('cambio', 'cambio_sale'))`;

/**
 * Efectivo que sale del cajon a media jornada: un retiro (a la caja fuerte, al
 * banco) o un gasto. Se registra antes de abrir el cajon: nunca sale dinero sin
 * rastro. Tambien lo que entra sin ser venta (terminal, recarga, cambio).
 */
export async function registrarRetiro(request: Request, env: Env, correo: string, tienda: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  const tipo = cuerpo.tipo === undefined ? 'retiro' : TIPOS_MOVIMIENTO.includes(cuerpo.tipo as string) ? cuerpo.tipo as string : '';
  const caja = await cajaDe(env, correo, cuerpo.caja, tienda);
  const importe = Number(cuerpo.importe);
  const motivo = texto(cuerpo.motivo, 200) || MOTIVO_POR_OMISION[tipo] || '';
  const categoria = tipo === 'gasto' ? String(cuerpo.categoria ?? '') : '';
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (!tipo) return json({ error: 'Tipo invalido.' }, 400);
  // Un cajero no paga inversionistas (#768): esa categoria solo entra por /api/gastos.
  if (tipo === 'gasto' && (categoria === 'inversionistas' || !CATEGORIAS_GASTO.some(([clave]) => clave === categoria))) return json({ error: 'Categoría invalida.' }, 400);
  if (!caja) return json({ error: 'Falta la caja.' }, 400);
  if (!Number.isInteger(importe) || importe <= 0 || importe > 10_000_000) return json({ error: 'Importe invalido.' }, 400);
  if (!motivo) return json({ error: tipo === 'gasto' ? 'Escribe en que se gasto.' : 'Escribe el motivo del retiro.' }, 400);
  if (tipo === 'gasto' && importe > LIMITE_GASTO_CAJERO) {
    const usuario = await leerUsuario(env, correo);
    if (!usuario?.roles.includes('dueno')) {
      return json({ error: `Los gastos de mas de $${LIMITE_GASTO_CAJERO / 100} los registra gerencia.` }, 403);
    }
  }
  // La columna `aprobo_por` llega con la migracion 084. Si el codigo se despliega antes, todo sigue como antes de #846 salvo lo que exige aprobacion.
  const tieneAprobo = await env.DB.prepare('select aprobo_por from retiros limit 0').first().then(() => true, () => false);
  const leer = () => env.DB.prepare(`select id, tipo, caja, cajero, importe, motivo, creado_en, categoria${tieneAprobo ? ', aprobo_por' : ''} from retiros where id = ?`).bind(id).first<Record<string, unknown>>();
  // Un reintento de un retiro ya registrado (red caida) devuelve el mismo: no vuelve a pedir el PIN ni a contar.
  // Con otros datos con el mismo id no es un reintento: se rechaza para que lo registrado no se muestre como lo que se tecleo ahora.
  const previo = await leer();
  if (previo) {
    if (previo.importe !== importe || previo.tipo !== tipo || previo.caja !== caja || previo.cajero !== correo)
      return json({ error: 'Ese retiro ya se registró con otros datos. Cierra la ventana y vuelve a empezar.' }, 409);
    return json(previo, 201);
  }
  const sinCambio = () => json({ error: 'No hay tanto dinero para cambio registrado en esta caja desde su último corte. Lo demás se registra como retiro.' }, 409);
  if (tipo === 'cambio_sale') {
    const fila = await env.DB.prepare(`select ${CAMBIO_EN_CAJA.replace('?3', '?')} as hay`).bind(caja).first<{ hay: number }>();
    if (importe > (fila?.hay ?? 0)) return sinCambio();
  }
  // Retiro (o cambio que regresa, #1256) arriba del tope (#846): lo aprueba el dueno o un supervisor, con su PIN en la caja o registrandolo el en su propia sesion.
  // Sin aprobacion no se registra nada y la caja no abre el cajon. Lo decide el servidor: la caja solo se entera de que hace falta, no del tope.
  let aprobo: string | null = null;
  if ((tipo === 'retiro' || tipo === 'cambio_sale') && await retiroNecesitaAprobacion(env, importe)) {
    if (!tieneAprobo) return json({ error: 'Falta actualizar el sistema: avisa a gerencia.' }, 503);   // antes de pedir PIN: no gasta intentos
    const usuario = await leerUsuario(env, correo);
    if (usuario && apruebaDinero(usuario.roles)) aprobo = correo;
    else if (cuerpo.aprobador) {
      const aprobada = await aprobadorConPin(env, correo, cuerpo.aprobador, cuerpo.pin, caja, tienda);
      if ('error' in aprobada) return json({ error: aprobada.error }, aprobada.status);
      aprobo = aprobada.por;
    } else {
      return json({
        requiere_aprobacion: true,
        error: 'Este retiro necesita la aprobación del supervisor o de gerencia: teclea su PIN en esta ventana.',
        duenos: await aprobadoresDeDinero(env, tienda),
      }, 403);
    }
  }
  // El tope del cambio se vuelve a comprobar dentro del insert: dos envios a la vez no regresan mas de lo que entro.
  await env.DB.prepare(
    `insert into retiros (id, tipo, caja, cajero, importe, motivo, creado_en, categoria${tieneAprobo ? ', aprobo_por' : ''})
     select ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8${tieneAprobo ? ', ?9' : ''} where ?2 != 'cambio_sale' or ?5 <= ${CAMBIO_EN_CAJA} on conflict (id) do nothing`,
  )
    .bind(...[id, tipo, caja, correo, importe, motivo, new Date().toISOString(), categoria, ...(tieneAprobo ? [aprobo] : [])])
    .run();
  const guardado = await leer();
  return guardado ? json(guardado, 201) : sinCambio();
}

export interface Corte {
  id: string; caja: string; cajero: string; desde: string | null; hasta: string; tickets: number;
  fondo_inicial: number; efectivo_ventas: number; efectivo_devoluciones: number; retiros: number; gastos: number; nomina: number;
  efectivo_esperado: number; efectivo_contado: number; diferencia: number;
  tarjeta_sistema: number; tarjeta_terminal: number; transferencias: number; dolarones: number;
  fondo_siguiente: number; entregado: number; conteo: string; notas: string; creado_en: string;
  fep_por_pagar: number;   // lo cobrado de piezas de FEP en esta caja, a pagarle a FEP (Issue #298)
  entrada_terminal: number;   // efectivo que entrego el titular de la terminal a este cajon (Issue #515)
  recargas: number; recargas_n: number;   // efectivo de recargas de celular que entro a este cajon y cuantas fueron (Issue #976)
  formas_corregidas: number;   // tickets de este corte cuya forma de pago se corrigio (Issue #831)
  cambio_entra: number; cambio_sale: number;   // dinero para cambio que entro y que regreso (Issue #1256)
}

// Sin columna en `cortes` (sin migracion): sale de los retiros 'terminal' y 'recarga' (#976) que marco el corte, y de las correcciones de forma
// de pago (#831): tickets de este corte que terminaron con otra forma que la primera (A a B a A no cuenta) y que no se cancelaron antes
// del corte. Una correccion solo cabe antes del corte y una cancelacion posterior no cuenta (cancelada_en > hasta): el numero no cambia al reimprimir.
const CON_TERMINAL = `select c.*, (select coalesce(sum(importe), 0) from retiros
  where corte_id = c.id and tipo = 'terminal') as entrada_terminal,
  (select coalesce(sum(importe), 0) from retiros where corte_id = c.id and tipo = 'recarga') as recargas,
  (select count(*) from retiros where corte_id = c.id and tipo = 'recarga') as recargas_n,
  (select coalesce(sum(importe), 0) from retiros where corte_id = c.id and tipo = 'cambio') as cambio_entra,
  (select coalesce(sum(importe), 0) from retiros where corte_id = c.id and tipo = 'cambio_sale') as cambio_sale,
  (select count(*) from ventas v where v.corte_id = c.id and (v.cancelada = 0 or v.cancelada_en > c.hasta)
     and exists (select 1 from correcciones_pago p where p.venta_id = v.id)
     and v.forma_pago != (select p.forma_anterior from correcciones_pago p where p.venta_id = v.id order by p.creado_en, p.rowid limit 1)) as formas_corregidas from cortes c`;
const leerCorte = (env: Env, id: string) =>
  env.DB.prepare(`${CON_TERMINAL} where c.id = ?`).bind(id).first<Corte>();

// Pago mixto (#956): ventas.forma_pago = 'mixto', `efectivo` es solo la parte en efectivo (cambio siempre 0) y la de tarjeta se calcula.
// Una sola definicion para el corte y los reportes: vive en netas.ts y se re-exporta aqui.
// Lo cobrado (o devuelto) de una forma de pago, sin la parte pagada con Dolarones.
const dinero = (forma: string, importe = 'total - dolarones') =>
  `coalesce(sum(case when forma_pago = '${forma}' then ${importe} end), 0)`;
// Lo que queda de un ticket despues de lo devuelto por piezas sueltas (Issue #138) y de lo que
// pago el saldo de un pedido (Issue #269): ese dinero entro antes, con el anticipo.
const NETO = 'total - dolarones - anticipo - devuelto';
// Lo devuelto en cupón (Issue #330) y los Dolarones gastados que se descontaron (#1214) se quedaron en el cajón: para lo cobrado vigente se vuelven a sumar.
const COBRADO = `${NETO} + devuelto_cupon + devuelto_descontado`;
// #1214: del descuento al cancelar completo, lo que era dinero de ese día (el resto bajó el cupón del anticipo). Un mixto baja primero su efectivo (cancelarCore).
const RETENIDO = `min(cancelada_descontado, ${NETO})`;
const RETENIDO_EFECTIVO = `min(${RETENIDO}, ${MIXTO_EFECTIVO})`;
const RETENIDO_TARJETA = `(${RETENIDO} - ${RETENIDO_EFECTIVO})`;
// Anticipos de pedidos recibidos en esta caja desde su corte anterior, aunque el pedido ya se haya cancelado o vencido.
const anticipos = (forma: string) => `((select ${dinero(forma, 'anticipo')} from pedidos where corte_id = ?1)
  + (select ${dinero(forma, 'importe')} from pedido_movimientos where corte_id = ?1 and tipo = 'abono'))`;
// Lo cobrado: ventas de este corte que siguen vigentes, netas de lo ya devuelto.
const VIGENTES = 'corte_id = ?1 and cancelada = 0';
// La venta ya se habia contado en un corte anterior a `cuando` (la hora de la devolucion).
const contadaAntes = (cuando: string) => `corte_id in (select id from cortes where hasta < ${cuando})`;
// Ticket completo cancelado en esta caja, de una venta ya contada: sale lo que quedaba.
const CANCELADAS = `corte_cancelacion_id = ?1 and ${contadaAntes('cancelada_en')}`;
// Ventas de este corte que se cancelaron antes de cerrarlo: no cuentan, salvo lo que se descontó (#1214), que nunca salió. El efectivo que entregó otra
// caja ya lo cuenta COBRADAS_EFECTIVO.
const CANCELADAS_ANTES = 'corte_id = ?1 and cancelada = 1';
const conservado = (forma: string, cuales = CANCELADAS_ANTES) => `(select ${dinero(forma, `devuelto_descontado + ${RETENIDO}`)} from ventas where ${cuales})`;
// Piezas sueltas devueltas en esta caja, de una venta ya contada (tabla devoluciones).
const DEVUELTAS = `d.corte_id = ?1 and d.venta_id in (select id from ventas where ${contadaAntes('d.creado_en')})`;
const devuelto = (forma: string, cuales = DEVUELTAS) => `(select ${dinero(forma, 'importe')} from devoluciones d where ${cuales})`;
// #1251: efectivo entregado en una caja distinta a la que cobro ('' = sin caja elegida: ningun corte lo tomaria, se queda en la que cobro).
// La que lo entrega lo resta aunque la venta todavia no entrara a ningun corte; Dolarones y FEP siguen la regla de siempre (DEVUELTAS, CANCELADAS).
const DEVUELTAS_EFECTIVO = `d.corte_id = ?1 and d.venta_id in (select id from ventas where ${contadaAntes('d.creado_en')} or caja != d.caja)`;
const CANCELADAS_EFECTIVO = `corte_cancelacion_id = ?1 and (${contadaAntes('cancelada_en')} or cancelada_caja != caja)`;
// Y del lado que cobro: la venta cancelada en otra caja sigue contando su efectivo...
const COBRADAS_EFECTIVO = `corte_id = ?1 and (cancelada = 0 or cancelada_caja not in ('', caja))`;
const CANCELADAS_AQUI = `${CANCELADAS_ANTES} and cancelada_caja in ('', caja)`;
// ...y lo que otra caja regreso en efectivo se le vuelve a sumar a la forma con que se cobro (el ticket ya lo resto en ventas.devuelto).
// Un mixto no lo necesita: sus dos partes no salen de `devuelto`.
const devueltoEnOtra = (forma: string) => `(select coalesce(sum(d.importe), 0) from devoluciones d join ventas v on v.id = d.venta_id
  where v.corte_id = ?1 and v.forma_pago = '${forma}' and d.forma_pago = 'efectivo' and d.caja not in ('', v.caja))`;
// Pieza de un ticket de este corte, cobrado con tarjeta o transferencia, que se devolvio en efectivo de este cajon:
// el ticket la resto de su forma (ventas.devuelto) pero el dinero salio del cajon. Sin filtrar `forma` es todo lo
// que salio en efectivo; con `forma`, lo que hay que regresarle a esa forma.
// Sin `forma` cuenta tambien los mixtos (#956) A PROPOSITO: una pieza de un ticket mixto siempre se devuelve en efectivo del cajon
// y su parte en tarjeta no se mueve; por eso el corte no los saca de aqui ni los suma a `forma = 'tarjeta'`.
const enEfectivo = (forma = '') => `(select coalesce(sum(d.importe), 0) from devoluciones d join ventas v on v.id = d.venta_id
  where v.corte_id = ?1 and d.corte_id = ?1 and d.forma_pago = 'efectivo' and v.forma_pago != 'efectivo'${forma ? ` and v.forma_pago = '${forma}'` : ''})`;

export async function registrarCorte(request: Request, env: Env, correo: string, tienda: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(cuerpo.id ?? '');
  const caja = await cajaDe(env, correo, cuerpo.caja, tienda);
  const conteo = cuerpo.conteo as Record<string, number> | undefined;
  const contado = conteo ? contadoDe(conteo) : Number(cuerpo.efectivo_contado);
  const terminal = Number(cuerpo.tarjeta_terminal ?? 0);
  const notas = texto(cuerpo.notas, 500);
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (!caja) return json({ error: 'Falta la caja.' }, 400);
  if (contado === null || !Number.isInteger(contado) || contado < 0 || contado > 100_000_000) return json({ error: 'Efectivo contado invalido.' }, 400);
  if (!Number.isInteger(terminal) || terminal < 0 || terminal > 100_000_000) return json({ error: 'Total de la terminal invalido.' }, 400);
  // 24/10: un corte cerrado sin contar dejo el fondo del dia siguiente en $0 y descuadro todo. Un cajon
  // vacio de verdad se confirma en la caja (`sin_efectivo`); una caja vieja que no lo manda no puede.
  if (contado === 0 && cuerpo.sin_efectivo !== true)
    return json({ error: 'No se contó el efectivo. Cuenta billetes y monedas; si el cajón de verdad está vacío, confírmalo en la caja.' }, 400);

  const previo = await leerCorte(env, id);
  if (previo) return json(previo);   // reenvio tras red caida: el mismo corte, sin volver a contar

  // Fondo por caja o centralizado (#863): el propio de la caja (`fondo_caja_salk_1`) si existe; si no, el centralizado `fondo_caja`.
  const config = await env.DB.prepare(
    `select valor from config where clave in (?, 'fondo_caja') order by clave = 'fondo_caja' limit 1`,
  ).bind(claveFondo(caja)).first<{ valor: string }>();
  const fondo = Number.parseInt(config?.valor ?? '', 10);
  const fondoConfig = Number.isFinite(fondo) && fondo >= 0 ? fondo : FONDO_POR_OMISION;
  const ahora = new Date().toISOString();

  // Primero se marcan ventas, devoluciones y retiros con este corte; luego el
  // corte se calcula de lo marcado. Todo en un batch: una venta que llegue en
  // medio va entera a este corte o entera al siguiente, nunca a medias.
  try {
    await env.DB.batch([
      env.DB.prepare('update ventas set corte_id = ? where caja = ? and corte_id is null').bind(id, caja),
      env.DB.prepare(
        `update ventas set corte_cancelacion_id = ?
         where cancelada = 1 and cancelada_caja = ? and corte_cancelacion_id is null`,
      ).bind(id, caja),
      env.DB.prepare('update pedidos set corte_id = ? where caja = ? and corte_id is null').bind(id, caja),
      env.DB.prepare(`update pedido_movimientos set corte_id = ? where caja = ? and corte_id is null and tipo = 'abono'`).bind(id, caja),
      env.DB.prepare('update retiros set corte_id = ? where caja = ? and corte_id is null').bind(id, caja),
      env.DB.prepare('update devoluciones set corte_id = ? where caja = ? and corte_id is null').bind(id, caja),
      env.DB.prepare(
        `insert into cortes (id, caja, cajero, desde, hasta, tickets, fondo_inicial, efectivo_ventas,
           efectivo_devoluciones, retiros, gastos, nomina, efectivo_esperado, efectivo_contado, diferencia, tarjeta_sistema,
           tarjeta_terminal, transferencias, dolarones, fondo_siguiente, entregado, conteo, notas, creado_en, fep_por_pagar)
         select ?1, ?2, ?3, desde, ?4, tickets, fondo, ev, ed, re, ga, no,
                fondo + ev - ed - re - ga - no + te + rc + cb, ?5, ?5 - (fondo + ev - ed - re - ga - no + te + rc + cb), tv - td,
                ?6, xv - xd, dv - dd, min(?5, ?7), ?5 - min(?5, ?7), ?9, ?8, ?4, fp
         from (select
           (select max(hasta) from cortes where caja = ?2) as desde,
           coalesce((select fondo_siguiente from cortes where caja = ?2 order by hasta desc limit 1), ?7) as fondo,
           (select count(*) from ventas where ${VIGENTES}) as tickets,
           (select ${dinero('efectivo', COBRADO)} + ${dinero('mixto', MIXTO_EFECTIVO)} from ventas where ${COBRADAS_EFECTIVO})
             + ${conservado('efectivo', CANCELADAS_AQUI)} + (select ${dinero('mixto', RETENIDO_EFECTIVO)} from ventas where ${CANCELADAS_AQUI})
             + ${devueltoEnOtra('efectivo')} + ${anticipos('efectivo')} as ev,
           (select ${dinero('efectivo', `${NETO} - ${RETENIDO}`)} + ${dinero('mixto', `${MIXTO_EFECTIVO} - ${RETENIDO_EFECTIVO}`)} from ventas where ${CANCELADAS_EFECTIVO})
             + ${devuelto('efectivo', DEVUELTAS_EFECTIVO)} + ${enEfectivo()} as ed,
           (select coalesce(sum(importe), 0) from retiros where corte_id = ?1 and tipo = 'retiro') as re,
           (select coalesce(sum(importe), 0) from retiros where corte_id = ?1 and tipo = 'gasto') as ga,
           (select coalesce(sum(importe), 0) from retiros where corte_id = ?1 and tipo = 'nomina') as no,
           -- Entra: el titular de la terminal paga en efectivo lo cobrado con tarjeta (Issue #515).
           (select coalesce(sum(importe), 0) from retiros where corte_id = ?1 and tipo = 'terminal') as te,
           -- Entra: el cliente paga en efectivo una recarga de celular que se hace en la terminal con saldo de la cuenta de la tienda (Issue #976). No es venta.
           (select coalesce(sum(importe), 0) from retiros where corte_id = ?1 and tipo = 'recarga') as rc,
           -- Dinero para cambio (#1256): lo que entro menos lo que ya regreso.
           (select coalesce(sum(case tipo when 'cambio' then importe else -importe end), 0) from retiros where corte_id = ?1 and tipo in ('cambio', 'cambio_sale')) as cb,
           (select ${dinero('tarjeta', COBRADO)} + ${dinero('mixto', MIXTO_TARJETA)} from ventas where ${VIGENTES}) + ${anticipos('tarjeta')} + ${enEfectivo('tarjeta')}
             + ${conservado('tarjeta')} + (select ${dinero('mixto', RETENIDO_TARJETA)} from ventas where ${CANCELADAS_ANTES})
             + ${devueltoEnOtra('tarjeta')} as tv,
           (select ${dinero('tarjeta', `${NETO} - ${RETENIDO}`)} + ${dinero('mixto', `${MIXTO_TARJETA} - ${RETENIDO_TARJETA}`)} from ventas where ${CANCELADAS}) + ${devuelto('tarjeta')} as td,
           (select ${dinero('transferencia', COBRADO)} from ventas where ${VIGENTES}) + ${anticipos('transferencia')} + ${conservado('transferencia')}
             + ${enEfectivo('transferencia')} + ${devueltoEnOtra('transferencia')} as xv,
           (select ${dinero('transferencia', `${NETO} - ${RETENIDO}`)} from ventas where ${CANCELADAS})
             + ${devuelto('transferencia')} as xd,
           (select coalesce(sum(dolarones - dolarones_devueltos), 0) from ventas where ${VIGENTES}) as dv,
           (select coalesce(sum(dolarones - dolarones_devueltos), 0) from ventas where ${CANCELADAS})
             + (select coalesce(sum(d.dolarones), 0) from devoluciones d where ${DEVUELTAS}) as dd,
           -- FEP: lo cobrado (efectivo, tarjeta, transferencia) de sus piezas en esta caja; lo pagado con Dolarones
           -- se descuenta. Un ticket de FEP cancelado despues resta de este corte; el cancelado en el mismo turno no cuenta.
           -- Mismo reparto por pieza que los reportes (netas.ts).
           (${lineasNetas('v.corte_id = ?1')} select coalesce(sum(cobrado), 0) from cobros where propietario = 'fep')
           - (${lineasNetas('v.corte_cancelacion_id = ?1 and v.corte_id != ?1', true)} select coalesce(sum(cobrado), 0) from cobros where propietario = 'fep')
           -- #1161 (DIN-13): una pieza de FEP devuelta aquí de una venta ya contada en un corte anterior también resta (en dinero o en cupón:
           -- en el mismo turno tampoco se le paga, porque lineasNetas ya no la cuenta).
           - (select coalesce(sum(d.importe + d.cupon + d.descontado), 0) from devoluciones d join venta_lineas l on l.id = d.linea_id
              where ${DEVUELTAS} and l.propietario = 'fep') as fp)`,
      ).bind(id, caja, correo, ahora, contado, terminal, fondoConfig, notas, JSON.stringify(conteo ?? {})),
    ]);
  } catch (error) {
    // Dos envios del mismo corte a la vez: el segundo choca con la llave y el primero ya quedo.
    const ya = await leerCorte(env, id);
    if (ya) return json(ya);
    throw error;
  }
  return json(await leerCorte(env, id), 201);
}

/** El ultimo corte de una caja, para reimprimirlo. */
export async function ultimoCorte(url: URL, env: Env, correo: string, tienda: string): Promise<Response> {
  const caja = await cajaDe(env, correo, url.searchParams.get('caja'), tienda);
  if (!caja) return json({ error: 'Falta la caja.' }, 400);
  const corte = await env.DB.prepare(`${CON_TERMINAL} where c.caja = ? order by c.hasta desc limit 1`)
    .bind(caja)
    .first<Corte>();
  return corte ? json(corte) : json({ error: 'Esta caja todavia no tiene cortes.' }, 404);
}

/**
 * Cuenta con el dueno de la terminal (Issue #515): cobra con su terminal y paga
 * el 100 % en efectivo cada pocos dias, a veces al cajon (retiro 'terminal' de
 * la caja) y a veces al dueno (retiro 'terminal' sin caja: ningun corte lo toma).
 * Se le cuenta por corte el cierre de la terminal y, si no se capturo (antes del
 * 24/10), lo de tarjeta en el sistema.
 * ponytail: un corte con terminal $0 y tarjeta en el sistema cuenta el sistema;
 * desde #514 el cajero escribe el cierre, asi que solo pasa si de verdad no se cobro con ella.
 */
export async function rutaTerminal(request: Request, env: Env, correo: string): Promise<Response> {
  if (request.method === 'POST') {
    const cuerpo = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const id = String(cuerpo.id ?? '');
    const importe = Number(cuerpo.importe);
    if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
    if (!Number.isInteger(importe) || importe <= 0 || importe > 100_000_000) return json({ error: 'Importe invalido.' }, 400);
    await env.DB.prepare(
      `insert into retiros (id, tipo, caja, cajero, importe, motivo, creado_en, categoria) values (?, 'terminal', '', ?, ?, ?, ?, '')
       on conflict (id) do nothing`,
    ).bind(id, correo, importe, texto(cuerpo.motivo, 200) || 'Pago de la terminal a gerencia', new Date().toISOString()).run();
  } else if (request.method !== 'GET') return json({ error: 'Metodo no permitido.' }, 405);

  const { results: cortes } = await env.DB.prepare(
    `select hasta, caja, tarjeta_sistema, tarjeta_terminal,
            case when tarjeta_terminal > 0 then tarjeta_terminal else tarjeta_sistema end as cuenta
     from cortes order by hasta desc`,
  ).all<{ hasta: string; caja: string; tarjeta_sistema: number; tarjeta_terminal: number; cuenta: number }>();
  const { results: pagos } = await env.DB.prepare(
    `select id, creado_en, caja, cajero, importe, motivo from retiros where tipo = 'terminal' order by creado_en desc`,
  ).all<{ id: string; creado_en: string; caja: string; cajero: string; importe: number; motivo: string }>();
  const vendido = cortes.reduce((s, c) => s + c.cuenta, 0);
  const pagado = pagos.reduce((s, p) => s + p.importe, 0);
  return json({ vendido, pagado, debe: vendido - pagado, cortes, pagos }, request.method === 'POST' ? 201 : 200);
}
