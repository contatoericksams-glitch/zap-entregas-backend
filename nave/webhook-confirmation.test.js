"use strict";

// Run the unchanged webhook and WhatsApp serializer with synthetic adapters only.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {createHmac}=require("node:crypto");
const vm=require("node:vm");
const {createPassengerFlow}=require("./flow");

function memoryDb() {
  const tables=new Map([["nave_ride_categories",["eco","confort","executive","navegator"].map(code=>({code,title:code,electric_only:true,visible_in_preview:true,booking_enabled:false}))]]);
  let next=0;
  return {tables,from(name) {
    if(!tables.has(name))tables.set(name,[]);
    const rows=tables.get(name);
    let method="read", input, conflict, one=false; const filters=[];
    return {
      select(){return this}, order(){return this}, limit(){return this}, abortSignal(){return this},
      single(){one=true;return this},maybeSingle(){one=true;return this},
      eq(k,v){filters.push(x=>x[k]===v);return this},
      insert(x){method="insert";input=x;return this},
      upsert(x, opts){method="upsert";input=x;conflict=opts;return this},
      update(x){method="update";input=x;return this},
      then(resolve,reject){return Promise.resolve().then(()=>{
        let result=rows.filter(x=>filters.every(f=>f(x)));
        if(method==="update")result.forEach(x=>Object.assign(x,input));
        if(method==="insert" || method==="upsert"){
          const key=conflict?.onConflict || (name.endsWith("message_events")?"meta_message_id":null);
          const old=key&&rows.find(x=>x[key]===input[key]);
          if(old&&method==="insert")return {error:{code:"23505"}};
          if(old&&!conflict.ignoreDuplicates)Object.assign(old,input);
          if(!old)rows.push({id:"fixture-"+(++next),updated_at:new Date().toISOString(),...input});
          result=old?(conflict.ignoreDuplicates?[]:[old]):[rows.at(-1)];
        }
        return {data:one?(result[0]?{...result[0]}:null):result.map(x=>({...x})),error:null};
      }).then(resolve,reject)}
    };
  }};
}
test("webhook: sends two pin cards, deduplicates delivery and quotes only confirmed short routes",async()=>{
  const db=memoryDb(), outgoing=[], routes=[], handlers=new Map();
  let n=0,distance=45100,duration=600;
  const express=Object.assign(()=>({use(){},get(k,h){handlers.set("GET "+k,h)},post(k,h){handlers.set("POST "+k,h)},listen(){}}),{static(){},json(){}});
  const secret="local-only-test-secret";
  const testWaba="100000000001", testPhoneId="100000000002", testRecipient="10000000000";
  const project="abcdefghijklmnopqrst";
  const fixtureEnv={META_APP_SECRET:secret,META_PHONE_NUMBER_ID:testPhoneId,META_ACCESS_TOKEN:"test-only",WA_VERIFY_TOKEN:"test-verify",SUPABASE_URL:"https://"+project+".supabase.co",SUPABASE_SERVICE_ROLE_KEY:"fixture",NAVE_LAB_WABA_ID:testWaba,NAVE_LAB_PHONE_ID:testPhoneId,NAVE_LAB_RECIPIENT:testRecipient,NAVE_LAB_SUPABASE_REF:project,NAVE_LIVE_QUOTE:"true",NAVE_PRIVATE_OSRM_URL:"https://router.example",NAVE_ROUTING_TOKEN:"fixture-only-not-secret"};
  const mocks={express,"@supabase/supabase-js":{createClient:()=>db},"./driver_pilot":{createDriverPilot:()=>({handleDriverMessage:async()=>null})},"./flow":{createPassengerFlow:(supabase,onQuote)=>createPassengerFlow(supabase,{routeFor:async(a,b)=>{routes.push([a,b]);return {distance,duration}}})}};
  vm.runInNewContext(readFileSync(join(__dirname,"server.js"),"utf8"),{
    __dirname,Buffer,URL,AbortSignal,console,process:{env:fixtureEnv},
    require:(id)=>Object.hasOwn(mocks,id)?mocks[id]:require(id),
    fetch:async(url,opts)=>{assert.ok(url.endsWith("/"+testPhoneId+"/messages"));outgoing.push(JSON.parse(opts.body));return {ok:true,status:200}},
  });
  await new Promise(resolve=>setImmediate(resolve));
  const run=async(msg,{id="test-"+(++n),channel=testPhoneId,waba=testWaba,from=testRecipient}={})=>{
    let answer;
    const body={entry:[{id:waba,changes:[{value:{metadata:{phone_number_id:channel},messages:[{from,id,...msg}]}}]}]};
    const rawBody=Buffer.from(JSON.stringify(body));
    const sig="sha256="+createHmac("sha256",secret).update(rawBody).digest("hex");
    await handlers.get("POST /webhook")({body,rawBody,get:()=>sig},{sendStatus:x=>{answer=x}});
    assert.equal(answer,200);
    return outgoing.at(-1);
  };
  const txt=body=>({type:"text",text:{body}});
  const point=(latitude,longitude)=>({type:"location",location:{latitude,longitude}});
  const button=id=>({type:"interactive",interactive:{button_reply:{id}}});
  const verifyPin=()=>{assert.deepEqual(outgoing.slice(-1).map(x=>x.type),["interactive"]);return outgoing.at(-1).interactive.action.buttons.map(x=>x.reply)};
  await run(txt("1"),{channel:"other-channel"});
  assert.equal(outgoing.length,0);
  assert.equal(db.tables.has("nave_wa_contacts"),false);
  await run(txt("1"));
  assert.match((await run(txt("Av. Maripá 2334"))).text.body,/não confirmei o número no mapa/);
  assert.match((await run(txt("2334"))).text.body,/Agora só falta o pino/);
  assert.equal(routes.length,0);
  const pickupResponse=await run(point(-24.724,-53.742),{id:"test-pickup"});
  assert.match(pickupResponse.interactive.body.text,/Endereço informado por você: Av\. Maripá 2334/);
  const [pickup]=verifyPin();
  const count=outgoing.length;
  await run(point(-24.724,-53.742),{id:"test-pickup"});
  assert.equal(outgoing.length,count);
  assert.match((await run(button(pickup.id))).text.body,/Embarque confirmado/);
  const streets=await run(txt("Avenida Mari"));
  assert.match(streets.text.body, /Avenida Maripá/);
  const options=await run(txt("Primato"));
  assert.equal(options.type,"interactive");
  assert.match(options.interactive.body.text,/Primato/);
  assert.ok(options.interactive.action.buttons.length<=3);
  const chosen=await run(button(options.interactive.action.buttons[0].reply.id));
  if(chosen.type==="interactive") { assert.match(chosen.interactive.body.text,/Confirme o destino/); await run(button(chosen.interactive.action.buttons[1].reply.id)); }
  else { assert.match(chosen.text.body,/endereço do destino/i); assert.doesNotMatch(chosen.text.body,/pino/i); }
  assert.equal(routes.length,0);
  const remote=await run(txt("Morbeh supermercado"));
  assert.match(remote.interactive.body.text,/Rua dos Pioneiros/);
  assert.match(remote.interactive.body.text,/entrada não verificada/);
  assert.equal(routes.length,0);
  await run(button(remote.interactive.action.buttons[1].reply.id));
  // With no verified catalog pin, a named place cannot lead directly to a fare.
  const unverified=await run(txt("UPA Toledo"));
  assert.match(unverified.text.body,/endereço do destino.*Nenhuma tarifa foi calculada/is);
  assert.doesNotMatch(unverified.text.body,/pino/i);
  assert.equal(routes.length,0);
  assert.equal(db.tables.get("nave_wa_ride_requests")[0].destination_lat??null,null);
  const gps=await run(point(-24.732,-53.752));
  assert.match(gps.text.body,/Digite o endereço do destino/);
  const terminal=await run(txt("Rodoviária de Toledo"));
  assert.match(terminal.interactive.body.text,/Rua Barão do Rio Branco, 2526/);
  assert.match(terminal.interactive.body.text,/entrada não verificada/);
  const [destination,correct]=verifyPin();
  assert.deepEqual([destination.title,correct.title],["Confirmar","Corrigir"]);
  assert.equal(routes.length,0);
  const blocked=await run(button(destination.id));
  assert.match(blocked.text.body,/45,1 km.*Não vou calcular tarifa/s);
  assert.equal(db.tables.get("nave_wa_ride_requests")[0].route_distance_m,null);
  await run(button(correct.id));
  await run(txt("Morbeh supermercado"));
  const [replacement]=verifyPin();
  assert.match((await run(button(destination.id))).text.body,/mais recente/);
  assert.equal(routes.length,1);
  distance=3915;duration=300;
  const quote=await run(button(replacement.id));
  assert.match(quote.text.body,/Primeira Classe.*3,9 km.*5 min.*10,96/s);
  const row=db.tables.get("nave_wa_ride_requests")[0];
  assert.ok(row.pickup_confirmed_at&&row.destination_confirmed_at);
  assert.match(quote.text.body,/Nenhuma corrida foi reservada/);
  assert.equal(row.status,"draft");
  assert.equal(db.tables.has("nave_wa_driver_offers"),false);
  assert.equal(row.fare_quote_cents,1096);
  assert.equal(row.quote_is_test_only,true);
});


