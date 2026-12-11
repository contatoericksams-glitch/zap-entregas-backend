const cacheName = 'nextapp-pwa-v6';
const assets = ['./', './index.html', './style.css', './app.js', './capture.js',
  './manifest.webmanifest', './icon-x-192.png', './icon-x-512.png', './nextapp_logo.webp'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets)));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('nextapp-pwa-') && key !== cacheName)
    .map(key => caches.delete(key)))));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin ||
      !assets.some(asset => new URL(asset, self.location.href).href === url.href)) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});
