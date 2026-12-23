"use strict";

function startCommercialNotices(db, send, paymentLink) {
  let working = false;
  const timed = (q) => q.abortSignal(AbortSignal.timeout(8000));
  function checked(r) {
    if (r.error) throw r.error;
    return r.data;
  }
  async function deliver(event) {
    const r = checked(await timed(db.from("nave_wa_ride_requests")
      .select("status,passenger_contact_id,accepted_driver_id,accepted_vehicle_id,cancellation_reason")
      .eq("id",event.ride_id).eq("quote_is_test_only",false).single()));
    const canSend = event.kind === "expired" ? r.status === "expired" :
      ["accepted","arriving","in_progress","completed"].includes(r.status);
    if (canSend) {
      const contact = checked(await timed(db.from("nave_wa_contacts")
        .select("phone_e164").eq("id",r.passenger_contact_id).single()));
      if (!/^\+[1-9][0-9]{7,14}$/.test(contact?.phone_e164||"")) throw new Error("Invalid assigned recipient");
      let message = "Nenhum motorista aceitou a tempo. Nenhuma viagem foi iniciada. Se quiser, mande COTAR para tentar de novo.";
      if(event.kind==="expired"&&r.cancellation_reason==="Pagamento não confirmado no prazo")message="O prazo de pagamento terminou sem confirmação. Sua reserva foi liberada. Se precisar de outra corrida, mande COTAR.";
      if(event.kind==="payment_confirmed"){
        const paid=checked(await timed(db.rpc("nave_prepaid_confirmed",{p_ride:event.ride_id})));
        if(!paid){checked(await timed(db.from("nave_commercial_notices").update({delivered_at:new Date().toISOString()}).eq("id",event.notice_id).eq("leased_until",event.lease)));return;}
        message=r.status==="accepted"?"✅ Pagamento confirmado! Sua Nave está liberada para sair. Não é necessário pagar nada ao motorista.":"✅ Pagamento da sua corrida confirmado. Não é necessário pagar nada ao motorista.";
      }
      if (event.kind === "arriving") message = "A sua Nave chegou. Confira a placa antes de embarcar.";
      if (event.kind === "accepted") {
        const [driver,vehicle] = await Promise.all([
          timed(db.from("user_profiles").select("display_name").eq("user_id",r.accepted_driver_id).maybeSingle()),
          timed(db.from("vehicles").select("make,model,plate").eq("id",r.accepted_vehicle_id)
            .eq("driver_id",r.accepted_driver_id).single()),
        ]);
        const car = checked(vehicle), name = checked(driver)?.display_name?.trim();
        if (!car?.plate) throw new Error("Vehicle identity missing");
        message = "Uma Nave foi reservada para você.\n\nMotorista: "+(name||"Motorista NAVE")+
          "\nVeículo: "+car.make+" "+car.model+"\nPlaca: "+car.plate+
          "\n\nConfira a placa antes de embarcar.";
        if(paymentLink) {
          try {message+="\n\n"+await paymentLink(r.passenger_contact_id,event.ride_id);}
          catch{message+="\n\nSe quiser pagar, escreva PAGAR para receber o link.";}
        }
      }
      await send(contact.phone_e164.slice(1),message);
    }
    checked(await timed(db.from("nave_commercial_notices").update({delivered_at:new Date().toISOString()})
      .eq("id",event.notice_id).eq("leased_until",event.lease)));
  }
  async function tick() {
    if (working) return;
    working = true;
    try {
      const batch = checked(await timed(db.rpc("nave_take_commercial_notices")));
      await Promise.allSettled(batch.map(event=>deliver(event).catch(()=>{
        console.warn("NAVE commercial notification pending");
      })));
    } catch { console.warn("NAVE commercial notification worker unavailable"); }
    finally { working = false; }
  }
  const timer = setInterval(tick, 5000);
  timer.unref();
  void tick();
}
module.exports={startCommercialNotices};

