// Service worker de /avisos (Issue #600): muestra las notificaciones push al dueño
// (el botón «Ayuda» de la caja) y al tocarlas abre /avisos. No guarda nada en caché.
// #1291: una versión nueva entra de una vez; la anterior rechazaba las rutas con parámetro y abría /avisos a secas.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('push', (e) => {
  let datos = {};
  try { datos = e.data?.json() ?? {}; } catch { /* sin datos legibles: el aviso genérico */ }
  e.waitUntil(self.registration.showNotification(datos.titulo || 'El Dolarón', {
    body: datos.cuerpo || 'Te necesitan en la tienda.', icon: '/icono-app.png', data: { ruta: datos.ruta },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  // #1029: el aviso puede traer su propia ruta local (gerencia abre /mensajes); sin ella, /avisos. #1291: con un solo parámetro, `ver`.
  const pedida = e.notification.data?.ruta;
  const ruta = typeof pedida === 'string' && /^\/[\w-]*(\?ver=[\w-]{1,60})?$/.test(pedida) ? pedida : '/avisos';
  e.waitUntil((async () => {
    // #1291: con /avisos ya abierta no se abre otra: se enfoca y la página va a lo que anuncia el aviso.
    if (ruta.split('?')[0] === '/avisos') {
      const ventanas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const abierta = ventanas.find((v) => new URL(v.url).pathname === '/avisos');
      if (abierta) {
        abierta.postMessage({ ruta });
        return abierta.focus();
      }
    }
    return self.clients.openWindow(ruta);
  })());
});
