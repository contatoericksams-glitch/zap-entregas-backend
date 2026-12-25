const vm=require("node:vm"),fs=require("node:fs"),assert=require("node:assert/strict");
let doc;const nodes=new Map();class El{constructor(){this.hidden=false;this.disabled=false;this.textContent="";this.value="";this.children=[];this.events={};this.attrs={};}addEventListener(k,f){(this.events[k]??=[]).push(f)}dispatch(k,props={}){for(const f of this.events[k]??[])f({preventDefault(){},...props});}setAttribute(k,v){this.attrs[k]=v;}removeAttribute(k){delete this.attrs[k];}replaceChildren(...n){this.children=n;}append(...n){this.children.push(...n);}focus(){doc.activeElement=this;}scrollIntoView(){} }
function get(k){if(!nodes.has(k))nodes.set(k,new El());return nodes.get(k);}
doc={getElementById:get,querySelector:get,querySelectorAll:()=>[],createElement:()=>new El(),activeElement:null,hidden:false};
const calls=[];let acked=false;
const fetcher=async(url,opt)=>{let action=url.split("/passageiro/api/")[1];calls.push(action);let data;
 if(action==="config")data={accountConfigured:true};
 else if(action==="session")data={session:"fixture",routesConfigured:true,accountConfigured:true};
 else if(action==="account/send")data={sent:true};
 else if(action==="account/verify")data={authenticated:true};
 else if(action==="account/recover")data={found:true,quoteId:"fixture-quote",status:"accepted",fareCents:1000};
 else if(action==="account/status")data={status:"accepted",paymentConfirmed:false,checkoutAvailable:acked};
 else if(action==="account/card")data={name:"Motorista Sintético",vehicle:"Carro Sintético",plate:"XXX0000",photo:"data:image/jpeg;base64,YWJj",proof:"fixture-proof"};
 else if(action==="account/ack"){acked=true;data={acknowledged:true};}
 else if(action==="account/checkout")data={checkoutUrl:"https://www.mercadopago.com.br/checkout/v1/redirect?order_id=fixture"};
 else if(action==="account/cancel")data={status:"payment_review"};
 else throw Error("unexpected "+action);
 return {ok:true,json:async()=>data};
};
vm.runInNewContext(fs.readFileSync("public/passageiro/app.js","utf8"),{document:doc,window:{isSecureContext:true,addEventListener(){},confirm:()=>true},navigator:{},matchMedia:()=>({matches:false}),fetch:fetcher,AbortController,Intl,URL,console,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){}});
const wait=()=>new Promise(r=>setTimeout(r,0));
(async()=>{await wait();assert.equal(get("open-account").hidden,false);get("open-account").dispatch("click");await wait();get("account-email").value="fixture@example.test";get("account-send").dispatch("click");await wait();get("account-code").value="123456";get("account-verify").dispatch("click");await wait();await wait();assert.match(get("driver-identity").textContent,/Motorista Sintético/);
assert.equal(get("driver-ack").disabled,true);get("driver-photo").onload();assert.equal(get("driver-ack").disabled,false);get("driver-ack").dispatch("click");await wait();assert.equal(get("ride-checkout").hidden,false);get("ride-checkout").dispatch("click");await wait();assert.match(get("checkout-link").children[0].href,/mercadopago/);
get("ride-cancel").dispatch("click");await wait();assert.match(get("ride-state").textContent,/pagamento ou a viagem precisa/);
assert.ok(!calls.includes("autocomplete")&&!calls.includes("quote"));console.log("PASS: PWA UI recovery from fresh session, OTP, actual card display+photo load before ack, checkout link, cancellation uncertain, zero Google search.");
})().catch(e=>{console.error(e);process.exitCode=1});
