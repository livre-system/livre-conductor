// La APK usa este frontend remoto. Network-first permite publicar cambios
// sin reinstalar la APK; el cache queda sólo como fallback sin conexión.
const CACHE_NAME = 'livre-conductor-shell-v104';
const SHELL = ['/', '/index.html', '/css/styles.css', '/css/ui-refresh.css', '/js/app.js', '/assets/logo_livre.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(request, { cache: 'no-store' }).then(response => {
    const copy = response.clone();
    caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
    return response;
  }).catch(() => caches.match(request)));
});
