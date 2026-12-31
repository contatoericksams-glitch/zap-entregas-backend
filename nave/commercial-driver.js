"use strict";

const path = require("node:path");
const {googleNavigationLink}=require("./google-route");
const { mountDriverDocuments, canSubmit } = require("./driver-documents");
const { mountDriverRecovery } = require("./driver-recovery");
const { mountDriverPin } = require("./driver-pin");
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
  mountDriverRecovery(app, () => enabled() && env.NAVE_DRIVER_PIN !== "true", env);
  mountDriverPin(app, db, enabled, env);
  mountDriverDocuments(app, db, enabled, env);
  const read = (result) => {
    if (result.error) throw result.error;
    return result.data;
  };
  const eligible = (p) => p?.status === "approved" && p.ear_verified && p.background_check_verified;
  const profile = (id) => timed(db.from("driver_profiles")
    .select("driver_code,status,ear_verified,background_check_verified,pix_key").eq("user_id", id).maybeSingle());
  async function releaseOk(id, p) {
    if (eligible(p)) return true;
    try { return read(await timed(db.rpc("nave_driver_release_ok", { p_driver: id }))) === true; }
    catch { return false; }
  }
  async function exceptionUntil(id) {
    try {
      const row = read(await timed(db.from("nave_driver_document_exceptions").select("expires_at,revoked_at").eq("driver_id", id).is("revoked_at", null).maybeSingle()));
      return row && Date.parse(row.expires_at) > Date.now() ? row.expires_at : null;
    } catch { return null; }
  }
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
    if (!enabled() || env.NAVE_DRIVER_PIN === "true") return res.sendStatus(404);
    const key = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
    if (!env.SUPABASE_URL || !key || !env.NAVE_SUPABASE_AUTH_HOST) return res.sendStatus(503);
    const {email, password} = req.body || {};
    if (!req.is("application/json") || typeof email !== "string" || typeof password !== "string" ||
        email.trim().length > 254 || !email.includes("@") || !password.length || password.length > 1024) return res.sendStatus(400);
    try {
      const endpoint = new URL(env.SUPABASE_URL);
      if (endpoint.protocol !== "https:" || endpoint.hostname !== env.NAVE_SUPABASE_AUTH_HOST) return res.sendStatus(503);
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
      const p = read(await profile(data.user.id));
      if (eligible(p)) return res.json({accessToken:data.session.access_token,mode:"driver"});
      if (data.user.email_confirmed_at && canSubmit(p?.status)) {
        return res.json({accessToken:data.session.access_token,mode:"documents"});
      }
      return res.sendStatus(403);
    } catch {
      console.error("NAVE driver sign-in unavailable");
      return res.sendStatus(503);
    }
  });

  app.get("/api/motorista/painel", protect(async (_req, res, id) => {
    const p = read(await profile(id));
    if (!await releaseOk(id, p)) return res.sendStatus(403);
    const now = new Date().toISOString();
    const [vehicleRows, offerRows, activeRide] = await Promise.all([
      timed(db.from("vehicles").select("id,make,model,plate").eq("driver_id",id).eq("status","approved").order("created_at").limit(20)),
      timed(db.from("nave_wa_driver_offers")
        .select("id,expires_at,ride:nave_wa_ride_requests!inner(fare_quote_cents,route_distance_m,route_duration_s)")
        .eq("driver_id",id).eq("status","pending").gt("expires_at",now)
        .eq("ride.status","dispatching").eq("ride.quote_is_test_only",false)
        .order("expires_at").limit(20)),
      timed(db.from("nave_wa_ride_requests")
        .select("id,status,pickup_label,destination_label,fare_quote_cents,requested_payment_method,web_passenger_id,pickup_google_confirmed_id,destination_google_confirmed_id")
        .eq("accepted_driver_id",id).eq("quote_is_test_only",false)
        .in("status",["accepted","arriving","in_progress"]).maybeSingle()),
    ]);
    let ride=read(activeRide);
    if(!ride){
      const done=read(await timed(db.from("nave_wa_ride_requests")
        .select("id,status,pickup_label,destination_label,fare_quote_cents,requested_payment_method,updated_at")
        .eq("accepted_driver_id",id).eq("quote_is_test_only",false).eq("status","completed")
        .order("updated_at",{ascending:false}).limit(1).maybeSingle()));
      if(done&&["PIX_DRIVER","CASH"].includes(done.requested_payment_method)){
        const paid=read(await timed(db.rpc("nave_direct_payment_confirmed",{p_ride:done.id})))===true;
        if(!paid)ride=done;
      }
    }
    if(ride){
      ride.paymentConfirmed=true;
      ride.directPaymentConfirmed=ride.status==="completed"
        ? read(await timed(db.rpc("nave_direct_payment_confirmed",{p_ride:ride.id})))===true
        : false;
      if(ride.pickup_google_confirmed_id&&ride.destination_google_confirmed_id){
        ride.pickupNavigation=googleNavigationLink({placeId:ride.pickup_google_confirmed_id});
        ride.destinationNavigation=googleNavigationLink({placeId:ride.destination_google_confirmed_id});
      }
      delete ride.web_passenger_id;delete ride.pickup_google_confirmed_id;delete ride.destination_google_confirmed_id;
    }
    const webConsentEnabled=env.NAVE_PASSENGER_WEB_COMMERCIAL==="true";
    const photoConsent=webConsentEnabled?Boolean(read(await timed(db.from("nave_web_driver_photo_consent").select("driver_id").eq("driver_id",id).maybeSingle()))):false;
    let fee=null;
    try{fee=read(await timed(db.rpc("nave_driver_fee_status",{p_driver:id})));}catch{fee=null;}
    return res.json({webConsentEnabled,photoConsent,paymentAvailable:true,directPay:true,tripGpsEnabled:env.NAVE_COMMERCIAL_TRIP_GPS === "true",dispatchEnabled:env.NAVE_COMMERCIAL_DISPATCH === 'true',driverCode:p.driver_code,pixKey:p.pix_key||"",vehicles:read(vehicleRows),offers:read(offerRows),ride,fee,exceptionUntil:await exceptionUntil(id)});
  }));

  app.post("/api/motorista/consentimento-foto-web",protect(async(req,res,id)=>{
    if(env.NAVE_PASSENGER_WEB_COMMERCIAL!=="true"||req.get("origin")!=="https://nave-whatsapp-backend.onrender.com"||!req.is("application/json")||typeof req.body?.consent!=="boolean")return res.sendStatus(403);
    if(!await releaseOk(id, read(await profile(id))))return res.sendStatus(403);
    if(req.body.consent)read(await timed(db.from("nave_web_driver_photo_consent").upsert({driver_id:id},{onConflict:"driver_id",ignoreDuplicates:true})));
    else read(await timed(db.from("nave_web_driver_photo_consent").delete().eq("driver_id",id)));
    return res.json({photoConsent:req.body.consent});
  }));
  app.post("/api/motorista/disponibilidade", protect(async (req,res,id) => {
    if (env.NAVE_COMMERCIAL_DISPATCH !== "true") return res.sendStatus(404);
    if (req.body?.available === false) {
      read(await timed(db.from("nave_driver_presence").delete().eq("driver_id",id)));
      try{read(await timed(db.rpc("nave_driver_online_stop",{p_driver:id})));}catch{}
      return res.json({available:false});
    }
    if (req.body?.available !== true || typeof req.body.vehicleId !== "string" || !UUID.test(req.body.vehicleId)) return res.sendStatus(400);
    const current = read(await profile(id));
    if (!await releaseOk(id, current)) return res.sendStatus(403);
    const car = read(await timed(db.from("vehicles").select("id").eq("id",req.body.vehicleId)
      .eq("driver_id",id).eq("status","approved").maybeSingle()));
    if (!car) return res.sendStatus(403);
    read(await timed(db.from("nave_driver_presence").upsert({driver_id:id,vehicle_id:car.id,
      available_until:new Date(Date.now()+35000).toISOString()},{onConflict:"driver_id"})));
    try{read(await timed(db.rpc("nave_driver_online_heartbeat",{p_driver:id})));}catch{}
    return res.json({available:true});
  }));

  app.post("/api/motorista/corridas/:id/posicao", protect(async (req,res,id) => {
    const {latitude,longitude,accuracy} = req.body || {};
    if (!UUID.test(req.params.id) || ![latitude,longitude,accuracy].every(Number.isFinite) ||
        Math.abs(latitude)>90 || Math.abs(longitude)>180 || accuracy<0 || accuracy>80) return res.sendStatus(400);
    const saved = read(await timed(db.rpc("nave_record_live_position",{
      p_ride:req.params.id,p_driver:id,p_lat:latitude,p_lng:longitude,p_accuracy:accuracy,
    })));
    if (saved) {
      try { await timed(db.from("nave_driver_last_position").upsert({driver_id:id,lat:latitude,lng:longitude,accuracy_m:accuracy,sampled_at:new Date().toISOString()},{onConflict:"driver_id"})); } catch {}
    }
    if (saved && env.NAVE_COMMERCIAL_TRIP_GPS === "true" && accuracy <= 50) {
      try { await timed(db.rpc("nave_record_trip_gps",{p_ride:req.params.id,p_driver:id,p_lat:latitude,p_lng:longitude,p_accuracy:accuracy})); } catch {}
    }
    return res.json({saved:Boolean(saved)});
  }));

  app.post("/api/motorista/corridas/:id/localizacao", protect(async (req,res,id) => {
    if (env.NAVE_COMMERCIAL_TRIP_GPS !== "true") return res.sendStatus(404);
    const {latitude,longitude,accuracy} = req.body || {};
    if (!UUID.test(req.params.id) || ![latitude,longitude,accuracy].every(Number.isFinite) ||
        Math.abs(latitude)>90 || Math.abs(longitude)>180 || accuracy<0 || accuracy>50) return res.sendStatus(400);
    const saved = read(await timed(db.rpc("nave_record_trip_gps",{
      p_ride:req.params.id,p_driver:id,p_lat:latitude,p_lng:longitude,p_accuracy:accuracy,
    })));
    return res.json({saved:Boolean(saved)});
  }));

  app.post("/api/motorista/corridas/:id/etapa", protect(async (req,res,id) => {
    if (!UUID.test(req.params.id) || !["arriving","in_progress","completed"].includes(req.body?.next)) return res.sendStatus(400);
    if (req.body.next === "in_progress" && req.body.pickupConfirmed !== true) return res.sendStatus(400);
    const ok = read(await timed(db.rpc("nave_advance_commercial",{
      p_ride:req.params.id,p_driver:id,p_next:req.body.next,
    })));
    if (!ok) return res.sendStatus(409);
    return res.json({status:req.body.next});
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

  app.post("/api/motorista/chave-pix", protect(async (req,res,id) => {
    if (!await releaseOk(id, read(await profile(id)))) return res.sendStatus(403);
    const key = typeof req.body?.pixKey === "string" ? req.body.pixKey.trim() : "";
    if (key.length < 3 || key.length > 140) return res.sendStatus(400);
    read(await timed(db.from("driver_profiles").update({pix_key:key}).eq("user_id",id)));
    return res.json({pixKey:key});
  }));

  app.post("/api/motorista/corridas/:id/recebido", protect(async (req,res,id) => {
    if (!UUID.test(req.params.id)) return res.sendStatus(400);
    const result = read(await timed(db.rpc("nave_confirm_direct_payment",{p_ride:req.params.id,p_driver:id})));
    if (result !== "confirmed") return res.sendStatus(409);
    return res.json({confirmed:true});
  }));

  app.post("/api/motorista/diaria", protect(async (req,res,id) => {
    if (!await releaseOk(id, read(await profile(id)))) return res.sendStatus(403);
    const mime = req.body?.mime, receipt = req.body?.receiptBase64;
    if (!["image/jpeg","image/png","application/pdf"].includes(mime) || typeof receipt !== "string" || receipt.length < 32 || receipt.length > 180000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(receipt)) return res.sendStatus(400);
    let fee;
    try { fee = read(await timed(db.rpc("nave_driver_fee_status",{p_driver:id}))); }
    catch { return res.sendStatus(503); }
    if (!fee?.billingEnabled || fee.assignedToday || fee.dailyPaidToday) return res.sendStatus(409);
    const day = fee.day;
    const prior = read(await timed(db.from("nave_daily_fee_payments").select("id,status").eq("driver_id",id).eq("day",day).maybeSingle()));
    if (prior?.status === "confirmed") return res.sendStatus(409);
    const row = {driver_id:id,day,amount_cents:Number(fee.dailyFeeCents)||2000,status:"pending",receipt_mime:mime,receipt_base64:receipt,submitted_at:new Date().toISOString(),reviewed_at:null,reviewed_by:null};
    if (prior) read(await timed(db.from("nave_daily_fee_payments").update(row).eq("id",prior.id)));
    else read(await timed(db.from("nave_daily_fee_payments").insert(row)));
    const saved = read(await timed(db.from("nave_daily_fee_payments").select("id").eq("driver_id",id).eq("day",day).maybeSingle()));
    await timed(db.from("nave_daily_fee_audit").insert({payment_id:saved?.id||null,driver_id:id,actor_id:id,action:"submitted",detail:"Comprovante da diária enviado"}));
    return res.json({pending:true});
  }));

  app.post("/api/motorista/posicao", protect(async (req,res,id) => {
    const {latitude,longitude,accuracy} = req.body || {};
    if (![latitude,longitude,accuracy].every(Number.isFinite) || Math.abs(latitude)>90 || Math.abs(longitude)>180 || accuracy<0 || accuracy>80) return res.sendStatus(400);
    if (!await releaseOk(id, read(await profile(id)))) return res.sendStatus(403);
    const present = read(await timed(db.from("nave_driver_presence").select("driver_id").eq("driver_id",id).gt("available_until",new Date().toISOString()).maybeSingle()));
    const busy = read(await timed(db.from("nave_wa_ride_requests").select("id").eq("accepted_driver_id",id).eq("quote_is_test_only",false).in("status",["accepted","arriving","in_progress"]).maybeSingle()));
    if (!present && !busy) return res.sendStatus(409);
    read(await timed(db.from("nave_driver_last_position").upsert({driver_id:id,lat:latitude,lng:longitude,accuracy_m:accuracy,sampled_at:new Date().toISOString()},{onConflict:"driver_id"})));
    return res.json({saved:true});
  }));
}

module.exports = { mountCommercialDriver };

