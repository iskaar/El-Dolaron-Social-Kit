/**
 * El recibo de nómina para firmar (Issue #816): del JSON de GET /api/nomina/<persona>/recibo al HTML que se imprime. Los días y el dinero los cuenta el
 * servidor (src/nomina-recibo.ts); aquí solo se escriben. Función pura, probada en src/nomina-recibo.test.ts.
 */
import { escapar, pesos, pesosConSigno, diaLargo } from './graficas.js';

const dias = (n) => `${n} ${n === 1 ? 'día' : 'días'}`;

export function reciboHtml(nombre, r, pago) {
  const sinTrabajar = r.pagados.reduce((s, p) => s + p.dias, 0);
  return `
    <h1>El Dolarón — recibo de nómina</h1>
    <p>Empleado: ${escapar(nombre)}</p>
    <p>Periodo: ${escapar(r.desde)} al ${escapar(r.hasta)}</p>
    <p>Devengado: ${pesos(r.devengado)}</p>
    <p>Días trabajados: ${r.trabajados}</p>
    ${sinTrabajar ? `<p>Días pagados sin trabajar: ${sinTrabajar} (${r.pagados.map((p) => `${escapar(p.nombre)}: ${dias(p.dias)}`).join('; ')})</p>` : ''}
    ${r.correcciones.map((c) => `<p>Corrección de un recibo anterior, ${escapar(diaLargo(c.fecha))} (quedó como ${escapar(c.nombre)}): ${pesosConSigno(c.importe)}</p>`).join('')}
    <p>Faltas: ${r.faltas}</p>
    <p>Retardos: ${r.retardos}</p>
    <p>Bono: ${pesos(r.bono)}</p>
    <p>Abono a adelantos: ${pesos(pago.abono)}</p>
    <p><b>Neto entregado: ${pesos(pago.importe)}</b></p>
    <p>Sale de: ${pago.origen === 'caja' ? escapar(pago.caja) : 'Fuera de caja'}</p>
    <br><p>Firma de recibido: ____________________________________</p>`;
}
