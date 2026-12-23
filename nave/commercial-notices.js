"use strict";

const {loadApprovedDriverPhoto,sendIdentificationWarning}=require("./driver-card");
const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
const checked=r=>{if(r.error)throw Error("NAVE notice database unavailable");return r.data;};
const clean=(s,max=80)=>String(s||"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,max);

function isRatingCommand(body){return /^\s*AVALIAR(?:\s|$)/i.test(String(body||""));}
async function ratePassengerRide(db,contactId,body){
  const match=/^AVALIAR\s+([1-5])(?:\s+([0-9a-f]{8}))?$/i.exec(String(body||"").trim());
  if(!match)return "Envie AVALIAR seguido de uma nota de 1 a 5. Para avaliar uma viagem específica, inclua o código da corrida informado ao final.";
  const state=checked(await timed(db.rpc("nave_rate_ride",{p_contact:contactId,p_stars:Number(match[1]),p_code:match[2]?.toLowerCase()||null})));
  if(state==="rated")return "Obrigado pela sua avaliação! Ela foi registrada.";
  if(state==="already_rated")return "A avaliação dessa corrida já está registrada. Obrigado!";
  if(state==="ambiguous")return "Não consegui identificar essa corrida pelo código. Envie AVALIAR e a nota para sua última viagem.";
  if(state==="invalid")return "A nota deve ser um número de 1 a 5.";
  return "Não encontrei uma corrida concluída sua nos últimos sete dias para avaliar.";
}
function formatDriverRating(summary){
  const total=Number(summary?.total),average=Number(summary?.average);
  if(summary?.total!=null&&total===0&&summary.average==null)return "Novo na NAVE (ainda sem avaliações)";
  if(Number.isSafeInteger(total)&&total>0&&Number.isFinite(average)&&average>=1&&average<=5)
    return "⭐ "+average.toLocaleString("pt-BR",{minimumFractionDigits:1,maximumFractionDigits:1})+"/5 ("+total+" "+(total===1?"avaliação":"avaliações")+")";
  return "Avaliação indisponível";
}
function startCommercialNotices(db, send, paymentLink, sendCard) {
  let working=false;
  async function deliver(event) {
    const r=checked(await timed(db.from("nave_wa_ride_requests")
      .select("status,passenger_contact_id,accepted_driver_id,accepted_vehicle_id,cancellation_reason")
      .eq("id",event.ride_id).eq("quote_is_test_only",false).single()));
    const contact=checked(await timed(db.from("nave_wa_contacts")
      .select("phone_e164").eq("id",r.passenger_contact_id).single()));
    const to=contact?.phone_e164||"";
    const validTo=/^\+[1-9][0-9]{7,14}$/.test(to);
    let message,photo=null;
    if(event.kind==="expired"&&r.status==="expired"){
      message=r.cancellation_reason==="Pagamento não confirmado no prazo"?
        "O prazo de pagamento terminou sem confirmação. Sua reserva foi liberada. Se precisar de outra corrida, mande COTAR.":
        "Nenhum motorista aceitou a tempo. Nenhuma viagem foi iniciada. Se quiser, mande COTAR para tentar de novo.";
    }
    if(event.kind==="payment_confirmed"&&["accepted","arriving","in_progress","completed"].includes(r.status))
      message=r.status==="accepted"?"✅ Pagamento confirmado! Sua Nave está liberada para sair. Não é necessário pagar nada ao motorista.":
        "✅ Pagamento da sua corrida confirmado. Não é necessário pagar nada ao motorista.";
    if(event.kind==="arriving"&&r.status==="arriving")message="A sua Nave chegou. Confira a placa antes de embarcar.";
    if(event.kind==="completed"&&r.status==="completed"){
      const code=String(event.ride_id).slice(0,8).toLowerCase();
      message="Obrigado por viajar com a NAVE! Como foi a sua corrida?\nEnvie AVALIAR e uma nota de 1 a 5 (1 = ruim, 5 = excelente).\nPara identificar esta corrida, inclua o código "+code+". Exemplo: AVALIAR 3 "+code+".";
    }
    if(event.kind==="accepted"&&["accepted","arriving"].includes(r.status)&&validTo){
      const [driver,vehicle,rating,recent]=await Promise.all([
        timed(db.from("user_profiles").select("display_name").eq("user_id",r.accepted_driver_id).maybeSingle()),
        timed(db.from("vehicles").select("make,model,plate").eq("id",r.accepted_vehicle_id)
          .eq("driver_id",r.accepted_driver_id).eq("status","approved").maybeSingle()),
        timed(db.rpc("nave_driver_rating",{p_driver:r.accepted_driver_id})),
        timed(db.from("nave_wa_message_events").select("received_at").eq("contact_id",r.passenger_contact_id)
          .eq("direction","incoming").gt("received_at",new Date(Date.now()-23*3600000).toISOString()).limit(1)),
      ]);
      const car=checked(vehicle),name=clean(checked(driver)?.display_name);
      const plate=clean(car?.plate,14).toUpperCase(),make=clean(car?.make,60),model=clean(car?.model,60);
      if(name&&plate&&make&&model){
        message="🚘 NAVE | Primeira Classe\nUma Nave foi reservada para você.\n\nMotorista: "+name+
          "\nVeículo: "+make+" "+model+"\nPlaca: "+plate+"\nAvaliações: "+formatDriverRating(checked(rating)?.[0])+
          "\n\nConfira a placa antes de embarcar.";
        // Do not download private photo at all unless the service window is open.
        if(sendCard&&checked(recent)?.length)photo=await loadApprovedDriverPhoto(db,r.accepted_driver_id);
      }else{
        message=null;
      }
    }
    const begin=async p=>checked(await timed(db.rpc("nave_begin_commercial_notice",{
      p_notice:event.notice_id,p_lease:event.lease,p_contact:r.passenger_contact_id,
      p_driver:r.accepted_driver_id,p_vehicle:r.accepted_vehicle_id,p_photo:p?.id||null
    })));
    let permission=await begin(photo);
    if(permission==="photo_changed"){
      // Approval was withdrawn or a different photo became latest; never send old bytes.
      photo=null;permission=await begin(null);
    }
    if(permission!=="send")return;
    // A durable pre-send claim prevents ambiguous transport retries and duplicate
    // private photographs. HTTP acceptance is not a passenger delivery guarantee.
    let outcome="uncertain",messageId=null;
    try {
      if(!validTo)throw Error("NAVE notice recipient/status changed");
      if(event.kind==="accepted"){
        const result=photo&&sendCard&&message?
          await sendCard(to.slice(1),message,photo,paymentLink?()=>paymentLink(r.passenger_contact_id,event.ride_id):undefined,
            async()=>checked(await timed(db.rpc("nave_identification_ready",{p_ride:event.ride_id,p_caption:true})))===true):
          await sendIdentificationWarning(to.slice(1),send);
        outcome=result?.outcome==="accepted"?"accepted":"identification_incomplete";
        if(outcome==="accepted")messageId=result.messageId;
      }else{
        if(!message)throw Error("NAVE notice ride status changed");
        await send(to.slice(1),message);outcome="accepted";
      }
    }catch{console.warn("NAVE commercial notification requires review");}
    if(!checked(await timed(db.rpc("nave_finish_commercial_notice",{
      p_notice:event.notice_id,p_lease:event.lease,p_outcome:outcome,p_message_id:messageId
    }))))console.warn("NAVE commercial notification confirmation pending");
  }
  async function tick() {
    if(working)return;working=true;
    try {
      const batch=checked(await timed(db.rpc("nave_take_commercial_notices")));
      await Promise.allSettled(batch.map(event=>deliver(event).catch(()=>console.warn("NAVE commercial notification pending"))));
    }catch{console.warn("NAVE commercial notification worker unavailable");}
    finally{working=false;}
  }
  const timer=setInterval(tick,5000);timer.unref();void tick();
}
module.exports={startCommercialNotices,isRatingCommand,ratePassengerRide,formatDriverRating};
