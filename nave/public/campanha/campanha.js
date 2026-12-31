"use strict";
(() => {
  const keys = ["utm_source","utm_medium","utm_campaign","utm_content","utm_term","gclid","fbclid"];
  const stored = {};
  try {
    const saved = JSON.parse(sessionStorage.getItem("nave-campaign") || "{}");
    if (saved && typeof saved === "object") Object.assign(stored, saved);
  } catch {}
  const params = new URLSearchParams(location.search);
  for (const key of keys) {
    const value = params.get(key);
    if (value && value.length <= 180) stored[key] = value;
  }
  try { sessionStorage.setItem("nave-campaign", JSON.stringify(stored)); } catch {}

  function withCampaign(href) {
    const url = new URL(href, location.origin);
    for (const key of keys) if (stored[key]) url.searchParams.set(key, stored[key]);
    return url.pathname + url.search + url.hash;
  }

  for (const link of document.querySelectorAll("[data-campaign-link]")) {
    link.setAttribute("href", withCampaign(link.getAttribute("href")));
  }

  function loadScript(src) {
    const script = document.createElement("script");
    script.async = true;
    script.src = src;
    document.head.append(script);
  }

  const pending = [];
  let tagsReady = false;
  let googleReady = false;
  let metaReady = false;

  function campaignPayload(name) {
    const payload = { event_category: "campanha", event_label: name };
    for (const key of keys) if (stored[key]) payload[key] = stored[key];
    return payload;
  }

  function sendTrack(name) {
    const payload = campaignPayload(name);
    if (googleReady && typeof window.gtag === "function") window.gtag("event", name, payload);
    if (metaReady && typeof window.fbq === "function") window.fbq("trackCustom", name, payload);
  }

  function track(name) {
    if (!tagsReady) { pending.push(name); return; }
    sendTrack(name);
  }

  for (const link of document.querySelectorAll("[data-track]")) {
    link.addEventListener("click", (event) => {
      const name = link.getAttribute("data-track");
      if (!name || !link.href) return;
      event.preventDefault();
      track(name);
      const href = link.href;
      setTimeout(() => { location.href = href; }, 300);
    });
  }

  fetch("/campanha/config", { cache: "no-store" }).then((response) => response.json()).then((config) => {
    if (config.googleAdsId) {
      loadScript("https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(config.googleAdsId));
      window.dataLayer = window.dataLayer || [];
      window.gtag = function gtag(){ window.dataLayer.push(arguments); };
      window.gtag("js", new Date());
      window.gtag("config", config.googleAdsId);
      googleReady = true;
    }
    if (config.metaPixelId) {
      loadScript("https://connect.facebook.net/en_US/fbevents.js");
      window.fbq = window.fbq || function fbq(){ (window.fbq.q = window.fbq.q || []).push(arguments); };
      window.fbq("init", config.metaPixelId);
      window.fbq("track", "PageView");
      metaReady = true;
    }
    for (const notice of document.querySelectorAll("[data-launch-notice]")) {
      if (config.launchNoticeVisible === false) { notice.hidden = true; continue; }
      const label = config.launchLabel || "10/01";
      notice.hidden = false;
      const kind = notice.getAttribute("data-launch-notice");
      notice.textContent = kind === "passengers"
        ? "Passageiros a partir de " + label
        : "Lançamento em " + label + ". Crie sua conta agora e esteja pronto para pedir sua Nave.";
    }
    const whatsapp = document.querySelector("[data-whatsapp]");
    if (whatsapp && config.whatsapp) {
      const text = encodeURIComponent("Oi! Tenho uma dúvida sobre a NAVE.");
      whatsapp.href = "https://wa.me/" + config.whatsapp + "?text=" + text;
      whatsapp.hidden = false;
    }
    tagsReady = true;
    while (pending.length) sendTrack(pending.shift());
  }).catch(() => { tagsReady = true; });
})();
