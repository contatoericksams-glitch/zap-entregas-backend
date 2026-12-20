"use strict";

// Cotação apenas: sem criação de corrida, oferta a motorista ou cobrança.
const {title,quoteCents,createRouteClient} = require("./primeira-classe");
const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const {fromRow, confirmationCard, pointCommand} = require("./point-confirmation");
const { catalog } = require("./local-address");
const { createHash } = require("node:crypto");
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
  if (message.location?.latitude == null || message.location?.longitude == null || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const place = [message.location?.name, message.location?.address].filter(x=>typeof x==="string"&&x.trim()).join(" — ");
  return { lat, lng, label: catalog.describePin({lat,lng}) || (place ? clean(place) : "Localização enviada pelo WhatsApp") };
}
function insideTestArea(lat, lng) {
  return lat >= -26.5 && lat <= -24.4 && lng >= -55.7 && lng <= -52.4;
}
async function getJson(url, headers, ms) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(ms) });
  if (!response.ok) throw Object.assign(new Error("routing_http_error"),{routingStatus:response.status});
  return response.json();
}
const maxPilotRouteMeters=35000;
const statedPrefix="Endereço informado por você: ";
function statedAddress(value) {
  return clean(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069*_~`<>]/g," ").replace(/\s+/g," ").trim().slice(0,145);
}
const mapCredit="\nDados: © OpenStreetMap — openstreetmap.org/copyright";

const privateRoute = createRouteClient(process.env.NAVE_PRIVATE_OSRM_URL, getJson, process.env.NAVE_ROUTING_TOKEN);
let routerWarm;
let lastWarm=0;
function warmRouting() {
  if (!privateRoute || routerWarm || Date.now()-lastWarm<30000) return;
  lastWarm=Date.now();
  routerWarm=getJson(new URL("/healthz",process.env.NAVE_PRIVATE_OSRM_URL),{},45000)
    .catch(()=>null).finally(()=>{routerWarm=null;});
}
function retryableRoutingError(error) {
  return error?.name==="TimeoutError" || error?.name==="AbortError" ||
    error instanceof TypeError || [408,429,500,502,503,504].includes(error?.routingStatus);
}
function createPassengerFlow(supabase, {resolve=locationFrom, routeFor=privateRoute, warm=warmRouting}={}) {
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
    warm();
    const record = errorCheck(await supabase.from("nave_wa_ride_requests")
      .insert({ passenger_contact_id: contactId, status: "draft", quote_is_test_only: true })
      .select("id").single(), "create_test_request");
    await updateState(contactId, "awaiting_pickup", record.id);
    return "NAVE ⚡ Vamos consultar o preço da Primeira Classe.\n\n*1/3 — Embarque*\nEnvie sua *localização pelo WhatsApp* (clipe 📎 → Localização) ou digite o endereço ou o nome de um lugar.\n\nAtendimento com cotação na região de Toledo.\nDigite *CANCELAR* a qualquer momento.";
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
      const destination = phase === "destination";
      const destDetails = "Digite o endereço do destino com rua, número e bairro ou cidade. Se for um comércio, informe o nome e a unidade ou um ponto de referência conhecido.";
      const previous = fromRow(req,phase);
      if(destination && message.type==="location") return destDetails;
      const answer = pointCommand(message,req,phase,previous);
      if (answer === "stale") return "Este botão ou código não é do ponto atual. Use a confirmação mais recente.";
      if (answer === "no") {
        errorCheck(await supabase.from("nave_wa_ride_requests").update({
          [phase+"_label"]:null,[phase+"_lat"]:null,[phase+"_lng"]:null,
          [phase+"_confirmed_at"]:null,route_distance_m:null,route_duration_s:null,
          updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
        }).eq("id",req.id).eq("status","draft"),"clear_unconfirmed_point");
        return destination ? destDetails : "Envie outro pino, o nome do lugar ou o endereço. Nenhuma tarifa foi calculada.";
      }
      if (answer !== "yes") {
        const waitingPin = previous===null && String(req[phase+"_label"]||"").startsWith(statedPrefix);
        const requestPin = "Toque em 📎 Localização e envie o pino do ponto exato.";
        async function rememberAndAskForPin(value) {
          const label=statedPrefix+statedAddress(value);
          errorCheck(await supabase.from("nave_wa_ride_requests").update({
            [phase+"_label"]:label,[phase+"_lat"]:null,[phase+"_lng"]:null,[phase+"_confirmed_at"]:null,
            route_distance_m:null,route_duration_s:null,
            updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
          }).eq("id",req.id).eq("status","draft"),"save_address_waiting_pin");
          return "Anotei o endereço, mas não confirmei o número no mapa. "+requestPin+" Não precisa digitar o endereço de novo. Nenhuma tarifa foi calculada.";
        }
        const button=message.interactive?.button_reply?.id;
        const selection=(typeof button==="string"?button:text).match(/^(?:nave_lugar_|lugar +)([0-9a-f]{14})[_ ](\d{1,5})$/i);
        const revision=createHash("sha256").update(JSON.stringify([req.id,phase,req.updated_at])).digest("hex").slice(0,14);
        let point;
        if(selection) {
          point=selection[1].toLowerCase()===revision ? catalog.placePoint(Number(selection[2])) : null;
          if(!point) return destination ? "Essa opção não vale mais. "+destDetails : "Essa opção não vale mais. Digite o endereço de novo ou mande um pino.";
          if(!point.specific) return "Encontrei *"+point.label+"*, mas a localização ainda não está clara. "+(destination?destDetails:requestPin)+" Nenhuma tarifa foi calculada.";
        } else if (message.type === "interactive" || /^(sim|nao|confirmar|corrigir)$/.test(cmd)) {
          return previous ? confirmationCard(req,phase,previous) : destination ? destDetails : "Digite um endereço ou envie o pino primeiro.";
        } else if(message.type==="text") {
          const manual=text.match(/^endere[cç]o\s*[:=-]\s*(.+)$/i);
          if (manual) {
            const label=statedAddress(manual[1]);
            if (!/\p{L}{3}/u.test(label) || !/\b[0-9]{1,6}[a-z]?\b/i.test(label))
              return "Digite ENDEREÇO: seguido de rua, número e bairro ou cidade.";
            if(destination) {
              const result=catalog.search(label);
              if(result.kind!=="point") return destDetails;
              point=result.point;
            } else if (previous?.label === "Localização enviada pelo WhatsApp")
              point={...previous,label:statedPrefix+label};
            else return rememberAndAskForPin(label);
          } else if (/^\d{1,6}[a-z]?$/.test(cmd)) {
            if(destination) return destDetails;
            return waitingPin ? "Já anotei o endereço completo. Agora só falta o pino. "+requestPin
              : "Só o número não identifica o local. Envie rua e número juntos, ou mande o pino.";
          }
          const result=point?{kind:"point",point}:catalog.search(text);
          if(result.kind==="point") point=result.point;
          else if(result.kind==="places") {
            const options=result.options;
            if(options.length===1 && !options[0].p.specific)
              return "Encontrei *"+options[0].p.label+"*, mas a localização ainda não está clara. "+(destination?destDetails:requestPin)+" Nenhuma tarifa foi calculada.";
            const stable = options.filter(({p,id})=>p.specific || !catalog.places[id].specific);
            if(stable.length!==options.length) return "Há mais de um lugar com esse nome. "+(destination?destDetails:requestPin);
            return {kind:"pilot_place_options", text:"Qual desses lugares?\n"+options.map(({p,id},n)=>
              (n+1)+". "+p.label.slice(0,160)+" (responda LUGAR "+revision+" "+id+")"
            ).join("\n")+(destination?"\nSe não for nenhum, informe o bairro ou a unidade.":"\nSe não for nenhum, envie um pino.")+mapCredit,buttons:options.map(({id},n)=>({id:"nave_lugar_"+revision+"_"+id,title:"Opção "+(n+1)}))};
          } else if(result.kind==="streets") {
            return "Encontrei estas ruas. Envie o nome, o número e a cidade da opção certa:\n"+
              result.options.map(s=>"• "+s.name+", "+s.city).join("\n")+
              (destination?"\nSe não estiver na lista, escreva o nome do lugar e a cidade.":"\nSe não estiver na lista, envie o pino pelo WhatsApp.")+mapCredit;
          } else if(result.kind==="ambiguous_number") {
            return "Encontrei mais de um ponto para esse número. Envie *rua, número, bairro e cidade* pra eu separar as opções. Se você não estiver lá, também pode mandar o nome do estabelecimento. Não vou chutar a localização.";
          } else if(result.kind==="number_unmapped") {
            return destination ? "Encontrei a rua, mas não localizei esse número. "+destDetails : rememberAndAskForPin(text);
          }
        } else {
          try { point=await resolve(message);if(point&&waitingPin)point={...point,label:req[phase+"_label"]}; } catch (_) { return destination ? "Não consegui encontrar o destino. "+destDetails : "Não consegui verificar o ponto agora. Envie outro pino pelo WhatsApp."; }
        }
        if (!point || !insideTestArea(point.lat,point.lng)) {
          if(destination) return "Não consegui localizar o destino. "+destDetails+" Nenhuma tarifa foi calculada.";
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
        warm();
        return "✅ Embarque confirmado. Agora digite o endereço ou o nome do destino.";
      }
      const pickup=fromRow(req,"pickup"),point=previous;
      let route;
      try {
        if(!pickup||!point||!insideTestArea(pickup.lat,pickup.lng)||!insideTestArea(point.lat,point.lng))throw Error("Invalid points");
        try { route=await routeFor(pickup,point); }
        catch(error) {
          if(!retryableRoutingError(error)) throw error;
          route=await routeFor(pickup,point);
        }
        if(!Number.isFinite(route?.distance)||route.distance<100||!Number.isFinite(route.duration)||route.duration<15)
          throw Error("Invalid route");
      } catch (error) {
        // Diagnostics contain neither passenger details nor route coordinates.
        const status=Number.isInteger(error?.routingStatus)?error.routingStatus:null;
        const temporary=retryableRoutingError(error);
        console.warn("NAVE routing quote deferred",status??(temporary?"temporary":"invalid_result"));
        const card=confirmationCard(req,phase,point);
        const code=card.buttons[0].id.slice("nave_point_yes_".length).slice(0,10).toUpperCase();
        const correct=card.buttons[1];
        if(status===422) return {...card,location:null,
          text:"Seu embarque está salvo. Confira o endereço do destino ou diga o nome de uma entrada próxima. Toque em *Corrigir* ou escreva *CORRIGIR "+code+"*. Nenhuma tarifa foi calculada.",
          buttons:[correct]};
        return {...card,location:null,
          text:"Seus endereços estão salvos. Toque em *Tentar novamente* pra consultar o valor, sem preencher tudo de novo. Se preferir, escreva *CONFIRMAR "+code+"*.",
          buttons:[{...card.buttons[0],title:"Tentar novamente"},correct]};
      }
      if(route.distance>maxPilotRouteMeters){
        return "⚠️ A rota encontrada deu "+(route.distance/1000).toFixed(1).replace(".",",")+" km, acima do limite desta consulta. Não vou calcular tarifa. Digite *REINICIAR* para conferir o embarque e o destino.";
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
async function probePublicRoute() {
  if (!privateRoute) return "disabled";
  try {
    const from={lat:-24.734245,lng:-53.750312};
    const terminal=catalog.search("Rodoviária de Toledo").point;
    if(!terminal)return "missing_public_point";
    const route=await privateRoute(from,terminal);
    return route.distance>=100&&route.duration>=15?"ready":"invalid_result";
  } catch(error) {
    return Number.isInteger(error?.routingStatus)?"upstream_"+error.routingStatus:retryableRoutingError(error)?"temporary":"unavailable";
  }
}
module.exports = { createPassengerFlow, probePublicRoute };


