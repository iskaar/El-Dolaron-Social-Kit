// Service worker de /avisos (Issue #600): muestra las notificaciones push al dueño
// (el botón «Ayuda» de la caja) y al tocarlas abre /avisos. No guarda nada en caché.
self.addEventListener('push', (e) => {
  let datos = {};
  try { datos = e.data?.json() ?? {}; } catch { /* sin datos legibles: el aviso genérico */ }
  e.waitUntil(self.registration.showNotification(datos.titulo || 'El Dolarón', {
    body: datos.cuerpo || 'Te necesitan en la tienda.', icon: '/icono-app.png', data: { ruta: datos.ruta },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  // #1029: el aviso puede traer su propia ruta local (gerencia abre /mensajes); sin ella, /avisos.
  const ruta = e.notification.data?.ruta;
  e.waitUntil(self.clients.openWindow(typeof ruta === 'string' && /^\/[\w-]*$/.test(ruta) ? ruta : '/avisos'));
});
