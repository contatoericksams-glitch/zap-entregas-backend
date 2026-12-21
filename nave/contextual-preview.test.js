"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
const {createFullAiPilot}=require("./full-ai-pilot");
const owner="10000000000";
const started=Date.UTC(2026,11,20,20);
function fixture(){
 let i=0,at=started,providerCalls=0;
 const messages=[];
 const handle=createFullAiPilot({now:()=>at,env:{NAVE_FULL_AI_TEST:"true",NAVE_AI_CONTEXTUAL_PREVIEW:"true",NAVE_AI_TEST_WA_ID:owner,NAVE_AI_TEST_EXPIRES_AT:new Date(started+60000).toISOString(),OPENAI_API_KEY:"synthetic"},fetcher:()=>{providerCalls++;throw Error("External access unavailable");}});
 return {messages,advance:()=>at+=61000,calls:()=>providerCalls,async say(text,{sender=owner,id=String(++i)}={}){
  const consumed=await handle("+"+sender,{id,type:"text",text:{body:text}},async body=>messages.push(body));
  return consumed?messages.at(-1):null;
 }};
}
test("street lookup, two places together, correction and one confirmation through arrival",async()=>{
 const f=fixture();
 const start=await f.say("Boa tarde, quero ir da Rua Barão do Rio Branco 2526 Centro Toledo pro Max Atacadista");
 assert.match(start,/Boa tarde! Embarque:.*2526.*Centro, Toledo/);
 assert.match(start,/Destino: Max Atacadista/);
 assert.doesNotMatch(start,/R\$|Rafael|responda/i);
 const clarified=await f.say("Troca pra Prefeitura");
 assert.match(clarified,/embarque ou o destino/);
 const correction=await f.say("Na verdade, pro Poupatempo");
 assert.match(correction,/Embarque:.*2526.*Centro, Toledo/);
 assert.match(correction,/Destino: Poupatempo.*2451/);
 assert.doesNotMatch(correction,/Max Atacadista|R\$/);
 assert.match(await f.say("Isso mesmo"),/R\$ 14,00/);
 assert.doesNotMatch(await f.say("Pode chamar?"),/Rafael/);
 assert.match(await f.say("Manda vir"),/Rafael aceitou/);
 assert.doesNotMatch(await f.say("Rafael chegou?"),/A sua nave chegou/);
 assert.match(await f.say("Rafael chegou"),/A sua nave chegou\. Rafael/);
 assert.equal(f.calls(),0);
});
test("natural alternatives preserve role order; unknown address not invented",async()=>{
 for(const opener of ["Me pega na Rodoviária e me leva pro Max Atacadista","Quero ir ao Max, saindo da Rodoviária","Tô na Rodoviária, quero ir pro Max","Me pega na Rodoviária mas troca o destino pro Max"]){
   const f=fixture();
   assert.match(await f.say(opener),/Embarque: Rodoviária[^\n]+\nDestino: Max/);
   const body=await f.say("troca só o embarque pra Rua Barão do Rio Branco 999999 Toledo");
   assert.match(body,/Não achei esse número/);
   assert.match(body,/Destino mantido: Max/);
   assert.doesNotMatch(await f.say("Sim"),/R\$/);
 }
});
test("single-route preview is private, duplicate id does not send twice, expiry falls through",async()=>{
 const f=fixture();
 assert.equal(await f.say("boa tarde",{sender:"10000000001"}),null);
 assert.match(await f.say("Boa tarde!",{id:"duplicate"}),/Boa tarde!/);
 await f.say("Boa tarde!",{id:"duplicate"});
 assert.equal(f.messages.length,1);
 f.advance();
 assert.equal(await f.say("oi"),null);
});
test("real API shape at greeting, external payload carries no identifiers or typed address, output cannot claim an arrival",async()=>{
 const out=[], calls=[];
 const handle=createFullAiPilot({now:()=>started,env:{NAVE_FULL_AI_TEST:"true",NAVE_AI_CONTEXTUAL_PREVIEW:"true",NAVE_AI_CONTEXTUAL_MODEL:"true",NAVE_AI_TEST_WA_ID:owner,NAVE_AI_TEST_EXPIRES_AT:new Date(started+60000).toISOString(),OPENAI_API_KEY:"synthetic"},logger:{info(){},warn(){}},fetcher:async(url,opts)=>{
  assert.equal(url,"https://api.openai.com/v1/responses");
  assert.doesNotMatch(opts.body,/Barão|Branco|2526|10000000000|example.com/i);
  const payload=JSON.parse(opts.body);
  assert.equal(payload.store,false);calls.push(payload);
  const action={action:"none",pickup:"NONE",destination:"NONE",ack:calls.length===1?"Boa tarde! Tudo bem por aqui.":"O motorista chegou."};
  return {ok:true,json:async()=>({status:"completed",output:[{role:"assistant",type:"message",content:[{type:"output_text",text:JSON.stringify(action)}]}]})};
 }});
 const run=(id,body)=>handle("+"+owner,{id,type:"text",text:{body}},async msg=>out.push(msg));
 await run("1","Boa tarde! Tudo bem?");
 await run("2","Tô na Rua Barão do Rio Branco 2526 Centro Toledo, quero ir pro Max");
 assert.equal(calls.length,2);
 assert.match(out[0],/Boa tarde! Tudo bem por aqui/);
 assert.match(out[1],/Embarque:.*2526.*\nDestino: Max/);
 assert.doesNotMatch(out[1],/motorista chegou/i);
});
test("dispatch schedules one automatic arrival and cancellation prevents it", async()=>{
 for(const cancel of [false,true]){
 const out=[],timers=[];
 const handle=createFullAiPilot({now:()=>started,schedule:(run,ms)=>{assert.equal(ms,8000);timers.push(run)},env:{
  NAVE_FULL_AI_TEST:"true",NAVE_AI_CONTEXTUAL_PREVIEW:"true",NAVE_AI_CONTEXTUAL_MODEL:"true",NAVE_AI_CONTEXTUAL_AUTO_ARRIVAL:"true",NAVE_AI_TEST_WA_ID:owner,
  NAVE_AI_TEST_EXPIRES_AT:new Date(started+60000).toISOString(),OPENAI_API_KEY:"synthetic",
 },logger:{warn(){}},fetcher:async()=>({ok:false})});
 const run=(id,body)=>handle("+"+owner,{id,type:"text",text:{body}},async msg=>out.push(msg));
 await run("1","Tô na Rodoviária, quero ir pro Max");
 await run("2","Isso mesmo");
 await run("3","Pode chamar");
 await run("3","Pode chamar");
 assert.equal(timers.length,1);
 assert.match(out.at(-1),/Rafael aceitou/);
 if(cancel)await run("4","Cancela a corrida");
 timers[0]();
 await run("5","Oi");
 assert.equal(out.filter(r=>r.includes("A sua nave chegou")).length,cancel?0:1);
 }
});
test("continuous sentence splits the places, a followup bairro updates that leg only",async()=>{
 const f=fixture();
 const msg=await f.say("Estou na rua Barão do Rio Branco 2526 bairro equivocado vou até o max atacadista");
 assert.match(msg,/bairro está diferente/);
 assert.match(msg,/Destino mantido: Max Atacadista/);
 assert.doesNotMatch(msg,/R\$/);
 const fixed=await f.say("Bairro Centro");
 assert.match(fixed,/Embarque:.*2526, Centro/);
 assert.match(fixed,/Destino: Max Atacadista/);
 assert.doesNotMatch(fixed,/R\$/);
 assert.match(await f.say("Isso mesmo"),/R\$ 14,00/);
});
test("clarification belongs to the pending destination when pickup is empty",async()=>{
 const f=fixture();
 const issue=await f.say("Destino: Rua Barão do Rio Branco 2526, bairro equivocado, Toledo");
 assert.match(issue,/^.*Destino:/ms);
 const fixed=await f.say("É no Centro");
 assert.match(fixed,/vamos pra .*2526, Centro.*Onde te pego/);
 assert.doesNotMatch(fixed,/R\$/);
});
test("a WhatsApp location is pickup, preserves destination, and doesn't leak coordinates or assert an unknown address",async()=>{
 const out=[];
 const handle=createFullAiPilot({now:()=>started,env:{NAVE_FULL_AI_TEST:"true",NAVE_AI_CONTEXTUAL_PREVIEW:"true",NAVE_AI_TEST_WA_ID:owner,NAVE_AI_TEST_EXPIRES_AT:new Date(started+60000).toISOString(),OPENAI_API_KEY:"synthetic"}});
 const say=(msg)=>handle("+"+owner,msg,async r=>out.push(r));
 await say({id:"a",type:"text",text:{body:"Quero ir pro Max"}});
 await say({id:"b",type:"location",location:{latitude:-24.700345,longitude:-53.700357,address:"Não use este rótulo sem verificar"}});
 assert.match(out.at(-1),/Embarque: Pino que você compartilhou/);
 assert.match(out.at(-1),/Destino: Max/);
 assert.doesNotMatch(out.at(-1),/24\.700|53\.700|Não use|R\$/);
 await say({id:"c",type:"text",text:{body:"Sim"}});
 assert.match(out.at(-1),/R\$ 14,00/);
});
test("approved preview: one opening question, typed destination, Pix only, separate mock key and timed arrival",async()=>{
 const calls=[],timers=[];
 const handle=createFullAiPilot({now:()=>started,schedule:f=>timers.push(f),env:{
  NAVE_FULL_AI_TEST:"true",NAVE_AI_CONTEXTUAL_PREVIEW:"true",NAVE_AI_CONTEXTUAL_MODEL:"true",NAVE_AI_CONTEXTUAL_PIX_DEMO:"true",NAVE_AI_CONTEXTUAL_AUTO_ARRIVAL:"true",NAVE_AI_TEST_WA_ID:owner,
  NAVE_AI_TEST_EXPIRES_AT:new Date(started+60000).toISOString(),OPENAI_API_KEY:"synthetic",
 },logger:{warn(){}},fetcher:async()=>({ok:false})});
 const run=(id,body)=>handle("+"+owner,{id,type:"text",text:{body}},async msg=>calls.push(msg));
 await run("a","Oi boa tarde preciso de uma corrida");
 assert.match(calls.at(-1),/Em qual endereço você está\?/);
 assert.doesNotMatch(calls.at(-1),/destino/i);
 await run("b","Estou na Rodoviária");
 await run("c","Isso, vou lá pra Churrascaria 4 irmão");
 assert.match(calls.at(-1),/Embarque: Rodoviária.*\nDestino: Churrascaria 4 Irmãos, Rua Minas Gerais, 65/);
 assert.doesNotMatch(calls.at(-1),/R\$/);
 await run("d","Exatamente");
 assert.match(calls.at(-1),/só via Pix/);
 await run("e","Pode ser cartão?");
 assert.doesNotMatch(calls.at(-1),/Rafael|DEMO/);
 await run("f","Pode sim");
 await run("f","Pode sim");
 assert.match(calls.at(-2),/Rafael.*corrida![\s\S]*4,9[\s\S]*Onix prata[\s\S]*DEMO-01/);
 assert.match(calls.at(-1),/NAVE-DEMO-SEM-VALOR[\s\S]*Não faça nenhum pagamento/);
 assert.equal(timers.length,1);
 timers[0]();
 await run("g","Valeu");
 assert.equal(calls.filter(m=>m.includes("A sua nave chegou")).length,1);
});
test("Google fallback only gets public place name and keeps passenger approval",async()=>{
 const ready=Date.UTC(2026,11,20,21);
 const out=[], calls=[];
 const handle=createFullAiPilot({now:()=>ready,env:{NAVE_FULL_AI_TEST:"true",NAVE_AI_CONTEXTUAL_PREVIEW:"true",NAVE_GOOGLE_PLACES_API_KEY:"synthetic-key",NAVE_AI_TEST_WA_ID:owner,NAVE_AI_TEST_EXPIRES_AT:new Date(ready+60000).toISOString(),OPENAI_API_KEY:"synthetic"},logger:{info(){},warn(){}},fetcher:async(url,opts)=>{
   assert.equal(url,"https://places.googleapis.com/v1/places:searchText");
   assert.equal(opts.headers["X-Goog-Api-Key"],"synthetic-key");
   assert.match(opts.headers["X-Goog-FieldMask"],/places\.displayName/);
   const p=JSON.parse(opts.body);
   calls.push(p);
   assert.deepEqual(p,{textQuery:"igreja zosa em Toledo, Paraná, Brasil",languageCode:"pt-BR",regionCode:"BR",pageSize:3});
   assert.doesNotMatch(opts.body,/2526|10000000000|barão/i);
   return {ok:true,json:async()=>({places:[{id:"public-fixture",displayName:{text:"Igreja Zōsa"},formattedAddress:"Av. José João Muraro, 1800 - Jardim Porto Alegre, Toledo - PR, 85906-370, Brasil",googleMapsUri:"https://www.google.com/maps/search/?api=1&query=Igreja+Zosa"}]})};
 }});
 const run=(id,body)=>handle("+"+owner,{id,type:"text",text:{body}},async msg=>out.push(msg));
 await run("a","Me pega na Rodoviária");
 await run("outside","Igreja Zōsa Cascavel");
 assert.equal(calls.length,0);
 assert.doesNotMatch(out.at(-1),/1800|Achei no Google Maps/);
 await run("b","igreja zosa");
 assert.match(out.at(-1),/Igreja Zōsa[^\n]+1800[\s\S]*www.google.com\/maps/);
 assert.doesNotMatch(out.at(-1),/R\$/);
 await run("b","igreja zosa");
 await run("c","É esse mesmo");
 assert.match(out.at(-1),/Embarque: Rodoviária[^\n]+\nDestino: Igreja Zōsa/);
 assert.doesNotMatch(out.at(-1),/R\$/);
 await run("d","Exatamente");
 assert.match(out.at(-1),/R\$ 14,00/);
 assert.equal(calls.length,1);
});
test("Google result must match the typed public name and be within the requested municipality",()=>{
 const {publicQuery,parsePlaces}=require("./public-place-search");
 for(const s of ["Rua Fulano 49","casa da sogra","Igreja Zosa meu telefone 45999999999","Igreja Zosa Rua Maranhão 510"])assert.equal(publicQuery(s),null,s);
 for(const s of ["Igreja Zōsa Cascavel","Igreja Zōsa em Cascavel PR","Igreja Zōsa Marechal Cândido Rondon"])assert.equal(publicQuery(s),null,s);
 assert.equal(publicQuery("Igreja Zōsa Ouro Verde").city,"Ouro Verde do Oeste");
 const q=publicQuery("Igreja Zosa");
 const row={id:"fixture-id",displayName:{text:"Igreja Zōsa"},formattedAddress:"Rua X, 1, Cascavel - PR, Brasil"};
 assert.equal(parsePlaces({places:[row]},q),null);
 const toledo={...row,formattedAddress:"Rua X, 1, Toledo - PR, Brasil"};
 assert.ok(parsePlaces({places:[toledo]},q));
 assert.equal(parsePlaces({places:[toledo]},publicQuery("Igreja Zosa Outra Localidade")),null);
 assert.equal(parsePlaces({places:[{...toledo,displayName:{text:"Outra Igreja"}}]},q),null);
 assert.equal(parsePlaces({places:[toledo,{...toledo,formattedAddress:"Rua Y, 2, Toledo - PR, Brasil"}]},q).options.length,2);
});
test("Google numbered results retain the option for a separate written-address confirmation",async()=>{
 const now=Date.UTC(2026,11,20,21);
 const label="Igreja Zōsa Jardim";
 const place=(name,num)=>({id:"fixture-"+num,displayName:{text:name},formattedAddress:"Av. Exemplo, "+num+", Toledo - PR, Brasil"});
 for(const reply of ["2","Opção 2","A segunda",label,"replace"]){
   let calls=0;
   const out=[];
   const handle=createFullAiPilot({now:()=>now,env:{NAVE_FULL_AI_TEST:"true",NAVE_AI_CONTEXTUAL_PREVIEW:"true",NAVE_GOOGLE_PLACES_API_KEY:"synthetic-key",NAVE_AI_TEST_WA_ID:owner,NAVE_AI_TEST_EXPIRES_AT:new Date(now+60000).toISOString(),OPENAI_API_KEY:"synthetic"},logger:{info(){},warn(){}},fetcher:async()=>{
     calls++;
     return {ok:true,json:async()=>({places:[place("Igreja Zōsa Centro",100),place(label,200)]})};
   }});
   const run=(id,body)=>handle("+"+owner,{id,type:"text",text:{body}},async msg=>out.push(msg));
   await run("a","Me pega na Rodoviária");
   await run("b","igreja zosa");
   assert.match(out.at(-1),/1\. Igreja Zōsa Centro[\s\S]*2\. Igreja Zōsa Jardim/);
   if(reply==="replace"){
     await run("c","Vou pro Max");
     await run("d","2");
     assert.match(out.at(-1),/Destino: Max/);
     assert.doesNotMatch(out.at(-1),/Zōsa/);
   }else{
     await run("c",reply);
     assert.match(out.at(-1),/Igreja Zōsa Jardim[^\n]*200[\s\S]*É esse o destino/);
     assert.doesNotMatch(out.at(-1),/R\$/);
     await run("d","É esse mesmo");
     assert.match(out.at(-1),/Embarque: Rodoviária[\s\S]*Destino: Igreja Zōsa Jardim/);
     assert.doesNotMatch(out.at(-1),/R\$/);
     await run("e","Certinho");
     assert.match(out.at(-1),/R\$ 14,00/);
   }
   assert.equal(calls,1,reply);
 }
});
test("Vamos pra with an extra number asks for written confirmation and preserves pickup",()=>{
 const {contextual}=require("./contextual-preview");
 const s={phase:"intake",hint:{},brandFlow:true};
 contextual(s,"Me pega no Max");
 const address="Rua Barão do Rio Branco 2526";
 const offer=contextual(s,"Vamos pra "+address+" 55.55");
 assert.match(offer,/Veio um número extra[\s\S]*2526[\s\S]*Embarque mantido: Max/);
 assert.doesNotMatch(offer,/55\.55|R\$/);
 assert.equal(s.destination,null);
 assert.match(contextual(s,"É esse mesmo"),/Embarque: Max[\s\S]*Destino: .*2526/);
 assert.equal(s.phase,"intake");
 assert.match(contextual(s,"Certinho"),/R\$ 14,00/);
});
test("Google first checks both a locally known place and a written street number, then waits for confirmation",async()=>{
 const now=Date.UTC(2026,11,21,1);
 const calls=[],out=[];
 const handle=createFullAiPilot({now:()=>now,env:{NAVE_FULL_AI_TEST:"true",NAVE_AI_CONTEXTUAL_PREVIEW:"true",NAVE_GOOGLE_PLACES_FIRST:"true",NAVE_GOOGLE_PLACES_API_KEY:"synthetic-key",NAVE_AI_TEST_WA_ID:owner,NAVE_AI_TEST_EXPIRES_AT:new Date(now+60000).toISOString(),OPENAI_API_KEY:"synthetic"},logger:{info(){},warn(){}},fetcher:async(url,{body})=>{
   calls.push({url,query:JSON.parse(body).textQuery});
   const address=calls.length===1;
   return {ok:true,json:async()=>({places:[address?
       {id:"synthetic-address",displayName:{text:"Endereço 2526"},addressComponents:[{types:["route"],longText:"Rua Barão do Rio Branco"},{types:["street_number"],longText:"2526"},{types:["locality"],longText:"Toledo"}],formattedAddress:"Rua Barão do Rio Branco, 2526, Toledo - PR, Brasil"}:
       {id:"synthetic-max",displayName:{text:"Max Atacadista"},formattedAddress:"Avenida Exemplo, 4022, Toledo - PR, Brasil"}
   ]})};
 }});
 const run=(id,body)=>handle("+"+owner,{id,type:"text",text:{body}},async msg=>out.push(msg));
 await run("a","Boa tarde");
 await run("b","Me pega na Rua Barão do Rio Branco 2526 e me leva pro Max");
 assert.deepEqual(calls.map(c=>c.query),["barao do rio branco 2526 em Toledo, Paraná, Brasil","max em Toledo, Paraná, Brasil"]);
 assert.ok(calls.every(c=>c.url==="https://places.googleapis.com/v1/places:searchText"));
 assert.match(out.at(-1),/Embarque: Rua Barão do Rio Branco, 2526[^\n]+\nDestino: Max Atacadista · Avenida Exemplo[\s\S]*Google Maps \(embarque\)[\s\S]*Google Maps \(destino\)/);
 assert.doesNotMatch(out.at(-1),/R\$/);
 await run("c","Certinho");
 assert.match(out.at(-1),/R\$ 14,00/);
 assert.equal(calls.length,2);
});
test("Google numbered address requires exact street and number in the requested city",()=>{
 const {addressQuery,parsePlaces}=require("./public-place-search");
 for(const input of ["Rua Exemplo 123 55.55","Rua Exemplo","Rua Exemplo 123 apartamento 4","Rua Exemplo 123 Cascavel"])assert.equal(addressQuery(input),null,input);
 const query=addressQuery("Rua Exemplo 123");
 assert.equal(query.number,"123");
 const row={id:"address-fixture",displayName:{text:"Casa não necessária na resposta"},formattedAddress:"R. Exemplo, 123, Toledo - PR, Brasil",addressComponents:[{types:["route"],longText:"R. Exemplo"},{types:["street_number"],longText:"123"}]};
 assert.match(parsePlaces({places:[row]},query).label,/^R\. Exemplo, 123/);
 assert.match(parsePlaces({places:[{...row,addressComponents:row.addressComponents.slice(0,1)}]},query).label,/123/);
 assert.equal(parsePlaces({places:[{...row,addressComponents:[row.addressComponents[0],{types:["street_number"],longText:"125"}]}]},query).streetOnly.number,"123");
 assert.equal(parsePlaces({places:[{...row,formattedAddress:row.formattedAddress.replace("Toledo","Cascavel")}]},query),null);
});

