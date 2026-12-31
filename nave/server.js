"use strict";

const express = require("express");
const crypto = require("node:crypto");
const { createClient } = require("@supabase/supabase-js");
const { createPassengerFlow,probePublicRoute,liveGoogleConfigured } = require("./flow");
const { createDriverPilot } = require("./driver_pilot");
const {liveAiIntakeConfigured}=require("./live-ai-intake");
const {googleRouteConfigured}=require("./google-route");
const {mountPassengerPlaces}=require("./passenger-places");
const {mountCampaign}=require("./campaign");
const {startZeroFeeJob}=require("./zero-fee");
const { createFullAiPilot, aiPilotConfigured } = require("./full-ai-pilot");

const { mountCommercialDriver } = require("./commercial-driver");
const { mountCentral } = require("./central");
const { mountDriverOnboarding } = require("./driver-onboarding");
const { startCommercialNotices,isRatingCommand,ratePassengerRide } = require("./commercial-notices");
const {sendDriverCard}=require("./driver-card");
const {requestReceipt,startReceiptDelivery,processReceiptStatus}=require("./ride-receipt");
const {createMpService}=require("./mp-service");
const path = require("node:path");
const app = express();
// Páginas públicas de privacidade e exclusão de dados da NAVE.
app.get("/favicon.ico", (_req, res) => res.sendFile(path.join(__dirname, "public", "static", "brand", "favicon-32.png")));
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], index: false }));
// Express static has index:false for the existing site. Serve the passenger
// entry explicitly so the installed app start_url and offline shell work.
app.get(/^\/passageiro$/, (_req,res)=>res.redirect(308,"/passageiro/"));
app.get(/^\/passageiro\/$/, (_req,res)=>res.sendFile(path.join(__dirname,"public","passageiro","index.html")));
mountCampaign(app);
const config = {
  port: Number(process.env.PORT || 3000),
  verifyToken: process.env.WA_VERIFY_TOKEN || "",
  appSecret: process.env.META_APP_SECRET || "",
  phoneNumberId: process.env.META_PHONE_NUMBER_ID || "",
  accessToken: process.env.META_ACCESS_TOKEN || "",
  graphVersion: process.env.META_GRAPH_VERSION || "v26.0",
  supabaseUrl: process.env.SUPABASE_URL || "",
  supabaseServiceRole: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
};
const supabase = config.supabaseUrl && config.supabaseServiceRole
  ? createClient(config.supabaseUrl, config.supabaseServiceRole, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  : null;
const driverPilot = supabase ? createDriverPilot(supabase, sendWhatsAppMessage) : null;
const handlePassengerMessage = supabase ? createPassengerFlow(supabase,{paymentReady:()=>mp.readyForNew()}) : null;
const handleFullAiPilot = createFullAiPilot({env:process.env,fetcher:fetch});

app.use(express.json({
  limit: "128kb",
  verify: (req, _res, buf) => { req.rawBody = Buffer.from(buf); },
}));

mountCommercialDriver(app, supabase);
mountCentral(app, supabase);
const onboarding=mountDriverOnboarding(app,supabase);
const mp=createMpService(supabase);mp.mount(app);
const passenger=mountPassengerPlaces(app,supabase,{clientFactory:createClient,mp});

const clientReady = () => Boolean(supabase && config.verifyToken && config.appSecret && config.phoneNumberId && config.accessToken);

let quoteSchemaReady = process.env.NAVE_LIVE_QUOTE !== "true";
const canReceive = () => clientReady() && quoteSchemaReady;

app.get("/", (_req, res) => res.status(200).type("text/plain").send("NAVE | Canal WhatsApp em preparacao. Nenhuma corrida comercial habilitada."));
let publicRouteProbe="pending";
app.get("/healthz", (_req, res) => res.status(200).json({
  service: "nave-whatsapp",
  running: true,
  integrationReady: canReceive(),
  quoteMode: "primeira-classe-confirmed-pins", addressSuggestions:"local-2026-12", addressPinFallback:true, cnefeAddressIndex:true, destinationInput:"address-or-place", routingRetry:true, publicRouteProbe,
  commercialRidesEnabled: canReceive() && process.env.NAVE_COMMERCIAL_DISPATCH === "true",
  passengerAccountConfigured:passenger.accountConfigured(),
  passengerPwaConfigured:passenger.configured(),passengerRoutesConfigured:passenger.routesConfigured(),
  naturalAiConfigured:liveAiIntakeConfigured(process.env),
  aiPilotConfigured: aiPilotConfigured(process.env),
  googleRoutesLookupConfigured:googleRouteConfigured(process.env),
  googleLiveLookupConfigured: typeof liveGoogleConfigured==='function'&&liveGoogleConfigured(process.env),
  driverOnboardingStatus:onboarding.health(),
  mercadoPagoConnection:mp.probe(),mercadoPagoEnabled:mp.enabled(),mercadoPagoProduction:mp.liveStatus(),
}));

app.get("/webhook", (req, res) => {
  if (!canReceive()) return res.sendStatus(503);
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === config.verifyToken && typeof challenge === "string") {
    return res.status(200).type("text/plain").send(challenge);
  }
  return res.sendStatus(403);
});

