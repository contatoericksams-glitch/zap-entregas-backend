"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { haversineMeters, estimateFromDistance, etaMinutes, progressPercent, ratingBadge, contactLinks, bannerFor, decodePolyline } = require("./ride-track");

test("distância curta em Toledo fica na ordem certa", () => {
  const meters = haversineMeters({ lat: -24.724, lng: -53.742 }, { lat: -24.730, lng: -53.742 });
  assert.ok(meters > 600 && meters < 800);
});

test("estimativa vira minutos de partida", () => {
  const estimate = estimateFromDistance(2500);
  assert.equal(estimate.source, "estimativa");
  assert.equal(etaMinutes(estimate.durationSeconds) >= 1, true);
  assert.equal(etaMinutes(20), 1);
  assert.equal(etaMinutes(150), 3);
});

test("barra de progresso acompanha a aproximação", () => {
  assert.equal(progressPercent(1000, 1000), 0);
  assert.equal(progressPercent(1000, 250), 75);
  assert.equal(progressPercent(1000, 0), 100);
});

test("motorista sem avaliação aparece como Novo", () => {
  assert.deepEqual(ratingBadge({ total: 0, average: null }), { label: "Novo", average: null, total: 0 });
  assert.equal(ratingBadge({ total: 4, average: 4.8 }).label, "4,8");
});

test("contato usa só o WhatsApp da NAVE", () => {
  const links = contactLinks("5545999999999", "ab12");
  assert.match(links.messageUrl, /^https:\/\/wa\.me\/5545999999999\?text=/);
  assert.equal(links.relay, true);
  assert.deepEqual(contactLinks("", "ab12"), { messageUrl: null, callUrl: null, relay: false });
  assert.equal(JSON.stringify(links).includes("driver"), false);
});

test("faixa muda na chegada e na viagem", () => {
  assert.equal(bannerFor("accepted", false, 5), "Partida em 5 min");
  assert.equal(bannerFor("arriving", false, 1), "A sua Nave chegou");
  assert.equal(bannerFor("in_progress", true, 8), "Viagem em andamento");
});

test("polyline do Google decodifica um ponto conhecido", () => {
  const points = decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
  assert.equal(points.length, 3);
  assert.ok(Math.abs(points[0].lat - 38.5) < 0.01);
});
