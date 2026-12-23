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
function buildReceiptPdf(receipt) {
  const d=receipt.payload;
  if (!d || d.payment?.status!=="confirmed" || !Array.isArray(d.gps_points) || d.gps_points.length<2) throw Error("Receipt incomplete");
  const points=d.gps_points.map(p=>[Number(p.lng),Number(p.lat)]);
  if(points.some(p=>!p.every(Number.isFinite))) throw Error("GPS invalid");
  const lines=String(receipt.receipt_text).split("\n").flatMap(l=>wrap(l,77));
  if(lines.length>30) throw Error("Receipt text exceeds page capacity");
  let content="0.04 0.14 0.24 rg 0 735 595 107 re f\n";
  const write=(s,x,y,size=11,color="0.1 0.16 0.22")=>{content+=color+" rg BT /F1 "+size+" Tf "+x+" "+y+" Td "+hex(s)+" Tj ET\n";};
  write("NAVE",40,782,29,"1 1 1");write("RECIBO DIGITAL | PRIMEIRA CLASSE",40,756,13,"1 1 1");
  let y=710;
  for(const line of lines.slice(2)) {write(line,40,y,10);y-=17;}
  const titleY=y-14;
  write("TRAJETO REGISTRADO POR GPS",40,titleY,12);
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
  content+="0.03 0.4 0.75 RG 2 w "+xy.map((p,i)=>p.join(" ")+(i?" l":" m")).join(" ")+" S\n";
  const [a,b]=xy[0], [c,e]=xy.at(-1);
  content+="0.06 0.55 0.26 rg "+(Number(a)-4)+" "+(Number(b)-4)+" 8 8 re f\n";
  content+="0.83 0.19 0.19 rg "+(Number(c)-4)+" "+(Number(e)-4)+" 8 8 re f\n";
  write("Verde: início  |  Vermelho: fim  |  Desenho dos pontos GPS, sem mapa-base.",40,29,9);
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
  const pdf=buildReceiptPdf(receipt);
  const base="https://graph.facebook.com/"+config.graphVersion+"/"+config.phoneNumberId;
  const headers={Authorization:"Bearer "+config.accessToken};
  const filename="NAVE-recibo-"+receipt.receipt_id+".pdf";
  const form=new FormData();
  form.set("messaging_product","whatsapp");
  form.set("type","application/pdf");
  form.set("file",new Blob([pdf],{type:"application/pdf"}),filename);
  const upload=await fetchImpl(base+"/media",{method:"POST",headers,body:form,signal:AbortSignal.timeout(15000)});
  if(!upload.ok) throw Error("Receipt media upload rejected");
  const media=(await upload.json()).id;
  if(typeof media!=="string" || !/^\d+$/.test(media)) throw Error("Receipt media upload unconfirmed");
  const send=await fetchImpl(base+"/messages",{method:"POST",headers:{...headers,"Content-Type":"application/json"},
    body:JSON.stringify({messaging_product:"whatsapp",recipient_type:"individual",to,type:"document",
      document:{id:media,filename,caption:"Aqui está o recibo da sua corrida NAVE. Obrigado por viajar com a gente!"}}),
    signal:AbortSignal.timeout(15000)});
  if(!send.ok) throw Error("Receipt message rejected");
  const id=(await send.json()).messages?.[0]?.id;
  if(typeof id!=="string" || !id) throw Error("Receipt delivery unconfirmed");
  return id;
}
function checked(r) { if(r.error) throw Error("Receipt database operation failed"); return r.data; }
const timed=q=>q.abortSignal(AbortSignal.timeout(8000));
async function requestReceipt(db,config,contactId,to,sendText) {
  const rows=checked(await timed(db.rpc("nave_receipt_for_passenger",{p_contact:contactId})));
  if(!rows?.length) {await sendText(to,"O recibo da sua última corrida ainda não está disponível. Ele é emitido após a conclusão da viagem e a confirmação do Pix pela central.");return;}
  const receipt=rows[0];
  await sendReceiptPdf(config,to,receipt);
}
function startReceiptDelivery(db,config) {
  let working=false;
  async function tick(){
    if(working)return;working=true;
    try {
      const rows=checked(await timed(db.rpc("nave_claim_receipt_delivery")));
      for(const receipt of rows||[]){
        let state="uncertain",messageId=null;
        try {
          const phone=receipt.phone_e164;
          if(!/^\+[1-9][0-9]{7,14}$/.test(phone)) throw Error("Invalid recipient");
          messageId=await sendReceiptPdf(config,phone.slice(1),receipt);
          state="accepted";
        }catch{console.warn("NAVE receipt delivery requires review");}
        checked(await timed(db.from("nave_ride_receipts").update({delivery_state:state,meta_message_id:messageId})
          .eq("ride_id",receipt.ride_id).eq("delivery_state","attempted")));
      }
    }catch{console.warn("NAVE receipt delivery unavailable");}finally{working=false;}
  }
  const timer=setInterval(tick,15000);timer.unref();void tick();
}
module.exports={buildReceiptPdf,sendReceiptPdf,requestReceipt,startReceiptDelivery};
