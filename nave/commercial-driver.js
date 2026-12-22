"use strict";

const path = require("node:path");
const { createClient } = require("@supabase/supabase-js");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const timed = (query) => query.abortSignal(AbortSignal.timeout(8000));
const limitedFetch = (input, init = {}) => fetch(input, {
  ...init, signal: init.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(8000)])
    : AbortSignal.timeout(8000),
});

function mountCommercialDriver(app, db, env = process.env) {
  const enabled = () => env.NAVE_COMMERCIAL_DRIVER_ACCEPTANCE === "true" && db;
  const read = (result) => {
    if (result.error) throw result.error;
    return result.data;
  };
  const eligible = (p) => p?.status === "approved" && p.ear_verified && p.background_check_verified;
  const profile = (id) => timed(db.from("driver_profiles")
    .select("driver_code,status,ear_verified,background_check_verified").eq("user_id", id).maybeSingle());
  const protect = (fn) => async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!enabled()) return res.sendStatus(404);
    const token = /^Bearer ([^\s]{1,4096})$/i.exec(req.get("authorization") || "")?.[1];
    if (!token) return res.sendStatus(401);
    try {
      const auth = await db.auth.getUser(token);
      if (auth.error || !auth.data?.user?.id || auth.data.user.is_anonymous) {
        const status = auth.error?.status;
        return res.sendStatus(status && (status >= 500 || status === 429) ? 503 : 401);
      }
      return await fn(req, res, auth.data.user.id);
    } catch {
      console.error("NAVE driver operation unavailable");
      return res.sendStatus(503);
    }
  };

  app.get("/motorista", (req, res) => {
    if (!enabled()) return res.sendStatus(404);
    res.set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    if (req.path === "/motorista") return res.redirect(308,"/motorista/");
    return res.sendFile(path.join(__dirname, "motorista.html"));
  });

  app.get("/motorista/sw.js", (_req, res) => {
    if (!enabled()) return res.sendStatus(404);
    res.set("Cache-Control", "no-cache");
    return res.sendFile(path.join(__dirname, "motorista-sw.js"));
  });

  app.post("/api/motorista/sessao", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!enabled()) return res.sendStatus(404);
    const key = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
    if (!env.SUPABASE_URL || !key) return res.sendStatus(503);
    const {email, password} = req.body || {};
    if (!req.is("application/json") || typeof email !== "string" || typeof password !== "string" ||
        email.trim().length > 254 || !email.includes("@") || !password.length || password.length > 1024) return res.sendStatus(400);
    try {
      // A fresh public client per sign-in; do not attach user sessions to the service client.
      const auth = createClient(env.SUPABASE_URL, key, {
        auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
        global:{fetch:limitedFetch},
      });
      const {data, error} = await auth.auth.signInWithPassword({email:email.trim(),password});
      if (error || !data?.session?.access_token || !data.user?.id || data.user.is_anonymous) {
        const status = error?.status;
        return res.sendStatus(status === 429 ? 429 : status >= 500 ? 503 : 401);
      }
      if (!eligible(read(await profile(data.user.id)))) return res.sendStatus(403);
      return res.json({accessToken:data.session.access_token});
    } catch {
      console.error("NAVE driver sign-in unavailable");
      return res.sendStatus(503);
    }
  });

  app.get("/api/motorista/painel", protect(async (_req, res, id) => {
    const p = read(await profile(id));
    if (!eligible(p)) return res.sendStatus(403);
    const now = new Date().toISOString();
    const [vehicleRows, offerRows, activeRide] = await Promise.all([
      timed(db.from("vehicles").select("id,make,model,plate").eq("driver_id",id).eq("status","approved").order("created_at").limit(20)),
      timed(db.from("nave_wa_driver_offers")
        .select("id,expires_at,ride:nave_wa_ride_requests!inner(fare_quote_cents,route_distance_m,route_duration_s)")
        .eq("driver_id",id).eq("status","pending").gt("expires_at",now)
        .eq("ride.status","dispatching").eq("ride.quote_is_test_only",false)
        .order("expires_at").limit(20)),
      timed(db.from("nave_wa_ride_requests")
        .select("id,status,pickup_label,destination_label,fare_quote_cents")
        .eq("accepted_driver_id",id).eq("quote_is_test_only",false)
        .in("status",["accepted","arriving","in_progress"]).maybeSingle()),
    ]);
    return res.json({driverCode:p.driver_code,vehicles:read(vehicleRows),offers:read(offerRows),ride:read(activeRide)});
  }));

  app.post("/api/motorista/ofertas/:id/aceitar", protect(async (req, res, id) => {
    if (!UUID.test(req.params.id) || typeof req.body?.vehicleId !== "string" ||
        !UUID.test(req.body.vehicleId)) return res.sendStatus(400);
    const data = read(await timed(db.rpc("nave_accept_commercial_offer", {
      p_offer_id:req.params.id,p_driver_id:id,p_vehicle_id:req.body.vehicleId,
    })));
    if (!data) return res.status(409).json({error:"Oferta indisponível ou cadastro não aprovado."});
    return res.json({rideId:data,status:"accepted"});
  }));
}

module.exports = { mountCommercialDriver };
