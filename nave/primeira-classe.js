"use strict";

// Approved tariff: integer numerator in sub-cent units, rounded once.
const title="Primeira Classe";
const rates=Object.freeze({baseCents:350,perKmCents:165,perMinuteCents:20});
function quoteCents({distance,duration} = {}) {
  if (!Number.isSafeInteger(distance) || !Number.isSafeInteger(duration) ||
      distance<100 || distance>500000 || duration<15 || duration>86400) throw Error("Route outside quotation limits");
  return Math.floor((rates.baseCents*3000 + rates.perKmCents*distance*3 + rates.perMinuteCents*duration*50 + 1500) / 3000);
}
function createRouteClient(endpoint, getJson, token = "") {
  if (!endpoint) return null;
  if (typeof token!=="string" || token.length<32) throw Error("Missing route gateway credential");
  const base=new URL(endpoint);
  if (base.protocol!=="https:" || base.search || base.hash || base.username || base.password ||
      /(^|\.)(project-osrm\.org|openstreetmap\.de|routing\.openstreetmap\.de)$/i.test(base.hostname)) throw Error("Use the approved private routing endpoint");
  if (!base.pathname.endsWith("/")) base.pathname+="/";
  return async (a,b)=>{
    if (![a.lat,a.lng,b.lat,b.lng].every(Number.isFinite)) throw Error("Invalid pins");
    const url=new URL("route/v1/driving/"+[a,b].map(p=>p.lng.toFixed(6)+","+p.lat.toFixed(6)).join(";"),base);
    url.searchParams.set("overview","false");url.searchParams.set("steps","false");
    const response=await getJson(url.toString(),{"User-Agent":"NAVE-Primeira-Classe",Authorization:"Bearer "+token},8000);
    const first=response?.routes?.[0];
    if(response?.code!=="Ok" || !Number.isFinite(first?.distance)||!Number.isFinite(first?.duration)) throw Error("No validated route");
    return {distance:Math.round(first.distance),duration:Math.round(first.duration)};
  };
}
module.exports={title,rates,quoteCents,createRouteClient};
