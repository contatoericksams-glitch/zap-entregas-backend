"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {createGateway}=require("./proxy");
test("requires private credential, restricts pins and rejects inaccurate snaps",async t=>{
 const secret="test-credential-only-not-a-real-key-001";
 let calls=0,snap=40;
 const app=createGateway({secret,upstream:async(url)=>{
   calls++;
   assert.match(url,/127\.0\.0\.1:5099.*radiuses=80;80/);
   return {ok:true,json:async()=>({code:"Ok",routes:[{distance:3915,duration:300}],waypoints:[{distance:snap},{distance:snap}]})};
 }});
 await new Promise(r=>app.listen(0,"127.0.0.1",r)); t.after(()=>app.close());
 const base="http://127.0.0.1:"+app.address().port;
 const path="/route/v1/driving/-53.743,-24.725;-53.756,-24.733";
 const headers={Authorization:"Bearer "+secret};
 assert.equal((await fetch(base+path)).status,403);
 assert.equal((await fetch(base+"/route/v1/driving/-53.743,-24.725;-54.7,-24.733",{headers})).status,422);
 assert.equal(calls,0);
 assert.deepEqual(await (await fetch(base+path,{headers})).json(),{code:"Ok",routes:[{distance:3915,duration:300}]});
 snap=90;
 assert.equal((await fetch(base+path,{headers})).status,422);
});
