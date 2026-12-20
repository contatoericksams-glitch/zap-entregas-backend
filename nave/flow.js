"use strict";

// Cotação apenas: sem criação de corrida, oferta a motorista ou cobrança.
const {title,quoteCents,createRouteClient} = require("./primeira-classe");
const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const {namedArea, createPrivateLookup, fromRow, confirmationCard, pointCommand} = require("./point-confirmation");
const locks = new Map();
const welcome = "Olá! ⚡ NAVE Primeira Classe. Envie *COTAR* para consultar o preço. A cotação não reserva uma corrida. Digite *PARAR* para não receber comunicados.";

function clean(text) {
  return String(text || "").trim().slice(0, 300);
}
function simple(text) {
  return clean(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
function errorCheck(result, action) {
  if (result.error) throw new Error(action + ": " + (result.error.code || "database"));
  return result.data;
}
function locationFrom(message) {
  if (message.type !== "location") return null;
  const lat = Number(message.location?.latitude);
  const lng = Number(message.location?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const place = [message.location?.name, message.location?.address].filter(x=>typeof x==="string"&&x.trim()).join(" — ");
  return { lat, lng, label: place ? clean(place) : "Localização enviada pelo WhatsApp" };
}
function insideTestArea(lat, lng) {
  return lat >= -26.5 && lat <= -24.4 && lng >= -55.7 && lng <= -52.4;
}
async function getJson(url, headers, ms) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(ms) });
  if (!response.ok) throw new Error("External route provider unavailable: " + response.status);
  return response.json();
}
const lookupAddress = createPrivateLookup({baseUrl:process.env.NAVE_PILOT_PRIVATE_GEOCODER_URL, getJson, insideTestArea});
const maxPilotRouteMeters=35000;

