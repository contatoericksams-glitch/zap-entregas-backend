"use strict";

const REQUIRED = [
  "driver_photo",
  "cnh_ear",
  "vehicle_registration",
  "background_state",
  "background_federal",
  "inss_contribution",
  "residence_proof",
  "passenger_accident_insurance",
  "municipal_driver_registration",
];

function saoPauloDay(instant = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

function addDays(day, days) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
}

function defaultExpiry(now = new Date()) {
  return addDays(saoPauloDay(now), 30);
}

function maxExpiry(now = new Date()) {
  return addDays(saoPauloDay(now), 90);
}

function expiryInstant(day) {
  return new Date(day + "T23:59:59.999-03:00").toISOString();
}

function validReason(reason) {
  return typeof reason === "string" && reason.trim().length >= 8 && reason.trim().length <= 280;
}

function validExpiry(day, now = new Date()) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const today = saoPauloDay(now);
  return day > today && day <= maxExpiry(now);
}

function missingDocuments(required) {
  return (required || []).filter((item) => item.document?.review_status !== "approved").map((item) => item.type || item);
}

function labelDate(iso) {
  const day = saoPauloDay(new Date(iso));
  const [, month, date] = day.split("-");
  return date + "/" + month;
}

module.exports = { REQUIRED, saoPauloDay, defaultExpiry, maxExpiry, expiryInstant, validReason, validExpiry, missingDocuments, labelDate };
