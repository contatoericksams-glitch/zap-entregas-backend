"use strict";

// This module never publishes a storage URL or sends a driver's source photograph.
// Only the latest approved profile photograph (not identification documents) can
// be downloaded, decoded and freshly encoded as a bounded JPEG.
const BUCKET="nave-driver-documents";
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_BYTES=5*1024*1024;
const IDENTIFICATION_INCOMPLETE="Não consegui enviar a identificação completa. Fale com a Central da NAVE. Não embarque sem conferir a foto e a placa.";
async function sendIdentificationWarning(to,sendText){
  await sendText(to,IDENTIFICATION_INCOMPLETE);
  return {outcome:"identification_incomplete"};
}
const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
const checked=r=>{if(r.error)throw Error("NAVE private profile unavailable");return r.data;};

async function encodeDriverPhoto(input,sharpImpl) {
  if(!Buffer.isBuffer(input)||input.length<8||input.length>MAX_BYTES)throw Error("Invalid profile photo");
  const jpg=input.subarray(0,3).equals(Buffer.from([255,216,255]));
  const png=input.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(!jpg&&!png)throw Error("Invalid profile photo format");
  const sharp=sharpImpl||require("sharp");
  const options={limitInputPixels:16000000,failOn:"warning",animated:false,sequentialRead:true};
  const probe=await sharp(input,options).metadata();
  if(!["jpeg","png"].includes(probe.format)||(!probe.width||!probe.height)||
    probe.width*probe.height>16000000||(probe.pages||1)!==1)throw Error("Invalid profile photo dimensions");
  // Auto-orient first; generate new pixel data and do not keep metadata (EXIF,
  // GPS, XMP, IPTC, embedded thumbnails). Never call keepMetadata/withMetadata.
  const clean=await sharp(input,options).autoOrient()
    .resize({width:800,height:800,fit:"inside",withoutEnlargement:true})
    .flatten({background:"#152233"}).jpeg({quality:82}).toBuffer();
  if(clean.length>MAX_BYTES)throw Error("Profile photo exceeds media limit");
  const result=await sharp(clean,options).metadata();
  if(result.format!=="jpeg"||result.width>800||result.height>800||result.exif||result.xmp||
      result.iptc||result.orientation||result.icc||result.comments?.length)
    throw Error("Profile photo sanitization not confirmed");
  return clean;
}

async function loadApprovedDriverPhoto(db,driverId,encoder=encodeDriverPhoto){
  if(typeof driverId!=="string"||!UUID.test(driverId))return null;
  try {
    // Sort before checking approval. An old approved photo must not replace a
    // newer pending/rejected photo. Do not select CNH, CRLV or other documents.
    const latest=checked(await timed(db.from("driver_documents")
      .select("id,review_status,private_storage_path").eq("driver_id",driverId)
      .eq("document_type","driver_photo").order("uploaded_at",{ascending:false})
      .order("id",{ascending:false}).limit(1).maybeSingle()));
    if(!latest||latest.review_status!=="approved"||!UUID.test(latest.id||""))return null;
    const prefix=driverId+"/driver_photo/";
    const path=latest.private_storage_path;
    if(typeof path!=="string"||!path.startsWith(prefix))return null;
    const filename=path.slice(prefix.length);
    // Exactly driver's own profile photo UUID; no path escaping or alternate type.
    const match=/^([a-f0-9-]{36})\.(jpg|png)$/i.exec(filename);
    if(!match||!UUID.test(match[1]))return null;
    const blob=checked(await db.storage.from(BUCKET).download(path,{}, {signal:AbortSignal.timeout(12000)}));
    const expected=match[2].toLowerCase()==="jpg"?"image/jpeg":"image/png";
    if(!blob||blob.type!==expected||blob.size<8||blob.size>MAX_BYTES)return null;
    const jpeg=await encoder(Buffer.from(await blob.arrayBuffer()));
    if(!Buffer.isBuffer(jpeg)||jpeg.length>MAX_BYTES)return null;
    return {id:latest.id,jpeg};
  } catch { console.warn("NAVE approved driver photo unavailable");return null; }
}

