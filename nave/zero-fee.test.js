"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  saoPauloDay,
  shiftDay,
  onlineSecondsForDay,
  isEligible,
  selectZeroFeeSlots,
  feePercent,
} = require("./zero-fee");

test("o dia vira à meia-noite de America/Sao_Paulo", () => {
  assert.equal(saoPauloDay(new Date("2026-12-31T02:59:59Z")), "2026-12-30");
  assert.equal(saoPauloDay(new Date("2026-12-31T03:00:00Z")), "2026-12-31");
  assert.equal(shiftDay("2026-12-31", -1), "2026-12-30");
});

test("seis horas exatas no dia anterior tornam o motorista elegível", () => {
  assert.equal(isEligible(6 * 3600 - 1, 6), false);
  assert.equal(isEligible(6 * 3600, 6), true);
  assert.equal(isEligible(6 * 3600 + 1, 6), true);
});

test("sessão que atravessa a meia-noite conta em cada dia", () => {
  const sessions = [{
    startedAt: "2026-12-31T02:00:00Z",
    lastHeartbeatAt: "2026-12-31T04:00:00Z",
    endedAt: "2026-12-31T04:00:00Z",
  }];
  assert.equal(onlineSecondsForDay(sessions, "2026-12-30", new Date("2026-12-31T05:00:00Z")), 3600);
  assert.equal(onlineSecondsForDay(sessions, "2026-12-31", new Date("2026-12-31T05:00:00Z")), 3600);
});

test("sessão sem sinal há mais de dois minutos termina no último heartbeat", () => {
  const sessions = [{
    startedAt: "2026-12-31T12:00:00Z",
    lastHeartbeatAt: "2026-12-31T12:10:00Z",
    endedAt: null,
  }];
  assert.equal(onlineSecondsForDay(sessions, "2026-12-31", new Date("2026-12-31T12:13:00Z")), 600);
});

function driver(id, extra) {
  return {
    id,
    eligible: true,
    previousOnlineSeconds: 6 * 3600,
    lastZeroFeeDay: null,
    approvedAt: "2026-01-01T00:00:00Z",
    ...extra,
  };
}

test("só entram os elegíveis e no máximo o número de vagas", () => {
  const candidates = [
    driver("a", { eligible: false, previousOnlineSeconds: 100 }),
    ...Array.from({ length: 22 }, (_, index) => driver("d" + String(index).padStart(2, "0"))),
  ];
  const chosen = selectZeroFeeSlots(candidates, 20);
  assert.equal(chosen.length, 20);
  assert.equal(chosen.some((row) => row.id === "a"), false);
});

test("quem nunca teve taxa zero passa na frente de quem teve mais recentemente", () => {
  const chosen = selectZeroFeeSlots([
    driver("recente", { lastZeroFeeDay: "2026-12-30" }),
    driver("antigo", { lastZeroFeeDay: "2026-12-20" }),
    driver("nunca", { lastZeroFeeDay: null }),
  ], 2);
  assert.deepEqual(chosen.map((row) => row.id), ["nunca", "antigo"]);
});

test("no empate de rodízio, mais horas no dia anterior vêm primeiro", () => {
  const chosen = selectZeroFeeSlots([
    driver("menos", { lastZeroFeeDay: "2026-12-10", previousOnlineSeconds: 7 * 3600 }),
    driver("mais", { lastZeroFeeDay: "2026-12-10", previousOnlineSeconds: 8 * 3600 }),
  ], 1);
  assert.equal(chosen[0].id, "mais");
});

test("no empate de horas, a aprovação mais antiga vem primeiro", () => {
  const chosen = selectZeroFeeSlots([
    driver("depois", { approvedAt: "2026-06-02T00:00:00Z" }),
    driver("antes", { approvedAt: "2026-06-01T00:00:00Z" }),
  ], 1);
  assert.equal(chosen[0].id, "antes");
});

test("com o programa desligado a taxa do dia é 15%", () => {
  assert.equal(feePercent({ programEnabled: false, assigned: true }), 15);
  assert.equal(feePercent({ programEnabled: true, assigned: true }), 0);
  assert.equal(feePercent({ programEnabled: true, assigned: false }), 15);
});
