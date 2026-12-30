"use strict";

const endpoint="https://places.googleapis.com/v1/places:searchText";
const fold=s=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim().replace(/\s+/g," ");
const categories=/^(igreja|paroquia|catedral|capela|santuario|churrascaria|restaurante|pizzaria|lanchonete|padaria|mercado|supermercado|atacadao|atacadista|farmacia|hospital|upa|posto|colegio|escola|creche|universidade|faculdade|shopping|hotel|pousada|academia|parque|praca|teatro|terminal|rodoviaria|clube|clinica|laboratorio|empresa|loja) /;
const centers={Toledo:{latitude:-24.724,longitude:-53.742},"Ouro Verde do Oeste":{latitude:-24.793,longitude:-53.905}};
const cityNames={"toledo":"Toledo","ouro verde do oeste":"Ouro Verde do Oeste","novo sobradinho":"Novo Sobradinho"};
// Do not silently substitute Toledo when an adjacent/out-of-area city was named.
const outsideArea=/\s+(?:cascavel|marechal candido rondon|assis chateaubriand|foz do iguacu|medianeira|santa tereza do oeste|sao pedro do iguacu|sao jose das palmeiras|santa helena|nova santa rosa|maripa|palotina|tupassi|corbelia|cafelandia|braganey|guaraniacu|lindoeste|catanduvas|curitiba|londrina|maringa)(?:\s+pr)?$/;
const ordinary=new Set("a as o os de do da das dos e em no na pra pro minha meu sua seu aqui la perto algum alguma esse essa um uma uma loja centro bairro qual onde fica diga pode igreja farmacia hospital mercado escola colegio".split(" "));

