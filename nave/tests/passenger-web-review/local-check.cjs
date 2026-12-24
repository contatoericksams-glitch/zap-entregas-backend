const assert=require("node:assert/strict");
const http=require("node:http"),fs=require("node:fs"),path=require("node:path");

const {mountPassengerPlaces}=require("../../passenger-places");
let port,provider=[],daily=0,allow=true;
const env={NAVE_PASSENGER_PWA:"true",NAVE_GOOGLE_PLACES_API_KEY:"fixture-only",NAVE_PASSENGER_SESSION_SECRET:"fixture-not-production"+"0".repeat(32),NAVE_GOOGLE_ROUTES_LOOKUP:"true"};
const handlers=new Map();
const app={post:(name,handler)=>handlers.set(name,handler)};
const db={rpc:(name,args)=>({abortSignal:async()=>{assert.equal(name,"nave_reserve_passenger_google_call");assert.equal(args.p_cap,300);daily++;return {data:allow,error:null}}})};
const components=(city,number)=>[{types:["country"],shortText:"BR"},{types:["administrative_area_level_1"],shortText:"PR"},{types:["administrative_area_level_2"],longText:city},{types:["route"],longText:"Rua Sintética"},{types:["sublocality_level_1"],longText:"Bairro Exemplo"},...(number?[{types:["street_number"],longText:number}]:[])];
const result=(id,title,subtitle,types=["street_address"])=>({placePrediction:{placeId:id,structuredFormat:{mainText:{text:title},secondaryText:{text:subtitle}},types}});
const response=data=>({ok:true,status:200,json:async()=>data});
const fetcher=async(url,opts)=>{
 provider.push({url,opts});
 if(url.includes("autocomplete")){
   const b=JSON.parse(opts.body);assert.equal(b.languageCode,"pt-BR");assert.ok(b.sessionToken.length<=36);
   if(b.input==="rua sant")return response({suggestions:[result("fixture-street","Rua Sintética","Bairro Exemplo, Toledo - PR",["route"]),result("fixture-picked","Rua Sintética, 123","Bairro Exemplo, Toledo - PR"),result("fixture-other","Rua Sintética, 200","Outro Bairro, Toledo - PR"),result("fixture-far","Rua Sintética, 500","Curitiba - PR")]});
   if(b.input.includes("Sintética"))return response({suggestions:[result("fixture-picked","Rua Sintética, 123","Bairro Exemplo, Toledo - PR")]});
   return response({suggestions:[result("fixture-destination","Local Sintético","Centro, Toledo - PR",["establishment"])]});
 }
 if(url.includes("/v1/places/")){
   const u=new URL(url),id=u.pathname.split("/").at(-1);assert.ok(u.searchParams.get("sessionToken"));
   return response({id,formattedAddress:id==="fixture-street"?"Rua Sintética, Toledo - PR":id==="fixture-destination"?"Rua Exemplo, 456 - Centro, Toledo - PR":"Rua Sintética, 123 - Bairro Exemplo, Toledo - PR",addressComponents:components("Toledo",id==="fixture-street"?null:id==="fixture-destination"?"456":"123"),types:id==="fixture-street"?["route"]:["street_address"]});
 }
 if(url.includes("computeRoutes")){
  const b=JSON.parse(opts.body);assert.deepEqual(b.origin,{placeId:"fixture-picked"});assert.deepEqual(b.destination,{placeId:"fixture-destination"});
  return response({routes:[{distanceMeters:3000,duration:"600s"}]});
 }
 throw Error("unexpected provider");
};
const server=http.createServer(async(req,res)=>{
 const base=new URL(req.url,"http://localhost");
 if(handlers.has(base.pathname)&&req.method==="POST"){
  let body="";for await(const chunk of req)body+=chunk;let code=200;
  const q={body:JSON.parse(body),get:name=>req.headers[name.toLowerCase()],is:v=>req.headers["content-type"]?.includes(v),ip:req.socket.remoteAddress};
  const r={status(c){code=c;return this},set(k,v){res.setHeader(k,v);return this},json(v){res.writeHead(code,{"Content-Type":"application/json"});res.end(JSON.stringify(v));}};
  await handlers.get(base.pathname)(q,r);return;
 }
 if(base.pathname.startsWith("/passageiro/")){
  const suffix=base.pathname.slice("/passageiro/".length)||"index.html";
  if(!/^[\w.-]+$/.test(suffix)){res.writeHead(404);return res.end();}
  const filename=path.join(__dirname,"../../public/passageiro",suffix);
  if(!fs.existsSync(filename)){res.writeHead(404);return res.end();}
  const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".png":"image/png",".webmanifest":"application/manifest+json"}[path.extname(filename)];
  res.writeHead(200,{"Content-Type":mime});return res.end(fs.readFileSync(filename));
 }
 res.writeHead(404);res.end();
});
(async()=>{
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));port=server.address().port;const origin="http://127.0.0.1:"+port;env.NAVE_PASSENGER_ORIGIN=origin;mountPassengerPlaces(app,db,{env,fetcher,logger:{info(){},warn(){}}});
 const post=async(path,body,originOverride=origin)=>{
   const r=await fetch(origin+"/passageiro/api/"+path,{method:"POST",headers:{"Content-Type":"application/json",Origin:originOverride},body:JSON.stringify(body)});
   return {status:r.status,data:await r.json()};
 };
 try{
  const first=await post("session",{});assert.equal(first.status,200);const session=first.data.session;
  const auto=await post("autocomplete",{session,field:"pickup",input:"rua sant",sequence:1});assert.equal(auto.status,200);assert.equal(auto.data.suggestions.length,3);
  assert.equal(auto.data.suggestions[1].subtitle,"Bairro Exemplo, Toledo - PR");
  assert.equal((await post("select",{session,field:"pickup",id:"fixture-far",sequence:1})).status,409);
  const street=await post("select",{session,field:"pickup",id:"fixture-street",sequence:1});assert.equal(street.status,200);assert.equal(street.data.requiresNumber,true);
  assert.equal((await post("select",{session,field:"pickup",id:"fixture-picked",sequence:1})).status,409);
  const a=await post("autocomplete",{session,field:"pickup",input:"Rua Sintética 123",sequence:2,reset:true});assert.equal(a.status,200);
  const selected=await post("select",{session,field:"pickup",id:"fixture-picked",sequence:2});assert.equal(selected.status,200);assert.equal(selected.data.address,"Rua Sintética, 123 - Bairro Exemplo, Toledo - PR");
  const dest=await post("autocomplete",{session,field:"destination",input:"Local Sintético",sequence:1});assert.equal(dest.status,200);
  const chosen=await post("select",{session,field:"destination",id:"fixture-destination",sequence:1});assert.equal(chosen.status,200);
  const quote=await post("quote",{session,pickup:selected.data.revision,destination:chosen.data.revision});assert.equal(quote.status,200);assert.equal(quote.data.fareCents,1045);assert.equal(quote.data.rideRequestAvailable,false);
  const calls=provider.filter(x=>x.url.includes("autocomplete"));assert.notEqual(JSON.parse(calls[0].opts.body).sessionToken,JSON.parse(calls[1].opts.body).sessionToken);assert.notEqual(JSON.parse(calls[1].opts.body).sessionToken,JSON.parse(calls[2].opts.body).sessionToken);
  assert.equal(daily,provider.length);
  await post("autocomplete",{session,field:"pickup",input:"rua sant",sequence:3,reset:true});
  assert.equal((await post("quote",{session,pickup:selected.data.revision,destination:chosen.data.revision})).status,422);
  allow=false;const before=provider.length;assert.equal((await post("autocomplete",{session,field:"pickup",input:"rua santa",sequence:4})).status,429);assert.equal(provider.length,before);
  assert.equal((await post("session",{},"https://evil.example")).status,403);
  assert.equal((await post("quote",{session:"forged",pickup:"x",destination:"y"})).status,401);
  const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,"../../public/passageiro/manifest.webmanifest"),"utf8"));assert.equal(manifest.scope,"/passageiro/");assert.equal(manifest.display,"standalone");assert.equal(manifest.icons.length,2);
  const page=await fetch(origin+"/passageiro/");assert.equal(page.status,200);assert.match(await page.text(),/role="combobox"/);
  const sw=await fetch(origin+"/passageiro/sw.js");assert.match(await sw.text(),/req.method!=="GET"/);
  console.log("PASS: HTTP PWA routes, autocomplete rua sant, exact details, route-only number prompt, distinct session tokens, two confirmed IDs, quote, stale invalidation, persistent-cap denial without provider, origin/signature, manifest/SW shell checks.");
 } finally {server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
