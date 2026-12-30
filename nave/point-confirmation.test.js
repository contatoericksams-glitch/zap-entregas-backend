"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {createPassengerFlow}=require("./flow");
const {createPrivateLookup}=require("./point-confirmation");
const path=(lat,lng,name)=>({type:"location",location:{latitude:lat,longitude:lng,name}});
const txt=body=>({type:"text",text:{body}});
const btn=id=>({type:"interactive",interactive:{button_reply:{id}}});
const pick=path(-24.724,-53.742,"Embarque público DEMO");
const dest=path(-24.732,-53.752,"Destino público DEMO");
function fakeDb() {
 const tables={nave_wa_conversation_states:[],nave_wa_ride_requests:[],nave_ride_categories:[
 ...["eco","confort","executive","navegator"].map((code,i)=>({code,title:code,booking_enabled:false,electric_only:true,visible_in_preview:true,display_order:i}))
 ]};let seq=0;
 return {tables,from(name){
  const pool=tables[name]||[];let preds=[],op="select",val={},single=false;
  const qry={select(){return this},upsert(v){op="upsert";val=v;return this},insert(v){op="insert";val=v;return this},update(v){op="update";val=v;return this},eq(k,v){preds.push(x=>x[k]===v);return this},order(){return this},single(){single=true;return this},maybeSingle(){single=true;return this},
   then(ok,fail){return Promise.resolve().then(()=>{
    let data=pool.filter(x=>preds.every(f=>f(x)));
    if(op==="insert"){const row={id:"ride-"+ ++seq,updated_at:new Date().toISOString(),...val};pool.push(row);data=[row];}
    if(op==="upsert"){const row=pool.find(x=>x.contact_id===val.contact_id);if(row)Object.assign(row,val);else pool.push({...val});data=[val];}
    if(op==="update")data.forEach(x=>Object.assign(x,val));
    return {data:single?(data[0]?{...data[0]}:null):data.map(x=>({...x})),error:null};
   }).then(ok,fail)}
  };return qry;
 }};
}
test("keeps both confirmations mandatory; rejects a stale button; blocks 45.1 km; quotes a valid route",async()=>{
 const db=fakeDb();let meter=45100,calls=0;const h=createPassengerFlow(db,{routeFor:async()=>{calls++;return {distance:meter,duration:700}}});
 const send=m=>h("test-contact",m);
 await send(txt("1"));
 assert.match(await send(txt("Av. Maripá 2334")),/não confirmei o número no mapa/);
 const first=await send(pick);
 assert.equal(first.location.latitude,-24.724);assert.match(first.text,/embarque/);
 assert.equal(calls,0);
 const changed=await send(path(-24.721,-53.74,"Embarque corrigido"));
 assert.notEqual(first.buttons[0].id,changed.buttons[0].id);
 assert.match(await send(btn(first.buttons[0].id)),/mais recente/);
 assert.match(await send(btn(changed.buttons[0].id)),/Embarque confirmado/);
 const candidate=await send(txt("Rodoviária de Toledo"));assert.match(candidate.text,/destino/);assert.equal(calls,0);
 assert.match(await send(btn(candidate.buttons[0].id)),/45,1 km.*Não vou calcular tarifa/s);
 assert.equal(db.tables.nave_wa_ride_requests[0].route_distance_m,null);
 assert.match(await send(btn(candidate.buttons[1].id)),/endereço do destino/);
 assert.match(await send(btn(candidate.buttons[0].id)),/mais recente/);
 const replacement=await send(txt("Morbeh supermercado"));
 meter=2200;
 assert.match(await send(btn(replacement.buttons[0].id)),/Primeira Classe/);
 assert.equal(calls,2);
 assert.equal(db.tables.nave_wa_ride_requests[0].route_distance_m,2200);
 assert.equal(db.tables.nave_wa_ride_requests[0].status,"draft");
});
test("typed lookup needs a city and exactly matching street and number",async()=>{
 let calls=0;
 const entry=(city,number,lat=-24.72)=>({lat,lon:-53.74,display_name:"Nome de teste",address:{city,road:"Avenida Maripá",house_number:number}});
 const lookup=createPrivateLookup({baseUrl:"https://geo.example/search",insideTestArea:()=>true,getJson:async()=>{calls++;return [entry("Cascavel","2334"),entry("Toledo","100"),entry("Toledo","2334")]}});
 assert.equal(await lookup("Av. Maripá 2334"),null);assert.equal(calls,0);
 assert.equal((await lookup("Av. Maripá 2334, Toledo")).label,"Nome de teste");
 const ambiguous=createPrivateLookup({baseUrl:"https://geo.example/search",insideTestArea:()=>true,getJson:async()=>[entry("Toledo","2334"),entry("Toledo","2334",-24.73)]});
 assert.equal(await ambiguous("Av. Maripá 2334 Toledo"),null);
});

test("a previously sent pin can be labelled in writing without replacing coordinates",async()=>{
 const db=fakeDb();const s=createPassengerFlow(db,{routeFor:async()=>{throw Error("should not route")}});
 const send=m=>s("local-fixture",m);
 await send(txt("COTAR"));
 const first=await send(path(-24.721,-53.741));
 const fixed=await send(txt("ENDEREÇO: Rua Fictícia, 42, Toledo"));
 assert.match(fixed.text,/Endereço informado por você: Rua Fictícia, 42, Toledo/);
 assert.equal(fixed.location.latitude,-24.721);
 assert.equal(fixed.location.longitude,-53.741);
 assert.match(await send(btn(first.buttons[0].id)),/mais recente/);
 assert.match(await send(btn(fixed.buttons[0].id)),/Embarque confirmado/);
});
test("warm, retry and reissue a usable button without losing either address",async()=>{
 const db=fakeDb();let calls=0, warmed=0, ok=false;
 const s=createPassengerFlow(db,{warm:()=>warmed++,routeFor:async()=>{calls++; if(!ok)throw Object.assign(new Error(),{name:"TimeoutError"});return {distance:2600,duration:360};}});
 const send=m=>s("retry-fixture",m);
 await send(txt("COTAR"));
 const first=await send(pick);
 await send(btn(first.buttons[0].id));
 assert.equal(warmed,2);
 const place=await send(txt("Rodoviária de Toledo"));
 const retry=await send(btn(place.buttons[0].id));
 assert.equal(calls,2);
 assert.match(retry.text,/endereços estão salvos/);
 assert.equal(retry.buttons[0].title,"Tentar novamente");
 assert.equal(retry.buttons[0].id,place.buttons[0].id);
 assert.equal(db.tables.nave_wa_ride_requests[0].fare_quote_cents,undefined);
 ok=true;
 assert.match(await send(btn(retry.buttons[0].id)),/Primeira Classe/);
 assert.equal(calls,3);
});