async function pointFor(message, lookup = lookupAddress) {
  const loc = locationFrom(message);
  if (loc) return loc;
  if (message.type !== "text") return null;
  const label = clean(message.text?.body);
  if (label.length < 5) return null;
  return lookup ? lookup(label) : null;
}
const privateRoute = createRouteClient(process.env.NAVE_PRIVATE_OSRM_URL, getJson, process.env.NAVE_ROUTING_TOKEN);
function createPassengerFlow(supabase, {resolve=(message)=>pointFor(message), routeFor=privateRoute}={}) {
  async function updateState(contactId, step, requestId) {
    errorCheck(await supabase.from("nave_wa_conversation_states").upsert({
      contact_id: contactId, request_id: requestId || null, step,
      updated_at: new Date().toISOString(),
    }, { onConflict: "contact_id" }), "save_flow");
  }
  async function getState(contactId) {
    const r = await supabase.from("nave_wa_conversation_states")
      .select("step,request_id,updated_at").eq("contact_id", contactId).maybeSingle();
    errorCheck(r, "load_flow");
    return r.data;
  }
  async function reset(contactId, state, reason) {
    if (state?.request_id) {
      errorCheck(await supabase.from("nave_wa_ride_requests")
        .update({ status: "cancelled", cancellation_reason: reason, updated_at: new Date().toISOString() })
        .eq("id", state.request_id).eq("status", "draft"), "cancel_test_request");
    }
    await updateState(contactId, "idle", null);
  }
  async function start(contactId, state) {
    if (state?.step && state.step !== "idle") await reset(contactId, state, "Reinício do teste pelo passageiro");
    const record = errorCheck(await supabase.from("nave_wa_ride_requests")
      .insert({ passenger_contact_id: contactId, status: "draft", quote_is_test_only: true })
      .select("id").single(), "create_test_request");
    await updateState(contactId, "awaiting_pickup", record.id);
    return "NAVE ⚡ Vamos consultar o preço da Primeira Classe.\n\n*1/3 — Embarque*\nEnvie sua *localização pelo WhatsApp* (clipe 📎 → Localização) ou digite o endereço completo com cidade.\n\nAtendimento com cotação na região de Toledo.\nDigite *CANCELAR* a qualquer momento.";
  }
  async function loadRequest(state, contactId) {
    if (!state?.request_id) return null;
    const r = await supabase.from("nave_wa_ride_requests").select("*")
      .eq("id", state.request_id).eq("passenger_contact_id", contactId).eq("status", "draft").maybeSingle();
    errorCheck(r, "get_request");
    return r.data;
  }
  async function handle(contactId, message) {
    const text = message.type === "text" ? clean(message.text?.body) : "";
    const cmd = simple(text);
    let state = await getState(contactId);
    if (state?.updated_at && Date.now() - new Date(state.updated_at).getTime() > 24 * 3600000) {
      await reset(contactId, state, "Consulta expirada após 24 horas");
      state = null;
    }
    if (cmd === "parar" || cmd === "sair") {
      await reset(contactId, state, "Opt-out da conversa");
      errorCheck(await supabase.from("nave_wa_contacts").update({ outbound_opt_in_at: null }).eq("id", contactId), "opt_out");
      return "NAVE ⚡ Entendido. Não enviaremos mensagens promocionais. Para conversar novamente, envie OI.";
    }
    if (cmd === "cancelar" || cmd === "menu" || cmd === "reiniciar") {
      await reset(contactId,state,"Consulta cancelada pelo passageiro");
      return "Consulta encerrada. Nenhuma corrida foi solicitada. Para recomeçar, envie *COTAR*.";
    }
    if (cmd === "cotar" || ((!state || state.step === "idle") && (cmd === "1" || cmd === "corrida" || cmd.includes("quero uma corrida") || cmd === "solicitar corrida"))) {
      if (!routeFor) return "NAVE ⚡ Não há cotação disponível no momento.";
      return start(contactId,state);
    }
    if (state?.step === "awaiting_pickup" || state?.step === "awaiting_destination") {
      const req = await loadRequest(state, contactId);
      if (!req) {
        await updateState(contactId, "idle", null);
        return "NAVE ⚡ Sua consulta expirou. Envie *1* para começar novamente.";
      }
      if (state.step === "awaiting_destination" && !req.pickup_confirmed_at) {
        errorCheck(await supabase.from("nave_wa_ride_requests").update({
          pickup_label:null,pickup_lat:null,pickup_lng:null,
          destination_label:null,destination_lat:null,destination_lng:null,
          route_distance_m:null,route_duration_s:null,updated_at:new Date().toISOString(),
        }).eq("id",req.id).eq("status","draft"),"restart_unconfirmed_pickup");
        await updateState(contactId,"awaiting_pickup",req.id);
        return "NAVE ⚡ Antes de cotar, precisamos confirmar o embarque. Envie o pino do embarque.";
      }
      const phase = state.step === "awaiting_pickup" ? "pickup" : "destination";
      const previous = fromRow(req,phase);
      const answer = pointCommand(message,req,phase,previous);
      if (answer === "stale") return "Este botão ou código não é do ponto atual. Use a confirmação mais recente.";
      if (answer === "no") {
        errorCheck(await supabase.from("nave_wa_ride_requests").update({
          [phase+"_label"]:null,[phase+"_lat"]:null,[phase+"_lng"]:null,
          [phase+"_confirmed_at"]:null,route_distance_m:null,route_duration_s:null,
          updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
        }).eq("id",req.id).eq("status","draft"),"clear_unconfirmed_point");
        return "Pode enviar o novo pino ou o endereço completo com cidade. Nenhuma tarifa foi calculada.";
      }
      if (answer !== "yes") {
        if (message.type === "interactive" || /^(sim|nao|confirmar|corrigir)$/.test(cmd)) {
          return previous ? confirmationCard(req,phase,previous) : "Envie o ponto para validar primeiro.";
        }
        if (message.type === "text" && !namedArea(text)) {
          return "Qual é a cidade ou distrito desse endereço? Digite o endereço completo com cidade ou envie um pino pelo WhatsApp.";
        }
        let point;
        try { point=await resolve(message); }
        catch (_) { return "Não consegui verificar o endereço agora. Envie um pino pelo WhatsApp."; }
        if (!point || !insideTestArea(point.lat,point.lng)) {
          return "Não consegui identificar um ponto único e seguro. Toque em 📎 Localização e envie o pino certo. Nenhuma tarifa foi calculada.";
        }
        const saved=errorCheck(await supabase.from("nave_wa_ride_requests").update({
          [phase+"_label"]:point.label,[phase+"_lat"]:point.lat,[phase+"_lng"]:point.lng,
          [phase+"_confirmed_at"]:null,route_distance_m:null,route_duration_s:null,
          updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
        }).eq("id",req.id).eq("status","draft").select("id,updated_at").single(),"save_pending_point");
        return confirmationCard(saved,phase,point);
      }
      if (phase === "pickup") {
        errorCheck(await supabase.from("nave_wa_ride_requests").update({
          pickup_confirmed_at:new Date().toISOString(),updated_at:new Date().toISOString(),
        }).eq("id",req.id).eq("status","draft"),"confirm_pickup");
        await updateState(contactId,"awaiting_destination",req.id);
        return "✅ Embarque confirmado. Agora envie o destino com a cidade ou o pino do destino.";
      }
      const pickup=fromRow(req,"pickup"),point=previous;
      let route;
      try {
        if(!pickup||!point||!insideTestArea(pickup.lat,pickup.lng)||!insideTestArea(point.lat,point.lng))throw Error("Invalid points");
        route=await routeFor(pickup,point);
        if(!Number.isFinite(route?.distance)||route.distance<100||!Number.isFinite(route.duration)||route.duration<15)throw Error("Invalid route");
      } catch (_) {
        return "Não consegui calcular uma rota confiável agora. Use a última confirmação pra tentar de novo ou corrija o pino. Nenhuma tarifa foi calculada.";
      }
      if(route.distance>maxPilotRouteMeters){
        return "⚠️ A rota encontrada deu "+(route.distance/1000).toFixed(1).replace(".",",")+" km, acima do limite desta consulta. Não vou calcular tarifa. Digite *REINICIAR* para conferir os dois pinos.";
      }
      const cents=quoteCents(route);
      // No paid ride or offer. Keep this draft unbookable in the legacy schema.
      errorCheck(await supabase.from("nave_wa_ride_requests").update({
        destination_confirmed_at:new Date().toISOString(),
        route_distance_m:route.distance,route_duration_s:route.duration,
        fare_quote_cents:cents,quote_is_test_only:true,
        updated_at:new Date().toISOString(),
      }).eq("id",req.id).eq("status","draft"),"save_quote_only");
      await updateState(contactId,"idle",null);
      return "⚡ *NAVE — "+title+"*\n\n📍 Embarque: "+pickup.label+
        "\n🏁 Destino: "+point.label+
        "\n📏 "+(route.distance/1000).toFixed(1).replace(".",",")+" km · "+
        Math.max(1,Math.round(route.duration/60))+" min"+
        "\n💰 Estimativa: *"+brl.format(cents/100)+"*"+
        "\n\nNenhuma corrida foi reservada, nenhum motorista foi chamado e não houve cobrança."+
        "\nDados de rota: © OpenStreetMap — openstreetmap.org/copyright";
    }
    if (state?.step === "awaiting_category") {
      await reset(contactId,state,"Consulta antiga encerrada após atualização");
      return "Esta consulta expirou. Envie *COTAR* para recomeçar.";
    }
    if (message.type === "location") return "NAVE ⚡ Para consultar o preço, envie *COTAR*.";
    return welcome;
  }

  return function handleOne(contactId, message) {
    // Serializa mensagens do mesmo remetente nesta instância do Node.
    const previous = locks.get(contactId) || Promise.resolve();
    const task = previous.catch(()=>{}).then(() => handle(contactId,message));
    locks.set(contactId,task);
    task.finally(() => { if(locks.get(contactId)===task)locks.delete(contactId); }).catch(()=>{});
    return task;
  };
}
module.exports = { createPassengerFlow };

