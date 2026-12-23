"use strict";
// Version 7: document uploads. Never cache the app's authenticated state or a ride response.
self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.mode !== "navigate" || url.origin !== self.location.origin || url.pathname !== "/motorista/") return;
  event.respondWith(fetch(req).catch(() => new Response("Sem conexão. Reconecte para usar o painel da NAVE.", {
    status:503,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"},
  })));
});
