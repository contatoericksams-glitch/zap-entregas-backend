"use strict";

function launchDate(env = process.env) {
  return /^\d{4}-\d{2}-\d{2}$/.test(env.NAVE_PUBLIC_LAUNCH_DATE || "") ? env.NAVE_PUBLIC_LAUNCH_DATE : "2027-01-10";
}

function saoPauloDay(instant = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

function launchLabel(date) {
  const [, month, day] = date.split("-");
  return day + "/" + month;
}

function publicLaunchNotice(env = process.env, now = new Date()) {
  const date = launchDate(env);
  return {
    launchDate: date,
    launchLabel: launchLabel(date),
    launchNoticeVisible: saoPauloDay(now) <= date,
  };
}

function publicCampaignConfig(env = process.env, now = new Date()) {
  const googleAdsId = /^AW-\d{6,16}$/.test(env.NAVE_GOOGLE_ADS_ID || "") ? env.NAVE_GOOGLE_ADS_ID : "";
  const metaPixelId = /^\d{5,20}$/.test(env.NAVE_META_PIXEL_ID || "") ? env.NAVE_META_PIXEL_ID : "";
  const whatsapp = /^\d{10,15}$/.test(env.NAVE_PUBLIC_WHATSAPP_E164 || "") ? env.NAVE_PUBLIC_WHATSAPP_E164 : "";
  return { googleAdsId, metaPixelId, whatsapp, ...publicLaunchNotice(env, now) };
}

function mountCampaign(app, env = process.env) {
  app.get("/campanha/config", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(publicCampaignConfig(env));
  });
  app.get(["/campanha/motoristas", "/campanha/motoristas/"], (_req, res) => {
    res.sendFile(require("node:path").join(__dirname, "public", "campanha", "motoristas.html"));
  });
  app.get(["/campanha/passageiros", "/campanha/passageiros/"], (_req, res) => {
    res.sendFile(require("node:path").join(__dirname, "public", "campanha", "passageiros.html"));
  });
  app.get(["/campanha/motoristas/condicoes", "/campanha/motoristas/condicoes/"], (_req, res) => {
    res.sendFile(require("node:path").join(__dirname, "public", "campanha", "condicoes.html"));
  });
}

module.exports = { publicCampaignConfig, publicLaunchNotice, mountCampaign };