test("official signed webhook routes one full AI test without any database writes or dispatcher requests",async()=>{
  const db=memoryDb(), outgoing=[], modelCalls=[], handlers=new Map();
  const express=Object.assign(()=>({use(){},get(k,h){handlers.set("GET "+k,h)},post(k,h){handlers.set("POST "+k,h)},listen(){}}),{static(){},json(){}});
  const sender="10000000003", phoneId="10000000004", secret="synthetic-local-test";
  const fixtureEnv={META_APP_SECRET:secret,META_PHONE_NUMBER_ID:phoneId,META_ACCESS_TOKEN:"synthetic",WA_VERIFY_TOKEN:"synthetic",SUPABASE_URL:"https://synthetic.invalid",SUPABASE_SERVICE_ROLE_KEY:"synthetic",NAVE_FULL_AI_TEST:"true",NAVE_AI_TEST_WA_ID:sender,NAVE_AI_TEST_EXPIRES_AT:new Date(Date.now()+60000).toISOString(),OPENAI_API_KEY:"synthetic"};
  let normalDriver=0,normalPassenger=0, n=0;
  const mocks={express,"@supabase/supabase-js":{createClient:()=>db},"./driver_pilot":{createDriverPilot:()=>({handleDriverMessage:async()=>{normalDriver++;return null;}})},"./flow":{createPassengerFlow:()=>async()=>{normalPassenger++;return "regular";}}};
  vm.runInNewContext(readFileSync(join(__dirname,"server.js"),"utf8"),{
    __dirname,Buffer,URL,AbortSignal,console,process:{env:fixtureEnv},
    require:(id)=>Object.hasOwn(mocks,id)?mocks[id]:require(id),
    fetch:async(url,opts)=>{
      const body=JSON.parse(opts.body);
      if(url==="https://api.openai.com/v1/responses"){
        const request=JSON.parse(body.input[1].content);
        modelCalls.push(request);
        assert.doesNotMatch(request.sentence,/10000000003|Rodoviária|Poupatempo|Max|Cirne|4022|2451|2526/i);
        const intent=request.stage==="quote"?"CLARIFY":Object.keys(request.responseOptions).at(-1);
        return {ok:true,json:async()=>({status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify({intent,response:request.responseOptions[intent][0]})}]}]})};

      }
      assert.match(url,new RegExp("/"+phoneId+"/messages$"));
      outgoing.push(body);
      return {ok:true};
    },
  });
  const run=async(msg,{from=sender,phone=phoneId,sigValid=true,id="ai-"+(++n)}={})=>{
    let status;
    const body={entry:[{id:"synthetic",changes:[{value:{metadata:{phone_number_id:phone},messages:[{from,id,type:"text",text:{body:msg}}]}}]}]};
    const rawBody=Buffer.from(JSON.stringify(body));
    const sig="sha256="+createHmac("sha256",secret).update(rawBody).digest("hex");
    await handlers.get("POST /webhook")({body,rawBody,get:()=>sigValid?sig:"invalid"},{sendStatus:x=>{status=x}});
    return status;
  };
  assert.equal(await run("TESTE IA",{sigValid:false}),403);
  assert.equal(await run("TESTE IA",{phone:"10000000005"}),200);
  assert.equal(outgoing.length,0);
  assert.equal(modelCalls.length,0);
  assert.equal(await run("Quero ir pra o Max atacadista",{id:"synthetic-start"}),200);
  assert.equal(await run("Quero ir pra o Max atacadista",{id:"synthetic-start"}),200);
  for(const msg of ["Boa tarde, tudo bem?","sim","Rodoviária","sim","chamar motorista","chegou","iniciar corrida","finalizar"]) assert.equal(await run(msg),200,msg);
  assert.equal(normalDriver,0);
  assert.equal(normalPassenger,0);
  assert.equal(modelCalls.length,9);
  assert.equal(outgoing.length,9);
  assert.match(outgoing[1].text.body,/Boa tarde!.*Destino: Max Atacadista/);
  assert.match(outgoing[0].text.body,/Avenida Ministro Cirne Lima, 4022, Jardim Tocantins, Toledo/);
  assert.ok(outgoing.every(msg=>msg.to===sender&&msg.text.body.startsWith("*SIMULAÇÃO NAVE*")));
  assert.equal(outgoing.filter(msg=>msg.text.body.startsWith("*SIMULAÇÃO NAVE* · IA")).length,8);
  const simulatedDispatch=outgoing.find(msg=>/aceitação do motorista foram simuladas/.test(msg.text.body));
  assert.match(simulatedDispatch.text.body,/resposta local/);
  assert.match(outgoing.at(-1).text.body,/nada foi cobrado/);
  assert.equal(db.tables.size,1);
  await run("Quero ir pra o Max atacadista",{from:"10000000009"});
  assert.equal(outgoing.at(-1).text.body,"regular");
  assert.equal(normalDriver,1);
  assert.equal(normalPassenger,1);
  assert.equal(modelCalls.length,9);
});
