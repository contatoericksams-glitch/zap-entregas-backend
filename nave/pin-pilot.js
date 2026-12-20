"use strict";

const { randomUUID } = require("node:crypto");
const { confirmationCard, pointCommand } = require("./point-confirmation");

function createPinPilot({ allowed, routeFor, ecoFare, now = Date.now }) {
  let session, queue = Promise.resolve();
  const seen = new Map();
  const enabled = /^\+[1-9]\d{7,14}$/.test(allowed || "");
  const expiry = 20 * 60 * 1000;
  const stop = "Teste de pinos encerrado. Nenhuma corrida foi criada.";
  const brl = new Intl.NumberFormat("pt-BR", {style:"currency",currency:"BRL"});
  const prompt = name => "📍 Envie o pino "+(name==="pickup"?"do embarque":"do destino")+" (um local público) pelo clipe → Localização. Não envie endereço residencial. Para sair, digite CANCELAR.";
  function readPoint(msg) {
    const loc = msg.type === "location" && msg.location;
    if (!loc || typeof loc.latitude !== "number" || typeof loc.longitude !== "number") return null;
    const lat = loc.latitude, lng = loc.longitude;
    if (!(lat>=-25.15 && lat<=-24.50 && lng>=-54.12 && lng<=-53.43)) return null;
    return {lat,lng,label:"Ponto escolhido no mapa"};
  }
  async function handle(msg) {
    const cmd = String(msg.text?.body || "").trim().toUpperCase();
    if (cmd === "TESTE PINO") {
      session = {id:randomUUID(),expires:now()+expiry,phase:"pickup",rev:0};
      return "NAVE ⚡ Teste de confirmação, sem chamar motorista. Use dois locais públicos. Depois de confirmar os dois, a cotação de teste usa um serviço de rotas externo.\n\n"+prompt("pickup");
    }
    const pinReply = /^nave_point_/.test(msg.interactive?.button_reply?.id || "") || /^(CONFIRMAR|CORRIGIR)\s+[A-F0-9]{10}$/.test(cmd);
    if (!session || now() >= session.expires) {
      session = null;
      return pinReply ? "Esse botão é de um teste anterior. Digite TESTE PINO para recomeçar." : "Este número está liberado para o teste de pinos. Digite TESTE PINO para começar. Sem corrida real.";
    }
    if (cmd === "CANCELAR" || cmd === "PARAR" || cmd === "SAIR") {session=null; return stop;}
    const s=session, phase=s.phase, ref={id:s.id,updated_at:s.rev};
    const action=pointCommand(msg,ref,phase,s.pending);
    if (action==="stale") return "Esse botão não corresponde ao pino atual. Use a confirmação mais recente.";
    if (action==="no") {s.pending=null;s.rev++;return prompt(phase);}
    if (action==="yes") {
      if (phase==="pickup") {
        s.pickup=s.pending;s.pending=null;s.rev++;s.phase="destination";
        return "✅ Embarque confirmado. "+prompt("destination");
      }
      let route;
      try {route=await routeFor(s.pickup,s.pending);} catch {
        return "Não consegui calcular a rota. Tente confirmar de novo ou corrija o pino. Nenhuma tarifa foi calculada.";
      }
      const {distance,duration}=route || {};
      if (!Number.isFinite(distance)||!Number.isFinite(duration)||distance<100||distance>35000||duration<15||duration>86400) {
        return "A rota está fora do limite deste teste (35 km). Não calculei tarifa. Use Corrigir ou digite TESTE PINO.";
      }
      const amount=ecoFare(route);
      if (!Number.isSafeInteger(amount)||amount<0) return "A tarifa não pôde ser calculada. Nenhuma corrida foi criada.";
      session=null;
      return "✅ Embarque e destino confirmados.\n*Simulação Eco*: "+(distance/1000).toFixed(1).replace(".",",")+" km · "+brl.format(amount/100)+"\nSem corrida, motorista ou cobrança.";
    }
    const point=readPoint(msg);
    if (!point) return msg.type==="location" ? "Pino fora da região de teste. "+prompt(phase) : prompt(phase);
    s.pending=point;s.rev++;
    return confirmationCard({id:s.id,updated_at:s.rev},phase,point);
  }
  return async function pilot(from,msg) {
    if (!enabled || from!==allowed) return {handled:false};
    const next = queue.then(async()=>{
      for (const [key,val] of seen) if (val.until<=now()) seen.delete(key);
      if (seen.has(msg.id)) return {handled:true,reply:null};
      const reply=await handle(msg);
      if (reply===null) return {handled:false};
      if (seen.size>=200) seen.delete(seen.keys().next().value);
      seen.set(msg.id,{until:now()+expiry});
      return {handled:true,reply};
    });
    queue=next.catch(()=>{});
    return next;
  };
}
module.exports={createPinPilot};
