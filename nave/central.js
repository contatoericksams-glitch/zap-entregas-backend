"use strict";
const path=require("node:path");
const {createHash,randomBytes,createDecipheriv}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const {createPassengerIncident}=require("./passenger-incident");
const {saoPauloDay,shiftDay,onlineSecondsForDay}=require("./zero-fee");
const {loadLatestDriverPhoto}=require("./driver-card");
const ORIGIN="https://nave-whatsapp-backend.onrender.com";
const COOKIE="__Host-nave-central";
const OTP_COOKIE="__Host-nave-central-otp";
const RECOVERY_COOKIE="__Host-nave-central-recovery";
const RECOVERY_URL=ORIGIN+"/central/";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE=/^[A-Za-z0-9_-]{43}$/;
const TYPES={
  driver_photo:"Foto de perfil do motorista (para identificação em corrida aceita)",
  cnh_ear:"CNH definitiva B ou superior com EAR",
  vehicle_registration:"CRLV vigente do veículo",
  background_state:"Certidão de antecedentes estadual",
  background_federal:"Certidão de antecedentes federal",
  inss_contribution:"Comprovação de inscrição regular como contribuinte individual do INSS",
  residence_proof:"Comprovante de residência emitido há até três meses",
  passenger_accident_insurance:"Seguro APP vigente e vinculado ao veículo",
  municipal_driver_registration:"Comprovante de licenciamento/registro municipal aplicável",
};
const LEGACY={background_certificate:"Certidão antiga (não substitui as duas certidões obrigatórias)",other:"Outro documento"};
const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
const read=r=>{if(r.error)throw r.error;return r.data;};
const sha=s=>createHash("sha256").update(s,"utf8").digest("hex");
const cappedFetch=(url,init={})=>fetch(url,{...init,signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
const pageSize=30;

function mountCentral(app,db,env=process.env,{clientFactory=createClient}={}) {
  const incident=createPassengerIncident(db,env);
  const sessions=new Map(), attempts=new Map(), recoveryRate=new Map(), recovery=new Map(), challenges=new Map();
  const ready=()=>{
    try {
      const endpoint=new URL(env.SUPABASE_URL);
      return !!(db&&env.NAVE_CENTRAL_ENABLED==="true"&&endpoint.protocol==="https:"&&endpoint.host===env.NAVE_SUPABASE_AUTH_HOST&&(env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY));
    } catch {return false;}
  };
  const temporaryOwner=id=>{
    const expiry=Date.parse(env.NAVE_CENTRAL_TEMP_UNTIL||"");
    return UUID.test(id||"")&&id===env.NAVE_CENTRAL_TEMP_OWNER_ID&&UUID.test(env.NAVE_CENTRAL_TEMP_CANDIDATE_ID||"")&&Number.isFinite(expiry)&&expiry>Date.now()&&expiry<=Date.now()+2*60*60*1000;
  };
  async function temporaryScope(client,id){
    if(!temporaryOwner(id))return null;
    const scoped=read(await timed(client.rpc("nave_temporary_invite_scope")));
    return scoped===env.NAVE_CENTRAL_TEMP_CANDIDATE_ID?scoped:null;
  }
  const security=res=>res.set({
    "Cache-Control":"no-store, private",
    "Content-Security-Policy":"default-src 'none'; script-src 'self' https://maps.googleapis.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; connect-src 'self' https://maps.googleapis.com; img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://maps.gstatic.com https://maps.googleapis.com; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
    "Referrer-Policy":"no-referrer",
    "X-Frame-Options":"DENY",
    "X-Content-Type-Options":"nosniff",
    "Cross-Origin-Resource-Policy":"same-origin",
  });
  const cookie=req=>(req.get("cookie")||"").split(/;\s*/).find(s=>s.startsWith(COOKIE+"="))?.slice(COOKIE.length+1);
  const opts={secure:true,httpOnly:true,sameSite:"strict",path:"/"};
  function purge(){
    const now=Date.now();
    for(const [key,s] of sessions)if(s.expires<=now)sessions.delete(key);
    for(const map of [attempts,recoveryRate])for(const [key,a] of map)if(a.until<=now)map.delete(key);
    for(const [key,a] of recovery)if(a.until<=now)recovery.delete(key);
    for(const [key,a] of challenges)if(a.until<=now)challenges.delete(key);
  }
  function session(req){
    const key=cookie(req);return OPAQUE.test(key||"")?sessions.get(sha(key)):null;
  }
  function remove(req,res){
    const key=cookie(req);
    if(OPAQUE.test(key||"")){
      const current=sessions.get(sha(key));
      sessions.delete(sha(key));
      if(current?.authSession)timed(db.from("nave_central_sessions").delete().eq("session_id",current.authSession)).then(()=>{},()=>{});
    }
    res.clearCookie(COOKIE,opts);
  }
  function jwtSessionId(token){
    try{
      const payload=JSON.parse(Buffer.from(String(token).split(".")[1]||"","base64url").toString("utf8"));
      return UUID.test(payload?.session_id||"")?payload.session_id:null;
    }catch{return null;}
  }
  async function audit(email,outcome){
    try{await timed(db.from("nave_central_login_audit").insert({email_hash:sha(String(email||"").toLowerCase()),outcome}));}
    catch{console.warn("NAVE central audit unavailable");}
  }
  async function adminByEmail(email){
    const ids=read(await timed(db.from("app_administrators").select("user_id").limit(100)))||[];
    for(const {user_id} of ids){
      const user=read(await db.auth.admin.getUserById(user_id))?.user;
      if(user?.email_confirmed_at&&!user.is_anonymous&&String(user.email||"").toLowerCase()===email)return user;
    }
    return null;
  }
  function otpCookie(req){return (req.get("cookie")||"").split(/;\s*/).find(s=>s.startsWith(OTP_COOKIE+"="))?.slice(OTP_COOKIE.length+1);}
  function issue(req,res,s,active){
    remove(req,res);
    const value=randomBytes(32).toString("base64url"), ttl=active?30*60*1000:5*60*1000;
    s.active=active;s.expires=Date.now()+ttl;sessions.set(sha(value),s);
    res.cookie(COOKIE,value,{...opts,maxAge:ttl});
  }
  async function isMember(id){
    return UUID.test(id||"")&&Boolean(read(await timed(db.from("app_administrators").select("user_id").eq("user_id",id).maybeSingle())));
  }
  async function isMaster(id){
    return UUID.test(id||"")&&read(await timed(db.from("app_administrators").select("is_master").eq("user_id",id).maybeSingle()))?.is_master===true;
  }
  const exception=require("./document-exception");
  async function activeException(driverId){
    const row=read(await timed(db.from("nave_driver_document_exceptions").select("id,vehicle_id,reason,missing_documents,expires_at,revoked_at,vehicle_was_pending").eq("driver_id",driverId).is("revoked_at",null).maybeSingle()));
    if(!row||Date.parse(row.expires_at)<=Date.now())return null;
    return row;
  }
  async function check(req,res,finished,allowTemporary=false){
    const s=session(req);
    if(!s||s.expires<=Date.now()||(finished&&!s.active)){res.sendStatus(401);return null;}
    const auth=await s.client.auth.getUser();
    if(auth.error?.status>=500||auth.error?.status===429)throw Error("auth unavailable");
    if(auth.error||!auth.data?.user||auth.data.user.id!==s.user||auth.data.user.is_anonymous||!auth.data.user.email_confirmed_at||!(await isMember(s.user))){
      remove(req,res);res.sendStatus(401);return null;
    }
    if(finished&&s.temporary){
      if(!allowTemporary||!(await temporaryScope(s.client,s.user))){res.sendStatus(403);return null;}
      return s;
    }
    if(finished&&read(await timed(s.client.rpc("nave_is_admin")))!==true){
      remove(req,res);res.sendStatus(403);return null;
    }
    return s;
  }
  function limitLogin(email,rate=attempts){
    purge();
    const k=sha(email.toLowerCase()), glob="global";
    for(const [key,max] of [[k,5],[glob,30]]){
      const a=rate.get(key);if(a&&a.count>=max)return false;
    }
    if(rate.size>300)return false;
    for(const key of [k,glob]){
      const a=rate.get(key)||{count:0,until:Date.now()+10*60*1000};a.count++;rate.set(key,a);
    }
    return true;
  }
  function route(fn,{post=false}={}){
    return async(req,res)=>{
      security(res);
      if(!ready())return res.sendStatus(404);
      if(post&&(req.get("origin")!==ORIGIN||!req.is("application/json")))return res.sendStatus(403);
      purge();
      try{return await fn(req,res);}catch{
        console.warn("NAVE central operation unavailable");
        return res.sendStatus(503);
      }
    };
  }
  const protect=(fn,post=false,allowTemporary=false)=>route(async(req,res)=>{
    const s=await check(req,res,true,allowTemporary);if(!s)return;
    return fn(req,res,s);
  },{post});
  for(const [url,file,type] of [["/central","central.html","html"],["/central/assets/app.js","central-app.js","js"],["/central/assets/style.css","central.css","css"],["/central/assets/live.css","central-live.css","css"]]){
    app.get(url,(req,res)=>{
      security(res);if(!ready())return res.sendStatus(404);
      if(url==="/central"&&req.path==="/central")return res.redirect(308,"/central/");
      return res.type(type).sendFile(path.join(__dirname,file));
    });
  }

  const recoveryOpts={...opts,sameSite:"lax"};
  async function authCall(endpoint,method,payload,token){
    const url=new URL(env.SUPABASE_URL),key=env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY;
    if(!ready()||url.username||url.password)throw Error("auth configuration");
    return cappedFetch(url.origin+"/auth/v1/"+endpoint,{method,headers:{"Content-Type":"application/json",apikey:key,...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(payload),redirect:"error"});
  }
  function recoveryCookie(req){return (req.get("cookie")||"").split(/;\s*/).find(s=>s.startsWith(RECOVERY_COOKIE+"="))?.slice(RECOVERY_COOKIE.length+1);}
  app.post("/central/api/senha/recuperar",route(async(req,res)=>{
    const email=typeof req.body?.email==="string"?req.body.email.trim().toLowerCase():"";
    if(email.length>254||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.sendStatus(400);
    // Separate per-email and global limits; do not reveal account eligibility.
    const accepted=()=>res.status(202).json({accepted:true});
    if(!limitLogin(email,recoveryRate)||recovery.size>=100)return accepted();
    const verifier=randomBytes(32).toString("base64url"),challenge=createHash("sha256").update(verifier).digest("base64url");
    const previous=recoveryCookie(req);if(OPAQUE.test(previous||""))recovery.delete(sha(previous));
    res.cookie(RECOVERY_COOKIE,verifier,{...recoveryOpts,maxAge:20*60*1000});
    const ids=read(await timed(db.from("app_administrators").select("user_id").limit(100)));
    let member=null;
    for(const {user_id} of ids){
      const u=read(await db.auth.admin.getUserById(user_id))?.user;
      if(u?.email_confirmed_at&&!u.is_anonymous&&String(u.email).toLowerCase()===email){member=u.id;}
    }
    if(!member)return accepted();
    const response=await authCall("recover?redirect_to="+encodeURIComponent(RECOVERY_URL),"POST",{email,code_challenge:challenge,code_challenge_method:"s256"});
    if(response.ok){
      recovery.set(sha(verifier),{user:member,until:Date.now()+20*60*1000});
    }
    return accepted();
  },{post:true}));
  app.post("/central/api/senha/redefinir",route(async(req,res)=>{
    const {code,password,totp}=req.body||{};
    if(!UUID.test(typeof code==="string"?code:"")||typeof password!=="string"||password.length<12||Buffer.byteLength(password,"utf8")>72||typeof totp!=="string"||! /^(?:\d{6})?$/.test(totp))return res.sendStatus(400);
    const verifier=recoveryCookie(req),proof=OPAQUE.test(verifier||"")?recovery.get(sha(verifier)):null;
    if(!proof||proof.until<=Date.now())return res.sendStatus(401);
    // Single use even if the provider fails; request a fresh email if needed.
    recovery.delete(sha(verifier));res.clearCookie(RECOVERY_COOKIE,recoveryOpts);
    const response=await authCall("token?grant_type=pkce","POST",{auth_code:code,code_verifier:verifier});
    if(!response.ok)return res.sendStatus(response.status>=500?503:401);
    const data=await response.json(), token=data?.access_token;
    if(typeof token!=="string"||!data.user||data.user.id!==proof.user||typeof data.refresh_token!=="string")return res.sendStatus(401);
    let recoveryClient;
    try{
      const user=read(await db.auth.getUser(token))?.user;
      if(!user?.email_confirmed_at||user.is_anonymous||user.id!==proof.user||!(await isMember(user.id)))return res.sendStatus(401);
      // Recovery starts at AAL1. Verify an already-enrolled TOTP factor in
      // this exact recovery session; never enroll or remove a factor here.
      recoveryClient=clientFactory(env.SUPABASE_URL,env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:cappedFetch}});
      const restored=await recoveryClient.auth.setSession({access_token:token,refresh_token:data.refresh_token});
      if(restored.error||restored.data?.user?.id!==proof.user)return res.sendStatus(401);
      const listed=read(await recoveryClient.auth.mfa.listFactors());
      const factors=(listed?.totp||[]).filter(f=>f.status==="verified"&&UUID.test(f.id));
      let elevated=token;
      if(temporaryOwner(proof.user)&&Array.isArray(listed?.all)&&!listed.all.some(f=>f.status==="verified")&&factors.length===0){
        // Owner intentionally removed lost MFA; GoTrue still verifies reset and may refuse.
      }else{
      // The current Central operator has one enrolled factor. For multiple
      // verified factors, require a dedicated safe factor-selection workflow.
      if(factors.length!==1||!/^\d{6}$/.test(totp))return res.status(409).json({error:"Autenticador não único. Procure o responsável pela conta."});
      const verified=await recoveryClient.auth.mfa.challengeAndVerify({factorId:factors[0].id,code:totp});
      if(verified.error)return res.sendStatus(verified.error.status>=500?503:401);
      const levels=read(await recoveryClient.auth.mfa.getAuthenticatorAssuranceLevel());
      elevated=read(await recoveryClient.auth.getSession())?.session?.access_token;
      if(levels?.currentLevel!=="aal2"||typeof elevated!=="string")return res.sendStatus(401);
      }
      const elevatedUser=read(await db.auth.getUser(elevated))?.user;
      if(elevatedUser?.id!==proof.user||elevatedUser.is_anonymous||!elevatedUser.email_confirmed_at||!(await isMember(proof.user)))return res.sendStatus(401);
      // GoTrue itself enforces AAL2 on password change. Do not call the
      // Central authorization RPC: it additionally requires a password login.
      const updated=await authCall("user","PUT",{password},elevated);
      if(!updated.ok)return res.sendStatus(updated.status>=500?503:422);
      // No Central session or MFA change. Invalidate outstanding Central sessions
      // and sign out recovery session; login and MFA must be repeated.
      for(const [key,value] of sessions)if(value.user===user.id)sessions.delete(key);
      remove(req,res);
      return res.json({updated:true});
    }finally{if(recoveryClient)try{await recoveryClient.auth.signOut({scope:"local"});}catch{} await authCall("logout?scope=local","POST",{},token).catch(()=>{});}
  },{post:true}));

  app.post("/central/api/codigo",route(async(req,res)=>{
    const email=typeof req.body?.email==="string"?req.body.email.trim().toLowerCase():"";
    if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.sendStatus(400);
    if(sessions.size>=100||challenges.size>=100||!limitLogin(email)){
      await audit(email,"rate_limited");
      return res.sendStatus(429);
    }
    const accepted=()=>res.status(202).json({sent:true});
    const member=await adminByEmail(email);
    if(!member){await audit(email,"login_denied");return accepted();}
    const client=clientFactory(env.SUPABASE_URL,env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY,{
      auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
      global:{fetch:cappedFetch},
    });
    const sent=await client.auth.signInWithOtp({email,options:{shouldCreateUser:false}});
    if(sent.error?.status>=500||sent.error?.status===429)return res.sendStatus(sent.error.status===429?429:503);
    if(sent.error){await audit(email,"login_denied");return accepted();}
    const previous=otpCookie(req);if(OPAQUE.test(previous||""))challenges.delete(sha(previous));
    const value=randomBytes(32).toString("base64url");
    challenges.set(sha(value),{email,user:member.id,client,until:Date.now()+10*60*1000,tries:0});
    res.cookie(OTP_COOKIE,value,{...opts,maxAge:10*60*1000});
    await audit(email,"code_sent");
    return accepted();
  },{post:true}));

  app.post("/central/api/codigo/verificar",route(async(req,res)=>{
    const code=typeof req.body?.code==="string"?req.body.code.trim():"";
    if(!/^\d{6}$/.test(code))return res.sendStatus(400);
    const key=otpCookie(req), challenge=OPAQUE.test(key||"")?challenges.get(sha(key)):null;
    if(!challenge||challenge.until<=Date.now())return res.sendStatus(401);
    if(++challenge.tries>5){
      challenges.delete(sha(key));res.clearCookie(OTP_COOKIE,opts);
      await audit(challenge.email,"rate_limited");
      return res.sendStatus(429);
    }
    const verified=await challenge.client.auth.verifyOtp({email:challenge.email,token:code,type:"email"});
    const user=verified.data?.user, token=verified.data?.session?.access_token;
    if(verified.error?.status>=500||verified.error?.status===429)return res.sendStatus(verified.error.status===429?429:503);
    if(verified.error||!token||user?.id!==challenge.user||user.is_anonymous||!user.email_confirmed_at||String(user.email||"").toLowerCase()!==challenge.email||!(await isMember(user.id))){
      await audit(challenge.email,"code_rejected");
      return res.sendStatus(401);
    }
    const authSession=jwtSessionId(token);
    if(!authSession)return res.sendStatus(503);
    const expires=new Date(Date.now()+30*60*1000).toISOString();
    const saved=await timed(db.from("nave_central_sessions").upsert({session_id:authSession,user_id:user.id,expires_at:expires},{onConflict:"session_id"}));
    if(saved.error)return res.sendStatus(503);
    challenges.delete(sha(key));res.clearCookie(OTP_COOKIE,opts);
    const s={client:challenge.client,user:user.id,authSession,tries:0,busy:false};
    if(await temporaryScope(challenge.client,user.id))s.temporary=true;
    issue(req,res,s,true);
    if(read(await timed(challenge.client.rpc("nave_is_admin")))!==true&&!s.temporary){
      remove(req,res);await audit(challenge.email,"login_denied");return res.sendStatus(403);
    }
    await audit(challenge.email,"login_ok");
    return res.json({authenticated:true,temporary:s.temporary===true});
  },{post:true}));

  // TOTP enrollment stays off unless NAVE_CENTRAL_TOTP=true. The default login is the email code.
  app.post("/central/api/entrar",route(async(_req,res)=>res.sendStatus(404),{post:true}));
  app.post("/central/api/mfa/configurar",route(async(_req,res)=>res.sendStatus(404),{post:true}));
  app.post("/central/api/mfa/verificar",route(async(_req,res)=>res.sendStatus(404),{post:true}));

  app.post("/central/api/sair",route(async(req,res)=>{
    const s=session(req);remove(req,res);
    // Revoke only this Central Auth session. Driver's own PIN session is independent.
    if(s)try{await s.client.auth.signOut({scope:"local"});}catch{}
    return res.json({signedOut:true});
  },{post:true}));

  app.get("/central/api/sessao",protect(async(_req,res,s)=>{
    return res.json({authenticated:true,temporary:s.temporary===true,master:await isMaster(s.user),dispatchEnabled:env.NAVE_COMMERCIAL_DISPATCH==="true",
      platformCredentialVerified:env.NAVE_PLATFORM_CREDENTIAL_VERIFIED==="true",required:TYPES});
  },false,true));

  function getPage(req){
    const val=req.query.page??"0";
    return typeof val==="string"&&/^\d{1,4}$/.test(val)?Number(val):null;
  }
  const paged=(q,p)=>timed(q.range(p*pageSize,p*pageSize+pageSize));
  function respond(res,list,p){return res.json({rows:list.slice(0,pageSize),hasMore:list.length>pageSize,page:p});}
  app.get("/central/api/motoristas",protect(async(req,res,s)=>{
    const page=getPage(req);if(page===null)return res.sendStatus(400);
    const list=read(await paged(db.from("driver_profiles").select("user_id,driver_code,status,ear_verified,background_check_verified,submitted_at").order("submitted_at",{ascending:false}).order("user_id"),page));
    const ids=list.map(x=>x.user_id);
    const names=ids.length?read(await timed(db.from("user_profiles").select("user_id,display_name").in("user_id",ids))):[];
    const namesById=new Map(names.map(n=>[n.user_id,n.display_name]));
    const exceptions=ids.length?read(await timed(db.from("nave_driver_document_exceptions").select("driver_id,expires_at,revoked_at").in("driver_id",ids).is("revoked_at",null))):[];
    const exceptionById=new Map((exceptions||[]).filter(x=>Date.parse(x.expires_at)>Date.now()).map(x=>[x.driver_id,x.expires_at]));
    return respond(res,list.map(x=>({...x,display_name:namesById.get(x.user_id)||"Cadastro",own:x.user_id===s.user,exception_until:exceptionById.get(x.user_id)||null})),page);
  }));

  app.get("/central/api/motoristas/:id",protect(async(req,res,s)=>{
    const id=req.params.id;if(!UUID.test(id))return res.sendStatus(400);
    const [p,n,vehicles,documents]=await Promise.all([
      timed(db.from("driver_profiles").select("user_id,driver_code,status,ear_verified,background_check_verified,submitted_at,reviewed_at,pix_key").eq("user_id",id).maybeSingle()),
      timed(db.from("user_profiles").select("display_name").eq("user_id",id).maybeSingle()),
      timed(db.from("vehicles").select("id,make,model,model_year,plate,powertrain,status").eq("driver_id",id).order("created_at",{ascending:false}).limit(100)),
      timed(db.from("driver_documents").select("id,document_type,review_status,uploaded_at,reviewed_at").eq("driver_id",id).order("uploaded_at",{ascending:false}).order("id",{ascending:false}).limit(500)),
    ]);
    const row=read(p);if(!row)return res.sendStatus(404);
    const latest=new Map();for(const doc of read(documents))if(!latest.has(doc.document_type))latest.set(doc.document_type,doc);
    const required=Object.entries(TYPES).map(([key,label])=>({type:key,label,document:latest.get(key)||null}));
    const legacy=[...latest.entries()].filter(([key])=>!Object.hasOwn(TYPES,key)).map(([key,doc])=>({type:key,label:LEGACY[key]||"Documento anterior",document:doc}));
    const current=await activeException(id);
    return res.json({profile:{...row,display_name:read(n)?.display_name||"Cadastro",own:id===s.user,exception_until:current?.expires_at||null},
      vehicles:read(vehicles),required,legacy,documentComplete:required.every(x=>x.document?.review_status==="approved"),
      exception:current?{expires_at:current.expires_at,reason:current.reason,missing_documents:current.missing_documents}:null,
      master:await isMaster(s.user)});
  }));

  app.get("/central/api/documentos/:id/arquivo",protect(async(req,res,s)=>{
    const id=req.params.id;if(!UUID.test(id))return res.sendStatus(400);
    const row=read(await timed(db.from("driver_documents").select("id,driver_id,document_type,private_storage_path").eq("id",id).maybeSingle()));
    if(!row)return res.sendStatus(404);
    // Never return storage paths, signed URLs or active content in the page. Only an authenticated download.
    const [owner,kind,file,...rest]=String(row.private_storage_path).split("/");
    if(rest.length||owner!==row.driver_id||!UUID.test(owner)||kind!==row.document_type||!UUID.test(file?.split(".")[0]||""))return res.sendStatus(403);
    const ext=file.split(".")[1], mime={pdf:"application/pdf",png:"image/png",jpg:"image/jpeg"}[ext];
    if(!mime||file.split(".").length!==2)return res.sendStatus(415);
    const blob=read(await s.client.storage.from("nave-driver-documents").download(row.private_storage_path));
    if(!blob||blob.size>5*1024*1024)return res.sendStatus(413);
    const bytes=Buffer.from(await blob.arrayBuffer());
    const good=ext==="pdf"?bytes.subarray(0,5).equals(Buffer.from("%PDF-")):
      ext==="png"?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
      bytes.subarray(0,3).equals(Buffer.from([255,216,255]));
    if(!good||bytes.length>5*1024*1024)return res.sendStatus(415);
    return res.type("application/octet-stream").set("Content-Disposition",'attachment; filename="NAVE-documento-'+id+'.'+ext+'"').send(bytes);
  }));

  const decisions={
    documento:{table:"driver_documents",idColumn:"id",owner:"driver_id",state:"review_status",rpc:"nave_admin_review_document",param:"p_document_id"},
    veiculo:{table:"vehicles",idColumn:"id",owner:"driver_id",state:"status",rpc:"nave_admin_review_vehicle",param:"p_vehicle_id"},
    motorista:{table:"driver_profiles",idColumn:"user_id",owner:"user_id",state:"status",rpc:"nave_admin_decide_driver",param:"p_driver_id"},
  };
  app.post("/central/api/revisao/:kind/:id",protect(async(req,res,s)=>{
    const kind=req.params.kind,id=req.params.id,state=req.body?.status;
    const item=Object.hasOwn(decisions,kind)?decisions[kind]:null;
    if(!item||!UUID.test(id)||!["approved","rejected"].includes(state)||req.body?.reviewed!==true)return res.sendStatus(400);
    const row=read(await timed(db.from(item.table).select([item.owner,item.state].filter((x,i,a)=>a.indexOf(x)===i).join(",")).eq(item.idColumn,id).maybeSingle()));
    if(!row)return res.sendStatus(404);
    if(row[item.owner]===s.user)return res.sendStatus(403);
    if(!["pending","under_review","rejected"].includes(row[item.state])||(kind!=="motorista"&&row[item.state]!=="pending"))return res.sendStatus(409);
    // Business constraints and review audit are enforced atomically by the existing user-authorized RPCs.
    const result=await timed(s.client.rpc(item.rpc,{[item.param]:id,p_status:state}));
    if(result.error){
      if(["P0001","23514","42501","40001"].includes(result.error.code))return res.status(409).json({error:"Revisão não registrada. Confira documentos, veículo, requisitos e a situação atual."});
      throw result.error;
    }
    return res.json({reviewed:true});
  },true));

  app.post("/central/api/motoristas/:id/excecao",protect(async(req,res,s)=>{
    if(!(await isMaster(s.user)))return res.sendStatus(403);
    const id=req.params.id, reason=typeof req.body?.reason==="string"?req.body.reason.trim():"", expires=req.body?.expires;
    if(!UUID.test(id)||req.body?.reviewed!==true||!exception.validReason(reason)||!exception.validExpiry(expires))return res.sendStatus(400);
    if(id===s.user)return res.sendStatus(403);
    const profile=read(await timed(db.from("driver_profiles").select("user_id,status").eq("user_id",id).maybeSingle()));
    if(!profile||profile.status==="suspended")return res.sendStatus(404);
    if(await activeException(id))return res.sendStatus(409);
    const documents=read(await timed(db.from("driver_documents").select("document_type,review_status,uploaded_at,id").eq("driver_id",id).order("uploaded_at",{ascending:false}).order("id",{ascending:false}).limit(500)));
    const latest=new Map();for(const doc of documents)if(!latest.has(doc.document_type))latest.set(doc.document_type,doc);
    const missing=exception.REQUIRED.filter(type=>latest.get(type)?.review_status!=="approved");
    const vehicles=read(await timed(db.from("vehicles").select("id,status,powertrain,created_at").eq("driver_id",id).order("created_at",{ascending:false}).limit(20)));
    const vehicle=vehicles.find(v=>v.status==="approved"&&v.powertrain==="electric")||vehicles.find(v=>v.status==="pending"&&v.powertrain==="electric");
    if(!vehicle)return res.sendStatus(409);
    const expiresAt=exception.expiryInstant(expires);
    if(vehicle.status==="pending"){
      const updated=await timed(db.from("vehicles").update({status:"approved",updated_at:new Date().toISOString()}).eq("id",vehicle.id).eq("status","pending"));
      if(updated.error)throw updated.error;
    }
    const inserted=await timed(db.from("nave_driver_document_exceptions").insert({
      driver_id:id,vehicle_id:vehicle.id,granted_by:s.user,reason,missing_documents:missing,
      vehicle_was_pending:vehicle.status==="pending",expires_at:expiresAt,
    }).select("id").maybeSingle());
    if(inserted.error||!inserted.data?.id){
      if(vehicle.status==="pending")await timed(db.from("vehicles").update({status:"pending",updated_at:new Date().toISOString()}).eq("id",vehicle.id));
      return res.sendStatus(409);
    }
    await timed(db.from("nave_driver_exception_audit").insert({exception_id:inserted.data.id,actor_id:s.user,driver_id:id,action:"granted",reason,missing_documents:missing,expires_at:expiresAt}));
    await timed(db.from("nave_review_audit").insert({actor_id:s.user,driver_id:id,record_kind:"document_exception",record_id:inserted.data.id,old_status:reason.slice(0,80),new_status:"exception_until_"+expires}));
    return res.json({granted:true,expires_at:expiresAt});
  },true));

  app.post("/central/api/motoristas/:id/excecao/revogar",protect(async(req,res,s)=>{
    if(!(await isMaster(s.user)))return res.sendStatus(403);
    const id=req.params.id;if(!UUID.test(id)||req.body?.reviewed!==true)return res.sendStatus(400);
    const current=await activeException(id);if(!current)return res.sendStatus(409);
    const revoked=await timed(db.from("nave_driver_document_exceptions").update({revoked_at:new Date().toISOString()}).eq("id",current.id).is("revoked_at",null));
    if(revoked.error)throw revoked.error;
    if(current.vehicle_was_pending)await timed(db.from("vehicles").update({status:"pending",updated_at:new Date().toISOString()}).eq("id",current.vehicle_id).eq("driver_id",id));
    await timed(db.from("nave_driver_exception_audit").insert({exception_id:current.id,actor_id:s.user,driver_id:id,action:"revoked",reason:current.reason,missing_documents:current.missing_documents,expires_at:current.expires_at}));
    await timed(db.from("nave_review_audit").insert({actor_id:s.user,driver_id:id,record_kind:"document_exception",record_id:current.id,old_status:"exception_active",new_status:"exception_revoked"}));
    return res.json({revoked:true});
  },true));

  app.get("/central/api/corridas",protect(async(req,res,s)=>{
    const page=getPage(req);if(page===null)return res.sendStatus(400);
    const rideSelect="id,status,created_at,updated_at,accepted_at,accepted_driver_id,accepted_vehicle_id,fare_quote_cents,route_distance_m,requested_payment_method,web_passenger_id,platform_fee_percent,platform_fee_cents";
    let rideQuery=await paged(db.from("nave_wa_ride_requests").select(rideSelect).eq("quote_is_test_only",false).order("created_at",{ascending:false}).order("id"),page);
    if(rideQuery.error)rideQuery=await paged(db.from("nave_wa_ride_requests").select("id,status,created_at,updated_at,accepted_at,accepted_driver_id,accepted_vehicle_id,fare_quote_cents,route_distance_m,requested_payment_method,web_passenger_id").eq("quote_is_test_only",false).order("created_at",{ascending:false}).order("id"),page);
    const rows=read(rideQuery);
    const ids=rows.map(x=>x.id);
    if(!ids.length)return respond(res,rows,page);
    const [orders,paid,receipts,direct]=await Promise.all([
      timed(db.from("nave_mp_orders").select("ride_id,status,amount_cents,payment_choice,payment_reference,provider_status_at").in("ride_id",ids)),
      timed(db.from("nave_wa_payment_reconciliations").select("ride_id,provider,amount_cents,payment_method,pix_reference,paid_at").in("ride_id",ids)),
      timed(db.from("nave_ride_receipts").select("ride_id,delivery_state,issued_at").in("ride_id",ids)),
      timed(db.from("nave_direct_ride_payments").select("ride_id,method,amount_cents,confirmed_at").in("ride_id",ids)),
    ]);
    const orderMap=new Map(read(orders).map(x=>[x.ride_id,x])),paidMap=new Map(read(paid).map(x=>[x.ride_id,x])),receiptMap=new Map(read(receipts).map(x=>[x.ride_id,x])),directMap=new Map((read(direct)||[]).map(x=>[x.ride_id,x]));
    const result=rows.map(r=>{
      const o=orderMap.get(r.id),p=paidMap.get(r.id),rec=receiptMap.get(r.id),directPay=directMap.get(r.id);
      const confirmed=!!(o?.status==="paid"&&p?.provider==="mercado_pago"&&p.payment_method===o.payment_choice&&p.payment_method===r.requested_payment_method&&
        p.pix_reference&&p.pix_reference===o.payment_reference&&Number(p.amount_cents)===Number(o.amount_cents)&&Number(p.amount_cents)===Number(r.fare_quote_cents));
      const payment=o?{status:o.status,choice:o.payment_choice,amount_cents:o.amount_cents,confirmed,confirmed_at:confirmed?p.paid_at:null}:null;
      const {web_passenger_id,...publicRide}=r;
      return {...publicRide,incident_available:incident.ready()&&Boolean(web_passenger_id&&r.accepted_driver_id)&&r.accepted_driver_id!==s.user&&web_passenger_id!==s.user&&["accepted","arriving","in_progress","completed","cancelled"].includes(r.status),payment,direct_payment:directPay||null,receipt_state:rec?.delivery_state||null,receipt_issued_at:rec?.issued_at||null,
        payout_status:directPay?"paid_direct_to_driver":r.status==="completed"&&confirmed?"awaiting_financial_reconciliation":"not_eligible"};
    });
    return respond(res,result,page);
  }));


  app.post("/central/api/incidentes/:ride",protect(async(req,res,s)=>{
    if(!incident.ready())return res.sendStatus(404);
    const data=await incident.disclose({client:s.client,actor:s.user,rideId:req.params.ride,protocol:req.body?.protocol,category:req.body?.category,scope:req.body?.scope});
    if(data.error)return res.sendStatus(data.error==="entrada"?400:data.error==="negado"?403:404);
    return res.json(data);
  },true));

  app.get("/central/api/inscricoes",protect(async(req,res,s)=>{
    const page=getPage(req);if(page===null)return res.sendStatus(400);
    if(s.temporary){
      const candidate=await temporaryScope(s.client,s.user);if(!candidate)return res.sendStatus(403);
      const r=read(await timed(db.from("nave_driver_onboarding").select("id,status,created_at,expires_at,whatsapp_verified_at,email_verified_at,auth_user_id").eq("id",candidate).maybeSingle()));
      if(!r)return respond(res,[],0);
      return respond(res,[{id:r.id,full_name:"Candidato autorizado para revisão do convite",email_masked:"E-mail protegido",phone_masked:"Telefone protegido",status:Date.parse(r.expires_at)<=Date.now()?"expired":r.status,created_at:r.created_at,whatsapp_verified:Boolean(r.whatsapp_verified_at),email_verified:Boolean(r.email_verified_at),own:r.auth_user_id===s.user}],0);
    }
    const list=read(await paged(db.from("nave_driver_onboarding").select("id,full_name,email,phone_e164,declared_phone_e164,email_first,status,created_at,expires_at,whatsapp_verified_at,email_verified_at,auth_user_id,reviewed_at,reviewed_by").order("created_at",{ascending:false}).order("id"),page));
    const maskEmail=email=>{const [local,domain]=String(email||"").split("@");return domain?local.slice(0,1)+"•••@"+domain:"—";};
    const maskPhone=phone=>phone?"+••••••"+String(phone).slice(-4):"—";
    return respond(res,list.map(r=>({id:r.id,full_name:r.full_name,email_masked:maskEmail(r.email),phone_masked:maskPhone(r.phone_e164||r.declared_phone_e164),
      status:Date.parse(r.expires_at)<=Date.now()?"expired":(env.NAVE_DRIVER_ONBOARDING_SELF_PIN==="true"&&r.status==="awaiting_admin"&&r.whatsapp_verified_at&&r.email_verified_at?"ready_to_pin":r.status),pre_registration:Boolean(r.email_first&&r.email_verified_at&&!r.whatsapp_verified_at),created_at:r.created_at,whatsapp_verified:Boolean(r.whatsapp_verified_at),
      email_verified:Boolean(r.email_verified_at),own:r.auth_user_id===s.user,reviewed_at:r.reviewed_at,reviewed_by:r.reviewed_by})),page);
  },false,true));
  app.post("/central/api/inscricoes/:id/decidir",protect(async(req,res,s)=>{
    const id=req.params.id,decision=req.body?.decision;if(!UUID.test(id)||!["authorized","rejected"].includes(decision)||req.body?.reviewed!==true)return res.sendStatus(400);
    if(s.temporary){
      if(decision!=="authorized"||id!==await temporaryScope(s.client,s.user))return res.sendStatus(403);
      const ok=read(await timed(s.client.rpc("nave_temporary_authorize_invite",{p_id:id})));if(!ok)return res.sendStatus(409);
      return res.json({reviewed:true});
    }
    const row=read(await timed(db.from("nave_driver_onboarding").select("status,auth_user_id,whatsapp_verified_at,email_verified_at").eq("id",id).maybeSingle()));
    if(!row)return res.sendStatus(404);
    if(row.auth_user_id===s.user)return res.sendStatus(403);
    if(row.status!=="awaiting_admin"||!row.whatsapp_verified_at||!row.email_verified_at)return res.sendStatus(409);
    const ok=read(await timed(s.client.rpc("nave_admin_decide_onboarding",{p_id:id,p_decision:decision})));
    if(!ok)return res.sendStatus(409);
    return res.json({reviewed:true});
  },true,true));

  app.get("/central/api/taxa-zero",protect(async(_req,res)=>{
    const day=saoPauloDay(new Date());
    try{read(await timed(db.rpc("nave_assign_zero_fee_day",{p_day:day})));}catch{}
    const settings=read(await timed(db.from("nave_zero_fee_settings").select("enabled,slot_count,hour_threshold,updated_at").eq("singleton",true).maybeSingle()));
    const summary=read(await timed(db.from("nave_zero_fee_days").select("day,assigned_at,slot_count,hour_threshold,eligible_count").eq("day",day).maybeSingle()));
    const assigned=read(await timed(db.from("nave_zero_fee_assignments").select("driver_id,rank,previous_online_seconds,last_zero_fee_day,approved_at").eq("day",day).order("rank").limit(200)));
    const drivers=read(await timed(db.from("driver_profiles").select("user_id,driver_code,reviewed_at,created_at").eq("status","approved").eq("ear_verified",true).eq("background_check_verified",true).order("driver_code").limit(300)));
    const ids=[...new Set([...(assigned||[]).map(x=>x.driver_id),...(drivers||[]).map(x=>x.user_id)])];
    const names=ids.length?read(await timed(db.from("user_profiles").select("user_id,display_name").in("user_id",ids))):[];
    const nameById=new Map((names||[]).map(n=>[n.user_id,n.display_name]));
    const codeById=new Map((drivers||[]).map(d=>[d.user_id,d.driver_code]));
    const hours=[];
    for(const driver of drivers||[]){
      const seconds=read(await timed(db.rpc("nave_driver_online_seconds",{p_driver:driver.user_id,p_day:day})));
      hours.push({driver_id:driver.user_id,driver_code:driver.driver_code,display_name:nameById.get(driver.user_id)||"Cadastro",online_seconds:Number(seconds)||0,assigned:(assigned||[]).some(a=>a.driver_id===driver.user_id)});
    }
    return res.json({
      day,settings:settings||{enabled:true,slot_count:20,hour_threshold:6},summary:summary||null,
      assignments:(assigned||[]).map(row=>({...row,driver_code:codeById.get(row.driver_id)||"",display_name:nameById.get(row.driver_id)||"Cadastro"})),
      hours,rows:[],hasMore:false,page:0
    });
  }));

  app.post("/central/api/taxa-zero",protect(async(req,res,s)=>{
    const enabled=req.body?.enabled, slotCount=req.body?.slotCount, hourThreshold=req.body?.hourThreshold;
    if(typeof enabled!=="boolean"||!Number.isInteger(slotCount)||typeof hourThreshold!=="number"||!Number.isFinite(hourThreshold))return res.sendStatus(400);
    const result=await timed(s.client.rpc("nave_admin_update_zero_fee_settings",{p_enabled:enabled,p_slot_count:slotCount,p_hour_threshold:hourThreshold}));
    if(result.error){
      if(["P0001","23514","42501"].includes(result.error.code))return res.status(409).json({error:"Configuração não registrada."});
      throw result.error;
    }
    return res.json({saved:true});
  },true));

  app.get("/central/api/ao-vivo",protect(async(_req,res)=>{
    const now=new Date();
    const day=saoPauloDay(now);
    try{read(await timed(db.rpc("nave_close_stale_online_sessions")));}catch{}
    try{read(await timed(db.rpc("nave_assign_zero_fee_day",{p_day:day})));}catch{}
    const [drivers,sessions,presence,rides,positions,live,assigned,zeroSettings,feeSettings,payments,vehicles,names,ops]=await Promise.all([
      timed(db.from("driver_profiles").select("user_id,driver_code,status,pix_key").in("status",["pending","under_review","approved"]).limit(300)),
      timed(db.from("nave_driver_online_sessions").select("driver_id,started_at,last_heartbeat_at,ended_at").gte("last_heartbeat_at",new Date(now.getTime()-8*86400000).toISOString()).limit(4000)),
      timed(db.from("nave_driver_presence").select("driver_id,vehicle_id,available_until").gt("available_until",now.toISOString()).limit(300)),
      timed(db.from("nave_wa_ride_requests").select("accepted_driver_id,accepted_vehicle_id,status").eq("quote_is_test_only",false).in("status",["accepted","arriving","in_progress"]).limit(300)),
      timed(db.from("nave_driver_last_position").select("driver_id,lat,lng,sampled_at").limit(300)),
      timed(db.from("nave_ride_live_position").select("driver_id,lat,lng,sampled_at").limit(300)),
      timed(db.from("nave_zero_fee_assignments").select("driver_id").eq("day",day).limit(200)),
      timed(db.from("nave_zero_fee_settings").select("slot_count,hour_threshold").eq("singleton",true).maybeSingle()),
      timed(db.from("nave_daily_fee_settings").select("billing_enabled,daily_fee_cents").eq("singleton",true).maybeSingle()),
      timed(db.from("nave_daily_fee_payments").select("driver_id,status").eq("day",day).limit(300)),
      timed(db.from("vehicles").select("id,driver_id,make,model,plate,status").limit(400)),
      timed(db.from("user_profiles").select("user_id,display_name,phone_e164").limit(400)),
      timed(db.from("nave_ops_settings").select("roster_size").eq("singleton",true).maybeSingle()),
    ]);
    const driverRows=read(drivers)||[];
    const sessionRows=read(sessions)||[];
    const presenceBy=new Map((read(presence)||[]).map(x=>[x.driver_id,x]));
    const rideBy=new Map((read(rides)||[]).filter(x=>x.accepted_driver_id).map(x=>[x.accepted_driver_id,x]));
    const posBy=new Map();
    for(const row of [...(read(positions)||[]),...(read(live)||[])]){
      const prev=posBy.get(row.driver_id);
      if(!prev||Date.parse(row.sampled_at)>Date.parse(prev.sampled_at))posBy.set(row.driver_id,row);
    }
    const assignedSet=new Set((read(assigned)||[]).map(x=>x.driver_id));
    const payBy=new Map((read(payments)||[]).map(x=>[x.driver_id,x.status]));
    const vehicleBy=new Map();
    for(const car of read(vehicles)||[]){
      const prev=vehicleBy.get(car.driver_id);
      if(!prev||(car.status==="approved"&&prev.status!=="approved"))vehicleBy.set(car.driver_id,car);
    }
    const nameBy=new Map((read(names)||[]).map(x=>[x.user_id,x]));
    const sessionsBy=new Map();
    for(const row of sessionRows){
      const list=sessionsBy.get(row.driver_id)||[];
      list.push({startedAt:row.started_at,lastHeartbeatAt:row.last_heartbeat_at,endedAt:row.ended_at});
      sessionsBy.set(row.driver_id,list);
    }
    const billing=read(feeSettings)?.billing_enabled===true;
    const slots=Number(read(zeroSettings)?.slot_count)||20;
    const hoursGoal=Number(read(zeroSettings)?.hour_threshold)||6;
    const rows=driverRows.map(driver=>{
      const id=driver.user_id;
      const ride=rideBy.get(id);
      const present=presenceBy.get(id);
      const open=(sessionsBy.get(id)||[]).find(s=>!s.endedAt&&Date.parse(s.lastHeartbeatAt)>now.getTime()-120000);
      const liveStatus=ride?"on_ride":(present||open)?"free":"offline";
      const status=["pending","under_review"].includes(driver.status)?"review":liveStatus;
      const lastSession=(sessionsBy.get(id)||[]).slice().sort((a,b)=>Date.parse(b.lastHeartbeatAt)-Date.parse(a.lastHeartbeatAt))[0];
      const pos=posBy.get(id);
      const lastSeen=lastSession?.lastHeartbeatAt||pos?.sampled_at||null;
      const car=vehicleBy.get(id);
      let feeStatus="billing_off";
      if(assignedSet.has(id))feeStatus="zero_fee";
      else if(!billing)feeStatus="billing_off";
      else if(payBy.get(id)==="confirmed")feeStatus="daily_paid";
      else feeStatus="daily_pending";
      return {
        id,name:nameBy.get(id)?.display_name||"Motorista",code:driver.driver_code||"",
        vehicle:[car?.make,car?.model].filter(Boolean).join(" "),plate:car?.plate||"",
        status,liveStatus,reviewStatus:driver.status,lastSeenAt:lastSeen,onlineSecondsToday:onlineSecondsForDay(sessionsBy.get(id)||[],day,now),
        hourThreshold:hoursGoal,feeStatus,hasPhoto:true,
        lat:liveStatus==="offline"||status==="review"?null:(pos?Number(pos.lat):null),
        lng:liveStatus==="offline"||status==="review"?null:(pos?Number(pos.lng):null),
      };
    }).sort((a,b)=>b.onlineSecondsToday-a.onlineSecondsToday||a.name.localeCompare(b.name,"pt-BR"));
    const rosterEnv=Number(env.NAVE_DRIVER_ROSTER_SIZE);
    const rosterSize=Number.isInteger(rosterEnv)&&rosterEnv>=1&&rosterEnv<=200?rosterEnv:(Number(read(ops)?.roster_size)||30);
    const slotsRoster=rows.slice();
    while(slotsRoster.length<rosterSize)slotsRoster.push({vacant:true,id:"vaga-"+slotsRoster.length,name:"Vaga disponível",status:"vacant"});
    const online=rows.filter(r=>r.liveStatus!=="offline").length;
    const onRide=rows.filter(r=>r.liveStatus==="on_ride").length;
    const mapsJsKey=/^AIza[0-9A-Za-z_-]{20,}$/.test(env.NAVE_GOOGLE_MAPS_JS_KEY||"")?env.NAVE_GOOGLE_MAPS_JS_KEY:"";
    return res.json({
      updatedAt:now.toISOString(),day,rosterSize,filled:rows.length,
      summary:{online,onRide,free:Math.max(0,online-onRide),zeroFeeRemaining:Math.max(0,slots-assignedSet.size),zeroFeeSlots:slots},
      map:{provider:mapsJsKey?"google":"carto",mapsJsKey:mapsJsKey||undefined,center:{lat:-24.7136,lng:-53.7431},zoom:13},
      drivers:slotsRoster,hasMore:false,page:0,rows:[]
    });
  }));

  function shortAddress(label){
    const text=String(label||"").trim();
    if(!text)return "Endereço";
    const head=text.split(" - ")[0].trim();
    return head.length>42?head.slice(0,40)+"…":head;
  }
  function rideStatusGroup(status){
    if(["accepted","arriving","in_progress","dispatching"].includes(status))return "em andamento";
    if(status==="completed")return "concluída";
    if(["cancelled","canceled","expired"].includes(status))return "cancelada";
    return status||"—";
  }
  async function passengerFirstName(userId){
    if(!UUID.test(userId||"")||!/^[a-f0-9]{64}$/i.test(env.NAVE_PASSENGER_PROFILE_KEY||""))return null;
    try{
      const row=read(await timed(db.from("nave_passenger_private_profiles").select("encrypted_fields,expires_at,purge_started_at").eq("auth_user_id",userId).maybeSingle()));
      if(!row||row.purge_started_at||!(Date.parse(row.expires_at)>Date.now()))return null;
      const bytes=Buffer.from(row.encrypted_fields,"base64");
      if(bytes.length<29)return null;
      const decipher=createDecipheriv("aes-256-gcm",Buffer.from(env.NAVE_PASSENGER_PROFILE_KEY,"hex"),bytes.subarray(0,12));
      decipher.setAAD(Buffer.from("nave-passenger-v1|"+userId+"|fields"));decipher.setAuthTag(bytes.subarray(12,28));
      const fields=JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString("utf8"));
      const first=String(fields.name||"").trim().split(/\s+/)[0];
      return first||null;
    }catch{return null;}
  }
  app.get("/central/api/ao-vivo/corridas",protect(async(req,res)=>{
    const page=getPage(req);if(page===null)return res.sendStatus(400);
    const q=typeof req.query.q==="string"?req.query.q.trim().slice(0,80):"";
    const size=20;
    let query=db.from("nave_wa_ride_requests").select("id,ride_number,status,created_at,updated_at,accepted_at,accepted_driver_id,accepted_vehicle_id,fare_quote_cents,pickup_label,destination_label,requested_payment_method,pickup_google_confirmed_id,destination_google_confirmed_id").eq("quote_is_test_only",false).order("created_at",{ascending:false}).order("id",{ascending:false});
    const fetched=read(await timed(query.range(0,399)))||[];
    const driverIds=[...new Set(fetched.map(r=>r.accepted_driver_id).filter(Boolean))];
    const vehicleIds=[...new Set(fetched.map(r=>r.accepted_vehicle_id).filter(Boolean))];
    const [names,cars]=await Promise.all([
      driverIds.length?timed(db.from("user_profiles").select("user_id,display_name").in("user_id",driverIds)):Promise.resolve({data:[]}),
      vehicleIds.length?timed(db.from("vehicles").select("id,plate").in("id",vehicleIds)):Promise.resolve({data:[]}),
    ]);
    const nameBy=new Map((read(names)||[]).map(x=>[x.user_id,x.display_name]));
    const plateBy=new Map((read(cars)||[]).map(x=>[x.id,x.plate]));
    const needle=q.toLowerCase().replace(/^#/,"");
    const filtered=fetched.map(r=>({
      id:r.id,number:r.ride_number,status:r.status,statusLabel:rideStatusGroup(r.status),
      createdAt:r.created_at,driverName:r.accepted_driver_id?(nameBy.get(r.accepted_driver_id)||"Motorista"):"Sem motorista",
      plate:r.accepted_vehicle_id?(plateBy.get(r.accepted_vehicle_id)||""):"",
      pickup:r.pickup_label||"",destination:r.destination_label||"",
      route:shortAddress(r.pickup_label)+" → "+shortAddress(r.destination_label),
      fareCents:r.fare_quote_cents,
    })).filter(r=>!needle||String(r.number||"").includes(needle)||r.driverName.toLowerCase().includes(needle)||String(r.plate||"").toLowerCase().includes(needle)||r.id.startsWith(needle));
    const start=page*size;
    return res.json({rows:filtered.slice(start,start+size),hasMore:filtered.length>start+size,page});
  }));

  app.get("/central/api/ao-vivo/corridas/:id",protect(async(req,res)=>{
    const id=req.params.id;if(!UUID.test(id))return res.sendStatus(400);
    const ride=read(await timed(db.from("nave_wa_ride_requests").select("id,ride_number,status,created_at,updated_at,accepted_at,accepted_driver_id,accepted_vehicle_id,fare_quote_cents,pickup_label,destination_label,requested_payment_method,web_passenger_id,pickup_google_confirmed_id,destination_google_confirmed_id").eq("id",id).eq("quote_is_test_only",false).maybeSingle()));
    if(!ride)return res.sendStatus(404);
    const [name,car,pay,points,live]=await Promise.all([
      ride.accepted_driver_id?timed(db.from("user_profiles").select("display_name").eq("user_id",ride.accepted_driver_id).maybeSingle()):Promise.resolve({data:null}),
      ride.accepted_vehicle_id?timed(db.from("vehicles").select("make,model,plate").eq("id",ride.accepted_vehicle_id).maybeSingle()):Promise.resolve({data:null}),
      timed(db.from("nave_direct_ride_payments").select("method,amount_cents,confirmed_at").eq("ride_id",id).maybeSingle()),
      timed(db.from("nave_ride_track_points").select("pickup_lat,pickup_lng,destination_lat,destination_lng").eq("ride_id",id).maybeSingle()),
      timed(db.from("nave_ride_live_position").select("lat,lng,sampled_at").eq("ride_id",id).maybeSingle()),
    ]);
    const vehicle=read(car);
    const method=ride.requested_payment_method==="CASH"?"Dinheiro ao motorista":ride.requested_payment_method==="PIX_DRIVER"?"Pix ao motorista":(ride.requested_payment_method||"Não definido");
    const track=read(points);
    return res.json({
      id:ride.id,number:ride.ride_number,status:ride.status,statusLabel:rideStatusGroup(ride.status),
      passengerFirstName:await passengerFirstName(ride.web_passenger_id),
      driverName:read(name)?.display_name||null,vehicle:[vehicle?.make,vehicle?.model].filter(Boolean).join(" "),plate:vehicle?.plate||"",
      pickup:ride.pickup_label||"Endereço não registrado",destination:ride.destination_label||"Endereço não registrado",
      fareCents:ride.fare_quote_cents,paymentMethod:method,payment:read(pay)||null,
      timeline:[
        {label:"Pedido",at:ride.created_at},
        ride.accepted_at?{label:"Motorista aceitou",at:ride.accepted_at}:null,
        {label:rideStatusGroup(ride.status),at:ride.updated_at},
      ].filter(Boolean),
      map:{
        pickup:track?.pickup_lat!=null?{lat:Number(track.pickup_lat),lng:Number(track.pickup_lng)}:null,
        destination:track?.destination_lat!=null?{lat:Number(track.destination_lat),lng:Number(track.destination_lng)}:null,
        driver:read(live)?{lat:Number(read(live).lat),lng:Number(read(live).lng)}:null,
      },
    });
  }));

  app.get("/central/api/ao-vivo/:id",protect(async(req,res,s)=>{
    const id=req.params.id;if(!UUID.test(id))return res.sendStatus(400);
    const now=new Date();
    const day=saoPauloDay(now);
    const sessions=read(await timed(db.from("nave_driver_online_sessions").select("started_at,last_heartbeat_at,ended_at").eq("driver_id",id).gte("last_heartbeat_at",new Date(now.getTime()-8*86400000).toISOString()).limit(400)))||[];
    const mapped=sessions.map(s=>({startedAt:s.started_at,lastHeartbeatAt:s.last_heartbeat_at,endedAt:s.ended_at}));
    const history=[];
    for(let i=0;i<7;i++){
      const d=shiftDay(day,-i);
      history.push({day:d,onlineSeconds:onlineSecondsForDay(mapped,d,now)});
    }
    const [profile,name,vehicles,documents,fee,pay]=await Promise.all([
      timed(db.from("driver_profiles").select("user_id,driver_code,status,pix_key,submitted_at").eq("user_id",id).maybeSingle()),
      timed(db.from("user_profiles").select("display_name,phone_e164").eq("user_id",id).maybeSingle()),
      timed(db.from("vehicles").select("id,make,model,model_year,plate,powertrain,status").eq("driver_id",id).order("created_at",{ascending:false}).limit(20)),
      timed(db.from("driver_documents").select("id,document_type,review_status,uploaded_at,reviewed_at").eq("driver_id",id).order("uploaded_at",{ascending:false}).order("id",{ascending:false}).limit(500)),
      timed(db.from("nave_daily_fee_settings").select("billing_enabled").eq("singleton",true).maybeSingle()),
      timed(db.from("nave_daily_fee_payments").select("id,status,amount_cents").eq("driver_id",id).eq("day",day).maybeSingle()),
    ]);
    const row=read(profile);if(!row)return res.sendStatus(404);
    const latest=new Map();for(const doc of read(documents)||[])if(!latest.has(doc.document_type))latest.set(doc.document_type,doc);
    const required=Object.entries(TYPES).map(([key,label])=>({type:key,label,document:latest.get(key)||null}));
    const phone=read(name)?.phone_e164;
    const current=await activeException(id);
    return res.json({
      id,history,
      profile:{...row,display_name:read(name)?.display_name||"Cadastro",phone_masked:phone?"+••••••"+String(phone).slice(-4):"—",own:id===s.user,exception_until:current?.expires_at||null},
      master:await isMaster(s.user),
      vehicles:read(vehicles)||[],required,
      documentComplete:required.every(x=>x.document?.review_status==="approved"),
      exception:current?{expires_at:current.expires_at,reason:current.reason,missing_documents:current.missing_documents}:null,
      billingEnabled:read(fee)?.billing_enabled===true,
      dailyPayment:read(pay)||null,
    });
  }));

  app.get("/central/api/ao-vivo/:id/foto",protect(async(req,res)=>{
    const id=req.params.id;if(!UUID.test(id))return res.sendStatus(400);
    const photo=await loadLatestDriverPhoto(db,id);
    if(!photo?.jpeg)return res.sendStatus(404);
    res.set("Content-Type","image/jpeg");
    return res.send(photo.jpeg);
  }));

  app.post("/central/api/ao-vivo/vagas",protect(async(req,res,s)=>{
    const size=req.body?.rosterSize;
    if(!Number.isInteger(size)||size<1||size>200)return res.sendStatus(400);
    read(await timed(db.from("nave_ops_settings").upsert({singleton:true,roster_size:size,updated_at:new Date().toISOString(),updated_by:s.user},{onConflict:"singleton"})));
    return res.json({saved:true,rosterSize:size});
  },true));

  app.get("/central/api/diaria",protect(async(_req,res)=>{
    const day=saoPauloDay(new Date());
    const settings=read(await timed(db.from("nave_daily_fee_settings").select("billing_enabled,daily_fee_cents,nave_pix_key,updated_at").eq("singleton",true).maybeSingle()));
    const pending=read(await timed(db.from("nave_daily_fee_payments").select("id,driver_id,day,amount_cents,status,submitted_at,receipt_mime").eq("status","pending").order("submitted_at",{ascending:false}).limit(100)))||[];
    const ids=pending.map(x=>x.driver_id);
    const names=ids.length?read(await timed(db.from("user_profiles").select("user_id,display_name").in("user_id",ids))):[];
    const nameBy=new Map((names||[]).map(x=>[x.user_id,x.display_name]));
    return res.json({day,settings:settings||{billing_enabled:false,daily_fee_cents:2000,nave_pix_key:""},pending:pending.map(x=>({...x,display_name:nameBy.get(x.driver_id)||"Motorista"})),rows:[],hasMore:false,page:0});
  }));

  app.post("/central/api/diaria",protect(async(req,res,s)=>{
    const billing=req.body?.billingEnabled, cents=req.body?.dailyFeeCents, pix=typeof req.body?.navePixKey==="string"?req.body.navePixKey.trim():null;
    if(typeof billing!=="boolean"||!Number.isInteger(cents)||cents<0||cents>100000||pix===null||pix.length>140)return res.sendStatus(400);
    read(await timed(db.from("nave_daily_fee_settings").update({billing_enabled:billing,daily_fee_cents:cents,nave_pix_key:pix,updated_at:new Date().toISOString(),updated_by:s.user}).eq("singleton",true)));
    await timed(db.from("nave_daily_fee_audit").insert({driver_id:s.user,actor_id:s.user,action:"settings",detail:billing?"Cobrança da diária ligada":"Cobrança da diária desligada"}));
    return res.json({saved:true});
  },true));

  app.get("/central/api/diaria/:id/comprovante",protect(async(req,res)=>{
    const id=req.params.id;if(!UUID.test(id))return res.sendStatus(400);
    const row=read(await timed(db.from("nave_daily_fee_payments").select("receipt_mime,receipt_base64").eq("id",id).maybeSingle()));
    if(!row)return res.sendStatus(404);
    res.set("Content-Type",row.receipt_mime);
    return res.send(Buffer.from(row.receipt_base64,"base64"));
  }));

  app.post("/central/api/diaria/:id/decidir",protect(async(req,res,s)=>{
    const id=req.params.id,decision=req.body?.decision;
    if(!UUID.test(id)||!["confirmed","rejected"].includes(decision)||req.body?.reviewed!==true)return res.sendStatus(400);
    const row=read(await timed(db.from("nave_daily_fee_payments").select("id,driver_id,status").eq("id",id).maybeSingle()));
    if(!row||row.status!=="pending")return res.sendStatus(409);
    read(await timed(db.from("nave_daily_fee_payments").update({status:decision,reviewed_at:new Date().toISOString(),reviewed_by:s.user}).eq("id",id).eq("status","pending")));
    await timed(db.from("nave_daily_fee_audit").insert({payment_id:id,driver_id:row.driver_id,actor_id:s.user,action:decision,detail:decision==="confirmed"?"Pagamento da diária confirmado":"Pagamento da diária rejeitado"}));
    return res.json({reviewed:true});
  },true));

  app.get("/central/api/auditoria",protect(async(req,res)=>{
    const page=getPage(req);if(page===null)return res.sendStatus(400);
    const rows=read(await paged(db.from("nave_review_audit").select("id,actor_id,driver_id,record_kind,record_id,old_status,new_status,occurred_at").order("occurred_at",{ascending:false}).order("id",{ascending:false}),page));
    return respond(res,rows,page);
  }));
}

module.exports={mountCentral,TYPES};
