"use strict";
const { createHash }=require("node:crypto");
const normalize=s=>String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();
function namedArea(s) {
 const n=normalize(s);
 if (/\bnovo sobradinho\b/.test(n)) return "novo sobradinho";
 if (/\bouro verde do oeste\b/.test(n)) return "ouro verde do oeste";
 if (/\btoledo\b/.test(n)) return "toledo";
 return null;
}
function createPrivateLookup({baseUrl, getJson, insideTestArea}) {
 if(!baseUrl) return null;
 const base=new URL(baseUrl);
 if(base.protocol!=="https:"||base.username||base.password||base.search||base.hash||['nominatim.openstreetmap.org','photon.komoot.io'].includes(base.hostname)) throw Error("Invalid private NAVE geocoder URL");
 return async input=>{
  const area=namedArea(input), key=normalize(input);
  if(!area)return null;
  const n=new URL(base);
  n.searchParams.set("q",input+", Paraná, Brasil");n.searchParams.set("format","jsonv2");n.searchParams.set("addressdetails","1");n.searchParams.set("limit","6");n.searchParams.set("countrycodes","br");
  const data=await getJson(n.toString(),{"User-Agent":"NAVE-WhatsApp-Pilot"},5000);
  const matches=(Array.isArray(data)?data:[]).flatMap(item=>{
   const a=item.address||{},lat=Number(item.lat),lng=Number(item.lon);
   const local=[a.city,a.town,a.village,a.municipality,a.city_district,a.suburb,a.hamlet].map(normalize);
   const street=normalize(a.road||a.pedestrian||a.street||a.residential);
   const house=normalize(a.house_number);
   if(!insideTestArea(lat,lng)||!local.includes(area)||!street||!house)return [];
   const shortStreet=street.replace(/^(rua|avenida|av|r|travessa|tv) /,"");
   if(!(" "+key+" ").includes(" "+shortStreet+" ")||!new RegExp("(^| )"+house.replace(/[.*+?^$${}()|[\]\\]/g,"\\$&")+"( |$)").test(key))return [];
   return [{lat,lng,label:String(item.display_name||input).trim().slice(0,180)}];
  });
  const unique=[...new Map(matches.map(m=>[m.lat.toFixed(5)+","+m.lng.toFixed(5),m])).values()];
  return unique.length===1?unique[0]:null;
 };
}
function fromRow(req,phase) {
 const a=req[phase+"_lat"],b=req[phase+"_lng"],label=req[phase+"_label"];
 const placeId=req[phase+"_google_place_id"];
 if(a==null&&b==null&&typeof placeId==="string"&&/^[-\w]{6,160}$/.test(placeId)&&label)return {placeId,label,source:"google-place-id"};
 if(a==null||b==null||!label)return null;
 const lat=Number(a),lng=Number(b);
 return Number.isFinite(lat)&&Number.isFinite(lng)?{lat,lng,label}:null;
}
function revision(req,phase,point) {
 const fields=[req.id,phase,req.updated_at,point.lat,point.lng];
 if(point.placeId)fields.push(point.placeId,point.label);
 return createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0,24);
}
function confirmationCard(req,phase,point) {
 const id=revision(req,phase,point), code=id.slice(0,10).toUpperCase();
 const label=phase==="pickup"?"embarque":"destino";
 const unidentified=point.label==="Localização enviada pelo WhatsApp";
 const supplied=point.label.startsWith("Endereço informado por você: ");
 return {kind:"pilot_point_confirmation",location:(!point.placeId&&(unidentified||supplied))?{latitude:point.lat,longitude:point.lng,name:("NAVE · "+label),address:point.label.slice(0,180)}:null,
  text:"📍 Confirme o "+label+":\n"+(unidentified?"Pino enviado por você. Não consegui identificar o endereço escrito desse ponto. Confira o pino para confirmar. Para acrescentar o endereço, envie *ENDEREÇO: rua, número e bairro* antes de confirmar.":point.label+(point.source==="IBGE"?"\nFonte do endereço: IBGE (CNEFE/Censo 2022).":"")+(supplied?"\nConfira se esse endereço corresponde ao pino que você enviou.":""))+"\n\nSe precisar responder por texto: *CONFIRMAR "+code+"* ou *CORRIGIR "+code+"*.",
  buttons:[{id:"nave_point_yes_"+id,title:"Confirmar"},{id:"nave_point_no_"+id,title:"Corrigir"}]};
}
function pointCommand(message,req,phase,point) {
 const button=message.interactive?.button_reply?.id;
 const match=typeof button==="string"&&button.match(/^nave_point_(yes|no)_([a-f0-9]{24})$/);
 const text=String(message.text?.body||"").trim().match(/^(confirmar|corrigir)\s+([a-f0-9]{10})$/i);
 if(!match&&!text)return null;
 if(!point)return "stale";
 const id=revision(req,phase,point);
 if(match)return match[2]===id?match[1]:"stale";
 return text[2].toLowerCase()===id.slice(0,10)?(text[1].toLowerCase()==="confirmar"?"yes":"no"):"stale";
}
module.exports={namedArea,createPrivateLookup,fromRow,confirmationCard,pointCommand};

