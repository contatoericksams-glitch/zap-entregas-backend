"use strict";
const {createDecipheriv}=require("node:crypto");
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUCKET="nave-passenger-private";
function createPassengerIncident(db,env=process.env){
 const ready=()=>env.NAVE_PASSENGER_INCIDENT_ACCESS==="true"&&!!db&&/^[a-f0-9]{64}$/i.test(env.NAVE_PASSENGER_PROFILE_KEY||"");
 const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
 const read=r=>{if(r.error)throw Error("incident access");return r.data;};
 function decrypt(user,label,bytes){
   if(!Buffer.isBuffer(bytes)||bytes.length<29||bytes.length>262144)throw Error("incident access");
   const decipher=createDecipheriv("aes-256-gcm",Buffer.from(env.NAVE_PASSENGER_PROFILE_KEY,"hex"),bytes.subarray(0,12));
   decipher.setAAD(Buffer.from("nave-passenger-v1|"+user+"|"+label));decipher.setAuthTag(bytes.subarray(12,28));
   return Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]);
 }
 async function disclose({client,actor,rideId,protocol,category,scope}){
   if(!ready()||!UUID.test(actor||"")||!UUID.test(rideId||"")||typeof protocol!=="string"||! /^[A-Za-z0-9_-]{4,48}$/.test(protocol)||
   !["driver_safety","incident_support","legal_request"].includes(category)||!["identity","residence","photo"].includes(scope))return {error:"entrada"};
   // The authenticated RPC validates AAL2 password+TOTP, live session, exact
   // ride and independent operator. Record attempt BEFORE reading any data.
   if(read(await timed(client.rpc("nave_record_passenger_incident_access",{p_ride:rideId,p_case:protocol,p_reason:category,p_scope:scope})))!==true)return {error:"negado"};
   const ride=read(await timed(db.from("nave_wa_ride_requests").select("web_passenger_id,accepted_driver_id,status,quote_is_test_only").eq("id",rideId).maybeSingle()));
   const user=ride?.web_passenger_id;
   if(!UUID.test(user||"")||ride.quote_is_test_only!==false||!ride.accepted_driver_id||ride.accepted_driver_id===actor||user===actor||!["accepted","arriving","in_progress","completed","cancelled"].includes(ride.status))return {error:"negado"};
   const p=read(await timed(db.from("nave_passenger_private_profiles").select(scope==="photo"?"selfie_path,expires_at,retention_hold_until,purge_started_at":"encrypted_fields,expires_at,retention_hold_until,purge_started_at").eq("auth_user_id",user).maybeSingle()));
   if(!p||p.purge_started_at||!(Date.parse(p.expires_at)>Date.now()||Date.parse(p.retention_hold_until)>Date.now()))return {error:"indisponivel"};
   if(scope==="photo"){
     const expected=new RegExp("^"+user+"/[0-9a-f-]{36}\\.enc$","i");if(!expected.test(p.selfie_path||""))return {error:"indisponivel"};
     const blob=read(await db.storage.from(BUCKET).download(p.selfie_path));if(!blob||blob.size>262144)return {error:"indisponivel"};
     const jpeg=decrypt(user,"selfie",Buffer.from(await blob.arrayBuffer()));if(jpeg[0]!==255||jpeg[1]!==216||jpeg[2]!==255||jpeg.length>200000)return {error:"indisponivel"};
     return {scope,photo:"data:image/jpeg;base64,"+jpeg.toString("base64")};
   }
   const fields=JSON.parse(decrypt(user,"fields",Buffer.from(p.encrypted_fields,"base64")).toString("utf8"));
   if(scope==="identity")return {scope,name:fields.name,cpf:fields.cpf};
   return {scope,address:fields.address};
 }
 return {ready,disclose};
}
module.exports={createPassengerIncident};
