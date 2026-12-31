"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { publicCampaignConfig } = require("./campaign");

test("IDs de anúncio só saem quando o formato é válido", () => {
  assert.deepEqual(publicCampaignConfig({
    NAVE_GOOGLE_ADS_ID: "AW-123456789",
    NAVE_META_PIXEL_ID: "1234567890",
    NAVE_PUBLIC_WHATSAPP_E164: "5545999999999",
  }), {
    googleAdsId: "AW-123456789",
    metaPixelId: "1234567890",
    whatsapp: "5545999999999",
  });
});

test("valor inválido não vaza para a página", () => {
  assert.deepEqual(publicCampaignConfig({
    NAVE_GOOGLE_ADS_ID: "UA-1",
    NAVE_META_PIXEL_ID: "abc",
    NAVE_PUBLIC_WHATSAPP_E164: "+55 45",
  }), { googleAdsId: "", metaPixelId: "", whatsapp: "" });
});

test("páginas de campanha existem e não trazem ID fixo", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  for (const file of ["motoristas.html", "passageiros.html", "campanha.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "public", "campanha", file), "utf8");
    assert.doesNotMatch(src, /AW-\d+/);
    assert.doesNotMatch(src, /fbq\('init',\s*'\d+'/);
  }
  const driver = fs.readFileSync(path.join(__dirname, "public", "campanha", "motoristas.html"), "utf8");
  const passenger = fs.readFileSync(path.join(__dirname, "public", "campanha", "passageiros.html"), "utf8");
  assert.match(driver, /\/motorista\/inscricao\//);
  assert.match(passenger, /\/passageiro\//);
  assert.match(passenger, /data-whatsapp/);
  assert.match(passenger, /data-track="passenger_app"/);
  assert.match(passenger, /data-track="passenger_support"/);
  assert.match(passenger, /Dúvidas\? Fale com a NAVE no WhatsApp/);
  assert.doesNotMatch(passenger, /pedir uma viagem|Chamar no WhatsApp|ou chame no WhatsApp/);
  assert.match(driver, /20 vagas de taxa zero por dia: fique 6h online e concorra à taxa zero no dia seguinte\. Taxa normal: 15%\./);
  assert.doesNotMatch(driver, /vagas restantes|motorista fundador/);
  assert.match(driver, /data-track="driver_signup"/);
  assert.match(driver, /\/motorista\/inscricao\//);
  const script = fs.readFileSync(path.join(__dirname, "public", "campanha", "campanha.js"), "utf8");
  assert.match(script, /passenger_app|data-track/);
  assert.match(script, /trackCustom/);
  assert.match(script, /gtag\("event"/);
  assert.match(script, /Tenho uma dúvida sobre a NAVE/);
  assert.doesNotMatch(script, /Quero pedir uma viagem/);
});
