"use strict";
const $=id=>document.getElementById(id);
const api="/central/api/";
let tab="motoristas",page=0,more=false,busy=false,currentDriver=null,serial=0;
let dashboardSession=null;
const recoveryParams=new URLSearchParams(location.search);let recoveryCode=recoveryParams.get("code");const recoveryError=recoveryParams.has("error")||recoveryParams.has("error_code");
if(location.search||location.hash)history.replaceState(null,"","/central/");
const stateLabels={
  pending:"Pendente",under_review:"Em revisão",approved:"Aprovado documentalmente",rejected:"Rejeitado",
  awaiting_whatsapp:"Aguardando WhatsApp",awaiting_email:"Aguardando e-mail",awaiting_admin:"Aguardando convite da Central",ready_to_pin:"Pode criar PIN e enviar documentos",authorized:"Convite autorizado",invite_issued:"Convite emitido",
  suspended:"Suspenso",expired:"Expirado",inactive:"Inativo",dispatching:"Buscando motorista",
  accepted:"Aceita",arriving:"Chegada ao embarque",in_progress:"Em andamento",completed:"Concluída",
  cancelled:"Cancelada",canceled:"Cancelada",draft:"Rascunho",quoted:"Cotada",paid:"Pagamento registrado",
  failed:"Falhou",refunded:"Reembolsado",charged_back:"Contestação",review:"Revisão necessária",
  processing:"Processando",reversed:"Estornado",delivered:"Entregue",sent:"Enviado",pending_retry:"Aguardando reenvio"
};
const money=c=>Number.isFinite(Number(c))&&c!==null&&c!==undefined?(Number(c)/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"}):"—";
const date=v=>v?new Date(v).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"}):"—";
const label=v=>v?stateLabels[v]||v:"—";
function el(tag,value,cls){const x=document.createElement(tag);if(value!=null)x.textContent=String(value);if(cls)x.className=cls;return x;}
function say(msg,ok=false){$("notice").textContent=msg;$("notice").classList.toggle("notice-ok",ok);}
function control(text,action,klass="quiet"){const b=el("button",text,klass);b.type="button";b.addEventListener("click",action);return b;}
function statusText(error){return error.status===401?"Sessão inválida ou código incorreto.":error.status===403?"Acesso não autorizado.":error.status===429?"Limite de tentativas. Aguarde antes de tentar de novo.":error.status===409?"Não foi possível registrar a revisão. Confira os requisitos e atualize.":error.status===404?"Central ou registro indisponível.":"Não foi possível concluir a operação. Tente novamente.";}
async function request(url,{body,method=body?"POST":"GET"}={}){
  const r=await fetch(api+url,{method,headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined,cache:"no-store",credentials:"same-origin",signal:AbortSignal.timeout(25000)});
  if(!r.ok)throw Object.assign(Error("central"),{status:r.status});
  return r.json();
}
function clearSensitive(){ $("totp-secret").textContent="";$("secret-box").hidden=true;$("enrollment-code").value="";$("totp").value="";$("password").value="";$("reset-central-password").value="";$("reset-central-confirm").value="";$("reset-central-totp").value="";$("factor").replaceChildren(); }
function showLogin(){
  clearIncident();$("incident-box").hidden=true;
  serial++;
  clearSensitive();dashboardSession=null;currentDriver=null;
  $("login").hidden=false;$("recover-central").hidden=true;$("reset-central").hidden=true;$("mfa").hidden=true;$("dashboard").hidden=true;$("logout").hidden=true;
  $("results").replaceChildren();$("detail").hidden=true;$("driver-heading").textContent="Revisão documental";$("driver-info").textContent="";$("documents").replaceChildren();$("vehicles").replaceChildren();$("driver-decision").replaceChildren();
}
function showFactors(data){
  clearSensitive();$("login").hidden=true;$("mfa").hidden=false;
  $("enroll").hidden=!data.enrollmentRequired;$("enroll-form").hidden=false;$("verify-form").hidden=data.enrollmentRequired;
  $("factor-label").hidden=false;
  if(!data.enrollmentRequired)for(const f of data.factors){
    const o=el("option",f.label);o.value=f.id;$("factor").append(o);
  }
}
async function authenticated(data){
  dashboardSession=data;clearSensitive();
  $("login").hidden=true;$("mfa").hidden=true;$("dashboard").hidden=false;$("logout").hidden=false;
  $("dispatch-state").textContent=data.dispatchEnabled?"Despacho configurado":"Despacho desativado";
  $("dispatch-state").className="pill "+(data.dispatchEnabled?"ok":"warn");
  $("credential-state").textContent=data.platformCredentialVerified?"Credenciamento registrado":"Credenciamento não confirmado";
  $("credential-state").className="pill "+(data.platformCredentialVerified?"ok":"warn");
  for(const b of $("tabs").querySelectorAll("button[data-tab]"))b.hidden=Boolean(data.temporary&&b.dataset.tab!=="inscricoes");
  $("temporary-guard").hidden=!data.temporary;
  tab=data.temporary?"inscricoes":"motoristas";page=0;await loadTab();
}
$("login-form").addEventListener("submit",async ev=>{
  ev.preventDefault();const form=ev.currentTarget,button=form.querySelector("button");button.disabled=true;
  const email=$("email").value.trim(),password=$("password").value; $("password").value="";
  try{const data=await request("entrar",{body:{email,password}});say("");if(data.temporary)await authenticated(await request("sessao"));else showFactors(data);}
  catch(e){say(statusText(e));}finally{button.disabled=false;}
});
$("forgot-central").addEventListener("click",()=>{
  showLogin();$("login").hidden=true;$("recover-central").hidden=false;$("recover-central-email").value=$("email").value;say("");
});
$("recover-central-back").addEventListener("click",()=>{showLogin();say("");});
$("reset-central-back").addEventListener("click",()=>{recoveryCode=null;showLogin();say("");});
$("recover-central-form").addEventListener("submit",async e=>{
  e.preventDefault();const button=e.currentTarget.querySelector("button");button.disabled=true;
  try{await request("senha/recuperar",{body:{email:$("recover-central-email").value.trim()}});say("Se o e-mail estiver habilitado, o link chegará. Confira o spam e abra no mesmo navegador.",true);}
  catch(err){say(statusText(err));}finally{button.disabled=false;}
});
$("reset-central-form").addEventListener("submit",async e=>{
  e.preventDefault();const button=e.currentTarget.querySelector("button"),password=$("reset-central-password").value,confirm=$("reset-central-confirm").value,totp=$("reset-central-totp").value;
  if(password!==confirm||password.length<12||new TextEncoder().encode(password).length>72){say("As senhas devem coincidir e ter de 12 a 72 bytes.");return;}
  if(totp&&!/^\d{6}$/.test(totp)){say("Digite os seis dígitos atuais do autenticador.");return;}
  button.disabled=true;$("reset-central-password").value="";$("reset-central-confirm").value="";$("reset-central-totp").value="";
  try{await request("senha/redefinir",{body:{code:recoveryCode,password,totp}});recoveryCode=null;showLogin();say("Senha redefinida. Entre novamente; o autenticador permanece obrigatório fora do acesso temporário autorizado.",true);}
  catch(err){recoveryCode=null;showLogin();say(err.status===409?"Há mais de um autenticador ou nenhum disponível. Contate o responsável pela conta.":err.status===422?"O provedor não autorizou a troca. Solicite novo link ou contate o responsável pela conta.":"Código não confirmado ou link inválido. Solicite um novo link neste navegador e use o código atual do autenticador.");}finally{button.disabled=false;}
});
$("enroll-form").addEventListener("submit",async ev=>{
  ev.preventDefault();const button=ev.currentTarget.querySelector("button");button.disabled=true;
  const enrollmentCode=$("enrollment-code").value;$("enrollment-code").value="";
  try{
    const data=await request("mfa/configurar",{body:{enrollmentCode}});
    $("totp-secret").textContent=data.secret;$("secret-box").hidden=false;$("enroll-form").hidden=true;
    const opt=el("option","Novo autenticador");opt.value=data.factorId;$("factor").replaceChildren(opt);
    $("factor-label").hidden=true;$("verify-form").hidden=false;say("");
  }catch(e){say(statusText(e));}finally{button.disabled=false;}
});
$("verify-form").addEventListener("submit",async ev=>{
  ev.preventDefault();const button=ev.currentTarget.querySelector("button");button.disabled=true;
  const code=$("totp").value;$("totp").value="";
  try{await request("mfa/verificar",{body:{factorId:$("factor").value,code}});say("");await authenticated(await request("sessao"));}
  catch(e){say(statusText(e));if(e.status===429||(e.status===403)){showLogin();}}
  finally{button.disabled=false;}
});
async function logout(){
  clearSensitive();
  try{await request("sair",{body:{}});showLogin();say("Sessão encerrada.",true);}
  catch(e){showLogin();say("O painel local foi fechado, mas o encerramento no servidor não pôde ser confirmado. Feche o navegador se estiver em um dispositivo compartilhado.");}
}
$("cancel").addEventListener("click",logout);$("logout").addEventListener("click",logout);
$("tabs").addEventListener("click",e=>{
  const target=e.target.closest("button[data-tab]");if(!target)return;
  tab=target.dataset.tab;page=0;currentDriver=null;$("detail").hidden=true;loadTab();
});
$("refresh").addEventListener("click",()=>loadTab());
$("prev").addEventListener("click",()=>{if(page>0){page--;loadTab();}});
$("next").addEventListener("click",()=>{if(more){page++;loadTab();}});
$("close-detail").addEventListener("click",()=>{$("detail").hidden=true;currentDriver=null;});

const tabMeta={
  motoristas:["Motoristas","Cadastros reais da base NAVE. A decisão sobre cada arquivo depende da conferência humana e revisão independente."],
  inscricoes:["Inscrições e PIN","Acompanhe as provas de contato e o envio de documentos. O PIN permite apenas acesso ao cadastro pendente; não comprova identidade documental, não aprova motorista nem libera corridas."],
  corridas:["Corridas, pagamentos e repasses","Somente corridas comerciais registradas. Não são exibidos endereços ou mensagens dos passageiros. Confirmado significa conciliação registrada no sistema, não comprovante enviado pelo cliente. O repasse é apenas acompanhamento de valores brutos; não há transferência nem cálculo de comissão aqui."],
  auditoria:["Histórico de revisão","Mudanças de estado registradas pela base, com identificador do responsável e data/hora."],
  "taxa-zero":["Taxa zero do dia","As vagas do dia são calculadas uma vez e ficam registradas. Desligar o programa faz todos pagarem 15% na hora. Mudar vagas ou horas vale para o próximo cálculo, não reabre o dia já gravado."]
};
function recordTitle(name,detail,status,action){
  const box=el("article",null,"record"), line=el("div",null,"row"), left=el("div");
  left.append(el("h3",name),el("small",detail));line.append(left);
  if(status!=null)line.append(el("span",label(status),"pill"));if(action)line.append(action);
  box.append(line);return box;
}
function driverRow(row){
  return recordTitle(row.display_name+" · "+(row.driver_code||"Sem código"),
    "Enviado em "+date(row.submitted_at)+(row.own?" · Seu próprio cadastro (somente leitura)":""),
    row.status,control("Abrir revisão",()=>openDriver(row.user_id)));
}

function inscriptionRow(row){
  const box=recordTitle(row.full_name,"Inscrição "+date(row.created_at)+" · "+row.email_masked+" · "+row.phone_masked,row.status);
  if(row.pre_registration)box.append(el("small","Pré-inscrição: e-mail confirmado. Telefone declarado ainda não confirmado; sem autorização de PIN."));
  box.append(el("small","WhatsApp: "+(row.whatsapp_verified?"número confirmado":"pendente")+" · E-mail: "+(row.email_verified?"confirmado":"pendente")));
  if(row.reviewed_at)box.append(el("small","Decisão "+date(row.reviewed_at)+" · Responsável "+row.reviewed_by));
  if(row.own)box.append(el("small","Seu próprio cadastro: somente outro responsável pode autorizar convite."));
  if(!row.own&&row.status==="awaiting_admin"&&row.whatsapp_verified&&row.email_verified){
    const actions=el("div",null,"actions");
    const confirmation=el("div",null,"card");confirmation.hidden=true;
    const text=el("p"),feedback=el("p",null,"muted");feedback.setAttribute("role","status");
    const confirm=control("Confirmar decisão",()=>reviewInscription(row.id,confirmation.dataset.decision,{confirmation,confirm,cancel,feedback}),"primary");
    const cancel=control("Cancelar",()=>{confirmation.hidden=true;feedback.textContent="";},"quiet");
    const ask=(decision,button)=>{
      if(busy||!dashboardSession)return;
      confirmation.dataset.decision=decision;
      text.textContent=decision==="authorized"?"Autorizar SOMENTE o convite de dispositivo para envio posterior de documentos? Conferi os dados e os contatos verificados. A aprovação documental do motorista permanece pendente.":"Rejeitar este convite de dispositivo? Esta decisão será registrada.";
      feedback.textContent="";confirmation.hidden=false;confirm.disabled=false;cancel.disabled=false;confirm.focus();
      button.setAttribute("aria-expanded","true");
    };
    const authorize=control("Autorizar criação do PIN",()=>ask("authorized",authorize),"primary");
    authorize.setAttribute("aria-expanded","false");actions.append(authorize);
    if(!dashboardSession?.temporary){const reject=control("Rejeitar convite",()=>ask("rejected",reject),"quiet negative");reject.setAttribute("aria-expanded","false");actions.append(reject);}
    confirmation.append(text,confirm,cancel,feedback);
    box.append(actions,confirmation);
  }
  return box;
}
async function reviewInscription(id,decision,ui){
  if(busy||!dashboardSession||!ui||ui.confirmation.hidden||!["authorized","rejected"].includes(decision))return;
  busy=true;ui.confirm.disabled=true;ui.cancel.disabled=true;
  ui.feedback.textContent="Registrando decisão…";say("Registrando decisão…");
  let saved=false;
  try{
    await request("inscricoes/"+id+"/decidir",{body:{decision,reviewed:true}});
    saved=true;ui.feedback.textContent="Decisão de convite registrada.";say("Decisão de convite registrada.",true);await loadTab();
  }catch(e){
    if(e.status===401||e.status===403)showLogin();
    else ui.feedback.textContent=statusText(e);
    say(statusText(e));
  }finally{busy=false;if(!saved){ui.confirm.disabled=false;ui.cancel.disabled=false;}}
}

let incidentTimer=null;
function clearIncident(){if(incidentTimer)clearTimeout(incidentTimer);incidentTimer=null;const target=$("incident-result");if(target){target.replaceChildren();target.hidden=true;}}
function rideRow(row){
  const p=row.payment, box=recordTitle("Corrida "+row.id.slice(0,8),date(row.created_at)+" · Motorista "+(row.accepted_driver_id?row.accepted_driver_id.slice(0,8):"não definido"),row.status);
  box.append(el("p","Valor cotado: "+money(row.fare_quote_cents)+" · Distância cotada: "+(row.route_distance_m==null?"—":(row.route_distance_m/1000).toFixed(2)+" km")));
  box.append(el("small","Pagamento: "+(p?(p.confirmed?"Confirmado pelo provedor: "+money(p.amount_cents)+" em "+date(p.confirmed_at):"Não conciliado ("+label(p.status)+")"):"Sem pedido de pagamento")+" · "+(row.requested_payment_method||"Forma não definida")));
  box.append(el("small","Recibo: "+label(row.receipt_state)));
  box.append(el("small","Repasse: "+(row.payout_status==="awaiting_financial_reconciliation"?"Aguardando apuração financeira; nenhum repasse confirmado neste painel.":"Sem valor elegível confirmado nesta corrida.")));
  if(row.platform_fee_percent!=null)box.append(el("small","Taxa da plataforma nesta corrida: "+row.platform_fee_percent+"%"+(row.platform_fee_cents==null?"":" · "+money(row.platform_fee_cents))));
  if(row.incident_available&&!dashboardSession?.temporary)box.append(control("Apurar incidente específico",()=>openIncident(row.id)));
  return box;
}
let incidentRide=null;
function openIncident(id){
  clearIncident();incidentRide=id;$("incident-box").hidden=false;$("incident-form").reset();$("incident-heading").textContent="Incidente da corrida "+id.slice(0,8);$("incident-protocol").focus();
}
$("incident-close").addEventListener("click",()=>{clearIncident();incidentRide=null;$("incident-box").hidden=true;});
$("incident-form").addEventListener("submit",async e=>{
  e.preventDefault();if(!incidentRide||busy||dashboardSession?.temporary)return;
  clearIncident();const button=$("incident-submit"),id=incidentRide,run=serial;
  button.disabled=true;busy=true;
  try{
   const r=await request("incidentes/"+id,{body:{protocol:$("incident-protocol").value.trim(),category:$("incident-category").value,scope:$("incident-scope").value}});
   if(incidentRide!==id||serial!==run||$("incident-box").hidden||!dashboardSession)return;
   const target=$("incident-result");target.hidden=false;
   if(r.scope==="identity"){target.append(el("p","Nome declarado: "+r.name),el("p","CPF declarado: "+r.cpf));}
   else if(r.scope==="residence"){target.append(el("p","Endereço residencial declarado: "+r.address));}
   else if(r.scope==="photo"&&typeof r.photo==="string"&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(r.photo)){
     const img=el("img");img.src=r.photo;img.alt="Foto declarada pelo passageiro, sem verificação biométrica";img.width=220;target.append(img);
   }
   target.append(el("p","Acesso registrado. A foto e os dados declarados não comprovam identidade. Não copie ou compartilhe sem necessidade.", "guard"));
   incidentTimer=setTimeout(clearIncident,60000);
  }catch(e){say(e.status===403?"Acesso de incidente negado: confira o caso e a autorização. Nenhum dado foi exibido.":statusText(e));}
  finally{button.disabled=false;busy=false;}
});
document.addEventListener("visibilitychange",()=>{if(document.hidden){clearIncident();incidentRide=null;$("incident-box").hidden=true;}});
function hoursText(seconds){
  const total=Math.max(0,Math.floor(Number(seconds)||0));
  return Math.floor(total/3600)+" h "+String(Math.floor((total%3600)/60)).padStart(2,"0")+" min";
}
function zeroFeeView(data){
  const box=el("div");
  const settings=data.settings||{};
  box.append(el("p","Dia "+(data.day||"—")+" · Programa "+(settings.enabled?"ligado":"desligado")+" · "+(settings.slot_count||20)+" vagas · meta de "+(settings.hour_threshold||6)+" h."));
  if(data.summary)box.append(el("small","Cálculo de hoje: "+data.summary.eligible_count+" elegíveis, gravado em "+date(data.summary.assigned_at)+"."));
  const form=el("form",null,"card");
  const enabled=el("label","Programa ligado");const enabledInput=el("input");enabledInput.type="checkbox";enabledInput.checked=settings.enabled!==false;enabled.append(enabledInput);
  const slots=el("label","Vagas por dia");const slotsInput=el("input");slotsInput.type="number";slotsInput.min="1";slotsInput.max="200";slotsInput.value=String(settings.slot_count||20);slots.append(slotsInput);
  const hours=el("label","Horas online no dia anterior");const hoursInput=el("input");hoursInput.type="number";hoursInput.min="0.5";hoursInput.max="24";hoursInput.step="0.5";hoursInput.value=String(settings.hour_threshold||6);hours.append(hoursInput);
  const save=control("Salvar configuração",async()=>{
    try{
      await request("taxa-zero",{body:{enabled:enabledInput.checked,slotCount:Number(slotsInput.value),hourThreshold:Number(hoursInput.value)}});
      say("Configuração registrada.",true);await loadTab();
    }catch(e){say(statusText(e));}
  },"primary");
  form.append(enabled,slots,hours,save);box.append(form);
  box.append(el("h3","Vagas de hoje"));
  if(!data.assignments?.length)box.append(el("p","Nenhuma vaga de taxa zero hoje.","muted"));
  for(const row of data.assignments||[])box.append(recordTitle((row.display_name||"Cadastro")+" · "+(row.driver_code||""),"Posição "+row.rank+" · "+hoursText(row.previous_online_seconds)+" no dia anterior"+(row.last_zero_fee_day?" · última taxa zero "+row.last_zero_fee_day:" · ainda não teve taxa zero"),"0%"));
  box.append(el("h3","Horas online hoje"));
  if(!data.hours?.length)box.append(el("p","Nenhum motorista aprovado.","muted"));
  for(const row of data.hours||[])box.append(recordTitle((row.display_name||"Cadastro")+" · "+(row.driver_code||""),hoursText(row.online_seconds)+(row.assigned?" · taxa zero hoje":" · taxa 15% hoje")));
  return box;
}
function auditRow(row){
  return recordTitle(row.record_kind+" · "+String(row.record_id).slice(0,12),
    date(row.occurred_at)+" · Responsável "+(row.actor_id||"sistema")+" · Motorista "+row.driver_id,label(row.old_status)+" → "+label(row.new_status));
}
async function loadTab(){
  clearIncident();$("incident-box").hidden=true;
  if(!dashboardSession)return;
  const run=++serial;
  for(const b of $("tabs").querySelectorAll("button"))b.classList.toggle("active",b.dataset.tab===tab);
  $("tab-title").textContent=tabMeta[tab][0];$("tab-description").textContent=tabMeta[tab][1];
  $("results").replaceChildren(el("p","Carregando…","muted"));$("next").disabled=true;$("prev").disabled=true;
  try{
    const d=await request(tab+"?page="+page);
    if(run!==serial||!dashboardSession)return;
    more=d.hasMore;$("page").textContent="Página "+(page+1);
    if(tab==="taxa-zero"){$("results").replaceChildren(zeroFeeView(d));$("prev").disabled=true;$("next").disabled=true;return;}
    const renderer={motoristas:driverRow,inscricoes:inscriptionRow,corridas:rideRow,auditoria:auditRow}[tab];
    $("results").replaceChildren(...(d.rows.length?d.rows.map(renderer):[el("p","Nenhum registro nesta lista.","muted")]));
    $("prev").disabled=page===0;$("next").disabled=!more;
  }catch(e){if(run!==serial)return;if(e.status===401||e.status===403)showLogin();say(statusText(e));}
}
function reviewButtons(kind,id,canApprove,rule){
  const actions=el("div",null,"actions");
  const approve=control(kind==="motorista"?"Aprovar revisão documental":"Aprovar",()=>decide(kind,id,"approved",rule),"primary");
  approve.disabled=!canApprove;
  actions.append(approve,control("Rejeitar",()=>decide(kind,id,"rejected","Confirmo que este item não atende às exigências."),"quiet negative"));
  return actions;
}
async function decide(kind,id,status,rule){
  if(busy||!currentDriver||!dashboardSession)return;
  if(!window.confirm((status==="approved"?"Confirmar aprovação? ":"Confirmar rejeição? ")+rule+"\nEsta decisão será registrada na auditoria."))return;
  busy=true;
  try{await request("revisao/"+kind+"/"+id,{body:{status,reviewed:true}});say("Revisão registrada.",true);await openDriver(currentDriver);}
  catch(e){if(e.status===401||e.status===403)showLogin();say(statusText(e));}
  finally{busy=false;}
}
const documentRules={
  driver_photo:"Conferi foto JPG/PNG nítida do próprio motorista, apropriada à identificação do passageiro.",
  cnh_ear:"Conferi documento autêntico, definitivo, vigente, categoria B ou superior, com EAR e identidade correspondente.",
  vehicle_registration:"Conferi CRLV vigente, titularidade/posse admitida e placa correspondente ao veículo cadastrado.",
  background_state:"Conferi certidão estadual válida, autenticidade, titular e requisitos aplicáveis.",
  background_federal:"Conferi certidão federal válida, autenticidade, titular e requisitos aplicáveis.",
  inss_contribution:"Conferi inscrição regular como contribuinte individual do INSS e titular.",
  residence_proof:"Conferi emissão há no máximo três meses e identidade/endereço.",
  passenger_accident_insurance:"Conferi APP vigente, cobertura exigida e vínculo com a placa/carro cadastrado.",
  municipal_driver_registration:"Conferi documento municipal de licenciamento/registro aplicável, válido e condizente com o serviço.",
};
async function openDriver(id){
  if(!dashboardSession)return;
  currentDriver=id;$("detail").hidden=false;$("driver-heading").textContent="Carregando cadastro…";
  $("driver-info").textContent="";$("documents").replaceChildren();$("vehicles").replaceChildren();$("driver-decision").replaceChildren();
  try{
    const data=await request("motoristas/"+id);if(currentDriver!==id||!dashboardSession)return;
    const p=data.profile;
    $("driver-heading").textContent=p.display_name+" · "+(p.driver_code||"Cadastro");
    $("driver-info").textContent=label(p.status)+" · Envio "+date(p.submitted_at)+(p.own?" · Seu cadastro: somente outro responsável independente pode revisar.":"");
    const canReview=!p.own&&["pending","under_review","rejected"].includes(p.status);
    $("documents").append(el("h3","Documentos obrigatórios","section-label"));
    const extraKinds=new Set(["background_federal","inss_contribution","passenger_accident_insurance","municipal_driver_registration"]);
    if(canReview&&data.required.some(x=>extraKinds.has(x.type)&&(!x.document||["rejected","expired"].includes(x.document.review_status)))){
      $("documents").append(el("p","O motorista pode concluir os documentos básicos sem este passo. Se for necessária complementação para habilitar corridas, encaminhe este link ao motorista. Ele precisará entrar no próprio aparelho com CPF e PIN.","guard"));
      const supplement=el("a","Link de complementação (CPF e PIN)","quiet");supplement.href="/motorista/?documentos=complementares";supplement.target="_blank";supplement.rel="noopener noreferrer";$("documents").append(supplement);
    }
    for(const item of [...data.required,...data.legacy]){
      const doc=item.document;
      const box=recordTitle(item.label,doc?"Enviado "+date(doc.uploaded_at)+" · Revisão "+date(doc.reviewed_at):"Ainda não enviado",doc?.review_status||"Ausente");
      const rule=documentRules[item.type]||"Conferi o arquivo e identifiquei se atende ao requisito correspondente.";
      box.append(el("p",rule,"doc-rule"));
      if(doc){
        const link=el("a","Baixar arquivo privado","quiet");link.href=api+"documentos/"+encodeURIComponent(doc.id)+"/arquivo";link.rel="noreferrer";link.download="documento";
        const wrap=el("div",null,"actions");wrap.append(link);box.append(wrap);
        if(canReview&&doc.review_status==="pending")box.append(reviewButtons("documento",doc.id,true,rule));
      }
      $("documents").append(box);
    }
    const approvedDocs=new Set(data.required.filter(x=>x.document?.review_status==="approved").map(x=>x.type));
    $("vehicles").append(el("h3","Veículos","section-label"));
    for(const v of data.vehicles){
      const box=recordTitle(v.make+" "+v.model+" · "+v.plate,"Ano "+v.model_year+" · "+v.powertrain,v.status);
      if(canReview&&v.status==="pending"){
        const canApprove=approvedDocs.has("vehicle_registration")&&approvedDocs.has("passenger_accident_insurance")&&!data.vehicles.some(x=>x.id!==v.id&&x.status==="approved");
        box.append(reviewButtons("veiculo",v.id,canApprove,"Conferi placa, CRLV e seguro APP aprovados deste veículo elétrico. Não reutilizei documento de outro veículo."));
      }
      $("vehicles").append(box);
    }
    if(!data.vehicles.length)$("vehicles").append(el("p","Nenhum veículo cadastrado.","muted"));
    const ready=data.documentComplete&&data.vehicles.filter(v=>v.status==="approved"&&v.powertrain==="electric").length===1;
    const decision=$("driver-decision");
    decision.append(el("h3","Decisão sobre a revisão documental","section-label"));
    decision.append(el("p",ready?"Documentos obrigatórios e veículo constam como aprovados. A análise humana independente continua obrigatória.":"Ainda faltam documentos aprovados ou a aprovação do veículo. Não é possível concluir a revisão.","guard"));
    if(canReview)decision.append(reviewButtons("motorista",id,ready,"Conferi todos os documentos obrigatórios, veículo, titularidade, vigência e requisitos aplicáveis. A decisão não credencia a plataforma nem ativa o despacho."));
    $("detail").scrollIntoView({behavior:"smooth",block:"start"});
  }catch(e){if(currentDriver!==id)return;if(e.status===401||e.status===403)showLogin();say(statusText(e));}
}
(async()=>{
  if(recoveryCode&&/^[0-9a-f-]{36}$/i.test(recoveryCode)){showLogin();$("login").hidden=true;$("reset-central").hidden=false;return;}
  if(recoveryError){showLogin();say("O link de recuperação expirou ou é inválido. Solicite outro neste navegador.");return;}
  try{await authenticated(await request("sessao"));}
  catch(e){showLogin();if(e.status!==401&&e.status!==403)say(statusText(e));}
})();
