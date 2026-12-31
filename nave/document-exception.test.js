"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { defaultExpiry, maxExpiry, validReason, validExpiry, missingDocuments, expiryInstant } = require("./document-exception");

test("exceção documental exige motivo e prazo de até 90 dias", () => {
  const now = new Date("2026-12-31T15:00:00Z");
  assert.equal(defaultExpiry(now), "2027-01-30");
  assert.equal(maxExpiry(now), "2027-03-31");
  assert.equal(validReason("curto"), false);
  assert.equal(validReason("Liberação temporária para operar"), true);
  assert.equal(validExpiry("2027-01-30", now), true);
  assert.equal(validExpiry("2027-03-31", now), true);
  assert.equal(validExpiry("2027-04-01", now), false);
  assert.equal(validExpiry("2026-12-31", now), false);
  assert.match(expiryInstant("2027-01-30"), /^2027-01-31T02:59:59/);
});

test("lista documentos faltantes e destaca o seguro APP", () => {
  const missing = missingDocuments([
    { type: "cnh_ear", document: { review_status: "approved" } },
    { type: "passenger_accident_insurance", document: null },
    { type: "driver_photo", document: { review_status: "pending" } },
  ]);
  assert.deepEqual(missing, ["passenger_accident_insurance", "driver_photo"]);
});

test("migração da exceção troca a elegibilidade do despacho", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const sql = fs.readFileSync(path.join(__dirname, "migrations", "20261231230000_document_exception.sql"), "utf8");
  assert.match(sql, /is_master/);
  assert.match(sql, /nave_driver_release_ok/);
  assert.match(sql, /nave_driver_exception_active/);
  assert.match(sql, /expires_at > clock_timestamp\(\)/);
  const central = fs.readFileSync(path.join(__dirname, "central-app.js"), "utf8");
  const page = fs.readFileSync(path.join(__dirname, "central.html"), "utf8");
  assert.match(central, /Aprovar como administrador master/);
  assert.match(page, /Seguro APP/);
  assert.match(central, /Revogar exceção/);
  const driver = fs.readFileSync(path.join(__dirname, "public", "motorista-assets", "app.js"), "utf8");
  assert.match(driver, /Envie os documentos pendentes até/);
});
