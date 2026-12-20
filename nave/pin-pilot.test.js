"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {createPinPilot}=require("./pin-pilot");
const allowed="+550000000001",other="+550000000002";
let seq=0;
const text=body=>({id:String(++seq),type:"text",text:{body}});
const pin=(lat=-24.73)=>({id:String(++seq),type:"location",location:{latitude:lat,longitude:-53.73}});
const button=id=>({id:String(++seq),type:"interactive",interactive:{button_reply:{id}}});
function setup(opts={}){
 let calls=0;
 const p=createPinPilot({allowed,routeFor:async()=>{calls++;return {distance:3915,duration:300}},ecoFare:()=>1096,...opts});
 return {p,calls:()=>calls};
}
test("disabled by default and ignored for any other sender",async()=>{
 const {p}=setup();
 assert.deepEqual(await p(other,text("TESTE PINO")),{handled:false});
 assert.deepEqual(await setup({allowed:""}).p(allowed,text("TESTE PINO")),{handled:false});
});
test("no quote until both points confirmed; corrections invalidate the old button and duplicate deliveries do not route twice",async()=>{
 const {p,calls}=setup();
 const send=async m=>(await p(allowed,m)).reply;
 await send(text("TESTE PINO"));
 assert.match(await send(text("A maripa 2278")),/Envie o pino/);
 const a=await send(pin());
 assert.equal(a.location.latitude,-24.73);
 assert.deepEqual(a.buttons.map(b=>b.title),["Confirmar","Corrigir"]);
 assert.match(await send(button(a.buttons[1].id)),/Envie o pino/);
 const b=await send(pin(-24.72));
 assert.match(await send(button(a.buttons[0].id)),/não corresponde/);
 assert.match(await send(button(b.buttons[0].id)),/Embarque confirmado/);
 const c=await send(pin(-24.71));
 assert.equal(calls(),0);
 const m=button(c.buttons[0].id);
 assert.match(await send(m),/10,96/);
 assert.equal(await send(m),null);
 assert.equal(calls(),1);
});
test("route of 44.2 km produces no fare",async()=>{
 const {p}=setup({routeFor:async()=>({distance:44200,duration:2640}),ecoFare:()=>{throw Error("must not quote")}});
 const send=async m=>(await p(allowed,m)).reply;
 await send(text("TESTE PINO"));
 const a=await send(pin());await send(button(a.buttons[0].id));
 const b=await send(pin(-24.72));assert.match(await send(button(b.buttons[0].id)),/Não calculei tarifa/);
});
