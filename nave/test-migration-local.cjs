"use strict";

// Run only against an embedded, in-memory PostgreSQL. No DATABASE_URL is read.
// Pass require.resolve("@electric-sql/pglite") from a separate test folder.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

(async () => {
  const modulePath = process.argv[2];
  if (!modulePath || !path.isAbsolute(modulePath)) throw Error("Pass an absolute PGlite module path");
  const { PGlite } = await import(pathToFileURL(modulePath).href);
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE public.nave_wa_ride_requests (
      id integer PRIMARY KEY,
      route_distance_m integer
    );
    INSERT INTO public.nave_wa_ride_requests VALUES (1, 45100), (2, NULL);`);
    const sql = readFileSync(path.join(__dirname,"migrations/confirmacao-pinos-piloto.sql"),"utf8");
    await db.exec(sql);
    await db.exec(sql);
    const query = () => db.query(`SELECT * FROM public.nave_wa_ride_requests ORDER BY id`);
    assert.deepEqual((await query()).rows, [
      { id:1, route_distance_m:45100, pickup_confirmed_at:null, destination_confirmed_at:null },
      { id:2, route_distance_m:null, pickup_confirmed_at:null, destination_confirmed_at:null },
    ]);
    const type = await db.query(`SELECT data_type FROM information_schema.columns
      WHERE table_schema='public' AND table_name='nave_wa_ride_requests'
      AND column_name IN ('pickup_confirmed_at','destination_confirmed_at')`);
    assert.deepEqual(type.rows.map(r=>r.data_type),["timestamp with time zone","timestamp with time zone"]);
    await db.query(`UPDATE public.nave_wa_ride_requests SET pickup_confirmed_at=$1,
      destination_confirmed_at=$2, route_distance_m=3915 WHERE id=2`,
      ["2026-12-19T12:00:00Z","2026-12-19T12:01:00Z"]);
    const rows = (await query()).rows;
    assert.equal(rows[0].pickup_confirmed_at,null);
    assert.equal(rows[0].destination_confirmed_at,null);
    assert.equal(rows[1].pickup_confirmed_at.toISOString(),"2026-12-19T12:00:00.000Z");
    assert.equal(rows[1].destination_confirmed_at.toISOString(),"2026-12-19T12:01:00.000Z");
    assert.equal(rows[1].route_distance_m,3915);
    console.log("Migration works on isolated PostgreSQL: idempotent; existing rows remain unconfirmed; both timestamps persist.");
  } finally {
    await db.close();
  }
})().catch(err=>{console.error(err);process.exitCode=1});
