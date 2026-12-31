"use strict";

const {randomUUID} = require("node:crypto");
const express = require("express");
const {createClient} = require("@supabase/supabase-js");
const ORIGIN = "https://nave-whatsapp-backend.onrender.com";
const BUCKET = "nave-driver-documents";
const TYPES = ["driver_photo","cnh_ear","vehicle_registration","background_state","background_federal","inss_contribution","residence_proof","passenger_accident_insurance","municipal_driver_registration"];
const FORMATS = {"image/jpeg":"jpg","image/png":"png","application/pdf":"pdf"};
const canSubmit = (status) => ["pending","under_review","rejected"].includes(status);
function recognized(buffer, mime) {
  if (!Buffer.isBuffer(buffer)) return false;
  if (mime==="application/pdf") return buffer.subarray(0,5).equals(Buffer.from("%PDF-"));
  if (mime==="image/png") return buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (mime==="image/jpeg") return buffer.subarray(0,3).equals(Buffer.from([255,216,255]));
  return false;
}
function mountDriverDocuments(app, db, enabled, env) {
  const timed = query => query.abortSignal(AbortSignal.timeout(8000));
  const read = response => {if(response.error)throw response.error;return response.data;};
  async function authorize(req,res,next) {
    res.set("Cache-Control","no-store");
    if(!enabled() || !db) return res.sendStatus(404);
    const token = /^Bearer ([^\s]{1,4096})$/i.exec(req.get("authorization")||"")?.[1];
    if(!token) return res.sendStatus(401);
    try {
      const auth = await db.auth.getUser(token);
      if(auth.error || !auth.data?.user?.email_confirmed_at || !auth.data.user.id || auth.data.user.is_anonymous)
        return res.sendStatus(auth.error?.status>=500?503:401);
      const id = auth.data.user.id;
      const profile = read(await timed(db.from("driver_profiles").select("status")
        .eq("user_id",id).maybeSingle()));
      if(!profile || (!canSubmit(profile.status) && profile.status!=="approved")) return res.sendStatus(403);
      const endpoint = new URL(env.SUPABASE_URL);
      const key = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
      if(!key || endpoint.protocol!=="https:" || endpoint.host!==env.NAVE_SUPABASE_AUTH_HOST)
        return res.sendStatus(503);
      const client = createClient(endpoint.origin,key,{
        auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
        global:{headers:{Authorization:"Bearer "+token},fetch:(input,init={})=>fetch(input,{
          ...init,signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000),
        })},
      });
      req.naveDocs = {id,profile,client};
      return next();
    } catch {
      console.warn("NAVE driver documents authorization unavailable");
      return res.sendStatus(503);
    }
  }
  app.get("/api/motorista/documentos",authorize,async (req,res) => {
    try {
      const {id,profile,client} = req.naveDocs;
      const docs=read(await timed(client.from("driver_documents").select("document_type,review_status")
        .eq("driver_id",id).in("document_type",TYPES).order("uploaded_at",{ascending:false}).limit(120)));
      const latest={};
      for(const row of docs) if(!Object.hasOwn(latest,row.document_type))latest[row.document_type]=row.review_status;
      let exceptionUntil=null;
      try{
        const row=read(await timed(db.from("nave_driver_document_exceptions").select("expires_at").eq("driver_id",id).is("revoked_at",null).maybeSingle()));
        if(row&&Date.parse(row.expires_at)>Date.now())exceptionUntil=row.expires_at;
      }catch{}
      return res.json({status:profile.status,documents:latest,canSubmit:canSubmit(profile.status),exceptionUntil});
    } catch {
      console.warn("NAVE driver document list unavailable");
      return res.sendStatus(503);
    }
  });
  app.post("/api/motorista/documentos/:type",(req,res,next)=>{
    res.set("Cache-Control","no-store");
    if(req.get("origin")!==ORIGIN) return res.sendStatus(403);
    return next();
  },authorize,(req,res,next)=>{
    const mime=(req.get("content-type")||"").toLowerCase();
    if(!TYPES.includes(req.params.type) || !Object.hasOwn(FORMATS,mime) || (req.params.type==="driver_photo" && mime==="application/pdf"))return res.sendStatus(415);
    if(!canSubmit(req.naveDocs.profile.status)) return res.sendStatus(403);
    const enc=req.get("content-encoding");
    if(enc && enc.toLowerCase()!=="identity")return res.sendStatus(415);
    return next();
  },express.raw({type:()=>true,limit:"5mb",inflate:false}),async (req,res)=>{
    const mime=req.get("content-type").toLowerCase();
    if(!recognized(req.body,mime))return res.sendStatus(415);
    const {id,client}=req.naveDocs;
    const type=req.params.type;
    try {
      const prior=read(await timed(client.from("driver_documents").select("review_status")
        .eq("driver_id",id).eq("document_type",type).order("uploaded_at",{ascending:false}).limit(1)));
      if(["pending","approved"].includes(prior[0]?.review_status)) return res.sendStatus(409);
      const object=id+"/"+type+"/"+randomUUID()+"."+FORMATS[mime];
      read(await client.storage.from(BUCKET).upload(object,req.body,{contentType:mime,upsert:false}));
      const saved=await timed(client.rpc("nave_submit_document",{p_document_type:type,p_storage_path:object}));
      if(saved.error?.code==="23505") return res.sendStatus(409);
      if(saved.error || !saved.data) {
        console.warn("NAVE private document submission not confirmed");
        return res.sendStatus(503);
      }
      return res.status(201).json({received:true});
    } catch {
      console.warn("NAVE private document upload unavailable");
      return res.sendStatus(503);
    }
  },(error,_req,res,_next)=>{
    return res.sendStatus(error.status===413?413:400);
  });
}
module.exports={mountDriverDocuments,canSubmit};
