// Fuente única de los enlaces de grupo de WhatsApp para el Worker del sitio (/g/<tienda>/<origen>, Issue #1044) y para el asistente
// (whatsapp/sucursales.mjs la importa). Los mismos enlaces están en site/public/enlaces.js (STORES) e index.html (#grupos), que son HTML
// estático: whatsapp/sucursales.test.mjs falla si algo de lo anterior diverge de esta lista.
export const GRUPOS = {
  soledad: 'https://eldolaron.com/general',
  romero: 'https://chat.whatsapp.com/JL3BmCeiTG605owdTL2IHQ',
  salk: 'https://chat.whatsapp.com/JhnVd8oEChs99rUptOUdLJ',
};
// Quién mandó a la persona: el botón del asistente de WhatsApp o la página /grupos.
export const ORIGENES = ['bot', 'pagina'];
export const SITIO = 'https://eldolaron.com';
/** Enlace que mide el clic y redirige al grupo (ruta en site/src/worker.mjs). */
export const enlaceMedible = (tienda, origen) => `${SITIO}/g/${tienda}/${origen}`;
