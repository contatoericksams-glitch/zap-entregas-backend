"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { publicCampaignConfig, publicLaunchNotice } = require("./campaign");

test("IDs de anúncio só saem quando o formato é válido", () => {
  assert.deepEqual(publicCampaignConfig({
    NAVE_GOOGLE_ADS_ID: "AW-123456789",
    NAVE_META_PIXEL_ID: "1234567890",
    NAVE_PUBLIC_WHATSAPP_E164: "5545999999999",
  }, new Date("2026-12-31T15:00:00Z")), {
    googleAdsId: "AW-123456789",
    metaPixelId: "1234567890",
    whatsapp: "5545999999999",
    launchDate: "2027-01-10",
    launchLabel: "10/01",
    launchNoticeVisible: true,
  });
});

test("valor inválido não vaza para a página", () => {
  assert.deepEqual(publicCampaignConfig({
    NAVE_GOOGLE_ADS_ID: "UA-1",
    NAVE_META_PIXEL_ID: "abc",
    NAVE_PUBLIC_WHATSAPP_E164: "+55 45",
  }, new Date("2026-12-31T15:00:00Z")), { googleAdsId: "", metaPixelId: "", whatsapp: "", launchDate: "2027-01-10", launchLabel: "10/01", launchNoticeVisible: true });
});

test("aviso de lançamento usa a data configurada e some depois dela", () => {
  assert.deepEqual(publicLaunchNotice({}, new Date("2027-01-10T15:00:00Z")), {
    launchDate: "2027-01-10", launchLabel: "10/01", launchNoticeVisible: true,
  });
  assert.equal(publicLaunchNotice({}, new Date("2027-01-11T03:00:00Z")).launchNoticeVisible, false);
  assert.equal(publicLaunchNotice({ NAVE_PUBLIC_LAUNCH_DATE: "2027-02-01" }, new Date("2027-01-20T12:00:00Z")).launchLabel, "01/02");
  assert.equal(publicLaunchNotice({ NAVE_PUBLIC_LAUNCH_DATE: "amanha" }).launchDate, "2027-01-10");
  assert.equal(publicLaunchNotice({ NAVE_PUBLIC_LAUNCH_DATE: "2027-01-10" }, new Date("2026-12-31T15:00:00Z")).launchLabel, "10/01");
});

test("páginas de campanha existem e não trazem ID fixo", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  for (const file of ["motoristas.html", "passageiros.html", "condicoes.html", "campanha.js"]) {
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
  assert.match(driver, /NAVE — Inscrições abertas para Motorista Primeira Classe/);
  assert.match(driver, /TAXA ZERO — 20 vagas por dia\*/);
  assert.match(driver, /\*Consulte as condições/);
  assert.match(driver, /Passageiros a partir de 10\/01/);
  assert.match(driver, /Condições da taxa zero/);
  assert.match(driver, /\/campanha\/motoristas\/condicoes/);
  assert.doesNotMatch(driver, /6h online|Taxa normal: 15%|rodízio/);
  assert.match(passenger, /Lançamento em 10\/01\. Crie sua conta agora e esteja pronto para pedir sua Nave\./);
  const conditions = fs.readFileSync(path.join(__dirname, "public", "campanha", "condicoes.html"), "utf8");
  assert.match(conditions, /20 vagas de taxa zero por dia/);
  assert.match(conditions, /pelo menos 6 horas online no dia anterior/);
  assert.match(conditions, /há mais tempo sem taxa zero/);
  assert.match(conditions, /diária é R\$ 20,00/);
  assert.doesNotMatch(conditions, /15%/);
  assert.match(conditions, /tempo indeterminado/);
  assert.match(conditions, /aviso prévio/);
  assert.match(conditions, /não são garantidas/);
  assert.doesNotMatch(driver, /vagas restantes|motorista fundador|primeiros 20/);
  assert.match(driver, /data-track="driver_signup"/);
  assert.match(driver, /\/motorista\/inscricao\//);
  const script = fs.readFileSync(path.join(__dirname, "public", "campanha", "campanha.js"), "utf8");
  assert.match(script, /passenger_app|data-track/);
  assert.match(script, /trackCustom/);
  assert.match(script, /gtag\("event"/);
  assert.match(script, /Tenho uma dúvida sobre a NAVE/);
  assert.match(script, /Passageiros a partir de /);
  assert.doesNotMatch(script, /Quero pedir uma viagem/);
  const onboarding = fs.readFileSync(path.join(__dirname, "driver-onboarding.html"), "utf8");
  const driverApp = fs.readFileSync(path.join(__dirname, "motorista.html"), "utf8");
  for (const src of [onboarding, driverApp]) {
    assert.match(src, /Condições da taxa zero/);
    assert.match(src, /20 vagas de taxa zero por dia/);
    assert.match(src, /pelo menos 6 horas online no dia anterior/);
    assert.match(src, /há mais tempo sem taxa zero/);
    assert.match(src, /diária é R\$ 20,00/);
    assert.doesNotMatch(src, /15%/);
    assert.match(src, /tempo indeterminado/);
    assert.match(src, /aviso prévio/);
    assert.match(src, /não são garantidas/);
    assert.match(src, /\/campanha\/motoristas\/condicoes/);
  }
});
