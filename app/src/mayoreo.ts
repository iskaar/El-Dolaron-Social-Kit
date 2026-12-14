/**
 * Cajas de mayoreo (Issue #1134): un bulto cerrado que gerencia ofrece completo a clientes. No son cajas sorpresa: se publica lo que trae.
 *
 * El manifiesto es `bulto_lineas`; aquí no se copia ni se mueve existencia. Una oferta solo es vigente si el bulto sigue cerrado y completo:
 * al recibirlo, o al escanear o vender una de sus piezas (su renglón pasa a una «parte»), se oculta sola.
 */
import { TIENDAS, esTienda } from './cuentas.ts';
import { descuentoDe, TOPE_DESCUENTO } from '../public/venta.js';

const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

const UNIDADES = '(select coalesce(sum(u.cantidad), 0) from bulto_lineas u where u.bulto_id = b.id and u.quitada_en is null)';
/** `o` es bulto_ofertas y `b` es bultos. */
const VIGENTE = `o.retirada_en is null and b.estado = 'cerrado' and ${UNIDADES} = o.piezas`;
/** La pieza `p` va en una caja ofrecida: su foto se sirve aunque no haya existencia suelta (catalogo.ts). */
export const EN_CAJA_OFRECIDA = `exists (select 1 from bulto_lineas l join bultos b on b.id = l.bulto_id join bulto_ofertas o on o.bulto_id = b.id
  where l.producto_id = p.id and l.quitada_en is null and ${VIGENTE})`;

/** Precio de la caja en centavos, con el mismo redondeo que el descuento de la caja registradora. */
export function precioDeCaja(valor: number, descuento: number): number {
  const d = descuentoDe({ tipo: 'porcentaje', valor: descuento }, valor);
  return 'monto' in d ? valor - d.monto! : valor;
}

export interface Oferta { descuento: number; precio: number; completa: boolean }
/** La oferta sin retirar de un bulto, para la pantalla del personal. `completa` = se está mostrando al público. */
export async function ofertaDe(env: Env, bultoId: string, valor: number): Promise<Oferta | null> {
  const o = await env.DB.prepare(`select o.descuento, (${VIGENTE}) as vigente from bulto_ofertas o join bultos b on b.id = o.bulto_id
    where o.bulto_id = ? and o.retirada_en is null and b.estado = 'cerrado'`).bind(bultoId).first<{ descuento: number; vigente: number }>();
  return o ? { descuento: o.descuento, precio: precioDeCaja(valor, o.descuento), completa: o.vigente === 1 } : null;
}

/** Ofrecer o cambiar el descuento. null = quedó guardado; si no, el rechazo que dice por qué. Repetirlo deja lo mismo. */
export async function ofrecer(env: Env, bulto: { id: string; estado: string }, descuento: unknown, correo: string): Promise<Response | null> {
  if (!Number.isInteger(descuento) || (descuento as number) < 1 || (descuento as number) > TOPE_DESCUENTO)
    return json({ error: `El descuento va de 1 a ${TOPE_DESCUENTO} %, en números enteros.` }, 400);
  const noCerrado = () => json({ error: 'Solo se ofrece un bulto cerrado y sin recibir: así el manifiesto ya no cambia.' }, 409);
  if (bulto.estado !== 'cerrado') return noCerrado();
  // Lo que no se puede anunciar: caducado nunca se vende (#733), y sin nombre o precio el manifiesto no dice qué es ni cuánto vale.
  const { results } = await env.DB.prepare(`select distinct p.codigo from bulto_lineas l join productos p on p.id = l.producto_id
    where l.bulto_id = ? and l.quitada_en is null and (p.estado_fisico = 'caducado' or p.precio <= 0 or trim(p.nombre) = '') order by p.codigo`)
    .bind(bulto.id).all<{ codigo: string }>();
  if (results.length) {
    const codigos = results.slice(0, 10).map((p) => p.codigo).join(', ');
    return json({ error: `No se puede ofrecer: hay piezas caducadas, sin nombre o sin precio (${codigos}${results.length > 10 ? ` y ${results.length - 10} más` : ''}).` }, 409);
  }
  const r = await env.DB.prepare(`insert into bulto_ofertas (bulto_id, descuento, piezas, ofrecida_por, ofrecida_en)
    select b.id, ?, ${UNIDADES}, ?, ? from bultos b where b.id = ? and b.estado = 'cerrado' and ${UNIDADES} > 0
    on conflict (bulto_id) do update set descuento = excluded.descuento, piezas = excluded.piezas, ofrecida_por = excluded.ofrecida_por,
      ofrecida_en = excluded.ofrecida_en, retirada_por = null, retirada_en = null`)
    .bind(descuento, correo, new Date().toISOString(), bulto.id).run();
  return r.meta.changes ? null : noCerrado();   // se recibió entre la lectura y la escritura
}

