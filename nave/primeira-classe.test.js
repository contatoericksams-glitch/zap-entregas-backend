"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {createRouteClient,quoteCents,title}=require("./primeira-classe");
const {createPassengerFlow}=require("./flow");
test("single approved class and no premature rounding",()=>{
 assert.equal(title,"5 Star | Primeira Classe");
 assert.equal(quoteCents({distance:1000,duration:60}),535);
 assert.equal(quoteCents({distance:3915,duration:300}),1096);
 for(const distance of [-1,Infinity,2.1,"3915"]) assert.throws(()=>quoteCents({distance,duration:300}));
});
test("no public OSRM fallback",async()=>{
 assert.equal(createRouteClient("",()=>{}),null);
 assert.throws(()=>createRouteClient("https://router.project-osrm.org",()=>{}));
 const flow=createPassengerFlow({from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:null})})},{routeFor:null});
 assert.match(await flow("fixture",{type:"text",text:{body:"COTAR"}}),/Não há cotação disponível/);
});
