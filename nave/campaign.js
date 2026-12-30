"use strict";

function publicCampaignConfig(env = process.env) {
  const googleAdsId = /^AW-\d{6,16}$/.test(env.NAVE_GOOGLE_ADS_ID || "") ? env.NAVE_GOOGLE_ADS_ID : "";
  const metaPixelId = /^\d{5,20}$/.test(env.NAVE_META_PIXEL_ID || "") ? env.NAVE_META_PIXEL_ID : "";
  const whatsapp = /^\d{10,15}$/.test(env.NAVE_PUBLIC_WHATSAPP_E164 || "") ? env.NAVE_PUBLIC_WHATSAPP_E164 : "";
  return { googleAdsId, metaPixelId, whatsapp };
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
}

module.exports = { publicCampaignConfig, mountCampaign };
