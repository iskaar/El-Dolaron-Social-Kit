/**
 * Cuántas cosas esperan a esta tienda según /api/avisos (#1161, ADM-10), para la tarjeta «Avisos» de la portada.
 * Cuenta lo mismo que el panel «Avisos» de la caja: ventas de ML (solo Soledad y gerencia, #921), preguntas de ML (solo gerencia, #566), transferencias por validar,
 * apartados por separar, mandar, recibir o regresar (#800), pagos del sitio por revisar (#1291, solo gerencia), traspasos que esta cuenta puede resolver (#1141),
 * entregas por firmar (#1018) y personas de WhatsApp esperando (#1041). `chat` es un id, no un conteo: no entra.
 * Un servidor viejo que no trae alguna lista cuenta 0 en ella.
 */
export function contarAvisos(r = {}) {
  const largo = (lista) => (Array.isArray(lista) ? lista.length : 0);
  const traspasos = Array.isArray(r.traspasos)
    ? r.traspasos.filter((t) => t.acciones?.includes('mandar') || t.acciones?.includes('llego')).length : 0;
  const whatsapp = Number.isInteger(r.whatsapp) && r.whatsapp > 0 ? r.whatsapp : 0;
  return largo(r.ventas_ml) + largo(r.preguntas_ml) + largo(r.transferencias) + largo(r.pagos_por_revisar) + largo(r.por_separar) + largo(r.por_mandar) + largo(r.por_llegar)
    + largo(r.por_regresar) + traspasos + largo(r.recolecciones) + whatsapp;
}
