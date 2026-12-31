"use strict";
const CACHE="nave-passenger-shell-v12";
const SHELL=["/passageiro/","/passageiro/style.css","/passageiro/app.js","/passageiro/track.js","/passageiro/manifest.webmanifest","/passageiro/icon-192.png","/passageiro/icon-512.png","/static/brand/brand.css","/static/brand/nave-logo-white.svg"];
self.addEventListener("install",event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith("nave-passenger-shell-")&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",event=>{
 const req=event.request,url=new URL(req.url);
 // Never cache Google Maps data or API responses, including route/fare.
 if(req.method!=="GET"||url.origin!==self.location.origin||url.search||!SHELL.includes(url.pathname))return;
 event.respondWith(fetch(req).then(result=>{if(result.ok&&result.type==="basic"){const copy=result.clone();caches.open(CACHE).then(cache=>cache.put(req,copy)).catch(()=>{});}return result;}).catch(()=>caches.match(req).then(saved=>saved||Response.error())));
});