const street=/^(?:rua|r\.?|avenida|av\.?|travessa|tv\.?|alameda|estrada|rodovia)\s+/;
const streetName=s=>fold(s).replace(street,"").replace(/[^a-z0-9 ]/g," ").replace(/\b(sra|sr|dr|dra|prof|praca)\b/g,x=>({sra:"senhora",sr:"senhor",dr:"doutor",dra:"doutora",prof:"professor",praca:"praca"})[x]).replace(/\s+/g," ").trim();
const roadKind=s=>({r:"rua",av:"avenida",tv:"travessa"}[fold(s).match(street)?.[0].trim().replace(/\.$/,"")]??fold(s).match(street)?.[0].trim().replace(/\.$/,"")??"");
const sameDistrict=(x,y)=>fold(x).replace(/^(?:bairro|jardim|jd|vila|vl)\s+/,"")===fold(y).replace(/^(?:bairro|jardim|jd|vila|vl)\s+/,"");
const privateWords=/\b(?:apto|apartamento|bloco|cpf|rg|telefone|whatsapp|senha|pix|minha|meu|arroba|residencia|ignore|instrucoes)\b/;
function addressQuery(hint){
  if(typeof hint!=="string"||hint.length>100||!/^[\p{L}\d\s.,º°'-]+$/u.test(hint))return null;
  const value=fold(hint);
  if(!street.test(value)||privateWords.test(value)||outsideArea.test(value.replace(/[,.-]/g," ").replace(/\s+/g," ")))return null;
  const area=value.match(/(?:,?\s+)(ouro verde(?: do oeste)?|novo sobradinho|toledo)(?:\s*[,/-]?\s*pr)?$/);
  const rest=area?value.slice(0,area.index).trim():value;
  const m=rest.match(/^(.+?)[ ,]+(?:n[º°.]?\s*)?(\d{1,6}[a-z]?)(?:[ ,]+([a-z][a-z .'-]{1,40}))?$/);
  if(!m||!streetName(m[1])||/\d/.test(m[1].replace(/^rodovia\s+(?:br|pr)[ -]?\d+\b/,"")))return null;
  const city=area?.[1].startsWith("ouro verde")?"Ouro Verde do Oeste":cityNames[area?.[1]]??"Toledo";
  return {name:streetName(m[1])+" "+m[2],fullQuery:m[1].trim()+" "+m[2],road:streetName(m[1]),roadType:roadKind(m[1]),number:m[2],district:m[3]?.replace(/^bairro\s+/,"").trim()??"",city};
}
function publicQuery(hint, allowName=false){
  if(typeof hint!=="string"||hint.length>85||!
    /^[\p{L}\d\s.'-]+$/u.test(hint))return null;
  let name=fold(hint).replace(/[.']+$/g,"");
  if(outsideArea.test(name))return null;
  const area=name.match(/\s+(ouro verde(?: do oeste)?|novo sobradinho|toledo)(?:\s+pr)?$/);
  if(area)name=name.slice(0,area.index).replace(/\s+(?:de|em)$/,"").trim();
  const city=area?.[1].startsWith("ouro verde")?"Ouro Verde do Oeste":cityNames[area?.[1]]??"Toledo";
  if((!categories.test(name)&&(!allowName||!/[a-z]{3,}/.test(name)||/^(?:oi|ola|bom|boa|valeu|ok|sim|certo|beleza|obrigad[oa]|nao|isso|certinho|exatamente|quanto|onde|como|qual|manda|tudo|confirmo|preciso|quero|corrida)\b/.test(name)))||/\b(?:rua|avenida|rodovia|travessa|quadra|lote|apto|minha|meu|cpf|rg|telefone|whatsapp|endereco|pino|residencia|arroba|senha|pix|casa|junto|busca|encontre|ignore|instrucoes)\b/.test(name))return null;
  const words=name.split(" ");
  if(words.length>(allowName?6:8)||!(categories.test(name)?words.slice(1):words).some(w=>!ordinary.has(w)&&/[a-z]{2,}/.test(w))||/\d{3,}/.test(name))return null;
  return {name,city};
}
const fields="places.id,places.displayName,places.formattedAddress,places.googleMapsUri,places.addressComponents,places.businessStatus";
const clean=s=>typeof s==="string"?s.trim().replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069*_`~<>]/g," ").replace(/\s+/g," "):"";
function googleLink(place){
 try{
  const url=new URL(place.googleMapsUri);
  if(url.protocol==="https:"&&!url.username&&!url.password&&!url.port&&["maps.google.com","www.google.com","google.com","maps.app.goo.gl"].includes(url.hostname)&&url.href.length<=400)
    return url.href;
 }catch{}
 return /^[-\w]{6,120}$/.test(place.id??"")?"https://www.google.com/maps/search/?api=1&query=local&query_place_id="+encodeURIComponent(place.id):null;
}
function parsePlaces(payload,query){
  const area=fold(query.city);
  const wordz=(categories.test(query.name)?query.name.split(" ").slice(1):query.name.split(" ")).filter(w=>!ordinary.has(w)&&w.length>1);
  const found=[];
  const streets=[];
  for(const place of Array.isArray(payload?.places)?payload.places.slice(0,3):[]){
    const name=clean(place.displayName?.text), address=clean(place.formattedAddress);
    const components=Array.isArray(place.addressComponents)?place.addressComponents:[];
    const component=type=>components.find(x=>x.types?.includes(type))?.longText;
    const locality=components.filter(x=>x.types?.some(t=>["locality","administrative_area_level_2","sublocality","sublocality_level_1"].includes(t))).map(x=>typeof x.longText==="string"?fold(x.longText):"");
    const formatted=fold(address);
    const cityInAddress=formatted.split(",").some(x=>x.trim().replace(/\s*-\s*pr.*$/,"")===area);
    const isCovered=locality.includes(area)||cityInAddress;
    if(!isCovered||!/(?:\bparana\b|\bpr\b)/.test(formatted)||place.businessStatus==="CLOSED_PERMANENTLY"||
       (!query.road&&!name)||name.length>90||!address||address.length>165)continue;
    const candidateName=fold(name).split(/[^a-z0-9]+/);
    const source=googleLink(place);
    if(!source)continue;
    if(query.road){
      const rendered=address.match(/^([^,]+),\s*(\d{1,6}[a-z]?)(?=[ ,–-]|$)/iu);
      const componentRoad=component("route");
      const road=componentRoad&&roadKind(componentRoad)?componentRoad:rendered?.[1]??componentRoad;
      const number=component("street_number")??rendered?.[2];
      const streetOnly=typeof road==="string"?road:address.split(",")[0];
      if(streetName(streetOnly)!==query.road)continue;
      const district=component("sublocality_level_1")??component("sublocality")??component("neighborhood");
      if(query.district&&(typeof district!=="string"||!sameDistrict(district,query.district)))continue;
      if(typeof number!=="string"||fold(number)!==query.number){
        streets.push({street:clean(streetOnly),city:query.city,number:query.number});
        continue;
      }
    }else if(!wordz.length||!wordz.every(w=>candidateName.includes(w)))continue;
    const precisePublic=!query.road&&Boolean(component("route")&&component("street_number")&&components.some(c=>c.types?.includes("country")&&c.shortText==="BR")&&components.some(c=>c.types?.includes("administrative_area_level_1")&&c.shortText==="PR"));
    found.push({name:query.road?address:name,address,label:query.road?address:name+" · "+address,placeId:place.id,source,city:query.city,locationType:precisePublic?"PUBLIC_PLACE":null,route:clean(component("route")),number:clean(component("street_number")),district:clean(component("sublocality_level_1")??component("sublocality")??component("neighborhood"))});
  }
  const dedup=[...new Map(found.map(p=>[fold(p.name)+"|"+fold(p.address),p])).values()];
  const streetNames=new Set(streets.map(p=>fold(p.street)));
  return dedup.length===1?dedup[0]:dedup.length?{options:dedup.slice(0,3)}:streetNames.size===1?{streetOnly:streets[0]}:null;
}
function streetPrefixQuery(hint){
  if(typeof hint!=="string"||hint.length>85||!/^[\p{L}\s.,'-]+$/u.test(hint))return null;
  const value=fold(hint);
  if(!street.test(value)||privateWords.test(value)||outsideArea.test(value.replace(/[,.-]/g," ").replace(/\s+/g," ")))return null;
  const area=value.match(/(?:,?\s+)(ouro verde(?: do oeste)?|novo sobradinho|toledo)(?:\s*[,/-]?\s*pr)?$/);
  const prefix=streetName(area?value.slice(0,area.index):value);
  if(prefix.length<4)return null;
  const city=area?.[1].startsWith("ouro verde")?"Ouro Verde do Oeste":cityNames[area?.[1]]??"Toledo";
  return {prefix,city};
}
function parseStreetSuggestions(payload,query){
  const out=[];
  const area=fold(query.city);
  for(const entry of Array.isArray(payload?.suggestions)?payload.suggestions.slice(0,5):[]){
    const item=entry?.placePrediction;
    if(!item?.types?.includes("route"))continue;
    const name=clean(item.structuredFormat?.mainText?.text);
    const context=clean(item.structuredFormat?.secondaryText?.text);
    const local=fold(context).split(",").some(x=>x.trim().replace(/\s*-\s*pr.*$/,"")===area);
    if(!street.test(fold(name))||!comparableRoad(name).startsWith(comparableRoad(query.prefix))||!local||!/\b(?:pr|parana)\b/.test(fold(context)))continue;
    const source=googleLink({id:item.placeId});
    if(!source)continue;
    const option={name,city:query.city,label:name+" · "+context,source,placeId:item.placeId};
    if(!out.some(p=>p.label===option.label))out.push(option);
  }
  return out.slice(0,3);
}
function publicPlaceSearch({key,fetcher=globalThis.fetch,logger=console,now=Date.now,limit=3,timeoutMs=4000,enableGeocoding=true}){
  let used=0;
  const attempted=new Set();
  return async (hint, deadline, opts={})=>{
    const address=opts.address&&addressQuery(hint);
    if(address&&enableGeocoding){
      const id=["geocoding",address.road,address.number,address.district,address.city].join("|");
      if(!key||now()>=deadline||used>=limit||attempted.has(id))return null;
      attempted.add(id);used++;
      const result=await geocode({query:address,key,fetcher,logger,timeoutMs:Math.min(timeoutMs,deadline-now())});
      if(now()>=deadline)return null;
      if(result)return result;
      // The suggestion is a street, never proof of the requested number.
      return opts.complete?autocomplete({prefix:address.road,city:address.city,number:address.number},deadline):null;
    }
    const partial=opts.complete&&streetPrefixQuery(hint);
    if(partial)return autocomplete(partial,deadline);
    const query=address||publicQuery(hint,opts.allowName);
    if(!query||!key||now()>=deadline||used>=limit)return null;
    const id=["textSearch",query.name,query.number,query.district,query.city].join("|");
    if(attempted.has(id))return null;
    attempted.add(id);used++;
    const textQuery=query.name+(query.district?", "+query.district:"")+" em "+query.city+", Paraná, Brasil";
    const locationBias=enableGeocoding&&centers[query.city]?{circle:{center:centers[query.city],radius:18000}}:undefined;
    try{
      const resp=await fetcher(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(Math.max(1,Math.min(timeoutMs,deadline-now()))),
        headers:{"X-Goog-Api-Key":key,"X-Goog-FieldMask":fields,"Content-Type":"application/json"},
        body:JSON.stringify({textQuery,languageCode:"pt-BR",regionCode:"BR",pageSize:3,locationBias})
      });
      logger.info?.("NAVE lookup", {provider:"textSearch",status:resp.status,kind:query.road?"address":"public_place"});
      if(!resp.ok)return null;
      const result=parsePlaces(await resp.json(),query);
      return now()<deadline?result:null;
    }catch{logger.warn("NAVE Google Places unavailable");return null;}
  };
  async function autocomplete(partial,deadline){
      const id=["autocomplete",partial.prefix,partial.number,partial.city].join("|");
      if(!key||now()>=deadline||used>=limit||attempted.has(id))return null;
      attempted.add(id);used++;
      try{
        const resp=await fetcher("https://places.googleapis.com/v1/places:autocomplete",{
          method:"POST",redirect:"error",signal:AbortSignal.timeout(Math.max(1,Math.min(timeoutMs,deadline-now()))),
          headers:{"X-Goog-Api-Key":key,"X-Goog-FieldMask":"suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.types","Content-Type":"application/json"},
          body:JSON.stringify({input:partial.prefix,languageCode:"pt-BR",regionCode:"br",includedRegionCodes:["br"],includeQueryPredictions:false,locationRestriction:{rectangle:{low:{latitude:-25.1,longitude:-54.5},high:{latitude:-24.3,longitude:-53.25}}}})
        });
        if(!resp.ok){logger.warn("NAVE Google autocomplete provider status "+([400,401,403,429,500,502,503].includes(resp.status)?resp.status:"other"));return null;}
        const options=parseStreetSuggestions(await resp.json(),partial);
        logger.info?.(options.length?"NAVE Google autocomplete returned streets":"NAVE Google autocomplete no local street");
        return options.length&&now()<deadline?{streetOptions:options,requestedNumber:partial.number??null}:null;
      }catch{logger.warn("NAVE Google autocomplete unavailable");return null;}
  }
}
const geoEndpoint="https://maps.googleapis.com/maps/api/geocode/json";
const exactTypes=new Set(["ROOFTOP","RANGE_INTERPOLATED"]);
const streetTypes=new Set(["GEOMETRIC_CENTER","APPROXIMATE"]);
const comparableRoad=value=>streetName(value).replace(/\b(?:ministro|ministra|doutor|doutora|professor|professora)\b/g," ").replace(/\s+/g," ").trim();
function coveredCoordinates(point){
  return Number.isFinite(point?.lat)&&Number.isFinite(point?.lng)&&point.lat>=-25.1&&point.lat<=-24.3&&point.lng>=-54.5&&point.lng<=-53.25;
}
function geocodeCandidates(payload,query){
  const exact=[],partial=[];
  const area=fold(query.city);
  for(const result of (Array.isArray(payload?.results)?payload.results:[]).slice(0,8)){
    const components=Array.isArray(result?.address_components)?result.address_components:[];
    const get=type=>components.find(c=>c.types?.includes(type))?.long_name;
    const cityMatches=components.some(c=>c.types?.some(t=>["locality","administrative_area_level_2","sublocality","sublocality_level_1"].includes(t))&&typeof c.long_name==="string"&&fold(c.long_name)===area)
      || (area==="novo sobradinho"&&components.some(c=>typeof c.long_name==="string"&&fold(c.long_name)===area));
    const state=components.find(c=>c.types?.includes("administrative_area_level_1"));
    const country=components.find(c=>c.types?.includes("country"));
    const road=get("route");
    if(!cityMatches||state?.short_name!=="PR"||country?.short_name!=="BR"||typeof road!=="string"||(query.roadType&&roadKind(road)!==query.roadType)||comparableRoad(road)!==comparableRoad(query.road))continue;
    const type=result.geometry?.location_type;
    const number=get("street_number");
    const district=get("sublocality_level_1")??get("sublocality")??get("neighborhood");
    const label=clean(result.formatted_address);
    const placeId=result.place_id;
    const point=result.geometry?.location;
    if(!coveredCoordinates(point)||!label)continue;
    if(query.district&&(!district||!sameDistrict(district,query.district)))continue;
    if(exactTypes.has(type)&&!result.partial_match&&typeof number==="string"&&fold(number)===query.number){
      exact.push({name:label,address:label,label,placeId,source:googleLink({id:placeId}),locationType:type,route:clean(road),number:query.number,city:query.city,district:clean(district)});
    }else if(streetTypes.has(type)){
      partial.push({street:clean(road),city:query.city,number:query.number});
    }
  }
  const unique=[...new Map(exact.map(x=>[x.placeId??fold(x.label),x])).values()].slice(0,3);
  return unique.length===1?unique[0]:unique.length?{options:unique}:new Set(partial.map(x=>fold(x.street))).size===1?{streetOnly:partial[0]}:null;
}
async function googleGeocodeRequest({key,params,fetcher,logger,timeoutMs,kind}){
  const url=new URL(geoEndpoint);
  url.search=new URLSearchParams({...params,language:"pt-BR",region:"br",key}).toString();
  try{
    const resp=await fetcher(url,{redirect:"error",signal:AbortSignal.timeout(Math.max(1,timeoutMs))});
    const body=resp.ok?await resp.json():null;
    logger.info?.("NAVE lookup",{provider:"geocoding",kind,httpStatus:resp.status,status:body?.status??null,
      locationTypes:[...new Set((Array.isArray(body?.results)?body.results:[]).slice(0,8).map(r=>r.geometry?.location_type).filter(x=>exactTypes.has(x)||streetTypes.has(x)))]});
    return body?.status==="OK"?body:null;
  }catch{logger.warn("NAVE Google Geocoding unavailable");return null;}
}
async function geocode({query,key,fetcher=globalThis.fetch,logger=console,timeoutMs=4000}){
  const address=[query.fullQuery??query.name,query.district,query.city,"Paraná","Brasil"].filter(Boolean).join(", ");
  const body=await googleGeocodeRequest({key,params:{address,components:"country:BR|administrative_area:PR",bounds:"-25.1,-54.5|-24.3,-53.25"},fetcher,logger,timeoutMs,kind:"numbered_address"});
  return body?geocodeCandidates(body,query):null;
}
async function reverseGeocode({point,key,fetcher=globalThis.fetch,logger=console,timeoutMs=4000}){
  if(!key||!coveredCoordinates(point))return null;
  const body=await googleGeocodeRequest({key,params:{latlng:point.lat+","+point.lng,result_type:"street_address|premise|route"},fetcher,logger,timeoutMs,kind:"shared_location"});
  const result=body?.results?.find(r=>r.address_components?.some(c=>c.types?.includes("route"))&&r.address_components?.some(c=>c.types?.includes("administrative_area_level_1")&&c.short_name==="PR"));
  const label=clean(result?.formatted_address);
  return label||null;
}
async function googlePlaceDetails({id,key,fetcher=globalThis.fetch,timeoutMs=4000}){
  if(!key||!/^[-\w]{6,160}$/.test(id??""))return null;
  const url=new URL("https://places.googleapis.com/v1/places/"+encodeURIComponent(id));
  url.searchParams.set("languageCode","pt-BR");url.searchParams.set("regionCode","BR");
  try{
    const response=await fetcher(url,{redirect:"error",signal:AbortSignal.timeout(timeoutMs),
      headers:{"X-Goog-Api-Key":key,"X-Goog-FieldMask":"id,displayName,formattedAddress,addressComponents,types,businessStatus,googleMapsUri"}});
    if(!response.ok)return null;
    const place=await response.json();
    if(place.businessStatus==="CLOSED_PERMANENTLY")return null;
    const name=clean(place.displayName?.text),address=clean(place.formattedAddress);
        const components=Array.isArray(place.addressComponents)?place.addressComponents:[];
    const component=type=>components.find(x=>x.types?.includes(type));
    const municipality=components.filter(x=>x.types?.some(t=>["locality","administrative_area_level_2","sublocality","sublocality_level_1"].includes(t))).map(x=>fold(x.longText??""));
    const verifiedCity=Object.values(cityNames).find(x=>municipality.includes(fold(x)));
    if(!verifiedCity||component("administrative_area_level_1")?.shortText!=="PR"||component("country")?.shortText!=="BR")return null;
    return name&&address?{name,address,label:address,placeId:id,isStreet:place.types?.includes("route"),city:verifiedCity,route:clean(component("route")?.longText),number:clean(component("street_number")?.longText),verifiedPremise:Boolean(component("route")?.longText&&component("street_number")?.longText)}:null;
  }catch{return null;}
}
module.exports={publicQuery,addressQuery,parsePlaces,publicPlaceSearch,streetPrefixQuery,parseStreetSuggestions,geocodeCandidates,reverseGeocode,googlePlaceDetails};
