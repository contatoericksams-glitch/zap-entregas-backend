"use strict";
const {createHash,randomBytes,scrypt,timingSafeEqual}=require("node:crypto");
const {promisify}=require("node:util");
const {createClient}=require("@supabase/supabase-js");
const derive=promisify(scrypt);
const origin="https://nave-whatsapp-backend.onrender.com";
const cookie="__Host-nave-driver-device";
const tag=/^[\w-]{43}$/;
const pinOK=pin=>typeof pin==="string"&&/^\d{4}$/.test(pin);
const digest=s=>createHash("sha256").update(s).digest("hex");
const fresh=()=>randomBytes(32).toString("base64url");

function mountDriverPin(app,db,enabled,env) {
  const active=()=>Boolean(enabled()&&/^[a-f0-9]{64}$/i.test(env.NAVE_PIN_PEPPER||"")&&env.NAVE_DRIVER_PIN==="true");
  const read=r=>{if(r.error)throw r.error;return r.data;};
  const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
  const slow=(pin,salt)=>derive(pin+env.NAVE_PIN_PEPPER,salt,32);
  function handler(fn){
    return async(req,res)=>{
      res.set("Cache-Control","no-store");
      if(!active())return res.sendStatus(404);
      if(req.get("origin")!==origin||!req.is("application/json"))return res.sendStatus(403);
      try{return await fn(req,res);}catch{console.warn("NAVE driver PIN operation unavailable");return res.sendStatus(503);}
    };
  }
  app.get("/api/motorista/pin/config",(_req,res)=>{
    res.set("Cache-Control","no-store");return res.json({enabled:active()});
  });
  app.post("/api/motorista/pin/ativar",handler(async(req,res)=>{
    const {invitation,pin}=req.body||{};
    if(typeof invitation!=="string"||!tag.test(invitation)||!pinOK(pin))return res.sendStatus(400);
    const invite=digest(invitation);
    const row=read(await timed(db.from("nave_device_invites").select("expires_at,used_at").eq("secret_hash",invite).maybeSingle()));
    if(!row||row.used_at||Date.parse(row.expires_at)<=Date.now())return res.sendStatus(410);
    const device=fresh(),salt=fresh();
    const pin_hash=(await slow(pin,salt)).toString("hex");
    const ok=read(await timed(db.rpc("nave_enroll_pin_device",{p_invite:invite,p_device:digest(device),p_salt:salt,p_pin:pin_hash})));
    if(!ok)return res.sendStatus(410);
    res.cookie(cookie,device,{secure:true,httpOnly:true,sameSite:"strict",path:"/",maxAge:90*24*60*60*1000});
    return res.json({activated:true});
  }));
  app.post("/api/motorista/pin/entrar",handler(async(req,res)=>{
    const pin=req.body?.pin;
    if(!pinOK(pin))return res.sendStatus(400);
    const device=(req.get("cookie")||"").split(/;\s*/).find(x=>x.startsWith(cookie+"="))?.slice(cookie.length+1);
    if(!tag.test(device||""))return res.sendStatus(401);
    const deviceHash=digest(device);
    const state=read(await timed(db.rpc("nave_take_pin_attempt",{p_device:deviceHash})));
    if(state?.status==="locked")return res.sendStatus(423);
    if(state?.status!=="check")return res.sendStatus(401);
    if(!timingSafeEqual(await slow(pin,state.salt),Buffer.from(state.pin_hash,"hex")))return res.sendStatus(401);
    const ok=read(await timed(db.rpc("nave_clear_pin_attempts",{p_device:deviceHash,p_version:state.version})));
    if(!ok)return res.sendStatus(423);

    const [auth,profile]=await Promise.all([
      db.auth.admin.getUserById(state.driver_id),
      timed(db.from("driver_profiles").select("status,ear_verified,background_check_verified").eq("user_id",state.driver_id).maybeSingle()),
    ]);
    const p=read(profile),u=read(auth)?.user;
    if(!u?.email||!u.email_confirmed_at||u.is_anonymous||!p||p.status==="suspended")return res.sendStatus(403);
    const mode=p.status==="approved"&&p.ear_verified&&p.background_check_verified?"driver":
      ["pending","under_review","rejected"].includes(p.status)?"documents":null;
    if(!mode)return res.sendStatus(403);
    const url=new URL(env.SUPABASE_URL),key=env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY;
    if(url.protocol!=="https:"||url.host!==env.NAVE_SUPABASE_AUTH_HOST||!key)return res.sendStatus(503);
    // Supabase issues a standard session to the verified owner; no link is emailed.
    const link=read(await db.auth.admin.generateLink({type:"magiclink",email:u.email}));
    if(link?.user?.id!==u.id||!link.properties?.hashed_token)return res.sendStatus(503);
    const client=createClient(url.origin,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
    const session=read(await client.auth.verifyOtp({token_hash:link.properties.hashed_token,type:"magiclink"}));
    if(!session?.session?.access_token||session.user?.id!==u.id)return res.sendStatus(503);
    return res.json({accessToken:session.session.access_token,mode});
  }));
}
module.exports={mountDriverPin};
