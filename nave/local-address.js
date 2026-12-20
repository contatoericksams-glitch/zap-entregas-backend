"use strict";
const data=require("./address-index.json");
const official=require("./cnefe-address");
const norm=value=>String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const streetKey=value=>norm(value).replace(/^(rua|r|avenida|av|travessa|tv|estrada|rodovia|alameda) /,"");
const neighborhood=value=>norm(value).replace(/^(bairro|jardim|jd|vila|vl) /,"");
const streetType=value=>({r:"rua",av:"avenida",tv:"travessa"}[norm(value).split(" ")[0]]||norm(value).split(" ")[0]);
const streetTypes=new Set(["rua","avenida","travessa","estrada","rodovia","alameda"]);
function criteria(input) {
  const raw=norm(input).replace(/\b(nro|numero) (?=\d)/g,"");
  const match=raw.match(/\b(novo sobradinho|ouro verde(?: do oeste)?|toledo)\b(?: toledo)?(?: pr| parana)?$/);
  const area=match ? match[1].startsWith("ouro verde")?"ouro verde do oeste":match[1] : "";
  return {key:streetKey(match ? raw.slice(0,match.index).trim() : raw), area, type:streetTypes.has(streetType(raw))?streetType(raw):""};
}
const here=(city,a)=>!a||(" "+norm(city)+" ").includes(" "+a+" ");
const format=(street,num,sub,city)=>[street,num,sub,city].filter(Boolean).join(", ");
const distance=(a,b)=>Math.hypot((a.lat-b.lat)*111000,(a.lng-b.lng)*101000);
const byNear=(items,p)=>items.map(item=>({item,d:distance(item,p)})).sort((a,b)=>a.d-b.d);
function buildCatalog(source, registry={}) {
  const spelling=new Map(source.streets.map(([name])=>[norm(name),name]));
  const byStreet=new Map();
  for(const [street,rows] of Object.entries(registry)) {
    const key=streetKey(street);
    if(!byStreet.has(key)) byStreet.set(key,[]);
    byStreet.get(key).push({street:spelling.get(norm(street))||street,type:streetType(street),rows});
  }
  function officialMatch(key,area,type) {
    const found=[];
    for(const m of key.matchAll(/ (\d{1,6})\b/g)) {
      const before=key.slice(0,m.index), after=key.slice(m.index+m[0].length).trim();
      for(const {street,type:kind,rows} of byStreet.get(before)||[]) {
        if(type && type!==kind) continue;
        for(const [num,sub,city,lat,lng] of rows) {
          if(num!==m[1] || !here(city,area) || (after && neighborhood(sub)!==neighborhood(after))) continue;
          found.push({street,type:kind,num,sub,city,lat,lng,label:format(street,num,sub,city),source:"IBGE"});
        }
      }
    }
    if(!found.length) return null;
    const first=found[0];
    return (found.every(p=>p.lat!==null&&p.lng!==null&&p.type===first.type&&p.city===first.city&&p.num===first.num&&distance(p,first)<22))
      ? {kind:"point",point:first} : {kind:"ambiguous_number"};
  }
  const streets=[...new Map([...Object.entries(registry).flatMap(([name,rows])=>[...new Set(rows.map(a=>a[2]))].map(city=>[name,city])),...source.streets].map(x=>[norm(x[0])+"@"+x[1],x])).values()].map(([name,city])=>({name,city,key:streetKey(name),type:streetType(name)}));
  const houses=source.addresses.map(([street,num,sub,city,lat,lng,node])=>({street,num,sub,city,lat,lng,node,key:streetKey(street),type:streetType(street),label:format(street,num,sub,city)}));
  const places=source.places.map(row=>{
    let [name,street,num,sub,city,lat,lng,specific]=row;
    // City confirms the address of the terminal; OSM supplies its mapped location, not an entrance.
    const terminal=norm(name)==="rodoviaria de toledo" && city==="Toledo" && num==="2526";
    if(terminal){
      street="Rua Barão do Rio Branco";sub="Centro";
      // Point along the public frontage, projected onto the mapped street,
      // intentionally not the terminal polygon or its private service lanes.
      [lat,lng]=[-24.721257,-53.738457];
    }
    return {
    name,city,lat,lng,street,num,sub,specific:!!specific||!!(street&&/^\d{1,6}[A-Z]?$/.test(num)),
    entranceUnverified:!specific, key:norm(name),alias:terminal?"terminal rodoviario alcido leonardi":/^unidade de pronto atendimento/.test(norm(name))?"upa":"",label:name+" · "+format(street,num,sub,city),terminal};
  });
  function rank(target,query) {
    if(target===query) return 0;
    if(target.startsWith(query)) return 1;
    if((" "+target+" ").includes(" "+query+" ")) return 2;
    return Infinity;
  }
  function search(input) {
    const {key,area,type}=criteria(input);
    const acceptable=row=>here(row.city,area)&&(!type || row.type===type);
    if(key.length<3||key.length>160) return {kind:"missing"};
    const chunks=key.split(" ");
    const officialResult=officialMatch(key,area,type);
    if(officialResult) return officialResult;
    const matches=houses.filter(h=>{
      if (!acceptable(h)||!key.startsWith(h.key+" ")) return false;
      const tail=key.slice(h.key.length+1);
      return tail===norm(h.num)||(h.sub&&tail.startsWith(norm(h.num)+" ")&&neighborhood(tail.slice(norm(h.num).length+1))===neighborhood(h.sub));
    });
    if(matches.length) {
      const best=matches.sort((a,b)=>b.node-a.node)[0];
      if(matches.every(h=>h.key===best.key&&h.type===best.type&&h.city===best.city&&h.num===best.num&&distance(h,best)<15))
        return {kind:"point",point:best};
      return {kind:"missing"};
    }
    const verifiedTerminal=places.find(p=>p.terminal&&here(p.city,area)&&(!type||type==="rua")&&
      [streetKey(p.street)+" "+p.num,streetKey(p.street)+" "+p.num+" centro"].includes(key));
    if(verifiedTerminal) return {kind:"point",point:{...verifiedTerminal,label:verifiedTerminal.label+" (chegada pela via pública; entrada não verificada)"}};
    const exactStreet=streets.some(s=>s.key===key&&acceptable(s));
    const numberAt=exactStreet?-1:chunks.findIndex((part,index)=>index>0&&/^\d{1,6}[a-z]?$/.test(part)&&streets.some(s=>s.key===chunks.slice(0,index).join(" ")&&acceptable(s)));
    if (numberAt>0) return {kind:"number_unmapped"};
    const matchesPlace=places.map((p,id)=>({p,id,score:Math.min(norm(input)===p.key?0:Infinity,rank(p.key,key),p.alias?rank(p.alias,key):Infinity)})).filter(x=>here(x.p.city,area)&&Number.isFinite(x.score));
    const grouped = new Map();
    for (const entry of matchesPlace.sort((a,b)=>a.score-b.score||b.p.specific-a.p.specific)) {
      const old=grouped.get(entry.p.label);
      if (!old) grouped.set(entry.p.label,entry);
      else if (distance(old.p,entry.p)>30) grouped.set(entry.p.label,{...old,p:{...old.p,specific:false}});
    }
    const uniquePlaces=[...grouped.values()].slice(0,3);
    if(uniquePlaces.length&&!exactStreet&&!type) {
      if(uniquePlaces.length===1&&uniquePlaces[0].score===0&&uniquePlaces[0].p.specific) return {kind:"point",point:placePoint(uniquePlaces[0].id)};
      return {kind:"places",options:uniquePlaces};
    }
    function oneEdit(a,b) {
      if(a===b || Math.abs(a.length-b.length)>1) return false;
      if(a.length>b.length) [a,b]=[b,a];
      let i=0; while(i<a.length&&a[i]===b[i]) i++;
      if(a.length===b.length) return a.slice(i+1)===b.slice(i+1) || (a[i]===b[i+1]&&a[i+1]===b[i]&&a.slice(i+2)===b.slice(i+2));
      return a.slice(i)===b.slice(i+1);
    }
    const candidates=streets.map(s=>({...s,score:Math.min(rank(s.key,key),key.length>=5&&!/\d/.test(key)&&oneEdit(key,s.key)?3:Infinity)})).filter(x=>acceptable(x)&&Number.isFinite(x.score))
      .sort((a,b)=>a.score-b.score||a.name.length-b.name.length||a.name.localeCompare(b.name,"pt-BR"))
      .slice(0,3);
    return candidates.length?{kind:"streets",options:candidates}:{kind:"missing"};
  }
  function placePoint(id) {
    const p=places[id];
    if(!p || !p.specific) return p;
    if(p.terminal) return {...p,label:p.label+" (chegada pela via pública; entrada não verificada)"};
    const c=officialMatch(streetKey(p.street)+" "+p.num+(p.sub?" "+norm(p.sub):""),norm(p.city).split(",")[0],streetType(p.street));
    if(c?.kind==="point"&&distance(p,c.point)<70) return {...p,lat:c.point.lat,lng:c.point.lng,label:p.label+" (entrada não verificada)"};
    return p.entranceUnverified?{...p,label:p.label+" (entrada não verificada)"}:p;
  }
  function describePin(point) {
    const close=byNear(houses.filter(h=>h.node),point);
    const top=close[0];
    if(top?.d<=12 && close.filter(a=>a.d<=30).every(a=>a.item.label===top.item.label)) return top.item.label;
    return null;
  }
  return {search,describePin,places,placePoint};
}
module.exports={buildCatalog,catalog:buildCatalog(data,official)};
