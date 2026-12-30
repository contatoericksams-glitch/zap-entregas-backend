"use strict";

// Cotação por padrão; despacho comercial exige habilitação e confirmação explícita.
const {title,quoteCents,createRouteClient} = require("./primeira-classe");
const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const {fromRow, confirmationCard, pointCommand} = require("./point-confirmation");
const { catalog } = require("./local-address");
const { publicPlaceSearch, addressQuery, publicQuery, reverseGeocode, googlePlaceDetails } = require("./public-place-search");
const {intakeText,publicNameAllowed,recoveryAddress,composeDistrict}=require("./live-address-intake");
const {createLiveAiIntake,greetingKind,smallTalk}=require("./live-ai-intake");
const {createGoogleRouteClient,googleRouteConfigured}=require("./google-route");
const {commercialQuoteEligible}=require("./commercial-quote");
const { createHash } = require("node:crypto");
const locks = new Map();
const googleCredit="\nFonte: Google Maps";
function liveGoogleConfigured(env=process.env){return Boolean(env.NAVE_GOOGLE_PLACES_API_KEY&&env.NAVE_GOOGLE_LIVE_LOOKUP==="true");}
function friendlyClarification(reply,fallback){if(reply){console.info("NAVE generated clarification rendered");return reply;}return fallback;}
function friendlyPrompt(raw,field,reply){
  if(reply){console.info("NAVE generated dialogue rendered");return reply;}
  const greeting=greetingKind(raw);
  const hello=greeting?greeting[0].toUpperCase()+greeting.slice(1)+"! ":"";
  const acknowledgment=/\b(?:pressa|atrasad[oa])\b/i.test(raw)?"Entendo, vamos por partes. ":
    /\b(?:obrigad[oa]|valeu)\b/i.test(raw)?"Imagina, estou aqui para ajudar! ":
    /\btudo bem\b/i.test(raw)?"Tudo bem por aqui, espero que esteja tudo bem com você também! ":
    "Que bom falar com você! ";
  const questions={destination:"Me conta, pra onde você precisa ir?",pickup:"E de onde você vai sair?",confirmation:"O endereço que mostrei está certinho?"};
  return (hello||"Oi! ")+acknowledgment+questions[field];
}
const locationRequest="Pode compartilhar sua localização pelo WhatsApp ou digitar rua e número.";
function independentlyMapped(hit, number){
  const canonical=[hit.route,hit.number,hit.district,hit.city].filter(Boolean).join(", ");
  // Never substitute a local POI solely by name: another branch can have the same brand.
  const exactNumber=number??hit.number;
  const typedAddress=typeof hit.address==="string"?hit.address.replace(/,?\s*Brasil\s*$/iu,""):null;
  for(const input of [hit.route&&canonical,typedAddress].filter(Boolean)){
    const r=catalog.search(input);
    if(r.kind==="point"&&r.point?.specific!==false&&(!exactNumber||simple(r.point?.num)===simple(exactNumber))&&(!hit.city||simple(r.point?.city||"").split(",").map(x=>x.trim()).includes(simple(hit.city))))return r.point;
  }
  return null;
}
function humanize(reply){
  const revise=text=>text.replace(/Digite \*?REINICIAR\*? para conferir o embarque e o destino\./gi,"Podemos conferir os dois endereços novamente.")
    .replace(/Digite REINICIAR para conferir os locais\./gi,"Me diga qual endereço devemos conferir.")
    .replace(/ou REINICIAR para começar de novo/gi,"ou me diga o endereço correto")
    .replace(/(?:Envie|Mande) \*?COTAR\*? para (?:recomeçar|calcular outra|consultar o preço)\./gi,"Quer consultar uma nova viagem?")
    .replace(/Envie \*?1\*? para começar novamente\./gi,"Pra onde você vai?")
    .replace(/Envie outro pino, o nome do lugar ou o endereço\./gi,"Qual é o endereço correto? Pode me dizer o nome do lugar.")
    .replace(/Digite um endereço ou envie o pino primeiro\./gi,"Qual é o endereço?")
    .replace(/envie um pino\./gi,"me diga um endereço ou referência.")
    .replace(/envie o pino pelo WhatsApp\./gi,"me diga um endereço ou referência.")
    .replace(/Agora só falta o pino\. Toque em 📎 Localização e compartilhe sua localização\./gi,"Tem uma esquina ou comércio perto? Se preferir, pode compartilhar sua localização.")
    .replace(/Toque em 📎 Localização e compartilhe sua localização\./gi,"Qual ponto de referência fica perto? Se preferir, pode compartilhar sua localização.")
    .replace(/Toque em 📎 Localização e envie o pino certo\./gi,"Qual é a rua ou referência mais próxima?")
    .replace(/Envie outro pino pelo WhatsApp\./gi,"Pode me dizer o endereço ou referência?")
    .replace(/ou mande o pino/gi,"ou compartilhe a localização se preferir")
    .replace(/Pode compartilhar sua localização pelo WhatsApp ou digitar rua e número\./gi,"Pode me dizer o endereço ou nome do lugar. Se preferir, compartilhe sua localização.")
    .replace(/Envie COTAR e escolha Pix ou cartão na confirmação\./gi,"Quer iniciar uma nova viagem e escolher como pagar?")
    .replace(/\n\nSe precisar responder por texto: \*CONFIRMAR [A-Z0-9]+\* ou \*CORRIGIR [A-Z0-9]+\*\./gi,"")
    .replace(/\n\nToque em uma opção ou escreva PEDIR PIX [0-9a-f-]+ \/ PEDIR CARTAO [0-9a-f-]+/gi,"\n\nEscolha uma das opções abaixo.");
  return typeof reply==="string"?revise(reply):reply&&typeof reply.text==="string"?{...reply,text:revise(reply.text)}:reply;
}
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
const deferredDestinationPrefix="Destino informado: ";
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
function createPassengerFlow(supabase, {resolve=locationFrom, routeFor=privateRoute, warm=warmRouting,paymentReady=()=>false,googleEnv=process.env,googleFetch=globalThis.fetch,aiEnv=process.env,aiFetch=globalThis.fetch}={}) {
  const aiIntake=createLiveAiIntake({env:aiEnv,fetcher:aiFetch,reserveCall:async(max,bucket,perContact)=>{
    const result=await supabase.rpc("nave_reserve_natural_ai_call",{p_day_cap:max,p_bucket:bucket,p_window_cap:perContact}).abortSignal(AbortSignal.timeout(1200));
    return !result.error&&result.data===true;
  }});
  const googleKey=googleEnv.NAVE_GOOGLE_PLACES_API_KEY;
  const googleEnabled=liveGoogleConfigured(googleEnv);
  const googleRoute=googleEnabled&&googleRouteConfigured(googleEnv)?createGoogleRouteClient({env:googleEnv,fetcher:googleFetch}):null;
  const clearGoogle=phase=>googleRoute?{[phase+"_google_place_id"]:null,[phase+"_google_confirmed_id"]:null,google_quote_until:null}:{};
  async function fullGooglePoint(id){
    const result=await googlePlaceDetails({id,key:googleKey,fetcher:googleFetch});
    return result?.verifiedPremise&&!result.isStreet?result:null;
  }
  async function googleCandidate(hit,ownInput){
    if(!googleRoute||!hit?.placeId||!["ROOFTOP","RANGE_INTERPOLATED","PUBLIC_PLACE"].includes(hit.locationType))return null;
    const details=await fullGooglePoint(hit.placeId);
    if(!details||details.city!==hit.city||(hit.number&&simple(details.number)!==simple(hit.number)))return null;
    return {point:{placeId:hit.placeId,label:statedAddress(ownInput)||"Local escolhido no Google Maps",source:"google-place-id"},label:details.label};
  }
  const lookupGoogle=(hint,opts={})=>publicPlaceSearch({key:googleKey,fetcher:googleFetch})(hint,Date.now()+6500,opts);
  async function updateState(contactId, step, requestId) {
    errorCheck(await supabase.from("nave_wa_conversation_states").upsert({
      contact_id: contactId, request_id: requestId || null, step,
      updated_at: new Date().toISOString(),
      ...(googleEnabled?{address_attempts:0,address_options:null}:{}),
    }, { onConflict: "contact_id" }), "save_flow");
  }
  async function getState(contactId) {
    const r = await supabase.from("nave_wa_conversation_states")
      .select("step,request_id,updated_at"+(googleEnabled?",address_attempts,address_options":"")).eq("contact_id", contactId).maybeSingle();
    errorCheck(r, "load_flow");
    return r.data;
  }
  async function reset(contactId, state, reason) {
    if (state?.request_id) {
      errorCheck(await supabase.from("nave_wa_ride_requests")
        .update({ status: "cancelled", cancellation_reason: reason, updated_at: new Date().toISOString() })
        .eq("id", state.request_id).eq("status", "draft"), "cancel_quote_request");
    }
    await updateState(contactId, "idle", null);
  }
  async function start(contactId, state, deferredDestination, deferredPickup) {
    if (state?.step && state.step !== "idle") await reset(contactId, state, "Reinício da cotação pelo passageiro");
    warm();
    const record = errorCheck(await supabase.from("nave_wa_ride_requests")
      .insert({ passenger_contact_id: contactId, status: "draft", quote_is_test_only: true,
        ...(deferredDestination?{destination_label:deferredDestination}:{}), ...(aiIntake?{destination_first:true,...(deferredPickup?{pickup_label:deferredPickup}:{})}:{}), })
      .select("id").single(), "create_quote_request");
    await updateState(contactId, aiIntake?"awaiting_destination":"awaiting_pickup", record.id);
    if(aiIntake)return "Oi, tudo bem? Claro! Pra onde você vai?";
    return "NAVE ⚡ Vamos consultar o preço da Primeira Classe.\n\n*1/3 — Embarque*\nEnvie sua *localização pelo WhatsApp* (clipe 📎 → Localização) ou digite o endereço ou o nome de um lugar.\n\nAtendimento com cotação na região de Toledo.\nDigite *CANCELAR* a qualquer momento.";
  }
  async function loadRequest(state, contactId) {
    if (!state?.request_id) return null;
    const r = await supabase.from("nave_wa_ride_requests").select("*")
      .eq("id", state.request_id).eq("passenger_contact_id", contactId).eq("status", "draft").maybeSingle();
    errorCheck(r, "get_request");
    return r.data;
  }
  async function handle(contactId, message, interpret=true) {
    const text = message.type === "text" ? clean(message.text?.body) : "";
    const cmd = simple(text);
    let intake=intakeText(text);
    const affirmative=/^(?:sim|isso|certinho|exatamente|isso mesmo|sim isso|confirmar|confirmo|pode confirmar|esta certo|ta certo)[.!]*$/.test(cmd);
    const verbalControl=affirmative||/^(?:nao|corrigir)[.!]*$/.test(cmd);
    const dispatchEnabled = process.env.NAVE_COMMERCIAL_DISPATCH === "true";
    const requestMatch = /^nave_book_(pix|card)_([0-9a-f-]{36})$/i.exec(message.interactive?.button_reply?.id||"") ||
      /^pedir (pix|cartao) ([0-9a-f-]{36})$/i.exec(cmd);
    if (requestMatch) {
      const code=requestMatch[2], method=requestMatch[1].toLowerCase()==="pix"?"PIX":"CARD";
      if (!dispatchEnabled || !paymentReady()) return "A NAVE ainda não está recebendo pedidos de corrida por aqui.";
      const r=await supabase.rpc("nave_dispatch_prepaid",{p_contact:contactId,p_ride:code,p_method:method})
        .abortSignal(AbortSignal.timeout(8000));
      errorCheck(r,"dispatch_prepaid");
      return ({
        sent:"Solicitação recebida! Vou reservar um motorista. Assim que alguém aceitar, envio o link para você pagar antecipadamente. A Nave só sai depois da confirmação.",
        already:"Você já confirmou esta corrida. Não abri outro pedido. Escreva PAGAR para recuperar o link.",
        active:"Você já tem uma corrida em andamento. Não abri outro pedido.",
        no_driver:"Não encontrei motorista disponível agora. Nenhuma cobrança foi criada.",
        invalid:"Essa cotação não está mais disponível. Mande COTAR para calcular outra.",
      })[r.data] || "Não confirmei esse pedido. Consulte a central.";
    }
    if(/^nave_book_[0-9a-f-]{36}$/i.test(message.interactive?.button_reply?.id||"")||/^pedir [0-9a-f-]{36}$/i.test(cmd))
      return "Precisamos da sua escolha de pagamento antecipado. Envie COTAR e escolha Pix ou cartão na confirmação.";
    if (cmd === "cancelar" && dispatchEnabled) {
      const r=await supabase.rpc("nave_cancel_dispatch",{p_contact:contactId}).abortSignal(AbortSignal.timeout(8000));
      errorCheck(r,"cancel_dispatch");
      if(r.data==="cancelled") return "Pedido cancelado antes de um motorista aceitar.";
      if(r.data==="assigned") return "Seu motorista já aceitou. Fale com a central antes de cancelar.";
    }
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
      return aiIntake?"Tudo bem, cancelei a consulta. Nenhuma corrida foi solicitada. Se precisar de outra viagem, é só me chamar.":"Consulta encerrada. Nenhuma corrida foi solicitada. Para recomeçar, envie *COTAR*.";
    }
    if (!aiIntake&&(cmd === "cotar" || ((!state || state.step === "idle") && (cmd === "1" || cmd === "corrida" || cmd.includes("quero uma corrida") || cmd === "solicitar corrida")))) {
      if (!routeFor) return "NAVE ⚡ Não há cotação disponível no momento.";
      return start(contactId,state);
    }
    let reqForAi;
    if(aiIntake&&interpret&&message.type==="text"&&!verbalControl){
      if(state?.step==="awaiting_pickup"||state?.step==="awaiting_destination")reqForAi=await loadRequest(state,contactId);
      const pending=!!(reqForAi&&fromRow(reqForAi,state.step==="awaiting_pickup"?"pickup":"destination"));
      const understood=await aiIntake({raw:text,contactId,stage:state?.step??"idle",known:intake,pending,validateAddress:value=>Boolean(addressQuery(value)||publicQuery(value,publicNameAllowed(value)))});
      if(understood)intake={...intake,...understood};
    }
    if(aiIntake&&(!state||state.step==="idle")&&(intake.greeting||/^(?:oi[,! ]+|ola[,! ]+)?(?:(?:eu )?(?:preciso de|quero|gostaria de|pode chamar) (?:uma )?corrida|corrida|cotar|sim|1)[.!]*$/.test(cmd))){
      if(!routeFor)return "Olá! Estou por aqui. A consulta de viagens volta em instantes.";
      await start(contactId,state);
      return friendlyPrompt(text,"destination",intake.reply);
    }
    if((!state||state.step==="idle")&&(intake.pickup||intake.destination)){
      if(!routeFor)return "NAVE ⚡ Não há cotação disponível no momento.";
      const desired=intake.destination;
      if(aiIntake){
        const origin=intake.pickup;
        const heldOrigin=origin&&(addressQuery(origin)||publicQuery(origin,publicNameAllowed(origin)))?deferredDestinationPrefix+statedAddress(origin):null;
        await start(contactId,state,null,heldOrigin);
        return desired?handle(contactId,{type:"text",text:{body:desired}},false):"Entendi de onde você sai. Pra onde você vai?";
      }
      const held=desired&&(addressQuery(desired)||publicQuery(desired,publicNameAllowed(desired)))?
        deferredDestinationPrefix+statedAddress(desired):null;
      await start(contactId,state,held);
      return intake.pickup?handle(contactId,{type:"text",text:{body:intake.pickup}},false):(intake.tone==="direct"?"De onde você vai sair? ":"Entendi aonde você quer ir! De onde você vai sair? ")+locationRequest;
    }
    if (state?.step === "awaiting_pickup" || state?.step === "awaiting_destination") {
      const req = reqForAi??await loadRequest(state, contactId);
      if (!req) {
        await updateState(contactId, "idle", null);
        return aiIntake?"Essa conversa ficou antiga. Quer uma nova viagem?":"NAVE ⚡ Sua consulta expirou. Envie *1* para começar novamente.";
      }
      if (state.step === "awaiting_destination" && !req.pickup_confirmed_at&&!req.destination_first) {
        errorCheck(await supabase.from("nave_wa_ride_requests").update({
          pickup_label:null,pickup_lat:null,pickup_lng:null,
          destination_label:null,destination_lat:null,destination_lng:null,...clearGoogle("pickup"),...clearGoogle("destination"),
          route_distance_m:null,route_duration_s:null,updated_at:new Date().toISOString(),
        }).eq("id",req.id).eq("status","draft"),"restart_unconfirmed_pickup");
        await updateState(contactId,"awaiting_pickup",req.id);
        return aiIntake?"Onde você vai sair? Pode me dizer o endereço.":"NAVE ⚡ Antes de cotar, precisamos confirmar o embarque. Envie o pino do embarque.";
      }
      const phase = state.step === "awaiting_pickup" ? "pickup" : "destination";
      const destination = phase === "destination";
      const destDetails = aiIntake?"Pra onde você vai? Pode me dizer o nome do lugar ou o endereço.":"Digite o endereço do destino com rua, número e bairro ou cidade. Se for um comércio, informe o nome e a unidade ou um ponto de referência conhecido.";
      let previous = fromRow(req,phase);
      if(aiIntake&&(intake.greeting||smallTalk(text))){
        return friendlyPrompt(text,previous?"confirmation":destination?"destination":"pickup",intake.reply);
      }
      if(previous?.placeId){
        if(!googleRoute)return "A consulta deste endereço foi interrompida. Digite REINICIAR para conferir os locais.";
        const detail=await fullGooglePoint(previous.placeId);
        if(!detail)return "Ainda não consegui confirmar esse endereço no mapa. Digite outro endereço ou REINICIAR para começar de novo.";
        previous={...previous,label:detail.label};
      }
      if(destination && message.type==="location") return destDetails;
      if(intake.greeting){
        if(previous)return confirmationCard(req,phase,previous);
        return aiIntake?(destination?"Olá! Pra onde você vai?":"Olá! De onde você vai sair? Pode me dizer o endereço ou nome do lugar."):(destination?"Olá! Seu embarque está confirmado. Pra onde você vai?":"Olá! Onde você está? "+locationRequest);
      }
      if(!destination&&intake.destination&&!req.destination_first){
        const desired=intake.destination;
        if(addressQuery(desired)||publicQuery(desired,publicNameAllowed(desired))){
          errorCheck(await supabase.from("nave_wa_ride_requests").update({
            destination_label:deferredDestinationPrefix+statedAddress(desired),
            destination_lat:null,destination_lng:null,destination_confirmed_at:null,...clearGoogle("destination"),
          }).eq("id",req.id).eq("status","draft"),"remember_unconfirmed_destination");
        }
        if(intake.pickup)return handle(contactId,{type:"text",text:{body:intake.pickup}},false);
        return (intake.tone==="direct"?"Onde posso te buscar? ":"Entendi! Onde posso te buscar? ")+locationRequest;
      }
      if(aiIntake&&destination&&intake.pickup&&!intake.destination&&!req.destination_first){
        const corrected=intake.pickup;
        if(addressQuery(corrected)||publicQuery(corrected,publicNameAllowed(corrected))){
          errorCheck(await supabase.from("nave_wa_ride_requests").update({
            pickup_label:null,pickup_lat:null,pickup_lng:null,pickup_confirmed_at:null,...clearGoogle("pickup"),
            destination_label:null,destination_lat:null,destination_lng:null,destination_confirmed_at:null,...clearGoogle("destination"),
            route_distance_m:null,route_duration_s:null,updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
          }).eq("id",req.id).eq("status","draft"),"correct_pickup");
          await updateState(contactId,"awaiting_pickup",req.id);
          return handle(contactId,{type:"text",text:{body:corrected}},false);
        }
      }
      if(req.destination_first&&destination&&intake.pickup){
        const origin=intake.pickup;
        if(addressQuery(origin)||publicQuery(origin,publicNameAllowed(origin))){
          errorCheck(await supabase.from("nave_wa_ride_requests").update({
            pickup_label:deferredDestinationPrefix+statedAddress(origin),pickup_lat:null,pickup_lng:null,pickup_confirmed_at:null,...clearGoogle("pickup"),
          }).eq("id",req.id).eq("status","draft"),"hold_pickup");
        }
        if(intake.destination)return handle(contactId,{type:"text",text:{body:intake.destination}},false);
        return "Entendi de onde você sai. Pra onde você vai?";
      }
      if(req.destination_first&&!destination&&intake.destination){
        const corrected=intake.destination;
        if(addressQuery(corrected)||publicQuery(corrected,publicNameAllowed(corrected))){
          errorCheck(await supabase.from("nave_wa_ride_requests").update({
            destination_label:null,destination_lat:null,destination_lng:null,destination_confirmed_at:null,...clearGoogle("destination"),
            pickup_label:null,pickup_lat:null,pickup_lng:null,pickup_confirmed_at:null,...clearGoogle("pickup"),
            route_distance_m:null,route_duration_s:null,updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
          }).eq("id",req.id).eq("status","draft"),"correct_destination");
          await updateState(contactId,"awaiting_destination",req.id);
          return handle(contactId,{type:"text",text:{body:corrected}},false);
        }
      }
      const explicitCorrection=aiIntake&&message.type==="text"&&text.match(/^(?:(?:desculpa|errei|na verdade|corrigindo)[, ]+)+(?:(?:é|e|fica)\s+)?(.+)$/iu);
      const replacement=explicitCorrection?.[1]?.trim()??intake.correction;
      if(replacement&&!(intake.pickup&&destination)&&
          (addressQuery(replacement)||publicQuery(replacement,publicNameAllowed(replacement))||catalog.search(replacement).kind==="point")) {
        // Invalidate the older unconfirmed card before searching for its replacement.
        errorCheck(await supabase.from("nave_wa_ride_requests").update({
          [phase+"_label"]:null,[phase+"_lat"]:null,[phase+"_lng"]:null,
          [phase+"_confirmed_at"]:null,...clearGoogle(phase),route_distance_m:null,route_duration_s:null,
          updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
        }).eq("id",req.id).eq("status","draft"),"replace_unconfirmed_address");
        if(googleEnabled)errorCheck(await supabase.from("nave_wa_conversation_states").update({address_options:null,address_attempts:0}).eq("contact_id",contactId),"clear_address_options");
        return handle(contactId,{type:"text",text:{body:replacement}},false);
      }
      let answer = pointCommand(message,req,phase,previous);
      // An ordinary yes is valid only for the current pending point and a fresh
      // inbound timestamp; delayed messages cannot approve an earlier revision.
      if(aiIntake&&!answer&&affirmative&&message.type==="text"&&previous&&!state.address_options){
        const stamp=Number(message.timestamp)*1000;
        const revisionTime=Date.parse(req.updated_at);
        const currentRevision=confirmationCard(req,phase,previous).buttons[0].id;
        if(req.natural_card_revision===currentRevision&&Number.isFinite(stamp)&&Number.isFinite(revisionTime)&&stamp>=Math.ceil(revisionTime/1000)*1000&&Date.now()-stamp<5*60*1000&&stamp<=Date.now()+60000)answer="yes";
      }
      if (answer === "stale") return "Este botão ou código não é do ponto atual. Use a confirmação mais recente.";
      if (answer === "no") {
        if(googleEnabled)errorCheck(await supabase.from("nave_wa_conversation_states").update({address_options:null}).eq("contact_id",contactId),"clear_address_options");
        errorCheck(await supabase.from("nave_wa_ride_requests").update({
          [phase+"_label"]:null,[phase+"_lat"]:null,[phase+"_lng"]:null,
          [phase+"_confirmed_at"]:null,route_distance_m:null,route_duration_s:null,...clearGoogle(phase),
          updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
        }).eq("id",req.id).eq("status","draft"),"clear_unconfirmed_point");
        return destination ? destDetails : "Envie outro pino, o nome do lugar ou o endereço. Nenhuma tarifa foi calculada.";
      }
      if (answer !== "yes") {
        if(aiIntake&&verbalControl&&previous)return "Tudo bem! Toque em Confirmar ou Corrigir na mensagem acima.";
        const waitingPin = previous===null && String(req[phase+"_label"]||"").startsWith(statedPrefix);
        const requestPin = aiIntake?"Qual ponto de referência fica perto? Se preferir, pode compartilhar sua localização.":"Toque em 📎 Localização e compartilhe sua localização.";
        async function rememberAndAskForPin(value) {
          const label=statedPrefix+statedAddress(value);
          errorCheck(await supabase.from("nave_wa_ride_requests").update({
            [phase+"_label"]:label,[phase+"_lat"]:null,[phase+"_lng"]:null,[phase+"_confirmed_at"]:null,
            route_distance_m:null,route_duration_s:null,...clearGoogle(phase),
            updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
          }).eq("id",req.id).eq("status","draft"),"save_address_waiting_pin");
          return aiIntake?"Anotei seu endereço. "+requestPin:"Anotei o endereço, mas não confirmei o número no mapa. "+requestPin+" Não precisa digitar o endereço de novo. Nenhuma tarifa foi calculada.";
        }
        const button=message.interactive?.button_reply?.id;
        const selection=(typeof button==="string"?button:text).match(/^(?:nave_lugar_|lugar +)([0-9a-f]{14})[_ ](\d{1,5})$/i);
        const revision=createHash("sha256").update(JSON.stringify([req.id,phase,req.updated_at])).digest("hex").slice(0,14);
        let point, googleLabel, selectionLookup;
        const addressState=state.address_options?.phase===phase?state.address_options:null;
        if(googleEnabled&&message.type==="location"){
          point=locationFrom(message);
          if(point&&insideTestArea(point.lat,point.lng)){
            googleLabel=await reverseGeocode({point,key:googleKey,fetcher:googleFetch});
          }
        }
        if(googleEnabled&&!point&&message.type==="text"&&addressState&&
            ((Array.isArray(addressState.ids)&&/^[1-3]$/.test(cmd)) ||
             (addressState.streetPlaceId&&/^\d{1,6}[a-z]?$/.test(cmd)))){
          const pending=addressState;
          const id=pending.streetPlaceId??pending.ids[Number(cmd)-1];
          const number=pending.streetPlaceId?cmd:pending.number;
          if(!id)return "Escolha uma das opções da lista.";
          const chosen=await googlePlaceDetails({key:googleKey,id,fetcher:googleFetch});
          if(chosen?.city===pending.city&&chosen.isStreet){
            if(!number){
              errorCheck(await supabase.from("nave_wa_conversation_states").update({address_options:{phase,streetPlaceId:id,city:pending.city}}).eq("contact_id",contactId),"save_street_selection");
              return "Qual é o número nessa rua?";
            }
            selectionLookup=chosen.name+" "+number+", "+pending.city;
          }else if(chosen?.city===pending.city){
            point=independentlyMapped(chosen,number);
            if(point)googleLabel=chosen.label;
            else if(googleRoute&&chosen.verifiedPremise){
              // Only an ID offered in this current list may be selected.
              // A numbered address also requires the original user query to
              // yield that same strictly verified Geocoding result again.
              let hit=number?null:{...chosen,locationType:"PUBLIC_PLACE"};
              if(number&&pending.originalAddress){
                const verified=await lookupGoogle(pending.originalAddress,{address:true,complete:true});
                hit=[...(verified?.options??[]),verified].find(x=>x?.placeId===id&&["ROOFTOP","RANGE_INTERPOLATED"].includes(x.locationType))??null;
              }
              const candidate=await googleCandidate(hit,pending.originalAddress??"Local escolhido pelo passageiro");
              if(candidate){point=candidate.point;googleLabel=candidate.label;}
            }
          }
          if(!point&&!selectionLookup)return destination?"Qual é a entrada ou um ponto de referência perto dessa opção?":locationRequest;
        }
        const correction=composeDistrict(addressState?.correction,text);
        if(googleEnabled&&!point&&message.type==="text"&&!selection&&
            (selectionLookup||correction||(!verbalControl&&!/^[0-9]+$/.test(cmd)))){
          const hint=selectionLookup??correction??intake.value;
          const parsed=addressQuery(hint);
          const hit=await lookupGoogle(hint,{address:true,allowName:publicNameAllowed(hint),complete:true});
          if(hit?.label){
            point=independentlyMapped(hit,parsed?.number);
            if(point)googleLabel=hit.label;
            else {const choice=await googleCandidate(hit,selectionLookup?text:hint);if(choice){point=choice.point;googleLabel=choice.label;}}
          }
          const options=(hit?.options??hit?.streetOptions??[]).filter(p=>p.placeId).slice(0,3);
          if(!point&&options.length){
            errorCheck(await supabase.from("nave_wa_conversation_states").update({address_options:{phase,ids:options.map(p=>p.placeId),number:parsed?.number??null,city:parsed?.city??options[0].city??"Toledo",...(parsed&&!selectionLookup?{originalAddress:hint}:{})}}).eq("contact_id",contactId),"save_address_options");
            return "Achei estas opções ("+options.length+"):\n"+options.map((p,i)=>(i+1)+". "+p.label).join("\n")+"\nResponda com o número da opção certa."+googleCredit;
          }
          if(!point){
            const attempts=Math.min((state.address_attempts??0)+1,20);
            errorCheck(await supabase.from("nave_wa_conversation_states").update({address_attempts:attempts,address_options:parsed&&!selectionLookup?{phase,correction:recoveryAddress(parsed)}:null}).eq("contact_id",contactId),"save_address_attempt");
            const category=hit?.streetOnly?"number_unverified":hit?.label?"route_point_unverified":parsed?"no_number_match":"no_place_match";
            const city=parsed?.city??"Toledo";
            const log=await supabase.rpc("nave_record_address_search_failure",{p_city:city,p_phase:phase,p_reason:category});
            if(log.error)console.warn("NAVE address failure metrics unavailable");
            const fallback=destination?"Qual ponto de referência fica perto do destino?":locationRequest;
            if(hit?.streetOnly){
              const {street,number}=hit.streetOnly;
              return "Achei "+street+", mas não localizei o número "+number+". "+(attempts>1?fallback:destination?"Tem um comércio ou uma esquina perto desse número?":"Tem uma esquina perto desse número ou prefere compartilhar sua localização?")+googleCredit;
            }
            if(hit?.label){
              return "Achei *"+hit.label+"* no Google Maps, mas ainda preciso confirmar um ponto de chegada. "+fallback+googleCredit;
            }
            const local=catalog.search(hint);
            if(local.kind==="point"&&local.point?.specific!==false)point=local.point;
            else return aiIntake?friendlyClarification(intake.clarification,"Vamos encontrar esse lugar juntos. Qual é o bairro ou um ponto de referência perto dele?"):(attempts>1?fallback:destination?"Qual é o bairro ou o nome de um lugar perto do destino?":"Qual é o bairro ou um lugar conhecido perto de onde você está?");
          }
        }
        if(point) {
          // Routing coordinates come from the passenger or the independent local catalog.
        } else if(selection) {
          point=selection[1].toLowerCase()===revision ? catalog.placePoint(Number(selection[2])) : null;
          if(!point) return destination ? "Essa opção não vale mais. "+destDetails : "Essa opção não vale mais. Digite o endereço de novo ou mande um pino.";
          if(!point.specific) return "Encontrei *"+point.label+"*, mas a localização ainda não está clara. "+(destination?destDetails:requestPin)+" Nenhuma tarifa foi calculada.";
        } else if (message.type === "interactive" || verbalControl) {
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
            return waitingPin ? (aiIntake?"Já anotei o endereço. ":"Já anotei o endereço completo. Agora só falta o pino. ")+requestPin
              : "Só o número não identifica o local. Envie rua e número juntos, ou mande o pino.";
          }
          const result=point?{kind:"point",point}:catalog.search(intake.value);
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
        if (!point || (!point.placeId&&!insideTestArea(point.lat,point.lng))) {
          if(destination) return aiIntake?friendlyClarification(intake.clarification,"Vamos encontrar esse lugar juntos. Você sabe algum ponto de referência perto dele?"):"Não consegui localizar o destino. "+destDetails+" Nenhuma tarifa foi calculada.";
          return aiIntake?friendlyClarification(intake.clarification,"Vamos achar um lugar fácil de encontrar. Qual é o bairro ou algum ponto de referência perto de você?"):"Não consegui identificar um ponto único e seguro. Toque em 📎 Localização e envie o pino certo. Nenhuma tarifa foi calculada.";
        }
        if(googleEnabled&&addressState)errorCheck(await supabase.from("nave_wa_conversation_states").update({address_options:null}).eq("contact_id",contactId),"clear_address_options");
        const saved=errorCheck(await supabase.from("nave_wa_ride_requests").update({
          [phase+"_label"]:point.label,[phase+"_lat"]:point.lat??null,[phase+"_lng"]:point.lng??null,
          ...clearGoogle(phase),...(point.placeId?{[phase+"_google_place_id"]:point.placeId}:{}),
          [phase+"_confirmed_at"]:null,route_distance_m:null,route_duration_s:null,
          updated_at:new Date(Math.max(Date.now(),(Date.parse(req.updated_at)||0)+1)).toISOString(),
        }).eq("id",req.id).eq("status","draft").select("id,updated_at").single(),"save_pending_point");
        const card=confirmationCard(saved,phase,googleLabel?{...point,label:googleLabel,source:null}:point);
        if(aiIntake){
          errorCheck(await supabase.from("nave_wa_ride_requests").update({natural_card_revision:card.buttons[0].id})
            .eq("id",req.id).eq("status","draft").eq("updated_at",saved.updated_at),"bind_natural_confirmation");
        }
        if(aiIntake)card.text=card.text.replace("📍 Confirme o "+(destination?"destino":"embarque")+":",
          intake.tone==="patient"?"Vamos conferir o endereço com calma:":intake.tone==="direct"?"É neste endereço que "+(destination?"vamos chegar":"vou te buscar")+"?":"Encontrei este endereço. É aqui?");

        return googleLabel?{...card,text:card.text+googleCredit}:card;
      }
      if(phase==="destination"&&req.destination_first&&!req.pickup_confirmed_at){
        errorCheck(await supabase.from("nave_wa_ride_requests").update({
          destination_confirmed_at:new Date().toISOString(),...(previous?.placeId?{destination_google_confirmed_id:previous.placeId}:{}),updated_at:new Date().toISOString(),
        }).eq("id",req.id).eq("status","draft"),"confirm_destination_first");
        await updateState(contactId,"awaiting_pickup",req.id);
        const held=String(req.pickup_label??"");
        if(held.startsWith(deferredDestinationPrefix)){
          const hint=held.slice(deferredDestinationPrefix.length);
          if(addressQuery(hint)||publicQuery(hint,publicNameAllowed(hint)))return handle(contactId,{type:"text",text:{body:hint}},false);
        }
        return "Perfeito! E de onde você vai sair?";
      }
      if (phase === "pickup"&&!req.destination_confirmed_at) {
        errorCheck(await supabase.from("nave_wa_ride_requests").update({
          pickup_confirmed_at:new Date().toISOString(),...(previous?.placeId?{pickup_google_confirmed_id:previous.placeId}:{}),updated_at:new Date().toISOString(),
        }).eq("id",req.id).eq("status","draft"),"confirm_pickup");
        await updateState(contactId,"awaiting_destination",req.id);
        warm();
        const held=String(req.destination_label??"");
        if(held.startsWith(deferredDestinationPrefix)&&req.destination_lat==null&&req.destination_lng==null){
          const hint=held.slice(deferredDestinationPrefix.length);
          if(addressQuery(hint)||publicQuery(hint,publicNameAllowed(hint)))return handle(contactId,{type:"text",text:{body:hint}},false);
        }
        return aiIntake?"Perfeito, embarque confirmado! Pra onde vamos?":"✅ Embarque confirmado. Agora digite o endereço ou o nome do destino.";
      }
      const destinationFirst=phase==="pickup"&&req.destination_first===true;
      if(phase==="pickup"&&!destinationFirst)return "Pra onde você vai?";
      let pickup=destinationFirst?previous:fromRow(req,"pickup");let point=destinationFirst?fromRow(req,"destination"):previous;
      if(destinationFirst){
        if(!req.destination_confirmed_at||!point)return "Pra onde você vai?";
        if(point.placeId){
          if(req.destination_google_confirmed_id!==point.placeId||!googleRoute)return "Precisamos conferir novamente o destino.";
          const detail=await fullGooglePoint(point.placeId);
          if(!detail)return "Pode me informar o destino novamente?";
          point={...point,label:detail.label};
        }
      }
      const usesGoogle=Boolean(pickup?.placeId||point?.placeId);
      if(pickup?.placeId){
        if((!destinationFirst&&req.pickup_google_confirmed_id!==pickup.placeId)||!googleRoute)return "Ainda precisamos confirmar o embarque. Digite REINICIAR para conferir os locais.";
        const detail=await fullGooglePoint(pickup.placeId);
        if(!detail)return "Não consegui reconfirmar o embarque no mapa. Nenhum valor foi calculado.";
        pickup={...pickup,label:detail.label};
      }
      let route;
      try {
        if(!pickup||!point)throw Error("Invalid points");
        if(usesGoogle){
          if(!googleRoute)throw Error("Google Routes unavailable");
          const eligible=p=>p.placeId?p:{...p,source:"independent"};
          route=await googleRoute(eligible(pickup),eligible(point));
        }else{
          if(!insideTestArea(pickup.lat,pickup.lng)||!insideTestArea(point.lat,point.lng))throw Error("Invalid points");
          try{route=await routeFor(pickup,point);}catch(error){if(!retryableRoutingError(error))throw error;route=await routeFor(pickup,point);}
        }
        if(!Number.isFinite(route?.distance)||route.distance<100||!Number.isFinite(route.duration)||route.duration<15)
          throw Error("Invalid route");
      } catch (error) {
        // Diagnostics contain neither passenger details nor route coordinates.
        const status=Number.isInteger(error?.routingStatus)?error.routingStatus:null;
        const temporary=retryableRoutingError(error);
        console.warn("NAVE routing quote deferred",status??(temporary?"temporary":"invalid_result"));
        const card=confirmationCard(req,phase,previous);
        const code=card.buttons[0].id.slice("nave_point_yes_".length).slice(0,10).toUpperCase();
        const correct=card.buttons[1];
        if(status===422) return {...card,location:null,
          text:aiIntake?"Os endereços estão salvos. Qual é a entrada ou referência mais próxima? Toque em Corrigir para alterar.":"Seu embarque está salvo. Confira o endereço do destino ou diga o nome de uma entrada próxima. Toque em *Corrigir* ou escreva *CORRIGIR "+code+"*. Nenhuma tarifa foi calculada.",
          buttons:[correct]};
        return {...card,location:null,
          text:aiIntake?"Seus endereços estão salvos. Toque em Tentar novamente, sem preencher tudo de novo.":"Seus endereços estão salvos. Toque em *Tentar novamente* pra consultar o valor, sem preencher tudo de novo. Se preferir, escreva *CONFIRMAR "+code+"*.",
          buttons:[{...card.buttons[0],title:"Tentar novamente"},correct]};
      }
      if(route.distance>maxPilotRouteMeters){
        return "⚠️ A rota encontrada deu "+(route.distance/1000).toFixed(1).replace(".",",")+" km, acima do limite desta consulta. Não vou calcular tarifa. Digite *REINICIAR* para conferir o embarque e o destino.";
      }
      const cents=quoteCents(route);
      // Cotação confirmada vira corrida comercial também quando o ponto veio do Google.
      // Coordenadas do Google continuam fora do banco; distância e tempo da tarifa ficam gravados.
      const commercial = commercialQuoteEligible({
        pickup, destination: point, dispatchEnabled,
        driverAcceptance: process.env.NAVE_COMMERCIAL_DRIVER_ACCEPTANCE === "true",
        paymentReady: paymentReady(),
      });
      const quoteUntil=new Date(Date.now()+10*60*1000).toISOString();
      errorCheck(await supabase.from("nave_wa_ride_requests").update({
        [phase+"_confirmed_at"]:new Date().toISOString(),
        route_distance_m:(usesGoogle&&!commercial)?null:route.distance,
        route_duration_s:(usesGoogle&&!commercial)?null:route.duration,
        ...(usesGoogle?{[phase+"_google_confirmed_id"]:previous.placeId??null,google_quote_until:quoteUntil,commercial_quote_until:null}:{}),
        fare_quote_cents:cents,quote_is_test_only:true,
        ...(commercial?{commercial_quote_until:quoteUntil}:{}),
        updated_at:new Date().toISOString(),
      }).eq("id",req.id).eq("status","draft"),"save_quote_only");
      await updateState(contactId,"idle",null);
      const summary = "⚡ *NAVE — "+title+"*\n\n📍 Embarque: "+pickup.label+
        "\n🏁 Destino: "+point.label+
        "\n📏 "+(route.distance/1000).toFixed(1).replace(".",",")+" km · "+
        Math.max(1,Math.round(route.duration/60))+" min"+
        "\n💰 "+(commercial?"Valor":"Estimativa")+": *"+brl.format(cents/100)+"*";
      if (commercial) return {kind:"commercial_quote",text:summary+
        "\n\nEscolha o pagamento antecipado. Depois que um motorista aceitar, você recebe o link e a Nave só sai após a confirmação. Não pague diretamente ao motorista. Cotação válida por 10 minutos."+
        "\n\nToque em uma opção ou escreva PEDIR PIX "+req.id+" / PEDIR CARTAO "+req.id+
        (usesGoogle?"\nFonte: Google Maps":"\nRota: © OpenStreetMap — openstreetmap.org/copyright"),
        buttons:[{id:"nave_book_pix_"+req.id,title:"Solicitar com Pix"},{id:"nave_book_card_"+req.id,title:"Solicitar com cartão"}]};
      return summary+
        "\n\nNenhuma corrida foi reservada, nenhum motorista foi chamado e não houve cobrança."+
        (usesGoogle?"\nFonte: Google Maps":"\nDados de rota: © OpenStreetMap — openstreetmap.org/copyright");
    }
    if (state?.step === "awaiting_category") {
      await reset(contactId,state,"Consulta antiga encerrada após atualização");
      return aiIntake?"Essa conversa ficou antiga. Quer uma nova viagem?":"Esta consulta expirou. Envie *COTAR* para recomeçar.";
    }
    if (message.type === "location") return aiIntake?"Quer consultar uma viagem?":"NAVE ⚡ Para consultar o preço, envie *COTAR*.";
    return aiIntake?(smallTalk(text)?friendlyPrompt(text,"destination",intake.reply):"Oi! Estou por aqui para ajudar. Quer que eu te ajude com uma viagem?"):welcome;
  }

  return function handleOne(contactId, message) {
    // Serializa mensagens do mesmo remetente nesta instância do Node.
    const previous = locks.get(contactId) || Promise.resolve();
    const task = previous.catch(()=>{}).then(() => handle(contactId,message));
    locks.set(contactId,task);
    task.finally(() => { if(locks.get(contactId)===task)locks.delete(contactId); }).catch(()=>{});
    return aiIntake?task.then(humanize):task;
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
module.exports = { createPassengerFlow, probePublicRoute,liveGoogleConfigured };



