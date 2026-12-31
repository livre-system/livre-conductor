// La APK usa este frontend remoto. Network-first permite publicar cambios
// sin reinstalar la APK; el cache queda sólo como fallback sin conexión.
const CACHE_NAME = 'livre-conductor-shell-v122';
const LOGO = '/assets/logo_livre_480.png';
const SHELL = ['/', '/index.html', '/css/styles.css', '/css/ui-refresh.css', '/css/livre-ui.css', '/css/lv-settings.css', '/js/trace-queue.js', '/js/street-trip.js', '/js/demo-gps.js', '/js/central-chat.js', '/js/app.js', '/js/scenes.js', '/assets/livre-scene.js', '/js/livi-live.js', LOGO];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  // El logo sale primero del teléfono: no depende de la señal.
  if (new URL(request.url).pathname === LOGO) {
    event.respondWith(caches.match(LOGO).then(hit => hit || fetch(request)));
    return;
  }
  event.respondWith(fetch(request, { cache: 'no-store' }).then(response => {
    const copy = response.clone();
    caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
    return response;
  }).catch(() => caches.match(request)));
});
