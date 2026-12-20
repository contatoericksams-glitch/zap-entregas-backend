"use strict";
const data=require("./address-index.json");
const norm=value=>String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const streetKey=value=>norm(value).replace(/^(rua|r|avenida|av|travessa|tv|estrada|rodovia|alameda) /,"");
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
function buildCatalog(source) {
  const streets=source.streets.map(([name,city])=>({name,city,key:streetKey(name),type:streetType(name)}));
  const houses=source.addresses.map(([street,num,sub,city,lat,lng,node])=>({street,num,sub,city,lat,lng,node,key:streetKey(street),type:streetType(street),label:format(street,num,sub,city)}));
  const places=source.places.map(([name,street,num,sub,city,lat,lng,specific])=>({
    name,city,lat,lng,specific,key:norm(name),alias:/^unidade de pronto atendimento/.test(norm(name))?"upa":"",label:name+" · "+format(street,num,sub,city)
  }));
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
    const matches=houses.filter(h=>{
      if (!acceptable(h)||!key.startsWith(h.key+" ")) return false;
      const tail=key.slice(h.key.length+1);
      return tail===norm(h.num)||(h.sub&&tail===norm(h.num)+" "+norm(h.sub));
    });
    if(matches.length) {
      const best=matches.sort((a,b)=>b.node-a.node)[0];
      if(matches.every(h=>h.key===best.key&&h.type===best.type&&h.city===best.city&&h.num===best.num&&distance(h,best)<15))
        return {kind:"point",point:best};
      return {kind:"missing"};
    }
    const exactStreet=streets.some(s=>s.key===key&&acceptable(s));
    const numberAt=exactStreet?-1:chunks.findIndex((part,index)=>index>0&&/^\d{1,6}[a-z]?$/.test(part)&&streets.some(s=>s.key===chunks.slice(0,index).join(" ")&&acceptable(s)));
    if (numberAt>0) return {kind:"number_unmapped"};
    const matchesPlace=places.map((p,id)=>({p,id,score:Math.min(rank(p.key,key),p.alias?rank(p.alias,key):Infinity)})).filter(x=>here(x.p.city,area)&&Number.isFinite(x.score));
    const grouped = new Map();
    for (const entry of matchesPlace.sort((a,b)=>a.score-b.score||b.p.specific-a.p.specific)) {
      const old=grouped.get(entry.p.label);
      if (!old) grouped.set(entry.p.label,entry);
      else if (distance(old.p,entry.p)>30) grouped.set(entry.p.label,{...old,p:{...old.p,specific:false}});
    }
    const uniquePlaces=[...grouped.values()].slice(0,3);
    if(uniquePlaces.length&&!exactStreet&&!type) {
      if(uniquePlaces.length===1&&uniquePlaces[0].score===0&&uniquePlaces[0].p.specific) return {kind:"point",point:uniquePlaces[0].p};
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
  function describePin(point) {
    const close=byNear(houses.filter(h=>h.node),point);
    const top=close[0];
    if(top?.d<=12 && close.filter(a=>a.d<=30).every(a=>a.item.label===top.item.label)) return top.item.label;
    return null;
  }
  return {search,describePin,places};
}
module.exports={buildCatalog,catalog:buildCatalog(data)};
