const cacheName='nextapp-v11-shell-3';
const paths=['/v11/','/v11/ui.css','/v11/icons.js','/v11/app.js','/v11/radio.js','/v11/capture.js','/v11/manifest.webmanifest','/v11/icon-x-192.png','/v11/icon-x-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(cacheName).then(c=>c.addAll(paths)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('nextapp-v11-shell-')&&k!==cacheName).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||u.search||!paths.includes(u.pathname))return;e.respondWith(fetch(e.request).catch(async()=>await caches.match(e.request)||Response.error()));});
