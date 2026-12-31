"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("ativos oficiais da marca NAVE existem e o SVG branco traz o nome acessível", () => {
  for (const file of [
    "public/static/brand/nave-logo-white.svg",
    "public/static/brand/nave-logo-dark.svg",
    "public/static/brand/nave-icon.svg",
    "public/static/brand/nave-og.png",
    "public/static/brand/nave-logo-white.png",
    "public/static/brand/brand.css",
    "email/otp.html",
  ]) {
    assert.equal(fs.existsSync(path.join(root, file)), true, file);
  }
  const white = read("public/static/brand/nave-logo-white.svg");
  const dark = read("public/static/brand/nave-logo-dark.svg");
  const icon = read("public/static/brand/nave-icon.svg");
  assert.match(white, /aria-label="NAVE"/);
  assert.match(white, /fill="#ffffff"/);
  assert.match(white, /#3ec8f5/);
  assert.match(dark, /fill="#07101d"/);
  assert.match(icon, /#07101d/);
  assert.match(read("email/otp.html"), /nave-logo-white\.png/);
  assert.match(read("email/otp.html"), /alt="NAVE"/);
  assert.match(read("email/otp.html"), /\{\{ \.Token \}\}/);
});

test("cabeçalhos públicos usam o logo SVG compartilhado", () => {
  const pages = [
    "public/campanha/passageiros.html",
    "public/campanha/motoristas.html",
    "public/campanha/condicoes.html",
    "public/passageiro/index.html",
    "motorista.html",
    "driver-onboarding.html",
    "central.html",
    "public/privacidade.html",
    "public/exclusao-de-dados.html",
  ];
  for (const file of pages) {
    const html = read(file);
    assert.match(html, /\/static\/brand\/nave-logo-white\.svg/, file);
    assert.match(html, /alt="NAVE"/, file);
    assert.match(html, /\/static\/brand\/brand\.css/, file);
    assert.doesNotMatch(html, /class="lightning"|class="wordmark"|NAVE<span> ⚡<\/span>/, file);
  }
  const central = read("central.html");
  assert.match(central, /nave-logo-login/);
  const passenger = read("public/passageiro/index.html");
  const driverManifest = read("public/motorista-assets/app.webmanifest");
  const passengerManifest = read("public/passageiro/manifest.webmanifest");
  assert.match(passenger, /nave-icon-180\.png|icon-192\.png/);
  assert.match(passenger, /og:image/);
  assert.match(read("public/campanha/passageiros.html"), /nave-og\.png/);
  assert.match(driverManifest, /nave-icon\.svg|nave-192\.svg/);
  assert.match(passengerManifest, /icon-192\.png/);
  assert.match(read("public/passageiro/sw.js"), /nave-passenger-shell-v11/);
});
