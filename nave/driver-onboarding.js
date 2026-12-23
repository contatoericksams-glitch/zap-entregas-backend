"use strict";
const {createHash,createHmac,randomBytes,randomInt,randomUUID}=require("node:crypto");
const path=require("node:path");
const {createClient}=require("@supabase/supabase-js");
const ORIGIN="https://nave-whatsapp-backend.onrender.com";
const COOKIE="__Host-nave-driver-application";
const OPAQUE=/^[A-Za-z0-9_-]{43}$/;
const WA=/^55[1-9][0-9]{9,10}$/;
const CODE=/^CADASTRO MOTORISTA ([A-Za-z0-9_-]{22})$/i;
const sha=x=>createHash("sha256").update(x,"utf8").digest("hex");
const derive=(secret,label)=>createHmac("sha256",secret).update(label).digest("base64url");
const challengeCode=token=>derive(token,"nave-onboarding-whatsapp-v1").slice(0,22);
const inviteToken=token=>derive(token,"nave-onboarding-device-v1");
const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
const read=r=>{if(r.error)throw r.error;return r.data;};
const fetchLimited=(url,init={})=>fetch(url,{...init,signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
const fields="id,status,full_name,email,created_at,challenge_expires_at,expires_at,whatsapp_verified_at,email_verified_at,invite_hash,driver_id,otp_requested_at,phone_otp_mode";
function mountDriverOnboarding(app,db,env=process.env,{clientFactory=createClient,graphFetcher=fetch}={}){
  const configured=()=>Boolean(db&&env.NAVE_DRIVER_ONBOARDING==="true"&&env.NAVE_DRIVER_PIN==="true"&&env.NAVE_COMMERCIAL_DRIVER_ACCEPTANCE==="true"&&/^[a-f0-9]{64}$/i.test(env.NAVE_PIN_PEPPER||"")&&WA.test(env.NAVE_DRIVER_ONBOARDING_WA_ID||""));
  let verificationState=env.NAVE_DRIVER_ONBOARDING==="true"?"configuration_required":"disabled",verifying=false,templateState="disabled";
  const active=()=>configured()&&verificationState==="verified";
  async function verifyOfficialNumber(){
    if(!configured()){verificationState=env.NAVE_DRIVER_ONBOARDING==="true"?"configuration_required":"disabled";return false;}
    if(verifying)return active();
    const phoneId=env.META_PHONE_NUMBER_ID||"",graphVersion=env.META_GRAPH_VERSION||"v26.0",accessToken=env.META_ACCESS_TOKEN||"";
    if(!/^\d{6,30}$/.test(phoneId)||!/^v\d{1,3}\.\d{1,2}$/.test(graphVersion)||!accessToken){verificationState="provider_configuration_required";console.warn("NAVE onboarding: WhatsApp provider configuration required");return false;}
    verifying=true;verificationState="verifying";
    try{
      const url=new URL("https://graph.facebook.com/"+graphVersion+"/"+phoneId);
      url.searchParams.set("fields","display_phone_number,verified_name");
      const response=await graphFetcher(url.href,{method:"GET",headers:{Authorization:"Bearer "+accessToken},signal:AbortSignal.timeout(10000)});
      if(!response.ok){verificationState="provider_unavailable";console.warn("NAVE onboarding: WhatsApp provider unavailable");return false;}
      const meta=await response.json();
      const number=typeof meta?.display_phone_number==="string"?meta.display_phone_number.replace(/\D/g,""):"";
      if(!WA.test(number)||number!==env.NAVE_DRIVER_ONBOARDING_WA_ID){verificationState="number_mismatch";console.warn("NAVE onboarding: configured WhatsApp number mismatch");return false;}
      verificationState="verified";console.log("NAVE onboarding official WhatsApp verified: "+number);await verifyPhoneTemplate();return true;
    }catch{verificationState="provider_unavailable";console.warn("NAVE onboarding: WhatsApp provider unavailable");return false;}
    finally{verifying=false;}
  }
  const phoneOtpConfigured=()=>env.NAVE_DRIVER_ONBOARDING_PHONE_OTP==="true"&&/^[a-f0-9]{64}$/i.test(env.NAVE_PHONE_OTP_SECRET||"")&&/^\d{6,30}$/.test(env.NAVE_PHONE_OTP_TEMPLATE_ID||"")&&/^[a-z][a-z0-9_]{0,99}$/.test(env.NAVE_PHONE_OTP_TEMPLATE||"")&&/^[1-9][0-9]{0,5}$/.test(env.NAVE_PHONE_OTP_COST_CENTS||"")&&/^[1-9][0-9]{0,5}$/.test(env.NAVE_PHONE_OTP_DAILY_CAP_CENTS||"")&&Number(env.NAVE_PHONE_OTP_COST_CENTS)<=Number(env.NAVE_PHONE_OTP_DAILY_CAP_CENTS)&&Number(env.NAVE_PHONE_OTP_DAILY_CAP_CENTS)<=100000;
  async function verifyPhoneTemplate(){
    templateState=env.NAVE_DRIVER_ONBOARDING_PHONE_OTP==="true"?"configuration_required":"disabled";
    if(!phoneOtpConfigured())return;
    try{
      const url=new URL("https://graph.facebook.com/"+(env.META_GRAPH_VERSION||"v26.0")+"/"+env.NAVE_PHONE_OTP_TEMPLATE_ID);
      url.searchParams.set("fields","name,language,status,category");
      const response=await graphFetcher(url.href,{method:"GET",headers:{Authorization:"Bearer "+env.META_ACCESS_TOKEN},signal:AbortSignal.timeout(10000)});
      if(!response.ok){templateState="provider_unavailable";return;}
      const t=await response.json();
      templateState=t?.name===env.NAVE_PHONE_OTP_TEMPLATE&&t?.language==="pt_BR"&&t?.status==="APPROVED"&&t?.category==="AUTHENTICATION"?"verified":"not_approved";
    }catch{templateState="provider_unavailable";}
    console.log("NAVE phone OTP template: "+templateState);
  }
  const phoneOtpReady=()=>active()&&phoneOtpConfigured()&&templateState==="verified";
  // Require the full modern Brazilian mobile number. Do not silently change a
  // user-entered recipient; legacy eight-digit Meta IDs are handled in DB comparison.
  const phoneNumber=v=>{
    if(typeof v!=="string"||!/^\+?[0-9 ()-]{11,22}$/.test(v))return null;
    let n=v.replace(/\D/g,"");if(n.length===11)n="55"+n;
    return /^55[1-9][0-9]9[0-9]{8}$/.test(n)?"+"+n:null;
  };
  const phoneDigest=(token,id,code)=>createHmac("sha256",Buffer.from(env.NAVE_PHONE_OTP_SECRET,"hex")).update("nave-phone-otp-v1|"+token+"|"+id+"|"+code).digest("hex");
  const otpReady=()=>{
    if(!active()||env.NAVE_DRIVER_ONBOARDING_EMAIL_OTP!=="true")return false;
    try{const u=new URL(env.SUPABASE_URL);return u.protocol==="https:"&&u.host===env.NAVE_SUPABASE_AUTH_HOST&&Boolean(env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY);}catch{return false;}
  };
  const options={httpOnly:true,secure:true,sameSite:"strict",path:"/"};
  const security=res=>res.set({"Cache-Control":"no-store, private","Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"});
  const device=req=>{const value=(req.get("cookie")||"").split(/;\s*/).find(s=>s.startsWith(COOKIE+"="))?.slice(COOKIE.length+1);return OPAQUE.test(value||"")?value:null;};
  const lookup=async token=>token?read(await timed(db.from("nave_driver_onboarding").select(fields).eq("browser_hash",sha(token)).maybeSingle())):null;
  const live=row=>row&&Date.parse(row.expires_at)>Date.now();
  async function status(row,token){
    if(!row)return {status:"new",emailAvailable:otpReady()};
    if(!live(row))return {status:"expired",emailAvailable:otpReady()};
    const view={status:row.status,emailAvailable:otpReady(),whatsappVerified:Boolean(row.whatsapp_verified_at),emailVerified:Boolean(row.email_verified_at)};
    if(row.status==="awaiting_whatsapp"&&row.phone_otp_mode){
      view.phoneOtp=true;view.phoneOtpAvailable=phoneOtpReady();
      const latest=read(await timed(db.from("nave_phone_otp_reservations").select("id,requested_at,attempts").eq("application_id",row.id).order("requested_at",{ascending:false}).limit(1).maybeSingle()));
      if(latest&&latest.attempts<5&&Date.parse(latest.requested_at)+300000>Date.now())view.phoneChallengeId=latest.id;
    }else if(row.status==="awaiting_whatsapp"){
      if(Date.parse(row.challenge_expires_at)<=Date.now())return {...view,status:"challenge_expired"};
      const message="CADASTRO MOTORISTA "+challengeCode(token);
      view.whatsappUrl="https://wa.me/"+env.NAVE_DRIVER_ONBOARDING_WA_ID+"?text="+encodeURIComponent(message);
    }
    if(row.status==="invite_issued"&&row.invite_hash){
      const inv=read(await timed(db.from("nave_device_invites").select("used_at").eq("secret_hash",row.invite_hash).maybeSingle()));
      if(inv?.used_at)view.status="activated";
    }
    return view;
  }
  const route=(fn,post=false)=>async(req,res)=>{
    security(res);if(!active())return res.sendStatus(404);
    if(post&&(req.get("origin")!==ORIGIN||!req.is("application/json")))return res.sendStatus(403);
    try{return await fn(req,res);}catch{console.warn("NAVE onboarding operation unavailable");return res.sendStatus(503);}
  };
  const validate=data=>{
    const string=(k,min,max)=>typeof data?.[k]==="string"&&data[k].trim().length>=min&&data[k].trim().length<=max&&!/[\u0000-\u001f\u007f]/.test(data[k])?data[k].trim():null;
    const name=string("name",2,120),email=string("email",3,254),make=string("make",1,80),model=string("model",1,80);
    const plate=typeof data?.plate==="string"?data.plate.toUpperCase().replace(/[\s-]/g,""):"";
    const year=data?.year;
    if(!name||!email||!make||!model||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!/^[A-Z0-9]{7}$/.test(plate)||!Number.isInteger(year)||year<2000||year>2100||data.electric!==true||data.consent!==true)return null;
    return {name,email:email.toLowerCase(),make,model,plate,year};
  };
  const client=()=>clientFactory(env.SUPABASE_URL,env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:fetchLimited}});

  for(const [url,file,type] of [["/motorista/inscricao","driver-onboarding.html","html"],["/motorista/inscricao/assets/app.js","driver-onboarding-app.js","js"],["/motorista/inscricao/assets/style.css","driver-onboarding.css","css"]]){
    app.get(url,(req,res)=>{security(res);if(!active())return res.sendStatus(404);if(url==="/motorista/inscricao"&&req.path===url)return res.redirect(308,url+"/");return res.type(type).sendFile(path.join(__dirname,file));});
  }

  app.get("/api/motorista/inscricao/status",route(async(req,res)=>{
    const token=device(req),row=await lookup(token);
    return res.json(await status(row,token));
  }));
  app.post("/api/motorista/inscricao/iniciar",route(async(req,res)=>{
    const valid=validate(req.body);if(!valid)return res.sendStatus(400);
    const previous=device(req),row=await lookup(previous);
    if(row)return res.json(await status(row,previous));
    if(env.NAVE_DRIVER_ONBOARDING_PHONE_OTP==="true"&&!phoneOtpReady())return res.sendStatus(503);
    const token=randomBytes(32).toString("base64url");
    const ok=read(await timed(db.rpc(phoneOtpReady()?"nave_onboarding_start_phone":"nave_onboarding_start",{
      p_browser:sha(token),p_challenge:sha(challengeCode(token)),p_name:valid.name,p_email:valid.email,
      p_make:valid.make,p_model:valid.model,p_plate:valid.plate,p_year:valid.year,
    })));
    if(!ok)return res.sendStatus(429);
    res.cookie(COOKIE,token,{...options,maxAge:7*24*60*60*1000});
    return res.status(201).json(await status(await lookup(token),token));
  },true));
  app.post("/api/motorista/inscricao/reiniciar",route(async(req,res)=>{
    const token=device(req),row=await lookup(token),view=await status(row,token);
    if(!["new","expired","challenge_expired","rejected"].includes(view.status))return res.sendStatus(409);
    res.clearCookie(COOKIE,options);return res.json({status:"new",emailAvailable:otpReady()});
  },true));

  app.post("/api/motorista/inscricao/telefone/enviar",route(async(req,res)=>{
    if(!phoneOtpReady())return res.sendStatus(503);
    const phone=phoneNumber(req.body?.phone),token=device(req),row=await lookup(token);
    if(!phone||req.body?.consent!==true)return res.sendStatus(400);
    if(!live(row)||!row.phone_otp_mode||row.status!=="awaiting_whatsapp")return res.sendStatus(409);
    const id=randomUUID(),code=String(randomInt(0,1000000)).padStart(6,"0");
    const reserved=read(await timed(db.rpc("nave_phone_otp_reserve",{p_browser:sha(token),p_phone:phone,p_id:id,p_hash:phoneDigest(token,id,code),p_cost:Number(env.NAVE_PHONE_OTP_COST_CENTS),p_budget:Number(env.NAVE_PHONE_OTP_DAILY_CAP_CENTS)})));
    if(!reserved)return res.sendStatus(429);
    // Charge the reservation even if Graph times out; never retry automatically.
    // Meta authentication copy-code template requires the same code in body and URL button.
    const param={type:"text",text:code};
    const payload={messaging_product:"whatsapp",recipient_type:"individual",to:phone.slice(1),type:"template",template:{name:env.NAVE_PHONE_OTP_TEMPLATE,language:{code:"pt_BR"},components:[{type:"body",parameters:[param]},{type:"button",sub_type:"url",index:"0",parameters:[param]}]}};
    try{
      const response=await graphFetcher("https://graph.facebook.com/"+(env.META_GRAPH_VERSION||"v26.0")+"/"+env.META_PHONE_NUMBER_ID+"/messages",{method:"POST",headers:{Authorization:"Bearer "+env.META_ACCESS_TOKEN,"Content-Type":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)});
      if(!response.ok)return res.status(503).json({error:"Envio não confirmado. Aguarde antes de solicitar novamente."});
      const result=await response.json();
      if(!result?.messages?.[0]?.id)return res.sendStatus(503);
      return res.json({requested:true,challengeId:id});
    }catch{return res.sendStatus(503);}
  },true));
  app.post("/api/motorista/inscricao/telefone/verificar",route(async(req,res)=>{
    if(!phoneOtpReady())return res.sendStatus(503);
    const {code,id}=req.body||{},token=device(req),row=await lookup(token);
    if(typeof code!=="string"||!/^\d{6}$/.test(code)||typeof id!=="string"||! /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))return res.sendStatus(400);
    if(!live(row)||!row.phone_otp_mode||row.status!=="awaiting_whatsapp")return res.sendStatus(409);
    const ok=read(await timed(db.rpc("nave_phone_otp_verify",{p_browser:sha(token),p_id:id,p_hash:phoneDigest(token,id,code)})));
    if(!ok)return res.sendStatus(401);
    return res.json(await status(await lookup(token),token));
  },true));

  app.post("/api/motorista/inscricao/email/enviar",route(async(req,res)=>{
    if(!otpReady())return res.sendStatus(503);
    const token=device(req),row=await lookup(token);
    if(!live(row)||row.status!=="awaiting_email"||!row.whatsapp_verified_at)return res.sendStatus(409);
    if(!read(await timed(db.rpc("nave_onboarding_take_email",{p_browser:sha(token),p_action:"send"}))))return res.sendStatus(429);
    const auth=client();
    // O candidato solicitou a verificação. O provedor envia apenas o OTP
    // ao e-mail declarado, sem senha nem acesso administrativo.
    const result=await auth.auth.signInWithOtp({email:row.email,options:{shouldCreateUser:true,data:{full_name:row.full_name}}});
    if(result.error)return res.sendStatus(result.error.status===429?429:503);
    return res.json({requested:true});
  },true));

  app.post("/api/motorista/inscricao/email/verificar",route(async(req,res)=>{
    if(!otpReady())return res.sendStatus(503);
    const code=req.body?.code;
    if(typeof code!=="string"||!/^\d{6}$/.test(code))return res.sendStatus(400);
    const token=device(req),row=await lookup(token);
    if(!live(row)||row.status!=="awaiting_email"||!row.whatsapp_verified_at)return res.sendStatus(409);
    if(!read(await timed(db.rpc("nave_onboarding_take_email",{p_browser:sha(token),p_action:"verify"}))))return res.sendStatus(429);
    const auth=client();
    const verified=await auth.auth.verifyOtp({email:row.email,token:code,type:"email"});
    if(verified.error||!verified.data?.session?.access_token)return res.sendStatus(verified.error?.status>=500?503:401);
    try{
      const user=read(await auth.auth.getUser())?.user;
      if(!user?.id||user.is_anonymous||!user.email_confirmed_at||String(user.email).toLowerCase()!==row.email)return res.sendStatus(401);
      if(!read(await timed(db.rpc("nave_onboarding_finalize",{p_browser:sha(token),p_user:user.id}))))return res.status(409).json({error:"Cadastro não concluído. A Central deve verificar registros anteriores ou veículo."});
      return res.json(await status(await lookup(token),token));
    }finally{try{await auth.auth.signOut({scope:"local"});}catch{}}
  },true));

  app.post("/api/motorista/inscricao/convite",route(async(req,res)=>{
    const token=device(req),row=await lookup(token);
    if(!live(row)||!["authorized","invite_issued"].includes(row.status))return res.sendStatus(409);
    const invitation=inviteToken(token), ok=read(await timed(db.rpc("nave_onboarding_issue_invite",{p_browser:sha(token),p_invite:sha(invitation)})));
    if(!ok)return res.sendStatus(409);
    // Fragmento não é enviado ao servidor; a tela de PIN já limpa a URL.
    return res.json({location:"/motorista/#ativar="+encodeURIComponent(invitation)});
  },true));

  async function consumeWhatsApp(from,message){
    if(message?.type!=="text")return false;
    const body=String(message.text?.body||"").trim(), match=CODE.exec(body);
    if(/^\d{6}$/.test(body)&&db&&typeof from==="string"){
      // If a candidate accidentally replies with the OTP, suppress it from
      // conversation/AI; only the original browser can verify it.
      const alias=from.replace(/\D/g,"");
      const normalized=/^55[1-9][0-9][6-9][0-9]{7}$/.test(alias)?alias.slice(0,4)+"9"+alias.slice(4):alias;
      if(/^55[1-9][0-9]9[0-9]{8}$/.test(normalized)){
        try{
          const found=read(await timed(db.from("nave_phone_otp_reservations").select("id").eq("phone","+"+normalized).gte("requested_at",new Date(Date.now()-5*60*1000).toISOString()).limit(1).maybeSingle()));
          if(found)return true;
        }catch{if(env.NAVE_DRIVER_ONBOARDING_PHONE_OTP==="true")return true;}
      }
    }
    if(!/^CADASTRO MOTORISTA\b/i.test(body))return false;
    if(!match)return true;
    // Mesmo se não ativado/expirado, nunca envie o código à IA, ao fluxo de
    // corridas ou aos logs. O servidor só chama após validar o webhook Meta.
    if(active()&&typeof from==="string"&&from.startsWith("+")&&WA.test(from.slice(1))){
      await timed(db.rpc("nave_onboarding_confirm_whatsapp",{p_hash:sha(match[1]),p_phone:from})).then(read);
    }
    return true;
  }
  const expire=()=>{if(active()){void timed(db.rpc("nave_onboarding_expire_challenges")).then(read).catch(()=>console.warn("NAVE onboarding cleanup temporarily unavailable"));void timed(db.rpc("nave_phone_otp_cleanup")).then(read).catch(()=>console.warn("NAVE phone OTP cleanup temporarily unavailable"));}};
  const providerReady=configured()?verifyOfficialNumber():Promise.resolve(false);
  if(configured()){
    void providerReady.then(expire);
    const timer=setInterval(expire,10*60*1000);timer.unref();
    const providerTimer=setInterval(()=>void verifyOfficialNumber(),30*60*1000);providerTimer.unref();
  }
  return {consumeWhatsApp,health:()=>verificationState,providerReady};
}
module.exports={mountDriverOnboarding};
