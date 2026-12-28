/**
 * Piezas que no aparecen (#1291), para la pestaña «Faltantes» de /avisos: solo gerencia (worker.ts) y solo lectura. Junta lo que ya se guarda:
 *   no_encontrada → «No la encuentro» en un apartado o una compra en línea (`conteo_ajustes`, motivo 'no encontrada');
 *   robo / merma  → lo que bajó de la existencia por eso, en el conteo o en Inventario;
 *   no_encuentro  → una tienda no la encontró para mandarla a otra (`traspasos`): la existencia no se movió;
 *   no_llego      → salió a otra tienda y gerencia marcó que no llegó: la existencia regresó al origen.
 * Las diferencias de un bulto se quedan en /bultos.
 */
import { nombreTienda } from './avisos-pedidos.ts';

const DIAS = 30;

interface Fila {
  id: string; producto_id: string; codigo: string; nombre: string; cantidad: number; que: string; tienda: string; destino: string | null; quien: string; ajustado_en: string;
}

export async function listarFaltantes(env: Env) {
  const { results } = await env.DB.prepare(`select * from (
      select a.id, a.producto_id, a.codigo, a.nombre, a.cantidad, replace(a.motivo, ' ', '_') as que, a.tienda, null as destino, a.ajustado_por as quien, a.ajustado_en
      from conteo_ajustes a where a.motivo in ('no encontrada', 'robo', 'merma') and a.despues < a.antes and a.ajustado_en >= ?1
        and not exists (select 1 from productos p where p.id = a.producto_id and p.propietario <> 'dolaron')
      union all
      select t.id, t.producto_id, coalesce(p.codigo, ''), p.nombre, t.cantidad, case t.estado when 'rechazada' then 'no_encuentro' else 'no_llego' end, t.origen, t.destino,
        coalesce(case t.estado when 'rechazada' then t.respondida_por else b.cancelado_por end, ''), case t.estado when 'rechazada' then t.respondida_en else b.cancelado_en end
      from traspasos t join productos p on p.id = t.producto_id left join bultos b on b.id = t.bulto_id
      where (t.estado = 'rechazada' and t.motivo = 'no_encuentro' and t.respondida_en >= ?1) or (t.estado = 'mandada' and b.estado = 'cancelado' and b.cancelado_en >= ?1)
    ) f where not exists (select 1 from avisos_vistos s where s.clave = 'faltante:' || f.id) order by ajustado_en desc limit 200`)
    .bind(new Date(Date.now() - DIAS * 86_400_000).toISOString()).all<Fila>();
  return results.map(({ id, tienda, destino, ...f }) => ({ ...f, clave: `faltante:${id}`, tienda_nombre: nombreTienda(tienda), destino_nombre: destino && nombreTienda(destino) }));
}
