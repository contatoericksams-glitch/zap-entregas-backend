"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { commercialQuoteEligible, pointLocated } = require("./commercial-quote");

const ready = {
  dispatchEnabled: true,
  driverAcceptance: true,
  paymentReady: true,
};

test("cotação Google confirmada pode virar corrida comercial", () => {
  assert.equal(commercialQuoteEligible({
    ...ready,
    pickup: { placeId: "ChIJA7ZLE_aV85QRO4BLtWvSyj8", label: "Rodoviária" },
    destination: { placeId: "ChIJfTYoE4yV85QRg_frJ70bb38", label: "Shopping" },
  }), true);
});

test("cotação mista com pino próprio e Place ID também pode ser comercial", () => {
  assert.equal(commercialQuoteEligible({
    ...ready,
    pickup: { lat: -24.724, lng: -53.742, label: "Localização enviada" },
    destination: { placeId: "ChIJfTYoE4yV85QRg_frJ70bb38", label: "Shopping" },
  }), true);
});

test("sem pagamento pronto a cotação continua só estimativa", () => {
  assert.equal(commercialQuoteEligible({
    ...ready,
    paymentReady: false,
    pickup: { placeId: "ChIJA7ZLE_aV85QRO4BLtWvSyj8" },
    destination: { placeId: "ChIJfTYoE4yV85QRg_frJ70bb38" },
  }), false);
});

test("ponto sem Place ID e sem coordenada não despacha", () => {
  assert.equal(pointLocated({ label: "Centro" }), false);
  assert.equal(commercialQuoteEligible({
    ...ready,
    pickup: { label: "Centro" },
    destination: { placeId: "ChIJfTYoE4yV85QRg_frJ70bb38" },
  }), false);
});

test("fluxo WhatsApp não bloqueia mais cotação Google só por usar Place ID", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "flow.js"), "utf8");
  assert.match(src, /commercialQuoteEligible/);
  assert.doesNotMatch(src, /commercial = !usesGoogle/);
  assert.match(src, /route_distance_m:\(usesGoogle&&!commercial\)\?null:route\.distance/);
});
