"use strict";
const crypto=require("node:crypto");
const express=require("express");
const {money,emailValid,orderId,makeClient,inspectCreated,classify,verifySignature}=require("./mp-client");
const BASE="https://nave-whatsapp-backend.onrender.com";
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
const checked=q=>{if(q.error)throw Error("payment db unavailable");return q.data;};
const cleanUrl=(url,id)=>{try{const u=new URL(url);return u.protocol==="https:"&&u.hostname==="www.mercadopago.com.br"&&u.pathname==="/checkout/v1/redirect"&&u.searchParams.get("order_id")===id?u.href:null;}catch{return null;}};
const page=(res,status,title,body)=>res.status(status).set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'","X-Content-Type-Options":"nosniff"}).type("html").send('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NAVE | Pagamento</title><style>body{background:#07101d;color:white;font:16px system-ui;max-width:420px;margin:12vh auto;padding:22px}h1{margin:0 0 12px}h1 img{display:block;height:36px;width:auto}main{background:#1c2f45;padding:24px;border-radius:20px}input,button{box-sizing:border-box;width:100%;padding:14px;border-radius:10px;margin-top:10px;font:inherit}button{background:#42d6ba;border:0;color:#101b2b;font-weight:700}small{color:#ccd8e3}</style><main><h1><img src="/static/brand/nave-logo-white.svg" alt="NAVE" width="168" height="37"></h1><h2>'+title+'</h2>'+body+'</main></html>');
function createMpService(db,env=process.env,fetcher=fetch){
  const testToken=env.MERCADO_PAGO_TEST_ACCESS_TOKEN||"";
  const liveToken=env.MERCADO_PAGO_ACCESS_TOKEN||"";
  const liveSecret=env.MERCADO_PAGO_WEBHOOK_SECRET||"";
  const testSecret=env.MERCADO_PAGO_TEST_WEBHOOK_SECRET||"";
  const expectedApp=env.MERCADO_PAGO_EXPECTED_APP_ID||"";
  const expectedSeller=env.MERCADO_PAGO_EXPECTED_SELLER_ID||"";
  const productionCredential=()=>Boolean(liveToken&&/^\d+$/.test(expectedApp)&&/^\d+$/.test(expectedSeller)&&!liveToken.startsWith("TEST-")&&liveToken!==testToken);
  const canReconcile=()=>Boolean(db&&productionCredential()&&liveSecret);
  const enabled=()=>Boolean(canReconcile()&&env.NAVE_COMMERCIAL_DISPATCH==="true"&&env.NAVE_MP_PAYMENTS==="true"&&env.NAVE_MP_ALLOW_CARD==="true");
  let liveState="not_configured", liveCheckedAt=0, liveBusy=false;
  const readyForNew=()=>enabled()&&liveState==="pix_and_card_listed"&&Date.now()-liveCheckedAt<10*60*1000;
  async function liveProbe(){
    if(!productionCredential()){liveState="credentials_missing_or_not_separated";return liveState;}
    if(liveBusy)return liveState;
    liveBusy=true;
    try{
      const mp=client(), owner=await mp.me();
      if(String(owner?.id)!==expectedSeller){liveState="seller_mismatch";return liveState;}
      const methods=await mp.methods();
      if(!Array.isArray(methods)){liveState="provider_validation_pending";return liveState;}
      const available=methods.filter(m=>m.status==="active");
      const pix=available.some(m=>m.id==="pix"&&m.payment_type_id==="bank_transfer");
      const card=available.some(m=>["credit_card","debit_card"].includes(m.payment_type_id));
      liveState=pix?(card?"pix_and_card_listed":"card_not_listed"):(card?"pix_not_listed":"pix_and_card_not_listed");
      return liveState;
    }catch(e){liveState=e.httpStatus?"provider_http_"+e.httpStatus:"provider_validation_pending";return liveState;}
    finally{
      liveCheckedAt=Date.now();liveBusy=false;
    }
  }
  const liveStatus=()=>({connection:liveState,signatureConfigured:Boolean(liveSecret),readyForNew:readyForNew()});
  const allowCard=()=>env.NAVE_MP_ALLOW_CARD==="true";
  const emailKey=/^[a-f0-9]{64}$/i.test(env.NAVE_MP_EMAIL_KEY||"")?Buffer.from(env.NAVE_MP_EMAIL_KEY,"hex"):null;
  async function savedEmail(contact){
    if(!emailKey||!contact)return null;
    const row=checked(await timed(db.from("nave_payment_profiles").select("email_encrypted").eq("contact_id",contact).maybeSingle()));
    if(!row)return null;
    try{
      const [iv,tag,body]=row.email_encrypted.split(".");
      const decipher=crypto.createDecipheriv("aes-256-gcm",emailKey,Buffer.from(iv,"base64url"));
      decipher.setAAD(Buffer.from(contact));decipher.setAuthTag(Buffer.from(tag,"base64url"));
      const e=Buffer.concat([decipher.update(Buffer.from(body,"base64url")),decipher.final()]).toString("utf8");
      return emailValid(e)?e:null;
    }catch{return null;}
  }
  async function rememberEmail(contact,email){
    if(!emailKey||!contact)return;
    const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv("aes-256-gcm",emailKey,iv);
    cipher.setAAD(Buffer.from(contact));const body=Buffer.concat([cipher.update(email,"utf8"),cipher.final()]);
    const encrypted=[iv,cipher.getAuthTag(),body].map(x=>x.toString("base64url")).join(".");
    checked(await timed(db.from("nave_payment_profiles").upsert({contact_id:contact,email_encrypted:encrypted,consented_at:new Date().toISOString()},{onConflict:"contact_id"})));
  }
  async function forgetEmail(contact){if(!db)return;checked(await timed(db.from("nave_payment_profiles").delete().eq("contact_id",contact)));}
  const client=()=>makeClient(liveToken,fetcher);
  let probe="not_configured";
  async function testProbe(){
    if(!testToken)return probe;
    try{
      const t=makeClient(testToken,fetcher);
      const methods=await t.methods();
      if(!Array.isArray(methods)){probe="provider_validation_pending";return probe;}
      const pixListed=methods.some(m=>m.id==="pix");
      probe=pixListed?"authenticated_pix_listed":"authenticated_pix_not_listed";
      if(env.NAVE_MP_SANDBOX_PROBE!=="webhook"||!testSecret||testToken===liveToken||!expectedApp)return probe;
      // Stable idempotency key; one unpaid sandbox checkout order only. No live ride association.
      const params={reference:"nave-sandbox-20261223-webhook-v2",amount:100,email:"nave-sandbox@example.com",available:methods};
      const raw=await t.sandboxCreate(params,"c58644fd-9a64-43ef-8eca-fc19f8d6c631");
      const ref=inspectCreated(raw,{...params,test:true,expectedApp});
      const reread=await t.get(ref.id);
      if(reread.id!==ref.id||reread.external_reference!==params.reference||reread.status!=="created")throw Error("sandbox read mismatch");
      console.log("NAVE MP sandbox order verified: "+ref.id);
      probe=pixListed?"sandbox_order_created_and_verified":"sandbox_order_verified_pix_not_listed";return probe;
    }catch(e){probe=e.httpStatus?"provider_http_"+e.httpStatus:"provider_validation_pending";return probe;}
  }
  async function paymentLink(contactId,rideId=null){
    if(!enabled())return "O pagamento online ainda não está disponível. Fale com a central da NAVE.";
    const rows=checked(await timed(db.rpc("nave_mp_get_payment_link",{p_contact:contactId,p_allow_card:allowCard(),p_ride:rideId})));
    const p=rows?.[0];
    if(!p)return "Não encontrei uma corrida sua pronta para pagamento.";
    if(p.st==="paid")return "O pagamento da sua corrida já foi confirmado.";
    if(p.st==="identification_pending")return "Aguarde a identificação completa do motorista com foto e placa antes de pagar. Se não a receber, fale com a Central da NAVE. Não pague diretamente ao motorista.";
    if(p.st!=="pending"||!uuid.test(p.link_token||""))return "O pagamento precisa de revisão pela central. Não faça outro Pix.";
    return "Sua corrida: R$ "+money(Number(p.amount_cents)).replace(".",",")+".\nPague com segurança: "+BASE+"/pagamento/"+p.link_token+"\nSeu motorista só poderá sair quando a NAVE confirmar automaticamente o pagamento. Não pague diretamente ao motorista.";
  }
  async function identificationAccepted(rideId){
    return checked(await timed(db.rpc("nave_identification_accepted",{p_ride:rideId})))===true;
  }
  function identificationPendingPage(res){
    return page(res,409,"Identificação ainda não confirmada","<p>Aguarde o cartão do motorista com foto e placa. Fale com a Central da NAVE. Se já iniciou um pagamento, não faça outro; a central continuará acompanhando o pedido.</p>");
  }
  async function loadLink(token) {
    const o=checked(await timed(db.from("nave_mp_orders").select("*").eq("link_token",token).maybeSingle()));
    if(!o)return null;
    
    const r=checked(await timed(db.from("nave_wa_ride_requests").select("status,quote_is_test_only,fare_quote_cents,passenger_contact_id,web_passenger_id").eq("id",o.ride_id).maybeSingle()));
    if(!r||r.web_passenger_id||r.quote_is_test_only!==false||!["accepted","arriving","in_progress","completed"].includes(r.status)||Number(r.fare_quote_cents)!==Number(o.amount_cents))return null;
    if(["review","refunded","charged_back"].includes(o.status))return o;
    const existing=checked(await timed(db.from("nave_wa_payment_reconciliations").select("ride_id").eq("ride_id",o.ride_id).maybeSingle()));
    if(existing){const paid=checked(await timed(db.rpc("nave_prepaid_confirmed",{p_ride:o.ride_id})));return {...o,status:paid?"paid":"review"};}
    if(Date.now()-Date.parse(o.created_at)>24*3600000)return {...o,status:"expired"};
    return {...o,passenger_contact_id:r.passenger_contact_id,identificationAccepted:await identificationAccepted(o.ride_id)};
  }
  async function reconcile(id){
    const row=checked(await timed(db.from("nave_mp_orders").select("*").eq("mp_order_id",id).maybeSingle()));
    if(!row)return "not_found";
    if(String(row.mp_user_id)!==expectedSeller||String(row.mp_app_id)!==expectedApp)throw Error("order account mismatch");
    const raw=await client().get(id);
    const result=classify(raw,row,row.allow_card===true);
    if(result.kind==="paid")return checked(await timed(db.rpc("nave_mp_record_payment",{p_order:id,p_reference:result.reference,p_amount:result.amount,p_method:result.method})));
    if(result.kind!=="pending"){
      const state=["canceled","expired","failed","refunded","charged_back"].includes(result.kind)?result.kind:"review";
      checked(await timed(db.from("nave_mp_orders").update({status:state,provider_status_at:new Date().toISOString()}).eq("ride_id",row.ride_id)));
    }
    if(result.kind==="pending")checked(await timed(db.from("nave_mp_orders").update({provider_status_at:new Date().toISOString()}).eq("ride_id",row.ride_id)));
    return result.kind;
  }
  async function webCheckout(user,ride,email){
    if(!readyForNew()||env.NAVE_PASSENGER_WEB_COMMERCIAL!=="true"||!uuid.test(user||"")||!uuid.test(ride||"")||!emailValid(email))return {error:"indisponivel"};
    const rows=checked(await timed(db.rpc("nave_web_mp_prepare",{p_user:user,p_ride:ride,p_allow_card:allowCard()})));
    let o=rows?.[0];
    if(!o||o.status!=="pending"||!uuid.test(o.link_token||""))return {error:"identificacao"};
    if(o.mp_order_id){const url=cleanUrl(o.checkout_url,o.mp_order_id);return url?{checkoutUrl:url}:{error:"indisponivel"};}
    const hash=crypto.createHmac("sha256",liveSecret).update(o.link_token+"|"+email).digest("hex");
    const claimed=checked(await timed(db.rpc("nave_mp_claim_checkout",{p_token:o.link_token,p_hash:hash})));
    o=claimed?.[0];if(!o||o.ride_id!==ride)return {error:"indisponivel"};
    const mp=client(),available=await mp.methods();
    if(!await identificationAccepted(ride))return {error:"identificacao"};
    const params={reference:o.external_reference,amount:Number(o.amount_cents),email,allowCard:o.allow_card,choice:o.payment_choice,available};
    const result=inspectCreated(await mp.create(params,o.link_token),{...params,test:false,expectedApp});
    if(result.userId!==expectedSeller)throw Error("provider owner mismatch");
    checked(await timed(db.from("nave_mp_orders").update({mp_order_id:result.id,checkout_url:result.url,mp_user_id:result.userId,mp_app_id:result.appId}).eq("ride_id",o.ride_id).eq("status","pending").is("mp_order_id",null)));
    return {checkoutUrl:result.url};
  }
  function mount(app){
    app.get("/pagamento/:token",async(req,res)=>{
      if(!enabled()||!uuid.test(req.params.token))return res.sendStatus(404);
      try{
        const o=await loadLink(req.params.token);
        if(!o)return page(res,404,"Pagamento indisponível","<p>Consulte a central da NAVE.</p>");
        if(o.status==="paid")return page(res,200,"Pagamento confirmado","<p>Obrigado! Seu recibo será emitido após concluir a corrida.</p>");
        if(o.status!=="pending")return page(res,409,"Pagamento em revisão","<p>Não faça um segundo pagamento. Consulte a central.</p>");
        if(!o.identificationAccepted)return identificationPendingPage(res);
        if(o.mp_order_id){const url=cleanUrl(o.checkout_url,o.mp_order_id);if(url)return res.redirect(303,url);return res.sendStatus(503);}
        const hasSaved=Boolean(await savedEmail(o.passenger_contact_id));
        const reuse=hasSaved?'<form method="post"><input type="hidden" name="reuse" value="1"><button>Continuar com e-mail cadastrado</button></form><p>Ou usar outro e-mail:</p>':'';
        const consent=emailKey?'<label><input style="width:auto" type="checkbox" name="remember" value="1"> Guardar e-mail para próximas corridas (opcional)</label><br>':'';
        return page(res,200,"R$ "+money(Number(o.amount_cents)).replace(".",","),reuse+'<p>Informe seu e-mail, exigido pelo Mercado Pago para iniciar o pagamento.</p><form method="post"><label>E-mail<input type="email" name="email" maxlength="128" required autocomplete="email"></label>'+consent+'<button>Continuar no Mercado Pago</button></form><small>O e-mail será enviado ao Mercado Pago. Para apagar o e-mail salvo, escreva ESQUECER EMAIL no WhatsApp da NAVE.</small>');
      }catch{return res.sendStatus(503)}
    });
    app.post("/pagamento/:token",express.urlencoded({extended:false,limit:"2kb"}),async(req,res)=>{
      if(!enabled()||!uuid.test(req.params.token)||!(req.body?.reuse==="1"||emailValid(req.body?.email)))return res.sendStatus(400);
      if(req.get("origin")&&req.get("origin")!==BASE)return res.sendStatus(403);
      try{
        let o=await loadLink(req.params.token);
        if(!o||o.status!=="pending")return res.redirect(303,BASE+"/pagamento/"+req.params.token);
        if(!o.identificationAccepted)return identificationPendingPage(res);
        if(o.mp_order_id){const url=cleanUrl(o.checkout_url,o.mp_order_id);return url?res.redirect(303,url):res.sendStatus(503);}
        const email=req.body.reuse==="1"?await savedEmail(o.passenger_contact_id):req.body.email.trim().toLowerCase();
        if(!emailValid(email))return page(res,400,"E-mail indisponível","<p>Volte e informe seu e-mail.</p>");
        if(!readyForNew())return page(res,503,"Pagamento temporariamente indisponível","<p>Consulte a central da NAVE. Não faça transferências avulsas.</p>");
        const hash=crypto.createHmac("sha256",liveSecret).update(o.link_token+"|"+email).digest("hex");
        const claimed=checked(await timed(db.rpc("nave_mp_claim_checkout",{p_token:o.link_token,p_hash:hash})));
        if(!claimed?.length)return page(res,409,"Reserva indisponível","<p>Use o mesmo e-mail ou peça uma nova cotação à NAVE. Não faça transferências avulsas.</p>");
        o={...claimed[0],passenger_contact_id:o.passenger_contact_id};
        if(o.mp_order_id){const url=cleanUrl(o.checkout_url,o.mp_order_id);return url?res.redirect(303,url):res.sendStatus(503);}
        const mp=client(),available=await mp.methods();
        // The atomic claim checks identity under the ride lock. Recheck after
        // provider-method lookup too; never create a new provider order if the
        // approved photo/card was revoked or its state is uncertain.
        if(!await identificationAccepted(o.ride_id))return identificationPendingPage(res);
        const params={reference:o.external_reference,amount:Number(o.amount_cents),email,allowCard:o.allow_card,choice:o.payment_choice,available};
        const result=inspectCreated(await mp.create(params,o.link_token),{...params,test:false,expectedApp});
        if(result.userId!==expectedSeller)throw Error("provider owner mismatch");
        checked(await timed(db.from("nave_mp_orders").update({mp_order_id:result.id,checkout_url:result.url,mp_user_id:result.userId,mp_app_id:result.appId}).eq("ride_id",o.ride_id).eq("status","pending").is("mp_order_id",null)));
        if(req.body.remember==="1"&&req.body.reuse!=="1")await rememberEmail(o.passenger_contact_id,email);
        return res.redirect(303,result.url);
      }catch{return page(res,503,"Pagamento ainda não iniciado","<p>Tente novamente com o mesmo e-mail. Não faça transferências avulsas.</p>")}
    });
    app.post("/webhook/mercadopago",async(req,res)=>{
      const id=req.query["data.id"], isTest=typeof id==="string"&&id.startsWith("ORDTST");
      if(!orderId(id)||req.body?.data?.id!==id||req.body?.type!=="order")return res.sendStatus(400);
      // Test and production never share credentials or reconciliation.
      const secret=isTest?testSecret:liveSecret;
      if(!verifySignature({signature:req.get("x-signature"),requestId:req.get("x-request-id"),dataId:id,secret}))return res.sendStatus(403);
      try{
        if(isTest){if(!testToken||req.body?.live_mode!==false)return res.sendStatus(403);const order=await makeClient(testToken,fetcher).get(id);if(order.id!==id)return res.sendStatus(503);console.log("NAVE MP signed sandbox webhook verified: "+id);return res.sendStatus(200);}
        if(!canReconcile()||req.body?.live_mode!==true)return res.sendStatus(403);
        await reconcile(id);return res.sendStatus(200);
      }catch{return res.sendStatus(503);}
    });
  }
  let busy=false;
  async function poll(){
    if(!canReconcile()||busy)return;busy=true;
    try{
      const rows=checked(await timed(db.from("nave_mp_orders").select("mp_order_id").in("status",["pending","paid"]).not("mp_order_id","is",null).gte("created_at",new Date(Date.now()-48*3600000).toISOString()).order("provider_status_at",{ascending:true,nullsFirst:true}).limit(8)));
      for(const row of rows||[])try{await reconcile(row.mp_order_id);}catch{console.warn("NAVE MP payment check pending");}
    }catch{console.warn("NAVE MP reconciliation unavailable");}finally{busy=false;}
  }
  function start(){
    if(productionCredential()){
      void liveProbe().then(status=>console.log("NAVE MP production readiness: "+status));
      const probeTimer=setInterval(()=>void liveProbe(),5*60*1000);probeTimer.unref();
    }
    if(canReconcile()){const timer=setInterval(poll,60000);timer.unref();}
  }
  return {mount,paymentLink,webCheckout,start,testProbe,enabled,readyForNew,liveProbe,liveStatus,forgetEmail,probe:()=>probe};
}
module.exports={createMpService};
