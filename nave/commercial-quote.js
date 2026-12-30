"use strict";

// Um ponto serve para despacho se foi confirmado por Place ID ou por coordenada própria.
// Coordenada vinda só do Google não entra aqui: o fluxo grava Place ID e deixa lat/lng nulos.
function pointLocated(point) {
  if (!point || typeof point !== "object") return false;
  if (typeof point.placeId === "string" && /^[-\w]{6,160}$/.test(point.placeId)) return true;
  return Number.isFinite(point.lat) && Number.isFinite(point.lng);
}

function commercialQuoteEligible({ pickup, destination, dispatchEnabled, driverAcceptance, paymentReady } = {}) {
  return dispatchEnabled === true
    && driverAcceptance === true
    && paymentReady === true
    && pointLocated(pickup)
    && pointLocated(destination);
}

module.exports = { pointLocated, commercialQuoteEligible };
