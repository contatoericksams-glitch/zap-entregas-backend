"use strict";
// No public link and no remote map: the only drawing uses the actual registered GPS points.
const latin = s => Buffer.from(String(s).replace(/[\u0000-\u001f\u007f]/g," ").replace(/[–—]/g,"-").replace(/[^\u0020-\u00ff]/g,"?"), "latin1");
const hex = s => "<"+latin(s).toString("hex")+">";
function wrap(s, max=78) {
  const words=String(s).split(/\s+/), lines=[]; let line="";
  for(const word of words) {
    if(line && (line+" "+word).length>max){lines.push(line);line="";}
    line+=(line?" ":"")+word;
  }
  if(line) lines.push(line);
  return lines;
}
// Keep the same continuity thresholds as nave_summarize_trip_gps. Break the line at
// missing timestamps or improbable movement; never join across an unobserved interval.
function gpsBreak(previous, current) {
  const dt=(Date.parse(current.at)-Date.parse(previous.at))/1000;
  if(!Number.isFinite(dt)||dt<=0||dt>45) return true;
  const rad=v=>v*Math.PI/180;
  const a=Math.sin(rad(Number(current.lat)-Number(previous.lat))/2)**2+
    Math.cos(rad(Number(previous.lat)))*Math.cos(rad(Number(current.lat)))*
    Math.sin(rad(Number(current.lng)-Number(previous.lng))/2)**2;
  return 2*6371000*Math.asin(Math.sqrt(Math.min(1,a)))>55*dt;
}
function buildReceiptPdf(receipt) {
  const d=receipt.payload;
  if (!d || d.payment?.status!=="confirmed" || !Array.isArray(d.gps_points) || d.gps_points.length<2) throw Error("Receipt incomplete");
  const points=d.gps_points.map(p=>[Number(p.lng),Number(p.lat)]);
  if(points.some(p=>!p.every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>90)) throw Error("GPS invalid");
  const breaks=d.gps_points.map((p,i)=>!i||gpsBreak(d.gps_points[i-1],p));
  const internalGaps=breaks.slice(1).filter(Boolean).length;
  const first=Date.parse(d.gps_points[0].at),last=Date.parse(d.gps_points.at(-1).at);
  const started=Date.parse(d.started_at),ended=Date.parse(d.ended_at);
  const incomplete=Boolean(d.gps_incomplete||internalGaps||
    ![first,last,started,ended].every(Number.isFinite)||first-started>30000||ended-last>45000||
    first<started||last>ended);
  let body=String(receipt.receipt_text);
  if(incomplete) body=body.replace("Distância registrada:", "Distância amostrada (parcial):");
  const lines=body.split("\n").flatMap(l=>wrap(l,77));
  if(lines.length>30) throw Error("Receipt text exceeds page capacity");
  let content="0.04 0.14 0.24 rg 0 735 595 107 re f\n";
  const write=(s,x,y,size=11,color="0.1 0.16 0.22")=>{content+=color+" rg BT /F1 "+size+" Tf "+x+" "+y+" Td "+hex(s)+" Tj ET\n";};
  write("NAVE",40,782,29,"1 1 1");write("RECIBO DIGITAL | PRIMEIRA CLASSE",40,756,13,"1 1 1");
  let y=710;
  for(const line of lines.slice(2)) {write(line,40,y,10);y-=17;}
  const titleY=y-14;
  write(incomplete?"GPS PARCIAL | REVISÃO NECESSÁRIA":"TRAJETO REGISTRADO POR GPS",40,titleY,12);
  const bottom=52, top=titleY-16, height=top-bottom, left=40, width=515;
  if(height<75) throw Error("Insufficient space");
  content+="0.93 0.96 0.98 rg "+left+" "+bottom+" "+width+" "+height+" re f\n";
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
  const cos=Math.cos((minY+maxY)/2*Math.PI/180);
  const spanX=Math.max((maxX-minX)*cos,0.00001),spanY=Math.max(maxY-minY,0.00001);
  const scale=Math.min((width-36)/spanX,(height-36)/spanY);
  const plot=([x,y])=>[(left+width/2+(x-(minX+maxX)/2)*cos*scale).toFixed(2),(bottom+height/2+(y-(minY+maxY)/2)*scale).toFixed(2)];
  const xy=points.map(plot);
  content+="0.03 0.4 0.75 RG 2 w "+xy.map((p,i)=>p.join(" ")+(breaks[i]?" m":" l")).join(" ")+" S\n";
  // A disconnected point should still be visible even when no adjacent segment is drawn.
  for(const [px,py] of xy) content+="0.03 0.4 0.75 rg "+(Number(px)-1)+" "+(Number(py)-1)+" 2 2 re f\n";
  const [a,b]=xy[0], [c,e]=xy.at(-1);
  content+="0.06 0.55 0.26 rg "+(Number(a)-4)+" "+(Number(b)-4)+" 8 8 re f\n";
  content+="0.83 0.19 0.19 rg "+(Number(c)-4)+" "+(Number(e)-4)+" 8 8 re f\n";
  write("Verde: primeiro ponto | Vermelho: último ponto | "+points.length+" amostras",40,37,9);
  write(incomplete?("GPS incompleto: "+internalGaps+" lacuna(s) interna(s); distância total não verificada."):"Apenas pontos registrados, sem mapa-base.",40,23,9);
  const stream=Buffer.from(content,"ascii");
  const objs=[
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Length "+stream.length+" >>\nstream\n"+content+"endstream"
  ];
  let pdf="%PDF-1.4\n", offset=[0];
  objs.forEach((o,i)=>{offset.push(Buffer.byteLength(pdf));pdf+=(i+1)+" 0 obj\n"+o+"\nendobj\n";});
  const start=Buffer.byteLength(pdf);
  pdf+="xref\n0 "+offset.length+"\n0000000000 65535 f \n"+offset.slice(1).map(x=>String(x).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offset.length+" /Root 1 0 R >>\nstartxref\n"+start+"\n%%EOF\n";
  return Buffer.from(pdf,"ascii");
}
module.exports={buildReceiptPdf};

async function sendReceiptPdf(config,to,receipt,fetchImpl=fetch) {
  if(!/^[1-9][0-9]{7,14}$/.test(to)) throw Error("Invalid receipt destination");
  let pdf;
  try { pdf=buildReceiptPdf(receipt); } catch(e) { e.deliveryState="failed"; throw e; }
  const base="https://graph.facebook.com/"+config.graphVersion+"/"+config.phoneNumberId;
  const headers={Authorization:"Bearer "+config.accessToken};
  const filename="NAVE-recibo-"+receipt.receipt_id+".pdf";
  const form=new FormData();
  form.set("messaging_product","whatsapp");
  form.set("type","application/pdf");
  form.set("file",new Blob([pdf],{type:"application/pdf"}),filename);
  let media;
  try {
    const upload=await fetchImpl(base+"/media",{method:"POST",headers,body:form,signal:AbortSignal.timeout(15000)});
    if(!upload.ok) throw Error("Receipt media upload rejected");
    media=(await upload.json()).id;
    if(typeof media!=="string" || !/^\d+$/.test(media)) throw Error("Receipt media upload unconfirmed");
  } catch(e) { e.deliveryState="failed"; throw e; } // no document message has been attempted
  const tracking=receipt.attempt_id;
  if(typeof tracking!=="string"||!UUID.test(tracking)) throw Object.assign(Error("Receipt attempt missing"),{deliveryState:"failed"});
  const send=await fetchImpl(base+"/messages",{method:"POST",headers:{...headers,"Content-Type":"application/json"},
    body:JSON.stringify({messaging_product:"whatsapp",recipient_type:"individual",to,type:"document",
      biz_opaque_callback_data:"nave-receipt:"+tracking,
      document:{id:media,filename,caption:"Aqui está o recibo da sua corrida NAVE. Obrigado por viajar com a gente!"}}),
    signal:AbortSignal.timeout(15000)});
  if(!send.ok) throw Object.assign(Error("Receipt message rejected"),{deliveryState:[400,401,403,404].includes(send.status)?"failed":"uncertain"});
  const id=(await send.json()).messages?.[0]?.id;
  if(typeof id!=="string" || !id || id.length>250) throw Error("Receipt acceptance unconfirmed");
  return id;
}
function checked(r) { if(r.error) throw Error("Receipt database operation failed"); return r.data; }
const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
async function updateReceiptState(db,attempt,message,state,recipient=null,webhook=false){
  return checked(await timed(db.rpc("nave_update_receipt_delivery",{
    p_attempt:attempt,p_message:message,p_state:state,p_recipient:recipient,p_webhook:webhook
  })));
}
async function deliverClaim(db,config,receipt,fetchImpl=fetch){
  let state="uncertain",messageId=null;
  try {
    if(!/^\+[1-9][0-9]{7,14}$/.test(receipt.phone_e164)) throw Object.assign(Error("Invalid recipient"),{deliveryState:"failed"});
    messageId=await sendReceiptPdf(config,receipt.phone_e164.slice(1),receipt,fetchImpl);
    state="accepted"; // An HTTP success is acceptance, not proof of delivery.
  } catch(e) {
    if(e?.deliveryState==="failed") state="failed";
    console.warn("NAVE receipt delivery requires review");
  }
  // A signed status may have arrived before the HTTP response; SQL never downgrades it.
  if(!await updateReceiptState(db,receipt.attempt_id,messageId,state)) {
    console.warn("NAVE receipt delivery state requires review");
  }
  return state;
}
async function requestReceipt(db,config,contactId,to,sendText,requestId) {
  const rows=checked(await timed(db.rpc("nave_claim_receipt_delivery_v2",{p_contact:contactId,p_request_id:requestId})));
  if(rows?.length){
    // Destination is derived from the authenticated inbound contact, not an arbitrary request.
    if(rows[0].phone_e164!=="+"+to) throw Error("Receipt contact mismatch");
    const result=await deliverClaim(db,config,rows[0]);
    if(result==="accepted")return;
    // If delivery did not even reach API acceptance, read the authoritative status
    // (a signed callback may have resolved the uncertainty in the meantime).
    const observed=checked(await timed(db.rpc("nave_receipt_delivery_for_passenger",{p_contact:contactId})))?.[0]?.state;
    if(observed==="failed")await sendText(to,"Não consegui enviar o recibo. Aguarde um minuto e envie RECIBO novamente.");
    else if(observed==="uncertain"||observed==="attempted")await sendText(to,"Ainda não temos confirmação do envio do recibo. A central vai precisar verificar.");
    return;
  }
  const statuses=checked(await timed(db.rpc("nave_receipt_delivery_for_passenger",{p_contact:contactId})));
  const state=statuses?.[0]?.state;
  let reply="O recibo da sua última corrida ainda não está disponível. Ele é emitido após a conclusão da viagem, confirmação do pagamento e registro do trajeto.";
  if(["attempted","pending"].includes(state)) reply="Seu recibo já está na fila de envio. Aguarde um instante.";
  if(state==="accepted"||state==="sent") reply="O recibo já foi encaminhado ao WhatsApp, mas a entrega ainda não foi confirmada.";
  if(state==="uncertain")reply="O envio anterior está em verificação pela central. Ainda não temos confirmação de entrega.";
  if(state==="delivered"||state==="read")reply="O recibo foi entregue há pouco. Se precisar de outra cópia, aguarde um minuto e envie RECIBO.";
  if(state==="failed")reply="Não foi possível enviar o recibo. Aguarde um minuto e envie RECIBO novamente.";
  if(state==="pending_gps")reply="Sua corrida terminou, mas o registro do trajeto GPS não ficou completo. O recibo precisa de revisão pela central; não vamos informar uma distância total que não foi registrada.";
  await sendText(to,reply);
}
async function processReceiptStatus(db,status){
  // Called solely after validation of the original Meta HMAC and business phone number.
  if(!status||!["sent","delivered","read","failed"].includes(status.status)||
    typeof status.id!=="string"||!status.id||status.id.length>250||
    typeof status.recipient_id!=="string"||! /^[1-9][0-9]{7,14}$/.test(status.recipient_id)) return;
  let attempt=null;
  if(typeof status.biz_opaque_callback_data==="string"&&status.biz_opaque_callback_data.startsWith("nave-receipt:")){
    attempt=status.biz_opaque_callback_data.slice(13);
    if(!UUID.test(attempt))return;
  }
  await updateReceiptState(db,attempt,status.id,status.status,"+"+status.recipient_id,true);
}
function startReceiptDelivery(db,config) {
  let working=false;
  async function tick(){
    if(working)return;working=true;
    try {
      const rows=checked(await timed(db.rpc("nave_claim_receipt_delivery_v2")));
      for(const receipt of rows||[]) await deliverClaim(db,config,receipt);
    }catch{console.warn("NAVE receipt delivery unavailable");}finally{working=false;}
  }
  const timer=setInterval(tick,15000);timer.unref();void tick();
}
module.exports={buildReceiptPdf,gpsBreak,sendReceiptPdf,deliverClaim,requestReceipt,processReceiptStatus,startReceiptDelivery};
