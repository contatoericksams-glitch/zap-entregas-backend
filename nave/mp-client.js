"use strict";
const crypto=require("node:crypto");
const money = n => {
  if(!Number.isSafeInteger(n)||n<=0||n>1000000) throw Error("invalid amount");
  return (n/100).toFixed(2);
};
const cents=s=>{
  if(typeof s!=="string"||!/^\d{1,8}(?:\.\d{1,2})?$/.test(s)) return null;
  const [a,b=""]=s.split(".");
  return Number(a)*100+Number(b.padEnd(2,"0"));
};
const emailValid=e=>typeof e==="string" && e.length<=128 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e);
const orderId=id=>typeof id==="string"&&/^ORD(?:TST)?[A-Z0-9]{15,50}$/.test(id);
function methodConfig(available,allowCard=false,choice=null) {
  if(!Array.isArray(available))throw Error("payment methods unavailable");
  const allowed=m=>(choice!=="CARD"&&m.id==="pix"&&m.payment_type_id==="bank_transfer")||(choice!=="PIX"&&allowCard&&["credit_card","debit_card"].includes(m.payment_type_id));
  if(!available.some(allowed))throw Error("selected payment method unavailable");
  const known=available.filter(m=>typeof m.id==="string"&&typeof m.payment_type_id==="string");
  const allowedTypes=new Set(known.filter(allowed).map(m=>m.payment_type_id));
  const types=[...new Set(known.filter(m=>!allowed(m)&&!allowedTypes.has(m.payment_type_id)).map(m=>m.payment_type_id==="digital_wallet"?"wallet":m.payment_type_id))];
  const ids=known.filter(m=>!allowed(m)&&allowedTypes.has(m.payment_type_id)).map(m=>m.id);
  // Mercado Pago saldo in account and wallets can also appear only in hosted checkout.
  for(const type of ["account_money","wallet"])if(!types.includes(type))types.push(type);
  return {not_allowed_types:types,not_allowed_ids:ids,max_installments:1};
}
function orderBody({reference,amount,email,allowCard=false,available,choice=null}) {
  if(typeof reference!=="string"||!/^nave-(?:sandbox|ride)-[a-z0-9-]{8,100}$/.test(reference)||!emailValid(email))throw Error("invalid order inputs");
  return {type:"online",processing_mode:"manual",total_amount:money(amount),external_reference:reference,
    payer:{email},description:"Corrida NAVE Mobilidade - Primeira Classe",
    items:[{title:"Corrida NAVE Primeira Classe",unit_price:money(amount),quantity:1}],
    expiration_time:"PT30M",config:{payment_method:methodConfig(available,allowCard,choice),online:{retries:{allowed:false}}}};
}
function safeCheckout(url,id) {
  try {const u=new URL(url);return u.protocol==="https:"&&u.hostname==="www.mercadopago.com.br"&&u.pathname==="/checkout/v1/redirect"&&u.searchParams.get("order_id")===id?u.href:null;}catch{return null;}
}
function makeClient(token,fetcher=fetch) {
  if(typeof token!=="string"||!token.trim())throw Error("missing credential");
  const request=async(path,method="GET",body,key)=>{
    const resp=await fetcher("https://api.mercadopago.com"+path,{method,headers:{Authorization:"Bearer "+token,Accept:"application/json",...(body?{"Content-Type":"application/json","X-Idempotency-Key":key}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(10000)});
    if(!resp.ok)throw Object.assign(Error("provider rejected request"),{httpStatus:resp.status});
    return resp.json();
  };
  return {
    methods:()=>request("/v1/payment_methods"),
    me:()=>request("/users/me"),
    create:(params,key)=>request("/v1/orders","POST",orderBody(params),key),
    sandboxCreate:(params,key)=>{
      if(!params.reference.startsWith("nave-sandbox-")||!emailValid(params.email))throw Error("sandbox parameters");
      // This isolated unpaid probe never uses a ride or sends a checkout link. Test credentials only.
      return request("/v1/orders","POST",{type:"online",processing_mode:"manual",total_amount:money(params.amount),external_reference:params.reference,payer:{email:params.email},
        items:[{title:"NAVE - validação de integração",unit_price:money(params.amount),quantity:1}],expiration_time:"PT30M"},key);
    },
    get:id=>{if(!orderId(id))throw Error("invalid order id");return request("/v1/orders/"+id);}
  };
}
function inspectCreated(raw,{reference,amount,test,expectedApp}) {
  if(!orderId(raw?.id)||raw.id.startsWith("ORDTST")!==test||raw.type!=="online"||raw.processing_mode!=="manual"||
    raw.external_reference!==reference||cents(raw.total_amount)!==amount||raw.currency!=="BRL"||
    (expectedApp&&String(raw.integration_data?.application_id)!==expectedApp)||!raw.user_id||!raw.integration_data?.application_id)
    throw Error("provider order identity mismatch");
  const url=safeCheckout(raw.checkout_url,raw.id);
  if(!url)throw Error("missing valid checkout");
  return {id:raw.id,url,userId:String(raw.user_id),appId:String(raw.integration_data.application_id)};
}
function classify(raw,stored,allowCard=false) {
  if(!raw||raw.id!==stored.mp_order_id||raw.id.startsWith("ORDTST")||raw.type!=="online"||
    raw.processing_mode!=="manual"||raw.external_reference!==stored.external_reference||
    raw.currency!=="BRL"||String(raw.user_id)!==stored.mp_user_id||String(raw.integration_data?.application_id)!==stored.mp_app_id||
    cents(raw.total_amount)!==Number(stored.amount_cents))return {kind:"review"};
  if(["refunded","charged_back","canceled","expired","failed"].includes(raw.status))return {kind:raw.status};
  if(raw.status!=="processed"||raw.status_detail!=="accredited")return {kind:"pending"};
  const p=raw.transactions?.payments;
  if(!Array.isArray(p)||p.length!==1||cents(raw.total_paid_amount)!==Number(stored.amount_cents))return {kind:"review"};
  const tx=p[0],m=tx.payment_method;
  const method=m?.id==="pix"&&m?.type==="bank_transfer"?"PIX":allowCard&&["credit_card","debit_card"].includes(m?.type)?"CARD":null;
  if(!method||(stored.payment_choice && method!==stored.payment_choice)||tx.status!=="processed"||tx.status_detail!=="accredited"||cents(tx.paid_amount)!==Number(stored.amount_cents)||
    cents(tx.amount)!==Number(stored.amount_cents)||typeof tx.id!=="string"||!/^PAY[A-Z0-9]{15,50}$/.test(tx.id)||
    (method==="CARD"&&m.installments!==1)||raw.transactions?.chargebacks?.length||raw.transactions?.refunds?.length)
    return {kind:"review"};
  return {kind:"paid",method,reference:"MP:"+tx.id,amount:Number(stored.amount_cents)};
}
function verifySignature({signature,requestId,dataId,secret}) {
  if(!secret||typeof signature!=="string"||typeof requestId!=="string"||!orderId(dataId))return false;
  const kv=Object.fromEntries(signature.split(",").map(x=>x.trim().split("=")));
  if(!/^\d{10,16}$/.test(kv.ts||"")||!/^\w{64}$/.test(kv.v1||""))return false;
  const expected=crypto.createHmac("sha256",secret).update("id:"+dataId.toLowerCase()+";request-id:"+requestId+";ts:"+kv.ts+";").digest("hex");
  return /^[0-9a-f]{64}$/i.test(kv.v1)&&crypto.timingSafeEqual(Buffer.from(expected,"hex"),Buffer.from(kv.v1,"hex"));
}
module.exports={money,cents,emailValid,orderId,makeClient,inspectCreated,classify,verifySignature,orderBody};