async function sendDriverCard(config,to,caption,photo,sendText,appendPayment,verifyPhoto,fetchImpl=fetch) {
  if(!/^[1-9][0-9]{7,14}$/.test(to)||typeof caption!=="string"||!caption)throw Error("Invalid notice recipient");
  // No usable/approved photo (or an oversized caption): never include identity
  // as if complete, and never issue a payment link in this fallback.
  if(!photo||!Buffer.isBuffer(photo.jpeg)||photo.jpeg.length>MAX_BYTES||caption.length>1024)
    return sendIdentificationWarning(to,sendText);
  const base="https://graph.facebook.com/"+config.graphVersion+"/"+config.phoneNumberId;
  const headers={Authorization:"Bearer "+config.accessToken};
  let mediaId;
  try {
    const form=new FormData();
    form.set("messaging_product","whatsapp");
    form.set("type","image/jpeg");
    form.set("file",new Blob([photo.jpeg],{type:"image/jpeg"}),"nave-motorista.jpg");
    const upload=await fetchImpl(base+"/media",{method:"POST",headers,body:form,signal:AbortSignal.timeout(15000)});
    if(!upload.ok)throw Error("Private card upload rejected");
    mediaId=(await upload.json()).id;
    if(typeof mediaId!=="string"||!/^\d{1,40}$/.test(mediaId))throw Error("Private card upload unconfirmed");
  }catch{
    // No /messages request happened yet. No payment link was prepared.
    return sendIdentificationWarning(to,sendText);
  }
  // The last approved photo/assignment may have changed during the upload.
  // If it cannot be confirmed again, never send its media ID or a payment link.
  try {if(!verifyPhoto||!await verifyPhoto())return sendIdentificationWarning(to,sendText);}
  catch{return sendIdentificationWarning(to,sendText);}
  // The verified re-encoded photo has been uploaded successfully. Only now
  // prepare the central payment link, solely for the image's caption.
  if(appendPayment){
    let payment="";
    try{ payment=String(await appendPayment()||"").trim(); }
    catch{ payment="Pagamento temporariamente indisponível. Aguarde a Central."; }
    if(payment && (caption+"\n\n"+payment).length<=1024)caption+="\n\n"+payment;
    else if(payment && (caption+"\n\nEnvie PAGAR para receber o link da NAVE.").length<=1024)
      caption+="\n\nEnvie PAGAR para receber o link da NAVE.";
  }
  try {if(!await verifyPhoto())return sendIdentificationWarning(to,sendText);}
  catch{return sendIdentificationWarning(to,sendText);}
  const response=await fetchImpl(base+"/messages",{method:"POST",headers:{...headers,"Content-Type":"application/json"},
    body:JSON.stringify({messaging_product:"whatsapp",recipient_type:"individual",to,type:"image",
      image:{id:mediaId,caption}}),signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error("NAVE driver card not accepted");
  // If the POST's response was ambiguous, do not send a duplicate text/card.
  const id=(await response.json()).messages?.[0]?.id;
  if(typeof id!=="string"||!id||id.length>250)throw Error("NAVE driver card acceptance unconfirmed");
  return {outcome:"accepted",messageId:id};
}
async function loadLatestDriverPhoto(db,driverId,encoder=encodeDriverPhoto){
  const approved=await loadApprovedDriverPhoto(db,driverId,encoder);
  if(approved)return approved;
  if(typeof driverId!=="string"||!UUID.test(driverId))return null;
  try{
    const latest=checked(await timed(db.from("driver_documents")
      .select("id,review_status,private_storage_path").eq("driver_id",driverId)
      .eq("document_type","driver_photo").order("uploaded_at",{ascending:false})
      .order("id",{ascending:false}).limit(1).maybeSingle()));
    if(!latest||!UUID.test(latest.id||""))return null;
    const prefix=driverId+"/driver_photo/";
    const path=latest.private_storage_path;
    if(typeof path!=="string"||!path.startsWith(prefix))return null;
    const filename=path.slice(prefix.length);
    const match=/^([a-f0-9-]{36})\.(jpg|png)$/i.exec(filename);
    if(!match||!UUID.test(match[1]))return null;
    const blob=checked(await db.storage.from(BUCKET).download(path,{}, {signal:AbortSignal.timeout(12000)}));
    const expected=match[2].toLowerCase()==="jpg"?"image/jpeg":"image/png";
    if(!blob||blob.type!==expected||blob.size<8||blob.size>MAX_BYTES)return null;
    const jpeg=await encoder(Buffer.from(await blob.arrayBuffer()));
    if(!Buffer.isBuffer(jpeg)||jpeg.length>MAX_BYTES)return null;
    return {id:latest.id,jpeg};
  }catch{return null;}
}
module.exports={encodeDriverPhoto,loadApprovedDriverPhoto,loadLatestDriverPhoto,sendDriverCard,sendIdentificationWarning};