test("Google address tolerates avenue versus street and a missing number is not accepted",()=>{
 const {addressQuery,parsePlaces}=require("./public-place-search");
 const {preferGooglePlaces}=require("./contextual-preview");
 const q=addressQuery("Av. Nossa Senhora dos Passos 233");
 assert.equal(q.name,"nossa senhora dos passos 233");
 const row={id:"address-fixture",formattedAddress:"Rua Nossa Sra. dos Passos, 233 - Toledo - PR, Brasil",addressComponents:[{types:["locality"],longText:"Toledo"},{types:["route"],longText:"Rua Nossa Sra. dos Passos"},{types:["street_number"],longText:"233"}]};
 assert.match(parsePlaces({places:[row]},q).label,/233/);
 const inaccurate=parsePlaces({places:[{...row,formattedAddress:row.formattedAddress.replace("233","240"),addressComponents:row.addressComponents.slice(0,2)}]},q);
 assert.equal(inaccurate.streetOnly.number,"233");
 const s={phase:"intake",ask:"destination",pickup:"Rodoviária",hint:{destination:"unknown"}};
 const text=preferGooglePlaces(s,[{role:"destination",place:inaccurate,value:"unknown"}]);
 assert.match(text,/não confirmei o nº 233[\s\S]*Embarque mantido/);
 assert.equal(s.destination,undefined);
});
test("A partial street gets numbered Google suggestions, then independently confirms the street number", async()=>{
 const now=Date.UTC(2026,11,21,1);
 const calls=[],out=[];
 const prediction=(main,context,placeId)=>({placePrediction:{types:["route"],placeId,structuredFormat:{mainText:{text:main},secondaryText:{text:context}}}});
 const handle=createFullAiPilot({now:()=>now,env:{NAVE_FULL_AI_TEST:"true",NAVE_AI_CONTEXTUAL_PREVIEW:"true",NAVE_GOOGLE_PLACES_FIRST:"true",NAVE_GOOGLE_PLACES_AUTOCOMPLETE:"true",NAVE_AI_CONTEXTUAL_PIX_DEMO:"true",NAVE_GOOGLE_PLACES_API_KEY:"synthetic-key",NAVE_AI_TEST_WA_ID:owner,NAVE_AI_TEST_EXPIRES_AT:new Date(now+60000).toISOString(),OPENAI_API_KEY:"synthetic"},logger:{info(){},warn(){}},fetcher:async(url,{body})=>{
   calls.push({url,query:JSON.parse(body)});
   if(url.endsWith("places:autocomplete"))return {ok:true,json:async()=>({suggestions:[prediction("Rua Bosque Fictício","Cascavel - PR, Brasil","no-other-city"),prediction("Rua Bosque Fictício","Toledo - PR, Brasil","confirmed-fixture")]})};
   return {ok:true,json:async()=>({places:[{id:"confirmed-fixture",addressComponents:[{longText:"Bosque Fictício",types:["route"]},{longText:"510",types:["street_number"]}],formattedAddress:"Rua Bosque Fictício, 510, Toledo - PR, Brasil"}]})};
 }});
 const run=(id,body)=>handle("+"+owner,{id,type:"text",text:{body}},async msg=>out.push(msg));
 await run("a","Rua Bosque Fic");
 assert.equal(calls.length,1);
 assert.match(calls[0].url,/places:autocomplete$/);
 assert.match(out.at(-1),/Google Maps:[\s\S]*1\. Rua Bosque Fictício/);
 assert.doesNotMatch(out.at(-1),/Cascavel|R\$/);
 await run("b","1");
 assert.match(out.at(-1),/Qual é o número/);
 assert.equal(calls.length,1);
 await run("c","510");
 assert.equal(calls.length,2);
 assert.match(calls[1].url,/places:searchText$/);
 assert.match(out.at(-1),/510[^\n]+É aí que te pego/);
 assert.doesNotMatch(out.at(-1),/R\$/);
});
