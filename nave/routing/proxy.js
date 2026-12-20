"use strict";
const http=require("node:http");
const {timingSafeEqual}=require("node:crypto");
const {spawn}=require("node:child_process");

const validPin=(lng,lat)=>lng>=-54.10&&lng<=-53.56&&lat>=-24.91&&lat<=-24.58;
function authorized(header,secret) {
  const actual=Buffer.from(String(header||"")),expected=Buffer.from("Bearer "+secret);
  return actual.length===expected.length&&timingSafeEqual(actual,expected);
}

function createGateway({secret, upstream=fetch, origin="http://127.0.0.1:5099"}={}) {
  if(typeof secret!=="string"||secret.length<32) throw Error("Missing route gateway credential");
  let busy=0;
  return http.createServer(async(req,res)=>{
    const finish=(status,data)=>{res.writeHead(status,{"Cache-Control":"no-store","Content-Type":"application/json"});res.end(JSON.stringify(data));};
    if(req.method!=="GET") return finish(405,{error:"method"});
    if(req.url==="/healthz") {
      try{
        const p=await upstream(origin+"/route/v1/driving/-53.750312,-24.734245;-53.759739,-24.734871?overview=false&steps=false&radiuses=80;80", {signal:AbortSignal.timeout(1500)});
        const probe=await p.json(), route=probe.routes?.[0];
        const ok=p.ok&&probe?.code==="Ok"&&Number.isFinite(route?.distance)&&route.distance>100&&Number.isFinite(route?.duration)&&route.duration>15;
        return finish(ok?200:503,{ready:ok});
      }catch{return finish(503,{ready:false});}
    }
    if(!authorized(req.headers.authorization,secret)) return finish(403,{error:"forbidden"});
    const coords=req.url.split("?")[0].match(/^\/route\/v1\/driving\/(-?\d{1,3}(?:\.\d{1,9})?),(-?\d{1,3}(?:\.\d{1,9})?);(-?\d{1,3}(?:\.\d{1,9})?),(-?\d{1,3}(?:\.\d{1,9})?)$/);
    if(!coords || !validPin(+coords[1],+coords[2]) || !validPin(+coords[3],+coords[4])) return finish(422,{error:"outside_routing_envelope"});
    if(busy>=4)return finish(429,{error:"busy"});
    busy++;
    try{
      const route=await upstream(origin+coords[0]+"?overview=false&steps=false&alternatives=false&radiuses=80;80",{signal:AbortSignal.timeout(4500)});
      const body=await route.json(),first=body.routes?.[0];
      if(!route.ok||body.code!=="Ok"||!Number.isFinite(first?.distance)||!Number.isFinite(first?.duration)||
        body.waypoints?.length!==2||body.waypoints.some(w=>!Number.isFinite(w.distance)||w.distance>80)) return finish(422,{error:"no_nearby_road_route"});
      return finish(200,{code:"Ok",routes:[{distance:first.distance,duration:first.duration}]});
    }catch{return finish(503,{error:"unavailable"});}
    finally{busy--;}
  });
}
if(require.main===module){
  const server=createGateway({secret:process.env.NAVE_ROUTING_TOKEN});
  const osrm=spawn("osrm-routed",["--algorithm","mld","--ip","127.0.0.1","--port","5099","--threads","1","/routing-data/nave.osrm"],{stdio:["ignore","pipe","pipe"]});
  osrm.on("error",()=>{console.error("Route engine start failed");process.exit(1);});
  // Observe startup only; never retain later request output or coordinates.
  let startup="", listening=false;
  for (const stream of [osrm.stdout,osrm.stderr]) stream.on("data",chunk=>{
    if(!listening){startup=(startup+chunk.toString()).slice(-2300);if(/running and waiting for requests|listening/i.test(startup)) listening=true;}
  });
  osrm.on("exit",(code,signal)=>{console.error("Route engine exited",code,signal,listening?"":startup);process.exit(1);});
  const stop=()=>{osrm.kill("SIGTERM");server.close(()=>process.exit(0));};
  process.on("SIGTERM",stop);process.on("SIGINT",stop);
  server.listen(Number(process.env.PORT||10000),"0.0.0.0");
}
module.exports={createGateway};