function validSignature(req) {
  if (!config.appSecret || !req.rawBody) return false;
  const signature = req.get("x-hub-signature-256");
  if (!signature || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", config.appSecret).update(req.rawBody).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(signature.toLowerCase()), Buffer.from(expected.toLowerCase()));
}

function userPhone(from) {
  if (typeof from !== "string" || !/^[1-9][0-9]{7,14}$/.test(from)) return null;
  return "+" + from;
}

async function sendWhatsAppMessage(to, message) {
  const menu = message && typeof message === "object" && (message.kind === "commercial_quote" || message.kind === "pilot_availability_menu" || message.kind === "pilot_offer_card" || message.kind === "pilot_point_confirmation" || message.kind === "pilot_place_options");
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  const textPayload = { ...base, type: "text", text: {
    body: menu ? message.text : String(message || ""),
  }};
  const buttonPayload = menu ? {
    ...base, type: "interactive", interactive: {
      type: "button",
      body: { text: message.text },
      action: { buttons: message.buttons.map(b => ({
        type: "reply", reply: { id: b.id, title: b.title }
      })) },
    },
  } : null;
  async function send(payload) {
    return fetch(`https://graph.facebook.com/${config.graphVersion}/${config.phoneNumberId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
  }
  if (message?.kind === "pilot_point_confirmation" && message.location) {
    const pin = await send({ ...base, type:"location", location:message.location }).catch(() => null);
    if (!pin?.ok) {
      textPayload.text.body += "\n\nConfira o local que você enviou acima.";
      buttonPayload.interactive.body.text = textPayload.text.body;
    }
  }
  const response = await send(buttonPayload || textPayload);
  if (response.ok) return;
  if (buttonPayload) {
    // Compatibilidade: se a Meta rejeitar botões, o motorista continua com comandos por texto.
    console.error("NAVE interactive menu unavailable; using text fallback (HTTP " + response.status + ")");
    const fallback = await send(textPayload);
    if (fallback.ok) return;
    throw new Error("Meta message API text fallback HTTP " + fallback.status);
  }
  throw new Error("Meta message API HTTP " + response.status);
}

async function processWebhook(payload) {
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      if (value.metadata?.phone_number_id !== config.phoneNumberId) continue;
      // Status-only callbacks do not create contacts, trigger the bot or send a new message.
      // Validate the webhook HMAC and the business phone before correlating receipts.
      if(process.env.NAVE_RIDE_RECEIPTS === "true") {
        for(const status of value.statuses || []) await processReceiptStatus(supabase,status);
      }
      for (const message of value.messages || []) {
        const from = userPhone(message.from);
        if (!from || !message.id) continue;
        if(await onboarding.consumeWhatsApp(from,message)) continue;
        const ratingCommand=message.type==="text"&&isRatingCommand(message.text?.body);
        if (!ratingCommand&&process.env.NAVE_COMMERCIAL_DISPATCH !== "true" && await handleFullAiPilot(from,message,reply=>sendWhatsAppMessage(message.from,reply))) continue;

        const { data: contact, error: contactError } = await supabase
          .from("nave_wa_contacts").upsert(
            { phone_e164: from }, { onConflict: "phone_e164", ignoreDuplicates: true }
          ).select("id").single();

        let contactId = contact?.id;
        if (contactError || !contactId) {
          const found = await supabase.from("nave_wa_contacts").select("id").eq("phone_e164", from).single();
          if (found.error || !found.data) throw new Error("Could not fetch contact");
          contactId = found.data.id;
        }

        const { error: eventError } = await supabase.from("nave_wa_message_events").insert({
          meta_message_id: message.id,
          direction: "incoming",
          contact_id: contactId,
          event_type: message.type || "message",
          delivery_status: "received",
        });
        if (eventError?.code === "23505") continue; // duplicate delivery by Meta
        if (eventError) throw new Error("Could not store WhatsApp event");

        if (ratingCommand) {
          await sendWhatsAppMessage(message.from,await ratePassengerRide(supabase,contactId,message.text?.body));
        } else if (message.type==="text" && /^ESQUECER EMAIL\s*$/i.test(String(message.text?.body||"").trim())) {
          await mp.forgetEmail(contactId);
          await sendWhatsAppMessage(message.from,"Removi o e-mail salvo para novas cobranças.");
        } else if (mp.enabled() && message.type==="text" && /^PAGAR\s*$/i.test(String(message.text?.body||"").trim())) {
          await sendWhatsAppMessage(message.from,await mp.paymentLink(contactId));
        } else if (process.env.NAVE_COMMERCIAL_DISPATCH === "true" && process.env.NAVE_RIDE_RECEIPTS === "true" &&
            message.type === "text" && /^RECIBO\s*$/i.test(String(message.text?.body||"").trim())) {
          await requestReceipt(supabase,config,contactId,message.from,sendWhatsAppMessage,message.id);
        } else if (message.type === "text" || message.type === "location" || message.type === "interactive") {
          const passengerButton = message.type === "interactive" &&
            /^(?:nave_point_(?:yes|no)_[a-f0-9]{24}|nave_lugar_[a-f0-9]{14}_\d{1,5}|nave_book_(?:pix_|card_)?[0-9a-f-]{36})$/.test(message.interactive?.button_reply?.id||"");
          const pilotReply = process.env.NAVE_COMMERCIAL_DISPATCH !== "true" && (message.type === "text" || (message.type === "interactive" && !passengerButton))
            ? await driverPilot.handleDriverMessage(from, contactId, message)
            : null;
          const reply = pilotReply || (message.type === "interactive" && !passengerButton
            ? "NAVE ⚡ Opção não reconhecida. Envie *STATUS PILOTO* para o menu de disponibilidade."
            : await handlePassengerMessage(contactId, message));
          await sendWhatsAppMessage(message.from, reply);
        } else {
          await sendWhatsAppMessage(message.from, "Oi! Pode me dizer por texto pra onde você vai?");
        }
        await supabase.from("nave_wa_message_events")
          .update({ processed_at: new Date().toISOString(), delivery_status: "processed" })
          .eq("meta_message_id", message.id);
      }
    }
  }
}

app.post("/webhook", async (req, res) => {
  if (!canReceive()) return res.sendStatus(503);
  if (!validSignature(req)) return res.sendStatus(403);
  try {
    await processWebhook(req.body || {});
    return res.sendStatus(200);
  } catch (err) {
    console.error("WhatsApp event processing failed:", err.message); // Never log message content, phone or tokens.
    return res.sendStatus(500); // Meta may retry; event IDs prevent duplicate writes.
  }
});

async function boot() {
  if (process.env.NAVE_LIVE_QUOTE === "true") {
    if (!clientReady() || !process.env.NAVE_PRIVATE_OSRM_URL || !process.env.NAVE_ROUTING_TOKEN) throw Error("missing_quote_configuration");
    const check=await supabase.from("nave_wa_ride_requests").select("pickup_confirmed_at,destination_confirmed_at").limit(0).abortSignal(AbortSignal.timeout(8000));
    if (check.error) throw Error("quote_schema_not_ready");
    quoteSchemaReady = true;
  }
  if (process.env.NAVE_COMMERCIAL_DISPATCH === "true") {
    if (!canReceive() || process.env.NAVE_COMMERCIAL_DRIVER_ACCEPTANCE !== "true") throw Error("commercial_configuration_incomplete");
    const readiness = await supabase.from("nave_wa_ride_requests").select("commercial_quote_until,commercial_offer_until").limit(0).abortSignal(AbortSignal.timeout(8000));
    if (readiness.error) throw Error("commercial_schema_not_ready");
  }
  app.listen(config.port, "0.0.0.0", () => {
    console.log("NAVE WhatsApp server ready");
    void mp.testProbe().then(status=>console.log("NAVE Mercado Pago connection: "+status));
    mp.start();
    if (canReceive() && process.env.NAVE_COMMERCIAL_DISPATCH === "true") {
      startCommercialNotices(supabase,sendWhatsAppMessage,mp.enabled()?mp.paymentLink:undefined,
        (to,caption,photo,appendPayment,verifyPhoto)=>sendDriverCard(config,to,caption,photo,sendWhatsAppMessage,appendPayment,verifyPhoto));
      if (process.env.NAVE_RIDE_RECEIPTS === "true") startReceiptDelivery(supabase,config);
    }
    if(typeof probePublicRoute==="function") {
      void probePublicRoute().then(status=>{publicRouteProbe=status;});
    }
    if(supabase)startZeroFeeJob(supabase);
  });
}
boot().catch(() => {
  console.error("NAVE quote deployment prerequisites failed");
  process.exitCode=1;
});



