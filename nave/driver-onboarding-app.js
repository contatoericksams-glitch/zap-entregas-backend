"use strict";
const $=id=>document.getElementById(id);
const api="/api/motorista/inscricao/";
const panels=["start","whatsapp","phone-step","email-step","pending","authorized","activated","ended"];
let current="new",busy=false,serial=0,phoneChallengeId=null;
const displayError=e=>e.status===429?"Muitas tentativas. Aguarde antes de continuar.":e.status===409?"Não foi possível continuar. Confirme a situação com a Central, especialmente se já tinha cadastro ou veículo registrado.":e.status===401?"Código não confirmado. Revise e tente novamente.":e.status===400?"Revise os dados informados.":e.status===404?"A inscrição está temporariamente fechada. Nenhum cadastro foi liberado.":"A etapa está temporariamente indisponível. Não faça outro cadastro; atualize a situação.";
function message(s){$("notice").textContent=s||"";}
async function request(endpoint,body){
  const r=await fetch(api+endpoint,{method:body?"POST":"GET",headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined,cache:"no-store",credentials:"same-origin",signal:AbortSignal.timeout(25000)});
  if(!r.ok)throw Object.assign(Error("onboarding"),{status:r.status});
  return r.json();
}
function render(view){
  current=view.status;
  for(const id of panels)$(id).hidden=true;
  $("refresh").hidden=current==="new";
  switch(current){
    case "new": $("start").hidden=false;break;
    case "awaiting_whatsapp":
      if(view.phoneOtp){
        $("phone-step").hidden=false;$("phone-ready").hidden=!view.phoneOtpAvailable;$("phone-unavailable").hidden=Boolean(view.phoneOtpAvailable);
        phoneChallengeId=view.phoneChallengeId||null;$("phone-verify-form").hidden=!phoneChallengeId;break;
      }
      $("whatsapp").hidden=false;
      if(typeof view.whatsappUrl==="string"&&/^https:\/\/wa\.me\/55\d{10,11}\?text=CADASTRO%20MOTORISTA%20[A-Za-z0-9_-]{22}$/.test(view.whatsappUrl))$("wa-link").href=view.whatsappUrl;
      else $("wa-link").removeAttribute("href");
      break;
    case "awaiting_email":
      $("email-step").hidden=false;$("email-available").hidden=!view.emailAvailable;$("email-unavailable").hidden=Boolean(view.emailAvailable);break;
    case "awaiting_admin":$("pending").hidden=false;break;
    case "authorized":case "invite_issued":$("authorized").hidden=false;break;
    case "activated":$("activated").hidden=false;break;
    case "expired":case "challenge_expired":case "rejected":$("ended").hidden=false;break;
    default:message("Não foi possível identificar a etapa. Atualize a página.");
  }
}
async function refresh(){
  if(busy)return;const seq=++serial;
  try{const view=await request("status");if(seq===serial&&!busy)render(view);}
  catch(e){if(seq===serial)message(displayError(e));}
}
async function perform(button,fn){
  if(busy)return;busy=true;serial++;button.disabled=true;message("");
  try{await fn();}
  catch(e){message(displayError(e));}
  finally{busy=false;button.disabled=false;}
}
$("start-form").addEventListener("submit",e=>{
  e.preventDefault();const form=e.currentTarget,button=form.querySelector("button");
  perform(button,async()=>{
    const response=await request("iniciar",{name:$("name").value,email:$("email").value,make:$("make").value,model:$("model").value,plate:$("plate").value,year:Number($("year").value),electric:$("electric").checked,consent:$("consent").checked});
    if(response.status!=="new")form.reset();render(response);
  });
});
$("phone-send-form").addEventListener("submit",e=>{
  e.preventDefault();const button=e.currentTarget.querySelector("button");
  perform(button,async()=>{
    const r=await request("telefone/enviar",{phone:$("phone-number").value,consent:$("phone-consent").checked});
    phoneChallengeId=r.challengeId;$("phone-verify-form").hidden=false;
    message("Código solicitado pelo WhatsApp. Digite os seis números aqui. Não responda à mensagem.");
  });
});
$("phone-verify-form").addEventListener("submit",e=>{
  e.preventDefault();const button=e.currentTarget.querySelector("button"),code=$("phone-otp").value;$("phone-otp").value="";
  perform(button,async()=>render(await request("telefone/verificar",{id:phoneChallengeId,code})));
});
$("send-email").addEventListener("click",()=>perform($("send-email"),async()=>{
  await request("email/enviar",{});message("Código solicitado. Abra seu e-mail e confira também a pasta de spam. Aguarde antes de solicitar outro.");
}));
$("email-form").addEventListener("submit",e=>{
  e.preventDefault();const button=e.currentTarget.querySelector("button"),code=$("otp").value;$("otp").value="";
  perform(button,async()=>render(await request("email/verificar",{code})));
});
$("create-pin").addEventListener("click",()=>perform($("create-pin"),async()=>{
  const d=await request("convite",{});
  if(!/^\/motorista\/#ativar=[A-Za-z0-9_-]{43}$/.test(d.location||""))throw Error("invalid invitation");
  location.replace(d.location);
}));
$("restart").addEventListener("click",()=>perform($("restart"),async()=>render(await request("reiniciar",{}))));
$("confirm-wa").addEventListener("click",refresh);$("refresh").addEventListener("click",refresh);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
setInterval(()=>{if(!document.hidden&&["awaiting_whatsapp","awaiting_admin"].includes(current))refresh();},10000);
refresh();
