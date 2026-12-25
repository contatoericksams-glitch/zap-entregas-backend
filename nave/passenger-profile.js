"use strict";
const {createCipheriv,randomBytes,randomUUID}=require("node:crypto");
const sharp=require("sharp");
const BUCKET="nave-passenger-private";
const VERSION="passenger-safety-v1";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function cpfValid(v){
 if(typeof v!=="string"||!/^\d{11}$/.test(v)||/^(\d)\1{10}$/.test(v))return false;
 for(let n=9;n<=10;n++){let sum=0;for(let i=0;i<n;i++)sum+=Number(v[i])*(n+1-i);if(Number(v[n])!==((sum*10)%11)%10)return false;}return true;
}
function createPassengerProfile({db,env=process.env,now=Date.now,imageProcessor=sharp}){
 const enabled=()=>env.NAVE_PASSENGER_PROFILE_REQUIRED==="true";
 const configured=()=>enabled()&&!!db&&/^[a-f0-9]{64}$/i.test(env.NAVE_PASSENGER_PROFILE_KEY||"");
 const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
 const read=r=>{if(r.error)throw Error("profile storage");return r.data;};
 const key=()=>Buffer.from(env.NAVE_PASSENGER_PROFILE_KEY,"hex");
 function encrypt(user,label,body){
  const nonce=randomBytes(12),c=createCipheriv("aes-256-gcm",key(),nonce);
  c.setAAD(Buffer.from("nave-passenger-v1|"+user+"|"+label));const out=Buffer.concat([c.update(body),c.final()]);
  return Buffer.concat([nonce,c.getAuthTag(),out]);
 }
 async function existing(user){
  return read(await timed(db.from("nave_passenger_private_profiles").select("auth_user_id,expires_at,purge_started_at").eq("auth_user_id",user).maybeSingle()));
 }
 async function complete(user){if(!uuid.test(user||""))return false;const r=await existing(user);return Boolean(r&&!r.purge_started_at&&Date.parse(r.expires_at)>now());}
 function clean(v,min,max){if(typeof v!=="string")return null;const s=v.trim().replace(/ +/g," ");return s.length>=min&&s.length<=max&&!/[\x00-\x1f\x7f]/.test(s)?s:null;}
 async function save(user,data){
  if(!configured()||!uuid.test(user||""))return {error:"indisponivel"};
  if(await complete(user))return {profileComplete:true};
  // Existing expired data is removed only under the configured retention policy.
  if(await existing(user))return {error:"perfil_expirado"};
  const name=clean(data?.name,5,120),address=clean(data?.address,8,350),cpf=typeof data?.cpf==="string"&&/^[0-9. -]{11,18}$/.test(data.cpf)?data.cpf.replace(/\D/g,""):"";
  if(!name||name.split(/\s+/).length<2||!address||!cpfValid(cpf)||data?.noticeVersion!==VERSION||data?.acknowledged!==true)return {error:"perfil_dados"};
  const selfie=data?.selfie;
  if(typeof selfie!=="string"||selfie.length>110000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(selfie))return {error:"perfil_foto"};
  const bytes=Buffer.from(selfie.slice(23),"base64");if(bytes.length<16||bytes.length>82500||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255)return {error:"perfil_foto"};
  let jpeg;
  try{
    const img=imageProcessor(bytes,{limitInputPixels:16000000,failOn:"error",animated:false});const meta=await img.metadata();
    if(meta.format!=="jpeg"||!meta.width||!meta.height||meta.width<160||meta.height<160||meta.pages>1)return {error:"perfil_foto"};
    jpeg=await img.rotate().resize({width:640,height:640,fit:"inside",withoutEnlargement:true}).jpeg({quality:75}).toBuffer();
  }catch{return {error:"perfil_foto"}}
  if(jpeg.length>200000)return {error:"perfil_foto"};
  const path=user+"/"+randomUUID()+".enc", fields=encrypt(user,"fields",Buffer.from(JSON.stringify({name,address,cpf}))).toString("base64"),blob=encrypt(user,"selfie",jpeg);
  const bucket=db.storage.from(BUCKET);
  read(await bucket.upload(path,blob,{contentType:"application/octet-stream",upsert:false}));
  // Do not replace existing private data or blindly delete an object when a
  // response may have been lost. Orphans are handled by an operator inventory.
  const saved=await timed(db.from("nave_passenger_private_profiles").insert({auth_user_id:user,encrypted_fields:fields,selfie_path:path,notice_version:VERSION}));
  if(saved.error){
   if(saved.error.code==="23505"){await bucket.remove([path]);return await complete(user)?{profileComplete:true}:{error:"perfil_expirado"};}
   throw Error("profile storage");
  }
  return {profileComplete:true};
 }
 async function purge(){
  if(env.NAVE_PASSENGER_PROFILE_RETENTION_ENABLED!=="true"||!db)return;
  const rows=read(await timed(db.rpc("nave_take_expired_passenger_profiles")))||[];
  for(const r of rows){if(!uuid.test(r.owner_id||"")||typeof r.object_path!=="string"||!r.object_path.startsWith(r.owner_id+"/"))continue;
   const removed=await db.storage.from(BUCKET).remove([r.object_path]);if(removed.error)continue;
   read(await timed(db.from("nave_passenger_private_profiles").delete().eq("auth_user_id",r.owner_id).eq("selfie_path",r.object_path).not("purge_started_at","is",null)));
  }
 }
 return {enabled,configured,complete,save,purge};
}
module.exports={createPassengerProfile,cpfValid};
