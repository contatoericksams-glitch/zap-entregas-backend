"use strict";

// Banco descartável. Não conecta no Supabase de produção.
const { PGlite } = require("@electric-sql/pglite");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const db = new PGlite();
const contact = "aaaaaaaa-1111-2222-3333-444444444444";
const driver = "bbbbbbbb-1111-2222-3333-444444444444";
const vehicle = "cccccccc-1111-2222-3333-444444444444";
const ride = "dddddddd-1111-2222-3333-444444444444";

(async () => {
  await db.exec(fs.readFileSync(path.join(__dirname, "tests/passenger-web-review/pglite-schema-fixture.sql"), "utf8"));
  const legacy = fs.readFileSync(path.join(__dirname, "migrations/20261222105000_commercial_dispatch.sql"), "utf8");
  const start = legacy.indexOf("create function public.nave_dispatch_commercial");
  const end = legacy.indexOf("create function public.nave_advance_commercial");
  await db.exec(legacy.slice(start, end));
  await db.query("insert into nave_wa_contacts(id, phone_e164) values ($1, '+5545999999999')", [contact]);
  await db.query("insert into driver_profiles values ($1, 'approved', true, true)", [driver]);
  await db.query("insert into vehicles values ($1, $2, 'approved', 'Marca', 'Modelo', 'ABC1D23')", [vehicle, driver]);
  await db.query("insert into nave_driver_presence values ($1, $2, clock_timestamp() + interval '10 minutes')", [driver, vehicle]);
  await db.query(`insert into nave_wa_ride_requests(
      id, passenger_contact_id, pickup_label, destination_label,
      pickup_google_place_id, destination_google_place_id,
      pickup_google_confirmed_id, destination_google_confirmed_id,
      pickup_confirmed_at, destination_confirmed_at,
      fare_quote_cents, route_distance_m, route_duration_s,
      commercial_quote_until, quote_is_test_only, status, requested_payment_method
    ) values (
      $1, $2, 'Rodoviária de Toledo', 'Shopping Panambi',
      'ChIJA7ZLE_aV85QRO4BLtWvSyj8', 'ChIJfTYoE4yV85QRg_frJ70bb38',
      'ChIJA7ZLE_aV85QRO4BLtWvSyj8', 'ChIJfTYoE4yV85QRg_frJ70bb38',
      clock_timestamp(), clock_timestamp(),
      518, 647, 183,
      clock_timestamp() + interval '10 minutes', true, 'draft', 'PIX'
    )`, [ride, contact]);

  const before = await db.query("select nave_dispatch_commercial($1, $2) as st", [contact, ride]);
  assert.equal(before.rows[0].st, "invalid");

  await db.exec(fs.readFileSync(path.join(__dirname, "migrations/20261230120000_whatsapp_google_commercial_dispatch.sql"), "utf8"));
  const after = await db.query("select nave_dispatch_commercial($1, $2) as st", [contact, ride]);
  assert.equal(after.rows[0].st, "sent");
  const saved = await db.query("select status, quote_is_test_only, pickup_lat, destination_lat from nave_wa_ride_requests where id=$1", [ride]);
  assert.equal(saved.rows[0].status, "dispatching");
  assert.equal(saved.rows[0].quote_is_test_only, false);
  assert.equal(saved.rows[0].pickup_lat, null);
  assert.equal(saved.rows[0].destination_lat, null);
  console.log("google commercial dispatch pglite ok");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
