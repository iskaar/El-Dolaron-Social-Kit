// «Te faltan $X para tus siguientes Dolarones» en la caja (CRE-01 de la auditoría #1161). Funciones puras: se prueban en
// src/dolarones-faltan.test.ts. No cambian la regla: usan `dolaronesGanados` de venta.js, la misma con la que el servidor
// acredita (10 D por cada bloque completo de $100 pagado en dinero; lo pagado con Dolarones no cuenta). Centavos.
import { dolaronesGanados } from './venta.js';

const BLOQUE = 10000;   // $100: el bloque de dolaronesGanados
const pesos = (c) => `$${(c / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const d = (c) => `${(c / 100).toLocaleString('es-MX')} D`;

/** Lo que gana `pagado` (dinero, sin Dolarones), cuánto falta para el siguiente bloque y cuánto ganaría con él. `cuando`: la hora, por la tasa de fin de año (#1335). */
export function faltaParaDolarones(pagado, cuando = null) {
  const p = Math.max(0, Math.round(Number(pagado) || 0));
  const ganados = dolaronesGanados(p, 10, cuando);
  return { ganados, falta: BLOQUE - (p % BLOQUE), siguientes: dolaronesGanados(p + BLOQUE - (p % BLOQUE), 10, cuando) };
}

/**
 * La línea para la cajera, junto al total. `conSocio`: hay un socio (no un vale) en el ticket. Sin nada que cobrar, ''.
 * Con socio: «Gana 10 D · con $30.00 más gana 20 D» (o «Con $30.00 más gana 10 D» si aún no gana). Sin socio, solo si la compra ganaría algo: «Si se hace socio hoy, gana 10 D con esta compra».
 */
export function textoFaltaDolarones(pagado, conSocio, cuando = null) {
  const { ganados, falta, siguientes } = faltaParaDolarones(pagado, cuando);
  if (!(pagado > 0)) return '';
  if (!conSocio) return ganados > 0 ? `Si se hace socio hoy, gana ${d(ganados)} con esta compra` : '';
  return ganados > 0 ? `Gana ${d(ganados)} · con ${pesos(falta)} más gana ${d(siguientes)}` : `Con ${pesos(falta)} más gana ${d(siguientes)}`;
}
