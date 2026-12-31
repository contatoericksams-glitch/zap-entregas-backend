"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("pedido web não exige pagamento pronto", () => {
  const src = fs.readFileSync(path.join(__dirname, "passenger-account.js"), "utf8");
  assert.match(src, /NAVE_COMMERCIAL_DISPATCH==="true"/);
  assert.match(src, /NAVE_COMMERCIAL_DRIVER_ACCEPTANCE==="true"/);
  assert.doesNotMatch(src, /webReady=async\(\)=>env\.NAVE_PASSENGER_WEB_COMMERCIAL==="true"&&mp\?\.readyForNew/);
  assert.match(src, /paymentReady\(\)/);
  assert.match(src, /checkoutAvailable:false/);
  assert.match(src, /PIX_DRIVER/);
});

test("tela do passageiro pede pagamento direto ao motorista", () => {
  const app = fs.readFileSync(path.join(__dirname, "public", "passageiro", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "public", "passageiro", "index.html"), "utf8");
  assert.match(app, /PIX_DRIVER/);
  assert.match(app, /CASH/);
  assert.match(app, /Pague o motorista direto/);
  assert.match(html, /Pix ao motorista ou dinheiro/);
  assert.doesNotMatch(app, /serão liberados em breve/);
  assert.doesNotMatch(html, /Nenhuma cobrança é feita agora/);
});
