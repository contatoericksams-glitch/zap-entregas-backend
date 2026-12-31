"use strict";
const {createHmac,randomUUID,timingSafeEqual}=require("node:crypto");
const {createGoogleRouteClient,googleRouteConfigured}=require("./google-route");
const {quoteCents}=require("./primeira-classe");
const {createPassengerAccount}=require("./passenger-account");
const {publicLaunchNotice}=require("./campaign");
const idPattern=/^[-\w]{6,160}$/;
const fields=new Set(["pickup","destination"]);
const clean=(v,max=150)=>typeof v==="string"?v.replace(/[\p{Cc}\p{Cf}<>]/gu," ").replace(/\s+/g," ").trim().slice(0,max):"";
const fold=s=>clean(s).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const fieldMask="suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.types";
function passengerConfigured(env=process.env){
 return env.NAVE_PASSENGER_PWA==="true"&&Boolean(env.NAVE_GOOGLE_PLACES_API_KEY)&&String(env.NAVE_PASSENGER_SESSION_SECRET||env.META_APP_SECRET||"").length>=32;
}
function validInput(v){
 return typeof v==="string"&&v.trim().length>=3&&v.trim().length<=100&&/^[\p{L}\d\s.,º°'()-]+$/u.test(v)&&!/[\d]{7,}|\b(?:cpf|telefone|senha|pix|apto|apartamento|bloco)\b/i.test(fold(v));
}
function locality(d){
 const c=Array.isArray(d?.addressComponents)?d.addressComponents:[];
 const get=t=>c.find(x=>x.types?.includes(t));
 if(get("country")?.shortText!=="BR"||get("administrative_area_level_1")?.shortText!=="PR")return null;
 const municipality=fold(get("administrative_area_level_2")?.longText||get("locality")?.longText);
 if(!["toledo","ouro verde do oeste"].includes(municipality))return null;
 const district=clean(get("sublocality_level_1")?.longText||get("sublocality")?.longText||get("neighborhood")?.longText||get("administrative_area_level_3")?.longText,80);
 const city=fold(district)==="novo sobradinho"?"Novo Sobradinho":municipality==="toledo"?"Toledo":"Ouro Verde do Oeste";
 const route=clean(get("route")?.longText,100),number=clean(get("street_number")?.longText,20),address=clean(d.formattedAddress,200);
 if(!address||d.id==null||!idPattern.test(d.id))return null;
 const types=Array.isArray(d.types)?d.types:[];
 // Routes, neighborhoods, postal codes and area-only results cannot define a pickup point.
 const areaOnly=types.includes("route")||types.some(t=>["locality","sublocality","postal_code","administrative_area_level_2","administrative_area_level_3","neighborhood","political"].includes(t));
 const numbered=Boolean(number&&/^\d{1,6}[a-zA-Z]?$/.test(number));
 // A physical establishment or premise can have a valid Maps location
 // without a street number (e.g. S/N); never treat a route or area as precise.
 const lat=d.location?.latitude,lng=d.location?.longitude;
 const physical=types.some(t=>["establishment","premise","subpremise"].includes(t))&&Number.isFinite(lat)&&Number.isFinite(lng)&&lat>=-25.1&&lat<=-24.3&&lng>=-54.5&&lng<=-53.25;
 const precise=Boolean(!areaOnly&&((route&&numbered)||physical));
 if(!precise&&!route)return null;
 return {city,district,route,number,address,precise};
}
function mountPassengerPlaces(app,supabase,{env=process.env,fetcher=globalThis.fetch,now=Date.now,logger=console,clientFactory,mp}={}){
 const account=createPassengerAccount({db:supabase,env,clientFactory,now,mp});
 const configured=passengerConfigured(env),secret=env.NAVE_PASSENGER_SESSION_SECRET||env.META_APP_SECRET||"";
 const sign=(s)=>createHmac("sha256",secret).update("nave-passenger-v1|"+s).digest("base64url");
 const token=(id,exp)=>id+"."+exp+"."+sign(id+"."+exp);
 const parseToken=(value)=>{
  if(typeof value!=="string"||value.length>130)return null;
  const [id,exp,sig,...rest]=value.split(".");
  if(rest.length||!/^[-\w]{36}$/.test(id||"")||!/^\d{13}$/.test(exp||"")||Number(exp)<=now()||!/^[\w-]{43}$/.test(sig||""))return null;
  const expected=sign(id+"."+exp);
  return timingSafeEqual(Buffer.from(expected),Buffer.from(sig))?id:null;
 };
 const origin=env.NAVE_PASSENGER_ORIGIN||"https://nave-whatsapp-backend.onrender.com";
 const sessions=new Map(),peers=new Map();
 const routeClient=createGoogleRouteClient({env,fetcher,logger});
 const bounded=(v,fallback,min,max)=>Number.isInteger(Number(v))&&Number(v)>=min&&Number(v)<=max?Number(v):fallback;
 const dailyCap=bounded(env.NAVE_PASSENGER_GOOGLE_DAILY_CAP,300,10,5000);
 // Per field: up to 200 autocomplete searches plus 20 place selections.
 // Session budget accommodates both fields and normal quote/account operations.
 const fieldAutocompleteCap=200,fieldDetailsCap=20,sessionRequestCap=480;
 const maxSessions=2000;
 const trim=()=>{for(const [id,s] of sessions)if(s.expires<=now())sessions.delete(id);for(const [id,p] of peers)if(p.until<=now())peers.delete(id);};
 function peer(req){
  // Use socket peer rather than spoofable user-supplied X-Forwarded-For; behind
  // a proxy this can be shared, so hard DB cap and per-session caps apply too.
  return sign(String(req.ip||req.socket?.remoteAddress||"unknown")).slice(0,28);
 }
 function peerLimit(req,creating){
  const key=peer(req),t=now();let p=peers.get(key);
  if(!p||p.until<=t){if(peers.size>=4000)return false;p={until:t+60000,requests:0,created:0};peers.set(key,p);}
  if(p.requests>=90||(creating&&p.created>=12))return false;
  p.requests++;if(creating)p.created++;return true;
 }
 function fail(res,status,error){return res.status(status).json({error});}
 function enter(req,res,create=false,poll=false){
  res.set("Cache-Control","no-store, private");res.set("Vary","Origin");
  if(req.get("origin")!==origin||!req.is("application/json")||(req.get("sec-fetch-site")&&req.get("sec-fetch-site")!=="same-origin")){fail(res,403,"origem");return null;}
  if(!configured||!supabase){fail(res,503,"indisponivel");return null;}
  trim();if(!peerLimit(req,create)){fail(res,429,"limite");return null;}
  if(create)return {};
  const id=parseToken(req.body?.session);const s=id&&sessions.get(id);
  if(!s||s.expires<=now()){fail(res,401,"sessao");return null;}
  if(poll&&s.authUser){if((s.pollRequests??0)>=800){fail(res,429,"limite");return null;}s.pollRequests=(s.pollRequests??0)+1;}else{if(s.requests>=sessionRequestCap){fail(res,429,"limite_sessao");return null;}s.requests++;}
  return s;
 }
 const reserve=async()=>{
  try{const r=await supabase.rpc("nave_reserve_passenger_google_call",{p_cap:dailyCap}).abortSignal(AbortSignal.timeout(1500));return !r.error&&r.data===true;}
  catch{return false;}
 };
 const fieldState=()=>({googleToken:randomUUID(),sequence:-1,ids:new Set(),closed:false,verified:null,selecting:false,calls:0,details:0});
 const headers=mask=>({"X-Goog-Api-Key":env.NAVE_GOOGLE_PLACES_API_KEY,"X-Goog-FieldMask":mask});
 app.get?.("/passageiro/api/config",(_req,res)=>{
  res.set("Cache-Control","no-store, private");
  const mapsJsKey=/^AIza[0-9A-Za-z_-]{20,}$/.test(env.NAVE_GOOGLE_MAPS_JS_KEY||"")?env.NAVE_GOOGLE_MAPS_JS_KEY:"";
  return res.json({accountConfigured:account.configured,mapProvider:mapsJsKey?"google":"osm",mapsJsKey:mapsJsKey||undefined,...publicLaunchNotice(env)});
 });
 app.post("/passageiro/api/session",(req,res)=>{
  if(!enter(req,res,true))return;
  if(sessions.size>=maxSessions)return fail(res,429,"limite");
  const id=randomUUID(),expires=now()+20*60*1000;
  sessions.set(id,{id,expires,requests:0,fields:{pickup:fieldState(),destination:fieldState()},quotes:0,quoting:false});
  return res.json({session:token(id,expires),routesConfigured:!!routeClient,accountConfigured:account.configured});
 });
 app.post("/passageiro/api/autocomplete",async(req,res)=>{
  const s=enter(req,res);if(!s)return;
  const {field,input,sequence,reset}=req.body||{};
  if(!fields.has(field)||!validInput(input)||!Number.isInteger(sequence)||sequence<0||sequence>1000)return fail(res,400,"entrada");
  let f=s.fields[field];
  if(f.selecting)return fail(res,409,"aguarde");
  if(sequence<=f.sequence)return fail(res,409,"desatualizado");
  if(reset===true||f.closed){const prior=f;f=fieldState();f.calls=prior.calls;f.details=prior.details;s.fields[field]=f;}
  f.sequence=sequence;f.ids=new Set();f.verified=null;s.quote=null;
  if(f.calls>=fieldAutocompleteCap)return fail(res,429,"limite_campo");f.calls++;
  if(!await reserve())return fail(res,429,"limite");
  try{
   const response=await fetcher("https://places.googleapis.com/v1/places:autocomplete",{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(3500),
    headers:{...headers(fieldMask),"Content-Type":"application/json"},
    body:JSON.stringify({input:input.trim(),sessionToken:f.googleToken,languageCode:"pt-BR",regionCode:"br",includedRegionCodes:["br"],includeQueryPredictions:false,
      locationBias:{circle:{center:{latitude:-24.724,longitude:-53.742},radius:22000}}})
   });
   logger.info?.("NAVE passenger autocomplete status "+(response.ok?"ok":"unavailable"));
   if(!response.ok)return fail(res,response.status===429?429:503,"busca");
   const data=await response.json();
   if(s.fields[field]!==f||f.sequence!==sequence||f.closed)return fail(res,409,"desatualizado");
   const out=[];for(const item of (Array.isArray(data.suggestions)?data.suggestions:[]).slice(0,5)){
    const p=item?.placePrediction;
    const title=clean(p?.structuredFormat?.mainText?.text),subtitle=clean(p?.structuredFormat?.secondaryText?.text);
    if(!idPattern.test(p?.placeId||"")||!title||!subtitle||!/(?:toledo|ouro verde do oeste|novo sobradinho)/.test(fold(subtitle))||f.ids.has(p.placeId))continue;
    f.ids.add(p.placeId);out.push({id:p.placeId,title,subtitle});
   }
   return res.json({suggestions:out,sequence});
  }catch{logger.warn("NAVE passenger autocomplete unavailable");return fail(res,503,"busca");}
 });
 app.post("/passageiro/api/select",async(req,res)=>{
  const s=enter(req,res);if(!s)return;
  const {field,id,sequence}=req.body||{};
  if(!fields.has(field)||!idPattern.test(id||"")||!Number.isInteger(sequence))return fail(res,400,"entrada");
  const f=s.fields[field];
  if(f.closed||f.selecting||f.sequence!==sequence||!f.ids.has(id))return fail(res,409,"desatualizado");
  if(f.details>=fieldDetailsCap)return fail(res,429,"limite_campo");
  f.details++;f.selecting=true;f.closed=true;f.ids.clear();
  try{
   if(!await reserve())return fail(res,429,"limite");
   const url=new URL("https://places.googleapis.com/v1/places/"+encodeURIComponent(id));
   url.searchParams.set("sessionToken",f.googleToken);url.searchParams.set("languageCode","pt-BR");url.searchParams.set("regionCode","BR");
   const response=await fetcher(url.toString(),{method:"GET",redirect:"error",signal:AbortSignal.timeout(4000),
    headers:headers("id,formattedAddress,addressComponents,types,location")});
   if(!response.ok)return fail(res,response.status===429?429:503,"busca");
   const d=await response.json(),place=locality(d);
   if(s.fields[field]!==f||d.id!==id||!place)return fail(res,422,"fora_area");
   if(!place.precise)return res.json({requiresNumber:true,street:place.route,address:place.address,city:place.city,district:place.district});
   // Store only the selected ID, revision and expiration; provider content is
   // returned to the browser only and never logged, persisted, or cached.
   const revision=randomUUID();f.verified={id,revision,address:place.address,district:place.district||""};
   return res.json({address:place.address,city:place.city,district:place.district,id,revision});
  }catch{logger.warn("NAVE passenger details unavailable");return fail(res,503,"busca");}
  finally{f.selecting=false;}
 });
 app.post("/passageiro/api/quote",async(req,res)=>{
  const s=enter(req,res);if(!s)return;
  const {pickup,destination}=req.body||{};
  const a=s.fields.pickup.verified,b=s.fields.destination.verified;
  if(!a||!b||pickup!==a.revision||destination!==b.revision||a.id===b.id)return fail(res,422,"confirme");
  if(!routeClient)return fail(res,503,"rota");
  if(s.quoting||s.quotes>=4)return fail(res,429,"limite");
  s.quotes++;s.quoting=true;
  try{
   if(!await reserve())return fail(res,429,"limite");
   const route=await routeClient({placeId:a.id},{placeId:b.id});
   if(s.fields.pickup.verified!==a||s.fields.destination.verified!==b)return fail(res,409,"desatualizado");
   const cents=quoteCents(route);
   const quoteId=randomUUID(),until=Math.min(s.expires,now()+10*60000);
   s.quote={id:quoteId,until,cents,pickup:a.id,destination:b.id,pickupRevision:a.revision,destinationRevision:b.revision};
   return res.json({fareCents:cents,distanceMeters:route.distance,durationSeconds:route.duration,
      source:"Google Maps",rideRequestAvailable:false,quoteId,expiresAt:new Date(until).toISOString(),accountConfigured:account.configured});
  }catch{logger.warn("NAVE passenger route unavailable");return fail(res,503,"rota");}
  finally{s.quoting=false;}
 });
 const accountRoute=(action)=>async(req,res)=>{
  const s=enter(req,res,false,action==="status");if(!s)return;
  if(!account.configured)return fail(res,503,"indisponivel");
  try{
   const result=await account[action](s,action==="send"?req.body?.email:action==="verify"?req.body?.code:["requestRide","acknowledge","saveProfile"].includes(action)?req.body:req.body?.quoteId);
   if(result.error)return fail(res,result.error==="limite"?429:result.error==="autenticacao"?401:result.error==="nao_encontrado"?404:400,result.error);
   return res.json(result);
  }catch{logger.warn("NAVE passenger account unavailable");return fail(res,503,"indisponivel");}
 };
 app.post("/passageiro/api/account/send",accountRoute("send"));
 app.post("/passageiro/api/account/verify",accountRoute("verify"));
 app.post("/passageiro/api/account/bind",accountRoute("bind"));
 app.post("/passageiro/api/account/status",accountRoute("status"));
 app.post("/passageiro/api/account/profile",accountRoute("saveProfile"));
 app.post("/passageiro/api/account/request",accountRoute("requestRide"));
 app.post("/passageiro/api/account/card",accountRoute("card"));
 app.post("/passageiro/api/account/ack",accountRoute("acknowledge"));
 app.post("/passageiro/api/account/checkout",accountRoute("checkout"));
 app.post("/passageiro/api/account/recover",accountRoute("recover"));
 app.post("/passageiro/api/account/cancel",accountRoute("cancel"));
 app.post("/passageiro/api/account/receipt",accountRoute("receipt"));
 app.post("/passageiro/api/account/logout",accountRoute("logout"));
 return {configured:()=>configured&&Boolean(supabase),routesConfigured:()=>Boolean(routeClient),accountConfigured:()=>account.configured};
}
module.exports={passengerConfigured,mountPassengerPlaces,locality,validInput};
