"use strict";

const LOGO_WHITE = "/static/brand/nave-logo-white.svg";
const LOGO_DARK = "/static/brand/nave-logo-dark.svg";
const ICON = "/static/brand/nave-icon.svg";
const OG = "https://nave-whatsapp-backend.onrender.com/static/brand/nave-og.png";

function logoImg({ variant = "white", className = "nave-logo-img" } = {}) {
  const src = variant === "dark" ? LOGO_DARK : LOGO_WHITE;
  return `<img class="${className}" src="${src}" alt="NAVE" width="168" height="37">`;
}

function logoLink({ href = "/", tag = "", campaign = false } = {}) {
  const extra = campaign ? " data-campaign-link" : "";
  const tagHtml = tag ? `<span class="nave-brand-tag">${tag}</span>` : "";
  return `<a class="nave-logo" href="${href}" aria-label="NAVE"${extra}>${logoImg()}${tagHtml}</a>`;
}

module.exports = { LOGO_WHITE, LOGO_DARK, ICON, OG, logoImg, logoLink };
