"use strict";
const {createHash,createHmac,randomBytes}=require("node:crypto");
const path=require("node:path");
const {createClient}=require("@supabase/supabase-js");
const ORIGIN="https://nave-whatsapp-backend.onrender.com";
const COOKIE="__Host-nave-driver-application";
const OPAQUE=/^[A-Za-z0-9_-]{43}$/;
const WA=/^55[1-9][0-9]{9,10}$/;
const CODE=/^CADASTRO MOTORISTA ([A-Za-z0-9_-]{22})$/i;
const sha=x=>createHash("sha256").update(x,"utf8").digest("hex");
const derive=(secret,label)=>createHmac("sha256",secret).update(label).digest("base64url");
const challengeCode=(token,nonce)=>derive(token,nonce?"nave-onboarding-email-first-wa-v1:"+nonce:"nave-onboarding-whatsapp-v1").slice(0,22);
const inviteToken=token=>derive(token,"nave-onboarding-device-v1");
const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
const read=r=>{if(r.error)throw r.error;return r.data;};
const fetchLimited=(url,init={})=>fetch(url,{...init,signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
const fields="id,status,full_name,email,created_at,challenge_expires_at,expires_at,whatsapp_verified_at,email_verified_at,invite_hash,driver_id,otp_requested_at,auth_user_id,email_first,declared_phone_e164,phone_challenge_nonce,reviewed_by";
function mountDriverOnboarding(app,db,env=process.env,{clientFactory=createClient,graphFetcher=fetch}={}){
  const configured=()=>Boolean(db&&env.NAVE_DRIVER_ONBOARDING==="true"&&env.NAVE_DRIVER_PIN==="true"&&env.NAVE_COMMERCIAL_DRIVER_ACCEPTANCE==="true"&&/^[a-f0-9]{64}$/i.test(env.NAVE_PIN_PEPPER||"")&&WA.test(env.NAVE_DRIVER_ONBOARDING_WA_ID||""));
  let verificationState=env.NAVE_DRIVER_ONBOARDING==="true"?"configuration_required":"disabled",verifying=false;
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
      verificationState="verified";console.log("NAVE onboarding official WhatsApp verified: "+number);return true;
    }catch{verificationState="provider_unavailable";console.warn("NAVE onboarding: WhatsApp provider unavailable");return false;}
    finally{verifying=false;}
  }
  const selfPinEnabled=()=>env.NAVE_DRIVER_ONBOARDING_SELF_PIN==="true";
  const emailFirstEnabled=()=>env.NAVE_DRIVER_ONBOARDING_EMAIL_FIRST==="true";
  const accessible=()=>active()||(configured()&&emailFirstEnabled());
  const otpReady=()=>{
    if(!accessible()||env.NAVE_DRIVER_ONBOARDING_EMAIL_OTP!=="true")return false;
    try{const u=new URL(env.SUPABASE_URL);return u.protocol==="https:"&&u.host===env.NAVE_SUPABASE_AUTH_HOST&&Boolean(env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY);}catch{return false;}
  };
  const options={httpOnly:true,secure:true,sameSite:"strict",path:"/"};
  const security=res=>res.set({"Cache-Control":"no-store, private","Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"});
  const device=req=>{const value=(req.get("cookie")||"").split(/;\s*/).find(s=>s.startsWith(COOKIE+"="))?.slice(COOKIE.length+1);return OPAQUE.test(value||"")?value:null;};
  const lookup=async token=>token?read(await timed(db.from("nave_driver_onboarding").select(fields).eq("browser_hash",sha(token)).maybeSingle())):null;
  const live=row=>row&&Date.parse(row.expires_at)>Date.now();
  async function status(row,token){
    if(!row)return {status:"new",emailAvailable:otpReady(),emailFirst:emailFirstEnabled(),selfPin:selfPinEnabled()};
    if(!live(row))return {status:"expired",emailAvailable:otpReady()};
    const view={status:row.status,selfPin:selfPinEnabled(),emailAvailable:otpReady(),whatsappVerified:Boolean(row.whatsapp_verified_at),emailVerified:Boolean(row.email_verified_at)};
    if(row.email_first&&row.status==="awaiting_whatsapp"&&!row.email_verified_at)return {...view,status:"awaiting_email_first"};
    if(row.email_first&&row.status==="awaiting_email"&&row.email_verified_at&&row.whatsapp_verified_at)return {...view,status:"contact_verified"};
    if(row.status==="awaiting_whatsapp"){
      if(!active())return {...view,status:"whatsapp_unavailable"};
      if(Date.parse(row.challenge_expires_at)<=Date.now())return {...view,status:row.email_first?"whatsapp_renew":"challenge_expired"};
      const message="CADASTRO MOTORISTA "+challengeCode(token,row.email_first?row.phone_challenge_nonce:null);
      view.whatsappUrl="https://wa.me/"+env.NAVE_DRIVER_ONBOARDING_WA_ID+"?text="+encodeURIComponent(message);
    }
    if(row.status==="awaiting_admin"&&selfPinEnabled()&&row.whatsapp_verified_at&&row.email_verified_at&&row.driver_id&&!row.reviewed_by)return {...view,status:"ready_to_pin"};
    if(row.status==="invite_issued"&&row.invite_hash){
      const inv=read(await timed(db.from("nave_device_invites").select("used_at").eq("secret_hash",row.invite_hash).maybeSingle()));
      if(inv?.used_at)view.status="activated";
    }
    return view;
  }
  const route=(fn,post=false)=>async(req,res)=>{
    security(res);if(!accessible())return res.sendStatus(404);
    if(post&&(req.get("origin")!==ORIGIN||!req.is("application/json")))return res.sendStatus(403);
    try{return await fn(req,res);}catch{console.warn("NAVE onboarding operation unavailable");return res.sendStatus(503);}
  };
  const validate=data=>{
    const string=(k,min,max)=>typeof data?.[k]==="string"&&data[k].trim().length>=min&&data[k].trim().length<=max&&!/[\u0000-\u001f\u007f]/.test(data[k])?data[k].trim():null;
    const name=string("name",2,120),email=string("email",3,254),make=string("make",1,80),model=string("model",1,80);
    const plate=typeof data?.plate==="string"?data.plate.toUpperCase().replace(/[\s-]/g,""):"";
    const year=data?.year;
    if(!name||!email||!make||!model||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!/^[A-Z0-9]{7}$/.test(plate)||!Number.isInteger(year)||year<2000||year>2100||data.electric!==true||data.consent!==true)return null;
    let phone=typeof data.phone==="string"&&/^\+?[0-9 ()-]{11,22}$/.test(data.phone)?data.phone.replace(/\D/g,""):"";if(phone.length===11)phone="55"+phone;
    if(emailFirstEnabled()&&!/^55[1-9][0-9]9[0-9]{8}$/.test(phone))return null;
    return {name,email:email.toLowerCase(),make,model,plate,year,phone:"+"+phone};
  };
  const client=()=>clientFactory(env.SUPABASE_URL,env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:fetchLimited}});

  for(const [url,file,type] of [["/motorista/inscricao","driver-onboarding.html","html"],["/motorista/inscricao/assets/app.js","driver-onboarding-app.js","js"],["/motorista/inscricao/assets/style.css","driver-onboarding.css","css"]]){
    app.get(url,(req,res)=>{security(res);if(!accessible())return res.sendStatus(404);if(url==="/motorista/inscricao"&&req.path===url)return res.redirect(308,url+"/");return res.type(type).sendFile(path.join(__dirname,file));});
  }

  app.get("/api/motorista/inscricao/status",route(async(req,res)=>{
    const token=device(req),row=await lookup(token);
    return res.json(await status(row,token));
  }));
  app.post("/api/motorista/inscricao/iniciar",route(async(req,res)=>{
    const valid=validate(req.body);if(!valid)return res.sendStatus(400);
    const previous=device(req),row=await lookup(previous);
    if(row)return res.json(await status(row,previous));
    if(emailFirstEnabled()&&!otpReady())return res.sendStatus(503);
    const token=randomBytes(32).toString("base64url");
    const ok=read(await timed(db.rpc(emailFirstEnabled()?"nave_onboarding_start_email":"nave_onboarding_start",{
      p_browser:sha(token),p_challenge:sha(challengeCode(token)),p_name:valid.name,p_email:valid.email,
      p_make:valid.make,p_model:valid.model,p_plate:valid.plate,p_year:valid.year,...(emailFirstEnabled()?{p_phone:valid.phone}:{}),
    })));
    if(!ok)return res.sendStatus(429);
    res.cookie(COOKIE,token,{...options,maxAge:7*24*60*60*1000});
    return res.status(201).json(await status(await lookup(token),token));
  },true));
  app.post("/api/motorista/inscricao/reiniciar",route(async(req,res)=>{
    const token=device(req),row=await lookup(token),view=await status(row,token);
    if(!["new","expired","challenge_expired","rejected"].includes(view.status))return res.sendStatus(409);
    res.clearCookie(COOKIE,options);return res.json({status:"new",emailAvailable:otpReady(),emailFirst:emailFirstEnabled(),selfPin:selfPinEnabled()});
  },true));

  app.post("/api/motorista/inscricao/email/enviar",route(async(req,res)=>{
    if(!otpReady())return res.sendStatus(503);
    const token=device(req),row=await lookup(token);
    if(!live(row)||row.email_verified_at||!(row.email_first?row.status==="awaiting_whatsapp":row.status==="awaiting_email"&&row.whatsapp_verified_at))return res.sendStatus(409);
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
    if(!live(row)||row.email_verified_at||!(row.email_first?row.status==="awaiting_whatsapp":row.status==="awaiting_email"&&row.whatsapp_verified_at))return res.sendStatus(409);
    if(!read(await timed(db.rpc("nave_onboarding_take_email",{p_browser:sha(token),p_action:"verify"}))))return res.sendStatus(429);
    const auth=client();
    const verified=await auth.auth.verifyOtp({email:row.email,token:code,type:"email"});
    if(verified.error||!verified.data?.session?.access_token)return res.sendStatus(verified.error?.status>=500?503:401);
    try{
      const user=read(await auth.auth.getUser())?.user;
      if(!user?.id||user.is_anonymous||!user.email_confirmed_at||String(user.email).toLowerCase()!==row.email)return res.sendStatus(401);
      if(row.email_first){
        const nonce=randomBytes(16).toString("hex");
        if(!read(await timed(db.rpc("nave_onboarding_record_email",{p_browser:sha(token),p_user:user.id,p_nonce:nonce,p_challenge:sha(challengeCode(token,nonce))}))))return res.status(409).json({error:"Pré-inscrição não concluída. Consulte a Central se já tinha cadastro."});
        return res.json(await status(await lookup(token),token));
      }
      if(!read(await timed(db.rpc("nave_onboarding_finalize",{p_browser:sha(token),p_user:user.id}))))return res.status(409).json({error:"Cadastro não concluído. A Central deve verificar registros anteriores ou veículo."});
      return res.json(await status(await lookup(token),token));
    }finally{try{await auth.auth.signOut({scope:"local"});}catch{}}
  },true));

  app.post("/api/motorista/inscricao/telefone/renovar",route(async(req,res)=>{
    if(!active())return res.sendStatus(503);
    const token=device(req),row=await lookup(token);
    if(!live(row)||!row.email_first||!row.email_verified_at||row.status!=="awaiting_whatsapp")return res.sendStatus(409);
    const nonce=randomBytes(16).toString("hex");
    if(!read(await timed(db.rpc("nave_onboarding_renew_phone",{p_browser:sha(token),p_nonce:nonce,p_challenge:sha(challengeCode(token,nonce))}))))return res.sendStatus(409);
    return res.json(await status(await lookup(token),token));
  },true));
  app.post("/api/motorista/inscricao/concluir-contato",route(async(req,res)=>{
    const token=device(req),row=await lookup(token);
    if(!live(row)||!row.email_first||!row.email_verified_at||!row.whatsapp_verified_at||row.status!=="awaiting_email"||!row.auth_user_id)return res.sendStatus(409);
    if(!read(await timed(db.rpc("nave_onboarding_finalize",{p_browser:sha(token),p_user:row.auth_user_id}))))return res.sendStatus(409);
    return res.json(await status(await lookup(token),token));
  },true));

  app.post("/api/motorista/inscricao/convite",route(async(req,res)=>{
    const token=device(req),row=await lookup(token);
    if(!live(row))return res.sendStatus(409);
    const selfIssued=row.status==="invite_issued"&&!row.reviewed_by;
    const selfStart=selfPinEnabled()&&row.status==="awaiting_admin"&&!row.reviewed_by;
    if(!selfStart&&!["authorized","invite_issued"].includes(row.status))return res.sendStatus(409);
    // Prior manual authorizations retain their original route; no backfill.
    const rpc=selfStart||selfIssued?"nave_onboarding_issue_verified_invite":"nave_onboarding_issue_invite";
    const invitation=inviteToken(token), ok=read(await timed(db.rpc(rpc,{p_browser:sha(token),p_invite:sha(invitation)})));
    if(!ok)return res.sendStatus(409);
    // Fragmento não é enviado ao servidor; a tela de PIN já limpa a URL.
    return res.json({location:"/motorista/#ativar="+encodeURIComponent(invitation)});
  },true));

  async function consumeWhatsApp(from,message){
    if(message?.type!=="text")return false;
    const body=String(message.text?.body||"").trim(), match=CODE.exec(body);
    if(!/^CADASTRO MOTORISTA\b/i.test(body))return false;
    if(!match)return true;
    // Mesmo se não ativado/expirado, nunca envie o código à IA, ao fluxo de
    // corridas ou aos logs. O servidor só chama após validar o webhook Meta.
    if(active()&&typeof from==="string"&&from.startsWith("+")&&WA.test(from.slice(1))){
      await timed(db.rpc("nave_onboarding_confirm_whatsapp",{p_hash:sha(match[1]),p_phone:from})).then(read);
    }
    return true;
  }
  const expire=()=>{if(active())void timed(db.rpc("nave_onboarding_expire_challenges")).then(read).catch(()=>console.warn("NAVE onboarding cleanup temporarily unavailable"));};
  const providerReady=configured()?verifyOfficialNumber():Promise.resolve(false);
  if(configured()){
    void providerReady.then(expire);
    const timer=setInterval(expire,10*60*1000);timer.unref();
    const providerTimer=setInterval(()=>void verifyOfficialNumber(),30*60*1000);providerTimer.unref();
  }
  return {consumeWhatsApp,health:()=>verificationState,providerReady};
}
module.exports={mountDriverOnboarding};