export const retirarOferta = (env: Env, bultoId: string, correo: string) =>
  env.DB.prepare('update bulto_ofertas set retirada_por = ?, retirada_en = ? where bulto_id = ? and retirada_en is null')
    .bind(correo, new Date().toISOString(), bultoId).run();

/** Lo que el manifiesto declara de la condición. Lo demás va sin nota: A es el valor por omisión al capturar, no una promesa de «nuevo». */
const CONDICION: Record<string, string> = { danado: 'Con daño', liquidacion: 'Liquidación' };
const MAX_CAJAS = 30;

interface Fila {
  folio: string; destino: string; descuento: number; codigo: string; nombre: string; marca: string; talla: string | null; categoria: string;
  precio: number; precio_lista: number; estado_fisico: string; foto_key: string; cantidad: number;
}
/** Las cajas ofrecidas para el sitio (GET /api/catalogo/cajas): sin ids, correos, fechas internas ni existencias. Importes en centavos. */
export async function cajasPublicas(env: Env, origen: string) {
  const { results } = await env.DB.prepare(`select b.folio, b.destino, o.descuento, p.codigo, p.nombre, p.marca, p.talla, p.categoria, p.precio, p.precio_lista,
      p.estado_fisico, p.foto_key, sum(l.cantidad) as cantidad
    from (select o.* from bulto_ofertas o join bultos b on b.id = o.bulto_id where ${VIGENTE} order by o.ofrecida_en desc, o.bulto_id limit ?) o
    join bultos b on b.id = o.bulto_id join bulto_lineas l on l.bulto_id = b.id and l.quitada_en is null join productos p on p.id = l.producto_id
    group by b.id, p.id order by o.ofrecida_en desc, b.id, p.precio desc, p.codigo`).bind(MAX_CAJAS).all<Fila>();
  const cajas = new Map<string, Fila[]>();
  for (const f of results) cajas.set(f.folio, [...(cajas.get(f.folio) ?? []), f]);
  return [...cajas].map(([folio, filas]) => {
    const suma = (de: (f: Fila) => number) => filas.reduce((n, f) => n + de(f) * f.cantidad, 0);
    const precioTienda = suma((f) => f.precio);
    return {
      folio, tienda: esTienda(filas[0].destino) ? TIENDAS[filas[0].destino].nombre : '', piezas: suma(() => 1), descuento: filas[0].descuento,
      // Una pieza sin precio de lista conocido cuenta a precio de tienda: la suma nunca infla el ahorro.
      precio_lista: suma((f) => Math.max(f.precio_lista, f.precio)), precio_tienda: precioTienda, precio: precioDeCaja(precioTienda, filas[0].descuento),
      manifiesto: filas.map((f) => ({
        codigo: f.codigo, nombre: f.nombre, marca: f.marca, talla: f.talla ?? null, categoria: f.categoria, condicion: CONDICION[f.estado_fisico] ?? null,
        cantidad: f.cantidad, precio: f.precio, precio_lista: f.precio_lista > f.precio ? f.precio_lista : 0,
        foto: f.foto_key && /^ED-\d{1,10}$/.test(f.codigo) ? `${origen}/api/catalogo/foto/${f.codigo}` : null,
      })),
    };
  });
}
