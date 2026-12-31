"use strict";
const {createHmac,randomBytes,createHash}=require("node:crypto");
const {loadApprovedDriverPhoto}=require("./driver-card");
const {haversineMeters,estimateFromDistance,etaMinutes,progressPercent,ratingBadge,contactLinks,bannerFor,decodePolyline,createTrackRouter,lookupPlace}=require("./ride-track");
const {createPassengerProfile}=require("./passenger-profile");
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function createPassengerAccount({db,env=process.env,clientFactory,now=Date.now,mp,photoLoader=loadApprovedDriverPhoto}){
 const profile=createPassengerProfile({db,env,now});
 const key=env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY;
 const secret=env.NAVE_PASSENGER_SESSION_SECRET||env.META_APP_SECRET||"";
 let configured=false;
 try{const u=new URL(env.SUPABASE_URL);configured=env.NAVE_PASSENGER_ACCOUNT==="true"&&!!db&&!!key&&secret.length>=32&&u.protocol==="https:"&&u.host===env.NAVE_SUPABASE_AUTH_HOST&&typeof clientFactory==="function";}catch{}
 const timed=q=>q.abortSignal(AbortSignal.timeout(4000));
 const read=r=>{if(r.error)throw Error("db");return r.data;};
 const client=()=>clientFactory(env.SUPABASE_URL,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:(url,init={})=>fetch(url,{...init,signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000)})}});
 const digest=email=>createHmac("sha256",secret).update("nave-passenger-otp-v1|"+email).digest("hex");
 async function reserve(email,kind){return read(await timed(db.rpc("nave_reserve_passenger_otp",{p_bucket:digest(email),p_kind:kind})))===true;}
 async function send(s,email){
  if(typeof email!=="string"||email.length>254||!emailPattern.test(email))return {error:"email"};
  email=email.trim().toLowerCase();
  if(s.otpSending||s.otpVerifying||s.otpSends>=3||(s.otpSentAt&&now()-s.otpSentAt<60000))return {error:"limite"};
  s.otpSending=true;s.otpSends=(s.otpSends||0)+1;s.otpSentAt=now();
  try{
   if(!await reserve(email,"send"))return {error:"limite"};
   s.otpEmail=email;s.otpAttempts=0;s.authUser=null;
   const r=await client().auth.signInWithOtp({email,options:{shouldCreateUser:true}});
   if(r.error){s.otpEmail=null;return {error:"email_indisponivel"};}
   return {sent:true};
  }finally{s.otpSending=false;}
 }
 async function verify(s,code){
  if(!s.otpEmail||!s.otpSentAt||now()-s.otpSentAt>10*60000||typeof code!=="string"||!/^\d{6}$/.test(code)||s.otpVerifying||s.otpSending||s.otpAttempts>=5)return {error:"codigo"};
  s.otpVerifying=true;s.otpAttempts++;
  try{
   if(!await reserve(s.otpEmail,"verify"))return {error:"limite"};
   const r=await client().auth.verifyOtp({email:s.otpEmail,token:code,type:"email"});
   const u=r.data?.user;
   if(r.error||!uuid.test(u?.id||"")||u.is_anonymous||!u.email_confirmed_at||String(u.email).toLowerCase()!==s.otpEmail)return {error:"codigo"};
   // Supabase account is identity only; authorization for driver/Central
   // remains solely their existing separately managed membership tables.
   read(await timed(db.from("nave_passenger_web_accounts").upsert({auth_user_id:u.id},{onConflict:"auth_user_id",ignoreDuplicates:true})));
   s.authUser=u.id;s.authEmail=s.otpEmail;s.otpEmail=null;s.otpSentAt=null;
   return {authenticated:true};
  }finally{s.otpVerifying=false;}
 }
  // Cadastro de segurança fica independente da liberação de corrida e cobrança.
  const enrollmentReady=async()=>profile.configured()&&read(await timed(db.rpc("nave_passenger_profile_enrollment_ready")))===true;
  async function registration(user){
   const available=await enrollmentReady(),complete=available&&await profile.complete(user);
   return {profileRequired:!complete,profileAvailable:available,profileComplete:complete};
  }
  async function bind(s,quoteId){
  if(!s.authUser)return {error:"autenticacao"};
  const q=s.quote;
  if(!q||q.id!==quoteId||q.until<=now()||s.fields.pickup.verified?.revision!==q.pickupRevision||s.fields.destination.verified?.revision!==q.destinationRevision)return {error:"cotacao"};
  const result=read(await timed(db.rpc("nave_bind_passenger_web_quote",{p_id:q.id,p_user:s.authUser,p_pickup:q.pickup,p_destination:q.destination,p_cents:q.cents,p_until:new Date(q.until).toISOString()})));
  if(result!==true)return {error:"cotacao"};
  const ready=await webReady(),reg=await registration(s.authUser);
  return {quoteId:q.id,expiresAt:new Date(q.until).toISOString(),fareCents:q.cents,...reg,paymentAvailable:paymentReady(),rideRequestAvailable:ready&&reg.profileComplete};
 }
 async function status(s,quoteId){
  if(!s.authUser||!uuid.test(quoteId||""))return {error:"autenticacao"};
  const q=read(await timed(db.from("nave_passenger_web_quotes").select("id,fare_cents,expires_at,ride_id").eq("id",quoteId).eq("auth_user_id",s.authUser).maybeSingle()));
  if(!q)return {error:"nao_encontrado"};
  // No rides can be linked by the public endpoints. Future trusted transaction
  // must set ride_id atomically only after actual eligible-driver dispatch.
  if(!q.ride_id){const reg=await registration(s.authUser);return {status:Date.parse(q.expires_at)>now()?"quote_ready":"expired",fareCents:q.fare_cents,...reg,rideRequestAvailable:Date.parse(q.expires_at)>now()&&await webReady()&&reg.profileComplete};}
  const ride=read(await timed(db.from("nave_wa_ride_requests").select("id,status,quote_is_test_only,fare_quote_cents,requested_payment_method,accepted_driver_id,accepted_vehicle_id,pickup_google_confirmed_id,destination_google_confirmed_id").eq("id",q.ride_id).maybeSingle()));
  if(!ride||ride.quote_is_test_only!==false||Number(ride.fare_quote_cents)!==Number(q.fare_cents))return {error:"nao_encontrado"};
  const directPaid=read(await timed(db.rpc("nave_direct_payment_confirmed",{p_ride:ride.id})))===true;
  const method=ride.requested_payment_method;
  const base={status:ride.status,fareCents:q.fare_cents,paymentMethod:method,paymentConfirmed:directPaid,paymentAvailable:true,checkoutAvailable:false,directPay:true};
  if(["accepted","arriving","in_progress"].includes(ride.status))Object.assign(base,await tracking(s,ride,true));
  if(ride.status==="completed"){
   base.directPaymentConfirmed=directPaid;
   if(!directPaid&&method==="PIX_DRIVER"&&ride.accepted_driver_id){
    const profile=read(await timed(db.from("driver_profiles").select("pix_key").eq("user_id",ride.accepted_driver_id).maybeSingle()));
    const key=typeof profile?.pix_key==="string"?profile.pix_key.trim():"";
    if(key)base.driverPixKey=key;
   }
  }
  return base;
 }
 const trackRouter=createTrackRouter({env});
 const routeCache=new Map();
 async function tracking(s,ride,paid){
  const track={banner:bannerFor(ride.status,true,null),paymentNote:null,driver:null,pickup:null,destination:null,position:null,etaMinutes:null,distanceMeters:null,progress:0,route:[],contact:contactLinks(env.NAVE_PUBLIC_WHATSAPP_E164||"",String(ride.id).slice(0,8)),arrivalBlocked:false};
  try{
   let points=read(await timed(db.from("nave_ride_track_points").select("pickup_lat,pickup_lng,destination_lat,destination_lng,initial_distance_m").eq("ride_id",ride.id).maybeSingle()));
   if(!points?.pickup_lat){
    const pickup=await lookupPlace(ride.pickup_google_confirmed_id,{env});
    const destination=await lookupPlace(ride.destination_google_confirmed_id,{env});
    if(pickup||destination){
     points={pickup_lat:pickup?.lat??null,pickup_lng:pickup?.lng??null,destination_lat:destination?.lat??null,destination_lng:destination?.lng??null,initial_distance_m:points?.initial_distance_m??null};
     await timed(db.from("nave_ride_track_points").upsert({ride_id:ride.id,...points,updated_at:new Date().toISOString()},{onConflict:"ride_id"}));
    }
   }
   if(points?.pickup_lat!=null)track.pickup={lat:Number(points.pickup_lat),lng:Number(points.pickup_lng),label:"Ponto de embarque"};
   if(points?.destination_lat!=null)track.destination={lat:Number(points.destination_lat),lng:Number(points.destination_lng)};
   const live=read(await timed(db.from("nave_ride_live_position").select("lat,lng,sampled_at,accuracy_m").eq("ride_id",ride.id).eq("driver_id",ride.accepted_driver_id).maybeSingle()));
   if(live&&Date.parse(live.sampled_at)>now()-45000)track.position={lat:Number(live.lat),lng:Number(live.lng),sampledAt:live.sampled_at};
   const target=ride.status==="in_progress"?track.destination:track.pickup;
   if(track.position&&target){
    const cacheKey=ride.id+":"+ride.status;
    const cached=routeCache.get(cacheKey);
    let route=cached&&now()-cached.at<15000?cached.route:null;
    if(!route){
     try{route=trackRouter?await trackRouter(track.position,target):null;}catch{route=null;}
     if(!route)route=estimateFromDistance(haversineMeters(track.position,target));
     if(route)routeCache.set(cacheKey,{at:now(),route});
    }
    if(route){
     track.distanceMeters=route.distanceMeters;track.etaMinutes=etaMinutes(route.durationSeconds);track.route=route.polyline?decodePolyline(route.polyline):[track.position,target];
     let initial=points?.initial_distance_m;
     if(!initial&&route.distanceMeters>0){initial=route.distanceMeters;await timed(db.from("nave_ride_track_points").upsert({ride_id:ride.id,pickup_lat:points?.pickup_lat??null,pickup_lng:points?.pickup_lng??null,destination_lat:points?.destination_lat??null,destination_lng:points?.destination_lng??null,initial_distance_m:initial,updated_at:new Date().toISOString()},{onConflict:"ride_id"}));}
     track.progress=progressPercent(initial||route.distanceMeters,route.distanceMeters);
    }
   }
   track.banner=bannerFor(ride.status,paymentReady(),track.etaMinutes);
   track.driver=await driverCard(s,ride);
  }catch{track.driver=await driverCard(s,ride).catch(()=>null);}
  return {track};
 }
 async function driverCard(s,ride){
  if(!ride.accepted_driver_id||!ride.accepted_vehicle_id)return null;
  const [u,v,rating,photo,consent]=await Promise.all([
   timed(db.from("user_profiles").select("display_name").eq("user_id",ride.accepted_driver_id).maybeSingle()),
   timed(db.from("vehicles").select("make,model,plate").eq("id",ride.accepted_vehicle_id).eq("driver_id",ride.accepted_driver_id).eq("status","approved").maybeSingle()),
   timed(db.rpc("nave_driver_rating",{p_driver:ride.accepted_driver_id})),
   photoLoader(db,ride.accepted_driver_id),
   timed(db.from("nave_web_driver_photo_consent").select("driver_id").eq("driver_id",ride.accepted_driver_id).maybeSingle()),
  ]);
  const vehicle=read(v),name=read(u)?.display_name;
  if(!name||!vehicle?.plate)return null;
  const badge=ratingBadge(read(rating)?.[0]);
  const photoOk=read(consent)&&photo?.jpeg;
  return {name,make:vehicle.make,model:vehicle.model,plate:vehicle.plate,vehicle:[vehicle.make,vehicle.model].filter(Boolean).join(" "),rating:badge,photo:photoOk?"data:image/jpeg;base64,"+photo.jpeg.toString("base64"):null};
 }
  // Pedido e despacho não dependem do pagamento. A cobrança continua atrás de mp.readyForNew().
  const webReady=async()=>env.NAVE_PASSENGER_WEB_COMMERCIAL==="true"&&env.NAVE_COMMERCIAL_DISPATCH==="true"&&env.NAVE_COMMERCIAL_DRIVER_ACCEPTANCE==="true"&&read(await timed(db.rpc("nave_web_release_ready")))===true;
  const paymentReady=()=>mp?.readyForNew()===true;
 async function ownedRide(s,quoteId){
  if(!s.authUser||!uuid.test(quoteId||""))return null;
  const q=read(await timed(db.from("nave_passenger_web_quotes").select("ride_id,fare_cents").eq("id",quoteId).eq("auth_user_id",s.authUser).maybeSingle()));
  if(!q?.ride_id)return null;
  const r=read(await timed(db.from("nave_wa_ride_requests").select("id,status,accepted_driver_id,accepted_vehicle_id,fare_quote_cents,quote_is_test_only").eq("id",q.ride_id).eq("web_passenger_id",s.authUser).maybeSingle()));
  return r&&r.quote_is_test_only===false&&Number(r.fare_quote_cents)===Number(q.fare_cents)?r:null;
 }
 async function requestRide(s,body){
  if(!s.authUser||!uuid.test(body?.quoteId||"")||!["PIX_DRIVER","CASH"].includes(body?.method))return {error:"autenticacao"};
  if(!await webReady())return {error:"indisponivel"};
  if(!await enrollmentReady()||!await profile.complete(s.authUser))return {error:"perfil_obrigatorio"};
  const result=read(await timed(db.rpc("nave_request_web_ride",{p_user:s.authUser,p_quote:body.quoteId,p_method:body.method})))?.[0];
  if(result?.st==="profile_required")return {error:"perfil_obrigatorio"};
  if(["sent","already"].includes(result?.st)&&result.ride_id){
   const pickup=String(s.fields?.pickup?.verified?.address||"").trim().slice(0,200);
   const destination=String(s.fields?.destination?.verified?.address||"").trim().slice(0,200);
   if(pickup||destination){
    try{await timed(db.from("nave_wa_ride_requests").update({pickup_label:pickup||null,destination_label:destination||null}).eq("id",result.ride_id).eq("web_passenger_id",s.authUser));}catch{}
   }
  }
  return {status:result?.st??"unavailable"};
 }
 async function card(s,quoteId){
  const r=await ownedRide(s,quoteId);
  if(!r||r.status!=="accepted"||!await webReady())return {error:"indisponivel"};
  const photo=await photoLoader(db,r.accepted_driver_id);
  if(!photo||!Buffer.isBuffer(photo.jpeg))return {error:"identificacao"};
  const [u,v]=await Promise.all([timed(db.from("user_profiles").select("display_name").eq("user_id",r.accepted_driver_id).maybeSingle()),timed(db.from("vehicles").select("make,model,plate").eq("id",r.accepted_vehicle_id).eq("driver_id",r.accepted_driver_id).eq("status","approved").maybeSingle())]);
  const name=read(u)?.display_name,vehicle=read(v);
  if(!name||!vehicle?.make||!vehicle?.model||!vehicle?.plate)return {error:"identificacao"};
  const prior=read(await timed(db.from("nave_web_driver_identification").select("photo_id,acknowledged_at,driver_name,vehicle_make,vehicle_model,vehicle_plate").eq("ride_id",r.id).eq("auth_user_id",s.authUser).maybeSingle()));
  if(prior?.acknowledged_at&&prior.photo_id===photo.id&&prior.driver_name&&prior.vehicle_plate&&
     read(await timed(db.rpc("nave_identification_accepted",{p_ride:r.id})))===true){
    return {name:prior.driver_name,vehicle:[prior.vehicle_make,prior.vehicle_model].join(" "),plate:prior.vehicle_plate,photo:"data:image/jpeg;base64,"+photo.jpeg.toString("base64"),acknowledged:true};
  }
  const proof=randomBytes(32).toString("base64url"),hash=createHash("sha256").update(proof).digest("hex");
  if(read(await timed(db.rpc("nave_web_present_identification",{p_ride:r.id,p_user:s.authUser,p_photo:photo.id,p_hash:hash})))!==true)return {error:"identificacao"};
  const snapshot=read(await timed(db.from("nave_web_driver_identification").select("driver_name,vehicle_make,vehicle_model,vehicle_plate,proof_hash").eq("ride_id",r.id).eq("auth_user_id",s.authUser).maybeSingle()));
  if(!snapshot||snapshot.proof_hash!==hash||!snapshot.driver_name||!snapshot.vehicle_plate)return {error:"identificacao"};
  return {name:snapshot.driver_name,vehicle:[snapshot.vehicle_make,snapshot.vehicle_model].join(" "),plate:snapshot.vehicle_plate,photo:"data:image/jpeg;base64,"+photo.jpeg.toString("base64"),proof};
 }
 async function acknowledge(s,body){
  const r=await ownedRide(s,body?.quoteId);
  if(!r||r.status!=="accepted"||!await webReady()||!/^[-_A-Za-z0-9]{43}$/.test(body?.proof||""))return {error:"identificacao"};
  const hash=createHash("sha256").update(body.proof).digest("hex");
  return read(await timed(db.rpc("nave_web_ack_identification",{p_ride:r.id,p_user:s.authUser,p_hash:hash})))===true?{acknowledged:true}:{error:"identificacao"};
 }
 async function checkout(s,quoteId){
  const r=await ownedRide(s,quoteId);
  if(!r||!s.authEmail||r.status!=="accepted"||!paymentReady()||!await webReady())return {error:"indisponivel"};
  return mp.webCheckout(s.authUser,r.id,s.authEmail);
 }
  async function recover(s){
  if(!s.authUser)return {error:"autenticacao"};
  if(env.NAVE_PASSENGER_WEB_COMMERCIAL!=="true")return {found:false};
  const list=read(await timed(db.from("nave_passenger_web_quotes").select("id,ride_id,fare_cents,created_at").eq("auth_user_id",s.authUser).not("ride_id","is",null).order("created_at",{ascending:false}).limit(20)))??[];
  let latest=null;
  for(const q of list){
   const r=await ownedRide(s,q.id);if(!r)continue;
   const item={quoteId:q.id,status:r.status,fareCents:q.fare_cents};
   if(["dispatching","accepted","arriving","in_progress"].includes(r.status))return {found:true,...item};
   if(!latest&&r.status==="completed")latest=item;
  }
  return latest?{found:true,...latest}:{found:false};
 }
 async function cancel(s,quoteId){
  if(!s.authUser||!uuid.test(quoteId||""))return {error:"autenticacao"};
  const r=await ownedRide(s,quoteId);if(!r)return {error:"nao_encontrado"};
  const result=read(await timed(db.rpc("nave_cancel_web_ride",{p_user:s.authUser,p_quote:quoteId})));
  return {status:result};
 }
 async function receipt(s,quoteId){
  const r=await ownedRide(s,quoteId);if(!r||r.status!=="completed")return {error:"nao_encontrado"};
  const state=read(await timed(db.rpc("nave_generate_web_ride_receipt",{p_ride:r.id})));
  if(state!=="issued")return {status:state,paymentNote:"pago direto ao motorista"};
  const row=read(await timed(db.from("nave_web_ride_receipts").select("receipt_id,issued_at,payload").eq("ride_id",r.id).eq("auth_user_id",s.authUser).maybeSingle()));
  return row?{status:"issued",receipt:row}:{error:"nao_encontrado"};
 }
 async function saveProfile(s,body){
  if(!s.authUser||!uuid.test(body?.quoteId||""))return {error:"autenticacao"};
  const user=s.authUser;
  if(!await enrollmentReady())return {error:"indisponivel"};
  if(s.profileSaving||(s.profileAttempts||0)>=4)return {error:"limite"};
  const q=read(await timed(db.from("nave_passenger_web_quotes").select("id,expires_at,ride_id").eq("id",body.quoteId).eq("auth_user_id",user).maybeSingle()));
  if(s.authUser!==user||!q||q.ride_id||Date.parse(q.expires_at)<=now())return {error:"cotacao"};
  s.profileSaving=true;s.profileAttempts=(s.profileAttempts||0)+1;
  try{return await profile.save(user,body);}finally{s.profileSaving=false;}
 }
 if(env.NAVE_PASSENGER_PROFILE_RETENTION_ENABLED==="true"&&db){const run=()=>profile.purge().catch(()=>console.warn("NAVE passenger retention unavailable"));void run();const timer=setInterval(run,60*60*1000);timer.unref();}
 function logout(s){s.authUser=null;s.authEmail=null;s.otpEmail=null;s.otpSentAt=null;return {signedOut:true};}
 return {configured,send,verify,bind,status,webReady,requestRide,card,acknowledge,checkout,recover,cancel,receipt,logout,saveProfile};
}
module.exports={createPassengerAccount};
