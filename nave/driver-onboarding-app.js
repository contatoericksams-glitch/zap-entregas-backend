"use strict";
const $=id=>document.getElementById(id);
const api="/api/motorista/inscricao/";
const panels=["start","whatsapp","email-step","wa-renew","wa-unavailable","contact-verified","pending","authorized","activated","ended"];
let current="new",busy=false,serial=0,selfPin=false;
const displayError=e=>e.status===429?"Muitas tentativas. Aguarde antes de continuar.":e.status===409?"Não foi possível continuar. Confirme a situação com a Central, especialmente se já tinha cadastro ou veículo registrado.":e.status===401?"Código não confirmado. Revise e tente novamente.":e.status===400?"Revise os dados informados.":e.status===404?"A inscrição está temporariamente fechada. Nenhum cadastro foi liberado.":"A etapa está temporariamente indisponível. Não faça outro cadastro; atualize a situação.";
function message(s){$("notice").textContent=s||"";}
async function request(endpoint,body){
  const r=await fetch(api+endpoint,{method:body?"POST":"GET",headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined,cache:"no-store",credentials:"same-origin",signal:AbortSignal.timeout(25000)});
  if(!r.ok)throw Object.assign(Error("onboarding"),{status:r.status});
  return r.json();
}
function render(view){
  current=view.status;selfPin=Boolean(view.selfPin);
  $("hero-intro").textContent=selfPin?"Cadastre seu veículo e confirme seu e-mail e WhatsApp. Depois crie seu PIN e envie documentos neste navegador. A Central analisará tudo ao final; você ainda não pode receber corridas.":"Cadastre seu contato e veículo elétrico. Confirme o e-mail e o número pelo WhatsApp oficial e aguarde a autorização independente do convite. Só depois você cria o PIN e envia documentos.";
  for(const id of panels)$(id).hidden=true;
  $("refresh").hidden=current==="new";
  switch(current){
    case "new": $("start").hidden=false;$("phone-field").hidden=!view.emailFirst;$("phone").required=Boolean(view.emailFirst);break;
    case "awaiting_whatsapp":
      $("whatsapp").hidden=false;
      if(typeof view.whatsappUrl==="string"&&/^https:\/\/wa\.me\/55\d{10,11}\?text=CADASTRO%20MOTORISTA%20[A-Za-z0-9_-]{22}$/.test(view.whatsappUrl))$("wa-link").href=view.whatsappUrl;
      else $("wa-link").removeAttribute("href");
      break;
    case "awaiting_email_first":
    case "awaiting_email":
      $("email-heading").textContent=current==="awaiting_email_first"?"Confirme seu e-mail":"WhatsApp confirmado";
      $("email-intro").textContent=current==="awaiting_email_first"?"Confirme seu e-mail com o código recebido para registrar a pré-inscrição. Depois confirme seu WhatsApp. Nenhum acesso a corridas será liberado.":"Seu contato está registrado. Precisamos verificar o e-mail antes da análise do convite.";
      $("email-step").hidden=false;$("email-available").hidden=!view.emailAvailable;$("email-unavailable").hidden=Boolean(view.emailAvailable);break;
    case "whatsapp_renew":$("wa-renew").hidden=false;break;
    case "whatsapp_unavailable":$("wa-unavailable").hidden=false;break;
    case "contact_verified":$("contact-verified").hidden=false;$("contact-intro").textContent=selfPin?"Seu e-mail e WhatsApp estão confirmados. Crie seu PIN e envie os documentos para a análise final. Ainda não é possível receber corridas.":"Seu e-mail e WhatsApp estão confirmados. Continue para registrar o cadastro pendente de análise pela Central. Ainda não é possível receber corridas.";$("finish-contact").textContent=selfPin?"Criar PIN e enviar documentos":"Concluir inscrição";break;
    case "awaiting_admin":$("pending").hidden=false;break;
    case "ready_to_pin":case "authorized":case "invite_issued":$("authorized").hidden=false;$("pin-heading").textContent=current==="ready_to_pin"?"Crie seu PIN":"Acesso ao cadastro disponível";break;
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
    const response=await request("iniciar",{name:$("name").value,email:$("email").value,phone:$("phone").value,make:$("make").value,model:$("model").value,plate:$("plate").value,year:Number($("year").value),electric:$("electric").checked,consent:$("consent").checked});
    if(response.status!=="new")form.reset();render(response);
  });
});
$("send-email").addEventListener("click",()=>perform($("send-email"),async()=>{
  await request("email/enviar",{});message("Código solicitado. Abra seu e-mail e confira também a pasta de spam. Aguarde antes de solicitar outro.");
}));
$("email-form").addEventListener("submit",e=>{
  e.preventDefault();const button=e.currentTarget.querySelector("button"),code=$("otp").value;$("otp").value="";
  perform(button,async()=>render(await request("email/verificar",{code})));
});
$("renew-wa").addEventListener("click",()=>perform($("renew-wa"),async()=>render(await request("telefone/renovar",{}))));
$("finish-contact").addEventListener("click",()=>perform($("finish-contact"),async()=>{const view=await request("concluir-contato",{});render(view);if(view.status==="ready_to_pin")await createPin();}));
async function createPin(){
  const d=await request("convite",{});
  if(!/^\/motorista\/#ativar=[A-Za-z0-9_-]{43}$/.test(d.location||""))throw Error("invalid invitation");
  location.replace(d.location);
}
$("create-pin").addEventListener("click",()=>perform($("create-pin"),createPin));
$("restart").addEventListener("click",()=>perform($("restart"),async()=>render(await request("reiniciar",{}))));
$("confirm-wa").addEventListener("click",refresh);$("refresh").addEventListener("click",refresh);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
setInterval(()=>{if(!document.hidden&&["awaiting_whatsapp","awaiting_admin","whatsapp_unavailable"].includes(current))refresh();},10000);
refresh();
