"use strict";

const {createHash,randomBytes} = require("node:crypto");
const ORIGIN = "https://nave-whatsapp-backend.onrender.com";
const DESTINATION = ORIGIN+"/motorista/";
const COOKIE = "__Host-nave-recovery";
const cookieOptions = {secure:true,httpOnly:true,sameSite:"lax",path:"/"};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function mountDriverRecovery(app, enabled, env) {
  const recent = new Map();
  const windowMs = 60000;
  let globalWindow = 0, globalCount = 0;
  function settings() {
    const key = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
    if (!key || !env.SUPABASE_URL || !env.NAVE_SUPABASE_AUTH_HOST) return null;
    const host = new URL(env.SUPABASE_URL);
    if (host.protocol !== "https:" || host.host !== env.NAVE_SUPABASE_AUTH_HOST ||
        host.username || host.password) return null;
    return {origin:host.origin,key};
  }
  function route(handler) {
    return async (req,res) => {
      res.set("Cache-Control","no-store");
      if (!enabled()) return res.sendStatus(404);
      if (req.get("origin") !== ORIGIN || !req.is("application/json")) return res.sendStatus(403);
      try {
        const config = settings();
        if (!config) return res.sendStatus(503);
        return await handler(req,res,config);
      } catch {
        console.warn("NAVE driver recovery temporarily unavailable");
        return res.sendStatus(503);
      }
    };
  }
  async function call(config,path,method,payload,token) {
    return fetch(config.origin+"/auth/v1/"+path,{
      method, headers:{"Content-Type":"application/json",apikey:config.key,
        ...(token?{Authorization:"Bearer "+token}:{})},
      body:JSON.stringify(payload),redirect:"error",signal:AbortSignal.timeout(8000),
    });
  }
  app.post("/api/motorista/senha/recuperar",route(async (req,res,cfg) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.sendStatus(400);
    const id = createHash("sha256").update(email).digest("base64url"), now = Date.now();
    if(now-globalWindow>=windowMs){globalWindow=now;globalCount=0;recent.clear();}
    if(globalCount>=15 || now-(recent.get(id)||0)<windowMs) return res.status(202).json({accepted:true});
    globalCount++; recent.set(id,now);
    const verifier = randomBytes(32).toString("base64url");
    const code_challenge = createHash("sha256").update(verifier).digest("base64url");
    const auth = await call(cfg,"recover?redirect_to="+encodeURIComponent(DESTINATION),"POST",{
      email,code_challenge,code_challenge_method:"s256",
    });
    if (!auth.ok) console.warn("NAVE recovery provider returned status",auth.status);
    // Same response regardless of account existence. Retain the verifier from the latest successful request.
    if (auth.ok) res.cookie(COOKIE,verifier,{...cookieOptions,maxAge:20*60*1000});
    return res.status(202).json({accepted:true});
  }));
  app.post("/api/motorista/senha/redefinir",route(async (req,res,cfg) => {
    const {code,password} = req.body || {};
    if(typeof code!=="string" || !uuid.test(code) || typeof password!=="string" ||
       password.length<8 || Buffer.byteLength(password,"utf8")>72) return res.sendStatus(400);
    const verifier = (req.get("cookie")||"").split(/;\s*/).find(pair=>pair.startsWith(COOKIE+"="))?.slice(COOKIE.length+1);
    if (!/^[A-Za-z0-9_-]{43}$/.test(verifier||"")) return res.sendStatus(401);
    const auth = await call(cfg,"token?grant_type=pkce","POST",{auth_code:code,code_verifier:verifier});
    if (!auth.ok) {
      if(auth.status<500) res.clearCookie(COOKIE,cookieOptions);
      return res.sendStatus(auth.status>=500?503:401);
    }
    res.clearCookie(COOKIE,cookieOptions);
    const session = await auth.json();
    if (typeof session?.access_token!=="string" || !session.user?.id || session.user.is_anonymous) return res.sendStatus(401);
    const updated = await call(cfg,"user","PUT",{password},session.access_token);
    if (!updated.ok) return res.sendStatus(updated.status>=500?503:422);
    await call(cfg,"logout?scope=local","POST",{},session.access_token).catch(()=>{});
    return res.json({updated:true});
  }));
}
module.exports = {mountDriverRecovery};
